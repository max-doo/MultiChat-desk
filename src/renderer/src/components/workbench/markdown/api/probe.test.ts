/**
 * 门面实现的实证探针（w6_api）——先把 PM 位置算术与 BN API 行为钉死再编码。
 * 探针结论以注释固化在本文件断言旁；门面实现以这些结论为依据，不发明 API。
 */

import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { undoDepth, redoDepth } from '@tiptap/pm/history'
import { createMarkdownBnSchema, type BnJsonBlock } from '../core/irBlockNote'
import { enablePlugins } from '../harness/harnessDriver'

const schema = createMarkdownBnSchema()

function boot(blocks: BnJsonBlock[]): BlockNoteEditor {
  const editor = BlockNoteEditor.create({ schema, initialContent: blocks as never }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

describe('probe: PM 文档结构与位置算术', () => {
  it('doc.descendants 的 pos 是绝对文档位置，文本内容起始于 pos+1', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'abc', styles: {} }] } as never])
    const doc = editor.prosemirrorView.state.doc as unknown as {
      descendants: (cb: (node: { type: { name: string }; isText: boolean; text?: string; nodeSize: number }, pos: number) => boolean | void) => void
      nodeSize: number
    }
    const seen: { type: string; pos: number; size: number; text?: string }[] = []
    doc.descendants((node, pos) => {
      seen.push({ type: node.type.name, pos, size: node.nodeSize, text: node.text })
      return true
    })
    const textEntry = seen.find((s) => s.type === 'text')
    const paragraphEntry = seen.find((s) => s.type === 'paragraph')
    const containerEntry = seen.find((s) => s.type === 'blockContainer')
    expect(containerEntry?.pos).toBe(1)
    expect(paragraphEntry?.pos).toBe(2)
    expect(textEntry?.pos).toBe(3)
    // eslint-disable-next-line no-console
    console.log('structure:', JSON.stringify(seen))
  })

  it('叶子 inline 原子（lineBreak/footnoteRef）nodeSize 与位置形态', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'a', styles: {} },
          { type: 'lineBreak', props: { style: 'soft' } },
          { type: 'text', text: 'b', styles: {} },
          { type: 'footnoteRef', props: { footnoteId: 'n1' } },
          { type: 'text', text: 'c', styles: {} }
        ]
      } as never
    ])
    const doc = editor.prosemirrorView.state.doc as unknown as {
      descendants: (cb: (node: { type: { name: string }; isText: boolean; nodeSize: number }, pos: number) => boolean | void) => void
    }
    const leafs: { type: string; pos: number; size: number }[] = []
    doc.descendants((node, pos) => {
      if (!['paragraph', 'blockContainer', 'blockGroup'].includes(node.type.name)) {
        leafs.push({ type: node.type.name, pos, size: node.nodeSize })
      }
      return true
    })
    const lb = leafs.find((l) => l.type === 'lineBreak')
    const fn = leafs.find((l) => l.type === 'footnoteRef')
    expect(lb?.size).toBe(1)
    expect(fn?.size).toBe(1)
    // eslint-disable-next-line no-console
    console.log('leaf positions:', JSON.stringify(leafs))
  })

  it('plain 内容块（codeBlock/equationBlock）内部结构', () => {
    const editor = boot([
      { type: 'codeBlock', props: { language: 'ts' }, content: 'line1\nline2' } as never,
      { type: 'equationBlock', content: 'x^2' } as never
    ])
    const doc = editor.prosemirrorView.state.doc as unknown as {
      descendants: (cb: (node: { type: { name: string }; isText: boolean; text?: string; nodeSize: number }, pos: number) => boolean | void) => void
    }
    const shapes: string[] = []
    doc.descendants((node, pos) => {
      shapes.push(`${node.type.name}@${pos}${node.isText ? ` text=${JSON.stringify(node.text)}` : ''}`)
      return true
    })
    // eslint-disable-next-line no-console
    console.log('plain shapes:', shapes.join(' | '))
    expect(shapes.some((s) => s.startsWith('codeBlock@'))).toBe(true)
  })

  it('table 块内部结构（tableParagraph 下钻）', () => {
    const editor = boot([
      {
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [{ cells: [[{ type: 'text', text: 'cellA', styles: {} }], [{ type: 'text', text: 'cellB', styles: {} }]] }]
        }
      } as never
    ])
    const doc = editor.prosemirrorView.state.doc as unknown as {
      descendants: (cb: (node: { type: { name: string }; isText: boolean; text?: string; nodeSize: number }, pos: number) => boolean | void) => void
    }
    const shapes: string[] = []
    doc.descendants((node, pos) => {
      shapes.push(`${node.type.name}@${pos}${node.isText ? ` text=${JSON.stringify(node.text)}` : ''}`)
      return true
    })
    // eslint-disable-next-line no-console
    console.log('table shapes:', shapes.join(' | '))
    expect(shapes.some((s) => s.startsWith('tableParagraph@'))).toBe(true)
  })
})

describe('probe: 选区与文本提取', () => {
  it('setTextSelection + 读取 PM selection 的 from/to', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'hello world', styles: {} }] } as never])
    const tt = editor._tiptapEditor as unknown as {
      commands: { setTextSelection: (range: { from: number; to: number }) => boolean }
      state: { selection: { from: number; to: number; empty: boolean } }
    }
    tt.commands.setTextSelection({ from: 4, to: 9 })
    expect(tt.state.selection.from).toBe(4)
    expect(tt.state.selection.to).toBe(9)
    expect(editor.getSelectedText()).toBe('ello ')
  })

  it('nodesBetween 回调位置形态', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'abc', styles: {} }] } as never])
    const doc = editor.prosemirrorView.state.doc as unknown as {
      nodesBetween: (from: number, to: number, cb: (node: { type: { name: string } }, pos: number) => boolean | void) => void
      content: { size: number }
    }
    const seen: string[] = []
    // 实证修正：有效位置域为 [0, doc.content.size]（nodeSize 含两侧边界，越界抛错）
    doc.nodesBetween(0, doc.content.size, (node, pos) => {
      seen.push(`${node.type.name}@${pos}`)
      return true
    })
    // eslint-disable-next-line no-console
    console.log('nodesBetween:', seen.join(' | '))
  })

  it('textBetween 精确边界（独家经 [from,to)）：钉死文本位置算术', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'abc', styles: {} }] } as never])
    const doc = editor.prosemirrorView.state.doc as unknown as {
      textBetween: (from: number, to: number, sep?: string) => string
    }
    // descendants 实测：text@3（'abc'）；逐位扫描钉死字符位置表
    const results: Record<string, string> = {}
    for (let from = 3; from <= 7; from++) {
      for (let to = from; to <= 7; to++) {
        const t = doc.textBetween(from, to, '\n')
        if (t) results[`${from},${to}`] = t
      }
    }
    // eslint-disable-next-line no-console
    console.log('textBetween map:', JSON.stringify(results))
    // 实证结论（重要）：text 叶子节点字符占据 pos+k（无 +1）——
    // [3,4)='a' [4,5)='b' [5,6)='c'，游标位置域 [pos, pos+len]
    expect(results['3,4']).toBe('a')
    expect(results['4,5']).toBe('b')
    expect(results['5,6']).toBe('c')
    expect(results['3,6']).toBe('abc')
  })

  it('textBetween 跨块 + lineBreak/原子节点的输出形态', () => {
    const editor = boot([
      { type: 'paragraph', content: [{ type: 'text', text: 'AAA', styles: {} }] } as never,
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'B', styles: {} },
          { type: 'lineBreak', props: { style: 'soft' } },
          { type: 'text', text: 'C', styles: {} },
          { type: 'footnoteRef', props: { footnoteId: 'n1' } },
          { type: 'text', text: 'D', styles: {} }
        ]
      } as never
    ])
    const doc = editor.prosemirrorView.state.doc as unknown as {
      textBetween: (from: number, to: number, sep?: string) => string
      content: { size: number }
    }
    const full = doc.textBetween(0, doc.content.size, '\n')
    // eslint-disable-next-line no-console
    console.log('cross-block textBetween:', JSON.stringify(full), 'contentSize:', doc.content.size)
    // 实证结论（重要）：自定义 lineBreak 原子没有 leafText，textBetween 输出为空——
    // 块间才输出 sep（'AAA' 与第二块之间）；footnoteRef 零宽原子同样无输出。
    // 因此门面文本提取绝不能依赖 textBetween/getSelectedText，必须自走树（editorFacade 的 unit 管道）。
    expect(full).toBe('AAA\nBCD')
  })

  it('can().undo() / can().redo() 可用性', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'x', styles: {} }] } as never])
    // 实证结论：tiptap v3 can() 不再暴露 undo/redo 布尔检查；
    // canUndo/canRedo 走 prosemirror-history 的 undoDepth/redoDepth(state)
    const tt = editor._tiptapEditor as unknown as { state: unknown }
    expect(undoDepth(tt.state as never)).toBe(0)
    expect(redoDepth(tt.state as never)).toBe(0)
    editor.insertBlocks(
      [{ type: 'paragraph', content: [{ type: 'text', text: 'added', styles: {} }] } as never],
      (editor.document[0] as { id: string }).id,
      'after'
    )
    expect(undoDepth(tt.state as never) > 0).toBe(true)
    expect(editor.undo()).toBe(true)
    expect(redoDepth(tt.state as never) > 0).toBe(true)
  })
})

describe('probe: 链接与选区补充', () => {
  it('insertInlineContent 混合字符串与 mcLink 片段，替换当前选区', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'abcdef', styles: {} }] } as never])
    const tt = editor._tiptapEditor as unknown as {
      commands: { setTextSelection: (range: { from: number; to: number }) => boolean }
    }
    // 选中 'cde'（text 起点 4：'abcdef' 占 [4,10)，c@6..e 结束 9）
    tt.commands.setTextSelection({ from: 6, to: 9 })
    editor.insertInlineContent(
      [
        {
          type: 'mcLink',
          props: { href: 'https://x.com' },
          content: [{ type: 'text', text: 'linktext', styles: {} }]
        } as never
      ],
      { updateSelection: false }
    )
    // eslint-disable-next-line no-console
    console.log('link insert doc:', JSON.stringify(editor.document[0].content))
  })

  it('mcLink 选区定位：叶子 inline 在 PM 树的 attrs 形态', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'before ', styles: {} },
          { type: 'mcLink', props: { href: 'https://x.com', bare: false }, content: [{ type: 'text', text: 'linked', styles: {} }] },
          { type: 'text', text: ' after', styles: {} }
        ]
      } as never
    ])
    const doc = editor.prosemirrorView.state.doc as unknown as {
      descendants: (cb: (node: { type: { name: string }; isText: boolean; attrs?: Record<string, unknown>; nodeSize: number }, pos: number) => boolean | void) => void
    }
    const linkEntries: { pos: number; attrs?: Record<string, unknown>; size: number }[] = []
    doc.descendants((node, pos) => {
      if (node.type.name === 'mcLink') {
        linkEntries.push({ pos, attrs: node.attrs, size: node.nodeSize })
      }
      return true
    })
    // eslint-disable-next-line no-console
    console.log('mcLink entries:', JSON.stringify(linkEntries))
    expect(linkEntries.length).toBe(1)
  })

  it('跨块 setTextSelection 与 getSelectedText', () => {
    const editor = boot([
      { type: 'paragraph', content: [{ type: 'text', text: 'AAA', styles: {} }] } as never,
      { type: 'paragraph', content: [{ type: 'text', text: 'BBB', styles: {} }] } as never
    ])
    const tt = editor._tiptapEditor as unknown as {
      commands: { setTextSelection: (range: { from: number; to: number }) => boolean }
      state: { selection: { empty: boolean; constructor?: { name: string } } }
    }
    // 字符位置实证修正：'AAA' chars@[3,4,5] end 6；'BBB' chars@[10,11,12] end 13
    // [5,13) = 第三个 'A' + 全部 'BBB'；此处选 [4,12) = 后两个 'A' + 前两个 'B'
    tt.commands.setTextSelection({ from: 4, to: 12 })
    expect(editor.getSelectedText()).toBe('AA\nBB')
    expect(tt.state.selection.empty).toBe(false)
  })

  it('PM selection 类型名（TextSelection vs NodeSelection）', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'x', styles: {} }] } as never])
    const tt = editor._tiptapEditor as unknown as {
      state: { selection: { constructor?: { name: string } } }
    }
    // eslint-disable-next-line no-console
    console.log('selection ctor:', tt.state.selection.constructor?.name)
  })
})

describe('probe: 格式化与块操作', () => {
  it('getActiveStyles / toggleStyles 往返', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'hello', styles: {} }] } as never])
    const tt = editor._tiptapEditor as unknown as {
      commands: { setTextSelection: (range: { from: number; to: number }) => boolean }
    }
    tt.commands.setTextSelection({ from: 4, to: 9 })
    expect(editor.getActiveStyles()).toEqual({})
    editor.toggleStyles({ bold: true })
    expect((editor.getActiveStyles() as Record<string, unknown>).bold).toBe(true)
    editor.toggleStyles({ bold: true })
    expect((editor.getActiveStyles() as Record<string, unknown>).bold).not.toBe(true)
  })

  it('updateBlock type 转换（paragraph → heading/bulletListItem/quote/codeBlock）', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'hello', styles: {} }] } as never])
    const id = (editor.document[0] as { id: string }).id
    for (const target of ['heading', 'bulletListItem', 'quote', 'codeBlock']) {
      editor.updateBlock(id, { type: target, props: target === 'heading' ? ({ level: 2 } as never) : undefined } as never)
      expect((editor.document[0] as { type: string }).type).toBe(target)
      // eslint-disable-next-line no-console
      console.log(`converted to ${target}:`, JSON.stringify(editor.document[0]).slice(0, 200))
      editor.updateBlock(id, { type: 'paragraph' } as never)
      expect((editor.document[0] as { type: string }).type).toBe('paragraph')
    }
  })

  it('insertInlineContent 插入原子 inline（inlineCode/footnoteRef）', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'ab', styles: {} }] } as never])
    const tt = editor._tiptapEditor as unknown as {
      commands: { setTextSelection: (range: { from: number; to: number }) => boolean }
    }
    tt.commands.setTextSelection({ from: 5, to: 5 })
    editor.insertInlineContent([{ type: 'inlineCode', props: {}, content: 'x=1' } as never], { updateSelection: false })
    editor.insertInlineContent([{ type: 'footnoteRef', props: { footnoteId: 'n1' } } as never], { updateSelection: false })
    // eslint-disable-next-line no-console
    console.log('after inline insert:', JSON.stringify(editor.document[0].content))
  })

  it('insertBlocks mid-document 行为（after 语义与 id 唯一性）', () => {
    const editor = boot([
      { type: 'paragraph', content: [{ type: 'text', text: 'first', styles: {} }] } as never,
      { type: 'paragraph', content: [{ type: 'text', text: 'second', styles: {} }] } as never
    ])
    const firstId = (editor.document[0] as { id: string }).id
    editor.insertBlocks(
      [
        { type: 'hr', props: { marker: '***' } } as never,
        { type: 'equationBlock', content: 'E=mc^2' } as never
      ],
      firstId,
      'after'
    )
    const types = editor.document.map((b) => b.type)
    expect(types).toEqual(['paragraph', 'hr', 'equationBlock', 'paragraph'])
    const ids = editor.document.map((b) => (b as unknown as { id: string }).id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('insertContentAt 在段中拆分段落插入块级内容（AI 插入关键路径）', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'abcdef', styles: {} }] } as never])
    const tt = editor._tiptapEditor as unknown as {
      commands: { insertContentAt: (pos: number, content: unknown) => boolean }
      state: { doc: { content: { size: number } } }
    }
    // pos 5 = 文本 'b' 之后（text 起点 4，'abcdef' 占 [4,10)）
    const inserted = tt.commands.insertContentAt(6, {
      type: 'blockContainer',
      attrs: { id: 'inserted-block' },
      content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'NEW' }] }]
    })
    // eslint-disable-next-line no-console
    console.log('insertContentAt result:', inserted, 'doc types:', editor.document.map((b) => b.type).join(','))
    // eslint-disable-next-line no-console
    console.log('doc json:', JSON.stringify(editor.document).slice(0, 500))
  })

  it('onSelectionChange 订阅存在且返回退订函数', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'x', styles: {} }] } as never])
    let fired = 0
    const unsub = editor.onSelectionChange(() => {
      fired += 1
    })
    const tt = editor._tiptapEditor as unknown as {
      commands: { setTextSelection: (range: { from: number; to: number }) => boolean }
    }
    tt.commands.setTextSelection({ from: 4, to: 4 })
    unsub()
    // eslint-disable-next-line no-console
    console.log('onSelectionChange fired count:', fired)
    expect(typeof unsub).toBe('function')
  })

  it('focus/blur/editable headless 不抛异常', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'x', styles: {} }] } as never])
    expect(() => editor.focus()).not.toThrow()
    expect(() => {
      editor.isEditable = false
    }).not.toThrow()
    expect(editor.isEditable).toBe(false)
    editor.isEditable = true
    expect(editor.isEditable).toBe(true)
  })
})
