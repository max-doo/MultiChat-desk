/**
 * subagentLifecycle.ts — Worker run 状态机、turn 预算与 turn 循环驱动。
 *
 * 逐行对照翻译自 gotgenes 的 `lifecycle/turn-limits.ts` 与 `lifecycle/subagent-session.ts`
 * （scratch/subagent-research/gotgenes/src/），裁剪掉 pi host 集成与 workspace provider。
 *
 * 关键隐契约（不可凭感觉改动）：
 * - 预算警告只在 warnAt 边界一次性发出，且只在调用过工具的 turn 之后发出——
 *   纯文本 turn 后的警告永远不会被模型读到，只是在 transcript 里留噪音。
 * - 没有工具调用的收尾 turn 是自然终结的最终答案，不予打断；只有调用了工具的
 *   ceiling turn 才触发硬停；turn_start 越界的（steer 强续）在开始即停。
 * - 预算警告经 sendCustomMessage(triggerTurn:false) 发送——上下文注入而非 steer，
 *   steer 会让 agent loop 在无工具 turn 后继续运转，把最终答案替换成对警告的回应。
 * - pi 不对 provider 失败抛异常：run 会以"安静的成功空结果"结束。必须在 prompt 返回后
 *   检查收集到的 provider failure 并抛错，且收集走 message_end 实时订阅——
 *   overflow 恢复会把失败证据从 session.messages 里抹掉。
 */

import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import type { WorkerTurnBudget, WorkerTurnBudgetPhase } from '../../shared/types/subagent'

// ---------------------------------------------------------------------------
// Turn 预算策略（对照 turn-limits.ts）
// ---------------------------------------------------------------------------

export interface TurnLimits {
  maxTurns?: number
  wrapUpTurns: number
}

export const DEFAULT_WRAP_UP_TURNS = 2
export const MIN_MAX_TURNS = 2

/** undefined 或 0 = 不限；其余至少 MIN_MAX_TURNS（Worker 需要一轮工作 + 一轮作答）。 */
export function normalizeMaxTurns(n: number | undefined): number | undefined {
  if (n == null || n === 0) return undefined
  return Math.max(MIN_MAX_TURNS, n)
}

type TurnBudgetAction = 'warn' | 'stop' | undefined

interface TurnOutcome {
  /** 响应出错或被中止——此类 turn 不消耗预算。 */
  failed: boolean
  /** 跑了工具，agent loop 必将继续到下一 turn（警告会被读到）。 */
  ranTools: boolean
}

export class TurnBudgetTracker {
  private readonly maxTurns: number | undefined
  private readonly warnAt: number | undefined
  private used = 0
  private phase: WorkerTurnBudgetPhase = 'within'

  constructor(limits: TurnLimits) {
    this.maxTurns = limits.maxTurns
    this.warnAt = limits.maxTurns == null ? undefined : Math.max(0, limits.maxTurns - limits.wrapUpTurns)
  }

  /** 全部预算都是收尾轮时（warnAt=0），必须在首个 turn 前声明预算；返回 true 表示已记录警告。 */
  warnBeforeFirstTurn(): boolean {
    if (this.warnAt !== 0 || this.phase !== 'within') return false
    this.phase = 'warned'
    return true
  }

  onTurnEnd(turn: TurnOutcome): TurnBudgetAction {
    if (turn.failed) return undefined
    this.used++
    if (this.maxTurns == null || this.warnAt == null || !turn.ranTools) return undefined
    if (this.used >= this.maxTurns) {
      this.phase = 'exhausted'
      return 'stop'
    }
    if (this.phase === 'within' && this.used >= this.warnAt) {
      this.phase = 'warned'
      return 'warn'
    }
    return undefined
  }

  onTurnStart(): TurnBudgetAction {
    if (this.maxTurns == null || this.phase === 'exhausted' || this.used < this.maxTurns) return undefined
    this.phase = 'exhausted'
    return 'stop'
  }

  get remaining(): number | undefined {
    return this.maxTurns == null ? undefined : this.maxTurns - this.used
  }

  get budget(): WorkerTurnBudget {
    return this.maxTurns == null
      ? { used: this.used, phase: this.phase }
      : { maxTurns: this.maxTurns, used: this.used, phase: this.phase }
  }
}

// ---------------------------------------------------------------------------
// 子会话句柄（内核视角的最小接口，集成层装配的 AgentSession 包装须满足它）
// ---------------------------------------------------------------------------

/** 内核读取的会话消息最小形状（pi AssistantMessage 的结构子集）。 */
export interface ChildSessionMessage {
  role: string
  content?: unknown
  stopReason?: string
  errorMessage?: string
  usage?: { input: number; output: number; cacheWrite: number }
}

export interface ChildSessionHandle {
  /** pi 会话 id（workerSessionId）。 */
  readonly sessionId: string
  /** 会话 JSONL 文件路径（持久化时）。 */
  readonly outputFile: string | undefined
  /** 驱动一个完整 agent run；promise 在 run 结束（agent_settled 发射完毕）后才 settle。 */
  prompt(text: string): Promise<void>
  /** pi 原生 steering：turn 边界注入，不打断进行中的工具调用。 */
  steer(text: string): Promise<void>
  sendCustomMessage(
    msg: { customType: string; content: string; display: boolean },
    opts: { triggerTurn: boolean; deliverAs?: 'steer' | 'followUp' | 'nextTurn' }
  ): Promise<void> | void
  abort(): Promise<void> | void
  /** 订阅会话事件，返回退订函数。 */
  subscribe(fn: (event: AgentSessionEvent) => void): () => void
  /** 历史消息（provider failure 种子读取与最终答案兜底）。 */
  readonly messages: readonly ChildSessionMessage[]
  /** dispose 使 extension runner 失效——必须在所有 shutdown 收尾之后调用。 */
  dispose(): void
}

// ---------------------------------------------------------------------------
// turn 循环驱动（对照 subagent-session.ts）
// ---------------------------------------------------------------------------

export interface TurnLoopResult {
  responseText: string
  turnBudget: WorkerTurnBudget
}

const TURN_BUDGET_WARNING_TYPE = 'worker-turn-budget-warning'
const PROVIDER_ERROR_WITHOUT_MESSAGE = 'provider reported an error with no message'

function budgetWarningText(remaining: number): string {
  const turns = remaining === 1 ? '1 turn' : `${remaining} turns`
  return (
    `Turn budget: you have ${turns} left, including this one. ` +
    'The harness stops you after that. Finish your work and give your final answer within that budget.'
  )
}

/** turn_end 事件的预算语义：是否失败、是否跑了工具。 */
function turnOutcome(event: Extract<AgentSessionEvent, { type: 'turn_end' }>): TurnOutcome {
  const message = event.message as { role?: string; stopReason?: string }
  const stopReason = message.role === 'assistant' ? message.stopReason : undefined
  return {
    failed: stopReason === 'error' || stopReason === 'aborted',
    ranTools: event.toolResults.length > 0
  }
}

/** 收集最后一个 assistant 消息的流式文本（message_start 重置，text_delta 累积）。 */
function collectResponseText(session: ChildSessionHandle): { getText: () => string; unsubscribe: () => void } {
  let text = ''
  const unsubscribe = session.subscribe((event: AgentSessionEvent) => {
    if (event.type === 'message_start') {
      text = ''
    } else if (event.type === 'message_update') {
      const assistantEvent = (event as { assistantMessageEvent?: { type?: string; delta?: string } }).assistantMessageEvent
      if (assistantEvent?.type === 'text_delta' && typeof assistantEvent.delta === 'string') {
        text += assistantEvent.delta
      }
    }
  })
  return { getText: () => text, unsubscribe }
}

function extractText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (part && typeof part === 'object' && (part as { type?: string }).type === 'text') {
          return (part as { text?: string }).text ?? ''
        }
        return ''
      })
      .join('')
  }
  return ''
}

/** 历史兜底：最后一条非空 assistant 文本。 */
function getLastAssistantText(session: ChildSessionHandle): string {
  for (let i = session.messages.length - 1; i >= 0; i--) {
    const msg = session.messages[i]
    if (msg.role !== 'assistant') continue
    const text = extractText(msg.content).trim()
    if (text) return text
  }
  return ''
}

/**
 * 订阅会话并记录最后一条 assistant 消息的终结方式。
 * 实时读（message_end）而非事后扫历史：pi 的 overflow 恢复会把失败消息从状态里
 * 剥离且压缩失败时不还原，事后扫描拿不到证据。last-one-wins——auto-retry 成功会
 * 以干净的 message_end 覆盖。
 */
export function collectTurnFailure(session: ChildSessionHandle): { getFailure: () => string | undefined; unsubscribe: () => void } {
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
  return { getFailure: () => failure, unsubscribe }
}

function readLastTurnFailure(session: ChildSessionHandle): string | undefined {
  for (let i = session.messages.length - 1; i >= 0; i--) {
    const msg = session.messages[i]
    if (msg.role !== 'assistant') continue
    if (msg.stopReason !== 'error') return undefined
    return msg.errorMessage || PROVIDER_ERROR_WITHOUT_MESSAGE
  }
  return undefined
}

function forwardAbortSignal(session: ChildSessionHandle, signal?: AbortSignal): () => void {
  if (!signal) return () => {}
  const onAbort = (): void => {
    void session.abort()
  }
  signal.addEventListener('abort', onAbort, { once: true })
  return () => signal.removeEventListener('abort', onAbort)
}

/**
 * 驱动一次 run 的 turn 循环：预算执行 + 流式收集 + abort 转发 + provider 错误检测。
 * signal 已触发时不走任何 turn 直接返回空（pi 的 abort 在无 run 时是 no-op，
 * 无法取消尚未开始的 prompt）。
 */
export async function runTurnLoop(
  session: ChildSessionHandle,
  prompt: string,
  limits: TurnLimits,
  opts: { signal?: AbortSignal; onTurnBudget?: (budget: WorkerTurnBudget) => void }
): Promise<TurnLoopResult> {
  if (opts.signal?.aborted) {
    return { responseText: '', turnBudget: new TurnBudgetTracker(limits).budget }
  }

  const tracker = new TurnBudgetTracker(limits)
  const collector = collectResponseText(session)
  const cleanupAbort = forwardAbortSignal(session, opts.signal)
  const failure = collectTurnFailure(session)

  // 预算执行：全部预算都是收尾轮时前置声明；随后在每个 turn 边界行动。
  const sendBudgetWarning = (): void => {
    void session.sendCustomMessage(
      { customType: TURN_BUDGET_WARNING_TYPE, content: budgetWarningText(tracker.remaining ?? 0), display: true },
      { triggerTurn: false }
    )
  }
  if (tracker.warnBeforeFirstTurn()) sendBudgetWarning()
  opts.onTurnBudget?.(tracker.budget)

  const unsubTurns = session.subscribe((event: AgentSessionEvent) => {
    if (event.type === 'turn_end') {
      const action = tracker.onTurnEnd(turnOutcome(event))
      if (action === 'warn') sendBudgetWarning()
      else if (action === 'stop') void session.abort()
      opts.onTurnBudget?.(tracker.budget)
    } else if (event.type === 'turn_start') {
      const action = tracker.onTurnStart()
      if (action === 'stop') void session.abort()
      if (action) opts.onTurnBudget?.(tracker.budget)
    }
  })

  try {
    await session.prompt(prompt)
    // pi 不对 provider 失败抛异常——run 会以安静的成功空结果结束。
    const providerFailure = failure.getFailure()
    if (providerFailure) throw new Error(providerFailure)
  } finally {
    unsubTurns()
    collector.unsubscribe()
    cleanupAbort()
    failure.unsubscribe()
  }

  return {
    responseText: collector.getText().trim() || getLastAssistantText(session),
    turnBudget: tracker.budget
  }
}
