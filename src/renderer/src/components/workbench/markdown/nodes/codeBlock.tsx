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
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { createPortal } from 'react-dom'
import type { ReactCustomBlockFrameProps, ReactCustomBlockRenderProps } from '@blocknote/react'
import { createReactBlockSpec } from '@blocknote/react'
import { DOMParser as PmDOMParser, type Fragment as PmFragment, type Schema as PmSchema } from '@tiptap/pm/model'
import type { BlockNoteEditor } from '@blocknote/core'
import { AppIcon } from '../../../icons/AppIcon'
import {
  readerScopeAttributes,
  useIsMarkdownDarkCanvas,
  useReaderCanvasScope
} from '../darkCanvasContext'
import { useSurfaceActive } from '../../../../store/workbenchPaneContext'
import { isMermaidLanguage, MermaidLightbox, MermaidPreview } from '../../mermaid'
import {
  computeHtmlPreviewStageHeight,
  HtmlPreview,
  HtmlPreviewLightbox,
  isHtmlLanguage
} from '../../htmlPreview'
import {
  clearBlockSelection,
  deleteSelectedBlockById,
  isBlockSelectedInEditor,
  isKeyboardEventOwnedByEditor,
  readSingleSelectedBlockId,
  selectSingleBlockById
} from '../core/blockSelection'
import { cancelCodeGutterMeasure, scheduleCodeGutterMeasure, type CodeGutterPmView } from './codeGutterScheduler'
import { shouldForceNoWrap } from './codeBlockWrap'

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
/** Mermaid 预览画布折叠最大高度（与 .mc-codeblock-collapsed .mc-codeblock-body 一致） */
const MERMAID_FOLD_MAX_HEIGHT = 480

/**
 * 换行偏好的存取（localStorage）：markdown 序列化无 wrap 语义，逐块落盘不可能；
 * 全局记住最近一次选择作为新块默认值（对齐 VS Code 全局 wordWrap 心智），
 * 单块在会话内仍可独立切换互不影响。无存储值时默认自动换行（用户裁定）。
 */
const WRAP_PREF_KEY = 'mc-md-codeblock-wrap'

function readWrapPreference(): boolean {
  try {
    return localStorage.getItem(WRAP_PREF_KEY) !== 'nowrap'
  } catch {
    return true
  }
}

function writeWrapPreference(wrap: boolean): void {
  try {
    localStorage.setItem(WRAP_PREF_KEY, wrap ? 'wrap' : 'nowrap')
  } catch {
    /* 隐私模式等写失败场景：退化为会话内状态，无功能损失 */
  }
}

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
  { id: 'html', label: 'HTML', aliases: ['htm'] },
  { id: 'xml', label: 'XML', aliases: ['svg', 'markup'] },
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
  { id: 'markdown', label: 'Markdown', aliases: ['md'] },
  { id: 'mermaid', label: 'Mermaid', aliases: ['mmd'] }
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
  const readerAttributes = readerScopeAttributes(useReaderCanvasScope())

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
      event.stopPropagation()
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
      {...readerAttributes}
      className="md-solid-menu fixed z-[95] rounded-xl p-1.5 select-none context-menu-animate"
      onMouseDown={(event) => event.preventDefault()}
    >
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="筛选语言"
        className="w-full px-2 py-1 mb-1 rounded-lg text-label bg-black/[0.04] reader-dark:bg-white/[0.08] outline-none text-text-primary placeholder:text-text-secondary"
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
                  ? 'bg-primary-fill/10 text-primary'
                  : 'text-text-primary hover:bg-black/5 reader-dark:hover:bg-white/10'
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
  // spellCheck=false：代码文本是标识符/ DSL 而非自然语言，浏览器拼写检查的
  // 红色波浪线在代码块里全是误报（业界编辑器惯例——Notion/GitHub 同样禁用）
  return <pre ref={props.contentRef} className="mc-codeblock-pre" spellCheck={false} />
}

function CodeBlockFrame(props: ReactCustomBlockFrameProps<typeof codeBlockConfig>): JSX.Element {
  const rawLanguage = String(props.block.props.language ?? '')
  const isMermaid = isMermaidLanguage(rawLanguage)
  const isHtml = isHtmlLanguage(rawLanguage)
  const previewKind: 'mermaid' | 'html' | null = isMermaid ? 'mermaid' : isHtml ? 'html' : null
  const isDarkCanvas = useIsMarkdownDarkCanvas()
  const surfaceActive = useSurfaceActive()
  const codeText = plainContentText(props.block.content)
  const lineCount = lineCountOf(codeText)
  const foldable = lineCount > CODE_FOLD_THRESHOLD_LINES
  // 超长单行强制不换行：判定只依赖内容，用户偏好 state 保持独立——
  // 内容变短（删除 base64 等）后自动回落用户原本的换行选择。
  // 按 codeText 记忆：每次按键后整块文本变化，重扫全文会变成每键一次的固定开销
  // （20 万字符实测约 5ms），内容不变时复用上一次判定。
  const forceNoWrap = useMemo(() => shouldForceNoWrap(codeText), [codeText])
  // 挂载时按行数定初始折叠态；编辑过程不自动折叠（输入行数增长不打断打字）
  const [collapsed, setCollapsed] = useState(() => lineCount > CODE_FOLD_THRESHOLD_LINES)
  // Mermaid / HTML 视图模式：仅保留「预览」与「源码」两种模式（在同一代码块内切换）。
  // 已有内容默认进入「预览」，新建空块默认进入「源码」便于立即输入。
  // 关键不变量：任何视图下都保持 body / slotRef 在 DOM 中挂载（preview 态仅用 CSS 隐藏），
  // 避免卸载 ProseMirror contentDOM 导致选区、撤销历史或编辑器节点视图失联。
  const [previewView, setPreviewView] = useState<'preview' | 'code'>(() =>
    previewKind && codeText.trim().length > 0 ? 'preview' : 'code'
  )
  const [renderedSvg, setRenderedSvg] = useState<string | null>(null)
  const [lightboxSvg, setLightboxSvg] = useState<string | null>(null)
  const [mermaidFoldable, setMermaidFoldable] = useState(false)
  const [mermaidCollapsed, setMermaidCollapsed] = useState(true)
  const [htmlNaturalHeight, setHtmlNaturalHeight] = useState<number | null>(null)
  const [htmlCollapsed, setHtmlCollapsed] = useState(true)
  const [htmlReloadNonce, setHtmlReloadNonce] = useState(0)
  const [htmlLightboxOpen, setHtmlLightboxOpen] = useState(false)
  const [selectionState, setSelectionState] = useState<{ inSelection: boolean; isSingle: boolean }>(() => ({
    inSelection: isBlockSelectedInEditor(props.editor, props.block.id),
    isSingle: readSingleSelectedBlockId(props.editor) === props.block.id
  }))
  const prevPreviewKindRef = useRef(previewKind)
  // 换行模式是纯视图偏好（默认自动换行）：不落盘、不进文档 JSON——
  // markdown 序列化无对应语义，写盘会在往返后成为幽灵数据。
  // 不换行态行号仍按逻辑行对齐（wrapped 视觉行不分配行号，对齐 VS Code 惯例）。
  const [wrapPref, setWrapPref] = useState(readWrapPreference)
  const wrap = wrapPref && !forceNoWrap
  const [pickerAnchor, setPickerAnchor] = useState<DOMRect | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const langButtonRef = useRef<HTMLButtonElement | null>(null)
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const gutterRef = useRef<HTMLDivElement | null>(null)
  const mermaidStageRef = useRef<HTMLDivElement | null>(null)
  const mermaidContentRef = useRef<HTMLDivElement | null>(null)
  // 换行模式的行号逐逻辑行测量对齐（折行的视觉续行不分配行号，VS Code 惯例）：
  // lineTops[i] = 第 i+1 行内容起点的相对纵坐标，gutterHeight 同步内容总高。
  // 不换行模式行高等距不需要测量（null 走静态列路径）。
  const [gutterGeometry, setGutterGeometry] = useState<{ tops: number[]; height: number } | null>(null)
  // 只读态（写租约被夺/系统文件保护）下禁用语言编辑——updateBlock 的程序化
  // 写入在只读下仍会修改文档（同步链照走），产生无法落盘的隐性脏改；
  // 折叠与复制是纯视图/剪贴板行为，不受影响。
  const editable = props.editor.isEditable

  useEffect(() => {
    if (previewKind && prevPreviewKindRef.current !== previewKind) {
      setPreviewView(codeText.trim().length > 0 ? 'preview' : 'code')
    }
    if (!isMermaid) {
      setRenderedSvg(null)
      setLightboxSvg(null)
      setMermaidFoldable(false)
    }
    if (!isHtml) {
      setHtmlNaturalHeight(null)
      setHtmlLightboxOpen(false)
      setHtmlReloadNonce(0)
    }
    prevPreviewKindRef.current = previewKind
  }, [previewKind, isMermaid, isHtml, codeText])

  // 测量 Mermaid 预览画布未钳制的自然高度：超过代码块折叠高度阈值时允许折叠与内部滚动
  useLayoutEffect(() => {
    if (!isMermaid || previewView !== 'preview') {
      setMermaidFoldable(false)
      return
    }
    const contentEl = mermaidContentRef.current
    if (!contentEl) return
    const measureHeight = (): void => {
      const nextFoldable = contentEl.scrollHeight > MERMAID_FOLD_MAX_HEIGHT
      setMermaidFoldable((prev) => (prev === nextFoldable ? prev : nextFoldable))
    }
    measureHeight()
    const observer = new ResizeObserver(measureHeight)
    observer.observe(contentEl)
    return () => observer.disconnect()
  }, [isMermaid, previewView, renderedSvg, codeText])

  useEffect(() => {
    if (mermaidCollapsed && mermaidStageRef.current) {
      mermaidStageRef.current.scrollTop = 0
    }
  }, [mermaidCollapsed])

  // 行号测量（仅换行模式）：共享调度器集中批量测量（工作台切换性能优化 1.3）。
  // 原实现每块在 useLayoutEffect 同步测量 + doc.descendants 全文扫描，
  // N 个代码块交替读写布局形成平方级强制排版链；现改为：
  // - 本 effect 只做登记，开销是一次 Map 写入；可见性门控、滚动补测、
  //   宽度变化作废全部由 codeGutterScheduler 的共享机制承担——实测每块各挂
  //   一套 IntersectionObserver/ResizeObserver 的创建成本（0.75MB 文档
  //   310 块合计 4s+）远超测量本身，不能放在逐块 effect 里；
  // - 实际测量由调度器在下一帧批量执行：
  //   整批只发生一次强制排版，不再是平方级；
  // - 定位用 posAtDOM(contentDOM, 0) 的 DOM 直接映射，不再全文扫描；
  // - 视口外的块保持未测量静态行号槽，滚动接近后由共享 scroll 监听补测
  //   （行号对不折行的逻辑行始终正确，只有折行续行的对齐精度依赖测量）。
  const inPreviewMode = (isMermaid || isHtml) && previewView === 'preview'

  useLayoutEffect(() => {
    if (!wrap || inPreviewMode) {
      cancelCodeGutterMeasure(props.block.id)
      setGutterGeometry(null)
      return
    }
    // 禁止走 tiptap 的 view 访问器——未挂载/已卸载时访问器返回的 Proxy
    // 对属性读取直接抛错；内部字段 editorView 未挂载为 null，可安全判空。
    const getView = (): CodeGutterPmView | null | undefined =>
      ((props.editor as unknown as { _tiptapEditor?: { editorView?: unknown } })._tiptapEditor?.editorView ??
        null) as CodeGutterPmView | null

    // gutterRef 在测量结果应用前指向静态行号槽，应用后指向绝对定位槽——
    // 两者都是同一垂直参照系（body 内 flex 同列），用 body 直接换算更稳定：
    // gutter 与内容同处一个纵向滚动容器，坐标差即相对纵坐标。
    const measureAnchor = (): HTMLElement | null => gutterRef.current ?? bodyRef.current

    const applyGeometry = (geometry: { tops: number[]; height: number } | null): void => {
      if (!geometry) return
      setGutterGeometry((prev) => {
        if (
          prev &&
          prev.tops.length === geometry.tops.length &&
          prev.tops.every((top, i) => Math.abs(top - geometry.tops[i]) < 0.5) &&
          Math.abs(prev.height - geometry.height) < 0.5
        ) {
          return prev
        }
        return geometry
      })
    }

    scheduleCodeGutterMeasure({
      blockId: props.block.id,
      getView,
      getContentDOM: () => bodyRef.current?.querySelector('.mc-codeblock-pre') as HTMLElement | null,
      getGutterEl: measureAnchor,
      apply: applyGeometry
    })

    return () => {
      cancelCodeGutterMeasure(props.block.id)
    }
  }, [wrap, codeText, props.editor, props.block.id, inPreviewMode])

  // 进入折叠态时容器内滚动复位到顶部——保留展开中途的 scrollTop 会让折叠
  // 视图落在内容中段，视觉上像「开头被吃掉」，与折叠的预览语义不符
  useEffect(() => {
    if (collapsed && bodyRef.current) {
      bodyRef.current.scrollTop = 0
    }
  }, [collapsed])

  useEffect(() => {
    const syncSelection = (): void => {
      const inSelection = isBlockSelectedInEditor(props.editor, props.block.id)
      const isSingle = inSelection && readSingleSelectedBlockId(props.editor) === props.block.id
      setSelectionState((prev) =>
        prev.inSelection === inSelection && prev.isSingle === isSingle
          ? prev
          : { inSelection, isSingle }
      )
    }
    syncSelection()
    return props.editor.onSelectionChange(syncSelection)
  }, [props.editor, props.block.id])

  useEffect(() => {
    if (!surfaceActive || !selectionState.isSingle || lightboxSvg !== null || htmlLightboxOpen) return
    const inMermaidPreview = isMermaid && previewView === 'preview'
    const inHtmlPreview = isHtml && previewView === 'preview'
    const hasNonEmptyCode = codeText.trim().length > 0
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (pickerAnchor !== null) return
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      if (event.isComposing || event.key === 'Process') return
      if (!isKeyboardEventOwnedByEditor(props.editor, event, { excludeInteractiveChildren: true })) {
        return
      }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        if (!editable) return
        event.preventDefault()
        event.stopImmediatePropagation()
        deleteSelectedBlockById(props.editor, props.block.id)
        return
      }
      if (event.code === 'Space') {
        if (inMermaidPreview) {
          event.preventDefault()
          event.stopImmediatePropagation()
          if (renderedSvg) {
            setLightboxSvg(renderedSvg)
          }
          return
        }
        if (inHtmlPreview && hasNonEmptyCode) {
          event.preventDefault()
          event.stopImmediatePropagation()
          setHtmlLightboxOpen(true)
          return
        }
      }
      if (event.key === 'Enter' && (inMermaidPreview || inHtmlPreview) && editable) {
        event.preventDefault()
        event.stopImmediatePropagation()
        setPreviewView('code')
        requestAnimationFrame(() => {
          try {
            props.editor.setTextCursorPosition(props.block as never, 'end')
            props.editor.focus()
          } catch {
            // 块已被移除时静默忽略
          }
        })
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        clearBlockSelection(props.editor, props.block.id)
      }
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [
    surfaceActive,
    selectionState.isSingle,
    lightboxSvg,
    htmlLightboxOpen,
    pickerAnchor,
    editable,
    isMermaid,
    isHtml,
    previewView,
    codeText,
    renderedSvg,
    props.editor,
    props.block
  ])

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

  const switchPreviewView = useCallback(
    (nextView: 'preview' | 'code'): void => {
      setPreviewView(nextView)
      if (nextView === 'code' && editable) {
        requestAnimationFrame(() => {
          try {
            props.editor.setTextCursorPosition(props.block as never, 'end')
            props.editor.focus()
          } catch {
            // 块已被移除或光标不可设置时静默忽略
          }
        })
      }
    },
    [editable, props.editor, props.block]
  )

  const handleShowCode = useCallback(() => {
    switchPreviewView('code')
  }, [switchPreviewView])

  const handleHtmlNaturalHeightChange = useCallback((height: number | null) => {
    setHtmlNaturalHeight(height)
  }, [])

  const handleSelectMouseDown = (event: ReactMouseEvent<HTMLElement>): void => {
    if (event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('button, input, a')) return
    pointerDownPosRef.current = { x: event.clientX, y: event.clientY }
    // 未进入块选区时阻止默认文本拖选/失焦（已选中态保留原生 HTML5 draggable 拖拽启动）
    if (!selectionState.inSelection) {
      event.preventDefault()
    }
  }

  const handleSelectBlock = (event: ReactMouseEvent<HTMLElement>): void => {
    const downPos = pointerDownPosRef.current
    pointerDownPosRef.current = null
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('button, input, a')) return
    if (downPos && Math.hypot(event.clientX - downPos.x, event.clientY - downPos.y) > 6) {
      return
    }
    selectSingleBlockById(props.editor, props.block.id)
  }

  // 行号两种渲染路径：
  // - 不换行：静态整列（white-space:pre + 等行高天然逐行对齐，零测量成本）；
  // - 换行：绝对定位逐行贴坐标（折行使内容行不再等高，静态列必然错位）。
  const gutterLines = Array.from({ length: lineCount }, (_, index) => index + 1).join('\n')
  const measured = wrap && gutterGeometry !== null
  const inMermaidPreview = isMermaid && previewView === 'preview'
  const inHtmlPreview = isHtml && previewView === 'preview'
  const inPreview = inMermaidPreview || inHtmlPreview
  const hasNonEmptyCode = codeText.trim().length > 0
  const htmlFoldable = computeHtmlPreviewStageHeight(htmlNaturalHeight, htmlCollapsed).foldable
  const activeFoldable = inMermaidPreview ? mermaidFoldable : inHtmlPreview ? htmlFoldable : foldable
  const activeCollapsed = inMermaidPreview
    ? mermaidFoldable && mermaidCollapsed
    : inHtmlPreview
      ? htmlFoldable && htmlCollapsed
      : collapsed
  const previewModeClass = isMermaid
    ? ` mc-codeblock-mermaid-${previewView}${inMermaidPreview && mermaidFoldable && mermaidCollapsed ? ' mc-codeblock-mermaid-collapsed' : ''}`
    : isHtml
      ? ` mc-codeblock-html-${previewView}${inHtmlPreview && htmlFoldable && htmlCollapsed ? ' mc-codeblock-html-collapsed' : ''}`
      : ''
  const selectedClass = selectionState.inSelection ? ' mc-codeblock-selected' : ''

  return (
    <div
      className={`mc-codeblock${collapsed ? ' mc-codeblock-collapsed' : ''}${wrap ? '' : ' mc-codeblock-nowrap'}${previewModeClass}${selectedClass}`}
      data-foldable={activeFoldable ? 'true' : 'false'}
      data-block-selected={selectionState.inSelection ? 'true' : undefined}
    >
      <div
        className="mc-codeblock-header"
        contentEditable={false}
        onMouseDown={handleSelectMouseDown}
        onClick={handleSelectBlock}
      >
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
        {previewKind && (
          <div
            role="tablist"
            aria-label={isMermaid ? 'Mermaid 视图切换' : 'HTML 视图切换'}
            className="mc-codeblock-mermaid-tabs"
          >
            {(['preview', 'code'] as const).map((mode) => {
              const label = mode === 'preview' ? '预览' : '源码'
              const active = previewView === mode
              return (
                <button
                  key={mode}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => switchPreviewView(mode)}
                  className={`mc-codeblock-mermaid-tab${active ? ' mc-codeblock-mermaid-tab-active' : ''}`}
                >
                  {label}
                </button>
              )
            })}
          </div>
        )}
        {!inPreview && (
          <button
            type="button"
            className={`mc-codeblock-wrap${wrap ? ' mc-codeblock-wrap-active' : ''}`}
            title={
              forceNoWrap
                ? '单行过长，已固定为不换行'
                : wrap
                  ? '自动换行（点击切换为不换行）'
                  : '不换行（点击切换为自动换行）'
            }
            aria-pressed={wrap}
            disabled={forceNoWrap}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() =>
              setWrapPref((prev) => {
                const next = !prev
                writeWrapPreference(next)
                return next
              })
            }
          >
            {wrap ? '自动换行' : '不换行'}
          </button>
        )}
        {activeFoldable && (
          <button
            type="button"
            className={`mc-codeblock-fold${activeCollapsed ? ' mc-codeblock-fold-collapsed' : ''}`}
            title={
              inMermaidPreview
                ? activeCollapsed
                  ? '展开图表'
                  : '折叠图表'
                : inHtmlPreview
                  ? activeCollapsed
                    ? '展开页面'
                    : '折叠页面'
                  : activeCollapsed
                    ? '展开代码'
                    : '折叠代码'
            }
            aria-label={
              inMermaidPreview
                ? activeCollapsed
                  ? '展开图表'
                  : '折叠图表'
                : inHtmlPreview
                  ? activeCollapsed
                    ? '展开页面'
                    : '折叠页面'
                  : activeCollapsed
                    ? '展开代码'
                    : '折叠代码'
            }
            aria-expanded={!activeCollapsed}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (inMermaidPreview) {
                setMermaidCollapsed((prev) => !prev)
              } else if (inHtmlPreview) {
                setHtmlCollapsed((prev) => !prev)
              } else {
                setCollapsed((prev) => !prev)
              }
            }}
          >
            <AppIcon name="arrow_drop_down" size={16} />
          </button>
        )}
        {inHtmlPreview && hasNonEmptyCode && (
          <button
            type="button"
            className="mc-codeblock-refresh"
            title="重新运行预览"
            aria-label="重新运行 HTML 预览"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setHtmlReloadNonce((prev) => prev + 1)}
          >
            <AppIcon name="refresh" size={14} />
          </button>
        )}
        {((inMermaidPreview && renderedSvg) || (inHtmlPreview && hasNonEmptyCode)) && (
          <button
            type="button"
            className="mc-codeblock-zoom"
            title="放大查看"
            aria-label={inMermaidPreview ? '放大查看 Mermaid 图表' : '放大查看 HTML 预览'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (inMermaidPreview && renderedSvg) {
                setLightboxSvg(renderedSvg)
              } else if (inHtmlPreview && hasNonEmptyCode) {
                setHtmlLightboxOpen(true)
              }
            }}
          >
            <AppIcon name="center_focus_strong" size={14} />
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
        {measured ? (
          <div
            ref={gutterRef}
            className="mc-codeblock-gutter mc-codeblock-gutter-measured"
            style={{ height: gutterGeometry.height }}
            aria-hidden
          >
            {/* 宽度参照：绝对定位的数字不参与布局，列宽由最大行号的隐形尺寸撑开 */}
            <span className="mc-codeblock-gutter-sizer">{lineCount}</span>
            {gutterGeometry.tops.map((top, index) => (
              <span key={index} className="mc-codeblock-gutter-num" style={{ top }}>
                {index + 1}
              </span>
            ))}
          </div>
        ) : (
          <div ref={gutterRef} className="mc-codeblock-gutter" aria-hidden>
            {gutterLines}
          </div>
        )}
        <div ref={props.slotRef} className="mc-codeblock-slot" />
      </div>
      {inMermaidPreview && (
        <div
          ref={mermaidStageRef}
          className="mc-mermaid-stage"
          contentEditable={false}
          onMouseDown={handleSelectMouseDown}
          onClick={handleSelectBlock}
        >
          <div ref={mermaidContentRef} className="mc-mermaid-stage-content">
            <MermaidPreview
              code={codeText}
              theme={isDarkCanvas ? 'dark' : 'light'}
              onSvgChange={setRenderedSvg}
              onOpenLightbox={setLightboxSvg}
              onShowCode={handleShowCode}
            />
          </div>
        </div>
      )}
      {inHtmlPreview && (
        <div className="mc-html-stage" contentEditable={false}>
          <HtmlPreview
            blockId={props.block.id}
            code={codeText}
            theme={isDarkCanvas ? 'dark' : 'light'}
            surfaceActive={surfaceActive}
            collapsed={htmlFoldable && htmlCollapsed}
            reloadNonce={htmlReloadNonce}
            initialHeight={htmlNaturalHeight}
            onNaturalHeightChange={handleHtmlNaturalHeightChange}
            onShowCode={handleShowCode}
          />
        </div>
      )}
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
      {isMermaid && (
        <MermaidLightbox
          open={lightboxSvg !== null}
          svg={lightboxSvg}
          source={codeText}
          theme={isDarkCanvas ? 'dark' : 'light'}
          onClose={() => setLightboxSvg(null)}
        />
      )}
      {isHtml && (
        <HtmlPreviewLightbox
          open={htmlLightboxOpen}
          source={codeText}
          theme={isDarkCanvas ? 'dark' : 'light'}
          onClose={() => setHtmlLightboxOpen(false)}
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
        // 缩进继承（代码编辑器惯例）：Enter 在行内换行时自动带上当前行的行首缩进；
        // 代价是纯空白尾行语义变化——光标位于末尾空白行（空行或仅缩进）时按 Enter
        // 不再续行而是退出块（对齐 Notion「空行 Enter 退出」惯例），退出时擦除该
        // 空白行与其行首换行，块内容无残留缩进碎片。
        const parentText = $from.parent.textContent
        const before = parentText.slice(0, $from.parentOffset)
        const lineStart = before.lastIndexOf('\n') + 1
        const linePrefix = before.slice(lineStart)
        if (atEnd && lineStart > 0 && /^[ \t]*$/.test(linePrefix) && before.slice(0, lineStart - 1).length > 0) {
          const deletable = tr as { delete: (from: number, to: number) => void }
          // 删除区间 = 本行换行符 + 本行空白（pos-linePrefix-1 .. pos）
          deletable.delete($from.pos - linePrefix.length - 1, $from.pos)
          if (nextBlock) {
            editor.setTextCursorPosition(nextBlock as never, 'start')
            return true
          }
          const [inserted] = editor.insertBlocks([{ type: 'paragraph' } as never], block as never, 'after')
          editor.setTextCursorPosition(inserted as never, 'start')
          return true
        }
        const indentMatch = /^[ \t]*/.exec(linePrefix)
        const indent = indentMatch ? indentMatch[0] : ''
        const insertable = tr as { insertText: (text: string, from?: number, to?: number) => void }
        insertable.insertText('\n' + indent)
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
      // 行首 Backspace 语义（2026-12-03 用户裁定）：非空代码块不做任何类型转换——
      // 光标前无字符可删，静默吞掉（代码编辑器惯例；整块转普通文本曾是用户投诉的
      // 破坏性意外）。空代码块复位为段落（空壳清理惯例）。选区非空/非行首位置
      // 放行默认逐字符删除与合并链。
      const { block } = editor.getTextCursorPosition()
      if (block.type !== 'codeBlock') return false
      const selection = (editor._tiptapEditor as unknown as {
        state: { selection: { empty: boolean; $from: { parentOffset: number } } }
      }).state.selection
      if (!selection.empty) return false
      if (selection.$from.parentOffset !== 0) return false
      const text = plainContentText((block as { content?: unknown }).content)
      if (text.length === 0) {
        editor.updateBlock(block as never, { type: 'paragraph', props: {} } as never)
      }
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
      }),
    Escape: ({ editor }: { editor: BlockNoteEditor }) => {
      const { block } = editor.getTextCursorPosition()
      if (block.type !== 'codeBlock') return false
      if (readSingleSelectedBlockId(editor) === block.id) return false
      return selectSingleBlockById(editor, block.id)
    }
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
