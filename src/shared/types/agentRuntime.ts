export type AgentThinkingLevel =
  | 'off'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'

const AGENT_THINKING_LEVEL_VALUES = new Set<AgentThinkingLevel>([
  'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'
])

export function isAgentThinkingLevel(value: unknown): value is AgentThinkingLevel {
  return typeof value === 'string' && AGENT_THINKING_LEVEL_VALUES.has(value as AgentThinkingLevel)
}

export interface AgentGlobalMemoryEntry {
  key: string
  date: string
  content: string
}

export interface AgentGlobalMemoryFile {
  path: string
  preamble: string
  entries: AgentGlobalMemoryEntry[]
}

export type AgentAuthType = 'api_key' | 'oauth'

/** 审批人话叙事的类别键，与 permissionPolicy 的 ApprovalReasonCode 一一对应。 */
export type ApprovalNarrationCategory =
  | 'sensitive-read'
  | 'sensitive-write'
  | 'persistence-write'
  | 'privilege-escalation'
  | 'network-write-git-push'
  | 'network-write-git-pull'
  | 'network-write-git-clone'
  | 'network-write-publish'
  | 'write-outside-workspace'
  | 'write-invalid-path'
  | 'cd-outside-workspace'
  | 'cd-dynamic-target'
  | 'command-unparseable'
  | 'command-dynamic-redirect'
  | 'command-mutating'
  | 'command-unknown'
  | 'command-external-write'
  | 'command-dynamic-invocation'
  | 'command-env-assignment'
  | 'command-restricted-syntax'
  | 'command-high-risk-shape'
  | 'missing-command'
  | 'unknown-tool-readonly'
  | 'unknown-tool-opaque'
  | 'memory-rules-write'
  | 'shell-generic'
  | 'browser-write'
  | 'browser-write-sensitive'
  | 'browser-consequential'
  | 'browser-navigate'
  | 'mcp-write-untrusted'
  | 'mcp-destructive'

/** 白领可读的审批叙事（主进程规则生成，经 IPC 传到渲染层）。 */
export interface AgentApprovalNarration {
  category: ApprovalNarrationCategory
  headline: string
  consequence: string
  categoryLabel: string
  facts: string[]
  location?: string
  noAlwaysAllow: boolean
}

export type AgentAuthPromptType = 'text' | 'secret' | 'manual_code' | 'select'

export type AgentAuthOperationStatus = 'running' | 'waiting' | 'success' | 'error' | 'cancelled'

export interface AgentAuthPromptOption {
  id: string
  label: string
  description?: string
}

export interface AgentAuthPrompt {
  id: string
  type: AgentAuthPromptType
  message: string
  placeholder?: string
  options?: AgentAuthPromptOption[]
}

export interface AgentAuthEvent {
  type: 'info' | 'auth_url' | 'device_code' | 'progress'
  message?: string
  url?: string
  instructions?: string
  userCode?: string
  verificationUri?: string
  intervalSeconds?: number
  expiresInSeconds?: number
  links?: Array<{ url: string; label?: string }>
}

export interface AgentAuthOperation {
  id: string
  providerId: string
  providerName: string
  type: AgentAuthType
  status: AgentAuthOperationStatus
  prompt?: AgentAuthPrompt
  events: AgentAuthEvent[]
  error?: string
}

export type AgentGatewayApiType =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'

export interface AgentQuotaWindow {
  id: string
  name: string
  usedPercent?: number
  remainingPercent?: number
  unlimited?: boolean
  amount?: number
  limit?: number
  unit?: string
  resetsAt?: number
  text?: string
}

export interface AgentProviderQuota {
  providerId: string
  kind: 'subscription' | 'plan' | 'balance'
  plan?: string
  account?: string
  balanceText?: string
  windows: AgentQuotaWindow[]
  fetchedAt: number
  error?: string
  stale?: boolean
  sourceLabel?: string
}

export interface AgentCustomGatewaySpec {
  providerId: string
  name: string
  baseUrl: string
  apiKey?: string
  api?: AgentGatewayApiType
  presetId?: string
  balanceUrl?: string
  balancePath?: string
}

export interface AgentGatewayTestResult {
  ok: boolean
  modelCount: number
  enrichedCount: number
  sampleModels: string[]
  quota?: AgentProviderQuota
  error?: string
  hint?: string
}

export interface AgentProviderModel {
  providerId: string
  id: string
  name: string
  available: boolean
  reasoning: boolean
  input: Array<'text' | 'image'>
  contextWindow: number
  maxTokens: number
  thinkingLevels?: AgentThinkingLevel[]
}

export interface AgentProvider {
  id: string
  name: string
  /** Effective request baseUrl after any user override; gateway or overridden providers. */
  baseUrl?: string
  /** Default baseUrl before override, when known. */
  defaultBaseUrl?: string
  /** Configured protocol for custom gateways. */
  api?: AgentGatewayApiType
  isCustom?: boolean
  presetId?: string
  endpointEditable?: boolean
  balanceUrl?: string
  balancePath?: string
  hasStoredApiKey?: boolean
  configured: boolean
  authType?: AgentAuthType
  authSource?: 'stored' | 'runtime' | 'environment' | 'fallback' | 'models_json_key' | 'models_json_command'
  authLabel?: string
  apiKeyAvailable: boolean
  oauthAvailable: boolean
  oauthName?: string
  oauthLoginLabel?: string
  isSubscription?: boolean
  modelCount: number
  availableModelCount: number
  models: AgentProviderModel[]
  error?: string
  disabled?: boolean
}

export interface AgentFavoriteModel {
  providerId: string
  modelId: string
}

export interface AgentContextUsage {
  tokens: number | null
  contextWindow: number
  percent: number | null
}

export interface AgentSessionStats {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  total: number
  cost: number
}

export interface AgentActiveModel {
  providerId: string
  modelId: string
  modelName: string
  thinkingLevel: AgentThinkingLevel
  availableThinkingLevels: AgentThinkingLevel[]
  supportsThinking: boolean
}

export const AGENT_NO_AVAILABLE_MODEL_MESSAGE =
  '当前没有可用的模型，请先在模型选择器中选择模型或连接供应商'

/** 已保存的模型不可用后自动切换到可用模型时的一次性说明（发现失效的那次读取携带）。 */
export interface AgentModelFallback {
  fromProviderId: string
  fromModelId: string
  fromModelName: string
  toProviderId: string
  toModelId: string
  toModelName: string
}

/** 手动压缩请求的结果：空闲立即执行 / 运行中排队 / 再次点击取消 / 已在压缩中。 */
export interface AgentCompactResult {
  state: 'started' | 'queued' | 'cancelled' | 'already-compacting'
}

export interface AgentRuntimeSnapshot {
  providers: AgentProvider[]
  active: AgentActiveModel
  modelFallback?: AgentModelFallback | null
  favorites: AgentFavoriteModel[]
  recent: AgentFavoriteModel[]
  context: AgentContextUsage | null
  stats: AgentSessionStats | null
}

export interface AgentSessionStatus {
  active: AgentActiveModel
  modelFallback?: AgentModelFallback | null
  context: AgentContextUsage | null
  stats: AgentSessionStats | null
  compaction: {
    enabled: boolean
    isCompacting: boolean
    reserveTokens: number
    keepRecentTokens: number
    /** 手动压缩已排队，将在当前 agent run 完全结束（agent_settled）后执行。 */
    manualPending?: boolean
  } | null
}

/** A single file touched by an edit/write tool call or shell command within one agent turn. */
export interface AgentFileChange {
  path: string
  name: string
  isNew: boolean
  /** True when the file existed before the turn and was deleted during the turn. */
  isDeleted?: boolean
  /** True when the file cannot be safely reverted (e.g. modified/deleted by shell without pre-edit blob, or >10MB). */
  noBaselineBlob?: boolean
  added: number
  deleted: number
}

export interface AgentFileSnapshot {
  path: string
  /** File modification time in ms, or null when the file does not exist yet. */
  mtimeMs: number | null
  /** File size in bytes, or null when the file does not exist yet. */
  size: number | null
  /** SHA-1 of file contents, or null when the file does not exist yet. */
  sha1: string | null
}

export type AgentFileChangeStatus = 'applied' | 'undone'

/** Turn-scoped record stored by the main process for undo/redo. */
export interface AgentTurnFileChanges {
  /** 1-based turn number (matches the Nth user message) that produced these
   * changes. Lets the renderer pin the card to the correct turn's closing
   * assistant message rather than showing it after every turn. */
  turnIndex?: number
  /** Files touched during this turn, in the order they were first edited. */
  files: AgentFileChange[]
  /** Path → baseline snapshot taken before the first write in this turn. */
  baseline: Record<string, AgentFileSnapshot>
  /** Path → snapshot taken after the last write in this turn. */
  target: Record<string, AgentFileSnapshot>
  /** Path → per-file revert state. Absent in records written before per-file
   * undo existed; readers fall back to the record-level `status`. */
  fileStatus?: Record<string, AgentFileChangeStatus>
  /** Record-level summary status: 'undone' only when every file is undone. */
  status: AgentFileChangeStatus
}

/** Provenance metadata for a forked Agent session. */
export interface AgentForkOrigin {
  parentSessionId?: string
  parentSessionTitle?: string
  /** Number of inherited user/assistant messages preceding the fork boundary. */
  inheritedMessageCount?: number
  /** Whether the source session still exists in memory or on disk. */
  parentExists?: boolean
}

/** Active workbench editor context attached to an Agent user turn. */
export interface AgentEditorContext {
  /** Workspace-relative file path (or absolute path when outside workspace). */
  activeFilePath: string
  /** Workbench file category (e.g. 'markdown', 'code', 'pdf', 'docx', 'xlsx'). */
  category?: string | null
  /** True when the active editor buffer has unsaved edits. */
  isDirty?: boolean
}

/** 文件或 Git 仓库写入排队。acquired 表示该会话已无等待项（含取消、超时）。 */
export interface AgentWorkspaceLeaseEvent {
  sessionId: string
  cwd: string
  status: 'waiting' | 'acquired'
  toolName?: string
}

/** 会话级独立配置（替代全局 electron-store 覆盖）；resume 响应原样回传实际生效值。 */
export interface AgentSessionConfigSnapshot {
  permissionMode?: 'auto' | 'bypass' | 'readonly'
  providerId?: string
  modelId?: string
  thinkingLevel?: string
}

export type AgentModelConnectivityStatus = 'queued' | 'testing' | 'ok' | 'error' | 'cancelled'

export type AgentModelConnectivityErrorCode =
  | 'auth'
  | 'permission'
  | 'model_not_found'
  | 'rate_limit'
  | 'bad_request'
  | 'server'
  | 'timeout'
  | 'network'
  | 'empty_response'
  | 'unknown'

export interface AgentModelConnectivityTarget {
  providerId: string
  modelId: string
}

export interface AgentModelConnectivityResult {
  providerId: string
  modelId: string
  status: AgentModelConnectivityStatus
  ttftMs?: number
  latencyMs?: number
  responseModel?: string
  errorCode?: AgentModelConnectivityErrorCode
  errorSummary?: string
  errorDetail?: string
  testedAt: number
  runId?: string
}

export interface AgentModelConnectivityRunInfo {
  runId: string
  total: number
  completed: number
  okCount: number
  errorCount: number
  running: boolean
  cancelled?: boolean
}

export interface AgentModelConnectivityState {
  results: Record<string, AgentModelConnectivityResult>
  activeRun: AgentModelConnectivityRunInfo | null
}

export type AgentModelConnectivityEvent =
  | {
      kind: 'item'
      key: string
      result: AgentModelConnectivityResult | null
      activeRun: AgentModelConnectivityRunInfo | null
    }
  | {
      kind: 'run'
      activeRun: AgentModelConnectivityRunInfo | null
    }
  | {
      kind: 'cleared'
      providerId?: string
    }


