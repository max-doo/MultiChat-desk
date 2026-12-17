// 布局管理浮层（文档 2.1-1）：hover/点击缩略图弹出
// - 仅保留可点击/拖拽的布局缩略块视图，与主画布双向悬停联动高亮
// - 块间拖拽排布与主画布共用同一 useFreePaneDrag 引擎与 dragState
// - 单窗关闭走 ConfirmModal 二次确认；点击缩略块时目标面板在横向视口外则平滑滚动定位
import { useCallback, useMemo } from 'react'
import {
  computeLayoutRects,
  countPanes,
  type LayoutEdge
} from '../../../../../shared/utils/freeLayout'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
import { AppIcon } from '../../icons/AppIcon'
import { FREE_PANE_TYPE_META, FREE_THUMB_GAP, getFreePaneTitle } from '../freePaneConstants'
import { useFreePaneDrag } from './useFreePaneDrag'

/** 缩略块内落点预览（比主画布更紧凑的边距） */
function tileDropOverlayStyle(edge: LayoutEdge): React.CSSProperties {
  switch (edge) {
    case 'left':
      return { left: 2, top: 2, width: 'calc(50% - 3px)', height: 'calc(100% - 4px)' }
    case 'right':
      return { right: 2, top: 2, width: 'calc(50% - 3px)', height: 'calc(100% - 4px)' }
    case 'top':
      return { left: 2, top: 2, width: 'calc(100% - 4px)', height: 'calc(50% - 3px)' }
    case 'bottom':
      return { left: 2, bottom: 2, width: 'calc(100% - 4px)', height: 'calc(50% - 3px)' }
    default:
      return { left: 2, top: 2, right: 2, bottom: 2 }
  }
}
interface FreeLayoutManagerPopoverProps {
  anchorRect: { left: number; bottom: number } | null
  onMouseEnter?: () => void
  onMouseLeave?: () => void
  onPin?: () => void
}
function FreeLayoutManagerPopover({
  anchorRect,
  onMouseEnter,
  onMouseLeave,
  onPin
}: FreeLayoutManagerPopoverProps): JSX.Element {
  const layout = useFreeWorkbenchStore((s) => s.layout)
  const panes = useFreeWorkbenchStore((s) => s.panes)
  const hoveredPaneId = useFreeWorkbenchStore((s) => s.hoveredPaneId)
  const maximizedPaneId = useFreeWorkbenchStore((s) => s.maximizedPaneId)
  const setHoveredPane = useFreeWorkbenchStore((s) => s.setHoveredPane)
  const setConfirmRequest = useFreeWorkbenchStore((s) => s.setConfirmRequest)
  const dragState = useFreeWorkbenchStore((s) => s.dragState)
  const startMgrDrag = useFreePaneDrag('manager')
  const rects = useMemo(
    () => (layout ? computeLayoutRects(layout, 100, 100, FREE_THUMB_GAP).panes : []),
    [layout]
  )
  const canClose = countPanes(layout) > 1
  const scrollPaneIntoView = useCallback((paneId: string): void => {
    const el = document.querySelector(`[data-free-pane="${paneId}"]`)
    el?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' })
  }, [])
  // 最大化态下点击缩略块 = 快速切换最大化目标（用户需求 2026-11-30）。
  // 此时 pane 拖拽重排本就禁用（useFreePaneDrag 对 maximizedPaneId 短路），
  // 点击语义独家可用；非常态保持原有「平滑滚动定位」行为。
  const handleTileClick = useCallback(
    (paneId: string): void => {
      const state = useFreeWorkbenchStore.getState()
      if (state.maximizedPaneId) {
        // 点击当前最大化面板自身是无操作（不还原——避免双击/误触意外退出全屏，
        // 还原出口有 Esc、Ctrl+Shift+M 与面板内常驻还原按钮）
        if (state.maximizedPaneId !== paneId) state.toggleMaximize(paneId)
        return
      }
      scrollPaneIntoView(paneId)
    },
    [scrollPaneIntoView]
  )
  if (!anchorRect) return <></>
  const width = 308
  const left = Math.min(window.innerWidth - width - 14, Math.max(12, anchorRect.left - 90))
  const top = anchorRect.bottom + 8
  return (
    <div
      data-free-popover="layout-manager"
      className="fixed rounded-2xl liquid-glass-menu p-2 z-popover context-menu-animate"
      style={{ top, left, width }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onClick={onPin}
    >
      <div className="relative w-full h-[160px]">
        {rects.map((rect) => {
          const pane = panes[rect.paneId]
          if (!pane) return null
          const meta = FREE_PANE_TYPE_META[pane.type]
          const isHov = hoveredPaneId === rect.paneId
          const isMaximized = maximizedPaneId === rect.paneId
          const dropEdge =
            dragState && dragState.hitPaneId === rect.paneId ? dragState.hitEdge : null
          return (
            <div
              key={rect.paneId}
              data-free-mgr-tile={rect.paneId}
              onPointerDown={(e) => {
                const target = e.target as HTMLElement
                if (target.closest('button')) return
                startMgrDrag(rect.paneId)(e)
              }}
              onClick={() => handleTileClick(rect.paneId)}
              onMouseEnter={() => setHoveredPane(rect.paneId)}
              onMouseLeave={() => setHoveredPane(null)}
              style={{
                left: `${rect.x}%`,
                top: `${rect.y}%`,
                width: `${rect.w}%`,
                height: `${rect.h}%`
              }}
              className={`group absolute rounded-xl bg-white/95 dark:bg-gray-800/95 border transition-all flex flex-col justify-between p-2 overflow-hidden ${
                maximizedPaneId ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing'
              } ${
                isMaximized
                  ? 'border-primary ring-1 ring-primary/60 shadow-sm'
                  : isHov
                    ? 'border-primary ring-1 ring-primary/40 shadow-sm'
                    : 'border-black/10 hover:border-blue-300 dark:border-white/10 dark:hover:border-blue-400/60'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className={`px-1.5 py-0.5 rounded text-tiny font-semibold ${meta.badgeClass}`}
                >
                  {meta.label}
                </span>
                {canClose && (
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation()
                      setConfirmRequest({ kind: 'closePane', id: rect.paneId })
                    }}
                    className="w-4 h-4 rounded flex items-center justify-center text-gray-400 opacity-0 group-hover:opacity-100 hover:bg-rose-50 hover:text-rose-600 dark:text-gray-500 dark:hover:bg-rose-500/15 dark:hover:text-rose-300 transition-opacity"
                  >
                    <AppIcon name="close" size={12} />
                  </button>
                )}
              </div>
              <div className="text-caption font-medium text-gray-700 dark:text-gray-200 truncate">
                {getFreePaneTitle(pane)}
              </div>
              {dropEdge && (
                <div className="absolute inset-0 pointer-events-none">
                  <div
                    className="absolute rounded bg-blue-500/25 dark:bg-blue-400/20 border-2 border-primary"
                    style={tileDropOverlayStyle(dropEdge)}
                  />
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
export default FreeLayoutManagerPopover
