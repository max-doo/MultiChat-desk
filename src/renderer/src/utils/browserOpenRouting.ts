// CLI/外部脚本「在应用内浏览器打开网址」的渲染层仲裁（browseruse:open-url 事件落地）。
//
// 语义不同于外链路由（externalLinkRouting）与 Agent create-pane 仲裁：
// - 同 URL 复用优先：休眠/未登记标签只有渲染层持有完整状态，匹配也在这里做；
//   复用即激活该标签（休眠标签经激活自然重新加载，起停过服务器的工具页需要新鲜内容）。
// - 新开落点与 Agent create-pane 对齐（用户可见性最优）：
//   文档工作台：侧边栏已有浏览器面板则在其内新开标签，否则编辑区新开网页标签；
//   自由工作台：复用第一个 web 面板新开标签，无面板则新建面板。
// - forceNewTab（--new）跳过复用匹配，直接走新开路径。
//
// 历史来源标记为 'user'：外部脚本打开等于用户显式启动该页面，应进浏览器历史。
import { useAppStore } from '../store/appStore'
import { useFreeWorkbenchStore } from '../store/freeWorkbenchStore'
import { useWorkbenchStore, webTabPathOf } from '../store/workbenchStore'

export interface BrowserOpenUrlOutcome {
  ok: boolean
  /** true 表示命中既有同 URL 标签只做激活，false 表示新开了标签/面板 */
  reused?: boolean
  error?: string
  code?: string
}

/** 复用匹配的 URL 归一化：仅做 new URL 规范化（小写协议/host、默认端口剥离），不改写路径。 */
function normalizeUrlForMatch(raw: string): string | null {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.href
  } catch {
    return null
  }
}

function urlsMatch(a: string, b: string): boolean {
  const na = normalizeUrlForMatch(a)
  const nb = normalizeUrlForMatch(b)
  return na !== null && na === nb
}

function openInWorkbench(url: string, forceNewTab: boolean): BrowserOpenUrlOutcome {
  const state = useWorkbenchStore.getState()

  if (!forceNewTab) {
    // 编辑区网页标签扫描（含休眠标签：快照里有完整 URL，主进程注册表覆盖不到）
    for (const [tabId, snapshot] of Object.entries(state.editorWebTabs)) {
      if (!urlsMatch(snapshot.url, url)) continue
      const tabPath = webTabPathOf(tabId)
      if (!state.openTabs.some((t) => t.path === tabPath)) continue
      void state.activateTab(tabPath)
      return { ok: true, reused: true }
    }
    // 侧边栏浏览器面板标签扫描
    for (const [panelId, browser] of Object.entries(state.panelBrowser)) {
      const hit = browser.tabs.find((t) => urlsMatch(t.url, url))
      if (!hit) continue
      state.setPanelBrowser(panelId, { tabs: browser.tabs, activeTabId: hit.id })
      useWorkbenchStore.setState({
        sidebarOpen: true,
        focusFlash: { panelId, at: Date.now() }
      })
      return { ok: true, reused: true }
    }
  }

  // 新开路径与 create-pane 仲裁同序：侧边栏已有浏览器面板 → 槽位新开标签；
  // 否则编辑区新开网页标签（宽屏主区，符合用户主动浏览的读取场景）。
  const existingBrowserPanel = Object.values(state.kbPanels).find((p) => p.kind === 'browser')
  if (existingBrowserPanel && state.tryOpenInBrowserSlot(url)) {
    return { ok: true, reused: false }
  }
  const createdPath = state.openWebTab(url, { source: 'user' })
  if (!createdPath) {
    return { ok: false, error: '当前文档工作台不支持网页标签', code: 'NO_SURFACE' }
  }
  return { ok: true, reused: false }
}

function openInFreeWorkbench(url: string, forceNewTab: boolean): BrowserOpenUrlOutcome {
  const state = useFreeWorkbenchStore.getState()

  if (!forceNewTab) {
    for (const [paneId, pane] of Object.entries(state.panes)) {
      if (pane.type !== 'web') continue
      const hit = pane.tabs.find((t) => urlsMatch(t.url, url))
      if (!hit) continue
      // 先导航复位休眠快照（live 同 URL 是无操作），再激活——
      // 直接激活休眠标签会恢复旧快照而非加载当前服务器内容。
      state.webNavigateTab(paneId, hit.id, url, 'user')
      state.webActivateTab(paneId, hit.id)
      return { ok: true, reused: true }
    }
  }

  const existingWebPaneId = Object.entries(state.panes).find(([, pane]) => pane.type === 'web')?.[0]
  if (existingWebPaneId) {
    state.webAddTab(existingWebPaneId, url, 'user')
    return { ok: true, reused: false }
  }

  const beforeIds = new Set(Object.keys(state.panes))
  state.addPane('web')
  const after = useFreeWorkbenchStore.getState()
  const newPaneId = Object.keys(after.panes).find((id) => !beforeIds.has(id))
  if (!newPaneId) {
    return { ok: false, error: '面板创建失败：布局不可用或已达面板数量上限', code: 'CREATE_FAILED' }
  }
  const pane = after.panes[newPaneId]
  if (pane?.type === 'web' && pane.tabs[0]) {
    after.webNavigateTab(newPaneId, pane.tabs[0].id, url, 'user')
  }
  return { ok: true, reused: false }
}

/** browseruse:open-url 统一入口：按当前 productMode 路由到对应工作台落地。 */
export function openUrlInAppBrowser(url: string, forceNewTab: boolean): BrowserOpenUrlOutcome {
  const trimmed = url.trim()
  if (!normalizeUrlForMatch(trimmed)) {
    return { ok: false, error: 'url 必须是 http(s) 地址', code: 'INVALID_PARAMS' }
  }
  const { currentPage: page, productMode: mode } = useAppStore.getState()
  if (page !== 'main') {
    return { ok: false, error: '主界面未就绪', code: 'NO_SURFACE' }
  }
  if (mode === 'workbench') return openInWorkbench(trimmed, forceNewTab)
  if (mode === 'free_workbench') return openInFreeWorkbench(trimmed, forceNewTab)
  return { ok: false, error: '当前模式不支持应用内浏览器（请切换到文档工作台或自由组合模式）', code: 'NO_SURFACE' }
}
