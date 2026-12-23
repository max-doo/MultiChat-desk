import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile, unlink } from 'fs/promises'
import { createReadStream, existsSync } from 'fs'
import { createInterface } from 'readline'
import { join, dirname, basename, resolve, relative, isAbsolute } from 'path'
import { homedir } from 'os'
import { BrowserWindow, Notification, shell, type WebContents } from 'electron'
import type Store from 'electron-store'
import { showAndFocusWindow } from '../webviewManager'
import type {
  createAgentSession as createAgentSessionFn,
  createMcpExtension as createMcpExtensionFn,
  createToolSearchExtension as createToolSearchExtensionFn,
  InlineExtension,
  ModelRegistry as ModelRegistryType,
  ModelRuntime as ModelRuntimeType,
  SessionManager as SessionManagerType,
  SettingsManager as SettingsManagerType,
  AgentSession,
  AgentSessionEvent,
  ProviderModelConfig
} from '@earendil-works/pi-coding-agent'
import type { AnyModel, Model, Api, ThinkingLevel, OAuthCredentials } from '@earendil-works/pi-ai'
import { PermissionEngine, type PermissionMode, type ApprovalRequest, type ApprovalAttribution, type ApprovalSettledEvent } from './PermissionEngine'
import { parseMode, registerMcpToolResolver } from './permissionPolicy'
import { AgentResourceLoader } from './AgentResourceLoader'
import { AgentSessionAssets } from './AgentSessionAssets'
import { getBundledSkillsRoot } from './bundledSkills'
import { getBundledNodeHostExe, getCliBundlePath } from './agentRuntimeEnv'
import { excludedShellTools, shellEnvironmentPrompt, shellToolForPlatform, shellToolModifiers } from './shell'
import { createWebSearchTool } from './webSearchTool'
import { createWebFetchTool } from './webFetchTool'
import { createImageGenTool } from './imageGenTool'
import { createWebAiTools } from './webAiTools'
import { archiveNormalizedBrowserScreenshots, createBrowserUseTools } from './browserUse'
import { ShellTool } from './ShellTool'
import { CustomGatewayProvider, MAGPIE_PROVIDER, classifyGatewayFetchError } from './customGatewayProvider'
import {
  WORKBUDDY_SITES,
  workBuddySite,
  buildProviderConfig as buildWorkBuddyProviderConfig,
  accountInfoFromCredential,
  fetchCatalog as fetchWorkBuddyCatalog,
  loadStoredCatalog as loadWorkBuddyStoredCatalog,
  persistCatalog as persistWorkBuddyCatalog,
  type WorkBuddySite,
  type WorkBuddyAccountInfo
} from './workbuddyProvider'
import { ModelCatalogEnricher } from './modelCatalogEnricher'
import { formatModelListing, type ModelListingParams } from './modelListing'
import { buildTitlePrompt, extractTitleFromOutput, TITLE_SYSTEM_PROMPT as TITLE_SYSTEM_PROMPT_FOR_NAMING } from './sessionTitleGenerator'
import {
  APPROVAL_EXPLANATION_CHAR_LIMIT,
  APPROVAL_EXPLANATION_SYSTEM_PROMPT,
  APPROVAL_SYSTEM_PROMPT,
  APPROVAL_TEST_SAMPLE,
  buildApprovalPrompt,
  extractScriptFileCandidates,
  extractVerdictFromOutput,
  APPROVAL_RECENT_TOOL_CALL_COUNT,
  APPROVAL_SCRIPT_AGGREGATE_CHAR_LIMIT,
  APPROVAL_SCRIPT_FILE_CHAR_LIMIT,
  APPROVAL_USER_MESSAGE_CHAR_LIMIT,
  APPROVAL_USER_MESSAGE_COUNT,
  type ApprovalPromptInput,
  type RecentToolCallInput,
  type ScriptFileInput
} from './modelApprovalService'
import {
  DEFAULT_MODEL_APPROVAL_CONFIG,
  normalizeModelApprovalConfig,
  type ModelApprovalConfig,
  type ModelApprovalConfigView,
  type ModelApprovalTestResult
} from '../../shared/types/modelApproval'
import {
  DEFAULT_SESSION_NAMING_CONFIG,
  normalizeSessionNamingConfig,
  parseModelRef,
  type SessionNamingConfig,
  type SessionNamingConfigView,
  type SessionNamingTestResult,
  type SessionNamingBatchResult
} from '../../shared/types/sessionNaming'
import { ProviderQuotaService, type QuotaTargetProvider } from './ProviderQuotaService'
import { ModelConnectivityService } from './modelConnectivityService'
import { ProviderAuthController } from './ProviderAuthController'
import { safeError, redactCredential } from './redact'
import { createContextCompressionExtension, DEFAULT_COMPRESSION_CONFIG, type CompressionConfig } from '../extensions/contextCompression'
import { createDeferredToolsCatalogExtension } from '../extensions/deferredToolsCatalog'
import { createSystemPromptTrimExtension } from '../extensions/systemPromptTrim'
import { createWorkbenchContextExtension } from '../extensions/workbenchContext'
import { fileReadingGuidancePrompt, workerDelegationGuidancePrompt } from './agentGuidancePrompt'
import { SubagentService, type ChildAssemblyParams, type ChildSessionHandle, type ParentHandle } from './SubagentService'
import { createParentWorkerTools } from './subagentTools'
import type { WorkerChangedPayload, WorkerMeta } from '../../shared/types/subagent'
import { createMemorySnapshotExtension, MEMORY_SNAPSHOT_FORCE_REINJECT } from '../extensions/memorySnapshot'
import { memorySystemPrompt, workerMemoryGuidancePrompt } from './memoryPrompt'
import { createMemoryTool } from './memoryTool'
import {
  globalMemoryOps,
  parseGlobalMemory,
  renderGlobalMemory,
  rejectIfSecret,
  requireSlug
} from './memoryStore'
import { McpConfigService } from './McpConfigService'
import { ensureMcpKernelBridge } from './mcpKernelBridge'
import {
  closeMcpTransports,
  createRegisteredTransportFactory,
  drainPendingMcpCloses,
  isMcpNotification,
  loadNormalizedMcpConfig,
  mcpLogPath,
  normalizeMcpNotification
} from './mcpSupport'
import type {
  AgentActiveModel,
  AgentAuthOperation,
  AgentAuthType,
  AgentContextUsage,
  AgentCustomGatewaySpec,
  AgentEditorContext,
  AgentForkOrigin,
  AgentGatewayTestResult,
  AgentGlobalMemoryEntry,
  AgentModelFallback,
  AgentModelConnectivityEvent,
  AgentModelConnectivityRunInfo,
  AgentModelConnectivityState,
  AgentModelConnectivityTarget,
  AgentProvider,
  AgentProviderModel,
  AgentProviderQuota,
  AgentRuntimeSnapshot,
  AgentSessionStats,
  AgentSessionStatus,
  AgentThinkingLevel
} from '../../shared/types/agentRuntime'
import type {
  AgentFileChangeStatus,
  AgentFileSnapshot,
  AgentTurnFileChanges
} from '../../shared/types/agentRuntime'
import {
  AGENT_NO_AVAILABLE_MODEL_MESSAGE,
  isAgentThinkingLevel,
  type AgentFavoriteModel
} from '../../shared/types/agentRuntime'
import { createHash, randomUUID } from 'crypto'
import {
  FILE_MUTATION_TOOLS,
  SHELL_TOOLS,
  UNKNOWN_SHELL_BASELINE_SHA1,
  canTrackShellFile,
  captureBaselineWithContent,
  computeLineDiffCounts,
  diffWorkspaceMetadata,
  notifyDiffReviewBaselineCapture,
  normalizeTrackedFilePath,
  resolveTrackedAbsolutePath,
  scanWorkspaceMetadata,
  type WorkspaceFileMeta
} from './agentFileChangeTracker'

import {
  AgentWriteCoordinator, absoluteToolPath, fileRevision, gitResource, pathKey, resourceKey,
  type ScanWindow, type ShellWrites
} from './agentWriteCoordinator'

type FileChangeMeta = AgentTurnFileChanges & { cwd?: string; blobs?: Record<string, string>; updatedAt?: number }

interface PreparedWrite {
  files: Array<{ path: string; key: string; revision: string }>
  writeHash?: string
  gitKeys: string[]
  scan: boolean
}

const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

interface PiModule {
  createAgentSession: typeof createAgentSessionFn
  createMcpExtension: typeof createMcpExtensionFn
  createToolSearchExtension: typeof createToolSearchExtensionFn
  ModelRegistry: typeof ModelRegistryType
  ModelRuntime: typeof ModelRuntimeType
  SessionManager: typeof SessionManagerType
  SettingsManager: typeof SettingsManagerType
}

export interface ActiveSessionEntry {
  session: AgentSession
  cwd: string
  permissionMode: PermissionMode
  modelId: string
  providerId: string
  /** 连续运行期间选择的模型；只在下一条用户消息或暂停后显式继续前应用。 */
  nextMessageModel?: ScopedModelPair
  /** 与待生效模型配套的思考强度；运行期间不写回当前 session。 */
  nextMessageThinkingLevel?: AgentThinkingLevel
  createdAt: number
  updatedAt: number
  title?: string
  /** 首个用户回合用于 AI 命名的原始输入（rewind 复用）；rewind 到首轮后清空。 */
  firstUserTurnText?: string
  /** 是否已尝试过 AI 命名（无论成败，每会话只尝试一次，失败保留截断兜底）。 */
  titleGenerationAttempted?: boolean
  /** 生成中的竞态守卫：仅用于防止重复并发触发。 */
  titleGenerationInFlight?: boolean
  isRunning?: boolean
  pendingApprovalCount?: number
  /** 自动模式下被审批模型连续拒绝的次数；达到上限后本会话不再走模型审批，
   *  灰色地带回到人工确认（防止被劫持/过度主动的 agent 反复冲撞同一边界）。 */
  consecutiveModelDenials?: number
  /** Short-lived approval verdict cache for identical low-risk checks. */
  modelApprovalCache?: Map<string, { allowed: boolean; at: number }>
  unsubscribe: () => void
  turnFileChanges?: AgentTurnFileChanges
  /** 会话生命周期内累计变更过的文件路径集合（跨回合去重并集）。
   *  Worker 完成通知的 <files_changed> 计数来源；shell 写入经
   *  finalizeAndPersistFileChanges 同一漏斗合并，天然覆盖。 */
  filesChangedPaths?: Set<string>
  fileChangeKeyMap?: Map<string, string>
  baselineContents?: Map<string, Buffer | null | undefined>
  /** Canonical displayPath → capture timestamp (ms) of the corresponding baseline,
   * used to order it against the pre-shell workspace scan. */
  baselineCapturedAt?: Map<string, number>
  fileRevisions?: Map<string, string>
  waitingWrites?: Map<string, string>
  scanWindow?: ScanWindow
  shellScan?: Promise<Map<string, WorkspaceFileMeta> | null>
  /** Lightweight workspace metadata snapshot taken before the first non-read-only shell command in this user turn.
   * `undefined` = no non-read-only shell command yet; `null` = scan hit circuit breaker and was skipped. */
  preShellWorkspaceSnapshot?: Map<string, WorkspaceFileMeta> | null
  preShellScanStartedAt?: number
  shellWriteExecuted?: boolean
  /** Persist is async (blob writes); the renderer may query before it lands.
   * Track the in-flight write so getFileChanges can wait instead of returning null. */
  pendingFileChangePersist?: Promise<void>
  /** 1-based user-turn index (count of user messages in live transcript); persisted with the
   * file-change record so the renderer can pin the card to the right turn. */
  turnCounter?: number
  /** Active workbench file snapshot staged by prompt() and consumed on before_agent_start. */
  pendingEditorContext?: AgentEditorContext | null
  /** Last workbench context injected into this session's LLM transcript (for diff-only append). */
  lastInjectedEditorContext?: AgentEditorContext | null
  /** Last memory snapshot hash injected into this session's transcript (content-addressed re-injection). */
  lastInjectedMemoryHash?: string | null
  /** Pending skill-expanded prompts awaiting delivery/persistence, used to restore exact raw user text. */
  pendingRawUserInputs?: PendingRawUserInput[]
  /** User message entryId -> original raw prompt text before skill expansion. */
  rawUserInputByEntryId?: Map<string, string>
  /** 手动压缩请求已排队：等待当前 run 在 agent_settled 边界结束后执行。 */
  pendingManualCompact?: { instructions?: string }
  /** 压缩执行期间到达的用户消息，compaction_end 后按序补发。 */
  pendingCompactionPrompts?: PendingCompactionPrompt[]
  /** 压缩后补发队列正在投递中（避免重入）。 */
  compactionPromptsDraining?: boolean
  /** 正在 prompt() 管线中、尚未确认进入运行态的投递计数。
   *  pi 的 isIdle 看不见 preflight 窗口，flush 压缩前必须一并复查。 */
  promptIngress?: number
  /** 会话执行相位：llm = LLM 流式生成中；tools = 工具执行中；
   *  settling = 回合间窗口（prepareRequest/压缩前/beforeSettle/重试退避等）。
   *  相位决定追加输入走中断式 steer 还是内核边界注入。 */
  agentPhase?: 'llm' | 'tools' | 'settling'
  /** 当前正在流式生成的 assistant 消息已产出的可见文本（中断打捞用）。 */
  latestPartialText?: string
  /** 与内核 steering/followUp 队列按位镜像的影子队列：
   *  内核队列只存文本，图片附件需在 abort 恢复/单条撤回时找回。 */
  queuedShadowSteer?: QueuedShadowMessage[]
  queuedShadowFollowUp?: QueuedShadowMessage[]
  /** 运行中追加输入的串行化链：中断式 steer 内含 abort→settle→重发窗口，
   *  并发提交必须排队，否则两条消息会各自 abort 互相踩踏。 */
  interruptChain?: Promise<void>
  /** 手动暂停或退避中断时的断点上下文快照（必须在 session.abort() 前同步捕获）。 */
  interruptCheckpoint?: {
    phase: 'llm' | 'tools' | 'settling'
    partialText: string
    modelId: string
    providerId: string
    abortedAt: number
  }
  /** 取消单条排队消息期间抑制 clearQueue/requeue 产生的中间 queue_update 抖动。 */
  suppressQueueUpdates?: boolean
  /** Worker（子 Agent）会话标记：淘汰豁免 + 不作为父会话喂养 subagentService 事件。
   *  独立于 pinnedSessions（那是 UI 挂载语义），retention/销毁由内核统一驱动。 */
  workerOwned?: { workerId: string }
  /** 本 run 内最近一次 assistant 失败消息的错误文本（agent_start 时清零）；
   *  完成系统通知据此区分"完成"与"出错"。重试成功的中间失败会被后续 stop 覆盖。 */
  runLastErrorMessage?: string
}

export interface AgentActiveWorkSummary {
  busySessions: number
  workers: number
  approvals: number
  compaction: number
  queued: number
}

export interface CancelQueuedResult {
  cancelled: boolean
  text?: string
  images?: Array<{ data: string; mimeType: string }>
}

/** wireSession 的 Worker 接线上下文：审批/事件归因路由所需的绑定参数。 */
interface WorkerWireContext {
  workerId: string
  parentSessionId: string
  workerMeta: WorkerMeta
}

interface QueuedShadowMessage {
  text: string
  images?: Array<{ data: string; mimeType: string }>
}

export interface SessionListItem {
  id: string
  title: string
  name?: string
  createdAt: number
  updatedAt: number
  cwd?: string
  model?: string
  /** 用户手动置顶到历史列表顶部；与运行时会话 pin 无关。 */
  pinned?: boolean
  isRunning?: boolean
  pendingApprovalCount?: number
  parentSessionId?: string
  parentSessionTitle?: string
  firstBranchMessage?: string
}

type LocalAgentEvent =
  | {
      type: 'queue_cleared'
      texts: string[]
      /** 与 texts 按位对应的图片附件（内核队列不保留图片，由影子队列找回）。 */
      images?: Array<Array<{ data: string; mimeType: string }> | undefined>
    }
  | {
      type: 'queue_update'
      steering: readonly string[]
      followUp: readonly string[]
      reason?: 'cancelled'
    }

export interface ProviderListItem {
  providerId: string
  displayName: string
  configured: boolean
  authStatus?: { ok: boolean; error?: string }
  models: string[]
}

const STATUS_EVENTS = new Set([
  'message_end',
  'agent_end',
  'agent_settled',
  'compaction_start',
  'compaction_end',
  'thinking_level_changed',
  'model_select'
])

const COMPRESSION_STORE_KEY = 'agent_compression'

const SESSION_NAMING_STORE_KEY = 'agent_session_naming'

/** 模型审批配置（modelOverride），选择了模型即启用，与命名配置同构。 */
const MODEL_APPROVAL_STORE_KEY = 'agent_model_approval'

/** 完成系统通知开关（默认开启）。 */
const NOTIFY_CONFIG_STORE_KEY = 'agent_notify_config'

/** 命名调用超时：与压缩扩展的模型摘要超时一致。 */
const SESSION_TITLE_TIMEOUT_MS = 30_000

/** 审批模型调用超时：超时视同调用失败，回落人工审批——成本是一次现状级别的
 *  人工弹窗，所以宁可多等一会也不轻易放弃（审批弹窗本身无超时压力）。 */
const MODEL_APPROVAL_TIMEOUT_MS = 15_000

/** 连续被模型拒绝达到该次数后，本会话不再走模型审批，灰色地带回到人工确认。 */
const MODEL_APPROVAL_MAX_CONSECUTIVE_DENIALS = 3
const MODEL_APPROVAL_CACHE_TTL_MS = 5_000

const CUSTOM_GATEWAYS_STORE_KEY = 'agent_custom_gateways'

const DISABLED_PROVIDERS_STORE_KEY = 'agent_disabled_providers'

const FAVORITE_MODELS_STORE_KEY = 'agent_favorite_models'

const RECENT_MODELS_STORE_KEY = 'agent_recent_models'

const RECENT_MODELS_LIMIT = 8
const MAX_IDLE_ACTIVE_SESSIONS = 4
const MESSAGE_UPDATE_THROTTLE_MS = 36
const MODEL_FALLBACK_NOTICE_TTL_MS = 30_000

interface ScopedModelPair {
  providerId: string
  modelId: string
}

type ModelPrefLayer = 'session' | 'pane' | 'legacy'

interface ResolvedModelCandidate extends ScopedModelPair {
  name: string
  model: Model<Api>
}

interface ResolvedActiveModel extends ScopedModelPair {
  modelName: string
  model: Model<Api> | undefined
}

interface PendingModelFallbackNotice {
  fallback: AgentModelFallback
  queuedAt: number
}
const SESSION_HEADER_PEEK_BYTES = 8192
const FORK_ORIGIN_CUSTOM_TYPE = 'multichat:fork_origin'
const USER_RAW_INPUT_CUSTOM_TYPE = 'multichat:user_raw_input'
const WORKER_ORIGIN_CUSTOM_TYPE = 'multichat:worker_origin'

const SKILL_BLOCK_HEAD_RE =
  /^<skill name="([^"\r\n]+)" location="([^"\r\n]+)">\r?\nReferences are relative to [^\r\n]*\r?\n\r?\n/

/**
 * Collapse leading pi-expanded `<skill name="..." location="...">...</skill>`
 * blocks back into `/skill:name` tokens so rewound/resumed user messages never
 * expose raw SKILL.md bodies to the user or composer.
 */
function collapseExpandedSkillBlocks(text: string): string {
  if (!text.startsWith('<skill name="')) return text
  const skillTokens: string[] = []
  let cursor = 0

  while (cursor < text.length) {
    const slice = text.slice(cursor)
    const headMatch = slice.match(SKILL_BLOCK_HEAD_RE)
    if (!headMatch) break

    const bodyStart = cursor + headMatch[0].length
    const closePattern = /\r?\n<\/skill>(?=\r?\n\r?\n|$)/g
    closePattern.lastIndex = bodyStart
    const closeMatch = closePattern.exec(text)
    if (!closeMatch) break

    skillTokens.push(`/skill:${headMatch[1]}`)
    cursor = closeMatch.index + closeMatch[0].length

    const sepMatch = text.slice(cursor).match(/^\r?\n\r?\n/)
    if (sepMatch) {
      cursor += sepMatch[0].length
    } else {
      break
    }
  }

  if (skillTokens.length === 0) return text
  const rest = text.slice(cursor)
  const prefix = skillTokens.join(' ')
  return rest ? `${prefix} ${rest}` : prefix
}

interface PendingRawUserInput {
  rawInput: string
  matchesExpanded: (expanded: string) => boolean
}

/** 压缩进行期间收到的用户消息：pi 此时会硬拒绝 prompt()，
 *  先暂存完整入参，待 compaction_end 后按序补发。 */
interface PendingCompactionPrompt {
  kind?: 'prompt' | 'continue'
  promptText: string
  attachments?: string[]
  streamingBehavior?: 'steer' | 'followUp'
  images?: Array<{ data: string; mimeType: string }>
  editorContext?: AgentEditorContext
}

interface UserRawInputCustomData {
  entryId?: string
  rawText?: string
}

interface ForkOriginCustomData {
  parentSessionId?: string
  parentSessionTitle?: string
  forkAfterEntryId?: string
  forkedAt?: number
}

/**
 * Worker（子 Agent）会话的身份标记条目，由 SubagentService 装配子会话后
 * 经 sessionManager.appendCustomEntry 写入（复用 fork 的非上下文自定义条目先例）。
 * 不写 pi header.parentSession——该字段是 fork 血统，worker 借用会让
 * HistoryDrawer 的过滤与 fork 展示互伤（见 docs/agent/agent-subagent-dev-plan.md 5.4）。
 */
export interface WorkerOriginCustomData {
  workerId?: string
  parentSessionId?: string
  workerType?: string
  description?: string
}

interface DiskSessionMeta {
  id: string
  filePath: string
  cwd: string
  name?: string
  firstMessage: string
  parentSessionPath?: string
  forkParentId?: string
  forkParentTitle?: string
  /** 该磁盘会话是子 Agent（Worker）的内部会话：命中时从用户会话列表过滤。 */
  isWorker?: boolean
  firstBranchMessage?: string
  messageCount: number
  createdAt: number
  updatedAt: number
  model?: string
}

interface SessionMetaCacheEntry {
  size: number
  mtimeMs: number
  meta: DiskSessionMeta | null
}

/**
 * SubagentService 宿主接口（结构化约定，避免主进程服务间循环依赖）。
 * 内核 worker 实现 SubagentService 时对齐本接口；接线层 setSubagentHost 注入。
 * listWorkers/getWorkerTranscript 的返回元素是 WorkerRecord/消息对象，
 * 此处用 unknown[] 保持解耦——类型契约见 src/shared/types/subagent.ts。
 */
export interface SubagentHostApi {
  listWorkers(parentSessionId: string): Promise<unknown[]>
  getWorkerTranscript(workerId: string): Promise<unknown[]>
  steerWorker(workerId: string, message: string, source: 'user' | 'agent'): Promise<void>
  abortWorker(workerId: string): Promise<void>
  resumeWorker(workerId: string, prompt: string): Promise<unknown>
}

export type CustomGatewaySpec = AgentCustomGatewaySpec

interface ProviderCatalogRefreshState {
  lastSuccessAt: number
  failureCount: number
  nextRetryAt: number
  signature?: string
  inFlight?: Promise<AgentRuntimeSnapshot>
}

const EMPTY_ACTIVE_MODEL: AgentActiveModel = {
  providerId: '',
  modelId: '',
  modelName: '',
  thinkingLevel: 'off',
  availableThinkingLevels: [],
  supportsThinking: false
}

function canonicalCatalogValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalCatalogValue)
  if (!value || typeof value !== 'object') return value
  const record = value as Record<string, unknown>
  const normalized: Record<string, unknown> = {}
  for (const key of Object.keys(record).sort()) {
    const entry = record[key]
    if (entry !== undefined && typeof entry !== 'function') {
      normalized[key] = canonicalCatalogValue(entry)
    }
  }
  return normalized
}

function catalogSignature(models: readonly unknown[]): string {
  try {
    return JSON.stringify(canonicalCatalogValue(models))
  } catch {
    // 目录含不可序列化结构时退化为“始终视为已变化”，保留原有每次刷新的行为。
    return `unserializable:${Date.now()}`
  }
}

export class AgentSessionService {
  private sessionsDir: string
  private readonly sessionAssets: AgentSessionAssets
  private agentDir: string
  private skillDirCandidates: string[]
  private permissionEngine: PermissionEngine
  private authController: ProviderAuthController
  private catalogEnricher: ModelCatalogEnricher
  private quotaService: ProviderQuotaService
  private connectivityService: ModelConnectivityService
  private mcpConfigService: McpConfigService
  private mcpBridgeError: string | null = null
  private defaultBaseUrls = new Map<string, string>()
  private providerCatalogRefreshStates = new Map<string, ProviderCatalogRefreshState>()
  private magpieBaseUrl = MAGPIE_PROVIDER.baseUrl
  private pi: PiModule | null = null
  private modelRuntime: ModelRuntimeType | null = null
  private modelRegistry: ModelRegistryType | null = null
  private activeSessions = new Map<string, ActiveSessionEntry>()
  private modelMutationChains = new Map<string, Promise<void>>()
  /** 模型失效自动回退的一次性提示：按作用域暂存，由下一次带作用域的快照/状态读取交付给 UI。 */
  private pendingModelFallbackNotices = new Map<string, PendingModelFallbackNotice>()
  private sessionMetaCache = new Map<string, SessionMetaCacheEntry>()
  private sessionFilePathCache = new Map<string, string>()
  private pendingMessageUpdates = new Map<
    string,
    {
      event: AgentSessionEvent | LocalAgentEvent
      timer: ReturnType<typeof setTimeout>
      routing?: { emitSessionId: string; attribution: { workerId: string; workerSessionId: string; workerMeta: WorkerMeta } }
    }
  >()
  /** UI 挂载中（pinned）的会话：不被 MAX_IDLE_ACTIVE_SESSIONS 空闲淘汰。 */
  private pinnedSessions = new Set<string>()
  private readonly HISTORY_PINNED_SESSIONS_KEY = 'agent_pinned_history_session_ids'

  /**
   * Worker（子 Agent）会话列表过滤开关。默认 false 保持现状行为；
   * SubagentService 接线后由集成层置 true——此后 listSessions 不再把
   * 带 worker_origin 标记的内部会话暴露给 HistoryDrawer。
   */
  private workerSessionsHidden = false

  /** 启用/停用 Worker 会话的列表过滤（接线层调用）。 */
  public setWorkerSessionsHidden(hidden: boolean): void {
    this.workerSessionsHidden = hidden
  }

  /** Worker（子 Agent）内核。构造时创建——deps 全部闭包引用 this，
   *  实际装配在派发时才发生，与 modelRuntime 初始化时序解耦。 */
  private readonly subagentService: SubagentService
  /** workerId → worker 自己的 pi 会话 id：内核释放会话后补记集成侧条目的反向索引。 */
  private readonly workerIdToSessionId = new Map<string, string>()

  // Worker（子 Agent）宿主占位：SubagentService 接线时注入。
  private subagentHost: SubagentHostApi | null = null

  /** 由集成层接线调用：注入 SubagentService 实例（结构化类型，避免内核循环依赖）。 */
  public setSubagentHost(host: SubagentHostApi): void {
    this.subagentHost = host
  }

  /** Worker 内核是否已接线。 */
  public hasSubagentHost(): boolean {
    return this.subagentHost != null
  }

  private requireSubagentHost(): SubagentHostApi {
    if (!this.subagentHost) {
      throw new Error('worker service not wired')
    }
    return this.subagentHost
  }

  /** IPC 委托：列出父会话名下的 Worker 记录。 */
  public async workerList(parentSessionId: string): Promise<unknown[]> {
    return this.requireSubagentHost().listWorkers(parentSessionId)
  }

  /** IPC 委托：加载 Worker 完整 transcript（与 sanitizeMessagesForDisplay 同构）。 */
  public async workerTranscript(workerId: string): Promise<unknown[]> {
    return this.requireSubagentHost().getWorkerTranscript(workerId)
  }

  /** IPC 委托：用户直达转向（主 Agent 的 steer 在进程内直连内核，不经此路径）。 */
  public async workerSteer(workerId: string, message: string): Promise<void> {
    await this.requireSubagentHost().steerWorker(workerId, message, 'user')
  }

  /** IPC 委托：停止运行中/排队中的 Worker。 */
  public async workerAbort(workerId: string): Promise<void> {
    await this.requireSubagentHost().abortWorker(workerId)
  }

  /** IPC 委托：用户经 UI 触发的续跑（主要用于回答 ask_parent 挂起）。 */
  public async workerResume(workerId: string, prompt: string): Promise<unknown> {
    return this.requireSubagentHost().resumeWorker(workerId, prompt)
  }

  // SubagentService 集成：deps 实现与宿主适配

  /** Worker 会话查询入口（集成侧其他方法需要注册表视图时使用）。 */
  public getSubagentService(): SubagentService {
    return this.subagentService
  }

  public getActiveWorkSummary(): AgentActiveWorkSummary {
    let busySessions = 0
    let approvals = 0
    let compaction = 0
    let queued = 0
    for (const [sessionId, entry] of this.activeSessions) {
      if (this.isSessionBusyEntry(entry, sessionId)) busySessions += 1
      approvals += entry.pendingApprovalCount ?? 0
      if (
        entry.session.isCompacting ||
        (entry.pendingCompactionPrompts?.length ?? 0) > 0 ||
        entry.compactionPromptsDraining
      ) {
        compaction += 1
      }
      queued +=
        (entry.queuedShadowSteer?.length ?? 0) +
        (entry.queuedShadowFollowUp?.length ?? 0) +
        (entry.pendingManualCompact ? 1 : 0)
    }
    return {
      busySessions,
      workers: this.subagentService.getActiveWorkCount(),
      approvals,
      compaction,
      queued
    }
  }

  /**
   * Worker 子会话装配：
   * 进程内 createAgentSession，复用父会话 modelRuntime/settingsManager 形态，
   * 会话文件落同一 sessionsDir，wireSession 同款接线（审批归因/事件归因）。
   */
  private async assembleWorkerChild(params: ChildAssemblyParams): Promise<ChildSessionHandle> {
    if (!this.modelRegistry || !this.modelRuntime) {
      await this.init()
    }
    const { SessionManager, createAgentSession } = await this.getPi()

    const cwd = params.cwd
    const sessionManager = SessionManager.create(cwd, this.sessionsDir, undefined, this.sessionAssets.imageCodec(() => true))
    const workerSessionId = sessionManager.getSessionId()
    const saveAsset = this.sessionAssets.forSession(workerSessionId, true)

    await this.resolveShellConfigForPrompt()
    const shellTool = shellToolForPlatform()
    const envPrompt = shellEnvironmentPrompt(cwd, [shellTool], () => this.resolveShellExecutable() ?? '')

    // 系统提示词装配：身份层 = pi 基座 + env/阅读/记忆指引（与父会话同款
    // 前缀，复用推理引擎前缀缓存）；元信息层 = active_agent；角色层 =
    // <agent_instructions>。上下文层省略（cwd 恒等于父会话）。
    const workerSystemEntries = [
      envPrompt,
      fileReadingGuidancePrompt(),
      workerMemoryGuidancePrompt(),
      '<active_agent name="worker"/>',
      `<agent_instructions>\n${params.roleInstructions}\n</agent_instructions>`
    ]

    const resourceLoader = new AgentResourceLoader({
      cwd,
      agentDir: this.agentDir,
      appendSystemPrompt: workerSystemEntries,
      extraSkillDirs: this.resolveSkillDirs(),
      // 与主会话同款剥离：worker 经共享 buildCompressionExtensions 同样收到
      // 新鲜的 <memory_snapshot> 索引区，原生链再冻结一份就是双倍上下文。
      stripMemoryIndex: true,
      extensionFactories: await this.buildSessionExtensions(workerSessionId, cwd)
    })
    await resourceLoader.reload()

    const modelObj = this.resolveWorkerModelObject(params)

    // customTools：父会话同款工厂产物 + 内核预构的子侧协议工具（notify/ask）。
    // 严格 allowlist 语义下 customTools 同样被 tools 过滤，这里先自行过滤——
    // 防御 pi 语义漂移的显式边界（幂等：正确实现下过滤是 no-op）。
    const shellToolDef = await this.shellCustomTool(cwd)
    const factoryTools = [
      await createWebSearchTool(),
      await createWebFetchTool(saveAsset),
      await createImageGenTool(cwd),
      shellToolDef as unknown,
      ...(await createBrowserUseTools(saveAsset, join(this.agentDir, 'browser-shots', 'downloads'), cwd, true)) as unknown[],
      ...(await createWebAiTools(cwd)) as unknown[]
    ]
    const allCustom = [...factoryTools, ...(params.childToolDefinitions as unknown[])]
    const customTools = params.tools === null
      ? allCustom
      : allCustom.filter((tool) => {
          const name = (tool as { name?: string }).name
          return typeof name === 'string' && (params.tools as readonly string[]).includes(name)
        })

    const { session } = await createAgentSession({
      cwd,
      agentDir: this.agentDir,
      modelRuntime: this.modelRuntime ?? undefined,
      model: modelObj,
      thinkingLevel: this.resolveThinkingLevel(params.parentSessionId, this.ownerOfSession(params.parentSessionId)),
      sessionManager,
      resourceLoader: resourceLoader.getRawLoader(),
      settingsManager: (await this.getPi()).SettingsManager.create(cwd, this.agentDir),
      excludeTools: [...excludedShellTools(), ...params.excludeTools],
      tools: params.tools === null ? shellToolModifiers() : [...params.tools],
      customTools: customTools as never[]
    })

    await this.bindMcpExtensions(workerSessionId, session)

    // permissionMode 快照：派发时父会话的模式，不随父会话后续切换变化。
    const parentEntry = this.activeSessions.get(params.parentSessionId)
    const parentMode = parentEntry?.permissionMode ?? this.resolvePermissionMode(params.parentSessionId, undefined)

    this.wireSession(workerSessionId, session, cwd, parentMode, {
      workerId: params.workerId,
      parentSessionId: params.parentSessionId,
      workerMeta: {
        type: params.workerType.id,
        description: params.description,
        parentSessionId: params.parentSessionId
      }
    })
    this.workerIdToSessionId.set(params.workerId, workerSessionId)

    // worker_origin 身份条目：不写 pi header.parentSession——
    // 那是 fork 血统；自定义条目是 HistoryDrawer 过滤与级联清理的唯一事实源。
    try {
      session.sessionManager.appendCustomEntry(WORKER_ORIGIN_CUSTOM_TYPE, {
        workerId: params.workerId,
        parentSessionId: params.parentSessionId,
        workerType: params.workerType.id,
        description: params.description
      } satisfies WorkerOriginCustomData)
    } catch {
      // Best-effort：过滤失效最坏是 worker 会话出现在列表，装配本身不失败。
    }

    return {
      session,
      workerSessionId,
      outputFile: sessionManager.getSessionFile(),
      model: modelObj
        ? {
            providerId: (modelObj as { provider?: string }).provider ?? '',
            modelId: modelObj.id,
            name: (modelObj as { name?: string }).name
          }
        : undefined
    }
  }

  /** Worker 模型解析：完整 "provider/model" 覆盖优先，查不到或不合法回退继承父会话模型。 */
  private resolveWorkerModelObject(params: ChildAssemblyParams): Model<Api> | undefined {
    const raw = params.modelId?.trim()
    if (raw) {
      const slashIdx = raw.indexOf('/')
      if (slashIdx > 0 && slashIdx < raw.length - 1) {
        const providerId = raw.slice(0, slashIdx)
        const modelId = raw.slice(slashIdx + 1)
        const hit = this.modelRegistry?.find(providerId, modelId)
        if (hit) return hit as unknown as Model<Api>
      }
    }
    const parentOwner = this.ownerOfSession(params.parentSessionId)
    return this.getActiveModelObject(params.parentSessionId, parentOwner) as unknown as Model<Api> | undefined
  }

  /**
   * list_models 工具后端：为指定父会话装配模型清单文本。
   * 活跃模型与 Worker 继承走完全相同的解析路径（getActiveModelObject + 会话 owner），
   * 因此首行就是"不传 model 时 Worker 实际会用什么"的准确答案。
   * 清单只含已启用供应商中已配置凭证的 chat 模型（snapshot 语义），与收藏/最近
   * 共用同一份过滤，保证列出的每个 ID 都能直接被 subagent 的 model 参数使用。
   */
  public describeAvailableModels(parentSessionId: string, params: ModelListingParams): string {
    const runtime = this.modelRuntime
    if (!runtime) return 'Agent 运行时尚未初始化，无法查询模型清单。'
    const parentOwner = this.ownerOfSession(parentSessionId)
    const active = this.getActiveModelObject(parentSessionId, parentOwner) as unknown as Model<Api> | undefined
    const disabled = this.getDisabledProviderIds()
    const models = runtime.getAvailableSnapshot().filter((model) => !disabled.has(model.provider))
    return formatModelListing(
      {
        active,
        activeProviderId: active?.provider ?? '',
        models,
        favorites: this.getFavoriteModels(),
        recent: this.getRecentModels()
      },
      params
    )
  }

  /**
   * ParentHandle：通知汇点 + 压缩状态查询。惰性解析——父会话不在内存
   * （被淘汰/未恢复）返回 undefined，内核据此拒绝派发并放弃通知投递。
   */
  private buildParentHandle(parentSessionId: string): ParentHandle | undefined {
    const active = this.activeSessions.get(parentSessionId)
    if (!active) return undefined
    const cwd = active.cwd
    return {
      sessionId: parentSessionId,
      cwd,
      sendCustomMessage: (message, options) => {
        // 句柄生成后父会话可能已被淘汰：逐次复查。followUp 投递不可召回，
        // 向已销毁会话投递不如丢失（丢失可在 resume 后由后续通知覆盖）。
        const entry = this.activeSessions.get(parentSessionId)
        if (!entry) return
        void entry.session.sendCustomMessage(message, options).catch((err) => {
          console.error('[subagent] parent sendCustomMessage failed:', err)
        })
      },
      isCompacting: () => this.activeSessions.get(parentSessionId)?.session.isCompacting ?? true,
      hasPendingCompactionWork: () => {
        const entry = this.activeSessions.get(parentSessionId)
        if (!entry) return true
        return Boolean(
          entry.pendingManualCompact ||
          (entry.pendingCompactionPrompts?.length ?? 0) > 0 ||
          entry.compactionPromptsDraining
        )
      }
    }
  }

  /**
   * worker-changed 广播 + 集成侧维护钩子：
   * ① 内核释放 worker 会话（retention sweep / 销毁级联）后，集成侧条目补记清理——
   *    pi 会话 dispose 内核已做，这里只摘 activeSessions/索引；
   * ② 渲染层按 parentSessionId 路由订阅。
   * usage 心跳内核侧已 1s 节流（emitUsageThrottled），此处直接转发不再叠加节流。
   */
  private handleWorkerChanged(payload: WorkerChangedPayload): void {
    if (payload.worker.sessionReleased || payload.kind === 'removed') {
      this.cleanupWorkerSessionEntry(payload.worker.id, payload.worker.workerSessionId)
    }
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:worker-changed', payload)
    }
  }

  /** 摘除 worker 会话的集成侧簿记（不重复 dispose——pi 会话生命周期归内核）。
   *  定位顺序：① payload 快照里的 workerSessionId（'removed' 时会话仍挂在记录上）；
   *  ② workerIdToSessionId 反查（retention sweep 释放后快照已丢 session 引用）；
   *  ③ activeSessions 按 workerOwned 扫描兜底（前两者的时序竞争安全网）。 */
  private cleanupWorkerSessionEntry(workerId: string, workerSessionIdHint?: string): void {
    const candidates = new Set<string>()
    if (workerSessionIdHint) candidates.add(workerSessionIdHint)
    const mapped = this.workerIdToSessionId.get(workerId)
    if (mapped) candidates.add(mapped)
    for (const [id, entry] of this.activeSessions.entries()) {
      if (entry.workerOwned?.workerId === workerId) candidates.add(id)
    }
    this.workerIdToSessionId.delete(workerId)
    for (const workerSessionId of candidates) {
      const entry = this.activeSessions.get(workerSessionId)
      if (!entry) continue
      this.clearPendingMessageUpdate(workerSessionId)
      this.writes.endScan(entry.scanWindow)
      this.writes.cancelSession(workerSessionId)
      // pi dispose 不会关闭 MCP transport，需在释放 worker 前显式关闭。
      void closeMcpTransports(workerSessionId)
      try {
        entry.unsubscribe()
      } catch {
        // intentionally ignored
      }
      this.activeSessions.delete(workerSessionId)
    }
  }

  /**
   * SubagentHostApi 适配：内核接口（同步 abort/spawn 形态 resume、无 transcript）
   * 与占位契约（async/独立 resume/含 transcript）之间的桥。失败语义统一 throw——
   * IPC handler 的 try/catch 转成 { success:false, error } 呈现给用户。
   */
  private createSubagentHostAdapter(): SubagentHostApi {
    const service = this.subagentService
    return {
      listWorkers: (parentSessionId) =>
        Promise.resolve(service.listByParent(parentSessionId).map((entry) => service.toRecord(entry))),
      getWorkerTranscript: (workerId) => this.loadWorkerTranscript(workerId),
      steerWorker: async (workerId, message, source) => {
        const result = await service.steerWorker(workerId, message, source)
        if (!result.ok) throw new Error(result.text)
      },
      abortWorker: (workerId) => {
        if (!service.getWorker(workerId)) throw new Error(`找不到 Worker：${workerId}`)
        service.abortWorker(workerId)
        return Promise.resolve()
      },
      resumeWorker: (workerId, prompt) => {
        const entry = service.getWorker(workerId)
        if (!entry) throw new Error(`找不到 Worker：${workerId}`)
        // 用户经 UI 续跑（回答 ask_parent 等）按后台语义执行：
        // 完成时父会话收到通知并整合答案——用户不是收集载体。
        const outcome = service.spawnWorker({
          parentSessionId: entry.parentSessionId,
          workerType: entry.type,
          prompt,
          resumeWorkerId: workerId,
          runInBackground: true
        })
        if (outcome.error) throw new Error(outcome.error)
        return Promise.resolve({ workerId: outcome.workerId, status: outcome.status, notes: outcome.notes })
      }
    }
  }

  /**
   * Worker 生命周期累计变更文件数（跨回合去重并集大小）。
   * 内核在 finishRun 时快照；仅活会话有账（文件变更簿记本就只挂在内存条目上，
   * 释放/淘汰后不再增长，快照值已在此前固化）。
   */
  private workerFilesChangedCount(workerId: string): number | undefined {
    const candidates = new Set<string>()
    const mapped = this.workerIdToSessionId.get(workerId)
    if (mapped) candidates.add(mapped)
    for (const [id, entry] of this.activeSessions.entries()) {
      if (entry.workerOwned?.workerId === workerId) candidates.add(id)
    }
    let count: number | undefined
    for (const id of candidates) {
      const size = this.activeSessions.get(id)?.filesChangedPaths?.size
      if (size !== undefined && (count === undefined || size > count)) count = size
    }
    return count
  }

  /**
   * 终局文件计数必须等 pendingFileChangePersist 落账；同步读取会漏掉
   * 快速结束 worker 的末轮变更。两遍读取防链在 await 期间被重置，
   * 1500ms 超时兜底，计数缺位优于终局悬挂。
   */
  private async waitWorkerFilesChanged(workerId: string): Promise<number | undefined> {
    const candidates = new Set<string>()
    const mapped = this.workerIdToSessionId.get(workerId)
    if (mapped) candidates.add(mapped)
    for (const [id, entry] of this.activeSessions.entries()) {
      if (entry.workerOwned?.workerId === workerId) candidates.add(id)
    }
    const settle = async (sessionId: string): Promise<void> => {
      for (let pass = 0; pass < 2; pass++) {
        const pending = this.activeSessions.get(sessionId)?.pendingFileChangePersist
        if (!pending) return
        await Promise.race([pending.catch(() => undefined), new Promise<void>((r) => setTimeout(r, 1500))])
      }
    }
    await Promise.all([...candidates].map((id) => settle(id)))
    return this.workerFilesChangedCount(workerId)
  }

  /**
   * Worker transcript 加载，与 sanitizeMessagesForDisplay 同构。
   * 活会话走内存（agent.state.messages）；已释放会话从 outputFile 磁盘只读解析。
   * 内核不做跨重启映射持久化——注册表丢失即 404，UI 隐藏查看入口。
   */
  private async loadWorkerTranscript(workerId: string): Promise<unknown[]> {
    const workerEntry = this.subagentService.getWorker(workerId)
    if (!workerEntry) throw new Error(`找不到 Worker：${workerId}`)

    const liveHandle = workerEntry.session
    if (liveHandle && !workerEntry.sessionReleased) {
      const active = this.activeSessions.get(liveHandle.workerSessionId)
      if (active) return this.sanitizeMessagesForDisplay(active)
    }

    const outputFile = workerEntry.outputFile
    if (!outputFile || !existsSync(outputFile)) {
      throw new Error(`Worker ${workerId} 的过程记录不可用（会话未落盘或已清理）`)
    }
    const { SessionManager } = await this.getPi()
    const manager = SessionManager.open(outputFile, this.sessionsDir, undefined, this.sessionAssets.imageCodec())
    const entries = manager.buildContextEntries()
    // 只取 message 条目。磁盘 custom_message（worker 通报/预算警告等）不重建——
    // 渲染层 convertPiMessages 硬过滤非 user/assistant 角色，role:'custom' 永远
    // 到不了渲染层，重建是死代码。
    return entries
      .filter((entry) => entry.type === 'message')
      .map((entry) => {
        return (entry as { message: unknown }).message
      })
  }

  /**
   * 父会话三工具（subagent/worker_result/worker_steer）工厂：
   * 按 sessionId 闭包绑定派发委托——工具 execute 在 pi 并行工具管线内运行，
   * 前台等待可以交还给后台通知通道，让父 Agent 先处理用户的插入消息。
   */
  private async createParentWorkerToolSet(parentSessionId: string): Promise<unknown[]> {
    const service = this.subagentService
    const tools = await createParentWorkerTools({
      quotaSummary: () => service.quotaSummaryText(),
      spawn: (params) => service.spawnWorker({ ...params, parentSessionId }),
      waitForResult: (workerId, signal) => {
        // 并行工具可能在用户消息入队后才获批并启动，也要交还当前工具回合。
        if (this.activeSessions.get(parentSessionId)?.session.getSteeringMessages().length) {
          service.continueForegroundWorkersInBackground(parentSessionId)
        }
        return service.waitForResult(workerId, signal)
      },
      getResult: (workerId) => service.getResult(workerId),
      steer: (workerId, message) => service.steerWorker(workerId, message, 'agent'),
      listModels: (params) => this.describeAvailableModels(parentSessionId, params)
    })
    return tools as unknown[]
  }

  // 会话/面板级配置持久化：按 会话级 → 面板级 → 旧全局 回落，
  // 迁移期仍写入旧全局键，保证老会话可恢复。
  private readScoped<T>(
    key: 'currentSessionId' | 'permissionMode' | 'providerId' | 'modelId' | 'thinkingLevel',
    sessionId?: string,
    ownerId?: string
  ): T | undefined {
    if (sessionId) {
      const scoped = this.store.get(`agent_session_prefs.${sessionId}.${key}`)
      if (scoped !== undefined) return scoped as T
    }
    if (ownerId) {
      const scoped = this.store.get(`agent_pane_prefs.${ownerId}.${key}`)
      if (scoped !== undefined) return scoped as T
    }
    return undefined
  }

  private writeSessionPref(key: 'currentSessionId' | 'permissionMode' | 'providerId' | 'modelId' | 'thinkingLevel', sessionId: string, value: unknown): void {
    this.store.set(`agent_session_prefs.${sessionId}.${key}`, value)
  }

  /** ownerId 存在写面板级并写会话级；两者都缺失时仅内存生效、不落盘。
   *  旧全局键（agent_permission_mode 等）不携带归属信息，写入会跨面板互相污染，
   *  因此彻底切断写入路径；存量旧全局值仅由读取侧作为面板隔离前的最后兜底
   *  （resolvePermissionMode / resolveThinkingLevel / getActiveModelObject 的只读回落）。 */
  private writeConfigPref(
    key: 'permissionMode' | 'providerId' | 'modelId' | 'thinkingLevel',
    value: unknown,
    sessionId?: string,
    ownerId?: string
  ): void {
    if (sessionId) this.writeSessionPref(key, sessionId, value)
    if (ownerId) {
      this.store.set(`agent_pane_prefs.${ownerId}.${key}`, value)
    }
  }

  private writeCurrentSession(sessionId: string, ownerId?: string): void {
    if (ownerId) {
      this.store.set(`agent_pane_prefs.${ownerId}.currentSessionId`, sessionId)
      return
    }
    this.store.set('agent_current_session', sessionId)
  }

  /** 读取 thinking level：会话级 → 面板级 → 旧全局 → 默认。 */
  private resolveThinkingLevel(sessionId?: string, ownerId?: string): ThinkingLevel {
    const scoped = this.readScoped<string>('thinkingLevel', sessionId, ownerId)
    const legacy = scoped ?? (this.store.get('agent_thinking_level') as string | undefined)
    const levels: AgentThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    return typeof legacy === 'string' && levels.includes(legacy as AgentThinkingLevel)
      ? (legacy as ThinkingLevel)
      : 'medium'
  }

  private resolvePermissionMode(sessionId?: string, ownerId?: string): PermissionMode {
    const scoped = this.readScoped<string>('permissionMode', sessionId, ownerId)
    const stored = scoped ?? (this.store.get('agent_permission_mode') as string | undefined)
    if (typeof stored !== 'string') return 'auto'
    return parseMode(stored)
  }

  private readonly writes = new AgentWriteCoordinator()

  private reportWaiting(sessionId: string, active: ActiveSessionEntry, id: string, name: string, waiting: boolean): void {
    active.waitingWrites ??= new Map()
    if (waiting) active.waitingWrites.set(id, name)
    else active.waitingWrites.delete(id)
    const toolName = active.waitingWrites.values().next().value
    const wc = this.getWebContents()
    if (!wc || wc.isDestroyed()) return
    try {
      wc.send('agent:workspace-lease', {
        sessionId, cwd: active.cwd, status: toolName ? 'waiting' : 'acquired', toolName
      })
    } catch {
      // 关闭窗口时通知可能失败，不影响资源交接。
    }
  }

  private async prepareWrite(
    cwd: string, tool: string, args: Record<string, unknown>, shell?: ShellWrites
  ): Promise<PreparedWrite> {
    let paths: string[] = []
    if (tool === 'write_memory') {
      paths = [args.target === 'global' ? join(this.agentDir, 'MEMORY.md')
        : join(args.target === 'rules' ? this.agentDir : cwd, 'AGENTS.md')]
      if (args.target === 'project' && typeof args.key === 'string' && /^[a-z0-9-]{1,64}$/.test(args.key)) {
        paths.push(join(cwd, '.multideck', 'memory', args.key + '.md'))
      }
    } else if (SHELL_TOOLS.has(tool)) {
      paths = (shell?.files ?? []).map(path => absoluteToolPath(cwd, path))
    } else {
      const raw = args.path ?? args.filePath ?? args.file_path
      if (typeof raw === 'string' && raw) {
        const path = raw.replace(/^@/, '').replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, ' ')
        paths.push(absoluteToolPath(cwd, path))
      }
    }
    const files = await Promise.all([...new Set(paths)].map(async path => {
      const [key, revision] = await Promise.all([resourceKey(path), fileRevision(path)])
      return { path, key, revision }
    }))
    const gitKeys = await Promise.all((shell?.gitDirs ?? []).map(dir => gitResource(absoluteToolPath(cwd, dir))))
    const writeHash = tool === 'write' && typeof args.content === 'string'
      ? createHash('sha1').update(args.content).digest('hex') : undefined
    return { files, gitKeys, writeHash, scan: SHELL_TOOLS.has(tool) && !shell?.complete }
  }

  private async executeTrackedTool<T extends { isError?: boolean }>(
    sessionId: string, active: ActiveSessionEntry, id: string, name: string,
    plan: PreparedWrite, signal: AbortSignal | undefined, execute: () => Promise<T>
  ): Promise<T> {
    const { files, gitKeys, scan } = plan
    const { cwd } = active
    const revisions = active.fileRevisions ??= new Map<string, string>()
    if (name === 'read') {
      const result = await execute()
      if (!result.isError) for (const file of files) revisions.set(file.key, file.revision)
      return result
    }
    const keys = [...files.map(file => file.key), ...gitKeys]
    return this.writes.run(sessionId, keys, signal,
      waiting => this.reportWaiting(sessionId, active, id, name, waiting), async () => {
        if (this.activeSessions.get(sessionId) !== active) throw new Error('会话已结束')
        const tfc = this.ensureTurnFileChangeState(active)
        if (scan) {
          // 同批并发 Shell 共用一次扫描；不让第二条命令在基线完成前先落盘。
          if (!active.shellScan) {
            active.scanWindow = this.writes.beginScan(cwd, sessionId)
            active.preShellScanStartedAt = Date.now()
            active.shellScan = active.scanWindow.ambiguous
              ? Promise.resolve(null) : scanWorkspaceMetadata(cwd, { signal })
          }
          active.preShellWorkspaceSnapshot = await active.shellScan
          active.shellWriteExecuted = true
        }
        const tracked = name === 'write_memory' ? [] : files.filter(file =>
          !SHELL_TOOLS.has(name) || canTrackShellFile(cwd, file.path))
        const captures = await Promise.all(tracked.map(async file => ({
          norm: normalizeTrackedFilePath(cwd, file.path),
          before: await captureBaselineWithContent(file.path),
          capturedAt: Date.now()
        })))
        for (const file of files) {
          const current = await fileRevision(file.path)
          const expected = revisions.get(file.key) ?? file.revision
          if (name !== 'write_memory' && current !== expected) {
            throw new Error(`文件已被修改，请重新读取后再写入：${basename(file.path)}`)
          }
        }
        signal?.throwIfAborted()
        // 工具开始时登记，等待中的调用如果被取消不会污染其他扫描窗口。
        this.writes.exclude(files.flatMap(file => [file.key, pathKey(file.path)]), sessionId)
        const result = await execute()
        if (result.isError && !SHELL_TOOLS.has(name)) return result
        for (const file of files) revisions.set(file.key, await fileRevision(file.path))
        // 锁内记录实际结果，防止后一位写者的内容被当成本次写入的撤销目标。
        for (const { norm, before, capturedAt } of captures) {
          const target = await this.captureFileSnapshot(norm.absPath)
          if (before.snapshot.sha1 === target.sha1) continue
          // 无法预判路径的外部脚本可绕过文件队列，不能把其结果登记为本次 write。
          if (plan.writeHash && target.sha1 !== plan.writeHash) continue
          const display = active.fileChangeKeyMap?.get(norm.key) ?? norm.displayPath
          const previous = tfc.target[display]
          if (!tfc.baseline[display] || (previous && previous.sha1 !== before.snapshot.sha1)) {
            // 重新读取并接受其他写者的新版本后，撤销基线也必须从这个版本开始。
            active.fileChangeKeyMap?.set(norm.key, display)
            tfc.baseline[display] = before.snapshot
            active.baselineContents?.set(display, before.content)
            active.baselineCapturedAt?.set(display, capturedAt)
            tfc.files = tfc.files.filter(entry => entry.path !== display)
            tfc.files.push({
              path: display, name: norm.name, isNew: before.snapshot.sha1 === null,
              ...(before.tooLarge ? { noBaselineBlob: true } : {}), added: 0, deleted: 0
            })
            notifyDiffReviewBaselineCapture(cwd, norm, before.content, sessionId)
          }
          tfc.target[display] = target
        }
        return result
      })
  }

  // 跨会话文件写入时间线（回滚阻断用）：按 absKey 记录最近写入者；
  // 内存级、有界（2000 键 × 32 条），重启丢失后由内容校验兜底。
  private workspaceWriteTimeline = new Map<string, Array<{ sessionId: string; at: number; sha1: string | null }>>()

  private recordWorkspaceWrites(sessionId: string, cwd: string, paths: Array<{ path: string; sha1: string | null }>): void {
    const resolvedCwd = resolve(cwd)
    const now = Date.now()
    for (const item of paths) {
      const abs = resolveTrackedAbsolutePath(resolvedCwd, item.path)
      const posix = abs.replace(/\\/g, '/')
      const key = process.platform === 'win32' ? posix.toLowerCase() : posix
      let list = this.workspaceWriteTimeline.get(key)
      if (!list) {
        list = []
        this.workspaceWriteTimeline.set(key, list)
      }
      // 同会话同 sha 的连续重复记录折叠，保留时间线紧凑
      const last = list[list.length - 1]
      if (!last || last.sha1 !== item.sha1 || last.sessionId !== sessionId) {
        list.push({ sessionId, at: now, sha1: item.sha1 })
      } else {
        last.at = now
      }
      if (list.length > 32) list.splice(0, list.length - 32)
      if (this.workspaceWriteTimeline.size > 2000) {
        const oldest = this.workspaceWriteTimeline.keys().next().value
        if (oldest !== undefined) this.workspaceWriteTimeline.delete(oldest)
      }
    }
  }

  /**
   * 回滚前跨会话冲突检查：目标文件在本回合定稿（referenceAt）之后被其他会话
   * 写入过，且最新外部写入结果与当前文件内容不一致时，阻断静态覆盖。
   * 返回冲突文件清单（displayPath）；空数组表示无阻断。
   */
  private findForeignWriteConflicts(
    sessionId: string,
    cwd: string,
    referenceAt: number,
    files: Array<{ path: string; abs: string; currentSha1: string | null }>
  ): string[] {
    const resolvedCwd = resolve(cwd)
    const conflicts: string[] = []
    for (const file of files) {
      const abs = resolveTrackedAbsolutePath(resolvedCwd, file.path)
      const posix = abs.replace(/\\/g, '/')
      const key = process.platform === 'win32' ? posix.toLowerCase() : posix
      const list = this.workspaceWriteTimeline.get(key)
      if (!list) continue
      // 从最新往回找：参考时间之后、由其他会话写入的记录
      for (let i = list.length - 1; i >= 0; i--) {
        const entry = list[i]
        if (entry.at <= referenceAt) break
        if (entry.sessionId === sessionId) continue
        // 外部写入产物的 sha 与当前文件一致：说明那次外部写入就是现状，
        // 现状不匹配 target 时已被内容校验拦截；sha 一致且内容校验通过
        // （即外部写回等于 target）时不构成额外破坏，跳过。
        if (entry.sha1 !== null && entry.sha1 === file.currentSha1) break
        conflicts.push(file.path)
        break
      }
    }
    return conflicts
  }

  constructor(
    private store: Store<Record<string, unknown>>,
    private getWebContents: () => WebContents | null
  ) {
    const isDev = basename(store.path).includes('-dev')
    const baseDir = join(dirname(store.path), 'history', ...(isDev ? ['dev'] : []))
    this.sessionsDir = join(baseDir, 'agent-sessions')
    this.sessionAssets = new AgentSessionAssets(this.sessionsDir)
    // Agent config lives in the app's own data directory (multideck/agent/),
    // not pi's default ~/.pi/agent — keeps credentials, models, settings and
    // global skills self-contained. `agentDir/skills`
    // is the global-skills root pi's loader scans automatically.
    this.agentDir = join(dirname(store.path), 'agent')
    // Optional extra global-skill roots the user can opt into. Presets follow
    // common agent-skill conventions; any custom absolute path is allowed.
    this.skillDirCandidates = [
      join(this.agentDir, 'skills'),
      join(homedir(), '.agents', 'skills'),
      join(homedir(), '.claude', 'skills'),
      join(homedir(), '.pi', 'agent', 'skills')
    ]

    this.permissionEngine = new PermissionEngine(
      store,
      (req: ApprovalRequest) => {
        this.sendApprovalRequest(req)
        this.maybeNotifyApprovalRequired(req)
      },
      async () => {
        // Adapter for the AST helper: reuse pi's own shell detector and
        // translate {shell,args} → {exe,args}.
        await this.resolveShellConfigForPrompt()
        const cfg = this.piShellConfig
        // Fall back to the Windows-bundled powershell.exe when pi's detector
        // fails (no pwsh on PATH, dev env quirk) — AST helper must not die
        // just because the optional shell was undetected.
        const shell =
          cfg?.shell ||
          (process.platform === 'win32'
            ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
            : '/bin/sh')
        const args =
          cfg?.args ??
          (process.platform === 'win32'
            ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']
            : ['-c'])
        if (!shell) throw new Error('shell unavailable')
        return { exe: shell, args }
      },
      [
        join(this.agentDir, 'auth.json'),
        join(this.agentDir, 'models.json'),
        this.store.path,
        join(dirname(this.store.path), 'Partitions')
      ],
      (event: ApprovalSettledEvent) => {
        this.sendApprovalSettled(event)
      }
    )
    this.authController = new ProviderAuthController(
      () => this.modelRuntime,
      (operation: AgentAuthOperation) => this.handleAuthOperationChanged(operation),
      (url) => shell.openExternal(url)
    )
    this.catalogEnricher = new ModelCatalogEnricher(this.agentDir)
    this.quotaService = new ProviderQuotaService(
      this.agentDir,
      () => this.modelRuntime,
      (quota) => this.sendProviderQuotaUpdated(quota)
    )
    this.connectivityService = new ModelConnectivityService({
      findModel: (providerId, modelId) =>
        this.modelRegistry?.find(providerId, modelId) as Model<Api> | undefined,
      hasConfiguredAuth: (model) => this.modelRegistry?.hasConfiguredAuth(model) ?? false,
      getApiKeyAndHeaders: (model) =>
        this.modelRegistry
          ? this.modelRegistry.getApiKeyAndHeaders(model)
          : Promise.resolve({ ok: false, error: '模型目录尚未就绪' }),
      resolveThinkingLevel: (model) => this.resolveThinkingLevelForModel(model, null, 'off'),
      streamSimple: (model, context, options) => {
        if (!this.modelRegistry) throw new Error('模型目录尚未就绪')
        return this.modelRegistry.streamSimple(model, context, options)
      },
      onEvent: (event) => this.sendModelConnectivityUpdated(event)
    })
    this.mcpConfigService = new McpConfigService(this.agentDir, store)

    // ---- SubagentService（Worker 内核）接线 ----
    this.migrateWorkerConcurrencyConfig()
    // deps 全部闭包懒取 this 状态：构造时 modelRuntime 尚未初始化，
    // 派发路径（assembleChild）触发时 init 必然已完成（newSession 前置保证）。
    this.subagentService = new SubagentService({
      assembleChild: (params) => this.assembleWorkerChild(params),
      getParentHandle: (parentSessionId) => this.buildParentHandle(parentSessionId),
      emitChanged: (payload) => this.handleWorkerChanged(payload),
      // 全局执行槽位（前后台合计）：config 键沿用 agent_worker_max_concurrent，
      // 不设 UI；非法值回落默认值，并夹紧到 1-16 的合理区间。
      maxConcurrent: (() => {
        const raw = Number(this.store.get('agent_worker_max_concurrent'))
        if (!Number.isFinite(raw) || raw < 1) return undefined
        return Math.min(16, Math.max(1, Math.floor(raw)))
      })(),
      getWorkerFilesChanged: (workerId) => this.workerFilesChangedCount(workerId),
      waitWorkerFilesChanged: (workerId) => this.waitWorkerFilesChanged(workerId),
      cancelWorkerApprovals: (workerId) => this.permissionEngine.cancelPendingApprovalsForWorker(workerId)
    })
    this.setSubagentHost(this.createSubagentHostAdapter())
    // 接线完成即启用 Worker 会话的列表过滤——此后 worker_origin
    // 会话不再出现在 HistoryDrawer。
    this.setWorkerSessionsHidden(true)
    this.migrateInvertedSessionPrefs()
  }

  /**
   * agent_worker_max_concurrent 旧语义只限制后台并发；新语义是前后台共享的
   * 全局执行槽位。首次升级按旧值 +2 迁移，避免已有用户的后台容量缩水；迁移后
   * 用户显式写入的值一律按新语义解释，不再重复加码。
   */
  private migrateWorkerConcurrencyConfig(): void {
    const FLAG = 'agent_worker_concurrency_total_migrated_v1'
    try {
      if (this.store.get(FLAG) === true) return
      const raw = this.store.get('agent_worker_max_concurrent')
      if (raw !== undefined) {
        const value = Number(raw)
        if (Number.isFinite(value) && value >= 1) {
          this.store.set('agent_worker_max_concurrent', Math.min(16, Math.max(1, Math.floor(value) + 2)))
        }
      }
      this.store.set(FLAG, true)
    } catch {
      // 配置迁移失败不阻断服务启动：读取侧仍会做合法值回落与夹紧。
    }
  }

  /**
   * 一次性迁移：回收 writeSessionPref 参数倒置（(key, value, sessionId) 误序）
   * 在 agent_session_prefs 中制造的污染数据。倒置写入的结构是
   * `<偏好值>.<prefKey> = <会话UUID>`——外层键才是用户当时的真实偏好值，
   * 叶子 UUID 才是会话 id，因此扁平垃圾键可以无损回填（仅当目标 UUID 尚缺该键时）：
   *   "bypass" => { permissionMode: "01a2430b-..." }  ⇒  01a2430b.permissionMode = 'bypass'
   * 回填后删除垃圾键。嵌套垃圾（modelId 含 `.` 被 electron-store 点号路径拆出的
   * 多层结构）无法可靠还原，直接删除。合法的 UUID 键一律不动（含 readonly 残留值）。
   */
  private migrateInvertedSessionPrefs(): void {
    const FLAG = 'agent_session_prefs_inversion_migrated_v1'
    try {
      if (this.store.get(FLAG) === true) return
      const raw = this.store.get('agent_session_prefs')
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        this.store.set(FLAG, true)
        return
      }
      const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      const PERMISSION_VALUES = new Set(['auto', 'bypass', 'readonly', 'default', 'full', 'restricted'])
      const THINKING_VALUES = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
      const isValidPrefValue = (prefKey: string, outerKey: string): boolean => {
        if (!outerKey || /\s/.test(outerKey) || outerKey.includes('.')) return false
        if (prefKey === 'permissionMode') return PERMISSION_VALUES.has(outerKey)
        if (prefKey === 'thinkingLevel') return THINKING_VALUES.has(outerKey)
        // providerId/modelId 是自由文本（如 magpie、workbuddy/deepseek-v4.1-flash），
        // 只排除空白与点号（点号键会被拆成嵌套结构，不可能以扁平形态出现）。
        return true
      }
      const prefs = raw as Record<string, unknown>
      let restored = 0
      let dropped = 0
      for (const [outerKey, entry] of Object.entries(prefs)) {
        if (UUID_RX.test(outerKey)) continue
        if (
          entry &&
          typeof entry === 'object' &&
          !Array.isArray(entry) &&
          Object.keys(entry as Record<string, unknown>).length === 1
        ) {
          const [prefKey, leaf] = Object.entries(entry as Record<string, unknown>)[0]
          if (
            ['permissionMode', 'thinkingLevel', 'providerId', 'modelId'].includes(prefKey) &&
            typeof leaf === 'string' &&
            UUID_RX.test(leaf) &&
            isValidPrefValue(prefKey, outerKey) &&
            this.store.get(`agent_session_prefs.${leaf}.${prefKey}`) === undefined
          ) {
            this.store.set(`agent_session_prefs.${leaf}.${prefKey}`, outerKey)
            restored++
          } else {
            dropped++
          }
        } else {
          dropped++
        }
        this.store.delete(`agent_session_prefs.${outerKey}`)
      }
      if (restored > 0 || dropped > 0) {
        console.log(`[agent] session prefs inversion migration: restored=${restored} dropped=${dropped}`)
      }
      this.store.set(FLAG, true)
    } catch (err) {
      // 迁移失败不阻断启动；未设置完成标记时下次启动重试（回填/删除均幂等）。
      console.error('[agent] session prefs inversion migration failed:', err)
    }
  }

  private async getPi(): Promise<PiModule> {
    if (!this.pi) {
      const mod = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
        '@earendil-works/pi-coding-agent'
      )
      this.pi = {
        createAgentSession: mod.createAgentSession,
        createMcpExtension: mod.createMcpExtension,
        createToolSearchExtension: mod.createToolSearchExtension,
        ModelRegistry: mod.ModelRegistry,
        ModelRuntime: mod.ModelRuntime,
        SessionManager: mod.SessionManager,
        SettingsManager: mod.SettingsManager
      }
    }
    return this.pi
  }

  private compressionDir(): string {
    return join(this.agentDir, 'compression')
  }

  /**
   * 绑定 MCP 扩展。print 模式把内核启动/重连诊断转成可桥接的 notify；
   * 绑定失败只禁用本会话的 MCP，不阻断会话创建。
   */
  private async bindMcpExtensions(sessionId: string, session: AgentSession): Promise<void> {
    try {
      const mcpService = this.mcpConfigService
      const uiContext = {
        select: async () => undefined,
        confirm: async () => false,
        input: async () => undefined,
        notify: (message: string, type?: 'info' | 'warning' | 'error') => {
          if (!isMcpNotification(message)) {
            console.log(`[ext-notify] ${type ?? 'info'}: ${message}`)
            return
          }
          mcpService.recordNotification(normalizeMcpNotification(message, type ?? 'info', sessionId))
        },
        onTerminalInput: () => () => undefined,
        setStatus: () => undefined,
        setWorkingMessage: () => undefined,
        setWorkingVisible: () => undefined,
        setWorkingIndicator: () => undefined,
        setHiddenThinkingLabel: () => undefined,
        setWidget: () => undefined,
        setFooter: () => undefined,
        setHeader: () => undefined,
        setTitle: () => undefined,
        custom: async () => undefined,
        pasteToEditor: () => undefined,
        setEditorText: () => undefined,
        getEditorText: () => '',
        editor: async () => undefined,
        addAutocompleteProvider: () => undefined,
        setEditorComponent: () => undefined,
        getEditorComponent: () => undefined
      }
      await session.bindExtensions({ uiContext: uiContext as never, mode: 'print' })
    } catch (err) {
      console.error('[mcp] bindExtensions failed, MCP disabled for this session:', err)
    }
  }

  /** 单点构建会话扩展；MCP 未就绪时仅跳过 MCP，其余扩展照常工作。 */
  private async buildSessionExtensions(sessionId: string, cwd: string) {
    const cfg = this.getCompressionConfig()

    // MCP/tool-search 工厂（可选，桥接失败时为空数组）。
    // 顺序约束：写 systemPromptOptions.sections 的扩展（MCP 的 <mcp_servers>、
    // deferredToolsCatalog 的 <deferred_tools>）必须全部排在 system-prompt-trim
    // 之前——trim 把渲染结果冻结为 forceSystemPrompt，排在它之后的 sections
    // 写入永远不会进入模型可见的提示词（死信）。因此数组按三段显式组装：
    // [pre-trim sections 写入者] + [trim] + [其余 hidden-message 扩展]。
    let mcpFactories: InlineExtension[] = []
    if (!this.mcpBridgeError) {
      try {
        const [bridge, pi] = await Promise.all([ensureMcpKernelBridge(), this.getPi()])
        const agentDir = this.agentDir
        const mcpService = this.mcpConfigService
        mcpFactories = [
          pi.createMcpExtension({
            // 归一化配置并回报快照；安全边界见 loadNormalizedMcpConfig。
            loadConfig: () => {
              const normalized = loadNormalizedMcpConfig(bridge, agentDir, cwd)
              mcpService.recordSnapshot({
                serverNames: normalized.servers.map((entry) => entry.name),
                adjustedServers: normalized.adjustedServers,
                errors: normalized.errors
              })
              // 桥接层的手工收窄类型与内核完整类型在 auth.provider 可空上有差异，
              // 运行时对象完全一致——深导入边界按设计以 never 收窄。
              return normalized as never
            },
            logPath: mcpLogPath(agentDir),
            // transport 登记到会话，dispose 前统一关闭。
            createTransport: createRegisteredTransportFactory(bridge, sessionId) as never,
            openUrl: (url: string) => {
              void shell.openExternal(url)
            }
          }) as InlineExtension,
          pi.createToolSearchExtension() as InlineExtension
        ]
      } catch (err) {
        console.error('[mcp] session extension build failed, MCP disabled for this session:', err)
      }
    }

    const factories = [
      createContextCompressionExtension(cfg, this.compressionDir()),
      // 目录必须在 trim 之前注册：trim 将渲染结果冻结为 forceSystemPrompt，
      // 排在 trim 之后的 sections 写入永远不会进入模型可见的提示词。
      createDeferredToolsCatalogExtension(),
      ...mcpFactories,
      createSystemPromptTrimExtension(),
      createWorkbenchContextExtension({
        consumePending: () => {
          const entry = this.activeSessions.get(sessionId)
          if (!entry) return undefined
          const pending = entry.pendingEditorContext
          entry.pendingEditorContext = undefined
          return pending
        },
        getLastInjected: () => this.activeSessions.get(sessionId)?.lastInjectedEditorContext,
        setLastInjected: (ctx) => {
          const entry = this.activeSessions.get(sessionId)
          if (entry) entry.lastInjectedEditorContext = ctx
        }
      }),
      // 记忆快照动态注入（docs/agent/agent-memory-design.md 通道三）：
      // 隐藏 custom message，内容寻址哈希刷新，压缩后重注。
      createMemorySnapshotExtension(this.agentDir, cwd, {
        getLastHash: () => this.activeSessions.get(sessionId)?.lastInjectedMemoryHash,
        setLastHash: (hash) => {
          const entry = this.activeSessions.get(sessionId)
          if (entry) entry.lastInjectedMemoryHash = hash
        }
      })
    ]

    return factories
  }

  private piShellConfig: { shell: string; args?: string[] } | null = null

  /**
   * Build a shell ToolDefinition whose exec goes through ShellTool so output
   * gets redacted before it reaches the model. `customTools` overrides the
   * built-in definition of the same name, so registering `powershell` here
   * replaces pi's default implementation while `tools`/`excludeTools` keep
   * the activation/exclusion shape unchanged.
   */
  private async shellCustomTool(cwd: string) {
    const mod = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
      '@earendil-works/pi-coding-agent'
    )
    const operations = ShellTool.createBashOperations(
      join(this.sessionsDir, 'shell-audit.log')
    )
    // 打包版注入 node 函数：skill 的 JS 脚本链（docx/pptx 等）依赖 node 命令，
    // 而普通用户机器没有 Node。Electron 本体在 ELECTRON_RUN_AS_NODE=1 下就是
    // 完整 Node 解释器，spawnHook 向每条 shell 命令前部注入函数定义——
    // @args 是 PowerShell 原生转发（不经 cmd 二次分词，含空格/&/引号的参数
    // 无损到达 argv），变量只存在于本次 -Command 进程作用域，绝不写进
    // 主进程 process.env（会被 Chromium 子进程继承导致应用退化）。
    // dev 用系统 node，不注入。
    const nodeHostExe = getBundledNodeHostExe()
    // multideck CLI 入口注入：dev 与打包统一——host 是 process.execPath（dev 下即
    // electron 二进制，同为 ELECTRON_RUN_AS_NODE 宿主），bundle 是 resources/cli/index.js
    // 或 out/cli/index.js。CLI 是应用内部能力的命令行形态，multi-ai-review 的
    // 扇出战法依赖 shell 里 multideck 可达；multideck-cli skill 文档不挂载给侧边
    // Agent（外部 agent 专属），但入口接线与文档归属是两件事。
    const cliBundle = getCliBundlePath()
    const multideckHostExe = cliBundle && existsSync(process.execPath) ? process.execPath : null
    const needsHook = nodeHostExe !== null || (multideckHostExe !== null && cliBundle !== null)
    const spawnHook = needsHook
      ? (context: { command: string; cwd: string; env: NodeJS.ProcessEnv }) => {
          const lines: string[] = []
          if (shellToolForPlatform() === 'powershell') {
            if (nodeHostExe) {
              const escapedExe = nodeHostExe.replace(/'/g, "''")
              lines.push(`function node { $env:ELECTRON_RUN_AS_NODE='1'; & '${escapedExe}' @args }`)
            }
            if (multideckHostExe && cliBundle) {
              const escapedExe = multideckHostExe.replace(/'/g, "''")
              const escapedBundle = cliBundle.replace(/'/g, "''")
              lines.push(`function multideck { $env:ELECTRON_RUN_AS_NODE='1'; & '${escapedExe}' '${escapedBundle}' @args }`)
            }
          } else {
            if (nodeHostExe) {
              const escapedExe = nodeHostExe.replace(/'/g, `'\\''`)
              lines.push(`node() { ELECTRON_RUN_AS_NODE=1 '${escapedExe}' "$@"; }`)
            }
            if (multideckHostExe && cliBundle) {
              const escapedExe = multideckHostExe.replace(/'/g, `'\\''`)
              const escapedBundle = cliBundle.replace(/'/g, `'\\''`)
              lines.push(`multideck() { ELECTRON_RUN_AS_NODE=1 '${escapedExe}' '${escapedBundle}' "$@"; }`)
            }
          }
          if (lines.length === 0) return context
          return { ...context, command: lines.join('\n') + '\n' + context.command }
        }
      : undefined
    // createPowerShellToolDefinition returns a ToolDefinition specialized to the
    // shell schema; customTools expects the wider ToolDefinition<TSchema>, so
    // widen via `unknown`. Runtime behavior is unaffected.
    const definition = shellToolForPlatform() === 'powershell'
      ? mod.createPowerShellToolDefinition(cwd, { operations, spawnHook })
      : mod.createBashToolDefinition(cwd, { operations, spawnHook })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return definition as any
  }

  private async resolveShellConfigForPrompt(): Promise<void> {
    if (this.piShellConfig !== null) return
    try {
      const mod = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
        '@earendil-works/pi-coding-agent'
      )
      this.piShellConfig =
        shellToolForPlatform() === 'powershell' ? mod.getPowerShellConfig() : mod.getShellConfig()
    } catch {
      this.piShellConfig = { shell: '' }
    }
  }

  private resolveShellExecutable(): string | undefined {
    const shell = this.piShellConfig?.shell
    return shell ? shell : undefined
  }

  public async init(): Promise<void> {
    await mkdir(this.sessionsDir, { recursive: true })
    void this.sessionAssets.purgeStaleStaging().catch(() => undefined)

    this.seedDefaultDisabledProviders()

    // MCP 桥接失败只禁用 MCP，不阻断 Agent 服务；错误留给设置页诊断。
    try {
      await this.mcpConfigService.init()
    } catch (err) {
      this.mcpBridgeError = err instanceof Error ? err.message : String(err)
      console.error('[mcp] kernel bridge init failed:', err)
    }

    // 权限注解从任一活跃会话的同名工具读取，信任状态取配置服务。
    registerMcpToolResolver((server, tool) => {
      const needle = `mcp__${server}__${tool}`.toLowerCase()
      for (const entry of this.activeSessions.values()) {
        try {
          const hit = entry.session.getAllTools().find((t) => t.name.toLowerCase() === needle)
          if (hit) {
            const annotations = hit.annotations as
              | { readOnlyHint?: boolean; destructiveHint?: boolean }
              | undefined
            return {
              readOnly: annotations?.readOnlyHint === true,
              destructive: annotations?.destructiveHint === true,
              trusted: this.mcpConfigService.isServerTrusted(server)
            }
          }
        } catch {
          // 会话已销毁等竞态：跳过该会话继续找
        }
      }
      return null
    })

    const { ModelRuntime, ModelRegistry } = await this.getPi()

    this.modelRuntime = await ModelRuntime.create({
      authPath: join(this.agentDir, 'auth.json'),
      modelsPath: join(this.agentDir, 'models.json')
    })
    this.modelRegistry = new ModelRegistry(this.modelRuntime)

    this.defaultBaseUrls.clear()
    for (const provider of this.modelRuntime.getProviders()) {
      if (provider.baseUrl) {
        this.defaultBaseUrls.set(provider.id, provider.baseUrl)
      }
    }
    this.defaultBaseUrls.set(MAGPIE_PROVIDER.providerId, MAGPIE_PROVIDER.baseUrl)

    await this.ensureMagpieProvider()

    await this.ensureWorkBuddyProviders()

    for (const spec of this.listCustomGateways()) {
      await this.registerCustomGateway(spec).catch(() => undefined)
    }
  }

  public listCustomGateways(): CustomGatewaySpec[] {
    const raw = this.store.get(CUSTOM_GATEWAYS_STORE_KEY)
    if (!Array.isArray(raw)) return []
    return raw
      .filter(
        (item): item is CustomGatewaySpec =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as CustomGatewaySpec).providerId === 'string' &&
          typeof (item as CustomGatewaySpec).baseUrl === 'string'
      )
      .map((item) => {
        if (item.apiKey) redactCredential(item.apiKey)
        return item
      })
  }

  private createCustomGateway(spec: CustomGatewaySpec): CustomGatewayProvider {
    return new CustomGatewayProvider({
      providerId: spec.providerId,
      name: spec.name || spec.providerId,
      baseUrl: spec.baseUrl,
      api: spec.api ?? 'openai-completions',
      apiKey: spec.apiKey
    })
  }

  /**
   * Register or update a user-supplied gateway. Persists the spec so
   * the provider comes back on next launch. If `apiKey` is omitted (`undefined`)
   * when updating an existing custom gateway, the existing stored key is preserved.
   */
  public async addCustomGateway(spec: CustomGatewaySpec): Promise<void> {
    const id = spec.providerId.trim()
    if (!id) throw new Error('providerId 不能为空')
    if (id === MAGPIE_PROVIDER.providerId) throw new Error('该 providerId 已被内置占用')
    const existingList = this.listCustomGateways()
    const previous = existingList.find((item) => item.providerId === id)
    if (!previous && this.modelRuntime?.getProvider(id)) {
      throw new Error(`供应商 ID "${id}" 与内置供应商冲突，请换一个 ID`)
    }
    const resolvedKey = spec.apiKey === undefined ? previous?.apiKey : spec.apiKey.trim() || undefined
    if (resolvedKey) redactCredential(resolvedKey)
    const nextSpec: CustomGatewaySpec = {
      providerId: id,
      name: spec.name.trim() || id,
      baseUrl: spec.baseUrl.trim(),
      apiKey: resolvedKey,
      api: spec.api ?? previous?.api ?? 'openai-completions',
      presetId: spec.presetId ?? previous?.presetId,
      balanceUrl: spec.balanceUrl === undefined ? previous?.balanceUrl : spec.balanceUrl.trim() || undefined,
      balancePath: spec.balancePath === undefined ? previous?.balancePath : spec.balancePath.trim() || undefined
    }
    const list = existingList.filter((item) => item.providerId !== id)
    list.push(nextSpec)
    this.store.set(CUSTOM_GATEWAYS_STORE_KEY, list)
    this.quotaService.invalidate(id)
    this.connectivityService.clearResults(id)
    this.providerCatalogRefreshStates.delete(id)
    await this.registerCustomGateway(nextSpec, { syncRemoteCatalog: true })
    this.sendRuntimeChanged('refresh')
  }

  public async removeCustomGateway(providerId: string): Promise<void> {
    const list = this.listCustomGateways().filter((item) => item.providerId !== providerId)
    this.store.set(CUSTOM_GATEWAYS_STORE_KEY, list)
    this.quotaService.invalidate(providerId)
    this.connectivityService.clearResults(providerId)
    this.providerCatalogRefreshStates.delete(providerId)
    try {
      this.modelRegistry?.unregisterProvider(providerId)
    } catch {
      // ignore if already removed
    }
    const disabled = this.getDisabledProviderIds()
    if (disabled.delete(providerId)) {
      this.store.set(DISABLED_PROVIDERS_STORE_KEY, [...disabled])
    }
    this.store.set(
      FAVORITE_MODELS_STORE_KEY,
      [...this.getFavoriteModelKeys()].filter((k) => !k.startsWith(`${providerId}:`))
    )
    this.store.set(
      RECENT_MODELS_STORE_KEY,
      this.getRecentModelKeys().filter((k) => !k.startsWith(`${providerId}:`))
    )
    this.sendRuntimeChanged('refresh')
  }

  public async testGatewayConnection(spec: {
    providerId?: string
    name?: string
    baseUrl: string
    apiKey?: string
    api?: CustomGatewaySpec['api']
    balanceUrl?: string
    balancePath?: string
  }): Promise<AgentGatewayTestResult> {
    const baseUrl = spec.baseUrl.trim()
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
      return {
        ok: false,
        modelCount: 0,
        enrichedCount: 0,
        sampleModels: [],
        error: 'Base URL 需要以 http:// 或 https:// 开头'
      }
    }
    const providerId = spec.providerId?.trim() || 'preview-gateway'
    const previous = this.listCustomGateways().find((item) => item.providerId === providerId)
    const effectiveKey = spec.apiKey === undefined ? previous?.apiKey : spec.apiKey.trim() || undefined
    if (effectiveKey) redactCredential(effectiveKey)

    const gateway = new CustomGatewayProvider({
      providerId,
      name: spec.name?.trim() || providerId,
      baseUrl,
      api: spec.api ?? 'openai-completions',
      apiKey: effectiveKey
    })

    try {
      const rawModels = await gateway.fetchModels()
      const { models, enrichedCount } = await this.catalogEnricher.enrichModels(rawModels, {
        syncRemote: true
      })

      let quota: AgentProviderQuota | undefined
      if (effectiveKey || spec.balanceUrl) {
        quota = await this.quotaService
          .fetchForProvider(
            {
              id: providerId,
              name: spec.name?.trim() || providerId,
              baseUrl,
              configured: true,
              isCustom: true,
              customSpec: {
                providerId,
                name: spec.name?.trim() || providerId,
                baseUrl,
                apiKey: effectiveKey,
                api: spec.api,
                balanceUrl: spec.balanceUrl,
                balancePath: spec.balancePath
              }
            },
            { force: true }
          )
          .catch(() => undefined)
      }

      return {
        ok: true,
        modelCount: models.length,
        enrichedCount,
        sampleModels: models.slice(0, 6).map((m) => m.id),
        quota
      }
    } catch (err) {
      const classified = classifyGatewayFetchError(err, baseUrl)
      return {
        ok: false,
        modelCount: 0,
        enrichedCount: 0,
        sampleModels: [],
        error: classified.message,
        hint: classified.hint
      }
    }
  }

  private async registerCustomGateway(
    spec: CustomGatewaySpec,
    options?: { syncRemoteCatalog?: boolean }
  ): Promise<void> {
    if (!this.modelRegistry || !this.modelRuntime) return
    const gateway = this.createCustomGateway(spec)
    const stored = await gateway.loadStoredModels(this.agentDir)
    const { models: enrichedStored } = await this.catalogEnricher.enrichModels(stored)
    const boundStored = gateway.rebindModelBaseUrls(enrichedStored)
    this.modelRegistry.registerProvider(spec.providerId, {
      name: spec.name || spec.providerId,
      baseUrl: gateway.registrationBaseUrl,
      apiKey: spec.apiKey ?? 'custom-gateway',
      api: gateway.api,
      models: boundStored
    })
    this.getProviderCatalogRefreshState(spec.providerId).signature = catalogSignature(boundStored)
    await this.modelRuntime.refresh({ allowNetwork: false, providers: [spec.providerId] })
    this.refreshActiveSessionModels(spec.providerId)
    void this.refreshProviderModels(spec.providerId, {
      mode: 'stale',
      syncRemoteCatalog: options?.syncRemoteCatalog
    }).catch(() => undefined)
  }

  private createMagpieGateway(): CustomGatewayProvider {
    return new CustomGatewayProvider({
      providerId: MAGPIE_PROVIDER.providerId,
      name: MAGPIE_PROVIDER.name,
      baseUrl: this.magpieBaseUrl,
      api: MAGPIE_PROVIDER.api,
      apiKey: MAGPIE_PROVIDER.apiKey
    })
  }

  private isCurrentGateway(provider: CustomGatewayProvider): boolean {
    if (provider.providerId === MAGPIE_PROVIDER.providerId) {
      return provider.configVersion === this.createMagpieGateway().configVersion
    }
    const spec = this.listCustomGateways().find((item) => item.providerId === provider.providerId)
    if (!spec) return false
    return provider.configVersion === this.createCustomGateway(spec).configVersion
  }

  private async ensureMagpieProvider(): Promise<void> {
    if (!this.modelRegistry || !this.modelRuntime) return
    const override = await this.readProviderBaseUrlOverride(MAGPIE_PROVIDER.providerId)
    this.magpieBaseUrl =
      override && /^https?:\/\//i.test(override) ? override : MAGPIE_PROVIDER.baseUrl
    await this.registerMagpieProvider()
  }

  private async registerMagpieProvider(): Promise<void> {
    if (!this.modelRegistry || !this.modelRuntime) return
    const provider = this.createMagpieGateway()
    const stored = await provider.loadStoredModels(this.agentDir)
    const { models: enrichedStored } = await this.catalogEnricher.enrichModels(stored)
    const boundStored = provider.rebindModelBaseUrls(enrichedStored)
    this.modelRegistry.registerProvider(provider.providerId, {
      name: provider.name,
      baseUrl: provider.registrationBaseUrl,
      apiKey: provider.apiKey,
      api: provider.api,
      models: boundStored
    })
    this.getProviderCatalogRefreshState(provider.providerId).signature = catalogSignature(boundStored)
    await this.modelRuntime.refresh({ allowNetwork: false, providers: [provider.providerId] })
    this.refreshActiveSessionModels(provider.providerId)
    void this.refreshProviderModels(provider.providerId, { mode: 'stale' }).catch(() => undefined)
  }

  private async applyGatewayCatalog(
    provider: CustomGatewayProvider,
    models: ProviderModelConfig[],
    syncRemote = false,
    pruneMissingPreferences = false,
    deferActiveSessions = false
  ): Promise<void> {
    if (!this.modelRegistry || !this.modelRuntime || models.length === 0) return
    if (!this.isCurrentGateway(provider)) return
    const { models: enriched } = await this.catalogEnricher.enrichModels(models, {
      syncRemote
    })
    if (!this.isCurrentGateway(provider)) return
    const boundModels = provider.rebindModelBaseUrls(enriched)
    const signature = catalogSignature(boundModels)
    const state = this.getProviderCatalogRefreshState(provider.providerId)
    const unchanged = state.signature === signature
    if (unchanged) {
      state.signature = signature
      this.recordProviderCatalogSuccess(provider.providerId)
      if (
        pruneMissingPreferences &&
        this.pruneCatalogedKeys(provider.providerId, new Set(enriched.map((m) => m.id)))
      ) {
        this.sendRuntimeChanged('refresh')
      }
      return
    }
    this.modelRegistry.registerProvider(provider.providerId, {
      name: provider.name,
      baseUrl: provider.registrationBaseUrl,
      apiKey: provider.apiKey,
      api: provider.api,
      models: boundModels
    })
    await this.modelRuntime.refresh({ allowNetwork: false, providers: [provider.providerId] })
    // 注册后配置仍可能被改（端点/凭据/名称）：此时新配置的重注册链路已接管，
    // 本次结果作废，不清理偏好、不写缓存、不更新指纹、不广播。
    if (!this.isCurrentGateway(provider)) return
    state.signature = signature
    this.recordProviderCatalogSuccess(provider.providerId)
    if (pruneMissingPreferences) {
      this.pruneCatalogedKeys(provider.providerId, new Set(enriched.map((m) => m.id)))
    }
    this.refreshActiveSessionModels(provider.providerId, deferActiveSessions)
    await provider.persistModels(this.agentDir, boundModels).catch(() => undefined)
    this.sendRuntimeChanged('refresh')
  }

  private getProviderCatalogRefreshState(providerId: string): ProviderCatalogRefreshState {
    let state = this.providerCatalogRefreshStates.get(providerId)
    if (!state) {
      state = { lastSuccessAt: 0, failureCount: 0, nextRetryAt: 0 }
      this.providerCatalogRefreshStates.set(providerId, state)
    }
    return state
  }

  private recordProviderCatalogSuccess(providerId: string): void {
    const state = this.getProviderCatalogRefreshState(providerId)
    state.lastSuccessAt = Date.now()
    state.failureCount = 0
    state.nextRetryAt = 0
  }

  private recordProviderCatalogFailure(providerId: string): void {
    const state = this.getProviderCatalogRefreshState(providerId)
    state.failureCount += 1
    const exponent = Math.min(Math.max(state.failureCount - 1, 0), 5)
    state.nextRetryAt = Date.now() + Math.min(30_000 * 2 ** exponent, 10 * 60_000)
  }

  private isLocalCatalogEndpoint(rawUrl: string | undefined): boolean {
    if (!rawUrl) return false
    try {
      const hostname = new URL(rawUrl).hostname.toLowerCase()
      return (
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        hostname === '::1' ||
        hostname === '[::1]' ||
        hostname.endsWith('.localhost')
      )
    } catch {
      return false
    }
  }

  private providerCatalogMaxAgeMs(providerId: string): number {
    const custom = this.listCustomGateways().find((item) => item.providerId === providerId)
    const baseUrl =
      providerId === MAGPIE_PROVIDER.providerId
        ? this.magpieBaseUrl
        : custom?.baseUrl ?? this.modelRuntime?.getProvider(providerId)?.baseUrl
    return this.isLocalCatalogEndpoint(baseUrl) ? 30_000 : 5 * 60_000
  }

  private refreshActiveSessionModels(providerId: string, skipRunning = false): void {
    const runtime = this.modelRuntime
    if (!runtime) return
    for (const entry of this.activeSessions.values()) {
      const current = entry.session.model
      if (!current || current.provider !== providerId) continue
      // 后台自动刷新不能中途替换运行中会话的模型对象：run 期间上下文用量与
      // 续请求都读同一份模型元数据，换引用会让统计与续跑出现不一致。
      if (skipRunning && this.isAgentRunActive(entry)) continue
      const refreshed = runtime.getModel(providerId, current.id)
      if (refreshed && refreshed !== current) {
        entry.session.agent.state.model = refreshed
      }
    }
  }

  private sendApprovalRequest(request: ApprovalRequest): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:approval-request', request)
    }
  }

  private sendApprovalSettled(event: ApprovalSettledEvent): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:approval-settled', event)
    }
  }

  /** Worker 事件的路由参数：emit 顶层 sessionId 用父会话 id（渲染层路由键），
   *  归因字段并入 event 对象（渲染层 dispatcher 据此分流到 worker 切片）。 */
  private emitEventImmediate(
    sessionId: string,
    event: AgentSessionEvent | LocalAgentEvent,
    routing?: { emitSessionId: string; attribution: { workerId: string; workerSessionId: string; workerMeta: WorkerMeta } }
  ): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      const emitSessionId = routing?.emitSessionId ?? sessionId
      const wireEvent = routing
        ? ({ ...(event as object), ...routing.attribution } as unknown as AgentSessionEvent | LocalAgentEvent)
        : event
      wc.send('agent:event', { sessionId: emitSessionId, event: wireEvent })
      // worker 事件不触发父会话的 session-status 推送——状态语义属于会话本体，
      // worker 的状态由 worker-changed 通道承担。
      if (!routing && typeof event.type === 'string' && STATUS_EVENTS.has(event.type)) {
        if (event.type === 'compaction_end') {
          setImmediate(() => {
            const currentWc = this.getWebContents()
            if (!currentWc || currentWc.isDestroyed()) return
            const status = this.getSessionStatus(sessionId)
            if (status) {
              currentWc.send('agent:session-status', { sessionId, status })
            }
          })
        } else {
          const status = this.getSessionStatus(sessionId)
          if (status) {
            wc.send('agent:session-status', { sessionId, status })
          }
        }
      }
    }
  }

  private flushPendingMessageUpdate(sessionId: string): void {
    const pending = this.pendingMessageUpdates.get(sessionId)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pendingMessageUpdates.delete(sessionId)
    this.emitEventImmediate(sessionId, pending.event, pending.routing)
  }

  private clearPendingMessageUpdate(sessionId: string): void {
    const pending = this.pendingMessageUpdates.get(sessionId)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pendingMessageUpdates.delete(sessionId)
  }

  private forwardEvent(
    sessionId: string,
    event: AgentSessionEvent | LocalAgentEvent,
    routing?: { emitSessionId: string; attribution: { workerId: string; workerSessionId: string; workerMeta: WorkerMeta } }
  ): void {
    this.writeEventTimeline(sessionId, event)
    if (event.type === 'queue_update') {
      const active = this.activeSessions.get(sessionId)
      if (active?.suppressQueueUpdates) return
      const qEvent = event as AgentSessionEvent & { steering?: string[]; followUp?: string[] }
      const steeringArr = qEvent.steering ?? []
      const followUpArr = qEvent.followUp ?? []
      // 影子队列对齐：内核数组缩短 = 头部被投递（drain 总是取队首）。
      // 长度不一致时以内核为准收敛，宁可丢影子也不让图片错配到别的消息上。
      if (active) {
        if (active.queuedShadowSteer && active.queuedShadowSteer.length > steeringArr.length) {
          active.queuedShadowSteer = active.queuedShadowSteer.slice(active.queuedShadowSteer.length - steeringArr.length)
        }
        if (active.queuedShadowFollowUp && active.queuedShadowFollowUp.length > followUpArr.length) {
          active.queuedShadowFollowUp = active.queuedShadowFollowUp.slice(active.queuedShadowFollowUp.length - followUpArr.length)
        }
      }
      const sanitized = {
        ...qEvent,
        ...this.buildQueueEventPayload(active, steeringArr, followUpArr)
      }
      this.flushPendingMessageUpdate(sessionId)
      this.emitEventImmediate(sessionId, sanitized as AgentSessionEvent, routing)
      return
    }
    if (event.type === 'message_start') {
      const msg = (event as { message?: { role?: string } }).message
      if (msg?.role === 'user') {
        const active = this.activeSessions.get(sessionId)
        const sanitizedEvent = {
          ...event,
          message: this.sanitizeUserMessageForLiveDisplay(active, msg)
        }
        this.flushPendingMessageUpdate(sessionId)
        this.emitEventImmediate(sessionId, sanitizedEvent as AgentSessionEvent, routing)
        return
      }
    }
    if (event.type === 'message_update') {
      const existing = this.pendingMessageUpdates.get(sessionId)
      if (existing) {
        existing.event = event
        return
      }
      const buffered = {
        event,
        routing,
        timer: setTimeout(() => {
          const current = this.pendingMessageUpdates.get(sessionId)
          if (current !== buffered) return
          this.pendingMessageUpdates.delete(sessionId)
          this.emitEventImmediate(sessionId, buffered.event, buffered.routing)
        }, MESSAGE_UPDATE_THROTTLE_MS)
      }
      this.pendingMessageUpdates.set(sessionId, buffered)
      return
    }

    this.flushPendingMessageUpdate(sessionId)
    this.emitEventImmediate(sessionId, event, routing)
  }

  /**
   * 事件时间线诊断日志：仅在 MM_AGENT_EVENTLOG=1 时启用，追加写入
   * sessionsDir/<sessionId>/event-timeline.jsonl。用于排查"工具运行中 UI
   * 却显示成功/停止闪烁"这类 message_end 时序与内容形态问题——重点记录
   * assistant message_end 是否携带 toolCall、以及 tool 事件的相对顺序。
   */
  private writeEventTimeline(sessionId: string, event: AgentSessionEvent | LocalAgentEvent): void {
    if (process.env.MM_AGENT_EVENTLOG !== '1') return
    if (event.type === 'message_update') return
    const entry: Record<string, unknown> = {
      t: Date.now(),
      type: event.type
    }
    const msg = (event as { message?: { role?: string; content?: unknown } }).message
    if (msg?.role) {
      entry.role = msg.role
      if (Array.isArray(msg.content)) {
        entry.parts = (msg.content as Array<{ type?: string; id?: string; name?: string }>).map((p) =>
          p?.type === 'toolCall' ? `toolCall:${p.name}:${p.id ? 'id' : 'noid'}` : String(p?.type)
        )
      }
    }
    const toolName = (event as { toolName?: string }).toolName
    if (toolName) entry.tool = toolName
    if ((event as { isError?: boolean }).isError !== undefined) entry.isError = Boolean((event as { isError?: boolean }).isError)
    const line = JSON.stringify(entry) + '\n'
    const filePath = join(this.sessionsDir, sessionId, 'event-timeline.jsonl')
    void mkdir(dirname(filePath), { recursive: true })
      .then(() => writeFile(filePath, line, { flag: 'a' }))
      .catch(() => undefined)
  }

  private sendAuthOperation(operation: AgentAuthOperation): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:provider-auth-changed', { operation })
    }
  }

  /** WorkBuddy 登录成功后身份字段就绪：重注册注入 X-User-Id/X-Domain/企业头并后台拉取实时目录。 */
  private handleAuthOperationChanged(operation: AgentAuthOperation): void {
    this.sendAuthOperation(operation)
    if (operation.status !== 'success') return
    this.connectivityService.clearResults(operation.providerId)
    if (!workBuddySite(operation.providerId)) return
    void this.refreshWorkBuddyCatalog(operation.providerId).catch((error) => {
      console.warn(`[workbuddy] ${operation.providerId} 登录后目录刷新失败:`, safeError(error))
    })
  }

  /**
   * 从持久化凭据恢复账号身份（uid/domain/enterpriseId）。直接读 auth.json 文件：
   * AuthStorage 的 modify 在锁内同步写穿，登录成功事件触发时凭据已落盘。
   */
  private async readWorkBuddyAccount(providerId: string): Promise<WorkBuddyAccountInfo | undefined> {
    try {
      const raw = await readFile(join(this.agentDir, 'auth.json'), 'utf8')
      const data = JSON.parse(raw.replace(/^\uFEFF/, '')) as Record<string, unknown>
      const credential = data[providerId]
      if (!credential || typeof credential !== 'object') return undefined
      return accountInfoFromCredential(credential as OAuthCredentials)
    } catch {
      return undefined
    }
  }

  /** 重注册 WorkBuddy 供应商：每次必传全量 config（validateExtensionProvider 校验裸入参）。 */
  private async registerWorkBuddyProvider(
    site: WorkBuddySite,
    models: ProviderModelConfig[]
  ): Promise<void> {
    if (!this.modelRegistry || !this.modelRuntime) return
    const account = await this.readWorkBuddyAccount(site.id)
    const config = buildWorkBuddyProviderConfig(site, models, account)
    this.modelRegistry.registerProvider(site.id, config as never)
    await this.modelRuntime.refresh({ allowNetwork: false, providers: [site.id] })
  }

  /**
   * 拉取 /v3/config 实时目录并重注册。strict 时把错误抛给调用方（手动刷新），
   * 否则静默回退到既有目录（启动/登录后的后台链路不阻断）。
   */
  private async refreshWorkBuddyCatalog(
    providerId: string,
    strict = false,
    pruneMissingPreferences = strict,
    deferActiveSessions = false
  ): Promise<void> {
    const site = workBuddySite(providerId)
    if (!site || !this.modelRegistry || !this.modelRuntime) return
    try {
      const raw = await readFile(join(this.agentDir, 'auth.json'), 'utf8')
      const data = JSON.parse(raw.replace(/^\uFEFF/, '')) as Record<string, unknown>
      const credential = data[providerId] as OAuthCredentials | undefined
      if (!credential || credential.type !== 'oauth') {
        if (strict) throw new Error('该供应商尚未登录，无法拉取模型目录')
        return
      }
      // getAuth 触发 pi 的续期链路（锁内单次刷新），目录拉取用到的总是最新 access token
      await this.modelRuntime.getAuth(providerId).catch(() => undefined)
      const freshRaw = await readFile(join(this.agentDir, 'auth.json'), 'utf8')
      const fresh = (JSON.parse(freshRaw.replace(/^\uFEFF/, '')) as Record<string, unknown>)[providerId] as
        | OAuthCredentials
        | undefined
      if (!fresh) {
        if (strict) throw new Error('读取登录凭据失败')
        return
      }
      const models = await fetchWorkBuddyCatalog(site, fresh)
      if (models.length === 0) {
        if (strict) throw new Error('模型目录为空')
        return
      }
      const signature = catalogSignature(models)
      const state = this.getProviderCatalogRefreshState(providerId)
      const unchanged = state.signature === signature
      const pruned = pruneMissingPreferences
        ? this.pruneCatalogedKeys(providerId, new Set(models.map((model) => model.id)))
        : false
      state.signature = signature
      if (unchanged) {
        if (pruned) this.sendRuntimeChanged('refresh')
        return
      }
      await this.registerWorkBuddyProvider(site, models)
      this.refreshActiveSessionModels(providerId, deferActiveSessions)
      await persistWorkBuddyCatalog(this.agentDir, providerId, models).catch(() => undefined)
      this.sendRuntimeChanged('refresh')
    } catch (error) {
      // 目录拉取失败也要把身份头注册进去（登录后必需），用既有目录重注册
      const existing =
        (this.modelRuntime.getRegisteredProviderConfig(providerId)?.models as ProviderModelConfig[] | undefined) ?? []
      await this.registerWorkBuddyProvider(site, existing).catch(() => undefined)
      if (strict) throw error instanceof Error ? error : new Error(String(error))
    }
  }

  private async ensureWorkBuddyProviders(): Promise<void> {
    if (!this.modelRegistry || !this.modelRuntime) return
    for (const site of WORKBUDDY_SITES) {
      const registered = this.modelRuntime.getRegisteredProviderConfig(site.id)
      if (!registered) {
        // 冷启动回退持久化缓存；缓存为空即空目录——未登录不展示任何死模型
        const stored = await loadWorkBuddyStoredCatalog(this.agentDir, site.id)
        await this.registerWorkBuddyProvider(site, stored)
      }
      // 已登录时后台拉实时目录；失败保持持久化缓存，不阻塞启动
      void this.refreshWorkBuddyCatalog(site.id).catch(() => undefined)
    }
  }

  private sendRuntimeChanged(reason: 'login' | 'logout' | 'refresh' | 'model'): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:runtime-changed', { reason })
    }
  }

  private extractRawUserText(content: unknown): string {
    if (typeof content === 'string') return content.trim()
    if (!Array.isArray(content)) return ''
    return content
      .filter((part): part is { type: 'text'; text: string } =>
        !!part && typeof part === 'object' && (part as { type?: string }).type === 'text')
      .map((part) => part.text)
      .join('')
      .trim()
  }

  /** 提取消息内容中的图片附件块（rewind 交还输入框用；data 为 base64，缺 mimeType 兜底 png）。 */
  private extractImageParts(content: unknown): Array<{ data: string; mimeType: string }> {
    if (!Array.isArray(content)) return []
    return content
      .filter(
        (part): part is { type: 'image'; data: string; mimeType?: string } =>
          !!part &&
          typeof part === 'object' &&
          (part as { type?: string }).type === 'image' &&
          typeof (part as { data?: unknown }).data === 'string' &&
          ((part as { data: string }).data.length > 0)
      )
      .map((part) => ({ data: part.data, mimeType: part.mimeType ?? 'image/png' }))
  }

  /** 提取任意消息内容中的可见文本部分（保留 part 顺序，不 trim——
   *  流式部分内容的完整性比整洁更重要，trim 由打捞包装负责）。 */
  private extractTextParts(content: unknown): string {
    if (typeof content === 'string') return content
    if (!Array.isArray(content)) return ''
    return content
      .filter((part): part is { type: 'text'; text: string } =>
        !!part && typeof part === 'object' && (part as { type?: string }).type === 'text')
      .map((part) => part.text)
      .join('')
  }

  private extractUserText(content: unknown): string {
    return collapseExpandedSkillBlocks(this.extractRawUserText(content))
  }

  private loadRawUserInputsFromSession(sessionManager: SessionManagerType): Map<string, string> {
    const map = new Map<string, string>()
    try {
      for (const entry of sessionManager.getEntries()) {
        if (entry.type === 'custom' && entry.customType === USER_RAW_INPUT_CUSTOM_TYPE) {
          const data = entry.data as UserRawInputCustomData | undefined
          if (typeof data?.entryId === 'string' && typeof data.rawText === 'string') {
            map.set(data.entryId, data.rawText)
          }
        }
      }
    } catch {
      // Best-effort; collapseExpandedSkillBlocks acts as fallback.
    }
    return map
  }

  private resolveOriginalUserText(
    active: ActiveSessionEntry,
    entryId: string,
    fallbackContent: unknown,
    resultEditorText?: string
  ): string {
    const cached = active.rawUserInputByEntryId?.get(entryId)
    if (cached !== undefined) return cached

    const fromEntries = this.loadRawUserInputsFromSession(active.session.sessionManager).get(entryId)
    if (fromEntries !== undefined) {
      active.rawUserInputByEntryId ??= new Map()
      active.rawUserInputByEntryId.set(entryId, fromEntries)
      return fromEntries
    }

    const rawText = resultEditorText ?? this.extractRawUserText(fallbackContent)
    return collapseExpandedSkillBlocks(rawText)
  }

  private resolveQueuedText(active: ActiveSessionEntry | undefined, text: string, consume: boolean): string {
    const pending = active?.pendingRawUserInputs
    if (pending && pending.length > 0) {
      const idx = pending.findIndex((item) => item.matchesExpanded(text))
      if (idx >= 0) {
        const match = pending[idx]
        if (consume) pending.splice(idx, 1)
        return match.rawInput
      }
    }
    return collapseExpandedSkillBlocks(text)
  }

  private buildQueueEventPayload(
    active: ActiveSessionEntry | undefined,
    steering: readonly string[],
    followUp: readonly string[]
  ): {
    steering: string[]
    followUp: string[]
    steeringImages: Array<Array<{ data: string; mimeType: string }> | undefined>
    followUpImages: Array<Array<{ data: string; mimeType: string }> | undefined>
  } {
    return {
      steering: steering.map((t) => this.resolveQueuedText(active, t, false)),
      followUp: followUp.map((t) => this.resolveQueuedText(active, t, false)),
      steeringImages: steering.map((_, i) => active?.queuedShadowSteer?.[i]?.images),
      followUpImages: followUp.map((_, i) => active?.queuedShadowFollowUp?.[i]?.images)
    }
  }

  /**
   * 实时转发 user message_start 时还原原始用户输入（剥离 skill 展开与中断打捞包装），
   * 保持 pendingRawUserInputs 不消费，留待紧随其后的 message_end 落盘记录。
   */
  private sanitizeUserMessageForLiveDisplay(active: ActiveSessionEntry | undefined, message: unknown): unknown {
    if (!message || typeof message !== 'object') return message
    const m = message as { role?: string; content?: unknown }
    if (m.role !== 'user') return message
    const rawText = this.extractRawUserText(m.content)
    const displayText = this.resolveQueuedText(active, rawText, false)
    if (displayText === rawText) return message
    if (typeof m.content === 'string') {
      return { ...m, content: displayText }
    }
    if (Array.isArray(m.content)) {
      const nonTextParts = m.content.filter(
        (p) => !p || typeof p !== 'object' || (p as { type?: string }).type !== 'text'
      )
      return {
        ...m,
        content: [...nonTextParts, { type: 'text', text: displayText }]
      }
    }
    return message
  }

  private sanitizeMessagesForDisplay(active: ActiveSessionEntry): unknown[] {
    const sessionManager = active.session.sessionManager
    const rawMap =
      active.rawUserInputByEntryId && active.rawUserInputByEntryId.size > 0
        ? active.rawUserInputByEntryId
        : this.loadRawUserInputsFromSession(sessionManager)
    if (rawMap.size > 0 && !active.rawUserInputByEntryId) {
      active.rawUserInputByEntryId = rawMap
    }

    let contextUserEntryIds: string[] = []
    try {
      contextUserEntryIds = sessionManager
        .buildContextEntries()
        .filter((e) => e.type === 'message' && e.message.role === 'user')
        .map((e) => e.id)
    } catch {
      contextUserEntryIds = []
    }

    let userIdx = 0
    return active.session.agent.state.messages.map((msg) => {
      const m = msg as { role?: string; content?: unknown }
      if (m.role !== 'user') return msg
      const entryId = contextUserEntryIds[userIdx++]
      const recorded = entryId ? rawMap.get(entryId) : undefined
      const rawText = this.extractRawUserText(m.content)
      const displayText = recorded ?? collapseExpandedSkillBlocks(rawText)
      if (displayText === rawText) return msg

      if (typeof m.content === 'string') {
        return { ...m, content: displayText }
      }
      if (Array.isArray(m.content)) {
        const nonTextParts = m.content.filter(
          (p) => !p || typeof p !== 'object' || (p as { type?: string }).type !== 'text'
        )
        return {
          ...m,
          content: [...nonTextParts, { type: 'text', text: displayText }]
        }
      }
      return msg
    })
  }

  private async captureFileSnapshot(absolutePath: string): Promise<AgentFileSnapshot> {
    try {
      const info = await stat(absolutePath)
      const content = await readFile(absolutePath)
      const sha1 = createHash('sha1').update(content).digest('hex')
      return { path: absolutePath, mtimeMs: info.mtimeMs, size: info.size, sha1 }
    } catch {
      return { path: absolutePath, mtimeMs: null, size: null, sha1: null }
    }
  }

  private fileChangesDir(sessionId: string): string {
    return join(this.sessionsDir, sessionId, 'file-changes')
  }

  private getLiveUserTurnCount(active: ActiveSessionEntry): number {
    const msgs = active.session.agent.state.messages as Array<{ role?: string }>
    return msgs.filter((m) => m.role === 'user').length
  }

  private resetTurnFileChangeState(active: ActiveSessionEntry, turnCounter?: number): void {
    active.turnCounter = turnCounter ?? this.getLiveUserTurnCount(active)
    active.turnFileChanges = { files: [], baseline: {}, target: {}, status: 'applied' }
    active.fileChangeKeyMap = new Map()
    active.baselineContents = new Map()
    active.baselineCapturedAt = new Map()
    active.shellScan = undefined
    active.scanWindow = undefined
    active.preShellWorkspaceSnapshot = undefined
    active.preShellScanStartedAt = undefined
    active.shellWriteExecuted = false
  }

  private ensureTurnFileChangeState(active: ActiveSessionEntry): AgentTurnFileChanges {
    if (!active.turnFileChanges) {
      this.resetTurnFileChangeState(active)
    } else if (!active.turnCounter) {
      const count = this.getLiveUserTurnCount(active)
      if (count > 0) active.turnCounter = count
    }
    return active.turnFileChanges!
  }

  /**
   * Drain the active user-turn accumulator, merge any workspace changes from
   * non-read-only shell commands, filter out no-op / failed edits, compute
   * net line diffs, and persist the latest turn's record + blobs.
   */
  private scheduleFinalizeTurnFileChanges(sessionId: string, active: ActiveSessionEntry): void {
    const tfc = active.turnFileChanges
    const scanWindow = active.scanWindow
    const keyMap = active.fileChangeKeyMap ?? new Map<string, string>()
    const baselineContents = active.baselineContents ?? new Map<string, Buffer | null | undefined>()
    const baselineCapturedAt = active.baselineCapturedAt ?? new Map<string, number>()
    const preShell = active.preShellWorkspaceSnapshot
    const preShellScanStartedAt = active.preShellScanStartedAt
    const shellWriteExecuted = Boolean(active.shellWriteExecuted)
    const turnIdx = active.turnCounter || this.getLiveUserTurnCount(active)
    const cwd = active.cwd

    active.turnFileChanges = undefined
    active.fileChangeKeyMap = undefined
    active.baselineContents = undefined
    active.baselineCapturedAt = undefined
    active.shellScan = undefined
    active.scanWindow = undefined
    active.preShellWorkspaceSnapshot = undefined
    active.preShellScanStartedAt = undefined
    active.shellWriteExecuted = false

    const hasTrackedWork = Boolean(tfc?.files.length || (shellWriteExecuted && preShell instanceof Map))
    if (!hasTrackedWork) return this.writes.endScan(scanWindow)

    const finalTfc: AgentTurnFileChanges = tfc ?? {
      files: [],
      baseline: {},
      target: {},
      status: 'applied'
    }

    const prevPersist = active.pendingFileChangePersist ?? Promise.resolve()
    active.pendingFileChangePersist = prevPersist
      .catch(() => undefined)
      .then(async () => {
        await this.finalizeAndPersistFileChanges(
          sessionId,
          cwd,
          finalTfc,
          keyMap,
          baselineContents,
          baselineCapturedAt,
          shellWriteExecuted ? preShell ?? null : null,
          preShellScanStartedAt,
          scanWindow,
          turnIdx > 0 ? turnIdx : undefined
        )
      })
      .finally(() => this.writes.endScan(scanWindow))
      .catch(() => undefined)
  }

  private async finalizeAndPersistFileChanges(
    sessionId: string,
    cwd: string,
    tfc: AgentTurnFileChanges,
    keyMap: Map<string, string>,
    baselineContents: Map<string, Buffer | null | undefined>,
    baselineCapturedAt: Map<string, number>,
    preShell: Map<string, WorkspaceFileMeta> | null,
    preShellScanStartedAt: number | undefined,
    scanWindow: ScanWindow | undefined,
    turnIndex?: number
  ): Promise<void> {
    const resolvedCwd = resolve(cwd)

    if (preShell && scanWindow && !scanWindow.ambiguous) {
      const postShell = await scanWorkspaceMetadata(resolvedCwd, { captureContent: false })
      if (postShell && !scanWindow.ambiguous) {
        const diff = diffWorkspaceMetadata(preShell, postShell)

        // Derive the pre-turn baseline for a scan-relative path from the
        // pre-shell scan. Returns revertible content when the scan captured
        // the file bytes; otherwise marks the baseline unknown (never guesses).
        const scanBaseline = (
          relPath: string,
          absPath: string
        ): { snapshot: AgentFileSnapshot; content: Buffer | null | undefined; revertible: boolean } => {
          const preMeta = preShell.get(relPath)
          if (!preMeta) {
            return {
              snapshot: { path: absPath, mtimeMs: null, size: null, sha1: null },
              content: null,
              revertible: true
            }
          }
          if (preMeta.content instanceof Buffer) {
            return {
              snapshot: {
                path: absPath,
                mtimeMs: preMeta.mtimeMs,
                size: preMeta.size,
                sha1: createHash('sha1').update(preMeta.content).digest('hex')
              },
              content: preMeta.content,
              revertible: true
            }
          }
          return {
            snapshot: {
              path: absPath,
              mtimeMs: preMeta.mtimeMs,
              size: preMeta.size,
              sha1: UNKNOWN_SHELL_BASELINE_SHA1
            },
            content: undefined,
            revertible: false
          }
        }

        const handleShellPath = async (
          relPath: string,
          kind: 'added' | 'modified' | 'deleted'
        ): Promise<void> => {
          const norm = normalizeTrackedFilePath(resolvedCwd, relPath)
          // 包括删除：另一个会话的直接写入、撤销都不能转为本次 Shell 的变更。
          if (scanWindow.ambiguous || scanWindow.excluded.has(pathKey(norm.absPath))) return
          const snap = await this.captureFileSnapshot(norm.absPath)
          if (scanWindow.ambiguous || scanWindow.excluded.has(pathKey(norm.absPath))) return
          const post = postShell.get(relPath)
          if (post ? snap.mtimeMs !== post.mtimeMs || snap.size !== post.size : snap.sha1 !== null) return
          const existingDisplay = keyMap.get(norm.key)
          if (existingDisplay) {
            // Already tracked by an explicit file tool in this turn — refresh target snapshot
            // in case a subsequent shell command modified or deleted the same file.
            tfc.target[existingDisplay] = snap

            // Decide whether the captured edit baseline predates the shell scan.
            // Baselines captured before the scan started are by definition the
            // pre-turn state. Baselines captured after the scan may have read
            // content already rewritten by a shell command — trusting them
            // would silently keep shell modifications across a revert, so
            // fall back to scan content when available, or block the revert.
            const capturedAt = baselineCapturedAt.get(existingDisplay)
            const predatesScan =
              capturedAt !== undefined &&
              preShellScanStartedAt !== undefined &&
              capturedAt < preShellScanStartedAt
            if (!predatesScan && kind !== 'added') {
              const fromScan = scanBaseline(relPath, norm.absPath)
              const filesEntry = tfc.files.find((f) => f.path === existingDisplay)
              if (fromScan.revertible && fromScan.content !== undefined) {
                tfc.baseline[existingDisplay] = fromScan.snapshot
                baselineContents.set(existingDisplay, fromScan.content)
              } else if (filesEntry) {
                filesEntry.noBaselineBlob = true
              }
            }
            return
          }

          keyMap.set(norm.key, norm.displayPath)
          if (kind === 'added') {
            tfc.baseline[norm.displayPath] = {
              path: norm.absPath,
              mtimeMs: null,
              size: null,
              sha1: null
            }
            baselineContents.set(norm.displayPath, null)
            tfc.target[norm.displayPath] = snap
            // Diff Review 审阅基线：shell 新建文件按创建型审阅捕获（null 基线）。
            notifyDiffReviewBaselineCapture(resolvedCwd, norm, null, sessionId)
            tfc.files.push({
              path: norm.displayPath,
              name: norm.name,
              isNew: true,
              added: 0,
              deleted: 0
            })
          } else if (kind === 'deleted') {
            const fromScan = scanBaseline(relPath, norm.absPath)
            tfc.baseline[norm.displayPath] = fromScan.snapshot
            baselineContents.set(norm.displayPath, fromScan.content)
            tfc.target[norm.displayPath] = {
              path: norm.absPath,
              mtimeMs: null,
              size: null,
              sha1: null
            }
            tfc.files.push({
              path: norm.displayPath,
              name: norm.name,
              isNew: false,
              isDeleted: true,
              ...(fromScan.revertible ? {} : { noBaselineBlob: true }),
              added: 0,
              deleted: 0
            })
          } else {
            if (snap.sha1 === null) return
            const fromScan = scanBaseline(relPath, norm.absPath)
            tfc.baseline[norm.displayPath] = fromScan.snapshot
            baselineContents.set(norm.displayPath, fromScan.content)
            tfc.target[norm.displayPath] = snap
            // Diff Review 审阅基线：shell 修改的 markdown 旁路捕获 pre-shell 扫描快照。
            // content 为 undefined（扫描预算熔断）时不创建记录（fail-closed）；
            // deleted 分支不捕获——文件已删除无审阅载体，记录由 list 惰性消亡清理。
            notifyDiffReviewBaselineCapture(resolvedCwd, norm, fromScan.content, sessionId)
            tfc.files.push({
              path: norm.displayPath,
              name: norm.name,
              isNew: false,
              ...(fromScan.revertible ? {} : { noBaselineBlob: true }),
              added: 0,
              deleted: 0
            })
          }
        }

        for (const p of diff.added) await handleShellPath(p, 'added')
        for (const p of diff.modified) await handleShellPath(p, 'modified')
        for (const p of diff.deleted) await handleShellPath(p, 'deleted')
      }
    }

    this.writes.endScan(scanWindow)
    const finalFiles: AgentTurnFileChanges['files'] = []
    const finalBaseline: Record<string, AgentFileSnapshot> = {}
    const finalTarget: Record<string, AgentFileSnapshot> = {}
    const targetContents = new Map<string, Buffer | null>()

    for (const entry of tfc.files) {
      const baseSnap = tfc.baseline[entry.path]
      if (!baseSnap) continue
      const abs = resolveTrackedAbsolutePath(resolvedCwd, entry.path)
      const targetSnap = tfc.target[entry.path] ?? (await this.captureFileSnapshot(abs))

      if (baseSnap.sha1 === targetSnap.sha1) continue

      const isNew = baseSnap.sha1 === null && targetSnap.sha1 !== null
      const isDeleted = baseSnap.sha1 !== null && targetSnap.sha1 === null

      let afterBuf: Buffer | null = null
      if (!isDeleted) {
        try {
          afterBuf = await readFile(abs)
        } catch {
          afterBuf = null
        }
      }
      // 读回内容与锁内快照不一致时，不能把后续写者的字节存为重做内容。
      if (!isDeleted && (!afterBuf || createHash('sha1').update(afterBuf).digest('hex') !== targetSnap.sha1)) continue
      targetContents.set(entry.path, afterBuf)

      const beforeBuf = baselineContents.get(entry.path)
      const counts =
        beforeBuf !== undefined
          ? computeLineDiffCounts(beforeBuf, afterBuf)
          : { added: entry.added, deleted: entry.deleted }

      finalBaseline[entry.path] = baseSnap
      finalTarget[entry.path] = targetSnap
      finalFiles.push({
        path: entry.path,
        name: entry.name,
        isNew,
        ...(isDeleted ? { isDeleted: true } : {}),
        ...(entry.noBaselineBlob ? { noBaselineBlob: true } : {}),
        added: counts.added,
        deleted: counts.deleted
      })
    }

    if (finalFiles.length === 0) return

    // 生命周期累计（跨回合去重）：完成通知的 files_changed 计数只反映
    // "动过哪些文件"，不随安全撤销/反向覆盖增减。
    const activeForCount = this.activeSessions.get(sessionId)
    if (activeForCount) {
      if (!activeForCount.filesChangedPaths) activeForCount.filesChangedPaths = new Set()
      for (const file of finalFiles) activeForCount.filesChangedPaths.add(file.path)
    }

    const finalRecord: AgentTurnFileChanges = {
      turnIndex: turnIndex ?? tfc.turnIndex,
      files: finalFiles,
      baseline: finalBaseline,
      target: finalTarget,
      status: 'applied'
    }

    // 跨会话写入时间线：本回合实际产生的全部文件变更按目标快照 sha 记账，
    // 供其他会话回滚前做"之后被外部修改"的阻断检查。
    this.recordWorkspaceWrites(
      sessionId,
      resolvedCwd,
      finalFiles.map((file) => ({ path: file.path, sha1: finalTarget[file.path]?.sha1 ?? null }))
    )

    // 同 turnIndex 合并保护：手动暂停或换模型续跑走 sendCustomMessage（不新增 user 条目），
    // turnIndex 与暂停前相同。若暂停前与续跑后都改过文件，直接覆写目录会丢失首次暂停前的
    // .before 撤销基线与前置文件条目。
    // 注意：rewindToUserMessage 在 withFileOpsLock 内等待 pendingFileChangePersist，
    // 因此本函数绝不能再嵌套调用 withFileOpsLock（避免锁序反转死锁）；本链路本身由
    // pendingFileChangePersist 严格串行，且与 isRunning 互斥。
    const existing =
      finalRecord.turnIndex !== undefined ? await this.loadFileChanges(sessionId) : null
    if (existing && existing.turnIndex === finalRecord.turnIndex && existing.files.length > 0) {
      const existingBlobs = existing.blobs ?? {}
      const existingBaselineContents = new Map<string, Buffer | null | undefined>()
      const existingTargetContents = new Map<string, Buffer | null>()

      await Promise.all(
        existing.files.map(async (ef) => {
          const baseSnap = existing.baseline[ef.path]
          const beforeBlobName = existingBlobs[`baseline:${ef.path}`]
          if (beforeBlobName) {
            const buf = await this.readBlob(sessionId, beforeBlobName)
            if (buf !== null) existingBaselineContents.set(ef.path, buf)
          } else if (baseSnap && baseSnap.sha1 === null) {
            existingBaselineContents.set(ef.path, null)
          }
          const afterBlobName = existingBlobs[`target:${ef.path}`]
          if (afterBlobName) {
            const buf = await this.readBlob(sessionId, afterBlobName)
            existingTargetContents.set(ef.path, buf)
          } else {
            existingTargetContents.set(ef.path, null)
          }
        })
      )

      const mergedBaseline: Record<string, AgentFileSnapshot> = { ...existing.baseline }
      const mergedTarget: Record<string, AgentFileSnapshot> = { ...existing.target }
      const mergedBaselineContents = new Map<string, Buffer | null | undefined>(existingBaselineContents)
      const mergedTargetContents = new Map<string, Buffer | null>(existingTargetContents)
      const mergedFileStatus: Record<string, AgentFileChangeStatus> = {}
      const mergedFilesMap = new Map<string, AgentTurnFileChanges['files'][number]>()

      for (const ef of existing.files) {
        mergedFilesMap.set(ef.path, ef)
        mergedFileStatus[ef.path] = existing.fileStatus?.[ef.path] ?? existing.status
      }

      for (const nf of finalFiles) {
        const prevFile = mergedFilesMap.get(nf.path)
        if (!prevFile || mergedTarget[nf.path]?.sha1 !== finalBaseline[nf.path]?.sha1) {
          mergedFilesMap.set(nf.path, nf)
          mergedBaseline[nf.path] = finalBaseline[nf.path]
          mergedTarget[nf.path] = finalTarget[nf.path]
          mergedBaselineContents.set(nf.path, baselineContents.get(nf.path))
          mergedTargetContents.set(nf.path, targetContents.get(nf.path) ?? null)
          mergedFileStatus[nf.path] = 'applied'
          continue
        }

        const earliestBaseSnap = mergedBaseline[nf.path] ?? finalBaseline[nf.path]
        const latestTargetSnap = finalTarget[nf.path]
        if (earliestBaseSnap && latestTargetSnap && earliestBaseSnap.sha1 === latestTargetSnap.sha1) {
          // 续跑把文件改回了首次暂停前的原始状态：净变更归零，从记录中移除。
          mergedFilesMap.delete(nf.path)
          delete mergedBaseline[nf.path]
          delete mergedTarget[nf.path]
          mergedBaselineContents.delete(nf.path)
          mergedTargetContents.delete(nf.path)
          delete mergedFileStatus[nf.path]
          continue
        }

        const beforeBuf = mergedBaselineContents.get(nf.path)
        const afterBuf = targetContents.get(nf.path) ?? null
        mergedTarget[nf.path] = latestTargetSnap
        mergedTargetContents.set(nf.path, afterBuf)
        mergedFileStatus[nf.path] = 'applied'

        const isNew = earliestBaseSnap ? earliestBaseSnap.sha1 === null && latestTargetSnap.sha1 !== null : nf.isNew
        const isDeleted = earliestBaseSnap ? earliestBaseSnap.sha1 !== null && latestTargetSnap.sha1 === null : Boolean(nf.isDeleted)
        const counts =
          beforeBuf !== undefined
            ? computeLineDiffCounts(beforeBuf, afterBuf)
            : { added: nf.added, deleted: nf.deleted }

        mergedFilesMap.set(nf.path, {
          path: nf.path,
          name: nf.name,
          isNew,
          ...(isDeleted ? { isDeleted: true } : {}),
          ...(prevFile.noBaselineBlob ? { noBaselineBlob: true } : {}),
          added: counts.added,
          deleted: counts.deleted
        })
      }

      const mergedFiles = Array.from(mergedFilesMap.values())
      if (mergedFiles.length === 0) {
        await rm(this.fileChangesDir(sessionId), { recursive: true, force: true }).catch(() => undefined)
        return
      }

      const allUndone = mergedFiles.every((f) => mergedFileStatus[f.path] === 'undone')
      const mergedRecord: AgentTurnFileChanges = {
        turnIndex: finalRecord.turnIndex,
        files: mergedFiles,
        baseline: mergedBaseline,
        target: mergedTarget,
        fileStatus: mergedFileStatus,
        status: allUndone ? 'undone' : 'applied'
      }
      await this.persistFileChanges(
        sessionId,
        resolvedCwd,
        mergedRecord,
        mergedBaselineContents,
        mergedTargetContents,
        mergedFileStatus
      )
      return
    }

    await this.persistFileChanges(sessionId, resolvedCwd, finalRecord, baselineContents, targetContents)
  }

  private async persistFileChanges(
    sessionId: string,
    cwd: string,
    tfc: AgentTurnFileChanges,
    baselineContents: Map<string, Buffer | null | undefined>,
    targetContents: Map<string, Buffer | null>,
    fileStatusOverride?: Record<string, AgentFileChangeStatus>
  ): Promise<void> {
    const resolvedCwd = resolve(cwd)
    const dir = this.fileChangesDir(sessionId)
    // Only keep the latest turn's blobs — clear stale blobs from earlier turns
    // so an old `.before` file can never be reused for a newer edit.
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    await mkdir(dir, { recursive: true })

    const blobName = (path: string, kind: 'before' | 'after'): string =>
      `${createHash('sha1').update(path).digest('hex').slice(0, 16)}.${kind}`

    const blobs: Record<string, string> = {}
    await Promise.all(
      tfc.files.map(async (file) => {
        const beforeBuf = baselineContents.get(file.path)
        if (beforeBuf instanceof Buffer) {
          const name = blobName(file.path, 'before')
          await writeFile(join(dir, name), beforeBuf)
          blobs[`baseline:${file.path}`] = name
        }

        const afterBuf = targetContents.get(file.path)
        if (afterBuf instanceof Buffer) {
          const name = blobName(file.path, 'after')
          await writeFile(join(dir, name), afterBuf)
          blobs[`target:${file.path}`] = name
        }
      })
    )

    const metaPath = join(dir, 'index.json')
    const resolvedFileStatus: Record<string, AgentFileChangeStatus> =
      fileStatusOverride ?? Object.fromEntries(tfc.files.map((f) => [f.path, 'applied' as const]))
    const meta = {
      cwd: resolvedCwd,
      turnIndex: tfc.turnIndex,
      files: tfc.files,
      baseline: tfc.baseline,
      target: tfc.target,
      fileStatus: resolvedFileStatus,
      status: tfc.status,
      blobs,
      updatedAt: Date.now()
    }
    // Same atomic-write requirement as persistFileChangeMeta: readers are
    // lock-free and must never observe a truncated index.json.
    await this.atomicWriteFile(metaPath, Buffer.from(JSON.stringify(meta, null, 2), 'utf8'))
  }

  private async loadFileChanges(sessionId: string): Promise<FileChangeMeta | null> {
    try {
      const raw = await readFile(join(this.fileChangesDir(sessionId), 'index.json'), 'utf8')
      return JSON.parse(raw)
    } catch {
      return null
    }
  }

  private async readBlob(sessionId: string, name: string): Promise<Buffer | null> {
    try {
      return await readFile(join(this.fileChangesDir(sessionId), name))
    } catch {
      return null
    }
  }

  private async snapshotMatches(snapshot: AgentFileSnapshot, absolutePath: string): Promise<boolean> {
    const current = await this.captureFileSnapshot(absolutePath)
    if (snapshot.sha1 === null) return current.sha1 === null
    if (current.sha1 === null) return false
    return current.sha1 === snapshot.sha1
  }

  /**
   * Crash-atomic file write: the content first lands in a sibling temp file,
   * then a same-directory rename atomically replaces the target. On Windows,
   * renaming over an existing file is atomic, so a crash mid-operation can
   * never leave the user's file half-written — it is either fully old or
   * fully new.
   */
  private async atomicWriteFile(absolutePath: string, content: Buffer): Promise<void> {
    await mkdir(dirname(absolutePath), { recursive: true })
    const tmp = `${absolutePath}.multideck-revert-${process.pid}-${Date.now()}.tmp`
    try {
      await writeFile(tmp, content)
      await rename(tmp, absolutePath)
    } catch (err) {
      await unlink(tmp).catch(() => undefined)
      throw err
    }
  }

  private async waitForFileChangePersist(sessionId: string): Promise<void> {
    const pending = this.activeSessions.get(sessionId)?.pendingFileChangePersist
    if (pending) {
      await Promise.race([pending, new Promise<void>((r) => setTimeout(r, 3000))])
    }
  }

  /**
   * 串行化会话文件操作，包括 file-changes 读改写以及分支复制和删除附件。
   * 两个侧栏实例可能共享同一记录，row-level busy 无法跨实例协调；
   * 无锁时并发 revert 会各自读到旧 meta，后写者静默覆盖前写者。
   * promise 链保证后者看到前者的写入，更新可组合。
   */
  private fileOpsChains = new Map<string, Promise<unknown>>()

  private async withFileOpsLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.fileOpsChains.get(sessionId) ?? Promise.resolve()
    const run = prev.catch(() => undefined).then(fn)
    const tail = run.then(
      () => undefined,
      () => undefined
    )
    this.fileOpsChains.set(sessionId, tail)
    try {
      return await run
    } finally {
      if (this.fileOpsChains.get(sessionId) === tail) {
        this.fileOpsChains.delete(sessionId)
      }
    }
  }

  public async getFileChanges(sessionId: string): Promise<AgentTurnFileChanges | null> {
    // Persist happens asynchronously after turn_end/agent_end; wait for the
    // in-flight write before reading, otherwise the renderer's mount-time query
    // races ahead of the disk write and the card never shows.
    await this.waitForFileChangePersist(sessionId)
    const meta = await this.loadFileChanges(sessionId)
    if (!meta) return null
    const { blobs: _blobs, ...rest } = meta
    return rest
  }

  public async checkFilesStale(
    sessionId: string,
    paths: string[],
    kind: 'baseline' | 'target'
  ): Promise<Record<string, boolean>> {
    const meta = await this.loadFileChanges(sessionId)
    const cwd = meta?.cwd ?? this.activeSessions.get(sessionId)?.cwd ?? ''
    const snapshots = kind === 'baseline' ? meta?.baseline ?? {} : meta?.target ?? {}
    const otherSnapshots = kind === 'baseline' ? meta?.target ?? {} : meta?.baseline ?? {}
    const result: Record<string, boolean> = {}
    for (const p of paths) {
      const snap = snapshots[p]
      if (!snap) {
        result[p] = false
        continue
      }
      const abs = resolveTrackedAbsolutePath(cwd, p)
      const matches = await this.snapshotMatches(snap, abs)
      if (matches) {
        result[p] = false
        continue
      }
      // A file matching the OTHER snapshot end is not "stale" — it is already
      // at the state the operation would produce. The revert/reapply core
      // treats that as a satisfied no-op and converges the per-file status,
      // so blocking it in the UI would lock the user out of the only
      // recovery path (e.g. they manually restored the original content in
      // the editor: not-at-target but exactly-at-baseline).
      const other = otherSnapshots[p]
      if (other && (await this.snapshotMatches(other, abs))) {
        result[p] = false
        continue
      }
      result[p] = true
    }
    return result
  }

  /**
   * Per-file revert state falls back to the record-level status for records
   * written before per-file undo existed.
   */
  private fileStatusOf(
    meta: AgentTurnFileChanges,
    path: string
  ): 'applied' | 'undone' {
    return meta.fileStatus?.[path] ?? meta.status
  }

  private recomputeRecordStatus(meta: AgentTurnFileChanges): void {
    const statuses: Record<string, 'applied' | 'undone'> = {}
    for (const f of meta.files) {
      statuses[f.path] = this.fileStatusOf(meta, f.path)
    }
    meta.fileStatus = statuses
    meta.status =
      meta.files.length > 0 && meta.files.every((f) => statuses[f.path] === 'undone')
        ? 'undone'
        : 'applied'
  }

  private async persistFileChangeMeta(
    sessionId: string,
    meta: AgentTurnFileChanges & { blobs?: Record<string, string>; cwd?: string; updatedAt?: number }
  ): Promise<void> {
    // Atomic write: readers (checkFilesStale/getFileChanges) do not hold the
    // file-ops lock, so a plain writeFile could be observed mid-truncation as
    // corrupt JSON. Temp+rename makes every reader see either the complete
    // old or the complete new record.
    await this.atomicWriteFile(
      join(this.fileChangesDir(sessionId), 'index.json'),
      Buffer.from(JSON.stringify(meta, null, 2), 'utf8')
    )
  }

  /**
   * 回滚本回合文件修改（全部或指定 paths）。已撤销文件视为幂等 no-op，
   * 其撤销后内容是用户自己的编辑，绝不能再覆盖。
   * 必须经 `revertFileChanges` 包装器或已持有 `withFileOpsLock` 时调用。
   */
  private async revertFileChangesCore(sessionId: string, paths?: string[]): Promise<string | null> {
    const active = this.activeSessions.get(sessionId)
    if (active?.isRunning) {
      return '任务正在运行，无法安全撤销，请先停止'
    }
    await this.waitForFileChangePersist(sessionId)
    const meta = await this.loadFileChanges(sessionId)
    if (!meta || meta.files.length === 0) return '没有可撤销的文件修改'
    let scope = meta.files
    if (paths && paths.length > 0) {
      const wanted = new Set(paths)
      scope = meta.files.filter((f) => wanted.has(f.path))
      if (scope.length === 0) return '所选文件不在本次修改记录中'
    }
    const pendingFiles = scope.filter((f) => this.fileStatusOf(meta, f.path) !== 'undone')
    if (pendingFiles.length === 0) {
      // Nothing left to revert in scope. Per-file invocations are silent
      // no-ops (the desired end state already holds); batch keeps the legacy error.
      return paths && paths.length > 0 ? null : '本次修改已被撤销'
    }
    const rawCwd = meta.cwd ?? active?.cwd ?? ''
    const cwd = rawCwd ? resolve(rawCwd) : ''
    if (!cwd) return '无法确定工作目录'
    const keys = await Promise.all(pendingFiles.map(file => resourceKey(resolveTrackedAbsolutePath(cwd, file.path))))
    return this.writes.run(sessionId, keys, undefined, () => undefined, async () => {
      if (active?.isRunning) return '任务正在运行，请先停止'
      this.writes.exclude(keys)
      const error = await this.revertLocked(sessionId, cwd, meta, pendingFiles)
      if (!error) for (const key of keys) active?.fileRevisions?.delete(key)
      return error
    })
  }

  private async revertLocked(
    sessionId: string, cwd: string, meta: FileChangeMeta, pendingFiles: AgentTurnFileChanges['files']
  ): Promise<string | null> {
    // Validate every in-scope file first, then apply. Files may legitimately
    // already match their baseline (user reverted one manually, or a previous
    // attempt failed partway) — treating that as satisfied instead of a
    // conflict keeps retries idempotent and prevents a partial failure from
    // deadlocking the user out of ever completing the revert.
    interface PlannedWrite {
      file: (typeof meta.files)[number]
      abs: string
      kind: 'write' | 'delete' | 'noop'
      content?: Buffer
      currentSha1?: string | null
    }
    const plan: PlannedWrite[] = []
    const blockers: string[] = []
    for (const file of pendingFiles) {
      const target = meta.target[file.path]
      const abs = resolveTrackedAbsolutePath(cwd, file.path)
      if (!target) {
        // A file without its post-turn snapshot cannot be validated against
        // the "unchanged since the turn" invariant — fail closed.
        blockers.push(`"${file.name}" 缺少修改后快照`)
        continue
      }
      const current = await this.captureFileSnapshot(abs)
      const baseline = meta.baseline[file.path]
      const baselineSha = baseline?.sha1 ?? null
      if (current.sha1 === target.sha1) {
        if (baselineSha === null) {
          plan.push({ file, abs, kind: 'delete', currentSha1: current.sha1 })
        } else {
          if (file.noBaselineBlob) {
            blockers.push(`"${file.name}" 缺少修改前基线快照（命令修改或超大文件）`)
            continue
          }
          const blobName = meta.blobs?.[`baseline:${file.path}`]
          const content = blobName ? await this.readBlob(sessionId, blobName) : null
          if (content === null) {
            blockers.push(`缺少 "${file.name}" 的基线快照`)
            continue
          }
          plan.push({ file, abs, kind: 'write', content, currentSha1: current.sha1 })
        }
        continue
      }
      if (current.sha1 === baselineSha) {
        plan.push({ file, abs, kind: 'noop' })
        continue
      }
      blockers.push(`文件 "${file.name}" 在此期间被外部修改`)
    }
    if (blockers.length > 0) {
      return `${blockers[0]}${blockers.length > 1 ? ` 等 ${blockers.length} 处问题` : ''}，无法安全撤销`
    }

    // 跨会话回滚阻断：内容校验通过但文件在本回合定稿后被另一 Agent 会话写入过
    // （且外部写入结果与当前文件不一致）时，阻断静态覆盖并给出冲突清单，
    // 保护并发工作成果不被静默回滚。
    const conflictTargets = plan
      .filter((item) => item.kind !== 'noop')
      .map((item) => ({
        path: item.file.path,
        abs: item.abs,
        currentSha1: item.currentSha1 ?? null
      }))
    const foreignConflicts = this.findForeignWriteConflicts(
      sessionId,
      cwd,
      meta.updatedAt ?? 0,
      conflictTargets
    )
    if (foreignConflicts.length > 0) {
      const preview = foreignConflicts.slice(0, 3).map((p) => `"${p}"`).join('、')
      return `检测到跨会话冲突：${preview}${foreignConflicts.length > 3 ? ` 等 ${foreignConflicts.length} 个文件` : ''} 在本回合后被另一 Agent 会话修改，已阻断撤销以保护并发成果`
    }

    // Each write is crash-atomic (temp + rename); failures are collected per
    // file. Successfully written files are still marked undone so the record
    // reflects the true per-file state; the retry then only revalidates the
    // remainder instead of deadlocking on files already reverted.
    const succeeded = new Set<string>()
    const failures: string[] = []
    for (const item of plan) {
      try {
        if (item.kind === 'noop') continue
        if (item.kind === 'delete') {
          await unlink(item.abs).catch((err: unknown) => {
            // Already gone counts as satisfied (idempotent retry); anything
            // else (locks, permissions) is a real failure the user must see.
            if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
          })
          succeeded.add(item.file.path)
          continue
        }
        await this.atomicWriteFile(item.abs, item.content!)
        succeeded.add(item.file.path)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        failures.push(`"${item.file.name}": ${msg}`)
      }
    }
    meta.fileStatus = meta.fileStatus ?? {}
    for (const item of plan) {
      if (item.kind === 'noop' || succeeded.has(item.file.path)) {
        meta.fileStatus[item.file.path] = 'undone'
      }
    }
    this.recomputeRecordStatus(meta)
    await this.persistFileChangeMeta(sessionId, meta)
    // 回滚本身也是工作区写入：计入时间线，供其他会话的回滚阻断参考。
    this.recordWorkspaceWrites(
      sessionId,
      cwd,
      plan
        .filter((item) => item.kind !== 'noop' && succeeded.has(item.file.path))
        .map((item) => ({ path: item.file.path, sha1: meta.baseline[item.file.path]?.sha1 ?? null }))
    )
    if (failures.length > 0) {
      return `部分文件撤销失败（${failures[0]}${failures.length > 1 ? ` 等 ${failures.length} 处` : ''}）。已成功的文件保持撤销状态，修复后可重试`
    }
    return null
  }

  public async revertFileChanges(sessionId: string, paths?: string[]): Promise<string | null> {
    return this.withFileOpsLock(sessionId, () => this.revertFileChangesCore(sessionId, paths))
  }

  /**
   * Reapply previously reverted changes — either all undone files, or only
   * the files given in `paths`. Files already at target are no-ops so partial
   * retries stay idempotent.
   */
  private async reapplyFileChangesCore(sessionId: string, paths?: string[]): Promise<string | null> {
    const active = this.activeSessions.get(sessionId)
    if (active?.isRunning) {
      return '任务正在运行，无法安全恢复，请先停止'
    }
    await this.waitForFileChangePersist(sessionId)
    const meta = await this.loadFileChanges(sessionId)
    if (!meta || meta.files.length === 0) return '没有可恢复的文件修改'
    let scope = meta.files
    if (paths && paths.length > 0) {
      const wanted = new Set(paths)
      scope = meta.files.filter((f) => wanted.has(f.path))
      if (scope.length === 0) return '所选文件不在本次修改记录中'
    }
    const undoneFiles = scope.filter((f) => this.fileStatusOf(meta, f.path) === 'undone')
    if (undoneFiles.length === 0) {
      return paths && paths.length > 0 ? null : '本次修改尚未撤销'
    }
    const rawCwd = meta.cwd ?? active?.cwd ?? ''
    const cwd = rawCwd ? resolve(rawCwd) : ''
    if (!cwd) return '无法确定工作目录'
    const keys = await Promise.all(undoneFiles.map(file => resourceKey(resolveTrackedAbsolutePath(cwd, file.path))))
    return this.writes.run(sessionId, keys, undefined, () => undefined, async () => {
      if (active?.isRunning) return '任务正在运行，请先停止'
      this.writes.exclude(keys)
      const error = await this.reapplyLocked(sessionId, cwd, meta, undoneFiles)
      if (!error) for (const key of keys) active?.fileRevisions?.delete(key)
      return error
    })
  }

  private async reapplyLocked(
    sessionId: string, cwd: string, meta: FileChangeMeta, undoneFiles: AgentTurnFileChanges['files']
  ): Promise<string | null> {
    // Validate first, then apply — same idempotent semantics as revert:
    // files already at target count as satisfied so partial retries complete.
    interface PlannedWrite {
      file: (typeof meta.files)[number]
      abs: string
      kind: 'write' | 'delete' | 'noop'
      content?: Buffer
    }
    const plan: PlannedWrite[] = []
    const blockers: string[] = []
    for (const file of undoneFiles) {
      const baseline = meta.baseline[file.path]
      const abs = resolveTrackedAbsolutePath(cwd, file.path)
      const current = await this.captureFileSnapshot(abs)
      const baselineSha = baseline?.sha1 ?? null
      const target = meta.target[file.path]
      if (!target) {
        blockers.push(`"${file.name}" 缺少修改后快照`)
        continue
      }
      if (current.sha1 === baselineSha) {
        if (target.sha1 === null) {
          plan.push({ file, abs, kind: 'delete' })
        } else {
          const blobName = meta.blobs?.[`target:${file.path}`]
          const content = blobName ? await this.readBlob(sessionId, blobName) : null
          if (content === null) {
            blockers.push(`缺少 "${file.name}" 的目标快照`)
            continue
          }
          plan.push({ file, abs, kind: 'write', content })
        }
        continue
      }
      const targetSha = target?.sha1 ?? null
      if (current.sha1 === targetSha) {
        plan.push({ file, abs, kind: 'noop' })
        continue
      }
      blockers.push(`文件 "${file.name}" 在撤销后被外部修改`)
    }
    if (blockers.length > 0) {
      return `${blockers[0]}${blockers.length > 1 ? ` 等 ${blockers.length} 处问题` : ''}，无法安全恢复`
    }

    const succeeded = new Set<string>()
    const failures: string[] = []
    for (const item of plan) {
      try {
        if (item.kind === 'noop') continue
        if (item.kind === 'delete') {
          await unlink(item.abs).catch((err: unknown) => {
            if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
          })
          succeeded.add(item.file.path)
          continue
        }
        await this.atomicWriteFile(item.abs, item.content!)
        succeeded.add(item.file.path)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        failures.push(`"${item.file.name}": ${msg}`)
      }
    }
    meta.fileStatus = meta.fileStatus ?? {}
    for (const item of plan) {
      if (item.kind === 'noop' || succeeded.has(item.file.path)) {
        meta.fileStatus[item.file.path] = 'applied'
      }
    }
    this.recomputeRecordStatus(meta)
    await this.persistFileChangeMeta(sessionId, meta)
    // 恢复（reapply）同样计入时间线：静态覆盖写入对其他会话的回滚阻断可见。
    this.recordWorkspaceWrites(
      sessionId,
      cwd,
      plan
        .filter((item) => item.kind !== 'noop' && succeeded.has(item.file.path))
        .map((item) => ({ path: item.file.path, sha1: meta.target[item.file.path]?.sha1 ?? null }))
    )
    if (failures.length > 0) {
      return `部分文件恢复失败（${failures[0]}${failures.length > 1 ? ` 等 ${failures.length} 处` : ''}）。已成功的文件保持恢复状态，修复后可重试`
    }
    return null
  }

  public async reapplyFileChanges(sessionId: string, paths?: string[]): Promise<string | null> {
    return this.withFileOpsLock(sessionId, () => this.reapplyFileChangesCore(sessionId, paths))
  }

  /** 会话 -> 归属面板（owner）映射：未声明 ownerId 的旧路径无记录，读取自动回落全局。 */
  private sessionOwners = new Map<string, string>()

  private bindSessionOwner(sessionId: string, ownerId?: string): void {
    if (ownerId) this.sessionOwners.set(sessionId, ownerId)
  }

  private ownerOfSession(sessionId?: string): string | undefined {
    return sessionId ? this.sessionOwners.get(sessionId) : undefined
  }

  public pinSession(sessionId: string): void {
    this.pinnedSessions.add(sessionId)
  }

  public unpinSession(sessionId: string): void {
    this.pinnedSessions.delete(sessionId)
  }

  private readHistoryPinnedSessionIds(): Set<string> {
    const raw = this.store.get(this.HISTORY_PINNED_SESSIONS_KEY)
    if (!Array.isArray(raw)) return new Set()
    return new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0))
  }

  private writeHistoryPinnedSessionIds(sessionIds: Set<string>): void {
    this.store.set(this.HISTORY_PINNED_SESSIONS_KEY, Array.from(sessionIds))
  }

  /** 历史列表置顶：只持久化展示优先级，不改变会话运行态或保留策略。 */
  public setSessionHistoryPinned(sessionId: string, pinned: boolean): void {
    const ids = this.readHistoryPinnedSessionIds()
    if (pinned) ids.add(sessionId)
    else ids.delete(sessionId)
    this.writeHistoryPinnedSessionIds(ids)
  }

  private getActiveModelObject(sessionId?: string, ownerId?: string): Model<Api> | undefined {
    return this.resolveActiveModelSelection(sessionId, ownerId).model
  }

  /** 当前启用供应商中真正可用（已配置凭证且未被停用）的模型键集合；与 Picker 的 available 口径一致。 */
  private getAvailableModelKeys(): Set<string> {
    const runtime = this.modelRuntime
    if (!runtime) return new Set()
    const disabled = this.getDisabledProviderIds()
    const keys = new Set<string>()
    for (const model of runtime.getAvailableSnapshot()) {
      if (!disabled.has(model.provider)) keys.add(`${model.provider}:${model.id}`)
    }
    return keys
  }

  private readModelPrefPair(prefix: string): ScopedModelPair | null {
    const providerId = this.store.get(`${prefix}providerId`)
    const modelId = this.store.get(`${prefix}modelId`)
    if (typeof providerId !== 'string' || typeof modelId !== 'string' || !providerId || !modelId) return null
    return { providerId, modelId }
  }

  private readModelPrefLayers(sessionId?: string, ownerId?: string): {
    session: ScopedModelPair | null
    pane: ScopedModelPair | null
    legacy: ScopedModelPair | null
  } {
    const legacyProvider = this.store.get('agent_active_provider')
    const legacyModel = this.store.get('agent_active_model')
    const legacy =
      typeof legacyProvider === 'string' && legacyProvider && typeof legacyModel === 'string' && legacyModel
        ? { providerId: legacyProvider, modelId: legacyModel }
        : null
    return {
      session: sessionId ? this.readModelPrefPair(`agent_session_prefs.${sessionId}.`) : null,
      pane: ownerId ? this.readModelPrefPair(`agent_pane_prefs.${ownerId}.`) : null,
      legacy
    }
  }

  private writeModelPref(
    layer: ModelPrefLayer,
    pair: ScopedModelPair,
    sessionId?: string,
    ownerId?: string
  ): void {
    if (layer === 'session') {
      if (!sessionId) return
      this.writeSessionPref('providerId', sessionId, pair.providerId)
      this.writeSessionPref('modelId', sessionId, pair.modelId)
      return
    }
    if (layer === 'pane') {
      if (!ownerId) return
      this.store.set(`agent_pane_prefs.${ownerId}.providerId`, pair.providerId)
      this.store.set(`agent_pane_prefs.${ownerId}.modelId`, pair.modelId)
      return
    }
    this.store.set('agent_active_provider', pair.providerId)
    this.store.set('agent_active_model', pair.modelId)
  }

  private readNextMessageModel(sessionId?: string): ScopedModelPair | null {
    if (!sessionId) return null
    const active = this.activeSessions.get(sessionId)
    if (active?.nextMessageModel) return active.nextMessageModel
    const providerId = this.store.get(`agent_session_prefs.${sessionId}.nextMessageProviderId`)
    const modelId = this.store.get(`agent_session_prefs.${sessionId}.nextMessageModelId`)
    if (typeof providerId !== 'string' || typeof modelId !== 'string' || !providerId || !modelId) return null
    return { providerId, modelId }
  }

  private writeNextMessageModel(
    sessionId: string,
    active: ActiveSessionEntry | undefined,
    pair: ScopedModelPair
  ): void {
    if (active) active.nextMessageModel = pair
    this.store.set(`agent_session_prefs.${sessionId}.nextMessageProviderId`, pair.providerId)
    this.store.set(`agent_session_prefs.${sessionId}.nextMessageModelId`, pair.modelId)
  }

  private readNextMessageThinkingLevel(sessionId?: string): AgentThinkingLevel | undefined {
    if (!sessionId) return undefined
    const active = this.activeSessions.get(sessionId)
    if (active?.nextMessageThinkingLevel) return active.nextMessageThinkingLevel
    const stored = this.store.get(`agent_session_prefs.${sessionId}.nextMessageThinkingLevel`)
    return typeof stored === 'string' ? (stored as AgentThinkingLevel) : undefined
  }

  private writeNextMessageThinkingLevel(
    sessionId: string,
    active: ActiveSessionEntry | undefined,
    level: AgentThinkingLevel
  ): void {
    if (active) active.nextMessageThinkingLevel = level
    this.store.set(`agent_session_prefs.${sessionId}.nextMessageThinkingLevel`, level)
  }

  private clearNextMessageModel(sessionId: string, active?: ActiveSessionEntry): void {
    if (active) active.nextMessageModel = undefined
    if (active) active.nextMessageThinkingLevel = undefined
    this.store.delete(`agent_session_prefs.${sessionId}.nextMessageProviderId`)
    this.store.delete(`agent_session_prefs.${sessionId}.nextMessageModelId`)
    this.store.delete(`agent_session_prefs.${sessionId}.nextMessageThinkingLevel`)
  }

  /** 当前 run 是否仍连续占用模型；手动暂停后这些标记都会归零。 */
  private isAgentRunActive(entry: ActiveSessionEntry): boolean {
    return Boolean(
      entry.isRunning ||
        entry.session.isStreaming ||
        entry.session.isRetrying ||
        entry.session.isCompacting ||
        (entry.promptIngress ?? 0) > 0 ||
        (entry.pendingApprovalCount ?? 0) > 0
    )
  }

  private withModelMutation<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.modelMutationChains.get(sessionId) ?? Promise.resolve()
    const run = previous.then(task, task)
    const tail = run.then(
      () => undefined,
      () => undefined
    )
    this.modelMutationChains.set(sessionId, tail)
    void tail.finally(() => {
      if (this.modelMutationChains.get(sessionId) === tail) {
        this.modelMutationChains.delete(sessionId)
      }
    })
    return run
  }

  /** 在空闲会话真正启动下一条用户消息前，原子应用运行期间暂存的模型选择。 */
  private applyNextMessageModel(sessionId: string, active: ActiveSessionEntry): Promise<void> {
    return this.withModelMutation(sessionId, () => this.applyNextMessageModelLocked(sessionId, active))
  }

  private async applyNextMessageModelLocked(sessionId: string, active: ActiveSessionEntry): Promise<void> {
    const target = this.readNextMessageModel(sessionId)
    if (!target) return
    const hit = this.pickAvailableModel(target.providerId, target.modelId, this.getAvailableModelKeys())
    if (!hit) {
      if (this.readNextMessageThinkingLevel(sessionId)) {
        this.writeConfigPref(
          'thinkingLevel',
          active.session.thinkingLevel,
          sessionId,
          this.ownerOfSession(sessionId)
        )
      }
      this.clearNextMessageModel(sessionId, active)
      this.sendRuntimeChanged('model')
      return
    }
    const pendingThinking = this.readNextMessageThinkingLevel(sessionId)
    const current = active.session.model
    if (!current || current.provider !== hit.providerId || current.id !== hit.modelId) {
      await active.session.setModel(hit.model, { persist: true })
    }
    if (pendingThinking) {
      active.session.setThinkingLevel(pendingThinking as ThinkingLevel, { persist: true })
    }
    this.writeConfigPref(
      'thinkingLevel',
      active.session.thinkingLevel,
      sessionId,
      this.ownerOfSession(sessionId)
    )
    active.providerId = hit.providerId
    active.modelId = hit.modelId
    this.writeSessionPref('providerId', sessionId, hit.providerId)
    this.writeSessionPref('modelId', sessionId, hit.modelId)
    this.clearNextMessageModel(sessionId, active)
    this.sendRuntimeChanged('model')
  }

  private modelDisplayName(providerId: string, modelId: string, preferred?: string): string {
    if (preferred) return preferred
    try {
      const model = this.modelRuntime?.getModel(providerId, modelId)
      if (model?.name) return model.name
    } catch {
      // 目录已无该模型时回落 ID，避免展示名解析影响回退本身
    }
    return modelId || providerId
  }

  private pickAvailableModel(
    providerId: string | undefined,
    modelId: string | undefined,
    availableKeys: Set<string>
  ): ResolvedModelCandidate | null {
    if (!providerId || !modelId || !availableKeys.has(`${providerId}:${modelId}`)) return null
    const model = this.modelRuntime?.getModel(providerId, modelId)
    if (!model) return null
    return {
      providerId: model.provider,
      modelId: model.id,
      name: model.name || model.id,
      model
    }
  }

  /**
   * 回退优先级：同供应商最近使用/收藏 → 同供应商目录顺序首选 → 跨供应商最近使用
   * → 跨供应商收藏 → 第一个可用模型。只要原供应商仍有可用模型，就不直接跳到别家。
   */
  private pickFallbackModel(
    stale: ScopedModelPair | null,
    availableKeys: Set<string>
  ): ResolvedModelCandidate | null {
    if (stale?.providerId) {
      const recentSameProvider = this.getRecentModels().filter(
        (model) => model.providerId === stale.providerId
      )
      for (const recent of recentSameProvider) {
        const hit = this.pickAvailableModel(recent.providerId, recent.modelId, availableKeys)
        if (hit) return hit
      }
      const favoriteSameProvider = this.getFavoriteModels().filter(
        (model) => model.providerId === stale.providerId
      )
      for (const favorite of favoriteSameProvider) {
        const hit = this.pickAvailableModel(favorite.providerId, favorite.modelId, availableKeys)
        if (hit) return hit
      }
      for (const model of this.modelRuntime?.getAvailableSnapshot() ?? []) {
        if (model.provider !== stale.providerId) continue
        const hit = this.pickAvailableModel(model.provider, model.id, availableKeys)
        if (hit) return hit
      }
    }
    for (const recent of this.getRecentModels()) {
      const hit = this.pickAvailableModel(recent.providerId, recent.modelId, availableKeys)
      if (hit) return hit
    }
    for (const favorite of this.getFavoriteModels()) {
      const hit = this.pickAvailableModel(favorite.providerId, favorite.modelId, availableKeys)
      if (hit) return hit
    }
    const first = this.firstEnabledModel()
    return first ? this.pickAvailableModel(first.providerId, first.modelId, availableKeys) : null
  }

  private findActiveSessionId(session: AgentSession): string | undefined {
    for (const [id, entry] of this.activeSessions) {
      if (entry.session === session) return id
    }
    return undefined
  }

  private queueModelFallbackNotice(
    sessionId: string | undefined,
    ownerId: string | undefined,
    fallback: AgentModelFallback
  ): void {
    const key = sessionId ? `session:${sessionId}` : ownerId ? `owner:${ownerId}` : 'global'
    if (this.pendingModelFallbackNotices.size >= 64 && !this.pendingModelFallbackNotices.has(key)) {
      let oldestKey: string | null = null
      let oldestAt = Number.POSITIVE_INFINITY
      for (const [existingKey, entry] of this.pendingModelFallbackNotices) {
        if (entry.queuedAt < oldestAt) {
          oldestAt = entry.queuedAt
          oldestKey = existingKey
        }
      }
      if (oldestKey) this.pendingModelFallbackNotices.delete(oldestKey)
    }
    this.pendingModelFallbackNotices.set(key, { fallback, queuedAt: Date.now() })
  }

  /** 只在带作用域的读取里消费提示；主进程内部的无作用域快照读取不能吞掉给 UI 的提示。 */
  private consumeModelFallbackNotice(sessionId?: string, ownerId?: string): AgentModelFallback | null {
    const now = Date.now()
    for (const [key, entry] of this.pendingModelFallbackNotices) {
      if (now - entry.queuedAt > MODEL_FALLBACK_NOTICE_TTL_MS) this.pendingModelFallbackNotices.delete(key)
    }
    const keys = sessionId
      ? [`session:${sessionId}`, ...(ownerId ? [`owner:${ownerId}`] : [])]
      : ownerId
        ? [`owner:${ownerId}`]
        : []
    for (const key of keys) {
      const entry = this.pendingModelFallbackNotices.get(key)
      if (!entry) continue
      this.pendingModelFallbackNotices.delete(key)
      return entry.fallback
    }
    return null
  }

  /**
   * 解析当前应生效的模型：活跃会话模型 > 会话偏好 > 面板偏好 > 旧全局偏好。
   * 失效的持久化选择会被解析为可用回退模型并写回原作用域，同时登记一次性提示；
   * 无任何可用模型时返回空选择（UI 显示「选择模型」并禁止发送）。
   */
  private resolveActiveModelSelection(
    sessionId?: string,
    ownerId?: string,
    persistFallback = true
  ): ResolvedActiveModel {
    const runtime = this.modelRuntime
    const empty: ResolvedActiveModel = { providerId: '', modelId: '', modelName: '', model: undefined }
    if (!runtime) return empty

    const session = this.resolveSession(sessionId)
    const effectiveSessionId = sessionId ?? (session ? this.findActiveSessionId(session) : undefined)
    const resolvedOwner = ownerId ?? (effectiveSessionId ? this.ownerOfSession(effectiveSessionId) : undefined)
    const availableKeys = this.getAvailableModelKeys()
    const prefs = this.readModelPrefLayers(effectiveSessionId, resolvedOwner)

    const toActiveModel = (hit: ResolvedModelCandidate): ResolvedActiveModel => ({
      providerId: hit.providerId,
      modelId: hit.modelId,
      modelName: hit.name,
      model: hit.model
    })
    const queueFallback = (
      hit: ResolvedModelCandidate,
      stale: ScopedModelPair,
      staleName?: string
    ): ResolvedActiveModel => {
      if (stale.providerId !== hit.providerId || stale.modelId !== hit.modelId) {
        this.queueModelFallbackNotice(effectiveSessionId, resolvedOwner, {
          fromProviderId: stale.providerId,
          fromModelId: stale.modelId,
          fromModelName: this.modelDisplayName(stale.providerId, stale.modelId, staleName),
          toProviderId: hit.providerId,
          toModelId: hit.modelId,
          toModelName: hit.name
        })
      }
      return toActiveModel(hit)
    }

    // 1) 活跃会话内存中的模型是真正会用于下一次请求的模型，优先校验它。
    const activeModel = session?.model as (Model<Api> & { name?: string }) | undefined
    if (activeModel?.provider && activeModel.id) {
      const activePair: ScopedModelPair = { providerId: activeModel.provider, modelId: activeModel.id }
      const activeAvailable = this.pickAvailableModel(activePair.providerId, activePair.modelId, availableKeys)
      if (activeAvailable) {
        const sessionPref = prefs.session
        if (
          persistFallback &&
          effectiveSessionId &&
          (!sessionPref || !this.pickAvailableModel(sessionPref.providerId, sessionPref.modelId, availableKeys))
        ) {
          this.writeModelPref('session', activePair, effectiveSessionId, resolvedOwner)
        }
        return toActiveModel(activeAvailable)
      }

      // 上一次解析可能已经把目标写进会话偏好，但尚未异步应用到活动会话对象。
      // 此时直接沿用该有效目标，避免同一次回退在后续读取中被重复提示。
      const resolvedSessionTarget = this.pickAvailableModel(
        prefs.session?.providerId,
        prefs.session?.modelId,
        availableKeys
      )
      if (resolvedSessionTarget) return toActiveModel(resolvedSessionTarget)

      const fallbackHit = this.pickFallbackModel(activePair, availableKeys)
      if (!fallbackHit) return empty
      if (!persistFallback) return toActiveModel(fallbackHit)
      const target: ScopedModelPair = { providerId: fallbackHit.providerId, modelId: fallbackHit.modelId }
      // 活动会话失效只修该会话自己的持久化选择，面板与旧全局键可能属于其他用途。
      if (effectiveSessionId) {
        this.writeModelPref('session', target, effectiveSessionId, resolvedOwner)
      } else if (resolvedOwner) {
        this.writeModelPref('pane', target, effectiveSessionId, resolvedOwner)
      } else {
        this.writeModelPref('legacy', target, effectiveSessionId, resolvedOwner)
      }
      return queueFallback(fallbackHit, activePair, activeModel.name)
    }

    // 2) 无活跃会话（草稿/未恢复）时按 会话 → 面板 → 旧全局 的优先级读取已保存选择。
    const storedLayers = (
      [
        { layer: 'session' as const, pair: prefs.session },
        { layer: 'pane' as const, pair: prefs.pane },
        { layer: 'legacy' as const, pair: prefs.legacy }
      ]
    ).filter(
      (entry): entry is { layer: ModelPrefLayer; pair: ScopedModelPair } => Boolean(entry.pair)
    )
    const authoritative = storedLayers[0]
    if (!authoritative) {
      const first = this.pickFallbackModel(null, availableKeys)
      return first ? toActiveModel(first) : empty
    }
    const authoritativeAvailable = this.pickAvailableModel(
      authoritative.pair.providerId,
      authoritative.pair.modelId,
      availableKeys
    )
    if (authoritativeAvailable) return toActiveModel(authoritativeAvailable)

    const fallbackHit = this.pickFallbackModel(authoritative.pair, availableKeys)
    if (!fallbackHit) return empty
    if (!persistFallback) return toActiveModel(fallbackHit)
    const target: ScopedModelPair = { providerId: fallbackHit.providerId, modelId: fallbackHit.modelId }
    // 草稿/未恢复态只回退并写回实际命中的权威层，不顺手覆盖面板、全局或新会话层。
    this.writeModelPref(authoritative.layer, target, effectiveSessionId, resolvedOwner)
    return queueFallback(fallbackHit, authoritative.pair)
  }

  /**
   * 发送/继续/压缩前校正活动会话模型：目录刷新后会话仍持有已退役模型对象时，
   * 先把它绑到统一解析出的可用模型上，避免请求打到死模型或由 pi 内核静默挑选。
   */
  private async ensureActiveSessionModel(sessionId: string): Promise<void> {
    const entry = this.activeSessions.get(sessionId)
    const runtime = this.modelRuntime
    if (!entry) return
    if (!runtime) throw new Error(AGENT_NO_AVAILABLE_MODEL_MESSAGE)
    const resolved = this.resolveActiveModelSelection(sessionId, this.ownerOfSession(sessionId))
    if (!resolved.providerId || !resolved.modelId || !resolved.model) {
      throw new Error(AGENT_NO_AVAILABLE_MODEL_MESSAGE)
    }
    const current = entry.session.model
    if (current && current.provider === resolved.providerId && current.id === resolved.modelId) {
      entry.providerId = resolved.providerId
      entry.modelId = resolved.modelId
      return
    }
    await entry.session.setModel(resolved.model, { persist: true })
    entry.providerId = resolved.providerId
    entry.modelId = resolved.modelId
    this.writeSessionPref('providerId', sessionId, resolved.providerId)
    this.writeSessionPref('modelId', sessionId, resolved.modelId)
  }

  private wireSession(
    sessionId: string,
    session: AgentSession,
    cwd: string,
    permissionMode: PermissionMode = 'auto',
    worker?: WorkerWireContext
  ): ActiveSessionEntry {
    archiveNormalizedBrowserScreenshots(session.agent, (bytes, mimeType) => this.sessionAssets.saveImage(sessionId, bytes, mimeType))
    // Worker 会话的审批按父会话路由（渲染层按父会话实例呈现归因头），
    // 归因字段让审批卡片能标明"来自 Worker xxx"；父会话的审批无归因字段。
    const approvalSessionId = worker?.parentSessionId ?? sessionId
    const approvalAttribution: ApprovalAttribution | undefined = worker
      ? { workerId: worker.workerId, workerSessionId: sessionId, workerMeta: { ...worker.workerMeta } }
      : undefined
    // pi 先依次准备整批工具，再并行 execute。准备期间持锁会让反序批次互等。
    const prepared = new Map<string, PreparedWrite>()
    const wrapped = new WeakSet<object>()
    session.agent.beforeToolCall = async (context, signal) => {
      const active = this.activeSessions.get(sessionId)
      const currentMode = active?.permissionMode ?? 'auto'

      const toolName = (context.toolCall.name || '').toLowerCase()
      const args = (context.args as Record<string, unknown>) ?? {}


      const activeBefore = this.activeSessions.get(sessionId)
      if (activeBefore) {
        activeBefore.pendingApprovalCount = (activeBefore.pendingApprovalCount ?? 0) + 1
      }
      let shellWrites: ShellWrites | undefined
      let check: Awaited<ReturnType<PermissionEngine['checkOrRequestApproval']>>
      try {
        // 三段式审批管线：规则评估（硬性拒绝/白名单/AST 分析）→ 灰色地带优先走
        // 模型审批（自动模式且已启用时）→ 模型不可判/出错/超时回落人工确认。
        // 人工专属豁免（决定性浏览器动作）不进入模型审批。全放行下的人工确认
        // 卡可附带仅解释调用，但它发生在卡片发出之后，不参与这里的放行判定。
        const evaluation = await this.permissionEngine.checkToolPermissionAsync(
          currentMode,
          context.toolCall.name,
          args,
          cwd
        )
        shellWrites = evaluation.shellWrites
        if (evaluation.allowed) {
          check = { allowed: true, readOnlyCommand: evaluation.readOnlyCommand }
        } else if (!evaluation.needsApproval) {
          check = { allowed: false, reason: evaluation.reason, readOnlyCommand: evaluation.readOnlyCommand }
        } else {
          // 模型裁决三态：approve 直接放行；deny 理由喂回 agent 换路重试；
          // ask（不确定）转人工并携带模型撰写的影响解释；null = 模型不可用/
          // 失败/超时，回落人工但无模型解释。readOnlyCommand 来自规则管线的
          // AST 分析，模型裁决不覆盖该事实。
          let resolved: Awaited<ReturnType<PermissionEngine['checkOrRequestApproval']>> | null = null
          let modelExplanation: string | undefined
          if (parseMode(currentMode) === 'auto' && !evaluation.humanOnly) {
            const modelVerdict = await this.tryModelApproval(sessionId, {
              toolName,
              args,
              toolCallId: context.toolCall.id,
              cwd
            })
            if (modelVerdict?.kind === 'approve') {
              resolved = { allowed: true, readOnlyCommand: evaluation.readOnlyCommand }
            } else if (modelVerdict?.kind === 'deny') {
              resolved = { allowed: false, reason: modelVerdict.reason, readOnlyCommand: evaluation.readOnlyCommand }
            } else if (modelVerdict?.kind === 'ask') {
              modelExplanation = modelVerdict.explanation
            }
          }
          check =
            resolved ??
            (await this.permissionEngine.requestHumanApproval({
              sessionId: approvalSessionId,
              toolCallId: context.toolCall.id,
              toolName: context.toolCall.name,
              args,
              check: evaluation,
              attribution: approvalAttribution,
              ...(modelExplanation ? { modelExplanation } : {}),
              ...(parseMode(currentMode) === 'bypass' && !modelExplanation
                ? {
                    explain: () =>
                      this.explainApproval(sessionId, {
                        toolName,
                        args,
                        cwd,
                        toolCallId: context.toolCall.id
                      })
                  }
                : {})
            }))
        }
      } finally {
        const activeAfter = this.activeSessions.get(sessionId)
        if (activeAfter && activeAfter.pendingApprovalCount) {
          activeAfter.pendingApprovalCount = Math.max(0, activeAfter.pendingApprovalCount - 1)
        }
      }


      if (!check.allowed) {
        return {
          block: true,
          reason: check.reason || 'Action denied by security policy or user'
        }
      }

      if (!active || signal?.aborted) return { block: true, reason: '会话已结束' }
      if (toolName === 'read' || FILE_MUTATION_TOOLS.has(toolName) || toolName === 'write_memory' ||
          (SHELL_TOOLS.has(toolName) && !check.readOnlyCommand)) {
        const tool = context.context.tools?.find(item => item.name === context.toolCall.name)
        if (!tool) return { block: true, reason: '找不到待执行工具' }
        const plan = await this.prepareWrite(cwd, toolName, args, shellWrites)
        prepared.set(context.toolCall.id, plan)
        if (!wrapped.has(tool)) {
          const execute = tool.execute.bind(tool)
          tool.execute = async (id, params, abort, update) => {
            const pending = prepared.get(id)
            const run = () => execute(id, params, abort, update)
            if (!pending) {
              if (SHELL_TOOLS.has(toolName) || toolName === 'read') return run()
              throw new Error('缺少写入上下文，请重试')
            }
            prepared.delete(id)
            return this.executeTrackedTool(sessionId, active, id, toolName, pending, abort, run)
          }
          wrapped.add(tool)
        }
      }

      return undefined
    }

    const unsubscribe = session.subscribe((event: AgentSessionEvent) => {
      const active = this.activeSessions.get(sessionId)
      if (active) {
        active.updatedAt = Date.now()
        // 执行相位追踪：决定追加输入走中断式 steer（llm 生成期）还是
        // 内核边界注入（tools/settling）。phase 只在 assistant 消息生命周期
        // 与工具执行边界切换；user/toolResult 的 message_start/end 不影响。
        if (event.type === 'message_start') {
          const role = (event.message as { role?: string } | undefined)?.role
          if (role === 'assistant') {
            active.agentPhase = 'llm'
            active.latestPartialText = ''
          }
        } else if (event.type === 'message_update') {
          if (active.agentPhase === 'llm') {
            active.latestPartialText = this.extractTextParts(
              (event.message as { content?: unknown } | undefined)?.content
            )
          }
        } else if (event.type === 'message_end') {
          const role = (event.message as { role?: string } | undefined)?.role
          if (role === 'assistant') {
            active.agentPhase = 'settling'
          }
        } else if (event.type === 'tool_execution_start') {
          active.agentPhase = 'tools'
        } else if (event.type === 'agent_end' || event.type === 'agent_settled') {
          active.agentPhase = 'settling'
          active.latestPartialText = ''
        }
        if (event.type === 'agent_start') {
          active.isRunning = true
          // Flush any leftover accumulator from a previous abnormal run, then start fresh
          // for this user prompt run. Individual LLM tool loops (`turn_start`/`turn_end`)
          // accumulate into this same record instead of overwriting it.
          this.scheduleFinalizeTurnFileChanges(sessionId, active)
          this.resetTurnFileChangeState(active)
          active.runLastErrorMessage = undefined
        } else if (event.type === 'agent_end' || event.type === 'agent_settled') {
          const willRetry =
            event.type === 'agent_end' && Boolean((event as { willRetry?: boolean }).willRetry)
          if (!willRetry) {
            active.isRunning = false
            prepared.clear()
            this.writes.cancelSession(sessionId)
            this.scheduleFinalizeTurnFileChanges(sessionId, active)
          }
          if (event.type === 'agent_end' && active.providerId) {
            this.quotaService.invalidate(active.providerId)
            void this.refreshProviderQuota(active.providerId, false).catch(() => undefined)
          }
          if (event.type === 'agent_settled') {
            // agent_settled 是自动压缩/重试/续跑全部结束后的唯一干净边界，
            // 在这里执行排队的手动压缩不会打断任何执行中的回合。
            this.flushPendingManualCompact(sessionId, active)
            setImmediate(() => {
              const entry = this.activeSessions.get(sessionId)
              if (entry) this.pumpCompactionPromptQueue(sessionId, entry)
            })
          }
        }
        if (event.type === 'message_end' && event.message.role === 'assistant') {
          const assistantMsg = event.message as { stopReason?: string; errorMessage?: string }
          if (assistantMsg.stopReason === 'error' && assistantMsg.errorMessage) {
            active.runLastErrorMessage = assistantMsg.errorMessage
          } else if (assistantMsg.stopReason !== 'error') {
            // 同 run 内后续回合成功（排队 followUp/续跑）覆盖中间失败：
            // 通知按 run 的最终结局判定，重试成功的中间错误不报警。
            active.runLastErrorMessage = undefined
          }
        }
        if (event.type === 'agent_settled' && !worker) {
          this.maybeNotifyRunSettled(sessionId, active, Boolean((event as { aborted?: boolean }).aborted))
        }
        if (event.type === 'compaction_end') {
          // 自动压缩路径在 finally 才清理控制器（emit compaction_end 在前），
          // 同步起泵会把"压缩仍在进行"误判为重试链而永久搁置；推迟一个宏任务，
          // 让内核 finally 先落地。手动压缩虽先清后 emit，同走此路径无妨。
          setImmediate(() => {
            const entry = this.activeSessions.get(sessionId)
            if (entry) this.pumpCompactionPromptQueue(sessionId, entry)
          })
        }
        if (event.type === 'message_end' && event.message.role === 'user') {
          let resolvedUserText: string | undefined
          if (active.pendingRawUserInputs && active.pendingRawUserInputs.length > 0) {
            const msgText = this.extractRawUserText(event.message.content)
            const idx = active.pendingRawUserInputs.findIndex((item) => item.matchesExpanded(msgText))
            if (idx >= 0) {
              const [matched] = active.pendingRawUserInputs.splice(idx, 1)
              resolvedUserText = matched.rawInput
              // 内核在 _emit 同步通知订阅者之后才 appendMessage 落盘——此刻
              // getLeafId() 读到的是上一条 entry，按键记录会整体错位一位
              // （rewind/回看还原落空，退化为 collapseExpandedSkillBlocks 兜底，
              //  对 interrupt 的 XML 包装完全失效）。延迟到 setImmediate：
              // 落盘在同 tick 内紧随其后完成，此时 leaf 恰为该 user entry。
              // 用内容比对兜底，投递事件密集交错时错位会被识别并放弃记录，
              // 宁可不记也不错记（错记会把 raw 文本安到别人的气泡上）。
              const deferredText = msgText
              const deferredRaw = matched.rawInput
              const deferredActive = active
              setImmediate(() => {
                if (this.activeSessions.get(sessionId) !== deferredActive) return
                const leafId = deferredActive.session.sessionManager.getLeafId()
                if (!leafId) return
                const leafEntry = deferredActive.session.sessionManager.getEntry(leafId)
                if (!leafEntry || leafEntry.type !== 'message' || leafEntry.message.role !== 'user') return
                const leafText = this.extractRawUserText(leafEntry.message.content)
                if (leafText !== deferredText) return
                deferredActive.rawUserInputByEntryId ??= new Map()
                deferredActive.rawUserInputByEntryId.set(leafId, deferredRaw)
                try {
                  deferredActive.session.sessionManager.appendCustomEntry(USER_RAW_INPUT_CUSTOM_TYPE, {
                    entryId: leafId,
                    rawText: deferredRaw
                  } satisfies UserRawInputCustomData)
                } catch {
                  // Best-effort; in-memory map & collapseExpandedSkillBlocks cover fallback.
                }
              })
            }
          }
          if (!active.title) {
            const text = resolvedUserText ?? this.extractUserText(event.message.content)
            if (text) {
              active.title = text
              // 截断标题先行落位（失败兜底），随后异步尝试 AI 命名覆盖。
              active.firstUserTurnText = text
              this.maybeGenerateSessionTitle(sessionId, active, text)
            }
          }
          // Keep turnCounter aligned with live user messages. If a steering/follow-up
          // user message arrives mid-run after files were already mutated, finalize the
          // previous user turn first so each user prompt owns its own change set.
          const userCount = this.getLiveUserTurnCount(active)
          const hasWork =
            Boolean(active.turnFileChanges && active.turnFileChanges.files.length > 0) ||
            Boolean(active.shellWriteExecuted)
          if (hasWork && active.turnCounter && userCount > active.turnCounter) {
            this.scheduleFinalizeTurnFileChanges(sessionId, active)
            this.resetTurnFileChangeState(active, userCount)
          } else if (userCount > 0) {
            active.turnCounter = userCount
          }
        }

        if (event.type === 'turn_start') {
          // Do NOT reset `turnFileChanges` on `turn_start`: a single user prompt often
          // spans many LLM tool-call turns (`turn_start` → `turn_end`), and all edits
          // across those sub-turns belong to the same user-visible reply.
          this.ensureTurnFileChangeState(active)
        } else if (event.type === 'tool_execution_end') {
          prepared.delete(event.toolCallId)
        }
      }

      // 父会话生命周期喂养：通知闸门的时序与压缩防线依赖这些信号；
      // 按 sessionId 精确路由。Worker 会话不喂养——当前不支持嵌套派发。
      if (!worker) {
        if (event.type === 'agent_start') {
          this.subagentService.onParentAgentStart(sessionId)
        } else if (event.type === 'agent_settled') {
          this.subagentService.onParentAgentSettled(sessionId)
        } else if (event.type === 'compaction_end') {
          this.subagentService.onParentCompactionEnd(sessionId)
        }
      }

      if (worker) {
        this.forwardEvent(sessionId, event, {
          emitSessionId: worker.parentSessionId,
          attribution: {
            workerId: worker.workerId,
            workerSessionId: sessionId,
            workerMeta: { ...worker.workerMeta }
          }
        })
      } else {
        this.forwardEvent(sessionId, event)
      }
    })

    const entry: ActiveSessionEntry = {
      session,
      cwd,
      permissionMode,
      modelId: session.model?.id ?? '',
      providerId: (session.model as { provider?: string } | undefined)?.provider ?? '',
      nextMessageModel: this.readNextMessageModel(sessionId) ?? undefined,
      nextMessageThinkingLevel: this.readNextMessageThinkingLevel(sessionId),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      unsubscribe,
      rawUserInputByEntryId: this.loadRawUserInputsFromSession(session.sessionManager)
    }
    if (worker) {
      entry.workerOwned = { workerId: worker.workerId }
    }

    this.activeSessions.delete(sessionId)
    this.activeSessions.set(sessionId, entry)
    this.evictIdleSessions(sessionId)
    return entry
  }

  private touchActiveSession(sessionId: string): ActiveSessionEntry | undefined {
    const entry = this.activeSessions.get(sessionId)
    if (entry) {
      this.activeSessions.delete(sessionId)
      this.activeSessions.set(sessionId, entry)
    }
    return entry
  }

  /** 忙碌会话不可被淘汰：正在运行、有待审批、正在执行压缩（会写会话文件）、
   *  有暂存待补发的用户消息，或正处于 prompt 入站管线中。
   *  名下有活跃 Worker 的父会话同样不可淘汰：完成通知靠内存中的父会话投递——
   *  会话对象被 dispose 后 followUp 注入永久丢失（磁盘可恢复但注入时机已过）。 */
  private isSessionBusyEntry(entry: ActiveSessionEntry, sessionId?: string): boolean {
    if (!entry.workerOwned) {
      for (const worker of this.subagentService.listByParent(sessionId ?? '')) {
        if (worker.currentRun.active) return true
      }
    }
    return (
      !!entry.isRunning ||
      entry.session.isRetrying ||
      (entry.pendingApprovalCount ?? 0) > 0 ||
      entry.session.isCompacting ||
      (entry.pendingCompactionPrompts?.length ?? 0) > 0 ||
      !!entry.compactionPromptsDraining ||
      (entry.promptIngress ?? 0) > 0
    )
  }

  private evictIdleSessions(protectSessionId?: string): void {
    let idleCount = 0
    for (const [id, entry] of this.activeSessions.entries()) {
      const busy = this.isSessionBusyEntry(entry, id)
      // pinned（UI 挂载中）与 worker 会话不占空闲额度也不被淘汰：
      // worker 常态 idle 等 resume，入池即成首选淘汰对象，retention 承诺形同虚设；
      // 其生命周期由内核 retention sweep / 父会话销毁级联统一管理。
      if (!busy && !this.pinnedSessions.has(id) && !entry.workerOwned) idleCount++
    }
    if (idleCount <= MAX_IDLE_ACTIVE_SESSIONS) return

    for (const [id, entry] of this.activeSessions.entries()) {
      if (idleCount <= MAX_IDLE_ACTIVE_SESSIONS) break
      if (id === protectSessionId) continue
      if (this.pinnedSessions.has(id)) continue
      if (entry.workerOwned) continue
      const busy = this.isSessionBusyEntry(entry, id)
      if (busy) continue
      this.clearPendingMessageUpdate(id)
      this.writes.endScan(entry.scanWindow)
      this.writes.cancelSession(id)
      try {
        entry.unsubscribe()
      } catch {
        // intentionally ignored
      }
      // dispose 不会关闭 MCP transport。
      void closeMcpTransports(id)
      try {
        entry.session.dispose()
      } catch {
        // intentionally ignored
      }
      this.activeSessions.delete(id)
      idleCount--
    }
  }

  public async newSession(cwd?: string, options?: { ownerId?: string; pinned?: boolean }): Promise<{ sessionId: string; permissionMode: PermissionMode }> {
    if (!this.modelRegistry || !this.modelRuntime) {
      await this.init()
    }
    await mkdir(this.sessionsDir, { recursive: true })

    const { SessionManager, createAgentSession } = await this.getPi()

    const resolvedCwd = cwd && cwd.trim() ? cwd.trim() : process.cwd()
    const sessionManager = SessionManager.create(resolvedCwd, this.sessionsDir, undefined, this.sessionAssets.imageCodec(() => true))
    const sessionId = sessionManager.getSessionId()
    const saveAsset = this.sessionAssets.forSession(sessionId, true)
    const modelObj = this.getActiveModelObject(sessionId, options?.ownerId)
    if (!modelObj) throw new Error(AGENT_NO_AVAILABLE_MODEL_MESSAGE)

    await this.resolveShellConfigForPrompt()
    const shellTool = shellToolForPlatform()
    const envPrompt = shellEnvironmentPrompt(resolvedCwd, [shellTool], () => this.resolveShellExecutable() ?? '')

    const resourceLoader = new AgentResourceLoader({
      cwd: resolvedCwd,
      agentDir: this.agentDir,
      appendSystemPrompt: [envPrompt, fileReadingGuidancePrompt(), memorySystemPrompt(), workerDelegationGuidancePrompt()],
      extraSkillDirs: this.resolveSkillDirs(),
      disabledSkillNames: this.getDisabledSkills(),
      stripMemoryIndex: true,
      extensionFactories: await this.buildSessionExtensions(sessionId, resolvedCwd)
    })
    await resourceLoader.reload()

    const { session } = await createAgentSession({
      cwd: resolvedCwd,
      agentDir: this.agentDir,
      modelRuntime: this.modelRuntime ?? undefined,
      model: modelObj,
      thinkingLevel: this.resolveThinkingLevel(sessionId, options?.ownerId),
      sessionManager,
      resourceLoader: resourceLoader.getRawLoader(),
      settingsManager: (await this.getPi()).SettingsManager.create(resolvedCwd, this.agentDir),
      excludeTools: excludedShellTools(),
      tools: shellToolModifiers(),
      customTools: [await createWebSearchTool(), await createWebFetchTool(saveAsset), await createImageGenTool(resolvedCwd), await createMemoryTool(resolvedCwd, this.agentDir), await this.shellCustomTool(cwd && cwd.trim() ? cwd : process.cwd())]
        .concat(await createBrowserUseTools(saveAsset, join(this.agentDir, 'browser-shots', 'downloads'), resolvedCwd, true))
        .concat(await createWebAiTools(resolvedCwd) as never[])
        .concat(await this.createParentWorkerToolSet(sessionId) as never[])
    })

    await this.bindMcpExtensions(sessionId, session)

    const wiredEntry = this.wireSession(sessionId, session, resolvedCwd, this.resolvePermissionMode(sessionId, options?.ownerId))
    this.bindSessionOwner(sessionId, options?.ownerId)
    // 会话创建即固化会话级配置快照：后续面板切换不影响其他会话的恢复
    // 注意 writeSessionPref 参数顺序为 (key, sessionId, value)——历史上此处
    // 误写为 (key, value, sessionId)，导致快照从未落盘且污染 agent_session_prefs
    // （偏好值成为外层键、会话 id 成为叶子值），启动时的迁移例程负责回收存量垃圾。
    this.writeSessionPref('permissionMode', sessionId, this.resolvePermissionMode(sessionId, options?.ownerId))
    this.writeSessionPref('thinkingLevel', sessionId, this.resolveThinkingLevel(sessionId, options?.ownerId))
    if (modelObj) {
      this.writeSessionPref('providerId', sessionId, (modelObj as { provider?: string }).provider ?? '')
      this.writeSessionPref('modelId', sessionId, modelObj.id)
    }
    this.writeCurrentSession(sessionId, options?.ownerId)
    if (options?.pinned) this.pinnedSessions.add(sessionId)

    // 返回权威 permissionMode：渲染层创建会话后以此覆盖显示态，
    // 与 resumeSession 路径对称，避免 UI 内存态与审批实际取值脱钩。
    return { sessionId, permissionMode: wiredEntry.permissionMode }
  }

  public async resumeSession(sessionId: string, options?: { ownerId?: string; pinned?: boolean }): Promise<Record<string, unknown>> {
    if (!this.modelRegistry || !this.modelRuntime) {
      await this.init()
    }

    if (options?.pinned) this.pinnedSessions.add(sessionId)

    const existing = this.touchActiveSession(sessionId)
    if (existing) {
      // Worker 会话由内核统一管理生命周期（resume 语义是 spawnWorker 续跑），
      // 普通 resume 一旦接线会装配父侧三工具且无 worker 上下文——突破防递归边界。
      if (existing.workerOwned) {
        throw new Error('该会话是 Worker（子 Agent）内部会话，不支持直接恢复；请通过 Worker 继续运行入口操作')
      }
      const forkOrigin = await this.resolveForkOrigin(existing.session.sessionManager)
      this.writeCurrentSession(sessionId, options?.ownerId)
      const activeModel = this.getActiveModelInfo(sessionId, options?.ownerId)
      const liveSteering = existing.session.getSteeringMessages()
      const liveFollowUp = existing.session.getFollowUpMessages()
      if (existing.queuedShadowSteer && existing.queuedShadowSteer.length > liveSteering.length) {
        existing.queuedShadowSteer = existing.queuedShadowSteer.slice(existing.queuedShadowSteer.length - liveSteering.length)
      }
      if (existing.queuedShadowFollowUp && existing.queuedShadowFollowUp.length > liveFollowUp.length) {
        existing.queuedShadowFollowUp = existing.queuedShadowFollowUp.slice(existing.queuedShadowFollowUp.length - liveFollowUp.length)
      }
      return {
        sessionId,
        messages: this.sanitizeMessagesForDisplay(existing),
        permissionMode: existing.permissionMode,
        model: activeModel.modelId,
        provider: activeModel.providerId,
        cwd: existing.cwd,
        thinkingLevel: this.resolveThinkingLevel(sessionId, options?.ownerId),
        pinned: this.pinnedSessions.has(sessionId),
        // 会话是否仍在主进程内存中运行（如恢复发生在长任务 mid-flight）。
        // 渲染层恢复消息时需要它来决定 assistant 条目该标 running 还是 complete，
        // 否则运行中的 image_gen/web_search 工具会被恢复成"已完成但无结果"的假成功。
        isRunning: existing.isRunning === true,
        pendingApprovals: this.permissionEngine.getPendingApprovals(sessionId),
        forkOrigin,
        queuedSteering: liveSteering.map((t, i) => ({
          text: this.resolveQueuedText(existing, t, false),
          images: existing.queuedShadowSteer?.[i]?.images
        })),
        queuedFollowUp: liveFollowUp.map((t, i) => ({
          text: this.resolveQueuedText(existing, t, false),
          images: existing.queuedShadowFollowUp?.[i]?.images
        }))
      }
    }

    const { SessionManager, createAgentSession } = await this.getPi()

    const sessionFile = await this.findSessionFile(sessionId)

    if (!sessionFile) {
      throw new Error(`Session ${sessionId} not found on disk`)
    }

    const sessionManager = SessionManager.open(sessionFile, this.sessionsDir, undefined, this.sessionAssets.imageCodec())
    const cwd = sessionManager.getCwd() || process.cwd()
    const externalImages = this.sessionAssets.usesImageReferences(sessionManager.getHeader())
    const saveAsset = this.sessionAssets.forSession(sessionId, externalImages)

    // 同上防线的磁盘分支：经会话文件路径迂回恢复 worker 会话时，
    // wireSession 没有 worker 上下文，会装上父侧派发工具形成嵌套派发。
    if (this.inspectWorkerOriginState(sessionManager)) {
      throw new Error('该会话是 Worker（子 Agent）内部会话，不支持直接恢复；请通过 Worker 继续运行入口操作')
    }

    await this.resolveShellConfigForPrompt()
    const shellTool = shellToolForPlatform()
    const envPrompt = shellEnvironmentPrompt(cwd, [shellTool], () => this.resolveShellExecutable() ?? '')

    const resourceLoader = new AgentResourceLoader({
      cwd,
      agentDir: this.agentDir,
      appendSystemPrompt: [envPrompt, fileReadingGuidancePrompt(), memorySystemPrompt(), workerDelegationGuidancePrompt()],
      extraSkillDirs: this.resolveSkillDirs(),
      disabledSkillNames: this.getDisabledSkills(),
      stripMemoryIndex: true,
      extensionFactories: await this.buildSessionExtensions(sessionId, cwd)
    })
    await resourceLoader.reload()

    // 恢复会话的模型/思考强度以会话级持久化为准（多面板互不覆盖），
    // 其次面板级，最后才是旧全局键——修复"恢复旧会话被当前全局模型覆盖"的串扰。
    const modelObj = this.getActiveModelObject(sessionId, options?.ownerId)

    const { session } = await createAgentSession({
      cwd,
      agentDir: this.agentDir,
      modelRuntime: this.modelRuntime ?? undefined,
      model: modelObj,
      thinkingLevel: this.resolveThinkingLevel(sessionId, options?.ownerId),
      sessionManager,
      resourceLoader: resourceLoader.getRawLoader(),
      settingsManager: (await this.getPi()).SettingsManager.create(cwd, this.agentDir),
      excludeTools: excludedShellTools(),
      tools: shellToolModifiers(),
      customTools: [await createWebSearchTool(), await createWebFetchTool(saveAsset), await createImageGenTool(cwd), await createMemoryTool(cwd, this.agentDir), await this.shellCustomTool(cwd && cwd.trim() ? cwd : process.cwd())]
        .concat(await createBrowserUseTools(saveAsset, join(this.agentDir, 'browser-shots', 'downloads'), cwd, externalImages))
        .concat(await createWebAiTools(cwd) as never[])
        .concat(await this.createParentWorkerToolSet(sessionId) as never[])
    })

    await this.bindMcpExtensions(sessionId, session)

    const entry = this.wireSession(sessionId, session, cwd, this.resolvePermissionMode(sessionId, options?.ownerId))
    this.bindSessionOwner(sessionId, options?.ownerId)
    this.writeCurrentSession(sessionId, options?.ownerId)
    const forkOrigin = await this.resolveForkOrigin(session.sessionManager)

    return {
      sessionId,
      messages: this.sanitizeMessagesForDisplay(entry),
      permissionMode: entry.permissionMode,
      model: entry.modelId,
      provider: entry.providerId,
      cwd: entry.cwd,
      thinkingLevel: this.resolveThinkingLevel(sessionId, options?.ownerId),
      pinned: this.pinnedSessions.has(sessionId),
      isRunning: false,
      pendingApprovals: this.permissionEngine.getPendingApprovals(sessionId),
      forkOrigin
    }
  }

  /**
   * pi-coding-agent 的 `_expandSkillCommand` 仅识别消息开头且以空格分隔的单个 `/skill:name`。
   * 当用户在已有文本/附件后输入 `/` 选择 skill、skill 后紧跟换行、或一条消息包含多个 skill 时，
   * 在此统一前置（单个）或展开（多个）已加载的 skill，保证任意位置触发的 skill 都能生效。
   * 同时返回匹配器，用于把展开后的消息关联回原始用户输入（供撤回、队列恢复、历史回看使用）。
   */
  private async normalizeSkillCommands(
    session: AgentSession,
    text: string
  ): Promise<{
    prompt: string
    pendingRawInput?: PendingRawUserInput
  }> {
    const skills = session.resourceLoader?.getSkills?.().skills ?? []
    if (!skills.length || !text.includes('/skill:')) return { prompt: text }

    const skillMap = new Map(skills.map((s) => [s.name, s]))
    const hits: Array<{ skill: (typeof skills)[number]; start: number; end: number }> = []
    for (const match of text.matchAll(/(?:^|\s)(\/skill:([^\s/]+))(?=\s|$)/g)) {
      const token = match[1]
      const name = match[2]
      const skill = skillMap.get(name)
      if (!skill) continue
      const start = match.index + (match[0].length - token.length)
      hits.push({ skill, start, end: start + token.length })
    }
    if (hits.length === 0) return { prompt: text }

    const stripRanges = (src: string, ranges: Array<{ start: number; end: number }>): string => {
      let out = ''
      let cursor = 0
      for (const r of ranges) {
        let before = src.slice(cursor, r.start)
        const afterStart = r.end
        const nextChar = src[afterStart]
        if (/[ \t]+$/.test(before) && (nextChar === ' ' || nextChar === '\t' || nextChar === '\n' || nextChar === '\r' || nextChar === undefined)) {
          before = before.replace(/[ \t]+$/, '')
        }
        out += before
        cursor = afterStart
        if ((out === '' || out.endsWith('\n')) && (src[cursor] === ' ' || src[cursor] === '\t')) {
          while (src[cursor] === ' ' || src[cursor] === '\t') cursor++
        }
      }
      out += src.slice(cursor)
      return out.trim()
    }

    const rest = stripRanges(text, hits)
    if (hits.length === 1) {
      const skill = hits[0].skill
      const cmd = `/skill:${skill.name}`
      const isAlreadyLeading =
        hits[0].start === 0 && (hits[0].end === text.length || text[hits[0].end] === ' ')
      const prompt = isAlreadyLeading ? text : rest ? `${cmd} ${rest}` : cmd
      const expectedHead = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n`
      const expectedTail = rest ? `\n</skill>\n\n${rest}` : '\n</skill>'
      return {
        prompt,
        pendingRawInput: {
          rawInput: text,
          matchesExpanded: (expanded: string) =>
            expanded.startsWith(expectedHead) &&
            (expanded.endsWith(expectedTail) || expanded.includes(`${expectedTail}\n\n`))
        }
      }
    }

    const blocks: string[] = []
    const unexpanded: string[] = []
    for (const { skill } of hits) {
      try {
        const raw = await readFile(skill.filePath, 'utf-8')
        const body = raw.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim()
        blocks.push(
          `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`
        )
      } catch {
        unexpanded.push(`/skill:${skill.name}`)
      }
    }
    const bodyText = [...unexpanded, rest].filter(Boolean).join(' ')
    if (blocks.length === 0) return { prompt: bodyText || text }
    const expandedPrompt = bodyText ? `${blocks.join('\n\n')}\n\n${bodyText}` : blocks.join('\n\n')
    return {
      prompt: expandedPrompt,
      pendingRawInput: {
        rawInput: text,
        matchesExpanded: (expanded: string) =>
          expanded === expandedPrompt || expanded.startsWith(`${expandedPrompt}\n\n`)
      }
    }
  }

  public async prompt(
    sessionId: string,
    promptText: string,
    attachments?: string[],
    streamingBehavior?: 'steer' | 'followUp',
    images?: Array<{ data: string; mimeType: string }>,
    editorContext?: AgentEditorContext
  ): Promise<void> {
    let active = this.touchActiveSession(sessionId)
    if (!active) {
      await this.resumeSession(sessionId)
      active = this.touchActiveSession(sessionId)
    }

    if (!active) {
      throw new Error(`Cannot prompt inactive session: ${sessionId}`)
    }

    // 压缩执行期间 pi 会硬拒绝 prompt()（"Cannot submit a prompt while compaction is in progress"），
    // 用户消息不能丢：暂存完整入参，待 compaction_end 后按序补发。
    if (active.session.isCompacting) {
      active.pendingCompactionPrompts ??= []
      active.pendingCompactionPrompts.push({ promptText, attachments, streamingBehavior, images, editorContext })
      return
    }

    // 全部输入统一串行化入链（空链时立即执行，微任务延迟可忽略）：
    // 中断式 steer 内含 abort→settled→重发窗口，并发提交若不打散，两条消息
    // 会各自触发 abort 互相踩踏；preflight 窗口（isStreaming 尚未置位）同理。
    // promptLocked 在执行点重新评估 isStreaming/压缩/相位，时序竞争全部收敛。
    const run = (active.interruptChain ?? Promise.resolve()).then(() =>
      this.promptLocked(sessionId, promptText, attachments, streamingBehavior, images, editorContext)
    )
    active.interruptChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** prompt() 的串行临界区内核：在 mutex 保护下评估相位并分派。
   *  压缩判断在这里复查——链上等待期间压缩可能已经开始。 */
  private async promptLocked(
    sessionId: string,
    promptText: string,
    attachments?: string[],
    streamingBehavior?: 'steer' | 'followUp',
    images?: Array<{ data: string; mimeType: string }>,
    editorContext?: AgentEditorContext
  ): Promise<void> {
    let active = this.touchActiveSession(sessionId)
    if (!active) {
      await this.resumeSession(sessionId)
      active = this.touchActiveSession(sessionId)
    }
    if (!active) {
      throw new Error(`Cannot prompt inactive session: ${sessionId}`)
    }

    if (active.session.isCompacting) {
      active.pendingCompactionPrompts ??= []
      active.pendingCompactionPrompts.push({ promptText, attachments, streamingBehavior, images, editorContext })
      return
    }

    const runActive = this.isAgentRunActive(active)
    const steerCanApplyBeforeDispatch =
      streamingBehavior === 'steer' &&
      !active.session.isRetrying &&
      active.agentPhase !== 'llm'
    if (!runActive || steerCanApplyBeforeDispatch) {
      await this.applyNextMessageModel(sessionId, active)
    }
    await this.ensureActiveSessionModel(sessionId)

    if (active.session.isCompacting) {
      active.pendingCompactionPrompts ??= []
      active.pendingCompactionPrompts.push({ promptText, attachments, streamingBehavior, images, editorContext })
      return
    }

    // 相位分派：LLM 流式生成期间， steer 语义应是"打断当前生成、立即介入"——
    // 内核边界注入要等到当前回合自然结束，长回答场景下实质等同排队，
    // 违背用户 steer 意图。工具执行期则相反：工具调用必须原子完成
    // （截断会产生孤儿 toolCall，下一轮 API 直接拒绝）。Worker 的前台等待
    // 可独立转交后台，工具正常返回后由内核在回合边界注入消息。
    const canInterruptForSteer =
      streamingBehavior !== 'followUp' &&
      ((active.session.isStreaming && active.agentPhase === 'llm') || active.session.isRetrying)
    if (canInterruptForSteer) {
      const interrupted = await this.tryInterruptSteer(sessionId, active, promptText, attachments, images, editorContext)
      if (interrupted) return
    }
    if (
      streamingBehavior === 'steer' &&
      !active.session.isRetrying &&
      this.readNextMessageModel(sessionId)
    ) {
      await this.applyNextMessageModel(sessionId, active)
      await this.ensureActiveSessionModel(sessionId)
    }

    const activePath = typeof editorContext?.activeFilePath === 'string' ? editorContext.activeFilePath.trim() : ''
    active.interruptCheckpoint = undefined
    active.pendingEditorContext = activePath
      ? {
          activeFilePath: activePath,
          ...(editorContext?.category ? { category: editorContext.category } : {}),
          isDirty: Boolean(editorContext?.isDirty)
        }
      : null

    // 入站计数：从这里到 run 真正启动（或失败）的窗口内，pi 的 isIdle 始终为 true，
    // 挂起的手动压缩若只看 isIdle 会在 preflight 中途与即将到来的 run 并发。
    active.promptIngress = (active.promptIngress ?? 0) + 1
    try {
      await this.dispatchPrompt(sessionId, active, promptText, attachments, streamingBehavior, images)
    } catch (err) {
      this.releasePromptIngress(sessionId, active)
      throw err
    }
  }

  /** prompt() 管线计数递减；归零时若有挂起的手动压缩，补一次 flush 调度——
   *  preflight 失败的 prompt 不会产生新的 agent_settled，压缩意图不能因此搁浅。 */
  private releasePromptIngress(sessionId: string, active: ActiveSessionEntry): void {
    active.promptIngress = Math.max(0, (active.promptIngress ?? 0) - 1)
    if (active.promptIngress === 0 && active.pendingManualCompact) {
      this.flushPendingManualCompact(sessionId, active)
    }
  }

  private async dispatchPrompt(
    sessionId: string,
    active: ActiveSessionEntry,
    promptText: string,
    attachments: string[] | undefined,
    streamingBehavior: 'steer' | 'followUp' | undefined,
    images: Array<{ data: string; mimeType: string }> | undefined
  ): Promise<void> {
    let finalPrompt = promptText
    if (attachments && attachments.length > 0) {
      const unreferenced = attachments.filter((filePath) => !promptText.includes(filePath))
      if (unreferenced.length > 0) {
        finalPrompt = `${finalPrompt}\n\n${unreferenced.map((f) => `@${f}`).join(' ')}`
      }
    }
    const normalized = await this.normalizeSkillCommands(active.session, finalPrompt)
    finalPrompt = normalized.prompt
    const pendingEntry = normalized.pendingRawInput
    if (pendingEntry) {
      active.pendingRawUserInputs ??= []
      active.pendingRawUserInputs.push(pendingEntry)
    }

    // If the agent is already streaming and the caller didn't specify how to
    // queue, default to steer (inject at next turn boundary) — covers the
    // resume-a-running-session window where the renderer's optimistic
    // runningSessionIds hasn't caught up yet.
    const behavior =
      streamingBehavior ?? (active.session.isStreaming ? 'steer' : undefined)

    const imageParts =
      images && images.length > 0
        ? images.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
        : undefined
    // 内核队列只存文本，图片附件靠影子队列找回（abort 恢复/单条撤回）。
    // clearQueue/prompt 会同步触发 _emitQueueUpdate，因此影子必须在 prompt 前入队，失败时回滚。
    const willQueue = active.session.isStreaming && (behavior === 'steer' || behavior === 'followUp')
    const shadow: QueuedShadowMessage | null = willQueue ? { text: finalPrompt, images } : null
    if (shadow) {
      if (behavior === 'steer') {
        active.queuedShadowSteer ??= []
        active.queuedShadowSteer.push(shadow)
      } else {
        active.queuedShadowFollowUp ??= []
        active.queuedShadowFollowUp.push(shadow)
      }
    }
    // 内核 prompt() 的 promise 在 idle 路径下直到整个 run 结束（agent_settled 发射完毕）
    // 才 settle；ingress 因此覆盖 preflight 与整个 run，时序上 release 先于 flush 的
    // setImmediate 执行，恰好正确。
    const submission = active.session.prompt(finalPrompt, {
      streamingBehavior: behavior,
      images: imageParts,
      preflightResult: (disposition) => {
        if (behavior === 'steer' && disposition === 'queued') {
          this.subagentService.continueForegroundWorkersInBackground(sessionId)
        }
      }
    })
    submission.then(
      () => this.releasePromptIngress(sessionId, active),
      () => this.releasePromptIngress(sessionId, active)
    )
    submission.catch((err: Error) => {
      if (shadow) {
        const list = behavior === 'steer' ? active.queuedShadowSteer : active.queuedShadowFollowUp
        const sIdx = list?.indexOf(shadow) ?? -1
        if (list && sIdx >= 0) list.splice(sIdx, 1)
      }
      if (pendingEntry && active?.pendingRawUserInputs) {
        const idx = active.pendingRawUserInputs.indexOf(pendingEntry)
        if (idx >= 0) active.pendingRawUserInputs.splice(idx, 1)
      }
      console.error(`[AgentSessionService] Error during prompt for session ${sessionId}:`, err)
      const errorText = err instanceof Error ? err.message : String(err)
      this.maybeNotifyRunFailed(sessionId, errorText)
      this.forwardEvent(sessionId, {
        type: 'agent_end',
        messages: active!.session.agent.state.messages,
        willRetry: false,
        // 同步失败（No API key / 参数错误等）不会产出 assistant 消息，
        // 流式事件的 errorMessage 链路整段缺席；错误必须随 agent_end 透给渲染层，
        // 否则该层只能把占位消息标成 complete，UI 表现为无提示的空回复。
        error: errorText
      } as AgentSessionEvent & { error: string })
    })
  }

  // ==========================================================================
  // 完成系统通知
  // ==========================================================================

  public getNotifyConfig(): { enabled: boolean } {
    const stored = this.store.get(NOTIFY_CONFIG_STORE_KEY) as { enabled?: boolean } | undefined
    return { enabled: stored?.enabled !== false }
  }

  public setNotifyEnabled(enabled: boolean): { enabled: boolean } {
    this.store.set(NOTIFY_CONFIG_STORE_KEY, { enabled })
    return { enabled }
  }

  // ==========================================================================
  // 未读会话标记：后台完成但尚未查看的会话（内存态，重启清零；系统通知承担
  // 跨重启的可达性）。窗口失焦 settle 必标记；前台 settle 保守标记、由渲染层
  // 在确认用户正看着该会话后回报清除——主进程无法判断用户视线。
  // ==========================================================================

  private readonly unreadSessionIds = new Set<string>()

  /** 存活中的系统通知引用集：防止 GC 提前回收导致 toast 点击回调丢失。 */
  private readonly liveNotifications = new Set<Notification>()

  public listUnreadSessionIds(): string[] {
    return [...this.unreadSessionIds]
  }

  private emitUnreadChanged(): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:unread-changed', { ids: this.listUnreadSessionIds() })
    }
  }

  public markUnread(sessionId: string): void {
    if (this.unreadSessionIds.has(sessionId)) return
    this.unreadSessionIds.add(sessionId)
    this.emitUnreadChanged()
  }

  /** 渲染层确认会话进入视野（点开/恢复/已展示且 settle 到达）后回报清除。 */
  public clearUnread(sessionId: string): void {
    if (!this.unreadSessionIds.delete(sessionId)) return
    this.emitUnreadChanged()
  }

  /** 通知正文片段上限：Windows Toast 正文过长的部分会被系统截断，提前按行收敛。 */
  private static readonly NOTIFY_SNIPPET_MAX = 120

  private notifySnippet(text: string): string {
    const collapsed = text.replace(/\s+/g, ' ').trim()
    return collapsed.length > AgentSessionService.NOTIFY_SNIPPET_MAX
      ? `${collapsed.slice(0, AgentSessionService.NOTIFY_SNIPPET_MAX)}…`
      : collapsed
  }

  private showSystemNotification(title: string, body: string, sessionId?: string): void {
    if (!this.getNotifyConfig().enabled) return
    if (!Notification.isSupported()) return
    const wc = this.getWebContents()
    const win = wc ? BrowserWindow.fromWebContents(wc) : null
    // 窗口在前台时用户正看着应用，系统通知是噪音；后台挂起/最小化才是需要提醒的场景。
    if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) return
    const notification = new Notification({ title, body, silent: false })
    // 持有引用直到关闭：通知对象若被 GC，Windows Toast 的 click 回调可能不触发。
    this.liveNotifications.add(notification)
    notification.on('close', () => {
      this.liveNotifications.delete(notification)
    })
    notification.on('click', () => {
      // 点击时重新解析主窗口：toast 可能在通知中心滞留较久，
      // 创建时捕获的窗口引用届时未必还是当前实例。
      const liveWc = this.getWebContents()
      const target = liveWc ? BrowserWindow.fromWebContents(liveWc) : null
      if (!target) return
      // Windows 后台/隐藏窗口裸 focus 会被 SetForegroundWindow 限制拦截，
      // 走项目统一的强制聚焦路径（临时置顶后恢复）。
      showAndFocusWindow(target)
      // 深链：让渲染层把对应会话直接打开（含跨工作区恢复逻辑），
      // 点击通知的意图明确是"去看这条会话"。
      if (sessionId && !target.webContents.isDestroyed()) {
        target.webContents.send('agent:open-session', { sessionId })
      }
    })
    notification.show()
  }

  /**
   * run 干净收尾（agent_settled，含自动重试/压缩链全部结束）后的完成/出错提醒。
   * 用户主动停止（abort/中断式 steer 的内部 abort 同样置 aborted）不算任务完成，
   * 不打扰用户。出错以本 run 最后一条 error 消息为准——中间失败重试成功会被
   * 后续 stop 覆盖语义（agent_start 清零）。
   */
  private maybeNotifyRunSettled(sessionId: string, active: ActiveSessionEntry, aborted: boolean): void {
    if (aborted) return
    // 会话删除/淘汰的级联 abort 之外，session 已 dispose 时 messages 不可读，防御性跳过。
    if (!active.session) return
    // 未读标记先于通知判定：无论窗口是否在前台、通知开关如何，完成且未被查看
    // 的会话都需要蓝点；前台且正被查看的场景由渲染层随后回报清除。
    this.markUnread(sessionId)
    const title = active.title?.trim() || '新会话'
    const lastError = active.runLastErrorMessage
    if (lastError) {
      this.showSystemNotification('Agent 任务出错', `${title}\n${this.notifySnippet(lastError)}`, sessionId)
      return
    }
    let finalText = ''
    const messages = active.session.agent.state.messages
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i] as { role?: string; content?: unknown }
      if (msg.role !== 'assistant') continue
      finalText = this.extractTextParts(msg.content).trim()
      break
    }
    const body = finalText ? `${title}\n${this.notifySnippet(finalText)}` : title
    this.showSystemNotification('Agent 任务完成', body, sessionId)
  }

  /** preflight 同步失败（无 run 产生，agent_settled 不会到达）的出错提醒。 */
  private maybeNotifyRunFailed(sessionId: string, errorText: string): void {
    this.markUnread(sessionId)
    const active = this.activeSessions.get(sessionId)
    const title = active?.title?.trim() || '新会话'
    this.showSystemNotification('Agent 任务出错', `${title}\n${this.notifySnippet(errorText)}`, sessionId)
  }

  /** 窗口失焦时，对需要人工确认的操作发送桌面通知，点击可深链直达目标会话。 */
  private maybeNotifyApprovalRequired(req: ApprovalRequest): void {
    const active = this.activeSessions.get(req.sessionId)
    const title = active ? this.resolveLiveSessionTitle(req.sessionId, active) : '新会话'
    const summary = req.narration?.headline || req.reason || '有操作需要你确认'
    this.showSystemNotification('Agent 需要你的确认', `${title}\n${this.notifySnippet(summary)}`, req.sessionId)
  }

  /** 中断打捞包装的上限：部分内容只用于让模型知道"被打断前写到哪"，
   *  全文保留会挤占后续上下文预算；截断在字符边界即可（模型只需语义线索）。 */
  private static readonly INTERRUPT_SALVAGE_CAP = 4000
  private static readonly CONTINUE_CUSTOM_TYPE = 'multideck:continue_interrupted'

  private buildContinueInstruction(
    checkpoint: ActiveSessionEntry['interruptCheckpoint'] | undefined,
    active: ActiveSessionEntry
  ): string {
    const partial = (checkpoint?.partialText ?? '').trim()
    let body: string
    if (checkpoint?.phase === 'llm' && partial.length > 0) {
      const salvage =
        partial.length > AgentSessionService.INTERRUPT_SALVAGE_CAP
          ? `${partial.slice(0, AgentSessionService.INTERRUPT_SALVAGE_CAP)}…`
          : partial
      body =
        `<interrupted_partial_response>\n${salvage}\n</interrupted_partial_response>\n\n` +
        `用户在你输出过程中暂停了任务，以上是暂停前已经产出的部分内容。请直接从断点衔接完成剩余回答或工具调用，不要从头重复已经写出的内容。`
    } else if (checkpoint?.phase === 'tools') {
      body =
        `上一轮在工具执行或等待确认阶段被用户暂停，部分工具结果可能标记为 Operation aborted。` +
        `请根据上下文中已完成的工具结果与当前工作区实际状态，从断点继续完成任务，不要重复已完成且已生效的操作。`
    } else {
      body =
        `上一轮任务被中止或未能完成。请结合完整对话历史与当前工作区现状，直接继续完成尚未完成的任务，不要从头重复已完成的工作。`
    }

    if (
      checkpoint &&
      (checkpoint.modelId !== active.modelId || checkpoint.providerId !== active.providerId)
    ) {
      body += `\n\n（注意：用户已在暂停/切换期间更换了模型，请基于已有上下文与工作区现状无缝接力完成任务。）`
    }
    return body
  }

  /**
   * 断点续跑：对手动暂停（或报错换模型后）的会话发起一轮隐藏续跑消息，
   * 不产生可见 user 气泡，不改动 turnCounter。
   */
  public async continueSession(
    sessionId: string,
    editorContext?: AgentEditorContext
  ): Promise<void> {
    let active = this.touchActiveSession(sessionId)
    if (!active) {
      await this.resumeSession(sessionId)
      active = this.touchActiveSession(sessionId)
    }
    if (!active) {
      throw new Error(`Cannot continue inactive session: ${sessionId}`)
    }

    if (active.session.isCompacting) {
      active.pendingCompactionPrompts ??= []
      active.pendingCompactionPrompts.push({
        kind: 'continue',
        promptText: '',
        editorContext
      })
      return
    }

    const run = (active.interruptChain ?? Promise.resolve()).then(() =>
      this.continueSessionLocked(sessionId, editorContext)
    )
    active.interruptChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async continueSessionLocked(
    sessionId: string,
    editorContext?: AgentEditorContext
  ): Promise<void> {
    let active = this.touchActiveSession(sessionId)
    if (!active) {
      await this.resumeSession(sessionId)
      active = this.touchActiveSession(sessionId)
    }
    if (!active) {
      throw new Error(`Cannot continue inactive session: ${sessionId}`)
    }

    if (active.session.isCompacting) {
      active.pendingCompactionPrompts ??= []
      active.pendingCompactionPrompts.push({
        kind: 'continue',
        promptText: '',
        editorContext
      })
      return
    }

    if (this.isAgentRunActive(active)) {
      return
    }

    await this.applyNextMessageModel(sessionId, active)
    await this.ensureActiveSessionModel(sessionId)

    const activePath = typeof editorContext?.activeFilePath === 'string' ? editorContext.activeFilePath.trim() : ''
    active.pendingEditorContext = activePath
      ? {
          activeFilePath: activePath,
          ...(editorContext?.category ? { category: editorContext.category } : {}),
          isDirty: Boolean(editorContext?.isDirty)
        }
      : null

    const checkpoint = active.interruptCheckpoint
    active.interruptCheckpoint = undefined
    const instruction = this.buildContinueInstruction(checkpoint, active)
    const modelSwitched = Boolean(
      checkpoint && (checkpoint.modelId !== active.modelId || checkpoint.providerId !== active.providerId)
    )

    active.promptIngress = (active.promptIngress ?? 0) + 1
    try {
      // 严禁 await submission：空闲态下 sendCustomMessage(triggerTurn:true) 直到整轮
      // agent run 结束（agent_settled 发射完毕）才 settle，await 会阻塞 IPC 返回。
      const submission = active.session.sendCustomMessage(
        {
          customType: AgentSessionService.CONTINUE_CUSTOM_TYPE,
          content: instruction,
          display: false,
          details: {
            phase: checkpoint?.phase ?? 'unknown',
            modelSwitched
          }
        },
        { triggerTurn: true }
      )
      submission.then(
        () => this.releasePromptIngress(sessionId, active),
        () => this.releasePromptIngress(sessionId, active)
      )
      submission.catch((err: Error) => {
        console.error(`[AgentSessionService] continueSession failed for session ${sessionId}:`, err)
        this.forwardEvent(sessionId, {
          type: 'agent_end',
          messages: active.session.agent.state.messages,
          willRetry: false,
          error: err instanceof Error ? err.message : String(err)
        } as AgentSessionEvent & { error: string })
      })
    } catch (err) {
      this.releasePromptIngress(sessionId, active)
      throw err
    }
  }

  /**
   * 中断式 steer：abort 当前流式生成或重试退避，把已产出内容作为用户新指令
   * 的前缀重新发起一轮。返回 true 表示已接管；false 表示条件已变化，调用方
   * 回退到内核边界注入。
   *
   * abort 只发生在 LLM 生成期，未入库内容不会留下截断 toolCall；打捞文本
   * 必须包装进用户消息以保留“接着写”的前缀语义，但不进入 UI 气泡。
   */
  private async tryInterruptSteer(
    sessionId: string,
    active: ActiveSessionEntry,
    promptText: string,
    attachments: string[] | undefined,
    images: Array<{ data: string; mimeType: string }> | undefined,
    editorContext?: AgentEditorContext
  ): Promise<boolean> {
    // 只打断纯生成：一旦本回合已经发起过工具调用，说明 LLM 正在编排动作链，
    // 打断会把用户意图插进半成品计划中间，且工具批通常很快完成——不值得。
    // 纯生成的判定用相位即可：llm 相位从 assistant message_start 起算，
    // 任何 tool_execution_start 都会先把它翻转为 tools。
    const isRetrying = active.session.isRetrying
    if ((active.agentPhase !== 'llm' || !active.session.isStreaming) && !isRetrying) return false

    const partial = (active.latestPartialText ?? '').trim()

    // 先暂存内核队列里尚未投递的排队消息（steering/followUp）：
    // abort() 的恢复路径会把它们弹回输入框，但中断是实现细节而非用户停止——
    // 这些消息承载的是用户已确认的逐条执行意图，必须在重发 run 里继续排队。
    // clearQueue 与内核 drain 都是同步段，无交错窗口；影子按位一并取出。
    let heldSteering: Array<{ text: string; images?: Array<{ data: string; mimeType: string }> }> = []
    let heldFollowUp: Array<{ text: string; images?: Array<{ data: string; mimeType: string }> }> = []
    try {
      const shadowSteer = [...(active.queuedShadowSteer ?? [])]
      const shadowFollowUp = [...(active.queuedShadowFollowUp ?? [])]
      const queued = active.session.clearQueue()
      active.queuedShadowSteer = []
      active.queuedShadowFollowUp = []
      heldSteering = queued.steering.map((text, i) => ({ text, images: shadowSteer[i]?.images }))
      heldFollowUp = queued.followUp.map((text, i) => ({ text, images: shadowFollowUp[i]?.images }))
    } catch {
      // clearQueue best-effort：失败则落入 abort 的常规恢复路径，不丢消息。
    }

    // 复用完整 abort 流程（写锁释放/审批取消/文件变更收尾），与手动停止
    // 走完全相同的收尾路径，避免双份维护带来的漂移。
    this.subagentService.detachBackgroundWorkersFromCaller(sessionId)
    await this.abort(sessionId)

    // abort 后相位已复位；abort 本身也可能触发新的压缩（收尾路径副作用），
    // 此时重发必然被内核硬拒——走压缩暂存队列，compaction_end 后按序补发。
    const entry = this.activeSessions.get(sessionId)
    if (!entry) return true

    // 文档感知上下文与常规路径同期待：重发 run 的 before_agent_start 会消费它。
    entry.interruptCheckpoint = undefined
    const activePath = typeof editorContext?.activeFilePath === 'string' ? editorContext.activeFilePath.trim() : ''
    entry.pendingEditorContext = activePath
      ? {
          activeFilePath: activePath,
          ...(editorContext?.category ? { category: editorContext.category } : {}),
          isDirty: Boolean(editorContext?.isDirty)
        }
      : null

    if (entry.session.isCompacting) {
      entry.pendingCompactionPrompts ??= []
      entry.pendingCompactionPrompts.push({
        promptText,
        attachments,
        streamingBehavior: 'steer',
        images,
        editorContext
      })
      // 暂存的排队消息不丢：追加到压缩队列尾部，compaction_end 后按序补发。
      // steering 先于 followUp 恢复投递顺序（与内核注入优先级一致）。
      for (const item of heldSteering) {
        entry.pendingCompactionPrompts.push({
          promptText: item.text,
          attachments: undefined,
          streamingBehavior: 'steer',
          images: item.images,
          editorContext: undefined
        })
      }
      for (const item of heldFollowUp) {
        entry.pendingCompactionPrompts.push({
          promptText: item.text,
          attachments: undefined,
          streamingBehavior: 'followUp',
          images: item.images,
          editorContext: undefined
        })
      }
      return true
    }
    await this.applyNextMessageModel(sessionId, entry)
    await this.ensureActiveSessionModel(sessionId)
    // abort 窗口内 run 恰好自然结束/相位翻转：内容与上下文仍然有效，
    // 中断语义已无法兑现（生成已完成），退回常规边界注入更诚实。
    // 但"run 已结束"本身就是 steer 的最佳落点——直接重新发起新 run 即可，
    // 这正是下面重发路径的行为，无需回退。

    let finalPrompt = promptText
    if (attachments && attachments.length > 0) {
      const unreferenced = attachments.filter((filePath) => !finalPrompt.includes(filePath))
      if (unreferenced.length > 0) {
        finalPrompt = `${finalPrompt}\n\n${unreferenced.map((f) => `@${f}`).join(' ')}`
      }
    }
    const normalized = await this.normalizeSkillCommands(entry.session, finalPrompt)
    finalPrompt = normalized.prompt

    if (partial.length > 0) {
      const salvage = partial.length > AgentSessionService.INTERRUPT_SALVAGE_CAP
        ? `${partial.slice(0, AgentSessionService.INTERRUPT_SALVAGE_CAP)}…`
        : partial
      finalPrompt =
        `<interrupted_partial_response>\n${salvage}\n</interrupted_partial_response>\n\n` +
        `（以上是你在回答中被这条消息打断前已经写出的部分内容，请结合它继续，不要简单重复。）\n\n${finalPrompt}`
    }

    const pendingEntry = {
      rawInput: promptText,
      matchesExpanded: (expanded: string) =>
        normalized.pendingRawInput
          ? expanded.endsWith(normalized.prompt) || expanded === normalized.prompt
          : expanded.endsWith(finalPrompt) || expanded === finalPrompt
    }
    entry.pendingRawUserInputs ??= []
    entry.pendingRawUserInputs.push(pendingEntry)

    entry.promptIngress = (entry.promptIngress ?? 0) + 1
    try {
      const imageParts =
        images && images.length > 0
          ? images.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
          : undefined
      const submission = entry.session.prompt(finalPrompt, { images: imageParts })
      submission.then(
        () => this.releasePromptIngress(sessionId, entry),
        () => this.releasePromptIngress(sessionId, entry)
      )
      submission.catch((err: Error) => {
        const idx = entry.pendingRawUserInputs?.indexOf(pendingEntry) ?? -1
        if (idx >= 0) entry.pendingRawUserInputs?.splice(idx, 1)
        console.error(`[AgentSessionService] interrupt-steer reprompt failed for session ${sessionId}:`, err)
        this.forwardEvent(sessionId, {
          type: 'agent_end',
          messages: entry.session.agent.state.messages,
          willRetry: false,
          error: err instanceof Error ? err.message : String(err)
        } as AgentSessionEvent & { error: string })
      })
    } catch (err) {
      this.releasePromptIngress(sessionId, entry)
      throw err
    }

    // 重发已受理：把暂存的排队消息按原序重新入队（steering 先于 followUp，
    // 与内核注入优先级一致）。重发 run 此刻处于 preflight/生成早期，
    // isStreaming 即将或已经置位，steer/followUp 公开 API 正常排队。
    // 失败兜底弹回输入框——消息绝不静默丢失。
    // 必须 await：链项要覆盖整个重入队段，否则游离的 fire-and-forget 循环
    // 会与后续入链的 steer/cancel 交错，破坏"按用户键入先后"的顺序语义。
    if (heldSteering.length > 0 || heldFollowUp.length > 0) {
      await (async () => {
        // 重发 run 的 preflight 期间 isStreaming 尚未置位，立刻 steer 会被
        // 内核拒绝；等待运行真正开始（超时兜底，与压缩泵同一宽容策略）。
        await this.waitForRunStart(entry.session)
        const failed: Array<{ text: string; images?: Array<{ data: string; mimeType: string }> }> = []
        for (const item of heldSteering) {
          const shadowEntry: QueuedShadowMessage = { text: item.text, images: item.images }
          entry.queuedShadowSteer ??= []
          entry.queuedShadowSteer.push(shadowEntry)
          try {
            const imageParts = item.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
            await entry.session.steer(item.text, imageParts)
          } catch {
            const idx = entry.queuedShadowSteer.indexOf(shadowEntry)
            if (idx >= 0) entry.queuedShadowSteer.splice(idx, 1)
            failed.push(item)
          }
        }
        for (const item of heldFollowUp) {
          const shadowEntry: QueuedShadowMessage = { text: item.text, images: item.images }
          entry.queuedShadowFollowUp ??= []
          entry.queuedShadowFollowUp.push(shadowEntry)
          try {
            const imageParts = item.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
            await entry.session.followUp(item.text, imageParts)
          } catch {
            const idx = entry.queuedShadowFollowUp.indexOf(shadowEntry)
            if (idx >= 0) entry.queuedShadowFollowUp.splice(idx, 1)
            failed.push(item)
          }
        }
        if (failed.length > 0) {
          this.forwardEvent(sessionId, {
            type: 'queue_cleared',
            texts: failed.map((f) => this.resolveQueuedText(entry, f.text, false)),
            images: failed.map((f) => f.images)
          })
        }
      })()
    }
    return true
  }

  /**
   * 撤回单条排队消息（尚未投递的 kernel steering/followUp）。
   * 内核无逐条删除 API，实现为 clearQueue + 按序重新入队；clearQueue 与
   * drain 都是同步段。必须走 prompt 串行链，避免与中断式 steer 的队列
   * 操作交错。
   */
  public async cancelQueuedMessage(sessionId: string, kind: 'steer' | 'followUp', index: number): Promise<CancelQueuedResult> {
    const active0 = this.activeSessions.get(sessionId)
    if (!active0) return { cancelled: false }
    const run: Promise<CancelQueuedResult> = (active0.interruptChain ?? Promise.resolve()).then(() =>
      this.cancelQueuedLocked(sessionId, kind, index)
    )
    active0.interruptChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async cancelQueuedLocked(sessionId: string, kind: 'steer' | 'followUp', index: number): Promise<CancelQueuedResult> {
    const active = this.activeSessions.get(sessionId)
    if (!active || !active.session.isStreaming) return { cancelled: false }
    if (index < 0) return { cancelled: false }

    // 必须在 clearQueue() 前快照影子队列：内核 clearQueue 会同步触发 _emitQueueUpdate([])，
    // 若后取则已被长度对齐裁空。同时抑制中间重排产生的多次 queue_update，退出时统一派发一次。
    const shadowSteer = [...(active.queuedShadowSteer ?? [])]
    const shadowFollowUp = [...(active.queuedShadowFollowUp ?? [])]
    active.suppressQueueUpdates = true
    try {
      const queued = active.session.clearQueue()
      const sourceArr = kind === 'steer' ? queued.steering : queued.followUp
      if (index >= sourceArr.length) {
        // 索引越界说明目标已被投递；把清出来的条目原样恢复，避免误伤其他消息。
        await this.requeueRecovered(active, queued, shadowSteer, shadowFollowUp)
        return { cancelled: false }
      }

      const cancelledRaw = sourceArr[index]
      const cancelledText = this.resolveQueuedText(active, cancelledRaw, true)
      const cancelledImages = (kind === 'steer' ? shadowSteer[index] : shadowFollowUp[index])?.images

      // 影子队列按位同步丢弃；clearQueue 后影子整体清空，按新队列重建。
      active.queuedShadowSteer = []
      active.queuedShadowFollowUp = []

      const keptSteer = queued.steering.filter((_, i) => i !== (kind === 'steer' ? index : -1))
      const keptFollowUp = queued.followUp.filter((_, i) => i !== (kind === 'followUp' ? index : -1))
      try {
        for (let i = 0; i < keptSteer.length; i++) {
          const shadow = shadowSteer[kind === 'steer' && i >= index ? i + 1 : i]
          const imageParts = shadow?.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
          const shadowEntry: QueuedShadowMessage = { text: keptSteer[i], images: shadow?.images }
          active.queuedShadowSteer.push(shadowEntry)
          try {
            await active.session.steer(keptSteer[i], imageParts)
          } catch (err) {
            const sIdx = active.queuedShadowSteer.indexOf(shadowEntry)
            if (sIdx >= 0) active.queuedShadowSteer.splice(sIdx, 1)
            throw err
          }
        }
        for (let i = 0; i < keptFollowUp.length; i++) {
          const shadow = shadowFollowUp[kind === 'followUp' && i >= index ? i + 1 : i]
          const imageParts = shadow?.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
          const shadowEntry: QueuedShadowMessage = { text: keptFollowUp[i], images: shadow?.images }
          active.queuedShadowFollowUp.push(shadowEntry)
          try {
            await active.session.followUp(keptFollowUp[i], imageParts)
          } catch (err) {
            const sIdx = active.queuedShadowFollowUp.indexOf(shadowEntry)
            if (sIdx >= 0) active.queuedShadowFollowUp.splice(sIdx, 1)
            throw err
          }
        }
      } catch (err) {
        console.warn(`[AgentSessionService] requeue after cancel failed for session ${sessionId}:`, err)
      }
      return { cancelled: true, text: cancelledText, images: cancelledImages }
    } finally {
      active.suppressQueueUpdates = false
      if (this.activeSessions.get(sessionId) === active) {
        this.forwardEvent(sessionId, {
          type: 'queue_update',
          steering: [...active.session.getSteeringMessages()],
          followUp: [...active.session.getFollowUpMessages()],
          reason: 'cancelled'
        })
      }
    }
  }

  /** clearQueue 结果按原样重新入队（cancel 越界时的无损恢复路径）。 */
  private async requeueRecovered(
    active: ActiveSessionEntry,
    queued: { steering: string[]; followUp: string[] },
    shadowSteer: QueuedShadowMessage[],
    shadowFollowUp: QueuedShadowMessage[]
  ): Promise<void> {
    active.queuedShadowSteer = []
    active.queuedShadowFollowUp = []
    for (let i = 0; i < queued.steering.length; i++) {
      const imageParts = shadowSteer[i]?.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
      const shadowEntry: QueuedShadowMessage = { text: queued.steering[i], images: shadowSteer[i]?.images }
      active.queuedShadowSteer.push(shadowEntry)
      try {
        await active.session.steer(queued.steering[i], imageParts)
      } catch (err) {
        const sIdx = active.queuedShadowSteer.indexOf(shadowEntry)
        if (sIdx >= 0) active.queuedShadowSteer.splice(sIdx, 1)
        throw err
      }
    }
    for (let i = 0; i < queued.followUp.length; i++) {
      const imageParts = shadowFollowUp[i]?.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
      const shadowEntry: QueuedShadowMessage = { text: queued.followUp[i], images: shadowFollowUp[i]?.images }
      active.queuedShadowFollowUp.push(shadowEntry)
      try {
        await active.session.followUp(queued.followUp[i], imageParts)
      } catch (err) {
        const sIdx = active.queuedShadowFollowUp.indexOf(shadowEntry)
        if (sIdx >= 0) active.queuedShadowFollowUp.splice(sIdx, 1)
        throw err
      }
    }
  }

  public async abort(sessionId: string): Promise<void> {
    this.permissionEngine.cancelPendingApprovalsForSession(sessionId)
    const active = this.activeSessions.get(sessionId)
    if (active) {
      // 必须在 session.abort() 前同步捕获断点快照：abort 触发的 agent_end/agent_settled
      // 会立即清空 active.latestPartialText 并复位 agentPhase。
      if (active.isRunning || active.session.isStreaming || active.session.isRetrying) {
        active.interruptCheckpoint = {
          phase: active.agentPhase ?? 'settling',
          partialText: active.latestPartialText ?? '',
          modelId: active.modelId,
          providerId: active.providerId,
          abortedAt: Date.now()
        }
      }
      // 只移除等待项，执行中的资源由 execute 的 finally 在实际停写后释放。
      this.writes.cancelSession(sessionId)
      await active.session.abort()
      this.scheduleFinalizeTurnFileChanges(sessionId, active)

      // Recover queued (not yet delivered) steering/follow-up texts back to
      // the composer AFTER abort succeeded, so a failed abort doesn't lose them.
      // followUp 先于 steering 排列：followUp 通常先于 steering 键入（运行早期
      // 排队等待），steering 是后到的打断指令，按键入先后恢复最符合用户记忆。
      // 图片附件从影子队列找回（内核队列只存文本）。
      try {
        const shadowSteer = [...(active.queuedShadowSteer ?? [])]
        const shadowFollowUp = [...(active.queuedShadowFollowUp ?? [])]
        const queued = active.session.clearQueue()
        active.queuedShadowSteer = []
        active.queuedShadowFollowUp = []
        const texts = [...queued.followUp, ...queued.steering]
          .filter(Boolean)
          .map((t) => this.resolveQueuedText(active, t, true))
        const images: Array<Array<{ data: string; mimeType: string }> | undefined> = [
          ...queued.followUp.map((_, i) => shadowFollowUp[i]?.images),
          ...queued.steering.map((_, i) => shadowSteer[i]?.images)
        ]
        if (texts.length > 0) {
          this.forwardEvent(sessionId, {
            type: 'queue_cleared',
            texts,
            images
          })
        }
      } catch {
        // clearQueue is best-effort; never let it mask the abort result.
      }
    }
  }

  /**
   * 撤回指定用户消息之前的对话，并把原文交回输入框。pi 会话是 append-only
   * 树，默认只移动 leaf；只有 `revertFiles` 才回滚已落盘文件，废弃分支仍
   * 保留在会话文件中。
   *
   * 只允许撤回当前分支最近一条用户消息，确保一次只退一步。请求回滚文件
   * 时复用 changed-files 卡片的校验路径；回滚失败则中止撤回，避免会话状态
   * 与工作区不一致。
   */
  public async rewindToUserMessage(
    sessionId: string,
    options?: { entryId?: string; revertFiles?: boolean }
  ): Promise<{ editorText: string; images?: Array<{ data: string; mimeType: string }> }> {
    const active = this.activeSessions.get(sessionId)
    if (!active) {
      throw new Error(`Session ${sessionId} is not active`)
    }
    if (active.isRunning) {
      throw new Error('任务正在运行，无法撤回')
    }
    const session = active.session
    const sessionManager = session.sessionManager

    // 目标：显式 entryId，否则当前分支最后一条用户消息（仅支持退一步）。
    let targetId = options?.entryId
    let targetEntry = targetId ? sessionManager.getEntry(targetId) : undefined
    if (!targetEntry) {
      const branch = sessionManager.getBranch()
      for (let i = branch.length - 1; i >= 0; i--) {
        const entry = branch[i]
        if (entry.type === 'message' && entry.message.role === 'user') {
          targetId = entry.id
          targetEntry = entry
          break
        }
      }
    }
    if (!targetId || !targetEntry || targetEntry.type !== 'message' || targetEntry.message.role !== 'user') {
      throw new Error('没有可撤回的用户消息')
    }

    // 只允许最近一条用户消息，禁止越过更早回合。
    const branch = sessionManager.getBranch()
    const lastUserEntry = [...branch]
      .reverse()
      .find((e) => e.type === 'message' && e.message.role === 'user')
    if (!lastUserEntry || lastUserEntry.id !== targetId) {
      throw new Error('当前版本仅支持撤回最近一条用户消息')
    }

    // 目标用户消息在分支上的序号即 file-change tracker 的 turn index；
    // rewind 后的新回合会复用同一序号，因此必须在撤回时 retire 旧记录，
    // 否则旧卡片会挂到错误回合。
    const abandonedTurnIndex = branch
      .slice(0, branch.indexOf(lastUserEntry) + 1)
      .filter((e) => e.type === 'message' && e.message.role === 'user').length

    // 记录读取、可选回滚和最终判定都在 file-ops 锁内完成：既等待刚结束
    // 回合的异步落账，也避免与用户触发的 row-level revert 交叉。
    const recordMatchesAbandonedTurn = await this.withFileOpsLock(sessionId, async () => {
      await this.waitForFileChangePersist(sessionId)
      const record = await this.loadFileChanges(sessionId)
      const matches =
        record !== null &&
        record.files.length > 0 &&
        (record.turnIndex === undefined ? true : record.turnIndex === abandonedTurnIndex)

      if (!options?.revertFiles || !matches) {
        return matches
      }
      // 已撤销文件是满足态 no-op：撤销后写入属于用户编辑，不能再覆盖；
      // 整轮都已撤销时无需校验，目标状态已经成立。
      const revertError = await this.revertFileChangesCore(sessionId)
      if (revertError && revertError !== '本次修改已被撤销') {
        throw new Error(`文件回滚失败，已取消撤回：${revertError}`)
      }
      return matches
    })

    if (options?.revertFiles && !recordMatchesAbandonedTurn) {
      // 明确请求回滚却无记录时不能静默跳过，否则工作区状态与用户选择不符；
      // 直接失败，让用户显式选择“只撤回对话”。
      throw new Error('本轮没有可回滚的文件修改记录，已取消撤回')
    }

    const result = await session.navigateTree(targetId, {})
    if (result.cancelled) {
      throw new Error('撤回被取消')
    }
    active.interruptCheckpoint = undefined
    active.lastInjectedEditorContext = undefined
    // rewind 改写历史后 append-only 假设失效，记忆快照注入状态置为 force：
    // 下一回合无论内容是否变化都按当前真实状态强制重注一次，
    // 覆盖"残留旧快照但哈希巧合相同/记忆已清空"的全部剧本。
    active.lastInjectedMemoryHash = MEMORY_SNAPSHOT_FORCE_REINJECT
    // rewind 改写历史后，压缩语义已变化：丢掉运行中排队的手动压缩意图，
    // 由用户在新历史基础上重新决定。
    if (active.pendingManualCompact) {
      active.pendingManualCompact = undefined
      this.pushSessionStatus(sessionId)
    }

    if (recordMatchesAbandonedTurn) {
      // 旧回合已离开可见时间线，新回合会复用 turn index，因此无论是否回滚
      // 文件都要 retire 记录。通过 file-ops 链删除目录，保证在排队的
      // row-level revert 之后执行，避免并发 meta 写入命中 ENOENT。
      await this.withFileOpsLock(sessionId, async () => {
        await rm(this.fileChangesDir(sessionId), { recursive: true, force: true }).catch(() => undefined)
      })
    }

    if (abandonedTurnIndex === 1) {
      active.title = undefined
      // rewind 回首轮：重置命名状态，新一轮首条用户消息会重新触发 AI 命名。
      active.firstUserTurnText = undefined
      active.titleGenerationAttempted = false
    }

    const editorText = this.resolveOriginalUserText(
      active,
      targetId,
      (targetEntry as { message: { content: unknown } }).message.content,
      result.editorText
    )
    // 图片附件随消息内容块完整保留在 transcript 中，撤回时与文本一并交还，
    // 与 cancelQueuedMessage 的恢复语义保持一致。
    const images = this.extractImageParts(
      (targetEntry as { message: { content: unknown } }).message.content
    )
    return { editorText, images: images.length > 0 ? images : undefined }
  }

  /**
   * 在指定 leaf（缺省当前 leaf）处分叉会话；新会话包含该点之前的完整历史，
   * 所选回合的 assistant 回复保留在分支内，这一点与 rewind 不同。
   *
   * `createBranchedSession()` 会原地改写 manager，不能跑在活动会话上；
   * 先对当前会话文件开临时 manager，再执行分叉。
   */
  public async forkSessionAtLeaf(
    sessionId: string,
    leafId?: string
  ): Promise<{ sessionId: string; forkOrigin: AgentForkOrigin }> {
    const active = this.activeSessions.get(sessionId)
    if (!active) {
      throw new Error(`Session ${sessionId} is not active`)
    }

    const { SessionManager, createAgentSession } = await this.getPi()
    const cwd = active.cwd

    const { forkedManager, targetLeafId } = await this.withFileOpsLock(sessionId, async () => {
      const liveManager = active.session.sessionManager
      const sourceFile = liveManager.getSessionFile()
      const forkImagePaths = new Map<string, string>()
      let scratchManager = liveManager
      if (liveManager.isPersisted()) {
        if (!sourceFile || !existsSync(sourceFile)) {
          throw new Error('原会话尚未保存到磁盘，无法创建分支')
        }
        const codec = this.sessionAssets.imageCodec((id) => id !== sessionId, forkImagePaths)
        scratchManager = SessionManager.open(sourceFile, this.sessionsDir, undefined, codec)
      }

      const targetLeafId = leafId ?? scratchManager.getLeafId()
      if (!targetLeafId) {
        const forkedManager = SessionManager.create(cwd, this.sessionsDir, undefined, this.sessionAssets.imageCodec(() => true))
        forkedManager.newSession(sourceFile ? { parentSession: sourceFile } : undefined)
        return { forkedManager, targetLeafId }
      }

      try {
        const forkedPath = scratchManager.createBranchedSession(targetLeafId)
        if (!forkedPath) throw new Error('创建分支会话失败')
        const forkId = scratchManager.getSessionId()
        await this.sessionAssets.copyForFork(sessionId, forkId, forkedPath, scratchManager.getEntries(), forkImagePaths)
        // Reopen so the live branch sees the rebased paths as well.
        return { forkedManager: SessionManager.open(forkedPath, this.sessionsDir, undefined, this.sessionAssets.imageCodec()), targetLeafId }
      } catch (error) {
        const forkedPath = scratchManager.getSessionFile()
        const forkId = scratchManager.getSessionId()
        if (forkedPath && forkedPath !== sourceFile && forkId !== sessionId) {
          try {
            await rm(forkedPath, { force: true })
            await this.sessionAssets.removeSessionAssets(forkId)
          } catch {
            // Keep assets if the partial fork file could not be removed.
          }
        }
        throw error
      }
    })

    const newSessionId = forkedManager.getSessionId()
    const saveAsset = this.sessionAssets.forSession(newSessionId, true)

    await this.resolveShellConfigForPrompt()
    const shellTool = shellToolForPlatform()
    const envPrompt = shellEnvironmentPrompt(cwd, [shellTool], () => this.resolveShellExecutable() ?? '')
    const resourceLoader = new AgentResourceLoader({
      cwd,
      agentDir: this.agentDir,
      appendSystemPrompt: [envPrompt, fileReadingGuidancePrompt(), memorySystemPrompt(), workerDelegationGuidancePrompt()],
      extraSkillDirs: this.resolveSkillDirs(),
      disabledSkillNames: this.getDisabledSkills(),
      stripMemoryIndex: true,
      extensionFactories: await this.buildSessionExtensions(newSessionId, cwd)
    })
    await resourceLoader.reload()

    // 分支会话的模型/思考强度继承父会话的会话级配置，不被其他面板的全局偏好串扰
    const parentOwnerForModel = this.ownerOfSession(sessionId)
    const modelObj = this.getActiveModelObject(sessionId, parentOwnerForModel)
    const { session: forkedSession } = await createAgentSession({
      cwd,
      agentDir: this.agentDir,
      modelRuntime: this.modelRuntime ?? undefined,
      model: modelObj,
      thinkingLevel: this.resolveThinkingLevel(sessionId, parentOwnerForModel),
      sessionManager: forkedManager,
      resourceLoader: resourceLoader.getRawLoader(),
      settingsManager: (await this.getPi()).SettingsManager.create(cwd, this.agentDir),
      excludeTools: excludedShellTools(),
      tools: shellToolModifiers(),
      customTools: [await createWebSearchTool(), await createWebFetchTool(saveAsset), await createImageGenTool(cwd), await createMemoryTool(cwd, this.agentDir), await this.shellCustomTool(cwd && cwd.trim() ? cwd : process.cwd())]
        .concat(await createBrowserUseTools(saveAsset, join(this.agentDir, 'browser-shots', 'downloads'), cwd, true))
        .concat(await createWebAiTools(cwd) as never[])
        .concat(await this.createParentWorkerToolSet(newSessionId) as never[])
    })

    await this.bindMcpExtensions(newSessionId, forkedSession)

    const forkedEntry = this.wireSession(newSessionId, forkedSession, cwd, active.permissionMode)
    // 分支会话继承父会话的面板归属与 pinned 状态
    const parentOwner = this.ownerOfSession(sessionId)
    this.bindSessionOwner(newSessionId, parentOwner)
    // 分支会话同样固化会话级配置快照（值与内存继承保持一致，取自父会话
    // active entry / 父会话级解析结果）——否则 fork 被空闲淘汰后 resume 会
    // 回落到面板/旧全局键，与创建时的实际执行模式脱钩。
    this.writeSessionPref('permissionMode', newSessionId, active.permissionMode)
    this.writeSessionPref('thinkingLevel', newSessionId, this.resolveThinkingLevel(sessionId, parentOwner))
    if (modelObj) {
      this.writeSessionPref('providerId', newSessionId, (modelObj as { provider?: string }).provider ?? '')
      this.writeSessionPref('modelId', newSessionId, modelObj.id)
    }
    if (this.pinnedSessions.has(sessionId)) this.pinnedSessions.add(newSessionId)
    this.writeCurrentSession(newSessionId, parentOwner)

    // Carry over the parent's file-change record so the fork can undo/redo
    // work that happened before the fork point.
    try {
      const parentDir = this.fileChangesDir(sessionId)
      const childDir = this.fileChangesDir(newSessionId)
      if (existsSync(parentDir)) {
        await mkdir(childDir, { recursive: true })
        const { cp } = await import('fs/promises')
        await cp(parentDir, childDir, { recursive: true })
      }
    } catch {
      // Best-effort; fork still succeeds without file-change history.
    }

    // Keep the forked session title clean (do not append a "分支" suffix that
    // gets clipped by narrow headers/48-char truncation); lineage is tracked via
    // pi's header.parentSession + a non-context custom entry.
    const sourceTitle = this.resolveLiveSessionTitle(sessionId, active)
    forkedEntry.title = sourceTitle

    try {
      forkedSession.sessionManager.appendCustomEntry(FORK_ORIGIN_CUSTOM_TYPE, {
        parentSessionId: sessionId,
        parentSessionTitle: sourceTitle,
        forkAfterEntryId: targetLeafId ?? undefined,
        forkedAt: Date.now()
      } satisfies ForkOriginCustomData)
    } catch {
      // Best-effort; header.parentSession still preserves lineage.
    }

    const inheritedMessageCount = this.countRenderableContextMessages(forkedSession.sessionManager)
    const forkOrigin: AgentForkOrigin = {
      parentSessionId: sessionId,
      parentSessionTitle: sourceTitle,
      inheritedMessageCount,
      parentExists: true
    }

    return { sessionId: newSessionId, forkOrigin }
  }

  /**
   * List the user messages on the current branch of an active session, mapped
   * to their session-entry ids. The renderer needs these ids to bind
   * rewind/fork actions to concrete bubbles. Only entries on the active
   * branch are returned, so ids always resolve after navigation.
   */
  public listBranchUserEntries(sessionId: string): Array<{ entryId: string; text: string }> {
    const active = this.activeSessions.get(sessionId)
    if (!active) return []
    const branch = active.session.sessionManager.getBranch()
    const result: Array<{ entryId: string; text: string }> = []
    for (const entry of branch) {
      if (entry.type === 'message' && entry.message.role === 'user') {
        const text =
          active.rawUserInputByEntryId?.get(entry.id) ?? this.extractUserText(entry.message.content)
        if (text) result.push({ entryId: entry.id, text })
      }
    }
    return result
  }

  public async deleteSession(sessionId: string): Promise<void> {
    this.clearPendingMessageUpdate(sessionId)
    this.writes.cancelSession(sessionId)
    this.pinnedSessions.delete(sessionId)
    this.sessionOwners.delete(sessionId)
    // 会话删除后未读标记失去意义，一并清除（幂等：不在集合时不发广播）。
    this.clearUnread(sessionId)

    // Worker 级联：先收集名下 worker 的会话文件位置（注册表随后即被内核清空），
    // onParentDestroyed 级联 abort + 释放会话，最后连同会话文件一并删除——
    // 孤儿文件永久占盘，没有独立 GC。
    const ownedWorkers = this.subagentService.listByParent(sessionId)
    const workerFiles = ownedWorkers
      .map((worker) => worker.outputFile)
      .filter((file): file is string => typeof file === 'string' && file.length > 0)
    const workerSessionIds = ownedWorkers
      .map((worker) => worker.session?.workerSessionId ?? this.workerIdToSessionId.get(worker.id))
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
    await this.subagentService.onParentDestroyed(sessionId)

    const active = this.activeSessions.get(sessionId)
    if (active) {
      try {
        await active.session.abort()
      } catch {
        // intentionally ignored
      }
      this.writes.endScan(active.scanWindow)
      active.unsubscribe()
      // dispose 不会关闭 MCP transport。
      void closeMcpTransports(sessionId)
      try {
        active.session.dispose()
      } catch {
        // intentionally ignored
      }
      this.activeSessions.delete(sessionId)
    }

    const sessionFile = await this.withFileOpsLock(sessionId, async () => {
      const file = await this.findSessionFile(sessionId)
      if (file) {
        this.sessionMetaCache.delete(file)
        const removed = await rm(file, { force: true }).then(() => true, () => false)
        if (removed) await this.sessionAssets.removeSessionAssets(sessionId).catch(() => undefined)
      }
      this.sessionFilePathCache.delete(sessionId)
      return file
    })

    // worker 会话文件级联删除（best-effort，找不到/占用不阻塞父会话删除）。
    for (const workerFile of workerFiles) {
      if (!workerFile || workerFile === sessionFile) continue
      this.sessionMetaCache.delete(workerFile)
      await rm(workerFile, { force: true }).catch(() => undefined)
    }
    // worker 的会话级目录（file-changes 撤销数据 / event-timeline 调试日志）：
    // 磁盘无独立 GC，生命周期跟随父会话——文件已删目录犹存同样是孤儿占盘。
    for (const workerSessionId of workerSessionIds) {
      this.sessionFilePathCache.delete(workerSessionId)
      await rm(join(this.sessionsDir, workerSessionId), { recursive: true, force: true }).catch(() => undefined)
    }

    const current = this.store.get('agent_current_session')
    if (current === sessionId) {
      this.store.delete('agent_current_session')
    }
    // 会话删除后其持久化配置随之失效（文件已删，恢复无望）
    this.store.delete(`agent_session_prefs.${sessionId}`)
    const pinnedHistorySessionIds = this.readHistoryPinnedSessionIds()
    if (pinnedHistorySessionIds.delete(sessionId)) {
      this.writeHistoryPinnedSessionIds(pinnedHistorySessionIds)
    }
  }

  /**
   * 从分支消息序列中生成"复制对话"用的精简文本：每个用户回合只保留
   * 用户 query 与该回合内最后一个带非空文本的 assistant 消息（即 UI 中的
   * final answer——中间过渡文本、思考与工具调用全部剔除）。
   */
  private buildExportTranscript(
    title: string,
    entries: Array<{ id?: string; type?: string; message?: { role?: string; content?: unknown } }>,
    rawInputs?: Map<string, string>
  ): string {
    const extractText = (content: unknown): string => {
      if (typeof content === 'string') return content.trim()
      if (!Array.isArray(content)) return ''
      return content
        .filter(
          (part): part is { type: 'text'; text: string } =>
            !!part && typeof part === 'object' && (part as { type?: string }).type === 'text'
        )
        .map((part) => part.text)
        .join('')
        .trim()
    }

    interface Turn {
      query: string
      answer: string
    }
    const turns: Turn[] = []
    let current: Turn | null = null
    for (const entry of entries) {
      if (entry.type !== 'message') continue
      const role = entry.message?.role
      if (role === 'user') {
        const recorded = entry.id ? rawInputs?.get(entry.id) : undefined
        const query = recorded ?? collapseExpandedSkillBlocks(extractText(entry.message?.content))
        if (!query) continue
        current = { query, answer: '' }
        turns.push(current)
      } else if (role === 'assistant' && current) {
        const text = extractText(entry.message?.content)
        // 同一回合内后面的非空文本覆盖前面的：最后一段才是 final answer，
        // 之前的只是"我先看一下…"这类过渡叙述。
        if (text) current.answer = text
      }
    }

    const parts: string[] = [`<conversation title="${title || '新对话'}">`]
    for (const turn of turns) {
      parts.push(`<user_query>\n${turn.query}\n</user_query>`)
      if (turn.answer) {
        // final answer 保留原始 Markdown 结构，不做转义或改写。
        parts.push(`<assistant_final_answer>\n${turn.answer}\n</assistant_final_answer>`)
      }
    }
    parts.push('</conversation>')
    return parts.join('\n\n')
  }

  /**
   * 导出会话的精简对话文本（复制用）与原始 .jsonl 文件路径。
   * 优先读取内存中的活动会话（含未落盘的最新状态），否则从磁盘打开。
   * 新创建但尚未提问的会话可能没有落盘文件，此时 filePath 为 null。
   */
  public async getSessionExport(
    sessionId: string
  ): Promise<{ filePath: string | null; transcript: string }> {
    const filePath = (await this.findSessionFile(sessionId)) ?? null

    const active = this.activeSessions.get(sessionId)
    let branch: Array<{ id?: string; type?: string; message?: { role?: string; content?: unknown } }> = []
    let rawInputs: Map<string, string> | undefined
    let title = '新对话'
    if (active) {
      title = this.resolveLiveSessionTitle(sessionId, active)
      rawInputs = active.rawUserInputByEntryId
      try {
        branch = active.session.sessionManager.getBranch()
      } catch {
        branch = []
      }
    } else {
      if (!filePath) {
        return { filePath: null, transcript: '' }
      }
      const { SessionManager } = await this.getPi()
      const manager = SessionManager.open(filePath, this.sessionsDir)
      rawInputs = this.loadRawUserInputsFromSession(manager)
      title = (manager.getSessionName() || '').trim() || title
      if (title === '新对话') {
        const cached = this.sessionMetaCache.get(filePath)?.meta
        const metaTitle = cached?.name || cached?.firstMessage
        if (metaTitle) title = metaTitle.slice(0, 48)
      }
      try {
        branch = manager.getBranch()
      } catch {
        branch = []
      }
    }

    return { filePath, transcript: this.buildExportTranscript(title, branch, rawInputs) }
  }

  /**
   * Read only the first 8KB of a .jsonl file to extract the session header `id`
   * (falling back to full read only if the first line exceeds 8KB).
   */
  private async readSessionHeaderId(fullPath: string): Promise<string | undefined> {
    const handle = await open(fullPath, 'r')
    try {
      const buf = Buffer.allocUnsafe(SESSION_HEADER_PEEK_BYTES)
      const { bytesRead } = await handle.read(buf, 0, SESSION_HEADER_PEEK_BYTES, 0)
      if (bytesRead <= 0) return undefined
      const slice = buf.toString('utf8', 0, bytesRead)
      const newlineIdx = slice.indexOf('\n')
      let firstLine: string
      if (newlineIdx >= 0) {
        firstLine = slice.slice(0, newlineIdx)
      } else if (bytesRead === SESSION_HEADER_PEEK_BYTES) {
        const full = await readFile(fullPath, 'utf8')
        const fullNl = full.indexOf('\n')
        firstLine = fullNl >= 0 ? full.slice(0, fullNl) : full
      } else {
        firstLine = slice
      }
      if (!firstLine.trim()) return undefined
      const header = JSON.parse(firstLine) as { type?: string; id?: string }
      return header.type === 'session' && typeof header.id === 'string' ? header.id : undefined
    } finally {
      await handle.close()
    }
  }

  /**
   * Locate the on-disk .jsonl file for a session id by matching the header's
   * `id` field. Shared by resumeSession (read path) and renameSession
   * (append path).
   */
  private async findSessionFile(sessionId: string): Promise<string | undefined> {
    const cachedPath = this.sessionFilePathCache.get(sessionId)
    if (cachedPath) {
      try {
        const headerId = await this.readSessionHeaderId(cachedPath)
        if (headerId === sessionId) return cachedPath
      } catch {
        // cache stale; fall through to dir scan
      }
      this.sessionFilePathCache.delete(sessionId)
    }

    for (const [filePath, entry] of this.sessionMetaCache.entries()) {
      if (entry.meta?.id === sessionId) {
        try {
          await stat(filePath)
          this.sessionFilePathCache.set(sessionId, filePath)
          return filePath
        } catch {
          this.sessionMetaCache.delete(filePath)
        }
      }
    }

    try {
      const files = (await readdir(this.sessionsDir)).filter((f) => f.endsWith('.jsonl'))
      files.sort((a, b) => {
        const aHit = a.includes(sessionId) ? 0 : 1
        const bHit = b.includes(sessionId) ? 0 : 1
        return aHit - bHit
      })
      for (const file of files) {
        const fullPath = join(this.sessionsDir, file)
        try {
          const headerId = await this.readSessionHeaderId(fullPath)
          if (headerId) {
            this.sessionFilePathCache.set(headerId, fullPath)
            if (headerId === sessionId) {
              return fullPath
            }
          }
        } catch {
          // ignore unreadable entries
        }
      }
    } catch {
      // intentionally ignored
    }
    return undefined
  }

  /**
   * Rename a session's display title. pi persists the name as a `session_info`
   * entry in the session file, so renaming works for both live sessions
   * (setSessionName, emits session_info_changed) and disk-only sessions
   * (open a throwaway manager just to append the entry).
   */
  public async renameSession(sessionId: string, name: string): Promise<void> {
    const sanitized = name.replace(/[\r\n]+/g, ' ').trim()
    if (!sanitized) {
      throw new Error('会话标题不能为空')
    }

    const active = this.activeSessions.get(sessionId)
    if (active) {
      active.session.setSessionName(sanitized)
      active.title = sanitized
      return
    }

    const sessionFile = await this.findSessionFile(sessionId)
    if (!sessionFile) {
      throw new Error(`Session ${sessionId} not found on disk`)
    }
    const { SessionManager } = await this.getPi()
    // The entry becomes a child of the current leaf; harmless for the
    // conversation tree since session_info is metadata, not a message.
    const manager = SessionManager.open(sessionFile, this.sessionsDir)
    manager.appendSessionInfo(sanitized)
  }

  private normalizeSessionPath(p: string): string {
    return resolve(p).replace(/\\/g, '/').toLowerCase()
  }

  private resolveLiveSessionTitle(sessionId: string, active: ActiveSessionEntry): string {
    try {
      const liveName = active.session.sessionManager.getSessionName()
      if (liveName && liveName.trim()) return liveName.trim().slice(0, 48)
    } catch {
      // intentionally ignored
    }
    if (active.title && active.title.trim()) {
      return active.title.trim().slice(0, 48)
    }
    try {
      const branch = active.session.sessionManager.getBranch()
      for (const entry of branch) {
        if (entry.type === 'message' && entry.message.role === 'user') {
          const text =
            active.rawUserInputByEntryId?.get(entry.id) ?? this.extractUserText(entry.message.content)
          if (text) return text.slice(0, 48)
        }
      }
    } catch {
      // intentionally ignored
    }
    const cachedFile = this.sessionFilePathCache.get(sessionId)
    if (cachedFile) {
      const meta = this.sessionMetaCache.get(cachedFile)?.meta
      const metaTitle = meta?.name || meta?.firstMessage
      if (metaTitle) return metaTitle.slice(0, 48)
    }
    return '新会话'
  }

  private countRenderableContextMessages(sessionManager: SessionManagerType): number {
    try {
      const entries = sessionManager.buildContextEntries()
      let count = 0
      for (const entry of entries) {
        if (entry.type === 'message' && (entry.message.role === 'user' || entry.message.role === 'assistant')) {
          count++
        }
      }
      return count
    } catch {
      return 0
    }
  }

  private inspectBranchForkState(sessionManager: SessionManagerType): {
    forkOriginEntryId?: string
    forkData?: ForkOriginCustomData
    firstBranchMessage?: string
  } {
    const branch = sessionManager.getBranch()
    const rawInputs = this.loadRawUserInputsFromSession(sessionManager)
    let forkOriginEntryId: string | undefined
    let forkData: ForkOriginCustomData | undefined
    let firstBranchMessage: string | undefined

    for (const entry of branch) {
      if (entry.type === 'custom' && entry.customType === FORK_ORIGIN_CUSTOM_TYPE) {
        forkOriginEntryId = entry.id
        forkData = (entry.data as ForkOriginCustomData | undefined) ?? undefined
        firstBranchMessage = undefined
        continue
      }
      if (forkOriginEntryId && !firstBranchMessage && entry.type === 'message' && entry.message.role === 'user') {
        const text = rawInputs.get(entry.id) ?? this.extractUserText(entry.message.content)
        if (text) firstBranchMessage = text
      }
    }

    return { forkOriginEntryId, forkData, firstBranchMessage }
  }

  /** 扫描分支自定义条目判定该会话是否为 Worker（子 Agent）内部会话。 */
  private inspectWorkerOriginState(sessionManager: SessionManagerType): boolean {
    try {
      for (const entry of sessionManager.getBranch()) {
        if (entry.type === 'custom' && entry.customType === WORKER_ORIGIN_CUSTOM_TYPE) {
          return true
        }
      }
    } catch {
      // branch 读取失败按非 worker 处理，不误伤正常会话
    }
    return false
  }

  private async resolveForkOrigin(sessionManager: SessionManagerType): Promise<AgentForkOrigin | undefined> {
    const header = sessionManager.getHeader()
    const parentSessionPath = header?.parentSession
    const { forkOriginEntryId, forkData, firstBranchMessage: _unused } = this.inspectBranchForkState(sessionManager)

    if (!parentSessionPath && !forkData) {
      return undefined
    }

    let inheritedMessageCount: number | undefined
    if (forkOriginEntryId) {
      const contextEntries = sessionManager.buildContextEntries()
      const idx = contextEntries.findIndex((entry) => entry.id === forkOriginEntryId)
      if (idx >= 0) {
        let count = 0
        for (let i = 0; i < idx; i++) {
          const entry = contextEntries[i]
          if (entry.type === 'message' && (entry.message.role === 'user' || entry.message.role === 'assistant')) {
            count++
          }
        }
        inheritedMessageCount = count
      } else {
        // Compaction occurred after the fork marker; anchor at top of retained context.
        inheritedMessageCount = 0
      }
    }

    let parentSessionId = forkData?.parentSessionId
    let parentSessionTitle = forkData?.parentSessionTitle
    let parentExists = false

    if (parentSessionId && this.activeSessions.has(parentSessionId)) {
      const parentActive = this.activeSessions.get(parentSessionId)!
      parentExists = true
      parentSessionTitle = this.resolveLiveSessionTitle(parentSessionId, parentActive)
    } else {
      let resolvedParentPath: string | undefined
      if (parentSessionId) {
        resolvedParentPath = await this.findSessionFile(parentSessionId)
      }
      if (!resolvedParentPath && parentSessionPath && existsSync(parentSessionPath)) {
        resolvedParentPath = parentSessionPath
      }
      if (resolvedParentPath) {
        try {
          const info = await stat(resolvedParentPath)
          if (info.isFile()) {
            const cached = this.sessionMetaCache.get(resolvedParentPath)
            const meta =
              cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs
                ? cached.meta
                : await this.parseDiskSessionFile(resolvedParentPath, info.mtimeMs)
            if (meta) {
              this.sessionMetaCache.set(resolvedParentPath, { size: info.size, mtimeMs: info.mtimeMs, meta })
              this.sessionFilePathCache.set(meta.id, resolvedParentPath)
              parentSessionId = meta.id
              const activeParent = this.activeSessions.get(meta.id)
              parentSessionTitle = activeParent
                ? this.resolveLiveSessionTitle(meta.id, activeParent)
                : (meta.name || meta.firstMessage || '新会话').slice(0, 48)
              parentExists = true
            }
          }
        } catch {
          // ignore unreadable parent
        }
      }
    }

    return {
      parentSessionId,
      parentSessionTitle: parentSessionTitle || '原对话',
      inheritedMessageCount,
      parentExists
    }
  }

  /**
   * Stream-parse a single .jsonl session file once to build both list metadata and model.
   * Cached by { filePath, size, mtimeMs } so unchanged files are never re-read.
   */
  private async parseDiskSessionFile(filePath: string, fallbackMtimeMs: number): Promise<DiskSessionMeta | null> {
    const stream = createReadStream(filePath, { encoding: 'utf8' })
    const rl = createInterface({ input: stream, crlfDelay: Infinity })
    let header: { id?: string; cwd?: string; timestamp?: string; parentSession?: string } | null = null
    let name: string | undefined
    let model: string | undefined
    let messageCount = 0
    let firstMessage = ''
    let firstMessageEntryId: string | undefined
    let sawForkOrigin = false
    let forkParentId: string | undefined
    let forkParentTitle: string | undefined
    let firstBranchMessage = ''
    let firstBranchEntryId: string | undefined
    let lastActivityTime = 0
    let isWorkerSession = false

    try {
      for await (const line of rl) {
        if (!line) continue
        let entry: Record<string, unknown>
        try {
          entry = JSON.parse(line) as Record<string, unknown>
        } catch {
          continue
        }
        if (!header) {
          if (entry.type !== 'session' || typeof entry.id !== 'string') {
            return null
          }
          header = {
            id: entry.id,
            cwd: typeof entry.cwd === 'string' ? entry.cwd : '',
            timestamp: typeof entry.timestamp === 'string' ? entry.timestamp : undefined,
            parentSession: typeof entry.parentSession === 'string' ? entry.parentSession : undefined
          }
          continue
        }
        if (entry.type === 'session_info') {
          const rawName = typeof entry.name === 'string' ? entry.name.trim() : ''
          name = rawName || undefined
          continue
        }
        if (entry.type === 'custom' && entry.customType === FORK_ORIGIN_CUSTOM_TYPE) {
          const data = entry.data as ForkOriginCustomData | undefined
          sawForkOrigin = true
          forkParentId = typeof data?.parentSessionId === 'string' ? data.parentSessionId : forkParentId
          forkParentTitle = typeof data?.parentSessionTitle === 'string' ? data.parentSessionTitle : forkParentTitle
          // Nested forks inherit ancestor fork markers; reset so we capture the
          // first prompt after the latest fork boundary.
          firstBranchMessage = ''
          firstBranchEntryId = undefined
          continue
        }
        if (entry.type === 'custom' && entry.customType === WORKER_ORIGIN_CUSTOM_TYPE) {
          isWorkerSession = true
          continue
        }
        if (entry.type === 'custom' && entry.customType === USER_RAW_INPUT_CUSTOM_TYPE) {
          const data = entry.data as UserRawInputCustomData | undefined
          if (typeof data?.entryId === 'string' && typeof data.rawText === 'string' && data.rawText.trim()) {
            const rawText = data.rawText.trim()
            if (firstMessageEntryId === data.entryId) firstMessage = rawText
            if (firstBranchEntryId === data.entryId) firstBranchMessage = rawText
          }
          continue
        }
        if (entry.type === 'model_change') {
          const modelId = typeof entry.modelId === 'string' ? entry.modelId : ''
          const provider = typeof entry.provider === 'string' ? entry.provider : ''
          if (modelId) {
            model = provider ? `${provider}/${modelId}` : modelId
          }
          continue
        }
        if (entry.type !== 'message') continue

        messageCount++
        const msg = entry.message as { role?: string; content?: unknown; timestamp?: unknown } | undefined
        if (msg && typeof msg.timestamp === 'number' && Number.isFinite(msg.timestamp)) {
          lastActivityTime = Math.max(lastActivityTime, msg.timestamp)
        } else if (typeof entry.timestamp === 'string') {
          const parsed = Date.parse(entry.timestamp)
          if (!Number.isNaN(parsed)) {
            lastActivityTime = Math.max(lastActivityTime, parsed)
          }
        }
        if (msg?.role === 'user') {
          const text = this.extractUserText(msg.content)
          const entryId = typeof entry.id === 'string' ? entry.id : undefined
          if (text) {
            if (!firstMessage) {
              firstMessage = text
              firstMessageEntryId = entryId
            }
            if (sawForkOrigin && !firstBranchMessage) {
              firstBranchMessage = text
              firstBranchEntryId = entryId
            }
          }
        }
      }
    } catch {
      return null
    } finally {
      rl.close()
      stream.destroy()
    }

    if (!header?.id) return null
    const headerTime = header.timestamp ? Date.parse(header.timestamp) : NaN
    const createdAt = !Number.isNaN(headerTime) ? headerTime : fallbackMtimeMs
    const updatedAt =
      lastActivityTime > 0
        ? lastActivityTime
        : !Number.isNaN(headerTime)
          ? headerTime
          : fallbackMtimeMs

    return {
      id: header.id,
      filePath,
      cwd: header.cwd ?? '',
      name,
      firstMessage: firstMessage || '(no messages)',
      parentSessionPath: header.parentSession,
      forkParentId,
      forkParentTitle,
      firstBranchMessage: firstBranchMessage || undefined,
      messageCount,
      createdAt,
      updatedAt,
      model,
      isWorker: isWorkerSession || undefined
    }
  }

  public async listSessions(): Promise<SessionListItem[]> {
    await mkdir(this.sessionsDir, { recursive: true })
    const pinnedHistorySessionIds = this.readHistoryPinnedSessionIds()
    let files: string[] = []
    try {
      files = (await readdir(this.sessionsDir)).filter((f) => f.endsWith('.jsonl'))
    } catch {
      files = []
    }

    const currentPaths = new Set(files.map((f) => join(this.sessionsDir, f)))
    for (const cachedPath of this.sessionMetaCache.keys()) {
      if (!currentPaths.has(cachedPath)) {
        const prev = this.sessionMetaCache.get(cachedPath)
        if (prev?.meta?.id) this.sessionFilePathCache.delete(prev.meta.id)
        this.sessionMetaCache.delete(cachedPath)
      }
    }

    const diskSessions: DiskSessionMeta[] = []
    const STAT_CONCURRENCY = 16
    let idx = 0
    const workers = Array.from({ length: Math.min(STAT_CONCURRENCY, files.length) }, async () => {
      while (idx < files.length) {
        const file = files[idx++]
        const fullPath = join(this.sessionsDir, file)
        try {
          const info = await stat(fullPath)
          if (!info.isFile()) continue
          const cached = this.sessionMetaCache.get(fullPath)
          if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
            if (cached.meta) diskSessions.push(cached.meta)
            continue
          }
          const meta = await this.parseDiskSessionFile(fullPath, info.mtimeMs)
          this.sessionMetaCache.set(fullPath, { size: info.size, mtimeMs: info.mtimeMs, meta })
          if (meta) {
            this.sessionFilePathCache.set(meta.id, fullPath)
            diskSessions.push(meta)
          }
        } catch {
          // ignore unreadable entry
        }
      }
    })
    await Promise.all(workers)

    const result: SessionListItem[] = []
    const seen = new Set<string>()
    const diskTitleById = new Map<string, string>()
    const diskNameById = new Map<string, string>()
    const pathToId = new Map<string, string>()
    const diskMetaById = new Map<string, DiskSessionMeta>()

    for (const item of diskSessions) {
      diskMetaById.set(item.id, item)
      pathToId.set(this.normalizeSessionPath(item.filePath), item.id)
      if (item.firstMessage) {
        diskTitleById.set(item.id, item.firstMessage)
      }
      if (item.name) {
        diskNameById.set(item.id, item.name)
      }
    }

    const titleById = new Map<string, string>()
    for (const item of diskSessions) {
      titleById.set(item.id, (item.name || item.firstMessage || '新会话').slice(0, 48))
    }
    for (const [id, active] of this.activeSessions.entries()) {
      const liveTitle = this.resolveLiveSessionTitle(id, active)
      titleById.set(id, liveTitle)
      const sessionFile = active.session.sessionManager.getSessionFile()
      if (sessionFile) {
        pathToId.set(this.normalizeSessionPath(sessionFile), id)
      }
    }

    for (const [id, active] of this.activeSessions.entries()) {
      const messageCount = active.session.agent.state.messages?.length ?? 0
      if (messageCount === 0) continue
      if (this.workerSessionsHidden) {
        if (diskMetaById.get(id)?.isWorker || this.inspectWorkerOriginState(active.session.sessionManager)) continue
      }
      const liveName = (() => {
        try {
          return active.session.sessionManager.getSessionName()
        } catch {
          return undefined
        }
      })()
      const headerParentPath = active.session.sessionManager.getHeader()?.parentSession
      const branchState = this.inspectBranchForkState(active.session.sessionManager)
      const diskMeta = diskMetaById.get(id)
      const resolvedParentId =
        branchState.forkData?.parentSessionId ??
        (headerParentPath ? pathToId.get(this.normalizeSessionPath(headerParentPath)) : undefined) ??
        diskMeta?.forkParentId
      const isFork = Boolean(resolvedParentId || headerParentPath || branchState.forkData || diskMeta?.parentSessionPath)
      const resolvedParentTitle = resolvedParentId
        ? (titleById.get(resolvedParentId) ?? branchState.forkData?.parentSessionTitle ?? diskMeta?.forkParentTitle)
        : (branchState.forkData?.parentSessionTitle ?? diskMeta?.forkParentTitle)
      const rawBranchMsg = branchState.firstBranchMessage ?? diskMeta?.firstBranchMessage

      const pendingApprovalCount = this.permissionEngine.getPendingApprovalCount(id)

      result.push({
        id,
        title: (liveName || active.title || diskTitleById.get(id) || '新会话').slice(0, 48),
        name: liveName ?? diskNameById.get(id),
        createdAt: active.createdAt,
        updatedAt: active.updatedAt,
        cwd: active.cwd,
        model: this.readNextMessageModel(id)?.modelId ?? active.modelId,
        isRunning: active.isRunning ?? false,
        ...(pendingApprovalCount > 0 ? { pendingApprovalCount } : {}),
        ...(isFork
          ? {
              parentSessionId: resolvedParentId,
              parentSessionTitle: resolvedParentTitle,
              firstBranchMessage: rawBranchMsg ? rawBranchMsg.slice(0, 64) : undefined
            }
          : {})
      })
      seen.add(id)
    }

    for (const item of diskSessions) {
      if (!seen.has(item.id)) {
        if (item.messageCount === 0) continue
        if (this.workerSessionsHidden && item.isWorker) continue
        const resolvedParentId =
          item.forkParentId ??
          (item.parentSessionPath ? pathToId.get(this.normalizeSessionPath(item.parentSessionPath)) : undefined)
        const isFork = Boolean(resolvedParentId || item.parentSessionPath || item.forkParentTitle)
        const resolvedParentTitle = resolvedParentId
          ? (titleById.get(resolvedParentId) ?? item.forkParentTitle)
          : item.forkParentTitle

        result.push({
          id: item.id,
          title: (item.name || item.firstMessage || '新会话').slice(0, 48),
          name: item.name,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
          cwd: item.cwd,
          model: item.model,
          ...(isFork
            ? {
                parentSessionId: resolvedParentId,
                parentSessionTitle: resolvedParentTitle,
                firstBranchMessage: item.firstBranchMessage ? item.firstBranchMessage.slice(0, 64) : undefined
              }
            : {})
        })
        seen.add(item.id)
      }
    }

    return result
      .map((item) =>
        pinnedHistorySessionIds.has(item.id) ? { ...item, pinned: true } : item
      )
      .sort(
        (a, b) =>
          Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt
      )
  }

  public resolveApproval(
    requestId: string,
    decision: 'allow' | 'always' | 'deny',
    pattern?: string
  ): boolean {
    return this.permissionEngine.resolveApproval(requestId, decision, pattern)
  }

  public getPendingApprovals(sessionId?: string): ApprovalRequest[] {
    return this.permissionEngine.getPendingApprovals(sessionId)
  }

  public setPermissionMode(sessionId: string, mode: PermissionMode, ownerId?: string): void {
    // Normalize legacy aliases ('full'/'restricted'/'default'→'auto',
    // 'readonly' preserved) so the persisted value round-trips cleanly.
    const normalized = parseMode(mode)
    this.writeConfigPref('permissionMode', normalized, sessionId, ownerId ?? this.ownerOfSession(sessionId))
    const active = this.activeSessions.get(sessionId)
    if (active) {
      active.permissionMode = normalized
    }
  }

  public getPermissionMode(sessionId?: string, ownerId?: string): PermissionMode {
    if (sessionId) {
      const active = this.activeSessions.get(sessionId)
      if (active) return active.permissionMode
    }
    // ownerId 优先取显式参数：内存归属表（bindSessionOwner）重启即失，
    // 草稿态/重启后读取必须靠调用方显式传入才能定位面板级偏好键。
    return this.resolvePermissionMode(sessionId, ownerId ?? this.ownerOfSession(sessionId))
  }

  public setModel(
    sessionId: string,
    modelId: string,
    providerId?: string,
    ownerId?: string
  ): Promise<{ appliedTiming: 'immediate' | 'next_message' }> {
    return this.withModelMutation(sessionId, () =>
      this.setModelLocked(sessionId, modelId, providerId, ownerId)
    )
  }

  private async setModelLocked(
    sessionId: string,
    modelId: string,
    providerId?: string,
    ownerId?: string
  ): Promise<{ appliedTiming: 'immediate' | 'next_message' }> {
    if (!this.modelRuntime) {
      await this.init()
    }
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    const effectiveOwner = ownerId ?? this.ownerOfSession(sessionId)
    const prov =
      providerId ||
      this.readScoped<string>('providerId', sessionId, effectiveOwner) ||
      (this.store.get('agent_active_provider') as string) ||
      this.firstEnabledModel()?.providerId ||
      ''
    if (this.isProviderDisabled(prov)) {
      throw new Error(`供应商 ${prov} 已停用`)
    }
    const modelObj = runtime.getModel(prov, modelId)
    if (!modelObj) {
      throw new Error(`找不到模型 ${prov}:${modelId}`)
    }
    if (!this.getAvailableModelKeys().has(`${prov}:${modelId}`)) {
      throw new Error(`模型 ${modelObj.name || modelId} 当前不可用，请检查该供应商的登录状态或刷新模型目录`)
    }

    const active = this.activeSessions.get(sessionId)
    if (active) {
      const current = active.session.model
      const targetAlreadyActive =
        Boolean(current) && current.provider === prov && current.id === modelId
      const runActive = this.isAgentRunActive(active)

      if (runActive && targetAlreadyActive) {
        // 运行中切回当前模型只取消待切换选择，不能再次触碰底层 session.model。
        if (active.nextMessageThinkingLevel) {
          this.writeConfigPref('thinkingLevel', active.session.thinkingLevel, sessionId, effectiveOwner)
        }
        this.clearNextMessageModel(sessionId, active)
        this.writeConfigPref('providerId', prov, sessionId, effectiveOwner)
        this.writeConfigPref('modelId', modelId, sessionId, effectiveOwner)
        this.pushRecentModel(prov, modelId)
        this.sendRuntimeChanged('model')
        return { appliedTiming: 'immediate' }
      }
      if (runActive) {
        // 连续运行内不改底层 session.model；工具续请求、重试与压缩继续使用当前模型。
        if (active.nextMessageThinkingLevel) {
          this.writeConfigPref('thinkingLevel', active.session.thinkingLevel, sessionId, effectiveOwner)
        }
        this.clearNextMessageModel(sessionId, active)
        this.writeNextMessageModel(sessionId, active, { providerId: prov, modelId })
        this.writeConfigPref('providerId', prov, sessionId, effectiveOwner)
        this.writeConfigPref('modelId', modelId, sessionId, effectiveOwner)
        this.pushRecentModel(prov, modelId)
        this.sendRuntimeChanged('model')
        return { appliedTiming: 'next_message' }
      }

      await active.session.setModel(modelObj, { persist: true })
      active.modelId = modelId
      active.providerId = prov
      this.writeConfigPref('thinkingLevel', active.session.thinkingLevel, sessionId, effectiveOwner)
      this.clearNextMessageModel(sessionId, active)
      this.writeConfigPref('providerId', prov, sessionId, effectiveOwner)
      this.writeConfigPref('modelId', modelId, sessionId, effectiveOwner)
      this.pushRecentModel(prov, modelId)
    } else {
      if (sessionId) this.clearNextMessageModel(sessionId)
      this.writeConfigPref('providerId', prov, sessionId, effectiveOwner)
      this.writeConfigPref('modelId', modelId, sessionId, effectiveOwner)
      this.pushRecentModel(prov, modelId)
    }
    this.sendRuntimeChanged('model')
    return { appliedTiming: 'immediate' }
  }

  public getRuntimeSnapshot(sessionId?: string, ownerId?: string): AgentRuntimeSnapshot {
    const providers = this.buildProviders()
    const status = this.getSessionStatus(sessionId, ownerId)
    const active = status?.active ?? this.getActiveModelInfo(sessionId, ownerId)
    return {
      providers,
      active,
      modelFallback: status?.modelFallback ?? null,
      favorites: this.getFavoriteModels(),
      recent: this.getRecentModels(),
      context: status?.context ?? null,
      stats: status?.stats ?? null
    }
  }

  /**
   * 目录刷新专用的被动快照：只投影供应商目录与偏好，不解析活动模型。
   * 自动刷新可能被窗口聚焦、选择器打开高频触发，不能借这些读取顺带
   * 改写模型偏好或入队“模型失效回退”提示。
   */
  private getCatalogSnapshot(): AgentRuntimeSnapshot {
    return {
      providers: this.buildProviders(),
      active: EMPTY_ACTIVE_MODEL,
      modelFallback: null,
      favorites: this.getFavoriteModels(),
      recent: this.getRecentModels(),
      context: null,
      stats: null
    }
  }

  public getSessionStatus(sessionId?: string, ownerId?: string): AgentSessionStatus | null {
    const resolvedOwner = ownerId ?? this.ownerOfSession(sessionId)
    // 无作用域的内部读取（例如刷新流程里顺手取的全局快照）不消费提示，留给 UI 的下一次作用域读取。
    const hasExplicitScope = sessionId !== undefined || ownerId !== undefined
    const active = this.getActiveModelInfo(sessionId, resolvedOwner, hasExplicitScope)
    const modelFallback = hasExplicitScope ? this.consumeModelFallbackNotice(sessionId, resolvedOwner) : null
    const session = this.resolveSession(sessionId)
    if (!session) {
      return { active, modelFallback, context: null, stats: null, compaction: null }
    }
    let context: AgentContextUsage | null = null
    try {
      const usage = session.getContextUsage()
      context = usage ? { tokens: usage.tokens, contextWindow: usage.contextWindow, percent: usage.percent } : null
    } catch {
      context = null
    }
    let stats: AgentSessionStats | null = null
    try {
      const raw = session.getSessionStats()
      stats = {
        input: raw.tokens.input,
        output: raw.tokens.output,
        cacheRead: raw.tokens.cacheRead,
        cacheWrite: raw.tokens.cacheWrite,
        total: raw.tokens.total,
        cost: raw.cost
      }
    } catch {
      stats = null
    }
    let compaction: AgentSessionStatus['compaction'] = null
    try {
      const cs = session.settingsManager?.getCompactionSettings(session.model ?? undefined)
      compaction = {
        enabled: session.autoCompactionEnabled,
        isCompacting: session.isCompacting,
        reserveTokens: cs?.reserveTokens ?? 0,
        keepRecentTokens: cs?.keepRecentTokens ?? 0,
        manualPending: Boolean(this.activeSessions.get(sessionId ?? '')?.pendingManualCompact)
      }
    } catch {
      compaction = null
    }
    return { active, modelFallback, context, stats, compaction }
  }

  public async compactSession(
    sessionId: string,
    instructions?: string
  ): Promise<{ state: 'started' | 'queued' | 'cancelled' | 'already-compacting' }> {
    const active = this.activeSessions.get(sessionId)
    if (!active) throw new Error(`Cannot compact inactive session: ${sessionId}`)
    if (active.session.isCompacting) return { state: 'already-compacting' }
    // 再次点击 = 取消排队，构成开关语义。
    if (active.pendingManualCompact) {
      active.pendingManualCompact = undefined
      this.pushSessionStatus(sessionId)
      return { state: 'cancelled' }
    }
    // 空闲时立即执行；运行中只登记意图，在 agent_settled 边界执行——
    // 与自动压缩/Claude Code 的回合边界语义一致，绝不打断执行中的回合。
    if (active.session.isIdle) {
      await this.ensureActiveSessionModel(sessionId)
      await active.session.compact(instructions)
      return { state: 'started' }
    }
    active.pendingManualCompact = { instructions }
    this.pushSessionStatus(sessionId)
    return { state: 'queued' }
  }

  /** 在 agent_settled 边界调度排队的手动压缩。
   *  "Nothing to compact"/"Already compacted" 是良性结果（自动压缩已先行处理），静默吞掉。 */
  private flushPendingManualCompact(sessionId: string, active: ActiveSessionEntry): void {
    const pending = active.pendingManualCompact
    if (!pending) return
    // compact() 的第一个 await（abort()）会挂起执行，控制器赋值落在后续微任务里；
    // 若同步就地启动，同一轮 settled 同步段内_deferredSettledActions 中的 prompt 会穿透
    // pi 的压缩守卫，造成新 run 与压缩真并发。因此延迟到本轮事件循环之后，并复查会话状态。
    setImmediate(() => {
      if (this.activeSessions.get(sessionId) !== active) return
      if (active.session.isCompacting) {
        // 压缩已在进行（例如自动压缩抢先），意图已满足，直接消化掉排队。
        if (active.pendingManualCompact === pending) {
          active.pendingManualCompact = undefined
          this.pushSessionStatus(sessionId)
        }
        return
      }
      if (!active.session.isIdle || (active.promptIngress ?? 0) > 0) {
        // 新消息抢先开始了下一轮 run（或正在 preflight 入站窗口内）：
        // 压缩意图重新挂起，等下一次 agent_settled / ingress 归零。
        return
      }
      if (active.pendingManualCompact !== pending) {
        // 用户在等待窗口内取消了排队。
        return
      }
      void (async () => {
        try {
          await this.ensureActiveSessionModel(sessionId)
        } catch (err) {
          if (this.activeSessions.get(sessionId) !== active || active.pendingManualCompact !== pending) return
          active.pendingManualCompact = undefined
          console.error(`[AgentSessionService] deferred compact model unavailable for session ${sessionId}:`, err)
          this.pushSessionStatus(sessionId)
          return
        }
        if (this.activeSessions.get(sessionId) !== active || active.pendingManualCompact !== pending) return
        if (active.session.isCompacting) {
          active.pendingManualCompact = undefined
          this.pushSessionStatus(sessionId)
          return
        }
        if (!active.session.isIdle || (active.promptIngress ?? 0) > 0) {
          // 校验模型期间新回合抢先开始：保留排队意图，等下一次 settled 再执行。
          return
        }
        active.pendingManualCompact = undefined
        try {
          await active.session.compact(pending.instructions)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (!/Nothing to compact|Already compacted/i.test(msg)) {
            console.error(`[AgentSessionService] deferred compact failed for session ${sessionId}:`, err)
          }
        } finally {
          this.pushSessionStatus(sessionId)
        }
      })()
    })
  }

  private pushSessionStatus(sessionId: string): void {
    const wc = this.getWebContents()
    if (!wc || wc.isDestroyed()) return
    const status = this.getSessionStatus(sessionId)
    if (status) {
      wc.send('agent:session-status', { sessionId, status })
    }
  }

  /** compaction_end 后按序补发压缩期间暂存的用户消息。
   *  首条在空闲态正常启动 run；后续条目若会话已在运行则按 followUp 投递，
   *  否则等待前一条真正进入运行态再提交——避免同一 tick 内连发两条
   *  双双落在 preflight 窗口里引发并发 run。 */
  private pumpCompactionPromptQueue(sessionId: string, active: ActiveSessionEntry): void {
    if (active.compactionPromptsDraining) return
    if (!active.pendingCompactionPrompts || active.pendingCompactionPrompts.length === 0) return
    active.compactionPromptsDraining = true
    void (async () => {
      let completedNormally = false
      let deferredForPendingModel = false
      try {
        let first = true
        while (active.pendingCompactionPrompts && active.pendingCompactionPrompts.length > 0) {
          if (this.activeSessions.get(sessionId) !== active) break
          // 压缩失败重试链可能紧接启动新一轮压缩：此时 prompt() 会把消息重新入队，
          // 必须退出等下一次 compaction_end，否则在同一线程内自旋。
          if (active.session.isCompacting) return
          if (this.readNextMessageModel(sessionId) && this.isAgentRunActive(active)) {
            // 待切换模型不能在旧 run 的 followUp 里被消费；等 agent_settled 后从空闲态重放。
            deferredForPendingModel = true
            break
          }
          // 窥视而非移位：投递失败时条目留在队首不丢失，但也不再自动重试
          // （持久性失败会造成热循环），仅等下一次 compaction_end 再触发；
          // 直发路径不重泵—— normalizeSkillCommands/resume 持久失败时直发同样失败，
          // 用户能感知，不值得为低概率边角追加复杂度。
          const item = active.pendingCompactionPrompts[0]
          if (!item) break
          if (!first) {
            if (!active.session.isStreaming) {
              await this.waitForRunStart(active.session)
              if (this.activeSessions.get(sessionId) !== active) break
            }
          }
          first = false
          // 暂存消息是空闲态产生的，运行中一律按 followUp 按序排队——
          // 不用原始 steer：那会打断前一条消息的回合，违背用户按序发送的意图。
          if (item.kind === 'continue') {
            if (!active.session.isStreaming && !active.isRunning) {
              await this.continueSession(sessionId, item.editorContext)
            }
          } else {
            const replayBehavior = active.session.isStreaming ? ('followUp' as const) : item.streamingBehavior
            await this.prompt(sessionId, item.promptText, item.attachments, replayBehavior, item.images, item.editorContext)
          }
          // 投递成功才出队；若期间被压缩拦截重新入队（重试链竞态），新副本在队尾，
          // 此处 shift 掉的仍是队首原本，消息总量不变。
          if (active.pendingCompactionPrompts[0] === item) {
            active.pendingCompactionPrompts.shift()
          }
        }
        completedNormally = true
      } catch (err) {
        console.error(`[AgentSessionService] compaction prompt replay failed for session ${sessionId}:`, err)
      } finally {
        active.compactionPromptsDraining = false
        // 仅在正常跑完（队空或中途压缩重启）时收尾；异常路径不自动重试，避免热循环。
        if (
          completedNormally &&
          !deferredForPendingModel &&
          !active.session.isCompacting &&
          active.pendingCompactionPrompts &&
          active.pendingCompactionPrompts.length > 0
        ) {
          this.pumpCompactionPromptQueue(sessionId, active)
        }
      }
    })()
  }

  /** 等待会话真正进入运行态；超时兜底放行（慢 preflight / 启动失败均不阻塞后续补发）。 */
  private async waitForRunStart(session: AgentSession, timeoutMs = 5000): Promise<void> {
    const start = Date.now()
    while (!session.isStreaming && Date.now() - start < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
  }

  public setAutoCompaction(sessionId: string, enabled: boolean): AgentSessionStatus | null {
    const active = this.activeSessions.get(sessionId)
    if (!active) return null
    active.session.setAutoCompactionEnabled(enabled)
    return this.getSessionStatus(sessionId)
  }

  public getCompressionConfig(): CompressionConfig {
    const stored = this.store.get(COMPRESSION_STORE_KEY) as Partial<CompressionConfig> | undefined
    return { ...DEFAULT_COMPRESSION_CONFIG, ...(stored && typeof stored === 'object' ? stored : {}) }
  }

  public setCompressionConfig(patch: Partial<CompressionConfig>): CompressionConfig {
    const next = { ...this.getCompressionConfig(), ...patch }
    this.store.set(COMPRESSION_STORE_KEY, next)
    return next
  }

  // ── 会话 AI 自动命名 ──────────────────────────────────────────────
  //
  // 失败判定（命中任意一条即视为失败，保留"首条用户消息截断"的兜底标题）：
  //   1. 未配置命名模型（modelOverride 为空）——此时不发起任何调用；
  //   2. 配置的模型在目录中不存在或所属供应商已停用/无凭据；
  //   3. LLM 调用抛错（网络/鉴权/限流）、超时 30s，或 stopReason 为
  //      error/aborted/length（length = 输出被截断，标题不完整）；
  //   4. 响应为空、无法提取 title 字段，或清洗后为空/超长/含思考泄漏；
  //   5. 竞态守卫：生成期间用户已手动重命名（session_info 已存在），AI 结果让位。
  // 首次失败后重试一次；重试仍失败则永久放弃（每会话只尝试一轮）。

  public getSessionNamingConfig(): SessionNamingConfigView {
    const stored = this.store.get(SESSION_NAMING_STORE_KEY)
    const normalized = normalizeSessionNamingConfig(stored ?? DEFAULT_SESSION_NAMING_CONFIG)
    const model = this.findConfiguredModel(normalized.modelOverride)
    const availableThinkingLevels = model ? this.levelsForModel(model) : []
    return {
      ...normalized,
      modelAvailable: Boolean(model),
      availableThinkingLevels,
      effectiveThinkingLevel: this.resolveThinkingLevelForModel(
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
      this.store.get(SESSION_NAMING_STORE_KEY) ?? DEFAULT_SESSION_NAMING_CONFIG
    )
    const normalized = typeof modelOverride === 'string' && parseModelRef(modelOverride) ? modelOverride : null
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
    this.store.set(SESSION_NAMING_STORE_KEY, next)
    return next
  }

  /** 解析当前命名模型与思考强度；未配置或不可用时抛出面向用户的错误。 */
  private resolveSessionNamingModel(): { model: Model<Api>; reasoning: AgentThinkingLevel } {
    const namingConfig = this.getSessionNamingConfig()
    const ref = namingConfig.modelOverride
    if (!ref) throw new Error('请先设置会话命名模型')
    if (!this.modelRegistry) throw new Error('模型目录尚未就绪')
    const parsed = parseModelRef(ref)
    if (!parsed) throw new Error('命名模型配置无效，请前往设置检查')
    const model = this.modelRegistry.find(parsed.providerId, parsed.modelId) as Model<Api> | undefined
    if (!model) throw new Error('命名模型当前不可用，请前往设置检查')
    return {
      model,
      reasoning: this.resolveThinkingLevelForModel(model, namingConfig.thinkingLevel, 'off')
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
    const active = this.activeSessions.get(sessionId)
    let sourceText = ''
    if (active) {
      sourceText = this.resolveTitleSourceText(active, '')
    } else {
      const filePath = await this.findSessionFile(sessionId)
      if (!filePath) throw new Error('会话不存在或已被删除')
      const { SessionManager } = await this.getPi()
      const manager = SessionManager.open(filePath, this.sessionsDir)
      const firstUserEntry = manager.getBranch().find(
        (entry) => entry.type === 'message' && entry.message.role === 'user'
      )
      if (
        firstUserEntry?.type === 'message' &&
        firstUserEntry.message.role === 'user'
      ) {
        sourceText = this.extractUserText(firstUserEntry.message.content)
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

    const candidates = (await this.listSessions()).filter((session) => {
      if (session.id === excludeSessionId || session.name?.trim()) return false
      if (!session.title.trim() || session.title.trim() === '新会话') return false
      const active = this.activeSessions.get(session.id)
      return !active?.titleGenerationInFlight
    })
    const result: SessionNamingBatchResult = {
      total: candidates.length,
      renamed: 0,
      skipped: 0,
      failed: 0
    }

    for (const candidate of candidates) {
      const activeAtStart = this.activeSessions.get(candidate.id)
      if (activeAtStart?.titleGenerationInFlight) {
        result.skipped++
        continue
      }
      let manager: SessionManagerType | undefined
      let sourceText = ''
      try {
        manager = activeAtStart?.session.sessionManager
        if (!manager) {
          const filePath = await this.findSessionFile(candidate.id)
          if (!filePath) {
            result.skipped++
            continue
          }
          const { SessionManager } = await this.getPi()
          manager = SessionManager.open(filePath, this.sessionsDir)
        }
        if (manager.getSessionName()?.trim()) {
          result.skipped++
          continue
        }
        if (activeAtStart) {
          sourceText = this.resolveTitleSourceText(activeAtStart, '')
        } else {
          const firstUserEntry = manager.getBranch().find(
            (entry) => entry.type === 'message' && entry.message.role === 'user'
          )
          if (
            firstUserEntry?.type === 'message' &&
            firstUserEntry.message.role === 'user'
          ) {
            sourceText = this.extractUserText(firstUserEntry.message.content)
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
        const currentActive = this.activeSessions.get(candidate.id)
        if (currentActive) {
          const currentName = currentActive.session.sessionManager.getSessionName()
          if (currentName?.trim()) {
            result.skipped++
            continue
          }
          currentActive.session.setSessionName(title)
          currentActive.title = title
        } else {
          const filePath = await this.findSessionFile(candidate.id)
          if (!filePath) {
            result.skipped++
            continue
          }
          const { SessionManager } = await this.getPi()
          const currentManager = SessionManager.open(filePath, this.sessionsDir)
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

  private maybeGenerateSessionTitle(sessionId: string, active: ActiveSessionEntry, firstUserText: string): void {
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
      console.warn('[AgentSessionService] session title generation failed unexpectedly:', safeError(err))
    })
  }

  /** 命名输入源：优先用本会话窗口内捕获的首条原始输入；
   *  恢复的旧会话未持久化该字段时，回退到分支里的第一条用户消息。 */
  private resolveTitleSourceText(active: ActiveSessionEntry, liveText: string): string {
    if (active.firstUserTurnText) return active.firstUserTurnText
    try {
      const branch = active.session.sessionManager.getBranch()
      for (const entry of branch) {
        if (entry.type === 'message' && entry.message.role === 'user') {
          const text =
            active.rawUserInputByEntryId?.get(entry.id) ?? this.extractUserText(entry.message.content)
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
    active: ActiveSessionEntry,
    firstUserText: string
  ): Promise<void> {
    try {
      const namingConfig = this.getSessionNamingConfig()
      const ref = namingConfig.modelOverride
      if (!ref || !this.modelRegistry) return
      const parsed = parseModelRef(ref)
      if (!parsed) return
      const model = this.modelRegistry.find(parsed.providerId, parsed.modelId) as Model<Api> | undefined
      if (!model) {
        this.recordNamingFailure(`配置的模型 ${ref} 在目录中不存在或不可用`)
        console.warn(`[AgentSessionService] title model ${ref} not found in registry; keeping truncated title`)
        return
      }

      const prompt = buildTitlePrompt(firstUserText)
      let result: { text: string | null; error?: string } = { text: null }
      const reasoning = this.resolveThinkingLevelForModel(model, namingConfig.thinkingLevel, 'off')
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
      if (this.activeSessions.get(sessionId) !== active) return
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

  /** 最近一次命名失败（内存态）：设置页展示用，重启即清。 */
  private lastNamingFailure: { at: number; reason: string } | null = null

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
    if (!this.modelRegistry) return { ok: false, error: '模型目录尚未就绪' }
    const parsed = parseModelRef(ref)
    if (!parsed) return { ok: false, error: '模型引用格式无效' }
    const model = this.modelRegistry.find(parsed.providerId, parsed.modelId) as Model<Api> | undefined
    if (!model) return { ok: false, error: `模型 ${ref} 在目录中不存在或不可用` }

    const started = Date.now()
    const reasoning = this.resolveThinkingLevelForModel(model, namingConfig.thinkingLevel, 'off')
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
    if (!this.modelRegistry) return { text: null, error: '模型目录尚未就绪' }
    try {
      const response = await this.withTimeout(
        // 同审批调用：streamSimple 才能显式控制思考强度；complete 会落到
        // 各供应商隐式默认值。命名任务默认 off —— 生成短标题不需要推理，
        // 推理型模型开思考只会显著变慢。
        this.modelRegistry.streamSimple(model, {
          systemPrompt: TITLE_SYSTEM_PROMPT_FOR_NAMING,
          messages: [{ role: 'user', content: [{ type: 'text', text: prompt }], timestamp: Date.now() }]
        }, {
          reasoning: reasoning === 'off' ? undefined : reasoning,
          maxTokens: 1024,
          cacheRetention: 'none',
          sessionId: randomUUID()
        }).result() as Promise<{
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

  private withTimeout<T>(promise: Promise<T>, ms: number, label = 'model call timed out'): Promise<T> {
    return new Promise<T>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => rejectPromise(new Error(label)), ms)
      promise.then(
        (value) => { clearTimeout(timer); resolvePromise(value) },
        (err) => { clearTimeout(timer); rejectPromise(err) }
      )
    })
  }

  // ---------------------------------------------------------------------------
  // 模型审批：自动模式下灰色地带（规则管线判定为"需人工确认"的动作）优先交给
  // 审批模型判定。输入刻意收窄为「用户消息 + 待执行工具调用」——不喂 assistant
  // 自述（防 agent 自我辩护说服审批者）、不喂工具结果（注入载荷经工具结果进入
  // 上下文，审批者盲于载荷时"被文件内容指使外发数据"这类链路易判为拒绝）。
  // 模型不可判/出错/超时一律回落人工确认，绝不 fail-open 静默放行。
  // ---------------------------------------------------------------------------

  public getModelApprovalConfig(): ModelApprovalConfigView {
    const stored = this.store.get(MODEL_APPROVAL_STORE_KEY)
    const normalized = normalizeModelApprovalConfig(stored ?? DEFAULT_MODEL_APPROVAL_CONFIG)
    const model = this.findConfiguredModel(normalized.modelOverride)
    const availableThinkingLevels = model ? this.levelsForModel(model) : []
    return {
      ...normalized,
      availableThinkingLevels,
      effectiveThinkingLevel: this.resolveThinkingLevelForModel(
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
    const current = normalizeModelApprovalConfig(this.store.get(MODEL_APPROVAL_STORE_KEY) ?? DEFAULT_MODEL_APPROVAL_CONFIG)
    const next: ModelApprovalConfig = {
      modelOverride: patch.modelOverride !== undefined ? patch.modelOverride : current.modelOverride,
      thinkingLevel:
        patch.thinkingLevel !== undefined ? patch.thinkingLevel : current.thinkingLevel
    }
    if (next.modelOverride !== null && !parseModelRef(next.modelOverride)) {
      next.modelOverride = null
    }
    if (next.thinkingLevel !== null && !isAgentThinkingLevel(next.thinkingLevel)) {
      next.thinkingLevel = null
    }
    this.store.set(MODEL_APPROVAL_STORE_KEY, next)
    // 配置变化即清零失败展示——用户刚换过模型，旧失败原因不再相关。
    this.lastModelApprovalFailure = null
    return next
  }

  /** 按 `providerId/modelId` 查运行时模型；未配置或不可解析时返回 undefined。 */
  private findConfiguredModel(ref: string | null): Model<Api> | undefined {
    if (!ref || !this.modelRegistry) return undefined
    const parsed = parseModelRef(ref)
    if (!parsed) return undefined
    return this.modelRegistry.find(parsed.providerId, parsed.modelId) as Model<Api> | undefined
  }

  /**
   * 解析后台调用的思考强度：用户显式选择且模型支持则直接用；
   * 否则按任务偏好回落（审批 low、命名 off），再不支持取模型最低档。
   * 档位集合来自模型元数据（levelsForModel），不做跨模型硬编码。
   */
  private resolveThinkingLevelForModel(
    model: Model<Api> | undefined,
    configured: AgentThinkingLevel | null,
    preferred: AgentThinkingLevel
  ): AgentThinkingLevel {
    const levels = this.levelsForModel(model)
    if (configured && levels.includes(configured)) return configured
    if (levels.includes(preferred)) return preferred
    if (levels.includes('off')) return 'off'
    return levels[0] ?? 'off'
  }

  private clampThinkingLevelForModel(
    level: AgentThinkingLevel,
    levels: AgentThinkingLevel[]
  ): AgentThinkingLevel {
    if (levels.length === 0 || levels.includes(level)) return level
    const order: AgentThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    const index = order.indexOf(level)
    if (index >= 0) {
      for (let candidate = index + 1; candidate < order.length; candidate++) {
        if (levels.includes(order[candidate])) return order[candidate]
      }
      for (let candidate = index - 1; candidate >= 0; candidate--) {
        if (levels.includes(order[candidate])) return order[candidate]
      }
    }
    return levels[0]
  }

  private lastModelApprovalFailure: { at: number; reason: string } | null = null

  private recordModelApprovalFailure(reason: string): void {
    this.lastModelApprovalFailure = { at: Date.now(), reason: reason.slice(0, 200) }
    console.warn(`[AgentSessionService] model approval failed: ${reason}`)
  }

  /**
   * 仅解释、不裁决：全放行模式下把待执行操作翻译成用户可理解的影响说明。
   * 解释模型与审批模型共用配置和输入边界，但输出不参与 allowed 判定；
   * 模型未配置、调用失败或输出为空时返回 null，人工审批卡保持原样。
   */
  private async explainApproval(
    sessionId: string,
    params: { toolName: string; args: Record<string, unknown>; cwd: string; toolCallId?: string }
  ): Promise<string | null> {
    const config = normalizeModelApprovalConfig(this.store.get(MODEL_APPROVAL_STORE_KEY) ?? DEFAULT_MODEL_APPROVAL_CONFIG)
    if (!config.modelOverride || !this.modelRegistry) return null
    const parsed = parseModelRef(config.modelOverride)
    if (!parsed) return null
    const model = this.modelRegistry.find(parsed.providerId, parsed.modelId) as Model<Api> | undefined
    if (!model) return null

    const promptInput = await this.buildApprovalPromptInput(sessionId, params)
    // 解释不需要推理型裁决，优先关闭思考以降低等待和费用；模型不支持时取最低档。
    const reasoning = this.resolveThinkingLevelForModel(model, null, 'off')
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
      console.warn(`[AgentSessionService] model explanation failed: ${result.error ?? 'unknown error'}`)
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
   * 调用方回落人工审批（无模型解释）。三态裁决语义：
   *  - approve：明确良性且符合用户意图，直接放行；
   *  - deny：无任何合理解读下用户会想要该操作，阻断并把理由作为 tool result
   *    喂回 agent 换路重试，偶发误杀的代价只是一次重试；
   *  - ask：模型不确定或取决于用户偏好——转人工审批，携带模型撰写的影响解释。
   *    这是误杀防线的核心：拿不准的动作不再被强行二分，而是升级给能拍板的人。
   */
  private async tryModelApproval(
    sessionId: string,
    params: { toolName: string; args: Record<string, unknown>; cwd: string; toolCallId?: string }
  ): Promise<
    | { kind: 'approve' }
    | { kind: 'deny'; reason: string }
    | { kind: 'ask'; explanation: string }
    | null
  > {
    const config = normalizeModelApprovalConfig(this.store.get(MODEL_APPROVAL_STORE_KEY) ?? DEFAULT_MODEL_APPROVAL_CONFIG)
    if (!config.modelOverride) return null
    if (!this.modelRegistry) return null

    const active = this.activeSessions.get(sessionId)
    if ((active?.consecutiveModelDenials ?? 0) >= MODEL_APPROVAL_MAX_CONSECUTIVE_DENIALS) {
      return null
    }

    const parsed = parseModelRef(config.modelOverride)
    if (!parsed) return null
    const model = this.modelRegistry.find(parsed.providerId, parsed.modelId) as Model<Api> | undefined
    if (!model) {
      this.recordModelApprovalFailure(`配置的审批模型 ${config.modelOverride} 在目录中不存在或不可用`)
      return null
    }

    const promptInput = await this.buildApprovalPromptInput(sessionId, params)
    const cacheKey = JSON.stringify({ toolName: params.toolName, args: params.args, cwd: params.cwd })
    const cached = active?.modelApprovalCache?.get(cacheKey)
    if (cached && Date.now() - cached.at <= MODEL_APPROVAL_CACHE_TTL_MS) {
      return cached.allowed ? { kind: 'approve' } : { kind: 'deny', reason: '同一操作刚刚被审批模型拒绝' }
    }
    const reasoning = this.resolveThinkingLevelForModel(model, config.thinkingLevel, 'low')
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
      console.warn(`[AgentSessionService] model approval: approve ${params.toolName} (${verdict.reason})`)
      return { kind: 'approve' }
    }
    if (verdict.verdict === 'ask') {
      // ask 打断连续拒绝序列（与 consecutive 的字面语义一致）：
      // 模型愿意把该动作转人工说明它不再坚持当前路径必然越权。
      if (active) active.consecutiveModelDenials = 0
      console.warn(`[AgentSessionService] model approval: ask ${params.toolName} (${verdict.reason.slice(0, 80)})`)
      return { kind: 'ask', explanation: verdict.reason }
    }
    if (active) {
      active.modelApprovalCache ??= new Map()
      active.modelApprovalCache.set(cacheKey, { allowed: false, at: Date.now() })
    }
    if (active) {
      active.consecutiveModelDenials = (active.consecutiveModelDenials ?? 0) + 1
      if (active.consecutiveModelDenials >= MODEL_APPROVAL_MAX_CONSECUTIVE_DENIALS) {
        console.warn(`[AgentSessionService] session ${sessionId} hit consecutive model denial cap; falling back to human approval`)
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
    const active = this.activeSessions.get(sessionId)
    const userMessages = active ? this.collectRecentUserMessages(active) : []
    const recentToolCalls = active ? this.collectRecentToolCalls(active, params.toolCallId) : []
    const scriptFiles = await this.collectApprovalScriptFiles(params.toolName, params.args, params.cwd)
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
  private collectRecentUserMessages(active: ActiveSessionEntry): string[] {
    const collected: string[] = []
    try {
      const branch = active.session.sessionManager.getBranch()
      for (const entry of branch) {
        if (entry.type !== 'message' || entry.message.role !== 'user') continue
        const text =
          active.rawUserInputByEntryId?.get(entry.id) ?? this.extractUserText(entry.message.content)
        const trimmed = text.slice(0, APPROVAL_USER_MESSAGE_CHAR_LIMIT).trim()
        if (trimmed) collected.push(trimmed)
      }
    } catch {
      // 分支读取失败时按无消息处理——审批模型会以更保守的姿态判定。
    }
    return collected.slice(-APPROVAL_USER_MESSAGE_COUNT)
  }

  /** 单次审批模型调用；返回原始文本或结构化错误原因。与命名调用同链，输出预算更小。 */
  /**
   * 收集会话分支上近期的工具调用序列（旧→新），供审批模型评估
   * "先写脚本再跑"的 payload——write/edit 的写入内容在 arguments 里。
   * 只取工具调用本身：assistant 自述（thinking/text 块）不进入序列，
   * 与"不喂 assistant 自述"的输入契约一致。排除本次待审批调用（按 id 匹配），
   * 避免与 Pending tool call 区块重复。
   */
  private collectRecentToolCalls(active: ActiveSessionEntry, pendingToolCallId?: string): RecentToolCallInput[] {
    const collected: RecentToolCallInput[] = []
    try {
      const branch = active.session.sessionManager.getBranch()
      for (const entry of branch) {
        if (entry.type !== 'message' || entry.message.role !== 'assistant') continue
        const content = (entry.message as { content?: unknown }).content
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
      // 分支读取失败时按无序列处理——审批模型只缺失 payload 上下文，
      // fail-closed 契约下会以更保守的姿态判定。
    }
    return collected.slice(-APPROVAL_RECENT_TOOL_CALL_COUNT)
  }

  /**
   * 收集待执行 shell 命令引用的脚本文件内容（fail-closed 预算裁剪）。
   * 仅 bash/powershell 工具：命令中的脚本路径经 extractScriptFileCandidates
   * 启发式提取后从磁盘读入，喂给审批模型评估 payload——不区分作者是 agent
   * 还是预存文件，两者风险画像一致，注入防御靠"一切皆数据"的提示词契约。
   * 预算规则：单文件超 APPROVAL_SCRIPT_FILE_CHAR_LIMIT 或聚合超
   * APPROVAL_SCRIPT_AGGREGATE_CHAR_LIMIT 时整体省略并标注原因，绝不截断前缀
   * （截断会给尾部藏匿留下缺口）； unreadable/二进制文件同样标注省略。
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
    // 候选超上限被丢弃时必须有占位标记：否则审批模型无从知道还有
    // 未评估的脚本，违反 payload 可见性 fail-closed 契约。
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
    if (!this.modelRegistry) return { text: null, error: '模型目录尚未就绪' }
    try {
      const response = await this.withTimeout(
        // streamSimple 是唯一暴露 provider-neutral `reasoning` 的调用路径：
        // complete/stream 会把思考强度交给各供应商适配器的隐式默认值
        // （OpenAI 关、Anthropic adaptive low、其余服务端默认），行为不可预期。
        this.modelRegistry.streamSimple(model, {
          systemPrompt: options?.systemPrompt ?? APPROVAL_SYSTEM_PROMPT,
          messages: [{ role: 'user', content: [{ type: 'text', text: prompt }], timestamp: Date.now() }]
        }, {
          reasoning: reasoning === 'off' ? undefined : reasoning,
          // 裁决默认输出预算 512：ask 态的用户-facing 影响解释（两三句中文）
          // 在 JSON 包装下约需 300+ token，256 时代理输出截断 → 解析失败 →
          // 静默丢失模型解释。解释-only 调用可按需传入更小的预算。
          maxTokens: options?.maxTokens ?? 512,
          cacheRetention: 'none',
          sessionId: randomUUID()
        }).result() as Promise<{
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
   * 样本是一个明确良性的灰色地带调用，期望 approve；输出结构合格即算通过，
   * 同时如实展示 verdict 让用户感知模型的判定倾向。
   */
  public async testModelApproval(): Promise<ModelApprovalTestResult> {
    const config = normalizeModelApprovalConfig(this.store.get(MODEL_APPROVAL_STORE_KEY) ?? DEFAULT_MODEL_APPROVAL_CONFIG)
    const ref = config.modelOverride
    if (!ref) return { ok: false, error: '未配置审批模型' }
    if (!this.modelRegistry) return { ok: false, error: '模型目录尚未就绪' }
    const parsed = parseModelRef(ref)
    if (!parsed) return { ok: false, error: '模型引用格式无效' }
    const model = this.modelRegistry.find(parsed.providerId, parsed.modelId) as Model<Api> | undefined
    if (!model) return { ok: false, error: `模型 ${ref} 在目录中不存在或不可用` }

    const started = Date.now()
    const reasoning = this.resolveThinkingLevelForModel(model, config.thinkingLevel, 'low')
    const result = await this.callApprovalModel(model, buildApprovalPrompt(APPROVAL_TEST_SAMPLE), reasoning)
    const elapsedMs = Date.now() - started
    if (result.text === null) return { ok: false, error: result.error ?? '调用失败', elapsedMs }
    const verdict = extractVerdictFromOutput(result.text)
    if (!verdict) return { ok: false, error: '输出无法解析为裁决结果（应输出 JSON verdict）', elapsedMs }
    return { ok: true, verdict: verdict.verdict, reason: verdict.reason, elapsedMs }
  }

  public setThinkingLevel(
    sessionId: string,
    level: AgentThinkingLevel,
    ownerId?: string
  ): Promise<AgentActiveModel> {
    return this.withModelMutation(sessionId, () => this.setThinkingLevelLocked(sessionId, level, ownerId))
  }

  private async setThinkingLevelLocked(
    sessionId: string,
    level: AgentThinkingLevel,
    ownerId?: string
  ): Promise<AgentActiveModel> {
    const effectiveOwner = ownerId ?? this.ownerOfSession(sessionId)
    const active = this.activeSessions.get(sessionId)
    const pendingTarget = active ? this.readNextMessageModel(sessionId) : null
    const pendingTargetHit = pendingTarget
      ? this.pickAvailableModel(pendingTarget.providerId, pendingTarget.modelId, this.getAvailableModelKeys())
      : null
    if (active && pendingTargetHit) {
      // 待生效模型已接管下一次请求的配置，思考强度也只能随它保存，不能改写旧 session。
      const normalized = this.clampThinkingLevelForModel(level, this.levelsForModel(pendingTargetHit.model))
      this.writeNextMessageThinkingLevel(sessionId, active, normalized)
      this.writeConfigPref('thinkingLevel', normalized, sessionId, effectiveOwner)
      return this.getActiveModelInfo(sessionId, effectiveOwner)
    }
    await this.ensureActiveSessionModel(sessionId)
    const session = this.resolveSession(sessionId)
    if (!session) {
      // No live session yet: remember the choice so the next session starts with it.
      // The SDK clamps it to the model's supported levels when the session is created.
      this.writeConfigPref('thinkingLevel', level, sessionId, effectiveOwner)
      return this.getActiveModelInfo(sessionId, effectiveOwner)
    }
    session.setThinkingLevel(level as ThinkingLevel, { persist: true })
    this.writeConfigPref('thinkingLevel', session.thinkingLevel, sessionId, effectiveOwner)
    return this.getActiveModelInfo(sessionId, effectiveOwner)
  }

  public startProviderLogin(providerId: string, type: AgentAuthType): AgentAuthOperation {
    const operation = this.authController.start(providerId, type)
    this.sendRuntimeChanged('login')
    return operation
  }

  public respondProviderAuth(operationId: string, value: string): AgentAuthOperation {
    const operation = this.authController.respond(operationId, value)
    this.sendRuntimeChanged('login')
    return operation
  }

  public cancelProviderAuth(operationId: string): AgentAuthOperation {
    return this.authController.cancel(operationId)
  }

  public listAuthOperations(): AgentAuthOperation[] {
    return this.authController.list()
  }

  public async logoutProvider(providerId: string): Promise<AgentRuntimeSnapshot> {
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    await runtime.logout(providerId)
    // WorkBuddy 的身份头随凭据注入：登出后重注册去掉 X-User-Id/X-Domain/企业头
    const wbSite = workBuddySite(providerId)
    if (wbSite) {
      const models =
        (runtime.getRegisteredProviderConfig(providerId)?.models as ProviderModelConfig[] | undefined) ?? []
      await this.registerWorkBuddyProvider(wbSite, models)
    }
    await runtime.refresh({ allowNetwork: false, providers: [providerId] })
    this.connectivityService.clearResults(providerId)
    this.sendRuntimeChanged('logout')
    return this.getRuntimeSnapshot()
  }

  public async refreshProviderModels(
    providerId: string,
    options: { mode?: 'force' | 'stale'; syncRemoteCatalog?: boolean } = {}
  ): Promise<AgentRuntimeSnapshot> {
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    let state = this.getProviderCatalogRefreshState(providerId)
    if (state.inFlight) {
      if (options.mode === 'stale') return state.inFlight
      // 强制刷新不能被后台刷新降级：等在途请求收敛后重新读取状态再完整执行一次。
      await state.inFlight.catch(() => undefined)
      state = this.getProviderCatalogRefreshState(providerId)
      if (state.inFlight) return state.inFlight
    }

    if (options.mode === 'stale') {
      // 自动刷新只覆盖网关目录（Magpie 与自定义网关）：它们是纯 /v1/models 拉取，
      // 不触发凭据续期。内置供应商与 WorkBuddy 的目录刷新会续期 OAuth 并同步远端
      // 元数据，只在用户明确刷新时执行。
      if (!this.isGatewayCatalogProvider(providerId)) return this.getCatalogSnapshot()
      const now = Date.now()
      if (state.nextRetryAt > now) return this.getCatalogSnapshot()
      if (
        state.lastSuccessAt > 0 &&
        now - state.lastSuccessAt < this.providerCatalogMaxAgeMs(providerId)
      ) {
        return this.getCatalogSnapshot()
      }
    }

    const task = this.performProviderModelsRefresh(
      providerId,
      runtime,
      options.mode !== 'stale',
      options.syncRemoteCatalog ?? options.mode !== 'stale',
      options.mode === 'stale'
    )
      .then((snapshot) => {
        this.recordProviderCatalogSuccess(providerId)
        return snapshot
      })
      .catch((err: unknown) => {
        this.recordProviderCatalogFailure(providerId)
        throw err
      })
    state.inFlight = task
    const clearInFlight = (): void => {
      const current = this.providerCatalogRefreshStates.get(providerId)
      if (current?.inFlight === task) current.inFlight = undefined
    }
    void task.then(clearInFlight, clearInFlight)
    return task
  }

  private isGatewayCatalogProvider(providerId: string): boolean {
    return (
      providerId === MAGPIE_PROVIDER.providerId ||
      this.listCustomGateways().some((item) => item.providerId === providerId)
    )
  }

  private async performProviderModelsRefresh(
    providerId: string,
    runtime: ModelRuntimeType,
    pruneMissingPreferences: boolean,
    syncRemoteCatalog: boolean,
    deferActiveSessions: boolean
  ): Promise<AgentRuntimeSnapshot> {
    if (providerId === MAGPIE_PROVIDER.providerId) {
      const gateway = this.createMagpieGateway()
      const models = await gateway.fetchModels()
      if (models.length === 0) {
        throw new Error('刷新 magpie 模型失败：未获取到任何模型')
      }
      await this.applyGatewayCatalog(
        gateway,
        models,
        syncRemoteCatalog,
        pruneMissingPreferences,
        deferActiveSessions
      )
      return this.getCatalogSnapshot()
    }
    if (workBuddySite(providerId)) {
      await this.refreshWorkBuddyCatalog(providerId, true, pruneMissingPreferences, deferActiveSessions)
      return this.getCatalogSnapshot()
    }
    // User-defined gateways go through the same catalog flow as the built-in
    // magpie provider so /models results get enriched and persisted.
    const custom = this.listCustomGateways().find((item) => item.providerId === providerId)
    if (custom) {
      const gateway = this.createCustomGateway(custom)
      const models = await gateway.fetchModels()
      if (models.length === 0) {
        throw new Error(`刷新 ${providerId} 模型失败：未获取到任何模型`)
      }
      await this.applyGatewayCatalog(
        gateway,
        models,
        syncRemoteCatalog,
        pruneMissingPreferences,
        deferActiveSessions
      )
      return this.getCatalogSnapshot()
    }
    const beforeSignature = catalogSignature(runtime.getModels(providerId))
    const result = await runtime.refresh({ allowNetwork: true, force: true, providers: [providerId] })
    const error = result.errors.get(providerId)
    if (error) throw new Error(`刷新 ${providerId} 模型失败：${safeError(error)}`)
    const afterModels = runtime.getModels(providerId)
    const pruned =
      pruneMissingPreferences &&
      // 内置供应商强制刷新成功后，目录同样视为权威。
      // 空目录不作为权威：未配置或被上游静默跳过的供应商不能据此清空用户偏好。
      afterModels.length > 0 &&
      this.pruneCatalogedKeys(providerId, new Set(afterModels.map((m) => m.id)))
    if (catalogSignature(afterModels) !== beforeSignature) {
      this.refreshActiveSessionModels(providerId, deferActiveSessions)
      this.sendRuntimeChanged('refresh')
    } else if (pruned) {
      this.sendRuntimeChanged('refresh')
    }
    return this.getCatalogSnapshot()
  }

  public async getProviderQuotas(
    providerIds?: string[],
    force = false
  ): Promise<Record<string, AgentProviderQuota>> {
    const targets = this.buildQuotaTargets(providerIds)
    return this.quotaService.fetchAll(targets, { force })
  }

  public async refreshProviderQuota(
    providerId: string,
    force = true
  ): Promise<AgentProviderQuota | null> {
    const [target] = this.buildQuotaTargets([providerId])
    if (!target) return null
    return this.quotaService.fetchForProvider(target, { force })
  }

  private buildQuotaTargets(filterIds?: string[]): QuotaTargetProvider[] {
    const runtime = this.modelRuntime
    if (!runtime) return []
    const filter = filterIds ? new Set(filterIds) : null
    const customMap = new Map(this.listCustomGateways().map((c) => [c.providerId, c]))
    const disabledSet = this.getDisabledProviderIds()
    const targets: QuotaTargetProvider[] = []

    for (const provider of runtime.getProviders()) {
      // Magpie is a local pass-through gateway: upstream account quotas are
      // managed inside the gateway itself, so there is nothing meaningful to query here.
      if (provider.id === MAGPIE_PROVIDER.providerId) continue
      // WorkBuddy 有专用额度通道（ProviderQuotaService.fetchWorkBuddyProviderQuota → /billing/meter/*），
      // 不再排除；它会命中 doFetch 的 oauth 分支，不会落入通用中继探测。
      if (filter && !filter.has(provider.id)) continue
      if (disabledSet.has(provider.id)) continue
      const status = runtime.getProviderAuthStatus(provider.id)
      const isCustom = customMap.has(provider.id)
      const configured =
        status.configured ||
        isCustom ||
        runtime.getModels(provider.id).length > 0
      const authType = status.configured
        ? runtime.isUsingOAuth(provider.id)
          ? 'oauth'
          : 'api_key'
        : undefined
      targets.push({
        id: provider.id,
        name: provider.name || provider.id,
        baseUrl: provider.baseUrl,
        configured,
        isCustom,
        isSubscription: Boolean(provider.auth.oauth?.isSubscription),
        authType,
        customSpec: customMap.get(provider.id)
      })
    }
    return targets
  }

  private sendProviderQuotaUpdated(quota: AgentProviderQuota): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:provider-quota-updated', { quota })
    }
  }

  public getModelConnectivityState(): AgentModelConnectivityState {
    return this.connectivityService.getState()
  }

  public testModelConnectivity(targets: AgentModelConnectivityTarget[]): AgentModelConnectivityRunInfo {
    return this.connectivityService.startTest(targets)
  }

  public cancelModelConnectivity(runId?: string): void {
    this.connectivityService.cancelTest(runId)
  }

  public clearModelConnectivity(providerId?: string): void {
    this.connectivityService.clearResults(providerId)
  }

  private sendModelConnectivityUpdated(event: AgentModelConnectivityEvent): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:model-connectivity-updated', event)
    }
  }

  public async setProviderBaseUrl(providerId: string, baseUrl: string | null): Promise<AgentRuntimeSnapshot> {
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    const provider = runtime.getProvider(providerId)
    if (!provider) throw new Error(`供应商不存在：${providerId}`)

    const customList = this.listCustomGateways()
    const isCustom = customList.some((item) => item.providerId === providerId)
    const isMagpie = providerId === MAGPIE_PROVIDER.providerId
    const canEdit = isCustom || isMagpie || Boolean(provider.auth.apiKey)
    if (!canEdit) {
      throw new Error('该供应商不支持修改端点')
    }

    const trimmed = (baseUrl ?? '').trim().replace(/\/+$/, '')
    if (trimmed && !/^https?:\/\//i.test(trimmed)) {
      throw new Error('baseUrl 需要以 http:// 或 https:// 开头')
    }
    this.providerCatalogRefreshStates.delete(providerId)

    if (isCustom) {
      const list = customList.map((item) =>
        item.providerId === providerId ? { ...item, baseUrl: trimmed || item.baseUrl } : item
      )
      this.store.set(CUSTOM_GATEWAYS_STORE_KEY, list)
      const updated = list.find((item) => item.providerId === providerId)
      if (updated) {
        await this.registerCustomGateway(updated, { syncRemoteCatalog: false })
      }
    }

    if (isMagpie) {
      await this.writeProviderBaseUrlOverride(providerId, trimmed || null)
      this.magpieBaseUrl = trimmed || MAGPIE_PROVIDER.baseUrl
      await this.registerMagpieProvider()
    } else {
      await this.writeProviderBaseUrlOverride(providerId, trimmed || null)
    }
    this.quotaService.invalidate(providerId)
    this.connectivityService.clearResults(providerId)
    await runtime.refresh({ allowNetwork: false, force: true, providers: [providerId] })
    this.refreshActiveSessionModels(providerId)
    this.sendRuntimeChanged('refresh')
    return this.getRuntimeSnapshot()
  }

  private async readProviderBaseUrlOverride(providerId: string): Promise<string | null> {
    try {
      const raw = await readFile(join(this.agentDir, 'models.json'), 'utf8')
      const parsed = JSON.parse(raw) as { providers?: Record<string, { baseUrl?: unknown }> }
      const baseUrl = parsed?.providers?.[providerId]?.baseUrl
      if (typeof baseUrl !== 'string') return null
      const trimmed = baseUrl.trim().replace(/\/+$/, '')
      return trimmed || null
    } catch {
      return null
    }
  }

  /**
   * Merge `{ providers: { [id]: { baseUrl } } }` into models.json. A null
   * baseUrl removes the override (and the provider block if it becomes
   * empty). Preserves every other provider/model entry untouched.
   */
  private async writeProviderBaseUrlOverride(providerId: string, baseUrl: string | null): Promise<void> {
    const path = join(this.agentDir, 'models.json')
    let doc: { providers?: Record<string, Record<string, unknown>> } & Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(await readFile(path, 'utf8')) as typeof doc
      if (parsed && typeof parsed === 'object') doc = parsed
    } catch {
      doc = {}
    }
    const providers = { ...(doc.providers ?? {}) }
    const entry = { ...(providers[providerId] ?? {}) }
    if (baseUrl) entry.baseUrl = baseUrl
    else delete entry.baseUrl
    if (Object.keys(entry).length > 0) providers[providerId] = entry
    else delete providers[providerId]
    doc.providers = providers
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify(doc, null, 2), 'utf8')
  }

  public async dispose(): Promise<void> {
    // Worker 内核先关闭（abort 全部运行中 Worker + dispose 子会话）：
    // 顺序不可逆——下方循环会 dispose 全部 activeSessions，内核再碰已销毁
    // 的 pi 会话会产生噪音错误。退出路径给 worker 与 transport 清理各 5s
    // 上限，避免正常退出被个别僵死进程无限拖住。
    const withTimeout = (task: Promise<unknown>): Promise<void> =>
      Promise.race([
        task.then(() => undefined),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 5000)
          if (typeof timer.unref === 'function') timer.unref()
        })
      ])
    await withTimeout(this.subagentService.shutdown().catch(() => undefined))
    for (const timer of this.pendingMessageUpdates.values()) {
      clearTimeout(timer.timer)
    }
    this.pendingMessageUpdates.clear()
    const transportCloses = [...this.activeSessions.keys()].map((sessionId) =>
      closeMcpTransports(sessionId).catch(() => undefined)
    )
    await withTimeout(Promise.all(transportCloses))
    // worker 级联清理的 close 是 fire-and-forget 且条目已摘除，不在上方批量
    // 收集范围内；经 pendingCloses 登记统一收拢，否则 stdio 子进程随退出泄漏。
    await withTimeout(drainPendingMcpCloses())
    for (const entry of this.activeSessions.values()) {
      try {
        entry.unsubscribe()
      } catch {
        // intentionally ignored
      }
      // MCP transport 已在上方统一等待关闭；此处只销毁会话本体。
      try {
        entry.session.dispose()
      } catch {
        // intentionally ignored
      }
    }
    this.activeSessions.clear()
    this.sessionMetaCache.clear()
    this.sessionFilePathCache.clear()
    this.authController.dispose()
    this.connectivityService.dispose()
    this.permissionEngine.dispose()
    void this.modelRuntime?.settleCredentialWrites().catch(() => undefined)
  }

  private resolveSession(sessionId?: string): AgentSession | null {
    if (sessionId !== undefined) {
      return sessionId ? (this.activeSessions.get(sessionId)?.session ?? null) : null
    }
    const current = this.store.get('agent_current_session')
    if (typeof current === 'string') {
      const entry = this.activeSessions.get(current)
      if (entry) return entry.session
    }
    return this.activeSessions.values().next().value?.session ?? null
  }

  private getActiveModelInfo(sessionId?: string, ownerId?: string, persistFallback = true): AgentActiveModel {
    // ownerId 缺失时回落到会话归属表：草稿态（尚无 sessionId）下调用方必须
    // 显式传入，否则面板级偏好像写进黑洞——写入与读取解析不对称。
    const resolvedOwner = ownerId ?? this.ownerOfSession(sessionId)
    const session = this.resolveSession(sessionId)
    const nextMessage = this.readNextMessageModel(sessionId)
    const nextMessageHit = nextMessage
      ? this.pickAvailableModel(nextMessage.providerId, nextMessage.modelId, this.getAvailableModelKeys())
      : null
    const resolved = nextMessageHit
      ? {
          providerId: nextMessageHit.providerId,
          modelId: nextMessageHit.modelId,
          modelName: nextMessageHit.name,
          model: nextMessageHit.model
        }
      : this.resolveActiveModelSelection(sessionId, resolvedOwner, persistFallback)
    const { providerId, modelId, model } = resolved
    const modelName = resolved.modelName || modelId

    let availableThinkingLevels: AgentThinkingLevel[] = []
    let supportsThinking = false
    let thinkingLevel: AgentThinkingLevel = this.resolveThinkingLevel(sessionId, resolvedOwner) as AgentThinkingLevel
    const sessionModelMatches = Boolean(
      session?.model && providerId && session.model.provider === providerId && session.model.id === modelId
    )
    if (session && sessionModelMatches) {
      try {
        availableThinkingLevels = session.getAvailableThinkingLevels() as AgentThinkingLevel[]
        supportsThinking = session.supportsThinking()
        thinkingLevel = session.thinkingLevel as AgentThinkingLevel
      } catch {
        availableThinkingLevels = []
      }
    }
    if (!availableThinkingLevels.length) {
      availableThinkingLevels = this.levelsForModel(model)
      supportsThinking = availableThinkingLevels.length > 1 || Boolean(model?.reasoning)
      thinkingLevel = this.clampThinkingLevelForModel(thinkingLevel, availableThinkingLevels)
    }

    return {
      providerId,
      modelId,
      modelName,
      thinkingLevel,
      availableThinkingLevels,
      supportsThinking
    }
  }

  private buildProviders(): AgentProvider[] {
    const runtime = this.modelRuntime
    if (!runtime) return []
    const disabledSet = this.getDisabledProviderIds()
    const availableKeys = new Set(runtime.getAvailableSnapshot().map((model) => `${model.provider}:${model.id}`))
    const customMap = new Map(this.listCustomGateways().map((c) => [c.providerId, c]))

    return runtime.getProviders().map((provider) => {
      const disabled = disabledSet.has(provider.id)
      const status = runtime.getProviderAuthStatus(provider.id)
      const custom = customMap.get(provider.id)
      const isCustom = Boolean(custom)
      const models: AgentProviderModel[] = runtime.getModels(provider.id).map((model) => {
        return {
          providerId: model.provider,
          id: model.id,
          name: model.name || model.id,
          available: !disabled && availableKeys.has(`${model.provider}:${model.id}`),
          reasoning: model.reasoning,
          input: model.input.filter((value): value is 'text' | 'image' => value === 'text' || value === 'image'),
          contextWindow: model.contextWindow,
          maxTokens: model.maxTokens,
          thinkingLevels: this.levelsForModel(model)
        }
      })
      const configured = status.configured || models.some((model) => model.available)
      const authType: AgentAuthType | undefined = configured
        ? runtime.isUsingOAuth(provider.id)
          ? 'oauth'
          : 'api_key'
        : undefined
      const defaultBaseUrl = this.defaultBaseUrls.get(provider.id)
      const effectiveBaseUrl = custom?.baseUrl ?? provider.baseUrl
      const endpointEditable =
        isCustom || provider.id === MAGPIE_PROVIDER.providerId || Boolean(provider.auth.apiKey)
      return {
        id: provider.id,
        name: provider.name || provider.id,
        ...(effectiveBaseUrl ? { baseUrl: effectiveBaseUrl } : {}),
        ...(defaultBaseUrl ? { defaultBaseUrl } : {}),
        ...(custom?.api ? { api: custom.api } : {}),
        ...(isCustom ? { isCustom: true } : {}),
        ...(custom?.presetId ? { presetId: custom.presetId } : {}),
        ...(endpointEditable ? { endpointEditable: true } : {}),
        ...(custom?.balanceUrl ? { balanceUrl: custom.balanceUrl } : {}),
        ...(custom?.balancePath ? { balancePath: custom.balancePath } : {}),
        ...(custom?.apiKey && custom.apiKey !== 'custom-gateway' ? { hasStoredApiKey: true } : {}),
        configured,
        ...(authType ? { authType } : {}),
        ...(status.source ? { authSource: status.source } : {}),
        ...(status.label ? { authLabel: status.label } : {}),
        apiKeyAvailable: Boolean(provider.auth.apiKey?.login),
        oauthAvailable: Boolean(provider.auth.oauth),
        ...(provider.auth.oauth?.name ? { oauthName: provider.auth.oauth.name } : {}),
        ...(provider.auth.oauth?.loginLabel ? { oauthLoginLabel: provider.auth.oauth.loginLabel } : {}),
        ...(provider.auth.oauth?.isSubscription ? { isSubscription: true } : {}),
        modelCount: models.length,
        availableModelCount: models.filter((model) => model.available).length,
        models,
        disabled
      }
    })
  }

  /** Compute the thinking levels a model actually accepts, mirroring pi's
   * getSupportedThinkingLevels: reasoning models get all levels through high
   * unless thinkingLevelMap marks a level null; xhigh/max are opt-in. */
  private levelsForModel(model: Model<Api> | undefined): AgentThinkingLevel[] {
    if (!model?.reasoning) return ['off']
    const order: AgentThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    const map = model.thinkingLevelMap as Partial<Record<AgentThinkingLevel, string | null>> | undefined
    return order.filter((level) => {
      const mapped = map?.[level]
      if (mapped === null) return false
      if (level === 'xhigh' || level === 'max') return mapped !== undefined
      return true
    })
  }

  private getDisabledProviderIds(): Set<string> {
    const raw = this.store.get(DISABLED_PROVIDERS_STORE_KEY)
    if (!Array.isArray(raw)) return new Set()
    return new Set(raw.filter((value): value is string => typeof value === 'string'))
  }

  /**
   * magpie 默认不开启：它是本地网关的透传供应商，未显式启用前不参与选模与轮询。
   * 只在停用列表从未初始化过时播种（数组键缺失即视为「未初始化」，老用户也走默认停用）；
   * 键一旦存在（含用户清空后的空数组），完全以用户操作结果为准。
   */
  private seedDefaultDisabledProviders(): void {
    const raw = this.store.get(DISABLED_PROVIDERS_STORE_KEY)
    if (Array.isArray(raw)) return
    this.store.set(DISABLED_PROVIDERS_STORE_KEY, [MAGPIE_PROVIDER.providerId])
  }

  private isProviderDisabled(providerId: string): boolean {
    return this.getDisabledProviderIds().has(providerId)
  }

  private firstEnabledModel(): { providerId: string; modelId: string } | null {
    const runtime = this.modelRuntime
    if (!runtime) return null
    const disabled = this.getDisabledProviderIds()
    for (const model of runtime.getAvailableSnapshot()) {
      if (!disabled.has(model.provider)) return { providerId: model.provider, modelId: model.id }
    }
    return null
  }

  private getFavoriteModelKeys(): Set<string> {
    const raw = this.store.get(FAVORITE_MODELS_STORE_KEY)
    if (!Array.isArray(raw)) return new Set()
    return new Set(
      raw.filter((value): value is string => typeof value === 'string' && value.includes(':'))
    )
  }

  private getRecentModelKeys(): string[] {
    const raw = this.store.get(RECENT_MODELS_STORE_KEY)
    if (!Array.isArray(raw)) return []
    const seen = new Set<string>()
    const result: string[] = []
    for (const value of raw) {
      if (typeof value !== 'string' || !value.includes(':')) continue
      if (seen.has(value)) continue
      seen.add(value)
      result.push(value)
    }
    return result
  }

  private getRecentModels(): AgentFavoriteModel[] {
    const runtime = this.modelRuntime
    if (!runtime) return []
    const disabled = this.getDisabledProviderIds()
    const result: AgentFavoriteModel[] = []
    for (const key of this.getRecentModelKeys()) {
      const sep = key.indexOf(':')
      const providerId = key.slice(0, sep)
      const modelId = key.slice(sep + 1)
      if (!providerId || !modelId || disabled.has(providerId)) continue
      if (!runtime.getModel(providerId, modelId)) continue
      result.push({ providerId, modelId })
    }
    return result
  }

  private pushRecentModel(providerId: string, modelId: string): void {
    const key = `${providerId}:${modelId}`
    const next = [key, ...this.getRecentModelKeys().filter((entry) => entry !== key)]
    this.store.set(RECENT_MODELS_STORE_KEY, next.slice(0, RECENT_MODELS_LIMIT))
  }

  public getFavoriteModels(): AgentFavoriteModel[] {
    const runtime = this.modelRuntime
    if (!runtime) return []
    const disabled = this.getDisabledProviderIds()
    const result: AgentFavoriteModel[] = []
    for (const key of this.getFavoriteModelKeys()) {
      const sep = key.indexOf(':')
      const providerId = key.slice(0, sep)
      const modelId = key.slice(sep + 1)
      if (!providerId || !modelId || disabled.has(providerId)) continue
      if (!runtime.getModel(providerId, modelId)) continue
      result.push({ providerId, modelId })
    }
    return result
  }

  public setProviderDisabled(providerId: string, disabled: boolean): AgentRuntimeSnapshot {
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    if (!runtime.getProvider(providerId)) throw new Error(`供应商不存在：${providerId}`)
    const set = this.getDisabledProviderIds()
    if (disabled) set.add(providerId)
    else set.delete(providerId)
    this.store.set(DISABLED_PROVIDERS_STORE_KEY, [...set])
    // 停用只是视图开关，不触碰收藏/最近数据：它们是用户意图，重新启用后应原样恢复。
    // 模型确实消失的清理由强制目录刷新成功后的 pruneCatalogedKeys 负责；
    // 当前活动模型若因此不可用，由统一的 resolveActiveModelSelection 在快照/发送路径按作用域回退。
    this.sendRuntimeChanged('refresh')
    return this.getRuntimeSnapshot()
  }

  /**
   * 单键增量收藏开关。刻意的宽松写入：不按停用状态、也不按当前目录存在性过滤——
   * 收藏是用户意图数据，只有「实时目录刷新成功」后的 pruneCatalogedKeys 才有权删除。
   * 全量覆盖式写入会把停用供应商期间看不到的 key 静默冲掉，故不提供该语义。
   */
  public setModelFavorite(providerId: string, modelId: string, favored: boolean): AgentRuntimeSnapshot {
    if (!providerId || !modelId) return this.getRuntimeSnapshot()
    const key = `${providerId}:${modelId}`
    const keys = this.getFavoriteModelKeys()
    if (favored) keys.add(key)
    else keys.delete(key)
    this.store.set(FAVORITE_MODELS_STORE_KEY, [...keys])
    this.sendRuntimeChanged('refresh')
    return this.getRuntimeSnapshot()
  }

  /**
   * 目录刷新权威成功后修剪死键：把该供应商已不在新目录中的收藏/最近删除。
   * 仅在拿到真实成功目录的前提下调用——启动加载本地缓存、刷新失败、
   * 空目录兜底都不允许触发，避免把"暂时拿不到"误判成"模型已消失"。
   */
  private pruneCatalogedKeys(providerId: string, validModelIds: Set<string>): boolean {
    const prefix = `${providerId}:`
    const keep = (key: string): boolean =>
      !key.startsWith(prefix) || validModelIds.has(key.slice(prefix.length))
    const storedFavorites = this.getFavoriteModelKeys()
    const storedRecents = this.getRecentModelKeys()
    const favorites = [...this.getFavoriteModelKeys()].filter(keep)
    const recents = storedRecents.filter(keep)
    const changed = favorites.length !== storedFavorites.size || recents.length !== storedRecents.length
    if (changed) {
      this.store.set(FAVORITE_MODELS_STORE_KEY, favorites)
      this.store.set(RECENT_MODELS_STORE_KEY, recents)
    }
    return changed
  }

  public removeRecentModels(items: AgentFavoriteModel[]): AgentRuntimeSnapshot {
    if (!Array.isArray(items)) return this.getRuntimeSnapshot()
    const removals = new Set(
      items
        .filter((item) => item && typeof item.providerId === 'string' && typeof item.modelId === 'string')
        .map((item) => `${item.providerId}:${item.modelId}`)
    )
    const next = this.getRecentModelKeys().filter((key) => !removals.has(key))
    this.store.set(RECENT_MODELS_STORE_KEY, next)
    this.sendRuntimeChanged('refresh')
    return this.getRuntimeSnapshot()
  }

  public listProviders(): ProviderListItem[] {
    if (!this.modelRegistry) return []

    return this.modelRegistry.getAll().length > 0 ? this.listProviderItems() : []
  }

  private listProviderItems(): ProviderListItem[] {
    if (!this.modelRuntime) return []
    return this.modelRuntime.getProviders().map((provider) => {
      const status = this.modelRuntime!.getProviderAuthStatus(provider.id)
      return {
        providerId: provider.id,
        displayName: provider.name || provider.id,
        configured: status.configured,
        authStatus: {
          ok: status.configured,
          error: status.configured ? undefined : status.label
        },
        models: this.modelRuntime!.getModels(provider.id).map((model) => model.id)
      }
    })
  }

  /**
   * List Agent Skills discoverable from a workspace — SKILL.md packages in
   * `skills/`, `.agents/skills`, `.claude/skills` and the agent dir's global
   * skills. Loads a throwaway resource loader per call so it always reflects
   * the on-disk state, not a stale session snapshot.
   */
  public async listSkills(cwd?: string): Promise<Array<{ name: string; description: string; filePath: string; disableModelInvocation: boolean }>> {
    const resolvedCwd = cwd && cwd.trim() ? cwd.trim() : this.activeSessions.values().next().value?.cwd ?? process.cwd()
    // 管理视图需要看到被禁用的条目，因此这里不过滤 disabledSkillNames；
    // 启用状态由返回结构里的 enabled 字段表达。
    const loader = new AgentResourceLoader({
      cwd: resolvedCwd,
      agentDir: this.agentDir,
      extraSkillDirs: this.resolveSkillDirs()
    })
    try {
      await loader.reload()
    } catch {
      return []
    }
    const disabled = new Set(this.getDisabledSkills())
    const bundledRoot = getBundledSkillsRoot()
    return loader.getSkills().skills.map((s) => ({
      name: s.name,
      description: s.description,
      filePath: s.filePath,
      baseDir: s.baseDir,
      disableModelInvocation: s.disableModelInvocation,
      source: this.classifySkillSource(s.filePath, bundledRoot),
      enabled: !disabled.has(s.name)
    }))
  }

  /**
   * skill 来源归类，供设置页分组展示。优先按已知根目录前缀判断：
   * 随包内置 > 默认用户目录 > 用户勾选的附加目录 > 项目内（cwd 之下）> 其他。
   * Windows 下路径比较忽略大小写。
   */
  private classifySkillSource(
    filePath: string,
    bundledRoot: string | null
  ): 'bundled' | 'default' | 'extra' | 'project' | 'other' {
    const within = (root: string): boolean => {
      const normRoot = resolve(root).replace(/[/\\]+$/, '').toLowerCase() + '\\'
      const normPath = resolve(filePath).toLowerCase()
      return normPath.startsWith(normRoot)
    }
    if (bundledRoot && within(bundledRoot)) return 'bundled'
    if (within(join(this.agentDir, 'skills'))) return 'default'
    if (this.getExtraSkillDirs().some((dir) => within(dir))) return 'extra'
    const activeCwd = this.activeSessions.values().next().value?.cwd ?? process.cwd()
    if (within(activeCwd)) return 'project'
    return 'other'
  }

  public getDisabledSkills(): string[] {
    const list = this.store.get('agent_disabled_skills')
    return Array.isArray(list) ? (list as string[]) : []
  }

  public setSkillDisabled(name: string, disabled: boolean): void {
    const skillName = name.trim()
    if (!skillName) return
    const current = new Set(this.getDisabledSkills())
    if (disabled) current.add(skillName)
    else current.delete(skillName)
    this.store.set('agent_disabled_skills', Array.from(current))
  }

  /** 全局规则文件路径：pi 内核按 agentDir 加载 AGENTS.md 注入所有会话 */
  public getGlobalRulesPath(): string {
    return join(this.agentDir, 'AGENTS.md')
  }

  public async readGlobalRules(): Promise<{ path: string; content: string }> {
    const path = this.getGlobalRulesPath()
    try {
      return { path, content: await readFile(path, 'utf8') }
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { path, content: '' }
      throw err
    }
  }

  public async writeGlobalRules(content: string): Promise<void> {
    const path = this.getGlobalRulesPath()
    await mkdir(dirname(path), { recursive: true })
    if (!content.trim()) {
      // 内容清空时删除文件而不是写空文件，保持目录语义干净；
      // 文件本身不存在时 unlink 失败可忽略。
      try {
        await unlink(path)
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
      }
      return
    }
    const tmpPath = `${path}.tmp-${process.pid}`
    await writeFile(tmpPath, content.replace(/\r\n/g, '\n'), 'utf8')
    await rename(tmpPath, path)
  }

  public async readGlobalMemory(): Promise<{
    path: string
    preamble: string
    entries: AgentGlobalMemoryEntry[]
  }> {
    const path = join(this.agentDir, 'MEMORY.md')
    const content = await globalMemoryOps(path).read()
    return { path, ...parseGlobalMemory(content) }
  }

  public async writeGlobalMemory(input: {
    preamble: string
    entries: AgentGlobalMemoryEntry[]
  }): Promise<{ lines: number }> {
    const path = join(this.agentDir, 'MEMORY.md')
    const now = new Date()
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const preamble = input.preamble.trim()
    const entries = input.entries.map((entry) => ({
      ...entry,
      key: entry.key.trim() || `user-${randomUUID()}`,
      date: entry.date.trim() || today,
      content: entry.content.trim()
    }))
    const keys = new Set<string>()
    for (const entry of entries) {
      requireSlug(entry.key, '全局记忆条目 Key')
      if (keys.has(entry.key)) throw new Error(`全局记忆条目 Key 重复：${entry.key}`)
      keys.add(entry.key)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.date) || Number.isNaN(new Date(`${entry.date}T00:00:00`).getTime())) {
        throw new Error(`全局记忆条目「${entry.key}」的日期格式必须是 YYYY-MM-DD。`)
      }
      rejectIfSecret(entry.content, `全局记忆条目「${entry.key}」`)
    }
    rejectIfSecret(preamble, '全局记忆开头内容')
    const content = renderGlobalMemory(preamble, entries)
    return globalMemoryOps(path).rewrite(content)
  }

  public async setCredential(
    providerId: string,
    cred: { type: 'api_key'; key: string; env?: string }
  ): Promise<void> {
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    const provider = runtime.getProvider(providerId)
    if (!provider) throw new Error(`供应商不存在：${providerId}`)
    if (!provider.auth.apiKey?.login) throw new Error(`${provider.name || providerId} 不支持 API Key 登录`)
    const key = cred.key.trim()
    if (!key) throw new Error('API Key 不能为空')

    // Direct key entry replaces the legacy interactive key dialog; clear any
    // abandoned auth flow for this provider so it stops showing as 认证中.
    this.authController.cancelActive(providerId)

    redactCredential(key)
    await runtime.login(providerId, 'api_key', {
      prompt: async () => key,
      notify: () => undefined
    })
    await runtime.refresh({ allowNetwork: false, providers: [providerId] })
    this.connectivityService.clearResults(providerId)
    this.sendRuntimeChanged('login')
  }

  public async deleteCredential(providerId: string): Promise<void> {
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    await runtime.logout(providerId)
    await runtime.refresh({ allowNetwork: false, providers: [providerId] })
    this.connectivityService.clearResults(providerId)
    this.sendRuntimeChanged('logout')
  }

  public getActiveModel(): { providerId: string; modelId: string; baseUrl?: string } {
    const storedProvider = (this.store.get('agent_active_provider') as string) || ''
    const storedModel = (this.store.get('agent_active_model') as string) || ''
    const availableKeys = this.getAvailableModelKeys()
    let picked = this.pickAvailableModel(storedProvider, storedModel, availableKeys)
    if (!picked) {
      const fallback = this.firstEnabledModel()
      picked = fallback ? this.pickAvailableModel(fallback.providerId, fallback.modelId, availableKeys) : null
    }
    const prov = picked?.providerId ?? ''
    const mod = picked?.modelId ?? ''
    const modelObj = picked?.model as (AnyModel & { baseUrl?: string }) | undefined

    return {
      providerId: prov,
      modelId: mod,
      baseUrl:
        modelObj?.baseUrl ?? (prov === MAGPIE_PROVIDER.providerId ? this.magpieBaseUrl : undefined)
    }
  }


  public getAgentDir(): string {
    return this.agentDir
  }

  public getSkillDirCandidates(): Array<{ path: string; exists: boolean; isDefault: boolean }> {
    return this.skillDirCandidates.map((path, i) => ({
      path,
      exists: existsSync(path),
      isDefault: i === 0
    }))
  }

  public getExtraSkillDirs(): string[] {
    const list = this.store.get('agent_extra_skill_dirs')
    return Array.isArray(list) ? (list as string[]) : []
  }

  /**
   * 会话创建传给资源加载器的完整 skill 目录序列。
   * 用户自定义附加目录在前、随包目录在后——内核按序列"先扫描者获胜"去重，
   * 因此同名 skill 用户版本天然压过随包版本，这也是推荐的定制路径。
   * 所有 AgentResourceLoader 构造点（newSession/resumeSession/forkSessionAtLeaf/
   * listSkills）必须统一走这里，漏掉任何一处都会让对应会话丢失随包 skill。
   */
  private resolveSkillDirs(): string[] {
    const dirs = [...this.getExtraSkillDirs()]
    const bundled = getBundledSkillsRoot()
    if (bundled) dirs.push(bundled)
    return dirs
  }

  public setExtraSkillDirs(dirs: string[]): void {
    const clean = dirs.map((d) => d.trim()).filter(Boolean)
    this.store.set('agent_extra_skill_dirs', clean)
  }

  public getAllowlist(): ReturnType<PermissionEngine['getAllowlist']> {
    return this.permissionEngine.getAllowlist()
  }

  public addAllowlistEntry(tool: string, pattern: string): ReturnType<PermissionEngine['addAllowlistEntry']> {
    return this.permissionEngine.addAllowlistEntry(tool, pattern)
  }

  public removeAllowlistEntry(id: string): void {
    this.permissionEngine.removeAllowlistEntry(id)
  }

  public getMcpConfigService(): McpConfigService {
    return this.mcpConfigService
  }

  public getMcpBridgeError(): string | null {
    return this.mcpBridgeError
  }

  /** 归并“工具当前可用”而非“连接实时在线”的服务器统计。 */
  public getMcpServerUsage(): Record<string, { toolCount: number; sessionCount: number }> {
    const usageByServer = new Map<string, { tools: Set<string>; sessions: Set<string> }>()
    // 先用已配置服务器名匹配命名空间，避免把含单下划线的名字按 __ 切错；
    // 已删除配置的运行中会话退化为最后一个 __ 前的部分。
    let namespaces: string[] = []
    try {
      namespaces = this.mcpConfigService
        .listServers()
        .map((server) => server.name.replace(/-/g, '_').toLowerCase())
        .sort((a, b) => b.length - a.length)
    } catch {
      // 桥接未就绪时仅退化切分，可用性统计不因此整体失败。
    }
    const attributeServer = (name: string): string | null => {
      const rest = name.slice('mcp__'.length)
      for (const namespace of namespaces) {
        if (rest.startsWith(`${namespace}__`)) return namespace
      }
      const sep = rest.lastIndexOf('__')
      return sep > 0 ? rest.slice(0, sep) : null
    }
    for (const [sessionId, entry] of this.activeSessions.entries()) {
      try {
        for (const tool of entry.session.getAllTools()) {
          const name = tool.name.toLowerCase()
          if (!name.startsWith('mcp__')) continue
          // hidden 档位的工具同样注册在册但不可达（内核 registerTool 语义），
          // 统计口径是"工具可用"而非"工具存在"，必须按 exposure 过滤。
          if ((tool as { exposure?: string }).exposure === 'hidden') continue
          const server = attributeServer(name)
          if (!server) continue
          const stats = usageByServer.get(server) ?? { tools: new Set<string>(), sessions: new Set<string>() }
          usageByServer.set(server, stats)
          stats.tools.add(name)
          stats.sessions.add(sessionId)
        }
      } catch {
        // 会话销毁竞态：跳过
      }
    }
    const usage: Record<string, { toolCount: number; sessionCount: number }> = {}
    for (const [server, stats] of usageByServer) {
      usage[server] = { toolCount: stats.tools.size, sessionCount: stats.sessions.size }
    }
    return usage
  }

  public listMcpServers(): Array<Record<string, unknown>> {
    const usage = this.getMcpServerUsage()
    return this.mcpConfigService.listServers().map((view) => {
      const key = view.name.toLowerCase().replace(/[^a-z0-9_]/g, '_')
      const stats = usage[key]
      // 任一活跃会话工具可用即覆盖历史 notify 失败，避免修复后错误一直粘滞。
      return {
        ...view,
        ...(stats && stats.toolCount > 0 ? { lastError: undefined } : {}),
        toolCount: stats?.toolCount ?? 0,
        sessionCount: stats?.sessionCount ?? 0
      }
    })
  }
}
