/**
 * tableActions headless 实证测试 —— 菜单显隐判定与多选计数的纯逻辑面。
 *
 * 覆盖：
 * - resolveCellTarget：文本光标在 cell 内 → 目标且非框选；在表格外 → null；
 *   CellSelection 多选 → cellSelecting=true（对齐原版 tableObserver.isSelecting 禁用态）；
 * - computeSelectionCounts：CellSelection 跨行/跨列的行列计数（菜单「插入 N 行/列」文案）。
 *
 * DOM 依赖面（菜单定位、列宽拖拽热区、portal）不在 node 环境覆盖——归 CDP 视觉验收。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { CellSelection } from '@tiptap/pm/tables'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { enablePlugins } from '../harness/harnessDriver'
import { computeSelectionCounts, resolveCellTarget } from './tableActions'

function createEditor(): BlockNoteEditor {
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
            { cells: [['a1'], ['b1'], ['c1']] },
            { cells: [['a2'], ['b2'], ['c2']] },
            { cells: [['a3'], ['b3'], ['c3']] }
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

function cellPosByText(editor: BlockNoteEditor, text: string): number {
  const tt = editor._tiptapEditor as unknown as {
    state: {
      doc: {
        descendants(cb: (node: { type: { name: string }; isText: boolean; text?: string }, pos: number) => boolean | void): void
        resolve(pos: number): {
          depth: number
          node(depth: number): { type: { name: string } }
          before(depth: number): number
        }
      }
    }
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
  const $pos = tt.state.doc.resolve(textPos)
  for (let depth = $pos.depth; depth >= 0; depth--) {
    const name = $pos.node(depth).type.name
    if (name === 'tableCell' || name === 'tableHeader') {
      return $pos.before(depth)
    }
  }
  throw new Error(`cell for text not found`)
}

function applyCellSelection(editor: BlockNoteEditor, anchorText: string, headText: string): void {
  const tt = editor._tiptapEditor as unknown as {
    state: {
      doc: unknown
      tr: { setSelection(sel: unknown): unknown }
    }
    view: { dispatch(tr: unknown): void }
  }
  const anchorPos = cellPosByText(editor, anchorText)
  const headPos = cellPosByText(editor, headText)
  const selection = CellSelection.create(tt.state.doc as never, anchorPos, headPos)
  const tr = tt.state.tr.setSelection(selection) as never
  tt.view.dispatch(tr)
}

describe('resolveCellTarget', () => {
  it('文本光标在单元格内：返回目标且非框选态', () => {
    const editor = createEditor()
    selectTextInCell(editor, 'a1')
    const target = resolveCellTarget(editor)
    expect(target).not.toBeNull()
    expect(target!.cellSelecting).toBe(false)
    expect(target!.tablePos).toBeGreaterThanOrEqual(0)
  })

  it('文本光标在表格外段落：null', () => {
    const editor = createEditor()
    selectTextInCell(editor, 'before')
    expect(resolveCellTarget(editor)).toBeNull()
  })

  it('CellSelection 多选：cellSelecting=true（对应原版 isSelecting 禁用态）', () => {
    const editor = createEditor()
    applyCellSelection(editor, 'a1', 'b2')
    const target = resolveCellTarget(editor)
    expect(target).not.toBeNull()
    expect(target!.cellSelecting).toBe(true)
  })
})

describe('computeSelectionCounts', () => {
  it('非多选文本光标：1×1', () => {
    const editor = createEditor()
    selectTextInCell(editor, 'a1')
    expect(computeSelectionCounts(editor)).toEqual({ columns: 1, rows: 1 })
  })

  it('跨 2 列 × 2 行多选：columns=2 rows=2', () => {
    const editor = createEditor()
    applyCellSelection(editor, 'a1', 'b2')
    expect(computeSelectionCounts(editor)).toEqual({ columns: 2, rows: 2 })
  })

  it('整行三列多选：columns=3 rows=1', () => {
    const editor = createEditor()
    applyCellSelection(editor, 'a1', 'c1')
    expect(computeSelectionCounts(editor)).toEqual({ columns: 3, rows: 1 })
  })

  it('纵向三行单列多选：columns=1 rows=3', () => {
    const editor = createEditor()
    applyCellSelection(editor, 'a1', 'a3')
    expect(computeSelectionCounts(editor)).toEqual({ columns: 1, rows: 3 })
  })
})
