/**
 * SubagentService.ts — 子 Agent（Worker）内核。
 *
 * 职责：Worker 注册表、派发（前台/后台）、并发限制、turn 循环驱动、通知闸门、
 * steer/resume/abort、retention 清扫、provider 错误检测与 lifetime 用量累计。
 * 设计依据 docs/agent/agent-subagent-dev-plan.md；机制对照翻译自 gotgenes pi-subagents
 * （scratch/subagent-research/gotgenes/src/，逐文件对照清单见方案第 3 章）。
 *
 * 与集成层（AgentSessionService）的边界：
 * - 本服务不认识 pi 的 createAgentSession/PermissionEngine/写锁——子会话的创建与接线
 *   全部经注入的 ChildSessionAssembler 委托给集成层（集成层复用 wireSession 同款逻辑，
 *   并负责把 worker 会话标记为空闲淘汰豁免）。
 * - 父会话状态（run 活动/压缩/手动压缩排队）经注入的 ParentHandleFactory 实时读取；
 *   run 相位事件由集成层调用 onParentAgentStart/Settled/CompactionEnd 喂入。
 * - 本服务只注入父会话对话（通知/通报），不读父会话消息。
 */

import { randomUUID } from 'node:crypto'
import type {
  WorkerChangedEvent,
  WorkerRecord,
  WorkerResumeRefusal,
  WorkerRunView,
  WorkerStatus,
  WorkerType
} from '../../shared/types/subagent'
import { resolveWorkerType } from './subagentTypes'
import {
  normalizeMaxTurns,
  runTurnLoop,
  DEFAULT_WRAP_UP_TURNS,
  type ChildSessionHandle
} from './subagentLifecycle'
import {
  WorkerNotificationGate,
  UPDATE_MESSAGE_MAX_LENGTH,
  WORKER_RESULT_MAX_CHARS,
  type ParentNotificationSink
} from './subagentNotification'

// ---------------------------------------------------------------------------
// 集成层注入契约
// ---------------------------------------------------------------------------

/** 子会话装配参数（内核计算，集成层消费）。 */
export interface ChildAssemblyParams {
  workerId: string
  parentSessionId: string
  type: WorkerType
  /** 角色层系统提示词片段（装入 <agent_instructions>）。 */
  rolePrompt: string
  /** 严格 allowlist（null 表示不限，仅 excludeTools 防递归）。 */
  allowlist: string[] | null
  /** 防递归 denylist：三个父侧工具名。 */
  excludeTools: string[]
  modelId?: string
  /** ask_parent 的记录回调（写入当前 run）。 */
  recordQuestion: (question: string) => void
  /** notify_parent 的通报回调。 */
  announceUpdate: (message: string) => void
}

/**
 * 子会话装配工厂——由集成层实现：createAgentSession 进程内创建、复用父会话
 * modelRuntime/settingsManager、cwd 继承父会话、wireSession 同款接线（权限/写锁/
 * 文件变更/事件转发带 worker 归因）、空闲淘汰豁免、worker_origin 自定义条目写入。
 * 返回的句柄只需满足内核视角的最小接口。
 */
export type ChildSessionAssembler = (params: ChildAssemblyParams) => Promise<ChildSessionHandle>

/** 父会话实时状态（集成层实现）。 */
export interface ParentHandle extends ParentNotificationSink {
  readonly sessionId: string
  readonly cwd: string
}

export type ParentHandleFactory = (parentSessionId: string) => ParentHandle | undefined

/** worker-changed 广播出口（集成层桥接到 IPC）。 */
export type WorkerChangedEmitter = (event: WorkerChangedEvent) => void

export interface SubagentServiceDeps {
  assembleChild: ChildSessionAssembler
  getParentHandle: ParentHandleFactory
  emitChanged: WorkerChangedEmitter
  /** 全局后台并发上限（缺省 4）。 */
  maxConcurrentBackground?: number
  /** 单父会话后台并发公平配额（缺省 3）。 */
  maxPerParent?: number
  /** 前台并发独立上限（缺省 2，前台不能 FIFO 排队——父 loop 在等工具结果）。 */
  maxConcurrentForeground?: number
  /** 单 run 累计派生上限（缺省 32）。 */
  maxSpawnsPerParentRun?: number
  /** 后台排队上限（缺省 8，溢出直接返回错误而非无限排队）。 */
  maxQueuedBackground?: number
  /** retention sweep 间隔（缺省 5 分钟）。 */
  sweepIntervalMs?: number
  /** 已收集结果的 resume 窗口（缺省 10 分钟）。 */
  consumedRetentionMs?: number
  /** 未收集结果的安全上限（缺省 12 小时）。 */
  unconsumedRetentionMs?: number
}

// ---------------------------------------------------------------------------
// 常量与内部结构
// ---------------------------------------------------------------------------

/** 父侧三个工具名——Worker 会话 excludeTools 防递归。 */
export const PARENT_SIDE_TOOL_NAMES = ['subagent', 'worker_result', 'worker_steer'] as const

interface WorkerRun {
  kind: 'initial' | 'resume'
  inBackground: boolean
  status: WorkerStatus
  startedAt: number
  completedAt?: number
  result?: string
  error?: string
  consumed: boolean
  consumedAt?: number
  claimed: boolean
  replaced: boolean
  pendingQuestion?: string
  updates: string[]
  announcedUpdates?: number
  turnBudget?: WorkerRunView['turnBudget']
  stoppedWhileQueued?: boolean
  abortController: AbortController
}

function freshRun(kind: 'initial' | 'resume', inBackground: boolean): WorkerRun {
  return {
    kind,
    inBackground,
    status: 'queued',
    startedAt: 0,
    consumed: false,
    claimed: false,
    replaced: false,
    updates: [],
    abortController: new AbortController()
  }
}

function runToView(run: WorkerRun): WorkerRunView {
  return {
    kind: run.kind,
    inBackground: run.inBackground,
    status: run.status,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    result: run.result,
    error: run.error,
    consumed: run.consumed,
    claimed: run.claimed,
    replaced: run.replaced,
    pendingQuestion: run.pendingQuestion,
    updates: [...run.updates],
    announcedUpdates: run.announcedUpdates,
    turnBudget: run.turnBudget,
    stoppedWhileQueued: run.stoppedWhileQueued
  }
}

interface WorkerEntry {
  id: string
  parentSessionId: string
  type: WorkerType
  requestedType?: string
  description: string
  createdAt: number
  run: WorkerRun
  session?: ChildSessionHandle
  sessionReleased: boolean
  outputFile?: string
  usage: { input: number; output: number; cacheWrite: number }
  toolUses: number
  compactionCount: number
  currentActivity: string
  pendingSteers: string[]
  /** 运行态会话事件订阅的退订函数（跨 run 持久）。 */
  unsubscribeMetrics?: () => void
  promise?: Promise<void>
  /** 排队中的 spawn 参数（槽位打开时取用，启动即清）。 */
  spawnParams?: SpawnParams
}

/** 派发参数（工具调用与 resume 共用）。 */
export interface SpawnParams {
  parentSessionId: string
  workerType: string
  prompt: string
  description?: string
  modelId?: string
  maxTurns?: number
}

function isRunActive(status: WorkerStatus): boolean {
  return status === 'queued' || status === 'running'
}

// ---------------------------------------------------------------------------
// SubagentService
// ---------------------------------------------------------------------------

export class SubagentService {
  private readonly deps: SubagentServiceDeps
  private readonly workers = new Map<string, WorkerEntry>()
  private readonly gates = new Map<string, WorkerNotificationGate>()
  /** 父会话 run 相位（通知闸门用），由集成层事件喂入。 */
  private readonly parentRunActive = new Map<string, boolean>()
  /** 父会话当前 run 内累计派生计数。 */
  private readonly spawnCountByParent = new Map<string, number>()
  private sweepTimer?: ReturnType<typeof setInterval>

  constructor(deps: SubagentServiceDeps) {
    this.deps = deps
    this.sweepTimer = setInterval(() => this.sweep(), deps.sweepIntervalMs ?? 5 * 60 * 1000)
    // 不阻塞应用退出：sweep 是清理性质，没有它退出也正确。
    if (typeof this.sweepTimer === 'object' && this.sweepTimer !== null && 'unref' in this.sweepTimer) {
      ;(this.sweepTimer as { unref: () => void }).unref()
    }
  }

  private limits() {
    return {
      maxConcurrentBackground: this.deps.maxConcurrentBackground ?? 4,
      maxPerParent: this.deps.maxPerParent ?? 3,
      maxConcurrentForeground: this.deps.maxConcurrentForeground ?? 2,
      maxSpawnsPerParentRun: this.deps.maxSpawnsPerParentRun ?? 32,
      maxQueuedBackground: this.deps.maxQueuedBackground ?? 8,
      consumedRetentionMs: this.deps.consumedRetentionMs ?? 10 * 60 * 1000,
      unconsumedRetentionMs: this.deps.unconsumedRetentionMs ?? 12 * 60 * 60 * 1000
    }
  }

  // ---------- 注册表查询 ----------

  getRecord(workerId: string): WorkerRecord | undefined {
    const entry = this.workers.get(workerId)
    return entry ? this.toRecord(entry) : undefined
  }

  listByParent(parentSessionId: string): WorkerRecord[] {
    return [...this.workers.values()]
      .filter((w) => w.parentSessionId === parentSessionId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((w) => this.toRecord(w))
  }

  private toRecord(entry: WorkerEntry): WorkerRecord {
    return {
      id: entry.id,
      parentSessionId: entry.parentSessionId,
      workerSessionId: entry.session?.sessionId,
      type: entry.type,
      requestedType: entry.requestedType,
      description: entry.description,
      status: entry.run.status,
      inBackground: entry.run.inBackground,
      run: runToView(entry.run),
      usage: { ...entry.usage },
      toolUses: entry.toolUses,
      compactionCount: entry.compactionCount,
      currentActivity: entry.currentActivity,
      createdAt: entry.createdAt,
      outputFile: entry.outputFile ?? entry.session?.outputFile,
      sessionReleased: entry.sessionReleased
    }
  }

  private emitChanged(entry: WorkerEntry, cause: WorkerChangedEvent['cause']): void {
    try {
      this.deps.emitChanged({
        parentSessionId: entry.parentSessionId,
        workerId: entry.id,
        cause,
        record: this.toRecord(entry)
      })
    } catch {
      // 广播失败不影响内核生命周期。
    }
  }

  // ---------- 父会话事件喂入（集成层调用） ----------

  onParentAgentStart(parentSessionId: string): void {
    this.parentRunActive.set(parentSessionId, true)
    // 新 run 重置累计派生计数。
    this.spawnCountByParent.set(parentSessionId, 0)
    this.gates.get(parentSessionId)?.onParentAgentStart()
  }

  onParentAgentSettled(parentSessionId: string): void {
    this.parentRunActive.set(parentSessionId, false)
    this.gates.get(parentSessionId)?.onParentAgentSettled()
  }

  onParentCompactionEnd(parentSessionId: string): void {
    this.gates.get(parentSessionId)?.onParentCompactionEnd()
  }

  /** 父会话销毁/删除：名下运行中 Worker 全部 abort 并 dispose，注册表清空，闸门销毁。 */
  async onParentDestroyed(parentSessionId: string): Promise<void> {
    this.gates.get(parentSessionId)?.dispose()
    this.gates.delete(parentSessionId)
    this.parentRunActive.delete(parentSessionId)
    this.spawnCountByParent.delete(parentSessionId)
    const mine = [...this.workers.values()].filter((w) => w.parentSessionId === parentSessionId)
    await Promise.all(
      mine.map(async (entry) => {
        try {
          this.abort(entry.id)
          await this.disposeEntry(entry)
        } catch {
          // 销毁路径尽前清，单个失败不阻塞其余。
        }
      })
    )
  }

  // ---------- 派发 ----------

  private checkSpawnAdmission(parentSessionId: string): string | undefined {
    const count = this.spawnCountByParent.get(parentSessionId) ?? 0
    if (count >= this.limits().maxSpawnsPerParentRun) {
      return `本次 run 内已累计派发 ${count} 个 Worker（上限 ${this.limits().maxSpawnsPerParentRun}），停止派发以防失控循环。如需继续请在新消息中要求。`
    }
    return undefined
  }

  private createEntry(params: SpawnParams, inBackground: boolean): WorkerEntry {
    const resolved = resolveWorkerType(params.workerType)
    const id = 'wk-' + randomUUID().slice(0, 8)
    const entry: WorkerEntry = {
      id,
      parentSessionId: params.parentSessionId,
      type: resolved.config.type,
      requestedType: resolved.requestedType,
      description: (params.description ?? '').trim() || params.prompt.replace(/\s+/g, ' ').slice(0, 48),
      createdAt: Date.now(),
      run: freshRun('initial', inBackground),
      sessionReleased: false,
      usage: { input: 0, output: 0, cacheWrite: 0 },
      toolUses: 0,
      compactionCount: 0,
      currentActivity: '',
      pendingSteers: []
    }
    this.workers.set(id, entry)
    this.spawnCountByParent.set(params.parentSessionId, (this.spawnCountByParent.get(params.parentSessionId) ?? 0) + 1)
    this.emitChanged(entry, 'created')
    return entry
  }

  private activeBackgroundCount(exceptParent?: string): number {
    let n = 0
    for (const w of this.workers.values()) {
      if (w.run.inBackground && isRunActive(w.run.status) && w.run.status === 'running' && w.parentSessionId !== exceptParent) n++
    }
    return n
  }

  private runningBackgroundFor(parentSessionId: string): number {
    let n = 0
    for (const w of this.workers.values()) {
      if (w.parentSessionId === parentSessionId && w.run.inBackground && w.run.status === 'running') n++
    }
    return n
  }

  private queuedBackgroundCount(): number {
    let n = 0
    for (const w of this.workers.values()) {
      if (w.run.inBackground && w.run.status === 'queued') n++
    }
    return n
  }

  private runningForegroundCount(): number {
    let n = 0
    for (const w of this.workers.values()) {
      if (!w.run.inBackground && w.run.status === 'running') n++
    }
    return n
  }

  /**
   * 后台派发：立即返回 worker id。并发准入——全局上限与父会话公平配额同时检查，
   * 不满足则 FIFO 排队（跳过阻塞者录取后续可入学者，防 head-of-line 饿死）；
   * 排队溢出返回错误。
   */
  spawnBackground(params: SpawnParams): { ok: true; workerId: string; queued: boolean; note?: string } | { ok: false; error: string } {
    const admissionError = this.checkSpawnAdmission(params.parentSessionId)
    if (admissionError) return { ok: false, error: admissionError }
    const parent = this.deps.getParentHandle(params.parentSessionId)
    if (!parent) return { ok: false, error: `父会话 ${params.parentSessionId} 不存在或已销毁` }

    const entry = this.createEntry(params, true)
    const note = entry.requestedType ? `未知类型 "${entry.requestedType}" 已回退为 general。` : undefined

    if (!this.canAdmitBackground(entry)) {
      if (this.queuedBackgroundCount() >= this.limits().maxQueuedBackground) {
        entry.run.status = 'error'
        entry.run.error = '后台排队溢出'
        entry.run.completedAt = Date.now()
        this.workers.delete(entry.id)
        return { ok: false, error: `后台 Worker 排队已满（${this.limits().maxQueuedBackground}），请稍后重试或用前台模式` }
      }
      entry.spawnParams = params
      return { ok: true, workerId: entry.id, queued: true, note }
    }
    this.startEntry(entry, params).catch(() => {})
    return { ok: true, workerId: entry.id, queued: false, note }
  }

  /**
   * 前台派发：await 至完成，返回终态记录。前台并发独立上限，超限直接返回错误
   * （不能 FIFO 排队——父 agent loop 在等工具结果，排队即死等）。
   */
  async spawnForeground(params: SpawnParams, signal?: AbortSignal): Promise<{ ok: true; record: WorkerRecord; note?: string } | { ok: false; error: string }> {
    const admissionError = this.checkSpawnAdmission(params.parentSessionId)
    if (admissionError) return { ok: false, error: admissionError }
    if (this.runningForegroundCount() >= this.limits().maxConcurrentForeground) {
      return { ok: false, error: `前台 Worker 并发已达上限（${this.limits().maxConcurrentForeground}）。如需并行请使用 run_in_background。` }
    }
    const parent = this.deps.getParentHandle(params.parentSessionId)
    if (!parent) return { ok: false, error: `父会话 ${params.parentSessionId} 不存在或已销毁` }

    const entry = this.createEntry(params, false)
    const note = entry.requestedType ? `未知类型 "${entry.requestedType}" 已回退为 general。` : undefined
    // 前台 run 的结果由调用方（subagent 工具返回值）交付——born claimed，不发完成通知。
    entry.run.claimed = true

    if (signal) {
      // 调用方中断 = 中止本次等待，但 Worker 继续跑（查询语义，取消工作是 abort 的事）。
      // 前台语义下父 loop 已离开，结果无人收集——中断等同于放弃载体认领。
      signal.addEventListener('abort', () => { entry.run.claimed = false }, { once: true })
    }

    await this.startEntry(entry, params).catch(() => {})
    return { ok: true, record: this.toRecord(entry), note }
  }

  private canAdmitBackground(entry: WorkerEntry): boolean {
    const running = this.activeBackgroundCount()
    if (running >= this.limits().maxConcurrentBackground) return false
    if (this.runningBackgroundFor(entry.parentSessionId) >= this.limits().maxPerParent) return false
    return true
  }

  /** 任一后台 run 终结后调用：按 FIFO 顺序跳过不可入学者，录取下一个可入学的排队者。 */
  private admitQueued(): void {
    const queued = [...this.workers.values()]
      .filter((w) => w.run.inBackground && w.run.status === 'queued')
      .sort((a, b) => a.createdAt - b.createdAt)
    for (const entry of queued) {
      if (!this.canAdmitBackground(entry)) continue
      const params = entry.spawnParams
      if (!params) continue
      this.startEntry(entry, params).catch(() => {})
    }
  }

  // ---------- run 执行 ----------

  /**
   * 装配子会话并驱动 turn 循环。always resolves——终态落在 entry.run 上。
   * 组装失败/provider 错误/abort 全部经统一终态转换处理。
   */
  private async startEntry(entry: WorkerEntry, params: SpawnParams, resumePrompt?: string): Promise<void> {
    // 排队者在槽位打开时可能已被 abort——守卫 no-op。
    if (!isRunActive(entry.run.status)) return
    entry.spawnParams = undefined // 启动后不再需要（防残留大字符串）

    entry.run.status = 'running'
    entry.run.startedAt = Date.now()
    this.emitChanged(entry, 'status')

    if (!entry.session) {
      const typeConfig = resolveWorkerType(params.workerType).config
      try {
        entry.session = await this.deps.assembleChild({
          workerId: entry.id,
          parentSessionId: params.parentSessionId,
          type: entry.type,
          rolePrompt: typeConfig.rolePrompt,
          allowlist: typeConfig.resolveAllowlist(),
          excludeTools: [...PARENT_SIDE_TOOL_NAMES],
          modelId: params.modelId,
          recordQuestion: (question) => { entry.run.pendingQuestion = question; this.emitChanged(entry, 'status') },
          announceUpdate: (message) => this.announceUpdate(entry, message)
        })
        entry.outputFile = entry.session.outputFile
        this.attachMetrics(entry)
        // 会话就绪：flush 缓冲的 steer。
        for (const msg of entry.pendingSteers.splice(0)) {
          entry.session.steer(msg).catch(() => {})
        }
      } catch (err) {
        this.failRun(entry, err)
        return
      }
    }

    const prompt = resumePrompt ?? params.prompt
    const typeConfig = resolveWorkerType(params.workerType).config
    const maxTurns = normalizeMaxTurns(params.maxTurns ?? typeConfig.defaultMaxTurns)

    try {
      const result = await runTurnLoop(entry.session, prompt, { maxTurns, wrapUpTurns: DEFAULT_WRAP_UP_TURNS }, {
        signal: entry.run.abortController.signal,
        onTurnBudget: (budget) => {
          entry.run.turnBudget = budget
          this.emitChanged(entry, 'progress')
        }
      })
      this.completeRun(entry, result)
    } catch (err) {
      this.failRun(entry, err)
    }
  }

  private completeRun(entry: WorkerEntry, result: { responseText: string; turnBudget: WorkerRun['turnBudget'] }): void {
    const exhausted = result.turnBudget?.phase === 'exhausted'
    entry.run.turnBudget = result.turnBudget
    if (entry.run.status !== 'running') {
      // 已被 abort/外部终态化——结果文本仍记录，但状态以先到者为准。
      entry.run.result = result.responseText || entry.run.result
      entry.run.completedAt ??= Date.now()
    } else if (exhausted) {
      entry.run.status = 'aborted'
      entry.run.result = result.responseText
      entry.run.error = 'turn 预算耗尽中止'
      entry.run.completedAt = Date.now()
    } else {
      entry.run.status = 'completed'
      entry.run.result = result.responseText
      entry.run.completedAt = Date.now()
    }
    entry.currentActivity = ''
    this.emitChanged(entry, 'status')
    this.notifyCompletion(entry)
    this.admitQueued()
  }

  private failRun(entry: WorkerEntry, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err)
    if (isRunActive(entry.run.status)) {
      entry.run.status = 'error'
      entry.run.completedAt = Date.now()
    }
    entry.run.error = message
    // 失败的 run 丢弃挂起问题——"答复并续跑"在失败后不是正确的下一步。
    entry.run.pendingQuestion = undefined
    entry.currentActivity = ''
    this.emitChanged(entry, 'status')
    this.notifyCompletion(entry)
    this.admitQueued()
  }

  /** 完成通知投递：仅后台 run 进闸门（前台结果由载体交付）。 */
  private notifyCompletion(entry: WorkerEntry): void {
    if (!entry.run.inBackground) return
    const gate = this.ensureGate(entry.parentSessionId)
    gate.sendCompletion(this.toRecord(entry), runToView(entry.run))
  }

  private announceUpdate(entry: WorkerEntry, message: string): void {
    const truncated = message.length > UPDATE_MESSAGE_MAX_LENGTH ? message.slice(0, UPDATE_MESSAGE_MAX_LENGTH) : message
    entry.run.updates.push(truncated)
    this.emitChanged(entry, 'progress')
    const gate = this.ensureGate(entry.parentSessionId)
    gate.sendUpdate(this.toRecord(entry), runToView(entry.run), truncated)
  }

  private ensureGate(parentSessionId: string): WorkerNotificationGate {
    let gate = this.gates.get(parentSessionId)
    if (!gate) {
      const parent = this.deps.getParentHandle(parentSessionId)
      const sink: ParentNotificationSink = parent ?? {
        // 父句柄缺失（销毁竞态）时的黑洞 sink：通知丢弃，不炸生命周期。
        sendCustomMessage: () => {},
        isCompacting: () => false,
        hasQueuedCompaction: () => false
      }
      gate = new WorkerNotificationGate(sink)
      if (this.parentRunActive.get(parentSessionId)) gate.onParentAgentStart()
      this.gates.set(parentSessionId, gate)
    }
    return gate
  }

  // ---------- 指标订阅（usage/工具数/压缩计数/当前活动） ----------

  private attachMetrics(entry: WorkerEntry): void {
    if (!entry.session || entry.unsubscribeMetrics) return
    let lastHeartbeat = 0
    const heartbeat = (): void => {
      const now = Date.now()
      if (now - lastHeartbeat >= 1000) {
        lastHeartbeat = now
        this.emitChanged(entry, 'progress')
      }
    }
    entry.unsubscribeMetrics = entry.session.subscribe((event) => {
      if (event.type === 'message_end') {
        const message = (event as { message?: { role?: string; usage?: { input?: number; output?: number; cacheWrite?: number } } }).message
        if (message?.role === 'assistant' && message.usage) {
          entry.usage.input += message.usage.input ?? 0
          entry.usage.output += message.usage.output ?? 0
          entry.usage.cacheWrite += message.usage.cacheWrite ?? 0
          heartbeat()
        }
      } else if (event.type === 'tool_execution_start') {
        const toolName = (event as { toolName?: string }).toolName ?? ''
        entry.toolUses += 1
        entry.currentActivity = describeToolActivity(toolName, (event as { args?: unknown }).args)
        heartbeat()
      } else if (event.type === 'tool_execution_end') {
        entry.currentActivity = ''
      } else if (event.type === 'compaction_start') {
        entry.compactionCount += 1
        heartbeat()
      }
    })
  }

  // ---------- steer / abort / resume / result ----------

  /** 向运行中 Worker 注入转向消息。会话未就绪时缓冲，就绪后 flush。 */
  async steer(workerId: string, message: string): Promise<{ ok: boolean; error?: string }> {
    const entry = this.workers.get(workerId)
    if (!entry) return { ok: false, error: `Worker ${workerId} 不存在（注册表随父会话销毁清空，可能已过期）` }
    if (!isRunActive(entry.run.status)) {
      return { ok: false, error: `Worker ${workerId} 当前状态为 ${entry.run.status}，不是运行中，无法转向` }
    }
    if (!entry.session) {
      entry.pendingSteers.push(message)
      return { ok: true }
    }
    try {
      await entry.session.steer(message)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: `转向失败：${err instanceof Error ? err.message : String(err)}` }
    }
  }

  abort(workerId: string): boolean {
    const entry = this.workers.get(workerId)
    if (!entry || !isRunActive(entry.run.status)) return false
    if (entry.run.status === 'queued') {
      entry.run.status = 'stopped'
      entry.run.stoppedWhileQueued = true
      entry.run.completedAt = Date.now()
    } else {
      entry.run.abortController.abort()
      entry.run.status = 'stopped'
      entry.run.completedAt = Date.now()
    }
    entry.currentActivity = ''
    this.emitChanged(entry, 'status')
    this.notifyCompletion(entry)
    this.admitQueued()
    return true
  }

  /** 读取结果（worker_result 工具）。拉取即 consumed——短 retention 窗口自此计时。 */
  getResult(workerId: string): { ok: true; record: WorkerRecord; resultText: string } | { ok: false; error: string } {
    const entry = this.workers.get(workerId)
    if (!entry) return { ok: false, error: `Worker ${workerId} 不存在（可能来自已销毁/切换的会话）` }
    const record = this.toRecord(entry)
    if (isRunActive(entry.run.status)) {
      return { ok: true, record, resultText: `Worker 仍在${entry.run.status === 'queued' ? '排队' : '运行'}中，尚无结果。` }
    }
    entry.run.consumed = true
    entry.run.consumedAt ??= Date.now()
    let text = entry.run.result ?? ''
    if (entry.run.error) text = text ? `${text}\n\n错误：${entry.run.error}` : `错误：${entry.run.error}`
    if (text.length > WORKER_RESULT_MAX_CHARS) {
      text = text.slice(0, WORKER_RESULT_MAX_CHARS) + `\n……（结果超过 ${WORKER_RESULT_MAX_CHARS} 字符，尾部已截断）`
    }
    return { ok: true, record, resultText: text || '（无文本输出）' }
  }

  /** resume 前置检查（也供 UI 决定按钮显隐）。 */
  resumeRefusal(workerId: string): WorkerResumeRefusal | undefined {
    const entry = this.workers.get(workerId)
    if (!entry) return 'unknown-worker'
    if (entry.run.status === 'running') return 'still-running'
    if (entry.run.status === 'queued') return 'resume-queued'
    if (entry.sessionReleased) return 'session-released'
    if (!entry.session) return 'no-session'
    return undefined
  }

  /**
   * 续跑：携带新 prompt 继续既有会话（上下文完整保留）。
   * 旧 run 标记 replaced（其未投递通知作废），新 run 独立 abort 杠杆。
   */
  async resume(workerId: string, prompt: string, opts: { inBackground: boolean }): Promise<{ ok: true; note?: string } | { ok: false; error: string }> {
    const entry = this.workers.get(workerId)
    const refusal = this.resumeRefusal(workerId)
    if (refusal || !entry) {
      const reasonText: Record<WorkerResumeRefusal, string> = {
        'unknown-worker': `Worker ${workerId} 不存在`,
        'still-running': '仍在运行中，不能续跑',
        'resume-queued': '已有续跑在排队',
        'no-session': '会话尚未建立',
        'session-released': '会话已释放（终态），不可续跑'
      }
      return { ok: false, error: reasonText[refusal ?? 'unknown-worker'] }
    }

    // 续跑即新 run：旧 run 释放并标记取代。
    entry.run.replaced = true
    entry.run = freshRun('resume', opts.inBackground)
    entry.run.claimed = !opts.inBackground
    this.emitChanged(entry, 'status')

    const params: SpawnParams = {
      parentSessionId: entry.parentSessionId,
      workerType: entry.type,
      prompt,
      description: entry.description
    }

    if (opts.inBackground) {
      if (!this.canAdmitBackground(entry)) {
        if (this.queuedBackgroundCount() >= this.limits().maxQueuedBackground) {
          entry.run.status = 'error'
          entry.run.error = '后台排队溢出'
          this.emitChanged(entry, 'status')
          return { ok: false, error: '后台排队已满，无法排队续跑' }
        }
        entry.spawnParams = params
        return { ok: true }
      }
      this.startEntry(entry, params, prompt).catch(() => {})
      return { ok: true }
    }

    if (this.runningForegroundCount() >= this.limits().maxConcurrentForeground) {
      entry.run.status = 'error'
      entry.run.error = '前台并发超限'
      this.emitChanged(entry, 'status')
      return { ok: false, error: `前台 Worker 并发已达上限（${this.limits().maxConcurrentForeground}）` }
    }
    await this.startEntry(entry, params, prompt).catch(() => {})
    return { ok: true }
  }

  /** transcript 只读出口（消息历史）。 */
  getTranscript(workerId: string): readonly unknown[] | undefined {
    return this.workers.get(workerId)?.session?.messages
  }

  // ---------- retention 与清理 ----------

  /**
   * 定时清扫：过期条目释放会话。
   * 窗口规则（对照 gotgenes resolveRetentionWindow）：
   * - 已收集且无未答问题：max(完成时刻, 收集时刻) + 10 分钟；
   * - 未收集：完成时刻 + 12 小时；
   * - 携带未答问题不适用短窗口（问题未答前必须可 resume）。
   */
  private sweep(): void {
    const now = Date.now()
    const { consumedRetentionMs, unconsumedRetentionMs } = this.limits()
    for (const entry of this.workers.values()) {
      if (isRunActive(entry.run.status) || entry.sessionReleased || !entry.session) continue
      const completedAt = entry.run.completedAt ?? entry.createdAt
      const hasPendingQuestion = entry.run.pendingQuestion !== undefined
      const referenceAt =
        entry.run.consumed && !hasPendingQuestion
          ? Math.max(completedAt, entry.run.consumedAt ?? 0)
          : completedAt
      const windowMs = entry.run.consumed && !hasPendingQuestion ? consumedRetentionMs : unconsumedRetentionMs
      if (now - referenceAt >= windowMs) {
        this.releaseSession(entry).catch(() => {})
      }
    }
  }

  /** 释放会话但保留记录：transcript 指针留存，resume 自此拒绝（终态）。 */
  private async releaseSession(entry: WorkerEntry): Promise<void> {
    const session = entry.session
    if (!session || entry.sessionReleased) return
    entry.sessionReleased = true
    entry.outputFile = session.outputFile
    entry.unsubscribeMetrics?.()
    entry.unsubscribeMetrics = undefined
    entry.session = undefined
    try {
      // MultiDeck 扩展无 session_shutdown 监听者，dispose 直接执行；
      // 顺序仍固定为"先停指标订阅、再 dispose、最后更新记录"（见上文）。
      session.dispose()
    } catch {
      // dispose 必须尽力成功。
    }
    this.emitChanged(entry, 'released')
  }

  private async disposeEntry(entry: WorkerEntry): Promise<void> {
    await this.releaseSession(entry)
    this.workers.delete(entry.id)
    try {
      this.deps.emitChanged({
        parentSessionId: entry.parentSessionId,
        workerId: entry.id,
        cause: 'removed',
        record: this.toRecord(entry)
      })
    } catch {
      // 广播失败不影响清理。
    }
  }

  /** 应用退出/服务关闭：全部 abort + dispose，停 sweep。 */
  async shutdown(): Promise<void> {
    if (this.sweepTimer) clearInterval(this.sweepTimer)
    this.sweepTimer = undefined
    for (const gate of this.gates.values()) gate.dispose()
    this.gates.clear()
    const all = [...this.workers.values()]
    await Promise.all(
      all.map(async (entry) => {
        try {
          this.abort(entry.id)
          await this.disposeEntry(entry)
        } catch {
          // 退出路径尽前清。
        }
      })
    )
  }
}

/** 当前活动的一句话描述（UI 进度行）。 */
function describeToolActivity(toolName: string, args: unknown): string {
  const obj = (args ?? {}) as Record<string, unknown>
  const path = (obj.path ?? obj.filePath ?? obj.file_path ?? '') as string
  const base = path ? path.replace(/\\/g, '/').split('/').pop() ?? path : ''
  switch (toolName) {
    case 'read':
      return base ? `正在读 ${base}` : '正在读文件'
    case 'edit':
    case 'write':
      return base ? `正在编辑 ${base}` : '正在写文件'
    case 'bash':
    case 'powershell': {
      const cmd = ((obj.command as string) ?? '').slice(0, 40)
      return cmd ? `正在执行 ${cmd}` : '正在执行命令'
    }
    case 'grep':
    case 'find':
      return '正在搜索'
    case 'ls':
      return '正在列目录'
    case 'web_search':
      return '正在联网搜索'
    case 'web_fetch':
      return '正在抓取网页'
    default:
      return toolName ? `正在调用 ${toolName}` : ''
  }
}
