/**
 * gitGutterMapping 纯逻辑实证——gutter 行区间换算与 diff 标记聚合。
 * 标记语义：modified 优先 / added / deleted 锚定首个 startLine >= lineNo 的块 / 叠加展示。
 */
import { describe, it, expect } from 'vitest'
import {
  bodyLineAtOffset,
  buildTopLevelLineSpans,
  computeBodyLineStarts,
  computeGutterBars,
  findFirstSpanAtOrAfter,
  type TopLevelLineSpan
} from './gitGutterMapping'

describe('computeBodyLineStarts / bodyLineAtOffset', () => {
  it('LF 文档行起点与偏移换算', () => {
    const body = 'abc\nde\nf'
    const starts = computeBodyLineStarts(body)
    expect(starts).toEqual([0, 4, 7])
    expect(bodyLineAtOffset(starts, 0)).toBe(0)
    expect(bodyLineAtOffset(starts, 3)).toBe(0)
    expect(bodyLineAtOffset(starts, 4)).toBe(1)
    expect(bodyLineAtOffset(starts, 6)).toBe(1)
    expect(bodyLineAtOffset(starts, 7)).toBe(2)
  })

  it('CRLF 文档：\\r 属前行，\\n 后才是新行', () => {
    const body = 'ab\r\ncd'
    const starts = computeBodyLineStarts(body)
    expect(starts).toEqual([0, 4])
    expect(bodyLineAtOffset(starts, 2)).toBe(0) // \r
    expect(bodyLineAtOffset(starts, 3)).toBe(0) // \n
    expect(bodyLineAtOffset(starts, 4)).toBe(1)
  })

  it('尾随空行（末尾换行后无内容）', () => {
    const body = 'a\n'
    const starts = computeBodyLineStarts(body)
    expect(starts).toEqual([0, 2])
    expect(bodyLineAtOffset(starts, 1)).toBe(0)
    expect(bodyLineAtOffset(starts, 2)).toBe(1)
  })
})

describe('buildTopLevelLineSpans', () => {
  const topLevelIndexByKey = new Map([
    ['b1', 0],
    ['b2', 1],
    ['b3', 2]
  ])

  it('基本换算：完整文件坐标 → body 行区间（含 frontmatter 偏移扣除）', () => {
    // frontmatter 占 10 字节，body = 'aaa\nbbb\nccc'
    const bodyStart = 10
    const lineStarts = computeBodyLineStarts('aaa\nbbb\nccc')
    const spans = [
      { key: 'b1', mdStart: 10, mdEnd: 13 }, // 'aaa' → 行 0
      { key: 'b2', mdStart: 14, mdEnd: 17 } // 'bbb' → 行 1
    ]
    const out = buildTopLevelLineSpans({ spans, lineStarts, bodyStart, topLevelIndexByKey })
    expect(out).toEqual([
      { key: 'b1', startLine: 0, endLine: 0, topLevelIndex: 0 },
      { key: 'b2', startLine: 1, endLine: 1, topLevelIndex: 1 }
    ])
  })

  it('嵌套子块 span 并入顶层祖先（list/quote 整棵一个标记位）', () => {
    const bodyStart = 0
    const lineStarts = computeBodyLineStarts('l0\nl1\nl2\nl3')
    // b1 顶层行 0，其嵌套子块 key 'b1>child' 覆盖行 1-2
    const spans = [
      { key: 'b1', mdStart: 0, mdEnd: 2 },
      { key: 'b1>child', mdStart: 3, mdEnd: 8 },
      { key: 'b2', mdStart: 9, mdEnd: 11 }
    ]
    const out = buildTopLevelLineSpans({ spans, lineStarts, bodyStart, topLevelIndexByKey })
    expect(out.length).toBe(2)
    expect(out[0]).toEqual({ key: 'b1', startLine: 0, endLine: 2, topLevelIndex: 0 })
    expect(out[1]).toEqual({ key: 'b2', startLine: 3, endLine: 3, topLevelIndex: 1 })
  })

  it('pendingInsert/未注册顶层 key 被排除；空 span 跳过', () => {
    const bodyStart = 0
    const lineStarts = computeBodyLineStarts('a\nb')
    const spans = [
      { key: 'unknownBlock', mdStart: 0, mdEnd: 1 },
      { key: 'b1', mdStart: 2, mdEnd: 2 }, // 空 span
      { key: 'b2', mdStart: 2, mdEnd: 3 }
    ]
    const out = buildTopLevelLineSpans({ spans, lineStarts, bodyStart, topLevelIndexByKey })
    expect(out.length).toBe(1)
    expect(out[0].key).toBe('b2')
  })

  it('mdEnd 半开区间：含尾随换行不吞下一行', () => {
    const bodyStart = 0
    const lineStarts = computeBodyLineStarts('aa\nbb')
    // span 覆盖 'aa\n'（mdEnd=3 指向 \n 之后）
    const spans = [{ key: 'b1', mdStart: 0, mdEnd: 3 }]
    const out = buildTopLevelLineSpans({ spans, lineStarts, bodyStart, topLevelIndexByKey })
    expect(out[0].endLine).toBe(0)
  })
})

describe('computeGutterBars', () => {
  const spans: TopLevelLineSpan[] = [
    { key: 'b1', startLine: 0, endLine: 1, topLevelIndex: 0 },
    { key: 'b2', startLine: 3, endLine: 4, topLevelIndex: 1 },
    { key: 'b3', startLine: 6, endLine: 6, topLevelIndex: 2 }
  ]

  it('modified 优先于 added', () => {
    const diff = {
      lineMarks: ['added', 'modified', undefined, undefined, undefined, undefined, undefined] as Array<'added' | 'modified' | undefined>,
      deletedAfter: new Map<number, number>()
    }
    const bars = computeGutterBars(spans, diff)
    expect(bars).toEqual([{ keys: ['b1'], kind: 'modified' }])
  })

  it('纯 added 命中区间', () => {
    const diff = {
      lineMarks: [undefined, undefined, undefined, 'added', undefined, undefined, undefined] as Array<'added' | 'modified' | undefined>,
      deletedAfter: new Map<number, number>()
    }
    const bars = computeGutterBars(spans, diff)
    expect(bars).toEqual([{ keys: ['b2'], kind: 'added' }])
  })

  it('纯删除锚定首个 startLine >= lineNo 的块', () => {
    const diff = {
      lineMarks: [] as Array<'added' | 'modified' | undefined>,
      deletedAfter: new Map([[2, 1]]) // 行 2 之后有删除 → b2(startLine 3)
    }
    const bars = computeGutterBars(spans, diff)
    expect(bars).toEqual([{ keys: ['b2'], kind: 'deleted' }])
  })

  it('删除锚在文档末尾之后：无承载块则丢弃', () => {
    const diff = {
      lineMarks: [] as Array<'added' | 'modified' | undefined>,
      deletedAfter: new Map([[99, 1]])
    }
    const bars = computeGutterBars(spans, diff)
    expect(bars).toEqual([])
  })

  it('叠加：块同时有 modified 与 deleted → 两条 bar', () => {
    const diff = {
      lineMarks: [undefined, undefined, undefined, 'modified', undefined, undefined, undefined] as Array<'added' | 'modified' | undefined>,
      deletedAfter: new Map([[2, 1]])
    }
    const bars = computeGutterBars(spans, diff)
    expect(bars).toContainEqual({ keys: ['b2'], kind: 'modified' })
    expect(bars).toContainEqual({ keys: ['b2'], kind: 'deleted' })
    expect(bars.length).toBe(2)
  })

  it('lineMarks 短于区间时按长度截断不越界', () => {
    const diff = {
      lineMarks: ['added'] as Array<'added' | 'modified' | undefined>,
      deletedAfter: new Map<number, number>()
    }
    const bars = computeGutterBars(spans, diff)
    expect(bars).toEqual([{ keys: ['b1'], kind: 'added' }])
  })

  it('连续变更块合并为一个区域（间隔空行可桥接）', () => {
    // b1 行 0-1，行 2 为空行，b2 行 3-4：两行区间均 added，间隔空行桥接 → 一个区域
    const diff = {
      lineMarks: ['added', 'added', undefined, 'added', 'added', undefined, undefined] as Array<'added' | 'modified' | undefined>,
      deletedAfter: new Map<number, number>(),
      blankLines: new Set([2, 5])
    }
    const bars = computeGutterBars(spans, diff)
    expect(bars).toEqual([{ keys: ['b1', 'b2'], kind: 'added' }])
  })

  it('间隔行含未变更内容行时不合并', () => {
    // 行 2 是未变更的非空行（无 blankLines）→ b1 与 b2 各自独立成区
    const diff = {
      lineMarks: ['added', 'added', undefined, 'added', 'added', undefined, undefined] as Array<'added' | 'modified' | undefined>,
      deletedAfter: new Map<number, number>()
    }
    const bars = computeGutterBars(spans, diff)
    expect(bars).toEqual([
      { keys: ['b1'], kind: 'added' },
      { keys: ['b2'], kind: 'added' }
    ])
  })

  it('间隔行本身是变更行时合并，区域内 modified 优先', () => {
    // b1 added（行 0-1）、b2 modified（行 3-4），间隔行 2 为 added → 合并且整体 modified
    const diff = {
      lineMarks: ['added', 'added', 'added', 'modified', 'added', undefined, undefined] as Array<'added' | 'modified' | undefined>,
      deletedAfter: new Map<number, number>()
    }
    const bars = computeGutterBars(spans, diff)
    expect(bars).toEqual([{ keys: ['b1', 'b2'], kind: 'modified' }])
  })

  it('未命中块隔断：两段变更各自成区', () => {
    // b1、b3 命中，b2 完全未变更 → 两个独立区域
    const diff = {
      lineMarks: ['added', 'added', undefined, undefined, undefined, undefined, 'added'] as Array<'added' | 'modified' | undefined>,
      deletedAfter: new Map<number, number>()
    }
    const bars = computeGutterBars(spans, diff)
    expect(bars).toEqual([
      { keys: ['b1'], kind: 'added' },
      { keys: ['b3'], kind: 'added' }
    ])
  })
})

describe('findFirstSpanAtOrAfter', () => {
  it('二分定位正确', () => {
    const spans: TopLevelLineSpan[] = [
      { key: 'a', startLine: 0, endLine: 0, topLevelIndex: 0 },
      { key: 'b', startLine: 5, endLine: 5, topLevelIndex: 1 },
      { key: 'c', startLine: 9, endLine: 9, topLevelIndex: 2 }
    ]
    expect(findFirstSpanAtOrAfter(spans, 0)).toBe(0)
    expect(findFirstSpanAtOrAfter(spans, 1)).toBe(1)
    expect(findFirstSpanAtOrAfter(spans, 5)).toBe(1)
    expect(findFirstSpanAtOrAfter(spans, 6)).toBe(2)
    expect(findFirstSpanAtOrAfter(spans, 10)).toBe(-1)
  })
})
// —————————————————————————————— 端到端：真实 facade spans → 行区间 ——————————————————————————————

describe('端到端：facade getBlockMarkdownSpans → buildTopLevelLineSpans', () => {
  it('真实文档：标题/段落/嵌套列表的行区间与源码行号一致', async () => {
    const { BlockNoteEditor } = await import('@blocknote/core')
    const { createMarkdownBnSchema, irBlocksToBnJson } = await import('../core/irBlockNote')
    const { parseMarkdownToIr } = await import('../core/irParse')
    const { enablePlugins } = await import('../harness/harnessDriver')
    const { createMarkdownEditorFacade } = await import('../api/editorFacade')
    const { extractMarkdownEnvelope } = await import('../core/envelope')

    const md = '# 标题\n\n首段\n\n- 父项\n  - 子项\n\n末段'
    const parseResult = parseMarkdownToIr(md)
    const conversion = irBlocksToBnJson(parseResult.blocks)
    const initial = conversion.jsonBlocks.length > 0 ? conversion.jsonBlocks : [{ type: 'paragraph', content: [] }]
    const schema = createMarkdownBnSchema()
    const editor = BlockNoteEditor.create({ schema, initialContent: initial as never }) as never as import('@blocknote/core').BlockNoteEditor
    enablePlugins(editor)
    const facade = createMarkdownEditorFacade(editor, { getMarkdownSource: () => md })

    const spans = facade.getBlockMarkdownSpans()
    expect(spans).not.toBeNull()

    const envelope = extractMarkdownEnvelope(md)
    const bodyStart = envelope.bom.length + (envelope.frontmatter?.length ?? 0)
    const lineStarts = computeBodyLineStarts(envelope.body)

    const topLevelIndexByKey = new Map<string, number>()
    for (const block of facade.topLevelBlocks()) {
      if (block.kind === 'pendingInsert') continue
      topLevelIndexByKey.set(block.key, block.topLevelIndex)
    }
    const lineSpans = buildTopLevelLineSpans({ spans: spans ?? [], lineStarts, bodyStart, topLevelIndexByKey })

    // 期望：标题行 0、首段行 2、列表（含嵌套子项）行 4-5、末段行 7
    expect(lineSpans.length).toBe(4)
    expect(lineSpans[0].startLine).toBe(0)
    expect(lineSpans[0].endLine).toBe(0)
    expect(lineSpans[1].startLine).toBe(2)
    expect(lineSpans[1].endLine).toBe(2)
    // 列表顶层块：嵌套子项 span 并入 → 覆盖行 4-5
    expect(lineSpans[2].startLine).toBe(4)
    expect(lineSpans[2].endLine).toBe(5)
    expect(lineSpans[3].startLine).toBe(7)

    // diff 行标记 → gutter bar：行 4 modified → 列表块 modified
    const bars = computeGutterBars(lineSpans, {
      lineMarks: [undefined, undefined, undefined, undefined, 'modified'] as Array<'added' | 'modified' | undefined>,
      deletedAfter: new Map<number, number>()
    })
    expect(bars).toEqual([{ keys: [lineSpans[2].key], kind: 'modified' }])
  })
})
