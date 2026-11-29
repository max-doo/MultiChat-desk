/**
 * 脚注状态投影（footnoteStatusExtension / buildFootnoteStatusDecorations）的 headless 实证。
 *
 * 覆盖：
 * - missing 引用（有引用无定义）产出 data-footnote-missing node decoration；
 * - unreferenced 定义（有定义无引用）产出 data-footnote-unreferenced node decoration；
 * - 正常配对（引用+定义）不产生状态装饰；
 * - 扩展经 _tiptapOptions.extensions 挂载后 DecorationSet 入 state、docChanged 事务后重建。
 *
 * 背景（冻结根因关联）：本投影为 codeHighlight 冻结修复的同族迁移——
 * 原 editor.onChange + setAttribute DOM 写投影在实机引发 PM 回读重渲染循环，
 * 改 PM 原生 Decoration.node 通道后由本测试固化语义。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { enablePlugins } from '../harness/harnessDriver'
import {
  buildFootnoteStatusDecorations,
  footnoteStatusExtension,
  mcFootnoteStatusPluginKey
} from './footnoteInteractions'

const schema = createMarkdownBnSchema()

function boot(
  blocks: Array<{ type: string; content?: unknown; props?: Record<string, unknown> }>,
  withExtension = false
): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: blocks as never,
    ...(withExtension ? { _tiptapOptions: { extensions: [footnoteStatusExtension] } } : {})
  } as never) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

function stateOf(editor: BlockNoteEditor): never {
  return (editor.prosemirrorView as unknown as { state: never }).state
}

interface DecoProbe {
  from: number
  to: number
  type?: { attrs?: Record<string, string> }
}

function findDecos(editor: BlockNoteEditor): DecoProbe[] {
  const decoSet = mcFootnoteStatusPluginKey.getState(stateOf(editor)) as unknown as {
    find: () => DecoProbe[]
  } | null
  return decoSet?.find() ?? []
}

function docOf(editor: BlockNoteEditor): never {
  return (editor.prosemirrorView as unknown as { state: { doc: never } }).state.doc
}

describe('buildFootnoteStatusDecorations 纯扫描', () => {
  it('missing 引用产出 data-footnote-missing decoration', () => {
    const editor = boot([
      { type: 'paragraph', content: [{ type: 'footnoteRef', props: { footnoteId: 'ghost' } }] }
    ])
    const decos = buildFootnoteStatusDecorations(docOf(editor) as never)
    expect(decos.length).toBe(1)
    const attrs = (decos[0] as unknown as { type: { attrs: Record<string, string> } }).type.attrs
    expect(attrs['data-footnote-missing']).toBe('true')
  })

  it('unreferenced 定义产出 data-footnote-unreferenced decoration', () => {
    const editor = boot([
      { type: 'paragraph', content: [{ type: 'text', text: 'x', styles: {} }] },
      {
        type: 'footnoteDef',
        props: { footnoteId: 'orphan' },
        content: [{ type: 'text', text: 'def', styles: {} }]
      }
    ])
    const decos = buildFootnoteStatusDecorations(docOf(editor) as never)
    expect(decos.length).toBe(1)
    const attrs = (decos[0] as unknown as { type: { attrs: Record<string, string> } }).type.attrs
    expect(attrs['data-footnote-unreferenced']).toBe('true')
  })

  it('引用+定义配对不产生状态装饰', () => {
    const editor = boot([
      { type: 'paragraph', content: [{ type: 'footnoteRef', props: { footnoteId: 'a' } }] },
      {
        type: 'footnoteDef',
        props: { footnoteId: 'a' },
        content: [{ type: 'text', text: 'def', styles: {} }]
      }
    ])
    const decos = buildFootnoteStatusDecorations(docOf(editor) as never)
    expect(decos.length).toBe(0)
  })
})

describe('footnoteStatusExtension 集成', () => {
  it('挂载后 missing 装饰出现在 state，配对修复后消失', () => {
    const editor = boot(
      [{ type: 'paragraph', content: [{ type: 'footnoteRef', props: { footnoteId: 'ghost' } }] }],
      true
    )
    expect(findDecos(editor).length).toBe(1)

    // 追加匹配定义 → 文档变化 → 装饰重建为空
    editor.insertBlocks(
      [
        {
          type: 'footnoteDef',
          props: { footnoteId: 'ghost' },
          content: [{ type: 'text', text: 'now defined', styles: {} }]
        } as never
      ],
      editor.document[editor.document.length - 1] as never,
      'after' as never
    )
    expect(findDecos(editor).length).toBe(0)
  })

  it('非文档变化事务不重建装饰集（docChanged 门槛）', () => {
    const editor = boot(
      [{ type: 'paragraph', content: [{ type: 'footnoteRef', props: { footnoteId: 'ghost' } }] }],
      true
    )
    const before = mcFootnoteStatusPluginKey.getState(stateOf(editor))
    editor.transact((tr) => {
      (tr as unknown as { setMeta: (key: string, value: unknown) => void }).setMeta('noop', true)
    })
    const after = mcFootnoteStatusPluginKey.getState(stateOf(editor))
    expect(after).toBe(before)
  })

  it('无脚注文档不产生装饰', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'plain', styles: {} }] }], true)
    expect(findDecos(editor).length).toBe(0)
  })
})
