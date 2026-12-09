// 自由工作台 zustand store：预设列表 + 当前活跃布局的运行态
// 设计来源：docs/workbench/free-workbench-design-and-dev-plan.md 2.1 / 8.1 / 第九章 Phase 1
//
// 关键约定：
// - `layout`/`panes`/`unifiedBarVisible` 为当前活跃布局的「实时编辑态」，
//   与预设列表中已保存的快照相互独立；「保存更新」将实时态覆写回预设，「还原」反向丢弃实时修改。
// - 预设与实时态均持久化（防抖写盘），重启后恢复上次的工作现场；
//   首次进入时若无任何预设，自动将已下线的 multi_ai 模式遗留槽位数据迁移为初始预设「多 AI 并排」。
// - paneId 全局唯一且稳定，是 <webview> 零重载渲染池的 React key，绝不复用。

import { create } from 'zustand'
import {
  FREE_MAX_PANES,
  type FreeAgentPaneState,
  type FreeAiPaneState,
  type FreeFilePaneState,
  type FreeLayoutNode,
  type FreeLayoutPreset,
  type FreeLayoutTemplate,
  type FreePaneState,
  type FreePaneType,
  type FreeWebPaneState,
  type FreeMindmapPaneState,
  type FreeTerminalPaneState,
  type FreeWebTab
} from '../../../shared/types/freeWorkbench'
import type { BrowserHistoryNavigationSource } from '../../../shared/types/browserHistory'
import {
  appendFullHeightColumn,
  collectPaneIds,
  countPanes,
  leaf,
  movePane,
  nextFreeId,
  removePane,
  resizeSplit,
  sanitizeLayout,
  splitNode,
  type LayoutEdge
} from '../../../shared/utils/freeLayout'
import { useAppStore } from './appStore'
import { registerFreePaneLiveApi } from './freeStoreBridge'
import { consumeGovernorHibernatedTab, dropGovernorHibernatedMark, planRestoreAdmission } from '../services/webviewResourceGovernor'
import { hostOfUrl } from '../../../shared/utils/webZoom'
import { markBrowserNavigation } from '../services/browserHistoryBridge'

const STORE_KEY_PRESETS = 'freeWorkbenchPresets'
const STORE_KEY_ACTIVE_PRESET = 'freeWorkbenchActivePresetId'
const STORE_KEY_LIVE = 'freeWorkbenchLive'
/** 用户已主动删除的内置预设 id 清单：删除的内置预设不再自动补回 */
const STORE_KEY_DELETED_BUILTINS = 'freeWorkbenchDeletedBuiltinPresetIds'
/** 浏览器面板搜索引擎偏好（全局共享，独立于布局预设持久化） */
const STORE_KEY_WEB_SEARCH_ENGINE = 'freeWorkbenchWebSearchEngine'
const PERSIST_DEBOUNCE_MS = 400

// ── 浏览器面板关闭栈（P0-7，运行态不持久化）──
// 自由面板按 paneId 分栈，容量 20；侧边槽位由 kbBrowserPanelStore 自带同构实现。
interface ClosedWebTabEntry {
  url: string
  title: string
  favicon?: string
  zoomFactor?: number
  audioMuted?: boolean
  index: number
  openerTabId?: string
}
const CLOSED_TAB_STACK_LIMIT = 20
const closedWebTabStacks = new Map<string, ClosedWebTabEntry[]>()

export function pushClosedWebTab(paneId: string, entry: ClosedWebTabEntry): void {
  const stack = closedWebTabStacks.get(paneId) ?? []
  stack.push(entry)
  while (stack.length > CLOSED_TAB_STACK_LIMIT) stack.shift()
  closedWebTabStacks.set(paneId, stack)
}

export function popClosedWebTab(paneId: string): ClosedWebTabEntry | null {
  const stack = closedWebTabStacks.get(paneId)
  if (!stack || !stack.length) return null
  return stack.pop() ?? null
}

/** openerTabId 是运行态字段（P0-4）：持久化前从 web 面板标签上剥离，重启后关闭回退自然失效 */
function stripRuntimeWebTabFields(panes: Record<string, FreePaneState>): Record<string, FreePaneState> {
  const next: Record<string, FreePaneState> = {}
  let changed = false
  for (const [paneId, pane] of Object.entries(panes)) {
    if (pane.type === 'web' && pane.tabs.some((t) => t.openerTabId !== undefined)) {
      next[paneId] = {
        ...pane,
        tabs: pane.tabs.map((t) => {
          if (t.openerTabId === undefined) return t
          const clone = { ...t }
          delete clone.openerTabId
          return clone
        })
      }
      changed = true
    } else {
      next[paneId] = pane
    }
  }
  return changed ? next : panes
}

function stripRuntimeWorkingState(state: FreeLayoutWorkingState): FreeLayoutWorkingState {
  return { ...state, panes: stripRuntimeWebTabFields(state.panes) }
}

export interface FreePaneDragState {
  paneId: string
  hitPaneId: string | null
  hitEdge: LayoutEdge | null
  /** 拖拽来源：主画布标题栏 / 布局管理浮层缩略块（浮层联动高亮用） */
  source: 'stage' | 'manager'
}

interface FreeLayoutWorkingState {
  layout: FreeLayoutNode
  panes: Record<string, FreePaneState>
  unifiedBarVisible: boolean
}

interface LiveSnapshot {
  presetId: string | null
  layout: FreeLayoutNode | null
  panes: Record<string, FreePaneState>
  unifiedBarVisible: boolean
  /** 各预设最近一次工作现场（自动保留，与预设基线分离） */
  presetWorkingStates?: Record<string, FreeLayoutWorkingState>
}

/** 关闭类操作的二次确认请求（运行态，复用 ConfirmModal 集中渲染） */
export interface FreeConfirmRequest {
  kind: 'closePane' | 'deletePreset' | 'changePaneType'
  id: string
  /** kind === 'changePaneType' 时的目标类型（更换类型确认后原位置换面板内容） */
  targetType?: Exclude<FreePaneType, 'empty'>
}

/** 退休面板（切出布局但未销毁）：15s 温存期内可零重载回切；超期由 Governor 休眠后摘除 */
export interface RetiredPaneEntry {
  pane: FreePaneState
  retiredAt: number
}

interface FreeWorkbenchStoreState {
  initialized: boolean
  presets: FreeLayoutPreset[]
  activePresetId: string | null
  /** 用户主动删除过的内置预设 id（持久化）：种子补齐时跳过，尊重用户删除意图 */
  deletedBuiltinPresetIds: string[]
  // 实时编辑态
  layout: FreeLayoutNode | null
  panes: Record<string, FreePaneState>
  unifiedBarVisible: boolean
  /** 每个预设各自的工作现场：切换布局时恢复，不要求用户先「保存更新」 */
  presetWorkingStates: Record<string, FreeLayoutWorkingState>
  /** 切出布局但仍在温存期的面板（运行态，不持久化；FreePanePool 隐藏层挂载保活） */
  retiredPanes: Record<string, RetiredPaneEntry>
  // 运行态（不持久化）
  maximizedPaneId: string | null
  activeFocusedPaneId: string | null
  hoveredPaneId: string | null
  dragState: FreePaneDragState | null
  isResizingSplit: boolean
  confirmRequest: FreeConfirmRequest | null
  // 底部统一发送栏运行态（2.5：折叠倒刘海/芯片勾选/注入高亮；草稿会话内保留不持久化）
  unifiedBarCollapsed: boolean
  syncExcludedPaneIds: string[]
  unifiedDraft: string
  flashUnifiedBar: boolean
  /** 预休眠还原的一次性门禁：集合内的 paneId 挂载后不得自动唤醒，必须等用户点击（7.1 恢复超配额还原） */
  forceSleepOncePaneIds: string[]

  init: () => Promise<void>

  createPresetFromTemplate: (
    name: string,
    template: FreeLayoutTemplate,
    showUnifiedBar: boolean
  ) => void
  renamePreset: (presetId: string, name: string) => void
  deletePreset: (presetId: string) => void
  switchPreset: (presetId: string) => void
  savePresetUpdate: () => void
  revertPreset: () => void
  setUnifiedBarVisible: (visible: boolean) => void
  /** 浏览器面板地址栏/起始页非 URL 输入的搜索引擎（'bing' 默认 / 'google'），全局持久化 */
  webSearchEngine: string
  setWebSearchEngine: (engine: string) => void

  addPane: (type: Exclude<FreePaneType, 'empty'>, preferredModelId?: string) => void
  /** 关闭面板；命中采集热区时先抢救脱钩再销毁（异步，UI 层通常无需 await） */
  closePane: (paneId: string) => Promise<void>
  initPaneType: (paneId: string, type: Exclude<FreePaneType, 'empty'>) => void
  /**
   * 非空面板的类型更换（右键菜单「更换类型」确认后的数据层落地）：
   * 原位替换为指定类型的新面板实例，pane.id 与布局拓扑保持不变。
   * 类型化 store 冲刷/热区抢救属 UI 编排职责，本动作只做状态置换；
   * 与 initPaneType 共用构造器，保证初始形态一致（含 vault 继承）。
   */
  changePaneType: (paneId: string, type: Exclude<FreePaneType, 'empty'>) => Promise<void>
  /** 切换 AI 模型；命中采集热区时先抢救脱钩再提交变更（异步） */
  setAiModel: (paneId: string, modelId: string) => Promise<void>
  setAiDraft: (paneId: string, draft: string) => void
  /** ai 面板休眠快照读写（hibernation 适配器唯一入口；null 表示苏醒/清除休眠态） */
  commitAiHibernatedSnapshot: (paneId: string, snapshot: { url: string; draft: string } | null) => void
  /** file/agent 面板实例的状态回写入口（vault/标签/会话绑定等，partial merge） */
  updateFilePane: (
    paneId: string,
    patch: Partial<Omit<FreeFilePaneState, 'id' | 'type'>>
  ) => void
  updateAgentPane: (
    paneId: string,
    patch: Partial<Omit<FreeAgentPaneState, 'id' | 'type'>>
  ) => void
  updateMindmapPane: (
    paneId: string,
    patch: Partial<Omit<FreeMindmapPaneState, 'id' | 'type'>>
  ) => void
  updateTerminalPane: (
    paneId: string,
    patch: Partial<Omit<FreeTerminalPaneState, 'id' | 'type'>>
  ) => void

  // ── web 面板多标签操作（web 面板领地最小新增；通用面板操作见上方） ──
  webAddTab: (
    paneId: string,
    url?: string,
    source?: BrowserHistoryNavigationSource,
    options?: { activate?: boolean; openerTabId?: string }
  ) => void
  webCloseTab: (paneId: string, tabId: string) => void
  webActivateTab: (paneId: string, tabId: string) => void
  webNavigateTab: (
    paneId: string,
    tabId: string,
    url: string,
    source?: BrowserHistoryNavigationSource
  ) => void
  webUpdateTabMeta: (
    paneId: string,
    tabId: string,
    meta: { url?: string; title?: string; favicon?: string | null }
  ) => void
  /** 页面缩放倍率（Chrome 阶梯档）；写入即按 commit 持久化链落盘 */
  webSetTabZoom: (paneId: string, tabId: string, zoomFactor: number) => void
  webSetTabHibernation: (
    paneId: string,
    tabId: string,
    hibernated: boolean,
    snapshot?: { url: string; scrollY?: number } | null
  ) => void
  /** 重新打开最近关闭的标签（面板级关闭栈，运行态不持久化，最多 20 条） */
  webReopenClosedTab: (paneId: string) => boolean
  /** 标签静音写入（随标签快照持久化，重启/LRU/休眠后仍生效） */
  webSetTabMuted: (paneId: string, tabId: string, muted: boolean) => void
  /** 标签拖动排序（P1-4）：把 tabId 移动到索引 toIndex（越界取边界） */
  webMoveTab: (paneId: string, tabId: string, toIndex: number) => void

  movePaneTo: (dragPaneId: string, targetPaneId: string, edge: LayoutEdge) => void
  resizeSplitRatio: (splitId: string, ratio: number) => void

  toggleMaximize: (paneId: string) => void
  clearMaximize: () => void
  setFocusedPane: (paneId: string | null) => void
  setHoveredPane: (paneId: string | null) => void
  setDragState: (drag: FreePaneDragState | null) => void
  setIsResizingSplit: (resizing: boolean) => void
  setConfirmRequest: (request: FreeConfirmRequest | null) => void

  // ── 底部统一发送栏（2.5） ──
  setUnifiedBarCollapsed: (collapsed: boolean) => void
  toggleSyncTarget: (paneId: string) => void
  setUnifiedDraft: (draft: string) => void
  setFlashUnifiedBar: (flash: boolean) => void

  /**
   * 退休池同步（7.1 切预设 15s LRU 卸载）。布局类切换（切预设/删除当前预设/还原历史布局）
   * 在提交新布局后调用，并传入切换前的 panes 快照——新离场面板入池温存，
   * 回归 live 布局的面板立即移出（React 实例不重挂载，webview 零重载）。
   * 显式 closePane/initPaneType 销毁的面板经遗忘清单排除，永不入池。
   */
  syncRetiredPool: (prevPanes: Record<string, FreePaneState>) => void
  /** 从退休池摘除面板（Governor 超期休眠完成后调用；返回被摘除的 pane 供外部清理） */
  dropRetiredPane: (paneId: string) => FreePaneState | null
  /**
   * 把历史会话还原为自由工作台布局（1.2）：
   * 按 models/slotUrls（或 urls）重建 ai 面板并排布局，URL 由 FreeAiPane 挂载后异步加载；
   * 同 paneId 已存在时复用原面板（free_workbench 历史续写不丢键）。
   * 返回 paneId → url 的加载清单，由调用方在渲染稳定后驱动 webview loadURL。
   */
  restoreLayoutFromHistory: (input: {
    modelIds: string[]
    urlsBySlot?: Record<number, string>
    urlsByKey?: Record<string, string>
    paneRoster?: Array<{ paneId: string; modelId: string }>
  }) => Record<string, string>
}

function createEmptyPane(id: string): FreePaneState {
  return { id, type: 'empty' }
}

function createAiPane(id: string, modelId: string): FreeAiPaneState {
  return { id, type: 'ai', modelId, draft: '', hibernatedSnapshot: null }
}

function createAgentPane(id: string, vaultPath: string | null): FreeAgentPaneState {
  return {
    id,
    type: 'agent',
    vaultPath,
    permissionMode: 'auto',
    activeDocContextEnabled: true,
    sessionId: null,
    draft: ''
  }
}

function createFilePane(id: string): FreeFilePaneState {
  return {
    id,
    type: 'file',
    vaultPath: null,
    sidebarOpen: false,
    collapsedDirs: {},
    tabs: [],
    activeTabPath: null,
    zoom: 100
  }
}

function createWebPane(id: string): FreeWebPaneState {
  const tabId = nextFreeId('tab')
  return {
    id,
    type: 'web',
    tabs: [{ id: tabId, url: '', title: '', isHibernated: false, hibernatedSnapshot: null }],
    activeTabId: tabId
  }
}

function createMindmapPane(id: string, vaultPath: string | null): FreeMindmapPaneState {
  return {
    id,
    type: 'mindmap',
    vaultPath,
    activeMindmapId: null,
    libraryOpen: true,
    libraryWidth: 260
  }
}

function createTerminalPane(id: string): FreeTerminalPaneState {
  const tabId = nextFreeId('term-tab')
  return {
    id,
    type: 'terminal',
    tabs: [{ id: tabId, shell: null, cwd: null }],
    activeTabId: tabId
  }
}

/** 新建 Agent 面板时继承当前布局已打开文件面板的工作区（无则回退 null，由 Phase 2 落定默认空间） */
export function findPreferredVaultPath(panes: Record<string, FreePaneState>): string | null {
  for (const pane of Object.values(panes)) {
    if (pane.type === 'file' && pane.vaultPath) return pane.vaultPath
  }
  return null
}

export function createPaneOfType(
  type: Exclude<FreePaneType, 'empty'>,
  panes: Record<string, FreePaneState>,
  preferredModelId?: string
): FreePaneState {
  const id = nextFreeId('pane')
  if (type === 'ai') return createAiPane(id, preferredModelId || fallbackModelId())
  if (type === 'agent') return createAgentPane(id, findPreferredVaultPath(panes))
  if (type === 'file') return createFilePane(id)
  if (type === 'mindmap') return createMindmapPane(id, findPreferredVaultPath(panes))
  if (type === 'terminal') return createTerminalPane(id)
  return createWebPane(id)
}

function fallbackModelId(): string {
  const models = useAppStore.getState().models
  const firstVisible = models.find((m) => !m.hidden && m.enabled)
  return (firstVisible || models[0])?.id || 'chatgpt'
}

function buildTemplateLayout(template: FreeLayoutTemplate): {
  layout: FreeLayoutNode
  panes: Record<string, FreePaneState>
} {
  const panes: Record<string, FreePaneState> = {}
  const makePane = (): string => {
    const pane = createEmptyPane(nextFreeId('pane'))
    panes[pane.id] = pane
    return pane.id
  }
  if (template === 'single') {
    return { layout: leaf(makePane()), panes }
  }
  if (template === 'two_cols') {
    return { layout: splitNode('row', 50, leaf(makePane()), leaf(makePane())), panes }
  }
  if (template === 'left_one_right_two') {
    const leftId = makePane()
    return {
      layout: splitNode(
        'row',
        50,
        leaf(leftId),
        splitNode('col', 50, leaf(makePane()), leaf(makePane()))
      ),
      panes
    }
  }
  // quad：与原型一致——row50( col50(p1,p3), col50(p2,p4) )，pane 按阅读顺序 TL/TR/BL/BR
  const p1 = makePane()
  const p2 = makePane()
  const p3 = makePane()
  const p4 = makePane()
  return {
    layout: splitNode(
      'row',
      50,
      splitNode('col', 50, leaf(p1), leaf(p3)),
      splitNode('col', 50, leaf(p2), leaf(p4))
    ),
    panes
  }
}

function cloneState<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** 冻结当前实时态，作为该预设下次切回时恢复的工作现场 */
function captureWorkingState(state: {
  layout: FreeLayoutNode | null
  panes: Record<string, FreePaneState>
  unifiedBarVisible: boolean
}): FreeLayoutWorkingState | null {
  if (!state.layout) return null
  return {
    layout: cloneState(state.layout),
    panes: cloneState(state.panes),
    unifiedBarVisible: state.unifiedBarVisible
  }
}

function normalizePresetWorkingStates(
  raw: unknown,
  presets: FreeLayoutPreset[]
): Record<string, FreeLayoutWorkingState> {
  if (!raw || typeof raw !== 'object') return {}
  const presetIds = new Set(presets.map((preset) => preset.id))
  const out: Record<string, FreeLayoutWorkingState> = {}
  for (const [presetId, value] of Object.entries(raw)) {
    if (!presetIds.has(presetId) || !value || typeof value !== 'object') continue
    const state = value as Partial<FreeLayoutWorkingState>
    const panes = state.panes
    if (!state.layout || !panes || typeof panes !== 'object') continue
    const layout = sanitizeLayout(state.layout, (paneId) => Boolean(panes[paneId]))
    if (!layout) continue
    out[presetId] = {
      layout,
      panes,
      unifiedBarVisible: state.unifiedBarVisible !== false
    }
  }
  return out
}

function resolvePresetWorkingState(
  preset: FreeLayoutPreset,
  workingStates: Record<string, FreeLayoutWorkingState>
): FreeLayoutWorkingState {
  return (
    workingStates[preset.id] ?? {
      layout: preset.layout,
      panes: preset.panes,
      unifiedBarVisible: preset.showUnifiedBar
    }
  )
}

/** 递归键序规范化：保证 dirty 对比不受对象键序影响 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(source).sort()) {
      out[key] = canonicalize(source[key])
    }
    return out
  }
  return value
}

/** 对比用快照：剔除易变的 draft/hibernatedSnapshot，其余结构字段全量参与 */
function snapshotForCompare(
  layout: FreeLayoutNode | null,
  panes: Record<string, FreePaneState>,
  unifiedBarVisible: boolean
): string {
  const strippedPanes: Record<string, unknown> = {}
  for (const [id, pane] of Object.entries(panes)) {
    if (pane.type === 'web') {
      // web 面板：标签的 url/title/休眠态均属浏览易变状态，不参与 dirty 判定；
      // 仅「有哪些标签、活跃是谁」这类结构信息影响预设脏标记
      strippedPanes[id] = {
        id: pane.id,
        type: pane.type,
        activeTabId: pane.activeTabId,
        tabs: pane.tabs.map((t) => ({ id: t.id }))
      }
      continue
    }
    const rest = { ...(pane as unknown as Record<string, unknown>) }
    delete rest.draft
    delete rest.hibernatedSnapshot
    strippedPanes[id] = rest
  }
  return JSON.stringify(canonicalize({ layout, panes: strippedPanes, unifiedBarVisible }))
}

/** 当前实时态相对已保存预设是否有未保存改动（2.1 保存更新/还原按钮的显隐依据） */
export function computePresetDirty(
  preset: FreeLayoutPreset | null | undefined,
  layout: FreeLayoutNode | null,
  panes: Record<string, FreePaneState>,
  unifiedBarVisible: boolean
): boolean {
  if (!preset) return false
  const saved = snapshotForCompare(preset.layout, preset.panes, preset.showUnifiedBar)
  return saved !== snapshotForCompare(layout, panes, unifiedBarVisible)
}

let persistTimer: ReturnType<typeof setTimeout> | null = null
let initPromise: Promise<void> | null = null

function schedulePersist(get: () => FreeWorkbenchStoreState): void {
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    persistTimer = null
    const state = get()
    if (!state.initialized || !window.api?.storeSet) return
    const presetWorkingStates = { ...state.presetWorkingStates }
    if (state.activePresetId && state.layout) {
      // 活跃布局的现场以实时态为准；其余布局保留各自最近一次切出时的快照。
      presetWorkingStates[state.activePresetId] = {
        layout: state.layout,
        panes: state.panes,
        unifiedBarVisible: state.unifiedBarVisible
      }
    }
    // 运行态字段剥离：openerTabId 不随持久化落盘（重启后关闭回退链自然失效）
    for (const [presetId, working] of Object.entries(presetWorkingStates)) {
      presetWorkingStates[presetId] = stripRuntimeWorkingState(working)
    }
    const live: LiveSnapshot = {
      presetId: state.activePresetId,
      layout: state.layout,
      panes: stripRuntimeWebTabFields(state.panes),
      unifiedBarVisible: state.unifiedBarVisible,
      presetWorkingStates
    }
    void window.api.storeSet(STORE_KEY_PRESETS, state.presets.map((preset) => ({
      ...preset,
      panes: stripRuntimeWebTabFields(preset.panes)
    })))
    void window.api.storeSet(STORE_KEY_ACTIVE_PRESET, state.activePresetId)
    void window.api.storeSet(STORE_KEY_LIVE, live)
    void window.api.storeSet(STORE_KEY_DELETED_BUILTINS, state.deletedBuiltinPresetIds)
  }, PERSIST_DEBOUNCE_MS)
}

// ── 内置布局预设（三条固定种子，见 docs/workbench/free-workbench-design-and-dev-plan.md 2.1） ──
// 1. 多 AI 并排：3 个 AI 面板并排 + 底部统一发送栏，承接已下线 multi_ai 模式的核心用法；
// 2. Agent 工作站：左本地 Agent、右上文件工作区、右下网页浏览，3 窗 Agent 协同流；
// 3. 调研工作台：四宫格 = 网页浏览 + 导图梳理 + 笔记摘录 + AI 解读，4 窗调研流。
export const BUILTIN_PRESET_IDS = {
  compare: 'builtin-compare',
  agent: 'builtin-agent',
  research: 'builtin-research'
} as const

type BuiltinPresetId = (typeof BUILTIN_PRESET_IDS)[keyof typeof BUILTIN_PRESET_IDS]

function buildAiCompareLayout(modelIds: string[]): {
  layout: FreeLayoutNode
  panes: Record<string, FreePaneState>
} {
  const panes: Record<string, FreePaneState> = {}
  const ids: string[] = []
  const count = Math.max(1, Math.min(FREE_MAX_PANES, modelIds.length))
  for (let i = 0; i < count; i += 1) {
    const pane = createAiPane(nextFreeId('pane'), modelIds[i])
    panes[pane.id] = pane
    ids.push(pane.id)
  }
  let layout: FreeLayoutNode
  if (count === 1) {
    layout = leaf(ids[0])
  } else if (count === 2) {
    layout = splitNode('row', 50, leaf(ids[0]), leaf(ids[1]))
  } else if (count === 3) {
    // 与原型三栏一致：root row 33.3 | 内部 row 50/50
    layout = splitNode('row', 33.3, leaf(ids[0]), splitNode('row', 50, leaf(ids[1]), leaf(ids[2])))
  } else {
    layout = splitNode(
      'row',
      50,
      splitNode('col', 50, leaf(ids[0]), leaf(ids[2])),
      splitNode('col', 50, leaf(ids[1]), leaf(ids[3]))
    )
  }
  return { layout, panes }
}

/** 历史兼容路径：读取已下线 multi_ai 模式遗留的 multiAiSlots + multiAiDisplayMode，转换为「多 AI 并排」的面板模型序列（保持用户槽位数） */
async function readMultiAiMigrationModelIds(): Promise<string[] | null> {
  try {
    const slotsRaw = (await window.api.storeGet('multiAiSlots')) as string[] | undefined
    const displayModeRaw = (await window.api.storeGet('multiAiDisplayMode')) as
      | 'one'
      | 'two'
      | 'three'
      | 'four'
      | undefined
    if (!Array.isArray(slotsRaw) || slotsRaw.length === 0) return null
    const knownIds = new Set(useAppStore.getState().models.map((m) => m.id))
    const validSlots = slotsRaw.filter((id) => typeof id === 'string' && id && knownIds.has(id))
    if (validSlots.length === 0) return null
    const displayMode = displayModeRaw || 'three'
    const wanted =
      displayMode === 'one' ? 1 : displayMode === 'two' ? 2 : displayMode === 'three' ? 3 : 4
    const count = Math.max(1, Math.min(FREE_MAX_PANES, wanted, validSlots.length))
    return validSlots.slice(0, count)
  } catch {
    return null
  }
}

/** 取前 n 个可见且启用的平台模型；不足时循环复用兜底，保证固定 3 窗 */
function pickDefaultModelIds(n: number): string[] {
  const models = useAppStore.getState().models
  const enabled = models.filter((m) => !m.hidden && m.enabled).map((m) => m.id)
  const pool = enabled.length > 0 ? enabled : [models[0]?.id || 'chatgpt']
  const out: string[] = []
  for (let i = 0; i < n; i += 1) {
    out.push(pool[i % pool.length])
  }
  return out
}

function buildBuiltinPreset(id: BuiltinPresetId, migrationModelIds?: string[] | null): FreeLayoutPreset {
  const now = Date.now()
  if (id === BUILTIN_PRESET_IDS.compare) {
    const modelIds =
      migrationModelIds && migrationModelIds.length > 0 ? migrationModelIds : pickDefaultModelIds(3)
    const built = buildAiCompareLayout(modelIds)
    return {
      id,
      name: '多 AI 并排',
      showUnifiedBar: true,
      layout: built.layout,
      panes: built.panes,
      updatedAt: now
    }
  }
  const panes: Record<string, FreePaneState> = {}
  const add = (pane: FreePaneState): string => {
    panes[pane.id] = pane
    return pane.id
  }
  if (id === BUILTIN_PRESET_IDS.agent) {
    // 左：本地 Agent（45%）；右上：文件工作区、右下：网页浏览（55%）
    const agentId = add(createAgentPane(nextFreeId('pane'), null))
    const fileId = add(createFilePane(nextFreeId('pane')))
    const webId = add(createWebPane(nextFreeId('pane')))
    return {
      id,
      name: 'Agent 工作站',
      showUnifiedBar: true,
      layout: splitNode(
        'row',
        45,
        leaf(agentId),
        splitNode('col', 50, leaf(fileId), leaf(webId))
      ),
      panes,
      updatedAt: now
    }
  }
  // research：四宫格——左上网页浏览、右上导图梳理、左下笔记摘录、右下 AI 解读
  const webId = add(createWebPane(nextFreeId('pane')))
  const mindmapId = add(createMindmapPane(nextFreeId('pane'), null))
  const fileId = add(createFilePane(nextFreeId('pane')))
  const aiId = add(createAiPane(nextFreeId('pane'), fallbackModelId()))
  return {
    id: BUILTIN_PRESET_IDS.research,
    name: '调研工作台',
    showUnifiedBar: true,
    layout: splitNode(
      'row',
      50,
      splitNode('col', 50, leaf(webId), leaf(fileId)),
      splitNode('col', 50, leaf(mindmapId), leaf(aiId))
    ),
    panes,
    updatedAt: now
  }
}

/**
 * 种子补齐缺失的内置预设（幂等、不动用户自定义预设）：
 * - 用户主动删除过的内置预设不补回；
 * - 若当前已存在一条「全部 ai 面板」的预设（如老版本迁移产物或用户自建），
 *   视为已承接「多 AI 并排」能力，跳过 builtin-compare 并记入删除清单，避免重复。
 */
async function seedBuiltinPresets(
  presets: FreeLayoutPreset[],
  deletedIds: string[]
): Promise<{ presets: FreeLayoutPreset[]; deletedIds: string[] }> {
  const orderedIds: BuiltinPresetId[] = [
    BUILTIN_PRESET_IDS.compare,
    BUILTIN_PRESET_IDS.agent,
    BUILTIN_PRESET_IDS.research
  ]
  const result = [...presets]
  const deleted = new Set(deletedIds)
  const hasAiOnlyPreset = result.some((p) =>
    Object.values(p.panes).length > 0 && Object.values(p.panes).every((pane) => pane.type === 'ai')
  )
  let migrationModelIds: string[] | null | undefined
  const seeds: FreeLayoutPreset[] = []
  for (const id of orderedIds) {
    if (result.some((p) => p.id === id) || deleted.has(id)) continue
    if (id === BUILTIN_PRESET_IDS.compare && hasAiOnlyPreset) {
      deleted.add(id)
      continue
    }
    if (id === BUILTIN_PRESET_IDS.compare && migrationModelIds === undefined) {
      migrationModelIds = await readMultiAiMigrationModelIds()
    }
    seeds.push(buildBuiltinPreset(id, id === BUILTIN_PRESET_IDS.compare ? migrationModelIds : null))
  }
  return { presets: [...seeds, ...result], deletedIds: [...deleted] }
}
function normalizePresets(raw: unknown): FreeLayoutPreset[] {
  if (!Array.isArray(raw)) return []
  const out: FreeLayoutPreset[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const preset = item as FreeLayoutPreset
    if (typeof preset.id !== 'string' || !preset.layout || !preset.panes) continue
    const layout = sanitizeLayout(preset.layout, (paneId) => Boolean(preset.panes[paneId]))
    if (!layout) continue
    out.push({
      ...preset,
      layout,
      showUnifiedBar: preset.showUnifiedBar !== false,
      updatedAt: typeof preset.updatedAt === 'number' ? preset.updatedAt : Date.now()
    })
  }
  return out
}

export const useFreeWorkbenchStore = create<FreeWorkbenchStoreState>()((set, get) => {
  /** 所有会改动持久化数据的 set 都经由本入口，统一调度防抖写盘 */
  const commit = (partial: Partial<FreeWorkbenchStoreState>): void => {
    set(partial)
    schedulePersist(get)
  }

  const clearPaneRuntimeRefs = (
    state: FreeWorkbenchStoreState,
    paneId: string
  ): Partial<FreeWorkbenchStoreState> => {
    const patch: Partial<FreeWorkbenchStoreState> = {}
    if (state.maximizedPaneId === paneId) patch.maximizedPaneId = null
    if (state.activeFocusedPaneId === paneId) patch.activeFocusedPaneId = null
    if (state.hoveredPaneId === paneId) patch.hoveredPaneId = null
    if (state.dragState?.paneId === paneId || state.dragState?.hitPaneId === paneId) {
      patch.dragState = null
    }
    return patch
  }

  return {
    initialized: false,
    presets: [],
    activePresetId: null,
    deletedBuiltinPresetIds: [],
    layout: null,
    panes: {},
    unifiedBarVisible: true,
    presetWorkingStates: {},
    retiredPanes: {},
    maximizedPaneId: null,
    activeFocusedPaneId: null,
    hoveredPaneId: null,
    dragState: null,
    isResizingSplit: false,
    confirmRequest: null,
    unifiedBarCollapsed: false,
    syncExcludedPaneIds: [],
    unifiedDraft: '',
    flashUnifiedBar: false,
    forceSleepOncePaneIds: [],
    webSearchEngine: 'bing',

    init: async () => {
      if (initPromise) return initPromise
      initPromise = (async () => {
        const [presetsRaw, activePresetRaw, liveRaw, searchEngineRaw, deletedBuiltinsRaw] =
          await Promise.all([
          window.api.storeGet(STORE_KEY_PRESETS),
          window.api.storeGet(STORE_KEY_ACTIVE_PRESET),
          window.api.storeGet(STORE_KEY_LIVE),
          window.api.storeGet(STORE_KEY_WEB_SEARCH_ENGINE),
          window.api.storeGet(STORE_KEY_DELETED_BUILTINS)
        ])

        let presets = normalizePresets(presetsRaw)
        let activePresetId = typeof activePresetRaw === 'string' ? activePresetRaw : null

        // 内置预设种子补齐：首次进入创建全部三条；老用户升级只补缺失项，
        // 主动删除过的内置预设不补回（deletedBuiltinPresetIds 跟踪）。
        const deletedIds = Array.isArray(deletedBuiltinsRaw)
          ? (deletedBuiltinsRaw as unknown[]).filter((id): id is string => typeof id === 'string')
          : []
        const seeded = await seedBuiltinPresets(presets, deletedIds)
        presets = seeded.presets
        const deletedBuiltinPresetIds = seeded.deletedIds

        // 兜底：存储损坏导致一个预设都没有时，仍保证有可用布局
        if (presets.length === 0) {
          const fallback = buildTemplateLayout('two_cols')
          const preset: FreeLayoutPreset = {
            id: nextFreeId('preset'),
            name: '自由布局',
            showUnifiedBar: true,
            layout: fallback.layout,
            panes: fallback.panes,
            updatedAt: Date.now()
          }
          presets = [preset]
        }
        if (!activePresetId || !presets.some((p) => p.id === activePresetId)) {
          activePresetId = presets[0].id
        }

        // 恢复实时编辑现场；现场缺失或结构损坏时回落到当前预设快照
        let liveLayout: FreeLayoutNode | null = null
        let livePanes: Record<string, FreePaneState> = {}
        let liveUnifiedBar = true
        const live = liveRaw as LiveSnapshot | undefined
        const presetWorkingStates = normalizePresetWorkingStates(
          live?.presetWorkingStates,
          presets
        )
        if (live && live.layout && live.panes && typeof live.panes === 'object') {
          const sanitized = sanitizeLayout(live.layout, (paneId) => Boolean(live.panes[paneId]))
          if (sanitized) {
            liveLayout = sanitized
            livePanes = live.panes
            liveUnifiedBar = live.unifiedBarVisible !== false
          }
        }
        if (!liveLayout) {
          const preset = presets.find((p) => p.id === activePresetId) || presets[0]
          liveLayout = cloneState(preset.layout)
          livePanes = cloneState(preset.panes)
          liveUnifiedBar = preset.showUnifiedBar
        }
        if (activePresetId && liveLayout) {
          // 活跃布局的持久化现场是唯一权威：旧版本没有 presetWorkingStates 时也借此补齐。
          presetWorkingStates[activePresetId] = {
            layout: liveLayout,
            panes: livePanes,
            unifiedBarVisible: liveUnifiedBar
          }
        }

        set({
          initialized: true,
          presets,
          activePresetId,
          deletedBuiltinPresetIds,
          layout: liveLayout,
          panes: livePanes,
          unifiedBarVisible: liveUnifiedBar,
          presetWorkingStates,
          webSearchEngine:
            typeof searchEngineRaw === 'string' && searchEngineRaw ? searchEngineRaw : 'bing'
        })
        schedulePersist(get)
      })().catch((err) => {
        console.error('[freeWorkbench] 初始化失败', err)
        initPromise = null
      })
      return initPromise
    },

    createPresetFromTemplate: (name, template, showUnifiedBar) => {
      const state = get()
      const prevPanes = state.panes
      const presetWorkingStates = { ...state.presetWorkingStates }
      if (state.activePresetId) {
        const current = captureWorkingState(state)
        if (current) presetWorkingStates[state.activePresetId] = current
      }
      const built = buildTemplateLayout(template)
      const preset: FreeLayoutPreset = {
        id: nextFreeId('preset'),
        name: name.trim() || `新布局 ${state.presets.length + 1}`,
        showUnifiedBar,
        layout: built.layout,
        panes: built.panes,
        updatedAt: Date.now()
      }
      presetWorkingStates[preset.id] = {
        layout: cloneState(built.layout),
        panes: cloneState(built.panes),
        unifiedBarVisible: showUnifiedBar
      }
      commit({
        presets: [preset, ...state.presets],
        activePresetId: preset.id,
        layout: cloneState(built.layout),
        panes: cloneState(built.panes),
        unifiedBarVisible: showUnifiedBar,
        presetWorkingStates,
        maximizedPaneId: null,
        activeFocusedPaneId: null,
        hoveredPaneId: null,
        dragState: null
      })
      // 布局整体替换：旧布局离场面板进入退休温存池
      get().syncRetiredPool(prevPanes)
    },

    renamePreset: (presetId, name) => {
      const trimmed = name.trim()
      if (!trimmed) return
      commit({
        presets: get().presets.map((p) =>
          p.id === presetId ? { ...p, name: trimmed, updatedAt: Date.now() } : p
        )
      })
    },

    deletePreset: (presetId) => {
      const state = get()
      if (state.presets.length <= 1) return
      const nextPresets = state.presets.filter((p) => p.id !== presetId)
      // 内置预设被主动删除后记入清单，种子补齐不再恢复
      const isBuiltin = (Object.values(BUILTIN_PRESET_IDS) as string[]).includes(presetId)
      const deletedBuiltinPresetIds =
        isBuiltin && !state.deletedBuiltinPresetIds.includes(presetId)
          ? [...state.deletedBuiltinPresetIds, presetId]
          : state.deletedBuiltinPresetIds
      const presetWorkingStates = { ...state.presetWorkingStates }
      delete presetWorkingStates[presetId]
      if (state.activePresetId !== presetId) {
        commit({ presets: nextPresets, deletedBuiltinPresetIds, presetWorkingStates })
        return
      }
      // 删除当前预设：落到剩余第一个预设自己的最近工作现场
      const prevPanes = state.panes
      const next = nextPresets[0]
      const target = resolvePresetWorkingState(next, presetWorkingStates)
      commit({
        presets: nextPresets,
        deletedBuiltinPresetIds,
        presetWorkingStates,
        activePresetId: next.id,
        layout: cloneState(target.layout),
        panes: cloneState(target.panes),
        unifiedBarVisible: target.unifiedBarVisible,
        maximizedPaneId: null,
        activeFocusedPaneId: null,
        hoveredPaneId: null,
        dragState: null
      })
      get().syncRetiredPool(prevPanes)
    },

    switchPreset: (presetId) => {
      const state = get()
      const preset = state.presets.find((p) => p.id === presetId)
      if (!preset) return
      // 点当前预设不应把实时现场重置回模板基线
      if (state.activePresetId === preset.id) return
      const presetWorkingStates = { ...state.presetWorkingStates }
      if (state.activePresetId) {
        const current = captureWorkingState(state)
        if (current) presetWorkingStates[state.activePresetId] = current
      }
      const target = resolvePresetWorkingState(preset, presetWorkingStates)
      const prevPanes = state.panes
      commit({
        activePresetId: preset.id,
        presetWorkingStates,
        layout: cloneState(target.layout),
        panes: cloneState(target.panes),
        unifiedBarVisible: target.unifiedBarVisible,
        maximizedPaneId: null,
        activeFocusedPaneId: null,
        hoveredPaneId: null,
        dragState: null
      })
      get().syncRetiredPool(prevPanes)
    },

    savePresetUpdate: () => {
      const state = get()
      const preset = state.presets.find((p) => p.id === state.activePresetId)
      if (!preset || !state.layout) return
      const current = captureWorkingState(state)
      commit({
        presets: state.presets.map((p) =>
          p.id === preset.id
            ? {
                ...p,
                layout: cloneState(state.layout!),
                panes: cloneState(state.panes),
                showUnifiedBar: state.unifiedBarVisible,
                updatedAt: Date.now()
              }
            : p
        ),
        ...(current
          ? { presetWorkingStates: { ...state.presetWorkingStates, [preset.id]: current } }
          : {})
      })
    },

    revertPreset: () => {
      const state = get()
      const preset = state.presets.find((p) => p.id === state.activePresetId)
      if (!preset) return
      const baseline: FreeLayoutWorkingState = {
        layout: cloneState(preset.layout),
        panes: cloneState(preset.panes),
        unifiedBarVisible: preset.showUnifiedBar
      }
      commit({
        layout: cloneState(baseline.layout),
        panes: cloneState(baseline.panes),
        unifiedBarVisible: baseline.unifiedBarVisible,
        presetWorkingStates: { ...state.presetWorkingStates, [preset.id]: baseline },
        maximizedPaneId: null,
        dragState: null
      })
    },

    setUnifiedBarVisible: (visible) => {
      commit({ unifiedBarVisible: visible })
    },

    setWebSearchEngine: (engine) => {
      if (!engine || engine === get().webSearchEngine) return
      set({ webSearchEngine: engine })
      void window.api.storeSet(STORE_KEY_WEB_SEARCH_ENGINE, engine)
    },

    addPane: (type, preferredModelId) => {
      const state = get()
      if (!state.layout) return
      if (countPanes(state.layout) >= FREE_MAX_PANES) return
      const pane = createPaneOfType(type, state.panes, preferredModelId)
      const nextPanes = { ...state.panes, [pane.id]: pane }
      commit({
        layout: appendFullHeightColumn(state.layout, pane.id),
        panes: nextPanes,
        activeFocusedPaneId: pane.id
      })
    },

    closePane: async (paneId) => {
      const state = get()
      if (!state.layout) return
      if (countPanes(state.layout) <= 1) return
      const pane = state.panes[paneId]
      // 数据层自救（3.2(2)）：store 级调用绕过 FreePaneHost 的 UI 守卫，
      // 热区面板被销毁前必须先抢救脱钩落盘；UI 确认流已有同等前置，此处幂等。
      if (pane?.type === 'ai' && useAppStore.getState().isFreePaneHot(paneId)) {
        await useAppStore.getState().detachFreePane(paneId).catch(() => undefined)
      }
      // 抢救期间布局可能已变化（如并发还原预设），重读校验
      const fresh = get()
      if (!fresh.layout) return
      if (countPanes(fresh.layout) <= 1) return
      const nextLayout = removePane(fresh.layout, paneId)
      if (!nextLayout || nextLayout === fresh.layout) return
      // 运行时键同步清理：web 面板全部标签的 LRU 打点与强休标记随实例消亡，
      // ai 面板的 paneId 级打点一并回收，防止 activeWebviewTimes/governorHibernatedTabs 只进不出
      const times = useAppStore.getState().activeWebviewTimes
      times.delete(paneId)
      const tabKeyPrefix = `${paneId}::`
      for (const key of times.keys()) {
        if (key.startsWith(tabKeyPrefix)) times.delete(key)
      }
      dropGovernorHibernatedMark(paneId)
      const nextPanes = { ...fresh.panes }
      delete nextPanes[paneId]
      commit({
        ...clearPaneRuntimeRefs(fresh, paneId),
        layout: nextLayout,
        panes: nextPanes,
        // 统一发送栏芯片排除清单按 paneId 记账：面板销毁后同步清理残留
        syncExcludedPaneIds: fresh.syncExcludedPaneIds.filter((id) => id !== paneId)
      })
    },

    initPaneType: (paneId, type) => {
      const state = get()
      const old = state.panes[paneId]
      if (!old || old.type !== 'empty') return
      let pane: FreePaneState
      if (type === 'ai') pane = { ...createAiPane(paneId, fallbackModelId()) }
      else if (type === 'agent') {
        pane = { ...createAgentPane(paneId, findPreferredVaultPath(state.panes)) }
      } else if (type === 'file') pane = { ...createFilePane(paneId) }
      else if (type === 'mindmap') pane = { ...createMindmapPane(paneId, findPreferredVaultPath(state.panes)) }
      else if (type === 'terminal') pane = { ...createTerminalPane(paneId) }
      else pane = { ...createWebPane(paneId) }
      commit({ panes: { ...state.panes, [paneId]: pane } })
    },

    changePaneType: async (paneId, type) => {
      const state = get()
      const old = state.panes[paneId]
      if (!old || old.type === 'empty' || old.type === type) return
      // 数据层自救（与 closePane/setAiModel 同一前置）：热区 ai 面板在内容置换前
      // 必须先抢救脱钩落盘，不能只靠 UI 守卫拦菜单点击路径。
      if (old.type === 'ai' && useAppStore.getState().isFreePaneHot(paneId)) {
        await useAppStore.getState().detachFreePane(paneId).catch(() => undefined)
      }
      // 抢救期间面板可能已被关闭/置换，重读校验
      const fresh = get()
      const freshOld = fresh.panes[paneId]
      if (!freshOld || freshOld.type === 'empty' || freshOld.type === type) return
      let pane: FreePaneState
      if (type === 'ai') pane = { ...createAiPane(paneId, fallbackModelId()) }
      else if (type === 'agent') {
        pane = { ...createAgentPane(paneId, findPreferredVaultPath(fresh.panes)) }
      } else if (type === 'file') pane = { ...createFilePane(paneId) }
      else if (type === 'mindmap') pane = { ...createMindmapPane(paneId, findPreferredVaultPath(fresh.panes)) }
      else if (type === 'terminal') pane = { ...createTerminalPane(paneId) }
      else pane = { ...createWebPane(paneId) }
      // 运行时引用随内容置换一并复位：最大化态不跨类型继承（最大化的是旧内容），
      // 焦点保留以便新面板立即接管键盘路由；统一发送排除清单按 paneId 记账——
      // 排除关系绑定的是旧 ai 面板实例，类型置换即实例消亡，残留记账会导致
      // 日后换回 ai 时被静默排除（与 closePane 的清理语义一致）。
      commit({
        panes: { ...fresh.panes, [paneId]: pane },
        ...(fresh.maximizedPaneId === paneId ? { maximizedPaneId: null } : {}),
        syncExcludedPaneIds: fresh.syncExcludedPaneIds.filter((id) => id !== paneId)
      })
    },

    setAiModel: async (paneId, modelId) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'ai' || pane.modelId === modelId) return
      // 数据层自救（3.2(2)）：切模型在 webview 内导航不换 webContentsId，
      // 热区面板必须先抢救脱钩落盘再放行变更，不能只靠 UI 守卫拦点击路径。
      if (useAppStore.getState().isFreePaneHot(paneId)) {
        await useAppStore.getState().detachFreePane(paneId).catch(() => undefined)
      }
      // 抢救期间面板可能已被关闭/重置，重读校验
      const fresh = get()
      const freshPane = fresh.panes[paneId]
      if (!freshPane || freshPane.type !== 'ai' || freshPane.modelId === modelId) return
      commit({ panes: { ...fresh.panes, [paneId]: { ...freshPane, modelId } } })
    },

    setAiDraft: (paneId, draft) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'ai' || pane.draft === draft) return
      commit({ panes: { ...state.panes, [paneId]: { ...pane, draft } } })
    },

    commitAiHibernatedSnapshot: (paneId, snapshot) => {
      const state = get()
      const pane = state.panes[paneId]
      const retiredEntry = state.retiredPanes[paneId]
      // live 面板与退休温存池中的面板都接收快照：
      // 退休面板在池内被 suspend 时不存在于 panes，但快照必须留存以便回切/重启后恢复
      const targetPane =
        pane && pane.type === 'ai'
          ? pane
          : retiredEntry?.pane.type === 'ai'
            ? retiredEntry.pane
            : null
      if (!targetPane) return
      const prev = targetPane.hibernatedSnapshot ?? null
      if (
        prev === snapshot ||
        (prev && snapshot && prev.url === snapshot.url && prev.draft === snapshot.draft)
      ) {
        return
      }
      // 苏醒（快照清除）即消费预休眠一次性门禁——此后重挂载恢复常规自动唤醒语义
      const consumedWake = prev !== null && snapshot === null
      if (pane && pane.type === 'ai') {
        commit({
          panes: { ...state.panes, [paneId]: { ...pane, hibernatedSnapshot: snapshot } },
          ...(consumedWake && state.forceSleepOncePaneIds.includes(paneId)
            ? { forceSleepOncePaneIds: state.forceSleepOncePaneIds.filter((id) => id !== paneId) }
            : {})
        })
        return
      }
      // 退休池条目为运行态：直接 set 不触发持久化调度（快照随温存实例存续，
      // 若面板回切布局，panes 会以温存池外最后一次提交的状态为准，快照在回切时另行合并）
      if (retiredEntry) {
        set({
          retiredPanes: {
            ...state.retiredPanes,
            [paneId]: { ...retiredEntry, pane: { ...targetPane, hibernatedSnapshot: snapshot } }
          }
        })
      }
    },

    updateFilePane: (paneId, patch) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'file' || Object.keys(patch).length === 0) return
      commit({ panes: { ...state.panes, [paneId]: { ...pane, ...patch } } })
    },

    updateAgentPane: (paneId, patch) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'agent' || Object.keys(patch).length === 0) return
      commit({ panes: { ...state.panes, [paneId]: { ...pane, ...patch } } })
    },

    updateMindmapPane: (paneId, patch) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'mindmap' || Object.keys(patch).length === 0) return
      commit({ panes: { ...state.panes, [paneId]: { ...pane, ...patch } } })
    },

    updateTerminalPane: (paneId, patch) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'terminal' || Object.keys(patch).length === 0) return
      commit({ panes: { ...state.panes, [paneId]: { ...pane, ...patch } } })
    },

    // ── web 面板多标签操作实现 ──────────────────────────────────────────
    webAddTab: (paneId, url, source = 'user', options) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'web') return
      // 插入位置（Chrome 对齐）：有来源标签时插在其右侧、同一来源已打开的
      // 连续子标签之后；无来源（Ctrl+T/加号/外部路由）追加到末尾。
      const openerTabId = typeof options?.openerTabId === 'string' ? options.openerTabId : undefined
      let insertIndex = pane.tabs.length
      if (openerTabId) {
        const openerIdx = pane.tabs.findIndex((t) => t.id === openerTabId)
        if (openerIdx >= 0) {
          insertIndex = openerIdx + 1
          while (insertIndex < pane.tabs.length && pane.tabs[insertIndex].openerTabId === openerTabId) {
            insertIndex += 1
          }
        }
      }
      const tab: FreeWebTab = {
        id: nextFreeId('tab'),
        url: typeof url === 'string' ? url.trim() : '',
        title: '',
        isHibernated: false,
        hibernatedSnapshot: null,
        ...(openerTabId ? { openerTabId } : {})
      }
      markBrowserNavigation(paneId, tab.id, source)
      const nextTabs = [...pane.tabs]
      nextTabs.splice(insertIndex, 0, tab)
      const activate = options?.activate !== false
      commit({
        panes: {
          ...state.panes,
          [paneId]: activate ? { ...pane, tabs: nextTabs, activeTabId: tab.id } : { ...pane, tabs: nextTabs }
        }
      })
    },

    webCloseTab: (paneId, tabId) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'web') return
      if (pane.tabs.length <= 1) return
      const index = pane.tabs.findIndex((t) => t.id === tabId)
      if (index < 0) return
      const closingTab = pane.tabs[index]
      // 关闭栈入栈（P0-7）：有网址的标签关闭即记录（含休眠标签），
      // 最多 20 条，先入栈的先出（恢复顺序与 Chrome 一致——后进先出）
      if (closingTab.url) {
        pushClosedWebTab(paneId, {
          url: closingTab.url,
          title: closingTab.title,
          favicon: closingTab.favicon,
          zoomFactor: closingTab.zoomFactor,
          audioMuted: closingTab.audioMuted,
          index,
          openerTabId: closingTab.openerTabId
        })
      }
      const nextTabs = pane.tabs.filter((t) => t.id !== tabId)
      let nextActive = pane.activeTabId
      if (pane.activeTabId === tabId) {
        // 关闭回退（Chrome 对齐）：由来源标签打开的标签关闭后回到来源；
        // 来源不在则沿用「优先右侧邻居，否则左侧」
        const openerAlive =
          closingTab.openerTabId && nextTabs.some((t) => t.id === closingTab.openerTabId)
        nextActive = openerAlive
          ? (closingTab.openerTabId as string)
          : (nextTabs[index] || nextTabs[index - 1] || nextTabs[0]).id
      }
      // 运行时键同步清理：实例消亡后 LRU 打点与 Governor 强休标记均无意义，
      // 只进不出会让这两个内存表随开关标签长期累积
      useAppStore.getState().activeWebviewTimes.delete(`${paneId}::${tabId}`)
      dropGovernorHibernatedMark(paneId, tabId)
      commit({
        panes: {
          ...state.panes,
          [paneId]: { ...pane, tabs: nextTabs, activeTabId: nextActive }
        }
      })
    },

    webActivateTab: (paneId, tabId) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'web' || pane.activeTabId === tabId) return
      if (!pane.tabs.some((t) => t.id === tabId)) return
      // LRU 活跃打点（Governor 配额裁决依据）
      useAppStore.getState().activeWebviewTimes.set(`${paneId}::${tabId}`, Date.now())
      // 用户显式激活即消费 Governor 强休标记：后续唤醒属用户意图，LRU 救援链放行
      consumeGovernorHibernatedTab(paneId, tabId)
      commit({ panes: { ...state.panes, [paneId]: { ...pane, activeTabId: tabId } } })
      // 激活冷标签/休眠标签会新增一枚活跃 webview，补一轮容量裁决，
      // 防止逐标签激活绕过硬上限（此前仅页面级批量唤醒才补裁决）
      void useAppStore.getState().enforceWebviewCapacity()
    },

    webNavigateTab: (paneId, tabId, url, source = 'user') => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'web') return
      const trimmed = url.trim()
      markBrowserNavigation(paneId, tabId, source)
      // 末标签复位起始页同样入关闭栈（P0-7）：URL 经 Ctrl+Shift+T 可找回
      if (trimmed === '') {
        const target = pane.tabs.find((t) => t.id === tabId)
        if (target?.url) {
          pushClosedWebTab(paneId, {
            url: target.url,
            title: target.title,
            favicon: target.favicon,
            zoomFactor: target.zoomFactor,
            audioMuted: target.audioMuted,
            index: pane.tabs.findIndex((t) => t.id === tabId),
            openerTabId: target.openerTabId
          })
        }
      }
      const nextTabs = pane.tabs.map((t) => {
        if (t.id !== tabId) return t
        const sameUrl = t.url === trimmed
        if (sameUrl && !t.isHibernated) return t
        // 显式导航即放弃休眠快照：用户主动输入新地址是明确的重新加载语义，
        // 滚动/页面快照不应再恢复（重挂载后直接按新 URL 常载即可）
        // 跨 host 导航重置缩放（对齐 Chrome 按站点记忆缩放的简化语义）；
        // 同 host（含回到起始页）保留用户当前缩放。
        const hostChanged =
          trimmed.length > 0 && hostOfUrl(trimmed) !== hostOfUrl(t.url)
        // 回到起始页（空地址）：清空标题与图标。起始页没有实体 webview，
        // 元数据回流通道无人覆写，不清空则标签条残留关闭前的名称和 favicon。
        const isResetToStart = trimmed.length === 0
        return {
          ...t,
          url: trimmed,
          isHibernated: false,
          hibernatedSnapshot: null,
          ...(isResetToStart ? { title: '', favicon: undefined } : {}),
          ...(hostChanged ? { zoomFactor: 1, favicon: undefined } : {})
        }
      })
      commit({ panes: { ...state.panes, [paneId]: { ...pane, tabs: nextTabs } } })
    },

    webReopenClosedTab: (paneId) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'web') return false
      const entry = popClosedWebTab(paneId)
      if (!entry) return false
      // 面板只剩一个起始页标签时直接在这个标签里导航（不另建标签）；
      // 休眠快照已随关闭失效，恢复后的标签从该网址重新开始
      const onlyStartTab = pane.tabs.length === 1 && !pane.tabs[0].url
      if (onlyStartTab) {
        const target = pane.tabs[0]
        markBrowserNavigation(paneId, target.id, 'user')
        commit({
          panes: {
            ...state.panes,
            [paneId]: {
              ...pane,
              tabs: [
                {
                  ...target,
                  url: entry.url,
                  title: entry.title,
                  favicon: entry.favicon,
                  zoomFactor: entry.zoomFactor,
                  audioMuted: entry.audioMuted,
                  isHibernated: false,
                  hibernatedSnapshot: null
                }
              ]
            }
          }
        })
        return true
      }
      // 在原位置恢复（超出范围取边界）并激活；来源标签仍在则延续 opener 关系
      const insertIndex = Math.max(0, Math.min(entry.index, pane.tabs.length))
      const tab: FreeWebTab = {
        id: nextFreeId('tab'),
        url: entry.url,
        title: entry.title,
        favicon: entry.favicon,
        zoomFactor: entry.zoomFactor,
        audioMuted: entry.audioMuted,
        isHibernated: false,
        hibernatedSnapshot: null,
        ...(entry.openerTabId && pane.tabs.some((t) => t.id === entry.openerTabId)
          ? { openerTabId: entry.openerTabId }
          : {})
      }
      markBrowserNavigation(paneId, tab.id, 'user')
      const nextTabs = [...pane.tabs]
      nextTabs.splice(insertIndex, 0, tab)
      commit({
        panes: {
          ...state.panes,
          [paneId]: { ...pane, tabs: nextTabs, activeTabId: tab.id }
        }
      })
      return true
    },

    webSetTabMuted: (paneId, tabId, muted) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'web') return
      let changed = false
      const nextTabs = pane.tabs.map((t) => {
        if (t.id !== tabId) return t
        if ((t.audioMuted === true) === muted) return t
        changed = true
        return { ...t, audioMuted: muted }
      })
      if (!changed) return
      commit({ panes: { ...state.panes, [paneId]: { ...pane, tabs: nextTabs } } })
    },

    webMoveTab: (paneId, tabId, toIndex) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'web') return
      const fromIndex = pane.tabs.findIndex((t) => t.id === tabId)
      if (fromIndex < 0) return
      const clamped = Math.max(0, Math.min(Math.trunc(toIndex), pane.tabs.length - 1))
      if (clamped === fromIndex) return
      const nextTabs = [...pane.tabs]
      const [moved] = nextTabs.splice(fromIndex, 1)
      nextTabs.splice(clamped, 0, moved)
      commit({ panes: { ...state.panes, [paneId]: { ...pane, tabs: nextTabs } } })
    },

    webUpdateTabMeta: (paneId, tabId, meta) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'web') return
      let changed = false
      const nextTabs = pane.tabs.map((t) => {
        if (t.id !== tabId) return t
        const url = typeof meta.url === 'string' ? meta.url : t.url
        const title = typeof meta.title === 'string' ? meta.title : t.title
        const favicon =
          meta.favicon === null
            ? undefined
            : typeof meta.favicon === 'string'
              ? meta.favicon
              : t.favicon
        // 重定向落定跨 host 同样重置缩放（与 webNavigateTab 语义一致）
        const hostChanged =
          typeof meta.url === 'string' &&
          meta.url !== t.url &&
          hostOfUrl(meta.url) !== hostOfUrl(t.url)
        const nextFavicon = hostChanged ? undefined : favicon
        if (url === t.url && title === t.title && nextFavicon === t.favicon && !hostChanged) {
          return t
        }
        changed = true
        return {
          ...t,
          url,
          title,
          favicon: nextFavicon,
          ...(hostChanged ? { zoomFactor: 1 } : {})
        }
      })
      if (!changed) return
      commit({ panes: { ...state.panes, [paneId]: { ...pane, tabs: nextTabs } } })
    },

    webSetTabZoom: (paneId, tabId, zoomFactor) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'web') return
      let changed = false
      const nextTabs = pane.tabs.map((t) => {
        if (t.id !== tabId) return t
        if ((t.zoomFactor ?? 1) === zoomFactor) return t
        changed = true
        return { ...t, zoomFactor }
      })
      if (!changed) return
      commit({ panes: { ...state.panes, [paneId]: { ...pane, tabs: nextTabs } } })
    },

    webSetTabHibernation: (paneId, tabId, hibernated, snapshot) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'web') return
      const nextTabs = pane.tabs.map((t) => {
        if (t.id !== tabId) return t
        const nextSnapshot =
          snapshot === undefined ? (t.hibernatedSnapshot ?? null) : snapshot
        return { ...t, isHibernated: hibernated, hibernatedSnapshot: nextSnapshot }
      })
      commit({ panes: { ...state.panes, [paneId]: { ...pane, tabs: nextTabs } } })
    },

    movePaneTo: (dragPaneId, targetPaneId, edge) => {
      const state = get()
      if (!state.layout) return
      const nextLayout = movePane(state.layout, dragPaneId, targetPaneId, edge)
      if (!nextLayout || nextLayout === state.layout) return
      commit({ layout: nextLayout })
    },

    resizeSplitRatio: (splitId, ratio) => {
      const state = get()
      if (!state.layout) return
      const nextLayout = resizeSplit(state.layout, splitId, ratio)
      if (!nextLayout || nextLayout === state.layout) return
      commit({ layout: nextLayout })
    },

    toggleMaximize: (paneId) => {
      const state = get()
      if (!state.panes[paneId]) return
      set({ maximizedPaneId: state.maximizedPaneId === paneId ? null : paneId })
    },

    clearMaximize: () => {
      if (get().maximizedPaneId) set({ maximizedPaneId: null })
    },

    setFocusedPane: (paneId) => {
      // 焦点即活跃（Governor LRU 裁决依据）；null 表示无焦点面板，不打点
      if (paneId) useAppStore.getState().activeWebviewTimes.set(paneId, Date.now())
      if (get().activeFocusedPaneId !== paneId) set({ activeFocusedPaneId: paneId })
    },

    setHoveredPane: (paneId) => {
      if (get().hoveredPaneId !== paneId) set({ hoveredPaneId: paneId })
    },

    setDragState: (drag) => {
      set({ dragState: drag })
    },

    setIsResizingSplit: (resizing) => {
      if (get().isResizingSplit !== resizing) set({ isResizingSplit: resizing })
    },

    setConfirmRequest: (request) => {
      set({ confirmRequest: request })
    },

    // ── 底部统一发送栏实现 ─────────────────────────────────────────────
    setUnifiedBarCollapsed: (collapsed) => {
      if (get().unifiedBarCollapsed !== collapsed) set({ unifiedBarCollapsed: collapsed })
    },

    toggleSyncTarget: (paneId) => {
      const state = get()
      const pane = state.panes[paneId]
      if (!pane || pane.type !== 'ai') return
      const aiIds = selectOrderedPanes(state)
        .filter((p) => p.type === 'ai')
        .map((p) => p.id)
      const excluded = new Set(state.syncExcludedPaneIds.filter((id) => aiIds.includes(id)))
      const isSelected = !excluded.has(paneId)
      const activeCount = aiIds.filter((id) => !excluded.has(id)).length
      // 强制最少保留 2 个选中：减到 2 时再点取消无效（2.5）
      if (isSelected && activeCount <= 2) return
      if (isSelected) excluded.add(paneId)
      else excluded.delete(paneId)
      set({ syncExcludedPaneIds: [...excluded] })
    },

    setUnifiedDraft: (draft) => {
      if (get().unifiedDraft !== draft) set({ unifiedDraft: draft })
    },

    setFlashUnifiedBar: (flash) => {
      if (get().flashUnifiedBar !== flash) set({ flashUnifiedBar: flash })
    },

    syncRetiredPool: (prevPanes) => {
      const state = get()
      const liveIds = new Set(collectPaneIds(state.layout))
      const nextRetired: Record<string, RetiredPaneEntry> = {}
      let changed = false
      // 回切合并：温存期内被 suspend 的快照若在池条目更新而 panes 快照未同步
      // （回切时刻 panes 是预设克隆），把退休期快照合并回 live panes，保证
      // 已休眠面板回切后以预休眠态呈现而非重载主页。
      const panesPatch: Record<string, FreePaneState> = {}
      let panesChanged = false
      // 仍在温存期内的面板：未回归 live 布局则继续保留；已回归则移出（复用实例）
      for (const [id, entry] of Object.entries(state.retiredPanes)) {
        if (liveIds.has(id)) {
          changed = true
          const livePane = state.panes[id]
          if (
            livePane?.type === 'ai' &&
            entry.pane.type === 'ai' &&
            entry.pane.hibernatedSnapshot &&
            !livePane.hibernatedSnapshot
          ) {
            panesPatch[id] = { ...livePane, hibernatedSnapshot: entry.pane.hibernatedSnapshot }
            panesChanged = true
          }
          continue
        }
        nextRetired[id] = entry
      }
      // 上一轮布局中存在、本轮消失的面板进入温存池（closePane 已先从 panes 抹除键，
      // 天然不会出现在 prevPanes 里，无需额外排除）；只温存 ai/web 两类 webview 面板。
      for (const [id, pane] of Object.entries(prevPanes)) {
        if (liveIds.has(id) || nextRetired[id]) continue
        if (pane.type !== 'ai' && pane.type !== 'web') continue
        nextRetired[id] = { pane, retiredAt: Date.now() }
        changed = true
      }
      if (changed || Object.keys(nextRetired).length !== Object.keys(state.retiredPanes).length) {
        set({
          retiredPanes: nextRetired,
          ...(panesChanged ? { panes: { ...state.panes, ...panesPatch } } : {})
        })
      } else if (panesChanged) {
        set({ panes: { ...state.panes, ...panesPatch } })
      }
    },

    dropRetiredPane: (paneId) => {
      const state = get()
      const entry = state.retiredPanes[paneId]
      if (!entry) return null
      // 与 closePane 同语义：退休面板超期真卸载后实例不复存在，运行时键同步回收
      const times = useAppStore.getState().activeWebviewTimes
      times.delete(paneId)
      const tabKeyPrefix = `${paneId}::`
      for (const key of times.keys()) {
        if (key.startsWith(tabKeyPrefix)) times.delete(key)
      }
      dropGovernorHibernatedMark(paneId)
      const next = { ...state.retiredPanes }
      delete next[paneId]
      set({ retiredPanes: next })
      return entry.pane
    },

    restoreLayoutFromHistory: ({ modelIds, urlsBySlot, urlsByKey, paneRoster }) => {
      const state = get()
      const entries: Array<{ paneId: string; modelId: string }> = []
      const usedPaneIds = new Set<string>()
      const knownModelIds = new Set(useAppStore.getState().models.map((m) => m.id))
      const pickModel = (id: string | undefined): string =>
        id && knownModelIds.has(id) ? id : fallbackModelId()

      if (paneRoster && paneRoster.length > 0) {
        for (const entry of paneRoster.slice(0, FREE_MAX_PANES)) {
          if (!entry.paneId || usedPaneIds.has(entry.paneId)) continue
          usedPaneIds.add(entry.paneId)
          entries.push({ paneId: entry.paneId, modelId: pickModel(entry.modelId) })
        }
      } else {
        for (let i = 0; i < Math.min(modelIds.length, FREE_MAX_PANES); i += 1) {
          entries.push({ paneId: nextFreeId('pane'), modelId: pickModel(modelIds[i]) })
        }
      }
      if (entries.length === 0) return {}

      // 产出 paneId → url 清单：优先 slotUrls（槽位语义对齐），退回 urls 的 slot-N/paneId/modelId 键
      const loadList: Record<string, string> = {}
      entries.forEach((entry, index) => {
        const url =
          urlsBySlot?.[index] ||
          urlsByKey?.[`slot-${index}`] ||
          urlsByKey?.[entry.paneId] ||
          urlsByKey?.[entry.modelId] ||
          ''
        if (url) loadList[entry.paneId] = url
      })

      // 超配额预休眠还原（7.1/Phase 4 协商点）：活跃 webview 总量 + 待恢复面板超过硬上限时，
      // 靠后布局位的面板直接以预休眠快照态还原（点击唤醒），不占用启动配额；
      // 同 paneId 存活复用的面板维持原样（已持有 live webview，不重复计配额）。
      let preHibernateIds = new Set<string>()
      try {
        const candidates = entries
          .filter((e) => {
            const existing = state.panes[e.paneId]
            return !(existing && existing.type === 'ai')
          })
          .map((e) => e.paneId)
        preHibernateIds = planRestoreAdmission(candidates)
      } catch {
        preHibernateIds = new Set()
      }

      const nextPanes: Record<string, FreePaneState> = {}
      for (const entry of entries) {
        const existing = state.panes[entry.paneId]
        if (existing && existing.type === 'ai') {
          nextPanes[entry.paneId] = { ...existing, modelId: entry.modelId, draft: '' }
          continue
        }
        const pane = createAiPane(entry.paneId, entry.modelId)
        if (preHibernateIds.has(entry.paneId)) {
          pane.hibernatedSnapshot = { url: loadList[entry.paneId] || '', draft: '' }
        }
        nextPanes[entry.paneId] = pane
      }

      const ids = entries.map((e) => e.paneId)
      let layout: FreeLayoutNode
      if (ids.length === 1) {
        layout = leaf(ids[0])
      } else if (ids.length === 2) {
        layout = splitNode('row', 50, leaf(ids[0]), leaf(ids[1]))
      } else if (ids.length === 3) {
        layout = splitNode('row', 33.3, leaf(ids[0]), splitNode('row', 50, leaf(ids[1]), leaf(ids[2])))
      } else {
        layout = splitNode(
          'row',
          50,
          splitNode('col', 50, leaf(ids[0]), leaf(ids[2])),
          splitNode('col', 50, leaf(ids[1]), leaf(ids[3]))
        )
      }

      commit({
        layout,
        panes: nextPanes,
        unifiedBarVisible: true,
        maximizedPaneId: null,
        activeFocusedPaneId: null,
        hoveredPaneId: null,
        dragState: null,
        syncExcludedPaneIds: [],
        ...(preHibernateIds.size > 0
          ? {
              forceSleepOncePaneIds: [
                ...state.forceSleepOncePaneIds.filter((id) => !preHibernateIds.has(id)),
                ...preHibernateIds
              ]
            }
          : {})
      })

      // 布局整体替换：离场面板进入退休温存池（15s LRU 卸载由 Governor 执行）
      get().syncRetiredPool(state.panes)

      // 预休眠面板不进 loadList：其页面恢复由用户点击唤醒驱动
      for (const id of preHibernateIds) {
        delete loadList[id]
      }
      return loadList
    }
  }
})

/** 供组件便捷选择当前 pane 列表（布局内，按树序） */
export function selectOrderedPanes(state: {
  layout: FreeLayoutNode | null
  panes: Record<string, FreePaneState>
}): FreePaneState[] {
  return collectPaneIds(state.layout)
    .map((id) => state.panes[id])
    .filter((p): p is FreePaneState => Boolean(p))
}

// 开发态调试/验收钩子：vite 下 CDP 裸 import() 会拿到幻影模块副本，
// 行为验证必须经应用真实加载路径暴露的同一实例（与 workbenchStore 的 __workbenchStore 同款）。
// import.meta.env.DEV 在生产构建被静态替换为 false，分支被 tree-shake 剔除。
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as { __freeWorkbenchStore?: typeof useFreeWorkbenchStore }).__freeWorkbenchStore = useFreeWorkbenchStore
}

// 注册 appStore 反向只读桥（生产可用，替代 dev-only 的 __freeWorkbenchStore 间接取状态）。
// 依赖方向恒为 freeWorkbenchStore → appStore，桥模块零依赖故不构成循环。
registerFreePaneLiveApi({
  readPane: (paneId) => {
    const pane = useFreeWorkbenchStore.getState().panes[paneId]
    if (!pane) return { exists: false }
    return {
      exists: true,
      type: pane.type,
      ...(pane.type === 'ai' ? { modelId: pane.modelId } : {})
    }
  },
  listPanes: () =>
    Object.values(useFreeWorkbenchStore.getState().panes).map((pane) => ({
      paneId: pane.id,
      type: pane.type,
      ...(pane.type === 'ai' ? { modelId: pane.modelId } : {})
    }))
})
