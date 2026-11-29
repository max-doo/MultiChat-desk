/**
 * 标注 → 脚注的非破坏性导出（TipTap 内核版，对照原版 annotationFootnoteExport 逐语义移植）。
 *
 * 输入变更：Lexical serialized editor state → 当前编辑器 BN 文档 JSON + PM doc。
 * 核心语义逐项保留（对照原版注释）：
 * - 目标标注范围文本加高亮（IR highlight mark → markdown `==`）
 * - 脚注引用只插在最后一个片段末尾，避免跨行内格式分裂产生多个重复 `[^N]`
 * - 文末追加脚注定义（内容为批注文本，多行评论归一为 `<br>` 单行形态）
 * - 脚注编号复用 computeNextFootnoteId 逻辑（文档既有脚注占用避让）
 * - 导出顺序按标注在正文中的出现顺序（文档序而非调用序）
 * - skippedIds / exportedCount 结果契约不变
 *
 * 与原版的关键差异（PM 内核投影语义，偏差已报备）：
 * - 原版在 JSON AST 上走「MarkNode 解包」；Decoration 方案下批注天然不在文档 JSON 里，
 *   不需要任何剥离逻辑——这是迁移红利而非损失。
 * - 定位源用与 bridge 相同的解析管道（resolveAnnotationsOnModel + tracker 留存），
 *   与正文投影/未解决判定一致，替代原版「MarkNode 存在性」判定。
 * - inlineCode 原子内无法表达高亮（markdown 的 `` ` `` 内 `==` 是字面量）——
 *   与 Lexical 版行为相同，范围覆盖 code 时高亮只落在普通文本段，脚注引用不受影响。
 *
 * 序列化走 IR 链：BN JSON 深拷贝变换 → bnBlockToIr → serializeIrBlock → `\n\n` 连接。
 * 不使用保真引擎：导出本来就会修改文本（高亮/脚注注入），且导出语义本来就是
 * 「整篇按当前导出口径重写」（对照原版 $convertToMarkdownString 的影子序列化）。
 */

import type { Annotation } from '../../../../../../shared/types/annotations'
import { bnBlockToIr, type BnJsonBlock } from '../core/irBlockNote'
import { serializeIrBlock } from '../core/irSerialize'
import { computeNextFootnoteId } from '../nodes/footnoteNumbering'
import { collectFootnoteStateFromDocument } from '../consumers/footnoteState'
import { buildAnnotationTextModel, type PmDocLike } from './pmTextModel'
import { resolveAnnotationsOnModel } from './anchorResolution'
import type { AnnotationTracker } from './annotationDecorations'

export type FootnoteFormat = 'highlight-footnote' | 'mark-footnote'

export interface FootnoteExportResult {
  markdown: string
  exportedCount: number
  skippedIds: string[]
}

export interface FootnoteExportInput {
  /** 当前编辑器 PM doc（构建批注文本模型与解析投影位置用） */
  pmDoc: PmDocLike
  /** 当前编辑器 BN 文档 JSON（导出正文本体；函数内部深拷贝，不修改入参） */
  blocks: unknown
  /** 目标标注（通常取 annotationStore 中已定位的 document 标注） */
  annotations: Annotation[]
  /** bridge 的 tracker 快照（优先级一留存判定用）；缺省时退化纯文本解析 */
  trackers?: ReadonlyMap<string, AnnotationTracker> | null
  format?: FootnoteFormat
}

// —————————————————————————————— BN JSON 最小结构类型 ——————————————————————————————

interface BnInlineNode {
  type?: string
  text?: string
  styles?: Record<string, unknown>
  props?: Record<string, unknown>
  content?: unknown
}

interface BnBlockNode {
  id?: string
  type?: string
  props?: Record<string, unknown>
  content?: unknown
  children?: BnBlockNode[]
}

interface BnTableContent {
  rows?: Array<{ cells?: unknown[] }>
}

/** 与 pmTextModel 剔除集一致：这些块的文本不参与批注坐标系 */
const EXCLUDED_BLOCK_TYPES = new Set([
  'codeBlock',
  'customImage',
  'htmlTable',
  'equationBlock',
  'pendingInsert',
  'pendingBar'
])

/** 换行 inline：可见文本贡献一个 `\n` */
const NEWLINE_INLINE_TYPES = new Set(['lineBreak', 'hardBreak'])

// —————————————————————————————— BN 树 ↔ pmTextModel 块 key 对应 ——————————————————————————————

interface BnBlockIndexEntry {
  key: string
  block: BnBlockNode
}

/**
 * DFS 走查 BN 顶层树并按 pmTextModel 同规则计算 key：
 * 顶层重复 id 按出现次序 `#n` 后缀；嵌套块 `父key>子id`（兄弟内重复同样 `#n`）。
 */
export function indexBnBlocksByKey(blocks: unknown): BnBlockIndexEntry[] {
  const entries: BnBlockIndexEntry[] = []
  if (!Array.isArray(blocks)) return entries
  const topIdCount = new Map<string, number>()

  const walk = (block: BnBlockNode, key: string): void => {
    entries.push({ key, block })
    const children = Array.isArray(block.children) ? block.children : []
    const nestedIdCount = new Map<string, number>()
    for (const child of children) {
      const childId = String(child?.id ?? '')
      const count = (nestedIdCount.get(childId) ?? 0) + 1
      nestedIdCount.set(childId, count)
      const childKey = count === 1 ? `${key}>${childId}` : `${key}>${childId}#${count}`
      walk(child, childKey)
    }
  }

  for (const block of blocks as BnBlockNode[]) {
    if (!block || typeof block !== 'object') continue
    const id = String(block.id ?? '')
    const count = (topIdCount.get(id) ?? 0) + 1
    topIdCount.set(id, count)
    const key = count === 1 ? id : `${id}#${count}`
    walk(block, key)
  }
  return entries
}

// —————————————————————————————— 行内变换（高亮注入 + 脚注引用插入） ——————————————————————————————

interface InlineRange {
  /** 块内可见文本坐标 [start, end) */
  start: number
  end: number
}

interface RefInsertion {
  /** 块内可见文本偏移（插入点） */
  offset: number
  footnoteId: string
  /** 同偏移多个引用的稳定次序 */
  seq: number
}

interface TransformContext {
  ranges: InlineRange[]
  refs: RefInsertion[]
}

function cloneInline(node: BnInlineNode): BnInlineNode {
  return JSON.parse(JSON.stringify(node)) as BnInlineNode
}

/** styles 浅层等价判定（值均为 boolean/string/number 字面量） */
function sameStyles(a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined): boolean {
  const keysA = Object.keys(a ?? {})
  const keysB = Object.keys(b ?? {})
  if (keysA.length !== keysB.length) return false
  return keysA.every((key) => (a ?? {})[key] === (b ?? {})[key])
}

/**
 * 合并相邻同样式 text 分片。
 * PM 文档模型保证相邻同 mark 文本节点必然合并（真实文档不存在该形态）；
 * 区间切分会破坏这个不变量，而 IR 序列化的 unclosable quirk（逐字移植 Lexical）
 * 对「同格式相邻分片」产出残缺标签——切分后必须恢复不变量。
 */
function mergeAdjacentTextInlines(items: BnInlineNode[]): BnInlineNode[] {
  const out: BnInlineNode[] = []
  for (const item of items) {
    const prev = out[out.length - 1]
    if (
      prev &&
      prev.type === 'text' &&
      item.type === 'text' &&
      typeof prev.text === 'string' &&
      typeof item.text === 'string' &&
      sameStyles(prev.styles, item.styles)
    ) {
      prev.text += item.text
      continue
    }
    out.push(item)
  }
  return out
}

/** 区间命中判定：pos ∈ [start, end) 的覆盖（端点也算边界点） */
function inRanges(ranges: InlineRange[], pos: number): boolean {
  return ranges.some((range) => pos >= range.start && pos < range.end)
}

/** pos 是否为某区间内部（不含起点，用于切分判定） */
function isInteriorCutPoint(ranges: InlineRange[], pos: number): boolean {
  return ranges.some((range) => pos > range.start && pos < range.end)
}

/** pos 是否为任一区间的边界（起点或终点） */
function isRangeBoundary(ranges: InlineRange[], pos: number): boolean {
  return ranges.some((range) => pos === range.start || pos === range.end)
}

/**
 * 行内数组递归变换：
 * - text 节点按区间边界切分，落在区间内（或恰覆盖边界）的分片 styles 加 highlight；
 * - lineBreak 计 1 个可见字符，区间跨越时两侧文本分片各自高亮（`==` 标签天然在换行处重开）；
 * - mcLink/sup/sub 递归内部 content（文本可标注，对照 Lexical MarkNode 包裹链接文本语义）；
 * - inlineCode（plain 原子）整体计长但不可表达高亮（markdown 能力边界，非回归）；
 * - 零宽原子（footnoteRef/wikiLink/citation/comment/inlineEquation/inlineImage）不计长度。
 *
 * basePos 为数组起点在块内的可见偏移；返回变换后的新数组（原数组不被修改）。
 */
function transformInlineArray(items: BnInlineNode[], basePos: number, ctx: TransformContext): BnInlineNode[] {
  const out: BnInlineNode[] = []
  let pos = basePos

  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    if (item.type === 'text' && typeof item.text === 'string') {
      const text = item.text
      if (text.length === 0) {
        out.push(cloneInline(item))
        continue
      }
      // 收集切分点：区间边界落在 text 内部时切分
      const cuts = new Set<number>()
      for (let i = 0; i <= text.length; i++) {
        if (i > 0 && i < text.length && (isRangeBoundary(ctx.ranges, pos + i) || isInteriorCutPoint(ctx.ranges, pos + i))) {
          cuts.add(i)
        }
      }
      const boundaries = [0, ...[...cuts].sort((a, b) => a - b), text.length]
      for (let i = 0; i < boundaries.length - 1; i++) {
        const segStart = boundaries[i]
        const segEnd = boundaries[i + 1]
        const piece = text.slice(segStart, segEnd)
        if (piece.length === 0) continue
        const segPosStart = pos + segStart
        const covered = inRanges(ctx.ranges, segPosStart)
        const next: BnInlineNode = {
          type: 'text',
          text: piece,
          styles: { ...(item.styles ?? {}), ...(covered ? { highlight: true } : {}) }
        }
        out.push(next)
      }
      pos += text.length
      continue
    }
    if (item.type && NEWLINE_INLINE_TYPES.has(item.type)) {
      pos += 1
      out.push(cloneInline(item))
      continue
    }
    if ((item.type === 'mcLink' || item.type === 'link' || item.type === 'sup' || item.type === 'sub') && Array.isArray(item.content)) {
      const next = cloneInline(item)
      next.content = transformInlineArray(item.content as BnInlineNode[], pos, ctx)
      // 内部递归已推进可见长度：重算内部文本总长
      pos += visibleLengthOfInlineArray(item.content as BnInlineNode[])
      out.push(next)
      continue
    }
    if (item.type === 'inlineCode') {
      // plain 原子：计可见长度但内容不可分片（高亮能力边界，见文件头）
      pos += typeof item.content === 'string' ? item.content.length : 0
      out.push(cloneInline(item))
      continue
    }
    // 零宽原子与未知 inline：不计长度，原样保留
    out.push(cloneInline(item))
  }
  return mergeAdjacentTextInlines(out)
}

/** 行内数组可见长度（与 transformInlineArray 的计长口径一致） */
function visibleLengthOfInlineArray(items: BnInlineNode[]): number {
  let len = 0
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    if (item.type === 'text' && typeof item.text === 'string') {
      len += item.text.length
      continue
    }
    if (item.type && NEWLINE_INLINE_TYPES.has(item.type)) {
      len += 1
      continue
    }
    if ((item.type === 'mcLink' || item.type === 'link' || item.type === 'sup' || item.type === 'sub') && Array.isArray(item.content)) {
      len += visibleLengthOfInlineArray(item.content as BnInlineNode[])
      continue
    }
    if (item.type === 'inlineCode') {
      len += typeof item.content === 'string' ? item.content.length : 0
      continue
    }
  }
  return len
}

/** inline 在 offset 处是否落在其内部（用于引用挂后判定）：text/lineBreak/inlineCode/mcLink/sup/sub 的覆盖区间 */
interface InlineSpan {
  start: number
  end: number
  /** 是否原子体（不可在其内部插入引用） */
  atomic: boolean
}

function spansOfInlineArray(items: BnInlineNode[], basePos: number): Array<{ item: BnInlineNode; span: InlineSpan }> {
  const out: Array<{ item: BnInlineNode; span: InlineSpan }> = []
  let pos = basePos
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    let len = 0
    let atomic = false
    if (item.type === 'text' && typeof item.text === 'string') {
      len = item.text.length
    } else if (item.type && NEWLINE_INLINE_TYPES.has(item.type)) {
      len = 1
    } else if (item.type === 'inlineCode') {
      len = typeof item.content === 'string' ? item.content.length : 0
      atomic = true
    } else if (
      (item.type === 'mcLink' || item.type === 'link' || item.type === 'sup' || item.type === 'sub') &&
      Array.isArray(item.content)
    ) {
      len = visibleLengthOfInlineArray(item.content as BnInlineNode[])
      atomic = true
    }
    out.push({ item, span: { start: pos, end: pos + len, atomic } })
    pos += len
  }
  return out
}

/**
 * 在已变换的行内数组上插入脚注引用原子（depth-0 插入）。
 * 引用 offset 落入原子（链接/inlineCode）内部时挂到该原子之后——
 * 对照原版「引用只加在最后一个片段末尾」的原子边界语义。
 */
function insertFootnoteRefs(items: BnInlineNode[], basePos: number, refs: RefInsertion[]): BnInlineNode[] {
  if (!refs.length) return items
  const sorted = [...refs].sort((a, b) => a.offset - b.offset || a.seq - b.seq)
  const makeRef = (footnoteId: string): BnInlineNode => ({
    type: 'footnoteRef',
    props: { footnoteId }
  })

  const out: BnInlineNode[] = []
  const spans = spansOfInlineArray(items, basePos)
  let refIndex = 0

  // 数组起始位置的引用（空块/区间在首字符前）
  while (refIndex < sorted.length && sorted[refIndex].offset <= basePos) {
    out.push(makeRef(sorted[refIndex].footnoteId))
    refIndex += 1
  }

  for (const entry of spans) {
    const { item, span } = entry
    // 落在该 item 起点之前（含恰在起点）且未消费的引用：先输出（防止跨空原子丢失）
    while (refIndex < sorted.length && sorted[refIndex].offset <= span.start) {
      out.push(makeRef(sorted[refIndex].footnoteId))
      refIndex += 1
    }
    if (item.type === 'text' && typeof item.text === 'string') {
      // 收集落在 text 内部的引用点（不含起点——已在上方处理；含终点前的内部点）
      const internalOffsets: number[] = []
      while (
        refIndex < sorted.length &&
        sorted[refIndex].offset > span.start &&
        sorted[refIndex].offset < span.end
      ) {
        internalOffsets.push(sorted[refIndex].offset)
        refIndex += 1
      }
      if (!internalOffsets.length) {
        out.push(item)
      } else {
        let cursor = 0
        let written = 0
        for (const absOffset of internalOffsets) {
          const rel = absOffset - span.start
          if (rel > cursor) {
            out.push({ ...item, text: item.text.slice(cursor, rel), styles: { ...(item.styles ?? {}) } })
          }
          out.push(makeRef(sorted[refIndex - internalOffsets.length + written].footnoteId))
          written += 1
          cursor = rel
        }
        if (cursor < item.text.length) {
          out.push({ ...item, text: item.text.slice(cursor), styles: { ...(item.styles ?? {}) } })
        }
      }
    } else {
      // 原子/换行：内部不可插入，整体输出后消费「落在其内部或终点」的引用
      out.push(item)
      while (
        refIndex < sorted.length &&
        sorted[refIndex].offset > span.start &&
        sorted[refIndex].offset <= span.end
      ) {
        out.push(makeRef(sorted[refIndex].footnoteId))
        refIndex += 1
      }
    }
  }

  // 收尾：数组末尾之后（含末尾）的引用全部追加
  while (refIndex < sorted.length) {
    out.push(makeRef(sorted[refIndex].footnoteId))
    refIndex += 1
  }
  return out
}

// —————————————————————————————— 块内容变换分发 ——————————————————————————————

/**
 * 单块行内内容变换：content 数组 / tableContent 单元格递归。
 * 每个 inline 数组都是独立的可见坐标系（对照 pmTextModel 的块内计数）。
 */
function transformBlockContent(block: BnBlockNode, ranges: InlineRange[], refs: RefInsertion[]): void {
  const ctx: TransformContext = {
    ranges,
    refs
  }
  const content = block.content
  if (Array.isArray(content)) {
    const transformed = transformInlineArray(content as BnInlineNode[], 0, ctx)
    block.content = refs.length ? insertFootnoteRefs(transformed, 0, refs) : transformed
    return
  }
  if (content && typeof content === 'object' && (content as BnTableContent).rows) {
    const table = content as BnTableContent
    for (const row of table.rows ?? []) {
      const cells = Array.isArray(row.cells) ? row.cells : []
      for (let cellIndex = 0; cellIndex < cells.length; cellIndex++) {
        const cell = cells[cellIndex]
        if (!Array.isArray(cell)) continue
        // 表格单元格共享块坐标系：逐单元独立计数会错位——按行主序累加偏移
        let base = 0
        for (const priorRow of (table.rows ?? [])) {
          if (priorRow === row) break
          for (const priorCell of Array.isArray(priorRow.cells) ? priorRow.cells : []) {
            if (Array.isArray(priorCell)) base += visibleLengthOfInlineArray(priorCell as BnInlineNode[])
          }
        }
        for (let priorCellIndex = 0; priorCellIndex < cellIndex; priorCellIndex++) {
          const priorCell = cells[priorCellIndex]
          if (Array.isArray(priorCell)) base += visibleLengthOfInlineArray(priorCell as BnInlineNode[])
        }
        const transformed = transformInlineArray(cell as BnInlineNode[], base, ctx)
        cells[cellIndex] = refs.length ? insertFootnoteRefs(transformed, base, refs) : transformed
      }
    }
  }
}

// —————————————————————————————— 主入口 ——————————————————————————————

/**
 * 生成带脚注的 Markdown。完全不修改编辑器状态——在 BN JSON 深拷贝上操作。
 */
export function exportAnnotationsAsFootnotedMarkdown(input: FootnoteExportInput): FootnoteExportResult {
  const format = input.format ?? 'highlight-footnote'
  const blocksCopy = JSON.parse(JSON.stringify(input.blocks ?? [])) as BnBlockNode[]

  const serializeAll = (blocks: BnBlockNode[]): string =>
    blocks.map((block) => serializeIrBlock(bnBlockToIr(block as BnJsonBlock))).join('\n\n')

  if (input.annotations.length === 0) {
    return { markdown: serializeAll(blocksCopy), exportedCount: 0, skippedIds: [] }
  }

  // —— 解析：与 bridge 同一管道（tracker 留存优先级 + 精确/模糊全文匹配） ——
  const model = buildAnnotationTextModel(input.pmDoc)
  const results = resolveAnnotationsOnModel(input.annotations, model, {
    trackers: input.trackers ?? new Map()
  })

  // —— 文档序排序（对照原版 encounter 序：导出脚注编号按正文出现顺序分配） ——
  const located = results.filter(
    (result) => result.textStart !== undefined && result.textEnd !== undefined
  ) as Array<Required<Pick<typeof results[number], 'id' | 'textStart' | 'textEnd'>> & typeof results[number]>
  located.sort((a, b) => a.textStart - b.textStart || a.textEnd - b.textEnd)

  const locatedIds = new Set(located.map((result) => result.id))
  const skippedIds = input.annotations.map((a) => a.id).filter((id) => !locatedIds.has(id))

  // —— 脚注编号分配（对照原版：文档既有占用避让，按 encounter 序递增） ——
  const usedIds = new Set(collectFootnoteStateFromDocument(input.blocks).usedIds)
  const footnoteAssignment = new Map<string, string>()
  for (const result of located) {
    const nextId = computeNextFootnoteId(usedIds)
    footnoteAssignment.set(result.id, nextId)
    usedIds.add(nextId)
  }

  // —— 全文坐标 → 块内坐标：区间按块切分，引用点记在最后一块 ——
  const blockInfoByKey = new Map(model.blocks.map((info) => [info.key, info]))
  const indexed = indexBnBlocksByKey(blocksCopy)
  const indexByKey = new Map(indexed.map((entry) => [entry.key, entry.block]))
  const annotationById = new Map(input.annotations.map((a) => [a.id, a]))

  interface BlockWork {
    ranges: InlineRange[]
    refs: RefInsertion[]
  }
  const workByKey = new Map<string, BlockWork>()
  let refSeq = 0

  for (const result of located) {
    const footnoteId = footnoteAssignment.get(result.id)
    if (!footnoteId) continue
    // 区间覆盖的块：visible 坐标 [textStart, textEnd) 与块 [info.textStart, info.textStart+len) 相交
    const affected: Array<{ key: string; localStart: number; localEnd: number }> = []
    for (const info of model.blocks) {
      if (!info.annotatable || info.textStart < 0) continue
      const blockStart = info.textStart
      const blockEnd = info.textStart + info.textLength
      const overlapStart = Math.max(result.textStart, blockStart)
      const overlapEnd = Math.min(result.textEnd, blockEnd)
      if (overlapStart >= overlapEnd) continue
      affected.push({
        key: info.key,
        localStart: overlapStart - blockStart,
        localEnd: overlapEnd - blockStart
      })
    }
    if (!affected.length) continue
    for (const part of affected) {
      let work = workByKey.get(part.key)
      if (!work) {
        work = { ranges: [], refs: [] }
        workByKey.set(part.key, work)
      }
      work.ranges.push({ start: part.localStart, end: part.localEnd })
    }
    // 引用插在最后受影响块的局部 end（对照原版「最后一个 MarkNode 末尾」）
    const last = affected[affected.length - 1]
    workByKey.get(last.key)?.refs.push({ offset: last.localEnd, footnoteId, seq: refSeq++ })
  }

  // —— 区间合并（重叠标注的并集高亮；引用点保持各自独立） ——
  for (const [key, work] of workByKey) {
    work.ranges.sort((a, b) => a.start - b.start || a.end - b.end)
    const merged: InlineRange[] = []
    for (const range of work.ranges) {
      const tail = merged[merged.length - 1]
      if (tail && range.start <= tail.end) {
        tail.end = Math.max(tail.end, range.end)
      } else {
        merged.push({ ...range })
      }
    }
    work.ranges = merged

    const block = indexByKey.get(key)
    const info = blockInfoByKey.get(key)
    if (!block || !info) continue
    if (EXCLUDED_BLOCK_TYPES.has(info.typeName)) continue
    transformBlockContent(block, work.ranges, work.refs)
  }

  // —— 文末追加脚注定义（按编号数值升序；对照原版 sortedEntries） ——
  const sortedEntries = [...footnoteAssignment.entries()].sort((a, b) => {
    const numA = Number.parseInt(a[1], 10)
    const numB = Number.parseInt(b[1], 10)
    return numA - numB
  })
  for (const [annotationId, footnoteId] of sortedEntries) {
    const annotation = annotationById.get(annotationId)
    if (!annotation) continue
    const commentText = (annotation.comment || '').trim()
    // 多行评论 → <br> 保持单行脚注定义（对照原版逐字语义；
    // IR 序列化层按普通文本转义规则输出，与 Lexical 影子序列化口径一致）
    const normalizedComment = commentText.replace(/\r?\n/g, '<br>')
    blocksCopy.push({
      type: 'footnoteDef',
      props: { footnoteId },
      content: normalizedComment
        ? [{ type: 'text', text: normalizedComment, styles: {} }]
        : []
    })
  }

  let markdown = serializeAll(blocksCopy)
  if (format === 'mark-footnote') {
    markdown = markdown.replace(/==([^=]+)==/g, '<mark>$1</mark>')
  }

  return {
    markdown,
    exportedCount: footnoteAssignment.size,
    skippedIds
  }
}
