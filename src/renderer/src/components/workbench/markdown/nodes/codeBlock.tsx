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
import { DOMParser as PmDOMParser, type Fragment as PmFragment, type Schema as PmSchema } from '@tiptap/pm/model'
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
 * <pre><code> 元素 → codeBlock props（BN 默认 bt 的移植：
 * markdown/HTML 粘贴管线与外部 HTML 依赖它把 pre 识别为代码块）。
 * 未命中返回 undefined——交由其余规则兜底。
 */
function parseCodeBlockElement(el: HTMLElement): { language: string } | undefined {
  if (el.tagName !== 'PRE') return undefined
  if (el.childElementCount !== 1 || el.firstElementChild?.tagName !== 'CODE') return undefined
  const code = el.firstElementChild as HTMLElement
  const language =
    code.getAttribute('data-language') ??
    (code.className ?? '')
      .split(' ')
      .find((cls) => cls.startsWith('language-'))
      ?.replace('language-', '') ??
    ''
  return { language }
}

/**
 * <pre><code> 的文本内容解析（BN 默认 xt 的移植）：
 * preserveWhitespace 'full' 保证换行与缩进逐字符进文档——
 * markdown/HTML 粘贴的代码内容保真靠它。
 */
function parseCodeBlockContent({ el, schema }: { el: HTMLElement; schema: PmSchema }): PmFragment | undefined {
  const parser = PmDOMParser.fromSchema(schema)
  const code = el.firstElementChild as HTMLElement | null
  if (!code) return undefined
  return parser.parse(code, {
    preserveWhitespace: 'full',
    topNode: schema.nodes.codeBlock.create()
  }).content
}

/** 纯文本行内序列（换行拆为 lineBreak 原子——段落内换行的文档内形态） */
function textToLineBreakInlines(text: string): unknown[] {
  const inlines: unknown[] = []
  const lines = text.split('\n')
  lines.forEach((line, index) => {
    if (index > 0) inlines.push({ type: 'lineBreak', props: {} })
    if (line.length > 0) inlines.push({ type: 'text', text: line, styles: {} })
  })
  return inlines
}

/**
 * 代码块键盘行为扩展（BN 默认 CodeKeyboardShortcutsExtension 的移植 + 行首 Backspace 语义修正）。
 *
 * 背景：BN 默认代码块的完整行为携带在该扩展里，块 spec override 不会继承——
 * 不交还则 Tab 缩进/空行退出/``` 输入规则全部丢失，且裸块落入 BN「类围栏块」
 * 通用 Enter 处理（整块连同前后段落被转成普通文本且绕过 undo）。
 *
 * 与 vanilla 的差异（有意为之）：
 * - Shift-Tab 增加缩进回退（行业惯例：Tab/Shift-Tab 成对）；
 * - 行首 Backspace：vanilla 走 resetsTo 段落转换，plain 文本的 \n 落进段落文本节点后
 *   视觉塌缩（浏览器空白折叠）且反向转换拆成碎 soft break——此处转换为 lineBreak
 *   原子承载换行的段落，行结构可见且不碎裂（对齐 Notion 的行结构保留观感）。
 */
const codeBlockKeyboardShortcutsExtension = {
  key: 'mc-code-block-keyboard-shortcuts',
  keyboardShortcuts: {
    Enter: ({ editor }: { editor: BlockNoteEditor }) =>
      editor.transact((tr) => {
        const { block, nextBlock } = editor.getTextCursorPosition()
        if (block.type !== 'codeBlock') return false
        const $from = (tr as { selection: { $from: { pos: number; parentOffset: number; parent: { nodeSize: number; textContent: string } } } })
          .selection.$from
        const atEnd = $from.parentOffset === $from.parent.nodeSize - 2
        const doubleTrailingNewline = $from.parent.textContent.endsWith('\n\n')
        if (atEnd && doubleTrailingNewline) {
          const deletable = tr as { delete: (from: number, to: number) => void }
          deletable.delete($from.pos - 2, $from.pos)
          if (nextBlock) {
            editor.setTextCursorPosition(nextBlock as never, 'start')
            return true
          }
          const [inserted] = editor.insertBlocks([{ type: 'paragraph' } as never], block as never, 'after')
          editor.setTextCursorPosition(inserted as never, 'start')
          return true
        }
        const insertable = tr as { insertText: (text: string, from?: number, to?: number) => void }
        insertable.insertText('\n')
        return true
      }),
    'Shift-Enter': ({ editor }: { editor: BlockNoteEditor }) =>
      editor.transact(() => {
        const { block } = editor.getTextCursorPosition()
        if (block.type !== 'codeBlock') return false
        const [inserted] = editor.insertBlocks([{ type: 'paragraph' } as never], block as never, 'after')
        editor.setTextCursorPosition(inserted as never, 'start')
        return true
      }),
    Tab: ({ editor }: { editor: BlockNoteEditor }) =>
      editor.transact((tr) => {
        const { block } = editor.getTextCursorPosition()
        if (block.type !== 'codeBlock') return false
        const insertable = tr as { insertText: (text: string) => void }
        insertable.insertText('  ')
        return true
      }),
    'Shift-Tab': ({ editor }: { editor: BlockNoteEditor }) =>
      editor.transact((tr) => {
        const { block } = editor.getTextCursorPosition()
        if (block.type !== 'codeBlock') return false
        const transaction = tr as unknown as {
          selection: { $from: { parentOffset: number; parent: { textContent: string }; pos: number } }
          delete: (from: number, to: number) => void
        }
        // 缩进回退：删除当前行行首至多两个空格（行业惯例的最小充分实现）
        const $from = transaction.selection.$from
        const before = $from.parent.textContent.slice(0, $from.parentOffset)
        const lineStart = before.lastIndexOf('\n') + 1
        const linePrefix = before.slice(lineStart)
        if (!/^ +$/.test(linePrefix) || linePrefix.length === 0) return false
        const removeCount = Math.min(2, linePrefix.length)
        transaction.delete($from.pos - removeCount, $from.pos)
        return true
      }),
    Backspace: ({ editor }: { editor: BlockNoteEditor }) => {
      // 行首 Backspace：转换为换行结构完整的段落（替代 vanilla resetsTo 的塌缩转换）。
      // 空选区 + 内容起点才接管；其余位置放行默认逐字符删除与合并链。
      const { block } = editor.getTextCursorPosition()
      if (block.type !== 'codeBlock') return false
      const selection = (editor._tiptapEditor as unknown as {
        state: { selection: { empty: boolean; $from: { parentOffset: number } } }
      }).state.selection
      if (!selection.empty) return false
      if (selection.$from.parentOffset !== 0) return false
      // 注意：BN 文档 JSON 的 plain content 落地形态是 text 分片数组而非字符串
      // （实证：'line one\nline two' → [{type:'text',text:'line one\nline two'}]），
      // 必须经 plainContentText 提取——直接按字符串读会得到空串误入空块分支。
      const text = plainContentText((block as { content?: unknown }).content)
      if (text.length === 0) {
        // 空代码块行首退格：复位为段落（industry 惯例的空壳清理）
        editor.updateBlock(block as never, { type: 'paragraph', props: {} } as never)
        return true
      }
      editor.updateBlock(block as never, {
        type: 'paragraph',
        props: {},
        content: textToLineBreakInlines(text) as never
      } as never)
      editor.setTextCursorPosition((block as { id: string }).id as never, 'start')
      return true
    },
    Delete: ({ editor }: { editor: BlockNoteEditor }) =>
      editor.transact((tr) => {
        const { block } = editor.getTextCursorPosition()
        if (block.type !== 'codeBlock') return false
        const $from = (tr as { selection: { $from: { parent: { textContent: string } } } }).selection.$from
        if ($from.parent.textContent) return false
        editor.removeBlocks([block as never])
        return true
      })
  },
  inputRules: [
    {
      // ``` 或 ~~~ 行首围栏输入规则（BN 默认移植；语言标注原文进 props，
      // 序列化回围栏 info 串的保真语义由 IR 适配层冻结）
      find: /^(?:```|~~~)(.*?)\s$/,
      replace: ({ match }: { match: RegExpMatchArray }) => {
        const language = (match[1] ?? '').trim()
        return {
          type: 'codeBlock',
          props: { language },
          content: ''
        }
      }
    }
  ]
}

/**
 * 生产环境 codeBlock spec（React frame）。
 * propSchema 与 irBlockNote.ts 扩展件的 vanilla override 逐键一致——
 * 文档 JSON 形态两侧不变。
 *
 * 行为面交还清单（块 spec override 的必带项，BN 0.57 实证）：
 * - meta.code/defining/highlight：PM spec.code 的映射源——缺失则输入规则在代码内
 *   照常触发（「写入有 bug」的根因）、复制代码内容走 HTML→markdown 有损链而非纯文本；
 * - parse/parseContent：<pre><code> HTML 解析——缺失则 markdown/HTML 粘贴的代码围栏
 *   无法识别为代码块（粘贴不识别的根因）；
 * - 扩展槽键盘/inputRules：Tab 缩进/Enter 换行/空行退出/``` 输入规则/行首退格语义。
 */
export const codeBlockReactSpec = createReactBlockSpec(
  codeBlockConfig,
  {
    meta: {
      code: true,
      defining: true,
      isolating: false,
      highlight: (block: { props: { language?: unknown } }) => block.props.language
    } as never,
    parse: (el: HTMLElement) => parseCodeBlockElement(el) as never,
    parseContent: parseCodeBlockContent as never,
    render: CodeBlockRender,
    renderFrame: CodeBlockFrame
  },
  [codeBlockKeyboardShortcutsExtension as never]
)
