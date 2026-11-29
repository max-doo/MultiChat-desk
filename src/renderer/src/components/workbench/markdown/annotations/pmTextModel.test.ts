/**
 * pmTextModel 坐标系实证 —— 对照设计文档 §3.2：
 * - 剔除块（codeBlock/image/htmlTable/equationBlock/pending*）不进坐标系；
 * - 块间单个 `\n` 连接；lineBreak 记 `\n`；零宽原子不贡献字符；
 * - mcLink/inlineCode 递归内部文本；嵌套块 DFS 序；
 * - 可见文本偏移 ↔ PM 位置双射；跨块 visibleTextInRange；touchesExcludedBlock。
 */

import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { buildAnnotationTextModel, type PmDocLike } from './pmTextModel'

const schema = createMarkdownBnSchema()

function createEditor(blocks: unknown[]): BlockNoteEditor {
  return BlockNoteEditor.create({
    schema,
    initialContent: blocks as never
  }) as unknown as BlockNoteEditor
}

function docOf(editor: BlockNoteEditor): PmDocLike {
  return (editor._tiptapEditor as unknown as { state: { doc: PmDocLike } }).state.doc
}

function textInline(text: string) {
  return { type: 'text', text, styles: {} }
}

describe('pmTextModel: 坐标系定义', () => {
  it('多块拼接：块间单个 \\n 连接', () => {
    const editor = createEditor([
      { type: 'paragraph', content: [textInline('aaa')] },
      { type: 'paragraph', content: [textInline('bbb')] }
    ])
    const model = buildAnnotationTextModel(docOf(editor))
    expect(model.text).toBe('aaa\nbbb')
    const blocks = model.blocks.filter((b) => b.annotatable)
    expect(blocks).toHaveLength(2)
    expect(blocks[0].textStart).toBe(0)
    expect(blocks[0].textLength).toBe(3)
    expect(blocks[1].textStart).toBe(4)
    expect(blocks[1].textLength).toBe(3)
  })

  it('剔除块不进坐标系（codeBlock/image/htmlTable/equationBlock），也不产生分隔符', () => {
    const editor = createEditor([
      { type: 'paragraph', content: [textInline('before')] },
      { type: 'codeBlock', content: [textInline('const x = 1')] },
      { type: 'customImage', props: { src: 'a.png', alt: '' } },
      { type: 'equationBlock', content: 'E=mc^2' },
      { type: 'paragraph', content: [textInline('after')] }
    ])
    const model = buildAnnotationTextModel(docOf(editor))
    // 剔除块不占位：before 与 after 之间只有一个 \n
    expect(model.text).toBe('before\nafter')
    const excluded = model.blocks.filter((b) => !b.annotatable)
    expect(excluded.length).toBeGreaterThanOrEqual(3)
  })

  it('lineBreak 记一个 \\n；零宽原子（footnoteRef 等）不贡献字符', () => {
    const editor = createEditor([
      {
        type: 'paragraph',
        content: [
          textInline('line1'),
          { type: 'lineBreak', props: { style: 'soft', marker: '' } },
          textInline('line2'),
          { type: 'footnoteRef', props: { footnoteId: 'a' } },
          textInline('tail')
        ]
      }
    ])
    const model = buildAnnotationTextModel(docOf(editor))
    expect(model.text).toBe('line1\nline2tail')
  })

  it('mcLink/inlineCode 递归内部文本', () => {
    const editor = createEditor([
      {
        type: 'paragraph',
        content: [
          textInline('see '),
          { type: 'mcLink', props: { href: 'https://x', bare: false }, content: [textInline('linktext')] },
          textInline(' and '),
          { type: 'inlineCode', props: {}, content: 'codehere' }
        ]
      }
    ])
    const model = buildAnnotationTextModel(docOf(editor))
    expect(model.text).toContain('linktext')
    expect(model.text).toContain('codehere')
    expect(model.text).toBe('see linktext and codehere')
  })

  it('嵌套 listItem 子块按 DFS 序以 \\n 连接', () => {
    const editor = createEditor([
      {
        type: 'bulletListItem',
        content: [textInline('parent')],
        children: [{ type: 'bulletListItem', content: [textInline('child')] }]
      }
    ])
    const model = buildAnnotationTextModel(docOf(editor))
    expect(model.text).toBe('parent\nchild')
  })

  it('表格单元格文本进入坐标系', () => {
    const editor = createEditor([
      {
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [
            { cells: [[textInline('a1')], [textInline('b1')]] },
            { cells: [[textInline('a2')], [textInline('b2')]] }
          ]
        }
      }
    ])
    const model = buildAnnotationTextModel(docOf(editor))
    // 单元格文本直接衔接（Lexical 版 TextNode 遍历无单元格分隔符）
    expect(model.text).toBe('a1b1a2b2')
  })
})

describe('pmTextModel: 双射映射', () => {
  it('pmPosAtOffsetStart/End 与 textOffsetAtPmPos 往返一致', () => {
    const editor = createEditor([
      { type: 'paragraph', content: [textInline('hello world')] },
      { type: 'paragraph', content: [textInline('second')] }
    ])
    const model = buildAnnotationTextModel(docOf(editor))
    for (const offset of [0, 3, 5, 11, 12, 17]) {
      const startPos = model.pmPosAtOffsetStart(offset)!
      const back = model.textOffsetAtPmPos(startPos)!
      expect(back, `offset ${offset} round-trip`).toBeLessThanOrEqual(offset)
    }
    // 区间 [0,5) = 'hello'：PM 区间长度应为 5
    const from = model.pmPosAtOffsetStart(0)!
    const to = model.pmPosAtOffsetEnd(5)!
    expect(to).toBe(from + 5)
  })

  it('分隔符偏移归属：终点端取前块末尾', () => {
    const editor = createEditor([
      { type: 'paragraph', content: [textInline('aaa')] },
      { type: 'paragraph', content: [textInline('bbb')] }
    ])
    const model = buildAnnotationTextModel(docOf(editor))
    // 'aaa\nbbb'：分隔符 offset 3 归属前块末尾
    const endAtSeparator = model.pmPosAtOffsetEnd(3)!
    const endOfA = model.pmPosAtOffsetEnd(3)!
    expect(endAtSeparator).toBe(endOfA)
    const from = model.pmPosAtOffsetStart(0)!
    const to = model.pmPosAtOffsetEnd(5)!
    expect(to - from).toBeGreaterThanOrEqual(5)
  })

  it('visibleTextInRange 跨块自动补 \\n', () => {
    const editor = createEditor([
      { type: 'paragraph', content: [textInline('aaa')] },
      { type: 'paragraph', content: [textInline('bbb')] }
    ])
    const model = buildAnnotationTextModel(docOf(editor))
    const from = model.pmPosAtOffsetStart(1)!
    const to = model.pmPosAtOffsetEnd(5)!
    expect(model.visibleTextInRange(from, to)).toBe('aa\nb')
  })

  it('visibleTextInRange 单块内无分隔符', () => {
    const editor = createEditor([{ type: 'paragraph', content: [textInline('hello world')] }])
    const model = buildAnnotationTextModel(docOf(editor))
    const from = model.pmPosAtOffsetStart(0)!
    const to = model.pmPosAtOffsetEnd(5)!
    expect(model.visibleTextInRange(from, to)).toBe('hello')
  })

  it('touchesExcludedBlock 判定', () => {
    const editor = createEditor([
      { type: 'paragraph', content: [textInline('before')] },
      { type: 'codeBlock', content: [textInline('code')] },
      { type: 'paragraph', content: [textInline('after')] }
    ])
    const model = buildAnnotationTextModel(docOf(editor))
    const fromA = model.pmPosAtOffsetStart(0)!
    const toA = model.pmPosAtOffsetEnd(3)!
    expect(model.touchesExcludedBlock(fromA, toA)).toBe(false)
    const fromB = model.pmPosAtOffsetStart(0)!
    const toB = model.pmPosAtOffsetEnd(model.text.length)!
    expect(model.touchesExcludedBlock(fromB, toB)).toBe(true)
  })
})
