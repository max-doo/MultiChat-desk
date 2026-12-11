// 知识库侧边栏实例 → webviewResourceGovernor 的可见性/热区输入桥（主/副双栏 redesign）
//
// 依赖方向约束（dev-plan「内存与资源治理」）：governor 保持 store 中立，
// 不反向 import workbenchStore——豁免判定所需的位置派生态与上传热区
// 全部由本桥经参数注入。注册在模块加载时执行（KbSidebarPanelsHost 静态引用），
// 早于任何 kb webview 挂载，治理面无空窗。
import { useWorkbenchStore } from '../../store/workbenchStore'
import { useAppStore } from '../../store/appStore'
import { registerKbGovernorProvider } from '../../services/webviewResourceGovernor'
import { kbBrowserPaneKey } from './panels/browser/kbBrowserPanelStore'

/** 上传/会话导航进行中的 AI 面板集合：脚本正在驱动页面，此时休眠会截断交互 */
const hotPanelIds = new Set<string>()

export function markKbPanelHot(panelId: string): void {
  hotPanelIds.add(panelId)
}

export function unmarkKbPanelHot(panelId: string): void {
  hotPanelIds.delete(panelId)
}

registerKbGovernorProvider(() => {
  const wb = useWorkbenchStore.getState()
  const app = useAppStore.getState()
  // 与 free 豁免同一口径：知识库页面真实在屏时「可见豁免」才成立——
  // 切去其他模式后 kb 面板退回普通 LRU 单位（快照保 URL/草稿/滚动，温备恢复）。
  const onScreen = app.currentPage === 'main' && app.productMode === 'workbench' && wb.sidebarOpen
  const panels = Object.values(wb.kbPanels).map((p) => ({ id: p.id, kind: p.kind, platform: p.platform }))

  const exemptPanelIds = new Set<string>()
  if (onScreen) {
    if (wb.kbPrimary.current) exemptPanelIds.add(wb.kbPrimary.current)
    if (wb.kbSecondary.open && wb.kbSecondary.activeId) {
      exemptPanelIds.add(wb.kbSecondary.activeId)
    }
  }
  // 热区单独成集：豁免粒度与可见性不同（面板级，脚本驱动跨平台卡不可截断）
  const hotPanelIdsAlive = new Set<string>()
  for (const panelId of hotPanelIds) {
    if (wb.kbPanels[panelId]) hotPanelIdsAlive.add(panelId)
  }

  // 浏览器面板活动标签键（exemptWebTabKeys 粒度对齐 free 的「活动标签才豁免」）：
  // 面板可见 + 标签是活动标签；温备标签不豁免，内存压力下可被强休。
  const exemptWebTabKeys = new Set<string>()
  if (onScreen) {
    for (const panel of panels) {
      if (panel.kind !== 'browser') continue
      if (!exemptPanelIds.has(panel.id)) continue
      const activeTabId = wb.panelBrowser[panel.id]?.activeTabId
      if (activeTabId) {
        exemptWebTabKeys.add(`${kbBrowserPaneKey(panel.id)}::${activeTabId}`)
      }
    }
  }

  return { panels, exemptPanelIds, hotPanelIds: hotPanelIdsAlive, exemptWebTabKeys }
})
