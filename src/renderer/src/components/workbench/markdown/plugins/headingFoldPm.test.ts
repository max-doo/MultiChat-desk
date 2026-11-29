/**
 * 标题折叠 PM decoration 投影的 headless 实证 —— F-1 修复的钉死测试。
 *
 * 验收矩阵（对照修复要求）：
 * - meta 投影 → Decoration.node 落在 blockContainer 本体（pos 即容器起点，
 *   覆盖完整 nodeSize），attr/class 口径与 CSS/GitGutter 消费点逐字兼容；
 * - typing（普通编辑）后投影保持——旧 setAttribute 路径的死因（载体被换）在
 *   decoration 通道下结构性免疫（PM 渲染管线自带投影重建）；
 * - 展开（空投影 meta）→ decoration 清空；
 * - 删除隐藏块后重建正确（位置与命中随文档漂移）；
 * - meta-only 事务不进 undo 栈（undoDepth 不变）且不改文档（JSON 不变），
 *   undo 不影响投影（结构性免疫）；
 * - id 集在 docChanged 后保持（React 侧未再分发时投影语义不丢）。
 *
 * 驱动方式与 annotationDecorations.test.ts 一致：create + extensions + enablePlugins
 * 补丁（spike 发现 B：不补丁则插件不在 state，测的是假语义）。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { undoDepth } from '@tiptap/pm/history'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { enablePlugins } from '../harness/harnessDriver'
import {
  buildHeadingFoldDecorations,
  dispatchHeadingFoldProjection,
  markdownHeadingFoldExtension,
  mcHeadingFoldPluginKey,
  type HeadingFoldPluginState,
  type HeadingFoldProjection
} from './headingFoldPmPlugin'
import {
  FOLD_HIDDEN_ATTR,
  FOLD_HIDDEN_CLASS,
  HEADING_COLLAPSED_ATTR,
  HEADING_COLLAPSED_CLASS
} from './headingFoldLogic'

const schema = createMarkdownBnSchema()

function textInline(text: string): { type: string; text: string; styles: Record<string, never> } {
  return { type: 'text', text, styles: {} }
}

/** h1 'A' / p 'x' / h2 'B' / p 'y'：显式 id 便于断言 */
function bootFoldDoc(): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: [
      { type: 'heading', props: { level: 1 }, content: [textInline('A')], id: 'h1' },
      { type: 'paragraph', content: [textInline('x')], id: 'p1' },
      { type: 'heading', props: { level: 2 }, content: [textInline('B')], id: 'h2' },
      { type: 'paragraph', content: [textInline('y')], id: 'p2' }
    ] as never,
    _tiptapOptions: {
      extensions: [markdownHeadingFoldExtension]
    } as never
  }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

function pluginState(editor: BlockNoteEditor): HeadingFoldPluginState {
  const state = mcHeadingFoldPluginKey.getState(
    (editor._tiptapEditor as unknown as { state: object }).state as never
  )
  if (!state) throw new Error('headingFold plugin missing from state — 装配或 enablePlugins 补丁失效')
  return state
}

interface DecoProbe {
  from: number
  to: number
  nodeType: string
  nodeId: string
  attrs: Record<string, string>
  coversWholeNode: boolean
}

function decorationProbes(editor: BlockNoteEditor): DecoProbe[] {
  const doc = (editor._tiptapEditor as unknown as {
    state: {
      doc: {
        nodeAt: (pos: number) => { type: { name: string }; attrs: Record<string, unknown>; nodeSize: number } | null
      }
    }
  }).state.doc
  return pluginState(editor)
    .decorations.find()
    .map((deco) => {
      const node = doc.nodeAt(deco.from)
      const attrs = (deco as unknown as { type: { attrs: Record<string, string> } }).type.attrs
      return {
        from: deco.from,
        to: deco.to,
        nodeType: node?.type.name ?? '(none)',
        nodeId: String(node?.attrs.id ?? ''),
        attrs,
        coversWholeNode: node !== null && deco.to - deco.from === node.nodeSize
      }
    })
}

function project(editor: BlockNoteEditor, projection: HeadingFoldProjection): void {
  dispatchHeadingFoldProjection(editor, projection)
}

function insertTextAt(editor: BlockNoteEditor, pos: number, text: string): void {
  editor.transact((tr) => {
    (tr as unknown as { insertText: (t: string, from?: number, to?: number) => void }).insertText(text, pos)
  })
}

function docJson(editor: BlockNoteEditor): string {
  return JSON.stringify(editor.document)
}

describe('折叠投影：meta → decoration 通道', () => {
  it('投影命中块携带 attr+class，decoration 落在 blockContainer 本体且覆盖完整节点', () => {
    const editor = bootFoldDoc()
    project(editor, { hiddenIds: ['p1', 'h2', 'p2'], collapsedIds: ['h1'] })

    const probes = decorationProbes(editor)
    expect(probes.length).toBe(4)
    for (const probe of probes) {
      // 落点是 blockContainer 本体（pos+1 是 contentNode 的 numberedIndexing 对照口径）
      expect(probe.nodeType).toBe('blockContainer')
      expect(probe.coversWholeNode).toBe(true)
    }

    const byId = new Map(probes.map((probe) => [probe.nodeId, probe]))
    for (const hiddenKey of ['p1', 'h2', 'p2']) {
      const probe = byId.get(hiddenKey)
      expect(probe).toBeDefined()
      expect(probe?.attrs[FOLD_HIDDEN_ATTR]).toBe('true')
      expect(probe?.attrs.class).toContain(FOLD_HIDDEN_CLASS)
    }
    const h1Probe = byId.get('h1')
    expect(h1Probe?.attrs[HEADING_COLLAPSED_ATTR]).toBe('true')
    expect(h1Probe?.attrs.class).toContain(HEADING_COLLAPSED_CLASS)
    expect(h1Probe?.attrs[FOLD_HIDDEN_ATTR]).toBeUndefined()
  })

  it('折叠标题自身同时被折叠+隐藏时 class 合并（嵌套折叠场景）', () => {
    const editor = bootFoldDoc()
    project(editor, { hiddenIds: ['p1', 'h2', 'p2'], collapsedIds: ['h1', 'h2'] })
    const probes = decorationProbes(editor)
    const h2Probe = probes.find((probe) => probe.nodeId === 'h2')
    expect(h2Probe?.attrs[FOLD_HIDDEN_ATTR]).toBe('true')
    expect(h2Probe?.attrs[HEADING_COLLAPSED_ATTR]).toBe('true')
    expect(h2Probe?.attrs.class).toContain(FOLD_HIDDEN_CLASS)
    expect(h2Probe?.attrs.class).toContain(HEADING_COLLAPSED_CLASS)
  })

  it('typing 后投影保持（普通编辑替换载体的死因在 decoration 通道结构性免疫）', () => {
    const editor = bootFoldDoc()
    project(editor, { hiddenIds: ['p1', 'h2', 'p2'], collapsedIds: ['h1'] })
    // 在 p1 文本内插入（隐藏块自身编辑——最强载体替换场景）：
    // p1 文本 'x' 的 PM 位置 = h1 容器 + p1 容器边界 + 段内首字符；用全文扫描定位
    const doc = (editor._tiptapEditor as unknown as {
      state: {
        doc: {
          descendants: (cb: (node: { type: { name: string }; attrs: Record<string, unknown> }, pos: number) => boolean | void) => void
        }
      }
    }).state.doc
    let p1ContainerPos = -1
    doc.descendants((node, pos) => {
      if (node.type.name === 'blockContainer' && node.attrs.id === 'p1') {
        p1ContainerPos = pos
        return false
      }
      return true
    })
    expect(p1ContainerPos).toBeGreaterThan(0)
    // 容器内首字符：container(pos) + contentNode(pos+1) + 文本起点(pos+2)
    insertTextAt(editor, p1ContainerPos + 3, 'Z')

    const probes = decorationProbes(editor)
    const ids = probes.map((probe) => probe.nodeId).sort()
    expect(ids).toEqual(['h1', 'h2', 'p1', 'p2'])
    // id 集在 docChanged 后保持（React 未再分发时投影语义不丢）
    expect(Array.from(pluginState(editor).hiddenIds).sort()).toEqual(['h2', 'p1', 'p2'])
    expect(Array.from(pluginState(editor).collapsedIds)).toEqual(['h1'])
  })

  it('展开（空投影 meta）→ decoration 清空', () => {
    const editor = bootFoldDoc()
    project(editor, { hiddenIds: ['p1', 'h2', 'p2'], collapsedIds: ['h1'] })
    expect(decorationProbes(editor).length).toBe(4)
    project(editor, { hiddenIds: [], collapsedIds: [] })
    expect(decorationProbes(editor).length).toBe(0)
    expect(pluginState(editor).decorations).toBeDefined()
  })

  it('删除隐藏块后重建正确（命中随文档漂移）', () => {
    const editor = bootFoldDoc()
    project(editor, { hiddenIds: ['p1', 'h2', 'p2'], collapsedIds: ['h1'] })
    // 删除整个 p1 容器：定位其 pos 与 nodeSize
    const doc = (editor._tiptapEditor as unknown as {
      state: {
        doc: {
          descendants: (cb: (node: { type: { name: string }; attrs: Record<string, unknown>; nodeSize: number }, pos: number) => boolean | void) => void
        }
      }
    }).state.doc
    let p1Pos = -1
    let p1Size = 0
    doc.descendants((node, pos) => {
      if (node.type.name === 'blockContainer' && node.attrs.id === 'p1') {
        p1Pos = pos
        p1Size = node.nodeSize
        return false
      }
      return true
    })
    editor.transact((tr) => {
      (tr as unknown as { delete: (f: number, t: number) => void }).delete(p1Pos, p1Pos + p1Size)
    })
    const ids = decorationProbes(editor).map((probe) => probe.nodeId).sort()
    expect(ids).toEqual(['h1', 'h2', 'p2'])
  })

  it('meta-only 事务不进 undo 栈且不改文档', () => {
    const editor = bootFoldDoc()
    const beforeDepth = undoDepth((editor._tiptapEditor as unknown as { state: never }).state)
    const beforeDoc = docJson(editor)
    project(editor, { hiddenIds: ['p1'], collapsedIds: ['h1'] })
    const afterDepth = undoDepth((editor._tiptapEditor as unknown as { state: never }).state)
    expect(afterDepth).toBe(beforeDepth)
    expect(docJson(editor)).toBe(beforeDoc)
  })

  it('undo 不影响投影（meta-only 无逆操作——结构性免疫）', () => {
    const editor = bootFoldDoc()
    project(editor, { hiddenIds: ['p1', 'h2', 'p2'], collapsedIds: ['h1'] })
    const undone = editor.undo()
    // undo 无可撤销内容（投影不在栈内）——返回 false 或撤销的是更早的初始态操作，
    // 两种情形投影都必须保持
    void undone
    const ids = decorationProbes(editor).map((probe) => probe.nodeId).sort()
    expect(ids).toEqual(['h1', 'h2', 'p1', 'p2'])
  })

  it('buildHeadingFoldDecorations 纯函数：空集合零产出', () => {
    const editor = bootFoldDoc()
    const doc = (editor._tiptapEditor as unknown as { state: { doc: never } }).state.doc
    expect(buildHeadingFoldDecorations(doc as never, new Set(), new Set())).toEqual([])
  })

  it('嵌套子块不在 id 集时不单独装饰（祖先 display:none 天然覆盖）', () => {
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: [
        { type: 'heading', props: { level: 1 }, content: [textInline('A')], id: 'h1' },
        {
          type: 'bulletListItem',
          content: [textInline('item')],
          id: 'li1',
          children: [{ type: 'paragraph', content: [textInline('nested')], id: 'nested1' }]
        }
      ] as never,
      _tiptapOptions: {
        extensions: [markdownHeadingFoldExtension]
      } as never
    }) as unknown as BlockNoteEditor
    enablePlugins(editor)
    project(editor, { hiddenIds: ['li1'], collapsedIds: ['h1'] })
    const ids = decorationProbes(editor).map((probe) => probe.nodeId).sort()
    expect(ids).toEqual(['h1', 'li1'])
  })
})
