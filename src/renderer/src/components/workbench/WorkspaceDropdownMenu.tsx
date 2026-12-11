import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

interface WorkspaceDropdownMenuProps {
  anchorRef?: RefObject<HTMLElement | null>
  /** 坐标锚定（右键菜单等无 DOM 触发器的场景）：菜单出现在点位的右下方，优先于 anchorRef */
  anchorPoint?: { x: number; y: number }
  onClose: () => void
  children: ReactNode
  menuWidth?: number
  /** 菜单语义标签；缺省沿用「切换工作区」（该基座原本只服务 vault 下拉） */
  ariaLabel?: string
}

/** 顶部 vault 下拉的浮层基座：固定定位到触发器下方，随面板移动和窗口缩放跟随。 */
export default function WorkspaceDropdownMenu({
  anchorRef,
  anchorPoint,
  onClose,
  children,
  menuWidth = 280,
  ariaLabel = '切换工作区'
}: WorkspaceDropdownMenuProps): JSX.Element | null {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [position, setPosition] = useState<{ left: number; top: number; maxHeight: number } | null>(null)

  const updatePosition = useCallback(() => {
    if (anchorPoint) {
      // 点位锚定：菜单从点位右下方展开，右/下沿溢出时向视口内钳位；
      // 不向上翻转——钳位后仍可见完整菜单（高度受 maxHeight 约束内滚）
      const left = Math.max(8, Math.min(anchorPoint.x, window.innerWidth - menuWidth - 8))
      const top = Math.max(8, Math.min(anchorPoint.y + 4, window.innerHeight - 120))
      setPosition({
        left,
        top,
        maxHeight: Math.max(160, window.innerHeight - top - 8)
      })
      return
    }
    const rect = anchorRef?.current?.getBoundingClientRect()
    if (!rect) return
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8))
    const top = rect.bottom + 5
    setPosition({
      left,
      top,
      maxHeight: Math.max(160, window.innerHeight - top - 8)
    })
  }, [anchorRef, anchorPoint, menuWidth])

  useLayoutEffect(() => {
    updatePosition()
  }, [updatePosition])

  useEffect(() => {
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [updatePosition])

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (target instanceof Element && target.closest('[data-workspace-dropdown="true"]')) return
      if (menuRef.current?.contains(target) || anchorRef?.current?.contains(target)) return
      onClose()
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    const handleWindowBlur = (): void => onClose()
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    window.addEventListener('blur', handleWindowBlur)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('blur', handleWindowBlur)
    }
  }, [anchorRef, anchorPoint, onClose])

  if (!position) return null

  return createPortal(
    <>
      {/* 全屏透明捕获层：webview 内的点击不进入宿主 document，仅靠 mousedown
          监听无法关闭菜单；该层盖住 webview，点任意处（含页面正文）即关闭。 */}
      <div
        data-workspace-dropdown="true"
          className="fixed inset-0 z-40 bg-transparent no-drag"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClose}
        onContextMenu={(event) => {
          event.preventDefault()
          onClose()
        }}
      />
      <div
        ref={menuRef}
        data-workspace-dropdown="true"
        role="menu"
        aria-label={ariaLabel}
        style={{ left: position.left, top: position.top, width: menuWidth, maxHeight: position.maxHeight }}
        className="fixed z-popover flex flex-col overflow-hidden liquid-glass-menu rounded-xl text-body context-menu-animate"
      >
        {children}
      </div>
    </>,
    document.body
  )
}
