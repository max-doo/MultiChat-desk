/**
 * SubagentService —— 子 Agent（Worker）内核。
 *
 * 职责（docs/agent/agent-subagent-dev-plan.md 第 3/4/5 章）：
 * WorkerRecord 注册表（按父会话分组隔离）、前台/后台派发、并发限制、
 * turn 循环驱动、steer/resume/abort、retention 清理、provider 错误检测与
 * lifetime 用量累计、通知闸门。
 *
 * 边界（worker B 集成契约）：本服务不认识 createAgentSession/PermissionEngine/
 * wireSession——子会话装配经注入的 ChildSessionAssembler 委托集成层；父会话状态
 * 经注入的 ParentHandle 查询。接口注释标注了集成层的实现义务。
 *
 * 对照翻译对象：scratch/subagent-research/gotgenes/src/lifecycle/{subagent,
 * subagent-run,subagent-manager,concurrency-limiter}.ts。裁剪掉 workspace provider/
 * pi host/widget 集成（MultiDeck 首版无工作区隔离），保留测试烧出来的隐契约。
 */

import type { AgentSession } from '@earendil-works/pi-coding-agent'
import type {
  WorkerChangedPayload,
  WorkerRecord,
  WorkerStatus,
  WorkerType
} from '../../shared/types/subagent'
import {
  normalizeMaxTurns,
  isBelowMinimumTurns,
  MIN_MAX_TURNS,
  DEFAULT_WRAP_UP_TURNS,
  WorkerTurnDriver,
  type TurnLoopResult,
  type WorkerTurnBudgetState
} from './subagentLifecycle'
import {
  WorkerNotificationGate,
  renderOutcomeBody,
  renderQuestionAffordance,
  renderUnannouncedUpdates,
  truncateWorkerResult,
  type NotificationRunView,
  type NotificationWorkerView,
  type ParentNotificationSink
} from './subagentNotification'
import { PARENT_SIDE_TOOL_NAMES, resolveWorkerType, toolAllowlist, type WorkerTypeDef } from './subagentTypes'

// ---------------------------------------------------------------------------
// 集成层注入接口（worker B 在 AgentSessionService 侧实现）
// ---------------------------------------------------------------------------

/** 父会话句柄：通知汇点 + 压缩状态查询 + cwd 继承源。 */
export interface ParentHandle extends ParentNotificationSink {
  readonly sessionId: string
  /** 父会话工作目录——Worker cwd 继承源（首版同 cwd，不做 workspace 隔离）。 */
  readonly cwd: string
}

/**
 * 子会话装配参数。集成层义务（worker B，见方案文档第 5 章）：
 * - 进程内 createAgentSession，复用父会话 modelRuntime（凭证/鉴权继承）与
 *   settingsManager；会话文件落同一 sessionsDir；PermissionEngine 审批、写锁、
 *   文件变更捕获、事件转发按 wireSession 同款逻辑接线，事件负载携带
 *   workerId/parentSessionId/workerMeta 归因字段。
 * - excludeTools 加入防递归 denylist；allowlist 语义见 subagentTypes.ts 头注释
 *   （严格 allowlist 下 customTools 同样被过滤，notify_parent/ask_parent
 *   已在 allowlist 内）。
 * - Worker 会话不得进入 evictIdleSessions 空闲淘汰池（常态 idle 等 resume，
 *   入池即成首选淘汰对象，retention 承诺形同虚设）。
 * - sessionManager.appendCustomEntry 写入 worker_origin 身份条目（data 含
 *   workerId/parentSessionId/workerType/description）——不写 pi
 *   header.parentSession（那是 fork 血统）。
 * - permissionMode 继承派发时父会话模式（快照，不随后续切换变化）。
 */
export interface ChildAssemblyParams {
  workerId: string
  parentSessionId: string
  workerType: WorkerTypeDef
  description: string
  /** 继承父会话 cwd。 */
  cwd: string
  /** 完整模型 ID 覆盖；undefined = 继承父会话模型。 */
  modelId?: string
  /** 严格 allowlist（已展开平台 shell 名）；null = 不限工具（用 +shell 修饰器形态）。 */
  tools: readonly string[] | null
  /** 防递归 denylist。 */
  excludeTools: readonly string[]
  /** 角色层提示词文本——集成层按方案 4.2 四层装配包进系统提示词。 */
  roleInstructions: string
  /** 子会话协议工具定义（notify_parent/ask_parent，subagentTools 工厂构造）。 */
  childToolDefinitions: unknown[]
  /** 父会话 permissionMode 快照（由集成层在装配时自行读取填充，本字段仅留扩展位）。 */
  permissionModeSnapshot?: string
}

/** 装配产物：born-complete 的子会话句柄。 */
export interface ChildSessionHandle {
  session: AgentSession
  /** Worker 自己的 pi 会话 id（≠ 父会话 id；事件路由区分用）。 */
  workerSessionId: string
  /** 磁盘会话 JSONL 路径（transcript 指针，释放后保留供只读查看）。 */
  outputFile?: string
}

/** 子会话装配工厂——由集成层实现（worker B）。 */
export type ChildSessionAssembler = (params: ChildAssemblyParams) => Promise<ChildSessionHandle>

export interface SubagentServiceDeps {
  assembleChild: ChildSessionAssembler
  /** 按父会话 id 取句柄；父会话不存在时返回 undefined（派发立即报错）。 */
  getParentHandle: (parentSessionId: string) => ParentHandle | undefined
  emitChanged: (payload: WorkerChangedPayload) => void
  /**
   * 读取该 Worker 名下累计变更文件数（distinct 路径，含已完成的全部 turn）。
   * 集成层义务：turnFileChanges 是 per-turn 快照会被清空，必须在 finalize 时
   * 累计 distinct 文件路径——finishRun/通知/卡片摘要共用此口径（方案 5.2）。
   */
  getWorkerFilesChanged?: (workerId: string) => number | undefined
  /**
   * 终局快照的异步变体（时序竞态修复）：集成层的 filesChangedPaths 填充发生在
   * pendingFileChangePersist 异步链里，agent_end 触发后 turn 循环随即 resolve，
   * finishRun 的同步快照必然跑在 finalize 落账之前——跑得快的 worker（单窗口期
   * 内终结）末轮账永远缺席。集成层实现义务：先 await 该 worker 会话当前的
   * pendingFileChangePersist 链（带超时兜底，参考 pendingCaptures 的 race 模式），
   * 再读计数。未装配过会话的 run（装配失败/开始前中止）无账可等，直接 resolve。
   */
  waitWorkerFilesChanged?: (workerId: string) => Promise<number | undefined>
  /**
   * 按 workerId 归因维度清理悬挂审批（PermissionEngine 审批按 worker 自己的
   * pi 会话 id 挂载，按父会话取消匹配不到）。abort/销毁时调用——不清会残留
   * 僵尸审批卡，事后"允许"在僵尸会话上执行写操作。
   */
  cancelWorkerApprovals?: (workerId: string) => void
  /** 可调参数（默认见常量）；测试可覆盖。 */
  maxBackgroundConcurrent?: number
  maxBackgroundPerParent?: number
  maxForegroundConcurrent?: number
  maxQueuedBackground?: number
  maxSpawnsPerRun?: number
  consumedRetentionMs?: number
  unconsumedRetentionMs?: number
  sweepIntervalMs?: number
}

// ---------------------------------------------------------------------------
// 常量（方案文档 4.5/4.7 节）
// ---------------------------------------------------------------------------

const DEFAULT_MAX_BACKGROUND_CONCURRENT = 4
const DEFAULT_MAX_BACKGROUND_PER_PARENT = 3
const DEFAULT_MAX_FOREGROUND_CONCURRENT = 2
/** FIFO 队列容量上限，溢出直接返回错误文本（背压：主 Agent 应消化再派）。 */
const DEFAULT_MAX_QUEUED_BACKGROUND = 8
/** 单 run 累计派生上限（run 指父会话一次 agent run，agent_start 重置）。 */
const DEFAULT_MAX_SPAWNS_PER_RUN = 32
const DEFAULT_CONSUMED_RETENTION_MS = 10 * 60_000
const DEFAULT_UNCONSUMED_RETENTION_MS = 12 * 60 * 60_000
const DEFAULT_SWEEP_INTERVAL_MS = 5 * 60_000

/** description 硬截断长度（命名契约：中文短标题，模型引导 2-8 字，兜底 12 字）。 */
export const WORKER_DESCRIPTION_MAX_CHARS = 12

// ---------------------------------------------------------------------------
// 内部对象
// ---------------------------------------------------------------------------

interface WorkerRunUpdate {
  message: string
  announced: boolean
  at: number
}

/**
 * 一个 run（初始派发或一次 resume）：结局与句柄。
 * 语义对照 gotgenes subagent-run.ts；裁剪掉 workspaceNotice/CarrierClaim 多载体
 * 机制（MultiDeck 前台只有一个调用方载体，布尔 claimed 足够）。
 */
export class WorkerRun implements NotificationRunView {
  private readonly controller = new AbortController()
  private detachCallerSignal?: () => void

  private _status: WorkerStatus = 'queued'
  get status(): WorkerStatus { return this._status }

  result?: string
  error?: string
  startedAt: number = Date.now()
  completedAt?: number

  private _stoppedWhileQueued = false
  get stoppedWhileQueued(): boolean { return this._stoppedWhileQueued }

  private _pendingQuestion?: string
  /** undefined once a later run replaced this one。 */
  get pendingQuestion(): string | undefined { return this._replaced ? undefined : this._pendingQuestion }

  private _replaced = false
  get replaced(): boolean { return this._replaced }

  turnBudget?: WorkerTurnBudgetState

  private readonly updates: WorkerRunUpdate[] = []
  get unannouncedUpdates(): readonly string[] {
    return this.updates.filter((update) => !update.announced).map((update) => update.message)
  }

  private _consumedAt?: number
  get consumedAt(): number | undefined { return this._consumedAt }
  get consumed(): boolean { return this._consumedAt != null }

  private _claimed = false
  get claimed(): boolean { return this._claimed }

  constructor(
    readonly kind: 'initial' | 'resume',
    readonly inBackground: boolean
  ) {}

  get signal(): AbortSignal { return this.controller.signal }
  get aborted(): boolean { return this.controller.signal.aborted }

  /** active = running 或 queued。 */
  get active(): boolean { return this._status === 'running' || this._status === 'queued' }
  get isRunning(): boolean { return this._status === 'running' }

  start(startedAt: number, callerSignal: AbortSignal | undefined, onCallerAbort: () => void): void {
    this._status = 'running'
    this.startedAt = startedAt
    if (!callerSignal) return
    // 已击发的 signal 不会再触发——直接拉自己的杠杆；onCallerAbort 不重复调用。
    if (callerSignal.aborted) {
      this.controller.abort()
      return
    }
    const listener = (): void => onCallerAbort()
    callerSignal.addEventListener('abort', listener, { once: true })
    this.detachCallerSignal = () => callerSignal.removeEventListener('abort', listener)
  }

  abortLever(): void { this.controller.abort() }

  markCompleted(result: string, at?: number): void {
    this.result = result
    this.completedAt ??= at ?? Date.now()
    if (this._status !== 'stopped') this._status = 'completed'
  }

  markAborted(result: string, at?: number): void {
    this.result = result
    this.completedAt ??= at ?? Date.now()
    if (this._status !== 'stopped') this._status = 'aborted'
  }

  markError(error: unknown, at?: number): void {
    this.error = error instanceof Error ? error.message : String(error)
    this.completedAt ??= at ?? Date.now()
    if (this._status !== 'stopped') this._status = 'error'
  }

  markStopped(at?: number): void {
    this._status = 'stopped'
    this.completedAt = at ?? Date.now()
  }

  /** 仍在等并发空位的 run 被停止；只有真正还在 queued 的才记"从未启动"。 */
  stopQueued(at?: number): void {
    if (this._status === 'queued') this._stoppedWhileQueued = true
    this.markStopped(at)
  }

  setPendingQuestion(question: string | undefined): void { this._pendingQuestion = question }
  markReplaced(): void { this._replaced = true }
  /** 幂等——保留首次收集时间（??=），重读不推进 retention 时钟。 */
  markConsumed(at?: number): void { this._consumedAt ??= at ?? Date.now() }
  claim(): void { this._claimed = true }

  /** 记录一条通报；时间线副本由 WorkerEntry 维护，本 ledger 只追踪送达状态。 */
  recordUpdate(message: string): void {
    this.updates.push({ message, announced: false, at: Date.now() })
  }

  /** 通报通道送达了这条消息，结果载体不得重复渲染；同文案两条各是独立事实。 */
  markUpdateAnnounced(message: string): void {
    const owed = this.updates.find((update) => !update.announced && update.message === message)
    if (owed) owed.announced = true
  }

  release(): void {
    this.detachCallerSignal?.()
    this.detachCallerSignal = undefined
  }
}

/** Worker 注册表条目（进程内全量；IPC 传输形态是 WorkerRecord 快照）。 */
export class WorkerEntry implements NotificationWorkerView {
  currentRun: WorkerRun
  session?: ChildSessionHandle
  turnDriver?: WorkerTurnDriver
  usage = { input: 0, output: 0, cacheWrite: 0, toolUses: 0, compactionCount: 0 }
  currentActivity?: string
  sessionReleased = false
  releasedOutputFile?: string
  readonly startedAt = Date.now()
  promise?: Promise<void>
  /** 通报时间线（WorkerCard 摘要区展示，含已送达与未送达的全部通报）。 */
  readonly timeline: Array<{ message: string; at: number }> = []
  /** 派生该 Worker 的父会话工具调用 id（worker ↔ 工具调用卡片关联）。 */
  toolCallId?: string
  /** 未知的请求类型名（回退 general 时注明用）。 */
  requestedType?: string
  /** 释放进行中的重入守卫（retention sweep 与销毁路径可能竞态）。 */
  releaseInFlight?: Promise<void>
  private unsubscribeMetrics?: () => void
  private readonly pendingSteers: string[] = []

  constructor(
    readonly id: string,
    readonly type: WorkerType,
    readonly typeDef: WorkerTypeDef,
    readonly description: string,
    readonly parentSessionId: string,
    isBackground: boolean
  ) {
    this.currentRun = new WorkerRun('initial', isBackground)
  }

  // --- NotificationWorkerView ---
  get outputFile(): string | undefined { return this.session?.outputFile ?? this.releasedOutputFile }
  get tokensTotal(): number { return this.usage.input + this.usage.output + this.usage.cacheWrite }
  get toolUses(): number { return this.usage.toolUses }
  get compactionCount(): number { return this.usage.compactionCount }
  /** finishRun 时由服务从集成层快照的变更文件数（WorkerEntry 自身不读集成层）。 */
  filesChanged?: number

  /**
   * 可续跑性判定，按续跑门禁的检查顺序：
   * 运行中在前（run 转 running 早于会话创建），排队 resume 其次；终态拒绝在后。
   */
  get resumeRefusal(): string | undefined {
    if (this.currentRun.isRunning) return 'still-running'
    if (this.currentRun.status === 'queued') return this.currentRun.kind === 'resume' ? 'resume-queued' : 'no-session'
    if (!this.session) return this.sessionReleased ? 'session-released' : 'no-session'
    return undefined
  }

  get isBackground(): boolean { return this.currentRun.inBackground }

  queueSteer(message: string): void { this.pendingSteers.push(message) }

  flushPendingSteers(): void {
    for (const message of this.pendingSteers.splice(0)) {
      this.session?.session.steer(message).catch(() => undefined)
    }
  }

  attachMetrics(unsubscribe: () => void): void {
    this.unsubscribeMetrics?.()
    this.unsubscribeMetrics = unsubscribe
  }

  detachMetrics(): void {
    this.unsubscribeMetrics?.()
    this.unsubscribeMetrics = undefined
  }
}

/** FIFO 并发准入闸（对照 concurrency-limiter.ts）：只知道活跃数与等待队列。 */
class ConcurrencyGate {
  private active = 0
  private readonly pending: Array<{ start: () => void; settle: () => void }> = []

  constructor(private readonly getLimit: () => number) {}

  get queuedCount(): number { return this.pending.length }

  /** 入队；slot 空闲即同步启动。promise 随任务 settle（被 clear 丢弃则提前 resolve）。 */
  schedule(task: () => Promise<void>): Promise<void> {
    let resolvePromise!: () => void
    let rejectPromise!: (err: unknown) => void
    const promise = new Promise<void>((resolve, reject) => {
      resolvePromise = resolve
      rejectPromise = reject
    })
    this.pending.push({
      start: () => {
        this.active++
        task()
          .then(resolvePromise, rejectPromise)
          .finally(() => {
            this.active--
            this.recheck()
          })
      },
      settle: resolvePromise
    })
    this.recheck()
    return promise
  }

  recheck(): void {
    while (this.active < this.getLimit()) {
      const next = this.pending.shift()
      if (!next) break
      next.start()
    }
  }

  /** 丢弃全部等待任务（shutdown 路径）。 */
  clear(): void {
    for (const task of this.pending.splice(0)) task.settle()
  }
}

// ---------------------------------------------------------------------------
// 派发参数与结果
// ---------------------------------------------------------------------------

export interface SpawnWorkerParams {
  parentSessionId: string
  workerType: string
  prompt: string
  description?: string
  modelId?: string
  maxTurns?: number
  runInBackground?: boolean
  resumeWorkerId?: string
  /** 父会话该次工具调用的 AbortSignal（前台派发的中止接线）。 */
  signal?: AbortSignal
  /** 派生该 Worker 的工具调用 id（归因）。 */
  toolCallId?: string
}

/** 一次派发/续跑的执行参数。 */
interface SpawnExecution {
  prompt: string
  maxTurns?: number
  modelId?: string
  callerSignal?: AbortSignal
}

export interface SpawnOutcome {
  /** 即时错误文本（超限/父会话缺失等）；非空则未派发。 */
  error?: string
  workerId?: string
  /** 类型回退/低预算抬升等需要写进工具结果的注明。 */
  notes: string[]
  /** 登记后状态：queued（后台排队）/ running。 */
  status?: WorkerStatus
}

/** 前台收集的结局。 */
export interface ForegroundOutcome {
  workerId: string
  status: WorkerStatus
  result?: string
  error?: string
  turnBudget?: WorkerTurnBudgetState
  toolUses: number
  tokensTotal: number
  compactionCount: number
  durationMs: number
  pendingQuestion?: string
  outputFile?: string
}

// ---------------------------------------------------------------------------
// SubagentService
// ---------------------------------------------------------------------------

export class SubagentService {
  private readonly workers = new Map<string, WorkerEntry>()
  private readonly gates = new Map<string, WorkerNotificationGate>()
  private readonly spawnCountByParent = new Map<string, number>()
  private readonly backgroundGate: ConcurrencyGate
  private foregroundActive = 0
  private readonly sweepTimer: ReturnType<typeof setInterval>
  private disposed = false

  private readonly maxBackgroundConcurrent: number
  private readonly maxBackgroundPerParent: number
  private readonly maxForegroundConcurrent: number
  private readonly maxQueuedBackground: number
  private readonly maxSpawnsPerRun: number
  private readonly consumedRetentionMs: number
  private readonly unconsumedRetentionMs: number

  constructor(private readonly deps: SubagentServiceDeps) {
    this.maxBackgroundConcurrent = deps.maxBackgroundConcurrent ?? DEFAULT_MAX_BACKGROUND_CONCURRENT
    this.maxBackgroundPerParent = deps.maxBackgroundPerParent ?? DEFAULT_MAX_BACKGROUND_PER_PARENT
    this.maxForegroundConcurrent = deps.maxForegroundConcurrent ?? DEFAULT_MAX_FOREGROUND_CONCURRENT
    this.maxQueuedBackground = deps.maxQueuedBackground ?? DEFAULT_MAX_QUEUED_BACKGROUND
    this.maxSpawnsPerRun = deps.maxSpawnsPerRun ?? DEFAULT_MAX_SPAWNS_PER_RUN
    this.consumedRetentionMs = deps.consumedRetentionMs ?? DEFAULT_CONSUMED_RETENTION_MS
    this.unconsumedRetentionMs = deps.unconsumedRetentionMs ?? DEFAULT_UNCONSUMED_RETENTION_MS
    this.backgroundGate = new ConcurrencyGate(() => this.maxBackgroundConcurrent)
    this.sweepTimer = setInterval(() => this.sweep(), deps.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS)
    this.sweepTimer.unref?.()
  }

  // ------------------------------------------------------------------
  // 查询
  // ------------------------------------------------------------------

  getWorker(workerId: string): WorkerEntry | undefined {
    return this.workers.get(workerId)
  }

  listByParent(parentSessionId: string): WorkerEntry[] {
    return [...this.workers.values()]
      .filter((worker) => worker.parentSessionId === parentSessionId)
      .sort((a, b) => b.startedAt - a.startedAt)
  }

  /** IPC 传输形态快照。 */
  toRecord(worker: WorkerEntry): WorkerRecord {
    const run = worker.currentRun
    return {
      id: worker.id,
      type: worker.type,
      description: worker.description,
      parentSessionId: worker.parentSessionId,
      workerSessionId: worker.session?.workerSessionId,
      toolCallId: worker.toolCallId,
      status: run.status,
      isBackground: run.inBackground,
      currentActivity: run.active ? worker.currentActivity : undefined,
      turnBudget: run.turnBudget ? { ...run.turnBudget } : undefined,
      usage: { ...worker.usage },
      result: run.result,
      error: run.error,
      filesChanged: worker.filesChanged,
      pendingQuestion: run.pendingQuestion,
      updates: [...worker.timeline],
      startedAt: worker.startedAt,
      completedAt: run.completedAt,
      consumed: run.consumed,
      sessionReleased: worker.sessionReleased,
      outputFile: worker.outputFile
    }
  }

  // ------------------------------------------------------------------
  // 派发（父侧 subagent 工具的服务后端）
  // ------------------------------------------------------------------

  /**
   * 解析并登记一次派发（前台/后台）或续跑（resume），立即返回登记结果。
   * 前台：调用方随后 await waitForResult 收集；后台：完成经通知闸门上行。
   */
  spawnWorker(params: SpawnWorkerParams): SpawnOutcome {
    if (this.disposed) return { error: 'SubagentService 已关闭', notes: [] }
    const parent = this.deps.getParentHandle(params.parentSessionId)
    if (!parent) return { error: `父会话不存在或已销毁：${params.parentSessionId}`, notes: [] }

    const notes: string[] = []

    // ---- resume 分支 ----
    if (params.resumeWorkerId) {
      return this.startResume(params, notes)
    }

    // ---- 类型解析（未知回退 general 并注明）----
    const resolved = resolveWorkerType(params.workerType)
    if (resolved.fellBack && resolved.requestedType) {
      notes.push(`注意：未知的 Worker 类型 "${resolved.requestedType}"，已按 general 派发。`)
    }

    // ---- 单 run 派生上限（父会话 agent_start 重置计数）----
    const spawnCount = (this.spawnCountByParent.get(params.parentSessionId) ?? 0) + 1
    if (spawnCount > this.maxSpawnsPerRun) {
      return {
        error: `本轮对话派生 Worker 数量已达上限（${this.maxSpawnsPerRun}）。请先收集已有 Worker 的结果，或在新的一轮对话继续派发。`,
        notes
      }
    }

    // ---- 预算解析：0 = 不限（显式）；缺省 = 类型默认；< 2 抬升并注明 ----
    if (isBelowMinimumTurns(params.maxTurns)) {
      notes.push(`注意：max_turns ${params.maxTurns} 低于最小值 ${MIN_MAX_TURNS}（一轮工作+一轮回答），已按 ${MIN_MAX_TURNS} 执行。`)
    }
    const maxTurns = params.maxTurns != null
      ? normalizeMaxTurns(params.maxTurns)
      : normalizeMaxTurns(resolved.def.defaultMaxTurns)

    const isBackground = params.runInBackground === true

    // ---- 并发门槛 ----
    if (isBackground) {
      const perParent = this.countActiveBackground(params.parentSessionId)
      if (perParent >= this.maxBackgroundPerParent) {
        return {
          error: `该会话名下已有 ${perParent} 个后台 Worker 在运行/排队（单会话上限 ${this.maxBackgroundPerParent}）。请先收集或停止部分 Worker 再派发。`,
          notes
        }
      }
      if (this.backgroundGate.queuedCount >= this.maxQueuedBackground) {
        return {
          error: `后台 Worker 排队已满（${this.maxQueuedBackground} 个等待中）。请先收集已有 Worker 的结果或停止部分 Worker。`,
          notes
        }
      }
    } else if (this.foregroundActive >= this.maxForegroundConcurrent) {
      // 前台不排队：父 agent loop 在等工具结果，排队即死等——超限直接报错。
      return {
        error: `前台 Worker 并发已达上限（${this.maxForegroundConcurrent}）。请改用 run_in_background 派发，或等当前前台 Worker 完成。`,
        notes
      }
    }

    // ---- 登记 ----
    this.spawnCountByParent.set(params.parentSessionId, spawnCount)
    const id = `wk-${randomId(8)}`
    const description = normalizeDescription(params.description, params.prompt)
    const entry = new WorkerEntry(id, resolved.def.id, resolved.def, description, params.parentSessionId, isBackground)
    entry.requestedType = resolved.requestedType
    entry.toolCallId = params.toolCallId
    this.workers.set(id, entry)
    this.emit(entry, 'created')

    const exec: SpawnExecution = {
      prompt: params.prompt,
      maxTurns,
      modelId: params.modelId,
      callerSignal: params.signal
    }

    if (isBackground) {
      // 经 FIFO 闸排队；被停止的 queued run 在空位打开时 thunk 检查 active 直接 no-op。
      entry.promise = this.backgroundGate.schedule(() =>
        entry.currentRun.active ? this.runInitial(entry, exec) : Promise.resolve()
      )
    } else {
      this.foregroundActive++
      // 前台 run 出生即被 claim：结果由调用方载体投递，通知闸门不再重复宣布。
      entry.currentRun.claim()
      entry.promise = this.runInitial(entry, exec).finally(() => {
        this.foregroundActive--
      })
    }
    return { workerId: id, notes, status: entry.currentRun.status }
  }

  /** 父会话名下的活跃后台 Worker 数（running + queued；含续跑占位）。 */
  private countActiveBackground(parentSessionId: string): number {
    let count = 0
    for (const worker of this.workers.values()) {
      if (worker.parentSessionId !== parentSessionId) continue
      if (worker.currentRun.inBackground && worker.currentRun.active) count++
    }
    return count
  }

  /**
   * 初始 run 的执行体：装配子会话 → 接线计量 → turn 循环 → 终局。
   * 总是 resolve（错误捕获进 run.error）。
   */
  private async runInitial(entry: WorkerEntry, exec: SpawnExecution): Promise<void> {
    const run = entry.currentRun
    run.start(Date.now(), exec.callerSignal, () => this.abortWorker(entry.id))
    this.emit(entry, 'status')

    // 开始前已被取消：不花装配成本。
    if (run.aborted) {
      run.release()
      await this.finishRun(entry, run)
      return
    }

    try {
      const parent = this.deps.getParentHandle(entry.parentSessionId)
      if (!parent) throw new Error(`父会话已销毁：${entry.parentSessionId}`)

      const childTools = await this.buildChildProtocolTools(entry)
      const handle = await this.deps.assembleChild({
        workerId: entry.id,
        parentSessionId: entry.parentSessionId,
        workerType: entry.typeDef,
        description: entry.description,
        cwd: parent.cwd,
        modelId: exec.modelId,
        tools: toolAllowlist(entry.typeDef),
        excludeTools: [...PARENT_SIDE_TOOL_NAMES],
        roleInstructions: entry.typeDef.instructions,
        childToolDefinitions: childTools
      })
      entry.session = handle
      entry.turnDriver = new WorkerTurnDriver(handle.session)
      entry.attachMetrics(this.subscribeWorkerMetrics(entry, handle.session))
      entry.flushPendingSteers()
      this.emit(entry, 'status')
      // 装配期间父会话被销毁/Worker 被停止：注册表已移除或杠杆已拉，
      // 新装配的会话立刻 dispose——否则它永远不进 sweep 路径，成为泄漏。
      if (!this.workers.has(entry.id) || run.aborted) {
        await this.releaseWorkerSession(entry)
        if (!run.active) await this.finishRun(entry, run)
        return
      }
    } catch (err) {
      run.markError(err)
      run.release()
      await this.finishRun(entry, run)
      return
    }

    await this.runOnSession(entry, run, exec.prompt, exec.maxTurns)
  }

  /** 所有 run 共享的主体：turn 循环 + 终局迁移。总是 resolve。 */
  private async runOnSession(entry: WorkerEntry, run: WorkerRun, prompt: string, maxTurns: number | undefined): Promise<void> {
    const driver = entry.turnDriver
    if (!driver || !entry.session) {
      run.markError(new Error('子会话缺失，无法驱动 turn 循环'))
      run.release()
      await this.finishRun(entry, run)
      return
    }
    let result: TurnLoopResult | undefined
    try {
      result = await driver.runTurnLoop(
        prompt,
        { maxTurns, wrapUpTurns: DEFAULT_WRAP_UP_TURNS },
        {
          signal: run.signal,
          onTurnBudget: (budget) => {
            run.turnBudget = budget
            this.emit(entry, 'status')
          }
        }
      )
    } catch (err) {
      // provider 错误（实时检测）或驱动异常——drop 问题：失败后的"回答我"指引
      // 不是正确的下一步，错误文本已经指引父 Agent 查看。
      run.markError(err)
      run.setPendingQuestion(undefined)
      run.release()
      await this.finishRun(entry, run)
      return
    }

    run.release()
    // 预算硬停是 run 返回而未完成的唯一形态。
    if (result.turnBudget.phase === 'exhausted') run.markAborted(result.responseText)
    else run.markCompleted(result.responseText)
    await this.finishRun(entry, run)
  }

  /**
   * run 终局：文件计数快照沉淀（异步）→ 事件 → 后台完成通知入闸门。
   * 异步化的原因：集成层 filesChangedPaths 在 pendingFileChangePersist 异步链
   * 里落账，同步快照必然跑在 finalize 之前（E2E 实证：跑得快、单窗口期内终结的
   * worker 计数缺位）。通知必须在快照之后发送才有时序意义。
   */
  private async finishRun(entry: WorkerEntry, run: WorkerRun): Promise<void> {
    // 快照只对有会话的 run 有意义：装配失败/开始前中止的路径无账可等。
    try {
      const filesChanged = entry.session
        ? (await this.deps.waitWorkerFilesChanged?.(entry.id)) ?? this.deps.getWorkerFilesChanged?.(entry.id)
        : undefined
      if (filesChanged !== undefined) entry.filesChanged = filesChanged
    } catch {
      // 快照失败不阻塞终局——计数缺位优于通知缺席。
    }
    this.emit(entry, 'completed')
    if (run.inBackground) {
      this.gateFor(entry.parentSessionId)?.sendCompletion(entry, run)
    }
    this.maybeDisposeGate(entry.parentSessionId)
  }

  /**
   * 闸门条目惰性清理：该父会话名下 Worker 全部终结且无暂存通知时顺手
   * dispose——每会话一条量级小，但不留滞留。暂存非空（完成通知正骑在父 run
   * 的暂存队列里）或仍有活跃 Worker 时保留；后续 agent_start 会经懒创建重建。
   */
  private maybeDisposeGate(parentSessionId: string): void {
    const gate = this.gates.get(parentSessionId)
    if (!gate || gate.hasPending) return
    const anyActive = this.listByParent(parentSessionId).some((worker) => worker.currentRun.active)
    if (anyActive) return
    gate.dispose()
    this.gates.delete(parentSessionId)
  }

  // ------------------------------------------------------------------
  // 前台收集 / 结果查询 / steer / abort / resume
  // ------------------------------------------------------------------

  /**
   * 前台派发的收集：等待 run 终结并返回结局。
   * signal 击发只提前结束等待（父 turn 被中止），Worker 本体由 spawn 时的
   * callerSignal 接线负责停止——等待是查询，中断查询不能取消工作。
   */
  async waitForResult(workerId: string, signal?: AbortSignal): Promise<ForegroundOutcome | undefined> {
    const entry = this.workers.get(workerId)
    if (!entry) return undefined
    const run = entry.currentRun
    const handle = entry.promise
    if (handle && run.active) {
      await settleOrAbort(handle, signal)
    }
    if (!run.active) run.markConsumed()
    return {
      workerId: entry.id,
      status: run.status,
      result: run.result,
      error: run.error,
      turnBudget: run.turnBudget,
      toolUses: entry.usage.toolUses,
      tokensTotal: entry.tokensTotal,
      compactionCount: entry.usage.compactionCount,
      durationMs: (run.completedAt ?? Date.now()) - run.startedAt,
      pendingQuestion: run.pendingQuestion,
      outputFile: entry.outputFile
    }
  }

  /**
   * worker_result 后端：拉取完整结果。终结态结果一经拉取即记 consumed
   * （影响 retention 窗口与通知去重）。
   */
  getResult(workerId: string): { text: string; record?: WorkerRecord } {
    const entry = this.workers.get(workerId)
    if (!entry) {
      return { text: `找不到 Worker：${workerId}。注册表随父会话销毁清空，它可能属于已删除的会话。` }
    }
    const run = entry.currentRun
    const record = this.toRecord(entry)
    if (run.active) {
      const used = run.turnBudget?.used ?? 0
      const ceiling = run.turnBudget?.maxTurns
      const stateText = run.status === 'queued'
        ? '排队中（等待并发空位）'
        : `运行中（已用 ${used}${ceiling ? `/${ceiling}` : ''} 轮）`
      return { text: `Worker ${entry.id}（${entry.description}）${stateText}，尚未完成。完成时会收到通知。`, record }
    }
    run.markConsumed()
    const { text: body, truncated } = truncateWorkerResult(renderOutcomeBody(run))
    const lines = [
      `Worker ${entry.id}（${entry.description}）：${run.status}`,
      '',
      body
    ]
    if (truncated) lines.push('', `提示：输出超过上限已截断。完整过程记录在 ${entry.outputFile ?? '会话文件'}。`)
    const addenda = renderUnannouncedUpdates(run.unannouncedUpdates) + renderQuestionAffordance(entry.id, run.pendingQuestion, entry.resumeRefusal)
    if (addenda) lines.push(addenda)
    return { text: lines.join('\n'), record }
  }

  /**
   * worker_steer 后端（主 Agent 工具与用户 UI 共用）：向运行中的 Worker 注入转向。
   * pi 原生 steering 语义：注入子会话 steering 队列，当前工具执行完的 turn 边界
   * 生效，不打断进行中的工具调用；会话未就绪时缓冲，就绪后 flush。
   * Worker 的 steer 不引入父会话的中断式 steer 相位逻辑——来源是程序而非键盘输入。
   */
  async steerWorker(workerId: string, message: string, source: 'user' | 'agent'): Promise<{ ok: boolean; text: string }> {
    const entry = this.workers.get(workerId)
    if (!entry) return { ok: false, text: `找不到 Worker：${workerId}` }
    const run = entry.currentRun
    if (!run.isRunning) {
      return { ok: false, text: `Worker ${workerId} 当前状态为 ${run.status}，不在运行中，无法转向。已终结的 Worker 可用 subagent 的 resume 参数续跑。` }
    }
    const tagged = source === 'user' ? `[用户直接转向] ${message}` : message
    if (!entry.session) {
      entry.queueSteer(tagged)
      return { ok: true, text: 'Worker 会话尚未就绪，转向消息已缓冲，就绪后立即生效。' }
    }
    await entry.session.session.steer(tagged)
    return { ok: true, text: '转向消息已注入，将在当前工具执行完的回合边界生效。' }
  }

  /** 停止 Worker：运行中拉杠杆，排队中直接终结（记 stoppedWhileQueued）。 */
  abortWorker(workerId: string): { ok: boolean; text: string } {
    const entry = this.workers.get(workerId)
    if (!entry) return { ok: false, text: `找不到 Worker：${workerId}` }
    const run = entry.currentRun
    if (run.status === 'queued') {
      run.stopQueued()
      // 调度闸的 thunk 启动时检查 active，成为 no-op——不会重新启动。
      this.emit(entry, 'completed')
      if (run.inBackground) this.gateFor(entry.parentSessionId)?.sendCompletion(entry, run)
      return { ok: true, text: `Worker ${workerId} 已在排队中被停止（从未开始执行）。` }
    }
    if (!run.isRunning) {
      return { ok: false, text: `Worker ${workerId} 已终结（${run.status}），无需停止。` }
    }
    run.abortLever()
    run.markStopped()
    void entry.session?.session.abort().catch(() => undefined)
    // 悬挂审批按 workerId 归因维度清理：审批挂的是 worker 自己的 pi 会话，
    // 按父会话取消匹配不到——不清会残留僵尸审批卡，事后"允许"在僵尸会话
    // 上执行写操作。
    this.deps.cancelWorkerApprovals?.(entry.id)
    this.emit(entry, 'status')
    return { ok: true, text: `Worker ${workerId} 已停止。` }
  }

  /**
   * resume：携新 prompt 继续既有会话（上下文完整保留）。
   * 拒绝语义：仍在运行/排队、会话已释放（终态）、无会话。
   */
  private startResume(params: SpawnWorkerParams, notes: string[]): SpawnOutcome {
    const entry = this.workers.get(params.resumeWorkerId ?? '')
    if (!entry) return { error: `找不到 Worker：${params.resumeWorkerId}，无法续跑。`, notes }
    if (entry.parentSessionId !== params.parentSessionId) {
      return { error: `Worker ${entry.id} 不属于当前会话，不能跨会话续跑。`, notes }
    }
    const refusal = entry.resumeRefusal
    if (refusal) return { error: resumeRefusalText(refusal, entry.id), notes }

    const isBackground = params.runInBackground === true
    if (isBelowMinimumTurns(params.maxTurns)) {
      notes.push(`注意：max_turns ${params.maxTurns} 低于最小值 ${MIN_MAX_TURNS}，已按 ${MIN_MAX_TURNS} 执行。`)
    }
    const maxTurns = params.maxTurns != null
      ? normalizeMaxTurns(params.maxTurns)
      : normalizeMaxTurns(entry.typeDef.defaultMaxTurns)

    if (isBackground) {
      const perParent = this.countActiveBackground(params.parentSessionId)
      if (perParent >= this.maxBackgroundPerParent) {
        return { error: `该会话后台 Worker 并发配额已满（上限 ${this.maxBackgroundPerParent}）。`, notes }
      }
      if (this.backgroundGate.queuedCount >= this.maxQueuedBackground) {
        return { error: `后台 Worker 排队已满（${this.maxQueuedBackground}）。`, notes }
      }
    } else if (this.foregroundActive >= this.maxForegroundConcurrent) {
      return { error: `前台 Worker 并发已达上限（${this.maxForegroundConcurrent}）。`, notes }
    }

    // 换 run：旧 run 释放句柄并标记 replaced——它的完成通知/问题指引全部失效，
    // resume 自己的完成才是该宣布的事实。
    const previous = entry.currentRun
    previous.release()
    previous.markReplaced()
    const run = new WorkerRun('resume', isBackground)
    if (!isBackground) run.claim()
    entry.currentRun = run
    this.emit(entry, 'status')

    const exec: SpawnExecution = {
      prompt: params.prompt,
      maxTurns,
      modelId: params.modelId,
      callerSignal: params.signal
    }
    const startThunk = async (): Promise<void> => {
      if (!run.active) return
      run.start(Date.now(), exec.callerSignal, () => this.abortWorker(entry.id))
      this.emit(entry, 'status')
      if (run.aborted) {
        run.release()
        await this.finishRun(entry, run)
        return
      }
      await this.runOnSession(entry, run, exec.prompt, exec.maxTurns)
    }

    if (isBackground) {
      entry.promise = this.backgroundGate.schedule(startThunk)
    } else {
      this.foregroundActive++
      entry.promise = startThunk().finally(() => {
        this.foregroundActive--
      })
    }
    return { workerId: entry.id, notes, status: run.status }
  }

  // ------------------------------------------------------------------
  // 子侧工具回调（notify_parent / ask_parent 的服务后端）
  // ------------------------------------------------------------------

  /** notify_parent：记入 run 台账与卡片时间线 + 经闸门注入父会话。 */
  announceUpdate(workerId: string, message: string): void {
    const entry = this.workers.get(workerId)
    if (!entry) return
    // 会话比 run 长寿：通报记到当时正在进行的 run 名下。
    const run = entry.currentRun
    run.recordUpdate(message)
    entry.timeline.push({ message, at: Date.now() })
    this.emit(entry, 'activity')
    this.gateFor(entry.parentSessionId)?.sendUpdate(entry, run, message)
  }

  /** ask_parent：记录问题；Worker 被工具文案引导随后自行结束 turn。 */
  recordQuestion(workerId: string, question: string): void {
    const entry = this.workers.get(workerId)
    if (!entry) return
    entry.currentRun.setPendingQuestion(question)
    this.emit(entry, 'status')
  }

  // ------------------------------------------------------------------
  // 父会话生命周期喂养（集成层义务：从 wireSession 事件流转发）
  // ------------------------------------------------------------------

  /** 父 run 开始：通知暂存 + 重置单 run 派生计数。 */
  onParentAgentStart(parentSessionId: string): void {
    this.spawnCountByParent.set(parentSessionId, 0)
    // 经 gateFor 懒创建而非 gates.get：闸门在首个完成通知到来时才创建的
    // 路径下，这里的 run-active 状态必须已经落位，否则暂存语义丢失——
    // 完成通知会穿透进行中的父 run 直接投递。
    this.gateFor(parentSessionId)?.onParentAgentStart()
  }

  /** 父 run settle：flush 暂存通知。 */
  onParentAgentSettled(parentSessionId: string): void {
    this.gates.get(parentSessionId)?.onParentAgentSettled()
  }

  /** 父会话 compaction_end：压缩防线放行。 */
  onParentCompactionEnd(parentSessionId: string): void {
    this.gates.get(parentSessionId)?.onParentCompactionEnd()
  }

  /**
   * 父会话销毁/删除：名下运行中 Worker 全部 abort，通知闸门 dispose，
   * 注册表清空；Worker 会话文件按级联规则由集成层处理（方案 5.4）。
   * "切换查看"不等于销毁——多实例并存下绝不经此路径。
   */
  async onParentDestroyed(parentSessionId: string): Promise<void> {
    const gate = this.gates.get(parentSessionId)
    gate?.dispose()
    this.gates.delete(parentSessionId)
    this.spawnCountByParent.delete(parentSessionId)
    const owned = this.listByParent(parentSessionId)
    const teardowns: Array<Promise<void>> = []
    for (const worker of owned) {
      const run = worker.currentRun
      if (run.status === 'queued') run.stopQueued()
      else if (run.isRunning) {
        run.abortLever()
        run.markStopped()
      }
      this.deps.cancelWorkerApprovals?.(worker.id)
      this.workers.delete(worker.id)
      this.emit(worker, 'removed')
      teardowns.push(this.releaseWorkerSession(worker))
    }
    await Promise.allSettled(teardowns)
  }

  // ------------------------------------------------------------------
  // retention 清理
  // ------------------------------------------------------------------

  /**
   * 释放窗口（方案 4.7）：
   * - 已收集且无未答问题：max(completedAt, consumedAt) + 10 分钟——迟到阅读仍拿满窗口；
   * - 未收集：completedAt + 12 小时（安全上限）；
   * - 未答问题不适用短窗口——答案是靠 resume 同一个会话送达的。
   * 注册表条目保留（结果仍可取），只释放重会话。
   */
  private sweep(): void {
    if (this.disposed) return
    const now = Date.now()
    for (const worker of this.workers.values()) {
      if (worker.currentRun.active) continue
      if (!worker.session || worker.sessionReleased || worker.releaseInFlight) continue
      const run = worker.currentRun
      const consumedShortWindow = run.consumed && run.pendingQuestion === undefined
      const referenceAt = consumedShortWindow
        ? Math.max(run.completedAt ?? 0, run.consumedAt ?? 0)
        : run.completedAt ?? 0
      const windowMs = consumedShortWindow ? this.consumedRetentionMs : this.unconsumedRetentionMs
      if (referenceAt > 0 && now - referenceAt >= windowMs) {
        worker.releaseInFlight = this.releaseWorkerSession(worker).finally(() => {
          worker.releaseInFlight = undefined
        })
      }
    }
  }

  /**
   * 释放重会话：捕获 transcript 指针 → 清订阅 → dispose → 标记释放。
   * pi 的 AgentSession.dispose() 不发 session_shutdown（仅 reload 路径发），
   * MultiDeck 扩展无 shutdown 监听者，直接 dispose 即可。释放是终态：
   * 之后 resume 一律拒绝（session-released），磁盘文件不重新水合。
   */
  private async releaseWorkerSession(worker: WorkerEntry): Promise<void> {
    const session = worker.session
    if (!session || worker.sessionReleased) return
    worker.releasedOutputFile = session.outputFile
    worker.session = undefined
    worker.sessionReleased = true
    try {
      worker.turnDriver?.dispose()
      worker.detachMetrics()
      session.session.dispose()
    } catch (err) {
      console.error(`[subagent] worker ${worker.id} session dispose failed:`, err)
    }
    this.emit(worker, 'status')
  }

  // ------------------------------------------------------------------
  // 计量订阅（对照 record-observer.ts + usage.ts 口径）
  // ------------------------------------------------------------------

  /**
   * 订阅子会话事件累计 lifetime 指标：
   * message_end 逐轮累加 input/output/cacheWrite（cacheRead 不累计——每轮重读
   * 累计前缀的瞬时值，求和会 N 倍虚增）；tool_execution_start/end 计数并维护
   * currentActivity；compaction_start 计数。usage 心跳 1s 节流下发放 render 层，
   * 避免多 Worker 并行时的事件风暴。
   */
  private subscribeWorkerMetrics(entry: WorkerEntry, session: AgentSession): () => void {
    const activeTools = new Map<string, string>()
    let toolKeySeq = 0
    let lastUsageEmit = 0

    const emitUsageThrottled = (): void => {
      const now = Date.now()
      if (now - lastUsageEmit < 1000) return
      lastUsageEmit = now
      this.emit(entry, 'usage')
    }

    return session.subscribe((event) => {
      if (event.type === 'tool_execution_start') {
        const toolName = (event as { toolName?: string }).toolName ?? 'tool'
        activeTools.set(`${toolName}_${++toolKeySeq}`, toolName)
        entry.currentActivity = `正在执行 ${toolName}`
        this.emit(entry, 'activity')
      } else if (event.type === 'tool_execution_end') {
        const toolName = (event as { toolName?: string }).toolName ?? 'tool'
        for (const [key, name] of activeTools) {
          if (name === toolName) {
            activeTools.delete(key)
            break
          }
        }
        entry.usage.toolUses++
        const remaining = [...activeTools.values()]
        entry.currentActivity = remaining.length > 0 ? `正在执行 ${remaining[0]}` : undefined
        emitUsageThrottled()
      } else if (event.type === 'message_end') {
        const message = (event as {
          message?: { role?: string; usage?: { input?: number; output?: number; cacheWrite?: number } }
        }).message
        if (message?.role === 'assistant' && message.usage) {
          entry.usage.input += message.usage.input ?? 0
          entry.usage.output += message.usage.output ?? 0
          entry.usage.cacheWrite += message.usage.cacheWrite ?? 0
          emitUsageThrottled()
        }
      } else if (event.type === 'compaction_start') {
        entry.usage.compactionCount++
        entry.currentActivity = '正在压缩上下文'
        emitUsageThrottled()
      }
    })
  }

  // ------------------------------------------------------------------
  // 内部工具
  // ------------------------------------------------------------------

  /** 子会话协议工具定义：经 subagentTools 工厂构造（运行时 importEsm 装配）。 */
  private async buildChildProtocolTools(entry: WorkerEntry): Promise<unknown[]> {
    const { createChildWorkerTools } = await import('./subagentTools')
    return createChildWorkerTools({
      recordQuestion: (question) => this.recordQuestion(entry.id, question),
      announceUpdate: (message) => this.announceUpdate(entry.id, message)
    })
  }

  /** 父会话维度的通知闸门（懒创建；父会话销毁时 dispose 并移除）。 */
  private gateFor(parentSessionId: string): WorkerNotificationGate | undefined {
    const parent = this.deps.getParentHandle(parentSessionId)
    if (!parent) return undefined
    let gate = this.gates.get(parentSessionId)
    if (!gate) {
      gate = new WorkerNotificationGate(parent)
      this.gates.set(parentSessionId, gate)
    }
    return gate
  }

  private emit(entry: WorkerEntry, kind: WorkerChangedPayload['kind']): void {
    try {
      this.deps.emitChanged({
        parentSessionId: entry.parentSessionId,
        kind,
        worker: this.toRecord(entry)
      })
    } catch (err) {
      console.error('[subagent] emitChanged failed:', err)
    }
  }

  /** 应用退出/服务关闭：全部 abort，清理定时器与队列。 */
  async shutdown(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    clearInterval(this.sweepTimer)
    this.backgroundGate.clear()
    for (const gate of this.gates.values()) gate.dispose()
    this.gates.clear()
    const teardowns: Array<Promise<void>> = []
    for (const worker of this.workers.values()) {
      const run = worker.currentRun
      if (run.status === 'queued') run.stopQueued()
      else if (run.isRunning) {
        run.abortLever()
        run.markStopped()
      }
      teardowns.push(this.releaseWorkerSession(worker))
    }
    this.workers.clear()
    await Promise.allSettled(teardowns)
  }
}

/** resume 拒绝文案（瞬态与终态）。 */
function resumeRefusalText(refusal: string, workerId: string): string {
  switch (refusal) {
    case 'still-running':
      return `Worker ${workerId} 仍在运行，等它结束后再续跑；运行中可以用 worker_steer 转向。`
    case 'resume-queued':
      return `Worker ${workerId} 已有一个续跑在排队等并发空位，等那一轮结束再续跑。`
    case 'session-released':
      return `Worker ${workerId} 的会话已在保留窗口后释放（终态），无法续跑；结果仍可用 worker_result 查看。`
    default:
      return `Worker ${workerId} 没有可续跑的活动会话。`
  }
}

/**
 * description 规范化（命名契约，方案 4.3）：模型被引导给 2-8 个汉字短标题，
 * 服务侧 12 字硬截断兜底；缺省取任务书（空白折叠后）前 12 字。
 * 按 Unicode 码点切，避免 emoji/增补平面字符被截半。
 */
function normalizeDescription(description: string | undefined, prompt: string): string {
  const source = (description ?? '').trim() || prompt.replace(/\s+/g, ' ').trim()
  const chars = Array.from(source)
  return chars.slice(0, WORKER_DESCRIPTION_MAX_CHARS).join('')
}

/** wk- 后缀随机字符（去掉易混淆字符）。 */
function randomId(length: number): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'
  let out = ''
  for (let i = 0; i < length; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)]
  }
  return out
}

/**
 * 等待 promise 终结，或 signal 击发提前返回——只看不动：
 * 中断等待绝不能取消工作本身（对照 settleOrAbort）。
 */
function settleOrAbort(run: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return run.catch(() => undefined)
  if (signal.aborted) return Promise.resolve()
  const detach = new AbortController()
  const interrupted = new Promise<void>((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true, signal: detach.signal })
  })
  return Promise.race([run.catch(() => undefined), interrupted]).finally(() => {
    detach.abort()
  })
}
