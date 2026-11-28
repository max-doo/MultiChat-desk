// Office 离屏卸载的滚动位置记忆（设计文档 7.1 第四行）
//
// 非 activeTab 的 Office 标签在切走时随 React key 重挂自动卸载重型 DOM（docx-preview/
// pptx 整篇渲染），本 hook 补齐「仅留路径与滚动位置」契约中的滚动位置：
// - 滚动位置按比例（scrollTop/maxScroll）记忆，跨缩放/换列重排近似还原；
// - 记忆以 fileKey（文件路径）为键存模块级 Map，不持久化（会话内有效）；
// - 恢复在内容 ready 后分帧多次尝试——分页/图片渐高时滚动上限逐步到位，
//   接近目标或页面不够高即提前收尾（与 useWebviewLifecycle 滚动恢复同思路）。
import { useEffect, type RefObject } from 'react'

const memory = new Map<string, number>()

function readRatio(scroller: HTMLElement): number | null {
  const max = scroller.scrollHeight - scroller.clientHeight
  if (max <= 0) return null
  return scroller.scrollTop / max
}

function writeRatio(scroller: HTMLElement, ratio: number): boolean {
  const max = scroller.scrollHeight - scroller.clientHeight
  if (max <= 0) return true // 内容不够高视为已达终点
  scroller.scrollTop = Math.round(ratio * max)
  const current = readRatio(scroller)
  return current === null || Math.abs(current - ratio) < 0.01 || scroller.scrollTop >= max - 1
}

/**
 * @param fileKey 文件路径（null 时全部逻辑短路）
 * @param scrollerRef 滚动容器 ref
 * @param ready 内容是否渲染就绪（loading → ready 的跳变触发恢复尝试）
 */
export function useOfficeScrollMemory(
  fileKey: string | null,
  scrollerRef: RefObject<HTMLElement>,
  ready: boolean
): void {
  // 滚动位置持续写入记忆（passive + rAF 节流，零测量回读）
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!fileKey || !scroller) return
    let raf = 0
    const onScroll = (): void => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        const ratio = readRatio(scroller)
        if (ratio !== null) memory.set(fileKey, ratio)
      })
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      if (raf) cancelAnimationFrame(raf)
      // 卸载兜底：离屏卸载瞬间最后一段滚动未必触发过 scroll 事件
      const ratio = readRatio(scroller)
      if (ratio !== null) memory.set(fileKey, ratio)
    }
  }, [fileKey, scrollerRef])

  // 就绪后按记忆比例恢复（多轮尝试覆盖渐进排版；无记忆时零成本返回）
  useEffect(() => {
    if (!fileKey || !ready) return
    const ratio = memory.get(fileKey)
    if (typeof ratio !== 'number' || ratio <= 0) return
    let cancelled = false
    let attempts = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const tryRestore = (): void => {
      if (cancelled) return
      const scroller = scrollerRef.current
      if (!scroller) return
      attempts += 1
      if (writeRatio(scroller, ratio) || attempts >= 8) return
      timer = setTimeout(tryRestore, 400)
    }
    tryRestore()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [fileKey, ready, scrollerRef])
}
