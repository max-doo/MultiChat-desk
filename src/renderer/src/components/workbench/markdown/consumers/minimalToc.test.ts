/**
 * MinimalToc 数据源实证——facade.getHeadingTree → TocItem 提取链。
 * 滚动容器交互/渲染结构属 DOM 层（TocRail 共享器件未动），留 CDP 验收。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema, irBlocksToBnJson, type BnJsonBlock } from '../core/irBlockNote'
import { parseMarkdownToIr } from '../core/irParse'
import { enablePlugins } from '../harness/harnessDriver'
import { createMarkdownEditorFacade } from '../api/editorFacade'
import { headingsToTocItems } from './MinimalToc'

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

describe('headingsToTocItems 提取链（facade → TocItem）', () => {
  it('多级标题提取：key/level/title 正确，DFS 文档序', () => {
    const editor = bootFromMarkdown('# 一\n\n段落\n\n## 二\n\n### 三\n\n# 四')
    const facade = createMarkdownEditorFacade(editor)
    const items = headingsToTocItems(facade.getHeadingTree())
    expect(items.map((i) => [i.level, i.title])).toEqual([
      [1, '一'],
      [2, '二'],
      [3, '三'],
      [1, '四']
    ])
    // key 与顶层块 binding key 一致（reveal/resolveElement 的寻址基础）
    const topKeys = facade.topLevelBlocks().filter((b) => b.kind === 'heading').map((b) => b.key)
    expect(items.map((i) => i.key)).toEqual(topKeys)
  })

  it('空标题被过滤（与原版 title 非空才入列一致）', () => {
    const editor = boot([
      { type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: '有标题', styles: {} }] } as never,
      { type: 'heading', props: { level: 2 }, content: [] } as never,
      { type: 'heading', props: { level: 3 }, content: [{ type: 'text', text: '   ', styles: {} }] } as never
    ])
    const facade = createMarkdownEditorFacade(editor)
    const items = headingsToTocItems(facade.getHeadingTree())
    expect(items.length).toBe(1)
    expect(items[0].title).toBe('有标题')
  })

  it('标题尾随/前导空白被 trim', () => {
    const editor = boot([
      { type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '  带空白  ', styles: {} }] } as never
    ])
    const facade = createMarkdownEditorFacade(editor)
    const items = headingsToTocItems(facade.getHeadingTree())
    expect(items[0].title).toBe('带空白')
  })

  it('嵌套容器内的标题同样入列（DFS 序；原版扫 root 子节点不含嵌套——迁移行为差异记录）', () => {
    const editor = boot([
      { type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: '顶层', styles: {} }] } as never,
      {
        type: 'quote',
        content: [{ type: 'text', text: '引用', styles: {} }],
        children: [
          { type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '嵌套标题', styles: {} }], children: [] }
        ]
      } as never
    ])
    const facade = createMarkdownEditorFacade(editor)
    const items = headingsToTocItems(facade.getHeadingTree())
    // facade.getHeadingTree 是全文档 DFS：嵌套标题可见（对原版是能力扩展，非回归）
    expect(items.map((i) => i.title)).toContain('顶层')
    expect(items.map((i) => i.title)).toContain('嵌套标题')
  })

  it('编辑后 getHeadingTree 反映新标题（onDocumentChange 链路的数据新鲜度）', () => {
    const editor = bootFromMarkdown('# 初始')
    const facade = createMarkdownEditorFacade(editor)
    expect(headingsToTocItems(facade.getHeadingTree()).length).toBe(1)
    const keys = facade.insertMarkdownFragment('\n\n## 追加标题')
    expect(keys.length).toBeGreaterThan(0)
    const items = headingsToTocItems(facade.getHeadingTree())
    expect(items.map((i) => i.title)).toContain('追加标题')
  })
})