import type { ConversationTurn, HistoryItem, SummaryHistoryItem, ProductMode, DisplayMode, DebateTurnRecord, HistoryListItem, SummaryHistoryListItem, TurnParticipant } from '../../../shared/types/history'
export type { ConversationTurn, HistoryItem, SummaryHistoryItem, ProductMode, DisplayMode, DebateTurnRecord } from '../../../shared/types/history'
import { create } from 'zustand'
import type { WebviewCardRef, FileUploadData } from '../components/WebviewCard'
import {
  decideFreeContinuation,
  buildFreeTurnSnapshot,
  mergeFreeTurn,
  type FreeParticipantSnapshot
} from '../../../shared/utils/freeUnifiedHistory'
import { listFreePanesLive, readFreePaneLive } from './freeStoreBridge'
import { MUSE_NEW_CONVERSATION_URL } from '../../../shared/config/selectors'
import { isPlatformConversationPage } from '../../../shared/utils/conversationUrl'
import synthesizerPrompt from './summary-prompts-defaults/综合最佳.md?raw'
import criticPrompt from './summary-prompts-defaults/裁判找茬.md?raw'
import debatePrompt from './summary-prompts-defaults/辩论裁决.md?raw'
import synthesisPrompt from './summary-prompts-defaults/成稿汇总.md?raw'

function stripFrontmatter(raw: string): string {
  const yamlMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/i)
  if (yamlMatch) {
    return raw.slice(yamlMatch[0].length).trim()
  }
  const htmlMatch = raw.match(/^<!--\s*(\{[\s\S]*?\})\s*-->\s*(?:\r?\n)?/i)
  if (htmlMatch) {
    return raw.slice(htmlMatch[0].length).trim()
  }
  return raw.trim()
}

import chatgptLogo from '../assets/logos/chatgpt.svg'
import geminiLogo from '../assets/logos/gemini.png'
import grokLogo from '../assets/logos/grok.png'
import claudeLogo from '../assets/logos/claude.svg'
import perplexityLogo from '../assets/logos/perplexity.png'
import arenaLogo from '../assets/logos/arena.png'
import doubaoLogo from '../assets/logos/doubao.png'
import yuanbaoLogo from '../assets/logos/yuanbao.png'
import qwenLogo from '../assets/logos/qwen.svg'
import deepseekLogo from '../assets/logos/deepseek.png'
import kimiLogo from '../assets/logos/kimi.ico'
import chatglmLogo from '../assets/logos/chatglm.ico'
import yiyanLogo from '../assets/logos/yiyan.png'
import museLogo from '../assets/logos/muse.png'

const MONITOR_CONFIG = {
  pollIntervalMs: 3000,
  stableThreshold: 3,
  maxMonitorDurationMs: 5 * 60 * 1000  // 防死等兜底
}

// saveCurrentTurn 写盘节流：监控期间每 10s 落盘一次，避免每轮（~3s）全量写盘放大。
// forceFlush=true（监控结束/中止/完成）时绕过节流立即写。
let historyPersistLastTs = 0
const HISTORY_PERSIST_MIN_INTERVAL = 10_000

/** 设置页分页 id：定义在 store 层，供 openSettings 深链与 SettingsPage 内部导航共用。 */
export type SettingsPageId = 'general' | 'agent' | 'security' | 'shortcuts' | 'data' | 'about'

/** 旧版分页 id：仅用于兼容存量深链调用，进入设置页前统一归一化。 */
export type LegacySettingsPageId = 'interface' | 'models' | 'personalization'

const LEGACY_SETTINGS_PAGE_MAP: Record<LegacySettingsPageId, SettingsPageId> = {
  interface: 'general',
  models: 'agent',
  personalization: 'agent'
}

/** 旧锚点 -> 新位置：模型审批迁到「权限与安全 / 自动审批」，Agent 行为迁到「Agent / 会话」。 */
const LEGACY_SETTINGS_ANCHOR_MAP: Record<string, { page: SettingsPageId; anchor: string }> = {
  'settings-section-model-approval': {
    page: 'security',
    anchor: 'settings-section-auto-approval'
  },
  'settings-section-agent-behavior': {
    page: 'agent',
    anchor: 'settings-section-agent-notify'
  }
}

export function normalizeSettingsPageId(id: SettingsPageId | LegacySettingsPageId): SettingsPageId {
  return LEGACY_SETTINGS_PAGE_MAP[id as LegacySettingsPageId] ?? (id as SettingsPageId)
}

/** 深链归一化：旧分页与旧锚点统一映射到新导航，避免各调用方各自维护映射。 */
export function resolveSettingsDeepLink(
  targetPage?: SettingsPageId | LegacySettingsPageId,
  anchor?: string
): { page: SettingsPageId | null; anchor: string | null } {
  const legacyAnchor = anchor ? LEGACY_SETTINGS_ANCHOR_MAP[anchor] : undefined
  if (legacyAnchor) return { page: legacyAnchor.page, anchor: legacyAnchor.anchor }
  return {
    page: targetPage ? normalizeSettingsPageId(targetPage) : null,
    anchor: anchor ?? null
  }
}

export interface ModelConfig {
  id: string
  name: string
  url: string
  logo: string
  enabled: boolean
  hidden?: boolean
}

export interface SummaryPrompt {
  id: string
  name: string
  description?: string
  prompt: string
  isDefault?: boolean
  schemaVersion?: number
}

// API 配置类型（现仅承载总结模板相关字段；任务拆解已改走后台 Web AI）
export interface ApiConfig {
  summaryPrompts?: SummaryPrompt[]
  systemPrompt?: string // Webview 总结模板的兜底提示词
  /** Webview 模式下上次选中的目标平台 id */
  lastWebviewSummaryPlatform?: string
  /** 任务拆解使用的 Web 平台 id */
  taskSplitPlatform?: string
}

type StoredApiConfig = Partial<ApiConfig> & Record<string, unknown>

/** 从主界面导航到总结页时携带的一次性初始化数据 */
export interface SummarySessionInit {
  modelResponses: Record<string, string>
  urls?: Record<string, string>
  sourceHistoryId?: string
  timestamp: number
  /** 哪些模型的回复来自本地历史快照兜底（实时页面不可用），供总结页标注 */
  snapshotModelIds?: string[]
  /** 预选的总结模板 id（如从辩论模式进入时预选辩论裁决）。总结面板在首次挂载时读取。 */
  presetSummaryMode?: string
  /** 自由工作台按 paneId 键采集时附带的展示元数据（同模型多开消歧），键与 modelResponses 对齐 */
  paneMeta?: Record<string, { modelId: string; displayLabel: string }>
}

export interface SendResult {
  modelId: string
  success: boolean
  error?: string
}

// 产品模式类型：多AI（默认）、任务分配（支持多个窗口选择同一AI）、辩论（目前支持2个AI）
// 任务分配模式状态机
export type TaskPhase = 'idle' | 'split' | 'inserted' | 'sent'
export interface TaskSubtask {
  text: string
  modelId: string // 派生展示用：= taskAssignmentSlots[slotIndex] 对应的模型 id
  slotIndex: number // 目标窗口槽位（0..slotCount-1），一键派发按此分发
}
export interface TaskState {
  phase: TaskPhase
  query: string
  subtasks: TaskSubtask[]
  collapsed: boolean // 子任务弹层是否折叠
}

// 辩论模式状态机
export type DebatePhase = 'idle' | 'running' | 'paused' | 'finished'
export interface DebateRound {
  proponent?: string  // 正方发言
  opponent?: string   // 反方发言
}
export interface DebateState {
  phase: DebatePhase
  topic: string
  totalRounds: number
  currentRound: number // 已完成的全轮数
  currentTurn: 0 | 1   // 0=正方发言中, 1=反方发言中
  rounds: DebateRound[]
}

// 监控状态类型（内部使用，不对外暴露）
export interface ResponseMonitorTarget {
  slotIndex: number
  modelId: string
  webContentsId: number | null
  baseline: string
  sourceUrl: string
}

interface PlatformMonitorState extends ResponseMonitorTarget {
  lastContent: string
  stableCount: number
  isComplete: boolean
}

interface TurnMonitor {
  turnId: string
  userMessage: string
  platforms: Record<string, PlatformMonitorState>
}

// 主页面模式切换配置：order 决定分段控件顺序，hidden 中的模式不显示
export interface ProductModeConfig {
  order: ProductMode[]
  hidden: ProductMode[]
}

// 默认顺序即新装用户的首发模式序：多面板居首，知识库次之
export const ALL_PRODUCT_MODES: ProductMode[] = ['free_workbench', 'workbench', 'task_assignment', 'debate']

export const DEFAULT_PRODUCT_MODE_CONFIG: ProductModeConfig = {
  order: [...ALL_PRODUCT_MODES],
  hidden: ['task_assignment', 'debate']
}

// 显隐配置版本：影响存量配置的迁移时机，递增后对存量配置重新迁移一次，
// 且不重复覆盖用户后续的自定义
// v2：multi_ai 灰度下线（1.2）——默认入口隐藏
// v3：multi_ai 模式彻底下线——重新 normalize 存量配置，自然滤除失效模式值
const PRODUCT_MODE_CONFIG_SCHEMA_VERSION = 3

// 规范外部读入的配置：补齐缺失模式、过滤未知值、收敛 hidden
export function normalizeProductModeConfig(raw: unknown): ProductModeConfig {
  const input = (raw ?? {}) as Partial<ProductModeConfig>
  const rawOrder = Array.isArray(input.order) ? input.order : []
  const order = rawOrder.filter((m): m is ProductMode => ALL_PRODUCT_MODES.includes(m as ProductMode))
  ALL_PRODUCT_MODES.forEach(m => {
    if (!order.includes(m)) order.push(m)
  })
  const rawHidden = Array.isArray(input.hidden) ? input.hidden : []
  const hidden: ProductMode[] = []
  rawHidden.forEach(m => {
    if (ALL_PRODUCT_MODES.includes(m as ProductMode) && !hidden.includes(m as ProductMode)) {
      hidden.push(m as ProductMode)
    }
  })
  // 至少保留两个可见模式
  while (order.length - hidden.length < 2 && hidden.length > 0) {
    hidden.pop()
  }
  return { order, hidden }
}

// 存量用户迁移（版本感知）：multi_ai 下线后，normalize 会把已失效的模式值
// 从 order/hidden 中自然过滤掉，v3 迁移只需对存量配置重新 normalize 一遍；
// 从未保存过配置时直接采用当前默认值。
function migrateProductModeConfig(raw: unknown): ProductModeConfig {
  if (!raw || typeof raw !== 'object') return normalizeProductModeConfig(DEFAULT_PRODUCT_MODE_CONFIG)
  return normalizeProductModeConfig(raw)
}

interface MonitorState {
  isMonitoring: boolean
  currentConversationId: string | null
  currentTurn: TurnMonitor | null
  intervalId: ReturnType<typeof setInterval> | null
  startTime: number
  productMode?: ProductMode
  isPolling?: boolean
}

// ── 自由工作台监控通道（Detach-on-Mutate，3.2）──────────────────────────
// 与主界面 slot-N 监控（task_assignment/debate 槽位）完全隔离：键空间为 paneId，
// 寻址用 webviewRefs[paneId]，槽位逻辑零改动；二者生命周期互斥（启动一方时兜底冲刷另一方）。

interface FreePaneMonitorState {
  paneId: string
  modelId: string
  displayLabel: string
  webContentsId: number | null
  baseline: string
  sourceUrl: string
  status: 'pending' | 'streaming' | 'complete' | 'detached' | 'timeout'
  lastContent: string
  stableCount: number
  urlCapturedAt: number | null
}

interface FreeTurnMonitor {
  turnId: string
  userMessage: string
  timestamp: number
  panes: Record<string, FreePaneMonitorState>
}

interface FreeMonitorState {
  isMonitoring: boolean
  conversationId: string | null
  currentTurn: FreeTurnMonitor | null
  intervalId: ReturnType<typeof setInterval> | null
  startTime: number
  isPolling?: boolean
}

/** sendFreeUnified 的单目标执行结果 */
export interface FreeSendResult {
  paneId: string
  modelId: string
  success: boolean
  error?: string
}

// 应用状态类型
interface AppState {
  // 产品运行模式
  productMode: ProductMode
  setProductMode: (mode: ProductMode) => void

  // 主页面模式切换的显示顺序与可见性配置
  productModeConfig: ProductModeConfig
  setProductModeConfig: (config: ProductModeConfig) => void

  // 任务分配模式下的各个槽位选中的模型 ID 列表
  taskAssignmentSlots: string[]
  setTaskAssignmentSlot: (slotIndex: number, modelId: string) => void
  setTaskAssignmentSlots: (slots: string[]) => void

  // 任务分配状态机（不持久化）
  taskState: TaskState
  setTaskPhase: (phase: TaskPhase) => void
  setTaskQuery: (query: string) => void
  setTaskSubtasks: (subtasks: TaskSubtask[]) => void
  updateSubtask: (index: number, patch: Partial<TaskSubtask>) => void
  toggleTaskCollapsed: () => void
  resetTask: () => void

  // 辩论状态机（不持久化）
  debateSlots: [string, string] // [正方 modelId, 反方 modelId]
  setDebateSlot: (side: 0 | 1, modelId: string) => void
  debateTotalRounds: number
  setDebateTotalRounds: (n: number) => void
  debateState: DebateState
  setDebatePhase: (phase: DebatePhase) => void
  setDebateTopic: (topic: string) => void
  appendDebateSpeech: (round: number, turn: 0 | 1, speech: string) => void
  advanceDebateTurn: () => void
  resetDebate: () => void
  // 辩论历史：按 round upsert 一轮发言（同轮第二次调用补齐 opponent，不覆盖 proponent）
  appendDebateTurnToHistory: (conversationId: string, record: DebateTurnRecord) => void
  // 辩论结束：写两 slot 最终 URL + updatedAt
  finalizeDebateHistory: (conversationId: string, slotUrls: Record<number, string>) => void
  // 恢复历史：把落库的 debateTurns 反序列化回运行态 debateState（phase='finished'，只读浏览）
  restoreDebateState: (input: { topic: string; totalRounds: number; debateTurns: DebateTurnRecord[] }) => void

  // 专属模式窗口布局记录
  taskAssignmentDisplayMode: DisplayMode

  // 当前激活的显示模式
  displayMode: DisplayMode
  setDisplayMode: (mode: DisplayMode) => void

  paneRatios: number[] | null
  setPaneRatios: (ratios: number[]) => void
  resetPaneRatios: () => void

  // 模型配置
  models: ModelConfig[]
  // 导图生成平台独立于来源网页与主窗口槽位，跨窗口共用并持久化。
  mindmapPlatformId: string
  setMindmapPlatformId: (platformId: string) => Promise<void>
  updateModel: (id: string, config: Partial<ModelConfig>) => void
  toggleModel: (id: string) => void
  toggleModelVisibility: (id: string) => void
  reorderModels: (newOrder: string[]) => void
  resetModelsConfig: () => void
  swapModelInSlot: (slotIndex: number, newModelId: string) => void

  // Webview 引用（用于发送消息）
  webviewRefs: Map<string, WebviewCardRef>
  registerWebviewRef: (id: string, ref: WebviewCardRef) => void
  unregisterWebviewRef: (id: string, ref: WebviewCardRef) => void
  activeWebviewTimes: Map<string, number>
  markWebviewActive: (modelId: string) => void
  enforceWebviewCapacity: () => Promise<void>
  isMainWindowVisible: boolean
  setMainWindowVisible: (visible: boolean) => void

  // API 配置（仅总结模板字段）
  apiConfig: ApiConfig
  setApiConfig: (config: ApiConfig) => void

  // 历史记录
  history: HistoryItem[]
  historyList: HistoryListItem[]
  summaryHistoryList: SummaryHistoryListItem[]
  historySaveError: string | null
  historyReadWarning: string | null
  retryHistorySave: () => Promise<void>
  refreshHistoryLists: () => Promise<void>
  recordConversationTurn: (conversationId: string, turn: ConversationTurn) => Promise<void>
  addHistory: (item: HistoryItem) => Promise<void>
  updateHistory: (id: string, updates: Partial<HistoryItem>) => Promise<void>
  removeHistory: (id: string) => Promise<void>
  removeHistories: (ids: string[]) => Promise<void>

  // 总结历史记录
  summaryHistory: SummaryHistoryItem[]
  addSummaryHistory: (item: SummaryHistoryItem) => Promise<void>
  updateSummaryHistory: (id: string, updates: Partial<SummaryHistoryItem>) => Promise<void>
  removeSummaryHistory: (id: string) => Promise<void>
  removeSummaryHistories: (ids: string[]) => Promise<void>

  // History 分页：磁盘总量 + 加载更多
  historyTotalCount: number
  summaryHistoryTotalCount: number
  // 已从磁盘加载到内存（含被裁剪掉的）的条数游标，用作 loadMore 的 offset。
  // 内存只保留最新 100，用 history.length 作 offset 会重复取已裁剪的旧页。
  historyLoadedCount: number
  summaryHistoryLoadedCount: number
  loadMoreHistory: () => Promise<void>
  loadMoreSummaryHistory: () => Promise<void>

  // 发送状态
  isSending: boolean
  lastSendResults: SendResult[]
  textInserted: boolean // 文字是否已输入到 webview
  setTextInserted: (inserted: boolean) => void
  activeModels: ModelConfig[]
  setActiveModels: (models: ModelConfig[]) => void


  // 只输入文字到所有模型的输入框，不发送
  insertTextToAll: (message: string) => Promise<SendResult[]>

  // 清空所有模型的输入框
  clearInputToAll: () => Promise<SendResult[]>

  // 共享历史原语：判定新/旧对话并写入历史头部，返回 conversationId。
  // turnId 由调用方自行生成，本方法只管会话生命周期。
  beginConversation: (input: {
    successModelIds: string[]
    currentUrls: Record<string, string>
    productMode: ProductMode
    displayMode: DisplayMode
    title?: string
  }) => Promise<{ conversationId: string; isNew: boolean; lastItem: HistoryItem | null }>

  // 发送消息到所有启用的模型（从已输入的文本发送）
  sendMessageToAll: (message: string) => Promise<SendResult[]>

  // 单槽位 webview 编排（辩论轮转用）
  sendToSlot: (slotIndex: number, message: string) => Promise<{ success: boolean; error?: string }>
  insertTextToSlot: (slotIndex: number, message: string) => Promise<{ success: boolean; error?: string }>
  getResponseFromSlot: (slotIndex: number, timeoutMs?: number, baseline?: string, signal?: AbortSignal) => Promise<string>
  clearInputOfSlot: (slotIndex: number) => Promise<void>

  // 获取所有模型的最新回复
  getAllResponses: (options?: { signal?: AbortSignal; timeoutMs?: number }) => Promise<Record<string, string>>

  // 监控状态（不持久化）
  monitor: MonitorState
  startMonitoring: (conversationId: string, turnId: string, userMessage: string, targets: ResponseMonitorTarget[]) => void
  stopMonitoring: () => void
  pollPlatforms: () => Promise<void>
  saveCurrentTurn: (forceFlush?: boolean) => void
  /** 退出/关闭兜底：强制立即落盘当前轮并等待整条待写队列清空。 */
  flushAllHistoryMonitoring: (options?: { requireSaved?: boolean }) => Promise<void>
  updatePlatformAnswer: (modelId: string, text: string, isComplete?: boolean) => void

  // ── 自由工作台统一发送与 Detach-on-Mutate 无锁历史（free_workbench 专属）──
  /** 当前自由工作台会话锚点；null 表示下次统一发送开新会话 */
  freeSessionId: string | null
  freeMonitor: FreeMonitorState
  /** 统一发送：向勾选面板发送并开启按 paneId 的独立轮询。forceNew 用于「开启新对话」语义 */
  sendFreeUnified: (input: {
    message: string
    targets: Array<{ paneId: string; modelId: string; displayLabel: string }>
    forceNew?: boolean
  }) => Promise<FreeSendResult[]>
  startFreeMonitoring: (input: {
    conversationId: string
    turnId: string
    userMessage: string
    snapshots: Array<{
      paneId: string
      modelId: string
      displayLabel: string
      webContentsId: number | null
      baseline: string
      canonicalUrl: string
    }>
  }) => void
  stopFreeMonitoring: (reason?: { timeout?: boolean }) => void
  pollFreePanes: () => Promise<void>
  /** 当前 turn 快照落盘（responsesByPane + 兼容镜像 + participants 状态推进），节流向 slot 通道对齐 */
  saveFreeCurrentTurn: (forceFlush?: boolean) => void
  /** 查询某 paneId 是否正处于采集热区（isStreaming || pendingUrlCapture） */
  isFreePaneHot: (paneId: string) => boolean
  /**
   * 局部抢救脱钩（3.2(2)）：变更前同步冲刷该 pane 已采内容与当下 canonicalUrl，
   * 随后仅将该 paneId 标记为 detached，其余面板继续采集。
   * 幂等：不在监控中/已 detached 时安全 no-op。
   */
  detachFreePane: (paneId: string) => Promise<void>
  /** 开启新对话（底部栏）：全量 forceFlush 在途监控后归零会话锚点 */
  resetFreeConversation: () => Promise<void>
  /** 按 paneId 采集指定面板的最新回复（SummaryPage/总结链路用） */
  getFreeResponses: (
    targets: Array<{ paneId: string; modelId: string }>,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ) => Promise<Record<string, string>>

  // 文件上传状态
  isUploading: boolean
  uploadProgress: Record<string, 'pending' | 'uploading' | 'success' | 'error'>

  // 上传文件到所有模型
  uploadFileToAll: (fileData: FileUploadData) => Promise<SendResult[]>

  // Deep Research 模式
  isDeepResearch: boolean
  setDeepResearch: (enabled: boolean) => void
  enableDeepResearchForAll: () => Promise<SendResult[]>
  disableDeepResearchForAll: () => Promise<SendResult[]>

  // AI 生图模式
  isImageGeneration: boolean
  setImageGeneration: (enabled: boolean) => void

  // 一键提取所有窗口生图
  extractImagesFromAll: () => Promise<ExtractImagesResult[]>

  // 一键原生触发所有窗口生图下载；dryRun=true 只校验配置+拿 wcId 不点击（供主进程先建 ctx）
  triggerNativeDownloads: (dryRun?: boolean) => Promise<Array<{ modelId: string; wcId: number | null; clicked: number; error?: string }>>

  // 会话状态
  isNewSession: boolean
  setNewSession: (isNew: boolean) => void
  chatSessionVersion: number
  // 持久化的"当前对话"锚点：监控结束后仍存活，所有"当前对话"查询走 ID 查找而非 history[0]。
  // 与 monitor.currentConversationId（监控态，监控结束即清空）语义不同但同源——
  // startMonitoring 时两者同步写入，stopMonitoring 时只清 monitor 字段，本字段保留。
  currentConversationId: string | null
  setCurrentConversationId: (id: string | null) => void

  // 页面导航状态
  currentPage: 'main' | 'summary' | 'settings' | 'quick' | 'diagnostics'
  setCurrentPage: (page: 'main' | 'summary' | 'settings' | 'quick' | 'diagnostics') => void
  settingsReturnPage: 'main' | 'summary'
  openSettings: (targetPage?: SettingsPageId | LegacySettingsPageId, anchor?: string) => void
  closeSettings: () => void
  /** 一次性设置页深链目标：打开设置页时落到指定分页，SettingsPage 挂载消费后清除。 */
  pendingSettingsPage: SettingsPageId | null
  /** 深链分区锚点：与 pendingSettingsPage 配套，指定页内 section 元素 id（如模型审批）。 */
  pendingSettingsAnchor: string | null
  clearPendingSettingsPage: () => void

  // UI 抽屉状态
  isHistoryOpen: boolean
  setHistoryOpen: (open: boolean) => void

  // 一次性导航数据：从历史抽屉选中对话历史时，跨页传递给 MainPage 消费
  pendingHistoryRestore: HistoryItem | null
  setPendingHistoryRestore: (item: HistoryItem | null) => void

  // 一次性导航数据：从主界面进入总结页时携带，消费后立即清空
  pendingSummarySession: SummarySessionInit | null
  setPendingSummarySession: (data: SummarySessionInit | null) => void

  // 自动化 IPC 核心（供 CLI 驱动场景使用，不覆盖 UI Webview 递法）
  /** 向指定平台发送 prompt 并延迟收集结果 */
  automationSendPrompt: (platformId: string, prompt: string, collectDelayMs?: number) => Promise<{ success: boolean; data?: string; error?: string }>
  /** 仅收集指定平台的最新回复 */
  automationCollect: (platformId: string) => Promise<{ success: boolean; data?: string; error?: string }>

  // 诊断窗口透传监听
  registerDiagnosticsRelay: () => () => void
}

/**
 * 根据显示模式和产品运行模式获取要显示的模型列表
 */
export function getDisplayedModels(
  models: ModelConfig[],
  displayMode: DisplayMode,
  productMode?: ProductMode,
  taskAssignmentSlots?: string[],
  debateSlots?: [string, string]
): ModelConfig[] {
  let displayCount: number
  if (productMode === 'debate') {
    displayCount = 2
  } else {
    switch (displayMode) {
      case 'one': displayCount = 1; break
      case 'two': displayCount = 2; break
      case 'four': displayCount = 4; break
      case 'three':
      default: displayCount = 3; break
    }
  }

  const visibleModels = models.filter(m => !m.hidden)
  const fallbackModels = visibleModels.length > 0 ? visibleModels : models

  if (productMode === 'debate' && debateSlots) {
    return Array.from({ length: 2 }, (_, index) => {
      const slotId = debateSlots[index]
      return models.find(m => m.id === slotId) || fallbackModels[index % fallbackModels.length]
    })
  }

  if (productMode === 'task_assignment' && taskAssignmentSlots) {
    return Array.from({ length: displayCount }, (_, index) => {
      const slotId = taskAssignmentSlots[index]
      return models.find(m => m.id === slotId) || fallbackModels[index % fallbackModels.length]
    })
  }

  return fallbackModels.slice(0, displayCount)
}

export const DEEP_RESEARCH_SUPPORTED_MODEL_IDS = new Set([
  'gemini',
  'chatgpt',
  'perplexity',
  'chatglm',
  'kimi',
  'yuanbao'
])

export const DEEP_RESEARCH_UNSUPPORTED_ERROR = '此模型不支持深度研究'

export const IMAGE_GENERATION_SUPPORTED_MODEL_IDS = new Set([
  'gemini',
  'grok',
  'chatgpt',
  'qwen',
  'doubao',
  'yuanbao',
  'chatglm',
  'yiyan',
  'muse'
])

export interface ExtractedImage {
  src: string
  mime?: string
}

export interface ExtractImagesResult {
  modelId: string
  wcId: number | null
  images: ExtractedImage[]
  error?: string
}

// 默认模型配置
const defaultModels: ModelConfig[] = [
  { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com', logo: chatgptLogo, enabled: true },
  { id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app', logo: geminiLogo, enabled: true },
  { id: 'grok', name: 'Grok', url: 'https://grok.com', logo: grokLogo, enabled: true },
  { id: 'muse', name: 'Muse', url: MUSE_NEW_CONVERSATION_URL, logo: museLogo, enabled: false },
  { id: 'claude', name: 'Claude', url: 'https://claude.ai', logo: claudeLogo, enabled: false },
  { id: 'perplexity', name: 'Perplexity', url: 'https://www.perplexity.ai/', logo: perplexityLogo, enabled: false },
  { id: 'arena', name: 'Arena', url: 'https://arena.ai/', logo: arenaLogo, enabled: false },
  { id: 'doubao', name: '豆包', url: 'https://www.doubao.com/chat', logo: doubaoLogo, enabled: false },
  { id: 'yuanbao', name: '元宝', url: 'https://yuanbao.tencent.com/chat', logo: yuanbaoLogo, enabled: false },
  { id: 'qwen', name: '千问', url: 'https://www.qianwen.com/', logo: qwenLogo, enabled: false },
  { id: 'deepseek', name: 'DeepSeek', url: 'https://chat.deepseek.com', logo: deepseekLogo, enabled: false },
  { id: 'kimi', name: 'Kimi', url: 'https://kimi.moonshot.cn', logo: kimiLogo, enabled: false },
  { id: 'chatglm', name: '智谱清言', url: 'https://chatglm.cn/main/alltoolsdetail?lang=zh', logo: chatglmLogo, enabled: false },
  { id: 'yiyan', name: '文心一言', url: 'https://chat.baidu.com/', logo: yiyanLogo, enabled: false }
]

export const DEFAULT_MODEL_ORDER = defaultModels.map(m => m.id)

// 默认总结提示词预设
export const defaultSummaryPrompts: SummaryPrompt[] = [
  {
    id: '1',
    name: '综合最佳',
    description: '多模型去重互补纠错，输出最可信答案。',
    isDefault: true,
    schemaVersion: 1,
    prompt: stripFrontmatter(synthesizerPrompt)
  },
  {
    id: '2',
    name: '裁判找茬',
    description: '事实核查与逻辑纠错，剔除幻觉废话。',
    isDefault: false,
    schemaVersion: 1,
    prompt: stripFrontmatter(criticPrompt)
  },
  {
    id: '3',
    name: '辩论裁决',
    description: '多轮辩论后的主席裁决（仅辩论模式用）。',
    isDefault: false,
    schemaVersion: 1,
    prompt: stripFrontmatter(debatePrompt)
  },
  {
    id: '4',
    name: '成稿汇总',
    description: '任务拆解后多子任务结果合成可交付成品。',
    isDefault: false,
    schemaVersion: 1,
    prompt: synthesisPrompt
  }
]

/**
 * 归一化 URL：只保留 origin + pathname，忽略 query 参数
 */
function normalizeUrl(url: string): string {
  if (!url || url === 'about:blank') return ''
  try {
    const u = new URL(url)
    return `${u.origin}${u.pathname}`
  } catch {
    return url
  }
}

/**
 * 判定是否应该开始新对话
 * @param currentUrls 当前各平台 URL
 * @param previousUrls 上次保存的 URL
 * @param isNewSession 是否显式标记为新会话
 */
function shouldStartNewConversation(
  currentUrls: Record<string, string>,
  previousUrls: Record<string, string> | undefined,
  isNewSession: boolean
): boolean {
  if (isNewSession) return true
  if (!previousUrls || Object.keys(previousUrls).length === 0) return true

  // 兼容旧历史只有 modelId 地址、新历史补充 slot-N 地址的情况。
  const currentKeys = Object.keys(currentUrls).filter(key => !key.startsWith('slot-'))
  const previousKeys = Object.keys(previousUrls).filter(key => !key.startsWith('slot-'))

  if (currentKeys.length !== previousKeys.length) return true
  if (!currentKeys.every(k => previousKeys.includes(k))) return true

  for (const modelId of currentKeys) {
    const curr = normalizeUrl(currentUrls[modelId])
    const prev = normalizeUrl(previousUrls[modelId])
    if (curr && prev && curr !== prev) return true
  }

  for (const key of Object.keys(currentUrls).filter(key => key.startsWith('slot-') && previousUrls[key])) {
    if (normalizeUrl(currentUrls[key]) !== normalizeUrl(previousUrls[key])) return true
  }

  return false
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

const isGeminiConversationUrl = (rawUrl: string): boolean => {
  try {
    const u = new URL(rawUrl)
    if (u.origin !== 'https://gemini.google.com') return false
    const parts = u.pathname.split('/').filter(Boolean)
    if (parts[0] === 'app' && typeof parts[1] === 'string' && parts[1].length > 0) return true
    if (parts[0] === 'u' && parts[2] === 'app' && typeof parts[3] === 'string' && parts[3].length > 0) return true
    return false
  } catch {
    return false
  }
}

/** ChatGPT 本地会话（/c/local-chatgpt:<uuid>）：只存在于当时页面，未同步云端，服务器取不到。 */
const isChatgptLocalSessionUrl = (rawUrl: string): boolean => {
  try {
    const u = new URL(rawUrl)
    if (u.hostname !== 'chatgpt.com' && u.hostname !== 'www.chatgpt.com') return false
    const parts = u.pathname.split('/').filter(Boolean)
    if (parts[0] !== 'c' || !parts[1]) return false
    let id = parts[1]
    try { id = decodeURIComponent(id) } catch { /* 非法转义按原串判定 */ }
    return /^local-chatgpt:/i.test(id)
  } catch {
    return false
  }
}

/** 元宝会话地址是两段式 /chat/{agentId}/{conversationId}；单段是智能体入口（dt-agent-id）。 */
const isYuanbaoConversationUrl = (rawUrl: string): boolean => {
  try {
    const u = new URL(rawUrl)
    if (u.hostname !== 'yuanbao.tencent.com') return false
    const parts = u.pathname.split('/').filter(Boolean)
    return parts[0] === 'chat' && parts.length >= 3
  } catch {
    return false
  }
}

/**
 * Gemini 账号入口：只保留账号段，丢弃会话 ID 与 query。
 * model.url 是面板初始 src，指向具体会话会让新开面板回到旧对话；
 * 账号段则决定面板落在哪个账号，历史还原另由历史记录自带的 /u/N/ 负责。
 */
const geminiAccountEntryUrl = (rawUrl: string): string => {
  try {
    const u = new URL(rawUrl)
    if (u.hostname !== 'gemini.google.com') return 'https://gemini.google.com/app'
    const parts = u.pathname.split('/').filter(Boolean)
    if (parts[0] === 'u' && parts[2] === 'app') return `https://gemini.google.com/u/${parts[1]}/app`
    const authuser = u.searchParams.get('authuser')
    if (authuser && /^\d+$/.test(authuser)) return `https://gemini.google.com/u/${authuser}/app`
  } catch {
    // 解析失败退回默认入口
  }
  return 'https://gemini.google.com/app'
}

const normalizeGeminiConversationUrl = (rawUrl: string): string => {
  try {
    const u = new URL(rawUrl)
    const parts = u.pathname.split('/').filter(Boolean)
    let accountIndex: string | undefined
    let conversationId: string | undefined
    if (parts[0] === 'app') {
      conversationId = parts[1]
    } else if (parts[0] === 'u' && parts[2] === 'app') {
      accountIndex = parts[1]
      conversationId = parts[3]
    }
    if (!conversationId) return ''
    // 账号段必须保留：同一会话 ID 在不同账号下互不相通，历史还原必须回到当初的账号。
    return accountIndex
      ? `https://gemini.google.com/u/${accountIndex}/app/${conversationId}`
      : `https://gemini.google.com/app/${conversationId}`
  } catch {
    return ''
  }
}

/** Gemini 同源比对只看会话 ID：账号前缀形态会在页面内漂移，按整串比会误判脱钩。 */
const geminiConversationId = (rawUrl: string): string => {
  try {
    const parts = new URL(rawUrl).pathname.split('/').filter(Boolean)
    if (parts[0] === 'app') return parts[1] || ''
    if (parts[0] === 'u' && parts[2] === 'app') return parts[3] || ''
  } catch {
    // 解析失败视为无会话标识
  }
  return ''
}

/** 是否仍是同一场对话：gemini 忽略账号段，其余平台按规范化 URL 比对。 */
const isSameConversation = (modelId: string, url: string, sourceUrl: string): boolean => {
  if (modelId === 'gemini') {
    const current = geminiConversationId(url)
    return !!current && current === geminiConversationId(sourceUrl)
  }
  return canonicalConversationUrl(modelId, url) === sourceUrl
}

function isSavableSessionUrl(modelId: string, url: string): boolean {
  if (!url || url === 'about:blank') return false
  if (modelId === 'gemini') {
    return isGeminiConversationUrl(url)
  }
  if (modelId === 'muse') return isPlatformConversationPage(modelId, url, MUSE_NEW_CONVERSATION_URL)
  // ChatGPT 本地会话（/c/local-chatgpt:<uuid>）未同步到云端，服务器按该 ID 取会话返回 400；
  // 存进历史只会得到一个必然打不开的地址，判为不可保存，让监控走内容塌缩启发式。
  if (modelId === 'chatgpt' && isChatgptLocalSessionUrl(url)) return false
  // 元宝会话地址是两段式 /chat/{agentId}/{conversationId}：单段只是智能体入口。
  // 发送瞬间只有单段，若此时落库会把智能体入口当会话地址（实测导致整轮被判 detached、
  // 回复内容丢失）。判为不可保存后 sourceUrl 留空，等 SPA 跳到两段地址再机会式捕获。
  if (modelId === 'yuanbao' && !isYuanbaoConversationUrl(url)) return false

  const cleanUrl = url.split('?')[0].replace(/\/+$/, '')

  // 排除各个平台的典型新建对话初始页路径
  if (modelId === 'claude' && cleanUrl.endsWith('/new')) return false
  if (modelId === 'doubao' && cleanUrl.endsWith('/chat')) return false
  if (modelId === 'yuanbao' && cleanUrl.endsWith('/chat')) return false
  if (modelId === 'chatglm' && cleanUrl.endsWith('/alltoolsdetail')) return false

  try {
    const parsed = new URL(url)
    const path = parsed.pathname.replace(/\/+$/, '')
    // 如果只有域名首页（如 https://chatgpt.com 或 https://chat.deepseek.com 等），非历史独立会话
    if (!path || path === '') return false
    // 排除通用新建对话页面
    if (path === '/new' || path === '/chat' || path === '/app' || path === '/main/alltoolsdetail') return false
  } catch {
    return false
  }

  return true
}

export const waitForSavableUrl = async (modelId: string, ref: WebviewCardRef): Promise<string> => {
  const timeoutMs = modelId === 'gemini' ? 30000 : 20000
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const currentUrl = ref.getCurrentUrl()
    if (currentUrl && isSavableSessionUrl(modelId, currentUrl)) {
      if (modelId === 'gemini') {
        return normalizeGeminiConversationUrl(currentUrl) || currentUrl
      }
      return currentUrl
    }
    await sleep(1000)
  }
  return ''
}

const canonicalConversationUrl = (modelId: string, url: string): string =>
  modelId === 'gemini' ? normalizeGeminiConversationUrl(url) : normalizeUrl(url)

// 轮询只读 DOM；限制单次读取时长，避免网页脚本卡住后堆积轮询。
async function readPassiveResponse(ref: WebviewCardRef, timeoutMs = 10000): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return (await Promise.race([
      ref.getLatestResponse({ interactive: false }).catch(() => ''),
      new Promise<string>(resolve => { timer = setTimeout(() => resolve(''), timeoutMs) })
    ])).trim()
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** 必须在发送前采集基线；React ref 对象会重建，窗口身份使用 WebContents ID。 */
export async function captureResponseTargets(targets: Array<{ slotIndex: number; modelId: string }>): Promise<ResponseMonitorTarget[]> {
  return Promise.all(targets.map(async target => {
    const ref = useAppStore.getState().webviewRefs.get(`slot-${target.slotIndex}`)
    const webContentsId = ref?.getWebContentsId() ?? null
    const baseline = ref ? await readPassiveResponse(ref) : ''
    const url = ref?.getCurrentUrl() || ''
    return { ...target, webContentsId, baseline, sourceUrl: isSavableSessionUrl(target.modelId, url) ? canonicalConversationUrl(target.modelId, url) : '' }
  }))
}


// 创建状态存储
type HistoryWrite = () => Promise<{ success: boolean; error?: string }>
interface PendingHistoryWrite {
  operation: HistoryWrite
  attempts: number
}
const pendingHistoryWrites: PendingHistoryWrite[] = []
let historySaveTask: Promise<void> | null = null
// 队列排空不代表每条都写入；后续成功也不能证明已丢弃的写入得到恢复。
let discardedHistoryWrite = false
async function flushHistoryWrites(): Promise<void> {
  if (historySaveTask) return historySaveTask
  historySaveTask = (async () => {
    while (pendingHistoryWrites.length) {
      const entry = pendingHistoryWrites[0]
      try {
        const result = await entry.operation()
        if (!result.success) throw new Error(result.error || '保存历史失败')
        pendingHistoryWrites.shift()
        useAppStore.setState({ historySaveError: null })
      } catch (error) {
        const message = error instanceof Error ? error.message : '保存历史失败，请重试'
        // 单次失败最多原地重试一次；仍失败则丢弃该条目继续后续写入，
        // 绝不 break 阻塞整条待写队列（退出刷盘链路依赖队列可被掏空）。
        if (entry.attempts < 1) {
          entry.attempts += 1
          continue
        }
        pendingHistoryWrites.shift()
        discardedHistoryWrite = true
        console.warn('[appStore] 历史写盘失败已跳过该条目:', message)
        useAppStore.setState({ historySaveError: message })
      }
    }
  })()
  try { await historySaveTask } finally { historySaveTask = null }
}
async function writeHistory(operation: HistoryWrite): Promise<void> {
  pendingHistoryWrites.push({ operation, attempts: 0 })
  await flushHistoryWrites()
}
/** 等待待写队列彻底清空（含在途任务收尾后新入队的条目）。 */
async function waitForHistoryWritesIdle(): Promise<void> {
  while (pendingHistoryWrites.length || historySaveTask) {
    if (historySaveTask) await historySaveTask.catch(() => undefined)
    else await flushHistoryWrites().catch(() => undefined)
  }
}
let offHistoryChanged: (() => void) | undefined
let historyListRevision = 0

export const useAppStore = create<AppState>((set, get) => ({
  mindmapPlatformId: 'chatgpt',
  setMindmapPlatformId: async (platformId) => {
    if (!get().models.some(model => model.id === platformId)) throw new Error('生成平台不存在')
    set({ mindmapPlatformId: platformId })
    await window.api.storeSet('mindmapPlatformId', platformId)
  },
  productMode: 'free_workbench',
  setProductMode: (mode) => {
    const currentMode = get().productMode
    if (currentMode === mode) return
    
    // 只要切换模式，就重置当前会话锁，防止锁机制污染其他模式
    get().setNewSession(true)

    // 读取目标模式保存的布局偏好
    let targetDisplayMode = get().displayMode
    if (mode === 'task_assignment') {
      targetDisplayMode = get().taskAssignmentDisplayMode
      if (targetDisplayMode === 'one') targetDisplayMode = 'two' // 任务分发不能是单窗口
    } else if (mode === 'debate') {
      targetDisplayMode = 'two' // 辩论模式强制双窗口
    }

    set({ productMode: mode, displayMode: targetDisplayMode, paneRatios: null })
    
    if (window.api?.storeSet) {
      window.api.storeSet('productMode', mode)
      window.api.storeSet('displayMode', targetDisplayMode)
    }
  },

  productModeConfig: DEFAULT_PRODUCT_MODE_CONFIG,
  setProductModeConfig: (config) => {
    const normalized = normalizeProductModeConfig(config)
    set({ productModeConfig: normalized })
    if (window.api?.storeSet) window.api.storeSet('productModeConfig', normalized)

    // 当前模式被隐藏时，自动切换到第一个可见模式
    if (normalized.hidden.includes(get().productMode)) {
      const fallback = normalized.order.find(m => !normalized.hidden.includes(m))
      if (fallback) get().setProductMode(fallback)
    }
  },

  taskAssignmentSlots: ['chatgpt', 'gemini', 'grok', 'claude'],
  setTaskAssignmentSlot: (slotIndex, modelId) => set((state) => {
    const newSlots = [...state.taskAssignmentSlots]
    newSlots[slotIndex] = modelId
    if (window.api?.storeSet) window.api.storeSet('taskAssignmentSlots', newSlots)
    return { taskAssignmentSlots: newSlots }
  }),
  setTaskAssignmentSlots: (slots) => set(() => {
    if (window.api?.storeSet) window.api.storeSet('taskAssignmentSlots', slots)
    return { taskAssignmentSlots: slots }
  }),

  taskState: { phase: 'idle', query: '', subtasks: [], collapsed: false },
  setTaskPhase: (phase) => set((s) => ({ taskState: { ...s.taskState, phase } })),
  setTaskQuery: (query) => set((s) => ({ taskState: { ...s.taskState, query } })),
  setTaskSubtasks: (subtasks) => set((s) => ({ taskState: { ...s.taskState, subtasks } })),
  updateSubtask: (index, patch) => set((s) => {
    const subtasks = s.taskState.subtasks.map((st, i) => i === index ? { ...st, ...patch } : st)
    return { taskState: { ...s.taskState, subtasks } }
  }),
  toggleTaskCollapsed: () => set((s) => ({ taskState: { ...s.taskState, collapsed: !s.taskState.collapsed } })),
  resetTask: () => set({ taskState: { phase: 'idle', query: '', subtasks: [], collapsed: false } }),

  debateSlots: ['chatgpt', 'gemini'],
  setDebateSlot: (side, modelId) => set((s) => {
    const slots = [...s.debateSlots] as [string, string]
    slots[side] = modelId
    if (window.api?.storeSet) window.api.storeSet('debateSlots', slots)
    return { debateSlots: slots }
  }),
  debateTotalRounds: 3,
  setDebateTotalRounds: (n) => set({ debateTotalRounds: Math.max(1, Math.min(10, Math.floor(n) || 1)) }),
  debateState: { phase: 'idle', topic: '', totalRounds: 3, currentRound: 0, currentTurn: 0, rounds: [] },
  setDebatePhase: (phase) => set((s) => ({ debateState: { ...s.debateState, phase } })),
  setDebateTopic: (topic) => set((s) => ({ debateState: { ...s.debateState, topic } })),
  appendDebateSpeech: (round, turn, speech) => set((s) => {
    const rounds = [...s.debateState.rounds]
    if (!rounds[round]) rounds[round] = {}
    rounds[round] = { ...rounds[round], [turn === 0 ? 'proponent' : 'opponent']: speech }
    return { debateState: { ...s.debateState, rounds } }
  }),
  advanceDebateTurn: () => set((s) => {
    const { currentTurn, currentRound, totalRounds } = s.debateState
    if (currentTurn === 0) {
      return { debateState: { ...s.debateState, currentTurn: 1 } }
    }
    const nextRound = currentRound + 1
    if (nextRound >= totalRounds) {
      return { debateState: { ...s.debateState, currentTurn: 0, currentRound: totalRounds, phase: 'finished' } }
    }
    return { debateState: { ...s.debateState, currentTurn: 0, currentRound: nextRound } }
  }),
  resetDebate: () => set((s) => ({
    debateState: { phase: 'idle', topic: '', totalRounds: s.debateTotalRounds, currentRound: 0, currentTurn: 0, rounds: [] }
  })),

  appendDebateTurnToHistory: (conversationId, record) => set((state) => {
    const item = state.history.find(h => h.id === conversationId)
    if (!item) return {} // 会话不存在（半成品/被删），静默丢弃
    const existing = item.debateTurns ?? []
    const idx = existing.findIndex(t => t.round === record.round)
    let nextTurns: DebateTurnRecord[]
    if (idx === -1) {
      nextTurns = [...existing, record]
    } else {
      // upsert：补齐另一方，不覆盖已有方
      const prev = existing[idx]
      nextTurns = existing.slice()
      nextTurns[idx] = {
        round: record.round,
        proponent: record.proponent ?? prev.proponent,
        opponent: record.opponent ?? prev.opponent,
      }
    }
    const newHistory = state.history.map(h =>
      h.id === conversationId ? { ...h, debateTurns: nextTurns, updatedAt: Date.now() } : h
    )
    void writeHistory(() => window.api.historyUpdate('conversation', conversationId, { debateTurns: nextTurns }))
    return { history: newHistory }
  }),

  finalizeDebateHistory: (conversationId, slotUrls) => set((state) => {
    const newHistory = state.history.map(h =>
      h.id === conversationId ? { ...h, slotUrls, updatedAt: Date.now() } : h
    )
    void writeHistory(() => window.api.historyUpdate('conversation', conversationId, { slotUrls }))
    return { history: newHistory }
  }),

  restoreDebateState: ({ topic, totalRounds, debateTurns }) => set(() => {
    // 落库结构 -> 运行态 DebateRound（只取文本，丢弃 modelId/timestamp）
    const rounds: DebateRound[] = debateTurns
      .slice().sort((a, b) => a.round - b.round)
      .map(t => ({ proponent: t.proponent?.speech, opponent: t.opponent?.speech }))
    const lastRound = debateTurns.length > 0
      ? Math.max(...debateTurns.map(t => t.round))
      : -1
    return {
      debateState: {
        phase: 'finished',
        topic,
        totalRounds,
        currentRound: lastRound + 1,
        currentTurn: 0,
        rounds,
      }
    }
  }),

  taskAssignmentDisplayMode: 'two',
  displayMode: 'three',
  setDisplayMode: (mode) => {
    const currentProductMode = get().productMode
    if (currentProductMode === 'task_assignment' && mode === 'one') {
      return
    }
    if (currentProductMode === 'debate' && mode !== 'two') {
      return
    }
    
    const updates: Partial<AppState> = { displayMode: mode, paneRatios: null }
    if (currentProductMode === 'task_assignment') {
      updates.taskAssignmentDisplayMode = mode
      if (window.api?.storeSet) window.api.storeSet('taskAssignmentDisplayMode', mode)
    }

    set(updates)
    if (window.api?.storeSet) window.api.storeSet('displayMode', mode)
  },

  paneRatios: null,
  setPaneRatios: (ratios) => set({ paneRatios: ratios }),
  resetPaneRatios: () => set({ paneRatios: null }),

  models: defaultModels,
  updateModel: (id, config) => set((state) => ({
    models: state.models.map((model) =>
      model.id === id ? { ...model, ...config } : model
    )
  })),
  toggleModel: (id) => set((state) => {
    const newModels = state.models.map((model) =>
      model.id === id ? { ...model, enabled: !model.enabled } : model
    )
    if (window.api?.storeSet) window.api.storeSet('models', newModels)
    return { models: newModels }
  }),
  toggleModelVisibility: (id) => set((state) => {
    const target = state.models.find((m) => m.id === id)
    if (!target) return {}
    const visibleCount = state.models.filter((m) => !m.hidden).length
    if (!target.hidden && visibleCount <= 1) return {}
    const newModels = state.models.map((model) =>
      model.id === id ? { ...model, hidden: !model.hidden } : model
    )
    if (window.api?.storeSet) window.api.storeSet('models', newModels)
    return { models: newModels }
  }),
  reorderModels: (newOrder: string[]) => set((state) => {
    const modelMap = new Map(state.models.map(m => [m.id, m]))
    const reorderedModels = newOrder.map(id => modelMap.get(id)).filter(Boolean) as ModelConfig[]
    state.models.forEach(model => {
      if (!newOrder.includes(model.id)) reorderedModels.push(model)
    })
    if (window.api?.storeSet) window.api.storeSet('models', reorderedModels)
    return { models: reorderedModels }
  }),
  resetModelsConfig: () => set((state) => {
    const modelMap = new Map(state.models.map(m => [m.id, m]))
    const resetList = DEFAULT_MODEL_ORDER
      .map(id => modelMap.get(id))
      .filter((m): m is ModelConfig => Boolean(m))
      .map(m => ({ ...m, hidden: false }))
    state.models.forEach(model => {
      if (!DEFAULT_MODEL_ORDER.includes(model.id)) {
        resetList.push({ ...model, hidden: false })
      }
    })
    if (window.api?.storeSet) window.api.storeSet('models', resetList)
    return { models: resetList }
  }),
  swapModelInSlot: (slotIndex: number, newModelId: string) => set((state) => {
    if (state.productMode === 'debate') {
      const slots = [...state.debateSlots] as [string, string]
      if (slotIndex === 0 || slotIndex === 1) slots[slotIndex] = newModelId
      if (window.api?.storeSet) window.api.storeSet('debateSlots', slots)
      return { debateSlots: slots }
    }
    if (state.productMode === 'task_assignment') {
      const newSlots = [...state.taskAssignmentSlots]
      newSlots[slotIndex] = newModelId
      if (window.api?.storeSet) window.api.storeSet('taskAssignmentSlots', newSlots)
      return { taskAssignmentSlots: newSlots }
    }
    // 其余模式（free_workbench / workbench）没有槽位概念，切换面板模型走
    // WebviewCard 的 onModelChange 覆盖回调，此处 no-op
    return {}
  }),

  webviewRefs: new Map(),
  activeWebviewTimes: new Map(),
  isMainWindowVisible: true,
  setMainWindowVisible: (visible) => set({ isMainWindowVisible: visible }),
  markWebviewActive: (modelId) => {
    get().activeWebviewTimes.set(modelId, Date.now())
  },
  enforceWebviewCapacity: async () => {
    // 配额裁决统一收口 WebviewResourceGovernor（7.1：全应用软上限 6/硬上限 8 配额池）。
    // Governor 内部保留本函数原有语义：活动任务期间不动、豁免主窗口 activeModels 与
    // free 采集热区、按 LRU 淘汰非豁免单位。
    const { enforceCapacity } = await import('../services/webviewResourceGovernor')
    await enforceCapacity()
  },
  registerWebviewRef: (id, ref) => get().webviewRefs.set(id, ref),
  unregisterWebviewRef: (id, ref) => {
    // 仅当当前注册的 ref 就是要注销的那个才删，避免新 ref 已覆盖后旧回调误删新 ref
    if (get().webviewRefs.get(id) === ref) {
      get().webviewRefs.delete(id)
      get().activeWebviewTimes.delete(id)
    }
  },

  apiConfig: {
    summaryPrompts: defaultSummaryPrompts
  },
  setApiConfig: (config) => {
    set({ apiConfig: config })
    if (window.api?.storeSet) {
      const { summaryPrompts: _summaryPrompts, ...persisted } = config ?? {}
      window.api.storeSet('apiConfig', persisted)
    }
  },

  history: [],
  historyList: [],
  summaryHistoryList: [],
  historySaveError: null,
  historyReadWarning: null,
  retryHistorySave: flushHistoryWrites,
  addHistory: async (item) => {
    const entry = item.title ? { ...item, title: item.title.slice(0, 48) } : item
    set(state => ({ history: [entry, ...state.history.filter(old => old.id !== item.id)].slice(0, 100) }))
    await writeHistory(() => window.api.historyCreate('conversation', item))
  },
  updateHistory: async (id, updates) => {
    const patch = updates.title ? { ...updates, title: updates.title.slice(0, 48) } : updates
    set(state => ({ history: state.history.map(item => item.id === id ? { ...item, ...patch, ...(patch.urls ? { urls: { ...item.urls, ...patch.urls } } : {}) } : item) }))
    await writeHistory(() => window.api.historyUpdate('conversation', id, updates))
  },
  removeHistory: async (id) => get().removeHistories([id]),
  removeHistories: async (ids) => {
    await writeHistory(async () => {
      const result = await window.api.historyRemove('conversation', ids)
      if (result.success) set(state => ({ history: state.history.filter(item => !ids.includes(item.id)), ...(state.currentConversationId && ids.includes(state.currentConversationId) ? { currentConversationId: null } : {}) }))
      return result
    })
  },
  summaryHistory: [],
  historyTotalCount: 0,
  summaryHistoryTotalCount: 0,
  historyLoadedCount: 0,
  summaryHistoryLoadedCount: 0,
  addSummaryHistory: async (item) => {
    const entry = { ...item, title: item.title.slice(0, 48) }
    set(state => ({ summaryHistory: [entry, ...state.summaryHistory.filter(old => old.id !== item.id)].slice(0, 100) }))
    await writeHistory(() => window.api.historyCreate('summary', item))
  },
  updateSummaryHistory: async (id, updates) => {
    const patch = updates.title ? { ...updates, title: updates.title.slice(0, 48) } : updates
    set(state => ({ summaryHistory: state.summaryHistory.map(item => item.id === id ? { ...item, ...patch } : item) }))
    await writeHistory(() => window.api.historyUpdate('summary', id, updates))
  },
  removeSummaryHistory: async (id) => get().removeSummaryHistories([id]),
  removeSummaryHistories: async (ids) => {
    await writeHistory(async () => {
      const result = await window.api.historyRemove('summary', ids)
      if (result.success) set(state => ({ summaryHistory: state.summaryHistory.filter(item => !ids.includes(item.id)) }))
      return result
    })
  },
  refreshHistoryLists: async () => {
    const revision = ++historyListRevision
    const [conversations, summaries, count, summaryCount, status] = await Promise.all([
      window.api.historyGetPage(0, Math.max(100, get().historyLoadedCount)),
      window.api.summaryHistoryGetPage(0, Math.max(100, get().summaryHistoryLoadedCount)),
      window.api.historyGetTotalCount(), window.api.summaryHistoryGetTotalCount(), window.api.historyStatus()
    ])
    if (revision !== historyListRevision) return
    if (!conversations.success || !summaries.success) { set({ historyReadWarning: conversations.error || summaries.error || '读取历史失败' }); return }
    set({ historyList: conversations.data || [], summaryHistoryList: summaries.data || [], historyLoadedCount: conversations.data?.length || 0, summaryHistoryLoadedCount: summaries.data?.length || 0,
      historyTotalCount: count.data || 0, summaryHistoryTotalCount: summaryCount.data || 0 })
    set({ historyReadWarning: status.data?.error || status.data?.warnings.join('；') || null })
    const id = get().currentConversationId
    if (id && !pendingHistoryWrites.length) {
      const full = await window.api.historyGet('conversation', id)
      if (revision === historyListRevision && get().currentConversationId === id && !pendingHistoryWrites.length && full.success && full.data) set(state => ({ history: [full.data as HistoryItem, ...state.history.filter(item => item.id !== id)].slice(0, 100) }))
    }
  },
  loadMoreHistory: async () => {
    const result = await window.api.historyGetPage(get().historyList.length, 100)
    if (!result.success) { set({ historyReadWarning: result.error || '读取历史失败' }); return }
    set(state => ({ historyList: [...state.historyList, ...(result.data || []).filter(item => !state.historyList.some(old => old.id === item.id))], historyLoadedCount: state.historyList.length + (result.data?.length || 0) }))
  },
  loadMoreSummaryHistory: async () => {
    const result = await window.api.summaryHistoryGetPage(get().summaryHistoryList.length, 100)
    if (!result.success) { set({ historyReadWarning: result.error || '读取总结历史失败' }); return }
    set(state => ({ summaryHistoryList: [...state.summaryHistoryList, ...(result.data || []).filter(item => !state.summaryHistoryList.some(old => old.id === item.id))], summaryHistoryLoadedCount: state.summaryHistoryList.length + (result.data?.length || 0) }))
  },
  recordConversationTurn: async (conversationId, turn) => {
    const item = get().history.find(history => history.id === conversationId)
    if (!item) return
    const turns = item.turns.some(old => old.turnId === turn.turnId)
      ? item.turns.map(old => {
          if (old.turnId !== turn.turnId) return old
          const mergedByPane =
            old.responsesByPane || turn.responsesByPane
              ? { ...(old.responsesByPane ?? {}), ...(turn.responsesByPane ?? {}) }
              : undefined
          const participantMap = new Map((old.participants ?? []).map(p => [p.paneId, p]))
          for (const participant of turn.participants ?? []) participantMap.set(participant.paneId, participant)
          return {
            ...old,
            ...turn,
            responses: { ...old.responses, ...turn.responses },
            ...(mergedByPane ? { responsesByPane: mergedByPane } : {}),
            ...(turn.participants ? { participants: [...participantMap.values()] } : {})
          }
        })
      : [...item.turns, turn]
    set(state => ({ history: state.history.map(old => old.id === conversationId ? { ...old, turns, updatedAt: Date.now() } : old) }))
    await writeHistory(() => window.api.historyUpdate('conversation', conversationId, { turns: [turn] }))
  },


  isSending: false,
  lastSendResults: [],
  textInserted: false,
  setTextInserted: (inserted: boolean) => set({ textInserted: inserted }),
  activeModels: [],
  setActiveModels: (models: ModelConfig[]) => set({ activeModels: models }),
  isNewSession: true,
  chatSessionVersion: Date.now(),
  currentConversationId: null,
  setCurrentConversationId: (id) => {
    if (id !== get().currentConversationId) get().stopMonitoring()
    set({ currentConversationId: id })
  },
  setNewSession: (isNew: boolean) => {
    if (isNew) get().stopMonitoring()
    // 新会话标记时同步清空当前对话锚点，防止 history[0] 兜底串台（症状 6 根因）
    set({ isNewSession: isNew, ...(isNew ? { currentConversationId: null } : {}) })
    if (isNew) set({ activeModels: [], textInserted: false, chatSessionVersion: Date.now() })
  },

  insertTextToAll: async (message: string): Promise<SendResult[]> => {
    const state = get()
    const { models, webviewRefs, displayMode, productMode, taskAssignmentSlots, debateSlots } = state
    const isSessionActive = !state.isNewSession || state.textInserted
    const targetModels = isSessionActive && state.activeModels.length > 0
      ? state.activeModels
      : getDisplayedModels(models, displayMode, productMode, taskAssignmentSlots, debateSlots)
    if (state.activeModels.length === 0) state.setActiveModels(targetModels)
    const results: SendResult[] = []
    const insertPromises = targetModels.map(async (model, index) => {
      const webviewRef = webviewRefs.get(`slot-${index}`) || webviewRefs.get(model.id)
      if (!webviewRef) return { modelId: model.id, success: false, error: 'Webview 未注册' }
      try {
        const result = await webviewRef.insertText(message)
        return { modelId: model.id, success: result.success, error: result.error }
      } catch (error) {
        return { modelId: model.id, success: false, error: String(error) }
      }
    })
    const insertResults = await Promise.all(insertPromises)
    results.push(...insertResults)
    const successCount = results.filter((r) => r.success).length
    set({ textInserted: successCount > 0 })
    return results
  },

  clearInputToAll: async (): Promise<SendResult[]> => {
    const { models, webviewRefs, displayMode, productMode, taskAssignmentSlots, debateSlots } = get()
    const displayedModels = getDisplayedModels(models, displayMode, productMode, taskAssignmentSlots, debateSlots)
    const results: SendResult[] = []
    const clearPromises = displayedModels.map(async (model, index) => {
      const webviewRef = webviewRefs.get(`slot-${index}`) || webviewRefs.get(model.id)
      if (!webviewRef) return { modelId: model.id, success: false, error: 'Webview 未注册' }
      try {
        const result = await webviewRef.clearInput()
        return { modelId: model.id, success: result.success, error: result.error }
      } catch (error) {
        return { modelId: model.id, success: false, error: String(error) }
      }
    })
    const clearResults = await Promise.all(clearPromises)
    results.push(...clearResults)
    set({ textInserted: false })
    return results
  },

  beginConversation: async ({ successModelIds, currentUrls, productMode, displayMode, title }) => {
    const state = get()
    const { addHistory, updateHistory, history, isNewSession, setNewSession } = state

    // 续写判定基准：按 currentConversationId 查找当前对话，而非 history[0]。
    const lastItem = state.currentConversationId
      ? history.find(h => h.id === state.currentConversationId) ?? null
      : null
    const isNewConv = shouldStartNewConversation(
      currentUrls,
      lastItem?.urls,
      isNewSession
    )

    if (isNewConv) {
      const conversationId = crypto.randomUUID()
      const newItem: HistoryItem = {
        id: conversationId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        models: successModelIds,
        title,
        turns: [],
        urls: currentUrls,
        productMode,
        displayMode,
      }
      await addHistory(newItem)
      setNewSession(false)
      set({ currentConversationId: conversationId })
      return { conversationId, isNew: true, lastItem: null }
    }

    const conversationId = lastItem!.id
    const updatedUrls = { ...lastItem!.urls, ...currentUrls }
    await updateHistory(conversationId, {
      urls: updatedUrls,
      updatedAt: Date.now(),
    })
    set({ currentConversationId: conversationId })
    return { conversationId, isNew: false, lastItem }
  },

  sendMessageToAll: async (message: string): Promise<SendResult[]> => {
    const state = get()
    const { models, webviewRefs, updateHistory, displayMode, productMode, taskAssignmentSlots, debateSlots } = state
    set({ isSending: true, lastSendResults: [] })
    const isSessionActive = !state.isNewSession || state.textInserted
    const targetModels = isSessionActive && state.activeModels.length > 0
      ? state.activeModels
      : getDisplayedModels(models, displayMode, productMode, taskAssignmentSlots, debateSlots)
    if (state.activeModels.length === 0) state.setActiveModels(targetModels)
    get().stopMonitoring()
    // 与 free 通道互斥：模式切换后残留的 free 轮询必须收口，
    // 避免两套键空间的采集器同时活着写历史。
    get().stopFreeMonitoring()
    const targets = await captureResponseTargets(targetModels.map((model, slotIndex) => ({ modelId: model.id, slotIndex })))
    const results: SendResult[] = []
    const sendPromises = targetModels.map(async (model, index) => {
      const webviewRef = webviewRefs.get(`slot-${index}`) || webviewRefs.get(model.id)
      if (!webviewRef) return { modelId: model.id, success: false, error: 'Webview 未注册' }
      try {
        const result = await webviewRef.sendMessage(message)
        return { modelId: model.id, success: result.success, error: result.error }
      } catch (error) {
        return { modelId: model.id, success: false, error: String(error) }
      }
    })
    const sendResults = await Promise.all(sendPromises)
    results.push(...sendResults)
    const successModels = Array.from(new Set(sendResults.filter((r) => r.success).map((r) => r.modelId)))
    const successTargets = targets.filter((_, index) => sendResults[index].success)

    if (successModels.length > 0) {
      // 立即获取当前各平台 URL（用于判定新/旧对话）
      const currentUrls: Record<string, string> = {}
      await Promise.all(
        targets.map(async ({ modelId, slotIndex }) => {
          const ref = get().webviewRefs.get(`slot-${slotIndex}`)
          if (!ref) return
          try {
            const url = ref.getCurrentUrl()
            if (url && url !== 'about:blank') {
              currentUrls[modelId] = url
              currentUrls[`slot-${slotIndex}`] = url
            }
          } catch {
            // 忽略获取失败
          }
        })
      )

      // 共享原语：判定新/旧对话 + 写历史头部
      const { conversationId } = await get().beginConversation({
        // 保存完整窗口顺序；部分发送失败时也不能让成功窗口的槽位前移。
        successModelIds: targetModels.map(model => model.id),
        currentUrls,
        productMode,
        displayMode,
      })

      // 问题先保存；发送前的基线避免把上一轮回复写入本轮。
      const turnId = `${conversationId}-${crypto.randomUUID()}`
      await get().recordConversationTurn(conversationId, { turnId, userMessage: message, timestamp: Date.now(), responses: {} })
      if (!state.isImageGeneration) get().startMonitoring(conversationId, turnId, message, successTargets)

      ;(async () => {
        await sleep(5000)
        if (get().currentConversationId !== conversationId) return
        const urls: Record<string, string> = {}

        await Promise.all(
          successTargets.map(async ({ modelId, slotIndex, webContentsId }) => {
            const ref = get().webviewRefs.get(`slot-${slotIndex}`)
            if (!ref) return
            try {
              const savableUrl = await waitForSavableUrl(modelId, ref)
              if (savableUrl && get().webviewRefs.get(`slot-${slotIndex}`)?.getWebContentsId() === webContentsId) {
                urls[modelId] = savableUrl
                urls[`slot-${slotIndex}`] = savableUrl
              }
            } catch (error) {
              console.error(`获取模型 ${modelId} 的 URL 失败:`, error)
            }
          })
        )

        if (get().currentConversationId === conversationId && get().history.find(item => item.id === conversationId)?.turns.at(-1)?.turnId === turnId && Object.keys(urls).length > 0) {
          await updateHistory(conversationId, { urls })
        }
      })().catch((error) => console.error('异步获取 URL 失败:', error))
    }

    set({ isSending: false, lastSendResults: results })
    return results
  },

  sendToSlot: async (slotIndex, message) => {
    const { webviewRefs } = get()
    const ref = webviewRefs.get(`slot-${slotIndex}`)
    if (!ref) return { success: false, error: `slot-${slotIndex} 未注册` }
    try {
      const r = await ref.sendMessage(message)
      return { success: r.success, error: r.error }
    } catch (err) {
      return { success: false, error: String(err) }
    }
  },
  insertTextToSlot: async (slotIndex, message) => {
    const { webviewRefs } = get()
    const ref = webviewRefs.get(`slot-${slotIndex}`)
    if (!ref) return { success: false, error: `slot-${slotIndex} 未注册` }
    try {
      const r = await ref.insertText(message)
      return { success: r.success, error: r.error }
    } catch (err) {
      return { success: false, error: String(err) }
    }
  },
  getResponseFromSlot: async (slotIndex, timeoutMs = MONITOR_CONFIG.maxMonitorDurationMs, baseline, signal) => {
    const { webviewRefs } = get()
    const ref = webviewRefs.get(`slot-${slotIndex}`)
    if (!ref) return ''
    const webContentsId = ref.getWebContentsId()
    if (webContentsId === null) return ''
    const conversationId = get().currentConversationId
    const modelId = get().debateSlots[slotIndex]
    const canonical = (url: string): string => modelId === 'gemini' ? normalizeGeminiConversationUrl(url) : normalizeUrl(url)
    let sourceUrl = isSavableSessionUrl(modelId, ref.getCurrentUrl()) ? canonical(ref.getCurrentUrl()) : ''
    const sourceChanged = (): boolean => {
      const url = ref.getCurrentUrl()
      // gemini 账号前缀会在页面内漂移，同源判定只看会话 ID，避免误判本轮结束
      if (sourceUrl && !isSameConversation(modelId, url, sourceUrl)) return true
      if (!sourceUrl && isSavableSessionUrl(modelId, url)) sourceUrl = canonical(url)
      return false
    }
    const base = (baseline ?? '').trim()
    const deadline = Date.now() + timeoutMs
    const pollInterval = 500
    const stableThreshold = 3 // 连续 3 次相同 ≈ 1.5s 无变化；只读采集会排除仍在生成的页面。
    let last = ''
    let stableCount = 0
    while (Date.now() < deadline) {
      const currentRef = get().webviewRefs.get(`slot-${slotIndex}`)
      const isCurrent = (): boolean => !signal?.aborted && get().productMode === 'debate' && get().currentConversationId === conversationId && get().debateState.phase === 'running' && get().webviewRefs.get(`slot-${slotIndex}`)?.getWebContentsId() === webContentsId && !sourceChanged()
      if (!currentRef || !isCurrent()) return ''
      const cur = await readPassiveResponse(currentRef, Math.min(10000, Math.max(0, deadline - Date.now())))
      if (Date.now() >= deadline || !isCurrent()) return ''
      // 仅当 cur 非空且与基线不同才视为新回复候选，避免把上一轮旧回复（或瞬时空值）
      // 误判为新回复。基线为空时要求 cur 非空；基线为旧回复时 cur===base 不计入稳定。
      if (cur && cur !== base) {
        if (cur === last) {
          stableCount++
          if (stableCount >= stableThreshold) return cur
        } else {
          stableCount = 0
        }
      } else {
        // cur 为空或等于基线：尚未出现新回复，重置稳定计数继续等
        stableCount = 0
      }
      last = cur
      await new Promise((r) => setTimeout(r, pollInterval))
    }
    // 超时：到 deadline 仍未出现「不同于基线且稳定」的新回复 → 一律返回空，交由调用方中止
    return ''
  },
  clearInputOfSlot: async (slotIndex) => {
    const { webviewRefs } = get()
    const ref = webviewRefs.get(`slot-${slotIndex}`)
    if (ref) await ref.clearInput().catch(() => {})
  },

  getAllResponses: async (options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<Record<string, string>> => {
    const state = get()
    const { models, webviewRefs, displayMode, productMode, taskAssignmentSlots, debateSlots } = state
    const responses: Record<string, string> = {}
    const timeoutMs = options?.timeoutMs ?? 10000
    const signal = options?.signal

    // free_workbench 模式：按 paneId 键采集（3.2(4).2 契约）。
    // freeWorkbenchStore 反向 import appStore 存在循环依赖，经 freeStoreBridge 零依赖桥取状态。
    if (productMode === 'free_workbench') {
      const livePanes = listFreePanesLive() ?? []
      const paneIds = livePanes.filter((pane) => pane.type === 'ai').map((pane) => pane.paneId)
      await Promise.all(
        paneIds.map(async (paneId) => {
          if (signal?.aborted) return
          const ref = get().webviewRefs.get(paneId)
          if (!ref) return
          try {
            const response = await Promise.race([
              ref.getLatestResponse().catch(() => ''),
              new Promise<string>((resolve) => {
                const timer = setTimeout(() => resolve(''), timeoutMs)
                if (signal) {
                  signal.addEventListener('abort', () => {
                    clearTimeout(timer)
                    resolve('')
                  }, { once: true })
                }
              })
            ])
            if (!signal?.aborted && response && response.trim()) responses[paneId] = response
          } catch {
            // 单面板失败不影响其他面板
          }
        })
      )
      return responses
    }

    const isSessionActive = !state.isNewSession || state.textInserted
    const targetModels = isSessionActive && state.activeModels.length > 0
      ? state.activeModels
      : getDisplayedModels(models, displayMode, productMode, taskAssignmentSlots, debateSlots)

    await Promise.all(
      targetModels.map(async (model) => {
        if (signal?.aborted) return
        const webviewRef = webviewRefs.get(model.id)
        if (webviewRef) {
          try {
            const fetchPromise = webviewRef.getLatestResponse()
            const timeoutPromise = new Promise<string>((_, reject) => {
              const timer = setTimeout(() => reject(new Error(`获取 ${model.name} 回复超时`)), timeoutMs)
              if (signal) {
                const abortHandler = () => {
                  clearTimeout(timer)
                  reject(new Error('已取消获取'))
                }
                signal.addEventListener('abort', abortHandler, { once: true })
              }
            })
            const response = await Promise.race([fetchPromise, timeoutPromise])
            if (!signal?.aborted && response) {
              responses[model.id] = response
            }
          } catch (error) {
            if (!signal?.aborted) {
              console.error(`获取 ${model.name} 回复失败或超时:`, error)
            }
          }
        }
      })
    )
    return responses
  },

  isUploading: false,
  uploadProgress: {},

  uploadFileToAll: async (fileData: FileUploadData): Promise<SendResult[]> => {
    const { models, webviewRefs, displayMode, productMode, taskAssignmentSlots, debateSlots } = get()
    const displayedModels = getDisplayedModels(models, displayMode, productMode, taskAssignmentSlots, debateSlots)
    const results: SendResult[] = []
    const initialProgress: Record<string, 'pending' | 'uploading' | 'success' | 'error'> = {}
    displayedModels.forEach((model) => { initialProgress[model.id] = 'pending' })
    set({ isUploading: true, uploadProgress: initialProgress })
    const uploadPromises = displayedModels.map(async (model, index) => {
      const webviewRef = webviewRefs.get(`slot-${index}`) || webviewRefs.get(model.id)
      if (!webviewRef) return { modelId: model.id, success: false, error: 'Webview 未注册' }
      try {
        set((state) => ({ uploadProgress: { ...state.uploadProgress, [model.id]: 'uploading' } }))
        const result = await webviewRef.uploadFile(fileData)
        set((state) => ({ uploadProgress: { ...state.uploadProgress, [model.id]: result.success ? 'success' : 'error' } }))
        return { modelId: model.id, success: result.success, error: result.error }
      } catch (error) {
        set((state) => ({ uploadProgress: { ...state.uploadProgress, [model.id]: 'error' } }))
        return { modelId: model.id, success: false, error: String(error) }
      }
    })
    const uploadResults = await Promise.all(uploadPromises)
    results.push(...uploadResults)
    set({ isUploading: false })
    return results
  },

  isDeepResearch: false,
  setDeepResearch: (enabled: boolean) => set({ isDeepResearch: enabled }),

  enableDeepResearchForAll: async (): Promise<SendResult[]> => {
    const { models, webviewRefs, displayMode, productMode, taskAssignmentSlots, debateSlots } = get()
    const displayedModels = getDisplayedModels(models, displayMode, productMode, taskAssignmentSlots, debateSlots)
    const results: SendResult[] = []
    const enablePromises = displayedModels.map(async (model, index) => {
      if (!DEEP_RESEARCH_SUPPORTED_MODEL_IDS.has(model.id)) {
        return { modelId: model.id, success: false, error: DEEP_RESEARCH_UNSUPPORTED_ERROR }
      }
      const webviewRef = webviewRefs.get(`slot-${index}`) || webviewRefs.get(model.id)
      if (!webviewRef) return { modelId: model.id, success: false, error: 'Webview 未注册' }
      try {
        const result = await webviewRef.enableDeepResearch()
        return { modelId: model.id, success: result.success, error: result.error }
      } catch (error) {
        return { modelId: model.id, success: false, error: String(error) }
      }
    })
    const enableResults = await Promise.all(enablePromises)
    results.push(...enableResults)
    return results
  },

  disableDeepResearchForAll: async (): Promise<SendResult[]> => {
    const { models, webviewRefs, displayMode, productMode, taskAssignmentSlots, debateSlots } = get()
    const displayedModels = getDisplayedModels(models, displayMode, productMode, taskAssignmentSlots, debateSlots)
    const results: SendResult[] = []
    const disablePromises = displayedModels.map(async (model, index) => {
      if (!DEEP_RESEARCH_SUPPORTED_MODEL_IDS.has(model.id)) {
        return { modelId: model.id, success: false, error: DEEP_RESEARCH_UNSUPPORTED_ERROR }
      }
      const webviewRef = webviewRefs.get(`slot-${index}`) || webviewRefs.get(model.id)
      if (!webviewRef) return { modelId: model.id, success: false, error: 'Webview 未注册' }
      try {
        const result = await webviewRef.disableDeepResearch()
        return { modelId: model.id, success: result.success, error: result.error }
      } catch (error) {
        return { modelId: model.id, success: false, error: String(error) }
      }
    })
    const disableResults = await Promise.all(disablePromises)
    results.push(...disableResults)
    return results
  },

  isImageGeneration: false,
  setImageGeneration: (enabled: boolean) => set({ isImageGeneration: enabled }),

  extractImagesFromAll: async (): Promise<ExtractImagesResult[]> => {
    const { models, webviewRefs, displayMode, productMode, taskAssignmentSlots, debateSlots } = get()
    const displayedModels = getDisplayedModels(models, displayMode, productMode, taskAssignmentSlots, debateSlots)
    const extractPromises = displayedModels.map(async (model, index) => {
      const webviewRef = webviewRefs.get(`slot-${index}`) || webviewRefs.get(model.id)
      if (!webviewRef) return { modelId: model.id, wcId: null, images: [], error: 'Webview 未注册' }
      try {
        const result = await webviewRef.extractGeneratedImages()
        return { modelId: model.id, wcId: result.wcId, images: result.images, error: result.error }
      } catch (error) {
        return { modelId: model.id, wcId: null, images: [], error: String(error) }
      }
    })
    return Promise.all(extractPromises)
  },

  triggerNativeDownloads: async (dryRun = false): Promise<Array<{ modelId: string; wcId: number | null; clicked: number; error?: string }>> => {
    const { models, webviewRefs, displayMode, productMode, taskAssignmentSlots, debateSlots } = get()
    const displayedModels = getDisplayedModels(models, displayMode, productMode, taskAssignmentSlots, debateSlots)
    const downloadPromises = displayedModels.map(async (model, index) => {
      const webviewRef = webviewRefs.get(`slot-${index}`) || webviewRefs.get(model.id)
      if (!webviewRef) return { modelId: model.id, wcId: null, clicked: 0, error: 'Webview 未注册' }
      try {
        const result = await webviewRef.clickDownloadButtons(dryRun)
        return { modelId: model.id, wcId: result.wcId, clicked: result.clicked, error: result.error }
      } catch (error) {
        return { modelId: model.id, wcId: null, clicked: 0, error: String(error) }
      }
    })
    return Promise.all(downloadPromises)
  },


  currentPage: 'main',
  setCurrentPage: (page: 'main' | 'summary' | 'settings' | 'quick' | 'diagnostics') => set({ currentPage: page }),
  settingsReturnPage: 'main',
  openSettings: (targetPage?: SettingsPageId | LegacySettingsPageId, anchor?: string) => set((state) => {
    const target = resolveSettingsDeepLink(targetPage, anchor)
    return {
      settingsReturnPage: state.currentPage === 'summary' ? 'summary' : 'main',
      currentPage: 'settings',
      pendingSettingsPage: target.page,
      pendingSettingsAnchor: target.anchor
    }
  }),
  closeSettings: () => set((state) => ({
    currentPage: state.currentPage === 'settings' ? state.settingsReturnPage : state.currentPage
  })),
  pendingSettingsPage: null,
  pendingSettingsAnchor: null,
  clearPendingSettingsPage: () => set({ pendingSettingsPage: null, pendingSettingsAnchor: null }),

  isHistoryOpen: false,
  setHistoryOpen: (open: boolean) => set({ isHistoryOpen: open }),

  pendingHistoryRestore: null,
  setPendingHistoryRestore: (item: HistoryItem | null) => set({ pendingHistoryRestore: item }),

  pendingSummarySession: null,
  setPendingSummarySession: (data: SummarySessionInit | null) => set({ pendingSummarySession: data }),

  // 自动化 IPC 核心实现（供 CLI 驱动场景使用，不影响 UI Webview 发送路径）
  automationSendPrompt: async (platformId: string, prompt: string, collectDelayMs?: number): Promise<{ success: boolean; data?: string; error?: string }> => {
    if (!window.api?.automationSendPrompt) {
      return { success: false, error: 'automationSendPrompt IPC 未就绪' }
    }
    return window.api.automationSendPrompt(platformId, prompt, collectDelayMs)
  },

  automationCollect: async (platformId: string): Promise<{ success: boolean; data?: string; error?: string }> => {
    if (!window.api?.automationCollect) {
      return { success: false, error: 'automationCollect IPC 未就绪' }
    }
    return window.api.automationCollect(platformId)
  },


  // 监控状态（不持久化）
  monitor: {
    isMonitoring: false,
    currentConversationId: null,
    currentTurn: null,
    intervalId: null,
    startTime: 0,
  },

  startMonitoring: (conversationId, turnId, userMessage, targets) => {
    const { monitor } = get()

    // 如果已有轮询器在运行，先停止并兜底写上一轮
    // stopMonitoring 读取的是旧 monitor.currentConversationId（指向旧会话），
    // 在下方 set 新 turn 之前调用，故能正确定位旧 historyItem 落盘
    if (monitor.intervalId) {
      get().stopMonitoring()
    }

    // 初始化各平台监控状态
    const platforms: Record<string, PlatformMonitorState> = {}
    for (const target of targets) {
      platforms[`slot-${target.slotIndex}`] = {
        ...target,
        lastContent: '',
        stableCount: 0,
        isComplete: false,
      }
    }

    const turnMonitor: TurnMonitor = {
      turnId,
      userMessage,
      platforms,
    }

    // 启动轮询
    const intervalId = setInterval(() => {
      get().pollPlatforms()
    }, MONITOR_CONFIG.pollIntervalMs)

    set({
      monitor: {
        isMonitoring: true,
        currentConversationId: conversationId,
        currentTurn: turnMonitor,
        intervalId,
        startTime: Date.now(),
        productMode: get().productMode,
      },
      // 持久态锚点与监控态同步：监控结束后 monitor.currentConversationId 会清空，
      // 但本字段保留，供后续"当前对话"查询（替代 history[0] 兜底）
      currentConversationId: conversationId,
    })
  },

  stopMonitoring: () => {
    const { monitor } = get()
    if (monitor.intervalId) {
      clearInterval(monitor.intervalId)
    }
    // 兜底：停止前补写一次当前 turn，防止最后一次内容变化未落盘
    // 必须在 set 重置 currentTurn=null 之前调用；saveCurrentTurn 对 currentTurn 为 null 时安全 early return
    // forceFlush=true：停止/中止时绕过节流立即落盘，不丢数据
    get().saveCurrentTurn(true)
    set({
      monitor: {
        isMonitoring: false,
        currentConversationId: null,
        currentTurn: null,
        intervalId: null,
        startTime: 0,
      },
    })
  },

  pollPlatforms: async () => {
    const { monitor } = get()
    if (!monitor.isMonitoring || !monitor.currentTurn || monitor.isPolling) return
    if (get().productMode !== monitor.productMode || get().currentConversationId !== monitor.currentConversationId) {
      get().stopMonitoring()
      return
    }

    // 超时检测：统一收口到 stopMonitoring（其内部已兜底写），避免双写
    if (Date.now() - monitor.startTime > MONITOR_CONFIG.maxMonitorDurationMs) {
      get().stopMonitoring()
      return
    }

    let anyChanged = false // 脏标记：本轮是否有平台内容/完成态变化
    const urls: Record<string, string> = {}
    const isCurrent = (): boolean => get().monitor === monitor && get().currentConversationId === monitor.currentConversationId && get().productMode === monitor.productMode
    monitor.isPolling = true
    try {
      for (const [slotKey, state] of Object.entries(monitor.currentTurn.platforms)) {
        if (state.isComplete) continue
        const ref = get().webviewRefs.get(slotKey)
        const matchesSource = (): boolean => {
          if (!ref || state.webContentsId === null || get().webviewRefs.get(slotKey)?.getWebContentsId() !== state.webContentsId) return false
          return !state.sourceUrl || isSameConversation(state.modelId, ref.getCurrentUrl(), state.sourceUrl)
        }
        if (!ref || !matchesSource()) {
          state.isComplete = true
          anyChanged = true
          continue
        }
        try {
          const content = await readPassiveResponse(ref)
          if (!isCurrent()) return
          if (!matchesSource()) { state.isComplete = true; anyChanged = true; continue }
          // 空值可能表示生成中或读取失败，不能覆盖已采集内容或累计稳定次数。
          if (!content || content === state.baseline) { state.stableCount = 0; continue }
          const url = ref.getCurrentUrl()
          if (!state.sourceUrl && isSavableSessionUrl(state.modelId, url)) state.sourceUrl = canonicalConversationUrl(state.modelId, url)
          if (isSavableSessionUrl(state.modelId, url)) {
            const savedUrls = get().history.find(item => item.id === monitor.currentConversationId)?.urls
            if (savedUrls?.[slotKey] !== url) { urls[slotKey] = url; urls[state.modelId] ??= url }
          }
          if (content !== state.lastContent) {
            state.lastContent = content
            state.stableCount = 0
            anyChanged = true
          } else if (++state.stableCount >= MONITOR_CONFIG.stableThreshold) {
            state.isComplete = true
            anyChanged = true
          }
        } catch {
          state.stableCount = 0
        }
      }
      if (!isCurrent()) return
      if (Object.keys(urls).length) void get().updateHistory(monitor.currentConversationId!, { urls })
      if (anyChanged) get().saveCurrentTurn()
      if (Object.values(monitor.currentTurn.platforms).every(state => state.isComplete)) {
        get().stopMonitoring()
      }
    } finally {
      monitor.isPolling = false
    }
  },

  updatePlatformAnswer: (modelId: string, text: string, isComplete?: boolean) => {
    const { monitor, saveCurrentTurn } = get()
    if (!monitor.isMonitoring || !monitor.currentTurn) return
    const slotKey = Object.keys(monitor.currentTurn.platforms).find(key => monitor.currentTurn?.platforms[key].modelId === modelId)
    const platform = slotKey ? monitor.currentTurn.platforms[slotKey] : undefined
    if (!platform) return

    set({
      monitor: {
        ...monitor,
        currentTurn: {
          ...monitor.currentTurn,
          platforms: {
            ...monitor.currentTurn.platforms,
            [slotKey!]: {
              ...platform,
              lastContent: text,
              isComplete: isComplete ?? platform.isComplete,
              stableCount: 0 // Reset stable count since it just updated via network
            }
          }
        }
      }
    })
    saveCurrentTurn()
  },

  saveCurrentTurn: (forceFlush) => {
    const { monitor, history } = get()
    if (!monitor.currentTurn || !monitor.currentConversationId) return

    const { currentConversationId, currentTurn } = monitor
    const historyItem = history.find(h => h.id === currentConversationId)
    if (!historyItem) return

    // 构建 responses（只包含有内容的平台）
    const responses: Record<string, string> = {}
    for (const [slotKey, state] of Object.entries(currentTurn.platforms)) {
      if (state.lastContent) {
        responses[slotKey] = state.lastContent
        responses[state.modelId] ??= state.lastContent
      }
    }

    // 查找是否已有同 turn
    const existingTurnIndex = historyItem.turns.findIndex(
      t => t.turnId === currentTurn.turnId
    )

    const turn: ConversationTurn = {
      turnId: currentTurn.turnId,
      userMessage: currentTurn.userMessage,
      timestamp: existingTurnIndex >= 0 ? historyItem.turns[existingTurnIndex].timestamp : Date.now(),
      responses: { ...(existingTurnIndex >= 0 ? historyItem.turns[existingTurnIndex].responses : {}), ...responses },
    }

    const newTurns = existingTurnIndex >= 0
      ? historyItem.turns.map((t, i) => (i === existingTurnIndex ? turn : t))
      : [...historyItem.turns, turn]

    const updatedItem: HistoryItem = {
      ...historyItem,
      turns: newTurns,
      updatedAt: Date.now(),
    }

    const newHistory = history.map(h =>
      h.id === currentConversationId ? updatedItem : h
    )

    // 内存始终更新（UI 需要实时反映最新内容）
    set({ history: newHistory })

    // 节流写盘：流式中每 10s 落盘一次；forceFlush=true（监控结束/中止/完成）时立即写
    const now = Date.now()
    const shouldPersist = forceFlush || (now - historyPersistLastTs >= HISTORY_PERSIST_MIN_INTERVAL)
    if (shouldPersist) {
      void writeHistory(() => window.api.historyUpdate('conversation', currentConversationId, { turns: [turn] }))
      historyPersistLastTs = now
    }
  },

  flushAllHistoryMonitoring: async (options) => {
    get().saveCurrentTurn(true)
    get().saveFreeCurrentTurn(true)
    await waitForHistoryWritesIdle()
    if (options?.requireSaved && discardedHistoryWrite) {
      throw new Error('历史记录存在未确认写入，无法安全重启更新')
    }
  },

  // ── 自由工作台统一发送与 Detach-on-Mutate 无锁历史实现 ──────────────
  freeSessionId: null,
  freeMonitor: {
    isMonitoring: false,
    conversationId: null,
    currentTurn: null,
    intervalId: null,
    startTime: 0
  },

  sendFreeUnified: async ({ message, targets, forceNew }) => {
    const state = get()
    // 新轮开始前兜底冲刷两条通道的在途采集（slot 与 free 生命周期互斥）
    state.stopMonitoring()
    state.stopFreeMonitoring()
    // LRU 活跃打点（Governor 配额裁决依据）：发送即最近活跃
    const sendNow = Date.now()
    for (const target of targets) {
      state.activeWebviewTimes.set(target.paneId, sendNow)
    }

    // 快照：paneId + webContentsId + modelId + canonicalUrl + baseline（3.2）
    const snapshots: FreeParticipantSnapshot[] = await Promise.all(
      targets.map(async (target) => {
        const ref = get().webviewRefs.get(target.paneId)
        const webContentsId = ref?.getWebContentsId() ?? null
        const baseline = ref ? await readPassiveResponse(ref) : ''
        const url = ref?.getCurrentUrl() || ''
        return {
          paneId: target.paneId,
          modelId: target.modelId,
          displayLabel: target.displayLabel,
          webContentsId,
          baseline,
          canonicalUrl: isSavableSessionUrl(target.modelId, url)
            ? canonicalConversationUrl(target.modelId, url)
            : ''
        }
      })
    )

    // Auto-Append vs Auto-Fork 判定（3.2(3)）
    const currentSessionId = get().freeSessionId
    const lastItem = currentSessionId
      ? get().history.find((h) => h.id === currentSessionId) ?? null
      : null
    const lastTurn = lastItem?.turns?.[lastItem.turns.length - 1]
    const decision = decideFreeContinuation({
      freeSessionId: currentSessionId,
      forceNew: Boolean(forceNew),
      snapshots,
      lastTurnParticipants: lastTurn?.participants
    })

    const results: FreeSendResult[] = await Promise.all(
      targets.map(async (target) => {
        const ref = get().webviewRefs.get(target.paneId)
        if (!ref) return { paneId: target.paneId, modelId: target.modelId, success: false, error: '面板 Webview 未就绪' }
        try {
          const result = await ref.sendMessage(message)
          return { paneId: target.paneId, modelId: target.modelId, success: result.success, error: result.error }
        } catch (error) {
          return { paneId: target.paneId, modelId: target.modelId, success: false, error: String(error) }
        }
      })
    )

    const successSnapshots = snapshots.filter((snap) =>
      results.some((r) => r.paneId === snap.paneId && r.success)
    )
    if (successSnapshots.length === 0) return results

    // 会话头部：fork 新建 HistoryItem，append 复用当前 freeSessionId
    let conversationId: string
    if (decision.kind === 'fork') {
      conversationId = crypto.randomUUID()
      const newItem: HistoryItem = {
        id: conversationId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        models: Array.from(new Set(targets.map((t) => t.modelId))),
        title: message.slice(0, 48),
        turns: [],
        urls: {},
        productMode: 'free_workbench'
      }
      await get().addHistory(newItem)
    } else {
      conversationId = currentSessionId!
    }
    set({ freeSessionId: conversationId })

    // 首轮问题先落盘：participants 全量 pending，回复为空
    const turnId = `${conversationId}-${crypto.randomUUID()}`
    const initialParticipants: TurnParticipant[] = successSnapshots.map((snap) => ({
      paneId: snap.paneId,
      modelId: snap.modelId,
      displayLabel: snap.displayLabel,
      ...(snap.canonicalUrl ? { sourceUrl: snap.canonicalUrl } : {}),
      status: 'pending'
    }))
    await get().recordConversationTurn(conversationId, {
      turnId,
      userMessage: message,
      timestamp: Date.now(),
      participants: initialParticipants,
      responsesByPane: {},
      responses: {}
    })

    get().startFreeMonitoring({
      conversationId,
      turnId,
      userMessage: message,
      snapshots: successSnapshots
    })
    return results
  },

  startFreeMonitoring: ({ conversationId, turnId, userMessage, snapshots }) => {
    if (get().freeMonitor.intervalId) get().stopFreeMonitoring()

    const panes: Record<string, FreePaneMonitorState> = {}
    for (const snap of snapshots) {
      panes[snap.paneId] = {
        paneId: snap.paneId,
        modelId: snap.modelId,
        displayLabel: snap.displayLabel,
        webContentsId: snap.webContentsId,
        baseline: snap.baseline,
        sourceUrl: snap.canonicalUrl,
        status: 'pending',
        lastContent: '',
        stableCount: 0,
        urlCapturedAt: snap.canonicalUrl ? Date.now() : null
      }
    }

    const intervalId = setInterval(() => {
      void get().pollFreePanes()
    }, MONITOR_CONFIG.pollIntervalMs)

    set({
      freeMonitor: {
        isMonitoring: true,
        conversationId,
        currentTurn: { turnId, userMessage, timestamp: Date.now(), panes },
        intervalId,
        startTime: Date.now()
      }
    })
  },

  stopFreeMonitoring: (reason) => {
    const { freeMonitor } = get()
    if (freeMonitor.intervalId) clearInterval(freeMonitor.intervalId)
    // 超时收尾：未完成且未脱钩的 pane 标记 timeout，终态随兜底写盘落库
    if (reason?.timeout && freeMonitor.currentTurn) {
      for (const pane of Object.values(freeMonitor.currentTurn.panes)) {
        if (pane.status === 'pending' || pane.status === 'streaming') pane.status = 'timeout'
      }
    }
    get().saveFreeCurrentTurn(true)
    set({
      freeMonitor: {
        isMonitoring: false,
        conversationId: null,
        currentTurn: null,
        intervalId: null,
        startTime: 0
      }
    })
  },

  pollFreePanes: async () => {
    const { freeMonitor } = get()
    if (!freeMonitor.isMonitoring || !freeMonitor.currentTurn || freeMonitor.isPolling) return

    // 5 分钟超时统一收口到 stopFreeMonitoring（内部兜底写）
    if (Date.now() - freeMonitor.startTime > MONITOR_CONFIG.maxMonitorDurationMs) {
      get().stopFreeMonitoring({ timeout: true })
      return
    }

    const monitor = freeMonitor
    const isCurrent = (): boolean => get().freeMonitor === monitor
    monitor.isPolling = true
    let anyChanged = false
    // 本 tick 出现新的 detached：终态变化必须立即落盘（绕过节流），防进程退出窗口期丢状态
    let detachedThisTick = false
    const urls: Record<string, string> = {}

    try {
      for (const pane of Object.values(monitor.currentTurn!.panes)) {
        if (pane.status === 'complete' || pane.status === 'detached' || pane.status === 'timeout') continue
        const ref = get().webviewRefs.get(pane.paneId)
        const wcMismatch =
          !ref || pane.webContentsId === null || ref.getWebContentsId() !== pane.webContentsId
        // 活面板 modelId 与发送快照一致性兜底（3.2(2)）：切模型走 loadURL 不换
        // webContentsId，wcMismatch 恒 false；豆包这类 !isSavableSessionUrl 平台
        // sourceUrl 为空时 matchesSource 只剩 wc 判定 → 缺这层校验会拿豆包选择器
        // 打 chatgpt 页面永久卡 pending。store 级入口（setAiModel/closePane）虽有
        // 自救脱钩，旁路/竞态仍需轮询兜底；桥未注册（null）时跳过该校验。
        const live = readFreePaneLive(pane.paneId)
        const modelMismatch =
          live !== null && (!live.exists || live.type !== 'ai' || live.modelId !== pane.modelId)
        const matchesSource = (): boolean =>
          !wcMismatch &&
          !modelMismatch &&
          (!pane.sourceUrl || isSameConversation(pane.modelId, ref!.getCurrentUrl(), pane.sourceUrl))
        // webview 重挂载/模型切换/关闭面板：webContentsId 变化或 ref 注销 → 局部脱钩。
        // 已采内容保留（上一 tick 已节流落盘），本 pane 标 detached，其余继续。
        if (wcMismatch || modelMismatch || !matchesSource()) {
          pane.status = 'detached'
          anyChanged = true
          detachedThisTick = true
          continue
        }
        try {
          const content = await readPassiveResponse(ref!)
          if (!isCurrent()) return
          if (!matchesSource()) {
            pane.status = 'detached'
            anyChanged = true
            detachedThisTick = true
            continue
          }
          // 机会式 canonicalUrl 捕获：首轮发送后 SPA 才会跳转出可保存会话地址；
          // 异步回写前已用 paneId + webContentsId 校验，切模型/重挂载不会再污染（3.2(2)）
          const url = ref!.getCurrentUrl()
          if (!pane.sourceUrl && isSavableSessionUrl(pane.modelId, url)) {
            pane.sourceUrl = canonicalConversationUrl(pane.modelId, url)
            pane.urlCapturedAt = Date.now()
            anyChanged = true
          }
          if (pane.sourceUrl && isSavableSessionUrl(pane.modelId, url)) {
            const canonical = canonicalConversationUrl(pane.modelId, url)
            const savedUrls = get().history.find((item) => item.id === monitor.conversationId)?.urls
            if (canonical && savedUrls?.[pane.paneId] !== canonical) {
              urls[pane.paneId] = canonical
              urls[pane.modelId] ??= canonical
            }
          }
          // 空值=页面尚未产出/读取失败：不覆盖已采内容、不累计稳定次数
          if (!content || content === pane.baseline) {
            pane.stableCount = 0
            continue
          }
          // !isSavableSessionUrl 平台（如豆包 /chat 静态路径）无法靠 URL 侦测"新对话"：
          // 采集期间内容应单调增长；若显著塌缩（用户点了新对话/切了会话），
          // 判定该 pane 已离开本轮会话 → 局部脱钩，防串话（最小充分启发式，3.2(3)）。
          if (
            !pane.sourceUrl &&
            pane.lastContent.length >= 200 &&
            content.length < pane.lastContent.length * 0.8
          ) {
            pane.status = 'detached'
            anyChanged = true
            detachedThisTick = true
            continue
          }
          if (pane.status === 'pending') {
            pane.status = 'streaming'
            anyChanged = true
          }
          if (content !== pane.lastContent) {
            pane.lastContent = content
            pane.stableCount = 0
            anyChanged = true
          } else if (++pane.stableCount >= MONITOR_CONFIG.stableThreshold) {
            pane.status = 'complete'
            anyChanged = true
          }
        } catch {
          pane.stableCount = 0
        }
      }
      if (!isCurrent()) return
      if (Object.keys(urls).length && monitor.conversationId) {
        void get().updateHistory(monitor.conversationId, { urls })
      }
      if (anyChanged) get().saveFreeCurrentTurn(detachedThisTick)
      const allSettled = Object.values(monitor.currentTurn!.panes).every(
        (pane) => pane.status === 'complete' || pane.status === 'detached' || pane.status === 'timeout'
      )
      if (allSettled) get().stopFreeMonitoring()
    } finally {
      monitor.isPolling = false
    }
  },

  saveFreeCurrentTurn: (forceFlush) => {
    const { freeMonitor, history } = get()
    if (!freeMonitor.currentTurn || !freeMonitor.conversationId) return
    const { conversationId, currentTurn } = freeMonitor
    const historyItem = history.find((h) => h.id === conversationId)
    if (!historyItem) return

    const participants: TurnParticipant[] = Object.values(currentTurn.panes).map((pane) => ({
      paneId: pane.paneId,
      modelId: pane.modelId,
      displayLabel: pane.displayLabel,
      ...(pane.sourceUrl ? { sourceUrl: pane.sourceUrl } : {}),
      status: pane.status
    }))
    const responsesByPane: Record<string, string> = {}
    for (const pane of Object.values(currentTurn.panes)) {
      if (pane.lastContent) responsesByPane[pane.paneId] = pane.lastContent
    }

    const patch = buildFreeTurnSnapshot({
      turnId: currentTurn.turnId,
      userMessage: currentTurn.userMessage,
      timestamp: currentTurn.timestamp,
      participants,
      responsesByPane
    })

    const existingIndex = historyItem.turns.findIndex((t) => t.turnId === currentTurn.turnId)
    const turn =
      existingIndex >= 0 ? mergeFreeTurn(historyItem.turns[existingIndex], patch) : patch
    const newTurns =
      existingIndex >= 0
        ? historyItem.turns.map((t, i) => (i === existingIndex ? turn : t))
        : [...historyItem.turns, turn]
    const updatedItem: HistoryItem = { ...historyItem, turns: newTurns, updatedAt: Date.now() }
    set({ history: history.map((h) => (h.id === conversationId ? updatedItem : h)) })

    const now = Date.now()
    const shouldPersist = forceFlush || now - historyPersistLastTs >= HISTORY_PERSIST_MIN_INTERVAL
    if (shouldPersist) {
      void writeHistory(() =>
        window.api.historyUpdate('conversation', conversationId, { turns: [turn] })
      )
      historyPersistLastTs = now
    }
  },

  isFreePaneHot: (paneId) => {
    const pane = get().freeMonitor.currentTurn?.panes[paneId]
    if (!pane) return false
    // 热区 = 流式采集中，或尚在等待首轮 canonicalUrl 捕获（pending）
    return pane.status === 'streaming' || pane.status === 'pending'
  },

  detachFreePane: async (paneId) => {
    const monitor = get().freeMonitor
    const pane = monitor.currentTurn?.panes[paneId]
    if (!pane || pane.status === 'detached' || pane.status === 'complete' || pane.status === 'timeout') return

    // 变更前抢救：尽力再读一次当前内容与当下 canonicalUrl，立即落盘
    // 异步窗口内面板可能已被变更/关闭：补 modelId 一致性校验，
    // 活面板已换模型时 webview 里是新平台页面，抢救读取必然跨会话污染 → 跳过读取。
    const ref = get().webviewRefs.get(paneId)
    const live = readFreePaneLive(paneId)
    const liveModelIntact = live === null || (live.exists && live.type === 'ai' && live.modelId === pane.modelId)
    if (
      ref &&
      pane.webContentsId !== null &&
      ref.getWebContentsId() === pane.webContentsId &&
      liveModelIntact
    ) {
      try {
        const content = await readPassiveResponse(ref, 4000)
        if (content && content !== pane.baseline && content.length >= pane.lastContent.length) {
          pane.lastContent = content
        }
      } catch {
        // 读取失败保留已有采集
      }
      const url = ref.getCurrentUrl()
      if (!pane.sourceUrl && isSavableSessionUrl(pane.modelId, url)) {
        pane.sourceUrl = canonicalConversationUrl(pane.modelId, url)
      }
    }
    pane.status = 'detached'
    get().saveFreeCurrentTurn(true)

    // 抢救后若全部面板已定终态，整个监控收尾
    const turn = get().freeMonitor.currentTurn
    if (
      turn &&
      Object.values(turn.panes).every(
        (p) => p.status === 'complete' || p.status === 'detached' || p.status === 'timeout'
      )
    ) {
      get().stopFreeMonitoring()
    }
  },

  resetFreeConversation: async () => {
    // 开启新对话：先对在途监控全量 forceFlush，再归零会话锚点（3.2(3) Auto-Fork 第一条）
    get().stopFreeMonitoring()
    await waitForHistoryWritesIdle().catch(() => undefined)
    set({ freeSessionId: null })
  },

  getFreeResponses: async (targets, options) => {
    const responses: Record<string, string> = {}
    const timeoutMs = options?.timeoutMs ?? 10000
    const signal = options?.signal
    await Promise.all(
      targets.map(async ({ paneId }) => {
        if (signal?.aborted) return
        const ref = get().webviewRefs.get(paneId)
        if (!ref) return
        try {
          const response = await Promise.race([
            ref.getLatestResponse().catch(() => ''),
            new Promise<string>((resolve) => {
              const timer = setTimeout(() => resolve(''), timeoutMs)
              if (signal) {
                signal.addEventListener('abort', () => {
                  clearTimeout(timer)
                  resolve('')
                }, { once: true })
              }
            })
          ])
          if (!signal?.aborted && response && response.trim()) responses[paneId] = response
        } catch {
          // 单面板失败不影响其他面板
        }
      })
    )
    return responses
  },

  registerDiagnosticsRelay: () => {
    const offProbe = window.api.onDiagnosticsProbeRequest(async ({ reqId, modelId, type, options }) => {
      const { webviewRefs } = get()
      const ref = webviewRefs.get(modelId)
      let result: unknown
      if (!ref) {
        result = { ok: false, error: '平台未加载' }
      } else {
        try {
          if (type === 'message') {
            result = await ref.probeMessageContainer()
          } else if (type === 'research') {
            result = await ref.probeResearchMode()
          } else {
            // type === 'pick'：进入检拾模式，options 透传给 picker（缺省 ancestorDepth:8 / childDepth:3）
            result = await ref.probeDomStructure('pick', options)
          }
        } catch (error) {
          result = { ok: false, error: String(error) }
        }
      }
      window.api.diagnosticsProbeResponse(reqId, result)
    })
    const offRun = window.api.onDiagnosticsRunResearchRequest(async ({ reqId, modelId }) => {
      const { webviewRefs } = get()
      const ref = webviewRefs.get(modelId)
      let result: { success: boolean; error?: string }
      if (!ref) {
        result = { success: false, error: '平台未加载' }
      } else {
        try {
          result = await ref.enableDeepResearch()
        } catch (error) {
          result = { success: false, error: String(error) }
        }
      }
      window.api.diagnosticsRunResearchResponse(reqId, result)
    })
    return () => { offProbe(); offRun() }
  },
}))

// 初始化：从本地存储加载配置
export async function initializeStore(): Promise<void> {
  if (typeof window === 'undefined' || !window.api) return

  try {
    // 先迁入旧独立导图到全局导图库，再允许侧栏编辑器初始化；失败时保留旧内容。
    try {
      const legacyMap = localStorage.getItem('multichat_local_mindmap_markdown')
      if (legacyMap) {
        const library = await window.api.mindmapLibraryList()
        const already = library.success && library.data?.global.some(entry => entry.markdown.replace(/\n+$/, '') === legacyMap.replace(/\n+$/, ''))
        if (!already) {
          const created = await window.api.mindmapLibraryCreate('global', { markdown: legacyMap })
          if (created.success && created.data && localStorage.getItem('multichat_local_mindmap_markdown') === legacyMap) localStorage.removeItem('multichat_local_mindmap_markdown')
        } else if (localStorage.getItem('multichat_local_mindmap_markdown') === legacyMap) {
          localStorage.removeItem('multichat_local_mindmap_markdown')
        }
      }
    } catch { console.warn('旧本地导图暂未迁移，原内容已保留') }
    const refreshSummaryPromptsFromDisk = async (): Promise<void> => {
      if (!window.api?.summaryPromptsList) return
      const prompts = await window.api.summaryPromptsList() as SummaryPrompt[]
      const currentApiConfig = useAppStore.getState().apiConfig
      useAppStore.setState({ apiConfig: { ...currentApiConfig, summaryPrompts: prompts } })
    }

    const storedDisplayMode = await window.api.storeGet('displayMode') as DisplayMode | undefined
    const storedTaskAssignmentDisplayMode = await window.api.storeGet('taskAssignmentDisplayMode') as DisplayMode | undefined
    const storedProductMode = await window.api.storeGet('productMode') as ProductMode | undefined
    const storedTaskAssignmentSlots = await window.api.storeGet('taskAssignmentSlots') as string[] | undefined
    const storedDebateSlots = await window.api.storeGet('debateSlots') as [string, string] | undefined
    const storedProductModeConfig = await window.api.storeGet('productModeConfig')
    const storedProductModeConfigVersion = await window.api.storeGet('productModeConfigVersion') as number | undefined

    let initialDisplayMode = storedDisplayMode || useAppStore.getState().displayMode
    if (storedProductMode === 'task_assignment' && initialDisplayMode === 'one') {
      initialDisplayMode = 'two'
    } else if (storedProductMode === 'debate') {
      initialDisplayMode = 'two'
    }

    const needsProductModeMigration =
      typeof storedProductModeConfigVersion !== 'number' ||
      storedProductModeConfigVersion < PRODUCT_MODE_CONFIG_SCHEMA_VERSION
    const productModeConfig = needsProductModeMigration
      ? migrateProductModeConfig(storedProductModeConfig)
      : normalizeProductModeConfig(storedProductModeConfig)
    useAppStore.setState({ productModeConfig })
    if (needsProductModeMigration && window.api?.storeSet) {
      // 先写配置再写版本号：中途失败最多重跑一次幂等迁移，不会跳过迁移
      await window.api.storeSet('productModeConfig', productModeConfig)
      await window.api.storeSet('productModeConfigVersion', PRODUCT_MODE_CONFIG_SCHEMA_VERSION)
    }
    // 持久化模式必须仍是当前生效模式（滤掉已下线的 multi_ai 等失效值）且未被用户隐藏，
    // 否则回落到第一个可见模式（含从未保存过模式的回落逻辑）
    if (storedProductMode && ALL_PRODUCT_MODES.includes(storedProductMode) && !productModeConfig.hidden.includes(storedProductMode)) {
      useAppStore.setState({ productMode: storedProductMode })
    } else if (storedProductMode) {
      const fallback = productModeConfig.order.find(m => !productModeConfig.hidden.includes(m))
      if (fallback) useAppStore.setState({ productMode: fallback })
    }
    if (initialDisplayMode) useAppStore.setState({ displayMode: initialDisplayMode })
    if (storedTaskAssignmentDisplayMode) useAppStore.setState({ taskAssignmentDisplayMode: storedTaskAssignmentDisplayMode === 'one' ? 'two' : storedTaskAssignmentDisplayMode })
    if (storedTaskAssignmentSlots && Array.isArray(storedTaskAssignmentSlots)) {
      useAppStore.setState({ taskAssignmentSlots: storedTaskAssignmentSlots })
    }
    if (storedDebateSlots && Array.isArray(storedDebateSlots) && storedDebateSlots.length === 2) {
      useAppStore.setState({ debateSlots: storedDebateSlots as [string, string] })
    }

    const storedApiConfig = await window.api.storeGet('apiConfig') as StoredApiConfig | undefined
    const seedSummaryPrompts = (storedApiConfig?.summaryPrompts && Array.isArray(storedApiConfig.summaryPrompts) && storedApiConfig.summaryPrompts.length > 0)
      ? storedApiConfig.summaryPrompts
      : defaultSummaryPrompts
    if (storedApiConfig) {
      // API 供应商/模型模式已移除：剥掉旧字段，只保留模板相关配置。
      const { providers: _p, activeProviderId: _a, lastSelectedAgentId: _l, apiKey: _k, baseUrl: _b, ...rest } = storedApiConfig
      const migratedConfig: ApiConfig = {
        ...rest,
        summaryPrompts: defaultSummaryPrompts,
        systemPrompt: (rest.systemPrompt as string | undefined) ?? storedApiConfig.systemPrompt
      }
      useAppStore.setState({ apiConfig: migratedConfig })
      if (window.api?.storeSet) {
        const { summaryPrompts: _summaryPrompts, ...persisted } = migratedConfig
        window.api.storeSet('apiConfig', persisted)
      }
    }

    if (window.api?.summaryPromptsBootstrap) {
      await window.api.summaryPromptsBootstrap(seedSummaryPrompts)
      await refreshSummaryPromptsFromDisk()
      if (window.api?.onSummaryPromptsChanged) {
        window.api.onSummaryPromptsChanged(() => {
          refreshSummaryPromptsFromDisk().catch(() => { })
        })
      }
    }

    await useAppStore.getState().refreshHistoryLists()
    offHistoryChanged?.()
    offHistoryChanged = window.api.onHistoryChanged(() => { void useAppStore.getState().refreshHistoryLists() })

    // 旧版 summaryModels 键已废弃，迁移清理一次（幂等，无该键时静默失败）。
    try { await window.api.storeDelete?.('summaryModels') } catch { /* 无该键时静默 */ }

    // 同时加载 storedModels 和 geminiAccountUrl，合并成一次 setState
    // 避免两次 setState({ models }) 导致 webview src 中途变化而白屏
    const [storedModels, geminiAccountUrl, storedMindmapPlatformId] = await Promise.all([
      window.api.storeGet('models') as Promise<ModelConfig[] | undefined>,
      window.api.storeGet('geminiAccountUrl') as Promise<string | undefined>,
      window.api.storeGet('mindmapPlatformId')
    ])

    let finalModels: ModelConfig[] | null = null
    if (storedModels) {
      const mergedModels: ModelConfig[] = []
      const defaultModelMap = new Map(defaultModels.map(m => [m.id, m]))
      // 以 storedModels 的用户自定义顺序为基准，保留 enabled/hidden 等配置
      storedModels.forEach(storedModel => {
        const defaultModel = defaultModelMap.get(storedModel.id)
        if (defaultModel) {
          mergedModels.push({
            ...defaultModel,
            enabled: storedModel.enabled,
            hidden: Boolean(storedModel.hidden)
          })
          defaultModelMap.delete(storedModel.id)
        }
      })
      // 首次加入 Muse 时跟随 Grok，保留已有平台之间的顺序。
      defaultModelMap.forEach(newModel => {
        const grokIndex = newModel.id === 'muse' ? mergedModels.findIndex(m => m.id === 'grok') : -1
        if (grokIndex >= 0) mergedModels.splice(grokIndex + 1, 0, newModel)
        else mergedModels.push(newModel)
      })
      if (mergedModels.length > 0 && mergedModels.every(m => m.hidden)) {
        mergedModels[0] = { ...mergedModels[0], hidden: false }
      }
      finalModels = mergedModels
    }

    // 将 Gemini 账号 URL 合并到同一批 models 中
    if (geminiAccountUrl) {
      // 存量配置可能存着「带会话 ID + query 的完整页面地址」，加载时归一为账号入口，
      // 否则面板初始 src 会直接指向旧会话，且还原用的账号前缀随最后一次切号漂移。
      const accountUrl = geminiAccountEntryUrl(geminiAccountUrl)
      console.log('[AppStore] 加载保存的 Gemini 账号入口:', accountUrl)
      const base = finalModels ?? defaultModels
      finalModels = base.map(m =>
        m.id === 'gemini' ? { ...m, url: accountUrl } : m
      )
    }

    // 一次性 setState，避免 webview src 中途变化
    if (finalModels) {
      useAppStore.setState({ models: finalModels })
    }
    if (typeof storedMindmapPlatformId === 'string' && useAppStore.getState().models.some(model => model.id === storedMindmapPlatformId)) {
      useAppStore.setState({ mindmapPlatformId: storedMindmapPlatformId })
    }

    if (window.api?.onGeminiAccountSwitched) {
      window.api.onGeminiAccountSwitched((url: string) => {
        // 主进程通知的是「认证/切号完成那一刻的页面 URL」，可能带具体会话 ID 与
        // ?authuser=&pageId= 参数。model.url 是面板初始 src，只能是账号入口——
        // 存成某个会话地址会让每次新开面板都回到那场旧对话，并让还原时的账号
        // 前缀解析随最后一次切号漂移（跨账号串台的来源之一）。
        const accountUrl = geminiAccountEntryUrl(url)
        console.log('[AppStore] 收到 Gemini 账号切换通知，保存账号入口:', accountUrl)
        // 保存到持久化存储
        if (window.api?.storeSet) {
          window.api.storeSet('geminiAccountUrl', accountUrl)
        }
        // 更新当前模型配置
        const currentModels = useAppStore.getState().models
        const updatedModels = currentModels.map(m =>
          m.id === 'gemini' ? { ...m, url: accountUrl } : m
        )
        useAppStore.setState({ models: updatedModels })
      })
    }
  } catch (error) {
    console.error('初始化 store 失败:', error)
  }
}

// 跨窗口状态同步
let isApplyingRemote = false
if (typeof window !== 'undefined') {
  // 开发态调试/验收钩子：与 __freeWorkbenchStore 同款，CDP 裸 import 会拿到幻影副本，
  // 行为验证必须经应用真实加载的同一实例。生产构建静态替换后剔除。
  if (import.meta.env.DEV) {
    (window as unknown as { __appStore?: typeof useAppStore }).__appStore = useAppStore
  }
  useAppStore.subscribe((state, prevState) => {
    if (isApplyingRemote) return
    if (!window.api?.stateSync) return
    const keysToSync: (keyof typeof state)[] = ['activeModels', 'mindmapPlatformId']
    const diff: Record<string, unknown> = {}
    let changed = false
    for (const k of keysToSync) {
      if (state[k] !== prevState[k]) {
        diff[k] = state[k]
        changed = true
      }
    }
    if (changed) {
      window.api.stateSync(diff)
    }
  })

  // 延迟监听，确保 api 就绪
  setTimeout(() => {
    if (window.api?.onStateChangedRemote) {
      window.api.onStateChangedRemote((remoteDiff) => {
        isApplyingRemote = true
        useAppStore.setState(remoteDiff)
        isApplyingRemote = false
      })
    }
  }, 100)
}
