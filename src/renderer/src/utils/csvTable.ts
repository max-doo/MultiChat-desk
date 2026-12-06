/**
 * CSV/TSV 文本 → 矩形二维网格的定向解析器。
 * 不引第三方库：RFC4180 的核心规则（双引号转义、引号内逗号/换行）实现量小，
 * 体积敏感场景（每次切视图都要跑）用手写状态机更可预期。
 * 边界取舍：ragged 行按最大列数补 '' 矩形化（真实世界 CSV 列数不齐是常态）；
 * 分隔符在 , ; \t 之间按表头行频率自动探测（.tsv 仍以内容为准，对误命名文件更稳）。
 */

export interface CsvGrid {
  rows: string[][]
  colCount: number
}

/**
 * 解析时观测到的文本格式参数：编辑重序列化时沿用，把规范化噪音（git diff）
 * 限制在真正发生改动的行列，而不是每次编辑都换行尾/分隔符。
 */
export interface CsvTextFormat {
  /** 表头行频率探测出的分隔符（, \t ;） */
  delimiter: string
  /** 首个换行处的行尾风格；无换行的单段文本按 \n 序列化 */
  eol: '\r\n' | '\n' | '\r'
  /** utf-8 BOM 保真（中文导出的 Excel CSV 常见） */
  bom: boolean
  /** 末尾换行保真（POSIX 惯例文件避免丢失/新增） */
  trailingNewline: boolean
}

export interface CsvDocument {
  rows: string[][]
  colCount: number
  format: CsvTextFormat
}

const DELIMITER_CANDIDATES = [',', '\t', ';']

/** 用第一行的非引号内分隔符频率猜测分隔符。 */
function detectDelimiter(text: string): string {
  const sample = text.slice(0, 8192)
  const firstLineEnd = sample.indexOf('\n')
  const line = firstLineEnd === -1 ? sample : sample.slice(0, firstLineEnd)
  let best = ','
  let bestCount = 0
  for (const delimiter of DELIMITER_CANDIDATES) {
    let count = 0
    let inQuotes = false
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i]
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          i += 1
          continue
        }
        inQuotes = !inQuotes
      } else if (!inQuotes && ch === delimiter) {
        count += 1
      }
    }
    if (count > bestCount) {
      bestCount = count
      best = delimiter
    }
  }
  return best
}

/** 首个换行处的行尾风格（\r\n 一次性消费），无换行归一 \n。 */
function detectEol(text: string): '\r\n' | '\n' | '\r' {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '\r') return text[i + 1] === '\n' ? '\r\n' : '\r'
    if (ch === '\n') return '\n'
  }
  return '\n'
}

/**
 * 解析整段文本为网格（附带格式参数）。空文本返回空网格；末尾换行不产生多余空行；
 * 引号内换行保留为单元格内 \n（渲染层 title 提示完整内容）。
 */
export function parseCsvDocument(input: string): CsvDocument {
  // BOM 剥离（utf-8 BOM 在中文导出的 CSV 里常见）
  const bom = input.charCodeAt(0) === 0xfeff
  const text = bom ? input.slice(1) : input
  if (!text) {
    return { rows: [], colCount: 0, format: { delimiter: ',', eol: '\n', bom, trailingNewline: false } }
  }
  const delimiter = detectDelimiter(text)
  const eol = detectEol(text)
  const trailingNewline = text.endsWith('\n') || text.endsWith('\r')

  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0
  const n = text.length

  const pushField = (): void => {
    row.push(field)
    field = ''
  }
  const pushRow = (): void => {
    // 文件以换行结尾不会产生多余空行：最后一个换行只消费而不追加字段，
    // EOF 收尾靠 field/row 双空判断，因此这里的空行（单空字段）全是真实空行，要保留
    if (row.length > 0) rows.push(row)
    row = []
  }

  while (i < n) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i += 1
        continue
      }
      field += ch
      i += 1
      continue
    }
    if (ch === '"') {
      // 引号只认字段起始位置：字段中间出现的孤立引号按普通字符容错，
      // 避免不规范 CSV 吞掉剩余全部文本
      if (field === '') {
        inQuotes = true
      } else {
        field += ch
      }
      i += 1
      continue
    }
    if (ch === delimiter) {
      pushField()
      i += 1
      continue
    }
    if (ch === '\n' || ch === '\r') {
      pushField()
      pushRow()
      // CRLF 一次性消费
      if (ch === '\r' && text[i + 1] === '\n') i += 2
      else i += 1
      continue
    }
    field += ch
    i += 1
  }
  // 收尾：未闭合引号按宽容处理（内容已有），末尾字段/行落盘
  if (field !== '' || row.length > 0) {
    pushField()
    pushRow()
  }

  let colCount = 0
  for (const r of rows) {
    if (r.length > colCount) colCount = r.length
  }
  // ragged 行矩形化
  for (const r of rows) {
    while (r.length < colCount) r.push('')
  }
  return { rows, colCount, format: { delimiter, eol, bom, trailingNewline } }
}

/** 解析整段文本为网格。空文本返回空网格；末尾换行不产生多余空行。 */
export function parseCsvText(input: string): CsvGrid {
  const doc = parseCsvDocument(input)
  return { rows: doc.rows, colCount: doc.colCount }
}

/**
 * 网格 → CSV 文本的序列化（RFC4180 核心规则 + 空白保护引用）：
 * - 含分隔符/引号/换行的字段必须引用，否则值会被改写；
 * - 首尾空白字段同样引用（不引用的写法在多数消费方（含本解析器宽容分支）
 *   会被原样保留，但 Excel 生态的导入习惯不可靠，引用是保险的最小成本）；
 * - 引用内引号转义为双引号对；行尾、分隔符、BOM、末尾换行按 format 参数落盘。
 * 保证 parse(serialize(grid)) 逐格回读到原值。
 */
export function serializeCsvGrid(rows: string[][], colCount: number, format: CsvTextFormat): string {
  const encodeField = (value: string): string => {
    const needsQuote =
      value.includes(format.delimiter) ||
      value.includes('"') ||
      value.includes('\n') ||
      value.includes('\r') ||
      value.trim() !== value
    if (!needsQuote) return value
    return `"${value.replace(/"/g, '""')}"`
  }
  const lines: string[] = []
  for (const row of rows) {
    const cells: string[] = []
    for (let c = 0; c < colCount; c += 1) {
      cells.push(encodeField(row[c] ?? ''))
    }
    lines.push(cells.join(format.delimiter))
  }
  let text = lines.join(format.eol)
  if (text && format.trailingNewline) text += format.eol
  if (format.bom) text = '﻿' + text
  return text
}

/**
 * 逐格批量编辑（粘贴/清空/单格共用）：越界写入会扩张网格——
 * 新行补空行、列数不足时全行补空串，始终保持矩形（Excel 粘贴语义）。
 */
export function applyCsvCellEdits(
  rows: string[][],
  colCount: number,
  edits: { r: number; c: number; text: string }[]
): { rows: string[][]; colCount: number } {
  const nextRows = rows.map((row) => row.slice())
  let nextCols = colCount
  for (const edit of edits) {
    if (edit.r < 0 || edit.c < 0) continue
    nextCols = Math.max(nextCols, edit.c + 1)
  }
  const maxRow = edits.reduce((acc, edit) => Math.max(acc, edit.r), -1)
  while (nextRows.length <= maxRow) {
    nextRows.push(new Array(nextCols).fill(''))
  }
  if (nextCols > colCount) {
    for (const row of nextRows) {
      while (row.length < nextCols) row.push('')
    }
  }
  for (const edit of edits) {
    if (edit.r < 0 || edit.c < 0) continue
    nextRows[edit.r][edit.c] = edit.text
  }
  return { rows: nextRows, colCount: nextCols }
}

/** CSV 编辑支持的结构操作子集（合并/尺寸是 xlsx 语义，CSV 没有落盘形式） */
export type CsvStructuralKind = 'insert-rows' | 'remove-rows' | 'insert-cols' | 'remove-cols'

/**
 * 行列结构操作（矩形网格语义）。删除全行/全列时收敛为保留一行/一列
 * （对齐 Excel 不可删空工作表的行为；全空网格在编辑态没有重新录入的入口）。
 * 操作为矩形级不变量保持：插入行按列数补空、插入列每行补空串。
 */
export function applyCsvStructuralOp(
  rows: string[][],
  colCount: number,
  op: { kind: CsvStructuralKind; index: number; count: number }
): { rows: string[][]; colCount: number } {
  const nextRows = rows.map((row) => row.slice())
  let nextCols = colCount
  const count = Math.max(1, Math.floor(op.count))
  const index = Math.max(0, Math.floor(op.index))
  switch (op.kind) {
    case 'insert-rows': {
      const at = Math.min(index, nextRows.length)
      const blank = (): string[] => new Array(nextCols).fill('')
      nextRows.splice(at, 0, ...Array.from({ length: count }, blank))
      break
    }
    case 'remove-rows': {
      if (nextRows.length === 0) break
      const clampedCount = Math.min(count, nextRows.length - 1)
      if (clampedCount > 0) {
        nextRows.splice(Math.min(index, nextRows.length - clampedCount), clampedCount)
      }
      break
    }
    case 'insert-cols': {
      const at = Math.min(index, nextCols)
      for (const row of nextRows) {
        row.splice(at, 0, ...new Array(count).fill(''))
      }
      nextCols += count
      break
    }
    case 'remove-cols': {
      const clampedCount = Math.min(count, nextCols - 1)
      if (clampedCount > 0) {
        for (const row of nextRows) {
          row.splice(Math.min(index, nextCols - clampedCount), clampedCount)
        }
        nextCols -= clampedCount
      }
      break
    }
  }
  return { rows: nextRows, colCount: nextCols }
}
