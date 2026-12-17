import type { ReactNode } from 'react'
import { MARKDOWN_EXTENSIONS } from '../../../../shared/types/workbench'
import { AppIcon } from '../icons/AppIcon'
import FileTypeIcon from './FileTypeIcon'

const BITMAP_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif', '.tiff', '.tif', '.ico'
])

export function FileChipIcon({
  absPath,
  name,
  size = '1em',
  className = ''
}: {
  absPath: string
  name: string
  size?: number | string
  className?: string
}): JSX.Element {
  const dot = name.lastIndexOf('.')
  const ext = dot !== -1 ? name.slice(dot).toLowerCase() : ''
  const isEm = typeof size === 'string' && /^\d*\.?\d+em$/.test(size)
  const imgClassName = isEm ? 'w-[1em] h-[1em]' : 'w-3.5 h-3.5'
  // .mindmap.md 优先于 markdown：后缀 ext 是 .md，但语义是导图
  if (name.toLowerCase().endsWith('.mindmap.md')) {
    return <AppIcon name="diagram_flow_horizontal" size={size} className={`shrink-0 text-indigo-500 dark:text-indigo-400 reader-dark:text-indigo-400 ${className}`} />
  }
  if (BITMAP_EXTENSIONS.has(ext)) {
    return <AppIcon name="image" size={size} className={`shrink-0 text-purple-500 dark:text-purple-400 reader-dark:text-purple-400 ${className}`} />
  }
  if (ext === '.svg') {
    return <AppIcon name="draw" size={size} className={`shrink-0 text-purple-500 dark:text-purple-400 reader-dark:text-purple-400 ${className}`} />
  }
  if (MARKDOWN_EXTENSIONS.has(ext)) {
    return <AppIcon name="description" size={size} className={`shrink-0 text-blue-500 dark:text-blue-400 reader-dark:text-blue-400 ${className}`} />
  }
  if (ext === '.drawio' || ext === '.dio') {
    return <AppIcon name="diagram_flow_vertical" size={size} className={`shrink-0 text-[#F08705] ${className}`} />
  }
  return (
    <FileTypeIcon
      node={{ id: absPath, name, path: absPath, fullPath: absPath, isDirectory: false, extension: ext }}
      className={`${imgClassName} ${className}`}
    />
  )
}

/** 行内文件 chip 视觉外壳；不绑定点击行为与打开语义。 */
export function WorkbenchFileChip({
  icon,
  label,
  missing = false,
  variant = 'inline',
  title,
  className = '',
  onClick,
  onAuxClick,
  children
}: {
  icon: ReactNode
  label?: string
  missing?: boolean
  /** inline：正文/面板无框行内链接；pill：输入框内与 Skill chip 对齐的实体胶囊（20px 高、6px 圆角）。 */
  variant?: 'inline' | 'pill'
  title?: string
  className?: string
  onClick?: (e: React.MouseEvent) => void
  onAuxClick?: (e: React.MouseEvent) => void
  children?: ReactNode
}): JSX.Element {
  const colorCls =
    variant === 'pill'
      ? missing
        ? 'border-amber-300/70 bg-amber-50/80 text-amber-600 hover:bg-amber-100/80 dark:border-amber-400/30 dark:bg-amber-500/15 dark:text-amber-400 dark:hover:bg-amber-500/25 reader-dark:border-amber-400/30 reader-dark:bg-amber-500/15 reader-dark:text-amber-400 reader-dark:hover:bg-amber-500/25'
        : 'border-slate-200/80 bg-slate-100 text-primary hover:bg-slate-200/70 dark:border-white/10 dark:bg-white/10 dark:text-blue-300 dark:hover:bg-white/15 reader-dark:border-white/10 reader-dark:bg-white/10 reader-dark:text-blue-300 reader-dark:hover:bg-white/15'
      : missing
        ? 'text-amber-600 hover:bg-amber-500/10 dark:text-amber-400 dark:hover:bg-amber-400/15 reader-dark:text-amber-400 reader-dark:hover:bg-amber-400/15'
        : 'text-primary hover:bg-primary-fill/10 dark:text-blue-300 dark:hover:bg-primary-fill/25 reader-dark:text-blue-300 reader-dark:hover:bg-primary-fill/25'
  const boxCls =
    variant === 'pill'
      ? 'rounded-md border px-1.5 py-0.5 leading-none'
      : 'rounded px-1 -my-0.5 py-0.5'
  // 可交互判定：显式点击处理器，或可点击的非缺失 chip（正文行内 chip 的点击
  // 走编辑器容器委托监听，不经 props）；缺失态不可打开，不展示手型光标
  const interactive = Boolean(onClick || onAuxClick) || !missing
  const cls = `mx-0.5 inline-flex items-center gap-1 ${boxCls} align-baseline font-normal select-none ${interactive ? 'cursor-pointer' : 'cursor-default'} transition-colors ${colorCls} ${className}`
  const inner = (
    <>
      {icon}
      {label !== undefined && (
        <span className="truncate max-w-52">{label}</span>
      )}
      {children}
    </>
  )
  // 传入点击处理器时渲染为 button（侧栏/卡片流），否则保持 span（编辑器正文行内）
  if (onClick || onAuxClick) {
    return (
      <button type="button" className={cls} title={title} onClick={onClick} onAuxClick={onAuxClick}>
        {inner}
      </button>
    )
  }
  return (
    <span className={cls} title={title}>
      {inner}
    </span>
  )
}

/** 缺失目标的占位图标：小琥珀圆点。 */
export function FileChipMissingIcon({ className = '' }: { className?: string }): JSX.Element {
  return (
    <span
      className={`inline-block w-[0.42em] h-[0.42em] rounded-full bg-amber-500/80 shrink-0 ${className}`}
      aria-hidden="true"
    />
  )
}
