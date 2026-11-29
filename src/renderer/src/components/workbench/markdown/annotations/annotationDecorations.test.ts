/**
 * 批注事务映射引擎 headless 实证 —— 设计文档 §10 测试矩阵的核心覆盖：
 * - 创建锚点 → 区间前/中/后编辑的位置映射；
 * - 部分/全部删除的收缩与坍缩；
 * - 全删后 undo 原位复活、部分删除后 undo 完整恢复；
 * - 交叠批注共存（弃用 PM mark 的直接收益）；
 * - meta-only 事务不进 undo 历史（结构性免 HISTORIC_TAG）；
 * - 跨块标注与 reset 全量重建。
 *
 * 驱动方式：BlockNoteEditor.create + _tiptapOptions.extensions 注入批注扩展
 * + enablePlugins 补丁（spike 发现 B：headless 初始 state 不含插件，
 * 不补丁则 undo/输入规则/本插件全都不在 state 内，测的是假语义）。
 */

import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { undoDepth } from '@tiptap/pm/history'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { enablePlugins } from '../nodes/testHelpers'
import {
  createAnnotationExtension,
  getAnnotationPluginState,
  setAnnotationActionOnTr,
  type AnnotationPluginAction
} from './annotationDecorations'
import { buildAnnotationTextModel } from './pmTextModel'

const schema = createMarkdownBnSchema()

type LooseInline = { type: string; text?: string; styles?: Record<string, never>; props?: Record<string, unknown>; content?: unknown }

function textInline(text: string): LooseInline {
  return { type: 'text', text, styles: {} }
}

function para(...content: LooseInline[]): { type: string; content: LooseInline[] } {
  return { type: 'paragraph', content }
}

function createEditor(blocks: unknown[]): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: blocks as never,
    _tiptapOptions: {
      extensions: [createAnnotationExtension()]
    } as never
  }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

// —— 驱动助手 ——

interface TtLike {
  state: {
    doc: import('./pmTextModel').PmDocLike
    selection: { empty: boolean }
  }
  commands: {
    setTextSelection: (range: { from: number; to: number }) => boolean
  }
}

function tt(editor: BlockNoteEditor): TtLike {
  return editor._tiptapEditor as unknown as TtLike
}

function applyActions(editor: BlockNoteEditor, actions: AnnotationPluginAction[]): void {
  editor.transact((tr) => {
    setAnnotationActionOnTr(tr, actions)
  })
}

function pluginState(editor: BlockNoteEditor) {
  const state = getAnnotationPluginState(tt(editor).state as object)
  if (!state) throw new Error('annotation plugin missing from state — 装配或 enablePlugins 补丁失效')
  return state
}

function tracker(editor: BlockNoteEditor, id: string) {
  return pluginState(editor).trackers.get(id)
}

function decorationPositions(editor: BlockNoteEditor): Array<{ from: number; to: number; id: string; overlap: boolean }> {
  const found = pluginState(editor).decorations.find()
  return found.map((deco) => {
    const attrs = (deco as unknown as { type: { attrs: Record<string, unknown> } }).type.attrs
    return {
      from: deco.from,
      to: deco.to,
      id: String(attrs['data-annotation-id'] ?? ''),
      overlap: attrs['data-overlap'] === 'true'
    }
  })
}

function insertTextAt(editor: BlockNoteEditor, pos: number, text: string): void {
  editor.transact((tr) => {
    (tr as { insertText: (t: string, from?: number, to?: number) => void }).insertText(text, pos)
  })
}

function deleteRange(editor: BlockNoteEditor, from: number, to: number): void {
  editor.transact((tr) => {
    (tr as { delete: (f: number, t: number) => void }).delete(from, to)
  })
}

/** 'hello world' 单段文档：hello world 全文可见偏移 0..11；PM 首字符位置 3（spike 实证） */
function bootHelloWorld(): { editor: BlockNoteEditor; from: number; to: number } {
  const editor = createEditor([para(textInline('hello world'))])
  const model = buildAnnotationTextModel(tt(editor).state.doc)
  expect(model.text).toBe('hello world')
  const from = model.pmPosAtOffsetStart(0)!
  const to = model.pmPosAtOffsetEnd(11)!
  applyActions(editor, [{ type: 'upsert', id: 'ann-1', fromPos: from, toPos: to }])
  return { editor, from, to }
}

describe('annotationDecorations: 区间前/中/后编辑的位置映射', () => {
  it('upsert 登记 tracker 并产出 decoration', () => {
    const { editor, from, to } = bootHelloWorld()
    expect(tracker(editor, 'ann-1')).toEqual({ from, to, empty: false })
    const decos = decorationPositions(editor)
    expect(decos).toHaveLength(1)
    expect(decos[0]).toMatchObject({ from, to, id: 'ann-1', overlap: false })
  })

  it('区间前插入文本：两端点同步后移', () => {
    const { editor, from, to } = bootHelloWorld()
    // 文档起点（pos 3 之前不可能插入正文；首字符位置即 3，插到 3 处=区间起点边界）
    insertTextAt(editor, 3, '>>> ')
    const t = tracker(editor, 'ann-1')!
    // 边界插入（恰在 from）：inclusive 关闭，新区间不被前缀文本吸收
    expect(t.from).toBe(from + 4)
    expect(t.to).toBe(to + 4)
  })

  it('区间内插入文本：from 不动，to 扩展', () => {
    const { editor, from, to } = bootHelloWorld()
    insertTextAt(editor, from + 3, 'XX')
    const t = tracker(editor, 'ann-1')!
    expect(t.from).toBe(from)
    expect(t.to).toBe(to + 2)
  })

  it('区间后插入文本：两端点不动', () => {
    const { editor, from, to } = bootHelloWorld()
    insertTextAt(editor, to + 1, ' tail') // to 之后（段尾）
    const t = tracker(editor, 'ann-1')!
    expect(t.from).toBe(from)
    expect(t.to).toBe(to)
  })

  it('区间右边界键入不扩展标注（inclusive 关闭，对齐 Lexical MarkNode 边界语义）', () => {
    const { editor, from, to } = bootHelloWorld()
    insertTextAt(editor, to, 'X')
    const t = tracker(editor, 'ann-1')!
    expect(t.from).toBe(from)
    expect(t.to).toBe(to) // 不扩展
  })
})

describe('annotationDecorations: 删除与 undo', () => {
  it('高亮内删除部分文本：区间收缩且不丢', () => {
    const { editor, from, to } = bootHelloWorld()
    // 删 'world' 中的 'or'（hello world: h0 e1 l2 l3 o4 ' '5 w6 o7 r8 l9 d10）
    deleteRange(editor, from + 7, from + 9)
    const t = tracker(editor, 'ann-1')!
    expect(t.empty).toBe(false)
    expect(t.from).toBe(from)
    expect(t.to).toBe(to - 2)
    expect(decorationPositions(editor)).toHaveLength(1)
  })

  it('高亮全部删除：tracker 坍缩占位、decoration 消失', () => {
    const { editor, from, to } = bootHelloWorld()
    deleteRange(editor, from, to)
    const t = tracker(editor, 'ann-1')!
    expect(t.empty).toBe(true)
    expect(decorationPositions(editor)).toHaveLength(0)
    // tracker 仍占位——undo 复活的语义基础
    expect(pluginState(editor).trackers.has('ann-1')).toBe(true)
  })

  it('全删后 undo：tracker 原位复活、decoration 重现（无需等待重解析）', () => {
    const { editor, from, to } = bootHelloWorld()
    deleteRange(editor, from, to)
    expect(tracker(editor, 'ann-1')!.empty).toBe(true)
    const undone = editor.undo()
    expect(undone).toBe(true)
    const t = tracker(editor, 'ann-1')!
    expect(t.empty).toBe(false)
    expect(t.from).toBe(from)
    expect(t.to).toBe(to)
    const decos = decorationPositions(editor)
    expect(decos).toHaveLength(1)
    expect(decos[0]).toMatchObject({ from, to })
  })

  it('部分删除后 undo：区间完整恢复到原范围', () => {
    const { editor, from, to } = bootHelloWorld()
    deleteRange(editor, from + 7, from + 9)
    expect(tracker(editor, 'ann-1')!.to).toBe(to - 2)
    editor.undo()
    const t = tracker(editor, 'ann-1')!
    expect(t.from).toBe(from)
    expect(t.to).toBe(to)
  })

  it('undo 回滚正文后 redo 也能跟随（双向映射实证）', () => {
    const { editor, from, to } = bootHelloWorld()
    insertTextAt(editor, from + 3, 'XX')
    expect(tracker(editor, 'ann-1')!.to).toBe(to + 2)
    editor.undo()
    expect(tracker(editor, 'ann-1')!.to).toBe(to)
    editor.redo()
    expect(tracker(editor, 'ann-1')!.to).toBe(to + 2)
  })
})

describe('annotationDecorations: meta-only 事务不进 undo 历史', () => {
  it('投影事务前后 undoDepth 不变', () => {
    const editor = createEditor([para(textInline('hello world'))])
    const before = undoDepth(tt(editor).state as never)
    applyActions(editor, [{ type: 'upsert', id: 'ann-1', fromPos: 3, toPos: 8 }])
    const after = undoDepth(tt(editor).state as never)
    expect(after).toBe(before)
  })

  it('undo 正文编辑时投影不被单独撤销（无「先撤销投影」的额外步）', () => {
    const { editor, from, to } = bootHelloWorld()
    insertTextAt(editor, from + 3, 'XX')
    // 一次 undo 直接回滚正文编辑；投影只是跟随映射，不存在独立的投影撤销步
    editor.undo()
    const t = tracker(editor, 'ann-1')!
    expect(t.to).toBe(to)
    // 再 undo 为空（投影从未产生独立 undo 条目）
    expect(editor.undo()).toBe(false)
  })
})

describe('annotationDecorations: 交叠批注共存', () => {
  it('两条交叠标注独立共存并标记 overlap', () => {
    const editor = createEditor([para(textInline('hello world foo bar'))])
    const model = buildAnnotationTextModel(tt(editor).state.doc)
    // ann-a: 'hello world'（0-11）；ann-b: 'world foo'（6-15）——交叠区 'world'
    const aFrom = model.pmPosAtOffsetStart(0)!
    const aTo = model.pmPosAtOffsetEnd(11)!
    const bFrom = model.pmPosAtOffsetStart(6)!
    const bTo = model.pmPosAtOffsetEnd(15)!
    applyActions(editor, [
      { type: 'upsert', id: 'ann-a', fromPos: aFrom, toPos: aTo },
      { type: 'upsert', id: 'ann-b', fromPos: bFrom, toPos: bTo }
    ])
    const decos = decorationPositions(editor)
    expect(decos).toHaveLength(2)
    const a = decos.find((d) => d.id === 'ann-a')!
    const b = decos.find((d) => d.id === 'ann-b')!
    expect(a.overlap).toBe(true)
    expect(b.overlap).toBe(true)
  })

  it('不相交标注不带 overlap 标记', () => {
    const editor = createEditor([para(textInline('hello world foo bar'))])
    const model = buildAnnotationTextModel(tt(editor).state.doc)
    applyActions(editor, [
      { type: 'upsert', id: 'ann-a', fromPos: model.pmPosAtOffsetStart(0)!, toPos: model.pmPosAtOffsetEnd(5)! },
      { type: 'upsert', id: 'ann-b', fromPos: model.pmPosAtOffsetStart(12)!, toPos: model.pmPosAtOffsetEnd(15)! }
    ])
    const decos = decorationPositions(editor)
    expect(decos).toHaveLength(2)
    expect(decos.every((d) => !d.overlap)).toBe(true)
  })
})

describe('annotationDecorations: 跨块标注与 reset', () => {
  it('跨块标注登记为单一连续区间（Decoration 方案无分离片段形态）', () => {
    const editor = createEditor([
      para(textInline('first block')),
      para(textInline('second block'))
    ])
    const model = buildAnnotationTextModel(tt(editor).state.doc)
    expect(model.text).toBe('first block\nsecond block')
    // 标注 'block\nsecond'（跨块：first 末尾到 second 前段）
    const from = model.pmPosAtOffsetStart(6)!
    const to = model.pmPosAtOffsetEnd(18)!
    applyActions(editor, [{ type: 'upsert', id: 'ann-x', fromPos: from, toPos: to }])
    const decos = decorationPositions(editor)
    expect(decos).toHaveLength(1)
    expect(decos[0]).toMatchObject({ from, to, id: 'ann-x' })
  })

  it('跨块标注随前块编辑映射', () => {
    const editor = createEditor([
      para(textInline('first block')),
      para(textInline('second block'))
    ])
    const model = buildAnnotationTextModel(tt(editor).state.doc)
    const from = model.pmPosAtOffsetStart(6)!
    const to = model.pmPosAtOffsetEnd(18)!
    applyActions(editor, [{ type: 'upsert', id: 'ann-x', fromPos: from, toPos: to }])
    // 在 first 块开头插入 4 字符：区间两端同步后移
    insertTextAt(editor, 3, 'AAAA')
    const t = tracker(editor, 'ann-x')!
    expect(t.from).toBe(from + 4)
    expect(t.to).toBe(to + 4)
  })

  it('reset 全量重建：不在 entries 中的 id 被移除，其余 upsert', () => {
    const editor = createEditor([para(textInline('hello world'))])
    const model = buildAnnotationTextModel(tt(editor).state.doc)
    applyActions(editor, [
      { type: 'upsert', id: 'ann-old', fromPos: model.pmPosAtOffsetStart(0)!, toPos: model.pmPosAtOffsetEnd(5)! }
    ])
    expect(pluginState(editor).trackers.has('ann-old')).toBe(true)
    applyActions(editor, [
      {
        type: 'reset',
        entries: [{ id: 'ann-new', fromPos: model.pmPosAtOffsetStart(6)!, toPos: model.pmPosAtOffsetEnd(11)! }]
      }
    ])
    expect(pluginState(editor).trackers.has('ann-old')).toBe(false)
    expect(pluginState(editor).trackers.has('ann-new')).toBe(true)
  })

  it('重复相同 upsert 是 no-op（幂等性）', () => {
    const { editor, from, to } = bootHelloWorld()
    const genBefore = pluginState(editor).generation
    const docBefore = tt(editor).state.doc
    applyActions(editor, [{ type: 'upsert', id: 'ann-1', fromPos: from, toPos: to }])
    // generation 递增（事务仍应用），但位置不变、文档不变
    expect(tracker(editor, 'ann-1')).toEqual({ from, to, empty: false })
    expect(tt(editor).state.doc).toBe(docBefore)
    expect(pluginState(editor).generation).toBeGreaterThan(genBefore)
  })
})

describe('annotationDecorations: 文档外部重载（replaceDocument 模拟）', () => {
  it('全文档替换后 reset 重建，旧 tracker 不残留', () => {
    const editor = createEditor([para(textInline('hello world'))])
    const model = buildAnnotationTextModel(tt(editor).state.doc)
    applyActions(editor, [
      { type: 'upsert', id: 'ann-1', fromPos: model.pmPosAtOffsetStart(0)!, toPos: model.pmPosAtOffsetEnd(5)! }
    ])
    // 模拟 replaceDocument：全文档替换事务（w4 实证路径：tr.replaceWith + addToHistory:false）
    editor.transact((tr) => {
      const transaction = tr as unknown as {
        doc: { content: { size: number } }
        replaceWith: (from: number, to: number, node: unknown) => void
        setMeta: (key: string, value: unknown) => void
      }
      const bnSchema = (editor as unknown as { pmSchema: { nodes: Record<string, { createAndFill: () => unknown }> } }).pmSchema
      const paragraph = bnSchema.nodes.paragraph.createAndFill()
      const blockGroupType = (editor as unknown as { pmSchema: { nodes: Record<string, { create: (a?: unknown, c?: unknown) => unknown }> } }).pmSchema.nodes.blockGroup
      const containerType = (editor as unknown as { pmSchema: { nodes: Record<string, { create: (a?: unknown, c?: unknown) => unknown }> } }).pmSchema.nodes.blockContainer
      const container = containerType.create(null, paragraph)
      const group = blockGroupType.create(null, container)
      transaction.replaceWith(0, transaction.doc.content.size, group)
      transaction.setMeta('addToHistory', false)
    })
    // 替换后旧 tracker 位置已失效（映射残骸），装配层显式 reset 重建
    const newModel = buildAnnotationTextModel(tt(editor).state.doc)
    const targetOffset = newModel.text.indexOf('hello')
    if (targetOffset >= 0) {
      const entries = [
        {
          id: 'ann-1',
          fromPos: newModel.pmPosAtOffsetStart(targetOffset)!,
          toPos: newModel.pmPosAtOffsetEnd(targetOffset + 5)!
        }
      ]
      applyActions(editor, [{ type: 'reset', entries }])
    } else {
      applyActions(editor, [{ type: 'reset', entries: [] }])
    }
    // 新文档为空段落：无可见文本 → reset 为空
    expect(pluginState(editor).trackers.size).toBe(0)
    expect(decorationPositions(editor)).toHaveLength(0)
  })
})
