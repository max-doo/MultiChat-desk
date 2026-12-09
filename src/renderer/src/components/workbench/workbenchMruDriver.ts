// 编辑区最近使用切换（Ctrl+Tab MRU）驱动注册表
//
// 背景：浏览器网页标签内按 Ctrl+Tab 时，按键被主进程保留键通道拦截后以
// webview:browser-command 回流宿主——此时焦点仍在 webview 内，MRU 弹窗后续的
// 方向键/松开 Ctrl 事件都到不了宿主 window 监听。因此编辑区宿主的命令处理
// 先 blur 聚焦的 webview，再经本注册表触发与标签栏快捷键同一实现的 MRU 驱动。
// WorkbenchTabBar 挂载时注册、卸载时注销；driver 返回 false 表示当前不可切换。

export type WorkbenchMruDriver = (reverse: boolean) => boolean

let registeredDriver: WorkbenchMruDriver | null = null

export function registerWorkbenchMruDriver(driver: WorkbenchMruDriver): void {
  registeredDriver = driver
}

export function unregisterWorkbenchMruDriver(driver: WorkbenchMruDriver): void {
  if (registeredDriver === driver) registeredDriver = null
}

/** 触发 MRU 切换弹窗；无驱动或不可切换时返回 false */
export function triggerWorkbenchMru(reverse: boolean): boolean {
  if (!registeredDriver) return false
  return registeredDriver(reverse)
}
