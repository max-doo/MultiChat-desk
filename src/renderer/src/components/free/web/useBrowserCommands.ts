// 浏览器快捷键命令执行 hook（自由面板 / 侧边槽位 / 编辑区三宿主共用）
//
// 两条入口汇聚到同一个 execute：
// 1. webview:browser-command IPC 事件——保留键（主进程 before-input-event 拦截）
//    与页面优先键（guest preload 转发）共用，按 wcId → tabId 映射判定归属本宿主；
// 2. 宿主焦点按键——自由工作台经 FreeWorkbenchPage 路由的 free-web-command 自定义事件，
//    文档工作台由 KbBrowserSurface 根节点 onKeyDown 直接调用 execute。
//
// 标签级命令（新建/关闭/切换）默认按 binding 组装，与 Chrome 窗口语义一致——
// 命令作用对象是宿主当前活跃标签而非发命令的 tabId（两者在焦点时本就一致，
// 只有异步时序下才可能分叉）。编辑区宿主可对 next/prev 等注入自定义实现。
import { useCallback, useEffect, useRef, type MutableRefObject } from 'react'
import type { BrowserCommand } from '../../../../../shared/utils/browserShortcuts'
import type { WebTabStoreBinding } from './webTabStoreContext'
import type { FreeWebTabViewHandle } from './FreeWebTabView'
import { markBrowserNavigation } from '../../../services/browserHistoryBridge'
import { getBrowserAddressBarControls } from './browserAddressBarRegistry'
import { closeWebTabWithReset } from './webTabActions'

export interface BrowserCommandHostHandlers {
  newTab?: () => void
  closeTab?: () => void
  reopenClosedTab?: () => void
  // next/prev 携带原始命令：via='page'（Ctrl+PgUp/PgDn）时编辑区按方案不处理，
  // 其余宿主不区分 via 语义
  nextTab?: (command: Extract<BrowserCommand, { type: 'next-tab' }>) => void
  prevTab?: (command: Extract<BrowserCommand, { type: 'prev-tab' }>) => void
  /** index 为 0 基序号或 'last'；未提供时按面板顺序切换 */
  selectTab?: (index: number | 'last') => void
  focusAddress?: () => void
  openFind?: () => void
}

export interface UseBrowserCommandsOptions {
  paneId: string
  binding: WebTabStoreBinding
  getTabHandle: (tabId: string) => FreeWebTabViewHandle | undefined
  wcIdToTabRef: MutableRefObject<Map<number, string>>
  /** 缩放命令宿主实现（useBrowserZoom 的返回值） */
  applyZoomStep: (direction: 'in' | 'out', count?: number) => void
  applyZoomReset: () => void
  /** 订阅自由工作台宿主事件 free-web-command（仅自由组合面板为 true） */
  subscribeFreeHostEvent?: boolean
  hostHandlers?: BrowserCommandHostHandlers
}

export function useBrowserCommands(options: UseBrowserCommandsOptions): {
  execute: (command: BrowserCommand) => void
} {
  const {
    paneId,
    binding,
    getTabHandle,
    wcIdToTabRef,
    applyZoomStep,
    applyZoomReset,
    subscribeFreeHostEvent,
    hostHandlers
  } = options

  const hostHandlersRef = useCallbackRef(hostHandlers)

  const execute = useCallback(
    (command: BrowserCommand): void => {
      const handlers = hostHandlersRef.current
      const paneNow = binding.reader.getPane()
      if (!paneNow) return
      const activeTab = paneNow.tabs.find((t) => t.id === paneNow.activeTabId) ?? paneNow.tabs[0]
      const activeIndex = activeTab ? paneNow.tabs.indexOf(activeTab) : -1
      const handleOf = (tabId: string): FreeWebTabViewHandle | undefined => getTabHandle(tabId)

      switch (command.type) {
        case 'new-tab': {
          if (handlers?.newTab) {
            handlers.newTab()
            return
          }
          binding.actions.webAddTab(undefined, 'user')
          // Chrome 语义：新建标签后聚焦地址栏（输入为空，focusInput 的全选无副作用）
          getBrowserAddressBarControls(paneId)?.focusInput()
          return
        }
        case 'close-tab': {
          if (handlers?.closeTab) {
            handlers.closeTab()
            return
          }
          if (!activeTab) return
          closeWebTabWithReset(binding.actions, binding.reader, activeTab)
          return
        }
        case 'reopen-closed-tab': {
          if (handlers?.reopenClosedTab) {
            handlers.reopenClosedTab()
            return
          }
          binding.actions.webReopenClosedTab()
          return
        }
        case 'next-tab':
        case 'prev-tab': {
          if (command.type === 'next-tab' && handlers?.nextTab) {
            handlers.nextTab(command)
            return
          }
          if (command.type === 'prev-tab' && handlers?.prevTab) {
            handlers.prevTab(command)
            return
          }
          if (activeIndex < 0 || paneNow.tabs.length < 2) return
          const delta = command.type === 'next-tab' ? 1 : -1
          const target =
            paneNow.tabs[(activeIndex + delta + paneNow.tabs.length) % paneNow.tabs.length]
          if (target) binding.actions.webActivateTab(target.id)
          return
        }
        case 'select-tab': {
          if (handlers?.selectTab) {
            handlers.selectTab(command.index)
            return
          }
          const target =
            command.index === 'last'
              ? paneNow.tabs[paneNow.tabs.length - 1]
              : paneNow.tabs[command.index]
          if (target && target.id !== paneNow.activeTabId) {
            binding.actions.webActivateTab(target.id)
          }
          return
        }
        case 'focus-address': {
          if (handlers?.focusAddress) {
            handlers.focusAddress()
            return
          }
          getBrowserAddressBarControls(paneId)?.focusInput()
          return
        }
        case 'back':
        case 'forward': {
          if (!activeTab) return
          // 与地址栏按钮同一通道：历史记录的「用户导航」标记必须先于实例调用写入
          markBrowserNavigation(paneId, activeTab.id, 'user')
          const handle = handleOf(activeTab.id)
          if (command.type === 'back') {
            handle?.goBack()
          } else {
            handle?.goForward()
          }
          return
        }
        case 'reload': {
          if (!activeTab?.url) return
          const handle = handleOf(activeTab.id)
          if (handle && !activeTab.isHibernated) {
            if (command.ignoreCache) {
              handle.reloadIgnoringCache()
            } else {
              handle.reload()
            }
            return
          }
          // 无实例（LRU 真卸载/休眠）：同址重导航即重新加载
          markBrowserNavigation(paneId, activeTab.id, 'user')
          binding.actions.webNavigateTab(activeTab.id, activeTab.url, 'user')
          return
        }
        case 'toggle-devtools': {
          if (!activeTab) return
          handleOf(activeTab.id)?.toggleDevTools()
          return
        }
        case 'bookmark': {
          getBrowserAddressBarControls(paneId)?.triggerBookmark()
          return
        }
        case 'zoom': {
          if (command.action === 'reset') {
            applyZoomReset()
          } else {
            applyZoomStep(command.action)
          }
          return
        }
        case 'open-find': {
          if (handlers?.openFind) {
            handlers.openFind()
            return
          }
          if (!activeTab) return
          handleOf(activeTab.id)?.openFindBar()
          return
        }
        default:
          return
      }
    },
    [paneId, binding, getTabHandle, applyZoomStep, applyZoomReset, hostHandlersRef]
  )

  // IPC 通道：webview 内按键（保留键 + 页面优先键）共用。
  // wcId 命中本宿主映射即消费——同一窗口其他宿主各自过滤，互不串台。
  useEffect(() => {
    const unsubscribe = window.api.onWebviewBrowserCommand((data) => {
      if (!wcIdToTabRef.current.has(data.wcId)) return
      execute(data.command)
    })
    return unsubscribe
  }, [execute, wcIdToTabRef])

  // 自由工作台宿主通道：FreeWorkbenchPage 按 activeFocusedPaneId 路由后广播，
  // 仅焦点面板的 paneId 匹配才执行
  useEffect(() => {
    if (!subscribeFreeHostEvent) return
    const onCommand = (event: Event): void => {
      const detail = (event as CustomEvent<{ paneId: string; command: BrowserCommand }>).detail
      if (!detail || detail.paneId !== paneId) return
      execute(detail.command)
    }
    window.addEventListener('free-web-command', onCommand)
    return () => window.removeEventListener('free-web-command', onCommand)
  }, [paneId, execute, subscribeFreeHostEvent])

  return { execute }
}

/** 把每次渲染重建的对象稳定化到 ref 语义（execute 闭包不随宿主 handlers 引用漂移） */
function useCallbackRef<T>(value: T): MutableRefObject<T> {
  const ref = useRef(value)
  ref.current = value
  return ref
}
