import { create } from 'zustand'
import type { StoreApi, UseBoundStore } from 'zustand'
import {
  WYSIWYG_AUTO_SOURCE_BYTES,
  WYSIWYG_HARD_LIMIT_BYTES
} from '../components/workbench/markdown/largeDocument'
import {
  type WorkbenchFileNode,
  type WorkbenchFileInfo,
  type WorkbenchSearchResult,
  type WorkbenchFileCategory,
  type WorkspaceTagInfo,
  type WorkspaceLinkEntry,
  type WorkspaceUnreferencedImagesSummary,
  type GitStatus,
  type GitActionResult,
  type GitBaselineStatus,
  type WorkbenchCreateFileKind,
  getFileCategory,
  MARKDOWN_EXTENSIONS,
  CREATE_FILE_KIND_DEFAULTS
} from '../../../shared/types/workbench'
import {
  adoptLegacyConversationFrontmatter,
  buildReplyExcerptFrontmatter,
  normalizeConversationFrontmatter,
  upsertConversationFrontmatter
} from '../../../shared/utils/conversationFrontmatter'
import { isConversationUrlForPlatform } from '../../../shared/utils/conversationUrl'
import { defaultSelectors } from '../../../shared/config/selectors'
import {
  looksLikeConversationTranscript,
  stripFrontmatter
} from '../../../shared/utils/noteTranscript'
import { useAppStore } from './appStore'
import { assembleCanvasMarkdown, materializeCanvasFigures } from '../utils/geminiCanvasArtifact'
import type { GeminiCanvasExtractedData } from '../../../shared/types/geminiCanvas'
import {
  acquireWorkspaceRepo,
  releaseWorkspaceRepo,
  getWorkspaceRepo,
  normalizeWorkspaceRootKey,
  type WorkspaceRepo
} from './workbenchRepoPool'
import {
  normalizeDocKey,
  acquireDocLease,
  getDocLease,
  releaseDocLease,
  releaseAllDocLeasesForPane,
  transferDocLease,
  publishDocContent,
  subscribeDocLease
} from './workbenchDocLease'
import {
  recordDocSnapshot,
  clearDocSnapshot,
  renameDocSnapshot,
  hasDocSnapshotUndo,
  hasDocSnapshotRedo,
  stepDocSnapshot,
  runWithoutDocSnapshot
} from './workbenchDocSnapshots'
import {
  LEGACY_FILE_PANE_ID,
  registerMarkdownLikeFlusher,
  registerHtmlEditFlusher,
  registerAnnotationFlusher,
  unregisterPaneFlushers
} from './workbenchFlusherRegistry'
import { setLegacyWorkbenchStoreApi, usePaneStoreSelector } from './workbenchPaneContext'
import {
  activateWorkspaceOwnerAdapter,
  releaseWorkspaceOwnerAdapter
} from '../components/free-workbench/workspaceOwnerAdapter'
import { nextFreeId } from '../../../shared/utils/freeLayout'
import { markBrowserNavigation } from '../services/browserHistoryBridge'
import type { BrowserHistoryNavigationSource } from '../../../shared/types/browserHistory'
import { runPanelDisposer } from '../components/workbench/kbPanelDisposers'
import {
  WORKBENCH_MIN_EDITOR_WIDTH,
  WORKBENCH_BASE_MIN_LEFT_WIDTH,
  WORKBENCH_MAX_LEFT_WIDTH,
  KB_DOCK_WIDTH,
  KB_PRIMARY_WIDTH_DEFAULT,
  KB_PRIMARY_WIDTH_MIN,
  KB_PRIMARY_WIDTH_MAX,
  KB_SECONDARY_BODY_MIN,
  KB_DUAL_PANE_MIN,
  KB_DUAL_PANE_DEFAULT,
  RIGHT_PANE_MIN,
  getWorkbenchRightPaneMaxWidth,
  computeWorkbenchLayout,
  planNarrowLayoutReconcile,
  type NarrowReconcileTrigger
} from '../utils/workbenchLayoutWidth'

export type SaveStatus = 'saved' | 'saving' | 'error' | 'conflict'
export interface SaveActiveFileResult {
  saved: boolean
  reason?: 'oversized' | 'conflict' | 'error' | 'binary' | 'no-active' | 'read-only'
}
export interface DocumentAnnotationFlushResult {
  saved: boolean
  error?: string
}
export type HtmlEditLeaveDecision = 'saved' | 'discarded' | 'cancelled'
export type EditorMode = 'wysiwyg' | 'source'
export type WorkbenchContentWidth = 'narrow' | 'medium' | 'wide'
export type WorkbenchAiAction = 'ask' | 'explain' | 'polish' | 'summarize'
/** @deprecated 槽位化 redesign 后仅作迁移读取的旧类型，勿在新代码使用。 */
export type WorkbenchRightPane = 'ai' | 'mindmap' | null

/** 知识库侧边栏槽位类型（redesign：槽位与类型解耦，详见 docs/workbench/kb-sidebar-slots-redesign-impl-plan.md） */
export type KbSlotType = 'ai' | 'agent' | 'browser' | 'mindmap' | 'terminal'
/** 槽位稳定 id：与位置无关，创建后不再变更；会话内不回收（复用既有'ai'/'ai2'记忆语义）。 */
export type KbSlotId = 'slot1' | 'slot2'
export interface KbSidebarSlot {
  id: KbSlotId
  type: KbSlotType
}

// ---------------------------------------------------------------------------
// 面板实例模型（主/副双栏 redesign，docs/workbench/kb-sidebar-primary-secondary-dev-plan.md）
//
// 面板实例是一等对象：身份（panelId）与位置（主栏/副栏）解耦，
// 换位/收编/交换只是位置字段迁移。保活由「单容器 CSS 排序」承载：
// 全部实例的 React 树永不移动、永不卸载（销毁除外），位置变化纯靠定位类。
// ---------------------------------------------------------------------------

/** 面板实例类型（与旧槽位类型同域） */
export type KbPanelKind = 'ai' | 'agent' | 'browser' | 'mindmap' | 'terminal'

/**
 * 面板实例身份。
 * - ai：平台绑定实例，platform 创建时绑定不可切换（换平台=新开实例），同平台全局至多一个；
 * - agent：会话实例可多开，agentSessionKey 为会话归属键（迁移继承 'ai'/'ai2' 老键）；
 * - browser/terminal/mindmap：单例，全局至多一个实例。
 */
export interface KbPanelInstance {
  id: string
  kind: KbPanelKind
  /** 仅 kind='ai'：绑定的平台 id（appStore.models 的 modelId） */
  platform?: string
  /** 仅 kind='agent'：Agent 会话实例键（agent_pane_prefs/pin 归属），新建实例为 kb-panel-{id} */
  agentSessionKey?: string
  createdAt: number
  /** 最近一次被激活/换位/路由命中的时间：Agent 多实例路由取最新者 */
  lastActiveAt: number
}

/** 面板位置派生态（不存储，由 kbPrimary/kbSecondary 派生） */
export type KbPanelLocation = 'primary' | 'cache' | 'secondary' | 'gone'

// ── 面板实例模型辅助（模块级纯函数；store 动作实现共享） ──

/** 会话内 panelId 防撞计数（时间戳+计数双因子，重启后时间戳天然错位） */
let kbPanelSeqCounter = 0

/** 侧边栏是否存在任何面板实体（宽度预留/可见性判定的语义键——替代旧 slots.length） */
function kbSidebarHasPanels(state: Pick<WorkbenchStoreState, 'kbPanels'>): boolean {
  return Object.keys(state.kbPanels).length > 0
}

/** 副栏展开语义（窗口双栏最小宽度改绑对象——替代旧 slots.length===2） */
function kbSecondaryExpanded(
  state: Pick<WorkbenchStoreState, 'kbSecondary'>,
  sidebarOpen = true
): boolean {
  return sidebarOpen && state.kbSecondary.open && state.kbSecondary.order.length > 0
}

interface KbPositionedState {
  kbPrimary: KbPrimaryState
  kbSecondary: KbSecondaryState
  kbPanels: Record<string, KbPanelInstance>
}

/** 实例活跃打点（换位/激活/路由命中时调用），lastActiveAt 驱动 Agent 多实例路由的最近优先 */
function touchInstance(state: KbPositionedState, panelId: string): void {
  const panel = state.kbPanels[panelId]
  if (!panel) return
  state.kbPanels = { ...state.kbPanels, [panelId]: { ...panel, lastActiveAt: Date.now() } }
}

function touchPanelRecord(
  get: () => WorkbenchStore,
  set: (partial: Partial<WorkbenchStoreState> | ((state: WorkbenchStore) => Partial<WorkbenchStoreState>)) => void,
  panelId: string
): void {
  set((s) => {
    const panel = s.kbPanels[panelId]
    if (!panel) return {}
    return { kbPanels: { ...s.kbPanels, [panelId]: { ...panel, lastActiveAt: Date.now() } } }
  })
}

/**
 * 副栏插入实例（幂等去重；insertAtFront=false 追加尾部）。
 * 面板实例同一时刻只能在一个位置——插入前先静默移除既有副栏引用。
 */
function insertIntoSecondary(order: string[], panelId: string): string[] {
  const cleaned = order.filter((id) => id !== panelId)
  return [...cleaned, panelId]
}

/**
 * 缓存写入的孤儿防护：cache[kind] 写入前已有旧条目（且非实例本身）时，
 * 旧实例降级为副栏标签——对齐交换的降级语义，任何路径不得产生无引用实例。
 */
function demoteCacheEntryToSecondary(state: KbPositionedState, kind: KbPanelKind, exceptPanelId?: string): void {
  const existing = state.kbPrimary.cache[kind]
  if (!existing || existing === exceptPanelId) return
  delete state.kbPrimary.cache[kind]
  if (!state.kbPanels[existing]) return
  state.kbSecondary = {
    ...state.kbSecondary,
    order: insertIntoSecondary(state.kbSecondary.order, existing)
  }
  if (!state.kbSecondary.activeId) {
    state.kbSecondary = { ...state.kbSecondary, activeId: existing }
  }
}

/**
 * 主栏当前面板降级：同类型缓存位保留（保活语义延续 usedTypes）。
 * 返回变更后的定位状态（在原对象上就地修改——调用方持有的是浅拷贝克隆）。
 */
function demotePrimaryToCache(state: KbPositionedState): KbPositionedState {
  const currentId = state.kbPrimary.current
  if (!currentId) return state
  const panel = state.kbPanels[currentId]
  state.kbPrimary = { ...state.kbPrimary, current: null, cache: { ...state.kbPrimary.cache } }
  if (!panel) return state
  // 孤儿防护：写缓存前先降级同键旧条目
  demoteCacheEntryToSecondary(state, panel.kind, currentId)
  state.kbPrimary = { ...state.kbPrimary, cache: { ...state.kbPrimary.cache, [panel.kind]: currentId } }
  return state
}

/**
 * 把实例落位为主栏当前（收编/交换/切换/新建共用）：
 * 1) 从副栏摘除（单例位置唯一）；2) 旧当前降级缓存；3) 设为 current 并打点缓存键。
 */
function positionAsPrimary(
  source: { kbPrimary: KbPrimaryState; kbSecondary: KbSecondaryState; kbPanels: Record<string, KbPanelInstance> },
  panel: KbPanelInstance
): KbPositionedState {
  const state: KbPositionedState = {
    kbPrimary: { current: source.kbPrimary.current, cache: { ...source.kbPrimary.cache } },
    kbSecondary: {
      order: source.kbSecondary.order.filter((id) => id !== panel.id),
      activeId: source.kbSecondary.activeId,
      open: source.kbSecondary.open
    },
    kbPanels: source.kbPanels
  }
  if (state.kbSecondary.activeId === panel.id) {
    state.kbSecondary = {
      ...state.kbSecondary,
      activeId: state.kbSecondary.order[state.kbSecondary.order.length - 1] ?? null
    }
  }
  // 实例已在缓存同键：摘除后正常落位（同类型缓存位本来就是它的）
  for (const [kind, pid] of Object.entries(state.kbPrimary.cache)) {
    if (pid === panel.id) delete state.kbPrimary.cache[kind as KbPanelKind]
  }
  demotePrimaryToCache(state)
  // 同类型缓存被其他实例占用的边缘（交换来回）：降级之再写入
  demoteCacheEntryToSecondary(state, panel.kind, panel.id)
  state.kbPrimary = {
    current: panel.id,
    cache: { ...state.kbPrimary.cache, [panel.kind]: panel.id }
  }
  return state
}

/**
 * 主栏空位递补：当前位置空出（移出/销毁）且缓存非空时，
 * 提升最近活跃的缓存实例为当前——主栏只要有可用面板就不应停留在空态。
 */
function promoteLatestCacheEntry(
  primary: KbPrimaryState,
  panels: Record<string, KbPanelInstance>
): KbPrimaryState {
  if (primary.current) return primary
  const entries = Object.entries(primary.cache)
    .filter((entry): entry is [KbPanelKind, string] => typeof entry[1] === "string" && Boolean(panels[entry[1]]))
    .sort((a, b) => (panels[b[1]]?.lastActiveAt ?? 0) - (panels[a[1]]?.lastActiveAt ?? 0))
  const top = entries[0]
  if (!top) return primary
  return { current: top[1], cache: primary.cache }
}

/**
 * 孤儿防护全量校验：每个实例必在 primary.current/cache/secondary.order 三者之一中可达。
 * 交换/收编/切换任何路径都不得产生无引用实例；发现即降级副栏尾部修复并告警。
 */
function repairOrphanPanels(
  get: () => WorkbenchStore,
  set: (partial: Partial<WorkbenchStoreState> | ((state: WorkbenchStore) => Partial<WorkbenchStoreState>)) => void
): void {
  const s = get()
  const reachable = new Set<string>([
    ...(s.kbPrimary.current ? [s.kbPrimary.current] : []),
    ...Object.values(s.kbPrimary.cache).filter((pid): pid is string => typeof pid === 'string'),
    ...s.kbSecondary.order
  ])
  const orphans = Object.keys(s.kbPanels).filter((id) => !reachable.has(id))
  if (orphans.length === 0) return
  console.warn('[kb-panels] 检测到游离实例，降级收进副栏尾部：', orphans)
  set((state) => ({
    kbSecondary: {
      ...state.kbSecondary,
      order: [...state.kbSecondary.order, ...orphans],
      activeId: state.kbSecondary.activeId ?? orphans[0]
    }
  }))
}

/** disposePanel 的清理器执行包装（注册表在 kbPanelDisposers，组件挂载时注册） */
function runKbPanelDisposer(panelId: string): void {
  runPanelDisposer(panelId)
}

export interface KbPrimaryState {
  /** 主栏当前面板（null=空态，显示类型引导） */
  current: string | null
  /** 主栏保活缓存：切走类型时的挂载保留位（键为该实例的类型） */
  cache: Partial<Record<KbPanelKind, string>>
}

export interface KbSecondaryState {
  /** 副栏面板顺序（dock 图标顺序） */
  order: string[]
  activeId: string | null
  /** 副栏展开/折叠；折叠时 dock 窄条独立存活（order 非空即有活动点可见） */
  open: boolean
}

/** workbench_kbPanels 持久化快照形状 */
export interface KbPanelsSnapshot {
  version: 1
  open: boolean
  panels: Record<string, KbPanelInstance>
  primary: KbPrimaryState
  primaryWidth?: number
  secondary: KbSecondaryState
  browser: Record<string, { tabs: KbBrowserTabSnapshot[]; activeTabId: string }>
  terminal: Record<string, KbTerminalSlotSnapshot>
}

/** 浏览器槽位的持久化标签快照（对齐 FreeWebTab 契约的子集） */
export interface KbBrowserTabSnapshot {
  id: string
  url: string
  title: string
  /** 最近一次采集的页面图标；随槽位快照持久化 */
  favicon?: string
  isHibernated?: boolean
  hibernatedSnapshot?: { url: string; scrollY?: number } | null
  zoomFactor?: number
  /** 标签静音（随快照持久化；LRU/休眠重建后由 WebTabView 重放） */
  audioMuted?: boolean
  /** 来源标签 id（运行态语义，不主动持久化）：关闭激活标签后的回退目标与插入位置依据 */
  openerTabId?: string
}

/** 终端槽位的持久化标签快照（对齐 FreeTerminalTab：shell/cwd/label 位置与类型语义） */
export interface KbTerminalSlotSnapshot {
  tabs: import('../../../shared/types/freeWorkbench').FreeTerminalTab[]
  activeTabId: string
}

/** 旧槽位模型的持久化快照（@deprecated：仅作迁移读取，勿在新代码使用）。
 * 新模型快照为 KbPanelsSnapshot（workbench_kbPanels）。 */
export interface KbSidebarSlotsSnapshot {
  version: 1
  open: boolean
  ratio: number
  slots: KbSidebarSlot[]
  aiModel: Partial<Record<KbSlotId, string>>
  browser: Partial<Record<KbSlotId, { tabs: KbBrowserTabSnapshot[]; activeTabId: string }>>
  terminal?: Partial<Record<KbSlotId, KbTerminalSlotSnapshot>>
}
export type WorkbenchSortKey = 'name' | 'mtime' | 'size'
export type WorkbenchSortOrder = 'asc' | 'desc'
export type ImageBackgroundTheme = 'checkerboard' | 'light' | 'dark'
export type ReaderBackgroundTheme = 'light' | 'sepia' | 'green' | 'dark'

const READER_BG_THEMES = new Set<ReaderBackgroundTheme>(['light', 'sepia', 'green', 'dark'])
function isReaderBackgroundTheme(value: unknown): value is ReaderBackgroundTheme {
  return typeof value === 'string' && READER_BG_THEMES.has(value as ReaderBackgroundTheme)
}

export interface WorkbenchSortPreference {
  key: WorkbenchSortKey
  order: WorkbenchSortOrder
}

export interface WorkbenchTabItem {
  path: string
  isPinned: boolean
  isPreview: boolean
  editorMode?: EditorMode
}

export type WorkbenchTabInsertTarget =
  | { kind: 'before' | 'after' | 'replace'; path: string }
  | { kind: 'append' }

export interface PersistedWorkspaceTabs {
  tabs: WorkbenchTabItem[]
  activePath: string | null
  /** 编辑区网页标签快照（键为 tabId）；旧版本数据没有该字段，按没有网页标签处理 */
  webTabs?: Record<string, PersistedEditorWebTab>
}

export interface PersistedEditorWebTab {
  url: string
  title: string
  favicon?: string
  zoomFactor?: number
  audioMuted?: boolean
}

export {
  WORKBENCH_MIN_EDITOR_WIDTH,
  WORKBENCH_BASE_MIN_LEFT_WIDTH,
  KB_PRIMARY_WIDTH_DEFAULT,
  KB_PRIMARY_WIDTH_MIN,
  KB_PRIMARY_WIDTH_MAX,
  KB_DOCK_WIDTH,
  KB_SECONDARY_BODY_MIN,
  KB_DUAL_PANE_MIN,
  KB_DUAL_PANE_DEFAULT
}
export const WORKBENCH_NEW_TAB_PREFIX = '__new_tab__:'
/** 编辑区网页标签路径前缀（与新标签页同属虚拟标签：不对应磁盘文件） */
export const WORKBENCH_WEB_TAB_PREFIX = '__web_tab__:'
/**
 * 编辑区网页标签的 browser-use/governor 面板编号：以 `kb-browser-` 前缀开头，
 * 主进程 surfaceOfPane 据此把编辑区网页归入文档工作台工作面。该契约跨进程，不能更改。
 */
export const EDITOR_BROWSER_PANE_KEY = 'kb-browser-editor'

export function isNewTabPath(path: string | null | undefined): boolean {
  return Boolean(path && path.startsWith(WORKBENCH_NEW_TAB_PREFIX))
}

export function isWebTabPath(path: string | null | undefined): boolean {
  return Boolean(path && path.startsWith(WORKBENCH_WEB_TAB_PREFIX))
}

export function webTabPathOf(tabId: string): string {
  return `${WORKBENCH_WEB_TAB_PREFIX}${tabId}`
}

export function webTabIdOf(path: string): string {
  return isWebTabPath(path) ? path.slice(WORKBENCH_WEB_TAB_PREFIX.length) : ''
}

/** 新标签页或网页标签：都不对应磁盘文件 */
export function isVirtualTabPath(path: string | null | undefined): boolean {
  return isNewTabPath(path) || isWebTabPath(path)
}

export function getRightPaneMaxWidth(
  windowWidth?: number,
  leftWidth?: number,
  isLeftCollapsed?: boolean,
  isDualAi?: boolean
): number {
  const winW = typeof window === 'undefined' ? 1400 : (windowWidth ?? window.innerWidth)
  const state = typeof useWorkbenchStore !== 'undefined' ? useWorkbenchStore.getState() : null
  const collapsed = isLeftCollapsed ?? state?.isLeftCollapsed ?? false
  const leftW = collapsed ? 0 : (leftWidth ?? state?.leftPaneWidth ?? WORKBENCH_BASE_MIN_LEFT_WIDTH)
  const dualAi = isDualAi ?? (state ? kbSecondaryExpanded(state, state.sidebarOpen) : false)
  const dockVisible = state ? state.kbSecondary.order.length > 0 : dualAi
  return getWorkbenchRightPaneMaxWidth({
    windowWidth: winW,
    leftWidth: leftW,
    isLeftCollapsed: collapsed,
    secondaryExpanded: dualAi,
    dockVisible
  })
}

/**
 * 保存普通 Markdown 时只收敛明确标成会话的文档；没有 source_kind 的旧会话
 * 文档，只有来源确属已配置平台的会话页才补类型，避免误改用户自己的文档。
 */
const LEGACY_CONVERSATION_KEYS = new Set([
  'source',
  'source_url',
  'source_key',
  'source_kind',
  'platform',
  'captured_at',
  'title',
  'id',
  'updated_at'
])

function normalizeMarkdownFrontmatter(content: string): string {
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : ''
  const raw = bom ? content.slice(1) : content
  const normalized = normalizeConversationFrontmatter(raw)
  if (normalized !== raw) return bom + normalized
  const frontmatter = raw.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---/)?.[1]
  if (!frontmatter) return content
  // 显式写了任何类型（包括 plain）都由文档自己决定，不再做旧会话升级；
  // 只有完全无类型标记的历史文档才进入兼容判定。
  if (/^source_kind\s*:/im.test(frontmatter)) return content
  // 只接管字段集合仍然像「旧会话文档」的文件。带 tags/status 等用户字段的
  // 笔记即使引用了会话链接，也保持普通 Markdown，不把同名属性解释成来源。
  const keys = [...frontmatter.matchAll(/^([A-Za-z0-9_-]+)\s*:/gm)].map(match =>
    match[1].toLowerCase()
  )
  if (keys.some(key => !LEGACY_CONVERSATION_KEYS.has(key))) return content
  const sourceUrl = /^(?:source|source_url|source_key)\s*:\s*["']?(https:\/\/.+?)["']?\s*$/im.exec(
    frontmatter
  )?.[1]
  if (!sourceUrl) return content
  // 旧会话必须同时具备完整对话结构；只有来源链接、正文是单条回复或普通
  // 笔记时保持普通文档，避免把回复摘录升级成会话快照。
  if (!looksLikeConversationTranscript(stripFrontmatter(raw))) {
    return content
  }
  const isConversation = Object.entries(defaultSelectors.models).some(([platformId, config]) =>
    !!config.newConversationUrl && isConversationUrlForPlatform(platformId, sourceUrl, config.newConversationUrl)
  )
  if (!isConversation) return content
  return bom + adoptLegacyConversationFrontmatter(raw)
}

function clampRightPaneWidth(
  width: number,
  windowWidth?: number,
  leftWidth?: number,
  isLeftCollapsed?: boolean,
  isDualAi?: boolean
): number {
  const state = typeof useWorkbenchStore !== 'undefined' ? useWorkbenchStore.getState() : null
  const dualAi = isDualAi ?? (state ? kbSecondaryExpanded(state) : false)
  const maxAllowed = getRightPaneMaxWidth(windowWidth, leftWidth, isLeftCollapsed, dualAi)
  const minAllowed = Math.min(dualAi ? KB_DUAL_PANE_MIN : RIGHT_PANE_MIN, maxAllowed)
  return Math.max(minAllowed, Math.min(maxAllowed, Math.round(width)))
}

interface WorkbenchStoreState {
  /** 所属 pane 的稳定 ID：legacy-workbench（旧三栏工作台）或自由工作台面板 ID */
  paneId: string
  // 工作区状态
  workspacePath: string | null
  workspaceName: string
  /** 主进程 activateWorkspace 返回的版本号；用于 closeWorkspace 防止关错工作区。 */
  workspaceGeneration: number
  recentWorkspaces: string[]
  defaultWorkspacePath: string | null
  fileTree: WorkbenchFileNode[]
  expandedFolderIds: Set<string>
  isLoadingTree: boolean
  /** 按工作区记忆的“显示隐藏项（工程依赖、缓存、配置等）”开关状态 */
  showHiddenFiles: boolean
  /** 正在单层懒加载子项的目录相对路径集合 */
  loadingDirectoryPaths: Set<string>
  /** 「在文件树中显示」的一次性消费请求：文件树挂载后消费并清空（侧栏收起时树未挂载，
      事件式派发会丢失，故用 store 态承载）；requestedAt 供陈旧请求防御 */
  pendingTreeReveal: { path: string; requestedAt: number } | null
  isInitialized: boolean

  // 当前激活文档与预览元信息
  activeFilePath: string | null
  /** openFile 读盘在途的目标路径（竞态守卫用）：编辑器在「无激活文档」期间据此渲染骨架屏 */
  openingFilePath: string | null
  /** 当前激活标签标识（文件标签等于 activeFilePath；新标签页为 __new_tab__:N，此时 activeFilePath 为 null） */
  activeTabPath: string | null
  /** 快速打开文件弹窗状态（Ctrl+O 或空白页“打开文件”触发） */
  isQuickOpenOpen: boolean
  /** 快速打开弹层的锚点矩形（鼠标点击触发时由按钮提供；键盘触发为 null，按面板顶部居中定位） */
  quickOpenAnchorRect: { left: number; top: number; bottom: number; width: number } | null
  /** 已打开的标签页集合（固定标签始终排在普通标签之前） */
  openTabs: WorkbenchTabItem[]
  /** 最近访问标签顺序（最新在前，用于 Ctrl+Tab 与关闭标签后智能回退） */
  mruTabOrder: string[]
  /** 最近关闭的标签路径栈（支持 Ctrl+Shift+T 恢复） */
  closedTabHistory: string[]
  activeFileContent: string
  activeFileCategory: WorkbenchFileCategory | null
  activeFileDataUrl: string | null
  activeFileUrl: string | null
  activeFileMime: string | null
  activeFileSize: number | null
  activeFileOversized: boolean
  /** 当前文档的 document 标注数；删除确认会据此说明旁路影响。 */
  activeAnnotationCount: number
  isDirty: boolean
  saveStatus: SaveStatus
  lastSavedAt: number | null
  /** 同 absPath 多面板共编：另一 pane 持有写租约时本 pane 的活动文件只读跟随 */
  activeFileReadOnly: boolean
  /** 当前活动文件写租约持有者 paneId；自持或无租约时为 null */
  activeFileLeaseOwner: string | null
  // 外部冲突：保存时检测到磁盘 mtime 比内存新，拉回来的磁盘版本内容
  conflictDiskContent: string | null
  // 可视化编辑期间注册的序列化回调：保存前拉取 iframe 内的最新 DOM
  htmlEditFlusher: (() => Promise<string>) | null
  /** .docx 编辑会话的保存接管：字节保存走 officeedit IPC，与文本写盘链完全分叉（impl-plan 7.2） */
  officeEditSaveHandler: (() => Promise<SaveActiveFileResult>) | null
  /** mindmap 类别级保存接管：画布挂载时注册、卸载注销；命中时 saveActiveFile 委托导图管线。 */
  mindmapSaveHandler: (() => Promise<SaveActiveFileResult>) | null
  // 切文件/切工作区前由可视化编辑组件接管确认，避免静默自动保存或直接丢改动
  htmlEditLeaveGuard: (() => Promise<HtmlEditLeaveDecision>) | null
  /** 当前是否处于 HTML 可视化编辑态；用于隐藏会遮挡浮层工具的通用状态胶囊。 */
  htmlVisualEditing: boolean
  /** 代码预览面板是否处于可编辑态（源码编辑/代码编辑）；只读查看态为 false。 */
  codePreviewEditable: boolean
  /** 当前是否为浅色内容表面（HTML 渲染/可视化编辑、CSV 表格预览）：宿主 UI 必须浅色。 */
  lightPreviewSurface: boolean
  /** 富文本 Markdown 防抖同步注册的冲刷回调：切模式/保存/切文件前同步落入 activeFileContent */
  markdownSyncFlusher: (() => void) | null
  /** 源码模式防抖同步注册的冲刷回调：切模式/保存/切文件/Git 操作前同步落入 activeFileContent */
  sourceSyncFlusher: (() => void) | null

  // 搜索相关
  searchQuery: string
  isSearching: boolean
  searchResults: WorkbenchSearchResult[]

  // 工作区标签集合（用于标签自动补全与防泛滥）
  workspaceTags: WorkspaceTagInfo[]

  // 工作区双链快照：每个 Markdown 文件抽取出的 [[target]] 原始串，
  // 供文档元数据区解析出链/反链；解析依赖文件树，渲染层按统一语义完成。
  workspaceLinks: WorkspaceLinkEntry[]

  // 文件树排序偏好
  fileSort: WorkbenchSortPreference

  // 布局尺寸与折叠
  leftPaneWidth: number
  /** 左侧栏动态最小宽度（随顶部模式标签与操作按钮所需宽度动态抬高，下限 WORKBENCH_BASE_MIN_LEFT_WIDTH） */
  leftPaneMinWidth: number
  rightPaneWidth: number
  isLeftCollapsed: boolean
  /** 当前视口宽度（仅内存态：用于工作台计算渲染期 effective 宽度与窄窗自适应，不持久化） */
  viewportWidth: number
  /** 方案 A：是否由窄窗自适应自动收起左栏（用户手动收起时为 false；不写盘） */
  leftAutoCollapsed: boolean
  /** 方案 A：窄窗下用户手动展开左栏导致的副栏临时自动折叠（不写盘，防止覆盖用户持久化偏好） */
  secondaryAutoCollapsed: boolean
  /** 侧边栏容器开合（redesign：右侧只有"侧边栏"一个概念，思维导图独立开关已移除） */
  sidebarOpen: boolean
  /** 面板实例表：身份与位置解耦的一等对象（主/副双栏 redesign） */
  kbPanels: Record<string, KbPanelInstance>
  /** 主侧边栏：当前面板 + 按类型保活缓存 */
  kbPrimary: KbPrimaryState
  /** 主栏内容区宽度（副栏展开时经内部分割条拖拽调节，持久化于 workbench_kbPanels.primaryWidth） */
  kbPrimaryWidth: number
  /** 副侧边栏：多面板容器（order=dock 顺序；open=展开态） */
  kbSecondary: KbSecondaryState
  /** 浏览器面板标签快照（panelId 键控；持久化恢复用，运行期权威在浏览器组件内） */
  panelBrowser: Record<string, { tabs: KbBrowserTabSnapshot[]; activeTabId: string }>
  /** 编辑区网页标签快照，键为 tabId；仅 legacy pane 使用 */
  editorWebTabs: Record<string, KbBrowserTabSnapshot>
  /** 最近激活的网页标签；编辑区显示文件时仍保留，用于保持该网页挂载 */
  editorWebActiveId: string | null
  /** 已关闭编辑区网页标签的恢复快照（运行态，路径键控，容量与 closedTabHistory 同步） */
  closedWebTabSnapshots: Record<string, KbBrowserTabSnapshot>
  /** 加载中的编辑区网页标签集（运行态瞬时不持久化，tabId 键控；WorkbenchTabBar 转圈指示，P0-6） */
  editorWebLoading: Record<string, boolean>
  /** 发声中的编辑区网页标签集（运行态瞬时不持久化，tabId 键控；WorkbenchTabBar 喇叭指示，P0-7） */
  editorWebAudible: Record<string, boolean>
  /** legacy pane 为 true；自由组合文件面板为 false，界面据此隐藏网页入口 */
  supportsWebTabs: boolean
  /** 终端面板标签快照（panelId 键控；PTY 会话本身随应用重启终结，只恢复位置/类型语义） */
  panelTerminal: Record<string, KbTerminalSlotSnapshot>
  /** 路由命中已有实例时的聚焦闪烁标记（临时态不持久化，UI 消费后淡出） */
  focusFlash: { panelId: string; at: number } | null
  /** 是否在文档右侧展示原位旁注便签 */
  showMarginNotes: boolean
  /** 图片预览画布背景，全局持久化，切换图片后保持一致 */
  imageBackgroundTheme: ImageBackgroundTheme
  /** Markdown 编辑/预览、PDF 预览、Word 预览各自独立持久化的背景主题 */
  markdownBackgroundTheme: ReaderBackgroundTheme
  pdfBackgroundTheme: ReaderBackgroundTheme
  docxBackgroundTheme: ReaderBackgroundTheme
  /** PPT 高保真预览的画布衬底主题（只有浅色/暗色两档有效），独立持久化 */
  pptxBackgroundTheme: ReaderBackgroundTheme
  /** 待生成的选区范围；由编辑器划词菜单写入，导图面板消费后清空。 */
  pendingMindmapSelection: { text: string; headingPath: string[] } | null
  /** 待打开的来源会话；笔记属性里的会话图标写入，AI 侧边栏消费后清空。 */
  pendingConversationOpen: { platformId: string; url: string; token: number; target?: string } | null
  editorMode: EditorMode
  /** 笔记属性面板折叠态；出链/反链元数据属于笔记属性，跟随同一折叠 */
  frontmatterPanelCollapsed: boolean
  /** WYSIWYG 预览模式正文栏宽：narrow≈640px / medium≈720px / wide≈880px */
  contentWidth: WorkbenchContentWidth
  /** 由 WorkbenchAnnotationPlugin 注册；切文件、关闭和退出前等待最后一次对账。 */
  documentAnnotationFlusher: (() => Promise<DocumentAnnotationFlushResult>) | null

  // 错误提示
  error: string | null
  /** 非错误类轻提示（如跨工作区移动成功），自动消失，不影响错误条 */
  notice: { message: string } | null

  /** 对账判定为「外部删除」的待确认导图记录；确认后带 force+targets 执行。 */
  pendingMindmapDeletions: Array<{ conversationId: string; relativePath: string }> | null

  // 工作区文件拖拽态
  draggingNodes: WorkbenchFileNode[] | null

  // 版本管理
  gitStatus: GitStatus | null
  isGitLoading: boolean
  isGitBusy: boolean
  gitNotice: { tone: 'success' | 'info' | 'warning' | 'error'; message: string } | null

  // 编辑器行内/块级标记的 Git 基准（仅当前活动文件单份缓存）
  gitBaselinePath: string | null
  gitBaselineStatus: 'idle' | 'loading' | GitBaselineStatus
  gitBaselineSha: string | null
  gitBaselineContent: string | null
}

interface WorkbenchStoreActions {
  initWorkbench: () => Promise<void>
  /** 自由工作台文件面板初始化：只装载全局偏好，不做工作区恢复与持久化恢复 */
  initPaneWorkbench: (options?: { workspacePath?: string | null }) => Promise<void>
  /** 释放当前 vault（仅自由工作台文件面板）：落盘后复位到未打开状态并释放仓库引用 */
  closePaneWorkspace: () => Promise<boolean>
  /** 从持有者 pane 手中接管当前活动文件的写租约（先尝试冲刷并保存其未落盘内容） */
  takeoverActiveFileLease: () => Promise<'taken' | 'failed' | 'conflict' | 'idle'>
  selectWorkspaceFolder: () => Promise<void>
  /** 切换工作区；返回切换结果供调用方区分「取消」与「失败」。 */
  setWorkspaceFolder: (dirPath: string, dirName?: string) => Promise<'switched' | 'cancelled' | 'failed'>
  closeWorkspace: () => Promise<void>
  removeRecentWorkspace: (dirPath: string) => void
  loadFileTree: (options?: { skipGitStatus?: boolean }) => Promise<void>
  toggleShowHiddenFiles: () => Promise<void>
  loadDirectoryChildren: (relativePath: string) => Promise<void>
  toggleFolder: (folderId: string) => void
  expandAllFolders: () => void
  collapseAllFolders: () => void
  /** 展开某文件路径的全部祖先目录，供 openFile 后侧边栏定位复用。 */
  expandAncestorsOf: (relativePath: string) => void
  openFile: (
    relativePath: string,
    options?: {
      keepActiveOnMissing?: boolean
      preview?: boolean
      forcePermanent?: boolean
      insertTarget?: WorkbenchTabInsertTarget
    }
  ) => Promise<boolean>
  createNewTab: () => Promise<void>
  activateTab: (tabPath: string) => Promise<boolean>
  createUntitledNote: () => Promise<string | null>
  setQuickOpenOpen: (open: boolean, anchorRect?: { left: number; top: number; bottom: number; width: number } | null) => void
  promoteTab: (relativePath: string) => void
  togglePinTab: (relativePath: string) => void
  reorderTabs: (fromPath: string, toPath: string) => void
  closeTab: (
    relativePath: string,
    options?: { force?: boolean }
  ) => Promise<'closed' | 'cancelled' | 'needs-confirm'>
  closeOtherTabs: (keepPath: string) => Promise<void>
  closeRightTabs: (fromPath: string) => Promise<void>
  closeSavedTabs: () => Promise<void>
  closeAllTabs: () => Promise<void>
  reopenLastClosedTab: () => Promise<boolean>
  saveActiveFile: () => Promise<SaveActiveFileResult>
  setDocumentAnnotationFlusher: (
    flusher: (() => Promise<DocumentAnnotationFlushResult>) | null
  ) => void
  flushDocumentAnnotations: () => Promise<DocumentAnnotationFlushResult>
  setMarkdownSyncFlusher: (flusher: (() => void) | null) => void
  flushMarkdownSync: () => void
  markMarkdownPendingSync: () => void
  setSourceSyncFlusher: (flusher: (() => void) | null) => void
  flushSourceSync: () => void
  markSourcePendingSync: () => void
  flushActiveEditorSync: () => void
  resolveExternalConflict: (choice: 'keep-mine' | 'take-disk') => Promise<boolean>
  updateActiveContent: (content: string) => void
  /** 标签页级快照撤销/重做：切换文件后仍可找回；关闭标签页即失效 */
  canSnapshotUndo: () => boolean
  canSnapshotRedo: () => boolean
  revertSnapshot: (direction: 'undo' | 'redo') => boolean
  setHtmlEditFlusher: (flusher: (() => Promise<string>) | null) => void
  setOfficeEditSaveHandler: (handler: (() => Promise<SaveActiveFileResult>) | null) => void
  setMindmapSaveHandler: (handler: (() => Promise<SaveActiveFileResult>) | null) => void
  setHtmlEditLeaveGuard: (guard: (() => Promise<HtmlEditLeaveDecision>) | null) => void
  setHtmlVisualEditing: (editing: boolean) => void
  setCodePreviewEditable: (editable: boolean) => void
  setLightPreviewSurface: (render: boolean) => void
  markActiveFileDirty: () => void
  /** 可视化编辑撤销回到干净基线时回调，仅在该路径调用。 */
  unmarkActiveFileDirty: () => void
  discardActiveFileChanges: (content?: string) => void
  createFile: (parentRelativeDir: string, fileName: string, fileKind?: WorkbenchCreateFileKind) => Promise<string | null>
  createFolder: (parentRelativeDir: string, folderName: string) => Promise<boolean>
  renameNode: (oldRelativePath: string, newRelativePath: string) => Promise<boolean>
  moveNode: (sourceRelativePath: string, targetDirRelative: string) => Promise<boolean>
  moveNodes: (sourceRelativePaths: string[], targetDirRelative: string) => Promise<boolean>
  deleteNode: (relativePath: string) => Promise<boolean>
  insertReplyIntoActiveMarkdown: (
    replyMd: string,
    meta?: { conversationUrl?: string; platformId?: string }
  ) => Promise<{ success: boolean; error?: string }>
  saveReplyAsNewMarkdown: (
    replyMd: string,
    meta: { platformId: string; title?: string; conversationUrl?: string }
  ) => Promise<{ success: boolean; error?: string; filePath?: string }>
  saveGeminiCanvasAsNewMarkdown: (
    extracted: GeminiCanvasExtractedData,
    meta: { platformId: string; title?: string; conversationUrl?: string }
  ) => Promise<{ success: boolean; error?: string; filePath?: string }>
  revealFile: (relativePath: string) => Promise<void>
  revealInFileTree: (relativePath: string) => void
  openInSystem: (relativePath: string) => Promise<void>
  findUnreferencedImages: (documentRelativePath: string) => Promise<{ unreferenced: string[]; total: number } | null>
  findWorkspaceUnreferencedImages: () => Promise<WorkspaceUnreferencedImagesSummary | null>
  deleteNodes: (relativePaths: string[]) => Promise<boolean>
  importExternalItems: (targetDirRelative: string, sourceAbsolutePaths: string[]) => Promise<{ imported: string[]; failed: { path: string; error: string }[] } | null>
  moveExternalItems: (targetDirRelative: string, sourceAbsolutePaths: string[], expectedClipboardPaths?: string[]) => Promise<{ moved: string[]; failed: { path: string; error: string }[] } | null>
  moveToWorkspace: (
    targetWorkspaceRoot: string,
    relativePaths: string[]
  ) => Promise<{ moved: Array<{ source: string; target: string }>; failed: Array<{ path: string; error: string }> } | null>
  handleExternalFsChanged: (workspaceRoot: string) => Promise<void>
  searchFiles: (query: string) => void
  clearSearch: () => void
  loadWorkspaceTags: () => Promise<void>
  loadWorkspaceLinks: () => Promise<void>
  setFileSort: (pref: WorkbenchSortPreference) => void
  setLeftPaneWidth: (width: number, persist?: boolean) => number
  setLeftPaneMinWidth: (minWidth: number) => void
  setRightPaneWidth: (width: number, persist?: boolean) => number
  syncViewportWidth: (width: number) => void
  toggleLeftCollapse: () => void
  toggleMarginNotes: () => void
  setPendingMindmapSelection: (selection: { text: string; headingPath: string[] } | null) => void
  openConversationInAiSidebar: (platformId: string, url: string) => void
  /** 侧边栏总开关（唯一入口；思维导图等类型不再有自己的顶栏开关） */
  toggleSidebar: (open?: boolean) => void
  // ── 面板实例操作（主/副双栏 redesign） ──
  /**
   * 创建面板实例并直接落位（实体必可达，不存在游离中间态）。
   * place='secondary'（默认）落到副栏并激活；'primary' 落到主栏当前位。
   * 全局查重内建：单例类型已有实例直接返回既有 id 不落位变更；
   * AI 平台重复同样返回既有实例 id（同平台双实例在任何路径都不可产生）。
   */
  createKbPanel: (kind: KbPanelKind, opts?: { platform?: string; place?: 'secondary' | 'primary' }) => string | null
  /**
   * 销毁面板实例的统一收口：先执行注册的 disposer（governor 注销/PTY kill/
   * Agent 实例清理），再删除位置引用与内容切片。任何销毁路径必须经此。
   */
  disposePanel: (panelId: string) => void
  /** 主栏类型切换（保活语义）：缓存命中恢复；未命中全局查重收编；都不存在则新建 */
  switchPrimaryType: (kind: KbPanelKind, opts?: { platform?: string }) => string | null
  /** 副栏激活实例：激活 + 展开副栏（可选 ensureSidebarVisible 同时展开整体侧边栏） */
  activateSecondaryPanel: (panelId: string, opts?: { ensureSidebarVisible?: boolean }) => void
  /** 副栏开合切换（保活）：折叠即 dock-only 存活模式 */
  toggleSecondaryOpen: (open?: boolean) => void
  /** 设置主栏宽度（内部分割条拖拽；persist=false 用于拖拽过程防抖写盘） */
  setKbPrimaryWidth: (width: number, persist?: boolean) => void
  /** dock 右键「移至主侧边栏」：副栏实例与主栏当前面板交换（双向保活）；主栏空则直接移入 */
  movePanelToPrimary: (panelId: string) => void
  /** 主栏实例移入副栏并激活（新建菜单点选已开单例的落位）：主栏回空态，实例保活不重建 */
  movePanelToSecondary: (panelId: string) => void
  /** 更新实例活跃打点（换位/激活/路由命中时调用） */
  touchKbPanel: (panelId: string) => void
  /** AI 面板实例的就地平台切换（面板内下拉）：多平台保活挂载在组件内完成，实例 id 不变 */
  setPanelPlatform: (panelId: string, platform: string) => void
  /**
   * 类型路由（替代 focusSlotType 的四规则）：按「实例位置×路由落点」矩阵。
   * AI/Agent 类：命中主栏缓存实例迁移副栏激活（主栏零打扰）；不存在则副栏创建。
   * 导图/浏览器类（用户显式唤起）：命中主栏缓存切回主栏当前（有意的打扰）。
   * Agent 无参路由命中最近活跃实例。返回命中的 panelId。
   */
  routeKbPanel: (kind: KbPanelKind, opts?: { platform?: string; excludePanelId?: string }) => string | null
  /** 浏览器面板标签快照写入（panelId 键控，防抖持久化） */
  setPanelBrowser: (panelId: string, snapshot: { tabs: KbBrowserTabSnapshot[]; activeTabId: string }, persist?: boolean) => void
  /** 终端面板标签快照写入（panelId 键控，防抖持久化） */
  setPanelTerminal: (panelId: string, snapshot: KbTerminalSlotSnapshot, persist?: boolean) => void
  /** 文档工作台外链内开：已有浏览器实例则新开标签，否则按路由矩阵落位；无可用落点时返回 false */
  openExternalInBrowserSlot: (url: string) => boolean
  /**
   * 确保存在一个可见的浏览器面板并返回其 panelId：已有实例按矩阵激活/复用，否则创建。
   */
  ensureBrowserPanel: () => string | null
  /** 终端面板的单例路由：已有实例按位置矩阵激活/复用，无实例副栏创建（同 ensureBrowserPanel 语义） */
  ensureTerminalPanel: () => string | null
  /** 只尝试侧边栏浏览器面板打开外链；无法落位时返回 false 由调用方降级 */
  tryOpenInBrowserSlot: (url: string) => boolean
  /**
   * 打开编辑区网页标签（仅 legacy pane 生效，其余返回 null）。
   * options.after 指定插入到哪个标签之后（缺省插到当前活动标签之后）；
   * options.replacePath 原位替换一个新标签页；options.source 为历史来源。
   * options.insertTarget 提供与文件拖入标签栏一致的完整落位语义
   *（before/after/replace/append，存在时优先于 after/replacePath）；
   * options.seed 预置快照元数据（侧边浏览器标签移入时延续标题/图标/缩放，
   * 避免重载落定期标签条闪回默认占位）。
   * 返回新标签路径（__web_tab__:<tabId>）。
   */
  openWebTab: (
    url?: string,
    options?: {
      after?: string | null
      replacePath?: string | null
      insertTarget?: WorkbenchTabInsertTarget
      seed?: { title?: string; favicon?: string; zoomFactor?: number }
      source?: BrowserHistoryNavigationSource
    }
  ) => string | null
  /** 对单个编辑区网页标签快照做纯函数更新；无变化不写状态，有变化触发防抖持久化 */
  updateEditorWebTab: (tabId: string, mutate: (tab: KbBrowserTabSnapshot) => KbBrowserTabSnapshot) => void
  /** 编辑区网页标签加载/发声集写入（KbBrowserSurface 桥接；浅比较防重复渲染） */
  setEditorWebLoading: (map: Record<string, boolean>) => void
  setEditorWebAudible: (map: Record<string, boolean>) => void
  consumeConversationOpen: (token: number) => void
  setEditorMode: (mode: EditorMode) => void
  setContentWidth: (width: WorkbenchContentWidth) => void
  setImageBackgroundTheme: (theme: ImageBackgroundTheme) => void
  setMarkdownBackgroundTheme: (theme: ReaderBackgroundTheme) => void
  setPdfBackgroundTheme: (theme: ReaderBackgroundTheme) => void
  setDocxBackgroundTheme: (theme: ReaderBackgroundTheme) => void
  setPptxBackgroundTheme: (theme: ReaderBackgroundTheme) => void
  askAi: (text: string, actionType: WorkbenchAiAction, target?: string) => void
  clearError: () => void
  showNotice: (message: string) => void
  clearNotice: () => void
  setDraggingNodes: (nodes: WorkbenchFileNode[] | null) => void

  /** 用户对账确认删除：把 pendingMindmapDeletions 带 force+targets 执行。 */
  confirmMindmapDeletions: (targets: Array<{ conversationId: string; relativePath: string }>) => Promise<void>

  refreshGitStatus: (options?: { showLoading?: boolean }) => Promise<void>
  refreshGitBaseline: () => Promise<void>
  gitCommit: (title: string, body?: string, allowLargeFiles?: boolean) => Promise<GitActionResult>
  gitPull: () => Promise<GitActionResult>
  gitMergeUpstream: () => Promise<GitActionResult>
  gitAbortMerge: () => Promise<GitActionResult>
  gitPush: (setUpstream?: boolean) => Promise<GitActionResult>
  gitInit: () => Promise<GitActionResult>
  gitSetRemote: (url: string, name?: string) => Promise<GitActionResult>
  gitDiscardFile: (change: { path: string; oldPath?: string }) => Promise<GitActionResult>
  gitTrashFile: (relativePath: string) => Promise<GitActionResult>
  gitIgnorePath: (relativePath: string, mode: 'file' | 'extension') => Promise<GitActionResult>
  setGitNotice: (notice: WorkbenchStoreState['gitNotice']) => void
  clearGitNotice: () => void
}

export type WorkbenchStore = WorkbenchStoreState & WorkbenchStoreActions

// 防抖与请求序列锁已按 pane 实例收口：pane 私有防抖在 createWorkbenchPaneStore 闭包内，
// 仓库级在途合并锁收口到 WorkspaceRepoPool 的 WorkspaceRepo.locks。
const recentRelinks = new Map<string, string>()
const relinkKey = (workspaceRoot: string, relativePath: string): string =>
  `${workspaceRoot.replace(/\\/g, '/').toLowerCase()}\n${relativePath}`

/** 工作区维度缓存的标签页状态（持久化至 workbench_workspaceTabs） */
const WORKSPACE_TABS_STORE_KEY = 'workbench_workspaceTabs'
let workspaceTabsCache: Record<string, PersistedWorkspaceTabs> = {}

/** 按工作区记忆的“显示隐藏项”开关状态 */
const SHOW_HIDDEN_FILES_STORE_KEY = 'workbench_showHiddenFilesByWorkspace'
let showHiddenFilesCache: Record<string, boolean> = {}

function normalizeWorkspaceTabKey(root: string): string {
  return root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function sanitizeShowHiddenFilesMap(raw: unknown): Record<string, boolean> {
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, boolean> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key && value === true) {
      out[normalizeWorkspaceTabKey(key)] = true
    }
  }
  return out
}

function getSavedShowHiddenFiles(workspacePath: string | null): boolean {
  if (!workspacePath) return false
  return showHiddenFilesCache[normalizeWorkspaceTabKey(workspacePath)] === true
}

function orderPinnedTabs(tabs: WorkbenchTabItem[]): WorkbenchTabItem[] {
  const pinned: WorkbenchTabItem[] = []
  const normal: WorkbenchTabItem[] = []
  for (const tab of tabs) {
    if (tab.isPinned) pinned.push(tab)
    else normal.push(tab)
  }
  return [...pinned, ...normal]
}

function sanitizePersistedTabs(raw: unknown): Record<string, PersistedWorkspaceTabs> {
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, PersistedWorkspaceTabs> = {}
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== 'object') continue
    const record = val as { tabs?: unknown; activePath?: unknown; webTabs?: unknown }
    // 网页标签快照先校验：字段类型不合法直接剔除该条；
    // 只保留网址为 http/https 的记录（与持久化写入同一口径，读取侧再防一遍旧/脏数据）
    const cleanWebTabs: Record<string, PersistedEditorWebTab> = {}
    if (record.webTabs && typeof record.webTabs === 'object') {
      for (const [tabId, entry] of Object.entries(record.webTabs as Record<string, unknown>)) {
        if (!tabId || !entry || typeof entry !== 'object') continue
        const candidate = entry as Partial<PersistedEditorWebTab>
        if (typeof candidate.url !== 'string' || !/^https?:\/\//i.test(candidate.url)) continue
        if (typeof candidate.title !== 'string') continue
        cleanWebTabs[tabId] = {
          url: candidate.url,
          title: candidate.title,
          ...(typeof candidate.favicon === 'string' && candidate.favicon ? { favicon: candidate.favicon } : {}),
          ...(typeof candidate.zoomFactor === 'number' && candidate.zoomFactor > 0
            ? { zoomFactor: candidate.zoomFactor }
            : {})
        }
      }
    }
    if (!Array.isArray(record.tabs)) continue
    const seen = new Set<string>()
    const cleanTabs: WorkbenchTabItem[] = []
    for (const item of record.tabs) {
      if (!item || typeof item !== 'object') continue
      const candidate = item as Partial<WorkbenchTabItem>
      if (typeof candidate.path !== 'string' || !candidate.path || seen.has(candidate.path)) continue
      // 网页标签路径只有在 webTabs 中有合法记录时才保留（无记录说明是空网址标签，本就不该持久化）
      if (isWebTabPath(candidate.path) && !cleanWebTabs[webTabIdOf(candidate.path)]) continue
      seen.add(candidate.path)
      cleanTabs.push({
        path: candidate.path,
        isPinned: Boolean(candidate.isPinned),
        isPreview: Boolean(candidate.isPreview) && !candidate.isPinned,
        ...(candidate.editorMode === 'wysiwyg' || candidate.editorMode === 'source'
          ? { editorMode: candidate.editorMode }
          : {})
      })
    }
    out[key] = {
      tabs: orderPinnedTabs(cleanTabs),
      activePath: typeof record.activePath === 'string' && record.activePath ? record.activePath : null,
      ...(Object.keys(cleanWebTabs).length > 0 ? { webTabs: cleanWebTabs } : {})
    }
  }
  return out
}


const FLATTEN_NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const flattenedFilesCache = new WeakMap<WorkbenchFileNode[], Map<string, WorkbenchFileNode[]>>()

/** 按当前排序拍平文件列表（目录优先，与树渲染一致），用于删除后挑相邻文件及快速打开弹窗 */
export function flattenSortedFiles(
  nodes: WorkbenchFileNode[],
  sort: WorkbenchSortPreference
): WorkbenchFileNode[] {
  const sortKey = `${sort.key}:${sort.order}`
  let bySort = flattenedFilesCache.get(nodes)
  const cached = bySort?.get(sortKey)
  if (cached) return cached

  const dir = sort.order === 'asc' ? 1 : -1
  const flat: WorkbenchFileNode[] = []
  const walk = (list: WorkbenchFileNode[]): void => {
    const sorted = [...list].sort((a, b) => {
      if (a.isDirectory && !b.isDirectory) return -1
      if (!a.isDirectory && b.isDirectory) return 1
      if (sort.key === 'name' || a.isDirectory || b.isDirectory) {
        return dir * FLATTEN_NAME_COLLATOR.compare(a.name, b.name)
      }
      if (sort.key === 'mtime') return dir * ((a.mtime ?? 0) - (b.mtime ?? 0))
      const diff = (a.size ?? 0) - (b.size ?? 0)
      return diff !== 0
        ? dir * diff
        : FLATTEN_NAME_COLLATOR.compare(a.name, b.name)
    })
    for (const node of sorted) {
      if (node.isHiddenItem) continue
      if (node.isDirectory) {
        if (node.children) walk(node.children)
      } else {
        flat.push(node)
      }
    }
  }
  walk(nodes)

  if (!bySort) {
    bySort = new Map()
    flattenedFilesCache.set(nodes, bySort)
  }
  bySort.set(sortKey, flat)
  return flat
}

/** 仅 legacy pane（旧三栏工作台）允许写入的持久化键：布局/会话恢复类 */
const LEGACY_ONLY_PREF_KEYS = new Set([
  'workbench_leftPaneWidth',
  'workbench_rightPaneWidth',
  'workbench_isLeftCollapsed',
  'workbench_rightPane',
  'workbench_isRightCollapsed',
  'workbench_sidebarModelId',
  'workbench_sidebar2ModelId',
  'workbench_isAiSidebar2Open',
  'workbench_sidebarSlots',
  'workbench_kbPanels',
  'workbench_lastActiveFilePath'
])

/**
 * 面板清单原子持久化：实例表/主栏/副栏/开合与浏览器/终端内容快照一次写入，
 * 避免多键交错写导致恢复时状态组合错位。宽度变化走独立键（高频拖拽解耦）。
 * 新键 workbench_kbPanels 为全局键（不按工作区隔离，与旧槽位配置全局持久化一致）。
 */
function persistKbPanels(
  getState: () => WorkbenchStore,
  storeSetPref: (key: string, value: unknown) => Promise<unknown>
): void {
  const state = getState()
  // openerTabId 是运行态字段（P0-4）：持久化前剥离，重启后关闭回退链自然失效
  const browserSlices: typeof state.panelBrowser = {}
  for (const [panelId, slice] of Object.entries(state.panelBrowser)) {
    browserSlices[panelId] = slice.tabs.some((t) => t.openerTabId !== undefined)
      ? {
          ...slice,
          tabs: slice.tabs.map((t) => {
            if (t.openerTabId === undefined) return t
            const clone = { ...t }
            delete clone.openerTabId
            return clone
          })
        }
      : slice
  }
  const snapshot: KbPanelsSnapshot = {
    version: 1,
    open: state.sidebarOpen,
    panels: state.kbPanels,
    primary: state.kbPrimary,
    primaryWidth: state.kbPrimaryWidth,
    secondary: state.secondaryAutoCollapsed
      ? { ...state.kbSecondary, open: true }
      : state.kbSecondary,
    browser: browserSlices,
    terminal: state.panelTerminal
  }
  void storeSetPref('workbench_kbPanels', snapshot)
}

// 面板快照防抖持久化：浏览器标签标题/导航逐次回流是高频路径，若每次同步写盘，
// 导航密集场景磁盘写放大数倍；结构性操作（建/删/切型/开合/比例）仍走直写，
// 内容态回流（setPanelBrowser/setPanelTerminal）走防抖合并。
// 快照在 flush 时刻生成，合并窗口内的全部中间态天然收敛为最终态。
let kbPanelsPersistTimer: ReturnType<typeof setTimeout> | null = null

function persistKbPanelsDebounced(
  getState: () => WorkbenchStore,
  storeSetPref: (key: string, value: unknown) => Promise<unknown>
): void {
  if (kbPanelsPersistTimer) clearTimeout(kbPanelsPersistTimer)
  kbPanelsPersistTimer = setTimeout(() => {
    kbPanelsPersistTimer = null
    persistKbPanels(getState, storeSetPref)
  }, 400)
}

export type WorkbenchPaneKind = 'legacy' | 'free'

/**
 * 创建单个文件面板（pane）的 workbench store 实例。
 * 所有 pane 共享模块级纯函数与 WorkspaceRepoPool；pane 私有防抖/并发锁收在本闭包内。
 */
export function createWorkbenchPaneStore(
  paneId: string,
  paneKind: WorkbenchPaneKind
): UseBoundStore<StoreApi<WorkbenchStore>> {
  const isLegacy = paneKind === 'legacy'

  // ---- pane 私有的窄窗自适应协调器（仅 legacy 三栏工作台启用，与自由组合文件面板解耦） ----
  const storeBox: { current: UseBoundStore<StoreApi<WorkbenchStore>> | null } = { current: null }
  const reconcileNarrow = (trigger: NarrowReconcileTrigger): void => {
    if (!isLegacy || !storeBox.current) return
    const state = storeBox.current.getState()
    if (!state.isInitialized) return
    const patch = planNarrowLayoutReconcile(
      {
        windowWidth: state.viewportWidth,
        leftPaneMinWidth: state.leftPaneMinWidth,
        isLeftCollapsed: state.isLeftCollapsed,
        leftAutoCollapsed: state.leftAutoCollapsed,
        sidebarOpen: state.sidebarOpen,
        secondaryOpen: state.kbSecondary.open,
        secondaryOrderLen: state.kbSecondary.order.length,
        secondaryAutoCollapsed: state.secondaryAutoCollapsed
      },
      trigger
    )
    if (!patch) return
    storeBox.current.setState((s) => ({
      ...(typeof patch.isLeftCollapsed === 'boolean' ? { isLeftCollapsed: patch.isLeftCollapsed } : {}),
      ...(typeof patch.leftAutoCollapsed === 'boolean' ? { leftAutoCollapsed: patch.leftAutoCollapsed } : {}),
      ...(typeof patch.secondaryAutoCollapsed === 'boolean'
        ? { secondaryAutoCollapsed: patch.secondaryAutoCollapsed }
        : {}),
      ...(typeof patch.secondaryOpen === 'boolean'
        ? { kbSecondary: { ...s.kbSecondary, open: patch.secondaryOpen } }
        : {})
    }))
  }

  // ---- pane 私有的防抖与请求序列锁（旧模块级单例，现按实例隔离） ----
  let autoSaveTimer: ReturnType<typeof setTimeout> | null = null
  let searchTimer: ReturnType<typeof setTimeout> | null = null
  let noticeTimer: ReturnType<typeof setTimeout> | null = null
  let gitNoticeTimer: ReturnType<typeof setTimeout> | null = null
  let currentSearchSeq = 0
  let gitStatusSeq = 0
  /** 未绑定仓库时的持久私有锁槽（refreshGitStatus 无 workspace 时提前返回，实际不会写） */
  const detachedGitLocks = {
    gitStatusInFlight: false,
    gitStatusPending: false,
    lastGitRefreshAt: 0,
    lastGitRepoStamp: null as string | null
  }
  /** 仓库级在途合并锁：bound 时共享 WorkspaceRepo.locks（同 vault 多 pane 天然去重） */
  const gitLocks = (): {
    gitStatusInFlight: boolean
    gitStatusPending: boolean
    lastGitRefreshAt: number
    lastGitRepoStamp: string | null
  } => boundRepo?.locks ?? detachedGitLocks
  let gitBaselineSeq = 0
  let gitBaselinePromise: Promise<void> | null = null
  let gitBaselinePending = false
  let externalFsInFlight = false
  let externalFsPendingWorkspace: string | null = null
  let lastLoadTreeRelinks: Array<{ from: string; to: string }> = []
  let gitStatusRefreshTimer: ReturnType<typeof setTimeout> | null = null
  let newTabSeq = 0

  // ---- 仓库共享引用与文档租约接线（vault 切换时换绑） ----
  let boundRepo: WorkspaceRepo | null = null

  /** 门控持久化：legacy 键仅 legacy pane 可写；其余键全局共享 */
  const storeSetPref = (key: string, value: unknown): Promise<unknown> => {
    if (!isLegacy && LEGACY_ONLY_PREF_KEYS.has(key)) return Promise.resolve()
    return window.api.storeSet(key, value) as Promise<unknown>
  }
  const storeDeletePref = (key: string): Promise<unknown> => {
    if (!isLegacy && LEGACY_ONLY_PREF_KEYS.has(key)) return Promise.resolve()
    return window.api.storeDelete(key) as Promise<unknown>
  }

  /** 标签快照持久化仅 legacy pane 参与（自由工作台走布局预设，由主控接线） */
  const persistWorkspaceTabs = (
    workspacePath: string | null,
    tabs: WorkbenchTabItem[],
    activePath: string | null
  ): void => {
    if (!isLegacy) return
    persistWorkspaceTabsImpl(workspacePath, tabs, activePath, store.getState().editorWebTabs)
  }

  // 网页标签元数据回流（标题/图标/缩放）是高频路径：与侧边槽位同一策略，
  // 结构变化（开/关/排序）直写，内容态回流走约 400ms 防抖合并（参照 persistSidebarSlotsDebounced）。
  let workspaceTabsPersistTimer: ReturnType<typeof setTimeout> | null = null
  const persistWorkspaceTabsDebounced = (): void => {
    if (!isLegacy) return
    if (workspaceTabsPersistTimer) clearTimeout(workspaceTabsPersistTimer)
    workspaceTabsPersistTimer = setTimeout(() => {
      workspaceTabsPersistTimer = null
      const state = store.getState()
      if (!state.workspacePath) return
      persistWorkspaceTabsImpl(state.workspacePath, state.openTabs, state.activeTabPath, state.editorWebTabs)
    }, 400)
  }

  /** 传播仓库共享数据：本 pane 与所有同 vault pane 的镜像同步，并更新 Repo 快照 */
  const propagateRepoPatch = (patch: Partial<WorkbenchStoreState>): void => {
    store.setState(patch)
    if (!boundRepo) return
    if ('fileTree' in patch && patch.fileTree) boundRepo.data.fileTree = patch.fileTree
    if ('showHiddenFiles' in patch && typeof patch.showHiddenFiles === 'boolean') {
      boundRepo.data.showHiddenFiles = patch.showHiddenFiles
    }
    if ('workspaceTags' in patch && patch.workspaceTags) boundRepo.data.workspaceTags = patch.workspaceTags
    if ('workspaceLinks' in patch && patch.workspaceLinks) boundRepo.data.workspaceLinks = patch.workspaceLinks
    if ('gitStatus' in patch) boundRepo.data.gitStatus = patch.gitStatus ?? null
    for (const sibling of listWorkbenchPaneStores()) {
      if (sibling.paneId === paneId) continue
      const siblingState = sibling.api.getState()
      if (!siblingState.workspacePath) continue
      if (normalizeWorkspaceRootKey(siblingState.workspacePath) !== boundRepo.key) continue
      sibling.api.setState(patch)
    }
  }

  /** 当前 vault + 活动文件的跨面板文档键；无活动文件时返回 null（调用方跳过注册） */
  const currentDocKey = (): string | null => {
    const state = store.getState()
    if (!state.workspacePath || !state.activeFilePath) return null
    return normalizeDocKey(state.workspacePath, state.activeFilePath)
  }

  /** vault 绑定：acquire Repo（引用计数 +1），播种共享数据镜像 */
  const bindWorkspaceRepo = (root: string): void => {
    boundRepo = acquireWorkspaceRepo(root, paneId)
    if (boundRepo.data.fileTree.length) {
      store.setState({
        fileTree: boundRepo.data.fileTree,
        showHiddenFiles: boundRepo.data.showHiddenFiles
      })
    } else {
      boundRepo.data.showHiddenFiles = store.getState().showHiddenFiles
    }
    if (boundRepo.data.workspaceTags.length) store.setState({ workspaceTags: boundRepo.data.workspaceTags })
    if (boundRepo.data.workspaceLinks.length) store.setState({ workspaceLinks: boundRepo.data.workspaceLinks })
    if (boundRepo.data.gitStatus) store.setState({ gitStatus: boundRepo.data.gitStatus })
  }

  const unbindWorkspaceRepo = (root: string | null): void => {
    if (root) releaseWorkspaceRepo(root, paneId)
    boundRepo = null
  }



// ---- 以下为原模块级 impure 助手，随工厂闭包按 pane 隔离 ----

function persistWorkspaceTabsImpl(
  workspacePath: string | null,
  tabs: WorkbenchTabItem[],
  activePath: string | null,
  editorWebTabs?: Record<string, KbBrowserTabSnapshot>
): void {
  if (!workspacePath) return
  const key = normalizeWorkspaceTabKey(workspacePath)
  const fileTabs = tabs.filter((t) => !isNewTabPath(t.path))
  const resolvedActive = activePath && !isNewTabPath(activePath) ? activePath : null
  // 网页标签随同一快照持久化：只保存当前仍打开的网页标签中网址为 http/https 的条目；
  // 空网址（起始页形态）与新标签页一样不落盘——重启后没有可恢复的内容。
  const webTabIds = new Set(
    fileTabs.filter((t) => isWebTabPath(t.path)).map((t) => webTabIdOf(t.path))
  )
  let webTabs: Record<string, PersistedEditorWebTab> | undefined
  if (editorWebTabs) {
    for (const [tabId, snapshot] of Object.entries(editorWebTabs)) {
      if (!webTabIds.has(tabId)) continue
      if (!/^https?:\/\//i.test(snapshot.url)) continue
      if (!webTabs) webTabs = {}
      webTabs[tabId] = {
        url: snapshot.url,
        title: snapshot.title,
        ...(typeof snapshot.favicon === 'string' && snapshot.favicon ? { favicon: snapshot.favicon } : {}),
        ...(typeof snapshot.zoomFactor === 'number' && snapshot.zoomFactor > 0
          ? { zoomFactor: snapshot.zoomFactor }
          : {}),
        ...(snapshot.audioMuted === true ? { audioMuted: true } : {})
      }
    }
  }
  workspaceTabsCache = {
    ...workspaceTabsCache,
    [key]: {
      tabs: fileTabs.map((t) => ({
        path: t.path,
        isPinned: t.isPinned,
        isPreview: t.isPreview,
        ...(t.editorMode ? { editorMode: t.editorMode } : {})
      })),
      activePath: resolvedActive,
      ...(webTabs ? { webTabs } : {})
    }
  }
  // 限制最多保留 12 个工作区的标签快照，防止配置膨胀
  const keys = Object.keys(workspaceTabsCache)
  if (keys.length > 12) {
    const trimmed: Record<string, PersistedWorkspaceTabs> = {}
    for (const k of keys.slice(keys.length - 12)) {
      trimmed[k] = workspaceTabsCache[k]
    }
    workspaceTabsCache = trimmed
  }
  void window.api.storeSet(WORKSPACE_TABS_STORE_KEY, workspaceTabsCache)
}

function syncTabsOnOpen(
  tabs: WorkbenchTabItem[],
  mru: string[],
  prevActiveFilePath: string | null,
  prevActiveTabPath: string | null,
  prevEditorMode: EditorMode,
  nextPath: string,
  options?: {
    preview?: boolean
    forcePermanent?: boolean
    insertTarget?: WorkbenchTabInsertTarget
  }
): { openTabs: WorkbenchTabItem[]; mruTabOrder: string[]; restoredEditorMode?: EditorMode } {
  let nextTabs = tabs.map((t) =>
    prevActiveFilePath && t.path === prevActiveFilePath ? { ...t, editorMode: prevEditorMode } : t
  )
  let nextMru = [...mru]
  const existingIdx = nextTabs.findIndex((t) => t.path === nextPath)
  let restoredEditorMode: EditorMode | undefined
  const insertTarget = options?.insertTarget

  const replaceTargetIdx =
    insertTarget?.kind === 'replace' && isNewTabPath(insertTarget.path)
      ? nextTabs.findIndex((t) => t.path === insertTarget.path && !t.isPinned)
      : -1

  const outgoingNewTabIdx =
    replaceTargetIdx !== -1
      ? replaceTargetIdx
      : prevActiveTabPath && isNewTabPath(prevActiveTabPath)
        ? nextTabs.findIndex((t) => t.path === prevActiveTabPath && !t.isPinned)
        : -1

  if (existingIdx !== -1) {
    const existing = nextTabs[existingIdx]
    restoredEditorMode = existing.editorMode
    if (options?.forcePermanent && existing.isPreview) {
      nextTabs = nextTabs.map((t, i) => (i === existingIdx ? { ...t, isPreview: false } : t))
    }
    if (outgoingNewTabIdx !== -1) {
      const droppedPath = nextTabs[outgoingNewTabIdx].path
      nextTabs = nextTabs.filter((_, i) => i !== outgoingNewTabIdx)
      nextMru = nextMru.filter((p) => p !== droppedPath)
    }
  } else if (outgoingNewTabIdx !== -1 && (!insertTarget || insertTarget.kind === 'replace' || insertTarget.kind === 'append')) {
    // 若当前停留在空白“新标签页”或拖入“新标签页”槽位，打开或新建文件时就地替换该标签
    const droppedPath = nextTabs[outgoingNewTabIdx].path
    const replacement: WorkbenchTabItem = {
      path: nextPath,
      isPinned: false,
      isPreview: !options?.forcePermanent && Boolean(options?.preview)
    }
    nextTabs = nextTabs.map((t, i) => (i === outgoingNewTabIdx ? replacement : t))
    nextMru = nextMru.filter((p) => p !== droppedPath)
  } else if (!insertTarget && options?.preview) {
    const previewIdx = nextTabs.findIndex((t) => t.isPreview && !t.isPinned)
    const fresh: WorkbenchTabItem = { path: nextPath, isPinned: false, isPreview: true }
    if (previewIdx !== -1) {
      nextTabs = nextTabs.map((t, i) => (i === previewIdx ? fresh : t))
    } else {
      nextTabs = orderPinnedTabs([...nextTabs, fresh])
    }
  } else {
    if (outgoingNewTabIdx !== -1) {
      const droppedPath = nextTabs[outgoingNewTabIdx].path
      nextTabs = nextTabs.filter((_, i) => i !== outgoingNewTabIdx)
      nextMru = nextMru.filter((p) => p !== droppedPath)
    }
    nextTabs = orderPinnedTabs([
      ...nextTabs,
      { path: nextPath, isPinned: false, isPreview: false }
    ])
  }

  // 根据拖拽落位调整普通标签顺序（固定标签维持固定区位置）
  if (insertTarget && insertTarget.kind !== 'replace') {
    const targetTab = nextTabs.find((t) => t.path === nextPath)
    if (targetTab && !targetTab.isPinned) {
      if (insertTarget.kind === 'append') {
        nextTabs = orderPinnedTabs([
          ...nextTabs.filter((t) => t.path !== nextPath),
          targetTab
        ])
      } else if (insertTarget.path !== nextPath) {
        const withoutTarget = nextTabs.filter((t) => t.path !== nextPath)
        const anchorIdx = withoutTarget.findIndex((t) => t.path === insertTarget.path)
        if (anchorIdx !== -1) {
          const anchor = withoutTarget[anchorIdx]
          const insertIdx = anchor.isPinned
            ? withoutTarget.filter((t) => t.isPinned).length
            : insertTarget.kind === 'before'
              ? anchorIdx
              : anchorIdx + 1
          const reordered = [...withoutTarget]
          reordered.splice(insertIdx, 0, targetTab)
          nextTabs = orderPinnedTabs(reordered)
        }
      }
    }
  }

  nextMru = [nextPath, ...nextMru.filter((p) => p !== nextPath)]
  return { openTabs: nextTabs, mruTabOrder: nextMru, restoredEditorMode }
}

function remapPathPrefix(target: string, oldPrefix: string, newPrefix: string): string {
  if (target === oldPrefix) return newPrefix
  if (target.startsWith(`${oldPrefix}/`)) return newPrefix + target.slice(oldPrefix.length)
  return target
}

function dedupeTabsByPath(tabs: WorkbenchTabItem[]): WorkbenchTabItem[] {
  const seen = new Set<string>()
  const out: WorkbenchTabItem[] = []
  for (const t of tabs) {
    if (seen.has(t.path)) continue
    seen.add(t.path)
    out.push(t)
  }
  return orderPinnedTabs(out)
}

function isUnderAnyPath(target: string, prefixes: string[]): boolean {
  return prefixes.some((p) => target === p || target.startsWith(`${p}/`))
}

function pickFallbackTabPath(tabs: WorkbenchTabItem[], mru: string[], closedIdx?: number): string | null {
  const validSet = new Set(tabs.map((t) => t.path))
  for (const p of mru) {
    if (validSet.has(p)) return p
  }
  if (tabs.length === 0) return null
  if (typeof closedIdx === 'number' && closedIdx >= 0) {
    return tabs[Math.min(closedIdx, tabs.length - 1)]?.path ?? null
  }
  return tabs[0]?.path ?? null
}

// 收集树中所有相对路径（含目录），用于判断当前激活文件是否被外部删除/移走
function collectTreePaths(nodes: WorkbenchFileNode[], out: Set<string>): Set<string> {
  for (const node of nodes) {
    out.add(node.path)
    if (node.children) collectTreePaths(node.children, out)
  }
  return out
}

/** 文件树已经带 size/mtime，直接当对账索引，主进程无需再扫盘。 */
function collectFileIndex(nodes: WorkbenchFileNode[], out: Array<{ path: string; size?: number; mtime?: number }>): void {
  for (const node of nodes) {
    if (node.isHiddenItem) continue
    if (node.isDirectory) {
      if (node.children) collectFileIndex(node.children, out)
    } else {
      out.push({ path: node.path, size: node.size, mtime: node.mtime })
    }
  }
}

function patchDirectoryChildren(
  nodes: WorkbenchFileNode[],
  targetPath: string,
  children: WorkbenchFileNode[],
  truncatedCount?: number
): WorkbenchFileNode[] {
  let changed = false
  const next = nodes.map((node) => {
    if (!node.isDirectory) return node
    if (node.path === targetPath) {
      changed = true
      return {
        ...node,
        children,
        lazyChildren: false,
        truncatedCount
      }
    }
    if (node.children && targetPath.startsWith(`${node.path}/`)) {
      const updatedChildren = patchDirectoryChildren(node.children, targetPath, children, truncatedCount)
      if (updatedChildren !== node.children) {
        changed = true
        return { ...node, children: updatedChildren }
      }
    }
    return node
  })
  return changed ? next : nodes
}

function mergeExpandedLazyNodes(
  prevTree: WorkbenchFileNode[],
  nextTree: WorkbenchFileNode[],
  expandedFolderIds: ReadonlySet<string>
): { tree: WorkbenchFileNode[]; refreshPaths: string[] } {
  if (expandedFolderIds.size === 0) return { tree: nextTree, refreshPaths: [] }
  const prevDirs = new Map<string, WorkbenchFileNode>()
  const collectPrev = (nodes: WorkbenchFileNode[]): void => {
    for (const node of nodes) {
      if (!node.isDirectory) continue
      if (Array.isArray(node.children)) prevDirs.set(node.path, node)
      if (node.children) collectPrev(node.children)
    }
  }
  collectPrev(prevTree)

  const refreshPaths: string[] = []
  const apply = (nodes: WorkbenchFileNode[]): WorkbenchFileNode[] =>
    nodes.map((node) => {
      if (!node.isDirectory) return node
      if (node.lazyChildren && expandedFolderIds.has(node.id)) {
        refreshPaths.push(node.path)
        const prev = prevDirs.get(node.path)
        if (prev && Array.isArray(prev.children)) {
          return {
            ...node,
            lazyChildren: false,
            children: prev.children,
            truncatedCount: prev.truncatedCount
          }
        }
        return node
      }
      if (node.children && node.children.length > 0) {
        return { ...node, children: apply(node.children) }
      }
      return node
    })

  return { tree: apply(nextTree), refreshPaths }
}

function findNode(nodes: WorkbenchFileNode[], target: string): WorkbenchFileNode | null {
  for (const node of nodes) {
    if (node.path === target) return node
    if (node.isDirectory && node.children) {
      const hit = findNode(node.children, target)
      if (hit) return hit
    }
  }
  return null
}


/** 路径是否命中待删除项（含被删目录下的子项） */
function isDeletedPath(target: string, deletedPaths: readonly string[]): boolean {
  return deletedPaths.some(path => target === path || target.startsWith(`${path}/`))
}

/** 删除后接管编辑器的文件：先向后取同序位的幸存文件，没有则向前取 */
function pickAdjacentFileInDirectory(
  flat: WorkbenchFileNode[],
  activePath: string,
  deletedPaths: readonly string[]
): string | null {
  const index = flat.findIndex(node => node.path === activePath)
  if (index < 0) return null
  const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/') + 1)
  const parent = parentOf(activePath)
  const canOpen = (path: string): boolean =>
    parentOf(path) === parent && !isDeletedPath(path, deletedPaths)
  for (let i = index + 1; i < flat.length; i++) {
    if (canOpen(flat[i].path)) return flat[i].path
  }
  for (let i = index - 1; i >= 0; i--) {
    if (canOpen(flat[i].path)) return flat[i].path
  }
  return null
}

/** 从树中移除指定路径；无命中时返回原引用，避免整棵树被重建触发全量重渲染 */
function removeTreePaths(nodes: WorkbenchFileNode[], deletedPaths: readonly string[]): WorkbenchFileNode[] {
  let changed = false
  const next: WorkbenchFileNode[] = []
  for (const node of nodes) {
    if (isDeletedPath(node.path, deletedPaths)) {
      changed = true
      continue
    }
    if (!node.children) {
      next.push(node)
      continue
    }
    const children = removeTreePaths(node.children, deletedPaths)
    if (children === node.children) {
      next.push(node)
    } else {
      changed = true
      next.push({ ...node, children })
    }
  }
  return changed ? next : nodes
}

/**
 * 删除失败时还原编辑器：乐观移除已经清空了内容，必须把原状态写回去，
 * 否则文件还在磁盘上却显示为空文档。
 */
function buildActiveFilePayload(relativePath: string, data: WorkbenchFileInfo) {
  return {
    activeFilePath: relativePath,
    activeFileContent: data.content,
    activeFileCategory: data.category || getFileCategory(relativePath),
    activeFileDataUrl: data.dataUrl || null,
    activeFileUrl: data.fileUrl || null,
    activeFileMime: data.mimeType || null,
    activeFileSize: data.size,
    activeFileOversized: !!data.isOversized,
    isDirty: false,
    saveStatus: 'saved' as const,
    lastSavedAt: data.mtime,
    conflictDiskContent: null
  }
}

function restoreActiveFileState(
  snapshot: Pick<
    WorkbenchStoreState,
    | 'activeFilePath'
    | 'activeFileContent'
    | 'activeFileCategory'
    | 'activeFileDataUrl'
    | 'activeFileUrl'
    | 'activeFileMime'
    | 'activeFileSize'
    | 'activeFileOversized'
    | 'isDirty'
    | 'saveStatus'
    | 'conflictDiskContent'
  >
): void {
  store.setState({
    activeFilePath: snapshot.activeFilePath,
    activeTabPath: snapshot.activeFilePath,
    activeFileContent: snapshot.activeFileContent,
    activeFileCategory: snapshot.activeFileCategory,
    activeFileDataUrl: snapshot.activeFileDataUrl,
    activeFileUrl: snapshot.activeFileUrl,
    activeFileMime: snapshot.activeFileMime,
    activeFileSize: snapshot.activeFileSize,
    activeFileOversized: snapshot.activeFileOversized,
    isDirty: snapshot.isDirty,
    saveStatus: snapshot.saveStatus,
    conflictDiskContent: snapshot.conflictDiskContent
  })
  if (snapshot.activeFilePath) {
    void storeSetPref('workbench_lastActiveFilePath', snapshot.activeFilePath)
  }
}

async function finishDeletedTabSelection(
  workspacePath: string,
  hitsActive: boolean,
  adjacentPath: string | null
): Promise<void> {
  const state = store.getState()
  if (state.workspacePath !== workspacePath) return
  if (hitsActive && !state.activeTabPath && !state.openingFilePath) {
    const target = pickFallbackTabPath(state.openTabs, state.mruTabOrder) || adjacentPath
    if (target) await state.activateTab(target)

    const current = store.getState()
    if (current.workspacePath !== workspacePath) return
    if (!current.activeTabPath && !current.openingFilePath) {
      const error = current.error
      await current.createNewTab()
      if (error) store.setState({ error })
    }
  }
  const current = store.getState()
  persistWorkspaceTabs(workspacePath, current.openTabs, current.activeTabPath)
}

/**
 * 编辑器跟随外部改名：没有导图的文档不会出现在对账结果里，
 * 用同一套“大小 + mtime”判据在内存里补一次。
 * 两层守卫：① 命中路径必须是本次扫描新出现的（在旧树同路径无节点）——
 * 一直存在于别处的同指纹文件不是改名目标，且批量生成/脚手架产物常共享
 * size+mtime，不排掉会把唯一命中污染成多义而放弃；② 多义时优先同目录
 * （外部重命名绝大多数发生在原目录内），同目录唯一即采信，否则放弃。
 */
function findRenamedNode(
  previous: WorkbenchFileNode[],
  next: WorkbenchFileNode[],
  activePath: string
): string | null {
  const before = findNode(previous, activePath)
  if (!before || before.isDirectory) return null
  const previousPaths = collectTreePaths(previous, new Set<string>())
  const matches: Array<{ path: string; sameDirectory: boolean }> = []
  const activeDir = activePath.includes('/') ? activePath.slice(0, activePath.lastIndexOf('/')) : ''
  const walk = (nodes: WorkbenchFileNode[]): void => {
    for (const node of nodes) {
      if (node.isDirectory) {
        if (node.children) walk(node.children)
        continue
      }
      if (node.path === activePath) continue
      if (node.size !== before.size || node.mtime !== before.mtime) continue
      if (node.extension !== before.extension) continue
      // 旧树同路径已有节点的文件一直在原处，与本次消失事件无关
      if (previousPaths.has(node.path)) continue
      const dir = node.path.includes('/') ? node.path.slice(0, node.path.lastIndexOf('/')) : ''
      matches.push({ path: node.path, sameDirectory: dir === activeDir })
    }
  }
  walk(next)
  if (matches.length === 1) return matches[0].path
  if (matches.length === 0) return null
  const sameDir = matches.filter((m) => m.sameDirectory)
  return sameDir.length === 1 ? sameDir[0].path : null
}

function reconcileMindmaps(
  workspaceRoot: string,
  tree: WorkbenchFileNode[]
): Promise<{ deleted: number; relinked: number; relinks: Array<{ from: string; to: string }>; pendingDeletions: Array<{ conversationId: string; relativePath: string }> } | null> {
  const index: Array<{ path: string; size?: number; mtime?: number }> = []
  collectFileIndex(tree, index)
  return window.api.workbench.reconcileMindmaps(workspaceRoot, index)
    .then(res => {
      if (!res.success || !res.data) return null
      for (const link of res.data.relinks) {
        recentRelinks.set(relinkKey(workspaceRoot, link.from), link.to)
      }
      if (res.data.pendingDeletions?.length) {
        store.setState({ pendingMindmapDeletions: res.data.pendingDeletions })
      } else if (res.data.pendingDeletions) {
        store.setState({ pendingMindmapDeletions: null })
      }
      // 只是恢复上次打开的文档用的短期映射，不做无界增长。
      while (recentRelinks.size > 200) {
        const oldest = recentRelinks.keys().next().value
        if (oldest === undefined) break
        recentRelinks.delete(oldest)
      }
      return res.data
    })
    .catch(() => null)
}

/**
 * 文件树刷新后，按磁盘最新状态对齐当前打开的文档（处理外部改名、删除与磁盘修改）。
 */
async function reconcileActiveFileWithTree(
  workspacePath: string,
  previousTree: WorkbenchFileNode[],
  nextTree: WorkbenchFileNode[],
  relinks: Array<{ from: string; to: string }>,
  options?: { skipBaselineRefresh?: boolean }
): Promise<void> {
  const paneSnapshot = store.getState()
  if (paneSnapshot.workspacePath !== workspacePath) return
  paneSnapshot.flushActiveEditorSync()
  const { activeFilePath, isDirty, lastSavedAt, openTabs, mruTabOrder, closedTabHistory } =
    store.getState()
  const allPaths = collectTreePaths(nextTree, new Set<string>())

  // 活动文件的改名判定先于标签迁移：下面迁移 activeTabPath 后旧路径已从 tabs 视角消失，
  // 若在迁移之后再判定会把「已跟随」与「原始消失」两种情形混在一起。
  const renamedTo = activeFilePath
    ? relinks.find(link => link.from === activeFilePath)?.to ??
      (findNode(nextTree, activeFilePath) ? null : findRenamedNode(previousTree, nextTree, activeFilePath))
    : null

  // 同步外部改名与删除到所有已打开标签页
  if (openTabs.length > 0) {
    const relinkMap = new Map(relinks.map((r) => [r.from, r.to]))
    let tabsChanged = false
    const nextOpenTabs: WorkbenchTabItem[] = []
    const seenTabPaths = new Set<string>()
    for (const tab of openTabs) {
      if (isVirtualTabPath(tab.path)) {
        if (!seenTabPaths.has(tab.path)) {
          seenTabPaths.add(tab.path)
          nextOpenTabs.push(tab)
        }
        continue
      }
      let nextPath = relinkMap.get(tab.path) ?? tab.path
      if (!allPaths.has(nextPath)) {
        const guessed = findRenamedNode(previousTree, nextTree, tab.path)
        if (guessed && allPaths.has(guessed)) nextPath = guessed
      }
      if (!allPaths.has(nextPath)) {
        tabsChanged = true
        continue
      }
      if (nextPath !== tab.path) tabsChanged = true
      if (!seenTabPaths.has(nextPath)) {
        seenTabPaths.add(nextPath)
        nextOpenTabs.push(nextPath === tab.path ? tab : { ...tab, path: nextPath })
      } else {
        tabsChanged = true
      }
    }
    if (tabsChanged) {
      const nextMru = mruTabOrder
        .map((p) => relinkMap.get(p) ?? p)
        .filter((p, i, arr) => seenTabPaths.has(p) && arr.indexOf(p) === i)
      const nextClosed = closedTabHistory
        .map((p) => relinkMap.get(p) ?? p)
        .filter((p) => allPaths.has(p))
      // activeTabPath 必须同步迁移：它是标签条与视图栈的活动键，漏迁后
      // activeTabPath !== activeFilePath，WorkbenchEditor 的活动 surface 不再创建，
      // 编辑器区域永久空白（dirty 重命名实测复现）。
      const prevActiveTabPath = store.getState().activeTabPath
      const nextActiveTabPath =
        prevActiveTabPath && renamedTo && prevActiveTabPath === activeFilePath
          ? renamedTo
          : prevActiveTabPath && !seenTabPaths.has(prevActiveTabPath) && !isVirtualTabPath(prevActiveTabPath)
            ? null
            : prevActiveTabPath
      store.setState({
        openTabs: orderPinnedTabs(nextOpenTabs),
        mruTabOrder: nextMru,
        closedTabHistory: nextClosed,
        activeTabPath: nextActiveTabPath
      })
      persistWorkspaceTabs(workspacePath, orderPinnedTabs(nextOpenTabs), nextActiveTabPath)
    }
  }
  const currentPath = renamedTo ?? activeFilePath
  if (!currentPath) return

  // 文件被外部删除/移走（或被重命名成别的路径）：若还有其他打开的标签则切过去，否则清空编辑器
  if (!allPaths.has(currentPath)) {
    const remaining = store.getState().openTabs.filter((t) => t.path !== activeFilePath)
    const fallbackPath = pickFallbackTabPath(remaining, store.getState().mruTabOrder)
    store.setState({
      activeFilePath: null,
      activeTabPath: null,
      activeFileContent: '',
      activeFileCategory: null,
      activeFileDataUrl: null,
      activeFileUrl: null,
      activeFileMime: null,
      activeFileSize: null,
      activeFileOversized: false,
      isDirty: false,
      saveStatus: 'saved',
      lastSavedAt: null,
      conflictDiskContent: null,
      openTabs: remaining
    })
    store.setState({
      gitBaselinePath: null,
      gitBaselineStatus: 'idle',
      gitBaselineSha: null,
      gitBaselineContent: null
    })
    if (fallbackPath) {
      void store.getState().activateTab(fallbackPath)
    } else {
      persistWorkspaceTabs(workspacePath, [], null)
      void window.api.storeDelete('workbench_lastActiveFilePath')
    }
    return
  }

  // 文件还在：对比 mtime 决定是否重载内容；外部重命名（mtime 不变）也要刷新 activeFileUrl 与分类
  const node = findNode(nextTree, currentPath)
  if (!node || node.isDirectory) return

  const mtimeChanged =
    typeof node.mtime === 'number' &&
    (lastSavedAt === null || Math.abs(node.mtime - lastSavedAt) > 1)
  const diskNewer = typeof node.mtime === 'number' && lastSavedAt !== null && node.mtime - lastSavedAt > 2
  const nextCategory = getFileCategory(currentPath)
  const reloadable =
    nextCategory === 'markdown' ||
    nextCategory === 'text' ||
    nextCategory === 'code' ||
    nextCategory === 'mindmap'

  if (!renamedTo && (!mtimeChanged || !reloadable)) return

  let fileRes: { success: boolean; data?: WorkbenchFileInfo } | null = null
  try {
    fileRes = await window.api.workbench.readFile(workspacePath, currentPath)
  } catch {
    fileRes = null
  }
  if (store.getState().workspacePath !== workspacePath) return

  if (renamedTo) {
    void window.api.storeSet('workbench_lastActiveFilePath', renamedTo)
    if (!options?.skipBaselineRefresh) {
      void store.getState().refreshGitBaseline()
    }
  }

  if (isDirty) {
    if (diskNewer) {
      store.setState({
        ...(renamedTo && fileRes?.success && fileRes.data
          ? {
              activeFilePath: currentPath,
              activeFileCategory: fileRes.data.category || nextCategory,
              activeFileDataUrl: fileRes.data.dataUrl || null,
              activeFileUrl: fileRes.data.fileUrl || null,
              activeFileMime: fileRes.data.mimeType || null,
              activeFileSize: fileRes.data.size,
              activeFileOversized: !!fileRes.data.isOversized
            }
          : renamedTo
            ? {
                activeFilePath: currentPath,
                activeFileCategory: nextCategory,
                activeFileUrl: null,
                activeFileDataUrl: null
              }
            : {}),
        saveStatus: 'conflict',
        conflictDiskContent:
          fileRes?.success && fileRes.data
            ? (fileRes.data.isOversized ? null : fileRes.data.content)
            : ''
      })
    } else if (renamedTo) {
      store.setState(
        fileRes?.success && fileRes.data
          ? {
              activeFilePath: currentPath,
              activeFileCategory: fileRes.data.category || nextCategory,
              activeFileDataUrl: fileRes.data.dataUrl || null,
              activeFileUrl: fileRes.data.fileUrl || null,
              activeFileMime: fileRes.data.mimeType || null,
              activeFileSize: fileRes.data.size,
              activeFileOversized: !!fileRes.data.isOversized
            }
          : {
              activeFilePath: currentPath,
              activeFileCategory: nextCategory,
              activeFileUrl: null,
              activeFileDataUrl: null
            }
      )
    }
    return
  }

  if (fileRes?.success && fileRes.data) {
    store.setState(buildActiveFilePayload(currentPath, fileRes.data))
  } else if (renamedTo) {
    store.setState({
      activeFilePath: currentPath,
      activeFileCategory: nextCategory,
      activeFileUrl: null,
      activeFileDataUrl: null
    })
  }
}


  const store = create<WorkbenchStore>((set, get) => ({

// ---- store 实例主体 ----
  // 初始状态
  paneId,
  workspacePath: null,
  workspaceName: '',
  workspaceGeneration: 0,
  recentWorkspaces: [],
  defaultWorkspacePath: null,
  fileTree: [],
  expandedFolderIds: new Set<string>(),
  isLoadingTree: false,
  showHiddenFiles: false,
  loadingDirectoryPaths: new Set<string>(),
  pendingTreeReveal: null,
  isInitialized: false,

  activeFilePath: null,
  openingFilePath: null,
  activeTabPath: null,
  isQuickOpenOpen: false,
  quickOpenAnchorRect: null,
  openTabs: [],
  mruTabOrder: [],
  closedTabHistory: [],
  closedWebTabSnapshots: {},
  activeFileContent: '',
  activeFileCategory: null,
  activeFileDataUrl: null,
  activeFileUrl: null,
  activeFileMime: null,
  activeFileSize: null,
  activeFileOversized: false,
  activeAnnotationCount: 0,
  isDirty: false,
  saveStatus: 'saved',
  lastSavedAt: null,
  activeFileReadOnly: false,
  activeFileLeaseOwner: null,
  conflictDiskContent: null,
  htmlEditFlusher: null,
  officeEditSaveHandler: null,
  mindmapSaveHandler: null,
  htmlEditLeaveGuard: null,
  htmlVisualEditing: false,
  codePreviewEditable: false,
  lightPreviewSurface: false,
  markdownSyncFlusher: null,
  sourceSyncFlusher: null,

  searchQuery: '',
  isSearching: false,
  searchResults: [],
  workspaceTags: [],
  workspaceLinks: [],

  fileSort: { key: 'name', order: 'asc' },

  leftPaneWidth: WORKBENCH_BASE_MIN_LEFT_WIDTH,
  leftPaneMinWidth: WORKBENCH_BASE_MIN_LEFT_WIDTH,
  rightPaneWidth: 420,
  isLeftCollapsed: false,
  viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1400,
  leftAutoCollapsed: false,
  secondaryAutoCollapsed: false,
  sidebarOpen: true,
  kbPanels: {},
  kbPrimary: { current: null, cache: {} },
  kbPrimaryWidth: KB_PRIMARY_WIDTH_DEFAULT,
  kbSecondary: { order: [], activeId: null, open: true },
  panelBrowser: {},
  editorWebTabs: {},
  editorWebActiveId: null,
  editorWebLoading: {},
  editorWebAudible: {},
  supportsWebTabs: isLegacy,
  panelTerminal: {},
  focusFlash: null,
  showMarginNotes: false,
  imageBackgroundTheme: 'checkerboard',
  markdownBackgroundTheme: 'light',
  pdfBackgroundTheme: 'light',
  docxBackgroundTheme: 'light',
  pptxBackgroundTheme: 'light',
  pendingMindmapSelection: null,
  pendingConversationOpen: null,
  editorMode: 'wysiwyg',
  frontmatterPanelCollapsed: false,
  contentWidth: 'medium',
  documentAnnotationFlusher: null,

  error: null,
  notice: null,
  pendingMindmapDeletions: null,
  draggingNodes: null,
  gitStatus: null,
  isGitLoading: false,
  isGitBusy: false,
  gitNotice: null,
  gitBaselinePath: null,
  gitBaselineStatus: 'idle',
  gitBaselineSha: null,
  gitBaselineContent: null,

  initWorkbench: async () => {
    if (get().isInitialized) return
    try {
      // 绑定一次外部文件系统监听：主进程 watcher 去抖广播后静默重扫文件树
      bindWorkbenchHubListeners()
      const [
        savedPath,
        savedActiveFile,
        savedLeftWidth,
        savedRightWidth,
        savedLeftCollapsed,
        savedRightPane,
        savedRightCollapsed,
        savedSidebarModel,
        savedSidebar2Model,
        savedAiSidebar2Open,
        savedEditorMode,
        savedRecentWorkspaces,
        savedFileSort,
        savedImageBackgroundTheme,
        savedMarkdownBgTheme,
        savedPdfBgTheme,
        savedDocxBgTheme,
        savedPptxBgTheme,
        savedContentWidth,
        savedSidebarSlots,
        savedKbPanels,
        savedWorkspaceTabs,
        savedShowHiddenFiles
      ] = await Promise.all([
        window.api.storeGet('workbench_lastWorkspacePath') as Promise<string | null>,
        window.api.storeGet('workbench_lastActiveFilePath') as Promise<string | null>,
        window.api.storeGet('workbench_leftPaneWidth') as Promise<number | null>,
        window.api.storeGet('workbench_rightPaneWidth') as Promise<number | null>,
        window.api.storeGet('workbench_isLeftCollapsed') as Promise<boolean | null>,
        window.api.storeGet('workbench_rightPane') as Promise<WorkbenchRightPane | null>,
        window.api.storeGet('workbench_isRightCollapsed') as Promise<boolean | null>,
        window.api.storeGet('workbench_sidebarModelId') as Promise<string | null>,
        window.api.storeGet('workbench_sidebar2ModelId') as Promise<string | null>,
        window.api.storeGet('workbench_isAiSidebar2Open') as Promise<boolean | null>,
        window.api.storeGet('workbench_editorMode') as Promise<EditorMode | null>,
        window.api.storeGet('workbench_recentWorkspaces') as Promise<string[] | null>,
        window.api.storeGet('workbench_fileSort') as Promise<WorkbenchSortPreference | null>,
        window.api.storeGet('workbench_imageBackgroundTheme') as Promise<ImageBackgroundTheme | null>,
        window.api.storeGet('workbench_markdownBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_pdfBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_docxBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_pptxBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_contentWidth') as Promise<WorkbenchContentWidth | null>,
        window.api.storeGet('workbench_sidebarSlots') as Promise<KbSidebarSlotsSnapshot | null>,
        window.api.storeGet('workbench_kbPanels') as Promise<KbPanelsSnapshot | null>,
        window.api.storeGet(WORKSPACE_TABS_STORE_KEY) as Promise<unknown>,
        window.api.storeGet(SHOW_HIDDEN_FILES_STORE_KEY) as Promise<unknown>
      ])
      workspaceTabsCache = sanitizePersistedTabs(savedWorkspaceTabs)
      showHiddenFilesCache = sanitizeShowHiddenFilesMap(savedShowHiddenFiles)

      const updates: Partial<WorkbenchStoreState> = {
        isInitialized: true,
        viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1400
      }
      const currentMinLeft = get().leftPaneMinWidth
      if (typeof savedLeftWidth === 'number' && savedLeftWidth >= WORKBENCH_BASE_MIN_LEFT_WIDTH && savedLeftWidth <= WORKBENCH_MAX_LEFT_WIDTH) {
        updates.leftPaneWidth = Math.max(currentMinLeft, savedLeftWidth)
      }
      if (typeof savedLeftCollapsed === 'boolean') {
        updates.isLeftCollapsed = savedLeftCollapsed
      }
      const resolvedDualAi = typeof savedAiSidebar2Open === 'boolean' ? savedAiSidebar2Open : false
      // ── 侧边栏面板实例恢复（主/副双栏 redesign 迁移） ──
      // 读取顺序：新键 workbench_kbPanels 优先；缺失时从旧槽位键 workbench_sidebarSlots 迁移，
      // 再缺失时从更早的四键（rightPane/isAiSidebar2Open/sidebarModelId×2）等价构造后迁移。
      // 旧键冻结不再写入，仅作首次迁移读取；值里的 local-agent 迁移为 agent 类型实例。
      const legacyModelToType = (modelId: string | null | undefined): KbPanelKind =>
        modelId === 'local-agent' ? 'agent' : 'ai'

      // 槽位快照 → 面板实例的迁移核心（两条旧键路径共用）：
      // slot1 → 主栏 current；slot2 → 副栏首个面板。
      // Agent 会话连续性：slot1 agent 继承 instanceKey 'ai'，slot2 继承 'ai2'——
      // 主进程 agent_pane_prefs/pin 全按 ownerId 持久化，迁移后进行中的会话/记忆完整连续。
      // 去重（新模型不变量）：单例类型同类型双开取先者弃后者；同平台双 AI 保留先者。
      const migrateSlotsToPanels = (
        slots: KbSidebarSlot[],
        aiModel: Partial<Record<KbSlotId, string>>,
        browser: Partial<Record<KbSlotId, { tabs: KbBrowserTabSnapshot[]; activeTabId: string }>> | undefined,
        terminal: Partial<Record<KbSlotId, KbTerminalSlotSnapshot>> | undefined,
        open: boolean
      ): void => {
        const models = useAppStore.getState().models
        const fallbackPlatform = models[0]?.id ?? 'chatgpt'
        const panels: Record<string, KbPanelInstance> = {}
        const browserSlices: Record<string, { tabs: KbBrowserTabSnapshot[]; activeTabId: string }> = {}
        const terminalSlices: Record<string, KbTerminalSlotSnapshot> = {}
        const primary: KbPrimaryState = { current: null, cache: {} }
        const secondary: KbSecondaryState = { order: [], activeId: null, open: true }
        const migrationNotes: string[] = []
        const now = Date.now()
        interface SlotCandidate {
          slotId: KbSlotId
          instance: KbPanelInstance
          browserSnap?: { tabs: KbBrowserTabSnapshot[]; activeTabId: string }
          terminalSnap?: KbTerminalSlotSnapshot
        }
        const candidates: SlotCandidate[] = []
        slots.forEach((slot, index) => {
          const panelId = `kbp-migrated-${slot.id}`
          const instance: KbPanelInstance = {
            id: panelId,
            kind: slot.type,
            createdAt: now,
            lastActiveAt: now - index
          }
          if (slot.type === 'ai') {
            const modelId = aiModel[slot.id]
            instance.platform =
              modelId && models.some((m) => m.id === modelId) ? modelId : fallbackPlatform
          }
          if (slot.type === 'agent') {
            instance.agentSessionKey = slot.id === 'slot2' ? 'ai2' : 'ai'
          }
          candidates.push({
            slotId: slot.id,
            instance,
            browserSnap: browser?.[slot.id],
            terminalSnap: terminal?.[slot.id]
          })
        })
        // 去重扫描：按候选顺序，单例同类型后者丢弃；
        // 同平台双 AI 不去重——平台非实例身份（面板内可切换），双 AI 在新模型下合法
        const accepted: SlotCandidate[] = []
        const seenSingletonKinds = new Set<string>()
        for (const candidate of candidates) {
          const kind = candidate.instance.kind
          if (kind === 'browser' || kind === 'terminal' || kind === 'mindmap') {
            if (seenSingletonKinds.has(kind)) {
              migrationNotes.push(`丢弃重复单例「${kind}」（${candidate.slotId}，旧模型允许同类型双开）`)
              continue
            }
            seenSingletonKinds.add(kind)
          }
          accepted.push(candidate)
        }
        for (const candidate of accepted) {
          panels[candidate.instance.id] = candidate.instance
          if (candidate.browserSnap) browserSlices[candidate.instance.id] = candidate.browserSnap
          if (candidate.terminalSnap) terminalSlices[candidate.instance.id] = candidate.terminalSnap
        }
        // 落位：首位候选入主栏 current；其余按序入副栏。
        // slot1 被去重丢弃而 slot2 存活的边缘场景下，slot2 提升为主栏
        //（其 agent 键继承 'ai2' 不变，会话连续性保持）
        const [first, ...rest] = accepted
        if (first) primary.current = first.instance.id
        for (const item of rest) {
          secondary.order.push(item.instance.id)
        }
        secondary.activeId = rest.length > 0 ? rest[rest.length - 1].instance.id : null
        if (migrationNotes.length > 0) {
          console.warn('[kb-panels] 槽位→面板迁移去重：', migrationNotes)
        }
        updates.kbPanels = panels
        updates.kbPrimary = primary
        updates.kbSecondary = secondary
        updates.panelBrowser = browserSlices
        updates.panelTerminal = terminalSlices
        updates.sidebarOpen = open
      }

      if (
        savedKbPanels &&
        savedKbPanels.version === 1 &&
        savedKbPanels.panels &&
        typeof savedKbPanels.panels === 'object'
      ) {
        // 新键直读：形状校验后落位；内容快照按实例 id 对齐过滤（防游离数据）
        const panels: Record<string, KbPanelInstance> = {}
        for (const [id, raw] of Object.entries(savedKbPanels.panels)) {
          if (!raw || typeof raw !== 'object') continue
          const kind = (raw as KbPanelInstance).kind
          if (kind !== 'ai' && kind !== 'agent' && kind !== 'browser' && kind !== 'mindmap' && kind !== 'terminal') continue
          panels[id] = {
            id,
            kind,
            platform: typeof (raw as KbPanelInstance).platform === 'string' ? (raw as KbPanelInstance).platform : undefined,
            agentSessionKey:
              typeof (raw as KbPanelInstance).agentSessionKey === 'string'
                ? (raw as KbPanelInstance).agentSessionKey
                : undefined,
            createdAt: typeof (raw as KbPanelInstance).createdAt === 'number' ? (raw as KbPanelInstance).createdAt : Date.now(),
            lastActiveAt:
              typeof (raw as KbPanelInstance).lastActiveAt === 'number' ? (raw as KbPanelInstance).lastActiveAt : Date.now()
          }
        }
        // 位置引用对齐过滤：不可达的实例引用剔除；游离实例（不在任何位置）降级收进副栏尾部
        const primary: KbPrimaryState = {
          current: savedKbPanels.primary?.current && panels[savedKbPanels.primary.current] ? savedKbPanels.primary.current : null,
          cache: {}
        }
        const rawCache = savedKbPanels.primary?.cache ?? {}
        for (const [kind, pid] of Object.entries(rawCache)) {
          if (pid && panels[pid] && panels[pid].kind === kind && pid !== primary.current) {
            primary.cache[kind as KbPanelKind] = pid
          }
        }
        const cachedIds = Object.values(primary.cache).filter((pid): pid is string => typeof pid === 'string')
        const order = (savedKbPanels.secondary?.order ?? []).filter(
          (pid) => panels[pid] && pid !== primary.current && !cachedIds.includes(pid)
        )
        const reachable = new Set<string>([primary.current ?? '', ...cachedIds, ...order])
        for (const id of Object.keys(panels)) {
          if (!reachable.has(id)) {
            console.warn(`[kb-panels] 恢复发现游离实例 ${id}，降级收进副栏尾部`)
            order.push(id)
          }
        }
        const activeId =
          savedKbPanels.secondary?.activeId && order.includes(savedKbPanels.secondary.activeId)
            ? savedKbPanels.secondary.activeId
            : order[order.length - 1] ?? null
        const browserSlices: Record<string, { tabs: KbBrowserTabSnapshot[]; activeTabId: string }> = {}
        for (const [pid, snap] of Object.entries(savedKbPanels.browser ?? {})) {
          if (panels[pid] && Array.isArray(snap?.tabs) && typeof snap.activeTabId === 'string') browserSlices[pid] = snap
        }
        const terminalSlices: Record<string, KbTerminalSlotSnapshot> = {}
        for (const [pid, snap] of Object.entries(savedKbPanels.terminal ?? {})) {
          if (panels[pid] && Array.isArray(snap?.tabs) && typeof snap.activeTabId === 'string') terminalSlices[pid] = snap
        }
        updates.kbPanels = panels
        updates.kbPrimary = primary
        updates.kbSecondary = {
          order,
          activeId,
          open: savedKbPanels.secondary?.open !== false
        }
        updates.panelBrowser = browserSlices
        updates.panelTerminal = terminalSlices
        updates.sidebarOpen = savedKbPanels.open !== false
        if (typeof savedKbPanels.primaryWidth === 'number') {
          updates.kbPrimaryWidth = Math.round(
            Math.min(KB_PRIMARY_WIDTH_MAX, Math.max(KB_PRIMARY_WIDTH_MIN, savedKbPanels.primaryWidth))
          )
        }
      } else if (
        savedSidebarSlots &&
        savedSidebarSlots.version === 1 &&
        Array.isArray(savedSidebarSlots.slots) &&
        savedSidebarSlots.slots.length > 0
      ) {
        const slots = savedSidebarSlots.slots
          .filter((s): s is KbSidebarSlot =>
            !!s &&
            (s.id === 'slot1' || s.id === 'slot2') &&
            (s.type === 'ai' || s.type === 'agent' || s.type === 'browser' || s.type === 'mindmap' || s.type === 'terminal')
          )
          .slice(0, 2)
        if (slots.length > 0) {
          console.log('[kb-panels] 从旧槽位快照迁移到面板实例模型')
          migrateSlotsToPanels(
            slots,
            savedSidebarSlots.aiModel ?? {},
            savedSidebarSlots.browser,
            savedSidebarSlots.terminal,
            savedSidebarSlots.open !== false
          )
        }
      } else {
        const legacySlots: KbSidebarSlot[] = []
        const legacyAiModel: Partial<Record<KbSlotId, string>> = {}
        const primaryModel = typeof savedSidebarModel === 'string' && savedSidebarModel ? savedSidebarModel : null
        const secondaryModel = typeof savedSidebar2Model === 'string' && savedSidebar2Model ? savedSidebar2Model : null
        const primaryOpen =
          savedRightPane === 'ai' || savedRightPane === 'mindmap'
            ? true
            : savedRightPane === 'annotations'
              ? false
              : typeof savedRightCollapsed === 'boolean'
                ? !savedRightCollapsed
                : savedRightPane !== null
        if (savedRightPane === 'mindmap') {
          legacySlots.push({ id: 'slot1', type: 'mindmap' })
        } else {
          legacySlots.push({ id: 'slot1', type: legacyModelToType(primaryModel) })
        }
        if (primaryModel && legacySlots[0].type === 'ai') legacyAiModel.slot1 = primaryModel
        if (resolvedDualAi) {
          const secondaryType = legacyModelToType(secondaryModel)
          legacySlots.push({ id: 'slot2', type: secondaryType })
          if (secondaryModel && secondaryType === 'ai') legacyAiModel.slot2 = secondaryModel
        }
        if (legacySlots.length > 0) {
          console.log('[kb-panels] 从旧四键布局迁移到面板实例模型')
          migrateSlotsToPanels(legacySlots, legacyAiModel, undefined, undefined, primaryOpen || resolvedDualAi)
        }
      }
      if (typeof savedRightWidth === 'number' && savedRightWidth >= RIGHT_PANE_MIN) {
        // 保留用户偏好的右栏宽度（不按窄启动窗口裁剪写死），渲染收敛由 computeWorkbenchLayout 负责
        updates.rightPaneWidth = Math.min(1920, Math.round(savedRightWidth))
      }
      {
        const restoredSec = updates.kbSecondary ?? get().kbSecondary
        const restoredExpanded = restoredSec.open && restoredSec.order.length > 0
        // 恢复为副栏展开时，右栏容器持久化宽度可能仍是单栏值（如 420），抬到默认双栏宽度保证两栏可读。
        if (restoredExpanded && (updates.rightPaneWidth ?? 0) < KB_DUAL_PANE_MIN) {
          updates.rightPaneWidth = KB_DUAL_PANE_DEFAULT
        }
      }
      if (savedEditorMode === 'wysiwyg' || savedEditorMode === 'source') {
        updates.editorMode = savedEditorMode
      }
      if (
        savedContentWidth === 'narrow' ||
        savedContentWidth === 'medium' ||
        savedContentWidth === 'wide'
      ) {
        updates.contentWidth = savedContentWidth
      }
      if (Array.isArray(savedRecentWorkspaces)) {
        updates.recentWorkspaces = savedRecentWorkspaces.filter(
          (p): p is string => typeof p === 'string' && p.length > 0
        )
      }
      if (
        savedFileSort &&
        (savedFileSort.key === 'name' || savedFileSort.key === 'mtime' || savedFileSort.key === 'size') &&
        (savedFileSort.order === 'asc' || savedFileSort.order === 'desc')
      ) {
        updates.fileSort = savedFileSort
      }
      if (
        savedImageBackgroundTheme === 'checkerboard' ||
        savedImageBackgroundTheme === 'light' ||
        savedImageBackgroundTheme === 'dark'
      ) {
        updates.imageBackgroundTheme = savedImageBackgroundTheme
      }
      if (isReaderBackgroundTheme(savedMarkdownBgTheme)) {
        updates.markdownBackgroundTheme = savedMarkdownBgTheme
      }
      if (isReaderBackgroundTheme(savedPdfBgTheme)) {
        updates.pdfBackgroundTheme = savedPdfBgTheme
      }
      if (isReaderBackgroundTheme(savedDocxBgTheme)) {
        updates.docxBackgroundTheme = savedDocxBgTheme
      }
      // PPT 只开放浅色/暗色两档，历史异常值直接回落浅色
      if (savedPptxBgTheme === 'light' || savedPptxBgTheme === 'dark') {
        updates.pptxBackgroundTheme = savedPptxBgTheme
      }

      // 确保默认工作区存在（首次启动会创建），随后无论上次是否有保存的工作区，都先把默认路径放到 store
      let defaultWorkspacePath: string | null = null
      try {
        const defaultRes = await window.api.workbench.getDefaultWorkspace()
        if (defaultRes.success && defaultRes.data?.path) {
          defaultWorkspacePath = defaultRes.data.path
        }
      } catch (err) {
        console.error('[workbenchStore] 默认工作区初始化失败:', err)
      }
      updates.defaultWorkspacePath = defaultWorkspacePath
      if (defaultWorkspacePath) {
        const recents = (updates.recentWorkspaces ?? []).filter((p) => p !== defaultWorkspacePath)
        updates.recentWorkspaces = [defaultWorkspacePath, ...recents].slice(0, 10)
        void storeSetPref('workbench_recentWorkspaces', updates.recentWorkspaces)
      }

      set(updates)
      reconcileNarrow('init')

      let activated = false
      if (savedPath && typeof savedPath === 'string') {
        await get().setWorkspaceFolder(savedPath)
        activated = Boolean(get().workspacePath)
        if (activated && get().openTabs.length === 0 && !get().activeFilePath) {
          if (savedActiveFile && typeof savedActiveFile === 'string') {
            // 兼容老版本无 workbench_workspaceTabs 快照时的单文件恢复
            const restorePath = recentRelinks.get(relinkKey(savedPath, savedActiveFile)) ?? savedActiveFile
            const tree = get().fileTree
            if (tree.length === 0 && get().error) return
            if (collectTreePaths(tree, new Set<string>()).has(restorePath)) await get().openFile(restorePath)
            else void storeDeletePref('workbench_lastActiveFilePath')
          }
        }
      }
      if (!activated && defaultWorkspacePath) {
        await get().setWorkspaceFolder(defaultWorkspacePath)
      }
    } catch (err) {
      console.error('[workbenchStore] 初始化偏好配置失败:', err)
      set({ isInitialized: true })
    }
  },

  /**
   * 自由工作台文件面板初始化：装载全局编辑器偏好与最近工作区列表，
   * 不做 workspaceTabs/lastActiveFile 恢复、不写任何 legacy 恢复键。
   * 传入 workspacePath 时立即激活该 vault。
   */
  initPaneWorkbench: async (options) => {
    if (get().isInitialized) return
    bindWorkbenchHubListeners()
    try {
      const [
        savedWorkspaceTabs,
        savedShowHiddenFiles,
        savedEditorMode,
        savedFileSort,
        savedContentWidth,
        savedImageBackgroundTheme,
        savedMarkdownBgTheme,
        savedPdfBgTheme,
        savedDocxBgTheme,
        savedPptxBgTheme,
        savedRecentWorkspaces
      ] = await Promise.all([
        window.api.storeGet(WORKSPACE_TABS_STORE_KEY) as Promise<unknown>,
        window.api.storeGet(SHOW_HIDDEN_FILES_STORE_KEY) as Promise<unknown>,
        window.api.storeGet('workbench_editorMode') as Promise<EditorMode | null>,
        window.api.storeGet('workbench_fileSort') as Promise<WorkbenchSortPreference | null>,
        window.api.storeGet('workbench_contentWidth') as Promise<WorkbenchContentWidth | null>,
        window.api.storeGet('workbench_imageBackgroundTheme') as Promise<ImageBackgroundTheme | null>,
        window.api.storeGet('workbench_markdownBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_pdfBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_docxBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_pptxBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_recentWorkspaces') as Promise<string[] | null>
      ])
      if (Object.keys(workspaceTabsCache).length === 0) {
        workspaceTabsCache = sanitizePersistedTabs(savedWorkspaceTabs)
      }
      showHiddenFilesCache = sanitizeShowHiddenFilesMap(savedShowHiddenFiles)
      const updates: Partial<WorkbenchStoreState> = { isInitialized: true }
      if (savedEditorMode === 'wysiwyg' || savedEditorMode === 'source') {
        updates.editorMode = savedEditorMode
      }
      if (
        savedFileSort &&
        (savedFileSort.key === 'name' || savedFileSort.key === 'mtime' || savedFileSort.key === 'size') &&
        (savedFileSort.order === 'asc' || savedFileSort.order === 'desc')
      ) {
        updates.fileSort = savedFileSort
      }
      if (
        savedContentWidth === 'narrow' ||
        savedContentWidth === 'medium' ||
        savedContentWidth === 'wide'
      ) {
        updates.contentWidth = savedContentWidth
      }
      if (
        savedImageBackgroundTheme === 'checkerboard' ||
        savedImageBackgroundTheme === 'light' ||
        savedImageBackgroundTheme === 'dark'
      ) {
        updates.imageBackgroundTheme = savedImageBackgroundTheme
      }
      if (isReaderBackgroundTheme(savedMarkdownBgTheme)) {
        updates.markdownBackgroundTheme = savedMarkdownBgTheme
      }
      if (isReaderBackgroundTheme(savedPdfBgTheme)) {
        updates.pdfBackgroundTheme = savedPdfBgTheme
      }
      if (isReaderBackgroundTheme(savedDocxBgTheme)) {
        updates.docxBackgroundTheme = savedDocxBgTheme
      }
      if (savedPptxBgTheme === 'light' || savedPptxBgTheme === 'dark') {
        updates.pptxBackgroundTheme = savedPptxBgTheme
      }
      // 默认工作区路径只读用于「选择工作区」列表补全，不自动激活
      try {
        const defaultRes = await window.api.workbench.getDefaultWorkspace()
        if (defaultRes.success && defaultRes.data?.path) {
          updates.defaultWorkspacePath = defaultRes.data.path
        }
      } catch {
        // 默认工作区缺失不阻断面板初始化
      }
      if (Array.isArray(savedRecentWorkspaces)) {
        const recents = savedRecentWorkspaces.filter(
          (p): p is string => typeof p === 'string' && p.length > 0
        )
        updates.recentWorkspaces =
          updates.defaultWorkspacePath && !recents.includes(updates.defaultWorkspacePath)
            ? [updates.defaultWorkspacePath, ...recents].slice(0, 10)
            : recents
      }
      set(updates)
      reconcileNarrow('init')
      if (typeof options?.workspacePath === 'string' && options.workspacePath) {
        await get().setWorkspaceFolder(options.workspacePath)
      }
    } catch (err) {
      console.error('[workbenchStore] 文件面板初始化失败:', err)
      set({ isInitialized: true })
    }
  },

  closePaneWorkspace: async () => {
    if (isLegacy) return false
    if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
      const leaveGuard = get().htmlEditLeaveGuard
      if (!leaveGuard) {
        set({ error: '可视化编辑尚未就绪，无法关闭工作区' })
        return false
      }
      const decision = await leaveGuard()
      if (decision === 'cancelled') return false
    }
    get().flushActiveEditorSync()
    const annotationFlush = await get().flushDocumentAnnotations()
    if (!annotationFlush.saved) {
      set({ error: annotationFlush.error || '标注同步未完成，无法关闭工作区' })
      return false
    }
    if (get().isDirty) {
      const saved = await get().saveActiveFile()
      if (!saved.saved) return false
    }
    const closingPath = get().workspacePath
    if (!closingPath) return true
    for (const tab of get().openTabs) {
      if (!isVirtualTabPath(tab.path)) clearDocSnapshot(normalizeDocKey(closingPath, tab.path))
    }
    unbindWorkspaceRepo(closingPath)
    void releaseWorkspaceOwnerAdapter(closingPath, paneId)
    if (gitNoticeTimer) {
      clearTimeout(gitNoticeTimer)
      gitNoticeTimer = null
    }
    gitBaselinePending = false
    externalFsPendingWorkspace = null
    set({
      workspacePath: null,
      workspaceGeneration: 0,
      workspaceName: '',
      fileTree: [],
      expandedFolderIds: new Set<string>(),
      showHiddenFiles: false,
      loadingDirectoryPaths: new Set<string>(),
      activeFilePath: null,
      activeTabPath: null,
      isQuickOpenOpen: false,
      openTabs: [],
      mruTabOrder: [],
      closedTabHistory: [],
      closedWebTabSnapshots: {},
      editorWebTabs: {},
      editorWebActiveId: null,
      activeFileContent: '',
      activeFileCategory: null,
      activeFileDataUrl: null,
      activeFileUrl: null,
      activeFileMime: null,
      activeFileSize: null,
      activeFileOversized: false,
      activeFileReadOnly: false,
      activeFileLeaseOwner: null,
      isDirty: false,
      saveStatus: 'saved',
      lastSavedAt: null,
      conflictDiskContent: null,
      searchQuery: '',
      searchResults: [],
      workspaceTags: [],
      workspaceLinks: [],
      gitStatus: null,
      gitNotice: null,
      gitBaselinePath: null,
      gitBaselineStatus: 'idle',
      gitBaselineSha: null,
      gitBaselineContent: null
    })
    return true
  },

  takeoverActiveFileLease: async () => {
    const state = get()
    if (!state.activeFilePath || !state.workspacePath) return 'idle'
    if (!state.activeFileReadOnly || !state.activeFileLeaseOwner) return 'idle'
    const ownerPaneId = state.activeFileLeaseOwner
    const docKey = normalizeDocKey(state.workspacePath, state.activeFilePath)
    // 先让持有方冲刷防抖缓冲并落盘未保存内容；失败则中止接管，避免覆盖其编辑成果
    const ownerApi = getWorkbenchPaneStore(ownerPaneId)
    if (ownerApi) {
      const ownerState = ownerApi.getState()
      if (ownerState.activeFilePath === state.activeFilePath) {
        try {
          ownerState.flushActiveEditorSync()
        } catch {
          return 'failed'
        }
        if (ownerState.isDirty) {
          const saved = await ownerState.saveActiveFile()
          if (!saved.saved) {
            return saved.reason === 'conflict' ? 'conflict' : 'failed'
          }
        }
      }
    }
    if (!transferDocLease(docKey, ownerPaneId, paneId)) return 'failed'
    return 'taken'
  },

  selectWorkspaceFolder: async () => {
    try {
      const res = await window.api.workbench.selectFolder()
      if (res.success && res.data) {
        await get().setWorkspaceFolder(res.data.path, res.data.name)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `选择工作区文件夹失败: ${msg}` })
    }
  },

  setWorkspaceFolder: async (dirPath: string, dirName?: string) => {
    if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
      const leaveGuard = get().htmlEditLeaveGuard
      if (!leaveGuard) {
        set({ error: '可视化编辑尚未就绪，无法切换工作区' })
        return 'failed'
      }
      const decision = await leaveGuard()
      if (decision === 'cancelled') return 'cancelled'
    }

    const prevWorkspace = get().workspacePath
    if (prevWorkspace) {
      get().flushActiveEditorSync()
      if (get().isDirty && get().activeFilePath) {
        if (autoSaveTimer) {
          clearTimeout(autoSaveTimer)
          autoSaveTimer = null
        }
        await get().saveActiveFile()
      }
      persistWorkspaceTabs(prevWorkspace, get().openTabs, get().activeTabPath)
    }

    let activePath = dirPath
    let generation = get().workspaceGeneration
    if (isLegacy) {
      try {
        const res = await window.api.workbench.activateWorkspace(dirPath)
        if (!res.success || !res.data) {
          set({ error: res.error || '打开工作区失败' })
          return 'failed'
        }
        activePath = res.data.activeWorkspaceRoot
        generation = res.data.generation
      } catch (err) {
        set({ error: `打开工作区失败: ${err instanceof Error ? err.message : String(err)}` })
        return 'failed'
      }
    } else {
      // 自由工作台文件面板：经 ownerId 模型登记（workspace-activate/release）。
      // Phase 2a preload 未就绪时 adapter 降级为 no-op，面板仍可进行只读浏览类操作；
      // 主进程未授权根会在首个读写 IPC 上明确报错，错误原样透出。
      const activated = await activateWorkspaceOwnerAdapter(dirPath, paneId)
      activePath = activated ?? dirPath
    }
    const name = dirName || activePath.split(/[/\\]/).filter(Boolean).pop() || 'Workspace'
    // 换根会丢弃旧标签页，对应快照随之释放；重选同一根时保留（标签页仍从缓存恢复）
    if (prevWorkspace && normalizeWorkspaceRootKey(prevWorkspace) !== normalizeWorkspaceRootKey(activePath)) {
      for (const tab of get().openTabs) {
        if (!isVirtualTabPath(tab.path)) clearDocSnapshot(normalizeDocKey(prevWorkspace, tab.path))
      }
    }
    const defaultPath = get().defaultWorkspacePath
    const recents = [activePath, ...get().recentWorkspaces.filter((p) => p !== activePath)]
    // 默认工作区必须始终保留在最近列表中（若已初始化），用于「管理仓库」展示与回落
    const nextRecent = (defaultPath && !recents.includes(defaultPath)
      ? [...recents, defaultPath]
      : recents
    ).slice(0, 10)
    set({
      workspacePath: activePath,
      workspaceGeneration: generation,
      workspaceName: name,
      recentWorkspaces: nextRecent,
      showHiddenFiles: getSavedShowHiddenFiles(activePath),
      loadingDirectoryPaths: new Set<string>(),
      activeFilePath: null,
      openingFilePath: null,
      activeTabPath: null,
      isQuickOpenOpen: false,
      openTabs: [],
      mruTabOrder: [],
      closedTabHistory: [],
      closedWebTabSnapshots: {},
      // 切换前清空编辑区网页标签状态：旧工作区的网页随标签快照落盘休眠，新工作区从零重建
      editorWebTabs: {},
      editorWebActiveId: null,
      activeFileContent: '',
      activeFileCategory: null,
      activeFileDataUrl: null,
      activeFileUrl: null,
      activeFileMime: null,
      activeFileSize: null,
      activeFileOversized: false,
      isDirty: false,
      saveStatus: 'saved',
        conflictDiskContent: null,
      searchQuery: '',
      searchResults: []
    })
    void storeSetPref('workbench_recentWorkspaces', nextRecent)
    if (gitNoticeTimer) {
      clearTimeout(gitNoticeTimer)
      gitNoticeTimer = null
    }
    // vault 换绑：释放旧仓库引用计数并接入新仓库（共享数据镜像播种）
    if (prevWorkspace) {
      unbindWorkspaceRepo(prevWorkspace)
    }
    bindWorkspaceRepo(activePath)
    if (boundRepo) {
      boundRepo.locks.lastGitRefreshAt = 0
      boundRepo.locks.lastGitRepoStamp = null
    }
    gitBaselinePending = false
    externalFsPendingWorkspace = null
    set({
      gitStatus: null,
      gitNotice: null,
      gitBaselinePath: null,
      gitBaselineStatus: 'idle',
      gitBaselineSha: null,
      gitBaselineContent: null
    })
    await get().loadFileTree()

    // 恢复该工作区上次打开的标签页与激活文档（自由工作台走布局预设，仅 legacy 参与）
    if (!isLegacy) {
      return 'switched'
    }
    const savedSnapshot = workspaceTabsCache[normalizeWorkspaceTabKey(activePath)]
    if (savedSnapshot && savedSnapshot.tabs.length > 0) {
      const validPaths = collectTreePaths(get().fileTree, new Set<string>())
      const restoredTabs: WorkbenchTabItem[] = []
      const seen = new Set<string>()
      // 网页标签不经文件树校验：按持久化 webTabs 记录直接恢复并重建运行快照；
      // 恢复出的网页标签按网址重新加载，未激活前不创建实体 webview（宿主按可见性挂载）
      const restoredWebTabs: Record<string, KbBrowserTabSnapshot> = {}
      const savedWebTabs = savedSnapshot.webTabs ?? {}
      for (const tab of savedSnapshot.tabs) {
        if (isWebTabPath(tab.path)) {
          const webRecord = savedWebTabs[webTabIdOf(tab.path)]
          if (!webRecord || seen.has(tab.path)) continue
          seen.add(tab.path)
          restoredTabs.push({ ...tab, isPreview: false })
          restoredWebTabs[webTabIdOf(tab.path)] = {
            id: webTabIdOf(tab.path),
            url: webRecord.url,
            title: webRecord.title,
            ...(webRecord.favicon ? { favicon: webRecord.favicon } : {}),
            ...(typeof webRecord.zoomFactor === 'number' ? { zoomFactor: webRecord.zoomFactor } : {}),
            ...(webRecord.audioMuted === true ? { audioMuted: true } : {}),
            isHibernated: false,
            hibernatedSnapshot: null
          }
          continue
        }
        const relinked = recentRelinks.get(relinkKey(activePath, tab.path)) ?? tab.path
        if (!validPaths.has(relinked) || seen.has(relinked)) continue
        seen.add(relinked)
        restoredTabs.push({ ...tab, path: relinked })
      }
      if (restoredTabs.length > 0) {
        const ordered = orderPinnedTabs(restoredTabs)
        const desiredActive = savedSnapshot.activePath
          ? recentRelinks.get(relinkKey(activePath, savedSnapshot.activePath)) ?? savedSnapshot.activePath
          : null
        const targetActive =
          desiredActive && seen.has(desiredActive) ? desiredActive : ordered[0].path
        if (Object.keys(restoredWebTabs).length > 0) {
          set({ editorWebTabs: restoredWebTabs })
        }
        set({
          openTabs: ordered,
          mruTabOrder: [targetActive, ...ordered.map((t) => t.path).filter((p) => p !== targetActive)]
        })
        // 恢复出的活动路径是网页标签时走 activateTab（虚拟标签分支），不经过 openFile；
        // 该网页是用户当前停留的标签，激活即成为唯一立即加载的实例（其余点击时才加载）
        if (isVirtualTabPath(targetActive)) {
          await get().activateTab(targetActive)
        } else {
          await get().openFile(targetActive)
        }
      }
    }
    return 'switched'
  },

  closeWorkspace: async () => {
    // 旧三栏语义（legacy owner + 回落默认工作区）只对 legacy pane 生效；
    // 自由工作台文件面板「关闭 vault」走 closePaneWorkspace。
    if (!isLegacy) return
    if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
      const leaveGuard = get().htmlEditLeaveGuard
      if (!leaveGuard) {
        set({ error: '可视化编辑尚未就绪，无法关闭工作区' })
        return
      }
      const decision = await leaveGuard()
      if (decision === 'cancelled') return
    }
    get().flushActiveEditorSync()
    const annotationFlush = await get().flushDocumentAnnotations()
    if (!annotationFlush.saved) {
      set({ error: annotationFlush.error || '标注同步未完成，无法关闭工作区' })
      return
    }
    if (get().isDirty) {
      const saved = await get().saveActiveFile()
      if (!saved.saved) return
    }
    const closingPath = get().workspacePath
    if (closingPath) {
      persistWorkspaceTabs(closingPath, get().openTabs, get().activeTabPath)
    }
    const defaultPath = get().defaultWorkspacePath
    // 默认工作区不可关闭：若当前就在默认工作区，直接返回
    if (closingPath && defaultPath && closingPath === defaultPath) {
      return
    }
    if (!closingPath) return
    for (const tab of get().openTabs) {
      if (!isVirtualTabPath(tab.path)) clearDocSnapshot(normalizeDocKey(closingPath, tab.path))
    }
    let session: Awaited<ReturnType<typeof window.api.workbench.closeWorkspace>>
    try {
      session = await window.api.workbench.closeWorkspace(closingPath, get().workspaceGeneration)
    } catch (err) {
      set({ error: `关闭工作区失败: ${err instanceof Error ? err.message : String(err)}` })
      return
    }
    if (!session.success || !session.data) {
      set({ error: session.error || '关闭工作区失败' })
      return
    }
    const activePath = session.data.activeWorkspaceRoot
    const activeName = activePath.split(/[/\\]/).filter(Boolean).pop() || 'Workspace'
    if (gitNoticeTimer) {
      clearTimeout(gitNoticeTimer)
      gitNoticeTimer = null
    }
    set({
      workspacePath: activePath,
      workspaceGeneration: session.data.generation,
      workspaceName: activeName,
      fileTree: [],
      expandedFolderIds: new Set<string>(),
      showHiddenFiles: getSavedShowHiddenFiles(activePath),
      loadingDirectoryPaths: new Set<string>(),
      activeFilePath: null,
      activeTabPath: null,
      isQuickOpenOpen: false,
      openTabs: [],
      mruTabOrder: [],
      closedTabHistory: [],
      closedWebTabSnapshots: {},
      editorWebTabs: {},
      editorWebActiveId: null,
      activeFileContent: '',
      activeFileCategory: null,
      activeFileDataUrl: null,
      activeFileUrl: null,
      activeFileMime: null,
      activeFileSize: null,
      activeFileOversized: false,
      isDirty: false,
      saveStatus: 'saved',
      searchQuery: '',
      searchResults: [],
      gitStatus: null,
      gitNotice: null,
      gitBaselinePath: null,
      gitBaselineStatus: 'idle',
      gitBaselineSha: null,
      gitBaselineContent: null
    })
    // legacy 关闭后回落默认工作区：换绑仓库引用（关闭的 vault 可能仍被自由工作台面板持有）
    if (closingPath) {
      unbindWorkspaceRepo(closingPath)
    }
    bindWorkspaceRepo(activePath)
    if (boundRepo) {
      boundRepo.locks.lastGitRefreshAt = 0
      boundRepo.locks.lastGitRepoStamp = null
    }
    gitBaselinePending = false
    externalFsPendingWorkspace = null
    void storeDeletePref('workbench_lastActiveFilePath')
    await get().loadFileTree()
  },

  removeRecentWorkspace: (dirPath: string) => {
    // 默认工作区始终保留在最近列表中，不可移除
    if (dirPath === get().defaultWorkspacePath) return
    const nextRecent = get().recentWorkspaces.filter((p) => p !== dirPath)
    set({ recentWorkspaces: nextRecent })
    void storeSetPref('workbench_recentWorkspaces', nextRecent)
  },

  loadFileTree: async (options) => {
    const { workspacePath } = get()
    if (!workspacePath) return
    const includeHidden = get().showHiddenFiles
    set({ isLoadingTree: true, error: null })
    try {
      const res = await window.api.workbench.readTree(workspacePath, { includeHidden })
      if (get().workspacePath !== workspacePath) return
      if (res.success && res.data) {
        const { tree: mergedTree, refreshPaths } = mergeExpandedLazyNodes(
          get().fileTree,
          res.data,
          get().expandedFolderIds
        )
        propagateRepoPatch({ fileTree: mergedTree })
        set({ isLoadingTree: false })
        for (const dirPath of refreshPaths) {
          void get().loadDirectoryChildren(dirPath)
        }
        void get().loadWorkspaceTags()
        void get().loadWorkspaceLinks()
        // 应用关闭期间的外部删除/改名，在重新载入工作区时补齐。
        // 等对账返回再结束载入，恢复上次打开的文档才能拿到改名映射。
        const reconciled = await reconcileMindmaps(workspacePath, mergedTree)
        lastLoadTreeRelinks = reconciled?.relinks ?? []
        // 文件树变化后同步版本管理状态：外部改动、拉取、移动都会反映到这里
        if (!options?.skipGitStatus) {
          void get().refreshGitStatus()
        }
      } else {
        lastLoadTreeRelinks = []
        set({
          isLoadingTree: false,
          error: res.error || '读取文件目录失败'
        })
      }
    } catch (err) {
      lastLoadTreeRelinks = []
      const msg = err instanceof Error ? err.message : String(err)
      set({ isLoadingTree: false, error: msg })
    }
  },

  toggleShowHiddenFiles: async () => {
    const { workspacePath, showHiddenFiles } = get()
    if (!workspacePath) return
    const next = !showHiddenFiles
    const key = normalizeWorkspaceTabKey(workspacePath)
    if (next) showHiddenFilesCache[key] = true
    else delete showHiddenFilesCache[key]
    void window.api.storeSet(SHOW_HIDDEN_FILES_STORE_KEY, { ...showHiddenFilesCache })
    propagateRepoPatch({ showHiddenFiles: next })
    await get().loadFileTree({ skipGitStatus: true })
  },

  loadDirectoryChildren: async (relativePath: string) => {
    const { workspacePath, loadingDirectoryPaths, showHiddenFiles } = get()
    if (!workspacePath || !relativePath) return
    if (loadingDirectoryPaths.has(relativePath)) return
    const nextLoading = new Set(loadingDirectoryPaths)
    nextLoading.add(relativePath)
    set({ loadingDirectoryPaths: nextLoading })
    try {
      const res = await window.api.workbench.readDirectory(workspacePath, relativePath, {
        includeHidden: showHiddenFiles
      })
      if (get().workspacePath !== workspacePath) return
      if (res.success && res.data) {
        const patched = patchDirectoryChildren(
          get().fileTree,
          relativePath,
          res.data.children,
          res.data.truncatedCount
        )
        propagateRepoPatch({ fileTree: patched })
      }
    } finally {
      const latest = new Set(get().loadingDirectoryPaths)
      if (latest.delete(relativePath)) {
        set({ loadingDirectoryPaths: latest })
      }
    }
  },

  toggleFolder: (folderId: string) => {
    const next = new Set(get().expandedFolderIds)
    const wasExpanded = next.has(folderId)
    if (wasExpanded) {
      next.delete(folderId)
    } else {
      next.add(folderId)
    }
    set({ expandedFolderIds: next })
    if (!wasExpanded) {
      const target = findNode(get().fileTree, folderId)
      if (target?.isDirectory && target.lazyChildren) {
        void get().loadDirectoryChildren(target.path)
      }
    }
  },

  expandAllFolders: () => {
    const all = new Set<string>()
    const collect = (nodes: WorkbenchFileNode[]) => {
      for (const node of nodes) {
        if (node.isDirectory && !node.isHiddenItem && !node.lazyChildren) {
          all.add(node.id)
          if (node.children) collect(node.children)
        }
      }
    }
    collect(get().fileTree)
    set({ expandedFolderIds: all })
  },

  collapseAllFolders: () => {
    set({ expandedFolderIds: new Set<string>() })
  },

  expandAncestorsOf: (relativePath: string) => {
    const next = new Set(get().expandedFolderIds)
    const tree = get().fileTree
    const lazyToLoad: string[] = []
    let p: string | null = relativePath
    while (p) {
      const idx = p.lastIndexOf('/')
      p = idx === -1 ? null : p.slice(0, idx)
      if (p) {
        next.add(p)
        const node = findNode(tree, p)
        if (node?.isDirectory && node.lazyChildren) {
          lazyToLoad.push(node.path)
        }
      }
    }
    set({ expandedFolderIds: next })
    for (const dirPath of lazyToLoad) {
      void get().loadDirectoryChildren(dirPath)
    }
  },

  openFile: async (
    relativePath: string,
    options?: {
      keepActiveOnMissing?: boolean
      preview?: boolean
      forcePermanent?: boolean
      insertTarget?: WorkbenchTabInsertTarget
    }
  ) => {
    const { workspacePath, activeFilePath, activeTabPath } = get()
    if (!workspacePath) return false
    // 切回性能分段计时（保活优化阶段二）：事件全部进 performance timeline，
    // 另挂 window.__perfMarks 便于 CDP 探针读取；规模极小、无行为影响。
    const perfMark = (name: string): void => {
      performance.mark(name)
      const bag = (window as unknown as { __perfMarks?: Array<{ name: string; t: number }> }).__perfMarks
        ?? ((window as unknown as { __perfMarks: Array<{ name: string; t: number }> }).__perfMarks = [])
      bag.push({ name, t: Math.round(performance.now() * 10) / 10 })
      if (bag.length > 400) bag.splice(0, bag.length - 400)
    }
    perfMark(`wb:openFile:enter:${relativePath}`)
    if (activeFilePath === relativePath) {
      // 已是激活文件时：若本次要求常驻、转正或调整标签落位，确保标签同步并展开祖先目录
      const existing = get().openTabs.find((t) => t.path === relativePath)
      if (!existing || options?.insertTarget || (options?.forcePermanent && existing.isPreview)) {
        const synced = syncTabsOnOpen(
          get().openTabs,
          get().mruTabOrder,
          activeFilePath,
          activeTabPath,
          get().editorMode,
          relativePath,
          options
        )
        set({ openTabs: synced.openTabs, mruTabOrder: synced.mruTabOrder, activeTabPath: relativePath })
        persistWorkspaceTabs(workspacePath, synced.openTabs, relativePath)
      } else if (activeTabPath !== relativePath) {
        set({ activeTabPath: relativePath })
      }
      get().expandAncestorsOf(relativePath)
      return true
    }

    // 离开当前文件前确保可视化编辑确认、防抖同步、标注落盘与自动保存完成
    if (activeFilePath) {
      // 可视化编辑的未保存内容必须先由用户决定保存或放弃，不能静默刷盘。
      if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
        const leaveGuard = get().htmlEditLeaveGuard
        if (!leaveGuard) {
          set({ error: '可视化编辑尚未就绪，无法切换文件' })
          return false
        }
        const decision = await leaveGuard()
        if (decision === 'cancelled') return false
      }

      get().flushActiveEditorSync()
      const annotationFlush = await get().flushDocumentAnnotations()
      perfMark('wb:openFile:leave-cleaned')
      if (!annotationFlush.saved) {
        set({ error: annotationFlush.error || '标注同步未完成，无法安全切换文件' })
        return false
      }

      // 源码模式的既有行为：前一个文件有未保存改动时先落盘，再切换。
      if (get().isDirty) {
        if (autoSaveTimer) {
          clearTimeout(autoSaveTimer)
          autoSaveTimer = null
        }
        const saved = await get().saveActiveFile()
        if (!saved.saved) {
          set({ error: '当前文件保存未完成，无法安全切换文件' })
          return false
        }
      }
    }

    // 读盘在途标记：编辑器在「无激活文档」期间据此渲染骨架屏（感知延迟）。
    // finally 守卫仅清自己那一份：openFile 可重入（快速连点两个文件），
    // 较早的读不得清掉较新读的标记。
    set({ openingFilePath: relativePath })
    try {
      const res = await window.api.workbench.readFile(workspacePath, relativePath)
      perfMark('wb:openFile:read-done')
      // 在途竞态守卫：readFile 期间工作区已被切换（setWorkspaceFolder 全程多个 await），
      // 旧工作区的读结果不得写入新工作区状态（对齐 reconcileActiveFileWithTree 的同款守卫）。
      if (get().workspacePath !== workspacePath) return false
      if (res.success && res.data) {
        // 两条线（largeDocument.ts）：硬上限固定源码；自动降级线默认源码，
        // 但用户在该标签上的手动模式选择（restoredEditorMode）优先于自动降级。
        const oversizedForWysiwyg = res.data.size > WYSIWYG_HARD_LIMIT_BYTES
        const synced = syncTabsOnOpen(
          get().openTabs,
          get().mruTabOrder,
          activeFilePath,
          get().activeTabPath,
          get().editorMode,
          relativePath,
          options
        )
        const nextMode = oversizedForWysiwyg
          ? 'source'
          : (synced.restoredEditorMode ??
            (res.data.size > WYSIWYG_AUTO_SOURCE_BYTES ? 'source' : get().editorMode))
        set({
          ...buildActiveFilePayload(relativePath, res.data),
          activeTabPath: relativePath,
          openTabs: synced.openTabs,
          mruTabOrder: synced.mruTabOrder,
          error: null,
          // 硬上限固定源码模式；否则优先恢复该标签记忆的视图模式，自动降级线默认源码
          editorMode: nextMode
        })
        perfMark('wb:openFile:state-set')
        persistWorkspaceTabs(workspacePath, synced.openTabs, relativePath)
        void storeSetPref('workbench_lastActiveFilePath', relativePath)
        // 让侧边栏文件树能定位到该文件：展开所有祖先目录（id===path）。
        get().expandAncestorsOf(relativePath)
        void get().refreshGitBaseline()
        return true
      } else {
        // 恢复上次打开的文件时，文件可能已在应用外被删除：清掉失效的恢复点，
        // 回到“未打开文档”即可，不把 ENOENT 当成需要用户处理的错误弹出来。
        if (/\bENOENT\b/.test(res.error || '')) {
          if (options?.keepActiveOnMissing) {
            set({ error: `文件不存在: ${relativePath}` })
            return false
          }
          const remaining = get().openTabs.filter((t) => t.path !== relativePath)
          set({
            activeFilePath: null,
            activeTabPath: null,
            activeFileContent: '',
            activeFileCategory: null,
            activeFileDataUrl: null,
            activeFileUrl: null,
            activeFileMime: null,
            activeFileSize: null,
            activeFileOversized: false,
            isDirty: false,
            saveStatus: 'saved',
            lastSavedAt: null,
            conflictDiskContent: null,
            openTabs: remaining,
            mruTabOrder: get().mruTabOrder.filter((p) => p !== relativePath),
            error: null
          })
          set({
            gitBaselinePath: null,
            gitBaselineStatus: 'idle',
            gitBaselineSha: null,
            gitBaselineContent: null
          })
          persistWorkspaceTabs(workspacePath, remaining, null)
          void storeDeletePref('workbench_lastActiveFilePath')
          return false
        }
        set({ error: res.error || '无法读取文件内容' })
        return false
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (get().workspacePath !== workspacePath) return false
      if (/\bENOENT\b/.test(msg)) {
        if (options?.keepActiveOnMissing) {
          set({ error: `文件不存在: ${relativePath}` })
          return false
        }
        const remaining = get().openTabs.filter((t) => t.path !== relativePath)
        set({
          activeFilePath: null,
          activeTabPath: null,
          activeFileContent: '',
          activeFileCategory: null,
          activeFileDataUrl: null,
          activeFileUrl: null,
          activeFileMime: null,
          activeFileSize: null,
          activeFileOversized: false,
          isDirty: false,
          saveStatus: 'saved',
          lastSavedAt: null,
          conflictDiskContent: null,
          openTabs: remaining,
          mruTabOrder: get().mruTabOrder.filter((p) => p !== relativePath),
          error: null
        })
        set({
          gitBaselinePath: null,
          gitBaselineStatus: 'idle',
          gitBaselineSha: null,
          gitBaselineContent: null
        })
        persistWorkspaceTabs(workspacePath, remaining, null)
        void storeDeletePref('workbench_lastActiveFilePath')
        return false
      }
      set({ error: `打开文件失败: ${msg}` })
      return false
    } finally {
      if (get().openingFilePath === relativePath) {
        set({ openingFilePath: null })
      }
    }
  },

  createNewTab: async () => {
    const { workspacePath, activeFilePath } = get()
    if (!workspacePath) return
    if (activeFilePath) {
      if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
        const leaveGuard = get().htmlEditLeaveGuard
        if (!leaveGuard) {
          set({ error: '可视化编辑尚未就绪，无法新建标签页' })
          return
        }
        const decision = await leaveGuard()
        if (decision === 'cancelled') return
      }
      get().flushActiveEditorSync()
      const annotationFlush = await get().flushDocumentAnnotations()
      if (!annotationFlush.saved) {
        set({ error: annotationFlush.error || '标注同步未完成，无法安全新建标签页' })
        return
      }
      if (get().isDirty) {
        if (autoSaveTimer) {
          clearTimeout(autoSaveTimer)
          autoSaveTimer = null
        }
        const saved = await get().saveActiveFile()
        if (!saved.saved) {
          set({ error: '当前文件保存未完成，无法安全新建标签页' })
          return
        }
      }
    }

    const tabPath = `${WORKBENCH_NEW_TAB_PREFIX}${++newTabSeq}`
    const prevEditorMode = get().editorMode
    const baseTabs = get().openTabs.map((t) =>
      activeFilePath && t.path === activeFilePath ? { ...t, editorMode: prevEditorMode } : t
    )
    const nextTabs = orderPinnedTabs([
      ...baseTabs,
      { path: tabPath, isPinned: false, isPreview: false }
    ])
    const nextMru = [tabPath, ...get().mruTabOrder.filter((p) => p !== tabPath)]
    set({
      openTabs: nextTabs,
      mruTabOrder: nextMru,
      activeTabPath: tabPath,
      activeFilePath: null,
      activeFileContent: '',
      activeFileCategory: null,
      activeFileDataUrl: null,
      activeFileUrl: null,
      activeFileMime: null,
      activeFileSize: null,
      activeFileOversized: false,
      activeAnnotationCount: 0,
      isDirty: false,
      saveStatus: 'saved',
      lastSavedAt: null,
      conflictDiskContent: null,
      gitBaselinePath: null,
      gitBaselineStatus: 'idle',
      gitBaselineSha: null,
      gitBaselineContent: null,
      error: null
    })
  },

  activateTab: async (tabPath: string) => {
    if (!isVirtualTabPath(tabPath)) {
      return get().openFile(tabPath)
    }
    const { workspacePath, activeTabPath, activeFilePath, openTabs } = get()
    if (!workspacePath || !openTabs.some((t) => t.path === tabPath)) return false
    if (activeTabPath === tabPath) return true

    if (activeFilePath) {
      if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
        const leaveGuard = get().htmlEditLeaveGuard
        if (!leaveGuard) {
          set({ error: '可视化编辑尚未就绪，无法切换标签页' })
          return false
        }
        const decision = await leaveGuard()
        if (decision === 'cancelled') return false
      }
      get().flushActiveEditorSync()
      const annotationFlush = await get().flushDocumentAnnotations()
      if (!annotationFlush.saved) {
        set({ error: annotationFlush.error || '标注同步未完成，无法安全切换标签页' })
        return false
      }
      if (get().isDirty) {
        if (autoSaveTimer) {
          clearTimeout(autoSaveTimer)
          autoSaveTimer = null
        }
        const saved = await get().saveActiveFile()
        if (!saved.saved) {
          set({ error: '当前文件保存未完成，无法安全切换标签页' })
          return false
        }
      }
    }

    const prevEditorMode = get().editorMode
    const syncedTabs = get().openTabs.map((t) =>
      activeFilePath && t.path === activeFilePath ? { ...t, editorMode: prevEditorMode } : t
    )
    const nextMru = [tabPath, ...get().mruTabOrder.filter((p) => p !== tabPath)]
    set({
      openTabs: syncedTabs,
      mruTabOrder: nextMru,
      activeTabPath: tabPath,
      // 激活目标是网页标签时同步最近激活 id；新标签页不动它，
      // 这样文件/新标签页显示期间 editorWebActiveId 仍指向最近的网页（保活挂载依据）
      ...(isWebTabPath(tabPath) ? { editorWebActiveId: webTabIdOf(tabPath) } : {}),
      activeFilePath: null,
      activeFileContent: '',
      activeFileCategory: null,
      activeFileDataUrl: null,
      activeFileUrl: null,
      activeFileMime: null,
      activeFileSize: null,
      activeFileOversized: false,
      activeAnnotationCount: 0,
      isDirty: false,
      saveStatus: 'saved',
      lastSavedAt: null,
      conflictDiskContent: null,
      gitBaselinePath: null,
      gitBaselineStatus: 'idle',
      gitBaselineSha: null,
      gitBaselineContent: null,
      error: null
    })
    // 激活目标是网页标签时立即写持久化：网页已加载完成后纯切换无任何元数据回流，
    // 防抖持久化不会触发，activePath 会一直停留在上一份文件——重启/切工作区
    // 恢复出的激活标签就错了。新标签页不落盘（不可恢复），沿用旧语义。
    if (isWebTabPath(tabPath)) {
      persistWorkspaceTabs(workspacePath, syncedTabs, tabPath)
    }
    return true
  },

  createUntitledNote: async () => {
    const { openTabs, fileTree } = get()
    const taken = new Set<string>(openTabs.map((t) => t.path))
    for (const node of fileTree) {
      if (!node.isDirectory) taken.add(node.path)
    }
    let name = '未命名笔记.md'
    if (taken.has(name)) {
      let index = 2
      while (taken.has(`未命名笔记-${index}.md`)) {
        index += 1
      }
      name = `未命名笔记-${index}.md`
    }
    return get().createFile('', name)
  },

  setQuickOpenOpen: (open, anchorRect = null) =>
    set({ isQuickOpenOpen: open, quickOpenAnchorRect: open ? anchorRect : null }),

  promoteTab: (relativePath: string) => {
    const { openTabs, workspacePath, activeFilePath } = get()
    const target = openTabs.find((t) => t.path === relativePath)
    if (!target || !target.isPreview) return
    const nextTabs = openTabs.map((t) =>
      t.path === relativePath ? { ...t, isPreview: false } : t
    )
    set({ openTabs: nextTabs })
    persistWorkspaceTabs(workspacePath, nextTabs, activeFilePath)
  },

  togglePinTab: (relativePath: string) => {
    const { openTabs, workspacePath, activeFilePath } = get()
    const target = openTabs.find((t) => t.path === relativePath)
    if (!target) return
    const nextPinned = !target.isPinned
    const updated = openTabs.map((t) =>
      t.path === relativePath
        ? { ...t, isPinned: nextPinned, isPreview: nextPinned ? false : t.isPreview }
        : t
    )
    const ordered = orderPinnedTabs(updated)
    set({ openTabs: ordered })
    persistWorkspaceTabs(workspacePath, ordered, activeFilePath)
  },

  reorderTabs: (fromPath: string, toPath: string) => {
    if (fromPath === toPath) return
    const { openTabs, workspacePath, activeFilePath } = get()
    const srcIdx = openTabs.findIndex((t) => t.path === fromPath)
    const dstIdx = openTabs.findIndex((t) => t.path === toPath)
    if (srcIdx === -1 || dstIdx === -1) return
    // 固定区与普通区隔离排序
    if (openTabs[srcIdx].isPinned !== openTabs[dstIdx].isPinned) return
    const next = [...openTabs]
    const [moved] = next.splice(srcIdx, 1)
    next.splice(dstIdx, 0, moved)
    set({ openTabs: next })
    persistWorkspaceTabs(workspacePath, next, activeFilePath)
  },

  closeTab: async (relativePath: string, options?: { force?: boolean }) => {
    const { workspacePath, activeFilePath, activeTabPath, openTabs, mruTabOrder, closedTabHistory } = get()
    const closedIdx = openTabs.findIndex((t) => t.path === relativePath)
    if (closedIdx === -1) return 'closed'

    // 虚拟标签跳过文档保存、标注同步与文档快照清理。
    // 网页标签（P0-7）：进入「最近关闭」历史并暂存快照，Ctrl+Shift+T 可恢复；
    // 新标签页没有可恢复的内容，仍不入栈。
    const isVirtualNewTab = isVirtualTabPath(relativePath)
    const isWebTab = isWebTabPath(relativePath)
    const closingActive = activeTabPath === relativePath
    if (closingActive && !isVirtualNewTab && activeFilePath) {
      if (!options?.force && get().saveStatus === 'conflict') {
        return 'needs-confirm'
      }
      if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
        const leaveGuard = get().htmlEditLeaveGuard
        if (!leaveGuard) {
          set({ error: '可视化编辑尚未就绪，无法关闭标签页' })
          return 'cancelled'
        }
        const decision = await leaveGuard()
        if (decision === 'cancelled') return 'cancelled'
      }
      get().flushActiveEditorSync()
      const annotationFlush = await get().flushDocumentAnnotations()
      if (!annotationFlush.saved && !options?.force) {
        set({ error: annotationFlush.error || '标注同步未完成，无法安全关闭标签页' })
        return 'cancelled'
      }
      if (get().isDirty && !options?.force) {
        if (autoSaveTimer) {
          clearTimeout(autoSaveTimer)
          autoSaveTimer = null
        }
        if (get().saveStatus === 'conflict') return 'needs-confirm'
        const saved = await get().saveActiveFile()
        if (!saved.saved) return 'needs-confirm'
      }
    }

    const nextTabs = openTabs.filter((t) => t.path !== relativePath)
    const nextMru = mruTabOrder.filter((p) => p !== relativePath)
    if (workspacePath && !isVirtualNewTab) {
      clearDocSnapshot(normalizeDocKey(workspacePath, relativePath))
    }
    const nextClosed = isVirtualNewTab
      ? isWebTab
        ? [relativePath, ...closedTabHistory.filter((p) => p !== relativePath)].slice(0, 20)
        : closedTabHistory
      : [relativePath, ...closedTabHistory.filter((p) => p !== relativePath)].slice(0, 20)

    // 网页标签：删除运行快照前暂存进 closedWebTabSnapshots（重开恢复依据）；
    // 被关闭的是最近激活网页时将 editorWebActiveId 置空
    const webTabPatch = isWebTabPath(relativePath)
      ? (() => {
          const tabId = webTabIdOf(relativePath)
          const nextEditorWebTabs = { ...get().editorWebTabs }
          const closingSnapshot = nextEditorWebTabs[tabId]
          const nextClosedSnapshots = { ...get().closedWebTabSnapshots }
          if (closingSnapshot) {
            nextClosedSnapshots[relativePath] = { ...closingSnapshot }
          }
          delete nextEditorWebTabs[tabId]
          // 容量与 closedTabHistory 同步裁剪：历史淘汰的条目快照一并释放
          const closedSet = new Set(nextClosed)
          for (const key of Object.keys(nextClosedSnapshots)) {
            if (!closedSet.has(key)) delete nextClosedSnapshots[key]
          }
          return {
            editorWebTabs: nextEditorWebTabs,
            closedWebTabSnapshots: nextClosedSnapshots,
            ...(get().editorWebActiveId === tabId ? { editorWebActiveId: null } : {})
          }
        })()
      : {}

    set({
      openTabs: nextTabs,
      mruTabOrder: nextMru,
      closedTabHistory: nextClosed,
      ...webTabPatch
    })

    if (closingActive) {
      const nextPath = pickFallbackTabPath(nextTabs, nextMru, closedIdx)
      if (nextPath) {
        // 清空当前脏状态再切走，避免 openFile/activateTab 再次保存刚关闭的文件
        set({ isDirty: false, saveStatus: 'saved', conflictDiskContent: null })
        const opened = await get().activateTab(nextPath)
        if (opened) return 'closed'
      }
      set({
        activeFilePath: null,
        activeTabPath: null,
        activeFileContent: '',
        activeFileCategory: null,
        activeFileDataUrl: null,
        activeFileUrl: null,
        activeFileMime: null,
        activeFileSize: null,
        activeFileOversized: false,
        isDirty: false,
        saveStatus: 'saved',
        lastSavedAt: null,
        conflictDiskContent: null,
        gitBaselinePath: null,
        gitBaselineStatus: 'idle',
        gitBaselineSha: null,
        gitBaselineContent: null
      })
      persistWorkspaceTabs(workspacePath, nextTabs, null)
      void storeDeletePref('workbench_lastActiveFilePath')
    } else {
      persistWorkspaceTabs(workspacePath, nextTabs, activeTabPath)
    }
    return 'closed'
  },

  closeOtherTabs: async (keepPath: string) => {
    const { openTabs, activeTabPath } = get()
    const toClose = openTabs.filter((t) => t.path !== keepPath && !t.isPinned).map((t) => t.path)
    if (!toClose.length) return
    if (activeTabPath !== keepPath) {
      const ok = await get().activateTab(keepPath)
      if (!ok) return
    }
    const remaining = get().openTabs.filter((t) => t.path === keepPath || t.isPinned)
    // 可恢复集合：真实文件 + 网页标签（P0-7）；新标签页无可恢复内容不入栈
    const closedFiles = toClose.filter((p) => !isVirtualTabPath(p) || isWebTabPath(p))
    const nextClosed = [
      ...closedFiles.reverse(),
      ...get().closedTabHistory.filter((p) => !toClose.includes(p))
    ].slice(0, 20)
    // 被关闭的网页标签同步删除快照（编辑区宿主的运行时清理依赖 editorWebTabs 收缩信号）
    const nextEditorWebTabs = { ...get().editorWebTabs }
    const nextClosedSnapshots = { ...get().closedWebTabSnapshots }
    let editorWebActiveId = get().editorWebActiveId
    for (const p of toClose) {
      if (!isWebTabPath(p)) continue
      const tabId = webTabIdOf(p)
      const closingSnapshot = nextEditorWebTabs[tabId]
      if (closingSnapshot) nextClosedSnapshots[p] = { ...closingSnapshot }
      delete nextEditorWebTabs[tabId]
      if (editorWebActiveId === tabId) editorWebActiveId = null
    }
    const closedSet = new Set(nextClosed)
    for (const key of Object.keys(nextClosedSnapshots)) {
      if (!closedSet.has(key)) delete nextClosedSnapshots[key]
    }
    set({
      openTabs: remaining,
      mruTabOrder: get().mruTabOrder.filter((p) => remaining.some((t) => t.path === p)),
      closedTabHistory: nextClosed,
      editorWebTabs: nextEditorWebTabs,
      closedWebTabSnapshots: nextClosedSnapshots,
      editorWebActiveId
    })
    persistWorkspaceTabs(get().workspacePath, remaining, get().activeTabPath)
  },

  closeRightTabs: async (fromPath: string) => {
    const { openTabs, activeTabPath } = get()
    const idx = openTabs.findIndex((t) => t.path === fromPath)
    if (idx === -1) return
    const rightPaths = openTabs
      .slice(idx + 1)
      .filter((t) => !t.isPinned)
      .map((t) => t.path)
    if (!rightPaths.length) return
    if (activeTabPath && rightPaths.includes(activeTabPath)) {
      const ok = await get().activateTab(fromPath)
      if (!ok) return
    }
    const rightSet = new Set(rightPaths)
    const remaining = get().openTabs.filter((t) => !rightSet.has(t.path))
    const closedFiles = rightPaths.filter((p) => !isVirtualTabPath(p) || isWebTabPath(p))
    const nextClosed = [
      ...closedFiles.reverse(),
      ...get().closedTabHistory.filter((p) => !rightSet.has(p))
    ].slice(0, 20)
    // 被关闭的网页标签同步删除快照（同 closeOtherTabs）
    const nextEditorWebTabs = { ...get().editorWebTabs }
    const nextClosedSnapshots = { ...get().closedWebTabSnapshots }
    let editorWebActiveId = get().editorWebActiveId
    for (const p of rightPaths) {
      if (!isWebTabPath(p)) continue
      const tabId = webTabIdOf(p)
      const closingSnapshot = nextEditorWebTabs[tabId]
      if (closingSnapshot) nextClosedSnapshots[p] = { ...closingSnapshot }
      delete nextEditorWebTabs[tabId]
      if (editorWebActiveId === tabId) editorWebActiveId = null
    }
    const closedSet = new Set(nextClosed)
    for (const key of Object.keys(nextClosedSnapshots)) {
      if (!closedSet.has(key)) delete nextClosedSnapshots[key]
    }
    set({
      openTabs: remaining,
      mruTabOrder: get().mruTabOrder.filter((p) => !rightSet.has(p)),
      closedTabHistory: nextClosed,
      editorWebTabs: nextEditorWebTabs,
      closedWebTabSnapshots: nextClosedSnapshots,
      editorWebActiveId
    })
    persistWorkspaceTabs(get().workspacePath, remaining, get().activeTabPath)
  },

  closeSavedTabs: async () => {
    const { openTabs, activeFilePath, activeTabPath, isDirty } = get()
    const keepActiveBecauseDirty = Boolean(activeFilePath && isDirty)
    const toClose = openTabs
      .filter((t) => !t.isPinned && !(keepActiveBecauseDirty && t.path === activeTabPath))
      .map((t) => t.path)
    if (!toClose.length) return
    for (const path of toClose) {
      const res = await get().closeTab(path)
      if (res === 'cancelled') break
    }
  },

  closeAllTabs: async () => {
    const { openTabs } = get()
    const targets = openTabs.filter((t) => !t.isPinned).map((t) => t.path)
    for (const path of targets) {
      const res = await get().closeTab(path)
      if (res === 'cancelled' || res === 'needs-confirm') break
    }
  },

  reopenLastClosedTab: async () => {
    const { workspacePath, closedTabHistory, fileTree } = get()
    if (!workspacePath || !closedTabHistory.length) return false
    const validPaths = collectTreePaths(fileTree, new Set<string>())
    const nextHistory = [...closedTabHistory]
    while (nextHistory.length > 0) {
      const candidate = nextHistory.shift()!
      // 网页标签（P0-7）：不经文件树校验，用暂存快照重建——
      // 标题/图标/缩放/静音随快照恢复，页面从该网址重新加载
      if (isWebTabPath(candidate)) {
        const snapshot = get().closedWebTabSnapshots[candidate]
        set({ closedTabHistory: nextHistory })
        if (snapshot) {
          const nextClosedSnapshots = { ...get().closedWebTabSnapshots }
          delete nextClosedSnapshots[candidate]
          set({ closedWebTabSnapshots: nextClosedSnapshots })
          const opened = get().openWebTab(snapshot.url, {
            source: 'user',
            seed: {
              title: snapshot.title,
              favicon: snapshot.favicon,
              zoomFactor: snapshot.zoomFactor
            }
          })
          if (opened && snapshot.audioMuted === true) {
            const tabId = webTabIdOf(opened)
            get().updateEditorWebTab(tabId, (t) => ({ ...t, audioMuted: true }))
          }
          return Boolean(opened)
        }
        continue
      }
      if (!validPaths.has(candidate)) continue
      set({ closedTabHistory: nextHistory })
      return get().openFile(candidate, { forcePermanent: true })
    }
    set({ closedTabHistory: [] })
    return false
  },

  saveActiveFile: async () => {
    // .docx 编辑会话的字节保存完全由注册的 handler 接管（IPC 终态保存，不进文本写盘链）
    const officeHandler = get().officeEditSaveHandler
    // mindmap 类别接管与 office handler 不互斥（二者同属「当前打开文件」的类别级保存）：
    // handler 存在且当前类别匹配才委托；office 只对 document 类别注册。
    const mindmapHandler = get().mindmapSaveHandler
    const categoryNow = get().activeFileCategory
    if (mindmapHandler && categoryNow === 'mindmap') {
      return mindmapHandler()
    }
    if (officeHandler) {
      return officeHandler()
    }

    // 富文本模式可能存在 250ms 防抖同步窗口，保存前先同步冲刷为最新 activeFileContent
    get().flushActiveEditorSync()

    // 可视化编辑只在保存时序列化 iframe DOM：平时不写盘，也不与源码自动保存抢状态。
    let flushedHtmlContent: string | null = null
    const flushHtmlEdit = get().htmlEditFlusher
    const pathBeforeFlush = get().activeFilePath
    if (flushHtmlEdit) {
      try {
        const html = await flushHtmlEdit()
        if (get().activeFilePath !== pathBeforeFlush) {
          return { saved: false, reason: 'no-active' }
        }
        if (typeof html === 'string') {
          flushedHtmlContent = html
          // 超限 HTML 不常驻 Zustand 内存（避免 6–50MB 文本长期驻留 store）
          if (!get().activeFileOversized && html !== get().activeFileContent) {
            set({ activeFileContent: html })
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        set({ saveStatus: 'error', error: `无法读取可视化编辑内容: ${message}` })
        return { saved: false, reason: 'error' }
      }
    }

    const {
      workspacePath,
      activeFilePath,
      activeFileContent,
      activeFileCategory,
      activeFileOversized
    } = get()
    if (!workspacePath || !activeFilePath) return { saved: false, reason: 'no-active' }
    // 只读跟随者不写盘：写租约属于另一面板
    if (get().activeFileReadOnly) return { saved: false, reason: 'read-only' }

    const isOversizedHtmlVisualSave =
      activeFileOversized && flushedHtmlContent !== null && flushedHtmlContent.length > 0

    // 严禁将只读二进制文件或非文本格式（图片、PDF、DOCX 等）作为空文本写盘覆盖，防止数据损坏
    // mindmap 类别同样拒写：导图正文由导图管线（mindmaps:update 版本戳+正文双校验）管理，
    // handler 缺失的异常路径下宁可不写，也不许 activeFileContent 陈旧快照覆写导图文件。
    // 超限文件仅允许 HTML 可视化编辑通过 flusher 拿到非空序列化结果后写盘。
    if (
      (activeFileOversized && !isOversizedHtmlVisualSave) ||
      activeFileCategory === 'mindmap' ||
      activeFileCategory === 'image' ||
      activeFileCategory === 'pdf' ||
      activeFileCategory === 'document' ||
      activeFileCategory === 'archive' ||
      activeFileCategory === 'other'
    ) {
      return { saved: false, reason: activeFileOversized ? 'oversized' : 'binary' }
    }

    // 已处于冲突态：等用户裁决，不再自动写盘/反复拉磁盘版本
    if (get().saveStatus === 'conflict') {
      return { saved: false, reason: 'conflict' }
    }

    // 乐观并发校验：磁盘 mtime 领先 lastSavedAt 且内存有未落盘改动 → 真冲突，
    // 拒绝静默覆盖（用户在外面刚写的会被吃掉）；内存干净则放行重写
    const { isDirty: dirtyBeforeSave, lastSavedAt: savedAtBefore } = get()
    const statRes = await window.api.workbench.statFile(workspacePath, activeFilePath)
    if (statRes.success && statRes.data && savedAtBefore !== null) {
      const diskNewer = statRes.data.mtime - savedAtBefore > 2
      if (diskNewer && dirtyBeforeSave) {
        // 拉磁盘版本供用户选择；读失败也标冲突，不继续写；超限文件跳过磁盘正文预览
        let diskContent: string | null = ''
        try {
          const fileRes = await window.api.workbench.readFile(workspacePath, activeFilePath)
          if (fileRes.success && fileRes.data) {
            diskContent = fileRes.data.isOversized ? null : fileRes.data.content
          }
        } catch { /* noop */ }
        set({ saveStatus: 'conflict', conflictDiskContent: diskContent })
        return { saved: false, reason: 'conflict' }
      }
    }

    set({ saveStatus: 'saving' })
    try {
      const rawContent = isOversizedHtmlVisualSave ? flushedHtmlContent! : activeFileContent
      const content =
        activeFileCategory === 'markdown'
          ? normalizeMarkdownFrontmatter(rawContent)
          : rawContent
      const res = await window.api.workbench.writeFile(workspacePath, activeFilePath, content)
      if (res.success && res.data) {
        set({
          ...(isOversizedHtmlVisualSave ? {} : { activeFileContent: content }),
          isDirty: false,
          saveStatus: 'saved',
          lastSavedAt: res.data.mtime,
          conflictDiskContent: null,
          activeFileSize: res.data.size
        })
        if (activeFileCategory === 'markdown') {
          void window.api.workbench.extractFileTags(workspacePath, activeFilePath, content)
            .then((tagRes) => {
              if (tagRes.success && tagRes.data && get().workspacePath === workspacePath) {
                propagateRepoPatch({ workspaceTags: tagRes.data })
              }
            })
            .catch(() => undefined)
          // 双链快照同标签走增量更新；内存里是刚写盘的内容，直接交给主进程抽取
          void window.api.workbench.extractFileLinks(workspacePath, activeFilePath, content)
            .then((linkRes) => {
              if (linkRes.success && linkRes.data && get().workspacePath === workspacePath) {
                propagateRepoPatch({ workspaceLinks: linkRes.data })
              }
            })
            .catch(() => undefined)
        }
        // 保存后文件树 M 徽标与编辑器标记需与磁盘一致；去抖合并连续保存
        if (gitStatusRefreshTimer) clearTimeout(gitStatusRefreshTimer)
        gitStatusRefreshTimer = setTimeout(() => {
          gitStatusRefreshTimer = null
          void get().refreshGitStatus()
        }, 1000)
        return { saved: true }
      } else {
        set({
          saveStatus: 'error',
          error: res.error || '保存文件失败'
        })
        return { saved: false, reason: 'error' }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({
        saveStatus: 'error',
        error: `保存文件异常: ${msg}`
      })
      return { saved: false, reason: 'error' }
    }
  },

  setDocumentAnnotationFlusher: (flusher) => {
    set({ documentAnnotationFlusher: flusher })
    const docKey = currentDocKey()
    if (docKey) registerAnnotationFlusher(paneId, docKey, flusher)
  },

  flushDocumentAnnotations: async () => {
    const flusher = get().documentAnnotationFlusher
    if (!flusher) return { saved: true }
    try {
      return await flusher()
    } catch (error) {
      return {
        saved: false,
        error: error instanceof Error ? error.message : '标注同步失败'
      }
    }
  },

  setMarkdownSyncFlusher: (flusher) => {
    set({ markdownSyncFlusher: flusher })
    const docKey = currentDocKey()
    if (docKey) registerMarkdownLikeFlusher(paneId, docKey, 'markdown', flusher)
  },

  flushMarkdownSync: () => {
    const flusher = get().markdownSyncFlusher
    if (!flusher) return
    try {
      flusher()
    } catch { /* noop */ }
  },

  markMarkdownPendingSync: () => {
    if (!get().isDirty) set({ isDirty: true })
  },

  setSourceSyncFlusher: (flusher) => {
    set({ sourceSyncFlusher: flusher })
    const docKey = currentDocKey()
    if (docKey) registerMarkdownLikeFlusher(paneId, docKey, 'source', flusher)
  },

  flushSourceSync: () => {
    const flusher = get().sourceSyncFlusher
    if (!flusher) return
    try {
      flusher()
    } catch { /* noop */ }
  },

  markSourcePendingSync: () => {
    if (!get().isDirty) set({ isDirty: true })
  },

  flushActiveEditorSync: () => {
    get().flushMarkdownSync()
    get().flushSourceSync()
  },

  updateActiveContent: (content: string) => {
    const { activeFilePath, openTabs, workspacePath } = get()
    // 只读跟随者不产生本地编辑（编辑器层同时置不可编辑，双保险）
    if (get().activeFileReadOnly) return
    // mindmap 画布没有 dirty 概念：导图编辑经导图管线防抖落盘，isDirty 对该类别恒为 false。
    if (get().activeFileCategory === 'mindmap') return
    // 标签页级快照：记录编辑前内容，供切走再切回后找回误删
    const snapshotKey = workspacePath && activeFilePath
      ? normalizeDocKey(workspacePath, activeFilePath)
      : null
    if (snapshotKey) recordDocSnapshot(snapshotKey, get().activeFileContent, content)
    const activeTab = activeFilePath ? openTabs.find((t) => t.path === activeFilePath) : null
    if (activeTab?.isPreview) {
      const nextTabs = openTabs.map((t) =>
        t.path === activeFilePath ? { ...t, isPreview: false } : t
      )
      set({
        activeFileContent: content,
        isDirty: true,
        openTabs: nextTabs
      })
      persistWorkspaceTabs(workspacePath, nextTabs, activeFilePath)
    } else {
      set({
        activeFileContent: content,
        isDirty: true
      })
    }

    // 防抖 1200ms 自动落盘
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
    }
    autoSaveTimer = setTimeout(() => {
      autoSaveTimer = null
      void get().saveActiveFile()
    }, 1200)

    // 写租约持有者向同路径其他面板发布最新内存内容（跟随者只读同步）
    if (workspacePath && activeFilePath) {
      publishDocContent(normalizeDocKey(workspacePath, activeFilePath), paneId, content)
    }
  },

  canSnapshotUndo: () => {
    const key = currentDocKey()
    return key ? hasDocSnapshotUndo(key) : false
  },

  canSnapshotRedo: () => {
    const key = currentDocKey()
    return key ? hasDocSnapshotRedo(key) : false
  },

  revertSnapshot: (direction) => {
    const state = get()
    const key = currentDocKey()
    if (!key || state.activeFileReadOnly) return false
    const next = stepDocSnapshot(key, direction)
    if (next === null) return false
    // 走与常规编辑同一入口：置 dirty、防抖自动保存，撤销结果会落盘
    runWithoutDocSnapshot(() => get().updateActiveContent(next))
    return true
  },

  setHtmlEditFlusher: (flusher) => {
    // 进入可视化编辑后，源码模式的防抖自动保存必须失效；保存动作统一走显式按钮/Ctrl+S。
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
    set({ htmlEditFlusher: flusher })
    const docKey = currentDocKey()
    if (docKey) registerHtmlEditFlusher(paneId, docKey, flusher)
  },

  setHtmlEditLeaveGuard: (guard) => set({ htmlEditLeaveGuard: guard }),

  setOfficeEditSaveHandler: (handler) => {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
    set({ officeEditSaveHandler: handler })
  },

  setMindmapSaveHandler: (handler) => {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
    set({ mindmapSaveHandler: handler })
  },

  setHtmlVisualEditing: (editing) => {
    // 只读跟随者禁止进入 HTML 可视化编辑（写租约属于另一面板）
    if (editing && get().activeFileReadOnly) return
    set({ htmlVisualEditing: editing })
  },

  setCodePreviewEditable: (editable) => set({ codePreviewEditable: editable }),

  setLightPreviewSurface: (render) => set({ lightPreviewSurface: render }),

  markActiveFileDirty: () => {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
    const { activeFilePath, openTabs, workspacePath } = get()
    const activeTab = activeFilePath ? openTabs.find((t) => t.path === activeFilePath) : null
    if (activeTab?.isPreview) {
      const nextTabs = openTabs.map((t) =>
        t.path === activeFilePath ? { ...t, isPreview: false } : t
      )
      set({ isDirty: true, openTabs: nextTabs })
      persistWorkspaceTabs(workspacePath, nextTabs, activeFilePath)
    } else if (!get().isDirty) {
      set({ isDirty: true })
    }
  },

  unmarkActiveFileDirty: () => {
    if (get().isDirty) set({ isDirty: false })
  },

  discardActiveFileChanges: (content) => {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
    set({
      ...(typeof content === 'string' ? { activeFileContent: content } : {}),
      isDirty: false,
      saveStatus: 'saved',
      conflictDiskContent: null
    })
  },

  /**
   * 外部冲突处理：
   * - keep-mine：放弃磁盘版本，把内存内容强写回去（用户确认覆盖外部改动）
   * - take-disk：放弃内存改动，采纳磁盘版本（等价"从磁盘重载"）
   */
  resolveExternalConflict: async (choice) => {
    const { workspacePath, activeFilePath } = get()
    if (!workspacePath || !activeFilePath) return false
    set({ saveStatus: 'saved', conflictDiskContent: null })
    if (choice === 'take-disk') {
      const fileRes = await window.api.workbench.readFile(workspacePath, activeFilePath)
      if (fileRes.success && fileRes.data) {
        set({
          activeFileContent: fileRes.data.content,
          activeFileSize: fileRes.data.size,
          activeFileOversized: !!fileRes.data.isOversized,
          activeFileUrl: fileRes.data.fileUrl ?? null,
          isDirty: false,
          lastSavedAt: fileRes.data.mtime
        })
        return true
      }
      return false
    }
    // keep-mine：lastSavedAt 置 null 绕过并发校验，直接落盘
    set({ lastSavedAt: null })
    return (await get().saveActiveFile()).saved
  },

  createFile: async (parentRelativeDir: string, fileName: string, fileKind?: WorkbenchCreateFileKind) => {
    const { workspacePath } = get()
    if (!workspacePath) return null

    let trimmed = fileName.trim()
    if (!trimmed) return null
    // 未带扩展名时按新建类型补默认后缀；用户显式输入的扩展名优先（main 按最终后缀决定落盘内容）
    if (!/\.[a-zA-Z0-9]+$/.test(trimmed)) {
      trimmed += CREATE_FILE_KIND_DEFAULTS[fileKind ?? 'markdown'].extension
    }

    const relPath = parentRelativeDir ? `${parentRelativeDir}/${trimmed}` : trimmed
    try {
      const res = await window.api.workbench.createNode(workspacePath, relPath, 'file')
      if (res.success) {
        await get().loadFileTree()
        await get().openFile(relPath)
        return relPath
      } else {
        set({ error: res.error || '创建文件失败' })
        return null
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `创建文件异常: ${msg}` })
      return null
    }
  },

  createFolder: async (parentRelativeDir: string, folderName: string) => {
    const { workspacePath } = get()
    if (!workspacePath) return false

    const trimmed = folderName.trim()
    if (!trimmed) return false

    const relPath = parentRelativeDir ? `${parentRelativeDir}/${trimmed}` : trimmed
    try {
      const res = await window.api.workbench.createNode(workspacePath, relPath, 'folder')
      if (res.success) {
        // 自动展开新建的目录及其父目录
        const next = new Set(get().expandedFolderIds)
        if (parentRelativeDir) next.add(parentRelativeDir)
        next.add(relPath)
        set({ expandedFolderIds: next })
        await get().loadFileTree()
        return true
      } else {
        set({ error: res.error || '创建文件夹失败' })
        return false
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `创建文件夹异常: ${msg}` })
      return false
    }
  },

  renameNode: async (oldRelativePath: string, newRelativePath: string) => {
    const { workspacePath, activeFilePath } = get()
    if (!workspacePath) return false
    if (oldRelativePath === newRelativePath) return true

    const hitsActive =
      !!activeFilePath &&
      (activeFilePath === oldRelativePath || activeFilePath.startsWith(`${oldRelativePath}/`))

    if (hitsActive) {
      // 可视化编辑的未保存改动先交由用户决定保存或放弃，避免重命名重建预览后静默丢失
      if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
        const leaveGuard = get().htmlEditLeaveGuard
        if (!leaveGuard) {
          set({ error: '可视化编辑尚未就绪，无法重命名当前文件' })
          return false
        }
        const decision = await leaveGuard()
        if (decision === 'cancelled') return false
      }

      get().flushActiveEditorSync()
      const annotationFlush = await get().flushDocumentAnnotations()
      if (!annotationFlush.saved) {
        set({ error: annotationFlush.error || '标注同步未完成，无法安全重命名' })
        return false
      }

      if (get().isDirty) {
        if (autoSaveTimer) {
          clearTimeout(autoSaveTimer)
          autoSaveTimer = null
        }
        const saved = await get().saveActiveFile()
        if (!saved.saved) {
          set({ error: '当前文件保存未完成，无法安全重命名' })
          return false
        }
      }
    }

    try {
      const res = await window.api.workbench.renameNode(workspacePath, oldRelativePath, newRelativePath)
      if (res.success) {
        renameDocSnapshot(
          normalizeDocKey(workspacePath, oldRelativePath),
          normalizeDocKey(workspacePath, newRelativePath)
        )
        // 若重命名的是目录，同步迁移已展开文件夹集合，避免树折叠
        const prevExpanded = get().expandedFolderIds
        let nextExpanded: Set<string> | null = null
        for (const id of prevExpanded) {
          if (id === oldRelativePath || id.startsWith(`${oldRelativePath}/`)) {
            if (!nextExpanded) nextExpanded = new Set(prevExpanded)
            nextExpanded.delete(id)
            nextExpanded.add(newRelativePath + id.slice(oldRelativePath.length))
          }
        }
        if (nextExpanded) {
          set({ expandedFolderIds: nextExpanded })
        }

        // 同步重命名所有受影响的标签页、MRU 与关闭恢复栈
        const prevTabs = get().openTabs
        const remappedTabs = dedupeTabsByPath(
          prevTabs.map((t) => ({
            ...t,
            path: remapPathPrefix(t.path, oldRelativePath, newRelativePath)
          }))
        )
        const remappedMru = get()
          .mruTabOrder.map((p) => remapPathPrefix(p, oldRelativePath, newRelativePath))
          .filter((p, i, arr) => arr.indexOf(p) === i)
        const remappedClosed = get()
          .closedTabHistory.map((p) => remapPathPrefix(p, oldRelativePath, newRelativePath))
          .filter((p, i, arr) => arr.indexOf(p) === i)

        const currentActive = get().activeFilePath
        const nextActivePath =
          currentActive === oldRelativePath
            ? newRelativePath
            : currentActive && currentActive.startsWith(`${oldRelativePath}/`)
              ? newRelativePath + currentActive.slice(oldRelativePath.length)
              : null

        set({
          openTabs: remappedTabs,
          mruTabOrder: remappedMru,
          closedTabHistory: remappedClosed
        })
        // 文档改名级联改导图文件名：级联路径同样纳入标签/MRU/恢复栈重映射与 activeFilePath 同步，
        // 否则已打开的导图标签指向已不存在的旧路径。
        const mindmapRenames = res.data?.mindmapRenames || []
        if (mindmapRenames.length) {
          const cascadeRemap = (path: string): string => {
            const hit = mindmapRenames.find(pair => pair.from === path)
            return hit ? hit.to : path
          }
          const cascadedTabs = dedupeTabsByPath(get().openTabs.map((t) => ({ ...t, path: cascadeRemap(t.path) })))
          const cascadedMru = get().mruTabOrder.map(cascadeRemap).filter((p, i, arr) => arr.indexOf(p) === i)
          const cascadedClosed = get().closedTabHistory.map(cascadeRemap).filter((p, i, arr) => arr.indexOf(p) === i)
          const activeBefore = get().activeFilePath
          const cascadedActive = activeBefore ? cascadeRemap(activeBefore) : null
          set({
            openTabs: cascadedTabs,
            mruTabOrder: cascadedMru,
            closedTabHistory: cascadedClosed,
            ...(cascadedActive && cascadedActive !== activeBefore
              ? { activeFilePath: cascadedActive, activeTabPath: cascadedActive }
              : {})
          })
          persistWorkspaceTabs(workspacePath, cascadedTabs, get().activeFilePath)
        } else {
          persistWorkspaceTabs(workspacePath, remappedTabs, nextActivePath ?? currentActive)
        }

        if (nextActivePath) {
          set({ activeTabPath: nextActivePath })
          // 重新读取新路径的完整元数据与 URL（HTML/图片依赖 activeFileUrl，改扩展名需同步 category，
          // .md 可能被主进程替换 assets/ 路径），在一次 set 内原子更新避免预览加载旧路径。
          let refreshed = false
          try {
            const fileRes = await window.api.workbench.readFile(workspacePath, nextActivePath)
            if (fileRes.success && fileRes.data) {
              set(buildActiveFilePayload(nextActivePath, fileRes.data))
              refreshed = true
            }
          } catch { /* noop：读失败时退回最小路径同步 */ }

          if (!refreshed) {
            set({
              activeFilePath: nextActivePath,
              activeFileCategory: getFileCategory(nextActivePath),
              activeFileUrl: null,
              activeFileDataUrl: null
            })
          }
          void storeSetPref('workbench_lastActiveFilePath', nextActivePath)
          void get().refreshGitBaseline()
        }
        // loadFileTree 内部已刷新 Git 状态与工作区标签
        await get().loadFileTree()
        return true
      } else {
        set({ error: res.error || '重命名失败' })
        return false
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `重命名异常: ${msg}` })
      return false
    }
  },

  /**
   * 拖拽移动：将节点移入目标目录
   * - 目标目录已含同名节点 / 移入自身或后代目录 / 原地拖放 → 返回 false 或报错
   */
  moveNode: async (sourceRelativePath: string, targetDirRelative: string) => {
    const { workspacePath } = get()
    if (!workspacePath) return false

    const normalized = targetDirRelative.replace(/\/+$/, '')
    const sourceName = sourceRelativePath.split('/').pop()
    if (!sourceName) return false

    // 已位于目标目录（原地拖放）
    const sourceParent = sourceRelativePath.includes('/')
      ? sourceRelativePath.slice(0, sourceRelativePath.lastIndexOf('/'))
      : ''
    if (sourceParent === normalized) return false
    // 禁止移入自身或其后代目录
    if (normalized === sourceRelativePath || normalized.startsWith(`${sourceRelativePath}/`)) {
      set({ error: '不能将文件夹移动到其自身内部' })
      return false
    }

    const newPath = normalized ? `${normalized}/${sourceName}` : sourceName
    return get().renameNode(sourceRelativePath, newPath)
  },

  /**
   * 多选拖拽：按顺序逐个移动，父目录先移则子项跳过。
   * 任一失败会保留已成功的部分并提示，避免整组操作静默丢失。
   */
  moveNodes: async (sourceRelativePaths: string[], targetDirRelative: string) => {
    const { workspacePath } = get()
    if (!workspacePath || !sourceRelativePaths.length) return false
    const ordered = [...sourceRelativePaths].sort((a, b) => a.length - b.length)
    const moved: string[] = []
    for (const source of ordered) {
      // 父目录已移动时，其子项路径已失效，跳过避免误报
      if (moved.some(parent => source.startsWith(`${parent}/`))) continue
      const ok = await get().moveNode(source, targetDirRelative)
      if (!ok) {
        if (moved.length) set({ error: `${moved.length} 项已移动，其余移动失败` })
        return false
      }
      moved.push(source)
    }
    return true
  },

  deleteNode: async (relativePath: string) => {
    const {
      workspacePath,
      activeFilePath,
      activeFileContent,
      activeFileCategory,
      activeFileDataUrl,
      activeFileUrl,
      activeFileMime,
      activeFileSize,
      activeFileOversized,
      isDirty,
      saveStatus,
      conflictDiskContent,
      fileTree,
      fileSort
    } = get()
    if (!workspacePath) return false

    // 保留删除前的位置，用于在同目录中寻找下一个或上一个文件。
    const deletedPaths = [relativePath]
    const hitsActive = !!activeFilePath && isDeletedPath(activeFilePath, deletedPaths)
    const nextFilePath = hitsActive && activeFilePath
      ? pickAdjacentFileInDirectory(flattenSortedFiles(fileTree, fileSort), activeFilePath, deletedPaths)
      : null
    const previousTree = fileTree
    const activeSnapshot = {
      activeFilePath,
      activeFileContent,
      activeFileCategory,
      activeFileDataUrl,
      activeFileUrl,
      activeFileMime,
      activeFileSize,
      activeFileOversized,
      isDirty,
      saveStatus,
      conflictDiskContent
    }

    // 乐观移除：弹窗关闭后节点立即消失，磁盘删除在后台完成
    propagateRepoPatch({ fileTree: removeTreePaths(fileTree, deletedPaths) })
    if (hitsActive) {
      set({
        activeFilePath: null,
        activeTabPath: null,
        activeFileContent: '',
        activeFileCategory: null,
        activeFileDataUrl: null,
        activeFileUrl: null,
        activeFileMime: null,
        activeFileSize: null,
        activeFileOversized: false,
        isDirty: false,
        saveStatus: 'saved',
        conflictDiskContent: null
      })
      set({
        gitBaselinePath: null,
        gitBaselineStatus: 'idle',
        gitBaselineSha: null,
        gitBaselineContent: null
      })
      void storeDeletePref('workbench_lastActiveFilePath')
    }

    try {
      const res = await window.api.workbench.deleteNode(workspacePath, relativePath)
      if (get().workspacePath !== workspacePath) return res.success
      if (res.success) {
        const remainingTabs = get().openTabs.filter((t) => !isUnderAnyPath(t.path, deletedPaths))
        const nextMru = get().mruTabOrder.filter((p) => !isUnderAnyPath(p, deletedPaths))
        const nextClosed = get().closedTabHistory.filter((p) => !isUnderAnyPath(p, deletedPaths))
        set({
          openTabs: remainingTabs,
          mruTabOrder: nextMru,
          closedTabHistory: nextClosed
        })
        await get().loadFileTree()
        await finishDeletedTabSelection(workspacePath, hitsActive, nextFilePath)
        return true
      } else {
        propagateRepoPatch({ fileTree: previousTree })
        if (hitsActive && !get().activeTabPath && !get().openingFilePath) {
          restoreActiveFileState(activeSnapshot)
        }
        set({ error: res.error || '删除失败' })
        return false
      }
    } catch (err) {
      if (get().workspacePath !== workspacePath) return false
      const msg = err instanceof Error ? err.message : String(err)
      propagateRepoPatch({ fileTree: previousTree })
      if (hitsActive && !get().activeTabPath && !get().openingFilePath) {
        restoreActiveFileState(activeSnapshot)
      }
      set({ error: `删除操作异常: ${msg}` })
      return false
    }
  },

  /**
   * 把一条 AI 回复追加到当前打开的 Markdown 文件末尾并落盘。
   * 边界校验：仅接受 activeFileCategory === 'markdown'（.md/.markdown）。
   *
   * wysiwyg 模式：派发 workbench:insert-reply 事件，
   * 由 MarkdownSyncPlugin 在光标上次停留处以「待确认高亮」插入（✓采纳/✗撤回）。
   * source 模式：富文本内核未挂载，直接在末尾追加正文并落盘（无确认交互）。
   */
  insertReplyIntoActiveMarkdown: async (
    replyMd: string,
    meta?: { conversationUrl?: string; platformId?: string }
  ) => {
    const { activeFilePath, activeFileCategory, editorMode } = get()
    const fail = (error: string): { success: boolean; error: string } => {
      set({ error })
      return { success: false, error }
    }
    if (!activeFilePath) return fail('请先在左侧打开一个 Markdown 文件')
    const ext = `.${(activeFilePath.split('.').pop() || '').toLowerCase()}`
    if (activeFileCategory !== 'markdown' || !MARKDOWN_EXTENSIONS.has(ext)) {
      return fail('当前文件不是 Markdown')
    }
    const md = (replyMd || '').trim()
    if (!md) return fail('回复内容为空')

    // 先落盘清 dirty，避免防抖回写覆盖本次插入
    get().flushActiveEditorSync()
    if (get().isDirty) {
      const saved = await get().saveActiveFile()
      if (!saved.saved) return fail('当前文件保存未完成')
    }

    if (editorMode === 'wysiwyg') {
      // 交给富文本内核在光标处待确认插入；正文由内核回写。
      // 同时带上会话元数据，插入回写时才能补 source_kind，避免变成普通 Markdown。
      const platform =
        useAppStore.getState().models.find(model => model.id === meta?.platformId)?.name ??
        meta?.platformId ??
        ''
      window.dispatchEvent(
        new CustomEvent('workbench:insert-reply', {
          detail: { replyMd: md, conversationUrl: meta?.conversationUrl, platform, paneId: get().paneId }
        })
      )
      return { success: true }
    }

    // source 模式：直接末尾追加并落盘
    const cur = get().activeFileContent
    const prefix = cur.trim() ? `${cur.replace(/\s+$/, '')}\n\n` : ''
    const platform =
      useAppStore.getState().models.find(model => model.id === meta?.platformId)?.name ??
      meta?.platformId ??
      ''
    const upserted = upsertConversationFrontmatter(`${prefix}---\n\n${md}\n`, {
      url: meta?.conversationUrl,
      platform
    })
    if (upserted.conflict.length) {
      set({ error: '当前文档已有来源属性，已保留原值，未自动关联本次来源' })
    }
    const next = upserted.content
    set({ activeFileContent: next, isDirty: true })
    const saved = await get().saveActiveFile()
    return saved.saved ? { success: true } : fail('写入文件失败')
  },

  /**
   * 把一条 AI 回复另存为工作区里的新 Markdown 文件并打开。
   * 文件名 = 对话名（meta.title），重名自动加 -2/-3 序号；
   * 无标题时回退 <平台>-<时间戳>.md。落到当前文件同目录或根目录。
   */
  saveReplyAsNewMarkdown: async (
    replyMd: string,
    meta: { platformId: string; title?: string; conversationUrl?: string }
  ) => {
    const { workspacePath, activeFilePath, fileTree } = get()
    const fail = (error: string): { success: boolean; error: string } => {
      set({ error })
      return { success: false, error }
    }
    if (!workspacePath) return fail('请先打开一个工作区')
    const md = (replyMd || '').trim()
    if (!md) return fail('回复内容为空')

    // 单条回复只是会话中的一段摘录，不是整段会话快照：标成普通文档，
    // 保留来源便于回看，但不参与会话去重、原文标注和会话库统计。
    const content = `${buildReplyExcerptFrontmatter({
      url: meta.conversationUrl,
      platform:
        useAppStore.getState().models.find(model => model.id === meta.platformId)?.name ??
        meta.platformId
    })}${md}\n`

    const dir = activeFilePath && activeFilePath.includes('/')
      ? activeFilePath.slice(0, activeFilePath.lastIndexOf('/'))
      : ''

    // 主名：对话名清洗；无标题回退 平台-时间戳
    const rawTitle = (meta.title || '').trim()
    let base = rawTitle.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim()
    if (!base) {
      const now = new Date()
      const pad = (n: number): string => String(n).padStart(2, '0')
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
      base = `${(meta.platformId || 'ai').replace(/[\\/:*?"<>|]/g, '')}-${stamp}`
    }
    if (base.length > 60) base = base.slice(0, 60)

    // 收集目标目录下已有文件名用于查重
    const siblings = new Set<string>()
    const collect = (nodes: WorkbenchFileNode[]): void => {
      for (const n of nodes) {
        if (n.isDirectory) {
          if (n.path === dir && n.children) collect(n.children)
          else if (n.children && dir.startsWith(n.path)) collect(n.children)
        } else if (n.path.split('/').slice(0, -1).join('/') === dir) {
          siblings.add(n.name)
        }
      }
    }
    collect(fileTree)

    let fileName = `${base}.md`
    let i = 2
    while (siblings.has(fileName)) {
      fileName = `${base}-${i}.md`
      i++
    }

    const relPath = await get().createFile(dir, fileName)
    if (!relPath) return fail(get().error || '创建文件失败')
    const res = await window.api.workbench.writeFile(workspacePath, relPath, content)
    if (!res.success) return fail(res.error || '写入文件失败')
    // createFile 已 openFile，同步最新内容与保存态
    set({ activeFileContent: content, isDirty: false, saveStatus: 'saved' })
    await get().loadFileTree()
    return { success: true, filePath: relPath }
  },

  /**
   * Gemini Canvas 直取报告落盘：先用空文档占位拿到最终文件名，
   * 再按「文档同级 assets/<文档名>/」归档插图 HTML 与 Base64 解码图片，
   * 最后一次性写回完整 Markdown——避免大段 Base64/HTML 先进正文再二次改写。
   */
  saveGeminiCanvasAsNewMarkdown: async (
    extracted: GeminiCanvasExtractedData,
    meta: { platformId: string; title?: string; conversationUrl?: string }
  ) => {
    const { workspacePath, activeFilePath, fileTree } = get()
    const fail = (error: string): { success: boolean; error: string } => {
      set({ error })
      return { success: false, error }
    }
    if (!workspacePath) return fail('请先打开一个工作区')
    if (!extracted?.reportHtml) return fail('Canvas 抓取内容为空')

    const dir = activeFilePath && activeFilePath.includes('/')
      ? activeFilePath.slice(0, activeFilePath.lastIndexOf('/'))
      : ''

    const rawTitle = (meta.title || extracted.canvasTitle || '').trim()
    let base = rawTitle.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim()
    if (!base) {
      const now = new Date()
      const pad = (n: number): string => String(n).padStart(2, '0')
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
      base = `${(meta.platformId || 'gemini').replace(/[\\/:*?"<>|]/g, '')}-${stamp}`
    }
    if (base.length > 60) base = base.slice(0, 60)

    const siblings = new Set<string>()
    const collect = (nodes: WorkbenchFileNode[]): void => {
      for (const n of nodes) {
        if (n.isDirectory) {
          if (n.path === dir && n.children) collect(n.children)
          else if (n.children && dir.startsWith(n.path)) collect(n.children)
        } else if (n.path.split('/').slice(0, -1).join('/') === dir) {
          siblings.add(n.name)
        }
      }
    }
    collect(fileTree)

    let fileName = `${base}.md`
    let i = 2
    while (siblings.has(fileName)) {
      fileName = `${base}-${i}.md`
      i++
    }

    const relPath = await get().createFile(dir, fileName)
    if (!relPath) return fail(get().error || '创建文件失败')

    // 资产物理位置是 <文档目录>/assets/<文档名>/：
    // writeTextFile 走工作区根相对路径需带上文档目录前缀；
    // Obsidian 嵌入双链目标同为工作区根相对路径；
    // 标准 Markdown 图片路径相对文档本身，不带目录前缀。
    const ioAssetsPrefix = dir ? `${dir}/assets/${fileName}` : `assets/${fileName}`
    const docAssetsPrefix = `assets/${fileName}`
    const figureAssets = await materializeCanvasFigures(extracted.figures, ioAssetsPrefix, {
      saveImage: (payload) =>
        window.api.workbench.saveImage(workspacePath, relPath, payload).then((res) => ({
          success: res.success,
          data: res.data ? { relativePath: res.data.relativePath } : undefined,
          error: res.error
        })),
      writeTextFile: (relativePath, content) =>
        window.api.workbench.writeFile(workspacePath, relativePath, content)
    })

    const { markdown } = assembleCanvasMarkdown(extracted, figureAssets, {
      wikiPrefix: ioAssetsPrefix,
      docPrefix: docAssetsPrefix
    })
    const content = `${buildReplyExcerptFrontmatter({
      url: meta.conversationUrl || extracted.pageUrl,
      platform:
        useAppStore.getState().models.find(model => model.id === meta.platformId)?.name ??
        meta.platformId
    })}${markdown}\n`

    const res = await window.api.workbench.writeFile(workspacePath, relPath, content)
    if (!res.success) return fail(res.error || '写入文件失败')
    set({ activeFileContent: content, isDirty: false, saveStatus: 'saved' })
    await get().loadFileTree()
    return { success: true, filePath: relPath }
  },

  revealFile: async (relativePath: string) => {
    const { workspacePath } = get()
    if (!workspacePath) return
    try {
      await window.api.workbench.revealFile(workspacePath, relativePath)
    } catch (err) {
      console.error('[workbenchStore] revealFile failed:', err)
    }
  },

  // 「在文件树中显示」（图片定位等）：纯渲染层协作，不产生任何 I/O——写入一次性消费态，
  // 由本 pane 的文件树消费：展开侧栏与祖先目录、切出搜索/标注模式、滚动并闪烁目标行。
  // store 按 pane 路由天然隔离，多 pane（含同 vault 双开）互不干扰。
  revealInFileTree: (relativePath: string) => {
    const { workspacePath } = get()
    if (!workspacePath || !relativePath) return
    set({ pendingTreeReveal: { path: relativePath, requestedAt: Date.now() } })
  },

  openInSystem: async (relativePath: string) => {
    const { workspacePath } = get()
    if (!workspacePath) return
    try {
      const res = await window.api.workbench.openInSystem(workspacePath, relativePath)
      if (!res.success && res.error) {
        set({ error: `使用系统默认程序打开失败: ${res.error}` })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `系统打开异常: ${msg}` })
    }
  },

  findUnreferencedImages: async (documentRelativePath: string) => {
    const { workspacePath } = get()
    if (!workspacePath) return null
    try {
      const res = await window.api.workbench.findUnreferencedImages(workspacePath, documentRelativePath)
      return res.success && res.data ? res.data : null
    } catch {
      return null
    }
  },

  findWorkspaceUnreferencedImages: async () => {
    const { workspacePath } = get()
    if (!workspacePath) return null
    // 扫描前先把当前编辑中的改动落盘，避免刚粘贴的图片被误判为未引用
    get().flushActiveEditorSync()
    if (get().isDirty) {
      await get().saveActiveFile()
    }
    try {
      const res = await window.api.workbench.findWorkspaceUnreferencedImages(workspacePath)
      if (!res.success) {
        if (res.error) set({ error: res.error })
        return null
      }
      return res.data ?? null
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `扫描未引用图片失败: ${msg}` })
      return null
    }
  },

  /**
   * 批量删除（移至回收站）。
   * 确认后节点立即从树里消失，磁盘删除结束后重扫文件树并更新标签。
   * 失败项回滚到树里并提示，避免界面与磁盘长期不一致。
   */
  deleteNodes: async (relativePaths: string[]) => {
    const {
      workspacePath,
      activeFilePath,
      activeFileContent,
      activeFileCategory,
      activeFileDataUrl,
      activeFileUrl,
      activeFileMime,
      activeFileSize,
      activeFileOversized,
      isDirty,
      saveStatus,
      conflictDiskContent,
      fileTree,
      fileSort
    } = get()
    if (!workspacePath || !relativePaths.length) return false

    // 父目录已选中时其子项必然一并删除，去掉冗余目标减少一次 IPC 往返
    const targets = relativePaths.filter(
      p => !relativePaths.some(other => other !== p && p.startsWith(`${other}/`))
    )
    if (!targets.length) return false

    const hitsActive = !!activeFilePath && isDeletedPath(activeFilePath, targets)
    const previousTree = fileTree
    const activeSnapshot = {
      activeFilePath,
      activeFileContent,
      activeFileCategory,
      activeFileDataUrl,
      activeFileUrl,
      activeFileMime,
      activeFileSize,
      activeFileOversized,
      isDirty,
      saveStatus,
      conflictDiskContent
    }
    /** 整体失败时把编辑器连同树一起还原，避免内容消失但文件还在磁盘上 */
    const restoreOnFailure = (): void => {
      propagateRepoPatch({ fileTree: previousTree })
      if (hitsActive && !get().activeTabPath && !get().openingFilePath) {
        restoreActiveFileState(activeSnapshot)
      }
    }

    // 乐观移除：先让界面响应，再等磁盘结果
    propagateRepoPatch({ fileTree: removeTreePaths(fileTree, targets) })
    if (hitsActive) {
      set({
        activeFilePath: null,
        activeTabPath: null,
        activeFileContent: '',
        activeFileCategory: null,
        activeFileDataUrl: null,
        activeFileUrl: null,
        activeFileMime: null,
        activeFileSize: null,
        activeFileOversized: false,
        isDirty: false,
        saveStatus: 'saved',
        conflictDiskContent: null
      })
      set({
        gitBaselinePath: null,
        gitBaselineStatus: 'idle',
        gitBaselineSha: null,
        gitBaselineContent: null
      })
      void storeDeletePref('workbench_lastActiveFilePath')
    }

    try {
      const res = await window.api.workbench.deleteNodes(workspacePath, targets)
      if (get().workspacePath !== workspacePath) return res.success && res.data?.failed.length === 0
      if (!res.success || !res.data) {
        restoreOnFailure()
        set({ error: res.error || '删除失败' })
        return false
      }

      const failedPaths = res.data.failed.map(item => item.path)
      if (failedPaths.length) {
        // 失败项还在磁盘上，先放回树里；随后重扫以磁盘为准收敛。
        // 当前文件只在删除失败时才恢复，否则它已进回收站，恢复会指向不存在的文件。
        propagateRepoPatch({ fileTree: previousTree })
        if (hitsActive && activeFilePath && isDeletedPath(activeFilePath, failedPaths)) {
          restoreOnFailure()
        }
      }

      const deletedSuccessful = targets.filter((t) => !failedPaths.includes(t))
      if (deletedSuccessful.length) {
        const remainingTabs = get().openTabs.filter((t) => !isUnderAnyPath(t.path, deletedSuccessful))
        const nextMru = get().mruTabOrder.filter((p) => !isUnderAnyPath(p, deletedSuccessful))
        const nextClosed = get().closedTabHistory.filter((p) => !isUnderAnyPath(p, deletedSuccessful))
        set({
          openTabs: remainingTabs,
          mruTabOrder: nextMru,
          closedTabHistory: nextClosed
        })
      }

      await get().loadFileTree()
      const deletedActive = !!activeFilePath && isDeletedPath(activeFilePath, deletedSuccessful)
      const nextFilePath = deletedActive
        ? pickAdjacentFileInDirectory(flattenSortedFiles(fileTree, fileSort), activeFilePath, deletedSuccessful)
        : null
      await finishDeletedTabSelection(workspacePath, deletedActive, nextFilePath)
      if (failedPaths.length && get().workspacePath === workspacePath) {
        const first = res.data.failed[0]
        set({ error: `${failedPaths.length} 项删除失败（${first.path}: ${first.error}）` })
      }
      return failedPaths.length === 0
    } catch (err) {
      if (get().workspacePath !== workspacePath) return false
      const msg = err instanceof Error ? err.message : String(err)
      restoreOnFailure()
      set({ error: `删除操作异常: ${msg}` })
      return false
    }
  },

  /**
   * 外部文件/文件夹导入（拖入或粘贴）：复制进目标目录并重载文件树
   * 返回逐项结果；整体失败（IPC 异常等）返回 null
   */
  importExternalItems: async (targetDirRelative: string, sourceAbsolutePaths: string[]) => {
    const { workspacePath } = get()
    if (!workspacePath || !sourceAbsolutePaths.length) return null
    try {
      const res = await window.api.workbench.importExternalPaths(workspacePath, targetDirRelative, sourceAbsolutePaths)
      if (res.success && res.data) {
        await get().loadFileTree()
        if (res.data.failed.length > 0) {
          const first = res.data.failed[0]
          set({ error: `${res.data.failed.length} 项导入失败（${first.path}: ${first.error}）` })
        }
        return res.data
      }
      set({ error: res.error || '导入失败' })
      return null
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `导入异常: ${msg}` })
      return null
    }
  },

  /**
   * 剪切粘贴外部文件进工作区（移动语义）：
   * - 工作区内的源改走 moveNode（rename 路径），保留 assets 目录/导图绑定/标注与标签页的全部联动
   * - 工作区外的源走 moveExternalPaths（同盘 rename、跨盘复制后删除）
   */
  moveExternalItems: async (targetDirRelative: string, sourceAbsolutePaths: string[], expectedClipboardPaths?: string[]) => {
    const { workspacePath } = get()
    if (!workspacePath || !sourceAbsolutePaths.length) return null
    const normalizedRoot = workspacePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    const rootPrefix = `${normalizedRoot}/`
    const internal: string[] = []
    const external: string[] = []
    for (const abs of sourceAbsolutePaths) {
      const posix = abs.replace(/\\/g, '/').toLowerCase()
      if (posix.startsWith(rootPrefix)) {
        internal.push(abs)
      } else {
        external.push(abs)
      }
    }
    const moved: string[] = []
    const failed: { path: string; error: string }[] = []
    // 工作区内的源：逐个 rename 移动，跳过原地剪切粘贴（原地移动为无操作）
    for (const abs of internal) {
      const posixOriginal = abs.replace(/\\/g, '/')
      const rel = posixOriginal.slice(normalizedRoot.length + 1)
      const idx = rel.lastIndexOf('/')
      const parent = idx === -1 ? '' : rel.slice(0, idx)
      // Windows 大小写不敏感：比较前统一小写，避免剪贴板路径与工作区大小写错配导致原地改名
      if (parent.toLowerCase() === targetDirRelative.toLowerCase()) continue
      const relKey = rel.toLowerCase()
      const targetKey = targetDirRelative.toLowerCase()
      if (targetKey === relKey || targetKey.startsWith(`${relKey}/`)) {
        failed.push({ path: abs, error: '不能将文件夹移动到其自身内部' })
        continue
      }
      const ok = await get().moveNode(rel, targetDirRelative)
      if (ok) {
        const name = rel.split('/').pop() ?? ''
        moved.push(targetDirRelative ? `${targetDirRelative}/${name}` : name)
      } else {
        failed.push({ path: abs, error: get().error || '移动失败' })
      }
    }
    // 工作区外的源：走主进程移动（复制后删除兜底）
    if (external.length) {
      try {
        const res = await window.api.workbench.moveExternalPaths(workspacePath, targetDirRelative, external)
        if (res.success && res.data) {
          moved.push(...res.data.moved)
          failed.push(...res.data.failed)
        } else {
          failed.push(...external.map((p) => ({ path: p, error: res.error || '移动失败' })))
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        failed.push(...external.map((p) => ({ path: p, error: `移动异常: ${msg}` })))
      }
    }
    await get().loadFileTree()
    if (failed.length > 0) {
      const first = failed[0]
      set({ error: `${failed.length} 项移动失败（${first.path}: ${first.error}）` })
    } else if (moved.length && expectedClipboardPaths?.length) {
      // 与资源管理器一致：全部移动成功后清空剪贴板剪切态，防止对失效路径重复执行移动。
      // 仅当剪贴板内容未被覆盖（与预期路径一致）时清，内部/外部移动统一在此收尾。
      void window.api.workbench.clearClipboardFileDrop(expectedClipboardPaths)
    }
    return { moved, failed }
  },

  /**
   * 跨工作区移动：把节点搬到另一个工作区根目录。
   * 当前文档在移动范围内时先落盘，移动成功后清理编辑状态，避免脏内容丢失。
   */
  moveToWorkspace: async (targetWorkspaceRoot: string, relativePaths: string[]) => {
    const { workspacePath, activeFilePath } = get()
    if (!workspacePath || !targetWorkspaceRoot || !relativePaths.length) return null
    const hitsActive = !!activeFilePath && relativePaths.some(p =>
      activeFilePath === p || activeFilePath.startsWith(`${p}/`))
    if (hitsActive) {
      get().flushActiveEditorSync()
      if (get().isDirty) {
        const saved = await get().saveActiveFile()
        if (!saved.saved) {
          set({ error: '当前文件保存未完成，无法移动到其他工作区' })
          return null
        }
      }
    }
    try {
      const res = await window.api.workbench.moveToWorkspace(workspacePath, targetWorkspaceRoot, relativePaths)
      if (!res.success || !res.data) {
        set({ error: res.error || '移动到其他工作区失败' })
        return null
      }
      if (hitsActive) {
        set({
          activeFilePath: null,
          activeTabPath: null,
          activeFileContent: '',
          activeFileCategory: null,
          activeFileDataUrl: null,
          activeFileUrl: null,
          activeFileMime: null,
          activeFileSize: null,
          activeFileOversized: false,
          activeAnnotationCount: 0,
          isDirty: false,
          saveStatus: 'saved',
          conflictDiskContent: null
        })
        set({
          gitBaselinePath: null,
          gitBaselineStatus: 'idle',
          gitBaselineSha: null,
          gitBaselineContent: null
        })
        void storeDeletePref('workbench_lastActiveFilePath')
      }
      if (res.data.moved.length) {
        const movedSources = res.data.moved.map((m) => m.source)
        const remainingTabs = get().openTabs.filter((t) => !isUnderAnyPath(t.path, movedSources))
        const nextMru = get().mruTabOrder.filter((p) => !isUnderAnyPath(p, movedSources))
        const nextClosed = get().closedTabHistory.filter((p) => !isUnderAnyPath(p, movedSources))
        set({
          openTabs: remainingTabs,
          mruTabOrder: nextMru,
          closedTabHistory: nextClosed
        })
        if (hitsActive) {
          const tabFallback = pickFallbackTabPath(remainingTabs, nextMru)
          if (tabFallback) {
            void get().activateTab(tabFallback)
          } else {
            persistWorkspaceTabs(workspacePath, remainingTabs, null)
          }
        } else {
          persistWorkspaceTabs(workspacePath, remainingTabs, get().activeTabPath)
        }
      }
      await get().loadFileTree()
      if (res.data.failed.length) {
        const first = res.data.failed[0]
        set({ error: `${res.data.failed.length} 项移动失败（${first.path}: ${first.error}）` })
      } else if (res.data.moved.length) {
        get().showNotice(res.data.moved.length > 1
          ? `已移动 ${res.data.moved.length} 项到其他工作区`
          : `已移动到其他工作区：${res.data.moved[0].target}`)
      }
      return res.data
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `移动异常: ${msg}` })
      return null
    }
  },

  /**
   * 外部文件系统变更回调（资源管理器/其他程序在工作区里增删移动文件）。
   * 1. 静默重扫文件树（不打 isLoadingTree 骨架，避免外部频繁变更时树闪烁）
   * 2. 当前激活文件若在磁盘上消失 → 清空编辑器（无脏写回风险）
   * 3. 文件仍存在且 mtime 变了 → 未编辑的干净文本自动重载；dirty 文档不动
   *    （用户编辑中不覆盖，等切换/手动刷新时读盘）
   */
  handleExternalFsChanged: async (workspaceRoot: string) => {
    const normalize = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    const currentWorkspace = get().workspacePath
    if (!currentWorkspace || normalize(workspaceRoot) !== normalize(currentWorkspace)) return

    if (externalFsInFlight) {
      externalFsPendingWorkspace = workspaceRoot
      return
    }

    externalFsInFlight = true
    try {
      let targetRoot: string | null = workspaceRoot
      while (targetRoot) {
        externalFsPendingWorkspace = null
        const activeRoot = get().workspacePath
        if (!activeRoot || normalize(targetRoot) !== normalize(activeRoot)) break

        const res = await window.api.workbench.readTree(activeRoot, {
          includeHidden: get().showHiddenFiles
        })
        if (!res.success || !res.data || get().workspacePath !== activeRoot) break

        // 外部改动（终端、其他编辑器）同样会改变 Git 状态与索引基准
        void get().refreshGitStatus()
        void get().refreshGitBaseline()

        const previousTree = get().fileTree
        const { tree: nextTree, refreshPaths } = mergeExpandedLazyNodes(
          previousTree,
          res.data,
          get().expandedFolderIds
        )
        propagateRepoPatch({ fileTree: nextTree })
        for (const dirPath of refreshPaths) {
          void get().loadDirectoryChildren(dirPath)
        }

        // 外部增删改会让双链快照缓存作废重扫；随文件树一起静默刷新
        void get().loadWorkspaceLinks()

        const reconciled = await reconcileMindmaps(activeRoot, nextTree)
        if (get().workspacePath !== activeRoot) break

        await reconcileActiveFileWithTree(activeRoot, previousTree, nextTree, reconciled?.relinks ?? [])
        targetRoot = externalFsPendingWorkspace
      }
    } finally {
      externalFsInFlight = false
    }
  },

  searchFiles: (query: string) => {
    const { workspacePath } = get()
    set({ searchQuery: query })

    if (!workspacePath || !query.trim()) {
      if (searchTimer) clearTimeout(searchTimer)
      set({ isSearching: false, searchResults: [] })
      return
    }

    const seq = ++currentSearchSeq
    set({ isSearching: true })

    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(async () => {
      try {
        const res = await window.api.workbench.search(workspacePath, query.trim())
        if (seq !== currentSearchSeq) return // 已被后续请求替代
        if (res.success && res.data) {
          set({ searchResults: res.data, isSearching: false })
        } else {
          set({ searchResults: [], isSearching: false })
        }
      } catch (err) {
        if (seq !== currentSearchSeq) return
        console.error('[workbenchStore] searchFiles failed:', err)
        set({ searchResults: [], isSearching: false })
      }
    }, 300)
  },

  clearSearch: () => {
    if (searchTimer) clearTimeout(searchTimer)
    currentSearchSeq++
    set({ searchQuery: '', isSearching: false, searchResults: [] })
  },

  loadWorkspaceTags: async () => {
    const { workspacePath } = get()
    if (!workspacePath) {
      propagateRepoPatch({ workspaceTags: [] })
      return
    }
    try {
      const res = await window.api.workbench.getWorkspaceTags(workspacePath)
      if (res.success && res.data) {
        propagateRepoPatch({ workspaceTags: res.data })
      }
    } catch (err) {
      console.error('[workbenchStore] loadWorkspaceTags failed:', err)
    }
  },

  loadWorkspaceLinks: async () => {
    const { workspacePath } = get()
    if (!workspacePath) {
      propagateRepoPatch({ workspaceLinks: [] })
      return
    }
    try {
      const res = await window.api.workbench.getWorkspaceLinks(workspacePath)
      if (res.success && res.data && get().workspacePath === workspacePath) {
        propagateRepoPatch({ workspaceLinks: res.data })
      }
    } catch (err) {
      console.error('[workbenchStore] loadWorkspaceLinks failed:', err)
    }
  },

  setFileSort: (pref: WorkbenchSortPreference) => {
    set({ fileSort: pref })
    void storeSetPref('workbench_fileSort', pref)
  },

  setLeftPaneWidth: (width: number, persist = true) => {
    const state = get()
    const winW = isLegacy ? state.viewportWidth : (typeof window === 'undefined' ? 1400 : window.innerWidth)
    const minLeft = state.leftPaneMinWidth
    const hasRight = state.sidebarOpen && kbSidebarHasPanels(state)
    const dockVisible = state.kbSecondary.order.length > 0
    const dual = kbSecondaryExpanded(state)
    const rightReserve = hasRight
      ? (dual ? KB_DUAL_PANE_MIN : KB_PRIMARY_WIDTH_MIN + (dockVisible ? KB_DOCK_WIDTH : 0))
      : 0
    const splitters = hasRight ? 10 : 5
    const maxLeftAllowed = Math.max(minLeft, winW - WORKBENCH_MIN_EDITOR_WIDTH - rightReserve - splitters)
    const clamped = Math.round(Math.max(minLeft, Math.min(WORKBENCH_MAX_LEFT_WIDTH, Math.min(maxLeftAllowed, width))))
    set({ leftPaneWidth: clamped })
    if (persist) {
      void storeSetPref('workbench_leftPaneWidth', clamped)
    }
    return clamped
  },

  setLeftPaneMinWidth: (minWidth: number) => {
    const resolvedMin = Math.max(
      WORKBENCH_BASE_MIN_LEFT_WIDTH,
      Math.min(WORKBENCH_MAX_LEFT_WIDTH, Math.ceil(minWidth))
    )
    const state = get()
    if (state.leftPaneMinWidth === resolvedMin && state.leftPaneWidth >= resolvedMin) {
      return
    }
    const nextState: Partial<WorkbenchStoreState> = { leftPaneMinWidth: resolvedMin }
    if (state.leftPaneWidth < resolvedMin) {
      nextState.leftPaneWidth = resolvedMin
    }
    set(nextState)
    reconcileNarrow('resize')
  },

  setRightPaneWidth: (width: number, persist = true) => {
    const state = get()
    const dockVisible = state.kbSecondary.order.length > 0
    const dual = kbSecondaryExpanded(state)
    const layout = computeWorkbenchLayout({
      windowWidth: state.viewportWidth,
      isLeftCollapsed: state.isLeftCollapsed,
      leftPaneWidth: state.leftPaneWidth,
      leftPaneMinWidth: state.leftPaneMinWidth,
      sidebarVisible: state.sidebarOpen,
      dockVisible,
      secondaryExpanded: dual,
      rightPaneWidth: state.rightPaneWidth,
      kbPrimaryWidth: state.kbPrimaryWidth
    })
    const clamped = clampRightPaneWidth(
      width,
      state.viewportWidth,
      layout.effectiveLeftWidth,
      state.isLeftCollapsed,
      dual
    )
    set({ rightPaneWidth: clamped })
    if (persist) {
      void storeSetPref('workbench_rightPaneWidth', clamped)
    }
    return clamped
  },

  syncViewportWidth: (width: number) => {
    const nextWidth = Math.max(0, Math.round(width))
    if (get().viewportWidth !== nextWidth) {
      set({ viewportWidth: nextWidth })
    }
    reconcileNarrow('resize')
  },

  toggleLeftCollapse: () => {
    const state = get()
    const next = !state.isLeftCollapsed
    if (!isLegacy) {
      // 自由组合文件面板沿用自有窄态自动收起逻辑，仅保持原有单面板约束
      const nextState: Partial<WorkbenchStoreState> = { isLeftCollapsed: next }
      if (!next) {
        const winW = typeof window === 'undefined' ? 1400 : window.innerWidth
        const minLeft = state.leftPaneMinWidth
        const hasRight = state.sidebarOpen && kbSidebarHasPanels(state)
        const rightReserve = hasRight ? RIGHT_PANE_MIN : 0
        const maxLeftAllowed = Math.max(minLeft, winW - WORKBENCH_MIN_EDITOR_WIDTH - rightReserve - 10)
        const clampedLeft = Math.max(minLeft, Math.min(WORKBENCH_MAX_LEFT_WIDTH, Math.min(maxLeftAllowed, state.leftPaneWidth)))
        if (clampedLeft !== state.leftPaneWidth) {
          nextState.leftPaneWidth = clampedLeft
          void storeSetPref('workbench_leftPaneWidth', clampedLeft)
        }
      }
      set(nextState)
      void storeSetPref('workbench_isLeftCollapsed', next)
      return
    }

    set({
      isLeftCollapsed: next,
      leftAutoCollapsed: false
    })
    void storeSetPref('workbench_isLeftCollapsed', next)
    reconcileNarrow(next ? 'left-closed' : 'left-opened')
  },

  toggleMarginNotes: () => {
    set(state => ({ showMarginNotes: !state.showMarginNotes }))
  },

  setPendingMindmapSelection: (selection) => set({ pendingMindmapSelection: selection }),

  openConversationInAiSidebar: (platformId, url) => {
    // 面板只在 legacy（文档工作台）渲染；free 面板复用组件族时会取到本 store，
    // 必须拒绝路由——否则静默改写 legacy 面板清单且用户看不到任何落点。
    if (!isLegacy) return
    // 来源会话的平台由 URL 蕴含：路由落到该平台的 AI 实例（不存在则创建），
    // 主栏零打扰语义与「在侧边栏 AI 中提问」一致。
    const target = get().routeKbPanel('ai', { platform: platformId })
    if (!target) return
    set({ pendingConversationOpen: { platformId, url, token: Date.now(), target } })
  },

  toggleSidebar: (open) => {
    const next = typeof open === 'boolean' ? open : !get().sidebarOpen
    // 零实例时打开侧边栏需播种默认主栏面板（网页 AI），否则用户面对空白容器
    if (next && !get().kbPrimary.current && Object.keys(get().kbPanels).length === 0) {
      const fallbackPlatform = useAppStore.getState().models[0]?.id
      get().createKbPanel('ai', { platform: fallbackPlatform, place: 'primary' })
      set({ sidebarOpen: true })
      persistKbPanels(get, storeSetPref)
      reconcileNarrow('secondary-opened')
      return
    }
    set({ sidebarOpen: next })
    persistKbPanels(get, storeSetPref)
    reconcileNarrow(next ? 'secondary-opened' : 'secondary-closed')
  },

  // ── 面板实例操作（主/副双栏 redesign，路由矩阵见 dev-plan） ──

  createKbPanel: (kind, opts) => {
    if (!isLegacy) return null
    const state = get()
    // 全局查重：单例类型（浏览器/终端/导图）在任何路径都不可产生重复实例；
    // AI 面板不做同平台查重——平台是面板内可切换的会话身份而非实例身份，
    // 多开对照场景下出现同平台冗余实例是可接受的用户选择（可手动销毁）。
    // 命中时返回既有实例 id，不做位置变更（位置裁决归路由/切换调用方）。
    if (kind === 'browser' || kind === 'terminal' || kind === 'mindmap') {
      const existing = Object.values(state.kbPanels).find((p) => p.kind === kind)
      if (existing) return existing.id
    }
    const now = Date.now()
    const instance: KbPanelInstance = {
      id: `kbp-${now.toString(36)}-${(++kbPanelSeqCounter).toString(36)}`,
      kind,
      createdAt: now,
      lastActiveAt: now
    }
    if (kind === 'ai') {
      instance.platform = opts?.platform ?? useAppStore.getState().models[0]?.id
    }
    if (kind === 'agent') {
      instance.agentSessionKey = `kb-panel-${instance.id}`
    }
    const place = opts?.place ?? 'secondary'
    set((s) => {
      const next: Partial<WorkbenchStoreState> = {
        kbPanels: { ...s.kbPanels, [instance.id]: instance }
      }
      if (place === 'primary') {
        const positioned = positionAsPrimary(s, instance)
        next.kbPrimary = positioned.kbPrimary
        next.kbSecondary = positioned.kbSecondary
        next.sidebarOpen = true
      } else {
        // 副栏创建：激活之并展开副栏（路由/新建语义统一）
        const order = [...s.kbSecondary.order, instance.id]
        next.kbSecondary = { ...s.kbSecondary, order, activeId: instance.id, open: true }
        next.sidebarOpen = true
        next.secondaryAutoCollapsed = false
      }
      return next
    })
    persistKbPanels(get, storeSetPref)
    reconcileNarrow(place === 'secondary' ? 'secondary-opened' : 'resize')
    return instance.id
  },

  disposePanel: (panelId) => {
    if (!isLegacy) return
    const state = get()
    const panel = state.kbPanels[panelId]
    if (!panel) return
    // 销毁是显式动作而非 React 生命周期的副产品：先执行注册的清理器
    //（governor 注销/Agent 实例 store 清理/终端 PTY kill），再摘除引用。
    runKbPanelDisposer(panelId)
    set((s) => {
      const panels = { ...s.kbPanels }
      delete panels[panelId]
      const cache: Partial<Record<KbPanelKind, string>> = { ...s.kbPrimary.cache }
      for (const [kind, pid] of Object.entries(cache)) {
        if (pid === panelId) delete cache[kind as KbPanelKind]
      }
      const order = s.kbSecondary.order.filter((id) => id !== panelId)
      const activeId =
        s.kbSecondary.activeId === panelId ? order[order.length - 1] ?? null : s.kbSecondary.activeId
      const panelBrowser = { ...s.panelBrowser }
      delete panelBrowser[panelId]
      const panelTerminal = { ...s.panelTerminal }
      delete panelTerminal[panelId]
      return {
        kbPanels: panels,
        // 销毁主栏当前后从缓存递补最近活跃实例——主栏只要有可用面板就不停留空态
        kbPrimary: promoteLatestCacheEntry(
          {
            current: s.kbPrimary.current === panelId ? null : s.kbPrimary.current,
            cache
          },
          panels
        ),
        kbSecondary: { ...s.kbSecondary, order, activeId },
        panelBrowser,
        panelTerminal,
        focusFlash: s.focusFlash?.panelId === panelId ? null : s.focusFlash
      }
    })
    // 孤儿防护全量校验：每个实例必在 primary.current/cache/secondary.order 三者之一中可达，
    // 交换/收编/切换任何路径都不得产生无引用实例；发现即降级副栏尾部修复并告警。
    repairOrphanPanels(get, set)
    persistKbPanels(get, storeSetPref)
    reconcileNarrow('resize')
  },

  switchPrimaryType: (kind, opts) => {
    if (!isLegacy) return null
    const state = get()
    const currentId = state.kbPrimary.current
    const currentPanel = currentId ? state.kbPanels[currentId] : undefined
    if (currentPanel?.kind === kind) {
      // 已是目标类型：闪烁聚焦反馈即可（AI 平台粒度差异不强制新建）
      set({ focusFlash: { panelId: currentPanel.id, at: Date.now() } })
      return currentPanel.id
    }
    const cachedId = state.kbPrimary.cache[kind]
    const cachedPanel = cachedId ? state.kbPanels[cachedId] : undefined
    if (cachedPanel) {
      // 缓存命中：旧当前降级缓存（保活语义延续），恢复缓存实例为当前
      set((s) => {
        const base: WorkbenchStoreState = {
          ...s,
          kbPrimary: { ...s.kbPrimary, cache: { ...s.kbPrimary.cache } }
        }
        delete base.kbPrimary.cache[kind]
        const demoted = demotePrimaryToCache(base)
        demoted.kbPrimary.current = cachedPanel.id
        demoted.kbPrimary.cache[kind] = cachedPanel.id
        touchInstance(demoted, cachedPanel.id)
        return { kbPrimary: demoted.kbPrimary, kbSecondary: demoted.kbSecondary, kbPanels: demoted.kbPanels }
      })
      persistKbPanels(get, storeSetPref)
      set({ focusFlash: { panelId: cachedPanel.id, at: Date.now() } })
      return cachedPanel.id
    }
    // 未命中缓存 → 全局查重收编：AI 按平台、单例按类型、Agent 多实例按最近活跃。
    // 实例在副栏则收编升入主栏（AI 与单例同一套位置迁移语义，位置迁移非复制）。
    let adopted: KbPanelInstance | undefined
    if (kind === 'ai') {
      const platform = opts?.platform
      const pool = Object.values(state.kbPanels).filter(
        (p) => p.kind === 'ai' && (!platform || p.platform === platform) && state.kbSecondary.order.includes(p.id)
      )
      adopted = platform
        ? pool.find((p) => p.platform === platform)
        : pool.sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0]
    } else if (kind === 'agent') {
      adopted = Object.values(state.kbPanels)
        .filter((p) => p.kind === 'agent' && state.kbSecondary.order.includes(p.id))
        .sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0]
    } else {
      adopted = Object.values(state.kbPanels).find(
        (p) => p.kind === kind && state.kbSecondary.order.includes(p.id)
      )
    }
    if (adopted) {
      set((s) => {
        const positioned = positionAsPrimary(s, adopted as KbPanelInstance)
        touchInstance(positioned, (adopted as KbPanelInstance).id)
        return { kbPrimary: positioned.kbPrimary, kbSecondary: positioned.kbSecondary, kbPanels: positioned.kbPanels }
      })
      persistKbPanels(get, storeSetPref)
      reconcileNarrow('resize')
      set({ focusFlash: { panelId: adopted.id, at: Date.now() } })
      return adopted.id
    }
    // 都不存在：新建实例落主栏
    return get().createKbPanel(kind, { platform: opts?.platform, place: 'primary' })
  },

  activateSecondaryPanel: (panelId, opts) => {
    const state = get()
    if (!state.kbPanels[panelId] || !state.kbSecondary.order.includes(panelId)) return
    set((s) => ({
      kbSecondary: { ...s.kbSecondary, activeId: panelId, open: true },
      sidebarOpen: opts?.ensureSidebarVisible ? true : s.sidebarOpen,
      secondaryAutoCollapsed: false
    }))
    touchPanelRecord(get, set, panelId)
    persistKbPanels(get, storeSetPref)
    reconcileNarrow('secondary-opened')
  },

  toggleSecondaryOpen: (open) => {
    const next = typeof open === 'boolean' ? open : !get().kbSecondary.open
    set((s) => ({
      kbSecondary: { ...s.kbSecondary, open: next },
      secondaryAutoCollapsed: false
    }))
    persistKbPanels(get, storeSetPref)
    reconcileNarrow(next ? 'secondary-opened' : 'secondary-closed')
  },

  setKbPrimaryWidth: (width, persist = true) => {
    const clamped = Math.round(Math.min(KB_PRIMARY_WIDTH_MAX, Math.max(KB_PRIMARY_WIDTH_MIN, width)))
    set({ kbPrimaryWidth: clamped })
    if (persist) persistKbPanels(get, storeSetPref)
  },

  movePanelToPrimary: (panelId) => {
    if (!isLegacy) return
    const state = get()
    const panel = state.kbPanels[panelId]
    if (!panel || !state.kbSecondary.order.includes(panelId)) return
    const demotedId = state.kbPrimary.current
    // 交换语义（spec「双向保活」）：被换下的主栏面板补进 dock 原位——进缓存会让
    // 「移至主侧边栏」在用户视角变成单向吞并（demoted 面板从 dock 消失），违背菜单承诺
    const vacatedIndex = state.kbSecondary.order.indexOf(panelId)
    set((s) => {
      const positioned = positionAsPrimary(s, panel)
      touchInstance(positioned, panelId)
      if (demotedId && demotedId !== panelId && positioned.kbPanels[demotedId]) {
        // demoted 实例从缓存中取出（它不再是主栏轮换保活位），落到被移面板腾出的 dock 原位
        const cache = { ...positioned.kbPrimary.cache }
        for (const [kind, pid] of Object.entries(cache)) {
          if (pid === demotedId) delete cache[kind as KbPanelKind]
        }
        positioned.kbPrimary = { ...positioned.kbPrimary, cache }
        const order = positioned.kbSecondary.order.filter((id) => id !== demotedId)
        const insertAt = Math.min(Math.max(vacatedIndex, 0), order.length)
        order.splice(insertAt, 0, demotedId)
        positioned.kbSecondary = {
          ...positioned.kbSecondary,
          order,
          activeId: positioned.kbSecondary.activeId ?? demotedId
        }
      }
      return {
        kbPrimary: positioned.kbPrimary,
        kbSecondary: positioned.kbSecondary,
        kbPanels: positioned.kbPanels,
        // 交换不强制展开副栏：副栏折叠态下被降级实例进 dock（保持折叠），尊重用户的折叠意图
        focusFlash: demotedId ? { panelId: demotedId, at: Date.now() } : s.focusFlash
      }
    })
    persistKbPanels(get, storeSetPref)
    reconcileNarrow('resize')
  },


  movePanelToSecondary: (panelId) => {
    if (!isLegacy) return
    const state = get()
    const panel = state.kbPanels[panelId]
    if (!panel) return
    if (state.kbSecondary.order.includes(panelId)) {
      // 已在副栏：激活即可
      get().activateSecondaryPanel(panelId, { ensureSidebarVisible: true })
      return
    }
    const isCurrent = state.kbPrimary.current === panelId
    const inCache = Object.values(state.kbPrimary.cache).includes(panelId)
    if (!isCurrent && !inCache) return
    set((s) => {
      const cache = { ...s.kbPrimary.cache }
      for (const [kind, pid] of Object.entries(cache)) {
        if (pid === panelId) delete cache[kind as KbPanelKind]
      }
      const order = insertIntoSecondary(s.kbSecondary.order, panelId)
      const nextPrimary = promoteLatestCacheEntry(
        { current: isCurrent ? null : s.kbPrimary.current, cache },
        s.kbPanels
      )
      return {
        kbPrimary: nextPrimary,
        kbSecondary: { ...s.kbSecondary, order, activeId: panelId, open: true },
        sidebarOpen: true,
        secondaryAutoCollapsed: false
      }
    })
    touchPanelRecord(get, set, panelId)
    persistKbPanels(get, storeSetPref)
    reconcileNarrow('secondary-opened')
  },

  touchKbPanel: (panelId) => {
    touchPanelRecord(get, set, panelId)
  },

  setPanelPlatform: (panelId, platform) => {
    if (!isLegacy) return
    const panel = get().kbPanels[panelId]
    if (!panel || panel.kind !== 'ai' || panel.platform === platform) return
    set((s) => ({
      kbPanels: {
        ...s.kbPanels,
        [panelId]: { ...panel, platform, lastActiveAt: Date.now() }
      }
    }))
    persistKbPanels(get, storeSetPref)
  },

  routeKbPanel: (kind, opts) => {
    if (!isLegacy) return null
    const state = get()
    // 候选选择：AI 按平台；Agent 取最近活跃实例；单例取唯一实例。
    let candidate: KbPanelInstance | undefined
    if (kind === 'ai') {
      const pool = Object.values(state.kbPanels).filter(
        (p) => p.kind === 'ai' && p.id !== opts?.excludePanelId && (!opts?.platform || p.platform === opts.platform)
      )
      candidate = pool.sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0]
    } else if (kind === 'agent') {
      candidate = Object.values(state.kbPanels)
        .filter((p) => p.kind === 'agent')
        .sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0]
    } else {
      candidate = Object.values(state.kbPanels).find((p) => p.kind === kind)
    }
    const chatRoute = kind === 'ai' || kind === 'agent'
    if (candidate) {
      // 实例位置 × 路由落点矩阵
      if (state.kbPrimary.current === candidate.id) {
        // 主栏当前：flash 聚焦
        set({ focusFlash: { panelId: candidate.id, at: Date.now() } })
        if (!state.sidebarOpen) {
          set({ sidebarOpen: true })
          persistKbPanels(get, storeSetPref)
        }
        touchPanelRecord(get, set, candidate.id)
        return candidate.id
      }
      if (state.kbSecondary.order.includes(candidate.id)) {
        // 副栏（激活中/非激活/折叠 dock-only）：激活之并展开副栏
        set({ focusFlash: { panelId: candidate.id, at: Date.now() } })
        get().activateSecondaryPanel(candidate.id, { ensureSidebarVisible: true })
        return candidate.id
      }
      const inCache = Object.values(state.kbPrimary.cache).includes(candidate.id)
      if (inCache) {
        if (chatRoute) {
          // AI/Agent 路由：迁移到副栏并激活——零打扰/可见性/身份唯一三者同时成立
          set((s) => {
            const cache = { ...s.kbPrimary.cache }
            for (const [k, pid] of Object.entries(cache)) {
              if (pid === candidate!.id) delete cache[k as KbPanelKind]
            }
            const order = s.kbSecondary.order.includes(candidate!.id)
              ? s.kbSecondary.order
              : [...s.kbSecondary.order, candidate!.id]
            return {
              kbPrimary: { ...s.kbPrimary, cache },
              kbSecondary: { ...s.kbSecondary, order, activeId: candidate!.id, open: true },
              sidebarOpen: true,
              secondaryAutoCollapsed: false,
              focusFlash: { panelId: candidate!.id, at: Date.now() }
            }
          })
          touchPanelRecord(get, set, candidate.id)
          persistKbPanels(get, storeSetPref)
          reconcileNarrow('secondary-opened')
          return candidate.id
        }
        // 导图/浏览器显式唤起：切回主栏当前——有意的打扰，内容归属主栏时必须可见
        return get().switchPrimaryType(kind)
      }
    }
    // 无候选实例时的处理：
    // - AI 平台路由（opts.platform 存在）且已有 AI 实例：复用最近活跃实例就地切换平台（面板内多平台保活，实例与位置不变）；
    // - 否则副栏创建并激活。
    if (kind === 'ai' && opts?.platform) {
      const pool = Object.values(state.kbPanels).filter((p) => p.kind === 'ai' && p.id !== opts?.excludePanelId)
      const fallback = pool.sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0]
      if (fallback) {
        get().setPanelPlatform(fallback.id, opts.platform)
        return get().routeKbPanel(kind, { ...opts, platform: undefined })
      }
    }
    // 不存在：副栏创建并激活
    return get().createKbPanel(kind, { platform: opts?.platform, place: 'secondary' })
  },

  setPanelBrowser: (panelId, snapshot, persist = true) => {
    set((state) => ({ panelBrowser: { ...state.panelBrowser, [panelId]: snapshot } }))
    if (persist) persistKbPanelsDebounced(get, storeSetPref)
  },

  setPanelTerminal: (panelId, snapshot, persist = true) => {
    set((state) => ({ panelTerminal: { ...state.panelTerminal, [panelId]: snapshot } }))
    if (persist) persistKbPanelsDebounced(get, storeSetPref)
  },

  openExternalInBrowserSlot: (url) => {
    // 编辑区网页标签落地后：侧边栏装不下的外链统一兜底到编辑区新开网页标签，
    // 不再回退系统浏览器（自由组合文件面板与非 http(s) 网址仍返回 false 由调用方回退）。
    if (get().tryOpenInBrowserSlot(url)) return true
    if (!isLegacy) return false
    let href: string
    try {
      const parsed = new URL(url)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
      href = parsed.href
    } catch {
      return false
    }
    void get().openWebTab(href)
    return true
  },

  tryOpenInBrowserSlot: (url) => {
    if (!isLegacy) return false

    let href: string
    try {
      const parsed = new URL(url)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
      href = parsed.href
    } catch {
      return false
    }

    const panelId = get().ensureBrowserPanel()
    if (!panelId) {
      return false
    }

    const tab: KbBrowserTabSnapshot = {
      id: nextFreeId('tab'),
      url: href,
      title: '',
      isHibernated: false,
      hibernatedSnapshot: null
    }
    set((latest) => ({
      sidebarOpen: true,
      panelBrowser: {
        ...latest.panelBrowser,
        [panelId]: {
          tabs: [...(latest.panelBrowser[panelId]?.tabs ?? []), tab],
          activeTabId: tab.id
        }
      },
      focusFlash: { panelId, at: Date.now() }
    }))
    persistKbPanels(get, storeSetPref)
    return true
  },

  ensureBrowserPanel: () => {
    // 自由工作台文件面板复用同一 store 形状，但没有右侧面板容器；
    // 仅 legacy（文档工作台）实例提供面板创建。
    if (!isLegacy) return null
    // 已有浏览器单例：按位置矩阵激活/复用；否则创建
    return get().routeKbPanel('browser')
  },

  ensureTerminalPanel: () => {
    // 同 ensureBrowserPanel 的实例前提与位置矩阵语义；脚本运行编排经此落点
    if (!isLegacy) return null
    return get().routeKbPanel('terminal')
  },

  openWebTab: (url, options) => {
    // 仅 legacy（文档工作台）编辑区支持网页标签；自由组合文件面板返回 null
    if (!isLegacy) return null
    const trimmed = typeof url === 'string' ? url.trim() : ''
    const source = options?.source ?? 'user'
    const tabId = nextFreeId('webtab')
    const tabPath = webTabPathOf(tabId)
    const snapshot: KbBrowserTabSnapshot = {
      id: tabId,
      url: trimmed,
      title: '',
      isHibernated: false,
      hibernatedSnapshot: null
    }
    if (options?.seed?.title) snapshot.title = options.seed.title
    if (options?.seed?.favicon) snapshot.favicon = options.seed.favicon
    if (typeof options?.seed?.zoomFactor === 'number' && options.seed.zoomFactor !== 1) {
      snapshot.zoomFactor = options.seed.zoomFactor
    }
    const current = get()
    const baseTabs = current.openTabs
    const newItem: WorkbenchTabItem = { path: tabPath, isPinned: false, isPreview: false }
    let nextTabs: WorkbenchTabItem[]
    const insertTarget = options?.insertTarget
    const replacePath = insertTarget?.kind === 'replace' ? insertTarget.path : options?.replacePath
    if (replacePath && baseTabs.some((t) => t.path === replacePath && !t.isPinned)) {
      // 原位替换目标（新标签页空白页点「打开网页」的路径）
      nextTabs = baseTabs.map((t) => (t.path === replacePath ? newItem : t))
    } else if (insertTarget) {
      // 拖拽落位语义与文件拖入标签栏一致（applyOpenFileTabUpdate 同款 pinned 约束）：
      // before/after 锚定普通标签；锚是固定标签时落到固定区末尾；append 追加到普通区末尾
      if (insertTarget.kind === 'append') {
        nextTabs = orderPinnedTabs([...baseTabs, newItem])
      } else {
        const anchorIdx = baseTabs.findIndex((t) => t.path === insertTarget.path)
        if (anchorIdx === -1) {
          nextTabs = orderPinnedTabs([...baseTabs, newItem])
        } else {
          const anchor = baseTabs[anchorIdx]
          const insertIdx = anchor.isPinned
            ? baseTabs.filter((t) => t.isPinned).length
            : insertTarget.kind === 'before'
              ? anchorIdx
              : anchorIdx + 1
          const reordered = [...baseTabs]
          reordered.splice(insertIdx, 0, newItem)
          nextTabs = orderPinnedTabs(reordered)
        }
      }
    } else {
      const afterPath = options?.after ?? null
      const anchorIdx = afterPath
        ? baseTabs.findIndex((t) => t.path === afterPath)
        : current.activeTabPath
          ? baseTabs.findIndex((t) => t.path === current.activeTabPath)
          : -1
      if (anchorIdx >= 0 && !baseTabs[anchorIdx].isPinned) {
        nextTabs = [...baseTabs.slice(0, anchorIdx + 1), newItem, ...baseTabs.slice(anchorIdx + 1)]
      } else {
        nextTabs = orderPinnedTabs([...baseTabs, newItem])
      }
    }
    if (trimmed) {
      // 历史来源标注：agent 打开的网页不进用户历史（与槽位浏览器同一意图通道）
      markBrowserNavigation(EDITOR_BROWSER_PANE_KEY, tabId, source)
    }
    set((state) => ({
      editorWebTabs: { ...state.editorWebTabs, [tabId]: snapshot },
      openTabs: nextTabs,
      // 原位替换时顺带从 MRU 摘除被替换的新标签页路径
      mruTabOrder: replacePath
        ? [tabPath, ...state.mruTabOrder.filter((p) => p !== tabPath && p !== replacePath)]
        : [tabPath, ...state.mruTabOrder.filter((p) => p !== tabPath)]
    }))
    persistWorkspaceTabs(get().workspacePath, get().openTabs, get().activeTabPath)
    // 激活复用虚拟标签分支：同一次 set 写入 editorWebActiveId，清空文件态
    void get().activateTab(tabPath)
    return tabPath
  },

  updateEditorWebTab: (tabId, mutate) => {
    const current = get().editorWebTabs[tabId]
    if (!current) return
    const next = mutate(current)
    if (next === current) return
    set((state) => ({ editorWebTabs: { ...state.editorWebTabs, [tabId]: next } }))
    persistWorkspaceTabsDebounced()
  },

  setEditorWebLoading: (map) => {
    const prev = get().editorWebLoading
    const prevKeys = Object.keys(prev)
    const nextKeys = Object.keys(map)
    if (prevKeys.length === nextKeys.length && nextKeys.every((key) => prev[key])) return
    set({ editorWebLoading: map })
  },

  setEditorWebAudible: (map) => {
    const prev = get().editorWebAudible
    const prevKeys = Object.keys(prev)
    const nextKeys = Object.keys(map)
    if (prevKeys.length === nextKeys.length && nextKeys.every((key) => prev[key])) return
    set({ editorWebAudible: map })
  },

  consumeConversationOpen: (token) =>
    set((state) =>
      state.pendingConversationOpen?.token === token ? { pendingConversationOpen: null } : state
    ),

  setEditorMode: (mode: EditorMode) => {
    if (get().editorMode !== mode) {
      get().flushActiveEditorSync()
    }
    // 硬上限以上文档固定源码模式：富文本整篇导入会卡死，且标注也无法安全映射。
    const size = get().activeFileSize ?? 0
    if (mode === 'wysiwyg' && size > WYSIWYG_HARD_LIMIT_BYTES) {
      set({ editorMode: 'source' })
      void storeSetPref('workbench_editorMode', 'source')
      return
    }
    set({ editorMode: mode })
    const activePath = get().activeFilePath
    if (activePath) {
      const nextTabs = get().openTabs.map((t) =>
        t.path === activePath ? { ...t, editorMode: mode } : t
      )
      set({ openTabs: nextTabs })
      persistWorkspaceTabs(get().workspacePath, nextTabs, activePath)
    }
    void storeSetPref('workbench_editorMode', mode)
  },

  setContentWidth: (width: WorkbenchContentWidth) => {
    set({ contentWidth: width })
    void storeSetPref('workbench_contentWidth', width)
  },

  setImageBackgroundTheme: (theme: ImageBackgroundTheme) => {
    set({ imageBackgroundTheme: theme })
    void storeSetPref('workbench_imageBackgroundTheme', theme)
  },

  setMarkdownBackgroundTheme: (theme: ReaderBackgroundTheme) => {
    set({ markdownBackgroundTheme: theme })
    void storeSetPref('workbench_markdownBgTheme', theme)
  },

  setPdfBackgroundTheme: (theme: ReaderBackgroundTheme) => {
    set({ pdfBackgroundTheme: theme })
    void storeSetPref('workbench_pdfBgTheme', theme)
  },

  setDocxBackgroundTheme: (theme: ReaderBackgroundTheme) => {
    set({ docxBackgroundTheme: theme })
    void storeSetPref('workbench_docxBgTheme', theme)
  },

  setPptxBackgroundTheme: (theme: ReaderBackgroundTheme) => {
    set({ pptxBackgroundTheme: theme })
    void storeSetPref('workbench_pptxBgTheme', theme)
  },

  askAi: (text: string, actionType: WorkbenchAiAction, target?: string) => {
    const trimmed = text.trim()
    if (!trimmed) return

    let formattedPrompt = trimmed
    switch (actionType) {
      case 'explain':
        formattedPrompt = `请详细解释一下内容：\n\n"""\n${trimmed}\n"""`
        break
      case 'polish':
        formattedPrompt = `请对以下文本进行润色，优化行文逻辑：\n\n"""\n${trimmed}\n"""`
        break
      case 'summarize':
        formattedPrompt = `请提取并总结以下内容的关键要点：\n\n"""\n${trimmed}\n"""`
        break
      case 'ask':
      default:
        formattedPrompt = trimmed
        break
    }

    // 目标面板不是 AI 实例或不存在时，经面板路由矩阵定位 AI 实例
    //（主栏零打扰：命中主栏缓存实例迁移副栏激活）；缺省目标也走同一路由。
    let resolvedTarget = target
    const state = get()
    const targetPanel = resolvedTarget ? state.kbPanels[resolvedTarget] : undefined
    if (!targetPanel || targetPanel.kind !== 'ai' || !state.sidebarOpen) {
      resolvedTarget = get().routeKbPanel('ai') ?? undefined
      if (!resolvedTarget) return
    }

    // 通过 CustomEvent 通知 WorkbenchAiSidebar 注入文本；
    // 让出一个宏任务，等刚创建/切换的槽位实例挂载并绑定监听后再派发。
    window.setTimeout(() => {
      window.dispatchEvent(
        new CustomEvent('workbench:insert-prompt', {
          detail: { prompt: formattedPrompt, target: resolvedTarget }
        })
      )
    }, 0)
  },

  clearError: () => set({ error: null }),

  showNotice: (message) => {
    set({ notice: { message } })
    if (noticeTimer) clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => set({ notice: null }), 3000)
  },

  clearNotice: () => {
    if (noticeTimer) clearTimeout(noticeTimer)
    noticeTimer = null
    set({ notice: null })
  },

  setDraggingNodes: (nodes) => set({ draggingNodes: nodes }),

  confirmMindmapDeletions: async (targets) => {
    const { workspacePath } = get()
    set({ pendingMindmapDeletions: null })
    if (!workspacePath || !targets.length) return
    try {
      const index: Array<{ path: string; size?: number; mtime?: number }> = []
      collectFileIndex(get().fileTree, index)
      await window.api.workbench.reconcileMindmaps(workspacePath, index, {
        force: true,
        targets: targets.map(t => ({ conversationId: t.conversationId }))
      })
    } catch {
      // 删除失败保留现状，等下次对账再判
    }
  },

  refreshGitStatus: async (options) => {
    const { workspacePath } = get()
    const gl = gitLocks()
    if (!workspacePath) {
      gl.gitStatusPending = false
      set({ gitStatus: null, isGitLoading: false })
      return
    }
    // 已有请求在途时只记一次待刷新，等它结束后再取最新状态。
    // 文件监听、自动保存和聚焦会密集触发；若每个请求都排队，Git 读盘会持续数秒，
    // 刷新按钮看起来一直在转，结果也可能滞后。
    if (gl.gitStatusInFlight) {
      gl.gitStatusPending = true
      return
    }
    // 后台触发（保存、文件监听、聚焦）不切换加载态，避免图标反复闪；
    // 首次读取或用户手动刷新才显示 loading。
    const showLoading = options?.showLoading ?? !get().gitStatus
    if (showLoading) set({ isGitLoading: true })
    // 工作台未显示时不必读盘；重新可见时由聚焦事件补一次刷新
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      if (showLoading) set({ isGitLoading: false })
      return
    }

    // 主进程内部按工作区串行执行 Git 命令，这里只丢弃过期结果：
    // 连续触发时以最后一次请求为准，避免旧状态覆盖新状态。
    gl.gitStatusInFlight = true
    const seq = ++gitStatusSeq
    gl.lastGitRefreshAt = Date.now()
    try {
      do {
        gl.gitStatusPending = false
        gl.lastGitRefreshAt = Date.now()
        const res = await window.api.workbench.gitStatus(workspacePath)
        // 请求期间切换了工作区：丢弃过期结果，避免把上一个仓库的状态显示到新工作区
        if (get().workspacePath !== workspacePath || seq !== gitStatusSeq) break
        if (res.success && res.data) {
          propagateRepoPatch({ gitStatus: res.data })
        }
      } while (gl.gitStatusPending)
    } catch {
      // 读取失败保留上一次状态，只结束加载态
    } finally {
      gl.gitStatusInFlight = false
      if (get().workspacePath === workspacePath && seq === gitStatusSeq) {
        set({ isGitLoading: false })
      } else if (gl.gitStatusPending) {
        // 旧请求结束前新工作区的刷新被合并进来了，不能随旧请求一起丢掉
        gl.gitStatusPending = false
        void get().refreshGitStatus()
      }
    }
  },

  /**
   * 拉取当前活动文件的 Git Index 基准内容（支持 in-flight 合并与 knownBlobSha 短路）。
   * 仅保留单份缓存：非文本/未跟踪/超大/非仓库统一置空，
   * 切换工作区或文件后由 openFile / 清理逻辑重新触发。
   */
  refreshGitBaseline: async () => {
    const isTextCategory = (category: WorkbenchFileCategory | null): boolean =>
      category === 'markdown' || category === 'code' || category === 'text'

    const { workspacePath, activeFilePath, activeFileCategory } = get()
    if (!workspacePath || !activeFilePath || !isTextCategory(activeFileCategory)) {
      ++gitBaselineSeq
      gitBaselinePending = false
      set({
        gitBaselinePath: null,
        gitBaselineStatus: 'idle',
        gitBaselineSha: null,
        gitBaselineContent: null
      })
      return
    }

    if (gitBaselinePromise) {
      gitBaselinePending = true
      if (get().gitBaselinePath !== activeFilePath) {
        set({
          gitBaselinePath: activeFilePath,
          gitBaselineStatus: 'loading',
          gitBaselineSha: null,
          gitBaselineContent: null
        })
      }
      return gitBaselinePromise
    }

    const seq = ++gitBaselineSeq
    const run = (async () => {
      try {
        do {
          gitBaselinePending = false
          const state = get()
          const targetWorkspace = state.workspacePath
          const targetPath = state.activeFilePath
          const targetCategory = state.activeFileCategory
          if (!targetWorkspace || !targetPath || !isTextCategory(targetCategory)) {
            if (seq === gitBaselineSeq) {
              set({
                gitBaselinePath: null,
                gitBaselineStatus: 'idle',
                gitBaselineSha: null,
                gitBaselineContent: null
              })
            }
            break
          }

          const hasReusableCache =
            state.gitBaselinePath === targetPath &&
            !!state.gitBaselineSha &&
            ((state.gitBaselineStatus === 'ok' && typeof state.gitBaselineContent === 'string') ||
              state.gitBaselineStatus === 'binary' ||
              state.gitBaselineStatus === 'too-large')

          const knownBlobSha = hasReusableCache ? (state.gitBaselineSha ?? undefined) : undefined
          if (!hasReusableCache) {
            set({
              gitBaselineStatus: 'loading',
              gitBaselinePath: targetPath,
              gitBaselineSha: null,
              gitBaselineContent: null
            })
          }

          try {
            const res = await window.api.workbench.gitBaseline(targetWorkspace, targetPath, knownBlobSha)
            // 请求期间已切走工作区或文件：丢弃过期结果，若后续有 pending 会由循环补拉
            if (seq !== gitBaselineSeq || get().workspacePath !== targetWorkspace || get().activeFilePath !== targetPath) {
              continue
            }
            if (!res.success || !res.data) {
              set({ gitBaselinePath: targetPath, gitBaselineStatus: 'error', gitBaselineSha: null, gitBaselineContent: null })
              continue
            }
            const data = res.data
            if (data.status === 'unchanged') {
              // SHA 一致且本地仍持有有效基线：保持现有 gitBaselineContent / gitBaselineStatus / gitBaselineSha 不变
              continue
            }
            if (data.status === 'ok' && typeof data.content === 'string') {
              // 与磁盘保存内容一致归一化：基准 CRLF→LF，避免与编辑器文本产生纯换行差异
              const content = data.content.replace(/\r\n?/g, '\n')
              set({
                gitBaselinePath: targetPath,
                gitBaselineStatus: 'ok',
                gitBaselineSha: data.blobSha ?? null,
                gitBaselineContent: content
              })
            } else {
              set({
                gitBaselinePath: targetPath,
                gitBaselineStatus: data.status,
                gitBaselineSha: data.blobSha ?? null,
                gitBaselineContent: null
              })
            }
          } catch {
            if (seq === gitBaselineSeq && get().workspacePath === targetWorkspace && get().activeFilePath === targetPath) {
              set({ gitBaselinePath: targetPath, gitBaselineStatus: 'error', gitBaselineSha: null, gitBaselineContent: null })
            }
          }
        } while (gitBaselinePending)
      } finally {
        gitBaselinePromise = null
      }
    })()

    gitBaselinePromise = run
    return run
  },

  /**
   * 提交前先落盘当前编辑内容：否则自动保存会在提交后用旧内容覆盖，出现“提交了但文件又变脏”。
   * 只提交工作区范围，未暂存的改动会一并纳入，与界面上“全部改动”的表述一致。
   */
  gitCommit: async (title, body, allowLargeFiles) => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })
    try {
      get().flushActiveEditorSync()
      if (get().isDirty) {
        const saved = await get().saveActiveFile()
        if (!saved.saved) return { success: false, failure: 'failed', error: '当前文件保存失败，未提交' }
      }
      const res = await window.api.workbench.gitCommit(workspacePath, title, body, allowLargeFiles)
      const result = res.success && res.data ? res.data : { success: false, failure: 'failed' as const, error: res.error || '提交失败' }
      await get().refreshGitStatus()
      if (result.success) await get().refreshGitBaseline()
      if (result.success) {
        get().clearGitNotice()
      } else {
        get().setGitNotice({ tone: 'error', message: result.error || '提交失败' })
      }
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitPull: async () => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })
    try {
      const res = await window.api.workbench.gitPull(workspacePath)
      const result = res.success && res.data ? res.data : { success: false, failure: 'failed' as const, error: res.error || '拉取失败' }
      if (result.success) {
        // 远程改动可能重命名/删除了当前打开的文档，单次扫树后按磁盘状态对齐编辑器（不重复调 handleExternalFsChanged 二次扫盘）
        const previousTree = get().fileTree
        await get().loadFileTree({ skipGitStatus: true })
        await reconcileActiveFileWithTree(workspacePath, previousTree, get().fileTree, lastLoadTreeRelinks, { skipBaselineRefresh: true })
      }
      await get().refreshGitStatus()
      if (result.success) await get().refreshGitBaseline()
      get().setGitNotice(
        result.success
          ? { tone: 'success', message: result.hint ?? '已拉取远程改动' }
          : { tone: 'warning', message: result.hint ? `${result.error}：${result.hint}` : result.error || '拉取失败' }
      )
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitMergeUpstream: async () => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })
    try {
      const res = await window.api.workbench.gitMergeUpstream(workspacePath)
      const result = res.success && res.data ? res.data : { success: false, failure: 'failed' as const, error: res.error || '合并失败' }
      if (result.success) {
        const previousTree = get().fileTree
        await get().loadFileTree({ skipGitStatus: true })
        await reconcileActiveFileWithTree(workspacePath, previousTree, get().fileTree, lastLoadTreeRelinks, { skipBaselineRefresh: true })
      }
      await get().refreshGitStatus()
      if (result.success) await get().refreshGitBaseline()
      get().setGitNotice(
        result.success
          ? { tone: 'success', message: '已合并远程改动' }
          : { tone: 'warning', message: result.hint ? `${result.error}：${result.hint}` : result.error || '合并失败' }
      )
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitAbortMerge: async () => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    set({ isGitBusy: true })
    try {
      const res = await window.api.workbench.gitAbortMerge(workspacePath)
      const result = res.success && res.data ? res.data : { success: false, failure: 'failed' as const, error: res.error || '撤销失败' }
      if (result.success) {
        const previousTree = get().fileTree
        await get().loadFileTree({ skipGitStatus: true })
        await reconcileActiveFileWithTree(workspacePath, previousTree, get().fileTree, lastLoadTreeRelinks, { skipBaselineRefresh: true })
      }
      await get().refreshGitStatus()
      if (result.success) await get().refreshGitBaseline()
      get().setGitNotice(
        result.success
          ? { tone: 'info', message: '已撤销本次合并，文件回到操作前状态' }
          : { tone: 'error', message: result.error || '撤销失败' }
      )
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitPush: async (setUpstream) => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })
    try {
      get().flushActiveEditorSync()
      if (get().isDirty) {
        const saved = await get().saveActiveFile()
        if (!saved.saved) return { success: false, failure: 'failed', error: '当前文件保存失败，未推送' }
      }
      const res = await window.api.workbench.gitPush(workspacePath, setUpstream)
      const result = res.success && res.data ? res.data : { success: false, failure: 'failed' as const, error: res.error || '推送失败' }
      await get().refreshGitStatus()
      get().setGitNotice(
        result.success
          ? { tone: 'success', message: result.hint ?? '已推送到远程' }
          : { tone: 'warning', message: result.hint ? `${result.error}：${result.hint}` : result.error || '推送失败' }
      )
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitInit: async () => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    set({ isGitBusy: true })
    try {
      const res = await window.api.workbench.gitInit(workspacePath)
      const result = res.success && res.data ? res.data : { success: false, failure: 'failed' as const, error: res.error || '初始化失败' }
      await get().refreshGitStatus()
      if (result.success) {
        get().clearGitNotice()
      } else {
        get().setGitNotice({ tone: 'error', message: result.error || '初始化失败' })
      }
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitSetRemote: async (url, name) => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })
    try {
      const res = await window.api.workbench.gitSetRemote(workspacePath, url, name)
      const result = res.success && res.data ? res.data : { success: false, failure: 'failed' as const, error: res.error || '保存远程地址失败' }
      await get().refreshGitStatus()
      if (!result.success) {
        get().setGitNotice({ tone: 'error', message: result.error || '保存远程地址失败' })
      }
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitDiscardFile: async (change) => {
    const { workspacePath, activeFilePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })
    try {
      // 若当前编辑器正打开目标文件，先刷清编辑器增量缓冲并取消自动保存定时器，
      // 防止撤回磁盘内容后几百毫秒被残留的自动保存写回旧文本。
      if (activeFilePath === change.path) {
        get().flushActiveEditorSync()
        if (autoSaveTimer) {
          clearTimeout(autoSaveTimer)
          autoSaveTimer = null
        }
      }

      const res = await window.api.workbench.gitDiscardFile(workspacePath, change)
      const result =
        res.success && res.data
          ? res.data
          : { success: false, failure: 'failed' as const, error: res.error || '撤回修改失败' }

      if (!result.success) {
        get().setGitNotice({ tone: 'error', message: result.error || '撤回修改失败' })
        return result
      }

      await get().loadFileTree({ skipGitStatus: true })

      const currentActive = get().activeFilePath
      const reloadPath =
        currentActive === change.path
          ? change.path
          : change.oldPath && currentActive === change.oldPath
            ? change.oldPath
            : null

      if (reloadPath) {
        let reloaded = false
        try {
          const fileRes = await window.api.workbench.readFile(workspacePath, reloadPath)
          if (fileRes.success && fileRes.data) {
            set(buildActiveFilePayload(reloadPath, fileRes.data))
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('workbench:git-file-reloaded', { detail: { relativePath: reloadPath } })
              )
            }
            reloaded = true
          }
        } catch {
          reloaded = false
        }

        if (!reloaded) {
          if (change.oldPath && currentActive === change.path) {
            const opened = await get().openFile(change.oldPath)
            if (!opened) void storeDeletePref('workbench_lastActiveFilePath')
          } else {
            set({
              activeFilePath: null,
              activeTabPath: null,
              activeFileContent: '',
              activeFileCategory: null,
              activeFileDataUrl: null,
              activeFileUrl: null,
              activeFileMime: null,
              activeFileSize: null,
              activeFileOversized: false,
              isDirty: false,
              saveStatus: 'saved',
              lastSavedAt: null,
              conflictDiskContent: null
            })
            set({
              gitBaselinePath: null,
              gitBaselineStatus: 'idle',
              gitBaselineSha: null,
              gitBaselineContent: null
            })
            void storeDeletePref('workbench_lastActiveFilePath')
          }
        }
        await get().refreshGitBaseline()
      }

      await get().refreshGitStatus()
      get().setGitNotice({ tone: 'success', message: result.hint ?? '已撤回修改' })
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitTrashFile: async (relativePath) => {
    const {
      workspacePath,
      activeFilePath,
      activeFileContent,
      activeFileCategory,
      activeFileDataUrl,
      activeFileUrl,
      activeFileMime,
      activeFileSize,
      activeFileOversized,
      isDirty,
      saveStatus,
      conflictDiskContent,
      fileTree,
      fileSort
    } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })

    const hitsActive = activeFilePath === relativePath
    const nextFilePath = hitsActive && activeFilePath
      ? pickAdjacentFileInDirectory(flattenSortedFiles(fileTree, fileSort), activeFilePath, [relativePath])
      : null
    const activeSnapshot = {
      activeFilePath,
      activeFileContent,
      activeFileCategory,
      activeFileDataUrl,
      activeFileUrl,
      activeFileMime,
      activeFileSize,
      activeFileOversized,
      isDirty,
      saveStatus,
      conflictDiskContent
    }

    if (hitsActive) {
      get().flushActiveEditorSync()
      if (autoSaveTimer) {
        clearTimeout(autoSaveTimer)
        autoSaveTimer = null
      }
      set({
        activeFilePath: null,
        activeTabPath: null,
        activeFileContent: '',
        activeFileCategory: null,
        activeFileDataUrl: null,
        activeFileUrl: null,
        activeFileMime: null,
        activeFileSize: null,
        activeFileOversized: false,
        isDirty: false,
        saveStatus: 'saved',
        conflictDiskContent: null
      })
      set({
        gitBaselinePath: null,
        gitBaselineStatus: 'idle',
        gitBaselineSha: null,
        gitBaselineContent: null
      })
      void storeDeletePref('workbench_lastActiveFilePath')
    }

    try {
      const res = await window.api.workbench.gitTrashFile(workspacePath, relativePath)
      const result =
        res.success && res.data
          ? res.data
          : { success: false, failure: 'failed' as const, error: res.error || '移入回收站失败' }
      if (get().workspacePath !== workspacePath) return result

      if (!result.success) {
        if (hitsActive && !get().activeTabPath && !get().openingFilePath) {
          restoreActiveFileState(activeSnapshot)
        }
        get().setGitNotice({ tone: 'error', message: result.error || '移入回收站失败' })
        return result
      }

      const remainingTabs = get().openTabs.filter((t) => t.path !== relativePath)
      const nextMru = get().mruTabOrder.filter((p) => p !== relativePath)
      const nextClosed = get().closedTabHistory.filter((p) => p !== relativePath)
      set({
        openTabs: remainingTabs,
        mruTabOrder: nextMru,
        closedTabHistory: nextClosed
      })

      await get().loadFileTree({ skipGitStatus: true })
      await get().refreshGitStatus()
      await finishDeletedTabSelection(workspacePath, hitsActive, nextFilePath)
      get().setGitNotice({ tone: 'info', message: '已移至系统回收站' })
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (get().workspacePath === workspacePath && hitsActive && !get().activeTabPath && !get().openingFilePath) {
        restoreActiveFileState(activeSnapshot)
      }
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitIgnorePath: async (relativePath, mode) => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })
    try {
      const res = await window.api.workbench.gitIgnorePath(workspacePath, relativePath, mode)
      const result =
        res.success && res.data
          ? res.data
          : { success: false, failure: 'failed' as const, error: res.error || '更新忽略规则失败' }
      if (result.success) {
        await get().loadFileTree({ skipGitStatus: true })
        await get().refreshGitStatus()
        get().setGitNotice({ tone: 'success', message: result.hint ?? '已加入忽略规则' })
      } else {
        get().setGitNotice({ tone: 'error', message: result.error || '更新忽略规则失败' })
      }
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  setGitNotice: (notice) => {
    if (gitNoticeTimer) {
      clearTimeout(gitNoticeTimer)
      gitNoticeTimer = null
    }
    set({ gitNotice: notice })
    if (notice && (notice.tone === 'success' || notice.tone === 'info')) {
      gitNoticeTimer = setTimeout(() => {
        gitNoticeTimer = null
        set({ gitNotice: null })
      }, 2600)
    }
  },

  clearGitNotice: () => {
    if (gitNoticeTimer) {
      clearTimeout(gitNoticeTimer)
      gitNoticeTimer = null
    }
    set({ gitNotice: null })
  }
  }))

  storeBox.current = store

  // ---- 同 absPath 写租约接线：跟随活动文件 acquire/release/同步 ----
  {
    let leasedDocKey: string | null = null
    let unsubscribeLease: (() => void) | null = null

    const applyLeaseEntry = (
      entry: { ownerPaneId: string | null; revision: number; latestContent: string | null },
      docKey: string
    ): void => {
      const state = store.getState()
      if (!state.activeFilePath || !state.workspacePath) return
      if (normalizeDocKey(state.workspacePath, state.activeFilePath) !== docKey) return
      const owned = entry.ownerPaneId === paneId || entry.ownerPaneId === null
      const patch: Partial<WorkbenchStoreState> = {
        activeFileReadOnly: !owned,
        activeFileLeaseOwner: owned ? null : entry.ownerPaneId
      }
      // 只读跟随者同步 owner 发布的最新内存内容；owner 自身不回灌避免回声
      if (!owned && typeof entry.latestContent === 'string' && entry.latestContent !== state.activeFileContent) {
        patch.activeFileContent = entry.latestContent
        // 跟随者不持有编辑状态：内容跟随 owner，本地永不置脏
        patch.isDirty = false
        if (state.saveStatus !== 'conflict') patch.saveStatus = 'saved'
      }
      store.setState(patch)
    }

    store.subscribe((state, prevState) => {
      if (state.activeFilePath === prevState.activeFilePath && state.workspacePath === prevState.workspacePath) {
        return
      }
      // 旧租约释放与订阅摘除
      if (leasedDocKey) {
        releaseDocLease(leasedDocKey, paneId)
        unsubscribeLease?.()
        unsubscribeLease = null
        leasedDocKey = null
      }
      if (!state.activeFilePath || !state.workspacePath) {
        if (state.activeFileReadOnly || state.activeFileLeaseOwner) {
          store.setState({ activeFileReadOnly: false, activeFileLeaseOwner: null })
        }
        return
      }
      const docKey = normalizeDocKey(state.workspacePath, state.activeFilePath)
      leasedDocKey = docKey
      const { owned, ownerPaneId } = acquireDocLease(docKey, paneId)
      // follower 初始化必须用注册表内真实条目（含 owner 已发布的最新内存内容），
      // 用占位空条目会导致跟随者卡在磁盘旧内容直到 owner 下一次编辑。
      const liveEntry = getDocLease(docKey) ?? {
        ownerPaneId: owned ? paneId : ownerPaneId,
        revision: 0,
        latestContent: null
      }
      applyLeaseEntry(
        { ownerPaneId: liveEntry.ownerPaneId, revision: liveEntry.revision, latestContent: liveEntry.latestContent },
        docKey
      )
      unsubscribeLease = subscribeDocLease(docKey, (next) => applyLeaseEntry(next, docKey))
      // 活动文件流转后，把本 pane 已注册的 flusher 槽位重键到当前文档，
      // 保证跨面板 flushAll 永远命中正确的 `${paneId}::${absPath}` 键。
      const current = store.getState()
      unregisterPaneFlushers(paneId)
      if (current.markdownSyncFlusher) {
        registerMarkdownLikeFlusher(paneId, docKey, 'markdown', current.markdownSyncFlusher)
      }
      if (current.sourceSyncFlusher) {
        registerMarkdownLikeFlusher(paneId, docKey, 'source', current.sourceSyncFlusher)
      }
      if (current.htmlEditFlusher) {
        registerHtmlEditFlusher(paneId, docKey, current.htmlEditFlusher)
      }
      if (current.documentAnnotationFlusher) {
        registerAnnotationFlusher(paneId, docKey, current.documentAnnotationFlusher)
      }
    })

    void unsubscribeLease
  }

  return store
}

// ---------------------------------------------------------------------------
// pane 注册表与全局监听 Hub
// ---------------------------------------------------------------------------

// dev 下 vite HMR 任何上游失效都可能使本模块重新执行，模块级 Map 会随之分裂出
// 「幻影注册表」：组件经新代际 getOrCreate 写入的实例与编排（dispose/flushAll）
// 读取的旧代际实例失联，回写与清理全部失效（free 工作台 file 面板初始化/写回丢失
// 的直接根因）。经 globalThis 兜底共享注册表，确保跨代际命中同一批实例；
// 生产构建模块只执行一次，行为不变。
interface WorkbenchPaneRegistry {
  stores: Map<string, UseBoundStore<StoreApi<WorkbenchStore>>>
  hubListenersBound: boolean
}

const registryHost = globalThis as { __multichatWorkbenchPaneRegistry?: WorkbenchPaneRegistry }
if (!registryHost.__multichatWorkbenchPaneRegistry) {
  registryHost.__multichatWorkbenchPaneRegistry = {
    stores: new Map<string, UseBoundStore<StoreApi<WorkbenchStore>>>(),
    hubListenersBound: false
  }
}
const workbenchPaneStores = registryHost.__multichatWorkbenchPaneRegistry.stores

export function listWorkbenchPaneStores(): Array<{
  paneId: string
  api: UseBoundStore<StoreApi<WorkbenchStore>>
}> {
  return [...workbenchPaneStores.entries()].map(([paneId, api]) => ({ paneId, api }))
}

export function getWorkbenchPaneStore(paneId: string): UseBoundStore<StoreApi<WorkbenchStore>> | null {
  return workbenchPaneStores.get(paneId) ?? null
}

/**
 * 获取或创建自由工作台文件面板的 store 实例；重复调用幂等返回同一实例。
 */
export function getOrCreateFilePaneStore(paneId: string): UseBoundStore<StoreApi<WorkbenchStore>> {
  const existing = workbenchPaneStores.get(paneId)
  if (existing) return existing
  const api = createWorkbenchPaneStore(paneId, 'free')
  workbenchPaneStores.set(paneId, api)
  bindWorkbenchHubListeners()
  return api
}

function registerPaneStore(paneId: string, api: UseBoundStore<StoreApi<WorkbenchStore>>): void {
  workbenchPaneStores.set(paneId, api)
  bindWorkbenchHubListeners()
}

/**
 * 销毁文件面板：尽力冲刷编辑缓冲后摘除注册、释放租约与仓库引用。
 * 调用方（面板关闭流程）应在销毁前先完成确认与保存。
 */
export function disposeFilePaneStore(paneId: string): void {
  const api = workbenchPaneStores.get(paneId)
  if (!api) return
  const state = api.getState()
  try {
    state.flushActiveEditorSync()
  } catch {
    // 组件已卸载时 flusher 可能失效，不阻断销毁
  }
  unregisterPaneFlushers(paneId)
  releaseAllDocLeasesForPane(paneId)
  if (state.workspacePath) {
    // 面板直接销毁（未走 closePaneWorkspace）时也必须注销 owner 引用计数，
    // 否则主进程注册池泄漏该根目录的 watcher 与授权。
    void releaseWorkspaceOwnerAdapter(state.workspacePath, paneId)
    releaseWorkspaceRepo(state.workspacePath, paneId)
  }
  workbenchPaneStores.delete(paneId)
}

/**
 * 退出/关闭兜底：冲刷全部已注册文件面板的编辑缓冲并尽力落盘。
 * 仅覆盖自由工作台 pane：legacy 的精细流程（htmlEditLeaveGuard 等）由 App.tsx
 * 原有逻辑先行处理，避免重复保存。
 * 返回 false 表示至少一个面板落盘失败（调用方据此否决退出）。
 */
export async function flushAllWorkbenchPaneBuffers(): Promise<boolean> {
  let allSaved = true
  for (const { paneId, api } of listWorkbenchPaneStores()) {
    if (paneId === LEGACY_FILE_PANE_ID) continue
    const state = api.getState()
    try {
      state.flushActiveEditorSync()
    } catch {
      allSaved = false
      continue
    }
    if (state.htmlVisualEditing) continue
    try {
      const annotationFlush = await state.flushDocumentAnnotations()
      if (!annotationFlush.saved) {
        allSaved = false
        continue
      }
    } catch {
      allSaved = false
      continue
    }
    if (state.isDirty) {
      try {
        const saved = await api.getState().saveActiveFile()
        if (!saved.saved) allSaved = false
      } catch {
        allSaved = false
      }
    }
  }
  return allSaved
}

// ---- 全局监听 Hub：主进程 watcher 事件按 vault 匹配分发到各 pane ----
// 绑定标记与注册表同源跨代际共享：监听器闭包经 listWorkbenchPaneStores() 访问共享注册表，
// 旧代际闭包继续命中正确实例；若用模块级标记，模块重执行会叠加重复监听导致广播风暴。

function normalizeRootForCompare(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function bindWorkbenchHubListeners(): void {
  const registry = registryHost.__multichatWorkbenchPaneRegistry
  if (registry?.hubListenersBound) return
  if (registry) registry.hubListenersBound = true

  // 外部文件系统变更：主进程 watcher 去抖广播，按 vault 匹配各 pane 静默重扫
  window.api.workbench.onFsChanged((payload) => {
    const target = normalizeRootForCompare(payload.workspaceRoot)
    for (const { api } of listWorkbenchPaneStores()) {
      const wp = api.getState().workspacePath
      if (wp && normalizeRootForCompare(wp) === target) {
        void api.getState().handleExternalFsChanged(payload.workspaceRoot)
      }
    }
  })

  // 双链索引快照：消除过期 path 键（幽灵反链）的唯一通道，扇出到同 vault 全部 pane
  window.api.workbench.onLinksChanged((payload) => {
    const target = normalizeRootForCompare(payload.workspaceRoot)
    for (const { api } of listWorkbenchPaneStores()) {
      const wp = api.getState().workspacePath
      if (wp && normalizeRootForCompare(wp) === target) {
        api.setState({ workspaceLinks: payload.links })
      }
    }
  })

  // 聚焦 Git 刷新：仓库级锁天然同 vault 去重；legacy pane 保持仅在 workbench 模式刷新
  window.addEventListener('focus', () => {
    const productMode = useAppStore.getState().productMode
    for (const { paneId, api } of listWorkbenchPaneStores()) {
      const state = api.getState()
      const workspacePath = state.workspacePath
      if (!workspacePath) continue
      if (paneId === LEGACY_FILE_PANE_ID && productMode !== 'workbench') continue
      const repo = getWorkspaceRepo(workspacePath)
      const locks = repo?.locks ?? null
      if (!locks) {
        void state.refreshGitStatus()
        void state.refreshGitBaseline()
        continue
      }
      if (Date.now() - locks.lastGitRefreshAt >= 2500) {
        void state.refreshGitStatus()
        void state.refreshGitBaseline()
        continue
      }
      void window.api.workbench.gitRepoStamp(workspacePath)
        .then((res) => {
          if (!res.success || !res.data) return
          if (locks.lastGitRepoStamp === null) {
            locks.lastGitRepoStamp = res.data
            return
          }
          if (res.data !== locks.lastGitRepoStamp) {
            locks.lastGitRepoStamp = res.data
            const latest = api.getState()
            if (latest.workspacePath === workspacePath) {
              if (paneId !== LEGACY_FILE_PANE_ID || useAppStore.getState().productMode === 'workbench') {
                void latest.refreshGitStatus()
                void latest.refreshGitBaseline()
              }
            }
          }
        })
        .catch(() => undefined)
    }
  })
}

// ---------------------------------------------------------------------------
// legacy pane（旧三栏工作台）实例与 Context 感知的兼容导出
// ---------------------------------------------------------------------------

const legacyPaneStore = createWorkbenchPaneStore(LEGACY_FILE_PANE_ID, 'legacy')
registerPaneStore(LEGACY_FILE_PANE_ID, legacyPaneStore)
setLegacyWorkbenchStoreApi(legacyPaneStore)

/**
 * Context 感知的 workbench store hook：
 * - 位于 <WorkbenchFilePaneProvider> 内的组件自动路由到所属 pane 实例；
 * - 无 Context（旧三栏工作台及全局 UI）回退 legacy pane，行为与改造前完全一致。
 *
 * 静态方法（getState/setState/subscribe）固定指向 legacy pane：
 * 命令式调用不感知 React Context，组件内需按 pane 路由的命令式用法
 * 请改用 useWorkbenchPaneStoreApi()。
 */
const contextAwareUseWorkbenchStore = (<T>(selector: (state: WorkbenchStore) => T): T =>
  usePaneStoreSelector(selector)) as UseBoundStore<StoreApi<WorkbenchStore>>

Object.assign(contextAwareUseWorkbenchStore, {
  getState: legacyPaneStore.getState,
  setState: legacyPaneStore.setState,
  subscribe: legacyPaneStore.subscribe,
  getInitialState: legacyPaneStore.getInitialState,
  destroy: legacyPaneStore.destroy
})

export const useWorkbenchStore = contextAwareUseWorkbenchStore

// 开发态调试/验收钩子：vite 下裸 import() 会拿到幻影模块副本，
// CDP 行为验证必须经由应用真实加载路径暴露的同一实例。
// 自由工作台文件面板验收还需按 paneId 命中注册表真实实例（裸 import 的注册表是幻影副本），
// 因此一并在钩子上暴露 pane 注册表访问函数。
// import.meta.env.DEV 在生产构建被静态替换为 false，分支被 tree-shake 剔除。
if (import.meta.env.DEV && typeof window !== 'undefined') {
  const win = window as unknown as {
    __workbenchStore?: typeof useWorkbenchStore
    __workbenchPaneStores?: {
      get: typeof getWorkbenchPaneStore
      getOrCreate: typeof getOrCreateFilePaneStore
      dispose: typeof disposeFilePaneStore
      flushAll: typeof flushAllWorkbenchPaneBuffers
    }
  }
  win.__workbenchStore = useWorkbenchStore
  win.__workbenchPaneStores = {
    get: getWorkbenchPaneStore,
    getOrCreate: getOrCreateFilePaneStore,
    dispose: disposeFilePaneStore,
    flushAll: flushAllWorkbenchPaneBuffers
  }
}

// 窗口尺寸变化时只同步视口宽度并触发窄窗自适应协调（不覆盖用户持久化的 leftPaneWidth/rightPaneWidth）。
if (typeof window !== 'undefined') {
  let resizeRafId: number | null = null
  window.addEventListener('resize', () => {
    if (resizeRafId !== null) return
    resizeRafId = window.requestAnimationFrame(() => {
      resizeRafId = null
      useWorkbenchStore.getState().syncViewportWidth(window.innerWidth)
    })
  })
}
