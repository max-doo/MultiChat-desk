import { Fragment, useEffect, useState, useCallback } from 'react'
import { useWorkbenchStore, WORKBENCH_MIN_EDITOR_WIDTH } from '../store/workbenchStore'
import { useAppStore } from '../store/appStore'
import WorkbenchFileTree from '../components/workbench/WorkbenchFileTree'
import WorkbenchEditor from '../components/workbench/WorkbenchEditor'
import KbSidebarSlot from '../components/workbench/KbSidebarSlot'
import WorkbenchQuickOpenModal from '../components/workbench/WorkbenchQuickOpenModal'
import { requestUploadNodesToAi, routeAskSidebarToSlot } from '../components/workbench/workbenchAiEvents'
import { AppIcon } from '../components/icons/AppIcon'
import { StatusBanner } from '../components/ui/FormControls'
import { waitForNextBrowserUsePaneWcId } from '../services/browserUseBridge'
import { createKbBrowserBinding, ensureKbBrowserSeeded, kbBrowserPaneKey } from '../components/workbench/kbBrowserSlotStore'

/** 双槽时单槽最小宽度（px），与槽位内容可读性下限对应 */
const KB_SLOT_MIN_WIDTH = 220

interface WorkbenchPageProps {
  isActive?: boolean
}

export default function WorkbenchPage({ isActive = true }: WorkbenchPageProps): JSX.Element {
  const isInitialized = useWorkbenchStore((s) => s.isInitialized)
  const initWorkbench = useWorkbenchStore((s) => s.initWorkbench)
  const leftPaneWidth = useWorkbenchStore((s) => s.leftPaneWidth)
  const rightPaneWidth = useWorkbenchStore((s) => s.rightPaneWidth)
  const isLeftCollapsed = useWorkbenchStore((s) => s.isLeftCollapsed)
  const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen)
  const sidebarSlots = useWorkbenchStore((s) => s.sidebarSlots)
  const sidebarRatio = useWorkbenchStore((s) => s.sidebarRatio)
  const setSidebarRatio = useWorkbenchStore((s) => s.setSidebarRatio)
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
  const [isDraggingRatio, setIsDraggingRatio] = useState(false)
  // 侧边栏折叠后内容保活挂载：配合类型内容的 collapse grace 生命周期
  //（AI 挂起/卸载前保存草稿与 URL），短时反复开合不重载网页。
  const [slotsMounted, setSlotsMounted] = useState<boolean>(() => sidebarOpen && sidebarSlots.length > 0)

  // 初始化加载上次偏好与工作区
  useEffect(() => {
    void initWorkbench()
  }, [initWorkbench])

  // 「在侧边栏中提问」workbench 模式路由单例：必须在页面级订阅而非 AI 实例内——
  // 槽位从未使用 ai 类型时实例不存在，实例级订阅形成无监听者死路（独立审核 P1-3）。
  // productMode 守卫与 MainPage 的消费互斥（那边对 workbench 模式提前 return）。
  useEffect(() => {
    const unsubscribe = window.api.onMainAskSidebar?.(({ text, wcId }) => {
      if (useAppStore.getState().productMode !== 'workbench') return
      routeAskSidebarToSlot({ text, wcId })
    })
    return () => unsubscribe?.()
  }, [])

  // browseruse:create-pane 仲裁应答（文档工作台落地）：Agent browser 工具需要面板时，
  // 落到侧边槽位——已有浏览器槽位复用，无槽位/单槽时创建或旁开，
  // 双槽已满且无浏览器槽位时转换一个非 agent 槽位（类型切换保活，内容可切回，
  // 对齐 focusSlotType 规则 4 先例；聚焦闪烁提示落点）。
  // 仲裁路由唯一性：仅 productMode === 'workbench' 时应答，自由工作台模式由
  // FreeWorkbenchPage 落地，两边同时应答时先到者生效，错误应答会抢占成功路径。
  // 与 free 侧的差异：kb 槽位 id 确定性（slot1/slot2），无需 diff 识别；
  // 标签导航语义与外链内开对齐：首标签是空白起始页则原地导航，其余情况新开标签，
  // 不覆盖用户已有页面。
  useEffect(() => {
    const unsubscribe = window.api.onBrowserUseCreatePane(({ requestId, url }) => {
      const reply = (payload: { paneId?: string; wcId?: number; error?: string }): void => {
        void window.api
          .browserUsePaneCreated({ requestId, ...payload })
          .catch(() => undefined)
      }
      if (useAppStore.getState().productMode !== 'workbench') return
      const state = useWorkbenchStore.getState()
      const slotId = state.ensureBrowserSlot({ allowConvert: true })
      if (!slotId) {
        reply({ error: '无法创建浏览器槽位：侧边栏不可用' })
        return
      }
      const paneId = kbBrowserPaneKey(slotId)
      const initialUrl = typeof url === 'string' ? url.trim() : ''
      if (!initialUrl) {
        // 起始页形态：无实体 webview，无 wcId 可等，直接回执面板身份（与 free 侧同语义）
        reply({ paneId })
        return
      }
      // 同步播种 + 直接导航首个标签：渲染后 FreeWebTabView 就绪即登记 wcId
      ensureKbBrowserSeeded(slotId)
      const seeded = useWorkbenchStore.getState().slotBrowser[slotId]
      if (!seeded?.tabs[0]) {
        reply({ paneId, error: '浏览器槽位播种失败' })
        return
      }
      const binding = createKbBrowserBinding(slotId).actions
      const firstTab = seeded.tabs[0]
      if (!firstTab.url && seeded.tabs.length === 1) {
        // 空白起始页原地导航（对齐 free 侧新面板行为）
        binding.webNavigateTab(firstTab.id, initialUrl, 'agent')
      } else {
        // 复用已有槽位：新开标签，不覆盖用户当前页面（对齐外链内开语义）
        binding.webAddTab(initialUrl, 'agent')
      }
      // waiter-only 等待：复用槽位时 fast-path 会命中旧标签的 wcId，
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

  // 槽位挂载的进入/退出：有槽位且展开（或曾展开过）即保持挂载；
  // 全部槽位关闭（数组清空）才真正卸载——重开为空态重新播种。
  useEffect(() => {
    if (sidebarSlots.length === 0) {
      setSlotsMounted(false)
      return
    }
    if (sidebarOpen) setSlotsMounted(true)
  }, [sidebarOpen, sidebarSlots.length])

  const sidebarVisible = sidebarOpen && sidebarSlots.length > 0
  const isDualSlots = sidebarSlots.length === 2

  const startPaneDrag = useCallback(
    (
      e: React.PointerEvent<HTMLDivElement>,
      side: 'left' | 'right'
    ) => {
      e.preventDefault()
      const splitter = e.currentTarget
      const pointerId = e.pointerId
      splitter.setPointerCapture(pointerId)
      const setDragging = side === 'left' ? setIsDraggingLeft : setIsDraggingRight
      setDragging(true)
      let currentWidth =
        side === 'left'
          ? useWorkbenchStore.getState().leftPaneWidth
          : useWorkbenchStore.getState().rightPaneWidth
      const handlePointerMove = (moveEvent: PointerEvent) => {
        // 拖拽高频过程中仅更新内存状态，避免每帧高频 IPC 写盘引发界面粘滞卡顿
        currentWidth =
          side === 'left'
            ? setLeftPaneWidth(moveEvent.clientX, false)
            : setRightPaneWidth(window.innerWidth - moveEvent.clientX, false)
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
        void window.api.storeSet(
          side === 'left' ? 'workbench_leftPaneWidth' : 'workbench_rightPaneWidth',
          currentWidth
        )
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
      {(isDraggingLeft || isDraggingRight || isDraggingRatio) && (
        <div className="fixed inset-0 z-popover cursor-col-resize select-none bg-transparent" />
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
            style={{ width: `${leftPaneWidth}px` }}
          >
            <WorkbenchFileTree />
          </div>
        )}

        {/* 左栏可拖拽 Splitter */}
        {!isLeftCollapsed && (
          <div
            onPointerDown={handleLeftSplitterPointerDown}
            className={`group relative w-[10px] -ml-[5px] h-full cursor-col-resize z-dropdown select-none shrink-0 ${
              isDraggingLeft ? 'bg-primary/60' : 'bg-transparent'
            }`}
            title="拖拽调整左栏宽度"
          >
            <div
              className={`absolute inset-y-0 right-0 w-[4px] transition-colors group-hover:bg-blue-500/40 ${
                isDraggingLeft ? 'bg-primary/60' : ''
              }`}
            />
          </div>
        )}

        {/* 中栏：Meta Lexical 编辑器（侧栏折叠时对应角贴齐窗口边缘，不再圆角） */}
        <div
          className={`flex-1 h-full overflow-hidden flex flex-col bg-white dark:bg-gray-900 border-l border-t border-r border-black/5 dark:border-white/5 ${isLeftCollapsed ? '' : 'rounded-tl-xl'} ${sidebarVisible ? 'rounded-tr-xl' : ''}`}
          style={{ minWidth: WORKBENCH_MIN_EDITOR_WIDTH }}
        >
          <WorkbenchEditor isActive={isActive} />
        </div>
        <WorkbenchQuickOpenModal />

        {/* 右栏可拖拽 Splitter */}
        {sidebarVisible && (
          <div
            onPointerDown={handleRightSplitterPointerDown}
            className={`group relative w-[10px] -mr-[5px] h-full cursor-col-resize z-dropdown select-none shrink-0 ${
              isDraggingRight ? 'bg-primary/60' : 'bg-transparent'
            }`}
            title="拖拽调整侧边栏宽度"
          >
            <div
              className={`absolute inset-y-0 right-0 w-[4px] transition-colors group-hover:bg-blue-500/40 ${
                isDraggingRight ? 'bg-primary/60' : ''
              }`}
            />
          </div>
        )}

        {/* 右栏：侧边栏槽位容器（1~2 个槽位，类型按槽位可切换，保活挂载） */}
        <div
          className="h-full shrink-0 overflow-hidden rounded-tl-xl bg-white dark:bg-gray-900 border-t border-black/5 dark:border-white/5"
          style={{
            width: sidebarVisible ? `${rightPaneWidth}px` : 0,
            maxWidth: sidebarVisible
              ? `calc(100% - ${!isLeftCollapsed ? `${leftPaneWidth}px - 10px` : '5px'} - ${WORKBENCH_MIN_EDITOR_WIDTH}px)`
              : undefined,
            display: slotsMounted ? 'flex' : 'none'
          }}
        >
          {slotsMounted && sidebarSlots.map((slot, index) => (
            <Fragment key={slot.id}>
              {isDualSlots && index === 1 && (
                <div
                  onPointerDown={(e) => {
                    e.preventDefault()
                    const splitter = e.currentTarget
                    const pointerId = e.pointerId
                    splitter.setPointerCapture(pointerId)
                    setIsDraggingRatio(true)
                    // splitter 与槽位包装同为右栏容器直接子级（Fragment 无 DOM），
                    // parentElement 即容器本身；多上一层会取到页面根行（近窗口宽），
                    // 比例与最小宽保护全部被稀释失效
                    const container = splitter.parentElement
                    const containerWidth = container?.clientWidth ?? rightPaneWidth
                    let currentRatio = useWorkbenchStore.getState().sidebarRatio
                    const handlePointerMove = (moveEvent: PointerEvent): void => {
                      if (!container) return
                      const rect = container.getBoundingClientRect()
                      const raw = (moveEvent.clientX - rect.left) / Math.max(1, rect.width)
                      const minRatio = KB_SLOT_MIN_WIDTH / Math.max(1, containerWidth)
                      const clamped = Math.min(1 - minRatio, Math.max(minRatio, raw))
                      currentRatio = clamped
                      setSidebarRatio(clamped, false)
                    }
                    const handlePointerUp = (): void => {
                      setIsDraggingRatio(false)
                      try {
                        splitter.releasePointerCapture(pointerId)
                      } catch {
                        // ignore
                      }
                      window.removeEventListener('pointermove', handlePointerMove)
                      window.removeEventListener('pointerup', handlePointerUp)
                      setSidebarRatio(currentRatio, true)
                    }
                    window.addEventListener('pointermove', handlePointerMove)
                    window.addEventListener('pointerup', handlePointerUp)
                  }}
                  className={`group relative w-[10px] -mx-[5px] h-full cursor-col-resize z-dropdown select-none shrink-0 ${
                    isDraggingRatio ? 'bg-primary/60' : 'bg-transparent'
                  }`}
                  title="拖拽调整两侧边栏比例"
                >
                  <div
                    className={`absolute inset-y-0 left-1/2 -translate-x-1/2 w-px transition-colors group-hover:bg-blue-500/40 ${
                      isDraggingRatio ? 'bg-primary/60' : 'bg-black/[0.12] dark:bg-white/[0.14]'
                    }`}
                  />
                </div>
              )}
              <div
                className="h-full min-w-0 flex"
                style={{
                  flex: isDualSlots
                    ? index === 0
                      ? sidebarRatio
                      : 1 - sidebarRatio
                    : 1,
                  minWidth: isDualSlots ? KB_SLOT_MIN_WIDTH : 0
                }}
              >
                <KbSidebarSlot
                  slotId={slot.id}
                  type={slot.type}
                  isActive={isActive}
                  sidebarVisible={sidebarVisible}
                />
              </div>
            </Fragment>
          ))}
        </div>

        {/* 当拖拽工作区文件且视野内没有 AI 槽位时，右侧显示展开停靠感应区（绝对浮层，避免挤压中间编辑器导致抖动） */}
        {draggingNodes && !(sidebarVisible && sidebarSlots.some((s) => s.type === 'ai')) && (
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
            className="absolute right-0 top-0 bottom-0 w-14 flex flex-col items-center justify-center bg-primary/15 hover:bg-primary/25 border-l-2 border-dashed border-primary/60 cursor-pointer z-popover transition-colors shadow-2xl backdrop-blur-sm"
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
