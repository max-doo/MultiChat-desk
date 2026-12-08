// browser 域 IPC：浏览器书签、browser-use 面板控制、webview 类型登记与外链路由。
import { ipcMain, dialog, BrowserWindow, webContents } from 'electron'
import { is } from '@electron-toolkit/utils'
import { handleWebviewContextMenuAction, registerWebviewKind, unregisterWebviewKind, syncFreeBrowserPanes, type WebviewKind } from '../webviewManager'
import type { WebviewContextMenuActionRequest } from '../../shared/types/contextMenu'
import type {
    BrowserBookmarkAddLinkInput,
    BrowserBookmarkAddShortcutInput,
    BrowserBookmarkCreateFolderInput,
    BrowserBookmarkRenameInput
} from '../../shared/types/browserBookmarks'
import type {
    BrowserHistoryListInput,
    BrowserHistoryRecordInput,
    BrowserHistoryRetentionDays,
    BrowserHistoryUpdateMetaInput
} from '../../shared/types/browserHistory'
import type { IpcContext } from './context'

const browserBookmarkFailure = (error: unknown): { success: false; error: string } => ({
    success: false,
    error: error instanceof Error ? error.message : String(error)
})

export function registerBrowserIpc(ctx: IpcContext): void {
    const {
        browserUseService,
        browserBookmarkService,
        browserHistoryService,
        openBrowserWindowInternal
    } = ctx

ipcMain.handle('bookmarks:get-document', () => {
    try {
        return { success: true, data: browserBookmarkService.getDocument() }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('bookmarks:add-link', async (_event, input: BrowserBookmarkAddLinkInput) => {
    try {
        return { success: true, data: await browserBookmarkService.addLink(input) }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('bookmarks:create-folder', async (_event, input: BrowserBookmarkCreateFolderInput) => {
    try {
        return { success: true, data: await browserBookmarkService.createFolder(input) }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('bookmarks:rename-node', async (_event, input: BrowserBookmarkRenameInput) => {
    try {
        return { success: true, data: await browserBookmarkService.renameNode(input) }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('bookmarks:remove-node', async (_event, id: string) => {
    try {
        return { success: true, data: await browserBookmarkService.removeNode(id) }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('bookmarks:add-shortcut', async (_event, input: BrowserBookmarkAddShortcutInput) => {
    try {
        return { success: true, data: await browserBookmarkService.addShortcut(input) }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('bookmarks:remove-shortcut', async (_event, id: string) => {
    try {
        return { success: true, data: await browserBookmarkService.removeShortcut(id) }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('bookmarks:discover-sources', async () => {
    try {
        return { success: true, data: await browserBookmarkService.discoverSources() }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('bookmarks:import-source', async (_event, sourceId: string) => {
    try {
        return { success: true, data: await browserBookmarkService.importSource(sourceId) }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('bookmarks:import-html', async (event) => {
    try {
        const owner = BrowserWindow.fromWebContents(event.sender)
        const options: Electron.OpenDialogOptions = {
            title: '导入 HTML 书签',
            properties: ['openFile'],
            filters: [{ name: 'HTML 书签', extensions: ['html', 'htm'] }]
        }
        const result = owner
            ? await dialog.showOpenDialog(owner, options)
            : await dialog.showOpenDialog(options)
        if (result.canceled || !result.filePaths[0]) {
            return { success: true, data: null }
        }
        return {
            success: true,
            data: await browserBookmarkService.importHtml(result.filePaths[0])
        }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('browser-history:record', (_event, input: BrowserHistoryRecordInput) => {
    try {
        return { success: true, data: browserHistoryService.recordVisit(input) }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('browser-history:update-meta', (_event, input: BrowserHistoryUpdateMetaInput) => {
    try {
        return { success: true, data: browserHistoryService.updateMeta(input) }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('browser-history:list', (_event, input: BrowserHistoryListInput) => {
    try {
        return { success: true, data: browserHistoryService.list(input) }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('browser-history:remove', async (_event, id: string) => {
    try {
        return { success: true, data: await browserHistoryService.remove(id) }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('browser-history:clear', async () => {
    try {
        await browserHistoryService.clear()
        return { success: true }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle('browser-history:get-settings', () => {
    try {
        return { success: true, data: browserHistoryService.getSettings() }
    } catch (error: unknown) {
        return browserBookmarkFailure(error)
    }
})

ipcMain.handle(
    'browser-history:update-settings',
    async (_event, retentionDays: BrowserHistoryRetentionDays) => {
        try {
            return { success: true, data: await browserHistoryService.updateSettings(retentionDays) }
        } catch (error: unknown) {
            return browserBookmarkFailure(error)
        }
    }
)

ipcMain.handle('browseruse:register-pane', (_event, payload: { paneId?: string; wcId?: number; url?: string }) => {
    if (typeof payload?.paneId !== 'string' || typeof payload?.wcId !== 'number') {
        return { success: false, error: 'paneId/wcId 参数缺失' }
    }
    const result = browserUseService.registerPane(payload.paneId, payload.wcId, typeof payload.url === 'string' ? payload.url : '')
    return result.ok ? { success: true } : { success: false, error: result.error }
})

ipcMain.handle('browseruse:unregister-pane', (_event, payload: { wcId?: number }) => {
    if (typeof payload?.wcId !== 'number') return { success: false, error: 'wcId 参数缺失' }
    browserUseService.unregisterPane(payload.wcId)
    return { success: true }
})

ipcMain.handle('browseruse:pane-created', (_event, payload: { requestId?: string; paneId?: string; wcId?: number; error?: string }) => {
    if (typeof payload?.requestId !== 'string') return { success: false, error: 'requestId 参数缺失' }
    browserUseService.handlePaneCreated(payload as { requestId: string; paneId?: string; wcId?: number; error?: string })
    return { success: true }
})

ipcMain.handle('browseruse:open-url-result', (_event, payload: { requestId?: string; reused?: boolean; error?: string; code?: string }) => {
    if (typeof payload?.requestId !== 'string') return { success: false, error: 'requestId 参数缺失' }
    browserUseService.handleOpenUrlResult(payload as { requestId: string; reused?: boolean; error?: string; code?: string })
    return { success: true }
})

ipcMain.handle('browseruse:list-panes', () => {
    // 调试通道返回全量注册表（跨工作面）；Agent 工具侧 listPanes 默认按活动面过滤
    return { success: true, data: browserUseService.listPanes(false) }
})

ipcMain.handle('browseruse:overlay-released', (_event, payload: { wcId?: number }) => {
    if (typeof payload?.wcId !== 'number') return { success: false, error: 'wcId 参数缺失' }
    browserUseService.handleUserRelease(payload.wcId)
    return { success: true }
})

// dev-only 诊断通道：向指定 webContents 注入 sendInputEvent 键盘事件。
// 用途：接管链路回归验证（probe-escape-takeover.mjs）——sendInputEvent 与真实用户键盘
// 同走 before-input-event，而外部 CDP Input.* 走合成输入通道绕过该拦截，
// 键盘封锁/接管类行为离开本通道无法端到端验证。生产构建 is.dev 为 false 恒不可达。
ipcMain.handle('browseruse:debug-send-key', (_event, payload: { wcId?: number; keyCode?: string }) => {
    if (!is.dev) return { success: false, error: 'dev-only' }
    if (typeof payload?.wcId !== 'number' || typeof payload?.keyCode !== 'string') {
        return { success: false, error: 'wcId/keyCode 参数缺失' }
    }
    const target = webContents.fromId(payload.wcId)
    if (!target || target.isDestroyed()) return { success: false, error: 'webContents 不存在' }
    target.focus()
    target.sendInputEvent({ type: 'keyDown', keyCode: payload.keyCode })
    target.sendInputEvent({ type: 'keyUp', keyCode: payload.keyCode })
    return { success: true }
})

// dev-only 诊断通道：端到端触发 browser-use 面板创建仲裁（resolveTarget 自动创建路径）。
// 用途：create-pane 仲裁链路验收——仲裁应答在渲染层按 productMode 路由，
// 外部 CDP 无法模拟 ipcRenderer 事件，不经本通道无法验证槽位落地全链路。
// 生产构建 is.dev 为 false 恒不可达。
ipcMain.handle('browseruse:debug-create-pane', async (_event, payload: { url?: string }) => {
    if (!is.dev) return { success: false, error: 'dev-only' }
    const url = typeof payload?.url === 'string' ? payload.url : undefined
    const resolution = await browserUseService.resolveTarget(undefined, true, url)
    if (!resolution.ok) return { success: false, error: resolution.error }
    return {
        success: true,
        data: {
            wcId: resolution.target.wcId,
            paneId: resolution.target.paneId,
            created: resolution.created
        }
    }
})

// dev-only 诊断通道：直接调用 browser-use 的 PDF 感知路径。
// 用途：CDP 验收真实 webview + 真实 Session.fetch + Electron 主进程 pdfjs，
// 不依赖 Agent LLM 是否恰好调用工具。生产构建 is.dev 为 false 恒不可达。
ipcMain.handle('browseruse:debug-snapshot', async (_event, payload: { wcId?: number; page?: number }) => {
    if (!is.dev) return { success: false, error: 'dev-only' }
    if (typeof payload?.wcId !== 'number') return { success: false, error: 'wcId 参数缺失' }
    const snapshot = await browserUseService.takeSnapshot(payload.wcId, {
        page: typeof payload.page === 'number' ? payload.page : undefined
    })
    return snapshot ? { success: true, data: snapshot } : { success: false, error: '快照提取失败' }
})

ipcMain.handle(
    'browseruse:debug-read-pdf',
    async (
        _event,
        payload: { wcId?: number; pages?: string; maxChars?: number; mode?: 'text' | 'outline' }
    ) => {
        if (!is.dev) return { success: false, error: 'dev-only' }
        if (typeof payload?.wcId !== 'number') return { success: false, error: 'wcId 参数缺失' }
        const result = await browserUseService.readPdf(payload.wcId, {
            pages: typeof payload.pages === 'string' ? payload.pages : undefined,
            maxChars: typeof payload.maxChars === 'number' ? payload.maxChars : undefined,
            mode: payload.mode === 'outline' ? 'outline' : 'text'
        })
        return result.success
            ? { success: true, data: result.data }
            : { success: false, error: result.error }
    }
)

ipcMain.handle('webview:execute-contextmenu-action', async (_event, args: WebviewContextMenuActionRequest) => {
    return await handleWebviewContextMenuAction(args.wcId, args.actionKey, args.data)
})

// 浏览器型 webview 登记：自由工作台 web 面板在拿到 webContentsId 后声明类型，
// 主进程按类型路由外链（ai=系统浏览器；browser=面板内导航/新开标签）。
// 仅允许登记为 browser 或回退 ai，webContents 销毁时 webviewManager 侧自动清理注册表。
ipcMain.handle('webview:register-type', async (_event, args: { wcId: number; kind: WebviewKind }) => {
    if (!args || typeof args.wcId !== 'number' || args.wcId <= 0) {
        return { success: false, error: 'invalid wcId' }
    }
    if (args.kind !== 'ai' && args.kind !== 'browser') {
        return { success: false, error: 'invalid kind' }
    }
    if (args.kind === 'browser') {
        registerWebviewKind(args.wcId, 'browser')
        // 锁定合成器视觉缩放（Chromium 的 ctrl+wheel/pinch 默认走模糊的视觉缩放），
        // 页面缩放统一由渲染层按 Chrome 阶梯驱动 setZoomFactor 实现，避免双重缩放。
        try {
            const wc = webContents.fromId(args.wcId)
            if (wc && !wc.isDestroyed()) {
                void wc.setVisualZoomLevelLimits(1, 1).catch(() => undefined)
            }
        } catch {
            // webContents 竞态销毁时静默降级
        }
    } else {
        unregisterWebviewKind(args.wcId)
    }
    return { success: true }
})

// 自由工作台浏览器面板名册同步（渲染层 → 主进程，ipcMain.on 单向）：
// 名册仅作 AI 面板外链的路由判据（存在面板 → 面板内开标签；无 → 系统浏览器）。
ipcMain.on('free:sync-browser-panes', (_event, args: { paneIds?: unknown }) => {
    const ids = Array.isArray(args?.paneIds)
        ? (args.paneIds as unknown[]).filter((id): id is string => typeof id === 'string' && id.length > 0)
        : []
    syncFreeBrowserPanes(ids)
})

ipcMain.handle('open-browser-window', (_event, url: string) => {
    console.log('[Main] Request to open new window:', url)
    openBrowserWindowInternal(url)
})
}
