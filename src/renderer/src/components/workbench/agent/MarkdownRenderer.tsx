import { createContext, memo, useContext, useMemo, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { AppIcon } from '../../icons/AppIcon'
import { InlineFileChip, InlineFileCode } from './AttachmentChips'
import { createRehypeRestoreMath, extractMathPlaceholders } from './markdownMath'
import { AgentMermaidBlock, isMermaidLanguage, type MermaidTheme } from '../mermaid'

const REMARK_PLUGINS = [remarkGfm]
const BASE_REHYPE_PLUGINS = [rehypeRaw]
const MarkdownCwdContext = createContext<string | undefined>(undefined)
const MarkdownStreamingContext = createContext(false)
const MarkdownMermaidThemeContext = createContext<MermaidTheme>('light')

interface MarkdownRendererProps {
  content: string
  theme: MermaidTheme
  /** 会话 cwd：inline-code 检测到工作区内真实路径时 chip 化所需的解析基准。 */
  cwd?: string
  /** 流式生成中：用于对尚未闭合的 Mermaid 代码块展示平静加载态而非报错。 */
  isStreaming?: boolean
}

interface CodeBlockProps {
  language: string
  code: string
}

function CodeBlock({ language, code }: CodeBlockProps): JSX.Element {
  const [copied, setCopied] = useState(false)

  const handleCopy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // ignore
    }
  }

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-slate-200/90 bg-white shadow-sm select-text dark:border-white/10 dark:bg-gray-800/80">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-200/80 bg-slate-50/80 select-none dark:border-white/10 dark:bg-white/[0.04]">
        <div className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
          <AppIcon name="code" size={14} className="shrink-0" />
          <span className="font-mono text-caption font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {language || 'code'}
          </span>
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 text-caption text-slate-500 hover:text-slate-800 px-2 py-0.5 rounded hover:bg-slate-200/60 transition-colors dark:text-slate-400 dark:hover:text-gray-100 dark:hover:bg-white/10"
          title="复制代码"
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

      <div className="p-3 bg-slate-50/40 overflow-x-auto text-caption font-mono text-slate-800 leading-relaxed selection:bg-primary-fill/20 dark:bg-gray-900/50 dark:text-slate-200 dark:selection:bg-primary-fill/30">
        <pre className="m-0 p-0 whitespace-pre font-mono text-caption leading-relaxed">
          <code>{code}</code>
        </pre>
      </div>
    </div>
  )
}

const MarkdownCode: NonNullable<Components['code']> = ({ className, children }) => {
  const cwd = useContext(MarkdownCwdContext)
  const isStreaming = useContext(MarkdownStreamingContext)
  const theme = useContext(MarkdownMermaidThemeContext)
  const match = /language-(\w+)/.exec(className || '')
  const language = match ? match[1] : ''
  const codeText = String(children).replace(/\n$/, '')
  const isBlock = Boolean(match) || codeText.includes('\n')

  if (isBlock && isMermaidLanguage(language)) {
    return <AgentMermaidBlock code={codeText} isStreaming={isStreaming} theme={theme} />
  }

  if (isBlock) {
    return (
      <CodeBlock
        language={language}
        code={codeText}
      />
    )
  }

  return <InlineFileCode text={codeText} cwd={cwd} />
}

interface KatexMathProps {
  tex: string
  display: boolean
}

const KatexMath = memo(function KatexMath({ tex, display }: KatexMathProps): JSX.Element {
  const rendered = useMemo(() => {
    try {
      return {
        html: katex.renderToString(tex, {
          displayMode: display,
          throwOnError: false,
          strict: 'ignore',
          errorColor: '#ef4444'
        }),
        failed: false
      }
    } catch {
      return { html: '', failed: true }
    }
  }, [tex, display])

  if (rendered.failed) {
    return (
      <code className="font-mono text-caption text-rose-500 dark:text-rose-400">
        {display ? `$$${tex}$$` : `$${tex}$`}
      </code>
    )
  }

  if (display) {
    return (
      <span
        className="block my-2.5 overflow-x-auto overflow-y-hidden max-w-full [&_.katex-display]:my-0 [&_.katex-display]:py-0.5"
        dangerouslySetInnerHTML={{ __html: rendered.html }}
      />
    )
  }

  return (
    <span
      className="align-baseline"
      dangerouslySetInnerHTML={{ __html: rendered.html }}
    />
  )
})

const MARKDOWN_COMPONENTS: Components = {
  span({ node: _node, ...props }) {
    const record = props as Record<string, unknown>
    if (record['data-katex-math'] !== undefined) {
      const tex = typeof record['data-katex-tex'] === 'string' ? record['data-katex-tex'] : ''
      const display = record['data-katex-display'] === '1'
      return <KatexMath tex={tex} display={display} />
    }
    if (record['data-file-chip'] !== undefined) {
      const abs = typeof record['data-file-path'] === 'string' ? record['data-file-path'] : ''
      // 裸文本路径：无反引号原文，识别失败时按原样文本渲染
      return <InlineFileChip abs={abs} fallback={<span>{abs}</span>} />
    }
    return <span {...props} />
  },
  table({ children }) {
    return (
      <div className="my-3 overflow-hidden rounded-lg border border-slate-200/90 bg-white shadow-sm dark:border-white/10 dark:bg-gray-800/80">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-body border-collapse">
            {children}
          </table>
        </div>
      </div>
    )
  },
  thead({ children }) {
    return (
      <thead className="bg-slate-50/90 border-b border-slate-200/90 text-slate-900 font-semibold select-none dark:bg-white/[0.04] dark:border-white/10 dark:text-gray-100">
        {children}
      </thead>
    )
  },
  th({ children }) {
    return (
      <th className="px-3.5 py-2 text-caption font-semibold text-slate-900 tracking-wider uppercase border-b border-slate-200/80 dark:text-gray-100 dark:border-white/10">
        {children}
      </th>
    )
  },
  tbody({ children }) {
    return (
      <tbody className="divide-y divide-slate-100 bg-white dark:divide-white/5 dark:bg-transparent">
        {children}
      </tbody>
    )
  },
  tr({ children }) {
    return (
      <tr className="hover:bg-slate-50/60 dark:hover:bg-white/5 transition-colors">
        {children}
      </tr>
    )
  },
  td({ children }) {
    return (
      <td className="px-3.5 py-2 text-body text-slate-800 dark:text-gray-200 leading-relaxed align-top">
        {children}
      </td>
    )
  },

  code: MarkdownCode,

  pre({ children }) {
    return <>{children}</>
  },

  p({ children }) {
    return (
      <p className="mb-2.5 last:mb-0 text-body text-slate-800 dark:text-gray-200 leading-relaxed">
        {children}
      </p>
    )
  },

  h1({ children }) {
    return (
      <h1 className="mt-5 mb-2 text-title font-semibold text-slate-900 dark:text-white tracking-tight">
        {children}
      </h1>
    )
  },
  h2({ children }) {
    return (
      <h2 className="mt-4 mb-1.5 text-body-lg font-semibold text-slate-900 dark:text-white tracking-tight">
        {children}
      </h2>
    )
  },
  h3({ children }) {
    return (
      <h3 className="mt-3 mb-1 text-body font-semibold text-slate-900 dark:text-white">
        {children}
      </h3>
    )
  },

  ul({ children }) {
    return (
      <ul className="mc-md-ul my-2.5 pl-5 space-y-1.5 text-body text-slate-800 dark:text-gray-200">
        {children}
      </ul>
    )
  },
  ol({ children }) {
    return (
      <ol className="my-2.5 pl-5 list-decimal space-y-1.5 text-body text-slate-800 dark:text-gray-200 marker:text-blue-600 dark:marker:text-blue-400">
        {children}
      </ol>
    )
  },
  li({ children }) {
    return <li className="leading-relaxed pl-0.5">{children}</li>
  },

  blockquote({ children }) {
    return (
      <blockquote className="my-3 pl-3.5 py-1.5 border-l-2 border-primary/50 text-slate-600 bg-slate-50/50 rounded-r-lg text-body italic dark:text-slate-300 dark:bg-white/5">
        {children}
      </blockquote>
    )
  },

  hr() {
    return <hr className="my-4 border-slate-200/80 dark:border-white/10" />
  },

  a({ href, children }) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="text-primary hover:underline underline-offset-2 font-medium"
      >
        {children}
      </a>
    )
  }
}

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  theme,
  cwd,
  isStreaming = false
}: MarkdownRendererProps): JSX.Element {
  const prepared = useMemo(() => extractMathPlaceholders(content), [content])

  const rehypePlugins = useMemo(
    () =>
      prepared.entries.length > 0 || prepared.filePaths.length > 0
        ? [rehypeRaw, createRehypeRestoreMath(prepared.entries, prepared.filePaths, prepared.prefix)]
        : BASE_REHYPE_PLUGINS,
    [prepared]
  )

  return (
    <MarkdownCwdContext.Provider value={cwd}>
      <MarkdownStreamingContext.Provider value={isStreaming}>
        <MarkdownMermaidThemeContext.Provider value={theme}>
          <div className="text-body text-slate-800 dark:text-gray-200 leading-relaxed select-text space-y-2.5 selection:bg-primary-fill/20 dark:selection:bg-primary-fill/30">
            <ReactMarkdown
              remarkPlugins={REMARK_PLUGINS}
              rehypePlugins={rehypePlugins}
              components={MARKDOWN_COMPONENTS}
            >
              {prepared.processed}
            </ReactMarkdown>
          </div>
        </MarkdownMermaidThemeContext.Provider>
      </MarkdownStreamingContext.Provider>
    </MarkdownCwdContext.Provider>
  )
})
