// 知识库浏览器面板的 store 适配层（主/副双栏 redesign）
//
// 浏览器面板的标签状态落在 workbenchStore.panelBrowser[panelId]（持久化进
// workbench_kbPanels 快照），但下层件（WebTabStrip/WebTabView/useWebTabLRU）
// 期望 free web 栈的操作契约。本文件把 workbenchStore 的面板切片包装成
// WebTabStoreBinding：操作语义逐一对齐 freeWorkbenchStore.web* 通道
//（激活打点/跨 host 缩放重置/关闭相邻激活/导航弃快照），自由工作台侧零牵连。
import { useWorkbenchStore, type KbBrowserTabSnapshot } from '../../../../store/workbenchStore'
import { useAppStore } from '../../../../store/appStore'
import { nextFreeId } from '../../../../../../shared/utils/freeLayout'
import {
  consumeGovernorHibernatedTab,
  dropGovernorHibernatedMark
} from '../../../../services/webviewResourceGovernor'
import type { WebTabStoreBinding } from '../../../pane-surfaces/web/webTabStoreContext'
import { markBrowserNavigation } from '../../../../services/browserHistoryBridge'
import { popClosedWebTab, pushClosedWebTab } from '../../../../store/freeWorkbenchStore'
import {
  applySnapshotHibernation,
  applySnapshotMeta,
  applySnapshotZoom,
  navigateSnapshot
} from '../../kbBrowserTabOps'

/** governor 注册键空间：与自由面板的 pane id 天然不冲突（kb-panel-{panelId}） */
export function kbBrowserPaneKey(panelId: string): string {
  return `kb-panel-${panelId}`
}

function readTabs(panelId: string): { tabs: KbBrowserTabSnapshot[]; activeTabId: string } | null {
  return useWorkbenchStore.getState().panelBrowser[panelId] ?? null
}

function writeTabs(
  panelId: string,
  mutate: (current: { tabs: KbBrowserTabSnapshot[]; activeTabId: string }) => { tabs: KbBrowserTabSnapshot[]; activeTabId: string }
): void {
  const current = readTabs(panelId)
  if (!current) return
  const next = mutate(current)
  if (next === current) return
  useWorkbenchStore.getState().setPanelBrowser(panelId, next)
}

/** 面板首次创建时播种一个空白起始页标签（幂等） */
export function ensureKbBrowserSeeded(panelId: string): void {
  const current = readTabs(panelId)
  if (current && current.tabs.length > 0) return
  const tab: KbBrowserTabSnapshot = {
    id: nextFreeId('tab'),
    url: '',
    title: '',
    isHibernated: false,
    hibernatedSnapshot: null
  }
  useWorkbenchStore.getState().setPanelBrowser(panelId, { tabs: [tab], activeTabId: tab.id })
}

/**
 * 构造浏览器面板的 WebTabStoreBinding。
 * 操作语义与 freeWorkbenchStore.web* 对齐；
 * 返回对象在调用处用 useMemo 固定引用。
 */
export function createKbBrowserBinding(panelId: string): WebTabStoreBinding {
  const paneKey = kbBrowserPaneKey(panelId)
  return {
    actions: {
      webAddTab: (url, source = 'user', options) => {
        const openerTabId = typeof options?.openerTabId === 'string' ? options.openerTabId : undefined
        const tab: KbBrowserTabSnapshot = {
          id: nextFreeId('tab'),
          url: typeof url === 'string' ? url.trim() : '',
          title: '',
          isHibernated: false,
          hibernatedSnapshot: null,
          ...(openerTabId ? { openerTabId } : {})
        }
        markBrowserNavigation(paneKey, tab.id, source)
        writeTabs(panelId, (current) => ({
          // 插入位置（对齐 free）：有来源时插在其右侧连续子标签之后，否则追加末尾
          tabs: (() => {
            let insertIndex = current.tabs.length
            if (openerTabId) {
              const openerIdx = current.tabs.findIndex((t) => t.id === openerTabId)
              if (openerIdx >= 0) {
                insertIndex = openerIdx + 1
                while (
                  insertIndex < current.tabs.length &&
                  current.tabs[insertIndex].openerTabId === openerTabId
                ) {
                  insertIndex += 1
                }
              }
            }
            const next = [...current.tabs]
            next.splice(insertIndex, 0, tab)
            return next
          })(),
          activeTabId: options?.activate === false ? current.activeTabId : tab.id
        }))
      },
      webCloseTab: (tabId) => {
        writeTabs(panelId, (current) => {
          if (current.tabs.length <= 1) return current
          const index = current.tabs.findIndex((t) => t.id === tabId)
          if (index < 0) return current
          const closingTab = current.tabs[index]
          // 关闭栈入栈（P0-7）：与 free 同一栈工具（paneKey 键空间天然不冲突）
          if (closingTab.url) {
            pushClosedWebTab(paneKey, {
              url: closingTab.url,
              title: closingTab.title,
              favicon: closingTab.favicon,
              zoomFactor: closingTab.zoomFactor,
              audioMuted: closingTab.audioMuted,
              index,
              openerTabId: closingTab.openerTabId
            })
          }
          const nextTabs = current.tabs.filter((t) => t.id !== tabId)
          let nextActive = current.activeTabId
          if (current.activeTabId === tabId) {
            // 关闭回退（Chrome 对齐）：来源标签仍在则回到来源，否则优先右侧邻居
            const openerAlive =
              closingTab.openerTabId && nextTabs.some((t) => t.id === closingTab.openerTabId)
            nextActive = openerAlive
              ? (closingTab.openerTabId as string)
              : (nextTabs[index] || nextTabs[index - 1] || nextTabs[0]).id
          }
          return { tabs: nextTabs, activeTabId: nextActive }
        })
        // 运行时键同步清理（对齐 free.webCloseTab）：实例消亡后 LRU 打点与强休标记均无意义，
        // 手动休眠引入的标记随反复开关只进不出会让这两个内存表随会话长期累积。
        useAppStore.getState().activeWebviewTimes.delete(`${paneKey}::${tabId}`)
        dropGovernorHibernatedMark(paneKey, tabId)
      },
      webActivateTab: (tabId) => {
        const current = readTabs(panelId)
        if (!current || current.activeTabId === tabId) return
        if (!current.tabs.some((t) => t.id === tabId)) return
        // LRU 活跃打点 + 消费 Governor 强休标记（对齐 free.webActivateTab）
        useAppStore.getState().activeWebviewTimes.set(`${paneKey}::${tabId}`, Date.now())
        consumeGovernorHibernatedTab(paneKey, tabId)
        writeTabs(panelId, (prev) => ({ ...prev, activeTabId: tabId }))
      },
      webNavigateTab: (tabId, url, source = 'user') => {
        const trimmed = url.trim()
        markBrowserNavigation(paneKey, tabId, source)
        // 末标签复位起始页同样入关闭栈（P0-7）
        if (trimmed === '') {
          const current = readTabs(panelId)
          const target = current?.tabs.find((t) => t.id === tabId)
          if (current && target?.url) {
            pushClosedWebTab(paneKey, {
              url: target.url,
              title: target.title,
              favicon: target.favicon,
              zoomFactor: target.zoomFactor,
              audioMuted: target.audioMuted,
              index: current.tabs.findIndex((t) => t.id === tabId),
              openerTabId: target.openerTabId
            })
          }
        }
        writeTabs(panelId, (current) => {
          const nextTabs = current.tabs.map((t) => {
            if (t.id !== tabId) return t
            // 显式导航弃休眠快照/跨 host 重置缩放/回起始页清空元数据：
            // 共享纯函数实现（kbBrowserTabOps，与编辑区网页标签同一套规则）
            return navigateSnapshot(t, trimmed)
          })
          return { ...current, tabs: nextTabs }
        })
      },
      webUpdateTabMeta: (tabId, meta) => {
        writeTabs(panelId, (current) => {
          let changed = false
          const nextTabs = current.tabs.map((t) => {
            if (t.id !== tabId) return t
            const next = applySnapshotMeta(t, meta)
            if (next !== t) changed = true
            return next
          })
          return changed ? { ...current, tabs: nextTabs } : current
        })
      },
      webSetTabZoom: (tabId, zoomFactor) => {
        writeTabs(panelId, (current) => {
          let changed = false
          const nextTabs = current.tabs.map((t) => {
            if (t.id !== tabId) return t
            const next = applySnapshotZoom(t, zoomFactor)
            if (next !== t) changed = true
            return next
          })
          return changed ? { ...current, tabs: nextTabs } : current
        })
      },
      webSetTabHibernation: (tabId, hibernated, snapshot) => {
        writeTabs(panelId, (current) => {
          const nextTabs = current.tabs.map((t) => {
            if (t.id !== tabId) return t
            return applySnapshotHibernation(t, hibernated, snapshot)
          })
          return { ...current, tabs: nextTabs }
        })
      },
      webReopenClosedTab: () => {
        const entry = popClosedWebTab(paneKey)
        if (!entry) return false
        const current = readTabs(panelId)
        if (!current) return false
        const onlyStartTab = current.tabs.length === 1 && !current.tabs[0].url
        if (onlyStartTab) {
          const target = current.tabs[0]
          markBrowserNavigation(paneKey, target.id, 'user')
          writeTabs(panelId, (prev) => ({
            ...prev,
            tabs: [
              {
                ...target,
                url: entry.url,
                title: entry.title,
                favicon: entry.favicon,
                zoomFactor: entry.zoomFactor,
                audioMuted: entry.audioMuted,
                isHibernated: false,
                hibernatedSnapshot: null
              }
            ]
          }))
          return true
        }
        const insertIndex = Math.max(0, Math.min(entry.index, current.tabs.length))
        const tab: KbBrowserTabSnapshot = {
          id: nextFreeId('tab'),
          url: entry.url,
          title: entry.title,
          favicon: entry.favicon,
          zoomFactor: entry.zoomFactor,
          audioMuted: entry.audioMuted,
          isHibernated: false,
          hibernatedSnapshot: null,
          ...(entry.openerTabId && current.tabs.some((t) => t.id === entry.openerTabId)
            ? { openerTabId: entry.openerTabId }
            : {})
        }
        markBrowserNavigation(paneKey, tab.id, 'user')
        writeTabs(panelId, (prev) => {
          const next = [...prev.tabs]
          next.splice(Math.max(0, Math.min(insertIndex, next.length)), 0, tab)
          return { tabs: next, activeTabId: tab.id }
        })
        return true
      },
      webSetTabMuted: (tabId, muted) => {
        writeTabs(panelId, (current) => {
          let changed = false
          const nextTabs = current.tabs.map((t) => {
            if (t.id !== tabId) return t
            if ((t.audioMuted === true) === muted) return t
            changed = true
            return { ...t, audioMuted: muted }
          })
          return changed ? { ...current, tabs: nextTabs } : current
        })
      },
      webMoveTab: (tabId, toIndex) => {
        writeTabs(panelId, (current) => {
          const fromIndex = current.tabs.findIndex((t) => t.id === tabId)
          if (fromIndex < 0) return current
          const clamped = Math.max(0, Math.min(Math.trunc(toIndex), current.tabs.length - 1))
          if (clamped === fromIndex) return current
          const next = [...current.tabs]
          const [moved] = next.splice(fromIndex, 1)
          next.splice(clamped, 0, moved)
          return { ...current, tabs: next }
        })
      }
    },
    reader: {
      getPane: () => readTabs(panelId)
    }
  }
}
