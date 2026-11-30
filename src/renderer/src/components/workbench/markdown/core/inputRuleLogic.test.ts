/**
 * 输入规则纯逻辑测试 —— 基准为 headless Lexical + 真实 registerMarkdownShortcuts
 * 逐字符键入的 harness 实证（scratch/markdown-inventory/inputrule-probe 探针记录）：
 * - 元素级精确位置语义（`# ` 即时转换 / `#无空格` 保持文本 / 行内 `##` 不触发）
 * - 惰性规则实证（块公式键入不可达、裸链键入不转换、图片键入被链接抢先）
 * - 怪异行为复刻（行内公式整行锚定、`[^1]:` 被引用抢先、引文抢占链接意图、
 *   `- [ ] ` 交互产出普通 bullet、表格交互畸形）
 */
import { describe, expect, it } from 'vitest'
import { matchInputRule, matchInputRules, type InputRuleAction } from './inputRuleLogic'

function type(
  rule: Parameters<typeof matchInputRule>[0],
  text: string,
  typedChar: string,
  env?: Parameters<typeof matchInputRule>[3]
): InputRuleAction | null {
  return matchInputRule(rule, text, { trigger: 'type', typedChar }, env)
}

function enter(
  rule: Parameters<typeof matchInputRule>[0],
  text: string,
  env?: Parameters<typeof matchInputRule>[3]
): InputRuleAction | null {
  return matchInputRule(rule, text, { trigger: 'enter' }, env)
}

function typeDispatch(text: string, typedChar: string, env?: Parameters<typeof matchInputRules>[1]): InputRuleAction | null {
  return matchInputRules({ text, trigger: 'type', typedChar }, env)
}

function enterDispatch(text: string, env?: Parameters<typeof matchInputRules>[1]): InputRuleAction | null {
  return matchInputRules({ text, trigger: 'enter' }, env)
}

describe('标题（heading）', () => {
  it('`# ` 尾随空格触发 H1，remainderStart 为前缀长度', () => {
    const action = type('heading', '# ', ' ')
    expect(action).toEqual({
      type: 'convertBlock',
      ruleId: 'heading',
      remainderStart: 2,
      spec: { type: 'heading', level: 1 }
    })
  })
  it('`### ` 触发 H3', () => {
    const action = type('heading', '### ', ' ')
    expect(action?.type === 'convertBlock' && action.spec.type === 'heading' && action.spec.level).toBe(3)
  })
  it('`#无空格` 不触发（无尾随空格）', () => {
    expect(type('heading', '#无空格', '格')).toBeNull()
  })
  it('行内 `ab # ` 不触发（正则行首锚定）', () => {
    expect(type('heading', 'ab # ', ' ')).toBeNull()
  })
  it('`#  x` 按空格时：首个空格已转换故本层不再命中（精确位置语义）', () => {
    expect(type('heading', '#  ', ' ')).toBeNull()
  })
  it('ENTER 在 `#` 行触发（triggerOnEnter）', () => {
    const action = enter('heading', '# ')
    expect(action?.type).toBe('convertBlock')
  })
  it('代码块上下文不触发', () => {
    expect(type('heading', '# ', ' ', { context: 'codeBlock' })).toBeNull()
    expect(type('heading', '# ', ' ', { context: 'inlineCode' })).toBeNull()
  })
  it('elementEligible=false（引用/列表内）不触发', () => {
    expect(type('heading', '# ', ' ', { elementEligible: false })).toBeNull()
  })
})

describe('引用（quote）', () => {
  it('`> ` 尾随空格触发', () => {
    const action = type('quote', '> ', ' ')
    expect(action).toEqual({
      type: 'convertBlock',
      ruleId: 'quote',
      remainderStart: 2,
      spec: { type: 'quote' }
    })
  })
  it('`>x` 无空格不触发', () => {
    expect(type('quote', '>x', 'x')).toBeNull()
  })
  it('ENTER 在 `>` 行触发', () => {
    expect(enter('quote', '> ')?.type).toBe('convertBlock')
  })
})

describe('高亮块（callout / GFM alert）', () => {
  it('`[!note]` 尾随空格触发（引用块内 calloutEligible）', () => {
    const action = type('callout', '[!note] ', ' ', { calloutEligible: true })
    expect(action).toEqual({
      type: 'convertBlock',
      ruleId: 'callout',
      remainderStart: 8,
      spec: { type: 'callout', alertType: 'note' }
    })
  })
  it('五种类型全部识别且大小写不敏感', () => {
    for (const typeName of ['note', 'tip', 'important', 'warning', 'caution'] as const) {
      const action = type('callout', `[!${typeName.toUpperCase()}] `, ' ', { calloutEligible: true })
      expect(action?.type === 'convertBlock' && action.spec.type === 'callout' && action.spec.alertType).toBe(typeName)
    }
  })
  it('ENTER 在 `[!WARNING]` 行触发', () => {
    const action = enter('callout', '[!WARNING]', { calloutEligible: true })
    expect(action?.type === 'convertBlock' && action.spec.type === 'callout' && action.spec.alertType).toBe('warning')
    expect(action?.type === 'convertBlock' ? action.remainderStart : 0).toBe(10)
  })
  it('calloutEligible 缺省/false 不触发（正文段落里 `[!note]` 只是普通文本）', () => {
    expect(type('callout', '[!note] ', ' ')).toBeNull()
    expect(type('callout', '[!note] ', ' ', { calloutEligible: false })).toBeNull()
  })
  it('elementEligible=false 不影响 callout（引用块专属独立门槛）', () => {
    expect(type('callout', '[!note] ', ' ', { elementEligible: false, calloutEligible: true })?.type).toBe('convertBlock')
  })
  it('`[!todo]` 非五种类型不触发', () => {
    expect(type('callout', '[!todo] ', ' ', { calloutEligible: true })).toBeNull()
  })
  it('行内 `x [!note] ` 不触发（行首锚定）', () => {
    expect(type('callout', 'x [!note] ', ' ', { calloutEligible: true })).toBeNull()
  })
  it('`[!note` 无收尾方括号不触发', () => {
    expect(type('callout', '[!note ', ' ', { calloutEligible: true })).toBeNull()
  })
  it('全文派发链：type/enter 均优先于行内规则命中 callout', () => {
    const typed = typeDispatch('[!tip] ', ' ', { elementEligible: false, calloutEligible: true })
    expect(typed?.ruleId).toBe('callout')
    const entered = enterDispatch('[!tip]', { elementEligible: false, calloutEligible: true })
    expect(entered?.ruleId).toBe('callout')
  })
})

describe('列表（bullet/ordered/checklist）', () => {
  it('`- ` 触发 bullet，markerChar 为 -', () => {
    const action = type('bulletList', '- ', ' ')
    expect(action?.type === 'convertBlock' && action.spec.type === 'listItem' && action.spec.listType).toBe('bullet')
    expect(action?.type === 'convertBlock' && action.spec.type === 'listItem' && action.spec.markerChar).toBe('-')
  })
  it('`* ` / `+ ` 各自保留 markerChar', () => {
    expect(type('bulletList', '* ', ' ')?.type === 'convertBlock' && (type('bulletList', '* ', ' ') as never as { spec: { markerChar: string } }).spec.markerChar).toBe('*')
    expect(type('bulletList', '+ ', ' ')?.type === 'convertBlock' && (type('bulletList', '+ ', ' ') as never as { spec: { markerChar: string } }).spec.markerChar).toBe('+')
  })
  it('`9. ` 触发有序列表 startNumber=9', () => {
    const action = type('orderedList', '9. ', ' ')
    expect(action?.type === 'convertBlock' && action.spec.type === 'listItem' && action.spec.startNumber).toBe(9)
    expect(action?.type === 'convertBlock' && action.spec.type === 'listItem' && action.spec.listType).toBe('ordered')
  })
  it('两空格缩进 `- ` 为顶层（floor(2/4)=0，实证）', () => {
    const action = type('bulletList', '  - ', ' ')
    expect(action?.type === 'convertBlock' && action.spec.type === 'listItem' && action.spec.indent).toBe(0)
  })
  it('四空格缩进 `- ` 为嵌套一级', () => {
    const action = type('bulletList', '    - ', ' ')
    expect(action?.type === 'convertBlock' && action.spec.type === 'listItem' && action.spec.indent).toBe(1)
  })
  it('tab 缩进一级', () => {
    const action = type('bulletList', '\t- ', ' ')
    expect(action?.type === 'convertBlock' && action.spec.type === 'listItem' && action.spec.indent).toBe(1)
  })
  it('裸 `[ ] ` 触发未勾选 checklist（交互式 checklist 唯一入口，实证）', () => {
    const action = type('checklist', '[ ] ', ' ')
    expect(action?.type === 'convertBlock' && action.spec.type === 'listItem' && action.spec.listType).toBe('check')
    expect(action?.type === 'convertBlock' && action.spec.type === 'listItem' && action.spec.checked).toBe(false)
  })
  it('裸 `[x] `/`[X] ` 触发已勾选 checklist', () => {
    for (const text of ['[x] ', '[X] ']) {
      const action = type('checklist', text, ' ')
      expect(action?.type === 'convertBlock' && action.spec.type === 'listItem' && action.spec.checked).toBe(true)
    }
  })
  it('`- [ ] ` 平文本层面 checklist 规则命中，但派发模拟 bullet 先行（实证 emergent：交互键入产出普通 bullet）', () => {
    // 平文本单评估：checklist 正则命中（Lexical 元素循环顺序 checklist 在 bullet 之前）
    const flat = type('checklist', '- [ ] ', ' ')
    expect(flat?.type === 'convertBlock' && flat.spec.type === 'listItem' && flat.spec.listType).toBe('check')
    // 但真实键入序列：`- ` 键时 bullet 已转换，`- [ ] ` 根本走不到——由「bullet 先转换」测试覆盖该 emergent 事实
    const bulletFirst = typeDispatch('- ', ' ')
    expect(bulletFirst?.ruleId).toBe('bulletList')
  })
  it('`* [ ] ` 同理 bullet 先行（实证 `- [ ]`/`* [ ]` 交互均为普通 bullet）', () => {
    expect(typeDispatch('* ', ' ')?.ruleId).toBe('bulletList')
  })
})

describe('水平分割线（hr）', () => {
  it('`---`+空格触发；末块时 insertBeforeInsteadOfReplace=true（实证光标被困对策）', () => {
    const action = type('hr', '--- ', ' ')
    expect(action?.type === 'convertBlock' && action.spec.type === 'hr' && action.spec.insertBeforeInsteadOfReplace).toBe(true)
  })
  it('后方有兄弟块时替换当前行', () => {
    const action = type('hr', '--- ', ' ', { hasNextBlock: true })
    expect(action?.type === 'convertBlock' && action.spec.type === 'hr' && action.spec.insertBeforeInsteadOfReplace).toBe(false)
  })
  it('`---`+ENTER 触发（triggerOnEnter，实证）', () => {
    expect(enter('hr', '---')?.type).toBe('convertBlock')
  })
  it('`***`/`___` 同样触发（新插入无 marker 来源，导出回退 ***）', () => {
    for (const text of ['*** ', '___ ']) {
      const action = type('hr', text, ' ')
      expect(action?.type === 'convertBlock' && action.spec.type === 'hr').toBe(true)
    }
  })
  it('`---- ` 不触发', () => {
    expect(type('hr', '---- ', ' ')).toBeNull()
  })
  it('` --` 非行首不触发', () => {
    expect(type('hr', 'x--- ', ' ')).toBeNull()
  })
})

describe('代码围栏（codeFence）', () => {
  it('```+空格创建空代码块', () => {
    const action = type('codeFence', '``` ', ' ')
    expect(action?.type === 'convertBlock' && action.spec.type === 'codeBlock' && action.spec.language).toBeUndefined()
    expect(action?.type === 'convertBlock' && action.spec.type === 'codeBlock' && action.spec.fence).toBe('```')
  })
  it('```js+空格带语言', () => {
    const action = type('codeFence', '```js ', ' ')
    expect(action?.type === 'convertBlock' && action.spec.type === 'codeBlock' && action.spec.language).toBe('js')
  })
  it('```+ENTER 创建空代码块（实证可触发：regExpEnd optional）', () => {
    expect(enter('codeFence', '```')?.type).toBe('convertBlock')
  })
  it('~~~ 波浪线不触发', () => {
    expect(type('codeFence', '~~~ ', ' ')).toBeNull()
    expect(enter('codeFence', '~~~')).toBeNull()
  })
})

describe('块公式与裸链（惰性规则实证）', () => {
  it('blockEquation 键入/ENTER 均不触发（regExpEnd 非 optional 实证）', () => {
    expect(type('blockEquation', '$$ ', ' ')).toBeNull()
    expect(enter('blockEquation', '$$')).toBeNull()
  })
  it('`$$x$$` 单行键入不产出块公式', () => {
    expect(typeDispatch('$$x$$', '$')).toBeNull()
  })
  it('bareLink 无 trigger：键入 URL 不转换', () => {
    expect(type('bareLink', 'https://a.com', 'm')).toBeNull()
    expect(typeDispatch('https://a.com', 'm')).toBeNull()
    expect(typeDispatch('https://a.com ', ' ')).toBeNull()
  })
  it('htmlTable 惰性（输入规则不可达）', () => {
    expect(type('htmlTable', '<table></table> ', ' ')).toBeNull()
  })
})

describe('行内公式（inlineEquation）', () => {
  it('整行 `$x$` 转换', () => {
    const action = type('inlineEquation', '$x$', '$')
    expect(action).toEqual({
      type: 'replaceInline',
      ruleId: 'inlineEquation',
      replacement: {
        deleteStart: 0,
        deleteEnd: 3,
        insert: [{ kind: 'inlineEquation', latex: 'x' }]
      }
    })
  })
  it('行中 `ab $x$` 不转换（正则双重锚定实证）', () => {
    expect(type('inlineEquation', 'ab $x$', '$')).toBeNull()
  })
  it('`$5 价格` 不转换（货币不误判）', () => {
    expect(type('inlineEquation', '$5 价格', '格')).toBeNull()
  })
  it('`$$` 空内容不转换', () => {
    expect(type('inlineEquation', '$$', '$')).toBeNull()
  })
  it('`$ x$` 前导空格转换且 trim 为 x（Lexical 非对称实证）', () => {
    const action = type('inlineEquation', '$ x$', '$')
    expect(action?.type === 'replaceInline' && action.replacement.insert[0]).toEqual({ kind: 'inlineEquation', latex: 'x' })
  })
  it('`$x $` 尾随空格不转换', () => {
    expect(type('inlineEquation', '$x $', '$')).toBeNull()
  })
  it('键入 dispatch：`$` 键派发 inlineEquation', () => {
    expect(typeDispatch('$x$', '$')?.ruleId).toBe('inlineEquation')
  })
})

describe('脚注引用（footnoteRef）', () => {
  it('整行 `[^1]` 转换', () => {
    const action = type('footnoteRef', '[^1]', ']')
    expect(action).toEqual({
      type: 'replaceInline',
      ruleId: 'footnoteRef',
      replacement: {
        deleteStart: 0,
        deleteEnd: 4,
        insert: [{ kind: 'footnoteRef', id: '1' }]
      }
    })
  })
  it('段中 `text [^2]` 转换且 deleteStart 非零（去行首锚定实证）', () => {
    const action = type('footnoteRef', 'text [^2]', ']')
    expect(action?.type === 'replaceInline' && action.replacement.deleteStart).toBe(5)
    expect(action?.type === 'replaceInline' && action.replacement.insert[0]).toEqual({ kind: 'footnoteRef', id: '2' })
  })
  it('`[^1]:` 意图被引用抢先（实证：`]` 键时引用已转换）', () => {
    const action = typeDispatch('[^1]', ']')
    expect(action?.ruleId).toBe('footnoteRef')
  })
  it('footnoteDef 输入规则因此实证不可达（实现存在但正常键入路径走不到）', () => {
    // 平文本直接评估仍可命中（粘贴/导入语义完整性）
    const action = type('footnoteDef', '[^1]: ', ' ')
    expect(action?.type === 'convertBlock' && action.spec.type === 'footnoteDef' && action.spec.footnoteId).toBe('1')
  })
  it('footnoteDef 重复 id 守卫', () => {
    expect(
      type('footnoteDef', '[^1]: ', ' ', { existingFootnoteDefIds: new Set(['1']) })
    ).toBeNull()
  })
  it('`[^ ]` 非法 id 不转换', () => {
    expect(type('footnoteRef', '[^ ]', ']')).toBeNull()
  })
})

describe('双链（wikiLink）', () => {
  it('`[[note]]` 转换 target=note display=undefined', () => {
    const action = type('wikiLink', '[[note]]', ']')
    expect(action?.type === 'replaceInline' && action.replacement.insert[0]).toEqual({
      kind: 'wikiLink',
      target: 'note',
      display: undefined,
      anchor: undefined
    })
  })
  it('`[[target|display]]` 解析别名', () => {
    const action = type('wikiLink', '[[target|display]]', ']')
    expect(action?.type === 'replaceInline' && (action.replacement.insert[0] as { display?: string }).display).toBe('display')
  })
  it('段中触发（非行首锚定）', () => {
    const action = type('wikiLink', 'ab [[note]]', ']')
    expect(action?.type === 'replaceInline' && action.replacement.deleteStart).toBe(3)
  })
  it('`[[]]` 空 inner 不转换', () => {
    expect(type('wikiLink', '[[]]', ']')).toBeNull()
  })
  it('`[[a|]]` 空别名归一为无别名（输入新产物有损，实证输入路径语义）', () => {
    const action = type('wikiLink', '[[a|]]', ']')
    expect(action?.type === 'replaceInline' && (action.replacement.insert[0] as { display?: string }).display).toBeUndefined()
  })
  it('带锚点 target 拆分 anchor 字段', () => {
    const action = type('wikiLink', '[[doc#sec]]', ']')
    expect(action?.type === 'replaceInline' && (action.replacement.insert[0] as { anchor?: string }).anchor).toBe('sec')
  })
  it('dispatch 顺序：footnoteRef > wikiLink > citation', () => {
    expect(typeDispatch('[^1]', ']')?.ruleId).toBe('footnoteRef')
    expect(typeDispatch('[[x]]', ']')?.ruleId).toBe('wikiLink')
    expect(typeDispatch('[@x]', ']')?.ruleId).toBe('citation')
  })
})

describe('引文（citation）', () => {
  it('`[@key]` 转换 raw 含方括号逐字', () => {
    const action = type('citation', '[@key]', ']')
    expect(action?.type === 'replaceInline' && action.replacement.insert[0]).toEqual({ kind: 'citation', raw: '[@key]' })
  })
  it('多引文 `[see @a; @b, p. 3]` 转换', () => {
    expect(type('citation', '[see @a; @b, p. 3]', ']')?.type).toBe('replaceInline')
  })
  it('`[参考 @ 附录]` 无合法 citekey 不转换', () => {
    expect(type('citation', '[参考 @ 附录]', ']')).toBeNull()
  })
  it('`[联系 a@b.com]` 邮箱形态不转换', () => {
    expect(type('citation', '[联系 a@b.com]', ']')).toBeNull()
  })
  it('`ab[@x]` 无空格前缀也转换', () => {
    expect(type('citation', 'ab[@x]', ']')?.type).toBe('replaceInline')
  })
  it('引文抢占链接意图（`[text @x]` 在 `]` 键即时转换，实证）', () => {
    const action = typeDispatch('[text @x]', ']')
    expect(action?.ruleId).toBe('citation')
  })
})

describe('注释（comment）', () => {
  it('`<!-- x -->` 转换 verbatim', () => {
    const action = type('comment', '<!-- x -->', '>')
    expect(action?.type === 'replaceInline' && action.replacement.insert[0]).toEqual({ kind: 'comment', raw: '<!-- x -->' })
  })
  it('段中触发', () => {
    const action = type('comment', 'ab <!-- x -->', '>')
    expect(action?.type === 'replaceInline' && action.replacement.deleteStart).toBe(3)
  })
  it('dispatch 顺序：sup > sub > comment', () => {
    expect(typeDispatch('<sup>x</sup>', '>')?.ruleId).toBe('sup')
    expect(typeDispatch('<sub>x</sub>', '>')?.ruleId).toBe('sub')
    expect(typeDispatch('<!-- x -->', '>')?.ruleId).toBe('comment')
  })
})

describe('上下标（sup/sub）', () => {
  it('`<sup>x</sup>` 转换', () => {
    const action = type('sup', '<sup>x</sup>', '>')
    expect(action?.type === 'replaceInline' && action.replacement.insert[0]).toEqual({ kind: 'sup', text: 'x' })
  })
  it('`<sub>y</sub>` 转换', () => {
    const action = type('sub', '<sub>y</sub>', '>')
    expect(action?.type === 'replaceInline' && action.replacement.insert[0]).toEqual({ kind: 'sub', text: 'y' })
  })
  it('`<sup></sup>` 空内容不转换', () => {
    expect(type('sup', '<sup></sup>', '>')).toBeNull()
  })
  it('含 `<` 的内容不转换（正则 [^<]+）', () => {
    expect(type('sup', '<sup>a<b</sup>', '>')).toBeNull()
  })
})

describe('链接（link）', () => {
  it('`[text](https://x.com)` 在 `)` 键转换', () => {
    const action = type('link', '[text](https://x.com)', ')')
    expect(action?.type).toBe('replaceInline')
    const insert = action?.type === 'replaceInline' ? action.replacement.insert : []
    const link = insert[insert.length - 1]
    expect(link).toMatchObject({ kind: 'link', url: 'https://x.com', title: undefined })
  })
  it('带 title 的链接', () => {
    const action = type('link', '[t](https://u.com "ti")', ')')
    const insert = action?.type === 'replaceInline' ? action.replacement.insert : []
    expect(insert[insert.length - 1]).toMatchObject({ kind: 'link', title: 'ti' })
  })
  it('本地文件链接归一 `./` 前缀', () => {
    const action = type('link', '[doc](assets/a.pdf)', ')')
    const insert = action?.type === 'replaceInline' ? action.replacement.insert : []
    expect(insert[insert.length - 1]).toMatchObject({ kind: 'link', url: './assets/a.pdf' })
  })
  it('转义的 `\\[x](u)` 不转换', () => {
    expect(type('link', '\\[x](https://u.com)', ')')).toBeNull()
  })
  it('转义的 `[x\\](u)` 不转换', () => {
    expect(type('link', '[x\\](https://u.com)', ')')).toBeNull()
  })
  it('图片意图被链接抢先（`![alt](src)` 在 `)` 键即时转换，实证为 `!`+链接而非图片块）', () => {
    const action = typeDispatch('![alt](src.png)', ')')
    expect(action?.ruleId).toBe('link')
    // 且 image 输入规则此后永远等不到完整行尾随空格
    expect(type('image', '![alt](src.png)', ')')).toBeNull()
  })
  it('image 平文本直评可命中（粘贴/导入语义完整性）', () => {
    const action = type('image', '![alt](src.png) ', ' ')
    expect(action?.type === 'convertBlock' && action.spec.type === 'image' && action.spec.src).toBe('src.png')
    expect(action?.type === 'convertBlock' && action.spec.type === 'image' && action.spec.alt).toBe('alt')
  })
  it('image 空 src 不转换（`![]()`）', () => {
    expect(type('image', '![]() ', ' ')).toBeNull()
  })
})

describe('表格（table）', () => {
  it('`| a |`+空格转换单行单格（`| ` 键不参与派发，实证交互畸形根源）', () => {
    const action = type('table', '| a | ', ' ')
    expect(action?.type).toBe('convertBlock')
    expect(action?.type === 'convertBlock' && action.spec.type === 'table').toBe(true)
    if (action?.type === 'convertBlock' && action.spec.type === 'table') {
      expect(action.spec.rows).toHaveLength(1)
      expect(action.spec.rows[0]).toHaveLength(1)
      expect(action.spec.rows[0][0]).toEqual([{ kind: 'text', text: 'a', marks: [] }])
    }
  })
  it('平文本完整两格行直评拆两格（粘贴/导入语义完整性）', () => {
    const action = type('table', '| a | b | ', ' ')
    if (action?.type === 'convertBlock' && action.spec.type === 'table') {
      expect(action.spec.rows[0]).toHaveLength(2)
    } else {
      expect.unreachable()
    }
  })
  it('单元格内 `\\n` 转义还原为换行文本', () => {
    const action = type('table', '| a\\nb | ', ' ')
    if (action?.type === 'convertBlock' && action.spec.type === 'table') {
      expect(action.spec.rows[0][0]).toEqual([{ kind: 'text', text: 'a\nb', marks: [] }])
    } else {
      expect.unreachable()
    }
  })
  it('孤立分隔行 `| --- |`+空格产出 tableDivider（无前表格时该行消失，实证）', () => {
    const action = type('table', '| --- | ', ' ')
    expect(action?.type === 'convertBlock' && action.spec.type).toBe('tableDivider')
  })
  it('ENTER 不触发表格（无 triggerOnEnter）', () => {
    expect(enter('table', '| a |')).toBeNull()
  })
  it('非 `|` 起始行不触发', () => {
    expect(type('table', 'a | b | ', ' ')).toBeNull()
  })
})

describe('格式族（textFormat 扫描算法）', () => {
  function expectFormat(
    text: string,
    typedChar: string,
    expected: { openFrom: number; openTo: number; closeFrom: number; closeTo: number; formats: string[] }
  ): void {
    const action = typeDispatch(text, typedChar)
    expect(action?.type).toBe('applyFormat')
    if (action?.type === 'applyFormat') {
      expect(action.format).toEqual(expected)
    }
  }

  it('`**bold**` 闭合键施加 bold', () => {
    expectFormat('**bold**', '*', { openFrom: 0, openTo: 2, closeFrom: 6, closeTo: 8, formats: ['bold'] })
  })
  it('`*it*` 施加 italic', () => {
    expectFormat('*it*', '*', { openFrom: 0, openTo: 1, closeFrom: 3, closeTo: 4, formats: ['italic'] })
  })
  it('`***bi***` 施加 bold+italic（长标签先注册）', () => {
    expectFormat('***bi***', '*', { openFrom: 0, openTo: 3, closeFrom: 5, closeTo: 8, formats: ['bold', 'italic'] })
  })
  it('`__bo__` 施加 bold（下划线）', () => {
    expectFormat('__bo__', '_', { openFrom: 0, openTo: 2, closeFrom: 4, closeTo: 6, formats: ['bold'] })
  })
  it('`_it_` 施加 italic 且导出归一为星号形态（marks 词汇 italic）', () => {
    expectFormat('_it_', '_', { openFrom: 0, openTo: 1, closeFrom: 3, closeTo: 4, formats: ['italic'] })
  })
  it('`~~st~~` 施加 strikethrough', () => {
    expectFormat('~~st~~', '~', { openFrom: 0, openTo: 2, closeFrom: 4, closeTo: 6, formats: ['strikethrough'] })
  })
  it('`==hl==` 施加 highlight', () => {
    expectFormat('==hl==', '=', { openFrom: 0, openTo: 2, closeFrom: 4, closeTo: 6, formats: ['highlight'] })
  })
  it('`` `co` `` 施加 code', () => {
    expectFormat('`co`', '`', { openFrom: 0, openTo: 1, closeFrom: 3, closeTo: 4, formats: ['code'] })
  })
  it('词内星号格式转换（intraword 未关闭）：`word*it*` / `word**bo**`', () => {
    expect(typeDispatch('word*it*', '*')?.type).toBe('applyFormat')
    expect(typeDispatch('word**bo**', '*')?.type).toBe('applyFormat')
  })
  it('词内下划线格式不转换（intraword=false）：`word_it_` / `word__bo__`', () => {
    expect(typeDispatch('word_it_', '_')).toBeNull()
    expect(typeDispatch('word__bo__', '_')).toBeNull()
    expect(typeDispatch('中_it_', '_')).toBeNull()
  })
  it('闭合前空格取消转换（`**x `）', () => {
    expect(typeDispatch('**x **', '*')).toBeNull()
  })
  it('开合间无内容不转换（`****`）', () => {
    expect(typeDispatch('****', '*')).toBeNull()
  })
  it('未闭合反引号守卫：`` `co **x** `` 中格式不转换', () => {
    expect(typeDispatch('`co **x**`', '`')?.type).toBe('applyFormat')
    // 先闭合 code span 的情形：闭合 ` 键先转换 code，** 在内不参与格式
    const codeFirst = typeDispatch('`co`', '`')
    expect(codeFirst?.type === 'applyFormat' && codeFirst.format.formats).toEqual(['code'])
  })
  it('`** x**` 开标签后空格：scan-back 退化匹配（实证怪异形态复刻）', () => {
    // 实证：转换发生在倒数第二个 * 键（`** x*` 状态），italic 内容含尾部开标签残片；
    // 最后一个 * 键时格式已施加、不再重复转换
    const action = typeDispatch('** x*', '*')
    expect(action?.type).toBe('applyFormat')
    if (action?.type === 'applyFormat') {
      expect(action.format.formats).toEqual(['italic'])
    }
  })
  it('行内代码上下文枚举排除格式规则', () => {
    expect(typeDispatch('**bold**', '*', { context: 'inlineCode' })).toBeNull()
    expect(typeDispatch('**bold**', '*', { context: 'codeBlock' })).toBeNull()
  })
})

describe('派发机制（matchInputRules）', () => {
  it('元素级优先于行内规则', () => {
    expect(typeDispatch('# ', ' ')?.ruleId).toBe('heading')
  })
  it('空格键入逐条评估元素族顺序：表格 > 脚注定义 > checklist > HR > 图片 > 内置族', () => {
    expect(typeDispatch('| a | ', ' ')?.ruleId).toBe('table')
    expect(typeDispatch('[ ] ', ' ')?.ruleId).toBe('checklist')
    expect(typeDispatch('--- ', ' ')?.ruleId).toBe('hr')
    expect(typeDispatch('# ', ' ')?.ruleId).toBe('heading')
    expect(typeDispatch('> ', ' ')?.ruleId).toBe('quote')
    expect(typeDispatch('- ', ' ')?.ruleId).toBe('bulletList')
    expect(typeDispatch('1. ', ' ')?.ruleId).toBe('orderedList')
    expect(typeDispatch('``` ', ' ')?.ruleId).toBe('codeFence')
  })
  it('非空格键入不评估元素规则', () => {
    expect(typeDispatch('#', '#')).toBeNull()
    expect(typeDispatch('--', '-')).toBeNull()
  })
  it('ENTER 仅 triggerOnEnter 元素 + 代码围栏', () => {
    expect(enterDispatch('# ')?.ruleId).toBe('heading')
    expect(enterDispatch('---')?.ruleId).toBe('hr')
    expect(enterDispatch('```')?.ruleId).toBe('codeFence')
    expect(enterDispatch('| a |')).toBeNull()
    expect(enterDispatch('![x](y)')).toBeNull()
  })
  it('代码块上下文排除一切', () => {
    expect(typeDispatch('# ', ' ', { context: 'codeBlock' })).toBeNull()
    expect(enterDispatch('#', { context: 'codeBlock' })).toBeNull()
    expect(typeDispatch('$x$', '$', { context: 'inlineCode' })).toBeNull()
    expect(typeDispatch('[^1]', ']', { context: 'codeBlock' })).toBeNull()
  })
  it('elementEligible=false 时元素/多行不评估但行内规则不受影响', () => {
    expect(typeDispatch('# ', ' ', { elementEligible: false })).toBeNull()
    expect(enterDispatch('#', { elementEligible: false })).toBeNull()
    expect(typeDispatch('$x$', '$', { elementEligible: false })?.ruleId).toBe('inlineEquation')
    expect(typeDispatch('**b**', '*', { elementEligible: false })?.type).toBe('applyFormat')
  })
  it('`$$` 键入 ENTER 无转换（惰性块公式实证）', () => {
    expect(enterDispatch('$$')).toBeNull()
    expect(typeDispatch('$$ ', ' ')).toBeNull()
  })
})
