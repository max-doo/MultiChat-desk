// 浏览器面板共享标签动作（跨宿主复用的纯组装逻辑，无 React 依赖）

import type { FreeWebTab } from '../../../../../shared/types/freeWorkbench'
import type { WebTabActions, WebPaneSnapshotReader } from './webTabStoreContext'

/**
 * 关闭标签的统一语义（2026-12-02 用户裁决）：
 * - 多标签：直接关闭，无确认；
 * - 仅剩一个非起始页标签：复位回起始页（导航到空地址），面板保留；
 * - 起始页形态的末标签没有可关闭的内容，不动作。
 * 标签条关闭按钮、右键菜单与 Ctrl+W 命令通道共用同一实现，避免语义漂移。
 */
export function closeWebTabWithReset(
  actions: WebTabActions,
  reader: WebPaneSnapshotReader,
  tab: FreeWebTab
): void {
  const paneNow = reader.getPane()
  if (!paneNow) return
  if (paneNow.tabs.length <= 1) {
    if (!tab.url) return
    actions.webNavigateTab(tab.id, '', 'user')
    return
  }
  actions.webCloseTab(tab.id)
}
