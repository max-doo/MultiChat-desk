/**
 * toolbarLogic headless 实证——sup/sub 原子 toggle、脚注插入管线、块类型决策。
 * 工具栏 DOM 渲染/视觉留 CDP 验收；facade 侧控件行为（applyBlockType/toggleInlineFormat/
 * insertBlocksAtCursor）由 editorFacade 测试覆盖，此处验证工具栏的接线决策。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema, irBlocksToBnJson, type BnJsonBlock } from '../core/irBlockNote'
import { parseMarkdownToIr } from '../core/irParse'
import { enablePlugins } from '../harness/harnessDriver'
import { createMarkdownEditorFacade, type MarkdownEditorFacade } from '../api/editorFacade'
import {
  decideBlockConversion,
  insertFootnoteAtSelection,
  isStyledInlineActive,
  mapBlockTypeInfo,
  setFootnoteDefMarkdown,
  toggleStyledInline
} from './toolbarLogic'
import { collectFootnoteState } from '../consumers/footnoteState'

const schema = createMarkdownBnSchema()

function boot(blocks: BnJsonBlock[]): { editor: BlockNoteEditor; facade: MarkdownEditorFacade } {
  const editor = BlockNoteEditor.create({ schema, initialContent: blocks as never }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return { editor, facade: createMarkdownEditorFacade(editor) }
}

function bootFromMarkdown(body: string): { editor: BlockNoteEditor; facade: MarkdownEditorFacade } {
  const parseResult = parseMarkdownToIr(body)
  const conversion = irBlocksToBnJson(parseResult.blocks)
  const initial = conversion.jsonBlocks.length > 0 ? conversion.jsonBlocks : [{ type: 'paragraph', content: [] }]
  return boot(initial)
}

function para(text: string): BnJsonBlock {
  return { type: 'paragraph', content: text ? [{ type: 'text', text, styles: {} }] : [] }
}

interface LooseInline {
  type: string
  text?: string
  props?: Record<string, unknown>
  content?: LooseInline[] | string
  styles?: Record<string, unknown>
}

function inlineJson(editor: BlockNoteEditor, blockIndex: number): LooseInline[] {
  const doc = editor.document as Array<{ content?: unknown }>
  return (doc[blockIndex]?.content ?? []) as LooseInline[]
}

// —————————————————————————————— 块类型决策 ——————————————————————————————

describe('mapBlockTypeInfo（回显映射）', () => {
  it('heading 级别 → h1-h6', () => {
    expect(mapBlockTypeInfo({ kind: 'heading', level: 1 })).toBe('h1')
    expect(mapBlockTypeInfo({ kind: 'heading', level: 6 })).toBe('h6')
  })

  it('listItem 三态 → bullet/number/check', () => {
    expect(mapBlockTypeInfo({ kind: 'listItem', listType: 'bullet' })).toBe('bullet')
    expect(mapBlockTypeInfo({ kind: 'listItem', listType: 'ordered' })).toBe('number')
    expect(mapBlockTypeInfo({ kind: 'listItem', listType: 'check' })).toBe('check')
  })

  it('paragraph/quote/codeBlock 直映；未识别块返回 null（保持前次回显）', () => {
    expect(mapBlockTypeInfo({ kind: 'paragraph' })).toBe('paragraph')
    expect(mapBlockTypeInfo({ kind: 'quote' })).toBe('quote')
    expect(mapBlockTypeInfo({ kind: 'codeBlock' })).toBe('code')
    expect(mapBlockTypeInfo({ kind: 'table' })).toBeNull()
    expect(mapBlockTypeInfo(null)).toBeNull()
  })
})

describe('decideBlockConversion（toggle 回原语义）', () => {
  it('目标与当前一致 → 切回正文段落', () => {
    expect(decideBlockConversion('h2', 'h2')).toEqual({ kind: 'paragraph' })
    expect(decideBlockConversion('bullet', 'bullet')).toEqual({ kind: 'paragraph' })
    expect(decideBlockConversion('quote', 'quote')).toEqual({ kind: 'paragraph' })
    expect(decideBlockConversion('code', 'code')).toEqual({ kind: 'paragraph' })
  })

  it('目标不同 → 转为目标类型', () => {
    expect(decideBlockConversion('paragraph', 'h3')).toEqual({ kind: 'heading', level: 3 })
    expect(decideBlockConversion('paragraph', 'bullet')).toEqual({ kind: 'listItem', listType: 'bullet' })
    expect(decideBlockConversion('paragraph', 'number')).toEqual({ kind: 'listItem', listType: 'ordered' })
    expect(decideBlockConversion('paragraph', 'check')).toEqual({ kind: 'listItem', listType: 'check' })
    expect(decideBlockConversion('paragraph', 'quote')).toEqual({ kind: 'quote' })
    expect(decideBlockConversion('paragraph', 'code')).toEqual({ kind: 'codeBlock' })
  })
})

// —————————————————————————————— sup/sub styled inline 原子 toggle ——————————————————————————————

describe('toggleStyledInline / isStyledInlineActive', () => {
  it('非空选区包裹为 sup 原子，文本保留', () => {
    const { editor, facade } = boot([para('x2y')])
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({
      anchor: { blockKey: key, textOffset: 1 },
      focus: { blockKey: key, textOffset: 2 }
    })
    expect(toggleStyledInline(editor, 'sup')).toBe(true)
    const inlines = inlineJson(editor, 0)
    const sup = inlines.find((i) => i.type === 'sup')
    expect(sup).toBeTruthy()
    // 原子内文本为被选字符 '2'
    const innerText = typeof sup?.content === 'string' ? sup.content : (sup?.content?.map((c) => c.text ?? '').join('') ?? '')
    expect(innerText).toBe('2')
    // 原子外文本 x/y 保留
    expect(isStyledInlineActive(editor, 'sup')).toBe(true)
  })

  it('包裹时保留内部样式（bold 不丢失）', () => {
    const { editor, facade } = boot([
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'ab', styles: { bold: true } }]
      } as never
    ])
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({
      anchor: { blockKey: key, textOffset: 0 },
      focus: { blockKey: key, textOffset: 2 }
    })
    expect(toggleStyledInline(editor, 'sup')).toBe(true)
    const inlines = inlineJson(editor, 0)
    const sup = inlines.find((i) => i.type === 'sup')
    const innerFirst = Array.isArray(sup?.content) ? sup?.content[0] : null
    expect(innerFirst?.styles?.bold).toBe(true)
  })

  it('再次 toggle 解包：原子消失、文本回到行内', () => {
    const { editor, facade } = boot([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'x', styles: {} },
          { type: 'sup', content: [{ type: 'text', text: '2', styles: {} }] },
          { type: 'text', text: 'y', styles: {} }
        ]
      } as never
    ])
    // 光标落在 sup 原子内部（可见偏移：x=0, 2=1 → 原子内偏移 1-2）
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({
      anchor: { blockKey: key, textOffset: 1 },
      focus: { blockKey: key, textOffset: 2 }
    })
    expect(isStyledInlineActive(editor, 'sup')).toBe(true)
    expect(toggleStyledInline(editor, 'sup')).toBe(true)
    const inlines = inlineJson(editor, 0)
    expect(inlines.find((i) => i.type === 'sup')).toBeUndefined()
    // 文本拼接回 x2y
    const fullText = inlines.map((i) => i.text ?? '').join('')
    expect(fullText).toBe('x2y')
  })

  it('sup 与 sub 互相独立（sub 不受 sup 影响）', () => {
    const { editor } = boot([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'x', styles: {} },
          { type: 'sup', content: [{ type: 'text', text: '2', styles: {} }] }
        ]
      } as never
    ])
    expect(isStyledInlineActive(editor, 'sub')).toBe(false)
    expect(isStyledInlineActive(editor, 'sup')).toBe(false) // 无选区光标不在其上（初始 selection 在文档头）
  })

  it('塌陷光标不在原子上 → 无操作返回 false', () => {
    const { editor, facade } = boot([para('plain')])
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({
      anchor: { blockKey: key, textOffset: 1 },
      focus: { blockKey: key, textOffset: 1 }
    })
    expect(toggleStyledInline(editor, 'sup')).toBe(false)
    expect(inlineJson(editor, 0).find((i) => i.type === 'sup')).toBeUndefined()
  })
})

// —————————————————————————————— 脚注插入管线 ——————————————————————————————

describe('insertFootnoteAtSelection', () => {
  it('选区插入 ref 原子 + 文末追加带内容的定义块', () => {
    const { editor, facade } = bootFromMarkdown('正文\n\n末尾段')
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({
      anchor: { blockKey: key, textOffset: 2 },
      focus: { blockKey: key, textOffset: 2 }
    })
    expect(insertFootnoteAtSelection(editor, { id: '1', content: '定义正文' }, false)).toBe(true)

    const doc = editor.document as Array<{ type: string; props?: Record<string, unknown>; content?: unknown }>
    // ref 原子在首块
    const firstInlines = inlineJson(editor, 0)
    const ref = firstInlines.find((i) => i.type === 'footnoteRef')
    expect(ref?.props?.footnoteId).toBe('1')
    // 定义块追加到文末（最后一个块）
    const last = doc[doc.length - 1]
    expect(last.type).toBe('footnoteDef')
    expect(last.props?.footnoteId).toBe('1')
    const defText = Array.isArray(last.content) ? (last.content as LooseInline[]).map((i) => i.text ?? '').join('') : ''
    expect(defText).toBe('定义正文')
  })

  it('已有定义 → 不重复追加定义块', () => {
    const { editor, facade } = boot([
      para('正文'),
      { type: 'footnoteDef', props: { footnoteId: '1' }, content: [{ type: 'text', text: '旧定义', styles: {} }] } as never
    ])
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({
      anchor: { blockKey: key, textOffset: 1 },
      focus: { blockKey: key, textOffset: 1 }
    })
    insertFootnoteAtSelection(editor, { id: '1', content: '新内容' }, true)
    const doc = editor.document as Array<{ type: string; content?: unknown }>
    const defs = doc.filter((b) => b.type === 'footnoteDef')
    expect(defs.length).toBe(1)
    // 旧定义内容不被覆盖
    const defText = Array.isArray(defs[0].content) ? (defs[0].content as LooseInline[]).map((i) => i.text ?? '').join('') : ''
    expect(defText).toBe('旧定义')
  })

  it('reuse-ref 模式不追加定义', () => {
    const { editor, facade } = boot([para('正文')])
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({
      anchor: { blockKey: key, textOffset: 0 },
      focus: { blockKey: key, textOffset: 0 }
    })
    insertFootnoteAtSelection(editor, { id: '5', content: '', mode: 'reuse-ref' }, false)
    const doc = editor.document as Array<{ type: string }>
    expect(doc.filter((b) => b.type === 'footnoteDef').length).toBe(0)
    expect(inlineJson(editor, 0).find((i) => i.type === 'footnoteRef')).toBeTruthy()
  })

  it('非法 id → 整体无操作', () => {
    const { editor } = boot([para('正文')])
    expect(insertFootnoteAtSelection(editor, { id: 'a b', content: 'x' }, false)).toBe(false)
    expect(insertFootnoteAtSelection(editor, { id: 'a]b', content: 'x' }, false)).toBe(false)
    expect(inlineJson(editor, 0).find((i) => i.type === 'footnoteRef')).toBeUndefined()
    const doc = editor.document as Array<{ type: string }>
    expect(doc.filter((b) => b.type === 'footnoteDef').length).toBe(0)
  })

  it('插入后 collectFootnoteState 口径一致（nextId 递增）', () => {
    const { editor, facade } = boot([para('正文')])
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({
      anchor: { blockKey: key, textOffset: 1 },
      focus: { blockKey: key, textOffset: 1 }
    })
    const before = collectFootnoteState(editor)
    expect(before.nextId).toBe('1')
    insertFootnoteAtSelection(editor, { id: before.nextId, content: '第一条' }, false)
    const after = collectFootnoteState(editor)
    expect(after.refIds.has('1')).toBe(true)
    expect(after.defIds.has('1')).toBe(true)
    expect(after.nextId).toBe('2')
  })
})

describe('setFootnoteDefMarkdown', () => {
  it('Markdown 链接写回定义块后保持可点击的 mcLink 结构', () => {
    const { editor } = boot([
      {
        type: 'footnoteDef',
        props: { footnoteId: '6' },
        content: [{ type: 'text', text: '旧内容', styles: {} }]
      } as never
    ])
    const blockId = (editor.document[0] as unknown as { id: string }).id
    setFootnoteDefMarkdown(editor, blockId, '[sohu.com](https://www.sohu.com/a/1081341678_121123887)')

    const content = inlineJson(editor, 0)
    expect(content).toHaveLength(1)
    expect(content[0].type).toBe('mcLink')
    expect(content[0].props?.href).toBe('https://www.sohu.com/a/1081341678_121123887')
    expect(collectFootnoteState(editor).definitions.get('6')).toBe(
      '[sohu.com](https://www.sohu.com/a/1081341678_121123887)'
    )
  })
})

// —————————————————————————————— facade 接线行为（工具栏决策的端到端验证） ——————————————————————————————

describe('facade 接线行为', () => {
  it('块类型转换：decideBlockConversion 产物经 applyBlockType 落效 + toggle 回原', () => {
    const { facade } = bootFromMarkdown('普通段落')
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({
      anchor: { blockKey: key, textOffset: 0 },
      focus: { blockKey: key, textOffset: 0 }
    })
    facade.applyBlockType(decideBlockConversion('paragraph', 'h2'))
    expect(facade.getBlockTypeInfo()?.kind).toBe('heading')
    expect(facade.getBlockTypeInfo()?.level).toBe(2)
    // 再点一次 H2 → 回段落
    facade.applyBlockType(decideBlockConversion('h2', 'h2'))
    expect(facade.getBlockTypeInfo()?.kind).toBe('paragraph')
  })

  it('列表转换与回显映射闭环', () => {
    const { facade } = bootFromMarkdown('列表项')
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({
      anchor: { blockKey: key, textOffset: 0 },
      focus: { blockKey: key, textOffset: 0 }
    })
    facade.applyBlockType(decideBlockConversion('paragraph', 'bullet'))
    const info = facade.getBlockTypeInfo()
    expect(mapBlockTypeInfo(info)).toBe('bullet')
  })

  it('行内公式插入（applyEquation 的 inline 通道原语）', () => {
    const { editor, facade } = boot([para('ab')])
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({
      anchor: { blockKey: key, textOffset: 1 },
      focus: { blockKey: key, textOffset: 1 }
    })
    editor.insertInlineContent(
      [{ type: 'inlineEquation', props: { latex: 'E=mc^2' } } as never],
      { updateSelection: true }
    )
    const eq = inlineJson(editor, 0).find((i) => i.type === 'inlineEquation')
    expect(eq?.props?.latex).toBe('E=mc^2')
  })

  it('undo/redo 状态驱动禁用态语义（canUndo/canRedo 翻转）', () => {
    const { facade } = boot([para('初始')])
    expect(facade.canUndo()).toBe(false)
    facade.insertMarkdownFragment('\n\n新增内容')
    expect(facade.canUndo()).toBe(true)
    facade.undo()
    expect(facade.canRedo()).toBe(true)
  })
})
