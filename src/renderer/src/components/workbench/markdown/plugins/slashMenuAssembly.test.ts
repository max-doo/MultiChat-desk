/**
 * slash 菜单项集与装配形态钉死（headless）—— F-0/F-3 修复的装配侧验收。
 *
 * 覆盖：
 * - buildSlashMenuItems 的中文化覆盖表（逐字对齐原版 `+` 菜单标题/关键词/图标映射）；
 * - 表格项的原版语义覆盖（3×3 + 首行表头，BN 默认 2×3 无表头）；
 * - 公式项的存在与位置（原版 `+` 菜单唯一延迟插入项）；
 * - filterSuggestionItems 的关键词过滤语义（中英文 aliases）；
 * - 装配形态断言：0.57 无 `BlockNoteView` 导出、ComponentsContext 默认 undefined
 *   （默认 UI 必经皮肤注入，项目走自定义组件路径的依据）。
 */
import { describe, it, expect } from 'vitest'
import * as blocknoteReact from '@blocknote/react'
import { BlockNoteEditor } from '@blocknote/core'
import { TextSelection } from '@tiptap/pm/state'
import { filterSuggestionItems } from '@blocknote/core/extensions'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { enablePlugins } from '../harness/harnessDriver'
import { buildSlashMenuItems, MarkdownSideMenuController, SlashMenuBody } from './slashMenu'

const schema = createMarkdownBnSchema()

function boot(): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: [{ type: 'paragraph', content: [] }] as never,
    disableExtensions: ['heading-shortcuts', 'quote-block-shortcuts', 'divider-block-shortcuts']
  } as never) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

function setCaret(editor: BlockNoteEditor, pos: number): void {
  editor.transact((tr) => {
    (tr as unknown as { setSelection: (s: unknown) => void }).setSelection(
      TextSelection.near((tr as unknown as { doc: { resolve: (p: number) => never } }).doc.resolve(pos) as never, -1)
    )
  })
}

describe('slash 菜单项集（原版 `+` 菜单对齐）', () => {
  it('中文标题逐字对齐原版（正文段落/标题N/表格/列表/引用/代码块/分割线/公式块）', () => {
    const editor = boot()
    const items = buildSlashMenuItems(editor, () => {})
    const titles = items.map((item) => item.title)
    expect(titles).toEqual([
      '标题 1',
      '标题 2',
      '标题 3',
      '引用',
      '有序列表',
      '无序列表',
      '待办清单',
      '正文段落',
      '代码块',
      '分割线',
      '表格',
      '公式块'
    ])
  })

  it('关键词 aliases 移植原版中英文表', () => {
    const editor = boot()
    const items = buildSlashMenuItems(editor, () => {})
    const paragraph = items.find((item) => item.key === 'paragraph')
    expect(paragraph?.aliases).toEqual(['paragraph', 'p', 'text', '正文', '段落'])
    const equation = items.find((item) => item.key === 'equation_block')
    expect(equation?.aliases).toEqual(['equation', 'formula', 'latex', 'katex', 'math', '公式', '数学'])
  })

  it('过滤语义：中英文关键词均可命中', () => {
    const editor = boot()
    const items = buildSlashMenuItems(editor, () => {})
    expect(filterSuggestionItems(items, '表格').some((item) => item.key === 'table')).toBe(true)
    expect(filterSuggestionItems(items, 'table').some((item) => item.key === 'table')).toBe(true)
    expect(filterSuggestionItems(items, '公式').some((item) => item.key === 'equation_block')).toBe(true)
    expect(filterSuggestionItems(items, 'katex').some((item) => item.key === 'equation_block')).toBe(true)
    expect(filterSuggestionItems(items, 'h2').some((item) => item.key === 'heading_2')).toBe(true)
    expect(filterSuggestionItems(items, 'zzzzz').length).toBe(0)
  })

  it('公式项携带 onItemClick 回调（延迟插入语义：先弹 LaTeX 编辑层）', () => {
    const editor = boot()
    let picked = false
    const items = buildSlashMenuItems(editor, () => {
      picked = true
    })
    const equation = items.find((item) => item.key === 'equation_block')
    expect(equation).toBeDefined()
    equation?.onItemClick()
    expect(picked).toBe(true)
  })

  it('表格项覆盖为原版 3×3+表头语义（插入 insertOrUpdateBlockForSlashMenu）', () => {
    const editor = boot()
    const items = buildSlashMenuItems(editor, () => {})
    const table = items.find((item) => item.key === 'table')
    expect(table).toBeDefined()
    setCaret(editor, 2)
    table?.onItemClick()
    const doc = editor.document as Array<{
      type: string
      content?: { rows?: unknown[]; headerRows?: number }
    }>
    const tableBlock = doc.find((block) => block.type === 'table')
    expect(tableBlock).toBeDefined()
    expect(tableBlock?.content?.rows?.length).toBe(3)
    expect((tableBlock?.content?.rows?.[0] as { cells?: unknown[] })?.cells?.length).toBe(3)
    expect(tableBlock?.content?.headerRows).toBe(1)
  })
})

describe('装配形态断言（0.57 知识钉死）', () => {
  it('`BlockNoteView` 不存在于 @blocknote/react 导出（0.57 命名差异实证）', () => {
    expect((blocknoteReact as Record<string, unknown>)['BlockNoteView']).toBeUndefined()
    expect((blocknoteReact as Record<string, unknown>)['BlockNoteViewRaw']).toBeDefined()
  })

  it('ComponentsContext 默认值为 undefined——默认 UI 不经皮肤注入必崩（自定义组件路径的依据）', () => {
    const context = (blocknoteReact as Record<string, unknown>)['ComponentsContext'] as {
      _currentValue?: unknown
    } | undefined
    expect(context).toBeDefined()
    // React context 的内部当前值：未提供 Provider 时为 undefined（createContext(void 0) 实证）
    expect((context as { _currentValue?: unknown })?._currentValue).toBeUndefined()
  })

  it('SideMenuController / SuggestionMenuController 为可用导出（Controller 装配路径存在）', () => {
    expect(typeof (blocknoteReact as Record<string, unknown>)['SideMenuController']).toBe('function')
    expect(typeof (blocknoteReact as Record<string, unknown>)['SuggestionMenuController']).toBe('function')
  })

  it('项目侧装配出口齐备：MarkdownSideMenuController / SlashMenuBody / buildSlashMenuItems', () => {
    expect(typeof MarkdownSideMenuController).toBe('function')
    expect(typeof SlashMenuBody).toBe('function')
    expect(typeof buildSlashMenuItems).toBe('function')
  })
})
