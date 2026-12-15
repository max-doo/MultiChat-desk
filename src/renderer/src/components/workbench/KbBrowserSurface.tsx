// 共享浏览器界面（编辑区网页标签与侧边浏览器槽位共用）
//
// 由 KbBrowserSlotContent 抽取：除标签条以外的全部内容——
// wcId → tabId 映射与页内链接订阅、导航状态缓存、图标与发声/加载状态、
// 地址栏（共享 BrowserAddressBar）、缩放（共享 useBrowserZoom）、网页池与起始页。
// 侧边栏经 renderTabStrip 注入 WebTabStrip 标签条；编辑区不传标签条，
// 因为网页本身就是编辑区标签栏的一个标签，不再嵌套第二层浏览器标签条。
// 快捷键统一走 useBrowserCommands（IPC webview 通道）+ 根节点 onKeyDown 宿主通道。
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
import WebTabView, {
  type FreeWebTabNavState,
  type WebTabViewHandle
} from '../pane-surfaces/web/WebTabView'
import { useWebTabLRU } from '../pane-surfaces/web/useWebTabLRU'
import { WebTabStoreProvider, type WebTabStoreBinding } from '../pane-surfaces/web/webTabStoreContext'
import { normalizeWebInput } from '../pane-surfaces/web/webTabUtils'
import { BrowserStartPage } from '../pane-surfaces/web/bookmarks/BrowserStartPage'
import BrowserAddressBar from '../pane-surfaces/web/BrowserAddressBar'
import { useBrowserZoom } from '../pane-surfaces/web/useBrowserZoom'
import { useBrowserCommands, type BrowserCommandHostHandlers } from '../pane-surfaces/web/useBrowserCommands'
import { useBrowserPermissionQueue, BrowserPermissionPrompt } from '../pane-surfaces/web/BrowserPermissionPrompt'
import { workbenchWebClipAdapter } from '../webclip/workbenchWebClipAdapter'
import { matchBrowserShortcut } from '../../../../shared/utils/browserShortcuts'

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
    loadingTabs: Record<string, boolean>
    getTabHandle: (tabId: string) => WebTabViewHandle | undefined
    onTabFaviconError: (tabId: string) => void
  }) => React.ReactNode
  /** 编辑区宿主的命令覆盖（Ctrl+Tab MRU / Ctrl+W 关闭语义 / Ctrl+T 锚定）；侧边槽位不传走默认组装 */
  commandHostHandlers?: BrowserCommandHostHandlers
  /** 加载中标签集变化回调（编辑区宿主桥接到 workbenchStore 供标签栏渲染转圈，P0-6） */
  onLoadingTabsChange?: (map: Record<string, boolean>) => void
  /** 发声标签集变化回调（编辑区宿主桥接到 workbenchStore 供标签栏渲染喇叭，P0-7） */
  onAudibleTabsChange?: (map: Record<string, boolean>) => void
}

function KbBrowserSurfaceInner({
  paneId,
  binding,
  pane,
  surfaceVisible,
  compactStartPage,
  renderTabStrip,
  commandHostHandlers,
  onLoadingTabsChange,
  onAudibleTabsChange
}: KbBrowserSurfaceProps): JSX.Element {
  // LRU 消费显式传 binding：本 hook 与下方 Provider 同层，context 解析不到注入值
  const lru = useWebTabLRU(pane, binding)

  // 宿主根节点：Ctrl+滚轮缩放监听 + 宿主快捷键 onKeyDown 挂载对象
  const rootRef = useRef<HTMLDivElement | null>(null)

  // ── 链接路由：wcId → tabId 映射 + 主进程外链事件订阅（面板内导航/新开标签） ──
  const wcIdToTabRef = useRef(new Map<number, string>())
  const handleTabWebviewReady = useCallback((tabId: string, wcId: number): void => {
    // 同一标签反复休眠/重挂载产生新 wcId：登记新键时反向清理死键（与自由面板同一治理）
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
      const paneNow = binding.reader.getPane()
      if (!paneNow) return
      if (!paneNow.tabs.some((t) => t.id === tabId)) return
      if (data.newTab) {
        binding.actions.webAddTab(url, data.source, {
          activate: data.background !== true,
          openerTabId: tabId
        })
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

  // 下载气泡归属（P1-2）：wcId 属于本宿主任一标签即认领自动展开
  const ownsWcId = useCallback(
    (wcId: number): boolean => wcIdToTabRef.current.has(wcId),
    []
  )

  const activeTab = useMemo(
    () => pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0],
    [pane.tabs, pane.activeTabId]
  )

  // ── 地址栏状态 ──
  const navCacheRef = useRef(new Map<string, FreeWebTabNavState>())
  const [activeNav, setActiveNav] = useState<FreeWebTabNavState>(EMPTY_NAV_STATE)
  const activeTabIdRef = useRef(pane.activeTabId)
  activeTabIdRef.current = pane.activeTabId

  // 加载中标签集（标签条转圈指示，P0-6）：在 handleNavStateChange 内随每次回流投影
  const [loadingTabs, setLoadingTabs] = useState<Record<string, boolean>>({})

  const handleNavStateChange = useCallback((tabId: string, state: FreeWebTabNavState): void => {
    navCacheRef.current.set(tabId, state)
    // 加载中标签集（P0-6 标签转圈）：后台标签回流同样走这里，直接投影到 state
    setLoadingTabs((prev) => {
      const wasLoading = prev[tabId] === true
      if (wasLoading === state.isLoading) return prev
      const next = { ...prev }
      if (state.isLoading) {
        next[tabId] = true
      } else {
        delete next[tabId]
      }
      return next
    })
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

  // 搜索引擎偏好（用户级全局偏好而非面板级）：宿主注入共享 surface，
  // 共享组件不直接读自由工作台 store。
  const searchEngine = useFreeWorkbenchStore((s) => s.webSearchEngine)
  const setWebSearchEngine = useFreeWorkbenchStore((s) => s.setWebSearchEngine)

  // 起始页搜索框导航入口（与地址栏同一 normalize 语义）
  const navigateActiveTab = useCallback(
    (raw: string): void => {
      if (!activeTab) return
      const target = normalizeWebInput(raw, searchEngine)
      if (!target) return
      const handle = lru.getTabHandle(activeTab.id)
      if (target === activeTab.url && handle && !activeTab.isHibernated) {
        handle.reload()
        return
      }
      binding.actions.webNavigateTab(activeTab.id, target, 'user')
    },
    [activeTab, lru, binding, searchEngine]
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

  const showStartPage = Boolean(activeTab && !activeTab.url)

  // ── 页面缩放（共享 hook）：webview 内手势 + 宿主区 Ctrl+滚轮 ──
  const zoom = useBrowserZoom(binding, wcIdToTabRef, rootRef)

  // ── 快捷键命令（P0-1）：IPC webview 通道统一执行；
  // 宿主通道为根节点 onKeyDown（只在焦点位于本浏览器界面内部时生效）。
  const { execute: executeBrowserCommand } = useBrowserCommands({
    paneId,
    binding,
    getTabHandle: lru.getTabHandle,
    wcIdToTabRef,
    applyZoomStep: zoom.applyZoomStep,
    applyZoomReset: zoom.applyZoomReset,
    hostHandlers: commandHostHandlers
  })

  // 宿主通道：焦点在地址栏/标签条/起始页上时按键不进网页，直接执行命令。
  // Ctrl+F 与缩放键同样在列——webview 内这两条有独立转发链，宿主焦点下由这里补齐。
  // stopPropagation 防止冒泡到工作台全局监听（如 Ctrl+W 关闭标签双触发）。
  const handleSurfaceKeyDown = useCallback(
    (event: React.KeyboardEvent): void => {
      const command = matchBrowserShortcut(
        {
          key: event.key,
          code: event.code,
          control: event.ctrlKey,
          meta: event.metaKey,
          alt: event.altKey,
          shift: event.shiftKey
        },
        'host'
      )
      if (!command) return
      event.preventDefault()
      event.stopPropagation()
      // 按住 F5/Ctrl+R 不连续刷新（与 guest 页面优先通道的 repeat 过滤对齐）
      if (event.repeat && command.type === 'reload') return
      executeBrowserCommand(command)
    },
    [executeBrowserCommand]
  )

  // 站点权限询问（P1-1）：认领本宿主 wcId 的请求，活跃标签队首气泡渲染在内容区左上角
  const permissionQueue = useBrowserPermissionQueue(wcIdToTabRef, activeTab?.id)

  const handleTabFaviconError = useCallback(
    (tabId: string): void => {
      handleFaviconChange(tabId, null)
    },
    [handleFaviconChange]
  )

  // 状态桥接（编辑区宿主）：加载/发声集变化时上抛，宿主写入 workbenchStore
  // 供 WorkbenchTabBar 渲染转圈与喇叭（集合引用变化即触发，浅比较在 store 侧）
  useEffect(() => {
    onLoadingTabsChange?.(loadingTabs)
  }, [loadingTabs, onLoadingTabsChange])
  useEffect(() => {
    onAudibleTabsChange?.(audibleTabs)
  }, [audibleTabs, onAudibleTabsChange])

  return (
    <WebTabStoreProvider value={binding}>
      <div ref={rootRef} onKeyDown={handleSurfaceKeyDown} className="relative flex-1 min-h-0 flex flex-col h-full bg-white/60 dark:bg-gray-900">
        {renderTabStrip?.({
          favicons,
          audibleTabs,
          loadingTabs,
          getTabHandle: lru.getTabHandle,
          onTabFaviconError: handleTabFaviconError
        })}

        {/* 地址栏（共享组件：三宿主同一实现） */}
        <BrowserAddressBar
          paneId={paneId}
          binding={binding}
          activeTab={activeTab}
          activeNav={activeNav}
          getTabHandle={lru.getTabHandle}
          clipAdapter={workbenchWebClipAdapter}
          zoom={zoom}
          searchEngine={searchEngine}
          ownsWcId={ownsWcId}
          surfaceVisible={surfaceVisible}
        />
        {/* 内容区：标签 webview 池 + 起始页。
            visible 语义 = 宿主在屏且为当前活动标签——编辑区切到文件标签时
            网页保持挂载但 display:none，browser-use 目标登记随之注销 */}
        <div className="flex-1 min-h-0 relative">
          {pane.tabs.map((tab) => {
            if (!lru.shouldMountTab(tab.id)) return null
            return (
              <WebTabView
                key={tab.id}
                ref={(handle: WebTabViewHandle | null) => lru.registerTabHandle(tab.id, handle)}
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
              binding={binding}
              searchEngine={searchEngine}
              onSearchEngineChange={setWebSearchEngine}
            />
          )}

          {permissionQueue.activeRequest && (
            <BrowserPermissionPrompt
              request={permissionQueue.activeRequest}
              onAnswer={permissionQueue.answer}
            />
          )}
        </div>

      </div>
    </WebTabStoreProvider>
  )
}

const KbBrowserSurface = memo(KbBrowserSurfaceInner)
export default KbBrowserSurface
