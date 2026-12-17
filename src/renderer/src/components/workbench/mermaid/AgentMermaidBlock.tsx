import { useEffect, useRef, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import { MermaidLightbox } from './MermaidLightbox'
import { MermaidPreview } from './MermaidPreview'
import type { MermaidTheme } from './mermaidRenderer'

interface AgentMermaidBlockProps {
  code: string
  isStreaming?: boolean
  theme: MermaidTheme
}

/**
 * Agent 回复中的 Mermaid 图表卡片。
 * 视觉风格与 MarkdownRenderer 的 CodeBlock 保持一致，默认展示渲染后的图表并支持切换源码与全屏查看。
 */
export function AgentMermaidBlock({ code, isStreaming = false, theme }: AgentMermaidBlockProps): JSX.Element {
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
      className="my-3 overflow-hidden rounded-lg border border-border-subtle bg-surface-solid shadow-sm select-text"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-border-subtle bg-surface-subtle select-none">
        <div className="flex items-center gap-1.5 text-fg-muted">
          <span className="font-mono text-caption font-medium uppercase tracking-wider text-fg-muted">
            MERMAID
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <div
            role="tablist"
            aria-label="Mermaid 视图切换"
            className="inline-flex items-center rounded-md bg-surface-active p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={view === 'preview'}
              onClick={() => setView('preview')}
              className={`px-2 py-0.5 rounded text-caption transition-colors ${
                view === 'preview'
                  ? 'bg-surface-solid text-fg-primary font-medium shadow-sm'
                  : 'text-fg-muted hover:text-fg-primary'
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
                  ? 'bg-surface-solid text-fg-primary font-medium shadow-sm'
                  : 'text-fg-muted hover:text-fg-primary'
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
              className="flex items-center justify-center w-6 h-6 rounded text-fg-muted hover:text-fg-primary hover:bg-surface-active transition-colors"
            >
              <AppIcon name="center_focus_strong" size={14} />
            </button>
          )}

          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1 text-caption text-fg-muted hover:text-fg-primary px-2 py-0.5 rounded hover:bg-surface-active transition-colors"
            title="复制源码"
          >
            {copied ? (
              <>
                <AppIcon name="check" size={12} className="text-success" />
                <span className="text-success font-medium">已复制</span>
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
        <div className="bg-surface-solid/90">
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
        <div className="p-3 bg-surface-code overflow-x-auto text-caption font-mono text-fg-primary leading-relaxed selection:bg-primary-fill/20">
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
