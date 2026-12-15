// 知识库终端面板的宿主适配层（主/副双栏 redesign）
//
// 终端面板的标签状态落在 workbenchStore.panelTerminal[panelId]（持久化进
// workbench_kbPanels 快照），下层件（TerminalPaneContent）期望
// freeWorkbenchStore 的宿主契约。本文件把面板切片包装成 TerminalPaneHost：
// 标签操作逐一对齐 free.updateTerminalPane 语义；刻意裁剪与浏览器面板同原则——
// 无 Zen 最大化、无面板级关闭按钮（关闭语义由面板 chrome/dock 承担）。
//
// 关闭确认（dev-plan 终端生命周期一节）：槽位模型的「确认收益低」旧决策已撤销——
// 任意终端标签关闭（含非最后标签与 Ctrl+W）都经 host.confirmCloseTab 实时进程查询裁决，
// dev server 放在非活跃标签里关闭不再被静默杀死（与 free 模式分叉是有意取舍，
// 空闲标签查询为空直通，体验不变）。实现见 KbTerminalPanelContent 注入的 confirmCloseTab。
import { useWorkbenchStore, type KbTerminalSlotSnapshot } from '../../../../store/workbenchStore'
import { nextFreeId } from '../../../../../../shared/utils/freeLayout'
import type { FreeTerminalTab } from '../../../../../../shared/types/freeWorkbench'
import type { TerminalPaneHost } from '../../../pane-surfaces/terminal/terminalHostContext'

/** 面板终端的 host 键空间：与自由面板 id 天然隔离（kb-panel-{panelId}） */
export function kbTerminalPaneId(panelId: string): string {
  return `kb-panel-${panelId}`
}

function readSnapshot(panelId: string): KbTerminalSlotSnapshot | null {
  return useWorkbenchStore.getState().panelTerminal[panelId] ?? null
}

/** 面板首次创建时播种一个默认标签（幂等） */
export function ensureKbTerminalSeeded(panelId: string): void {
  const current = readSnapshot(panelId)
  if (current && current.tabs.length > 0) return
  const tab: FreeTerminalTab = { id: nextFreeId('term-tab'), shell: null, cwd: null }
  useWorkbenchStore.getState().setPanelTerminal(panelId, { tabs: [tab], activeTabId: tab.id })
}

/**
 * 构造终端面板的 TerminalPaneHost。
 * 返回对象在调用处用 useMemo 固定引用（render 期新建会让下层 effect 反复重跑）。
 * confirmCloseTab 由面板内容组件挂载后注入（关闭确认的实时进程查询在组件内实现）。
 */
export function createKbTerminalHost(
  panelId: string,
  confirmCloseTab?: (tabId: string, isLastTab: boolean) => Promise<boolean>
): TerminalPaneHost {
  // 最后一个标签关闭 = 会话终结：面板是用户不动产布局，不能像 free 那样
  // 摧毁面板本身；经确认后重置回一个全新默认标签——PTY 会话终结语义保留。
  const resetToFreshTab = (): void => {
    const tab: FreeTerminalTab = { id: nextFreeId('term-tab'), shell: null, cwd: null }
    useWorkbenchStore.getState().setPanelTerminal(panelId, { tabs: [tab], activeTabId: tab.id })
  }
  return {
    updateTerminalPane: (_paneId, patch) => {
      const current = readSnapshot(panelId)
      if (!current) return
      useWorkbenchStore.getState().setPanelTerminal(panelId, {
        tabs: patch.tabs ?? current.tabs,
        activeTabId: patch.activeTabId ?? current.activeTabId
      })
    },
    closePane: resetToFreshTab,
    supportsMaximize: false,
    usePaneMaximized: () => false,
    toggleMaximize: () => undefined,
    clearMaximizeIfActive: () => false,
    supportsPaneClose: false,
    supportsWorkspacePicker: false,
    // 面板无摧毁语义：最后标签关闭同样经实时进程查询确认（覆盖「面板级+任意标签级」
    // 契约的终端标签部分），确认后退化重置；未注入确认器时维持旧重置语义（防御初始化时序窗口）。
    requestCloseConfirm: () => {
      if (!confirmCloseTab) {
        resetToFreshTab()
        return
      }
      const tabs = readSnapshot(panelId)?.tabs ?? []
      void confirmCloseTab(tabs[0]?.id ?? '', true).then((proceed) => {
        if (proceed) resetToFreshTab()
      })
    },
    confirmCloseTab,
    writeTabSessionId: (tabId, sessionId) => {
      const current = readSnapshot(panelId)
      if (!current) return
      if (!current.tabs.some((t) => t.id === tabId)) return
      useWorkbenchStore.getState().setPanelTerminal(panelId, {
        ...current,
        tabs: current.tabs.map((t) => (t.id === tabId ? { ...t, sessionId } : t))
      })
    },
    preferredVaultPath: () => useWorkbenchStore.getState().workspacePath,
    workspaceCwds: () => {
      const workspacePath = useWorkbenchStore.getState().workspacePath
      return workspacePath ? [workspacePath] : []
    }
  }
}
