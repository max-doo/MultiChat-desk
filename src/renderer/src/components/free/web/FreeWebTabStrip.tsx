// 浏览器面板标签条：行为模型复刻工作台文件标签栏（WorkbenchTabBar）——
// 横向滚动 + 滚轮映射横滑 + 两端滚动按钮 + 加号新建 + 带计数/搜索的溢出下拉。
// 视觉语言对齐终端面板（FreeTerminalPaneContent）：顶栏整体浅灰、无底边分隔线，
// 选中标签白色、仅顶角圆角、直抵条底，与下方白色地址栏融为一体。
// 数据语义差异（favicon/url/休眠态/无 pin 概念）由本组件内部适配，
// 标签实体操作统一回落 freeWorkbenchStore 的 web* 通道。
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
import { AppIcon } from '../../icons/AppIcon'
import { webDomainOf } from './webTabUtils'
import { useWebTabStoreBinding } from './webTabStoreContext'

export interface FreeWebTabStripProps {
  paneId: string
  pane: FreeWebPaneState
  favicons: Record<string, string>
  onTabFaviconError: (tabId: string) => void
  /** 标签条最左侧注入区（知识库槽位化 redesign：类型徽章注入位） */
  headerLeading?: React.ReactNode
  /** 知识库槽位紧凑头部（redesign 统一行高）：42px 对齐其他槽位类型头部 */
  kbCompactHeader?: boolean
  /** 拖拽把手 pointerdown（整条标签行与文件面板顶行一样是面板拖拽热区） */
  onDragPointerDown?: (event: React.PointerEvent) => void
  /** 双击标签条空白处（Zen 最大化切换） */
  onHeaderDoubleClick?: () => void
  /** 标签条右侧操作插槽（主控注入面板关闭按钮等） */
  headerActions?: React.ReactNode
}

function renderTabFaviconContent(
  tab: FreeWebTab,
  favicons: Record<string, string>,
  onError: (tabId: string) => void
): JSX.Element {
  const favicon = favicons[tab.id]
  if (favicon) {
    return (
      <img
        src={favicon}
        alt=""
        className="w-[14px] h-[14px] rounded-[3px] shrink-0 object-contain"
        draggable={false}
        onError={() => onError(tab.id)}
      />
    )
  }
  const domain = webDomainOf(tab.url)
  if (!tab.url) {
    return (
      <span className="w-[14px] h-[14px] rounded-[3px] flex items-center justify-center bg-gray-200/80 text-gray-500 shrink-0">
        <AppIcon name="home" size={11} />
      </span>
    )
  }
  return (
    <span className="w-[14px] h-[14px] rounded-[3px] flex items-center justify-center text-tiny font-bold bg-violet-100 text-violet-700 shrink-0">
      {(domain[0] || '·').toUpperCase()}
    </span>
  )
}

function FreeWebTabStripInner({
  paneId,
  pane,
  favicons,
  onTabFaviconError,
  headerLeading,
  kbCompactHeader = false,
  onDragPointerDown,
  onHeaderDoubleClick,
  headerActions
}: FreeWebTabStripProps): JSX.Element {
  const binding = useWebTabStoreBinding(paneId)
  const { actions } = binding
  const webAddTab = actions.webAddTab
  const webCloseTab = actions.webCloseTab
  const webActivateTab = actions.webActivateTab
  const webNavigateTab = actions.webNavigateTab

  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const overflowBtnRef = useRef<HTMLButtonElement | null>(null)
  const overflowMenuRef = useRef<HTMLDivElement | null>(null)
  const overflowSearchRef = useRef<HTMLInputElement | null>(null)
  const [scrollEdge, setScrollEdge] = useState<{ canLeft: boolean; canRight: boolean }>({
    canLeft: false,
    canRight: false
  })
  const [overflowOpen, setOverflowOpen] = useState(false)
  const [overflowQuery, setOverflowQuery] = useState('')
  const [overflowAnchorRect, setOverflowAnchorRect] = useState<DOMRect | null>(null)

  const activeTab = useMemo(
    () => pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0],
    [pane.tabs, pane.activeTabId]
  )

  // 关闭语义（2026-12-02 用户裁决）：
  // - 多标签：直接关闭，无确认（与常规浏览器一致，URL 经历史可找回）；
  // - 仅剩一个非起始页标签：允许关闭，同样无确认——关闭只是复位回起始页，
  //   面板保留、URL 经历史可找回，与多标签关闭损失同级，不值得打断；
  // - 起始页形态的末标签没有可关闭的内容，不渲染关闭按钮。
  const requestCloseTab = useCallback(
    (tab: FreeWebTab): void => {
      if (pane.tabs.length <= 1) {
        if (!tab.url) return
        // 复位而非删除：导航到空地址走 webNavigateTab 既有通道
        // （弃休眠快照/清空 URL/起始页回归），浏览栈随 webview 重挂载自然消亡。
        webNavigateTab(tab.id, '', 'user')
        return
      }
      webCloseTab(tab.id)
    },
    [pane.tabs.length, paneId, webCloseTab, webNavigateTab]
  )

  // Ctrl+W 与标签上的关闭按钮语义一致：末标签同样走复位路径。
  // 事件由 FreeWorkbenchPage 按焦点面板分发（知识库槽位无焦点路由基建，收不到该事件）。
  // 复核经 binding.reader 读最新快照，避免闭包缓存陈旧 pane。
  useEffect(() => {
    const onCloseTab = (event: Event): void => {
      const detail = (event as CustomEvent<{ paneId: string }>).detail
      if (!detail || detail.paneId !== paneId) return
      const paneNow = binding.reader.getPane()
      if (!paneNow) return
      const tab = paneNow.tabs.find((t) => t.id === paneNow.activeTabId)
      if (tab) requestCloseTab(tab)
    }
    window.addEventListener('free-web-close-tab', onCloseTab)
    return () => window.removeEventListener('free-web-close-tab', onCloseTab)
  }, [paneId, requestCloseTab, binding])

  const updateScrollState = useCallback((): void => {
    const el = scrollerRef.current
    if (!el) return
    const hasOverflow = el.scrollWidth > el.clientWidth + 2
    const canLeft = hasOverflow && el.scrollLeft > 4
    const canRight = hasOverflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 4
    setScrollEdge((prev) =>
      prev.canLeft === canLeft && prev.canRight === canRight ? prev : { canLeft, canRight }
    )
  }, [])

  useEffect(() => {
    const raf = requestAnimationFrame(updateScrollState)
    return () => cancelAnimationFrame(raf)
  }, [pane.tabs, updateScrollState])

  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => updateScrollState())
    ro.observe(el)
    return () => ro.disconnect()
  }, [updateScrollState])

  // 激活标签变化时自动滚入可见区（与工作台文件标签栏一致）
  // 依赖必须是 activeTab?.id 而非对象引用：webUpdateTabMeta 每次标题/URL 回流都重建
  // tab 对象，引用依赖会让本 effect 反复重跑，用户横滑标签条时被平滑滚动拽回激活标签。
  const activeTabId = activeTab?.id
  useEffect(() => {
    if (!activeTabId) return
    const raf = requestAnimationFrame(() => {
      const el = scrollerRef.current
      if (!el) return
      const target = el.querySelector<HTMLElement>(`[data-web-tab-id="${activeTabId}"]`)
      target?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
      setTimeout(updateScrollState, 180)
    })
    return () => cancelAnimationFrame(raf)
  }, [activeTabId, updateScrollState])

  // 滚轮垂直滚动映射为标签条横向滚动
  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const handleWheel = (e: WheelEvent): void => {
      // Ctrl+滚轮是页面缩放手势（Chrome 对齐），标签条让位不做横滑
      if (e.ctrlKey) return
      if (el.scrollWidth <= el.clientWidth + 1) return
      e.preventDefault()
      el.scrollLeft += Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX
      updateScrollState()
    }
    el.addEventListener('wheel', handleWheel, { passive: false })
    return () => el.removeEventListener('wheel', handleWheel)
  }, [updateScrollState])

  // 溢出下拉：外部点击/Esc 收起 + 打开时锚点定位与搜索框聚焦
  useEffect(() => {
    if (!overflowOpen) return
    setOverflowAnchorRect(overflowBtnRef.current?.getBoundingClientRect() ?? null)
    const raf = requestAnimationFrame(() => overflowSearchRef.current?.focus())
    const handlePointerDown = (e: MouseEvent): void => {
      const target = e.target as Node
      if (
        !overflowMenuRef.current?.contains(target) &&
        !overflowBtnRef.current?.contains(target)
      ) {
        setOverflowOpen(false)
      }
    }
    const handleKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOverflowOpen(false)
    }
    window.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKey)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKey)
    }
  }, [overflowOpen])

  const filteredOverflowTabs = useMemo(() => {
    const query = overflowQuery.trim().toLowerCase()
    if (!query) return pane.tabs
    return pane.tabs.filter((t) => {
      const title = (t.title || '').toLowerCase()
      const domain = webDomainOf(t.url).toLowerCase()
      return title.includes(query) || domain.includes(query)
    })
  }, [pane.tabs, overflowQuery])

  const renderTabPill = (tab: FreeWebTab): JSX.Element => {
    const isActive = tab.id === activeTab?.id
    return (
      <div
        key={tab.id}
        role="button"
        tabIndex={0}
        data-web-tab-id={tab.id}
        onClick={() => webActivateTab(tab.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            webActivateTab(tab.id)
          }
        }}
        title={tab.title || webDomainOf(tab.url) || '新标签页'}
        style={{ minWidth: '88px', maxWidth: '176px' }}
        className={`group relative h-[28px] shrink-0 flex items-center gap-1.5 px-2 cursor-pointer text-label transition-all duration-150 select-none ${
          isActive
            ? 'bg-white dark:bg-gray-800 text-gray-800 font-medium rounded-t-md'
            : 'text-gray-500 rounded-md hover:bg-white/60 dark:hover:bg-white/10 hover:text-gray-700 dark:hover:text-gray-300'
        }`}
      >
        {renderTabFaviconContent(tab, favicons, onTabFaviconError)}
        <span className="truncate flex-1">
          {tab.title || webDomainOf(tab.url) || '新标签页'}
        </span>
        {tab.isHibernated && (
          <AppIcon name="bedtime" size={12} className="text-gray-300 shrink-0" />
        )}
        {(pane.tabs.length > 1 || Boolean(tab.url)) && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              requestCloseTab(tab)
            }}
            title="关闭标签页"
            className={`w-[18px] h-[18px] rounded-md flex items-center justify-center text-gray-400 hover:bg-black/10 hover:text-gray-700 shrink-0 transition-opacity ${
              isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            <AppIcon name="close" size={12} />
          </button>
        )}
      </div>
    )
  }

  return (
    <>
      <div
        data-pane-menu
        onPointerDown={onDragPointerDown}
        onDoubleClick={(e) => {
          const target = e.target as HTMLElement
          if (target.closest('button, input, [data-no-pane-drag]')) return
          onHeaderDoubleClick?.()
        }}
        className={`${kbCompactHeader ? 'h-[42px]' : 'h-9'} px-1.5 bg-gray-100 dark:bg-gray-800 flex items-end gap-1 shrink-0 select-none ${
          onDragPointerDown ? 'cursor-grab active:cursor-grabbing' : ''
        }`}
      >
        {headerLeading && (
          <div className="flex items-center shrink-0" data-no-pane-drag>
            {headerLeading}
          </div>
        )}
        {scrollEdge.canLeft && (
          <button
            type="button"
            onClick={() => scrollerRef.current?.scrollBy({ left: -160, behavior: 'smooth' })}
            title="向左滚动标签"
            className="no-drag w-5 h-7 shrink-0 rounded-md flex items-center justify-center text-gray-500 hover:text-gray-800 hover:bg-black/5 transition-colors"
          >
            <AppIcon name="chevron_left" size={14} />
          </button>
        )}

        {/* 标签横向滚动区（与工作台文件标签栏同一布局模型） */}
        <div
          ref={scrollerRef}
          onScroll={updateScrollState}
          data-no-pane-drag
        className="min-w-0 h-full flex items-end gap-1 overflow-x-auto no-scrollbar"
          style={{ flex: '0 1 auto' }}
        >
          {pane.tabs.map(renderTabPill)}
        </div>

        {scrollEdge.canRight && (
          <button
            type="button"
            onClick={() => scrollerRef.current?.scrollBy({ left: 160, behavior: 'smooth' })}
            title="向右滚动标签"
            className="no-drag w-5 h-7 shrink-0 rounded-md flex items-center justify-center text-gray-500 hover:text-gray-800 hover:bg-black/5 transition-colors"
          >
            <AppIcon name="chevron_right" size={14} />
          </button>
        )}

        <button
          type="button"
          onClick={() => webAddTab()}
          title="新建标签页"
          data-no-pane-drag
          className="no-drag w-7 h-7 shrink-0 rounded-lg flex items-center justify-center text-gray-500 hover:text-gray-800 hover:bg-black/[0.06] transition-colors"
        >
          <AppIcon name="add" size={16} />
        </button>

        {/* 未溢出时的拖拽空白；溢出时收缩为 0 */}
        <div className="flex-1 min-w-0 h-[28px]" />

        {pane.tabs.length > 0 && (
          <button
            ref={overflowBtnRef}
            type="button"
            onClick={() => {
              setOverflowQuery('')
              setOverflowOpen((v) => !v)
            }}
            title="查看全部打开的标签页"
            data-no-pane-drag
            className={`no-drag h-7 px-1.5 shrink-0 rounded-lg flex items-center gap-1 transition-colors ${
              overflowOpen
                ? 'text-primary bg-primary/10 hover:bg-primary/15'
                : 'text-gray-500 hover:text-gray-800 hover:bg-black/[0.06]'
            }`}
          >
            <AppIcon name="keyboard_arrow_down" size={15} />
            <span className="px-1 min-w-[16px] h-[15px] rounded-full text-tiny leading-[15px] text-center font-semibold bg-black/[0.06]">
              {pane.tabs.length}
            </span>
          </button>
        )}

        {headerActions && (
          <div className="flex items-center gap-1 shrink-0" data-no-pane-drag>
            {headerActions}
          </div>
        )}
      </div>

      {overflowOpen && overflowAnchorRect &&
        createPortal(
          <div
            ref={overflowMenuRef}
            style={{
              top: overflowAnchorRect.bottom + 6,
              left: Math.max(8, Math.min(window.innerWidth - 296, overflowAnchorRect.right - 288))
            }}
            className="no-drag fixed z-popover w-[288px] max-h-[400px] liquid-glass-menu rounded-xl flex flex-col overflow-hidden select-none context-menu-animate context-menu-origin-top-right"
          >
            <div className="p-2 border-b border-black/5">
              <div className="h-8 px-2.5 rounded-lg border border-black/10 bg-white/70 flex items-center gap-1.5">
                <AppIcon name="search" size={14} className="text-gray-400 shrink-0" />
                <input
                  ref={overflowSearchRef}
                  type="text"
                  value={overflowQuery}
                  onChange={(e) => setOverflowQuery(e.target.value)}
                  placeholder="过滤已打开的标签页..."
                  className="w-full bg-transparent text-label text-gray-800 placeholder:text-gray-400/80 focus:outline-none"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
              {filteredOverflowTabs.length === 0 ? (
                <div className="py-6 text-center text-label text-gray-400">无匹配标签页</div>
              ) : (
                filteredOverflowTabs.map((tab) => {
                  const isItemActive = tab.id === activeTab?.id
                  return (
                    <div
                      key={tab.id}
                      onClick={() => {
                        setOverflowOpen(false)
                        webActivateTab(tab.id)
                      }}
                      className={`group flex items-center gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer text-label transition-colors ${
                        isItemActive
                          ? 'bg-primary/10 text-primary font-medium'
                          : 'text-gray-700 hover:bg-black/5'
                      }`}
                    >
                      {renderTabFaviconContent(tab, favicons, onTabFaviconError)}
                      <div className="flex-1 min-w-0">
                        <div className="truncate">
                          {tab.title || webDomainOf(tab.url) || '新标签页'}
                        </div>
                        {tab.url && (
                          <div className="text-caption text-gray-400 truncate font-mono">
                            {webDomainOf(tab.url)}
                          </div>
                        )}
                      </div>
                      {tab.isHibernated && (
                        <AppIcon name="bedtime" size={12} className="text-gray-300 shrink-0" />
                      )}
                      {(pane.tabs.length > 1 || Boolean(tab.url)) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            requestCloseTab(tab)
                          }}
                          className="w-5 h-5 rounded-md flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-black/10 text-gray-400"
                          aria-label="关闭标签页"
                        >
                          <AppIcon name="close" size={12} />
                        </button>
                      )}
                    </div>
                  )
                })
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}

const FreeWebTabStrip = memo(FreeWebTabStripInner)
export default FreeWebTabStrip
