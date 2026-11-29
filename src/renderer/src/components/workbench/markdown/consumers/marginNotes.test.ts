/**
 * MarginNotes 旁注栏锚点 DOM 归并实证 —— collectAnnotationDomMap：
 * 对照原版「MarkNode 单遍扫描取首个非 fold-hidden 子节点 DOM」语义在
 * Decoration span 世界上的等价物。Node 环境用结构替身（仅消费 getAttribute）。
 * 布局测量/滚动跟随/折叠联动属真实 DOM 层，留 CDP 验收。
 */
import { describe, it, expect } from 'vitest'
import { vi } from 'vitest'

// store/宿主组件在模块加载时绑定 window/IPC 副作用——沿用 assemblySmoke 的 stub 模式隔离
vi.mock('../../../../store/workbenchStore', () => ({
  useWorkbenchStore: (selector?: (state: unknown) => unknown) =>
    selector ? selector({}) : {}
}))
vi.mock('../../../../store/annotationStore', () => ({
  useAnnotationStore: (selector?: (state: unknown) => unknown) =>
    selector ? selector({}) : {}
}))
vi.mock('../../../../store/appStore', () => ({
  useAppStore: (selector?: (state: unknown) => unknown) =>
    selector ? selector({}) : {}
}))

import { collectAnnotationDomMap } from './MarginNotes'

function fakeSpan(id: string | null): HTMLElement {
  return {
    getAttribute: (name: string) => (name === 'data-annotation-id' ? id : null)
  } as unknown as HTMLElement
}

describe('collectAnnotationDomMap（Decoration span → 锚点 DOM 映射）', () => {
  it('同 id 多 span 取首个未隐藏者；隐藏 span 跳过但不占位', () => {
    const hidden = fakeSpan('a1')
    const visible = fakeSpan('a1')
    const other = fakeSpan('a2')
    const spans = [hidden, visible, other]
    const isHidden = (el: HTMLElement): boolean => el === hidden
    const map = collectAnnotationDomMap(spans, isHidden)
    expect(map.get('a1')).toBe(visible)
    expect(map.get('a2')).toBe(other)
  })

  it('首个可见 span 即胜出（DOM 序保真，后续可见 span 不覆盖）', () => {
    const first = fakeSpan('a1')
    const second = fakeSpan('a1')
    const map = collectAnnotationDomMap([first, second], () => false)
    expect(map.get('a1')).toBe(first)
  })

  it('全部隐藏的标注不进映射（卡片不渲染，对照原版无锚点语义）', () => {
    const only = fakeSpan('a1')
    const map = collectAnnotationDomMap([only], () => true)
    expect(map.has('a1')).toBe(false)
  })

  it('缺 id 的 span 忽略；空输入产出空映射', () => {
    expect(collectAnnotationDomMap([fakeSpan(null)], () => false).size).toBe(0)
    expect(collectAnnotationDomMap([], () => false).size).toBe(0)
  })
})
