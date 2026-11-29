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
  nodeAt(pos: number): PmNodeLike | null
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
 * 把指定列的绝对宽度写入该列所有行的 cell colwidth（一次事务）。
 *
 * 实证依据（prosemirror-tables 1.8.5 源码裁定）：TableMap 的 canonical colwidth
 * 计数要求一列在各行的宽度一致（行数计数未满视为 badWidths），tableEditing 的
 * appendTransaction fixTables 会把少数派 colwidth 归一回 canonical——单行写必然
 * 触发跨行归一竞态。因此必须仿 prosemirror-tables 自带 updateColumnWidth：
 * 同一事务对整列（跳过 rowspan 延续格）写同一宽度，canonical 无冲突即不归一。
 *
 * 位置算术实证：TableMap.map 的 pos 相对 table 内容起点计数（首 cell 为 1），
 * 文档绝对位置 = tablePos + pos + 1——与 prosemirror-tables 内部 start+pos 算术
 * 自洽（start(-1) 恰为 tablePos+1）。
 *
 * 返回是否实际派发（不在表格内/列不存在/宽度已相等时 false）。
 */
export function setTableColumnWidth(editor: BlockNoteEditor, columnIndex: number, width: number): boolean {
  const state = readState(editor)
  const ctx = findTableContext(state)
  if (!ctx) return false
  return setTableColumnWidthAt(editor, ctx.tablePos, columnIndex, width)
}

/**
 * 按 tablePos 直写列宽（不依赖选区）——列宽拖拽落点写入路径：拖拽不移动光标，
 * 需要绕开 findTableContext 的选区推导。其余语义与 setTableColumnWidth 一致。
 */
export function setTableColumnWidthAt(
  editor: BlockNoteEditor,
  tablePos: number,
  columnIndex: number,
  width: number
): boolean {
  const state = readState(editor)
  const tableNode = state.doc.nodeAt(tablePos) as PmNodeLike | null
  if (!tableNode || tableNode.type.name !== 'table') return false
  const map = TableMap.get(tableNode as never)
  if (columnIndex < 0 || columnIndex >= map.width) return false
  const clamped = Math.max(MIN_COLUMN_WIDTH, width)

  const tr = state.tr
  let touched = false
  for (let row = 0; row < map.height; row++) {
    const mapIndex = row * map.width + columnIndex
    // rowspan 延续格：map 位置与上一行相同 → 该列宽由起始格携带，跳过
    if (row > 0 && map.map[mapIndex] === map.map[mapIndex - map.width]) continue
    const relPos = map.map[mapIndex]
    const cell = tableNode.nodeAt(relPos)
    if (!cell) continue
    const colspan = typeof cell.attrs.colspan === 'number' ? (cell.attrs.colspan as number) : 1
    const existing = Array.isArray(cell.attrs.colwidth) ? (cell.attrs.colwidth as (number | null)[]) : null
    const colStart = map.colCount(relPos)
    const index = colspan === 1 ? 0 : columnIndex - colStart
    if (index < 0 || index >= colspan) continue
    if (existing && existing[index] === clamped) continue
    const next: (number | null)[] = existing ? existing.slice() : Array(colspan).fill(0)
    next[index] = clamped
    tr.setNodeMarkup(tablePos + relPos + 1, undefined, { ...cell.attrs, colwidth: next })
    touched = true
  }
  if (!touched) return false
  readView(editor).dispatch(tr as never)
  return true
}

/**
 * 按 delta 调整列宽：读当前列宽（首行 cell，缺省按 MIN_COLUMN_WIDTH）加 delta 后
 * 走 setTableColumnWidth 全列写入。
 */
export function resizeTableColumn(editor: BlockNoteEditor, columnIndex: number, widthDelta: number): boolean {
  const current = readColumnWidths(editor)
  if (!current) return false
  const base = current[columnIndex] ?? MIN_COLUMN_WIDTH
  return setTableColumnWidth(editor, columnIndex, base + widthDelta)
}

/** 当前列宽读数（第一行 cell colwidth 摊平；undefined 列按 null 读） */
export function readColumnWidths(editor: BlockNoteEditor): (number | null)[] | null {
  const state = readState(editor)
  const ctx = findTableContext(state)
  if (!ctx) return null
  return readColumnWidthsAt(state, ctx.tablePos)
}

/** 按 tablePos 直读列宽（不依赖选区）——拖拽路径与 resizeTableColumn 共用 */
export function readColumnWidthsAt(state: PmStateLike, tablePos: number): (number | null)[] | null {
  const tableNode = state.doc.nodeAt(tablePos) as PmNodeLike | null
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
