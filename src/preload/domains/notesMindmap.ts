import { ipcRenderer } from 'electron'
import type { AnnotationCaptureRequest, LegacyMigrationPendingSummary, LegacyMigrationProgress, LegacyMigrationResult } from '../../shared/types/annotations'
import type { DataImportResult } from '../../shared/types/history'
import type { ConversationMindmap, MindmapCandidate, MindmapLibraryEntry, MindmapMaterial, MindmapModifyRequest, MindmapSelection, MindmapTask, NoteConversation, NoteDraft, NoteHighlight, NoteSelectionRect, WorkbenchMindmapIndexEntry } from '../../shared/types/notes'
import type { WebClipCaptureData, WebClipFolderEntry, WebClipSaveNotePayload, WebClipSaveNoteResult } from '../../shared/types/webclip'
import type { FrontmatterBackupClearResult, FrontmatterBackupSummary } from '../../shared/types/workbench'

export const notesMindmapApi = {
  notesForSource: (key: string): Promise<{ success: boolean; data?: NoteConversation; error?: string }> => ipcRenderer.invoke('notes:source', key),
  notesGet: (id: string): Promise<{ success: boolean; data?: NoteConversation; error?: string }> => ipcRenderer.invoke('notes:get', id),
  notesSummaries: (query?: string): Promise<{ success: boolean; data?: NoteConversation[]; error?: string }> => ipcRenderer.invoke('notes:summaries', query),
  notesImport: (values: unknown, overwrite = false): Promise<{ success: boolean; data?: DataImportResult; error?: string }> => ipcRenderer.invoke('notes:import', values, overwrite),
  notesList: (): Promise<{ success: boolean; data?: NoteConversation[]; error?: string }> => ipcRenderer.invoke('notes:list'),
  // 采集结果仅暂存于当前窗口；导图成功生成/创建后才与快照一起持久化。
  notesCaptureSource: (id: number, platform: string, name: string): Promise<{ success: boolean; data?: NoteConversation; error?: string }> => ipcRenderer.invoke('notes:capture-source', id, platform, name),
  mindmapsStart: (conversationId: string | null, platform: string, additionalRequirements?: string, material?: MindmapMaterial, target?: 'global' | { vaultRoot: string }, overwriteMindmapId?: string): Promise<{ success: boolean; data?: MindmapTask; error?: string }> => ipcRenderer.invoke('mindmaps:start', conversationId, platform, additionalRequirements, material, target, overwriteMindmapId),
  mindmapsTask: (): Promise<{ success: boolean; data?: MindmapTask | null; error?: string }> => ipcRenderer.invoke('mindmaps:task'),
  // Context flags and owned source webview identity are part of the shared request; main performs capture.
  mindmapsModify: (request: MindmapModifyRequest): Promise<{ success: boolean; data?: MindmapTask; error?: string }> => ipcRenderer.invoke('mindmaps:modify', request),
  mindmapsCandidate: (mapId: string): Promise<{ success: boolean; data?: MindmapCandidate | null; error?: string }> => ipcRenderer.invoke('mindmaps:candidate', mapId),
  mindmapsApply: (mapId: string, candidateId: string): Promise<{ success: boolean; data?: ConversationMindmap; error?: string; conflict?: 'file-changed' }> => ipcRenderer.invoke('mindmaps:apply', mapId, candidateId),
  mindmapsDiscard: (mapId: string, candidateId: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('mindmaps:discard', mapId, candidateId),
  mindmapsAsk: (id: number, platformId: string, conversationId: string, question: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('mindmaps:ask', id, platformId, conversationId, question),
  onMindmapSelection: (cb: (selection: MindmapSelection) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, selection: MindmapSelection): void => cb(selection)
    ipcRenderer.on('mindmaps:selection', handler)
    return () => ipcRenderer.removeListener('mindmaps:selection', handler)
  },
  mindmapsCancel: (id: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('mindmaps:cancel', id),
  mindmapsShow: (id: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('mindmaps:show', id),
  mindmapsUpdate: (id: string, markdown: string, title: string, updatedAt: number, expectedMarkdown?: string, force?: boolean): Promise<{ success: boolean; data?: ConversationMindmap; error?: string; conflict?: 'file-changed' }> => ipcRenderer.invoke('mindmaps:update', id, markdown, title, updatedAt, expectedMarkdown, force),
  mindmapsDelete: (id: string): Promise<{ success: boolean; data?: { conflict?: 'duplicate' | 'source-mismatch' }; error?: string }> => ipcRenderer.invoke('mindmaps:delete', id),
  mindmapsSetSource: (id: string, source: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('mindmaps:set-source', id, source),
  mindmapLibraryList: (vaultRoots?: string[]): Promise<{ success: boolean; data?: { global: MindmapLibraryEntry[]; vaults: Record<string, MindmapLibraryEntry[]>; unreadable: string[]; overflow: boolean; defaultVaultRoot: string }; error?: string }> => ipcRenderer.invoke('mindmap-library:list', vaultRoots),
  mindmapLibraryResolve: (id: string): Promise<{ success: boolean; data?: { root: string; scope: 'global' | 'vault'; entry: WorkbenchMindmapIndexEntry; duplicate: boolean } | null; error?: string }> => ipcRenderer.invoke('mindmap-library:resolve', id),
  mindmapLibraryCreate: (target: 'global' | { vaultRoot: string } | undefined, seed?: { title?: string; source?: string; platform?: string; markdown?: string }): Promise<{ success: boolean; data?: WorkbenchMindmapIndexEntry; error?: string }> => ipcRenderer.invoke('mindmap-library:create', target, seed),
  onMindmapTaskChanged: (cb: (task: MindmapTask) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, task: MindmapTask): void => cb(task)
    ipcRenderer.on('mindmaps:task-changed', handler)
    return () => { ipcRenderer.removeListener('mindmaps:task-changed', handler) }
  },
  notesAnchorsForUrl: (url: string): Promise<{ success: boolean; data?: NoteHighlight[]; error?: string }> => ipcRenderer.invoke('notes:anchors-for-url', url),
  onNotesChanged: (cb: () => void): (() => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('notes:changed', handler)
    return () => { ipcRenderer.removeListener('notes:changed', handler) }
  },
  notesSave: (draft: NoteDraft, comment: string): Promise<{ success: boolean; data?: NoteConversation; error?: string }> => ipcRenderer.invoke('notes:save', draft, comment),
  notesUpdate: (conversationId: string, noteId: string, comment: string): Promise<{ success: boolean; data?: NoteConversation; error?: string }> => ipcRenderer.invoke('notes:update', conversationId, noteId, comment),
  notesDelete: (conversationId: string, noteId: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('notes:delete', conversationId, noteId),
  notesExport: (): Promise<{ success: boolean; data?: boolean; error?: string }> => ipcRenderer.invoke('notes:export'),
  notesMigrationPending: (): Promise<{ success: boolean; data?: LegacyMigrationPendingSummary; error?: string }> => ipcRenderer.invoke('notes:migration-pending'),
  notesRetryMigrationRecord: (id: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('notes:retry-migration-record', id),
  notesMigrateLegacy: (jobId?: string): Promise<{ success: boolean; data?: LegacyMigrationResult; error?: string }> => ipcRenderer.invoke('notes:migrate-legacy', jobId),
  notesCancelMigration: (jobId: string): Promise<{ success: boolean; data?: { status: 'paused' }; error?: string }> => ipcRenderer.invoke('notes:cancel-migration', jobId),
  notesResumeMigration: (jobId: string): Promise<{ success: boolean; data?: { jobId: string; targetWorkspaceRoot: string; targetConversationDir: string }; error?: string }> => ipcRenderer.invoke('notes:resume-migration', jobId),
  notesAbandonMigration: (jobId: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('notes:abandon-migration', jobId),
  notesFrontmatterBackups: (): Promise<{ success: boolean; data?: FrontmatterBackupSummary; error?: string }> =>
    ipcRenderer.invoke('notes:frontmatter-backups'),
  notesClearFrontmatterBackups: (): Promise<{ success: boolean; data?: FrontmatterBackupClearResult; error?: string }> =>
    ipcRenderer.invoke('notes:clear-frontmatter-backups'),
  onNotesMigrationProgress: (cb: (progress: LegacyMigrationProgress) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: LegacyMigrationProgress): void => cb(progress)
    ipcRenderer.on('notes:migration-progress', handler)
    return () => { ipcRenderer.removeListener('notes:migration-progress', handler) }
  },
  onNoteCapture: (cb: (payload: { draft?: NoteDraft; webContentsId?: number; rect?: NoteSelectionRect; error?: string }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { draft?: NoteDraft; webContentsId?: number; rect?: NoteSelectionRect; error?: string }): void => cb(payload)
    ipcRenderer.on('notes:capture', handler)
    return () => { ipcRenderer.removeListener('notes:capture', handler) }
  },
  onAnnotationCapture: (cb: (payload: AnnotationCaptureRequest) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AnnotationCaptureRequest): void => cb(payload)
    ipcRenderer.on('annotations:capture', handler)
    return () => { ipcRenderer.removeListener('annotations:capture', handler) }
  },
  onAnnotationCaptureError: (cb: (payload: { error: string }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { error: string }): void => cb(payload)
    ipcRenderer.on('annotations:capture-error', handler)
    return () => { ipcRenderer.removeListener('annotations:capture-error', handler) }
  },
  // 浏览器面板网页剪藏（自由模式 web 面板）：抓取正文（与 web_fetch 同一清洗引擎）、
  // 保存笔记、列目标工作区文件夹。TXT 落盘在 webfetch 结果文件夹由主进程统一完成。
  webclip: {
    capture: (url: string): Promise<{ success: boolean; data?: WebClipCaptureData; error?: string }> =>
      ipcRenderer.invoke('webclip:capture', { url }),
    saveNote: (payload: WebClipSaveNotePayload): Promise<{ success: boolean; data?: WebClipSaveNoteResult; error?: string }> =>
      ipcRenderer.invoke('webclip:save-note', payload),
    listFolders: (targetWorkspaceRoot: string): Promise<{ success: boolean; data?: WebClipFolderEntry[]; error?: string }> =>
      ipcRenderer.invoke('webclip:list-folders', { targetWorkspaceRoot })
  }
}
