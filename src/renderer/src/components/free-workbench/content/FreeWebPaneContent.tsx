// 自由工作台浏览器面板（web）：内嵌多标签浏览器
//
// 结构（对齐原型 free-workbench-prototype.html 的 renderWebPane）：
//   顶部标签条（拖拽把手 + 标签列表 + 新建 + 关闭插槽）
//   地址栏（共享 BrowserAddressBar：后退/前进/刷新/停止 + URL 输入 + 缩放/书签/剪藏）
//   内容区（活跃标签 webview / 新标签起始页）
//
// 内存治理（文档 7.1）：仅活跃 + 最近 2 个温备标签持有实体 <webview>，
// 其余真卸载，切回按 store 快照（url/scrollY）恢复——见 useWebTabLRU 与 WebTabView。
// 快捷键统一走 useBrowserCommands（IPC webview 通道 + free-web-command 宿主通道）。
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type { FreeWebPaneState } from '../../../../../shared/types/freeWorkbench'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
import WebTabView, {
  type FreeWebTabNavState,
  type WebTabViewHandle
} from '../../pane-surfaces/web/WebTabView'
import WebTabStrip from '../../pane-surfaces/web/WebTabStrip'
import BrowserAddressBar from '../../pane-surfaces/web/BrowserAddressBar'
import { freeWebClipAdapter } from '../../webclip/freeWebClipAdapter'
import { useWebTabLRU } from '../../pane-surfaces/web/useWebTabLRU'
import { useBrowserZoom } from '../../pane-surfaces/web/useBrowserZoom'
import { useBrowserCommands } from '../../pane-surfaces/web/useBrowserCommands'
import { useBrowserPermissionQueue, BrowserPermissionPrompt } from '../../pane-surfaces/web/BrowserPermissionPrompt'
import { useWebTabStoreBinding } from '../../pane-surfaces/web/webTabStoreContext'
import { BrowserStartPage } from '../../pane-surfaces/web/bookmarks/BrowserStartPage'
import { normalizeWebInput } from '../../pane-surfaces/web/webTabUtils'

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
  const webUpdateTabMeta = useFreeWorkbenchStore((s) => s.webUpdateTabMeta)
  // 搜索引擎偏好与 Zen 最大化：宿主注入共享 surface（共享组件不读自由 store）
  const searchEngine = useFreeWorkbenchStore((s) => s.webSearchEngine)
  const setWebSearchEngine = useFreeWorkbenchStore((s) => s.setWebSearchEngine)
  const maximized = useFreeWorkbenchStore((s) => s.maximizedPaneId === paneId)
  const surfaceVisible = useFreeWorkbenchStore((s) => !s.maximizedPaneId || s.maximizedPaneId === paneId)
  const toggleMaximize = useFreeWorkbenchStore((s) => s.toggleMaximize)

  const lru = useWebTabLRU(pane)
  const binding = useWebTabStoreBinding(paneId)

  // 宿主根节点：Ctrl+滚轮缩放监听与浏览器面板容器
  const rootRef = useRef<HTMLDivElement | null>(null)

  // ── 链接路由：wcId → tabId 映射 + 主进程外链事件订阅 ──
  // 浏览器型面板的外链语义（区别于 AI 面板的"外链去系统浏览器"）：
  // - 普通链接点击 → 当前标签内导航（webNavigateTab 写 store，reactiveUrl 链路驱动 webview）；
  // - target=_blank / window.open → 面板内新开标签（background 载荷决定前后台），
  //   插入位置与关闭回退由 openerTabId 驱动（P0-4）。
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
        state.webAddTab(paneId, url, data.source, {
          activate: data.background !== true,
          openerTabId: tabId
        })
      } else {
        state.webNavigateTab(paneId, tabId, url, data.source)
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

  // 下载气泡归属（P1-2）：wcId 属于本面板任一标签即认领自动展开
  const ownsWcId = useCallback(
    (wcId: number): boolean => wcIdToTabRef.current.has(wcId),
    []
  )

  const activeTab = useMemo(
    () => pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0],
    [pane.tabs, pane.activeTabId]
  )

  // ── 地址栏状态：各标签导航状态缓存 + 当前活跃展示态 ──
  const navCacheRef = useRef(new Map<string, FreeWebTabNavState>())
  const [activeNav, setActiveNav] = useState<FreeWebTabNavState>(EMPTY_NAV_STATE)
  const activeTabIdRef = useRef(pane.activeTabId)
  activeTabIdRef.current = pane.activeTabId

  // 加载中标签集（标签条转圈指示，P0-6）：在 handleNavStateChange 内随每次回流投影
  const [loadingTabs, setLoadingTabs] = useState<Record<string, boolean>>({})

  const handleNavStateChange = useCallback(
    (tabId: string, state: FreeWebTabNavState): void => {
      navCacheRef.current.set(tabId, state)
      // 加载中标签集（标签条转圈指示，P0-6）：后台标签加载/结束同样在这里回流，
      // 必须随每次状态变化直接投影——effect 派生捕获不到非活跃标签的静默更新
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
      webUpdateTabMeta(paneId, tabId, { favicon })
    },
    [paneId, webUpdateTabMeta]
  )

  // 发声标签状态（喇叭图标）：WebTabView 轮询 isCurrentlyAudible 回流，
  // 纯 UI 瞬态、不落 store 快照——重启后页面需重新播放才发声，持久化只会留陈旧状态。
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

  // 起始页搜索框导航入口（与地址栏同一 normalize 语义；P0-2 起复用 Omnibox 联想）
  const navigateActiveTab = useCallback(
    (raw: string): void => {
      if (!activeTab) return
      const target = normalizeWebInput(raw, searchEngine)
      if (!target) return
      const handle = lru.getTabHandle(activeTab.id)
      // 同 URL 输入等同 Chrome 的重新加载；休眠标签则按新导航落 store（reactiveUrl 管道接管）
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

  // ── 页面缩放（共享 hook）：webview 内手势 + 宿主区 Ctrl+滚轮；键盘缩放走命令通道 ──
  const zoom = useBrowserZoom(binding, wcIdToTabRef, rootRef)

  // ── 快捷键命令（P0-1）：IPC webview 通道 + free-web-command 宿主通道统一执行 ──
  useBrowserCommands({
    paneId,
    binding,
    getTabHandle: lru.getTabHandle,
    wcIdToTabRef,
    applyZoomStep: zoom.applyZoomStep,
    applyZoomReset: zoom.applyZoomReset,
    subscribeFreeHostEvent: true
  })

  // 站点权限询问（P1-1）：认领本面板 wcId 的请求，活跃标签队首气泡渲染在内容区左上角
  const permissionQueue = useBrowserPermissionQueue(wcIdToTabRef, activeTab?.id)

  return (
    <div ref={rootRef} className="relative flex-1 min-h-0 flex flex-col bg-white/60 dark:bg-neutral-900">
      {/* ── 顶部标签条（复刻工作台文件标签栏行为模型） ── */}
      <WebTabStrip
        paneId={paneId}
        pane={pane}
        favicons={favicons}
        audibleTabs={audibleTabs}
        loadingTabs={loadingTabs}
        onTabFaviconError={(tabId) => handleFaviconChange(tabId, null)}
        onDragPointerDown={onDragPointerDown}
        onHeaderDoubleClick={onHeaderDoubleClick}
        headerActions={headerActions}
        getTabHandle={lru.getTabHandle}
      />

      {/* ── 地址栏（共享组件：三宿主同一实现） ── */}
      <BrowserAddressBar
        paneId={paneId}
        binding={binding}
        activeTab={activeTab}
        activeNav={activeNav}
        getTabHandle={lru.getTabHandle}
        clipAdapter={freeWebClipAdapter}
        zoom={zoom}
        showMaximizeInZoomPopover
        searchEngine={searchEngine}
        maximized={maximized}
        onToggleMaximize={() => toggleMaximize(paneId)}
        ownsWcId={ownsWcId}
        surfaceVisible={surfaceVisible}
      />

      {/* ── 内容区：标签 webview 池（宽限期内保活）+ 起始页 ── */}
      <div className="flex-1 min-h-0 relative">
        {pane.tabs.map((tab) => {
          if (!lru.shouldMountTab(tab.id)) return null
          return (
            <WebTabView
              key={tab.id}
              ref={(handle: WebTabViewHandle | null) => lru.registerTabHandle(tab.id, handle)}
              paneId={paneId}
              tab={tab}
              visible={tab.id === pane.activeTabId}
              onNavStateChange={handleNavStateChange}
              onFaviconChange={handleFaviconChange}
              onAudibleChange={handleAudibleChange}
              onWebviewReady={handleTabWebviewReady}
            />
          )
        })}

        {showStartPage && (
          <BrowserStartPage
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
  )
}

const FreeWebPaneContent = memo(FreeWebPaneContentInner)
export default FreeWebPaneContent
