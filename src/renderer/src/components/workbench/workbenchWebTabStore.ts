// 编辑区网页标签的 store 适配层
//
// 编辑区网页标签的状态落在 workbenchStore 的标签切片（openTabs 中的 __web_tab__: 路径
// + editorWebTabs 快照表 + editorWebActiveId），但下层件（WebTabView/useWebTabLRU）
// 期望 free web 栈的操作契约。本文件把这一切片包装成 WebTabStoreBinding，
// 与侧边浏览器槽位的 kbBrowserSlotStore 同构——快照变换规则统一走 kbBrowserTabOps 纯函数。
//
// 与槽位适配器的差异：
// - 标签增删/激活走工作台标签动作（openWebTab/closeTab/activateTab），
//   由标签栏与宿主统一管理 activeWebviewTimes 打点与 Governor 标记（见 WorkbenchWebTabsHost）；
// - 绑定以 legacy pane 单例为目标（静态 getState 固定绑 legacy 实例）；
//   宿主组件保证只在 legacy 文档工作台挂载，自由组合文件面板不使用本适配器。
import {
  useWorkbenchStore,
  EDITOR_BROWSER_PANE_KEY,
  isWebTabPath,
  webTabIdOf,
  webTabPathOf
} from '../../store/workbenchStore'
import { markBrowserNavigation } from '../../services/browserHistoryBridge'
import type { WebTabStoreBinding } from '../pane-surfaces/web/webTabStoreContext'
import {
  applySnapshotHibernation,
  applySnapshotMeta,
  applySnapshotZoom,
  navigateSnapshot
} from './kbBrowserTabOps'

export { EDITOR_BROWSER_PANE_KEY }

/** 按 openTabs 中网页标签的排列顺序，从 editorWebTabs 取快照组装 pane 视图 */
function readEditorPane(): { tabs: import('../../store/workbenchStore').KbBrowserTabSnapshot[]; activeTabId: string } | null {
  const state = useWorkbenchStore.getState()
  if (!state.workspacePath) return null
  const tabs = state.openTabs
    .filter((t) => isWebTabPath(t.path))
    .map((t) => state.editorWebTabs[webTabIdOf(t.path)])
    .filter((t): t is NonNullable<typeof t> => Boolean(t))
  return { tabs, activeTabId: state.editorWebActiveId ?? '' }
}

/**
 * 构造编辑区网页标签的 WebTabStoreBinding。
 * 无参且幂等：内部全部读最新 getState，可安全共享单例或在调用处 useMemo 固定引用。
 */
export function createEditorBrowserBinding(): WebTabStoreBinding {
  return {
    actions: {
      webAddTab: (url, source = 'user', options) => {
        const state = useWorkbenchStore.getState()
        // 「在当前网页标签右侧新开」：页内 target=_blank 链接由这里进入，
        // after 锚定来源标签（openerTabId 传入时为来源路径），否则锚定当前活动标签
        const anchorPath = options?.openerTabId
          ? webTabPathOf(options.openerTabId)
          : state.activeTabPath
        state.openWebTab(url, { after: anchorPath, source })
      },
      webCloseTab: (tabId) => {
        void useWorkbenchStore.getState().closeTab(webTabPathOf(tabId))
      },
      webActivateTab: (tabId) => {
        void useWorkbenchStore.getState().activateTab(webTabPathOf(tabId))
      },
      webNavigateTab: (tabId, url, source = 'user') => {
        const trimmed = url.trim()
        markBrowserNavigation(EDITOR_BROWSER_PANE_KEY, tabId, source)
        useWorkbenchStore.getState().updateEditorWebTab(tabId, (tab) => navigateSnapshot(tab, trimmed))
      },
      webUpdateTabMeta: (tabId, meta) => {
        useWorkbenchStore.getState().updateEditorWebTab(tabId, (tab) => applySnapshotMeta(tab, meta))
      },
      webSetTabZoom: (tabId, zoomFactor) => {
        useWorkbenchStore.getState().updateEditorWebTab(tabId, (tab) => applySnapshotZoom(tab, zoomFactor))
      },
      webSetTabHibernation: (tabId, hibernated, snapshot) => {
        useWorkbenchStore
          .getState()
          .updateEditorWebTab(tabId, (tab) => applySnapshotHibernation(tab, hibernated, snapshot))
      },
      webReopenClosedTab: () => {
        // 编辑区重开统一走 reopenLastClosedTab（P0-7 已扩展网页标签快照重建）；
        // 接口同步返回布尔是乐观的：没有可恢复条目时快速失败
        const state = useWorkbenchStore.getState()
        if (!state.closedTabHistory.length) return false
        void state.reopenLastClosedTab()
        return true
      },
      webSetTabMuted: (tabId, muted) => {
        useWorkbenchStore.getState().updateEditorWebTab(tabId, (tab) =>
          (tab.audioMuted === true) === muted ? tab : { ...tab, audioMuted: muted }
        )
      },
      webMoveTab: (tabId, toIndex) => {
        // 编辑区网页标签本身就是编辑区标签栏的一员：移动 = 在 openTabs 里换序。
        // reorderTabs 的 pinned 约束天然约束网页标签（恒非 pinned）。
        const state = useWorkbenchStore.getState()
        const path = webTabPathOf(tabId)
        // toIndex 是网页标签序列内的索引（调用方视角）；换算到 openTabs 的
        // 目标路径——目标位置的非 pinned 标签即 reorderTabs 的锚点
        const webPaths = state.openTabs.filter((t) => isWebTabPath(t.path)).map((t) => t.path)
        const clamped = Math.max(0, Math.min(Math.trunc(toIndex), Math.max(0, webPaths.length - 1)))
        const anchorWebPath = webPaths[clamped]
        if (!anchorWebPath) return
        // 边界语义：拖到首位移到首个非 pinned 标签位置；末位移到最后一个非 pinned 标签
        state.reorderTabs(path, anchorWebPath)
      }
    },
    reader: {
      getPane: readEditorPane
    }
  }
}
