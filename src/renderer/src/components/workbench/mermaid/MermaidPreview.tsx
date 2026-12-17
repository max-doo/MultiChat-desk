import { useEffect, useRef, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import {
  extractMermaidErrorMessage,
  getCachedMermaidSvg,
  normalizeMermaidSource,
  renderMermaidSvg,
  type MermaidTheme
} from './mermaidRenderer'

interface MermaidPreviewProps {
  code: string
  theme: MermaidTheme
  isStreaming?: boolean
  debounceMs?: number
  className?: string
  clickAction?: 'single' | 'double'
  onSvgChange?: (svg: string | null) => void
  onOpenLightbox?: (svg: string) => void
  onShowCode?: () => void
}

/**
 * 共享 Mermaid 渲染视口（编辑器预览 & Agent 回复共用）。
 *
 * 特性：
 * - 从缓存同步初始化 SVG，模式切换零闪烁；
 * - 预览渲染失败直接清空旧图并展示明确报错，附带「切换到源码」入口；
 * - 流式输出兼容：isStreaming 为 true 且尚无有效 SVG 时遇到未闭合语法显示平静加载态而非报错；
 * - 内联 SVG 按自然像素宽高渲染，窄图居中、宽横向图保持可读比例并支持横向滚动。
 */
export function MermaidPreview({
  code,
  theme,
  isStreaming = false,
  debounceMs = 220,
  className = '',
  clickAction = 'double',
  onSvgChange,
  onOpenLightbox,
  onShowCode
}: MermaidPreviewProps): JSX.Element {
  const normalized = normalizeMermaidSource(code)
  const [svg, setSvg] = useState<string | null>(() => getCachedMermaidSvg(normalized, theme))
  const [error, setError] = useState<string | null>(null)
  const [rendering, setRendering] = useState<boolean>(
    () => Boolean(normalized) && getCachedMermaidSvg(normalized, theme) === null
  )
  const hasMountedRef = useRef(false)
  const prevThemeRef = useRef(theme)
  const onSvgChangeRef = useRef(onSvgChange)
  onSvgChangeRef.current = onSvgChange

  useEffect(() => {
    onSvgChangeRef.current?.(svg)
  }, [svg])

  useEffect(() => {
    if (!normalized) {
      setSvg(null)
      setError(null)
      setRendering(false)
      return
    }

    const cached = getCachedMermaidSvg(normalized, theme)
    if (cached !== null) {
      setSvg(cached)
      setError(null)
      setRendering(false)
      return
    }

    let cancelled = false
    const isInitialMount = !hasMountedRef.current
    const isThemeSwitch = prevThemeRef.current !== theme
    hasMountedRef.current = true
    prevThemeRef.current = theme
    const delay = (isInitialMount || isThemeSwitch) && !isStreaming ? 0 : debounceMs
    setRendering(true)

    const timer = setTimeout(() => {
      void renderMermaidSvg(normalized, theme)
        .then((nextSvg) => {
          if (cancelled) return
          setSvg(nextSvg)
          setError(null)
          setRendering(false)
        })
        .catch((err) => {
          if (cancelled) return
          if (!isStreaming) {
            setSvg(null)
          }
          setError(extractMermaidErrorMessage(err))
          setRendering(false)
        })
    }, delay)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [normalized, theme, isStreaming, debounceMs])

  if (!normalized) {
    return (
      <div className={`flex items-center justify-center gap-2 py-6 px-4 text-caption text-text-secondary select-none ${className}`}>
        <span>Mermaid 代码为空</span>
        {onShowCode && (
          <button
            type="button"
            onClick={onShowCode}
            className="text-caption text-primary hover:underline underline-offset-2"
          >
            编辑源码
          </button>
        )}
      </div>
    )
  }

  // 流式输出中尚未完成图表语法：优先展示平静等待态，避免反复闪烁报错
  if (isStreaming && !svg) {
    return (
      <div className={`flex items-center justify-center gap-2 py-6 px-4 text-caption text-text-secondary select-none ${className}`}>
        <AppIcon name="progress_activity" size={14} className="animate-spin shrink-0" />
        <span>正在生成 Mermaid 图表...</span>
      </div>
    )
  }

  if (error && !isStreaming) {
    return (
      <div className={`p-3 ${className}`}>
        <div className="rounded-lg border border-red-200/80 bg-red-50/70 px-3 py-2 text-caption text-red-700 dark:border-red-500/25 dark:bg-red-950/30 dark:text-red-300 reader-dark:border-red-500/25 reader-dark:bg-red-950/30 reader-dark:text-red-300">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium">
              <AppIcon name="warning" size={14} className="shrink-0" />
              <span>Mermaid 语法错误，无法渲染图表</span>
            </div>
            {onShowCode && (
              <button
                type="button"
                onClick={onShowCode}
                className="text-caption underline underline-offset-2 hover:opacity-80 shrink-0"
              >
                切换到源码
              </button>
            )}
          </div>
          <pre className="mt-1.5 whitespace-pre-wrap break-words font-mono text-caption opacity-90">{error}</pre>
        </div>
      </div>
    )
  }

  if (!svg) {
    return (
      <div className={`flex items-center justify-center gap-2 py-6 px-4 text-caption text-text-secondary select-none ${className}`}>
        {rendering && <AppIcon name="progress_activity" size={14} className="animate-spin shrink-0" />}
        <span>正在渲染图表...</span>
      </div>
    )
  }

  const isSingleClickZoom = clickAction === 'single' && Boolean(onOpenLightbox)
  const cursorClass = isSingleClickZoom ? 'cursor-zoom-in' : 'cursor-default'
  const stageTitle = onOpenLightbox
    ? clickAction === 'single'
      ? '点击放大查看'
      : '单击选中，双击或按空格放大查看'
    : undefined

  return (
    <div
      className={`mc-mermaid-svg [&_svg]:block [&_svg]:mx-auto [&_svg]:max-w-none overflow-x-auto px-4 py-3 select-none ${cursorClass} ${className}`}
      title={stageTitle}
      onClick={() => {
        if (!isSingleClickZoom || !onOpenLightbox) return
        if (window.getSelection()?.toString().trim()) return
        onOpenLightbox(svg)
      }}
      onDoubleClick={(event) => {
        if (clickAction !== 'double' || !onOpenLightbox) return
        event.preventDefault()
        event.stopPropagation()
        onOpenLightbox(svg)
      }}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}
