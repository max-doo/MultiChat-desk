// 编辑区网页标签 ↔ 侧边浏览器标签的双向移动编排（右键菜单与拖拽落位共用）
//
// 语义契约（两个方向对称）：
// - 目标侧用同一网址新开网页标签，标题/图标/缩放随快照预置，
//   网页重新加载（登录态因共享 Session 保留）；
// - 源侧为侧边浏览器面板时：多标签关闭源标签，只剩一个时导航回起始页（面板不被关闭）；
// - 源侧为编辑区标签时：直接 closeTab（网页标签无脏态确认）；
// - 目标侧创建失败（非 legacy/无网址/源已消失）时不动源标签，返回 false。
import {
  useWorkbenchStore,
  webTabIdOf,
  type KbBrowserTabSnapshot,
  type WorkbenchTabInsertTarget
} from '../../store/workbenchStore'
import { nextFreeId } from '../../../../shared/utils/freeLayout'
import { createKbBrowserBinding } from './panels/browser/kbBrowserPanelStore'

/**
 * 把侧边浏览器面板中的某个标签移到编辑区标签栏。
 * insertTarget 缺省时沿用 openWebTab 默认落位（当前活动标签之后）。
 * 返回是否成功落位。
 */
export function moveKbBrowserTabToEditor(
  tabId: string,
  insertTarget?: WorkbenchTabInsertTarget
): boolean {
  const store = useWorkbenchStore.getState()
  // tabId 由 nextFreeId 生成、全局唯一：直接扫描面板切片定位所属面板，
  // 拖拽链路无需额外传递面板身份（多浏览器面板实例同样正确）。
  let sourcePanelId: string | null = null
  let sourceTab: KbBrowserTabSnapshot | null = null
  for (const [panelId, snapshot] of Object.entries(store.panelBrowser)) {
    const hit = snapshot.tabs.find((t) => t.id === tabId)
    if (hit) {
      sourcePanelId = panelId
      sourceTab = hit
      break
    }
  }
  if (!sourcePanelId || !sourceTab) return false
  const url = sourceTab.url.trim()
  if (!url) return false

  const newPath = store.openWebTab(url, {
    insertTarget,
    seed: {
      title: sourceTab.title || undefined,
      favicon: sourceTab.favicon,
      zoomFactor: sourceTab.zoomFactor
    }
  })
  if (!newPath) return false

  const binding = createKbBrowserBinding(sourcePanelId)
  const paneNow = binding.reader.getPane()
  if (!paneNow) return true
  if (paneNow.tabs.length > 1) {
    binding.actions.webCloseTab(tabId)
  } else {
    binding.actions.webNavigateTab(tabId, '', 'user')
  }
  return true
}

/**
 * 把编辑区网页标签移到侧边浏览器面板（「移到侧边栏」菜单与拖拽落位共用）。
 * panelId 为 null 时经 ensureBrowserPanel 创建/收编浏览器面板（右键菜单路径）；
 * 拖拽落位时传入目标面板 id，insertIndex 指定在面板标签条中的插入位置（缺省追加）。
 * 返回是否成功落位。
 */
export function moveEditorWebTabToKbBrowser(
  tabPath: string,
  panelId: string | null,
  insertIndex?: number
): boolean {
  const store = useWorkbenchStore.getState()
  const snapshot = store.editorWebTabs[webTabIdOf(tabPath)]
  const url = snapshot?.url?.trim() ?? ''
  if (!snapshot || !url) return false

  const targetPanelId = panelId ?? store.ensureBrowserPanel()
  if (!targetPanelId) return false
  // 面板存在但浏览器切片未播种（极端时序）时按空切片兜底，
  // ensureKbBrowserSeeded 幂等不会覆盖已落位的标签
  const paneSnapshot = store.panelBrowser[targetPanelId] ?? { tabs: [], activeTabId: '' }

  const tab: KbBrowserTabSnapshot = {
    id: nextFreeId('tab'),
    url,
    title: snapshot.title ?? '',
    isHibernated: false,
    hibernatedSnapshot: null
  }
  if (snapshot.favicon) tab.favicon = snapshot.favicon
  if (typeof snapshot.zoomFactor === 'number' && snapshot.zoomFactor !== 1) {
    tab.zoomFactor = snapshot.zoomFactor
  }
  const tabs = [...paneSnapshot.tabs]
  const clampedIndex =
    typeof insertIndex === 'number' ? Math.max(0, Math.min(insertIndex, tabs.length)) : tabs.length
  tabs.splice(clampedIndex, 0, tab)

  // 走 setPanelBrowser 通道（persistKbPanelsDebounced 落盘），
  // 直接 setState 绕过持久化会让重启后移动结果丢失
  useWorkbenchStore.getState().setPanelBrowser(targetPanelId, { tabs, activeTabId: tab.id })

  void store.closeTab(tabPath)
  return true
}
