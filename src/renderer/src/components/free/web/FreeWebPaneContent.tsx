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
import type { FreeWebPaneState, FreeWebTab } from '../../../../../shared/types/freeWorkbench'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
import ConfirmModal from '../../ConfirmModal'
import { AppIcon } from '../../icons/AppIcon'
import FreeWebTabView, {
  type FreeWebTabNavState,
  type FreeWebTabViewHandle
} from './FreeWebTabView'
import { useWebTabLRU } from './useWebTabLRU'
import { displayUrl, normalizeWebInput, webDomainOf, webTabHasContent } from './webTabUtils'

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
  const webAddTab = useFreeWorkbenchStore((s) => s.webAddTab)
  const webCloseTab = useFreeWorkbenchStore((s) => s.webCloseTab)
  const webActivateTab = useFreeWorkbenchStore((s) => s.webActivateTab)
  const webNavigateTab = useFreeWorkbenchStore((s) => s.webNavigateTab)

  const lru = useWebTabLRU(pane)

  // ── 链接路由：wcId → tabId 映射 + 主进程外链事件订阅 ──
  // 浏览器型面板的外链语义（区别于 AI 面板的"外链去系统浏览器"）：
  // - 普通链接点击 → 当前标签内导航（webNavigateTab 写 store，reactiveUrl 链路驱动 webview）；
  // - target=_blank / window.open → 面板内新开标签并激活（webAddTab 携带 url）。
  // wcId 映射仅本面板内部使用；事件订阅挂全局监听器，命中本面板的 wcId 才处理。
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
      const target = normalizeWebInput(raw)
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

  // ── 标签关闭二次确认（2.4：含内容的标签走 ConfirmModal） ──
  const [confirmCloseTabId, setConfirmCloseTabId] = useState<string | null>(null)
  const confirmTab = confirmCloseTabId
    ? pane.tabs.find((t) => t.id === confirmCloseTabId) ?? null
    : null

  const requestCloseTab = useCallback(
    (tab: FreeWebTab): void => {
      if (pane.tabs.length <= 1) return
      if (webTabHasContent(tab)) {
        setConfirmCloseTabId(tab.id)
      } else {
        webCloseTab(paneId, tab.id)
      }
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

  const renderTabFavicon = (tab: FreeWebTab): JSX.Element => {
    const favicon = favicons[tab.id]
    if (favicon) {
      return (
        <img
          src={favicon}
          alt=""
          className="w-3.5 h-3.5 rounded-[3px] shrink-0 object-contain"
          draggable={false}
        />
      )
    }
    const domain = webDomainOf(tab.url)
    if (!tab.url) {
      return (
        <span className="w-3.5 h-3.5 rounded-[3px] flex items-center justify-center text-tiny font-bold bg-gray-200 text-gray-500 shrink-0">
          ·
        </span>
      )
    }
    return (
      <span className="w-3.5 h-3.5 rounded-[3px] flex items-center justify-center text-tiny font-bold bg-violet-100 text-violet-700 shrink-0">
        {(domain[0] || '·').toUpperCase()}
      </span>
    )
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-white/60">
      {/* ── 顶部标签条 ── */}
      <div
        onPointerDown={onDragPointerDown}
        onDoubleClick={(e) => {
          const target = e.target as HTMLElement
          if (target.closest('button, input, [data-no-pane-drag]')) return
          onHeaderDoubleClick?.()
        }}
        className="h-9 px-2 pt-1 border-b border-black/[0.06] bg-white/45 flex items-end gap-1 shrink-0 cursor-grab active:cursor-grabbing select-none"
      >
        <span className="h-7 w-6 mb-0.5 flex items-center justify-center text-gray-400 shrink-0 pointer-events-none">
          <AppIcon name="public" size={14} />
        </span>

        <div className="flex-1 min-w-0 flex items-end gap-1 overflow-x-auto" data-no-pane-drag>
          {pane.tabs.map((tab) => {
            const isActive = tab.id === activeTab?.id
            return (
              <div
                key={tab.id}
                role="button"
                tabIndex={0}
                onClick={() => webActivateTab(paneId, tab.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    webActivateTab(paneId, tab.id)
                  }
                }}
                title={tab.title || webDomainOf(tab.url) || '新标签页'}
                className={`group h-7 max-w-[150px] min-w-[72px] px-2 rounded-t-lg flex items-center gap-1.5 cursor-pointer text-label transition-colors shrink-0 ${
                  isActive
                    ? 'bg-white text-gray-800 font-medium shadow-xs'
                    : 'text-gray-500 hover:bg-white/55 hover:text-gray-700'
                }`}
              >
                {renderTabFavicon(tab)}
                <span className="truncate flex-1">
                  {tab.title || webDomainOf(tab.url) || '新标签页'}
                </span>
                {tab.isHibernated && (
                  <AppIcon name="bedtime" size={12} className="text-gray-300 shrink-0" />
                )}
                {pane.tabs.length > 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      requestCloseTab(tab)
                    }}
                    title="关闭标签页"
                    className={`w-4 h-4 rounded-full flex items-center justify-center text-gray-400 hover:bg-black/10 hover:text-gray-700 shrink-0 transition-opacity ${
                      isActive ? 'opacity-70' : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    <AppIcon name="close" size={12} />
                  </button>
                )}
              </div>
            )
          })}
          <button
            type="button"
            onClick={() => webAddTab(paneId)}
            title="新建标签页"
            className="h-6 w-6 mb-0.5 rounded-md flex items-center justify-center text-gray-500 hover:bg-black/[0.06] hover:text-gray-800 shrink-0"
          >
            <AppIcon name="add" size={14} />
          </button>
        </div>

        {headerActions && (
          <div className="flex items-center gap-1 shrink-0 mb-0.5" data-no-pane-drag>
            {headerActions}
          </div>
        )}
      </div>

      {/* ── 地址栏 ── */}
      <div className="h-9 px-2.5 bg-white/80 border-b border-black/[0.06] flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => activeHandle?.goBack()}
          disabled={!canUseNavButtons || !activeNav.canGoBack}
          title="后退"
          className={`w-6 h-6 rounded-md flex items-center justify-center ${
            canUseNavButtons && activeNav.canGoBack
              ? 'text-gray-600 hover:bg-black/5'
              : 'text-gray-300 cursor-not-allowed'
          }`}
        >
          <AppIcon name="chevron_left" size={14} />
        </button>
        <button
          type="button"
          onClick={() => activeHandle?.goForward()}
          disabled={!canUseNavButtons || !activeNav.canGoForward}
          title="前进"
          className={`w-6 h-6 rounded-md flex items-center justify-center ${
            canUseNavButtons && activeNav.canGoForward
              ? 'text-gray-600 hover:bg-black/5'
              : 'text-gray-300 cursor-not-allowed'
          }`}
        >
          <AppIcon name="chevron_right" size={14} />
        </button>
        <button
          type="button"
          onClick={() => activeHandle?.reload()}
          disabled={!canUseNavButtons}
          title="刷新"
          className={`w-6 h-6 rounded-md flex items-center justify-center ${
            canUseNavButtons
              ? 'text-gray-600 hover:bg-black/5'
              : 'text-gray-300 cursor-not-allowed'
          }`}
        >
          <AppIcon name="refresh" size={14} />
        </button>

        <div className="flex-1 min-w-0 h-7 rounded-full bg-slate-100 border border-transparent focus-within:border-primary focus-within:bg-white flex items-center px-3 gap-1.5 transition-all">
          <AppIcon
            name="lock"
            size={12}
            className={`shrink-0 ${activeTab?.url ? 'text-emerald-500' : 'text-gray-400'}`}
          />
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
            className="flex-1 min-w-0 bg-transparent text-label font-mono text-gray-700 focus:outline-none"
          />
        </div>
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
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center p-6 bg-white/95">
            <div className="w-full max-w-[340px]">
              <div className="flex items-center h-9 rounded-full bg-slate-100 border border-slate-200 px-3.5 gap-2 focus-within:border-primary focus-within:bg-white transition-all">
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
            </div>
          </div>
        )}
      </div>

      {confirmTab && (
        <ConfirmModal
          isOpen={true}
          title="关闭标签页"
          message={`确定关闭「${confirmTab.title || webDomainOf(confirmTab.url) || '该标签页'}」吗？关闭后该页面的浏览状态将不会保留。`}
          confirmText="确认关闭"
          type="danger"
          onConfirm={() => {
            webCloseTab(paneId, confirmTab.id)
            setConfirmCloseTabId(null)
          }}
          onCancel={() => setConfirmCloseTabId(null)}
        />
      )}
    </div>
  )
}

const FreeWebPaneContent = memo(FreeWebPaneContentInner)
export default FreeWebPaneContent
