import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

interface WorkspaceDropdownMenuProps {
  anchorRef: RefObject<HTMLElement | null>
  onClose: () => void
  children: ReactNode
  menuWidth?: number
  /** 菜单语义标签；缺省沿用「切换工作区」（该基座原本只服务 vault 下拉） */
  ariaLabel?: string
}

/** 顶部 vault 下拉的浮层基座：固定定位到触发器下方，随面板移动和窗口缩放跟随。 */
export default function WorkspaceDropdownMenu({
  anchorRef,
  onClose,
  children,
  menuWidth = 280,
  ariaLabel = '切换工作区'
}: WorkspaceDropdownMenuProps): JSX.Element | null {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [position, setPosition] = useState<{ left: number; top: number; maxHeight: number } | null>(null)

  const updatePosition = useCallback(() => {
    const rect = anchorRef.current?.getBoundingClientRect()
    if (!rect) return
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8))
    const top = rect.bottom + 5
    setPosition({
      left,
      top,
      maxHeight: Math.max(160, window.innerHeight - top - 8)
    })
  }, [anchorRef, menuWidth])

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
      if (menuRef.current?.contains(target) || anchorRef.current?.contains(target)) return
      onClose()
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [anchorRef, onClose])

  if (!position) return null

  return createPortal(
    <div
      ref={menuRef}
      data-workspace-dropdown="true"
      role="menu"
      aria-label={ariaLabel}
      style={{ left: position.left, top: position.top, width: menuWidth, maxHeight: position.maxHeight }}
      className="fixed z-popover flex flex-col overflow-hidden liquid-glass-menu rounded-xl text-body context-menu-animate"
    >
      {children}
    </div>,
    document.body
  )
}
