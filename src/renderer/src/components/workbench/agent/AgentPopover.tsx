import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export interface AgentPopoverProps {
  open: boolean
  onClose: () => void
  align?: 'left' | 'right'
  /** 弹出方向：top 在触发器上方（默认，用于底部 Composer）；bottom 在触发器下方（用于顶栏） */
  placement?: 'top' | 'bottom'
  className?: string
  children: React.ReactNode
}

const VIEWPORT_PADDING = 12

/**
 * 统一的 Agent 弹窗组件容器
 * 锚定在触发选择器上方或下方弹出，具备统一的圆角、阴影、层级、点击外部/Esc 关闭以及可视区域防溢出纠偏。
 * 浮层经 createPortal 挂到 document.body、fixed 定位，避免被面板 overflow 裁剪或 transform 破坏；
 * 原地在触发容器内渲染一个充满参照盒的不可见锚点，用其视口矩形换算 fixed 坐标，保持原有对齐语义不变。
 */
export function AgentPopover({
  open,
  onClose,
  align = 'right',
  placement = 'top',
  className = '',
  children
}: AgentPopoverProps): JSX.Element | null {
  // 锚点：absolute inset-0 充满最近的定位祖先（与改造前 absolute 弹层的参照盒完全一致）
  const anchorRef = useRef<HTMLSpanElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const [positioned, setPositioned] = useState(false)

  useEffect(() => {
    if (!open) {
      setPositioned(false)
      return
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  useLayoutEffect(() => {
    if (!open) return
    const el = popoverRef.current
    const anchor = anchorRef.current
    if (!el || !anchor) return

    const clampPosition = (): void => {
      el.style.left = ''
      el.style.top = ''
      el.style.maxWidth = ''
      el.style.maxHeight = ''
      el.style.overflowY = ''

      // Portal 后弹层脱离原裁剪容器，安全边界收敛为视口。
      const bounds = {
        left: VIEWPORT_PADDING,
        right: window.innerWidth - VIEWPORT_PADDING,
        top: VIEWPORT_PADDING,
        bottom: window.innerHeight - VIEWPORT_PADDING
      }

      const availableWidth = Math.max(120, bounds.right - bounds.left)
      el.style.maxWidth = `${Math.floor(availableWidth)}px`

      const anchorRect = anchor.getBoundingClientRect()
      const rect = el.getBoundingClientRect()
      const width = rect.width
      const height = rect.height

      // 垂直方向：对齐锚点顶/底（与原 bottom-full/top-full + mb/mt 等价），放不下时压高度而非翻转。
      const margin = placement === 'bottom' ? 6 : 8
      let top: number
      if (placement === 'top') {
        if (anchorRect.top - margin - height < bounds.top) {
          const availHeight = Math.max(120, anchorRect.top - margin - bounds.top)
          el.style.maxHeight = `${Math.floor(availHeight)}px`
          el.style.overflowY = 'auto'
          top = anchorRect.top - margin - Math.min(height, availHeight)
        } else {
          top = anchorRect.top - margin - height
        }
      } else {
        if (anchorRect.bottom + margin + height > bounds.bottom) {
          const availHeight = Math.max(120, bounds.bottom - anchorRect.bottom - margin)
          el.style.maxHeight = `${Math.floor(availHeight)}px`
          el.style.overflowY = 'auto'
          top = anchorRect.bottom + margin
        } else {
          top = anchorRect.bottom + margin
        }
      }

      // 水平方向：按 align 对齐锚点边缘，越界时向视口内收敛（贴不下时优先贴左缘，与原双次纠偏一致）。
      let left = align === 'left' ? anchorRect.left : anchorRect.right - width
      if (left < bounds.left) {
        left = bounds.left
      } else if (left + width > bounds.right) {
        left = Math.max(bounds.left, bounds.right - width)
      }

      el.style.left = `${Math.round(left)}px`
      el.style.top = `${Math.round(top)}px`
    }

    clampPosition()
    setPositioned(true)

    const ro = new ResizeObserver(() => {
      clampPosition()
    })
    ro.observe(el)
    ro.observe(anchor)
    window.addEventListener('resize', clampPosition)
    // 面板或祖先容器滚动时锚点相对视口位移，fixed 弹层必须跟随重算；
    // capture 阶段才能捕获所有祖先容器的 scroll。
    window.addEventListener('scroll', clampPosition, true)

    return () => {
      ro.disconnect()
      window.removeEventListener('resize', clampPosition)
      window.removeEventListener('scroll', clampPosition, true)
    }
  }, [open, align, placement])

  return (
    <>
      <span ref={anchorRef} aria-hidden="true" className="pointer-events-none absolute inset-0" />
      {open &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-popover"
              aria-hidden="true"
              onClick={(e) => {
                e.stopPropagation()
                onClose()
              }}
            />
            <div
              ref={popoverRef}
              onClick={(e) => e.stopPropagation()}
              className={`fixed liquid-glass-menu rounded-xl z-popover overflow-hidden text-label ${
                positioned
                  ? placement === 'top'
                    ? align === 'right'
                      ? 'context-menu-animate context-menu-animate-up context-menu-origin-bottom-right'
                      : 'context-menu-animate context-menu-animate-up'
                    : align === 'right'
                      ? 'context-menu-animate context-menu-origin-top-right'
                      : 'context-menu-animate'
                  : 'invisible'
              } ${className}`}
            >
              {children}
            </div>
          </>,
          document.body
        )}
    </>
  )
}
