/**
 * Markdown → IR 单遍行扫描解析器（纯函数、无编辑器依赖）。
 *
 * 语义对齐目标：上游 `$convertFromMarkdownString` + 全部自定义 transformer
 * 的导入行为（以实证为准），但切块直接产出字节锚点。
 *
 * 已确认的行为边界（实证为准）：
 * - 单行 `$$x$$` 不识别为公式块（保持普通段落文本）
 * - `>x` 无空格不识别为引用（保持普通段落文本）
 * - 缩进代码块（4 空格）不识别（保持普通段落文本）
 * - `~~~` 波浪线围栏不识别（保持普通段落文本）
 * - Setext 标题 / 参考式链接 / `<https://>` 自动链接 / 多行 HTML 注释不识别
 * - 识别失败的形态一律不产生特殊节点，其无损完全靠 rawText 透传
 */
import type {
  IrAlertType,
  IrBlock,
  IrInline,
  IrListItemBlock,
  IrListType,
  IrMark,
  IrParseResult,
  IrTableBlock
} from './irTypes'
import { normalizeWorkbenchLocalFileLink } from '../../workbenchLinks'
import { FILE_EMBED_LINE_RE, parseFileEmbedSyntax } from '../nodes/fileEmbedUtils'

// —————————————————————————————— 正则族（与 上游 transformer / markdownSourceMap 同源） ——————————————————————————————

const ORDERED_LIST_REGEX = /^(\s*)(\d{1,})\.\s/
const UNORDERED_LIST_REGEX = /^(\s*)[-*+]\s/
const CHECK_LIST_REGEX = /^(\s*)(?:[-*+]\s)?\s?(\[(\s|x)?\])\s/i
const HEADING_REGEX = /^(#{1,6})\s/
const QUOTE_REGEX = /^>\s/
const CODE_START_REGEX = /^([ \t]*`{3,})([\w-]+)?[ \t]?/
const CODE_SINGLE_LINE_REGEX = /^[ \t]*```[^`]+(?:(?:`{1,2}|`{4,})[^`]+)*```(?:[^`]|$)/
const HR_REGEX = /^(---|\*\*\*|___)\s?$/
const IMAGE_BLOCK_REGEX =
  /^[ \t]{0,3}!\[([^\]]*)\]\([ \t]*(?:<([^>\n]*[^\s>\n][^>\n]*)>|((?:[^\s()]|\([^()\n]*\))(?:[^()\n]|\([^()\n]*\))*?))(?:[ \t]+(?:"([^"\n]*)"|'([^'\n]*)'))?[ \t]*\)(\{[^}\n]+\})?[ \t]*$/
const TABLE_ROW_REGEX = /^(?:\|)(.+)(?:\|)\s?$/
const BLOCK_EQUATION_START_REGEX = /^\$\$/
const BLOCK_EQUATION_END_REGEX = /^\$\$\s*$/
const FOOTNOTE_DEF_LINE_RE = /^[ \t]{0,3}\[\^([^\]\s:]+)\]:[ \t]*(.*)$/
const FENCE_SCAN_RE = /^\s{0,3}(`{3,}|~{3,})/
/**
 * GFM alert 标记行：`[!TYPE]` 独占一行（允许尾随空白），大小写不敏感。
 * GitHub/Obsidian 警报块契约——只有「去掉 `> ` 前缀后的第一内容行」整行
 * 恰为该标记时，整个 quote 段才升级为 callout 块；`> [!NOTE] 内容` 同行
 * 写法不是 alert 形态，按普通引用保留 `[!NOTE]` 字面文本（与 GitHub 一致）。
 */
const ALERT_MARKER_LINE_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/i

// —————————————————————————————— 行模型 ——————————————————————————————

interface ScanLine {
  /** 行文本（不含 EOL） */
  text: string
  /** 行文本在 body 中的起始偏移 */
  start: number
  /** 行文本结束偏移（即 EOL 开始处；无 EOL 时为 body 末尾） */
  textEnd: number
  /** 行尾 EOL 原样（'' / '\n' / '\r\n' / '\r'） */
  eol: string
  /** 含 EOL 的行结束偏移 */
  end: number
}

function splitLines(body: string): ScanLine[] {
  const lines: ScanLine[] = []
  let lineStart = 0
  let i = 0
  while (i < body.length) {
    const ch = body[i]
    if (ch === '\r' || ch === '\n') {
      const eol = ch === '\r' && body[i + 1] === '\n' ? '\r\n' : ch
      lines.push({ text: body.slice(lineStart, i), start: lineStart, textEnd: i, eol, end: i + eol.length })
      i += eol.length
      lineStart = i
    } else {
      i++
    }
  }
  if (lineStart < body.length) {
    lines.push({ text: body.slice(lineStart), start: lineStart, textEnd: body.length, eol: '', end: body.length })
  }
  return lines
}

// —————————————————————————————— 工具 ——————————————————————————————

/**
 * CommonMark 表格分隔行：`| --- | :--: |` 形态（手写扫描，结构同 @lexical/markdown isTableRowDivider）。
 * GFM 要求分隔行每个单元格至少一个 `-`：全空行（`|  |  |`）是内容行，不得判为分隔行
 * ——否则空表格往返时数据行会被吞成「表头分隔」并把前一行误标为表头。
 */
export function isTableRowDivider(line: string): boolean {
  if (line[0] !== '|') return false
  const length = line.length
  let i = 1
  let cells = 0
  while (i < length) {
    let j = i
    if (line[j] === ' ') j++
    if (line[j] === ':') j++
    const dashStart = j
    while (line[j] === '-') j++
    const hasDash = j > dashStart
    if (line[j] === ':') j++
    if (line[j] === ' ') j++
    if (line[j] !== '|') break
    if (!hasDash) return false
    cells++
    i = j + 1
  }
  return cells > 0 && (i === length || (i === length - 1 && /\s/.test(line[i])))
}

function getListLineType(line: string): 'check' | 'bullet' | 'number' | null {
  if (CHECK_LIST_REGEX.test(line)) return 'check'
  if (UNORDERED_LIST_REGEX.test(line)) return 'bullet'
  if (ORDERED_LIST_REGEX.test(line)) return 'number'
  return null
}

function getListLeadingSpaces(line: string): number {
  const m = line.match(/^(\s*)/)
  if (!m) return 0
  let count = 0
  for (const ch of m[1]) {
    count += ch === '\t' ? 4 : 1
  }
  return count
}

function isSpecialBlockLine(line: string): boolean {
  return (
    line.trim() === '' ||
    HEADING_REGEX.test(line) ||
    QUOTE_REGEX.test(line) ||
    HR_REGEX.test(line) ||
    IMAGE_BLOCK_REGEX.test(line) ||
    (FILE_EMBED_LINE_RE.test(line) &&
      parseFileEmbedSyntax((line.match(FILE_EMBED_LINE_RE) as RegExpMatchArray)[1]) !== null) ||
    TABLE_ROW_REGEX.test(line) ||
    CODE_START_REGEX.test(line) ||
    CODE_SINGLE_LINE_REGEX.test(line) ||
    BLOCK_EQUATION_START_REGEX.test(line) ||
    FOOTNOTE_DEF_LINE_RE.test(line) ||
    getListLineType(line) !== null
  )
}

// —————————————————————————————— span 扫描（与 markdownSourceMap.scanMarkdownSourceBlocks 同源） ——————————————————————————————

type SpanKind =
  | 'paragraph'
  | 'heading'
  | 'quote'
  | 'code'
  | 'list'
  | 'table'
  | 'image'
  | 'equation'
  | 'footnote-def'
  | 'hr'
  | 'html-table'
  | 'file-embed'

interface Span {
  kind: SpanKind
  startLine: number
  endLine: number
  listType?: 'check' | 'bullet' | 'number'
}

function scanSpans(lines: ScanLine[]): Span[] {
  const spans: Span[] = []
  const len = lines.length
  let fence: { char: string; length: number } | null = null
  // html 表格的围栏上下文需要在逐行推进时跟踪（等价 prepareBodyWithLineMap 的前向扫描）
  const inFenceAtLine: boolean[] = new Array<boolean>(len).fill(false)
  for (let i = 0; i < len; i++) {
    inFenceAtLine[i] = fence !== null
    const m = lines[i].text.match(FENCE_SCAN_RE)
    if (m) {
      const marker = m[1]
      if (!fence) fence = { char: marker[0], length: marker.length }
      else if (marker[0] === fence.char && marker.length >= fence.length) fence = null
    }
  }

  const htmlTableAt = new Map<number, number>()
  for (let i = 0; i < len; i++) {
    if (inFenceAtLine[i]) continue
    if (!/^\s{0,3}<table(?:\s|>)/i.test(lines[i].text)) continue
    let endLineIndex = -1
    let closingIndex = -1
    for (let cursor = i; cursor < len; cursor++) {
      const found = lines[cursor].text.toLowerCase().indexOf('</table>')
      if (found >= 0) {
        endLineIndex = cursor
        closingIndex = found + '</table>'.length
        break
      }
    }
    if (endLineIndex < 0) continue
    const trailing = lines[endLineIndex].text.slice(closingIndex)
    if (trailing.trim()) continue
    htmlTableAt.set(i, endLineIndex)
    i = endLineIndex
  }

  for (let i = 0; i < len; i++) {
    const line = lines[i].text

    const htmlEnd = htmlTableAt.get(i)
    if (htmlEnd !== undefined) {
      spans.push({ kind: 'html-table', startLine: i, endLine: htmlEnd })
      i = htmlEnd
      continue
    }

    if (line.trim() === '') continue

    if (BLOCK_EQUATION_START_REGEX.test(line)) {
      // 单行 `$$x$$` 不识别（实证：multiline end 正则要求 `$$` 独占行——保持文本透传）
      let endIdx = -1
      for (let j = i + 1; j < len; j++) {
        if (BLOCK_EQUATION_END_REGEX.test(lines[j].text)) {
          endIdx = j
          break
        }
      }
      if (endIdx >= 0) {
        spans.push({ kind: 'equation', startLine: i, endLine: endIdx })
        i = endIdx
        continue
      }
      // 未闭合的 `$$` 行不是公式块，落入普通段落
    }

    if (CODE_SINGLE_LINE_REGEX.test(line)) {
      spans.push({ kind: 'code', startLine: i, endLine: i })
      continue
    }
    const codeOpen = line.match(CODE_START_REGEX)
    if (codeOpen) {
      const fenceLen = codeOpen[1].trim().length
      const afterFence = line.slice(codeOpen[1].length)
      const singleEnd = new RegExp('`{' + fenceLen + ',}$')
      if (singleEnd.test(afterFence)) {
        spans.push({ kind: 'code', startLine: i, endLine: i })
        continue
      }
      // 闭合围栏允许尾随空白（扫描器专门兼容，否则后续整篇被吞进代码块）
      const multiEnd = new RegExp('^[ \\t]*`{' + fenceLen + ',}[ \\t]*$')
      let endIdx = len - 1
      for (let j = i + 1; j < len; j++) {
        if (multiEnd.test(lines[j].text)) {
          endIdx = j
          break
        }
      }
      spans.push({ kind: 'code', startLine: i, endLine: endIdx })
      i = endIdx
      continue
    }

    if (HEADING_REGEX.test(line)) {
      spans.push({ kind: 'heading', startLine: i, endLine: i })
      continue
    }
    if (HR_REGEX.test(line)) {
      spans.push({ kind: 'hr', startLine: i, endLine: i })
      continue
    }
    if (IMAGE_BLOCK_REGEX.test(line)) {
      spans.push({ kind: 'image', startLine: i, endLine: i })
      continue
    }
    const embedMatch = line.match(FILE_EMBED_LINE_RE)
    if (embedMatch && parseFileEmbedSyntax(embedMatch[1]) !== null) {
      spans.push({ kind: 'file-embed', startLine: i, endLine: i })
      continue
    }
    if (FOOTNOTE_DEF_LINE_RE.test(line)) {
      spans.push({ kind: 'footnote-def', startLine: i, endLine: i })
      continue
    }

    if (TABLE_ROW_REGEX.test(line)) {
      let endIdx = i
      while (endIdx + 1 < len && !htmlTableAt.has(endIdx + 1) && TABLE_ROW_REGEX.test(lines[endIdx + 1].text)) {
        endIdx++
      }
      spans.push({ kind: 'table', startLine: i, endLine: endIdx })
      i = endIdx
      continue
    }

    if (QUOTE_REGEX.test(line)) {
      let endIdx = i
      while (endIdx + 1 < len) {
        if (htmlTableAt.has(endIdx + 1)) break
        const next = lines[endIdx + 1].text
        if (QUOTE_REGEX.test(next)) {
          endIdx++
          continue
        }
        if (!isSpecialBlockLine(next)) {
          endIdx++
          continue
        }
        break
      }
      spans.push({ kind: 'quote', startLine: i, endLine: endIdx })
      i = endIdx
      continue
    }

    const listType = getListLineType(line)
    if (listType !== null) {
      let endIdx = i
      while (endIdx + 1 < len) {
        if (htmlTableAt.has(endIdx + 1)) break
        const next = lines[endIdx + 1].text
        const nextListType = getListLineType(next)
        if (nextListType !== null) {
          const indent = getListLeadingSpaces(next)
          if (nextListType === listType || indent > 0) {
            endIdx++
            continue
          }
          break
        }
        if (next.trim() === '') {
          // 跨越空行探看下一非空行是否仍属同一列表（松散列表）
          let k = endIdx + 2
          while (k < len && !htmlTableAt.has(k) && lines[k].text.trim() === '') {
            k++
          }
          if (k < len && !htmlTableAt.has(k)) {
            const afterBlankType = getListLineType(lines[k].text)
            if (
              afterBlankType !== null &&
              (afterBlankType === listType || getListLeadingSpaces(lines[k].text) > 0)
            ) {
              endIdx = k
              continue
            }
          }
          break
        }
        if (!isSpecialBlockLine(next)) {
          endIdx++
          continue
        }
        break
      }
      spans.push({ kind: 'list', startLine: i, endLine: endIdx, listType })
      i = endIdx
      continue
    }

    let endIdx = i
    while (endIdx + 1 < len) {
      if (htmlTableAt.has(endIdx + 1) || isSpecialBlockLine(lines[endIdx + 1].text)) break
      endIdx++
    }
    spans.push({ kind: 'paragraph', startLine: i, endLine: endIdx })
    i = endIdx
  }

  return spans
}

// —————————————————————————————— 转义/实体（移植 @lexical/markdown utils） ——————————————————————————————

function decodeCharacterReference(digits: string | undefined, hex: string | undefined): string {
  const codePoint = digits !== undefined ? Number(digits) : parseInt(hex as string, 16)
  return codePoint === 0 || (codePoint >= 0xd800 && codePoint <= 0xdfff) || codePoint > 0x10ffff
    ? '�'
    : String.fromCodePoint(codePoint)
}

export function unescapeText(value: string): string {
  return value.replace(
    /\\([!-/:-@[-`{-~])|&#(?:(\d{1,7})|[xX]([\da-fA-F]{1,6}));/g,
    (_match, escaped: string | undefined, digits: string | undefined, hex: string | undefined) =>
      escaped ?? decodeCharacterReference(digits, hex)
  )
}

export function isEscaped(text: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) {
    backslashes++
  }
  return backslashes % 2 === 1
}

// —————————————————————————————— 行内代码 span（移植 scanCodeSpans） ——————————————————————————————

export interface CodeSpan {
  startIndex: number
  endIndex: number
  content: string
}

export function scanCodeSpans(text: string): CodeSpan[] {
  const runs: { index: number; length: number }[] = []
  let i = 0
  while (i < text.length) {
    if (text[i] === '`') {
      let length = 1
      while (i + length < text.length && text[i + length] === '`') {
        length++
      }
      runs.push({ index: i, length })
      i += length
    } else {
      i++
    }
  }

  const spans: CodeSpan[] = []
  let openIdx = 0
  while (openIdx < runs.length) {
    const opener = runs[openIdx]
    if (isEscaped(text, opener.index)) {
      openIdx++
      continue
    }
    let closeIdx = -1
    for (let c = openIdx + 1; c < runs.length; c++) {
      if (runs[c].length === opener.length) {
        closeIdx = c
        break
      }
    }
    if (closeIdx === -1) {
      openIdx++
      continue
    }
    const closer = runs[closeIdx]
    let content = text.slice(opener.index + opener.length, closer.index)
    if (content.length >= 2 && content.startsWith(' ') && content.endsWith(' ') && /[^ ]/.test(content)) {
      content = content.slice(1, -1)
    }
    spans.push({ content, endIndex: closer.index + closer.length, startIndex: opener.index })
    openIdx = closeIdx + 1
  }
  return spans
}

// —————————————————————————————— emphasis delimiter 机器（沿用 importTextFormatTransformer） ——————————————————————————————

const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\]^_`{|}~]/
const WHITESPACE = /\s/

/** 注册的格式标签（与 TEXT_FORMAT_TRANSFORMERS 同序）：tag → 格式组 */
const TEXT_FORMAT_TAGS: ReadonlyArray<{ tag: string; formats: readonly ('bold' | 'italic' | 'strike' | 'highlight' | 'code')[] }> = [
  { tag: '`', formats: ['code'] },
  { tag: '***', formats: ['bold', 'italic'] },
  { tag: '___', formats: ['bold', 'italic'] },
  { tag: '**', formats: ['bold'] },
  { tag: '__', formats: ['bold'] },
  { tag: '==', formats: ['highlight'] },
  { tag: '*', formats: ['italic'] },
  { tag: '_', formats: ['italic'] },
  { tag: '~~', formats: ['strike'] }
]

interface Delimiter {
  index: number
  char: string
  length: number
  canOpen: boolean
  canClose: boolean
  active: boolean
}

function isFlanking(text: string, index: number, length: number, isLeft: boolean): boolean {
  const charBefore = text[index - 1]
  const charAfter = text[index + length]
  const [primary, secondary] = isLeft ? [charAfter, charBefore] : [charBefore, charAfter]
  if (primary === undefined || WHITESPACE.test(primary)) {
    return false
  }
  if (!PUNCTUATION.test(primary)) {
    return true
  }
  return secondary === undefined || WHITESPACE.test(secondary) || PUNCTUATION.test(secondary)
}

function canEmphasis(char: string, text: string, index: number, length: number, isOpen: boolean): boolean {
  if (!isFlanking(text, index, length, isOpen)) {
    return false
  }
  if (char === '*') {
    return true
  }
  if (char === '_') {
    if (!isFlanking(text, index, length, !isOpen)) {
      return true
    }
    const adjacentChar = isOpen ? text[index - 1] : text[index + length]
    return adjacentChar !== undefined && PUNCTUATION.test(adjacentChar)
  }
  return true
}

function scanDelimiters(text: string, excludeRanges: { start: number; end: number }[]): Delimiter[] {
  const delimiters: Delimiter[] = []
  const delimiterChars = new Set(['*', '_', '=', '~'])
  const isInExcludedRange = (index: number): boolean =>
    excludeRanges.some((range) => index >= range.start && index < range.end)

  let i = 0
  while (i < text.length) {
    const char = text[i]
    if (!delimiterChars.has(char) || isEscaped(text, i) || isInExcludedRange(i)) {
      i++
      continue
    }
    let len = 1
    while (i + len < text.length && text[i + len] === char) {
      len++
    }
    const canOpen = canEmphasis(char, text, i, len, true)
    const canClose = canEmphasis(char, text, i, len, false)
    if (canOpen || canClose) {
      delimiters.push({ active: true, canClose, canOpen, char, index: i, length: len })
    }
    i += len
  }
  return delimiters
}

interface EmphasisMatch {
  startIndex: number
  endIndex: number
  tag: string
  content: string
}

function processEmphasis(text: string, delimiters: Delimiter[]): EmphasisMatch | null {
  const openersBottom: Record<string, number> = {}
  let currentPos = 0
  let result: EmphasisMatch | null = null
  const tagList = TEXT_FORMAT_TAGS.map((t) => t.tag)

  while (currentPos < delimiters.length) {
    const closer = delimiters[currentPos]
    if (!closer.active || !closer.canClose || closer.length === 0) {
      currentPos++
      continue
    }

    const bottomKey = `${closer.char}${closer.canOpen}${closer.length % 3}`
    const bottom = openersBottom[bottomKey] ?? -1
    let foundOpener = false

    for (let openIdx = currentPos - 1; openIdx > bottom; openIdx--) {
      const opener = delimiters[openIdx]
      if (!opener.active || !opener.canOpen || opener.length === 0 || opener.char !== closer.char) {
        continue
      }
      if (opener.canClose || closer.canOpen) {
        const sum = opener.length + closer.length
        if (sum % 3 === 0 && opener.length % 3 !== 0 && closer.length % 3 !== 0) {
          continue
        }
      }

      const maxLen = Math.min(opener.length, closer.length)
      const matchedTag = tagList
        .filter((t) => t[0] === opener.char && t.length <= maxLen && t !== '`')
        .sort((a, b) => b.length - a.length)[0]
      if (!matchedTag) {
        continue
      }

      foundOpener = true
      const matchLen = matchedTag.length
      const match: EmphasisMatch = {
        content: text.slice(opener.index + opener.length, closer.index),
        endIndex: closer.index + matchLen,
        startIndex: opener.index + (opener.length - matchLen),
        tag: matchedTag
      }
      if (
        !result ||
        match.startIndex < result.startIndex ||
        (match.startIndex === result.startIndex && match.endIndex > result.endIndex)
      ) {
        result = match
      }

      for (let j = openIdx + 1; j < currentPos; j++) {
        delimiters[j].active = false
      }
      opener.length -= matchLen
      closer.length -= matchLen
      opener.active = opener.length > 0
      if (closer.length > 0) {
        closer.index += matchLen
      } else {
        closer.active = false
        currentPos++
      }
      break
    }

    if (!foundOpener) {
      openersBottom[bottomKey] = currentPos - 1
      if (!closer.canOpen) {
        closer.active = false
      }
      currentPos++
    }
  }
  return result
}

function findOutermostTextFormat(text: string): { match: EmphasisMatch; isCodeSpan: boolean } | null {
  let codeMatch: EmphasisMatch | null = null
  const excludeRanges: { start: number; end: number }[] = []
  const codeSpans = scanCodeSpans(text)
  for (const span of codeSpans) {
    if (!codeMatch) {
      codeMatch = { content: span.content, endIndex: span.endIndex, startIndex: span.startIndex, tag: '`' }
    }
    excludeRanges.push({ end: span.endIndex, start: span.startIndex })
  }

  const delimiters = scanDelimiters(text, excludeRanges)
  const emphasisMatch = delimiters.length > 0 ? processEmphasis(text, delimiters) : null

  if (codeMatch && emphasisMatch) {
    if (emphasisMatch.startIndex <= codeMatch.startIndex && emphasisMatch.endIndex >= codeMatch.endIndex) {
      return { match: emphasisMatch, isCodeSpan: false }
    }
    return { match: codeMatch, isCodeSpan: true }
  }
  if (codeMatch) return { match: codeMatch, isCodeSpan: true }
  if (emphasisMatch) return { match: emphasisMatch, isCodeSpan: false }
  return null
}

// —————————————————————————————— text-match transformer 族（移植自定义 transformer 语义） ——————————————————————————————

const INLINE_EQUATION_RE = /(?<!\$)\$([^$\n]|[^$\n][^$\n]*[^$\n ])\$(?!\$)/
const FOOTNOTE_REF_RE = /\[\^([^\]\s:]+)\](?!:)/
const WIKI_LINK_RE = /\[\[([^\]\n]+)\]\]/
const SUPERSCRIPT_RE = /<sup>([^<]+)<\/sup>/
const SUBSCRIPT_RE = /<sub>([^<]+)<\/sub>/
const HTML_COMMENT_INLINE_RE = /<!--[\s\S]*?-->/
const CITATION_BRACKET_RE = /\[[^\]\n]*@[^\]\n]*\]/
const CITATION_KEY_SCAN_RE = /@([\p{L}\p{N}_][\p{L}\p{N}_:.#$%&+?<>~/-]*)/u
const BARE_URL_REGEXP =
  /(?<![\w@.-])(?:https?:\/\/|www\.)[^\s<>"'`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。！？；：、（）【】「」《》]+/iu
const BARE_URL_TRAILING_PUNCTUATION = /[.,;:!?'"…]+$/
// 与 @lexical/markdown LINK.importRegExp 逐字一致
const LINK_IMPORT_RE =
  /(?:\[(.+?)\])(?:\(\s*(?:(?:<((?:\\.|[^<>\n\\])*)>|((?!<)(?:\\[^\s]|\\(?=\s)|\((?:\\[^\s]|[^\s()\\]|\((?:\\[^\s]|[^\s()\\]|\((?:\\[^\s]|[^\s()\\])*\))*\))*\)|[^\s()\\])+))(?:\s+(?:"((?:[^"]*\\")*[^"]*)"|'((?:[^']*\\')*[^']*)'|\(((?:\\.|[^()\\])*)\)))?\s*)?\))/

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

/** 移植上游 @lexical/link formatUrl */
function formatUrl(url: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url
  if (/^[/#.]/.test(url)) return url
  if (url.includes('@')) return `mailto:${url}`
  if (PHONE_NUMBER_REGEX.test(url)) return `tel:${url}`
  return `https://${url}`
}

function extractCitationKeys(inner: string): string[] {
  const keys: string[] = []
  const re = new RegExp(CITATION_KEY_SCAN_RE.source, 'gu')
  let match: RegExpExecArray | null
  while ((match = re.exec(inner)) !== null) {
    const prev = match.index > 0 ? inner[match.index - 1] : ''
    if (/[\p{L}\p{N}_]/u.test(prev)) continue
    keys.push(match[1])
  }
  return keys
}

function isCitationInner(inner: string): boolean {
  return extractCitationKeys(inner).length > 0
}

/** 移植 LINK 的 matchLink：转义位置跳过的全局搜索 */
function matchLinkEscaped(text: string, regExp: RegExp): RegExpExecArray | null {
  const search = new RegExp(regExp.source, regExp.flags.replace(/[gy]/g, '') + 'g')
  let match: RegExpExecArray | null
  while ((match = search.exec(text)) !== null) {
    if (!isEscaped(text, match.index)) return match
    search.lastIndex = match.index + 1
  }
  return null
}

/** 移植 getLinkLabelOpener：平衡标签内层 `[` 恢复（返回 -1 平衡 / null 不可恢复） */
export function getLinkLabelOpener(text: string): number | null {
  const codeSpans = scanCodeSpans(text)
  let codeIndex = 0
  const brackets = text.replace(/\\.|[[\]]/g, (part, index: number) => {
    while (codeIndex < codeSpans.length && index >= codeSpans[codeIndex].endIndex) codeIndex++
    return (codeIndex < codeSpans.length && index >= codeSpans[codeIndex].startIndex) || part[0] === '\\'
      ? ' '.repeat(part.length)
      : part
  })
  const openers: number[] = []
  let unmatchedCloser = false
  for (let index = 0; index < brackets.length; index++) {
    const character = brackets[index]
    if (character === '[') {
      openers.push(index)
    } else if (character === ']') {
      if (openers.pop() === undefined) unmatchedCloser = true
    }
  }
  return openers.pop() ?? (unmatchedCloser ? null : -1)
}

function unescapeLinkPrefix(text: string): string {
  let output = ''
  let previous = 0
  for (const { startIndex, endIndex } of scanCodeSpans(text)) {
    output += unescapeText(text.slice(previous, startIndex)) + text.slice(startIndex, endIndex)
    previous = endIndex
  }
  return output + unescapeText(text.slice(previous))
}

type TextMatchKind =
  | 'inlineEquation'
  | 'footnoteRef'
  | 'wikiLink'
  | 'sup'
  | 'sub'
  | 'bareLink'
  | 'link'
  | 'citation'
  | 'comment'

interface TextMatchFound {
  kind: TextMatchKind
  startIndex: number
  endIndex: number
  match: RegExpMatchArray
}

/** 按 WORKBENCH_TRANSFORMERS 顺序扫描 text-match 候选，移植 findOutermostTextMatchTransformer 的胜出规则 */
function findOutermostTextMatch(text: string): TextMatchFound | null {
  let found: TextMatchFound | null = null

  const consider = (kind: TextMatchKind, match: RegExpMatchArray | null, endIndex?: number | false): void => {
    if (!match) return
    const startIndex = match.index ?? 0
    const end = endIndex !== undefined ? endIndex : startIndex + match[0].length
    if (end === false) return
    if (
      !found ||
      (startIndex < found.startIndex && (end > found.endIndex || end <= found.startIndex))
    ) {
      found = { kind, startIndex, endIndex: end, match }
    }
  }

  consider('inlineEquation', text.match(INLINE_EQUATION_RE))
  consider('footnoteRef', text.match(FOOTNOTE_REF_RE))
  consider('wikiLink', text.match(WIKI_LINK_RE))
  consider('sup', text.match(SUPERSCRIPT_RE))
  consider('sub', text.match(SUBSCRIPT_RE))

  const bareMatch = BARE_URL_REGEXP.exec(text)
  if (bareMatch && bareMatch.index !== undefined) {
    const trimmed = trimBareUrl(bareMatch[0])
    if (trimmed) {
      consider('bareLink', bareMatch, bareMatch.index + trimmed.length)
    }
  }

  consider('link', matchLinkEscaped(text, LINK_IMPORT_RE))
  consider('citation', text.match(CITATION_BRACKET_RE))
  consider('comment', text.match(HTML_COMMENT_INLINE_RE))

  return found
}

// —————————————————————————————— 行内递归解析 ——————————————————————————————

function tagFormats(tag: string): readonly ('bold' | 'italic' | 'strike' | 'highlight' | 'code')[] {
  const entry = TEXT_FORMAT_TAGS.find((t) => t.tag === tag)
  return entry ? entry.formats : []
}

function pushText(out: IrInline[], text: string, marks: readonly IrMark[]): void {
  if (text.length === 0) return
  const last = out[out.length - 1]
  if (last && last.kind === 'text' && marks.length === last.marks.length && marks.every((m) => last.marks.includes(m))) {
    last.text += text
    return
  }
  out.push({ kind: 'text', text, marks: [...marks] })
}

function addMarksDeep(inlines: IrInline[], formats: readonly string[]): void {
  for (const inline of inlines) {
    if (inline.kind === 'text') {
      for (const f of formats) {
        const mark = f as IrMark
        if (!inline.marks.includes(mark)) {
          inline.marks.push(mark)
        }
      }
    } else if (inline.kind === 'link') {
      addMarksDeep(inline.text, formats)
    }
  }
}

/**
 * 单段文本（无换行）的行内解析。
 * 沿用 importTextTransformers 的递归分发：
 * outermost format 与 outermost text-match 竞争 → 胜者区域构造节点 →
 * 前置/后置/内部子区域各自独立全量递归 → 无匹配叶子 unescape。
 * 格式只附着于 text 叶子（上游模型中 atom 子树不带 format）。
 */
export function parseInlineSegment(text: string): IrInline[] {
  if (text.length === 0) return []

  const formatFound = findOutermostTextFormat(text)
  let matchFound = findOutermostTextMatch(text)
  let useFormat: EmphasisMatch | null = null

  if (formatFound && matchFound) {
    if (formatFound.isCodeSpan) {
      if (
        matchFound.startIndex <= formatFound.match.startIndex &&
        matchFound.endIndex >= formatFound.match.endIndex
      ) {
        useFormat = null
      } else {
        matchFound = null
        useFormat = formatFound.match
      }
    } else if (
      (formatFound.match.startIndex <= matchFound.startIndex &&
        formatFound.match.endIndex >= matchFound.endIndex) ||
      matchFound.startIndex > formatFound.match.endIndex
    ) {
      matchFound = null
      useFormat = formatFound.match
    } else {
      useFormat = null
    }
  } else if (formatFound) {
    useFormat = formatFound.match
  }

  const out: IrInline[] = []

  const emitFrozenRegion = (start: number, end: number): void => {
    // replace 拒绝转换的区域：保持普通文本、不再参与匹配，但仍经 unescape
    // （上游行为：transformedNode 为 undefined 时 matchedNode 就地 unescape 且不再递归）
    pushText(out, unescapeText(text.slice(start, end)), [])
  }

  if (useFormat) {
    const fm = useFormat
    if (fm.startIndex > 0) {
      out.push(...parseInlineSegment(text.slice(0, fm.startIndex)))
    }
    if (fm.tag === '`') {
      out.push({ kind: 'inlineCode', text: fm.content })
    } else {
      const inner = parseInlineSegment(fm.content)
      addMarksDeep(inner, tagFormats(fm.tag))
      out.push(...inner)
    }
    if (fm.endIndex < text.length) {
      out.push(...parseInlineSegment(text.slice(fm.endIndex)))
    }
    return out
  }

  if (matchFound) {
    const { kind, startIndex, endIndex, match } = matchFound
    if (startIndex > 0) {
      out.push(...parseInlineSegment(text.slice(0, startIndex)))
    }

    let declined = false

    switch (kind) {
      case 'inlineEquation': {
        const equation = match[0].slice(1, -1).trim()
        if (!equation) {
          declined = true
        } else {
          out.push({ kind: 'inlineEquation', latex: equation })
        }
        break
      }
      case 'footnoteRef': {
        const id = match[1]
        if (!id) {
          declined = true
        } else {
          out.push({ kind: 'footnoteRef', id })
        }
        break
      }
      case 'wikiLink': {
        const inner = match[1]
        if (!inner) {
          declined = true
          break
        }
        const pipeIndex = inner.indexOf('|')
        const target = (pipeIndex === -1 ? inner : inner.slice(0, pipeIndex)).trim()
        if (!target) {
          declined = true
          break
        }
        const display = pipeIndex === -1 ? undefined : inner.slice(pipeIndex + 1).trim() || undefined
        const hashIndex = target.indexOf('#')
        out.push({
          kind: 'wikiLink',
          target,
          display,
          anchor: hashIndex >= 0 ? target.slice(hashIndex + 1) : undefined
        })
        break
      }
      case 'sup':
      case 'sub': {
        const innerText = match[1]
        if (!innerText) {
          declined = true
        } else {
          out.push({ kind, text: innerText })
        }
        break
      }
      case 'bareLink': {
        const visibleText = trimBareUrl(match[0])
        // 移植说明：上游 replace 作用于按匹配区间切出的独立文本节点，
        // trim 后 match.text 恒等于节点文本——原「整节点一致」校验实为死代码；
        // trim 为空的唯一拒绝情形在 getEndIndex 阶段已拦截，故此处恒转换
        if (!visibleText) {
          declined = true
        } else {
          const url = formatUrl(visibleText)
          out.push({ kind: 'link', text: [{ kind: 'text', text: visibleText, marks: [] }], url, bare: true })
        }
        break
      }
      case 'link': {
        // 移植 LINK.replace：链接本身或其标签起始处被转义则不转换
        if (isEscaped(text, startIndex) || isEscaped(text, startIndex + match[1].length + 1)) {
          declined = true
          break
        }
        const linkText = match[1]
        const pointyUrl = match[2]
        const rawUrl = match[3]
        const quotedTitle = match[4]
        const apostrophedTitle = match[5]
        const parenthesizedTitle = match[6]
        const linkUrl = unescapeText(pointyUrl ?? rawUrl ?? '')
        const rawLinkTitle = quotedTitle ?? apostrophedTitle ?? parenthesizedTitle
        const linkTitle = rawLinkTitle != null ? unescapeText(rawLinkTitle) : undefined
        const openBracketIndex = getLinkLabelOpener(linkText)
        if (openBracketIndex === null) {
          declined = true
          break
        }
        let parsedLinkText = linkText
        let outsideLinkText = ''
        if (openBracketIndex !== -1) {
          outsideLinkText = '[' + unescapeLinkPrefix(linkText.slice(0, openBracketIndex))
          parsedLinkText = linkText.slice(openBracketIndex + 1)
        }
        const normalized = normalizeWorkbenchLocalFileLink(linkUrl)
        const finalUrl = normalized ?? linkUrl
        if (outsideLinkText) {
          pushText(out, outsideLinkText, [])
        }
        if (parsedLinkText === '') {
          // 实证 artifact：跨括号匹配解析出的空标签链接节点在上游被消除
          // （空文本子节点的链接节点无法存活），匹配区域整段被吞掉
          if (endIndex < text.length) {
            out.push(...parseInlineSegment(text.slice(endIndex)))
          }
          return out
        }
        out.push({
          kind: 'link',
          text: parseInlineSegment(parsedLinkText),
          url: finalUrl,
          title: linkTitle
        })
        break
      }
      case 'citation': {
        const inner = match[0].slice(1, -1)
        if (!isCitationInner(inner)) {
          declined = true
        } else {
          out.push({ kind: 'citation', raw: match[0] })
        }
        break
      }
      case 'comment': {
        out.push({ kind: 'comment', raw: match[0] })
        break
      }
    }

    if (declined) {
      emitFrozenRegion(startIndex, endIndex)
    }
    if (endIndex < text.length) {
      out.push(...parseInlineSegment(text.slice(endIndex)))
    }
    return out
  }

  // 叶子：无任何匹配，unescape 后输出
  pushText(out, unescapeText(text), [])
  return out
}

// —————————————————————————————— 硬换行与多行行内解析 ——————————————————————————————

/** 移植 parseMarkdownHardLineBreak：行尾 `\` 奇数个为反斜杠硬换行；`\S` 后两空格以上为空格硬换行 */
function parseHardBreakAtLineEnd(line: string): { text: string; marker: string; style: 'spaces' | 'backslash' } | null {
  if (line.endsWith('\\')) {
    let backslashes = 0
    for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i--) {
      backslashes++
    }
    if (backslashes % 2 === 1) {
      return { text: line.slice(0, -1), marker: '\\', style: 'backslash' }
    }
    return null
  }
  const spaces = line.match(/^(.*?\S)( {2,})$/)
  if (spaces) {
    return { text: spaces[1], marker: spaces[2], style: 'spaces' }
  }
  return null
}

/**
 * 多行文本的行内解析：行间产生 hardBreak inline。
 * 非末行尾部的两空格/`\` 被吸收为硬换行标记；末行尾部空白保留为文本。
 */
export function parseInlineLines(lines: string[]): IrInline[] {
  const out: IrInline[] = []
  for (let i = 0; i < lines.length; i++) {
    const isLast = i === lines.length - 1
    let lineText = lines[i]
    let breakMarker: { text: string; marker: string; style: 'spaces' | 'backslash' } | null = null
    if (!isLast) {
      breakMarker = parseHardBreakAtLineEnd(lineText)
      if (breakMarker) {
        lineText = breakMarker.text
      }
    }
    if (lineText.length > 0) {
      mergeInto(out, parseInlineSegment(lineText))
    }
    if (!isLast) {
      if (breakMarker) {
        out.push({
          kind: 'hardBreak',
          style: breakMarker.style,
          marker: breakMarker.style === 'spaces' ? breakMarker.marker : undefined
        })
      } else {
        out.push({ kind: 'hardBreak', style: 'soft' })
      }
    }
  }
  return out
}

function mergeInto(target: IrInline[], addition: IrInline[]): void {
  for (const inline of addition) {
    if (inline.kind === 'text') {
      pushText(target, inline.text, inline.marks)
    } else {
      target.push(inline)
    }
  }
}

// —————————————————————————————— 列表：上游列追踪模拟 ——————————————————————————————

const LIST_INDENT_SIZE = 4

function getIndentFallback(whitespaces: string): number {
  const tabs = whitespaces.match(/\t/g)
  const spaces = whitespaces.match(/ /g)
  let indent = 0
  if (tabs) indent += tabs.length
  if (spaces) indent += Math.floor(spaces.length / LIST_INDENT_SIZE)
  return indent
}

/** tab 展开到 4 列对齐后的列号（移植 getColumn） */
function getColumn(whitespaces: string): number {
  let column = 0
  for (const char of whitespaces) {
    column += char === '\t' ? LIST_INDENT_SIZE - (column % LIST_INDENT_SIZE) : 1
  }
  return column
}

function getColumnIndent(columns: readonly number[], whitespaces: string): number {
  const column = getColumn(whitespaces)
  for (let i = columns.length - 1; i >= 0; i--) {
    if (column >= columns[i]) {
      return i + 1
    }
  }
  return 0
}

/** 该行开启内容列的位置（移植 getContentColumn：check 按 bullet 前缀计，封顶缩进列+4） */
function getContentColumn(matchText: string, indentPart: string, listType: IrListType): number {
  let prefix = matchText
  if (listType === 'check') {
    const bullet = prefix.slice(indentPart.length).match(/^[-*+]\s/)
    if (bullet) {
      prefix = indentPart + bullet[0]
    }
  }
  return Math.min(getColumn(prefix), getColumn(indentPart) + LIST_INDENT_SIZE)
}

function setOpenColumn(columns: number[], indent: number, matchText: string, indentPart: string, listType: IrListType): void {
  for (let i = columns.length; i < indent; i++) {
    columns[i] = (i + 1) * LIST_INDENT_SIZE
  }
  columns.length = indent
  columns[indent] = getContentColumn(matchText, indentPart, listType)
}

interface ParsedListLine {
  lineIndex: number
  role: 'item' | 'continuation' | 'blank'
  indent: number
  listType?: IrListType
  markerChar?: string
  checked?: boolean
  orderedNumber?: number
  contentText?: string
}

/** 把列表 span 的行解析为 item/continuation/blank 序列，indent 按上游 importListColumns 模拟 */
function parseListLines(lines: ScanLine[], startLine: number, endLine: number): ParsedListLine[] {
  const result: ParsedListLine[] = []
  const columns: number[] = []
  for (let i = startLine; i <= endLine; i++) {
    const text = lines[i].text
    if (text.trim() === '') {
      result.push({ lineIndex: i, role: 'blank', indent: 0 })
      continue
    }

    const checkMatch = text.match(CHECK_LIST_REGEX)
    const bulletMatch = text.match(UNORDERED_LIST_REGEX)
    const orderedMatch = text.match(ORDERED_LIST_REGEX)

    let listType: IrListType | null = null
    let matchText = ''
    let indentPart = ''
    let markerChar: string | undefined
    let checked: boolean | undefined
    let orderedNumber: number | undefined
    let contentText = ''

    if (checkMatch) {
      listType = 'check'
      matchText = checkMatch[0]
      indentPart = checkMatch[1]
      checked = /^x$/i.test(checkMatch[3] || '')
      const bullet = checkMatch[0].slice(checkMatch[1].length).match(/^[-*+]/)
      markerChar = bullet ? bullet[0] : undefined
      contentText = text.slice(checkMatch[0].length)
    } else if (bulletMatch) {
      listType = 'bullet'
      matchText = bulletMatch[0]
      indentPart = bulletMatch[1]
      markerChar = bulletMatch[0].trim()[0]
      contentText = text.slice(bulletMatch[0].length)
    } else if (orderedMatch) {
      listType = 'ordered'
      matchText = orderedMatch[0]
      indentPart = orderedMatch[1]
      orderedNumber = Number(orderedMatch[2])
      contentText = text.slice(orderedMatch[0].length)
    }

    if (listType === null) {
      result.push({ lineIndex: i, role: 'continuation', indent: 0, contentText: text })
      continue
    }

    const indent = columns.length === 0 ? getIndentFallback(indentPart) : getColumnIndent(columns, indentPart)
    result.push({
      lineIndex: i,
      role: 'item',
      indent,
      listType,
      markerChar,
      checked,
      orderedNumber,
      contentText
    })
    setOpenColumn(columns, indent, matchText, indentPart, listType)
  }
  return result
}

interface ListItemAssembly {
  lineIndex: number
  indent: number
  listType: IrListType
  markerChar?: string
  checked?: boolean
  orderedNumber?: number
  contentLines: string[]
  children: ListItemAssembly[]
  /** 子树覆盖的最后一行（含嵌套与续行；空白行归属上层，不进子树范围） */
  extentEndLine: number
}

/** 把行序列组装为嵌套 item 树（indent 缺级时钳制到最近可用的更浅层） */
function assembleListTree(parsed: ParsedListLine[]): ListItemAssembly[] {
  const roots: ListItemAssembly[] = []
  const stack: ListItemAssembly[] = []
  let lastItem: ListItemAssembly | null = null

  for (const line of parsed) {
    if (line.role === 'blank') continue
    if (line.role === 'continuation') {
      if (lastItem && line.contentText !== undefined) {
        lastItem.contentLines.push(line.contentText)
        lastItem.extentEndLine = line.lineIndex
      }
      continue
    }

    const item: ListItemAssembly = {
      lineIndex: line.lineIndex,
      indent: line.indent,
      listType: line.listType as IrListType,
      markerChar: line.markerChar,
      checked: line.checked,
      orderedNumber: line.orderedNumber,
      contentLines: [line.contentText ?? ''],
      children: [],
      extentEndLine: line.lineIndex
    }

    while (stack.length > 0 && stack[stack.length - 1].indent >= item.indent) {
      stack.pop()
    }
    if (stack.length === 0) {
      roots.push(item)
    } else {
      const parent = stack[stack.length - 1]
      parent.children.push(item)
      parent.extentEndLine = Math.max(parent.extentEndLine, line.lineIndex)
    }
    stack.push(item)
    lastItem = item
  }

  // extentEndLine 向上传播：父项范围应覆盖最深子孙的最后一行
  const propagate = (item: ListItemAssembly): number => {
    for (const child of item.children) {
      item.extentEndLine = Math.max(item.extentEndLine, propagate(child))
    }
    return item.extentEndLine
  }
  for (const root of roots) propagate(root)

  // 跨项归一化（模拟上游单 list 节点语义，使单块序列化对齐清单 §2.3 有损形态）：
  // 1. 同层连续 bullet/check 项的标记归一为该连续段最后一项的标记
  // 2. 同层连续 ordered 项重新连续编号：顶层段以首项键入编号起，嵌套段恒从 1 起
  const normalizeSiblings = (siblings: ListItemAssembly[], depth: number): void => {
    let runStart = 0
    while (runStart < siblings.length) {
      const type = siblings[runStart].listType
      let runEnd = runStart
      while (runEnd + 1 < siblings.length && siblings[runEnd + 1].listType === type) {
        runEnd++
      }
      const run = siblings.slice(runStart, runEnd + 1)
      if (type === 'bullet' || type === 'check') {
        let lastMarker = '-'
        for (const item of run) {
          if (item.markerChar && /^[-*+]$/.test(item.markerChar)) {
            lastMarker = item.markerChar
          }
        }
        for (const item of run) {
          item.markerChar = lastMarker
        }
      } else if (type === 'ordered') {
        const base = depth === 0 ? (run[0].orderedNumber ?? 1) : 1
        run.forEach((item, index) => {
          item.orderedNumber = base + index
        })
      }
      runStart = runEnd + 1
    }
    for (const item of siblings) {
      normalizeSiblings(item.children, depth + 1)
    }
  }
  normalizeSiblings(roots, 0)

  return roots
}

function listItemToIr(item: ListItemAssembly, lines: ScanLine[]): IrListItemBlock {
  const start = lines[item.lineIndex]
  const end = lines[item.extentEndLine]
  return {
    kind: 'listItem',
    listType: item.listType,
    checked: item.listType === 'check' ? item.checked ?? false : undefined,
    markerChar: item.markerChar,
    startNumber: item.listType === 'ordered' ? item.orderedNumber : undefined,
    content: parseInlineLines(item.contentLines),
    children: item.children.map((child) => listItemToIr(child, lines)),
    byteStart: start.start,
    byteEnd: end.textEnd,
    rawText: '',
    gapBefore: ''
  }
}

// —————————————————————————————— 表格行拆分（模拟上游 TABLE transformer 的线性归并） ——————————————————————————————

function splitTableRowCells(line: string): string[] | null {
  const match = line.match(TABLE_ROW_REGEX)
  if (!match || !match[1]) return null
  const raw = match[1]
  const cells: string[] = []
  let start = 0
  let inWiki = false
  for (let i = 0; i < raw.length; i++) {
    if (!inWiki && raw[i] === '[' && raw[i + 1] === '[' && !isEscaped(raw, i) && raw.indexOf(']]', i + 2) !== -1) {
      inWiki = true
      i++
      continue
    }
    if (inWiki && raw[i] === ']' && raw[i + 1] === ']') {
      inWiki = false
      i++
      continue
    }
    if (!inWiki && raw[i] === '|' && !isEscaped(raw, i)) {
      cells.push(raw.slice(start, i))
      start = i + 1
    }
  }
  cells.push(raw.slice(start))
  return cells.map((cell) =>
    cell
      .replace(/^[ \t]+|[ \t]+$/g, '')
      .replace(/((?:\\)*)\\\|/g, (full, slashes: string) => (slashes.length % 2 === 0 ? `${slashes}|` : full))
  )
}

interface TableAssembly {
  startLine: number
  endLine: number
  rows: { lineIndex: number; cells: string[] }[]
  rowHeader: boolean[]
}

/**
 * 把相邻表格行 span 拆成若干 table 块：
 * 行归并规则模拟上游——同列数则并入前表，列数不同另立新表；
 * 分隔行把前表最后一行标记为表头（多行分隔行重复标记幂等，效果等同消失）。
 * 孤立的分隔行（前面没有任何行）按普通内容行处理以保住字节。
 */
function assembleTables(lines: ScanLine[], startLine: number, endLine: number): TableAssembly[] {
  const tables: TableAssembly[] = []
  let current: TableAssembly | null = null

  for (let i = startLine; i <= endLine; i++) {
    const text = lines[i].text
    if (isTableRowDivider(text)) {
      if (current && current.rows.length > 0) {
        current.rowHeader[current.rows.length - 1] = true
        current.endLine = i
        continue
      }
      // 孤立分隔行：跌落为普通内容行
    }

    const cells = splitTableRowCells(text)
    if (!cells) continue

    if (current && cells.length === current.rows[0].cells.length) {
      current.rows.push({ lineIndex: i, cells })
      current.rowHeader.push(false)
      current.endLine = i
      continue
    }

    current = { startLine: i, endLine: i, rows: [{ lineIndex: i, cells }], rowHeader: [false] }
    tables.push(current)
  }

  return tables
}

function tableAssemblyToIr(table: TableAssembly, lines: ScanLine[]): IrTableBlock {
  const start = lines[table.startLine]
  const end = lines[table.endLine]
  return {
    kind: 'table',
    rows: table.rows.map((row) =>
      row.cells.map((cell) => {
        // 单元格内 `\n` 字面两字符还原为换行（上游行为）
        const cellText = cell.replace(/\\n/g, '\n')
        return parseInlineLines(cellText.split('\n'))
      })
    ),
    rowHeader: [...table.rowHeader],
    byteStart: start.start,
    byteEnd: end.textEnd,
    rawText: '',
    gapBefore: ''
  }
}

// —————————————————————————————— 代码块负载（移植 CODE transformer 的提取规则） ——————————————————————————————

function stripFenceIndent(line: string, indent: number): string {
  let index = 0
  while (index < indent && (line[index] === ' ' || line[index] === '\t')) {
    index++
  }
  return line.slice(index)
}

interface CodePayload {
  language?: string
  meta?: string
  codeText: string
  fence: string
}

function parseCodePayload(lines: ScanLine[], startLine: number, endLine: number): CodePayload {
  const firstText = lines[startLine].text
  const startMatch = firstText.match(CODE_START_REGEX)
  const fence = startMatch && startMatch[1] ? startMatch[1].trim() : '```'
  const fenceLen = fence.length
  const fenceIndent = startMatch && startMatch[1] ? startMatch[1].length - startMatch[1].trimStart().length : 0
  const afterFence = firstText.slice(startMatch ? startMatch[1].length : 0)
  const language = startMatch && startMatch[2] ? startMatch[2] : undefined

  // 单行围栏：```code``` 同一行闭合（单行无语言）
  const singleEnd = new RegExp('`{' + fenceLen + ',}$')
  const singleEndMatch = afterFence.match(singleEnd)
  if (startLine === endLine && singleEndMatch) {
    const content = afterFence.slice(0, afterFence.lastIndexOf(singleEndMatch[0]))
    return { language: undefined, meta: undefined, codeText: stripFenceIndent(content, fenceIndent), fence }
  }

  const closed = endLine > startLine && new RegExp('^[ \\t]*`{' + fenceLen + ',}[ \\t]*$').test(lines[endLine].text)

  const between: string[] = []
  if (closed) {
    for (let i = startLine + 1; i < endLine; i++) {
      between.push(lines[i].text)
    }
    const meta = language ? firstText.slice((startMatch as RegExpMatchArray)[0].length).trim() : ''
    between.unshift(meta ? '' : firstText.slice((startMatch as RegExpMatchArray)[0].length))
  } else {
    for (let i = startLine + 1; i <= endLine; i++) {
      between.push(lines[i].text)
    }
    between.unshift(firstText.slice((startMatch as RegExpMatchArray)[0].length))
  }

  let code: string
  if (between.length === 1) {
    if (closed) {
      code = stripFenceIndent(between[0], fenceIndent)
    } else {
      code = between[0].startsWith(' ') ? between[0].slice(1) : between[0]
    }
  } else {
    if (between.length > 0) {
      if (between[0].trim().length === 0) {
        between.shift()
      } else if (between[0].startsWith(' ')) {
        between[0] = between[0].slice(1)
      }
    }
    while (between.length > 0 && between[between.length - 1].length === 0) {
      between.pop()
    }
    code = between.map((line) => stripFenceIndent(line, fenceIndent)).join('\n')
  }

  const meta = closed && language ? firstText.slice((startMatch as RegExpMatchArray)[0].length).trim() : undefined
  return {
    language,
    meta: meta || undefined,
    codeText: code,
    fence
  }
}

// —————————————————————————————— 主入口 ——————————————————————————————

/**
 * 把 markdown 正文（不含 BOM/frontmatter，保留原始 EOL）解析为 IR 块数组。
 *
 * 字节不变量（所有调用方与测试的根基）：
 *   concat(每块 gapBefore + rawText) + trailingGap === body（逐字节成立）
 */
export function parseMarkdownToIr(body: string): IrParseResult {
  if (!body) {
    return { blocks: [], trailingGap: '' }
  }
  const lines = splitLines(body)
  if (lines.length === 0) {
    return { blocks: [], trailingGap: body }
  }

  const spans = scanSpans(lines)
  if (spans.length === 0) {
    return { blocks: [], trailingGap: body }
  }

  // 先展开为「原子块片段」：list span → 顶层 item 序列；table span → 若干 table；
  // 其余 span → 单块。所有片段按行号有序。
  interface Fragment {
    startLine: number
    endLine: number
    build: () => IrBlock
  }
  const fragments: Fragment[] = []

  for (const span of spans) {
    switch (span.kind) {
      case 'list': {
        const parsed = parseListLines(lines, span.startLine, span.endLine)
        const roots = assembleListTree(parsed)
        for (let i = 0; i < roots.length; i++) {
          const item = roots[i]
          // 顶层 item 范围延伸到下一顶层项之前（松散列表空行归入下一项 gapBefore）
          const next = roots[i + 1]
          const extentEndLine = next ? next.lineIndex - 1 : span.endLine
          const startLine = item.lineIndex
          fragments.push({
            startLine,
            endLine: Math.max(extentEndLine, item.extentEndLine),
            build: () => {
              const ir = listItemToIr(item, lines)
              const end = lines[Math.max(extentEndLine, item.extentEndLine)]
              ir.byteEnd = end.textEnd
              return ir
            }
          })
        }
        break
      }
      case 'table': {
        for (const table of assembleTables(lines, span.startLine, span.endLine)) {
          fragments.push({
            startLine: table.startLine,
            endLine: table.endLine,
            build: () => tableAssemblyToIr(table, lines)
          })
        }
        break
      }
      case 'heading': {
        fragments.push({
          startLine: span.startLine,
          endLine: span.endLine,
          build: () => {
            const text = lines[span.startLine].text
            const m = text.match(HEADING_REGEX) as RegExpMatchArray
            return {
              kind: 'heading',
              level: m[1].length,
              content: parseInlineLines([text.slice(m[0].length)]),
              byteStart: 0,
              byteEnd: 0,
              rawText: '',
              gapBefore: ''
            }
          }
        })
        break
      }
      case 'quote': {
        fragments.push({
          startLine: span.startLine,
          endLine: span.endLine,
          build: () => {
            const contentLines: string[] = []
            for (let i = span.startLine; i <= span.endLine; i++) {
              const qm = lines[i].text.match(QUOTE_REGEX)
              contentLines.push(qm ? lines[i].text.slice(qm[0].length) : lines[i].text)
            }
            // GFM alert：首个内容行整行恰为 `[!TYPE]` → 整个 quote 段升级为
            // callout 块，标记行从内容中剔除（独占首行语义，序列化时还原）。
            // 同行写法 `> [!NOTE] 内容` 不匹配独占行正则，按普通引用原样保留。
            const alertMatch = contentLines.length > 0 ? contentLines[0].match(ALERT_MARKER_LINE_RE) : null
            if (alertMatch) {
              return {
                kind: 'callout',
                alertType: alertMatch[1].toLowerCase() as IrAlertType,
                content: parseInlineLines(contentLines.slice(1)),
                byteStart: 0,
                byteEnd: 0,
                rawText: '',
                gapBefore: ''
              }
            }
            return {
              kind: 'quote',
              content: parseInlineLines(contentLines),
              byteStart: 0,
              byteEnd: 0,
              rawText: '',
              gapBefore: ''
            }
          }
        })
        break
      }
      case 'code': {
        fragments.push({
          startLine: span.startLine,
          endLine: span.endLine,
          build: () => {
            const payload = parseCodePayload(lines, span.startLine, span.endLine)
            return {
              kind: 'codeBlock',
              language: payload.language,
              meta: payload.meta,
              codeText: payload.codeText,
              fence: payload.fence,
              byteStart: 0,
              byteEnd: 0,
              rawText: '',
              gapBefore: ''
            }
          }
        })
        break
      }
      case 'equation': {
        fragments.push({
          startLine: span.startLine,
          endLine: span.endLine,
          build: () => {
            const firstText = lines[span.startLine].text
            const inBetween: string[] = []
            for (let i = span.startLine + 1; i < span.endLine; i++) {
              inBetween.push(lines[i].text)
            }
            inBetween.unshift(firstText.slice(2))
            const latex = inBetween.join('\n').trim()
            return {
              kind: 'equationBlock',
              latex,
              byteStart: 0,
              byteEnd: 0,
              rawText: '',
              gapBefore: ''
            }
          }
        })
        break
      }
      case 'footnote-def': {
        fragments.push({
          startLine: span.startLine,
          endLine: span.endLine,
          build: () => {
            const text = lines[span.startLine].text
            const m = text.match(FOOTNOTE_DEF_LINE_RE) as RegExpMatchArray
            return {
              kind: 'footnoteDef',
              footnoteId: m[1],
              content: parseInlineLines([m[2] ?? '']),
              byteStart: 0,
              byteEnd: 0,
              rawText: '',
              gapBefore: ''
            }
          }
        })
        break
      }
      case 'hr': {
        fragments.push({
          startLine: span.startLine,
          endLine: span.endLine,
          build: () => ({
            kind: 'hr',
            hrMarker: lines[span.startLine].text.trim() as '---' | '***' | '___',
            byteStart: 0,
            byteEnd: 0,
            rawText: '',
            gapBefore: ''
          })
        })
        break
      }
      case 'image': {
        fragments.push({
          startLine: span.startLine,
          endLine: span.endLine,
          build: () => {
            const m = lines[span.startLine].text.match(IMAGE_BLOCK_REGEX) as RegExpMatchArray
            const altText = m[1] ?? ''
            const angleSrc = m[2]
            const plainSrc = m[3]
            const src = (angleSrc ?? plainSrc ?? '').trim()
            const title = m[4] ?? m[5]
            return {
              kind: 'image',
              alt: altText,
              src,
              title,
              angleSrc: angleSrc !== undefined,
              attrs: m[6],
              byteStart: 0,
              byteEnd: 0,
              rawText: '',
              gapBefore: ''
            }
          }
        })
        break
      }
      case 'html-table': {
        fragments.push({
          startLine: span.startLine,
          endLine: span.endLine,
          build: () => {
            const htmlLines: string[] = []
            for (let i = span.startLine; i <= span.endLine; i++) {
              htmlLines.push(lines[i].text)
            }
            return {
              kind: 'htmlTable',
              html: htmlLines.join('\n'),
              byteStart: 0,
              byteEnd: 0,
              rawText: '',
              gapBefore: ''
            }
          }
        })
        break
      }
      case 'file-embed': {
        fragments.push({
          startLine: span.startLine,
          endLine: span.endLine,
          build: () => {
            const m = lines[span.startLine].text.match(FILE_EMBED_LINE_RE) as RegExpMatchArray
            const parsed = parseFileEmbedSyntax(m[1])
            return {
              kind: 'fileEmbed',
              target: parsed?.target ?? m[1].trim(),
              ...(parsed?.display !== undefined ? { display: parsed.display } : {}),
              ...(parsed?.anchor !== undefined ? { anchor: parsed.anchor } : {}),
              byteStart: 0,
              byteEnd: 0,
              rawText: '',
              gapBefore: ''
            }
          }
        })
        break
      }
      case 'paragraph':
      default: {
        fragments.push({
          startLine: span.startLine,
          endLine: span.endLine,
          build: () => {
            const contentLines: string[] = []
            for (let i = span.startLine; i <= span.endLine; i++) {
              contentLines.push(lines[i].text)
            }
            return {
              kind: 'paragraph',
              content: parseInlineLines(contentLines),
              byteStart: 0,
              byteEnd: 0,
              rawText: '',
              gapBefore: ''
            }
          }
        })
        break
      }
    }
  }

  if (fragments.length === 0) {
    return { blocks: [], trailingGap: body }
  }

  // 排序（list/table 展开的片段保持行序）并计算字节锚点与间隙
  fragments.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine)

  const blocks: IrBlock[] = []
  let prevTextEnd = 0
  for (const fragment of fragments) {
    const start = lines[fragment.startLine]
    const end = lines[fragment.endLine]
    const block = fragment.build()
    block.byteStart = start.start
    block.byteEnd = end.textEnd
    block.rawText = body.slice(block.byteStart, block.byteEnd)
    block.gapBefore = body.slice(prevTextEnd, block.byteStart)
    blocks.push(block)
    prevTextEnd = end.textEnd
  }

  const trailingGap = body.slice(prevTextEnd)
  return { blocks, trailingGap }
}
