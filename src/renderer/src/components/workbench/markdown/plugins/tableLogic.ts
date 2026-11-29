/**
 * 表格交互纯逻辑层（PM 最小结构类型 + prosemirror-tables，headless 可测）—— w2_ser 第三阶段。
 *
 * 设计依据（实证，见交付报告）：
 * - BN table schema 与 prosemirror-tables 兼容：table/tableRow/tableCell+tableHeader
 *   各带 tableRole，cell attrs 含 colspan/rowspan/colwidth——行列命令直接可用；
 * - deleteRow/deleteColumn/deleteTable 的整表删除形态会把 table 容器删成空 blockContainer
 *   （schema 不允许空容器，PM 拒绝）——降级为删除整个 blockContainer（BN removeBlocks 等价）；
 * - 列宽写 cell colwidth attr（BN columnWidths 的存储真相）；不回写 markdown 的保证
 *   由同步链 diff 归一承担（bnTableToIr 不输出列宽、序列化无列宽语义——见报告裁决）。
 */
import type { BlockNoteEditor } from '@blocknote/core'
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  TableMap
} from '@tiptap/pm/tables'

// —————————————————————————————— PM 最小结构类型 ——————————————————————————————

interface PmNodeLike {
  type: { name: string }
  attrs: Record<string, unknown>
  nodeSize: number
  content: { size: number }
  descendants(cb: (node: PmNodeLike, pos: number) => boolean | void): void
}

interface PmDocLike extends PmNodeLike {
  resolve(pos: number): {
    depth: number
    node(depth: number): PmNodeLike
    before(depth: number): number
  }
}

interface PmTransactionLike {
  delete(from: number, to: number): PmTransactionLike
  setNodeMarkup(pos: number, type?: unknown, attrs?: Record<string, unknown>): PmTransactionLike
  doc: PmDocLike
}

interface PmStateLike {
  doc: PmDocLike
  selection: {
    $from: {
      depth: number
      node(depth: number): PmNodeLike
      before(depth: number): number
    }
  }
  tr: PmTransactionLike
}

interface PmViewLike {
  state: PmStateLike
  dispatch(tr: unknown): void
  editable?: boolean
}

function readView(editor: BlockNoteEditor): PmViewLike {
  return (editor._tiptapEditor as unknown as { view: PmViewLike }).view
}

function readState(editor: BlockNoteEditor): PmStateLike {
  return (editor._tiptapEditor as unknown as { state: PmStateLike }).state
}

// —————————————————————————————— 表格定位 ——————————————————————————————

/** 选区锚点所在的表格上下文；不在表格内时 null */
export interface TableContext {
  /** table 节点在文档中的位置 */
  tablePos: number
  /** table 所属的 blockContainer 位置（删除整表用） */
  containerPos: number
  /** 光标所在单元格（tableCell/tableHeader）的位置 */
  cellPos: number
}

/**
 * 沿选区锚点的 depth 链向上找 table/tableCell/blockContainer。
 * BN 结构：blockContainer > table > tableRow > tableCell > tableParagraph > inline。
 */
export function findTableContext(state: PmStateLike): TableContext | null {
  const $from = state.selection.$from
  let tablePos = -1
  let cellPos = -1
  let containerPos = -1
  for (let depth = $from.depth; depth >= 0; depth--) {
    const name = $from.node(depth).type.name
    if (cellPos < 0 && (name === 'tableCell' || name === 'tableHeader')) {
      cellPos = $from.before(depth)
      continue
    }
    if (tablePos < 0 && name === 'table') {
      tablePos = $from.before(depth)
      continue
    }
    if (tablePos >= 0 && name === 'blockContainer') {
      containerPos = $from.before(depth)
      break
    }
  }
  if (tablePos < 0 || cellPos < 0) return null
  return { tablePos, cellPos, containerPos }
}

/** 表格块是否只有一个单元格（删除行/列时是否应降级为删整表） */
export function isSingleCellTable(state: PmStateLike, tablePos: number): boolean {
  const tableNode = state.doc.nodeAt(tablePos) as PmNodeLike | null
  if (!tableNode || tableNode.type.name !== 'table') return false
  let rows = 0
  let cellsInFirstRow = 0
  tableNode.descendants((node) => {
    if (node.type.name === 'tableRow') {
      rows += 1
      return true
    }
    if (rows === 1 && (node.type.name === 'tableCell' || node.type.name === 'tableHeader')) {
      cellsInFirstRow += 1
    }
    return false
  })
  return rows === 1 && cellsInFirstRow === 1
}

// —————————————————————————————— 行列操作 ——————————————————————————————

type TableCommand = (state: unknown, dispatch?: (tr: unknown) => void) => boolean

function runTableCommand(editor: BlockNoteEditor, command: TableCommand): boolean {
  const view = readView(editor)
  return command(view.state as never, (tr: unknown) => view.dispatch(tr as never))
}

/** 删除整个表格块（blockContainer 级，避开空容器 schema 违反） */
function removeTableBlock(editor: BlockNoteEditor, containerPos: number): boolean {
  const state = readState(editor)
  const container = state.doc.nodeAt(containerPos) as PmNodeLike | null
  if (!container || container.type.name !== 'blockContainer') return false
  const tr = state.tr.delete(containerPos, containerPos + container.nodeSize)
  readView(editor).dispatch(tr as never)
  return true
}

export type TableRowAction = 'insertBefore' | 'insertAfter' | 'delete'
export type TableColumnAction = 'insertBefore' | 'insertAfter' | 'delete'
export type TableAction =
  | { type: 'row'; action: TableRowAction }
  | { type: 'column'; action: TableColumnAction }
  | { type: 'deleteTable' }

/**
 * 执行表格行列操作（当前选区所在表格）。
 * 语义对照原版 WorkbenchTableActionMenuPlugin：
 * - 插行/插列/删行/删列经 prosemirror-tables 命令（新版为空单元格，表头形态跟随）；
 * - 删除唯一行/唯一列/整表 → 整个表格块移除（对齐原版 deleteTable 删整个 tableNode）。
 * 不在表格内时 no-op 返回 false。
 */
export function applyTableAction(editor: BlockNoteEditor, action: TableAction): boolean {
  const state = readState(editor)
  const ctx = findTableContext(state)
  if (!ctx) return false

  if (action.type === 'deleteTable') {
    if (ctx.containerPos < 0) return false
    return removeTableBlock(editor, ctx.containerPos)
  }

  const singleCell = isSingleCellTable(state, ctx.tablePos)

  if (action.type === 'row') {
    if (action.action === 'delete') {
      if (singleCell || tableRowCount(state, ctx.tablePos) === 1) {
        // 删除唯一行 = 删除整表（原版 deleteTable 语义；PM 不允许空表）
        return ctx.containerPos >= 0 ? removeTableBlock(editor, ctx.containerPos) : false
      }
      return runTableCommand(editor, deleteRow as never)
    }
    return runTableCommand(editor, (action.action === 'insertBefore' ? addRowBefore : addRowAfter) as never)
  }

  if (action.type === 'column') {
    if (action.action === 'delete') {
      if (singleCell || tableColumnCount(state, ctx.tablePos) === 1) {
        return ctx.containerPos >= 0 ? removeTableBlock(editor, ctx.containerPos) : false
      }
      return runTableCommand(editor, deleteColumn as never)
    }
    return runTableCommand(editor, (action.action === 'insertBefore' ? addColumnBefore : addColumnAfter) as never)
  }

  return false
}

function tableRowCount(state: PmStateLike, tablePos: number): number {
  const tableNode = state.doc.nodeAt(tablePos) as PmNodeLike | null
  if (!tableNode) return 0
  let rows = 0
  tableNode.descendants((node) => {
    if (node.type.name === 'tableRow') {
      rows += 1
      return false
    }
    return true
  })
  return rows
}

function tableColumnCount(state: PmStateLike, tablePos: number): number {
  const tableNode = state.doc.nodeAt(tablePos) as PmNodeLike | null
  if (!tableNode) return 0
  try {
    return TableMap.get(tableNode as never).width
  } catch {
    return 0
  }
}

// —————————————————————————————— 列宽（视觉态，不回写 markdown） ——————————————————————————————

export const MIN_COLUMN_WIDTH = 92

/**
 * 调整列宽：写第一行各 cell 的 colwidth attr（BN columnWidths 的存储真相）。
 * 只改指定列，其余列原样保留；最小宽度 MIN_COLUMN_WIDTH（对齐原版）。
 * 返回是否实际派发（不在表格内/无第一行时 false）。
 */
export function resizeTableColumn(editor: BlockNoteEditor, columnIndex: number, widthDelta: number): boolean {
  const state = readState(editor)
  const ctx = findTableContext(state)
  if (!ctx) return false
  const tableNode = state.doc.nodeAt(ctx.tablePos) as PmNodeLike | null
  if (!tableNode || tableNode.type.name !== 'table') return false
  const map = TableMap.get(tableNode as never)
  if (columnIndex < 0 || columnIndex >= map.width) return false

  // 第一行各 cell 的 colwidth 即列宽源（BN nodeToBlock 实证：只读第一行）
  // 注意：node.descendants 的 pos 是**节点内相对位置**（prosemirror-model 实证），
  // 文档绝对位置 = tablePos + 相对位置（prosemirror-tables 的 TableMap 同口径）。
  const firstRowCells: { pos: number; node: PmNodeLike }[] = []
  let insideFirstRow = false
  tableNode.descendants((node, pos) => {
    if (!insideFirstRow && node.type.name === 'tableRow') {
      insideFirstRow = true
      return true
    }
    if (insideFirstRow && (node.type.name === 'tableCell' || node.type.name === 'tableHeader')) {
      firstRowCells.push({ pos: ctx.tablePos + pos, node })
      return false
    }
    return insideFirstRow
  })

  if (firstRowCells.length === 0) return false
  // 列索引 → 第一行 cell 序号：无合并单元格时 1:1；有合并时按 colspan 累加映射
  let targetCell: { pos: number; node: PmNodeLike } | null = null
  let colCursor = 0
  for (const cell of firstRowCells) {
    const colspan = typeof cell.node.attrs.colspan === 'number' ? (cell.node.attrs.colspan as number) : 1
    if (columnIndex >= colCursor && columnIndex < colCursor + colspan) {
      targetCell = cell
      break
    }
    colCursor += colspan
  }
  if (!targetCell) return false

  const colspan = typeof targetCell.node.attrs.colspan === 'number' ? (targetCell.node.attrs.colspan as number) : 1
  const current = Array.isArray(targetCell.node.attrs.colwidth)
    ? (targetCell.node.attrs.colwidth as (number | null)[])
    : Array(colspan).fill(null)
  const widths: (number | null)[] = []
  for (let i = 0; i < colspan; i++) {
    widths.push(current[i] ?? null)
  }
  const localIndex = Math.max(0, columnIndex - colCursor)
  const baseWidth = widths[localIndex] ?? MIN_COLUMN_WIDTH
  widths[localIndex] = Math.max(MIN_COLUMN_WIDTH, baseWidth + widthDelta)

  const tr = state.tr.setNodeMarkup(targetCell.pos, undefined, {
    ...targetCell.node.attrs,
    colwidth: widths
  })
  readView(editor).dispatch(tr as never)
  return true
}

/** 当前列宽读数（第一行 cell colwidth 摊平；undefined 列按 null 读） */
export function readColumnWidths(editor: BlockNoteEditor): (number | null)[] | null {
  const state = readState(editor)
  const ctx = findTableContext(state)
  if (!ctx) return null
  const tableNode = state.doc.nodeAt(ctx.tablePos) as PmNodeLike | null
  if (!tableNode) return null
  const widths: (number | null)[] = []
  let insideFirstRow = false
  let done = false
  tableNode.descendants((node) => {
    if (done) return false
    if (!insideFirstRow && node.type.name === 'tableRow') {
      insideFirstRow = true
      return true
    }
    if (insideFirstRow) {
      if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') {
        const colspan = typeof node.attrs.colspan === 'number' ? (node.attrs.colspan as number) : 1
        const colwidth = Array.isArray(node.attrs.colwidth) ? (node.attrs.colwidth as (number | null)[]) : []
        for (let i = 0; i < colspan; i++) {
          widths.push(colwidth[i] ?? null)
        }
        return false
      }
      if (node.type.name === 'tableRow') {
        done = true
        return false
      }
    }
    return insideFirstRow
  })
  return widths
}

// —————————————————————————————— 光标位置判定（操作按钮显隐用） ——————————————————————————————

/**
 * 光标（非选区）是否在某表格单元格内，返回单元格信息。
 * 对应原版 $getTableCellNodeFromLexicalNode 的显隐判据。
 */
export function caretInTableCell(editor: BlockNoteEditor): { tablePos: number; cellPos: number; containerPos: number } | null {
  const state = readState(editor)
  return findTableContext(state)
}

// —————————————————————————————— 表格内禁用块拖拽 ——————————————————————————————

/**
 * BN 侧菜单的拖拽手柄按块容器悬停显示——表格内单元格无 blockContainer，
 * 天然不出现「内部块」拖拽手柄（对齐原版「表格内禁用块拖拽」的内层语义）。
 * 表格块自身（顶层块）的拖拽手柄语义偏差与裁定见交付报告。
 * 本函数是文档性占位：返回「目标 DOM 是否处于表格内」供装配层/CDP 诊断断言。
 */
export function isDomInTable(target: Element | null): boolean {
  if (!target) return false
  return Boolean(target.closest?.('[data-content-type="table"]'))
}
