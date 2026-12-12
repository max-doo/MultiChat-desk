/**
 * 自定义 inline spec 的 headless schema 级测试：
 * 8 个契约 inline（footnoteRef/wikiLink/citation/comment/inlineEquation/sup/sub/lineBreak）
 * 的段落混排、JSON 往返（BN json ↔ PM doc）、props 完整性与原子边界行为。
 */
import { describe, expect, it, vi } from 'vitest'
import { BlockNoteEditor, BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs, defaultStyleSpecs } from '@blocknote/core'
import { createCustomBlockSpecs, createCustomInlineContentSpecs } from './index'
import { enablePlugins } from './testHelpers'

// workbenchStore 的 window.api 副作用在 Node harness 不存在，见 blockSpecs.test.ts 同注释
vi.mock('../../../../store/workbenchStore', () => ({
  useWorkbenchStore: (selector?: (state: unknown) => unknown) =>
    selector ? selector({}) : {},
  useWorkbenchPaneStoreApi: () => ({ getState: () => ({}) })
}))

const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    ...createCustomBlockSpecs()
  },
  inlineContentSpecs: {
    ...defaultInlineContentSpecs,
    ...createCustomInlineContentSpecs()
  },
  styleSpecs: defaultStyleSpecs
})

function makeEditor(initialContent: unknown[]) {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: initialContent as never
  })
  enablePlugins(editor)
  return editor
}

function roundTrip(editor: { document: unknown }) {
  const json = JSON.parse(JSON.stringify(editor.document))
  return BlockNoteEditor.create({ schema, initialContent: json as never })
}

describe('atom inline —— 段落混排与边界', () => {
  it('五种 atom inline 混排于段落', () => {
    const editor = makeEditor([
      {
        type: 'paragraph',
        content: [
          'before ',
          { type: 'footnoteRef', props: { footnoteId: 'a' } },
          ' mid ',
          { type: 'wikiLink', props: { target: 'Doc.md' } },
          ' ',
          { type: 'citation', props: { raw: '[see @a; @b]' } },
          ' ',
          { type: 'comment', props: {}, content: '<!-- x -->' },
          ' ',
          { type: 'inlineEquation', props: { latex: 'x^2' } },
          ' end'
        ]
      }
    ])
    const types = (editor.document[0].content as Array<{ type: string }>).map((c) => c.type)
    expect(types).toEqual([
      'text', 'footnoteRef', 'text', 'wikiLink', 'text', 'citation', 'text', 'comment', 'text', 'inlineEquation', 'text'
    ])
  })

  it('相邻原子、段首段尾紧贴文本无空白', () => {
    const editor = makeEditor([
      {
        type: 'paragraph',
        content: [
          { type: 'inlineEquation', props: { latex: 'E=mc^2' } },
          'is famous',
          { type: 'footnoteRef', props: { footnoteId: 'x' } },
          { type: 'footnoteRef', props: { footnoteId: 'y' } }
        ]
      }
    ])
    const types = (editor.document[0].content as Array<{ type: string }>).map((c) => c.type)
    expect(types).toEqual(['inlineEquation', 'text', 'footnoteRef', 'footnoteRef'])
  })

  it('BN json 往返后 props 完整', () => {
    const editor = makeEditor([
      {
        type: 'paragraph',
        content: [
          { type: 'footnoteRef', props: { footnoteId: 'n-1' } },
          { type: 'wikiLink', props: { target: 'a/b.md#sec', display: 'custom', anchor: 'sec' } },
          { type: 'citation', props: { raw: '[see @a; @b, p. 3]' } },
          { type: 'comment', props: {}, content: '<!-- multi word -->' },
          { type: 'inlineEquation', props: { latex: '\\alpha + \\beta' } }
        ]
      }
    ])
    const editor2 = roundTrip(editor)
    const content = editor2.document[0].content as Array<{
      type: string
      props?: Record<string, unknown>
      content?: unknown
    }>
    const find = (type: string) => content.find((c) => c.type === type)
    expect(find('footnoteRef')?.props?.footnoteId).toBe('n-1')
    expect(find('wikiLink')?.props?.target).toBe('a/b.md#sec')
    expect(find('wikiLink')?.props?.display).toBe('custom')
    expect(find('wikiLink')?.props?.anchor).toBe('sec')
    expect(find('citation')?.props?.raw).toBe('[see @a; @b, p. 3]')
    expect(JSON.stringify(find('comment')?.content)).toContain('<!-- multi word -->')
    expect(find('inlineEquation')?.props?.latex).toBe('\\alpha + \\beta')
  })

  it('PM 层原子性确认：atom/selectable/attrs', () => {
    const pmSchema = schema.inlineContentSchema
    expect(pmSchema.footnoteRef).toBeTruthy()
    const editor = makeEditor([{ type: 'paragraph', content: 'x' }])
    const fnType = editor.pmSchema.nodes.footnoteRef
    expect(fnType.spec.inline).toBe(true)
    expect(fnType.spec.group).toBe('inline')
    expect(fnType.spec.atom).toBe(true)
    expect(Object.keys(fnType.spec.attrs ?? {})).toContain('footnoteId')
    // wikiLink 三 props 均在 attrs
    const wlType = editor.pmSchema.nodes.wikiLink
    expect(Object.keys(wlType.spec.attrs ?? {})).toEqual(expect.arrayContaining(['target', 'display', 'anchor']))
    // lineBreak 的 style/marker
    const lbType = editor.pmSchema.nodes.lineBreak
    expect(Object.keys(lbType.spec.attrs ?? {})).toEqual(expect.arrayContaining(['style', 'marker']))
  })

  it('verbatim raw 含特殊字符逐字节往返（引文分号/注释多空格）', () => {
    const raw1 = '[see @doe2020; @smith21, pp. 3-5]'
    const raw2 = '<!--  spaced   comment  -->'
    const editor = makeEditor([
      {
        type: 'paragraph',
        content: [
          { type: 'citation', props: { raw: raw1 } },
          { type: 'comment', props: {}, content: raw2 }
        ]
      }
    ])
    const editor2 = roundTrip(editor)
    const content = editor2.document[0].content as Array<{ type: string; props?: { raw?: string }; content?: unknown }>
    expect(content.find((c) => c.type === 'citation')?.props?.raw).toBe(raw1)
    expect(JSON.stringify(content.find((c) => c.type === 'comment')?.content)).toContain(raw2)
  })

  it('comment 为非原子 styled inline，可局部删除内部文字', () => {
    const editor = makeEditor([
      {
        type: 'paragraph',
        content: [{ type: 'comment', props: {}, content: '<!-- hello -->' }]
      }
    ])
    expect(editor.pmSchema.nodes.comment.spec.atom).toBeFalsy()
    expect(editor.pmSchema.nodes.comment.spec.content).toBe('inline*')

    let commentPos = -1
    editor.prosemirrorState.doc.descendants((node, pos) => {
      if (node.type.name === 'comment') {
        commentPos = pos
        return false
      }
    })
    expect(commentPos).toBeGreaterThanOrEqual(0)

    editor.transact((tr) => {
      tr.delete(commentPos + 1, commentPos + 2)
    })

    const content = editor.document[0].content as Array<{ type: string; content?: unknown }>
    expect(JSON.stringify(content.find((c) => c.type === 'comment')?.content)).toContain('!-- hello -->')
  })
})

describe('styled inline —— sup/sub', () => {
  it('styled 内容承载内部 styled text 并往返', () => {
    const editor = makeEditor([
      {
        type: 'paragraph',
        content: [
          'x',
          { type: 'sup', content: '2' },
          ' + y',
          { type: 'sub', content: [{ type: 'text', text: 'i', styles: { italic: true } }] }
        ]
      }
    ])
    const content = editor.document[0].content as Array<{ type: string; content?: unknown }>
    expect(JSON.stringify(content.find((c) => c.type === 'sup')?.content)).toContain('2')
    const editor2 = roundTrip(editor)
    const content2 = editor2.document[0].content as Array<{ type: string; content?: unknown }>
    expect(JSON.stringify(content2.find((c) => c.type === 'sub')?.content)).toContain('i')
  })

  it('PM 层 sup/sub 非 atom（styled 内容可编辑）', () => {
    const editor = makeEditor([{ type: 'paragraph', content: 'x' }])
    expect(editor.pmSchema.nodes.sup.spec.atom).toBeFalsy()
    expect(editor.pmSchema.nodes.sub.spec.atom).toBeFalsy()
    // content:'styled' → PM content 表达式 inline*
    expect(editor.pmSchema.nodes.sup.spec.content).toBe('inline*')
  })
})

describe('lineBreak 原子 inline', () => {
  it('三形态 style props 逐字往返', () => {
    const editor = makeEditor([
      {
        type: 'paragraph',
        content: [
          'line1',
          { type: 'lineBreak', props: { style: 'spaces', marker: '  ' } },
          'line2',
          { type: 'lineBreak', props: { style: 'backslash' } },
          'line3',
          { type: 'lineBreak', props: { style: 'soft' } },
          'line4'
        ]
      }
    ])
    const content = editor.document[0].content as Array<{ type: string; props?: Record<string, unknown> }>
    const breaks = content.filter((c) => c.type === 'lineBreak')
    expect(breaks.length).toBe(3)
    expect(breaks[0].props?.style).toBe('spaces')
    expect(breaks[0].props?.marker).toBe('  ')
    expect(breaks[1].props?.style).toBe('backslash')
    expect(breaks[2].props?.style).toBe('soft')

    const editor2 = roundTrip(editor)
    const content2 = editor2.document[0].content as Array<{ type: string; props?: Record<string, unknown> }>
    expect(content2.filter((c) => c.type === 'lineBreak').length).toBe(3)
  })

  it('lineBreak 为 atom（content none）', () => {
    const editor = makeEditor([{ type: 'paragraph', content: 'x' }])
    expect(editor.pmSchema.nodes.lineBreak.spec.atom).toBe(true)
  })
})

describe('insertInlineContent 编程插入', () => {
  it('光标处插入 atom inline', () => {
    const editor = makeEditor([{ type: 'paragraph', content: 'hello' }])
    editor.setTextCursorPosition(editor.document[0].id, 'end')
    editor.insertInlineContent([{ type: 'citation', props: { raw: '[@key]' } }] as never)
    const content = editor.document[0].content as Array<{ type: string }>
    expect(content[content.length - 1].type).toBe('citation')
  })

  it('原子两侧输入文本保持原子完整', () => {
    const editor = makeEditor([
      {
        type: 'paragraph',
        content: [{ type: 'inlineEquation', props: { latex: 'x' } }, 'tail']
      }
    ])
    editor.setTextCursorPosition(editor.document[0].id, 'end')
    editor.transact((tr) => {
      tr.insertText('!')
    })
    const content = editor.document[0].content as Array<{ type: string; text?: string }>
    expect(content.filter((c) => c.type === 'inlineEquation').length).toBe(1)
    expect((content[content.length - 1].text ?? '').endsWith('!')).toBe(true)
  })
})
