/**
 * findProvider（查找替换对接）的 headless 实证测试。
 *
 * 覆盖：
 * - registerMarkdownFindProvider 注册后 revealRangeInMarkdownEditor 命中
 *   markdown 偏移区间 → 编辑器选区更新；
 * - 语法字符间隙的偏移映射（# 标题、** 粗体标记不进编辑器文本）；
 * - 折叠联动钩子 registerCollapsedRevealHook 在 reveal 前以 md 偏移回调；
 * - 注销后 reveal 返回 false；选区落回块内正确文本。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema, irBlocksToBnJson } from '../core/irBlockNote'
import { parseMarkdownToIr } from '../core/irParse'
import { enablePlugins } from '../harness/harnessDriver'
import {
  registerCollapsedRevealHook,
  registerMarkdownFindProvider,
  revealRangeInMarkdownEditor
} from './findProvider'

const schema = createMarkdownBnSchema()

function bootFromMarkdown(body: string): BlockNoteEditor {
  const parseResult = parseMarkdownToIr(body)
  const conversion = irBlocksToBnJson(parseResult.blocks)
  const initial = conversion.jsonBlocks.length > 0 ? conversion.jsonBlocks : [{ type: 'paragraph', content: [] }]
  const editor = BlockNoteEditor.create({ schema, initialContent: initial as never }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

/** 当前选区的 PM from/to（headless 下 commands.setTextSelection 实证生效） */
function selectionRange(editor: BlockNoteEditor): { from: number; to: number; text: string } {
  const state = (editor._tiptapEditor as unknown as {
    state: {
      selection: { from: number; to: number }
      doc: { textBetween: (from: number, to: number, sep?: string) => string }
    }
  }).state
  return {
    from: state.selection.from,
    to: state.selection.to,
    text: state.doc.textBetween(state.selection.from, state.selection.to)
  }
}

describe('revealRangeInMarkdownEditor', () => {
  it('注册后命中正文区间 → 选区落到对应文本', () => {
    const markdown = 'hello world\n\nsecond paragraph here'
    const editor = bootFromMarkdown(markdown)
    const unregister = registerMarkdownFindProvider(editor, () => markdown)

    // 'world' 在 markdown 偏移 [6, 11)
    const ok = revealRangeInMarkdownEditor(editor, 6, 11)
    expect(ok).toBe(true)
    const sel = selectionRange(editor)
    expect(sel.text).toBe('world')
    unregister()
  })

  it('语法字符间隙映射：标题文本命中（# 不进编辑器文本）', () => {
    const markdown = '# 标题文字\n\n正文内容'
    const editor = bootFromMarkdown(markdown)
    const unregister = registerMarkdownFindProvider(editor, () => markdown)

    // '标题' 在 markdown 偏移 [2, 4)
    const ok = revealRangeInMarkdownEditor(editor, 2, 4)
    expect(ok).toBe(true)
    const sel = selectionRange(editor)
    expect(sel.text).toBe('标题')
    unregister()
  })

  it('粗体标记内的文本命中（** 间隙跳过）', () => {
    const markdown = '前有**重点内容**后有'
    const editor = bootFromMarkdown(markdown)
    const unregister = registerMarkdownFindProvider(editor, () => markdown)

    // '重点' 在 markdown 偏移 [4, 6)（'前有**'= 2+2 字符）
    const ok = revealRangeInMarkdownEditor(editor, 4, 6)
    expect(ok).toBe(true)
    const sel = selectionRange(editor)
    expect(sel.text).toBe('重点')
    unregister()
  })

  it('折叠联动钩子在 reveal 前以 markdown 偏移回调', () => {
    const markdown = 'hello world'
    const editor = bootFromMarkdown(markdown)
    const unregister = registerMarkdownFindProvider(editor, () => markdown)
    const calls: Array<[number, number]> = []
    const unhook = registerCollapsedRevealHook(editor, (start, end) => {
      calls.push([start, end])
    })

    revealRangeInMarkdownEditor(editor, 6, 11)
    expect(calls).toEqual([[6, 11]])
    unhook()
    unregister()
  })

  it('多个编辑器各自读取当前 Markdown，并只展开自己的折叠区', () => {
    let markdown = '# 问卷\n\n您先填写\n\n- [ ] 请您确认'
    const editor = bootFromMarkdown(markdown)
    const otherMarkdown = '# 其他文档\n\n另外一份内容'
    const otherEditor = bootFromMarkdown(otherMarkdown)
    const unregister = registerMarkdownFindProvider(editor, () => markdown)
    const unregisterOther = registerMarkdownFindProvider(otherEditor, () => otherMarkdown)
    const revealed: string[] = []
    const unhook = registerCollapsedRevealHook(editor, () => revealed.push('问卷'))
    const unhookOther = registerCollapsedRevealHook(otherEditor, () => revealed.push('其他文档'))

    editor.updateBlock(editor.document[1], { content: '先填写' })
    markdown = markdown.replace('您先', '先')
    const remainingIndex = markdown.indexOf('您')
    expect(revealRangeInMarkdownEditor(editor, remainingIndex, remainingIndex + 1)).toBe(true)
    expect(selectionRange(editor).text).toBe('您')
    expect(revealed).toEqual(['问卷'])

    unhookOther()
    unhook()
    unregisterOther()
    unregister()
  })

  it('注销后返回 false；未注册时返回 false', () => {
    const markdown = 'hello world'
    const editor = bootFromMarkdown(markdown)
    const unregister = registerMarkdownFindProvider(editor, () => markdown)
    unregister()
    expect(revealRangeInMarkdownEditor(editor, 6, 11)).toBe(false)
  })
})
