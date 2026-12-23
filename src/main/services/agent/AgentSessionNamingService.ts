import { randomUUID } from 'crypto'
import type { Api, Model } from '@earendil-works/pi-ai'
import type { AgentThinkingLevel } from '../../../shared/types/agentRuntime'
import {
  DEFAULT_SESSION_NAMING_CONFIG,
  normalizeSessionNamingConfig,
  parseModelRef,
  type SessionNamingBatchResult,
  type SessionNamingConfig,
  type SessionNamingConfigView,
  type SessionNamingTestResult
} from '../../../shared/types/sessionNaming'
import { isAgentThinkingLevel } from '../../../shared/types/agentRuntime'
import { safeError } from '../redact'
import {
  TITLE_SYSTEM_PROMPT as TITLE_SYSTEM_PROMPT_FOR_NAMING,
  buildTitlePrompt,
  extractTitleFromOutput
} from '../sessionTitleGenerator'

/** 命名调用超时：与压缩扩展的模型摘要超时一致。 */
const SESSION_TITLE_TIMEOUT_MS = 30_000
const SESSION_NAMING_STORE_KEY = 'agent_session_naming'

export interface NamingBranchEntry {
  id: string
  type: string
  message?: {
    role?: string
    content?: unknown
  }
}

export interface NamingSessionManagerLike {
  getSessionName(): string | undefined
  getBranch(): NamingBranchEntry[]
  appendSessionInfo(name: string): void
}

export interface NamingActiveSessionHandle {
  session: {
    sessionManager: NamingSessionManagerLike
    setSessionName(name: string): void
  }
  title?: string
  firstUserTurnText?: string
  titleGenerationAttempted?: boolean
  titleGenerationInFlight?: boolean
  rawUserInputByEntryId?: Map<string, string>
}

export interface NamingModelRegistryLike {
  find(providerId: string, modelId: string): unknown
  streamSimple(
    model: Model<Api>,
    context: {
      systemPrompt: string
      messages: Array<{ role: 'user'; content: Array<{ type: 'text'; text: string }>; timestamp: number }>
    },
    options: {
      reasoning: Exclude<AgentThinkingLevel, 'off'> | undefined
      maxTokens: number
      cacheRetention: 'none'
      sessionId: string
    }
  ): { result(): Promise<unknown> }
}

export interface AgentSessionNamingServiceDeps {
  store: { get: (key: string) => unknown; set: (key: string, value: unknown) => void }
  sessionsDir: string
  getPi: () => Promise<{
    SessionManager: {
      open(filePath: string, sessionsDir: string): NamingSessionManagerLike
    }
  }>
  getModelRegistry: () => NamingModelRegistryLike | null
  findConfiguredModel: (ref: string | null) => Model<Api> | undefined
  levelsForModel: (model: Model<Api> | undefined) => AgentThinkingLevel[]
  resolveThinkingLevelForModel: (
    model: Model<Api> | undefined,
    configured: AgentThinkingLevel | null,
    preferred: AgentThinkingLevel
  ) => AgentThinkingLevel
  withTimeout: <T>(promise: Promise<T>, ms: number, label?: string) => Promise<T>
  /** 必须返回可变活态引用（写入 titleGenerationAttempted/InFlight/title 及并发身份比对）。 */
  getActiveSession: (sessionId: string) => NamingActiveSessionHandle | undefined
  extractUserText: (content: unknown) => string
  findSessionFile: (sessionId: string) => Promise<string | undefined>
  listSessions: () => Promise<Array<{ id: string; title: string; name?: string }>>
}

/**
 * 会话 AI 自动命名协调器：配置持久化、单条/批量编排、超时、竞态守卫与失败记录。
 * 提示词构建与标题清洗仍复用 ../sessionTitleGenerator。
 */
export class AgentSessionNamingService {
  /** 最近一次命名失败（内存态）：设置页展示用，重启即清。 */
  private lastNamingFailure: { at: number; reason: string } | null = null

  constructor(private readonly deps: AgentSessionNamingServiceDeps) {}

  public getSessionNamingConfig(): SessionNamingConfigView {
    const stored = this.deps.store.get(SESSION_NAMING_STORE_KEY)
    const normalized = normalizeSessionNamingConfig(stored ?? DEFAULT_SESSION_NAMING_CONFIG)
    const model = this.deps.findConfiguredModel(normalized.modelOverride)
    const availableThinkingLevels = model ? this.deps.levelsForModel(model) : []
    return {
      ...normalized,
      modelAvailable: Boolean(model),
      availableThinkingLevels,
      effectiveThinkingLevel: this.deps.resolveThinkingLevelForModel(
        model,
        normalized.thinkingLevel,
        'off'
      ),
      lastFailure: this.lastNamingFailure
    }
  }

  /** 保存命名模型配置；modelOverride 为 null/空串表示恢复截断兜底。
   *  thinkingLevel 缺省时不改动（见 IPC 层的 undefined 语义）。 */
  public setSessionNamingModel(
    modelOverride: string | null,
    thinkingLevel?: AgentThinkingLevel | null
  ): SessionNamingConfig {
    const current = normalizeSessionNamingConfig(
      this.deps.store.get(SESSION_NAMING_STORE_KEY) ?? DEFAULT_SESSION_NAMING_CONFIG
    )
    const normalized =
      typeof modelOverride === 'string' && parseModelRef(modelOverride) ? modelOverride : null
    const nextThinkingLevel: AgentThinkingLevel | null =
      thinkingLevel === undefined
        ? current.thinkingLevel
        : thinkingLevel !== null && isAgentThinkingLevel(thinkingLevel)
          ? thinkingLevel
          : null
    const next: SessionNamingConfig = {
      modelOverride: normalized,
      thinkingLevel: nextThinkingLevel
    }
    this.deps.store.set(SESSION_NAMING_STORE_KEY, next)
    return next
  }

  /** 解析当前命名模型与思考强度；未配置或不可用时抛出面向用户的错误。 */
  private resolveSessionNamingModel(): { model: Model<Api>; reasoning: AgentThinkingLevel } {
    const namingConfig = this.getSessionNamingConfig()
    const ref = namingConfig.modelOverride
    if (!ref) throw new Error('请先设置会话命名模型')
    const registry = this.deps.getModelRegistry()
    if (!registry) throw new Error('模型目录尚未就绪')
    const parsed = parseModelRef(ref)
    if (!parsed) throw new Error('命名模型配置无效，请前往设置检查')
    const model = registry.find(parsed.providerId, parsed.modelId) as Model<Api> | undefined
    if (!model) throw new Error('命名模型当前不可用，请前往设置检查')
    return {
      model,
      reasoning: this.deps.resolveThinkingLevelForModel(model, namingConfig.thinkingLevel, 'off')
    }
  }

  /** 请求一次会话标题（失败重试一次）；解析失败时记录失败原因。 */
  private async requestSessionTitle(
    model: Model<Api>,
    sourceText: string,
    reasoning: AgentThinkingLevel
  ): Promise<{ title: string | null; error?: string }> {
    let generated: { text: string | null; error?: string } = { text: null }
    for (let attempt = 0; attempt < 2 && generated.text === null; attempt++) {
      generated = await this.callTitleModel(model, buildTitlePrompt(sourceText), reasoning)
    }
    const title = generated.text === null ? null : extractTitleFromOutput(generated.text)
    if (!title) {
      const reason = generated.error ?? '命名模型输出无法解析为有效标题'
      this.recordNamingFailure(reason)
      return { title: null, error: reason }
    }
    return { title }
  }

  /** 为指定会话生成 AI 标题（不写入会话），供重命名弹窗填入输入框。 */
  public async generateSessionTitle(sessionId: string): Promise<string> {
    const { model, reasoning } = this.resolveSessionNamingModel()
    const active = this.deps.getActiveSession(sessionId)
    let sourceText = ''
    if (active) {
      sourceText = this.resolveTitleSourceText(active, '')
    } else {
      const filePath = await this.deps.findSessionFile(sessionId)
      if (!filePath) throw new Error('会话不存在或已被删除')
      const { SessionManager } = await this.deps.getPi()
      const manager = SessionManager.open(filePath, this.deps.sessionsDir)
      const firstUserEntry = manager
        .getBranch()
        .find((entry) => entry.type === 'message' && entry.message?.role === 'user')
      if (firstUserEntry?.type === 'message' && firstUserEntry.message?.role === 'user') {
        sourceText = this.deps.extractUserText(firstUserEntry.message.content)
      }
    }
    if (!sourceText.trim()) throw new Error('该会话还没有可用的用户消息')

    const result = await this.requestSessionTitle(model, sourceText, reasoning)
    if (!result.title) throw new Error(result.error ?? '自动命名失败')
    return result.title
  }

  /** 为所有尚未设置会话名称的历史会话补齐标题；已有名称始终保留。 */
  public async nameUntitledSessions(excludeSessionId?: string): Promise<SessionNamingBatchResult> {
    const { model, reasoning } = this.resolveSessionNamingModel()

    const candidates = (await this.deps.listSessions()).filter((session) => {
      if (session.id === excludeSessionId || session.name?.trim()) return false
      if (!session.title.trim() || session.title.trim() === '新会话') return false
      const active = this.deps.getActiveSession(session.id)
      return !active?.titleGenerationInFlight
    })
    const result: SessionNamingBatchResult = {
      total: candidates.length,
      renamed: 0,
      skipped: 0,
      failed: 0
    }

    for (const candidate of candidates) {
      const activeAtStart = this.deps.getActiveSession(candidate.id)
      if (activeAtStart?.titleGenerationInFlight) {
        result.skipped++
        continue
      }
      let manager: NamingSessionManagerLike | undefined
      let sourceText = ''
      try {
        manager = activeAtStart?.session.sessionManager
        if (!manager) {
          const filePath = await this.deps.findSessionFile(candidate.id)
          if (!filePath) {
            result.skipped++
            continue
          }
          const { SessionManager } = await this.deps.getPi()
          manager = SessionManager.open(filePath, this.deps.sessionsDir)
        }
        if (manager.getSessionName()?.trim()) {
          result.skipped++
          continue
        }
        if (activeAtStart) {
          sourceText = this.resolveTitleSourceText(activeAtStart, '')
        } else {
          const firstUserEntry = manager
            .getBranch()
            .find((entry) => entry.type === 'message' && entry.message?.role === 'user')
          if (firstUserEntry?.type === 'message' && firstUserEntry.message?.role === 'user') {
            sourceText = this.deps.extractUserText(firstUserEntry.message.content)
          }
        }
      } catch {
        result.failed++
        continue
      }

      if (!sourceText.trim()) {
        result.skipped++
        continue
      }

      const { title } = await this.requestSessionTitle(model, sourceText, reasoning)
      if (!title) {
        result.failed++
        continue
      }

      try {
        const currentActive = this.deps.getActiveSession(candidate.id)
        if (currentActive) {
          const currentName = currentActive.session.sessionManager.getSessionName()
          if (currentName?.trim()) {
            result.skipped++
            continue
          }
          currentActive.session.setSessionName(title)
          currentActive.title = title
        } else {
          const filePath = await this.deps.findSessionFile(candidate.id)
          if (!filePath) {
            result.skipped++
            continue
          }
          const { SessionManager } = await this.deps.getPi()
          const currentManager = SessionManager.open(filePath, this.deps.sessionsDir)
          if (currentManager.getSessionName()?.trim()) {
            result.skipped++
            continue
          }
          currentManager.appendSessionInfo(title)
        }
        result.renamed++
        this.lastNamingFailure = null
      } catch {
        result.failed++
      }
    }

    return result
  }

  public maybeGenerateSessionTitle(
    sessionId: string,
    active: NamingActiveSessionHandle,
    firstUserText: string
  ): void {
    if (active.titleGenerationAttempted || active.titleGenerationInFlight) return
    if (!this.getSessionNamingConfig().modelOverride) return
    try {
      const existing = active.session.sessionManager.getSessionName()
      if (existing && existing.trim()) return
    } catch {
      // intentionally ignored
    }
    active.titleGenerationAttempted = true
    active.titleGenerationInFlight = true
    const sourceText = this.resolveTitleSourceText(active, firstUserText)
    void this.generateAndApplySessionTitle(sessionId, active, sourceText).catch((err) => {
      console.warn(
        '[AgentSessionService] session title generation failed unexpectedly:',
        safeError(err)
      )
    })
  }

  /** 命名输入源：优先用本会话窗口内捕获的首条原始输入；
   *  恢复的旧会话未持久化该字段时，回退到分支里的第一条用户消息。 */
  private resolveTitleSourceText(active: NamingActiveSessionHandle, liveText: string): string {
    if (active.firstUserTurnText) return active.firstUserTurnText
    try {
      const branch = active.session.sessionManager.getBranch()
      for (const entry of branch) {
        if (entry.type === 'message' && entry.message?.role === 'user') {
          const text =
            active.rawUserInputByEntryId?.get(entry.id) ??
            this.deps.extractUserText(entry.message.content)
          if (text) return text
        }
      }
    } catch {
      // intentionally ignored
    }
    return liveText
  }

  private async generateAndApplySessionTitle(
    sessionId: string,
    active: NamingActiveSessionHandle,
    firstUserText: string
  ): Promise<void> {
    try {
      const namingConfig = this.getSessionNamingConfig()
      const ref = namingConfig.modelOverride
      const registry = this.deps.getModelRegistry()
      if (!ref || !registry) return
      const parsed = parseModelRef(ref)
      if (!parsed) return
      const model = registry.find(parsed.providerId, parsed.modelId) as Model<Api> | undefined
      if (!model) {
        this.recordNamingFailure(`配置的模型 ${ref} 在目录中不存在或不可用`)
        console.warn(
          `[AgentSessionService] title model ${ref} not found in registry; keeping truncated title`
        )
        return
      }

      const prompt = buildTitlePrompt(firstUserText)
      let result: { text: string | null; error?: string } = { text: null }
      const reasoning = this.deps.resolveThinkingLevelForModel(
        model,
        namingConfig.thinkingLevel,
        'off'
      )
      for (let attempt = 0; attempt < 2 && result.text === null; attempt++) {
        result = await this.callTitleModel(model, prompt, reasoning)
      }
      if (result.text === null) {
        this.recordNamingFailure(result.error ?? '命名模型调用失败')
        return
      }

      const title = extractTitleFromOutput(result.text)
      if (!title) {
        this.recordNamingFailure('命名模型输出无法解析为有效标题')
        return
      }

      // 竞态守卫：生成期间会话可能被淘汰、rewind 或已被用户手动重命名。
      if (this.deps.getActiveSession(sessionId) !== active) return
      try {
        const existing = active.session.sessionManager.getSessionName()
        if (existing && existing.trim()) return
      } catch {
        return
      }

      active.session.setSessionName(title)
      active.title = title
      this.lastNamingFailure = null
    } finally {
      active.titleGenerationInFlight = false
    }
  }

  private recordNamingFailure(reason: string): void {
    this.lastNamingFailure = { at: Date.now(), reason: reason.slice(0, 200) }
    console.warn(`[AgentSessionService] session title generation failed: ${reason}`)
  }

  /**
   * 手动测试命名模型连通性与产出质量（设置页自检）。
   * 与后台命名共用同一条调用链，样本输入固定、无重试，让用户立刻看到成败与耗时。
   */
  public async testSessionNamingModel(): Promise<SessionNamingTestResult> {
    const namingConfig = this.getSessionNamingConfig()
    const ref = namingConfig.modelOverride
    if (!ref) return { ok: false, error: '未配置命名模型' }
    const registry = this.deps.getModelRegistry()
    if (!registry) return { ok: false, error: '模型目录尚未就绪' }
    const parsed = parseModelRef(ref)
    if (!parsed) return { ok: false, error: '模型引用格式无效' }
    const model = registry.find(parsed.providerId, parsed.modelId) as Model<Api> | undefined
    if (!model) return { ok: false, error: `模型 ${ref} 在目录中不存在或不可用` }

    const started = Date.now()
    const reasoning = this.deps.resolveThinkingLevelForModel(
      model,
      namingConfig.thinkingLevel,
      'off'
    )
    const result = await this.callTitleModel(
      model,
      buildTitlePrompt('帮我写一段 Python 脚本，把 CSV 文件按日期字段排序后导出为 Excel'),
      reasoning
    )
    const elapsedMs = Date.now() - started
    if (result.text === null) return { ok: false, error: result.error ?? '调用失败', elapsedMs }
    const title = extractTitleFromOutput(result.text)
    if (!title) return { ok: false, error: '输出无法解析为有效标题', elapsedMs }
    return { ok: true, title, elapsedMs }
  }

  /** 单次命名调用；返回原始文本或结构化错误原因。 */
  private async callTitleModel(
    model: Model<Api>,
    prompt: string,
    reasoning: AgentThinkingLevel
  ): Promise<{ text: string | null; error?: string }> {
    const registry = this.deps.getModelRegistry()
    if (!registry) return { text: null, error: '模型目录尚未就绪' }
    try {
      const response = await this.deps.withTimeout(
        // 同审批调用：streamSimple 才能显式控制思考强度；complete 会落到
        // 各供应商隐式默认值。命名任务默认 off —— 生成短标题不需要推理，
        // 推理型模型开思考只会显著变慢。
        registry
          .streamSimple(
            model,
            {
              systemPrompt: TITLE_SYSTEM_PROMPT_FOR_NAMING,
              messages: [
                { role: 'user', content: [{ type: 'text', text: prompt }], timestamp: Date.now() }
              ]
            },
            {
              reasoning: reasoning === 'off' ? undefined : reasoning,
              maxTokens: 1024,
              cacheRetention: 'none',
              sessionId: randomUUID()
            }
          )
          .result() as Promise<{
          content: Array<{ type: string; text?: string }>
          stopReason?: string
          errorMessage?: string
        }>,
        SESSION_TITLE_TIMEOUT_MS,
        'session title generation timed out'
      )
      if (!response || typeof response !== 'object') return { text: null, error: '模型返回了空响应' }
      if (response.errorMessage) return { text: null, error: `模型错误: ${response.errorMessage}` }
      if (response.stopReason === 'length') return { text: null, error: '输出超出长度限制被截断' }
      if (response.stopReason && response.stopReason !== 'stop' && response.stopReason !== 'toolUse') {
        return { text: null, error: `响应异常终止 (${response.stopReason})` }
      }
      const text = response.content
        .filter((c) => c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text)
        .join('\n')
        .trim()
      return { text: text || null, error: text ? undefined : '模型没有产出正文（可能全部被推理消耗）' }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { text: null, error: message.slice(0, 200) }
    }
  }
}
