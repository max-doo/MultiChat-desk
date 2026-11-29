/**
 * headingFold 纯逻辑 headless 测试 —— 移植语义对照 Lexical 版 workbenchHeadingFold。
 * 覆盖：布局层级规则/签名记忆往返/结构签名/光标折叠目标解析/移出与展开判定。
 */
import { describe, it, expect } from 'vitest'
import {
  caretNeedsMoveOut,
  collectHeadingFoldSignatures,
  computeHeadingFoldLayout,
  foldStructureSignature,
  matchHeadingFoldSignatures,
  pruneCollapsedKeys,
  readHeadingFolds,
  rememberHeadingFolds,
  resolveCaretFoldTarget,
  unfoldAncestorsOf,
  clearRememberedHeadingFolds,
  type FoldBlockDescriptor
} from './headingFoldLogic'

function h(key: string, level: number, text = ''): FoldBlockDescriptor {
  return { key, level, text }
}

function p(key: string): FoldBlockDescriptor {
  return { key, level: null, text: '' }
}

describe('computeHeadingFoldLayout', () => {
  const blocks = [
    h('h1', 1, 'A'),
    p('p1'),
    h('h2', 2, 'B'),
    p('p2'),
    h('h2b', 2, 'C'),
    p('p3'),
    h('h1b', 1, 'D'),
    p('p4'),
    h('lonely', 1, 'L')
  ]

  it('层级管辖：下级标题/正文归入最近上级标题链', () => {
    const layout = computeHeadingFoldLayout(blocks, new Set())
    expect(layout.ancestorsByKey.get('h2')).toEqual(['h1'])
    expect(layout.ancestorsByKey.get('p2')).toEqual(['h1', 'h2'])
    expect(layout.ancestorsByKey.get('h2b')).toEqual(['h1'])
    expect(layout.ancestorsByKey.get('h1b')).toEqual([])
    expect(layout.ancestorsByKey.get('p4')).toEqual(['h1b'])
  })

  it('可折叠集 = 存在下属内容的标题（孤标题不可折叠）', () => {
    const layout = computeHeadingFoldLayout(blocks, new Set())
    expect(layout.foldableKeys.has('h1')).toBe(true)
    expect(layout.foldableKeys.has('h2')).toBe(true)
    expect(layout.foldableKeys.has('h2b')).toBe(true)
    expect(layout.foldableKeys.has('h1b')).toBe(true)
    expect(layout.foldableKeys.has('lonely')).toBe(false)
  })

  it('隐藏集：折叠标题的全部管辖块（含更深的标题），其他块不受影响', () => {
    const layout = computeHeadingFoldLayout(blocks, new Set(['h1']))
    expect(layout.hiddenKeys.has('p1')).toBe(true)
    expect(layout.hiddenKeys.has('h2')).toBe(true)
    expect(layout.hiddenKeys.has('p3')).toBe(true)
    expect(layout.hiddenKeys.has('h1')).toBe(false)
    expect(layout.hiddenKeys.has('p4')).toBe(false)
  })

  it('嵌套折叠：深级祖先折叠同样隐藏管辖块', () => {
    const layout = computeHeadingFoldLayout(blocks, new Set(['h2']))
    expect(layout.hiddenKeys.has('p2')).toBe(true)
    expect(layout.hiddenKeys.has('p1')).toBe(false)
    expect(layout.hiddenKeys.has('p3')).toBe(false)
  })

  it('sectionLastKeyByHeading：小节末尾为管辖最后一块', () => {
    const layout = computeHeadingFoldLayout(blocks, new Set())
    expect(layout.sectionLastKeyByHeading.get('h1')).toBe('p3')
    expect(layout.sectionLastKeyByHeading.get('h2')).toBe('p2')
    expect(layout.sectionLastKeyByHeading.get('h1b')).toBe('p4')
    expect(layout.sectionLastKeyByHeading.has('lonely')).toBe(false)
  })

  it('无标题文档：全部为空', () => {
    const layout = computeHeadingFoldLayout([p('a'), p('b')], new Set())
    expect(layout.foldableKeys.size).toBe(0)
    expect(layout.hiddenKeys.size).toBe(0)
  })
})

describe('签名记忆', () => {
  it('collect/match 往返：同签名多实例按出现序区分', () => {
    const blocks = [h('a1', 2, '重复'), h('a2', 2, '重复'), h('a3', 2, '重复')]
    const sigs = collectHeadingFoldSignatures(blocks, new Set(['a1', 'a3']))
    expect(sigs).toEqual([
      { level: 2, text: '重复', occurrence: 0 },
      { level: 2, text: '重复', occurrence: 2 }
    ])
    const matched = matchHeadingFoldSignatures(blocks, sigs)
    expect(Array.from(matched).sort()).toEqual(['a1', 'a3'])
  })

  it('级别不同不构成同一签名', () => {
    const blocks = [h('x', 1, 'T'), h('y', 2, 'T')]
    const sigs = collectHeadingFoldSignatures(blocks, new Set(['x']))
    expect(sigs).toEqual([{ level: 1, text: 'T', occurrence: 0 }])
    const matched = matchHeadingFoldSignatures(blocks, sigs)
    expect(matched.has('x')).toBe(true)
    expect(matched.has('y')).toBe(false)
  })

  it('remember/read 按 workspace+file 键位隔离；空签名不存', () => {
    rememberHeadingFolds('/w', 'a.md', [{ level: 1, text: 'T', occurrence: 0 }])
    rememberHeadingFolds('/w', 'b.md', [])
    expect(readHeadingFolds('/w', 'a.md')).toHaveLength(1)
    expect(readHeadingFolds('/w', 'b.md')).toEqual([])
    expect(readHeadingFolds('/other', 'a.md')).toEqual([])
    clearRememberedHeadingFolds('/w', 'a.md')
    expect(readHeadingFolds('/w', 'a.md')).toEqual([])
  })
})

describe('foldStructureSignature', () => {
  it('key 与 level 联合成签名；正文块 level 缺席', () => {
    const blocks = [h('a', 1), p('b'), h('c', 2)]
    expect(foldStructureSignature(blocks)).toBe('a1,b,c2')
  })

  it('文本变化不改签名（结构判据）', () => {
    const a = foldStructureSignature([h('x', 1, 'Hello')])
    const b = foldStructureSignature([h('x', 1, 'World')])
    expect(a).toBe(b)
  })

  it('增删块/级别变化改签名', () => {
    const base = foldStructureSignature([h('x', 1), p('y')])
    expect(foldStructureSignature([h('x', 1), p('y'), p('z')])).not.toBe(base)
    expect(foldStructureSignature([h('x', 2), p('y')])).not.toBe(base)
  })
})

describe('resolveCaretFoldTarget', () => {
  const blocks = [h('h1', 1), p('p1'), h('h2', 2), p('p2'), h('tail', 1)]
  const layout = computeHeadingFoldLayout(blocks, new Set())

  it('fold：光标块自身可折叠且未折叠 → 自身', () => {
    expect(resolveCaretFoldTarget('h1', layout, new Set(), 'fold')).toBe('h1')
  })

  it('fold：光标在正文 → 最近的未折叠祖先', () => {
    expect(resolveCaretFoldTarget('p2', layout, new Set(), 'fold')).toBe('h2')
  })

  it('fold：祖先已折叠时跳过它继续向上', () => {
    const collapsed = new Set(['h2'])
    expect(resolveCaretFoldTarget('p2', layout, collapsed, 'fold')).toBe('h1')
  })

  it('fold：无任何未折叠祖先时 null', () => {
    const collapsed = new Set(['h1', 'h2'])
    expect(resolveCaretFoldTarget('p2', layout, collapsed, 'fold')).toBe(null)
  })

  it('unfold：光标块自身已折叠 → 自身', () => {
    expect(resolveCaretFoldTarget('h1', layout, new Set(['h1']), 'unfold')).toBe('h1')
  })

  it('unfold：光标在隐藏正文 → 最近的已折叠祖先', () => {
    expect(resolveCaretFoldTarget('p2', layout, new Set(['h1']), 'unfold')).toBe('h1')
    expect(resolveCaretFoldTarget('p2', layout, new Set(['h2', 'h1']), 'unfold')).toBe('h2')
  })

  it('unfold：无已折叠祖先时 null', () => {
    expect(resolveCaretFoldTarget('p2', layout, new Set(), 'unfold')).toBe(null)
  })
})

describe('折叠协作判定', () => {
  const blocks = [h('h1', 1), p('p1'), h('h2', 2), p('p2')]
  const layout = computeHeadingFoldLayout(blocks, new Set())

  it('caretNeedsMoveOut：祖先链含目标标题', () => {
    expect(caretNeedsMoveOut('p2', 'h1', layout)).toBe(true)
    expect(caretNeedsMoveOut('p1', 'h2', layout)).toBe(false)
    expect(caretNeedsMoveOut('p2', 'h2', layout)).toBe(true)
  })

  it('unfoldAncestorsOf：展开全部已折叠祖先，返回是否有变化', () => {
    const collapsed = new Set(['h1', 'h2'])
    expect(unfoldAncestorsOf('p2', layout, collapsed)).toBe(true)
    expect(collapsed.size).toBe(0)
    expect(unfoldAncestorsOf('p2', layout, collapsed)).toBe(false)
  })

  it('pruneCollapsedKeys：剪除不再可折叠的 key', () => {
    const collapsed = new Set(['h1', 'ghost'])
    expect(pruneCollapsedKeys(collapsed, new Set(['h1']))).toBe(true)
    expect(Array.from(collapsed)).toEqual(['h1'])
    expect(pruneCollapsedKeys(collapsed, new Set(['h1']))).toBe(false)
  })
})
