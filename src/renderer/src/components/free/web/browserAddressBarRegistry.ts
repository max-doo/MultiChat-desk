// 地址栏控制注册表（paneId → 控制句柄）
//
// focus-address 命令（Ctrl+L/Alt+D/F6）从 useBrowserCommands 发出时，需要找到
// 所属宿主地址栏的输入框。BrowserAddressBar 挂载时注册、卸载时注销；
// 模块级单表——同一 paneId 在任何时刻只有一个宿主挂载（自由面板 LRU 休眠的是
// 标签 webview 而非地址栏本身；编辑区宿主表面恒挂载）。

export interface BrowserAddressBarControls {
  /** 聚焦地址栏输入框并全选 */
  focusInput: () => void
  /** 触发收藏当前页（Ctrl+D 命令通道，等同点击星标） */
  triggerBookmark: () => void
}

const registry = new Map<string, BrowserAddressBarControls>()

export function registerBrowserAddressBar(paneId: string, controls: BrowserAddressBarControls): void {
  registry.set(paneId, controls)
}

export function unregisterBrowserAddressBar(paneId: string, controls: BrowserAddressBarControls): void {
  // 仅注销同一实例——组件重建竞态下旧实例的卸载清理不得摘掉新实例的注册
  if (registry.get(paneId) === controls) registry.delete(paneId)
}

export function getBrowserAddressBarControls(paneId: string): BrowserAddressBarControls | undefined {
  return registry.get(paneId)
}
