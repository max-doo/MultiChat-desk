/// <reference lib="webworker" />
/**
 * xlsx 解析 Worker。
 * 大表 XML 解包与字符串处理在主线程会造成可感卡顿，因此 read 与 sheet_to_json
 * 全部在这里完成；workbook 常驻 worker 内存不回传主线程，
 * sheet 按 index 惰性 JSON 化（sheet_to_json 是全量字符串化，惰性避免打开即解析所有 sheet）。
 * 协议与 gitDiff.worker 同款：seq 回显供主线程乱序丢弃，异常统一回传 error 不悬挂。
 *
 * 编辑会话（2026-11-30，见 docs/workbench/workbench-xlsx-editing-impl.md）：
 * 同一 worker 内持有编辑态——原始字节、类型化基线（v/t/f/z + 样式索引 + 保护探测）、
 * 逐单元格编辑收集与 genoffice xlsx-gateway 的 patch 装配、保存验证链。
 * 渲染层只做网格交互与 IPC 落盘；worker 是编辑真值的唯一持有者。
 */
import * as XLSX from '@e965/xlsx'
import JSZip from 'jszip'
import {
  applyCellEditsToXlsx,
  assertOnlyTouchedEntriesChanged,
  isDateFormatCode,
  type CellEdit
} from '../../../main/vendor/genoffice/xlsx-gateway/src/gateway/xlsx-gateway'
import { readSheetProtection } from '../../../main/vendor/genoffice/xlsx-gateway/src/gateway/xlsx-protection'
import { decodeXmlText } from '../../../main/vendor/genoffice/xlsx-gateway/src/gateway/xlsx-escapes'
import { parseStylesheetFormats } from '../../../main/vendor/genoffice/xlsx-gateway/src/gateway/xlsx-style-read'
import { resolvedStyleEntries } from '../../../main/vendor/genoffice/xlsx-gateway/src/gateway/xlsx-style-entries'
import { resolveStyleColor, DEFAULT_THEME_PALETTE } from '../../../main/vendor/genoffice/xlsx-gateway/src/domain/style-color'
import type { StructuralOp } from '../../../main/vendor/genoffice/xlsx-gateway/src/gateway/xlsx-structure'

export interface XlsxMergeRange {
  s: { r: number; c: number }
  e: { r: number; c: number }
}

export type OfficeXlsxWorkerRequest =
  | { seq: number; type: 'init'; buffer: ArrayBuffer }
  | { seq: number; type: 'parseSheet'; sheetIndex: number }
  | { seq: number; type: 'probeEdit' }
  | { seq: number; type: 'typedSheet'; sheetIndex: number }
  | {
      seq: number
      type: 'applyEdit'
      sheetIndex: number
      r: number
      c: number
      /** 用户输入原文；类型推断在 worker 内完成（依赖单元格样式上下文） */
      text: string
    }
  | { seq: number; type: 'editCount' }
  | { seq: number; type: 'discardEdits' }
  | { seq: number; type: 'save' }
  | { seq: number; type: 'rebase'; buffer: ArrayBuffer }
  | {
      seq: number
      type: 'applyStructural'
      sheetIndex: number
      ops: StructuralOp[]
    }
  | {
      seq: number
      type: 'applyBatchEdits'
      sheetIndex: number
      /** text 为空串表示清空该格；逐格走与单格编辑一致的拒绝判定 */
      edits: { r: number; c: number; text: string }[]
    }
  | { seq: number; type: 'sheetStructure'; sheetIndex: number }
  | {
      seq: number
      type: 'applyStyle'
      sheetIndex: number
      /** 0 基闭区间矩形（选区矩形，UI 已按拖拽方向规整） */
      range: { startRow: number; endRow: number; startColumn: number; endColumn: number }
      style: XlsxStyleDelta
    }
  | { seq: number; type: 'undo' }
  | { seq: number; type: 'redo' }

export type OfficeXlsxWorkerResponse =
  | { seq: number; type: 'init'; ok: true; sheetNames: string[] }
  | { seq: number; type: 'init'; ok: false; error: string }
  | {
      seq: number
      type: 'parseSheet'
      ok: true
      sheetIndex: number
      rows: string[][]
      merges: XlsxMergeRange[]
      colCount: number
    }
  | { seq: number; type: 'parseSheet'; ok: false; sheetIndex: number; error: string }
  | {
      seq: number
      type: 'probeEdit'
      ok: true
      editable: boolean
      /** 工作簿级保护：不开放编辑入口 */
      workbookLocked: boolean
      /** 每张 sheet 是否受保护（受保护不等于全锁——按单元格 locked 位判定） */
      protectedSheets: boolean[]
    }
  | { seq: number; type: 'probeEdit'; ok: false; error: string }
  | {
      seq: number
      type: 'typedSheet'
      ok: true
      sheetIndex: number
      /** 稀疏类型化元数据：key "r:c"（0 基）；空格/普通文本无条目 */
      cells: Record<string, XlsxTypedCellMeta>
      /** 结构操作权限位（sheet 未受保护时全 true） */
      structurePerms: XlsxStructurePerms
    }
  | { seq: number; type: 'typedSheet'; ok: false; sheetIndex: number; error: string }
  | {
      seq: number
      type: 'applyEdit'
      ok: true
      editCount: number
      display: string
      /** 推断终值的 meta 增量：渲染层同步复制通道用（与 typedSheet pending 叠加同源） */
      editMeta: { v: string | number | boolean; date?: boolean } | { cleared: true; date?: boolean }
      canUndo: boolean
      canRedo: boolean
    }
  | { seq: number; type: 'applyEdit'; ok: false; error: string; rejected?: boolean }
  | { seq: number; type: 'editCount'; ok: true; editCount: number }
  | { seq: number; type: 'discardEdits'; ok: true }
  | { seq: number; type: 'save'; ok: true; bytes: Uint8Array; noop: boolean }
  | { seq: number; type: 'save'; ok: false; error: string }
  | { seq: number; type: 'rebase'; ok: true }
  | { seq: number; type: 'rebase'; ok: false; error: string }
  | {
      seq: number
      type: 'applyStructural'
      ok: true
      /** 结构脏标记：烘焙成功后即有未保存内容 */
      structuralDirty: boolean
      canUndo: boolean
      canRedo: boolean
    }
  | { seq: number; type: 'applyStructural'; ok: false; error: string; rejected?: boolean }
  | {
      seq: number
      type: 'applyBatchEdits'
      ok: true
      applied: number
      skipped: number
      /** 按主因分类的跳过计数（合并覆盖 / 保护锁定 / 超规模截断），供 UI 反馈细分 */
      skippedCovered: number
      skippedLocked: number
      skippedLimit: number
      editCount: number
      canUndo: boolean
      canRedo: boolean
    }
  | { seq: number; type: 'applyBatchEdits'; ok: false; error: string }
  | {
      seq: number
      type: 'sheetStructure'
      ok: true
      sheetIndex: number
      /** 稀疏行高（磅），键为 0 基行号；缺失表示默认 */
      rowHeights: Record<string, number>
      /** 稀疏列宽（字符宽度），键为 0 基列号；缺失表示默认 */
      colWidths: Record<string, number>
      perms: XlsxStructurePerms
    }
  | { seq: number; type: 'sheetStructure'; ok: false; sheetIndex: number; error: string }
  | {
      seq: number
      type: 'applyStyle'
      ok: true
      editCount: number
      canUndo: boolean
      canRedo: boolean
    }
  | { seq: number; type: 'applyStyle'; ok: false; error: string; rejected?: boolean }
  | {
      seq: number
      type: 'undo'
      ok: true
      editCount: number
      canUndo: boolean
      canRedo: boolean
    }
  | { seq: number; type: 'undo'; ok: false; error: string }
  | {
      seq: number
      type: 'redo'
      ok: true
      editCount: number
      canUndo: boolean
      canRedo: boolean
    }
  | { seq: number; type: 'redo'; ok: false; error: string }

/** 样式编辑增量（v3）：仅出现的字段生效；颜色 null 表"清除回默认"。
 *  字段集是引擎 WorkbookStyleEdit 的子集（v3 范围），键空间与 pendingEdits 相同。 */
export interface XlsxStyleDelta {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  fontSize?: number
  fontColor?: string | null
  fillColor?: string | null
  numberFormat?: string
}

/** typedSheet 回显的单元格样式快照（叠加 overlay 后的终态）；缺省值字段省略 */
export interface XlsxCellStyleEcho {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  fontSize?: number
  /** hex 大写；清除/默认/无法解析时省略 */
  fontColor?: string
  fillColor?: string
  /** 有效数字格式码（overlay 优先于基线）；General/无格式时省略 */
  formatCode?: string
}

/** 结构操作权限位：sheet 未受保护时全 true，受保护时按 sheetProtection 解析 */
export interface XlsxStructurePerms {
  insertRows: boolean
  insertCols: boolean
  deleteRows: boolean
  deleteCols: boolean
  formatRows: boolean
  formatCols: boolean
  formatCells: boolean
}

/** 类型化单元格元数据（稀疏传输；仅非平凡单元格有条目） */
export interface XlsxTypedCellMeta {
  /** 原始值（显示串在 rows 里）；空格单元格无条目 */
  v?: string | number | boolean
  t?: string
  /** 公式存在即锁定 */
  f?: boolean
  /** 公式文本（不含前导 =，SheetJS cell.f 原样；fx 展示层自补前缀） */
  fx?: string
  /** 错误值（#DIV/0! 等）锁定 */
  err?: boolean
  /** 日期样式单元格（输入日期按序列值回写） */
  date?: boolean
  /** 保护锁定（sheetProtection 开启且 xf locked 位为 1） */
  locked?: boolean
  /** 合并覆盖格（非锚点）不可编辑 */
  covered?: boolean
  /** 样式回显（v3）：含 overlay 叠加后的终态快照 */
  style?: XlsxCellStyleEcho
}

const FULL_PERMS: XlsxStructurePerms = {
  insertRows: true,
  insertCols: true,
  deleteRows: true,
  deleteCols: true,
  formatRows: true,
  formatCols: true,
  formatCells: true
}

let workbook: XLSX.WorkBook | null = null

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

// ==================== 编辑会话状态 ====================

/** 打开时原始字节（ transferable 进 worker 后持有，保存装配的基准） */
let sourceBytes: Uint8Array | null = null
/** workbook.xml / styles.xml / 各 worksheet XML 缓存（zip 只解一次） */
interface EditSessionXml {
  workbookXml: string
  stylesXml: string
  /** xl/theme/theme1.xml（缺失为空串；样式回显调色板来源） */
  themeXml: string
  /** sheet name → worksheet part path（xl/worksheets/sheetN.xml） */
  sheetPaths: string[]
  /** sheet name → worksheet XML（惰性） */
  sheetXml: Map<number, string>
  /** cellXfs 中 locked=false 的 xf 索引（默认全 locked） */
  unlockedXfs: Set<number>
  workbookLocked: boolean
  date1904: boolean
  /** sheetProtection 逐 sheet 探测结果（null=无保护元素） */
  sheetProtected: boolean[]
  /** v3 样式回显的派生解析（惰性，随 epoch 失效——sessionXml 整体置 null） */
  styleInfo?: EditSessionStyleInfo
}

interface EditSessionStyleInfo {
  fonts: FontProps[]
  xfNumFmtIds: number[]
  customNumFmts: Map<number, string>
  formats: ReturnType<typeof parseStylesheetFormats>
  /** theme 索引序调色板：文档实际主题，解析失败回退引擎默认 */
  palette: readonly string[]
  /** HLS tint 换算逐格重复成本高（大表 typedSheet），按颜色身份缓存 */
  colorCache: Map<string, string>
}
let sessionXml: EditSessionXml | null = null

/** 一条单元格编辑（worker 内类型推断后的终态） */
interface PendingEdit {
  value: string | number | boolean | null
  /** 需要机制性补日期 numFmt（输入为日期且单元格无日期样式） */
  dateFmt: 'date' | 'datetime' | null
}
/** key `${sheetIndex}:${r}:${c}`；编辑与"改回原值"在此对冲，保存时净额导出 */
const pendingEdits = new Map<string, PendingEdit>()

/** 挂起样式编辑（v3，见 v3 实施文档 §2）：键空间与 pendingEdits 相同，
 *  同格字段级 merge（后写覆盖前写同名字段），颜色 null 是"清除"终态。
 *  不做与基线等价的净额对冲（显式同值仍记账，比较逻辑不可靠且代价可忽略）。 */
const pendingStyleEdits = new Map<string, XlsxStyleDelta>()

/** 结构脏标记：任一 epoch 烘焙（结构操作）成功后置位，rebase/init 复位。
 *  语义见 docs/workbench/workbench-xlsx-editing-v2-impl.md 2.3：烘焙过的会话
 *  save 不再走空编辑短路。 */
let structuralDirty = false

// ---- 撤销/重做（v3，见 v3 实施文档 §3）：线性 checkpoint 日志 ----

interface UndoCheckpoint {
  /** 当前 epoch 字节（不可变，快照只存引用零拷贝） */
  bytes: Uint8Array
  edits: [string, PendingEdit][]
  styleEdits: [string, XlsxStyleDelta][]
  dirty: boolean
}

const UNDO_MAX_STEPS = 30
const UNDO_MAX_BYTES = 64 * 1024 * 1024
const undoStack: UndoCheckpoint[] = []
const redoStack: UndoCheckpoint[] = []
/** 字节预算按唯一 bytes 引用精确记账（规格审计 P1-3）：快照间共享引用是常态
 *  （样式/值编辑零字节增量），全量累加会让 5MB 文件第 ~13 步就被逐出，
 *  用户得不到规格承诺的 30 步。引用计数增减与入出栈严格配对。 */
let undoBytes = 0
const undoBytesRefs = new Map<Uint8Array, number>()

function trackBytes(bytes: Uint8Array, delta: 1 | -1): void {
  const count = (undoBytesRefs.get(bytes) ?? 0) + delta
  if (count <= 0) {
    undoBytesRefs.delete(bytes)
    undoBytes -= bytes.length
  } else {
    if (!undoBytesRefs.has(bytes)) undoBytes += bytes.length
    undoBytesRefs.set(bytes, count)
  }
}

function snapshotState(): UndoCheckpoint {
  if (!sourceBytes) throw new Error('编辑会话未初始化')
  return {
    bytes: sourceBytes,
    edits: [...pendingEdits],
    styleEdits: [...pendingStyleEdits],
    dirty: structuralDirty
  }
}

/** 浅层逐键状态等价判定（净变化记账，评审 I5）：引用相同或条目逐项相等 */
function statesEqual(a: UndoCheckpoint, b: UndoCheckpoint): boolean {
  if (a.bytes !== b.bytes || a.dirty !== b.dirty) return false
  if (a.edits.length !== b.edits.length || a.styleEdits.length !== b.styleEdits.length) return false
  const editMap = new Map(a.edits)
  for (const [key, value] of b.edits) {
    const other = editMap.get(key)
    if (!other || other.value !== value.value || other.dateFmt !== value.dateFmt) return false
  }
  const styleMap = new Map(a.styleEdits)
  for (const [key, value] of b.styleEdits) {
    const other = styleMap.get(key)
    if (!other) return false
    if (
      other.bold !== value.bold ||
      other.italic !== value.italic ||
      other.underline !== value.underline ||
      other.fontSize !== value.fontSize ||
      other.fontColor !== value.fontColor ||
      other.fillColor !== value.fillColor ||
      other.numberFormat !== value.numberFormat
    ) {
      return false
    }
  }
  return true
}

/** mutation 成功后记账：执行前快照 pre 与当前状态有净变化才压栈，redo 随之清空 */
function recordUndoCheckpoint(pre: UndoCheckpoint): void {
  if (statesEqual(pre, snapshotState())) return
  // redo 栈废弃 entries 的字节引用先去跟踪（新 mutation 清空 redo），
  // 否则 undoBytes 只涨不跌且预算判断吃到幽灵字节
  for (const entry of redoStack) trackBytes(entry.bytes, -1)
  redoStack.length = 0
  undoStack.push(pre)
  trackBytes(pre.bytes, 1)
  while (undoStack.length > UNDO_MAX_STEPS || undoBytes > UNDO_MAX_BYTES) {
    const dropped = undoStack.shift()
    if (!dropped) break
    trackBytes(dropped.bytes, -1)
  }
}

function clearUndoHistory(): void {
  undoStack.length = 0
  redoStack.length = 0
  undoBytes = 0
  undoBytesRefs.clear()
}

/**
 * 快照恢复（undo/redo 共用）：替换四件套后按恢复字节重解析基线。
 * 恢复不经权限校验（撤销的是本会话已校验过的操作）。
 * 无条件置脏（评审 B1，Excel 语义）：恢复的快照可能恰为干净态
 * （空 pending + dirty=false），按原值恢复会让"内存≠磁盘"不可落盘、
 * 离开守卫静默丢失撤销意图——干净状态只凭 rebase/init 确立。
 */
async function restoreCheckpoint(target: UndoCheckpoint): Promise<void> {
  workbook = XLSX.read(target.bytes, { type: 'array', cellNF: true })
  sourceBytes = target.bytes
  sessionXml = null
  sheetXmlCache.clear()
  pendingEdits.clear()
  for (const [key, value] of target.edits) pendingEdits.set(key, value)
  pendingStyleEdits.clear()
  for (const [key, value] of target.styleEdits) pendingStyleEdits.set(key, value)
  structuralDirty = true
}

function resetEditSession(clearHistory = true): void {
  sourceBytes = null
  sessionXml = null
  pendingEdits.clear()
  pendingStyleEdits.clear()
  structuralDirty = false
  if (clearHistory) clearUndoHistory()
}

// ---- OOXML 包内元数据解析（保护/样式索引/路径映射），只在编辑链路使用 ----

function readAttr(tag: string, name: string): string | undefined {
  return new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]
}

function decodeAttr(value: string): string {
  return decodeXmlText(value)
}

/** cellXfs 各 xf 的 locked 位：locked 默认 1，仅显式 locked="0"/"false" 解锁 */
function parseUnlockedXfs(stylesXml: string): Set<number> {
  const unlocked = new Set<number>()
  // mc-aware 条目计数（规格审计 P2-3 统一口径）：Hancom 的 mc:AlternateContent
  // 包装算一个条目读 Fallback——朴素正则会让索引与样式回显解析互相错位。
  const cellXfs = sectionInnerOf(stylesXml, 'cellXfs')
  const entries = resolvedStyleEntries(cellXfs, 'xf')
  entries.forEach((xf, index) => {
    const prot = /<protection\b[^>]*\/>/.exec(xf)?.[0] ?? ''
    const locked = readAttr(prot, 'locked')
    if (locked === '0' || locked === 'false') unlocked.add(index)
  })
  return unlocked
}

// ---- v3 样式回显解析（typedSheet style 字段）----
// 复用引擎设施：parseStylesheetFormats（xf→fillId/fontId、fill、字体色）+
// resolvedStyleEntries（mc:AlternateContent 感知——Hancom 文件朴素正则会索引错位）。
// font 的粗/斜/下划线/字号为增量补充解析（引擎未读取侧）。

interface FontProps {
  bold: boolean
  italic: boolean
  underline: boolean
  size?: number
}

/** OOXML 布尔元素：<b/> 或 <b val="1"/> 为真；<b val="0"/false"/> 显式为假；缺席为假 */
function boolElement(entry: string, tag: string): boolean {
  const match = new RegExp(`<${tag}\\b[^>]*/?>`).exec(entry)
  if (!match) return false
  const val = /\bval="([^"]*)"/.exec(match[0])?.[1]
  return val === undefined || val === '1' || val === 'true'
}

function sectionInnerOf(xml: string, tag: string): string {
  return new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`).exec(xml)?.[1] ?? ''
}

function parseFontProps(stylesXml: string): FontProps[] {
  return resolvedStyleEntries(sectionInnerOf(stylesXml, 'fonts'), 'font').map((font) => {
    const sizeAttr = /<sz\b[^>]*\bval="([^"]*)"/.exec(font)?.[1]
    const size = sizeAttr === undefined ? undefined : Number(sizeAttr)
    return {
      bold: boolElement(font, 'b'),
      italic: boolElement(font, 'i'),
      underline: boolElement(font, 'u'),
      ...(size !== undefined && Number.isFinite(size) ? { size } : {})
    }
  })
}

/** cellXfs 各 xf 的 numFmtId（显示串/有效性求值不依赖——cell.z 已由 SheetJS 提供；
 *  此处只为 formatCode 回显的空格兜底：空样式格无 cell.z 时以 xf numFmtId 映射） */
function parseXfNumFmtIds(stylesXml: string): number[] {
  return resolvedStyleEntries(sectionInnerOf(stylesXml, 'cellXfs'), 'xf').map((xf) =>
    Number(/\bnumFmtId="([^"]*)"/.exec(xf)?.[1] ?? 0)
  )
}

/** styles.xml numFmts 自定义格式表：numFmtId → formatCode（内置 id 不走此表） */
function parseCustomNumFmts(stylesXml: string): Map<number, string> {
  const map = new Map<number, string>()
  for (const entry of resolvedStyleEntries(sectionInnerOf(stylesXml, 'numFmts'), 'numFmt')) {
    const id = Number(/\bnumFmtId="([^"]*)"/.exec(entry)?.[1])
    const code = /\bformatCode="([^"]*)"/.exec(entry)?.[1]
    if (Number.isInteger(id) && code !== undefined) map.set(id, decodeXmlText(code))
  }
  return map
}

/** OOXML 内置数字格式表（v3 用到的子集；内置 id 不出现于 numFmts 表） */
const BUILTIN_FORMAT_CODES = new Map<number, string>([
  [0, 'General'],
  [1, '0'],
  [2, '0.00'],
  [3, '#,##0'],
  [4, '#,##0.00'],
  [9, '0%'],
  [10, '0.00%'],
  [49, '@']
])

/** clrScheme XML 文档序 → theme 索引序的槽位映射（与引擎 xlsx-theme.ts SCHEME_SLOTS 一致；
 *  OOXML 的 dk/lt 对与 theme 索引序互换，照搬错误顺序会让深/浅色互换） */
const THEME_SCHEME_SLOTS: readonly (readonly [string, number])[] = [
  ['dk1', 1],
  ['lt1', 0],
  ['dk2', 3],
  ['lt2', 2],
  ['accent1', 4],
  ['accent2', 5],
  ['accent3', 6],
  ['accent4', 7],
  ['accent5', 8],
  ['accent6', 9],
  ['hlink', 10],
  ['folHlink', 11]
]

/** 文档实际主题调色板（theme 索引序 hex 数组）；缺失/解析失败返回 null 由调用方回退默认 */
function parseThemePalette(themeXml: string): string[] | null {
  const scheme = /<a:clrScheme\b[^>]*>([\s\S]*?)<\/a:clrScheme>/.exec(themeXml)?.[1]
  if (!scheme) return null
  const palette: string[] = new Array(12).fill('')
  for (const [slot, index] of THEME_SCHEME_SLOTS) {
    const slotXml = new RegExp(`<a:${slot}\\b[^>]*>([\\s\\S]*?)</a:${slot}>`).exec(scheme)?.[1] ?? ''
    const hex =
      /<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/.exec(slotXml)?.[1] ??
      /<a:sysClr\b[^>]*\blastClr="([0-9A-Fa-f]{6})"/.exec(slotXml)?.[1]
    if (!hex) return null
    palette[index] = `#${hex.toUpperCase()}`
  }
  return palette
}

/** sheet 名 → worksheet part 路径映射（workbook.xml + rels 两步解析） */
function parseSheetPaths(workbookXml: string, relsXml: string): string[] {
  const paths: string[] = []
  const sheetRe = /<sheet\b[^>]*\/?>/g
  let match: RegExpExecArray | null
  while ((match = sheetRe.exec(workbookXml)) !== null) {
    const tag = match[0]
    const rid = readAttr(tag, 'r:id') ?? readAttr(tag, 'id')
    if (!rid) {
      paths.push('')
      continue
    }
    const relRe = new RegExp(`<Relationship\\b[^>]*\\bId="${rid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*/?>`)
    const relTag = relRe.exec(relsXml)?.[0] ?? ''
    const target = readAttr(relTag, 'Target')
    if (!target) {
      paths.push('')
      continue
    }
    const decoded = decodeAttr(target)
    // Target 相对 xl/workbook.xml：绝对形式 /xl/... 或相对 worksheets/sheetN.xml
    const normalized = decoded.startsWith('/')
      ? decoded.slice(1)
      : decoded.startsWith('xl/')
        ? decoded
        : `xl/${decoded}`
    paths.push(normalized)
  }
  return paths
}

/** 惰性装载编辑会话元数据（仅 probeEdit/typedSheet/applyEdit/save 触发） */
async function ensureEditSession(): Promise<EditSessionXml> {
  if (sessionXml) return sessionXml
  if (!sourceBytes) throw new Error('编辑会话未初始化')
  const zip = await JSZip.loadAsync(sourceBytes)
  const workbookEntry = zip.file('xl/workbook.xml')
  if (!workbookEntry) throw new Error('工作簿缺少 workbook.xml')
  const workbookXml = await workbookEntry.async('text')
  const relsEntry = zip.file('xl/_rels/workbook.xml.rels')
  const relsXml = relsEntry ? await relsEntry.async('text') : ''
  const stylesEntry = zip.file('xl/styles.xml')
  const stylesXml = stylesEntry ? await stylesEntry.async('text') : ''
  const themeEntry = zip.file('xl/theme/theme1.xml')
  const themeXml = themeEntry ? await themeEntry.async('text') : ''

  const sheetPaths = parseSheetPaths(workbookXml, relsXml)
  const session: EditSessionXml = {
    workbookXml,
    stylesXml,
    themeXml,
    sheetPaths,
    sheetXml: new Map(),
    unlockedXfs: parseUnlockedXfs(stylesXml),
    workbookLocked: /<workbookProtection\b[^>]*\blockStructure="(?:1|true)"/.test(workbookXml),
    date1904: /<workbookPr\b[^>]*\bdate1904="(?:1|true)"/.test(workbookXml),
    sheetProtected: []
  }
  sessionXml = session
  return session
}

/** 样式回显派生解析（惰性缓存于会话；sessionXml 随 epoch 整体失效无需额外清理） */
function styleInfoOf(session: EditSessionXml): EditSessionStyleInfo {
  if (session.styleInfo) return session.styleInfo
  const info: EditSessionStyleInfo = {
    fonts: parseFontProps(session.stylesXml),
    xfNumFmtIds: parseXfNumFmtIds(session.stylesXml),
    customNumFmts: parseCustomNumFmts(session.stylesXml),
    formats: parseStylesheetFormats(session.stylesXml),
    palette: parseThemePalette(session.themeXml) ?? DEFAULT_THEME_PALETTE,
    colorCache: new Map()
  }
  session.styleInfo = info
  return info
}

function resolveColorCached(info: EditSessionStyleInfo, color: Parameters<typeof resolveStyleColor>[0]): string {
  const key = typeof color === 'string' ? color : `t${color.theme}:${color.tint ?? 0}`
  const cached = info.colorCache.get(key)
  if (cached !== undefined) return cached
  const resolved = resolveStyleColor(color, info.palette)
  info.colorCache.set(key, resolved)
  return resolved
}

/** worksheet XML 惰性读取（保护探测与 xf 映射用）；zip 每次重新解包代价高，缓存之 */
const sheetXmlCache = new Map<number, string>()
async function worksheetXmlOf(sheetIndex: number): Promise<string> {
  const cached = sheetXmlCache.get(sheetIndex)
  if (cached !== undefined) return cached
  const session = await ensureEditSession()
  if (!sourceBytes) throw new Error('编辑会话未初始化')
  const path = session.sheetPaths[sheetIndex]
  if (!path) throw new Error(`工作表 ${sheetIndex} 缺少部件路径`)
  const zip = await JSZip.loadAsync(sourceBytes)
  const entry = zip.file(path)
  if (!entry) throw new Error(`工作表部件缺失：${path}`)
  const xml = await entry.async('text')
  sheetXmlCache.set(sheetIndex, xml)
  return xml
}

/** 单元格 ref → xf 样式索引映射（保护 locked 判定）；样式缺失默认为 0 */
function parseCellXfIndexes(worksheetXml: string): Map<string, number> {
  const map = new Map<string, number>()
  const cellRe = /<c\b[^>]*?\/?>/g
  let match: RegExpExecArray | null
  while ((match = cellRe.exec(worksheetXml)) !== null) {
    const tag = match[0]
    const ref = readAttr(tag, 'r')
    if (!ref) continue
    const s = readAttr(tag, 's')
    if (s !== undefined) map.set(ref, Number(s) || 0)
  }
  return map
}

// ---- 输入类型推断与序列转换 ----

const EXCEL_INPUT_DATE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/
const EXCEL_INPUT_DATETIME = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/

/** ISO 日期/时间 → Excel 序列值（1900 闰年 bug 与 serialDateText 同语义） */
function isoToSerial(year: number, month: number, day: number, hour: number, minute: number, second: number, date1904: boolean): number | null {
  const ms = Date.UTC(year, month - 1, day, hour, minute, second)
  if (Number.isNaN(ms)) return null
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
  let serial = (ms - epoch) / 86_400_000
  // 1900 系：serial >= 60 时序列值已含 bug 偏移无需修正；< 60 与 serialDateText 的 +1 镜像
  if (!date1904 && serial < 60) serial -= 1
  return serial
}

/** 数字输入防呆：前导零/超长数字按文本（00123、身份证、长编号语义） */
function inferTypedInput(text: string): { value: string | number | boolean | null; dateTime: boolean; isDate: boolean } {
  const trimmed = text.trim()
  if (trimmed === '') return { value: null, dateTime: false, isDate: false }
  if (/^(TRUE|FALSE)$/i.test(trimmed)) {
    return { value: trimmed.toUpperCase() === 'TRUE', dateTime: false, isDate: false }
  }
  const dateMatch = EXCEL_INPUT_DATE.exec(trimmed)
  if (dateMatch) {
    const serial = isoToSerial(Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3]), 0, 0, 0, sessionXml?.date1904 ?? false)
    if (serial !== null && serial > 0) return { value: serial, dateTime: false, isDate: true }
  }
  const datetimeMatch = EXCEL_INPUT_DATETIME.exec(trimmed)
  if (datetimeMatch) {
    const serial = isoToSerial(
      Number(datetimeMatch[1]), Number(datetimeMatch[2]), Number(datetimeMatch[3]),
      Number(datetimeMatch[4]), Number(datetimeMatch[5]), Number(datetimeMatch[6] ?? '0'),
      sessionXml?.date1904 ?? false
    )
    if (serial !== null && serial > 0) return { value: serial, dateTime: true, isDate: true }
  }
  if (/^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) {
    const digits = trimmed.replace(/^-/, '').replace(/[eE].*$/, '').replace('.', '')
    const hasLeadingZero = /^0\d/.test(trimmed.replace(/^-/, ''))
    if (!hasLeadingZero && digits.length <= 15) {
      const num = Number(trimmed)
      if (Number.isFinite(num)) return { value: num, dateTime: false, isDate: false }
    }
  }
  return { value: text, dateTime: false, isDate: false }
}

/** 编辑值的即时显示串（对齐 sheet_to_json 的格式化语义） */
function formatEditedDisplay(value: string | number | boolean | null, fmt: string | undefined): string {
  if (value === null) return ''
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'string') return value
  const code = fmt && fmt !== 'General' ? fmt : undefined
  try {
    return code ? XLSX.SSF.format(code, value) : XLSX.SSF.format('General', value)
  } catch {
    return String(value)
  }
}

// ---- 编辑会话操作 ----

function cellKey(sheetIndex: number, r: number, c: number): string {
  return `${sheetIndex}:${r}:${c}`
}

function a1Ref(r: number, c: number): string {
  let n = c + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return `${out}${r + 1}`
}

/** 单元格有效数字格式（v3 §2.3 单点求值）：overlay 显式格式最优先，
 *  其次值编辑的机制性日期格式，最后基线 cell.z。undefined 表示常规。 */
function effectiveNumberFormat(sheetIndex: number, r: number, c: number): string | undefined {
  const key = cellKey(sheetIndex, r, c)
  const overlay = pendingStyleEdits.get(key)
  if (overlay?.numberFormat !== undefined) {
    return overlay.numberFormat === 'General' ? undefined : overlay.numberFormat
  }
  const pending = pendingEdits.get(key)
  if (pending?.dateFmt) {
    return pending.dateFmt === 'datetime' ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd'
  }
  const cell = baselineCell(sheetIndex, r, c)
  return typeof cell?.z === 'string' && cell.z !== 'General' ? cell.z : undefined
}

/** 单元格当前基线（打开时值）。公式/错误值锁定的判定也走这里。 */
function baselineCell(sheetIndex: number, r: number, c: number): XLSX.CellObject | null {
  if (!workbook) return null
  const name = workbook.SheetNames[sheetIndex]
  const sheet = name ? workbook.Sheets[name] : undefined
  if (!sheet) return null
  return (sheet[a1Ref(r, c)] as XLSX.CellObject | undefined) ?? null
}

/** 样式回显（v3 §4）：基线解析（xf→font/fill + cell.z）后按 overlay 覆盖。
 *  颜色 theme 换算失败降级原色（忽略 tint），indexed/auto 省略字段。 */
function echoStyleFor(
  xfIndex: number,
  info: EditSessionStyleInfo,
  cell: XLSX.CellObject | null,
  overlay: XlsxStyleDelta | undefined,
  dateFmtFmt: string | undefined
): XlsxCellStyleEcho | null {
  const echo: XlsxCellStyleEcho = {}
  let has = false

  const xfEntry = info.formats.xfs[xfIndex]
  const fontProps = xfEntry ? info.fonts[xfEntry.fontId] : undefined
  let bold = fontProps?.bold === true
  let italic = fontProps?.italic === true
  let underline = fontProps?.underline === true
  let fontSize = fontProps?.size
  let fontColor: string | undefined
  if (xfEntry) {
    const color = info.formats.fontColors[xfEntry.fontId]
    if (color !== undefined) fontColor = resolveColorCached(info, color)
  }
  let fillColor: string | undefined
  if (xfEntry) {
    const fill = info.formats.fills[xfEntry.fillId]
    if (fill && 'pattern' in fill && fill.pattern === 'solid' && fill.fg !== undefined) {
      fillColor = resolveColorCached(info, fill.fg)
    }
  }
  // 有效 numFmt：overlay 显式 > dateFmt 机制性 > 基线 cell.z；
  // 空样式格无 cell.z 时以 xf numFmtId 映射兜底
  let formatCode: string | undefined
  if (typeof cell?.z === 'string' && cell.z !== 'General') {
    formatCode = cell.z
  } else {
    const numFmtId = info.xfNumFmtIds[xfIndex] ?? 0
    if (numFmtId !== 0) {
      formatCode = BUILTIN_FORMAT_CODES.get(numFmtId) ?? info.customNumFmts.get(numFmtId)
    }
  }
  if (dateFmtFmt !== undefined) formatCode = dateFmtFmt

  if (overlay) {
    if (overlay.bold !== undefined) bold = overlay.bold
    if (overlay.italic !== undefined) italic = overlay.italic
    if (overlay.underline !== undefined) underline = overlay.underline
    if (overlay.fontSize !== undefined) fontSize = overlay.fontSize
    if (overlay.fontColor !== undefined) fontColor = overlay.fontColor === null ? undefined : overlay.fontColor
    if (overlay.fillColor !== undefined) fillColor = overlay.fillColor === null ? undefined : overlay.fillColor
    if (overlay.numberFormat !== undefined) {
      formatCode = overlay.numberFormat === 'General' ? undefined : overlay.numberFormat
    }
  }

  if (bold) {
    echo.bold = true
    has = true
  }
  if (italic) {
    echo.italic = true
    has = true
  }
  if (underline) {
    echo.underline = true
    has = true
  }
  if (fontSize !== undefined) {
    echo.fontSize = fontSize
    has = true
  }
  if (fontColor !== undefined) {
    echo.fontColor = fontColor
    has = true
  }
  if (fillColor !== undefined) {
    echo.fillColor = fillColor
    has = true
  }
  if (formatCode !== undefined) {
    echo.formatCode = formatCode
    has = true
  }
  return has ? echo : null
}

function typedMetaFor(
  sheetIndex: number,
  r: number,
  c: number,
  xfLocked: Set<string>,
  merges: XlsxMergeRange[],
  xfIndexes: Map<string, number>,
  styleInfo: EditSessionStyleInfo | null
): XlsxTypedCellMeta | null {
  const cell = baselineCell(sheetIndex, r, c)
  const covered = merges.some((m) => r >= m.s.r && r <= m.e.r && c >= m.s.c && c <= m.e.c && !(r === m.s.r && c === m.s.c))
  const meta: XlsxTypedCellMeta = {}
  let has = false
  if (cell) {
    if (cell.f !== undefined) {
      meta.f = true
      meta.fx = cell.f
      has = true
    }
    if (cell.t === 'e') {
      meta.err = true
      has = true
    }
    if (cell.v !== undefined) {
      meta.v = typeof cell.v === 'string' || typeof cell.v === 'number' || typeof cell.v === 'boolean' ? cell.v : String(cell.v)
      meta.t = cell.t
      has = true
    }
  }
  if (xfLocked.has(a1Ref(r, c))) {
    meta.locked = true
    has = true
  }
  if (covered) {
    meta.covered = true
    has = true
  }
  if (styleInfo) {
    const key = cellKey(sheetIndex, r, c)
    const overlay = pendingStyleEdits.get(key)
    const pending = pendingEdits.get(key)
    const dateFmtFmt = overlay?.numberFormat === undefined && pending?.dateFmt
      ? pending.dateFmt === 'datetime'
        ? 'yyyy-mm-dd hh:mm:ss'
        : 'yyyy-mm-dd'
      : undefined
    const xfIndex = xfIndexes.get(a1Ref(r, c)) ?? 0
    const style = echoStyleFor(xfIndex, styleInfo, cell, overlay, dateFmtFmt)
    if (style) {
      meta.style = style
      has = true
    }
  }
  // 日期判定按有效 numFmt（v3 §2.3，顺手修复遗留 R1：overlay 覆盖后不再残留）：
  // overlay 显式格式 > dateFmt 机制性 > 基线 cell.z；@ 文本格式自然排除日期推断。
  const effectiveFmt = effectiveNumberFormat(sheetIndex, r, c)
  if (effectiveFmt !== undefined && isDateFormatCode(effectiveFmt)) {
    meta.date = true
    has = true
  }
  return has ? meta : null
}

function handleInit(seq: number, buffer: ArrayBuffer): OfficeXlsxWorkerResponse {
  try {
    // xlsx 解析器对非 zip 输入会静默降级成 CSV 文本解析，损坏/加密文件会被"成功"解析成乱码单格。
    // OOXML 必然是 zip 容器（PK 魔数）；加密 xlsx 是 OLE 复合文档（非 PK），同样拒绝——
    // 拒绝后走渲染层的错误兜底卡片，不给用户展示伪解析结果。
    const magic = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength))
    if (magic.length < 4 || magic[0] !== 0x50 || magic[1] !== 0x4b) {
      throw new Error('文件已损坏或已被加密，不支持内嵌预览')
    }
    resetEditSession()
    sheetXmlCache.clear()
    // cellNF: 类型化提取层需要 cell.z（数字格式码）做日期判定；cellDates 不可开
    // （日期必须保持序列值形态，回写链才有正确类型）。
    workbook = XLSX.read(buffer, { type: 'array', cellNF: true })
    sourceBytes = new Uint8Array(buffer)
    return { seq, type: 'init', ok: true, sheetNames: workbook.SheetNames }
  } catch (err) {
    workbook = null
    resetEditSession()
    return { seq, type: 'init', ok: false, error: errorMessage(err) }
  }
}

// ---- 编辑会话 handlers（全部 async，主消息循环 await 后回包） ----

async function handleProbeEdit(seq: number): Promise<OfficeXlsxWorkerResponse> {
  try {
    if (!workbook) throw new Error('workbook 尚未初始化')
    const session = await ensureEditSession()
    const protectedSheets: boolean[] = []
    for (let i = 0; i < workbook.SheetNames.length; i += 1) {
      try {
        const xml = await worksheetXmlOf(i)
        const protection = readSheetProtection(xml)
        protectedSheets.push(protection?.protected === true)
      } catch {
        protectedSheets.push(false)
      }
    }
    return {
      seq,
      type: 'probeEdit',
      ok: true,
      editable: !session.workbookLocked,
      workbookLocked: session.workbookLocked,
      protectedSheets
    }
  } catch (err) {
    return { seq, type: 'probeEdit', ok: false, error: errorMessage(err) }
  }
}

async function handleTypedSheet(seq: number, sheetIndex: number): Promise<OfficeXlsxWorkerResponse> {
  try {
    if (!workbook) throw new Error('workbook 尚未初始化')
    const session = await ensureEditSession()
    const xml = await worksheetXmlOf(sheetIndex)
    const name = workbook.SheetNames[sheetIndex]
    const sheet = name ? workbook.Sheets[name] : undefined
    if (!sheet) throw new Error(`工作表不存在：index ${sheetIndex}`)

    // 保护锁定集合：sheetProtection 开启时，xf locked 位为 1（默认）的单元格全部锁定
    const xfLocked = new Set<string>()
    const protection = readSheetProtection(xml)
    // xf 索引映射在保护判定外也需要（v3 样式回显的基线样式定位），无条件计算
    const xfIndexes = parseCellXfIndexes(xml)
    if (protection?.protected === true) {
      const ref = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : null
      if (ref) {
        for (let r = ref.s.r; r <= ref.e.r; r += 1) {
          for (let c = ref.s.c; c <= ref.e.c; c += 1) {
            const addr = a1Ref(r, c)
            const xfIndex = xfIndexes.get(addr) ?? 0
            if (!session.unlockedXfs.has(xfIndex)) xfLocked.add(addr)
          }
        }
      }
    }

    const merges: XlsxMergeRange[] = []
    const rawMerges = sheet['!merges']
    if (Array.isArray(rawMerges)) {
      for (const merge of rawMerges) {
        if (!merge || !merge.s || !merge.e) continue
        merges.push({
          s: { r: merge.s.r, c: merge.s.c },
          e: { r: merge.e.r, c: merge.e.c }
        })
      }
    }

    // 稀疏类型化元数据：只遍历实际存在的单元格 + 锁定/覆盖增补
    const cells: Record<string, XlsxTypedCellMeta> = {}
    const styleInfo = styleInfoOf(session)
    // 迭代边界 = !ref ∪ 挂起编辑键界（v3）：粘贴/样式记账可在 !ref 之外
    // （网格行数同样被 parseSheet 叠加撑开），不并入会让新增区域的样式回显整体缺席
    let ref = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : null
    const extendRef = (key: string): void => {
      const parts = key.split(':')
      if (Number(parts[0]) !== sheetIndex) return
      const r = Number(parts[1])
      const c = Number(parts[2])
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0) return
      if (!ref) {
        ref = { s: { r, c }, e: { r, c } }
        return
      }
      if (r < ref.s.r) ref.s.r = r
      if (c < ref.s.c) ref.s.c = c
      if (r > ref.e.r) ref.e.r = r
      if (c > ref.e.c) ref.e.c = c
    }
    for (const key of pendingEdits.keys()) extendRef(key)
    for (const key of pendingStyleEdits.keys()) extendRef(key)
    if (ref) {
      for (let r = ref.s.r; r <= ref.e.r; r += 1) {
        for (let c = ref.s.c; c <= ref.e.c; c += 1) {
          const meta = typedMetaFor(sheetIndex, r, c, xfLocked, merges, xfIndexes, styleInfo)
          if (meta) cells[`${r}:${c}`] = meta
        }
      }
    }

    // 叠加挂起值编辑（规格审计 P1 / 实机验收 D1）：typedSheet 是复制通道
    // 类型化原始值的唯一来源，不叠加会让用户看到新值却复制出编辑前基线旧值
    // （数字格确定性静默错误，且保存后 meta 缓存不刷新时持续错误）。
    // 挂起编辑不可能落在公式/错误/锁定/覆盖格上（写入时已被拒绝），故只需更新 v；
    // null 编辑（清空）删除 v 使复制回退显示串；dateFmt 编辑按日期格对待——
    // 序列值裸复制会退化成数字，而显示串（ISO 形态）经类型推断能还原日期。
    for (const [key, pending] of pendingEdits) {
      const parts = key.split(':')
      if (Number(parts[0]) !== sheetIndex) continue
      const r = Number(parts[1])
      const c = Number(parts[2])
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0) continue
      const addr = `${r}:${c}`
      const meta = cells[addr] ?? {}
      if (pending.value === null) {
        delete meta.v
      } else {
        meta.v = pending.value
      }
      cells[addr] = meta
    }

    const structurePerms = await structurePermsOf(sheetIndex)
    return { seq, type: 'typedSheet', ok: true, sheetIndex, cells, structurePerms }
  } catch (err) {
    return { seq, type: 'typedSheet', ok: false, sheetIndex, error: errorMessage(err) }
  }
}

/** 输入推断 + 机制性日期 numFmt 判定（单格/批量共用，依赖单元格样式上下文） */
function resolveEditInference(
  sheetIndex: number,
  r: number,
  c: number,
  text: string
): { inferred: ReturnType<typeof inferTypedInput>; dateFmt: 'date' | 'datetime' | null; cellFmt: string | undefined } {
  // @ 文本格式具有输入推断语义（v3 §2.4）：有效格式为 @ 的单元格输入一律按文本，
  // 禁用数字/日期/布尔推断（Excel 原生行为一致）
  const isTextFmt = effectiveNumberFormat(sheetIndex, r, c) === '@'
  // 空输入不豁免清空语义（规格审计 P1-1）：Delete/清空提交必须产出 null（真空单元格）
  // 而非空串——空串会落成 inlineStr 空单元格，与 Excel 清空语义分叉
  const inferred =
    isTextFmt && text.trim() !== '' ? { value: text, dateTime: false, isDate: false } : inferTypedInput(text)
  // 不回退 cell.z：effectiveNumberFormat 已含基线，显式 General overlay 必须压过基线格式
  const cellFmt = effectiveNumberFormat(sheetIndex, r, c)
  const cellIsDate = cellFmt !== undefined && isDateFormatCode(cellFmt)
  let dateFmt: 'date' | 'datetime' | null = null
  if (inferred.isDate && typeof inferred.value === 'number' && !cellIsDate) {
    dateFmt = inferred.dateTime ? 'datetime' : 'date'
  }
  return { inferred, dateFmt, cellFmt }
}

async function handleApplyEdit(
  seq: number,
  sheetIndex: number,
  r: number,
  c: number,
  text: string
): Promise<OfficeXlsxWorkerResponse> {
  try {
    if (!workbook) throw new Error('workbook 尚未初始化')
    // 撤销记账快照（v3 §3.3）：执行前取快照，成功后净变化才压栈
    const pre = snapshotState()
    // 锁定判定与记录统一走 recordValueEdit（公式/错误值/保护/合并覆盖格拒绝）
    const deny = await recordValueEdit(sheetIndex, r, c, text)
    if (deny) {
      return { seq, type: 'applyEdit', ok: false, error: deny.message, rejected: true }
    }
    recordUndoCheckpoint(pre)

    // 即时显示串：日期输入按单元格格式（或机制性格式）渲染序列值
    const { inferred, dateFmt, cellFmt } = resolveEditInference(sheetIndex, r, c, text)
    const effectiveFmt = dateFmt ? (dateFmt === 'datetime' ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd') : cellFmt
    const display = formatEditedDisplay(inferred.value, effectiveFmt)
    // meta 增量与 typedSheet pending 叠加同源：复制通道依赖 cellMeta.v 产出的
    // 类型化原始值必须是编辑终值；null 编辑以 cleared 表达（复制回退显示串）；
    // dateFmt 置位或单元格本就日期样式时按日期格对待（序列值裸复制会退化成数字）。
    const cellIsDate = cellFmt !== undefined && isDateFormatCode(cellFmt)
    const editMeta =
      inferred.value === null
        ? { cleared: true as const, date: dateFmt !== null || cellIsDate || undefined }
        : { v: inferred.value, date: dateFmt !== null || cellIsDate || undefined }
    return {
      seq,
      type: 'applyEdit',
      ok: true,
      editCount: effectiveEditCount(),
      display,
      editMeta,
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0
    }
  } catch (err) {
    return { seq, type: 'applyEdit', ok: false, error: errorMessage(err) }
  }
}

/** editCount 语义 = 值编辑数 + 样式编辑数（v3）+ 结构脏标记：烘焙过的会话即使
 *  值编辑全部对冲归零，仍有未保存的结构内容，离开守卫/Ctrl+S 脏判定依赖此计数。 */
function effectiveEditCount(): number {
  return pendingEdits.size + pendingStyleEdits.size + (structuralDirty ? 1 : 0)
}

function handleEditCount(seq: number): OfficeXlsxWorkerResponse {
  return { seq, type: 'editCount', ok: true, editCount: effectiveEditCount() }
}

function handleDiscardEdits(seq: number): OfficeXlsxWorkerResponse {
  pendingEdits.clear()
  pendingStyleEdits.clear()
  // 放弃编辑后历史失去意义（v3 §3.3）：discard 恢复的是新文件语义
  clearUndoHistory()
  structuralDirty = false
  return { seq, type: 'discardEdits', ok: true }
}

/**
 * 保存成功后的基线推进：以刚落盘的字节重建会话（workbook/XML 缓存/类型化基线），
 * 清空已保存编辑。值与显示在保存验证链中已确认一致，UI 无需重挂载。
 */
function handleRebase(seq: number, buffer: ArrayBuffer): OfficeXlsxWorkerResponse {
  try {
    workbook = XLSX.read(buffer, { type: 'array', cellNF: true })
    // rebase 不清撤销日志（v3 §3.3：保存可穿越，撤销栈跨保存点保留）
    resetEditSession(false)
    sheetXmlCache.clear()
    sourceBytes = new Uint8Array(buffer)
    return { seq, type: 'rebase', ok: true }
  } catch (err) {
    return { seq, type: 'rebase', ok: false, error: errorMessage(err) }
  }
}

/** 挂起编辑 → CellEdit[]（行/列 0 基，与引擎契约一致）。
 *  v3 §2.5 键合并：同键的值+样式合并为单条 writeValue:true 条目；
 *  纯样式键产出 writeValue:false 条目；显式 overlay numFmt 优先于机制性 dateFmt。 */
function buildCellEdits(wb: XLSX.WorkBook): CellEdit[] {
  const edits: CellEdit[] = []
  const keys = new Set<string>([...pendingEdits.keys(), ...pendingStyleEdits.keys()])
  for (const key of keys) {
    const pending = pendingEdits.get(key)
    const styleDelta = pendingStyleEdits.get(key)
    const [sheetIndexText, rText, cText] = key.split(':')
    const sheetIndex = Number(sheetIndexText)
    const sheetName = wb.SheetNames[sheetIndex]
    if (!sheetName) continue
    // 样式合成：dateFmt 机制性格式只在无显式 overlay numFmt 时生效（用户终态意图优先）
    let style: CellEdit['style']
    if (styleDelta) {
      style = { ...styleDelta }
    }
    if (pending?.dateFmt && style?.numberFormat === undefined) {
      style = {
        ...(style ?? {}),
        numberFormat: pending.dateFmt === 'datetime' ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd'
      }
    }
    const edit: CellEdit = {
      sheetName,
      row: Number(rText),
      column: Number(cText),
      writeValue: pending !== undefined,
      cell: { value: pending?.value ?? null },
      ...(style ? { style } : {})
    }
    edits.push(edit)
  }
  return edits
}

/**
 * 装配 + 完整验证链（zip 校验 / touched-entries 保真断言 /
 * fullCalcOnLoad / 重解析抽查）。save 与结构烘焙共用。
 * 纯结构操作装配（无编辑）时 spotKeys 为空跳过抽查。
 * numFmt 抽查与值抽查同坐标系（v3）：仅当本段装配应用挂起编辑时开启——
 * 结构烘焙 Pass B 在操作后坐标系，挂起样式尚未清空但坐标已失效，必须关闭。
 */
async function assembleAndValidate(
  source: Uint8Array,
  edits: CellEdit[],
  structuralOpsList: { sheetName: string; ops: StructuralOp[] }[],
  wb: XLSX.WorkBook,
  spotKeys: [string, PendingEdit][],
  spotStyleEdits = true
): Promise<Uint8Array> {
  const mutation = await applyCellEditsToXlsx(source, edits, structuralOpsList)
  const output = mutation.buffer

  const zip = await JSZip.loadAsync(output)
  const outEntries = Object.keys(zip.files).filter((path) => !zip.files[path].dir)
  if (outEntries.length === 0) throw new Error('输出验证失败：输出为空')
  assertOnlyTouchedEntriesChanged(mutation)
  const workbookEntry = zip.file('xl/workbook.xml')
  if (!workbookEntry) throw new Error('输出验证失败：缺少 workbook.xml')
  const outWorkbookXml = await workbookEntry.async('text')
  if (!/<calcPr\b[^>]*\bfullCalcOnLoad="1"/.test(outWorkbookXml)) {
    throw new Error('输出验证失败：fullCalcOnLoad 未写入')
  }
  const hasNumFmtSpots = spotStyleEdits && [...pendingStyleEdits.values()].some((delta) => delta.numberFormat !== undefined)
  if (spotKeys.length > 0 || hasNumFmtSpots) {
    const reparsed = XLSX.read(output, { type: 'array', cellNF: true })
    let checked = 0
    for (const [key, pending] of spotKeys) {
      if (checked >= 8) break
      const [sheetIndexText, rText, cText] = key.split(':')
      const sheetName = wb.SheetNames[Number(sheetIndexText)]
      const sheet = sheetName ? reparsed.Sheets[sheetName] : undefined
      if (!sheet) throw new Error(`输出验证失败：工作表缺失 ${sheetName}`)
      const outCell = sheet[a1Ref(Number(rText), Number(cText))] as XLSX.CellObject | undefined
      if (pending.value === null) {
        if (outCell && outCell.v !== undefined && outCell.v !== '') {
          throw new Error(`输出验证失败：${sheetName}!${a1Ref(Number(rText), Number(cText))} 应为空`)
        }
      } else {
        if (!outCell || outCell.v !== pending.value) {
          const actual = outCell?.v
          if (actual !== pending.value) {
            throw new Error(
              `输出验证失败：${sheetName}!${a1Ref(Number(rText), Number(cText))} 期望 ${String(pending.value)} 实际 ${String(actual)}`
            )
          }
        }
      }
      checked += 1
    }
    // numFmt 抽查（v3 §2.5）：挂起样式中显式写入 numberFormat 的格，
    // 重解析后 cell.z 必须与写入格式一致（内置/自定义格式码 SheetJS 均回显字符串）
    let fmtChecked = 0
    for (const [key, styleDelta] of pendingStyleEdits) {
      if (fmtChecked >= 8) break
      if (styleDelta.numberFormat === undefined) continue
      const [sheetIndexText, rText, cText] = key.split(':')
      const sheetName = wb.SheetNames[Number(sheetIndexText)]
      const sheet = sheetName ? reparsed.Sheets[sheetName] : undefined
      if (!sheet) continue
      const outCell = sheet[a1Ref(Number(rText), Number(cText))] as XLSX.CellObject | undefined
      // SheetJS 不物化无值单元格（`<c s/>` 纯样式空格重解析后 undefined——
      // 探针实证：XML 中 xf numFmtId=49 正确但 read 返回 undefined）。
      // 该场景格式写入路径与有值格完全同构（同一 xf 机制），zip 断言已覆盖
      // entry 完整性；对 undefined 格跳过而非误报，有值格的抽查效力不受影响。
      if (!outCell) continue
      const actualFmt = typeof outCell?.z === 'string' ? outCell.z : 'General'
      if (actualFmt !== styleDelta.numberFormat) {
        throw new Error(
          `输出验证失败：${sheetName}!${a1Ref(Number(rText), Number(cText))} 格式期望 ${styleDelta.numberFormat} 实际 ${actualFmt}`
        )
      }
      fmtChecked += 1
    }
  }
  return output
}

/** 采纳新 epoch 基线：重解析 workbook、清空 XML 缓存与挂起编辑 */
async function adoptEpochBytes(bytes: Uint8Array): Promise<void> {
  workbook = XLSX.read(bytes, { type: 'array', cellNF: true })
  sourceBytes = bytes
  sessionXml = null
  sheetXmlCache.clear()
  pendingEdits.clear()
  pendingStyleEdits.clear()
}

async function handleSave(seq: number): Promise<OfficeXlsxWorkerResponse> {
  try {
    if (!workbook || !sourceBytes) throw new Error('编辑会话未初始化')
    // 空编辑短路（评审 I3）：planCellEditsToXlsx 无条件写 fullCalcOnLoad，
    // 0 编辑的输出也必然≠源字节；短路必须先于装配。结构脏时不适用：
    // workingBytes 已非源字节，保存必须落盘。
    if (pendingEdits.size === 0 && pendingStyleEdits.size === 0 && !structuralDirty) {
      return { seq, type: 'save', ok: true, bytes: new Uint8Array(0), noop: true }
    }
    // 结构脏但无挂起编辑：workingBytes 本身即产出（烘焙时已验证）
    if (pendingEdits.size === 0 && pendingStyleEdits.size === 0) {
      return { seq, type: 'save', ok: true, bytes: sourceBytes, noop: false }
    }

    const edits = buildCellEdits(workbook)
    const output = await assembleAndValidate(sourceBytes, edits, [], workbook, [...pendingEdits])
    return { seq, type: 'save', ok: true, bytes: output, noop: false }
  } catch (err) {
    return { seq, type: 'save', ok: false, error: errorMessage(err) }
  }
}

/** 受保护 sheet 的结构操作权限校验；未受保护或权限允许返回 null，否则返回拒绝原因 */
function structuralDenyReason(xml: string, ops: StructuralOp[]): string | null {
  const protection = readSheetProtection(xml)
  if (!protection || protection.protected !== true) return null
  for (const op of ops) {
    switch (op.kind) {
      case 'insert-rows':
        if (!protection.allow.insertRows) return '工作表受保护：不允许插入行'
        break
      case 'remove-rows':
        if (!protection.allow.deleteRows) return '工作表受保护：不允许删除行'
        break
      case 'insert-cols':
        if (!protection.allow.insertColumns) return '工作表受保护：不允许插入列'
        break
      case 'remove-cols':
        if (!protection.allow.deleteColumns) return '工作表受保护：不允许删除列'
        break
      case 'merge-cells':
      case 'unmerge-cells':
        if (!protection.allow.formatCells) return '工作表受保护：不允许设置单元格格式'
        break
      case 'set-row-size':
      case 'set-rows-hidden':
      case 'set-rows-outline':
        if (!protection.allow.formatRows) return '工作表受保护：不允许设置行格式'
        break
      case 'set-col-size':
      case 'set-cols-hidden':
      case 'set-cols-outline':
      case 'set-col-style':
        if (!protection.allow.formatColumns) return '工作表受保护：不允许设置列格式'
        break
      default:
        return '该结构操作在受保护工作表中不可用'
    }
  }
  return null
}

/** 读取当前 sheet 的结构权限位（未受保护恒全 true） */
async function structurePermsOf(sheetIndex: number): Promise<XlsxStructurePerms> {
  const xml = await worksheetXmlOf(sheetIndex)
  const protection = readSheetProtection(xml)
  if (!protection || protection.protected !== true) return { ...FULL_PERMS }
  return {
    insertRows: protection.allow.insertRows,
    insertCols: protection.allow.insertColumns,
    deleteRows: protection.allow.deleteRows,
    deleteCols: protection.allow.deleteColumns,
    formatRows: protection.allow.formatRows,
    formatCols: protection.allow.formatColumns,
    formatCells: protection.allow.formatCells
  }
}

/** 矩形相交判定（0 基闭区间） */
function rangesOverlap(
  a: { startRow: number; endRow: number; startColumn: number; endColumn: number },
  b: { startRow: number; endRow: number; startColumn: number; endColumn: number }
): boolean {
  return a.startRow <= b.endRow && a.endRow >= b.startRow && a.startColumn <= b.endColumn && a.endColumn >= b.startColumn
}

/**
 * merge-cells 重叠校验：引擎 applyMergeOp 只追加不检查（xlsx-structure.ts），
 * OOXML 不允许合并区相交，重叠产物会让 Excel 弹修复——必须在提交前拒绝。
 * 与 Excel 的偏离：Excel 合并重叠选区时吞并旧合并区，v2 选择拒绝（更不易误伤既有布局）。
 */
function validateMergeOps(sheetData: XLSX.WorkSheet | undefined, ops: StructuralOp[]): string | null {
  const existing: { startRow: number; endRow: number; startColumn: number; endColumn: number }[] = []
  const rawMerges = sheetData?.['!merges']
  if (Array.isArray(rawMerges)) {
    for (const merge of rawMerges) {
      if (!merge || !merge.s || !merge.e) continue
      existing.push({ startRow: merge.s.r, endRow: merge.e.r, startColumn: merge.s.c, endColumn: merge.e.c })
    }
  }
  for (const op of ops) {
    if (op.kind === 'unmerge-cells') continue
    if (op.kind !== 'merge-cells') continue
    const range = op.range
    if (range.startRow === range.endRow && range.startColumn === range.endColumn) {
      return '合并区域至少需要两个单元格'
    }
    for (const prior of existing) {
      if (rangesOverlap(range, prior)) return '合并区域与已有合并区域重叠'
    }
    existing.push({ ...range })
  }
  return null
}

/**
 * 结构操作：epoch 烘焙模型（v2 实施文档第 2 节）。
 * Pass A 把挂起编辑按操作前坐标装配进 workingBytes（无需坐标变换），
 * Pass B 应用结构操作；两段都成功才采纳新基线，任一失败保持原状。
 */
async function handleApplyStructural(
  seq: number,
  sheetIndex: number,
  ops: StructuralOp[]
): Promise<OfficeXlsxWorkerResponse> {
  try {
    if (!workbook || !sourceBytes) throw new Error('编辑会话未初始化')
    if (!ops || ops.length === 0) {
      return { seq, type: 'applyStructural', ok: true, structuralDirty, canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 }
    }
    const xml = await worksheetXmlOf(sheetIndex)
    const deny = structuralDenyReason(xml, ops)
    if (deny) return { seq, type: 'applyStructural', ok: false, error: deny, rejected: true }

    const sheetName = workbook.SheetNames[sheetIndex]
    if (!sheetName) throw new Error(`工作表不存在：index ${sheetIndex}`)

    // 合并重叠校验在烘焙前：epoch 基线的合并表即操作前真实状态
    const mergeDeny = validateMergeOps(workbook.Sheets[sheetName], ops)
    if (mergeDeny) return { seq, type: 'applyStructural', ok: false, error: mergeDeny, rejected: true }

    const pre = snapshotState()
    // Pass A：烘焙挂起值编辑（无编辑时跳过装配，直接以 workingBytes 为源）
    let base = sourceBytes
    let wb = workbook
    if (pendingEdits.size > 0 || pendingStyleEdits.size > 0) {
      const edits = buildCellEdits(workbook)
      base = await assembleAndValidate(sourceBytes, edits, [], workbook, [...pendingEdits])
      wb = XLSX.read(base, { type: 'array', cellNF: true })
    }
    // Pass B：应用结构操作（引擎 fail-closed：透视表引用/跨表引用被删直接抛错，
    // 此时 workingBytes 与挂起编辑保持原状——整体回退语义）
    const finalBytes = await assembleAndValidate(base, [], [{ sheetName, ops }], wb, [], false)
    await adoptEpochBytes(finalBytes)
    structuralDirty = true
    recordUndoCheckpoint(pre)
    return {
      seq,
      type: 'applyStructural',
      ok: true,
      structuralDirty,
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0
    }
  } catch (err) {
    return { seq, type: 'applyStructural', ok: false, error: errorMessage(err) }
  }
}

/** 单格写入拒绝主因（批量跳过计数与单格拒绝文案共用） */
type ValueEditDenyKind = 'formula' | 'error' | 'locked' | 'covered'
interface ValueEditDeny {
  kind: ValueEditDenyKind
  message: string
}

/** 单格写入的共享判定（批量/单格共用）：拒绝返回主因，否则记录挂起编辑返回 null */
async function recordValueEdit(sheetIndex: number, r: number, c: number, text: string): Promise<ValueEditDeny | null> {
  if (!workbook) throw new Error('workbook 尚未初始化')
  const session = await ensureEditSession()
  const xml = await worksheetXmlOf(sheetIndex)
  const cell = baselineCell(sheetIndex, r, c)
  if (cell?.f !== undefined) return { kind: 'formula', message: '公式单元格不可编辑' }
  if (cell?.t === 'e') return { kind: 'error', message: '错误值单元格不可编辑' }
  const protection = readSheetProtection(xml)
  if (protection?.protected === true) {
    const xfIndexes = parseCellXfIndexes(xml)
    const xfIndex = xfIndexes.get(a1Ref(r, c)) ?? 0
    if (!session.unlockedXfs.has(xfIndex)) return { kind: 'locked', message: '单元格受保护' }
  }
  // 合并被覆盖格不可写（锚点可写）
  const sheetName = workbook.SheetNames[sheetIndex]
  const sheetData = sheetName ? workbook.Sheets[sheetName] : undefined
  const merges = sheetData?.['!merges'] ?? []
  for (const m of merges) {
    if (!m || !m.s || !m.e) continue
    const inside = r >= m.s.r && r <= m.e.r && c >= m.s.c && c <= m.e.c
    const anchor = r === m.s.r && c === m.s.c
    if (inside && !anchor) return { kind: 'covered', message: '合并区域被覆盖格不可编辑' }
  }

  const { inferred, dateFmt } = resolveEditInference(sheetIndex, r, c, text)
  let baselineValue: string | number | boolean | null = null
  if (cell && cell.v !== undefined && cell.f === undefined) {
    baselineValue =
      typeof cell.v === 'string' || typeof cell.v === 'number' || typeof cell.v === 'boolean' ? cell.v : String(cell.v)
  }
  const key = cellKey(sheetIndex, r, c)
  const sameAsBaseline =
    inferred.value === baselineValue ||
    (inferred.value === null && baselineValue === null) ||
    (typeof inferred.value === 'number' && typeof baselineValue === 'number' && inferred.value === baselineValue)
  if (sameAsBaseline && !dateFmt) {
    pendingEdits.delete(key)
  } else {
    pendingEdits.set(key, { value: inferred.value, dateFmt })
  }
  return null
}

/** 批量写入规模钳制：整列粘贴百万格会把 CellEdit 装配打进内存/时间双重爆炸。
 *  坐标上限对齐 Excel 网格，总量上限是装配链的内存安全闸。 */
const BATCH_MAX_ROWS = 1_048_576
const BATCH_MAX_COLS = 16_384
const BATCH_MAX_EDITS = 50_000

/** 批量值写入（粘贴/清空共用）：逐格判定，拒绝格跳过计数 */
async function handleApplyBatchEdits(
  seq: number,
  sheetIndex: number,
  edits: { r: number; c: number; text: string }[]
): Promise<OfficeXlsxWorkerResponse> {
  try {
    if (!workbook) throw new Error('编辑会话未初始化')
    const pre = snapshotState()
    let applied = 0
    let skipped = 0
    let skippedCovered = 0
    let skippedLocked = 0
    let skippedLimit = 0
    let admitted = 0
    for (const edit of edits) {
      const outOfBounds =
        !Number.isInteger(edit.r) ||
        !Number.isInteger(edit.c) ||
        edit.r < 0 ||
        edit.c < 0 ||
        edit.r >= BATCH_MAX_ROWS ||
        edit.c >= BATCH_MAX_COLS
      if (outOfBounds || admitted >= BATCH_MAX_EDITS) {
        skipped += 1
        skippedLimit += 1
        continue
      }
      admitted += 1
      const deny = await recordValueEdit(sheetIndex, edit.r, edit.c, edit.text)
      if (deny) {
        skipped += 1
        if (deny.kind === 'covered') skippedCovered += 1
        else skippedLocked += 1
      } else {
        applied += 1
      }
    }
    recordUndoCheckpoint(pre)
    return {
      seq,
      type: 'applyBatchEdits',
      ok: true,
      applied,
      skipped,
      skippedCovered,
      skippedLocked,
      skippedLimit,
      editCount: effectiveEditCount(),
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0
    }
  } catch (err) {
    return { seq, type: 'applyBatchEdits', ok: false, error: errorMessage(err) }
  }
}

/** 样式编辑矩形规模闸门（v3 §6，对齐 BATCH_MAX_EDITS）：整列横扫涂色可产生百万格，
 *  记账/装配双重爆炸——整体拒绝并返回用户可读原因 */
const STYLE_MAX_CELLS = 50_000

/** 样式编辑（v3）：纯记账无装配，选区矩形逐格字段级 merge。
 *  与值写入的锁定语义不同——样式不改变内容，锁定格/公式格/合并覆盖格均可设样式，
 *  保护语义只看 formatCells 权限位。 */
async function handleApplyStyle(
  seq: number,
  sheetIndex: number,
  range: { startRow: number; endRow: number; startColumn: number; endColumn: number },
  style: XlsxStyleDelta
): Promise<OfficeXlsxWorkerResponse> {
  try {
    if (!workbook) throw new Error('编辑会话未初始化')
    if (!range || !style || typeof style !== 'object') {
      return { seq, type: 'applyStyle', ok: false, error: '样式编辑参数无效', rejected: true }
    }
    const rowCount = range.endRow - range.startRow + 1
    const colCount = range.endColumn - range.startColumn + 1
    if (
      !Number.isInteger(range.startRow) ||
      !Number.isInteger(range.startColumn) ||
      range.startRow < 0 ||
      range.startColumn < 0 ||
      rowCount <= 0 ||
      colCount <= 0
    ) {
      return { seq, type: 'applyStyle', ok: false, error: '样式编辑范围无效', rejected: true }
    }
    if (rowCount * colCount > STYLE_MAX_CELLS) {
      return { seq, type: 'applyStyle', ok: false, error: '选区过大，请缩小范围后重试', rejected: true }
    }
    const xml = await worksheetXmlOf(sheetIndex)
    const protection = readSheetProtection(xml)
    if (protection?.protected === true && !protection.allow.formatCells) {
      return { seq, type: 'applyStyle', ok: false, error: '工作表受保护：不允许设置单元格格式', rejected: true }
    }
    const deltaKeys = Object.keys(style)
    if (deltaKeys.length === 0) {
      return { seq, type: 'applyStyle', ok: false, error: '样式编辑内容为空', rejected: true }
    }

    const pre = snapshotState()
    for (let r = range.startRow; r <= range.endRow; r += 1) {
      for (let c = range.startColumn; c <= range.endColumn; c += 1) {
        const key = cellKey(sheetIndex, r, c)
        const existing = pendingStyleEdits.get(key) ?? {}
        const merged: XlsxStyleDelta = { ...existing }
        // 字段级 merge：后写覆盖前写同名字段；null（清除色）是终态意图原样保留
        if (style.bold !== undefined) merged.bold = style.bold
        if (style.italic !== undefined) merged.italic = style.italic
        if (style.underline !== undefined) merged.underline = style.underline
        if (style.fontSize !== undefined) merged.fontSize = style.fontSize
        if (style.fontColor !== undefined) merged.fontColor = style.fontColor
        if (style.fillColor !== undefined) merged.fillColor = style.fillColor
        if (style.numberFormat !== undefined) merged.numberFormat = style.numberFormat
        pendingStyleEdits.set(key, merged)
      }
    }
    recordUndoCheckpoint(pre)
    return {
      seq,
      type: 'applyStyle',
      ok: true,
      editCount: effectiveEditCount(),
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0
    }
  } catch (err) {
    return { seq, type: 'applyStyle', ok: false, error: errorMessage(err) }
  }
}

/** 撤销/重做（v3 §3）：快照对换恢复。恢复不经权限校验；成功后无条件置脏（Excel 语义） */
async function handleUndoRedo(seq: number, direction: 'undo' | 'redo'): Promise<OfficeXlsxWorkerResponse> {
  try {
    if (!workbook || !sourceBytes) throw new Error('编辑会话未初始化')
    const popFrom = direction === 'undo' ? undoStack : redoStack
    const pushTo = direction === 'undo' ? redoStack : undoStack
    const target = popFrom.pop()
    if (!target) {
      return { seq, type: direction, ok: false, error: direction === 'undo' ? '没有可撤销的操作' : '没有可重做的操作' }
    }
    trackBytes(target.bytes, -1)
    const current = snapshotState()
    await restoreCheckpoint(target)
    pushTo.push(current)
    trackBytes(current.bytes, 1)
    return {
      seq,
      type: direction,
      ok: true,
      editCount: effectiveEditCount(),
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0
    }
  } catch (err) {
    return { seq, type: direction, ok: false, error: errorMessage(err) }
  }
}

/** 行高/列宽/权限快照：行高取 <row ht>，列宽取 <col width>（col min/max 为 1 基闭区间） */
async function handleSheetStructure(seq: number, sheetIndex: number): Promise<OfficeXlsxWorkerResponse> {
  try {
    if (!workbook) throw new Error('编辑会话未初始化')
    const xml = await worksheetXmlOf(sheetIndex)
    const rowHeights: Record<string, number> = {}
    const rowRe = /<row\b[^>]*>/g
    let rowMatch: RegExpExecArray | null
    while ((rowMatch = rowRe.exec(xml)) !== null) {
      const rAttr = readAttr(rowMatch[0], 'r')
      const ht = readAttr(rowMatch[0], 'ht')
      if (rAttr && ht) {
        const height = Number(ht)
        if (Number.isFinite(height)) rowHeights[String(Number(rAttr) - 1)] = height
      }
    }
    const colWidths: Record<string, number> = {}
    // 容忍非自闭合 <col></col> 写法（OOXML 合法但罕见；Excel 产物恒为自闭合）
    const colRe = /<col\b[^>]*?(?:\/>|>)/g
    let colMatch: RegExpExecArray | null
    while ((colMatch = colRe.exec(xml)) !== null) {
      const minAttr = readAttr(colMatch[0], 'min')
      const maxAttr = readAttr(colMatch[0], 'max')
      const widthAttr = readAttr(colMatch[0], 'width')
      if (minAttr && maxAttr && widthAttr) {
        const width = Number(widthAttr)
        if (!Number.isFinite(width)) continue
        for (let idx = Number(minAttr); idx <= Number(maxAttr); idx += 1) {
          colWidths[String(idx - 1)] = width
        }
      }
    }
    const perms = await structurePermsOf(sheetIndex)
    return { seq, type: 'sheetStructure', ok: true, sheetIndex, rowHeights, colWidths, perms }
  } catch (err) {
    return { seq, type: 'sheetStructure', ok: false, sheetIndex, error: errorMessage(err) }
  }
}

function handleParseSheet(seq: number, sheetIndex: number): OfficeXlsxWorkerResponse {
  try {
    if (!workbook) throw new Error('workbook 尚未初始化')
    const name = workbook.SheetNames[sheetIndex]
    const sheet = name ? workbook.Sheets[name] : undefined
    if (!sheet) throw new Error(`工作表不存在：index ${sheetIndex}`)

    // 坐标锚定（v2 结构操作暴露的既有缺陷）：dimension 记录的是"首个非空格"边界，
    // 插入首行/删除首行后合法地不再以 A1 开头（如 A2:D5，openpyxl/Excel 同款写法），
    // 而 sheet_to_json 以 !ref 左上角为行索引原点——缺省调用会让网格所有行整体上移，
    // 显示坐标与 typedSheet/编辑提交/合并区使用的绝对坐标错位一格以上。
    // 修复：把解析范围锚回 (0,0) 起点，行索引即绝对网格坐标，空白首行以空行占位。
    // 维度上限仍沿用 !ref（与缺省行为一致；越界单元格本就被忽略）。
    let rangeOverride: XLSX.Range | undefined
    const refAttr = sheet['!ref']
    if (typeof refAttr === 'string') {
      try {
        const decoded = XLSX.utils.decode_range(refAttr)
        if (decoded.s.r !== 0 || decoded.s.c !== 0) {
          rangeOverride = { s: { r: 0, c: 0 }, e: { r: decoded.e.r, c: decoded.e.c } }
        }
      } catch {
        // 异常 ref（全行/全列写法）回落缺省解析，不阻断预览
      }
    }

    // raw:false 走格式化文本——公式显示缓存的计算值，不解析公式本身；
    // defval:'' 把空格单元格补齐成矩形网格。
    const rawRows = XLSX.utils.sheet_to_json<unknown>(sheet, {
      header: 1,
      raw: false,
      defval: '',
      ...(rangeOverride ? { range: rangeOverride } : {})
    }) as unknown[][]

    let colCount = 0
    const rows: string[][] = new Array(rawRows.length)
    for (let r = 0; r < rawRows.length; r += 1) {
      const rawRow = Array.isArray(rawRows[r]) ? rawRows[r] : []
      if (rawRow.length > colCount) colCount = rawRow.length
      const row: string[] = new Array(rawRow.length)
      for (let c = 0; c < rawRow.length; c += 1) {
        const value = rawRow[c]
        row[c] = typeof value === 'string' ? value : value == null ? '' : String(value)
      }
      rows[r] = row
    }

    // 叠加挂起值编辑（v2 批量通道暴露的既有缺陷）：粘贴/清空写入的是 pendingEdits
    // 而非 workbook，全量重取若不叠加，未烘焙的编辑在重取后从网格整体消失——
    // 用户看到的现实就是"粘贴成功但网格没变化"。坐标无需变换：epoch 烘焙清空
    // pending 时坐标系同步切换，现存条目相对当前 workbook 基线恒为绝对坐标。
    // 显示串与单格即时编辑共用同一推断链（formatEditedDisplay + dateFmt/单元格格式）。
    // v3 §2.3：numFmt 样式叠加并入同一循环（值编辑键 ∪ 带显式 numFmt 的样式键）——
    // 纯样式格（无值编辑）按 overlay 格式重格式化既有基线值，与 Excel 打开即见一致。
    const overlayKeys = new Set<string>()
    for (const key of pendingEdits.keys()) overlayKeys.add(key)
    for (const [key, styleDelta] of pendingStyleEdits) {
      if (styleDelta.numberFormat !== undefined) overlayKeys.add(key)
    }
    for (const key of overlayKeys) {
      const pending = pendingEdits.get(key)
      const parts = key.split(':')
      if (Number(parts[0]) !== sheetIndex) continue
      const r = Number(parts[1])
      const c = Number(parts[2])
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0) continue
      while (rows.length <= r) rows.push([])
      const targetRow = rows[r]
      while (targetRow.length <= c) targetRow.push('')
      const cell = baselineCell(sheetIndex, r, c)
      const fmt = effectiveNumberFormat(sheetIndex, r, c)
      // 值取 pending 优先、否则既有基线值（纯样式叠加格）；空格无值不重格式化
      const hasPendingValue = pending !== undefined
      const baselineValue =
        cell && cell.v !== undefined
          ? typeof cell.v === 'string' || typeof cell.v === 'number' || typeof cell.v === 'boolean'
            ? cell.v
            : String(cell.v)
          : null
      const value = hasPendingValue ? pending.value : baselineValue
      if (!hasPendingValue && value === null && !cell) continue
      targetRow[c] = formatEditedDisplay(value, fmt)
      if (c + 1 > colCount) colCount = c + 1
    }

    // 合并区域可能超出数据列数（标题行合并到空列），colCount 取并集
    const merges: XlsxMergeRange[] = []
    const rawMerges = sheet['!merges']
    if (Array.isArray(rawMerges)) {
      for (const merge of rawMerges) {
        if (!merge || !merge.s || !merge.e) continue
        merges.push({
          s: { r: merge.s.r, c: merge.s.c },
          e: { r: merge.e.r, c: merge.e.c }
        })
        if (merge.e.c + 1 > colCount) colCount = merge.e.c + 1
      }
    }

    return { seq, type: 'parseSheet', ok: true, sheetIndex, rows, merges, colCount }
  } catch (err) {
    return { seq, type: 'parseSheet', ok: false, sheetIndex, error: errorMessage(err) }
  }
}

async function dispatchRequest(request: OfficeXlsxWorkerRequest): Promise<OfficeXlsxWorkerResponse | null> {
  try {
    if (request.type === 'init') {
      return handleInit(request.seq, request.buffer)
    }
    if (request.type === 'parseSheet') {
      return handleParseSheet(request.seq, request.sheetIndex)
    }
    if (request.type === 'probeEdit') {
      return await handleProbeEdit(request.seq)
    }
    if (request.type === 'typedSheet') {
      return await handleTypedSheet(request.seq, request.sheetIndex)
    }
    if (request.type === 'applyEdit') {
      return await handleApplyEdit(request.seq, request.sheetIndex, request.r, request.c, request.text)
    }
    if (request.type === 'editCount') {
      return handleEditCount(request.seq)
    }
    if (request.type === 'discardEdits') {
      return handleDiscardEdits(request.seq)
    }
    if (request.type === 'save') {
      return await handleSave(request.seq)
    }
    if (request.type === 'rebase') {
      return handleRebase(request.seq, request.buffer)
    }
    if (request.type === 'applyStructural') {
      return await handleApplyStructural(request.seq, request.sheetIndex, request.ops)
    }
    if (request.type === 'applyBatchEdits') {
      return await handleApplyBatchEdits(request.seq, request.sheetIndex, request.edits)
    }
    if (request.type === 'sheetStructure') {
      return await handleSheetStructure(request.seq, request.sheetIndex)
    }
    if (request.type === 'applyStyle') {
      return await handleApplyStyle(request.seq, request.sheetIndex, request.range, request.style)
    }
    if (request.type === 'undo') {
      return await handleUndoRedo(request.seq, 'undo')
    }
    if (request.type === 'redo') {
      return await handleUndoRedo(request.seq, 'redo')
    }
    return null
  } catch (err) {
    // 防御：read/sheet_to_json 之外的意外异常（OOM 等）也不能让主线程悬挂
    return request.type === 'init'
      ? { seq: request.seq, type: 'init', ok: false, error: errorMessage(err) }
      : { seq: request.seq, type: 'parseSheet', ok: false, sheetIndex: -1, error: errorMessage(err) }
  }
}

// 严格顺序队列：applyStructural 的多段 await 读-改-写（烘焙→变换→adoptEpoch）
// 在并发交错下会用旧基线覆盖先完成者的成果（静默丢编辑/丢结构操作，验收 P2-1）。
// 读消息（parseSheet/typedSheet）同样入队保序——它们与 mutation 的交错会让
// 同一渲染帧内读到新旧混杂的基线。消息量小、单次毫秒级，顺序化无体感代价。
let requestChain: Promise<void> = Promise.resolve()

self.onmessage = (event: MessageEvent<OfficeXlsxWorkerRequest>): void => {
  const request = event.data
  if (!request || typeof request.seq !== 'number') return
  requestChain = requestChain.then(async () => {
    const response = await dispatchRequest(request)
    if (!response) return
    // save 字节走 structured-clone 复制（≤10MB 一次性成本可忽略），
    // 不用 transferable——jszip 产出可能是池化 buffer 上的视图，转移会带错字节。
    self.postMessage(response)
  })
}
