// 分割条覆盖层：拖拽调整 ratio
//
// 文档 4.3 细则：
// - 拖拽期禁用 PaneHost 几何 transition（isResizingSplit 驱动），rAF 节流提交实时比例；
// - 钳制 [minRatio, maxRatio]（treeMinW/H 推出），触底时分割条高亮反馈；
// - 同样执行 webview pointer-events 压制 + 三路防死锁清理。
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  clamp,
  clampRatioRange,
  defaultPaneMinSize,
  findSplit,
  type SplitHandleRect
} from '../../../../../shared/utils/freeLayout'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
import { FREE_LAYOUT_GAP } from '../freePaneConstants'

function setWebviewSuppress(active: boolean): void {
  if (active) {
    document.body.setAttribute('data-free-pane-dragging', '')
  } else {
    document.body.removeAttribute('data-free-pane-dragging')
  }
}

interface SplitHandleProps {
  handle: SplitHandleRect
}

function SplitHandle({ handle }: SplitHandleProps): JSX.Element {
  const resizeSplitRatio = useFreeWorkbenchStore((s) => s.resizeSplitRatio)
  const setIsResizingSplit = useFreeWorkbenchStore((s) => s.setIsResizingSplit)
  const [isActive, setIsActive] = useState(false)
  const [isClamped, setIsClamped] = useState(false)
  const rafRef = useRef<number | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      cleanupRef.current?.()
    }
  }, [])

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>): void => {
      if (event.button !== 0) return
      const state = useFreeWorkbenchStore.getState()
      const split = findSplit(state.layout, handle.splitId)
      if (!split || split.kind !== 'split') return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)

      const isRow = split.direction === 'row'
      const totalPx = isRow ? handle.regionW : handle.regionH
      const startPos = isRow ? event.clientX : event.clientY
      const range = clampRatioRange(
        split,
        totalPx,
        FREE_LAYOUT_GAP,
        (paneId) => {
          const pane = useFreeWorkbenchStore.getState().panes[paneId]
          return pane ? defaultPaneMinSize(pane.type) : { width: 240, height: 220 }
        }
      )
      // 从渲染侧实际钳制后的比例起算，避免存储比例超界时拖拽初段出现死区
      const startRatio = range ? clamp(split.ratio, range.minRatio, range.maxRatio) : clamp(split.ratio, 5, 95)

      setIsActive(true)
      setIsResizingSplit(true)
      setWebviewSuppress(true)
      let finished = false

      const finish = (): void => {
        if (finished) return
        finished = true
        window.removeEventListener('pointermove', onMove, true)
        window.removeEventListener('pointerup', onUp, true)
        window.removeEventListener('blur', onAbort, true)
        window.removeEventListener('keydown', onKeyDown, true)
        document.removeEventListener('lostpointercapture', onAbort, true)
        if (rafRef.current !== null) {
          window.cancelAnimationFrame(rafRef.current)
          rafRef.current = null
        }
        setWebviewSuppress(false)
        setIsActive(false)
        setIsClamped(false)
        useFreeWorkbenchStore.getState().setIsResizingSplit(false)
        cleanupRef.current = null
      }
      cleanupRef.current = finish

      let pendingPos = startPos
      const applyMove = (): void => {
        rafRef.current = null
        const delta = pendingPos - startPos
        const usable = Math.max(1, totalPx - FREE_LAYOUT_GAP)
        let nextRatio = startRatio + (delta / usable) * 100
        let clamped = false
        if (range) {
          const bounded = clamp(nextRatio, range.minRatio, range.maxRatio)
          clamped = Math.abs(bounded - nextRatio) > 0.01
          nextRatio = bounded
        } else {
          nextRatio = clamp(nextRatio, 5, 95)
        }
        setIsClamped(clamped)
        useFreeWorkbenchStore.getState().resizeSplitRatio(
          handle.splitId,
          Math.round(nextRatio * 10) / 10
        )
      }

      const onMove = (moveEvent: PointerEvent): void => {
        if (finished) return
        pendingPos = isRow ? moveEvent.clientX : moveEvent.clientY
        if (rafRef.current === null) {
          rafRef.current = window.requestAnimationFrame(applyMove)
        }
      }

      const onUp = (): void => finish()
      const onAbort = (): void => finish()
      const onKeyDown = (keyEvent: KeyboardEvent): void => {
        if (keyEvent.key === 'Escape') {
          keyEvent.preventDefault()
          finish()
        }
      }

      window.addEventListener('pointermove', onMove, true)
      window.addEventListener('pointerup', onUp, true)
      window.addEventListener('blur', onAbort, true)
      window.addEventListener('keydown', onKeyDown, true)
      document.addEventListener('lostpointercapture', onAbort, true)
    },
    [handle, resizeSplitRatio, setIsResizingSplit]
  )

  const isRow = handle.direction === 'row'
  return (
    <div
      onPointerDown={onPointerDown}
      className={`absolute flex items-center justify-center group touch-none ${
        isRow ? 'cursor-col-resize' : 'cursor-row-resize'
      }`}
      style={{
        left: handle.x,
        top: handle.y,
        width: handle.w,
        height: handle.h,
        zIndex: 20
      }}
    >
      <div
        className={`rounded-full transition-colors ${
          isRow ? 'w-[3px] h-14' : 'h-[3px] w-14'
        } ${
          isClamped
            ? 'bg-warning-fill/90'
            : isActive
              ? 'bg-primary-fill'
              : 'bg-surface-active group-hover:bg-primary-fill/70'
        }`}
      />
    </div>
  )
}

interface FreeSplitHandlesProps {
  handles: SplitHandleRect[]
}

function FreeSplitHandles({ handles }: FreeSplitHandlesProps): JSX.Element {
  return (
    <>
      {handles.map((handle) => (
        <SplitHandle key={handle.splitId} handle={handle} />
      ))}
    </>
  )
}

export default FreeSplitHandles
