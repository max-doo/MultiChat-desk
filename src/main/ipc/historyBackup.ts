// historyBackup 域 IPC：历史/总结历史分页查询（含动态注册循环）、
// 旧版数据迁移信息、跨机备份导出/恢复。
import { ipcMain, dialog, BrowserWindow } from 'electron'
import { defaultBackupFileName, BACKUP_DIALOG_FILTER } from '../services/backupService'
import type { BackupRestoreOptions } from '../../shared/types/backup'
import { getLegacyDataInfo, cleanupLegacyData } from '../userDataMigration'
import type { IpcContext } from './context'

export function registerHistoryBackupIpc(ctx: IpcContext): void {
    const { historyManager, backupService, restartApp, appThemeService } = ctx

const historyResult = async (operation: () => Promise<unknown>, changed = false): Promise<{ success: boolean; data?: unknown; error?: string }> => {
    try {
        const data = await operation()
        if (changed) BrowserWindow.getAllWindows().forEach(window => window.webContents.send('history:changed'))
        return { success: true, data }
    } catch (error) { return { success: false, error: error instanceof Error ? error.message : '历史操作失败' } }
}

// history/summary-history 分页与总数的循环动态注册：不可拆分的注册单元，
// 禁止逐通道拆开（拆分方案 §6 动态注册处置）。
for (const [prefix, kind] of [['history', 'conversation'], ['summary-history', 'summary']] as const) {
    ipcMain.handle(`${prefix}:get-page`, (_event, offset: number, limit: number) => historyResult(() => historyManager.page(kind, offset, limit)))
    ipcMain.handle(`${prefix}:get-total-count`, () => historyResult(() => historyManager.count(kind)))
}

ipcMain.handle('history:search', (_event, kind: 'conversation' | 'summary', query: string) => historyResult(() => historyManager.search(kind, query)))

ipcMain.handle('history:status', () => historyResult(() => historyManager.status()))

ipcMain.handle('history:get', (_event, kind: 'conversation' | 'summary', id: string) => historyResult(() => historyManager.get(kind, id)))

ipcMain.handle('history:create', (_event, kind: 'conversation' | 'summary', item: unknown) => historyResult(() => historyManager.create(kind, item), true))

ipcMain.handle('history:update', (_event, kind: 'conversation' | 'summary', id: string, patch: unknown) => historyResult(() => historyManager.update(kind, id, patch), true))

ipcMain.handle('history:remove', (_event, kind: 'conversation' | 'summary', ids: string[]) => historyResult(() => historyManager.remove(kind, ids), true))

ipcMain.handle('history:import', (_event, kind: 'conversation' | 'summary', values: unknown, overwrite = false) => historyResult(() => historyManager.import(kind, values, overwrite), true))

ipcMain.handle('migration:get-legacy-info', async () => {
    try {
        return { success: true, data: await getLegacyDataInfo() }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('migration:cleanup-legacy', async () => {
    try {
        return { success: true, data: await cleanupLegacyData() }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('backup:export', async (event) => {
    try {
        const owner = BrowserWindow.fromWebContents(event.sender)
        if (!owner) return { success: false, error: '找不到当前窗口' }
        const result = await dialog.showSaveDialog(owner, {
            title: '导出数据备份',
            defaultPath: defaultBackupFileName(),
            filters: [BACKUP_DIALOG_FILTER]
        })
        if (result.canceled || !result.filePath) return { success: false, error: '用户取消' }
        const data = await backupService.exportBackup(result.filePath)
        return { success: true, data }
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
})

ipcMain.handle('backup:pick', async (event) => {
    try {
        const owner = BrowserWindow.fromWebContents(event.sender)
        if (!owner) return { success: false, error: '找不到当前窗口' }
        const result = await dialog.showOpenDialog(owner, {
            title: '选择备份文件',
            properties: ['openFile'],
            filters: [BACKUP_DIALOG_FILTER]
        })
        if (result.canceled || result.filePaths.length === 0) return { success: false, error: '用户取消' }
        return { success: true, data: result.filePaths[0] }
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
})

ipcMain.handle('backup:preview', async (_event, filePath: string) => {
    try {
        if (typeof filePath !== 'string' || !filePath) throw new Error('备份路径无效')
        return { success: true, data: await backupService.previewBackup(filePath) }
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
})

ipcMain.handle('backup:restore', async (_event, filePath: string, options: BackupRestoreOptions) => {
    try {
        if (typeof filePath !== 'string' || !filePath) throw new Error('备份路径无效')
        if (!options || typeof options !== 'object') throw new Error('恢复选项无效')
        const data = await backupService.restoreBackup(filePath, options)
        appThemeService.reloadFromStore()
        return { success: true, data }
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
})

ipcMain.handle('backup:restart', () => {
    try {
        restartApp()
        return { success: true }
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
})
}
