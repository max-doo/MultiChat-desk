/**
 * 语法规格测试：每行功能至少一个 case——触发与不触发边界都测。
 * 以 IR 结构断言为主（kind/负载/行内原子），辅以序列化形态。
 */
import { describe, expect, it } from 'vitest'
import { isTableRowDivider, parseMarkdownToIr } from './irParse'
import { serializeIrBlock, serializeIrInline } from './irSerialize'
import { reassemble } from './irTestUtils'
import type {
  IrBlock,
  IrCalloutBlock,
  IrCodeBlock,
  IrFootnoteDefBlock,
  IrHeadingBlock,
  IrHtmlTableBlock,
  IrImageBlock,
  IrListItemBlock,
  IrParagraphBlock,
  IrQuoteBlock,
  IrTableBlock
} from './irTypes'

function parse(input: string): IrBlock[] {
  return parseMarkdownToIr(input + '\n').blocks
}

function single(input: string): IrBlock {
  const blocks = parse(input)
  expect(blocks).toHaveLength(1)
  return blocks[0]
}

function kinds(input: string): string[] {
  return parse(input).map((b) => b.kind)
}

describe('§1.1 ATX 标题', () => {
  it('H1-H6 逐级识别', () => {
    for (let level = 1; level <= 6; level++) {
      const block = single('#'.repeat(level) + ' 标题') as IrHeadingBlock
      expect(block.kind).toBe('heading')
      expect(block.level).toBe(level)
      expect(serializeIrInline(block.content)).toBe('标题')
    }
  })

  it('####### 七级不识别（正则上限 6）', () => {
    expect(single('####### 七级').kind).toBe('paragraph')
  })

  it('#无空格 保持普通段落文本', () => {
    const block = single('#无空格标题')
    expect(block.kind).toBe('paragraph')
    expect(serializeIrBlock(block)).toBe('#无空格标题')
  })

  it('行内 ## 不触发标题', () => {
    expect(single('文本 ## 不是标题').kind).toBe('paragraph')
  })

  it('导入时 # 标题 # 尾部 # 保留为文本', () => {
    const block = single('# 标题 #') as IrHeadingBlock
    expect(block.kind).toBe('heading')
    expect(serializeIrInline(block.content)).toBe('标题 #')
  })

  it('标题行内格式解析', () => {
    const block = single('## **粗体标题** 混合') as IrHeadingBlock
    const bold = block.content.find((i) => i.kind === 'text' && i.marks.includes('bold'))
    expect(bold).toBeDefined()
  })
})

describe('§1.1 Setext 不识别', () => {
  it('标题\\n=== 为普通多行段落', () => {
    const block = single('Setext 标题\n==========')
    expect(block.kind).toBe('paragraph')
    expect(serializeIrBlock(block)).toBe('Setext 标题\n==========')
  })

  it('--- 独占行识别为 HR（水平线语法优先）', () => {
    expect(kinds('Setext 标题\n----------')).toEqual(['paragraph'])
    expect(kinds('text\n---')).toEqual(['paragraph', 'hr'])
  })
})

describe('§1.1 粗体/斜体/删除线/行内代码/高亮', () => {
  it('五种格式与代码原子解析', () => {
    const block = single('**b** *i* ~~s~~ `c` ==h==') as IrParagraphBlock
    const kindsSeen = block.content.map((i) => i.kind)
    expect(kindsSeen).toContain('inlineCode')
    const bold = block.content.find((i) => i.kind === 'text' && i.marks.includes('bold'))
    const italic = block.content.find((i) => i.kind === 'text' && i.marks.includes('italic'))
    const strike = block.content.find((i) => i.kind === 'text' && i.marks.includes('strike'))
    const hl = block.content.find((i) => i.kind === 'text' && i.marks.includes('highlight'))
    expect(bold && bold.kind === 'text' ? bold.text : '').toBe('b')
    expect(italic).toBeDefined()
    expect(strike).toBeDefined()
    expect(hl).toBeDefined()
  })

  it('***x*** 解析为 bold+italic 同节点', () => {
    const block = single('***x***') as IrParagraphBlock
    const t = block.content.find((i) => i.kind === 'text')
    expect(t && t.kind === 'text' ? t.marks.sort() : []).toEqual(['bold', 'italic'])
  })

  it('行内代码中的格式字符不解析', () => {
    const block = single('`**not bold**`') as IrParagraphBlock
    const code = block.content.find((i) => i.kind === 'inlineCode')
    expect(code && code.kind === 'inlineCode' ? code.text : '').toBe('**not bold**')
  })

  it('_斜体_ 下划线形式识别', () => {
    const block = single('_i_') as IrParagraphBlock
    expect(block.content.some((i) => i.kind === 'text' && i.marks.includes('italic'))).toBe(true)
  })

  it('intraword 下划线不识别斜体', () => {
    const block = single('a_b_c') as IrParagraphBlock
    expect(block.content.every((i) => i.kind === 'text' && !i.marks.includes('italic'))).toBe(true)
    expect(serializeIrInline(block.content)).toBe('a_b_c')  // intra-word underscore never forms emphasis - no escape needed
  })

  it('intraword 星号识别斜体', () => {
    const block = single('a*b*c') as IrParagraphBlock
    expect(block.content.some((i) => i.kind === 'text' && i.marks.includes('italic'))).toBe(true)
  })
})

describe('§1.1 上标/下标与行内 HTML', () => {
  it('sup/sub 解析为原子', () => {
    const block = single('H<sup>2</sup>O x<sub>1</sub>') as IrParagraphBlock
    expect(block.content.some((i) => i.kind === 'sup')).toBe(true)
    expect(block.content.some((i) => i.kind === 'sub')).toBe(true)
    expect(serializeIrInline(block.content)).toBe('H<sup>2</sup>O x<sub>1</sub>')
  })

  it('<u>/<span>/<br> 不识别为节点，按普通文本', () => {
    const block = single('<u>a</u> <span>b</span> c<br>d') as IrParagraphBlock
    expect(block.content.every((i) => i.kind === 'text')).toBe(true)
  })
})

describe('§1.1 列表', () => {
  it('三种无序标记各自识别', () => {
    for (const marker of ['-', '*', '+']) {
      const item = single(`${marker} item`) as IrListItemBlock
      expect(item.kind).toBe('listItem')
      expect(item.listType).toBe('bullet')
    }
  })

  it('有序列表识别与非 1 起始保留', () => {
    const blocks = parse('3. 第三项\n4. 第四项') as IrListItemBlock[]
    expect(blocks[0].listType).toBe('ordered')
    expect(blocks[0].startNumber).toBe(3)
    expect(blocks[1].startNumber).toBe(4)
  })

  it('checklist [ ]/[x] 勾选态', () => {
    const blocks = parse('- [ ] undone\n- [x] done') as IrListItemBlock[]
    expect(blocks[0].listType).toBe('check')
    expect(blocks[0].checked).toBe(false)
    expect(blocks[1].checked).toBe(true)
  })

  it('[X] 大写也识别为勾选（导入归一小写）', () => {
    const item = single('- [X] caps') as IrListItemBlock
    expect(item.checked).toBe(true)
    expect(serializeIrBlock(item)).toBe('- [x] caps')
  })

  it('- [] 伪待办误识别为未完成待办（清单记载语义）', () => {
    const item = single('- [] pseudo') as IrListItemBlock
    expect(item.listType).toBe('check')
    expect(item.checked).toBe(false)
  })

  it('裸 [ ] 行也识别为待办（CHECK_LIST_REGEX 语义）', () => {
    const item = single('[ ] bare') as IrListItemBlock
    expect(item.kind).toBe('listItem')
    expect(item.listType).toBe('check')
  })

  it('嵌套列表 children 结构', () => {
    const blocks = parse('- 一级\n    - 二级\n    - 二级二\n- 一级二') as IrListItemBlock[]
    expect(blocks).toHaveLength(2)
    expect(blocks[0].children).toHaveLength(2)
    expect(blocks[1].children).toHaveLength(0)
  })

  it('混合有序/无序顶层为独立块', () => {
    expect(kinds('- a\n1. b')).toEqual(['listItem', 'listItem'])
  })

  it('列表项续行并入内容', () => {
    const item = single('- a\n  continuation') as IrListItemBlock
    expect(serializeIrInline(item.content)).toBe('a\n  continuation')
  })
})

describe('§1.1 引用块', () => {
  it('> 空格识别', () => {
    expect(single('> x').kind).toBe('quote')
  })

  it('>x 无空格不识别（清单文字勘误）', () => {
    expect(single('>x').kind).toBe('paragraph')
  })

  it('多行引用聚合单块', () => {
    const blocks = parse('> a\n> b')
    expect(blocks).toHaveLength(1)
    expect(blocks[0].kind).toBe('quote')
  })

  it('嵌套引用为字面文本（上游扁平模型）', () => {
    const quote = single('> > inner') as IrQuoteBlock
    expect(serializeIrInline(quote.content)).toBe('> inner')
    expect(serializeIrBlock(quote)).toBe('> > inner')
  })

  it('引用内列表标记按字面文本保留', () => {
    const quote = single('> - 引用内列表') as IrQuoteBlock
    expect(serializeIrBlock(quote)).toBe('> - 引用内列表')
  })
})

describe('§1.1 GFM alert（高亮块/callout）', () => {
  it('> [!NOTE] 独占首行升级为 callout，标记行从内容剔除', () => {
    const block = single('> [!NOTE]\n> 提示内容') as IrCalloutBlock
    expect(block.kind).toBe('callout')
    expect(block.alertType).toBe('note')
    expect(serializeIrInline(block.content)).toBe('提示内容')
  })

  it('五种类型全部识别（大小写不敏感）', () => {
    for (const type of ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'] as const) {
      const block = single(`> [!${type}]\n> x`) as IrCalloutBlock
      expect(block.kind).toBe('callout')
      expect(block.alertType).toBe(type.toLowerCase())
    }
    const lower = single('> [!tip]\n> x') as IrCalloutBlock
    expect(lower.alertType).toBe('tip')
  })

  it('多行内容聚合为单块，行间 hardBreak', () => {
    const blocks = parse('> [!WARNING]\n> 第一行\n> 第二行')
    expect(blocks).toHaveLength(1)
    const block = blocks[0] as IrCalloutBlock
    expect(block.content.some((i) => i.kind === 'hardBreak')).toBe(true)
    expect(serializeIrBlock(block)).toBe('> [!WARNING]\n> 第一行\n> 第二行')
  })

  it('序列化归一为大写标记独占首行', () => {
    const block = single('> [!tip]\n> 技巧内容') as IrCalloutBlock
    expect(serializeIrBlock(block)).toBe('> [!TIP]\n> 技巧内容')
  })

  it('同行写法 > [!NOTE] 内容 不是 alert（GitHub 同语义，按普通引用保留）', () => {
    const block = single('> [!NOTE] 同行内容') as IrQuoteBlock
    expect(block.kind).toBe('quote')
    // 无歧义方括号不再过度转义为 &#91;&#93;（2026-12-12 最小上下文转义）
    expect(serializeIrInline(block.content)).toBe('[!NOTE] 同行内容')
    expect(serializeIrBlock(block)).toBe('> [!NOTE] 同行内容')
  })

  it('标记行不在首行不是 alert', () => {
    const blocks = parse('> 先说话\n> [!NOTE]\n> 后说话')
    expect(blocks[0].kind).toBe('quote')
  })

  it('非五种类型（如 [!todo]）不是 alert', () => {
    expect(single('> [!TODO]\n> x').kind).toBe('quote')
  })

  it('标记后无内容的空高亮块', () => {
    const block = single('> [!IMPORTANT]') as IrCalloutBlock
    expect(block.kind).toBe('callout')
    expect(block.content).toHaveLength(0)
    expect(serializeIrBlock(block)).toBe('> [!IMPORTANT]\n> ')
  })

  it('标记行尾随空白仍识别（独占行语义允许 trailing spaces）', () => {
    const block = single('> [!CAUTION]  \n> x') as IrCalloutBlock
    expect(block.kind).toBe('callout')
    expect(block.alertType).toBe('caution')
  })
})

describe('§1.1 代码块', () => {
  it('围栏+语言识别', () => {
    const block = single('```typescript\nconst a = 1\n```') as IrCodeBlock
    expect(block.kind).toBe('codeBlock')
    expect(block.language).toBe('typescript')
    expect(block.codeText).toBe('const a = 1')
  })

  it('info 字符串余量保留为 meta', () => {
    const block = single('```typescript extra meta\ncode\n```') as IrCodeBlock
    expect(block.language).toBe('typescript')
    expect(block.meta).toBe('extra meta')
    expect(serializeIrBlock(block)).toBe('```typescript extra meta\ncode\n```')
  })

  it('~~~ 波浪线围栏不识别', () => {
    expect(single('~~~js\nconst a = 1\n~~~').kind).toBe('paragraph')
  })

  it('缩进代码块不识别（清单文字勘误）', () => {
    expect(single('    四空格缩进代码\n    第二行').kind).toBe('paragraph')
  })

  it('闭合围栏允许尾随空格', () => {
    const blocks = parse('```js\ncode\n```  ')
    expect(blocks[0].kind).toBe('codeBlock')
    expect(blocks).toHaveLength(1)
  })

  it('4+ 反引号围栏识别', () => {
    const block = single('````\n```\n内层围栏\n```\n````') as IrCodeBlock
    expect(block.kind).toBe('codeBlock')
    expect(block.fence).toBe('````')
  })

  it('未闭合围栏吞到文末', () => {
    const blocks = parse('```\nunclosed code')
    expect(blocks[0].kind).toBe('codeBlock')
    expect(blocks).toHaveLength(1)
    expect(serializeIrBlock(blocks[0])).toBe('```\nunclosed code\n```')
  })

  it('单行围栏 ```code``` 识别', () => {
    const block = single('```code```') as IrCodeBlock
    expect(block.kind).toBe('codeBlock')
    expect(block.codeText).toBe('code')
  })
})

describe('§1.1 GFM 表格', () => {
  it('基本表格结构：表头行标记 + 数据行', () => {
    const table = single('| a | b |\n| --- | --- |\n| 1 | 2 |') as IrTableBlock
    expect(table.kind).toBe('table')
    expect(table.rows).toHaveLength(2)
    expect(table.rowHeader).toEqual([true, false])
  })

  it('列数不齐的行拆分为独立表格块', () => {
    const blocks = parse('| a | b |\n| --- | --- |\n| 1 |')
    expect(blocks.filter((b) => b.kind === 'table')).toHaveLength(2)
  })

  it('无前导 | 的非规范表格不识别', () => {
    expect(kinds('a | b\n--- | ---\n1 | 2')).toEqual(['paragraph'])
  })

  it('单元格内容 trim 并递归解析行内', () => {
    const table = single('|  **粗**  | b |\n| --- | --- |') as IrTableBlock
    const cellInlines = table.rows[0][0]
    expect(cellInlines.some((i) => i.kind === 'text' && i.marks.includes('bold'))).toBe(true)
  })

  it('对齐分隔行识别为分隔（仅归一导出形态）', () => {
    const table = single('| a |\n| :---: |\n| 1 |') as IrTableBlock
    expect(table.rowHeader).toEqual([true, false])
  })

  it('分隔行单元格必须至少一个连字符（全空行不是分隔行）', () => {
    expect(isTableRowDivider('|  |  |  |')).toBe(false)
    expect(isTableRowDivider('| |')).toBe(false)
    expect(isTableRowDivider('| :: |')).toBe(false)
    expect(isTableRowDivider('| - |')).toBe(true)
    expect(isTableRowDivider('| --- | :--: |')).toBe(true)
    expect(isTableRowDivider('| --- | ')).toBe(true)
  })

  it('全空表格往返不丢行（空单元格行不得被吞成表头分隔）', () => {
    const source = '|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |'
    const table = single(source) as IrTableBlock
    expect(table.kind).toBe('table')
    expect(table.rows).toHaveLength(3)
    expect(table.rowHeader).toEqual([true, false, false])
    const reparsed = single(serializeIrBlock(table)) as IrTableBlock
    expect(reparsed.rows).toHaveLength(3)
    expect(reparsed.rowHeader).toEqual([true, false, false])
  })

  it('第二行为空时保留该行且不把前一行误标为表头', () => {
    const table = single('| a | b |\n| --- | --- |\n|  |  |\n| 1 | 2 |') as IrTableBlock
    expect(table.rows).toHaveLength(3)
    expect(table.rowHeader).toEqual([true, false, false])
  })
})

describe('§1.1 水平分割线', () => {
  it('三种标记各自识别并保留', () => {
    for (const marker of ['---', '***', '___']) {
      const block = single(marker)
      expect(block.kind).toBe('hr')
      expect(serializeIrBlock(block)).toBe(marker)
    }
  })

  it('行尾单空格容忍', () => {
    expect(single('--- ').kind).toBe('hr')
  })

  it('---- 四连字符不识别（正则严格三字符）', () => {
    expect(single('----').kind).toBe('paragraph')
  })

  it('hrMarker 缺省时导出 ---（输入规则新插入形态）', () => {
    expect(serializeIrBlock({ kind: 'hr', byteStart: 0, byteEnd: 0, rawText: '', gapBefore: '' })).toBe('---')
  })
})

describe('§1.1 图片', () => {
  it('基本形态', () => {
    const img = single('![alt](img.png)') as IrImageBlock
    expect(img.kind).toBe('image')
    expect(img.alt).toBe('alt')
    expect(img.src).toBe('img.png')
  })

  it('title 双引号形态', () => {
    const img = single('![alt](img.png "标题")') as IrImageBlock
    expect(img.title).toBe('标题')
    expect(serializeIrBlock(img)).toBe('![alt](img.png "标题")')
  })

  it('title 单引号形态', () => {
    const img = single("![alt](img.png '标题')") as IrImageBlock
    expect(img.title).toBe('标题')
  })

  it('尖括号路径', () => {
    const img = single('![alt](<my img.png>)') as IrImageBlock
    expect(img.src).toBe('my img.png')
    expect(img.angleSrc).toBe(true)
  })

  it('pandoc 属性原样保留', () => {
    const img = single('![alt](img.png){#fig-1 width=50%}') as IrImageBlock
    expect(img.attrs).toBe('{#fig-1 width=50%}')
    expect(serializeIrBlock(img)).toBe('![alt](img.png){#fig-1 width=50%}')
  })

  it('空图片 ![]() 不识别为图片块', () => {
    expect(single('![]()').kind).toBe('paragraph')
  })

  it('行内混排图片语法不成块', () => {
    expect(single('文字 ![alt](img.png) 混排').kind).toBe('paragraph')
  })
})

describe('§1.1 链接', () => {
  it('[text](url) 基本形态', () => {
    const block = single('[文本](https://example.com)') as IrParagraphBlock
    const link = block.content.find((i) => i.kind === 'link')
    expect(link).toBeDefined()
    expect(link && link.kind === 'link' ? link.url : '').toBe('https://example.com')
  })

  it('链接 title 解析', () => {
    const block = single('[文本](https://example.com "标题")') as IrParagraphBlock
    const link = block.content.find((i) => i.kind === 'link')
    expect(link && link.kind === 'link' ? link.title : undefined).toBe('标题')
  })

  it('尖括号 url 解析', () => {
    const block = single('[文本](<https://example.com/a b>)') as IrParagraphBlock
    const link = block.content.find((i) => i.kind === 'link')
    expect(link && link.kind === 'link' ? link.url : '').toBe('https://example.com/a b')
  })

  it('参考式链接 [text][id] 不识别', () => {
    const block = single('[参考][id1]') as IrParagraphBlock
    expect(block.content.every((i) => i.kind === 'text')).toBe(true)
  })

  it('<https://url> 自动链接语法不识别', () => {
    const block = single('<https://example.com/auto>') as IrParagraphBlock
    // 尖括号语法本身不识别——`<`/`>` 按字面文本处理；
    // 内部裸 URL 仍按裸链规则转为 bare 链接，最小上下文转义保留 `<` 原貌
    const texts = block.content.filter((i) => i.kind === 'text')
    expect(texts.some((i) => i.kind === 'text' && i.text === '<')).toBe(true)
    expect(block.content.some((i) => i.kind === 'link' && i.bare)).toBe(true)
    expect(serializeIrInline(block.content)).toBe('<https://example.com/auto>')
  })

  it('裸 URL 识别为 bare 链接', () => {
    const block = single('https://example.com/x') as IrParagraphBlock
    const link = block.content.find((i) => i.kind === 'link')
    expect(link && link.kind === 'link' ? link.bare : false).toBe(true)
  })

  it('本地文件链接归一化为 ./ 前缀', () => {
    const block = single('[笔记](notes/a.md)') as IrParagraphBlock
    const link = block.content.find((i) => i.kind === 'link')
    expect(link && link.kind === 'link' ? link.url : '').toBe('./notes/a.md')
  })
})

describe('§1.1 HTML 表格块', () => {
  it('多行直读识别，html verbatim（LF 归一）', () => {
    const input = '<table>\n<tr><td>x</td></tr>\n</table>'
    const block = single(input) as IrHtmlTableBlock
    expect(block.kind).toBe('htmlTable')
    expect(block.html).toBe(input)
    expect(serializeIrBlock(block)).toBe(input)
  })

  it('CRLF 语料中 html 归一为 LF', () => {
    const { blocks } = parseMarkdownToIr('<table>\r\n<tr><td>x</td></tr>\r\n</table>\r\n')
    expect((blocks[0] as IrHtmlTableBlock).html).toBe('<table>\n<tr><td>x</td></tr>\n</table>')
    expect(blocks[0].rawText).toBe('<table>\r\n<tr><td>x</td></tr>\r\n</table>')
  })

  it('</table> 同行有尾随内容则不识别', () => {
    expect(kinds('<table>\n</table> trailing')).toEqual(['paragraph'])
  })

  it('围栏内 HTML 表格不识别（代码块优先）', () => {
    const blocks = parse('```\n<table>\n</table>\n```')
    expect(blocks[0].kind).toBe('codeBlock')
    expect(blocks).toHaveLength(1)
  })

  it('其他块级 HTML（<div>）不识别', () => {
    expect(single('<div>\ncontent\n</div>').kind).toBe('paragraph')
  })
})

describe('§1.1 HTML 注释', () => {
  it('行内单行注释识别为 comment 原子', () => {
    const block = single('注释 <!-- 内联 --> 测试') as IrParagraphBlock
    const comment = block.content.find((i) => i.kind === 'comment')
    expect(comment && comment.kind === 'comment' ? comment.raw : '').toBe('<!-- 内联 -->')
  })

  it('多行注释不识别（首行按文本处理）', () => {
    const block = single('<!--\n多行注释\n-->') as IrParagraphBlock
    expect(block.kind).toBe('paragraph')
    expect(block.content.every((i) => i.kind === 'text' || i.kind === 'hardBreak')).toBe(true)
  })
})

describe('§1.1 转义字符', () => {
  it('\\* 转义星号导入为字面 *', () => {
    const block = single('转义 \\*非斜体\\* 测试') as IrParagraphBlock
    const text = block.content.find((i) => i.kind === 'text')
    expect(text && text.kind === 'text' ? text.text : '').toContain('*非斜体*')
    expect(block.content.every((i) => i.kind !== 'text' || !i.marks.includes('italic'))).toBe(true)
  })

  it('孤立 \\ 行尾作硬换行保留', () => {
    const block = single('第一行\\\n第二行') as IrParagraphBlock
    expect(block.content.some((i) => i.kind === 'hardBreak' && i.style === 'backslash')).toBe(true)
  })

  it('偶数个 \\ 行尾不构成硬换行', () => {
    const block = single('第一行\\\\\n第二行') as IrParagraphBlock
    expect(block.content.some((i) => i.kind === 'hardBreak' && i.style === 'backslash')).toBe(false)
  })

  it('最小上下文转义：常规符号保原样，有语法歧义的符号才转义', () => {
    const plainSamples = [
      '数组 arr[0] 和 [TODO] 任务',
      'Promise<Array<string>> 与 Map<K, V>',
      'C:\\Users\\DMX\\notes\\test.md',
      '大约 ~100 到 ~200 元',
      '计算 2 * 3 * 4 和 *.tsx',
      'A & B 与 AT&T'
    ]
    for (const sample of plainSamples) {
      expect(serializeIrInline([{ kind: 'text', text: sample, marks: [] }])).toBe(sample)
    }
    expect(serializeIrInline([{ kind: 'text', text: '[[note]]', marks: [] }])).toBe('&#91;[note]]')
    expect(serializeIrInline([{ kind: 'text', text: '[label](url)', marks: [] }])).toBe('\\[label](url)')
    expect(serializeIrInline([{ kind: 'text', text: 'foo&#123;bar', marks: [] }])).toBe('foo&#38;#123;bar')
    expect(serializeIrInline([{ kind: 'text', text: 'H<sub>2</sub>O', marks: [] }])).toBe('H&#60;sub>2</sub>O')
  })

  it('GFM 表格单元格内转义竖线 \\| 往返不拆列', () => {
    const input = '| a \\| b | c |\n| --- | --- |\n| [[doc|alias]] | 2 |'
    const blocks = parse(input)
    expect(blocks).toHaveLength(1)
    expect(serializeIrBlock(blocks[0])).toBe('| a \\| b | c |\n| --- | --- |\n| [[doc|alias]] | 2 |')
  })
})

describe('§1.1 硬换行与多行段落', () => {
  it('行尾两空格硬换行保留原样数量', () => {
    const block = single('第一行   \n第二行') as IrParagraphBlock
    const hb = block.content.find((i) => i.kind === 'hardBreak')
    expect(hb && hb.kind === 'hardBreak' ? hb.style : '').toBe('spaces')
    expect(hb && hb.kind === 'hardBreak' ? hb.marker : '').toBe('   ')
    expect(serializeIrInline(block.content)).toBe('第一行   \n第二行')
  })

  it('软换行多行段落聚合单块', () => {
    const blocks = parse('连续\n多行\n段落')
    expect(blocks).toHaveLength(1)
    const softs = (blocks[0] as IrParagraphBlock).content.filter((i) => i.kind === 'hardBreak' && i.style === 'soft')
    expect(softs).toHaveLength(2)
    expect(serializeIrBlock(blocks[0])).toBe('连续\n多行\n段落')
  })

  it('末行尾空格保留为文本（非硬换行）', () => {
    const block = single('行尾空格  ') as IrParagraphBlock
    expect(block.content.every((i) => i.kind !== 'hardBreak')).toBe(true)
  })
})

describe('§1.2 行内公式', () => {
  it('$x^2$ 识别', () => {
    const block = single('公式 $x^2$ 测试') as IrParagraphBlock
    expect(block.content.some((i) => i.kind === 'inlineEquation')).toBe(true)
  })

  it('$5 价格不误判', () => {
    const block = single('价格 $5 和 $x^2$ 混排') as IrParagraphBlock
    const equations = block.content.filter((i) => i.kind === 'inlineEquation')
    expect(equations).toHaveLength(1)
    expect(equations[0].kind === 'inlineEquation' ? equations[0].latex : '').toBe('x^2')
  })

  it('未闭合 $ 不转换', () => {
    const block = single('未闭合 $x^2 文本') as IrParagraphBlock
    expect(block.content.every((i) => i.kind !== 'inlineEquation')).toBe(true)
  })

  it('首尾含空格的 $ x^2 $ 不转换', () => {
    const block = single('$ x^2 $') as IrParagraphBlock
    expect(block.content.every((i) => i.kind !== 'inlineEquation')).toBe(true)
  })

  it('$$ 双美元不构成行内公式', () => {
    const block = single('文本 $$x$$ 混排') as IrParagraphBlock
    expect(block.content.every((i) => i.kind !== 'inlineEquation')).toBe(true)
  })
})

describe('§1.2 行间公式', () => {
  it('多行 $$ 块识别并提取 latex', () => {
    const blocks = parse('$$\n\\int_0^1 x^2\n$$')
    expect(blocks).toHaveLength(1)
    expect(blocks[0].kind).toBe('equationBlock')
    expect(serializeIrBlock(blocks[0])).toBe('$$\n\\int_0^1 x^2\n$$')
  })

  it('单行 $$x$$ 不识别为公式块（清单文字勘误）', () => {
    expect(single('$$E = mc^2$$').kind).toBe('paragraph')
  })

  it('未闭合 $$ 不识别', () => {
    expect(single('$$\n\\int_0^1 x^2').kind).toBe('paragraph')
  })

  it('闭合行允许尾随空格', () => {
    const blocks = parse('$$\nx^2\n$$   ')
    expect(blocks[0].kind).toBe('equationBlock')
  })
})

describe('§1.2 脚注', () => {
  it('[^id] 行内引用识别', () => {
    const block = single('引用[^1]测试') as IrParagraphBlock
    const ref = block.content.find((i) => i.kind === 'footnoteRef')
    expect(ref && ref.kind === 'footnoteRef' ? ref.id : '').toBe('1')
  })

  it('[^id]: 定义行首标记不误识别为引用', () => {
    const def = single('[^1]: 定义内容') as IrFootnoteDefBlock
    expect(def.kind).toBe('footnoteDef')
    expect(def.footnoteId).toBe('1')
    expect(serializeIrInline(def.content)).toBe('定义内容')
  })

  it('定义导出空内容为 [^id]:', () => {
    expect(
      serializeIrBlock({
        kind: 'footnoteDef',
        footnoteId: 'a',
        content: [],
        byteStart: 0,
        byteEnd: 0,
        rawText: '',
        gapBefore: ''
      })
    ).toBe('[^a]:')
  })

  it('定义内容内可再含引用与格式', () => {
    const def = single('[^note]: 第二条 *含斜体* 内容') as IrFootnoteDefBlock
    expect(def.content.some((i) => i.kind === 'text' && i.marks.includes('italic'))).toBe(true)
  })
})

describe('§1.2 双链', () => {
  it('[[target]] 基本形态', () => {
    const block = single('[[文档名]]') as IrParagraphBlock
    const wiki = block.content.find((i) => i.kind === 'wikiLink')
    expect(wiki && wiki.kind === 'wikiLink' ? wiki.target : '').toBe('文档名')
    expect(wiki && wiki.kind === 'wikiLink' ? wiki.display : 'x').toBeUndefined()
  })

  it('[[target|display]] 别名形态', () => {
    const block = single('[[docs/a.md|别名]]') as IrParagraphBlock
    const wiki = block.content.find((i) => i.kind === 'wikiLink')
    expect(wiki && wiki.kind === 'wikiLink' ? wiki.display : '').toBe('别名')
  })

  it('[[target#anchor]] 锚点形态', () => {
    const block = single('[[文档#章节]]') as IrParagraphBlock
    const wiki = block.content.find((i) => i.kind === 'wikiLink')
    expect(wiki && wiki.kind === 'wikiLink' ? wiki.anchor : '').toBe('章节')
  })

  it('省略别名规则：显示名与默认一致时输出最短形态', () => {
    expect(serializeIrInline([{ kind: 'wikiLink', target: '文档', display: '文档' }])).toBe('[[文档]]')
    expect(serializeIrInline([{ kind: 'wikiLink', target: 'docs/a.md', display: 'a' }])).toBe('[[docs/a.md]]')
    expect(serializeIrInline([{ kind: 'wikiLink', target: 'docs/a.md', display: '别名' }])).toBe('[[docs/a.md|别名]]')
    expect(serializeIrInline([{ kind: 'wikiLink', target: '文档#章节', display: '文档 > 章节' }])).toBe('[[文档#章节]]')
  })

  it('未闭合 [[x 不识别', () => {
    const block = single('[[未闭合') as IrParagraphBlock
    expect(block.content.every((i) => i.kind !== 'wikiLink')).toBe(true)
  })
})

describe('§1.2 pandoc 引文', () => {
  it('[@key] 识别', () => {
    const block = single('引文 [@smith2020] 测试') as IrParagraphBlock
    const citation = block.content.find((i) => i.kind === 'citation')
    expect(citation && citation.kind === 'citation' ? citation.raw : '').toBe('[@smith2020]')
  })

  it('[see @a; @b, p. 3] 多引文识别', () => {
    const block = single('[see @a; @b, p. 3]') as IrParagraphBlock
    expect(block.content.some((i) => i.kind === 'citation')).toBe(true)
  })

  it('无合法 citekey 的方括号文本不识别', () => {
    const block = single('[参考 @ 附录] 文本') as IrParagraphBlock
    expect(block.content.every((i) => i.kind !== 'citation')).toBe(true)
  })

  it('邮箱形态 [联系 a@b.com] 不误识别', () => {
    const block = single('[联系 a@b.com]') as IrParagraphBlock
    expect(block.content.every((i) => i.kind !== 'citation')).toBe(true)
  })
})

describe('字节锚点与间隙', () => {
  it('byteStart/byteEnd 精确指向块首末字符（不含 EOL）', () => {
    const body = '# 标题\n\n段落\n'
    const { blocks, trailingGap } = parseMarkdownToIr(body)
    expect(blocks).toHaveLength(2)
    expect(blocks[0].byteStart).toBe(0)
    expect(blocks[0].byteEnd).toBe(4)
    expect(blocks[0].gapBefore).toBe('')
    expect(blocks[1].byteStart).toBe(6)
    expect(blocks[1].byteEnd).toBe(8)
    expect(blocks[1].gapBefore).toBe('\n\n')
    expect(trailingGap).toBe('\n')
  })

  it('CRLF 文档的间隙含原始 CRLF', () => {
    const body = 'a\r\n\r\nb\r\n'
    const { blocks, trailingGap } = parseMarkdownToIr(body)
    expect(blocks[1].gapBefore).toBe('\r\n\r\n')
    expect(trailingGap).toBe('\r\n')
  })

  it('混杂空白行原样进 gap', () => {
    const body = 'a\n   \n\t\nb'
    const { blocks } = parseMarkdownToIr(body)
    expect(blocks[1].gapBefore).toBe('\n   \n\t\n')
  })
})

describe('重组冒烟（reassemble 覆盖其余形态）', () => {
  it('HTML 表格 + 双代码块 + 列表混合文档', () => {
    const input = '# t\n\n<table>\n<tr><td>x</td></tr>\n</table>\n\n```js\na\n```\n\n- l1\n- l2\n\nend'
    const { blocks } = parseMarkdownToIr(input + '\n')
    expect(kinds(input)).toEqual(['heading', 'htmlTable', 'codeBlock', 'listItem', 'listItem', 'paragraph'])
    expect(reassemble(blocks)).toBe(input)
  })
})
