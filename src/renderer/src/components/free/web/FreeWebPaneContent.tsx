// 自由工作台网页面板（web）：内嵌多标签浏览器
//
// 结构（对齐原型 free-workbench-prototype.html 的 renderWebPane）：
//   顶部标签条（拖拽把手 + 标签列表 + 新建 + 关闭插槽）
//   地址栏（后退/前进/刷新 + URL 输入，Enter 导航，自动补协议/搜索回落）
//   内容区（活跃标签 webview / 新标签起始页）
//
// 内存治理（文档 7.1）：仅活跃 + 最近 1 个温备标签持有实体 <webview>，
// 其余真卸载，切回按 store 快照（url/scrollY）恢复——见 useWebTabLRU 与 FreeWebTabView。
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { createPortal } from 'react-dom'
import type { FreeWebPaneState, FreeWebTab } from '../../../../../shared/types/freeWorkbench'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
import { AppIcon } from '../../icons/AppIcon'
import FreeWebTabView, {
  type FreeWebTabNavState,
  type FreeWebTabViewHandle
} from './FreeWebTabView'
import FreeWebTabStrip from './FreeWebTabStrip'
import WebClipActions from './WebClipActions'
import { useWebTabLRU } from './useWebTabLRU'
import {
  DEFAULT_WEB_SEARCH_ENGINE,
  WEB_SEARCH_ENGINES,
  displayUrl,
  normalizeWebInput
} from './webTabUtils'
import { stepZoomFactor, zoomFactorToPercent } from '../../../../../shared/utils/webZoom'
import bingLogo from '../../../assets/logos/bing.ico'
import googleLogo from '../../../assets/logos/google.ico'

/** 搜索引擎品牌 logo（本地打包资源，不依赖网络） */
const SEARCH_ENGINE_LOGOS: Record<string, string> = {
  bing: bingLogo,
  google: googleLogo
}

export interface FreeWebPaneContentProps {
  paneId: string
  pane: FreeWebPaneState
  /** 面板拖拽把手 pointerdown（由 PaneHost 的 useFreePaneDrag 注入；缺省则标签条不可拖拽换位） */
  onDragPointerDown?: (event: React.PointerEvent) => void
  /** 双击标签条空白处（主控接 Zen 最大化切换） */
  onHeaderDoubleClick?: () => void
  /** 标签条右侧操作插槽（主控注入面板关闭按钮等） */
  headerActions?: React.ReactNode
}

const EMPTY_NAV_STATE: FreeWebTabNavState = {
  canGoBack: false,
  canGoForward: false,
  isLoading: false
}

function FreeWebPaneContentInner({
  paneId,
  pane,
  onDragPointerDown,
  onHeaderDoubleClick,
  headerActions
}: FreeWebPaneContentProps): JSX.Element {
  const webCloseTab = useFreeWorkbenchStore((s) => s.webCloseTab)
  const webNavigateTab = useFreeWorkbenchStore((s) => s.webNavigateTab)

  const lru = useWebTabLRU(pane)

  // ── 链接路由：wcId → tabId 映射 + 主进程外链事件订阅 ──
  // 浏览器型面板的外链语义（区别于 AI 面板的"外链去系统浏览器"）：
  // - 普通链接点击 → 当前标签内导航（webNavigateTab 写 store，reactiveUrl 链路驱动 webview）；
  // - target=_blank / window.open → 面板内新开标签并激活（webAddTab 携带 url）。
  // wcId 映射仅本面板内部使用；事件订阅挂全局监听器，命中本面板的 wcId 才处理。
  const wcIdToTabRef = useRef(new Map<number, string>())
  const handleTabWebviewReady = useCallback((tabId: string, wcId: number): void => {
    // 同一标签反复休眠/重挂载会产生新 wcId：旧键已随旧 webContents 销毁成为死键，
    // 登记新键时按 tabId 反向清理，配合下方关闭标签清理保证映射表只进不膨胀
    for (const [existingWcId, existingTabId] of wcIdToTabRef.current) {
      if (existingTabId === tabId && existingWcId !== wcId) {
        wcIdToTabRef.current.delete(existingWcId)
      }
    }
    wcIdToTabRef.current.set(wcId, tabId)
  }, [])

  useEffect(() => {
    const unsubscribe = window.api.onWebviewOpenLinkInternal((data) => {
      const tabId = wcIdToTabRef.current.get(data.wcId)
      if (!tabId) return
      const url = typeof data.url === 'string' ? data.url.trim() : ''
      if (!url || !/^https?:\/\//i.test(url)) return
      const state = useFreeWorkbenchStore.getState()
      const paneNow = state.panes[paneId]
      if (!paneNow || paneNow.type !== 'web') return
      if (!paneNow.tabs.some((t) => t.id === tabId)) return
      if (data.newTab) {
        state.webAddTab(paneId, url)
      } else {
        state.webNavigateTab(paneId, tabId, url)
      }
    })
    return unsubscribe
  }, [paneId])

  // 标签关闭/卸载时回收 wcId 映射（gc：映射条目极少，宽松清理即可）
  useEffect(() => {
    const alive = new Set(pane.tabs.map((t) => t.id))
    for (const [wcId, tabId] of wcIdToTabRef.current) {
      if (!alive.has(tabId)) wcIdToTabRef.current.delete(wcId)
    }
  }, [pane.tabs])

  const activeTab = useMemo(
    () => pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0],
    [pane.tabs, pane.activeTabId]
  )

  // ── 地址栏状态：各标签导航状态缓存 + 当前活跃展示态 ──
  const navCacheRef = useRef(new Map<string, FreeWebTabNavState>())
  const [activeNav, setActiveNav] = useState<FreeWebTabNavState>(EMPTY_NAV_STATE)
  const activeTabIdRef = useRef(pane.activeTabId)
  activeTabIdRef.current = pane.activeTabId

  const handleNavStateChange = useCallback(
    (tabId: string, state: FreeWebTabNavState): void => {
      navCacheRef.current.set(tabId, state)
      if (tabId === activeTabIdRef.current) {
        setActiveNav((prev) =>
          prev.canGoBack === state.canGoBack &&
          prev.canGoForward === state.canGoForward &&
          prev.isLoading === state.isLoading
            ? prev
            : state
        )
      }
    },
    []
  )

  useEffect(() => {
    setActiveNav(navCacheRef.current.get(pane.activeTabId) ?? EMPTY_NAV_STATE)
    // 顺带回收已关闭标签的导航状态缓存
    const alive = new Set(pane.tabs.map((t) => t.id))
    for (const key of navCacheRef.current.keys()) {
      if (!alive.has(key)) navCacheRef.current.delete(key)
    }
  }, [pane.activeTabId, pane.tabs])

  // favicon 为运行时状态（不进持久化契约），重启后随首个 page-favicon-updated 重新采集
  const [favicons, setFavicons] = useState<Record<string, string>>({})
  const handleFaviconChange = useCallback((tabId: string, favicon: string | null): void => {
    setFavicons((prev) => {
      if (favicon) {
        if (prev[tabId] === favicon) return prev
        return { ...prev, [tabId]: favicon }
      }
      if (!(tabId in prev)) return prev
      const next = { ...prev }
      delete next[tabId]
      return next
    })
  }, [])

  // favicon 缓存同步修剪：标签关闭后其图标键再无消费者，
  // 不清理会让该表随开关标签长期累积（favicon URL 含 data: 时单键可达数十 KB）
  useEffect(() => {
    const alive = new Set(pane.tabs.map((t) => t.id))
    setFavicons((prev) => {
      const staleKeys = Object.keys(prev).filter((key) => !alive.has(key))
      if (staleKeys.length === 0) return prev
      const next = { ...prev }
      for (const key of staleKeys) delete next[key]
      return next
    })
  }, [pane.tabs])

  // 复制链接按钮的短暂勾选反馈（视觉语义足够，不上 toast 文案）
  const [copied, setCopied] = useState(false)
  const copiedTimerRef = useRef<number | null>(null)
  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
    }
  }, [])

  // ── 地址栏输入：受控 + 未聚焦时跟随标签 URL ──
  const [urlInput, setUrlInput] = useState('')
  const urlFocusedRef = useRef(false)
  useEffect(() => {
    if (!urlFocusedRef.current) {
      setUrlInput(activeTab ? displayUrl(activeTab.url) : '')
    }
  }, [activeTab?.id, activeTab?.url])

  const navigateActiveTab = useCallback(
    (raw: string): void => {
      if (!activeTab) return
      const engine = useFreeWorkbenchStore.getState().webSearchEngine
      const target = normalizeWebInput(raw, engine)
      if (!target) return
      const handle = lru.getTabHandle(activeTab.id)
      // 同 URL 输入等同 Chrome 的重新加载；休眠标签则按新导航落 store（reactiveUrl 管道接管）
      if (target === activeTab.url && handle && !activeTab.isHibernated) {
        handle.reload()
        return
      }
      webNavigateTab(paneId, activeTab.id, target)
    },
    [activeTab, lru, webNavigateTab, paneId]
  )

  // 标签关闭无二次确认（用户裁决 2026-11-29：确认弹窗只保留在关闭整个面板层级，
  // 关闭单个标签与常规浏览器语义一致，直接关闭；标签 URL 本身有持久化可找回）
  const requestCloseTab = useCallback(
    (tab: FreeWebTab): void => {
      if (pane.tabs.length <= 1) return
      webCloseTab(paneId, tab.id)
    },
    [pane.tabs.length, paneId, webCloseTab]
  )

  // 焦点快捷键路由（第五章 Layer 2）：Ctrl+W 关活跃标签 / Ctrl+F 页内查找。
  // 事件由 FreeWorkbenchPage 的 capture 阶段监听器按 activeFocusedPaneId 分发，
  // 仅当本面板为最后聚焦面板时才会收到——多开 web 面板不会误关误查。
  useEffect(() => {
    const onCloseTab = (event: Event): void => {
      const detail = (event as CustomEvent<{ paneId: string }>).detail
      if (!detail || detail.paneId !== paneId) return
      const current = useFreeWorkbenchStore.getState().panes[paneId]
      if (!current || current.type !== 'web') return
      const tab = current.tabs.find((t) => t.id === current.activeTabId)
      if (tab) requestCloseTab(tab)
    }
    const onOpenFind = (event: Event): void => {
      const detail = (event as CustomEvent<{ paneId: string }>).detail
      if (!detail || detail.paneId !== paneId) return
      const current = useFreeWorkbenchStore.getState().panes[paneId]
      if (!current || current.type !== 'web') return
      const handle = lru.getTabHandle(current.activeTabId)
      handle?.openFindBar()
    }
    window.addEventListener('free-web-close-tab', onCloseTab)
    window.addEventListener('free-web-open-find', onOpenFind)
    return () => {
      window.removeEventListener('free-web-close-tab', onCloseTab)
      window.removeEventListener('free-web-open-find', onOpenFind)
    }
  }, [paneId, lru, requestCloseTab])

  const activeHandle = activeTab ? lru.getTabHandle(activeTab.id) : undefined
  const canUseNavButtons = Boolean(activeTab?.url) && !activeTab?.isHibernated
  const showStartPage = Boolean(activeTab && !activeTab.url)

  // ── 页面缩放（Chrome 对齐）──
  // 单一事实源：FreeWebTab.zoomFactor（store 持久化 + 跨 host 自动重置）。
  // 四路输入全部收敛到 applyZoomStep/applyZoomReset：
  //   1. webview 内 Ctrl+滚轮/捏合（guest 注入 → console-message → 主进程 → 本面板）；
  //   2. webview 内 Ctrl+=/-/0（主进程 before-input-event 转发）；
  //   3. 宿主区（地址栏/标签条/边沿）Ctrl+滚轮与键盘（free-web-zoom 自定义事件路由）；
  //   4. 地址栏放大镜弹层按钮。
  const activeZoomFactor = activeTab?.zoomFactor ?? 1

  const applyZoomStep = useCallback(
    (direction: 'in' | 'out', count = 1): void => {
      const state = useFreeWorkbenchStore.getState()
      const paneNow = state.panes[paneId]
      if (!paneNow || paneNow.type !== 'web') return
      const tabNow = paneNow.tabs.find((t) => t.id === paneNow.activeTabId)
      if (!tabNow) return
      let factor = tabNow.zoomFactor ?? 1
      for (let i = 0; i < Math.max(1, count); i += 1) {
        factor = stepZoomFactor(factor, direction)
      }
      state.webSetTabZoom(paneId, tabNow.id, factor)
    },
    [paneId]
  )

  const applyZoomReset = useCallback((): void => {
    const state = useFreeWorkbenchStore.getState()
    const paneNow = state.panes[paneId]
    if (!paneNow || paneNow.type !== 'web') return
    const tabNow = paneNow.tabs.find((t) => t.id === paneNow.activeTabId)
    if (!tabNow) return
    if ((tabNow.zoomFactor ?? 1) !== 1) {
      state.webSetTabZoom(paneId, tabNow.id, 1)
    }
  }, [paneId])

  // webview 内缩放手势（主进程 wcId 路由）：steps 为滚轮合并步数，action 为键盘方向
  useEffect(() => {
    const unsubscribe = window.api.onWebviewZoomGesture((data) => {
      const tabId = wcIdToTabRef.current.get(data.wcId)
      if (!tabId) return
      const state = useFreeWorkbenchStore.getState()
      const paneNow = state.panes[paneId]
      if (!paneNow || paneNow.type !== 'web') return
      if (!paneNow.tabs.some((t) => t.id === tabId)) return
      if (typeof data.steps === 'number' && data.steps !== 0) {
        const direction = data.steps < 0 ? 'in' : 'out'
        applyZoomStep(direction, Math.abs(data.steps))
        return
      }
      if (data.action === 'in' || data.action === 'out') {
        applyZoomStep(data.action)
      } else if (data.action === 'reset') {
        applyZoomReset()
      }
    })
    return unsubscribe
  }, [paneId, applyZoomStep, applyZoomReset])

  // 宿主侧键盘缩放事件（FreeWorkbenchPage 按焦点面板路由的自定义事件）
  useEffect(() => {
    const onZoomKey = (event: Event): void => {
      const detail = (event as CustomEvent<{ paneId: string; action: 'in' | 'out' | 'reset' }>).detail
      if (!detail || detail.paneId !== paneId) return
      if (detail.action === 'reset') {
        applyZoomReset()
      } else {
        applyZoomStep(detail.action)
      }
    }
    window.addEventListener('free-web-zoom', onZoomKey)
    return () => window.removeEventListener('free-web-zoom', onZoomKey)
  }, [paneId, applyZoomStep, applyZoomReset])

  // 宿主区（面板 chrome/边沿）Ctrl+滚轮缩放：与 Chrome 一致——光标在浏览器 UI 上同样生效。
  // webview 内的滚轮不进宿主 DOM，由 guest 注入链覆盖，两路互不重叠。
  const rootRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    let accum = 0
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey) return
      event.preventDefault()
      accum += event.deltaY
      if (Math.abs(accum) >= 100) {
        applyZoomStep(accum > 0 ? 'out' : 'in')
        accum = 0
      }
    }
    root.addEventListener('wheel', onWheel, { passive: false })
    return () => root.removeEventListener('wheel', onWheel)
  }, [applyZoomStep])

  // ── 放大镜弹层（Chrome 对齐）：仅当缩放 ≠ 100% 时出现在地址栏右端；
  // 点击外部/Esc 消失，弹层内 +/- 点击不消失。
  const [zoomPopoverOpen, setZoomPopoverOpen] = useState(false)
  const zoomBtnRef = useRef<HTMLButtonElement | null>(null)
  const zoomPopoverRef = useRef<HTMLDivElement | null>(null)
  const zoomAnchorRect = zoomPopoverOpen ? zoomBtnRef.current?.getBoundingClientRect() ?? null : null
  useEffect(() => {
    if (!zoomPopoverOpen) return
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (
        !zoomPopoverRef.current?.contains(target) &&
        !zoomBtnRef.current?.contains(target)
      ) {
        setZoomPopoverOpen(false)
      }
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setZoomPopoverOpen(false)
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [zoomPopoverOpen])
  // 缩放回到 100% 时弹层失去存在意义（放大镜入口消失），同步收起
  useEffect(() => {
    if (activeZoomFactor === 1 && zoomPopoverOpen) setZoomPopoverOpen(false)
  }, [activeZoomFactor, zoomPopoverOpen])

  return (
    <div ref={rootRef} className="flex-1 min-h-0 flex flex-col bg-white/60">
      {/* ── 顶部标签条（复刻工作台文件标签栏行为模型） ── */}
      <FreeWebTabStrip
        paneId={paneId}
        pane={pane}
        favicons={favicons}
        onTabFaviconError={(tabId) => handleFaviconChange(tabId, null)}
        onDragPointerDown={onDragPointerDown}
        onHeaderDoubleClick={onHeaderDoubleClick}
        headerActions={headerActions}
      />

      {/* ── 地址栏 ── */}
      <div className="h-9 px-2.5 bg-white/80 border-b border-black/[0.06] flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => activeHandle?.goBack()}
          disabled={!canUseNavButtons || !activeNav.canGoBack}
          title="后退"
          className={`w-7 h-7 rounded-md flex items-center justify-center ${
            canUseNavButtons && activeNav.canGoBack
              ? 'text-gray-600 hover:bg-black/5'
              : 'text-gray-300 cursor-not-allowed'
          }`}
        >
          <AppIcon name="chevron_left" size={18} />
        </button>
        <button
          type="button"
          onClick={() => activeHandle?.goForward()}
          disabled={!canUseNavButtons || !activeNav.canGoForward}
          title="前进"
          className={`w-7 h-7 rounded-md flex items-center justify-center ${
            canUseNavButtons && activeNav.canGoForward
              ? 'text-gray-600 hover:bg-black/5'
              : 'text-gray-300 cursor-not-allowed'
          }`}
        >
          <AppIcon name="chevron_right" size={18} />
        </button>
        <button
          type="button"
          onClick={() => activeHandle?.reload()}
          disabled={!canUseNavButtons}
          title="刷新"
          className={`w-7 h-7 rounded-md flex items-center justify-center ${
            canUseNavButtons
              ? 'text-gray-600 hover:bg-black/5'
              : 'text-gray-300 cursor-not-allowed'
          }`}
        >
          <AppIcon name="refresh" size={18} />
        </button>

        <div className="flex-1 min-w-0 h-8 rounded-full bg-slate-100 border border-transparent focus-within:border-primary focus-within:bg-white flex items-center px-3 gap-1.5 transition-all">
          <input
            type="text"
            value={urlInput}
            placeholder="输入网址或搜索"
            spellCheck={false}
            onChange={(e) => setUrlInput(e.target.value)}
            onFocus={(e) => {
              urlFocusedRef.current = true
              e.target.select()
            }}
            onBlur={() => {
              urlFocusedRef.current = false
              setUrlInput(activeTab ? displayUrl(activeTab.url) : '')
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                navigateActiveTab(urlInput)
                e.currentTarget.blur()
              } else if (e.key === 'Escape') {
                e.currentTarget.blur()
              }
            }}
            className="flex-1 min-w-0 bg-transparent text-body font-mono text-gray-700 focus:outline-none"
          />
          {/* 缩放指示入口（Chrome 对齐）：仅当缩放 ≠ 100% 时出现，点击展开倍数调节弹层 */}
          {activeZoomFactor !== 1 && (
            <button
              ref={zoomBtnRef}
              type="button"
              onClick={() => setZoomPopoverOpen((v) => !v)}
              title="缩放选项"
              className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 transition-colors ${
                zoomPopoverOpen
                  ? 'text-primary bg-primary/10'
                  : 'text-gray-500 hover:text-gray-700 hover:bg-black/5'
              }`}
            >
              <AppIcon name="zoom_in" size={15} />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            const url = activeTab?.url
            if (!url) return
            // 走主进程剪贴板：webview 交互后宿主 document 常处失焦态，
            // 此时 navigator.clipboard.writeText 必然拒绝（复制静默失败）。
            void window.api.writeClipboardText(url).then((result) => {
              if (!result?.success) return
              setCopied(true)
              if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
              copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1200)
            }).catch(() => undefined)
          }}
          disabled={!activeTab?.url}
          title={copied ? '已复制' : '复制链接'}
          className={`w-7 h-7 rounded-md flex items-center justify-center shrink-0 ${
            activeTab?.url
              ? copied
                ? 'text-emerald-500'
                : 'text-gray-600 hover:bg-black/5'
              : 'text-gray-300 cursor-not-allowed'
          }`}
        >
          <AppIcon name={copied ? 'check' : 'content_copy'} size={16} />
        </button>
        <WebClipActions activeTab={activeTab} />
        <button
          type="button"
          onClick={() => {
            const url = activeTab?.url
            if (!url) return
            void window.api.openExternal(url).catch(() => undefined)
          }}
          disabled={!activeTab?.url}
          title="在系统浏览器中打开"
          className={`w-7 h-7 rounded-md flex items-center justify-center shrink-0 ${
            activeTab?.url
              ? 'text-gray-600 hover:bg-black/5'
              : 'text-gray-300 cursor-not-allowed'
          }`}
        >
          <AppIcon name="open_in_new" size={16} />
        </button>
      </div>

      {/* ── 内容区：标签 webview 池（宽限期内保活）+ 起始页 ── */}
      <div className="flex-1 min-h-0 relative">
        {pane.tabs.map((tab) => {
          if (!lru.shouldMountTab(tab.id)) return null
          return (
            <FreeWebTabView
              key={tab.id}
              ref={(handle: FreeWebTabViewHandle | null) => lru.registerTabHandle(tab.id, handle)}
              paneId={paneId}
              tab={tab}
              visible={tab.id === pane.activeTabId}
              onNavStateChange={handleNavStateChange}
              onFaviconChange={handleFaviconChange}
              onWebviewReady={handleTabWebviewReady}
            />
          )
        })}

        {showStartPage && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center p-6 web-start-bg">
            <div className="w-full max-w-[340px]">
              <div className="flex items-center h-10 rounded-full bg-white/85 border border-white px-4 gap-2 shadow-[0_1px_2px_rgba(15,23,42,0.06),0_6px_20px_-6px_rgba(59,130,246,0.22)] hover:bg-white hover:shadow-[0_1px_2px_rgba(15,23,42,0.08),0_10px_28px_-8px_rgba(59,130,246,0.3)] focus-within:bg-white focus-within:border-primary/70 focus-within:ring-4 focus-within:ring-primary/15 focus-within:shadow-[0_10px_28px_-8px_rgba(59,130,246,0.32)] transition-all">
                <AppIcon name="search" size={14} className="text-gray-400 shrink-0" />
                <input
                  type="text"
                  placeholder="输入网址或搜索"
                  spellCheck={false}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && e.currentTarget.value.trim()) {
                      e.preventDefault()
                      navigateActiveTab(e.currentTarget.value)
                    }
                  }}
                  className="flex-1 min-w-0 bg-transparent text-body text-gray-800 focus:outline-none"
                />
              </div>
              {/* 搜索引擎切换：纯图标入口（必应/谷歌），偏好全局持久化 */}
              <SearchEngineSwitch />
            </div>
          </div>
        )}
      </div>

      {/* ── 缩放弹层（Chrome 对齐）：减号 / 百分比 / 加号 / 全屏按钮；
          点击弹层外部或 Esc 消失，弹层内点击不消失 ── */}
      {zoomPopoverOpen && zoomAnchorRect &&
        createPortal(
          <div
            ref={zoomPopoverRef}
            style={{
              top: zoomAnchorRect.bottom + 6,
              left: Math.max(8, Math.min(window.innerWidth - 224, zoomAnchorRect.right - 216))
            }}
            className="fixed z-popover w-[216px] liquid-glass-menu rounded-xl py-1.5 select-none context-menu-animate context-menu-origin-top-right"
          >
            <div className="flex items-center gap-1 px-2">
              <button
                type="button"
                onClick={() => applyZoomStep('out')}
                title="缩小"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:bg-black/5 transition-colors"
              >
                <AppIcon name="remove" size={17} />
              </button>
              <span className="flex-1 text-center text-label font-medium text-gray-700 tabular-nums">
                {zoomFactorToPercent(activeZoomFactor)}%
              </span>
              <button
                type="button"
                onClick={() => applyZoomStep('in')}
                title="放大"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:bg-black/5 transition-colors"
              >
                <AppIcon name="add" size={17} />
              </button>
              <div className="w-px h-5 bg-black/10 mx-1 shrink-0" aria-hidden="true" />
              <button
                type="button"
                onClick={() => {
                  setZoomPopoverOpen(false)
                  useFreeWorkbenchStore.getState().toggleMaximize(paneId)
                }}
                title="全屏显示"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 hover:bg-black/5 transition-colors"
              >
                <AppIcon
                  name={
                    useFreeWorkbenchStore.getState().maximizedPaneId === paneId
                      ? 'compress'
                      : 'center_focus_strong'
                  }
                  size={16}
                />
              </button>
            </div>
          </div>,
          document.body
        )}

    </div>
  )
}

/** 起始页搜索引擎切换：品牌 logo + 名称并列成组（必应默认），选中项用主色 chip 表达 */
function SearchEngineSwitch(): JSX.Element {
  const engine = useFreeWorkbenchStore((s) => s.webSearchEngine) || DEFAULT_WEB_SEARCH_ENGINE
  const setWebSearchEngine = useFreeWorkbenchStore((s) => s.setWebSearchEngine)
  return (
    <div className="mt-2.5 flex items-center justify-center gap-1.5">
      {Object.entries(WEB_SEARCH_ENGINES).map(([key, meta]) => {
        const selected = engine === key
        return (
          <button
            key={key}
            type="button"
            onClick={() => setWebSearchEngine(key)}
            className={`h-6 pl-1.5 pr-2.5 rounded-full text-caption font-medium flex items-center gap-1.5 transition-colors ${
              selected
                ? 'bg-primary/10 text-primary'
                : 'text-gray-400 hover:text-gray-600 hover:bg-black/[0.04]'
            }`}
          >
            {SEARCH_ENGINE_LOGOS[key] && (
              <img
                src={SEARCH_ENGINE_LOGOS[key]}
                alt=""
                className="w-3.5 h-3.5 rounded-[3px] object-contain shrink-0"
                draggable={false}
              />
            )}
            {meta.label}
          </button>
        )
      })}
    </div>
  )
}

const FreeWebPaneContent = memo(FreeWebPaneContentInner)
export default FreeWebPaneContent
