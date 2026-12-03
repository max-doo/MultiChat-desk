/**
 * MarkdownEditorFacade 行为实证测试 —— 门面每个方法的 schema 级验证。
 *
 * 覆盖（对照清单第三章消费方需求）：
 * - 文档结构遍历：walkBlocks / topLevelBlocks / getHeadingTree / getVisibleTextMap
 * - 选区服务：读写往返（文本中点/单元边界/lineBreak 两侧/零宽原子两侧/
 *   plain 代码块/表格单元格）、跨块选区文本提取、订阅
 * - 格式化：toggle 与状态回显、inlineCode 原子包裹/解包、块类型转换与回显、
 *   链接插入/查询/解除
 * - 历史：undo/redo/canUndo/canRedo
 * - 文档操作：insertMarkdownFragment 段中拆分/末尾兜底、deleteBlocks、
 *   insertBlocksAtCursor、readonly
 * - markdown 偏移映射：单独见 markdownOffsetMap.test.ts
 */

import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema, irBlocksToBnJson, type BnJsonBlock } from '../core/irBlockNote'
import { parseMarkdownToIr } from '../core/irParse'
import { enablePlugins } from '../harness/harnessDriver'
import { createMarkdownEditorFacade, type MarkdownEditorFacade } from './editorFacade'

const schema = createMarkdownBnSchema()

function boot(blocks: BnJsonBlock[]): { editor: BlockNoteEditor; facade: MarkdownEditorFacade } {
  const editor = BlockNoteEditor.create({ schema, initialContent: blocks as never }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return { editor, facade: createMarkdownEditorFacade(editor) }
}

/** 从 markdown 原文经 IR 管道构建（最贴近生产载入路径） */
function bootFromMarkdown(body: string): { editor: BlockNoteEditor; facade: MarkdownEditorFacade } {
  const parseResult = parseMarkdownToIr(body)
  const conversion = irBlocksToBnJson(parseResult.blocks)
  const initial = conversion.jsonBlocks.length > 0 ? conversion.jsonBlocks : [{ type: 'paragraph', content: [] }]
  return boot(initial)
}

function para(text: string): BnJsonBlock {
  return { type: 'paragraph', content: text ? [{ type: 'text', text, styles: {} }] : [] }
}

// —————————————————————————————— 文档结构遍历 ——————————————————————————————

describe('文档结构遍历', () => {
  it('walkBlocks: DFS 序含嵌套 listItem，key/depth/parentKey 正确', () => {
    const { facade } = boot([
      { type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: '标题', styles: {} }] } as never,
      {
        type: 'bulletListItem',
        content: [{ type: 'text', text: '父项', styles: {} }],
        children: [
          { type: 'bulletListItem', content: [{ type: 'text', text: '子项', styles: {} }], children: [] }
        ]
      } as never,
      para('末尾')
    ])
    const blocks = facade.walkBlocks()
    expect(blocks.length).toBe(4)
    expect(blocks[0].kind).toBe('heading')
    expect(blocks[0].level).toBe(1)
    expect(blocks[0].depth).toBe(0)
    expect(blocks[0].textHint).toBe('标题')
    expect(blocks[1].kind).toBe('listItem')
    expect(blocks[1].listType).toBe('bullet')
    expect(blocks[2].depth).toBe(1)
    expect(blocks[2].parentKey).toBe(blocks[1].key)
    expect(blocks[2].key.startsWith(`${blocks[1].key}>`)).toBe(true)
    expect(blocks[2].topLevelIndex).toBe(-1)
    expect(blocks[3].topLevelIndex).toBe(2)
    // 顶层 key 即原生 id（无重复场景）
    expect(blocks[0].key).toBe(blocks[0].nativeId)
  })

  it('topLevelBlocks: 只含顶层', () => {
    const { facade } = bootFromMarkdown('# H\n\n- a\n  - b\n\ntext')
    const top = facade.topLevelBlocks()
    expect(top.length).toBe(3)
    expect(top.every((b) => b.depth === 0)).toBe(true)
  })

  it('getHeadingTree: 多级标题 flat 提取 + walkIndex 单调', () => {
    const { facade } = bootFromMarkdown('# 一\n\n段落\n\n## 二\n\n### 三\n\n# 四')
    const tree = facade.getHeadingTree()
    expect(tree.map((h) => [h.level, h.text])).toEqual([
      [1, '一'],
      [2, '二'],
      [3, '三'],
      [1, '四']
    ])
    for (let i = 1; i < tree.length; i++) {
      expect(tree[i].walkIndex).toBeGreaterThan(tree[i - 1].walkIndex)
    }
  })

  it('getVisibleTextMap: 块间 \\n 连接，原子零宽，inlineCode/换行计入', () => {
    const { facade } = boot([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'a', styles: {} },
          { type: 'lineBreak', props: { style: 'soft' } },
          { type: 'footnoteRef', props: { footnoteId: 'n1' } },
          { type: 'inlineCode', props: {}, content: 'xy' },
          { type: 'wikiLink', props: { target: 't' } },
          { type: 'text', text: 'b', styles: {} }
        ]
      } as never,
      para('第二块')
    ])
    const map = facade.getVisibleTextMap()
    // 第一块可见文本：'a' + '\n' + 'xy' + 'b'（footnoteRef/wikiLink 零宽）
    expect(map.blocks[0].length).toBe(1 + 1 + 2 + 1)
    expect(map.text).toBe('a\nxyb\n第二块')
    expect(map.blocks[1].start).toBe(map.blocks[0].start + map.blocks[0].length + 1)
  })

  it('getBlockInlines: 返回 IR 行内序列（脚注扫描口径）', () => {
    const { facade } = bootFromMarkdown('文本[^a]与[[target]]混排')
    const top = facade.topLevelBlocks()
    const inlines = facade.getBlockInlines(top[0].key)
    expect(inlines).not.toBeNull()
    const kinds = (inlines ?? []).map((i) => i.kind)
    expect(kinds).toContain('footnoteRef')
    expect(kinds).toContain('wikiLink')
  })
})

// —————————————————————————————— 选区服务 ——————————————————————————————

describe('选区读写往返', () => {
  it('文本中点：setSelection → getSelection 游标一致', () => {
    const { facade } = boot([para('hello world')])
    const key = facade.topLevelBlocks()[0].key
    const cursor = { blockKey: key, textOffset: 4 }
    expect(facade.setSelection({ anchor: cursor, focus: cursor })).toBe(true)
    const sel = facade.getSelection()
    expect(sel).not.toBeNull()
    expect(sel?.anchor).toEqual(cursor)
    expect(sel?.focus).toEqual(cursor)
    expect(sel?.empty).toBe(true)
  })

  it('块内区间选择：文本提取正确', () => {
    const { facade } = boot([para('hello world')])
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({ anchor: { blockKey: key, textOffset: 0 }, focus: { blockKey: key, textOffset: 5 } })
    const sel = facade.getSelection()
    expect(sel?.text).toBe('hello')
    expect(sel?.empty).toBe(false)
    expect(facade.getSelectedText()).toBe('hello')
  })

  it('lineBreak 两侧往返：before/after 位置映射单调不回退', () => {
    const { facade } = boot([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'ab', styles: {} },
          { type: 'lineBreak', props: { style: 'soft' } },
          { type: 'text', text: 'cd', styles: {} }
        ]
      } as never
    ])
    const key = facade.topLevelBlocks()[0].key
    // 可见文本 'ab\ncd'（长度 5）；逐位往返
    for (const offset of [0, 1, 2, 3, 4, 5]) {
      const cursor = { blockKey: key, textOffset: offset }
      expect(facade.setSelection({ anchor: cursor, focus: cursor })).toBe(true)
      const sel = facade.getSelection()
      expect(sel?.anchor.textOffset).toBe(offset)
    }
    // 区间 [2,3) 即换行本身
    facade.setSelection({ anchor: { blockKey: key, textOffset: 2 }, focus: { blockKey: key, textOffset: 3 } })
    expect(facade.getSelection()?.text).toBe('\n')
    // 区间 [1,4) = 'b\nc'
    facade.setSelection({ anchor: { blockKey: key, textOffset: 1 }, focus: { blockKey: key, textOffset: 4 } })
    expect(facade.getSelection()?.text).toBe('b\nc')
  })

  it('零宽原子两侧往返：原子不占可见偏移', () => {
    const { facade } = boot([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'ab', styles: {} },
          { type: 'footnoteRef', props: { footnoteId: 'n1' } },
          { type: 'text', text: 'cd', styles: {} }
        ]
      } as never
    ])
    const key = facade.topLevelBlocks()[0].key
    for (const offset of [0, 1, 2, 3, 4]) {
      const cursor = { blockKey: key, textOffset: offset }
      expect(facade.setSelection({ anchor: cursor, focus: cursor })).toBe(true)
      const sel = facade.getSelection()
      expect(sel?.anchor.textOffset).toBe(offset)
    }
    // 可见文本整体 'abcd'
    facade.setSelection({ anchor: { blockKey: key, textOffset: 0 }, focus: { blockKey: key, textOffset: 4 } })
    expect(facade.getSelection()?.text).toBe('abcd')
  })

  it('plain 代码块内容坐标（含 \\n 字符）往返', () => {
    const { facade } = boot([{ type: 'codeBlock', props: { language: 'ts' }, content: 'line1\nline2' } as never])
    const key = facade.topLevelBlocks()[0].key
    expect(facade.topLevelBlocks()[0].textHint).toBe('line1\nline2')
    for (const offset of [0, 5, 6, 11]) {
      const cursor = { blockKey: key, textOffset: offset }
      expect(facade.setSelection({ anchor: cursor, focus: cursor })).toBe(true)
      const sel = facade.getSelection()
      expect(sel?.anchor.textOffset).toBe(offset)
    }
    facade.setSelection({ anchor: { blockKey: key, textOffset: 0 }, focus: { blockKey: key, textOffset: 11 } })
    expect(facade.getSelection()?.text).toBe('line1\nline2')
  })

  it('表格单元格坐标往返', () => {
    const { facade } = boot([
      {
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [
            { cells: [[{ type: 'text', text: 'AA', styles: {} }], [{ type: 'text', text: 'BB', styles: {} }]] },
            { cells: [[{ type: 'text', text: 'CC', styles: {} }], [{ type: 'text', text: 'DD', styles: {} }]] }
          ]
        }
      } as never
    ])
    const key = facade.topLevelBlocks()[0].key
    expect(facade.topLevelBlocks()[0].kind).toBe('table')
    expect(facade.topLevelBlocks()[0].textHint).toBe('AABBCCDD')
    const cursor = { blockKey: key, textOffset: 3 } // 第二个 'B' 之后
    expect(facade.setSelection({ anchor: cursor, focus: cursor })).toBe(true)
    const sel = facade.getSelection()
    expect(sel?.anchor.blockKey).toBe(key)
    expect(sel?.anchor.textOffset).toBe(3)
  })

  it('跨块选区：文本以 \\n 连接，blockKeys 覆盖两块', () => {
    const { facade } = boot([para('AAA'), para('BBB')])
    const keys = facade.topLevelBlocks().map((b) => b.key)
    facade.setSelection({
      anchor: { blockKey: keys[0], textOffset: 1 },
      focus: { blockKey: keys[1], textOffset: 2 }
    })
    const sel = facade.getSelection()
    expect(sel?.text).toBe('AA\nBB')
    expect(sel?.blockKeys).toEqual(keys)
  })

  it('getTextInRange 不依赖当前选区', () => {
    const { facade } = boot([para('hello world')])
    const key = facade.topLevelBlocks()[0].key
    const text = facade.getTextInRange({
      anchor: { blockKey: key, textOffset: 6 },
      focus: { blockKey: key, textOffset: 11 }
    })
    expect(text).toBe('world')
  })

  it('嵌套 listItem 子块：路径 key 的选区读写往返', () => {
    const { facade } = boot([
      {
        type: 'bulletListItem',
        content: [{ type: 'text', text: '父项', styles: {} }],
        children: [
          { type: 'bulletListItem', content: [{ type: 'text', text: '子项内容', styles: {} }], children: [] }
        ]
      } as never
    ])
    const blocks = facade.walkBlocks()
    const nested = blocks.find((b) => b.depth === 1)
    expect(nested).toBeDefined()
    const cursor = { blockKey: nested?.key ?? '', textOffset: 2 }
    expect(facade.setSelection({ anchor: cursor, focus: cursor })).toBe(true)
    const sel = facade.getSelection()
    expect(sel?.anchor.blockKey).toBe(nested?.key)
    expect(sel?.anchor.textOffset).toBe(2)
    // 嵌套块内区间提取
    facade.setSelection({ anchor: { blockKey: nested?.key ?? '', textOffset: 0 }, focus: { blockKey: nested?.key ?? '', textOffset: 4 } })
    expect(facade.getSelection()?.text).toBe('子项内容')
  })

  it('footnoteDef 自定义 inline 块：选区读写往返', () => {
    const { facade } = bootFromMarkdown('[^n1]: 脚注内容文本')
    const blocks = facade.walkBlocks()
    const def = blocks.find((b) => b.kind === 'footnoteDef')
    expect(def).toBeDefined()
    expect(def?.textHint).toBe('脚注内容文本')
    const cursor = { blockKey: def?.key ?? '', textOffset: 3 }
    expect(facade.setSelection({ anchor: cursor, focus: cursor })).toBe(true)
    const sel = facade.getSelection()
    expect(sel?.anchor.blockKey).toBe(def?.key)
    expect(sel?.anchor.textOffset).toBe(3)
  })

  it('equationBlock plain 内容：latex 文本坐标往返', () => {
    const { facade } = boot([{ type: 'equationBlock', content: 'x^2+y^2' } as never])
    const key = facade.topLevelBlocks()[0].key
    expect(facade.topLevelBlocks()[0].kind).toBe('equationBlock')
    expect(facade.topLevelBlocks()[0].textHint).toBe('x^2+y^2')
    const cursor = { blockKey: key, textOffset: 3 }
    expect(facade.setSelection({ anchor: cursor, focus: cursor })).toBe(true)
    expect(facade.getSelection()?.anchor.textOffset).toBe(3)
  })

  it('onSelectionChange 订阅收到回调且可退订', () => {
    const { facade } = boot([para('abc')])
    const key = facade.topLevelBlocks()[0].key
    let calls = 0
    const unsub = facade.onSelectionChange(() => {
      calls += 1
    })
    const cursor = { blockKey: key, textOffset: 1 }
    facade.setSelection({ anchor: cursor, focus: cursor })
    expect(calls).toBeGreaterThan(0)
    const before = calls
    unsub()
    facade.setSelection({ anchor: { blockKey: key, textOffset: 2 }, focus: { blockKey: key, textOffset: 2 } })
    expect(calls).toBe(before)
  })
})

// —————————————————————————————— 格式化 ——————————————————————————————

describe('格式化命令', () => {
  function selectAll(facade: MarkdownEditorFacade): void {
    const key = facade.topLevelBlocks()[0].key
    const len = facade.topLevelBlocks()[0].textLength
    facade.setSelection({ anchor: { blockKey: key, textOffset: 0 }, focus: { blockKey: key, textOffset: len } })
  }

  it('bold/italic/underline/strike/highlight toggle 与状态回显', () => {
    const { facade } = boot([para('hello')])
    for (const mark of ['bold', 'italic', 'underline', 'strike', 'highlight'] as const) {
      selectAll(facade)
      expect(facade.getInlineFormatState()[mark]).toBe(false)
      facade.toggleInlineFormat(mark)
      selectAll(facade)
      expect(facade.getInlineFormatState()[mark]).toBe(true)
      facade.toggleInlineFormat(mark)
      selectAll(facade)
      expect(facade.getInlineFormatState()[mark]).toBe(false)
    }
  })

  it('inlineCode 原子：包裹选区 → 状态命中 → 解包还原文本', () => {
    const { facade, editor } = boot([para('hello')])
    selectAll(facade)
    expect(facade.getInlineFormatState().code).toBe(false)
    facade.toggleInlineFormat('code')
    // 包裹后：inlineCode 原子存在且含原文
    const json = JSON.stringify(editor.document[0])
    expect(json).toContain('inlineCode')
    expect(json).toContain('hello')
    // 光标紧贴原子（更新选区到原子内部/边界）
    selectAll(facade)
    expect(facade.getInlineFormatState().code).toBe(true)
    // 解包
    facade.toggleInlineFormat('code')
    const after = JSON.stringify(editor.document[0])
    expect(after).not.toContain('inlineCode')
    expect(after).toContain('hello')
  })

  it('inlineCode 原子：跨块多行选区逐段包裹保留换行结构（2026-12-03 用户裁定）', () => {
    const { facade, editor } = boot([para('first row'), para('second row')])
    const blocks = facade.topLevelBlocks()
    facade.setSelection({
      anchor: { blockKey: blocks[0].key, textOffset: 0 },
      focus: { blockKey: blocks[1].key, textOffset: blocks[1].textLength }
    })
    facade.toggleInlineFormat('code')
    const docJson = JSON.stringify(editor.document)
    // 每段一个独立 inlineCode 原子，换行结构（两个块）原样保留
    expect((docJson.match(/inlineCode/g) ?? []).length).toBe(2)
    expect(docJson).toContain('first row')
    expect(docJson).toContain('second row')
    expect(editor.document.length).toBe(2)
    // 单次 undo 完整还原（同一事务）
    expect(facade.undo()).toBe(true)
    const restored = JSON.stringify(editor.document)
    expect(restored).not.toContain('inlineCode')
    expect(editor.document.length).toBe(2)
  })

  it('inlineCode 原子：含软换行选区逐行段包裹，lineBreak 原子不被吞掉', () => {
    const { facade, editor } = boot([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'soft one', styles: {} },
          { type: 'lineBreak', props: {} },
          { type: 'text', text: 'soft two', styles: {} }
        ]
      } as never
    ])
    const key = facade.topLevelBlocks()[0].key
    const len = facade.topLevelBlocks()[0].textLength
    facade.setSelection({ anchor: { blockKey: key, textOffset: 0 }, focus: { blockKey: key, textOffset: len } })
    facade.toggleInlineFormat('code')
    const blockJson = JSON.stringify(editor.document[0])
    expect((blockJson.match(/inlineCode/g) ?? []).length).toBe(2)
    expect(blockJson).toContain('lineBreak')
    // 解包：覆盖两个原子的选区一次性全部解包
    facade.setSelection({ anchor: { blockKey: key, textOffset: 0 }, focus: { blockKey: key, textOffset: len } })
    facade.toggleInlineFormat('code')
    const restored = JSON.stringify(editor.document[0])
    expect(restored).not.toContain('inlineCode')
    expect(restored).toContain('lineBreak')
    expect(restored).toContain('soft one')
    expect(restored).toContain('soft two')
  })

  it('getBlockTypeInfo 回显 heading/level/listType/quote', () => {
    const { facade } = bootFromMarkdown('## 标题\n\n- 列表\n\n> 引用')
    const blocks = facade.topLevelBlocks()
    for (const [index, kind, extra] of [
      [0, 'heading', { level: 2 }],
      [1, 'listItem', { listType: 'bullet' }],
      [2, 'quote', {}]
    ] as const) {
      const key = blocks[index].key
      facade.setSelection({ anchor: { blockKey: key, textOffset: 0 }, focus: { blockKey: key, textOffset: 0 } })
      const info = facade.getBlockTypeInfo()
      expect(info?.kind).toBe(kind)
      if ('level' in extra) expect(info?.level).toBe(extra.level)
      if ('listType' in extra) expect(info?.listType).toBe(extra.listType)
    }
  })

  it('applyBlockType: paragraph → heading 保留文本，可回转', () => {
    const { facade } = boot([para('hello')])
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({ anchor: { blockKey: key, textOffset: 0 }, focus: { blockKey: key, textOffset: 0 } })
    facade.applyBlockType({ kind: 'heading', level: 3 })
    expect(facade.topLevelBlocks()[0].kind).toBe('heading')
    expect(facade.topLevelBlocks()[0].level).toBe(3)
    expect(facade.topLevelBlocks()[0].textHint).toBe('hello')
    facade.applyBlockType({ kind: 'paragraph' })
    expect(facade.topLevelBlocks()[0].kind).toBe('paragraph')
    facade.applyBlockType({ kind: 'listItem', listType: 'check' })
    expect(facade.topLevelBlocks()[0].kind).toBe('listItem')
    expect(facade.topLevelBlocks()[0].listType).toBe('check')
    facade.applyBlockType({ kind: 'quote' })
    expect(facade.topLevelBlocks()[0].kind).toBe('quote')
  })

  it('setTextAlignment 写入并可回读', () => {
    const { facade, editor } = boot([para('hello')])
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({ anchor: { blockKey: key, textOffset: 0 }, focus: { blockKey: key, textOffset: 0 } })
    facade.setTextAlignment('center')
    const props = (editor.document[0] as unknown as { props: Record<string, unknown> }).props
    expect(props.textAlignment).toBe('center')
    expect(facade.getBlockTypeInfo()?.textAlignment).toBe('center')
  })

  it('链接：insertLink 替换选区 → getActiveLink 命中 → removeLink 还原文本', () => {
    const { facade } = boot([para('click here')])
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({ anchor: { blockKey: key, textOffset: 0 }, focus: { blockKey: key, textOffset: 5 } })
    facade.insertLink('https://example.com')
    // 光标移入链接范围查询
    facade.setSelection({ anchor: { blockKey: key, textOffset: 2 }, focus: { blockKey: key, textOffset: 2 } })
    const link = facade.getActiveLink()
    expect(link).not.toBeNull()
    expect(link?.url).toBe('https://example.com')
    expect(link?.text).toBe('click')
    facade.removeLink()
    expect(facade.getActiveLink()).toBeNull()
    expect(facade.topLevelBlocks()[0].textHint).toBe('click here')
  })

  it('insertLink 空选区时用 url 作显示文本', () => {
    const { facade } = boot([para('x')])
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({ anchor: { blockKey: key, textOffset: 1 }, focus: { blockKey: key, textOffset: 1 } })
    facade.insertLink('https://a.com')
    const link = facade.getActiveLink()
    expect(link?.url).toBe('https://a.com')
    expect(link?.text).toBe('https://a.com')
  })
})

// —————————————————————————————— 历史 ——————————————————————————————

describe('历史', () => {
  it('undo/redo/canUndo/canRedo 全链路', () => {
    const { facade } = boot([para('first')])
    expect(facade.canUndo()).toBe(false)
    facade.insertBlocksAtCursor([{ kind: 'paragraph', text: 'second' }])
    expect(facade.canUndo()).toBe(true)
    expect(facade.undo()).toBe(true)
    expect(facade.canRedo()).toBe(true)
    expect(facade.redo()).toBe(true)
  })
})

// —————————————————————————————— 文档操作 ——————————————————————————————

describe('文档操作', () => {
  it('insertMarkdownFragment：段中拆分段落插入多块（AI 插入原语）', () => {
    const { facade } = boot([para('abcdef')])
    const key = facade.topLevelBlocks()[0].key
    const inserted = facade.insertMarkdownFragment('## 新标题\n\n新段落', { blockKey: key, textOffset: 3 })
    expect(inserted.length).toBe(2)
    const types = facade.topLevelBlocks().map((b) => b.kind)
    expect(types).toEqual(['paragraph', 'heading', 'paragraph', 'paragraph'])
    const texts = facade.topLevelBlocks().map((b) => b.textHint)
    expect(texts[0]).toBe('abc')
    expect(texts[1]).toBe('新标题')
    expect(texts[2]).toBe('新段落')
    expect(texts[3]).toBe('def')
  })

  it('insertMarkdownFragment：无锚点用当前选区位置', () => {
    const { facade } = boot([para('abcdef')])
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({ anchor: { blockKey: key, textOffset: 6 }, focus: { blockKey: key, textOffset: 6 } })
    const inserted = facade.insertMarkdownFragment('插入内容')
    expect(inserted.length).toBe(1)
    const texts = facade.topLevelBlocks().map((b) => b.textHint)
    expect(texts).toContain('插入内容')
  })

  it('insertBlocksAtCursor：table/hr/equationBlock/image/footnoteDef', () => {
    const { editor, facade } = boot([para('ab')])
    const key = facade.topLevelBlocks()[0].key
    facade.setSelection({ anchor: { blockKey: key, textOffset: 2 }, focus: { blockKey: key, textOffset: 2 } })
    facade.insertBlocksAtCursor([
      { kind: 'hr' },
      { kind: 'table', rows: 2, cols: 3 },
      { kind: 'equationBlock', latex: 'x^2' },
      { kind: 'image', src: 'p.png', alt: 'a' },
      { kind: 'footnoteDef', footnoteId: 'n1' }
    ])
    const kinds = facade.topLevelBlocks().map((b) => b.kind)
    expect(kinds).toContain('hr')
    expect(kinds).toContain('table')
    expect(kinds).toContain('equationBlock')
    expect(kinds).toContain('image')
    expect(kinds).toContain('footnoteDef')

    const hr = (editor.document as unknown as Array<{ type: string; props?: { marker?: string } }>)
      .find((block) => block.type === 'hr')
    expect(hr?.props?.marker).toBe('---')
  })

  it('deleteBlocks：删除指定块，其余不动', () => {
    const { facade } = boot([para('keep1'), para('drop'), para('keep2')])
    const keys = facade.topLevelBlocks().map((b) => b.key)
    facade.deleteBlocks([keys[1]])
    const texts = facade.topLevelBlocks().map((b) => b.textHint)
    expect(texts).toEqual(['keep1', 'keep2'])
  })

  it('readonly 切换不影响程序化读取', () => {
    const { facade } = boot([para('x')])
    expect(facade.isReadonly()).toBe(false)
    facade.setReadonly(true)
    expect(facade.isReadonly()).toBe(true)
    expect(facade.walkBlocks().length).toBe(1)
    facade.setReadonly(false)
    expect(facade.isReadonly()).toBe(false)
  })

  it('focus/blur headless 不抛异常', () => {
    const { facade } = boot([para('x')])
    expect(() => facade.focus()).not.toThrow()
    expect(() => facade.blur()).not.toThrow()
  })

  it('revealBlock headless 返回 false（无 DOM）', () => {
    const { facade } = boot([para('x')])
    const key = facade.topLevelBlocks()[0].key
    expect(facade.revealBlock(key)).toBe(false)
  })
})

// —————————————————————————————— revealMarkdownRange（含 offsetMap 集成） ——————————————————————————————

describe('revealMarkdownRange', () => {
  it('markdown 偏移 → 编辑器选区：普通段落', () => {
    const md = 'hello world foo'
    const { facade } = bootFromMarkdown(md)
    const start = md.indexOf('world')
    const applied = facade.revealMarkdownRange(start, start + 5, md)
    expect(applied).toBe(true)
    expect(facade.getSelection()?.text).toBe('world')
  })

  it('markdown 偏移 → 编辑器选区：跨块区间', () => {
    const md = '第一块 AAA\n\n第二块 BBB'
    const { facade } = bootFromMarkdown(md)
    const start = md.indexOf('AAA') + 1
    const end = md.indexOf('BBB') + 2
    const applied = facade.revealMarkdownRange(start, end, md)
    expect(applied).toBe(true)
    const sel = facade.getSelection()
    expect(sel?.text).toBe('AA\n第二块 BB')
  })
})

// —————————————————————————————— 多行代码块合并转换 ——————————————————————————————

describe('多块选区合并转代码块', () => {
  function selectAcrossBlocks(editor: BlockNoteEditor): void {
    const doc = editor.document as Array<{ id: string }>
    editor.setSelection(doc[0] as never, doc[doc.length - 1] as never)
  }

  it('多段落选区 → 单个代码块，行间 \n 保留', () => {
    const { editor, facade } = boot([para('第一行'), para('第二行'), para('第三行')])
    selectAcrossBlocks(editor)
    facade.applyBlockType({ kind: 'codeBlock' })
    const after = editor.document as Array<{ type: string; content?: unknown }>
    expect(after.length).toBe(1)
    expect(after[0].type).toBe('codeBlock')
    const content = after[0].content
    const text =
      typeof content === 'string'
        ? content
        : (content as Array<{ type: string; text?: string }>)
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('')
    expect(text).toBe('第一行\n第二行\n第三行')
  })

  it('合并转换是单次 undo 步骤', () => {
    const { editor, facade } = boot([para('甲'), para('乙')])
    selectAcrossBlocks(editor)
    facade.applyBlockType({ kind: 'codeBlock' })
    expect((editor.document as Array<{ type: string }>).length).toBe(1)
    editor.undo()
    const restored = editor.document as Array<{ type: string }>
    expect(restored.length).toBe(2)
    expect(restored[0].type).toBe('paragraph')
    expect(restored[1].type).toBe('paragraph')
  })

  it('含 lineBreak 的段落合并时软换行保留', () => {
    const { editor, facade } = boot([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '甲上', styles: {} },
          { type: 'lineBreak', props: {} },
          { type: 'text', text: '甲下', styles: {} }
        ]
      } as never,
      para('乙')
    ])
    selectAcrossBlocks(editor)
    facade.applyBlockType({ kind: 'codeBlock' })
    const after = editor.document as Array<{ type: string; content?: unknown }>
    const content = after[0].content
    const text =
      typeof content === 'string'
        ? content
        : (content as Array<{ type: string; text?: string }>)
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('')
    expect(text).toBe('甲上\n甲下\n乙')
  })

  it('单块选区转代码块同样搬运换行', () => {
    const { editor, facade } = boot([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '甲上', styles: {} },
          { type: 'lineBreak', props: {} },
          { type: 'text', text: '甲下', styles: {} }
        ]
      } as never
    ])
    const doc = editor.document as Array<{ id: string }>
    editor.setTextCursorPosition(doc[0] as never, 'start')
    facade.applyBlockType({ kind: 'codeBlock' })
    const after = editor.document as Array<{ type: string; content?: unknown }>
    expect(after[0].type).toBe('codeBlock')
    const content = after[0].content
    const text =
      typeof content === 'string'
        ? content
        : (content as Array<{ type: string; text?: string }>)
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('')
    expect(text).toBe('甲上\n甲下')
  })
})
