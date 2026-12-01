/**
 * subagentNotification.ts — 完成/通报通知的父会话注入闸门。
 *
 * 逐行对照翻译自 gotgenes `observation/notification.ts`（scratch/subagent-research/），
 * 适配点：pi host 的 pi.sendMessage 替换为集成层注入的 ParentNotificationSink；
 * 压缩防线是 MultiDeck 特有增量（sendCustomMessage 的 triggerTurn:true 无压缩守卫，
 * 而 agent_settled 恰好是手动压缩 flush 触发点——通知点燃的 run 不得与压缩并发）。
 *
 * 关键隐契约（改动前必须理解）：
 * - 投递方式固定 deliverAs: 'followUp' + triggerTurn: true——false 时只落盘不触发 run，
 *   "完成通知被主 Agent 阅读并整合"永远不会发生。
 * - 父 run 进行中暂存不投递：pi 的注入是不可召回的 followUp 队列，父若在投递前
 *   已自行拉取结果会收到两遍；settle 后 flush 时逐条重读最新状态。
 * - 同一 Worker 的 completion 通知可被其后续 resume 取代（新事实覆盖旧事实）；
 *   update 是两两不同的独立事实，互不取代。
 * - 前台已收集/被 claim 的结果不发通知（载体已在 delivering）。
 */

import type { WorkerRecord, WorkerRunView } from '../../shared/types/subagent'

/** 通知预览的结果截断上限（字符）。 */
export const NOTIFICATION_RESULT_PREVIEW_MAX = 2000
/** worker_result 工具返回的结果全文中继上限（字符）。 */
export const WORKER_RESULT_MAX_CHARS = 20 * 1024
/** notify_parent 单条通报上限（字符）。 */
export const UPDATE_MESSAGE_MAX_LENGTH = 2000

export interface ParentNotificationSink {
  /**
   * 向父会话注入 custom message。集成层实现（session.sendCustomMessage 直转）。
   * 注意：实现必须是 fire-and-forget 语义，异常自行吞咽——通知通道不得反噬 Worker 生命周期。
   */
  sendCustomMessage(
    msg: { customType: string; content: string; display: boolean; details?: unknown },
    opts: { triggerTurn: boolean; deliverAs?: 'steer' | 'followUp' | 'nextTurn' }
  ): void
  /** 父会话压缩实时状态（flush 前逐条复查）。 */
  isCompacting(): boolean
  /** 手动压缩排队标志（AgentSessionService 特有，排队即视同压缩中）。 */
  hasQueuedCompaction(): boolean
}

/**
 * 一条被暂存的通知，持有其宣称的 run 对象引用——resume 可能在 flush 前取代它，
 * flush 时重读的是这条 run 自己的终态，而非 Worker 当前 run。
 */
type PendingAnnouncement =
  | { kind: 'completion'; record: WorkerRecord; run: WorkerRunView }
  | { kind: 'update'; record: WorkerRecord; run: WorkerRunView; message: string }

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function statusLabel(run: WorkerRunView): string {
  if (run.stoppedWhileQueued) return 'stopped-before-start'
  return run.status
}

/** 格式化 <worker-notification> 完成通知（供父模型解析的结构化 XML）。 */
export function formatWorkerNotification(record: WorkerRecord, run: WorkerRunView): string {
  if (run.stoppedWhileQueued) {
    return [
      '<worker-notification>',
      `<worker-id>${record.id}</worker-id>`,
      '<status>stopped-before-start</status>',
      `<summary>Worker "${escapeXml(record.description)}" 在排队中被停止，从未运行</summary>`,
      '</worker-notification>'
    ].join('\n')
  }

  const durationMs = run.completedAt ? run.completedAt - run.startedAt : 0
  const totalTokens = record.usage.input + record.usage.output + record.usage.cacheWrite
  const budgetNote =
    run.turnBudget?.maxTurns != null
      ? `，turn ${run.turnBudget.used}/${run.turnBudget.maxTurns}${run.turnBudget.phase === 'exhausted' ? '（预算耗尽中止）' : ''}`
      : ''

  const resultText = run.result ?? ''
  const preview =
    resultText.length > NOTIFICATION_RESULT_PREVIEW_MAX
      ? resultText.slice(0, NOTIFICATION_RESULT_PREVIEW_MAX) + '\n……（已截断，用 worker_result 获取完整输出）'
      : resultText || '（无文本输出）'

  const lines = [
    '<worker-notification>',
    `<worker-id>${record.id}</worker-id>`,
    `<status>${escapeXml(statusLabel(run))}</status>`,
    `<summary>Worker "${escapeXml(record.description)}"（${record.type}）${run.status}${budgetNote}</summary>`,
    `<result>${escapeXml(preview)}</result>`,
    `<usage><total_tokens>${totalTokens}</total_tokens><tool_uses>${record.toolUses}</tool_uses><compactions>${record.compactionCount}</compactions><duration_ms>${durationMs}</duration_ms></usage>`
  ]
  if (record.outputFile) lines.push(`<transcript>${escapeXml(record.outputFile)}</transcript>`)
  if (run.error) lines.push(`<error>${escapeXml(run.error)}</error>`)
  lines.push('</worker-notification>')
  return lines.join('\n')
}

/** 格式化 <worker-update> 通报（Worker 仍在运行，父的下一步是 steer 或放任，不是收集）。 */
export function formatWorkerUpdate(record: WorkerRecord, message: string): string {
  return [
    '<worker-update>',
    `<worker-id>${record.id}</worker-id>`,
    `<summary>Worker "${escapeXml(record.description)}" 发来通报</summary>`,
    `<message>${escapeXml(message)}</message>`,
    '</worker-update>',
    `该 Worker 仍在运行。可用 worker_steer("${record.id}", "...") 改变其方向，或让其继续。`
  ].join('\n')
}

/** completion 通知尾部：通报搭乘、transcript 指针与收集指引。 */
function completionPointerLines(record: WorkerRecord, run: WorkerRunView): string {
  let text = ''
  // 未送达通报随完成通知一并捎带（announce 过的已由 update 通道送达，不重复）。
  const unannounced = run.updates.slice(run.announcedUpdates ?? 0)
  for (const update of unannounced) {
    text += `\n<worker-update-log>${escapeXml(update)}</worker-update-log>`
  }
  if (run.pendingQuestion) {
    text +=
      `\n<pending-question>${escapeXml(run.pendingQuestion)}</pending-question>` +
      `\n该 Worker 提问后挂起。用 subagent({ resume: "${record.id}", prompt: "你的答复" }) 答复并续跑。`
  } else if (run.status === 'completed' || run.status === 'aborted') {
    text += `\n用 worker_result("${record.id}") 获取完整结果。`
  }
  return text
}

/**
 * 单个父会话的通知闸门。
 *
 * 生命周期与父会话绑定：父销毁时 dispose()，之后的到达一律丢弃——
 * 那些都是销毁期 abort 触发的尾声，投递出去就是不可召回的孤儿 followUp。
 */
export class WorkerNotificationGate {
  private pending: PendingAnnouncement[] = []
  private parentRunActive = false
  private disposed = false

  constructor(private readonly sink: ParentNotificationSink) {}

  /** 父会话 agent run 开始：进入暂存态。 */
  onParentAgentStart(): void {
    this.parentRunActive = true
  }

  /** 父会话 agent run 落定：flush 暂存（逐条重读最新状态）。 */
  onParentAgentSettled(): void {
    this.parentRunActive = false
    this.flush()
  }

  /** 压缩结束：重新尝试 flush（压缩期间被重新入闸的通知在此放行）。 */
  onParentCompactionEnd(): void {
    this.flush()
  }

  /**
   * 一个 run 终结。run 显式传入而非读 record 当前值——resume 可能已替换它，
   * 该 run 自己的完成才是本次应宣告的事实。
   */
  sendCompletion(record: WorkerRecord, run: WorkerRunView): void {
    if (this.disposed) return
    if (!canAnnounceCompletion(run)) return
    if (this.parentRunActive || this.compactionActive()) {
      this.withholdCompletion(record, run)
      return
    }
    this.emitCompletion(record, run)
  }

  /** Worker 运行中发来的通报。 */
  sendUpdate(record: WorkerRecord, run: WorkerRunView, message: string): void {
    if (this.disposed) return
    if (!canAnnounceUpdate(run)) return
    if (this.parentRunActive || this.compactionActive()) {
      this.pending.push({ kind: 'update', record, run, message })
      return
    }
    this.emitUpdate(record, run, message)
  }

  /** 终态：停止一切宣告。dispose 后到达的通知全部丢弃。 */
  dispose(): void {
    this.disposed = true
    this.pending.length = 0
  }

  private compactionActive(): boolean {
    try {
      return this.sink.isCompacting() || this.sink.hasQueuedCompaction()
    } catch {
      // 状态读取失败按压缩中处理（fail-closed，通知延迟好于与压缩并发）。
      return true
    }
  }

  /** completion 在同 Worker 已暂存条目上原位取代——resume 的新事实覆盖旧事实。 */
  private withholdCompletion(record: WorkerRecord, run: WorkerRunView): void {
    const entry: PendingAnnouncement = { kind: 'completion', record, run }
    const existing = this.pending.findIndex((queued) => queued.kind === 'completion' && queued.record.id === record.id)
    if (existing === -1) this.pending.push(entry)
    else this.pending[existing] = entry
  }

  private flush(): void {
    if (this.disposed) return
    // 压缩防线：agent_settled 与手动压缩 flush 同 tick 竞逐，压缩中全部重新入闸。
    if (this.compactionActive()) return
    const withheld = this.pending.splice(0)
    for (const entry of withheld) {
      try {
        if (entry.kind === 'update') this.emitUpdate(entry.record, entry.run, entry.message)
        else this.emitCompletion(entry.record, entry.run)
      } catch {
        // 单条投递失败不阻塞其余通知；通道本身 fire-and-forget。
      }
    }
  }

  private emitUpdate(record: WorkerRecord, run: WorkerRunView, message: string): void {
    // 投递前重读：run 可能已终结/被认领——终结后通报随结果载体走，不再单独 announce。
    if (!canAnnounceUpdate(run)) return
    run.announcedUpdates = (run.announcedUpdates ?? 0) + 1
    this.sink.sendCustomMessage(
      {
        customType: 'worker-update',
        content: formatWorkerUpdate(record, message),
        display: true
      },
      { deliverAs: 'followUp', triggerTurn: true }
    )
  }

  private emitCompletion(record: WorkerRecord, run: WorkerRunView): void {
    if (!canAnnounceCompletion(run)) return
    const body = formatWorkerNotification(record, run)
    const pointers = run.stoppedWhileQueued ? '' : completionPointerLines(record, run)
    this.sink.sendCustomMessage(
      {
        customType: 'worker-notification',
        content: body + pointers,
        display: true
      },
      { deliverAs: 'followUp', triggerTurn: true }
    )
  }
}

/**
 * 完成通知是否仍是该 run 结果的正确通道。
 * claimed：载体已认领（前台 await 中），通知会重复；
 * consumed：父已拉取过；replaced：已被 resume 取代，应宣告的是新 run 的完成。
 */
function canAnnounceCompletion(run: WorkerRunView): boolean {
  return !run.claimed && !run.consumed && !run.replaced
}

/**
 * 通报是否仍应宣告：claimed 的 run 正被阻塞载体交付，通报随结果走；
 * 已终结的 run 其结果载体（含完成通知）会渲染未送达通报。
 */
function canAnnounceUpdate(run: WorkerRunView): boolean {
  return !run.claimed && (run.status === 'running' || run.status === 'queued')
}
