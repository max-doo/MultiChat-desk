import { ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAppStore, ProductMode, DisplayMode } from '../store/appStore'
import { AppIcon } from './icons/AppIcon'

// 主页面模式切换分段控件中各模式的展示元数据
// 注意：ProductMode 类型仍保留 'multi_ai' 字面量（历史数据兼容），但该模式已下线，
// 此处不再提供展示元数据；若存量配置里残留 'multi_ai' 键，切换器直接跳过渲染。
const PRODUCT_MODE_LABELS: Partial<Record<ProductMode, { label: string; title: string }>> = {
  task_assignment: { label: '任务分配', title: '支持多个窗口选择同一个AI分配不同任务' },
  debate: { label: '辩论', title: '辩论模式：支持2个AI交互对抗' },
  workbench: { label: '文档工作台', title: '文档工作台：本地文档与 AI 深度协同' },
  free_workbench: { label: '自由组合', title: '自由组合：AI、Agent、文件与网页自由组合的窗格布局' }
}
import {
  useWorkbenchStore,
  WORKBENCH_BASE_MIN_LEFT_WIDTH,
  WORKBENCH_MIN_EDITOR_WIDTH,
  KB_DOCK_WIDTH,
  KB_PRIMARY_WIDTH_MIN
} from '../store/workbenchStore'
import { computeWorkbenchLayout } from '../utils/workbenchLayoutWidth'
import {
  hasUpdateCandidate,
  isUpdateProgressPhase,
  openUpdateModal,
  updatePercent,
  useUpdateState
} from '../hooks/useUpdateState'
import { useUpdateBadgeDismissal } from '../hooks/useUpdateBadgeDismissal'
import CustomContextMenu from './CustomContextMenu'
import WebClipContextFlow from './webclip/WebClipContextFlow'
import VersionOnboardingModal from './VersionOnboardingModal'
import UpdateModal from './UpdateModal'
import FreeTopPill from './free-workbench/chrome/FreeTopPill'
import { AgentSettingsDialog } from './workbench/agent/AgentSettingsDialog'
import { useAgentSettingsDialogStore } from '../store/agentSettingsDialogStore'
import WorkbenchTabBar from './workbench/WorkbenchTabBar'

type WindowsCaptionIconName = 'minimize' | 'maximize' | 'restore' | 'close'

function WindowsCaptionIcon({ name }: { name: WindowsCaptionIconName }): JSX.Element {
  if (name === 'minimize') {
    return (
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
        <path d="M0 5h10v1H0z" fill="currentColor" shapeRendering="crispEdges" />
      </svg>
    )
  }

  if (name === 'maximize') {
    return (
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
        <path
          fillRule="evenodd"
          d="M0 0h10v10H0V0Zm1 1v8h8V1H1Z"
          fill="currentColor"
          shapeRendering="crispEdges"
        />
      </svg>
    )
  }

  if (name === 'restore') {
    return (
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
        {/* Windows 原生向下还原 (ChromeRestore / 0xE923): 后层窗口仅露出顶边、右边和连接角，不穿透前层窗口内部 */}
        <path
          d="M2 0h8v8h-2v-1h1v-6h-6v1h-1v-2Z"
          fill="currentColor"
          shapeRendering="crispEdges"
        />
        <path
          fillRule="evenodd"
          d="M0 2h8v8H0V2Zm1 1v6h6V3H1Z"
          fill="currentColor"
          shapeRendering="crispEdges"
        />
      </svg>
    )
  }

  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
      <path d="M0 0l10 10M10 0L0 10" stroke="currentColor" strokeWidth="1" shapeRendering="crispEdges" />
    </svg>
  )
}

// ---- Windows 贴靠布局浮层（snap layouts）----
// frameless 窗口在 Windows 上无法获得原生 HTMAXBUTTON 命中，OS 的分屏浮层
// 不会出现在自绘最大化按钮上，因此参照 VS Code 的做法自绘一个等价浮层。
// 布局规格对齐 Windows 11 系统浮层的 6 组（对分 / 三栏 / 中列优先 / 四宫格 /
// 左半右二 / 半列优先），zone 以 workArea 分数矩形表示，由主进程换算落位。
interface SnapZoneRect {
  x: number
  y: number
  width: number
  height: number
}

interface SnapLayoutGroup {
  id: string
  label: string
  zones: SnapZoneRect[]
}

const SNAP_LAYOUT_GROUPS: SnapLayoutGroup[] = [
  {
    id: 'halves',
    label: '左右对分',
    zones: [
      { x: 0, y: 0, width: 0.5, height: 1 },
      { x: 0.5, y: 0, width: 0.5, height: 1 }
    ]
  },
  {
    id: 'thirds',
    label: '三等分',
    zones: [
      { x: 0, y: 0, width: 1 / 3, height: 1 },
      { x: 1 / 3, y: 0, width: 1 / 3, height: 1 },
      { x: 2 / 3, y: 0, width: 1 / 3, height: 1 }
    ]
  },
  {
    id: 'center-priority',
    label: '中列优先',
    zones: [
      { x: 0, y: 0, width: 0.25, height: 1 },
      { x: 0.25, y: 0, width: 0.5, height: 1 },
      { x: 0.75, y: 0, width: 0.25, height: 1 }
    ]
  },
  {
    id: 'quarters',
    label: '四宫格',
    zones: [
      { x: 0, y: 0, width: 0.5, height: 0.5 },
      { x: 0.5, y: 0, width: 0.5, height: 0.5 },
      { x: 0, y: 0.5, width: 0.5, height: 0.5 },
      { x: 0.5, y: 0.5, width: 0.5, height: 0.5 }
    ]
  },
  {
    id: 'half-and-split',
    label: '左半右二',
    zones: [
      { x: 0, y: 0, width: 0.5, height: 1 },
      { x: 0.5, y: 0, width: 0.5, height: 0.5 },
      { x: 0.5, y: 0.5, width: 0.5, height: 0.5 }
    ]
  },
  {
    id: 'half-priority',
    label: '半列优先',
    zones: [
      { x: 0, y: 0, width: 0.5, height: 1 },
      { x: 0.5, y: 0, width: 0.25, height: 1 },
      { x: 0.75, y: 0, width: 0.25, height: 1 }
    ]
  }
]

function SnapLayoutGroupPreview({
  group,
  onPick
}: {
  group: SnapLayoutGroup
  onPick: (zone: SnapZoneRect) => void
}): JSX.Element {
  const [hovered, setHovered] = useState<number | null>(null)
  return (
    <div
      className="relative h-11 w-[72px]"
      title={group.label}
      onMouseLeave={() => setHovered(null)}
    >
      {group.zones.map((zone, index) => {
        const isHovered = hovered === index
        return (
          <button
            key={index}
            type="button"
            aria-label={`${group.label} 第 ${index + 1} 区`}
            onMouseEnter={() => setHovered(index)}
            onClick={() => onPick(zone)}
            className={`absolute rounded-[2px] border transition-colors duration-75 ${
              isHovered
                ? 'bg-primary-fill/85 border-primary'
                : 'bg-black/[0.18] dark:bg-white/[0.22] border-black/[0.28] dark:border-white/[0.35] hover:bg-black/[0.3] dark:hover:bg-white/[0.35]'
            }`}
            style={{
              left: `calc(${zone.x * 100}% + 1px)`,
              top: `calc(${zone.y * 100}% + 1px)`,
              width: `calc(${zone.width * 100}% - 2px)`,
              height: `calc(${zone.height * 100}% - 2px)`
            }}
          />
        )
      })}
    </div>
  )
}

function SnapLayoutsFlyout({ onPick }: { onPick: (zone: SnapZoneRect) => void }): JSX.Element {
  return (
    <div className="absolute right-0 top-full pt-1 z-popover">
      {/* 固定宽度：absolute 容器的 shrink-to-fit 受 46px 按钮宽约束，
          grid fr 列会被压缩，必须显式给定宽度
          （3×72 预览 + 2×8 列间距 + 2×8 内边距 + 2×1 边框 = 250px）。 */}
      <div className="glass-panel-heavy rounded-xl shadow-xl border border-white/60 dark:border-white/10 p-2 flex flex-wrap w-[250px] gap-2">
        {SNAP_LAYOUT_GROUPS.map((group) => (
          <SnapLayoutGroupPreview key={group.id} group={group} onPick={onPick} />
        ))}
      </div>
    </div>
  )
}

interface LayoutProps {
  children: ReactNode
}

/**
 * 工作台侧边栏总开关（redesign：右侧只有"侧边栏"一个概念，
 * 思维导图独立开关移除——导图是槽位类型而非并列面板）。
 * 统一采用与顶栏其他功能按钮一致的尺寸（w-7 h-7）和图标规范（size=16）。
 */
function WorkbenchPaneToggles(): JSX.Element {
  const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen)
  const toggleSidebar = useWorkbenchStore((s) => s.toggleSidebar)
  const tone = (active: boolean): string =>
    `w-7 h-7 flex items-center justify-center rounded-lg transition-all duration-200 no-drag ${
      active
        ? 'text-primary bg-primary-fill/10 hover:bg-primary-fill/15 dark:bg-primary-fill/20 dark:hover:bg-primary-fill/25'
        : 'text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10'
    }`
  return (
    <button
      type="button"
      aria-label={sidebarOpen ? '收起侧边栏' : '打开侧边栏'}
      title={sidebarOpen ? '收起侧边栏' : '打开侧边栏'}
      onClick={() => toggleSidebar()}
      className={tone(sidebarOpen)}
    >
      <AppIcon name={sidebarOpen ? 'right_panel_close' : 'right_panel_open'} size={16} />
    </button>
  )
}

function UpdateBadge({
  className = '',
  hidden,
  onDismiss
}: {
  className?: string
  hidden: boolean
  onDismiss: () => void
}): JSX.Element | null {
  const state = useUpdateState()
  const showProgress = isUpdateProgressPhase(state.phase)
  if (!hasUpdateCandidate(state) || (hidden && !showProgress)) return null
  if (
    state.phase === 'unavailable' &&
    (state.problem?.code === 'STALE_TARGET' ||
      state.problem?.code === 'CHECK_FAILED' ||
      state.problem?.code === 'RATE_LIMITED')
  ) return null

  const percent = updatePercent(state)
  let icon: 'arrow_upward' | 'download' | 'refresh' | 'check' | 'warning' = 'arrow_upward'
  let label = '更新'
  let title = '发现新版本，查看更新'
  let toneClass =
    'border-red-200 bg-red-50 text-red-500 hover:bg-red-100 dark:border-white/10 dark:bg-red-500/15 dark:text-red-300 dark:hover:bg-red-500/25'
  let disabled = false

  switch (state.phase) {
    case 'downloading':
      icon = 'download'
      label = percent === null ? '下载中' : `${percent}%`
      title = '正在下载更新，查看进度'
      toneClass =
        'border-blue-200 bg-blue-50 text-primary hover:bg-blue-100 dark:border-white/10 dark:bg-blue-500/15 dark:text-blue-300 dark:hover:bg-blue-500/25'
      break
    case 'verifying':
      icon = 'refresh'
      label = '校验中'
      title = '正在校验更新包，查看进度'
      toneClass =
        'border-blue-200 bg-blue-50 text-primary hover:bg-blue-100 dark:border-white/10 dark:bg-blue-500/15 dark:text-blue-300 dark:hover:bg-blue-500/25'
      break
    case 'readyToInstall':
    case 'preparingQuit':
      icon = 'check'
      label = '待安装'
      title = '更新已就绪，查看详情'
      toneClass =
        'border-blue-200 bg-blue-50 text-primary hover:bg-blue-100 dark:border-white/10 dark:bg-blue-500/15 dark:text-blue-300 dark:hover:bg-blue-500/25'
      break
    case 'installing':
      icon = 'refresh'
      label = '安装中'
      title = '正在启动安装程序'
      toneClass =
        'border-blue-200 bg-blue-50 text-primary dark:border-white/10 dark:bg-blue-500/15 dark:text-blue-300'
      disabled = true
      break
    case 'openingDmg':
      icon = 'refresh'
      label = '打开中'
      title = '正在打开 DMG'
      toneClass =
        'border-blue-200 bg-blue-50 text-primary hover:bg-blue-100 dark:border-white/10 dark:bg-blue-500/15 dark:text-blue-300 dark:hover:bg-blue-500/25'
      break
    case 'dmgReady':
      icon = 'download'
      label = '已下载'
      title = 'DMG 已下载，查看详情'
      toneClass =
        'border-blue-200 bg-blue-50 text-primary hover:bg-blue-100 dark:border-white/10 dark:bg-blue-500/15 dark:text-blue-300 dark:hover:bg-blue-500/25'
      break
    case 'error':
    case 'unavailable':
      icon = 'warning'
      label = '更新失败'
      title = state.problem?.reason ?? '更新失败，查看详情'
      break
  }
  const canDismiss = !showProgress

  return (
    <div className={`relative flex h-5 shrink-0 items-center ${canDismiss ? 'pr-[18px]' : ''} ${className}`}>
      <button
        type="button"
        title={title}
        aria-label={`${title}，打开更新详情`}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={(event) => openUpdateModal(event.currentTarget)}
        className={`no-drag flex h-5 shrink-0 items-center gap-0.5 rounded-full border px-1.5 text-tiny font-semibold transition-colors disabled:cursor-default ${toneClass}`}
      >
        <AppIcon name={icon} size={12} />
        <span className="tabular-nums">{label}</span>
      </button>
      {canDismiss && (
        <button
          type="button"
          title="隐藏 3 天"
          aria-label="隐藏更新提醒 3 天"
          onClick={onDismiss}
          className="no-drag absolute right-0 -top-1.5 z-10 flex h-4 w-4 items-center justify-center rounded-full border border-black/10 bg-white/60 text-text-secondary transition-colors hover:bg-white/90 hover:text-text-primary focus-visible:bg-white/90 focus-visible:text-text-primary dark:border-white/15 dark:bg-neutral-700/60 dark:text-gray-300 dark:hover:bg-neutral-600/90 dark:hover:text-gray-100 dark:focus-visible:bg-neutral-600/90 dark:focus-visible:text-gray-100"
        >
          <AppIcon name="close" size={12} />
        </button>
      )}
    </div>
  )
}

function UpdateBadgeHiddenToast({
  onOpenSettings,
  onDismiss
}: {
  onOpenSettings: () => void
  onDismiss: () => void
}): JSX.Element {
  useEffect(() => {
    const timer = window.setTimeout(onDismiss, 8000)
    return () => window.clearTimeout(timer)
  }, [onDismiss])

  return (
    <div
      role="status"
      aria-live="polite"
      className="notification-popup fixed bottom-6 left-1/2 z-popover flex -translate-x-1/2 items-center gap-3 rounded-xl border border-black/10 bg-white/95 px-4 py-2.5 text-label text-text-primary shadow-float backdrop-blur-md dark:border-white/10 dark:bg-neutral-800/95 dark:text-gray-100"
    >
      <AppIcon name="info" size={16} className="shrink-0 text-primary" />
      <span>已隐藏更新提醒 3 天</span>
      <button
        type="button"
        onClick={onOpenSettings}
        className="shrink-0 font-medium text-primary hover:underline"
      >
        前往设置更新
      </button>
    </div>
  )
}

function UpdateBadgeRevealOnProgress({
  hidden,
  onReveal
}: {
  hidden: boolean
  onReveal: () => void
}): null {
  const state = useUpdateState()
  const shouldReveal = hidden && isUpdateProgressPhase(state.phase)
  useEffect(() => {
    if (shouldReveal) onReveal()
  }, [onReveal, shouldReveal])
  return null
}

function UpdateQuitFreeze(): null {
  const state = useUpdateState()
  const frozen = state.phase === 'preparingQuit'
  useEffect(() => {
    const root = document.getElementById('root')
    if (!root) return
    if (frozen) root.setAttribute('inert', '')
    else root.removeAttribute('inert')
    return () => root.removeAttribute('inert')
  }, [frozen])
  return null
}

/**
 * 主布局组件
 * 包含主内容区域
 */
function Layout({ children }: LayoutProps): JSX.Element {
  const [isWindowMaximized, setIsWindowMaximized] = useState(false)
  const [snapFlyoutOpen, setSnapFlyoutOpen] = useState(false)
  const [updateBadgeToastVisible, setUpdateBadgeToastVisible] = useState(false)
  const snapOpenTimerRef = useRef<number | null>(null)
  const snapCloseTimerRef = useRef<number | null>(null)

  const { displayMode, setDisplayMode, resetPaneRatios, openSettings, closeSettings, settingsReturnPage, setHistoryOpen, productMode, setProductMode, currentPage, setCurrentPage, isNewSession, textInserted, activeModels, debateState } = useAppStore()
  const {
    hidden: updateBadgeHidden,
    dismissForThreeDays: dismissUpdateBadgeForThreeDays,
    clearDismissal: clearUpdateBadgeDismissal
  } = useUpdateBadgeDismissal()
  const productModeConfig = useAppStore((s) => s.productModeConfig)
  const visibleProductModes = productModeConfig.order.filter(m => !productModeConfig.hidden.includes(m))
  const agentSettingsOpen = useAgentSettingsDialogStore((s) => s.isOpen)
  const closeAgentSettings = useAgentSettingsDialogStore((s) => s.close)
  const leftPaneWidth = useWorkbenchStore((s) => s.leftPaneWidth)
  const leftPaneMinWidth = useWorkbenchStore((s) => s.leftPaneMinWidth)
  const rightPaneWidth = useWorkbenchStore((s) => s.rightPaneWidth)
  const viewportWidth = useWorkbenchStore((s) => s.viewportWidth)
  const isLeftCollapsed = useWorkbenchStore((s) => s.isLeftCollapsed)
  const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen)
  const kbSecondaryOrderLen = useWorkbenchStore((s) => s.kbSecondary.order.length)
  const kbSecondaryOpen = useWorkbenchStore((s) => s.kbSecondary.open)
  const kbPrimaryWidth = useWorkbenchStore((s) => s.kbPrimaryWidth)
  const toggleLeftCollapse = useWorkbenchStore((s) => s.toggleLeftCollapse)
  const setLeftPaneWidth = useWorkbenchStore((s) => s.setLeftPaneWidth)
  const setLeftPaneMinWidth = useWorkbenchStore((s) => s.setLeftPaneMinWidth)
  const setRightPaneWidth = useWorkbenchStore((s) => s.setRightPaneWidth)
  const modeSwitcherRef = useRef<HTMLDivElement | null>(null)
  const [leftFullLabelsThreshold, setLeftFullLabelsThreshold] = useState(370)
  const [isWideWindow, setIsWideWindow] = useState(() =>
    typeof window === 'undefined' ? true : window.innerWidth >= 1280
  )
  const isFallbackDraggingRef = useRef(false)
  const dragFrameRef = useRef<number | null>(null)
  const dragMovePendingRef = useRef(false)
  const productModeSwitchRef = useRef(false)

  const handleDismissUpdateBadge = useCallback(() => {
    dismissUpdateBadgeForThreeDays()
    setUpdateBadgeToastVisible(true)
  }, [dismissUpdateBadgeForThreeDays])
  const dismissUpdateBadgeToast = useCallback(() => setUpdateBadgeToastVisible(false), [])
  const openUpdateSettingsFromToast = useCallback(() => {
    setUpdateBadgeToastVisible(false)
    openSettings('about')
  }, [openSettings])

  const isWorkbenchView = currentPage === 'main' && productMode === 'workbench'
  // 只绑 sidebarOpen 与 WorkbenchPage.sidebarVisible 对齐：零实例空态类型选择器
  // 需要可见的顶区几何（空态死胡同修复）
  const hasWorkbenchRightPane = sidebarOpen
  const kbDockVisible = kbSecondaryOrderLen > 0
  const kbSecondaryExpanded = sidebarOpen && kbSecondaryOpen && kbDockVisible
  // 顶栏与下方正文使用同一份 computeWorkbenchLayout 输出，保证任意窗口宽度下严格对齐
  const workbenchLayout = computeWorkbenchLayout({
    windowWidth: viewportWidth,
    isLeftCollapsed,
    leftPaneWidth,
    leftPaneMinWidth,
    sidebarVisible: sidebarOpen,
    dockVisible: kbDockVisible,
    secondaryExpanded: kbSecondaryExpanded,
    rightPaneWidth,
    kbPrimaryWidth
  })
  const effectiveLeftDisplayWidth = workbenchLayout.effectiveLeftWidth
  const rightPaneDisplayWidth = workbenchLayout.effectiveRightWidth

  // 根据模式切换胶囊宽度 + 3 个操作按钮（设置、历史、收起左栏）动态计算左侧栏最小宽度与文字展开阈值。
  // useLayoutEffect 保证模式切换后首帧前完成测量，避免先按旧阈值闪一帧纯图标。
  useLayoutEffect(() => {
    if (!isWorkbenchView) {
      setLeftPaneMinWidth(WORKBENCH_BASE_MIN_LEFT_WIDTH)
      return
    }
    const isMac = window.api.platform === 'darwin'
    const updateLeftBounds = () => {
      const switcherWidth = modeSwitcherRef.current?.offsetWidth ?? 0
      if (switcherWidth <= 0) return
      const horizontalPad = isMac ? 94 : 24 // macOS pl-[86px]+pr-2；其他平台 pl-4+pr-2
      // 非 macOS：设置/历史按钮 + 收起按钮 + 4px 最小拖拽留白 + 三段 gap-3。
      // 图标态按钮总宽 60，展开文字态约 120；macOS 左侧无设置/历史，仅保留收起按钮。
      const iconOnlyButtonsWidth = isMac ? 52 : 128
      const fullLabelButtonsWidth = isMac ? 52 : 188
      setLeftPaneMinWidth(switcherWidth + horizontalPad + iconOnlyButtonsWidth)
      setLeftFullLabelsThreshold(Math.ceil(switcherWidth + horizontalPad + fullLabelButtonsWidth))
    }

    updateLeftBounds()
    const el = modeSwitcherRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(updateLeftBounds)
    ro.observe(el)
    return () => ro.disconnect()
  }, [isWorkbenchView, isLeftCollapsed, visibleProductModes.length, setLeftPaneMinWidth])

  useEffect(() => {
    const onResize = () => setIsWideWindow(window.innerWidth >= 1280)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const startTopSplitterDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, side: 'left' | 'right') => {
      e.preventDefault()
      e.stopPropagation()
      const splitter = e.currentTarget
      const pointerId = e.pointerId
      try {
        splitter.setPointerCapture(pointerId)
      } catch {
        // ignore
      }
      let currentWidth =
        side === 'left'
          ? useWorkbenchStore.getState().leftPaneWidth
          : useWorkbenchStore.getState().rightPaneWidth
      let draggedPrimaryWidth = false
      const handlePointerMove = (moveEvent: PointerEvent) => {
        const st = useWorkbenchStore.getState()
        const isDualExpanded = st.sidebarOpen && st.kbSecondary.open && st.kbSecondary.order.length > 0
        if (side === 'left') {
          currentWidth = setLeftPaneWidth(moveEvent.clientX, false)
        } else if (isDualExpanded) {
          currentWidth = setRightPaneWidth(window.innerWidth - moveEvent.clientX, false)
        } else {
          const dockW = st.kbSecondary.order.length > 0 ? KB_DOCK_WIDTH : 0
          const splitters = st.isLeftCollapsed ? 5 : 10
          const curLayout = computeWorkbenchLayout({
            windowWidth: st.viewportWidth,
            isLeftCollapsed: st.isLeftCollapsed,
            leftPaneWidth: st.leftPaneWidth,
            leftPaneMinWidth: st.leftPaneMinWidth,
            sidebarVisible: st.sidebarOpen,
            dockVisible: st.kbSecondary.order.length > 0,
            secondaryExpanded: false,
            rightPaneWidth: st.rightPaneWidth,
            kbPrimaryWidth: st.kbPrimaryWidth
          })
          const maxPrimaryByWin = Math.max(
            KB_PRIMARY_WIDTH_MIN,
            window.innerWidth - curLayout.effectiveLeftWidth - WORKBENCH_MIN_EDITOR_WIDTH - splitters - dockW
          )
          const rawPrimary = window.innerWidth - moveEvent.clientX - dockW
          const nextWidth = Math.max(KB_PRIMARY_WIDTH_MIN, Math.min(maxPrimaryByWin, rawPrimary))
          currentWidth = nextWidth
          draggedPrimaryWidth = true
          st.setKbPrimaryWidth(nextWidth, false)
        }
      }
      const handlePointerUp = () => {
        try {
          splitter.releasePointerCapture(pointerId)
        } catch {
          // ignore
        }
        window.removeEventListener('pointermove', handlePointerMove)
        window.removeEventListener('pointerup', handlePointerUp)
        if (draggedPrimaryWidth) {
          useWorkbenchStore.getState().setKbPrimaryWidth(currentWidth, true)
        } else {
          void window.api.storeSet(
            side === 'left' ? 'workbench_leftPaneWidth' : 'workbench_rightPaneWidth',
            currentWidth
          )
        }
      }
      window.addEventListener('pointermove', handlePointerMove)
      window.addEventListener('pointerup', handlePointerUp)
    },
    [setLeftPaneWidth, setRightPaneWidth]
  )

  const handleProductModeChange = useCallback(
    async (nextMode: ProductMode) => {
      if (productModeSwitchRef.current) return

      if (productMode === 'workbench' && nextMode !== 'workbench') {
        const { htmlVisualEditing, htmlEditLeaveGuard } = useWorkbenchStore.getState()
        if (htmlVisualEditing) {
          if (!htmlEditLeaveGuard) {
            useWorkbenchStore.setState({ error: '可视化编辑尚未就绪，无法切换模式' })
            return
          }
          productModeSwitchRef.current = true
          try {
            const decision = await htmlEditLeaveGuard()
            if (decision === 'cancelled') return
          } finally {
            productModeSwitchRef.current = false
          }
        }
      }

      setProductMode(nextMode)
      if (currentPage === 'summary') setCurrentPage('main')
      if (nextMode === 'debate') {
        setDisplayMode('two')
        resetPaneRatios()
      }
    },
    [productMode, resetPaneRatios, setDisplayMode, setProductMode, currentPage, setCurrentPage]
  )

  useEffect(() => {
    // Windows/macOS 主窗口走原生 app-region 拖动；这里只保留 Linux 的 IPC 手动拖动。
    if (window.api.platform === 'darwin' || window.api.platform === 'win32') return

    const flushDragMove = () => {
      dragFrameRef.current = null
      dragMovePendingRef.current = false
      if (isFallbackDraggingRef.current) {
        window.api.windowDragMove()
      }
    }

    const handlePointerMove = (event: PointerEvent) => {
      if (isFallbackDraggingRef.current && (event.buttons & 1) === 0) {
        handlePointerEnd()
        return
      }
      if (!isFallbackDraggingRef.current || dragMovePendingRef.current) return
      dragMovePendingRef.current = true
      dragFrameRef.current = window.requestAnimationFrame(flushDragMove)
    }

    const handlePointerEnd = () => {
      if (!isFallbackDraggingRef.current) return
      isFallbackDraggingRef.current = false
      dragMovePendingRef.current = false
      if (dragFrameRef.current !== null) {
        window.cancelAnimationFrame(dragFrameRef.current)
        dragFrameRef.current = null
        window.api.windowDragMove()
      }
      window.api.windowDragEnd()
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerEnd)
    window.addEventListener('pointercancel', handlePointerEnd)
    window.addEventListener('lostpointercapture', handlePointerEnd)

    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerEnd)
      window.removeEventListener('pointercancel', handlePointerEnd)
      window.removeEventListener('lostpointercapture', handlePointerEnd)
      if (dragFrameRef.current !== null) {
        window.cancelAnimationFrame(dragFrameRef.current)
      }
      if (isFallbackDraggingRef.current) {
        window.api.windowDragEnd()
      }
      isFallbackDraggingRef.current = false
      dragMovePendingRef.current = false
      dragFrameRef.current = null
    }
  }, [])

  useEffect(() => {
    if (window.api.platform !== 'win32') return

    // 最大化状态由主进程原生 maximize/unmaximize 事件驱动，与 OS zoom 状态严格
    // 一致（拖拽到顶、Win+Z 贴靠都会同步）；尺寸启发式仅作为渲染层启动时的初始值
    // ——zoom 事件发生在页面加载前时会错过。
    const tolerance = 2
    setIsWindowMaximized(
      window.outerWidth >= window.screen.availWidth - tolerance
      && window.outerHeight >= window.screen.availHeight - tolerance
    )
    if (!window.api.onWindowZoomState) return
    return window.api.onWindowZoomState((zoomed) => setIsWindowMaximized(zoomed))
  }, [])

  // 分屏浮层的悬停开/关节流（对齐原生：悬停稍作停留再弹出，移出后给滑入浮层的时间）
  useEffect(() => {
    const handleEsc = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setSnapFlyoutOpen(false)
    }
    window.addEventListener('keydown', handleEsc)
    return () => {
      window.removeEventListener('keydown', handleEsc)
      if (snapOpenTimerRef.current !== null) window.clearTimeout(snapOpenTimerRef.current)
      if (snapCloseTimerRef.current !== null) window.clearTimeout(snapCloseTimerRef.current)
    }
  }, [])

  const handleSnapAreaEnter = (): void => {
    if (snapCloseTimerRef.current !== null) {
      window.clearTimeout(snapCloseTimerRef.current)
      snapCloseTimerRef.current = null
    }
    if (snapFlyoutOpen || snapOpenTimerRef.current !== null) return
    snapOpenTimerRef.current = window.setTimeout(() => {
      snapOpenTimerRef.current = null
      setSnapFlyoutOpen(true)
    }, 300)
  }

  const handleSnapAreaLeave = (): void => {
    if (snapOpenTimerRef.current !== null) {
      window.clearTimeout(snapOpenTimerRef.current)
      snapOpenTimerRef.current = null
    }
    if (!snapFlyoutOpen || snapCloseTimerRef.current !== null) return
    snapCloseTimerRef.current = window.setTimeout(() => {
      snapCloseTimerRef.current = null
      setSnapFlyoutOpen(false)
    }, 250)
  }

  const handleSnapZonePick = (zone: { x: number; y: number; width: number; height: number }): void => {
    setSnapFlyoutOpen(false)
    void window.api.applySnapZone(zone)
  }


  const renderEntryButtons = (compact = false): JSX.Element => (
    <div className="flex items-center gap-1 no-drag shrink-0">
      <button
        type="button"
        onClick={() => (currentPage === 'settings' ? closeSettings() : openSettings())}
        className={`relative h-7 ${compact ? 'w-7 px-0' : 'px-2 gap-1'} flex items-center justify-center rounded-lg transition-all duration-200 ${
          currentPage === 'settings'
            ? 'text-primary bg-white/75 dark:bg-white/10 shadow-xs'
            : 'text-text-secondary hover:text-primary hover:bg-white/60 dark:hover:bg-white/10'
        }`}
        title={currentPage === 'settings' ? '返回' : '设置'}
        aria-label={currentPage === 'settings' ? '返回' : '设置'}
      >
        <AppIcon name="settings" size={16} />
        {!compact && <span className="text-xs font-normal whitespace-nowrap">设置</span>}
      </button>
      <button
        type="button"
        onClick={() => setHistoryOpen(true)}
        className={`h-7 ${compact ? 'w-7 px-0' : 'px-2 gap-1'} flex items-center justify-center text-text-secondary hover:text-primary hover:bg-white/60 dark:hover:bg-white/10 rounded-lg transition-all duration-200`}
        title="历史记录"
        aria-label="历史记录"
      >
        <AppIcon name="history" size={16} />
        {!compact && <span className="text-xs font-normal whitespace-nowrap">历史</span>}
      </button>
    </div>
  )

  const settingsBackButton = (
    <button
      type="button"
      onClick={closeSettings}
      className="no-drag -ml-1.5 flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-body font-medium text-text-primary transition-all duration-200 hover:bg-white/75 hover:text-primary dark:hover:bg-white/10"
      title={settingsReturnPage === 'summary' ? '返回总结页' : '返回主页'}
    >
      <AppIcon name="arrow_back" size={18} />
      <span>{settingsReturnPage === 'summary' ? '返回总结页' : '返回主页'}</span>
    </button>
  )

  const modeSwitcher = (
    <div
      ref={modeSwitcherRef}
      className={`flex items-center p-0.5 bg-gray-200/60 dark:bg-gray-700/60 rounded-lg text-xs gap-0.5 no-drag shrink-0 ${debateState.phase === 'running' || debateState.phase === 'paused' ? 'opacity-50 pointer-events-none' : ''}`}
    >
      {visibleProductModes.map(mode => {
        const meta = PRODUCT_MODE_LABELS[mode]
        if (!meta) return null
        const item = { key: mode, ...meta }
        return (
          <button
            key={item.key}
            type="button"
            title={item.title}
            onClick={() => void handleProductModeChange(item.key as ProductMode)}
            className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap transition-all duration-200 ${
              productMode === item.key
                ? 'bg-white dark:bg-gray-800 text-primary shadow-xs'
                : 'text-text-secondary hover:text-text-primary hover:bg-white/30 dark:hover:bg-white/10'
            }`}
          >
            {item.label}
          </button>
        )
      })}
    </div>
  )

  const windowsCaptionButtons = (
    <div className="flex h-full items-stretch shrink-0 no-drag">
      <button
        type="button"
        aria-label="最小化窗口"
        title="最小化"
        onClick={() => window.api.minimizeWindow()}
      className="flex h-full w-[46px] items-center justify-center text-[#202020] transition-colors duration-100 hover:bg-black/[0.05] active:bg-black/[0.08] dark:text-[#e5e5e5] dark:hover:bg-white/[0.06] dark:active:bg-white/10"
      >
        <WindowsCaptionIcon name="minimize" />
      </button>
      <div
        className="relative h-full"
        onMouseEnter={handleSnapAreaEnter}
        onMouseLeave={handleSnapAreaLeave}
      >
        <button
          type="button"
          aria-label={isWindowMaximized ? '还原窗口' : '最大化窗口'}
          title={isWindowMaximized ? '还原' : '最大化'}
          onClick={() => window.api.maximizeWindow()}
      className="flex h-full w-[46px] items-center justify-center text-[#202020] transition-colors duration-100 hover:bg-black/[0.05] active:bg-black/[0.08] dark:text-[#e5e5e5] dark:hover:bg-white/[0.06] dark:active:bg-white/10"
        >
          <WindowsCaptionIcon name={isWindowMaximized ? 'restore' : 'maximize'} />
        </button>
        {snapFlyoutOpen && <SnapLayoutsFlyout onPick={handleSnapZonePick} />}
      </div>
      <button
        type="button"
        aria-label="关闭窗口"
        title="关闭"
        onClick={() => window.api.closeWindow()}
        className="flex h-full w-[46px] items-center justify-center text-[#202020] transition-colors duration-100 hover:bg-[#c42b1c] hover:text-white active:bg-[#a52a1e] dark:text-[#e5e5e5]"
      >
        <WindowsCaptionIcon name="close" />
      </button>
    </div>
  )

  return (
    <div className="flex flex-col h-screen bg-transparent">
      {/* 自定义标题栏：工作台模式下切分为与下方三栏对齐的通顶顶栏 */}
      <div
        className={`${
          isWorkbenchView
            ? window.api.platform === 'darwin'
              ? 'h-[52px]'
              : 'h-[38px]'
            : window.api.platform === 'darwin'
              ? 'mac-titlebar'
              : 'h-[38px] px-4'
        } relative w-full shrink-0 ${isWorkbenchView ? 'flex items-center' : 'grid items-center'} drag-region`}
        style={isWorkbenchView ? undefined : { gridTemplateColumns: '1fr auto 1fr' }}
        onPointerDown={(event) => {
          // Windows/macOS 主窗口由原生 app-region 拖动（OS 非客户区命中，支持贴靠与
          // 双击最大化），此处的 IPC 手动拖动仅服务 Linux。
          if (window.api.platform === 'darwin' || window.api.platform === 'win32' || event.button !== 0 || isFallbackDraggingRef.current) return
          const target = event.target
          // 排除通过 createPortal 挂到 document.body 的浮层/菜单（React 事件仍按组件树冒泡到此）
          if (!(target instanceof Element) || !event.currentTarget.contains(target)) return
          if (target.closest('.no-drag, button, a, input, select, textarea')) return

          // Linux 由 PointerCapture + IPC 负责拖动。
          isFallbackDraggingRef.current = true
          event.currentTarget.setPointerCapture(event.pointerId)
          window.api.windowDragStart()
        }}
      >
        {isWorkbenchView ? (
          <>
            {/* 左栏顶区：展开时与 leftPaneWidth 严格对齐；收起时保留模式切换、设置/历史与展开按钮 */}
            {!isLeftCollapsed ? (
              <>
                <div
                  className={`h-full shrink-0 flex items-center gap-3 pr-2 drag-region ${
                    window.api.platform === 'darwin' ? 'pl-[86px]' : 'pl-4'
                  }`}
                  style={{ width: `${effectiveLeftDisplayWidth}px` }}
                >
                  {modeSwitcher}
                  {window.api.platform !== 'darwin' && renderEntryButtons(effectiveLeftDisplayWidth < leftFullLabelsThreshold)}
                  <div className="flex-1 min-w-[4px] h-full drag-region" />
                  <button
                    type="button"
                    onClick={toggleLeftCollapse}
                    className="no-drag w-7 h-7 shrink-0 flex items-center justify-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                    title="收起侧边栏"
                    aria-label="收起侧边栏"
                  >
                    <AppIcon name="left_panel_close" size={16} />
                  </button>
                </div>
                <div
                  onPointerDown={(e) => startTopSplitterDrag(e, 'left')}
                  className="group relative w-[10px] -ml-[5px] h-full cursor-col-resize z-dropdown select-none shrink-0 no-drag"
                  title="拖拽调整左栏宽度"
                >
                  <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-[4px] group-hover:bg-blue-500/40 transition-colors" />
                </div>
              </>
            ) : (
              <div
                className={`h-full shrink-0 flex items-center gap-3 pr-1 drag-region ${
                  window.api.platform === 'darwin' ? 'pl-[86px]' : 'pl-4'
                }`}
              >
                {modeSwitcher}
                {window.api.platform !== 'darwin' && renderEntryButtons(!isWideWindow)}
                <button
                  type="button"
                  onClick={toggleLeftCollapse}
                  className="no-drag w-7 h-7 shrink-0 flex items-center justify-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                  title="展开侧边栏"
                  aria-label="展开侧边栏"
                >
                  <AppIcon name="left_panel_open" size={16} />
                </button>
                <div className="w-px h-4 bg-black/10 dark:bg-white/10 ml-0.5 shrink-0" />
              </div>
            )}

            {/* 中栏顶区：极简标签栏（宽度严格跟随中间编辑区） */}
            <WorkbenchTabBar isActive={isWorkbenchView} />

            {/* 右栏顶区：展开时与 rightPaneWidth 对齐；收起时紧凑收拢于右上角 */}
            {hasWorkbenchRightPane ? (
              <>
                {/* 宽度拖拽条：与下方 WorkbenchPage 右栏分割条语义一致 */}
                <div
                  onPointerDown={(e) => startTopSplitterDrag(e, 'right')}
                  className="group relative w-[10px] -mr-[5px] h-full cursor-col-resize z-dropdown select-none shrink-0 no-drag"
                  title="拖拽调整侧边栏宽度"
                >
                  <div className="absolute inset-y-0 right-0 w-[4px] group-hover:bg-blue-500/40 transition-colors" />
                </div>
                <div
                  className={`h-full shrink-0 flex items-center gap-1 pl-2 drag-region ${
                    window.api.platform === 'win32' ? '' : 'pr-4'
                  }`}
                  style={{
                    width: `${rightPaneDisplayWidth}px`,
                    maxWidth: `calc(100% - ${!isLeftCollapsed ? `${effectiveLeftDisplayWidth}px - 10px` : '5px'} - ${WORKBENCH_MIN_EDITOR_WIDTH}px)`
                  }}
                >
                  <div className="flex-1 min-w-[4px] h-full drag-region" />
                  <div className="flex items-center gap-1 shrink-0 no-drag">
                    <UpdateBadge hidden={updateBadgeHidden} onDismiss={handleDismissUpdateBadge} />
                    <WorkbenchPaneToggles />
                    {window.api.platform === 'darwin' && renderEntryButtons(rightPaneDisplayWidth < 360)}
                  </div>
                  {window.api.platform === 'win32' && windowsCaptionButtons}
                </div>
              </>
            ) : (
              <div
                className={`h-full shrink-0 flex items-center gap-1 pl-1.5 drag-region ${
                  window.api.platform === 'win32' ? '' : 'pr-4'
                }`}
              >
                <div className="flex items-center gap-1 shrink-0 no-drag">
                  <UpdateBadge hidden={updateBadgeHidden} onDismiss={handleDismissUpdateBadge} />
                  <WorkbenchPaneToggles />
                  {window.api.platform === 'darwin' && renderEntryButtons(!isWideWindow)}
                </div>
                {window.api.platform === 'win32' && windowsCaptionButtons}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="relative z-10 flex items-center gap-3 select-none drag-region h-full">
              {currentPage === 'settings' ? settingsBackButton : (
                <>
                  <div className="flex items-center gap-3 drag-region">
                    {modeSwitcher}
                  </div>
                  {window.api.platform !== 'darwin' && renderEntryButtons(false)}
                </>
              )}
            </div>

            {/* 居中的窗口布局或总结模式控件；自由工作台模式替换为单胶囊 */}
            <div className="relative z-10 flex justify-center drag-region h-full items-center">
              {currentPage === 'main' && productMode === 'free_workbench' ? (
                <FreeTopPill />
              ) : currentPage === 'main' && productMode !== 'debate' ? (
                <div
                  className="flex items-center p-[2px] gap-[2px] glass-panel shadow-soft rounded-full transition-opacity no-drag"
                  title="切换窗口数量"
                >
                  {((productMode === 'task_assignment' ? ['two', 'three', 'four'] : ['one', 'two', 'three', 'four']) as DisplayMode[]).map(mode => {
                    const isSessionActive = !isNewSession || textInserted
                    let isDisabled = false
                    if (isSessionActive && activeModels.length > 0) {
                      const modeCount = mode === 'one' ? 1 : mode === 'two' ? 2 : mode === 'three' ? 3 : 4
                      if (modeCount > activeModels.length) {
                        isDisabled = true
                      }
                    }
                    return (
                      <button
                        key={mode}
                        type="button"
                        disabled={isDisabled}
                        title={isDisabled ? `当前会话锁定了 ${activeModels.length} 个模型，无法增加窗口` : ''}
                        onClick={() => {
                          setDisplayMode(mode)
                          resetPaneRatios()
                        }}
                        className={`w-8 h-[22px] flex flex-col items-center justify-center rounded-full transition-all duration-200 border ${displayMode === mode
                            ? 'bg-blue-50/80 text-primary border-blue-200 shadow-sm dark:border-blue-400/30 dark:bg-blue-500/15 dark:text-blue-300'
                            : isDisabled ? 'opacity-30 cursor-not-allowed border-transparent text-text-secondary' : 'border-transparent text-text-secondary hover:text-primary hover:bg-white/50 dark:hover:bg-white/10'
                          }`}
                      >
                        <div className={`w-[18px] h-2.5 border-[1.5px] border-current rounded-[2px] ${mode === 'four' ? 'grid grid-cols-2 grid-rows-2' : mode === 'two' ? 'flex' : mode === 'three' ? 'flex' : ''}`}>
                          {mode === 'two' && <><div className="flex-1 border-r-[1.5px] border-current" /><div className="flex-1" /></>}
                          {mode === 'three' && <><div className="flex-1 border-r-[1.5px] border-current" /><div className="flex-1 border-r-[1.5px] border-current" /><div className="flex-1" /></>}
                          {mode === 'four' && <><div className="border-r-[1.5px] border-b-[1.5px] border-current" /><div className="border-b-[1.5px] border-current" /><div className="border-r-[1.5px] border-current" /><div /></>}
                        </div>
                      </button>
                    )
                  })}
                </div>
              ) : null}
            </div>

            {window.api.platform === 'win32' ? (
              <div className="relative z-20 -mr-4 flex h-full min-w-[138px] items-center justify-end drag-region">
                <UpdateBadge className="mr-2" hidden={updateBadgeHidden} onDismiss={handleDismissUpdateBadge} />
                {windowsCaptionButtons}
              </div>
            ) : (
              <div className="relative z-10 min-w-[120px] drag-region h-full flex items-center justify-end gap-1">
                <UpdateBadge hidden={updateBadgeHidden} onDismiss={handleDismissUpdateBadge} />
                {currentPage !== 'settings' && renderEntryButtons(false)}
              </div>
            )}
          </>
        )}
      </div>
      <main className="flex-1 overflow-hidden">
        {children}
      </main>
      <CustomContextMenu />
      <WebClipContextFlow />
      <VersionOnboardingModal />
      <UpdateModal />
      {updateBadgeToastVisible && (
        <UpdateBadgeHiddenToast
          onOpenSettings={openUpdateSettingsFromToast}
          onDismiss={dismissUpdateBadgeToast}
        />
      )}
      <UpdateBadgeRevealOnProgress hidden={updateBadgeHidden} onReveal={clearUpdateBadgeDismissal} />
      <UpdateQuitFreeze />
      <AgentSettingsDialog isOpen={agentSettingsOpen} onClose={closeAgentSettings} />
    </div>
  )
}

export default Layout
