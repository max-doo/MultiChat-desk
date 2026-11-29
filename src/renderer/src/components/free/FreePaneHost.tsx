// 自由工作台面板宿主：扁平渲染池中的单个面板
//
// 关键约束（文档 4.3）：
// - 本组件外层节点（PaneHost）严禁常驻 will-change / transform / backdrop-filter，
//   避免形成 fixed 包含块截断内部浮层；玻璃底效果作用于内层卡片。
// - 绝对定位几何由 FreePanePool 投影注入，重排只改 style 不改 key，<webview> 零卸载。
// - 容器查询钩子：内层语义容器开启 containerType:inline-size（Phase 4 细调的基础）。
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type {
  FreeAgentPaneState,
  FreeAiPaneState,
  FreeFilePaneState,
  FreePaneState,
  FreePaneType
} from '../../../../shared/types/freeWorkbench'
import type { LayoutEdge } from '../../../../shared/utils/freeLayout'
import { useFreeWorkbenchStore } from '../../store/freeWorkbenchStore'
import { useAppStore } from '../../store/appStore'
import { AppIcon } from '../icons/AppIcon'
import WebviewCard, { type WebviewCardRef } from '../WebviewCard'
import type { WebviewHibernationStore } from '../../hooks/useWebviewLifecycle'
import { admitAutoResume } from '../../services/webviewResourceGovernor'
import { defaultSelectors } from '../../../../shared/config/selectors'
import { FREE_PANE_TYPE_META } from './freePaneConstants'
import { useFreePaneDrag } from './useFreePaneDrag'
import FreeFilePaneContent from './file/FreeFilePaneContent'
import FreeAgentPaneContent from './agent/FreeAgentPaneContent'
import FreeWebPaneContent from './web/FreeWebPaneContent'
import ConfirmModal from '../ConfirmModal'
import { getOrCreateFilePaneStore } from '../../store/workbenchStore'
import { useStore } from 'zustand'
import { FREE_FILE_SPLITTER_NET_WIDTH } from './freePaneConstants'

/** 拖拽中落点预览盒的几何（与原型一致的半区/中心区提示） */
function dropOverlayStyle(edge: LayoutEdge): CSSProperties {
  switch (edge) {
    case 'left':
      return { left: 4, top: 4, width: 'calc(50% - 6px)', height: 'calc(100% - 8px)' }
    case 'right':
      return { right: 4, top: 4, width: 'calc(50% - 6px)', height: 'calc(100% - 8px)' }
    case 'top':
      return { left: 4, top: 4, width: 'calc(100% - 8px)', height: 'calc(50% - 6px)' }
    case 'bottom':
      return { left: 4, bottom: 4, width: 'calc(100% - 8px)', height: 'calc(50% - 6px)' }
    default:
      return { left: 8, top: 8, width: 'calc(100% - 16px)', height: 'calc(100% - 16px)' }
  }
}

interface PaneCloseButtonProps {
  paneId: string
}

function PaneCloseButton({ paneId }: PaneCloseButtonProps): JSX.Element {
  const setConfirmRequest = useFreeWorkbenchStore((s) => s.setConfirmRequest)
  return (
    <button
      type="button"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => setConfirmRequest({ kind: 'closePane', id: paneId })}
      title="关闭"
      className="w-7 h-7 rounded-lg flex items-center justify-center text-gray-400 hover:text-rose-600 hover:bg-rose-50 transition-colors shrink-0"
    >
      <AppIcon name="close" size={15} />
    </button>
  )
}

interface PaneChromeHeaderProps {
  paneId: string
  type: FreePaneType
  title: string
  canClose: boolean
  onDragPointerDown: (event: React.PointerEvent) => void
  children?: React.ReactNode
}

/** empty/agent/file/web 共用顶栏：拖拽把手 + 类型图标与名称 + 操作区 + 关闭 */
function PaneChromeHeader({
  paneId,
  type,
  title,
  canClose,
  onDragPointerDown,
  children
}: PaneChromeHeaderProps): JSX.Element {
  const meta = FREE_PANE_TYPE_META[type]
  const toggleMaximize = useFreeWorkbenchStore((s) => s.toggleMaximize)
  return (
    <div
      onPointerDown={onDragPointerDown}
      onDoubleClick={(e) => {
        const target = e.target as HTMLElement
        if (target.closest('button, input, textarea, [data-no-pane-drag]')) return
        toggleMaximize(paneId)
      }}
      className="h-10 px-2.5 border-b border-white/40 bg-white/55 flex items-center justify-between gap-2 shrink-0 cursor-grab active:cursor-grabbing select-none"
    >
      <div className="flex items-center gap-2 min-w-0 pointer-events-none">
        <span
          className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 ${meta.iconClass}`}
        >
          <AppIcon name={meta.icon} size={14} />
        </span>
        <span className="text-body font-medium text-gray-700 truncate">{title}</span>
      </div>
      <div className="flex items-center gap-1 shrink-0" data-no-pane-drag>
        {children}
        {canClose && <PaneCloseButton paneId={paneId} />}
      </div>
    </div>
  )
}

const EMPTY_TYPE_OPTIONS: Array<{
  type: Exclude<FreePaneType, 'empty'>
  title: string
  subtitle: string
  hoverBorder: string
}> = [
  {
    type: 'ai',
    title: 'AI 对话面板',
    subtitle: '网页大模型 · 支持统一群发',
    hoverBorder: 'hover:border-blue-300'
  },
  {
    type: 'agent',
    title: '本地 Agent',
    subtitle: '绑定工作区 · 读写与工具执行',
    hoverBorder: 'hover:border-indigo-300'
  },
  {
    type: 'file',
    title: '文件面板',
    subtitle: '多标签文档预览与划词伴读',
    hoverBorder: 'hover:border-amber-300'
  },
  {
    type: 'web',
    title: '网页面板',
    subtitle: '内置浏览与选中伴读',
    hoverBorder: 'hover:border-violet-300'
  }
]

function EmptyPaneBody({ paneId }: { paneId: string }): JSX.Element {
  const initPaneType = useFreeWorkbenchStore((s) => s.initPaneType)
  return (
    <div className="flex-1 min-h-0 bg-white/40 flex flex-col items-center justify-center p-6 overflow-y-auto">
      <div className="w-full max-w-[230px] space-y-2">
        {EMPTY_TYPE_OPTIONS.map((option) => {
          const meta = FREE_PANE_TYPE_META[option.type]
          return (
            <button
              key={option.type}
              type="button"
              onClick={() => initPaneType(paneId, option.type)}
              className={`w-full px-3.5 py-2.5 rounded-xl bg-white/85 hover:bg-white border border-black/[0.06] ${option.hoverBorder} shadow-xs flex items-center gap-3 text-left transition-all`}
            >
              <span
                className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${meta.iconClass}`}
              >
                <AppIcon name={meta.icon} size={15} />
              </span>
              <span className="min-w-0">
                <span className="block text-label font-medium text-gray-800">{option.title}</span>
                <span className="block text-caption text-gray-400">{option.subtitle}</span>
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

interface FreeAiPaneProps {
  pane: FreeAiPaneState
  canClose: boolean
  onDragPointerDown: (event: React.PointerEvent) => void
}

/**
 * AI 面板主体：复用 WebviewCard（参考 WorkbenchAiSidebar 的隔离用法）。
 * - webviewInstanceId = pane.id（全局唯一，同模型多开无 DOM id 冲突）
 * - key 固定 pane.id：切平台时 useWebviewLifecycle 检测 url 变化原地导航，不卸载 webview
 * - 拖拽把手与新对话在 headerActions 注入，不参与 WebviewCard 内部布局
 */
function FreeAiPane({ pane, canClose, onDragPointerDown }: FreeAiPaneProps): JSX.Element {
  const models = useAppStore((s) => s.models)
  const setAiModel = useFreeWorkbenchStore((s) => s.setAiModel)
  const toggleMaximize = useFreeWorkbenchStore((s) => s.toggleMaximize)
  const updateAiSnapshot = useCallback(
    (snapshot: { url: string; draft: string } | null): void => {
      const state = useFreeWorkbenchStore.getState()
      const current = state.panes[pane.id]
      if (!current || current.type !== 'ai') return
      state.commitAiHibernatedSnapshot(pane.id, snapshot)
    },
    [pane.id]
  )
  const cardRef = useRef<WebviewCardRef | null>(null)
  const model = models.find((m) => m.id === pane.modelId) || models[0]
  // 局部抢救脱钩（3.2(2)）：切模型/单窗新对话前若面板处于采集热区，
  // 先轻提示确认 → flush 抢救落盘 → 仅本 paneId detached，再执行变更
  const [pendingMutation, setPendingMutation] = useState<{
    label: string
    run: () => void
  } | null>(null)

  // 按 paneId 注册 webview ref（与 MainPage 壳的 slot-N 键空间隔离）：
  // 统一发送、轮询寻址、伴读注入全部经 appStore.webviewRefs[paneId] 取到本卡片。
  useEffect(() => {
    const store = useAppStore.getState()
    const ref = cardRef.current
    if (ref) store.registerWebviewRef(pane.id, ref)
    return () => {
      const current = cardRef.current
      if (current) useAppStore.getState().unregisterWebviewRef(pane.id, current)
    }
  }, [pane.id])

  // 休眠快照上提适配器（7.2(1) ai 侧）：读写直落 FreeAiPaneState.hibernatedSnapshot，
  // 重启/重挂载后仍可恢复原会话页；shouldAutoResume 走 Governor 配额门禁，
  // 预休眠快照态还原（超配额）时保持休眠直到用户点击「立即唤醒」。
  // read 每次 getState() 取最新，避免闭包缓存陈旧数据。
  const hibernation = useMemo<WebviewHibernationStore>(
    () => ({
      read: () => {
        const state = useFreeWorkbenchStore.getState()
        const current = state.panes[pane.id]
        if (!current || current.type !== 'ai') return null
        const snapshot = current.hibernatedSnapshot ?? null
        return {
          url: snapshot?.url || '',
          draft: snapshot?.draft || '',
          hibernated: Boolean(snapshot)
        }
      },
      write: (snapshot) => {
        updateAiSnapshot({ url: snapshot.url, draft: snapshot.draft })
      },
      clear: () => {
        updateAiSnapshot(null)
      },
      // 预休眠快照态还原（超配额）：forceSleepOnce 名单内的面板必须等用户点击唤醒，
      // 即使配额有空位也不自动加载；常规休眠恢复（挂载即休眠）走配额门禁。
      shouldAutoResume: () => {
        const state = useFreeWorkbenchStore.getState()
        if (state.forceSleepOncePaneIds.includes(pane.id)) return false
        return admitAutoResume()
      }
    }),
    [pane.id, updateAiSnapshot]
  )

  const isPaneHot = useCallback((): boolean => {
    return useAppStore.getState().isFreePaneHot(pane.id)
  }, [pane.id])

  /** 热区变更守卫：命中热区则先弹确认；确认后先抢救脱钩再执行变更 */
  const guardMutation = useCallback(
    (label: string, run: () => void): void => {
      if (!isPaneHot()) {
        run()
        return
      }
      setPendingMutation({ label, run })
    },
    [isPaneHot]
  )

  const executeNewConversation = useCallback((): void => {
    const nv = pane.modelId ? defaultSelectors.models[pane.modelId]?.newConversationUrl : undefined
    if (nv) {
      cardRef.current?.loadURL(nv)
    } else {
      void cardRef.current?.resetToInitial()
    }
  }, [pane.modelId])

  const handleNewConversation = useCallback((): void => {
    guardMutation('开启新对话', executeNewConversation)
  }, [guardMutation, executeNewConversation])

  const handleModelChange = useCallback(
    (modelId: string): void => {
      guardMutation('切换模型', () => setAiModel(pane.id, modelId))
    },
    [guardMutation, setAiModel, pane.id]
  )

  if (!model) {
    return (
      <div className="flex-1 flex items-center justify-center text-caption text-gray-400 bg-white/50">
        无可用模型，请先在设置中启用
      </div>
    )
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <WebviewCard
        key={pane.id}
        id={model.id}
        name={model.name}
        url={model.url}
        logo={model.logo}
        enabled={true}
        slotIndex={99}
        compact={true}
        isolated={true}
        flat={true}
        webviewInstanceId={pane.id}
        hibernation={hibernation}
        onModelChange={handleModelChange}
        onNewConversation={handleNewConversation}
        ref={(ref) => {
          cardRef.current = ref
          // ref 对象在回调到达时已就绪：立即登记，覆盖卸载前的最后窗口期
          if (ref) useAppStore.getState().registerWebviewRef(pane.id, ref)
        }}
        onHeaderPointerDown={onDragPointerDown}
        onHeaderDoubleClick={() => toggleMaximize(pane.id)}
        headerActions={<>{canClose && <PaneCloseButton paneId={pane.id} />}</>}
      />
      {pendingMutation && (
        <ConfirmModal
          isOpen={true}
          title={`${pendingMutation.label}确认`}
          message={`该 AI 正在生成回复或同步会话地址。${pendingMutation.label}会先把已生成的内容保存到历史记录，其余 AI 窗口不受影响。`}
          confirmText="保存并继续"
          cancelText="再等等"
          onCancel={() => setPendingMutation(null)}
          onConfirm={() => {
            const action = pendingMutation
            setPendingMutation(null)
            void useAppStore
              .getState()
              .detachFreePane(pane.id)
              .catch(() => undefined)
              .finally(() => action.run())
          }}
        />
      )}
    </div>
  )
}

interface FreePaneHostProps {
  pane: FreePaneState
  rectStyle: CSSProperties
  canClose: boolean
  zIndex: number
  suppressTransition: boolean
}

interface FreeAgentPaneProps {
  pane: FreeAgentPaneState
  canClose: boolean
  onDragPointerDown: (event: React.PointerEvent) => void
}

/**
 * Agent 面板主体：AgentCard 自带顶栏，拖拽把手/关闭按钮经 headerActions 注入
 * （与 FreeAiPane 的 WebviewCard 注入方式一致）；不使用 PaneChromeHeader。
 */
function FreeAgentPane({ pane, canClose, onDragPointerDown }: FreeAgentPaneProps): JSX.Element {
  const toggleMaximize = useFreeWorkbenchStore((s) => s.toggleMaximize)
  const updateAgentPane = useFreeWorkbenchStore((s) => s.updateAgentPane)
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <FreeAgentPaneContent
        pane={pane}
        onPaneStatePatch={updateAgentPane}
        hideModelSwitcher={true}
        onHeaderPointerDown={onDragPointerDown}
        onHeaderDoubleClick={() => toggleMaximize(pane.id)}
        headerActions={<>{canClose && <PaneCloseButton paneId={pane.id} />}</>}
      />
    </div>
  )
}

interface FreeFilePaneProps {
  pane: FreeFilePaneState
}

/** 文件面板侧栏开关：上移卡片顶部 header（原内嵌于面板内工具行/标签行前导） */
function FileSidebarToggle({ paneId }: { paneId: string }): JSX.Element {
  const storeApi = useMemo(() => getOrCreateFilePaneStore(paneId), [paneId])
  const isLeftCollapsed = useStore(storeApi, (s) => s.isLeftCollapsed)
  return (
    <button
      type="button"
      onClick={() => storeApi.getState().toggleLeftCollapse()}
      className="w-8 h-8 shrink-0 rounded-md flex items-center justify-center text-gray-400 hover:text-gray-700 hover:bg-black/[0.06] transition-colors"
      title={isLeftCollapsed ? '展开文件树' : '收起文件树'}
      aria-label={isLeftCollapsed ? '展开文件树' : '收起文件树'}
    >
      <AppIcon name={isLeftCollapsed ? 'left_panel_open' : 'left_panel_close'} size={18} />
    </button>
  )
}

/**
 * 文件面板专用 header（用户裁决 2026-11-29：标签栏上移充分利用 header 空间）。
 * 布局契约——面板内容由「侧栏 + 编辑预览」两个容器构成，标签栏归属编辑预览列：
 * - 左列 = 类型图标 + 标题 + 侧栏开关，宽度严格等于侧栏列宽（对齐侧栏容器）；
 * - 剩余空间为标签栏插槽（data-file-tabstrip-slot），由 FreeFilePaneContent 经 portal
 *   注入 WorkbenchTabBar，正好落在编辑预览容器正上方；
 * - 侧栏开关与关闭按钮交互不参与拖拽（data-no-pane-drag 由外层操作区承担）；
 *   标签插槽整区 data-no-pane-drag——标签点击/拖拽重排与 pane 拖拽手势天然冲突。
 */
function FilePaneChromeHeader({
  paneId,
  canClose,
  onDragPointerDown
}: {
  paneId: string
  canClose: boolean
  onDragPointerDown: (event: React.PointerEvent) => void
}): JSX.Element {
  const meta = FREE_PANE_TYPE_META.file
  const toggleMaximize = useFreeWorkbenchStore((s) => s.toggleMaximize)
  const storeApi = useMemo(() => getOrCreateFilePaneStore(paneId), [paneId])
  const isLeftCollapsed = useStore(storeApi, (s) => s.isLeftCollapsed)
  const sidebarWidth = useStore(storeApi, (s) => s.leftPaneWidth)
  return (
    <div
      onPointerDown={onDragPointerDown}
      onDoubleClick={(e) => {
        const target = e.target as HTMLElement
        if (target.closest('button, input, textarea, [data-no-pane-drag]')) return
        toggleMaximize(paneId)
      }}
      className="h-10 border-b border-white/40 bg-white/55 flex items-stretch shrink-0 cursor-grab active:cursor-grabbing select-none"
    >
      {/* 左列：宽 = 侧栏列宽 + splitter 净占位，使标签插槽左缘与编辑器列 border-l 严格对齐 */}
      <div
        className="h-full flex items-center gap-2 pl-2.5 pr-1.5 min-w-0 shrink-0 overflow-hidden"
        style={
          isLeftCollapsed ? undefined : { width: `${sidebarWidth + FREE_FILE_SPLITTER_NET_WIDTH}px` }
        }
      >
        <span
          className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 pointer-events-none ${meta.iconClass}`}
        >
          <AppIcon name={meta.icon} size={14} />
        </span>
        <span className="text-body font-medium text-gray-700 truncate pointer-events-none">
          文件工作区
        </span>
        <div className="ml-auto flex items-center shrink-0" data-no-pane-drag>
          <FileSidebarToggle paneId={paneId} />
        </div>
      </div>
      {/* 标签栏插槽：portal 目标，落在编辑预览容器正上方 */}
      <div
        data-file-tabstrip-slot={paneId}
        data-no-pane-drag
        className="flex-1 min-w-0 h-full flex items-center border-l border-black/5 dark:border-white/5"
      />
      <div className="flex items-center gap-1 shrink-0 px-2.5" data-no-pane-drag>
        {canClose && <PaneCloseButton paneId={paneId} />}
      </div>
    </div>
  )
}

/** 文件面板主体：PaneChromeHeader 由宿主渲染（组件无 headerActions 契约），状态回写接 updateFilePane */
function FreeFilePane({ pane }: FreeFilePaneProps): JSX.Element {
  const updateFilePane = useFreeWorkbenchStore((s) => s.updateFilePane)
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <FreeFilePaneContent pane={pane} onPaneStatePatch={updateFilePane} />
    </div>
  )
}

function FreePaneHostInner({
  pane,
  rectStyle,
  canClose,
  zIndex,
  suppressTransition
}: FreePaneHostProps): JSX.Element {
  const startDrag = useFreePaneDrag('stage')
  const toggleMaximize = useFreeWorkbenchStore((s) => s.toggleMaximize)
  const hoveredPaneId = useFreeWorkbenchStore((s) => s.hoveredPaneId)
  const activeFocusedPaneId = useFreeWorkbenchStore((s) => s.activeFocusedPaneId)
  const setFocusedPane = useFreeWorkbenchStore((s) => s.setFocusedPane)
  const setHoveredPane = useFreeWorkbenchStore((s) => s.setHoveredPane)
  const dragHit = useFreeWorkbenchStore((s) =>
    s.dragState && s.dragState.hitPaneId === pane.id ? s.dragState.hitEdge : null
  )
  const dragSourceId = useFreeWorkbenchStore((s) => s.dragState?.paneId ?? null)

  const isHovered = hoveredPaneId === pane.id
  const isFocused = activeFocusedPaneId === pane.id
  const isDragTarget = dragHit !== null
  const isDragSource = dragSourceId === pane.id

  const ringClass = isDragTarget
    ? 'ring-2 ring-primary shadow-float'
    : isHovered
      ? 'ring-2 ring-primary/80 shadow-float'
      : isFocused
        ? 'ring-2 ring-primary/40 shadow-md'
        : 'ring-1 ring-black/5 shadow-md'

  const onDragPointerDown = useCallback(
    (event: React.PointerEvent): void => {
      startDrag(pane.id)(event)
    },
    [startDrag, pane.id]
  )

  return (
    <div
      data-free-pane={pane.id}
      className="absolute"
      style={{
        ...rectStyle,
        zIndex,
        transition: suppressTransition ? 'none' : 'left 160ms ease, top 160ms ease'
      }}
      onPointerDownCapture={() => setFocusedPane(pane.id)}
      onMouseEnter={() => setHoveredPane(pane.id)}
      onMouseLeave={() => setHoveredPane(null)}
    >
      <div
        className={`relative flex flex-col h-full w-full rounded-2xl glass-panel overflow-hidden transition-shadow duration-150 ${ringClass} ${
          isDragSource ? 'opacity-75' : ''
        }`}
        style={{ containerType: 'inline-size' } as CSSProperties}
      >
        {pane.type === 'empty' && (
          <>
            <PaneChromeHeader
              paneId={pane.id}
              type="empty"
              title="未选择面板"
              canClose={canClose}
              onDragPointerDown={onDragPointerDown}
            />
            <EmptyPaneBody paneId={pane.id} />
          </>
        )}
        {pane.type === 'ai' && (
          <FreeAiPane pane={pane} canClose={canClose} onDragPointerDown={onDragPointerDown} />
        )}
        {pane.type === 'agent' && (
          <FreeAgentPane pane={pane} canClose={canClose} onDragPointerDown={onDragPointerDown} />
        )}
        {pane.type === 'file' && (
          <>
            <FilePaneChromeHeader
              paneId={pane.id}
              canClose={canClose}
              onDragPointerDown={onDragPointerDown}
            />
            <FreeFilePane pane={pane} />
          </>
        )}
        {pane.type === 'web' && (
          <div className="flex-1 min-h-0 flex flex-col">
            <FreeWebPaneContent
              paneId={pane.id}
              pane={pane}
              onDragPointerDown={onDragPointerDown}
              onHeaderDoubleClick={() => toggleMaximize(pane.id)}
              headerActions={canClose ? <PaneCloseButton paneId={pane.id} /> : undefined}
            />
          </div>
        )}

        {/* 落点预览线/半区高亮（pointer-events 穿透，不影响交互） */}
        {dragHit && (
          <div className="absolute inset-0 z-30 pointer-events-none">
            <div
              className="absolute rounded-xl bg-blue-500/15 border-2 border-primary/75"
              style={dropOverlayStyle(dragHit)}
            />
          </div>
        )}
      </div>
    </div>
  )
}

const FreePaneHost = memo(FreePaneHostInner)
export default FreePaneHost
