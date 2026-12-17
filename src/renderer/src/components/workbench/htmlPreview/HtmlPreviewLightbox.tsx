import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon } from '../../icons/AppIcon'
import { useOverlayReaderScopeAttributes } from '../markdown/darkCanvasContext'
import {
  buildHtmlPreviewDocument,
  buildWorkbenchHtmlEmbedUrl,
  HTML_PREVIEW_SANDBOX,
  normalizeHtmlSource,
  type HtmlPreviewTheme
} from './htmlPreviewUtils'

interface HtmlPreviewLightboxProps {
  open: boolean
  source?: string
  fileUrl?: string
  title?: string
  version?: number | string
  theme: HtmlPreviewTheme
  onClose: () => void
  onOpenFile?: () => void
}

/**
 * HTML 预览全屏查看器（Lightbox）：
 * 使用独立的大尺寸居中弹窗承载可交互沙盒 iframe，支持刷新运行、复制源码与导出 .html 文件。
 */
export function HtmlPreviewLightbox({
  open,
  source = '',
  fileUrl,
  title,
  version,
  theme,
  onClose,
  onOpenFile
}: HtmlPreviewLightboxProps): JSX.Element | null {
  const readerScopeAttributes = useOverlayReaderScopeAttributes(theme)
  const reactId = useId()
  const frameId = useMemo(() => `mc-html-lightbox-${reactId}`, [reactId])
  const [reloadNonce, setReloadNonce] = useState(0)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const normalized = normalizeHtmlSource(source)
  const hasSource = normalized.length > 0

  useEffect(() => {
    if (!open) return
    setCopied(false)
  }, [open, source, fileUrl])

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
      }
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [open, onClose])

  const handleCopySource = useCallback(() => {
    if (!source) return
    navigator.clipboard
      .writeText(source)
      .then(() => {
        setCopied(true)
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
        copyTimerRef.current = setTimeout(() => setCopied(false), 1500)
      })
      .catch(() => undefined)
  }, [source])

  const handleDownloadHtml = useCallback(() => {
    const content = normalized || source
    if (!content) return
    const blob = new Blob([content], { type: 'text/html;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'preview.html'
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }, [normalized, source])

  const embedUrl = useMemo(() => {
    if (!open || !fileUrl) return ''
    return buildWorkbenchHtmlEmbedUrl(fileUrl, {
      frameId,
      autoResize: false,
      version: `${version ?? ''}-${reloadNonce}`
    })
  }, [open, fileUrl, frameId, version, reloadNonce])

  const srcDoc = useMemo(() => {
    if (!open || fileUrl || !normalized) return ''
    return buildHtmlPreviewDocument(normalized, {
      frameId,
      theme,
      autoResize: false
    })
  }, [open, fileUrl, normalized, frameId, theme])

  if (!open || (!fileUrl && !hasSource)) return null

  const isDark = theme === 'dark'

  return createPortal(
    <div
      {...readerScopeAttributes}
      className="fixed inset-0 z-modal flex items-center justify-center bg-black/75 p-4 select-none no-drag"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        className={`w-[min(1200px,92vw)] h-[min(860px,88vh)] rounded-2xl overflow-hidden flex flex-col shadow-2xl border ${
          isDark
            ? 'bg-neutral-900 border-white/10 text-neutral-100'
            : 'bg-white border-neutral-200 text-neutral-900'
        }`}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className={`h-11 px-4 flex items-center justify-between border-b shrink-0 ${
            isDark ? 'border-white/10 bg-neutral-800/80' : 'border-neutral-200 bg-neutral-50'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <AppIcon name="web_asset" size={16} className="text-text-secondary shrink-0" />
            <span className="text-body font-medium truncate">{title || 'HTML 预览'}</span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onOpenFile && (
              <button
                type="button"
                onClick={() => {
                  onClose()
                  onOpenFile()
                }}
                title="在工作台中打开原文件"
                className="flex items-center gap-1.5 px-2.5 h-7 rounded-lg text-label text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10 transition-colors"
              >
                <AppIcon name="arrow_outward" size={14} />
                <span>打开原文件</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              title="重新运行预览"
              className="flex items-center gap-1.5 px-2.5 h-7 rounded-lg text-label text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10 transition-colors"
            >
              <AppIcon name="refresh" size={14} />
              <span>刷新</span>
            </button>
            {hasSource && (
              <>
                <button
                  type="button"
                  onClick={handleCopySource}
                  title="复制 HTML 源码"
                  className="flex items-center gap-1.5 px-2.5 h-7 rounded-lg text-label text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10 transition-colors"
                >
                  <AppIcon name={copied ? 'check' : 'content_copy'} size={14} className={copied ? 'text-emerald-500' : ''} />
                  <span>{copied ? '已复制' : '复制源码'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadHtml}
                  title="导出 HTML 文件"
                  className="flex items-center gap-1.5 px-2.5 h-7 rounded-lg text-label text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10 transition-colors"
                >
                  <AppIcon name="download" size={14} />
                  <span>导出 HTML</span>
                </button>
              </>
            )}
            <div className={`mx-1 h-4 w-px ${isDark ? 'bg-white/10' : 'bg-black/10'}`} />
            <button
              type="button"
              onClick={onClose}
              title="关闭 (Esc)"
              aria-label="关闭全屏预览"
              className="w-7 h-7 flex items-center justify-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10 transition-colors"
            >
              <AppIcon name="close" size={16} />
            </button>
          </div>
        </div>

        <iframe
          key={`${reloadNonce}-${version ?? ''}`}
          title="HTML 全屏预览"
          sandbox={HTML_PREVIEW_SANDBOX}
          src={fileUrl ? embedUrl : undefined}
          srcDoc={fileUrl ? undefined : srcDoc}
          className="w-full flex-1 border-0 bg-transparent"
        />
      </div>
    </div>,
    document.body
  )
}
