// 自由工作台面板拖拽排布引擎（文档 4.3 严格执行）
//
// 关键细则：
// 1. pointerdown 即进入拖拽待命：所有 <webview> 通过 body[data-free-pane-dragging]
//    样式降级为 pointer-events:none（OOP webview 会吞噬指针事件，不降级则拖拽卡死）。
// 2. 越过位移阈值后挂全屏透明捕获遮罩（dragState 驱动渲染层呈现）。
// 3. 三路防死锁清理：除 pointerup 外，同步监听 window.blur、lostpointercapture、
//    keydown(Escape)，任何异常中断立即清除遮罩与拖拽态。
// 4. 落点判定同时覆盖主画布卡片与布局管理浮层缩略块，双向联动同一 dragState，
//    松手执行 movePaneTo（center=换位，四边=插入）。
import { useCallback, useEffect, useRef } from 'react'
import {
  canDropOnEdge,
  countPanes,
  resolveDropEdge,
  type LayoutEdge
} from '../../../../../shared/utils/freeLayout'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'

const DRAG_THRESHOLD_PX = 6

/**
 * 拖拽手势事件的最小结构契约：同时兼容 React 合成事件与原生 DOM 事件。
 * 头部含 portal 内容（标签栏/导图标题）时事件按 fiber 树冒泡、绕过 header 的
 * React 监听，这些 header 改挂原生监听——两种来源的事件对象都必须可用。
 */
export type FreePaneDragPointerEvent = Pick<
  PointerEvent,
  'button' | 'target' | 'clientX' | 'clientY' | 'preventDefault'
>

interface HitResult {
  paneId: string
  edge: LayoutEdge
}

/** 在指定选择器集合内做命中测试；返回最先命中的面板与解析后的落点边缘 */
function hitTest(
  x: number,
  y: number,
  dragPaneId: string,
  layout: Parameters<typeof canDropOnEdge>[0]
): HitResult | null {
  for (const selector of ['[data-free-mgr-tile]', '[data-free-pane]'] as const) {
    const attr = selector === '[data-free-mgr-tile]' ? 'data-free-mgr-tile' : 'data-free-pane'
    const elements = document.querySelectorAll(selector)
    for (const el of Array.from(elements)) {
      const paneId = el.getAttribute(attr)
      if (!paneId || paneId === dragPaneId) continue
      const rect = el.getBoundingClientRect()
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue
      const rx = rect.width > 0 ? (x - rect.left) / rect.width : 0.5
      const ry = rect.height > 0 ? (y - rect.top) / rect.height : 0.5
      const allowVertical = canDropOnEdge(layout, dragPaneId, paneId, 'top')
      const edge = resolveDropEdge(rx, ry, allowVertical)
      if (!canDropOnEdge(layout, dragPaneId, paneId, edge)) continue
      return { paneId, edge }
    }
  }
  return null
}

function setWebviewSuppress(active: boolean): void {
  if (active) {
    document.body.setAttribute('data-free-pane-dragging', '')
  } else {
    document.body.removeAttribute('data-free-pane-dragging')
  }
}

/**
 * 返回绑定到拖拽把手（标题栏/缩略块）的 pointerdown 处理器。
 * `source` 区分主画布与布局管理浮层，仅用于联动高亮与语义记录。
 */
export function useFreePaneDrag(
  source: 'stage' | 'manager'
): (paneId: string) => (event: FreePaneDragPointerEvent) => void {
  const cleanupRef = useRef<(() => void) | null>(null)

  // 卸载兜底：极端情况下（如拖拽中切页）恢复 webview 交互与拖拽态
  useEffect(() => {
    return () => {
      cleanupRef.current?.()
      cleanupRef.current = null
    }
  }, [])

  return useCallback(
    (paneId: string) => (event: FreePaneDragPointerEvent) => {
      if (event.button !== 0) return
      // 交互控件（按钮/输入/链接）不作为拖拽起点；Zen 最大化态禁止重排
      const target = event.target as HTMLElement | null
      if (target?.closest('button, input, textarea, select, a, [data-no-pane-drag]')) return
      const store = useFreeWorkbenchStore.getState()
      if (!store.layout || countPanes(store.layout) <= 1) return
      if (store.maximizedPaneId) return
      if (cleanupRef.current) return

      event.preventDefault()
      const startX = event.clientX
      const startY = event.clientY
      let dragging = false
      let finished = false

      // pointerdown 即压制 webview 指针事件：OOP webview 进程独立，
      // 移入其上后宿主文档收不到 pointermove，阈值判定会中断
      setWebviewSuppress(true)

      const finish = (commitDrop: boolean): void => {
        if (finished) return
        finished = true
        window.removeEventListener('pointermove', onMove, true)
        window.removeEventListener('pointerup', onUp, true)
        window.removeEventListener('blur', onAbort, true)
        window.removeEventListener('keydown', onKeyDown, true)
        document.removeEventListener('lostpointercapture', onAbort, true)
        setWebviewSuppress(false)
        document.body.style.cursor = ''
        const latest = useFreeWorkbenchStore.getState()
        const drag = latest.dragState
        latest.setDragState(null)
        if (
          commitDrop &&
          dragging &&
          drag &&
          drag.hitPaneId &&
          drag.hitEdge &&
          drag.paneId === paneId
        ) {
          latest.movePaneTo(drag.paneId, drag.hitPaneId, drag.hitEdge)
        }
        cleanupRef.current = null
      }
      cleanupRef.current = () => finish(false)

      const onMove = (moveEvent: PointerEvent): void => {
        if (finished) return
        if (!dragging) {
          if (
            Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < DRAG_THRESHOLD_PX
          ) {
            return
          }
          dragging = true
          document.body.style.cursor = 'grabbing'
          useFreeWorkbenchStore.getState().setDragState({
            paneId,
            hitPaneId: null,
            hitEdge: null,
            source
          })
        }
        const state = useFreeWorkbenchStore.getState()
        const hit = hitTest(moveEvent.clientX, moveEvent.clientY, paneId, state.layout)
        const prev = state.dragState
        if (
          prev &&
          prev.hitPaneId === (hit?.paneId ?? null) &&
          prev.hitEdge === (hit?.edge ?? null)
        ) {
          return
        }
        state.setDragState({
          paneId,
          hitPaneId: hit?.paneId ?? null,
          hitEdge: hit?.edge ?? null,
          source
        })
      }

      const onUp = (): void => finish(true)
      const onAbort = (): void => finish(false)
      const onKeyDown = (keyEvent: KeyboardEvent): void => {
        if (keyEvent.key === 'Escape') {
          keyEvent.preventDefault()
          finish(false)
        }
      }

      window.addEventListener('pointermove', onMove, true)
      window.addEventListener('pointerup', onUp, true)
      window.addEventListener('blur', onAbort, true)
      window.addEventListener('keydown', onKeyDown, true)
      document.addEventListener('lostpointercapture', onAbort, true)
    },
    [source]
  )
}
