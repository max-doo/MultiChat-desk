import { ipcRenderer } from 'electron'
import type { BackupExportResult, BackupPreview, BackupRestoreOptions, BackupRestoreResult } from '../../shared/types/backup'
import type { DataImportResult, HistoryKind, HistoryListItem, HistoryRecord, SummaryHistoryListItem } from '../../shared/types/history'

export const historyBackupApi = {
  // History 分页（只读，磁盘 1000 / 内存 100 分层）
  historyGetPage: (offset: number, limit: number): Promise<{ success: boolean; data?: HistoryListItem[]; error?: string }> => ipcRenderer.invoke('history:get-page', offset, limit),
  historyGetTotalCount: (): Promise<{ success: boolean; data?: number; error?: string }> => ipcRenderer.invoke('history:get-total-count'),
  summaryHistoryGetPage: (offset: number, limit: number): Promise<{ success: boolean; data?: SummaryHistoryListItem[]; error?: string }> => ipcRenderer.invoke('summary-history:get-page', offset, limit),
  summaryHistoryGetTotalCount: (): Promise<{ success: boolean; data?: number; error?: string }> => ipcRenderer.invoke('summary-history:get-total-count'),
  historySearch: (kind: HistoryKind, query: string): Promise<{ success: boolean; data?: (HistoryListItem | SummaryHistoryListItem)[]; error?: string }> => ipcRenderer.invoke('history:search', kind, query),
  historyStatus: (): Promise<{ success: boolean; data?: { error: string; warnings: string[] }; error?: string }> => ipcRenderer.invoke('history:status'),
  historyGet: (kind: HistoryKind, id: string): Promise<{ success: boolean; data?: HistoryRecord; error?: string }> => ipcRenderer.invoke('history:get', kind, id),
  historyCreate: (kind: HistoryKind, item: HistoryRecord): Promise<{ success: boolean; data?: HistoryRecord; error?: string }> => ipcRenderer.invoke('history:create', kind, item),
  historyUpdate: (kind: HistoryKind, id: string, patch: Partial<HistoryRecord>): Promise<{ success: boolean; data?: HistoryRecord; error?: string }> => ipcRenderer.invoke('history:update', kind, id, patch),
  historyRemove: (kind: HistoryKind, ids: string[]): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('history:remove', kind, ids),
  historyImport: (kind: HistoryKind, values: unknown, overwrite = false): Promise<{ success: boolean; data?: DataImportResult; error?: string }> => ipcRenderer.invoke('history:import', kind, values, overwrite),
  onHistoryChanged: (callback: () => void): (() => void) => {
    ipcRenderer.on('history:changed', callback)
    return () => { ipcRenderer.removeListener('history:changed', callback) }
  },
  backupExport: (): Promise<{ success: boolean; data?: BackupExportResult; error?: string }> =>
    ipcRenderer.invoke('backup:export'),
  backupPick: (): Promise<{ success: boolean; data?: string; error?: string }> =>
    ipcRenderer.invoke('backup:pick'),
  backupPreview: (filePath: string): Promise<{ success: boolean; data?: BackupPreview; error?: string }> =>
    ipcRenderer.invoke('backup:preview', filePath),
  backupRestore: (filePath: string, options: BackupRestoreOptions): Promise<{ success: boolean; data?: BackupRestoreResult; error?: string }> =>
    ipcRenderer.invoke('backup:restore', filePath, options),
  backupRestart: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('backup:restart'),
  migrationGetLegacyInfo: (): Promise<{ success: boolean; data?: { exists: boolean; bytes: number; paths: string[] }; error?: string }> =>
    ipcRenderer.invoke('migration:get-legacy-info'),
  migrationCleanupLegacy: (): Promise<{ success: boolean; data?: { removed: number }; error?: string }> =>
    ipcRenderer.invoke('migration:cleanup-legacy')
}
