/**
 * 往返完整性测试（第一组）：
 * - concat(gapBefore + rawText) + trailingGap === body 逐字节成立（拼接铁律）
 * - parse → 逐块 serialize 重组，与 Lexical 实证的全量重导出基准逐字一致
 *   （验证语义序列化与现状导出链等价；干净块的字节保真由 fidelity 层透传负责，不在此处）
 */
import { describe, expect, it } from 'vitest'
import { parseMarkdownToIr } from './irParse'
import { serializeIrBlock } from './irSerialize'
import { byteConcatInvariant, loadCorpusBody, reassemble } from './irTestUtils'

function loadCorpus(name: string): string {
  return loadCorpusBody(name)
}

/** Lexical 实证的全量重导出基准（harness 实测 serializeWorkbenchMarkdown 输出） */
const LEX_LOSSY_FULL =
  '# 标题一 Heading One\n\n这是一个普通段落，包含**粗体**、*斜体*、~~删除线~~、`行内代码`、==高亮== 和&#60;u>下划线&#60;/u>。\n同段第二行硬换行测试，包含上标 H<sup>2</sup>O 和下标 x<sub>1</sub>。\n\n## 标题二\n\n- 无序列表项一\n- 无序列表项二\n    - 嵌套子项\n    - 嵌套子项二\n- 无序列表项三\n\n1. 有序列表第一\n2. 有序列表第二\n3. 有序列表第三\n\n- [ ] 待办未完成\n- [x] 待办已完成\n\n> 引用块第一行\n> 引用块第二行\n> >\n> 引用块第二段\n\n```typescript\nfunction hello(name: string): string {\n  return `hello ${name}`\n}\n```\n\n```plain\n无语言代码块\n```\n\n| 列一 | 列二 | 列三 |\n| --- | --- | --- |\n| a1 | b1 | c1 |\n| a2 | b2 | c2 |\n\n行内公式 $E = mc^2$ 与行间公式：\n\n$$\n\\int_0^1 x^2 dx = \\frac{1}{3}\n$$\n\n脚注引用示例[^1]与另一个[^note]。\n\n[^1]: 第一条脚注定义内容\n\n[^note]: 第二条脚注 *含斜体* 内容\n\n双链测试 [[另一个文档]] 与 [[docs/说明.md|自定义显示名]]。\n\n引文测试 [@smith2020] 与 [see @smith2020, p. 3]。\n\nHTML 注释 <!-- 这是一条注释 --> 测试。\n\n裸链接测试 https://example.com/path?q=1 与 [文本链接](https://example.com/link)。\n\n本地文件链接 [下载附件](./assets/report%20final.pdf)。\n\n<table>\n<thead>\n<tr><th>HTML表头一</th><th>HTML表头二</th></tr>\n</thead>\n<tbody>\n<tr><td>x</td><td>y</td></tr>\n</tbody>\n</table>\n\n***\n\n![图片alt](assets/pasted%20image%20one.png "图片标题")\n\n![无标题图](assets/plain.png){#fig-sample width=50%}\n\n---\n\n结尾段落。'

const LEX_LOSSY_CRLF =
  '# CRLF 标题\n\n第一段文本。\n第二行同段。\n\n- 列表项一\n- 列表项二\n\n> 引用行\n\n```js\nconst a = 1\n```\n\n结尾段'

const LEX_LOSSY_BOM_NOEOL = '# BOM 无尾换行\n\n正文段落。\n\n- 列表项'

const LEX_LOSSY_LOSSY =
  '# 有损项对照语料\n\n**粗体\\_嵌套斜体\\_混合**\n\nSetext 标题一\n=============\n\nSetext 标题二\n-------------\n\n> 外层引用\n> > 内层引用\n> 回到外层\n\n松散列表（空行分隔）：\n\n- 第一项\n- 第三项\n\n行内 HTML &#60;span style="color:red">红色&#60;/span> 混排\n\n&#60;div class="custom">\n块级 HTML 内容\n&#60;/div>\n\n多行段内含\\*跨行星号\n未闭合斜体标记\\*\n\n*下划线斜体*\n\n> ## 引用内标题\n\n&#60;https://example.com/autolink>\n\n空链接 &#91;&#93;() 与空图片 !\n\n&#91;参考式链接&#93;&#91;ref1&#93; 与 &#91;折叠参考&#93;&#91;&#93; 与 &#91;快捷参考&#93;\n\n&#91;ref1&#93;: https://example.com/ref1\n&#91;折叠参考&#93;: https://example.com/collapsed\n&#91;快捷参考&#93;: https://example.com/shortcut\n\n极端缩进：\n\n    四空格缩进代码块\n    第二行\n\n- 列表内缩进代码块\n\n```\nfenced in list\n```\n\n混合列表标记：\n\n* 星号项\n* 加号项\n* 乘号项\n\n两空格嵌套：\n\n- 一级\n    - 二级两空格\n\n制表符嵌套：\n\n- 一级\n    - 制表符二级\n\n- [x] 大写待办\n- [ ] 伪待办\n\n波浪线围栏：\n\n\\~\\~\\~js\nconst x = 1\n\\~\\~\\~\n\n列数不齐表格：\n\n| a | b |\n| --- | --- |\n\n| 1 |\n\n| 1 | 2 | 3 |\n\n连续空行：\n\n段落一\n\n段落二\n\n脚注多行定义：\n\n[^a]: 第一行\n\n    延续行内容\n\n图片尖括号 ![alt](<./my img.png>)\n\n多行 HTML 注释：\n\n&#60;!--\n注释内容\n-->'

describe('往返完整性：拼接铁律', () => {
  for (const name of ['corpus-full.md', 'corpus-crlf.md', 'corpus-bom-noeol.md', 'corpus-lossy.md']) {
    it(`${name}: concat(gapBefore + rawText) + trailingGap === body`, () => {
      const body = loadCorpus(name)
      const { blocks, trailingGap } = parseMarkdownToIr(body)
      expect(byteConcatInvariant(blocks, trailingGap)).toBe(body)
      // byteStart/byteEnd 与 rawText 切片一致
      for (const block of blocks) {
        expect(body.slice(block.byteStart, block.byteEnd)).toBe(block.rawText)
      }
    })
  }

  it('空 body 与纯空白 body', () => {
    expect(parseMarkdownToIr('')).toEqual({ blocks: [], trailingGap: '' })
    const blank = parseMarkdownToIr('\n\n\n')
    expect(blank.blocks).toEqual([])
    expect(blank.trailingGap).toBe('\n\n\n')
  })

  it('无尾换行：trailingGap 不含多余 EOL', () => {
    const { trailingGap } = parseMarkdownToIr('# 标题')
    expect(trailingGap).toBe('')
  })

  it('单块无空行文档：gap 为空串', () => {
    const { blocks, trailingGap } = parseMarkdownToIr('hello')
    expect(blocks).toHaveLength(1)
    expect(blocks[0].gapBefore).toBe('')
    expect(trailingGap).toBe('')
  })
})

describe('往返完整性：语义重组对照 Lexical 实证基准', () => {
  it('corpus-full: 逐块 serialize 重组 === Lexical 全量重导出', () => {
    const body = loadCorpus('corpus-full.md')
    const { blocks } = parseMarkdownToIr(body)
    expect(reassemble(blocks)).toBe(LEX_LOSSY_FULL)
  })

  it('corpus-crlf: 重组（CRLF→LF）=== Lexical 全量重导出', () => {
    const body = loadCorpus('corpus-crlf.md')
    const { blocks } = parseMarkdownToIr(body)
    expect(reassemble(blocks)).toBe(LEX_LOSSY_CRLF)
  })

  it('corpus-bom-noeol: 重组 === Lexical 全量重导出', () => {
    const body = loadCorpus('corpus-bom-noeol.md')
    const { blocks } = parseMarkdownToIr(body)
    expect(reassemble(blocks)).toBe(LEX_LOSSY_BOM_NOEOL)
  })

  it('corpus-lossy: 重组 === Lexical 全量重导出', () => {
    const body = loadCorpus('corpus-lossy.md')
    const { blocks } = parseMarkdownToIr(body)
    expect(reassemble(blocks)).toBe(LEX_LOSSY_LOSSY)
  })
})

describe('往返完整性：corpus-full 逐块原文锚一致性', () => {
  // undo-baseline 比对依赖「未编辑块的语义序列化尽量贴近原文」。
  // corpus-full 31 块中 27 块 serialize === rawText；4 块有损均为清单记载形态：
  it('27/31 块序列化与原文逐字一致；4 个有损块均为清单记载形态', () => {
    const body = loadCorpus('corpus-full.md')
    const { blocks } = parseMarkdownToIr(body)
    expect(blocks).toHaveLength(31)
    const lossyIndexes: number[] = []
    blocks.forEach((block, index) => {
      if (serializeIrBlock(block) !== block.rawText) {
        lossyIndexes.push(index)
      }
    })
    expect(lossyIndexes).toEqual([1, 4, 11, 24])

    // 块 1：行内 HTML <u> 转义（§2.3 A 类）
    expect(serializeIrBlock(blocks[1])).toContain('&#60;u>')
    // 块 4：嵌套列表 2 空格缩进归一为 4 空格（§2.3 B 类）
    expect(serializeIrBlock(blocks[4])).toContain('\n    - 嵌套子项')
    // 块 11：空引用行 > 归一为 > >（§2.3 B 类）
    expect(serializeIrBlock(blocks[11])).toContain('\n> >\n')
    // 块 24：本地文件链接归一化 ./ 前缀（实证偏差，清单未记载——见交付报告）
    expect(serializeIrBlock(blocks[24])).toContain('[下载附件](./assets/report%20final.pdf)')
  })
})
