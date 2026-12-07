/**
 * 子 Agent（Worker）跨进程类型契约。
 *
 * 三方共用：主进程 SubagentService（内核）、IPC/preload（传输）、渲染层 store 与 UI。
 * 字段语义以 docs/agent/agent-subagent-dev-plan.md 第 4/8 章为准。
 */

/** Worker 生命周期状态。queued = 并发限制排队中；stopped = 用户主动停止；aborted = 预算/系统中止。 */
export type WorkerStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'aborted'
  | 'stopped'
  | 'error'

/** 内置 Worker 类型。未知类型在派发时回退 general 并注明。 */
export type WorkerType = 'scout' | 'worker' | 'reviewer' | 'oracle' | 'general'

/** turn 预算快照；maxTurns 缺省表示不限。 */
export interface WorkerTurnBudget {
  maxTurns?: number
  used: number
  /** within=正常；warned=已发收尾警告；exhausted=被预算硬停 */
  phase: 'within' | 'warned' | 'exhausted'
}

/** lifetime 用量（逐轮累加；cacheRead 不累计——每轮重读前缀的瞬时值，求和会 N 倍虚增）。 */
export interface WorkerUsage {
  input: number
  output: number
  cacheWrite: number
  toolUses: number
  compactionCount: number
}

/** Worker 静态身份（事件归因用，随 workerMeta 传播）。 */
export interface WorkerMeta {
  type: WorkerType
  description: string
  parentSessionId: string
}

/**
 * Worker 注册表记录（IPC 传输形态，主进程内部对象可能是其超集）。
 * result 为最终 assistant 文本；前台派发完成时已内嵌在工具结果里，后台经通知通道。
 */
export interface WorkerRecord {
  id: string
  type: WorkerType
  /** 实际生效类型（未知类型回退 general 时与 type 不同则 UI 可注明，首版同值）。 */
  description: string
  parentSessionId: string
  /** Worker 自己的 pi 会话 id（≠ 父会话 id；事件路由区分用）。 */
  workerSessionId?: string
  status: WorkerStatus
  /** 后台运行标记；前台 Worker 完成前也出现在父会话工具流中。 */
  isBackground: boolean
  /** 当前活动一行描述（如"正在编辑 auth.ts"），运行中由事件流更新。 */
  currentActivity?: string
  turnBudget?: WorkerTurnBudget
  usage: WorkerUsage
  /** 最终回答全文（完成后可用；worker_result 截断上限 20KB）。 */
  result?: string
  error?: string
  /** 名下累计变更文件数（distinct 路径，完成通知与卡片摘要共用）。 */
  filesChanged?: number
  /** ask_parent 挂起的问题；非空时 UI 呈现提问挂起派生态，resume 作答后清空。 */
  pendingQuestion?: string
  /** notify_parent 通报（按时间序），作为卡片摘要区内时间线条目。 */
  updates: Array<{ message: string; at: number }>
  startedAt: number
  completedAt?: number
  /** 冻结恢复专用耗时：跨重启卡片没有真实 startedAt/completedAt 时间戳，
   *  经工具结果 details 恢复时直接携带；活记录缺省（由时间戳差值计算）。 */
  durationMs?: number
  /** 结果是否已被父 Agent 收集（影响 retention 窗口与 resume 可用性）。 */
  consumed: boolean
  /** 会话是否已释放（终态：不可 resume；transcript 仅只读查看）。 */
  sessionReleased: boolean
  /** 磁盘会话文件路径（outputFile 指针，释放后仍保留供只读加载）。 */
  outputFile?: string
  /** 派发它的父会话 subagent 工具调用 id：渲染层把消息流中的工具 part 关联到实时记录的主键。 */
  toolCallId?: string
  /** 装配时解析出的实际模型（覆盖或继承父会话）；排队中尚未装配时缺省。 */
  model?: { providerId: string; modelId: string; name?: string }
}

/** agent:worker-changed 事件负载。kind 驱动渲染层差异化更新。 */
export interface WorkerChangedPayload {
  parentSessionId: string
  kind: 'created' | 'status' | 'activity' | 'usage' | 'completed' | 'removed'
  worker: WorkerRecord
}

/** agent:event 扩展字段（附加在现有事件负载上，不改变顶层 sessionId = 父会话 id 的路由语义）。 */
export interface WorkerEventAttribution {
  workerId?: string
  workerSessionId?: string
  workerMeta?: WorkerMeta
}

/** IPC invoke 负载（agent:worker-* 通道族）。 */
export interface WorkerListRequest {
  sessionId: string
}

export interface WorkerTranscriptRequest {
  workerId: string
}

export interface WorkerSteerRequest {
  workerId: string
  message: string
  /** 用户经 UI 直达转向恒为 'user'；主 Agent 的 steer 在进程内直连，不经 IPC。 */
  source: 'user'
}

export interface WorkerAbortRequest {
  workerId: string
}

export interface WorkerResumeRequest {
  workerId: string
  prompt: string
}

/** 派生 UI 状态辅助：提问挂起是派生态而非独立 status。 */
export function isWorkerAwaitingAnswer(worker: Pick<WorkerRecord, 'pendingQuestion' | 'status'>): boolean {
  return worker.pendingQuestion !== undefined && worker.pendingQuestion.length > 0
    && worker.status !== 'running' && worker.status !== 'queued'
}

/** Worker 是否处于可交互的运行态（可转向/可停止）。 */
export function isWorkerActive(worker: Pick<WorkerRecord, 'status'>): boolean {
  return worker.status === 'running' || worker.status === 'queued'
}

/** 只读类型集合（徽章空心描边）与可写类型集合（浅色填充）的区分依据。 */
export function isReadOnlyWorkerType(type: WorkerType): boolean {
  return type === 'scout' || type === 'reviewer' || type === 'oracle'
}
