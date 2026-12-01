// 知识库终端槽位的宿主适配层（槽位接入）
//
// 终端槽位的标签状态落在 workbenchStore.slotTerminal[slotId]（持久化进
// workbench_sidebarSlots 快照），下层件（FreeTerminalPaneContent）期望
// freeWorkbenchStore 的宿主契约。本文件把槽位切片包装成 TerminalPaneHost：
// 标签操作逐一对齐 free.updateTerminalPane 语义；刻意裁剪与浏览器槽位同原则——
// 无 Zen 最大化、无面板级关闭按钮（关闭语义由槽位 chrome 承担）。
import { useWorkbenchStore, type KbSlotId, type KbTerminalSlotSnapshot } from '../../store/workbenchStore'
import { nextFreeId } from '../../../../shared/utils/freeLayout'
import type { FreeTerminalTab } from '../../../../shared/types/freeWorkbench'
import type { TerminalPaneHost } from '../free/terminal/terminalHostContext'

/** 槽位终端的 pane id：与自由面板 id 键空间天然隔离 */
export function kbTerminalPaneId(slotId: KbSlotId): string {
  return `kb-terminal-${slotId}`
}

function readSnapshot(slotId: KbSlotId): KbTerminalSlotSnapshot | null {
  return useWorkbenchStore.getState().slotTerminal[slotId] ?? null
}

/** 槽位首次转终端类型时播种一个默认标签（幂等） */
export function ensureKbTerminalSeeded(slotId: KbSlotId): void {
  const current = readSnapshot(slotId)
  if (current && current.tabs.length > 0) return
  const tab: FreeTerminalTab = { id: nextFreeId('term-tab'), shell: null, cwd: null }
  useWorkbenchStore.getState().setSlotTerminal(slotId, { tabs: [tab], activeTabId: tab.id })
}

/**
 * 构造终端槽位的 TerminalPaneHost。
 * 返回对象在调用处用 useMemo 固定引用（render 期新建会让下层 effect 反复重跑）。
 */
export function createKbTerminalHost(slotId: KbSlotId): TerminalPaneHost {
  // 最后一个标签关闭 = 会话终结：知识库槽位是用户不动产布局，不能像 free 那样
  // 摧毁面板/槽位本身；映射为重置回一个全新默认标签——PTY 会话终结语义保留，
  // 不动产布局不动（Ctrl+W 收尾与点 × 行为一致）。
  const resetToFreshTab = (): void => {
    const tab: FreeTerminalTab = { id: nextFreeId('term-tab'), shell: null, cwd: null }
    useWorkbenchStore.getState().setSlotTerminal(slotId, { tabs: [tab], activeTabId: tab.id })
  }
  return {
    updateTerminalPane: (_paneId, patch) => {
      const current = readSnapshot(slotId)
      if (!current) return
      useWorkbenchStore.getState().setSlotTerminal(slotId, {
        tabs: patch.tabs ?? current.tabs,
        activeTabId: patch.activeTabId ?? current.activeTabId
      })
    },
    closePane: resetToFreshTab,
    supportsMaximize: false,
    toggleMaximize: () => undefined,
    clearMaximizeIfActive: () => false,
    supportsPaneClose: false,
    // 槽位无面板摧毁语义，下层最后标签关闭改走本入口后，退化为原重置行为——
    // 不会静默失效；槽位重置不动布局，确认收益低，与槽位 chrome 关闭按钮
    // （同样无确认）保持一致。
    requestCloseConfirm: resetToFreshTab,
    preferredVaultPath: () => useWorkbenchStore.getState().workspacePath,
    workspaceCwds: () => {
      const workspacePath = useWorkbenchStore.getState().workspacePath
      return workspacePath ? [workspacePath] : []
    }
  }
}
