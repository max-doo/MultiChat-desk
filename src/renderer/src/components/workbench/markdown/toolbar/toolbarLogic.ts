/**
 * 工具栏纯逻辑 / PM 事务层（无 React、无 DOM 依赖，headless 可测）。
 *
 * 门面未覆盖的三块内核贴边（报告主控的 facade 缺口）：
 * 1. sup/sub styled inline 原子的 toggle（对照原版 FORMAT_TEXT_COMMAND superscript/subscript；
 *    w4 裁定它们是 styled inline 原子而非文本 mark，wrap/unwrap 语义与 mcLink 同款）；
 * 2. 脚注插入管线（对照原版 INSERT_FOOTNOTE_COMMAND：选区插 footnoteRef 原子 +
 *    文末追加 footnoteDef 块——insertBlocksAtCursor 插的是空定义且位置在光标处，
 *    不满足「带内容 + 追加文末」语义）；
 * 3. 行内原子插入原语（inlineEquation/footnoteRef 走 editor.insertInlineContent）。
 *
 * 其余控件（undo/redo/块类型/格式族/对齐/表格/水平线/图片/链接）全部走 w6 门面，
 * 不进本文件。类型访问经最小结构化接口（与 annotations/plugins 同风格）。
 */
import type { BlockNoteEditor } from '@blocknote/core'
import type { FacadeBlockTypeInfo, BlockTypeConversion } from '../api/facadeTypes'
import { isValidFootnoteId } from '../nodes/footnoteNumbering'

// —————————————————————————————— PM 最小结构类型 ——————————————————————————————

interface PmNodeLike {
  type: { name: string }
  attrs: Record<string, unknown>
  nodeSize: number
  isTextblock: boolean
  isLeaf?: boolean
  content: PmFragmentLike
}

interface PmFragmentLike {
  size: number
  childCount?: number
  firstChild?: PmNodeLike | null
  forEach?: (cb: (node: PmNodeLike, offset: number, index: number) => void) => void
}

interface PmDocLike {
  content: { size: number }
  nodesBetween: (from: number, to: number, cb: (node: PmNodeLike, pos: number) => boolean | void) => void
}

interface PmTransactionLike {
  replaceWith: (from: number, to: number, node: unknown) => PmTransactionLike
}

interface PmStateLike {
  doc: PmDocLike
  selection: { from: number; to: number; empty: boolean }
  schema: {
    nodes: Record<string, { create: (attrs: Record<string, unknown> | null, content?: unknown) => unknown }>
  }
}

function readPmState(editor: BlockNoteEditor): PmStateLike {
  return (editor._tiptapEditor as unknown as { state: PmStateLike }).state
}

// —————————————————————————————— styled inline 原子 toggle（sup/sub） ——————————————————————————————

export type StyledInlineKind = 'sup' | 'sub'

/** 在 [from,to] 范围（光标则为紧贴位置）内找首个指定种类的 styled inline 原子 */
export function findStyledInlineAt(
  doc: PmDocLike,
  kind: StyledInlineKind,
  from: number,
  to: number
): { posStart: number; posEnd: number } | null {
  let found: { posStart: number; posEnd: number } | null = null
  const scanFrom = Math.max(0, from - 1)
  const scanTo = Math.min(doc.content.size, Math.max(to, from) + 1)
  doc.nodesBetween(scanFrom, scanTo, (node, pos) => {
    if (node.type.name !== kind) return true
    const end = pos + node.nodeSize
    // 非空选区：相交即命中；塌陷光标：落入原子内部（含边界）即命中
    const hit = from === to ? pos <= from && from <= end : pos < to && end > from
    if (hit) {
      found = { posStart: pos, posEnd: end }
      return false
    }
    return true
  })
  return found
}

/** 选区/光标处是否处于指定 styled inline 原子上（工具栏回显用） */
export function isStyledInlineActive(editor: BlockNoteEditor, kind: StyledInlineKind): boolean {
  const state = readPmState(editor)
  const from = Math.min(state.selection.from, state.selection.to)
  const to = Math.max(state.selection.from, state.selection.to)
  return findStyledInlineAt(state.doc, kind, from, to) !== null
}

/** 切片 fragment → 最内层 inline 内容（复刻 linkEditLogic 的单链下钻：cut 产物带包装链） */
function innermostInlineFragment(frag: PmFragmentLike): PmFragmentLike {
  let current = frag
  while (current.childCount === 1) {
    const child = current.firstChild
    if (!child || child.isLeaf === true) break
    current = child.content
  }
  return current
}

/**
 * sup/sub styled inline 原子 toggle（对照原版 FORMAT_TEXT_COMMAND superscript/subscript 语义）：
 * - 选区覆盖/光标紧贴同类原子 → 解包为原始内容（格式无损）；
 * - 非空选区 → 选区内容逐 textblock 包进原子节点（复刻 mcLink 的切片包裹逻辑）；
 * - 塌陷光标且不在原子上 → 无操作（与原版 FORMAT_TEXT 对空选区只影响后续输入
 *   的语义不同：原子模型无「待输入格式」概念，属内核差异的既定裁量）。
 */
export function toggleStyledInline(editor: BlockNoteEditor, kind: StyledInlineKind): boolean {
  const state = readPmState(editor)
  const from = Math.min(state.selection.from, state.selection.to)
  const to = Math.max(state.selection.from, state.selection.to)

  const hit = findStyledInlineAt(state.doc, kind, from, to)
  if (hit) {
    // 解包：原子替换为其内容 fragment（保留内部样式）
    let nodeContent: unknown = null
    state.doc.nodesBetween(hit.posStart, hit.posEnd, (node, pos) => {
      if (pos === hit.posStart && node.type.name === kind) {
        nodeContent = node.content
        return false
      }
      return true
    })
    if (!nodeContent) return false
    editor.transact((tr) => {
      (tr as unknown as PmTransactionLike).replaceWith(hit.posStart, hit.posEnd, nodeContent)
    })
    return true
  }

  if (from === to) return false

  // 包裹：逐 textblock 切片（自后向前保证位置不失效）
  const hits: { pos: number; node: PmNodeLike }[] = []
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.isTextblock) {
      hits.push({ pos, node })
      return false
    }
    return true
  })
  if (hits.length === 0) return false

  // 注意：create 必须以成员调用保持 this 绑定（解构出来调用会在 PM 内部读 this 崩溃）
  const nodeType = state.schema.nodes[kind]
  if (!nodeType) return false

  editor.transact((tr) => {
    const transaction = tr as unknown as PmTransactionLike
    const doc = state.doc as unknown as { cut: (a: number, b: number) => { content: PmFragmentLike } }
    for (const hitInfo of [...hits].reverse()) {
      const contentStart = hitInfo.pos + 1
      const contentEnd = hitInfo.pos + hitInfo.node.nodeSize - 1
      const sliceFrom = Math.max(from, contentStart)
      const sliceTo = Math.min(to, contentEnd)
      if (sliceFrom >= sliceTo) continue
      const cut = doc.cut(sliceFrom, sliceTo)
      const frag = innermostInlineFragment(cut.content)
      if (frag.size === 0) continue
      transaction.replaceWith(sliceFrom, sliceTo, nodeType.create(null, frag as never) as never)
    }
  })
  return true
}

// —————————————————————————————— 脚注插入管线 ——————————————————————————————

export type FootnoteInsertMode = 'create' | 'reuse-ref' | 'fill-missing-def'

export interface FootnoteInsertPayload {
  id: string
  content: string
  mode?: FootnoteInsertMode
}

/**
 * 插入脚注（对照原版 INSERT_FOOTNOTE_COMMAND 的 $insertFootnote 逐条语义）：
 * - id 非法（含空白/右括号/冒号）→ 整体无操作；
 * - 当前选区位置插入 footnoteRef 原子；
 * - 文档尚无该 id 定义且非 reuse-ref 模式 → 文末追加 footnoteDef 块（带内容），绝不覆盖旧定义。
 * 定义块的 id 冲突防重由调用方经 collectFootnoteState 的 defIds 判定（与原版同）。
 */
export function insertFootnoteAtSelection(
  editor: BlockNoteEditor,
  payload: FootnoteInsertPayload,
  hasExistingDef: boolean
): boolean {
  const id = payload.id.trim()
  const content = payload.content.trim()
  if (!isValidFootnoteId(id)) return false
  const mode = payload.mode ?? 'create'

  // 1. 选区插入 footnoteRef 原子（updateSelection 让光标落到原子后，对齐原版 selectNext）
  editor.insertInlineContent(
    [{ type: 'footnoteRef', props: { footnoteId: id } } as never],
    { updateSelection: true }
  )

  // 2. 文末追加定义块（绝不覆盖既有定义）
  if (!hasExistingDef && mode !== 'reuse-ref') {
    const defJson = {
      type: 'footnoteDef',
      props: { footnoteId: id },
      content: content.length > 0 ? [{ type: 'text', text: content, styles: {} }] : []
    }
    const doc = editor.document as Array<{ id?: string }>
    const last = doc[doc.length - 1]
    if (last?.id) {
      editor.insertBlocks([defJson as never], last.id as never, 'after')
    } else {
      editor.insertBlocks([defJson as never], undefined as never, 'after')
    }
  }
  return true
}

// —————————————————————————————— 脚注引用菜单的支撑原语（纯 PM 事务层） ——————————————————————————————

/** 文档内首个指定 id 的 footnoteRef 原子位置（nodesBetween 直扫，缺省 null） */
export function findFootnoteRefPos(doc: PmDocLike, id: string): number | null {
  let found: number | null = null
  doc.nodesBetween(0, doc.content.size, (node, pos) => {
    if (found !== null) return false
    if (node.type.name === 'footnoteRef' && node.attrs.footnoteId === id) {
      found = pos
      return false
    }
    return true
  })
  return found
}

/** 文档内首个指定 id 的 footnoteRef 原子节点与位置（尺寸精确删除用） */
export function findFootnoteRefNode(doc: PmDocLike, id: string): { pos: number; node: PmNodeLike } | null {
  let found: { pos: number; node: PmNodeLike } | null = null
  doc.nodesBetween(0, doc.content.size, (node, pos) => {
    if (found !== null) return false
    if (node.type.name === 'footnoteRef' && node.attrs.footnoteId === id) {
      found = { pos, node }
      return false
    }
    return true
  })
  return found
}

/** 删除指定位置的原子节点（replaceWith 空 fragment 语义）；pos 越界/节点不符返回 false */
export function removeInlineNodeAt(editor: BlockNoteEditor, pos: number, typeName: string): boolean {
  const state = readPmState(editor)
  const node = (state.doc as unknown as { nodeAt: (p: number) => PmNodeLike | null }).nodeAt(pos)
  if (!node || node.type.name !== typeName) return false
  editor.transact((tr) => {
    (tr as unknown as { delete: (from: number, to: number) => void }).delete(pos, pos + node.nodeSize)
  })
  return true
}

/** 文档顶层 footnoteDef 块扫描（BN document JSON 口径）；未命中返回 null */
export function findFootnoteDefBlock(
  editor: BlockNoteEditor,
  id: string
): { id: string; content: unknown[] } | null {
  for (const block of editor.document as Array<{ type: string; id?: string; props?: Record<string, unknown>; content?: unknown }>) {
    if (block.type === 'footnoteDef' && block.props?.footnoteId === id) {
      return { id: block.id as string, content: Array.isArray(block.content) ? (block.content as unknown[]) : [] }
    }
  }
  return null
}

/**
 * 把 footnoteDef 块内容整体替换为纯文本（多行以 hardBreak 的 lineBreak 原子承载——
 * BN 文档模型里 \n 折叠进 text 字符串，行内换行原语是 lineBreak，见 w4_asm 实证）。
 * 空文本落为空内容（导出 `[^id]:` 裸定义形态）。
 */
export function setFootnoteDefPlainText(editor: BlockNoteEditor, blockId: string, text: string): void {
  const inlines: unknown[] = []
  const lines = text.split('\n')
  lines.forEach((line, index) => {
    if (index > 0) {
      inlines.push({ type: 'lineBreak', props: {} })
    }
    if (line.length > 0) {
      inlines.push({ type: 'text', text: line, styles: {} })
    }
  })
  editor.updateBlock(blockId as never, { content: inlines as never })
}

// —————————————————————————————— 块类型决策（对照原版 toolbar 回显 + toggle 回原） ——————————————————————————————

export type ToolbarBlockType =
  | 'paragraph'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'bullet'
  | 'number'
  | 'check'
  | 'quote'
  | 'callout'
  | 'code'

/**
 * facade getBlockTypeInfo → 工具栏块类型回显。
 * 对齐原版语义：无法识别的块（table/image/hr 等）返回 null，调用方保持前次回显不变。
 */
export function mapBlockTypeInfo(info: FacadeBlockTypeInfo | null): ToolbarBlockType | null {
  if (!info) return null
  if (info.kind === 'heading' && typeof info.level === 'number') {
    const tag = `h${info.level}` as ToolbarBlockType
    return tag
  }
  if (info.kind === 'listItem') {
    if (info.listType === 'bullet') return 'bullet'
    if (info.listType === 'ordered') return 'number'
    if (info.listType === 'check') return 'check'
    return null
  }
  if (info.kind === 'paragraph') return 'paragraph'
  if (info.kind === 'quote') return 'quote'
  if (info.kind === 'callout') return 'callout'
  if (info.kind === 'codeBlock') return 'code'
  return null
}

/**
 * 块类型转换决策（对照原版「选中当前类型再次点击切回正文段落」）：
 * 目标与当前回显一致 → 转回 paragraph；否则转为目标。
 * heading 仅 h1-h4 有下拉项（原版如此；h5/h6 无入口，回显可出现但不能经下拉到达）。
 */
export function decideBlockConversion(
  current: ToolbarBlockType,
  target: ToolbarBlockType
): BlockTypeConversion {
  const same = current === target
  if (same) return { kind: 'paragraph' }
  if (target.startsWith('h')) {
    return { kind: 'heading', level: Number(target.slice(1)) }
  }
  if (target === 'bullet') return { kind: 'listItem', listType: 'bullet' }
  if (target === 'number') return { kind: 'listItem', listType: 'ordered' }
  if (target === 'check') return { kind: 'listItem', listType: 'check' }
  if (target === 'quote') return { kind: 'quote' }
  if (target === 'callout') return { kind: 'callout' }
  if (target === 'code') return { kind: 'codeBlock' }
  return { kind: 'paragraph' }
}
