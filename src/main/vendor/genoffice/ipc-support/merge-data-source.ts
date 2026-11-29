/**
 * Vendored from genoffice apps/docs/src/main/merge-data-source.ts（上游 commit 2c17f6a8，
 * 见 ../UPSTREAM.md）。
 *
 * 裁剪：xlsx 解析（readSheetRows，xlsx-gateway 工作簿读取链）依赖链过重，本期只支持
 * CSV 数据源；xlsx/xlsm 抛出明确错误，由 IPC 层转成用户可读提示。
 *
 * The data source of a mail merge: the local spreadsheet the records come
 * from. The file is read here, in the main process, because that is where the
 * file system is; the renderer only ever sees the records.
 */
import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { mergeDataFromRows, type MergeRecord } from '../docx-engine/src/mail-merge'
import { decodeCsvBuffer, parseCsv } from './csv-import'

/** A data source the mail merge reads: the field names and the records. */
export interface MergeDataSource {
  /** absolute path of the file the records came from */
  path: string
  /** the file's name, for the UI */
  name: string
  /** the column names, in file order */
  fields: string[]
  /** one entry per record */
  records: MergeRecord[]
}

/** the file extensions a data source may have（xlsx/xlsm 当前返回明确错误） */
export const MERGE_DATA_SOURCE_EXTENSIONS = ['csv', 'xlsx', 'xlsm'] as const

export const XLSX_UNSUPPORTED_ERROR = '暂不支持 xlsx 数据源，请先将数据另存为 CSV'

/**
 * Read a local .csv as a mail merge data source.
 *
 * The first row of a CSV names the fields; the rows below it are the records.
 */
export async function readMergeDataSource(path: string): Promise<MergeDataSource> {
  const extension = extname(path).toLowerCase()
  if (extension === '.xlsx' || extension === '.xlsm') throw new Error(XLSX_UNSUPPORTED_ERROR)
  if (extension !== '.csv') throw new Error(`unsupported data source: ${extension || path}`)
  const bytes = await readFile(path)
  const rows = parseCsv(decodeCsvBuffer(bytes))
  const data = mergeDataFromRows(namedHeaders(rows))
  return {
    path,
    name: basename(path),
    fields: [...data.fields],
    records: [...data.records],
  }
}

/**
 * A header cell that is empty names no field, and two cells with the same
 * name would fight over one value: the second becomes "Name2", the way Word
 * names them.
 */
function namedHeaders(rows: readonly (readonly string[])[]): readonly (readonly string[])[] {
  const header = rows[0]
  if (!header) return []
  const seen = new Map<string, number>()
  const names = header.map((raw, index) => {
    const name = raw.trim() || `Column${index + 1}`
    const count = seen.get(name) ?? 0
    seen.set(name, count + 1)
    return count === 0 ? name : `${name}${count + 1}`
  })
  return [names, ...rows.slice(1)]
}
