import type {
  AgentActiveModel,
  AgentAuthOperation,
  AgentAuthType,
  AgentCompactResult,
  AgentContextUsage,
  AgentCustomGatewaySpec,
  AgentEditorContext,
  AgentFavoriteModel,
  AgentForkOrigin,
  AgentGatewayApiType,
  AgentGatewayTestResult,
  AgentGlobalMemoryEntry,
  AgentGlobalMemoryFile,
  AgentModelFallback,
  AgentModelConnectivityErrorCode,
  AgentModelConnectivityEvent,
  AgentModelConnectivityResult,
  AgentModelConnectivityRunInfo,
  AgentModelConnectivityState,
  AgentModelConnectivityStatus,
  AgentModelConnectivityTarget,
  AgentProvider,
  AgentProviderModel,
  AgentProviderQuota,
  AgentQuotaWindow,
  AgentRuntimeSnapshot,
  AgentSessionStats,
  AgentSessionStatus,
  AgentThinkingLevel,
  AgentWorkspaceLeaseEvent
} from '../../../shared/types/agentRuntime'
import type { CompressionConfig } from '../../../shared/types/agentCompression'

export type {
  AgentActiveModel,
  AgentAuthOperation,
  AgentAuthType,
  AgentContextUsage,
  AgentCustomGatewaySpec,
  AgentEditorContext,
  AgentFavoriteModel,
  AgentForkOrigin,
  AgentGatewayApiType,
  AgentGatewayTestResult,
  AgentModelFallback,
  AgentModelConnectivityErrorCode,
  AgentModelConnectivityEvent,
  AgentModelConnectivityResult,
  AgentModelConnectivityRunInfo,
  AgentModelConnectivityState,
  AgentModelConnectivityStatus,
  AgentModelConnectivityTarget,
  AgentProvider,
  AgentProviderModel,
  AgentProviderQuota,
  AgentQuotaWindow,
  AgentRuntimeSnapshot,
  AgentSessionStats,
  AgentSessionStatus,
  AgentThinkingLevel,
  AgentWorkspaceLeaseEvent
}

export type AgentPermissionMode = 'auto' | 'bypass'

export const THINKING_LABELS: Record<AgentThinkingLevel, string> = {
  off: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大'
}

export interface PiContentPart {
  type: 'text' | 'reasoning' | 'tool-call' | 'image'
  text?: string
  reasoning?: string
  /** image part：dataUrl/base64 用于气泡内渲染，filePath 仅本地预览兜底。 */
  data?: string
  mimeType?: string
  filePath?: string
  toolCallId?: string
  toolName?: string
  args?: Record<string, unknown> | string
  /** 工具执行终态结果。仅在 tool_execution_end 或会话恢复时写入；
   * result === undefined 是"工具仍在执行"的判定信号，中间流式输出不得写入此字段。 */
  result?: unknown
  /** 工具执行中的流式中间快照（tool_execution_update），仅用于实时展示，
   * 不参与完成态判定；终态到达后清空。 */
  partialResult?: unknown
  isError?: boolean
  durationMs?: number
}

export interface AgentRetryState {
  attempt: number
  maxAttempts: number
  delayMs: number
  errorMessage?: string
  startedAt: number
}

export interface AgentMessage {
  id: string
  role: 'user' | 'assistant' | 'tool' | 'system'
  systemKind?: 'compaction'
  content: PiContentPart[]
  status: 'running' | 'complete' | 'aborted' | 'error'
  error?: string
  /** 产出该消息的供应商与模型标识（用于判断报错后是否已切换模型）。 */
  provider?: string
  model?: string
  createdAt?: number
  /** Unix ms；assistant 消息为 pi 的 timestamp（请求开始），其余为本地 Date.now()。 */
  timestamp?: number
  /** 本轮请求耗时（毫秒），来自 pi AssistantMessage.durationMs。 */
  durationMs?: number
  /** 用户 query → 整轮 agent run 结束的总耗时（毫秒），挂在该轮最后一条 assistant 消息上。 */
  turnDurationMs?: number
  /** 本地乐观发送占位标记：尚未收到内核 message_start(user) 回执前为 true，避免重复追加。 */
  _awaitingEcho?: boolean
}

export interface AgentQueuedMessageImage {
  dataUrl: string
  mimeType: string
}

export interface AgentQueuedMessage {
  text: string
  images?: AgentQueuedMessageImage[]
}

export interface AgentCancelQueuedResult {
  cancelled: boolean
  text?: string
  images?: Array<{ data: string; mimeType: string }>
}

export interface AgentSessionSummary {
  id: string
  title: string
  /** 用户自定义的会话名称（pi session_info）；存在时 title 与其一致 */
  name?: string
  createdAt: number
  updatedAt: number
  cwd?: string
  model?: string
  /** 用户手动置顶到历史列表顶部；与面板运行时会话 pin 无关。 */
  pinned?: boolean
  isRunning?: boolean
  /** 后台完成但尚未查看（蓝点标记）；窗口聚焦且会话正在展示时由渲染层回报清除。 */
  unread?: boolean
  pendingApprovalCount?: number
  parentSessionId?: string
  parentSessionTitle?: string
  firstBranchMessage?: string
}

export interface AgentApprovalRequest {
  requestId: string
  sessionId: string
  toolCallId: string
  toolName: string
  args: unknown
  reason: string
  createdAt?: number
  narration?: import('../../../shared/types/agentRuntime').AgentApprovalNarration
  /** 审批模型"不确定转人工"时撰写的影响解释（用户-facing，渲染层需标注来源）。 */
  modelExplanation?: string
  /** Worker 发起的审批：归因字段（方案 7.4）。主会话审批缺省，UI 无归因头。 */
  workerId?: string
  workerMeta?: import('../../../shared/types/subagent').WorkerMeta
}

export interface AgentApprovalSettledEvent {
  requestId?: string
  sessionId?: string
  workerId?: string
  reason: 'resolved' | 'timeout' | 'cancelled'
}

export interface AgentProviderInfo {
  providerId: string
  displayName: string
  configured: boolean
  authStatus?: { ok: boolean; error?: string }
  models: string[]
}

/** MCP 服务器编辑表单输入（第一期只开放 direct/deferred/hidden 三档）。 */
export interface McpServerInput {
  name: string
  type: 'stdio' | 'http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  exposure: 'direct' | 'deferred' | 'hidden'
  toolExposure?: Record<string, string>
  enabled?: boolean
  description?: string
}

/** MCP 服务器状态视图（主进程归并：配置 + 信任 + notify 失败明细 + 会话可用性）。 */
export interface McpServerView {
  name: string
  type: 'stdio' | 'http'
  config: Record<string, unknown>
  enabled: boolean
  exposure: string
  exposureAdjusted: boolean
  trusted: boolean
  lastError?: string
  configErrors: string[]
  /** 跨会话归并的工具可用性（"工具可用"语义而非实时连接，方案 3.5）。 */
  toolCount: number
  sessionCount: number
}

export interface AgentSkill {
  name: string
  description: string
  filePath: string
  baseDir: string
  disableModelInvocation: boolean
  source: 'bundled' | 'default' | 'extra' | 'project' | 'other'
  enabled: boolean
}

export interface AgentSkillDirCandidate {
  path: string
  exists: boolean
  isDefault: boolean
}

export interface AgentAllowlistEntry {
  id: string
  tool: string
  pattern: string
  createdAt: number
}

export interface AgentConfig {
  agentDir: string
  bundledSkillDir: string | null
  skillDirCandidates: AgentSkillDirCandidate[]
  extraSkillDirs: string[]
  allowlist: AgentAllowlistEntry[]
  activeModel: { providerId: string; modelId: string; baseUrl?: string }
}

export interface AgentIpcApi {
  agentPrompt: (
    sessionId: string,
    prompt: string,
    attachments?: string[],
    streamingBehavior?: 'steer' | 'followUp',
    images?: Array<{ data: string; mimeType: string }>,
    editorContext?: AgentEditorContext
  ) => Promise<{ success: boolean; data?: unknown; error?: string }>
  agentAbort: (sessionId: string) => Promise<{ success: boolean; error?: string }>
  agentContinue: (
    sessionId: string,
    editorContext?: AgentEditorContext
  ) => Promise<{ success: boolean; error?: string }>
  agentCancelQueued: (
    sessionId: string,
    kind: 'steer' | 'followUp',
    index: number
  ) => Promise<{ success: boolean; data?: AgentCancelQueuedResult; error?: string }>
  agentNewSession: (
    cwd?: string,
    options?: { ownerId?: string; pinned?: boolean }
  ) => Promise<{ success: boolean; data?: { sessionId: string; permissionMode?: string }; error?: string }>
  agentListSessions: () => Promise<{
    success: boolean
    data?: AgentSessionSummary[]
    error?: string
  }>
  agentResumeSession: (
    sessionId: string,
    options?: { ownerId?: string; pinned?: boolean }
  ) => Promise<{ success: boolean; data?: unknown; error?: string }>
  agentPinSession?: (
    sessionId: string,
    pinned?: boolean
  ) => Promise<{ success: boolean; error?: string }>
  agentDeleteSession: (
    sessionId: string
  ) => Promise<{ success: boolean; error?: string }>
  agentRenameSession: (
    sessionId: string,
    name: string
  ) => Promise<{ success: boolean; error?: string }>
  agentNameUntitledSessions: (excludeSessionId?: string) => Promise<{
    success: boolean
    data?: import('../../../shared/types/sessionNaming').SessionNamingBatchResult
    error?: string
  }>
  agentGenerateSessionTitle: (sessionId: string) => Promise<{
    success: boolean
    data?: { title: string }
    error?: string
  }>
  agentSetSessionPinned: (
    sessionId: string,
    pinned: boolean
  ) => Promise<{ success: boolean; error?: string }>
  agentRewind: (
    sessionId: string,
    entryId?: string,
    revertFiles?: boolean
  ) => Promise<{ success: boolean; data?: { editorText: string; images?: Array<{ data: string; mimeType: string }> }; error?: string }>
  agentForkSession: (
    sessionId: string,
    leafId?: string
  ) => Promise<{ success: boolean; data?: { sessionId: string; forkOrigin?: AgentForkOrigin }; error?: string }>
  agentListBranchUserEntries: (
    sessionId: string
  ) => Promise<{ success: boolean; data?: Array<{ entryId: string; text: string }>; error?: string }>
  agentResolveApproval: (
    requestId: string,
    decision: 'allow' | 'always' | 'deny',
    pattern?: string
  ) => Promise<{ success: boolean; error?: string }>
  agentGetPendingApprovals?: (
    sessionId?: string
  ) => Promise<{ success: boolean; data?: AgentApprovalRequest[]; error?: string }>
  agentSetPermissionMode: (
    sessionId: string,
    mode: AgentPermissionMode | 'full' | 'restricted' | 'readonly',
    ownerId?: string
  ) => Promise<{ success: boolean; error?: string }>
  agentGetPermissionMode: (
    sessionId?: string,
    ownerId?: string
  ) => Promise<{ success: boolean; data?: 'auto' | 'bypass' | 'readonly'; error?: string }>
  agentSetModel: (
    sessionId: string,
    model: string,
    provider?: string,
    ownerId?: string
  ) => Promise<{
    success: boolean
    data?: { appliedTiming: 'immediate' | 'next_message' }
    error?: string
  }>
  agentListProviders: () => Promise<{
    success: boolean
    data?: AgentProviderInfo[]
    error?: string
  }>
  agentSetCredential: (
    providerId: string,
    cred: { type: 'api_key'; key: string; env?: string; baseUrl?: string }
  ) => Promise<{ success: boolean; error?: string }>
  agentDeleteCredential: (providerId: string) => Promise<{ success: boolean; error?: string }>
  agentGetActiveModel: () => Promise<{
    success: boolean
    data?: { providerId: string; modelId: string; baseUrl?: string }
    error?: string
  }>
  agentListSkills: (cwd?: string) => Promise<{
    success: boolean
    data?: AgentSkill[]
    error?: string
  }>
  agentSetSkillEnabled: (name: string, enabled: boolean) => Promise<{ success: boolean; error?: string }>
  agentGetGlobalRules: () => Promise<{
    success: boolean
    data?: { path: string; content: string }
    error?: string
  }>
  agentSetGlobalRules: (content: string) => Promise<{ success: boolean; error?: string }>
  agentGetGlobalMemory: () => Promise<{
    success: boolean
    data?: AgentGlobalMemoryFile
    error?: string
  }>
  agentSetGlobalMemory: (input: {
    preamble: string
    entries: AgentGlobalMemoryEntry[]
  }) => Promise<{ success: boolean; data?: { lines: number }; error?: string }>
  agentGetConfig: () => Promise<{ success: boolean; data?: AgentConfig; error?: string }>
  agentSetSkillDirs: (dirs: string[]) => Promise<{ success: boolean; error?: string }>
  agentAllowlistAdd: (
    tool: string,
    pattern: string
  ) => Promise<{ success: boolean; data?: AgentAllowlistEntry; error?: string }>
  agentAllowlistRemove: (id: string) => Promise<{ success: boolean; error?: string }>
  // MCP 服务器配置（docs/agent/agent-mcp-integration-design.md）
  mcpListServers: () => Promise<{
    success: boolean
    data?: { servers: McpServerView[]; configErrors: string[]; bridgeError: string | null }
    error?: string
  }>
  mcpUpsertServer: (input: McpServerInput) => Promise<{ success: boolean; data?: { replaced: boolean }; error?: string }>
  mcpRemoveServer: (name: string) => Promise<{ success: boolean; error?: string }>
  mcpSetServerEnabled: (name: string, enabled: boolean) => Promise<{ success: boolean; error?: string }>
  mcpSetServerTrusted: (name: string, trusted: boolean) => Promise<{ success: boolean; error?: string }>
  mcpGetServerLog: (name?: string, maxLines?: number) => Promise<{ success: boolean; data?: string[]; error?: string }>
  agentGetRuntimeSnapshot: (sessionId?: string, ownerId?: string) => Promise<{
    success: boolean
    data?: AgentRuntimeSnapshot
    error?: string
  }>
  agentGetSessionStatus: (sessionId?: string, ownerId?: string) => Promise<{
    success: boolean
    data?: AgentSessionStatus | null
    error?: string
  }>
  agentSetThinkingLevel: (
    sessionId: string,
    level: AgentThinkingLevel,
    ownerId?: string
  ) => Promise<{ success: boolean; data?: AgentActiveModel; error?: string }>
  agentCompact: (
    sessionId: string,
    instructions?: string
  ) => Promise<{ success: boolean; data?: AgentCompactResult; error?: string }>
  agentSetAutoCompaction: (
    sessionId: string,
    enabled: boolean
  ) => Promise<{ success: boolean; data?: AgentSessionStatus | null; error?: string }>
  agentGetCompactionConfig: () => Promise<{ success: boolean; data?: CompressionConfig; error?: string }>
  agentSetCompactionConfig: (
    config: Partial<CompressionConfig>
  ) => Promise<{ success: boolean; data?: CompressionConfig; error?: string }>
  agentGetSessionNamingConfig: () => Promise<{
    success: boolean
    data?: import('../../../shared/types/sessionNaming').SessionNamingConfigView
    error?: string
  }>
  agentSetSessionNamingModel: (
    modelOverride: string | null,
    thinkingLevel?: AgentThinkingLevel | null
  ) => Promise<{
    success: boolean
    data?: import('../../../shared/types/sessionNaming').SessionNamingConfigView
    error?: string
  }>
  agentTestSessionNamingModel: () => Promise<{
    success: boolean
    data?: import('../../../shared/types/sessionNaming').SessionNamingTestResult
    error?: string
  }>
  agentGetModelApprovalConfig: () => Promise<{
    success: boolean
    data?: import('../../../shared/types/modelApproval').ModelApprovalConfigView
    error?: string
  }>
  agentSetModelApprovalConfig: (
    patch: { modelOverride?: string | null; thinkingLevel?: AgentThinkingLevel | null }
  ) => Promise<{
    success: boolean
    data?: import('../../../shared/types/modelApproval').ModelApprovalConfigView
    error?: string
  }>
  agentTestModelApproval: () => Promise<{
    success: boolean
    data?: import('../../../shared/types/modelApproval').ModelApprovalTestResult
    error?: string
  }>
  agentGetNotifyConfig: () => Promise<{
    success: boolean
    data?: { enabled: boolean }
    error?: string
  }>
  agentSetNotifyEnabled: (
    enabled: boolean
  ) => Promise<{
    success: boolean
    data?: { enabled: boolean }
    error?: string
  }>
  agentLoginProvider: (
    providerId: string,
    type: AgentAuthType
  ) => Promise<{ success: boolean; data?: AgentAuthOperation; error?: string }>
  agentRespondProviderAuth: (
    operationId: string,
    value: string
  ) => Promise<{ success: boolean; data?: AgentAuthOperation; error?: string }>
  agentCancelProviderAuth: (
    operationId: string
  ) => Promise<{ success: boolean; data?: AgentAuthOperation; error?: string }>
  agentListAuthOperations: () => Promise<{
    success: boolean
    data?: AgentAuthOperation[]
    error?: string
  }>
  agentLogoutProvider: (
    providerId: string
  ) => Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }>
  agentRefreshProviderModels: (
    providerId: string,
    options?: { mode?: 'force' | 'stale' }
  ) => Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }>
  agentListCustomGateways?: () => Promise<{
    success: boolean
    data?: Array<Omit<AgentCustomGatewaySpec, 'apiKey'>>
    error?: string
  }>
  agentAddCustomGateway?: (spec: AgentCustomGatewaySpec) => Promise<{
    success: boolean
    data?: AgentRuntimeSnapshot
    error?: string
  }>
  agentRemoveCustomGateway?: (
    providerId: string
  ) => Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }>
  agentTestGatewayConnection?: (
    spec: Omit<AgentCustomGatewaySpec, 'providerId' | 'name'> & { providerId?: string; name?: string }
  ) => Promise<{ success: boolean; data?: AgentGatewayTestResult; error?: string }>
  agentGetProviderQuotas?: (options?: {
    providerIds?: string[]
    force?: boolean
  }) => Promise<{ success: boolean; data?: Record<string, AgentProviderQuota>; error?: string }>
  agentRefreshProviderQuota?: (
    providerId: string
  ) => Promise<{ success: boolean; data?: AgentProviderQuota | null; error?: string }>
  onAgentProviderQuotaUpdated?: (cb: (payload: { quota: AgentProviderQuota }) => void) => () => void
  agentGetModelConnectivity?: () => Promise<{
    success: boolean
    data?: AgentModelConnectivityState
    error?: string
  }>
  agentTestModelConnectivity?: (targets: AgentModelConnectivityTarget[]) => Promise<{
    success: boolean
    data?: AgentModelConnectivityRunInfo
    error?: string
  }>
  agentCancelModelConnectivity?: (runId?: string) => Promise<{ success: boolean; error?: string }>
  agentClearModelConnectivity?: (providerId?: string) => Promise<{ success: boolean; error?: string }>
  onAgentModelConnectivityUpdated?: (cb: (payload: AgentModelConnectivityEvent) => void) => () => void
  agentSetProviderBaseUrl?: (
    providerId: string,
    baseUrl: string | null
  ) => Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }>
  agentSetProviderDisabled?: (
    providerId: string,
    disabled: boolean
  ) => Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }>
  agentSetModelFavorite?: (
    providerId: string,
    modelId: string,
    favored: boolean
  ) => Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }>
  agentRemoveRecentModels?: (
    items: AgentFavoriteModel[]
  ) => Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }>
  onAgentProviderAuthChanged?: (cb: (payload: { operation: AgentAuthOperation }) => void) => () => void
  onAgentRuntimeChanged?: (cb: (payload: { reason: string }) => void) => () => void
  onAgentSessionStatus?: (
    cb: (payload: { sessionId: string; status: AgentSessionStatus }) => void
  ) => () => void
  onAgentEvent?: (cb: (payload: { sessionId: string; event: unknown }) => void) => () => void
  agentListUnreadSessions?: () => Promise<{ success: boolean; data?: string[]; error?: string }>
  agentClearUnreadSession?: (sessionId: string) => Promise<{ success: boolean; error?: string }>
  onAgentUnreadChanged?: (cb: (payload: { ids: string[] }) => void) => () => void
  onAgentOpenSession?: (cb: (payload: { sessionId: string }) => void) => () => void
  onAgentApprovalRequest?: (cb: (payload: AgentApprovalRequest) => void) => () => void
  onAgentApprovalSettled?: (cb: (payload: AgentApprovalSettledEvent) => void) => () => void
  onAgentWorkspaceLease?: (cb: (payload: AgentWorkspaceLeaseEvent) => void) => () => void
}
