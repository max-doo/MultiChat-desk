import { ipcRenderer } from 'electron'
import type { BrowserBookmarkAddLinkInput, BrowserBookmarkAddShortcutInput, BrowserBookmarkCreateFolderInput, BrowserBookmarkImportResult, BrowserBookmarkMutationResult, BrowserBookmarkRenameInput, BrowserBookmarkSource, BrowserBookmarksDocument } from '../../shared/types/browserBookmarks'
import type { BrowserDownloadsChangedEvent } from '../../shared/types/browserDownloads'
import type { BrowserHistoryListInput, BrowserHistoryListResult, BrowserHistoryNavigationSource, BrowserHistoryRecordInput, BrowserHistoryRetentionDays, BrowserHistorySettings, BrowserHistorySuggestInput, BrowserHistorySuggestResult, BrowserHistoryUpdateMetaInput } from '../../shared/types/browserHistory'
import type { BrowserPermissionRequest, BrowserSitePermission, BrowserSitePermissionDecision, BrowserSitePermissionEntry } from '../../shared/types/browserPermissions'
import type { WebviewContextMenuActionRequest, WebviewContextMenuData } from '../../shared/types/contextMenu'
import type { BrowserCommand } from '../../shared/utils/browserShortcuts'

export const browserApi = {
  openBrowserWindow: (url: string): Promise<void> => ipcRenderer.invoke('open-browser-window', url),
  onWebviewContextMenu: (cb: (data: WebviewContextMenuData) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: WebviewContextMenuData): void => cb(data)
    ipcRenderer.on('webview:show-contextmenu', handler)
    return () => { ipcRenderer.removeListener('webview:show-contextmenu', handler) }
  },
  executeWebviewContextMenuAction: (params: WebviewContextMenuActionRequest): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('webview:execute-contextmenu-action', params),
  onWebviewFindShortcut: (cb: (data: { wcId: number; action: 'open' | 'close' }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { wcId: number; action: 'open' | 'close' }): void => cb(data)
    ipcRenderer.on('webview:find-shortcut', handler)
    return () => { ipcRenderer.removeListener('webview:find-shortcut', handler) }
  },
  /** 浏览器型 webview 内缩放手势转发：Ctrl+滚轮/捏合（steps）或键盘 Ctrl+=/-/0（action） */
  onWebviewZoomGesture: (cb: (data: { wcId: number; steps?: number; action?: 'in' | 'out' | 'reset' }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { wcId: number; steps?: number; action?: 'in' | 'out' | 'reset' }): void => cb(data)
    ipcRenderer.on('webview:zoom-gesture', handler)
    return () => { ipcRenderer.removeListener('webview:zoom-gesture', handler) }
  },
  /** 登记 webview 类型（browser=浏览器型面板，外链面板内导航；ai=默认，外链走系统浏览器） */
  registerWebviewType: (wcId: number, kind: 'ai' | 'browser'): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('webview:register-type', { wcId, kind }),
  /** 浏览器型面板外链事件：主进程路由转发，渲染层按面板内标签语义处理；
   *  background=true 时后台新开标签（Ctrl/中键点击、右键新开，Chrome 对齐） */
  onWebviewOpenLinkInternal: (cb: (data: { wcId: number; url: string; newTab: boolean; background?: boolean; source: BrowserHistoryNavigationSource }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { wcId: number; url: string; newTab: boolean; background?: boolean; source: BrowserHistoryNavigationSource }): void => cb(data)
    ipcRenderer.on('webview:open-link-internal', handler)
    return () => { ipcRenderer.removeListener('webview:open-link-internal', handler) }
  },
  /** 浏览器面板命令事件：快捷键（保留键/页面优先键）与右键导航动作的统一执行通道 */
  onWebviewBrowserCommand: (cb: (data: { wcId: number; command: BrowserCommand }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { wcId: number; command: BrowserCommand }): void => cb(data)
    ipcRenderer.on('webview:browser-command', handler)
    return () => { ipcRenderer.removeListener('webview:browser-command', handler) }
  },
  /** 同步自由工作台浏览器面板名册（paneId 列表），供主进程路由 AI 面板外链 */
  syncFreeBrowserPanes: (paneIds: string[]): void => {
    ipcRenderer.send('free:sync-browser-panes', { paneIds })
  },
  /** AI 面板外链经主进程路由到自由工作台浏览器面板的事件 */
  onWebviewOpenBrowserPane: (cb: (data: { url: string }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { url: string }): void => cb(data)
    ipcRenderer.on('webview:open-browser-pane', handler)
    return () => { ipcRenderer.removeListener('webview:open-browser-pane', handler) }
  },
  // ── bookmarks:* 通道族：浏览器面板书签与常用访问 ──
  // 数据由主进程独立持久化；渲染层只消费快照并提交 mutation。
  browserBookmarks: {
    getDocument: (): Promise<{ success: boolean; data?: BrowserBookmarksDocument; error?: string }> =>
      ipcRenderer.invoke('bookmarks:get-document'),
    addLink: (input: BrowserBookmarkAddLinkInput): Promise<{ success: boolean; data?: BrowserBookmarkMutationResult; error?: string }> =>
      ipcRenderer.invoke('bookmarks:add-link', input),
    createFolder: (input: BrowserBookmarkCreateFolderInput): Promise<{ success: boolean; data?: BrowserBookmarkMutationResult; error?: string }> =>
      ipcRenderer.invoke('bookmarks:create-folder', input),
    renameNode: (input: BrowserBookmarkRenameInput): Promise<{ success: boolean; data?: BrowserBookmarkMutationResult; error?: string }> =>
      ipcRenderer.invoke('bookmarks:rename-node', input),
    removeNode: (id: string): Promise<{ success: boolean; data?: BrowserBookmarkMutationResult; error?: string }> =>
      ipcRenderer.invoke('bookmarks:remove-node', id),
    addShortcut: (input: BrowserBookmarkAddShortcutInput): Promise<{ success: boolean; data?: BrowserBookmarkMutationResult; error?: string }> =>
      ipcRenderer.invoke('bookmarks:add-shortcut', input),
    removeShortcut: (id: string): Promise<{ success: boolean; data?: BrowserBookmarkMutationResult; error?: string }> =>
      ipcRenderer.invoke('bookmarks:remove-shortcut', id),
    discoverSources: (): Promise<{ success: boolean; data?: BrowserBookmarkSource[]; error?: string }> =>
      ipcRenderer.invoke('bookmarks:discover-sources'),
    importSource: (sourceId: string): Promise<{ success: boolean; data?: BrowserBookmarkImportResult; error?: string }> =>
      ipcRenderer.invoke('bookmarks:import-source', sourceId),
    importHtml: (): Promise<{ success: boolean; data?: BrowserBookmarkImportResult | null; error?: string }> =>
      ipcRenderer.invoke('bookmarks:import-html')
  },
  // ── browser-history:* 通道族：浏览器面板历史与站点图标缓存 ──
  browserHistory: {
    record: (input: BrowserHistoryRecordInput): Promise<{ success: boolean; data?: { recorded: boolean }; error?: string }> =>
      ipcRenderer.invoke('browser-history:record', input),
    updateMeta: (input: BrowserHistoryUpdateMetaInput): Promise<{ success: boolean; data?: { updated: boolean }; error?: string }> =>
      ipcRenderer.invoke('browser-history:update-meta', input),
    list: (input: BrowserHistoryListInput): Promise<{ success: boolean; data?: BrowserHistoryListResult; error?: string }> =>
      ipcRenderer.invoke('browser-history:list', input),
    suggest: (input: BrowserHistorySuggestInput): Promise<{ success: boolean; data?: BrowserHistorySuggestResult; error?: string }> =>
      ipcRenderer.invoke('browser-history:suggest', input),
    remove: (id: string): Promise<{ success: boolean; data?: boolean; error?: string }> =>
      ipcRenderer.invoke('browser-history:remove', id),
    clear: (): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('browser-history:clear'),
    getSettings: (): Promise<{ success: boolean; data?: BrowserHistorySettings; error?: string }> =>
      ipcRenderer.invoke('browser-history:get-settings'),
    updateSettings: (retentionDays: BrowserHistoryRetentionDays): Promise<{ success: boolean; data?: BrowserHistorySettings; error?: string }> =>
      ipcRenderer.invoke('browser-history:update-settings', retentionDays)
  },
  // ── browser-permissions:* 通道族：站点权限询问回执与站点设置面板读写（P1-1）──
  browserPermissions: {
    respond: (requestId: string, allow: boolean): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('browser-permissions:respond', { requestId, allow }),
    listOrigin: (origin: string): Promise<{ success: boolean; data?: BrowserSitePermissionEntry[]; error?: string }> =>
      ipcRenderer.invoke('browser-permissions:list-origin', origin),
    set: (origin: string, permission: BrowserSitePermission, decision: BrowserSitePermissionDecision): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('browser-permissions:set', { origin, permission, decision }),
    resetOrigin: (origin: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('browser-permissions:reset-origin', origin)
  },
  /** 主进程广播的站点权限询问事件：持有对应 wcId 的浏览器界面认领并按 tabId 排队 */
  onBrowserPermissionRequest: (cb: (request: BrowserPermissionRequest) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, request: BrowserPermissionRequest): void => cb(request)
    ipcRenderer.on('browser-permissions:request', handler)
    return () => { ipcRenderer.removeListener('browser-permissions:request', handler) }
  },
  // ── browser-downloads:* 通道族：浏览器面板下载列表与操作（P1-2）──
  browserDownloads: {
    list: (): Promise<{ success: boolean; data?: BrowserDownloadsChangedEvent; error?: string }> =>
      ipcRenderer.invoke('browser-downloads:list'),
    cancel: (id: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('browser-downloads:cancel', id),
    retry: (id: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('browser-downloads:retry', id),
    open: (id: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('browser-downloads:open', id),
    showInFolder: (id: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('browser-downloads:show-in-folder', id),
    openFolder: (): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('browser-downloads:open-folder'),
    remove: (id: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('browser-downloads:remove', id),
    clear: (): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('browser-downloads:clear')
  },
  /** 主进程推送的下载变更（状态跃迁即时推送，进度帧 200ms 节流），驱动下载按钮与气泡列表 */
  onBrowserDownloadsChanged: (cb: (event: BrowserDownloadsChangedEvent) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: BrowserDownloadsChangedEvent): void => cb(payload)
    ipcRenderer.on('browser-downloads:changed', handler)
    return () => { ipcRenderer.removeListener('browser-downloads:changed', handler) }
  },
  // ── browseruse:* 通道族（契约 docs/agent/browser-use-impl-contract.md 第三节）──
  // 自由工作台 browser（web）面板与 BrowserUseService 的桥：目标注册表登记/注销、
  // 面板创建请求与回执、控制演出状态与指针坐标转发。
  browserUseRegisterPane: (payload: {
    paneId: string
    wcId: number
    url: string
    kind?: 'browser' | 'ai'
    surface?: 'workbench' | 'free'
    label?: string
    platformId?: string
  }): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('browseruse:register-pane', payload),
  browserUseUnregisterPane: (payload: { wcId: number }): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('browseruse:unregister-pane', payload),
  browserUsePaneCreated: (payload: { requestId: string; paneId?: string; wcId?: number; error?: string }): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('browseruse:pane-created', payload),
  browserUseOpenUrlResult: (payload: { requestId: string; reused?: boolean; error?: string; code?: string }): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('browseruse:open-url-result', payload),
  browserUseAiPaneOpened: (payload: {
    requestId: string
    paneId?: string
    wcId?: number
    reused?: boolean
    error?: string
  }): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('browseruse:ai-pane-opened', payload),
  browserUseListPanes: (): Promise<{ success: boolean; data?: unknown; error?: string }> =>
    ipcRenderer.invoke('browseruse:list-panes'),
  /** 用户接管回报（Esc/接管按钮）：main 结束控制会话窗口，键盘封锁与遮罩同步解除 */
  browserUseOverlayReleased: (payload: { wcId: number }): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('browseruse:overlay-released', payload),
  /** dev-only 诊断通道：向 webContents 注入键盘事件，接管链路回归验证用（probe-escape-takeover.mjs） */
  browserUseDebugSendKey: (payload: { wcId: number; keyCode: string }): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('browseruse:debug-send-key', payload),
  /** dev-only 诊断通道：端到端触发 create-pane 仲裁（resolveTarget 自动创建路径），槽位落地链路验收用 */
  browserUseDebugCreatePane: (payload?: { url?: string }): Promise<{ success: boolean; data?: { wcId: number; paneId: string; created: boolean }; error?: string }> =>
    ipcRenderer.invoke('browseruse:debug-create-pane', payload ?? {}),
  /** dev-only 诊断通道：直接走 browser-use 的 PDF 感知快照路径，CDP 验收用 */
  browserUseDebugSnapshot: (payload: { wcId: number; page?: number }): Promise<{ success: boolean; data?: unknown; error?: string }> =>
    ipcRenderer.invoke('browseruse:debug-snapshot', payload),
  /** dev-only 诊断通道：直接走 browser_read_pdf 的服务路径，CDP 验收用 */
  browserUseDebugReadPdf: (payload: { wcId: number; pages?: string; maxChars?: number; mode?: 'text' | 'outline' }): Promise<{ success: boolean; data?: unknown; error?: string }> =>
    ipcRenderer.invoke('browseruse:debug-read-pdf', payload),
  /** 主进程请求自由工作台创建 browser 面板（url 可选，由渲染层导航到初始地址） */
  onBrowserUseCreatePane: (cb: (data: { requestId: string; url?: string }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { requestId: string; url?: string }): void => cb(data)
    ipcRenderer.on('browseruse:create-pane', handler)
    return () => { ipcRenderer.removeListener('browseruse:create-pane', handler) }
  },
  /** 主进程请求在应用内浏览器打开网址（CLI/外部脚本入口），渲染层负责同 URL 复用与新开仲裁 */
  onBrowserUseOpenUrl: (cb: (data: { requestId: string; url: string; forceNewTab: boolean }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { requestId: string; url: string; forceNewTab: boolean }): void => cb(data)
    ipcRenderer.on('browseruse:open-url', handler)
    return () => { ipcRenderer.removeListener('browseruse:open-url', handler) }
  },
  /** 主进程请求当前工作台打开/多开指定平台的前台 Web AI 面板 */
  onBrowserUseOpenAiPane: (
    cb: (data: { requestId: string; platform: string; url?: string; newPane?: boolean }) => void
  ): (() => void) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      data: { requestId: string; platform: string; url?: string; newPane?: boolean }
    ): void => cb(data)
    ipcRenderer.on('browseruse:open-ai-pane', handler)
    return () => { ipcRenderer.removeListener('browseruse:open-ai-pane', handler) }
  },
  /** Agent 控制开始/结束（wcId 匹配的面板渲染/隐藏接管遮罩） */
  onBrowserUseOverlayState: (cb: (data: { wcId: number; active: boolean }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { wcId: number; active: boolean }): void => cb(data)
    ipcRenderer.on('browseruse:overlay-state', handler)
    return () => { ipcRenderer.removeListener('browseruse:overlay-state', handler) }
  },
  /** Agent 即将直接导航既有面板：渲染层在 did-navigate 之前锁存历史抑制。 */
  onBrowserUseNavigationIntent: (cb: (data: { wcId: number }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { wcId: number }): void => cb(data)
    ipcRenderer.on('browseruse:navigation-intent', handler)
    return () => { ipcRenderer.removeListener('browseruse:navigation-intent', handler) }
  },
  onBrowserUseOverlayRelease: (cb: (data: { wcId: number }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { wcId: number }): void => cb(data)
    ipcRenderer.on('browseruse:overlay-release', handler)
    return () => { ipcRenderer.removeListener('browseruse:overlay-release', handler) }
  },
  /** 指针演出坐标（页面视口 CSS 像素 + 当时视口尺寸），渲染层按 webview 元素尺寸换算缩放 */
  onBrowserUseCursorMove: (cb: (data: { wcId: number; x: number; y: number; vw: number; vh: number; kind: 'move' | 'click' | 'type' }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { wcId: number; x: number; y: number; vw: number; vh: number; kind: 'move' | 'click' | 'type' }): void => cb(data)
    ipcRenderer.on('browseruse:cursor-move', handler)
    return () => { ipcRenderer.removeListener('browseruse:cursor-move', handler) }
  }
}
