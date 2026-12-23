import { ipcRenderer } from 'electron'
import type { GetFileInfoResult } from './shared'
import type { AppThemePreference, AppThemeState } from '../../shared/types/appAppearance'
import type { GeminiCanvasExtractedData, GeminiCanvasMainFramePayload } from '../../shared/types/geminiCanvas'
import type { SystemMemoryPressureEvent, SystemRenderProcessGoneEvent } from '../../shared/types/systemEvents'
import type { AppQuitProblem, AppQuitRequest, AppQuitResponse } from '../../shared/types/update'

export function createWindowShellApi(initialAppearanceState: AppThemeState) {
  return {
    appearanceGetInitialState: (): AppThemeState => initialAppearanceState,
    appearanceGetState: (): Promise<{ success: boolean; data?: AppThemeState; error?: string }> => ipcRenderer.invoke('appearance:get-state'),
    appearanceSetTheme: (preference: AppThemePreference): Promise<{ success: boolean; data?: AppThemeState; error?: string }> => ipcRenderer.invoke('appearance:set-theme', preference),
    appearanceSetGradientEnabled: (enabled: boolean): Promise<{ success: boolean; data?: AppThemeState; error?: string }> => ipcRenderer.invoke('appearance:set-gradient-enabled', enabled),
    onAppearanceChanged: (listener: (state: AppThemeState) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: AppThemeState): void => listener(state)
      ipcRenderer.on('appearance:changed', handler)
      return () => ipcRenderer.removeListener('appearance:changed', handler)
    },
    platform: process.platform,
    minimizeWindow: (): void => ipcRenderer.send('window-minimize'),
    maximizeWindow: (): void => ipcRenderer.send('window-maximize'),
    closeWindow: (): void => ipcRenderer.send('window-close'),
    setWindowAlwaysOnTop: (pinned: boolean): Promise<{ success: boolean; data?: boolean; error?: string }> => ipcRenderer.invoke('window-set-always-on-top', pinned),
    trayShowMain: () => ipcRenderer.invoke('tray:show-main'),
    trayHideMain: () => ipcRenderer.invoke('tray:hide-main'),
    trayQuitApp: () => ipcRenderer.invoke('tray:quit-app'),
    notifyQuitGuardReady: (): void => ipcRenderer.send('app:quit-guard-ready'),
    onAppQuitRequested: (callback: (request: AppQuitRequest) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, request: AppQuitRequest): void => callback(request)
      ipcRenderer.on('app:quit-requested', handler)
      return () => { ipcRenderer.removeListener('app:quit-requested', handler) }
    },
    respondAppQuit: (requestId: string, allow: boolean, problem?: AppQuitProblem): void => {
      const response: AppQuitResponse = problem === undefined
        ? { requestId, allow }
        : { requestId, allow, problem }
      ipcRenderer.send('app:quit-response', response)
    },
    onWindowCloseRequested: (callback: () => void): (() => void) => {
      const handler = (): void => callback()
      ipcRenderer.on('app:window-close-requested', handler)
      return () => { ipcRenderer.removeListener('app:window-close-requested', handler) }
    },
    respondWindowClose: (allow: boolean): void =>
      ipcRenderer.send('app:window-close-response', allow),
    quickShow: (opts?: { focus?: boolean }) => ipcRenderer.invoke('quick:show', opts),
    quickHide: () => ipcRenderer.invoke('quick:hide'),
    quickRegisterPrimaryWebview: (id: number): Promise<{ success: boolean }> => ipcRenderer.invoke('quick:register-primary-webview', id),
    quickSetSidebarExpanded: (expanded: boolean, panelWidth: number): Promise<{ success: boolean; data?: number }> => ipcRenderer.invoke('quick:set-sidebar-expanded', expanded, panelWidth),
    onQuickAskSidebar: (cb: (payload: { text: string; wcId: number }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: { text: string; wcId: number }): void => cb(payload)
      ipcRenderer.on('quick:ask-sidebar', handler)
      return () => { ipcRenderer.removeListener('quick:ask-sidebar', handler) }
    },
    onMainAskSidebar: (cb: (payload: { text: string; wcId: number }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: { text: string; wcId: number }): void => cb(payload)
      ipcRenderer.on('main:ask-sidebar', handler)
      return () => { ipcRenderer.removeListener('main:ask-sidebar', handler) }
    },
    onQuickHidden: (cb: () => void) => {
      const handler = (): void => cb()
      ipcRenderer.on('quick:hidden', handler)
      return () => { ipcRenderer.removeListener('quick:hidden', handler) }
    },
    onQuickShown: (cb: () => void) => {
      const handler = (): void => cb()
      ipcRenderer.on('quick:shown', handler)
      return () => { ipcRenderer.removeListener('quick:shown', handler) }
    },
    diagnosticsOpenWindow: (): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('diagnostics:open-window'),
    diagnosticsProbe: (modelId: string, type: 'message' | 'research' | 'pick', options?: { ancestorDepth?: number; childDepth?: number }): Promise<{ success: boolean; data?: unknown; error?: string }> =>
      ipcRenderer.invoke('diagnostics:probe', { modelId, type, options }),
    diagnosticsRunResearch: (modelId: string): Promise<{ success: boolean; data?: { success: boolean; error?: string }; error?: string }> =>
      ipcRenderer.invoke('diagnostics:run-research', { modelId }),
    onDiagnosticsProbeRequest: (cb: (payload: { reqId: string; modelId: string; type: 'message' | 'research' | 'pick'; options?: { ancestorDepth?: number; childDepth?: number } }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: { reqId: string; modelId: string; type: 'message' | 'research' | 'pick'; options?: { ancestorDepth?: number; childDepth?: number } }): void => cb(payload)
      ipcRenderer.on('diagnostics:probe-request', handler)
      return () => { ipcRenderer.removeListener('diagnostics:probe-request', handler) }
    },
    diagnosticsProbeResponse: (reqId: string, result: unknown): void =>
      ipcRenderer.send('diagnostics:probe-response', { reqId, result }),
    onDiagnosticsRunResearchRequest: (cb: (payload: { reqId: string; modelId: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: { reqId: string; modelId: string }): void => cb(payload)
      ipcRenderer.on('diagnostics:run-research-request', handler)
      return () => { ipcRenderer.removeListener('diagnostics:run-research-request', handler) }
    },
    diagnosticsRunResearchResponse: (reqId: string, result: { success: boolean; error?: string }): void =>
      ipcRenderer.send('diagnostics:run-research-response', { reqId, result }),
    quickGetAlwaysOnTop: (): Promise<boolean> => ipcRenderer.invoke('quick:get-always-on-top'),
    quickSetAlwaysOnTop: (flag: boolean): Promise<void> => ipcRenderer.invoke('quick:set-always-on-top', flag),
    quickInjectPrompt: (payload: { text: string; action: 'quick'|'summarize'|'polish'|'translate'|'raw'|'search' }) => ipcRenderer.send('quick:inject-prompt', payload),
    onQuickInject: (cb: (payload: { text: string; action: 'quick'|'summarize'|'polish'|'translate'|'raw'|'search' }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: { text: string; action: 'quick'|'summarize'|'polish'|'translate'|'raw'|'search' }): void => cb(payload)
      ipcRenderer.on('quick:inject-prompt', handler)
      return () => { ipcRenderer.removeListener('quick:inject-prompt', handler) }
    },
    stateSync: (partialState: Record<string, unknown>): void => ipcRenderer.send('state:sync', partialState),
    onStateChangedRemote: (cb: (state: Record<string, unknown>) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, s: Record<string, unknown>): void => cb(s)
      ipcRenderer.on('state-changed-remote', handler)
      return () => { ipcRenderer.removeListener('state-changed-remote', handler) }
    },
    shortcutGet: (): Promise<{ success: boolean; data?: Record<string, string>; error?: string }> => ipcRenderer.invoke('shortcut:get'),
    shortcutSet: (config: Record<string, string>): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('shortcut:set', config),
    selectFile: (): Promise<string | null> => ipcRenderer.invoke('select-file'),
    getFileInfo: (filePath: string): Promise<GetFileInfoResult> =>
      ipcRenderer.invoke('get-file-info', filePath),
    readClipboardText: (): Promise<string> => ipcRenderer.invoke('read-clipboard-text'),
    writeClipboardText: (text: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('write-clipboard-text', { text }),
    readClipboardHTML: (): Promise<string> => ipcRenderer.invoke('read-clipboard-html'),
    readClipboardImage: (): Promise<GetFileInfoResult> => ipcRenderer.invoke('read-clipboard-image'),
    cleanupPasteTemp: (filePath: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('cleanup-paste-temp', filePath),
    createTempUploadFile: (params: { fileName: string; mimeType?: string; data: ArrayBuffer }): Promise<GetFileInfoResult> =>
      ipcRenderer.invoke('create-temp-upload-file', params),
    cleanupUploadTemp: (filePath: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('cleanup-upload-temp', filePath),
    // 发送鼠标点击事件到 webview（用于触发 Gemini 复制按钮等）
    sendMouseClick: (webContentsId: number, x: number, y: number): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('send-mouse-click', { webContentsId, x, y }),
    sendMouseMove: (webContentsId: number, x: number, y: number): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('send-mouse-move', { webContentsId, x, y }),
    // Gemini Canvas 直取：CDP 读取 OOPIF 插图帧 HTML，不经过剪贴板
    extractGeminiCanvasFrames: (payload: { webContentsId: number; mainFrame: GeminiCanvasMainFramePayload }): Promise<{ success: boolean; data?: GeminiCanvasExtractedData; error?: string }> =>
      ipcRenderer.invoke('gemini-canvas:extract-frames', payload),
    dispatchFileDrop: (webContentsId: number, filePath: string, x: number, y: number): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('dispatch-file-drop', { webContentsId, filePath, x, y }),
    storeGet: (key: string): Promise<unknown> => ipcRenderer.invoke('store-get', key),
    storeSet: (key: string, value: unknown): Promise<void> => ipcRenderer.invoke('store-set', key, value),
    storeDelete: (key: string): Promise<void> => ipcRenderer.invoke('store-delete', key),
    summaryPromptsBootstrap: (prompts: Array<{ id: string; name: string; description?: string; prompt: string; isDefault?: boolean; schemaVersion?: number }>): Promise<void> =>
      ipcRenderer.invoke('summary-prompts-bootstrap', prompts),
    summaryPromptsList: (): Promise<Array<{ id: string; name: string; description?: string; prompt: string; isDefault?: boolean; schemaVersion?: number }>> =>
      ipcRenderer.invoke('summary-prompts-list'),
    summaryPromptsWrite: (prompt: { id: string; name: string; description?: string; prompt: string; isDefault?: boolean; schemaVersion?: number }): Promise<void> =>
      ipcRenderer.invoke('summary-prompts-write', prompt),
    summaryPromptsDelete: (id: string): Promise<void> =>
      ipcRenderer.invoke('summary-prompts-delete', id),
    summaryPromptsOpenFolder: (): Promise<void> =>
      ipcRenderer.invoke('summary-prompts-open-folder'),
    onSummaryPromptsChanged: (callback: () => void): (() => void) => {
      const listener = () => callback()
      ipcRenderer.on('summary-prompts-changed', listener)
      return () => {
        ipcRenderer.removeListener('summary-prompts-changed', listener)
      }
    },
    writeTempMarkdown: (params: {
      content: string
      fileName?: string
    }): Promise<{ success: boolean; filePath?: string; error?: string }> =>
      ipcRenderer.invoke('write-temp-markdown', params),
    // 主窗口 hide/show 事件，visible=true 表示窗口已显示
    onWindowVisibility: (callback: (visible: boolean) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, visible: boolean): void => callback(visible)
      ipcRenderer.on('window-visibility', listener)
      return () => {
        ipcRenderer.removeListener('window-visibility', listener)
      }
    },
    // 主进程原生 maximize/unmaximize 状态推送（Windows）：覆盖贴靠、拖拽到顶等
    // OS 发起的最大化，渲染层据此同步最大化按钮图标。
    onWindowZoomState: (callback: (zoomed: boolean) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, zoomed: boolean): void => callback(zoomed)
      ipcRenderer.on('window-zoom-state', listener)
      return () => {
        ipcRenderer.removeListener('window-zoom-state', listener)
      }
    },
    // Windows 贴靠布局落位：rect 为 workArea 分数矩形（0-1）
    applySnapZone: (rect: { x: number; y: number; width: number; height: number }): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('window-apply-snap-zone', rect),
    windowDragStart: (): void => {
      if (process.platform !== 'darwin') ipcRenderer.send('window-drag-start')
    },
    windowDragMove: (): void => {
      if (process.platform !== 'darwin') ipcRenderer.send('window-drag-move')
    },
    windowDragEnd: (): void => {
      if (process.platform !== 'darwin') ipcRenderer.send('window-drag-end')
    },
    /** 在系统默认浏览器中打开 http/https 链接 */
    openExternal: (url: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('shell:open-external', { url }),
    /** 内存压力高水位广播（阈值见 shared/types/systemEvents）；渲染层据此回收休眠候选 */
    onSystemMemoryPressure: (cb: (payload: SystemMemoryPressureEvent) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: SystemMemoryPressureEvent): void => cb(payload)
      ipcRenderer.on('system:memory-pressure', handler)
      return () => { ipcRenderer.removeListener('system:memory-pressure', handler) }
    },
    /** 渲染进程崩溃/被回收通知：渲染层终止对应目标的轮询并回收配额 */
    onSystemRenderProcessGone: (cb: (payload: SystemRenderProcessGoneEvent) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: SystemRenderProcessGoneEvent): void => cb(payload)
      ipcRenderer.on('system:render-process-gone', handler)
      return () => { ipcRenderer.removeListener('system:render-process-gone', handler) }
    }
  }
}
