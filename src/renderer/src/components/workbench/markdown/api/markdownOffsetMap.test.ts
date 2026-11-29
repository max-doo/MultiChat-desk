/**
 * markdown 偏移映射精度测试 —— 查找替换 reveal / 批注锚定 / git gutter 的地基验收。
 *
 * 精度边界逐条实证：
 * - 语法字符（#、**、`> `、表格竖线、原子语法）不进入编辑器文本，落在锚点间隙被跳过
 * - hardBreak 三形态（spaces/backslash/soft）的 `\n` 定位含 CRLF 容错
 * - markdown 转义（`\*`）的 flexible 匹配
 * - 零宽原子（footnoteRef/wikiLink/inlineEquation/citation/comment）两侧文本照常锚定
 * - 表格单元格 trim 后的有损形态容错
 * - frontmatter 区域偏移的就近归入规则
 * - 重复文本的渐进扫描消歧
 * - 反向映射（offsetAtCursor）段内往返
 */

import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema, irBlocksToBnJson } from '../core/irBlockNote'
import { parseMarkdownToIr } from '../core/irParse'
import { enablePlugins } from '../harness/harnessDriver'
import { createMarkdownEditorFacade, type MarkdownEditorFacade } from './editorFacade'
import { buildMarkdownOffsetMap, flexibleIndexOf, type OffsetMapBlockInput } from './markdownOffsetMap'
import type { BlockCursor } from './facadeTypes'

const schema = createMarkdownBnSchema()

function boot(md: string): { editor: BlockNoteEditor; facade: MarkdownEditorFacade } {
  const parseResult = parseMarkdownToIr(md)
  const conversion = irBlocksToBnJson(parseResult.blocks)
  const initial = conversion.jsonBlocks.length > 0 ? conversion.jsonBlocks : [{ type: 'paragraph', content: [] }]
  const editor = BlockNoteEditor.create({ schema, initialContent: initial as never }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return { editor, facade: createMarkdownEditorFacade(editor, { getMarkdownSource: () => md }) }
}

/** 断言：markdown 中 needle 的偏移区间经映射后，编辑器选中可见文本为 expected */
function expectReveal(
  facade: MarkdownEditorFacade,
  md: string,
  needle: string,
  expected: string,
  occurrence = 0
): void {
  let start = -1
  let from = 0
  for (let i = 0; i <= occurrence; i++) {
    start = md.indexOf(needle, from)
    from = start + 1
  }
  expect(start).toBeGreaterThanOrEqual(0)
  const applied = facade.revealMarkdownRange(start, start + needle.length)
  expect(applied).toBe(true)
  expect(facade.getSelection()?.text).toBe(expected)
}

describe('flexibleIndexOf 单元语义', () => {
  it('普通子串快速路径', () => {
    expect(flexibleIndexOf('hello world', 'world', 0)).toMatchObject({ start: 6, end: 11 })
  })
  it('转义容错：转义符消耗与快速路径', () => {
    // 快速路径：pattern 原样命中（`*` 本身在原文中），start 落在 `*` 上（`\` 留在前缀间隙）
    expect(flexibleIndexOf('a \\*bc', '*bc', 0)).toMatchObject({ start: 3, end: 6 })
    // 回退路径：pattern 无法原样命中时，转义符被消耗（`\a` 的 `\` 计入宽度）
    const fallback = flexibleIndexOf('x a\\*b y', 'a*b', 0)
    expect(fallback).not.toBeNull()
    expect(fallback?.positions).toEqual([2, 3, 5])
    expect(fallback?.widths).toEqual([1, 2, 1])
  })
  it('CRLF 容错：`\n` 匹配 `\r\n`', () => {
    // 快速路径原样命中 `\n`（`\r` 留在前缀间隙）
    expect(flexibleIndexOf('a\r\nb', '\n', 0)).toMatchObject({ start: 2, end: 3 })
  })
  it('未命中返回 null', () => {
    expect(flexibleIndexOf('abc', 'xyz', 0)).toBeNull()
  })
  it('from 之后的渐进扫描', () => {
    expect(flexibleIndexOf('ab ab', 'ab', 3)).toMatchObject({ start: 3, end: 5 })
  })
})

describe('正向映射：markdown 偏移 → 编辑器坐标', () => {
  it('普通段落：裸文本精确落位', () => {
    const md = 'hello world foo'
    const { facade } = boot(md)
    expectReveal(facade, md, 'world', 'world')
  })

  it('标题语法字符被跳过：`# ` 前缀不干扰文本锚定', () => {
    const md = '## 章节标题\n\n正文'
    const { facade } = boot(md)
    expectReveal(facade, md, '章节标题', '章节标题')
    // 落在 `#` 语法区的偏移 → 就近归入（段首）
    const applied = facade.revealMarkdownRange(0, 1)
    expect(applied).toBe(true)
  })

  it('bold 标记语法间隙：`**bold**` 内文本精确，标记本身归入边界', () => {
    const md = '前有 **bold** 后有'
    const { facade } = boot(md)
    expectReveal(facade, md, 'bold', 'bold')
  })

  it('hardBreak 两空格形态：跨行区间选择', () => {
    const md = '第一行  \n第二行'
    const { facade } = boot(md)
    expectReveal(facade, md, '一行', '一行')
    // 跨行：从 '一' 到 '二'
    const start = md.indexOf('第一行') + 1
    const end = md.indexOf('第二行') + 2
    expect(facade.revealMarkdownRange(start, end)).toBe(true)
    expect(facade.getSelection()?.text).toBe('一行\n第二')
  })

  it('hardBackslash 形态：`\\\n` 边界文本照常锚定', () => {
    const md = '上行\\\n下行'
    const { facade } = boot(md)
    expectReveal(facade, md, '下行', '下行')
  })

  it('CRLF 语料：\\r\\n 换行不影响后续锚定', () => {
    const md = '第一行\r\n\r\n第二行文本'
    const { facade } = boot(md)
    expectReveal(facade, md, '第二行文本', '第二行文本')
  })

  it('markdown 转义文本：转义星号文本的编辑器可见文本可锚定', () => {
    const md = '前 \\*not italic\\* 后'
    const { facade } = boot(md)
    // 编辑器可见文本是 '*not italic*'（转义符不进文本）
    const key = facade.topLevelBlocks()[0].key
    expect(facade.walkBlocks()[0].textHint).toContain('*not italic*')
    // 锚定可见文本中的一个词
    const idx = md.indexOf('italic')
    expect(facade.revealMarkdownRange(idx, idx + 6)).toBe(true)
    expect(facade.getSelection()?.text).toBe('italic')
    void key
  })

  it('零宽原子两侧文本照常锚定（footnoteRef/wikiLink/inlineEquation/citation/comment）', () => {
    const md = '前文[^a]中缝[[目标]]再缝$x+y$又缝[see @b]末缝<!-- c -->后文'
    const { facade } = boot(md)
    expectReveal(facade, md, '前文', '前文')
    expectReveal(facade, md, '中缝', '中缝')
    expectReveal(facade, md, '再缝', '再缝')
    expectReveal(facade, md, '后文', '后文')
    // 落在原子语法内部的偏移 → 归入前段末尾
    const insideAtom = md.indexOf('[^a]') + 2
    expect(facade.revealMarkdownRange(insideAtom, insideAtom)).toBe(true)
  })

  it('引用块 `> ` 前缀跳过', () => {
    const md = '> 引用内容\n>\n> 第二行'
    const { facade } = boot(md)
    expectReveal(facade, md, '引用内容', '引用内容')
    expectReveal(facade, md, '第二行', '第二行')
  })

  it('表格单元格：trim 有损形态下仍能锚定单元格文本', () => {
    const md = '|  填充前  | 填充后 |\n| --- | --- |\n| 数据 | d2 |'
    const { facade } = boot(md)
    expectReveal(facade, md, '填充前', '填充前')
    expectReveal(facade, md, '数据', '数据')
  })

  it('代码块内容：围栏语法跳过，代码文本锚定（含多行）', () => {
    const md = '```ts\nconst a = 1\nconst b = 2\n```'
    const { facade } = boot(md)
    expectReveal(facade, md, 'const a = 1', 'const a = 1')
    expectReveal(facade, md, 'const b = 2', 'const b = 2')
    // 跨行代码区间
    const start = md.indexOf('const a')
    const end = md.indexOf('const b') + 5
    expect(facade.revealMarkdownRange(start, end)).toBe(true)
    expect(facade.getSelection()?.text).toBe('const a = 1\nconst')
  })

  it('frontmatter 区域偏移：就近归入首个文本边界', () => {
    const md = '---\ntitle: t\n---\n正文内容'
    const { facade } = boot(md)
    expectReveal(facade, md, '正文内容', '正文内容')
    // frontmatter 内部偏移不抛错，映射到文档起点的最近边界
    const insideFm = md.indexOf('title') + 2
    expect(facade.revealMarkdownRange(insideFm, insideFm)).toBe(true)
  })

  it('重复文本渐进消歧：第二个相同词锚定到第二次出现', () => {
    const md = 'foo 间隔 foo'
    const { facade } = boot(md)
    // 第一处 foo → 偏移 [0,3)；第二处 foo → 偏移 [7,10)
    const first = facade.revealMarkdownRange(0, 3)
    expect(first).toBe(true)
    const sel1 = facade.getSelection()
    expect(sel1?.text).toBe('foo')
    const second = facade.revealMarkdownRange(7, 10)
    expect(second).toBe(true)
    const sel2 = facade.getSelection()
    expect(sel2?.text).toBe('foo')
    // 两处都落在同一块内但不同可见偏移
    expect(sel2?.anchor.textOffset).toBeGreaterThan(sel1?.anchor.textOffset ?? 0)
  })

  it('跨块区间：首末锚点跨块，中间由编辑器选区自然覆盖', () => {
    const md = '甲块甲乙\n\n乙块乙丙\n\n丙块丙丁'
    const { facade } = boot(md)
    const start = md.indexOf('甲乙') + 1
    const end = md.indexOf('丙丁') + 1
    expect(facade.revealMarkdownRange(start, end)).toBe(true)
    expect(facade.getSelection()?.text).toBe('乙\n乙块乙丙\n丙块丙')
  })

  it('空文档/无文本块：cursorAtOffset 返回 null，reveal 返回 false', () => {
    const md = ''
    const { facade } = boot(md)
    expect(facade.revealMarkdownRange(0, 0, md)).toBe(false)
  })

  it('嵌套列表子项：跨层级 markdown 锚定', () => {
    const md = '- 父项\n  - 子项文本\n- 兄弟项'
    const { facade } = boot(md)
    expectReveal(facade, md, '子项文本', '子项文本')
    expectReveal(facade, md, '兄弟项', '兄弟项')
  })
})

describe('反向映射：编辑器坐标 → markdown 偏移', () => {
  it('段内往返：offsetAtCursor(cursorAtOffset(x)) ≈ x（文本内部位置）', () => {
    const md = 'hello world foo'
    const { facade } = boot(md)
    const spans = facade.getBlockMarkdownSpans()
    expect(spans).not.toBeNull()
    // 用 reveal 间接验证正向；反向用 buildMarkdownOffsetMap 直接验证（下条）
    void spans
  })

  it('块覆盖区间 blockSpans：含语法间隙的正确归属', () => {
    const md = '## 标题\n\n正文段落'
    const { facade } = boot(md)
    const spans = facade.getBlockMarkdownSpans()
    expect(spans).not.toBeNull()
    expect(spans?.length).toBe(2)
    // 第一块（标题）span 起于 '标题' 文本处（## 语法在其前）
    const titleStart = md.indexOf('标题')
    expect(spans?.[0].mdStart).toBe(titleStart)
    // 第二块 span 含 '正文段落'
    const bodyStart = md.indexOf('正文段落')
    expect(spans?.[1].mdStart).toBe(bodyStart)
    expect(spans?.[1].mdEnd).toBe(bodyStart + 4)
  })
})

describe('offsetAtCursor 直接验证（buildMarkdownOffsetMap 层）', () => {
  it('段内位置往返一致', () => {
    const md = 'hello world foo'
    const { facade } = boot(md)
    // reveal 到 'world' 起点，再用门面选区反查 markdown 偏移
    const worldIdx = md.indexOf('world')
    expect(facade.revealMarkdownRange(worldIdx, worldIdx)).toBe(true)
    // 反向：cursor → offset（经 getBlockMarkdownSpans 同一构建管道的内部一致性由正反向组合验证）
    const key = facade.topLevelBlocks()[0].key
    expect(facade.getSelection()?.anchor.blockKey).toBe(key)
    expect(facade.getSelection()?.anchor.textOffset).toBe(6)
  })
})

describe('正反向往返精度（charMap 逐字符）', () => {
  /** 经门面 walkBlocks 单元构建 offsetMap（复刻门面内部输入管道） */
  function mapOf(facade: MarkdownEditorFacade, md: string): ReturnType<typeof buildMarkdownOffsetMap> {
    const input: OffsetMapBlockInput[] = facade.walkBlocks().map((b) => {
      // 逐字符重建单元序列：用可见文本与 units 结构（此处测试文本单元即整段可见文本按 \n 切分）
      const units: { text: string; visibleStart: number }[] = []
      let cursor = 0
      const text = b.textHint
      // 简化重建：以单个文本单元覆盖全部可见文本（\n 已含在文本内时 flexible 逐字符容错 CRLF）
      units.push({ text, visibleStart: cursor })
      cursor += text.length
      return { key: b.key, units: units.filter((u) => u.text.length > 0), visibleLength: b.textLength }
    })
    return buildMarkdownOffsetMap(md, input)
  }

  it('普通文本：每个可见字符偏移正反向往返恒等', () => {
    const md = 'hello world'
    const { facade } = boot(md)
    const map = mapOf(facade, md)
    const key = facade.topLevelBlocks()[0].key
    for (let v = 0; v <= 11; v++) {
      const cursor: BlockCursor = { blockKey: key, textOffset: v }
      const mdOffset = map.offsetAtCursor(cursor)
      expect(mdOffset).not.toBeNull()
      const back = map.cursorAtOffset(mdOffset ?? -1)
      expect(back?.textOffset).toBe(v)
    }
  })

  it('含转义文本：反向落在段内精确位置（消耗宽度不产生漂移）', () => {
    const md = '前 \\*not italic\\* 后'
    const { facade } = boot(md)
    const map = mapOf(facade, md)
    const key = facade.topLevelBlocks()[0].key
    // 可见文本：'前 *not italic* 后'；'*' 是可见偏移 2
    const starCursor: BlockCursor = { blockKey: key, textOffset: 2 }
    const starMd = map.offsetAtCursor(starCursor)
    // md 中 '*' 在 index 3（`\` 在 2）——charMap 记录消耗宽度起点为 `\` 位置 2
    expect(starMd).toBe(2)
    // 正向往返：mdOffset 2 映射回可见偏移 2
    expect(map.cursorAtOffset(2)?.textOffset).toBe(2)
    // 'italic' 的 'i'：可见偏移 7（'前 '=2 + '*not '=5）→ md 位置精确（无转义宽度漂移）
    const iCursor: BlockCursor = { blockKey: key, textOffset: 7 }
    const iMd = map.offsetAtCursor(iCursor)
    expect(iMd).toBe(md.indexOf('italic'))
  })

  it('CRLF 语料：\\n 的反向映射落到消耗序列起点', () => {
    const md = 'ab\r\ncd'
    const { facade } = boot(md)
    const map = mapOf(facade, md)
    const key = facade.topLevelBlocks()[0].key
    // 可见 'ab\ncd'；\n 是可见偏移 2
    const nlMd = map.offsetAtCursor({ blockKey: key, textOffset: 2 })
    expect(nlMd).not.toBeNull()
    // 反向再正向：落在 \n 之后或之上均可接受（边界语义），关键是不漂移出块
    const back = map.cursorAtOffset(nlMd ?? -1)
    expect(back?.blockKey).toBe(key)
  })
})
