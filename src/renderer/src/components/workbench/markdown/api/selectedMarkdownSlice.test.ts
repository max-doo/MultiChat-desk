/**
 * getSelectedMarkdown 实证 —— 选区 → markdown 原文切片（复制 Markdown / 发送 Markdown）。
 *
 * 精度边界逐条验收：
 * - 行内语法整词选中时完整带出（`**`、`==`、行内代码反引号、链接 `[](url)`）
 * - 块首语法随整行选中带出（`## `、`- `、`- [ ] `、嵌套缩进）
 * - 部分选区（词中断头截尾）不吞噬语法，忠实切片
 * - 跨块选区完整保留中间原文（含空行与后续块的前缀语法）
 * - 转义字符（`\*`）按原文宽度切片
 * - 紧贴的零宽原子（`[^1]`）被后向扩展带出
 * - frontmatter 界碑不被前向扩展越过
 * - 无选区/折叠选区返回 null
 */

import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema, irBlocksToBnJson } from '../core/irBlockNote'
import { parseMarkdownToIr } from '../core/irParse'
import { enablePlugins } from '../harness/harnessDriver'
import { createMarkdownEditorFacade, type MarkdownEditorFacade } from './editorFacade'

const schema = createMarkdownBnSchema()

function boot(md: string): { facade: MarkdownEditorFacade } {
  const parseResult = parseMarkdownToIr(md)
  const conversion = irBlocksToBnJson(parseResult.blocks)
  const initial = conversion.jsonBlocks.length > 0 ? conversion.jsonBlocks : [{ type: 'paragraph', content: [] }]
  const editor = BlockNoteEditor.create({ schema, initialContent: initial as never }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return { facade: createMarkdownEditorFacade(editor, { getMarkdownSource: () => md }) }
}

/** 用 markdown 原文中的 needle 区间驱动选区（occurrence 指定第几次出现），返回切片 */
function sliceOf(facade: MarkdownEditorFacade, md: string, needle: string, occurrence = 0): string | null {
  let start = -1
  let from = 0
  for (let i = 0; i <= occurrence; i++) {
    start = md.indexOf(needle, from)
    from = start + 1
  }
  expect(start).toBeGreaterThanOrEqual(0)
  const applied = facade.revealMarkdownRange(start, start + needle.length)
  expect(applied).toBe(true)
  return facade.getSelectedMarkdown()
}

/** 任意原文区间驱动选区（跨块场景） */
function sliceOfRange(facade: MarkdownEditorFacade, mdStart: number, mdEnd: number): string | null {
  const applied = facade.revealMarkdownRange(mdStart, mdEnd)
  expect(applied).toBe(true)
  return facade.getSelectedMarkdown()
}

describe('行内语法整词选中：完整带出包裹语法', () => {
  it('粗体整词 → `**bold**`', () => {
    const md = 'some **bold** text'
    const { facade } = boot(md)
    expect(sliceOf(facade, md, 'bold')).toBe('**bold**')
  })

  it('行内代码整词 → `` `code` ``', () => {
    const md = '调用 `code` 即可'
    const { facade } = boot(md)
    expect(sliceOf(facade, md, 'code')).toBe('`code`')
  })

  it('链接整词 → `[文字](url)`', () => {
    const md = '看[链接文字](https://example.com)后面'
    const { facade } = boot(md)
    expect(sliceOf(facade, md, '链接文字')).toBe('[链接文字](https://example.com)')
  })
})

describe('部分选区：不吞噬语法，忠实切片', () => {
  it('粗体词中片段 → 纯片段', () => {
    const md = 'some **bold** text'
    const { facade } = boot(md)
    expect(sliceOf(facade, md, 'ol')).toBe('ol')
  })

  it('普通文本片段 → 原样', () => {
    const md = 'hello world'
    const { facade } = boot(md)
    expect(sliceOf(facade, md, 'ello wo')).toBe('ello wo')
  })
})

describe('块首语法随整行选中带出', () => {
  it('标题整行 → `## 标题`', () => {
    const md = '## 标题\n\n正文'
    const { facade } = boot(md)
    expect(sliceOf(facade, md, '标题')).toBe('## 标题')
  })

  it('无序列表项 → `- 第一项`', () => {
    const md = '- 第一项\n- 第二项'
    const { facade } = boot(md)
    expect(sliceOf(facade, md, '第一项')).toBe('- 第一项')
  })

  it('任务列表项 → `- [ ] 待办`', () => {
    const md = '- [ ] 待办事项'
    const { facade } = boot(md)
    expect(sliceOf(facade, md, '待办事项')).toBe('- [ ] 待办事项')
  })

  it('嵌套列表项 → 缩进与标记一起带出', () => {
    const md = '- 父\n  - 子项'
    const { facade } = boot(md)
    expect(sliceOf(facade, md, '子项')).toBe('  - 子项')
  })
})

describe('跨块选区：中间原文完整保留', () => {
  it('段落到列表项：空行与 `- ` 前缀保留', () => {
    const md = '第一段\n\n- 列表项\n\n第二段'
    const { facade } = boot(md)
    // 从「第一段」起点选到「列表项」结尾
    const slice = sliceOfRange(facade, 0, md.indexOf('列表项') + 3)
    expect(slice).toBe('第一段\n\n- 列表项')
  })

  it('全文档选择 → 原文（body）整段', () => {
    const md = '# 标题\n\n正文 **粗体** 结尾'
    const { facade } = boot(md)
    const slice = sliceOfRange(facade, 0, md.length)
    expect(slice).toBe(md)
  })
})

describe('转义与零宽原子', () => {
  it('转义字符按原文宽度切片（`\\*`）', () => {
    const md = 'a\\*b'
    const { facade } = boot(md)
    // 可见文本为 'a*b'，但原文中 'a*b' 并非连续子串；直接按原文区间驱动
    expect(sliceOfRange(facade, 0, 4)).toBe('a\\*b')
  })

  it('紧贴的脚注引用被后向扩展带出', () => {
    const md = '文本[^1]后续'
    const { facade } = boot(md)
    expect(sliceOf(facade, md, '文本')).toBe('文本[^1]')
  })
})

describe('边界与降级', () => {
  it('frontmatter 界碑不被前向扩展越过', () => {
    const md = '---\ntitle: x\n---\n# 标题'
    const { facade } = boot(md)
    expect(sliceOf(facade, md, '标题')).toBe('# 标题')
  })

  it('折叠选区（光标）返回 null', () => {
    const md = 'hello world'
    const { facade } = boot(md)
    const key = facade.topLevelBlocks()[0].key
    const cursor = { blockKey: key, textOffset: 3 }
    facade.setSelection({ anchor: cursor, focus: cursor })
    expect(facade.getSelectedMarkdown()).toBeNull()
  })

  it('CRLF 文档整行选中不带入 \\r', () => {
    const md = '## 标题\r\n\r\n正文'
    const { facade } = boot(md)
    expect(sliceOf(facade, md, '标题')).toBe('## 标题')
  })
})
