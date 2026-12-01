/**
 * useDiffPillAnchorTop —— 审阅 pill 的动态定位 hook。
 *
 * pill 以 `position:absolute` 锚定编辑器根容器（不随滚动，悬浮于文档滚动区）。
 * 编辑器根的文档流顶部是格式工具栏，固定 top 偏移会压住工具栏按钮（端到端实测
 * pill rect 47–79px 与工具栏 46.5–78.5px 重叠）；因此 top 按滚动画布
 * `.wb-reader-canvas` 的实际顶缘动态计算，工具栏高度变化（缩放/未来改版）自动跟随。
 * 预览与源码（大文档降级通道）两个装配分支的 DOM 结构一致（编辑器根 → 画布），
 * 同一 hook 覆盖两侧。
 *
 * 时序关键：pill 是条件渲染（diff 计算完成后才 portal），hook 实例远早于 pill 元素存在——
 * 测量与 ResizeObserver 必须绑定到 pill 元素的挂载/卸载（callback ref），
 * 不能绑定到 hook 实例的 effect 生命周期（pill 出现时 effect 不重跑，定位永不生效）。
 */

import { useCallback, useRef, useState } from 'react'

export const DIFF_PILL_TOP_GAP_PX = 8

export interface DiffPillAnchor {
  /** 挂在 pill 根元素上的 callback ref：元素挂载时测量+建 observer，卸载时断开 */
  pillRef: React.RefCallback<HTMLDivElement>
  /** 相对定位上下文（编辑器根）的 top 偏移；未测得时为 null（回落 CSS 默认值） */
  top: number | null
}

export function useDiffPillAnchorTop(): DiffPillAnchor {
  const [top, setTop] = useState<number | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)

  const measureNode = useCallback((node: HTMLElement) => {
    const editorRoot = node.closest('[data-workbench-editor]')
    const canvas = editorRoot?.querySelector('.wb-reader-canvas')
    if (!(editorRoot instanceof HTMLElement) || !(canvas instanceof HTMLElement)) return
    const rootRect = editorRoot.getBoundingClientRect()
    const canvasRect = canvas.getBoundingClientRect()
    setTop(canvasRect.top - rootRect.top + DIFF_PILL_TOP_GAP_PX)
  }, [])

  // callback ref：随 pill 元素挂载/卸载精确绑定（条件渲染/portal 时序天然正确）。
  // 依赖链 measureNode → 稳定引用，避免每次渲染 detach/reattach 抖动。
  const pillRef = useCallback<React.RefCallback<HTMLDivElement>>(
    (node) => {
      observerRef.current?.disconnect()
      observerRef.current = null
      if (!node) return
      // 首帧直接测量 + ResizeObserver 的 initial-fire 双通道；
      // observer 跟随窗口缩放/工具栏高度变化持续重测。
      measureNode(node)
      if (typeof ResizeObserver === 'undefined') return
      const editorRoot = node.closest('[data-workbench-editor]')
      if (!(editorRoot instanceof HTMLElement)) return
      const observer = new ResizeObserver(() => measureNode(node))
    observer.observe(editorRoot)
      const canvas = editorRoot.querySelector('.wb-reader-canvas')
      if (canvas instanceof HTMLElement) observer.observe(canvas)
      observerRef.current = observer
    },
    [measureNode]
  )

  return { pillRef, top }
}
