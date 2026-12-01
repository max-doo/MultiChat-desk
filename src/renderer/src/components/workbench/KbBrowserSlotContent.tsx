// 知识库侧边栏「浏览器」类型内容（redesign）
//
// 复用自由工作台 web 栈下层件（FreeWebTabStrip/FreeWebTabView/useWebTabLRU），
// 状态落在 workbenchStore 槽位切片（kbBrowserSlotStore 适配）：
// 多标签 + LRU 温备 + 缩放记忆 + 外链面板内导航全套继承；
// 与自由面板的能力差只有两处刻意裁剪：无面板最大化（槽位无 Zen 语义）、
// 无 Ctrl+W/F 焦点路由（知识库无 free 的焦点分发基建）。
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type { FreeWebPaneState } from '../../../../shared/types/freeWorkbench'
import type { KbSlotId } from '../../store/workbenchStore'
import { useWorkbenchStore } from '../../store/workbenchStore'
import { useFreeWorkbenchStore } from '../../store/freeWorkbenchStore'
import { AppIcon } from '../icons/AppIcon'
import FreeWebTabView, {
  type FreeWebTabNavState,
  type FreeWebTabViewHandle
} from '../free/web/FreeWebTabView'
import FreeWebTabStrip from '../free/web/FreeWebTabStrip'
import { useWebTabLRU } from '../free/web/useWebTabLRU'
import { WebTabStoreProvider } from '../free/web/webTabStoreContext'
import {
  DEFAULT_WEB_SEARCH_ENGINE,
  WEB_SEARCH_ENGINES,
  displayUrl,
  normalizeWebInput
} from '../free/web/webTabUtils'
import { stepZoomFactor, zoomFactorToPercent } from '../../../../shared/utils/webZoom'
import { createKbBrowserBinding, ensureKbBrowserSeeded, kbBrowserPaneKey } from './kbBrowserSlotStore'
import { createPortal } from 'react-dom'
import bingLogo from '../../assets/logos/bing.ico'
import googleLogo from '../../assets/logos/google.ico'

const SEARCH_ENGINE_LOGOS: Record<string, string> = {
  bing: bingLogo,
  google: googleLogo
}

const EMPTY_NAV_STATE: FreeWebTabNavState = {
  canGoBack: false,
  canGoForward: false,
  isLoading: false
}

interface KbBrowserSlotContentProps {
  slotId: KbSlotId
  /** 槽位 chrome 注入：类型徽章（标签条最左侧） */
  headerLeading?: React.ReactNode
  /** 槽位 chrome 注入：分栏/关闭按钮（标签条右侧操作位） */
  headerActions?: React.ReactNode
}

function KbBrowserSlotContentInner({
  slotId,
  headerLeading,
  headerActions
}: KbBrowserSlotContentProps): JSX.Element {
  const snapshot = useWorkbenchStore((s) => s.slotBrowser[slotId])

  // 首次转浏览器类型播种空白起始页（幂等，strict-mode 双调用安全）
  useEffect(() => {
    ensureKbBrowserSeeded(slotId)
  }, [slotId])

  // binding 引用固定：slotId 不变即稳定，LRU/标签视图的 effect 不反复重跑
  const binding = useMemo(() => createKbBrowserBinding(slotId), [slotId])
  const paneId = useMemo(() => kbBrowserPaneKey(slotId), [slotId])

  // FreeWebPaneState 形状适配：type:'web' 仅类型系统需要，内容即快照本身
  const pane = useMemo<FreeWebPaneState>(
    () => ({
      id: paneId,
      type: 'web',
      tabs: snapshot?.tabs ?? [],
      activeTabId: snapshot?.activeTabId ?? ''
    }),
    [paneId, snapshot]
  )

  // LRU 消费显式传 binding：本 hook 与下方 Provider 同层，context 解析不到注入值
  const lru = useWebTabLRU(pane, binding)

  // ── 链接路由：wcId → tabId 映射 + 主进程外链事件订阅（面板内导航/新开标签） ──
  const wcIdToTabRef = useRef(new Map<number, string>())
  const handleTabWebviewReady = useCallback((tabId: string, wcId: number): void => {
    wcIdToTabRef.current.set(wcId, tabId)
  }, [])

  useEffect(() => {
    const unsubscribe = window.api.onWebviewOpenLinkInternal((data) => {
      const tabId = wcIdToTabRef.current.get(data.wcId)
      if (!tabId) return
      const url = typeof data.url === 'string' ? data.url.trim() : ''
      if (!url || !/^https?:\/\//i.test(url)) return
      const paneNow = binding.reader.getPane()
      if (!paneNow) return
      if (!paneNow.tabs.some((t) => t.id === tabId)) return
      if (data.newTab) {
        binding.actions.webAddTab(url)
      } else {
        binding.actions.webNavigateTab(tabId, url)
      }
    })
    return unsubscribe
  }, [binding])

  // 标签关闭/卸载时回收 wcId 映射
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

  // ── 地址栏状态 ──
  const navCacheRef = useRef(new Map<string, FreeWebTabNavState>())
  const [activeNav, setActiveNav] = useState<FreeWebTabNavState>(EMPTY_NAV_STATE)
  const activeTabIdRef = useRef(pane.activeTabId)
  activeTabIdRef.current = pane.activeTabId

  const handleNavStateChange = useCallback((tabId: string, state: FreeWebTabNavState): void => {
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
  }, [])

  useEffect(() => {
    setActiveNav(navCacheRef.current.get(pane.activeTabId) ?? EMPTY_NAV_STATE)
    const alive = new Set(pane.tabs.map((t) => t.id))
    for (const key of navCacheRef.current.keys()) {
      if (!alive.has(key)) navCacheRef.current.delete(key)
    }
  }, [pane.activeTabId, pane.tabs])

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

  const [copied, setCopied] = useState(false)
  const copiedTimerRef = useRef<number | null>(null)
  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
    }
  }, [])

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
      // 搜索引擎偏好与自由工作台全局共享（用户级偏好而非面板级）
      const engine = useFreeWorkbenchStore.getState().webSearchEngine
      const target = normalizeWebInput(raw, engine)
      if (!target) return
      const handle = lru.getTabHandle(activeTab.id)
      if (target === activeTab.url && handle && !activeTab.isHibernated) {
        handle.reload()
        return
      }
      binding.actions.webNavigateTab(activeTab.id, target)
    },
    [activeTab, lru, binding]
  )

  const activeHandle = activeTab ? lru.getTabHandle(activeTab.id) : undefined
  const canUseNavButtons = Boolean(activeTab?.url) && !activeTab?.isHibernated
  const showStartPage = Boolean(activeTab && !activeTab.url)

  // ── 页面缩放（Chrome 对齐，逻辑对齐 FreeWebPaneContent 裁剪全屏按钮） ──
  const activeZoomFactor = activeTab?.zoomFactor ?? 1

  const applyZoomStep = useCallback(
    (direction: 'in' | 'out', count = 1): void => {
      const paneNow = binding.reader.getPane()
      if (!paneNow) return
      const tabNow = paneNow.tabs.find((t) => t.id === paneNow.activeTabId)
      if (!tabNow) return
      let factor = tabNow.zoomFactor ?? 1
      for (let i = 0; i < Math.max(1, count); i += 1) {
        factor = stepZoomFactor(factor, direction)
      }
      binding.actions.webSetTabZoom(tabNow.id, factor)
    },
    [binding]
  )

  const applyZoomReset = useCallback((): void => {
    const paneNow = binding.reader.getPane()
    if (!paneNow) return
    const tabNow = paneNow.tabs.find((t) => t.id === paneNow.activeTabId)
    if (!tabNow) return
    if ((tabNow.zoomFactor ?? 1) !== 1) {
      binding.actions.webSetTabZoom(tabNow.id, 1)
    }
  }, [binding])

  // webview 内缩放手势（主进程 wcId 路由）
  useEffect(() => {
    const unsubscribe = window.api.onWebviewZoomGesture((data) => {
      const tabId = wcIdToTabRef.current.get(data.wcId)
      if (!tabId) return
      const paneNow = binding.reader.getPane()
      if (!paneNow) return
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
  }, [binding, applyZoomStep, applyZoomReset])

  // 宿主区 Ctrl+滚轮缩放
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

  // ── 放大镜弹层 ──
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
  useEffect(() => {
    if (activeZoomFactor === 1 && zoomPopoverOpen) setZoomPopoverOpen(false)
  }, [activeZoomFactor, zoomPopoverOpen])

  return (
    <WebTabStoreProvider value={binding}>
      <div ref={rootRef} className="flex-1 min-h-0 flex flex-col h-full bg-white/60 dark:bg-gray-900">
        {/* 顶部标签条：徽章注入最左，分栏/关闭注入右侧操作位 */}
        <FreeWebTabStrip
          paneId={paneId}
          pane={pane}
          favicons={favicons}
          onTabFaviconError={(tabId) => handleFaviconChange(tabId, null)}
          headerLeading={headerLeading}
          headerActions={headerActions}
          kbCompactHeader={true}
        />

        {/* 地址栏 */}
        <div className="h-9 px-2.5 bg-white/80 dark:bg-gray-900 border-b border-black/[0.06] dark:border-white/5 flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => activeHandle?.goBack()}
            disabled={!canUseNavButtons || !activeNav.canGoBack}
            title="后退"
            className={`w-7 h-7 rounded-md flex items-center justify-center ${
              canUseNavButtons && activeNav.canGoBack
                ? 'text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10'
                : 'text-gray-300 dark:text-gray-600 cursor-not-allowed'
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
                ? 'text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10'
                : 'text-gray-300 dark:text-gray-600 cursor-not-allowed'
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
                ? 'text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10'
                : 'text-gray-300 dark:text-gray-600 cursor-not-allowed'
            }`}
          >
            <AppIcon name="refresh" size={18} />
          </button>

          <div className="flex-1 min-w-0 h-8 rounded-full bg-slate-100 dark:bg-white/[0.06] border border-transparent focus-within:border-primary focus-within:bg-white dark:focus-within:bg-gray-800 flex items-center px-3 gap-1.5 transition-all">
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
              className="flex-1 min-w-0 bg-transparent text-body font-mono text-gray-700 dark:text-gray-200 focus:outline-none"
            />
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
                  : 'text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10'
                : 'text-gray-300 dark:text-gray-600 cursor-not-allowed'
            }`}
          >
            <AppIcon name={copied ? 'check' : 'content_copy'} size={16} />
          </button>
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
                ? 'text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10'
                : 'text-gray-300 dark:text-gray-600 cursor-not-allowed'
            }`}
          >
            <AppIcon name="open_in_new" size={16} />
          </button>
        </div>

        {/* 内容区：标签 webview 池 + 起始页 */}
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
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center p-6 bg-white/95 dark:bg-gray-900/95">
              <div className="w-full max-w-[340px]">
                <div className="flex items-center h-9 rounded-full bg-slate-100 dark:bg-white/[0.06] border border-slate-200 dark:border-white/10 px-3.5 gap-2 focus-within:border-primary focus-within:bg-white dark:focus-within:bg-gray-800 transition-all">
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
                    className="flex-1 min-w-0 bg-transparent text-body text-gray-800 dark:text-gray-200 focus:outline-none"
                  />
                </div>
                <SearchEngineSwitch />
              </div>
            </div>
          )}
        </div>

        {/* 缩放弹层：减号/百分比/加号（裁剪自由面板的全屏按钮，槽位无 Zen 语义） */}
        {zoomPopoverOpen && zoomAnchorRect &&
          createPortal(
            <div
              ref={zoomPopoverRef}
              style={{
                top: zoomAnchorRect.bottom + 6,
                left: Math.max(8, Math.min(window.innerWidth - 224, zoomAnchorRect.right - 216))
              }}
              className="fixed z-popover w-[150px] liquid-glass-menu rounded-xl py-1.5 select-none context-menu-animate context-menu-origin-top-right"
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
                <span className="flex-1 text-center text-label font-medium text-gray-700 dark:text-gray-200 tabular-nums">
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
              </div>
            </div>,
            document.body
          )}
      </div>
    </WebTabStoreProvider>
  )
}

/** 起始页搜索引擎切换（与自由工作台共享用户级偏好） */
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

const KbBrowserSlotContent = memo(KbBrowserSlotContentInner)
export default KbBrowserSlotContent
