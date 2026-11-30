/**
 * Excel 剪贴板 TSV 解析（RFC4180 风格引用）：
 * - 含换行/制表符/引号的单元格被双引号包裹，内部引号转义为双引号对；
 * - 朴素按换行切分会把多行单元格的后续内容错位到后续行——
 *   这是真实粘贴最常见的静默数据错位来源，所以这里是状态机而非 split；
 * - 结尾恰好一个换行是 Excel 的行尾习惯，不产生幻影空行；
 *   引用单元格内部的换行不算行尾（状态机天然区分）。
 * 空输入返回空二维数组。
 */
export function parseTsvClipboard(input: string): string[][] {
  if (!input) return []
  // CRLF/CR 归一（Excel 剪贴板是 CRLF，其他来源可能是 LF）
  const text = input.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  let quoted = false
  let i = 0
  const pushCell = (): void => {
    row.push(cell)
    cell = ''
    quoted = false
  }
  const pushRow = (): void => {
    pushCell()
    rows.push(row)
    row = []
  }
  while (i < text.length) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i += 2
          continue
        }
        inQuotes = false
        i += 1
        continue
      }
      cell += ch
      i += 1
      continue
    }
    if (ch === '"' && cell === '' && !quoted) {
      // 引号只在单元格开头开启引用态（Excel 语义）；中间出现的引号按字面字符
      inQuotes = true
      quoted = true
      i += 1
      continue
    }
    if (ch === '\t') {
      pushCell()
      i += 1
      continue
    }
    if (ch === '\n') {
      pushRow()
      i += 1
      continue
    }
    cell += ch
    i += 1
  }
  // 收尾：末尾非空或存在未提交内容时补最后一行；
  // 恰好以单个换行结尾是行尾习惯，不再多出一行空行。
  if (cell !== '' || quoted || row.length > 0) pushRow()
  return rows
}

/** TSV 网格 → 逐格编辑列表（锚点左上角，0 基）；空字符串即清空语义 */
export function tsvToBatchEdits(
  grid: string[][],
  anchorR: number,
  anchorC: number
): { r: number; c: number; text: string }[] {
  const edits: { r: number; c: number; text: string }[] = []
  for (let dr = 0; dr < grid.length; dr += 1) {
    const row = grid[dr]
    for (let dc = 0; dc < row.length; dc += 1) {
      edits.push({ r: anchorR + dr, c: anchorC + dc, text: row[dc] })
    }
  }
  return edits
}
