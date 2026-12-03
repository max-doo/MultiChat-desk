import { describe, it, expect } from 'vitest'
import { Text } from '@codemirror/state'
import { scanFenceRegions, buildFenceDecorations } from './sourceFenceHighlight'

function docOf(text: string): Text {
  return Text.of(text.split('\n'))
}

function textOf(doc: Text, from: number, to: number): string {
  return doc.sliceString(from, to)
}

describe('scanFenceRegions', () => {
  it('提取基本围栏的语言与内容区间（不含围栏行）', () => {
    const doc = docOf('# 标题\n```yaml\nkey: value\n```\n结尾')
    const regions = scanFenceRegions(doc)
    expect(regions).toHaveLength(1)
    expect(regions[0].language).toBe('yaml')
    expect(textOf(doc, regions[0].contentFrom, regions[0].contentTo)).toBe('key: value')
  })

  it('多行内容包含中间换行符', () => {
    const doc = docOf('```js\na();\nb();\n```')
    const regions = scanFenceRegions(doc)
    expect(textOf(doc, regions[0].contentFrom, regions[0].contentTo)).toBe('a();\nb();')
  })

  it('开围栏至多 3 空格缩进；4 空格不构成围栏', () => {
    const doc = docOf('   ```yaml\nkey: 1\n   ```')
    expect(scanFenceRegions(doc)).toHaveLength(1)
    const indented = docOf('    ```yaml\nkey: 1\n```')
    expect(scanFenceRegions(indented)).toHaveLength(0)
  })

  it('波浪线围栏成对匹配，不与反引号混配', () => {
    const doc = docOf('~~~yaml\nkey: 1\n~~~')
    const regions = scanFenceRegions(doc)
    expect(regions).toHaveLength(1)
    expect(textOf(doc, regions[0].contentFrom, regions[0].contentTo)).toBe('key: 1')

    const mixed = docOf('```yaml\nkey: 1\n~~~\n```')
    const mixedRegions = scanFenceRegions(mixed)
    // ~~~ 不是反引号围栏的闭围栏，整体直到 ``` 闭合，内容含 ~~~ 行
    expect(mixedRegions).toHaveLength(1)
    expect(textOf(mixed, mixedRegions[0].contentFrom, mixedRegions[0].contentTo)).toBe('key: 1\n~~~')
  })

  it('闭围栏长度必须不短于开围栏', () => {
    const doc = docOf('````yaml\nkey: 1\n```\nmore\n````')
    const regions = scanFenceRegions(doc)
    expect(regions).toHaveLength(1)
    expect(textOf(doc, regions[0].contentFrom, regions[0].contentTo)).toBe('key: 1\n```\nmore')
  })

  it('info 串取首个词为语言', () => {
    const doc = docOf('```yaml meta=data\nkey: 1\n```')
    expect(scanFenceRegions(doc)[0].language).toBe('yaml')
  })

  it('反引号 info 串含反引号时不构成开围栏（单行 ```code``` 不吞文档）', () => {
    const doc = docOf('```inline```\n普通段落\n```yaml\nkey: 1\n```')
    const regions = scanFenceRegions(doc)
    expect(regions).toHaveLength(1)
    expect(textOf(doc, regions[0].contentFrom, regions[0].contentTo)).toBe('key: 1')
  })

  it('未闭合围栏延伸到文末', () => {
    const doc = docOf('```yaml\nkey: 1\nkey2: 2')
    const regions = scanFenceRegions(doc)
    expect(regions).toHaveLength(1)
    expect(textOf(doc, regions[0].contentFrom, regions[0].contentTo)).toBe('key: 1\nkey2: 2')
  })

  it('空代码块不产生区间', () => {
    const doc = docOf('```yaml\n```\n下一段')
    expect(scanFenceRegions(doc)).toHaveLength(0)
  })

  it('多个围栏块各自独立', () => {
    const doc = docOf('```js\na\n```\ntext\n```yaml\nb\n```')
    const regions = scanFenceRegions(doc)
    expect(regions).toHaveLength(2)
    expect(regions[0].language).toBe('js')
    expect(regions[1].language).toBe('yaml')
  })
})

describe('buildFenceDecorations', () => {
  it('yaml 键/字符串/数字/布尔产出对应主题类区间', () => {
    const code = 'key: "str"\nnum: 4\nflag: false'
    const doc = docOf('```yaml\n' + code + '\n```')
    const regions = scanFenceRegions(doc)
    const decorations = buildFenceDecorations(doc, regions, [{ from: 0, to: doc.length }])
    expect(decorations.length).toBeGreaterThan(0)

    const byClass = new Map<string, string[]>()
    for (const d of decorations) {
      const list = byClass.get(d.className) ?? []
      list.push(textOf(doc, d.from, d.to))
      byClass.set(d.className, list)
    }
    expect(byClass.get('PlaygroundEditorTheme__tokenAttr')).toContain('key')
    expect(byClass.get('PlaygroundEditorTheme__tokenAttr')).toContain('num')
    expect(byClass.get('PlaygroundEditorTheme__tokenSelector')).toContain('"str"')
    expect(byClass.get('PlaygroundEditorTheme__tokenProperty')).toContain('4')
    expect(byClass.get('PlaygroundEditorTheme__tokenProperty')).toContain('false')
  })

  it('装饰区间偏移映射到文档绝对坐标', () => {
    const doc = docOf('前置段落\n\n```yaml\nkey: 1\n```')
    const regions = scanFenceRegions(doc)
    const decorations = buildFenceDecorations(doc, regions, [{ from: 0, to: doc.length }])
    const keyDeco = decorations.find((d) => textOf(doc, d.from, d.to) === 'key')
    expect(keyDeco).toBeDefined()
    expect(keyDeco!.from).toBeGreaterThan(0)
  })

  it('未知/空语言整块跳过', () => {
    const doc = docOf('```brainfuck\n++++\n```\n\n```\nplain\n```')
    const regions = scanFenceRegions(doc)
    expect(regions).toHaveLength(2)
    const decorations = buildFenceDecorations(doc, regions, [{ from: 0, to: doc.length }])
    expect(decorations).toHaveLength(0)
  })

  it('别名归一（yml 映射 yaml）', () => {
    const doc = docOf('```yml\nkey: 1\n```')
    const regions = scanFenceRegions(doc)
    const decorations = buildFenceDecorations(doc, regions, [{ from: 0, to: doc.length }])
    expect(decorations.length).toBeGreaterThan(0)
  })

  it('视口不相交的块被裁剪', () => {
    const doc = docOf('```yaml\nkey: 1\n```\n' + 'x\n'.repeat(50) + '```yaml\nkey2: 2\n```')
    const regions = scanFenceRegions(doc)
    expect(regions).toHaveLength(2)
    const visibleOnlyFirst = buildFenceDecorations(doc, regions, [
      { from: 0, to: regions[0].contentTo }
    ])
    expect(visibleOnlyFirst.length).toBeGreaterThan(0)
    expect(visibleOnlyFirst.every((d) => d.to <= regions[0].contentTo)).toBe(true)
  })

  it('输出区间有序且不重叠', () => {
    const code = 'a: "x"\nb: 2\nc: true\nd: "y"'
    const doc = docOf('```yaml\n' + code + '\n```')
    const regions = scanFenceRegions(doc)
    const decorations = buildFenceDecorations(doc, regions, [{ from: 0, to: doc.length }])
    for (let i = 1; i < decorations.length; i++) {
      expect(decorations[i].from).toBeGreaterThanOrEqual(decorations[i - 1].to)
    }
  })

  it('字符串 token 合并为单个区间', () => {
    const doc = docOf('```yaml\nkey: "value"\n```')
    const regions = scanFenceRegions(doc)
    const decorations = buildFenceDecorations(doc, regions, [{ from: 0, to: doc.length }])
    const stringDecos = decorations.filter((d) => d.className === 'PlaygroundEditorTheme__tokenSelector')
    expect(stringDecos).toHaveLength(1)
    expect(textOf(doc, stringDecos[0].from, stringDecos[0].to)).toBe('"value"')
  })
})
