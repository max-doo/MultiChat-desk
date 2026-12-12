/**
 * 粘贴链纯逻辑层（无编辑器依赖）。
 *
 * 语义来源：历史实现的三条 HIGH 优先级粘贴链 +
 * 图片粘贴判定（注册顺序 LIFO：Equation > Footnote(markup) > Link，Image 最靠前），
 * 产出为 IR 片段 / 纯判定枚举，由 plugins/pasteWiring.ts 的
 * 单个 pasteHandler 顺序分支直接消费。
 *
 * 互让协议：
 *   图片文件 > `$$`公式文本（含行内公式回退） > 脚注/引文/注释语法
 *   > Markdown 行内链接 > 闭合围栏 > 裸链接 > 放行
 *
 * 关键复刻点：
 * - 任何非空 files（无论是否图片）都会让 equation/markup/barelink 三条文本链提前 bail；
 *   即 files 存在且无图片时整体放行默认管线，文本不再被转换。
 * - markup 链对 上游编辑器内部复制载荷放行默认；equation 链却不检查内部载荷
 *   （有意保留的 quirk：含 `$` 的编辑器内复制会被公式链截获降级为 markdown 重导入）。
 * - 图片链无代码块上下文排除（代码块内粘贴图片同样接管）。
 * - 裸链链对含 HTML 的剪贴板放行默认，除非整板只有裸链接。
 */
import type { IrBlock, IrInline } from './irTypes'
import { isTableRowDivider, parseMarkdownToIr } from './irParse'

// —————————————————————————————— 共享常量与基础移植 ——————————————————————————————

const BARE_URL_REGEXP =
  /(?<![\w@.-])(?:https?:\/\/|www\.)[^\s<>"'`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。！？；：、（）【】「」《》]+/iu
const BARE_URL_TRAILING_PUNCTUATION = /[.,;:!?'"…]+$/

const ACCEPTED_IMAGE_TYPES = /^image\//

const FOOTNOTE_REF_MATCH_RE = /\[\^([^\]\s:]+)\](?!:)/
const FOOTNOTE_DEF_LINE_RE = /^[ \t]{0,3}\[\^([^\]\s:]+)\]:[ \t]*(.*)$/
const WIKI_LINK_SYNTAX_RE = /\[\[[^\]\n]+\]\]/
/** Markdown 行内链接粗筛（`[label](url)`；只作惰性门控，语义解析交给 irParse） */
const MARKDOWN_LINK_SYNTAX_RE = /\[[^\]\n]*\]\(/

function trimBareUrl(raw: string): string {
  let url = raw.replace(BARE_URL_TRAILING_PUNCTUATION, '')
  for (const [close, open] of [
    [')', '('],
    [']', '['],
    ['}', '{']
  ] as const) {
    while (url.endsWith(close) && url.split(close).length > url.split(open).length) {
      url = url.slice(0, -1).replace(BARE_URL_TRAILING_PUNCTUATION, '')
    }
  }
  return url
}

const PHONE_NUMBER_REGEX = /^\+?[0-9\s()-]{5,}$/

/** 移植上游 @lexical/link formatUrl（与 irParse 内部实现同源） */
function formatUrl(url: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url
  if (/^[/#.]/.test(url)) return url
  if (url.includes('@')) return `mailto:${url}`
  if (PHONE_NUMBER_REGEX.test(url)) return `tel:${url}`
  return `https://${url}`
}

export interface BareLinkMatch {
  index: number
  length: number
  text: string
  url: string
}

/** 移植 workbenchBareLinks.matchBareLink（逐字） */
export function matchBareLink(text: string): BareLinkMatch | null {
  const match = BARE_URL_REGEXP.exec(text)
  if (!match || match.index === undefined) return null
  const visibleText = trimBareUrl(match[0])
  if (!visibleText) return null
  return {
    index: match.index,
    length: visibleText.length,
    text: visibleText,
    url: formatUrl(visibleText)
  }
}

// —————————————————————————————— 1. 公式粘贴（移植 equationPaste.ts 逐行语义） ——————————————————————————————

/**
 * 行尾奇数个 \ 在 LaTeX 粘贴里是续行标记（Typora/Obsidian 习惯），KaTeX 行尾孤立
 * 反斜杠会抛 ParseError，剥掉一个让 \\ 这类换行命令保持原样。
 * （移植 equationPaste.ts 的 sanitizeLatexEquation，逐字）
 */
export function sanitizeLatexEquation(raw: string): string {
  return raw
    .split('\n')
    .map((line) => {
      const trimmed = line.trimEnd()
      const trailing = trimmed.match(/(\\+)$/)
      return trailing && trailing[1].length % 2 === 1 ? trimmed.slice(0, -1) : trimmed
    })
    .filter((line) => line !== '')
    .join('\n')
    .trim()
}

export interface EquationPasteSlice {
  kind: 'text' | 'equation'
  text: string
}

/**
 * 把剪贴板纯文本按 $$...$$ 切成若干段。$$ 块不交给 markdown 导入，
 * 由调用方直接建公式节点——上游 CommonMark 语义会把行尾
 * 落单 \ 当硬换行剥掉、把 \{/\[ 等当成转义吃掉，LaTeX 源码必须逐字符保留。
 * 有未闭合的 $$ 时返回 null，表示不识别、放行默认粘贴。
 * （移植 splitEquationPaste，逐字）
 */
export function splitEquationPaste(text: string): EquationPasteSlice[] | null {
  if (!text.includes('$$')) return null

  const slices: EquationPasteSlice[] = []
  const buffer: string[] = []
  const eqBuffer: string[] = []
  let inEquation = false
  let hasEquation = false

  const flushText = (): void => {
    const chunk = buffer.join('\n')
    buffer.length = 0
    if (chunk.trim() !== '') slices.push({ kind: 'text', text: chunk })
  }

  for (const line of text.split('\n')) {
    if (!inEquation) {
      if (line.trimStart().startsWith('$$')) {
        flushText()
        const rest = line.slice(line.indexOf('$$') + 2)
        if (rest.trimEnd().endsWith('$$')) {
          const equation = sanitizeLatexEquation(rest.slice(0, rest.lastIndexOf('$$')))
          if (equation !== '') {
            slices.push({ kind: 'equation', text: equation })
            hasEquation = true
          } else {
            buffer.push(line)
          }
        } else {
          inEquation = true
          eqBuffer.length = 0
          eqBuffer.push(rest)
        }
      } else {
        buffer.push(line)
      }
    } else {
      if (line.trimEnd().endsWith('$$')) {
        const closing = line.lastIndexOf('$$')
        if (closing > 0) eqBuffer.push(line.slice(0, closing))
        const equation = sanitizeLatexEquation(eqBuffer.join('\n'))
        eqBuffer.length = 0
        inEquation = false
        if (equation !== '') {
          slices.push({ kind: 'equation', text: equation })
          hasEquation = true
        }
      } else {
        eqBuffer.push(line)
      }
    }
  }

  // 未闭合的 $$ 不拦截，避免吞掉用户文本
  if (inEquation || !hasEquation) return null
  flushText()
  return slices.length > 0 ? slices : null
}

// —— IR 片段输出 ——

/** 公式链产出的片段单元：公式段为 equationBlock IR，文本段为 irParse 产出的 markdown 块序列 */
export type EquationPasteSegment =
  | { kind: 'equation'; latex: string }
  | { kind: 'markdown'; blocks: IrBlock[] }

export interface EquationPasteAnalysis {
  /** 顺序片段；文本段经 irParse 导入（行内公式等语法照常生效，对齐 WORKBENCH_TRANSFORMERS 语义） */
  segments: EquationPasteSegment[]
}

function irInlineHasEquation(inlines: IrInline[]): boolean {
  for (const inline of inlines) {
    if (inline.kind === 'inlineEquation') return true
    if (inline.kind === 'link' && irInlineHasEquation(inline.text)) return true
  }
  return false
}

/** 对齐插件的 `nodes.some(type === 'workbench-equation')` 顶层+行内全量扫描 */
function irBlocksHaveEquation(blocks: IrBlock[]): boolean {
  const scanInlines = (inlines: IrInline[]): boolean => irInlineHasEquation(inlines)
  for (const block of blocks) {
    if (block.kind === 'equationBlock') return true
    if (
      block.kind === 'paragraph' ||
      block.kind === 'heading' ||
      block.kind === 'quote' ||
      block.kind === 'callout' ||
      block.kind === 'footnoteDef'
    ) {
      if (scanInlines(block.content)) return true
    }
    if (block.kind === 'listItem') {
      const walk = (item: typeof block): boolean => {
        if (scanInlines(item.content)) return true
        return item.children.some(walk)
      }
      if (walk(block)) return true
    }
    if (block.kind === 'table') {
      for (const row of block.rows) {
        for (const cell of row) {
          if (scanInlines(cell)) return true
        }
      }
    }
  }
  return false
}

/**
 * 公式粘贴链的纯判定（移植 WorkbenchEquationPastePlugin.$buildEquationPasteNodes + 守卫）：
 * - `text` 不含 `$`：null（不接管）。
 * - `splitEquationPaste` 切片成功：公式段直出 equationBlock，文本段逐段 irParse。
 * - 切片失败（无 `$$`/未闭合/空公式）：整板 fallback 走 irParse
 *   （对齐 `nodes = blockNodes ?? generateNodesFromMarkdownString(text)`）。
 * - 最终产物没有任何公式节点：null 放行（防 `$100` 货币文本被吞）。
 */
export function analyzeEquationPaste(text: string): EquationPasteAnalysis | null {
  if (!text || !text.includes('$')) return null

  const slices = splitEquationPaste(text)
  const segments: EquationPasteSegment[] = []
  if (slices) {
    for (const slice of slices) {
      if (slice.kind === 'equation') {
        segments.push({ kind: 'equation', latex: slice.text })
      } else {
        segments.push({ kind: 'markdown', blocks: parseMarkdownToIr(slice.text).blocks })
      }
    }
  } else {
    segments.push({ kind: 'markdown', blocks: parseMarkdownToIr(text).blocks })
  }

  let hasEquation = false
  for (const segment of segments) {
    if (segment.kind === 'equation') {
      hasEquation = true
    } else if (irBlocksHaveEquation(segment.blocks)) {
      hasEquation = true
    }
  }
  if (!hasEquation) return null
  return { segments }
}

// —————————————————————————————— 2. 图片粘贴纯判定（移植 WorkbenchImagePlugin 同步部分） ——————————————————————————————

/** 图片粘贴只关心 File 的 MIME 与文件名；异步落盘/插入由接线层负责 */
export interface PasteFileLike {
  type: string
  name: string
}

export interface ImagePasteAnalysis {
  /** 命中的 image/* 文件（保持原顺序） */
  images: PasteFileLike[]
  /** 被静默丢弃的非图片文件（对齐现状：混入的非图片文件不插入） */
  droppedNonImages: PasteFileLike[]
}

/**
 * 同步判定：`clipboardData.files` 中是否存在 image/* 文件。
 * 命中即接管（preventDefault 语义由接线层执行）；
 * **无代码块上下文排除**（对齐现状：图片链不检查选区环境）。
 */
export function analyzeImagePaste(files: readonly PasteFileLike[]): ImagePasteAnalysis | null {
  if (!files || files.length === 0) return null
  const images = files.filter((file) => ACCEPTED_IMAGE_TYPES.test(file.type))
  if (images.length === 0) return null
  return {
    images: [...images],
    droppedNonImages: files.filter((file) => !ACCEPTED_IMAGE_TYPES.test(file.type))
  }
}

// —————————————————————————————— 3. 语法粘贴（脚注/引文/注释，移植 WorkbenchFootnotePlugin 粘贴链） ——————————————————————————————

/** 脚注语法粗筛（移植 hasFootnoteSyntax，逐字） */
export function hasFootnoteSyntax(text: string): boolean {
  if (!text.includes('[^')) return false
  if (FOOTNOTE_REF_MATCH_RE.test(text)) return true
  return text.split(/\r?\n/).some((line) => FOOTNOTE_DEF_LINE_RE.test(line))
}

/** 引文/注释语法粗筛（移植 hasInlineMarkupSyntax，逐字） */
export function hasInlineMarkupSyntax(text: string): boolean {
  if (text.includes('<!--') && text.includes('-->')) return true
  return /\[[^\]\n]*@[^\]\n]*\]/.test(text)
}

/** 双链 / 文件嵌入语法粗筛（`[[note]]` / `![[file]]`） */
export function hasWikiLinkSyntax(text: string): boolean {
  return text.includes('[[') && WIKI_LINK_SYNTAX_RE.test(text)
}

function irBlocksContainFootnote(blocks: IrBlock[]): boolean {
  const scanInlines = (inlines: IrInline[]): boolean =>
    inlines.some((inline) => inline.kind === 'footnoteRef' || (inline.kind === 'link' && scanInlines(inline.text)))
  for (const block of blocks) {
    if (block.kind === 'footnoteDef') return true
    if (block.kind === 'paragraph' || block.kind === 'heading' || block.kind === 'quote' || block.kind === 'callout') {
      if (scanInlines(block.content)) return true
    }
    if (block.kind === 'listItem') {
      const walk = (item: typeof block): boolean => scanInlines(item.content) || item.children.some(walk)
      if (walk(block)) return true
    }
    if (block.kind === 'table') {
      for (const row of block.rows) for (const cell of row) if (scanInlines(cell)) return true
    }
  }
  return false
}

/** 对齐 containsInlineMarkupNode：citation/comment 行内节点递归扫描 */
function irBlocksContainInlineMarkup(blocks: IrBlock[]): boolean {
  const scanInlines = (inlines: IrInline[]): boolean =>
    inlines.some(
      (inline) =>
        inline.kind === 'citation' || inline.kind === 'comment' || (inline.kind === 'link' && scanInlines(inline.text))
    )
  for (const block of blocks) {
    if (
      block.kind === 'footnoteDef' ||
      block.kind === 'paragraph' ||
      block.kind === 'heading' ||
      block.kind === 'quote' ||
      block.kind === 'callout'
    ) {
      if (scanInlines(block.content)) return true
    }
    if (block.kind === 'listItem') {
      const walk = (item: typeof block): boolean => scanInlines(item.content) || item.children.some(walk)
      if (walk(block)) return true
    }
    if (block.kind === 'table') {
      for (const row of block.rows) for (const cell of row) if (scanInlines(cell)) return true
    }
  }
  return false
}

function irBlocksContainWikiOrEmbed(blocks: IrBlock[]): boolean {
  const scanInlines = (inlines: IrInline[]): boolean =>
    inlines.some((inline) => inline.kind === 'wikiLink' || (inline.kind === 'link' && scanInlines(inline.text)))
  for (const block of blocks) {
    if (block.kind === 'fileEmbed') return true
    if (
      block.kind === 'footnoteDef' ||
      block.kind === 'paragraph' ||
      block.kind === 'heading' ||
      block.kind === 'quote' ||
      block.kind === 'callout'
    ) {
      if (scanInlines(block.content)) return true
    }
    if (block.kind === 'listItem') {
      const walk = (item: typeof block): boolean => scanInlines(item.content) || item.children.some(walk)
      if (walk(block)) return true
    }
    if (block.kind === 'table') {
      for (const row of block.rows) for (const cell of row) if (scanInlines(cell)) return true
    }
  }
  return false
}

export interface MarkupPasteAnalysis {
  /**
   * inline：单行纯行内粘贴——`inlines` 直接行内插入不打断当前段落
   * （对齐 `!text.includes('\n') && nodes.length === 1 && $isParagraphNode(nodes[0])` 分支）；
   * block：整板按块级插入，`blocks` 为 irParse 产物。
   */
  mode: 'inline' | 'block'
  blocks: IrBlock[]
  /** mode === 'inline' 时为段落内联内容（blocks[0] 即该段落） */
  inlines?: IrInline[]
}

export interface MarkupPasteInput {
  text: string
  /** 剪贴板是否携带编辑器内部复制载荷（等价于上游编辑器的 application/x-lexical-editor 内部复制载荷） */
  hasInternalPayload?: boolean
}

/**
 * 语法粘贴链的纯判定（移植 WorkbenchFootnotePlugin PASTE_COMMAND 守卫 + 产物检查）：
 * 1. 内部复制载荷 → null（放行默认完整还原）
 * 2. 粗筛 `[^` / `<!--` / `[@` 全不命中 → null
 * 3. 互让：`$$` 可切片成功 → null（交给公式链）
 * 4. 经 irParse 转换后无任何脚注/引文/注释节点 → null（粗筛误命中兜底）
 * 5. 单行纯行内粘贴标注 inline 模式
 */
export function analyzeMarkupPaste(input: MarkupPasteInput): MarkupPasteAnalysis | null {
  const { text } = input
  if (input.hasInternalPayload) return null
  if (!text) return null
  if (!hasFootnoteSyntax(text) && !hasInlineMarkupSyntax(text) && !hasWikiLinkSyntax(text)) return null
  // 含块级 $$ 公式时交由公式链一并处理（互让）
  if (text.includes('$$') && splitEquationPaste(text)) return null

  const blocks = parseMarkdownToIr(text).blocks
  if (blocks.length === 0) return null
  if (
    !irBlocksContainFootnote(blocks) &&
    !irBlocksContainInlineMarkup(blocks) &&
    !irBlocksContainWikiOrEmbed(blocks)
  ) {
    return null
  }

  const single = !text.includes('\n') && blocks.length === 1 && blocks[0].kind === 'paragraph'
  if (single) {
    const paragraph = blocks[0]
    if (paragraph.kind !== 'paragraph') return null
    if (paragraph.content.length === 0) return null
    return { mode: 'inline', blocks, inlines: paragraph.content }
  }
  return { mode: 'block', blocks }
}

// —————————————————————————————— 4. Markdown 语法粘贴（经 irParse 直插，绕过 BN 有损转换） ——————————————————————————————

const CALLOUT_SYNTAX_RE = /^[ \t]{0,3}>[ \t]+\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/im
const HIGHLIGHT_SYNTAX_RE = /==[^\s=](?:[^=\n]*[^\s=])?==/
const IMAGE_SYNTAX_RE = /!\[[^\]\n]*\]\([^)\n]+\)/
const HTML_TABLE_START_RE = /^[ \t]{0,3}<table(?:\s|>)/im
const HTML_TABLE_END_RE = /<\/table>[ \t]*$/im
const ATX_HEADING_SYNTAX_RE = /^[ \t]{0,3}#{1,6}[ \t]+\S/m
const HR_SYNTAX_RE = /^[ \t]{0,3}(?:---|\*\*\*|___)[ \t]*$/m
const QUOTE_SYNTAX_RE = /^[ \t]{0,3}>[ \t]+\S/m
const LIST_SYNTAX_RE = /^[ \t]*(?:[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d+\.[ \t]+)\S/m
const INLINE_CODE_SYNTAX_RE = /`[^`\n]+`/
const BOLD_STAR_SYNTAX_RE = /\*\*[^\s*](?:[^*\n]*[^\s*])?\*\*/
const ITALIC_STAR_SYNTAX_RE = /(?<!\*)\*[^\s*](?:[^*\n]*[^\s*])?\*(?!\*)/
const STRIKE_SYNTAX_RE = /~~[^\s~](?:[^~\n]*[^\s~])?~~/
const SUP_SUB_SYNTAX_RE = /<sup>[^<\n]+<\/sup>|<sub>[^<\n]+<\/sub>/i

function hasGfmTableSyntax(text: string): boolean {
  if (!text.includes('|') || !text.includes('\n')) return false
  const lines = text.split(/\r?\n/)
  return lines.some((line) => /^\|.+\|[ \t]*$/.test(line)) && lines.some((line) => isTableRowDivider(line.trimEnd()))
}

function hasExplicitMarkdownSyntax(text: string, html: string | undefined): boolean {
  if (
    hasFencedCodeBlock(text) ||
    CALLOUT_SYNTAX_RE.test(text) ||
    HIGHLIGHT_SYNTAX_RE.test(text) ||
    IMAGE_SYNTAX_RE.test(text) ||
    (HTML_TABLE_START_RE.test(text) && HTML_TABLE_END_RE.test(text))
  ) {
    return true
  }
  // 富文本 HTML 剪贴板仅对上方强特征语法接管；其余仅在纯文本粘贴时触发，避免破坏 HTML 样式
  if ((html ?? '').trim()) return false
  return (
    ATX_HEADING_SYNTAX_RE.test(text) ||
    HR_SYNTAX_RE.test(text) ||
    QUOTE_SYNTAX_RE.test(text) ||
    LIST_SYNTAX_RE.test(text) ||
    hasGfmTableSyntax(text) ||
    INLINE_CODE_SYNTAX_RE.test(text) ||
    BOLD_STAR_SYNTAX_RE.test(text) ||
    ITALIC_STAR_SYNTAX_RE.test(text) ||
    STRIKE_SYNTAX_RE.test(text) ||
    SUP_SUB_SYNTAX_RE.test(text)
  )
}

function irBlocksHaveMarkdownStructure(blocks: IrBlock[]): boolean {
  for (const block of blocks) {
    if (block.kind !== 'paragraph') return true
    for (const inline of block.content) {
      if (inline.kind === 'text') {
        if (inline.marks.length > 0) return true
      } else if (!(inline.kind === 'link' && inline.bare === true)) {
        return true
      }
    }
  }
  return false
}

/**
 * 文本是否携带闭合的围栏代码块（``` 或 ~~~，CommonMark 口径行级配对）。
 * 闭合围栏才接管——未闭合的孤立 ``` 行常见于粘贴片段边缘，按普通文本放行更安全。
 */
export function hasFencedCodeBlock(text: string): boolean {
  let openFence: { marker: string; length: number } | null = null
  for (const line of text.split(/\r?\n/)) {
    const match = /^( {0,3})(`{3,}|~{3,})/.exec(line)
    if (!match) continue
    const marker = match[2][0]
    const length = match[2].length
    if (!openFence) {
      // 反引号围栏的 info 串不允许含反引号（CommonMark）
      if (marker === '`' && line.slice(match[0].length).includes('`')) continue
      openFence = { marker, length }
      continue
    }
    if (marker === openFence.marker && length >= openFence.length) return true
  }
  return false
}

export interface MarkdownPasteAnalysis {
  /**
   * inline：单行纯行内粘贴——`inlines` 直接行内插入不打断当前段落；
   * block：整板按块级插入，`blocks` 为 irParse 产物。
   */
  mode: 'inline' | 'block'
  /** irParse 产出的整板块序列 */
  blocks: IrBlock[]
  /** mode === 'inline' 时为段落内联内容 */
  inlines?: IrInline[]
}

/**
 * markdown 语法粘贴链的纯判定：
 * - 内部复制载荷 → null（BN 内部复制走 html 管线完整还原，不能经文本重解析）
 * - 命中围栏 / callout / 高亮 / 图片 / HTML 表格 / 纯文本 Markdown 语法且 irParse
 *   确认为结构化节点时接管（单行纯行内 → inline，否则 → block）
 * - 刻意不把 `_`/`__` 作为触发词，防止代码/变量名 `_private` / `__init__` 被误转斜体
 */
export function analyzeMarkdownPaste(input: MarkupPasteInput & { html?: string }): MarkdownPasteAnalysis | null {
  const { text } = input
  if (input.hasInternalPayload) return null
  if (!text || !hasExplicitMarkdownSyntax(text, input.html)) return null
  const blocks = parseMarkdownToIr(text).blocks
  if (blocks.length === 0) return null
  if (!irBlocksHaveMarkdownStructure(blocks)) return null

  const single = !text.includes('\n') && blocks.length === 1 && blocks[0].kind === 'paragraph'
  if (single) {
    const paragraph = blocks[0]
    if (paragraph.kind !== 'paragraph' || paragraph.content.length === 0) return null
    return { mode: 'inline', blocks, inlines: paragraph.content }
  }
  return { mode: 'block', blocks }
}

// —————————————————————————————— 4.5. Markdown 行内链接粘贴 ——————————————————————————————

/** 链接自身可见文本（嵌套链接/行内代码等递归拼接，用于空标签判定） */
function irInlineText(inlines: IrInline[]): string {
  return inlines
    .map((inline) => {
      switch (inline.kind) {
        case 'text':
          return inline.text
        case 'link':
          return irInlineText(inline.text)
        case 'inlineCode':
        case 'sup':
        case 'sub':
          return inline.text
        case 'wikiLink':
          return inline.display ?? inline.target
        default:
          return ''
      }
    })
    .join('')
}

/** 只把「有 URL 且标签非空」的链接视为可用链接：空链接语法按普通文本放行 */
function irInlinesContainLink(inlines: IrInline[]): boolean {
  return inlines.some(
    (inline) =>
      inline.kind === 'link' &&
      inline.bare !== true &&
      inline.url.trim() !== '' &&
      irInlineText(inline.text).trim() !== ''
  )
}

function irBlocksContainLink(blocks: IrBlock[]): boolean {
  for (const block of blocks) {
    if (
      block.kind === 'paragraph' ||
      block.kind === 'heading' ||
      block.kind === 'quote' ||
      block.kind === 'callout' ||
      block.kind === 'footnoteDef'
    ) {
      if (irInlinesContainLink(block.content)) return true
    }
    if (block.kind === 'listItem') {
      const walk = (item: typeof block): boolean =>
        irInlinesContainLink(item.content) || item.children.some(walk)
      if (walk(block)) return true
    }
    if (block.kind === 'table') {
      for (const row of block.rows) for (const cell of row) if (irInlinesContainLink(cell)) return true
    }
  }
  return false
}

export interface MarkdownLinkPasteAnalysis {
  /**
   * inline：单行纯行内粘贴——`inlines` 直接行内插入不打断当前段落；
   * block：整板按块级插入，`blocks` 为 irParse 产物。
   */
  mode: 'inline' | 'block'
  blocks: IrBlock[]
  /** mode === 'inline' 时为段落内联内容（blocks[0] 即该段落） */
  inlines?: IrInline[]
}

/**
 * Markdown 行内链接粘贴链（`[label](url)` / `[label](<url> "title")`）：
 * - 内部复制载荷 → null（BlockNote 内部 HTML 载荷完整还原，不能经文本重解析）；
 * - 粗筛无 `[label](` → null；
 * - irParse 后无任何链接节点 → null（粗筛误命中兜底）；
 * - 单行单段落 → inline 模式；其余 → block 模式。
 *
 * 该链必须先于裸链接链：链接语法内部含裸 URL，裸链链会把方括号留在文本里
 * （序列化后成为 `&#91;…&#93;` 实体）并把 URL 单独转成裸链，链接语法因此被破坏。
 */
export function analyzeMarkdownLinkPaste(input: MarkupPasteInput): MarkdownLinkPasteAnalysis | null {
  const { text } = input
  if (input.hasInternalPayload) return null
  if (!text || !MARKDOWN_LINK_SYNTAX_RE.test(text)) return null

  const blocks = parseMarkdownToIr(text).blocks
  if (blocks.length === 0) return null
  if (!irBlocksContainLink(blocks)) return null

  const single = !text.includes('\n') && blocks.length === 1 && blocks[0].kind === 'paragraph'
  if (single) {
    const paragraph = blocks[0]
    if (paragraph.kind !== 'paragraph' || paragraph.content.length === 0) return null
    return { mode: 'inline', blocks, inlines: paragraph.content }
  }
  return { mode: 'block', blocks }
}

// —————————————————————————————— 5. 裸链粘贴（移植 WorkbenchLinkPastePlugin） ——————————————————————————————

/** 整板只有裸链接（可多行多空格分隔）的判定——HTML 剪贴板放行的豁免条件（移植 isBareLinkOnly，逐字） */
export function isBareLinkOnly(text: string): boolean {
  let hasLink = false
  for (const line of text.split(/\r?\n/)) {
    let rest = line.trim()
    while (rest) {
      const match = matchBareLink(rest)
      if (!match || match.index !== 0) return false
      hasLink = true
      rest = rest.slice(match.length).trimStart()
    }
  }
  return hasLink
}

export interface BareLinkPasteAnalysis {
  /**
   * 展平的行内序列：bare 链接 IrInline + 普通 text，行间以 hardBreak(soft) 分隔
   * （对齐 $createNodesFromPlainText 的 LineBreakNode 分隔语义）。
   * 至少包含一个 bare 链接。
   */
  inlines: IrInline[]
}

export interface BareLinkPasteInput {
  text: string
  /** 剪贴板 text/html 内容（用于「含 HTML 放行默认」判定；空串/空白等同无 HTML） */
  html?: string
  /** 剪贴板是否携带编辑器内部复制载荷（见 MarkupPasteInput） */
  hasInternalPayload?: boolean
}

/**
 * 裸链粘贴链的纯判定（移植 $createNodesFromPlainText + 守卫）：
 * - 内部复制载荷 → null（由 BlockNote HTML 载荷完整还原；否则复制链接再粘贴
 *   会被文本重解析拆成裸链，链接语义丢失）
 * - 含 HTML 且非整板裸链 → null（放行默认富文本管线）
 * - 文本中无任何裸链 → null
 * - 代码块/行内代码/链接内的上下文排除由 decidePasteAction 的 context 层统一执行
 */
export function analyzeBareLinkPaste(input: BareLinkPasteInput): BareLinkPasteAnalysis | null {
  const { text } = input
  if (!text) return null
  if (input.hasInternalPayload) return null
  if ((input.html ?? '').trim() && !isBareLinkOnly(text)) return null

  const inlines: IrInline[] = []
  let hasLink = false
  const lines = text.split(/\r?\n/)

  lines.forEach((line, lineIndex) => {
    if (lineIndex > 0) inlines.push({ kind: 'hardBreak', style: 'soft' })

    let cursor = 0
    while (cursor < line.length) {
      const match = matchBareLink(line.slice(cursor))
      if (!match) {
        inlines.push({ kind: 'text', text: line.slice(cursor), marks: [] })
        break
      }

      if (match.index > 0) {
        inlines.push({ kind: 'text', text: line.slice(cursor, cursor + match.index), marks: [] })
      }

      inlines.push({
        kind: 'link',
        text: [{ kind: 'text', text: match.text, marks: [] }],
        url: match.url,
        bare: true
      })
      hasLink = true
      cursor += match.index + match.length
    }
  })

  return hasLink ? { inlines } : null
}

// —————————————————————————————— 5. 互让协议组合（pasteHandler 函数体的直接蓝本） ——————————————————————————————

/** 粘贴上下文（对齐现状三条文本链共同的选区排除守卫） */
export type PasteContext = 'normal' | 'codeBlock' | 'inlineCode' | 'link'

export interface PasteDecisionInput {
  /** clipboardData.files 的轻量投影 */
  files?: readonly PasteFileLike[]
  /** text/plain 内容 */
  text?: string
  /** text/html 内容 */
  html?: string
  /** 编辑器内部复制载荷标记 */
  hasInternalPayload?: boolean
  /** 当前光标上下文（代码块/行内代码/链接内的排除守卫） */
  context?: PasteContext
}

export type PasteDecision =
  | { kind: 'image'; analysis: ImagePasteAnalysis }
  | { kind: 'equation'; analysis: EquationPasteAnalysis }
  | { kind: 'markup'; analysis: MarkupPasteAnalysis }
  | { kind: 'markdown'; analysis: MarkdownPasteAnalysis }
  | { kind: 'markdownlink'; analysis: MarkdownLinkPasteAnalysis }
  | { kind: 'barelink'; analysis: BareLinkPasteAnalysis }
  | { kind: 'passthrough' }

function pasteContextBlocksTextChains(context: PasteContext): boolean {
  return context === 'codeBlock' || context === 'inlineCode' || context === 'link'
}

/**
 * 四条粘贴链的顺序分支组合（架构修正案 §8.4 的 pasteHandler 蓝本）：
 *
 * 1. `files` 非空：有 image/* → image 接管；无 image/* → passthrough
 *    （files 存在时文本链全部 bail——对齐现状守卫，纯文本不再被转换）。
 * 2. 文本链上下文排除（codeBlock/inlineCode/link）→ passthrough（图片链无此排除）。
 * 3. equation → markup → markdown（围栏）→ markdownlink → barelink 顺序判定，
 *    全部未命中 → passthrough。markdownlink 必须先于 barelink：
 *    `[label](https://…)` 里的裸 URL 不能脱离链接语法单独接管。
 *
 * 注意（现状 quirk 复刻）：equation 链不检查 hasInternalPayload，
 * 含 `$` 的编辑器内复制会被公式链截获降级为 markdown 重导入；
 * markup 链检查内部载荷并放行。
 */
export function decidePasteAction(input: PasteDecisionInput): PasteDecision {
  const files = input.files ?? []
  if (files.length > 0) {
    const imageAnalysis = analyzeImagePaste(files)
    if (imageAnalysis) return { kind: 'image', analysis: imageAnalysis }
    return { kind: 'passthrough' }
  }

  const text = input.text ?? ''
  if (!text) return { kind: 'passthrough' }

  const context = input.context ?? 'normal'
  if (pasteContextBlocksTextChains(context)) return { kind: 'passthrough' }

  const equation = analyzeEquationPaste(text)
  if (equation) return { kind: 'equation', analysis: equation }

  const markup = analyzeMarkupPaste({ text, hasInternalPayload: input.hasInternalPayload })
  if (markup) return { kind: 'markup', analysis: markup }

  const markdown = analyzeMarkdownPaste({
    text,
    html: input.html,
    hasInternalPayload: input.hasInternalPayload
  })
  if (markdown) return { kind: 'markdown', analysis: markdown }

  const markdownLink = analyzeMarkdownLinkPaste({ text, hasInternalPayload: input.hasInternalPayload })
  if (markdownLink) return { kind: 'markdownlink', analysis: markdownLink }

  const barelink = analyzeBareLinkPaste({
    text,
    html: input.html,
    hasInternalPayload: input.hasInternalPayload
  })
  if (barelink) return { kind: 'barelink', analysis: barelink }

  return { kind: 'passthrough' }
}
