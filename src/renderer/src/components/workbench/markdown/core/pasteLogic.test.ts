/**
 * 粘贴链纯逻辑测试 —— 语义基准为既定粘贴链行为 + headless harness 实证。
 */
import { describe, expect, it } from 'vitest'
import {
  analyzeBareLinkPaste,
  analyzeEquationPaste,
  analyzeImagePaste,
  analyzeMarkdownLinkPaste,
  analyzeMarkdownPaste,
  analyzeMarkupPaste,
  decidePasteAction,
  hasFencedCodeBlock,
  isBareLinkOnly,
  sanitizeLatexEquation,
  splitEquationPaste
} from './pasteLogic'

describe('sanitizeLatexEquation', () => {
  it('行尾奇数反斜杠剥一个，偶数保留', () => {
    const bs = '\\'
    expect(sanitizeLatexEquation('a' + bs)).toBe('a')
    expect(sanitizeLatexEquation('a' + bs + bs)).toBe('a' + bs + bs)
    expect(sanitizeLatexEquation('a' + bs + bs + bs)).toBe('a' + bs + bs)
  })
  it('行尾无反斜杠不动', () => {
    expect(sanitizeLatexEquation('x^2')).toBe('x^2')
  })
  it('空行过滤 + 整体 trim', () => {
    expect(sanitizeLatexEquation('  a\n\n\nb  ')).toBe('a\nb')
  })
  it('行尾反斜杠后有空格时 trimEnd 后仍剥', () => {
    expect(sanitizeLatexEquation('a\\   ')).toBe('a')
  })
})

describe('splitEquationPaste', () => {
  it('不含 $$ 返回 null', () => {
    expect(splitEquationPaste('plain $x$ text')).toBeNull()
  })
  it('单行 $$x$$ 切片为公式段', () => {
    expect(splitEquationPaste('$$x^2$$')).toEqual([{ kind: 'equation', text: 'x^2' }])
  })
  it('多行公式块切片', () => {
    const text = '$$\na+b\\\nc-d\n$$'
    expect(splitEquationPaste(text)).toEqual([{ kind: 'equation', text: 'a+b\nc-d' }])
  })
  it('文本与公式混排保序切片', () => {
    const text = '前文\n$$x$$\n后文'
    expect(splitEquationPaste(text)).toEqual([
      { kind: 'text', text: '前文' },
      { kind: 'equation', text: 'x' },
      { kind: 'text', text: '后文' }
    ])
  })
  it('未闭合 $$ 返回 null（放行防吞文本）', () => {
    expect(splitEquationPaste('$$\n未闭合')).toBeNull()
  })
  it('空公式行回退为文本且无公式节点 → null', () => {
    expect(splitEquationPaste('$$\n$$')).toBeNull()
  })
  it('纯空白文本段被过滤', () => {
    expect(splitEquationPaste('   \n$$x$$')).toEqual([{ kind: 'equation', text: 'x' }])
  })
  it('前导空白行 $$ 起始仍识别（trimStart）', () => {
    expect(splitEquationPaste('  $$x$$')).toEqual([{ kind: 'equation', text: 'x' }])
  })
  it('行尾奇数反斜杠在切片内剥除', () => {
    expect(splitEquationPaste('$$a\\$$')).toEqual([{ kind: 'equation', text: 'a' }])
  })
})

describe('analyzeEquationPaste', () => {
  it('不含 $ 返回 null', () => {
    expect(analyzeEquationPaste('plain text')).toBeNull()
  })
  it('货币 $100 不误吞（最终无公式节点）', () => {
    expect(analyzeEquationPaste('价格是 $100 美元')).toBeNull()
  })
  it('整板行内公式经 markdown 导入产出 inlineEquation 并接管', () => {
    const result = analyzeEquationPaste('看公式 $x^2$ 结束')
    expect(result).not.toBeNull()
    expect(result!.segments).toHaveLength(1)
    const seg = result!.segments[0]
    expect(seg.kind).toBe('markdown')
    if (seg.kind === 'markdown') {
      const para = seg.blocks[0]
      expect(para.kind).toBe('paragraph')
      if (para.kind === 'paragraph') {
        expect(para.content.some((inline) => inline.kind === 'inlineEquation')).toBe(true)
      }
    }
  })
  it('$$ 切片：公式段直出 equation，文本段走 irParse', () => {
    const result = analyzeEquationPaste('前文\n$$x\\\ny$$\n后文')
    expect(result).not.toBeNull()
    expect(result!.segments.map((s) => s.kind)).toEqual(['markdown', 'equation', 'markdown'])
    const eq = result!.segments[1]
    if (eq.kind === 'equation') {
      expect(eq.latex).toBe('x\ny')
    }
  })
  it('未闭合 $$ 时 fallback 整板导入；无公式节点则放行', () => {
    expect(analyzeEquationPaste('$$\n未闭合 text')).toBeNull()
  })
  it('未闭合 $$ 但前文含行内公式仍接管（fallback 语义）', () => {
    const result = analyzeEquationPaste('$x$ 与 $$\n未闭合')
    expect(result).not.toBeNull()
    expect(result!.segments).toHaveLength(1)
    expect(result!.segments[0].kind).toBe('markdown')
  })
})

describe('analyzeImagePaste', () => {
  const png = { type: 'image/png', name: 'a.png' }
  const jpg = { type: 'image/jpeg', name: 'b.jpg' }
  const pdf = { type: 'application/pdf', name: 'c.pdf' }
  it('空文件列表返回 null', () => {
    expect(analyzeImagePaste([])).toBeNull()
  })
  it('非图片文件返回 null（放行默认拖拽/粘贴）', () => {
    expect(analyzeImagePaste([pdf])).toBeNull()
  })
  it('image/* 命中接管', () => {
    const result = analyzeImagePaste([png])
    expect(result).not.toBeNull()
    expect(result!.images).toEqual([png])
    expect(result!.droppedNonImages).toEqual([])
  })
  it('混合文件：图片接管，非图片进 droppedNonImages（静默丢弃语义）', () => {
    const result = analyzeImagePaste([png, pdf, jpg])
    expect(result!.images).toEqual([png, jpg])
    expect(result!.droppedNonImages).toEqual([pdf])
  })
})

describe('analyzeMarkupPaste', () => {
  it('无语法命中返回 null', () => {
    expect(analyzeMarkupPaste({ text: 'plain text' })).toBeNull()
  })
  it('内部复制载荷直接放行', () => {
    expect(analyzeMarkupPaste({ text: '[^1]', hasInternalPayload: true })).toBeNull()
  })
  it('单行脚注引用 → inline 模式', () => {
    const result = analyzeMarkupPaste({ text: '[^1]' })
    expect(result).not.toBeNull()
    expect(result!.mode).toBe('inline')
    expect(result!.inlines).toEqual([{ kind: 'footnoteRef', id: '1' }])
  })
  it('单行含引用的短句 → inline 模式含周边文本', () => {
    const result = analyzeMarkupPaste({ text: '引自[^2]原文' })
    expect(result!.mode).toBe('inline')
    expect(result!.inlines!.some((inline) => inline.kind === 'footnoteRef')).toBe(true)
  })
  it('脚注定义块（含换行）→ block 模式', () => {
    const result = analyzeMarkupPaste({ text: '正文[^1]\n\n[^1]: 定义内容' })
    expect(result!.mode).toBe('block')
    expect(result!.blocks.some((block) => block.kind === 'footnoteDef')).toBe(true)
  })
  it('单行脚注定义 → block 模式（footnoteDef 非段落，不走行内插入）', () => {
    const result = analyzeMarkupPaste({ text: '[^1]: 定义' })
    expect(result).not.toBeNull()
    expect(result!.mode).toBe('block')
    expect(result!.blocks[0].kind).toBe('footnoteDef')
  })
  it('引文粘贴接管', () => {
    const result = analyzeMarkupPaste({ text: '见 [@key2020] 所述' })
    expect(result).not.toBeNull()
    expect(result!.mode).toBe('inline')
    expect(result!.inlines!.some((inline) => inline.kind === 'citation')).toBe(true)
  })
  it('注释粘贴接管', () => {
    const result = analyzeMarkupPaste({ text: '文本 <!-- 批注 --> 尾' })
    expect(result).not.toBeNull()
    expect(result!.inlines!.some((inline) => inline.kind === 'comment')).toBe(true)
  })
  it('双链与文件嵌入粘贴接管（[[note]] inline / ![[file]] block）', () => {
    const wiki = analyzeMarkupPaste({ text: '见 [[我的笔记|别名]] 说明' })
    expect(wiki).not.toBeNull()
    expect(wiki!.mode).toBe('inline')
    expect(wiki!.inlines!.some((inline) => inline.kind === 'wikiLink')).toBe(true)

    const embed = analyzeMarkupPaste({ text: '![[demo.html]]' })
    expect(embed).not.toBeNull()
    expect(embed!.mode).toBe('block')
    expect(embed!.blocks[0].kind).toBe('fileEmbed')
  })
  it('无效引文 inner（无合法 citekey）不接管', () => {
    expect(analyzeMarkupPaste({ text: '[参考 @ 附录]' })).toBeNull()
    expect(analyzeMarkupPaste({ text: '[联系 a@b.com]' })).toBeNull()
  })
  it('粗筛命中但转换后无节点兜底放行', () => {
    expect(analyzeMarkupPaste({ text: '[@]' })).toBeNull()
  })
  it('互让：含可切片 $$ 时返回 null（交公式链）', () => {
    expect(analyzeMarkupPaste({ text: '$$x$$\n[^1]' })).toBeNull()
  })
  it('含 $$ 但切片失败（未闭合）不互让', () => {
    const result = analyzeMarkupPaste({ text: '[^1] 与 $$未闭合' })
    expect(result).not.toBeNull()
  })
})

describe('analyzeBareLinkPaste', () => {
  it('纯裸链文本接管', () => {
    const result = analyzeBareLinkPaste({ text: 'https://example.com' })
    expect(result).not.toBeNull()
    expect(result!.inlines).toEqual([
      {
        kind: 'link',
        text: [{ kind: 'text', text: 'https://example.com', marks: [] }],
        url: 'https://example.com',
        bare: true
      }
    ])
  })
  it('混排文本与裸链保序切片', () => {
    const result = analyzeBareLinkPaste({ text: '见 https://a.com 与尾' })
    expect(result).not.toBeNull()
    expect(result!.inlines[0]).toEqual({ kind: 'text', text: '见 ', marks: [] })
    const link = result!.inlines[1]
    expect(link.kind).toBe('link')
    if (link.kind === 'link') expect(link.bare).toBe(true)
  })
  it('多行间以 hardBreak(soft) 分隔', () => {
    const result = analyzeBareLinkPaste({ text: 'https://a.com\nhttps://b.com' })
    expect(result).not.toBeNull()
    expect(result!.inlines[1]).toEqual({ kind: 'hardBreak', style: 'soft' })
  })
  it('尾随标点剥除', () => {
    const result = analyzeBareLinkPaste({ text: 'https://a.com/x.' })
    expect(result).not.toBeNull()
    const link = result!.inlines[0]
    if (link.kind === 'link') {
      expect(link.url).toBe('https://a.com/x')
    }
    expect(result!.inlines[1]).toEqual({ kind: 'text', text: '.', marks: [] })
  })
  it('www. 前缀经 formatUrl 补全 https', () => {
    const result = analyzeBareLinkPaste({ text: 'www.a.com' })
    expect(result).not.toBeNull()
    const link = result!.inlines[0]
    if (link.kind === 'link') {
      expect(link.url).toBe('https://www.a.com')
    }
  })
  it('无裸链返回 null', () => {
    expect(analyzeBareLinkPaste({ text: 'plain text' })).toBeNull()
  })
  it('含 HTML 且非整板裸链 → 放行默认富文本', () => {
    expect(analyzeBareLinkPaste({ text: '见 https://a.com', html: '<b>x</b>' })).toBeNull()
  })
  it('含 HTML 但整板只有裸链 → 接管（豁免）', () => {
    const result = analyzeBareLinkPaste({ text: 'https://a.com', html: '<a href="https://a.com">https://a.com</a>' })
    expect(result).not.toBeNull()
  })
  it('HTML 为空白串视同无 HTML', () => {
    const result = analyzeBareLinkPaste({ text: '见 https://a.com', html: '   ' })
    expect(result).not.toBeNull()
  })
})

describe('isBareLinkOnly', () => {
  it('整板裸链（可多行多空格）', () => {
    expect(isBareLinkOnly('https://a.com')).toBe(true)
    expect(isBareLinkOnly('https://a.com\nhttps://b.com')).toBe(true)
    expect(isBareLinkOnly('  https://a.com  ')).toBe(true)
  })
  it('混排文本不是整板裸链', () => {
    expect(isBareLinkOnly('见 https://a.com')).toBe(false)
    expect(isBareLinkOnly('https://a.com 尾')).toBe(false)
  })
  it('无链接为 false', () => {
    expect(isBareLinkOnly('plain')).toBe(false)
    expect(isBareLinkOnly('')).toBe(false)
  })
})

describe('hasFencedCodeBlock（围栏识别粗筛）', () => {
  it('闭合反引号围栏命中', () => {
    expect(hasFencedCodeBlock('```yaml\na: 1\n```')).toBe(true)
  })
  it('闭合波浪围栏命中', () => {
    expect(hasFencedCodeBlock('~~~js\nlet x = 1\n~~~')).toBe(true)
  })
  it('未闭合围栏不命中', () => {
    expect(hasFencedCodeBlock('```yaml\na: 1')).toBe(false)
  })
  it('更长的闭合围栏仍闭合（CommonMark 长度配对）', () => {
    expect(hasFencedCodeBlock('```\nx\n````')).toBe(true)
  })
  it('反引号围栏 info 串含反引号不算开围栏（CommonMark）', () => {
    expect(hasFencedCodeBlock('```a`b\nx\n```')).toBe(false)
  })
  it('行首三个以内空格缩进的围栏有效', () => {
    expect(hasFencedCodeBlock('  ```\nx\n  ```')).toBe(true)
  })
  it('普通文本不命中', () => {
    expect(hasFencedCodeBlock('hello world\nsecond line')).toBe(false)
  })
})

describe('analyzeMarkdownPaste（围栏粘贴链）', () => {
  it('围栏文本产出 irParse 块序列且含 codeBlock', () => {
    const analysis = analyzeMarkdownPaste({ text: '```yaml\na: 1\nb: 2\n```' })
    expect(analysis).not.toBeNull()
    expect(analysis?.blocks.some((block) => block.kind === 'codeBlock')).toBe(true)
    const code = analysis?.blocks.find((block) => block.kind === 'codeBlock')
    expect(code && code.kind === 'codeBlock' ? code.codeText : '').toBe('a: 1\nb: 2')
    expect(code && code.kind === 'codeBlock' ? code.language : '').toBe('yaml')
  })
  it('内部复制载荷不接管（BN 内部复制走 html 管线）', () => {
    expect(analyzeMarkdownPaste({ text: '```\nx\n```', hasInternalPayload: true })).toBeNull()
  })
  it('无围栏文本不接管', () => {
    expect(analyzeMarkdownPaste({ text: 'plain text only' })).toBeNull()
  })
  it('混合内容整板解析（围栏触发器 + 其余文本照常 markdown 化）', () => {
    const analysis = analyzeMarkdownPaste({ text: '# 标题\n```\ncode\n```' })
    expect(analysis?.mode).toBe('block')
    expect(analysis?.blocks.some((block) => block.kind === 'heading')).toBe(true)
    expect(analysis?.blocks.some((block) => block.kind === 'codeBlock')).toBe(true)
  })
  it('显式 Markdown 语法全量经 irParse 接管（行内/块级分流）', () => {
    const inlineCases = [
      '运行 `pnpm run dev` 启动',
      '这是 ==高亮文本== 测试',
      'H<sub>2</sub>O 和 x<sup>2</sup>',
      '**粗体** *斜体* ~~删除~~'
    ]
    for (const sample of inlineCases) {
      const res = analyzeMarkdownPaste({ text: sample })
      expect(res).not.toBeNull()
      expect(res!.mode).toBe('inline')
      expect(res!.inlines?.length).toBeGreaterThan(0)
    }

    const blockCases: Array<[string, string]> = [
      ['> [!NOTE]\n> 提示内容', 'callout'],
      ['---', 'hr'],
      ['![示例图](./assets/a.png)', 'image'],
      ['## [2026] 年度总结', 'heading'],
      ['- [ ] 待办\n- [x] 已完成', 'listItem'],
      ['| A | B |\n| --- | --- |\n| 1 | 2 |', 'table'],
      ['<table><tr><th>A</th></tr><tr><td>1</td></tr></table>', 'htmlTable']
    ]
    for (const [sample, expectedKind] of blockCases) {
      const res = analyzeMarkdownPaste({ text: sample })
      expect(res).not.toBeNull()
      expect(res!.mode).toBe('block')
      expect(res!.blocks[0].kind).toBe(expectedKind)
    }
  })
  it('普通纯文本 / 代码片段 / 标识符下划线不误触发 Markdown 解析', () => {
    const plainSamples = [
      'Promise<Array<string>> 与 Map<K, V>',
      '请把 <div class="a"> 改成 <span>',
      '变量 foo_bar, _private, __init__, a_b_c',
      '数组 arr[0] 和 [TODO] 任务',
      'C:\\Users\\DMX\\notes\\test.md',
      '计算 2 * 3 * 4 和 *.tsx',
      '大约 ~100 到 ~200 元'
    ]
    for (const sample of plainSamples) {
      expect(analyzeMarkdownPaste({ text: sample })).toBeNull()
      expect(decidePasteAction({ text: sample }).kind).toBe('passthrough')
    }
  })
  it('富文本 HTML 剪贴板下的普通列表/文本让位给 HTML 管线', () => {
    expect(analyzeMarkdownPaste({ text: '1. 条目', html: '<ol><li>条目</li></ol>' })).toBeNull()
    expect(decidePasteAction({ text: '见 https://a.com', html: '<b>rich</b>' }).kind).toBe('passthrough')
  })
})

describe('analyzeMarkdownLinkPaste（Markdown 行内链接粘贴链）', () => {
  const linkText = '[mdpi.com](https://www.mdpi.com/2071-1050/18/8/4000/pdf)'

  it('单行链接 → inline 模式并产出 link inline', () => {
    const analysis = analyzeMarkdownLinkPaste({ text: linkText })
    expect(analysis).not.toBeNull()
    expect(analysis!.mode).toBe('inline')
    const link = analysis!.inlines!.find((inline) => inline.kind === 'link')
    expect(link?.kind).toBe('link')
    if (link?.kind === 'link') {
      expect(link.url).toBe('https://www.mdpi.com/2071-1050/18/8/4000/pdf')
      expect(link.text).toEqual([{ kind: 'text', text: 'mdpi.com', marks: [] }])
    }
  })

  it('链接与周边文本同段 → inline 模式保序', () => {
    const analysis = analyzeMarkdownLinkPaste({ text: '见 [mdpi.com](https://a.example) 所述' })
    expect(analysis!.mode).toBe('inline')
    const kinds = analysis!.inlines!.map((inline) => inline.kind)
    expect(kinds[0]).toBe('text')
    expect(kinds).toContain('link')
    expect(kinds[kinds.length - 1]).toBe('text')
  })

  it('多行链接文本 → block 模式', () => {
    const analysis = analyzeMarkdownLinkPaste({ text: '前文\n\n[mdpi.com](https://a.example)' })
    expect(analysis!.mode).toBe('block')
    expect(analysis!.blocks.some((block) => block.kind === 'paragraph')).toBe(true)
  })

  it('内部复制载荷放行默认（HTML 载荷还原链接）', () => {
    expect(analyzeMarkdownLinkPaste({ text: linkText, hasInternalPayload: true })).toBeNull()
  })

  it('无链接语法不接管', () => {
    expect(analyzeMarkdownLinkPaste({ text: 'https://a.example' })).toBeNull()
    expect(analyzeMarkdownLinkPaste({ text: 'plain [bracket] text' })).toBeNull()
  })

  it('粗筛命中但 irParse 未产出链接 → null', () => {
    expect(analyzeMarkdownLinkPaste({ text: '空链接 []( )' })).toBeNull()
  })

  it('空 URL / 空标签的链接语法不接管（避免固化为坏链接）', () => {
    expect(analyzeMarkdownLinkPaste({ text: '[mdpi.com](<>)' })).toBeNull()
    expect(analyzeMarkdownLinkPaste({ text: '[](https://a.example)' })).toBeNull()
  })
})

describe('decidePasteAction（互让协议组合）', () => {
  const png = { type: 'image/png', name: 'a.png' }
  const pdf = { type: 'application/pdf', name: 'c.pdf' }
  it('空输入放行', () => {
    expect(decidePasteAction({})).toEqual({ kind: 'passthrough' })
  })
  it('图片最优先（即使有文本）', () => {
    const decision = decidePasteAction({ files: [png], text: '$$x$$' })
    expect(decision.kind).toBe('image')
  })
  it('files 存在但无图片 → 整体放行（文本不再转换，对齐现状守卫）', () => {
    expect(decidePasteAction({ files: [pdf], text: '$$x$$' }).kind).toBe('passthrough')
    expect(decidePasteAction({ files: [pdf], text: '[^1]' }).kind).toBe('passthrough')
    expect(decidePasteAction({ files: [pdf], text: 'https://a.com' }).kind).toBe('passthrough')
  })
  it('公式链优先于语法链', () => {
    const decision = decidePasteAction({ text: '$$x$$\n[^1]' })
    expect(decision.kind).toBe('equation')
  })
  it('语法链优先于裸链（重叠内容）', () => {
    const decision = decidePasteAction({ text: 'https://a.com [^1]' })
    expect(decision.kind).toBe('markup')
  })
  it('Markdown 链接链优先于裸链（链接语法内部的 URL 不被裸链吞掉）', () => {
    const decision = decidePasteAction({ text: '[mdpi.com](https://a.com)' })
    expect(decision.kind).toBe('markdownlink')
  })
  it('裸链兜底', () => {
    const decision = decidePasteAction({ text: 'https://a.com' })
    expect(decision.kind).toBe('barelink')
  })
  it('内部复制载荷的链接文本放行默认（不以裸链接管）', () => {
    expect(
      decidePasteAction({ text: '[mdpi.com](https://a.com)', hasInternalPayload: true }).kind
    ).toBe('passthrough')
    expect(decidePasteAction({ text: 'https://a.com', hasInternalPayload: true }).kind).toBe(
      'passthrough'
    )
  })
  it('普通文本放行', () => {
    expect(decidePasteAction({ text: 'hello world' }).kind).toBe('passthrough')
  })
  it('代码块上下文排除全部文本链（图片链不受限）', () => {
    expect(decidePasteAction({ text: '$$x$$', context: 'codeBlock' }).kind).toBe('passthrough')
    expect(decidePasteAction({ text: '[^1]', context: 'inlineCode' }).kind).toBe('passthrough')
    expect(decidePasteAction({ text: 'https://a.com', context: 'link' }).kind).toBe('passthrough')
    expect(decidePasteAction({ files: [png], context: 'codeBlock' }).kind).toBe('image')
  })
  it('内部载荷 quirk 复刻：含 $ 被公式链截获，不含 $ 放行', () => {
    expect(decidePasteAction({ text: '文本 $x$ 公式', hasInternalPayload: true }).kind).toBe('equation')
    expect(decidePasteAction({ text: '[^1]', hasInternalPayload: true }).kind).toBe('passthrough')
  })
  it('HTML 富文本非整板裸链放行默认管线', () => {
    expect(decidePasteAction({ text: '见 https://a.com', html: '<b>x</b>' }).kind).toBe('passthrough')
  })
})
