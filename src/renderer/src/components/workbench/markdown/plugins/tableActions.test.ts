/**
 * 表格交互装配契约钉死（headless）—— BN 原生 tableHandles 管线复刻的验收。
 *
 * 手柄显隐/拖拽移动/落点指示线/扩展条拖拽超出 headless 覆盖范围，归 CDP 验收；
 * 本文件钉死的是「原生扩展 API 在项目 markdown schema 上可用」这一核心前提：
 * - TableHandlesExtension 在编辑器扩展注册表中存在，且暴露换皮组件消费的全部 API
 *   （rowDragStart/colDragStart/dragEnd/freeze/unfreeze/addRowOrColumn/
 *   removeRowOrColumn/cropEmptyRowsOrColumns/addRowsOrColumns/getCellsAt*Handle）；
 * - 扩展行列命令（addRowOrColumn/removeRowOrColumn）的底层是 prosemirror-tables
 *   命令 + setCellSelection 胶水（依赖浏览器挂载的 plugin view，headless 不可达，
 *   归 CDP）——本文件在 PM 层直接实证同一组命令（addRowBefore/After、
 *   addColumnBefore/After、deleteRow/deleteColumn）在项目 markdown schema 的表格上
 *   改写行列、序列化回 GFM 形态正确、且入 undo history；
 * - cropEmptyRowsOrColumns/addRowsOrColumns（扩展条点击/拖拽批量扩展的底层）
 *   行列计数符合预期；
 * - 编辑器默认 settings.tables 全 false（GFM 无语义的合并/拆分/表头列/底色
 *   原生按钮被自然隐藏的前提）。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { TableHandlesExtension } from '@blocknote/core/extensions'
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow
} from '@tiptap/pm/tables'
import { createMarkdownBnSchema, bnBlockToIr } from '../core/irBlockNote'
import { serializeIrBlock } from '../core/irSerialize'
import { enablePlugins } from '../harness/harnessDriver'

function createEditorWithTable(rows?: { cells: string[][] }[]): BlockNoteEditor {
  const schema = createMarkdownBnSchema()
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: [
      { type: 'paragraph', content: 'before' } as never,
      {
        type: 'table',
        content: {
          type: 'tableContent',
          // GFM 表格经解析必然带表头（headerRows 前缀计数）——合成内容与真实形态对齐
          headerRows: 1,
          rows: rows ?? [
            { cells: [['h1'], ['h2'], ['h3']] },
            { cells: [['a1'], ['b1'], ['c1']] },
            { cells: [['a2'], ['b2'], ['c2']] }
          ]
        }
      } as never,
      { type: 'paragraph', content: 'after' } as never
    ] as never
  }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

interface TableHandlesExtApi {
  rowDragStart: (event: { dataTransfer: DataTransfer | null; clientY: number }) => void
  colDragStart: (event: { dataTransfer: DataTransfer | null; clientX: number }) => void
  dragEnd: () => void
  freezeHandles: () => void
  unfreezeHandles: () => void
  hideHandlesIfNotFrozen: () => void
  getCellsAtRowHandle: (block: unknown, row: number) => unknown[]
  getCellsAtColumnHandle: (block: unknown, col: number) => unknown[]
  setCellSelection: (state: unknown, start: unknown, end?: unknown) => unknown
  addRowOrColumn: (index: number, direction: unknown) => void
  removeRowOrColumn: (index: number, direction: 'row' | 'column') => boolean
  cropEmptyRowsOrColumns: (block: unknown, removeEmpty: 'columns' | 'rows') => { cells: unknown[] }[]
  addRowsOrColumns: (block: unknown, addType: 'columns' | 'rows', numToAdd: number) => { cells: unknown[] }[]
}

function tableHandlesExt(editor: BlockNoteEditor): TableHandlesExtApi {
  return (editor as unknown as { getExtension: (factory: unknown) => unknown }).getExtension(
    TableHandlesExtension
  ) as TableHandlesExtApi
}

function tableBlockOf(editor: BlockNoteEditor): {
  id: string
  type: string
  content: { rows: { cells: unknown[] }[] }
} {
  const block = (editor.document as Array<{ type: string; id: string; content?: unknown }>).find(
    (candidate) => candidate.type === 'table'
  )
  expect(block).toBeDefined()
  return block as never
}

function tableShapeOf(editor: BlockNoteEditor): { rows: number; cols: number } {
  const table = tableBlockOf(editor)
  return { rows: table.content.rows.length, cols: table.content.rows[0].cells.length }
}

function tableCellTexts(editor: BlockNoteEditor): string[][] {
  const table = tableBlockOf(editor)
  return table.content.rows.map((row) =>
    row.cells.map((cell) => {
      const arr = cell as Array<{ text?: string }> | { content?: Array<{ text?: string }> }
      if (Array.isArray(arr)) return arr.map((inline) => inline.text ?? '').join('')
      return (arr.content ?? []).map((inline) => inline.text ?? '').join('')
    })
  )
}

function serializeTable(editor: BlockNoteEditor): string {
  const table = tableBlockOf(editor)
  const ir = bnBlockToIr(table as never)
  return serializeIrBlock(ir)
}

/** 文本光标落入指定文本所在单元格（行列命令的选区前置） */
function selectTextInCell(editor: BlockNoteEditor, text: string): void {
  const tt = editor._tiptapEditor as unknown as {
    state: { doc: { descendants(cb: (node: { isText: boolean; text?: string }, pos: number) => boolean | void): void } }
    commands: { setTextSelection(range: { from: number; to: number }): boolean }
  }
  let textPos = -1
  tt.state.doc.descendants((node, pos) => {
    if (textPos === -1 && node.isText && node.text === text) {
      textPos = pos
      return false
    }
    return true
  })
  expect(textPos).toBeGreaterThan(0)
  tt.commands.setTextSelection({ from: textPos, to: textPos })
}

type PmTableCommand = (state: unknown, dispatch?: (tr: unknown) => void) => boolean

/** 在编辑器 PM 层派发 prosemirror-tables 命令（扩展行列命令的底层，headless 直测） */
function runTableCommand(editor: BlockNoteEditor, command: PmTableCommand): boolean {
  const view = (editor._tiptapEditor as unknown as { view: { state: unknown; dispatch(tr: unknown): void } }).view
  return command(view.state as never, (tr: unknown) => view.dispatch(tr as never))
}

describe('TableHandles 扩展契约（装配前提钉死）', () => {
  it('TableHandlesExtension 存在于编辑器扩展注册表并暴露完整 API 面', () => {
    const editor = createEditorWithTable()
    const ext = tableHandlesExt(editor)
    expect(ext).toBeDefined()
    expect(typeof ext.rowDragStart).toBe('function')
    expect(typeof ext.colDragStart).toBe('function')
    expect(typeof ext.dragEnd).toBe('function')
    expect(typeof ext.freezeHandles).toBe('function')
    expect(typeof ext.unfreezeHandles).toBe('function')
    expect(typeof ext.hideHandlesIfNotFrozen).toBe('function')
    expect(typeof ext.addRowOrColumn).toBe('function')
    expect(typeof ext.removeRowOrColumn).toBe('function')
    expect(typeof ext.cropEmptyRowsOrColumns).toBe('function')
    expect(typeof ext.addRowsOrColumns).toBe('function')
    expect(typeof ext.getCellsAtRowHandle).toBe('function')
    expect(typeof ext.getCellsAtColumnHandle).toBe('function')
    expect(typeof ext.setCellSelection).toBe('function')
  })

  it('编辑器默认 settings.tables 全 false（GFM 无语义按钮自然隐藏的前提）', () => {
    const editor = createEditorWithTable()
    const settings = (editor as unknown as {
      settings: { tables: Record<string, boolean> }
    }).settings.tables
    expect(settings.splitCells).toBe(false)
    expect(settings.cellBackgroundColor).toBe(false)
    expect(settings.cellTextColor).toBe(false)
    expect(settings.headers).toBe(false)
  })
})

describe('行列插入（扩展底层 prosemirror-tables 命令实证）', () => {
  it('下方插行：行数 +1，新行在目标行之后且为空', () => {
    const editor = createEditorWithTable()
    expect(tableShapeOf(editor)).toEqual({ rows: 3, cols: 3 })
    selectTextInCell(editor, 'a1')
    expect(runTableCommand(editor, addRowAfter as never)).toBe(true)
    expect(tableShapeOf(editor)).toEqual({ rows: 4, cols: 3 })
    const texts = tableCellTexts(editor)
    expect(texts[1]).toEqual(['a1', 'b1', 'c1'])
    expect(texts[2]).toEqual(['', '', ''])
    expect(texts[3]).toEqual(['a2', 'b2', 'c2'])
  })

  it('上方插行：新行在目标行之前', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'a2')
    expect(runTableCommand(editor, addRowBefore as never)).toBe(true)
    expect(tableShapeOf(editor)).toEqual({ rows: 4, cols: 3 })
    const texts = tableCellTexts(editor)
    expect(texts[2]).toEqual(['', '', ''])
    expect(texts[3]).toEqual(['a2', 'b2', 'c2'])
  })

  it('右侧插列：列数 +1，新列在目标列之后且为空', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'h1')
    expect(runTableCommand(editor, addColumnAfter as never)).toBe(true)
    expect(tableShapeOf(editor)).toEqual({ rows: 3, cols: 4 })
    const texts = tableCellTexts(editor)
    expect(texts[0]).toEqual(['h1', '', 'h2', 'h3'])
  })

  it('左侧插列：新列在目标列之前', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'h2')
    expect(runTableCommand(editor, addColumnBefore as never)).toBe(true)
    expect(tableShapeOf(editor)).toEqual({ rows: 3, cols: 4 })
    const texts = tableCellTexts(editor)
    expect(texts[0]).toEqual(['h1', '', 'h2', 'h3'])
  })
})

describe('行列删除（扩展底层 prosemirror-tables 命令实证）', () => {
  it('删除中间行：行数 -1，其余行内容保持', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'a1')
    expect(runTableCommand(editor, deleteRow as never)).toBe(true)
    expect(tableShapeOf(editor)).toEqual({ rows: 2, cols: 3 })
    const texts = tableCellTexts(editor)
    expect(texts[0]).toEqual(['h1', 'h2', 'h3'])
    expect(texts[1]).toEqual(['a2', 'b2', 'c2'])
  })

  it('删除中间列：列数 -1', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'b1')
    expect(runTableCommand(editor, deleteColumn as never)).toBe(true)
    expect(tableShapeOf(editor)).toEqual({ rows: 3, cols: 2 })
    const texts = tableCellTexts(editor)
    expect(texts[0]).toEqual(['h1', 'h3'])
    expect(texts[1]).toEqual(['a1', 'c1'])
  })

  it('末行/末列删除降级路径：removeBlocks 整表删除（菜单 fallback 的实证）', () => {
    const singleRow = createEditorWithTable([{ cells: [['x1'], ['x2']] }])
    const table = tableBlockOf(singleRow)
    singleRow.removeBlocks([table as never])
    expect(
      (singleRow.document as Array<{ type: string }>).some((block) => block.type === 'table')
    ).toBe(false)
    expect((singleRow.document as Array<{ type: string }>).length).toBe(2)
  })
})

describe('cropEmptyRowsOrColumns / addRowsOrColumns（扩展条底层实证）', () => {
  it('addRowsOrColumns：正数加行/列，返回新 rows', () => {
    const editor = createEditorWithTable()
    const ext = tableHandlesExt(editor)
    const block = tableBlockOf(editor)
    const addedRows = ext.addRowsOrColumns(block, 'rows', 2)
    expect(addedRows.length).toBe(5)
    const addedCols = ext.addRowsOrColumns(block, 'columns', 1)
    expect(addedCols.length).toBe(3)
    expect(addedCols[0].cells.length).toBe(4)
  })

  it('cropEmptyRowsOrColumns：尾部空行被裁剪', () => {
    const editor = createEditorWithTable([
      { cells: [['h1'], ['h2']] },
      { cells: [['a1'], ['b1']] },
      { cells: [[''], ['']] },
      { cells: [[''], ['']] }
    ])
    const ext = tableHandlesExt(editor)
    const block = tableBlockOf(editor)
    const cropped = ext.cropEmptyRowsOrColumns(block, 'rows')
    expect(cropped.length).toBe(2)
  })

  it('addRowsOrColumns 负数：裁剪尾部行（扩展条负向拖回拽语义）', () => {
    const editor = createEditorWithTable()
    const ext = tableHandlesExt(editor)
    const block = tableBlockOf(editor)
    const shrunk = ext.addRowsOrColumns(block, 'rows', -1)
    expect(shrunk.length).toBe(2)
  })
})

describe('行列操作的序列化与 undo（GFM 写回前提）', () => {
  it('插行/插列后序列化：GFM 管道表格形态正确', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'a2')
    expect(runTableCommand(editor, addRowAfter as never)).toBe(true)
    selectTextInCell(editor, 'h3')
    expect(runTableCommand(editor, addColumnAfter as never)).toBe(true)
    const markdown = serializeTable(editor)
    const lines = markdown.trim().split('\n')
    expect(lines.length).toBe(5)
    expect(lines[0]).toMatch(/^\|.*h1/)
    expect(lines[1]).toMatch(/\| *-{3,}/)
    for (const line of lines) {
      expect((line.match(/\|/g) ?? []).length).toBe(5)
    }
  })

  it('删行后 undo 恢复行列形状（prosemirror-tables 事务入 history）', () => {
    const editor = createEditorWithTable()
    expect(tableShapeOf(editor)).toEqual({ rows: 3, cols: 3 })
    selectTextInCell(editor, 'a1')
    expect(runTableCommand(editor, deleteRow as never)).toBe(true)
    expect(tableShapeOf(editor)).toEqual({ rows: 2, cols: 3 })
    expect(editor.undo()).toBe(true)
    expect(tableShapeOf(editor)).toEqual({ rows: 3, cols: 3 })
  })

  it('插列后 undo 恢复（insertColumn 入 history）', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'h1')
    expect(runTableCommand(editor, addColumnAfter as never)).toBe(true)
    expect(tableShapeOf(editor)).toEqual({ rows: 3, cols: 4 })
    expect(editor.undo()).toBe(true)
    expect(tableShapeOf(editor)).toEqual({ rows: 3, cols: 3 })
  })
})
