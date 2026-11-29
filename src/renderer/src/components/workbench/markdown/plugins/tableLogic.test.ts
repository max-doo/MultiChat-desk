/**
 * tableLogic headless 实证测试 —— prosemirror-tables 命令在 BN 表格 schema 上的行为验收。
 *
 * 覆盖（对照原版 WorkbenchTableActionMenuPlugin 语义）：
 * - 行列插入（前/后）、删除行列、删除整表；
 * - 唯一行/列删除降级为整表删除（空容器 schema 防护）；
 * - 不在表格内时操作 no-op；
 * - 列宽读写（colwidth attr）；列宽调整不动表格文本内容；
 * - 行列操作后 undo 可逆（prosemirror-tables 事务入 history）。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { enablePlugins } from '../harness/harnessDriver'
import {
  applyTableAction,
  caretInTableCell,
  findTableContext,
  MIN_COLUMN_WIDTH,
  readColumnWidths,
  resizeTableColumn
} from './tableLogic'

function createEditorWithTable(): BlockNoteEditor {
  const schema = createMarkdownBnSchema()
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: [
      { type: 'paragraph', content: 'before' } as never,
      {
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [
            { cells: [['a1'], ['c1']] },
            { cells: [['a2'], ['c2']] }
          ]
        }
      } as never,
      { type: 'paragraph', content: 'after' } as never
    ] as never
  }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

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

interface TableContentShape {
  type: string
  rows: { cells: unknown[] }[]
  columnWidths?: unknown
}

function tableBlock(editor: BlockNoteEditor): { type: string; content: TableContentShape } | undefined {
  return (editor.document as unknown as { type: string; content: TableContentShape }[]).find((b) => b.type === 'table')
}

function cellTextMatrix(editor: BlockNoteEditor): string[][] {
  const table = tableBlock(editor)
  if (!table) return []
  return table.content.rows.map((row) =>
    row.cells.map((cell) => {
      if (typeof cell === 'string') return cell
      if (Array.isArray(cell)) {
        return cell.map((part) => (typeof part === 'string' ? part : ((part as { text?: string }).text ?? ''))).join('')
      }
      // tableCell 对象形态（行列操作后 PM→BN json 的常态）：content 为 inline 数组
      const obj = cell as { content?: unknown }
      if (Array.isArray(obj.content)) {
        return (obj.content as unknown[])
          .map((part) => (typeof part === 'string' ? part : ((part as { text?: string }).text ?? '')))
          .join('')
      }
      return ''
    })
  )
}

describe('findTableContext / caretInTableCell', () => {
  it('光标在单元格内时返回表格上下文；在表格外时 null', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'a1')
    const state = (editor._tiptapEditor as unknown as { state: never }).state
    const ctx = findTableContext(state as never)
    expect(ctx).not.toBeNull()
    expect(ctx!.containerPos).toBeGreaterThanOrEqual(0)
    expect(caretInTableCell(editor)).not.toBeNull()
  })
})

describe('applyTableAction 行列操作', () => {
  it('insertAfter 行：行数 +1', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'a1')
    expect(applyTableAction(editor, { type: 'row', action: 'insertAfter' })).toBe(true)
    expect(tableBlock(editor)!.content.rows).toHaveLength(3)
  })

  it('insertBefore 行：在原行前插入', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'a1')
    expect(applyTableAction(editor, { type: 'row', action: 'insertBefore' })).toBe(true)
    const matrix = cellTextMatrix(editor)
    expect(matrix).toHaveLength(3)
    expect(matrix[1][0]).toBe('a1')
    expect(matrix[1][1]).toBe('c1')
  })

  it('insertAfter/insertBefore 列：列数 +1', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'a1')
    expect(applyTableAction(editor, { type: 'column', action: 'insertAfter' })).toBe(true)
    expect(tableBlock(editor)!.content.rows[0].cells).toHaveLength(3)
    const editor2 = createEditorWithTable()
    selectTextInCell(editor2, 'a1')
    expect(applyTableAction(editor2, { type: 'column', action: 'insertBefore' })).toBe(true)
    expect(tableBlock(editor2)!.content.rows[0].cells).toHaveLength(3)
  })

  it('delete 行：行数 -1', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'a1')
    expect(applyTableAction(editor, { type: 'row', action: 'delete' })).toBe(true)
    expect(tableBlock(editor)!.content.rows).toHaveLength(1)
  })

  it('delete 列：列数 -1', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'a1')
    expect(applyTableAction(editor, { type: 'column', action: 'delete' })).toBe(true)
    expect(tableBlock(editor)!.content.rows[0].cells).toHaveLength(1)
  })

  it('deleteTable：整个表格块移除，前后段落保留', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'a1')
    expect(applyTableAction(editor, { type: 'deleteTable' })).toBe(true)
    expect(tableBlock(editor)).toBeUndefined()
    const types = (editor.document as { type: string }[]).map((b) => b.type)
    expect(types).toEqual(['paragraph', 'paragraph'])
  })

  it('删除唯一行降级为删整表（空表 schema 防护）', () => {
    const schema = createMarkdownBnSchema()
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: [
        {
          type: 'table',
          content: { type: 'tableContent', rows: [{ cells: [['only']] }] }
        } as never
      ] as never
    }) as unknown as BlockNoteEditor
    enablePlugins(editor)
    selectTextInCell(editor, 'only')
    expect(applyTableAction(editor, { type: 'row', action: 'delete' })).toBe(true)
    expect((editor.document as { type: string }[]).some((b) => b.type === 'table')).toBe(false)
  })

  it('删除唯一列降级为删整表', () => {
    const schema = createMarkdownBnSchema()
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: [
        {
          type: 'table',
          content: { type: 'tableContent', rows: [{ cells: [['x']] }, { cells: [['y']] }] }
        } as never
      ] as never
    }) as unknown as BlockNoteEditor
    enablePlugins(editor)
    selectTextInCell(editor, 'x')
    expect(applyTableAction(editor, { type: 'column', action: 'delete' })).toBe(true)
    expect((editor.document as { type: string }[]).some((b) => b.type === 'table')).toBe(false)
  })

  it('不在表格内时操作 no-op 返回 false', () => {
    const schema = createMarkdownBnSchema()
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: [{ type: 'paragraph', content: 'plain' }] as never
    }) as unknown as BlockNoteEditor
    enablePlugins(editor)
    expect(applyTableAction(editor, { type: 'row', action: 'insertAfter' })).toBe(false)
    expect(applyTableAction(editor, { type: 'deleteTable' })).toBe(false)
  })

  it('行列操作可 undo（prosemirror-tables 事务入 history）', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'a1')
    applyTableAction(editor, { type: 'row', action: 'insertAfter' })
    expect(tableBlock(editor)!.content.rows).toHaveLength(3)
    expect(editor.undo()).toBe(true)
    expect(tableBlock(editor)!.content.rows).toHaveLength(2)
  })
})

describe('列宽视觉态', () => {
  it('resizeTableColumn 写第一行 cell colwidth，最小宽度约束生效', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'a1')
    expect(resizeTableColumn(editor, 0, 50)).toBe(true)
    const widths = readColumnWidths(editor)
    expect(widths).not.toBeNull()
    expect(widths![0]).toBe(MIN_COLUMN_WIDTH + 50)
    resizeTableColumn(editor, 0, -9999)
    expect(readColumnWidths(editor)![0]).toBe(MIN_COLUMN_WIDTH)
  })

  it('列宽调整不动表格文本内容（markdown 序列化语义无影响）', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'a1')
    const before = cellTextMatrix(editor)
    resizeTableColumn(editor, 1, 30)
    expect(cellTextMatrix(editor)).toEqual(before)
  })

  it('不在表格内时 resize no-op', () => {
    const schema = createMarkdownBnSchema()
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: [{ type: 'paragraph', content: 'plain' }] as never
    }) as unknown as BlockNoteEditor
    enablePlugins(editor)
    expect(resizeTableColumn(editor, 0, 50)).toBe(false)
  })

  it('列宽写入反映到 BN json content.columnWidths（diff 归一裁决点的实证）', () => {
    const editor = createEditorWithTable()
    selectTextInCell(editor, 'a1')
    // 初始：从 markdown 导入的表格无 columnWidths 键（或全 null）——序列化无列宽语义
    const before = tableBlock(editor)!.content.columnWidths
    if (before !== undefined) {
      expect((before as (number | null)[]).every((w) => w == null)).toBe(true)
    }
    expect(resizeTableColumn(editor, 0, 50)).toBe(true)
    const after = tableBlock(editor)!.content.columnWidths as (number | null)[] | undefined
    expect(after).toBeDefined()
    expect(after![0]).toBe(MIN_COLUMN_WIDTH + 50)
    expect(after![1] ?? null).toBeNull()
  })
})
