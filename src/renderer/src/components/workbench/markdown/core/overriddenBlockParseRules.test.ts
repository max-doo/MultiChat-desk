/**
 * override 块的 HTML 解析规则继承（回归测试）。
 *
 * BlockNote 粘贴管线：markdown 文本 → HTML（`<ul><li><p>…</p></li></ul>`、`<pre><code>`）
 * → schema HTML 解析。override 块若只给 render/键盘语义，`parse`/`parseContent`/
 * `toExternalHTML` 会整体丢失，粘贴结果退化为普通段落（标题走未覆盖的默认 spec 所以仍正常）。
 */
import { describe, expect, it } from 'vitest'
import { defaultBlockSpecs } from '@blocknote/core'
import { createMarkdownBnExtensions } from './irBlockNote'

type SpecImplementation = {
  parse?: unknown
  parseContent?: unknown
  toExternalHTML?: unknown
  runsBefore?: string[]
  experimental_keyboard?: { splitKeepsType?: boolean; emptyEnterResets?: boolean }
}

const overrides = createMarkdownBnExtensions().blockOverrides

describe('override 块保留默认 HTML 解析规则', () => {
  for (const type of ['bulletListItem', 'numberedListItem', 'checkListItem', 'codeBlock'] as const) {
    it(`${type}: 继承默认 parse/parseContent 且保留外部导出`, () => {
      const impl = overrides[type].implementation as SpecImplementation
      const base = defaultBlockSpecs[type].implementation as SpecImplementation
      // parse/parseContent 是 HTML → 块的入口；toExternalHTML 经 createBlockSpec
      // 包装后引用必然不同，只断言存在（复制/导出仍产出原结构）
      expect(impl.parse).toBe(base.parse)
      expect(impl.parseContent).toBe(base.parseContent)
      expect(typeof impl.toExternalHTML).toBe('function')
    })
  }

  it('列表块键盘语义仍是 override 自带声明（不被默认实现覆盖）', () => {
    for (const type of ['bulletListItem', 'numberedListItem', 'checkListItem'] as const) {
      const impl = overrides[type].implementation as SpecImplementation
      expect(impl.experimental_keyboard).toEqual({ splitKeepsType: true, emptyEnterResets: true })
    }
  })

  it('checkListItem 保留 runsBefore（决定带勾选框的 <li> 归属）', () => {
    const impl = overrides.checkListItem.implementation as SpecImplementation
    expect(impl.runsBefore).toEqual(['bulletListItem'])
  })
})
