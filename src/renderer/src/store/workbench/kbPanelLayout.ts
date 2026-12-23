/**
 * 知识库侧边栏主/副双栏面板实例模型的纯类型与布局算法。
 * 注意：touchInstance / demoteCacheEntryToSecondary / demotePrimaryToCache 保留既有的
 * 就地修改（in-place mutation）契约，因为 workbenchStore.ts 存在忽略返回值的调用点。
 */

/** 知识库侧边栏槽位类型（redesign：槽位与类型解耦） */
export type KbSlotType = 'ai' | 'agent' | 'browser' | 'mindmap' | 'terminal'
/** 槽位稳定 id：与位置无关，创建后不再变更 */
export type KbSlotId = 'slot1' | 'slot2'
export interface KbSidebarSlot {
  id: KbSlotId
  type: KbSlotType
}

/** 面板实例类型（与旧槽位类型同域） */
export type KbPanelKind = 'ai' | 'agent' | 'browser' | 'mindmap' | 'terminal'

/** 面板实例身份 */
export interface KbPanelInstance {
  id: string
  kind: KbPanelKind
  /** 仅 kind='ai'：绑定的平台 id（appStore.models 的 modelId） */
  platform?: string
  /** 仅 kind='agent'：Agent 会话实例键 */
  agentSessionKey?: string
  createdAt: number
  /** 最近一次被激活/换位/路由命中的时间：Agent 多实例路由取最新者 */
  lastActiveAt: number
}

/** 面板位置派生态（不存储，由 kbPrimary/kbSecondary 派生） */
export type KbPanelLocation = 'primary' | 'cache' | 'secondary' | 'gone'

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
  /** 副栏展开/折叠；折叠时 dock 窄条独立存活 */
  open: boolean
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
  tabs: import('../../../../shared/types/freeWorkbench').FreeTerminalTab[]
  activeTabId: string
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

/** 旧槽位模型的持久化快照（@deprecated：仅作迁移读取，勿在新代码使用）。 */
export interface KbSidebarSlotsSnapshot {
  version: 1
  open: boolean
  ratio: number
  slots: KbSidebarSlot[]
  aiModel: Partial<Record<KbSlotId, string>>
  browser: Partial<Record<KbSlotId, { tabs: KbBrowserTabSnapshot[]; activeTabId: string }>>
  terminal?: Partial<Record<KbSlotId, KbTerminalSlotSnapshot>>
}

export interface KbPositionedState {
  kbPrimary: KbPrimaryState
  kbSecondary: KbSecondaryState
  kbPanels: Record<string, KbPanelInstance>
}

export interface KbPanelsSnapshotInput {
  sidebarOpen: boolean
  kbPanels: Record<string, KbPanelInstance>
  kbPrimary: KbPrimaryState
  kbPrimaryWidth?: number
  kbSecondary: KbSecondaryState
  secondaryAutoCollapsed: boolean
  panelBrowser: Record<string, { tabs: KbBrowserTabSnapshot[]; activeTabId: string }>
  panelTerminal: Record<string, KbTerminalSlotSnapshot>
}

/** 侧边栏是否存在任何面板实体 */
export function kbSidebarHasPanels(state: { kbPanels: Record<string, KbPanelInstance> }): boolean {
  return Object.keys(state.kbPanels).length > 0
}

/** 副栏展开语义 */
export function kbSecondaryExpanded(
  state: { kbSecondary: KbSecondaryState },
  sidebarOpen = true
): boolean {
  return sidebarOpen && state.kbSecondary.open && state.kbSecondary.order.length > 0
}

/** 实例活跃打点（就地替换 state.kbPanels 引用，保留既有调用契约） */
export function touchInstance(
  state: KbPositionedState,
  panelId: string,
  now: () => number = Date.now
): void {
  const panel = state.kbPanels[panelId]
  if (!panel) return
  state.kbPanels = { ...state.kbPanels, [panelId]: { ...panel, lastActiveAt: now() } }
}

/** 副栏插入实例（幂等去重；追加尾部） */
export function insertIntoSecondary(order: string[], panelId: string): string[] {
  const cleaned = order.filter((id) => id !== panelId)
  return [...cleaned, panelId]
}

/**
 * 缓存写入的孤儿防护（就地修改 state.kbPrimary.cache 与 state.kbSecondary）。
 */
export function demoteCacheEntryToSecondary(
  state: KbPositionedState,
  kind: KbPanelKind,
  exceptPanelId?: string
): void {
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
 * 主栏当前面板降级（就地修改传入的浅拷贝 state 并返回自身）。
 */
export function demotePrimaryToCache(state: KbPositionedState): KbPositionedState {
  const currentId = state.kbPrimary.current
  if (!currentId) return state
  const panel = state.kbPanels[currentId]
  state.kbPrimary = { ...state.kbPrimary, current: null, cache: { ...state.kbPrimary.cache } }
  if (!panel) return state
  // 孤儿防护：写缓存前先降级同键旧条目
  demoteCacheEntryToSecondary(state, panel.kind, currentId)
  state.kbPrimary = {
    ...state.kbPrimary,
    cache: { ...state.kbPrimary.cache, [panel.kind]: currentId }
  }
  return state
}

/**
 * 把实例落位为主栏当前（不污染 source）：
 * 1) 从副栏摘除；2) 旧当前降级缓存；3) 设为 current 并打点缓存键。
 */
export function positionAsPrimary(
  source: {
    kbPrimary: KbPrimaryState
    kbSecondary: KbSecondaryState
    kbPanels: Record<string, KbPanelInstance>
  },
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
  for (const [kind, pid] of Object.entries(state.kbPrimary.cache)) {
    if (pid === panel.id) delete state.kbPrimary.cache[kind as KbPanelKind]
  }
  demotePrimaryToCache(state)
  demoteCacheEntryToSecondary(state, panel.kind, panel.id)
  state.kbPrimary = {
    current: panel.id,
    cache: { ...state.kbPrimary.cache, [panel.kind]: panel.id }
  }
  return state
}

/**
 * 主栏空位递补：当前位置空出且缓存非空时，提升最近活跃的缓存实例为当前。
 */
export function promoteLatestCacheEntry(
  primary: KbPrimaryState,
  panels: Record<string, KbPanelInstance>
): KbPrimaryState {
  if (primary.current) return primary
  const entries = Object.entries(primary.cache)
    .filter(
      (entry): entry is [KbPanelKind, string] =>
        typeof entry[1] === 'string' && Boolean(panels[entry[1]])
    )
    .sort((a, b) => (panels[b[1]]?.lastActiveAt ?? 0) - (panels[a[1]]?.lastActiveAt ?? 0))
  const top = entries[0]
  if (!top) return primary
  return { current: top[1], cache: primary.cache }
}

/** 计算不在 primary.current / primary.cache / secondary.order 任一位置可达的游离实例 id。 */
export function findOrphanPanelIds(
  primary: KbPrimaryState,
  secondary: KbSecondaryState,
  panels: Record<string, KbPanelInstance>
): string[] {
  const reachable = new Set<string>([
    ...(primary.current ? [primary.current] : []),
    ...Object.values(primary.cache).filter((pid): pid is string => typeof pid === 'string'),
    ...secondary.order
  ])
  return Object.keys(panels).filter((id) => !reachable.has(id))
}

/** 构造原子持久化快照：剥离运行态 openerTabId，并在窄窗自动折叠时还原 open: true。 */
export function buildKbPanelsSnapshot(state: KbPanelsSnapshotInput): KbPanelsSnapshot {
  const browserSlices: KbPanelsSnapshot['browser'] = {}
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
  return {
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
}
