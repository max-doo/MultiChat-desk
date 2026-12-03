/**
 * MarkdownEditorFacade —— markdown 内核运行时门面的接口定义 +
 * 基于 BlockNoteEditor 的实现。
 *
 * 实现依据（全部经 probe.test.ts 实证，不发明 API）：
 * - PM 位置算术：分支节点内容起点 = pos+1（逐子节点累加 nodeSize）；
 *   text 叶子字符占据 [pos, pos+len)；零宽/换行原子叶子占据 [pos, pos+1)；
 *   有效位置域 [0, doc.content.size]
 * - doc.descendants 的 pos 为绝对文档位置
 * - 自定义 lineBreak/hardBreak 无 leafText：textBetween 输出为空——
 *   文本提取必须自走树（本文件的 unit 收集管道），不能依赖 BN getSelectedText
 * - insertContentAt(pos, blockContainerJson) 段中拆分段落插入块级内容，
 *   是 AI 插入回复的底层原语
 * - canUndo/canRedo：prosemirror-history 的 undoDepth/redoDepth(state)
 * - 选区读写：tiptap commands.setTextSelection + PM selection.from/to
 *
 * PM/BN 类型一律以最小结构化类型在文件内部描述，不向签名泄漏。
 */

import { blockToNode, type BlockNoteEditor } from '@blocknote/core'
import { undoDepth, redoDepth } from '@tiptap/pm/history'
import { TextSelection } from '@tiptap/pm/state'
import { bnBlockToIr, generateBnBlockId, irBlocksToBnJson, plainTextToBnInlines, type BnJsonBlock } from '../core/irBlockNote'
import { parseMarkdownToIr } from '../core/irParse'
import type { IrInline } from '../core/irTypes'
import { buildMarkdownOffsetMap, markdownSliceForSelection, type OffsetMapBlockInput } from './markdownOffsetMap'
import type {
  BlockPosUnit,
  BlockGeometry,
  BlockCursor,
  BlockTypeConversion,
  FacadeBlockInfo,
  FacadeBlockTypeInfo,
  FacadeHeadingItem,
  FacadeInsertableBlock,
  FacadeLinkState,
  FacadeListType,
  FacadeSelection,
  InlineFormatMark,
  InlineFormatState,
  MarkdownBlockKind,
  TextRange,
  UnsubscribeFn,
  VisibleTextMap
} from './facadeTypes'

// —————————————————————————————— PM 最小结构类型（内部用，不导出） ——————————————————————————————

interface PmNodeLike {
  type: { name: string }
  attrs: Record<string, unknown>
  isText: boolean
  isLeaf: boolean
  text?: string
  nodeSize: number
  childCount: number
  forEach: (cb: (child: PmNodeLike, offset: number, index: number) => void) => void
  descendants: (cb: (node: PmNodeLike, pos: number) => boolean | void) => void
}

interface PmDocLike extends PmNodeLike {
  content: { size: number }
  resolve: (pos: number) => { depth: number; node: (depth: number) => PmNodeLike; start: (depth: number) => number }
}

interface PmStateLike {
  doc: PmDocLike
  selection: {
    from: number
    to: number
    anchor: number
    head: number
    empty: boolean
    constructor?: { name?: string }
  }
}

interface TiptapCommandsLike {
  setTextSelection: (range: { from: number; to: number }) => boolean
  insertContentAt: (pos: number, content: unknown) => boolean
}

// —————————————————————————————— 门面孔径 ——————————————————————————————

export interface MarkdownEditorFacadeOptions {
  /**
   * 当前完整 markdown 原文的提供者（通常是 store.activeFileContent）。
   * revealMarkdownRange / getBlockMarkdownSpans 依赖它；未提供时这两个方法退化为 null/false。
   */
  getMarkdownSource?: () => string
}

export interface MarkdownEditorFacade {
  // —— 文档结构遍历 ——
  /** 全文档 DFS 序遍历所有块（含嵌套）；textHint 为块内可见文本（不递归子块） */
  walkBlocks(): FacadeBlockInfo[]
  /** 仅顶层块（git gutter / assemble 对齐视角） */
  topLevelBlocks(): FacadeBlockInfo[]
  /** 标题树提取（WorkbenchMinimalToc）：flat DFS 序，消费方自行组装层级 */
  getHeadingTree(): FacadeHeadingItem[]
  /** 全文可见文本坐标系（批注锚点 §6.1 的坐标基础） */
  getVisibleTextMap(): VisibleTextMap
  /** 单块的 IR 行内内容（脚注扫描等消费方；经适配层转换，内核无关） */
  getBlockInlines(key: string): IrInline[] | null
  /** 每块的 markdown 覆盖区间（git gutter 对齐）；依赖 getMarkdownSource，不可得时返回 null */
  getBlockMarkdownSpans(): { key: string; mdStart: number; mdEnd: number }[] | null
  /**
   * 单块的单元级「可见文本偏移 ↔ PM 位置」只读映射（diff 词级高亮等消费方）。
   * 零宽原子不产出单元，lineBreak/hardBreak 产出占 1 个可见偏移的 `\n` 单元；
   * 块不存在或无可见文本时返回 null/空数组语义见实现。
   */
  getBlockPosUnits(key: string): BlockPosUnit[] | null
  /** 单块 PM 几何位置（diff decoration 锚定等消费方）；块不存在时返回 null */
  getBlockGeometry(key: string): BlockGeometry | null

  // —— 选区服务 ——
  /** 读取当前文本选区；非文本选区（块级多选/节点选区）或无选区时返回 null */
  getSelection(): FacadeSelection | null
  /** 设置文本选区（跨块允许）；返回是否成功落位 */
  setSelection(range: TextRange): boolean
  /** markdown 偏移区间 → 编辑器选区 + 滚动定位（查找替换 reveal 核心原语） */
  revealMarkdownRange(mdStart: number, mdEnd: number, markdownSource?: string): boolean
  /** 选区变化订阅（浮动工具栏/划词菜单/lastAnchor 追踪） */
  onSelectionChange(cb: (selection: FacadeSelection | null) => void): UnsubscribeFn
  /** 文档内容变化订阅（大纲/gutter/脚注刷新） */
  onDocumentChange(cb: () => void): UnsubscribeFn

  // —— 文本提取 ——
  /** 当前选区可见文本（划词 AI 菜单）；无选区时返回空串 */
  getSelectedText(): string
  /** 指定区间的可见文本（跨块以 \n 连接） */
  getTextInRange(range: TextRange): string
  /**
   * 当前选区对应的 markdown 原文切片（「复制 Markdown / 发送 Markdown」）。
   * 边界吞噬紧邻的行内语法（`**`/`## `/` ](url)`/`[^1]` 等），不跨行；
   * 依赖 getMarkdownSource，无原文、无选区或映射失败时返回 null。
   */
  getSelectedMarkdown(): string | null

  // —— 格式化命令 ——
  toggleInlineFormat(mark: InlineFormatMark): void
  getInlineFormatState(): InlineFormatState
  /** 选区锚点所在块的类型信息（工具栏回显） */
  getBlockTypeInfo(): FacadeBlockTypeInfo | null
  /** 转换选区覆盖块的块类型（标题级别/列表/引用/代码块） */
  applyBlockType(conversion: BlockTypeConversion): void
  setTextAlignment(align: 'left' | 'center' | 'right' | 'justify'): void
  /** 插入链接：替换当前选区（或插入 text）；已存在链接时更新 */
  insertLink(url: string, text?: string): void
  /** 光标/选区处的链接状态；不在链接上时返回 null */
  getActiveLink(): FacadeLinkState | null
  /** 解除光标/选区处的链接（保留文本） */
  removeLink(): void
  /** 插入块（表格/图片/公式/分割线/脚注定义）：在光标处拆分插入 */
  insertBlocksAtCursor(blocks: FacadeInsertableBlock[]): string[]

  // —— 历史 ——
  undo(): boolean
  redo(): boolean
  canUndo(): boolean
  canRedo(): boolean

  // —— 文档操作 ——
  /**
   * 在锚点处插入 markdown 片段（AI 插入回复的底层原语）。
   * 经 irParse 解析 → 适配层转换 → insertContentAt 拆分插入。
   * anchor 缺省用当前选区光标；无选区时兜底文档末尾。
   * 返回插入块的 key 序列。
   */
  insertMarkdownFragment(markdown: string, anchor?: BlockCursor): string[]
  /** 删除指定块（含嵌套；重复 id 安全——按位置删除而非按 id） */
  deleteBlocks(keys: string[]): void
  /** 滚动定位到块（reveal）；headless 环境返回 false */
  revealBlock(key: string): boolean

  // —— 生命周期 ——
  setReadonly(readonly: boolean): void
  isReadonly(): boolean
  focus(): void
  blur(): void
}

// —————————————————————————————— 内部树遍历 ——————————————————————————————

/** 可见文本单元：文本片段或换行片段（\n），带 PM 位置与块内可见偏移 */
interface VisibleUnit {
  text: string
  posStart: number
  posEnd: number
  visibleStart: number
}

/** 特殊 inline 节点的位置记录（链接/inlineCode/原子查询用） */
interface InlineNodeRecord {
  type: string
  attrs: Record<string, unknown>
  posStart: number
  posEnd: number
  visibleStart: number
  visibleLength: number
}

interface WalkedBlock {
  key: string
  nativeId: string
  typeName: string
  kind: MarkdownBlockKind
  level?: number
  listType?: FacadeListType
  checked?: boolean
  language?: string
  textAlignment?: 'left' | 'center' | 'right' | 'justify'
  depth: number
  parentKey: string | null
  topLevelIndex: number
  /** blockContainer 节点位置（其 pos 本身） */
  containerPos: number
  /** 内容区内部起点（content node pos + 1）；无内容块为 -1 */
  contentStart: number
  /** 内容区内部终点；无内容块为 -1 */
  contentEnd: number
  units: VisibleUnit[]
  inlineRecords: InlineNodeRecord[]
  visibleText: string
  /** 是否存在嵌套子块 */
  hasChildren: boolean
}

/** 原子零宽 inline（可见文本零贡献；与 facadeTypes 坐标系定义一致） */
const ZERO_WIDTH_ATOMS = new Set(['footnoteRef', 'wikiLink', 'citation', 'comment', 'inlineEquation'])
/** 换行 inline（贡献一个 \n） */
const NEWLINE_NODES = new Set(['lineBreak', 'hardBreak'])

function isBranchNode(node: PmNodeLike): boolean {
  return !node.isLeaf
}

/** 递归收集 inline 可见文本单元 + 特殊节点记录。pos 为 node 的绝对位置。 */
function collectInlineUnits(
  node: PmNodeLike,
  pos: number,
  units: VisibleUnit[],
  records: InlineNodeRecord[],
  visibleLen: { value: number }
): void {
  if (node.isText) {
    const text = node.text ?? ''
    if (text.length > 0) {
      units.push({ text, posStart: pos, posEnd: pos + text.length, visibleStart: visibleLen.value })
      visibleLen.value += text.length
    }
    return
  }
  if (NEWLINE_NODES.has(node.type.name)) {
    units.push({ text: '\n', posStart: pos, posEnd: pos + 1, visibleStart: visibleLen.value })
    visibleLen.value += 1
    return
  }
  if (ZERO_WIDTH_ATOMS.has(node.type.name)) {
    records.push({
      type: node.type.name,
      attrs: node.attrs,
      posStart: pos,
      posEnd: pos + node.nodeSize,
      visibleStart: visibleLen.value,
      visibleLength: 0
    })
    return
  }
  if (node.type.name === 'mcLink' || node.type.name === 'link' || node.type.name === 'inlineCode') {
    const startVisible = visibleLen.value
    const innerUnitsBefore = units.length
    let childPos = pos + 1
    node.forEach((child) => {
      collectInlineUnits(child, childPos, units, records, visibleLen)
      childPos += child.nodeSize
    })
    records.push({
      type: node.type.name,
      attrs: node.attrs,
      posStart: pos,
      posEnd: pos + node.nodeSize,
      visibleStart: startVisible,
      visibleLength: visibleLen.value - startVisible
    })
    void innerUnitsBefore
    return
  }
  if (isBranchNode(node)) {
    // sup/sub/table 内部结构等：递归收集
    let childPos = pos + 1
    node.forEach((child) => {
      collectInlineUnits(child, childPos, units, records, visibleLen)
      childPos += child.nodeSize
    })
  }
}

function bnTypeToFacade(typeName: string): { kind: MarkdownBlockKind; listType?: FacadeListType } {
  switch (typeName) {
    case 'bulletListItem':
      return { kind: 'listItem', listType: 'bullet' }
    case 'numberedListItem':
      return { kind: 'listItem', listType: 'ordered' }
    case 'checkListItem':
      return { kind: 'listItem', listType: 'check' }
    case 'customImage':
      return { kind: 'image' }
    default:
      return { kind: typeName as MarkdownBlockKind }
  }
}

/**
 * 全文档 DFS 遍历，产出带 key/位置/可见文本单元 的块序列。
 * key 规则：顶层块按 assignBindingKeys 同算法（重复 id 首次原样，后续 `#n` 后缀）；
 * 嵌套块为 `父key>子id` 路径形式（兄弟内重复 id 同样 `#n` 序号）。
 */
function walkDocument(doc: PmDocLike): WalkedBlock[] {
  const out: WalkedBlock[] = []
  const topIdCount = new Map<string, number>()
  let topIndex = 0

  const walkContainer = (container: PmNodeLike, pos: number, depth: number, parentKey: string | null, key: string): void => {
    // blockContainer 子结构：第一个非 blockGroup 子节点为内容节点；blockGroup 为嵌套子块容器
    const children: { node: PmNodeLike; pos: number }[] = []
    let scanPos = pos + 1
    container.forEach((child) => {
      children.push({ node: child, pos: scanPos })
      scanPos += child.nodeSize
    })
    let contentNode: PmNodeLike | null = null
    let contentPos = -1
    let groupNode: PmNodeLike | null = null
    let groupPos = -1
    for (const entry of children) {
      if (entry.node.type.name === 'blockGroup') {
        groupNode = entry.node
        groupPos = entry.pos
      } else if (!contentNode) {
        contentNode = entry.node
        contentPos = entry.pos
      }
    }

    const typeName = contentNode ? contentNode.type.name : 'unknown'
    const attrs = contentNode ? contentNode.attrs : {}
    const mapped = bnTypeToFacade(typeName)
    const units: VisibleUnit[] = []
    const records: InlineNodeRecord[] = []
    const visibleLen = { value: 0 }
    let contentStart = -1
    let contentEnd = -1
    if (contentNode) {
      contentStart = contentPos + 1
      contentEnd = contentPos + contentNode.nodeSize - 1
      collectInlineUnits(contentNode, contentPos, units, records, visibleLen)
    }

    const block: WalkedBlock = {
      key,
      nativeId: String(container.attrs.id ?? ''),
      typeName,
      kind: mapped.kind,
      level: typeof attrs.level === 'number' ? attrs.level : undefined,
      listType: mapped.listType,
      checked: attrs.checked === true ? true : undefined,
      language: typeof attrs.language === 'string' && attrs.language.length > 0 ? attrs.language : undefined,
      textAlignment:
        attrs.textAlignment === 'center' || attrs.textAlignment === 'right' || attrs.textAlignment === 'justify'
          ? attrs.textAlignment
          : 'left',
      depth,
      parentKey,
      topLevelIndex: depth === 0 ? topIndex : -1,
      containerPos: pos,
      contentStart,
      contentEnd,
      units,
      inlineRecords: records,
      visibleText: units.map((u) => u.text).join(''),
      hasChildren: groupNode !== null
    }
    out.push(block)
    if (depth === 0) topIndex += 1

    // 嵌套子块递归
    if (groupNode) {
      const nestedIdCount = new Map<string, number>()
      const nestedChildren: { node: PmNodeLike; pos: number }[] = []
      let nestedScan = groupPos + 1
      ;(groupNode as PmNodeLike).forEach((child) => {
        nestedChildren.push({ node: child, pos: nestedScan })
        nestedScan += child.nodeSize
      })
      for (const entry of nestedChildren) {
        const child = entry.node
        if (child.type.name === 'blockContainer') {
          const childId = String(child.attrs.id ?? '')
          const count = (nestedIdCount.get(childId) ?? 0) + 1
          nestedIdCount.set(childId, count)
          const childKey = count === 1 ? `${key}>${childId}` : `${key}>${childId}#${count}`
          walkContainer(child, entry.pos, depth + 1, key, childKey)
        }
      }
    }
  }

  // 根层：doc > blockGroup > blockContainer[]
  doc.forEach((rootChild) => {
    if (rootChild.type.name !== 'blockGroup') return
    // rootChild pos 恒为 0（实证）
    let childPos = 1
    rootChild.forEach((child) => {
      if (child.type.name === 'blockContainer') {
        const id = String(child.attrs.id ?? '')
        const count = (topIdCount.get(id) ?? 0) + 1
        topIdCount.set(id, count)
        const key = count === 1 ? id : `${id}#${count}`
        walkContainer(child, childPos, 0, null, key)
      }
      childPos += child.nodeSize
    })
  })
  return out
}

// —————————————————————————————— 坐标换算 ——————————————————————————————

/** PM 位置 → 块内可见偏移（规则见文件头实证注释） */
function visibleOffsetAtPos(block: WalkedBlock, pos: number): number {
  let offset = 0
  for (const unit of block.units) {
    if (pos < unit.posStart) {
      return offset
    }
    if (pos <= unit.posEnd) {
      return offset + Math.min(pos - unit.posStart, unit.text.length)
    }
    offset += unit.text.length
  }
  return offset
}

/** 块内可见偏移 → PM 位置 */
function pmPosAtVisibleOffset(block: WalkedBlock, textOffset: number): number {
  if (block.units.length === 0) {
    return Math.max(0, block.contentStart)
  }
  let offset = 0
  for (const unit of block.units) {
    const remaining = textOffset - offset
    if (remaining <= unit.text.length) {
      return unit.posStart + Math.max(0, remaining)
    }
    offset += unit.text.length
  }
  const last = block.units[block.units.length - 1]
  return last.posEnd
}

/** 在走查结果中找包含 pos 的最内层块（pos 落于其内容区或容器范围内） */
function blockAtPos(blocks: WalkedBlock[], pos: number): WalkedBlock | null {
  // DFS 逆序：嵌套块在父块之后出现，优先匹配更深层
  let best: WalkedBlock | null = null
  for (const block of blocks) {
    const blockEnd = block.containerPos + 1 // 起点之后的范围判断用 contentStart/End 更准
    void blockEnd
    if (block.contentStart >= 0 && pos >= block.contentStart - 1 && pos <= block.contentEnd + 1) {
      if (!best || block.depth >= best.depth) {
        best = block
      }
    }
  }
  return best
}

// —————————————————————————————— 实现 ——————————————————————————————

interface EditorInternals {
  state: PmStateLike
  commands: TiptapCommandsLike
}

function internals(editor: BlockNoteEditor): EditorInternals {
  const tt = editor._tiptapEditor as unknown as { state: PmStateLike; commands: TiptapCommandsLike }
  return { state: tt.state, commands: tt.commands }
}

/** 可见文本提取（区间与 PM 位置域 [from,to) 的交集；跨块以 \n 连接） */
function extractTextInRange(blocks: WalkedBlock[], from: number, to: number): string {
  const parts: string[] = []
  let firstBlockWithContent = true
  for (const block of blocks) {
    if (block.contentStart < 0) continue
    // 块内容区（含边界）与区间的重叠判断
    if (block.contentEnd < from || block.contentStart > to) continue
    let piece = ''
    for (const unit of block.units) {
      const overlapStart = Math.max(unit.posStart, from)
      const overlapEnd = Math.min(unit.posEnd, to)
      if (unit.text === '\n') {
        // 换行原子：位置落入区间即贡献
        if (unit.posStart >= from && unit.posStart < to) {
          piece += '\n'
        }
        continue
      }
      if (overlapStart < overlapEnd) {
        piece += unit.text.slice(overlapStart - unit.posStart, overlapEnd - unit.posStart)
      }
    }
    if (!firstBlockWithContent) {
      parts.push('\n')
    }
    parts.push(piece)
    firstBlockWithContent = false
  }
  return parts.join('')
}

function toBlockInfo(block: WalkedBlock): FacadeBlockInfo {
  return {
    key: block.key,
    nativeId: block.nativeId,
    kind: block.kind,
    depth: block.depth,
    parentKey: block.parentKey,
    textHint: block.visibleText,
    textLength: block.visibleText.length,
    level: block.level,
    listType: block.listType,
    checked: block.checked,
    language: block.language,
    topLevelIndex: block.topLevelIndex
  }
}

function insertableToBnJson(block: FacadeInsertableBlock): BnJsonBlock {
  switch (block.kind) {
    case 'table': {
      const rows = []
      for (let r = 0; r < block.rows; r++) {
        const cells = []
        for (let c = 0; c < block.cols; c++) {
          cells.push([])
        }
        rows.push({ cells })
      }
      return { type: 'table', content: { type: 'tableContent', rows } }
    }
    case 'hr':
      return { type: 'hr', props: { marker: '---' } }
    case 'image':
      return {
        type: 'customImage',
        props: {
          src: block.src,
          alt: block.alt,
          ...(block.title !== undefined ? { title: block.title } : {}),
          ...(block.attrs !== undefined ? { attrs: block.attrs } : {})
        }
      }
    case 'equationBlock':
      return { type: 'equationBlock', content: block.latex ?? '' }
    case 'footnoteDef':
      return { type: 'footnoteDef', props: { footnoteId: block.footnoteId }, content: [] }
    case 'paragraph':
      return {
        type: 'paragraph',
        content: block.text ? [{ type: 'text', text: block.text, styles: {} }] : []
      }
  }
}

class BlockNoteMarkdownFacade implements MarkdownEditorFacade {
  constructor(
    private readonly editor: BlockNoteEditor,
    private readonly options: MarkdownEditorFacadeOptions
  ) {}

  /** 文档走查缓存：PM doc 是不可变持久结构，引用相等即内容相等 */
  private walkCache: { doc: PmDocLike | null; blocks: WalkedBlock[] } = { doc: null, blocks: [] }

  private walk(): WalkedBlock[] {
    const doc = internals(this.editor).state.doc
    if (this.walkCache.doc === doc) {
      return this.walkCache.blocks
    }
    const blocks = walkDocument(doc)
    this.walkCache = { doc, blocks }
    return blocks
  }

  private findBlock(key: string): WalkedBlock | null {
    return this.walk().find((b) => b.key === key) ?? null
  }

  // —— 文档结构遍历 ——

  walkBlocks(): FacadeBlockInfo[] {
    return this.walk().map(toBlockInfo)
  }

  topLevelBlocks(): FacadeBlockInfo[] {
    return this.walk()
      .filter((b) => b.depth === 0)
      .map(toBlockInfo)
  }

  getHeadingTree(): FacadeHeadingItem[] {
    const blocks = this.walk()
    const items: FacadeHeadingItem[] = []
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]
      if (block.kind === 'heading') {
        items.push({
          key: block.key,
          level: block.level ?? 1,
          text: block.visibleText,
          walkIndex: i,
          depth: block.depth
        })
      }
    }
    return items
  }

  getVisibleTextMap(): VisibleTextMap {
    const blocks = this.walk()
    let text = ''
    const entries: VisibleTextMap['blocks'] = []
    for (const block of blocks) {
      if (entries.length > 0) {
        text += '\n'
      }
      entries.push({ key: block.key, start: text.length, length: block.visibleText.length })
      text += block.visibleText
    }
    return { text, blocks: entries }
  }

  getBlockInlines(key: string): IrInline[] | null {
    const block = this.findBlock(key)
    if (!block) return null
    // 经 BN document json → IR 适配（复用适配层，天然内核无关口径）
    const bnBlocks = JSON.parse(JSON.stringify(this.editor.document)) as BnJsonBlock[]
    const findInJson = (list: BnJsonBlock[]): BnJsonBlock | null => {
      for (const candidate of list) {
        if (candidate.id === block.nativeId) return candidate
        if (candidate.children) {
          const nested = findInJson(candidate.children)
          if (nested) return nested
        }
      }
      return null
    }
    const json = findInJson(bnBlocks)
    if (!json) return null
    const ir = bnBlockToIr(json)
    if ('content' in ir && Array.isArray(ir.content)) {
      return ir.content as IrInline[]
    }
    return []
  }

  getBlockMarkdownSpans(): { key: string; mdStart: number; mdEnd: number }[] | null {
    const source = this.options.getMarkdownSource?.()
    if (source === undefined) return null
    const map = buildMarkdownOffsetMap(source, this.offsetMapInput())
    return map.blockSpans
  }

  getBlockPosUnits(key: string): BlockPosUnit[] | null {
    const block = this.findBlock(key)
    if (!block) return null
    // 只读快照语义：复制单元对象，避免消费方意外改写内部 walk 缓存
    return block.units.map((unit) => ({
      text: unit.text,
      posStart: unit.posStart,
      posEnd: unit.posEnd,
      visibleStart: unit.visibleStart
    }))
  }

  getBlockGeometry(key: string): BlockGeometry | null {
    const block = this.findBlock(key)
    if (!block) return null
    const doc = internals(this.editor).state.doc
    let blockSize = 0
    doc.descendants((node, pos) => {
      if (pos === block.containerPos && node.type.name === 'blockContainer') {
        blockSize = node.nodeSize
        return false
      }
      return true
    })
    if (blockSize <= 0) return null
    const contentPos = block.contentStart >= 0 ? block.contentStart - 1 : -1
    const contentSize = block.contentStart >= 0 ? block.contentEnd - block.contentStart + 2 : 0
    return {
      containerPos: block.containerPos,
      blockSize,
      contentPos,
      contentSize
    }
  }

  private offsetMapInput(): OffsetMapBlockInput[] {
    return this.walk().map((block) => ({
      key: block.key,
      units: block.units.map((u) => ({ text: u.text, visibleStart: u.visibleStart })),
      visibleLength: block.visibleText.length
    }))
  }

  // —— 选区服务 ——

  private cursorAtPmPos(pos: number): BlockCursor | null {
    const block = blockAtPos(this.walk(), pos)
    if (!block) return null
    return { blockKey: block.key, textOffset: visibleOffsetAtPos(block, pos) }
  }

  private pmPosAtCursor(cursor: BlockCursor): number | null {
    const block = this.findBlock(cursor.blockKey)
    if (!block) return null
    return pmPosAtVisibleOffset(block, cursor.textOffset)
  }

  getSelection(): FacadeSelection | null {
    const state = internals(this.editor).state
    const sel = state.selection
    // 不能用 ctor 名字比对：tiptap 的 PM 封装链下 TextSelection 的构造器名是
    // `_TextSelection`（dev 实证），minify 后更不可靠——instanceof 走身份判定
    if (!(sel instanceof TextSelection)) {
      return null
    }
    const anchor = this.cursorAtPmPos(sel.anchor)
    const focus = this.cursorAtPmPos(sel.head)
    if (!anchor || !focus) return null
    const from = Math.min(sel.from, sel.to)
    const to = Math.max(sel.from, sel.to)
    const blocks = this.walk()
    const coveredKeys: string[] = []
    for (const block of blocks) {
      if (block.contentStart < 0) continue
      if (!(block.contentEnd < from || block.contentStart > to)) {
        coveredKeys.push(block.key)
      }
    }
    return {
      empty: sel.empty,
      anchor,
      focus,
      text: sel.empty ? '' : extractTextInRange(blocks, from, to),
      blockKeys: coveredKeys
    }
  }

  setSelection(range: TextRange): boolean {
    const anchorPos = this.pmPosAtCursor(range.anchor)
    const focusPos = this.pmPosAtCursor(range.focus)
    if (anchorPos === null || focusPos === null) return false
    const { commands } = internals(this.editor)
    // tiptap setTextSelection 只接受 from/to（不区分 anchor/focus 方向）；
    // 反向选区语义在门面层不保留（消费方 reveal 场景均为正向）
    const from = Math.min(anchorPos, focusPos)
    const to = Math.max(anchorPos, focusPos)
    return commands.setTextSelection({ from, to })
  }

  revealMarkdownRange(mdStart: number, mdEnd: number, markdownSource?: string): boolean {
    const source = markdownSource ?? this.options.getMarkdownSource?.()
    if (source === undefined) return false
    const map = buildMarkdownOffsetMap(source, this.offsetMapInput())
    const anchor = map.cursorAtOffset(mdStart)
    const focus = map.cursorAtOffset(mdEnd)
    if (!anchor || !focus) return false
    const applied = this.setSelection({ anchor, focus })
    if (!applied) return false
    this.focus()
    const focusBlock = this.findBlock(focus.blockKey)
    if (focusBlock) {
      this.scrollPosIntoView(this.pmPosAtCursor(focus) ?? -1)
    }
    return true
  }

  private scrollPosIntoView(pos: number): void {
    if (pos < 0) return
    try {
      const view = this.editor.prosemirrorView as unknown as {
        domAtPos?: (pos: number) => { node: unknown }
        dom?: { querySelector?: unknown }
      }
      if (typeof document === 'undefined') return
      const result = view.domAtPos?.(pos)
      const node = result?.node as { scrollIntoView?: (opts: unknown) => void; parentElement?: { scrollIntoView?: (opts: unknown) => void } } | undefined
      const el = node && 'scrollIntoView' in (node as object) ? node : node?.parentElement
      el?.scrollIntoView?.({ block: 'center' })
    } catch {
      /* headless 或无 DOM 环境静默降级 */
    }
  }

  onSelectionChange(cb: (selection: FacadeSelection | null) => void): UnsubscribeFn {
    const fire = (): void => {
      cb(this.getSelection())
    }
    const unsubSel = this.editor.onSelectionChange(() => fire())
    const unsubDoc = this.editor.onChange(() => fire())
    return () => {
      unsubSel()
      unsubDoc()
    }
  }

  onDocumentChange(cb: () => void): UnsubscribeFn {
    return this.editor.onChange(() => cb())
  }

  // —— 文本提取 ——

  getSelectedText(): string {
    const sel = this.getSelection()
    return sel?.text ?? ''
  }

  getTextInRange(range: TextRange): string {
    const anchorPos = this.pmPosAtCursor(range.anchor)
    const focusPos = this.pmPosAtCursor(range.focus)
    if (anchorPos === null || focusPos === null) return ''
    const from = Math.min(anchorPos, focusPos)
    const to = Math.max(anchorPos, focusPos)
    return extractTextInRange(this.walk(), from, to)
  }

  getSelectedMarkdown(): string | null {
    const sel = this.getSelection()
    if (!sel || sel.empty) return null
    const source = this.options.getMarkdownSource?.()
    if (source === undefined) return null
    const slice = markdownSliceForSelection(source, this.offsetMapInput(), sel.anchor, sel.focus)
    if (slice === null || slice.length === 0) return null
    return slice
  }

  // —— 格式化命令 ——

  toggleInlineFormat(mark: InlineFormatMark): void {
    if (mark === 'code') {
      this.toggleInlineCodeAtom()
      return
    }
    this.editor.toggleStyles({ [mark]: true } as never)
  }

  /**
   * inlineCode 原子 toggle（架构裁定：行内代码是 content:'plain' 的原子 inline，非 style mark）。
   * - 选区覆盖/紧贴 inlineCode 原子 → 解包为纯文本（原子内文本不携带其他格式，语义无损）；
   *   选区覆盖多个原子时一次性全部解包（同一事务，单次 undo）。
   * - 否则 → 选区按行段包为若干 inlineCode 原子（2026-12-03 用户裁定语义）：
   *   原子 inline 无法跨行/跨块（plain content 无内部结构），跨行选区若强行包单个原子
   *   必然吞掉换行与原子节点——业界惯例（GitHub/Notion 跨行代码格式）是逐行段包裹，
   *   换行原子、链接与其他 inline 结构原样保留。分段在 PM 层按位置连续性与节点类型
   *   收集：文本连续相邻即合并为一段，遇非文本 inline（lineBreak/原子/链接边界）或
   *   块边界即断开。全程同一事务，单次 undo 完整还原。
   */
  private toggleInlineCodeAtom(): void {
    const state = internals(this.editor).state
    const from = Math.min(state.selection.from, state.selection.to)
    const to = Math.max(state.selection.from, state.selection.to)
    const hits = this.findInlineCodeOverlaps(from, to)
    if (hits.length > 0) {
      // 解包：逆序替换保证位置不漂移（PM replaceWith 后区间坐标按原文档计算）
      this.editor.transact((tr) => {
        const transaction = tr as unknown as {
          replaceWith: (from: number, to: number, node: unknown) => void
          schema: { text: (text: string) => unknown }
        }
        const schema = (this.editor as unknown as { pmSchema: { text: (t: string) => unknown } }).pmSchema
        for (const hit of [...hits].reverse()) {
          transaction.replaceWith(hit.posStart, hit.posEnd, schema.text(hit.text))
        }
      })
      return
    }
    if (from === to) return
    // 行段收集：doc 前序遍历（文档序）。文本片段仅当 PM 位置连续才并入当前段——
    // lineBreak/原子占位与块/容器边界天然断开分段（链接等 inline 容器不下钻，
    // 行内代码包进行内代码无意义）。代码块内部跳过。选区与 inlineCode 原子的
    // 任何重叠已在上方走解包路径，此处不存在需要避开的原子内文本。
    interface Segment {
      start: number
      end: number
      text: string
    }
    const segments: Segment[] = []
    let current: Segment | null = null
    const closeSegment = (): void => {
      if (current && current.text.length > 0) segments.push(current)
      current = null
    }
    const doc = state.doc as unknown as {
      nodesBetween: (from: number, to: number, fn: (node: unknown, pos: number, parent: unknown) => boolean | void) => void
    }
    doc.nodesBetween(from, to, (nodeRaw, pos, parentRaw) => {
      const node = nodeRaw as { isText: boolean; isInline: boolean; isLeaf: boolean; text?: string; type: { name: string } }
      const parent = parentRaw as { type: { name: string } } | null
      if (parent?.type.name === 'codeBlock') return false
      if (!node.isInline) return true
      if (node.isText) {
        const text = node.text ?? ''
        const segStart = Math.max(pos, from)
        const segEnd = Math.min(pos + text.length, to)
        if (segStart >= segEnd) return false
        if (current && current.end === segStart) {
          current.end = segEnd
          current.text += text.slice(segStart - pos, segEnd - pos)
        } else {
          closeSegment()
          current = { start: segStart, end: segEnd, text: text.slice(segStart - pos, segEnd - pos) }
        }
        return false
      }
      // 非文本 inline：天然的位置间隙已断开分段，此处仅停止下钻
      closeSegment()
      return false
    })
    closeSegment()
    if (segments.length === 0) return
    const schema = (this.editor as unknown as {
      pmSchema: { nodes: Record<string, { create: (attrs: unknown, content: unknown) => unknown }>; text: (t: string) => unknown }
    }).pmSchema
    const inlineCodeType = schema.nodes['inlineCode']
    if (!inlineCodeType) return
    this.editor.transact((tr) => {
      const transaction = tr as unknown as {
        replaceWith: (from: number, to: number, node: unknown) => void
      }
      for (const segment of [...segments].reverse()) {
        transaction.replaceWith(segment.start, segment.end, inlineCodeType.create({}, schema.text(segment.text)))
      }
    })
  }

  /** 在区间内/紧贴边界查找 inlineCode 原子 */
  private findInlineCodeNear(
    from: number,
    to: number
  ): { posStart: number; posEnd: number; text: string } | null {
    for (const block of this.walk()) {
      for (const record of block.inlineRecords) {
        if (record.type !== 'inlineCode') continue
        // 区间重叠或光标紧贴原子边界
        const overlaps = from === to ? record.posStart <= from && from <= record.posEnd : record.posStart < to && record.posEnd > from
        if (overlaps) {
          const text = this.inlineRecordText(block, record)
          return { posStart: record.posStart, posEnd: record.posEnd, text }
        }
      }
    }
    return null
  }

  /** 选区覆盖（非空选区）或紧贴（空选区）的全部 inlineCode 原子（文档序） */
  private findInlineCodeOverlaps(
    from: number,
    to: number
  ): Array<{ posStart: number; posEnd: number; text: string }> {
    const hits: Array<{ posStart: number; posEnd: number; text: string }> = []
    for (const block of this.walk()) {
      for (const record of block.inlineRecords) {
        if (record.type !== 'inlineCode') continue
        const overlaps = from === to ? record.posStart <= from && from <= record.posEnd : record.posStart < to && record.posEnd > from
        if (overlaps) {
          hits.push({ posStart: record.posStart, posEnd: record.posEnd, text: this.inlineRecordText(block, record) })
        }
      }
    }
    return hits
  }

  private inlineRecordText(block: WalkedBlock, record: InlineNodeRecord): string {
    return block.visibleText.slice(record.visibleStart, record.visibleStart + record.visibleLength)
  }

  getInlineFormatState(): InlineFormatState {
    const active = this.editor.getActiveStyles() as Record<string, unknown>
    const state = internals(this.editor).state
    const from = Math.min(state.selection.from, state.selection.to)
    const to = Math.max(state.selection.from, state.selection.to)
    return {
      bold: active.bold === true,
      italic: active.italic === true,
      underline: active.underline === true,
      strike: active.strike === true,
      highlight: active.highlight === true,
      code: this.findInlineCodeNear(from, to) !== null
    }
  }

  getBlockTypeInfo(): FacadeBlockTypeInfo | null {
    const state = internals(this.editor).state
    const block = blockAtPos(this.walk(), state.selection.anchor)
    if (!block) return null
    return {
      kind: block.kind,
      level: block.level,
      listType: block.listType,
      textAlignment: block.textAlignment
    }
  }

  /** 选区覆盖的所有顶层块 key（去重，文档序） */
  private selectedBlockKeys(): string[] {
    const state = internals(this.editor).state
    const from = Math.min(state.selection.from, state.selection.to)
    const to = Math.max(state.selection.from, state.selection.to)
    const keys: string[] = []
    for (const block of this.walk()) {
      if (block.contentStart < 0) continue
      if (!(block.contentEnd < from || block.contentStart > to)) {
        keys.push(block.key)
      }
    }
    if (keys.length === 0) {
      const block = blockAtPos(this.walk(), state.selection.anchor)
      if (block) keys.push(block.key)
    }
    return keys
  }

  applyBlockType(conversion: BlockTypeConversion): void {
    const keys = this.selectedBlockKeys()
    if (conversion.kind === 'codeBlock' && keys.length > 1) {
      this.mergeBlocksIntoCodeBlock(keys)
      return
    }
    for (const key of keys) {
      const block = this.findBlock(key)
      if (!block) continue
      const target = this.conversionToBn(conversion)
      if (!target) continue
      // inline→plain（转代码块）必须显式搬运换行——BN 原生类型转换丢弃
      // lineBreak 原子与文本内原始 \n，多行内容会被合并为单行（实证 bug）。
      if (conversion.kind === 'codeBlock' && block.kind !== 'codeBlock') {
        target.content = block.visibleText
      }
      // plain→inline（代码块转回文字）：原生转换丢弃换行，且字面文本搬运
      // 会把 **、`` ` `` 等符号以纯文本保留——导出时必须转义（\*\*）产生
      // 用户可见噪音。此处按 markdown 行内语法重解释（业界惯例），
      // 格式无损返回、换行以 lineBreak 原子承载。
      if (conversion.kind !== 'codeBlock' && block.kind === 'codeBlock') {
        target.content = plainTextToBnInlines(block.visibleText)
      }
      try {
        this.editor.updateBlock(block.nativeId as never, target as never)
      } catch {
        /* 不可转换的块类型组合静默跳过（如 table→heading） */
      }
    }
  }

  /**
   * 多行/多块选区 → 单个代码块（行业惯例语义：选中多行转代码块产出整体一块）。
   *
   * 原生 updateBlock 逐块转换会产出 N 个独立单行代码块，且 inline→plain 转换丢弃
   * 换行——两个缺陷叠加正是「多行转代码块退化为内联式碎片」的实证根因。
   * 此处文本搬运走换行保留口径（visibleText 已含 lineBreak→\n 投影），
   * 合并 + 删除包在同一 transact 内保证单次 undo 回退。
   * 选区内含结构系块（表格/图片/分割线等无文本内容块）时不合并，逐块转换兜底。
   */
  private mergeBlocksIntoCodeBlock(keys: string[]): void {
    const walked = keys.map((key) => this.findBlock(key)).filter((block): block is WalkedBlock => block !== null)
    const textBlocks = walked.filter((block) => block.contentStart >= 0)
    if (textBlocks.length !== walked.length || textBlocks.length === 0) {
      for (const block of walked) {
        try {
          this.editor.updateBlock(block.nativeId as never, { type: 'codeBlock' } as never)
        } catch {
          /* 不可转换静默跳过 */
        }
      }
      return
    }
    const text = textBlocks.map((block) => block.visibleText).join('\n')
    const first = textBlocks[0]
    const rest = textBlocks.slice(1)
    this.editor.transact(() => {
      this.editor.updateBlock(first.nativeId as never, {
        type: 'codeBlock',
        props: {},
        content: text
      } as never)
      if (rest.length > 0) {
        const restBlocks = rest
          .map((block) => {
            try {
              return this.editor.getBlock(block.nativeId as never)
            } catch {
              return undefined
            }
          })
          .filter((block): block is NonNullable<typeof block> => block != null)
        if (restBlocks.length > 0) {
          this.editor.removeBlocks(restBlocks as never[])
        }
      }
    })
  }

  private conversionToBn(conversion: BlockTypeConversion): { type: string; props?: Record<string, unknown>; content?: unknown } | null {
    switch (conversion.kind) {
      case 'paragraph':
        return { type: 'paragraph' }
      case 'heading':
        return { type: 'heading', props: { level: conversion.level } }
      case 'quote':
        return { type: 'quote' }
      case 'callout':
        return { type: 'callout' }
      case 'codeBlock':
        return { type: 'codeBlock' }
      case 'listItem':
        return {
          type:
            conversion.listType === 'ordered'
              ? 'numberedListItem'
              : conversion.listType === 'check'
                ? 'checkListItem'
                : 'bulletListItem'
        }
      default:
        return null
    }
  }

  setTextAlignment(align: 'left' | 'center' | 'right' | 'justify'): void {
    const keys = this.selectedBlockKeys()
    for (const key of keys) {
      const block = this.findBlock(key)
      if (!block) continue
      try {
        this.editor.updateBlock(block.nativeId as never, { props: { textAlignment: align } } as never)
      } catch {
        /* 无 textAlignment prop 的块跳过 */
      }
    }
  }

  insertLink(url: string, text?: string): void {
    const state = internals(this.editor).state
    const empty = state.selection.empty
    const existing = this.getActiveLink()
    if (existing) {
      // 更新：替换原子为新 props（保留原显示文本除非显式传入 text）
      this.replaceLinkAtom(existing, url, text ?? existing.text)
      return
    }
    // 非空选区：选区文本成为链接显示文本（createLink 语义）；
    // 空选区：text ?? url 作为插入文本
    const selectedText = empty ? '' : this.getSelectedText().replace(/\n/g, ' ')
    const label = text ?? (selectedText.length > 0 ? selectedText : url)
    this.editor.insertInlineContent(
      [
        {
          type: 'mcLink',
          props: { href: url, bare: false },
          content: [{ type: 'text', text: label, styles: {} }]
        } as never
      ],
      { updateSelection: false }
    )
  }

  private replaceLinkAtom(link: FacadeLinkState, url: string, text: string): void {
    const block = this.findBlock(link.range.anchor.blockKey)
    if (!block) return
    const record = block.inlineRecords.find(
      (r) => (r.type === 'mcLink' || r.type === 'link') && r.visibleStart === link.range.anchor.textOffset
    )
    if (!record) return
    this.editor.transact((tr) => {
      const transaction = tr as unknown as {
        replaceWith: (from: number, to: number, node: unknown) => void
      }
      const schema = (this.editor as unknown as { pmSchema: { nodeFromJSON: (json: unknown) => unknown } }).pmSchema
      const node = schema.nodeFromJSON({
        type: 'mcLink',
        attrs: { href: url, bare: false, ...(link.title !== undefined ? { title: link.title } : {}) },
        content: [{ type: 'text', text }]
      })
      transaction.replaceWith(record.posStart, record.posEnd, node)
    })
  }

  getActiveLink(): FacadeLinkState | null {
    const state = internals(this.editor).state
    const pos = state.selection.anchor
    for (const block of this.walk()) {
      for (const record of block.inlineRecords) {
        if (record.type !== 'mcLink' && record.type !== 'link') continue
        if (pos >= record.posStart && pos <= record.posEnd) {
          const href = typeof record.attrs.href === 'string' ? record.attrs.href : ''
          if (!href) continue
          const text = this.inlineRecordText(block, record)
          return {
            url: href,
            title: typeof record.attrs.title === 'string' ? record.attrs.title : undefined,
            range: {
              anchor: { blockKey: block.key, textOffset: record.visibleStart },
              focus: { blockKey: block.key, textOffset: record.visibleStart + record.visibleLength }
            },
            text
          }
        }
      }
    }
    return null
  }

  removeLink(): void {
    const link = this.getActiveLink()
    if (!link) return
    const block = this.findBlock(link.range.anchor.blockKey)
    if (!block) return
    const record = block.inlineRecords.find(
      (r) => (r.type === 'mcLink' || r.type === 'link') && r.visibleStart === link.range.anchor.textOffset
    )
    if (!record) return
    this.editor.transact((tr) => {
      const transaction = tr as unknown as {
        replaceWith: (from: number, to: number, node: unknown) => void
      }
      const schema = (this.editor as unknown as { pmSchema: { text: (t: string) => unknown } }).pmSchema
      transaction.replaceWith(record.posStart, record.posEnd, schema.text(link.text))
    })
  }

  insertBlocksAtCursor(blocks: FacadeInsertableBlock[]): string[] {
    const jsonBlocks = blocks.map((block) => ({ ...insertableToBnJson(block), id: generateBnBlockId() }))
    return this.insertBnJsonBlocksAtCursor(jsonBlocks)
  }

  /** 共用插入管道：BN json → PM nodes → insertContentAt 拆分段落插入 */
  private insertBnJsonBlocksAtCursor(jsonBlocks: BnJsonBlock[], anchor?: BlockCursor): string[] {
    if (jsonBlocks.length === 0) return []
    const schema = (this.editor as unknown as { pmSchema: never }).pmSchema
    // 实证修正：insertContentAt 数组语义是「PM JSON 数组」而非 PM Node 实例数组——
    // 数组元素走 schema.nodeFromJSON（tiptap createNodeFromContent 源码）；
    // 因此 blockToNode 产物必须转回 JSON 形态（blockContainer 包装由 blockToNode 产出）。
    const containerJsons = jsonBlocks.map((block) => (blockToNode(block as never, schema) as { toJSON: () => unknown }).toJSON())
    const ids = jsonBlocks.map((b) => String(b.id ?? ''))

    let pos: number | null = null
    if (anchor) {
      pos = this.pmPosAtCursor(anchor)
    } else {
      const state = internals(this.editor).state
      pos = state.selection.anchor
    }
    if (pos === null) {
      // 兜底：文档末尾
      pos = internals(this.editor).state.doc.content.size
    }
    const ok = internals(this.editor).commands.insertContentAt(pos, containerJsons as never)
    if (!ok) {
      // insertContentAt 失败（位置/结构约束）→ 兜底：末尾块后 insertBlocks
      const topLevel = this.walk().filter((b) => b.depth === 0)
      const last = topLevel[topLevel.length - 1]
      if (last) {
        this.editor.insertBlocks(jsonBlocks as never, last.nativeId as never, 'after')
      } else {
        this.editor.insertBlocks(jsonBlocks as never, undefined as never, 'after')
      }
    }
    return ids.filter((id) => id.length > 0)
  }

  // —— 历史 ——

  undo(): boolean {
    // BN editor.undo() 内部即 prosemirror-history undo 命令（probe 实证可用）
    return this.editor.undo()
  }

  redo(): boolean {
    return this.editor.redo()
  }

  canUndo(): boolean {
    return undoDepth(internals(this.editor).state as never) > 0
  }

  canRedo(): boolean {
    return redoDepth(internals(this.editor).state as never) > 0
  }

  // —— 文档操作 ——

  insertMarkdownFragment(markdown: string, anchor?: BlockCursor): string[] {
    const parseResult = parseMarkdownToIr(markdown)
    if (parseResult.blocks.length === 0) return []
    const conversion = irBlocksToBnJson(parseResult.blocks)
    return this.insertBnJsonBlocksAtCursor(conversion.jsonBlocks, anchor)
  }

  deleteBlocks(keys: string[]): void {
    // 按 PM 位置删除（重复 id 安全）；逆序删除避免位置漂移
    const targets: { posStart: number; posEnd: number }[] = []
    for (const key of keys) {
      const block = this.findBlock(key)
      if (!block) continue
      // blockContainer 完整范围：[containerPos, containerPos + nodeSize)
      // containerPos 是节点位置本身，删除需覆盖整个容器节点
      const doc = internals(this.editor).state.doc
      let nodeSize = 0
      doc.descendants((node, pos) => {
        if (pos === block.containerPos && node.type.name === 'blockContainer') {
          nodeSize = node.nodeSize
          return false
        }
        return true
      })
      if (nodeSize > 0) {
        targets.push({ posStart: block.containerPos, posEnd: block.containerPos + nodeSize })
      }
    }
    targets.sort((a, b) => b.posStart - a.posStart)
    if (targets.length === 0) return
    this.editor.transact((tr) => {
      const transaction = tr as unknown as { delete: (from: number, to: number) => void }
      for (const target of targets) {
        transaction.delete(target.posStart, target.posEnd)
      }
    })
  }

  revealBlock(key: string): boolean {
    const block = this.findBlock(key)
    if (!block) return false
    if (typeof document === 'undefined') return false
    try {
      const view = this.editor.prosemirrorView as unknown as {
        dom?: { querySelector: (selector: string) => { scrollIntoView: (opts: unknown) => void } | null }
      }
      const el = view.dom?.querySelector(`[data-id="${block.nativeId}"]`)
      if (el) {
        el.scrollIntoView({ block: 'center' })
        return true
      }
    } catch {
      /* headless 降级 */
    }
    return false
  }

  // —— 生命周期 ——

  setReadonly(readonly: boolean): void {
    this.editor.isEditable = !readonly
  }

  isReadonly(): boolean {
    return !this.editor.isEditable
  }

  focus(): void {
    try {
      this.editor.focus()
    } catch {
      /* headless 降级 */
    }
  }

  blur(): void {
    try {
      const view = this.editor.prosemirrorView as unknown as { dom?: { blur?: () => void } }
      view.dom?.blur?.()
    } catch {
      /* headless 降级 */
    }
  }
}

/** 工厂：装配层在编辑器创建后挂载门面 */
export function createMarkdownEditorFacade(
  editor: BlockNoteEditor,
  options: MarkdownEditorFacadeOptions = {}
): MarkdownEditorFacade {
  return new BlockNoteMarkdownFacade(editor, options)
}
