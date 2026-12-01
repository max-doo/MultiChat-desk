/**
 * 子 Agent（Worker）跨进程类型契约。
 *
 * 主进程 SubagentService、IPC 通道与渲染层共用。本文件不依赖 pi 类型——
 * pi 侧的结构在主进程边界处转换为这里的纯数据形状。
 * 设计依据见 docs/agent/agent-subagent-dev-plan.md。
 */

/** Worker 内置类型。未知类型回退 general 并在派发结果中注明。 */
export type WorkerType = 'scout' | 'worker' | 'reviewer' | 'oracle' | 'general'

export type WorkerStatus = 'queued' | 'running' | 'completed' | 'aborted' | 'stopped' | 'error'

export type WorkerRunKind = 'initial' | 'resume'

/** turn 预算执行相位：within 未预警 / warned 已警告 / exhausted 被预算打断。 */
export type WorkerTurnBudgetPhase = 'within' | 'warned' | 'exhausted'

export interface WorkerTurnBudget {
  maxTurns?: number
  used: number
  phase: WorkerTurnBudgetPhase
}

/** lifetime 用量（cacheRead 不累计——每轮重读累计前缀的瞬时值，求和会 N 倍虚增）。 */
export interface WorkerUsage {
  input: number
  output: number
  cacheWrite: number
}

/** resume 被拒绝的原因。 */
export type WorkerResumeRefusal =
  | 'unknown-worker'
  | 'still-running'
  | 'resume-queued'
  | 'no-session'
  | 'session-released'

/** 单次 run 的终态快照/进行中状态。 */
export interface WorkerRunView {
  kind: WorkerRunKind
  inBackground: boolean
  status: WorkerStatus
  startedAt: number
  completedAt?: number
  /** 结果文本（终态后可用）。 */
  result?: string
  error?: string
  /** 结果是否已被父收集（前台工具返回 / worker_result 拉取）。 */
  consumed: boolean
  /** 结果是否已有载体认领（前台 await 中），认领的结果不发完成通知。 */
  claimed: boolean
  /** 是否已被 resume 取代（旧 run 的通知不再投递）。 */
  replaced: boolean
  /** ask_parent 挂起的问题。 */
  pendingQuestion?: string
  /** notify_parent 通报的时间线（已注入父会话的条目带 announced 标记）。 */
  updates: string[]
  /** 已经 update 通道宣告的通报条数——完成通知只捎带此后的未送达部分。内部状态，渲染层不直接消费。 */
  announcedUpdates?: number
  turnBudget?: WorkerTurnBudget
  stoppedWhileQueued?: boolean
}

/** Worker 记录（注册表条目的渲染/IPC 投影）。 */
export interface WorkerRecord {
  id: string
  parentSessionId: string
  workerSessionId?: string
  type: WorkerType
  /** 未知类型回退 general 时保留原始请求值。 */
  requestedType?: string
  description: string
  status: WorkerStatus
  inBackground: boolean
  run: WorkerRunView
  /** lifetime 指标（跨 resume 累计）。 */
  usage: WorkerUsage
  toolUses: number
  compactionCount: number
  /** 当前活动描述（如"正在编辑 auth.ts"），空闲为空串。 */
  currentActivity: string
  createdAt: number
  outputFile?: string
  sessionReleased: boolean
  modelLabel?: string
}

/** `agent:worker-changed` 广播负载。 */
export interface WorkerChangedEvent {
  parentSessionId: string
  workerId: string
  /** 变化类别：创建/状态迁移/用量心跳/释放。 */
  cause: 'created' | 'status' | 'progress' | 'released' | 'removed'
  record: WorkerRecord
}

/** `agent:event` 扩展字段（worker 归因）。 */
export interface WorkerEventMeta {
  type: WorkerType
  description: string
  parentSessionId: string
}

// ---------- IPC 负载 ----------

export interface WorkerListRequest {
  sessionId: string
}

export interface WorkerTranscriptRequest {
  workerId: string
}

export interface WorkerSteerRequest {
  workerId: string
  message: string
  source: 'user'
}

export interface WorkerAbortRequest {
  workerId: string
}

export interface WorkerResumeRequest {
  workerId: string
  prompt: string
}

/** Worker 会话身份自定义条目（不写 pi header.parentSession——那是 fork 血统）。 */
export const WORKER_ORIGIN_CUSTOM_TYPE = 'worker_origin'

export interface WorkerOriginCustomData {
  workerId: string
  parentSessionId: string
  workerType: WorkerType
  description: string
  createdAt: number
}
