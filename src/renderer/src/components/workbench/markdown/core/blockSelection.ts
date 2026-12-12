/**
 * BlockNote 块级选区辅助工具（纯核心逻辑，无 window/store 依赖）。
 *
 * 复用与 marqueeSelection 一致的块边界契约：
 * - 块选区优先构造 BN 原生 MultipleNodeSelection（anchor=容器前位置，head=容器后位置），
 *   嵌套容器回退边界 TextSelection；
 * - 选中状态下支持单事务整块删除（独块时自动补空段落）、查看覆盖状态、清除选区。
 */
import { getNodeById } from '@blocknote/core'
import { Selection, TextSelection } from '@tiptap/pm/state'
import { generateBnBlockId } from './irBlockNote'

/** 兼容任意自定义 schema 泛型的 BlockNoteEditor 实例（避免泛型协变/逆变冲突） */
export type BlockSelectionEditor = object

interface LooseNode {
  type?: { name?: string }
  attrs?: { id?: unknown }
  nodeSize: number
  childCount?: number
  firstChild?: LooseNode | null
  resolve: (pos: number) => {
    depth: number
    nodeBefore: LooseNode | null
    nodeAfter: LooseNode | null
  }
  descendants: (fn: (node: LooseNode, pos: number) => boolean | void) => void
  content: { size: number }
}

interface LooseTransaction {
  doc: LooseNode
  setSelection: (sel: unknown) => LooseTransaction
  delete: (from: number, to: number) => LooseTransaction
  replaceWith: (from: number, to: number, node: unknown) => LooseTransaction
  scrollIntoView: () => LooseTransaction
}

interface LoosePmView {
  dom?: HTMLElement
  state: {
    doc: LooseNode
    selection: unknown
    tr: LooseTransaction
  }
  dispatch: (tr: LooseTransaction) => void
  focus?: () => void
}

function getPmState(editor: BlockSelectionEditor): { doc: LooseNode; selection: unknown } | null {
  const tiptapState = (
    editor as { _tiptapEditor?: { state?: { doc: LooseNode; selection: unknown } } }
  )._tiptapEditor?.state
  if (tiptapState?.doc) return tiptapState
  try {
    const state = (editor as { prosemirrorState?: { doc: LooseNode; selection: unknown } })
      .prosemirrorState
    return state?.doc ? state : null
  } catch {
    return null
  }
}

function getPmView(editor: BlockSelectionEditor): LoosePmView | null {
  const tiptap = (
    editor as {
      _tiptapEditor?: { editorView?: LoosePmView | null; view?: LoosePmView | null }
    }
  )._tiptapEditor
  if (tiptap?.editorView?.state) return tiptap.editorView
  try {
    if (tiptap?.view?.state) return tiptap.view
  } catch {
    // 未挂载的 TipTap view proxy 会抛错，继续回退
  }
  try {
    const view = (editor as { prosemirrorView?: LoosePmView }).prosemirrorView
    return view?.state ? view : null
  } catch {
    return null
  }
}

/**
 * 读取编辑器当前挂载的根 DOM（`.bn-editor`）；未挂载或已脱离文档返回 null。
 */
export function getBlockSelectionEditorDom(editor: BlockSelectionEditor): HTMLElement | null {
  const view = getPmView(editor)
  if (!view) return null
  try {
    const dom = view.dom
    return dom?.isConnected ? dom : null
  } catch {
    return null
  }
}

/**
 * 判断键盘事件是否真正归属于当前编辑器实例（target 与 activeElement 均落在本编辑器 DOM 内，
 * 且排除内嵌输入控件或指定排除的交互子控件）。
 */
export function isKeyboardEventOwnedByEditor(
  editor: BlockSelectionEditor,
  event: { target: EventTarget | null },
  options?: { activeElement?: Element | null; excludeInteractiveChildren?: boolean }
): boolean {
  const editorDom = getBlockSelectionEditorDom(editor)
  if (!editorDom) return false

  const target = event.target as { nodeType?: unknown } | null
  if (!target || typeof target.nodeType !== 'number') return false
  if (!editorDom.contains(target as Node)) return false

  const activeElement =
    options && 'activeElement' in options
      ? options.activeElement
      : typeof document !== 'undefined'
        ? document.activeElement
        : null
  if (!activeElement || !editorDom.contains(activeElement)) return false

  if (activeElement !== editorDom) {
    const selector = options?.excludeInteractiveChildren
      ? 'input, textarea, select, button, a[href]'
      : 'input, textarea, select'
    if (typeof activeElement.closest === 'function') {
      const interactive = activeElement.closest(selector)
      if (interactive && interactive !== editorDom && editorDom.contains(interactive)) {
        return false
      }
    }
  }

  return true
}

function focusViewIfMounted(editor: BlockSelectionEditor): void {
  if (typeof document === 'undefined') return
  const view = getPmView(editor)
  if (!view) return
  try {
    const dom = view.dom
    if (!dom?.isConnected) return
    if (typeof dom.focus === 'function') {
      dom.focus({ preventScroll: true })
    } else if (typeof view.focus === 'function') {
      view.focus()
    }
  } catch {
    // 未挂载的 TipTap view proxy 访问 dom 会抛错，静默跳过
  }
}

/**
 * 读取当前块级选区范围（anchor < head，覆盖一个或多个 blockContainer）。
 * 普通段内文本选区返回 null。
 */
export function readBlockSelectionRange(
  editor: BlockSelectionEditor
): { anchor: number; head: number } | null {
  const state = getPmState(editor)
  if (!state) return null
  const selection = state.selection
  if (!selection) return null

  const withNodes = selection as { nodes?: unknown[]; empty?: boolean }
  if (withNodes.empty) return null

  const isMultipleNodeSelection =
    Array.isArray(withNodes.nodes) &&
    withNodes.nodes.length > 0 &&
    withNodes.nodes.every(
      (node) => (node as { type?: { name?: string } })?.type?.name === 'blockContainer'
    )

  const anchor = (selection as { anchor: number }).anchor
  const head = (selection as { head: number }).head
  if (typeof anchor !== 'number' || typeof head !== 'number') return null

  if (isMultipleNodeSelection) {
    return { anchor: Math.min(anchor, head), head: Math.max(anchor, head) }
  }

  if (!(selection instanceof TextSelection)) return null

  const doc = state.doc
  const isBoundary = (pos: number): boolean => {
    try {
      const resolved = doc.resolve(pos)
      const before = resolved.nodeBefore?.type?.name
      const after = resolved.nodeAfter?.type?.name
      const valid = (name: string | undefined): boolean =>
        name === undefined || name === 'blockContainer'
      return valid(before) && valid(after)
    } catch {
      return false
    }
  }

  if (!isBoundary(anchor) || !isBoundary(head)) return null
  return { anchor: Math.min(anchor, head), head: Math.max(anchor, head) }
}

/**
 * 若当前恰有且仅有一个 blockContainer 被块选区选中，返回其块 id；否则返回 null。
 */
export function readSingleSelectedBlockId(editor: BlockSelectionEditor): string | null {
  const range = readBlockSelectionRange(editor)
  const state = getPmState(editor)
  if (!range || !state) return null

  const coveredIds: string[] = []
  state.doc.descendants((node, pos) => {
    if (node.type?.name === 'blockContainer') {
      if (pos >= range.anchor && pos + node.nodeSize <= range.head) {
        if (typeof node.attrs?.id === 'string') {
          coveredIds.push(node.attrs.id)
        }
        return false
      }
      if (pos + node.nodeSize <= range.anchor || pos >= range.head) {
        return false
      }
      return true
    }
    return true
  })

  return coveredIds.length === 1 ? coveredIds[0] : null
}

/**
 * 判断指定 blockId 当前是否包含在块级选区内。
 */
export function isBlockSelectedInEditor(editor: BlockSelectionEditor, blockId: string): boolean {
  if (!blockId) return false
  const range = readBlockSelectionRange(editor)
  const state = getPmState(editor)
  if (!range || !state) return false
  try {
    const info = getNodeById(blockId, state.doc as never)
    if (!info) return false
    const start = info.posBeforeNode
    const end = start + info.node.nodeSize
    return start >= range.anchor && end <= range.head
  } catch {
    return false
  }
}

function createBlockSelection(doc: LooseNode, anchor: number, head: number): unknown {
  try {
    const resolvedAnchor = doc.resolve(anchor)
    const resolvedHead = doc.resolve(head)
    if (resolvedAnchor.depth === 1 && resolvedHead.depth === 1) {
      const sel = Selection.fromJSON(doc as never, {
        type: 'multiple-node',
        anchor,
        head
      } as never) as unknown as { nodes?: unknown[] }
      if (Array.isArray(sel.nodes) && sel.nodes.length > 0) {
        return sel
      }
    }
  } catch {
    // 回退边界 TextSelection
  }
  return TextSelection.create(doc as never, anchor, head)
}

/**
 * 选中指定 blockId 对应的整个块容器。
 */
export function selectSingleBlockById(
  editor: BlockSelectionEditor,
  blockId: string,
  options?: { scrollIntoView?: boolean }
): boolean {
  if (!blockId) return false
  if (readSingleSelectedBlockId(editor) === blockId) {
    focusViewIfMounted(editor)
    return true
  }
  const state = getPmState(editor)
  if (!state) return false
  try {
    const info = getNodeById(blockId, state.doc as never)
    if (!info) return false
    const anchor = info.posBeforeNode
    const head = anchor + info.node.nodeSize
    const sel = createBlockSelection(state.doc, anchor, head)
    const view = getPmView(editor)
    if (view && typeof view.dispatch === 'function') {
      // 先聚焦再派发选区：PM 仅在 view.hasFocus() 时把选区同步进 DOM，
      // 先 dispatch 再 focus 可能触发 focus handler 从旧 DOM 选区反向覆写 state。
      focusViewIfMounted(editor)
      const tr = view.state.tr.setSelection(sel)
      if (options?.scrollIntoView === true) {
        tr.scrollIntoView()
      }
      view.dispatch(tr)
    } else {
      const transact = (editor as { transact?: (fn: (tr: unknown) => void) => void }).transact
      transact?.((tr) => {
        const typedTr = tr as LooseTransaction
        typedTr.setSelection(sel)
      })
    }
    return true
  } catch {
    return false
  }
}

/**
 * 删除指定 blockId 对应的整个块容器（单次可撤销事务；若为文档唯一顶层块则替换为空段落）。
 */
export function deleteSelectedBlockById(
  editor: BlockSelectionEditor,
  blockId: string,
  options?: { focus?: boolean }
): boolean {
  if (!blockId) return false
  const state = getPmState(editor)
  if (!state) return false
  try {
    const info = getNodeById(blockId, state.doc as never)
    if (!info) return false
    const start = info.posBeforeNode
    const end = start + info.node.nodeSize
    const topChildCount = state.doc.firstChild?.childCount ?? 0
    const isSoleTopLevelBlock = start === 1 && topChildCount <= 1

    const applyDelete = (tr: LooseTransaction): void => {
      if (isSoleTopLevelBlock) {
        const schema = (
          editor as {
            pmSchema: {
              nodes: Record<string, { create: (attrs?: unknown, content?: unknown) => unknown }>
            }
          }
        ).pmSchema
        const emptyParagraph = schema.nodes.paragraph.create()
        const emptyContainer = schema.nodes.blockContainer.create(
          { id: generateBnBlockId() },
          emptyParagraph
        )
        tr.replaceWith(start, end, emptyContainer)
        const caretPos = Math.min(start + 2, tr.doc.content.size)
        tr.setSelection(TextSelection.create(tr.doc as never, caretPos))
      } else {
        tr.delete(start, end)
        const targetPos = Math.min(start, tr.doc.content.size)
        const sel = Selection.near(tr.doc.resolve(targetPos) as never, start > 1 ? -1 : 1)
        tr.setSelection(sel)
      }
      tr.scrollIntoView()
    }

    const view = getPmView(editor)
    if (view && typeof view.dispatch === 'function') {
      const tr = view.state.tr
      applyDelete(tr)
      view.dispatch(tr)
      if (options?.focus !== false) {
        focusViewIfMounted(editor)
      }
    } else {
      const transact = (editor as { transact?: (fn: (tr: unknown) => void) => void }).transact
      transact?.((tr) => {
        applyDelete(tr as LooseTransaction)
      })
    }
    return true
  } catch {
    return false
  }
}

/**
 * 清除当前块选区，将光标收敛到邻近合法位置。
 */
export function clearBlockSelection(editor: BlockSelectionEditor, blockId: string): boolean {
  const state = getPmState(editor)
  if (!state) return false
  try {
    const info = getNodeById(blockId, state.doc as never)
    const fallbackPos = info
      ? Math.min(info.posBeforeNode + info.node.nodeSize, state.doc.content.size)
      : Math.min(1, state.doc.content.size)
    const resolved = state.doc.resolve(fallbackPos)
    const sel = Selection.near(resolved as never, 1)
    const view = getPmView(editor)
    if (view && typeof view.dispatch === 'function') {
      const tr = view.state.tr.setSelection(sel)
      view.dispatch(tr)
      focusViewIfMounted(editor)
    } else {
      const transact = (editor as { transact?: (fn: (tr: unknown) => void) => void }).transact
      transact?.((tr) => {
        const typedTr = tr as LooseTransaction
        typedTr.setSelection(sel)
      })
    }
    return true
  } catch {
    return false
  }
}

/**
 * 在指定 blockId 之后插入一个空段落并把文本光标移入新段落首部（用于块级原子/预览块 Enter 换行）。
 */
export function insertParagraphAfterBlock(editor: BlockSelectionEditor, blockId: string): boolean {
  if (!blockId) return false
  try {
    const typedEditor = editor as {
      getBlock?: (id: string) => unknown
      insertBlocks?: (
        blocksToInsert: Array<{ type: string }>,
        referenceBlock: unknown,
        placement: 'before' | 'after'
      ) => unknown[]
      setTextCursorPosition?: (targetBlock: unknown, placement: 'start' | 'end') => void
    }
    const block = typedEditor.getBlock?.(blockId)
    if (!block || typeof typedEditor.insertBlocks !== 'function') return false
    const inserted = typedEditor.insertBlocks([{ type: 'paragraph' }], block, 'after')
    const newParagraph = Array.isArray(inserted) ? inserted[0] : undefined
    if (!newParagraph) return false
    typedEditor.setTextCursorPosition?.(newParagraph, 'start')
    focusViewIfMounted(editor)
    return true
  } catch {
    return false
  }
}

/**
 * 把选区从指定 blockId 移向紧邻的前一块（末尾）或后一块（开头）。
 * 基于 PM doc 边界解析，顶层块与嵌套块均适用；到达文档边缘时返回 false。
 */
export function moveCursorAdjacentToBlock(
  editor: BlockSelectionEditor,
  blockId: string,
  direction: 'prev' | 'next'
): boolean {
  if (!blockId) return false
  const state = getPmState(editor)
  const view = getPmView(editor)
  if (!state || !view || typeof view.dispatch !== 'function') return false
  try {
    const info = getNodeById(blockId, state.doc as never)
    if (!info) return false
    const start = info.posBeforeNode
    const end = start + info.node.nodeSize
    const targetPos = direction === 'prev' ? start : end
    if (direction === 'prev' && targetPos <= 1) return false
    if (direction === 'next' && targetPos >= state.doc.content.size) return false

    const resolved = state.doc.resolve(targetPos)
    const sel = Selection.near(resolved as never, direction === 'prev' ? -1 : 1) as unknown as {
      from?: number
      to?: number
    }
    const selFrom = typeof sel.from === 'number' ? sel.from : -1
    const selTo = typeof sel.to === 'number' ? sel.to : -1
    // Selection.near 在方向无合法落点时会反向折回当前块内部，需校验落点确实在目标块之外
    if (direction === 'prev' && selTo > start) return false
    if (direction === 'next' && selFrom < end) return false

    focusViewIfMounted(editor)
    const tr = view.state.tr.setSelection(sel).scrollIntoView()
    view.dispatch(tr)
    return true
  } catch {
    return false
  }
}
