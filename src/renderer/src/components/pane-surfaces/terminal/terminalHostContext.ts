// 终端面板宿主参数化上下文（知识库槽位接入）
//
// TerminalPaneContent 原本硬编码 useFreeWorkbenchStore：标签状态、Zen 最大化、
// 确认弹层、cwd 回退、工作区清单全部直连自由工作台 store。
// 知识库侧边栏的终端槽位复用同一组件，但状态落在 workbenchStore 的槽位切片、
// 且无 Zen/面板关闭语义：本上下文把这些宿主差异抽象为注入式接口，
// 缺省实现即 freeWorkbenchStore 现状——自由工作台行为零变化，知识库侧替换适配器即可。
import { createContext, useContext, useMemo } from 'react'
import type { FreeTerminalPaneState } from '../../../../../shared/types/freeWorkbench'
import { findPreferredVaultPath, useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'

export interface TerminalPaneHost {
  updateTerminalPane: (paneId: string, patch: Partial<Pick<FreeTerminalPaneState, 'tabs' | 'activeTabId'>>) => void
  /** 关闭最后一个标签时的面板级语义：free=关闭面板（经确认弹层），知识库=关闭终端槽位 */
  closePane: (paneId: string) => void
  /** Zen 最大化支持：free 全功能；知识库槽位无 Zen 语义，恒 false 且下方两项为 no-op */
  supportsMaximize: boolean
  toggleMaximize: (paneId: string) => void
  /** Esc 补位清空最大化；返回是否确有消费（false 时 Esc 必须放行给 shell） */
  clearMaximizeIfActive: () => boolean
  /**
   * Zen 最大化读数：按 React 订阅语义读取「当前面板是否处于最大化」。
   * free=自由 store 订阅（最大化切换时驱动按钮图标重渲染）；知识库槽位无 Zen 语义，恒 false。
   * 共享组件不直连自由 store，最大化状态一律经本宿主钩子取得。
   */
  usePaneMaximized: (paneId: string) => boolean
  /** 面板级关闭按钮支持：free 有（确认弹层）；知识库由槽位 chrome 的关闭按钮承担，隐藏重复入口 */
  supportsPaneClose: boolean
  /**
   * 「+」菜单是否提供工作区选择：free 布局内可绑定多个 vault，保留工作区行与
   * 悬停 Agent 二级菜单；文档工作台工作区由顶栏固定，菜单直接列出 Agent。
   */
  supportsWorkspacePicker: boolean
  /** 请求宿主确认弹层（free 的唯一实现）；不支持面板关闭的宿主可为 no-op */
  requestCloseConfirm: (paneId: string) => void
  /**
   * 标签级关闭确认守卫（可选）：返回 true 放行关闭，false 取消。
   * 知识库终端面板注入实时进程查询——dev server 可能放在非活跃标签里被关掉，
   * 非最后标签的静默 kill 必须堵住（与 free 模式分叉是有意取舍；
   * free 宿主不提供本守卫，非最后标签关闭行为零变化）。
   */
  confirmCloseTab?: (tabId: string, isLastTab: boolean) => Promise<boolean>
  /**
   * spawn 成功后把 sessionId 回写标签状态（可选）：
   * 知识库面板的进程树查询需要按会话寻址；free 宿主不回写（无查询需求）。
   */
  writeTabSessionId?: (tabId: string, sessionId: string) => void
  /** spawn 回退工作目录：free=布局内首选工作区，知识库=知识库当前工作区 */
  preferredVaultPath: () => string | null
  /** 「+」菜单工作区段的候选工作区（不含默认库去重后）：free=布局内各面板 vault，知识库=当前工作区 */
  workspaceCwds: () => string[]
}

const freeHost: TerminalPaneHost = {
  updateTerminalPane: (paneId, patch) => useFreeWorkbenchStore.getState().updateTerminalPane(paneId, patch),
  closePane: (paneId) => void useFreeWorkbenchStore.getState().closePane(paneId),
  supportsMaximize: true,
  toggleMaximize: (paneId) => useFreeWorkbenchStore.getState().toggleMaximize(paneId),
  clearMaximizeIfActive: () => {
    const store = useFreeWorkbenchStore.getState()
    if (!store.maximizedPaneId) return false
    store.clearMaximize()
    return true
  },
  usePaneMaximized: (paneId) => useFreeWorkbenchStore((s) => s.maximizedPaneId === paneId),
  supportsPaneClose: true,
  supportsWorkspacePicker: true,
  requestCloseConfirm: (paneId) => useFreeWorkbenchStore.getState().setConfirmRequest({ kind: 'closePane', id: paneId }),
  preferredVaultPath: () => findPreferredVaultPath(useFreeWorkbenchStore.getState().panes),
  workspaceCwds: () => {
    // 布局内已绑定的工作区（file/agent/mindmap 面板的 vaultPath），去重
    const normalizeKey = (value: string | null | undefined): string =>
      (value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    const vaults: string[] = []
    for (const item of Object.values(useFreeWorkbenchStore.getState().panes)) {
      const path = 'vaultPath' in item ? item.vaultPath : null
      if (path && !vaults.some((v) => normalizeKey(v) === normalizeKey(path))) {
        vaults.push(path)
      }
    }
    return vaults
  }
}

const TerminalHostContext = createContext<TerminalPaneHost | null>(null)

export const TerminalHostProvider = TerminalHostContext.Provider

/** 取当前宿主：上下文缺失时回退 freeWorkbenchStore 默认实现——自由工作台调用点行为零变化 */
export function useTerminalHost(): TerminalPaneHost {
  const injected = useContext(TerminalHostContext)
  return useMemo(() => injected ?? freeHost, [injected])
}
