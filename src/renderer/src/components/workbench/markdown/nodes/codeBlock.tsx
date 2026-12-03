/**
 * codeBlock 的生产环境 React 渲染（frame chrome 方案）。
 *
 * 装配特殊性：codeBlock 不是契约命名表块——它是 irBlockNote.ts 扩展件里的
 * 默认块 override（propSchema 冻结为 language/meta/fence，harness 用 vanilla stub）。
 * 生产 schema 在 MarkdownEditor.tsx 装配期以本文件的 React spec 按同键名覆盖渲染层，
 * 文档 JSON 形态两侧一致（与 freeze 表块的 harness/生产分工同一模式）。
 *
 * 结构决策：
 * - header（语言标签 + 折叠开关 + 复制按钮）走 renderFrame 的 chrome——
 *   chrome 在文档内容之外，PM parse/selection/undo 不感知，天然绕开
 *   「插件 update 链路写编辑器 DOM 自激死循环」的冻结禁区；
 * - 行号槽由 React 渲染（body 内的 flex 列）：原 data-gutter 伪元素方案在 React
 *   frame 下失效——node decoration 落在 nodeview 包装器而非内容节点，伪元素与
 *   内容脱轨；React 重渲染随内容编辑自动刷新行数（tiptap ReactNodeView 的
 *   update 语义），无需额外同步通道；inline token 高亮仍走 decoration 管线零改动；
 * - 折叠是高度钳制模型：折叠态 clamp 到约 6 行且容器内滚动（内容始终在 DOM 中，
 *   可编辑、可滚动预览），展开态无高度限制全量显示；折叠态纯视图 useState，
 *   不进文档、不写盘、编辑过程不自动折叠（只在挂载时按行数定初始态）。
 *
 * 语言编辑语义：
 * - props.language 与围栏 info 串往返（irBlockNote 转换层已冻结），updateBlock
 *   写入后经同步链 250ms 防抖落盘；
 * - 空语言显示为 plaintext（markdown 惯例即无语言标注），选择 plaintext 清空 prop；
 * - 复制取点击时刻的最新文档内容（渲染闭包是代际快照，惰性重取规避防抖窗口期陈旧）。
 *
 * 键盘/解析契约（对齐 BN 默认 codeBlock 的冻结行为，2026-12-03 实证回归修复）：
 * 不带 keyboard/meta 的裸 override 会落进 BN 「类围栏块」通用 Enter 处理（tEnter），
 * 其块内换行逻辑对 plain-content 块是破坏性的（整块连同前后段落被转成普通文本，
 * 且事务绕过 undo 历史）。BN 默认 spec 靠 keyboardShortcuts 的 Enter inputRule
 * 拦截先行处理（空行双击退出 + insertText('\n')），并配 meta.isolating:false——
 * 本 spec 用更直接的等价物：enter:'line-break'（块内换行）+ isolating:false。
 * Shift-Enter 落进默认「退出到块后新段落」语义，与 BN 默认一致。
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ReactCustomBlockFrameProps, ReactCustomBlockRenderProps } from '@blocknote/react'
import { createReactBlockSpec } from '@blocknote/react'
import { DOMParser as PmDOMParser } from '@tiptap/pm/model'
import type { BlockNoteEditor } from '@blocknote/core'
import { AppIcon } from '../../../icons/AppIcon'
import { useIsMarkdownDarkCanvas } from '../darkCanvasContext'

export const codeBlockConfig = {
  type: 'codeBlock' as const,
  propSchema: {
    language: { default: '' },
    meta: { default: '' },
    fence: { default: '' }
  },
  content: 'plain' as const
}

/** 超过该行数的代码块初始为折叠态（挂载时计算一次，编辑过程不自动折叠） */
const CODE_FOLD_THRESHOLD_LINES = 25

interface LanguageEntry {
  id: string
  label: string
  aliases: readonly string[]
}

/**
 * 语言选择器条目（与已装载的 Prism grammar 对齐）。
 * plaintext 置首——选择它即清空 language prop，序列化回无标注围栏。
 */
const LANGUAGE_ENTRIES: readonly LanguageEntry[] = [
  { id: '', label: 'plaintext', aliases: ['text', 'plain', 'txt'] },
  { id: 'javascript', label: 'JavaScript', aliases: ['js'] },
  { id: 'typescript', label: 'TypeScript', aliases: ['ts'] },
  { id: 'jsx', label: 'JSX', aliases: [] },
  { id: 'tsx', label: 'TSX', aliases: [] },
  { id: 'json', label: 'JSON', aliases: [] },
  { id: 'css', label: 'CSS', aliases: [] },
  { id: 'markup', label: 'HTML', aliases: ['html', 'xml', 'svg'] },
  { id: 'python', label: 'Python', aliases: ['py'] },
  { id: 'bash', label: 'Bash', aliases: ['sh', 'shell', 'zsh'] },
  { id: 'yaml', label: 'YAML', aliases: ['yml'] },
  { id: 'java', label: 'Java', aliases: [] },
  { id: 'c', label: 'C', aliases: [] },
  { id: 'cpp', label: 'C++', aliases: ['c++'] },
  { id: 'csharp', label: 'C#', aliases: ['cs', 'c#'] },
  { id: 'go', label: 'Go', aliases: ['golang'] },
  { id: 'rust', label: 'Rust', aliases: ['rs'] },
  { id: 'sql', label: 'SQL', aliases: [] },
  { id: 'markdown', label: 'Markdown', aliases: ['md'] }
]

function normalizeLanguageId(raw: string): string | null {
  const lowered = raw.trim().toLowerCase()
  if (!lowered) return ''
  for (const entry of LANGUAGE_ENTRIES) {
    if (!entry.id) continue
    if (entry.id === lowered || entry.aliases.includes(lowered)) return entry.id
  }
  return null
}

function languageLabel(rawLanguage: string): string {
  const normalized = normalizeLanguageId(rawLanguage)
  if (normalized === '') return 'plaintext'
  if (normalized) return LANGUAGE_ENTRIES.find((entry) => entry.id === normalized)?.label ?? rawLanguage
  // 未在支持表内的语言原文显示（保留用户标注原貌，如 dockerfile）
  return rawLanguage
}

/** plain content 的文本提取（codeBlock 在文档 JSON 里 content 为字符串或 text 分片数组） */
function plainContentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) =>
      part && typeof part === 'object' && (part as { type?: unknown }).type === 'text'
        ? String((part as { text?: unknown }).text ?? '')
        : ''
    )
    .join('')
}

function lineCountOf(text: string): number {
  if (!text) return 1
  return text.split('\n').length
}

interface LanguagePickerProps {
  anchorRect: DOMRect
  current: string
  onPick: (languageId: string) => void
  onClose: () => void
}

/**
 * 语言选择弹层（portal fixed 定位——与 CalloutTypePicker 同一交互模式：
 * 编辑器内 fixed 包含块陷阱必须 portal 到 body；外点/Esc/滚动关闭）。
 */
function CodeLanguagePicker({ anchorRect, current, onPick, onClose }: LanguagePickerProps): JSX.Element {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [query, setQuery] = useState('')
  const isDarkCanvas = useIsMarkdownDarkCanvas()

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent): void => {
      if (menuRef.current?.contains(event.target as Node)) return
      onClose()
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    const handleScroll = (): void => {
      onClose()
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    document.addEventListener('scroll', handleScroll, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
      document.removeEventListener('scroll', handleScroll, true)
    }
  }, [onClose])

  const loweredQuery = query.trim().toLowerCase()
  const filtered = loweredQuery
    ? LANGUAGE_ENTRIES.filter(
        (entry) =>
          entry.label.toLowerCase().includes(loweredQuery) ||
          entry.id.includes(loweredQuery) ||
          entry.aliases.some((alias) => alias.includes(loweredQuery))
      )
    : LANGUAGE_ENTRIES

  const width = 168
  const left = Math.min(Math.max(anchorRect.left, 8), window.innerWidth - width - 8)
  const top = anchorRect.bottom + 4

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      style={{ left, top, width }}
      className={`md-solid-menu fixed z-[95] rounded-xl p-1.5 select-none context-menu-animate ${isDarkCanvas ? 'dark' : ''}`}
      onMouseDown={(event) => event.preventDefault()}
    >
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="筛选语言"
        className="w-full px-2 py-1 mb-1 rounded-lg text-label bg-black/[0.04] dark:bg-white/[0.08] outline-none text-text-primary placeholder:text-text-secondary"
      />
      <div className="max-h-56 overflow-y-auto">
        {filtered.map((entry) => {
          const active = normalizeLanguageId(current) === entry.id
          return (
            <button
              key={entry.id || 'plaintext'}
              type="button"
              role="menuitem"
              onClick={() => onPick(entry.id)}
              className={`w-full flex items-center gap-2 px-2.5 py-1 rounded-lg text-left transition-colors ${
                active
                  ? 'bg-primary/10 text-primary'
                  : 'text-text-primary hover:bg-black/5 dark:hover:bg-white/10'
              }`}
            >
              <span className={`flex-1 text-label ${active ? 'font-medium' : ''}`}>{entry.label}</span>
            </button>
          )
        })}
        {filtered.length === 0 && (
          <div className="px-2.5 py-1.5 text-label text-text-secondary">无匹配语言</div>
        )}
      </div>
    </div>,
    document.body
  )
}

/** 内容渲染：plain 内容的可编辑挂载点（pre 语义，与 vanilla override 同形） */
function CodeBlockRender(props: ReactCustomBlockRenderProps<typeof codeBlockConfig>): JSX.Element {
  return <pre ref={props.contentRef} className="mc-codeblock-pre" />
}

function CodeBlockFrame(props: ReactCustomBlockFrameProps<typeof codeBlockConfig>): JSX.Element {
  const rawLanguage = String(props.block.props.language ?? '')
  const codeText = plainContentText(props.block.content)
  const lineCount = lineCountOf(codeText)
  const foldable = lineCount > CODE_FOLD_THRESHOLD_LINES
  // 挂载时按行数定初始折叠态；编辑过程不自动折叠（输入行数增长不打断打字）
  const [collapsed, setCollapsed] = useState(() => lineCount > CODE_FOLD_THRESHOLD_LINES)
  const [pickerAnchor, setPickerAnchor] = useState<DOMRect | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const langButtonRef = useRef<HTMLButtonElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  // 只读态（写租约被夺/系统文件保护）下禁用语言编辑——updateBlock 的程序化
  // 写入在只读下仍会修改文档（同步链照走），产生无法落盘的隐性脏改；
  // 折叠与复制是纯视图/剪贴板行为，不受影响。
  const editable = props.editor.isEditable

  // 进入折叠态时容器内滚动复位到顶部——保留展开中途的 scrollTop 会让折叠
  // 视图落在内容中段，视觉上像「开头被吃掉」，与折叠的预览语义不符
  useEffect(() => {
    if (collapsed && bodyRef.current) {
      bodyRef.current.scrollTop = 0
    }
  }, [collapsed])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const handleCopy = (): void => {
    // 惰性重取点击时刻的最新内容——渲染闭包是代际快照，防抖窗口内编辑可能未反映
    const liveBlock = props.editor.document.find(
      (candidate) => candidate.id === props.block.id
    ) as { content?: unknown } | undefined
    const text = liveBlock ? plainContentText(liveBlock.content) : codeText
    navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true)
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
        copyTimerRef.current = setTimeout(() => setCopied(false), 1200)
      })
      .catch(() => undefined)
  }

  // 行号逐行成列（white-space: pre 渲染换行；与内容同字号行高，
  // 行对齐由与内容同值的 padding-top 保证）
  const gutterLines = Array.from({ length: lineCount }, (_, index) => index + 1).join('\n')

  return (
    <div
      className={`mc-codeblock${collapsed ? ' mc-codeblock-collapsed' : ''}`}
      data-foldable={foldable ? 'true' : 'false'}
    >
      <div className="mc-codeblock-header" contentEditable={false}>
        <button
          ref={langButtonRef}
          type="button"
          className="mc-codeblock-lang"
          title="切换语言"
          disabled={!editable}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (!editable) return
            if (pickerAnchor) {
              setPickerAnchor(null)
              return
            }
            const rect = langButtonRef.current?.getBoundingClientRect()
            if (rect) setPickerAnchor(rect)
          }}
        >
          {languageLabel(rawLanguage)}
        </button>
        <span className="mc-codeblock-header-spacer" />
        {foldable && (
          <button
            type="button"
            className={`mc-codeblock-fold${collapsed ? ' mc-codeblock-fold-collapsed' : ''}`}
            title={collapsed ? '展开代码' : '折叠代码'}
            aria-label={collapsed ? '展开代码' : '折叠代码'}
            aria-expanded={!collapsed}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setCollapsed((prev) => !prev)}
          >
            <AppIcon name="arrow_drop_down" size={16} />
          </button>
        )}
        <button
          type="button"
          className="mc-codeblock-copy"
          title="复制代码"
          aria-label="复制代码"
          onMouseDown={(event) => event.preventDefault()}
          onClick={handleCopy}
        >
          <AppIcon name={copied ? 'check' : 'content_copy'} size={14} />
        </button>
      </div>
      {/*
        slotRef 是 BN 内容与子块的挂载点（frame slot 语义）。
        折叠不卸载而是 clamp max-height——内容始终在 DOM 中可编辑，
        折叠态支持容器内滚动（用户契约）；展开态无高度限制。
        行号槽与内容同处一个纵向滚动容器，随内容同步滚动。
      */}
      <div ref={bodyRef} className="mc-codeblock-body">
        <div className="mc-codeblock-gutter" aria-hidden>
          {gutterLines}
        </div>
        <div ref={props.slotRef} className="mc-codeblock-slot" />
      </div>
      {pickerAnchor && (
        <CodeLanguagePicker
          anchorRect={pickerAnchor}
          current={rawLanguage}
          onPick={(languageId) => {
            props.editor.updateBlock(props.block, { props: { language: languageId } })
            setPickerAnchor(null)
          }}
          onClose={() => setPickerAnchor(null)}
        />
      )}
    </div>
  )
}

/**
 * 生产环境 codeBlock spec（React frame）。
 * propSchema 与 irBlockNote.ts 扩展件的 vanilla override 逐键一致——
 * 文档 JSON 形态两侧不变；键盘/元信息继承默认解析。
 */
export const codeBlockReactSpec = createReactBlockSpec(codeBlockConfig, {
  meta: {
    isolating: false
  },
  experimental_keyboard: {
    enter: 'line-break'
  } as never,
  render: CodeBlockRender,
  renderFrame: CodeBlockFrame
})
