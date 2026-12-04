/**
 * slash 菜单项集与装配形态钉死（headless）—— F-0/F-3 修复的装配侧验收。
 *
 * 覆盖：
 * - buildSlashMenuItems 的中文化覆盖表（逐字`+` 菜单标题/关键词/图标映射）；
 * - 表格项的语义覆盖（3×3 + 首行表头，BN 默认 2×3 无表头）；
 * - 公式项的存在与位置（唯一延迟插入项）；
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
import {
  buildSlashMenuItems,
  MarkdownSideMenuController,
  SlashMenuBody,
  BLOCK_CONVERSIONS,
  blockConversionKey,
  blockConvertible,
  blockTypeGlyph,
  convertBlockToType,
  blockTextForAi,
  headingPathForBlock,
  serializeBlockToMarkdown
} from './slashMenu'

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

describe('slash 菜单项集', () => {
  it('中文标题（正文段落/标题N/表格/列表/引用/代码块/分割线/公式块）', () => {
    const editor = boot()
    const items = buildSlashMenuItems(editor, () => {})
    const titles = items.map((item) => item.title)
    expect(titles).toEqual([
      '标题 1',
      '标题 2',
      '标题 3',
      '引用',
      '高亮块',
      '有序列表',
      '无序列表',
      '待办清单',
      '正文段落',
      '代码块',
      '分割线',
      '表格',
      '公式块',
      'Mermaid 图表'
    ])
  })

  it('关键词 aliases 中英文表', () => {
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
    expect(filterSuggestionItems(items, 'mermaid').some((item) => item.key === 'mermaid')).toBe(true)
    expect(filterSuggestionItems(items, '流程图').some((item) => item.key === 'mermaid')).toBe(true)
    expect(filterSuggestionItems(items, 'zzzzz').length).toBe(0)
  })

  it('Mermaid 项插入 language=mermaid 的 codeBlock 模板', () => {
    const editor = boot()
    const items = buildSlashMenuItems(editor, () => {})
    const mermaidItem = items.find((item) => item.key === 'mermaid')
    expect(mermaidItem).toBeDefined()
    setCaret(editor, 2)
    mermaidItem?.onItemClick()
    const doc = editor.document as Array<{
      type: string
      props?: { language?: string }
      content?: Array<{ type?: string; text?: string }>
    }>
    const block = doc.find((entry) => entry.type === 'codeBlock')
    expect(block).toBeDefined()
    expect(block?.props?.language).toBe('mermaid')
    const text = (block?.content ?? []).map((part) => part.text ?? '').join('')
    expect(text).toContain('flowchart TD')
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

  it('表格项覆盖为 3×3+表头语义（插入 insertOrUpdateBlockForSlashMenu）', () => {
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

  it('高亮块项：紧随引用插入，点击产生 callout 块（默认 note 类型）', () => {
    const editor = boot()
    const items = buildSlashMenuItems(editor, () => {})
    const titles = items.map((item) => item.key)
    expect(titles.indexOf('callout')).toBe(titles.indexOf('quote') + 1)
    const callout = items.find((item) => item.key === 'callout')
    expect(callout).toBeDefined()
    setCaret(editor, 2)
    callout?.onItemClick()
    const doc = editor.document as Array<{ type: string; props?: { alertType?: string } }>
    const calloutBlock = doc.find((block) => block.type === 'callout')
    expect(calloutBlock).toBeDefined()
    expect(calloutBlock?.props?.alertType).toBe('note')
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

describe('飞书式块操作菜单（侧菜单逻辑）', () => {
  function bootWithContent(): BlockNoteEditor {
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: [
        { type: 'paragraph', content: [{ type: 'text', text: 'hello', styles: {} }] },
        { type: 'paragraph', content: [] }
      ] as never,
      disableExtensions: ['heading-shortcuts', 'quote-block-shortcuts', 'divider-block-shortcuts']
    } as never) as unknown as BlockNoteEditor
    enablePlugins(editor)
    return editor
  }

  it('blockConversionKey：标题 1-3 按 level 细分，目录类型直通，未知类型 null', () => {
    expect(blockConversionKey({ type: 'heading', props: { level: 1 } })).toBe('heading1')
    expect(blockConversionKey({ type: 'heading', props: { level: 2 } })).toBe('heading2')
    expect(blockConversionKey({ type: 'heading', props: { level: 3 } })).toBe('heading3')
    // 标题 4-6 不在转换目录（同既定 `+` 菜单），无高亮项但仍属可转换来源
    expect(blockConversionKey({ type: 'heading', props: { level: 4 } })).toBeNull()
    expect(blockConversionKey({ type: 'paragraph' })).toBe('paragraph')
    expect(blockConversionKey({ type: 'bulletListItem' })).toBe('bulletListItem')
    expect(blockConversionKey({ type: 'customImage' })).toBeNull()
    expect(blockConversionKey({ type: 'footnoteDef' })).toBeNull()
  })

  it('blockConvertible：inline 内容系为真，atom/结构系为假（转换网格显隐判据）', () => {
    expect(blockConvertible({ type: 'paragraph' })).toBe(true)
    expect(blockConvertible({ type: 'heading' })).toBe(true)
    expect(blockConvertible({ type: 'quote' })).toBe(true)
    expect(blockConvertible({ type: 'callout' })).toBe(true)
    expect(blockConvertible({ type: 'codeBlock' })).toBe(true)
    expect(blockConvertible({ type: 'table' })).toBe(false)
    expect(blockConvertible({ type: 'equationBlock' })).toBe(false)
    expect(blockConvertible({ type: 'hr' })).toBe(false)
    expect(blockConvertible({ type: 'customImage' })).toBe(false)
  })

  it('blockTypeGlyph：正文/标题/列表/引用全部图标键（弃用文字字形），未知类型 null', () => {
    expect(blockTypeGlyph({ type: 'paragraph' })).toBe('text_fields')
    expect(blockTypeGlyph({ type: 'heading', props: { level: 1 } })).toBe('format_h1')
    expect(blockTypeGlyph({ type: 'heading', props: { level: 2 } })).toBe('format_h2')
    expect(blockTypeGlyph({ type: 'heading', props: { level: 5 } })).toBe('format_h5')
    expect(blockTypeGlyph({ type: 'bulletListItem' })).toBe('format_list_bulleted')
    expect(blockTypeGlyph({ type: 'quote' })).toBe('format_quote')
    expect(blockTypeGlyph({ type: 'callout', props: { alertType: 'note' } })).toBe('info')
    expect(blockTypeGlyph({ type: 'callout', props: { alertType: 'warning' } })).toBe('info')
    expect(blockTypeGlyph({ type: 'callout', props: { alertType: 'tip' } })).toBe('info')
    expect(blockTypeGlyph({ type: 'customImage' })).toBeNull()
  })

  it('转换目录只收 inline 内容系 10 项（表格/公式块/分割线等无转换入口）且 key 唯一', () => {
    expect(BLOCK_CONVERSIONS.length).toBe(10)
    const keys = BLOCK_CONVERSIONS.map((item) => item.key)
    expect(new Set(keys).size).toBe(10)
    // 用户验收裁定：文字不可能无损变成公式块/分割线/表格——目录内不得出现这些 key
    expect(keys).not.toContain('table')
    expect(keys).not.toContain('equationBlock')
    expect(keys).not.toContain('hr')
  })

  it('inline 转换保留内容：段落 → 标题 2，文本随行携带', () => {
    const editor = bootWithContent()
    const doc = editor.document as Array<{ id: string; type: string; content?: unknown[] }>
    convertBlockToType(editor, doc[0] as never, 'heading2')
    const after = editor.document as Array<{ type: string; props?: { level?: number }; content?: Array<{ type: string; text?: string }> }>
    expect(after[0].type).toBe('heading')
    expect(after[0].props?.level).toBe(2)
    const texts = (after[0].content ?? []).filter((c) => c.type === 'text').map((c) => c.text)
    expect(texts.join('')).toContain('hello')
  })

  it('inline 转换：段落 → 无序列表 → 待办清单链式可用', () => {
    const editor = bootWithContent()
    const doc = editor.document as Array<{ id: string; type: string }>
    convertBlockToType(editor, doc[0] as never, 'bulletListItem')
    let after = editor.document as Array<{ type: string }>
    expect(after[0].type).toBe('bulletListItem')
    convertBlockToType(editor, after[0] as never, 'checkListItem')
    after = editor.document as Array<{ type: string }>
    expect(after[0].type).toBe('checkListItem')
  })

  it('inline 转换：段落 → 高亮块保留文本，序列化出 GFM alert 形态', () => {
    const editor = bootWithContent()
    const doc = editor.document as Array<{ id: string; type: string }>
    convertBlockToType(editor, doc[0] as never, 'callout')
    const after = editor.document as Array<{ type: string; props?: { alertType?: string } }>
    expect(after[0].type).toBe('callout')
    expect(after[0].props?.alertType).toBe('note')
    expect(serializeBlockToMarkdown(editor.document[0] as never)).toBe('> [!NOTE]\n> hello')
  })

  it('同类型转换为 no-op（文档结构不变）', () => {
    const editor = bootWithContent()
    const before = JSON.stringify(editor.document)
    const doc = editor.document as Array<{ id: string; type: string }>
    convertBlockToType(editor, doc[0] as never, 'paragraph')
    expect(JSON.stringify(editor.document)).toBe(before)
  })

  it('inline 转代码块：lineBreak 原子与原始换行保留为 \n（不多行合并）', () => {
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'line one', styles: {} },
            { type: 'lineBreak', props: {} },
            { type: 'text', text: 'line two\nline three', styles: {} }
          ]
        }
      ] as never,
      disableExtensions: ['heading-shortcuts', 'quote-block-shortcuts', 'divider-block-shortcuts']
    } as never) as unknown as BlockNoteEditor
    enablePlugins(editor)
    const doc = editor.document as Array<{ id: string; type: string }>
    convertBlockToType(editor, doc[0] as never, 'codeBlock')
    const after = editor.document as Array<{ type: string; content?: unknown }>
    expect(after[0].type).toBe('codeBlock')
    const text = Array.isArray(after[0].content)
      ? (after[0].content as Array<{ type: string; text?: string }>)
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join('')
      : String(after[0].content ?? '')
    expect(text).toBe('line one\nline two\nline three')
  })

  it('代码块转回正文：\n 拆分为 lineBreak 原子序列（行结构保留）', () => {
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: [{ type: 'codeBlock', props: { language: '' }, content: 'alpha\nbeta\ngamma' }] as never,
      disableExtensions: ['heading-shortcuts', 'quote-block-shortcuts', 'divider-block-shortcuts']
    } as never) as unknown as BlockNoteEditor
    enablePlugins(editor)
    const doc = editor.document as Array<{ id: string; type: string }>
    convertBlockToType(editor, doc[0] as never, 'paragraph')
    const after = editor.document as Array<{ type: string; content?: Array<{ type: string; text?: string }> }>
    expect(after[0].type).toBe('paragraph')
    const types = (after[0].content ?? []).map((part) => part.type)
    expect(types).toEqual(['text', 'lineBreak', 'text', 'lineBreak', 'text'])
    const texts = (after[0].content ?? []).filter((part) => part.type === 'text').map((part) => part.text)
    expect(texts).toEqual(['alpha', 'beta', 'gamma'])
  })

  it('serializeBlockToMarkdown：段落文本出 markdown，atom 块不抛错', () => {
    const editor = bootWithContent()
    const doc = editor.document as Array<{ type: string }>
    expect(serializeBlockToMarkdown(doc[0])).toBe('hello')
    expect(() => serializeBlockToMarkdown({ type: 'hr' })).not.toThrow()
  })

  it('blockTextForAi：段落出 markdown 文本，空串回退 inline 纯文本', () => {
    const editor = bootWithContent()
    const doc = editor.document as Array<{ type: string; content?: unknown }>
    expect(blockTextForAi(doc[0] as never)).toBe('hello')
    // 空段落（空串 markdown）回退 inline 纯文本仍为空串——AI 区对该块不渲染
    expect(blockTextForAi({ type: 'paragraph', content: [] } as never)).toBe('')
    // 序列化失败的畸形对象回退 inline 纯文本提取
    expect(blockTextForAi({ content: [{ type: 'text', text: 'fallback文本' }] } as never)).toBe('fallback文本')
  })

  it('headingPathForBlock：DFS 标题栈——目标块上级标题链按层级收集', () => {
    const documentBlocks = [
      { id: 'h1', type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: '第一章' }], children: [] },
      { id: 'p1', type: 'paragraph', content: [{ type: 'text', text: '正文' }], children: [] },
      {
        id: 'h2',
        type: 'heading',
        props: { level: 2 },
        content: [{ type: 'text', text: '小节' }],
        children: [{ id: 'p2', type: 'paragraph', content: [{ type: 'text', text: '嵌套' }], children: [] }]
      }
    ]
    expect(headingPathForBlock(documentBlocks as never, 'p1')).toEqual(['第一章'])
    expect(headingPathForBlock(documentBlocks as never, 'p2')).toEqual(['第一章', '小节'])
    // 目标本身是标题：自身不入链（与选区「所在位置之前」语义一致）
    expect(headingPathForBlock(documentBlocks as never, 'h2')).toEqual(['第一章'])
    expect(headingPathForBlock(documentBlocks as never, 'missing')).toEqual([])
  })

  it('headingPathForBlock：同级/更高级标题回退——第二章之后的块不携带第一章', () => {
    const documentBlocks = [
      { id: 'h1', type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: '第一章' }], children: [] },
      {
        id: 'h2',
        type: 'heading',
        props: { level: 2 },
        content: [{ type: 'text', text: '小节' }],
        children: [{ id: 'p2', type: 'paragraph', content: [{ type: 'text', text: '嵌套' }], children: [] }]
      },
      { id: 'h1b', type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: '第二章' }], children: [] },
      { id: 'p3', type: 'paragraph', content: [{ type: 'text', text: '新章正文' }], children: [] }
    ]
    expect(headingPathForBlock(documentBlocks as never, 'p2')).toEqual(['第一章', '小节'])
    expect(headingPathForBlock(documentBlocks as never, 'p3')).toEqual(['第二章'])
    // 目标是标题本身：它终结的同级/更深小节不入链（第二章的上下文不含第一章——平级兄弟）
    expect(headingPathForBlock(documentBlocks as never, 'h1b')).toEqual([])
    expect(headingPathForBlock(documentBlocks as never, 'h2')).toEqual(['第一章'])
  })
})
