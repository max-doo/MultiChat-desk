import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon } from '../icons/AppIcon'
import { useReaderScopeAttributes } from './markdown/darkCanvasContext'

export interface GridEditMenuItem {
  key: string
  label: string
  icon?: string
  /** 受保护/语义不可用置灰（权限位驱动，无说明文字） */
  disabled?: boolean
  danger?: boolean
  /** 分隔线（渲染在该项之前） */
  dividerBefore?: boolean
  onClick: () => void
}

interface WorkbenchGridEditMenuProps {
  x: number
  y: number
  items: GridEditMenuItem[]
  onClose: () => void
}

/**
 * xlsx 编辑表面的轻量右键菜单（行列结构操作/合并/粘贴/清空）。
 * 自绘而不走 useWorkbenchSelectionAi 链路：AI 菜单服务只读选区语义，
 * 编辑菜单的动作目标是网格坐标而非选中文本。
 */
export default function WorkbenchGridEditMenu({ x, y, items, onClose }: WorkbenchGridEditMenuProps): JSX.Element {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const readerAttributes = useReaderScopeAttributes()

  useEffect(() => {
    const handleMouseDown = (event: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) onClose()
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', handleMouseDown, true)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleMouseDown, true)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [onClose])

  // 视口边缘钳制：菜单不溢出屏幕
  const estimatedHeight = items.length * 30 + 16
  const left = Math.min(x, window.innerWidth - 200)
  const top = Math.min(y, window.innerHeight - estimatedHeight - 8)

  return createPortal(
    <div
      ref={menuRef}
      {...readerAttributes}
      className="fixed z-popover min-w-[168px] py-1.5 liquid-glass-menu rounded-xl text-body context-menu-animate"
      style={{ left: Math.max(4, left), top: Math.max(4, top) }}
    >
      {items.map((item) => (
        <div key={item.key}>
          {item.dividerBefore && <div className="my-1 border-t border-black/5 dark:border-white/5 reader-dark:border-white/5" />}
          <button
            type="button"
            disabled={item.disabled}
            onClick={() => {
              onClose()
              item.onClick()
            }}
            className={`w-full flex items-center gap-2 px-3 py-1.5 text-left transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
              item.danger
                ? 'text-rose-500 hover:bg-rose-500/10 dark:text-rose-300 reader-dark:text-rose-300'
                : 'text-text-primary hover:bg-black/5 dark:hover:bg-white/5 reader-dark:hover:bg-white/5'
            }`}
          >
            {item.icon && <AppIcon name={item.icon} size={17} className={item.danger ? '' : 'text-text-secondary'} />}
            <span className="font-medium">{item.label}</span>
          </button>
        </div>
      ))}
    </div>,
    document.body
  )
}
