// automationSession 域 IPC：平台自动化、会话/登录态、缓存、更新、CLI 集成、
// 任务拆解、Office 编辑会话、快捷键、应用信息。搬迁自原 ipcHandlers.ts（批次五），
// 通道名与行为保持原样。
// taskSplitOwners 为 module-level 而非注册函数局部：防止二次调用时门控状态静默重置（拆分方案 §6）。
import { app, ipcMain, BrowserWindow } from 'electron'
import { openCleanGoogleAuthWindow } from '../webviewManager'
import { broadcastStateChange } from '../stateBus'
import { getShortcuts, updateShortcuts, type ShortcutConfig } from '../shortcutManager'
import { automationService } from '../services/AutomationService'
import { authStateService } from '../services/AuthStateService'
import { checkForUpdate, getUpdateState } from '../updater/checker'
import { getCliStatus, dismissCliHint, addCliDirToPath, openCliLocation } from '../cliIntegration'
import { getCacheStats, clearWebviewCaches } from '../services/cacheCleanerService'
import { clearGoogleAuthCookies, importCookiesFromJson } from '../services/sessionCookieService'
import { externalBrowserAuthService } from '../services/externalBrowserAuthService'
import type { ExternalGoogleLoginRequest } from '../../shared/types/sessionCookies'
import {
    openOfficeEditFile,
    writeOfficeEditFile,
    closeOfficeEditFile
} from '../officeEdit/officeEditSessionService'
import type { OfficeEditWriteInput } from '../../shared/types/officeEdit'
import { assertWorkspaceAccessible } from '../services/workbenchService'
import type { IpcContext } from './context'

const taskSplitOwners = new WeakSet<Electron.WebContents>()

export function registerAutomationSessionIpc(ctx: IpcContext): void {
    const { taskSplitService, store } = ctx


const trackTaskSplitOwner = (sender: Electron.WebContents): void => {
    if (taskSplitOwners.has(sender)) return
    taskSplitOwners.add(sender)
    sender.once('destroyed', () => taskSplitService.forgetOwner(sender.id))
}

ipcMain.on('state:sync', (event, partialState: Record<string, unknown>) => {
    broadcastStateChange(event.sender.id, partialState)
})

ipcMain.handle('shortcut:get', () => {
    return { success: true, data: getShortcuts() }
})

ipcMain.handle('shortcut:set', (_event, config: Partial<ShortcutConfig>) => {
    return updateShortcuts(config)
})

ipcMain.handle('tasksplit:start', async (event, goal: string, platform: string, windowCount: number) => {
    try {
        trackTaskSplitOwner(event.sender)
        return { success: true, data: await taskSplitService.start(goal, platform, windowCount, event.sender.id) }
    } catch (error) { return { success: false, error: error instanceof Error ? error.message : '启动拆解失败' } }
})

ipcMain.handle('tasksplit:task', () => ({ success: true, data: taskSplitService.getTask() }))

ipcMain.handle('tasksplit:cancel', (event, id: string) => {
    try { taskSplitService.cancel(id, event.sender.id); return { success: true } }
    catch (error) { return { success: false, error: String(error) } }
})

ipcMain.handle('tasksplit:show', async (event, id: string) => {
    try { await taskSplitService.show(id, BrowserWindow.fromWebContents(event.sender)); return { success: true } }
    catch (error) { return { success: false, error: String(error) } }
})

ipcMain.handle('automation:execute', async (_event, platformId: string, prompt: string) => {
    return await automationService.executeCommand(platformId, prompt)
})

ipcMain.handle('automation:collect-result', async (_event, platformId: string) => {
    return await automationService.collectResult(platformId)
})

ipcMain.handle('automation:dev-test-exec', async (_event, platformId: string, prompt: string) => {
    return await automationService.executeCommand(platformId, prompt)
})

// 高层接口 automation:send-prompt 的默认收集等待时长
const AUTOMATION_COLLECT_DELAY_MS = 5000

ipcMain.handle('automation:send-prompt', async (_event, platformId: string, prompt: string, collectDelayMs?: number) => {
    try {
        const execResult = await automationService.executeCommand(platformId, prompt)
        if (!execResult.success) {
            return { success: false, error: execResult.error }
        }
        const delay = typeof collectDelayMs === 'number' && collectDelayMs >= 0 ? collectDelayMs : AUTOMATION_COLLECT_DELAY_MS
        await new Promise<void>((resolve) => setTimeout(resolve, delay))
        const collectResult = await automationService.collectResult(platformId)
        return collectResult
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('automation:collect', async (_event, platformId: string) => {
    try {
        return await automationService.collectResult(platformId)
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// 查询各 Webview 平台的当前登录态（Cookie 实时直读；localStorage 平台优先读存活页面，否则回退缓存）
ipcMain.handle('auth:platform-states', async (_event, platformIds?: unknown) => {
    try {
        const requested = Array.isArray(platformIds)
            ? Array.from(new Set(platformIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)))
            : await automationService.listPlatformIds()
        const items: Array<{ platform: string; baseUrl: string }> = []
        for (const id of requested) {
            const selectors = await automationService.getPlatformSelectors(id).catch(() => null)
            if (!selectors) continue
            try {
                const baseUrl = automationService.getPlatformUrl(id, selectors)
                items.push({ platform: id, baseUrl })
            } catch {
                // 无可用 URL 的平台跳过
            }
        }
        const data = await authStateService.getStatesMap(items, { useCache: true })
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('update:get-state', () => {
    return { success: true, data: getUpdateState() }
})

ipcMain.handle('update:check', async () => {
    try {
        return await checkForUpdate(true)
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('app:get-version', () => {
    return { success: true, data: app.getVersion() }
})

ipcMain.handle('cli:get-status', async () => {
    try {
        return { success: true, data: await getCliStatus(store) }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('cli:add-to-path', async () => {
    try {
        await addCliDirToPath()
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('cli:dismiss-hint', async () => {
    await dismissCliHint(store)
    return { success: true }
})

ipcMain.handle('cache:get-stats', async () => {
    try {
        return { success: true, data: await getCacheStats() }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('cache:clear', async () => {
    try {
        return { success: true, data: await clearWebviewCaches() }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('session:open-google-auth-window', async () => {
    try {
        openCleanGoogleAuthWindow()
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('session:clear-google-cookies', async () => {
    try {
        await externalBrowserAuthService.resetPersistentProfiles()
        return { success: true, data: await clearGoogleAuthCookies() }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('session:import-cookies-json', async (_event, rawJson: unknown) => {
    try {
        if (typeof rawJson !== 'string') {
            return { success: false, error: 'Cookie JSON 参数格式无效' }
        }
        return { success: true, data: await importCookiesFromJson(rawJson) }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('session:start-external-google-login', async (_event, req?: unknown) => {
    try {
        let parsedReq: ExternalGoogleLoginRequest | undefined
        if (req && typeof req === 'object' && !Array.isArray(req)) {
            const raw = req as Record<string, unknown>
            parsedReq = {
                ...(typeof raw.targetUrl === 'string' ? { targetUrl: raw.targetUrl } : {}),
                ...(typeof raw.targetWcId === 'number' && Number.isFinite(raw.targetWcId) ? { targetWcId: raw.targetWcId } : {}),
                ...(typeof raw.fallbackReturnUrl === 'string' ? { fallbackReturnUrl: raw.fallbackReturnUrl } : {}),
                ...(typeof raw.addAccount === 'boolean' ? { addAccount: raw.addAccount } : {})
            }
        }
        return await externalBrowserAuthService.start(parsedReq)
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('session:finish-external-google-login', async () => {
    try {
        return externalBrowserAuthService.finish()
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('session:cancel-external-google-login', async () => {
    try {
        return externalBrowserAuthService.cancel()
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('session:get-external-auth-status', async () => {
    try {
        return { success: true, data: externalBrowserAuthService.getStatus() }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('cli:open-location', async (_event, target: 'cli' | 'skill') => {
    try {
        await openCliLocation(target)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// .docx 字节级编辑：渲染层持有 genoffice parse 产物并自行装配，
// 主进程只做字节 IO + mtime 冲突检测 + 备份，按路径键控无会话 ID。
ipcMain.handle('officeedit:open', async (_event, payload: { workspaceRoot: string; relativePath: string }) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        const data = await openOfficeEditFile(payload.workspaceRoot, payload.relativePath)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('officeedit:write', async (_event, payload: OfficeEditWriteInput) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        const data = await writeOfficeEditFile(payload)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('officeedit:close', async (_event, payload: { workspaceRoot: string; relativePath: string }) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        const data = await closeOfficeEditFile(payload.workspaceRoot, payload.relativePath)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})
}
