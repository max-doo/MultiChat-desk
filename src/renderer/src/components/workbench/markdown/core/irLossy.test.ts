/**
 * 有损形态对照测试：
 * 输入 → parse → serialize（无视原文锚，纯语义序列化）的输出必须与
 * 语料基准（scratch/markdown-inventory/lossy-probe.json）逐字一致。
 * A 类（语法破坏）与 B 类（形态归一）逐条断言，C 类（实测无损）验证语义序列化同样无损。
 */
import { describe, expect, it } from 'vitest'
import { parseMarkdownToIr } from './irParse'
import { reassemble } from './irTestUtils'

/** 输入（单用例 markdown）→ 语义重组输出 */
function lossyRoundtrip(input: string): string {
  const { blocks } = parseMarkdownToIr(input + '\n')
  return reassemble(blocks)
}

// [name, input, expected] —— expected 逐字录自 lossy-probe.json 实证输出
const CASES: ReadonlyArray<readonly [string, string, string]> = [
  // —— A 类：语法破坏 ——
  ['inline-html-span', '段落含 <span style="color:red">红色</span> 行内 HTML', '段落含 &#60;span style="color:red">红色&#60;/span> 行内 HTML'],
  ['inline-html-u', '下划线 <u>文本</u> 测试', '下划线 &#60;u>文本&#60;/u> 测试'],
  ['inline-html-br', '换行<br>标签测试', '换行&#60;br>标签测试'],
  ['fence-tilde', '~~~js\nconst a = 1\n~~~', '\\~\\~\\~js\nconst a = 1\n\\~\\~\\~'],
  ['table-escape-pipe', '| `a\\|b` | x\\|y |\n| --- | --- |', '| \\`a\\\\ | b\\` | x\\\\ | y |\n| --- | --- | --- | --- |'],
  ['table-uneven', '| a | b |\n| --- | --- |\n| 1 |\n| 1 | 2 | 3 |', '| a | b |\n| --- | --- |\n\n| 1 |\n\n| 1 | 2 | 3 |'],
  ['ref-link', '[参考][id1]\n\n[id1]: https://example.com', '&#91;参考&#93;&#91;id1&#93;\n\n&#91;id1&#93;: https://example.com'],
  ['autolink-brackets', '<https://example.com/auto>', '&#60;https://example.com/auto>'],
  ['image-angle', '![alt](<my img.png>)', '![alt](my img.png)'],
  ['empty-image', '![]()', '!&#91;&#93;()'],
  ['html-block-div', '<div class="x">\n块级HTML内容\n</div>', '&#60;div class="x">\n块级HTML内容\n&#60;/div>'],
  ['html-block-comment-multi', '<!--\n多行注释\n-->', '&#60;!--\n多行注释\n-->'],
  ['code-in-list', '- 列表项\n  ```\n  fenced\n  ```', '- 列表项\n\n```\nfenced\n```'],

  // —— B 类：形态归一 ——
  ['italic-underscore', '普通 _斜体_ 测试', '普通 *斜体* 测试'],
  // 行首/行尾下划线在 CommonMark 即解析为强调——输出是语义归一的星号形态（无转义残留）
  ['underscore-emphasis-normalize', '_init 与 end_ 边界下划线', '*init 与 end* 边界下划线'],
  ['nested-list-2sp', '- 一级\n  - 二级两空格\n  - 二级', '- 一级\n    - 二级两空格\n    - 二级'],
  ['loose-list', '- 第一项\n\n- 第二项', '- 第一项\n- 第二项'],
  ['mixed-list-markers', '- 星号\n+ 加号\n* 星号二', '* 星号\n* 加号\n* 星号二'],
  ['mixed-list-markers-rev', '* 星号\n- 减号', '- 星号\n- 减号'],
  ['quote-empty-line', '> 第一行\n>\n> 第二行', '> 第一行\n> >\n> 第二行'],
  ['checkbox-caps', '- [X] 大写完成\n- [ ] 未完成', '- [x] 大写完成\n- [ ] 未完成'],
  ['checkbox-nospace', '- [] 无空格伪待办', '- [ ] 无空格伪待办'],
  ['footnote-multiline-def', '[^a]: 第一行\n    延续行内容', '[^a]: 第一行\n\n    延续行内容'],
  ['tab-indent-list', '- 一级\n\t- 制表符嵌套', '- 一级\n    - 制表符嵌套'],
  ['multiple-blank-lines', '段落一\n\n\n\n段落二', '段落一\n\n段落二'],

  // —— C 类：实测无损（语义序列化也必须无损） ——
  // CJK 词内下划线属 CommonMark intra-word 豁免——不再转义（2026-12-03 由 A 类晋级）
  ['bold-with-underscore', '**粗体_嵌套斜体_混合**', '**粗体_嵌套斜体_混合**'],
  ['snake-case-underscore', '变量 some_var 与 tail_plain 测试', '变量 some_var 与 tail_plain 测试'],
  ['inline-html-sub-script', 'H<sub>2</sub>O 与 x<sup>2</sup> 上下标', 'H<sub>2</sub>O 与 x<sup>2</sup> 上下标'],
  ['italic-star', '普通 *斜体* 测试', '普通 *斜体* 测试'],
  ['nested-list-4sp', '- 一级\n    - 二级四空格', '- 一级\n    - 二级四空格'],
  ['tight-list', '- 第一项\n- 第二项', '- 第一项\n- 第二项'],
  ['ordered-non1-start', '3. 第三项\n4. 第四项', '3. 第三项\n4. 第四项'],
  ['quote-nested', '> 外层\n> > 内层\n> 回外层', '> 外层\n> > 内层\n> 回外层'],
  ['quote-no-space', '>无空格引用', '>无空格引用'],
  ['hardbreak-spaces', '第一行  \n第二行', '第一行  \n第二行'],
  ['hardbreak-backslash', '第一行\\\n第二行', '第一行\\\n第二行'],
  ['setext-h1', 'Setext 标题\n==========', 'Setext 标题\n=========='],
  ['setext-h2', 'Setext 标题二\n----------', 'Setext 标题二\n----------'],
  ['atx-no-space', '#无空格标题', '#无空格标题'],
  ['heading-format', '## **粗体标题** 混合', '## **粗体标题** 混合'],
  ['fence-4backtick', '````\n```\n内层围栏\n```\n````', '````\n```\n内层围栏\n```\n````'],
  ['fence-info-string', '```typescript extra meta\ncode\n```', '```typescript extra meta\ncode\n```'],
  ['indent-code-block', '    四空格缩进代码\n    第二行', '    四空格缩进代码\n    第二行'],
  ['table-no-leading-pipe', 'a | b\n--- | ---\n1 | 2', 'a | b\n--- | ---\n1 | 2'],
  ['hr-dash', '---', '---'],
  ['hr-star', '***', '***'],
  ['hr-underscore', '___', '___'],
  ['link-title', '[文本](https://example.com "标题")', '[文本](https://example.com "标题")'],
  ['link-angle-url', '[文本](<https://example.com/a b>)', '[文本](<https://example.com/a b>)'],
  ['bare-url', '访问 https://example.com/x 查看', '访问 https://example.com/x 查看'],
  ['image-title', '![alt](img.png "标题")', '![alt](img.png "标题")'],
  ['image-attrs', '![alt](img.png){#fig-1 width=50%}', '![alt](img.png){#fig-1 width=50%}'],
  ['inline-code-backtick', '含 `` `code` `` 反引号', '含 `` `code` `` 反引号'],
  ['escape-star', '转义 \\*非斜体\\* 测试', '转义 \\*非斜体\\* 测试'],
  ['dollar-mixed', '价格 $5 和公式 $x^2$ 混排', '价格 $5 和公式 $x^2$ 混排'],
  ['equation-single-line', '$$E = mc^2$$', '$$E = mc^2$$'],
  ['equation-multiline', '$$\n\\int_0^1 x^2\n$$', '$$\n\\int_0^1 x^2\n$$'],
  ['wikilink-plain', '[[文档名]]', '[[文档名]]'],
  ['wikilink-alias', '[[docs/a.md|别名]]', '[[docs/a.md|别名]]'],
  ['wikilink-anchor', '[[文档#章节]]', '[[文档#章节]]'],
  ['citation', '引文 [@smith2020] 测试', '引文 [@smith2020] 测试'],
  ['citation-multi', '[see @a; @b, p. 3]', '[see @a; @b, p. 3]'],
  ['html-comment-inline', '注释 <!-- 内联 --> 测试', '注释 <!-- 内联 --> 测试'],
  ['html-comment-block', '<!-- 块级注释独占一行 -->', '<!-- 块级注释独占一行 -->'],
  ['zwsp', '零宽​空格测试', '零宽​空格测试'],
  ['fullwidth-space', '　全角空格开头段落', '　全角空格开头段落'],
  ['entity-amp', 'AT&T 与 &amp; 实体', 'AT&T 与 &amp; 实体'],
  ['entity-lt', 'a < b 比较', 'a < b 比较'],
  ['list-in-quote', '> - 引用内列表\n> - 第二项', '> - 引用内列表\n> - 第二项'],
  ['trailing-spaces-line', '行尾空格   \n下一行', '行尾空格   \n下一行']
]

describe('有损形态对照（§2.3 A/B/C 类逐条）', () => {
  for (const [name, input, expected] of CASES) {
    it(name, () => {
      expect(lossyRoundtrip(input)).toBe(expected)
    })
  }
})

describe('有损形态对照补充（实证探针附加用例）', () => {
  it('空链接行内跨括号 artifact：空标签链接被吞', () => {
    expect(lossyRoundtrip('空链接 []() 与空图片 ![]()')).toBe('空链接 &#91;&#93;() 与空图片 !')
  })

  it('行内图片语法 ![alt](img.png) 混排按链接处理并归一本地路径', () => {
    expect(lossyRoundtrip('x ![alt](img.png) y')).toBe('x ![alt](./img.png) y')
  })

  it('图片尖括号含空格路径有 title 时恢复尖括号', () => {
    expect(lossyRoundtrip('![alt](<my img.png> "t")')).toBe('![alt](<my img.png> "t")')
  })

  it('空公式块导出为空串', () => {
    expect(lossyRoundtrip('$$\n$$')).toBe('')
  })

  it('孤立分隔行按普通表格行保住字节（偏差收窄说明见解析器注释）', () => {
    expect(lossyRoundtrip('| --- |')).toBe('| --- |')
  })

  it('www 裸链经 https:// 前缀补全后命中最短形态，导出无损', () => {
    // AutoLink 导出规则：url === `https://${text}` 时输出裸文本（BARE_LINK export 实证）
    expect(lossyRoundtrip('www.example.com')).toBe('www.example.com')
  })

  it('有序列表后续编号重排为连续（实证 ord-3-7）', () => {
    expect(lossyRoundtrip('3. x\n7. y')).toBe('3. x\n4. y')
  })

  it('嵌套有序列表恒从 1 起编（实证 ord-nested）', () => {
    expect(lossyRoundtrip('1. a\n   5. nested\n   9. nested2')).toBe('1. a\n    1. nested\n    2. nested2')
  })

  it('bullet 列表项内容以数字+点开头时转义', () => {
    expect(lossyRoundtrip('- 1. not ordered')).toBe('- 1\\. not ordered')
  })

  it('表格对齐分隔行归一为 ---', () => {
    expect(lossyRoundtrip('| a | b |\n| :--- | ---: |\n| 1 | 2 |')).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |')
  })

  it('格式跨 atom 边界重开（实证 bold-eq 形态）', () => {
    expect(lossyRoundtrip('**粗体 $x$ 尾**')).toBe('**粗体** $x$ **尾**')
  })

  it('粗体包裹链接的 unclosable 形态（实证）', () => {
    expect(lossyRoundtrip('**bold [x](u) end**')).toBe('**bold** [**x**](u) **end**')
  })

  it('粗斜体嵌套导出为 *** 对称形态', () => {
    expect(lossyRoundtrip('***x***')).toBe('***x***')
  })

  it('行内粗体嵌套斜体', () => {
    expect(lossyRoundtrip('**bold *it* end**')).toBe('**bold *it* end**')
  })

  it('多行文本中的跨行星号不配对、转义导出', () => {
    expect(lossyRoundtrip('多行段内含*跨行星号\n未闭合斜体标记*')).toBe('多行段内含\\*跨行星号\n未闭合斜体标记\\*')
  })

  it('本地文件链接归一化为 ./ 前缀（实证）', () => {
    expect(lossyRoundtrip('[下载附件](assets/report%20final.pdf)')).toBe('[下载附件](./assets/report%20final.pdf)')
  })
})
