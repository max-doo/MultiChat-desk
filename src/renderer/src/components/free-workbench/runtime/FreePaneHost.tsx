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
  FreeMindmapPaneState,
  FreePaneState,
  FreePaneType
} from '../../../../../shared/types/freeWorkbench'
import type { LayoutEdge } from '../../../../../shared/utils/freeLayout'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
import { useAppStore } from '../../../store/appStore'
import { AppIcon } from '../../icons/AppIcon'
import WebviewCard, { type WebviewCardRef } from '../../WebviewCard'
import type { WebviewHibernationStore } from '../../../hooks/useWebviewLifecycle'
import { admitAutoResume } from '../../../services/webviewResourceGovernor'
import { FREE_PANE_TYPE_META } from '../freePaneConstants'
import { useFreePaneDrag, type FreePaneDragPointerEvent } from './useFreePaneDrag'
import FreePaneContextMenu from './FreePaneContextMenu'
import FreeFilePaneContent from '../content/FreeFilePaneContent'
import FreeAgentPaneContent from '../content/FreeAgentPaneContent'
import FreeWebPaneContent from '../content/FreeWebPaneContent'
import FreeMindmapPaneContent from '../content/FreeMindmapPaneContent'
import TerminalPaneContent from '../../pane-surfaces/terminal/TerminalPaneContent'
import ConfirmModal from '../../ConfirmModal'
import { getOrCreateFilePaneStore } from '../../../store/workbenchStore'
import { modShortcutLabel } from '../../../utils/shortcutLabels'
import { WorkbenchFilePaneProvider } from '../../../store/workbenchPaneContext'
import { useStore } from 'zustand'
import { FREE_FILE_SPLITTER_NET_WIDTH } from '../freePaneConstants'
import WorkspaceDropdownMenu from '../../workbench/WorkspaceDropdownMenu'
import WorkspaceMenuContent from '../../workbench/WorkspaceMenuContent'
import { useMarkdownBlockDrag, peekMarkdownBlockDrag } from '../../workbench/markdown/blockDragState'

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
      className="w-7 h-7 rounded-md flex items-center justify-center text-gray-400 hover:text-rose-600 hover:bg-rose-50 dark:text-gray-500 dark:hover:text-rose-400 dark:hover:bg-rose-500/10 transition-colors shrink-0"
    >
      <AppIcon name="close" size={18} />
    </button>
  )
}

/**
 * 把 header 的 pointerdown/dblclick 手势挂成原生 DOM 监听（非 React 合成事件）。
 * 必要性：文件面板标签栏与导图标题输入组经 createPortal 注入 header 插槽，
 * React 合成事件按 fiber 树冒泡——portal 内容的事件沿内容侧的 fiber 链上溯，
 * 绕过 header 节点，header 的 React onPointerDown/onDoubleClick 收不到，
 * 插槽整区变成拖拽/双击死区。原生 DOM 事件严格按真实 DOM 树冒泡，
 * portal 内容（DOM 上是 slot 的子节点）的事件照常冒泡到 header。
 */
function useNativeHeaderGestures<T extends HTMLElement>(handlers: {
  onPointerDown: (event: PointerEvent) => void
  onDoubleClick: (event: MouseEvent) => void
}): React.RefObject<T> {
  const ref = useRef<T>(null)
  // 处理器经 ref 取最新版本：调用侧每次渲染都是内联闭包，
  // 直接作依赖会让 effect 每次渲染重挂监听，毫无意义。
  const handlersRef = useRef(handlers)
  useEffect(() => {
    handlersRef.current = handlers
  })
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const handlePointerDown = (event: PointerEvent): void => {
      handlersRef.current.onPointerDown(event)
    }
    const handleDoubleClick = (event: MouseEvent): void => {
      handlersRef.current.onDoubleClick(event)
    }
    element.addEventListener('pointerdown', handlePointerDown)
    element.addEventListener('dblclick', handleDoubleClick)
    return () => {
      element.removeEventListener('pointerdown', handlePointerDown)
      element.removeEventListener('dblclick', handleDoubleClick)
    }
  }, [])
  return ref
}

/**
 * 最大化/还原常驻切换按钮（用户裁决 2026-11-29）：
 * Zen 最大化此前只有双击 header / Ctrl+Shift+M / Esc 三条隐藏通道，
 * 纯鼠标用户最大化后没有任何可见的还原出口。常驻按钮补齐该出口：
 * 常态为最大化入口，本面板最大化时翻转成还原按钮；
 * 同一时刻至多一个面板处于最大化态，屏幕上不会出现多个"还原"图标噪声。
 */
function PaneMaximizeButton({ paneId }: { paneId: string }): JSX.Element {
  const isMaximized = useFreeWorkbenchStore((s) => s.maximizedPaneId === paneId)
  const toggleMaximize = useFreeWorkbenchStore((s) => s.toggleMaximize)
  return (
    <button
      type="button"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => toggleMaximize(paneId)}
      title={isMaximized ? '还原 Esc' : `最大化 ${modShortcutLabel('m', { shift: true })}`}
      aria-label={isMaximized ? '还原' : '最大化'}
      className="w-7 h-7 rounded-md flex items-center justify-center text-gray-400 hover:text-gray-700 hover:bg-black/[0.06] dark:text-gray-500 dark:hover:text-gray-200 dark:hover:bg-white/10 transition-colors shrink-0"
    >
      <AppIcon name={isMaximized ? 'compress' : 'center_focus_strong'} size={16} />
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
      data-pane-menu
      onPointerDown={onDragPointerDown}
      onDoubleClick={(e) => {
        const target = e.target as HTMLElement
        if (target.closest('button, input, textarea, [data-no-pane-drag]')) return
        toggleMaximize(paneId)
      }}
      className="h-10 px-2.5 border-b border-white/40 bg-white/55 dark:border-white/10 dark:bg-gray-900/70 flex items-center justify-between gap-2 shrink-0 cursor-grab active:cursor-grabbing select-none"
    >
      <div className="flex items-center gap-2 min-w-0 pointer-events-none">
        <AppIcon name={meta.icon} size={18} className={`shrink-0 ${meta.iconColorClass}`} />
        <span className="text-body font-medium text-gray-700 dark:text-gray-200 truncate">{title}</span>
      </div>
      <div className="flex items-center gap-1 shrink-0" data-no-pane-drag>
        {children}
        <PaneMaximizeButton paneId={paneId} />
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
    title: '网页 AI',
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
    title: '浏览器面板',
    subtitle: '内置浏览与选中伴读',
    hoverBorder: 'hover:border-violet-300'
  },
  {
    type: 'mindmap',
    title: '思维导图',
    subtitle: '导图库 · 画布与 AI 生成调整',
    hoverBorder: 'hover:border-teal-300'
  },
  {
    type: 'terminal',
    title: '终端',
    subtitle: '命令行 · 可启动 Codex/Claude TUI',
    hoverBorder: 'hover:border-zinc-400'
  }
]

function EmptyPaneBody({ paneId }: { paneId: string }): JSX.Element {
  const initPaneType = useFreeWorkbenchStore((s) => s.initPaneType)
  return (
    <div className="flex-1 min-h-0 bg-white/40 dark:bg-transparent flex flex-col items-center justify-center p-6 overflow-y-auto">
      <div className="w-full max-w-[230px] space-y-2">
        {EMPTY_TYPE_OPTIONS.map((option) => {
          const meta = FREE_PANE_TYPE_META[option.type]
          return (
            <button
              key={option.type}
              type="button"
              onClick={() => initPaneType(paneId, option.type)}
              className={`w-full px-3.5 py-2.5 rounded-xl bg-white/85 hover:bg-white border border-black/[0.06] dark:border-white/10 dark:bg-white/[0.06] dark:hover:bg-white/10 ${option.hoverBorder} shadow-xs flex items-center gap-3 text-left transition-all`}
            >
              <AppIcon name={meta.icon} size={19} className={`shrink-0 ${meta.iconColorClass}`} />
              <span className="min-w-0">
                <span className="block text-label font-medium text-gray-800 dark:text-gray-100">{option.title}</span>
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
  const isLivePane = useFreeWorkbenchStore((s) => Boolean(s.panes[pane.id]))
  const markdownBlockDrag = useMarkdownBlockDrag()
  const [dropError, setDropError] = useState<string | null>(null)
  const dropErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showDropError = useCallback((message: string): void => {
    if (dropErrorTimerRef.current) clearTimeout(dropErrorTimerRef.current)
    setDropError(message)
    dropErrorTimerRef.current = setTimeout(() => {
      setDropError(null)
      dropErrorTimerRef.current = null
    }, 4000)
  }, [])

  // markdown 块拖拽（编辑器侧菜单 chip）：覆盖层拦截 drop，
  // caret 感知注入该面板 AI 输入框（不覆盖既有草稿，绝不自动发送）。
  const handleMarkdownDrop = useCallback(
    async (event: React.DragEvent): Promise<void> => {
      event.preventDefault()
      event.stopPropagation()
      const drag = peekMarkdownBlockDrag()
      if (!drag?.text) return
      const ref = useAppStore.getState().webviewRefs.get(pane.id)
      if (!ref) {
        showDropError('该面板尚未加载完成')
        return
      }
      const webview = ref.getWebview()
      let point: { x: number; y: number } | undefined
      if (webview) {
        const rect = webview.getBoundingClientRect()
        let zoom = 1
        try { zoom = webview.getZoomFactor() || 1 } catch { zoom = 1 }
        point = {
          x: (event.clientX - rect.left) / zoom,
          y: (event.clientY - rect.top) / zoom
        }
      }
      try {
        const result = await ref.insertTextAtPoint(drag.text, point)
        if (!result.success) {
          showDropError(result.error ? `注入失败：${result.error}` : '注入输入框失败，请确认已登录且页面已加载完成')
        }
      } catch (error) {
        showDropError('注入输入框失败，请稍后重试')
        console.warn('[markdown-block-drop] 注入异常:', error)
      }
    },
    [pane.id, showDropError]
  )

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
  // 回调 ref 负责全量注册/注销（detach 回调拿到旧对象引用，无读取顺序问题）；
  // 本 effect 只补首挂载竞态：effect 运行在回调 ref 之后时 ref 已就绪，重复注册幂等。
  useEffect(() => {
    const store = useAppStore.getState()
    const ref = cardRef.current
    if (ref) store.registerWebviewRef(pane.id, ref)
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

  const handleModelChange = useCallback(
    (modelId: string): void => {
      guardMutation('切换模型', () => setAiModel(pane.id, modelId))
    },
    [guardMutation, setAiModel, pane.id]
  )

  if (!model) {
    return (
      <div className="flex-1 flex items-center justify-center text-caption text-gray-400 bg-white/50 dark:bg-transparent">
        无可用模型，请先在设置中启用
      </div>
    )
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* markdown 块拖拽接滴层：拖拽激活时覆盖整块面板（webview 收不到宿主
          HTML5 拖拽事件，必须由宿主捕获后脚本注入——CDP 实证）。全透明保持无感。 */}
      {markdownBlockDrag && (
        <div
          onDragEnter={(e) => {
            e.preventDefault()
            e.stopPropagation()
          }}
          onDragOver={(e) => {
            e.preventDefault()
            e.stopPropagation()
            if (e.dataTransfer) {
              try {
                e.dataTransfer.dropEffect = 'copy'
              } catch {
                // ignore
              }
            }
          }}
          onDrop={handleMarkdownDrop}
          className="absolute inset-0 z-30 cursor-copy"
        />
      )}
      {dropError && (
        <div className="absolute left-1/2 top-12 -translate-x-1/2 z-40 max-w-[calc(100%-2rem)] px-3 py-2 rounded-xl bg-white/95 border border-red-200 text-red-600 text-caption shadow-float dark:bg-gray-800/95 dark:border-rose-500/30 dark:text-rose-300">
          {dropError}
        </div>
      )}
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
        browserUse={{
          paneId: pane.id,
          surface: 'free',
          visible: isLivePane,
          label: model.name,
          platformId: model.id
        }}
        onModelChange={handleModelChange}
        ref={(ref) => {
          // detach 回调（null）在卸载链上先于 effect cleanup 执行且携带旧对象引用：
          // 注销必须在这里做。若依赖 effect cleanup 读 cardRef.current，
          // 此时 ref 已被本回调清空，陈旧 ref 永久泄漏在 webviewRefs（实测可复现）。
          const previous = cardRef.current
          if (ref === null && previous) {
            cardRef.current = null
            useAppStore.getState().unregisterWebviewRef(pane.id, previous)
            return
          }
          cardRef.current = ref
          // ref 对象在回调到达时已就绪：立即登记，覆盖卸载前的最后窗口期
          if (ref) useAppStore.getState().registerWebviewRef(pane.id, ref)
        }}
        onHeaderPointerDown={onDragPointerDown}
        onHeaderDoubleClick={() => toggleMaximize(pane.id)}
        headerActions={
          <>
            <PaneMaximizeButton paneId={pane.id} />
            {canClose && <PaneCloseButton paneId={pane.id} />}
          </>
        }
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
        headerActions={
          <>
            <PaneMaximizeButton paneId={pane.id} />
            {canClose && <PaneCloseButton paneId={pane.id} />}
          </>
        }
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
      className="w-8 h-8 shrink-0 rounded-md flex items-center justify-center text-gray-400 hover:text-gray-700 hover:bg-black/[0.06] dark:text-gray-500 dark:hover:text-gray-200 dark:hover:bg-white/10 transition-colors"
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
  onDragPointerDown: (event: FreePaneDragPointerEvent) => void
}): JSX.Element {
  const meta = FREE_PANE_TYPE_META.file
  const toggleMaximize = useFreeWorkbenchStore((s) => s.toggleMaximize)
  const storeApi = useMemo(() => getOrCreateFilePaneStore(paneId), [paneId])
  const isLeftCollapsed = useStore(storeApi, (s) => s.isLeftCollapsed)
  const sidebarWidth = useStore(storeApi, (s) => s.leftPaneWidth)
  const workspacePath = useStore(storeApi, (s) => s.workspacePath)
  const workspaceName = useStore(storeApi, (s) => s.workspaceName)
  const hasVault = Boolean(workspacePath)
  const vaultButtonRef = useRef<HTMLButtonElement | null>(null)
  const [vaultMenuOpen, setVaultMenuOpen] = useState(false)
  const closeVaultMenu = useCallback(() => setVaultMenuOpen(false), [])
  useEffect(() => {
    if (!workspacePath) setVaultMenuOpen(false)
  }, [workspacePath])
  const switchWorkspace = useCallback((path: string, name: string) => {
    void storeApi.getState().setWorkspaceFolder(path, name)
  }, [storeApi])
  // 原生手势监听（见 useNativeHeaderGestures）：portal 注入的 WorkbenchTabBar
  // 事件按 fiber 树冒泡、绕过 header 的 React 监听——标签栏整区（含空白拖拽区）
  // 曾因此成为面板拖拽/双击最大化死区。
  const headerRef = useNativeHeaderGestures<HTMLDivElement>({
    onPointerDown: (event) => {
      // 标签 pill 区域不作为 pane 拖拽起点：其原生 HTML5 拖拽重排与 pane 拖拽手势冲突
      // （pointerdown 被 preventDefault 后 dragstart 永不触发）；空白区放行拖拽。
      const target = event.target as HTMLElement
      if (target.closest('[data-workbench-tab-path], [data-workspace-dropdown]')) return
      onDragPointerDown(event)
    },
    onDoubleClick: (event) => {
      const target = event.target as HTMLElement
      if (target.closest('button, input, textarea, [data-no-pane-drag], [data-workbench-tab-path], [data-workspace-dropdown]')) return
      toggleMaximize(paneId)
    }
  })
  return (
    <div
      data-pane-menu
      ref={headerRef}
      className="h-10 border-b border-white/40 bg-white/55 dark:border-white/10 dark:bg-gray-900/70 flex items-stretch shrink-0 cursor-grab active:cursor-grabbing select-none"
    >
      {/* 左列：宽 = 侧栏列宽 + splitter 净占位，使标签插槽左缘与编辑器列 border-l 严格对齐 */}
      <div
        className="h-full flex items-center gap-2 pl-2.5 pr-1.5 min-w-0 shrink-0 overflow-hidden"
        style={
          isLeftCollapsed ? undefined : { width: `${sidebarWidth + FREE_FILE_SPLITTER_NET_WIDTH}px` }
        }
      >
        <AppIcon name={meta.icon} size={18} className={`shrink-0 pointer-events-none ${meta.iconColorClass}`} />
        <button
          ref={vaultButtonRef}
          type="button"
          data-workspace-dropdown="true"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => setVaultMenuOpen((value) => !value)}
          className={`min-w-0 truncate rounded px-1 text-body font-medium text-gray-700 transition-colors dark:text-gray-200 ${
            vaultMenuOpen
              ? 'bg-black/5 dark:bg-white/10'
              : 'hover:bg-black/5 dark:hover:bg-white/10'
          }`}
          title={workspacePath || '选择工作区'}
          aria-label="切换工作区"
        >
          <span className="flex min-w-0 items-center gap-1">
            <span className="truncate">{hasVault ? workspaceName || '文件工作区' : '文件工作区'}</span>
            <AppIcon name="unfold_more" size={13} className="shrink-0 text-text-secondary/70" />
          </span>
        </button>
        {hasVault && (
          <div className="ml-auto flex items-center shrink-0" data-no-pane-drag>
            <FileSidebarToggle paneId={paneId} />
          </div>
        )}
      </div>
      {/* 标签栏插槽：portal 目标，落在编辑预览容器正上方。
          空白区域参与 pane 拖拽（不再整区豁免）；分隔线仅在打开工作区后出现，
          未打开工作区时插槽为空、分隔线无内容可分隔。 */}
      <div
        data-file-tabstrip-slot={paneId}
        className={`flex-1 min-w-0 h-full flex items-center ${
          hasVault ? 'border-l border-black/5 dark:border-white/5' : ''
        }`}
      />
      <div className="flex items-center gap-1 shrink-0 px-2.5" data-no-pane-drag>
        <PaneMaximizeButton paneId={paneId} />
        {canClose && <PaneCloseButton paneId={paneId} />}
      </div>
      {vaultMenuOpen && (
        <WorkspaceDropdownMenu anchorRef={vaultButtonRef} onClose={closeVaultMenu} menuWidth={280}>
          <div className="flex shrink-0 items-center border-b border-black/5 px-2.5 py-1.5 text-label font-semibold text-text-primary dark:border-white/5">
            切换工作区
          </div>
          <div className="min-h-0" data-workspace-dropdown="true">
            <WorkbenchFilePaneProvider storeApi={storeApi} paneId={paneId}>
              <WorkspaceMenuContent compact onClose={closeVaultMenu} onSwitch={switchWorkspace} />
            </WorkbenchFilePaneProvider>
          </div>
        </WorkspaceDropdownMenu>
      )}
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

interface FreeMindmapPaneProps {
  pane: FreeMindmapPaneState
  onDragPointerDown: (event: React.PointerEvent) => void
}

/**
 * 导图面板头部：类型图标 + vault 切换器（布局内 file 面板工作区 + 选文件夹）+ 库列表开关 + 关闭。
 * vault 归属回写 updateMindmapPane；持久化的选择不依赖其他面板（切换后即使 file 面板销毁也保留）。
 * 物理合并后「全局库」即默认知识库：菜单不再有独立全局行，默认知识库作为第一行；
 * null 绑定即默认知识库语义（内容相同），仅保留「懒自动跟随」行为差异。
 */
function MindmapPaneChromeHeader({
  pane,
  canClose,
  onDragPointerDown
}: {
  pane: FreeMindmapPaneState
  canClose: boolean
  onDragPointerDown: (event: FreePaneDragPointerEvent) => void
}): JSX.Element {
  const meta = FREE_PANE_TYPE_META.mindmap
  const toggleMaximize = useFreeWorkbenchStore((s) => s.toggleMaximize)
  const updateMindmapPane = useFreeWorkbenchStore((s) => s.updateMindmapPane)
  const panes = useFreeWorkbenchStore((s) => s.panes)
  // 默认知识库路径：物理合并后它就是原「全局库」宿主，菜单第一行用它展示。
  const [defaultVaultPath, setDefaultVaultPath] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void window.api.workbench.getDefaultWorkspace().then((result) => {
      if (alive && result.success && result.data?.path) setDefaultVaultPath(result.data.path)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [])
  const normalizeRootKey = (value: string | null | undefined): string =>
    (value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  // 存量布局可能把默认知识库作为普通 vaultPath 持久化，归一为 null 绑定（两者物理同源）
  const vaultIsDefault = Boolean(defaultVaultPath) && normalizeRootKey(pane.vaultPath) === normalizeRootKey(defaultVaultPath)
  const effectiveVaultPath = vaultIsDefault ? null : pane.vaultPath
  // 布局内已绑定的工作区（file/agent/mindmap 面板都可能带来 vaultPath）
  const layoutVaults = useMemo(() => {
    const list: string[] = []
    for (const item of Object.values(panes)) {
      const path = 'vaultPath' in item ? item.vaultPath : null
      // 默认知识库（含归一后的 null 绑定）已由第一行表达，布局行里去掉重复项
      if (path && normalizeRootKey(path) !== normalizeRootKey(defaultVaultPath) && !list.includes(path)) list.push(path)
    }
    return list
  }, [panes, defaultVaultPath])
  const vaultValue = effectiveVaultPath || ''
  const vaultName = (path: string): string => path.split(/[/\\]/).filter(Boolean).pop() || path
  const defaultVaultName = defaultVaultPath ? vaultName(defaultVaultPath) : 'MultiDeck Vault'
  // 与文件面板头部同构：左区宽度 = 库列表宽度（+ splitter 净宽），
  // 库开关顶到左区右端，与下方库工具行右缘对齐；中段是导图标题 portal 槽位。
  const libraryWidth = pane.libraryWidth ?? 260
  // vault 切换器：视觉与交互对齐文件面板（按钮 + unfold_more + 玻璃菜单），
  // 菜单内容：默认知识库 / 布局内工作区 / 选择文件夹（默认知识库内部仍以 null 绑定表达）。
  const vaultButtonRef = useRef<HTMLButtonElement | null>(null)
  const [vaultMenuOpen, setVaultMenuOpen] = useState(false)
  const closeVaultMenu = useCallback(() => setVaultMenuOpen(false), [])
  const normalizeVaultBinding = useCallback((path: string | null): string | null =>
    path && normalizeRootKey(path) === normalizeRootKey(defaultVaultPath) ? null : path,
    [defaultVaultPath])
  const bindVault = useCallback((path: string | null) => {
    closeVaultMenu()
    // 手动切换（包括显式选默认知识库）都置覆盖位，阻止懒自动跟随布局工作区；
    // 默认知识库归一为 null 绑定，避免与同路径普通绑定产生两份持久化表达
    updateMindmapPane(pane.id, { vaultPath: normalizeVaultBinding(path), vaultManualOverride: true })
  }, [closeVaultMenu, updateMindmapPane, pane.id, normalizeVaultBinding])
  const pickVaultFolder = useCallback(() => {
    closeVaultMenu()
    void window.api.workbench.selectFolder().then((result) => {
      if (result.success && result.data) updateMindmapPane(pane.id, { vaultPath: normalizeVaultBinding(result.data.path), vaultManualOverride: true })
    })
  }, [closeVaultMenu, updateMindmapPane, pane.id, normalizeVaultBinding])
  const vaultRow = (path: string | null, label: string, icon: string): JSX.Element => {
    const isCurrent = (path || '') === vaultValue
    return (
      <button
        key={path || '__default__'}
        type="button"
        onClick={() => bindVault(path)}
        className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg transition-colors text-left ${
          isCurrent ? 'bg-primary-fill/10' : 'hover:bg-black/5 dark:hover:bg-white/5'
        }`}
        title={path || (defaultVaultPath ?? undefined)}
      >
        <AppIcon name={icon} size={16} className={`shrink-0 ${isCurrent ? 'text-primary' : 'text-amber-500'}`} />
        <span className={`min-w-0 flex-1 truncate text-body ${isCurrent ? 'font-semibold' : 'font-medium'} text-text-primary`}>{label}</span>
        {isCurrent && <AppIcon name="check" size={16} className="shrink-0 text-primary" />}
      </button>
    )
  }
  // 原生手势监听（见 useNativeHeaderGestures）：portal 注入的导图标题输入组
  // 事件按 fiber 树冒泡、绕过 header 的 React 监听——标题槽位整区曾因此
  // 成为面板拖拽/双击最大化死区。
  const headerRef = useNativeHeaderGestures<HTMLDivElement>({
    onPointerDown: (event) => {
      const target = event.target as HTMLElement
      // 标题输入组内允许文本编辑（不启动 pane 拖拽）；槽位空白区仍是拖拽把手
      if (target.closest('[data-mindmap-title-slot]') && target.closest('input, button')) return
      onDragPointerDown(event)
    },
    onDoubleClick: (event) => {
      const target = event.target as HTMLElement
      if (target.closest('button, input, textarea, select, [data-no-pane-drag]')) return
      toggleMaximize(pane.id)
    }
  })
  return (
    <div
      data-pane-menu
      ref={headerRef}
      className="h-10 border-b border-white/40 bg-white/55 dark:border-white/10 dark:bg-gray-900/70 flex items-stretch shrink-0 cursor-grab active:cursor-grabbing select-none"
    >
      {/* 左区：图标 + vault 下拉 + 库开关；宽度与库列表一致，开关右端对齐库工具行右缘 */}
      <div
        className="h-full flex items-center gap-1.5 pl-2.5 pr-1 min-w-0 shrink-0 overflow-hidden"
        style={pane.libraryOpen ? { width: `${libraryWidth + FREE_FILE_SPLITTER_NET_WIDTH}px` } : undefined}
      >
        <AppIcon name={meta.icon} size={18} className={`shrink-0 pointer-events-none ${meta.iconColorClass}`} />
        {/* vault 下拉按钮自身是 button（拖拽判定的交互豁免集已覆盖），
            不再在外层套 data-no-pane-drag——否则 flex-1 占位空白也变成拖拽死区 */}
        <div className="min-w-0 flex-1">
          <button
            ref={vaultButtonRef}
            type="button"
            data-workspace-dropdown="true"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => setVaultMenuOpen((value) => !value)}
            className={`min-w-0 truncate rounded px-1 text-body font-medium text-gray-700 transition-colors dark:text-gray-200 ${
              vaultMenuOpen
                ? 'bg-black/5 dark:bg-white/10'
                : 'hover:bg-black/5 dark:hover:bg-white/10'
            }`}
            title={effectiveVaultPath || (defaultVaultPath ?? undefined)}
            aria-label="切换工作区"
          >
            <span className="flex min-w-0 items-center gap-1">
              <span className="truncate">{effectiveVaultPath ? vaultName(effectiveVaultPath) : defaultVaultName}</span>
              <AppIcon name="unfold_more" size={13} className="shrink-0 text-text-secondary/70" />
            </span>
          </button>
        </div>
        <div className="ml-auto flex items-center shrink-0" data-no-pane-drag>
          <button
            type="button"
            onClick={() => updateMindmapPane(pane.id, { libraryOpen: !pane.libraryOpen })}
            className="w-8 h-8 shrink-0 rounded-md flex items-center justify-center text-gray-400 hover:text-gray-700 hover:bg-black/[0.06] dark:text-gray-500 dark:hover:text-gray-200 dark:hover:bg-white/10 transition-colors"
            title={pane.libraryOpen ? '收起库列表' : '展开库列表'}
            aria-label={pane.libraryOpen ? '收起库列表' : '展开库列表'}
          >
            <AppIcon name={pane.libraryOpen ? 'left_panel_close' : 'left_panel_open'} size={18} />
          </button>
        </div>
      </div>
      {/* 中段：导图标题 portal 槽位（MindmapWorkspace 经 titleSlot 注入编辑器标题输入组）；
          未打开导图时为空白拖拽区。与文件面板头部 border-l 分隔线同款。 */}
      <div
        data-mindmap-title-slot={pane.id}
        className={`flex-1 min-w-0 h-full flex items-center ${
          pane.libraryOpen ? 'border-l border-black/5 dark:border-white/5' : ''
        }`}
      />
      <div className="flex items-center gap-1 shrink-0 px-2.5" data-no-pane-drag>
        <PaneMaximizeButton paneId={pane.id} />
        {canClose && <PaneCloseButton paneId={pane.id} />}
      </div>
      {vaultMenuOpen && (
        <WorkspaceDropdownMenu anchorRef={vaultButtonRef} onClose={closeVaultMenu} menuWidth={280}>
          <div className="flex shrink-0 items-center border-b border-black/5 px-2.5 py-1.5 text-label font-semibold text-text-primary dark:border-white/5">
            绑定工作区
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5" data-workspace-dropdown="true">
            {vaultRow(null, defaultVaultName, 'home')}
            {layoutVaults.map((path) => vaultRow(path, vaultName(path), 'folder'))}
            {effectiveVaultPath && !layoutVaults.includes(effectiveVaultPath) && vaultRow(effectiveVaultPath, vaultName(effectiveVaultPath), 'folder')}
          </div>
          <div className="border-t border-black/5 p-1.5 dark:border-white/5">
            <button
              type="button"
              onClick={pickVaultFolder}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary-fill px-3 h-7 text-caption font-medium text-white shadow-sm transition-colors hover:bg-primary-fill/90"
            >
              <AppIcon name="folder_open" size={14} />
              <span>打开本地文件夹…</span>
            </button>
          </div>
        </WorkspaceDropdownMenu>
      )}
    </div>
  )
}

/** 导图面板主体：状态回写接 updateMindmapPane */
function FreeMindmapPane({ pane, onDragPointerDown }: FreeMindmapPaneProps): JSX.Element {
  const updateMindmapPane = useFreeWorkbenchStore((s) => s.updateMindmapPane)
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <FreeMindmapPaneContent pane={pane} onPaneStatePatch={updateMindmapPane} onDragPointerDown={onDragPointerDown} />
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
  // 布尔派生选择器：订阅原始 hoveredPaneId/activeFocusedPaneId/dragState.paneId
  // 会让任一面板的 hover/焦点变化重渲染全部宿主（且击穿 memo——rectStyle/headerActions
  // 均非稳定引用）。派生布尔后，只有状态真正翻转的至多两个宿主会重渲染。
  const isHovered = useFreeWorkbenchStore((s) => s.hoveredPaneId === pane.id)
  const isFocused = useFreeWorkbenchStore((s) => s.activeFocusedPaneId === pane.id)
  const setFocusedPane = useFreeWorkbenchStore((s) => s.setFocusedPane)
  const setHoveredPane = useFreeWorkbenchStore((s) => s.setHoveredPane)
  const dragHit = useFreeWorkbenchStore((s) =>
    s.dragState && s.dragState.hitPaneId === pane.id ? s.dragState.hitEdge : null
  )
  const isDragSource = useFreeWorkbenchStore((s) => s.dragState?.paneId === pane.id)

  const isDragTarget = dragHit !== null

  const ringClass = isDragTarget
    ? 'ring-2 ring-primary shadow-float'
    : isHovered
      ? 'ring-2 ring-primary/80 shadow-float'
      : isFocused
        ? 'ring-2 ring-primary/40 shadow-md'
        : 'ring-1 ring-black/5 shadow-md dark:ring-white/10'

  const onDragPointerDown = useCallback(
    (event: FreePaneDragPointerEvent): void => {
      startDrag(pane.id)(event)
    },
    [startDrag, pane.id]
  )

  // ── 面板右键菜单（用户裁决 2026-11-30）：拖拽把手热区右键弹出 ──
  // 热区由 header 元素的 data-pane-menu 标记声明（各 header 自带拖拽把手语义，
  // 与拖拽把手区域天然重合）；交互控件（按钮/输入/下拉/data-no-pane-drag）豁免，
  // 与双击最大化的豁免集合对齐。stopPropagation 阻止 CustomContextMenu 文档级
  // 监听重复弹菜单；preventDefault 抑制浏览器默认行为。
  const [menuState, setMenuState] = useState<{ x: number; y: number } | null>(null)
  const onPaneContextMenu = useCallback(
    (event: React.MouseEvent): void => {
      const target = event.target as HTMLElement
      if (!target.closest('[data-pane-menu]')) return
      if (
        target.closest(
          'button, input, select, textarea, a, [contenteditable="true"], [data-no-pane-drag], [data-workspace-dropdown], [data-workbench-tab-path]'
        )
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      setMenuState({ x: event.clientX, y: event.clientY })
    },
    []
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
      onContextMenu={onPaneContextMenu}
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
        {pane.type === 'mindmap' && (
          <>
            <MindmapPaneChromeHeader
              pane={pane}
              canClose={canClose}
              onDragPointerDown={onDragPointerDown}
            />
            <FreeMindmapPane pane={pane} onDragPointerDown={onDragPointerDown} />
          </>
        )}
        {pane.type === 'web' && (
          <div className="flex-1 min-h-0 flex flex-col">
            <FreeWebPaneContent
              paneId={pane.id}
              pane={pane}
              onDragPointerDown={onDragPointerDown}
              onHeaderDoubleClick={() => toggleMaximize(pane.id)}
              headerActions={
                <>
                  <PaneMaximizeButton paneId={pane.id} />
                  {canClose && <PaneCloseButton paneId={pane.id} />}
                </>
              }
            />
          </div>
        )}
        {pane.type === 'terminal' && (
          <TerminalPaneContent
            pane={pane}
            canClose={canClose}
            onDragPointerDown={onDragPointerDown}
            onHeaderDoubleClick={() => toggleMaximize(pane.id)}
          />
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
      {menuState && (
        <FreePaneContextMenu
          pane={pane}
          x={menuState.x}
          y={menuState.y}
          canClose={canClose}
          onClose={() => setMenuState(null)}
        />
      )}
    </div>
  )
}

const FreePaneHost = memo(FreePaneHostInner)
export default FreePaneHost
