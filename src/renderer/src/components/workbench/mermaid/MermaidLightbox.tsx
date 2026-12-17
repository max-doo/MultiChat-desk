import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type WheelEvent } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon } from '../../icons/AppIcon'
import { useOverlayReaderScopeAttributes } from '../markdown/darkCanvasContext'
import {
  computeLightboxInitialScale,
  extractMermaidSvgDimensions,
  type MermaidTheme
} from './mermaidRenderer'

interface MermaidLightboxProps {
  open: boolean
  svg: string | null
  source: string
  theme: MermaidTheme
  onClose: () => void
}

const MIN_SCALE = 0.25
const MAX_SCALE = 4.0
const ZOOM_STEP = 1.2

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value))
}

/**
 * Mermaid 图表全屏查看器（Lightbox）：
 * 按 SVG 真实像素宽高与视口计算初始适配缩放，支持滚轮缩放、拖拽平移、双击切换缩放、复制源码与导出 SVG。
 */
export function MermaidLightbox({
  open,
  svg,
  source,
  theme,
  onClose
}: MermaidLightboxProps): JSX.Element | null {
  const readerScopeAttributes = useOverlayReaderScopeAttributes(theme)
  const initialScale = useMemo(() => {
    if (!open || !svg || typeof window === 'undefined') return 1
    const dims = extractMermaidSvgDimensions(svg)
    if (!dims) return 1
    return computeLightboxInitialScale(dims.width, dims.height, window.innerWidth, window.innerHeight)
  }, [open, svg])

  const [scale, setScale] = useState(initialScale)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [isDragging, setIsDragging] = useState(false)
  const [copied, setCopied] = useState(false)

  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)
  const movedRef = useRef(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const resetView = useCallback(() => {
    setScale(initialScale)
    setPan({ x: 0, y: 0 })
  }, [initialScale])

  useEffect(() => {
    if (!open) return
    resetView()
    setCopied(false)
  }, [open, svg, resetView])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      } else if (event.key === '0' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        resetView()
      }
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [open, onClose, resetView])

  const handleWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    event.preventDefault()
    const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP
    setScale((prev) => clampScale(prev * factor))
  }, [])

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      dragStartRef.current = {
        x: event.clientX,
        y: event.clientY,
        panX: pan.x,
        panY: pan.y
      }
      movedRef.current = false
      setIsDragging(true)
    },
    [pan.x, pan.y]
  )

  const handlePointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current
    if (!start) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      movedRef.current = true
    }
    setPan({ x: start.panX + dx, y: start.panY + dy })
  }, [])

  const handlePointerUp = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (dragStartRef.current) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId)
      } catch {
        // ignore if capture already released
      }
    }
    dragStartRef.current = null
    setIsDragging(false)
  }, [])

  const handleToggleZoom = useCallback(() => {
    setScale((prev) => (Math.abs(prev - initialScale) < 0.05 ? clampScale(initialScale * 1.8) : initialScale))
    setPan({ x: 0, y: 0 })
  }, [initialScale])

  const handleCopySource = useCallback(() => {
    navigator.clipboard
      .writeText(source)
      .then(() => {
        setCopied(true)
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
        copyTimerRef.current = setTimeout(() => setCopied(false), 1500)
      })
      .catch(() => undefined)
  }, [source])

  const handleDownloadSvg = useCallback(() => {
    if (!svg) return
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'mermaid-diagram.svg'
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }, [svg])

  if (!open || !svg) return null

  return createPortal(
    <div
    {...readerScopeAttributes}
    className="fixed inset-0 z-modal flex items-center justify-center bg-overlay-scrim select-none no-drag"
      onClick={(event) => {
        if (event.target === event.currentTarget && !movedRef.current) {
          onClose()
        }
      }}
      onWheel={handleWheel}
    >
      {/* 右上角关闭按钮 */}
      <button
        type="button"
        onClick={onClose}
        title="关闭 (Esc)"
        aria-label="关闭大图"
        className="fixed top-4 right-4 z-10 w-9 h-9 flex items-center justify-center rounded-full bg-overlay-control text-overlay-fg hover:bg-overlay-control-hover hover:text-overlay-fg-strong transition-colors"
      >
        <AppIcon name="close" size={20} />
      </button>

      {/* 可拖拽缩放画布 */}
      <div
        className={`w-full h-full flex items-center justify-center overflow-hidden ${
          isDragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={(event) => {
          event.stopPropagation()
          handleToggleZoom()
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget && !movedRef.current) {
            onClose()
          }
        }}
      >
        <div
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
            transformOrigin: 'center center'
          }}
          className="reader-canvas-surface inline-block rounded-xl p-6 shadow-2xl transition-transform duration-75 border border-border-subtle"
          onClick={(event) => event.stopPropagation()}
        >
          <div
            className="mc-mermaid-svg [&_svg]:block [&_svg]:max-w-none select-none"
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </div>
      </div>

      {/* 底部居中悬浮胶囊工具栏 */}
      <div
        data-reader-toolbar="dark"
        className="fixed bottom-5 left-1/2 -translate-x-1/2 z-10 flex items-center gap-1 rounded-full bg-surface-elevated/90 px-3 py-1.5 text-fg-primary shadow-float border border-border-subtle"
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => setScale((prev) => clampScale(prev / ZOOM_STEP))}
          title="缩小"
          aria-label="缩小"
          className="w-7 h-7 flex items-center justify-center rounded-full text-fg-secondary hover:bg-surface-hover hover:text-fg-primary transition-colors"
        >
          <AppIcon name="zoom_out" size={16} />
        </button>
        <span className="min-w-[44px] text-center text-label tabular-nums text-fg-secondary">
          {Math.round(scale * 100)}%
        </span>
        <button
          type="button"
          onClick={() => setScale((prev) => clampScale(prev * ZOOM_STEP))}
          title="放大"
          aria-label="放大"
          className="w-7 h-7 flex items-center justify-center rounded-full text-fg-secondary hover:bg-surface-hover hover:text-fg-primary transition-colors"
        >
          <AppIcon name="zoom_in" size={16} />
        </button>
        <button
          type="button"
          onClick={resetView}
          title="重置视图 (100%)"
          aria-label="重置视图"
          className="w-7 h-7 flex items-center justify-center rounded-full text-fg-secondary hover:bg-surface-hover hover:text-fg-primary transition-colors"
        >
          <AppIcon name="restart_alt" size={16} />
        </button>

        <div className="mx-1 h-4 w-px bg-surface-active" />

        <button
          type="button"
          onClick={handleCopySource}
          title="复制 Mermaid 源码"
          className="flex items-center gap-1.5 px-2.5 h-7 rounded-full text-label text-fg-secondary hover:bg-surface-hover hover:text-fg-primary transition-colors"
        >
          <AppIcon name={copied ? 'check' : 'content_copy'} size={14} className={copied ? 'text-success' : ''} />
          <span>{copied ? '已复制' : '复制源码'}</span>
        </button>
        <button
          type="button"
          onClick={handleDownloadSvg}
          title="导出 SVG 文件"
          className="flex items-center gap-1.5 px-2.5 h-7 rounded-full text-label text-fg-secondary hover:bg-surface-hover hover:text-fg-primary transition-colors"
        >
          <AppIcon name="download" size={14} />
          <span>导出 SVG</span>
        </button>
      </div>
    </div>,
    document.body
  )
}
