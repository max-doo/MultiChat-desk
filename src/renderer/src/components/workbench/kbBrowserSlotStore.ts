// 知识库浏览器槽位的 store 适配层（redesign）
//
// 浏览器槽位的标签状态落在 workbenchStore.slotBrowser[slotId]（持久化进
// workbench_sidebarSlots 快照），但下层件（FreeWebTabStrip/FreeWebTabView/useWebTabLRU）
// 期望 free web 栈的操作契约。本文件把 workbenchStore 的槽位切片包装成
// WebTabStoreBinding：操作语义逐一对齐 freeWorkbenchStore.web* 通道
//（激活打点/跨 host 缩放重置/关闭相邻激活/导航弃快照），自由工作台侧零牵连。
import { useWorkbenchStore, type KbSlotId, type KbBrowserTabSnapshot } from '../../store/workbenchStore'
import { useAppStore } from '../../store/appStore'
import { nextFreeId } from '../../../../shared/utils/freeLayout'
import { hostOfUrl } from '../../../../shared/utils/webZoom'
import {
  consumeGovernorHibernatedTab,
  dropGovernorHibernatedMark
} from '../../services/webviewResourceGovernor'
import type { WebTabStoreBinding } from '../free/web/webTabStoreContext'
import { markBrowserNavigation } from '../../services/browserHistoryBridge'

/** governor 注册键空间：与自由面板的 pane id 天然不冲突（kb-browser-slot1/slot2） */
export function kbBrowserPaneKey(slotId: KbSlotId): string {
  return `kb-browser-${slotId}`
}

function readTabs(slotId: KbSlotId): { tabs: KbBrowserTabSnapshot[]; activeTabId: string } | null {
  return useWorkbenchStore.getState().slotBrowser[slotId] ?? null
}

function writeTabs(
  slotId: KbSlotId,
  mutate: (current: { tabs: KbBrowserTabSnapshot[]; activeTabId: string }) => { tabs: KbBrowserTabSnapshot[]; activeTabId: string }
): void {
  const current = readTabs(slotId)
  if (!current) return
  const next = mutate(current)
  if (next === current) return
  useWorkbenchStore.getState().setSlotBrowser(slotId, next)
}

/** 槽位首次转浏览器类型时播种一个空白起始页标签（幂等） */
export function ensureKbBrowserSeeded(slotId: KbSlotId): void {
  const current = readTabs(slotId)
  if (current && current.tabs.length > 0) return
  const tab: KbBrowserTabSnapshot = {
    id: nextFreeId('tab'),
    url: '',
    title: '',
    isHibernated: false,
    hibernatedSnapshot: null
  }
  useWorkbenchStore.getState().setSlotBrowser(slotId, { tabs: [tab], activeTabId: tab.id })
}

/**
 * 构造浏览器槽位的 WebTabStoreBinding。
 * 操作语义与 freeWorkbenchStore.web* 对齐（注释指向对应行为）；
 * 返回对象在调用处用 useMemo 固定引用。
 */
export function createKbBrowserBinding(slotId: KbSlotId): WebTabStoreBinding {
  const paneKey = kbBrowserPaneKey(slotId)
  return {
    actions: {
      webAddTab: (url, source = 'user') => {
        const tab: KbBrowserTabSnapshot = {
          id: nextFreeId('tab'),
          url: typeof url === 'string' ? url.trim() : '',
          title: '',
          isHibernated: false,
          hibernatedSnapshot: null
        }
        markBrowserNavigation(paneKey, tab.id, source)
        writeTabs(slotId, (current) => ({
          tabs: [...current.tabs, tab],
          activeTabId: tab.id
        }))
      },
      webCloseTab: (tabId) => {
        writeTabs(slotId, (current) => {
          if (current.tabs.length <= 1) return current
          const index = current.tabs.findIndex((t) => t.id === tabId)
          if (index < 0) return current
          const nextTabs = current.tabs.filter((t) => t.id !== tabId)
          let nextActive = current.activeTabId
          if (current.activeTabId === tabId) {
            // 激活相邻标签：优先右侧，右侧不存在则左侧（对齐 free）
            nextActive = (nextTabs[index] || nextTabs[index - 1] || nextTabs[0]).id
          }
          return { tabs: nextTabs, activeTabId: nextActive }
        })
        // 运行时键同步清理（对齐 free.webCloseTab）：实例消亡后 LRU 打点与强休标记均无意义，
        // 手动休眠引入的标记随反复开关只进不出会让这两个内存表随会话长期累积。
        // 置 writeTabs 之后：读快照一致性无关紧要，这两个表本就是宽松的运行时索引。
        useAppStore.getState().activeWebviewTimes.delete(`${paneKey}::${tabId}`)
        dropGovernorHibernatedMark(paneKey, tabId)
      },
      webActivateTab: (tabId) => {
        const current = readTabs(slotId)
        if (!current || current.activeTabId === tabId) return
        if (!current.tabs.some((t) => t.id === tabId)) return
        // LRU 活跃打点 + 消费 Governor 强休标记（对齐 free.webActivateTab）
        useAppStore.getState().activeWebviewTimes.set(`${paneKey}::${tabId}`, Date.now())
        consumeGovernorHibernatedTab(paneKey, tabId)
        writeTabs(slotId, (prev) => ({ ...prev, activeTabId: tabId }))
      },
      webNavigateTab: (tabId, url, source = 'user') => {
        const trimmed = url.trim()
        markBrowserNavigation(paneKey, tabId, source)
        writeTabs(slotId, (current) => {
          const nextTabs = current.tabs.map((t) => {
            if (t.id !== tabId) return t
            const sameUrl = t.url === trimmed
            if (sameUrl && !t.isHibernated) return t
            // 显式导航弃休眠快照；跨 host 重置缩放（对齐 free.webNavigateTab）
            const hostChanged = trimmed.length > 0 && hostOfUrl(trimmed) !== hostOfUrl(t.url)
            // 回到起始页同步清空标题与图标（对齐 free.webNavigateTab：
            // 起始页无 webview 元数据回流，不清则标签残留旧名称/favicon）
            const isResetToStart = trimmed.length === 0
            return {
              ...t,
              url: trimmed,
              isHibernated: false,
              hibernatedSnapshot: null,
              ...(isResetToStart ? { title: '', favicon: undefined } : {}),
              ...(hostChanged ? { zoomFactor: 1, favicon: undefined } : {})
            }
          })
          return { ...current, tabs: nextTabs }
        })
      },
      webUpdateTabMeta: (tabId, meta) => {
        writeTabs(slotId, (current) => {
          let changed = false
          const nextTabs = current.tabs.map((t) => {
            if (t.id !== tabId) return t
            const nextUrl = typeof meta.url === 'string' ? meta.url : t.url
            const title = typeof meta.title === 'string' ? meta.title : t.title
            const favicon =
              meta.favicon === null
                ? undefined
                : typeof meta.favicon === 'string'
                  ? meta.favicon
                  : t.favicon
            // 重定向落定跨 host 同样重置缩放（对齐 free.webUpdateTabMeta）
            const hostChanged =
              typeof meta.url === 'string' &&
              meta.url !== t.url &&
              hostOfUrl(meta.url) !== hostOfUrl(t.url)
            const nextFavicon = hostChanged ? undefined : favicon
            if (
              nextUrl === t.url &&
              title === t.title &&
              nextFavicon === t.favicon &&
              !hostChanged
            ) {
              return t
            }
            changed = true
            return {
              ...t,
              url: nextUrl,
              title,
              favicon: nextFavicon,
              ...(hostChanged ? { zoomFactor: 1 } : {})
            }
          })
          return changed ? { ...current, tabs: nextTabs } : current
        })
      },
      webSetTabZoom: (tabId, zoomFactor) => {
        writeTabs(slotId, (current) => {
          let changed = false
          const nextTabs = current.tabs.map((t) => {
            if (t.id !== tabId) return t
            if ((t.zoomFactor ?? 1) === zoomFactor) return t
            changed = true
            return { ...t, zoomFactor }
          })
          return changed ? { ...current, tabs: nextTabs } : current
        })
      },
      webSetTabHibernation: (tabId, hibernated, snapshot) => {
        writeTabs(slotId, (current) => {
          const nextTabs = current.tabs.map((t) => {
            if (t.id !== tabId) return t
            const nextSnapshot = snapshot === undefined ? (t.hibernatedSnapshot ?? null) : snapshot
            return { ...t, isHibernated: hibernated, hibernatedSnapshot: nextSnapshot }
          })
          return { ...current, tabs: nextTabs }
        })
      }
    },
    reader: {
      getPane: () => readTabs(slotId)
    }
  }
}
