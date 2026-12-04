import { useEffect, useRef, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import { MermaidLightbox } from './MermaidLightbox'
import { MermaidPreview } from './MermaidPreview'
import type { MermaidTheme } from './mermaidRenderer'

interface AgentMermaidBlockProps {
  code: string
  isStreaming?: boolean
}

function detectDarkSurface(el: HTMLElement | null): boolean {
  if (!el) return false
  return el.closest('.dark, [data-reader-theme="dark"]') !== null
}

function useIsDarkSurface(containerRef: React.RefObject<HTMLDivElement | null>): MermaidTheme {
  const [isDark, setIsDark] = useState(false)

  useEffect(() => {
    const update = (): void => {
      setIsDark(detectDarkSurface(containerRef.current))
    }
    update()

    if (typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-reader-theme']
    })
    return () => observer.disconnect()
  }, [containerRef])

  return isDark ? 'dark' : 'light'
}

/**
 * Agent 回复中的 Mermaid 图表卡片。
 * 视觉风格与 MarkdownRenderer 的 CodeBlock 保持一致，默认展示渲染后的图表并支持切换源码与全屏查看。
 */
export function AgentMermaidBlock({ code, isStreaming = false }: AgentMermaidBlockProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const theme = useIsDarkSurface(containerRef)
  const [view, setView] = useState<'preview' | 'code'>('preview')
  const [renderedSvg, setRenderedSvg] = useState<string | null>(null)
  const [lightboxSvg, setLightboxSvg] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const handleCopy = (): void => {
    navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true)
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
        copyTimerRef.current = setTimeout(() => setCopied(false), 2000)
      })
      .catch(() => undefined)
  }

  return (
    <div
      ref={containerRef}
      className="my-3 overflow-hidden rounded-lg border border-slate-200/90 bg-white shadow-sm select-text dark:border-white/15 dark:bg-neutral-900/90"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-slate-200/80 bg-slate-50/80 select-none dark:border-white/10 dark:bg-white/[0.04]">
        <div className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
          <span className="font-mono text-caption font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            MERMAID
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <div
            role="tablist"
            aria-label="Mermaid 视图切换"
            className="inline-flex items-center rounded-md bg-slate-200/60 p-0.5 dark:bg-white/10"
          >
            <button
              type="button"
              role="tab"
              aria-selected={view === 'preview'}
              onClick={() => setView('preview')}
              className={`px-2 py-0.5 rounded text-caption transition-colors ${
                view === 'preview'
                  ? 'bg-white text-slate-900 font-medium shadow-sm dark:bg-neutral-700 dark:text-white'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-gray-200'
              }`}
            >
              图表
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'code'}
              onClick={() => setView('code')}
              className={`px-2 py-0.5 rounded text-caption transition-colors ${
                view === 'code'
                  ? 'bg-white text-slate-900 font-medium shadow-sm dark:bg-neutral-700 dark:text-white'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-gray-200'
              }`}
            >
              源码
            </button>
          </div>

          {renderedSvg && (
            <button
              type="button"
              onClick={() => setLightboxSvg(renderedSvg)}
              title="放大查看"
              aria-label="放大查看 Mermaid 图表"
              className="flex items-center justify-center w-6 h-6 rounded text-slate-500 hover:text-slate-800 hover:bg-slate-200/60 transition-colors dark:text-slate-400 dark:hover:text-gray-100 dark:hover:bg-white/10"
            >
              <AppIcon name="center_focus_strong" size={14} />
            </button>
          )}

          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1 text-caption text-slate-500 hover:text-slate-800 px-2 py-0.5 rounded hover:bg-slate-200/60 transition-colors dark:text-slate-400 dark:hover:text-gray-100 dark:hover:bg-white/10"
            title="复制源码"
          >
            {copied ? (
              <>
                <AppIcon name="check" size={12} className="text-emerald-600 dark:text-emerald-400" />
                <span className="text-emerald-600 dark:text-emerald-400 font-medium">已复制</span>
              </>
            ) : (
              <>
                <AppIcon name="content_copy" size={12} />
                <span>复制</span>
              </>
            )}
          </button>
        </div>
      </div>

      {view === 'preview' ? (
        <div className="bg-white dark:bg-neutral-900/90">
          <MermaidPreview
            code={code}
            theme={theme}
            isStreaming={isStreaming}
            clickAction="single"
            onSvgChange={setRenderedSvg}
            onOpenLightbox={setLightboxSvg}
            onShowCode={() => setView('code')}
          />
        </div>
      ) : (
        <div className="p-3 bg-slate-50/40 overflow-x-auto text-caption font-mono text-slate-800 leading-relaxed selection:bg-primary/20 dark:bg-gray-900/50 dark:text-slate-200 dark:selection:bg-primary/30">
          <pre className="m-0 p-0 whitespace-pre font-mono text-caption leading-relaxed">
            <code>{code}</code>
          </pre>
        </div>
      )}

      <MermaidLightbox
        open={lightboxSvg !== null}
        svg={lightboxSvg}
        source={code}
        theme={theme}
        onClose={() => setLightboxSvg(null)}
      />
    </div>
  )
}
