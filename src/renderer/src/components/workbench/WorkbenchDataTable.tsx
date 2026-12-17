import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { TableVirtuoso } from 'react-virtuoso'
import {
  buildSelectionMarkdown,
  buildMergeCoverIndex,
  expandRangeForMerges,
  extractRangeGrid,
  gridToTsv,
  normalizeCellRange,
  type CellPoint,
  type CellRange,
  type MergeRangeLike
} from '../../utils/workbenchTableSelection'
import { parseTsvClipboard, tsvToBatchEdits } from '../../utils/tsvPaste'
import { useWorkbenchSelectionAi, WORKBENCH_SELECTION_AI_ACTIONS } from './useWorkbenchSelectionAi'
import WorkbenchGridEditMenu, { type GridEditMenuItem } from './WorkbenchGridEditMenu'
import type { WorkbenchAiAction } from '../../store/workbenchStore'
import Modal from '../ui/Modal'

/** 网格可发起的结构操作（引擎 StructuralOp 的 UI 子集，结构化兼容直传 worker） */
export type GridStructuralOp =
  | { kind: 'insert-rows' | 'remove-rows' | 'insert-cols' | 'remove-cols'; index: number; count: number }
  | { kind: 'merge-cells' | 'unmerge-cells'; range: { startRow: number; endRow: number; startColumn: number; endColumn: number } }
  | { kind: 'set-row-size' | 'set-col-size'; start: number; end: number; size: number | null }

/** 结构操作权限位（sheet 未受保护时全 true，受保护按 sheetProtection 解析） */
export interface GridStructurePerms {
  insertRows: boolean
  insertCols: boolean
  deleteRows: boolean
  deleteCols: boolean
  formatRows: boolean
  formatCols: boolean
  formatCells: boolean
}

/** 选区合并态快照（工具栏/命令面板的置灰依据）；null = 当前没有选区 */
export interface GridSelectionInfo {
  hasSelection: boolean
  canMerge: boolean
  canUnmerge: boolean
  /** 活动单元格（选区锚点，0 基）：名称框/编辑栏的显示目标 */
  anchor: { r: number; c: number }
  rowSpan: { start: number; end: number }
  colSpan: { start: number; end: number }
}

/** 工具栏/宿主可用的命令式网格操作（编辑模式外的编辑类调用为空操作） */
export interface WorkbenchDataTableHandle {
  copySelection: () => void
  pasteClipboard: () => void
  clearSelection: () => void
  mergeSelection: () => void
  unmergeSelection: () => void
  insertRowsAbove: () => void
  insertRowsBelow: () => void
  removeRows: () => void
  insertColsLeft: () => void
  insertColsRight: () => void
  removeCols: () => void
  openRowSizeModal: () => void
  openColSizeModal: () => void
}

// 行 × 列 ≤ 5000 走全量 table 渲染（合并单元格视觉正确）；
// 超过后用 TableVirtuoso 虚拟滚动并忽略合并（合并结构与虚拟行高模型冲突，已声明的取舍）。
const SMALL_TABLE_CELL_LIMIT = 5000
const COL_WIDTH_MIN = 60
const COL_WIDTH_MAX = 320
// 列宽采样行数：只扫前几行，避免万行大表加载后又一次全量遍历
const COL_WIDTH_SAMPLE_ROWS = 200
const ROW_NUMBER_WIDTH = 46
// 拖选到视口边缘的自动滚动：边距带宽与最大帧速度（px/帧）
const EDGE_SCROLL_MARGIN = 28
const EDGE_SCROLL_MAX_SPEED = 14

export type TableMergeRange = MergeRangeLike

export interface WorkbenchDataTableProps {
  /** 矩形化后的二维文本；全部行都是数据行，首行没有特殊表头地位（Excel 语义） */
  rows: string[][]
  colCount: number
  /** 外层表面权威：阅读画布只由 reader-dark 驱动，应用编辑界面只由 dark 驱动。 */
  surface?: 'app' | 'reader'
  /** 合并区域（仅小表全量渲染生效；大表虚拟滚动忽略合并） */
  merges?: TableMergeRange[]
  /**
   * 选区状态复位键：内容整体替换（如 xlsx 切 sheet）时选区坐标已失效，
   * 传变化的 key（如 sheet index）让选区与气泡状态清空。
   */
  resetKey?: string | number
  /**
   * 编辑模式（xlsx 编辑表面）：双击/F2 进入单元格编辑态，Enter/失焦提交、Esc 取消、
   * Tab 提交并右移到下一个可编辑格；选中后直接键入字符进入覆盖编辑（Excel 语义）。
   * 锁定格（公式/错误值/保护/合并覆盖）拒绝进入编辑态。
   * 未传时表格保持纯只读预览（CSV 等消费方零行为变化）。
   */
  editing?: {
    /** 类型化元数据（"r:c" → meta）：锁定/公式/日期判定与编辑初始值 */
    cellMeta?: Record<
      string,
      {
        v?: string | number | boolean
        f?: boolean
        err?: boolean
        locked?: boolean
        covered?: boolean
        date?: boolean
        /** v3 样式回显（worker typedSheet 叠加终态）：网格行内反射 */
        style?: {
          bold?: boolean
          italic?: boolean
          underline?: boolean
          fontSize?: number
          fontColor?: string
          fillColor?: string
          formatCode?: string
        }
      }
    >
    /** 提交编辑：返回 null 表示被拒绝（锁定），否则为最新显示串 */
    onCommit: (r: number, c: number, text: string) => Promise<{ display: string } | null>
    /** 编辑落账后更新本地 rows（容器注入，保证数据模型一致性） */
    onDisplayUpdate: (r: number, c: number, display: string) => void
    /** 结构操作权限位（菜单置灰依据）；缺省视为全允许 */
    structurePerms?: GridStructurePerms
    /** 文件行高（磅，稀疏 0 基行号）与列宽（字符宽，稀疏 0 基列号） */
    rowHeights?: Record<string, number>
    colWidths?: Record<string, number>
    /** 结构操作提交（行列插入删除/合并/尺寸）：ok=false 时 error 为用户可读原因 */
    onStructuralOp?: (ops: GridStructuralOp[]) => Promise<{ ok: boolean; error?: string }>
    /** 批量值写入（粘贴/清空共用通道）：返回 null 表示通道不可用 */
    onBatchEdit?: (
      edits: { r: number; c: number; text: string }[]
    ) => Promise<{ ok: boolean; applied?: number; skipped?: number; error?: string } | null>
    /**
     * 支持的结构操作白名单（格式能力而非权限）：未列出种类的菜单项与热区整体隐藏。
     * 缺省视为全支持（xlsx 既有行为）；CSV 这类无合并/尺寸语义的格式用白名单裁剪界面，
     * 避免把永远不可用的菜单项呈给用户。
     */
    structuralKinds?: GridStructuralOp['kind'][]
  }
  /** 选区合并态变化上报（xlsx 工具栏置灰依据；null = 选区清空）。浅比较由消费方负责 */
  onSelectionInfoChange?: (info: GridSelectionInfo | null) => void
  /** 面板焦点态：多 xlsx/网格面板并存时键盘通道闸口，缺省 true */
  isActive?: boolean
}

function editingCellKey(r: number, c: number): string {
  return `${r}:${c}`
}

/** v3 样式回显 → 单元格行内样式：pt 近似 px 换算（Excel 11pt ≈ 网格 14-15px 体感），
 *  不做 DPI 精确换算（预览近似已够用，落盘真值在文件里） */
function cellInlineStyleOf(
  style:
    | {
        bold?: boolean
        italic?: boolean
        underline?: boolean
        fontSize?: number
        fontColor?: string
        fillColor?: string
      }
    | undefined
): React.CSSProperties | undefined {
  if (!style) return undefined
  const out: React.CSSProperties = {}
  let has = false
  if (style.bold) {
    out.fontWeight = 600
    has = true
  }
  if (style.italic) {
    out.fontStyle = 'italic'
    has = true
  }
  if (style.underline) {
    out.textDecoration = 'underline'
    has = true
  }
  if (style.fontSize !== undefined) {
    out.fontSize = `${Math.max(9, Math.round(style.fontSize * 1.33))}px`
    has = true
  }
  if (style.fontColor !== undefined) {
    out.color = style.fontColor
    has = true
  }
  if (style.fillColor !== undefined) {
    out.backgroundColor = style.fillColor
    has = true
  }
  return has ? out : undefined
}

interface SelState {
  anchor: CellPoint
  focus: CellPoint
}

/** Excel 列字母：0→A, 25→Z, 26→AA */
export function columnLetter(index: number): string {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

/** CJK 字符按 2 宽、其余按 1 宽估算文本显示宽度，只用于列宽启发。 */
function estimateTextUnits(text: string): number {
  let units = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    // CJK 统一表意文字 + 假名 + 谚文 + 全角：按双宽估算
    units += code > 0x2e7f ? 2 : 1
  }
  return units
}

function estimateColumnWidths(rows: string[][], colCount: number): number[] {
  const widths: number[] = new Array(colCount).fill(0)
  const sampleCount = Math.min(rows.length, COL_WIDTH_SAMPLE_ROWS)
  for (let r = 0; r < sampleCount; r += 1) {
    const row = rows[r]
    for (let c = 0; c < colCount; c += 1) {
      const cell = row?.[c]
      if (!cell) continue
      // 多行文本按最长一行算
      const units = Math.max(...cell.split('\n').map(estimateTextUnits))
      if (units > widths[c]) widths[c] = units
    }
  }
  return widths.map((units) => {
    if (units === 0) return COL_WIDTH_MIN
    // 单元 7px（14px 字号的拉丁字符宽近似）+ px-2 双侧内边距与边框余量
    return Math.min(COL_WIDTH_MAX, Math.max(COL_WIDTH_MIN, units * 7 + 24))
  })
}

/** 合并单元格渲染跳过表：返回每个被覆盖格（非锚点）的 key 集合与锚点 span 映射。 */
function buildMergeRenderLookup(merges: TableMergeRange[]): {
  anchorSpans: Map<string, { colSpan: number; rowSpan: number }>
  covered: Set<string>
} {
  const anchorSpans = new Map<string, { colSpan: number; rowSpan: number }>()
  const covered = new Set<string>()
  for (const merge of merges) {
    const colSpan = Math.max(1, merge.e.c - merge.s.c + 1)
    const rowSpan = Math.max(1, merge.e.r - merge.s.r + 1)
    if (colSpan === 1 && rowSpan === 1) continue
    anchorSpans.set(`${merge.s.r}:${merge.s.c}`, { colSpan, rowSpan })
    for (let r = merge.s.r; r <= merge.e.r; r += 1) {
      for (let c = merge.s.c; c <= merge.e.c; c += 1) {
        if (r === merge.s.r && c === merge.s.c) continue
        covered.add(`${r}:${c}`)
      }
    }
  }
  return { anchorSpans, covered }
}

/** 截断或含换行的单元格需要悬浮 title 提示完整内容（多行文本视觉上是折叠的）。 */
function needsTitle(text: string): boolean {
  return text.length > 40 || text.includes('\n')
}

function parseCellKey(value: string | null): CellPoint | null {
  if (!value) return null
  const parts = value.split(':').map((part) => parseInt(part, 10))
  if (parts.length !== 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null
  return { r: parts[0], c: parts[1] }
}

/** 选区与合并区的关系判定（Excel 语义）：跨多格且与既有合并零相交才可合并；
 *  与任一合并区相交则可取消合并（解除所有相交合并）。 */
function computeMergeAction(
  state: SelState,
  rowCount: number,
  colCount: number,
  mergeList: TableMergeRange[]
): { base: CellRange; intersecting: TableMergeRange[]; canMerge: boolean; canUnmerge: boolean } {
  const base = normalizeCellRange(state.anchor, state.focus, rowCount, colCount)
  const intersecting = mergeList.filter(
    (m) => m.s.r <= base.maxR && m.e.r >= base.minR && m.s.c <= base.maxC && m.e.c >= base.minC
  )
  const spansMultiple = base.minR !== base.maxR || base.minC !== base.maxC
  return {
    base,
    intersecting,
    canMerge: spansMultiple && intersecting.length === 0,
    canUnmerge: intersecting.length > 0
  }
}

/** 复制写剪贴板：主进程桥优先（渲染层 navigator.clipboard 在窗口失焦/后台场景会被
 *  拒绝且静默，右键复制与 Ctrl+C 的已知坑）；桥不可用时回退标准 API。 */
async function writeClipboardText(text: string): Promise<void> {
  const bridge = (window as unknown as { api?: { writeClipboardText?: (t: string) => Promise<unknown> } }).api
    ?.writeClipboardText
  if (typeof bridge === 'function') {
    await bridge(text)
    return
  }
  await navigator.clipboard.writeText(text)
}

/**
 * 工作台表格数据预览的共享渲染器（xlsx/csv 同源），交互对齐 Excel 只读语义：
 * - chrome：列字母表头 + 行号 + 左上角全选格，全部 sticky 冻结；
 * - 选中：点选/拖选单元格矩形、行列头整行整列（可拖动横扫）、Shift+点击扩选、
 *   合并单元格触及即整体选中、拖到视口边缘自动滚动；
 * - 动作链：右键菜单统一承载（AI 动作发送选区为 Markdown 表格、表头自动捕获文件首行，
 *   复制为 TSV 可直接粘贴进 Excel；编辑模式下追加结构编辑操作）；Ctrl+C 直接复制当前选区。
 * 编辑模式下通过 ref 暴露命令式操作（WorkbenchDataTableHandle），供 xlsx 工具栏接线；
 * 只读模式（未传 editing）下复制仍可用，其余编辑类调用为空操作。
 * 容器本身撑满父级，外层需要 relative 定位供气泡锚定。
 */
const WorkbenchDataTable = forwardRef<WorkbenchDataTableHandle | null, WorkbenchDataTableProps>(
function WorkbenchDataTable(props, ref): JSX.Element {
  const {
    rows,
    colCount,
    merges,
    resetKey,
    editing,
    onSelectionInfoChange,
    isActive = true,
    surface = 'app'
  } = props
  const readerSurface = surface === 'reader'
  const contentRef = useRef<HTMLDivElement | null>(null)
  const scrollElRef = useRef<HTMLElement | null>(null)
  // 面板焦点闸口镜像：键盘 effect 注册期不变、闸口随 props 翻转而要求同步读取
  const isActiveRef = useRef(isActive)
  isActiveRef.current = isActive

  const [sel, setSel] = useState<SelState | null>(null)
  // 高频路径（rAF 拖动帧、captureOverride）必须同步读最新选区，不走异步 state
  const selRef = useRef<SelState | null>(null)
  const applySelection = useCallback((next: SelState | null) => {
    selRef.current = next
    setSel(next)
  }, [])

  // ---- 编辑态：同一时刻只有一个单元格在编辑 ----
  // 编辑器是网格内唯一持久的 <input>（统一捕获输入框模式，与主流 web 表格同构）：
  // 选中单元格时该输入框保持聚焦且不可见（捕获态），任何键入自然落入其中——中文 IME
  // 组合从首个按键起就有可编辑宿主，不存在"先聚焦 body 再切焦点"导致的拼音首字母
  // 落为裸英文的问题；翻转编辑态只是同元素换定位与样式，焦点零移动、组合零中断。
  // 覆盖语义因此免费获得：捕获态值恒为空，键入的第一个字符就是覆盖后的完整内容。
  const [editingCell, setEditingCell] = useState<{ r: number; c: number } | null>(null)
  const editingCellRef = useRef<{ r: number; c: number } | null>(null)
  editingCellRef.current = editingCell
  const gridInputRef = useRef<HTMLInputElement | null>(null)

  /** 复位捕获输入框为空捕获态（提交/取消/切 sheet 后必须调用，否则残留内容会污染下次键入） */
  const resetGridInput = useCallback(() => {
    const input = gridInputRef.current
    if (input) {
      input.value = ''
      input.setSelectionRange(0, 0)
    }
  }, [])

  // rows 高频读取用 ref，编辑提交回调不因 rows 引用变化而失效
  const rowsRef = useRef(rows)
  rowsRef.current = rows

  /** 结构操作能力白名单：缺省全支持（xlsx 语义不变），CSV 等格式裁剪后隐藏对应菜单/热区 */
  const supportsStructural = useCallback(
    (kind: GridStructuralOp['kind']): boolean => {
      if (!editing?.onStructuralOp) return false
      if (!editing.structuralKinds) return true
      return editing.structuralKinds.includes(kind)
    },
    [editing]
  )

  const isCellLocked = useCallback(
    (r: number, c: number): boolean => {
      if (!editing) return true
      const meta = editing.cellMeta?.[editingCellKey(r, c)]
      if (!meta) return false
      return meta.f === true || meta.err === true || meta.locked === true || meta.covered === true
    },
    [editing]
  )

  const cancelEditing = useCallback(() => {
    editingCellRef.current = null
    setEditingCell(null)
    resetGridInput()
  }, [resetGridInput])

  const commitEditing = useCallback(
    async (r: number, c: number, text: string, move?: 'right' | 'down') => {
      if (!editing) return
      cancelEditing()
      const result = await editing.onCommit(r, c, text)
      if (result) {
        editing.onDisplayUpdate(r, c, result.display)
      }
      if (move === 'right') {
        // Tab 语义：右移到下一个非锁定格；遇锁定格继续右移（同行内），行尾回车列
        let nc = c + 1
        while (nc < colCount && isCellLocked(r, nc)) nc += 1
        if (nc < colCount) {
          applySelection({ anchor: { r, c: nc }, focus: { r, c: nc } })
        }
      } else if (move === 'down') {
        // Enter 语义：下移一行（Excel 工作流——竖排连续录入的默认方向），行底不动
        const nr = r + 1
        if (nr < rowsRef.current.length) {
          applySelection({ anchor: { r: nr, c }, focus: { r: nr, c } })
        }
      }
    },
    [editing, cancelEditing, colCount, isCellLocked, applySelection]
  )

  // 编辑初始值：类型化原始值优先（数字/布尔/日期序列精确回显），无类型化条目用显示串
  const editInitialValue = useCallback(
    (r: number, c: number): string => {
      const meta = editing?.cellMeta?.[editingCellKey(r, c)]
      if (meta?.v !== undefined) return String(meta.v)
      return rowsRef.current[r]?.[c] ?? ''
    },
    [editing]
  )

  const startEditing = useCallback(
    (r: number, c: number, mode: 'overwrite' | 'edit') => {
      if (!editing) return
      if (isCellLocked(r, c)) return
      applySelection({ anchor: { r, c }, focus: { r, c } })
      editingCellRef.current = { r, c }
      setEditingCell({ r, c })
      const input = gridInputRef.current
      if (input) {
        // 焦点兜底：捕获链被外部焦点操作打断后（如点击工具栏按钮再按 F2），
        // 输入框可能不在焦点上——select 选区与后续键入都依赖聚焦
        if (document.activeElement !== input) input.focus()
        if (mode === 'edit') {
          // 双击/F2：灌入原始值并全选——沿用既有"输入即整体替换"的表面行为；
          // 覆盖（直接键入）路径的值就是输入框里正在积累的键入内容，绝不改写
          input.value = editInitialValue(r, c)
          input.select()
        } else {
          const len = input.value.length
          input.setSelectionRange(len, len)
        }
      }
    },
    [editing, isCellLocked, applySelection, editInitialValue]
  )

  const startEditingRef = useRef(startEditing)
  startEditingRef.current = startEditing
  const cancelEditingRef = useRef(cancelEditing)
  cancelEditingRef.current = cancelEditing
  // editing 配置镜像：mousedown 等低依赖回调内同步读取（editing 初始为 undefined，
  // 预览→编辑切换后才出现，闭包直捕会让捕获聚焦分支永久失活）
  const editingRef = useRef(editing)
  editingRef.current = editing

  // ---- 编辑表面：右键菜单与行高/列宽输入弹窗 ----
  const [editMenu, setEditMenu] = useState<{ x: number; y: number; items: GridEditMenuItem[] } | null>(null)
  const [sizeModal, setSizeModal] = useState<{
    axis: 'row' | 'col'
    start: number
    end: number
  } | null>(null)
  const [sizeInput, setSizeInput] = useState('')
  const pasteBusyRef = useRef(false)
  const mergesRef = useRef(merges)
  mergesRef.current = merges

  // 列宽：文件 <col width>（字符宽）显式值优先于内容估算（评审 I2：设置列宽必须
  // 在网格上立即可见；顺便让既有文件的作者列宽得到正确显示）。
  // 字符宽 → px 与估算公式同窗（units * 7 + 24），显式值上限放宽到 600。
  const fileColWidths = editing?.colWidths
  // 拖拽调整行高列宽（Excel 边缘拖拽）：拖动全程以 px 覆盖层实时预览，
  // 松手才换算文件单位（列字符宽/行磅）走结构操作通道提交，提交后由权威值接管。
  const [sizeOverlay, setSizeOverlay] = useState<{ axis: 'row' | 'col'; px: Record<string, number> } | null>(null)
  const columnWidths = useMemo(() => {
    const estimated = estimateColumnWidths(rows, colCount)
    const base = fileColWidths
      ? estimated.map((width, index) => {
          const explicit = fileColWidths[String(index)]
          if (explicit === undefined || !Number.isFinite(explicit) || explicit <= 0) return width
          return Math.min(600, Math.max(COL_WIDTH_MIN, Math.round(explicit * 7 + 24)))
        })
      : estimated
    if (sizeOverlay?.axis !== 'col') return base
    return base.map((width, index) => {
      const overlay = sizeOverlay.px[String(index)]
      return overlay === undefined ? width : overlay
    })
  }, [rows, colCount, fileColWidths, sizeOverlay])
  // 行高：文件 <row ht>（磅）→ px（96dpi 标准换算）；缺省行无样式（网格自然行高）
  const fileRowHeights = editing?.rowHeights
  const rowHeightPx = useCallback(
    (r: number): number | undefined => {
      if (sizeOverlay?.axis === 'row') {
        const overlay = sizeOverlay.px[String(r)]
        if (overlay !== undefined) return overlay
      }
      const ht = fileRowHeights?.[String(r)]
      if (ht === undefined || !Number.isFinite(ht) || ht <= 0) return undefined
      return Math.max(16, Math.round((ht * 4) / 3))
    },
    [fileRowHeights, sizeOverlay]
  )
  const totalWidth = useMemo(
    () => ROW_NUMBER_WIDTH + columnWidths.reduce((sum, width) => sum + width, 0),
    [columnWidths]
  )
  const mergeRenderLookup = useMemo(
    () => (merges && merges.length > 0 ? buildMergeRenderLookup(merges) : null),
    [merges]
  )
  const mergeCoverIndex = useMemo(
    () => (merges && merges.length > 0 ? buildMergeCoverIndex(merges) : null),
    [merges]
  )
  const isLargeTable = rows.length * colCount > SMALL_TABLE_CELL_LIMIT

  // 渲染用范围：归一化后按合并区域扩张（每次渲染重算成本极低，避免拖动期间状态撕裂）
  const selectionRange = useMemo((): CellRange | null => {
    if (!sel) return null
    const base = normalizeCellRange(sel.anchor, sel.focus, rows.length, colCount)
    return merges && merges.length > 0 ? expandRangeForMerges(base, merges) : base
  }, [sel, rows.length, colCount, merges])
  const selectionRangeRef = useRef<CellRange | null>(null)
  selectionRangeRef.current = selectionRange
  // 未扩张的原始选区：结构操作目标判定专用（实机验收 D2——Excel 结构操作不做
  // 合并扩张；用渲染用扩张选区判定会把"删除 1 行"放大成"删除 4 行"篡改用户意图）
  const rawSelectionRange = useMemo((): CellRange | null => {
    if (!sel) return null
    return normalizeCellRange(sel.anchor, sel.focus, rows.length, colCount)
  }, [sel, rows.length, colCount])
  const rawSelectionRangeRef = useRef<CellRange | null>(null)
  rawSelectionRangeRef.current = rawSelectionRange

  // 选区合并态快照：工具栏置灰依据（行/列跨度取未扩张原始选区，与结构操作目标一致）
  const mergeActionMemo = useMemo(() => {
    if (!sel) return null
    return computeMergeAction(sel, rows.length, colCount, merges ?? [])
  }, [sel, rows.length, colCount, merges])

  useEffect(() => {
    if (!onSelectionInfoChange) return
    const raw = rawSelectionRange
    if (!raw || !mergeActionMemo) {
      onSelectionInfoChange(null)
      return
    }
    onSelectionInfoChange({
      hasSelection: true,
      canMerge: mergeActionMemo.canMerge,
      canUnmerge: mergeActionMemo.canUnmerge,
      anchor: { r: sel?.anchor.r ?? raw.minR, c: sel?.anchor.c ?? raw.minC },
      rowSpan: { start: raw.minR, end: raw.maxR },
      colSpan: { start: raw.minC, end: raw.maxC }
    })
  }, [onSelectionInfoChange, mergeActionMemo, rawSelectionRange, sel])

  // 编辑模式下复制用类型化原始值替换显示串（评审 I6：千分位/百分比等格式化串
  // 粘贴回去会退化成文本；日期格例外——显示串是 ISO 形态，类型推断能还原日期类型）。
  const copyTextAt = useCallback(
    (r: number, c: number, displayText: string): string => {
      if (!editing) return displayText
      const meta = editing.cellMeta?.[`${r}:${c}`]
      if (!meta || meta.v === undefined || meta.date === true) return displayText
      return typeof meta.v === 'string' ? meta.v : String(meta.v)
    },
    [editing]
  )
  const copyTextAtRef = useRef(copyTextAt)
  copyTextAtRef.current = copyTextAt

  /** 选区复制网格：行列范围 + 逐格文本（编辑模式下原始值替换） */
  const buildCopyGrid = useCallback((state: SelState): { range: CellRange; grid: string[][] } | null => {
    const base = normalizeCellRange(state.anchor, state.focus, rowsRef.current.length, colCount)
    const mergeList = mergesRef.current
    const range = mergeList && mergeList.length > 0 ? expandRangeForMerges(base, mergeList) : base
    const grid = extractRangeGrid(rowsRef.current, range, mergeCoverIndex)
    for (let gr = 0; gr < grid.length; gr += 1) {
      for (let gc = 0; gc < grid[gr].length; gc += 1) {
        grid[gr][gc] = copyTextAtRef.current(range.minR + gr, range.minC + gc, grid[gr][gc])
      }
    }
    return { range, grid }
  }, [colCount, mergeCoverIndex])
  const buildCopyGridRef = useRef(buildCopyGrid)
  buildCopyGridRef.current = buildCopyGrid

  /** 复制当前选区为 TSV（Ctrl+C / 右键菜单 / 工具栏共用）；空网格不触碰剪贴板 */
  const copySelection = useCallback((): void => {
    const state = selRef.current
    if (!state) return
    const built = buildCopyGridRef.current(state)
    if (!built) return
    const tsv = gridToTsv(built.grid)
    if (!tsv) return
    void writeClipboardText(tsv)
  }, [])
  const copySelectionRef = useRef(copySelection)
  copySelectionRef.current = copySelection

  const selectionAi = useWorkbenchSelectionAi({
    containerRef: contentRef,
    captureOverride: () => {
      const state = selRef.current
      if (!state) return null
      const built = buildCopyGridRef.current(state)
      if (!built) return null
      const { range, grid } = built
      if (!gridToTsv(grid).trim()) return null
      // AI 文本仍用显示串 Markdown（可读性优先），复制通道才是原始值
      return { plain: gridToTsv(grid), aiText: buildSelectionMarkdown(rowsRef.current, range, mergeCoverIndex) }
    }
  })

  // 同步清选区：内容整体替换后坐标已失效
  const selectionAiRef = useRef(selectionAi)
  selectionAiRef.current = selectionAi
  useEffect(() => {
    applySelection(null)
    selectionAiRef.current.clear()
  }, [resetKey, applySelection])

  // ---- 结构操作执行器：成功后选区复位（评审 B3——行列移位后原选区坐标
  // 已不代表用户意图，继续保留会让 Delete/粘贴作用到错误坐标）；
  // 行高/列宽是尺寸而非位移操作，坐标不失效——按 Excel 语义保留选区 ----
  const runStructuralOps = useCallback(
    async (ops: GridStructuralOp[]): Promise<void> => {
      if (!editing?.onStructuralOp) return
      const result = await editing.onStructuralOp(ops)
      if (result.ok) {
        if (ops.every((op) => op.kind === 'set-row-size' || op.kind === 'set-col-size')) return
        applySelection(null)
        selectionAiRef.current.clear()
      }
    },
    [editing, applySelection]
  )
  const runStructuralOpsRef = useRef(runStructuralOps)
  runStructuralOpsRef.current = runStructuralOps

  /** 粘贴：读系统剪贴板 TSV，以选区左上角为锚点批量写入（剪贴板授权失败静默） */
  const handlePasteClipboard = useCallback(async (): Promise<void> => {
    if (!editing?.onBatchEdit || pasteBusyRef.current) return
    const state = selRef.current
    if (!state) return
    pasteBusyRef.current = true
    try {
      let text = ''
      try {
        // 主进程桥优先：渲染进程 navigator.clipboard.readText 依赖焦点窗口授权，
        // 失焦/后台场景会被拒绝；桥不存在时回退标准 API（失败同样静默）。
        const bridge = (window as unknown as { api?: { readClipboardText?: () => Promise<string> } }).api?.readClipboardText
        text = typeof bridge === 'function' ? await bridge() : await navigator.clipboard.readText()
      } catch {
        return
      }
      if (!text) return
      const grid = parseTsvClipboard(text)
      if (grid.length === 0) return
      const anchorR = Math.min(state.anchor.r, state.focus.r)
      const anchorC = Math.min(state.anchor.c, state.focus.c)
      const edits = tsvToBatchEdits(grid, anchorR, anchorC)
      const result = await editing.onBatchEdit(edits)
      if (result?.ok) {
        // Excel 语义：粘贴完成后选中整个粘贴矩形
        const width = Math.max(...grid.map((row) => row.length))
        applySelection({
          anchor: { r: anchorR, c: anchorC },
          focus: { r: anchorR + grid.length - 1, c: anchorC + width - 1 }
        })
      }
    } finally {
      pasteBusyRef.current = false
    }
  }, [editing, applySelection])
  const handlePasteClipboardRef = useRef(handlePasteClipboard)
  handlePasteClipboardRef.current = handlePasteClipboard

  /** Delete/Backspace：清空选区（空文本走批量通道，锁定/覆盖格由 worker 跳过计数） */
  const handleClearSelection = useCallback((): void => {
    if (!editing?.onBatchEdit) return
    const state = selRef.current
    if (!state) return
    const base = normalizeCellRange(state.anchor, state.focus, rowsRef.current.length, colCount)
    const mergeList = mergesRef.current
    const range = mergeList && mergeList.length > 0 ? expandRangeForMerges(base, mergeList) : base
    const edits: { r: number; c: number; text: string }[] = []
    for (let r = range.minR; r <= range.maxR; r += 1) {
      for (let c = range.minC; c <= range.maxC; c += 1) {
        edits.push({ r, c, text: '' })
      }
    }
    if (edits.length === 0) return
    void editing.onBatchEdit(edits)
  }, [editing, colCount])
  const handleClearSelectionRef = useRef(handleClearSelection)
  handleClearSelectionRef.current = handleClearSelection

  /** 合并所选单元格（工具栏/右键菜单共用）：条件不满足时空操作（与菜单置灰同源） */
  const mergeSelection = useCallback((): void => {
    if (!editing?.onStructuralOp) return
    const state = selRef.current
    if (!state) return
    const action = computeMergeAction(state, rowsRef.current.length, colCount, mergesRef.current ?? [])
    if (!action.canMerge) return
    void runStructuralOpsRef.current([
      {
        kind: 'merge-cells',
        range: {
          startRow: action.base.minR,
          endRow: action.base.maxR,
          startColumn: action.base.minC,
          endColumn: action.base.maxC
        }
      }
    ])
  }, [editing, colCount])
  const mergeSelectionRef = useRef(mergeSelection)
  mergeSelectionRef.current = mergeSelection

  /** 取消与选区相交的所有合并（Excel 语义，工具栏/右键菜单共用） */
  const unmergeSelection = useCallback((): void => {
    if (!editing?.onStructuralOp) return
    const state = selRef.current
    if (!state) return
    const action = computeMergeAction(state, rowsRef.current.length, colCount, mergesRef.current ?? [])
    if (!action.canUnmerge) return
    void runStructuralOpsRef.current(
      action.intersecting.map((m) => ({
        kind: 'unmerge-cells' as const,
        range: { startRow: m.s.r, endRow: m.e.r, startColumn: m.s.c, endColumn: m.e.c }
      }))
    )
  }, [editing, colCount])
  const unmergeSelectionRef = useRef(unmergeSelection)
  unmergeSelectionRef.current = unmergeSelection

  /** 行/列头右键的操作目标：仅当既有选区是整行/整列横扫（撑满另一轴）且表头落在
   *  范围内时作用于选区整段（Excel 语义）；单元格部分选区不适用——表头右键会重选该行/列 */
  const axisTarget = useCallback((axis: 'row' | 'col', index: number): { start: number; end: number } => {
    const range = rawSelectionRangeRef.current
    if (range) {
      const min = axis === 'row' ? range.minR : range.minC
      const max = axis === 'row' ? range.maxR : range.maxC
      const spansFullAxis =
        axis === 'row' ? range.minC === 0 && range.maxC >= colCount - 1 : range.minR === 0 && range.maxR >= rowsRef.current.length - 1
      if (spansFullAxis && index >= min && index <= max) return { start: min, end: max }
    }
    return { start: index, end: index }
  }, [colCount])

  const openSizeModal = useCallback(
    (axis: 'row' | 'col', start: number, end: number): void => {
      const current =
        axis === 'row' ? editing?.rowHeights?.[String(start)] : editing?.colWidths?.[String(start)]
      setSizeInput(current !== undefined ? String(current) : '')
      setSizeModal({ axis, start, end })
    },
    [editing]
  )
  const openSizeModalRef = useRef(openSizeModal)
  openSizeModalRef.current = openSizeModal

  const closeEditMenu = useCallback(() => setEditMenu(null), [])

  // 行高/列宽弹窗提交：数值非法（非正数）静默不提交；空串 = null = 恢复默认
  const submitSizeModal = useCallback((): void => {
    const modal = sizeModal
    if (!modal) return
    setSizeModal(null)
    const trimmed = sizeInput.trim()
    if (trimmed !== '') {
      const parsed = Number(trimmed)
      if (!Number.isFinite(parsed) || parsed <= 0) return
      void runStructuralOpsRef.current([
        { kind: modal.axis === 'row' ? 'set-row-size' : 'set-col-size', start: modal.start, end: modal.end, size: parsed }
      ])
      return
    }
    void runStructuralOpsRef.current([
      { kind: modal.axis === 'row' ? 'set-row-size' : 'set-col-size', start: modal.start, end: modal.end, size: null }
    ])
  }, [sizeModal, sizeInput])

  const openRowHeaderMenu = useCallback(
    (x: number, y: number, r: number): void => {
      const perms = editing?.structurePerms
      const { start, end } = axisTarget('row', r)
      const count = end - start + 1
      const rowsLabel = count > 1 ? ` ${count} 行` : '行'
      const items: GridEditMenuItem[] = [
        ...(supportsStructural('insert-rows')
          ? [
              {
                key: 'insert-above',
                label: `在上方插入${rowsLabel}`,
                icon: 'arrow_up_to_line',
                disabled: perms?.insertRows === false,
                onClick: () => void runStructuralOpsRef.current([{ kind: 'insert-rows', index: start, count }])
              },
              {
                key: 'insert-below',
                label: `在下方插入${rowsLabel}`,
                icon: 'arrow_down_to_line',
                disabled: perms?.insertRows === false,
                onClick: () => void runStructuralOpsRef.current([{ kind: 'insert-rows', index: end + 1, count }])
              }
            ]
          : []),
        ...(supportsStructural('remove-rows')
          ? [
              {
                key: 'delete-rows',
                label: `删除${rowsLabel}`,
                icon: 'delete_outline' as const,
                danger: true,
                disabled: perms?.deleteRows === false,
                onClick: () => void runStructuralOpsRef.current([{ kind: 'remove-rows', index: start, count }])
              }
            ]
          : []),
        ...(supportsStructural('set-row-size')
          ? [
              {
                key: 'row-height',
                label: '行高…',
                dividerBefore: true,
                disabled: perms?.formatRows === false,
                onClick: () => openSizeModal('row', start, end)
              }
            ]
          : [])
      ]
      if (items.length === 0) return
      setEditMenu({ x, y, items })
    },
    [editing, axisTarget, openSizeModal, supportsStructural]
  )

  const openColHeaderMenu = useCallback(
    (x: number, y: number, c: number): void => {
      const perms = editing?.structurePerms
      const { start, end } = axisTarget('col', c)
      const count = end - start + 1
      const colsLabel = count > 1 ? ` ${count} 列` : '列'
      const items: GridEditMenuItem[] = [
        ...(supportsStructural('insert-cols')
          ? [
              {
                key: 'insert-left',
                label: `在左侧插入${colsLabel}`,
                disabled: perms?.insertCols === false,
                onClick: () => void runStructuralOpsRef.current([{ kind: 'insert-cols', index: start, count }])
              },
              {
                key: 'insert-right',
                label: `在右侧插入${colsLabel}`,
                disabled: perms?.insertCols === false,
                onClick: () => void runStructuralOpsRef.current([{ kind: 'insert-cols', index: end + 1, count }])
              }
            ]
          : []),
        ...(supportsStructural('remove-cols')
          ? [
              {
                key: 'delete-cols',
                label: `删除${colsLabel}`,
                icon: 'delete_outline' as const,
                danger: true,
                disabled: perms?.deleteCols === false,
                onClick: () => void runStructuralOpsRef.current([{ kind: 'remove-cols', index: start, count }])
              }
            ]
          : []),
        ...(supportsStructural('set-col-size')
          ? [
              {
                key: 'col-width',
                label: '列宽…',
                dividerBefore: true,
                disabled: perms?.formatCols === false,
                onClick: () => openSizeModal('col', start, end)
              }
            ]
          : [])
      ]
      if (items.length === 0) return
      setEditMenu({ x, y, items })
    },
    [editing, axisTarget, openSizeModal, supportsStructural]
  )

  /** 单元格右键菜单（编辑模式）：复制/粘贴/清除 + 合并语义 */
  const openCellMenu = useCallback(
    (x: number, y: number): void => {
      const state = selRef.current
      if (!state) return
      const perms = editing?.structurePerms
      // 合并判定与工具栏按钮共用同一判定器（菜单展开时按最新选区重算）
      const action = computeMergeAction(state, rowsRef.current.length, colCount, mergesRef.current ?? [])
      const items: GridEditMenuItem[] = [
        // AI 动作置顶：与只读表格右键菜单同一捕获链（选区 → Markdown 表格，
        // 表头自动取文件首行在选区列范围内的切片），编辑菜单不复制实现、
        // 直接复用 useWorkbenchSelectionAi 的程序化入口
        ...WORKBENCH_SELECTION_AI_ACTIONS.map((item) => ({
          key: `ai-${item.action}`,
          label: item.label,
          icon: item.icon,
          onClick: () => selectionAiRef.current.captureAndRun(item.action as WorkbenchAiAction, { x, y })
        })),
        {
          key: 'copy',
          label: '复制',
          icon: 'content_copy',
          dividerBefore: true,
          onClick: () => copySelectionRef.current()
        },
        {
          key: 'paste',
          label: '粘贴',
          icon: 'content_paste',
          onClick: () => void handlePasteClipboardRef.current()
        },
        {
          key: 'clear',
          label: '清除内容',
          icon: 'delete_sweep',
          dividerBefore: true,
          onClick: () => handleClearSelectionRef.current()
        },
        // 合并/取消合并是 xlsx 语义：格式不支持（CSV 这类纯文本网格）时整体隐藏，
        // 不做永久置灰的界面噪音
        ...(!supportsStructural('merge-cells')
          ? []
          : action.canUnmerge
          ? [
              {
                key: 'unmerge',
                label: '取消合并',
                dividerBefore: true,
                disabled: perms?.formatCells === false,
                onClick: () => unmergeSelectionRef.current()
              }
            ]
          : [
              {
                key: 'merge',
                label: '合并所选单元格',
                dividerBefore: true,
                disabled: perms?.formatCells === false || !action.canMerge,
                onClick: () => mergeSelectionRef.current()
              }
            ])
      ]
      setEditMenu({ x, y, items })
    },
    [editing, colCount, supportsStructural]
  )
  const openCellMenuRef = useRef(openCellMenu)
  openCellMenuRef.current = openCellMenu
  const openRowHeaderMenuRef = useRef(openRowHeaderMenu)
  openRowHeaderMenuRef.current = openRowHeaderMenu
  const openColHeaderMenuRef = useRef(openColHeaderMenu)
  openColHeaderMenuRef.current = openColHeaderMenu

  // ---- 行高/列宽边缘拖拽（Excel 交互）：表头边缘 8px 热区按下启动，
  // 拖动全程 px 覆盖层实时预览，松手换算文件单位（列字符宽/行磅）走结构操作通道。
  // 多选整行/整列横扫时作用于选区整段（与 axisTarget 同一判定），绝对尺寸逐条应用。
  // 拖拽即编辑操作，仅编辑模式渲染热区（与右键结构菜单同边界）。 ----
  interface ResizeDragState {
    axis: 'row' | 'col'
    index: number
    indexes: number[]
    startClient: number
    startSizePx: number
    moved: boolean
    /** 最新拖动终值 px（同步写在 drag ref 上：mouseup 可能先于 React render flush，
     *  经 state/ref 镜像读覆盖层会拿到陈旧值甚至 null 导致提交丢失） */
    lastPx: number
  }
  const resizeDragRef = useRef<ResizeDragState | null>(null)
  const [resizeActive, setResizeActive] = useState(false)

  // 权威尺寸源更新（重取/rebase/切 sheet）即丢弃覆盖层，避免幻影尺寸滞留
  useEffect(() => {
    setSizeOverlay(null)
  }, [fileRowHeights, fileColWidths, resetKey])

  const beginResizeDrag = useCallback(
    (axis: 'row' | 'col', index: number, event: React.MouseEvent<HTMLElement>): void => {
      if (!editing?.onStructuralOp) return
      if (event.button !== 0) return
      const host = (event.currentTarget as HTMLElement).closest(`[data-${axis === 'row' ? 'rowhdr' : 'colhdr'}]`) as HTMLElement | null
      if (!host) return
      const rect = host.getBoundingClientRect()
      const span = axisTarget(axis, index)
      const indexes: number[] = []
      for (let i = span.start; i <= span.end; i += 1) indexes.push(i)
      resizeDragRef.current = {
        axis,
        index,
        indexes,
        startClient: axis === 'col' ? event.clientX : event.clientY,
        startSizePx: axis === 'col' ? rect.width : rect.height,
        moved: false,
        lastPx: axis === 'col' ? rect.width : rect.height
      }
      setResizeActive(true)
      event.preventDefault()
      event.stopPropagation()
    },
    [editing, axisTarget]
  )

  useEffect(() => {
    if (!resizeActive) return
    // 拖动期间全局禁用文本选择并锁定光标（网格外移动也不丢手势）
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    const axis = resizeDragRef.current?.axis ?? 'col'
    document.body.style.cursor = axis === 'col' ? 'col-resize' : 'row-resize'
    document.body.style.userSelect = 'none'

    const handleMove = (event: MouseEvent): void => {
      const drag = resizeDragRef.current
      if (!drag) return
      const delta = (drag.axis === 'col' ? event.clientX : event.clientY) - drag.startClient
      if (Math.abs(delta) < 2 && !drag.moved) return
      drag.moved = true
      const minPx = drag.axis === 'col' ? 24 : 12
      const maxPx = drag.axis === 'col' ? 600 : 400
      const next = Math.round(Math.min(maxPx, Math.max(minPx, drag.startSizePx + delta)))
      drag.lastPx = next
      const px: Record<string, number> = {}
      for (const i of drag.indexes) px[String(i)] = next
      setSizeOverlay({ axis: drag.axis, px })
    }

    const handleUp = (): void => {
      const drag = resizeDragRef.current
      resizeDragRef.current = null
      setResizeActive(false)
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
      if (!drag || !drag.moved) {
        setSizeOverlay(null)
        return
      }
      // 终值取自 drag ref 的同步记账（mouseup 与最后一次 mousemove 之间 React 不一定
      // 完成 render flush，经 state 读取可能丢失提交）
      const finalPx = drag.lastPx
      setSizeOverlay(null)
      if (editing?.onStructuralOp) {
        const minPx = drag.axis === 'col' ? 24 : 12
        const clamped = Math.max(minPx, finalPx)
        const start = drag.indexes[0]
        const end = drag.indexes[drag.indexes.length - 1]
        if (drag.axis === 'col') {
          // px → 字符宽：列宽换算公式的逆运算（units * 7 + 24），两位小数足够
          // 驱动 round-trip 稳定（worker round(2dp) 后重解析与覆盖层视觉一致）
          const widthUnits = Math.round(((clamped - 24) / 7) * 100) / 100
          void runStructuralOpsRef.current([{ kind: 'set-col-size', start, end, size: Math.max(1, widthUnits) }])
        } else {
          // px → 磅：96dpi 换算的逆运算（px * 3/4）
          const heightPt = Math.round(((clamped * 3) / 4) * 100) / 100
          void runStructuralOpsRef.current([{ kind: 'set-row-size', start, end, size: heightPt }])
        }
      }
    }

    document.addEventListener('mousemove', handleMove, true)
    document.addEventListener('mouseup', handleUp, true)
    return () => {
      document.removeEventListener('mousemove', handleMove, true)
      document.removeEventListener('mouseup', handleUp, true)
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
    }
  }, [resizeActive, editing])

  /** 表头边缘拖拽热区（col=右缘 / row=底缘，按权限位渲染） */
  const renderResizeStrip = useCallback(
    (axis: 'row' | 'col', index: number): JSX.Element | null => {
      if (!editing?.onStructuralOp) return null
      if (!supportsStructural(axis === 'row' ? 'set-row-size' : 'set-col-size')) return null
      if (axis === 'row' && editing.structurePerms?.formatRows === false) return null
      if (axis === 'col' && editing.structurePerms?.formatCols === false) return null
      // 热区整体收在格内（不溢出到相邻格）：border-collapse 表格里相邻表头是
      // 同层 sticky 堆叠元素，溢出部分会被邻格盖住而吃不到命中（实机验收命中诊断）
      const cls =
        axis === 'col'
          ? 'absolute top-0 right-0 w-[6px] h-full z-30 cursor-col-resize'
          : 'absolute left-0 bottom-0 h-[6px] w-full z-30 cursor-row-resize'
      return (
        <div
          data-resize={`${axis}:${index}`}
          className={cls}
          onMouseDown={(event) => beginResizeDrag(axis, index, event)}
        />
      )
    },
    [editing, beginResizeDrag, supportsStructural]
  )

  // ---- 命令式操作（xlsx 工具栏经 ref 调用）：行列目标取未扩张原始选区的轴跨度，
  // 与右键横扫语义一致（实机验收 D2 教训——不做合并扩张，不篡改用户意图） ----
  useImperativeHandle(ref, () => {
    const axisOps = (axis: 'row' | 'col', build: (start: number, end: number) => GridStructuralOp[]): void => {
      if (!editing?.onStructuralOp) return
      const state = selRef.current
      if (!state) return
      const raw = normalizeCellRange(state.anchor, state.focus, rowsRef.current.length, colCount)
      const start = axis === 'row' ? raw.minR : raw.minC
      const end = axis === 'row' ? raw.maxR : raw.maxC
      void runStructuralOpsRef.current(build(start, end))
    }
    return {
      copySelection: () => copySelectionRef.current(),
      pasteClipboard: () => void handlePasteClipboardRef.current(),
      clearSelection: () => handleClearSelectionRef.current(),
      mergeSelection: () => mergeSelectionRef.current(),
      unmergeSelection: () => unmergeSelectionRef.current(),
      insertRowsAbove: () =>
        axisOps('row', (start, end) => [{ kind: 'insert-rows', index: start, count: end - start + 1 }]),
      insertRowsBelow: () =>
        axisOps('row', (start, end) => [{ kind: 'insert-rows', index: end + 1, count: end - start + 1 }]),
      removeRows: () => axisOps('row', (start, end) => [{ kind: 'remove-rows', index: start, count: end - start + 1 }]),
      insertColsLeft: () =>
        axisOps('col', (start, end) => [{ kind: 'insert-cols', index: start, count: end - start + 1 }]),
      insertColsRight: () =>
        axisOps('col', (start, end) => [{ kind: 'insert-cols', index: end + 1, count: end - start + 1 }]),
      removeCols: () => axisOps('col', (start, end) => [{ kind: 'remove-cols', index: start, count: end - start + 1 }]),
      openRowSizeModal: () => {
        const state = selRef.current
        if (!state || !editing?.onStructuralOp) return
        const raw = normalizeCellRange(state.anchor, state.focus, rowsRef.current.length, colCount)
        openSizeModalRef.current('row', raw.minR, raw.maxR)
      },
      openColSizeModal: () => {
        const state = selRef.current
        if (!state || !editing?.onStructuralOp) return
        const raw = normalizeCellRange(state.anchor, state.focus, rowsRef.current.length, colCount)
        openSizeModalRef.current('col', raw.minC, raw.maxC)
      }
    }
  }, [editing, colCount])

  // ---- 拖动选区机器：document 级 mouseup 收尾 + rAF 帧驱动边缘自动滚动与 hit-test ----
  const dragModeRef = useRef<'cell' | 'col' | 'row' | null>(null)
  const dragPointerRef = useRef<{ x: number; y: number } | null>(null)

  const hitCell = useCallback((x: number, y: number): CellPoint | null => {
    const container = contentRef.current
    const el = document.elementFromPoint(x, y) as HTMLElement | null
    if (!container || !el || !container.contains(el)) return null
    const cell = el.closest('[data-rc]') as HTMLElement | null
    if (cell) return parseCellKey(cell.getAttribute('data-rc'))
    const colHdr = el.closest('[data-colhdr]') as HTMLElement | null
    if (colHdr) {
      const c = parseInt(colHdr.getAttribute('data-colhdr') ?? '', 10)
      if (!Number.isNaN(c)) return { r: 0, c }
    }
    const rowHdr = el.closest('[data-rowhdr]') as HTMLElement | null
    if (rowHdr) {
      const r = parseInt(rowHdr.getAttribute('data-rowhdr') ?? '', 10)
      if (!Number.isNaN(r)) return { r, c: 0 }
    }
    return null
  }, [])

  const dragTick = useCallback(() => {
    const pointer = dragPointerRef.current
    const state = selRef.current
    const mode = dragModeRef.current
    if (!pointer || !state || !mode) return

    // 边缘自动滚动：指针进入边缘带宽时按深度加速，滚动后下一帧 hit-test
    // 自然推进焦点（指针不必移动），大表虚拟滚动因此可以拖选任意远处。
    const scroller = scrollElRef.current
    if (scroller) {
      const rect = scroller.getBoundingClientRect()
      const edgeSpeed = (distance: number): number =>
        Math.max(1, Math.ceil(((EDGE_SCROLL_MARGIN - Math.max(0, distance)) / EDGE_SCROLL_MARGIN) * EDGE_SCROLL_MAX_SPEED))
      const distLeft = pointer.x - rect.left
      const distRight = rect.right - pointer.x
      const distTop = pointer.y - rect.top
      const distBottom = rect.bottom - pointer.y
      if (distLeft < EDGE_SCROLL_MARGIN) {
        scroller.scrollLeft -= edgeSpeed(distLeft)
      } else if (distRight < EDGE_SCROLL_MARGIN) {
        scroller.scrollLeft += edgeSpeed(distRight)
      }
      if (distTop < EDGE_SCROLL_MARGIN) {
        scroller.scrollTop -= edgeSpeed(distTop)
      } else if (distBottom < EDGE_SCROLL_MARGIN) {
        scroller.scrollTop += edgeSpeed(distBottom)
      }
    }

    // hit-test 探针：Excel 钳制语义——指针落在网格空白区/容器外/滚动条带上时，
    // 探针夹紧到「表格矩形 ∩ 滚动容器客户区」内命中最近的边缘单元格，
    // 而不是让焦点冻结在原位（滚动条带与空白区都没有单元格可直接命中）。
    const container = contentRef.current
    if (container) {
      const containerRect = container.getBoundingClientRect()
      const table = container.querySelector('table')
      const tableRect = table?.getBoundingClientRect() ?? containerRect
      // 滚动容器客户区右/下边界（clientWidth/clientHeight 不含滚动条带）
      let clientRight = containerRect.right
      let clientBottom = containerRect.bottom
      if (scroller) {
        const sr = scroller.getBoundingClientRect()
        clientRight = Math.min(clientRight, sr.left + scroller.clientWidth)
        clientBottom = Math.min(clientBottom, sr.top + scroller.clientHeight)
      }
      const probeX = Math.min(
        Math.max(pointer.x, Math.max(containerRect.left, tableRect.left) + 1),
        Math.min(tableRect.right, clientRight) - 2
      )
      const probeY = Math.min(
        Math.max(pointer.y, Math.max(containerRect.top, tableRect.top) + 1),
        Math.min(tableRect.bottom, clientBottom) - 2
      )
      const hit = hitCell(probeX, probeY)
      if (hit) {
        let focus = hit
        if (mode === 'col') focus = { r: rows.length - 1, c: hit.c }
        else if (mode === 'row') focus = { r: hit.r, c: colCount - 1 }
        const current = state.focus
        if (current.r !== focus.r || current.c !== focus.c) {
          applySelection({ anchor: state.anchor, focus })
        }
      }
    }
  }, [applySelection, colCount, hitCell, rows.length])

  const endDrag = useCallback(() => {
    if (!dragModeRef.current) return
    dragModeRef.current = null
    dragPointerRef.current = null
    selectionAiRef.current.onMouseUp()
  }, [])

  const endDragRef = useRef(endDrag)
  endDragRef.current = endDrag
  const dragTickRef = useRef(dragTick)
  dragTickRef.current = dragTick

  useEffect(() => {
    const frame = (): void => {
      if (!dragModeRef.current) return
      dragTickRef.current()
    }
    const handleMove = (event: MouseEvent): void => {
      if (!dragModeRef.current) return
      dragPointerRef.current = { x: event.clientX, y: event.clientY }
    }
    const handleUp = (): void => endDragRef.current()
    document.addEventListener('mousemove', handleMove, true)
    document.addEventListener('mouseup', handleUp, true)
    const timer = window.setInterval(frame, 32)
    return () => {
      document.removeEventListener('mousemove', handleMove, true)
      document.removeEventListener('mouseup', handleUp, true)
      window.clearInterval(timer)
    }
  }, [])

  /** 捕获态活动单元格导航：Enter 下移 / Tab 右移（锁定格顺延），Shift 反向，出界不动 */
  const moveActiveCell = useCallback(
    (dir: 'right' | 'down', reverse: boolean) => {
      const state = selRef.current
      if (!state) return
      const anchor = state.anchor
      const rowCount = rowsRef.current.length
      let nr = anchor.r
      let nc = anchor.c
      if (dir === 'right') {
        nc += reverse ? -1 : 1
        while (nc >= 0 && nc < colCount && isCellLocked(nr, nc)) nc += reverse ? -1 : 1
      } else {
        nr += reverse ? -1 : 1
        while (nr >= 0 && nr < rowCount && isCellLocked(nr, nc)) nr += reverse ? -1 : 1
      }
      if (nr >= 0 && nr < rowCount && nc >= 0 && nc < colCount) {
        applySelection({ anchor: { r: nr, c: nc }, focus: { r: nr, c: nc } })
      }
    },
    [colCount, isCellLocked, applySelection]
  )

  // 键盘通道：Ctrl+C 复制选区 TSV；编辑模式下追加 Ctrl+V 粘贴 / Delete 清空 /
  // 直接键入覆盖编辑 / 捕获态 Enter·Tab 导航。
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      // 焦点闸口：多 xlsx/网格面板并存时，非焦点面板的 document 级监听不得响应按键
      if (!isActiveRef.current) return
      const target = event.target as HTMLElement | null
      // 网格捕获输入框在捕获态（非编辑进行中）视为网格键盘上下文而非输入框：
      // 此时它只负责承接焦点与键入，Delete/Ctrl+C/键入翻转等网格语义必须照常生效；
      // 编辑进行中（edit 态）它回到输入框语义，按键由自身 React onKeyDown 全权处理
      const onGridCaptureInput = target === gridInputRef.current && !editingCellRef.current
      const inField =
        !!target &&
        !onGridCaptureInput &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      // Escape 清空选区高亮：hook 同键收起气泡/菜单，两层状态必须同步，
      // 否则气泡消失后高亮残留，视觉与动作语义脱节
      if (event.key === 'Escape' && selRef.current) {
        // 输入框/可编辑区内的 Escape 属于编辑场景（含 IME 组合取消），不动选区
        if (inField) return
        // 按键落在菜单（WorkbenchDropDown 的 role=menu 容器）内时第一语义是关菜单，
        // 网格不动选区——React 合成事件的 stopPropagation 对同节点早注册的原生
        // document 监听来不及生效，靠目标上下文判定（验收 P2-2）
        const escTarget = event.target as HTMLElement | null
        if (escTarget?.closest?.('[role="menu"]')) return
        applySelection(null)
        return
      }
      // Delete/Backspace 清空选区（编辑模式；批量通道内锁定格自动跳过）
      if ((event.key === 'Delete' || event.key === 'Backspace') && editing?.onBatchEdit) {
        if (inField) return
        if (!selRef.current) return
        event.preventDefault()
        handleClearSelectionRef.current()
        return
      }
      // F2 进入编辑态（编辑表面）；输入框内按键不外溢
      if (event.key === 'F2' && editing) {
        if (inField) return
        const state = selRef.current
        if (!state) return
        event.preventDefault()
        startEditingRef.current(state.anchor.r, state.anchor.c, 'edit')
        return
      }
      // 捕获态导航：Enter 下移 / Tab 右移（Shift 反向），编辑进行中不拦截。
      // body 上的 Tab 保留浏览器焦点循环语义不劫持；Enter 无默认行为可安全导航。
      if (
        !editingCellRef.current &&
        (event.key === 'Enter' || event.key === 'Tab') &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        const allowNav = onGridCaptureInput || (target === document.body && event.key === 'Enter')
        if (allowNav && selRef.current) {
          event.preventDefault()
          moveActiveCell(event.key === 'Tab' ? 'right' : 'down', event.shiftKey)
          return
        }
      }
      // 直接键入进入覆盖编辑（Excel 语义）：两条入口——
      // ① 捕获输入框持有焦点（主路径）：不 preventDefault、不写值，字符插入/IME 组合
      //    自然落进输入框，覆盖语义由"捕获态值恒空"天然保证；
      // ② body 持有焦点（兜底：捕获链被外部焦点操作打断后）：preventDefault 阻止
      //    浏览器默认插入，翻转后显式写入首字符，保证确定性不依赖聚焦时序。
      // 'Process'（IME 组合首键）永不 preventDefault——组合会话必须原生延续。
      // Alt 组合全放行（系统菜单/快捷键语义），AltGr 变体是边缘取舍。
      if (editing && !inField && !editingCellRef.current && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const printable = event.key.length === 1
        const imeStart = event.key === 'Process'
        if (printable || imeStart) {
          const state = selRef.current
          if (!state) return
          const { r, c } = state.anchor
          if (isCellLocked(r, c)) {
            // 锁定格拒绝编辑：可打印键吞掉防止落进捕获框变成残留垃圾；
            // IME 无法拦截，组合残留由 input 的 onInput 清空兜底
            if (printable) event.preventDefault()
            return
          }
          // 按键焦点落在按钮/菜单等交互元素上时不劫持（工具栏操作后焦点残留在按钮上）
          const interactive = target?.closest?.('button, a[href], select, [role="button"], [role="menu"], [contenteditable="true"]')
          if (interactive) return
          if (!onGridCaptureInput) {
            // 兜底路径：捕获输入框重新接回焦点；可打印键种入首字符并 preventDefault
            // 拦截浏览器默认插入（聚焦时序竞争不可依赖），IME 首键不拦截不种入
            const input = gridInputRef.current
            if (input) {
              if (printable) input.value = event.key
              input.focus()
            }
            if (printable) event.preventDefault()
          }
          startEditingRef.current(r, c, 'overwrite')
          return
        }
      }
      if (!(event.ctrlKey || event.metaKey)) return
      const key = event.key.toLowerCase()
      // Ctrl+V：编辑模式下拦截走批量写入；剪贴板为空/无文本时静默（网格本不可输入）
      if (key === 'v' && editing?.onBatchEdit) {
        if (inField) return
        if (!selRef.current) return
        event.preventDefault()
        void handlePasteClipboardRef.current()
        return
      }
      if (key !== 'c') return
      const state = selRef.current
      if (!state) return
      if (inField) return
      const domSel = window.getSelection()
      if (
        domSel &&
        !domSel.isCollapsed &&
        domSel.toString().length > 0 &&
        domSel.anchorNode &&
        contentRef.current &&
        !contentRef.current.contains(domSel.anchorNode)
      ) {
        return
      }
      event.preventDefault()
      copySelectionRef.current()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [applySelection, editing, isCellLocked, moveActiveCell])

  // resetKey 变化（切 sheet）时编辑态一并取消
  useEffect(() => {
    cancelEditingRef.current()
  }, [resetKey])

  // 编辑器定位：编辑态翻转时按目标单元格 rect 换算 contentRef 相对坐标。
  // useLayoutEffect 保证同帧绘制前落位，无闪烁；编辑中途选区不变，无需跟随重测。
  useLayoutEffect(() => {
    if (!editingCell) return
    const container = contentRef.current
    const input = gridInputRef.current
    if (!container || !input) return
    const td = container.querySelector<HTMLElement>(`[data-rc="${editingCell.r}:${editingCell.c}"]`)
    if (!td) return
    const hostRect = container.getBoundingClientRect()
    const cellRect = td.getBoundingClientRect()
    input.style.left = `${cellRect.left - hostRect.left}px`
    input.style.top = `${cellRect.top - hostRect.top}px`
    input.style.width = `${cellRect.width}px`
    input.style.height = `${cellRect.height}px`
  }, [editingCell])

  // 滚动即提交：编辑输入框定位在容器坐标系，不随滚动内容移动；虚拟滚动（大表）
  // 会把宿主行卸载、滚动条拖动又绕开 mousedown 提交链，重定位在两条渲染路径上都
  // 不可靠——任何滚动发生时按当前值提交（数据不丢失），与失焦提交同语义。
  useEffect(() => {
    const scroller = scrollElRef.current
    if (!scroller) return
    const onScroll = (): void => {
      if (!editingCellRef.current) return
      const cur = editingCellRef.current
      void commitEditingRef.current(cur.r, cur.c, gridInputRef.current?.value ?? '')
    }
    scroller.addEventListener('scroll', onScroll)
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [isLargeTable, resetKey])

  // ---- 点选/拖选/扩选入口：容器级事件委托，按命中元素角色分发 ----
  const handleGridMouseDown = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      if (event.button !== 0) return
      const target = event.target as HTMLElement
      // 编辑中的输入框内部交互不触发选区机器
      if (target.closest('[data-cell-editor]')) return
      // 点击非交互元素时夺取浏览器默认焦点行为：网格内容不可聚焦，
      // 默认会把焦点丢到 body，捕获输入框的键入承接就此失效——preventDefault 后
      // 焦点原地不动，再由我们显式交给捕获输入框（编辑模式下才需要键入承接，
      // 只读网格保持原行为不动焦点）
      const interactive = target.closest('input, textarea, select, button, a[href], [role="button"], [contenteditable="true"]')
      const captureFocus = !!editingRef.current && !interactive
      if (captureFocus) {
        event.preventDefault()
        gridInputRef.current?.focus()
      }
      // 焦点未移走的点击在这里提交编辑；落在交互元素（按钮/输入框）上的点击浏览器
      // 会自然触发 blur，由 blur 通道负责提交——两条通道以 editingCellRef 去重，
      // 同时走会重复入账撤销历史
      if (editingCellRef.current && captureFocus) {
        const input = gridInputRef.current
        const cur = editingCellRef.current
        void commitEditingRef.current(cur.r, cur.c, input?.value ?? '')
      }

      const corner = target.closest('[data-corner]')
      if (corner) {
        applySelection({
          anchor: { r: 0, c: 0 },
          focus: { r: rows.length - 1, c: colCount - 1 }
        })
        return
      }

      const colHdr = target.closest('[data-colhdr]') as HTMLElement | null
      if (colHdr) {
        const c = parseInt(colHdr.getAttribute('data-colhdr') ?? '', 10)
        if (Number.isNaN(c)) return
        const anchor: CellPoint =
          event.shiftKey && selRef.current
            ? { r: 0, c: selRef.current.anchor.c }
            : { r: 0, c }
        applySelection({ anchor, focus: { r: rows.length - 1, c } })
        dragModeRef.current = 'col'
        dragPointerRef.current = { x: event.clientX, y: event.clientY }
        return
      }

      const rowHdr = target.closest('[data-rowhdr]') as HTMLElement | null
      if (rowHdr) {
        const r = parseInt(rowHdr.getAttribute('data-rowhdr') ?? '', 10)
        if (Number.isNaN(r)) return
        const anchor: CellPoint =
          event.shiftKey && selRef.current
            ? { r: selRef.current.anchor.r, c: 0 }
            : { r, c: 0 }
        applySelection({ anchor, focus: { r, c: colCount - 1 } })
        dragModeRef.current = 'row'
        dragPointerRef.current = { x: event.clientX, y: event.clientY }
        return
      }

      const cell = target.closest('[data-rc]') as HTMLElement | null
      if (cell) {
        const point = parseCellKey(cell.getAttribute('data-rc'))
        if (!point) return
        if (event.shiftKey && selRef.current) {
          applySelection({ anchor: selRef.current.anchor, focus: point })
          return
        }
        applySelection({ anchor: point, focus: point })
        dragModeRef.current = 'cell'
        dragPointerRef.current = { x: event.clientX, y: event.clientY }
      }
    },
    [applySelection, rows.length, colCount]
  )

  const commitEditingRef = useRef(commitEditing)
  commitEditingRef.current = commitEditing

  // 双击进入编辑态（Excel 语义）；锁定格静默拒绝
  const handleGridDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      if (!editing) return
      const target = event.target as HTMLElement
      if (target.closest('[data-cell-editor]')) return
      const cell = target.closest('[data-rc]') as HTMLElement | null
      if (!cell) return
      const point = parseCellKey(cell.getAttribute('data-rc'))
      if (point) startEditing(point.r, point.c, 'edit')
    },
    [editing, startEditing]
  )

  const handleGridContextMenu = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      // 右键落在选区外时先改选该格再弹菜单（Excel 语义）；落在选区内保持原选区
      const target = event.target as HTMLElement

      // 编辑模式：行/列表头右键弹结构菜单，单元格右键弹编辑菜单，
      // 不走 AI 划词链路（其动作目标是选中文本，不是网格坐标）
      if (editing) {
        const colHdr = target.closest('[data-colhdr]') as HTMLElement | null
        if (colHdr) {
          const c = parseInt(colHdr.getAttribute('data-colhdr') ?? '', 10)
          if (Number.isNaN(c)) return
          const range = selectionRangeRef.current
          const inside = range !== null && c >= range.minC && c <= range.maxC
          if (!inside) applySelection({ anchor: { r: 0, c }, focus: { r: rows.length - 1, c } })
          event.preventDefault()
          event.stopPropagation()
          openColHeaderMenuRef.current(event.clientX, event.clientY, c)
          return
        }
        const rowHdr = target.closest('[data-rowhdr]') as HTMLElement | null
        if (rowHdr) {
          const r = parseInt(rowHdr.getAttribute('data-rowhdr') ?? '', 10)
          if (Number.isNaN(r)) return
          const range = selectionRangeRef.current
          const inside = range !== null && r >= range.minR && r <= range.maxR
          if (!inside) applySelection({ anchor: { r, c: 0 }, focus: { r, c: colCount - 1 } })
          event.preventDefault()
          event.stopPropagation()
          openRowHeaderMenuRef.current(event.clientX, event.clientY, r)
          return
        }
        const editCell = target.closest('[data-rc]') as HTMLElement | null
        if (editCell) {
          const point = parseCellKey(editCell.getAttribute('data-rc'))
          const range = selectionRangeRef.current
          const inside =
            point !== null &&
            range !== null &&
            point.r >= range.minR &&
            point.r <= range.maxR &&
            point.c >= range.minC &&
            point.c <= range.maxC
          if (point && !inside) applySelection({ anchor: point, focus: point })
          if (!point) return
          event.preventDefault()
          event.stopPropagation()
          openCellMenuRef.current(event.clientX, event.clientY)
          return
        }
        return
      }

      const cell = target.closest('[data-rc]') as HTMLElement | null
      if (cell) {
        const point = parseCellKey(cell.getAttribute('data-rc'))
        const range = selectionRangeRef.current
        const inside =
          point !== null &&
          range !== null &&
          point.r >= range.minR && point.r <= range.maxR &&
          point.c >= range.minC && point.c <= range.maxC
        if (point && !inside) {
          applySelection({ anchor: point, focus: point })
        }
      }
      selectionAi.onContextMenu(event)
    },
    [applySelection, selectionAi, editing, rows.length, colCount]
  )

  // ---- 渲染样式计算 ----
  const inSelection = useCallback(
    (r: number, c: number): boolean => {
      const range = selectionRange
      if (!range) return false
      return r >= range.minR && r <= range.maxR && c >= range.minC && c <= range.maxC
    },
    [selectionRange]
  )

  // 选中范围的周圈绿框：按单元格所在边缘拼 inset box-shadow（活动格自带完整框）
  const frameShadow = useCallback(
    (r: number, c: number): string => {
      const range = selectionRange
      if (!range || !inSelection(r, c)) return ''
      const parts: string[] = []
      const green = '#107c41'
      if (r === range.minR) parts.push(`inset 0 1px 0 0 ${green}`)
      if (r === range.maxR) parts.push(`inset 0 -1px 0 0 ${green}`)
      if (c === range.minC) parts.push(`inset 1px 0 0 0 ${green}`)
      if (c === range.maxC) parts.push(`inset -1px 0 0 0 ${green}`)
      return parts.join(', ')
    },
    [selectionRange, inSelection]
  )

  const isAnchorCell = useCallback(
    (r: number, c: number): boolean => {
      const state = sel
      return !!state && state.anchor.r === r && state.anchor.c === c
    },
    [sel]
  )

  const colHeaderSelected = useCallback(
    (c: number): boolean => {
      const range = selectionRange
      return !!range && c >= range.minC && c <= range.maxC
    },
    [selectionRange]
  )
  const rowHeaderSelected = useCallback(
    (r: number): boolean => {
      const range = selectionRange
      return !!range && r >= range.minR && r <= range.maxR
    },
    [selectionRange]
  )

  // 注意：背景色不进 base class——Tailwind 类冲突时生效方取决于 CSS 生成顺序而非
  // className 书写顺序（构建产物中 .bg-white 排在 .bg-[#e9e9e9] 之后曾导致选区
  // 灰色遮罩被覆盖丢失）。每种状态必须且只能输出一个背景类。
  const cellBaseClass =
    `border ${
      readerSurface
        ? 'border-black/10 reader-dark:border-white/10'
        : 'border-black/10 dark:border-white/10'
    } px-2 py-1 text-body whitespace-nowrap overflow-hidden text-ellipsis cursor-cell`
  const chromeBaseClass =
    `border ${
      readerSurface
        ? 'border-black/10 reader-dark:border-white/10'
        : 'border-black/10 dark:border-white/10'
    } px-1 py-1 text-label text-center text-text-secondary font-normal select-none cursor-cell relative`

  const dataCellProps = useCallback(
    (r: number, c: number): { rc: string; className: string; boxShadow?: string; inline?: React.CSSProperties } => {
      const selected = inSelection(r, c)
      const anchor = isAnchorCell(r, c)
      const shadow = anchor ? 'inset 0 0 0 2px #107c41' : frameShadow(r, c)
      const locked = editing ? isCellLocked(r, c) : false
      const inline = editing?.cellMeta ? cellInlineStyleOf(editing.cellMeta[`${r}:${c}`]?.style) : undefined
      // 选区高亮优先于填充色（Excel 同样以选区渲染盖住填充），文字色/字重等保留
      if (selected && inline && inline.backgroundColor !== undefined) {
        delete inline.backgroundColor
      }
      // 锁定格灰显优先于字体色（规格审计 P2-4）：inline color 会盖掉 text-black/35
      // 让锁定视觉提示失效；填充色保留（锁定语义在文字维度）
      if (locked && inline && inline.color !== undefined) {
        delete inline.color
      }
      return {
        rc: `${r}:${c}`,
        className: `${cellBaseClass} ${
          readerSurface
            ? selected && !anchor
              ? 'bg-[#e9e9e9] reader-dark:bg-white/[0.14]'
              : 'bg-transparent'
            : selected && !anchor
              ? 'bg-[#e9e9e9] dark:bg-white/[0.14]'
              : 'bg-white dark:bg-gray-900'
        }${locked ? (readerSurface ? ' text-black/35 reader-dark:text-white/35' : ' text-black/35 dark:text-white/35') : ''}`,
        boxShadow: shadow || undefined,
        inline
      }
    },
    [inSelection, isAnchorCell, frameShadow, cellBaseClass, editing, isCellLocked]
  )

  const colHeaderClass = useCallback(
    (c: number): string =>
      `${chromeBaseClass} sticky top-0 z-10 ${
        readerSurface
          ? colHeaderSelected(c)
            ? 'bg-[#d4d4d4] text-[#107c41] font-semibold reader-dark:bg-white/[0.18]'
            : 'bg-[#f3f3f3] text-text-secondary reader-dark:bg-gray-800'
          : colHeaderSelected(c)
            ? 'bg-[#d4d4d4] text-[#107c41] font-semibold dark:bg-white/[0.18]'
            : 'bg-[#f3f3f3] dark:bg-gray-800'
      }`,
    [colHeaderSelected, chromeBaseClass, readerSurface]
  )

  const rowHeaderClass = useCallback(
    (r: number): string =>
      `${chromeBaseClass} sticky left-0 z-[5] ${
        readerSurface
          ? rowHeaderSelected(r)
            ? 'bg-[#d4d4d4] text-[#107c41] font-semibold reader-dark:bg-white/[0.18]'
            : 'bg-[#f3f3f3] text-text-secondary reader-dark:bg-gray-800'
          : rowHeaderSelected(r)
            ? 'bg-[#d4d4d4] text-[#107c41] font-semibold dark:bg-white/[0.18]'
            : 'bg-[#f3f3f3] dark:bg-gray-800'
      }`,
    [rowHeaderSelected, chromeBaseClass, readerSurface]
  )

  const cornerClass = `border ${
    readerSurface
      ? 'border-black/10 reader-dark:border-white/10 bg-[#f3f3f3] reader-dark:bg-gray-800'
      : 'border-black/10 dark:border-white/10 bg-[#f3f3f3] dark:bg-gray-800'
  } sticky left-0 top-0 z-20 cursor-cell select-none`

  const largeTableComponents = useMemo(
    () => ({
      Table: (tableProps: React.ComponentProps<'table'>) => (
        <table
          {...tableProps}
          style={{ ...(tableProps.style ?? {}), tableLayout: 'fixed', width: totalWidth, borderCollapse: 'collapse' }}
        />
      ),
      // 文件行高反射（大表虚拟滚动路径）：行高是数据的一部分，与合并忽略不同——
      // tr height 只是最小高度约束，不破坏虚拟行模型。
      TableRow: (rowProps: React.ComponentProps<'tr'> & { 'data-index'?: number }) => {
        const index = rowProps['data-index']
        const height = typeof index === 'number' ? rowHeightPx(index) : undefined
        return <tr {...rowProps} style={{ ...(rowProps.style ?? {}), ...(height ? { height } : {}) }} />
      }
    }),
    [totalWidth, rowHeightPx]
  )

  return (
    <div
      ref={contentRef}
      className={`w-full h-full select-none relative ${
        readerSurface ? 'reader-canvas-surface' : 'bg-white dark:bg-gray-900'
      }`}
      data-workbench-editor="true"
      onMouseDown={handleGridMouseDown}
      onMouseUp={selectionAi.onMouseUp}
      onContextMenu={handleGridContextMenu}
      onDoubleClick={handleGridDoubleClick}
    >
      {isLargeTable ? (
        <TableVirtuoso
          className="w-full h-full"
          data={rows}
          components={largeTableComponents}
          scrollerRef={(el) => {
            scrollElRef.current = (el as HTMLElement | null) ?? null
          }}
          fixedHeaderContent={() => (
            <tr>
              <th data-corner="true" className={cornerClass} style={{ width: ROW_NUMBER_WIDTH }} />
              {Array.from({ length: colCount }, (_, c) => (
                <th key={c} data-colhdr={String(c)} className={colHeaderClass(c)} style={{ width: columnWidths[c] }}>
                  {columnLetter(c)}
                  {renderResizeStrip('col', c)}
                </th>
              ))}
            </tr>
          )}
          itemContent={(index, row) => (
            <>
              <th data-rowhdr={String(index)} className={rowHeaderClass(index)} style={{ width: ROW_NUMBER_WIDTH }}>
                {index + 1}
                {renderResizeStrip('row', index)}
              </th>
              {Array.from({ length: colCount }, (_, c) => {
                const cellProps = dataCellProps(index, c)
                return (
                  <td
                    key={c}
                    data-rc={cellProps.rc}
                    className={`${cellProps.className} relative`}
                    style={{ width: columnWidths[c], boxShadow: cellProps.boxShadow, ...cellProps.inline }}
                    title={needsTitle(row[c] ?? '') ? row[c] : undefined}
                  >
                    {row[c] ?? ''}
                  </td>
                )
              })}
            </>
          )}
        />
      ) : (
        <div
          ref={(el) => {
            scrollElRef.current = el
          }}
          className="w-full h-full overflow-auto"
        >
          <table style={{ width: totalWidth, tableLayout: 'fixed', borderCollapse: 'collapse' }}>
            <colgroup>
              <col style={{ width: ROW_NUMBER_WIDTH }} />
              {columnWidths.map((width, index) => (
                <col key={index} style={{ width }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th data-corner="true" className={cornerClass} style={{ width: ROW_NUMBER_WIDTH }} />
                {Array.from({ length: colCount }, (_, c) => (
                  <th key={c} data-colhdr={String(c)} className={colHeaderClass(c)} style={{ width: columnWidths[c] }}>
                    {columnLetter(c)}
                    {renderResizeStrip('col', c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r} style={(() => {
                  const height = rowHeightPx(r)
                  return height ? { height } : undefined
                })()}>
                  <th data-rowhdr={String(r)} className={rowHeaderClass(r)} style={{ width: ROW_NUMBER_WIDTH }}>
                    {r + 1}
                    {renderResizeStrip('row', r)}
                  </th>
                  {Array.from({ length: colCount }, (_, c) => {
                    if (mergeRenderLookup?.covered.has(`${r}:${c}`)) return null
                    const span = mergeRenderLookup?.anchorSpans.get(`${r}:${c}`)
                    const text = row?.[c] ?? ''
                    const cellProps = dataCellProps(r, c)
                    return (
                      <td
                        key={c}
                        data-rc={cellProps.rc}
                        colSpan={span?.colSpan}
                        rowSpan={span?.rowSpan}
                        className={`${cellProps.className} relative`}
                        style={
                          cellProps.boxShadow || cellProps.inline
                            ? { boxShadow: cellProps.boxShadow, ...cellProps.inline }
                            : undefined
                        }
                        title={needsTitle(text) ? text : undefined}
                      >
                        {text}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {selectionAi.overlay}

      {/* 统一捕获输入框（web 表格行业通行模式，Google Sheets/ag-Grid 同构）：
          捕获态——编辑模式下点击单元格即聚焦于此，透明悬于左上角，键入/IME 组合
          天然落入其中；编辑态——同元素原位放大覆盖目标单元格成为编辑器，焦点零移动。
          覆盖语义由"捕获态值恒为空"保证：直接键入的第一个字符就是覆盖后的完整内容。
          IME 组合中途的 Enter/Tab/Esc 归输入法（isComposing 守卫），不触发提交/取消。 */}
      {editing && (
        <div className="absolute inset-0 overflow-hidden pointer-events-none z-10">
          <input
            ref={gridInputRef}
            {...(editingCell ? {} : { 'data-grid-input': '' })}
            data-cell-editor="true"
            className={
              editingCell
                ? 'absolute text-body px-1.5 py-0.5 bg-white dark:bg-gray-900 reader-dark:bg-[#1e1e1e] outline-none border-2 border-[#107c41] box-border pointer-events-auto z-20'
                : 'absolute opacity-0 pointer-events-none left-0 top-0 h-px w-px p-0 border-0'
            }
            onInput={() => {
              // 捕获态残留清空：IME 对锁定格的组合无法被 keydown 拦截（Process 不
              // preventDefault），组合结束后以 input 事件形式落字——捕获态任何内容
              // 都是非法残留，立即清掉防止污染下一次键入
              if (!editingCellRef.current && gridInputRef.current) {
                gridInputRef.current.value = ''
              }
            }}
            onKeyDown={(event) => {
              // 编辑态专属：Enter 提交并下移、Tab 提交并右移、Esc 取消。
              // IME 组合期间的按键归输入法处理（isComposing），不触发网格语义。
              // 捕获态按键一概不拦截：冒泡到 document 统一处理（含键入翻转/导航）。
              const cur = editingCellRef.current
              if (!cur) return
              if (event.key === 'Enter' || event.key === 'Tab' || event.key === 'Escape') {
                event.stopPropagation()
              }
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Enter') {
                event.preventDefault()
                void commitEditingRef.current(cur.r, cur.c, event.currentTarget.value, 'down')
              } else if (event.key === 'Tab') {
                event.preventDefault()
                void commitEditingRef.current(cur.r, cur.c, event.currentTarget.value, 'right')
              } else if (event.key === 'Escape') {
                event.preventDefault()
                cancelEditingRef.current()
              }
            }}
            onBlur={(event) => {
              // 焦点真正离开网格（点击其他面板/窗口失焦）时按失焦语义提交；
              // 网格内部点击已被 mousedown preventDefault 拦截焦点迁移，不会走到这里
              if (editingCellRef.current) {
                const cur = editingCellRef.current
                void commitEditingRef.current(cur.r, cur.c, event.currentTarget.value)
              }
            }}
            onMouseDown={(event) => event.stopPropagation()}
          />
        </div>
      )}

      {editing && editMenu && <WorkbenchGridEditMenu x={editMenu.x} y={editMenu.y} items={editMenu.items} onClose={closeEditMenu} />}

      {editing && sizeModal && (
        <Modal open onClose={() => setSizeModal(null)} size="sm" variant="glass" className="p-5 text-body">
          <div>
            <h3 className="text-title font-semibold text-text-primary">
              {sizeModal.axis === 'row' ? '行高' : '列宽'}
            </h3>
            <input
              autoFocus
              value={sizeInput}
              onChange={(event) => setSizeInput(event.target.value)}
              onKeyDown={(event) => {
                event.stopPropagation()
                if (event.key !== 'Enter') return
                event.preventDefault()
                submitSizeModal()
              }}
              placeholder={sizeModal.axis === 'row' ? '磅，留空恢复默认' : '字符宽，留空恢复默认'}
              className="mt-3 w-full rounded-lg border border-black/10 bg-white px-2.5 py-1.5 text-body outline-none focus:border-primary dark:border-white/10 dark:bg-gray-900"
            />
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setSizeModal(null)}
                className="rounded-lg px-3 py-1.5 text-body font-medium text-text-secondary transition-colors hover:bg-black/5 dark:hover:bg-white/5"
              >
                取消
              </button>
              <button
                type="button"
                onClick={submitSizeModal}
                className="rounded-lg bg-primary-fill px-3 py-1.5 text-body font-medium text-white shadow-sm transition-colors hover:bg-primary-fill/90"
              >
                确定
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
)

WorkbenchDataTable.displayName = 'WorkbenchDataTable'

export default WorkbenchDataTable
