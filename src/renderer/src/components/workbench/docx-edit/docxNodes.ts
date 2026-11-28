/**
 * docx 编辑器的 Lexical 节点体系（v2：NodeState 原生机制）。
 *
 * 保真设计要点（impl-plan 第 4.2 节）：
 * - run 级载荷走 Lexical NodeState（docxRunState）：{runRef, data(完整引擎 Run JSON)}。
 *   NodeState 随 splitText/clone 自动复制——Lexical 原生的文本拆分合并路径全程保真；
 *   isEqual 同时比对 runRef 与 data：跨原 run 的节点永不合并（保住 rawRPr 未建模内容），
 *   用户编辑后又改回相同样式的碎片可自然愈合。
 * - 段落元数据在 DocxParagraphNode.__meta；insertNewAfter 克隆元数据——
 *   回车拆分出的后半段与原块共享同一 docxIndex 锚点，worker 组装层按出现顺序消费
 *   （首个=改写、再次=拆分孪生剥离书签/批注端点/sdtShell）。
 * - 锁定块是原子 DecoratorNode：光标跳过、删除跨过、复制排除，
 *   序列化始终以原锚点透传（表格/图片/修订段落/域段落/内容控件……）。
 */
import {
  $applyNodeReplacement,
  createState,
  DecoratorNode,
  ParagraphNode,
  $getState,
  $setState,
  type EditorConfig,
  type LexicalNode,
  type NodeKey,
  type RangeSelection,
  type SerializedLexicalNode,
  type SerializedParagraphNode,
  type Spread
} from 'lexical'
import { createElement } from 'react'
import type { OfficeBlockView } from '../../../../../shared/types/officeEdit'
import { DocxLockedBlockView } from './DocxLockedBlockView'

// ---------------------------------------------------------------------------
// run 级 NodeState：引擎 Run JSON + 原 run 标识
// ---------------------------------------------------------------------------

export interface DocxRunPayload {
  /** 原 run 在块内的序号；-1 = 编辑新生产物（无 rawRPr） */
  runRef: number
  /** 完整引擎 Run JSON（rawRPr/themeRFonts/link…verbatim）。对象不可原地变异，编辑走整体替换 */
  data: Record<string, unknown> | null
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`
}

function payloadEqual(a: DocxRunPayload, b: DocxRunPayload): boolean {
  if (a.runRef !== b.runRef) return false
  if (a.data === b.data) return true
  if (a.data === null || b.data === null) return false
  return stableStringify(a.data) === stableStringify(b.data)
}

const EMPTY_PAYLOAD: DocxRunPayload = { runRef: -1, data: null }

export const docxRunState = createState<'docxRun', DocxRunPayload>('docxRun', {
  parse: (jsonValue) => {
    if (
      jsonValue &&
      typeof jsonValue === 'object' &&
      typeof (jsonValue as DocxRunPayload).runRef === 'number'
    ) {
      const v = jsonValue as DocxRunPayload
      return { runRef: v.runRef, data: v.data ?? null }
    }
    return EMPTY_PAYLOAD
  },
  isEqual: payloadEqual
})

export function $getRunPayload(node: LexicalNode): DocxRunPayload {
  return $getState(node, docxRunState)
}

export function $setRunPayload(node: LexicalNode, payload: DocxRunPayload): LexicalNode {
  return $setState(node, docxRunState, payload)
}

/** 格式编辑：data 对象级替换（绝不原地改共享对象） */
export function $patchRunData(node: LexicalNode, patch: Record<string, unknown>): void {
  const prev = $getState(node, docxRunState)
  const base: Record<string, unknown> = prev.data ? { ...prev.data } : {}
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete base[key]
    else base[key] = value
  }
  $setState(node, docxRunState, { runRef: prev.runRef, data: base })
}

// ---------------------------------------------------------------------------
// DocxParagraphNode：携带块级锚点与格式元数据的段落节点
// ---------------------------------------------------------------------------

export interface DocxParagraphMeta {
  blockId: string | null
  docxIndex: number | null
  blockType: 'paragraph' | 'heading' | 'listItem'
  level?: number
  outlineOnly?: boolean
  styleId?: string
  list?: { kind: 'bullet' | 'ordered'; numId: string; ilvl: number }
  /** ParaFormat JSON（formatPatch 为渲染层编辑的增量补丁，保存时并入） */
  format?: Record<string, unknown>
  formatPatch?: Record<string, unknown>
  rawPPr?: string
  bookmarks?: string[]
  hiddenBookmarks?: string[]
  commentStarts?: string[]
  commentEnds?: string[]
  sdtShell?: Record<string, unknown>
  /** 列表显示标记文本（引擎计算，只读展示） */
  listMarker?: string | null
}

export interface SerializedDocxParagraphNode extends Spread<
  {
    meta: DocxParagraphMeta
  },
  SerializedParagraphNode
> {}

export class DocxParagraphNode extends ParagraphNode {
  __meta: DocxParagraphMeta

  static getType(): string {
    return 'docx-paragraph'
  }

  static clone(node: DocxParagraphNode): DocxParagraphNode {
    return new DocxParagraphNode(node.__meta, node.__key)
  }

  constructor(meta: DocxParagraphMeta, key?: NodeKey) {
    super(key)
    this.__meta = meta
  }

  getMeta(): DocxParagraphMeta {
    return this.getLatest().__meta
  }

  /** 段落格式编辑补丁（对象级替换） */
  patchFormat(patch: Record<string, unknown>): void {
    const writable = this.getWritable()
    const merged: Record<string, unknown> = { ...(writable.__meta.formatPatch ?? {}) }
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete merged[key]
      else merged[key] = value
    }
    writable.__meta = { ...writable.__meta, formatPatch: merged }
  }

  /**
   * 回车拆分：后半段继承原块全部元数据（同一 docxIndex 锚点）。
   * 锚点消费语义在 worker 组装层：首个出现=改写、再次出现=拆分孪生。
   */
  insertNewAfter(rangeSelection: RangeSelection, restoreSelection = true): ParagraphNode {
    const newElement = $createDocxParagraphNode({ ...this.getLatest().__meta })
    newElement.setTextFormat(rangeSelection.format)
    newElement.setTextStyle(rangeSelection.style)
    const direction = this.getDirection()
    if (direction) newElement.setDirection(direction)
    newElement.setFormat(this.getFormatType())
    newElement.setStyle(this.getStyle())
    this.insertAfter(newElement, restoreSelection)
    return newElement
  }

  createDOM(config: EditorConfig): HTMLElement {
    const dom = super.createDOM(config)
    dom.classList.add('docx-paragraph')
    return dom
  }

  updateDOM(): boolean {
    return false
  }

  static importJSON(serialized: SerializedDocxParagraphNode): DocxParagraphNode {
    const node = $createDocxParagraphNode(serialized.meta)
    node.setFormat(serialized.format)
    node.setIndent(serialized.indent)
    node.setDirection(serialized.direction)
    return node
  }

  exportJSON(): SerializedDocxParagraphNode {
    return {
      ...super.exportJSON(),
      type: 'docx-paragraph',
      meta: this.getMeta()
    }
  }
}

export function $createDocxParagraphNode(meta: DocxParagraphMeta): DocxParagraphNode {
  return $applyNodeReplacement(new DocxParagraphNode(meta))
}

export function $isDocxParagraphNode(node: LexicalNode | null | undefined): node is DocxParagraphNode {
  return node instanceof DocxParagraphNode
}

// ---------------------------------------------------------------------------
// DocxLockedNode：锁定块的原子占位（表格/图片/修订段落/域段落/不可见标记）
// ---------------------------------------------------------------------------

export interface SerializedDocxLockedNode extends Spread<
  {
    view: OfficeBlockView
  },
  SerializedLexicalNode
> {}

export class DocxLockedNode extends DecoratorNode<JSX.Element | null> {
  __view: OfficeBlockView

  static getType(): string {
    return 'docx-locked'
  }

  static clone(node: DocxLockedNode): DocxLockedNode {
    return new DocxLockedNode(node.__view, node.__key)
  }

  constructor(view: OfficeBlockView, key?: NodeKey) {
    super(key)
    this.__view = view
  }

  getView(): OfficeBlockView {
    return this.getLatest().__view
  }

  /** 原子块：独立成行，光标不可进入内部，删除/合并不可跨越 */
  isIsolated(): boolean {
    return true
  }

  isInline(): boolean {
    return false
  }


  createDOM(): HTMLElement {
    const dom = document.createElement('div')
    dom.className = 'docx-locked-block'
    dom.contentEditable = 'false'
    return dom
  }

  updateDOM(): boolean {
    return false
  }

  decorate(): JSX.Element | null {
    return createElement(DocxLockedBlockView, { view: this.getView() })
  }

  static importJSON(serialized: SerializedDocxLockedNode): DocxLockedNode {
    return $createDocxLockedNode(serialized.view)
  }

  exportJSON(): SerializedDocxLockedNode {
    return {
      ...super.exportJSON(),
      type: 'docx-locked',
      view: this.getView()
    }
  }
}

export function $createDocxLockedNode(view: OfficeBlockView): DocxLockedNode {
  return $applyNodeReplacement(new DocxLockedNode(view))
}

export function $isDocxLockedNode(node: LexicalNode | null | undefined): node is DocxLockedNode {
  return node instanceof DocxLockedNode
}

// ---------------------------------------------------------------------------
// 元数据工厂
// ---------------------------------------------------------------------------

/** 用户在文档末尾新起段落的元数据（无锚点） */
export function newParagraphMeta(partial?: Partial<DocxParagraphMeta>): DocxParagraphMeta {
  return {
    blockId: null,
    docxIndex: null,
    blockType: 'paragraph',
    ...partial
  }
}

/** 打开时块视图 → 段落元数据 */
export function metaFromView(view: OfficeBlockView): DocxParagraphMeta {
  return {
    blockId: view.blockId,
    docxIndex: view.docxIndex,
    blockType: view.type ?? 'paragraph',
    level: view.level,
    outlineOnly: view.outlineOnly,
    styleId: view.styleId,
    list: view.list,
    format: view.format,
    rawPPr: view.rawPPr,
    bookmarks: view.bookmarks,
    hiddenBookmarks: view.hiddenBookmarks,
    commentStarts: view.commentStarts,
    commentEnds: view.commentEnds,
    sdtShell: view.sdtShell,
    listMarker: view.listMarker
  }
}