/**
 * IR ↔ BlockNote 双向适配层 + 文档 diff / binding key 工具。
 *
 * 职责：
 * - irBlocksToBnJson：IR 块数组 → BN initialContent/replaceDocument 用 PartialBlock JSON，
 *   显式生成唯一块 id（zipp 对齐 fidelity 拉链 `{ir, keys}` 用）
 * - bnBlockToIr：BN 块 JSON（或 PM json 形态）→ 单块 IR（flush 时单块序列化的输入）
 * - assignBindingKeys：按文档顺序遍历顶层块，重复 id 按出现次序加序号后缀
 *   （保证 fidelityEngine 的 key 唯一性不变量）
 * - diffBnTopLevel：前后两份顶层块快照比对，输出内容变化的 binding key 与 prev 块
 * - deepEqualBn：结构深比较（JSON 值域），undefined 与键缺失等价
 *
 * 命名表冻结：footnoteDef/htmlTable/hr/customImage/equationBlock；
 * footnoteRef/wikiLink/citation/inlineEquation/sup/sub/lineBreak 为原子；
 * comment 为可编辑 styled inline。
 * 本文件内的 spec 定义是装配层占位实现（vanilla render，headless 可跑）；
 * 正式 React 渲染实现在 markdown/nodes/，按同键名装配。
 *
 * 实证依据：
 * - inline 块的 `\n` 折叠进 text 字符串（无 hardBreak 节点进文档），
 *   编辑语义统一；反向转换把 text 内 `\n` 拆为 hardBreak{style:'soft'}
 * - IR hardBreak 三形态经自定义原子 inline `lineBreak`（props style/marker）保真
 * - inlineCode 裁定（2026-12-12 升级）：标准 `code` style Mark（`inclusive: false`、`excludes` 格式化 mark、关闭原生输入/粘贴规则）
 * - tableContent 原生支持 headerRows 前缀计数；非前缀分隔行标记无法表达
 * - 默认 link 不可重名扩展（tiptap 扩展冲突实证），行内链接走自定义 `mcLink` styled inline
 */

import {
  BlockNoteSchema,
  createBlockSpec,
  createInlineContentSpec,
  createStyleSpec,
  createStyleSpecFromTipTapMark,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs
} from '@blocknote/core'
import { createNumberedIndexingPlugin } from './numberedIndexing'
import { parseInlineLines } from './irParse'
import type {
  IrAlertType,
  IrBlock,
  IrInline,
  IrListItemBlock,
  IrMark,
  IrTableBlock
} from './irTypes'

// —————————————————————————————— BN JSON 最小类型（避免 any；BlockNote 泛型过深，适配层只用稳定 JSON 域） ——————————————————————————————

/** BN json 文本节点（styles 为标记名→值） */
export interface BnJsonText {
  type: 'text'
  text: string
  styles: Record<string, unknown>
}

/** BN json 非文本 inline（原子/styled/plain/link-like 共用宽松形态） */
export interface BnJsonInlineNode {
  type: string
  props?: Record<string, unknown>
  content?: unknown
  styles?: Record<string, unknown>
}

export type BnJsonInline = BnJsonText | BnJsonInlineNode

export interface BnJsonTableCellObj {
  type: string
  content?: unknown
  props?: Record<string, unknown>
}

export interface BnJsonTableContent {
  type: 'tableContent'
  rows: { cells: unknown[] }[]
  columnWidths?: unknown
  headerRows?: number
  headerCols?: number
}

/** BN 顶层块 JSON（PartialBlock 与 Block 的公共宽松形态） */
export interface BnJsonBlock {
  id?: string
  type: string
  props?: Record<string, unknown>
  content?: unknown
  children?: BnJsonBlock[]
}

// —————————————————————————————— id 生成 ——————————————————————————————

let fallbackCounter = 0

/** 生成全局唯一块 id（crypto.randomUUID 优先，跨进程不依赖 BlockNote 内部 generateID） */
export function generateBnBlockId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (c && typeof c.randomUUID === 'function') {
    return c.randomUUID()
  }
  fallbackCounter += 1
  return `irb-${Date.now().toString(36)}-${fallbackCounter}-${Math.random().toString(36).slice(2, 10)}`
}

// —————————————————————————————— 深比较 / binding key ——————————————————————————————

/**
 * JSON 值域深比较。undefined 与键缺失等价（props 默认值回填差异容忍）。
 * 数组顺序敏感（块内容顺序即语义）。
 */
export function deepEqualBn(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!deepEqualBn(a[i], b[i])) return false
    }
    return true
  }
  const aObj = a as Record<string, unknown>
  const bObj = b as Record<string, unknown>
  const keys = new Set([...Object.keys(aObj), ...Object.keys(bObj)])
  for (const key of keys) {
    const av = aObj[key]
    const bv = bObj[key]
    if (av === undefined && bv === undefined) continue
    if (!deepEqualBn(av, bv)) return false
  }
  return true
}

/**
 * 按文档顺序为顶层块分配唯一 binding key（架构修正案第 5 条）。
 * 首次出现的 id 原样；重复 id 追加 `#序号` 后缀（序号 = 第几次出现）。
 * 返回与 blocks 平行的 key 数组。
 */
export function assignBindingKeys(blocks: ReadonlyArray<Pick<BnJsonBlock, 'id'>>): string[] {
  const seen = new Map<string, number>()
  return blocks.map((block, index) => {
    const base = block.id ?? `__noid-${index}`
    const count = (seen.get(base) ?? 0) + 1
    seen.set(base, count)
    return count === 1 ? base : `${base}#${count}`
  })
}

/** diff 输出：内容变化的绑定块（prev/next 平行），结构与插入/删除由 assemble 层天然处理 */
export interface BnTopLevelDiff {
  changed: { key: string; prev: BnJsonBlock; next: BnJsonBlock }[]
}

/**
 * 顶层块 diff：binding key 对齐 + deepEqualBn 内容比对。
 * 仅在「同 key 块内容不同」时报告变化；key 增删（插入/删除/重复 id 位移）不报告——
 * 新块必然无原文锚走全新导出，删除/移动靠 assemble 的 key 序列重组天然正确。
 */
export function diffBnTopLevel(
  prevBlocks: BnJsonBlock[],
  prevKeys: string[],
  nextBlocks: BnJsonBlock[],
  nextKeys: string[]
): BnTopLevelDiff {
  const prevIndex = new Map<string, number>()
  for (let i = 0; i < prevKeys.length; i++) {
    prevIndex.set(prevKeys[i], i)
  }
  const changed: BnTopLevelDiff['changed'] = []
  for (let i = 0; i < nextKeys.length; i++) {
    const key = nextKeys[i]
    const prevPos = prevIndex.get(key)
    if (prevPos === undefined) continue
    const prev = prevBlocks[prevPos]
    const next = nextBlocks[i]
    if (!deepEqualBn(stripId(prev), stripId(next))) {
      changed.push({ key, prev, next })
    }
  }
  return { changed }
}

function stripId(block: BnJsonBlock): BnJsonBlock {
  // id 不参与内容比对（重复 id 场景下位置移动不应判 dirty）
  if (block.id === undefined) return stripTableColumnWidths(block)
  const { id: _id, ...rest } = block
  return stripTableColumnWidths(rest as BnJsonBlock)
}

/**
 * columnWidths 是纯视觉态（不写回 markdown，序列化无对应语义）——
 * 拖列宽产生的 columnWidths 键不该让块判 dirty，否则每拖一次都是无谓的
 * 冗余序列化与 undo-baseline 噪音（table-resize tag 豁免语义）。
 */
function stripTableColumnWidths(block: BnJsonBlock): BnJsonBlock {
  if (block.type !== 'table' || typeof block.content !== 'object' || block.content === null) return block
  const content = block.content as Record<string, unknown>
  if (!('columnWidths' in content)) return block
  const { columnWidths: _cw, ...rest } = content
  return { ...block, content: rest } as BnJsonBlock
}

// —————————————————————————————— 行内转换：IR → BN ——————————————————————————————

const IR_MARKS: IrMark[] = ['bold', 'italic', 'strike', 'underline', 'highlight']

function marksToStyles(marks: IrMark[]): Record<string, unknown> {
  const styles: Record<string, unknown> = {}
  for (const mark of marks) {
    if (IR_MARKS.includes(mark)) {
      styles[mark] = true
    }
  }
  return styles
}

/**
 * 把含 `\n` 的文本拆成 text/lineBreak(soft) 交替序列。
 * 防御路径：IR 契约中 text 内不应有 `\n`（hardBreak 已原子化），
 * 但反向再正向往返时可能混入（如用户新输入产生的 soft 换行先转 IR 再转回）。
 */
function pushTextWithNewlines(out: BnJsonInline[], text: string, styles: Record<string, unknown>): void {
  const segments = text.split('\n')
  for (let i = 0; i < segments.length; i++) {
    if (segments[i].length > 0) {
      out.push({ type: 'text', text: segments[i], styles: { ...styles } })
    }
    if (i < segments.length - 1) {
      out.push({ type: 'lineBreak', props: { style: 'soft' } })
    }
  }
}

/** 单个 IR inline → BN inline JSON 数组（一个 IR inline 可能展开为多个 BN inline） */
export function irInlineToBn(inline: IrInline): BnJsonInline[] {
  switch (inline.kind) {
    case 'text': {
      const styles = marksToStyles(inline.marks)
      if (!inline.text.includes('\n')) {
        return inline.text.length > 0 ? [{ type: 'text', text: inline.text, styles }] : []
      }
      const out: BnJsonInline[] = []
      pushTextWithNewlines(out, inline.text, styles)
      return out
    }
    case 'hardBreak':
      return [
        {
          type: 'lineBreak',
          props: {
            style: inline.style,
            // 可选 prop 语义（实证）：undefined 不进 JSON，显式空串/空格串保留
            ...(inline.marker !== undefined ? { marker: inline.marker } : {})
          }
        }
      ]
    case 'link': {
      const inner: BnJsonInline[] = []
      for (const child of inline.text) {
        inner.push(...irInlineToBn(child))
      }
      return [
        {
          type: 'mcLink',
          props: {
            href: inline.url,
            ...(inline.title !== undefined ? { title: inline.title } : {}),
            bare: inline.bare === true
          },
          content: inner
        }
      ]
    }
    case 'inlineCode':
      return inline.text.length > 0 ? [{ type: 'text', text: inline.text, styles: { code: true } }] : []
    case 'inlineEquation':
      return [{ type: 'inlineEquation', props: { latex: inline.latex } }]
    case 'sup':
      return [
        {
          type: 'sup',
          props: {},
          content: [{ type: 'text', text: inline.text, styles: {} }]
        }
      ]
    case 'sub':
      return [
        {
          type: 'sub',
          props: {},
          content: [{ type: 'text', text: inline.text, styles: {} }]
        }
      ]
    case 'footnoteRef':
      return [{ type: 'footnoteRef', props: { footnoteId: inline.id } }]
    case 'wikiLink':
      return [
        {
          type: 'wikiLink',
          props: {
            target: inline.target,
            // undefined 不进 JSON 而显式空串保留——`[[t]]` 与 `[[t|]]` 的区分全靠它
            ...(inline.display !== undefined ? { display: inline.display } : {}),
            ...(inline.anchor !== undefined ? { anchor: inline.anchor } : {})
          }
        }
      ]
    case 'citation':
      return [{ type: 'citation', props: { raw: inline.raw } }]
    case 'comment':
      return [
        {
          type: 'comment',
          props: {},
          content: [{ type: 'text', text: inline.raw, styles: {} }]
        }
      ]
    case 'img': {
      // 行内图片在 IR 契约中无编辑器语义（历史现状即按文本转义导出）；
      // 适配层降级为文本节点，字节责任由序列化层的转义规则承担
      const alt = inline.alt
      const src = inline.src
      return [
        {
          type: 'text',
          text: `![${alt}](${src})`,
          styles: {}
        }
      ]
    }
  }
}

/** IR inline 序列 → BN inline content 数组 */
export function irInlinesToBn(inlines: IrInline[]): BnJsonInline[] {
  const out: BnJsonInline[] = []
  for (const inline of inlines) {
    out.push(...irInlineToBn(inline))
  }
  return out
}

// —————————————————————————————— 块转换：IR → BN ——————————————————————————————

function irTableToBnContent(table: IrTableBlock): BnJsonTableContent {
  // headerRows 前缀计数：连续打头的 rowHeader=true 行数；非前缀分隔行标记无法表达
  let headerRows = 0
  while (headerRows < table.rowHeader.length && table.rowHeader[headerRows] === true) {
    headerRows += 1
  }
  return {
    type: 'tableContent',
    rows: table.rows.map((row) => ({
      cells: row.map((cellInlines) => irInlinesToBn(cellInlines))
    })),
    ...(headerRows > 0 ? { headerRows } : {})
  }
}

function listTypeToBn(listType: IrListItemBlock['listType']): string {
  switch (listType) {
    case 'bullet':
      return 'bulletListItem'
    case 'ordered':
      return 'numberedListItem'
    case 'check':
      return 'checkListItem'
  }
}

function irListItemToBn(item: IrListItemBlock): BnJsonBlock {
  const props: Record<string, unknown> = {}
  if (item.markerChar) props.markerChar = item.markerChar
  if (item.listType === 'check') props.checked = item.checked === true
  if (item.listType === 'ordered' && item.startNumber !== undefined) props.start = item.startNumber
  return {
    type: listTypeToBn(item.listType),
    props,
    content: irInlinesToBn(item.content),
    children: item.children.map((child) => irListItemToBn(child))
  }
}

/** 单个 IR 块 → BN PartialBlock JSON（不含 id；id 由 irBlocksToBnJson 统一分配） */
export function irBlockToBnJson(block: IrBlock): BnJsonBlock {
  switch (block.kind) {
    case 'paragraph':
      return { type: 'paragraph', content: irInlinesToBn(block.content) }
    case 'heading':
      return { type: 'heading', props: { level: block.level }, content: irInlinesToBn(block.content) }
    case 'quote':
      return { type: 'quote', content: irInlinesToBn(block.content) }
    case 'callout':
      return { type: 'callout', props: { alertType: block.alertType }, content: irInlinesToBn(block.content) }
    case 'codeBlock':
      return {
        type: 'codeBlock',
        props: {
          language: block.language ?? '',
          meta: block.meta ?? '',
          fence: block.fence ?? ''
        },
        content: block.codeText
      }
    case 'listItem':
      return irListItemToBn(block)
    case 'table':
      return { type: 'table', content: irTableToBnContent(block) }
    case 'image':
      return {
        type: 'customImage',
        props: {
          alt: block.alt,
          src: block.src,
          ...(block.title !== undefined ? { title: block.title } : {}),
          ...(block.attrs !== undefined ? { attrs: block.attrs } : {}),
          ...(block.angleSrc === true ? { angleSrc: true } : {})
        }
      }
    case 'equationBlock':
      return { type: 'equationBlock', content: block.latex }
    case 'footnoteDef':
      return {
        type: 'footnoteDef',
        props: { footnoteId: block.footnoteId },
        content: irInlinesToBn(block.content)
      }
    case 'hr':
      // 契约序列化回退形态：无原文标记的新块导出 `---`，与 propSchema 默认值一致
      return { type: 'hr', props: { marker: block.hrMarker ?? '---' } }
    case 'htmlTable':
      return { type: 'htmlTable', props: { html: block.html } }
    case 'fileEmbed':
      return {
        type: 'fileEmbed',
        props: {
          target: block.target,
          ...(block.display !== undefined ? { display: block.display } : {}),
          ...(block.anchor !== undefined ? { anchor: block.anchor } : {})
        }
      }
  }
}

export interface IrToBnConversion {
  /** BN initialContent / replaceDocument 可用的顶层块数组（每块含显式唯一 id） */
  jsonBlocks: BnJsonBlock[]
  /** 与 irBlocks 平行的块 id（fidelity 拉链 `{ir, keys}` 的 keys=[id] 来源） */
  ids: string[]
}

/**
 * IR 块数组 → BN 文档 JSON，显式分配唯一 id。
 * IR 顶层块与 BN 顶层块 1:1（架构第八节修正案第 1 条：quote 扁平天然对齐，
 * composite group 机制仅作防御网，正常路径不触发）。
 */
export function irBlocksToBnJson(irBlocks: IrBlock[]): IrToBnConversion {
  const ids: string[] = []
  const jsonBlocks: BnJsonBlock[] = []
  const usedIds = new Set<string>()
  for (const ir of irBlocks) {
    let id = generateBnBlockId()
    while (usedIds.has(id)) {
      id = generateBnBlockId()
    }
    usedIds.add(id)
    ids.push(id)
    jsonBlocks.push({ ...irBlockToBnJson(ir), id })
  }
  return { jsonBlocks, ids }
}

// —————————————————————————————— 行内转换：BN → IR ——————————————————————————————

function stylesToMarks(styles: Record<string, unknown> | undefined): IrMark[] {
  const marks: IrMark[] = []
  if (!styles) return marks
  for (const mark of IR_MARKS) {
    if (styles[mark] === true) {
      marks.push(mark)
    }
  }
  return marks
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function numOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 把 styled/plain inline 的内部 content 提取为纯文本（sup/sub 语义只承载纯文本） */
function flattenBnInlineText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const part of content) {
    if (part && typeof part === 'object') {
      const obj = part as BnJsonInlineNode & { text?: unknown }
      if (obj.type === 'text' && typeof obj.text === 'string') {
        out += obj.text
      } else {
        out += flattenBnInlineText(obj.content)
      }
    }
  }
  return out
}

/**
 * 把 text 内 `\n` 拆为 hardBreak{style:'soft'} 的 IR 序列。
 * 实证：BN inline 块的 `\n` 折叠进 text 字符串（无 hardBreak 节点进文档），
 * 用户新产生的换行与导入的 soft 换行在编辑器内形态统一。
 */
function pushIrTextWithBreaks(out: IrInline[], text: string, marks: IrMark[]): void {
  const segments = text.split('\n')
  for (let i = 0; i < segments.length; i++) {
    if (segments[i].length > 0) {
      // 与前一个 text 同 marks 时合并（BN json 相邻同格式 text 节点是常态）
      const prev = out[out.length - 1]
      if (
        i === 0 &&
        prev &&
        prev.kind === 'text' &&
        prev.marks.length === marks.length &&
        prev.marks.every((m) => marks.includes(m))
      ) {
        prev.text += segments[i]
      } else {
        out.push({ kind: 'text', text: segments[i], marks: [...marks] })
      }
    }
    if (i < segments.length - 1) {
      out.push({ kind: 'hardBreak', style: 'soft' })
    }
  }
}

function flattenNestedLinks(inlines: IrInline[]): IrInline[] {
  const out: IrInline[] = []
  for (const inline of inlines) {
    if (inline.kind === 'link') {
      out.push(...flattenNestedLinks(inline.text))
    } else {
      out.push(inline)
    }
  }
  return out
}

/** BN inline JSON → IR inline 序列（一个 BN inline 可能展开为多个 IR inline） */
export function bnInlineToIr(inline: BnJsonInline): IrInline[] {
  if (inline.type === 'text') {
    const text = (inline as BnJsonText).text ?? ''
    const styles = (inline as BnJsonText).styles
    if (styles?.code === true && text.length > 0) {
      return [{ kind: 'inlineCode', text }]
    }
    const marks = stylesToMarks(styles)
    if (text.length === 0) return []
    const out: IrInline[] = []
    pushIrTextWithBreaks(out, text, marks)
    return out
  }

  const node = inline as BnJsonInlineNode
  // props（BN 层）与 attrs（PM json 层）双形态兼容
  const props = (node.props ?? (node as unknown as { attrs?: Record<string, unknown> }).attrs ?? {}) as Record<
    string,
    unknown
  >

  switch (node.type) {
    case 'lineBreak': {
      const style = str(props.style)
      const validStyle = style === 'spaces' || style === 'backslash' || style === 'soft' ? style : 'soft'
      return [
        {
          kind: 'hardBreak',
          style: validStyle,
          // 存在性语义：显式空串/空格串必须保留（两空格以上硬换行的原样标记）
          ...(typeof props.marker === 'string' ? { marker: props.marker } : {})
        }
      ]
    }
    case 'hardBreak':
      // 原生 hardBreak（防御路径：正常进不了文档）→ soft
      return [{ kind: 'hardBreak', style: 'soft' }]
    case 'mcLink': {
      const inner: IrInline[] = []
      if (Array.isArray(node.content)) {
        for (const child of node.content) {
          inner.push(...bnInlineToIr(child as BnJsonInline))
        }
      }
      const bare = props.bare === true
      return [
        {
          kind: 'link',
          text: flattenNestedLinks(inner),
          url: str(props.href),
          // 存在性语义：`[x](url)` 与 `[x](url "")` 导出形态不同
          ...(typeof props.title === 'string' ? { title: props.title } : {}),
          ...(bare ? { bare } : {})
        }
      ]
    }
    case 'link': {
      // 原生 link 兜底（理论上 mcLink 全覆盖；防御 schema 未替换场景）
      const inner: IrInline[] = []
      if (Array.isArray(node.content)) {
        for (const child of node.content) {
          inner.push(...bnInlineToIr(child as BnJsonInline))
        }
      }
      const topHref = (node as unknown as { href?: unknown }).href
      return [{ kind: 'link', text: inner, url: str(topHref ?? props.href) }]
    }
    case 'inlineCode':
      return [{ kind: 'inlineCode', text: flattenBnInlineText(node.content) }]
    case 'inlineEquation':
      return [{ kind: 'inlineEquation', latex: str(props.latex) }]
    case 'sup':
      return [{ kind: 'sup', text: flattenBnInlineText(node.content) }]
    case 'sub':
      return [{ kind: 'sub', text: flattenBnInlineText(node.content) }]
    case 'footnoteRef':
      return [{ kind: 'footnoteRef', id: str(props.footnoteId) }]
    case 'wikiLink': {
      return [
        {
          kind: 'wikiLink',
          target: str(props.target),
          // 存在性语义：`[[t|]]`（显式空别名）与 `[[t]]`（无别名）的区分
          ...(typeof props.display === 'string' ? { display: props.display } : {}),
          ...(typeof props.anchor === 'string' ? { anchor: props.anchor } : {})
        }
      ]
    }
    case 'citation':
      return [{ kind: 'citation', raw: str(props.raw) }]
    case 'comment':
      return [{ kind: 'comment', raw: flattenBnInlineText(node.content) }]
    default:
      // 未知 inline：尽力提取文本，避免静默丢内容
      if (node.content !== undefined) {
        const text = flattenBnInlineText(node.content)
        return text ? [{ kind: 'text', text, marks: [] }] : []
      }
      return []
  }
}

/** BN inline content 数组 → IR inline 序列 */
export function bnInlinesToIr(content: unknown): IrInline[] {
  const out: IrInline[] = []
  if (typeof content === 'string') {
    pushIrTextWithBreaks(out, content, [])
    return out
  }
  if (!Array.isArray(content)) return out
  for (const inline of content) {
    if (inline && typeof inline === 'object') {
      out.push(...bnInlineToIr(inline as BnJsonInline))
    }
  }
  return out
}

// —————————————————————————————— 块转换：BN → IR ——————————————————————————————

/** 提取 plain content（codeBlock/equationBlock）的纯文本 */
function bnPlainContentToText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text') {
        return str((part as { text?: unknown }).text)
      }
      return ''
    })
    .join('')
}

/**
 * BN 文档 JSON 内容 → 换行保留纯文本（块类型转换的文本搬运用）。
 *
 * 与 bnPlainContentToText 的差异：面向 inline 内容系块（段落/标题/引用/列表项），
 * lineBreak 原子转 '\n'、styled inline（mcLink/inlineCode/sup/sub）递归下钻、
 * text 分片内的原始 '\n' 原样保留；零宽原子（footnoteRef/wikiLink 等）丢弃——
 * 转换成纯文本目标（codeBlock）时语法标记本就不可逆，静默丢弃优于保留错误文本。
 * BN 的 updateBlock 类型转换对 inline→plain 不做换行搬运（实证：lineBreak 原子与
 * 原始 \n 全丢，多行被合并为单行）——调用方必须自行组装 content 再 updateBlock。
 */
export function bnContentToPlainText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part) => bnInlineToPlainTextPart(part)).join('')
}

function bnInlineToPlainTextPart(part: unknown): string {
  if (typeof part === 'string') return part
  if (!part || typeof part !== 'object') return ''
  const node = part as { type?: unknown; text?: unknown; content?: unknown }
  if (node.type === 'lineBreak' || node.type === 'hardBreak') return '\n'
  if (node.type === 'text') return typeof node.text === 'string' ? node.text : str(node.text)
  if (typeof node.text === 'string') return node.text
  if (node.content !== undefined) return bnContentToPlainText(node.content)
  return ''
}

/**
 * plain 文本 → BN inline 内容（markdown 行内重解释）。
 *
 * 用途：codeBlock/equationBlock 转回 inline 内容系块（段落/标题/列表等）的 content 组装。
 * 纯文本搬运会把 `**`、`` ` ``、`_` 等按字面保留——导出时为防止被 markdown 重新解析
 * 必须转义成 `\*\*`、`\``，产生用户可见的反斜杠噪音（2026-12-03 用户实证反馈）。
 * 业界惯例（Notion 的代码块转文本）是把符号按 markdown 行内语法重新解释：
 * `**粗体**` 还原为粗体格式、`` `code` `` 还原为行内代码，格式信息无损返回，
 * 转义从源头失去存在必要。行间以 lineBreak 原子承载（soft 换行语义，
 * 与文本→代码方向的 lineBreak 搬运互逆）。
 */
export function plainTextToBnInlines(text: string): BnJsonInline[] {
  const inlines = parseInlineLines(text.split('\n'))
  return irInlinesToBn(inlines)
}

/** 表格单元格内容提取：inline 数组 / tableCell 对象（含 tableParagraph 下钻）双形态兼容 */
function bnCellToIrInline(cell: unknown): IrInline[] {
  if (typeof cell === 'string') {
    return bnInlinesToIr(cell)
  }
  if (Array.isArray(cell)) {
    return bnInlinesToIr(cell)
  }
  if (cell && typeof cell === 'object') {
    const cellObj = cell as BnJsonTableCellObj
    const content = cellObj.content
    if (Array.isArray(content)) {
      // PM 层形态：单元格内是 tableParagraph 包装，需下钻一层
      const first = content[0] as { type?: unknown; content?: unknown } | undefined
      if (first && typeof first === 'object' && first.type === 'tableParagraph') {
        return bnInlinesToIr(first.content)
      }
      return bnInlinesToIr(content)
    }
    if (content !== undefined) {
      return bnInlinesToIr(content)
    }
  }
  return []
}

function bnTableToIr(block: BnJsonBlock, content: BnJsonTableContent): IrTableBlock {
  const rows: IrInline[][][] = []
  for (const row of content.rows ?? []) {
    const cells: IrInline[][] = []
    for (const cell of row.cells ?? []) {
      cells.push(bnCellToIrInline(cell))
    }
    rows.push(cells)
  }
  const rowHeader: boolean[] = rows.map(() => false)
  const headerRows = numOrUndefined(content.headerRows) ?? 0
  for (let i = 0; i < Math.min(headerRows, rows.length); i++) {
    rowHeader[i] = true
  }
  return {
    kind: 'table',
    rows,
    rowHeader,
    byteStart: 0,
    byteEnd: 0,
    rawText: '',
    gapBefore: ''
  }
}

function bnListItemToIr(block: BnJsonBlock, props: Record<string, unknown>): IrListItemBlock {
  const listType: IrListItemBlock['listType'] =
    block.type === 'numberedListItem' ? 'ordered' : block.type === 'checkListItem' ? 'check' : 'bullet'
  const markerChar = str(props.markerChar)
  const children: IrListItemBlock[] = []
  for (const child of block.children ?? []) {
    // IR 契约：listItem children 只承载 listItem；非列表子块（BN 可任意嵌套）暂无法表达，
    // 属输入规则/交互就位前的不可达路径
    if (child.type === 'bulletListItem' || child.type === 'numberedListItem' || child.type === 'checkListItem') {
      const childProps = (child.props ?? {}) as Record<string, unknown>
      children.push(bnListItemToIr(child, childProps))
    }
  }
  return {
    kind: 'listItem',
    listType,
    checked: listType === 'check' ? props.checked === true : undefined,
    markerChar: markerChar || undefined,
    startNumber: listType === 'ordered' ? numOrUndefined(props.start) : undefined,
    content: bnInlinesToIr(block.content),
    children,
    byteStart: 0,
    byteEnd: 0,
    rawText: '',
    gapBefore: ''
  }
}

/**
 * 单个 BN 块 JSON → IR 块（flush 时单块序列化的输入）。
 * 输入接受 BN document 层块（props）或 PM 内层节点 json（attrs）双形态。
 * byteStart/byteEnd/rawText/gapBefore 置空——编辑器态块没有原文锚，
 * 原文锚只属于 fidelity 绑定层。
 */
export function bnBlockToIr(block: BnJsonBlock): IrBlock {
  const props = ((block.props ?? (block as unknown as { attrs?: Record<string, unknown> }).attrs) ?? {}) as Record<
    string,
    unknown
  >
  const base = { byteStart: 0, byteEnd: 0, rawText: '', gapBefore: '' }

  switch (block.type) {
    case 'paragraph':
      return { kind: 'paragraph', content: bnInlinesToIr(block.content), ...base }
    case 'heading': {
      const level = numOrUndefined(props.level) ?? 1
      return {
        kind: 'heading',
        level: Math.min(6, Math.max(1, Math.round(level))),
        content: bnInlinesToIr(block.content),
        ...base
      }
    }
    case 'quote':
      return { kind: 'quote', content: bnInlinesToIr(block.content), ...base }
    case 'callout': {
      const rawAlertType = str(props.alertType).toLowerCase()
      const alertType: IrAlertType = (
        rawAlertType === 'tip' ||
        rawAlertType === 'important' ||
        rawAlertType === 'warning' ||
        rawAlertType === 'caution'
          ? rawAlertType
          : 'note'
      ) as IrAlertType
      return { kind: 'callout', alertType, content: bnInlinesToIr(block.content), ...base }
    }
    case 'codeBlock': {
      const language = str(props.language)
      const meta = str(props.meta)
      const fence = str(props.fence)
      return {
        kind: 'codeBlock',
        language: language || undefined,
        meta: language && meta ? meta : undefined,
        codeText: bnPlainContentToText(block.content),
        fence: fence || undefined,
        ...base
      }
    }
    case 'bulletListItem':
    case 'numberedListItem':
    case 'checkListItem':
      return bnListItemToIr(block, props)
    case 'table': {
      const content = block.content as BnJsonTableContent | undefined
      if (content && content.type === 'tableContent') {
        return { ...bnTableToIr(block, content), ...base }
      }
      return { ...bnTableToIr(block, { type: 'tableContent', rows: [] }), ...base }
    }
    case 'customImage': {
      return {
        kind: 'image',
        alt: str(props.alt),
        src: str(props.src),
        ...(typeof props.title === 'string' ? { title: props.title } : {}),
        angleSrc: props.angleSrc === true ? true : undefined,
        ...(typeof props.attrs === 'string' ? { attrs: props.attrs } : {}),
        ...base
      }
    }
    case 'equationBlock':
      return { kind: 'equationBlock', latex: bnPlainContentToText(block.content), ...base }
    case 'footnoteDef':
      return {
        kind: 'footnoteDef',
        footnoteId: str(props.footnoteId),
        content: bnInlinesToIr(block.content),
        ...base
      }
    case 'hr': {
      const marker = str(props.marker)
      const validMarker = marker === '---' || marker === '***' || marker === '___' ? marker : undefined
      return { kind: 'hr', hrMarker: validMarker, ...base }
    }
    case 'divider':
      return { kind: 'hr', hrMarker: '---', ...base }
    case 'image': {
      const src = str(props.url ?? props.src)
      const alt = str(props.name ?? props.caption ?? props.alt)
      if (!src) return { kind: 'paragraph', content: [], ...base }
      return {
        kind: 'image',
        alt,
        src,
        ...(typeof props.title === 'string' && props.title ? { title: props.title } : {}),
        ...base
      }
    }
    case 'htmlTable':
      return { kind: 'htmlTable', html: str(props.html), ...base }
    case 'fileEmbed':
      return {
        kind: 'fileEmbed',
        target: str(props.target),
        ...(typeof props.display === 'string' ? { display: props.display } : {}),
        ...(typeof props.anchor === 'string' ? { anchor: props.anchor } : {}),
        ...base
      }
    default:
      // 未知块类型（如 pendingInsert 容器——正常路径在 adapter 上游被过滤）：
      // 尽力导出为段落保住文本
      return { kind: 'paragraph', content: bnInlinesToIr(block.content), ...base }
  }
}

// —————————————————————————————— schema 装配（vanilla 占位实现；生产渲染层为 markdown/nodes/） ——————————————————————————————

/** 标准块 props 三件套（与默认 spec 对齐，保证背景色/文字色/对齐不丢失） */
const STANDARD_BLOCK_PROPS = {
  backgroundColor: { default: 'default' },
  textColor: { default: 'default' },
  textAlignment: { default: 'left', values: ['left', 'center', 'right', 'justify'] as const }
}

/**
 * override 只替换渲染时，HTML 解析规则必须显式继承默认 spec。
 *
 * BlockNote 的粘贴管线是 markdown 文本 → HTML（`<ul><li><p>`/`<pre><code>`）→
 * schema HTML 解析，块类型靠默认 spec 的 `parse`/`parseContent` 才能从标签建块。
 * override 只给 render/键盘语义会把它们整体丢掉，粘贴结果退化为普通段落
 * （标题走未覆盖的默认 spec 所以仍正常）。`toExternalHTML` 一并继承，
 * 保证复制/导出仍是原结构。
 */
function defaultParseRules<T extends keyof typeof defaultBlockSpecs>(
  type: T
): Pick<
  (typeof defaultBlockSpecs)[T]['implementation'],
  'parse' | 'parseContent' | 'toExternalHTML' | 'runsBefore'
> {
  const implementation = defaultBlockSpecs[type].implementation as (typeof defaultBlockSpecs)[T]['implementation']
  const rules: ReturnType<typeof defaultParseRules<T>> = {
    parse: implementation.parse,
    parseContent: implementation.parseContent,
    toExternalHTML: implementation.toExternalHTML
  }
  // checkListItem 默认声明 runsBefore:['bulletListItem']——解析顺序决定带勾选框的
  // <li> 归属，丢掉会退化为普通项目符号
  if (implementation.runsBefore) rules.runsBefore = implementation.runsBefore
  return rules
}

function makeStubRender(tag: string) {
  return () => {
    const dom = typeof document !== 'undefined' ? document.createElement(tag) : ({} as HTMLElement)
    return { dom }
  }
}

function makeEditableStubRender(tag: string) {
  return () => {
    if (typeof document === 'undefined') {
      return { dom: {} as HTMLElement }
    }
    const dom = document.createElement(tag)
    // 代码系标签（code/pre）拼写检查关闭：标识符/DSL 非自然语言，
    // 浏览器拼写检查的红色波浪线在其中全是误报（业界编辑器惯例）
    if (tag === 'code' || tag === 'pre') {
      dom.spellcheck = false
    }
    const contentDOM = document.createElement('span')
    dom.appendChild(contentDOM)
    return { dom, contentDOM }
  }
}

/**
 * mcLink 的外部 HTML 导出（复制到外部应用 / 有损 markdown 导出）。
 *
 * 编辑器内部 render 是裸 `<a>` 壳、不带 href（避免 contenteditable 内的原生
 * 链接行为由浏览器接管）；但 BlockNote 的外部导出与复制 `text/html` 会复用
 * render，缺少 href 会让复制出的链接退化成纯文本——粘贴到别处链接即消失。
 * 这里输出真实 `<a href>`，contentDOM 由 BlockNote 填充链接文本。
 */
function renderMcLinkExternalHTML(inlineContent: {
  props?: { href?: string; title?: string }
}): { dom: HTMLElement; contentDOM?: HTMLElement } {
  if (typeof document === 'undefined') {
    return { dom: {} as HTMLElement }
  }
  const dom = document.createElement('a')
  const href = inlineContent.props?.href ?? ''
  if (href) dom.setAttribute('href', href)
  const title = inlineContent.props?.title
  if (title) dom.setAttribute('title', title)
  const contentDOM = document.createElement('span')
  dom.appendChild(contentDOM)
  return { dom, contentDOM }
}

/**
 * 外部 HTML `<a href>` → `mcLink` inline 解析。
 *
 * 禁用 BlockNote 内置 `link` 扩展后，HTML 粘贴与 `tryParseHTMLToBlocks`
 * 需要由 `mcLink` 接管 `<a href>`，避免外链/富文本链接在禁用原生 mark 后丢失。
 * 已有 `data-inline-content-type` 的内部节点交回默认 `[data-inline-content-type="mcLink"]` 规则。
 */
export function parseMcLinkHTML(element: HTMLElement): { href: string; title?: string; bare: boolean } | undefined {
  if (element.tagName !== 'A') return undefined
  if (element.hasAttribute('data-inline-content-type')) return undefined
  const href = element.getAttribute('href')?.trim()
  if (!href) return undefined
  if (/^\s*(?:javascript|vbscript|data):/i.test(href)) return undefined
  if (!(element.textContent ?? '').trim()) return undefined
  const title = element.getAttribute('title') ?? undefined
  return {
    href,
    ...(title !== undefined && title !== '' ? { title } : {}),
    bare: false
  }
}

/** 外部 HTML `<code>`（非 `<pre><code>` 围栏代码块）→ `code` 样式解析 */
export function parseInlineCodeHTML(element: HTMLElement): true | undefined {
  if (element.tagName !== 'CODE') return undefined
  if (element.closest('pre')) return undefined
  if ((element.textContent ?? '').length === 0) return undefined
  return true
}

/** 外部 HTML `<sup>` → `sup` inline 解析 */
export function parseSupHTML(element: HTMLElement): Record<string, never> | undefined {
  if (element.tagName !== 'SUP') return undefined
  if (element.hasAttribute('data-inline-content-type')) return undefined
  if (!element.textContent) return undefined
  return {}
}

/** 外部 HTML `<sub>` → `sub` inline 解析 */
export function parseSubHTML(element: HTMLElement): Record<string, never> | undefined {
  if (element.tagName !== 'SUB') return undefined
  if (element.hasAttribute('data-inline-content-type')) return undefined
  if (!element.textContent) return undefined
  return {}
}

/** 外部 HTML `<mark>` → `highlight` 样式解析 */
export function parseHighlightHTML(element: HTMLElement): true | undefined {
  if (element.tagName !== 'MARK') return undefined
  if (element.hasAttribute('data-style-type')) return undefined
  return true
}

/** render 签名所需的最小 editor 面（updateBlock 双形态入参对齐 BN 内部调用） */
interface CheckListRenderEditor {
  isEditable: boolean
  updateBlock: (block: unknown, update: { props: { checked: boolean } }) => void
}

/**
 * checkListItem 交互渲染 —— 逐行复刻 @blocknote/core 0.57 默认 vanilla render
 * （dist/blocks checkListItem：fragment = div[contenteditable=false] > input[type=checkbox] + p[contentDOM]）。
 * 项目 override 只为追加 markerChar prop，交还交互是本分：
 * - change 事件经 editor.updateBlock 翻转 checked——走标准 PM transaction（入 undo 历史、
 *   触发 onChange → 250ms 防抖落盘链）；
 * - 勾选框容器 contenteditable=false + 内核 stopEvent（nodeview slot 外事件不交给 PM），
 *   点击不进文本流；
 * - 非编辑态（readonly）input disabled 且 change 守卫跳过 updateBlock；
 * - 复选值直接读 checkbox.checked（native change 语义），而非 !props.checked——
 *   nodeview 重建前的旧闭包也能落正确值。
 * 勾选态视觉由内核 data-checked 投影（非默认 props 自动投影 data-* attr）+
 * bnTheme.css 划线规则 + input 自绘观感承担。
 *
 * 导出供 harness 层 DOM 契约测试直调（无 jsdom，测试以最小元素替身驱动 change 路径）。
 */
export function renderCheckListItemVanilla(
  block: { props?: { checked?: boolean } },
  editor: CheckListRenderEditor
): { dom: DocumentFragment | HTMLElement; contentDOM?: HTMLElement } {
  if (typeof document === 'undefined') {
    return { dom: {} as HTMLElement }
  }
  const fragment = document.createDocumentFragment()
  const checkbox = document.createElement('input')
  checkbox.type = 'checkbox'
  checkbox.checked = block.props?.checked === true
  checkbox.disabled = !editor.isEditable
  checkbox.addEventListener('change', () => {
    if (editor.isEditable) {
      editor.updateBlock(block, { props: { checked: checkbox.checked } })
    }
  })
  const contentDOM = document.createElement('p')
  const checkboxWrapper = document.createElement('div')
  checkboxWrapper.contentEditable = 'false'
  checkboxWrapper.appendChild(checkbox)
  fragment.appendChild(checkboxWrapper)
  fragment.appendChild(contentDOM)
  return { dom: fragment, contentDOM }
}

/**
 * 适配层扩展件（propSchema 冻结面）——契约命名表之外的适配必需扩展。
 * 与渲染实现解耦：harness（vanilla render）与 MarkdownEditor（React render）
 * 共用同一份扩展件，保证两侧文档 JSON 形态完全一致。
 *
 * 扩展件清单（均为实证倒逼，已报备主控）：
 * - mcLink（styled，props href/title/bare）：默认 link 不支持自定义 propSchema，
 *   重名替换触发 tiptap 扩展冲突实证；title 用 undefined 默认是存在性语义的关键
 *   （默认 '' 会被回填进 JSON，无标题链接误导出为 `[x](url "")`——实证 bug）
 * - code style override：覆盖默认 `code` mark（`inclusive: false` 防尾部吸纳、
 *   `spellcheck="false"`、清空原生 input/paste rules 由 mcInputRules/pasteWiring 接管，
 *   继承 BlockNote 默认 `excludes()` 排斥格式 mark 并保留批注）
 * - 列表三件套 override：markerChar（混合标记归一保真）/start（非 1 起始保真）
 * - codeBlock override：默认版无 meta/fence 且 language 默认 'text'，不符合保真要求
 * - highlight style：IR mark 需要，默认 styleSpecs 无
 */
const inlineCodeMark = defaultStyleSpecs.code.implementation.mark.extend({
  inclusive: false,
  code: true,
  parseHTML() {
    return [
      {
        tag: 'code',
        getAttrs: (el: HTMLElement | string) => {
          if (typeof el === 'string') return false
          return parseInlineCodeHTML(el) ? null : false
        }
      }
    ]
  },
  renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) {
    return ['code', { spellcheck: 'false', ...HTMLAttributes }, 0]
  },
  addInputRules() {
    return []
  },
  addPasteRules() {
    return []
  }
})

export function createMarkdownBnExtensions() {
  return {
    inlineContent: {
      mcLink: createInlineContentSpec(
        {
          type: 'mcLink',
          propSchema: {
            href: { default: '' },
            title: { default: undefined, type: 'string' as const },
            bare: { default: false, type: 'boolean' as const }
          },
          content: 'styled'
        },
        {
          render: makeEditableStubRender('a') as never,
          parse: parseMcLinkHTML as never,
          toExternalHTML: renderMcLinkExternalHTML as never
        }
      )
    },
    blockOverrides: {
      bulletListItem: createBlockSpec(
        {
          type: 'bulletListItem',
          propSchema: { ...STANDARD_BLOCK_PROPS, markerChar: { default: '' } },
          content: 'inline'
        },
        {
          render: makeEditableStubRender('div') as never,
          // 列表键盘/结构语义是 P0 编辑行为（历史实现 清单 §1.1），
          // 随 stub 一并丢失则必须交还——与 BN 0.57 默认实现逐键对齐：
          // Enter 分裂延续同类型新列表项、空项 Enter 复位为段落退出列表；
          // meta.isolating:false 与默认一致（列表项不隔离退格/选区行为）。
          experimental_keyboard: {
            splitKeepsType: true,
            emptyEnterResets: true
          } as never,
          meta: { isolating: false } as never,
          ...defaultParseRules('bulletListItem')
        } as never
      )(),
      numberedListItem: createBlockSpec(
        {
          type: 'numberedListItem',
          propSchema: { ...STANDARD_BLOCK_PROPS, start: { default: undefined, type: 'number' as const } },
          content: 'inline'
        },
        {
          render: makeEditableStubRender('div') as never,
          experimental_keyboard: {
            splitKeepsType: true,
            emptyEnterResets: true
          } as never,
          meta: { isolating: false } as never,
          ...defaultParseRules('numberedListItem')
        } as never,
        // 序号装饰插件（扩展段）：BN 默认经此处携带，override 丢失则编辑器内
        // 有序列表序号不渲染——独立重写实现见 numberedIndexing.ts
        [{ key: 'numbered-list-indexing', prosemirrorPlugins: [createNumberedIndexingPlugin()] } as never]
      )(),
      checkListItem: createBlockSpec(
        {
          type: 'checkListItem',
          propSchema: {
            ...STANDARD_BLOCK_PROPS,
            checked: { default: false, type: 'boolean' as const },
            markerChar: { default: '' }
          },
          content: 'inline'
        },
        // 唯一不可 stub 的 override：勾选框点击切换是底线功能，
        // 交互渲染即 BN 默认实现的复刻（见 renderCheckListItemVanilla 注释）。
        // 渲染函数纯 DOM 无 React 依赖，harness 与生产 schema 共用同一份定义，文档 JSON 形态不变。
        {
          render: renderCheckListItemVanilla as never,
          // BN 默认 checkListItem 的 Enter 语义随 override 一并交还：
          // 非空项分裂延续为新的 checklist 项，空项 Enter 复位为段落退出列表
          experimental_keyboard: {
            splitKeepsType: true,
            emptyEnterResets: true
          } as never,
          meta: { isolating: false } as never,
          ...defaultParseRules('checkListItem')
        } as never
      )(),
      codeBlock: createBlockSpec(
        {
          type: 'codeBlock',
          propSchema: {
            language: { default: '' },
            meta: { default: '' },
            fence: { default: '' }
          },
          content: 'plain'
        },
        { render: makeEditableStubRender('pre') as never, ...defaultParseRules('codeBlock') } as never
      )()
    },
    styles: {
      code: createStyleSpecFromTipTapMark(inlineCodeMark, 'boolean'),
      highlight: createStyleSpec(
        { type: 'highlight', propSchema: 'boolean' },
        {
          render: makeStubRender('mark') as never,
          parse: parseHighlightHTML as never
        }
      )
    }
  }
}

/**
 * 契约命名表（第八节修正案）的 vanilla 占位实现——仅 harness 使用。
 * 键名与 propSchema 逐一对齐 markdown/nodes/；
 * 生产环境由 MarkdownEditor.tsx 以 nodes/ 的 createReact*Spec 同键名替换渲染层。
 * callout（GFM alert/飞书高亮块）为迁移完成后新增的第八个自定义块，同表收纳。
 */
export function createVanillaFreezeTableSpecs() {
  return {
    inlineContent: {
      footnoteRef: createInlineContentSpec(
        { type: 'footnoteRef', propSchema: { footnoteId: { default: '' } }, content: 'none' },
        { render: makeStubRender('span') as never }
      ),
      wikiLink: createInlineContentSpec(
        {
          type: 'wikiLink',
          propSchema: {
            target: { default: '' },
            display: { default: undefined, type: 'string' as const },
            anchor: { default: undefined, type: 'string' as const }
          },
          content: 'none'
        },
        { render: makeStubRender('span') as never }
      ),
      citation: createInlineContentSpec(
        { type: 'citation', propSchema: { raw: { default: '' } }, content: 'none' },
        { render: makeStubRender('span') as never }
      ),
      comment: createInlineContentSpec(
        { type: 'comment', propSchema: {}, content: 'styled' },
        { render: makeEditableStubRender('span') as never }
      ),
      inlineEquation: createInlineContentSpec(
        { type: 'inlineEquation', propSchema: { latex: { default: '' } }, content: 'none' },
        { render: makeStubRender('span') as never }
      ),
      sup: createInlineContentSpec(
        { type: 'sup', propSchema: {}, content: 'styled' },
        { render: makeEditableStubRender('sup') as never, parse: parseSupHTML as never }
      ),
      sub: createInlineContentSpec(
        { type: 'sub', propSchema: {}, content: 'styled' },
        { render: makeEditableStubRender('sub') as never, parse: parseSubHTML as never }
      ),
      lineBreak: createInlineContentSpec(
        {
          type: 'lineBreak',
          propSchema: {
            style: { default: 'soft', values: ['spaces', 'backslash', 'soft'] as const },
            marker: { default: undefined, type: 'string' as const }
          },
          content: 'none'
        },
        { render: makeStubRender('br') as never }
      )
    },
    blocks: {
      footnoteDef: createBlockSpec(
        {
          type: 'footnoteDef',
          propSchema: { footnoteId: { default: '' } },
          content: 'inline'
        },
        { render: makeEditableStubRender('div') as never }
      )(),
      htmlTable: createBlockSpec(
        {
          type: 'htmlTable',
          propSchema: { html: { default: '' } },
          content: 'none'
        },
        { render: makeStubRender('div') as never }
      )(),
      hr: createBlockSpec(
        {
          type: 'hr',
          propSchema: { marker: { default: '---', values: ['---', '***', '___'] as const } },
          content: 'none'
        },
        { render: makeStubRender('hr') as never }
      )(),
      customImage: createBlockSpec(
        {
          type: 'customImage',
          propSchema: {
            src: { default: '' },
            alt: { default: '' },
            title: { default: undefined, type: 'string' as const },
            attrs: { default: undefined, type: 'string' as const },
            angleSrc: { default: undefined, type: 'boolean' as const }
          },
          content: 'none'
        },
        { render: makeStubRender('div') as never }
      )(),
      fileEmbed: createBlockSpec(
        {
          type: 'fileEmbed',
          propSchema: {
            target: { default: '' },
            display: { default: undefined, type: 'string' as const },
            anchor: { default: undefined, type: 'string' as const }
          },
          content: 'none'
        },
        { render: makeStubRender('div') as never }
      )(),
      equationBlock: createBlockSpec(
        {
          type: 'equationBlock',
          propSchema: {},
          content: 'plain'
        },
        { render: makeEditableStubRender('div') as never }
      )(),
      callout: createBlockSpec(
        {
          type: 'callout',
          propSchema: {
            alertType: {
              default: 'note',
              values: ['note', 'tip', 'important', 'warning', 'caution'] as const
            }
          },
          content: 'inline'
        },
        // 键盘语义与 BN 默认 quote 逐键对齐（default 不声明键盘即全默认）：
        // Enter 分裂出段落（第一行末尾 Enter 可退出高亮块）、行首 Backspace 复位为段落、
        // Shift+Enter 块内换行；meta.isolating 与默认 quote 一致为 false。
        { render: makeEditableStubRender('div') as never, meta: { isolating: false } as never }
      )()
    }
  }
}

/**
 * markdown schema（harness 全 vanilla 装配版）。
 * 生产等价物在 MarkdownEditor.tsx 装配（同键名 React spec 替换本节 vanilla 实现）。
 */
export function createMarkdownBnSchema() {
  const ext = createMarkdownBnExtensions()
  const freeze = createVanillaFreezeTableSpecs()
  return BlockNoteSchema.create({
    blockSpecs: {
      ...defaultBlockSpecs,
      ...freeze.blocks,
      ...ext.blockOverrides
    },
    inlineContentSpecs: {
      ...defaultInlineContentSpecs,
      ...freeze.inlineContent,
      ...ext.inlineContent
    },
    styleSpecs: {
      ...defaultStyleSpecs,
      ...ext.styles
    }
  })
}

export type MarkdownBnSchema = ReturnType<typeof createMarkdownBnSchema>
