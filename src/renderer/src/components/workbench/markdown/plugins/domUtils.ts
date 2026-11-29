/**
 * UX 插件族共享的 DOM / PM 委托工具。
 *
 * 新内核的 inline 原子与 styled inline 均由 BlockNote React 的
 * InlineContentWrapper 承载：`<span data-inline-content-type=… data-<kebab>>`。
 * core 的 propsToDataAttributes 只为非默认 prop 输出 `data-<kebab>` 属性
 * （实证 dist/schema/dataAttributes.ts：`camelToDataKebab` = `data-` + 驼峰转连字符），
 * 因此布尔 false / 空字符串 / undefined 的 prop 在 DOM 上缺席——读取方按
 * schema 默认值还原。事件委托以这些属性为锚。
 */

/** 读取 inline 包装元素的 prop 属性；缺席时返回 undefined（调用方套 schema 默认值） */
export function readInlineProp(wrapper: Element, prop: string): string | undefined {
  const kebab = prop.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()
  const value = wrapper.getAttribute(`data-${kebab}`)
  return value === null ? undefined : value
}

/** 向上寻找最近的指定类型 inline 包装元素，必须仍在 root 内 */
export function closestInlineWrapper(
  target: EventTarget | null,
  type: string,
  root: HTMLElement
): HTMLElement | null {
  if (!(target instanceof Element)) return null
  const wrapper = target.closest(`[data-inline-content-type="${type}"]`)
  if (!(wrapper instanceof HTMLElement) || !root.contains(wrapper)) return null
  return wrapper
}

/**
 * 把 DOM 元素映射为 ProseMirror 节点位置。
 * 原子 inline / 原子块的 NodeView 包装不是 PM 管理的文本内容 DOM，
 * 包装元素本身落在节点位置上，posAtDOM 以它为参照；失败时返回 null。
 */
export function posAtDomElement(
  view: {
    posAtDOM: (node: Node, offset: number) => number
  },
  element: HTMLElement
): number | null {
  try {
    const pos = view.posAtDOM(element, 0)
    return pos >= 0 ? pos : null
  } catch {
    return null
  }
}
