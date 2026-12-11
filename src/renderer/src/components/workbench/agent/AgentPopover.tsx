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

    // 右对齐弹层只跟随锚点"平移"、不追逐锚点自身宽度变化：思考强度滑块会实时改写
    // 触发器文案宽度，其左右缘会因 flex 布局伸缩移动，若每次按边缘重锚定，拖动中
    // 菜单会左右跳动。规则：宽度不变时的位移是真平移（侧栏推拉、滚动），必须跟随；
    // 宽度同步变化说明位移来自触发器自身伸缩，保持菜单水平钉住。
    let hasBaseline = false
    let anchorLeftBasis = 0
    let anchorWidthBasis = 0
    let appliedLeft = 0
    let lastSignature = ''
    const applied = {
      maxWidth: '',
      maxHeight: '',
      overflowY: '',
      left: '',
      top: ''
    }

    const setStyleIfChanged = (key: keyof typeof applied, value: string): void => {
      if (applied[key] === value) return
      applied[key] = value
      el.style[key] = value
    }

    const readSignature = (anchorRect: DOMRect): string =>
      [
        anchorRect.left,
        anchorRect.top,
        anchorRect.width,
        anchorRect.height,
        el.offsetWidth,
        el.offsetHeight,
        window.innerWidth,
        window.innerHeight
      ]
        .map((v) => Math.round(v * 10) / 10)
        .join(',')

    const clampPosition = (): void => {
      // Portal 后弹层脱离原裁剪容器，安全边界收敛为视口。
      const bounds = {
        left: VIEWPORT_PADDING,
        right: window.innerWidth - VIEWPORT_PADDING,
        top: VIEWPORT_PADDING,
        bottom: window.innerHeight - VIEWPORT_PADDING
      }

      const availableWidth = Math.max(120, bounds.right - bounds.left)
      setStyleIfChanged('maxWidth', `${Math.floor(availableWidth)}px`)

      const anchorRect = anchor.getBoundingClientRect()
      // 弹层尺寸必须读 offsetWidth/Height 而非 getBoundingClientRect：入场动画对弹层
      // 施加 scale(0.95) 变换，渲染效应中途重跑 clampPosition 时 rect 会带着缩放，
      // 高度被低估 ~5%，底边因此向下越过 8px 间距压住触发器。offset 尺寸不含 transform。
      const width = el.offsetWidth
      const height = applied.maxHeight
        ? Math.max(el.offsetHeight, el.scrollHeight + (el.offsetHeight - el.clientHeight))
        : el.offsetHeight

      // 垂直方向：对齐锚点顶/底（与原 bottom-full/top-full + mb/mt 等价），放不下时压高度而非翻转。
      const margin = placement === 'bottom' ? 6 : 8
      let top: number
      let nextMaxHeight = ''
      let nextOverflowY = ''
      if (placement === 'top') {
        if (anchorRect.top - margin - height < bounds.top) {
          const availHeight = Math.max(120, anchorRect.top - margin - bounds.top)
          nextMaxHeight = `${Math.floor(availHeight)}px`
          nextOverflowY = 'auto'
          top = anchorRect.top - margin - Math.min(height, availHeight)
        } else {
          top = anchorRect.top - margin - height
        }
      } else {
        if (anchorRect.bottom + margin + height > bounds.bottom) {
          const availHeight = Math.max(120, bounds.bottom - anchorRect.bottom - margin)
          nextMaxHeight = `${Math.floor(availHeight)}px`
          nextOverflowY = 'auto'
          top = anchorRect.bottom + margin
        } else {
          top = anchorRect.bottom + margin
        }
      }
      setStyleIfChanged('maxHeight', nextMaxHeight)
      setStyleIfChanged('overflowY', nextOverflowY)

      // 水平方向：按 align 对齐锚点边缘，越界时向视口内收敛（贴不下时优先贴左缘，与原双次纠偏一致）。
      let left: number
      if (!hasBaseline) {
        left = align === 'left' ? anchorRect.left : anchorRect.right - width
      } else {
        const pureTranslation = Math.abs(anchorRect.width - anchorWidthBasis) < 0.5
        left = pureTranslation ? appliedLeft + (anchorRect.left - anchorLeftBasis) : appliedLeft
      }
      if (left < bounds.left) {
        left = bounds.left
      } else if (left + width > bounds.right) {
        left = Math.max(bounds.left, bounds.right - width)
      }

      hasBaseline = true
      anchorLeftBasis = anchorRect.left
      anchorWidthBasis = anchorRect.width
      appliedLeft = left
      setStyleIfChanged('left', `${Math.round(left)}px`)
      setStyleIfChanged('top', `${Math.round(top)}px`)
    }

    clampPosition()
    lastSignature = readSignature(anchor.getBoundingClientRect())
    setPositioned(true)

    // ResizeObserver 只能感知尺寸变化，锚点纯平移（composer 高度变化、侧栏推拉等）
    // 不会触发任何重算，浮层会停留在打开瞬间的陈旧坐标上压住触发器。改用 rAF
    // 逐帧比对几何签名：尺寸与位置任一变化都重锚定，静止时仅两次矩形读取的开销。
    // 弹层自身尺寸用 offsetWidth/Height（不含 transform），避免入场缩放动画引发重复重算。
    let rafId = 0
    const tick = (): void => {
      rafId = window.requestAnimationFrame(tick)
      const anchorRect = anchor.getBoundingClientRect()
      const signature = readSignature(anchorRect)
      if (signature !== lastSignature) {
        clampPosition()
        lastSignature = readSignature(anchor.getBoundingClientRect())
      }
    }
    rafId = window.requestAnimationFrame(tick)

    return () => {
      window.cancelAnimationFrame(rafId)
    }
  }, [open, align, placement])

  return (
    <>
      <span ref={anchorRef} aria-hidden="true" className="pointer-events-none absolute inset-0" />
      {open &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-popover no-drag"
              aria-hidden="true"
              onClick={(e) => {
                e.stopPropagation()
                onClose()
              }}
            />
            <div
              ref={popoverRef}
              onClick={(e) => e.stopPropagation()}
              className={`fixed agent-solid-menu rounded-xl z-popover overflow-hidden text-label ${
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
