/**
 * 选区高亮投影的 headless 实证。
 *
 * 验收矩阵：
 * - 行内 chip：选区覆盖双链/行内公式 → Decoration.node 精确覆盖整个原子节点并带 chip class；
 * - 整块高亮：选区跨过分隔线/公式块/代码块 → 各自 blockContainer 带整块 class（不止文字）；
 * - 光标（空选区）与「仅选中相邻普通文字」→ 零 decoration（不多涂）。
 *
 * 驱动方式与 headingFoldPm.test.ts 一致：create + extensions + enablePlugins 补丁
 * （不补丁则插件不在 state，测的是假语义）。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { TextSelection } from '@tiptap/pm/state'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { enablePlugins } from '../harness/harnessDriver'
import {
  BLOCK_SELECTION_TINT_CLASS,
  INLINE_CHIP_SELECTED_CLASS,
  markdownSelectionHighlightExtension
} from './selectionHighlight'

const schema = createMarkdownBnSchema()

function textInline(text: string): { type: string; text: string; styles: Record<string, never> } {
  return { type: 'text', text, styles: {} }
}

interface EditorStateLike {
  doc: {
    descendants: (
      cb: (
        node: { type: { name: string }; nodeSize: number; text?: string },
        pos: number
      ) => boolean | void
    ) => void
    nodeAt: (pos: number) => {
      type: { name: string }
      firstChild: { type: { name: string } } | null
    } | null
  }
  plugins: readonly {
    props: { decorations?: (state: never) => DecoSetLike | null | undefined }
  }[]
}

interface DecoLike {
  from: number
  to: number
  type: { attrs?: Record<string, string> }
}

interface DecoSetLike {
  find: () => DecoLike[]
}

function editorState(editor: BlockNoteEditor): EditorStateLike {
  return (editor._tiptapEditor as unknown as { state: EditorStateLike }).state
}

/** 逐插件取 decorations（本插件无自有 state，装饰全由选区推导） */
function decorationsWithClass(editor: BlockNoteEditor, className: string): DecoLike[] {
  const state = editorState(editor)
  const found: DecoLike[] = []
  for (const plugin of state.plugins) {
    const decorations = plugin.props.decorations?.(state as never)
    if (!decorations) continue
    for (const deco of decorations.find()) {
      // widget 等非节点装饰没有 attrs，直接跳过
      if ((deco.type.attrs?.class ?? '').includes(className)) found.push(deco)
    }
  }
  return found
}

function selectRange(editor: BlockNoteEditor, from: number, to: number): void {
  editor.transact((tr) => {
    const transaction = tr as unknown as {
      doc: never
      setSelection: (selection: unknown) => unknown
    }
    transaction.setSelection(TextSelection.create(transaction.doc, from, to))
  })
}

/** 文本节点起点（选区端点必须落在 inline content 内） */
function textPos(editor: BlockNoteEditor, text: string): number {
  let found = -1
  editorState(editor).doc.descendants((node, pos) => {
    if (found >= 0) return false
    if (node.type.name === 'text' && node.text === text) {
      found = pos
      return false
    }
    return true
  })
  if (found < 0) throw new Error(`text node not found: ${text}`)
  return found
}

/** 装饰落点 blockContainer 的内容块类型 */
function blockContentTypeAt(editor: BlockNoteEditor, pos: number): string {
  const node = editorState(editor).doc.nodeAt(pos)
  if (!node || node.type.name !== 'blockContainer') return '(not-block)'
  return node.firstChild?.type.name ?? '(empty)'
}

function bootInlineChipDoc(): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: [
      {
        type: 'paragraph',
        content: [
          textInline('前'),
          { type: 'wikiLink', props: { target: 'notes/a.md' } },
          textInline('中'),
          { type: 'inlineEquation', props: { latex: 'a_i' } },
          textInline('后')
        ]
      }
    ] as never,
    _tiptapOptions: { extensions: [markdownSelectionHighlightExtension] } as never
  }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

/** 段落 / 分隔线 / 段落 / 公式块 / 段落 / 代码块 / 图片块 / 段落 */
function bootBlockDoc(): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: [
      { type: 'paragraph', content: [textInline('前')] },
      { type: 'hr', props: { marker: '---' } },
      { type: 'paragraph', content: [textInline('中')] },
      { type: 'equationBlock', content: [textInline('a_i')] },
      { type: 'paragraph', content: [textInline('后')] },
      { type: 'codeBlock', props: { language: 'ts' }, content: [textInline('代码')] },
      { type: 'customImage', props: { src: 'pic.png' } },
      { type: 'paragraph', content: [textInline('尾')] },
      { type: 'callout', props: { alertType: 'note' }, content: [textInline('提示')] },
      {
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [{ cells: ['甲', '乙'] }, { cells: ['丙', '丁'] }]
        }
      },
      { type: 'paragraph', content: [textInline('终')] }
    ] as never,
    _tiptapOptions: { extensions: [markdownSelectionHighlightExtension] } as never
  }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

function chipRanges(editor: BlockNoteEditor): { from: number; to: number; name: string }[] {
  const ranges: { from: number; to: number; name: string }[] = []
  editorState(editor).doc.descendants((node, pos) => {
    if (node.type.name === 'wikiLink' || node.type.name === 'inlineEquation') {
      ranges.push({ from: pos, to: pos + node.nodeSize, name: node.type.name })
    }
    return true
  })
  return ranges
}

describe('行内 chip：选区整块高亮', () => {
  it('选区覆盖双链 chip → decoration 精确覆盖整个原子节点', () => {
    const editor = bootInlineChipDoc()
    const wiki = chipRanges(editor).find((range) => range.name === 'wikiLink')!
    selectRange(editor, wiki.from, wiki.to)

    const decorations = decorationsWithClass(editor, INLINE_CHIP_SELECTED_CLASS)
    expect(decorations.length).toBe(1)
    expect(decorations[0].from).toBe(wiki.from)
    expect(decorations[0].to).toBe(wiki.to)
  })

  it('选区覆盖行内公式 chip → 擦到即整块高亮', () => {
    const editor = bootInlineChipDoc()
    const equation = chipRanges(editor).find((range) => range.name === 'inlineEquation')!
    selectRange(editor, equation.from - 1, equation.to + 1)

    const decorations = decorationsWithClass(editor, INLINE_CHIP_SELECTED_CLASS)
    expect(decorations.length).toBe(1)
    expect(decorations[0].from).toBe(equation.from)
    expect(decorations[0].to).toBe(equation.to)
  })

  it('光标（空选区）与仅相邻文字都不投影', () => {
    const editor = bootInlineChipDoc()
    const wiki = chipRanges(editor).find((range) => range.name === 'wikiLink')!
    selectRange(editor, wiki.to, wiki.to)
    expect(decorationsWithClass(editor, INLINE_CHIP_SELECTED_CLASS)).toEqual([])

    selectRange(editor, wiki.from - 1, wiki.from)
    expect(decorationsWithClass(editor, INLINE_CHIP_SELECTED_CLASS)).toEqual([])
  })
})

describe('非文字块与代码块：选区整块高亮', () => {
  it('选区跨过分隔线 → hr 的 blockContainer 整块命中', () => {
    const editor = bootBlockDoc()
    selectRange(editor, textPos(editor, '前'), textPos(editor, '中'))

    const decorations = decorationsWithClass(editor, BLOCK_SELECTION_TINT_CLASS)
    expect(decorations.length).toBe(1)
    expect(blockContentTypeAt(editor, decorations[0].from)).toBe('hr')
  })

  it('选区跨过公式块 → equationBlock 的 blockContainer 整块命中', () => {
    const editor = bootBlockDoc()
    selectRange(editor, textPos(editor, '中'), textPos(editor, '后'))

    const decorations = decorationsWithClass(editor, BLOCK_SELECTION_TINT_CLASS)
    expect(decorations.length).toBe(1)
    expect(blockContentTypeAt(editor, decorations[0].from)).toBe('equationBlock')
  })

  it('选区进入代码块 → codeBlock 的 blockContainer 整块命中（含块内文字）', () => {
    const editor = bootBlockDoc()
    selectRange(editor, textPos(editor, '后'), textPos(editor, '代码') + 1)

    const decorations = decorationsWithClass(editor, BLOCK_SELECTION_TINT_CLASS)
    expect(decorations.length).toBe(1)
    expect(blockContentTypeAt(editor, decorations[0].from)).toBe('codeBlock')
  })

  it('选区跨过图片块 → customImage 的 blockContainer 整块命中', () => {
    const editor = bootBlockDoc()
    selectRange(editor, textPos(editor, '后'), textPos(editor, '尾'))

    const contentTypes = decorationsWithClass(editor, BLOCK_SELECTION_TINT_CLASS).map((deco) =>
      blockContentTypeAt(editor, deco.from)
    )
    expect(contentTypes).toEqual(['codeBlock', 'customImage'])
  })

  it('选区跨过高亮块 → callout 的 blockContainer 整块命中', () => {
    const editor = bootBlockDoc()
    selectRange(editor, textPos(editor, '尾'), textPos(editor, '提示'))

    const contentTypes = decorationsWithClass(editor, BLOCK_SELECTION_TINT_CLASS).map((deco) =>
      blockContentTypeAt(editor, deco.from)
    )
    expect(contentTypes).toEqual(['callout'])
  })

  it('选区跨过表格 → table 的 blockContainer 整块命中', () => {
    const editor = bootBlockDoc()
    selectRange(editor, textPos(editor, '提示'), textPos(editor, '终'))

    const contentTypes = decorationsWithClass(editor, BLOCK_SELECTION_TINT_CLASS).map((deco) =>
      blockContentTypeAt(editor, deco.from)
    )
    expect(contentTypes).toContain('table')
  })

  it('仅选中普通段落不产生整块高亮', () => {    const editor = bootBlockDoc()
    selectRange(editor, textPos(editor, '前'), textPos(editor, '前') + 1)
    expect(decorationsWithClass(editor, BLOCK_SELECTION_TINT_CLASS)).toEqual([])
  })
})
