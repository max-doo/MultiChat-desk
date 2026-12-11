// 浏览器面板缩放控制 hook（自由面板 / 侧边槽位 / 编辑区三宿主共用）
//
// 单一事实源：FreeWebTab.zoomFactor（store 持久化 + 跨 host 自动重置）。
// 输入收敛到 applyZoomStep/applyZoomReset：
//   1. webview 内 Ctrl+滚轮/捏合（guest 注入 → 主进程 → webview:zoom-gesture 事件）；
//   2. 宿主区（地址栏/标签条/边沿）Ctrl+滚轮（本 hook 挂载的 wheel 监听）；
//   3. 宿主区键盘（宿主命令通道 → useBrowserCommands 的 zoom 命令）；
//   4. 地址栏放大镜弹层按钮（消费方直接使用返回的 step/reset）。
import { useCallback, useEffect, type MutableRefObject, type RefObject } from 'react'
import type { WebTabStoreBinding } from './webTabStoreContext'
import { stepZoomFactor } from '../../../../../shared/utils/webZoom'

export interface BrowserZoomControls {
  applyZoomStep: (direction: 'in' | 'out', count?: number) => void
  applyZoomReset: () => void
}

/**
 * @param binding 面板绑定（reader 复核最新快照，actions 写 zoomFactor）
 * @param wcIdToTabRef 本宿主 wcId → tabId 映射（webview 内手势路由判据）
 * @param rootRef 宿主根节点：Ctrl+滚轮缩放监听挂载对象
 */
export function useBrowserZoom(
  binding: WebTabStoreBinding,
  wcIdToTabRef: MutableRefObject<Map<number, string>>,
  rootRef: RefObject<HTMLElement | null>
): BrowserZoomControls {
  const applyZoomStep = useCallback(
    (direction: 'in' | 'out', count = 1): void => {
      const paneNow = binding.reader.getPane()
      if (!paneNow) return
      const tabNow = paneNow.tabs.find((t) => t.id === paneNow.activeTabId)
      if (!tabNow) return
      let factor = tabNow.zoomFactor ?? 1
      for (let i = 0; i < Math.max(1, count); i += 1) {
        factor = stepZoomFactor(factor, direction)
      }
      binding.actions.webSetTabZoom(tabNow.id, factor)
    },
    [binding]
  )

  const applyZoomReset = useCallback((): void => {
    const paneNow = binding.reader.getPane()
    if (!paneNow) return
    const tabNow = paneNow.tabs.find((t) => t.id === paneNow.activeTabId)
    if (!tabNow) return
    if ((tabNow.zoomFactor ?? 1) !== 1) {
      binding.actions.webSetTabZoom(tabNow.id, 1)
    }
  }, [binding])

  // webview 内缩放手势（主进程 wcId 路由）：steps 为滚轮合并步数，action 为键盘方向
  useEffect(() => {
    const unsubscribe = window.api.onWebviewZoomGesture((data) => {
      const tabId = wcIdToTabRef.current.get(data.wcId)
      if (!tabId) return
      const paneNow = binding.reader.getPane()
      if (!paneNow) return
      if (!paneNow.tabs.some((t) => t.id === tabId)) return
      if (typeof data.steps === 'number' && data.steps !== 0) {
        const direction = data.steps < 0 ? 'in' : 'out'
        applyZoomStep(direction, Math.abs(data.steps))
        return
      }
      if (data.action === 'in' || data.action === 'out') {
        applyZoomStep(data.action)
      } else if (data.action === 'reset') {
        applyZoomReset()
      }
    })
    return unsubscribe
  }, [binding, wcIdToTabRef, applyZoomStep, applyZoomReset])

  // 宿主区（面板 chrome/边沿）Ctrl+滚轮缩放：与 Chrome 一致——光标在浏览器 UI 上同样生效。
  // webview 内的滚轮不进宿主 DOM，由 guest 注入链覆盖，两路互不重叠。
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    let accum = 0
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey) return
      event.preventDefault()
      accum += event.deltaY
      if (Math.abs(accum) >= 100) {
        applyZoomStep(accum > 0 ? 'out' : 'in')
        accum = 0
      }
    }
    root.addEventListener('wheel', onWheel, { passive: false })
    return () => root.removeEventListener('wheel', onWheel)
  }, [rootRef, applyZoomStep])

  return { applyZoomStep, applyZoomReset }
}
