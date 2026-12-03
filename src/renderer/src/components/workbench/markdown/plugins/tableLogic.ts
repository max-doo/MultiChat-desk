/**
 * 表格交互纯逻辑层 —— BN 原生 tableHandles 交互复刻的决策辅助（headless 可测）。
 *
 * 语义：
 * - 行列增删/移动/列宽全部由 @blocknote/core 的 TableHandles 扩展 +
 *   prosemirror-tables 原生 columnResizing 承担（PM 事务 → 入 undo history、
 *   同步链 diff 序列化）；本层只承载「原生命令覆盖不了」的决策：
 * - 末行/末列删除降级：prosemirror-tables 的 deleteRow/deleteColumn 删到最后一
 *   行列时删除的是裸 table 节点，在 BN 里会留下违反 schema 的空 blockContainer
 *   ——菜单侧按形状预判，末行/末列删除降级为删整块（editor.removeBlocks）；
 * - 拖拽批量加行/列的目标计数：BN 默认 ExtendButton 的算术（借思想不搬代码，
 *   按 min-width/height 单元换算、四舍五入、并以裁剪空行列后的最小计数为下界）。
 */

/** 表格形状；行数为 content.rows 全长（含表头行），行列为 0 表示非法输入 */
export interface TableShape {
  rows: number
  cols: number
  /** 表头行数（GFM 导入恒为 1；缺省按 0 处理） */
  headerRows?: number
  /** 表头列数（GFM 无此语义，恒为 0；缺省按 0 处理） */
  headerCols?: number
}

/**
 * 末行/末列删除降级判定：删除后表格不再有数据行/列时返回 true——
 * 菜单应改用删整块（removeBlocks），不能走 prosemirror-tables 删行列命令。
 *
 * 依据有二：行/列删空会留下违反 schema 的空 blockContainer；而 GFM 表格删掉
 * 最后一个数据行后只剩表头，语义上等同空表（用户也难以察觉与挽回），同样降级。
 * 注意 rows 是 content.rows 全长（含表头行），因此「删完无数据行」的临界是
 * rows - 1 <= headerRows，而不是 rows <= 1。
 */
export function shouldDeleteWholeTable(shape: TableShape, orientation: 'row' | 'column'): boolean {
  const headerRows = shape.headerRows ?? 0
  const headerCols = shape.headerCols ?? 0
  if (orientation === 'row' && shape.rows - 1 <= headerRows) return true
  if (orientation === 'column' && shape.cols - 1 <= headerCols) return true
  return false
}

/**
 * 拖拽批量扩展的目标计数（行数或列数）。
 *
 * 语义（对齐 BN 默认 ExtendButton）：
 * - deltaPx 为拖拽位移（px，可为负——负向拖回拽会裁掉尾部空行/列）；
 * - unitPx 为单元格单元的像素尺寸（行用 EMPTY_CELL_HEIGHT=31，列用 EMPTY_CELL_WIDTH=120）；
 * - 目标计数 = originalCount + round(deltaPx / unitPx)；
 * - 下界为 croppedCount（裁剪空行/列后的最小计数）且至少为 1：
 *   拖回拽最多裁掉尾部空行列，不会删除有内容的行列。
 */
export function computeExtendTargetCount(options: {
  deltaPx: number
  unitPx: number
  originalCount: number
  croppedCount: number
}): number {
  const target = options.originalCount + Math.round(options.deltaPx / options.unitPx)
  const floor = Math.max(1, options.croppedCount)
  return Math.max(target, floor)
}

/**
 * 拖拽扩展在一次 mousemove 中是否应触发更新。
 * BN 语义：目标计数必须达到裁剪后计数（再低就是裁剪空白，无新增意义）
 * 且与当前计数不同（去抖动），且大于 0。
 */
export function shouldApplyExtendTarget(target: number, currentCount: number, croppedCount: number): boolean {
  return target > 0 && target >= croppedCount && target !== currentCount
}

// —————————————————————————————— 表格块内容读取 ——————————————————————————————

/** BN table 块 content 的最小结构类型（JSON 形态，blockContent 断言用） */
export interface BnTableContentLike {
  type: 'tableContent'
  rows: { cells: unknown[] }[]
}

/** 从 BN table 块 JSON 读形状（非表格/缺失时 null）；rows 含表头行 */
export function readTableShape(block: unknown): TableShape | null {
  if (!block || typeof block !== 'object') return null
  const content = (block as { content?: unknown }).content
  if (!content || typeof content !== 'object') return null
  const rows = (content as { rows?: unknown }).rows
  if (!Array.isArray(rows) || rows.length === 0) return null
  const firstRow = rows[0] as { cells?: unknown } | null
  const cols = firstRow && Array.isArray(firstRow.cells) ? firstRow.cells.length : 0
  if (cols === 0) return null
  const headerRows = (content as { headerRows?: unknown }).headerRows
  const headerCols = (content as { headerCols?: unknown }).headerCols
  return {
    rows: rows.length,
    cols,
    headerRows: typeof headerRows === 'number' ? headerRows : undefined,
    headerCols: typeof headerCols === 'number' ? headerCols : undefined
  }
}

