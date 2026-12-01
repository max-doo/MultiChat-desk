/**
 * Worker 通知闸门：完成通知与通报注入父会话的时机控制与格式化。
 *
 * 逐行对照 scratch/subagent-research/gotgenes/src/observation/notification.ts
 * 的关键设计（方案文档 4.6 节要求的隐契约）：
 *
 * - 投递方式：deliverAs 'followUp' + triggerTurn true。triggerTurn false 时只落盘
 *   不触发 run，"完成通知被主 Agent 阅读并整合"永远不会发生——这是二值命门。
 *   pi 内核时序事实（已核对 dist/core/agent-session.js）：空闲态 triggerTurn 走
 *   _startRun 同步置忙，同 tick 的后续投递自然落 followUp 队列进同一个 run；
 *   agent_settled 发射期间投递会被 pi 自己 defer 到 settled 段尾，不会穿透。
 * - 时机闸门：父 run 进行中暂存不投递（onParentAgentStart/Settled 控制），settle
 *   后 flush——半途注入会打断父的推理流。pi 的 followUp 是不可召回的（父 run 中途
 *   拉取了结果会重复收到），所以暂存在这里——消费状态仍可查阅的地方。
 * - flush 时重读：每条暂存通知在真正发出时重新检查 claimed/consumed/replaced
 *   （排队期间可能已 resume/steer/被拉取，不能投递过期快照）。completion 通知可被
 *   该 Worker 后续 resume 取代（新事实覆盖旧事实，原位替换保持顺序）；update 是
 *   两两不同的独立事实，互不取代。
 * - update 通道送达即记账：markUpdateAnnounced 后结果载体不再重复渲染该条通报。
 *
 * MultiDeck 特有增量——压缩防线（gotgenes 无此问题，pi 宿主语义见
 * .memory/KNOWLEDGE.md「本地 Agent 压缩时序」）：sendCustomMessage 的 triggerTurn
 * 分支直进 _startRun 无压缩守卫，而 agent_settled 恰好也是手动压缩 flush 的触发
 * 点——通知点燃的 run 可能与压缩真并发。emit 前必须复查父会话压缩状态，压缩中
 * 重新入闸门，compaction_end 后（经 setImmediate 归一时序）再 flush。
 */

import type { WorkerStatus } from '../../shared/types/subagent'
import type { WorkerTurnBudgetState } from './subagentLifecycle'

/** 完成通知中结果预览的字符上限，超出标注用 worker_result 取全文。 */
export const NOTIFICATION_RESULT_PREVIEW_MAX = 2000
/** worker_result 工具返回全文的硬上限（50KB 会撑爆父会话上下文，违背隔离初衷）。 */
export const WORKER_RESULT_MAX_CHARS = 20_000
/** notify_parent 通报的字符上限。 */
export const UPDATE_MESSAGE_MAX_LENGTH = 2000

/** 自定义消息 customType：完成通知与通报（渲染层可据此特殊渲染，首版按文本展示）。 */
export const WORKER_NOTIFICATION_CUSTOM_TYPE = 'worker-notification'
export const WORKER_UPDATE_CUSTOM_TYPE = 'worker-update'

// ---------------------------------------------------------------------------
// 纯函数：XML 转义与格式化
// ---------------------------------------------------------------------------

/** XML 特殊字符转义（含引号，属性位也安全）。 */
export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 状态语义：唯一事实源。label 独立成句，detail 解释原因。 */
interface StatusMeaning {
  label: string
  detail: string
}

const STATUS_MEANINGS: Partial<Record<WorkerStatus, StatusMeaning>> = {
  aborted: { label: '已中止', detail: 'turn 预算耗尽，输出可能不完整' },
  stopped: { label: '已停止', detail: '被外部停止' }
}

const WRAPPED_UP: StatusMeaning = { label: '已收尾', detail: '收到 turn 预算警告后在预算内自然收尾' }

function statusMeaning(outcome: { status: WorkerStatus; turnBudget?: WorkerTurnBudgetState }): StatusMeaning | undefined {
  return outcome.status === 'completed' && outcome.turnBudget?.phase === 'warned' ? WRAPPED_UP : STATUS_MEANINGS[outcome.status]
}

/** 独立标签形态，如"已收尾（收到 turn 预算警告后在预算内自然收尾）"；error 报错误文本。 */
export function renderStatusLabel(outcome: { status: WorkerStatus; error?: string; turnBudget?: WorkerTurnBudgetState }): string {
  if (outcome.status === 'error') return `错误: ${outcome.error ?? '未知'}`
  const meaning = statusMeaning(outcome)
  return meaning ? `${meaning.label}（${meaning.detail}）` : '完成'
}

/** 结果载体的正文：运行/排队提示、错误行、从未启动说明，或修剪后的结果。 */
export function renderOutcomeBody(outcome: {
  status: WorkerStatus
  result?: string
  error?: string
  stoppedWhileQueued: boolean
}): string {
  if (outcome.status === 'running') return 'Worker 仍在运行。用 worker_result 查询，或等完成通知。'
  if (outcome.status === 'queued') return 'Worker 排队中，等待并发空位。'
  if (outcome.status === 'error') return `错误: ${outcome.error ?? '未知'}`
  if (outcome.stoppedWhileQueued) return 'Worker 在排队期间被停止，从未开始执行。'
  // 真值判断而非 ??：空字符串正是 provider 出错时 run 携带的结果——不能让它
  // 原样穿过变成"完成但什么都没说"。
  const trimmed = outcome.result?.trim()
  return trimmed || '（无输出）'
}

/** 未被通报通道送达的 update，以缩进引用形式附在结果载体尾部。 */
export function renderUnannouncedUpdates(updates: readonly string[] | undefined): string {
  if (!updates?.length) return ''
  const quoted = updates
    .map((update) => update.split('\n').map((line) => `  ${line}`).join('\n'))
    .join('\n\n')
  return `\n\n该 Worker 运行期间发来的通报：\n\n${quoted}`
}

/** resume 拒绝语义（终态成员）的从句文案。 */
const RESUME_REFUSAL_CLAUSES: Record<string, string> = {
  'no-session': '它没有活动会话',
  'session-released': '它的会话已在保留窗口后释放'
}

/**
 * ask_parent 挂起问题的续跑指引。空串 = 没有问题。
 * 只在确实可以续跑时给出确切调用方式；终态拒绝时说明原因并建议重派。
 */
export function renderQuestionAffordance(workerId: string, question: string | undefined, refusal: string | undefined): string {
  if (!question) return ''
  const quoted = question.split('\n').map((line) => `  ${line}`).join('\n')
  if (refusal && refusal !== 'still-running' && refusal !== 'resume-queued') {
    const clause = RESUME_REFUSAL_CLAUSES[refusal] ?? '它已不可续跑'
    return (
      `\n\n该 Worker 结束前留下了问题，但已无法作答——${clause}：\n\n${quoted}\n\n` +
      '请携带必要上下文重新派发新 Worker。'
    )
  }
  return (
    `\n\n该 Worker 在等待一个回答：\n\n${quoted}\n\n` +
    `通过 subagent 工具的 resume: "${workerId}" 参数续跑，把你的回答作为 prompt 传入。`
  )
}

// ---------------------------------------------------------------------------
// 闸门依赖的结构化视图（由 SubagentService 的内部对象实现）
// ---------------------------------------------------------------------------

/** Worker 级身份与累计指标（跨 run 累计）。 */
export interface NotificationWorkerView {
  id: string
  description: string
  outputFile?: string
  toolUses: number
  tokensTotal: number
  compactionCount: number
  /** Worker 名下累计变更文件数（distinct 路径，方案 5.2 完成通知摘要）。 */
  filesChanged?: number
  /** 当前 resume 拒绝原因；undefined = 可续跑。 */
  resumeRefusal?: string
}

/** 被通知的那一个 run 的结局快照（live 引用，emit 时重读）。 */
export interface NotificationRunView {
  status: WorkerStatus
  result?: string
  error?: string
  startedAt: number
  completedAt?: number
  stoppedWhileQueued: boolean
  /** undefined once a later run replaced this one。 */
  pendingQuestion?: string
  turnBudget?: WorkerTurnBudgetState
  claimed: boolean
  consumed: boolean
  replaced: boolean
  /** running 或 queued：仍存活。 */
  active: boolean
  /** 未被通报通道送达的 update（结果载体仍欠的）。 */
  unannouncedUpdates: readonly string[]
  markUpdateAnnounced(message: string): void
}

/** 父会话通知汇点：集成层（AgentSessionService 侧）实现。 */
export interface ParentNotificationSink {
  /**
   * 向父会话注入 custom message。实现即 pi 的 session.sendCustomMessage，
   * 调用方已决定 deliverAs/triggerTurn，实现原样转发即可。
   */
  sendCustomMessage(
    message: { customType: string; content: string; display: boolean; details?: unknown },
    options?: { triggerTurn?: boolean; deliverAs?: 'steer' | 'followUp' | 'nextTurn' }
  ): void | Promise<void>
  /** 父会话压缩进行中（session.isCompacting）。 */
  isCompacting(): boolean
  /** 手动压缩排队中或压缩暂存消息泵未排空（pendingManualCompact / compaction prompts）。 */
  hasPendingCompactionWork(): boolean
}

// ---------------------------------------------------------------------------
// 格式化：通知文本
// ---------------------------------------------------------------------------

function joinNotificationLines(lines: Array<string | null>): string {
  return lines.filter((line): line is string => line != null).join('\n')
}

function tokensTotal(tokens: { input: number; output: number; cacheWrite: number } | number): number {
  return typeof tokens === 'number' ? tokens : tokens.input + tokens.output + tokens.cacheWrite
}

/** 完成通知的 XML 主体。 */
export function formatCompletionNotification(worker: NotificationWorkerView, run: NotificationRunView): string {
  if (run.stoppedWhileQueued) {
    return joinNotificationLines([
      '<worker-notification>',
      `<worker-id>${worker.id}</worker-id>`,
      '<status>排队期间被停止</status>',
      `<summary>Worker "${escapeXml(worker.description)}" 在排队期间被停止，从未开始执行</summary>`,
      '</worker-notification>'
    ])
  }

  const durationMs = run.completedAt ? run.completedAt - run.startedAt : 0
  const compactXml = worker.compactionCount ? `<compactions>${worker.compactionCount}</compactions>` : ''
  const filesXml = worker.filesChanged ? `<files_changed>${worker.filesChanged}</files_changed>` : ''
  const resultPreview = run.result
    ? run.result.length > NOTIFICATION_RESULT_PREVIEW_MAX
      ? run.result.slice(0, NOTIFICATION_RESULT_PREVIEW_MAX) + '\n……（已截断，用 worker_result 获取完整输出）'
      : run.result
    : '（无输出）'

  return joinNotificationLines([
    '<worker-notification>',
    `<worker-id>${worker.id}</worker-id>`,
    worker.outputFile ? `<transcript-file>${escapeXml(worker.outputFile)}</transcript-file>` : null,
    `<status>${escapeXml(renderStatusLabel(run))}</status>`,
    `<summary>Worker "${escapeXml(worker.description)}" ${escapeXml(renderStatusLabel(run))}</summary>`,
    `<result>${escapeXml(resultPreview)}</result>`,
    `<usage><total_tokens>${worker.tokensTotal}</total_tokens><tool_uses>${worker.toolUses}</tool_uses>${compactXml}${filesXml}<duration_ms>${durationMs}</duration_ms></usage>`,
    '</worker-notification>'
  ])
}

/** 运行中通报的 XML 主体。 */
export function formatUpdateNotification(worker: NotificationWorkerView, message: string): string {
  return joinNotificationLines([
    '<worker-update>',
    `<worker-id>${worker.id}</worker-id>`,
    `<summary>Worker "${escapeXml(worker.description)}" 发来通报</summary>`,
    `<message>${escapeXml(message)}</message>`,
    '</worker-update>',
    `该 Worker 仍在运行。可用 worker_steer 工具（worker_id: "${worker.id}"）向它注入转向消息，或让它继续。`
  ])
}

/** 完成通知尾部指针：未送达通报 + transcript 位置 + 收集方式 + 问题续跑指引。 */
function buildPointerLines(worker: NotificationWorkerView, run: NotificationRunView): string {
  if (run.stoppedWhileQueued) return ''
  const transcriptLine = worker.outputFile ? `\n完整过程记录：${worker.outputFile}` : ''
  return (
    renderUnannouncedUpdates(run.unannouncedUpdates) +
    `${transcriptLine}\n调用 worker_result（worker_id: "${worker.id}"）收集完整结果。` +
    renderQuestionAffordance(worker.id, run.pendingQuestion, worker.resumeRefusal)
  )
}

// ---------------------------------------------------------------------------
// 通知闸门
// ---------------------------------------------------------------------------

type PendingAnnouncement =
  | { kind: 'completion'; worker: NotificationWorkerView; run: NotificationRunView }
  | { kind: 'update'; worker: NotificationWorkerView; run: NotificationRunView; message: string }

/**
 * 单个父会话维度的通知闸门。多父会话并存时各持一个实例，互不干扰。
 *
 * 队列是有序数组而非按 Worker 键控：同一 Worker 的完成通知取代它自己的前一条
 * （原位替换保持到达顺序），不同 Worker 的通知是独立事实，到达顺序是父 Agent
 * 唯一能理解的顺序。
 */
export class WorkerNotificationGate {
  private pending: PendingAnnouncement[] = []
  private parentRunActive = false
  private disposed = false

  constructor(private readonly parent: ParentNotificationSink) {}

  /** 宣布一个 run 结束。run 显式传入而非从 Worker 现读——resume 可能已经取代了它。 */
  sendCompletion(worker: NotificationWorkerView, run: NotificationRunView): void {
    // 父会话已销毁：shutdown 路径上的 abort 会走到这里；此刻没有活动父 run，
    // 通知会作为不可召回的 followUp 直接发出。
    if (this.disposed) return
    if (!this.canAnnounceCompletion(run)) return
    if (this.parentRunActive) {
      this.withholdCompletion(worker, run)
      return
    }
    // 压缩防线（直投路径）：空闲态手动压缩不翻转 parentRunActive，而
    // sendCustomMessage 的 triggerTurn 分支直进 _startRun 与压缩无互斥——
    // 压缩窗口内直投会点燃真并发 run。与 flush() 同款复查，压缩中暂存等待放行。
    if (this.parent.isCompacting() || this.parent.hasPendingCompactionWork()) {
      this.withholdCompletion(worker, run)
      return
    }
    this.emitCompletion(worker, run)
  }

  /**
   * 完成通知是否仍是该 run 结局的正确通道。
   * claimed = 已有载体承诺投递（前台收集/resume 调用方），通知会重复；
   * consumed = 父已拉取；replaced = 被 resume 取代，取代它的 run 的完成才是该发的通知。
   */
  private canAnnounceCompletion(run: NotificationRunView): boolean {
    return !run.claimed && !run.consumed && !run.replaced
  }

  /** 暂存完成通知；同一 Worker 的前一条 completion 原位被取代。 */
  private withholdCompletion(worker: NotificationWorkerView, run: NotificationRunView): void {
    const entry: PendingAnnouncement = { kind: 'completion', worker, run }
    const existing = this.pending.findIndex((queued) => queued.kind === 'completion' && queued.worker.id === worker.id)
    if (existing === -1) this.pending.push(entry)
    else this.pending[existing] = entry
  }

  /** 宣布运行中 Worker 发来的通报。 */
  sendUpdate(worker: NotificationWorkerView, run: NotificationRunView, message: string): void {
    if (this.disposed) return
    if (!this.canAnnounceUpdate(run)) return
    if (this.parentRunActive) {
      this.pending.push({ kind: 'update', worker, run, message })
      return
    }
    // 压缩防线（直投路径），与 sendCompletion 同构。
    if (this.parent.isCompacting() || this.parent.hasPendingCompactionWork()) {
      this.pending.push({ kind: 'update', worker, run, message })
      return
    }
    this.emitUpdate(worker, run, message)
  }

  /**
   * 通报通道是否仍正确：claimed 的结局有阻塞中的载体在投递，通报随载体走；
   * 已终结的 run 有结局，每个结局载体（含完成通知）都会渲染它仍欠的内容——
   * 通报随之到达，而不是作为 Worker 已无法响应的"实时通报"。
   * 入队时查一次、emit 时再查一次：暂存期间 run 可能终结或被 claim。
   */
  private canAnnounceUpdate(run: NotificationRunView): boolean {
    return !run.claimed && run.active
  }

  /** 父 run 开始：通知暂存。 */
  onParentAgentStart(): void {
    this.parentRunActive = true
  }

  /** 暂存队列非空（内核做闸门条目惰性清理用）。 */
  get hasPending(): boolean {
    return this.pending.length > 0
  }

  /** 父 run settle：flush 暂存通知，每条重新检查时效。 */
  onParentAgentSettled(): void {
    this.parentRunActive = false
    this.flush()
  }

  /**
   * 父会话 compaction_end：压缩防线放行，flush。
   * 经 setImmediate 归一时序——自动压缩路径在 finally 才清理控制器
   * （emit compaction_end 在前），同步就地复查会把"压缩仍在进行"误判。
   */
  onParentCompactionEnd(): void {
    setImmediate(() => this.flush())
  }

  /** 终态：停止一切宣布（父会话销毁前调用，防止向已销毁会话投递）。 */
  dispose(): void {
    this.disposed = true
    this.pending.length = 0
  }

  private flush(): void {
    if (this.disposed) return
    const withheld = this.pending.splice(0)
    for (const entry of withheld) {
      // 压缩防线：emit 前复查。压缩中则该条及后续全部重新入闸门（保持顺序），
      // 等 compaction_end 放行——通知点燃的 run 与压缩真并发是必须防的时序。
      if (this.parent.isCompacting() || this.parent.hasPendingCompactionWork()) {
        this.pending.push(entry, ...withheld.slice(withheld.indexOf(entry) + 1))
        return
      }
      try {
        if (entry.kind === 'update') this.emitUpdate(entry.worker, entry.run, entry.message)
        else this.emitCompletion(entry.worker, entry.run)
      } catch (err) {
        console.error('[subagent] notification emit failed:', err)
      }
    }
  }

  private emitUpdate(worker: NotificationWorkerView, run: NotificationRunView, message: string): void {
    if (!this.canAnnounceUpdate(run)) return
    // 本通道送达该消息，结果载体不得重复渲染。
    run.markUpdateAnnounced(message)
    void this.parent.sendCustomMessage(
      {
        customType: WORKER_UPDATE_CUSTOM_TYPE,
        content: formatUpdateNotification(worker, message),
        display: true,
        details: { workerId: worker.id, description: worker.description, message }
      },
      { deliverAs: 'followUp', triggerTurn: true }
    )
  }

  private emitCompletion(worker: NotificationWorkerView, run: NotificationRunView): void {
    if (!this.canAnnounceCompletion(run)) return
    const notification = formatCompletionNotification(worker, run) + buildPointerLines(worker, run)
    void this.parent.sendCustomMessage(
      {
        customType: WORKER_NOTIFICATION_CUSTOM_TYPE,
        content: notification,
        display: true,
        details: {
          workerId: worker.id,
          description: worker.description,
          status: run.status,
          error: run.error,
          turnBudget: run.turnBudget
        }
      },
      { deliverAs: 'followUp', triggerTurn: true }
    )
  }
}

/** 截断 worker_result 全文到硬上限（超出尾部截断并注明）。 */
export function truncateWorkerResult(text: string): { text: string; truncated: boolean } {
  if (text.length <= WORKER_RESULT_MAX_CHARS) return { text, truncated: false }
  return {
    text: text.slice(0, WORKER_RESULT_MAX_CHARS) + `\n……（输出超过 ${WORKER_RESULT_MAX_CHARS} 字符上限，尾部已截断）`,
    truncated: true
  }
}

export { tokensTotal }
