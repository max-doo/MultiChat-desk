/**
 * diff review 投影层 headless 实证：
 * - PM 插件状态机：meta-only 驱动重建 / clear / docChanged 映射兜底 / 不进 undo 历史；
 * - widget side 负值语义（恰在该位置插入的内容出现在幽灵之后）；
 * - facade getBlockPosUnits/getBlockGeometry 与可见偏移换算的逐字符正确性；
 * - 块归属与词级展示映射纯逻辑（跨块降级 / 格式修改块 / 校验失败降级）。
 */

import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { undoDepth } from '@tiptap/pm/history'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { enablePlugins } from '../nodes/testHelpers'
import { createMarkdownEditorFacade } from '../api/editorFacade'
import {
  buildDiffProjectionDecorations,
  createDiffProjectionExtension,
  getDiffProjectionPluginState,
  setDiffProjectionActionOnTr,
  type DiffDecorationCommand
} from './diffProjectionDecorations'
import {
  attributeHunksToBlocks,
  buildDiffDecorationCommands,
  buildWordProjectionForBlock,
  isFormatOnlyModify,
  pmPosAtVisibleOffset,
  visibleTextFromMarkdownFragment,
  type BlockRuntimeInfo
} from './diffProjectionMath'
import type { DiffHunk } from '../../../../utils/diffReviewContract'
import type { AttributedHunk } from './diffProjectionTypes'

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
      extensions: [createDiffProjectionExtension()]
    } as never
  }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

function tt(editor: BlockNoteEditor) {
  return editor._tiptapEditor as unknown as {
    state: { doc: { content: { size: number } } }
  }
}

function pluginState(editor: BlockNoteEditor) {
  const state = getDiffProjectionPluginState(tt(editor).state as object)
  if (!state) throw new Error('diff projection plugin missing from state')
  return state
}

function applyCommands(editor: BlockNoteEditor, commands: DiffDecorationCommand[], generation?: number): void {
  editor.transact((tr) => {
    setDiffProjectionActionOnTr(tr, { type: 'set', commands, generation })
  })
}

describe('diffProjectionDecorations 插件状态机', () => {
  it('meta-only set 驱动 DecorationSet 重建且不进入 undo 历史', () => {
    const editor = createEditor([para(textInline('hello world'))])
    const before = undoDepth(tt(editor).state as never)
    applyCommands(editor, [{ type: 'inline-ins', key: 'k1', from: 3, to: 8 }])
    const state = pluginState(editor)
    const found = state.decorations.find()
    expect(found).toHaveLength(1)
    expect(found[0].from).toBe(3)
    expect(found[0].to).toBe(8)
    expect(undoDepth(tt(editor).state as never)).toBe(before)
  })

  it('inline 空区间与越界指令被剔除', () => {
    const editor = createEditor([para(textInline('abc'))])
    applyCommands(editor, [
      { type: 'inline-ins', key: 'empty', from: 4, to: 4 },
      { type: 'inline-ins', key: 'oob', from: 999, to: 1002 }
    ])
    expect(pluginState(editor).decorations.find()).toHaveLength(0)
  })

  it('widget 删除片段 side 为负（恰在该位置插入的内容出现在幽灵之后）', () => {
    const editor = createEditor([para(textInline('abcdef'))])
    applyCommands(editor, [{ type: 'widget-del-inline', key: 'd1', pos: 4, text: '旧词' }])
    const found = pluginState(editor).decorations.find()
    expect(found).toHaveLength(1)
    const spec = (found[0] as unknown as { spec: { side?: number; key?: string } }).spec
    expect(spec.side).toBeLessThan(0)
  })

  it('clear 动作清空全部投影', () => {
    const editor = createEditor([para(textInline('hello world'))])
    applyCommands(editor, [{ type: 'inline-ins', key: 'k1', from: 3, to: 8 }])
    expect(pluginState(editor).decorations.find()).toHaveLength(1)
    editor.transact((tr) => {
      setDiffProjectionActionOnTr(tr, { type: 'clear' })
    })
    expect(pluginState(editor).decorations.find()).toHaveLength(0)
    expect(pluginState(editor).commands).toHaveLength(0)
  })

  it('docChanged 时既有 decoration 随事务映射兜底（等待下一轮重算）', () => {
    const editor = createEditor([para(textInline('hello world'))])
    applyCommands(editor, [{ type: 'inline-ins', key: 'k1', from: 3, to: 8 }])
    // 在区间前插入 3 个字符 → decoration 应整体后移 3
    editor.transact((tr) => {
      const tx = tr as unknown as { insertText: (t: string, pos?: number) => void }
      tx.insertText('abc', 3)
    })
    const found = pluginState(editor).decorations.find()
    expect(found).toHaveLength(1)
    expect(found[0].from).toBe(6)
    expect(found[0].to).toBe(11)
  })

  it('幽灵块 widget 携带原文 markdown 且 key 稳定', () => {
    const editor = createEditor([para(textInline('abc')), para(textInline('def'))])
    applyCommands(editor, [{ type: 'widget-ghost-block', key: 'g1', pos: 1, markdown: '被删除的一整段', hunkId: 'h-g1' }])
    const found = pluginState(editor).decorations.find()
    expect(found).toHaveLength(1)
    const spec = (found[0] as unknown as { spec: { key?: string } }).spec
    expect(spec.key).toBe('diff-ghost-g1')
  })

  it('buildDiffProjectionDecorations 直接构建与插件路径一致（key 前缀稳定）', () => {
    const editor = createEditor([para(textInline('hello'))])
    const doc = tt(editor).state.doc
    const set = buildDiffProjectionDecorations(doc, [{ type: 'inline-ins', key: 'x', from: 3, to: 5 }])
    const found = set.find()
    expect(found).toHaveLength(1)
    const spec = (found[0] as unknown as { spec: { key?: string } }).spec
    expect(spec.key).toBe('diff-ins-x')
  })

  it('emphasis 事务经 Decoration 通道点亮同 hunkId 的块且不进 undo 历史', () => {
    const editor = createEditor([para(textInline('hello world'))])
    applyCommands(editor, [
      { type: 'node-block', key: 'n1', from: 2, to: 15, kind: 'modify', hunkId: 'h-x' }
    ])
    const hasEmphasisClass = (): boolean =>
      pluginState(editor)
        .decorations.find()
        .some((d) => ((d as unknown as { type?: { attrs?: { class?: string } } }).type?.attrs?.class ?? '').includes('mc-diff-block-hover-emphasis'))
    expect(hasEmphasisClass()).toBe(false)
    const beforeUndo = undoDepth(tt(editor).state as never)
    editor.transact((tr) => {
      setDiffProjectionActionOnTr(tr, { type: 'emphasis', hunkId: 'h-x' })
    })
    expect(hasEmphasisClass()).toBe(true)
    expect(undoDepth(tt(editor).state as never)).toBe(beforeUndo)
    // 强调态跨 set 重算延续（hover 中打字重算不丢强调）
    applyCommands(editor, [
      { type: 'node-block', key: 'n1', from: 2, to: 15, kind: 'modify', hunkId: 'h-x' }
    ])
    expect(hasEmphasisClass()).toBe(true)
    // 清零 + 幂等 no-op
    editor.transact((tr) => {
      setDiffProjectionActionOnTr(tr, { type: 'emphasis', hunkId: null })
    })
    expect(hasEmphasisClass()).toBe(false)
    const decoCount = pluginState(editor).decorations.find().length
    editor.transact((tr) => {
      setDiffProjectionActionOnTr(tr, { type: 'emphasis', hunkId: null })
    })
    expect(pluginState(editor).decorations.find().length).toBe(decoCount)
  })

  it('focus 事务点亮 nav-focus 且与 emphasis 相互独立、不进 undo 历史', () => {
    const editor = createEditor([para(textInline('hello world'))])
    applyCommands(editor, [
      { type: 'node-block', key: 'n1', from: 2, to: 15, kind: 'modify', hunkId: 'h-x' }
    ])
    const classes = (): string =>
      pluginState(editor)
        .decorations.find()
        .map((d) => (d as unknown as { type?: { attrs?: { class?: string } } }).type?.attrs?.class ?? '')
        .join(' ')
    expect(classes()).not.toContain('mc-diff-block-nav-focus')
    const beforeUndo = undoDepth(tt(editor).state as never)
    editor.transact((tr) => {
      setDiffProjectionActionOnTr(tr, { type: 'focus', hunkId: 'h-x' })
    })
    expect(classes()).toContain('mc-diff-block-nav-focus')
    expect(classes()).not.toContain('mc-diff-block-hover-emphasis')
    expect(undoDepth(tt(editor).state as never)).toBe(beforeUndo)
    // 与 emphasis 相互独立：hover 强调不清除定位点亮
    editor.transact((tr) => {
      setDiffProjectionActionOnTr(tr, { type: 'emphasis', hunkId: 'h-x' })
    })
    expect(classes()).toContain('mc-diff-block-nav-focus')
    expect(classes()).toContain('mc-diff-block-hover-emphasis')
    editor.transact((tr) => {
      setDiffProjectionActionOnTr(tr, { type: 'emphasis', hunkId: null })
    })
    expect(classes()).toContain('mc-diff-block-nav-focus')
    expect(classes()).not.toContain('mc-diff-block-hover-emphasis')
    // 跨 set 重算延续；清零后消失；clear 一并清空
    applyCommands(editor, [
      { type: 'node-block', key: 'n1', from: 2, to: 15, kind: 'modify', hunkId: 'h-x' }
    ])
    expect(classes()).toContain('mc-diff-block-nav-focus')
    editor.transact((tr) => {
      setDiffProjectionActionOnTr(tr, { type: 'focus', hunkId: null })
    })
    expect(classes()).not.toContain('mc-diff-block-nav-focus')
  })
})

describe('facade getBlockPosUnits / getBlockGeometry', () => {
  it('文本/换行/零宽原子的单元映射与可见偏移换算逐字符正确', () => {
    const editor = createEditor([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'ab', styles: {} },
          { type: 'lineBreak', props: { style: 'soft' } },
          { type: 'footnoteRef', props: { footnoteId: 'n1' } },
          { type: 'text', text: 'cd', styles: {} }
        ]
      }
    ])
    const facade = createMarkdownEditorFacade(editor)
    const top = facade.topLevelBlocks()[0]
    const units = facade.getBlockPosUnits(top.key)
    expect(units).not.toBeNull()
    // 'ab' + '\n' + 'cd'；footnoteRef 零宽不产单元
    expect(units!.map((u) => u.text)).toEqual(['ab', '\n', 'cd'])
    expect(units![0].visibleStart).toBe(0)
    expect(units![1].visibleStart).toBe(2)
    expect(units![2].visibleStart).toBe(3)
    // 逐字符往返：'a' 起点 ↔ 偏移 0
    expect(pmPosAtVisibleOffset(units!, 0)).toBe(units![0].posStart)
    expect(pmPosAtVisibleOffset(units!, 2)).toBe(units![1].posStart)
    expect(pmPosAtVisibleOffset(units!, 3)).toBe(units![2].posStart)
    expect(pmPosAtVisibleOffset(units!, 5)).toBe(units![2].posEnd)
    const geometry = facade.getBlockGeometry(top.key)
    expect(geometry).not.toBeNull()
    expect(geometry!.blockSize).toBeGreaterThan(0)
    expect(geometry!.contentSize).toBeGreaterThan(0)
    expect(geometry!.contentPos).toBeLessThan(units![0].posStart)
  })

  it('不存在的块返回 null', () => {
    const editor = createEditor([para(textInline('a'))])
    const facade = createMarkdownEditorFacade(editor)
    expect(facade.getBlockPosUnits('missing')).toBeNull()
    expect(facade.getBlockGeometry('missing')).toBeNull()
  })
})

// —————————————————————————————— 纯逻辑：归属与词级映射 ——————————————————————————————

function makeHunk(partial: Partial<DiffHunk> & Pick<DiffHunk, 'kind' | 'currStart' | 'currEnd' | 'baseStart' | 'baseEnd'>): DiffHunk {
  return {
    id: `${partial.kind}:${partial.currStart}:${partial.currEnd}:${partial.baseStart}:${partial.baseEnd}`,
    section: 'body',
    baseLines: [],
    currLines: [],
    ...partial
  }
}

function makeInfo(partial: Partial<BlockRuntimeInfo> & { key: string }): BlockRuntimeInfo {
  return {
    kind: 'paragraph',
    textHint: '',
    units: [],
    geometry: { containerPos: 1, blockSize: 20, contentPos: 2, contentSize: 10 },
    ...partial
  }
}

describe('attributeHunksToBlocks', () => {
  const spans = [
    { key: 'k1', startLine: 0, endLine: 0, topLevelIndex: 0 },
    { key: 'k2', startLine: 2, endLine: 4, topLevelIndex: 1 },
    { key: 'k3', startLine: 6, endLine: 6, topLevelIndex: 2 }
  ]

  it('单块命中：modify 落在 k2 行区间内', () => {
    const hunk = makeHunk({ kind: 'modify', currStart: 2, currEnd: 3, baseStart: 2, baseEnd: 3 })
    const out = attributeHunksToBlocks([hunk], spans, new Map())
    expect(out[0].blockKey).toBe('k2')
    expect(out[0].perHunkEnabled).toBe(true)
  })

  it('跨块 modify：blockKey=null（无单一定位块）但 perHunkEnabled=true（行区间手术与块归属无关，开放逐 hunk 交互）', () => {
    const hunk = makeHunk({ kind: 'modify', currStart: 0, currEnd: 3, baseStart: 0, baseEnd: 3 })
    const out = attributeHunksToBlocks([hunk], spans, new Map())
    expect(out[0].blockKey).toBeNull()
    expect(out[0].perHunkEnabled).toBe(true)
    expect(out[0].blockOnly).toBe(true)
    // 跨块按整块标识降级：覆盖块全量记录在 blockKeys（块级投影的数据源）
    expect(out[0].blockKeys).toEqual(['k1', 'k2'])
  })

  it('跨块 modify 对全部覆盖块产出块级标识指令（编辑零可见性回归护栏）', () => {
    const hunk: AttributedHunk = {
      ...makeHunk({ kind: 'modify', currStart: 0, currEnd: 3, baseStart: 0, baseEnd: 3 }),
      blockKey: null,
      blockKeys: ['k1', 'k2'],
      perHunkEnabled: false,
      formatOnly: false,
      blockOnly: true
    }
    const infos = new Map([
      ['k1', makeInfo({ key: 'k1' })],
      ['k2', makeInfo({ key: 'k2', geometry: { containerPos: 30, blockSize: 20, contentPos: 31, contentSize: 10 } })]
    ])
    const commands = buildDiffDecorationCommands({
      hunks: [hunk],
      wordProjections: new Map(),
      blockInfoByKey: infos
    })
    const nodeCommands = commands.filter((c) => c.type === 'node-block')
    expect(nodeCommands).toHaveLength(2)
    expect(nodeCommands.every((c) => c.hunkId === hunk.id)).toBe(true)
    // hoverable 语义透传：perHunkEnabled=false 时指令携带 hoverable=false（装饰层据此省略 hoverable 类）
    expect(nodeCommands.every((c) => c.hoverable === false)).toBe(true)
    // 一个 hunk 一个角标：tagAnchor 只在文档序首个覆盖块（角标 CSS 只对 anchor 渲染）
    expect(nodeCommands[0].tagAnchor).toBe(true)
    expect(nodeCommands[1].tagAnchor).toBe(false)
    // 跨块不做行内投影（设计 5.6 禁令）
    expect(commands.some((c) => c.type === 'inline-ins' || c.type === 'widget-del-inline')).toBe(false)
  })

  it('delete 锚到删除位置之后的首个块', () => {
    const hunk = makeHunk({ kind: 'delete', currStart: 5, currEnd: 5, baseStart: 4, baseEnd: 6 })
    const out = attributeHunksToBlocks([hunk], spans, new Map())
    expect(out[0].blockKey).toBe('k3')
    expect(out[0].perHunkEnabled).toBe(true)
  })

  it('spans 为空（零文本块文档）兜底锚定首个顶层块：非空 diff 绝不零可见', () => {
    const hunk = makeHunk({ kind: 'insert', currStart: 0, currEnd: 1, baseStart: 0, baseEnd: 0 })
    const infos = new Map([
      ['k-empty', makeInfo({ key: 'k-empty' })],
      ['k-empty2', makeInfo({ key: 'k-empty2' })]
    ])
    const out = attributeHunksToBlocks([hunk], [], infos)
    expect(out[0].blockKeys).toEqual(['k-empty'])
    expect(out[0].blockKey).toBe('k-empty')
    expect(out[0].perHunkEnabled).toBe(true)
  })

  it('零文本块间插入的就近锚定：发生在文本块空隙的插入降级到相邻有文本块', () => {
    // 插入点在行 1（k1 行 0 与 k2 行 2 之间的零文本块行）——spans 无命中
    const hunk = makeHunk({ kind: 'insert', currStart: 1, currEnd: 2, baseStart: 1, baseEnd: 1 })
    const out = attributeHunksToBlocks([hunk], spans, new Map())
    expect(out[0].blockKey).toBe('k2')
    expect(out[0].perHunkEnabled).toBe(true)
  })

  it('exotic 块类型整块标识降级', () => {
    const hunk = makeHunk({ kind: 'modify', currStart: 0, currEnd: 1, baseStart: 0, baseEnd: 1 })
    const infos = new Map([['k1', makeInfo({ key: 'k1', kind: 'codeBlock' })]])
    const out = attributeHunksToBlocks([hunk], spans, infos)
    expect(out[0].blockOnly).toBe(true)
    expect(out[0].perHunkEnabled).toBe(true)
  })

  it('无可见 span 命中的 modify hunk（如仅改代码围栏语言行）就近锚定而非零投影', () => {
    // 围栏行在行 1（k1 行 0 与 k2 行 2-4 之间）——spans 无交集
    const hunk = makeHunk({
      kind: 'modify',
      currStart: 1,
      currEnd: 2,
      baseStart: 1,
      baseEnd: 2,
      baseLines: ['```'],
      currLines: ['```powershell']
    })
    const infos = new Map([['k2', makeInfo({ key: 'k2', kind: 'codeBlock' })]])
    const out = attributeHunksToBlocks([hunk], spans, infos)
    expect(out[0].blockKey).toBe('k2')
    expect(out[0].blockKeys).toEqual(['k2'])
    expect(out[0].perHunkEnabled).toBe(true)

    const commands = buildDiffDecorationCommands({
      hunks: out,
      wordProjections: new Map(),
      blockInfoByKey: infos
    })
    expect(commands.some((c) => c.type === 'node-block' && c.hunkId === hunk.id)).toBe(true)
  })
})

describe('visibleTextFromMarkdownFragment / isFormatOnlyModify', () => {
  it('文本照录、行内语法剥除、零宽原子跳过', () => {
    expect(visibleTextFromMarkdownFragment('这是**加粗**与[链接](https://x.com)和`code`')).toBe('这是加粗与链接和code')
  })

  it('纯格式修改（纯文本不变、源码变）识别为 formatOnly', () => {
    const hunk = makeHunk({
      kind: 'modify',
      currStart: 0,
      currEnd: 1,
      baseStart: 0,
      baseEnd: 1,
      baseLines: ['这是一段话'],
      currLines: ['这是一段**话**']
    })
    expect(isFormatOnlyModify(hunk)).toBe(true)
  })

  it('内容措辞修改不是格式修改', () => {
    const hunk = makeHunk({
      kind: 'modify',
      currStart: 0,
      currEnd: 1,
      baseStart: 0,
      baseEnd: 1,
      baseLines: ['这是一段话'],
      currLines: ['这是另一段话']
    })
    expect(isFormatOnlyModify(hunk)).toBe(false)
  })
})

describe('buildWordProjectionForBlock / buildDiffDecorationCommands', () => {
  it('中文措辞修改产出 ins/del 词级片段', () => {
    const hunk: AttributedHunk = {
      ...makeHunk({
        kind: 'modify',
        currStart: 0,
        currEnd: 1,
        baseStart: 0,
        baseEnd: 1,
        baseLines: ['他去了北京出差'],
        currLines: ['他回了上海出差']
      }),
      blockKey: 'k1',
      blockKeys: ['k1'],
      perHunkEnabled: true,
      formatOnly: false,
      blockOnly: false
    }
    const info = makeInfo({
      key: 'k1',
      textHint: '他回了上海出差',
      units: [
        { text: '他回了上海出差', posStart: 3, posEnd: 10, visibleStart: 0 }
      ]
    })
    const projection = buildWordProjectionForBlock(hunk, info)
    expect(projection).not.toBeNull()
    const kinds = projection!.segments.map((s) => s.kind).sort()
    expect(kinds).toContain('ins')
    expect(kinds).toContain('del')

    const commands = buildDiffDecorationCommands({
      hunks: [hunk],
      wordProjections: new Map([['k1', projection!]]),
      blockInfoByKey: new Map([['k1', info]])
    })
    expect(commands.some((c) => c.type === 'node-block')).toBe(true)
    expect(commands.some((c) => c.type === 'inline-ins')).toBe(true)
    expect(commands.some((c) => c.type === 'widget-del-inline')).toBe(true)
  })

  it('D 侧提取与 facade 可见文本不一致时放弃词级投影', () => {
    const hunk: AttributedHunk = {
      ...makeHunk({
        kind: 'modify',
        currStart: 0,
        currEnd: 1,
        baseStart: 0,
        baseEnd: 1,
        baseLines: ['原文一句话'],
        currLines: ['新文一句话']
      }),
      blockKey: 'k1',
      blockKeys: ['k1'],
      perHunkEnabled: true,
      formatOnly: false,
      blockOnly: false
    }
    const info = makeInfo({ key: 'k1', textHint: '编辑器里完全不一样的文本' })
    expect(buildWordProjectionForBlock(hunk, info)).toBeNull()
  })

  it('delete hunk 生成幽灵块指令携带原始 markdown', () => {
    const hunk: AttributedHunk = {
      ...makeHunk({
        kind: 'delete',
        currStart: 1,
        currEnd: 1,
        baseStart: 1,
        baseEnd: 3,
        baseLines: ['被删掉的第一行', '被删掉的第二行']
      }),
      blockKey: 'k1',
      blockKeys: ['k1'],
      perHunkEnabled: true,
      formatOnly: false,
      blockOnly: false
    }
    const info = makeInfo({ key: 'k1' })
    const commands = buildDiffDecorationCommands({
      hunks: [hunk],
      wordProjections: new Map(),
      blockInfoByKey: new Map([['k1', info]])
    })
    const ghost = commands.find((c) => c.type === 'widget-ghost-block')
    expect(ghost).toBeDefined()
    if (ghost?.type === 'widget-ghost-block') {
      expect(ghost.markdown).toBe('被删掉的第一行\n被删掉的第二行')
      expect(ghost.pos).toBe(info.geometry!.containerPos)
    }
    // delete 的归属块只是就近锚定邻居，不得投射块级标识——
    // 否则未变更文本会被打上 modify 蓝边（视觉失实）；视觉与操作全部收编到幽灵 widget
    expect(commands.some((c) => c.type === 'node-block')).toBe(false)
  })

  it('空行 delete hunk（baseLines=[""]）不静默丢弃幽灵块装饰', () => {
    const hunk: AttributedHunk = {
      ...makeHunk({
        kind: 'delete',
        currStart: 1,
        currEnd: 1,
        baseStart: 1,
        baseEnd: 2,
        baseLines: ['']
      }),
      blockKey: 'k1',
      blockKeys: ['k1'],
      perHunkEnabled: true,
      formatOnly: false,
      blockOnly: false
    }
    const info = makeInfo({ key: 'k1' })
    const commands = buildDiffDecorationCommands({
      hunks: [hunk],
      wordProjections: new Map(),
      blockInfoByKey: new Map([['k1', info]])
    })
    const ghost = commands.find((c) => c.type === 'widget-ghost-block')
    expect(ghost).toBeDefined()
    expect(ghost?.type === 'widget-ghost-block' ? ghost.markdown : undefined).toBe('')

    const editor = createEditor([para(textInline('hello'))])
    const set = buildDiffProjectionDecorations(tt(editor).state.doc, commands)
    expect(set.find()).toHaveLength(1)
  })
})

