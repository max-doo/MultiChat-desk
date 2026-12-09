// 浏览器面板 store 参数化上下文（知识库槽位化 redesign）
//
// FreeWebTabStrip / FreeWebTabView / useWebTabLRU 原本硬编码 useFreeWorkbenchStore。
// 知识库侧边栏的浏览器槽位复用同一套下层件，但状态落在 workbenchStore 的槽位切片：
// 本上下文把「标签操作 + 休眠快照读写 + 元数据回流 + 面板状态读取」抽象为注入式接口，
// 缺省实现即 freeWorkbenchStore 现状——自由工作台行为零变化，知识库侧替换适配器即可。
import { createContext, useContext, useMemo } from 'react'
import type { FreeWebTab } from '../../../../../shared/types/freeWorkbench'
import type { BrowserHistoryNavigationSource } from '../../../../../shared/types/browserHistory'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'

/** webAddTab 扩展选项：activate 缺省 true；openerTabId 驱动「插在来源右侧连续子标签之后」与关闭回退 */
export interface WebAddTabOptions {
  activate?: boolean
  openerTabId?: string
}

/** 浏览器面板标签操作接口：方法签名与 freeWorkbenchStore 的 web* 通道一致（paneId 由各实现绑定） */
export interface WebTabActions {
  webAddTab: (url?: string, source?: BrowserHistoryNavigationSource, options?: WebAddTabOptions) => void
  webCloseTab: (tabId: string) => void
  webActivateTab: (tabId: string) => void
  webNavigateTab: (
    tabId: string,
    url: string,
    source?: BrowserHistoryNavigationSource
  ) => void
  webUpdateTabMeta: (
    tabId: string,
    meta: { url?: string; title?: string; favicon?: string | null }
  ) => void
  webSetTabZoom: (tabId: string, zoomFactor: number) => void
  webSetTabHibernation: (
    tabId: string,
    hibernated: boolean,
    snapshot?: { url: string; scrollY?: number } | null
  ) => void
  /** 重新打开最近关闭的标签（关闭栈为空时返回 false） */
  webReopenClosedTab: () => boolean
  /** 标签静音写入（随快照持久化） */
  webSetTabMuted: (tabId: string, muted: boolean) => void
  /** 标签拖动排序：把 tabId 移动到索引 toIndex（越界取边界） */
  webMoveTab: (tabId: string, toIndex: number) => void
}

/** 面板状态读取器：LRU 复核与休眠适配器用 getState 语义拿最新值，避免闭包缓存陈旧数据 */
export interface WebPaneSnapshotReader {
  getPane: () => { tabs: FreeWebTab[]; activeTabId: string } | null
}

export interface WebTabStoreBinding {
  actions: WebTabActions
  reader: WebPaneSnapshotReader
}

/** 缺省绑定：freeWorkbenchStore 现状。paneId 无法缺省（调用点必传），故默认实现按 paneId 组装。 */
export function createFreeWebTabBinding(paneId: string): WebTabStoreBinding {
  return {
    actions: {
      webAddTab: (url, source, options) => useFreeWorkbenchStore.getState().webAddTab(paneId, url, source, options),
      webCloseTab: (tabId) => useFreeWorkbenchStore.getState().webCloseTab(paneId, tabId),
      webActivateTab: (tabId) => useFreeWorkbenchStore.getState().webActivateTab(paneId, tabId),
      webNavigateTab: (tabId, url, source) =>
        useFreeWorkbenchStore.getState().webNavigateTab(paneId, tabId, url, source),
      webUpdateTabMeta: (tabId, meta) => useFreeWorkbenchStore.getState().webUpdateTabMeta(paneId, tabId, meta),
      webSetTabZoom: (tabId, zoomFactor) => useFreeWorkbenchStore.getState().webSetTabZoom(paneId, tabId, zoomFactor),
      webSetTabHibernation: (tabId, hibernated, snapshot) =>
        useFreeWorkbenchStore.getState().webSetTabHibernation(paneId, tabId, hibernated, snapshot),
      webReopenClosedTab: () => useFreeWorkbenchStore.getState().webReopenClosedTab(paneId),
      webSetTabMuted: (tabId, muted) => useFreeWorkbenchStore.getState().webSetTabMuted(paneId, tabId, muted),
      webMoveTab: (tabId, toIndex) => useFreeWorkbenchStore.getState().webMoveTab(paneId, tabId, toIndex)
    },
    reader: {
      getPane: () => {
        const pane = useFreeWorkbenchStore.getState().panes[paneId]
        if (!pane || pane.type !== 'web') return null
        return { tabs: pane.tabs, activeTabId: pane.activeTabId }
      }
    }
  }
}

const WebTabStoreContext = createContext<WebTabStoreBinding | null>(null)

export const WebTabStoreProvider = WebTabStoreContext.Provider

/**
 * 取当前面板绑定：上下文缺失时回退 freeWorkbenchStore 默认实现（需要 paneId 兜底参数）。
 * 自由工作台调用点不传 provider，自动走 fallback 路径，行为与改造前逐字节一致。
 * useMemo 固定引用：fallback 每渲染新建对象会导致 effect 反复重跑。
 */
export function useWebTabStoreBinding(paneId: string): WebTabStoreBinding {
  const injected = useContext(WebTabStoreContext)
  return useMemo(() => injected ?? createFreeWebTabBinding(paneId), [injected, paneId])
}
