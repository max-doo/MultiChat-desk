/**
 * Worker turn 预算策略与 turn 循环驱动。
 *
 * - 预算预警只在 warnAt（maxTurns − wrapUpTurns）边界发一次，且只在调用过工具的
 *   turn 之后发；纯文本最终答案不打断。
 * - 未调用工具的 ceiling turn 正常完成；调用工具的 ceiling turn 或越界 turn_start
 *   才硬停。失败/中止的 turn 不消耗预算。
 * - provider 错误不抛异常，run 可能以空结果“成功”结束；必须实时监听 message_end
 *   记录 stopReason==='error'，不能事后扫描历史。
 * - usage 逐轮累计 input/output/cacheWrite；cacheRead 是瞬时值，不累计。
 */

import type { AgentSession, AgentSessionEvent } from '@earendil-works/pi-coding-agent'

// turn 预算

export type TurnBudgetPhase = 'within' | 'warned' | 'exhausted'

export interface WorkerTurnBudgetState {
  maxTurns?: number
  used: number
  phase: TurnBudgetPhase
}

export type TurnBudgetAction = 'warn' | 'warn_final' | 'stop' | undefined

export interface TurnOutcome {
  /** 响应出错或被中止；这种 turn 不消耗预算。 */
  failed: boolean
  /** turn 调用了工具，agent loop 会继续下一轮。 */
  ranTools: boolean
}

export interface TurnLimits {
  maxTurns?: number
  wrapUpTurns: number
}

/** 收尾警告提前量：剩余 wrapUpTurns 轮时发出警告。 */
export const DEFAULT_WRAP_UP_TURNS = 5

/** 最小 max_turns：一轮工作 + 一轮回答。 */
export const MIN_MAX_TURNS = 2

/** 规范化 max_turns：undefined/0 = 不限，否则至少 MIN_MAX_TURNS。 */
export function normalizeMaxTurns(n: number | undefined): number | undefined {
  if (n == null || n === 0) return undefined
  return Math.max(MIN_MAX_TURNS, n)
}

/** 配置的 limit 是否为会被抬升的真实低值（用于在派发结果中注明）。 */
export function isBelowMinimumTurns(n: number | undefined): n is number {
  return n != null && n !== 0 && n < MIN_MAX_TURNS
}

/**
 * 逐轮计数 run 的成功 turn，决定何时警告 Worker 预算余量、何时在天花板硬停。
 */
export class TurnBudgetTracker {
  private readonly maxTurns: number | undefined
  private readonly warnAt: number | undefined
  private used = 0
  private phase: TurnBudgetPhase = 'within'
  private finalWarned = false

  constructor(limits: TurnLimits) {
    this.maxTurns = limits.maxTurns
    this.warnAt = limits.maxTurns == null ? undefined : Math.max(0, limits.maxTurns - limits.wrapUpTurns)
  }

  /** 首轮前是否必须声明预算；需要时记录警告已发。 */
  warnBeforeFirstTurn(): boolean {
    if (this.warnAt !== 0 || this.phase !== 'within') return false
    this.phase = 'warned'
    return true
  }

  /** 登记一个刚结束的 turn。 */
  onTurnEnd(turn: TurnOutcome): TurnBudgetAction {
    if (turn.failed) return undefined
    this.used++
    if (this.maxTurns == null || this.warnAt == null || !turn.ranTools) return undefined
    if (this.used >= this.maxTurns) {
      this.phase = 'exhausted'
      return 'stop'
    }
    if (this.maxTurns - this.used === 1 && !this.finalWarned) {
      this.phase = 'warned'
      this.finalWarned = true
      return 'warn_final'
    }
    if (this.phase === 'within' && this.used >= this.warnAt) {
      this.phase = 'warned'
      return 'warn'
    }
    return undefined
  }

  /** 登记一个即将开始的 turn。 */
  onTurnStart(): TurnBudgetAction {
    if (this.maxTurns == null || this.phase === 'exhausted' || this.used < this.maxTurns) return undefined
    this.phase = 'exhausted'
    return 'stop'
  }

  /** 距天花板剩余轮数；不限时为 undefined。 */
  get remaining(): number | undefined {
    return this.maxTurns == null ? undefined : this.maxTurns - this.used
  }

  /** 预算快照，可安全交给注册表/事件。 */
  get budget(): WorkerTurnBudgetState {
    return this.maxTurns == null
      ? { used: this.used, phase: this.phase }
      : { maxTurns: this.maxTurns, used: this.used, phase: this.phase }
  }
}

/** 被警告后在预算内自然收尾的 run——唯一需要状态限定的完成形态。 */
export function wrappedUpAtTurnLimit(outcome: { status: string; turnBudget?: WorkerTurnBudgetState }): boolean {
  return outcome.status === 'completed' && outcome.turnBudget?.phase === 'warned'
}

// turn 循环驱动

/** 一次 turn 循环的结果。 */
export interface TurnLoopResult {
  responseText: string
  turnBudget: WorkerTurnBudgetState
}

export interface TurnLoopOptions {
  signal?: AbortSignal
  /** 每次预算变化时上报（首轮前一次 + 每个 turn 边界）。 */
  onTurnBudget?: (budget: WorkerTurnBudgetState) => void
}

const PROVIDER_ERROR_WITHOUT_MESSAGE = 'provider reported an error with no message'
const TURN_BUDGET_WARNING_TYPE = 'worker:turn-budget-warning'

/**
 * provider 未给出原因时失败 turn 的回退文案。空 errorMessage 与缺失一样无信息量。
 * pi 不抛 provider 异常：agent loop 追加 stopReason:'error' 的 assistant 消息后
 * 正常结束 turn——不做这个读取，失败 turn 与安静 turn 无法区分，run 会报告
 * "成功的空完成"。
 */
function failIfProviderErrored(failure: string | undefined): void {
  if (failure) throw new Error(failure)
}

/**
 * 订阅会话并实时记录最后一条 assistant 消息的结局。
 *
 * 实时读而非事后扫 session.messages：pi 的 overflow 恢复会在压缩前把失败消息
 * 从 agent state 中移除，压缩失败则什么都不恢复——run 自己的错误可能在 run 结束
 * 时已不在历史里。message_end 在所有这些之前发射。
 *
 * 后写覆盖而非锁存：自动重试成功会发出更晚的、干净的 message_end，那个 run 算
 * 恢复了。硬中止与用户停止都是 stopReason:'aborted'，run 通过自己的通道报告。
 *
 * 订阅贯穿会话整个生命周期（含 resume 的后续 run），并从既有历史播种：
 * prompt() 可能一个 turn 都不跑就 resolve（排队路径），resume 也不因上一轮失败
 * 被拒绝——这种调用观察不到自己的事件，答案必须是收集器已持有的那个。
 */
export function collectTurnFailure(session: AgentSession): {
  getFailure: () => string | undefined
  clearFailure: () => void
  unsubscribe: () => void
} {
  let failure = readLastTurnFailure(session)
  const unsubscribe = session.subscribe((event: AgentSessionEvent) => {
    if (event.type !== 'message_end') return
    const message = (event as { message?: { role?: string; stopReason?: string; errorMessage?: string } }).message
    if (!message || message.role !== 'assistant') return
    failure =
      message.stopReason === 'error'
        ? message.errorMessage || PROVIDER_ERROR_WITHOUT_MESSAGE
        : undefined
  })
  return {
    getFailure: () => failure,
    clearFailure: () => {
      failure = undefined
    },
    unsubscribe
  }
}

/** 会话历史中最后一条 assistant 消息的结局。 */
function readLastTurnFailure(session: AgentSession): string | undefined {
  const messages = session.messages as ReadonlyArray<{ role?: string; stopReason?: string; errorMessage?: string }>
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg.role !== 'assistant') continue
    if (msg.stopReason !== 'error') return undefined
    return msg.errorMessage || PROVIDER_ERROR_WITHOUT_MESSAGE
  }
  return undefined
}

/** turn_end 如何影响预算：是否失败、agent loop 是否继续。 */
function turnOutcome(event: AgentSessionEvent): TurnOutcome {
  const payload = event as {
    message?: { role?: string; stopReason?: string }
    toolResults?: unknown[]
  }
  const stopReason = payload.message?.role === 'assistant' ? payload.message.stopReason : undefined
  return {
    failed: stopReason === 'error' || stopReason === 'aborted',
    ranTools: Array.isArray(payload.toolResults) && payload.toolResults.length > 0
  }
}

/** 订阅会话收集最后一条 assistant 文本（流式增量）。 */
export function collectResponseText(session: AgentSession): { getText: () => string; unsubscribe: () => void } {
  let text = ''
  const unsubscribe = session.subscribe((event: AgentSessionEvent) => {
    if (event.type === 'message_start') {
      text = ''
    }
    const update = event as { type?: string; assistantMessageEvent?: { type?: string; delta?: string } }
    if (update.type === 'message_update' && update.assistantMessageEvent?.type === 'text_delta') {
      text += update.assistantMessageEvent.delta ?? ''
    }
  })
  return { getText: () => text, unsubscribe }
}

/** assistant 消息 content 数组的纯文本提取（text 块拼接）。 */
function extractText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => {
      if (block && typeof block === 'object' && (block as { type?: string }).type === 'text') {
        return (block as { text?: string }).text ?? ''
      }
      return ''
    })
    .join('')
}

/** 从已完成会话历史取最后一条 assistant 文本（流式收集失败时的兜底）。 */
export function getLastAssistantText(session: AgentSession): string {
  const messages = session.messages as ReadonlyArray<{ role?: string; content?: unknown }>
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg.role !== 'assistant') continue
    const text = extractText(msg.content).trim()
    if (text) return text
  }
  return ''
}

/** 把 AbortSignal 接到 session.abort()；返回解绑函数。 */
export function forwardAbortSignal(session: AgentSession, signal?: AbortSignal): () => void {
  if (!signal) return () => undefined
  const onAbort = (): void => {
    void session.abort()
  }
  signal.addEventListener('abort', onAbort, { once: true })
  return () => signal.removeEventListener('abort', onAbort)
}

const BUDGET_EXHAUSTED_SYNTHESIS_PROMPT =
  '<turn-budget-exhausted>你的轮数预算已耗尽，不能再执行任何工具调用。请不要调用任何工具，' +
  '直接基于前面已经读取和掌握的全部信息，立即输出结构化的阶段性总结报告' +
  '（包含：已确认的事实与文件路径:行号、核心结论、以及尚未查完的盲区或建议下一步）。</turn-budget-exhausted>'

/** 末轮强警告文案：强制收敛、禁止再调工具。 */
function finalBudgetWarningText(): string {
  return (
    '<turn-budget>这是最后一轮（还剩 1 轮）。请不要再调用任何工具，' +
    '立即基于已有发现整理并输出最终回答；否则本轮结束后将被强行中止。</turn-budget>'
  )
}

/** 预算警告文案：remaining 含本轮。 */
function budgetWarningText(remaining: number): string {
  if (remaining <= 1) return finalBudgetWarningText()
  return (
    `<turn-budget>你还剩 ${remaining} 轮（含当前这一轮）。` +
    `请开始收敛，优先补齐关键缺口并在预算内输出最终回答。</turn-budget>`
  )
}

/**
 * Worker 会话的 turn 循环驱动器：每个子会话一个实例，贯穿其全部 run
 * （初始 run + 每次 resume）。provider 失败收集器必须在会话级常驻——
 * prompt() 可以一个 turn 不跑就返回，per-call 订阅会漏掉上一个 run 的失败。
 */
export class WorkerTurnDriver {
  private readonly turnFailure: {
    getFailure: () => string | undefined
    clearFailure: () => void
    unsubscribe: () => void
  }

  constructor(private readonly session: AgentSession) {
    this.turnFailure = collectTurnFailure(session)
  }

  /**
   * 驱动一次 run 的 turn 循环：预算计数、警告注入、天花板硬停、耗尽强制汇总、provider 错误检测。
   * 返回最终 assistant 文本与预算快照。总是 resolve——provider 错误以 throw 上报
   * （调用方捕获并登记 error），中止/硬停经 signal 与预算相位表达。
   */
  async runTurnLoop(prompt: string, limits: TurnLimits, opts: TurnLoopOptions): Promise<TurnLoopResult> {
    const tracker = new TurnBudgetTracker(limits)
    const responseText = await this.promptForAnswer(prompt, tracker, opts)
    if (tracker.budget.phase === 'exhausted' && !opts.signal?.aborted) {
      const synthesized = await this.synthesizeOnBudgetExhausted(opts.signal)
      return { responseText: synthesized || responseText, turnBudget: tracker.budget }
    }
    return { responseText, turnBudget: tracker.budget }
  }

  /**
   * 预算耗尽后的强制阶段性汇总轮（不增改工具定义以保 prompt cache 与网关兼容性）：
   * 通过提示词禁工具 + tool_execution_start 即刻中止 + turn_end 单轮收口保障不继续循环；
   * 任意异常或 provider 错误均安静回退空串并清理 failure，不覆盖既有预算耗尽态。
   */
  private async synthesizeOnBudgetExhausted(signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) return ''
    const session = this.session
    await session.waitForIdle().catch(() => undefined)
    if (signal?.aborted) return ''

    const collector = collectResponseText(session)
    const cleanupAbort = forwardAbortSignal(session, signal)
    const unsubGuard = session.subscribe((event: AgentSessionEvent) => {
      if (event.type === 'tool_execution_start') {
        void session.abort()
      } else if (event.type === 'turn_end') {
        const payload = event as { toolResults?: unknown[] }
        if (Array.isArray(payload.toolResults) && payload.toolResults.length > 0) {
          void session.abort()
        }
      }
    })

    try {
      await session.prompt(BUDGET_EXHAUSTED_SYNTHESIS_PROMPT, { expandPromptTemplates: false })
      if (this.turnFailure.getFailure()) {
        this.turnFailure.clearFailure()
        return ''
      }
      return collector.getText().trim()
    } catch {
      this.turnFailure.clearFailure()
      return ''
    } finally {
      unsubGuard()
      collector.unsubscribe()
      cleanupAbort()
    }
  }

  /**
   * 在 tracker 预算内 prompt 一轮回答。
   *
   * 已击发的 signal 不跑 turn 也没有答案：转发它无法停止 prompt——pi 的 abort()
   * 在无活动 run 时是 no-op，无法取消其后启动的 prompt；历史也不能代答——
   * resume 时最后一条 assistant 文本是上一个 run 的。
   */
  private async promptForAnswer(prompt: string, tracker: TurnBudgetTracker, opts: TurnLoopOptions): Promise<string> {
    if (opts.signal?.aborted) return ''
    const session = this.session
    const unsubTurns = this.enforceTurnBudget(tracker, opts.onTurnBudget)
    const collector = collectResponseText(session)
    const cleanupAbort = forwardAbortSignal(session, opts.signal)

    try {
      await session.prompt(prompt, { expandPromptTemplates: false })
      failIfProviderErrored(this.turnFailure.getFailure())
    } finally {
      unsubTurns()
      collector.unsubscribe()
      cleanupAbort()
    }

    return collector.getText().trim() || getLastAssistantText(session)
  }

  /**
   * 预算执行：首轮前若整个预算都是收尾轮则先声明，之后按每个 turn 边界行动并
   * 上报预算变化。返回退订函数。
   */
  private enforceTurnBudget(tracker: TurnBudgetTracker, report: ((budget: WorkerTurnBudgetState) => void) | undefined): () => void {
    if (tracker.warnBeforeFirstTurn()) this.sendBudgetWarning(budgetWarningText(tracker.remaining ?? 0))
    report?.(tracker.budget)
    return this.session.subscribe((event: AgentSessionEvent) => {
      if (event.type === 'turn_end') {
        this.actOnTurnBudget(tracker, tracker.onTurnEnd(turnOutcome(event)))
        report?.(tracker.budget)
      } else if (event.type === 'turn_start') {
        const action = tracker.onTurnStart()
        this.actOnTurnBudget(tracker, action)
        if (action) report?.(tracker.budget)
      }
    })
  }

  private actOnTurnBudget(tracker: TurnBudgetTracker, action: TurnBudgetAction): void {
    if (action === 'warn') this.sendBudgetWarning(budgetWarningText(tracker.remaining ?? 0))
    else if (action === 'warn_final') this.sendBudgetWarning(finalBudgetWarningText())
    else if (action === 'stop') void this.session.abort()
  }

  /**
   * 把剩余预算告诉 Worker，作为下一轮的上下文。
   *
   * 纯上下文 custom message 而非 steer：pi 在 turn 末尾把它追加进 transcript 且
   * 不强制新 turn；steer 会让 agent loop 在没有工具调用的 turn 之后继续走，
   * 把最终答案替换为对警告的回应。
   */
  private sendBudgetWarning(content: string): void {
    void this.session.sendCustomMessage(
      {
        customType: TURN_BUDGET_WARNING_TYPE,
        content,
        display: true
      },
      { triggerTurn: false }
    )
  }

  /** 会话销毁时解除常驻订阅。 */
  dispose(): void {
    this.turnFailure.unsubscribe()
  }
}
