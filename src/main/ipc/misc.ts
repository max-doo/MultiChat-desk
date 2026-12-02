// misc 域 IPC：托盘、快窗、devtools 诊断探针。
// 搬迁自原 ipcHandlers.ts（批次三），通道名与行为保持原样。
// diagnostics 的 reqId 回执表保持 module-level（与原 ipcHandlers 文件头语义一致）。
import { app, ipcMain } from 'electron'
import { is } from '@electron-toolkit/utils'
import { getQuickWindow, showAndFocusWindow, openDiagnosticsWindow, registerQuickPrimaryWebview, setQuickSidebarExpanded } from '../webviewManager'
import type { IpcContext } from './context'

const pendingProbeRequests = new Map<string, { resolve: (v: unknown) => void; timer: ReturnType<typeof setTimeout> }>()
const pendingRunResearchRequests = new Map<string, { resolve: (v: unknown) => void; timer: ReturnType<typeof setTimeout> }>()

export function registerMiscIpc(ctx: IpcContext): void {
    const { getMainWindow } = ctx

ipcMain.handle('tray:show-main', () => {
    const w = getMainWindow()
    if (w) showAndFocusWindow(w)
    getQuickWindow()?.hide()
    return { success: true }
})

ipcMain.handle('tray:hide-main', () => {
    getMainWindow()?.hide()
    return { success: true }
})

ipcMain.handle('tray:quit-app', () => {
    app.quit()
    return { success: true }
})

ipcMain.handle('quick:show', (_e, opts?: { focus?: boolean }) => {
    const qw = getQuickWindow()
    if (!qw) return { success: false, error: 'Quick Window not initialized' }
    if (opts?.focus === false) {
        qw.show()
    } else {
        showAndFocusWindow(qw)
    }
    return { success: true }
})

ipcMain.handle('quick:hide', () => {
    getQuickWindow()?.hide()
    return { success: true }
})

ipcMain.handle('quick:register-primary-webview', (event, id: number) => {
    if (event.sender !== getQuickWindow()?.webContents || !Number.isInteger(id)) return { success: false }
    return { success: registerQuickPrimaryWebview(id) }
})

ipcMain.handle('quick:set-sidebar-expanded', (event, expanded: boolean, panelWidth: number) => {
    if (event.sender !== getQuickWindow()?.webContents || typeof expanded !== 'boolean' || !Number.isFinite(panelWidth) || panelWidth < 0 || panelWidth > 1400) return { success: false }
    return { success: true, data: setQuickSidebarExpanded(expanded, panelWidth) }
})

ipcMain.handle('quick:get-always-on-top', () => {
    const qw = getQuickWindow()
    return qw ? qw.isAlwaysOnTop() : false
})

ipcMain.handle('quick:set-always-on-top', (_e, flag: boolean) => {
    const qw = getQuickWindow()
    if (qw) {
        qw.setAlwaysOnTop(flag)
    }
    return { success: true }
})

ipcMain.handle('diagnostics:open-window', () => {
    if (!is.dev) return { success: false, error: 'dev-only' }
    openDiagnosticsWindow()
    return { success: true }
})

ipcMain.handle('diagnostics:probe', async (_e, payload: { modelId: string; type: 'message' | 'research' | 'pick'; options?: { ancestorDepth?: number; childDepth?: number } }) => {
    if (!is.dev) return { success: false, error: 'dev-only' }
    const mainWin = getMainWindow()
    if (!mainWin || mainWin.isDestroyed()) {
        return { success: false, error: '主窗口未就绪' }
    }
    const reqId = `probe-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const timeoutMs = payload.type === 'pick' ? 60000 : 5000
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            pendingProbeRequests.delete(reqId)
            resolve({ success: false, error: '主窗口响应超时' })
        }, timeoutMs)
        pendingProbeRequests.set(reqId, { resolve, timer })
        mainWin.webContents.send('diagnostics:probe-request', { reqId, ...payload })
    })
})

ipcMain.on('diagnostics:probe-response', (_e, payload: { reqId: string; result: unknown }) => {
    const pending = pendingProbeRequests.get(payload.reqId)
    if (!pending) return
    clearTimeout(pending.timer)
    pendingProbeRequests.delete(payload.reqId)
    pending.resolve({ success: true, data: payload.result })
})

ipcMain.handle('diagnostics:run-research', async (_e, payload: { modelId: string }) => {
    if (!is.dev) return { success: false, error: 'dev-only' }
    const mainWin = getMainWindow()
    if (!mainWin || mainWin.isDestroyed()) {
        return { success: false, error: '主窗口未就绪' }
    }
    const reqId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            pendingRunResearchRequests.delete(reqId)
            resolve({ success: false, error: '主窗口响应超时' })
        }, 15000)
        pendingRunResearchRequests.set(reqId, { resolve, timer })
        mainWin.webContents.send('diagnostics:run-research-request', { reqId, ...payload })
    })
})

ipcMain.on('diagnostics:run-research-response', (_e, payload: { reqId: string; result: { success: boolean; error?: string } }) => {
    const pending = pendingRunResearchRequests.get(payload.reqId)
    if (!pending) return
    clearTimeout(pending.timer)
    pendingRunResearchRequests.delete(payload.reqId)
    pending.resolve({ success: true, data: payload.result })
})
}
