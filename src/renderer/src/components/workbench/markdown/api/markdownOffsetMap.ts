/**
 * markdown 字节偏移 ↔ 编辑器可见文本坐标 的映射器 —— 查找替换 reveal、
 * 批注锚定、git gutter 对齐的共同地基（w6_api 交付）。
 *
 * 语义移植自 `WorkbenchFindHighlightPlugin.tsx` 的锚点表算法并做了三处升级：
 * 1. 转义感知：markdown 转义反斜杠（`\*`→`*`）在编辑器可见文本中无对应字符，
 *    匹配时容忍可选反斜杠前缀（ASCII 标点范围），Lexical 版在此类文本上是静默 miss；
 * 2. 换行容错：lineBreak 对应的 `\n` 在原文中可能是 `\r\n`（CRLF 语料）；
 * 3. 块边界显式化：输出每块的 markdown 覆盖区间（blockSpans），git gutter 直接用。
 *
 * 匹配原理（与 Lexical 版一致）：编辑器可见文本是 markdown 原文的「语法字符被剥离」
 * 后的子序列——`#`、`**`、`> `、表格竖线、原子语法（`[^1]`、`[[x]]`、`$..$` 等）不进入
 * 编辑器文本。因此对每个可见文本单元，在原文中从「上一单元命中结尾」起向后做
 * flexible 子串搜索；语法字符自然落在锚点间隙被跳过。定位失败的单元（重导出
 * 改写了文本，如有损形态块的 trim）不参与锚定，其后单元的搜索起点不前进——
 * 后续单元仍有机会命中，整表容错。
 *
 * 偏移坐标系：完整文件内容（含 BOM/frontmatter）。frontmatter 区域与块间
 * 空白间隙的偏移按「就近归入」规则映射：落在某单元语法前缀区（该单元命中起点
 * 之前）的偏移归入前一单元末尾（无前一单元则归入该单元起点）。
 */

import { extractMarkdownEnvelope } from '../core/envelope'
import type { BlockCursor, MarkdownOffsetMap } from './facadeTypes'

/** 映射输入：按文档序的块可见文本单元（facade 的 treeWalker 产物，纯数据） */
export interface OffsetMapBlockInput {
  key: string
  /** 块内可见文本单元序列（文本片段与 \n 片段），visibleStart 为块内可见偏移 */
  units: { text: string; visibleStart: number }[]
  /** 块内可见文本总长 */
  visibleLength: number
}

// —————————————————————————————— 转义/换行容错匹配 ——————————————————————————————

const ASCII_PUNCT_RE = /^[!-/:-@[-`{-~]$/

/**
 * 在 markdown 原文中从 from 起寻找 pattern 的首个 flexible 命中：
 * - pattern 中的 ASCII 标点字符允许前面有一个 `\`（markdown 转义）；
 * - pattern 中的 `\n` 允许匹配 `\r\n`。
 * 返回命中区间与**逐字符对应表**（positions[i]/widths[i] = 第 i 个可见字符
 * 在原文字符串中的位置与消耗宽度——转义符 `\` 与 CRLF 的 `\r` 计入消耗宽度，
 * 段内映射因此逐字符精确，不做比例插值）；未命中返回 null。
 * 实现：先用原生 indexOf 做快速路径（无转义文档的常见情况），
 * 失败后退回逐位扫描（O(n·m) 但 mismatch 早退，编辑器规模可接受）。
 */
export interface FlexibleMatch {
  start: number
  end: number
  /** positions[i]：可见第 i 字符消耗的 md 字符序列的起始位置 */
  positions: number[]
  /** widths[i]：可见第 i 字符消耗的 md 字符数（转义符/CRLF 计入） */
  widths: number[]
}

export function flexibleIndexOf(md: string, pattern: string, from: number): FlexibleMatch | null {
  if (pattern.length === 0) return null
  const plain = md.indexOf(pattern, from)
  if (plain !== -1) {
    const positions: number[] = []
    const widths: number[] = []
    for (let i = 0; i < pattern.length; i++) {
      positions.push(plain + i)
      widths.push(1)
    }
    return { start: plain, end: plain + pattern.length, positions, widths }
  }
  const maxStart = md.length - 1
  for (let start = Math.max(0, from); start <= maxStart; start++) {
    const matched = tryMatchAt(md, pattern, start)
    if (matched) {
      return { start, end: matched.end, positions: matched.positions, widths: matched.widths }
    }
  }
  return null
}

/** 尝试在 md[start] 处匹配 pattern，成功返回命中细节，失败返回 null */
function tryMatchAt(
  md: string,
  pattern: string,
  start: number
): { end: number; positions: number[]; widths: number[] } | null {
  let si = start
  const positions: number[] = []
  const widths: number[] = []
  for (let pi = 0; pi < pattern.length; pi++) {
    if (si >= md.length) return null
    const pc = pattern[pi]
    const mc = md[si]
    if (pc === '\n') {
      if (mc === '\r' && md[si + 1] === '\n') {
        positions.push(si)
        widths.push(2)
        si += 2
        continue
      }
      if (mc === '\n') {
        positions.push(si)
        widths.push(1)
        si += 1
        continue
      }
      return null
    }
    if (mc === '\\' && ASCII_PUNCT_RE.test(pc) && md[si + 1] === pc) {
      // markdown 转义：`\*` 对应编辑器可见文本 `*`
      positions.push(si)
      widths.push(2)
      si += 2
      continue
    }
    if (mc === pc) {
      positions.push(si)
      widths.push(1)
      si += 1
      continue
    }
    return null
  }
  return { end: si, positions, widths }
}

// —————————————————————————————— 段表构建 ——————————————————————————————

interface AnchorSegment {
  /** 该段命中在 markdown 全文件坐标中的起点 */
  mdStart: number
  /** 该段命中长度（原文字节数，含转义符/CRLF 差异） */
  mdLength: number
  blockKey: string
  /** 段首字符在块内可见文本中的偏移 */
  visibleStart: number
  /** 段的可见文本长度（= 单元 pattern 长度） */
  visibleLength: number
  /** 逐字符对应表（可见第 i 字符的 md 位置与消耗宽度） */
  positions: number[]
  widths: number[]
}

interface BuiltTable {
  segments: AnchorSegment[]
  /** 每个 blockKey 在 segments 中的起止（segments 按块分组连续） */
  blockRanges: Map<string, { segStart: number; segEnd: number }>
  blockSpans: { key: string; mdStart: number; mdEnd: number }[]
  /** 全文最后一个可锚定位置（末段命中结尾；无段时为 bodyStart） */
  tailPos: number
  bodyStart: number
  /** 所有可见字符在原文中的位置全集（切片扩展判定用；\n 片段也计入） */
  visiblePositions: Set<number>
}

function buildTable(fullMarkdown: string, blocks: OffsetMapBlockInput[]): BuiltTable {
  const envelope = extractMarkdownEnvelope(fullMarkdown)
  const bodyStart = envelope.bom.length + (envelope.frontmatter?.length ?? 0)
  const segments: AnchorSegment[] = []
  const blockRanges = new Map<string, { segStart: number; segEnd: number }>()
  const blockSpans: { key: string; mdStart: number; mdEnd: number }[] = []
  const visiblePositions = new Set<number>()
  let scanPos = bodyStart

  for (const block of blocks) {
    const segStartIndex = segments.length
    let spanStart = -1
    let spanEnd = -1
    for (const unit of block.units) {
      if (unit.text.length === 0) continue
      const hit = flexibleIndexOf(fullMarkdown, unit.text, scanPos)
      if (!hit) continue
      for (const position of hit.positions) {
        visiblePositions.add(position)
      }
      segments.push({
        mdStart: hit.start,
        mdLength: hit.end - hit.start,
        blockKey: block.key,
        visibleStart: unit.visibleStart,
        visibleLength: unit.text.length,
        positions: hit.positions,
        widths: hit.widths
      })
      if (spanStart === -1) spanStart = hit.start
      spanEnd = hit.end
      scanPos = hit.end
    }
    const segEndIndex = segments.length
    if (segEndIndex > segStartIndex) {
      blockRanges.set(block.key, { segStart: segStartIndex, segEnd: segEndIndex })
      blockSpans.push({ key: block.key, mdStart: spanStart, mdEnd: spanEnd })
    }
  }

  const last = segments[segments.length - 1]
  return {
    segments,
    blockRanges,
    blockSpans,
    visiblePositions,
    tailPos: last ? last.mdStart + last.mdLength : bodyStart,
    bodyStart
  }
}

// —————————————————————————————— 正向映射：markdown 偏移 → 游标 ——————————————————————————————

/**
 * 语义复刻 Lexical `locate`：
 * - 落在段内 → 逐字符对应表精确换算（转义符/CRLF 消耗的 md 宽度不产生可见偏移漂移）；
 * - 落在段间语法/间隙区 → 归入前一段末尾（无前段则归入后段起点）；
 * - 越过末段 → 归入末段末尾。
 * 段内规则：visible 偏移 v = 首个 positions[i] >= mdOffset 的下标 i
 * （落在转义符/`\r` 等消耗宽度内部时归入该字符之后——与「语法字符不产出游标」语义一致）。
 */
function locateInTable(table: BuiltTable, mdOffset: number): BlockCursor | null {
  const { segments } = table
  if (segments.length === 0) return null
  let prev: AnchorSegment | null = null
  for (const seg of segments) {
    const segEnd = seg.mdStart + seg.mdLength
    if (mdOffset < seg.mdStart) {
      if (prev) {
        return { blockKey: prev.blockKey, textOffset: prev.visibleStart + prev.visibleLength }
      }
      return { blockKey: seg.blockKey, textOffset: seg.visibleStart }
    }
    if (mdOffset <= segEnd) {
      let inner = seg.visibleLength
      for (let i = 0; i < seg.positions.length; i++) {
        if (seg.positions[i] >= mdOffset) {
          inner = i
          break
        }
      }
      return { blockKey: seg.blockKey, textOffset: seg.visibleStart + inner }
    }
    prev = seg
  }
  const lastSeg = segments[segments.length - 1]
  return { blockKey: lastSeg.blockKey, textOffset: lastSeg.visibleStart + lastSeg.visibleLength }
}

// —————————————————————————————— 反向映射：游标 → markdown 偏移 ——————————————————————————————

function reverseInTable(table: BuiltTable, cursor: BlockCursor): number | null {
  const range = table.blockRanges.get(cursor.blockKey)
  if (!range) {
    // 块无任何命中段：归入全文 tailPos（尽力而为）
    return table.segments.length > 0 ? table.tailPos : null
  }
  let prev: AnchorSegment | null = null
  for (let i = range.segStart; i < range.segEnd; i++) {
    const seg = table.segments[i]
    const segVisibleEnd = seg.visibleStart + seg.visibleLength
    if (cursor.textOffset < seg.visibleStart) {
      if (prev) return prev.mdStart + prev.mdLength
      return seg.mdStart
    }
    if (cursor.textOffset <= segVisibleEnd) {
      const inner = cursor.textOffset - seg.visibleStart
      if (inner >= seg.visibleLength) {
        return seg.positions[seg.visibleLength - 1] + seg.widths[seg.visibleLength - 1]
      }
      return seg.positions[inner]
    }
    prev = seg
  }
  const lastInBlock = table.segments[range.segEnd - 1]
  return lastInBlock.mdStart + lastInBlock.mdLength
}

// —————————————————————————————— 公共入口 ——————————————————————————————

/**
 * 选区游标区间 → markdown 原文切片（「复制 Markdown / 发送 Markdown」的提取原语）。
 *
 * 边界规则（语法整组吞噬，不做语义分析）：
 * - 区间主体 = 锚/焦游标经反向映射后的逐字符精确原文区间——
 *   选区完整覆盖的行内语法（`**`、链接 `]`、`(url)` 等）天然落在区间内被保留；
 * - 起点前向扩展：连续吞噬紧邻的非可见字符（语法字符），
 *   直到撞上可见字符或 `\n`/`\r`（块首 `- `/`## ` 前缀因此被完整带出）；
 * - 终点后向扩展同理（行内尾语法 `**`、`](url)`、紧贴的零宽原子 `[^1]` 被带出）；
 * - 不跨 `\n`：块级包裹语法（代码围栏、表格续行）不属于选中内容本身，不吞噬。
 *
 * @param fullMarkdown 完整文件内容（store.activeFileContent 口径）
 * @param blocks 按文档序的块可见文本单元
 * @param anchor/focus 选区两端游标（可反向，内部归一化）
 * @returns 原文切片；选区或映射不可用时返回 null
 */
export function markdownSliceForSelection(
  fullMarkdown: string,
  blocks: OffsetMapBlockInput[],
  anchor: BlockCursor,
  focus: BlockCursor
): string | null {
  const table = buildTable(fullMarkdown, blocks)
  if (table.segments.length === 0) return null
  const startRaw = reverseInTable(table, anchor)
  const endRaw = reverseInTable(table, focus)
  if (startRaw === null || endRaw === null) return null
  let start = Math.min(startRaw, endRaw)
  let end = Math.max(startRaw, endRaw)
  if (start === end) return null

  // 前向扩展：吞噬紧邻的非可见语法字符，撞可见字符/换行即停
  while (start > 0) {
    const ch = fullMarkdown[start - 1]
    if (ch === '\n' || ch === '\r') break
    if (table.visiblePositions.has(start - 1)) break
    start -= 1
  }
  // 后向扩展同理
  while (end < fullMarkdown.length) {
    const ch = fullMarkdown[end]
    if (ch === '\n' || ch === '\r') break
    if (table.visiblePositions.has(end)) break
    end += 1
  }
  return fullMarkdown.slice(start, end)
}

/**
 * 构建 markdown 偏移映射表（一次性快照；任何编辑后必须重建）。
 * @param fullMarkdown 完整文件内容（store.activeFileContent 口径，含 BOM/frontmatter）
 * @param blocks 按文档序的块可见文本单元（facade 内部 treeWalker 产物）
 */
export function buildMarkdownOffsetMap(fullMarkdown: string, blocks: OffsetMapBlockInput[]): MarkdownOffsetMap {
  const table = buildTable(fullMarkdown, blocks)
  return {
    cursorAtOffset(mdOffset: number): BlockCursor | null {
      if (mdOffset < 0) return locateInTable(table, 0)
      return locateInTable(table, mdOffset)
    },
    offsetAtCursor(cursor: BlockCursor): number | null {
      return reverseInTable(table, cursor)
    },
    blockSpans: table.blockSpans
  }
}
