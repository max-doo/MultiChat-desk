/**
 * 脚注编号引擎。
 *
 * 遍历 BlockNote document JSON（collectFootnoteStateFromBnDocument），规则：
 * - 跳过代码块与 pendingInsert 容器（含其内全部内容，暂存内容不计入占用）；
 * - footnoteDef 块直接取 props.footnoteId 与其内容的 Markdown 摘要；
 * - 保留「未转换段落定义行」回退扫描（FOOTNOTE_DEF_LINE_RE）；
 * - 文本扫描脚注引用时排除行内代码（inlineCode 原子与 code 样式文本）。
 *
 * markdown 源码扫描变体（collectFootnoteStateFromMarkdown）为纯字符串逻辑，
 * 供工具栏分配编号等不与编辑器绑定的场景使用。
 */
import { bnInlinesToIr } from '../core/irBlockNote'
import { serializeIrInline } from '../core/irSerialize'

/** GFM 脚注合法编号：非空，且不含空白字符、右方括号与冒号 */
export const FOOTNOTE_ID_VALID_RE = /^[^\]\s:]+$/

/** 脚注定义行完整匹配：允许最多 3 个前导空格 */
export const FOOTNOTE_DEF_LINE_RE = /^[ \t]{0,3}\[\^([^\]\s:]+)\]:[ \t]*(.*)$/

/** 脚注定义行前缀匹配：用于输入规则剥离 `[^id]: ` */
export const FOOTNOTE_DEF_PREFIX_RE = /^[ \t]{0,3}\[\^([^\]\s:]+)\]:[ \t]*/

/** 行内脚注引用匹配（排除紧跟冒号的定义标记） */
export const FOOTNOTE_REF_MATCH_RE = /\[\^([^\]\s:]+)\](?!:)/
export const FOOTNOTE_REF_TOKEN_RE = /\[\^([^\]\s:]+)\](?!:)/g

const FRONTMATTER_STRIP_RE = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/

export interface FootnoteUsageSnapshot {
  refIds: Set<string>
  defIds: Set<string>
  usedIds: Set<string>
  /** 已有定义的 Markdown 摘要（按 GFM First Definition Wins 保留首条定义） */
  definitions: Map<string, string>
  nextId: string
}

export function isValidFootnoteId(id: string): boolean {
  return FOOTNOTE_ID_VALID_RE.test(id)
}

/**
 * 计算下一个可用递增数字编号：
 * 取现有纯数字编号最大值 + 1，并跳过任何已占用编号，保证不撞号也不倒挂。
 */
export function computeNextFootnoteId(usedIds: Iterable<string>): string {
  const usedSet = usedIds instanceof Set ? usedIds : new Set(usedIds)
  let maxNumeric = 0
  for (const id of usedSet) {
    if (!/^\d+$/.test(id)) continue
    const parsed = Number.parseInt(id, 10)
    if (Number.isSafeInteger(parsed) && parsed > maxNumeric) {
      maxNumeric = parsed
    }
  }
  let candidate = maxNumeric + 1
  while (usedSet.has(String(candidate))) {
    candidate++
  }
  return String(candidate)
}

/** 移除单行内的反引号行内代码片段，避免把示例代码里的 `[^1]` 误算作脚注 */
function stripInlineCodeSpans(line: string): string {
  return line.replace(/(`+)([^`\n]*?)\1/g, (match) => ' '.repeat(match.length))
}

function scanRefTokens(text: string, refIds: Set<string>, usedIds: Set<string>): void {
  const cleaned = stripInlineCodeSpans(text)
  FOOTNOTE_REF_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = FOOTNOTE_REF_TOKEN_RE.exec(cleaned)) !== null) {
    const id = match[1]
    if (!id) continue
    refIds.add(id)
    usedIds.add(id)
  }
}

/**
 * 从 Markdown 源码采集脚注占用状态与现有定义摘要（跳过 Frontmatter 与围栏代码块）。
 * 与历史实现逐字一致：纯字符串逻辑，不依赖编辑器模型。
 */
export function collectFootnoteStateFromMarkdown(markdown: string): FootnoteUsageSnapshot {
  const refIds = new Set<string>()
  const defIds = new Set<string>()
  const usedIds = new Set<string>()
  const definitions = new Map<string, string>()

  const withoutBom = markdown.startsWith('\uFEFF') ? markdown.slice(1) : markdown
  const body = withoutBom.replace(FRONTMATTER_STRIP_RE, '')
  const lines = body.split(/\r?\n/)

  let fence: { char: string; length: number } | null = null
  for (const line of lines) {
    const fenceMatch = line.match(FENCE_RE)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      if (!fence) {
        fence = { char: marker[0], length: marker.length }
      } else if (marker[0] === fence.char && marker.length >= fence.length) {
        fence = null
      }
      continue
    }
    if (fence) continue

    const defMatch = line.match(FOOTNOTE_DEF_LINE_RE)
    if (defMatch) {
      const id = defMatch[1]
      const content = defMatch[2].trim()
      defIds.add(id)
      usedIds.add(id)
      if (!definitions.has(id)) {
        definitions.set(id, content)
      }
      scanRefTokens(defMatch[2], refIds, usedIds)
      continue
    }

    scanRefTokens(line, refIds, usedIds)
  }

  return {
    refIds,
    defIds,
    usedIds,
    definitions,
    nextId: computeNextFootnoteId(usedIds)
  }
}

// —— BlockNote document JSON 遍历变体 ——

/** 结构无关的最小类型（避免在纯逻辑层强耦合 @blocknote/core 类型） */
interface BnInlineLike {
  type: string
  text?: string
  props?: Record<string, unknown>
  styles?: Record<string, unknown>
  content?: BnInlineLike[] | string
}

/** 表格单元格三形态：inline 数组 / tableCell 对象（content 数组）/ 纯字符串，
 * 与 irBlockNote.bnCellToIrInline 的兼容口径一致（BN 0.57 document JSON 中
 * 原生表格单元格是 tableCell 对象形态，非裸 inline 数组）。 */
type BnTableCellLike =
  | BnInlineLike[]
  | string
  | { type?: string; props?: Record<string, unknown>; content?: BnInlineLike[] | string }

interface BnBlockLike {
  type: string
  props?: Record<string, unknown>
  content?: BnInlineLike[] | string | { rows?: Array<{ cells?: unknown[] }> }
  children?: BnBlockLike[]
}

/** 把 BN 行内内容还原为可编辑、可回写的 Markdown 摘要 */
function inlineContentToMarkdown(content: unknown): string {
  return serializeIrInline(bnInlinesToIr(content)).trim()
}

/** 旧式未转换定义行识别需要保留字面方括号，不能被 Markdown 序列化转义 */
function inlineContentToPlainText(content: BnInlineLike[] | string | undefined): string {
  if (!content) return ''
  if (typeof content === 'string') return content
  let out = ''
  for (const item of content) {
    if (item.type === 'text') {
      out += item.text ?? ''
    } else if (item.type === 'hardBreak' || item.type === 'lineBreak') {
      out += '\n'
    } else if (typeof item.content === 'string') {
      out += item.content
    } else if (Array.isArray(item.content)) {
      out += inlineContentToPlainText(item.content)
    }
  }
  return out
}

/** 扫描行内内容里的脚注引用与「未转换定义行」回退 */
function scanInlineContent(
  content: BnInlineLike[] | string | { content?: BnInlineLike[] | string } | undefined,
  refIds: Set<string>,
  usedIds: Set<string>,
  defIds: Set<string>,
  definitions: Map<string, string>,
  scanDefLines: boolean
): void {
  if (!content) return
  if (typeof content === 'string') {
    scanRefTokens(content, refIds, usedIds)
    return
  }
  if (!Array.isArray(content)) {
    // tableCell 对象形态（{type:'tableCell', content:[...]}）：下钻取行内数组；
    // 其余非数组形态视为空，绝不可 for..of 裸对象（TypeError: content is not iterable）
    const nested = (content as { content?: BnInlineLike[] | string }).content
    if (!nested) return
    scanInlineContent(nested, refIds, usedIds, defIds, definitions, scanDefLines)
    return
  }
  for (const item of content) {
    if (item.type === 'footnoteRef') {
      const id = typeof item.props?.footnoteId === 'string' ? item.props.footnoteId : ''
      if (id) {
        refIds.add(id)
        usedIds.add(id)
      }
      continue
    }
    if (item.type === 'text') {
      // code 样式文本对应 上游的 hasFormat('code') 排除语义
      if (item.styles?.code) continue
      scanRefTokens(item.text ?? '', refIds, usedIds)
      continue
    }
    // inlineCode 原子内部原文不扫描（示例代码里的 [^1] 不算脚注）
  }

  // 「未转换段落定义行」回退：行内内容还原为多行纯文本后逐行匹配
  if (scanDefLines) {
    const lines = inlineContentToPlainText(content).split(/\r?\n/)
    for (const line of lines) {
      const defMatch = line.match(FOOTNOTE_DEF_LINE_RE)
      if (defMatch) {
        const id = defMatch[1]
        defIds.add(id)
        usedIds.add(id)
        if (!definitions.has(id)) {
          definitions.set(id, defMatch[2].trim())
        }
      }
    }
  }
}

/**
 * 从当前 BlockNote document JSON 采集脚注占用状态。
 * 直读、无防抖延迟语义：
 * 调用方传入 editor.document 快照即可，无编辑器实例依赖。
 */
export function collectFootnoteStateFromBnDocument(document: unknown): FootnoteUsageSnapshot {
  const refIds = new Set<string>()
  const defIds = new Set<string>()
  const usedIds = new Set<string>()
  const definitions = new Map<string, string>()

  const scanBlock = (block: BnBlockLike): void => {
    // 代码块与 pending 容器整体跳过（含其 children）
    if (block.type === 'codeBlock' || block.type === 'pendingInsert') return

    if (block.type === 'footnoteDef') {
      const id = typeof block.props?.footnoteId === 'string' ? block.props.footnoteId : ''
      if (id) {
        defIds.add(id)
        usedIds.add(id)
        if (!definitions.has(id)) {
          definitions.set(id, inlineContentToMarkdown(block.content))
        }
      }
      // 定义内容内可再含引用：继续扫描行内内容（不回退定义行）
      scanInlineContent(block.content as BnInlineLike[] | undefined, refIds, usedIds, defIds, definitions, false)
    } else if (block.type === 'table') {
      // 表格单元格递归扫描行内内容
      const content = block.content as { rows?: Array<{ cells?: unknown[] }> } | undefined
      for (const row of content?.rows ?? []) {
        for (const cell of row.cells ?? []) {
          scanInlineContent(cell as BnTableCellLike, refIds, usedIds, defIds, definitions, false)
        }
      }
    } else {
      // paragraph/heading/quote/listItem 等 inline 内容块
      scanInlineContent(block.content as BnInlineLike[] | undefined, refIds, usedIds, defIds, definitions, true)
    }

    for (const child of block.children ?? []) {
      scanBlock(child)
    }
  }

  if (Array.isArray(document)) {
    for (const block of document as BnBlockLike[]) {
      scanBlock(block)
    }
  }

  return {
    refIds,
    defIds,
    usedIds,
    definitions,
    nextId: computeNextFootnoteId(usedIds)
  }
}
