import type { ReactNode } from 'react'
import { AppIcon } from '../icons/AppIcon'

interface PreviewHeaderProps {
  left: ReactNode
  right?: ReactNode
  theme?: 'light' | 'dark'
  compact?: boolean
}

/** 预览视图顶部工具栏骨架。颜色由最近的主题边界解析，`theme` 只声明该边界的语义。 */
export function PreviewHeader({
  left,
  right,
  theme = 'light',
  compact = false
}: PreviewHeaderProps): JSX.Element {
  return (
    <div
      className={`${compact ? 'h-10' : 'h-12'} px-3 bg-surface-elevated/95 backdrop-blur-md border-b border-border-subtle flex items-center justify-between gap-2 shrink-0 select-none text-body text-fg-primary`}
      data-reader-toolbar={theme}
    >
      <div className="flex items-center gap-2 truncate">{left}</div>
      {right && (
        <div className="flex items-center shrink-0 gap-1.5 text-fg-muted">
          {right}
        </div>
      )}
    </div>
  )
}

interface PreviewZoomControlsProps {
  zoom: number
  minZoom: number
  maxZoom: number
  onZoomOut: () => void
  onZoomIn: () => void
  onReset: () => void
  zoomOutTitle?: string
  zoomInTitle?: string
  resetTitle?: string
}

/** PDF / Word / 图片 / HTML 渲染共用的缩放步进与复位控件组。 */
export function PreviewZoomControls({
  zoom,
  minZoom,
  maxZoom,
  onZoomOut,
  onZoomIn,
  onReset,
  zoomOutTitle = '缩小',
  zoomInTitle = '放大',
  resetTitle = '恢复到 100%'
}: PreviewZoomControlsProps): JSX.Element {
  const btnClass =
    'w-7 h-7 flex items-center justify-center rounded-md text-fg-secondary hover:bg-surface-hover hover:text-fg-primary transition-colors disabled:opacity-40 disabled:hover:bg-transparent'
  const labelClass =
    'min-w-[46px] h-7 px-1 rounded-md text-label font-medium tabular-nums text-fg-secondary hover:bg-surface-hover hover:text-fg-primary transition-colors'

  return (
    <div className="flex items-center gap-0.5 rounded-md">
      <button
        type="button"
        onClick={onZoomOut}
        disabled={zoom <= minZoom}
        className={btnClass}
        title={zoomOutTitle}
      >
        <AppIcon name="zoom_out" size={19} />
      </button>
      <button
        type="button"
        onClick={onReset}
        className={labelClass}
        title={resetTitle}
      >
        {Math.round(zoom * 100)}%
      </button>
      <button
        type="button"
        onClick={onZoomIn}
        disabled={zoom >= maxZoom}
        className={btnClass}
        title={zoomInTitle}
      >
        <AppIcon name="zoom_in" size={19} />
      </button>
    </div>
  )
}

interface PreviewFallbackStateProps {
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  actionLabel?: string
  onAction?: () => void
  actionIcon?: string
  framed?: boolean
}

/** 预览超限 / 失败 / 不支持的二进制文件共用兜底视图。 */
export function PreviewFallbackState({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  actionIcon = 'open_in_new',
  framed = false
}: PreviewFallbackStateProps): JSX.Element {
  const inner = (
    <>
      {icon}
      <h3 className="text-body-lg font-semibold mb-1 text-fg-primary">
        {title}
      </h3>
      {description && (
        <p className="text-body max-w-sm mb-6 leading-relaxed text-fg-muted">
          {description}
        </p>
      )}
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="h-9 px-4 rounded-lg bg-primary-fill text-on-fill hover:opacity-90 text-body font-medium flex items-center gap-2 shadow-sm transition-all"
        >
          <AppIcon name={actionIcon} size={19} />
          <span>{actionLabel}</span>
        </button>
      )}
    </>
  )

  if (framed) {
    return (
      <div className="flex flex-col items-center gap-3 text-fg-muted max-w-sm text-center p-6 bg-surface-panel rounded-xl shadow-lg border border-border-subtle">
        {inner}
      </div>
    )
  }

  return (
    <div className="reader-canvas-surface w-full h-full flex flex-col items-center justify-center p-8 text-center text-fg-primary select-none">
      {inner}
    </div>
  )
}

/** 预览面板右下角悬浮标签胶囊。 */
export function PreviewMetaPill({
  children,
  title,
  className = ''
}: {
  children: ReactNode
  title?: string
  className?: string
}): JSX.Element {
  return (
    <div
      className={`flex h-9 items-center gap-2 rounded-full border border-border-subtle bg-surface-panel px-2.5 text-label text-fg-muted shadow-sm backdrop-blur-md ${className}`}
      title={title}
    >
      {children}
    </div>
  )
}
