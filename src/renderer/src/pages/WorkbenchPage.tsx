import { useEffect, useState, useCallback } from 'react'
import {
  useWorkbenchStore,
  WORKBENCH_MIN_EDITOR_WIDTH,
  KB_DOCK_WIDTH,
  KB_PRIMARY_WIDTH_MIN,
  EDITOR_BROWSER_PANE_KEY,
  webTabPathOf
} from '../store/workbenchStore'
import { computeWorkbenchLayout } from '../utils/workbenchLayoutWidth'
import { useAppStore } from '../store/appStore'
import WorkbenchFileTree from '../components/workbench/files/WorkbenchFileTree'
import WorkbenchEditor from '../components/workbench/WorkbenchEditor'
import KbSidebarPanelsHost from '../components/workbench/KbSidebarPanelsHost'
import WorkbenchWebTabsHost from '../components/workbench/WorkbenchWebTabsHost'
import WorkbenchQuickOpenModal from '../components/workbench/WorkbenchQuickOpenModal'
import { requestUploadNodesToAi, routeAskSidebarToPanel } from '../components/workbench/workbenchAiEvents'
import { AppIcon } from '../components/icons/AppIcon'
import { StatusBanner } from '../components/ui/FormControls'
import {
  getBrowserUsePaneWcId,
  waitForBrowserUsePaneWcId,
  waitForNextBrowserUsePaneWcId
} from '../services/browserUseBridge'
import { kbAiWebviewInstanceId } from '../components/workbench/kbPanelKeys'
import { createKbBrowserBinding, ensureKbBrowserSeeded, kbBrowserPaneKey } from '../components/workbench/panels/browser/kbBrowserPanelStore'

interface WorkbenchPageProps {
  isActive?: boolean
}

export default function WorkbenchPage({ isActive = true }: WorkbenchPageProps): JSX.Element {
  const isInitialized = useWorkbenchStore((s) => s.isInitialized)
  const initWorkbench = useWorkbenchStore((s) => s.initWorkbench)
  const leftPaneWidth = useWorkbenchStore((s) => s.leftPaneWidth)
  const leftPaneMinWidth = useWorkbenchStore((s) => s.leftPaneMinWidth)
  const rightPaneWidth = useWorkbenchStore((s) => s.rightPaneWidth)
  const viewportWidth = useWorkbenchStore((s) => s.viewportWidth)
  const isLeftCollapsed = useWorkbenchStore((s) => s.isLeftCollapsed)
  const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen)
  const hasKbPanels = useWorkbenchStore((s) => Object.keys(s.kbPanels).length > 0)
  const secondaryOrderLen = useWorkbenchStore((s) => s.kbSecondary.order.length)
  const secondaryOpen = useWorkbenchStore((s) => s.kbSecondary.open)
  const kbPrimaryWidth = useWorkbenchStore((s) => s.kbPrimaryWidth)
  const hasAiPanel = useWorkbenchStore((s) => Object.values(s.kbPanels).some((p) => p.kind === 'ai'))
  const setLeftPaneWidth = useWorkbenchStore((s) => s.setLeftPaneWidth)
  const setRightPaneWidth = useWorkbenchStore((s) => s.setRightPaneWidth)
  const error = useWorkbenchStore((s) => s.error)
  const clearError = useWorkbenchStore((s) => s.clearError)
  const notice = useWorkbenchStore((s) => s.notice)
  const clearNotice = useWorkbenchStore((s) => s.clearNotice)
  const draggingNodes = useWorkbenchStore((s) => s.draggingNodes)
  const pendingMindmapDeletions = useWorkbenchStore((s) => s.pendingMindmapDeletions)
  const confirmMindmapDeletions = useWorkbenchStore((s) => s.confirmMindmapDeletions)

  const [isDraggingLeft, setIsDraggingLeft] = useState(false)
  const [isDraggingRight, setIsDraggingRight] = useState(false)
  // 侧边栏折叠后内容保活挂载：单容器 CSS 排序架构下面板实例永不卸载（销毁除外），
  // 整体收起只是 display 切换；零实例时才真正卸载宿主（重开为空态重新播种）。
  const [hostMounted, setHostMounted] = useState<boolean>(() => sidebarOpen && hasKbPanels)

  // 初始化加载上次偏好与工作区
  useEffect(() => {
    void initWorkbench()
  }, [initWorkbench])

  // 「在文件树中显示」发起时若左栏收起，由常驻页面宿主负责展开——
  // 文件树收起即卸载，自己看不到这个 pending 态（消费在树挂载后完成）。
  const pendingTreeReveal = useWorkbenchStore((s) => s.pendingTreeReveal)
  useEffect(() => {
    if (pendingTreeReveal && isLeftCollapsed) {
      useWorkbenchStore.getState().toggleLeftCollapse()
    }
  }, [pendingTreeReveal, isLeftCollapsed])

  // 「在侧边栏中提问」workbench 模式路由单例：必须在页面级订阅而非 AI 实例内——
  // 面板从未创建过 AI 实例时实例级订阅形成无监听者死路（独立审核 P1-3）。
  // productMode 守卫与 MainPage 的消费互斥（那边对 workbench 模式提前 return）。
  useEffect(() => {
    const unsubscribe = window.api.onMainAskSidebar?.(({ text, wcId }) => {
      if (useAppStore.getState().productMode !== 'workbench') return
      routeAskSidebarToPanel({ text, wcId })
    })
    return () => unsubscribe?.()
  }, [])

  // browseruse:create-pane 仲裁应答（文档工作台落地）：
  // Agent browser 工具需要面板时按三条规则决定落点——
  //   1. 侧边栏已有浏览器面板：复用（起始页原地导航，其余追加新标签，按位置矩阵激活）；
  //   2. 请求不带网址且编辑区存在最近使用的网页标签：激活它让网页重新可见并登记；
  //   3. 其他情况：编辑区新开网页标签并激活（Agent 通常在侧边栏对话，
  //      落主编辑区正好形成「左侧对话、主区宽屏网页」布局）。
  // 仲裁路由唯一性：仅 productMode === 'workbench' 时应答，自由工作台模式由
  // FreeWorkbenchPage 落地，两边同时应答时先到者生效，错误应答会抢占成功路径。
  useEffect(() => {
    const unsubscribe = window.api.onBrowserUseCreatePane(({ requestId, url }) => {
      const reply = (payload: { paneId?: string; wcId?: number; error?: string }): void => {
        void window.api
          .browserUsePaneCreated({ requestId, ...payload })
          .catch(() => undefined)
      }
      if (useAppStore.getState().productMode !== 'workbench') return
      const state = useWorkbenchStore.getState()
      const initialUrl = typeof url === 'string' ? url.trim() : ''

      // 规则 1 前置判定：侧边栏浏览器面板是否存在（单例）
      const existingBrowserPanel = Object.values(state.kbPanels).find((p) => p.kind === 'browser')
      if (!existingBrowserPanel) {
        // 规则 2：不带网址且编辑区存在最近使用的网页标签——激活复用
        //（编辑区显示文件时该网页仍保持挂载，激活只是恢复显示并重新登记，不重新加载）
        if (!initialUrl && state.editorWebActiveId) {
          const reactivatePath = webTabPathOf(state.editorWebActiveId)
          if (state.openTabs.some((t) => t.path === reactivatePath)) {
            // 先挂等待者再激活：可见性登记是 effect 驱动的异步链路，
            // 激活后再挂可能错过登记——重激活的网页必会重新登记
            //（失活时已注销），拿到 wcId 才能满足主进程回执契约；
            // 直接回执无 wcId 的 paneId 会被主进程判为创建失败。
            // 停在起始页的网页没有实体 webview，永远等不到登记，
            // 此时回执失败是正确的（空白页对 Agent 本就无可操作目标）。
            const wcIdPromise = waitForNextBrowserUsePaneWcId(EDITOR_BROWSER_PANE_KEY, 6000)
            void state.activateTab(reactivatePath).then((activated) => {
              if (!activated) {
                reply({ paneId: EDITOR_BROWSER_PANE_KEY, error: '编辑区网页标签激活失败' })
                return
              }
              void wcIdPromise.then((wcId) => {
                if (wcId === null) {
                  reply({ paneId: EDITOR_BROWSER_PANE_KEY, error: 'webview 就绪超时' })
                } else {
                  reply({ paneId: EDITOR_BROWSER_PANE_KEY, wcId })
                }
              })
            })
            return
          }
        }
        // 规则 3：编辑区新开网页标签
        const createdPath = state.openWebTab(initialUrl, { source: 'agent' })
        if (!createdPath) {
          reply({ error: '无法在编辑区创建网页标签' })
          return
        }
        if (!initialUrl) {
          // 起始页形态：无实体 webview，无 wcId 可等，直接回执面板身份（与 free 侧同语义）
          reply({ paneId: EDITOR_BROWSER_PANE_KEY })
          return
        }
        // waiter-only 等待「下一次」登记：激活/新开后的登记发生在 webview 就绪那一刻
        void waitForNextBrowserUsePaneWcId(EDITOR_BROWSER_PANE_KEY, 6000).then((wcId) => {
          if (wcId === null) {
            reply({ paneId: EDITOR_BROWSER_PANE_KEY, error: 'webview 就绪超时' })
          } else {
            reply({ paneId: EDITOR_BROWSER_PANE_KEY, wcId })
          }
        })
        return
      }

      const panelId = state.ensureBrowserPanel()
      if (!panelId) {
        reply({ error: '无法创建浏览器面板：侧边栏不可用' })
        return
      }
      const paneId = kbBrowserPaneKey(panelId)
      if (!initialUrl) {
        // 起始页形态：无实体 webview，无 wcId 可等，直接回执面板身份（与 free 侧同语义）
        reply({ paneId })
        return
      }
      // 同步播种 + 直接导航首个标签：渲染后 WebTabView 就绪即登记 wcId
      ensureKbBrowserSeeded(panelId)
      const seeded = useWorkbenchStore.getState().panelBrowser[panelId]
      if (!seeded?.tabs[0]) {
        reply({ paneId, error: '浏览器面板播种失败' })
        return
      }
      const binding = createKbBrowserBinding(panelId).actions
      const firstTab = seeded.tabs[0]
      if (!firstTab.url && seeded.tabs.length === 1) {
        // 空白起始页原地导航（对齐 free 侧新面板行为）
        binding.webNavigateTab(firstTab.id, initialUrl, 'agent')
      } else {
        // 复用已有面板：新开标签，不覆盖用户当前页面（对齐外链内开语义）
        binding.webAddTab(initialUrl, 'agent')
      }
      // waiter-only 等待：复用面板时 fast-path 会命中旧标签的 wcId，
      // 必须把本次导航新挂载的 webview 交给 main（契约差异见 browserUseBridge）
      void waitForNextBrowserUsePaneWcId(paneId, 6000).then((wcId) => {
        if (wcId === null) {
          reply({ paneId, error: 'webview 就绪超时' })
        } else {
          reply({ paneId, wcId })
        }
      })
    })
    return unsubscribe
  }, [])

  // browseruse:open-ai-pane 仲裁应答（文档工作台侧边栏 AI 面板）：
  // 仅 productMode === 'workbench' 时应答；
  // - newPane=true 或当前尚无该平台实例：在副栏新建独立 AI 面板并激活（按平台独立占 dock 图标，不顶替已有平台）；
  // - newPane=false 且已存在该平台实例：经 routeKbPanel 激活复用。
  useEffect(() => {
    const unsubscribe = window.api.onBrowserUseOpenAiPane(({ requestId, platform, newPane }) => {
      const reply = (payload: { paneId?: string; wcId?: number; reused?: boolean; error?: string }): void => {
        void window.api
          .browserUseAiPaneOpened({ requestId, ...payload })
          .catch(() => undefined)
      }
      if (useAppStore.getState().productMode !== 'workbench') return
      if (!useAppStore.getState().models.some((m) => m.id === platform)) {
        reply({ error: `未找到平台配置: ${platform}` })
        return
      }
      const state = useWorkbenchStore.getState()
      const hasPlatformPanel = Object.values(state.kbPanels).some(
        (p) => p.kind === 'ai' && p.platform === platform
      )
      const reused = !newPane && hasPlatformPanel
      const panelId = reused
        ? state.routeKbPanel('ai', { platform })
        : state.createKbPanel('ai', { platform, place: 'secondary' })
      if (!panelId) {
        reply({ error: '无法在侧边栏打开 AI 面板' })
        return
      }
      const paneKey = kbAiWebviewInstanceId({ id: panelId, platform }, platform)
      const readyWcId = getBrowserUsePaneWcId(paneKey)
      if (readyWcId !== undefined) {
        reply({ paneId: paneKey, wcId: readyWcId, reused })
        return
      }
      void waitForBrowserUsePaneWcId(paneKey, 8000).then((wcId) => {
        if (wcId === null) {
          reply({ paneId: paneKey, error: '侧边栏 AI 面板 webview 就绪超时' })
        } else {
          reply({ paneId: paneKey, wcId, reused })
        }
      })
    })
    return unsubscribe
  }, [])

  // 宿主挂载的进入/退出：有实例且展开（或曾展开过）即保持挂载；
  // 全部实例销毁（kbPanels 清空）才真正卸载——重开为空态重新播种。
  useEffect(() => {
    // 零实例时也保持挂载：空态的类型选择触发器是唯一的无路由自助入口，
    // 卸载宿主会让零实例用户陷入死胡同（host 消失后无任何创建路径）。
    if (sidebarOpen) setHostMounted(true)
  }, [sidebarOpen])

  const sidebarVisible = sidebarOpen
  const dockVisible = secondaryOrderLen > 0
  const secondaryExpanded = sidebarOpen && secondaryOpen && dockVisible

  // 统一布局计算（偏好值与渲染值分离）：保证左栏 + 编辑区 + 主/副栏 + dock 永不超出视口
  const layout = computeWorkbenchLayout({
    windowWidth: viewportWidth,
    isLeftCollapsed,
    leftPaneWidth,
    leftPaneMinWidth,
    sidebarVisible,
    dockVisible,
    secondaryExpanded,
    rightPaneWidth,
    kbPrimaryWidth
  })

  const startPaneDrag = useCallback(
    (
      e: React.PointerEvent<HTMLDivElement>,
      side: 'left' | 'right'
    ) => {
      e.preventDefault()
      const splitter = e.currentTarget
      const pointerId = e.pointerId
      // 合成事件或指针已取消的场景 setPointerCapture 会抛 NotFoundError，
      // 捕获失败不阻断拖拽（后续 move/up 监听仍挂在 window 上）
      try {
        splitter.setPointerCapture(pointerId)
      } catch {
        // ignore
      }
      const setDragging = side === 'left' ? setIsDraggingLeft : setIsDraggingRight
      setDragging(true)
      let currentWidth =
        side === 'left'
          ? useWorkbenchStore.getState().leftPaneWidth
          : useWorkbenchStore.getState().rightPaneWidth
      let draggedPrimaryWidth = false
      const handlePointerMove = (moveEvent: PointerEvent) => {
        // 拖拽高频过程中仅更新内存状态，避免每帧高频 IPC 写盘引发界面粘滞卡顿
        const st = useWorkbenchStore.getState()
        const isDualExpanded = st.sidebarOpen && st.kbSecondary.open && st.kbSecondary.order.length > 0
        if (side === 'left') {
          currentWidth = setLeftPaneWidth(moveEvent.clientX, false)
        } else if (isDualExpanded) {
          // 副栏展开：外侧拖拽调总宽（副栏弹性吸收差额）
          currentWidth = setRightPaneWidth(window.innerWidth - moveEvent.clientX, false)
        } else {
          // 副栏折叠/无副栏：绝对位置计算主栏目标宽（按当前视口剩余空间限幅，消除压缩态拖拽死区）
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
        setDragging(false)
        try {
          splitter.releasePointerCapture(pointerId)
        } catch {
          // ignore
        }
        window.removeEventListener('pointermove', handlePointerMove)
        window.removeEventListener('pointerup', handlePointerUp)
        // 拖拽结束时单次持久化落盘
        if (draggedPrimaryWidth) {
          // 折叠态拖拽调的是主栏宽度——经 store setter 一次性持久化到 workbench_kbPanels.primaryWidth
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

  const handleLeftSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => startPaneDrag(e, 'left'),
    [startPaneDrag]
  )

  const handleRightSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => startPaneDrag(e, 'right'),
    [startPaneDrag]
  )

  if (!isInitialized) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  return (
    <div
      className="flex h-full w-full overflow-hidden relative select-none"
      style={{ display: isActive ? 'flex' : 'none' }}
    >
      {/* 调整窗格宽度时的透明事件保护遮罩 */}
      {(isDraggingLeft || isDraggingRight) && (
        <div className="fixed inset-0 z-popover cursor-col-resize select-none bg-transparent no-drag" />
      )}

      {/* 错误提示浮层 */}
      {error && <StatusBanner tone="error" message={error} onClose={clearError} />}

      {/* 成功类轻提示：与错误条共用位置，不堆叠 */}
      {!error && notice && (
        <StatusBanner tone="success" message={notice.message} onClose={clearNotice} />
      )}

      {/* 对账判定为外部删除的导图确认条 */}
      {pendingMindmapDeletions && pendingMindmapDeletions.length > 0 && (
        <StatusBanner
          tone="warning"
          showIcon={false}
          className="gap-3"
          message={`检测到 ${pendingMindmapDeletions.length} 份文档已消失，将删除对应笔记记录`}
          actions={
            <>
              <button
                type="button"
                onClick={() => void confirmMindmapDeletions(pendingMindmapDeletions)}
                className="px-2 py-1 bg-white/20 hover:bg-white/30 rounded"
              >
                全部确认
              </button>
              <button
                type="button"
                onClick={() => useWorkbenchStore.setState({ pendingMindmapDeletions: null })}
                className="px-2 py-1 hover:bg-white/20 rounded"
              >
                忽略
              </button>
            </>
          }
        />
      )}

      <div className="flex flex-1 h-full min-w-0">
        {/* 左栏：文件树与搜索 */}
        {!isLeftCollapsed && (
          <div
            className="h-full shrink-0 overflow-hidden"
            style={{ width: `${layout.effectiveLeftWidth}px` }}
          >
            <WorkbenchFileTree />
          </div>
        )}

        {/* 左栏可拖拽 Splitter */}
        {!isLeftCollapsed && (
          <div
            onPointerDown={handleLeftSplitterPointerDown}
            className={`group relative w-[10px] -ml-[5px] h-full cursor-col-resize z-dropdown select-none shrink-0 ${
              isDraggingLeft ? 'bg-primary-fill/60' : 'bg-transparent'
            }`}
            title="拖拽调整左栏宽度"
          >
            <div
              className={`absolute inset-y-0 right-0 w-[4px] transition-colors group-hover:bg-blue-500/40 ${
                isDraggingLeft ? 'bg-primary-fill/60' : ''
              }`}
            />
          </div>
        )}

        {/* 中栏：编辑器区（侧栏折叠时对应角贴齐窗口边缘，不再圆角）。
            relative 定位是编辑区网页标签宿主的 absolute 覆层锚点（WorkbenchWebTabsHost） */}
        <div
          className={`relative flex-1 h-full overflow-hidden flex flex-col bg-white dark:bg-gray-900 border-l border-t border-r border-black/5 dark:border-white/5 ${isLeftCollapsed ? '' : 'rounded-tl-xl'} ${sidebarVisible ? 'rounded-tr-xl' : ''}`}
          style={{ minWidth: WORKBENCH_MIN_EDITOR_WIDTH }}
        >
          <WorkbenchEditor isActive={isActive} />
          <WorkbenchWebTabsHost />
        </div>
        <WorkbenchQuickOpenModal />

        {/* 右栏可拖拽 Splitter：仅副栏展开时可用——折叠/无副栏态内容宽度固定，拖拽无意义 */}
        {sidebarVisible && (
          <div
            onPointerDown={handleRightSplitterPointerDown}
            className={`group relative w-[10px] -mr-[5px] h-full z-dropdown select-none shrink-0 cursor-col-resize ${
              isDraggingRight ? 'bg-primary-fill/60' : 'bg-transparent'
            }`}
            title="拖拽调整侧边栏宽度"
          >
            <div
              className={`absolute inset-y-0 right-0 w-[4px] transition-colors group-hover:bg-blue-500/40 ${
                isDraggingRight ? 'bg-primary-fill/60' : ''
              }`}
            />
          </div>
        )}

        {/* 右栏：主/副侧边栏容器（单容器 CSS 排序——面板实例池在宿主内绝对定位，
            整体收起时 display:none 保活，副栏折叠态容器缩为 主栏+dock） */}
        <div
          className="h-full shrink-0 overflow-hidden rounded-tl-xl bg-white dark:bg-gray-900 border-t border-black/5 dark:border-white/5 relative"
          style={{
            width: sidebarVisible ? `${layout.effectiveRightWidth}px` : 0,
            maxWidth: sidebarVisible
              ? `calc(100% - ${!isLeftCollapsed ? `${layout.effectiveLeftWidth}px - 10px` : '5px'} - ${WORKBENCH_MIN_EDITOR_WIDTH}px)`
              : undefined,
            display: hostMounted ? 'block' : 'none'
          }}
        >
          {hostMounted && (
            <KbSidebarPanelsHost
              isActive={isActive}
              effectivePrimaryWidth={layout.effectivePrimaryWidth}
              effectiveRightWidth={layout.effectiveRightWidth}
            />
          )}
        </div>

        {/* 当拖拽工作区文件且视野内没有 AI 面板时，右侧显示展开停靠感应区（绝对浮层，避免挤压中间编辑器导致抖动） */}
        {draggingNodes && !(sidebarVisible && hasAiPanel) && (
          <div
            onDragOver={(e) => {
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
            }}
            onDrop={(e) => {
              e.preventDefault()
              const dragTypes = e.dataTransfer ? Array.from(e.dataTransfer.types) : []
              if (dragTypes.includes('Files') && !dragTypes.includes('application/x-multichat-workspace-files')) {
                return
              }
              const nodes = useWorkbenchStore.getState().draggingNodes
              if (nodes?.length) requestUploadNodesToAi({ nodes })
            }}
            className="absolute right-0 top-0 bottom-0 w-14 flex flex-col items-center justify-center bg-primary-fill/15 hover:bg-primary-fill/25 border-l-2 border-dashed border-primary/60 cursor-pointer z-popover transition-colors shadow-2xl backdrop-blur-sm"
            title="拖拽到此处展开 AI 侧边栏"
          >
            <div className="flex flex-col items-center gap-2 text-primary font-medium text-label select-none p-2 text-center pointer-events-none">
              <AppIcon name="smart_toy" size={20} className="animate-bounce" />
              <span className="[writing-mode:vertical-lr] tracking-widest text-caption">展开 AI 侧边栏</span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
