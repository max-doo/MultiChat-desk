import { create, createStore, useStore } from 'zustand'
import type { StoreApi } from 'zustand'
import { createContext, createElement, useContext, useMemo } from 'react'
import type { ReactNode } from 'react'
import { useWorkbenchStore } from './workbenchStore'
import { useFreeWorkbenchStore } from './freeWorkbenchStore'
import { useAppStore } from './appStore'
import { useAgentSettingsDialogStore } from './agentSettingsDialogStore'
import {
  dedupePathsByAbsolute,
  extractMentionTokens,
  isFileMentioned,
  mentionTokenMatchesPath,
  normalizePath,
  removeFileMention,
  resolveAbsolute,
  toMentionToken
} from '../components/workbench/agent/filePathUtils'
import type {
  AgentEditorContext,
  AgentForkOrigin,
  AgentTurnFileChanges
} from '../../../shared/types/agentRuntime'
import type {
  AgentMessage,
  AgentSessionSummary,
  AgentApprovalRequest,
  AgentApprovalSettledEvent,
  AgentProviderInfo,
  AgentPermissionMode,
  AgentQueuedMessage,
  AgentQueuedMessageImage,
  AgentSkill,
  AgentConfig,
  AgentIpcApi,
  PiContentPart,
  AgentActiveModel,
  AgentAuthOperation,
  AgentAuthType,
  AgentFavoriteModel,
  AgentModelFallback,
  AgentModelConnectivityResult,
  AgentModelConnectivityRunInfo,
  AgentModelConnectivityTarget,
  AgentProviderModel,
  AgentProviderQuota,
  AgentRetryState,
  AgentRuntimeSnapshot,
  AgentSessionStatus,
  AgentThinkingLevel,
  AgentWorkspaceLeaseEvent
} from '../types/agent'
import type { WorkbenchFileNode } from '../../../shared/types/workbench'
import { AGENT_NO_AVAILABLE_MODEL_MESSAGE } from '../../../shared/types/agentRuntime'
import { isWorkerActive } from '../../../shared/types/subagent'
import type { WorkerRecord, WorkerChangedPayload, WorkerEventAttribution } from '../../../shared/types/subagent'
import {
  convertPiContentParts,
  convertPiMessages,
  describeAgentError,
  hasUnresolvedToolCalls
} from '../components/workbench/agent/piMessageConvert'
import type { PiRawMessage } from '../components/workbench/agent/piMessageConvert'
import {
  findProviderModel,
  modelSupportsImageInput
} from '../components/workbench/agent/agentModelCapabilityUtils'

interface PiEventPayload {
  type: string
  message?: PiRawMessage
  messages?: PiRawMessage[]
  toolCallId?: string
  toolName?: string
  args?: Record<string, unknown> | string
  partialResult?: unknown
  result?: unknown
  isError?: boolean
  durationMs?: number
  willRetry?: boolean
  success?: boolean
  finalError?: string
  attempt?: number
  maxAttempts?: number
  delayMs?: number
  errorMessage?: string
  aborted?: boolean
  /** 主进程在 prompt 同步失败时随 agent_end 合成的错误描述（流式错误走 message_end 的 errorMessage）。 */
  error?: string
  steering?: readonly string[]
  followUp?: readonly string[]
  steeringImages?: Array<Array<{ data: string; mimeType: string }> | undefined>
  followUpImages?: Array<Array<{ data: string; mimeType: string }> | undefined>
  reason?: string
  texts?: string[]
  /** queue_cleared：与 texts 按位对应的图片附件（内核队列不保留图片，主进程影子队列找回）。 */
  images?: Array<Array<{ data: string; mimeType: string }> | undefined>
  /** session_info_changed：会话显示名（pi session_info.name） */
  name?: string
}

interface PiCompactionEventResult {
  summary?: string
  firstKeptEntryId?: string
  tokensBefore?: number
  estimatedTokensAfter?: number
}

function getAgentApi(): AgentIpcApi {
  return window.api as unknown as AgentIpcApi
}

function isNoAvailableModelError(error: string | undefined): boolean {
  return Boolean(error?.includes(AGENT_NO_AVAILABLE_MODEL_MESSAGE))
}

function hasSelectableModel(state: Pick<AgentSessionState, 'sessionStatus' | 'snapshot'>): boolean {
  const active = state.sessionStatus?.active ?? state.snapshot?.active
  return Boolean(active?.providerId && active.modelId)
}

function getSelectedProviderModel(
  state: Pick<AgentSessionState, 'snapshot' | 'sessionStatus' | 'activeModel' | 'activeProvider'>
): AgentProviderModel | undefined {
  const providerId =
    state.activeProvider ||
    state.sessionStatus?.active.providerId ||
    state.snapshot?.active.providerId
  const modelId =
    state.activeModel || state.sessionStatus?.active.modelId || state.snapshot?.active.modelId
  return findProviderModel(state.snapshot?.providers ?? [], providerId, modelId)
}

function findLastAssistantIndex(messages: AgentMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const role = messages[i].role
    if (role === 'assistant') return i
    // 压缩提示是会话内不可跨越的回合边界：压缩线之前的 assistant 属于已被
    // 压缩的历史段，后续收尾/流式更新不能回写进去。
    if (role === 'system') return -1
  }
  return -1
}

/**
 * 严格定位：只认「当前回合」的 assistant，user 与 system 都是硬边界。
 *
 * user 是回合边界——本轮回答尚未落位时，回写 user 之前的 assistant 会让用户
 * 消息排到回答之后（渲染层严格按数组顺序渲染），并把上一轮回答覆盖成本轮内容。
 * system（压缩提示）是会话边界，压缩线之前的 assistant 属于已压缩的历史段。
 *
 * 所有写入/收尾路径一律走这里；宽松版 findLastAssistantIndex 仅供
 * compaction_end 的 overflow 错误归一化使用。
 */
function findActiveAssistantIndex(messages: AgentMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const role = messages[i].role
    if (role === 'assistant') return i
    if (role === 'user' || role === 'system') return -1
  }
  return -1
}

function updateLastAssistantMessage(
  messages: AgentMessage[],
  updater: (message: AgentMessage) => AgentMessage
): AgentMessage[] {
  const idx = findLastAssistantIndex(messages)
  if (idx < 0) return messages
  const next = [...messages]
  next[idx] = updater(next[idx])
  return next
}

function updateActiveAssistantMessage(
  messages: AgentMessage[],
  updater: (message: AgentMessage) => AgentMessage
): AgentMessage[] {
  const idx = findActiveAssistantIndex(messages)
  if (idx < 0) return messages
  const next = [...messages]
  next[idx] = updater(next[idx])
  return next
}

/**
 * 收尾路径（agent_end / auto_retry_end）统一入口：只在当前回合的 assistant 上
 * 落状态。当前回合尚无 assistant 时，仅在有明确错误时补一条错误消息——
 * 「绝不静默吞错」是既有契约，而回写上一轮回答会把上一轮的成功回答改写成失败。
 */
function finalizeActiveAssistant(
  messages: AgentMessage[],
  updater: (message: AgentMessage) => AgentMessage,
  fallbackError?: string
): AgentMessage[] {
  const idx = findActiveAssistantIndex(messages)
  if (idx >= 0) {
    const next = [...messages]
    next[idx] = updater(next[idx])
    return next
  }
  if (!fallbackError) return messages
  return [
    ...messages,
    {
      id: `msg_a_${Date.now()}`,
      role: 'assistant',
      content: [],
      status: 'error',
      error: fallbackError,
      createdAt: Date.now(),
      timestamp: Date.now()
    }
  ]
}

function normalizeWorkspaceKey(p?: string | null): string {
  return p ? normalizePath(p) : ''
}

function isQuotaEqual(a: AgentProviderQuota | undefined, b: AgentProviderQuota | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (
    a.providerId !== b.providerId ||
    a.kind !== b.kind ||
    a.plan !== b.plan ||
    a.account !== b.account ||
    a.balanceText !== b.balanceText ||
    a.fetchedAt !== b.fetchedAt ||
    a.error !== b.error ||
    a.stale !== b.stale ||
    a.sourceLabel !== b.sourceLabel ||
    a.windows.length !== b.windows.length
  ) {
    return false
  }
  for (let i = 0; i < a.windows.length; i += 1) {
    const wa = a.windows[i]
    const wb = b.windows[i]
    if (
      wa.id !== wb.id ||
      wa.name !== wb.name ||
      wa.usedPercent !== wb.usedPercent ||
      wa.remainingPercent !== wb.remainingPercent ||
      wa.unlimited !== wb.unlimited ||
      wa.amount !== wb.amount ||
      wa.limit !== wb.limit ||
      wa.unit !== wb.unit ||
      wa.resetsAt !== wb.resetsAt ||
      wa.text !== wb.text
    ) {
      return false
    }
  }
  return true
}

function isQuotaMapEqual(
  a: Record<string, AgentProviderQuota>,
  b: Record<string, AgentProviderQuota>
): boolean {
  if (a === b) return true
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (const k of keysA) {
    if (!isQuotaEqual(a[k], b[k])) return false
  }
  return true
}

function clearSnapshotUsage(snapshot: AgentRuntimeSnapshot | null): AgentRuntimeSnapshot | null {
  return snapshot ? { ...snapshot, context: null, stats: null } : null
}

function toQueuedImages(
  imgs?: Array<{ data: string; mimeType: string }>
): AgentQueuedMessageImage[] | undefined {
  if (!imgs || imgs.length === 0) return undefined
  return imgs.map((img) => ({
    dataUrl: img.data.startsWith('data:') ? img.data : `data:${img.mimeType};base64,${img.data}`,
    mimeType: img.mimeType
  }))
}

function sanitizeSnapshotForSession(
  snapshot: AgentRuntimeSnapshot,
  currentSessionId: string | null
): AgentRuntimeSnapshot {
  return currentSessionId === null ? { ...snapshot, context: null, stats: null } : snapshot
}

/**
 * 用 incoming（pi 推送的消息内容快照）替换当前消息 parts，
 * 但保留本地已有的 tool-call 运行信息（result/isError/durationMs）。
 * 关键约束：本地存在而 incoming 缺失的 tool-call 也必须保留——
 * 运行时 pi 的 message_end/message_update 快照在个别事件形态下不含 toolCall
 * （此时整个数组为空、或 toolCall 尚未组装进去），而 tool_execution_start
 * 已经先行在本地插入了对应 part。若直接整体覆盖，会把 tool-call part 抹掉，
 * 后续 allToolsDone 判空为 true，正在执行的长任务（如 image_gen）被提前
 * 标记 complete，UI 出现"仍在生成却显示成功、标题停止闪烁"。
 */
function mergeMessageParts(incoming: PiContentPart[], existing: PiContentPart[]): PiContentPart[] {
  const existingTools = new Map<string, PiContentPart>()
  for (const p of existing) {
    if (p.type === 'tool-call' && p.toolCallId) {
      existingTools.set(p.toolCallId, p)
    }
  }
  const merged = incoming.map((p) => {
    if (p.type === 'tool-call' && p.toolCallId && existingTools.has(p.toolCallId)) {
      const prev = existingTools.get(p.toolCallId)!
      existingTools.delete(p.toolCallId)
      return {
        ...p,
        result: prev.result ?? p.result,
        isError: prev.isError ?? p.isError,
        durationMs: prev.durationMs ?? p.durationMs
      }
    }
    return p
  })
  // incoming 里完全缺失的 tool-call：pi 的事件级 tool_execution_start 是权威来源，
  // 不能丢。追加在末尾（内容顺序此时已不再重要，运行信息准确性优先）。
  for (const orphan of existingTools.values()) {
    merged.push(orphan)
  }
  return merged
}

/** 待发送图片附件：dataUrl 用于缩略图渲染与上传，name 仅为展示兜底。 */
export interface AgentImageAttachment {
  /** data URL（data:image/png;base64,...）或纯 base64，统一按 dataUrl 使用。 */
  dataUrl: string
  mimeType: string
  name?: string
}

/**
 * 实例级工作区快照：自由工作台 Agent 面板由宿主按 pane 注入；
 * undefined 表示「未注入，回退 legacy useWorkbenchStore 单例」。
 * 一旦注入（哪怕为 null），实例绝不回读全局工作台，保证多面板隔离。
 */
export interface AgentWorkspaceSnapshot {
  workspacePath: string | null
  fileTree: WorkbenchFileNode[]
  /** 同 vault 文件面板的当前文档；跨区/无文档时必须为 null */
  activeFilePath: string | null
  activeFileCategory?: string | null
  isDirty: boolean
}

/** 实例初始化参数：paneId 即 ownerId；pinSessions 为 true 时随面板挂载 pin 当前会话。 */
export interface AgentSessionStoreInitOptions {
  boundWorkspacePath?: string | null
  workspaceSnapshot?: AgentWorkspaceSnapshot | null
  pinSessions?: boolean
}

export interface AgentSessionState {
  /** 是否已有组件注册过 IPC 监听；防止重复订阅同一事件流 */
  listenersReady: boolean
  /** 实例键：自由工作台为 paneId，旧侧边栏为 'ai' | 'ai2'；同时作为主进程 ownerId。 */
  instanceKey: string
  currentSessionId: string | null
  currentCwd: string | null
  /** 显式绑定的工作区（自由工作台 vaultPath）；无注入时回退 legacy 全局工作台。 */
  boundWorkspacePath: string | null
  workspaceExplicitlyBound: boolean
  /** 注入式工作区快照；undefined = 未注入（legacy 回退） */
  workspaceSnapshot: AgentWorkspaceSnapshot | null | undefined
  /** 面板挂载时 pin 当前会话不被主进程空闲淘汰（自由工作台 true，旧侧边栏 false） */
  pinSessions: boolean
  /** 自由工作台注入的工作区切换执行器；未注入时回退 legacy setWorkspaceFolder 路径 */
  workspaceSwitchHandler: ((path: string) => void) | null
  sessions: AgentSessionSummary[]
  messages: AgentMessage[]
  isRunning: boolean
  runningSessionIds: Set<string>
  /** 自动重试退避态：按 sessionId 隔离（auto_retry_start / auto_retry_end 驱动）。 */
  retryingBySession: Record<string, AgentRetryState>
  /** 中途切模型生效时机提示（带递增 id 防定时器误清后续提示）。 */
  modelSwitchNotice: { text: string; id: number } | null
  /** 错误卡内「切换模型」请求计数：递增触发 Composer 打开模型选择器。 */
  modelPickerOpenRequest: number
  /** 文件或 Git 仓库写锁排队状态：sessionId → waiting/acquired（主进程 agent:workspace-lease 推送） */
  workspaceLeases: Record<string, AgentWorkspaceLeaseEvent>
  permissionMode: AgentPermissionMode
  pendingApprovals: AgentApprovalRequest[]
  /** 运行中已排队待投递的消息，按 sessionId 隔离（steer = 下回合插入, followUp = 本轮结束后发送） */
  queuedSteering: Record<string, AgentQueuedMessage[]>
  queuedFollowUp: Record<string, AgentQueuedMessage[]>
  /** 运行中发送但尚未收到主进程 queue_update / message_start 回执的短暂乐观占位 */
  optimisticQueued: Record<string, Array<AgentQueuedMessage & { id: string }>>
  activeModel: string
  activeProvider: string
  providers: AgentProviderInfo[]
  snapshot: AgentRuntimeSnapshot | null
  providerQuotas: Record<string, AgentProviderQuota>
  quotasLoading: boolean
  modelConnectivity: Record<string, AgentModelConnectivityResult>
  connectivityRun: AgentModelConnectivityRunInfo | null
  authOperations: Record<string, AgentAuthOperation>
  sessionStatus: AgentSessionStatus | null
  isCompacting: boolean
  snapshotLoading: boolean
  skills: AgentSkill[]
  agentConfig: AgentConfig | null
  composerInput: string
  attachments: string[]
  imageAttachments: AgentImageAttachment[]
  /** Whether the agent should automatically receive the currently open workbench file as passive context. */
  activeDocContextEnabled: boolean
  settingsOpen: boolean
  branchUserEntries: Array<{ entryId: string; text: string }>
  fileChangesRecord: AgentTurnFileChanges | null
  forkOrigin: AgentForkOrigin | null
  /**
   * 失效工作区回看态：resume 一条 cwd 已失效（目录删除/改名/脱机）的会话后置位。
   * 置位期间 AgentCard 的工作区同步 effect 不得因 cwd !== workspacePath 清空消息；
   * 每个侧边栏实例各自持有独立副本，两侧回看互不影响。
   */
  foreignReview: boolean

  // ---- Worker（子 Agent）状态切片 ----
  /** 本实例父会话名下的 Worker 记录，workerId → record。worker-changed 事件驱动更新。 */
  workers: Record<string, WorkerRecord>
  /** Worker 事件镜像缓冲：workerId → 事件流副本（TranscriptDrawer 实时渲染用）。 */
  workerLiveEvents: Record<string, Array<PiEventPayload & WorkerEventAttribution>>

  // Actions
  setBoundWorkspacePath: (path: string | null) => void
  unbindWorkspace: () => void
  setWorkspaceSnapshot: (snapshot: AgentWorkspaceSnapshot | null | undefined) => void
  getWorkspacePath: () => string | null
  setWorkspaceSwitchHandler: (handler: ((path: string) => void) | null) => void
  setSessionId: (id: string | null) => void
  setForeignReview: (value: boolean) => void
  setResumeAfterSwitchCwd: (cwd: string | null) => void
  consumeResumeAfterSwitchCwd: (cwd: string | null | undefined) => boolean
  fetchFileChanges: (sessionId?: string) => Promise<void>
  setPermissionMode: (mode: AgentPermissionMode) => Promise<void>
  fetchPermissionMode: () => Promise<void>
  setComposerInput: (val: string) => void
  appendPromptText: (text: string) => void
  addAttachment: (path: string) => void
  mentionFile: (absPath: string) => void
  removeAttachment: (index: number) => void
  clearAttachments: () => void
  addImageAttachment: (img: AgentImageAttachment) => void
  removeImageAttachment: (index: number) => void
  setActiveDocContextEnabled: (enabled: boolean) => void
  toggleActiveDocContextEnabled: () => void
  setSettingsOpen: (open: boolean) => void
  refreshBranchEntries: () => Promise<void>

  initListeners: () => () => void
  fetchSessions: () => Promise<void>
  newSession: (cwd?: string) => Promise<string | null>
  createSession: (cwd?: string) => Promise<string | null>
  resumeSession: (sessionId: string) => Promise<boolean>
  deleteSession: (sessionId: string) => Promise<boolean>
  renameSession: (sessionId: string, name: string) => Promise<boolean>
  setSessionPinned: (sessionId: string, pinned: boolean) => Promise<boolean>
  prompt: (text: string, attachments?: string[]) => Promise<void>
  continueTask: () => Promise<void>
  abort: () => Promise<void>
  /** 关闭面板前的中断收口：终止本实例名下所有运行中/待确认会话 */
  abortForClose: () => Promise<void>
  requestOpenModelPicker: () => void
  clearModelSwitchNotice: () => void
  showModelFallbackNotice: (fallback: AgentModelFallback | null | undefined) => void
  cancelQueuedMessage: (kind: 'steer' | 'followUp', index: number) => Promise<void>
  rewindLastUserMessage: (options?: { revertFiles?: boolean }) => Promise<{ ok: boolean; error?: string }>
  forkSession: () => Promise<boolean>
  copyText: (text: string) => Promise<boolean>
  resolveApproval: (
    requestId: string,
    decision: 'allow' | 'always' | 'deny',
    pattern?: string
  ) => Promise<void>
  fetchProviders: () => Promise<void>
  fetchSkills: (cwd?: string, force?: boolean) => Promise<void>
  setCredential: (
    providerId: string,
    cred: { type: 'api_key'; key: string; env?: string; baseUrl?: string }
  ) => Promise<{ ok: boolean; error?: string }>
  deleteCredential: (providerId: string) => Promise<boolean>
  setModel: (model: string, provider?: string) => Promise<{ ok: boolean; error?: string }>
  fetchSnapshot: (sessionId?: string) => Promise<void>
  fetchSessionStatus: (sessionId?: string) => Promise<void>
  setThinkingLevel: (level: AgentThinkingLevel) => Promise<boolean>
  compact: (instructions?: string) => Promise<boolean>
  setAutoCompaction: (enabled: boolean) => Promise<boolean>
  loginProvider: (providerId: string, type: AgentAuthType) => Promise<AgentAuthOperation | null>
  respondProviderAuth: (operationId: string, value: string) => Promise<boolean>
  cancelProviderAuth: (operationId: string) => Promise<boolean>
  logoutProvider: (providerId: string) => Promise<boolean>
  refreshProviderModels: (providerId: string) => Promise<boolean>
  ensureProviderModelsFresh: (providerId: string) => Promise<boolean>
  setProviderBaseUrl: (providerId: string, baseUrl: string | null) => Promise<boolean>
  setProviderDisabled: (providerId: string, disabled: boolean) => Promise<boolean>
  setModelFavorite: (providerId: string, modelId: string, favored: boolean) => Promise<boolean>
  removeRecentModels: (items: AgentFavoriteModel[]) => Promise<boolean>
  fetchProviderQuotas: (force?: boolean) => Promise<void>
  refreshProviderQuota: (providerId: string) => Promise<void>
  fetchModelConnectivity: () => Promise<void>
  testModelConnectivity: (targets: AgentModelConnectivityTarget[]) => Promise<AgentModelConnectivityRunInfo | null>
  cancelModelConnectivity: (runId?: string) => Promise<void>
  clearModelConnectivity: (providerId?: string) => Promise<void>
  openAgentSettings: () => void
  fetchConfig: () => Promise<void>
  setSkillDirs: (dirs: string[]) => Promise<boolean>
  setSkillEnabled: (name: string, enabled: boolean) => Promise<boolean>
  addAllowlist: (tool: string, pattern: string) => Promise<boolean>
  removeAllowlist: (id: string) => Promise<boolean>

  handleAgentEvent: (sessionId: string, event: PiEventPayload) => void
  handleWorkerChanged: (payload: WorkerChangedPayload) => void
  handleWorkerEvent: (workerId: string, event: PiEventPayload & WorkerEventAttribution) => void
  fetchWorkers: (sessionId?: string) => Promise<void>
  steerWorker: (workerId: string, message: string) => Promise<boolean>
  abortWorker: (workerId: string) => Promise<boolean>
  resumeWorker: (workerId: string, prompt: string) => Promise<boolean>
  fetchWorkerTranscript: (workerId: string) => Promise<unknown[] | null>
  /** Worker 过程抽屉：当前打开的 workerId（null 关闭）。面板级单例。 */
  workerDrawerId: string | null
  openWorkerDrawer: (workerId: string) => void
  closeWorkerDrawer: () => void
  handleApprovalRequest: (request: AgentApprovalRequest) => void
  handleWorkspaceLease: (payload: AgentWorkspaceLeaseEvent) => void
}

/**
 * 为单个 Agent 实例（旧侧边栏 'ai'/'ai2' 或自由工作台 paneId）创建独立的会话 store。
 * 各实例持有一份完整副本：会话绑定、消息时间线、输入框草稿、附件与审批队列互不串扰。
 * IPC 事件不在实例内注册——统一由模块级中央 Dispatcher 按 sessionId 归属精确派发。
 */
function createAgentSessionStore(
  instanceKey: string,
  initOptions?: AgentSessionStoreInitOptions
): StoreApi<AgentSessionState> {
  // IPC 订阅簿记、技能拉取去重与工作区切换标记均为实例私有：
  // 共享簿记会让一侧的 mount/unmount 拆掉另一侧仍在使用的事件通道，
  // 共享 cwd 标记会让一侧的跨工作区恢复误吞另一侧的同步重置。
  let ipcListenerRefs = 0
  let lastSkillsKey: string | undefined
  let skillsFetchInFlight: { key: string; promise: Promise<void> } | null = null
  let resumeAfterSwitchCwd: string | null = null
  let modelSwitchNoticeSeq = 0
  // 队列长度缩短（内核 drain）后紧随一条 message_start(user)：用于区分"队列出队投递"与
  // "LLM 阶段打断直发/并发竞态"，避免误消后续乐观占位。
  const pendingDrainedDeliveries = new Map<string, number>()
  // 运行中正在等待 agentPrompt IPC 返回的发送次数：避免 tryInterruptSteer 内部
  // abort 触发的 agent_end/agent_settled 过早清掉仍在途的乐观占位气泡。
  const inFlightQueuedPromptCount = new Map<string, number>()

  const resolveEditorContext = (
    instanceState: AgentSessionState,
    cwd: string | null | undefined,
    fullPrompt = '',
    attachList: string[] = []
  ): AgentEditorContext | undefined => {
    // 文档感知上下文：严格同区隔离——注入快照存在时必须 docVault == 当前 cwd，
    // 跨区文档绝对不注入；未注入（legacy 侧边栏）回退全局 workbench 单例。
    const docSource =
      instanceState.workspaceSnapshot !== undefined
        ? instanceState.workspaceSnapshot
        : {
            workspacePath: useWorkbenchStore.getState().workspacePath,
            fileTree: [],
            activeFilePath: useWorkbenchStore.getState().activeFilePath,
            activeFileCategory: useWorkbenchStore.getState().activeFileCategory,
            isDirty: useWorkbenchStore.getState().isDirty
          }
    const docVaultMatches =
      docSource !== null &&
      docSource.workspacePath !== null &&
      cwd !== null &&
      cwd !== undefined &&
      cwd !== '' &&
      normalizePath(docSource.workspacePath) === normalizePath(cwd)
    if (!instanceState.activeDocContextEnabled || !docSource?.activeFilePath || !docVaultMatches) {
      return undefined
    }
    const baseDir = cwd || docSource.workspacePath || ''
    const activeAbs = baseDir
      ? resolveAbsolute(baseDir, docSource.activeFilePath)
      : docSource.activeFilePath
    const alreadyMentioned =
      (fullPrompt && isFileMentioned(fullPrompt, activeAbs, baseDir)) ||
      attachList.some((p) => {
        const abs = baseDir ? resolveAbsolute(baseDir, p) : p
        return normalizePath(abs) === normalizePath(activeAbs)
      })
    if (alreadyMentioned) return undefined
    return {
      activeFilePath: docSource.activeFilePath,
      category: docSource.activeFileCategory ?? null,
      isDirty: docSource.isDirty
    }
  }

  return createStore<AgentSessionState>()((set, get) => ({
  listenersReady: false,
  instanceKey,
  currentSessionId: null,
  currentCwd: null,
  boundWorkspacePath: initOptions?.boundWorkspacePath ?? null,
  workspaceExplicitlyBound: initOptions?.boundWorkspacePath !== undefined,
  workspaceSnapshot: initOptions?.workspaceSnapshot,
  pinSessions: initOptions?.pinSessions === true,
  workspaceSwitchHandler: null,
  sessions: [],
  messages: [],
  isRunning: false,
  runningSessionIds: new Set<string>(),
  retryingBySession: {},
  modelSwitchNotice: null,
  modelPickerOpenRequest: 0,
  workspaceLeases: {},
  permissionMode: 'auto',
  pendingApprovals: [],
  queuedSteering: {},
  queuedFollowUp: {},
  optimisticQueued: {},
  activeModel: '',
  activeProvider: '',
  providers: [],
  snapshot: null,
  providerQuotas: {},
  quotasLoading: false,
  modelConnectivity: {},
  connectivityRun: null,
  authOperations: {},
  sessionStatus: null,
  isCompacting: false,
  snapshotLoading: false,
  skills: [],
  agentConfig: null,
  composerInput: '',
  attachments: [],
  imageAttachments: [],
  activeDocContextEnabled: true,
  settingsOpen: false,
  branchUserEntries: [],
  fileChangesRecord: null,
  forkOrigin: null,
  foreignReview: false,
  workers: {},
  workerLiveEvents: {},

  setBoundWorkspacePath: (path) => {
    set({ boundWorkspacePath: path, workspaceExplicitlyBound: true })
  },
  unbindWorkspace: () => {
    set({ boundWorkspacePath: null, workspaceExplicitlyBound: false, workspaceSnapshot: undefined })
  },
  setWorkspaceSnapshot: (snapshot) => {
    set({ workspaceSnapshot: snapshot })
  },
  setWorkspaceSwitchHandler: (handler) => {
    set({ workspaceSwitchHandler: handler })
  },
  getWorkspacePath: () => {
    const s = get()
    if (s.workspaceExplicitlyBound) return s.boundWorkspacePath
    return useWorkbenchStore.getState().workspacePath
  },

  setSessionId: (id) => {
    const prevId = get().currentSessionId
    set((s) => ({
      currentSessionId: id,
      isRunning: id ? s.runningSessionIds.has(id) : false,
      ...(id !== prevId
        ? {
            fileChangesRecord: null,
            forkOrigin: null,
            // Worker 注册表严格归属单个父会话：切换即清空，避免上一个会话的
            // 后台 Worker 泄漏到新会话的 Fleet 指示器里（跨会话串台）。
            workers: {},
            workerLiveEvents: {},
            workerDrawerId: null
          }
        : {})
    }))
    noteSessionOwnership(id, instanceKey)
    reconcilePinnedSessions(instanceKey, id, prevId)
    if (id && id !== prevId) {
      void get().fetchFileChanges(id)
    }
  },
  setForeignReview: (value) => set({ foreignReview: value }),
  setResumeAfterSwitchCwd: (cwd) => {
    resumeAfterSwitchCwd = cwd
  },
  consumeResumeAfterSwitchCwd: (cwd) => {
    if (!resumeAfterSwitchCwd || !cwd) return false
    if (normalizePath(resumeAfterSwitchCwd) === normalizePath(cwd)) {
      resumeAfterSwitchCwd = null
      return true
    }
    return false
  },
  fetchFileChanges: async (sessionId) => {
    const targetId = sessionId ?? get().currentSessionId
    if (!targetId) {
      set({ fileChangesRecord: null })
      return
    }
    try {
      const res = await window.api.agentGetFileChanges(targetId)
      if (get().currentSessionId !== targetId) return
      if (res.success && res.data && res.data.files.length > 0) {
        set({ fileChangesRecord: res.data })
      } else {
        set({ fileChangesRecord: null })
      }
    } catch {
      if (get().currentSessionId === targetId) {
        set({ fileChangesRecord: null })
      }
    }
  },
  refreshBranchEntries: async () => {
    const sessionId = get().currentSessionId
    if (!sessionId) {
      set({ branchUserEntries: [] })
      return
    }
    try {
      const res = await getAgentApi().agentListBranchUserEntries(sessionId)
      set({ branchUserEntries: res.success && res.data ? res.data : [] })
    } catch {
      set({ branchUserEntries: [] })
    }
  },

  setPermissionMode: async (mode) => {
    set({ permissionMode: mode })
    const sessionId = get().currentSessionId
    try {
      // Always persist on main side — even before a session exists, so the
      // mode is picked up by the next newSession / resumeSession.
      await getAgentApi().agentSetPermissionMode(sessionId ?? '', mode, instanceKey)
    } catch (err) {
      console.warn('[agentSessionStore] Failed to sync permission mode:', err)
    }
  },
  fetchPermissionMode: async () => {
    try {
      const res = await getAgentApi().agentGetPermissionMode(get().currentSessionId ?? undefined, instanceKey)
      if (res.success && res.data) {
        const normalized: AgentPermissionMode =
          res.data === 'auto' || res.data === 'bypass' ? res.data : 'auto'
        set({ permissionMode: normalized })
      }
    } catch (err) {
      console.warn('[agentSessionStore] fetchPermissionMode error:', err)
    }
  },

  /**
   * 输入框文本更新入口。除了保存文本外，还按当前文本中的 @token
   * 与 attachments 做反向对账：用户删掉某个 @file 时，对应附件 chip
   * 一并移除；用户手动补 @file 时，对应路径重新登记为附件。
   * 这样 chip 与文本互为单一事实来源，不会出现两边脱节。
   */
  setComposerInput: (val) =>
    set((s) => {
      if (s.composerInput === val) return s
      if (s.attachments.length === 0) {
        return { composerInput: val }
      }
      const workspacePath = get().getWorkspacePath()
      const tokens = extractMentionTokens(val)
      const attachments = s.attachments.filter((path) =>
        tokens.some((token) => mentionTokenMatchesPath(token, path, workspacePath))
      )
      const unchanged =
        attachments.length === s.attachments.length &&
        attachments.every((p, i) => p === s.attachments[i])
      return unchanged
        ? { composerInput: val }
        : { composerInput: val, attachments }
    }),

  appendPromptText: (text) =>
    set((s) => ({
      composerInput: s.composerInput ? `${s.composerInput} ${text}` : text
    })),

  addAttachment: (path) =>
    set((s) => {
      const key = normalizePath(path)
      if (s.attachments.some((p) => normalizePath(p) === key)) return s
      return { attachments: [...s.attachments, path] }
    }),

  /**
   * 文件拖入 / @ 引用统一入口：登记附件并把 `@<path>` token 追加到输入框。
   * 工作区内文件用相对路径 token（与 @-mention 一致），外部文件用绝对路径，
   * 保证 token 文本在消息气泡与 pi 端 prompt 中都能还原出同一引用。
   * 同一文件（附件或输入框已有 @token）重复触发时保持现状，不再重复插入。
   */
  mentionFile: (absPath) =>
    set((s) => {
      if (!absPath) return s
      const workspacePath = get().getWorkspacePath()
      const token = toMentionToken(absPath, workspacePath)
      const key = normalizePath(absPath)
      const alreadyAttached = s.attachments.some((p) => normalizePath(p) === key)
      const alreadyMentioned = isFileMentioned(s.composerInput, absPath, workspacePath)
      if (alreadyAttached && alreadyMentioned) return s
      const baseInput = s.composerInput.trim().length === 0 ? '' : s.composerInput
      const needsSpace = baseInput.length > 0 && !/[\s@]$/.test(baseInput)
      const composerInput = alreadyMentioned
        ? s.composerInput
        : `${baseInput}${needsSpace ? ' ' : ''}@${token} `
      return {
        attachments: alreadyAttached ? s.attachments : [...s.attachments, absPath],
        composerInput
      }
    }),

  removeAttachment: (index) =>
    set((s) => {
      const target = s.attachments[index]
      const workspacePath = get().getWorkspacePath()
      const composerInput = target
        ? removeFileMention(s.composerInput, target, workspacePath)
        : s.composerInput
      return {
        attachments: s.attachments.filter((_, i) => i !== index),
        composerInput
      }
    }),

  clearAttachments: () =>
    set((s) => {
      const workspacePath = get().getWorkspacePath()
      let composerInput = s.composerInput
      for (const path of s.attachments) {
        composerInput = removeFileMention(composerInput, path, workspacePath)
      }
      return { attachments: [], composerInput }
    }),

  addImageAttachment: (img) =>
    set((s) => {
      if (!img?.dataUrl) return s
      // 同一 base64 去重，避免重复粘贴/拖入同一张图。
      if (s.imageAttachments.some((x) => x.dataUrl === img.dataUrl)) return s
      return { imageAttachments: [...s.imageAttachments, img] }
    }),

  removeImageAttachment: (index) =>
    set((s) => ({
      imageAttachments: s.imageAttachments.filter((_, i) => i !== index)
    })),

  setActiveDocContextEnabled: (enabled) => set({ activeDocContextEnabled: enabled }),
  toggleActiveDocContextEnabled: () =>
    set((s) => ({ activeDocContextEnabled: !s.activeDocContextEnabled })),

  setSettingsOpen: (open) => set({ settingsOpen: open }),

  initListeners: () => {
    ipcListenerRefs += 1
    // 全局只注册一套 window.api.onAgent* 监听（模块级中央 Dispatcher），
    // 实例内不再各自订阅；多次 mount 仅补拉数据，cleanup 只维护引用计数，
    // 最后一个挂载点卸载时把 listenersReady 复位（事件仍由 dispatcher 路由，
    // 实例数据始终鲜活，重新挂载无需重建通道）。
    ensureAgentDispatcher()
    if (ipcListenerRefs > 1) {
      // 同一实例的多个挂载点：仍刷新一次会话数据，避免长时间后台期间错过列表
      void get().fetchSessions()
      void refreshGlobalPendingApprovals()
      return () => {
        ipcListenerRefs -= 1
        if (ipcListenerRefs <= 0) {
          ipcListenerRefs = 0
          set({ listenersReady: false })
        }
      }
    }
    set({ listenersReady: true })

    // Load active model / providers / sessions initially
    void get().fetchProviders()
    void get().fetchSessions()
    void refreshGlobalPendingApprovals()
    void get().fetchSkills(get().getWorkspacePath() ?? undefined)
    void get().fetchSnapshot()
    void get().fetchPermissionMode()
    const api = getAgentApi()
    void api.agentListAuthOperations?.().then((res) => {
      if (res.success && res.data) {
        const map: Record<string, AgentAuthOperation> = {}
        for (const operation of res.data) map[operation.id] = operation
        set({ authOperations: map })
      }
    }).catch(() => undefined)

    return () => {
      ipcListenerRefs -= 1
      if (ipcListenerRefs <= 0) {
        ipcListenerRefs = 0
        set({ listenersReady: false })
      }
    }
  },

  fetchSessions: async () => {
    try {
      const api = getAgentApi()
      const requestedAt = Date.now()
      const [res, unreadRes] = await Promise.all([
        api.agentListSessions(),
        api.agentListUnreadSessions?.().catch(() => null) ?? Promise.resolve(null)
      ])
      if (res.success && res.data) {
        const rawUnread = new Set(unreadRes?.success && Array.isArray(unreadRes.data) ? unreadRes.data : [])
        // 在途旧快照校正：未读列表取自请求发起时刻，而请求在途期间渲染层可能
        // 已回报某会话「已读」（主进程 clearUnread 对已清空的 id 早退、不再广播
        // 纠正），这类 id 不得被旧快照复活。
        const unread = new Set(
          [...rawUnread].filter((id) => {
            const reportedAt = viewedReportedAt.get(id)
            return reportedAt === undefined || reportedAt < requestedAt
          })
        )
        latestUnreadIds = unread
        // isRunning 取后端快照与本地 runningSessionIds 的并集：
        // - 后端快照覆盖"侧栏挂载前已在跑"的会话；
        // - 本地 set 覆盖"agent_start 已到达但后端 listSessions 时序滞后"的会话。
        const running = get().runningSessionIds
        const sessions = res.data.map((item) => ({
          ...item,
          isRunning: item.isRunning === true || running.has(item.id),
          unread: unread.has(item.id)
        }))
        // 后端报告在跑但本地 set 缺失的会话，补进 set，
        // 保持 setSessionId/resumeSession 派生的顶层 isRunning 正确。
        let runningNext: Set<string> | null = null
        for (const item of sessions) {
          if (item.isRunning && !running.has(item.id)) {
            runningNext ??= new Set(running)
            runningNext.add(item.id)
          }
        }
        set(runningNext ? { sessions, runningSessionIds: runningNext } : { sessions })
      }
    } catch (err) {
      console.warn('[agentSessionStore] fetchSessions error:', err)
    }
  },

  // Reset to a draft state without touching the backend: the real session is
  // created lazily on the first `prompt`. This avoids accumulating empty
  // sessions in the history list.
  newSession: async (cwd) => {
    const activeWorkspace = get().getWorkspacePath()
    const targetCwd = cwd || activeWorkspace || null
    const state = get()
    if (
      state.currentSessionId === null &&
      state.currentCwd === targetCwd &&
      state.messages.length === 0 &&
      state.pendingApprovals.length === 0 &&
      state.fileChangesRecord === null &&
      state.sessionStatus === null &&
      !state.isCompacting &&
      (state.snapshot?.context ?? null) === null &&
      (state.snapshot?.stats ?? null) === null &&
      !state.foreignReview
    ) {
      return null
    }
    const prevSessionId = state.currentSessionId
    set((s) => ({
      currentSessionId: null,
      currentCwd: targetCwd,
      messages: [],
      isRunning: false,
      pendingApprovals: [],
      composerInput: '',
      attachments: [],
      branchUserEntries: [],
      fileChangesRecord: null,
      forkOrigin: null,
      foreignReview: false,
      sessionStatus: null,
      isCompacting: false,
      snapshot: clearSnapshotUsage(s.snapshot),
      // 新建会话即与旧会话脱离：Worker 注册表必须一并清空，
      // 否则上一个会话仍在后台运行的 Worker 会继续显示在新会话里。
      workers: {},
      workerLiveEvents: {},
      workerDrawerId: null
    }))
    // 进入草稿态即与旧会话脱离挂载关系：pin 必须同步释放，
    // 否则 pinned 会话永久豁免主进程 idle 淘汰（豁免检查不看归属只看 pin 集合），
    // 用户「新建会话后未发消息」每发生一次就泄漏一个完整会话实体。
    // 下次 prompt 惰性 createSession 时会重新 pin 新会话，语义完整闭环。
    reconcilePinnedSessions(instanceKey, null, prevSessionId)
    return null
  },

  createSession: async (cwd) => {
    try {
      const activeWorkspace = get().getWorkspacePath()
      const targetCwd = cwd || activeWorkspace || undefined
      const res = await getAgentApi().agentNewSession(targetCwd, {
        ownerId: instanceKey,
        pinned: get().pinSessions || undefined
      })
      if (res.success && res.data?.sessionId) {
        const sessionId = res.data.sessionId
        const prevSessionId = get().currentSessionId
        noteSessionOwnership(sessionId, instanceKey)
        set((s) => ({
          currentSessionId: sessionId,
          currentCwd: targetCwd || null,
          messages: [],
          isRunning: false,
          pendingApprovals: [],
          composerInput: '',
          attachments: [],
          branchUserEntries: [],
          fileChangesRecord: null,
          forkOrigin: null,
          foreignReview: false,
          sessionStatus: null,
          isCompacting: false,
          // 后端权威模式覆盖显示态：底部标签必须与审批实际取值同源，
          // 与 resumeSession 的恢复逻辑对称。
          permissionMode:
            res.data?.permissionMode === 'auto' || res.data?.permissionMode === 'bypass'
              ? res.data.permissionMode
              : s.permissionMode,
          snapshot: clearSnapshotUsage(s.snapshot),
          // 新会话 id 必然不同于旧会话，Worker 注册表随之清空。
          workers: {},
          workerLiveEvents: {},
          workerDrawerId: null
        }))
        reconcilePinnedSessions(instanceKey, sessionId, prevSessionId)
        void get().fetchSessions()
        void get().fetchSnapshot(sessionId)
        void get().fetchSessionStatus(sessionId)
        emitAgentMutation({ kind: 'sessions-changed' })
        return sessionId
      }
      if (isNoAvailableModelError(res.error)) {
        get().requestOpenModelPicker()
        void get().fetchSnapshot()
      }
    } catch (err) {
      console.error('[agentSessionStore] createSession error:', err)
    }
    return null
  },

  resumeSession: async (sessionId: string) => {
    try {
      const res = await getAgentApi().agentResumeSession(sessionId, {
        ownerId: instanceKey,
        pinned: get().pinSessions || undefined
      })
      if (res.success) {
        const rawData = res.data as {
          messages?: PiRawMessage[]
          model?: string
          provider?: string
          cwd?: string
          permissionMode?: string
          forkOrigin?: AgentForkOrigin
          /** 主进程报告该会话是否仍在运行（恢复发生在长任务 mid-flight 时为 true） */
          isRunning?: boolean
          pendingApprovals?: AgentApprovalRequest[]
          queuedSteering?: Array<{ text: string; images?: Array<{ data: string; mimeType: string }> }>
          queuedFollowUp?: Array<{ text: string; images?: Array<{ data: string; mimeType: string }> }>
        } | null
        // 后端权威运行态：resume 命中仍 active 的会话时为 true。
        // 典型场景：渲染层 HMR/重载或切换会话时，image_gen 这类 60-90s 长任务
        // 还在主进程里跑；此时恢复的 assistant 消息若有未出结果的 tool-call，
        // 必须还原为 running，而不是 complete，否则 UI 出现假成功/停止闪烁。
        const backendRunning = rawData?.isRunning === true
        let restoredApprovals: AgentApprovalRequest[]
        if (Array.isArray(rawData?.pendingApprovals)) {
          useGlobalPendingApprovalsStore.getState().mergeForSession(sessionId, rawData.pendingApprovals)
          restoredApprovals = rawData.pendingApprovals
        } else {
          restoredApprovals = useGlobalPendingApprovalsStore
            .getState()
            .items.filter((r) => approvalSessionIdOf(r) === sessionId)
        }
        // pi 原始消息 → 渲染序列的归一化管线与 worker transcript 装配共用
        // piMessageConvert 单一实现，口径漂移即全部漂移、修复即全部修复。
        const restoredMessages: AgentMessage[] =
          rawData?.messages && Array.isArray(rawData.messages)
            ? convertPiMessages(rawData.messages, backendRunning)
            : []
        const restoredSteering: AgentQueuedMessage[] = (rawData?.queuedSteering ?? []).map((item) => ({
          text: item.text,
          images: toQueuedImages(item.images)
        }))
        const restoredFollowUp: AgentQueuedMessage[] = (rawData?.queuedFollowUp ?? []).map((item) => ({
          text: item.text,
          images: toQueuedImages(item.images)
        }))

        const previousSessionId = get().currentSessionId
        noteSessionOwnership(sessionId, instanceKey)
        pendingDrainedDeliveries.delete(sessionId)
        set((s) => {
          const nextOpt = { ...s.optimisticQueued }
          delete nextOpt[sessionId]
          // 运行中恢复同一会话：主进程快照取自 agent.state.messages，流式中的
          // assistant（message_end 之前）与在途 tool 部分结果都不在其中，整段覆盖
          // 会丢内容。内存时间线由实时事件喂大，此时比快照更完整，保留它。
          // 非运行态 / 换会话 / 空 store（HMR 重载）仍走整段覆盖，由快照校正。
          const keepLiveTimeline =
            backendRunning && s.currentSessionId === sessionId && s.messages.length > 0
          return {
            currentSessionId: sessionId,
            currentCwd: rawData?.cwd || null,
            messages: keepLiveTimeline ? s.messages : restoredMessages,
            pendingApprovals: restoredApprovals,
            fileChangesRecord: null,
            forkOrigin: rawData?.forkOrigin ?? null,
            sessionStatus: null,
            isCompacting: false,
            snapshot: clearSnapshotUsage(s.snapshot),
            activeModel: rawData?.model || s.activeModel,
            activeProvider: rawData?.provider || s.activeProvider,
            permissionMode: rawData?.permissionMode === 'auto' || rawData?.permissionMode === 'bypass'
              ? rawData.permissionMode
              : 'auto',
            isRunning: backendRunning || s.runningSessionIds.has(sessionId),
            runningSessionIds: backendRunning
              ? new Set(s.runningSessionIds).add(sessionId)
              : s.runningSessionIds,
            queuedSteering: { ...s.queuedSteering, [sessionId]: restoredSteering },
            queuedFollowUp: { ...s.queuedFollowUp, [sessionId]: restoredFollowUp },
            optimisticQueued: nextOpt,
            // 切换到另一条会话：先清空 Worker 注册表，再由下方 fetchWorkers
            // 拉取目标会话的权威快照——中间态不得残留上一条会话的 Worker。
            workers: {},
            workerLiveEvents: {},
            workerDrawerId: null
          }
        })
        reconcilePinnedSessions(instanceKey, sessionId, previousSessionId)
        // 明确"查看"动作：恢复会话成功即用户已打开这条对话，清除未读蓝点。
        reportSessionViewed(sessionId)
        // isRunning is derived from runningSessionIds — populated by live events.
        void get().fetchSnapshot(sessionId)
        void get().fetchSessionStatus(sessionId)
        void get().fetchFileChanges(sessionId)
        // 会话名下的 Worker 注册表随会话恢复同步（跨重启冻结态基线 + 心跳遗漏兜底）。
        void get().fetchWorkers(sessionId)
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] resumeSession error:', err)
    }
    return false
  },

  deleteSession: async (sessionId: string) => {
    try {
      const res = await getAgentApi().agentDeleteSession(sessionId)
      if (!res.success) {
        console.error('[agentSessionStore] deleteSession error:', res.error)
        return false
      }

      const wasCurrent = get().currentSessionId === sessionId
      const currentForkOrigin = get().forkOrigin
      pendingDrainedDeliveries.delete(sessionId)
      inFlightQueuedPromptCount.delete(sessionId)
      set((s) => {
        const queuedSteering = { ...s.queuedSteering }
        const queuedFollowUp = { ...s.queuedFollowUp }
        const optimisticQueued = { ...s.optimisticQueued }
        delete queuedSteering[sessionId]
        delete queuedFollowUp[sessionId]
        delete optimisticQueued[sessionId]
        return {
          sessions: s.sessions.filter((item) => item.id !== sessionId),
          queuedSteering,
          queuedFollowUp,
          optimisticQueued,
          ...(currentForkOrigin?.parentSessionId === sessionId
            ? { forkOrigin: { ...currentForkOrigin, parentExists: false } }
            : {})
        }
      })

      if (wasCurrent) {
        // Back to a draft state; a fresh session is created lazily on next prompt.
        set((s) => ({
          currentSessionId: null,
          messages: [],
          isRunning: false,
          pendingApprovals: [],
          fileChangesRecord: null,
          forkOrigin: null,
          sessionStatus: null,
          isCompacting: false,
          snapshot: clearSnapshotUsage(s.snapshot)
        }))
      }
      useGlobalPendingApprovalsStore.getState().settle({ sessionId })
      emitAgentMutation({ kind: 'session-deleted', sessionId })
      return true
    } catch (err) {
      console.error('[agentSessionStore] deleteSession error:', err)
      return false
    }
  },

  renameSession: async (sessionId: string, name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return false
    try {
      const res = await getAgentApi().agentRenameSession(sessionId, trimmed)
      if (!res.success) {
        console.error('[agentSessionStore] renameSession error:', res.error)
        return false
      }
      const title = trimmed.slice(0, 48)
      set((s) => ({
        sessions: s.sessions.map((item) => {
          if (item.id === sessionId) return { ...item, title, name: trimmed }
          if (item.parentSessionId === sessionId) return { ...item, parentSessionTitle: title }
          return item
        }),
        forkOrigin:
          s.forkOrigin?.parentSessionId === sessionId
            ? { ...s.forkOrigin, parentSessionTitle: title }
            : s.forkOrigin
      }))
      emitAgentMutation({ kind: 'session-renamed', sessionId, title, name: trimmed })
      return true
    } catch (err) {
      console.error('[agentSessionStore] renameSession error:', err)
      return false
    }
  },

  setSessionPinned: async (sessionId: string, pinned: boolean) => {
    try {
      const res = await getAgentApi().agentSetSessionPinned(sessionId, pinned)
      if (!res.success) {
        console.error('[agentSessionStore] setSessionPinned error:', res.error)
        return false
      }
      set((s) => ({
        sessions: s.sessions.map((item) =>
          item.id === sessionId ? { ...item, pinned } : item
        )
      }))
      emitAgentMutation({ kind: 'session-pinned', sessionId, pinned })
      return true
    } catch (err) {
      console.error('[agentSessionStore] setSessionPinned error:', err)
      return false
    }
  },

  prompt: async (text: string, attachments?: string[]) => {
    const trimmed = text.trim()
    const state = get()
    const imageAttachments = state.imageAttachments
    if (!trimmed && imageAttachments.length === 0) return
    if (!hasSelectableModel(state)) {
      state.requestOpenModelPicker()
      void state.fetchSnapshot()
      return
    }
    const selectedModel = getSelectedProviderModel(state)
    if (imageAttachments.length > 0 && selectedModel && !modelSupportsImageInput(selectedModel)) {
      state.requestOpenModelPicker()
      return
    }
    const draftText = text
    const draftAttachments = get().attachments
    let sessionId = get().currentSessionId
    const activeWorkspace = get().getWorkspacePath()
    const currentCwd = get().currentCwd

    // If workspace changed or no session exists, initiate session for active workspace
    if (!sessionId || (activeWorkspace && currentCwd && currentCwd !== activeWorkspace)) {
      sessionId = await get().createSession(activeWorkspace || undefined)
      if (!sessionId) return
    }

    // 附件按绝对路径去重（cwd 兜底工作区），避免同一文件经绝对/相对两种
    // 形态同时到达 agent。
    const cwd = get().currentCwd || activeWorkspace
    const attachList = dedupePathsByAbsolute(attachments || get().attachments, cwd)
    let fullPrompt = trimmed
    if (attachList.length > 0) {
      const pending = attachList.filter((p) => !isFileMentioned(fullPrompt, p, cwd))
      if (pending.length > 0) {
        const paths = pending.map((p) => `@${p}`).join(' ')
        fullPrompt = `${fullPrompt} ${paths}`
      }
    }

    // 运行中发送不再提前往 messages 塞乐观蓝气泡：排队气泡与主进程队列单一真相源
    // 保持一致，避免“上方胶囊 + 对话流蓝气泡”重复显示及撤回后幽灵气泡残留。
    const wasRunning = get().runningSessionIds.has(sessionId)
    const editorContext = resolveEditorContext(get(), cwd, fullPrompt, attachList)
    const images = imageAttachments.map((img) => ({
      data: img.dataUrl.includes(',') ? img.dataUrl.split(',', 2)[1] : img.dataUrl,
      mimeType: img.mimeType
    }))

    if (wasRunning) {
      const optimisticId = `opt_q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      const optimisticItem: AgentQueuedMessage & { id: string } = {
        id: optimisticId,
        text: fullPrompt,
        images: imageAttachments.length > 0
          ? imageAttachments.map((img) => ({ dataUrl: img.dataUrl, mimeType: img.mimeType }))
          : undefined
      }
      inFlightQueuedPromptCount.set(sessionId, (inFlightQueuedPromptCount.get(sessionId) ?? 0) + 1)
      set((s) => ({
        optimisticQueued: {
          ...s.optimisticQueued,
          [sessionId]: [...(s.optimisticQueued[sessionId] ?? []), optimisticItem]
        },
        composerInput: '',
        attachments: [],
        imageAttachments: []
      }))

      const rollbackOptimisticToComposer = (): void => {
        set((s) => {
          const list = s.optimisticQueued[sessionId] ?? []
          const removed = list.some((item) => item.id === optimisticId)
          const filtered = list.filter((item) => item.id !== optimisticId)
          const nextOpt = { ...s.optimisticQueued }
          if (filtered.length > 0) nextOpt[sessionId] = filtered
          else delete nextOpt[sessionId]
          if (!removed || s.currentSessionId !== sessionId) {
            return { optimisticQueued: nextOpt }
          }
          const restoredImages = (optimisticItem.images ?? []).map((img) => ({
            dataUrl: img.dataUrl,
            mimeType: img.mimeType
          }))
          return {
            optimisticQueued: nextOpt,
            attachments: [...draftAttachments, ...s.attachments].filter(
              (path, index, list) =>
                list.findIndex((candidate) => normalizePath(candidate) === normalizePath(path)) === index
            ),
            ...(restoredImages.length > 0
              ? {
                  imageAttachments: [...restoredImages, ...s.imageAttachments].filter(
                    (image, index, list) =>
                      list.findIndex((candidate) => candidate.dataUrl === image.dataUrl) === index
                  )
                }
              : {}),
            ...(optimisticItem.text
              ? {
                  composerInput: s.composerInput
                    ? `${s.composerInput}\n\n${optimisticItem.text}`
                    : optimisticItem.text
                }
              : {})
          }
        })
      }

      try {
        const res = await getAgentApi().agentPrompt(
          sessionId,
          fullPrompt || ' ',
          attachList,
          'steer',
          images.length > 0 ? images : undefined,
          editorContext
        )
        if (!res.success) {
          rollbackOptimisticToComposer()
          if (isNoAvailableModelError(res.error)) {
            get().requestOpenModelPicker()
            void get().fetchSnapshot()
          }
        }
      } catch {
        rollbackOptimisticToComposer()
      } finally {
        const rem = (inFlightQueuedPromptCount.get(sessionId) ?? 1) - 1
        if (rem <= 0) inFlightQueuedPromptCount.delete(sessionId)
        else inFlightQueuedPromptCount.set(sessionId, rem)
      }
      return
    }

    const imageParts: PiContentPart[] = imageAttachments.map((img) => ({
      type: 'image',
      data: img.dataUrl,
      mimeType: img.mimeType
    }))
    const userMsg: AgentMessage = {
      id: `msg_u_${Date.now()}`,
      role: 'user',
      content: [...imageParts, { type: 'text', text: fullPrompt }],
      status: 'complete',
      createdAt: Date.now(),
      timestamp: Date.now(),
      _awaitingEcho: true
    }

    const assistantMsg: AgentMessage = {
      id: `msg_a_${Date.now()}`,
      role: 'assistant',
      content: [],
      status: 'running',
      createdAt: Date.now()
    }

    set((s) => ({
      messages: [...s.messages, userMsg, assistantMsg],
      runningSessionIds: new Set(s.runningSessionIds).add(sessionId),
      isRunning: s.currentSessionId === sessionId ? true : s.isRunning,
      composerInput: '',
      attachments: [],
      imageAttachments: []
    }))

    try {
      const res = await getAgentApi().agentPrompt(
        sessionId,
        fullPrompt || ' ',
        attachList,
        undefined,
        images.length > 0 ? images : undefined,
        editorContext
      )
      if (!res.success) {
        if (isNoAvailableModelError(res.error)) {
          set((s) => ({
            runningSessionIds: (() => {
              const next = new Set(s.runningSessionIds)
              next.delete(sessionId)
              return next
            })(),
            isRunning: s.currentSessionId === sessionId ? false : s.isRunning,
            messages: s.messages.filter((m) => m.id !== userMsg.id && m.id !== assistantMsg.id),
            composerInput: s.composerInput.trim()
              ? draftText
                ? `${draftText}\n\n${s.composerInput}`
                : s.composerInput
              : draftText,
            attachments: [...draftAttachments, ...s.attachments].filter(
              (path, index, list) =>
                list.findIndex((candidate) => normalizePath(candidate) === normalizePath(path)) === index
            ),
            imageAttachments: [...imageAttachments, ...s.imageAttachments].filter(
              (image, index, list) =>
                list.findIndex((candidate) => candidate.dataUrl === image.dataUrl) === index
            )
          }))
          get().requestOpenModelPicker()
          void get().fetchSnapshot()
          return
        }
        set((s) => ({
          runningSessionIds: (() => {
            const next = new Set(s.runningSessionIds)
            next.delete(sessionId)
            return next
          })(),
          isRunning: s.currentSessionId === sessionId ? false : s.isRunning,
          messages: s.messages.map((m) =>
            m.id === assistantMsg.id
              ? {
                  ...m,
                  status: 'error',
                  error: res.error || '执行出错',
                  content: [{ type: 'text', text: `错误: ${res.error || '执行失败'}` }]
                }
              : m.id === userMsg.id
                ? { ...m, status: 'error', error: res.error || '发送失败', _awaitingEcho: false }
                : m
          )
        }))
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err)
      set((s) => ({
        runningSessionIds: (() => {
          const next = new Set(s.runningSessionIds)
          next.delete(sessionId)
          return next
        })(),
        isRunning: s.currentSessionId === sessionId ? false : s.isRunning,
        messages: s.messages.map((m) =>
          m.id === assistantMsg.id
            ? {
                ...m,
                status: 'error',
                error: errorMsg,
                content: [{ type: 'text', text: `异常: ${errorMsg}` }]
              }
            : m.id === userMsg.id
              ? { ...m, status: 'error', error: errorMsg, _awaitingEcho: false }
              : m
        )
      }))
    }
  },

  continueTask: async () => {
    const state = get()
    const sessionId = state.currentSessionId
    if (!sessionId || state.isRunning || state.isCompacting) return
    if (!hasSelectableModel(state)) {
      state.requestOpenModelPicker()
      void state.fetchSnapshot()
      return
    }
    const cwd = state.currentCwd || state.getWorkspacePath()
    const editorContext = resolveEditorContext(state, cwd)

    set((s) => {
      const next = new Set(s.runningSessionIds)
      next.add(sessionId)
      const retrying = { ...s.retryingBySession }
      delete retrying[sessionId]
      return {
        runningSessionIds: next,
        isRunning: s.currentSessionId === sessionId ? true : s.isRunning,
        retryingBySession: retrying,
        sessions: s.sessions.map((item) =>
          item.id === sessionId ? { ...item, isRunning: true } : item
        )
      }
    })

    const rollback = (errorText?: string): void => {
      const readable = errorText ? describeAgentError(errorText) : ''
      set((s) => {
        const next = new Set(s.runningSessionIds)
        next.delete(sessionId)
        const msgs =
          s.currentSessionId === sessionId && readable
            ? finalizeActiveAssistant(
                s.messages,
                (m) => ({ ...m, status: 'error' as const, error: readable }),
                readable
              )
            : s.messages
        return {
          runningSessionIds: next,
          isRunning: s.currentSessionId === sessionId ? false : s.isRunning,
          sessions: s.sessions.map((item) =>
            item.id === sessionId ? { ...item, isRunning: false } : item
          ),
          messages: msgs
        }
      })
    }

    try {
      const res = await getAgentApi().agentContinue(sessionId, editorContext)
      if (!res.success) {
        if (isNoAvailableModelError(res.error)) {
          rollback()
          get().requestOpenModelPicker()
          void get().fetchSnapshot()
        } else {
          rollback(res.error || '继续任务失败')
        }
      }
    } catch (err) {
      rollback(err instanceof Error ? err.message : String(err))
    }
  },

  abort: async () => {
    const sessionId = get().currentSessionId
    if (!sessionId) return
    try {
      await getAgentApi().agentAbort(sessionId)
      set((s) => {
        const retrying = { ...s.retryingBySession }
        delete retrying[sessionId]
        return {
          runningSessionIds: (() => {
            const next = new Set(s.runningSessionIds)
            next.delete(sessionId)
            return next
          })(),
          isRunning: s.currentSessionId === sessionId ? false : s.isRunning,
          retryingBySession: retrying,
          pendingApprovals: [],
          messages: finalizeActiveAssistant(s.messages, (m) => ({ ...m, status: 'aborted' as const }))
        }
      })
      // 主进程 cancelPendingApprovalsForSession 不产生推送：广播让其他实例
      // 同步清掉同一批审批卡，否则对侧栏残留点击无效的幽灵审批。
      useGlobalPendingApprovalsStore.getState().settle({ sessionId })
      emitAgentMutation({ kind: 'approvals-cancelled', sessionId })
    } catch (err) {
      console.warn('[agentSessionStore] abort error:', err)
    }
  },

  abortForClose: async () => {
    const state = get()
    const targets = new Set(state.runningSessionIds)
    if (state.currentSessionId) targets.add(state.currentSessionId)
    // 待审批可能归属 Worker 子会话：中断父会话才能连同审批链一起收口。
    for (const request of state.pendingApprovals) {
      targets.add((request as unknown as { parentSessionId?: string }).parentSessionId ?? request.sessionId)
    }
    if (targets.size === 0) return
    const api = getAgentApi()
    await Promise.all(
      [...targets].map(async (sessionId) => {
        try {
          await api.agentAbort(sessionId)
        } catch (err) {
          console.warn('[agentSessionStore] abortForClose error:', err)
        }
        useGlobalPendingApprovalsStore.getState().settle({ sessionId })
        emitAgentMutation({ kind: 'approvals-cancelled', sessionId })
      })
    )
  },

  requestOpenModelPicker: () => {
    set((s) => ({ modelPickerOpenRequest: s.modelPickerOpenRequest + 1 }))
  },

  clearModelSwitchNotice: () => {
    set({ modelSwitchNotice: null })
  },
  showModelFallbackNotice: (fallback) => {
    if (!fallback) return
    const nextNoticeId = ++modelSwitchNoticeSeq
    set({
      modelSwitchNotice: {
        text: `${fallback.fromModelName} 已不可用，已切换到 ${fallback.toModelName}`,
        id: nextNoticeId
      }
    })
    setTimeout(() => {
      if (get().modelSwitchNotice?.id === nextNoticeId) {
        set({ modelSwitchNotice: null })
      }
    }, 4500)
  },
  cancelQueuedMessage: async (kind, index) => {
    const sessionId = get().currentSessionId
    if (!sessionId) return
    try {
      const res = await getAgentApi().agentCancelQueued(sessionId, kind, index)
      if (!res.success || !res.data?.cancelled) return
      const cancelledText = res.data.text ?? ''
      const recoveredImages = toQueuedImages(res.data.images) ?? []
      if (!cancelledText && recoveredImages.length === 0) return
      set((s) => {
        if (s.currentSessionId !== sessionId) return s
        return {
          ...(recoveredImages.length > 0
            ? { imageAttachments: [...s.imageAttachments, ...recoveredImages] }
            : {}),
          ...(cancelledText
            ? {
                composerInput: s.composerInput
                  ? `${s.composerInput}\n\n${cancelledText}`
                  : cancelledText
              }
            : {})
        }
      })
    } catch (err) {
      console.warn('[agentSessionStore] cancelQueuedMessage error:', err)
    }
  },

  /**
   * Rewind the conversation by one step: the leaf moves to the parent of the
   * most recent user message, that prompt text goes back into the composer,
   * and the local timeline is trimmed so the abandoned branch is no longer
   * shown. When the abandoned turn produced file changes, the caller passes
   * `revertFiles: true` to roll them back through the same validated revert
   * path as the changed-files card; a failed revert aborts the whole rewind
   * so conversation and file state never disagree about what happened.
   */
  rewindLastUserMessage: async (options?: { revertFiles?: boolean }) => {
    const sessionId = get().currentSessionId
    if (!sessionId || get().runningSessionIds.has(sessionId)) {
      return { ok: false, error: '任务正在运行，无法撤回' }
    }
    try {
      const res = await getAgentApi().agentRewind(sessionId, undefined, options?.revertFiles)
      if (!res.success || !res.data) {
        console.warn('[agentSessionStore] rewind failed:', res.error)
        return { ok: false, error: res.error || '撤回失败' }
      }
      const editorText = res.data.editorText ?? ''
      // 撤回消息携带的图片附件随文本一并交还输入框，
      // 与 cancelQueuedMessage 的恢复语义保持一致。
      const recoveredImages = toQueuedImages(res.data.images) ?? []
      // Trim the local timeline back to just before the last user message so
      // the abandoned branch (user prompt + assistant reply + tool calls) is
      // no longer rendered. The entries stay in the session file.
      set((s) => {
        const msgs = [...s.messages]
        let cut = -1
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i].role === 'user') {
            cut = i
            break
          }
        }
        const nextMessages = cut >= 0 ? msgs.slice(0, cut) : msgs
        const remainingRenderable = nextMessages.filter(
          (m) => m.role === 'user' || m.role === 'assistant'
        ).length
        const nextForkOrigin =
          s.forkOrigin && s.forkOrigin.inheritedMessageCount !== undefined
            ? {
                ...s.forkOrigin,
                inheritedMessageCount: Math.min(s.forkOrigin.inheritedMessageCount, remainingRenderable)
              }
            : s.forkOrigin
        return {
          messages: nextMessages,
          forkOrigin: nextForkOrigin,
          composerInput: editorText,
          ...(recoveredImages.length > 0
            ? { imageAttachments: [...s.imageAttachments, ...recoveredImages] }
            : {}),
          pendingApprovals: []
        }
      })
      void get().fetchSessionStatus(sessionId)
      void get().fetchFileChanges(sessionId)
      return { ok: true }
    } catch (err) {
      console.warn('[agentSessionStore] rewind error:', err)
      return { ok: false, error: err instanceof Error ? err.message : '撤回失败' }
    }
  },

  /**
   * Fork the current session at its latest position: the full conversation
   * (including the selected turn's assistant reply) is copied into a new
   * session file, the UI switches to it, and the original stays in history.
   */
  forkSession: async () => {
    const sessionId = get().currentSessionId
    if (!sessionId || get().runningSessionIds.has(sessionId)) return false
    try {
      const res = await getAgentApi().agentForkSession(sessionId)
      if (!res.success || !res.data) {
        console.warn('[agentSessionStore] fork failed:', res.error)
        return false
      }
      const ok = await get().resumeSession(res.data.sessionId)
      if (!ok) return false
      if (res.data.forkOrigin) {
        set({ forkOrigin: res.data.forkOrigin })
      }
      void get().fetchSessions()
      emitAgentMutation({ kind: 'sessions-changed' })
      return true
    } catch (err) {
      console.warn('[agentSessionStore] fork error:', err)
      return false
    }
  },

  copyText: async (text: string) => {
    if (!text) return false
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch (err) {
      console.warn('[agentSessionStore] copy failed:', err)
      return false
    }
  },

  resolveApproval: async (requestId, decision, pattern) => {
    try {
      await getAgentApi().agentResolveApproval(requestId, decision, pattern)
      const resolved = get().pendingApprovals.find((r) => r.requestId === requestId)
      set((s) => ({
        pendingApprovals: s.pendingApprovals.filter((r) => r.requestId !== requestId)
      }))
      useGlobalPendingApprovalsStore.getState().settle({ requestId })
      emitAgentMutation({ kind: 'approval-resolved', requestId, sessionId: resolved?.sessionId })
    } catch (err) {
      console.error('[agentSessionStore] resolveApproval error:', err)
    }
  },

  fetchProviders: async () => {
    try {
      const api = getAgentApi()
      const [provRes, activeRes] = await Promise.all([
        api.agentListProviders(),
        api.agentGetActiveModel()
      ])
      if (provRes.success && provRes.data) {
        set({ providers: provRes.data })
      }
      if (activeRes.success && activeRes.data) {
        set({
          activeModel: activeRes.data.modelId,
          activeProvider: activeRes.data.providerId
        })
      }
    } catch (err) {
      console.warn('[agentSessionStore] fetchProviders error:', err)
    }
  },

  fetchSkills: async (cwd, force = false) => {
    const key = normalizeWorkspaceKey(cwd)
    if (!force) {
      if (skillsFetchInFlight?.key === key) {
        return skillsFetchInFlight.promise
      }
      if (lastSkillsKey === key) {
        return
      }
    }
    const promise = (async () => {
      try {
        const res = await getAgentApi().agentListSkills(cwd)
        if (res.success && res.data) {
          lastSkillsKey = key
          set({ skills: res.data })
        }
      } catch (err) {
        console.warn('[agentSessionStore] fetchSkills error:', err)
      } finally {
        if (skillsFetchInFlight?.key === key) {
          skillsFetchInFlight = null
        }
      }
    })()
    skillsFetchInFlight = { key, promise }
    return promise
  },

  setCredential: async (providerId, cred) => {
    try {
      const res = await getAgentApi().agentSetCredential(providerId, cred)
      if (res.success) {
        await get().fetchProviders()
        void get().fetchSnapshot()
        emitAgentMutation({ kind: 'providers-changed' })
        return { ok: true }
      }
      return { ok: false, error: res.error || '保存 API Key 失败' }
    } catch (err) {
      console.error('[agentSessionStore] setCredential error:', err)
      return { ok: false, error: err instanceof Error ? err.message : '保存 API Key 失败' }
    }
  },

  deleteCredential: async (providerId) => {
    try {
      const res = await getAgentApi().agentDeleteCredential(providerId)
      if (res.success) {
        await get().fetchProviders()
        void get().fetchSnapshot()
        emitAgentMutation({ kind: 'providers-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] deleteCredential error:', err)
    }
    return false
  },

  setModel: async (model, provider) => {
    const sessionId = get().currentSessionId || ''
    try {
      const res = await getAgentApi().agentSetModel(sessionId, model, provider, instanceKey)
      if (res.success) {
        const appliedTiming = res.data?.appliedTiming
        const targetProvider = provider || get().activeProvider
        const providers = get().snapshot?.providers ?? []
        const foundModel = providers
          .find((p) => p.id === targetProvider)
          ?.models.find((m) => m.id === model)
        const modelLabel = foundModel?.name || model

        let noticeText: string | null = null
        if (appliedTiming === 'next_message') {
          noticeText = `已切换至 ${modelLabel}，将在下一条消息生效`
        }
        const nextNoticeId = noticeText ? ++modelSwitchNoticeSeq : 0

        set({
          activeModel: model,
          activeProvider: targetProvider,
          modelSwitchNotice: noticeText ? { text: noticeText, id: nextNoticeId } : null
        })
        if (noticeText) {
          setTimeout(() => {
            if (get().modelSwitchNotice?.id === nextNoticeId) {
              set({ modelSwitchNotice: null })
            }
          }, 4500)
        }
        void get().fetchSnapshot()
        void get().fetchSessionStatus()
        return { ok: true }
      }
      return { ok: false, error: res.error || '切换模型失败' }
    } catch (err) {
      console.error('[agentSessionStore] setModel error:', err)
      return { ok: false, error: err instanceof Error ? err.message : '切换模型失败' }
    }
  },

  fetchSnapshot: async (sessionId) => {
    const hasSnapshot = Boolean(get().snapshot && get().snapshot!.providers.length > 0)
    if (!hasSnapshot) {
      set({ snapshotLoading: true })
    }
    const requestedSessionId = sessionId ?? get().currentSessionId ?? ''
    try {
      const res = await getAgentApi().agentGetRuntimeSnapshot(requestedSessionId, instanceKey)
      if (res.success && res.data) {
        const snapshotData = res.data
        set((s) => {
          const activeSessionId = s.currentSessionId ?? ''
          const sameSession = activeSessionId === requestedSessionId
          return {
            snapshot: sameSession
              ? sanitizeSnapshotForSession(snapshotData, s.currentSessionId)
              : { ...snapshotData, context: null, stats: null },
            ...(sameSession
              ? {
                  activeModel: snapshotData.active.modelId,
                  activeProvider: snapshotData.active.providerId,
                  ...(s.currentSessionId && s.sessionStatus
                    ? { sessionStatus: { ...s.sessionStatus, active: snapshotData.active } }
                    : {})
                }
              : {}),
            ...(s.snapshotLoading ? { snapshotLoading: false } : {})
          }
        })
        if ((get().currentSessionId ?? '') === requestedSessionId && snapshotData.modelFallback) {
          get().showModelFallbackNotice(snapshotData.modelFallback)
        }
      } else if (get().snapshotLoading) {
        set({ snapshotLoading: false })
      }
    } catch (err) {
      console.warn('[agentSessionStore] fetchSnapshot error:', err)
      if (get().snapshotLoading) {
        set({ snapshotLoading: false })
      }
    }
  },

  fetchSessionStatus: async (sessionId) => {
    const requestedSessionId = sessionId ?? get().currentSessionId
    if (!requestedSessionId) {
      set({ sessionStatus: null })
      return
    }
    try {
      const res = await getAgentApi().agentGetSessionStatus(requestedSessionId, instanceKey)
      if (res.success && get().currentSessionId === requestedSessionId) {
        const status = res.data ?? null
        set({
          sessionStatus: status,
          isCompacting: status?.compaction?.isCompacting ?? false,
          ...(status?.active
            ? {
                activeModel: status.active.modelId,
                activeProvider: status.active.providerId
              }
            : {})
        })
        if (res.data?.modelFallback) get().showModelFallbackNotice(res.data.modelFallback)
      }
    } catch (err) {
      console.warn('[agentSessionStore] fetchSessionStatus error:', err)
    }
  },

  setThinkingLevel: async (level) => {
    const sessionId = get().currentSessionId ?? ''
    try {
      const res = await getAgentApi().agentSetThinkingLevel(sessionId, level, instanceKey)
      if (res.success && res.data) {
        set((s) => ({
          sessionStatus:
            s.currentSessionId === (sessionId || null) && s.sessionStatus
              ? { ...s.sessionStatus, active: res.data as AgentActiveModel }
              : s.sessionStatus
        }))
        void get().fetchSnapshot()
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] setThinkingLevel error:', err)
    }
    return false
  },

  compact: async (instructions) => {
    const sessionId = get().currentSessionId
    if (!sessionId) return false
    if (!hasSelectableModel(get())) {
      get().requestOpenModelPicker()
      void get().fetchSnapshot()
      return false
    }
    try {
      const res = await getAgentApi().agentCompact(sessionId, instructions)
      if (res.success) {
        void get().fetchSessionStatus(sessionId)
        return true
      }
      if (isNoAvailableModelError(res.error)) {
        get().requestOpenModelPicker()
        void get().fetchSnapshot()
      }
    } catch (err) {
      console.error('[agentSessionStore] compact error:', err)
    }
    return false
  },

  setAutoCompaction: async (enabled) => {
    const sessionId = get().currentSessionId
    if (!sessionId) return false
    try {
      const res = await getAgentApi().agentSetAutoCompaction(sessionId, enabled)
      if (res.success) {
        if (res.data) {
          set({
            sessionStatus: res.data,
            activeModel: res.data.active.modelId,
            activeProvider: res.data.active.providerId
          })
        }
        else void get().fetchSessionStatus(sessionId)
        if (res.data?.modelFallback) get().showModelFallbackNotice(res.data.modelFallback)
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] setAutoCompaction error:', err)
    }
    return false
  },

  loginProvider: async (providerId, type) => {
    try {
      const res = await getAgentApi().agentLoginProvider(providerId, type)
      if (res.success && res.data) {
        set((s) => ({ authOperations: { ...s.authOperations, [res.data!.id]: res.data! } }))
        return res.data
      }
      if (res.error) {
        const failed: AgentAuthOperation = {
          id: `error:${providerId}`,
          providerId,
          providerName: providerId,
          type,
          status: 'error',
          events: [],
          error: res.error
        }
        set((s) => ({ authOperations: { ...s.authOperations, [failed.id]: failed } }))
        return failed
      }
    } catch (err) {
      console.error('[agentSessionStore] loginProvider error:', err)
    }
    return null
  },

  respondProviderAuth: async (operationId, value) => {
    try {
      const res = await getAgentApi().agentRespondProviderAuth(operationId, value)
      if (res.success && res.data) {
        set((s) => ({ authOperations: { ...s.authOperations, [res.data!.id]: res.data! } }))
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] respondProviderAuth error:', err)
    }
    return false
  },

  cancelProviderAuth: async (operationId) => {
    try {
      const res = await getAgentApi().agentCancelProviderAuth(operationId)
      if (res.success && res.data) {
        set((s) => ({ authOperations: { ...s.authOperations, [res.data!.id]: res.data! } }))
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] cancelProviderAuth error:', err)
    }
    return false
  },

  logoutProvider: async (providerId) => {
    try {
      const res = await getAgentApi().agentLogoutProvider(providerId)
      if (res.success && res.data) {
        const snapshot = res.data
        set((s) => ({ snapshot: sanitizeSnapshotForSession(snapshot, s.currentSessionId) }))
        void get().fetchSnapshot()
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] logoutProvider error:', err)
    }
    return false
  },

  refreshProviderModels: async (providerId) => {
    try {
      const res = await getAgentApi().agentRefreshProviderModels(providerId)
      if (res.success && res.data) {
        // 目录刷新返回的是被动快照（active 为空），不能整份覆盖，否则会清掉
        // 当前会话的 active 模型；只更新目录相关字段，active 由后续快照补齐。
        const catalog = res.data
        set((s) =>
          s.snapshot
            ? {
                snapshot: {
                  ...s.snapshot,
                  providers: catalog.providers,
                  favorites: catalog.favorites,
                  recent: catalog.recent
                }
              }
            : s
        )
        void get().fetchSnapshot()
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] refreshProviderModels error:', err)
    }
    return false
  },

  ensureProviderModelsFresh: async (providerId) => {
    try {
      const res = await getAgentApi().agentRefreshProviderModels(providerId, { mode: 'stale' })
      return Boolean(res.success)
    } catch {
      return false
    }
  },

  setProviderBaseUrl: async (providerId, baseUrl) => {
    try {
      const res = await getAgentApi().agentSetProviderBaseUrl?.(providerId, baseUrl)
      if (res?.success && res.data) {
        const snapshot = res.data
        set((s) => ({ snapshot: sanitizeSnapshotForSession(snapshot, s.currentSessionId) }))
        emitAgentMutation({ kind: 'providers-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] setProviderBaseUrl error:', err)
    }
    return false
  },

  setProviderDisabled: async (providerId, disabled) => {
    try {
      const res = await getAgentApi().agentSetProviderDisabled?.(providerId, disabled)
      if (res?.success && res.data) {
        const snapshot = res.data
        set((s) => ({ snapshot: sanitizeSnapshotForSession(snapshot, s.currentSessionId) }))
        void get().fetchSnapshot()
        emitAgentMutation({ kind: 'providers-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] setProviderDisabled error:', err)
    }
    return false
  },

  setModelFavorite: async (providerId, modelId, favored) => {
    try {
      const res = await getAgentApi().agentSetModelFavorite?.(providerId, modelId, favored)
      if (res?.success && res.data) {
        const snapshot = res.data
        set((s) => ({ snapshot: sanitizeSnapshotForSession(snapshot, s.currentSessionId) }))
        emitAgentMutation({ kind: 'providers-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] setModelFavorite error:', err)
    }
    return false
  },

  removeRecentModels: async (items) => {
    try {
      const res = await getAgentApi().agentRemoveRecentModels?.(items)
      if (res?.success && res.data) {
        const snapshot = res.data
        set((s) => ({ snapshot: sanitizeSnapshotForSession(snapshot, s.currentSessionId) }))
        emitAgentMutation({ kind: 'providers-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] removeRecentModels error:', err)
    }
    return false
  },

  fetchProviderQuotas: async (force = false) => {
    set({ quotasLoading: true })
    try {
      const res = await getAgentApi().agentGetProviderQuotas?.({ force })
      if (res?.success && res.data) {
        const nextQuotas = res.data
        if (!isQuotaMapEqual(get().providerQuotas, nextQuotas)) {
          set({ providerQuotas: nextQuotas })
        }
      }
    } catch (err) {
      console.error('[agentSessionStore] fetchProviderQuotas error:', err)
    } finally {
      set({ quotasLoading: false })
    }
  },

  refreshProviderQuota: async (providerId) => {
    try {
      const res = await getAgentApi().agentRefreshProviderQuota?.(providerId)
      if (res?.success && res.data) {
        set((s) => ({
          providerQuotas: { ...s.providerQuotas, [providerId]: res.data! }
        }))
      }
    } catch (err) {
      console.error('[agentSessionStore] refreshProviderQuota error:', err)
    }
  },

  fetchModelConnectivity: async () => {
    try {
      const res = await getAgentApi().agentGetModelConnectivity?.()
      if (res?.success && res.data) {
        set({
          modelConnectivity: res.data.results ?? {},
          connectivityRun: res.data.activeRun ?? null
        })
      }
    } catch (err) {
      console.error('[agentSessionStore] fetchModelConnectivity error:', err)
    }
  },

  testModelConnectivity: async (targets) => {
    try {
      const res = await getAgentApi().agentTestModelConnectivity?.(targets)
      if (res?.success && res.data) {
        if (targets.length > 1 && res.data.running) {
          set({ connectivityRun: res.data })
        }
        return res.data
      }
    } catch (err) {
      console.error('[agentSessionStore] testModelConnectivity error:', err)
    }
    return null
  },

  cancelModelConnectivity: async (runId) => {
    try {
      await getAgentApi().agentCancelModelConnectivity?.(runId)
    } catch (err) {
      console.error('[agentSessionStore] cancelModelConnectivity error:', err)
    }
  },

  clearModelConnectivity: async (providerId) => {
    try {
      await getAgentApi().agentClearModelConnectivity?.(providerId)
    } catch (err) {
      console.error('[agentSessionStore] clearModelConnectivity error:', err)
    }
  },

  openAgentSettings: () => {
    useAgentSettingsDialogStore.getState().open()
  },

  fetchConfig: async () => {
    try {
      const res = await getAgentApi().agentGetConfig()
      if (res.success && res.data) {
        set({ agentConfig: res.data })
      }
    } catch (err) {
      console.warn('[agentSessionStore] fetchConfig error:', err)
    }
  },

  setSkillDirs: async (dirs) => {
    try {
      const res = await getAgentApi().agentSetSkillDirs(dirs)
      if (res.success) {
        lastSkillsKey = undefined
        await get().fetchConfig()
        const ws = get().getWorkspacePath()
        if (ws) void get().fetchSkills(ws, true)
        emitAgentMutation({ kind: 'config-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] setSkillDirs error:', err)
    }
    return false
  },

  addAllowlist: async (tool, pattern) => {
    try {
      const res = await getAgentApi().agentAllowlistAdd(tool, pattern)
      if (res.success) {
        lastSkillsKey = undefined
        await get().fetchConfig()
        const ws = get().getWorkspacePath()
        if (ws) void get().fetchSkills(ws, true)
        emitAgentMutation({ kind: 'config-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] addAllowlist error:', err)
    }
    return false
  },

  setSkillEnabled: async (name, enabled) => {
    try {
      const res = await getAgentApi().agentSetSkillEnabled(name, enabled)
      if (res.success) {
        lastSkillsKey = undefined
        await get().fetchConfig()
        const ws = get().getWorkspacePath()
        if (ws) await get().fetchSkills(ws, true)
        emitAgentMutation({ kind: 'config-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] setSkillEnabled error:', err)
    }
    return false
  },

  removeAllowlist: async (id) => {
    try {
      const res = await getAgentApi().agentAllowlistRemove(id)
      if (res.success) {
        lastSkillsKey = undefined
        await get().fetchConfig()
        const ws = get().getWorkspacePath()
        if (ws) void get().fetchSkills(ws, true)
        emitAgentMutation({ kind: 'config-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] removeAllowlist error:', err)
    }
    return false
  },

  handleAgentEvent: (sessionId, event) => {
    const currentSessionId = get().currentSessionId

    switch (event.type) {
      case 'session_info_changed': {
        // pi 在 setSessionName 后广播；保持历史列表标题与会话名一致。
        const name = typeof event.name === 'string' ? event.name.trim() : ''
        if (!name) return
        const title = name.slice(0, 48)
        set((s) => ({
          sessions: s.sessions.map((item) =>
            item.id === sessionId ? { ...item, title, name } : item
          )
        }))
        return
      }
      case 'agent_start': {
        const hadSessionInList = get().sessions.some((item) => item.id === sessionId)
        set((s) => {
          const next = new Set(s.runningSessionIds)
          next.add(sessionId)
          const retrying = { ...s.retryingBySession }
          delete retrying[sessionId]
          return {
            runningSessionIds: next,
            isRunning: sessionId === currentSessionId ? true : s.isRunning,
            retryingBySession: retrying,
            // 历史菜单的 isRunning 标注随事件即时更新，不依赖下一次 fetchSessions。
            sessions: s.sessions.some((item) => item.id === sessionId)
              ? s.sessions.map((item) =>
                  item.id === sessionId ? { ...item, isRunning: true } : item
                )
              : s.sessions
          }
        })
        if (!hadSessionInList) {
          void get().fetchSessions()
        }
        return
      }
      case 'agent_end': {
        if (event.willRetry) {
          void get().fetchSessions()
          return
        }
        pendingDrainedDeliveries.delete(sessionId)
        const hasInFlightPrompt = (inFlightQueuedPromptCount.get(sessionId) ?? 0) > 0
        set((s) => {
          const next = new Set(s.runningSessionIds)
          next.delete(sessionId)
          const retrying = { ...s.retryingBySession }
          delete retrying[sessionId]
          // 用户 query → 整轮 run 结束的耗时，记到最后一条 assistant 消息上
          let turnDurationMs: number | undefined
          if (sessionId === currentSessionId) {
            for (let i = s.messages.length - 1; i >= 0; i--) {
              const m = s.messages[i]
              if (m.role === 'user' && m.timestamp) {
                turnDurationMs = Date.now() - m.timestamp
                break
              }
            }
          }
          return {
            runningSessionIds: next,
            isRunning: sessionId === currentSessionId ? false : s.isRunning,
            retryingBySession: retrying,
            // Belt-and-suspenders: pi should have emitted queue_update([]) when
            // draining, but clear any stale chips in case it didn't (abort /
            // clearQueue paths don't always emit one).
            queuedSteering: (() => {
              const q = { ...s.queuedSteering }
              delete q[sessionId]
              return q
            })(),
            queuedFollowUp: (() => {
              const q = { ...s.queuedFollowUp }
              delete q[sessionId]
              return q
            })(),
            optimisticQueued: hasInFlightPrompt || s.isCompacting
              ? s.optimisticQueued
              : (() => {
                  const q = { ...s.optimisticQueued }
                  delete q[sessionId]
                  return q
                })(),
            workspaceLeases: (() => {
              const q = { ...s.workspaceLeases }
              delete q[sessionId]
              return q
            })(),
            sessions: s.sessions.map((item) =>
              item.id === sessionId ? { ...item, isRunning: false } : item
            ),
            // only touch the visible transcript when the event is for the
            // session currently on screen
            messages:
              sessionId === currentSessionId
                ? finalizeActiveAssistant(
                    s.messages,
                    (m) => {
                      if (event.error) {
                        return {
                          // 同步失败（No API key 等）：无论此前是占位 running 还是续跑前的
                          // aborted/error，都必须把真实错误透传给渲染层，绝不静默吞错。
                          ...m,
                          status: 'error' as const,
                          error: describeAgentError(event.error)
                        }
                      }
                      if (m.status !== 'aborted' && m.status !== 'error') {
                        return { ...m, status: 'complete' as const, turnDurationMs }
                      }
                      return m
                    },
                    event.error ? describeAgentError(event.error) : undefined
                  )
                : s.messages
          }
        })
        void get().fetchSessions()
        if (sessionId === currentSessionId) {
          void get().fetchSnapshot()
          void get().fetchFileChanges(sessionId)
        }
        return
      }
      case 'auto_retry_start': {
        set((s) => {
          const next = new Set(s.runningSessionIds)
          next.add(sessionId)
          return {
            runningSessionIds: next,
            isRunning: sessionId === currentSessionId ? true : s.isRunning,
            retryingBySession: {
              ...s.retryingBySession,
              [sessionId]: {
                attempt: event.attempt ?? 1,
                maxAttempts: event.maxAttempts ?? 3,
                delayMs: event.delayMs ?? 2000,
                errorMessage: event.errorMessage,
                startedAt: Date.now()
              }
            },
            sessions: s.sessions.some((item) => item.id === sessionId)
              ? s.sessions.map((item) =>
                  item.id === sessionId ? { ...item, isRunning: true } : item
                )
              : s.sessions
          }
        })
        return
      }
      case 'auto_retry_end': {
        set((s) => {
          const retrying = { ...s.retryingBySession }
          delete retrying[sessionId]
          if (event.success !== false) {
            return { retryingBySession: retrying }
          }
          const next = new Set(s.runningSessionIds)
          next.delete(sessionId)
          return {
            runningSessionIds: next,
            isRunning: sessionId === currentSessionId ? false : s.isRunning,
            retryingBySession: retrying,
            sessions: s.sessions.map((item) =>
              item.id === sessionId ? { ...item, isRunning: false } : item
            ),
            messages:
              sessionId === currentSessionId
                ? finalizeActiveAssistant(
                    s.messages,
                    (m) =>
                      m.status === 'running'
                        ? {
                            ...m,
                            status: event.finalError ? 'error' : 'complete',
                            ...(event.finalError ? { error: describeAgentError(event.finalError) } : {})
                          }
                        : m,
                    event.finalError ? describeAgentError(event.finalError) : undefined
                  )
                : s.messages
          }
        })
        if (event.success === false) {
          void get().fetchSessions()
        }
        return
      }
      case 'agent_settled': {
        // agent_settled 是 run + 自动重试 + 压缩全部收尾后的唯一权威终局边界；
        // 必须放在跨会话全局分支，防止重试期间切走会话或异常早退时 runningSessionIds 永久残留。
        pendingDrainedDeliveries.delete(sessionId)
        const hasInFlightPrompt = (inFlightQueuedPromptCount.get(sessionId) ?? 0) > 0
        // 未读清除不在事件层做即时回报：实例 store 无法感知面板可见性（隐藏/遮挡
        // 面板的 handleAgentEvent 同样会跑到这里），否则被遮挡的会话会被误报已读。
        // 统一由 AgentCard 的「可见且聚焦」effect 消费 unread 投影后回报——
        // 覆盖 settle 即看、最小化后恢复、中途切回等全部路径；aborted 主进程本就不打标。
        set((s) => {
          const next = new Set(s.runningSessionIds)
          next.delete(sessionId)
          const retrying = { ...s.retryingBySession }
          delete retrying[sessionId]
          const steering = { ...s.queuedSteering }
          const followUp = { ...s.queuedFollowUp }
          const leases = { ...s.workspaceLeases }
          delete steering[sessionId]
          delete followUp[sessionId]
          delete leases[sessionId]
          const opt = hasInFlightPrompt || s.isCompacting ? s.optimisticQueued : (() => {
            const q = { ...s.optimisticQueued }
            delete q[sessionId]
            return q
          })()
          return {
            runningSessionIds: next,
            isRunning: sessionId === currentSessionId ? false : s.isRunning,
            retryingBySession: retrying,
            queuedSteering: steering,
            queuedFollowUp: followUp,
            optimisticQueued: opt,
            workspaceLeases: leases,
            sessions: s.sessions.map((item) =>
              item.id === sessionId ? { ...item, isRunning: false } : item
            ),
            messages:
              sessionId === currentSessionId
                ? finalizeActiveAssistant(s.messages, (m) =>
                    m.status === 'running'
                      ? { ...m, status: event.aborted ? 'aborted' : 'complete' }
                      : m
                  )
                : s.messages
          }
        })
        void get().fetchSessions()
        if (sessionId === currentSessionId) {
          void get().fetchSnapshot()
          void get().fetchFileChanges(sessionId)
        }
        return
      }
      case 'queue_update': {
        const steeringTexts = event.steering ?? []
        const followUpTexts = event.followUp ?? []
        const nextSteer: AgentQueuedMessage[] = steeringTexts.map((text, i) => ({
          text,
          images: toQueuedImages(event.steeringImages?.[i])
        }))
        const nextFollowUp: AgentQueuedMessage[] = followUpTexts.map((text, i) => ({
          text,
          images: toQueuedImages(event.followUpImages?.[i])
        }))
        set((s) => {
          const prevTotal =
            (s.queuedSteering[sessionId]?.length ?? 0) + (s.queuedFollowUp[sessionId]?.length ?? 0)
          const nextTotal = nextSteer.length + nextFollowUp.length
          let nextOptimistic = s.optimisticQueued
          if (nextTotal > prevTotal) {
            const shiftCount = nextTotal - prevTotal
            const curOpt = s.optimisticQueued[sessionId]
            if (curOpt && curOpt.length > 0) {
              const remaining = curOpt.slice(shiftCount)
              nextOptimistic = { ...s.optimisticQueued }
              if (remaining.length > 0) nextOptimistic[sessionId] = remaining
              else delete nextOptimistic[sessionId]
            }
          } else if (nextTotal < prevTotal && event.reason !== 'cancelled') {
            pendingDrainedDeliveries.set(
              sessionId,
              (pendingDrainedDeliveries.get(sessionId) ?? 0) + (prevTotal - nextTotal)
            )
          }
          return {
            queuedSteering: { ...s.queuedSteering, [sessionId]: nextSteer },
            queuedFollowUp: { ...s.queuedFollowUp, [sessionId]: nextFollowUp },
            optimisticQueued: nextOptimistic
          }
        })
        return
      }
    }

    // Events below only render into the visible transcript; drop them for
    // sessions that aren't currently on screen.
    if (sessionId !== currentSessionId) {
      return
    }

    switch (event.type) {
      case 'queue_cleared': {
        // Abort-time: undelivered queued messages come back so the user can
        // edit or resend. Put them into the composer (append, don't clobber).
        // 图片附件随事件按位带回（内核队列不保留图片，主进程影子队列找回），
        // 全部并入 imageAttachments 恢复原附件区——合并为单条输入框文本是
        // 既有取舍，图片粒度已无法逐条对应，但内容本身不丢失。
        pendingDrainedDeliveries.delete(sessionId)
        const texts = event.texts ?? []
        const recoveredImages = (event.images ?? []).flatMap((imgs) =>
          (imgs ?? []).map((img) => ({
            dataUrl: `data:${img.mimeType};base64,${img.data}`,
            mimeType: img.mimeType
          }))
        )
        set((s) => {
          const steering = { ...s.queuedSteering }
          const followUp = { ...s.queuedFollowUp }
          const opt = { ...s.optimisticQueued }
          delete steering[sessionId]
          delete followUp[sessionId]
          delete opt[sessionId]
          return {
            queuedSteering: steering,
            queuedFollowUp: followUp,
            optimisticQueued: opt,
            ...(recoveredImages.length > 0
              ? { imageAttachments: [...s.imageAttachments, ...recoveredImages] }
              : {}),
            ...(texts.length > 0
              ? {
                  composerInput: s.composerInput
                    ? `${s.composerInput}\n\n${texts.join('\n\n')}`
                    : texts.join('\n\n')
                }
              : {})
          }
        })
        return
      }
      case 'turn_start': {
        set((s) => {
          const last = s.messages[s.messages.length - 1]
          if (!last || last.role !== 'assistant') {
            return {
              messages: [
                ...s.messages,
                {
                  id: `msg_a_${Date.now()}`,
                  role: 'assistant',
                  content: [],
                  status: 'running',
                  createdAt: Date.now()
                }
              ]
            }
          }
          return s
        })
        break
      }
      case 'message_start': {
        // 用户消息真实投递进入回合：
        // - 空闲发送已有本地乐观气泡（_awaitingEcho）：仅清除标记；
        // - 运行中排队出队或打断式 steer 直发：此刻才作为正式蓝气泡落入 messages。
        if (event.message?.role === 'user') {
          set((s) => {
            const echoIdx = s.messages.findIndex((m) => m.role === 'user' && m._awaitingEcho)
            if (echoIdx >= 0) {
              const next = [...s.messages]
              next[echoIdx] = { ...next[echoIdx], _awaitingEcho: false }
              return { messages: next }
            }
            const drainedCount = pendingDrainedDeliveries.get(sessionId) ?? 0
            let nextOptimistic = s.optimisticQueued
            if (drainedCount > 0) {
              if (drainedCount === 1) pendingDrainedDeliveries.delete(sessionId)
              else pendingDrainedDeliveries.set(sessionId, drainedCount - 1)
            } else {
              const curOpt = s.optimisticQueued[sessionId]
              if (curOpt && curOpt.length > 0) {
                const remaining = curOpt.slice(1)
                nextOptimistic = { ...s.optimisticQueued }
                if (remaining.length > 0) nextOptimistic[sessionId] = remaining
                else delete nextOptimistic[sessionId]
              }
            }
            const msgTimestamp = event.message?.timestamp ?? Date.now()
            const deliveredMsg: AgentMessage = {
              id: event.message?.id || `msg_u_${Date.now()}`,
              role: 'user',
              content: convertPiContentParts(event.message?.content),
              status: 'complete',
              createdAt: msgTimestamp,
              timestamp: msgTimestamp
            }
            // 内核固定先发 turn_start 再发 message_start(user)，turn_start 会在
            // 末尾补一条空 running assistant 占位。用户消息必须落在该占位之前，
            // 否则渲染顺序变成「assistant 在前、user 在后」。
            const next = [...s.messages]
            const lastIdx = next.length - 1
            const tail = lastIdx >= 0 ? next[lastIdx] : undefined
            const insertAt =
              tail &&
              tail.role === 'assistant' &&
              tail.status === 'running' &&
              tail.content.length === 0
                ? lastIdx
                : next.length
            next.splice(insertAt, 0, deliveredMsg)
            return {
              messages: next,
              optimisticQueued: nextOptimistic
            }
          })
        }
        if (event.message?.role === 'assistant') {
          const newId = event.message.id || `msg_a_${Date.now()}`
          const msgTimestamp = event.message.timestamp ?? Date.now()
          set((s) => {
            const retrying = { ...s.retryingBySession }
            delete retrying[sessionId]
            // 严格定位：只能复用本回合（最后一个 user 之后）的空占位，
            // 越过 user 复用旧 assistant 会把本轮回答接到上一轮去。
            const lastAssistantIdx = findActiveAssistantIndex(s.messages)
            const last = lastAssistantIdx >= 0 ? s.messages[lastAssistantIdx] : undefined
            if (last && last.role === 'assistant' && last.content.length === 0) {
              const next = [...s.messages]
              next[lastAssistantIdx] = {
                ...last,
                id: newId,
                status: 'running' as const,
                error: undefined,
                timestamp: last.timestamp ?? msgTimestamp
              }
              return {
                retryingBySession: retrying,
                messages: next
              }
            }
            return {
              retryingBySession: retrying,
              messages: [
                ...s.messages,
                {
                  id: newId,
                  role: 'assistant',
                  content: [],
                  status: 'running',
                  createdAt: Date.now(),
                  timestamp: msgTimestamp
                }
              ]
            }
          })
        }
        break
      }
      case 'message_update': {
        if (event.message && event.message.content) {
          const parts = convertPiContentParts(event.message.content)
          const msgTimestamp = event.message.timestamp
          set((s) => {
            // 内核只对 assistant 推送 message_update，因此找不到本回合 assistant
            // 说明占位丢失（时间线被覆盖 / 压缩边界之后）：新建一条而不是回写上一轮，
            // 也不是静默丢弃——丢弃会让本轮回答在 UI 上彻底消失。
            const idx = findActiveAssistantIndex(s.messages)
            if (idx < 0) {
              return {
                messages: [
                  ...s.messages,
                  {
                    id: event.message?.id || `msg_a_${Date.now()}`,
                    role: 'assistant',
                    content: parts,
                    status: 'running' as const,
                    createdAt: Date.now(),
                    timestamp: msgTimestamp
                  }
                ]
              }
            }
            return {
              messages: updateActiveAssistantMessage(s.messages, (m) => ({
                ...m,
                content: mergeMessageParts(parts, m.content),
                timestamp: m.timestamp ?? msgTimestamp
              }))
            }
          })
        }
        break
      }
      case 'tool_execution_start': {
        const { toolCallId, toolName, args } = event
        if (!toolCallId) break
        set((s) => {
          const msgs = [...s.messages]
          // 工具事件紧随发起它的 assistant 消息（toolResult 不进渲染列表），
          // 因此严格定位不会丢归属；找不到说明占位缺失，在末尾新建。
          const lastAssistantIdx = findActiveAssistantIndex(msgs)
          let last = lastAssistantIdx >= 0 ? msgs[lastAssistantIdx] : undefined
          if (!last || last.role !== 'assistant') {
            last = {
              id: `msg_a_${Date.now()}`,
              role: 'assistant',
              content: [],
              status: 'running',
              createdAt: Date.now()
            }
            msgs.push(last)
          }
          const content = [...last.content]
          const existingIdx = content.findIndex(
            (p) => p.type === 'tool-call' && p.toolCallId === toolCallId
          )
          const toolPart: PiContentPart = {
            type: 'tool-call',
            toolCallId,
            toolName: toolName || '',
            args: args || {}
          }
          if (existingIdx >= 0) {
            content[existingIdx] = { ...content[existingIdx], ...toolPart }
          } else {
            content.push(toolPart)
          }
          // 收到 tool_execution_start 说明该消息的工具正在执行——无论此前
          // message_end 的形态如何，状态必须回到 running，防止"长任务（如
          // image_gen）运行中 UI 已显示完成"的假成功。
          if (lastAssistantIdx >= 0) msgs[lastAssistantIdx] = { ...last, content, status: 'running' }
          else msgs[msgs.length - 1] = { ...last, content, status: 'running' }
          return { messages: msgs }
        })
        break
      }
      case 'tool_execution_update': {
        const { toolCallId, partialResult } = event
        if (!toolCallId) break
        set((s) => {
          const msgs = [...s.messages]
          const lastAssistantIdx = findActiveAssistantIndex(msgs)
          if (lastAssistantIdx < 0) return s
          const last = msgs[lastAssistantIdx]
          const content = last.content.map((p) => {
            if (p.type === 'tool-call' && p.toolCallId === toolCallId) {
              // 中间流式快照只能进 partialResult：内核 bash/powershell 工具在
              // 进程刚 spawn 时就发一包空 update，若写入 result，渲染层
              // "result === undefined 即运行中"的判定会从启动瞬间就失效，
              // 长命令全程显示"已完成"（假成功）。
              return { ...p, partialResult }
            }
            return p
          })
          msgs[lastAssistantIdx] = { ...last, content }
          return { messages: msgs }
        })
        break
      }
      case 'tool_execution_end': {
        const { toolCallId, result, isError, durationMs } = event
        if (!toolCallId) break
        set((s) => {
          const msgs = [...s.messages]
          for (let i = msgs.length - 1; i >= 0; i--) {
            const m = msgs[i]
            if (m.role === 'assistant') {
              let found = false
              const content = m.content.map((p) => {
                if (p.type === 'tool-call' && p.toolCallId === toolCallId) {
                  found = true
                  return {
                    ...p,
                    result,
                    // 终态到达，中间快照失效：清掉 partialResult，
                    // 避免陈旧字段随 merge 长期挂在 part 上。
                    partialResult: undefined,
                    isError: Boolean(isError),
                    durationMs
                  }
                }
                return p
              })
              if (found) {
                // 该消息内所有 tool-call 都拿到 result 后，才把消息标 complete。
                // message_end 在工具执行开始前就会到达，不能作为完成信号。
                const allToolsDone = !hasUnresolvedToolCalls(content)
                msgs[i] = {
                  ...m,
                  content,
                  status: allToolsDone ? 'complete' : m.status
                }
                return { messages: msgs }
              }
            }
          }
          return s
        })
        break
      }
      case 'message_end': {
        set((s) => {
          // message_end 对 user/toolResult 也会触发：user 的 query 会污染上一条
          // assistant 首行，toolResult 的正文会覆盖 assistant 的 tool-call parts。
          if (event.message?.role !== 'assistant') return s
          const msgs = [...s.messages]
          const lastIdx = findActiveAssistantIndex(msgs)
          const msgTimestamp = event.message?.timestamp
          const stopReason = event.message?.stopReason
          const applyFinish = (target: AgentMessage): AgentMessage => ({
            ...target,
            timestamp: target.timestamp ?? msgTimestamp,
            provider: event.message?.provider ?? target.provider ?? s.activeProvider,
            model: event.message?.model ?? target.model ?? s.activeModel,
            ...(stopReason === 'error'
              ? {
                  status: 'error' as const,
                  error: describeAgentError(event.message?.errorMessage)
                }
              : stopReason === 'aborted'
                ? { status: 'aborted' as const }
                : !hasUnresolvedToolCalls(target.content)
                  ? { status: 'complete' as const }
                  : {})
          })
          if (lastIdx < 0) {
            // 本回合 assistant 占位缺失（时间线被覆盖 / 压缩边界之后）：新建一条，
            // 不能回写 user 之前的旧 assistant，也不能静默丢弃本轮回答。
            const incoming = event.message?.content
              ? convertPiContentParts(event.message.content)
              : []
            msgs.push(
              applyFinish({
                id: event.message?.id || `msg_a_${Date.now()}`,
                role: 'assistant',
                content: incoming,
                status: 'running' as const,
                createdAt: Date.now()
              })
            )
            return { messages: msgs }
          }
          {
            // pi 的 message_end 在 tool_execution_start 之前到达，其 message.content
            // 已含完整 toolCall blocks，但 message_update 的最后一次推送可能还没
            // 把它们 merge 进来。先补齐 tool-call parts，否则 content 里没有
            // tool-call 时 allToolsDone 会 vacuous true，消息被误标 complete。
            if (event.message?.content) {
              const incoming = convertPiContentParts(event.message.content)
              const merged = mergeMessageParts(incoming, msgs[lastIdx].content)
              msgs[lastIdx] = { ...msgs[lastIdx], content: merged }
            }
            // pi 在 tool_execution_start 之前就发 message_end——若消息里还有
            // 未完成 tool-call，保持 running，等 tool_execution_end 补齐。
            // stopReason 优先于工具完成判定：供应商连接失败（重试耗尽）时
            // pi 也会发 message_end，此时 content 为空、allToolsDone 为真，
            // 若不读 stopReason 错误消息会被误标 complete，UI 静默无提示。
            msgs[lastIdx] = applyFinish(msgs[lastIdx])
            return { messages: msgs }
          }
        })
        break
      }
      case 'turn_end': {
        // 一个 turn 包含 assistant 消息 + 其所有 toolResult；turn_end 到达
        // 时该 turn 的工具调用必然都已结束（个别丢失的 end 事件也在此兜底）。
        // 但兜底不能越过"还在等结果"的 tool-call：若 turn_end 因任何时序异常
        // 提前到达，未完成 tool-call 的消息必须保持 running，否则长任务
        // （image_gen/web_search）在运行中被误判完成。
        set((s) => {
          const msgs = [...s.messages]
          for (let i = msgs.length - 1; i >= 0; i--) {
            const m = msgs[i]
            if (m.role === 'system') continue
            if (m.role !== 'assistant') break
            if (m.status === 'running' && !hasUnresolvedToolCalls(m.content)) {
              msgs[i] = { ...m, status: 'complete' }
            }
          }
          return { messages: msgs }
        })
        break
      }
      case 'compaction_end': {
        const result = event.result as PiCompactionEventResult | undefined
        set((s) => {
          if (s.currentSessionId !== sessionId) return s
          if (!result) return { isCompacting: false }
          const resultTimestamp = Date.now()
          const stableSuffix = `${resultTimestamp}_${result.tokensBefore ?? 'unknown'}`
          const lastSystem = [...s.messages].reverse().find((m) => m.role === 'system' && m.systemKind === 'compaction')
          if (lastSystem && resultTimestamp - (lastSystem.timestamp ?? lastSystem.createdAt ?? 0) < 1000) {
            return { isCompacting: false }
          }
          // overflow 自动恢复会丢弃失败尝试并重试；该错误不是终局失败，
          // 压缩边界落位后必须去掉红色错误卡，否则恢复成功仍会永久残留一张
          // "失败"提示。若随后的重试再次失败，新 assistant 会单独标错。
          const shouldNormalizeRecoveryAttempt = event.reason === 'overflow' && event.willRetry === true
          const baseMessages = shouldNormalizeRecoveryAttempt
            ? updateLastAssistantMessage(s.messages, (m) =>
                m.status === 'error' || m.error
                  ? { ...m, status: 'complete' as const, error: undefined }
                  : m
              )
            : s.messages
          const completionMsg: AgentMessage = {
            id: `msg_sys_compaction_${stableSuffix}`,
            role: 'system',
            systemKind: 'compaction',
            content: [],
            status: 'complete',
            createdAt: resultTimestamp,
            timestamp: resultTimestamp
          }
          return {
            isCompacting: false,
            messages: [...baseMessages, completionMsg]
          }
        })
        void get().fetchSnapshot()
        break
      }
      case 'compaction_start':
        if (sessionId === currentSessionId) {
          set({ isCompacting: true })
        }
        break
      case 'thinking_level_changed': {
        void get().fetchSnapshot()
        break
      }
      default:
        break
    }
  },

  // ---- Worker（子 Agent）动作实现 ----

  handleWorkerChanged: (payload) => {
    // 归属在 dispatcher 已按 parentSessionId 路由；这里只做记录合并。
    const worker = payload.worker
    if (!worker || !worker.id) return
    // 二次归属校验：dispatcher 路由失败时会退化为"广播到全部实例"
    // （routeSessionStores 找不到归属实例时的兜底），此时本实例可能持有
    // 另一个会话的 currentSessionId——直接合并会把他人 Worker 写进本会话切片。
    // 严格相等：草稿态（currentSessionId 为 null）不接受任何 Worker 记录，
    // 否则上一个会话的后台 Worker 会随广播重新写回刚清空的切片。
    const currentSessionId = get().currentSessionId
    if (payload.parentSessionId !== currentSessionId) return
    set((s) => {
      if (payload.kind === 'removed') {
        if (!(worker.id in s.workers)) return s
        const next = { ...s.workers }
        delete next[worker.id]
        const events = { ...s.workerLiveEvents }
        delete events[worker.id]
        return { workers: next, workerLiveEvents: events }
      }
      return { workers: { ...s.workers, [worker.id]: worker } }
    })
    // 终态幽灵审批兜底清理：用户主动停止以外的终局路径（error/turn 耗尽/系统 abort）
    // 服务端解挂审批同样无推送——借 worker-changed 终态广播收敛本地副本。
    // 与用户停止路径（abortWorker 内的即时清理+跨实例广播）互补：这里是
    // 广播驱动的兜底，自然覆盖所有实例，无需重复 emit。
    const terminal = !isWorkerActive(worker)
    if (terminal && payload.kind !== 'removed') {
      useGlobalPendingApprovalsStore.getState().settle({ workerId: worker.id })
      set((s) => {
        const next = s.pendingApprovals.filter((r) => r.workerId !== worker.id)
        return next.length === s.pendingApprovals.length ? s : { pendingApprovals: next }
      })
    }
  },

  handleWorkerEvent: (workerId, event) => {
    // 事件镜像缓冲：供 TranscriptDrawer 实时渲染。运行在父会话名下的
    // worker 事件不影响父会话自身消息流，故在 dispatcher 处分流到这里。
    // 归属校验：dispatcher 路由失败时会广播到全部实例，事件携带的 workerMeta
    // 是唯一权威归属；与他会话不符的事件直接丢弃，避免缓冲里混入他人 Worker 过程。
    const currentSessionId = get().currentSessionId
    const parentSessionId = event.workerMeta?.parentSessionId
    if (currentSessionId === null) return
    if (parentSessionId && parentSessionId !== currentSessionId) return
    // 归属不明的兜底：只缓冲本会话切片里已登记的 Worker 事件。缓冲仅用于触发
    // transcript 重取（打开抽屉时本就全量拉取），丢弃未知 Worker 的早期事件无副作用。
    if (!(workerId in get().workers)) return
    // 缓冲 cap 防长会话内存膨胀——超出后丢弃中段（保留头尾，UI 可重新拉全量）。
    const CAP = 500
    set((s) => {
      const prev = s.workerLiveEvents[workerId]
      const next = prev ? [...prev, event] : [event]
      const trimmed =
        next.length > CAP
          ? [...next.slice(0, 50), ...next.slice(-(CAP - 50))]
          : next
      return { workerLiveEvents: { ...s.workerLiveEvents, [workerId]: trimmed } }
    })
  },

  fetchWorkers: async (sessionId) => {
    const targetId = sessionId ?? get().currentSessionId
    if (!targetId) return
    const api = getAgentApi() as unknown as {
      agentWorkerList?: (sid: string) => Promise<{ success: boolean; data?: WorkerRecord[]; error?: string }>
    }
    if (typeof api.agentWorkerList !== 'function') return
    try {
      const res = await api.agentWorkerList(targetId)
      // 会话守卫：异步返回期间用户可能已切换会话，迟到结果不得覆盖新会话状态。
      if (get().currentSessionId !== targetId) return
      if (!res.success || !res.data) return
      const byId: Record<string, WorkerRecord> = {}
      for (const rec of res.data) {
        if (rec && rec.id) byId[rec.id] = rec
      }
      set({ workers: byId })
    } catch {
      // 内核未接线（'worker service not wired'）等失败静默——worker 是增强能力，
      // 不应因缺少内核而干扰父会话正常使用。
    }
  },

  steerWorker: async (workerId, message) => {
    const api = getAgentApi() as unknown as {
      agentWorkerSteer?: (id: string, msg: string) => Promise<{ success: boolean; error?: string }>
    }
    if (typeof api.agentWorkerSteer !== 'function') return false
    try {
      const res = await api.agentWorkerSteer(workerId, message)
      return res.success === true
    } catch {
      return false
    }
  },

  abortWorker: async (workerId) => {
    const api = getAgentApi() as unknown as {
      agentWorkerAbort?: (id: string) => Promise<{ success: boolean; error?: string }>
    }
    if (typeof api.agentWorkerAbort !== 'function') return false
    try {
      const res = await api.agentWorkerAbort(workerId)
      if (res.success === true) {
        // 服务端 cancelPendingApprovalsForWorker 解挂无推送：本地按 workerId
        // 归因清掉该 worker 的幽灵审批卡（主流与抽屉镜像同源驱动，双边同步消失）。
        // 与 abort 的 approvals-cancelled 同模式，跨实例广播防对侧栏残留死卡。
        set((s) => {
          const next = s.pendingApprovals.filter((r) => r.workerId !== workerId)
          return next.length === s.pendingApprovals.length ? s : { pendingApprovals: next }
        })
        useGlobalPendingApprovalsStore.getState().settle({ workerId })
        emitAgentMutation({ kind: 'approvals-cancelled', workerId })
      }
      return res.success === true
    } catch {
      return false
    }
  },

  resumeWorker: async (workerId, prompt) => {
    const api = getAgentApi() as unknown as {
      agentWorkerResume?: (id: string, p: string) => Promise<{ success: boolean; error?: string }>
    }
    if (typeof api.agentWorkerResume !== 'function') return false
    try {
      const res = await api.agentWorkerResume(workerId, prompt)
      return res.success === true
    } catch {
      return false
    }
  },

  fetchWorkerTranscript: async (workerId) => {
    const api = getAgentApi() as unknown as {
      agentWorkerTranscript?: (id: string) => Promise<{ success: boolean; data?: unknown[]; error?: string }>
    }
    if (typeof api.agentWorkerTranscript !== 'function') return null
    try {
      const res = await api.agentWorkerTranscript(workerId)
      return res.success && res.data ? res.data : null
    } catch {
      return null
    }
  },

  workerDrawerId: null,
  openWorkerDrawer: (workerId) => {
    set({ workerDrawerId: workerId })
  },
  closeWorkerDrawer: () => {
    set({ workerDrawerId: null })
  },

  handleApprovalRequest: (request) => {
    set((s) => ({ pendingApprovals: upsertApprovalRequest(s.pendingApprovals, request) }))
  },

  handleWorkspaceLease: (payload) => {
    set((s) => {
      // acquired/agent_end 语义下清理排队提示；waiting 覆盖为最新状态。
      const next = { ...s.workspaceLeases }
      if (payload.status === 'waiting') {
        next[payload.sessionId] = payload
      } else {
        delete next[payload.sessionId]
      }
      return { workspaceLeases: next }
    })
  }
  }))
}

/**
 * 实例键：旧侧边栏为 'ai' | 'ai2'（保持既有调用方零改动），
 * 自由工作台 Agent 面板为 paneId（任意字符串）。
 */
export type AgentInstanceKey = string

type AgentMutationEvent =
  | { kind: 'sessions-changed' }
  | { kind: 'session-deleted'; sessionId: string }
  | { kind: 'session-renamed'; sessionId: string; title: string; name: string }
  | { kind: 'session-pinned'; sessionId: string; pinned: boolean }
  | { kind: 'approval-resolved'; requestId: string; sessionId?: string }
  /** workerId 归因：worker abort/终结时只清该 worker 的审批卡——
      worker 审批的 sessionId 是父会话 id，按会话过滤会误伤父会话自身待审批。 */
  | { kind: 'approvals-cancelled'; sessionId?: string; workerId?: string }
  | { kind: 'providers-changed' }
  | { kind: 'config-changed' }

const agentMutationListeners = new Set<(event: AgentMutationEvent) => void>()

/**
 * 跨实例失效广播：会话列表/审批/供应商等全局数据在各实例 store 中各自缓存，
 * 任一实例的写操作需要让其他实例刷新或修正自己的副本，否则删除、改名等
 * 操作在对侧栏永远不可见。事件同时回放到发起方（处理均幂等，属无害冗余）。
 */
function emitAgentMutation(event: AgentMutationEvent): void {
  for (const listener of agentMutationListeners) listener(event)
}

const agentSessionStores = new Map<AgentInstanceKey, StoreApi<AgentSessionState>>()

/** 规范化审批归属会话键：Worker 审批带 parentSessionId 时归入父会话，否则取 sessionId。 */
export function approvalSessionIdOf(req: AgentApprovalRequest): string {
  return (req as unknown as { parentSessionId?: string }).parentSessionId ?? req.sessionId
}

function matchesApprovalSettle(
  r: AgentApprovalRequest,
  event: Pick<AgentApprovalSettledEvent, 'requestId' | 'sessionId' | 'workerId'>
): boolean {
  if (event.requestId) return r.requestId === event.requestId
  if (event.workerId) return r.workerId === event.workerId
  if (event.sessionId) return approvalSessionIdOf(r) === event.sessionId
  return false
}

function normalizeApprovalList(requests: AgentApprovalRequest[]): AgentApprovalRequest[] {
  const dedup = new Map<string, AgentApprovalRequest>()
  for (const r of requests) {
    if (r?.requestId) dedup.set(r.requestId, r)
  }
  return [...dedup.values()].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
}

function upsertApprovalRequest(
  requests: AgentApprovalRequest[],
  request: AgentApprovalRequest
): AgentApprovalRequest[] {
  const index = requests.findIndex((item) => item.requestId === request.requestId)
  if (index < 0) return [...requests, request]
  const next = requests.slice()
  next[index] = request
  return next
}

interface GlobalPendingApprovalsState {
  items: AgentApprovalRequest[]
  replaceAll: (requests: AgentApprovalRequest[]) => void
  upsert: (request: AgentApprovalRequest) => void
  mergeForSession: (sessionId: string, requests: AgentApprovalRequest[]) => void
  settle: (event: Pick<AgentApprovalSettledEvent, 'requestId' | 'sessionId' | 'workerId'>) => void
}

/** 全局跨会话待审批镜像：驱动「后台待确认」横幅与历史会话列表第 4 状态。 */
export const useGlobalPendingApprovalsStore = create<GlobalPendingApprovalsState>((set) => ({
  items: [],
  replaceAll: (requests) => set({ items: normalizeApprovalList(requests) }),
  upsert: (request) =>
    set((s) => ({ items: normalizeApprovalList(upsertApprovalRequest(s.items, request)) })),
  mergeForSession: (sessionId, requests) =>
    set((s) => {
      const others = s.items.filter((r) => approvalSessionIdOf(r) !== sessionId)
      return { items: normalizeApprovalList([...others, ...requests]) }
    }),
  settle: (event) =>
    set((s) => {
      if (s.items.length === 0) return s
      const next = s.items.filter((r) => !matchesApprovalSettle(r, event))
      return next.length === s.items.length ? s : { items: next }
    })
}))

export async function refreshGlobalPendingApprovals(): Promise<void> {
  const api = getAgentApi()
  if (typeof api.agentGetPendingApprovals !== 'function') return
  try {
    const res = await api.agentGetPendingApprovals()
    if (!res.success || !Array.isArray(res.data)) return
    useGlobalPendingApprovalsStore.getState().replaceAll(res.data)
    const all = useGlobalPendingApprovalsStore.getState().items
    for (const store of agentSessionStores.values()) {
      const curId = store.getState().currentSessionId
      if (!curId) continue
      const matching = all.filter((r) => approvalSessionIdOf(r) === curId)
      store.setState((s) => {
        if (
          s.pendingApprovals.length === matching.length &&
          s.pendingApprovals.every((r, idx) => r.requestId === matching[idx]?.requestId)
        ) {
          return s
        }
        return { pendingApprovals: matching }
      })
    }
  } catch {
    // best-effort
  }
}

// ---------------------------------------------------------------------------
// sessionId → 实例归属簿记与中央 Dispatcher
// ---------------------------------------------------------------------------

/**
 * sessionId → 归属实例键。createSession/resumeSession/setSessionId 时登记；
 * 是审批请求、会话事件、写锁提示「精确派发到唯一实例」的路由依据。
 */
const sessionOwnership = new Map<string, AgentInstanceKey>()

/**
 * 未读会话 id 的最新权威快照（主进程 unread-changed 广播驱动，fetchSessions 校正）。
 * 蓝点数据不进实例 state——它是全局单例事实，实例只消费 sessions[].unread 投影。
 */
let latestUnreadIds = new Set<string>()

/**
 * 渲染层已回报「已读」的会话 id → 回报时刻。
 * fetchSessions 的在途旧快照（未读列表取自回报之前）会把已清除的未读复活，
 * 且主进程 clearUnread 对已清空的 id 早退、不再广播纠正——应用快照时按
 * 「回报时刻 >= 请求发起时刻」丢弃这些 id。
 */
const viewedReportedAt = new Map<string, number>()

/** viewedReportedAt 的保留窗口：超过此时长的记录不再影响任何在途快照。 */
const VIEWED_REPORT_TTL_MS = 5 * 60 * 1000

function pruneViewedReportedAt(now: number): void {
  for (const [id, at] of viewedReportedAt) {
    if (now - at > VIEWED_REPORT_TTL_MS) viewedReportedAt.delete(id)
  }
}

/** 主进程 conservative 标记后的渲染层回报：会话正在本窗口前台被查看时清除未读。 */
export function reportSessionViewed(sessionId: string): void {
  const api = getAgentApi()
  const now = Date.now()
  pruneViewedReportedAt(now)
  // 渲染层尚不知道该会话未读（无广播、无投影）时无事可做：既不记回报时刻，
  // 也不发 IPC——记了会让后续快照里真实存在的未读被误判为在途旧数据而丢弃。
  const knownUnread =
    latestUnreadIds.has(sessionId) ||
    [...agentSessionStores.values()].some((store) =>
      store.getState().sessions.some((item) => item.id === sessionId && item.unread)
    )
  if (!knownUnread) return
  viewedReportedAt.set(sessionId, now)
  latestUnreadIds = new Set([...latestUnreadIds].filter((id) => id !== sessionId))
  // 立即清掉所有实例的投影：主进程对已清空的 id 早退且不再广播，
  // 只改 latestUnreadIds 的话残留的 sessions[].unread 会让蓝点挂到下一次快照。
  for (const store of agentSessionStores.values()) {
    store.setState((s) => {
      if (!s.sessions.some((item) => item.id === sessionId && item.unread)) return s
      return {
        ...s,
        sessions: s.sessions.map((item) => (item.id === sessionId ? { ...item, unread: false } : item))
      }
    })
  }
  void api.agentClearUnreadSession?.(sessionId).catch(() => undefined)
}

function noteSessionOwnership(sessionId: string | null | undefined, instanceKey: AgentInstanceKey): void {
  if (!sessionId) return
  sessionOwnership.set(sessionId, instanceKey)
}

/**
 * 路由某个 sessionId 的目标实例集合：
 * 1. 归属表登记的实例优先（多实例理论上不共享同一 session，归属即唯一收件人）；
 * 2. 归属缺失时回退「当前正在查看/运行该会话」的实例；
 * 3. 完全没有线索时广播全部实例（幂等处理器过滤，保证绝不丢审批）。
 */
function routeSessionStores(sessionId: string): Array<StoreApi<AgentSessionState>> {
  const ownerKey = sessionOwnership.get(sessionId)
  const owner = ownerKey ? agentSessionStores.get(ownerKey) : undefined
  if (owner) return [owner]
  const viewing: Array<StoreApi<AgentSessionState>> = []
  for (const store of agentSessionStores.values()) {
    const s = store.getState()
    if (s.currentSessionId === sessionId || s.runningSessionIds.has(sessionId)) {
      viewing.push(store)
    }
  }
  if (viewing.length > 0) return viewing
  return [...agentSessionStores.values()]
}

/**
 * pin 协调：当前会话变更时 pin 新会话、unpin 旧会话。
 * 跨实例防护——同一片会话可能被另一挂载中的面板持有，
 * unpin 前必须确认没有其他 pinSessions 实例正以其为当前会话。
 */
function reconcilePinnedSessions(
  instanceKey: AgentInstanceKey,
  nextSessionId: string | null,
  prevSessionId: string | null
): void {
  const store = agentSessionStores.get(instanceKey)
  if (!store || !store.getState().pinSessions) return
  const api = getAgentApi()
  if (prevSessionId && prevSessionId !== nextSessionId) {
    let pinnedElsewhere = false
    for (const [key, other] of agentSessionStores) {
      if (key === instanceKey) continue
      const s = other.getState()
      if (s.pinSessions && s.currentSessionId === prevSessionId) {
        pinnedElsewhere = true
        break
      }
    }
    if (!pinnedElsewhere) {
      void api.agentPinSession?.(prevSessionId, false).catch(() => undefined)
    }
  }
  if (nextSessionId) {
    void api.agentPinSession?.(nextSessionId, true).catch(() => undefined)
  }
}

// ---------------------------------------------------------------------------
// 单中央 Dispatcher：全局唯一一套 window.api.onAgent* 订阅，
// 按 sessionId（或审批请求关联实例 ID）精确派发到对应实例 store。
// ---------------------------------------------------------------------------
let agentDispatcherTeardown: (() => void) | null = null

function ensureAgentDispatcher(): void {
  if (agentDispatcherTeardown) return
  const api = getAgentApi()
  const cleanups: Array<() => void> = []

  // 会话事件：按 sessionId 精确路由。事件处理内部本就有 currentSessionId 过滤，
  // 路由键来自归属簿记（替代旧版"每实例各自注册同一监听"的全量重复分发）。
  if (typeof api.onAgentEvent === 'function') {
    cleanups.push(
      api.onAgentEvent(({ sessionId, event }) => {
        // Worker 事件分流：归因字段存在的负载属于子会话活动，路由到父会话
        // 归属实例的 worker 切片，不进父会话自身消息流处理管道。
        const attribution = event as PiEventPayload & WorkerEventAttribution
        if (attribution && typeof attribution.workerId === 'string' && attribution.workerId) {
          for (const store of routeSessionStores(sessionId)) {
            store.getState().handleWorkerEvent(attribution.workerId, attribution)
          }
          return
        }
        const payload = event as PiEventPayload
        const targets = routeSessionStores(sessionId)
        for (const store of targets) {
          store.getState().handleAgentEvent(sessionId, payload)
        }
        // 多实例协同：仅同步其他面板实例的 sessions[].isRunning，不触碰其 runningSessionIds
        // （避免关闭副面板时 abortForClose 误杀其他面板正在跑的会话）。
        const runningDelta =
          payload.type === 'agent_start' || payload.type === 'auto_retry_start'
            ? true
            : (payload.type === 'agent_end' && !payload.willRetry) ||
                (payload.type === 'auto_retry_end' && payload.success === false) ||
                payload.type === 'agent_settled'
              ? false
              : null
        if (runningDelta !== null) {
          const targetSet = new Set(targets)
          for (const store of agentSessionStores.values()) {
            if (targetSet.has(store)) continue
            const hasEntry = store.getState().sessions.some((item) => item.id === sessionId)
            if (!hasEntry) {
              if (runningDelta) void store.getState().fetchSessions()
              continue
            }
            store.setState((s) => {
              let changed = false
              const sessions = s.sessions.map((item) => {
                if (item.id !== sessionId || Boolean(item.isRunning) === runningDelta) return item
                changed = true
                return { ...item, isRunning: runningDelta }
              })
              return changed ? { ...s, sessions } : s
            })
          }
        }
      })
    )
  }

  // Worker 注册表变更广播：按 parentSessionId 路由到父会话归属实例。
  const apiWithWorker = api as unknown as {
    onAgentWorkerChanged?: (cb: (payload: WorkerChangedPayload) => void) => () => void
  }
  if (typeof apiWithWorker.onAgentWorkerChanged === 'function') {
    cleanups.push(
      apiWithWorker.onAgentWorkerChanged((payload) => {
        if (!payload || typeof payload.parentSessionId !== 'string') return
        for (const store of routeSessionStores(payload.parentSessionId)) {
          store.getState().handleWorkerChanged(payload)
        }
      })
    )
  }

  // 未读会话集合变更（主进程唯一权威）：把最新快照投影进所有实例的 sessions 列表，
  // 历史弹窗按 sessions[].unread 渲染蓝点；列表未载的会话不受影响（下次 fetchSessions 校正）。
  if (typeof api.onAgentUnreadChanged === 'function') {
    cleanups.push(
      api.onAgentUnreadChanged(({ ids }) => {
        latestUnreadIds = new Set(ids)
        for (const store of agentSessionStores.values()) {
          store.setState((s) => {
            if (s.sessions.length === 0) return s
            let changed = false
            const sessions = s.sessions.map((item) => {
              const unread = latestUnreadIds.has(item.id)
              if (Boolean(item.unread) === unread) return item
              changed = true
              return { ...item, unread }
            })
            return changed ? { ...s, sessions } : s
          })
        }
      })
    )
  }

  // 审批请求：写入全局镜像，并仅推送给当前正在查看该会话的面板实例（杜绝串台到新建空白态或其他对话）。
  if (typeof api.onAgentApprovalRequest === 'function') {
    cleanups.push(
      api.onAgentApprovalRequest((request) => {
        const routeKey = approvalSessionIdOf(request)
        useGlobalPendingApprovalsStore.getState().upsert(request)
        for (const store of agentSessionStores.values()) {
          if (store.getState().currentSessionId === routeKey) {
            store.getState().handleApprovalRequest(request)
          }
        }
      })
    )
  }

  // 审批收尾（resolved / timeout / cancelled）：同步清理全局镜像与所有实例副本。
  if (typeof api.onAgentApprovalSettled === 'function') {
    cleanups.push(
      api.onAgentApprovalSettled((event) => {
        useGlobalPendingApprovalsStore.getState().settle(event)
        for (const store of agentSessionStores.values()) {
          store.setState((s) => {
            if (s.pendingApprovals.length === 0) return s
            const next = s.pendingApprovals.filter((r) => !matchesApprovalSettle(r, event))
            return next.length === s.pendingApprovals.length ? s : { pendingApprovals: next }
          })
        }
      })
    )
  }

  // 将写入等待状态路由到发出调用的会话所属实例。
  if (typeof api.onAgentWorkspaceLease === 'function') {
    cleanups.push(
      api.onAgentWorkspaceLease((payload) => {
        for (const store of routeSessionStores(payload.sessionId)) {
          store.getState().handleWorkspaceLease(payload)
        }
      })
    )
  }

  // 会话状态：归属路由 + 自过滤（旧逻辑同款 currentSessionId 校验）。
  if (typeof api.onAgentSessionStatus === 'function') {
    cleanups.push(
      api.onAgentSessionStatus(({ sessionId, status }) => {
        for (const store of routeSessionStores(sessionId)) {
          const state = store.getState()
          if (state.currentSessionId === sessionId) {
            store.setState({
              sessionStatus: status,
              isCompacting: status?.compaction?.isCompacting ?? false,
              ...(status?.active
                ? {
                    activeModel: status.active.modelId,
                    activeProvider: status.active.providerId
                  }
                : {})
            })
            if (status?.modelFallback) state.showModelFallbackNotice(status.modelFallback)
          }
        }
      })
    )
  }

  // 以下为真正的全局事件（供应商鉴权/运行时/额度），广播到全部实例保持同步。
  if (typeof api.onAgentProviderAuthChanged === 'function') {
    cleanups.push(
      api.onAgentProviderAuthChanged(({ operation }) => {
        for (const store of agentSessionStores.values()) {
          store.setState((s) => ({
            authOperations: { ...s.authOperations, [operation.id]: operation }
          }))
          if (operation.status === 'success') {
            void store.getState().fetchSnapshot()
          }
        }
      })
    )
  }

  if (typeof api.onAgentRuntimeChanged === 'function') {
    cleanups.push(
      api.onAgentRuntimeChanged(() => {
        for (const store of agentSessionStores.values()) {
          void store.getState().fetchSnapshot()
        }
      })
    )
  }

  if (typeof api.onAgentProviderQuotaUpdated === 'function') {
    cleanups.push(
      api.onAgentProviderQuotaUpdated(({ quota }) => {
        for (const store of agentSessionStores.values()) {
          if (isQuotaEqual(store.getState().providerQuotas[quota.providerId], quota)) continue
          store.setState((s) => ({
            providerQuotas: { ...s.providerQuotas, [quota.providerId]: quota }
          }))
        }
      })
    )
  }

  if (typeof api.onAgentModelConnectivityUpdated === 'function') {
    cleanups.push(
      api.onAgentModelConnectivityUpdated((event) => {
        for (const store of agentSessionStores.values()) {
          if (event.kind === 'item') {
            store.setState((s) => {
              const nextResults = { ...s.modelConnectivity }
              if (event.result) nextResults[event.key] = event.result
              else delete nextResults[event.key]
              return {
                modelConnectivity: nextResults,
                connectivityRun: event.activeRun
              }
            })
          } else if (event.kind === 'run') {
            store.setState({ connectivityRun: event.activeRun })
          } else if (event.kind === 'cleared') {
            store.setState((s) => {
              if (!event.providerId) {
                return { modelConnectivity: {}, connectivityRun: null }
              }
              const prefix = `${event.providerId}:`
              const nextResults: Record<string, AgentModelConnectivityResult> = {}
              for (const [k, v] of Object.entries(s.modelConnectivity)) {
                if (!k.startsWith(prefix)) nextResults[k] = v
              }
              return { modelConnectivity: nextResults }
            })
          }
        }
      })
    )
  }

  agentDispatcherTeardown = () => {
    for (const cleanup of cleanups) cleanup()
  }
}

// ---------------------------------------------------------------------------
// 系统通知点击深链：agent:open-session → 在正确的宿主面板里打开对应会话。
// 模块级常驻监听（不依赖任何实例挂载）——用户可能在应用刚启动、
// 侧边栏从未打开过时点击通知。
// ---------------------------------------------------------------------------

/** 从实例缓存或后端列表解析会话 cwd（跨工作区恢复裁决需要）。 */
async function resolveSessionCwd(sessionId: string): Promise<string | null> {
  for (const store of agentSessionStores.values()) {
    const hit = store.getState().sessions.find((item) => item.id === sessionId)
    if (hit?.cwd) return hit.cwd
  }
  try {
    const res = await getAgentApi().agentListSessions()
    if (res.success && res.data) {
      return res.data.find((item) => item.id === sessionId)?.cwd ?? null
    }
  } catch {
    // best-effort
  }
  return null
}

/**
 * 自由工作台路由：在 agent 面板中打开会话。
 * 优先复用归属/同 vault 面板，其次任意 agent 面板（必要时重绑 vault），
 * 最后新建面板。跨工作区会话直接恢复——自由面板的文档感知有跨区隔离兜底，
 * 会话归属 cwd 才是工作现场的决定因素。
 */
async function openSessionInFreeHost(sessionId: string, cwd: string | null): Promise<boolean> {
  const free = useFreeWorkbenchStore.getState()
  const ownerKey = sessionOwnership.get(sessionId)
  const agentPanes = Object.values(free.panes).filter((pane) => pane.type === 'agent')
  let pane =
    (ownerKey && free.panes[ownerKey]?.type === 'agent' ? free.panes[ownerKey] : undefined) ??
    agentPanes.find((candidate) => cwd && candidate.vaultPath && normalizePath(candidate.vaultPath) === normalizePath(cwd)) ??
    agentPanes[0]
  if (!pane) {
    free.addPane('agent')
    const after = useFreeWorkbenchStore.getState()
    pane = Object.values(after.panes).filter((candidate) => candidate.type === 'agent').slice(-1)[0]
    if (!pane) return false
  }
  free.setFocusedPane(pane.id)
  // 面板 vault 与会话 cwd 不符时重绑：深链意图是"在这个工作区里继续这条会话"。
  if (cwd && (!pane.vaultPath || normalizePath(pane.vaultPath) !== normalizePath(cwd))) {
    free.updateAgentPane(pane.id, { vaultPath: cwd })
  }
  const store = getAgentSessionStore(pane.id as AgentInstanceKey, {
    boundWorkspacePath: pane.vaultPath ?? cwd ?? null,
    pinSessions: true
  })
  return store.getState().resumeSession(sessionId)
}

/**
 * legacy 知识库侧边栏路由：面板路由矩阵揭示 agent 面板后恢复会话。
 * 跨工作区会话复用历史弹窗的恢复序列（切工作区 → resume），
 * 用户取消切换时尊重其选择（不打开），目录失效降级只读回看。
 */
async function openSessionInLegacyHost(sessionId: string, cwd: string | null): Promise<boolean> {
  const workbench = useWorkbenchStore.getState()
  const panelId = workbench.routeKbPanel('agent')
  if (!panelId) return false
  const panel = useWorkbenchStore.getState().kbPanels[panelId]
  if (!panel) return false
  const instanceKey = (panel.agentSessionKey ?? `kb-panel-${panel.id}`) as AgentInstanceKey
  const store = getAgentSessionStore(instanceKey)
  const state = store.getState()
  const workspacePath = state.workspaceExplicitlyBound
    ? state.boundWorkspacePath
    : useWorkbenchStore.getState().workspacePath
  // 同工作区（或查不到 cwd 的退化场景）直接恢复。
  if (!cwd || !workspacePath || normalizePath(cwd) === normalizePath(workspacePath)) {
    return state.resumeSession(sessionId)
  }
  // 跨工作区：先切换工作台到会话工作区，再恢复。
  state.setResumeAfterSwitchCwd(cwd)
  const result = await useWorkbenchStore.getState().setWorkspaceFolder(cwd)
  if (result === 'switched') {
    state.setForeignReview(false)
    return state.resumeSession(sessionId)
  }
  state.setResumeAfterSwitchCwd(null)
  // 用户因未保存编辑取消切换：尊重其选择，不打开（蓝点保留，可稍后自行查看）。
  if (result === 'cancelled') return false
  // 目录失效：只读回看，不切工作区。
  state.setForeignReview(true)
  return state.resumeSession(sessionId)
}

async function openSessionFromNotification(sessionId: string): Promise<void> {
  if (!sessionId) return
  // 已有实例正在展示该会话（可能在被遮挡的面板里）：经宿主路由揭示即可，
  // 恢复幂等——resumeSession 会把最新消息与工作区状态重新拉齐。
  const cwd = await resolveSessionCwd(sessionId)
  const productMode = useAppStore.getState().productMode
  try {
    if (productMode === 'free_workbench') {
      await openSessionInFreeHost(sessionId, cwd)
    } else {
      await openSessionInLegacyHost(sessionId, cwd)
    }
  } catch (err) {
    console.warn('[agentSessionStore] openSessionFromNotification error:', err)
  }
  // 无论成败都尝试清一次未读：成功打开时清除是本分；
  // 失败（如取消切工作区）时保留标记才有意义，因此只在成功后由 resumeSession 的
  // reportSessionViewed 自然清除，这里不额外处理。
}

// HMR 下模块重求值：注册表存 window 防重复订阅（旧监听残留会导致一次点击重复打开）。
const openSessionListenerKey = '__agentOpenSessionListenerRegistered'

function ensureOpenSessionListener(): void {
  if (typeof window === 'undefined') return
  const w = window as unknown as Record<string, boolean>
  if (w[openSessionListenerKey]) return
  w[openSessionListenerKey] = true
  const api = getAgentApi()
  if (typeof api.onAgentOpenSession === 'function') {
    api.onAgentOpenSession(({ sessionId }) => {
      void openSessionFromNotification(sessionId)
    })
  }
}

ensureOpenSessionListener()

function wireInstanceMutationHandlers(store: StoreApi<AgentSessionState>): () => void {
  const listener = (event: AgentMutationEvent): void => {
    const { getState, setState } = store
    switch (event.kind) {
      case 'sessions-changed':
        void getState().fetchSessions()
        break
      case 'session-deleted': {
        sessionOwnership.delete(event.sessionId)
        const s = getState()
        setState({
          sessions: s.sessions.filter((item) => item.id !== event.sessionId),
          ...(s.forkOrigin?.parentSessionId === event.sessionId
            ? { forkOrigin: { ...s.forkOrigin, parentExists: false } }
            : {}),
          ...(s.currentSessionId === event.sessionId
            ? {
                currentSessionId: null,
                messages: [],
                isRunning: false,
                pendingApprovals: [],
                fileChangesRecord: null,
                forkOrigin: null,
                sessionStatus: null,
                isCompacting: false,
                snapshot: clearSnapshotUsage(s.snapshot)
              }
            : {})
        })
        void getState().fetchSessions()
        break
      }
      case 'session-renamed':
        setState((s) => ({
          sessions: s.sessions.map((item) => {
            if (item.id === event.sessionId) return { ...item, title: event.title, name: event.name }
            if (item.parentSessionId === event.sessionId) return { ...item, parentSessionTitle: event.title }
            return item
          }),
          forkOrigin:
            s.forkOrigin?.parentSessionId === event.sessionId
              ? { ...s.forkOrigin, parentSessionTitle: event.title }
              : s.forkOrigin
        }))
        break
      case 'session-pinned':
        setState((s) => ({
          sessions: s.sessions.map((item) =>
            item.id === event.sessionId ? { ...item, pinned: event.pinned } : item
          )
        }))
        break
      case 'approval-resolved':
        setState((s) => {
          // 携带 sessionId 时按会话精确过滤——避免某实例处理自己会话的审批后，
          // 无关实例里残留的同 requestId 卡片无法收敛（requestId 全局唯一，
          // 但跨会话的 cancelled 广播绝不能误伤其他会话的待审批）。
          const next = s.pendingApprovals.filter((r) => {
            if (r.requestId === event.requestId) return false
            return true
          })
          return next.length === s.pendingApprovals.length ? s : { pendingApprovals: next }
        })
        break
      case 'approvals-cancelled':
        setState((s) => {
          if (s.pendingApprovals.length === 0) return s
          // worker 归因清理：只按 workerId 精确过滤，绝不碰父会话自身的待审批。
          if (event.workerId) {
            const next = s.pendingApprovals.filter((r) => r.workerId !== event.workerId)
            return next.length === s.pendingApprovals.length ? s : { pendingApprovals: next }
          }
          // 修复旧版全局清空：带 sessionId 时只清该会话的审批卡，
          // 其他实例/其他会话的待审批不受影响。
          if (event.sessionId) {
            const next = s.pendingApprovals.filter((r) => r.sessionId !== event.sessionId)
            return next.length === s.pendingApprovals.length ? s : { pendingApprovals: next }
          }
          return { pendingApprovals: [] }
        })
        break
      case 'providers-changed':
        void getState().fetchProviders()
        void getState().fetchSnapshot()
        break
      case 'config-changed':
        void getState().fetchConfig()
        break
    }
  }
  agentMutationListeners.add(listener)
  return () => {
    agentMutationListeners.delete(listener)
  }
}

/** 实例注销簿记：dispose 时反注册 mutation 监听，防止泄漏。 */
const instanceMutationDisposers = new Map<AgentInstanceKey, () => void>()

/** 按实例键（旧侧边栏 'ai'/'ai2' 或自由工作台 paneId）获取独立的 Agent 会话 store。 */
export function getAgentSessionStore(
  instanceKey: AgentInstanceKey,
  initOptions?: AgentSessionStoreInitOptions
): StoreApi<AgentSessionState> {
  let store = agentSessionStores.get(instanceKey)
  if (!store) {
    store = createAgentSessionStore(instanceKey, initOptions)
    instanceMutationDisposers.set(instanceKey, wireInstanceMutationHandlers(store))
    agentSessionStores.set(instanceKey, store)
  } else if (initOptions?.pinSessions === true && !store.getState().pinSessions) {
    // 合并语义：实例可能由伴读注入等非面板路径先行创建（不带 initOptions，pinSessions=false），
    // 面板挂载时命中已存实例直接返回会导致 pin 语义永久丢失——其会话可被主进程
    // 空闲淘汰，运行中的长任务被 evict 后 UI 表现为会话静默死掉。
    // pinSessions 为运行时读取（创建/恢复会话时取 get().pinSessions），后置补写即时生效；
    // 已有当前会话立即补 pin（不 unpin 反向降级：面板卸载路径有自己的 unpin 通道）。
    store.setState({ pinSessions: true })
    const currentId = store.getState().currentSessionId
    if (currentId) {
      reconcilePinnedSessions(instanceKey, currentId, null)
    }
  }
  return store
}

/**
 * 关窗销毁：unpin 当前会话、清理 sessionId 归属、摘除 mutation 监听并移出实例池。
 * 之后同名 paneId 再 getAgentSessionStore 会获得全新干净实例。
 * 旧侧边栏实例（'ai'/'ai2'）常驻不销毁——调用方不得在侧边栏卸载路径调用本函数。
 */
export function disposeAgentSessionStore(instanceKey: AgentInstanceKey): void {
  const store = agentSessionStores.get(instanceKey)
  if (!store) return
  const state = store.getState()
  if (state.pinSessions && state.currentSessionId) {
    reconcilePinnedSessions(instanceKey, null, state.currentSessionId)
  }
  for (const [sessionId, owner] of sessionOwnership) {
    if (owner === instanceKey) sessionOwnership.delete(sessionId)
  }
  instanceMutationDisposers.get(instanceKey)?.()
  instanceMutationDisposers.delete(instanceKey)
  agentSessionStores.delete(instanceKey)
}

// 开发态调试/验收钩子：vite 下 CDP 裸 import() 会拿到幻影模块副本
//（agentSessionStore 传递依赖 workbenchStore，幻影副本初始化即崩），
// pin/实例生命周期行为验证必须经应用真实加载路径暴露的同一注册表。
// import.meta.env.DEV 在生产构建被静态替换为 false，分支被 tree-shake 剔除。
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as { __getAgentSessionStore?: typeof getAgentSessionStore }).__getAgentSessionStore =
    getAgentSessionStore
}

/**
 * AgentCard 渲染树内的 store 上下文。WorkbenchAiSidebar 按自己的实例键提供，
 * 树外消费方（设置页、历史抽屉、全局弹窗）回落到主实例。
 */
const AgentSessionStoreContext = createContext<StoreApi<AgentSessionState>>(getAgentSessionStore('ai'))

export function AgentSessionStoreProvider({
  instanceKey,
  children
}: {
  instanceKey: AgentInstanceKey
  children: ReactNode
}): JSX.Element {
  const store = getAgentSessionStore(instanceKey)
  return createElement(AgentSessionStoreContext.Provider, { value: store }, children)
}

export function useAgentSessionStore<T>(selector: (state: AgentSessionState) => T): T {
  const store = useContext(AgentSessionStoreContext)
  return useStore(store, selector)
}

/** 供命令式场景（事件回调、非 React 上下文）取当前实例的 store 句柄。 */
export function useAgentSessionApi(): StoreApi<AgentSessionState> {
  return useContext(AgentSessionStoreContext)
}

/**
 * 实例工作区路径 hook：显式绑定时以实例自身绑定为准（脱离全局工作台），
 * 未绑定的 legacy 侧边栏实例回退 useWorkbenchStore 单例（旧行为零回归）。
 */
export function useAgentWorkspacePath(): string | null {
  const legacyPath = useWorkbenchStore((s) => s.workspacePath)
  return useAgentSessionStore((s) => (s.workspaceExplicitlyBound ? s.boundWorkspacePath : legacyPath))
}

/**
 * 实例工作区快照 hook（文件树/当前文档/脏标记）：
 * 显式绑定的实例只消费注入快照——未注入或注入为 null 时视为「无文档」，
 * 绝不回退全局工作台，这是跨区文档感知隔离的渲染层兜底；
 * legacy 实例直读全局 workbench store，与改造前一致。
 */
export function useAgentWorkspaceSnapshot(): AgentWorkspaceSnapshot {
  const legacyWorkspacePath = useWorkbenchStore((s) => s.workspacePath)
  const legacyFileTree = useWorkbenchStore((s) => s.fileTree)
  const legacyActiveFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const legacyCategory = useWorkbenchStore((s) => s.activeFileCategory)
  const legacyDirty = useWorkbenchStore((s) => s.isDirty)
  const boundPath = useAgentSessionStore((s) => s.boundWorkspacePath)
  const explicitlyBound = useAgentSessionStore((s) => s.workspaceExplicitlyBound)
  const injected = useAgentSessionStore((s) => s.workspaceSnapshot)
  return useMemo(() => {
    if (explicitlyBound) {
      if (injected) return injected
      return {
        workspacePath: boundPath,
        fileTree: [],
        activeFilePath: null,
        activeFileCategory: null,
        isDirty: false
      }
    }
    return {
      workspacePath: legacyWorkspacePath,
      fileTree: legacyFileTree,
      activeFilePath: legacyActiveFilePath,
      activeFileCategory: legacyCategory,
      isDirty: legacyDirty
    }
  }, [
    explicitlyBound,
    injected,
    boundPath,
    legacyWorkspacePath,
    legacyFileTree,
    legacyActiveFilePath,
    legacyCategory,
    legacyDirty
  ])
}

// 开发态调试/验收钩子：与 __workbenchStore 同理，CDP 行为验证必须经由
// 应用真实加载路径拿到同一个 store 实例，否则裸 import() 是幻影副本。
// import.meta.env.DEV 在生产构建被静态替换为 false，分支被 tree-shake 剔除。
if (import.meta.env.DEV && typeof window !== 'undefined') {
  const devWindow = window as unknown as { __getAgentSessionStore?: typeof getAgentSessionStore }
  devWindow.__getAgentSessionStore = getAgentSessionStore
}
