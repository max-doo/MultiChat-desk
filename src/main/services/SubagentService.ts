/**
 * SubagentService —— 子 Agent（Worker）内核。
 *
 * 负责 Worker 注册表、派发与并发、turn 循环、steer/resume/abort、retention、
 * provider 错误检测与通知闸门。子会话装配及 PermissionEngine 接线由集成层注入；
 * 本服务只持有 Worker 生命周期与协议状态。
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
  renderBudgetExhaustedAffordance,
  renderOutcomeBody,
  renderQuestionAffordance,
  renderUnannouncedUpdates,
  truncateWorkerResult,
  type NotificationRunView,
  type NotificationWorkerView,
  type ParentNotificationSink
} from './subagentNotification'
import { PARENT_SIDE_TOOL_NAMES, resolveWorkerType, toolAllowlist, type WorkerTypeDef } from './subagentTypes'

// 集成层注入接口

/** 父会话句柄：通知汇点 + 压缩状态查询 + cwd 继承源。 */
export interface ParentHandle extends ParentNotificationSink {
  readonly sessionId: string
  /** 父会话工作目录——Worker cwd 继承源（当前同 cwd，不做 workspace 隔离）。 */
  readonly cwd: string
}

/**
 * 子会话装配参数。集成层负责 createAgentSession、父会话运行时复用、审批/写锁/
 * 文件捕获接线，以及 workerId/parentSessionId/workerMeta 事件归因。
 *
 * 关键边界：严格 allowlist 下 customTools 也会被 tools 过滤，协议工具必须显式
 * 列入；Worker 会话不得进入空闲淘汰池；身份写 worker_origin 自定义条目，不写
 * pi header.parentSession；permissionMode 采用派发时快照。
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
  /** 角色层提示词文本；集成层负责包装进系统提示词。 */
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
  /** 实际解析出的模型（覆盖或继承父会话），装配期确定、resume 复用会话不变。 */
  model?: { providerId: string; modelId: string; name?: string }
}

/** 子会话装配工厂，由集成层实现。 */
export type ChildSessionAssembler = (params: ChildAssemblyParams) => Promise<ChildSessionHandle>

export interface SubagentServiceDeps {
  assembleChild: ChildSessionAssembler
  /** 按父会话 id 取句柄；父会话不存在时返回 undefined（派发立即报错）。 */
  getParentHandle: (parentSessionId: string) => ParentHandle | undefined
  emitChanged: (payload: WorkerChangedPayload) => void
  /**
   * 读取该 Worker 名下累计变更文件数（distinct 路径，含已完成的全部 turn）。
   * 集成层义务：turnFileChanges 是 per-turn 快照会被清空，必须在 finalize 时
   * 累计 distinct 文件路径——finishRun、通知和卡片摘要共用此口径。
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
  /** 前后台共享的全局执行槽位；槽位满时排队，不作为派发拒绝条件。 */
  maxConcurrent?: number
  /** 单会话前台 Worker 配额。 */
  maxForegroundPerParent?: number
  /** 单会话只读型后台 Worker 配额（不争写锁，可高并发）。 */
  maxBackgroundReadonlyPerParent?: number
  /** 单会话写入型后台 Worker 配额。 */
  maxBackgroundWritablePerParent?: number
  maxSpawnsPerRun?: number
  consumedRetentionMs?: number
  unconsumedRetentionMs?: number
  sweepIntervalMs?: number
}

// 常量

/**
 * 全局执行槽位（前后台合计）：每个 Worker 是一个完整 pi 会话，跑在 Electron 主进程
 * event loop 上，与 webview/IPC 共享线程。槽位满时任务排队而不是拒绝；这个数字只是
 * 事件循环背压，不是产品层面的派发上限。
 */
const DEFAULT_MAX_CONCURRENT = 14
/**
 * 单会话配额按交付方式与负载分类。前台最多 4 个：父 Agent 在同一消息里并行发起的
 * 工具调用常见于 4 个以内的侦察/审查批次，排队超过 4 个只会让父 loop 多等一轮。
 * 后台只读型（scout/reviewer/oracle）不取写锁，瓶颈是模型响应；写入型
 * （worker/general）按目标文件或 Git 仓库协调，配额独立于文件写锁。
 *
 * 单会话上限之和（4 + 6 + 2 = 12）小于全局槽位（14）——单个会话不能吃满全局，
 * 多侧边栏实例并存时始终给后到的会话留 2 个执行位。
 */
const DEFAULT_MAX_FOREGROUND_PER_PARENT = 4
const DEFAULT_MAX_BACKGROUND_READONLY_PER_PARENT = 6
const DEFAULT_MAX_BACKGROUND_WRITABLE_PER_PARENT = 2
/** 单 run 累计派生上限（run 指父会话一次 agent run，agent_start 重置）。 */
const DEFAULT_MAX_SPAWNS_PER_RUN = 32
const DEFAULT_CONSUMED_RETENTION_MS = 10 * 60_000
const DEFAULT_UNCONSUMED_RETENTION_MS = 12 * 60 * 60_000
const DEFAULT_SWEEP_INTERVAL_MS = 5 * 60_000

/** description 硬截断长度（命名契约：中文短标题，模型引导 2-8 字，兜底 12 字）。 */
export const WORKER_DESCRIPTION_MAX_CHARS = 12

// 内部对象

interface WorkerRunUpdate {
  message: string
  announced: boolean
  at: number
}

/**
 * 一个 run（初始派发或一次 resume）：结局与句柄。
 * 前台只有一个调用方载体，布尔 claimed 足够，无需多载体通知机制。
 */
export class WorkerRun implements NotificationRunView {
  private readonly controller = new AbortController()
  private readonly foregroundWait = new AbortController()
  private detachCallerSignal?: () => void

  private _status: WorkerStatus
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

  private _claimed: boolean
  get claimed(): boolean { return this._claimed }
  get inBackground(): boolean { return !this._claimed }

  constructor(readonly kind: 'initial' | 'resume', inBackground: boolean) {
    // 所有派发统一经调度器准入；同步补位会在 spawn 返回前把有槽位的 run 转 running。
    this._status = 'queued'
    this._claimed = !inBackground
  }

  get signal(): AbortSignal { return this.controller.signal }
  get foregroundWaitSignal(): AbortSignal { return this.foregroundWait.signal }
  get aborted(): boolean { return this.controller.signal.aborted }

  /** active = running 或 queued。 */
  get active(): boolean { return this._status === 'running' || this._status === 'queued' }
  get isRunning(): boolean { return this._status === 'running' }

  start(startedAt: number): void {
    this._status = 'running'
    this.startedAt = startedAt
  }

  /**
   * 在排队期就接上调用方中止信号。前台排队不进 turn 预算，但父 turn 中止后
   * 不应留下一个会在未来空位被补起的僵尸任务。
   */
  watchCallerSignal(signal: AbortSignal | undefined, onCallerAbort: () => void): void {
    this.detachCallerSignal?.()
    this.detachCallerSignal = undefined
    if (!signal) return
    // 已击发的 signal 不会再触发——直接执行中止回调。
    if (signal.aborted) {
      onCallerAbort()
      return
    }
    const listener = (): void => onCallerAbort()
    signal.addEventListener('abort', listener, { once: true })
    this.detachCallerSignal = () => signal.removeEventListener('abort', listener)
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
    this.release()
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
  continueInBackground(): boolean {
    if (!this.claimed || !this.active) return false
    this._claimed = false
    this.release()
    this.foregroundWait.abort()
    return true
  }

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
  /** 装配时解析出的实际模型；resume 复用同一会话，模型不变。 */
  model?: { providerId: string; modelId: string; name?: string }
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

/** 调度配额键：同一父会话下的前台与两类后台 Worker 分开计数。 */
type WorkerQuotaClass = 'foreground' | 'readonly' | 'writable'

interface QueuedWorker {
  parentSessionId: string
  quotaClass: WorkerQuotaClass
  /** 排队期间被停止的 run 返回 false——补位时直接丢弃，不占队列也不占配额。 */
  isActive: () => boolean
  task: () => Promise<void>
  resolve: () => void
  reject: (err: unknown) => void
}

/**
 * 统一 Worker 调度器：全局执行槽位 + 每会话每类配额，前台优先、后台填剩余槽位。
 *
 * 单一 FIFO 队列不够用——排在前面的任务可能因自己的会话配额满而卡住，却挡着
 * 后面本可启动的任务。因此每次补位从队首线性扫描，跳过配额已满的条目；扫描到
 * 无可启动项即停（保持先来先得的相对顺序）。前台队列存在时不启动新后台，避免
 * 交互请求被后台批处理持续抢槽。
 */
class WorkerScheduler {
  private readonly pending: QueuedWorker[] = []
  private readonly activeByParent = new Map<string, Record<WorkerQuotaClass, number>>()
  private active = 0

  constructor(
    private readonly getGlobalLimit: () => number,
    private readonly getParentLimit: (quotaClass: WorkerQuotaClass) => number
  ) {}

  /** 入队；有空位即同步启动。promise 随任务 settle（被 clear 丢弃则提前 resolve）。 */
  schedule(
    parentSessionId: string,
    quotaClass: WorkerQuotaClass,
    isActive: () => boolean,
    task: () => Promise<void>
  ): Promise<void> {
    let resolvePromise!: () => void
    let rejectPromise!: (err: unknown) => void
    const promise = new Promise<void>((resolve, reject) => {
      resolvePromise = resolve
      rejectPromise = reject
    })
    this.pending.push({
      parentSessionId,
      quotaClass,
      isActive,
      task,
      resolve: resolvePromise,
      reject: rejectPromise
    })
    this.recheck()
    return promise
  }

  recheck(): void {
    while (this.active < this.getGlobalLimit()) {
      const foreground = this.takeRunnable((item) => item.quotaClass === 'foreground')
      if (foreground) {
        this.start(foreground)
        continue
      }
      // 前台仍在等自己的会话配额时，不启动后台：交互请求应当先拿到下一个空位。
      if (this.hasForegroundWaiting()) break
      const background = this.takeRunnable((item) => item.quotaClass !== 'foreground')
      if (!background) break
      this.start(background)
    }
  }

  /** 丢弃全部等待任务（shutdown 路径）。 */
  clear(): void {
    for (const task of this.pending.splice(0)) task.resolve()
  }

  /** 父会话销毁：立即摘掉它名下所有未启动任务，避免残留队列占位或后续补位。 */
  discardParent(parentSessionId: string): void {
    for (let index = this.pending.length - 1; index >= 0; index--) {
      if (this.pending[index].parentSessionId !== parentSessionId) continue
      const [task] = this.pending.splice(index, 1)
      task.resolve()
    }
    this.recheck()
  }

  private hasForegroundWaiting(): boolean {
    return this.pending.some((item) => item.quotaClass === 'foreground' && item.isActive())
  }

  private takeRunnable(matches: (item: QueuedWorker) => boolean): QueuedWorker | undefined {
    for (let index = 0; index < this.pending.length;) {
      const next = this.pending[index]
      if (!next.isActive()) {
        this.pending.splice(index, 1)
        next.resolve()
        continue
      }
      if (
        matches(next) &&
        this.parentActive(next.parentSessionId, next.quotaClass) < this.getParentLimit(next.quotaClass)
      ) {
        this.pending.splice(index, 1)
        return next
      }
      index++
    }
    return undefined
  }

  private start(item: QueuedWorker): void {
    this.active++
    this.claim(item.parentSessionId, item.quotaClass)
    let task: Promise<void>
    try {
      task = item.task()
    } catch (err) {
      task = Promise.reject(err)
    }
    task
      .then(item.resolve, item.reject)
      .finally(() => {
        this.active--
        this.release(item.parentSessionId, item.quotaClass)
        this.recheck()
      })
  }

  private claim(parentSessionId: string, quotaClass: WorkerQuotaClass): void {
    const counts = this.activeByParent.get(parentSessionId) ?? { foreground: 0, readonly: 0, writable: 0 }
    counts[quotaClass]++
    this.activeByParent.set(parentSessionId, counts)
  }

  private release(parentSessionId: string, quotaClass: WorkerQuotaClass): void {
    const counts = this.activeByParent.get(parentSessionId)
    if (!counts) return
    counts[quotaClass] = Math.max(0, counts[quotaClass] - 1)
    if (counts.foreground === 0 && counts.readonly === 0 && counts.writable === 0) {
      this.activeByParent.delete(parentSessionId)
    }
  }

  private parentActive(parentSessionId: string, quotaClass: WorkerQuotaClass): number {
    return this.activeByParent.get(parentSessionId)?.[quotaClass] ?? 0
  }
}

// 派发参数与结果

export interface SpawnWorkerParams {
  parentSessionId: string
  workerType: string
  prompt: string
  description?: string
  modelId?: string
  maxTurns?: number
  runInBackground?: boolean
  resumeWorkerId?: string
  /** 父会话该次工具调用的 AbortSignal。 */
  signal?: AbortSignal
  /** 派生该 Worker 的工具调用 id（归因）。 */
  toolCallId?: string
}

/** 一次派发/续跑的执行参数。 */
interface SpawnExecution {
  prompt: string
  maxTurns?: number
  modelId?: string
}

export interface SpawnOutcome {
  /** 即时错误文本（超限/父会话缺失等）；非空则未派发。 */
  error?: string
  workerId?: string
  /** 类型回退/低预算抬升等需要写进工具结果的注明。 */
  notes: string[]
  /** 登记后状态：queued（等待调度）/ running；调用方信号已中止时为 stopped。 */
  status?: WorkerStatus
}

/** 前台收集的结局。 */
export interface ForegroundOutcome {
  workerId: string
  status: WorkerStatus
  background: boolean
  result?: string
  error?: string
  stoppedWhileQueued: boolean
  turnBudget?: WorkerTurnBudgetState
  toolUses: number
  tokensTotal: number
  compactionCount: number
  durationMs: number
  pendingQuestion?: string
  /** 当前 resume 拒绝原因；undefined = 可续跑。 */
  resumeRefusal?: string
  /** 装配时解析的实际模型：嵌入工具结果 details，供跨重启冻结卡片恢复展示。 */
  model?: { providerId: string; modelId: string; name?: string }
  outputFile?: string
}

// SubagentService

export class SubagentService {
  private readonly workers = new Map<string, WorkerEntry>()
  private readonly gates = new Map<string, WorkerNotificationGate>()
  private readonly spawnCountByParent = new Map<string, number>()
  private readonly workerScheduler: WorkerScheduler
  private readonly sweepTimer: ReturnType<typeof setInterval>
  private disposed = false

  private readonly maxConcurrent: number
  private readonly maxForegroundPerParent: number
  private readonly maxBackgroundReadonlyPerParent: number
  private readonly maxBackgroundWritablePerParent: number
  private readonly maxSpawnsPerRun: number
  private readonly consumedRetentionMs: number
  private readonly unconsumedRetentionMs: number

  constructor(private readonly deps: SubagentServiceDeps) {
    this.maxConcurrent = deps.maxConcurrent ?? DEFAULT_MAX_CONCURRENT
    this.maxForegroundPerParent = deps.maxForegroundPerParent ?? DEFAULT_MAX_FOREGROUND_PER_PARENT
    this.maxBackgroundReadonlyPerParent =
      deps.maxBackgroundReadonlyPerParent ?? DEFAULT_MAX_BACKGROUND_READONLY_PER_PARENT
    this.maxBackgroundWritablePerParent =
      deps.maxBackgroundWritablePerParent ?? DEFAULT_MAX_BACKGROUND_WRITABLE_PER_PARENT
    this.maxSpawnsPerRun = deps.maxSpawnsPerRun ?? DEFAULT_MAX_SPAWNS_PER_RUN
    this.consumedRetentionMs = deps.consumedRetentionMs ?? DEFAULT_CONSUMED_RETENTION_MS
    this.unconsumedRetentionMs = deps.unconsumedRetentionMs ?? DEFAULT_UNCONSUMED_RETENTION_MS
    this.workerScheduler = new WorkerScheduler(
      () => this.maxConcurrent,
      (quotaClass) =>
        quotaClass === 'foreground'
          ? this.maxForegroundPerParent
          : quotaClass === 'readonly'
            ? this.maxBackgroundReadonlyPerParent
            : this.maxBackgroundWritablePerParent
    )
    this.sweepTimer = setInterval(() => this.sweep(), deps.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS)
    this.sweepTimer.unref?.()
  }

  // 查询

  getWorker(workerId: string): WorkerEntry | undefined {
    return this.workers.get(workerId)
  }

  /** 注入 subagent 工具描述的单会话配额说明（事实来源即调度器限额，避免文案漂移）。 */
  quotaSummaryText(): string {
    return (
      `每会话前台上限 ${this.maxForegroundPerParent}，后台只读 ${this.maxBackgroundReadonlyPerParent}、` +
      `可写 ${this.maxBackgroundWritablePerParent}。配额或全局池满自动排队补位，无需分批或轮询。`
    )
  }

  listByParent(parentSessionId: string): WorkerEntry[] {
    return [...this.workers.values()]
      .filter((worker) => worker.parentSessionId === parentSessionId)
      .sort((a, b) => b.startedAt - a.startedAt)
  }

  getActiveWorkCount(): number {
    let count = 0
    for (const worker of this.workers.values()) {
      if (worker.currentRun.active) count += 1
    }
    return count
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
      outputFile: worker.outputFile,
      model: worker.model
    }
  }

  // 派发（父侧 subagent 工具的服务后端）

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
      modelId: params.modelId
    }

    entry.currentRun.watchCallerSignal(params.signal, () => this.abortWorker(id))
    // 统一调度：run_in_background 只决定结果交付方式，不决定是否排队。
    entry.promise = this.workerScheduler.schedule(
      entry.parentSessionId,
      isBackground ? entry.typeDef.quotaClass : 'foreground',
      () => entry.currentRun.active,
      () => (entry.currentRun.active ? this.runInitial(entry, exec) : Promise.resolve())
    )
    return { workerId: id, notes, status: entry.currentRun.status }
  }

  /**
   * 初始 run 的执行体：装配子会话 → 接线计量 → turn 循环 → 终局。
   * 总是 resolve（错误捕获进 run.error）。
   */
  private async runInitial(entry: WorkerEntry, exec: SpawnExecution): Promise<void> {
    const run = entry.currentRun
    run.start(Date.now())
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
      entry.model = handle.model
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
   * 文件计数在 pendingFileChangePersist 异步链里落账，同步快照会漏掉
   * 快速结束 worker 的末轮变更；通知必须在快照之后发送。
   */
  private async finishRun(entry: WorkerEntry, run: WorkerRun): Promise<void> {
    run.release()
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

  // 前台收集 / 结果查询 / steer / abort / resume

  /** 用户插入消息时让父侧工具返回，已有 Worker 继续占用原调度槽位。 */
  continueForegroundWorkersInBackground(parentSessionId: string): void {
    for (const entry of this.listByParent(parentSessionId)) {
      if (entry.currentRun.continueInBackground()) this.emit(entry, 'status')
    }
  }

  /** 父 Agent 为插入消息而重启生成时，保留已在后台运行或排队的 Worker。 */
  detachBackgroundWorkersFromCaller(parentSessionId: string): void {
    for (const entry of this.listByParent(parentSessionId)) {
      if (entry.currentRun.inBackground) entry.currentRun.release()
    }
  }

  /**
   * 前台派发等待 run 终结或转交后台。父 turn 中止时提前结束等待，
   * Worker 是否随之停止由派发时的中止接线决定。
   */
  async waitForResult(workerId: string, signal?: AbortSignal): Promise<ForegroundOutcome | undefined> {
    const entry = this.workers.get(workerId)
    if (!entry) return undefined
    const run = entry.currentRun
    const handle = entry.promise
    if (handle && run.active && run.claimed) {
      const waitSignal = run.foregroundWaitSignal
      await settleOrAbort(handle, signal ? AbortSignal.any([waitSignal, signal]) : waitSignal)
    }
    if (!run.active && run.claimed) run.markConsumed()
    return {
      workerId: entry.id,
      status: run.status,
      background: run.inBackground,
      result: run.result,
      error: run.error,
      stoppedWhileQueued: run.stoppedWhileQueued,
      turnBudget: run.turnBudget,
      toolUses: entry.usage.toolUses,
      tokensTotal: entry.tokensTotal,
      compactionCount: entry.usage.compactionCount,
      durationMs: (run.completedAt ?? Date.now()) - run.startedAt,
      pendingQuestion: run.pendingQuestion,
      resumeRefusal: entry.resumeRefusal,
      model: entry.model,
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
    const addenda =
      renderUnannouncedUpdates(run.unannouncedUpdates) +
      renderQuestionAffordance(entry.id, run.pendingQuestion, entry.resumeRefusal) +
      renderBudgetExhaustedAffordance(entry.id, run.status, run.turnBudget, run.pendingQuestion, entry.resumeRefusal)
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
      // 调度器 recheck 会丢弃 isActive=false 的条目并释放队列位，同时补位后面的任务。
      this.workerScheduler.recheck()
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
    // 审批挂在 worker 自己的 pi 会话上，必须按 workerId 清理，否则残留僵尸审批。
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

    // 换 run：旧 run 释放句柄并标记 replaced——它的完成通知/问题指引全部失效，
    // resume 自己的完成才是该宣布的事实。
    const previous = entry.currentRun
    previous.release()
    previous.markReplaced()
    const run = new WorkerRun('resume', isBackground)
    entry.currentRun = run
    run.watchCallerSignal(params.signal, () => this.abortWorker(entry.id))
    this.emit(entry, 'status')

    const exec: SpawnExecution = {
      prompt: params.prompt,
      maxTurns,
      modelId: params.modelId
    }
    const startThunk = async (): Promise<void> => {
      if (!run.active) return
      run.start(Date.now())
      this.emit(entry, 'status')
      if (run.aborted) {
        run.release()
        await this.finishRun(entry, run)
        return
      }
      await this.runOnSession(entry, run, exec.prompt, exec.maxTurns)
    }

    entry.promise = this.workerScheduler.schedule(
      entry.parentSessionId,
      isBackground ? entry.typeDef.quotaClass : 'foreground',
      () => run.active,
      startThunk
    )
    return { workerId: entry.id, notes, status: run.status }
  }

  // 子侧工具回调（notify_parent / ask_parent 的服务后端）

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

  // 父会话生命周期喂养（集成层义务：从 wireSession 事件流转发）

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
   * 注册表清空；Worker 会话文件按级联规则由集成层处理。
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
    this.workerScheduler.discardParent(parentSessionId)
    await Promise.allSettled(teardowns)
  }

  // retention 清理

  /**
   * 释放窗口：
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
   * pi 的 AgentSession.dispose() 不发 session_shutdown（仅 reload 路径发）。
   * MCP transport 不走 shutdown 事件，而由本处状态广播触发
   * AgentSessionService 的 worker 条目清理并统一关闭。释放是终态：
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

  // 计量订阅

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
    const ACTIVITY_THROTTLE_MS = 150
    let lastActivityEmit = 0
    let activityTimer: ReturnType<typeof setTimeout> | undefined

    const emitUsageThrottled = (): void => {
      const now = Date.now()
      if (now - lastUsageEmit < 1000) return
      lastUsageEmit = now
      this.emit(entry, 'usage')
    }

    const emitActivityThrottled = (): void => {
      const now = Date.now()
      const elapsed = now - lastActivityEmit
      if (elapsed >= ACTIVITY_THROTTLE_MS) {
        if (activityTimer !== undefined) {
          clearTimeout(activityTimer)
          activityTimer = undefined
        }
        lastActivityEmit = now
        this.emit(entry, 'activity')
        return
      }
      if (activityTimer !== undefined) return
      activityTimer = setTimeout(() => {
        activityTimer = undefined
        if (!entry.currentRun.active) return
        lastActivityEmit = Date.now()
        this.emit(entry, 'activity')
      }, ACTIVITY_THROTTLE_MS - elapsed)
    }

    const unsubscribe = session.subscribe((event) => {
      if (event.type === 'tool_execution_start') {
        const toolName = (event as { toolName?: string }).toolName ?? 'tool'
        activeTools.set(`${toolName}_${++toolKeySeq}`, toolName)
        entry.currentActivity = `正在执行 ${toolName}`
        emitActivityThrottled()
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
        emitActivityThrottled()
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
        emitActivityThrottled()
      }
    })

    return () => {
      if (activityTimer !== undefined) {
        clearTimeout(activityTimer)
        activityTimer = undefined
      }
      unsubscribe()
    }
  }

  // 内部工具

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
    this.workerScheduler.clear()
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
 * description 规范化：模型被引导给 2-8 个汉字短标题，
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
