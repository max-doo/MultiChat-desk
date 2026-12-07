// 外链统一路由：优先落在应用内浏览器容器，容器不可用时回退系统浏览器。
//
// 落地语义与 AI 面板外链（webview:open-browser-pane 转发后的处理）完全一致：
// - 自由工作台模式：复用第一个已存在的 web 面板加标签；无 web 面板回退系统
//   浏览器——不为一次外链点击静默创建面板/改变用户布局；
// - 文档工作台模式：openExternalInBrowserSlot 优先复用/创建侧边浏览器槽位，
//   槽位满了兜底编辑区网页标签，再不行回退系统浏览器；
// - 非 http(s) 链接与 quick/toolbar 等无主窗口上下文不处理（AI 面板链路在主进程
//   侧已做 http(s) 过滤，这里保留同等守卫供终端等渲染层调用方复用）。
//
// 调用方：App.tsx 的 webview:open-browser-pane 监听、终端面板的 Ctrl+点击链接。
import { useAppStore } from '../store/appStore'
import { useFreeWorkbenchStore } from '../store/freeWorkbenchStore'
import { useWorkbenchStore } from '../store/workbenchStore'

export function openExternalLinkInApp(url: string): void {
  const trimmed = url.trim()
  if (!/^https?:\/\//i.test(trimmed)) return
  const { currentPage: page, productMode: mode } = useAppStore.getState()
  if (page === 'main' && mode === 'free_workbench') {
    const fw = useFreeWorkbenchStore.getState()
    const webPaneId = Object.entries(fw.panes).find(([, pane]) => pane.type === 'web')?.[0]
    if (webPaneId) {
      fw.webAddTab(webPaneId, trimmed, 'user')
    } else {
      void window.api.openExternal(trimmed)
    }
    return
  }
  if (page === 'main' && mode === 'workbench') {
    if (!useWorkbenchStore.getState().openExternalInBrowserSlot(trimmed)) {
      void window.api.openExternal(trimmed)
    }
    return
  }
  void window.api.openExternal(trimmed)
}
