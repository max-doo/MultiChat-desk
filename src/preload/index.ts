import type { HistoryListItem, SummaryHistoryListItem, HistoryKind, HistoryRecord, DataImportResult } from '../shared/types/history'
import { contextBridge, ipcRenderer, webFrame } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type { NoteConversation, NoteDraft, NoteHighlight, NoteSelectionRect, ConversationMindmap, MindmapTask, MindmapModifyRequest, MindmapCandidate, MindmapSelection, MindmapMaterial, MindmapFileState, MindmapFileReason, MindmapLibraryEntry, WorkbenchMindmapIndexEntry } from '../shared/types/notes'
import type {
  Annotation,
  AnnotationAnchor,
  AnnotationCaptureRequest,
  AnnotationChangedEvent,
  AnnotationSource,
  CapturedDocumentRef,
  CaptureExcerptInput,
  CaptureExcerptResult,
  CaptureSourceInput,
  CaptureSourceResult,
  DocumentResolution,
  EnsureDocumentInput,
  EnsureDocumentResult,
  DefaultWorkspaceInfo,
  WorkbenchWorkspaceSession,
  LegacyMigrationPendingSummary,
  LegacyMigrationProgress,
  LegacyMigrationResult,
  WorkspaceAnnotationDocumentGroup
} from '../shared/types/annotations'
import type {
  WebviewContextMenuData,
  WebviewContextMenuActionRequest,
  WorkbenchHtmlContextMenuData
} from '../shared/types/contextMenu'
import type { WorkerRecord, WorkerChangedPayload, WorkerMeta } from '../shared/types/subagent'
import type { CliIntegrationStatus } from '../shared/types/cli'
import type { TaskSplitTask } from '../shared/types/taskSplit'
import type {
  AppQuitProblem,
  AppQuitRequest,
  AppQuitResponse,
  UpdateResponse,
  UpdateState
} from '../shared/types/update'
import type {
  BrowserBookmarkAddLinkInput,
  BrowserBookmarkAddShortcutInput,
  BrowserBookmarkCreateFolderInput,
  BrowserBookmarkImportResult,
  BrowserBookmarkMutationResult,
  BrowserBookmarksDocument,
  BrowserBookmarkRenameInput,
  BrowserBookmarkSource
} from '../shared/types/browserBookmarks'
import type {
  BrowserHistoryListInput,
  BrowserHistoryListResult,
  BrowserHistoryNavigationSource,
  BrowserHistoryRecordInput,
  BrowserHistoryRetentionDays,
  BrowserHistorySettings,
  BrowserHistorySuggestInput,
  BrowserHistorySuggestResult,
  BrowserHistoryUpdateMetaInput
} from '../shared/types/browserHistory'
import type { BrowserCommand } from '../shared/utils/browserShortcuts'
import type { GeminiCanvasExtractedData, GeminiCanvasMainFramePayload } from '../shared/types/geminiCanvas'
import type {
  BrowserPermissionRequest,
  BrowserSitePermission,
  BrowserSitePermissionDecision,
  BrowserSitePermissionEntry
} from '../shared/types/browserPermissions'
import type { BrowserDownloadsChangedEvent } from '../shared/types/browserDownloads'
import type {
  AgentActiveModel,
  AgentApprovalNarration,
  AgentAuthOperation,
  AgentAuthType,
  AgentCompactResult,
  AgentCustomGatewaySpec,
  AgentEditorContext,
  AgentGlobalMemoryEntry,
  AgentGlobalMemoryFile,
  AgentFavoriteModel,
  AgentForkOrigin,
  AgentGatewayTestResult,
  AgentModelConnectivityEvent,
  AgentModelConnectivityRunInfo,
  AgentModelConnectivityState,
  AgentModelConnectivityTarget,
  AgentProviderQuota,
  AgentRuntimeSnapshot,
  AgentSessionStatus,
  AgentThinkingLevel,
  AgentWorkspaceLeaseEvent
} from '../shared/types/agentRuntime'
import type { CompressionConfig } from '../shared/types/agentCompression'
import type { SessionNamingConfigView, SessionNamingBatchResult } from '../shared/types/sessionNaming'
import type { OfficeEditOpenResult, OfficeEditWriteInput, OfficeEditWriteResult } from '../shared/types/officeEdit'
import type {
  EpubDraftStageInput,
  EpubOpenResult,
  EpubPickImageResult,
  EpubSavePatch,
  EpubSaveResult,
  EpubSearchMatch
} from '../shared/types/epub'
import type {
  GenOfficeExportImagesTarget,
  GenOfficeExportResult,
  GenOfficeOrganizerOpenResult,
  GenOfficeOrganizerSaveResult,
  GenOfficePdfInternalLink,
  GenOfficePickDocxResult,
  GenOfficePickLinkFileResult,
  GenOfficePickThemeResult,
  GenOfficePrinterInfo,
  GenOfficePrintJob,
  GenOfficePrintPaper,
  GenOfficePrintPdfBufferResult,
  GenOfficePrintResult,
  GenOfficeReadFileBytesResult,
  GenOfficeSaveFileResult,
  GenOfficeSavedThemeEntry,
  GenOfficeSpellLanguages,
  GenOfficeTakeExportPdfResult,
  GenOfficeWriteExportImageResult
} from '../shared/types/genofficeIpc'
import type {
  WorkspaceActivateResult,
  WorkspaceReleaseResult,
  WorkbenchWorkspaceRegistrationInfo
} from '../shared/types/workspaceScope'
import type { SystemMemoryPressureEvent, SystemRenderProcessGoneEvent } from '../shared/types/systemEvents'
import type { AppThemeState, AppThemePreference } from '../shared/types/appAppearance'
import type { BackupExportResult, BackupPreview, BackupRestoreOptions, BackupRestoreResult } from '../shared/types/backup'
import type {
  TerminalCreateOptions,
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalProcessNode,
  TerminalSessionInfo
} from '../shared/types/terminal'
import type {
  DiffReviewChangedPayload,
  DiffReviewRecord,
  DiffReviewRecordSummary
} from '../shared/types/diffReview'
import type {
  WorkbenchFileNode,
  WorkbenchReadTreeOptions,
  WorkbenchReadDirectoryResult,
  WorkbenchSearchResult,
  WorkbenchFileInfo,
  WorkbenchWriteResult,
  WorkbenchSelectFolderResult,
  WorkbenchNodeType,
  WorkspaceTagInfo,
  WorkspaceLinkEntry,
  WorkspaceUnreferencedImagesSummary,
  WorkbenchArchiveListResult,
  WorkbenchArchiveReadEntryResult,
  WorkbenchArchiveExtractResult,
  WorkbenchArchiveExtractMode,
  GitStatus,
  GitActionResult,
  GitHistoryItem,
  GitCommitDetail,
  GitBaselineResult,
  GitignoreSnapshot,
  GitignoreCategory,
  GitRemoteInfo,
  FrontmatterBackupSummary,
  FrontmatterBackupClearResult
} from '../shared/types/workbench'
import type {
  WebClipCaptureData,
  WebClipFolderEntry,
  WebClipSaveNotePayload,
  WebClipSaveNoteResult
} from '../shared/types/webclip'
import type {
  CookieImportResult,
  ExternalAuthStatus,
  ExternalGoogleLoginRequest,
  GoogleCookieClearResult
} from '../shared/types/sessionCookies'

interface FileData {
  filePath: string
  fileName: string
  mimeType: string
  size: number
  mtimeMs?: number
}

interface GetFileInfoResult {
  success: boolean
  data?: FileData
  error?: string
}

interface AgentApprovalRequestWire {
  requestId: string
  sessionId: string
  toolCallId: string
  toolName: string
  args: Record<string, unknown>
  reason: string
  createdAt?: number
  narration?: AgentApprovalNarration
  /** 审批模型"不确定转人工"时撰写的影响解释（用户-facing）。 */
  modelExplanation?: string
  workerId?: string
  workerSessionId?: string
  workerMeta?: WorkerMeta
}

interface AgentApprovalSettledWire {
  requestId?: string
  sessionId?: string
  workerId?: string
  reason: 'resolved' | 'timeout' | 'cancelled'
}

const initialAppearanceState = ipcRenderer.sendSync('appearance:get-state-sync') as AppThemeState

const api = {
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

  taskSplitStart: (goal: string, platform: string, windowCount: number): Promise<{ success: boolean; data?: TaskSplitTask; error?: string }> =>
    ipcRenderer.invoke('tasksplit:start', goal, platform, windowCount),
  taskSplitTask: (): Promise<{ success: boolean; data?: TaskSplitTask | null; error?: string }> =>
    ipcRenderer.invoke('tasksplit:task'),
  taskSplitCancel: (id: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('tasksplit:cancel', id),
  taskSplitShow: (id: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('tasksplit:show', id),
  onTaskSplitChanged: (cb: (task: TaskSplitTask) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, task: TaskSplitTask): void => cb(task)
    ipcRenderer.on('tasksplit:task-changed', handler)
    return () => ipcRenderer.removeListener('tasksplit:task-changed', handler)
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

  writeTempMarkdown: (params: {
    content: string
    fileName?: string
  }): Promise<{ success: boolean; filePath?: string; error?: string }> =>
    ipcRenderer.invoke('write-temp-markdown', params),

  openBrowserWindow: (url: string): Promise<void> => ipcRenderer.invoke('open-browser-window', url),

  updateGetState: (): Promise<UpdateResponse> =>
    ipcRenderer.invoke('update:get-state'),
  updateCheck: (): Promise<UpdateResponse> =>
    ipcRenderer.invoke('update:check'),
  updateStart: (candidateId: string): Promise<UpdateResponse> =>
    ipcRenderer.invoke('update:start', { candidateId }),
  updateDefer: (candidateId: string): Promise<UpdateResponse> =>
    ipcRenderer.invoke('update:defer', { candidateId }),
  updateInstall: (candidateId: string): Promise<UpdateResponse> =>
    ipcRenderer.invoke('update:install', { candidateId }),
  updateOpenDmg: (candidateId: string): Promise<UpdateResponse> =>
    ipcRenderer.invoke('update:open-dmg', { candidateId }),
  updateRevealDmg: (candidateId: string): Promise<UpdateResponse> =>
    ipcRenderer.invoke('update:reveal-dmg', { candidateId }),
  onUpdateStateChange: (callback: (state: UpdateState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, updateState: UpdateState): void => callback(updateState)
    ipcRenderer.on('update:state', listener)
    return () => {
      ipcRenderer.removeListener('update:state', listener)
    }
  },

  getAppVersion: (): Promise<{ success: boolean; data?: string; error?: string }> =>
    ipcRenderer.invoke('app:get-version'),

  saveImageFromURL: (url: string, defaultDir?: string): Promise<{ success: boolean; filePath?: string; error?: string }> =>
    ipcRenderer.invoke('save-image-from-url', url, defaultDir),
  downloadAllImages: (payload: {
    items: Array<{ modelId: string; wcId: number | null; images: Array<{ src: string; mime?: string }> }>
  }): Promise<{ success: boolean; data?: { perModel: Array<{ modelId: string; saved: number; failed: number; errors: string[] }> }; error?: string }> =>
    ipcRenderer.invoke('image:download-all', payload),
  triggerNativeDownloads: (payload: {
    items: Array<{ modelId: string; wcId: number | null; clicked: number }>
  }): Promise<{ success: boolean; data?: { dir: string; ts: string; wcIds: number[] }; error?: string }> =>
    ipcRenderer.invoke('image:download-via-native:prepare', payload),
  waitNativeDownloads: (payload: {
    wcIds: number[]
  }): Promise<{ success: boolean; data?: { perModel: Array<{ modelId: string; saved: number; failed: number; errors: string[] }> }; error?: string }> =>
    ipcRenderer.invoke('image:download-via-native:wait', payload),

  onGeminiAccountSwitched: (callback: (url: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, url: string) => callback(url)
    ipcRenderer.on('gemini-account-switched', listener)
    return () => {
      ipcRenderer.removeListener('gemini-account-switched', listener)
    }
  },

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

  cliGetStatus: (): Promise<{ success: boolean; data?: CliIntegrationStatus; error?: string }> => ipcRenderer.invoke('cli:get-status'),
  cliAddToPath: (): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('cli:add-to-path'),
  cliDismissHint: (): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('cli:dismiss-hint'),
  cliOpenLocation: (target: 'cli' | 'skill'): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('cli:open-location', target),

  cacheGetStats: (): Promise<{ success: boolean; data?: { bytes: number }; error?: string }> =>
    ipcRenderer.invoke('cache:get-stats'),
  cacheClear: (): Promise<{ success: boolean; data?: { remainingBytes: number; freedBytes: number }; error?: string }> =>
    ipcRenderer.invoke('cache:clear'),
  sessionOpenGoogleAuthWindow: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('session:open-google-auth-window'),
  sessionClearGoogleCookies: (): Promise<{ success: boolean; data?: GoogleCookieClearResult; error?: string }> =>
    ipcRenderer.invoke('session:clear-google-cookies'),
  sessionImportCookiesJson: (rawJson: string): Promise<{ success: boolean; data?: CookieImportResult; error?: string }> =>
    ipcRenderer.invoke('session:import-cookies-json', rawJson),
  sessionStartExternalGoogleLogin: (req?: ExternalGoogleLoginRequest): Promise<{ success: boolean; data?: ExternalAuthStatus; error?: string }> =>
    ipcRenderer.invoke('session:start-external-google-login', req),
  sessionFinishExternalGoogleLogin: (): Promise<{ success: boolean; data?: ExternalAuthStatus; error?: string }> =>
    ipcRenderer.invoke('session:finish-external-google-login'),
  sessionCancelExternalGoogleLogin: (): Promise<{ success: boolean; data?: ExternalAuthStatus; error?: string }> =>
    ipcRenderer.invoke('session:cancel-external-google-login'),
  sessionGetExternalAuthStatus: (): Promise<{ success: boolean; data?: ExternalAuthStatus; error?: string }> =>
    ipcRenderer.invoke('session:get-external-auth-status'),
  onExternalAuthStatus: (cb: (status: ExternalAuthStatus) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, status: ExternalAuthStatus): void => cb(status)
    ipcRenderer.on('session:external-auth-status', handler)
    return () => { ipcRenderer.removeListener('session:external-auth-status', handler) }
  },
  migrationGetLegacyInfo: (): Promise<{ success: boolean; data?: { exists: boolean; bytes: number; paths: string[] }; error?: string }> =>
    ipcRenderer.invoke('migration:get-legacy-info'),
  migrationCleanupLegacy: (): Promise<{ success: boolean; data?: { removed: number }; error?: string }> =>
    ipcRenderer.invoke('migration:cleanup-legacy'),

  toolbarAction: (action: 'quick' | 'summarize' | 'translate' | 'copy' | 'search'): void => {
    ipcRenderer.send('toolbar:trigger-action', { action })
  },
  toolbarHide: (): void => {
    ipcRenderer.send('toolbar:hide')
  },
  selectionToolbarGet: (): Promise<{ success: boolean; data?: boolean; error?: string }> => ipcRenderer.invoke('selection-toolbar:get'),
  selectionToolbarSet: (enabled: boolean): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('selection-toolbar:set', enabled),
  selectionPermissionGet: (): Promise<{ success: boolean; data?: string; error?: string }> => ipcRenderer.invoke('selection-permission:get'),
  selectionPermissionRequest: (): Promise<{ success: boolean; data?: string; error?: string }> => ipcRenderer.invoke('selection-permission:request'),
  selectionInputMonitoringStatus: (): Promise<{ success: boolean; data?: boolean; error?: string }> => ipcRenderer.invoke('selection-toolbar:input-monitoring-status'),
  selectionOpenPrivacySettings: (pane: 'accessibility' | 'input-monitoring'): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('selection:open-privacy-settings', pane),
  onInputMonitoringSuspected: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('selection-toolbar:input-monitoring-suspected', listener)
    return () => ipcRenderer.removeListener('selection-toolbar:input-monitoring-suspected', listener)
  },

  automationExecute: (platformId: string, prompt: string): Promise<{ success: boolean; data?: unknown; error?: string }> => ipcRenderer.invoke('automation:execute', platformId, prompt),
  automationCollectResult: (platformId: string): Promise<{ success: boolean; data?: string; error?: string }> => ipcRenderer.invoke('automation:collect-result', platformId),
  automationDevTestExec: (platformId: string, prompt: string): Promise<{ success: boolean; data?: unknown; error?: string }> => ipcRenderer.invoke('automation:dev-test-exec', platformId, prompt),
  /** 发送 prompt 并延迟收集结果（collectDelayMs 默认 5000ms） */
  automationSendPrompt: (platformId: string, prompt: string, collectDelayMs?: number): Promise<{ success: boolean; data?: string; error?: string }> => ipcRenderer.invoke('automation:send-prompt', platformId, prompt, collectDelayMs),
  /** 仅收集指定平台的最新回复 */
  automationCollect: (platformId: string): Promise<{ success: boolean; data?: string; error?: string }> => ipcRenderer.invoke('automation:collect', platformId),
  /** 查询各平台当前登录态（不触发额外网页加载） */
  getPlatformAuthStates: (platformIds?: string[]): Promise<{
    success: boolean
    data?: Record<string, { platform: string; signedIn?: boolean; matchedCookie?: string; source?: 'cookie' | 'storage' | 'cache' }>
    error?: string
  }> => ipcRenderer.invoke('auth:platform-states', platformIds),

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
  },

  /** 在系统默认浏览器中打开 http/https 链接 */
  openExternal: (url: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('shell:open-external', { url }),

  workbench: {
    selectFolder: (): Promise<{ success: boolean; data?: WorkbenchSelectFolderResult | null; error?: string }> =>
      ipcRenderer.invoke('workbench:select-folder'),
    ensureDefaultWorkspace: (): Promise<{ success: boolean; data?: WorkbenchSelectFolderResult; error?: string }> =>
      ipcRenderer.invoke('workbench:ensure-default'),
    getDefaultWorkspace: (): Promise<{ success: boolean; data?: DefaultWorkspaceInfo; error?: string }> =>
      ipcRenderer.invoke('workbench:get-default-workspace'),
    getSettings: (workspaceRoot: string): Promise<{ success: boolean; data?: { conversationDir: string; warning?: string }; error?: string }> =>
      ipcRenderer.invoke('workbench:get-settings', { workspaceRoot }),
    setSettings: (workspaceRoot: string, settings: { conversationDir: string }): Promise<{ success: boolean; data?: { conversationDir: string }; error?: string }> =>
      ipcRenderer.invoke('workbench:set-settings', { workspaceRoot, settings }),
    activateWorkspace: (workspaceRoot: string): Promise<{ success: boolean; data?: WorkbenchWorkspaceSession; error?: string }> =>
      ipcRenderer.invoke('workbench:activate-workspace', { workspaceRoot }),
    closeWorkspace: (workspaceRoot: string, generation: number): Promise<{ success: boolean; data?: WorkbenchWorkspaceSession; error?: string }> =>
      ipcRenderer.invoke('workbench:close-workspace', { workspaceRoot, generation }),
    /** 多工作区注册池：按 ownerId（paneId）登记引用；不传 ownerId 时归入 legacy 单工作区语义 */
    activateWorkspaceOwner: (workspaceRoot: string, ownerId?: string): Promise<{ success: boolean; data?: WorkspaceActivateResult; error?: string }> =>
      ipcRenderer.invoke('workbench:workspace-activate', { workspaceRoot, ownerId }),
    releaseWorkspaceOwner: (workspaceRoot: string, ownerId?: string): Promise<{ success: boolean; data?: WorkspaceReleaseResult; error?: string }> =>
      ipcRenderer.invoke('workbench:workspace-release', { workspaceRoot, ownerId }),
    /** 面板聚焦时刷新活跃时间：下载落盘按"最近活跃工作区"推断 */
    touchWorkspaceOwner: (workspaceRoot: string, ownerId?: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:workspace-touch', { workspaceRoot, ownerId }),
    listActiveWorkspaces: (): Promise<{ success: boolean; data?: WorkbenchWorkspaceRegistrationInfo[]; error?: string }> =>
      ipcRenderer.invoke('workbench:workspace-list-active'),
    readTree: (workspaceRoot: string, options?: WorkbenchReadTreeOptions): Promise<{ success: boolean; data?: WorkbenchFileNode[]; error?: string }> =>
      ipcRenderer.invoke('workbench:read-tree', { workspaceRoot, includeHidden: options?.includeHidden }),
    readDirectory: (workspaceRoot: string, relativePath: string, options?: WorkbenchReadTreeOptions): Promise<{ success: boolean; data?: WorkbenchReadDirectoryResult; error?: string }> =>
      ipcRenderer.invoke('workbench:read-directory', { workspaceRoot, relativePath, includeHidden: options?.includeHidden }),
    readFile: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: WorkbenchFileInfo; error?: string }> =>
      ipcRenderer.invoke('workbench:read-file', { workspaceRoot, relativePath }),
    readPdfRange: (workspaceRoot: string, relativePath: string, start: number, end: number): Promise<{ success: boolean; data?: { bytes: Uint8Array; size: number; mtime: number }; error?: string }> =>
      ipcRenderer.invoke('workbench:read-pdf-range', { workspaceRoot, relativePath, start, end }),
    readOfficeBytes: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: { bytes: Uint8Array; size: number; mtime: number }; error?: string }> =>
      ipcRenderer.invoke('workbench:read-office-bytes', { workspaceRoot, relativePath }),
    listArchive: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: WorkbenchArchiveListResult; error?: string }> =>
      ipcRenderer.invoke('workbench:archive-list', { workspaceRoot, relativePath }),
    readArchiveEntry: (
      workspaceRoot: string,
      relativePath: string,
      entryName: string
    ): Promise<{ success: boolean; data?: WorkbenchArchiveReadEntryResult; error?: string }> =>
      ipcRenderer.invoke('workbench:archive-read-entry', { workspaceRoot, relativePath, entryName }),
    extractArchive: (
      workspaceRoot: string,
      relativePath: string,
      mode: WorkbenchArchiveExtractMode
    ): Promise<{ success: boolean; data?: WorkbenchArchiveExtractResult; error?: string }> =>
      ipcRenderer.invoke('workbench:archive-extract', { workspaceRoot, relativePath, mode }),
    openEpub: (
      workspaceRoot: string,
      relativePath: string
    ): Promise<{ success: boolean; data?: EpubOpenResult; error?: string }> =>
      ipcRenderer.invoke('workbench:epub-open', { workspaceRoot, relativePath }),
    closeEpub: (
      sessionToken: string
    ): Promise<{ success: boolean; data?: { closed: boolean }; error?: string }> =>
      ipcRenderer.invoke('workbench:epub-close', { sessionToken }),
    searchEpub: (
      sessionToken: string,
      query: string
    ): Promise<{ success: boolean; data?: EpubSearchMatch[]; error?: string }> =>
      ipcRenderer.invoke('workbench:epub-search', { sessionToken, query }),
    readEpubEntryText: (
      sessionToken: string,
      entryPath: string
    ): Promise<{ success: boolean; data?: string; error?: string }> =>
      ipcRenderer.invoke('workbench:epub-read-entry-text', { sessionToken, entryPath }),
    readEpubEntryBinary: (
      sessionToken: string,
      entryPath: string
    ): Promise<{ success: boolean; data?: { bytes: Uint8Array; mediaType: string }; error?: string }> =>
      ipcRenderer.invoke('workbench:epub-read-entry-binary', { sessionToken, entryPath }),
    stageEpubDraft: (
      payload: EpubDraftStageInput
    ): Promise<{ success: boolean; data?: { staged: boolean }; error?: string }> =>
      ipcRenderer.invoke('workbench:epub-stage-draft', payload),
    clearEpubDraft: (
      sessionToken: string
    ): Promise<{ success: boolean; data?: { cleared: boolean }; error?: string }> =>
      ipcRenderer.invoke('workbench:epub-clear-draft', { sessionToken }),
    saveEpub: (
      payload: EpubSavePatch
    ): Promise<{ success: boolean; data?: EpubSaveResult; error?: string }> =>
      ipcRenderer.invoke('workbench:epub-save', payload),
    pickEpubImage: (): Promise<{ success: boolean; data?: EpubPickImageResult; error?: string }> =>
      ipcRenderer.invoke('workbench:epub-pick-image'),
    convertPptx: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: { pdfPath: string; size: number; converter: 'office-com' | 'libreoffice'; cached: boolean }; error?: string }> =>
      ipcRenderer.invoke('workbench:convert-pptx', { workspaceRoot, relativePath }),
    readPptxPdfRange: (pdfPath: string, start: number, end: number): Promise<{ success: boolean; data?: { bytes: Uint8Array; size: number; mtime: number }; error?: string }> =>
      ipcRenderer.invoke('workbench:read-pptx-pdf-range', { pdfPath, start, end }),
    pickPptxPdfExportPath: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: { canceled: true } | { canceled: false; filePath: string }; error?: string }> =>
      ipcRenderer.invoke('workbench:pick-pptx-pdf-export-path', { workspaceRoot, relativePath }),
    exportPptxPdf: (workspaceRoot: string, relativePath: string, targetPath: string): Promise<{ success: boolean; data?: { outputPath: string; size: number; converter: 'office-com' | 'libreoffice'; cached: boolean; inWorkspace: boolean }; error?: string }> =>
      ipcRenderer.invoke('workbench:export-pptx-pdf', { workspaceRoot, relativePath, targetPath }),
    revealExportedPptxPdf: (targetPath: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:reveal-exported-pptx-pdf', { targetPath }),
    writeFile: (workspaceRoot: string, relativePath: string, content: string): Promise<{ success: boolean; data?: WorkbenchWriteResult; error?: string }> =>
      ipcRenderer.invoke('workbench:write-file', { workspaceRoot, relativePath, content }),
    saveTextAs: (workspaceRoot: string, payload: { defaultFileName: string; content: string; title?: string; extensions?: string[] }): Promise<{ success: boolean; data?: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:save-text-as', { workspaceRoot, ...payload }),
    saveBinaryAs: (workspaceRoot: string, payload: { defaultFileName: string; data: Uint8Array; title?: string; filters?: Array<{ name: string; extensions: string[] }> }): Promise<{ success: boolean; data?: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:save-binary-as', { workspaceRoot, ...payload }),
    saveReplyDocument: (payload: {
      targetWorkspaceRoot: string
      title?: string
      replyMd: string
      platform?: string
      conversationUrl?: string
    }): Promise<{ success: boolean; data?: { fileName: string }; error?: string }> =>
      ipcRenderer.invoke('workbench:save-reply-document', payload),
    listWorkspaceRoots: (): Promise<{ success: boolean; data?: { roots: string[]; defaultRoot: string | null; activeRoot: string | null }; error?: string }> =>
      ipcRenderer.invoke('workbench:list-workspace-roots'),
    createNode: (workspaceRoot: string, relativePath: string, type: WorkbenchNodeType): Promise<{ success: boolean; data?: WorkbenchFileNode; error?: string }> =>
      ipcRenderer.invoke('workbench:create-node', { workspaceRoot, relativePath, type }),
    renameNode: (workspaceRoot: string, oldRelativePath: string, newRelativePath: string): Promise<{ success: boolean; data?: { mindmapRenames: Array<{ from: string; to: string }> }; error?: string }> =>
      ipcRenderer.invoke('workbench:rename-node', { workspaceRoot, oldRelativePath, newRelativePath }),
    deleteNode: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:delete-node', { workspaceRoot, relativePath }),
    // 字节级读写删（脚本运行拦截链：过滤副本读写与残留清扫），无编码转换
    readFileBytes: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: { bytes: Uint8Array; size: number; mtime: number }; error?: string }> =>
      ipcRenderer.invoke('workbench:read-file-bytes', { workspaceRoot, relativePath }),
    writeFileBytes: (workspaceRoot: string, relativePath: string, bytes: Uint8Array): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:write-file-bytes', { workspaceRoot, relativePath, bytes }),
    deleteFileRaw: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:delete-file-raw', { workspaceRoot, relativePath }),
    listDirNames: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: string[]; error?: string }> =>
      ipcRenderer.invoke('workbench:list-dir-names', { workspaceRoot, relativePath }),
    search: (workspaceRoot: string, query: string): Promise<{ success: boolean; data?: WorkbenchSearchResult[]; error?: string }> =>
      ipcRenderer.invoke('workbench:search', { workspaceRoot, query }),
    getWorkspaceTags: (workspaceRoot: string): Promise<{ success: boolean; data?: WorkspaceTagInfo[]; error?: string }> =>
      ipcRenderer.invoke('workbench:get-workspace-tags', { workspaceRoot }),
    extractFileTags: (workspaceRoot: string, relativePath: string, content?: string): Promise<{ success: boolean; data?: WorkspaceTagInfo[]; error?: string }> =>
      ipcRenderer.invoke('workbench:extract-file-tags', { workspaceRoot, relativePath, content }),
    getWorkspaceLinks: (workspaceRoot: string): Promise<{ success: boolean; data?: WorkspaceLinkEntry[]; error?: string }> =>
      ipcRenderer.invoke('workbench:get-workspace-links', { workspaceRoot }),
    extractFileLinks: (workspaceRoot: string, relativePath: string, content?: string): Promise<{ success: boolean; data?: WorkspaceLinkEntry[]; error?: string }> =>
      ipcRenderer.invoke('workbench:extract-file-links', { workspaceRoot, relativePath, content }),
    revealFile: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:reveal-file', { workspaceRoot, relativePath }),
    openInSystem: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:open-in-system', { workspaceRoot, relativePath }),
    saveImage: (workspaceRoot: string, documentRelativePath: string, payload: { dataUrl?: string; base64?: string; sourceUrl?: string; fileName?: string }): Promise<{ success: boolean; data?: { relativePath: string; thumbnailDataUrl: string }; error?: string }> =>
      ipcRenderer.invoke('workbench:save-image', { workspaceRoot, documentRelativePath, ...payload }),
    importImageFile: (workspaceRoot: string, documentRelativePath: string, sourceAbsolutePath: string): Promise<{ success: boolean; data?: { relativePath: string; thumbnailDataUrl: string }; error?: string }> =>
      ipcRenderer.invoke('workbench:import-image-file', { workspaceRoot, documentRelativePath, sourceAbsolutePath }),
    copyToClipboard: (workspaceRoot: string, relativePaths: string[], options?: { move?: boolean }): Promise<{ success: boolean; data?: { copied: number; imageCopied: boolean }; error?: string }> =>
      ipcRenderer.invoke('workbench:copy-to-clipboard', { workspaceRoot, relativePaths, move: options?.move === true }),
    readClipboardFileDrop: (): Promise<{ success: boolean; data?: { paths: string[]; move: boolean }; error?: string }> =>
      ipcRenderer.invoke('workbench:read-clipboard-file-drop'),
    clearClipboardFileDrop: (expectedAbsPaths: string[]): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:clear-clipboard-file-drop', { expectedAbsPaths }),
    findUnreferencedImages: (workspaceRoot: string, documentRelativePath: string): Promise<{ success: boolean; data?: { unreferenced: string[]; total: number }; error?: string }> =>
      ipcRenderer.invoke('workbench:find-unreferenced-images', { workspaceRoot, documentRelativePath }),
    findWorkspaceUnreferencedImages: (workspaceRoot: string): Promise<{ success: boolean; data?: WorkspaceUnreferencedImagesSummary; error?: string }> =>
      ipcRenderer.invoke('workbench:find-workspace-unreferenced-images', { workspaceRoot }),
    deleteNodes: (workspaceRoot: string, relativePaths: string[]): Promise<{ success: boolean; data?: { deleted: string[]; failed: { path: string; error: string }[] }; error?: string }> =>
      ipcRenderer.invoke('workbench:delete-nodes', { workspaceRoot, relativePaths }),
    importExternalPaths: (workspaceRoot: string, targetDirRelative: string, sourceAbsolutePaths: string[]): Promise<{ success: boolean; data?: { imported: string[]; failed: { path: string; error: string }[]; pairs: Array<{ source: string; target: string }> }; error?: string }> =>
      ipcRenderer.invoke('workbench:import-external-paths', { workspaceRoot, targetDirRelative, sourceAbsolutePaths }),
    moveExternalPaths: (workspaceRoot: string, targetDirRelative: string, sourceAbsolutePaths: string[]): Promise<{ success: boolean; data?: { moved: string[]; failed: { path: string; error: string }[] }; error?: string }> =>
      ipcRenderer.invoke('workbench:move-external-paths', { workspaceRoot, targetDirRelative, sourceAbsolutePaths }),
    moveToWorkspace: (workspaceRoot: string, targetWorkspaceRoot: string, relativePaths: string[]): Promise<{ success: boolean; data?: { moved: Array<{ source: string; target: string }>; failed: Array<{ path: string; error: string }> }; error?: string }> =>
      ipcRenderer.invoke('workbench:move-to-workspace', { workspaceRoot, targetWorkspaceRoot, relativePaths }),
    watch: (workspaceRoot: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:watch', { workspaceRoot }),
    unwatch: (workspaceRoot: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:unwatch', { workspaceRoot }),
    statFile: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: { mtime: number; size: number } | null; error?: string }> =>
      ipcRenderer.invoke('workbench:stat-file', { workspaceRoot, relativePath }),
    gitStatus: (workspaceRoot: string): Promise<{ success: boolean; data?: GitStatus; error?: string }> =>
      ipcRenderer.invoke('workbench:git-status', { workspaceRoot }),
    gitCommit: (workspaceRoot: string, title: string, body?: string, allowLargeFiles?: boolean): Promise<{ success: boolean; data?: GitActionResult; error?: string }> =>
      ipcRenderer.invoke('workbench:git-commit', { workspaceRoot, title, body, allowLargeFiles }),
    gitPull: (workspaceRoot: string): Promise<{ success: boolean; data?: GitActionResult; error?: string }> =>
      ipcRenderer.invoke('workbench:git-pull', { workspaceRoot }),
    gitMergeUpstream: (workspaceRoot: string): Promise<{ success: boolean; data?: GitActionResult; error?: string }> =>
      ipcRenderer.invoke('workbench:git-merge-upstream', { workspaceRoot }),
    gitAbortMerge: (workspaceRoot: string): Promise<{ success: boolean; data?: GitActionResult; error?: string }> =>
      ipcRenderer.invoke('workbench:git-abort-merge', { workspaceRoot }),
    gitPush: (workspaceRoot: string, setUpstream?: boolean): Promise<{ success: boolean; data?: GitActionResult; error?: string }> =>
      ipcRenderer.invoke('workbench:git-push', { workspaceRoot, setUpstream }),
    gitInit: (workspaceRoot: string): Promise<{ success: boolean; data?: GitActionResult; error?: string }> =>
      ipcRenderer.invoke('workbench:git-init', { workspaceRoot }),
    gitRemotes: (workspaceRoot: string): Promise<{ success: boolean; data?: GitRemoteInfo[]; error?: string }> =>
      ipcRenderer.invoke('workbench:git-remotes', { workspaceRoot }),
    gitSetRemote: (workspaceRoot: string, url: string, name?: string): Promise<{ success: boolean; data?: GitActionResult; error?: string }> =>
      ipcRenderer.invoke('workbench:git-set-remote', { workspaceRoot, url, name }),
    gitLog: (workspaceRoot: string, limit?: number): Promise<{ success: boolean; data?: GitHistoryItem[]; error?: string }> =>
      ipcRenderer.invoke('workbench:git-log', { workspaceRoot, limit }),
    gitCommitDetail: (workspaceRoot: string, commitId: string): Promise<{ success: boolean; data?: GitCommitDetail | null; error?: string }> =>
      ipcRenderer.invoke('workbench:git-commit-detail', { workspaceRoot, commitId }),
    gitBaseline: (workspaceRoot: string, relativePath: string, knownBlobSha?: string): Promise<{ success: boolean; data?: GitBaselineResult; error?: string }> =>
      ipcRenderer.invoke('workbench:git-baseline', { workspaceRoot, relativePath, knownBlobSha }),
    gitRepoStamp: (workspaceRoot: string): Promise<{ success: boolean; data?: string | null; error?: string }> =>
      ipcRenderer.invoke('workbench:git-repo-stamp', { workspaceRoot }),
    gitDiscardFile: (workspaceRoot: string, payload: { path: string; oldPath?: string }): Promise<{ success: boolean; data?: GitActionResult; error?: string }> =>
      ipcRenderer.invoke('workbench:git-discard-file', { workspaceRoot, ...payload }),
    gitTrashFile: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: GitActionResult; error?: string }> =>
      ipcRenderer.invoke('workbench:git-trash-file', { workspaceRoot, relativePath }),
    gitIgnorePath: (workspaceRoot: string, relativePath: string, mode: 'file' | 'extension'): Promise<{ success: boolean; data?: GitActionResult; error?: string }> =>
      ipcRenderer.invoke('workbench:git-ignore-path', { workspaceRoot, relativePath, mode }),
    readGitignore: (workspaceRoot: string): Promise<{ success: boolean; data?: GitignoreSnapshot; error?: string }> =>
      ipcRenderer.invoke('workbench:gitignore-read', { workspaceRoot }),
    writeGitignore: (workspaceRoot: string, content: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:gitignore-write', { workspaceRoot, content }),
    gitignoreCategories: (): Promise<{ success: boolean; data?: GitignoreCategory[]; error?: string }> =>
      ipcRenderer.invoke('workbench:gitignore-categories'),
    mindmapSource: (workspaceRoot: string, relativePath: string, title?: string, create?: boolean, content?: string): Promise<{ success: boolean; data?: NoteConversation | null; error?: string }> =>
      ipcRenderer.invoke('workbench:mindmap-source', { workspaceRoot, relativePath, title, create, content }),
    reconcileMindmaps: (workspaceRoot: string, index: Array<{ path: string; size?: number; mtime?: number }>, options?: { force?: boolean; targets?: Array<{ conversationId: string }> }): Promise<{ success: boolean; data?: { deleted: number; relinked: number; relinks: Array<{ from: string; to: string }>; pendingDeletions: Array<{ conversationId: string; relativePath: string }> }; error?: string }> =>
      ipcRenderer.invoke('workbench:reconcile-mindmaps', { workspaceRoot, index, force: options?.force, targets: options?.targets }),
    mindmapFileStatus: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: { files: Record<string, { state: MindmapFileState; reason?: MindmapFileReason; relativePath?: string }>; unreadable: string[]; overflow: boolean }; error?: string }> =>
      ipcRenderer.invoke('workbench:mindmap-file-status', { workspaceRoot, relativePath }),
    mindmapFileReveal: (workspaceRoot: string, relativePath: string, mindmapId: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:mindmap-file-reveal', { workspaceRoot, relativePath, mindmapId }),
    mindmapSave: (workspaceRoot: string, relativePath: string, payload: { body: string; title: string; expectedUpdatedAt?: number; expectedMarkdown?: string; force?: boolean }): Promise<{ success: boolean; data?: { id: string; updatedAt: number; title: string }; error?: string; conflict?: 'file-changed' }> =>
      ipcRenderer.invoke('workbench:mindmap-save', { workspaceRoot, relativePath, ...payload }),
    onFsChanged: (cb: (payload: { workspaceRoot: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: { workspaceRoot: string }): void => cb(payload)
      ipcRenderer.on('workbench:fs-changed', handler)
      return () => { ipcRenderer.removeListener('workbench:fs-changed', handler) }
    },
    onLinksChanged: (cb: (payload: { workspaceRoot: string; links: WorkspaceLinkEntry[] }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: { workspaceRoot: string; links: WorkspaceLinkEntry[] }): void => cb(payload)
      ipcRenderer.on('workbench:links-changed', handler)
      return () => { ipcRenderer.removeListener('workbench:links-changed', handler) }
    },
    onHtmlContextMenu: (cb: (data: WorkbenchHtmlContextMenuData) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: WorkbenchHtmlContextMenuData): void => cb(data)
      ipcRenderer.on('workbench:html-contextmenu', handler)
      return () => { ipcRenderer.removeListener('workbench:html-contextmenu', handler) }
    },
    copyHtmlImageAt: (x: number, y: number): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:copy-image-at', x, y),
    copyImageBuffer: (data: ArrayBuffer | Uint8Array): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('workbench:copy-image-buffer', data),
    copyHtmlImageFromUrl: (imageUrl: string): Promise<{ success: boolean; data?: { dataUrl: string }; error?: string }> =>
      ipcRenderer.invoke('workbench:copy-image-from-url', imageUrl),
    // 图片右键"发送到 AI 侧边栏"：解析 workbench-file:// 拿到真实磁盘路径直接上传
    resolveFileUrl: (imageUrl: string): Promise<{ success: boolean; data?: { filePath: string }; error?: string }> =>
      ipcRenderer.invoke('workbench:resolve-file-url', imageUrl)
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
  },
  workbenchSelectFolder: (): Promise<{ success: boolean; data?: WorkbenchSelectFolderResult | null; error?: string }> =>
    ipcRenderer.invoke('workbench:select-folder'),
  workbenchReadTree: (workspaceRoot: string, options?: WorkbenchReadTreeOptions): Promise<{ success: boolean; data?: WorkbenchFileNode[]; error?: string }> =>
    ipcRenderer.invoke('workbench:read-tree', { workspaceRoot, includeHidden: options?.includeHidden }),
  workbenchReadFile: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: WorkbenchFileInfo; error?: string }> =>
    ipcRenderer.invoke('workbench:read-file', { workspaceRoot, relativePath }),
  workbenchWriteFile: (workspaceRoot: string, relativePath: string, content: string): Promise<{ success: boolean; data?: WorkbenchWriteResult; error?: string }> =>
    ipcRenderer.invoke('workbench:write-file', { workspaceRoot, relativePath, content }),
  workbenchCreateNode: (workspaceRoot: string, relativePath: string, type: WorkbenchNodeType): Promise<{ success: boolean; data?: WorkbenchFileNode; error?: string }> =>
    ipcRenderer.invoke('workbench:create-node', { workspaceRoot, relativePath, type }),
  workbenchRenameNode: (workspaceRoot: string, oldRelativePath: string, newRelativePath: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('workbench:rename-node', { workspaceRoot, oldRelativePath, newRelativePath }),
  workbenchDeleteNode: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('workbench:delete-node', { workspaceRoot, relativePath }),
  workbenchSearch: (workspaceRoot: string, query: string): Promise<{ success: boolean; data?: WorkbenchSearchResult[]; error?: string }> =>
    ipcRenderer.invoke('workbench:search', { workspaceRoot, query }),
  workbenchGetWorkspaceTags: (workspaceRoot: string): Promise<{ success: boolean; data?: WorkspaceTagInfo[]; error?: string }> =>
    ipcRenderer.invoke('workbench:get-workspace-tags', { workspaceRoot }),
  workbenchRevealFile: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('workbench:reveal-file', { workspaceRoot, relativePath }),
  workbenchOpenInSystem: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('workbench:open-in-system', { workspaceRoot, relativePath }),
  workbenchSaveImage: (workspaceRoot: string, documentRelativePath: string, payload: { dataUrl?: string; base64?: string; fileName?: string }): Promise<{ success: boolean; data?: { relativePath: string; thumbnailDataUrl: string }; error?: string }> =>
    ipcRenderer.invoke('workbench:save-image', { workspaceRoot, documentRelativePath, ...payload }),
  workbenchImportImageFile: (workspaceRoot: string, documentRelativePath: string, sourceAbsolutePath: string): Promise<{ success: boolean; data?: { relativePath: string; thumbnailDataUrl: string }; error?: string }> =>
    ipcRenderer.invoke('workbench:import-image-file', { workspaceRoot, documentRelativePath, sourceAbsolutePath }),
  workbenchFindUnreferencedImages: (workspaceRoot: string, documentRelativePath: string): Promise<{ success: boolean; data?: { unreferenced: string[]; total: number }; error?: string }> =>
    ipcRenderer.invoke('workbench:find-unreferenced-images', { workspaceRoot, documentRelativePath }),
  workbenchDeleteNodes: (workspaceRoot: string, relativePaths: string[]): Promise<{ success: boolean; data?: { deleted: string[]; failed: { path: string; error: string }[] }; error?: string }> =>
    ipcRenderer.invoke('workbench:delete-nodes', { workspaceRoot, relativePaths }),

  annotations: {
    listDocument: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: Annotation[]; error?: string }> =>
      ipcRenderer.invoke('annotations:list-document', { workspaceRoot, relativePath }),
    listWorkspace: (workspaceRoot: string): Promise<{ success: boolean; data?: WorkspaceAnnotationDocumentGroup[]; error?: string }> =>
      ipcRenderer.invoke('annotations:list-workspace', { workspaceRoot }),
    listSource: (sourceKey: string): Promise<{ success: boolean; data?: { source: AnnotationSource | null; annotations: Annotation[] }; error?: string }> =>
      ipcRenderer.invoke('annotations:list-source', { sourceKey }),
    upsertDocument: (workspaceRoot: string, relativePath: string, annotation: Annotation): Promise<{ success: boolean; data?: Annotation; error?: string }> =>
      ipcRenderer.invoke('annotations:upsert-document', { workspaceRoot, relativePath, annotation }),
    createDocument: (workspaceRoot: string, relativePath: string, annotation: Annotation): Promise<{ success: boolean; data?: Annotation; error?: string }> =>
      ipcRenderer.invoke('annotations:create-document', { workspaceRoot, relativePath, annotation }),
    updateDocumentComment: (
      workspaceRoot: string,
      relativePath: string,
      id: string,
      comment: string,
      baseUpdatedAt: number
    ): Promise<{ success: boolean; data?: Annotation; error?: string }> =>
      ipcRenderer.invoke('annotations:update-document-comment', {
        workspaceRoot,
        relativePath,
        id,
        comment,
        baseUpdatedAt
      }),
    reanchorDocument: (
      workspaceRoot: string,
      relativePath: string,
      id: string,
      quote: string,
      anchor: AnnotationAnchor,
      baseAnchorRevision: number
    ): Promise<{ success: boolean; data?: Annotation; error?: string }> =>
      ipcRenderer.invoke('annotations:reanchor-document', {
        workspaceRoot,
        relativePath,
        id,
        quote,
        anchor,
        baseAnchorRevision
      }),
    upsertSource: (sourceKey: string, source: AnnotationSource, annotation: Annotation): Promise<{ success: boolean; data?: Annotation; error?: string }> =>
      ipcRenderer.invoke('annotations:upsert-source', { sourceKey, source, annotation }),
    updateSourceComment: (
      sourceKey: string,
      id: string,
      comment: string,
      baseUpdatedAt: number
    ): Promise<{ success: boolean; data?: Annotation; error?: string }> =>
      ipcRenderer.invoke('annotations:update-source-comment', {
        sourceKey,
        id,
        comment,
        baseUpdatedAt
      }),
    deleteDocument: (workspaceRoot: string, relativePath: string, id: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('annotations:delete-document', { workspaceRoot, relativePath, id }),
    reconcileDocument: (
      workspaceRoot: string,
      relativePath: string,
      resolutions: DocumentResolution[]
    ): Promise<{
      success: boolean
      data?: {
        applied: string[]
        stale: string[]
        skipped: string[]
        annotations: Annotation[]
      }
      error?: string
    }> =>
      ipcRenderer.invoke('annotations:reconcile-document', {
        workspaceRoot,
        relativePath,
        resolutions
      }),
    deleteSource: (sourceKey: string, id: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('annotations:delete-source', { sourceKey, id }),
    captureSource: (input: CaptureSourceInput): Promise<{ success: boolean; data?: CaptureSourceResult; error?: string }> =>
      ipcRenderer.invoke('annotations:capture-source', input),
    ensureDocument: (input: EnsureDocumentInput): Promise<{ success: boolean; data?: EnsureDocumentResult; error?: string }> =>
      ipcRenderer.invoke('annotations:ensure-document', input),
    captureExcerpt: (input: CaptureExcerptInput): Promise<{ success: boolean; data?: CaptureExcerptResult; error?: string }> =>
      ipcRenderer.invoke('annotations:capture-excerpt', input),
    openCapturedDocument: (ref: CapturedDocumentRef): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('annotations:open-captured-document', ref),
    onOpenCapturedDocument: (cb: (ref: CapturedDocumentRef) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: CapturedDocumentRef): void => cb(payload)
      ipcRenderer.on('annotations:open-captured-document', handler)
      return () => { ipcRenderer.removeListener('annotations:open-captured-document', handler) }
    },
    onChanged: (cb: (event: AnnotationChangedEvent) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: AnnotationChangedEvent): void => cb(payload)
      ipcRenderer.on('annotations:changed', handler)
      return () => { ipcRenderer.removeListener('annotations:changed', handler) }
    }
  },

  diffReview: {
    getRecord: (workspaceRoot: string, filePath: string): Promise<{ success: boolean; data?: DiffReviewRecord | null; error?: string }> =>
      ipcRenderer.invoke('diffReview:getRecord', { workspaceRoot, filePath }),
    list: (workspaceRoot: string): Promise<{ success: boolean; data?: DiffReviewRecordSummary[]; error?: string }> =>
      ipcRenderer.invoke('diffReview:list', { workspaceRoot }),
    getEnabled: (): Promise<{ success: boolean; data?: boolean; error?: string }> =>
      ipcRenderer.invoke('diffReview:get-enabled'),
    setEnabled: (enabled: boolean): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('diffReview:set-enabled', enabled),
    rewriteBaseline: (workspaceRoot: string, filePath: string, newBaselineText: string | null): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('diffReview:rewriteBaseline', { workspaceRoot, filePath, newBaselineText }),
    deleteRecord: (workspaceRoot: string, filePath: string, expectedRevision?: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('diffReview:deleteRecord', { workspaceRoot, filePath, expectedRevision }),
    onChanged: (cb: (payload: DiffReviewChangedPayload) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: DiffReviewChangedPayload): void => cb(payload)
      ipcRenderer.on('diffReview:changed', handler)
      return () => { ipcRenderer.removeListener('diffReview:changed', handler) }
    }
  },

  agentPrompt: (sessionId: string, prompt: string, attachments?: string[], streamingBehavior?: 'steer' | 'followUp', images?: Array<{ data: string; mimeType: string }>, editorContext?: AgentEditorContext): Promise<{ success: boolean; data?: unknown; error?: string }> =>
    ipcRenderer.invoke('agent:prompt', { sessionId, prompt, attachments, streamingBehavior, images, editorContext }),
  agentAbort: (sessionId: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:abort', { sessionId }),
  agentContinue: (sessionId: string, editorContext?: AgentEditorContext): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:continue', { sessionId, editorContext }),
  agentCancelQueued: (sessionId: string, kind: 'steer' | 'followUp', index: number): Promise<{ success: boolean; data?: { cancelled: boolean; text?: string; images?: Array<{ data: string; mimeType: string }> }; error?: string }> =>
    ipcRenderer.invoke('agent:cancel-queued', { sessionId, kind, index }),
  agentNewSession: (cwd?: string, options?: { ownerId?: string; pinned?: boolean }): Promise<{ success: boolean; data?: { sessionId: string; permissionMode?: string }; error?: string }> =>
    ipcRenderer.invoke('agent:new-session', { cwd, ownerId: options?.ownerId, pinned: options?.pinned }),
  agentListSessions: (): Promise<{
    success: boolean
    data?: Array<{
      id: string
      title: string
      name?: string
      createdAt: number
      updatedAt: number
      cwd?: string
      model?: string
      pinned?: boolean
      isRunning?: boolean
      pendingApprovalCount?: number
      parentSessionId?: string
      parentSessionTitle?: string
      firstBranchMessage?: string
    }>
    error?: string
  }> => ipcRenderer.invoke('agent:list-sessions'),
  agentResumeSession: (sessionId: string, options?: { ownerId?: string; pinned?: boolean }): Promise<{ success: boolean; data?: unknown; error?: string }> =>
    ipcRenderer.invoke('agent:resume-session', { sessionId, ownerId: options?.ownerId, pinned: options?.pinned }),
  /** pinned 会话不被空闲淘汰；面板挂载时置 true、卸载时置 false */
  agentPinSession: (sessionId: string, pinned?: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:pin-session', { sessionId, pinned }),
  agentDeleteSession: (sessionId: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:delete-session', { sessionId }),
  agentRenameSession: (sessionId: string, name: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:rename-session', { sessionId, name }),
  agentNameUntitledSessions: (excludeSessionId?: string): Promise<{
    success: boolean
    data?: SessionNamingBatchResult
    error?: string
  }> => ipcRenderer.invoke('agent:name-untitled-sessions', { excludeSessionId }),
  agentGenerateSessionTitle: (sessionId: string): Promise<{
    success: boolean
    data?: { title: string }
    error?: string
  }> => ipcRenderer.invoke('agent:generate-session-title', { sessionId }),
  agentSetSessionPinned: (sessionId: string, pinned: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:set-session-pinned', { sessionId, pinned }),
  agentRewind: (sessionId: string, entryId?: string, revertFiles?: boolean): Promise<{ success: boolean; data?: { editorText: string; images?: Array<{ data: string; mimeType: string }> }; error?: string }> =>
    ipcRenderer.invoke('agent:rewind', { sessionId, entryId, revertFiles }),
  agentForkSession: (sessionId: string, leafId?: string): Promise<{ success: boolean; data?: { sessionId: string; forkOrigin?: AgentForkOrigin }; error?: string }> =>
    ipcRenderer.invoke('agent:fork-session', { sessionId, leafId }),
  agentListBranchUserEntries: (sessionId: string): Promise<{ success: boolean; data?: Array<{ entryId: string; text: string }>; error?: string }> =>
    ipcRenderer.invoke('agent:list-branch-user-entries', { sessionId }),
  agentGetSessionExport: (sessionId: string): Promise<{ success: boolean; data?: { filePath: string | null; transcript: string }; error?: string }> =>
    ipcRenderer.invoke('agent:get-session-export', { sessionId }),
  agentResolveApproval: (requestId: string, decision: 'allow' | 'always' | 'deny', pattern?: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:resolve-approval', { requestId, decision, pattern }),
  agentGetPendingApprovals: (sessionId?: string): Promise<{ success: boolean; data?: AgentApprovalRequestWire[]; error?: string }> =>
    ipcRenderer.invoke('agent:get-pending-approvals', sessionId ? { sessionId } : {}),
  agentSetPermissionMode: (sessionId: string, mode: 'default' | 'auto' | 'bypass' | 'full' | 'restricted' | 'readonly', ownerId?: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:set-permission-mode', { sessionId, mode, ownerId }),
  agentGetPermissionMode: (sessionId?: string, ownerId?: string): Promise<{ success: boolean; data?: 'auto' | 'bypass' | 'readonly'; error?: string }> =>
    ipcRenderer.invoke('agent:get-permission-mode', sessionId || ownerId ? { sessionId, ownerId } : {}),
  agentSetModel: (sessionId: string, model: string, provider?: string, ownerId?: string): Promise<{ success: boolean; data?: { appliedTiming: 'immediate' | 'next_message' }; error?: string }> =>
    ipcRenderer.invoke('agent:set-model', { sessionId, model, provider, ownerId }),
  agentListProviders: (): Promise<{ success: boolean; data?: Array<{ providerId: string; displayName: string; configured: boolean; authStatus?: { ok: boolean; error?: string }; models: string[] }>; error?: string }> =>
    ipcRenderer.invoke('agent:list-providers'),
  agentSetCredential: (providerId: string, cred: { type: 'api_key'; key: string; env?: string }): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:set-credential', { providerId, cred }),
  agentDeleteCredential: (providerId: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:delete-credential', { providerId }),
  agentGetActiveModel: (): Promise<{ success: boolean; data?: { providerId: string; modelId: string; baseUrl?: string }; error?: string }> =>
    ipcRenderer.invoke('agent:get-active-model'),
  agentListSkills: (cwd?: string): Promise<{ success: boolean; data?: Array<{ name: string; description: string; filePath: string; baseDir: string; disableModelInvocation: boolean; source: 'bundled' | 'default' | 'extra' | 'project' | 'other'; enabled: boolean }>; error?: string }> =>
    ipcRenderer.invoke('agent:list-skills', { cwd }),
  agentSetSkillEnabled: (name: string, enabled: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:set-skill-enabled', { name, enabled }),
  agentGetGlobalRules: (): Promise<{ success: boolean; data?: { path: string; content: string }; error?: string }> =>
    ipcRenderer.invoke('agent:get-global-rules'),
  agentSetGlobalRules: (content: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:set-global-rules', { content }),
  agentGetGlobalMemory: (): Promise<{ success: boolean; data?: AgentGlobalMemoryFile; error?: string }> =>
    ipcRenderer.invoke('agent:get-global-memory'),
  agentSetGlobalMemory: (input: {
    preamble: string
    entries: AgentGlobalMemoryEntry[]
  }): Promise<{ success: boolean; data?: { lines: number }; error?: string }> =>
    ipcRenderer.invoke('agent:set-global-memory', input),
  agentGetConfig: (): Promise<{
    success: boolean
    data?: {
      agentDir: string
      bundledSkillDir: string | null
      skillDirCandidates: Array<{ path: string; exists: boolean; isDefault: boolean }>
      extraSkillDirs: string[]
      allowlist: Array<{ id: string; tool: string; pattern: string; createdAt: number }>
      activeModel: { providerId: string; modelId: string; baseUrl?: string }
    }
    error?: string
  }> => ipcRenderer.invoke('agent:get-config'),
  agentSetSkillDirs: (dirs: string[]): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:set-skill-dirs', { dirs }),
  agentAllowlistAdd: (tool: string, pattern: string): Promise<{ success: boolean; data?: { id: string; tool: string; pattern: string; createdAt: number }; error?: string }> =>
    ipcRenderer.invoke('agent:allowlist-add', { tool, pattern }),
  agentAllowlistRemove: (id: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:allowlist-remove', { id }),
  // MCP 服务器配置（docs/agent/agent-mcp-integration-design.md）
  mcpListServers: (): Promise<{ success: boolean; data?: { servers: Array<Record<string, unknown>>; configErrors: string[]; bridgeError: string | null }; error?: string }> =>
    ipcRenderer.invoke('mcp:list-servers'),
  mcpUpsertServer: (input: Record<string, unknown>): Promise<{ success: boolean; data?: { replaced: boolean }; error?: string }> =>
    ipcRenderer.invoke('mcp:upsert-server', input),
  mcpRemoveServer: (name: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('mcp:remove-server', { name }),
  mcpSetServerEnabled: (name: string, enabled: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('mcp:set-server-enabled', { name, enabled }),
  mcpSetServerTrusted: (name: string, trusted: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('mcp:set-server-trusted', { name, trusted }),
  mcpGetServerLog: (name?: string, maxLines?: number): Promise<{ success: boolean; data?: string[]; error?: string }> =>
    ipcRenderer.invoke('mcp:get-server-log', { name, maxLines }),
  agentGetRuntimeSnapshot: (sessionId?: string, ownerId?: string): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:get-runtime-snapshot', { sessionId, ownerId }),
  agentGetSessionStatus: (sessionId?: string, ownerId?: string): Promise<{ success: boolean; data?: AgentSessionStatus | null; error?: string }> =>
    ipcRenderer.invoke('agent:get-session-status', { sessionId, ownerId }),
  agentSetThinkingLevel: (sessionId: string, level: AgentThinkingLevel, ownerId?: string): Promise<{ success: boolean; data?: AgentActiveModel; error?: string }> =>
    ipcRenderer.invoke('agent:set-thinking-level', { sessionId, level, ownerId }),
  agentCompact: (sessionId: string, instructions?: string): Promise<{ success: boolean; data?: AgentCompactResult; error?: string }> =>
    ipcRenderer.invoke('agent:compact', { sessionId, instructions }),
  agentSetAutoCompaction: (sessionId: string, enabled: boolean): Promise<{ success: boolean; data?: AgentSessionStatus | null; error?: string }> =>
    ipcRenderer.invoke('agent:set-auto-compaction', { sessionId, enabled }),
  agentGetCompactionConfig: (): Promise<{ success: boolean; data?: CompressionConfig; error?: string }> =>
    ipcRenderer.invoke('agent:get-compaction-config'),
  agentSetCompactionConfig: (config: Partial<CompressionConfig>): Promise<{ success: boolean; data?: CompressionConfig; error?: string }> =>
    ipcRenderer.invoke('agent:set-compaction-config', { config }),
  agentGetSessionNamingConfig: (): Promise<{ success: boolean; data?: SessionNamingConfigView; error?: string }> =>
    ipcRenderer.invoke('agent:get-session-naming-config'),
  agentSetSessionNamingModel: (
    modelOverride: string | null,
    thinkingLevel?: AgentThinkingLevel | null
  ): Promise<{ success: boolean; data?: import('../shared/types/sessionNaming').SessionNamingConfigView; error?: string }> =>
    ipcRenderer.invoke('agent:set-session-naming-model', { modelOverride, thinkingLevel }),
  agentTestSessionNamingModel: (): Promise<{ success: boolean; data?: import('../shared/types/sessionNaming').SessionNamingTestResult; error?: string }> =>
    ipcRenderer.invoke('agent:test-session-naming-model'),
  agentGetModelApprovalConfig: (): Promise<{ success: boolean; data?: import('../shared/types/modelApproval').ModelApprovalConfigView; error?: string }> =>
    ipcRenderer.invoke('agent:get-model-approval-config'),
  agentSetModelApprovalConfig: (patch: {
    modelOverride?: string | null
    thinkingLevel?: AgentThinkingLevel | null
  }): Promise<{ success: boolean; data?: import('../shared/types/modelApproval').ModelApprovalConfigView; error?: string }> =>
    ipcRenderer.invoke('agent:set-model-approval-config', patch),
  agentTestModelApproval: (): Promise<{ success: boolean; data?: import('../shared/types/modelApproval').ModelApprovalTestResult; error?: string }> =>
    ipcRenderer.invoke('agent:test-model-approval'),
  agentGetNotifyConfig: (): Promise<{ success: boolean; data?: { enabled: boolean }; error?: string }> =>
    ipcRenderer.invoke('agent:get-notify-config'),
  agentSetNotifyEnabled: (enabled: boolean): Promise<{ success: boolean; data?: { enabled: boolean }; error?: string }> =>
    ipcRenderer.invoke('agent:set-notify-enabled', { enabled }),
  agentListUnreadSessions: (): Promise<{ success: boolean; data?: string[]; error?: string }> =>
    ipcRenderer.invoke('agent:list-unread-sessions'),
  agentClearUnreadSession: (sessionId: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:clear-unread-session', { sessionId }),
  onAgentUnreadChanged: (cb: (payload: { ids: string[] }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { ids: string[] }): void => cb(payload)
    ipcRenderer.on('agent:unread-changed', handler)
    return () => { ipcRenderer.removeListener('agent:unread-changed', handler) }
  },
  onAgentOpenSession: (cb: (payload: { sessionId: string }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { sessionId: string }): void => cb(payload)
    ipcRenderer.on('agent:open-session', handler)
    return () => { ipcRenderer.removeListener('agent:open-session', handler) }
  },
  agentLoginProvider: (providerId: string, type: AgentAuthType): Promise<{ success: boolean; data?: AgentAuthOperation; error?: string }> =>
    ipcRenderer.invoke('agent:login-provider', { providerId, type }),
  agentRespondProviderAuth: (operationId: string, value: string): Promise<{ success: boolean; data?: AgentAuthOperation; error?: string }> =>
    ipcRenderer.invoke('agent:respond-provider-auth', { operationId, value }),
  agentCancelProviderAuth: (operationId: string): Promise<{ success: boolean; data?: AgentAuthOperation; error?: string }> =>
    ipcRenderer.invoke('agent:cancel-provider-auth', { operationId }),
  agentListAuthOperations: (): Promise<{ success: boolean; data?: AgentAuthOperation[]; error?: string }> =>
    ipcRenderer.invoke('agent:list-auth-operations'),
  agentLogoutProvider: (providerId: string): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:logout-provider', { providerId }),
  agentRefreshProviderModels: (
    providerId: string,
    options?: { mode?: 'force' | 'stale' }
  ): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:refresh-provider-models', { providerId, mode: options?.mode }),
  agentSetProviderBaseUrl: (providerId: string, baseUrl: string | null): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:set-provider-base-url', { providerId, baseUrl }),
  agentListCustomGateways: (): Promise<{ success: boolean; data?: Array<Omit<AgentCustomGatewaySpec, 'apiKey'>>; error?: string }> =>
    ipcRenderer.invoke('agent:list-custom-gateways'),
  agentAddCustomGateway: (spec: AgentCustomGatewaySpec): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:add-custom-gateway', spec),
  agentRemoveCustomGateway: (providerId: string): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:remove-custom-gateway', { providerId }),
  agentTestGatewayConnection: (spec: Omit<AgentCustomGatewaySpec, 'providerId' | 'name'> & { providerId?: string; name?: string }): Promise<{ success: boolean; data?: AgentGatewayTestResult; error?: string }> =>
    ipcRenderer.invoke('agent:test-gateway-connection', spec),
  agentGetProviderQuotas: (options?: { providerIds?: string[]; force?: boolean }): Promise<{ success: boolean; data?: Record<string, AgentProviderQuota>; error?: string }> =>
    ipcRenderer.invoke('agent:get-provider-quotas', options),
  agentRefreshProviderQuota: (providerId: string): Promise<{ success: boolean; data?: AgentProviderQuota | null; error?: string }> =>
    ipcRenderer.invoke('agent:refresh-provider-quota', { providerId }),
  onAgentProviderQuotaUpdated: (cb: (payload: { quota: AgentProviderQuota }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { quota: AgentProviderQuota }): void => cb(payload)
    ipcRenderer.on('agent:provider-quota-updated', handler)
    return () => { ipcRenderer.removeListener('agent:provider-quota-updated', handler) }
  },
  agentGetModelConnectivity: (): Promise<{ success: boolean; data?: AgentModelConnectivityState; error?: string }> =>
    ipcRenderer.invoke('agent:get-model-connectivity'),
  agentTestModelConnectivity: (targets: AgentModelConnectivityTarget[]): Promise<{ success: boolean; data?: AgentModelConnectivityRunInfo; error?: string }> =>
    ipcRenderer.invoke('agent:test-model-connectivity', { targets }),
  agentCancelModelConnectivity: (runId?: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:cancel-model-connectivity', { runId }),
  agentClearModelConnectivity: (providerId?: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:clear-model-connectivity', { providerId }),
  onAgentModelConnectivityUpdated: (cb: (payload: AgentModelConnectivityEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AgentModelConnectivityEvent): void => cb(payload)
    ipcRenderer.on('agent:model-connectivity-updated', handler)
    return () => { ipcRenderer.removeListener('agent:model-connectivity-updated', handler) }
  },
  agentSetProviderDisabled: (providerId: string, disabled: boolean): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:set-provider-disabled', { providerId, disabled }),
  agentSetModelFavorite: (providerId: string, modelId: string, favored: boolean): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:set-model-favorite', { providerId, modelId, favored }),
  agentRemoveRecentModels: (items: AgentFavoriteModel[]): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:remove-recent-models', { items }),
  onAgentProviderAuthChanged: (cb: (payload: { operation: AgentAuthOperation }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { operation: AgentAuthOperation }): void => cb(payload)
    ipcRenderer.on('agent:provider-auth-changed', handler)
    return () => { ipcRenderer.removeListener('agent:provider-auth-changed', handler) }
  },
  onAgentRuntimeChanged: (cb: (payload: { reason: string }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { reason: string }): void => cb(payload)
    ipcRenderer.on('agent:runtime-changed', handler)
    return () => { ipcRenderer.removeListener('agent:runtime-changed', handler) }
  },
  onAgentSessionStatus: (cb: (payload: { sessionId: string; status: AgentSessionStatus }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { sessionId: string; status: AgentSessionStatus }): void => cb(payload)
    ipcRenderer.on('agent:session-status', handler)
    return () => { ipcRenderer.removeListener('agent:session-status', handler) }
  },
  onAgentEvent: (cb: (payload: { sessionId: string; event: unknown }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { sessionId: string; event: unknown }): void => cb(payload)
    ipcRenderer.on('agent:event', handler)
    return () => { ipcRenderer.removeListener('agent:event', handler) }
  },
  // ---- Worker（子 Agent）通道族：未接线时 invoke 返回 error 'worker service not wired' ----
  agentWorkerList: (sessionId: string): Promise<{ success: boolean; data?: WorkerRecord[]; error?: string }> =>
    ipcRenderer.invoke('agent:worker-list', { sessionId }),
  agentWorkerTranscript: (workerId: string): Promise<{ success: boolean; data?: unknown[]; error?: string }> =>
    ipcRenderer.invoke('agent:worker-transcript', { workerId }),
  agentWorkerSteer: (workerId: string, message: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:worker-steer', { workerId, message, source: 'user' }),
  agentWorkerAbort: (workerId: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:worker-abort', { workerId }),
  agentWorkerResume: (workerId: string, prompt: string): Promise<{ success: boolean; data?: unknown; error?: string }> =>
    ipcRenderer.invoke('agent:worker-resume', { workerId, prompt }),
  onAgentWorkerChanged: (cb: (payload: WorkerChangedPayload) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: WorkerChangedPayload): void => cb(payload)
    ipcRenderer.on('agent:worker-changed', handler)
    return () => { ipcRenderer.removeListener('agent:worker-changed', handler) }
  },
  onAgentApprovalRequest: (cb: (payload: AgentApprovalRequestWire) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AgentApprovalRequestWire): void => cb(payload)
    ipcRenderer.on('agent:approval-request', handler)
    return () => { ipcRenderer.removeListener('agent:approval-request', handler) }
  },
  onAgentApprovalSettled: (cb: (payload: AgentApprovalSettledWire) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AgentApprovalSettledWire): void => cb(payload)
    ipcRenderer.on('agent:approval-settled', handler)
    return () => { ipcRenderer.removeListener('agent:approval-settled', handler) }
  },
  agentGetFileChanges: (sessionId: string): Promise<{ success: boolean; data?: import('../shared/types/agentRuntime').AgentTurnFileChanges | null; error?: string }> =>
    ipcRenderer.invoke('agent:get-file-changes', { sessionId }),
  agentRevertFileChanges: (sessionId: string, paths?: string[]): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:revert-file-changes', { sessionId, paths }),
  agentReapplyFileChanges: (sessionId: string, paths?: string[]): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:reapply-file-changes', { sessionId, paths }),
  agentRevealFile: (absolutePath: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:reveal-file', { path: absolutePath }),
  agentStatFile: (absolutePath: string): Promise<{ success: boolean; data?: { mtime: number; size: number } | null; error?: string }> =>
    ipcRenderer.invoke('agent:stat-file', { path: absolutePath }),
  agentCheckFilesStale: (sessionId: string, paths: string[], kind: 'baseline' | 'target'): Promise<{ success: boolean; data?: Record<string, boolean>; error?: string }> =>
    ipcRenderer.invoke('agent:check-files-stale', { sessionId, paths, kind }),
  /** 文件或 Git 仓库写锁的会话级等待状态 */
  onAgentWorkspaceLease: (cb: (payload: AgentWorkspaceLeaseEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AgentWorkspaceLeaseEvent): void => cb(payload)
    ipcRenderer.on('agent:workspace-lease', handler)
    return () => { ipcRenderer.removeListener('agent:workspace-lease', handler) }
  },
  /** 内存压力高水位广播（阈值见 shared/types/systemEvents）；渲染层据此回收休眠候选 */
  onSystemMemoryPressure: (cb: (payload: SystemMemoryPressureEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: SystemMemoryPressureEvent): void => cb(payload)
    ipcRenderer.on('system:memory-pressure', handler)
    return () => { ipcRenderer.removeListener('system:memory-pressure', handler) }
  },
  // ---- .docx 字节级编辑（officeedit:*；parse/装配在渲染层，主进程只做字节 IO）----
  officeEditOpen: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: OfficeEditOpenResult; error?: string }> =>
    ipcRenderer.invoke('officeedit:open', { workspaceRoot, relativePath }),
  officeEditWrite: (payload: OfficeEditWriteInput): Promise<{ success: boolean; data?: OfficeEditWriteResult; error?: string }> =>
    ipcRenderer.invoke('officeedit:write', payload),
  officeEditClose: (workspaceRoot: string, relativePath: string): Promise<{ success: boolean; data?: { closed: boolean }; error?: string }> =>
    ipcRenderer.invoke('officeedit:close', { workspaceRoot, relativePath }),
  // ---- genoffice 字体度量/别名（行高保真链路；只读系统字体信息）----
  genofficeFontMetrics: (family: string): Promise<{ success: boolean; data?: unknown; error?: string }> =>
    ipcRenderer.invoke('genoffice:font-metrics', family),
  genofficeFontAliases: (names: string[]): Promise<{ success: boolean; data?: Record<string, readonly string[]>; error?: string }> =>
    ipcRenderer.invoke('genoffice:font-aliases', names),
  // 编辑器插图：原生文件对话框拾取图片并回传字节（v1 恒嵌入文档）
  genofficePickImage: (): Promise<{ success: boolean; data?: { name: string; mime: string; base64: string; url: string } | null; error?: string }> =>
    ipcRenderer.invoke('genoffice:pick-image'),
  // genoffice 拼写检查：Chromium 内置 spellchecker 的同步判定（与上游 genoffice preload 同 API）
  genofficeSpellMisspelled: (word: string): boolean => {
    try {
      return webFrame.isWordMisspelled(word)
    } catch {
      return false
    }
  },
  // genoffice 拼写建议：webFrame 同步 API（与 genofficeSpellMisspelled 同款模式，不走 IPC）
  genofficeSpellSuggestions: (word: string): string[] => {
    try {
      return webFrame.getWordSuggestions(word)
    } catch {
      return []
    }
  },

  // ---- genoffice 编辑器系统能力桥（打印 / 导出 / 拾取 / 邮件合并 / 拼写会话 / 区域）----
  genofficePrinters: (): Promise<{ success: boolean; data?: GenOfficePrinterInfo[]; error?: string }> =>
    ipcRenderer.invoke('genoffice:printers'),
  genofficePrint: (scale?: number, job?: GenOfficePrintJob, paper?: GenOfficePrintPaper): Promise<{ success: boolean; data?: GenOfficePrintResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:print', scale, job, paper),
  genofficePrintPdfBuffer: (pageWidthTwips: number, pageHeightTwips: number, scale?: number, links?: GenOfficePdfInternalLink[]): Promise<{ success: boolean; data?: GenOfficePrintPdfBufferResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:print-pdf-buffer', pageWidthTwips, pageHeightTwips, scale, links),
  genofficeExportPdf: (defaultName: string, pageWidthTwips: number, pageHeightTwips: number, outPath?: string, scale?: number, links?: GenOfficePdfInternalLink[]): Promise<{ success: boolean; data?: GenOfficeExportResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:export-pdf', defaultName, pageWidthTwips, pageHeightTwips, outPath, scale, links),
  genofficeExportHtml: (defaultName: string, html: string, outPath?: string): Promise<{ success: boolean; data?: GenOfficeExportResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:export-html', defaultName, html, outPath),
  genofficeExportMarkdown: (defaultName: string, markdown: string, images: Array<{ name: string; base64?: string; src?: string }>, outPath?: string): Promise<{ success: boolean; data?: GenOfficeExportResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:export-markdown', defaultName, markdown, images, outPath),
  genofficePickExportImagesTarget: (): Promise<{ success: boolean; data?: GenOfficeExportImagesTarget | null; error?: string }> =>
    ipcRenderer.invoke('genoffice:pick-export-images-target'),
  genofficeTakeExportPdf: (pdfPath: string): Promise<{ success: boolean; data?: GenOfficeTakeExportPdfResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:take-export-pdf', pdfPath),
  genofficeWriteExportImage: (dir: string, fileName: string, pngBase64: string): Promise<{ success: boolean; data?: GenOfficeWriteExportImageResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:write-export-image', dir, fileName, pngBase64),
  genofficePickDocx: (): Promise<{ success: boolean; data?: GenOfficePickDocxResult | null; error?: string }> =>
    ipcRenderer.invoke('genoffice:pick-docx'),
  genofficePickTheme: (): Promise<{ success: boolean; data?: GenOfficePickThemeResult | null; error?: string }> =>
    ipcRenderer.invoke('genoffice:pick-theme'),
  genofficeSaveTheme: (defaultName: string, xml: string): Promise<{ success: boolean; data?: GenOfficeSaveFileResult & { canceled?: boolean }; error?: string }> =>
    ipcRenderer.invoke('genoffice:save-theme', defaultName, xml),
  genofficePickLinkFile: (): Promise<{ success: boolean; data?: GenOfficePickLinkFileResult | null; error?: string }> =>
    ipcRenderer.invoke('genoffice:pick-link-file'),
  genofficeReadFileBytes: (path: string): Promise<{ success: boolean; data?: GenOfficeReadFileBytesResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:read-file-bytes', path),
  genofficeSaveImageAs: (src: string): Promise<{ success: boolean; data?: GenOfficeSaveFileResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:save-image-as', src),
      genofficeSpellIgnore: (word: string): Promise<{ success: boolean; data?: boolean; error?: string }> =>
    ipcRenderer.invoke('genoffice:spell-ignore', word),
  genofficeSpellResetIgnored: (): Promise<{ success: boolean; data?: boolean; error?: string }> =>
    ipcRenderer.invoke('genoffice:spell-reset-ignored'),
  genofficeSpellAddWord: (word: string): Promise<{ success: boolean; data?: boolean; error?: string }> =>
    ipcRenderer.invoke('genoffice:spell-add-word', word),
  genofficeSpellLanguages: (): Promise<{ success: boolean; data?: GenOfficeSpellLanguages; error?: string }> =>
    ipcRenderer.invoke('genoffice:spell-languages'),
  genofficeSpellSetLanguages: (langs: string[]): Promise<{ success: boolean; data?: GenOfficeSpellLanguages; error?: string }> =>
    ipcRenderer.invoke('genoffice:spell-set-languages', langs),
  genofficeSystemLocale: (): Promise<{ success: boolean; data?: string; error?: string }> =>
    ipcRenderer.invoke('genoffice:system-locale'),
  genofficeOpenLinkSource: (payload: { source: string; workspaceRoot: string; relativePath: string }): Promise<{ success: boolean; data?: boolean; error?: string }> =>
    ipcRenderer.invoke('genoffice:open-link-source', payload),
  genofficeSaveMergedPdf: (defaultName: string, base64Parts: string[], outPath?: string, links?: GenOfficePdfInternalLink[]): Promise<{ success: boolean; data?: GenOfficeExportResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:save-merged-pdf', defaultName, base64Parts, outPath, links),
  genofficeCopyImageToClipboard: (dataUrl: string, meta?: string): Promise<{ success: boolean; data?: boolean; error?: string }> =>
    ipcRenderer.invoke('genoffice:copy-image-to-clipboard', dataUrl, meta),
  genofficeListThemes: (): Promise<{ success: boolean; data?: GenOfficeSavedThemeEntry[]; error?: string }> =>
    ipcRenderer.invoke('genoffice:list-themes'),
  genofficeDeleteTheme: (fileName: string): Promise<{ success: boolean; data?: boolean; error?: string }> =>
    ipcRenderer.invoke('genoffice:delete-theme', fileName),
  genofficeOrganizerOpen: (): Promise<{ success: boolean; data?: GenOfficeOrganizerOpenResult | null; error?: string }> =>
    ipcRenderer.invoke('genoffice:organizer-open'),
  genofficeOrganizerSave: (filePath: string, data: ArrayBuffer): Promise<{ success: boolean; data?: GenOfficeOrganizerSaveResult; error?: string }> =>
    ipcRenderer.invoke('genoffice:organizer-save', filePath, data),

  /** 渲染进程崩溃/被回收通知：渲染层终止对应目标的轮询并回收配额 */
  onSystemRenderProcessGone: (cb: (payload: SystemRenderProcessGoneEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: SystemRenderProcessGoneEvent): void => cb(payload)
    ipcRenderer.on('system:render-process-gone', handler)
    return () => { ipcRenderer.removeListener('system:render-process-gone', handler) }
  },

  // ---- 交互式终端（terminal:*；用户直接操作的 PTY，不经 Agent 权限链）----
  terminal: {
    create: (options?: TerminalCreateOptions): Promise<{ success: boolean; data?: TerminalSessionInfo; error?: string }> =>
      ipcRenderer.invoke('terminal:create', { options }),
    /** 返回实际写入长度与截断标记——大粘贴超 256K chars 会被截断，调用方需感知 */
    write: (sessionId: string, data: string): Promise<{ success: boolean; data?: { written: number; truncated: boolean }; error?: string }> =>
      ipcRenderer.invoke('terminal:write', { sessionId, data }),
    resize: (sessionId: string, cols: number, rows: number): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('terminal:resize', { sessionId, cols, rows }),
    kill: (sessionId: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('terminal:kill', { sessionId }),
    /** 列出当前渲染进程名下仍存活的会话（页面刷新后可重连） */
    list: (): Promise<{ success: boolean; data?: TerminalSessionInfo[]; error?: string }> =>
      ipcRenderer.invoke('terminal:list'),
    /** 按主进程 PATH 探测命令可用性（与 PTY 子进程同环境）；输入限字母数字与 . _ - */
    detectCommands: (names: string[]): Promise<{ success: boolean; data?: Record<string, boolean>; error?: string }> =>
      ipcRenderer.invoke('terminal:detect-commands', { names }),
    /** 进程树批量查询（终端关闭确认/活动点）：返回 sessionId → 子孙进程清单（上限 20 条/会话） */
    getProcessTree: (sessionIds: string[]): Promise<{ success: boolean; data?: Record<string, TerminalProcessNode[]>; error?: string }> =>
      ipcRenderer.invoke('terminal:getProcessTree', { sessionIds }),
    onData: (cb: (payload: TerminalDataEvent) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: TerminalDataEvent): void => cb(payload)
      ipcRenderer.on('terminal:data', handler)
      return () => { ipcRenderer.removeListener('terminal:data', handler) }
    },
    onExit: (cb: (payload: TerminalExitEvent) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: TerminalExitEvent): void => cb(payload)
      ipcRenderer.on('terminal:exit', handler)
      return () => { ipcRenderer.removeListener('terminal:exit', handler) }
    }
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore - 非隔离上下文直接挂载 window，类型定义在 env.d.ts
  window.electron = electronAPI
  // @ts-ignore - 非隔离上下文直接挂载 window，类型定义在 env.d.ts
  window.api = api
}

export type API = typeof api
export type * from '../shared/types/workbench'
export type * from '../shared/types/annotations'
