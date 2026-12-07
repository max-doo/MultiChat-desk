// 共享浏览器界面（编辑区网页标签与侧边浏览器槽位共用）
//
// 由 KbBrowserSlotContent 抽取：除标签条以外的全部内容——
// wcId → tabId 映射与页内链接订阅、导航状态缓存、图标与发声状态、地址栏、
// 缩放手势与 Ctrl+滚轮缩放、缩放弹层、网页池与起始页。
// 侧边栏经 renderTabStrip 注入 FreeWebTabStrip 标签条；编辑区不传标签条，
// 因为网页本身就是编辑区标签栏的一个标签，不再嵌套第二层浏览器标签条。
//
// surfaceVisible 语义：宿主整体是否在屏。侧边槽位恒 true（沿用既有登记语义）；
// 编辑区显示文件时为 false——此时 webview 保持挂载（display:none 保活）但注销
// browser-use 目标登记，Agent 无法在后台操作用户看不到的页面。
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type { FreeWebPaneState } from '../../../../shared/types/freeWorkbench'
import { useFreeWorkbenchStore } from '../../store/freeWorkbenchStore'
import { AppIcon } from '../icons/AppIcon'
import FreeWebTabView, {
  type FreeWebTabNavState,
  type FreeWebTabViewHandle
} from '../free/web/FreeWebTabView'
import { useWebTabLRU } from '../free/web/useWebTabLRU'
import { WebTabStoreProvider, type WebTabStoreBinding } from '../free/web/webTabStoreContext'
import { displayUrl, normalizeWebInput } from '../free/web/webTabUtils'
import { BrowserBookmarkControl } from '../free/web/bookmarks/BrowserBookmarkControl'
import { BrowserStartPage } from '../free/web/bookmarks/BrowserStartPage'
import WebClipActions from '../webclip/WebClipActions'
import { workbenchWebClipAdapter } from '../webclip/workbenchWebClipAdapter'
import { stepZoomFactor, zoomFactorToPercent } from '../../../../shared/utils/webZoom'
import { createPortal } from 'react-dom'
import { markBrowserNavigation } from '../../services/browserHistoryBridge'

const EMPTY_NAV_STATE: FreeWebTabNavState = {
  canGoBack: false,
  canGoForward: false,
  isLoading: false
}

export interface KbBrowserSurfaceProps {
  paneId: string
  binding: WebTabStoreBinding
  pane: FreeWebPaneState
  /** 宿主整体是否在屏；编辑区显示文件时为 false */
  surfaceVisible: boolean
  /** 侧边栏使用紧凑起始页 */
  compactStartPage: boolean
  /** 侧边栏注入标签条；编辑区不传 */
  renderTabStrip?: (ctx: {
    favicons: Record<string, string>
    audibleTabs: Record<string, boolean>
    getTabHandle: (tabId: string) => FreeWebTabViewHandle | undefined
    onTabFaviconError: (tabId: string) => void
  }) => React.ReactNode
}

function KbBrowserSurfaceInner({
  paneId,
  binding,
  pane,
  surfaceVisible,
  compactStartPage,
  renderTabStrip
}: KbBrowserSurfaceProps): JSX.Element {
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
        binding.actions.webAddTab(url, data.source)
      } else {
        binding.actions.webNavigateTab(tabId, url, data.source)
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

  // favicon 跟随标签快照持久化；这里仅投影成标签条消费的 map
  const favicons = useMemo(() => {
    const next: Record<string, string> = {}
    for (const tab of pane.tabs) {
      if (tab.favicon) next[tab.id] = tab.favicon
    }
    return next
  }, [pane.tabs])
  const handleFaviconChange = useCallback(
    (tabId: string, favicon: string | null): void => {
      binding.actions.webUpdateTabMeta(tabId, { favicon })
    },
    [binding]
  )

  // 发声标签状态（喇叭图标）：与 FreeWebPaneContent 同一接线模型，纯 UI 瞬态不落快照。
  const [audibleTabs, setAudibleTabs] = useState<Record<string, boolean>>({})
  const handleAudibleChange = useCallback((tabId: string, audible: boolean): void => {
    setAudibleTabs((prev) => {
      if ((prev[tabId] === true) === audible) return prev
      const next = { ...prev }
      if (audible) {
        next[tabId] = true
      } else {
        delete next[tabId]
      }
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
      binding.actions.webNavigateTab(activeTab.id, target, 'user')
    },
    [activeTab, lru, binding]
  )

  const openBrowserUrl = useCallback(
    (url: string, disposition: 'current' | 'new-tab'): void => {
      if (!activeTab || disposition === 'new-tab') {
        binding.actions.webAddTab(url, 'user')
        return
      }
      binding.actions.webNavigateTab(activeTab.id, url, 'user')
    },
    [activeTab, binding]
  )

  const activeHandle = activeTab ? lru.getTabHandle(activeTab.id) : undefined
  const canUseNavButtons = Boolean(activeTab?.url) && !activeTab?.isHibernated
  const showStartPage = Boolean(activeTab && !activeTab.url)

  // ── 页面缩放（Chrome 对齐） ──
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

  const handleTabFaviconError = useCallback(
    (tabId: string): void => {
      handleFaviconChange(tabId, null)
    },
    [handleFaviconChange]
  )

  return (
    <WebTabStoreProvider value={binding}>
      <div ref={rootRef} className="relative flex-1 min-h-0 flex flex-col h-full bg-white/60 dark:bg-gray-900">
        {renderTabStrip?.({
          favicons,
          audibleTabs,
          getTabHandle: lru.getTabHandle,
          onTabFaviconError: handleTabFaviconError
        })}

        {/* 地址栏 */}
        <div className="h-9 px-2.5 bg-white dark:bg-gray-900 border-b border-black/[0.06] dark:border-white/5 flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              if (!activeTab) return
              markBrowserNavigation(paneId, activeTab.id, 'user')
              activeHandle?.goBack()
            }}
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
            onClick={() => {
              if (!activeTab) return
              markBrowserNavigation(paneId, activeTab.id, 'user')
              activeHandle?.goForward()
            }}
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

          <div className="group flex-1 min-w-0 h-8 rounded-full bg-slate-100 dark:bg-white/[0.06] border border-transparent focus-within:border-primary focus-within:bg-white dark:focus-within:bg-gray-800 flex items-center px-3 gap-1.5 transition-all">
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
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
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
              className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 invisible group-focus-within:visible ${
                activeTab?.url
                  ? copied
                    ? 'text-emerald-500'
                    : 'text-gray-500 hover:text-gray-700 hover:bg-black/5 dark:text-gray-400 dark:hover:text-gray-200 dark:hover:bg-white/10'
                  : 'text-gray-300 dark:text-gray-600 cursor-not-allowed'
              }`}
            >
              <AppIcon name={copied ? 'check' : 'content_copy'} size={15} />
            </button>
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

          <BrowserBookmarkControl
            url={activeTab?.url}
            title={activeTab?.title}
            favicon={activeTab ? favicons[activeTab.id] : undefined}
            onNavigate={openBrowserUrl}
          />

          <WebClipActions adapter={workbenchWebClipAdapter} url={activeTab?.url} isHibernated={activeTab?.isHibernated} />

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

        {/* 内容区：标签 webview 池 + 起始页。
            visible 语义 = 宿主在屏且为当前活动标签——编辑区切到文件标签时
            网页保持挂载但 display:none，browser-use 目标登记随之注销 */}
        <div className="flex-1 min-h-0 relative">
          {pane.tabs.map((tab) => {
            if (!lru.shouldMountTab(tab.id)) return null
            return (
              <FreeWebTabView
                key={tab.id}
                ref={(handle: FreeWebTabViewHandle | null) => lru.registerTabHandle(tab.id, handle)}
                paneId={paneId}
                tab={tab}
                visible={surfaceVisible && tab.id === pane.activeTabId}
                onNavStateChange={handleNavStateChange}
                onFaviconChange={handleFaviconChange}
                onAudibleChange={handleAudibleChange}
                onWebviewReady={handleTabWebviewReady}
              />
            )
          })}

          {showStartPage && (
            <BrowserStartPage
              compact={compactStartPage}
              onNavigate={navigateActiveTab}
              onOpen={(url, newTab) => openBrowserUrl(url, newTab ? 'new-tab' : 'current')}
            />
          )}
        </div>

        {/* 缩放弹层：减号/百分比/加号（裁剪自由面板的全屏按钮） */}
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

const KbBrowserSurface = memo(KbBrowserSurfaceInner)
export default KbBrowserSurface
