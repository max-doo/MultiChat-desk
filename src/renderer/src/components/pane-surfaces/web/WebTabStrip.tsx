// 浏览器面板标签条：行为模型复刻工作台文件标签栏（WorkbenchTabBar）——
// 横向滚动 + 滚轮映射横滑 + 两端滚动按钮 + 加号新建 + 带计数/搜索的溢出下拉。
// 视觉语言对齐终端面板（TerminalPaneContent）：顶栏整体浅灰、无底边分隔线，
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
import { modShortcutLabel } from '../../../utils/shortcutLabels'
import type { WebTabViewHandle } from './WebTabView'
import {
  dropGovernorHibernatedMark,
  markGovernorHibernatedTab
} from '../../../services/webviewResourceGovernor'
import {
  SIDEBAR_WEB_TAB_DRAG_MIME,
  endSidebarWebTabDrag,
  getEditorWebTabDrag,
  startSidebarWebTabDrag,
  WEB_TAB_REORDER_MIME,
  endWebTabReorderDrag,
  getWebTabReorderDrag,
  startWebTabReorderDrag
} from './webTabDragState'
import { closeWebTabWithReset } from './webTabActions'

export interface WebTabStripProps {
  paneId: string
  pane: FreeWebPaneState
  favicons: Record<string, string>
  /** 发声中的标签 id 集（喇叭图标）；键不存在即视为静默 */
  audibleTabs: Record<string, boolean>
  /** 加载中的标签 id 集（P0-6：网站图标位置显示转圈）；键不存在即未在加载 */
  loadingTabs?: Record<string, boolean>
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
  /** 标签实例句柄读取（右键菜单的刷新/休眠依赖 LRU 实驻实例） */
  getTabHandle: (tabId: string) => WebTabViewHandle | undefined
  /** 「移到编辑区」入口（文档工作台侧边浏览器槽位传入；自由组合面板不传，菜单不出现） */
  onMoveToEditor?: (tab: FreeWebTab) => void
  /**
   * 编辑区网页标签拖入本标签条的承接入口（文档工作台侧边浏览器槽位传入；
   * 自由组合面板不传，落位不接受）。insertIndex 按落点半区换算，等于 tabs.length 即追加。
   */
  onEditorWebTabDrop?: (editorTabPath: string, insertIndex: number) => void
}

interface TabMenuEntry {
  key: string
  label: string
  /** 缺省为纯文本行（关闭组对齐 WorkbenchTabBar 的无图标风格） */
  icon?: string
  /** 右侧快捷键提示（kb 槽位无 Ctrl+W 焦点路由，不展示） */
  shortcut?: string
  disabled?: boolean
  action: () => void
}

interface TabContextMenuState {
  x: number
  y: number
  tab: FreeWebTab
}

export function renderTabFaviconContent(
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
      <span className="w-[14px] h-[14px] rounded-[3px] flex items-center justify-center bg-gray-200/80 dark:bg-white/10 text-gray-500 dark:text-gray-400 shrink-0">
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

function WebTabStripInner({
  paneId,
  pane,
  favicons,
  audibleTabs,
  loadingTabs,
  onTabFaviconError,
  headerLeading,
  kbCompactHeader = false,
  onDragPointerDown,
  onHeaderDoubleClick,
  headerActions,
  getTabHandle,
  onMoveToEditor,
  onEditorWebTabDrop
}: WebTabStripProps): JSX.Element {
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
  const [tabContextMenu, setTabContextMenu] = useState<TabContextMenuState | null>(null)
  const tabContextMenuRef = useRef<HTMLDivElement | null>(null)
  // 编辑区网页标签拖入的落位提示：胶囊左/右半区边线，或末尾追加高亮
  const [editorDropHint, setEditorDropHint] = useState<
    { kind: 'edge'; tabId: string; side: 'left' | 'right' } | { kind: 'append' } | null
  >(null)

  useEffect(() => {
    const clearDropHint = (): void => setEditorDropHint(null)
    window.addEventListener('dragend', clearDropHint)
    window.addEventListener('drop', clearDropHint)
    return () => {
      window.removeEventListener('dragend', clearDropHint)
      window.removeEventListener('drop', clearDropHint)
    }
  }, [])

  const activeTab = useMemo(
    () => pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0],
    [pane.tabs, pane.activeTabId]
  )

  // 关闭语义（2026-12-02 用户裁决）：
  // - 多标签：直接关闭，无确认（与常规浏览器一致，URL 经历史可找回）；
  // - 仅剩一个非起始页标签：允许关闭，同样无确认——关闭只是复位回起始页，
  //   面板保留、URL 经历史可找回，与多标签关闭损失同级，不值得打断；
  // - 起始页形态的末标签没有可关闭的内容，不渲染关闭按钮。
  // 实现与 Ctrl+W 命令通道共享 closeWebTabWithReset（webTabActions.ts），避免语义漂移。
  const requestCloseTab = useCallback(
    (tab: FreeWebTab): void => {
      closeWebTabWithReset(actions, binding.reader, tab)
    },
    [actions, binding]
  )

  // 右键菜单（对标浏览器标签菜单 + 项目实际能力）：
  // 复制/刷新/复制链接/系统浏览器打开/休眠/关闭三件套。
  // 所有 store 操作走 binding 通道（自由工作台与知识库槽位同一套语义）；
  // 批量关闭每次迭代前经 binding.reader 复核最新快照，逐发 webCloseTab，
  // 末标签复位起始页的既有语义由 requestCloseTab 兜底继承。
  const hibernateTab = useCallback(
    (tab: FreeWebTab): void => {
      const paneNow = binding.reader.getPane()
      if (!paneNow) return
      const latest = paneNow.tabs.find((t) => t.id === tab.id)
      if (!latest?.url || latest.isHibernated) return
      const handle = getTabHandle(tab.id)
      if (!handle) return
      // 活跃标签必须保持实驻（LRU 救援链对活跃标签无条件唤醒）：先切走再休眠。
      // 邻位激活后目标标签退回温备，Governor 强休标记阻止救援链把它就地唤醒——
      // 用户再次显式点击激活即消费标记恢复唤醒，与内存压力强休的回归路径完全一致。
      if (paneNow.activeTabId === tab.id) {
        if (paneNow.tabs.length <= 1) return
        const index = paneNow.tabs.findIndex((t) => t.id === tab.id)
        const neighbor = paneNow.tabs[index + 1] ?? paneNow.tabs[index - 1]
        if (!neighbor) return
        binding.actions.webActivateTab(neighbor.id)
      }
      markGovernorHibernatedTab(paneId, tab.id)
      // 手动休眠失败的收敛语义与 LRU 驱逐不同：LRU 驱逐对象本来非实驻、失败落快照即可真卸载，
      // 而手动休眠的目标多为温备实驻标签——失败落假快照会让实体 webview 永久驻留（实驻集合内
      // 驱逐循环跳过、救援链被标记阻断），故失败时改为撤销标记放弃休眠：
      // - suspend 完全失败（页面未动）：退回正常温备，后续驱逐链自然会重试回收；
      // - suspend 半失败（页面已撕到 about:blank 但收尾失败）：救援链按 active/warm 语义就地唤醒修复。
      const suspendWithTimeout = Promise.race([
        handle.suspend(),
        new Promise<{ success: boolean; error?: string }>((resolve) =>
          setTimeout(() => resolve({ success: false, error: 'suspend timeout' }), 2500)
        )
      ])
      void suspendWithTimeout.then((result) => {
        if (result?.success) return
        dropGovernorHibernatedMark(paneId, tab.id)
      })
    },
    [paneId, binding, getTabHandle]
  )

  const reloadTab = useCallback(
    (tab: FreeWebTab): void => {
      if (!tab.url) return
      const handle = getTabHandle(tab.id)
      if (handle) {
        // 实例为权威：store 的 isHibernated 与实例 ref 无同步通道，只看 store 会把
        // 实驻休眠标签送进同址重导航——清休眠态无人同步进实例（isHibernatedRef 仅挂载时
        // 初始化），webview 永久卡 about:blank。休眠实例必须走 resume() 正链路：
        // 唤醒本身即按快照 URL 整页重载，天然满足刷新语义（滚动恢复只是附带红利）。
        if (handle.isHibernated()) {
          void handle.resume()
        } else {
          handle.reload()
        }
        return
      }
      // 无实例（已卸载/休眠真卸载）：同址重导航即重新加载（导航弃休眠快照，走 reactiveUrl 管道常载）
      binding.actions.webNavigateTab(tab.id, tab.url, 'user')
    },
    [binding, getTabHandle]
  )

  const closeOtherTabs = useCallback(
    (tab: FreeWebTab): void => {
      const paneNow = binding.reader.getPane()
      if (!paneNow) return
      const ids = paneNow.tabs.filter((t) => t.id !== tab.id).map((t) => t.id)
      for (const id of ids) {
        const current = binding.reader.getPane()
        if (!current) return
        const victim = current.tabs.find((t) => t.id === id)
        if (!victim) continue
        if (current.tabs.length <= 1) {
          if (victim.url) webNavigateTab(victim.id, '', 'user')
          continue
        }
        webCloseTab(victim.id)
      }
    },
    [binding, webCloseTab, webNavigateTab]
  )

  const closeRightTabs = useCallback(
    (tab: FreeWebTab): void => {
      const paneNow = binding.reader.getPane()
      if (!paneNow) return
      const index = paneNow.tabs.findIndex((t) => t.id === tab.id)
      if (index < 0) return
      const ids = paneNow.tabs.slice(index + 1).map((t) => t.id)
      for (const id of ids) {
        const current = binding.reader.getPane()
        if (!current) return
        const victim = current.tabs.find((t) => t.id === id)
        if (!victim) continue
        if (current.tabs.length <= 1) {
          if (victim.url) webNavigateTab(victim.id, '', 'user')
          continue
        }
        webCloseTab(victim.id)
      }
    },
    [binding, webCloseTab, webNavigateTab]
  )

  // 右键菜单外部点击与 Esc 收起（与溢出下拉同一交互模型）
  useEffect(() => {
    if (!tabContextMenu) return
    const handlePointerDown = (e: MouseEvent): void => {
      const target = e.target as Node
      if (!tabContextMenuRef.current?.contains(target)) {
        setTabContextMenu(null)
      }
    }
    const handleKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setTabContextMenu(null)
    }
    window.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKey)
    return () => {
      window.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKey)
    }
  }, [tabContextMenu])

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

  // 右键菜单目标标签的实时解析：菜单打开期间标签被别处关闭时不渲染残菜单；
  // 条目禁用态按实时快照计算（休眠态/位置可能在外部变化）。
  const menuTarget = tabContextMenu
    ? pane.tabs.find((t) => t.id === tabContextMenu.tab.id)
    : undefined

  const buildTabMenuEntries = (target: FreeWebTab): Array<TabMenuEntry | 'separator'> => {
    const targetIndex = pane.tabs.findIndex((t) => t.id === target.id)
    const isLast = targetIndex >= 0 && targetIndex === pane.tabs.length - 1
    const singleActiveTab =
      pane.tabs.length <= 1 && pane.activeTabId === target.id
    const canHibernate = Boolean(
      target.url &&
        !target.isHibernated &&
        getTabHandle(target.id) &&
        !singleActiveTab
    )
    const entries: Array<TabMenuEntry | 'separator'> = [
      {
        key: 'new_tab',
        label: '新建标签页',
        icon: 'add',
        action: () => webAddTab()
      },
      {
        key: 'duplicate_tab',
        label: '复制标签页',
        icon: 'file_copy',
        action: () => webAddTab(target.url || undefined, 'user')
      },
      'separator',
      {
        key: 'reload_tab',
        label: '刷新',
        icon: 'refresh',
        disabled: !target.url,
        action: () => reloadTab(target)
      },
      {
        key: 'toggle_mute',
        label: target.audioMuted ? '取消此标签页静音' : '将此标签页静音',
        icon: target.audioMuted ? 'volume_up' : 'volume_off',
        action: () => actions.webSetTabMuted(target.id, !target.audioMuted)
      },
      'separator',
      {
        key: 'copy_link',
        label: '复制链接',
        icon: 'content_copy',
        disabled: !target.url,
        action: () => {
          // 走主进程剪贴板：webview 交互后宿主 document 常处失焦态，
          // navigator.clipboard.writeText 必然拒绝（与地址栏复制按钮同一通道）
          void window.api.writeClipboardText(target.url).catch(() => undefined)
        }
      },
      {
        key: 'open_external',
        label: '在系统浏览器中打开',
        icon: 'open_in_new',
        disabled: !target.url,
        action: () => {
          void window.api.openExternal(target.url).catch(() => undefined)
        }
      },
      ...(onMoveToEditor
        ? [
            {
              key: 'move_to_editor',
              label: '移到编辑区',
              icon: 'web_asset',
              disabled: !target.url,
              action: () => onMoveToEditor(target)
            } satisfies TabMenuEntry
          ]
        : []),
      'separator',
      {
        key: 'hibernate_tab',
        label: '休眠此标签页',
        icon: 'bedtime',
        disabled: !canHibernate,
        action: () => hibernateTab(target)
      },
      'separator',
      {
        key: 'close_tab',
        label: '关闭',
        icon: 'close',
        shortcut: !kbCompactHeader ? modShortcutLabel('w') : undefined,
        disabled: pane.tabs.length <= 1 && !target.url,
        action: () => requestCloseTab(target)
      },
      {
        key: 'close_others',
        label: '关闭其他标签页',
        disabled: pane.tabs.length <= 1,
        action: () => closeOtherTabs(target)
      },
      {
        key: 'close_right',
        label: '关闭右侧标签页',
        disabled: isLast,
        action: () => closeRightTabs(target)
      },
      'separator',
      {
        key: 'reopen_closed_tab',
        label: '重新打开关闭的标签页',
        icon: 'restart_alt',
        shortcut: modShortcutLabel('t', { shift: true }),
        action: () => {
          actions.webReopenClosedTab()
        }
      }
    ]
    return entries
  }

  const renderTabPill = (tab: FreeWebTab): JSX.Element => {
    const isActive = tab.id === activeTab?.id
    const isAudible = audibleTabs[tab.id] === true && !tab.isHibernated
    const isLoading = loadingTabs?.[tab.id] === true && !tab.isHibernated
    const isMuted = tab.audioMuted === true
    // 「移到编辑区」能力在位（文档工作台侧边浏览器）时标签可拖拽：
    // 拖到顶部标签栏即移入编辑区，落位/放置语义由 WorkbenchTabBar 侧承接；
    // text/plain 附带网址是浏览器对齐的平台行为（拖入文本输入区即插入链接）。
    const canDragToEditor = Boolean(onMoveToEditor && tab.url)
    return (
      <div
        key={tab.id}
        role="button"
        tabIndex={0}
        data-web-tab-id={tab.id}
        draggable
        onDragStart={(e) => {
          // P1-4 同面板排序与「移到编辑区」双通道并存：
          // 数据两侧都写入，落位目标按 MIME/内存会话判别归属；
          // 自由面板无编辑区通道时只有排序数据生效。
          e.dataTransfer.effectAllowed = 'copyMove'
          try {
            e.dataTransfer.setData(WEB_TAB_REORDER_MIME, JSON.stringify({ paneId, tabId: tab.id }))
          } catch {
            // ignore
          }
          startWebTabReorderDrag({ paneId, tabId: tab.id })
          if (canDragToEditor) {
            e.dataTransfer.setData('text/plain', tab.url)
            try {
              e.dataTransfer.setData(SIDEBAR_WEB_TAB_DRAG_MIME, JSON.stringify({ tabId: tab.id }))
            } catch {
              // ignore
            }
            startSidebarWebTabDrag({ tabId: tab.id, url: tab.url })
          }
        }}
        onDragEnd={() => {
          endWebTabReorderDrag()
          endSidebarWebTabDrag()
        }}
        onClick={() => webActivateTab(tab.id)}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setOverflowOpen(false)
          setTabContextMenu({ x: e.clientX, y: e.clientY, tab })
        }}
        onAuxClick={(e) => {
          // 中键关闭（浏览器标签标准手势），与关闭按钮同一语义
          if (e.button === 1) {
            e.preventDefault()
            e.stopPropagation()
            requestCloseTab(tab)
          }
        }}
        onMouseDown={(e) => {
          if (e.button === 1) e.preventDefault()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            webActivateTab(tab.id)
          }
        }}
        onDragOver={(e) => {
          // 编辑区网页标签拖入：左/右半区落位提示（拖拽会话内存判别，不依赖 types 嗅探）
          const reorder = getWebTabReorderDrag()
          if (reorder && reorder.paneId === paneId && reorder.tabId !== tab.id) {
            e.preventDefault()
            e.stopPropagation()
            e.dataTransfer.dropEffect = 'move'
            const rect = e.currentTarget.getBoundingClientRect()
            const side = e.clientX - rect.left < rect.width / 2 ? 'left' : 'right'
            setEditorDropHint((prev) =>
              prev?.kind === 'edge' && prev.tabId === tab.id && prev.side === side
                ? prev
                : { kind: 'edge', tabId: tab.id, side }
            )
            // 拖到标签条两端时自动横向滚动（P1-4）
            const scroller = scrollerRef.current
            if (scroller) {
              const sRect = scroller.getBoundingClientRect()
              if (e.clientX < sRect.left + 32) scroller.scrollLeft -= 18
              else if (e.clientX > sRect.right - 32) scroller.scrollLeft += 18
            }
            return
          }
          if (!getEditorWebTabDrag() || !onEditorWebTabDrop) return
          e.preventDefault()
          e.stopPropagation()
          e.dataTransfer.dropEffect = 'move'
          const rect = e.currentTarget.getBoundingClientRect()
          const side = e.clientX - rect.left < rect.width / 2 ? 'left' : 'right'
          setEditorDropHint((prev) =>
            prev?.kind === 'edge' && prev.tabId === tab.id && prev.side === side
              ? prev
              : { kind: 'edge', tabId: tab.id, side }
          )
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
          setEditorDropHint((prev) =>
            prev?.kind === 'edge' && prev.tabId === tab.id ? null : prev
          )
        }}
        onDrop={(e) => {
          const reorder = getWebTabReorderDrag()
          if (reorder && reorder.paneId === paneId && reorder.tabId !== tab.id) {
            e.preventDefault()
            e.stopPropagation()
            const rect = e.currentTarget.getBoundingClientRect()
            const side = e.clientX - rect.left < rect.width / 2 ? 'left' : 'right'
            const baseIndex = pane.tabs.findIndex((t) => t.id === tab.id)
            setEditorDropHint(null)
            if (baseIndex < 0) return
            // 同面板换位：先剔除源标签再按半区换算目标索引
            const sourceIndex = pane.tabs.findIndex((t) => t.id === reorder.tabId)
            if (sourceIndex < 0) return
            let targetIndex = baseIndex + (side === 'right' ? 1 : 0)
            if (sourceIndex < targetIndex) targetIndex -= 1
            actions.webMoveTab(reorder.tabId, targetIndex)
            return
          }
          const payload = getEditorWebTabDrag()
          if (!payload || !onEditorWebTabDrop) return
          e.preventDefault()
          e.stopPropagation()
          const rect = e.currentTarget.getBoundingClientRect()
          const side = e.clientX - rect.left < rect.width / 2 ? 'left' : 'right'
          const baseIndex = pane.tabs.findIndex((t) => t.id === tab.id)
          setEditorDropHint(null)
          if (baseIndex < 0) return
          onEditorWebTabDrop(payload.tabPath, baseIndex + (side === 'right' ? 1 : 0))
        }}
        title={tab.title || webDomainOf(tab.url) || '新标签页'}
        style={{ minWidth: '88px', maxWidth: '176px' }}
        className={`group relative h-[28px] shrink-0 flex items-center gap-1.5 px-2 cursor-pointer text-label transition-all duration-150 select-none ${
          isActive
            ? 'bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-100 font-medium rounded-t-md'
            : 'text-gray-500 dark:text-gray-400 rounded-md hover:bg-white/60 dark:hover:bg-white/10 hover:text-gray-700 dark:hover:text-gray-300'
        }`}
      >
        {editorDropHint?.kind === 'edge' && editorDropHint.tabId === tab.id && (
          <span
            className={`pointer-events-none absolute top-1 bottom-0.5 w-[2px] rounded-full bg-primary-fill z-10 ${
              editorDropHint.side === 'left' ? 'left-0' : 'right-0'
            }`}
          />
        )}
        {isLoading ? (
          // P0-6：加载中的标签网站图标位置显示转圈（后台标签进度可感知）
          <span className="w-[14px] h-[14px] shrink-0 flex items-center justify-center">
            <AppIcon name="progress_activity" size={13} className="animate-spin text-primary" />
          </span>
        ) : (
          renderTabFaviconContent(tab, favicons, onTabFaviconError)
        )}
        <span className="truncate flex-1">
          {tab.title || webDomainOf(tab.url) || '新标签页'}
        </span>
        {(isMuted || isAudible) && (
          // P0-7 静音切换按钮：点击不激活标签（stopPropagation）。
          // 静音标签始终显示灰色 volume_off（即使当前无声，状态可感知）；
          // 未静音且发声中显示 volume_up。
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              actions.webSetTabMuted(tab.id, !isMuted)
            }}
            onMouseDown={(e) => e.stopPropagation()}
            title={isMuted ? '取消此标签页静音' : '将此标签页静音'}
            className={`w-[18px] h-[18px] rounded-md flex items-center justify-center shrink-0 transition-colors ${
              isMuted
                ? 'text-gray-400 hover:bg-black/10 hover:text-gray-600 dark:hover:bg-white/10 dark:hover:text-gray-200'
                : 'text-primary hover:bg-black/10 dark:hover:bg-white/10'
            }`}
          >
            <AppIcon name={isMuted ? 'volume_off' : 'volume_up'} size={13} />
          </button>
        )}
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
            className={`w-[18px] h-[18px] rounded-md flex items-center justify-center text-gray-400 hover:bg-black/10 hover:text-gray-700 dark:hover:bg-white/10 dark:hover:text-gray-200 shrink-0 transition-opacity ${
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
        onDragOver={(e) => {
          // 同面板排序拖到空白处 = 移到末尾；胶囊半区落位由胶囊自身承接（stopPropagation）
          const reorder = getWebTabReorderDrag()
          if (reorder && reorder.paneId === paneId) {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            if ((e.target as HTMLElement).closest('[data-web-tab-id]')) return
            setEditorDropHint((prev) => (prev?.kind === 'append' ? prev : { kind: 'append' }))
            return
          }
          // 编辑区网页标签拖入：胶囊半区落位由胶囊自身承接（stopPropagation），
          // 条内其余区域（空白/加号/溢出按钮）统一按追加到末尾处理
          if (!getEditorWebTabDrag() || !onEditorWebTabDrop) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          if ((e.target as HTMLElement).closest('[data-web-tab-id]')) return
          setEditorDropHint((prev) => (prev?.kind === 'append' ? prev : { kind: 'append' }))
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
          setEditorDropHint(null)
        }}
        onDrop={(e) => {
          const reorder = getWebTabReorderDrag()
          if (reorder && reorder.paneId === paneId) {
            e.preventDefault()
            e.stopPropagation()
            setEditorDropHint(null)
            // 空白处落位 = 移到末尾（webMoveTab 内部 splice 换算与胶囊半区一致：
            // length-1 是剔除源标签后的末尾索引）
            actions.webMoveTab(reorder.tabId, pane.tabs.length - 1)
            return
          }
          const payload = getEditorWebTabDrag()
          if (!payload || !onEditorWebTabDrop) return
          e.preventDefault()
          e.stopPropagation()
          setEditorDropHint(null)
          onEditorWebTabDrop(payload.tabPath, pane.tabs.length)
        }}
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
            className="no-drag w-5 h-7 shrink-0 rounded-md flex items-center justify-center text-gray-500 hover:text-gray-800 hover:bg-black/5 transition-colors dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-gray-100"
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
            className="no-drag w-5 h-7 shrink-0 rounded-md flex items-center justify-center text-gray-500 hover:text-gray-800 hover:bg-black/5 transition-colors dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-gray-100"
          >
            <AppIcon name="chevron_right" size={14} />
          </button>
        )}

        <button
          type="button"
          onClick={() => webAddTab()}
          title="新建标签页"
          data-no-pane-drag
          className={`no-drag w-7 h-7 shrink-0 rounded-lg flex items-center justify-center transition-colors ${
            editorDropHint?.kind === 'append'
              ? 'text-primary bg-primary-fill/10 ring-1 ring-inset ring-primary/30'
              : 'text-gray-500 hover:text-gray-800 hover:bg-black/[0.06] dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-gray-100'
          }`}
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
                ? 'text-primary bg-primary-fill/10 hover:bg-primary-fill/15'
                : 'text-gray-500 hover:text-gray-800 hover:bg-black/[0.06] dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-gray-100'
            }`}
          >
            <AppIcon name="keyboard_arrow_down" size={15} />
            <span className="px-1 min-w-[16px] h-[15px] rounded-full text-tiny leading-[15px] text-center font-semibold bg-black/[0.06] dark:bg-white/10">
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
            <div className="p-2 border-b border-black/5 dark:border-white/10">
              <div className="h-8 px-2.5 rounded-lg border border-black/10 bg-white/70 dark:border-white/10 dark:bg-white/[0.06] flex items-center gap-1.5">
                <AppIcon name="search" size={14} className="text-gray-400 shrink-0" />
                <input
                  ref={overflowSearchRef}
                  type="text"
                  value={overflowQuery}
                  onChange={(e) => setOverflowQuery(e.target.value)}
                  placeholder="过滤已打开的标签页..."
                  className="w-full bg-transparent text-label text-gray-800 placeholder:text-gray-400/80 focus:outline-none dark:text-gray-100"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
              {filteredOverflowTabs.length === 0 ? (
                <div className="py-6 text-center text-label text-gray-400">无匹配标签页</div>
              ) : (
                filteredOverflowTabs.map((tab) => {
                  const isItemActive = tab.id === activeTab?.id
                  const isItemAudible = audibleTabs[tab.id] === true && !tab.isHibernated
                  return (
                    <div
                      key={tab.id}
                      onClick={() => {
                        setOverflowOpen(false)
                        webActivateTab(tab.id)
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        setOverflowOpen(false)
                        setTabContextMenu({ x: e.clientX, y: e.clientY, tab })
                      }}
                      className={`group flex items-center gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer text-label transition-colors ${
                        isItemActive
                          ? 'bg-primary-fill/10 text-primary font-medium'
                          : 'text-gray-700 hover:bg-black/5 dark:text-gray-200 dark:hover:bg-white/[0.08]'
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
                      {isItemAudible && (
                        <AppIcon name="volume_up" size={13} className="text-primary shrink-0" />
                      )}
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
                          className="w-5 h-5 rounded-md flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-black/10 dark:hover:bg-white/10 text-gray-400"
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

      {tabContextMenu && menuTarget &&
        createPortal(
          <div
            ref={tabContextMenuRef}
            key={`${tabContextMenu.x}-${tabContextMenu.y}`}
            style={{
              left: Math.max(8, Math.min(window.innerWidth - 216, tabContextMenu.x)),
              top: Math.max(8, Math.min(window.innerHeight - 340, tabContextMenu.y))
            }}
            className={`no-drag fixed z-popover w-[208px] py-1.5 liquid-glass-menu rounded-xl text-label select-none context-menu-animate ${
              window.innerHeight - 340 < tabContextMenu.y - 8 ? 'context-menu-animate-up' : ''
            }`}
            role="menu"
          >
            {buildTabMenuEntries(menuTarget).map((entry, index) => {
              if (entry === 'separator') {
                return (
                  <div
                    key={`sep-${index}`}
                    className="my-1 border-t border-black/5 dark:border-white/10"
                    role="separator"
                  />
                )
              }
              return (
                <button
                  key={entry.key}
                  type="button"
                  role="menuitem"
                  disabled={entry.disabled}
                  onClick={() => {
                    if (entry.disabled) return
                    setTabContextMenu(null)
                    entry.action()
                  }}
                  className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-text-primary ${
                    entry.disabled
                      ? 'opacity-40 cursor-not-allowed'
                      : 'hover:bg-black/5 dark:hover:bg-white/10'
                  }`}
                >
                  {entry.icon && (
                    <AppIcon name={entry.icon} size={14} className="text-text-secondary shrink-0" />
                  )}
                  <span className="flex-1 min-w-0 truncate">{entry.label}</span>
                  {entry.shortcut && (
                    <span className="text-caption text-text-secondary font-mono shrink-0">
                      {entry.shortcut}
                    </span>
                  )}
                </button>
              )
            })}
          </div>,
          document.body
        )}
    </>
  )
}

const WebTabStrip = memo(WebTabStripInner)
export default WebTabStrip
