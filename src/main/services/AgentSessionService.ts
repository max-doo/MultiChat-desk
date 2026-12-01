import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile, unlink } from 'fs/promises'
import { createReadStream, existsSync } from 'fs'
import { createInterface } from 'readline'
import { join, dirname, basename, resolve } from 'path'
import { homedir } from 'os'
import { shell, type WebContents } from 'electron'
import type Store from 'electron-store'
import type {
  createAgentSession as createAgentSessionFn,
  ModelRegistry as ModelRegistryType,
  ModelRuntime as ModelRuntimeType,
  SessionManager as SessionManagerType,
  SettingsManager as SettingsManagerType,
  AgentSession,
  AgentSessionEvent,
  ProviderModelConfig
} from '@earendil-works/pi-coding-agent'
import type { AnyModel, Model, Api, ThinkingLevel, OAuthCredentials } from '@earendil-works/pi-ai'
import { PermissionEngine, type PermissionMode, type ApprovalRequest } from './PermissionEngine'
import { parseMode } from './permissionPolicy'
import { AgentResourceLoader } from './AgentResourceLoader'
import { getBundledSkillsRoot } from './bundledSkills'
import { getBundledNodeHostExe, getCliBundlePath } from './agentRuntimeEnv'
import { excludedShellTools, shellEnvironmentPrompt, shellToolForPlatform, shellToolModifiers } from './shell'
import { createWebSearchTool } from './webSearchTool'
import { createWebFetchTool } from './webFetchTool'
import { createImageGenTool } from './imageGenTool'
import { createBrowserUseTools } from './browserUse'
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
import { ProviderQuotaService, type QuotaTargetProvider } from './ProviderQuotaService'
import { ProviderAuthController } from './ProviderAuthController'
import { safeError, redactCredential } from './redact'
import { createContextCompressionExtension, DEFAULT_COMPRESSION_CONFIG, type CompressionConfig } from '../extensions/contextCompression'
import { createSystemPromptTrimExtension } from '../extensions/systemPromptTrim'
import { createWorkbenchContextExtension } from '../extensions/workbenchContext'
import { createMemorySnapshotExtension, MEMORY_SNAPSHOT_FORCE_REINJECT } from '../extensions/memorySnapshot'
import { memorySystemPrompt } from './memoryPrompt'
import { createMemoryTool } from './memoryTool'
import { fileReadingGuidancePrompt } from './agentGuidancePrompt'
import type {
  AgentActiveModel,
  AgentAuthOperation,
  AgentAuthType,
  AgentContextUsage,
  AgentCustomGatewaySpec,
  AgentEditorContext,
  AgentForkOrigin,
  AgentGatewayTestResult,
  AgentProvider,
  AgentProviderModel,
  AgentProviderQuota,
  AgentRuntimeSnapshot,
  AgentSessionStats,
  AgentSessionStatus,
  AgentThinkingLevel
} from '../../shared/types/agentRuntime'
import type {
  AgentFileSnapshot,
  AgentTurnFileChanges
} from '../../shared/types/agentRuntime'
import type { AgentFavoriteModel } from '../../shared/types/agentRuntime'
import { createHash } from 'crypto'
import {
  FILE_MUTATION_TOOLS,
  SHELL_TOOLS,
  UNKNOWN_SHELL_BASELINE_SHA1,
  captureBaselineWithContent,
  computeLineDiffCounts,
  diffWorkspaceMetadata,
  notifyDiffReviewBaselineCapture,
  normalizeTrackedFilePath,
  resolveTrackedAbsolutePath,
  scanWorkspaceMetadata,
  type WorkspaceFileMeta
} from './agentFileChangeTracker'

const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

interface PiModule {
  createAgentSession: typeof createAgentSessionFn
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
  createdAt: number
  updatedAt: number
  title?: string
  isRunning?: boolean
  pendingApprovalCount?: number
  unsubscribe: () => void
  turnFileChanges?: AgentTurnFileChanges
  fileChangeKeyMap?: Map<string, string>
  baselineContents?: Map<string, Buffer | null | undefined>
  /** Canonical displayPath → capture timestamp (ms) of the corresponding baseline,
   * used to order it against the pre-shell workspace scan. */
  baselineCapturedAt?: Map<string, number>
  /** toolCallId → canonical displayPath, populated in beforeToolCall so
   * tool_execution_end (which lacks `args`) can resolve the touched path. */
  pendingToolFiles?: Map<string, string>
  /** toolCallId → diff-review 审阅基线暂存（beforeToolCall 捕获的同一时刻快照）。
   * 结构性竞态防线：审阅记录绝不能在 beforeToolCall 阶段持久化/广播——惰性消亡
   * 检测会把"尚未落盘的原文 == 基线"误判为无差异并在编辑落地前误杀记录。
   * 持久化推迟到 tool_execution_end（变更确认落盘后）执行。 */
  pendingReviewCapture?: Map<string, { displayPath: string; absPath: string; content: Buffer | null }>
  /** 本回合已有成功 toolCall 的文件集合（同步置位）。
   * tfc.target 是异步 capture 完成后才写入的；并行工具调用时仅靠 target 判定
   * "是否已有成功落盘"会把尚未 resolve 的成功者误判为无成功，回滚会误删其基线。 */
  successfulMutationPaths?: Set<string>
  pendingCaptures?: Promise<unknown>[]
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
  /** toolCallId -> 持有写锁的 cwd（跨会话写锁按 normalizePath(cwd) 粒度）。 */
  leaseByToolCall?: Map<string, string>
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
  isRunning?: boolean
  parentSessionId?: string
  parentSessionTitle?: string
  firstBranchMessage?: string
}

type LocalAgentEvent = {
  type: 'queue_cleared'
  texts: string[]
  /** 与 texts 按位对应的图片附件（内核队列不保留图片，由影子队列找回）。 */
  images?: Array<Array<{ data: string; mimeType: string }> | undefined>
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

const CUSTOM_GATEWAYS_STORE_KEY = 'agent_custom_gateways'

const DISABLED_PROVIDERS_STORE_KEY = 'agent_disabled_providers'

const FAVORITE_MODELS_STORE_KEY = 'agent_favorite_models'

const RECENT_MODELS_STORE_KEY = 'agent_recent_models'

const RECENT_MODELS_LIMIT = 8
const MAX_IDLE_ACTIVE_SESSIONS = 4
const MESSAGE_UPDATE_THROTTLE_MS = 36
const SESSION_HEADER_PEEK_BYTES = 8192
const FORK_ORIGIN_CUSTOM_TYPE = 'multichat:fork_origin'
const USER_RAW_INPUT_CUSTOM_TYPE = 'multichat:user_raw_input'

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

interface DiskSessionMeta {
  id: string
  filePath: string
  cwd: string
  name?: string
  firstMessage: string
  parentSessionPath?: string
  forkParentId?: string
  forkParentTitle?: string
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

export type CustomGatewaySpec = AgentCustomGatewaySpec

export class AgentSessionService {
  private sessionsDir: string
  private agentDir: string
  private skillDirCandidates: string[]
  private permissionEngine: PermissionEngine
  private authController: ProviderAuthController
  private catalogEnricher: ModelCatalogEnricher
  private quotaService: ProviderQuotaService
  private defaultBaseUrls = new Map<string, string>()
  private pi: PiModule | null = null
  private modelRuntime: ModelRuntimeType | null = null
  private modelRegistry: ModelRegistryType | null = null
  private activeSessions = new Map<string, ActiveSessionEntry>()
  private sessionMetaCache = new Map<string, SessionMetaCacheEntry>()
  private sessionFilePathCache = new Map<string, string>()
  private pendingMessageUpdates = new Map<
    string,
    { event: AgentSessionEvent | LocalAgentEvent; timer: ReturnType<typeof setTimeout> }
  >()
  /** UI 挂载中（pinned）的会话：不被 MAX_IDLE_ACTIVE_SESSIONS 空闲淘汰。 */
  private pinnedSessions = new Set<string>()

  // ------------------------------------------------------------------
  // 会话/面板级配置持久化（替代全局键互相覆盖）
  // 键结构：agent_session_prefs.<sessionId> 与 agent_pane_prefs.<ownerId>，
  // 旧全局键（agent_current_session 等）仅在"未声明 ownerId 的调用"下继续写入，
  // 读取统一按 会话级 → 面板级 → 旧全局 优先级回落，保证迁移期老会话可恢复。
  // ------------------------------------------------------------------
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

  /** ownerId 存在写面板级并写会话级；缺失时回落旧全局键（保持旧渲染层语义）。 */
  private writeConfigPref(
    key: 'permissionMode' | 'providerId' | 'modelId' | 'thinkingLevel',
    value: unknown,
    sessionId?: string,
    ownerId?: string
  ): void {
    if (sessionId) this.writeSessionPref(key, sessionId, value)
    if (ownerId) {
      this.store.set(`agent_pane_prefs.${ownerId}.${key}`, value)
      return
    }
    const legacyKey =
      key === 'permissionMode'
        ? 'agent_permission_mode'
        : key === 'providerId'
          ? 'agent_active_provider'
          : key === 'modelId'
            ? 'agent_active_model'
            : 'agent_thinking_level'
    this.store.set(legacyKey, value)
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

  // ------------------------------------------------------------------
  // 同工作区写锁（Workspace Write Lease）
  // 同一 normalizePath(cwd) 同一时刻至多一个会话执行写入/Shell 修改型工具。
  // 实现按 (cwdKey -> holders/queue) 管理：同会话可重入（计数），跨会话排队。
  // ------------------------------------------------------------------
  private writeLeases = new Map<string, {
    cwd: string
    holders: Map<string, number>
    queue: Array<{ sessionId: string; grant: () => void; reject: (err: Error) => void }>
  }>()

  private leaseKeyOf(cwd: string): string {
    const resolved = resolve(cwd)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }

  private emitWorkspaceLease(sessionId: string, cwd: string, status: 'waiting' | 'acquired', toolName?: string, holderSessionId?: string): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:workspace-lease', { sessionId, cwd, status, toolName, holderSessionId })
    }
  }

  private acquireWriteLease(sessionId: string, cwd: string, toolName: string): Promise<void> {
    const key = this.leaseKeyOf(cwd)
    let entry = this.writeLeases.get(key)
    if (!entry) {
      entry = { cwd, holders: new Map(), queue: [] }
      this.writeLeases.set(key, entry)
    }
    const holderCount = entry.holders.get(sessionId) ?? 0
    if (holderCount > 0 || entry.holders.size === 0) {
      entry.holders.set(sessionId, holderCount + 1)
      return Promise.resolve()
    }
    const holderSessionId = entry.holders.keys().next().value as string | undefined
    this.emitWorkspaceLease(sessionId, cwd, 'waiting', toolName, holderSessionId)
    return new Promise<void>((grant, reject) => {
      entry!.queue.push({ sessionId, grant, reject })
    })
  }

  private releaseWriteLease(sessionId: string, cwd: string): void {
    const key = this.leaseKeyOf(cwd)
    const entry = this.writeLeases.get(key)
    if (!entry) return
    const count = entry.holders.get(sessionId) ?? 0
    if (count === 0) return
    if (count > 1) {
      entry.holders.set(sessionId, count - 1)
      return
    }
    entry.holders.delete(sessionId)
    // 出队一个等待者；grant 本身同步递增计数，避免穿插窗口。
    while (entry.queue.length > 0 && entry.holders.size === 0) {
      const next = entry.queue.shift()
      if (!next) break
      entry.holders.set(next.sessionId, 1)
      this.emitWorkspaceLease(next.sessionId, entry.cwd, 'acquired')
      next.grant()
    }
    if (entry.holders.size === 0 && entry.queue.length === 0) {
      this.writeLeases.delete(key)
    }
  }

  /** 会话终结（abort/agent_end/淘汰/删除）时兜底释放其全部写锁，并拒绝其在队列中的等待。 */
  private releaseAllWriteLeasesForSession(sessionId: string): void {
    for (const [key, entry] of [...this.writeLeases.entries()]) {
      // 拒绝队列中属于该会话的等待者：beforeToolCall 的 await 不悬挂，
      // reject 后 hook 走 catch 放行，此时 pi 已在 abort 流程中，工具不会真正执行。
      if (entry.queue.length > 0) {
        const remaining: typeof entry.queue = []
        for (const waiter of entry.queue) {
          if (waiter.sessionId === sessionId) {
            waiter.reject(new Error('write lease wait cancelled'))
          } else {
            remaining.push(waiter)
          }
        }
        entry.queue = remaining
      }
      const count = entry.holders.get(sessionId) ?? 0
      if (count === 0) {
        if (entry.holders.size === 0 && entry.queue.length === 0) {
          this.writeLeases.delete(key)
        }
        continue
      }
      entry.holders.delete(sessionId)
      while (entry.queue.length > 0 && entry.holders.size === 0) {
        const next = entry.queue.shift()
        if (!next) break
        entry.holders.set(next.sessionId, 1)
        this.emitWorkspaceLease(next.sessionId, entry.cwd, 'acquired')
        next.grant()
      }
      if (entry.holders.size === 0 && entry.queue.length === 0) {
        this.writeLeases.delete(key)
      }
    }
  }

  // ------------------------------------------------------------------
  // 跨会话文件写入时间线（回滚阻断用）
  // 每次写入（工具/Shell diff/revert/reapply）按 absKey 记录环形最近写入者；
  // 内存级、有界（2000 键 × 32 条），重启丢失后仍由内容校验兜底。
  // ------------------------------------------------------------------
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
    // Agent config lives in the app's own data directory (multideck/agent/),
    // not pi's default ~/.pi/agent — keeps credentials, models, settings and
    // global skills self-contained and portable-mode aware. `agentDir/skills`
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
      ]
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
  }

  private async getPi(): Promise<PiModule> {
    if (!this.pi) {
      const mod = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
        '@earendil-works/pi-coding-agent'
      )
      this.pi = {
        createAgentSession: mod.createAgentSession,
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

  private buildCompressionExtensions(sessionId: string, cwd: string) {
    const cfg = this.getCompressionConfig()
    return [
      createContextCompressionExtension(cfg, this.compressionDir()),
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

    this.seedDefaultDisabledProviders()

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
    await this.registerCustomGateway(nextSpec, { syncRemoteCatalog: true })
    this.sendRuntimeChanged('refresh')
  }

  public async removeCustomGateway(providerId: string): Promise<void> {
    const list = this.listCustomGateways().filter((item) => item.providerId !== providerId)
    this.store.set(CUSTOM_GATEWAYS_STORE_KEY, list)
    this.quotaService.invalidate(providerId)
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
    this.modelRegistry.registerProvider(spec.providerId, {
      name: spec.name || spec.providerId,
      baseUrl: gateway.registrationBaseUrl,
      apiKey: spec.apiKey ?? 'custom-gateway',
      api: gateway.api,
      models: enrichedStored
    })
    await this.modelRuntime.refresh({ allowNetwork: false, providers: [spec.providerId] })
    void gateway
      .fetchModels()
      .then((models) => this.applyGatewayCatalog(gateway, models, options?.syncRemoteCatalog))
      .catch(() => undefined)
  }

  private async ensureMagpieProvider(): Promise<void> {
    if (!this.modelRegistry || !this.modelRuntime) return
    const provider = MAGPIE_PROVIDER
    const registered = this.modelRuntime.getRegisteredProviderConfig(provider.providerId)
    if (!registered) {
      // 目录不写死：冷启动仅回退到上次成功拉取的持久化缓存；缓存为空则
      // 先注册空目录，等后台实时拉取填充——网关离线时不显示任何死模型。
      const stored = await provider.loadStoredModels(this.agentDir)
      const { models: enrichedInitial } = await this.catalogEnricher.enrichModels(stored)
      this.modelRegistry.registerProvider(provider.providerId, {
        name: provider.name,
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        models: enrichedInitial
      })
    }
    // registerProvider kicks off an async availability refresh; wait for it so
    // the first snapshot already reports the local models as usable.
    await this.modelRuntime.refresh({ allowNetwork: false, providers: [provider.providerId] })
    // Pull the live catalog in the background; failures keep the persisted
    // cache above, so the gateway being down never blocks startup.
    void provider
      .fetchModels()
      .then((models) => this.applyGatewayCatalog(provider, models))
      .catch(() => undefined)
  }

  private async applyGatewayCatalog(
    provider: CustomGatewayProvider,
    models: ProviderModelConfig[],
    syncRemote = false
  ): Promise<void> {
    if (!this.modelRegistry || !this.modelRuntime || models.length === 0) return
    const { models: enriched } = await this.catalogEnricher.enrichModels(models, {
      syncRemote
    })
    // 本次 fetch 拿到的目录是权威的：刷新前先修剪收藏/最近中已消失的模型，
    // 防止目录被覆盖后死键永久残留。
    this.pruneCatalogedKeys(provider.providerId, new Set(enriched.map((m) => m.id)))
    this.modelRegistry.registerProvider(provider.providerId, {
      name: provider.name,
      baseUrl: provider.registrationBaseUrl,
      apiKey: provider.apiKey,
      api: provider.api,
      models: enriched
    })
    await this.modelRuntime.refresh({ allowNetwork: false, providers: [provider.providerId] })
    await provider.persistModels(this.agentDir, enriched).catch(() => undefined)
    this.sendRuntimeChanged('refresh')
  }

  private sendApprovalRequest(request: ApprovalRequest): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:approval-request', request)
    }
  }

  private emitEventImmediate(sessionId: string, event: AgentSessionEvent | LocalAgentEvent): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:event', { sessionId, event })
      if (typeof event.type === 'string' && STATUS_EVENTS.has(event.type)) {
        const status = this.getSessionStatus(sessionId)
        if (status) {
          wc.send('agent:session-status', { sessionId, status })
        }
      }
    }
  }

  private flushPendingMessageUpdate(sessionId: string): void {
    const pending = this.pendingMessageUpdates.get(sessionId)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pendingMessageUpdates.delete(sessionId)
    this.emitEventImmediate(sessionId, pending.event)
  }

  private clearPendingMessageUpdate(sessionId: string): void {
    const pending = this.pendingMessageUpdates.get(sessionId)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pendingMessageUpdates.delete(sessionId)
  }

  private forwardEvent(sessionId: string, event: AgentSessionEvent | LocalAgentEvent): void {
    this.writeEventTimeline(sessionId, event)
    if (event.type === 'queue_update') {
      const active = this.activeSessions.get(sessionId)
      const qEvent = event as AgentSessionEvent & { steering?: string[]; followUp?: string[] }
      // 影子队列对齐：内核数组缩短 = 头部被投递（drain 总是取队首）。
      // 长度不一致时以内核为准收敛，宁可丢影子也不让图片错配到别的消息上。
      if (active) {
        const steerLen = qEvent.steering?.length ?? 0
        const followLen = qEvent.followUp?.length ?? 0
        if (active.queuedShadowSteer && active.queuedShadowSteer.length > steerLen) {
          active.queuedShadowSteer = active.queuedShadowSteer.slice(active.queuedShadowSteer.length - steerLen)
        }
        if (active.queuedShadowFollowUp && active.queuedShadowFollowUp.length > followLen) {
          active.queuedShadowFollowUp = active.queuedShadowFollowUp.slice(active.queuedShadowFollowUp.length - followLen)
        }
      }
      const sanitized = {
        ...qEvent,
        steering: (qEvent.steering ?? []).map((t) => this.resolveQueuedText(active, t, false)),
        followUp: (qEvent.followUp ?? []).map((t) => this.resolveQueuedText(active, t, false))
      }
      this.flushPendingMessageUpdate(sessionId)
      this.emitEventImmediate(sessionId, sanitized as AgentSessionEvent)
      return
    }
    if (event.type === 'message_update') {
      const existing = this.pendingMessageUpdates.get(sessionId)
      if (existing) {
        existing.event = event
        return
      }
      const buffered = {
        event,
        timer: setTimeout(() => {
          const current = this.pendingMessageUpdates.get(sessionId)
          if (current !== buffered) return
          this.pendingMessageUpdates.delete(sessionId)
          this.emitEventImmediate(sessionId, buffered.event)
        }, MESSAGE_UPDATE_THROTTLE_MS)
      }
      this.pendingMessageUpdates.set(sessionId, buffered)
      return
    }

    this.flushPendingMessageUpdate(sessionId)
    this.emitEventImmediate(sessionId, event)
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
  private async refreshWorkBuddyCatalog(providerId: string, strict = false): Promise<void> {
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
      this.pruneCatalogedKeys(providerId, new Set(models.map((model) => model.id)))
      await this.registerWorkBuddyProvider(site, models)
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
    active.pendingToolFiles = new Map()
    active.pendingReviewCapture = new Map()
    active.successfulMutationPaths = new Set()
    active.pendingCaptures = []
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
    const pending = active.pendingCaptures ?? []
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
    active.pendingToolFiles = undefined
    active.pendingReviewCapture = undefined
    active.successfulMutationPaths = undefined
    active.pendingCaptures = undefined
    active.preShellWorkspaceSnapshot = undefined
    active.preShellScanStartedAt = undefined
    active.shellWriteExecuted = false

    const hasTrackedWork =
      Boolean(tfc && (tfc.files.length > 0 || pending.length > 0)) ||
      (shellWriteExecuted && preShell instanceof Map)
    if (!hasTrackedWork) return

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
        if (pending.length > 0) {
          await Promise.race([
            Promise.all(pending),
            new Promise<unknown[]>((r) => setTimeout(() => r([]), 1500))
          ])
        }
        await this.finalizeAndPersistFileChanges(
          sessionId,
          cwd,
          finalTfc,
          keyMap,
          baselineContents,
          baselineCapturedAt,
          shellWriteExecuted ? preShell ?? null : null,
          preShellScanStartedAt,
          turnIdx > 0 ? turnIdx : undefined
        )
      })
      .then(() => undefined)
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
    turnIndex?: number
  ): Promise<void> {
    const resolvedCwd = resolve(cwd)

    if (preShell) {
      const postShell = await scanWorkspaceMetadata(resolvedCwd, { captureContent: false })
      if (postShell) {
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
          const existingDisplay = keyMap.get(norm.key)
          if (existingDisplay) {
            // Already tracked by an explicit file tool in this turn — refresh target snapshot
            // in case a subsequent shell command modified or deleted the same file.
            tfc.target[existingDisplay] = await this.captureFileSnapshot(norm.absPath)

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
            tfc.target[norm.displayPath] = await this.captureFileSnapshot(norm.absPath)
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
            const snap = await this.captureFileSnapshot(norm.absPath)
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

    await this.persistFileChanges(sessionId, resolvedCwd, finalRecord, baselineContents, targetContents)
  }

  private async persistFileChanges(
    sessionId: string,
    cwd: string,
    tfc: AgentTurnFileChanges,
    baselineContents: Map<string, Buffer | null | undefined>,
    targetContents: Map<string, Buffer | null>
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
    const meta = {
      cwd: resolvedCwd,
      turnIndex: tfc.turnIndex,
      files: tfc.files,
      baseline: tfc.baseline,
      target: tfc.target,
      fileStatus: Object.fromEntries(tfc.files.map((f) => [f.path, 'applied'])),
      status: tfc.status,
      blobs,
      updatedAt: Date.now()
    }
    // Same atomic-write requirement as persistFileChangeMeta: readers are
    // lock-free and must never observe a truncated index.json.
    await this.atomicWriteFile(metaPath, Buffer.from(JSON.stringify(meta, null, 2), 'utf8'))
  }

  private async loadFileChanges(
    sessionId: string
  ): Promise<
    | (AgentTurnFileChanges & { cwd?: string; blobs?: Record<string, string>; updatedAt?: number })
    | null
  > {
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
   * Per-session promise chain serializing every read-modify-write of the
   * file-changes record (revert/reapply/rewind). The renderer can mount two
   * sidebar instances sharing one record, and row-level busy flags cannot
   * coordinate across instances — without this lock two concurrent reverts
   * each load the pre-write meta, apply disjoint fileStatus updates, and the
   * later write silently clobbers the earlier one (verified by adversarial
   * test A1). Chained promises make the last writer see the first writer's
   * meta, so updates compose instead of being lost.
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
   * Revert the turn's file changes — either all of them, or only the files
   * given in `paths` (per-file undo). Files already undone are treated as
   * satisfied no-ops (their post-undo content is the user's own edit and is
   * never clobbered), which keeps partial-failure retries idempotent.
   *
   * Must only be invoked through the public `revertFileChanges` wrapper (or
   * inside another `withFileOpsLock` scope): the meta read-modify-write is
   * not safe against concurrent invocation.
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

  private getActiveModelObject(providerId?: string, modelId?: string, sessionId?: string, ownerId?: string): Model<Api> | undefined {
    if (!this.modelRegistry) return undefined
    const scopedProv = this.readScoped<string>('providerId', sessionId, ownerId)
    const scopedMod = this.readScoped<string>('modelId', sessionId, ownerId)
    let prov = providerId || scopedProv || (this.store.get('agent_active_provider') as string)
    let mod = modelId || scopedMod || (this.store.get('agent_active_model') as string)
    if (!prov || !mod || this.isProviderDisabled(prov)) {
      // 无内置默认供应商：未存储或已停用时回退到第一个启用且可用的模型，
      // 一个都没有则返回 undefined，由调用方报错（UI 有空态引导）。
      const fallback = this.firstEnabledModel()
      if (!fallback) return undefined
      prov = fallback.providerId
      mod = fallback.modelId
      if (!sessionId && !ownerId) {
        // 仅旧全局语义路径回写全局键；会话/面板场景不污染其他面板
        this.store.set('agent_active_provider', prov)
        this.store.set('agent_active_model', mod)
      }
    }
    return this.modelRegistry.find(prov, mod)
  }

  private wireSession(
    sessionId: string,
    session: AgentSession,
    cwd: string,
    permissionMode: PermissionMode = 'auto'
  ): ActiveSessionEntry {
    session.agent.beforeToolCall = async (context) => {
      const active = this.activeSessions.get(sessionId)
      const currentMode = active?.permissionMode ?? 'auto'

      const toolName = (context.toolCall.name || '').toLowerCase()
      const args = (context.args as Record<string, unknown>) ?? {}


      const activeBefore = this.activeSessions.get(sessionId)
      if (activeBefore) {
        activeBefore.pendingApprovalCount = (activeBefore.pendingApprovalCount ?? 0) + 1
      }
      let check: Awaited<ReturnType<PermissionEngine['checkOrRequestApproval']>>
      try {
        check = await this.permissionEngine.checkOrRequestApproval({
          sessionId,
          mode: currentMode,
          toolCallId: context.toolCall.id,
          toolName: context.toolCall.name,
          args: (context.args as Record<string, unknown>) ?? {},
          cwd
        })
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

      // 同工作区写锁：修改型工具/非只读 Shell 在基线捕获前取锁，
      // 同 cwd 其他会话的修改操作自动排队（前端经 agent:workspace-lease 获提示）。
      // 锁在 tool_execution_end 释放；abort/agent_end/淘汰有兜底释放。
      // write_memory 显式入列：它改写 AGENTS.md 索引区，与普通 write/edit 对同一文件
      // 的编辑存在跨会话写竞态——进程内 fileLock 只串行 write_memory 自身，
      // 必须经工作区写锁与 pi 的 edit 工具互斥。不入 FILE_MUTATION_TOOLS：
      // 该集合还驱动基线捕获（依赖 args.path，write_memory 没有）。
      const needsWriteLease =
        FILE_MUTATION_TOOLS.has(toolName) ||
        toolName === 'write_memory' ||
        (SHELL_TOOLS.has(toolName) && !check.readOnlyCommand)
      if (needsWriteLease) {
        try {
          await this.acquireWriteLease(sessionId, cwd, context.toolCall.name)
          if (context.toolCall.id) {
            const holder = this.activeSessions.get(sessionId)
            if (holder) {
              holder.leaseByToolCall ??= new Map()
              holder.leaseByToolCall.set(context.toolCall.id, cwd)
            }
          }
        } catch {
          // 锁等待被拒绝（会话已销毁等）：放行并按无锁执行，宁可退化为旧行为
        }
      }

      // Capture baseline snapshots *after* the permission check passes and
      // *before* the tool mutates the file. The hook is awaited by pi-agent,
      // so the write cannot start until the baseline bytes/metadata are captured.
      if (active) {
        if (FILE_MUTATION_TOOLS.has(toolName)) {
          const rawFilePath =
            (args.path as string | undefined) ??
            (args.filePath as string | undefined) ??
            (args.file_path as string | undefined)
          if (rawFilePath) {
            const tfc = this.ensureTurnFileChangeState(active)
            active.fileChangeKeyMap ??= new Map()
            active.baselineContents ??= new Map()
            const norm = normalizeTrackedFilePath(active.cwd, rawFilePath)
            let displayPath = active.fileChangeKeyMap.get(norm.key)
            if (!displayPath) {
              displayPath = norm.displayPath
              active.fileChangeKeyMap.set(norm.key, displayPath)
              const captured = await captureBaselineWithContent(norm.absPath)
              tfc.baseline[displayPath] = captured.snapshot
              active.baselineContents.set(displayPath, captured.content)
              active.baselineCapturedAt ??= new Map()
              active.baselineCapturedAt.set(displayPath, Date.now())
              // Diff Review 审阅基线：同一时刻快照只暂存内存，绝不在此持久化/广播——
              // 此刻编辑尚未落盘，惰性消亡检测会把"原文 == 基线"误判为无差异并误杀记录。
              // 持久化推迟到 tool_execution_end（变更确认落盘后）；undefined（快照缺失/超限）
              // 不暂存（fail-closed，notify 侧同样跳过）。与 per-turn 基线存储分离，幂等首写者胜出。
              if (captured.content !== undefined && context.toolCall.id) {
                active.pendingReviewCapture ??= new Map()
                active.pendingReviewCapture.set(context.toolCall.id, {
                  displayPath: norm.displayPath,
                  absPath: norm.absPath,
                  content: captured.content
                })
              }
              tfc.files.push({
                path: displayPath,
                name: norm.name,
                isNew: captured.snapshot.sha1 === null,
                ...(captured.tooLarge ? { noBaselineBlob: true } : {}),
                added: 0,
                deleted: 0
              })
            }
            if (context.toolCall.id) {
              active.pendingToolFiles ??= new Map()
              active.pendingToolFiles.set(context.toolCall.id, displayPath)
            }
          }
        } else if (SHELL_TOOLS.has(toolName) && !check.readOnlyCommand) {
          this.ensureTurnFileChangeState(active)
          // Take at most one lightweight workspace metadata snapshot per user turn,
          // right before the first non-read-only shell command executes.
          if (active.preShellWorkspaceSnapshot === undefined) {
            active.preShellScanStartedAt = Date.now()
            active.preShellWorkspaceSnapshot = await scanWorkspaceMetadata(active.cwd)
          }
          active.shellWriteExecuted = true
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
        } else if (event.type === 'agent_end' || event.type === 'agent_settled') {
          active.isRunning = false
          // 运行结束兜底释放本会话全部写锁（abort/异常路径 tool_execution_end 可能缺席）。
          if (active.leaseByToolCall && active.leaseByToolCall.size > 0) {
            active.leaseByToolCall.clear()
            this.releaseAllWriteLeasesForSession(sessionId)
          }
          if (event.type === 'agent_end' && active.providerId) {
            this.quotaService.invalidate(active.providerId)
            void this.refreshProviderQuota(active.providerId, false).catch(() => undefined)
          }
          this.scheduleFinalizeTurnFileChanges(sessionId, active)
          if (event.type === 'agent_settled') {
            // agent_settled 是自动压缩/重试/续跑全部结束后的唯一干净边界，
            // 在这里执行排队的手动压缩不会打断任何执行中的回合。
            this.flushPendingManualCompact(sessionId, active)
          }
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
          // 写锁按 toolCallId 精确释放（无论文件追踪状态如何）。
          if (event.toolCallId && active.leaseByToolCall?.has(event.toolCallId)) {
            const leaseCwd = active.leaseByToolCall.get(event.toolCallId)
            active.leaseByToolCall.delete(event.toolCallId)
            if (leaseCwd) this.releaseWriteLease(sessionId, leaseCwd)
          }
          const toolName = (event.toolName || '').toLowerCase()
          if (FILE_MUTATION_TOOLS.has(toolName) && active.turnFileChanges) {
            const displayPath = event.toolCallId
              ? active.pendingToolFiles?.get(event.toolCallId)
              : undefined
            if (event.toolCallId) active.pendingToolFiles?.delete(event.toolCallId)
            // Diff Review 审阅基线落盘后出生：tool_execution_end 意味着编辑已写入磁盘，
            // 此刻持久化记录后任何 list 惰性比对面对的都是 mutation 后状态，竞态结构性消除。
            // isError（写入失败/无变更）不创建记录；暂存无论成败都清理防泄漏。
            // 已知边界：abort 恰好发生在写盘之后且 tool_execution_end 缺席时，该次变更不进审阅
            // （false negative，比编辑落地前误杀记录的 false positive 消亡安全）。
            if (event.toolCallId && active.pendingReviewCapture?.has(event.toolCallId)) {
              const stash = active.pendingReviewCapture.get(event.toolCallId)
              active.pendingReviewCapture.delete(event.toolCallId)
              if (!event.isError && stash) {
                notifyDiffReviewBaselineCapture(
                  active.cwd,
                  { displayPath: stash.displayPath, absPath: stash.absPath },
                  stash.content,
                  sessionId
                )
              }
            }
            if (!event.isError && displayPath && active.turnFileChanges.baseline[displayPath]) {
              // 成功落盘同步置位（先于异步 capture）：isError 回滚据此判定"已有成功者"。
              active.successfulMutationPaths ??= new Set()
              active.successfulMutationPaths.add(displayPath)
              // Capture the tfc reference *now* — the async .then must not re-read
              // active.turnFileChanges, which may be detached on agent_end/abort.
              const tfc = active.turnFileChanges
              const abs = resolveTrackedAbsolutePath(active.cwd, displayPath)
              const capture = this.captureFileSnapshot(abs)
                .then((snap) => {
                  tfc.target[displayPath] = snap
                })
                .catch(() => undefined)
              active.pendingCaptures = active.pendingCaptures ?? []
              active.pendingCaptures.push(capture)
            }
            // isError 回滚本回合该文件的追踪状态：pi-agent edit/write 工具在写入前完成全部
            // 校验与内存计算（overlap 校验 throw 早于唯一一次 writeFile），isError 即未落盘。
            // 若该文件本回合尚无成功落盘（successfulMutationPaths 同步标记未命中），完整回滚捕获路径——
            // 否则首次调用失败后 keyMap 命中会跳过再捕获，后续成功调用没有暂存可消费，
            // 整个文件的审阅记录永久失明（多 edit overlap 是模型高频错误模式，实证复现）。
            // 成功调用后的失败（标记已置位）不回滚：审阅基线已由成功者正确出生，
            // 即使失败者存在假设性部分写入，finalize 的 target 快照与逐字节比对也会如实吸收。
            if (event.isError && displayPath && active.turnFileChanges) {
              const tfc = active.turnFileChanges
              if (!active.successfulMutationPaths?.has(displayPath)) {
                const norm = normalizeTrackedFilePath(active.cwd, displayPath)
                active.fileChangeKeyMap?.delete(norm.key)
                tfc.files = tfc.files.filter((entry) => entry.path !== displayPath)
                delete tfc.baseline[displayPath]
                active.baselineContents?.delete(displayPath)
                active.baselineCapturedAt?.delete(displayPath)
              }
            }
          }
        }
      }
      this.forwardEvent(sessionId, event)
    })

    const entry: ActiveSessionEntry = {
      session,
      cwd,
      permissionMode,
      modelId: session.model?.id ?? '',
      providerId: (session.model as { provider?: string } | undefined)?.provider ?? '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      unsubscribe,
      rawUserInputByEntryId: this.loadRawUserInputsFromSession(session.sessionManager)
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
   *  有暂存待补发的用户消息，或正处于 prompt 入站管线中。 */
  private isSessionBusyEntry(entry: ActiveSessionEntry): boolean {
    return (
      !!entry.isRunning ||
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
      const busy = this.isSessionBusyEntry(entry)
      // pinned（UI 挂载中）会话不占空闲额度也不被淘汰
      if (!busy && !this.pinnedSessions.has(id)) idleCount++
    }
    if (idleCount <= MAX_IDLE_ACTIVE_SESSIONS) return

    for (const [id, entry] of this.activeSessions.entries()) {
      if (idleCount <= MAX_IDLE_ACTIVE_SESSIONS) break
      if (id === protectSessionId) continue
      if (this.pinnedSessions.has(id)) continue
      const busy = this.isSessionBusyEntry(entry)
      if (busy) continue
      this.clearPendingMessageUpdate(id)
      this.releaseAllWriteLeasesForSession(id)
      try {
        entry.unsubscribe()
      } catch {
        // intentionally ignored
      }
      try {
        entry.session.dispose()
      } catch {
        // intentionally ignored
      }
      this.activeSessions.delete(id)
      idleCount--
    }
  }

  public async newSession(cwd?: string, options?: { ownerId?: string; pinned?: boolean }): Promise<{ sessionId: string }> {
    if (!this.modelRegistry || !this.modelRuntime) {
      await this.init()
    }
    await mkdir(this.sessionsDir, { recursive: true })

    const { SessionManager, createAgentSession } = await this.getPi()

    const resolvedCwd = cwd && cwd.trim() ? cwd.trim() : process.cwd()
    const sessionManager = SessionManager.create(resolvedCwd, this.sessionsDir)
    const sessionId = sessionManager.getSessionId()

    await this.resolveShellConfigForPrompt()
    const shellTool = shellToolForPlatform()
    const envPrompt = shellEnvironmentPrompt(resolvedCwd, [shellTool], () => this.resolveShellExecutable() ?? '')

    const resourceLoader = new AgentResourceLoader({
      cwd: resolvedCwd,
      agentDir: this.agentDir,
      appendSystemPrompt: [envPrompt, fileReadingGuidancePrompt(), memorySystemPrompt()],
      extraSkillDirs: this.resolveSkillDirs(),
      disabledSkillNames: this.getDisabledSkills(),
      stripMemoryIndex: true,
      extensionFactories: this.buildCompressionExtensions(sessionId, resolvedCwd)
    })
    await resourceLoader.reload()

    const modelObj = this.getActiveModelObject(undefined, undefined, sessionId, options?.ownerId)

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
      customTools: [await createWebSearchTool(), await createWebFetchTool(join(this.agentDir, 'web-fetch')), await createImageGenTool(resolvedCwd), await createMemoryTool(resolvedCwd, this.agentDir), await this.shellCustomTool(cwd && cwd.trim() ? cwd : process.cwd())]
        .concat(await createBrowserUseTools(join(this.agentDir, 'browser-shots')))
    })

    this.wireSession(sessionId, session, resolvedCwd, this.resolvePermissionMode(sessionId, options?.ownerId))
    this.bindSessionOwner(sessionId, options?.ownerId)
    // 会话创建即固化会话级配置快照：后续面板切换不影响其他会话的恢复
    this.writeSessionPref('permissionMode', this.resolvePermissionMode(sessionId, options?.ownerId), sessionId)
    this.writeSessionPref('thinkingLevel', this.resolveThinkingLevel(sessionId, options?.ownerId), sessionId)
    if (modelObj) {
      this.writeSessionPref('providerId', (modelObj as { provider?: string }).provider ?? '', sessionId)
      this.writeSessionPref('modelId', modelObj.id, sessionId)
    }
    this.writeCurrentSession(sessionId, options?.ownerId)
    if (options?.pinned) this.pinnedSessions.add(sessionId)

    return { sessionId }
  }

  public async resumeSession(sessionId: string, options?: { ownerId?: string; pinned?: boolean }): Promise<Record<string, unknown>> {
    if (!this.modelRegistry || !this.modelRuntime) {
      await this.init()
    }

    if (options?.pinned) this.pinnedSessions.add(sessionId)

    const existing = this.touchActiveSession(sessionId)
    if (existing) {
      const forkOrigin = await this.resolveForkOrigin(existing.session.sessionManager)
      this.writeCurrentSession(sessionId, options?.ownerId)
      return {
        sessionId,
        messages: this.sanitizeMessagesForDisplay(existing),
        permissionMode: existing.permissionMode,
        model: existing.modelId,
        provider: existing.providerId,
        cwd: existing.cwd,
        thinkingLevel: this.resolveThinkingLevel(sessionId, options?.ownerId),
        pinned: this.pinnedSessions.has(sessionId),
        // 会话是否仍在主进程内存中运行（如恢复发生在长任务 mid-flight）。
        // 渲染层恢复消息时需要它来决定 assistant 条目该标 running 还是 complete，
        // 否则运行中的 image_gen/web_search 工具会被恢复成"已完成但无结果"的假成功。
        isRunning: existing.isRunning === true,
        forkOrigin
      }
    }

    const { SessionManager, createAgentSession } = await this.getPi()

    const sessionFile = await this.findSessionFile(sessionId)

    if (!sessionFile) {
      throw new Error(`Session ${sessionId} not found on disk`)
    }

    const sessionManager = SessionManager.open(sessionFile, this.sessionsDir)
    const cwd = sessionManager.getCwd() || process.cwd()

    await this.resolveShellConfigForPrompt()
    const shellTool = shellToolForPlatform()
    const envPrompt = shellEnvironmentPrompt(cwd, [shellTool], () => this.resolveShellExecutable() ?? '')

    const resourceLoader = new AgentResourceLoader({
      cwd,
      agentDir: this.agentDir,
      appendSystemPrompt: [envPrompt, fileReadingGuidancePrompt(), memorySystemPrompt()],
      extraSkillDirs: this.resolveSkillDirs(),
      disabledSkillNames: this.getDisabledSkills(),
      stripMemoryIndex: true,
      extensionFactories: this.buildCompressionExtensions(sessionId, cwd)
    })
    await resourceLoader.reload()

    // 恢复会话的模型/思考强度以会话级持久化为准（多面板互不覆盖），
    // 其次面板级，最后才是旧全局键——修复"恢复旧会话被当前全局模型覆盖"的串扰。
    const modelObj = this.getActiveModelObject(undefined, undefined, sessionId, options?.ownerId)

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
      customTools: [await createWebSearchTool(), await createWebFetchTool(join(this.agentDir, 'web-fetch')), await createImageGenTool(cwd), await createMemoryTool(cwd, this.agentDir), await this.shellCustomTool(cwd && cwd.trim() ? cwd : process.cwd())]
        .concat(await createBrowserUseTools(join(this.agentDir, 'browser-shots')))
    })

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

    // 相位分派：LLM 流式生成期间， steer 语义应是"打断当前生成、立即介入"——
    // 内核边界注入要等到当前回合自然结束，长回答场景下实质等同排队，
    // 违背用户 steer 意图。工具执行期则相反：工具调用必须原子完成
    // （截断会产生孤儿 toolCall，下一轮 API 直接拒绝），业界（Claude Code/
    // Codex CLI/pi 自身）一致选择边界注入，且工具批通常秒级完成，等待代价低。
    if (active.session.isStreaming && active.agentPhase === 'llm' && streamingBehavior !== 'followUp') {
      const interrupted = await this.tryInterruptSteer(sessionId, active, promptText, attachments, images, editorContext)
      if (interrupted) return
    }

    const activePath = typeof editorContext?.activeFilePath === 'string' ? editorContext.activeFilePath.trim() : ''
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
    // 内核 prompt() 的 promise 在 idle 路径下直到整个 run 结束（agent_settled 发射完毕）
    // 才 settle；ingress 因此覆盖 preflight 与整个 run，时序上 release 先于 flush 的
    // setImmediate 执行，恰好正确。
    const submission = active.session.prompt(finalPrompt, { streamingBehavior: behavior, images: imageParts })
    // 内核队列只存文本，图片附件靠影子队列找回（abort 恢复/单条撤回）。
    // 影子与内核按位镜像，queue_update 的数组长度差分驱动对齐。
    if (behavior === 'steer' || behavior === 'followUp') {
      const shadow: QueuedShadowMessage = { text: finalPrompt, images }
      if (behavior === 'steer') {
        active.queuedShadowSteer ??= []
        active.queuedShadowSteer.push(shadow)
      } else {
        active.queuedShadowFollowUp ??= []
        active.queuedShadowFollowUp.push(shadow)
      }
    }
    submission.then(
      () => this.releasePromptIngress(sessionId, active),
      () => this.releasePromptIngress(sessionId, active)
    )
    submission.catch((err: Error) => {
      if (pendingEntry && active?.pendingRawUserInputs) {
        const idx = active.pendingRawUserInputs.indexOf(pendingEntry)
        if (idx >= 0) active.pendingRawUserInputs.splice(idx, 1)
      }
      console.error(`[AgentSessionService] Error during prompt for session ${sessionId}:`, err)
      this.forwardEvent(sessionId, {
        type: 'agent_end',
        messages: active!.session.agent.state.messages,
        willRetry: false,
        // 同步失败（No API key / 参数错误等）不会产出 assistant 消息，
        // 流式事件的 errorMessage 链路整段缺席；错误必须随 agent_end 透给渲染层，
        // 否则该层只能把占位消息标成 complete，UI 表现为无提示的空回复。
        error: err instanceof Error ? err.message : String(err)
      } as AgentSessionEvent & { error: string })
    })
  }

  /** 中断打捞包装的上限：部分内容只用于让模型知道"被打断前写到哪"，
   *  全文保留会挤占后续上下文预算；截断在字符边界即可（模型只需语义线索）。 */
  private static readonly INTERRUPT_SALVAGE_CAP = 4000

  /**
   * 中断式 steer：abort 当前正在流式生成的 run，把已产出的部分内容打捞进
   * 用户新指令的上下文后重新发起一轮。返回 true 表示已接管（调用方不再走
   * 常规分派）；false 表示条件已变化（run 恰好结束/进入工具相位），调用方
   * 回退到内核边界注入路径。
   *
   * 设计要点：
   * - abort 在 LLM 生成期是安全的：未持久化的部分内容不进 transcript 也不进
   *   内存 state（pi 仅在 message_end 入库），不会留下截断的 toolCall。
   * - 打捞文本包装进用户消息而非自定义消息：custom message 虽会进 LLM 上下文
   *   （convertToLlm 把 custom_message 投影为 user 消息），但以独立消息形态追加，
   *   与"接着断点继续写"所需的输出前缀语义不符。
   * - 打捞文本不进 UI 显示：pendingRawUserInputs 机制让气泡只显示用户实际
   *   输入，包装部分仅存在于发给模型的 payload 与磁盘 transcript。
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
    if (active.agentPhase !== 'llm' || !active.session.isStreaming) return false

    const partial = (active.latestPartialText ?? '').trim()

    // 先暂存内核队列里尚未投递的排队消息（steering/followUp）：
    // abort() 的恢复路径会把它们弹回输入框，但中断是实现细节而非用户停止——
    // 这些消息承载的是用户已确认的逐条执行意图，必须在重发 run 里继续排队。
    // clearQueue 与内核 drain 都是同步段，无交错窗口；影子按位一并取出。
    let heldSteering: Array<{ text: string; images?: Array<{ data: string; mimeType: string }> }> = []
    let heldFollowUp: Array<{ text: string; images?: Array<{ data: string; mimeType: string }> }> = []
    try {
      const queued = active.session.clearQueue()
      const shadowSteer = active.queuedShadowSteer ?? []
      const shadowFollowUp = active.queuedShadowFollowUp ?? []
      active.queuedShadowSteer = []
      active.queuedShadowFollowUp = []
      heldSteering = queued.steering.map((text, i) => ({ text, images: shadowSteer[i]?.images }))
      heldFollowUp = queued.followUp.map((text, i) => ({ text, images: shadowFollowUp[i]?.images }))
    } catch {
      // clearQueue best-effort：失败则落入 abort 的常规恢复路径，不丢消息。
    }

    // 复用完整 abort 流程（写锁释放/审批取消/文件变更收尾），与手动停止
    // 走完全相同的收尾路径，避免双份维护带来的漂移。
    await this.abort(sessionId)

    // abort 后相位已复位；abort 本身也可能触发新的压缩（收尾路径副作用），
    // 此时重发必然被内核硬拒——走压缩暂存队列，compaction_end 后按序补发。
    const entry = this.activeSessions.get(sessionId)
    if (!entry) return true

    // 文档感知上下文与常规路径同期待：重发 run 的 before_agent_start 会消费它。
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
          try {
            const imageParts = item.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
            await entry.session.steer(item.text, imageParts)
            entry.queuedShadowSteer ??= []
            entry.queuedShadowSteer.push({ text: item.text, images: item.images })
          } catch {
            failed.push(item)
          }
        }
        for (const item of heldFollowUp) {
          try {
            const imageParts = item.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
            await entry.session.followUp(item.text, imageParts)
            entry.queuedShadowFollowUp ??= []
            entry.queuedShadowFollowUp.push({ text: item.text, images: item.images })
          } catch {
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
   * 内核没有逐条删除 API，实现为 clearQueue + 按序重新入队其余条目；
   * clearQueue 与内核 drain 都是同步段，不存在交错窗口。
   * 走与 prompt 相同的串行链：否则其 clearQueue/re-steer 循环会与中断式
    * steer 内部的队列操作交错，产生双写错乱。
   */
  public async cancelQueuedMessage(sessionId: string, kind: 'steer' | 'followUp', index: number): Promise<boolean> {
    const active0 = this.activeSessions.get(sessionId)
    if (!active0) return false
    const run: Promise<boolean> = (active0.interruptChain ?? Promise.resolve()).then(() =>
      this.cancelQueuedLocked(sessionId, kind, index)
    )
    active0.interruptChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async cancelQueuedLocked(sessionId: string, kind: 'steer' | 'followUp', index: number): Promise<boolean> {
    const active = this.activeSessions.get(sessionId)
    if (!active || !active.session.isStreaming) return false
    if (index < 0) return false

    const queued = active.session.clearQueue()
    const sourceArr = kind === 'steer' ? queued.steering : queued.followUp
    if (index >= sourceArr.length) {
      // 索引越界说明目标已被投递；把清出来的条目原样恢复，避免误伤其他消息。
      await this.requeueRecovered(active, queued)
      return false
    }

    // 影子队列按位同步丢弃；clearQueue 后影子整体清空，按新队列重建。
    const shadowSteer = [...(active.queuedShadowSteer ?? [])]
    const shadowFollowUp = [...(active.queuedShadowFollowUp ?? [])]
    active.queuedShadowSteer = []
    active.queuedShadowFollowUp = []

    const keptSteer = queued.steering.filter((_, i) => i !== (kind === 'steer' ? index : -1))
    const keptFollowUp = queued.followUp.filter((_, i) => i !== (kind === 'followUp' ? index : -1))
    try {
      for (let i = 0; i < keptSteer.length; i++) {
        const shadow = shadowSteer[kind === 'steer' && i >= index ? i + 1 : i]
        const imageParts = shadow?.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
        await active.session.steer(keptSteer[i], imageParts)
        active.queuedShadowSteer.push({ text: keptSteer[i], images: shadow?.images })
      }
      for (let i = 0; i < keptFollowUp.length; i++) {
        const shadow = shadowFollowUp[kind === 'followUp' && i >= index ? i + 1 : i]
        const imageParts = shadow?.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
        await active.session.followUp(keptFollowUp[i], imageParts)
        active.queuedShadowFollowUp.push({ text: keptFollowUp[i], images: shadow?.images })
      }
    } catch (err) {
      console.warn(`[AgentSessionService] requeue after cancel failed for session ${sessionId}:`, err)
    }
    return true
  }

  /** clearQueue 结果按原样重新入队（cancel 越界时的无损恢复路径）。 */
  private async requeueRecovered(
    active: ActiveSessionEntry,
    queued: { steering: string[]; followUp: string[] }
  ): Promise<void> {
    const shadowSteer = [...(active.queuedShadowSteer ?? [])]
    const shadowFollowUp = [...(active.queuedShadowFollowUp ?? [])]
    active.queuedShadowSteer = []
    active.queuedShadowFollowUp = []
    for (let i = 0; i < queued.steering.length; i++) {
      const imageParts = shadowSteer[i]?.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
      await active.session.steer(queued.steering[i], imageParts)
      active.queuedShadowSteer.push({ text: queued.steering[i], images: shadowSteer[i]?.images })
    }
    for (let i = 0; i < queued.followUp.length; i++) {
      const imageParts = shadowFollowUp[i]?.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
      await active.session.followUp(queued.followUp[i], imageParts)
      active.queuedShadowFollowUp.push({ text: queued.followUp[i], images: shadowFollowUp[i]?.images })
    }
  }

  public async abort(sessionId: string): Promise<void> {
    this.permissionEngine.cancelPendingApprovalsForSession(sessionId)
    const active = this.activeSessions.get(sessionId)
    if (active) {
      // 提前释放写锁：abort 后 agent_end 兜底仍在，但早释放能让同工作区
      // 其他会话的排队工具尽快继续，不必等 pi 的收尾事件到达。
      if (active.leaseByToolCall && active.leaseByToolCall.size > 0) {
        active.leaseByToolCall.clear()
      }
      this.releaseAllWriteLeasesForSession(sessionId)
      // Flush any in-flight file-change record so the card still reflects
      // the edits that already happened before the abort.
      this.scheduleFinalizeTurnFileChanges(sessionId, active)
      await active.session.abort()

      // Recover queued (not yet delivered) steering/follow-up texts back to
      // the composer AFTER abort succeeded, so a failed abort doesn't lose them.
      // followUp 先于 steering 排列：followUp 通常先于 steering 键入（运行早期
      // 排队等待），steering 是后到的打断指令，按键入先后恢复最符合用户记忆。
      // 图片附件从影子队列找回（内核队列只存文本）。
      try {
        const queued = active.session.clearQueue()
        const shadowSteer = active.queuedShadowSteer ?? []
        const shadowFollowUp = active.queuedShadowFollowUp ?? []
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
   * Rewind the conversation to just before the given user-message entry and
   * hand its text back to the composer. Pi stores the session as an append-only
   * tree, so this only moves the leaf pointer — unless the caller explicitly
   * opts in via `revertFiles`, file edits already applied to the workspace
   * stay as they are. The abandoned branch stays in the session file and is
   * still reachable via the tree.
   *
   * Only the most recent user message on the current branch is accepted, which
   * limits the operation to a single step back and keeps the behaviour
   * predictable while this feature settles.
   *
   * When the abandoned turn produced file changes, the caller chooses via
   * `revertFiles` whether those changes are rolled back first (reusing the
   * same validated revert path as the changed-files card). The rewind is
   * aborted when a requested revert fails, so the conversation state never
   * claims files were rolled back when they were not.
   */
  public async rewindToUserMessage(
    sessionId: string,
    options?: { entryId?: string; revertFiles?: boolean }
  ): Promise<{ editorText: string }> {
    const active = this.activeSessions.get(sessionId)
    if (!active) {
      throw new Error(`Session ${sessionId} is not active`)
    }
    if (active.isRunning) {
      throw new Error('任务正在运行，无法撤回')
    }
    const session = active.session
    const sessionManager = session.sessionManager

    // Resolve the target entry: explicit id, else the last user message on the
    // active branch. Restricting to the last user message enforces the
    // "one-step rewind only" contract.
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

    // Guard: never rewind past an earlier user turn — only the latest user
    // message on the branch may be rewound.
    const branch = sessionManager.getBranch()
    const lastUserEntry = [...branch]
      .reverse()
      .find((e) => e.type === 'message' && e.message.role === 'user')
    if (!lastUserEntry || lastUserEntry.id !== targetId) {
      throw new Error('当前版本仅支持撤回最近一条用户消息')
    }

    // The abandoned turn is the latest user turn: the count of user messages
    // on the branch up to and including the target equals the turn index that
    // the file-change tracker assigns to it. A new turn sent after the rewind
    // reuses the same index, so the abandoned turn's record must be retired
    // here — otherwise its card would resurface attached to the wrong turn.
    const abandonedTurnIndex = branch
      .slice(0, branch.indexOf(lastUserEntry) + 1)
      .filter((e) => e.type === 'message' && e.message.role === 'user').length

    // The record read, the optional revert and the end-state decision all
    // happen inside the per-session file-ops lock: a concurrent row-level
    // revert must never make this rewind act on a stale snapshot of the
    // record. `waitForFileChangePersist` covers the async flush of the
    // just-finished turn; the lock then serializes against any user-driven
    // revert/reapply in flight.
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
      // The user explicitly asked for a file rollback. Batch-revert reverts
      // exactly the files still in the applied state; files already undone —
      // whether by the row-level undo or by a previous rewind attempt — are
      // satisfied no-ops, because any content written after an undo is the
      // user's own edit and must never be clobbered. A turn whose files are
      // entirely undone therefore needs no validation at all: the desired end
      // state "agent changes rolled back" already holds.
      const revertError = await this.revertFileChangesCore(sessionId)
      if (revertError && revertError !== '本次修改已被撤销') {
        throw new Error(`文件回滚失败，已取消撤回：${revertError}`)
      }
      return matches
    })

    if (options?.revertFiles && !recordMatchesAbandonedTurn) {
      // The caller explicitly asked for a file rollback — silently skipping it
      // would leave the workspace in a state the user did not choose. Fail the
      // rewind instead so they can pick conversation-only deliberately.
      throw new Error('本轮没有可回滚的文件修改记录，已取消撤回')
    }

    const result = await session.navigateTree(targetId, {})
    if (result.cancelled) {
      throw new Error('撤回被取消')
    }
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
      // The abandoned turn is no longer part of the visible timeline, and a
      // resent prompt would reuse its turn index — retire the record whether
      // or not files were reverted, so its card can never attach itself to an
      // unrelated future turn. Revert already restored the files when the
      // user asked for it; when files were kept, the user accepted losing the
      // undo record as part of abandoning the turn.
      // Retire the directory *through* the file-ops chain: any row-level
      // revert the user started while the navigate confirmation was open is
      // ahead of us in the queue and completes first; anything enqueued
      // afterwards simply finds no record and errors gracefully. This closes
      // the race where a concurrent revert's meta write hit ENOENT after the
      // directory was already removed.
      await this.withFileOpsLock(sessionId, async () => {
        await rm(this.fileChangesDir(sessionId), { recursive: true, force: true }).catch(() => undefined)
      })
    }

    if (abandonedTurnIndex === 1) {
      active.title = undefined
    }

    const editorText = this.resolveOriginalUserText(
      active,
      targetId,
      (targetEntry as { message: { content: unknown } }).message.content,
      result.editorText
    )
    return { editorText }
  }

  /**
   * Fork the current session at a specific leaf entry (or at the current leaf
   * when leafId is omitted). The new session contains the full history up to
   * that point — the selected turn's assistant reply stays inside the branch,
   * unlike rewind which rewinds to *before* a user prompt.
   *
   * createBranchedSession() mutates the manager it is called on (it rewrites
   * fileEntries / sessionFile / sessionId in place), so it must never run on
   * the live session manager. We open a throwaway manager on the current
   * session file first, mirroring pi's own /fork flow
   * (agent-session-runtime.js does SessionManager.open(...).createBranchedSession).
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

    const liveManager = active.session.sessionManager
    const sourceFile = liveManager.getSessionFile()
    let scratchManager = liveManager
    if (liveManager.isPersisted()) {
      if (!sourceFile || !existsSync(sourceFile)) {
        throw new Error('原会话尚未保存到磁盘，无法创建分支')
      }
      scratchManager = SessionManager.open(sourceFile, this.sessionsDir)
    }

    let forkedManager: SessionManagerType
    const targetLeafId = leafId ?? scratchManager.getLeafId()
    if (targetLeafId) {
      const forkedPath = scratchManager.createBranchedSession(targetLeafId)
      if (!forkedPath) {
        throw new Error('创建分支会话失败')
      }
      forkedManager = SessionManager.open(forkedPath, this.sessionsDir)
    } else {
      // Empty branch point: create a fresh session that still records its
      // lineage via parentSession.
      forkedManager = SessionManager.create(cwd, this.sessionsDir)
      forkedManager.newSession(sourceFile ? { parentSession: sourceFile } : undefined)
    }

    const newSessionId = forkedManager.getSessionId()

    await this.resolveShellConfigForPrompt()
    const shellTool = shellToolForPlatform()
    const envPrompt = shellEnvironmentPrompt(cwd, [shellTool], () => this.resolveShellExecutable() ?? '')
    const resourceLoader = new AgentResourceLoader({
      cwd,
      agentDir: this.agentDir,
      appendSystemPrompt: [envPrompt, fileReadingGuidancePrompt(), memorySystemPrompt()],
      extraSkillDirs: this.resolveSkillDirs(),
      disabledSkillNames: this.getDisabledSkills(),
      stripMemoryIndex: true,
      extensionFactories: this.buildCompressionExtensions(newSessionId, cwd)
    })
    await resourceLoader.reload()

    // 分支会话的模型/思考强度继承父会话的会话级配置，不被其他面板的全局偏好串扰
    const parentOwnerForModel = this.ownerOfSession(sessionId)
    const modelObj = this.getActiveModelObject(undefined, undefined, sessionId, parentOwnerForModel)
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
      customTools: [await createWebSearchTool(), await createWebFetchTool(join(this.agentDir, 'web-fetch')), await createImageGenTool(cwd), await createMemoryTool(cwd, this.agentDir), await this.shellCustomTool(cwd && cwd.trim() ? cwd : process.cwd())]
        .concat(await createBrowserUseTools(join(this.agentDir, 'browser-shots')))
    })

    const forkedEntry = this.wireSession(newSessionId, forkedSession, cwd, active.permissionMode)
    // 分支会话继承父会话的面板归属与 pinned 状态
    const parentOwner = this.ownerOfSession(sessionId)
    this.bindSessionOwner(newSessionId, parentOwner)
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
    this.releaseAllWriteLeasesForSession(sessionId)
    this.pinnedSessions.delete(sessionId)
    this.sessionOwners.delete(sessionId)
    const active = this.activeSessions.get(sessionId)
    if (active) {
      try {
        await active.session.abort()
      } catch {
        // intentionally ignored
      }
      active.unsubscribe()
      try {
        active.session.dispose()
      } catch {
        // intentionally ignored
      }
      this.activeSessions.delete(sessionId)
    }

    const sessionFile = await this.findSessionFile(sessionId)
    if (sessionFile) {
      this.sessionMetaCache.delete(sessionFile)
      await rm(sessionFile, { force: true }).catch(() => undefined)
    }
    this.sessionFilePathCache.delete(sessionId)

    const current = this.store.get('agent_current_session')
    if (current === sessionId) {
      this.store.delete('agent_current_session')
    }
    // 会话删除后其持久化配置随之失效（文件已删，恢复无望）
    this.store.delete(`agent_session_prefs.${sessionId}`)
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
      model
    }
  }

  public async listSessions(): Promise<SessionListItem[]> {
    await mkdir(this.sessionsDir, { recursive: true })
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

      result.push({
        id,
        title: (liveName || active.title || diskTitleById.get(id) || '新会话').slice(0, 48),
        name: liveName ?? diskNameById.get(id),
        createdAt: active.createdAt,
        updatedAt: active.updatedAt,
        cwd: active.cwd,
        model: active.modelId,
        isRunning: active.isRunning ?? false,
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

    return result.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  public resolveApproval(
    requestId: string,
    decision: 'allow' | 'always' | 'deny',
    pattern?: string
  ): boolean {
    return this.permissionEngine.resolveApproval(requestId, decision, pattern)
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

  public getPermissionMode(sessionId?: string): PermissionMode {
    if (sessionId) {
      const active = this.activeSessions.get(sessionId)
      if (active) return active.permissionMode
    }
    return this.resolvePermissionMode(sessionId, this.ownerOfSession(sessionId))
  }

  public async setModel(sessionId: string, modelId: string, providerId?: string, ownerId?: string): Promise<void> {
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

    this.writeConfigPref('providerId', prov, sessionId, effectiveOwner)
    this.writeConfigPref('modelId', modelId, sessionId, effectiveOwner)
    this.pushRecentModel(prov, modelId)

    const active = this.activeSessions.get(sessionId)
    if (active) {
      active.modelId = modelId
      active.providerId = prov
      await active.session.setModel(modelObj, { persist: true })
    }
    this.sendRuntimeChanged('model')
  }

  public getRuntimeSnapshot(sessionId?: string, ownerId?: string): AgentRuntimeSnapshot {
    const providers = this.buildProviders()
    const active = this.getActiveModelInfo(sessionId, ownerId)
    const status = this.getSessionStatus(sessionId, ownerId)
    return {
      providers,
      active,
      favorites: this.getFavoriteModels(),
      recent: this.getRecentModels(),
      context: status?.context ?? null,
      stats: status?.stats ?? null
    }
  }

  public getSessionStatus(sessionId?: string, ownerId?: string): AgentSessionStatus | null {
    const active = this.getActiveModelInfo(sessionId, ownerId)
    const session = this.resolveSession(sessionId)
    if (!session) {
      return { active, context: null, stats: null, compaction: null }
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
    return { active, context, stats, compaction }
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
      active.pendingManualCompact = undefined
      void active.session
        .compact(pending.instructions)
        .catch((err: Error) => {
          const msg = err?.message ?? ''
          if (!/Nothing to compact|Already compacted/i.test(msg)) {
            console.error(`[AgentSessionService] deferred compact failed for session ${sessionId}:`, err)
          }
        })
        .finally(() => this.pushSessionStatus(sessionId))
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
      try {
        let first = true
        while (active.pendingCompactionPrompts && active.pendingCompactionPrompts.length > 0) {
          if (this.activeSessions.get(sessionId) !== active) break
          // 压缩失败重试链可能紧接启动新一轮压缩：此时 prompt() 会把消息重新入队，
          // 必须退出等下一次 compaction_end，否则在同一线程内自旋。
          if (active.session.isCompacting) return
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
          const replayBehavior = active.session.isStreaming ? ('followUp' as const) : item.streamingBehavior
          await this.prompt(sessionId, item.promptText, item.attachments, replayBehavior, item.images, item.editorContext)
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

  public setThinkingLevel(sessionId: string, level: AgentThinkingLevel, ownerId?: string): AgentActiveModel {
    const effectiveOwner = ownerId ?? this.ownerOfSession(sessionId)
    const session = this.resolveSession(sessionId)
    if (!session) {
      // No live session yet: remember the choice so the next session starts with it.
      // The SDK clamps it to the model's supported levels when the session is created.
      this.writeConfigPref('thinkingLevel', level, sessionId, effectiveOwner)
      return this.getActiveModelInfo(sessionId)
    }
    session.setThinkingLevel(level as ThinkingLevel, { persist: true })
    this.writeConfigPref('thinkingLevel', session.thinkingLevel, sessionId, effectiveOwner)
    return this.getActiveModelInfo(sessionId)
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
    this.sendRuntimeChanged('logout')
    return this.getRuntimeSnapshot()
  }

  public async refreshProviderModels(providerId: string): Promise<AgentRuntimeSnapshot> {
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    if (providerId === MAGPIE_PROVIDER.providerId) {
      const models = await MAGPIE_PROVIDER.fetchModels()
      await this.applyGatewayCatalog(MAGPIE_PROVIDER, models, true)
      return this.getRuntimeSnapshot()
    }
    if (workBuddySite(providerId)) {
      await this.refreshWorkBuddyCatalog(providerId, true)
      return this.getRuntimeSnapshot()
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
      await this.applyGatewayCatalog(gateway, models, true)
      return this.getRuntimeSnapshot()
    }
    const result = await runtime.refresh({ allowNetwork: true, force: true, providers: [providerId] })
    const error = result.errors.get(providerId)
    if (error) throw new Error(`刷新 ${providerId} 模型失败：${safeError(error)}`)
    // 内置供应商手动刷新成功后，目录同样视为权威，修剪已消失模型的收藏/最近。
    this.pruneCatalogedKeys(providerId, new Set(runtime.getModels(providerId).map((m) => m.id)))
    this.sendRuntimeChanged('refresh')
    return this.getRuntimeSnapshot()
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

    await this.writeProviderBaseUrlOverride(providerId, trimmed || null)
    this.quotaService.invalidate(providerId)
    await runtime.refresh({ allowNetwork: false, force: true, providers: [providerId] })
    this.sendRuntimeChanged('refresh')
    return this.getRuntimeSnapshot()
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

  public dispose(): void {
    for (const timer of this.pendingMessageUpdates.values()) {
      clearTimeout(timer.timer)
    }
    this.pendingMessageUpdates.clear()
    for (const entry of this.activeSessions.values()) {
      try {
        entry.unsubscribe()
      } catch {
        // intentionally ignored
      }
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

  private getActiveModelInfo(sessionId?: string, ownerId?: string): AgentActiveModel {
    const session = this.resolveSession(sessionId)
    // ownerId 缺失时回落到会话归属表：草稿态（尚无 sessionId）下调用方必须
    // 显式传入，否则面板级偏好像写进黑洞——写入与读取解析不对称。
    const resolvedOwner = ownerId ?? this.ownerOfSession(sessionId)
    let storedProvider =
      this.readScoped<string>('providerId', sessionId, resolvedOwner) || (this.store.get('agent_active_provider') as string) || ''
    let storedModel =
      this.readScoped<string>('modelId', sessionId, resolvedOwner) || (this.store.get('agent_active_model') as string) || ''
    if (!storedProvider || !storedModel || this.isProviderDisabled(storedProvider)) {
      const fallback = this.firstEnabledModel()
      if (fallback) {
        storedProvider = fallback.providerId
        storedModel = fallback.modelId
        if (!sessionId && !resolvedOwner) {
          this.store.set('agent_active_provider', storedProvider)
          this.store.set('agent_active_model', storedModel)
        }
      }
    }
    const providerId = session?.model?.provider ?? storedProvider
    const modelId = session?.model?.id ?? storedModel
    const modelName =
      session?.model?.name || this.modelRuntime?.getModel(providerId, modelId)?.name || modelId

    let availableThinkingLevels: AgentThinkingLevel[] = []
    let supportsThinking = false
    let thinkingLevel: AgentThinkingLevel = this.resolveThinkingLevel(sessionId, resolvedOwner) as AgentThinkingLevel
    if (session) {
      try {
        availableThinkingLevels = session.getAvailableThinkingLevels() as AgentThinkingLevel[]
        supportsThinking = session.supportsThinking()
        thinkingLevel = session.thinkingLevel as AgentThinkingLevel
      } catch {
        availableThinkingLevels = []
      }
    }
    if (!availableThinkingLevels.length) {
      const model = this.modelRuntime?.getModel(providerId, modelId)
      availableThinkingLevels = this.levelsForModel(model)
      supportsThinking = availableThinkingLevels.length > 1 || Boolean(model?.reasoning)
      thinkingLevel = availableThinkingLevels.includes(thinkingLevel) ? thinkingLevel : availableThinkingLevels[0]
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
      const models: AgentProviderModel[] = runtime.getModels(provider.id).map((model) => ({
        providerId: model.provider,
        id: model.id,
        name: model.name || model.id,
        available: !disabled && availableKeys.has(`${model.provider}:${model.id}`),
        reasoning: model.reasoning,
        input: model.input.filter((value): value is 'text' | 'image' => value === 'text' || value === 'image'),
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
        thinkingLevels: this.levelsForModel(model)
      }))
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
    if (disabled) {
      // 停用只是视图开关，不触碰收藏/最近数据：它们是用户意图，重新启用后应原样恢复。
      // 模型确实消失的清理由目录刷新成功后的 pruneCatalogedKeys 负责。
      const activeProvider = (this.store.get('agent_active_provider') as string) || ''
      if (activeProvider === providerId) {
        const fallback = this.firstEnabledModel()
        if (fallback) {
          this.store.set('agent_active_provider', fallback.providerId)
          this.store.set('agent_active_model', fallback.modelId)
        }
      }
    }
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
  private pruneCatalogedKeys(providerId: string, validModelIds: Set<string>): void {
    const prefix = `${providerId}:`
    const keep = (key: string): boolean =>
      !key.startsWith(prefix) || validModelIds.has(key.slice(prefix.length))
    const favorites = [...this.getFavoriteModelKeys()].filter(keep)
    if (favorites.length !== this.getFavoriteModelKeys().size) {
      this.store.set(FAVORITE_MODELS_STORE_KEY, favorites)
    }
    const recents = this.getRecentModelKeys().filter(keep)
    if (recents.length !== this.getRecentModelKeys().length) {
      this.store.set(RECENT_MODELS_STORE_KEY, recents)
    }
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
    this.sendRuntimeChanged('login')
  }

  public async deleteCredential(providerId: string): Promise<void> {
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    await runtime.logout(providerId)
    await runtime.refresh({ allowNetwork: false, providers: [providerId] })
    this.sendRuntimeChanged('logout')
  }

  public getActiveModel(): { providerId: string; modelId: string; baseUrl?: string } {
    let prov = (this.store.get('agent_active_provider') as string) || ''
    let mod = (this.store.get('agent_active_model') as string) || ''
    if (!prov || !mod || this.isProviderDisabled(prov)) {
      const fallback = this.firstEnabledModel()
      if (fallback) {
        prov = fallback.providerId
        mod = fallback.modelId
      }
    }
    const modelObj = this.modelRegistry?.find(prov, mod) as (AnyModel & { baseUrl?: string }) | undefined

    return {
      providerId: prov,
      modelId: mod,
      baseUrl:
        modelObj?.baseUrl ?? (prov === MAGPIE_PROVIDER.providerId ? MAGPIE_PROVIDER.baseUrl : undefined)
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
}
