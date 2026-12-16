import { randomUUID } from 'crypto'
import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  Context,
  Model,
  SimpleStreamOptions
} from '@earendil-works/pi-ai'
import type {
  AgentModelConnectivityErrorCode,
  AgentModelConnectivityEvent,
  AgentModelConnectivityResult,
  AgentModelConnectivityRunInfo,
  AgentModelConnectivityTarget,
  AgentThinkingLevel
} from '../../shared/types/agentRuntime'
import { redactShellOutput, safeError } from './redact'

const DEFAULT_PROBE_TIMEOUT_MS = 20_000
const DEFAULT_MAX_GLOBAL_CONCURRENCY = 4
const DEFAULT_MAX_PER_PROVIDER_CONCURRENCY = 2
const REASONING_EARLY_CONFIRM_CHARS = 16
const MAX_ERROR_DETAIL_CHARS = 300

export function modelConnectivityKey(providerId: string, modelId: string): string {
  return `${providerId}:${modelId}`
}

export function sanitizeConnectivityError(raw: unknown): string {
  const safe = safeError(raw)
  const redacted = redactShellOutput(safe).replace(/\s+/g, ' ').trim()
  if (!redacted) return ''
  return redacted.length > MAX_ERROR_DETAIL_CHARS
    ? `${redacted.slice(0, MAX_ERROR_DETAIL_CHARS - 1)}…`
    : redacted
}

function extractHttpStatus(text: string): string | undefined {
  const match = /\b(400|401|402|403|404|408|422|429|500|502|503|504)\b/.exec(text)
  return match?.[1]
}

export function classifyConnectivityError(
  raw: unknown,
  timedOut = false
): {
  errorCode: AgentModelConnectivityErrorCode
  errorSummary: string
  errorDetail: string
} {
  const detail = sanitizeConnectivityError(raw)
  const lower = detail.toLowerCase()
  const status = extractHttpStatus(detail)

  if (timedOut || status === '408' || status === '504' || /timeout|timed out|etimedout/i.test(lower)) {
    return {
      errorCode: 'timeout',
      errorSummary: status ? `连接超时 (${status})` : '连接超时',
      errorDetail: detail || '请求超时，请检查网络连接或代理设置'
    }
  }

  if (
    status === '401' ||
    /unauthorized|invalid.*api.?key|authentication|invalid.?token|expired.?token|no api key|未配置凭据/i.test(lower)
  ) {
    return {
      errorCode: 'auth',
      errorSummary: status ? `认证失败 (${status})` : '认证失败',
      errorDetail: detail || '凭据无效或已过期，请检查 API Key 或重新登录'
    }
  }

  if (
    status === '402' ||
    /insufficient.*(quota|balance|credit|fund)|billing|payment required|out of credits|余额不足|额度不足/i.test(
      lower
    )
  ) {
    return {
      errorCode: 'rate_limit',
      errorSummary: status ? `余额不足 (${status})` : '额度不足',
      errorDetail: detail || '账户余额或额度不足'
    }
  }

  if (status === '429' || /rate.?limit|too many requests|quota exceeded/i.test(lower)) {
    return {
      errorCode: 'rate_limit',
      errorSummary: status ? `限流/额度不足 (${status})` : '限流/额度不足',
      errorDetail: detail || '请求过于频繁或额度已用尽'
    }
  }

  if (
    status === '403' ||
    /forbidden|permission|not allowed|unsupported_country|region|access denied|entitlement|not enabled for your/i.test(
      lower
    )
  ) {
    return {
      errorCode: 'permission',
      errorSummary: status ? `无权访问 (${status})` : '无权访问',
      errorDetail: detail || '当前账号或地区无权访问该模型'
    }
  }

  if (
    status === '404' ||
    /model.*not found|does not exist|unknown model|no such model|not_found|deprecated/i.test(lower)
  ) {
    return {
      errorCode: 'model_not_found',
      errorSummary: status ? `模型不存在 (${status})` : '模型不存在',
      errorDetail: detail || '模型不存在或暂不可用'
    }
  }

  if (
    status === '400' ||
    status === '422' ||
    /bad request|invalid.*(request|param|model)|unsupported|unprocessable/i.test(lower)
  ) {
    return {
      errorCode: 'bad_request',
      errorSummary: status ? `请求不兼容 (${status})` : '请求不兼容',
      errorDetail: detail || '请求参数或协议不兼容'
    }
  }

  if (
    status === '500' ||
    status === '502' ||
    status === '503' ||
    /internal server error|bad gateway|service unavailable|overloaded|upstream/i.test(lower)
  ) {
    return {
      errorCode: 'server',
      errorSummary: status ? `服务异常 (${status})` : '服务异常',
      errorDetail: detail || '上游服务暂时不可用'
    }
  }

  if (
    /econnrefused|enotfound|econnreset|ehostunreach|enetunreach|cert_|unable_to_verify|socket hang up|fetch failed|network error/i.test(
      lower
    )
  ) {
    return {
      errorCode: 'network',
      errorSummary: '网络连接失败',
      errorDetail: detail || '无法连接到服务端点，请检查地址与网络/代理'
    }
  }

  return {
    errorCode: 'unknown',
    errorSummary: status ? `调用失败 (${status})` : '调用失败',
    errorDetail: detail || '模型连通性测试失败'
  }
}

export interface ModelConnectivityHost {
  findModel(providerId: string, modelId: string): Model<Api> | undefined
  hasConfiguredAuth(model: Model<Api>): boolean
  getApiKeyAndHeaders(model: Model<Api>): Promise<{ ok: boolean; error?: string }>
  resolveThinkingLevel(model: Model<Api>): AgentThinkingLevel
  streamSimple(
    model: Model<Api>,
    context: Context,
    options: SimpleStreamOptions
  ): AssistantMessageEventStream
  onEvent(event: AgentModelConnectivityEvent): void
}

export interface ModelConnectivityServiceOptions {
  probeTimeoutMs?: number
  maxGlobalConcurrency?: number
  maxPerProviderConcurrency?: number
}

interface ScheduledTask {
  key: string
  target: AgentModelConnectivityTarget
  runId: string
  signal: AbortSignal
  isBatch: boolean
  onStart: () => void
  onFinish: (result: AgentModelConnectivityResult | null) => void
}

interface ActiveBatch {
  info: AgentModelConnectivityRunInfo
  controller: AbortController
  pendingKeys: Set<string>
  inFlightKeys: Set<string>
  clearedProviders: Set<string>
  previousSettled: Map<string, AgentModelConnectivityResult | null>
}

export class ModelConnectivityService {
  private readonly probeTimeoutMs: number
  private readonly maxGlobalConcurrency: number
  private readonly maxPerProviderConcurrency: number

  private results = new Map<string, AgentModelConnectivityResult>()
  private activeBatch: ActiveBatch | null = null
  private singleControllers = new Map<string, AbortController>()
  private singlePreviousSettled = new Map<string, AgentModelConnectivityResult | null>()

  private globalInFlight = 0
  private providerInFlight = new Map<string, number>()
  private waitQueue: ScheduledTask[] = []
  private disposed = false

  constructor(
    private readonly host: ModelConnectivityHost,
    options?: ModelConnectivityServiceOptions
  ) {
    this.probeTimeoutMs = options?.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
    this.maxGlobalConcurrency = options?.maxGlobalConcurrency ?? DEFAULT_MAX_GLOBAL_CONCURRENCY
    this.maxPerProviderConcurrency =
      options?.maxPerProviderConcurrency ?? DEFAULT_MAX_PER_PROVIDER_CONCURRENCY
  }

  public getState(): {
    results: Record<string, AgentModelConnectivityResult>
    activeRun: AgentModelConnectivityRunInfo | null
  } {
    const out: Record<string, AgentModelConnectivityResult> = {}
    for (const [key, value] of this.results.entries()) {
      out[key] = value
    }
    return {
      results: out,
      activeRun: this.activeBatch ? { ...this.activeBatch.info } : null
    }
  }

  public startTest(targets: AgentModelConnectivityTarget[]): AgentModelConnectivityRunInfo {
    const deduped: AgentModelConnectivityTarget[] = []
    const seen = new Set<string>()
    for (const item of targets) {
      const providerId = typeof item?.providerId === 'string' ? item.providerId.trim() : ''
      const modelId = typeof item?.modelId === 'string' ? item.modelId.trim() : ''
      if (!providerId || !modelId) continue
      const key = modelConnectivityKey(providerId, modelId)
      if (seen.has(key)) continue
      seen.add(key)
      deduped.push({ providerId, modelId })
    }

    if (deduped.length === 0) {
      throw new Error('没有可测试的模型')
    }

    if (deduped.length === 1) {
      return this.startSingleTest(deduped[0])
    }

    return this.startBatchTest(deduped)
  }

  private startSingleTest(target: AgentModelConnectivityTarget): AgentModelConnectivityRunInfo {
    const key = modelConnectivityKey(target.providerId, target.modelId)
    const existing = this.results.get(key)
    if (existing && (existing.status === 'queued' || existing.status === 'testing')) {
      return {
        runId: existing.runId ?? randomUUID(),
        total: 1,
        completed: 0,
        okCount: 0,
        errorCount: 0,
        running: true
      }
    }

    const runId = randomUUID()
    const prev = this.settledOrNull(existing)
    this.singlePreviousSettled.set(key, prev)

    const controller = new AbortController()
    this.singleControllers.set(key, controller)

    const queuedResult: AgentModelConnectivityResult = {
      providerId: target.providerId,
      modelId: target.modelId,
      status: 'queued',
      testedAt: Date.now(),
      runId
    }
    this.results.set(key, queuedResult)
    this.emitItem(key, queuedResult)

    this.enqueueTask({
      key,
      target,
      runId,
      signal: controller.signal,
      isBatch: false,
      onStart: () => {
        if (controller.signal.aborted || this.singleControllers.get(key) !== controller) return
        const testingResult: AgentModelConnectivityResult = {
          providerId: target.providerId,
          modelId: target.modelId,
          status: 'testing',
          testedAt: Date.now(),
          runId
        }
        this.results.set(key, testingResult)
        this.emitItem(key, testingResult)
      },
      onFinish: (result) => {
        if (this.singleControllers.get(key) === controller) {
          this.singleControllers.delete(key)
        }
        const previous = this.singlePreviousSettled.get(key) ?? null
        this.singlePreviousSettled.delete(key)
        if (this.disposed) return

        if (!result) {
          // Cancelled or cleared before finishing.
          if (this.results.get(key)?.runId === runId) {
            if (previous) {
              this.results.set(key, previous)
              this.emitItem(key, previous)
            } else {
              this.results.delete(key)
              this.emitItem(key, null)
            }
          }
          return
        }

        if (this.results.get(key)?.runId === runId && !controller.signal.aborted) {
          this.results.set(key, result)
          this.emitItem(key, result)
        }
      }
    })

    return {
      runId,
      total: 1,
      completed: 0,
      okCount: 0,
      errorCount: 0,
      running: true
    }
  }

  private startBatchTest(targets: AgentModelConnectivityTarget[]): AgentModelConnectivityRunInfo {
    if (this.activeBatch) {
      this.cancelBatch(this.activeBatch)
    }

    const runId = randomUUID()
    const controller = new AbortController()
    const batch: ActiveBatch = {
      info: {
        runId,
        total: targets.length,
        completed: 0,
        okCount: 0,
        errorCount: 0,
        running: true
      },
      controller,
      pendingKeys: new Set(),
      inFlightKeys: new Set(),
      clearedProviders: new Set(),
      previousSettled: new Map()
    }

    for (const target of targets) {
      const key = modelConnectivityKey(target.providerId, target.modelId)
      // Abort any standalone single probe on the same key so batch takes ownership cleanly.
      const singleCtrl = this.singleControllers.get(key)
      if (singleCtrl) {
        singleCtrl.abort()
        this.singleControllers.delete(key)
        this.removeQueuedByKey(key, (t) => !t.isBatch)
      }
      const prevSingle = this.singlePreviousSettled.get(key)
      const current = this.results.get(key)
      const settledPrev =
        prevSingle !== undefined ? prevSingle : this.settledOrNull(current)
      this.singlePreviousSettled.delete(key)

      batch.previousSettled.set(key, settledPrev)
      batch.pendingKeys.add(key)
    }

    this.activeBatch = batch
    this.emitRun({ ...batch.info })

    for (const target of targets) {
      const key = modelConnectivityKey(target.providerId, target.modelId)
      const queuedResult: AgentModelConnectivityResult = {
        providerId: target.providerId,
        modelId: target.modelId,
        status: 'queued',
        testedAt: Date.now(),
        runId
      }
      this.results.set(key, queuedResult)
      this.emitItem(key, queuedResult)

      this.enqueueTask({
        key,
        target,
        runId,
        signal: controller.signal,
        isBatch: true,
        onStart: () => {
          if (this.activeBatch !== batch || controller.signal.aborted) return
          batch.pendingKeys.delete(key)
          batch.inFlightKeys.add(key)
          const testingResult: AgentModelConnectivityResult = {
            providerId: target.providerId,
            modelId: target.modelId,
            status: 'testing',
            testedAt: Date.now(),
            runId
          }
          this.results.set(key, testingResult)
          this.emitItem(key, testingResult)
        },
        onFinish: (result) => {
          batch.pendingKeys.delete(key)
          batch.inFlightKeys.delete(key)
          if (this.disposed) return

          if (!result || this.activeBatch !== batch || controller.signal.aborted) {
            // Only restore if this item still belongs to this batch run.
            if (this.results.get(key)?.runId === runId) {
              const prev = batch.previousSettled.get(key) ?? null
              if (prev) {
                this.results.set(key, prev)
                this.emitItem(key, prev)
              } else {
                this.results.delete(key)
                this.emitItem(key, null)
              }
            }
            return
          }

          if (batch.clearedProviders.has(target.providerId)) {
            batch.info.completed += 1
            const doneAll = batch.info.completed >= batch.info.total
            if (doneAll) {
              batch.info.running = false
              this.activeBatch = null
              this.emitRun(null)
            }
            return
          }

          batch.info.completed += 1
          if (result.status === 'ok') batch.info.okCount += 1
          else if (result.status === 'error') batch.info.errorCount += 1

          const doneAll = batch.info.completed >= batch.info.total
          if (doneAll) {
            batch.info.running = false
            this.activeBatch = null
          }

          this.results.set(key, result)
          this.emitItem(key, result)
          if (doneAll) {
            this.emitRun(null)
          }
        }
      })
    }

    return { ...batch.info }
  }

  public cancelTest(runId?: string): void {
    if (runId) {
      if (this.activeBatch && this.activeBatch.info.runId === runId) {
        this.cancelBatch(this.activeBatch)
        return
      }
      // Also support cancelling a specific single probe by runId.
      for (const [key, ctrl] of this.singleControllers.entries()) {
        const current = this.results.get(key)
        if (current?.runId === runId) {
          this.cancelSingleKey(key, ctrl)
          break
        }
      }
      return
    }

    if (this.activeBatch) {
      this.cancelBatch(this.activeBatch)
    }
    for (const [key, ctrl] of [...this.singleControllers.entries()]) {
      this.cancelSingleKey(key, ctrl)
    }
  }

  private cancelSingleKey(key: string, ctrl: AbortController): void {
    ctrl.abort()
    this.singleControllers.delete(key)
    this.removeQueuedByKey(key, (t) => !t.isBatch)
    const prev = this.singlePreviousSettled.get(key) ?? null
    this.singlePreviousSettled.delete(key)
    if (this.disposed) return
    if (prev) {
      this.results.set(key, prev)
      this.emitItem(key, prev)
    } else {
      this.results.delete(key)
      this.emitItem(key, null)
    }
  }

  private cancelBatch(batch: ActiveBatch): void {
    batch.controller.abort()
    this.waitQueue = this.waitQueue.filter((task) => !(task.isBatch && task.runId === batch.info.runId))
    if (this.activeBatch === batch) {
      this.activeBatch = null
    }
    if (this.disposed) return

    const keysToRestore = new Set([...batch.pendingKeys, ...batch.inFlightKeys])
    for (const key of keysToRestore) {
      const prev = batch.previousSettled.get(key) ?? null
      if (prev) {
        this.results.set(key, prev)
        this.emitItem(key, prev)
      } else {
        this.results.delete(key)
        this.emitItem(key, null)
      }
    }
    batch.pendingKeys.clear()
    this.emitRun(null)
  }

  public clearResults(providerId?: string): void {
    const cleanProvider = providerId?.trim() || undefined

    if (!cleanProvider) {
      if (this.activeBatch) {
        this.activeBatch.previousSettled.clear()
        this.cancelBatch(this.activeBatch)
      }
      for (const [key, ctrl] of [...this.singleControllers.entries()]) {
        this.singlePreviousSettled.delete(key)
        ctrl.abort()
        this.singleControllers.delete(key)
      }
      this.waitQueue = []
      this.results.clear()
      if (!this.disposed) {
        this.host.onEvent({ kind: 'cleared' })
      }
      return
    }

    const prefix = `${cleanProvider}:`
    for (const [key, ctrl] of [...this.singleControllers.entries()]) {
      if (!key.startsWith(prefix)) continue
      this.singlePreviousSettled.delete(key)
      ctrl.abort()
      this.singleControllers.delete(key)
      this.removeQueuedByKey(key, (t) => !t.isBatch)
    }

    if (this.activeBatch) {
      const batch = this.activeBatch
      batch.clearedProviders.add(cleanProvider)
      for (const key of batch.previousSettled.keys()) {
        if (key.startsWith(prefix)) {
          batch.previousSettled.set(key, null)
        }
      }
      // Remove queued batch tasks belonging to this provider and reduce total accordingly.
      let removedPending = 0
      this.waitQueue = this.waitQueue.filter((task) => {
        if (task.isBatch && task.runId === batch.info.runId && task.key.startsWith(prefix)) {
          batch.pendingKeys.delete(task.key)
          removedPending += 1
          return false
        }
        return true
      })
      if (removedPending > 0) {
        batch.info.total = Math.max(batch.info.completed, batch.info.total - removedPending)
      }
      const anyLeft = batch.pendingKeys.size > 0 || batch.inFlightKeys.size > 0
      if (!anyLeft) {
        this.cancelBatch(batch)
      } else if (removedPending > 0 && !this.disposed) {
        this.emitRun({ ...batch.info })
      }
    }

    for (const key of [...this.results.keys()]) {
      if (key.startsWith(prefix)) {
        this.results.delete(key)
      }
    }
    if (!this.disposed) {
      this.host.onEvent({ kind: 'cleared', providerId: cleanProvider })
    }
  }

  public dispose(): void {
    this.disposed = true
    this.cancelTest()
    this.waitQueue = []
    this.results.clear()
  }

  private settledOrNull(
    entry: AgentModelConnectivityResult | undefined
  ): AgentModelConnectivityResult | null {
    if (!entry) return null
    if (entry.status === 'ok' || entry.status === 'error') return entry
    return null
  }

  private removeQueuedByKey(key: string, predicate: (task: ScheduledTask) => boolean): void {
    this.waitQueue = this.waitQueue.filter((task) => !(task.key === key && predicate(task)))
  }

  private enqueueTask(task: ScheduledTask): void {
    this.waitQueue.push(task)
    this.pumpQueue()
  }

  private pumpQueue(): void {
    if (this.disposed) return
    while (this.globalInFlight < this.maxGlobalConcurrency) {
      const nextIdx = this.waitQueue.findIndex((task) => {
        if (task.signal.aborted) return true
        const perProvider = this.providerInFlight.get(task.target.providerId) ?? 0
        return perProvider < this.maxPerProviderConcurrency
      })
      if (nextIdx === -1) break

      const [task] = this.waitQueue.splice(nextIdx, 1)
      if (task.signal.aborted) {
        task.onFinish(null)
        continue
      }

      this.globalInFlight += 1
      const providerId = task.target.providerId
      this.providerInFlight.set(providerId, (this.providerInFlight.get(providerId) ?? 0) + 1)

      task.onStart()
      void this.executeProbe(task.target, task.runId, task.signal)
        .then((result) => {
          task.onFinish(result)
        })
        .catch((err) => {
          const classified = classifyConnectivityError(err)
          task.onFinish({
            providerId: task.target.providerId,
            modelId: task.target.modelId,
            status: 'error',
            errorCode: classified.errorCode,
            errorSummary: classified.errorSummary,
            errorDetail: classified.errorDetail,
            testedAt: Date.now(),
            runId: task.runId
          })
        })
        .finally(() => {
          this.globalInFlight = Math.max(0, this.globalInFlight - 1)
          const prevCount = this.providerInFlight.get(providerId) ?? 1
          if (prevCount <= 1) this.providerInFlight.delete(providerId)
          else this.providerInFlight.set(providerId, prevCount - 1)
          this.pumpQueue()
        })
    }
  }

  private async executeProbe(
    target: AgentModelConnectivityTarget,
    runId: string,
    parentSignal: AbortSignal
  ): Promise<AgentModelConnectivityResult | null> {
    if (parentSignal.aborted) return null

    const model = this.host.findModel(target.providerId, target.modelId)
    if (!model) {
      return {
        providerId: target.providerId,
        modelId: target.modelId,
        status: 'error',
        errorCode: 'model_not_found',
        errorSummary: '模型不存在',
        errorDetail: `模型 ${target.providerId}/${target.modelId} 不在当前目录中`,
        testedAt: Date.now(),
        runId
      }
    }

    if (!this.host.hasConfiguredAuth(model)) {
      const resolved = await this.host.getApiKeyAndHeaders(model)
      if (parentSignal.aborted) return null
      if (!resolved.ok) {
        return {
          providerId: target.providerId,
          modelId: target.modelId,
          status: 'error',
          errorCode: 'auth',
          errorSummary: '未配置凭据',
          errorDetail: sanitizeConnectivityError(resolved.error || '未配置 API Key 或登录凭据'),
          testedAt: Date.now(),
          runId
        }
      }
    }

    const thinkingLevel = this.host.resolveThinkingLevel(model)
    const isForcedReasoning = thinkingLevel !== 'off'
    const maxTokens = isForcedReasoning ? 64 : 16

    const probeController = new AbortController()
    const onParentAbort = (): void => {
      probeController.abort()
    }
    parentSignal.addEventListener('abort', onParentAbort, { once: true })

    let timedOut = false
    const timeoutHandle = setTimeout(() => {
      timedOut = true
      probeController.abort()
    }, this.probeTimeoutMs)
    timeoutHandle.unref?.()

    const startedAt = Date.now()
    let ttftMs: number | undefined
    let textChars = 0
    let thinkingChars = 0
    let earlyConfirmed = false
    let responseModel: string | undefined
    let finalMessage: AssistantMessage | undefined
    let streamErrorMessage: string | undefined
    let caughtError: unknown

    try {
      const stream = this.host.streamSimple(
        model,
        {
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: 'Reply with "ok".' }],
              timestamp: startedAt
            }
          ]
        },
        {
          reasoning: isForcedReasoning ? thinkingLevel : undefined,
          maxTokens,
          maxRetries: 0,
          cacheRetention: 'none',
          disableContinuation: true,
          sessionId: randomUUID(),
          timeoutMs: this.probeTimeoutMs,
          signal: probeController.signal
        }
      )

      // Prevent unhandled promise rejection if we abort early on forced-reasoning models.
      void stream.result().catch(() => undefined)

      for await (const event of stream) {
        if (event.type === 'start') {
          if (event.partial.responseModel) responseModel = event.partial.responseModel
        } else if (event.type === 'text_delta') {
          if (event.delta.length > 0) {
            if (ttftMs === undefined) ttftMs = Math.max(1, Date.now() - startedAt)
            textChars += event.delta.length
            if (isForcedReasoning && !earlyConfirmed) {
              earlyConfirmed = true
              probeController.abort()
              break
            }
          }
        } else if (event.type === 'thinking_delta') {
          if (event.delta.length > 0) {
            if (ttftMs === undefined) ttftMs = Math.max(1, Date.now() - startedAt)
            thinkingChars += event.delta.length
            if (
              isForcedReasoning &&
              thinkingChars >= REASONING_EARLY_CONFIRM_CHARS &&
              !earlyConfirmed
            ) {
              earlyConfirmed = true
              probeController.abort()
              break
            }
          }
        } else if (event.type === 'done') {
          finalMessage = event.message
          if (event.message.responseModel) responseModel = event.message.responseModel
        } else if (event.type === 'error') {
          finalMessage = event.error
          if (event.error.responseModel) responseModel = event.error.responseModel
          streamErrorMessage = event.error.errorMessage || `响应异常终止 (${event.reason})`
        }
      }
    } catch (err) {
      caughtError = err
    } finally {
      clearTimeout(timeoutHandle)
      parentSignal.removeEventListener('abort', onParentAbort)
    }

    const latencyMs = Math.max(1, Date.now() - startedAt)
    const testedAt = Date.now()

    if (earlyConfirmed) {
      return {
        providerId: target.providerId,
        modelId: target.modelId,
        status: 'ok',
        ttftMs,
        latencyMs,
        ...(responseModel ? { responseModel } : {}),
        testedAt,
        runId
      }
    }

    if (parentSignal.aborted) {
      return null
    }

    if (timedOut) {
      const sec = Math.round(this.probeTimeoutMs / 1000)
      return {
        providerId: target.providerId,
        modelId: target.modelId,
        status: 'error',
        latencyMs,
        errorCode: 'timeout',
        errorSummary: '连接超时',
        errorDetail: `请求超过 ${sec} 秒无响应，请检查网络连接或代理配置`,
        testedAt,
        runId
      }
    }

    const rawError =
      caughtError ??
      streamErrorMessage ??
      finalMessage?.errorMessage ??
      (finalMessage?.stopReason === 'error' ? '模型返回错误状态' : undefined)

    if (rawError !== undefined) {
      const classified = classifyConnectivityError(rawError, false)
      return {
        providerId: target.providerId,
        modelId: target.modelId,
        status: 'error',
        latencyMs,
        ...(responseModel ? { responseModel } : {}),
        errorCode: classified.errorCode,
        errorSummary: classified.errorSummary,
        errorDetail: classified.errorDetail,
        testedAt,
        runId
      }
    }

    const hasContent =
      textChars > 0 ||
      thinkingChars > 0 ||
      Boolean(
        finalMessage?.content.some(
          (block) =>
            (block.type === 'text' && block.text.trim().length > 0) ||
            (block.type === 'thinking' && block.thinking.trim().length > 0) ||
            block.type === 'toolCall'
        )
      )

    if (!hasContent) {
      return {
        providerId: target.providerId,
        modelId: target.modelId,
        status: 'error',
        latencyMs,
        ...(responseModel ? { responseModel } : {}),
        errorCode: 'empty_response',
        errorSummary: '空响应',
        errorDetail: '模型返回了成功状态，但未输出任何有效内容',
        testedAt,
        runId
      }
    }

    return {
      providerId: target.providerId,
      modelId: target.modelId,
      status: 'ok',
      ...(ttftMs !== undefined ? { ttftMs } : {}),
      latencyMs,
      ...(responseModel ? { responseModel } : {}),
      testedAt,
      runId
    }
  }

  private emitItem(key: string, result: AgentModelConnectivityResult | null): void {
    if (this.disposed) return
    this.host.onEvent({
      kind: 'item',
      key,
      result,
      activeRun: this.activeBatch ? { ...this.activeBatch.info } : null
    })
  }

  private emitRun(activeRun: AgentModelConnectivityRunInfo | null): void {
    if (this.disposed) return
    this.host.onEvent({
      kind: 'run',
      activeRun
    })
  }
}
