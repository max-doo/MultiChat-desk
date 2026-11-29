/**
 * SelectionMenuBridge 实证——选区文本提取链与视口钳制纯逻辑。
 * contextmenu DOM 交互/菜单渲染留 CDP 验收。
 */
import { describe, it, expect, vi } from 'vitest'

// store/pane-context 在模块加载时绑定 window 副作用（渲染进程专用），
// Node harness 没有 window——沿用 nodes/blockSpecs.test.ts 的 stub 模式。
vi.mock('../../../../store/workbenchStore', () => ({
  useWorkbenchStore: (selector?: (state: unknown) => unknown) =>
    selector ? selector({}) : {},
  useWorkbenchPaneStoreApi: () => ({ getState: () => ({}) })
}))
vi.mock('../../../../store/workbenchPaneContext', () => ({
  useFilePaneId: () => null,
  useWorkbenchPaneStoreApi: () => ({ getState: () => ({}) })
}))
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema, irBlocksToBnJson, type BnJsonBlock } from '../core/irBlockNote'
import { parseMarkdownToIr } from '../core/irParse'
import { enablePlugins } from '../harness/harnessDriver'
import { createMarkdownEditorFacade } from '../api/editorFacade'
import { clampMenuPosition } from './SelectionMenuBridge'

const schema = createMarkdownBnSchema()

function boot(blocks: BnJsonBlock[]): BlockNoteEditor {
  const editor = BlockNoteEditor.create({ schema, initialContent: blocks as never }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

function bootFromMarkdown(body: string): BlockNoteEditor {
  const parseResult = parseMarkdownToIr(body)
  const conversion = irBlocksToBnJson(parseResult.blocks)
  const initial = conversion.jsonBlocks.length > 0 ? conversion.jsonBlocks : [{ type: 'paragraph', content: [] }]
  return boot(initial)
}

describe('clampMenuPosition（原版视口钳制口径）', () => {
  it('菜单右下角不溢出视口', () => {
    // x 钳制 innerWidth-220，y 钳制 innerHeight-260
    expect(clampMenuPosition(900, 700, 1000, 800)).toEqual({ x: 780, y: 540 })
  })

  it('未触界时保持原坐标', () => {
    expect(clampMenuPosition(100, 100, 1000, 800)).toEqual({ x: 100, y: 100 })
  })
})

describe('facade 选区文本提取链（contextmenu 处理的第一数据源）', () => {
  it('单块选区文本提取', () => {
    const editor = bootFromMarkdown('hello world')
    const facade = createMarkdownEditorFacade(editor)
    const key = facade.topLevelBlocks()[0].key
    expect(facade.setSelection({
      anchor: { blockKey: key, textOffset: 0 },
      focus: { blockKey: key, textOffset: 5 }
    })).toBe(true)
    expect(facade.getSelectedText()).toBe('hello')
  })

  it('跨块选区以 \\n 连接（trim 后非空 → 菜单应弹出）', () => {
    const editor = bootFromMarkdown('第一块\n\n第二块')
    const facade = createMarkdownEditorFacade(editor)
    const blocks = facade.topLevelBlocks()
    expect(blocks.length).toBe(2)
    expect(facade.setSelection({
      anchor: { blockKey: blocks[0].key, textOffset: 1 },
      focus: { blockKey: blocks[1].key, textOffset: 2 }
    })).toBe(true)
    const text = facade.getSelectedText()
    expect(text).toBe('一块\n第二')
    expect(text.trim().length).toBeGreaterThan(0)
  })

  it('无选区（坍缩光标）返回空串 → 菜单不弹出', () => {
    const editor = bootFromMarkdown('abc')
    const facade = createMarkdownEditorFacade(editor)
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({
      anchor: { blockKey: key, textOffset: 1 },
      focus: { blockKey: key, textOffset: 1 }
    })
    expect(facade.getSelectedText()).toBe('')
  })

  it('onSelectionChange 订阅在选区变化时触发', () => {
    const editor = bootFromMarkdown('abcdef')
    const facade = createMarkdownEditorFacade(editor)
    const key = facade.topLevelBlocks()[0].key
    let fired = 0
    let lastText = ''
    const unsub = facade.onSelectionChange((sel) => {
      fired++
      lastText = sel?.text ?? ''
    })
    facade.setSelection({
      anchor: { blockKey: key, textOffset: 0 },
      focus: { blockKey: key, textOffset: 3 }
    })
    expect(fired).toBeGreaterThan(0)
    expect(lastText).toBe('abc')
    unsub()
  })
})