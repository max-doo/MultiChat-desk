// 知识库侧边栏「单容器 CSS 排序」宿主（主/副双栏 redesign 的保活核心）
//
// 架构契约（dev-plan + spike 实证 GUEST_REBORN）：
// - 全部面板实例的 React 树永久挂载在这同一个稳定容器内，创建后永不移动、
//   永不卸载（销毁除外）——webview reparent 必重建 guest，任何 DOM 迁移都不可接受；
// - 「换位/收编/激活切换」纯靠每个实例包装层的绝对定位类与显隐（display）实现，
//   不涉及任何 DOM 或 React 结构变更；
// - 位置派生态：primary（主栏当前，内容顶格）/ cache（隐藏保活）/
//   secondary-active（展开时可见）/ secondary-inactive（隐藏保活）；
// - 副栏折叠（dock-only）时内容区宽度归零但节点保留（display 切换而非 unmount）；
// - 整体收起（标题栏按钮）时宿主 display:none，实例全部保活，一键恢复。
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useWorkbenchStore, type KbPanelInstance, type KbPanelKind } from '../../store/workbenchStore'
import { AppIcon } from '../icons/AppIcon'
import WorkbenchAiSidebar from './WorkbenchAiSidebar'
import KbAgentPanelContent from './KbAgentPanelContent'
import KbBrowserPanelContent from './panels/browser/KbBrowserPanelContent'
import KbTerminalPanelContent from './panels/terminal/KbTerminalPanelContent'
import WorkbenchMindmapPanel from './panels/mindmap/WorkbenchMindmapPanel'
import { KbPanelBadge, KbPrimaryPanelActions, KbSecondaryPanelActions, KbBadgeMenu } from './KbPanelChrome'
import CustomDropdown from '../CustomDropdown'
import KbSecondaryDock from './KbSecondaryDock'
import { KbTerminalConfirmHost } from './kbTerminalCloseConfirm'
import { KbAgentActivityProbe, KbTerminalActivityProbe, usePruneKbPanelActivity } from './kbPanelActivity'
import {
  KB_DOCK_WIDTH,
  KB_PRIMARY_WIDTH_MAX,
  KB_PRIMARY_WIDTH_MIN,
  KB_SECONDARY_BODY_MIN,
  KB_DUAL_PANE_MIN
} from '../../utils/workbenchLayoutWidth'
// governor 可见性/热区输入桥注册（模块加载副作用）：早于任何 kb webview 挂载，
// 浏览器面板即使从未开过 AI 实例也在配额治理面内。
import './kbGovernorBridge'

export { KB_DOCK_WIDTH, KB_SECONDARY_BODY_MIN }

type PositionState = 'primary' | 'cache' | 'secondary-active' | 'secondary-inactive' | 'secondary-collapsed'

function positionOf(
  panelId: string,
  primary: { current: string | null; cache: Partial<Record<KbPanelKind, string>> },
  secondary: { order: string[]; activeId: string | null; open: boolean }
): PositionState | null {
  if (primary.current === panelId) return 'primary'
  if (Object.values(primary.cache).includes(panelId)) return 'cache'
  if (secondary.order.includes(panelId)) {
    if (!secondary.open) return 'secondary-collapsed'
    return secondary.activeId === panelId ? 'secondary-active' : 'secondary-inactive'
  }
  return null
}

function styleFor(pos: PositionState, primaryWidth: number): CSSProperties {
  switch (pos) {
    case 'primary':
      // 类型徽章/动作组注入面板自身头部，不再有独立 chrome 行——主栏内容顶格
      return { position: 'absolute', left: 0, top: 0, width: primaryWidth, bottom: 0, display: 'flex' }
    case 'secondary-active':
      return { position: 'absolute', left: primaryWidth, top: 0, right: KB_DOCK_WIDTH, bottom: 0, display: 'flex' }
    default:
      // cache / secondary-inactive / secondary-collapsed：display 切换保活，
      // 节点永不卸载；尺寸归零避免隐藏的 webview 占合成层。
      return { position: 'absolute', left: 0, top: 0, width: 0, height: 0, display: 'none' }
  }
}

/** 面板实例包装：定位类 + focusFlash 聚焦反馈 + 内容类型分发。
 *  key 稳定（panel.id）、在容器内位置不变——React 永不重挂载子树。 */
function KbPanelShell({
  panel,
  pos,
  visibleOnScreen,
  primaryWidth
}: {
  panel: KbPanelInstance
  pos: PositionState
  visibleOnScreen: boolean
  primaryWidth: number
}): JSX.Element {
  const focusFlash = useWorkbenchStore((s) => s.focusFlash)
  const [flashOn, setFlashOn] = useState(false)
  useEffect(() => {
    if (!focusFlash || focusFlash.panelId !== panel.id) return
    setFlashOn(true)
    const timer = window.setTimeout(() => setFlashOn(false), 900)
    return () => window.clearTimeout(timer)
  }, [focusFlash, panel.id])

  // chrome 注入位（还原槽位时代设计，无独立 chrome 行）：
  // 主栏 = [类型徽章]…[分栏切换][折叠侧边栏 ×]；副栏 = …[关闭面板 ×]。
  // 位置态变化只换 props 引用，不触碰 React key——实例节点保持原位。
  const isPrimaryPos = pos === 'primary'
  const isSecondaryPos = pos === 'secondary-active' || pos === 'secondary-inactive' || pos === 'secondary-collapsed'
  const darkChrome = panel.kind === 'terminal'
  const headerLeading = useMemo(
    () => (isPrimaryPos ? <KbPanelBadge panel={panel} darkChrome={darkChrome} /> : undefined),
    [isPrimaryPos, panel, darkChrome]
  )
  const headerActions = useMemo(() => {
    if (isPrimaryPos) return <KbPrimaryPanelActions darkChrome={darkChrome} />
    if (isSecondaryPos) return <KbSecondaryPanelActions panelId={panel.id} darkChrome={darkChrome} />
    return undefined
  }, [isPrimaryPos, isSecondaryPos, panel.id, darkChrome])

  const content = useMemo(() => {
    switch (panel.kind) {
      case 'ai':
        return <WorkbenchAiSidebar panel={panel} visible={visibleOnScreen} headerLeading={headerLeading} headerActions={headerActions} />
      case 'agent':
        return (
          <>
            <KbAgentActivityProbe panelId={panel.id} agentSessionKey={panel.agentSessionKey} />
            <KbAgentPanelContent panel={panel} visible={visibleOnScreen} headerLeading={headerLeading} headerActions={headerActions} />
          </>
        )
      case 'browser':
        return <KbBrowserPanelContent panelId={panel.id} visible={visibleOnScreen} headerLeading={headerLeading} headerActions={headerActions} />
      case 'mindmap':
        return <WorkbenchMindmapPanel isVisible={visibleOnScreen} headerLeading={headerLeading} headerActions={headerActions} />
      case 'terminal':
        return <KbTerminalPanelContent panelId={panel.id} headerLeading={headerLeading} headerActions={headerActions} />
    }
  }, [panel, visibleOnScreen, headerLeading, headerActions])

  return (
    <div
      className={`flex-col overflow-hidden transition-shadow duration-500 ${
        flashOn ? 'ring-2 ring-primary/70 ring-inset' : 'ring-0 ring-transparent'
      }`}
      style={styleFor(pos, primaryWidth)}
      data-kb-panel={panel.id}
      data-kb-panel-kind={panel.kind}
    >
      {content}
    </div>
  )
}

function KbSidebarPanelsHostInner({
  isActive,
  effectivePrimaryWidth,
  effectiveRightWidth
}: {
  isActive: boolean
  effectivePrimaryWidth: number
  effectiveRightWidth: number
}): JSX.Element {
  const panels = useWorkbenchStore((s) => s.kbPanels)
  const kbPrimary = useWorkbenchStore((s) => s.kbPrimary)
  const kbSecondary = useWorkbenchStore((s) => s.kbSecondary)
  const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen)
  const setKbPrimaryWidth = useWorkbenchStore((s) => s.setKbPrimaryWidth)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [isDraggingInner, setIsDraggingInner] = useState(false)
  usePruneKbPanelActivity()

  const secondaryExpanded = sidebarOpen && kbSecondary.open && kbSecondary.order.length > 0

  // 主/副栏内部分割条拖拽：拖动改 kbPrimaryWidth，副栏内容区弹性吸收差额。
  // 当右栏正处于视口压缩或历史旧宽（< KB_DUAL_PANE_MIN）时，先将 rightPaneWidth 同步到当前宿主实宽，
  // 保证拖拽过程中主栏宽度 1:1 跟随指针，松手后一次性持久化两项宽度。
  const handleInnerSplitterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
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
      setIsDraggingInner(true)
      const hostLeft = hostRef.current?.getBoundingClientRect().left ?? 0
      const hostWidth = hostRef.current?.offsetWidth || effectiveRightWidth
      const maxPrimaryByHost = Math.max(
        KB_PRIMARY_WIDTH_MIN,
        Math.min(KB_PRIMARY_WIDTH_MAX, hostWidth - KB_DOCK_WIDTH - KB_SECONDARY_BODY_MIN)
      )
      let syncedRightWidth = false
      const syncRightIfNeeded = (): void => {
        const st = useWorkbenchStore.getState()
        if (st.rightPaneWidth > hostWidth || st.rightPaneWidth < KB_DUAL_PANE_MIN) {
          st.setRightPaneWidth(hostWidth, false)
          syncedRightWidth = true
        }
      }
      syncRightIfNeeded()

      const handleMove = (moveEvent: PointerEvent): void => {
        syncRightIfNeeded()
        const rawWidth = moveEvent.clientX - hostLeft
        const clamped = Math.max(KB_PRIMARY_WIDTH_MIN, Math.min(maxPrimaryByHost, rawWidth))
        setKbPrimaryWidth(clamped, false)
      }
      const handleEnd = (): void => {
        splitter.removeEventListener('pointermove', handleMove)
        splitter.removeEventListener('pointerup', handleEnd)
        splitter.removeEventListener('pointercancel', handleEnd)
        setIsDraggingInner(false)
        const st = useWorkbenchStore.getState()
        st.setKbPrimaryWidth(st.kbPrimaryWidth, true)
        if (syncedRightWidth) {
          st.setRightPaneWidth(st.rightPaneWidth, true)
        }
      }
      splitter.addEventListener('pointermove', handleMove)
      splitter.addEventListener('pointerup', handleEnd)
      splitter.addEventListener('pointercancel', handleEnd)
    },
    [setKbPrimaryWidth, effectiveRightWidth]
  )

  const shells = useMemo(() => {
    return Object.values(panels).map((panel) => {
      const pos = positionOf(panel.id, kbPrimary, kbSecondary)
      if (!pos) return null
      const positionVisible =
        pos === 'primary' || (pos === 'secondary-active' && secondaryExpanded)
      return (
        <KbPanelShell
          key={panel.id}
          panel={panel}
          pos={pos}
          visibleOnScreen={isActive && sidebarOpen && positionVisible}
          primaryWidth={effectivePrimaryWidth}
        />
      )
    })
  }, [panels, kbPrimary, kbSecondary, secondaryExpanded, isActive, sidebarOpen, effectivePrimaryWidth])

  const hasPanels = Object.keys(panels).length > 0
  const emptyPrimary = !kbPrimary.current

  return (
    <div ref={hostRef} className="absolute inset-0" data-kb-panels-host>
      {/* 主栏空态引导：无当前面板时占位（该节点非面板实例，重建无成本） */}
      {emptyPrimary && (
        <div
          className="absolute flex flex-col items-center justify-center gap-2 text-gray-300 dark:text-gray-600 bg-white dark:bg-gray-900"
          style={{ left: 0, top: 0, width: effectivePrimaryWidth, bottom: 0 }}
        >
          <CustomDropdown
            value={null}
            onChange={() => undefined}
            className="relative"
            dropdownWidth="w-56"
            hideArrow
            buttonClassName="flex flex-col items-center gap-2 px-4 py-3 rounded-xl text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
            renderButton={() => (
              <>
                <AppIcon name="view_column_2" size={26} />
                <span className="text-caption">选择面板类型</span>
              </>
            )}
            renderContent={(close) => <KbBadgeMenu close={close} />}
          />
        </div>
      )}
      {/* 面板实例池：创建后永不移动/卸载（销毁除外） */}
      {shells}
      {/* 主/副栏内部分割条：拖动调节主栏宽度（还原槽位时代的宽度调节能力） */}
      {secondaryExpanded && (
        <div
          onPointerDown={handleInnerSplitterPointerDown}
          className={`group absolute top-0 bottom-0 w-[9px] cursor-col-resize z-dropdown select-none ${isDraggingInner ? 'bg-primary-fill/60' : 'bg-transparent'}`}
          style={{ left: effectivePrimaryWidth - 5 }}
          title="拖拽调节主/副栏宽度"
        >
          <div
            className={`absolute inset-y-0 left-1/2 -translate-x-1/2 w-px transition-colors group-hover:bg-blue-500/40 ${isDraggingInner ? 'bg-primary-fill/60' : 'bg-black/[0.12] dark:bg-white/[0.14]'}`}
          />
        </div>
      )}
      {/* 副栏 dock：清单非空即渲染（折叠态独立存活），开合由 chevron/图标点击承担 */}
      {hasPanels && <KbSecondaryDock />}
      {/* 终端/Agent 关闭确认对话框宿主（单例） */}
      <KbTerminalConfirmHost />
      {/* 终端后台活动轮询（仅终端实例存在时启动） */}
      <KbTerminalActivityProbe />
    </div>
  )
}

const KbSidebarPanelsHost = memo(KbSidebarPanelsHostInner)
export default KbSidebarPanelsHost
