import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import {
  registerHtmlPreviewSlot,
  requestHtmlPreviewSchedule,
  unregisterHtmlPreviewSlot
} from './htmlPreviewScheduler'
import {
  buildHtmlPreviewDocument,
  buildWorkbenchHtmlEmbedUrl,
  computeHtmlPreviewStageHeight,
  HTML_EMBED_AUTO_RENDER_MAX_BYTES,
  HTML_EMBED_DEFAULT_HEIGHT,
  HTML_PREVIEW_DEFAULT_HEIGHT,
  HTML_PREVIEW_SANDBOX,
  isHtmlSourceOversized,
  normalizeHtmlSource,
  type HtmlPreviewTheme
} from './htmlPreviewUtils'

interface HtmlPreviewProps {
  blockId: string
  code?: string
  fileUrl?: string
  fileSizeBytes?: number
  version?: number | string
  theme: HtmlPreviewTheme
  surfaceActive: boolean
  collapsed: boolean
  reloadNonce: number
  initialHeight: number | null
  debounceMs?: number
  onNaturalHeightChange?: (height: number | null) => void
  onShowCode?: () => void
  onOpenFile?: () => void
}

/**
 * Markdown 内嵌 HTML 预览视口（代码块 srcDoc 与外部文件 workbench-file:// 共用）：
 * - 严格沙盒隔离（sandbox="allow-scripts allow-forms"，无 allow-same-origin）；
 * - 由 htmlPreviewScheduler 集中调度视口挂载/休眠、并发上限（6）与分帧错峰（2/帧）；
 * - 休眠期间保留上次测量的容器高度，滚动零跳动。
 */
export const HtmlPreview = memo(function HtmlPreview({
  blockId,
  code,
  fileUrl,
  fileSizeBytes,
  version,
  theme,
  surfaceActive,
  collapsed,
  reloadNonce,
  initialHeight,
  debounceMs = 320,
  onNaturalHeightChange,
  onShowCode,
  onOpenFile
}: HtmlPreviewProps): JSX.Element {
  const reactId = useId()
  const frameId = useMemo(() => `mc-html-${blockId}-${reactId}`, [blockId, reactId])
  const isExternal = Boolean(fileUrl)
  const normalized = isExternal ? '' : normalizeHtmlSource(code ?? '')
  const oversized = isExternal
    ? typeof fileSizeBytes === 'number' && fileSizeBytes > HTML_EMBED_AUTO_RENDER_MAX_BYTES
    : isHtmlSourceOversized(normalized)

  const [forceRenderLarge, setForceRenderLarge] = useState(false)
  const [debouncedCode, setDebouncedCode] = useState(normalized)
  const [isMounted, setIsMounted] = useState(false)
  const [naturalHeight, setNaturalHeight] = useState<number | null>(initialHeight)

  const containerRef = useRef<HTMLDivElement | null>(null)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const hasMountedRef = useRef(false)
  const prevThemeRef = useRef(theme)
  const prevReloadRef = useRef(reloadNonce)
  const surfaceActiveRef = useRef(surfaceActive)
  const isMountedRef = useRef(isMounted)
  const onNaturalHeightChangeRef = useRef(onNaturalHeightChange)

  surfaceActiveRef.current = surfaceActive
  isMountedRef.current = isMounted
  onNaturalHeightChangeRef.current = onNaturalHeightChange

  useEffect(() => {
    if (!oversized && forceRenderLarge) {
      setForceRenderLarge(false)
    }
  }, [oversized, forceRenderLarge])

  useEffect(() => {
    onNaturalHeightChangeRef.current?.(naturalHeight)
  }, [naturalHeight])

  useEffect(() => {
    if (isExternal) return
    if (!normalized) {
      setDebouncedCode('')
      return
    }
    const isInitialMount = !hasMountedRef.current
    const isThemeSwitch = prevThemeRef.current !== theme
    const isReload = prevReloadRef.current !== reloadNonce
    hasMountedRef.current = true
    prevThemeRef.current = theme
    prevReloadRef.current = reloadNonce

    if (isInitialMount || isThemeSwitch || isReload) {
      setDebouncedCode(normalized)
      return
    }

    const timer = setTimeout(() => {
      setDebouncedCode(normalized)
    }, debounceMs)
    return () => clearTimeout(timer)
  }, [isExternal, normalized, theme, reloadNonce, debounceMs])

  const hasContent = isExternal ? Boolean(fileUrl) : Boolean(normalized)
  const canRender = hasContent && (!oversized || forceRenderLarge)

  const handleResize = useCallback((nextHeight: number) => {
    setNaturalHeight((prev) => {
      if (prev !== null && Math.abs(prev - nextHeight) <= 2) return prev
      return nextHeight
    })
  }, [])

  useEffect(() => {
    if (!canRender) {
      setIsMounted(false)
      unregisterHtmlPreviewSlot(frameId)
      return
    }

    registerHtmlPreviewSlot({
      frameId,
      getContainerEl: () => containerRef.current,
      getIframe: () => iframeRef.current,
      isSurfaceActive: () => surfaceActiveRef.current,
      isMounted: () => isMountedRef.current,
      setMounted: (next) => {
        isMountedRef.current = next
        setIsMounted(next)
      },
      onResize: handleResize
    })

    return () => {
      unregisterHtmlPreviewSlot(frameId)
    }
  }, [frameId, canRender, handleResize])

  const { height: stageHeight, frameHeight, scrollMode } = computeHtmlPreviewStageHeight(
    naturalHeight,
    collapsed,
    isExternal ? HTML_EMBED_DEFAULT_HEIGHT : HTML_PREVIEW_DEFAULT_HEIGHT
  )

  useEffect(() => {
    if (canRender) {
      requestHtmlPreviewSchedule()
    }
  }, [canRender, surfaceActive, collapsed, stageHeight])

  useEffect(() => {
    if (collapsed && containerRef.current) {
      containerRef.current.scrollTop = 0
    }
  }, [collapsed])

  const embedUrl = useMemo(() => {
    if (!isExternal || !canRender || !fileUrl) return ''
    return buildWorkbenchHtmlEmbedUrl(fileUrl, {
      frameId,
      autoResize: true,
      version: version !== undefined ? `${version}-${reloadNonce}` : reloadNonce
    })
  }, [isExternal, canRender, fileUrl, frameId, version, reloadNonce])

  const srcDoc = useMemo(() => {
    if (isExternal || !canRender || !debouncedCode) return ''
    return buildHtmlPreviewDocument(debouncedCode, {
      frameId,
      theme
    })
  }, [isExternal, canRender, debouncedCode, frameId, theme])

  if (!hasContent) {
    return (
      <div className="flex items-center justify-center gap-2 py-6 px-4 text-caption text-text-secondary select-none">
        <span>HTML 代码为空</span>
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

  if (oversized && !forceRenderLarge) {
    const rawBytes = isExternal ? fileSizeBytes ?? 0 : normalized.length
    const sizeLabel =
      rawBytes >= 1024 * 1024
        ? `${(rawBytes / (1024 * 1024)).toFixed(1)} MB`
        : `${Math.max(1, Math.round(rawBytes / 1024))} KB`
    return (
      <div className="p-3 select-none">
        <div className="rounded-lg border border-amber-200/90 bg-amber-50/70 px-3 py-2.5 text-caption text-amber-800 dark:border-amber-500/25 dark:bg-amber-950/30 dark:text-amber-200 reader-dark:border-amber-500/25 reader-dark:bg-amber-950/30 reader-dark:text-amber-200">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium">
              <AppIcon name="warning" size={14} className="shrink-0" />
              <span>HTML 内容较大（约 {sizeLabel}），已暂停自动渲染以保持编辑流畅</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setForceRenderLarge(true)}
                className="px-2 py-0.5 rounded bg-amber-600/15 hover:bg-amber-600/25 text-caption font-medium transition-colors"
              >
                仍然渲染
              </button>
              {onOpenFile && (
                <button
                  type="button"
                  onClick={onOpenFile}
                  className="text-caption underline underline-offset-2 hover:opacity-80"
                >
                  打开原文件
                </button>
              )}
              {onShowCode && (
                <button
                  type="button"
                  onClick={onShowCode}
                  className="text-caption underline underline-offset-2 hover:opacity-80"
                >
                  切换到源码
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    )
  }

  const readySource = isExternal ? Boolean(embedUrl) : Boolean(srcDoc)
  const isOuterScroll = isMounted && readySource && scrollMode === 'outer'

  return (
    <div
      ref={containerRef}
      className={`mc-html-stage-viewport${isOuterScroll ? ' mc-html-stage-scrollable' : ''}`}
      style={isOuterScroll ? undefined : { height: stageHeight }}
    >
      {isMounted && readySource ? (
        <iframe
          ref={iframeRef}
          key={`${reloadNonce}-${version ?? ''}`}
          title="HTML 预览"
          sandbox={HTML_PREVIEW_SANDBOX}
          src={isExternal ? embedUrl : undefined}
          srcDoc={isExternal ? undefined : srcDoc}
          className="mc-html-iframe"
          style={{ height: frameHeight }}
        />
      ) : (
        <div className="mc-html-placeholder" style={{ height: stageHeight }}>
          <AppIcon name="web_asset" size={14} className="shrink-0 opacity-70" />
          <span>HTML 预览（进入视口自动加载）</span>
        </div>
      )}
    </div>
  )
})
