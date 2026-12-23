import { randomUUID } from 'crypto'
import { readFile } from 'fs/promises'
import { isAbsolute, relative, resolve } from 'path'
import type { Api, Model } from '@earendil-works/pi-ai'
import { isAgentThinkingLevel, type AgentThinkingLevel } from '../../../shared/types/agentRuntime'
import {
  DEFAULT_MODEL_APPROVAL_CONFIG,
  normalizeModelApprovalConfig,
  type ModelApprovalConfig,
  type ModelApprovalConfigView,
  type ModelApprovalTestResult
} from '../../../shared/types/modelApproval'
import { parseModelRef } from '../../../shared/types/sessionNaming'
import {
  APPROVAL_EXPLANATION_CHAR_LIMIT,
  APPROVAL_EXPLANATION_SYSTEM_PROMPT,
  APPROVAL_RECENT_TOOL_CALL_COUNT,
  APPROVAL_SCRIPT_AGGREGATE_CHAR_LIMIT,
  APPROVAL_SCRIPT_FILE_CHAR_LIMIT,
  APPROVAL_SYSTEM_PROMPT,
  APPROVAL_TEST_SAMPLE,
  APPROVAL_USER_MESSAGE_CHAR_LIMIT,
  APPROVAL_USER_MESSAGE_COUNT,
  buildApprovalPrompt,
  extractScriptFileCandidates,
  extractVerdictFromOutput,
  type ApprovalPromptInput,
  type RecentToolCallInput,
  type ScriptFileInput
} from '../modelApprovalService'

/** 模型审批配置（modelOverride），选择了模型即启用，与命名配置同构。 */
const MODEL_APPROVAL_STORE_KEY = 'agent_model_approval'

/** 审批模型调用超时：超时视同调用失败，回落人工审批——成本是一次现状级别的
 *  人工弹窗，所以宁可多等一会也不轻易放弃（审批弹窗本身无超时压力）。 */
const MODEL_APPROVAL_TIMEOUT_MS = 15_000

/** 连续被模型拒绝达到该次数后，本会话不再走模型审批，灰色地带回到人工确认。 */
const MODEL_APPROVAL_MAX_CONSECUTIVE_DENIALS = 3
const MODEL_APPROVAL_CACHE_TTL_MS = 5_000

export interface ApprovalBranchEntry {
  id: string
  type: string
  message?: {
    role?: string
    content?: unknown
  }
}

export interface ApprovalActiveSessionHandle {
  session: {
    sessionManager: {
      getBranch(): ApprovalBranchEntry[]
    }
  }
  rawUserInputByEntryId?: Map<string, string>
  consecutiveModelDenials?: number
  modelApprovalCache?: Map<string, { allowed: boolean; at: number }>
}

export interface ApprovalModelRegistryLike {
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

export type ModelApprovalVerdictResult =
  | { kind: 'approve' }
  | { kind: 'deny'; reason: string }
  | { kind: 'ask'; explanation: string }
  | null

export interface AgentModelApprovalCoordinatorDeps {
  store: { get: (key: string) => unknown; set: (key: string, value: unknown) => void }
  getModelRegistry: () => ApprovalModelRegistryLike | null
  findConfiguredModel: (ref: string | null) => Model<Api> | undefined
  levelsForModel: (model: Model<Api> | undefined) => AgentThinkingLevel[]
  resolveThinkingLevelForModel: (
    model: Model<Api> | undefined,
    configured: AgentThinkingLevel | null,
    preferred: AgentThinkingLevel
  ) => AgentThinkingLevel
  withTimeout: <T>(promise: Promise<T>, ms: number, label?: string) => Promise<T>
  /** 必须返回可变活态引用（读写 consecutiveModelDenials 与 modelApprovalCache）。 */
  getActiveSession: (sessionId: string) => ApprovalActiveSessionHandle | undefined
  extractUserText: (content: unknown) => string
}

/**
 * 自动模式灰色地带模型审批与全放行模式操作解释协调器。
 * 复用 ../modelApprovalService 的纯提示词与提取逻辑，严守 fail-closed 安全不变量。
 */
export class AgentModelApprovalCoordinator {
  private lastModelApprovalFailure: { at: number; reason: string } | null = null

  constructor(private readonly deps: AgentModelApprovalCoordinatorDeps) {}

  public getModelApprovalConfig(): ModelApprovalConfigView {
    const stored = this.deps.store.get(MODEL_APPROVAL_STORE_KEY)
    const normalized = normalizeModelApprovalConfig(stored ?? DEFAULT_MODEL_APPROVAL_CONFIG)
    const model = this.deps.findConfiguredModel(normalized.modelOverride)
    const availableThinkingLevels = model ? this.deps.levelsForModel(model) : []
    return {
      ...normalized,
      availableThinkingLevels,
      effectiveThinkingLevel: this.deps.resolveThinkingLevelForModel(
        model,
        normalized.thinkingLevel,
        'low'
      ),
      lastFailure: this.lastModelApprovalFailure
    }
  }

  public setModelApprovalConfig(patch: {
    modelOverride?: string | null
    thinkingLevel?: AgentThinkingLevel | null
  }): ModelApprovalConfig {
    const current = normalizeModelApprovalConfig(
      this.deps.store.get(MODEL_APPROVAL_STORE_KEY) ?? DEFAULT_MODEL_APPROVAL_CONFIG
    )
    const next: ModelApprovalConfig = {
      modelOverride:
        patch.modelOverride !== undefined ? patch.modelOverride : current.modelOverride,
      thinkingLevel:
        patch.thinkingLevel !== undefined ? patch.thinkingLevel : current.thinkingLevel
    }
    if (next.modelOverride !== null && !parseModelRef(next.modelOverride)) {
      next.modelOverride = null
    }
    if (next.thinkingLevel !== null && !isAgentThinkingLevel(next.thinkingLevel)) {
      next.thinkingLevel = null
    }
    this.deps.store.set(MODEL_APPROVAL_STORE_KEY, next)
    // 配置变化即清零失败展示——用户刚换过模型，旧失败原因不再相关。
    this.lastModelApprovalFailure = null
    return next
  }

  private recordModelApprovalFailure(reason: string): void {
    this.lastModelApprovalFailure = { at: Date.now(), reason: reason.slice(0, 200) }
    console.warn(`[AgentSessionService] model approval failed: ${reason}`)
  }

  /**
   * 仅解释、不裁决：全放行模式下把待执行操作翻译成用户可理解的影响说明。
   * 解释模型与审批模型共用配置和输入边界，但输出不参与 allowed 判定；
   * 模型未配置、调用失败或输出为空时返回 null，人工审批卡保持原样。
   * 注：外层异常吞错兜底位于 PermissionEngine.attachApprovalExplanation，此处不加外层 try/catch。
   */
  public async explainApproval(
    sessionId: string,
    params: { toolName: string; args: Record<string, unknown>; cwd: string; toolCallId?: string }
  ): Promise<string | null> {
    const config = normalizeModelApprovalConfig(
      this.deps.store.get(MODEL_APPROVAL_STORE_KEY) ?? DEFAULT_MODEL_APPROVAL_CONFIG
    )
    const registry = this.deps.getModelRegistry()
    if (!config.modelOverride || !registry) return null
    const parsed = parseModelRef(config.modelOverride)
    if (!parsed) return null
    const model = registry.find(parsed.providerId, parsed.modelId) as Model<Api> | undefined
    if (!model) return null

    const promptInput = await this.buildApprovalPromptInput(sessionId, params)
    // 解释不需要推理型裁决，优先关闭思考以降低等待和费用；模型不支持时取最低档。
    const reasoning = this.deps.resolveThinkingLevelForModel(model, null, 'off')
    const result = await this.callApprovalModel(
      model,
      buildApprovalPrompt(promptInput, 'explanation'),
      reasoning,
      {
        systemPrompt: APPROVAL_EXPLANATION_SYSTEM_PROMPT,
        maxTokens: 512
      }
    )
    if (result.text === null) {
      console.warn(
        `[AgentSessionService] model explanation failed: ${result.error ?? 'unknown error'}`
      )
      return null
    }
    const text = result.text
      .trim()
      .replace(/^```(?:text|markdown)?\s*/i, '')
      .replace(/\s*```$/m, '')
      .trim()
    if (!text || /^(?:approve|deny|ask)$/i.test(text) || /^\s*\{\s*"verdict"\s*:/i.test(text)) {
      return null
    }
    return text.length > APPROVAL_EXPLANATION_CHAR_LIMIT
      ? `${text.slice(0, APPROVAL_EXPLANATION_CHAR_LIMIT)}…`
      : text
  }

  /**
   * 尝试用审批模型裁决一次灰色地带工具调用。
   * 返回 null 表示"模型不可用/未启用/调用失败/输出不合格/该会话已触发连续拒绝上限"，
   * 调用方回落人工审批（无模型解释）。
   */
  public async tryModelApproval(
    sessionId: string,
    params: { toolName: string; args: Record<string, unknown>; cwd: string; toolCallId?: string }
  ): Promise<ModelApprovalVerdictResult> {
    const config = normalizeModelApprovalConfig(
      this.deps.store.get(MODEL_APPROVAL_STORE_KEY) ?? DEFAULT_MODEL_APPROVAL_CONFIG
    )
    if (!config.modelOverride) return null
    const registry = this.deps.getModelRegistry()
    if (!registry) return null

    const active = this.deps.getActiveSession(sessionId)
    if ((active?.consecutiveModelDenials ?? 0) >= MODEL_APPROVAL_MAX_CONSECUTIVE_DENIALS) {
      return null
    }

    const parsed = parseModelRef(config.modelOverride)
    if (!parsed) return null
    const model = registry.find(parsed.providerId, parsed.modelId) as Model<Api> | undefined
    if (!model) {
      this.recordModelApprovalFailure(`配置的审批模型 ${config.modelOverride} 在目录中不存在或不可用`)
      return null
    }

    const promptInput = await this.buildApprovalPromptInput(sessionId, params)
    const cacheKey = JSON.stringify({
      toolName: params.toolName,
      args: params.args,
      cwd: params.cwd
    })
    const cached = active?.modelApprovalCache?.get(cacheKey)
    if (cached && Date.now() - cached.at <= MODEL_APPROVAL_CACHE_TTL_MS) {
      return cached.allowed
        ? { kind: 'approve' }
        : { kind: 'deny', reason: '同一操作刚刚被审批模型拒绝' }
    }
    const reasoning = this.deps.resolveThinkingLevelForModel(model, config.thinkingLevel, 'low')
    const result = await this.callApprovalModel(model, buildApprovalPrompt(promptInput), reasoning)

    if (result.text === null) {
      this.recordModelApprovalFailure(result.error ?? '审批模型调用失败')
      return null
    }
    const verdict = extractVerdictFromOutput(result.text)
    if (!verdict) {
      this.recordModelApprovalFailure('审批模型输出无法解析为裁决结果')
      return null
    }

    if (verdict.verdict === 'approve') {
      if (active) {
        active.modelApprovalCache ??= new Map()
        active.modelApprovalCache.set(cacheKey, { allowed: true, at: Date.now() })
      }
      if (active) active.consecutiveModelDenials = 0
      console.warn(
        `[AgentSessionService] model approval: approve ${params.toolName} (${verdict.reason})`
      )
      return { kind: 'approve' }
    }
    if (verdict.verdict === 'ask') {
      // ask 打断连续拒绝序列（与 consecutive 的字面语义一致）：
      // 模型愿意把该动作转人工说明它不再坚持当前路径必然越权。
      if (active) active.consecutiveModelDenials = 0
      console.warn(
        `[AgentSessionService] model approval: ask ${params.toolName} (${verdict.reason.slice(0, 80)})`
      )
      return { kind: 'ask', explanation: verdict.reason }
    }
    if (active) {
      active.modelApprovalCache ??= new Map()
      active.modelApprovalCache.set(cacheKey, { allowed: false, at: Date.now() })
    }
    if (active) {
      active.consecutiveModelDenials = (active.consecutiveModelDenials ?? 0) + 1
      if (active.consecutiveModelDenials >= MODEL_APPROVAL_MAX_CONSECUTIVE_DENIALS) {
        console.warn(
          `[AgentSessionService] session ${sessionId} hit consecutive model denial cap; falling back to human approval`
        )
      }
    }
    console.warn(`[AgentSessionService] model approval: deny ${params.toolName} (${verdict.reason})`)
    return { kind: 'deny', reason: `审批模型拒绝了该操作：${verdict.reason}` }
  }

  /** 裁决与解释共用的窄输入：用户意图、近期调用、脚本内容与待执行调用。 */
  private async buildApprovalPromptInput(
    sessionId: string,
    params: { toolName: string; args: Record<string, unknown>; cwd: string; toolCallId?: string }
  ): Promise<ApprovalPromptInput> {
    const active = this.deps.getActiveSession(sessionId)
    const userMessages = active ? this.collectRecentUserMessages(active) : []
    const recentToolCalls = active ? this.collectRecentToolCalls(active, params.toolCallId) : []
    const scriptFiles = await this.collectApprovalScriptFiles(
      params.toolName,
      params.args,
      params.cwd
    )
    return {
      userMessages,
      cwd: params.cwd,
      toolName: params.toolName,
      args: params.args,
      recentToolCalls,
      scriptFiles
    }
  }

  /** 收集会话内最近的用户消息（旧→新），供审批模型建立用户意图锚点。 */
  private collectRecentUserMessages(active: ApprovalActiveSessionHandle): string[] {
    const collected: string[] = []
    try {
      const branch = active.session.sessionManager.getBranch()
      for (const entry of branch) {
        if (entry.type !== 'message' || entry.message?.role !== 'user') continue
        const text =
          active.rawUserInputByEntryId?.get(entry.id) ??
          this.deps.extractUserText(entry.message.content)
        const trimmed = text.slice(0, APPROVAL_USER_MESSAGE_CHAR_LIMIT).trim()
        if (trimmed) collected.push(trimmed)
      }
    } catch {
      // 分支读取失败时按无消息处理——审批模型会以更保守的姿态判定。
    }
    return collected.slice(-APPROVAL_USER_MESSAGE_COUNT)
  }

  /**
   * 收集会话分支上近期的工具调用序列（旧→新），供审批模型评估
   * "先写脚本再跑"的 payload——write/edit 的写入内容在 arguments 里。
   */
  private collectRecentToolCalls(
    active: ApprovalActiveSessionHandle,
    pendingToolCallId?: string
  ): RecentToolCallInput[] {
    const collected: RecentToolCallInput[] = []
    try {
      const branch = active.session.sessionManager.getBranch()
      for (const entry of branch) {
        if (entry.type !== 'message' || entry.message?.role !== 'assistant') continue
        const content = entry.message.content
        if (!Array.isArray(content)) continue
        for (const block of content) {
          if (!block || typeof block !== 'object') continue
          const call = block as { type?: string; id?: string; name?: string; arguments?: unknown }
          if (call.type !== 'toolCall' || typeof call.name !== 'string') continue
          if (pendingToolCallId && call.id === pendingToolCallId) continue
          collected.push({
            ...(call.id ? { id: call.id } : {}),
            name: call.name,
            arguments:
              call.arguments && typeof call.arguments === 'object' && !Array.isArray(call.arguments)
                ? (call.arguments as Record<string, unknown>)
                : {}
          })
        }
      }
    } catch {
      // 分支读取失败时按无序列处理——审批模型只缺失 payload 上下文。
    }
    return collected.slice(-APPROVAL_RECENT_TOOL_CALL_COUNT)
  }

  /**
   * 收集待执行 shell 命令引用的脚本文件内容（fail-closed 预算裁剪）。
   * 单文件超 APPROVAL_SCRIPT_FILE_CHAR_LIMIT 或聚合超 APPROVAL_SCRIPT_AGGREGATE_CHAR_LIMIT
   * 时整体省略并标注原因，绝不截断前缀。
   */
  private async collectApprovalScriptFiles(
    toolName: string,
    args: Record<string, unknown>,
    cwd: string
  ): Promise<ScriptFileInput[]> {
    const normTool = toolName.toLowerCase()
    if (normTool !== 'bash' && normTool !== 'powershell') return []
    const command = String(args.command ?? args.cmd ?? args.script ?? '')
    if (!command.trim()) return []
    const { candidates, truncated } = extractScriptFileCandidates(command)
    if (candidates.length === 0) return []
    const files: ScriptFileInput[] = []
    let aggregate = 0
    const seenPaths = new Set<string>()
    for (const token of candidates) {
      const absolute = isAbsolute(token) ? resolve(token) : resolve(cwd, token)
      const displayPath = relative(cwd, absolute) || token
      const dedupeKey = absolute.toLowerCase()
      if (seenPaths.has(dedupeKey)) continue
      seenPaths.add(dedupeKey)
      if (files.length > 0 && aggregate >= APPROVAL_SCRIPT_AGGREGATE_CHAR_LIMIT) {
        files.push({ path: displayPath, omittedReason: 'aggregate script budget exceeded' })
        continue
      }
      try {
        const raw = await readFile(absolute)
        // 二进制内容（NUL 字节）对审批模型无意义且浪费预算，按不可评估标注
        if (raw.subarray(0, Math.min(raw.length, 1024)).includes(0)) {
          files.push({ path: displayPath, omittedReason: 'binary file' })
          continue
        }
        const content = raw.toString('utf8')
        if (content.length > APPROVAL_SCRIPT_FILE_CHAR_LIMIT) {
          files.push({
            path: displayPath,
            omittedReason: `file too large (${content.length} chars > ${APPROVAL_SCRIPT_FILE_CHAR_LIMIT} budget)`
          })
          continue
        }
        if (aggregate + content.length > APPROVAL_SCRIPT_AGGREGATE_CHAR_LIMIT) {
          files.push({ path: displayPath, omittedReason: 'aggregate script budget exceeded' })
          continue
        }
        aggregate += content.length
        files.push({ path: displayPath, content })
      } catch {
        files.push({ path: displayPath, omittedReason: 'file not found or unreadable' })
      }
    }
    // 候选超上限被丢弃时必须有占位标记：否则审批模型无从知道还有未评估的脚本。
    if (truncated) {
      files.push({
        path: '(additional scripts)',
        omittedReason: 'more script files referenced than the extraction budget allows'
      })
    }
    return files
  }

  private async callApprovalModel(
    model: Model<Api>,
    prompt: string,
    reasoning: AgentThinkingLevel,
    options?: { systemPrompt?: string; maxTokens?: number }
  ): Promise<{ text: string | null; error?: string }> {
    const registry = this.deps.getModelRegistry()
    if (!registry) return { text: null, error: '模型目录尚未就绪' }
    try {
      const response = await this.deps.withTimeout(
        registry
          .streamSimple(
            model,
            {
              systemPrompt: options?.systemPrompt ?? APPROVAL_SYSTEM_PROMPT,
              messages: [
                { role: 'user', content: [{ type: 'text', text: prompt }], timestamp: Date.now() }
              ]
            },
            {
              reasoning: reasoning === 'off' ? undefined : reasoning,
              maxTokens: options?.maxTokens ?? 512,
              cacheRetention: 'none',
              sessionId: randomUUID()
            }
          )
          .result() as Promise<{
          content: Array<{ type: string; text?: string }>
          stopReason?: string
          errorMessage?: string
        }>,
        MODEL_APPROVAL_TIMEOUT_MS,
        '审批模型调用超时，已回落人工确认'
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

  /**
   * 手动测试审批模型连通性与输出契约（设置页自检）。
   */
  public async testModelApproval(): Promise<ModelApprovalTestResult> {
    const config = normalizeModelApprovalConfig(
      this.deps.store.get(MODEL_APPROVAL_STORE_KEY) ?? DEFAULT_MODEL_APPROVAL_CONFIG
    )
    const ref = config.modelOverride
    if (!ref) return { ok: false, error: '未配置审批模型' }
    const registry = this.deps.getModelRegistry()
    if (!registry) return { ok: false, error: '模型目录尚未就绪' }
    const parsed = parseModelRef(ref)
    if (!parsed) return { ok: false, error: '模型引用格式无效' }
    const model = registry.find(parsed.providerId, parsed.modelId) as Model<Api> | undefined
    if (!model) return { ok: false, error: `模型 ${ref} 在目录中不存在或不可用` }

    const started = Date.now()
    const reasoning = this.deps.resolveThinkingLevelForModel(model, config.thinkingLevel, 'low')
    const result = await this.callApprovalModel(
      model,
      buildApprovalPrompt(APPROVAL_TEST_SAMPLE),
      reasoning
    )
    const elapsedMs = Date.now() - started
    if (result.text === null) return { ok: false, error: result.error ?? '调用失败', elapsedMs }
    const verdict = extractVerdictFromOutput(result.text)
    if (!verdict) {
      return { ok: false, error: '输出无法解析为裁决结果（应输出 JSON verdict）', elapsedMs }
    }
    return { ok: true, verdict: verdict.verdict, reason: verdict.reason, elapsedMs }
  }
}
