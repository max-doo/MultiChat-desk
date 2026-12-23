import { ipcRenderer } from 'electron'
import type { Annotation, AnnotationAnchor, AnnotationChangedEvent, AnnotationSource, CaptureExcerptInput, CaptureExcerptResult, CaptureSourceInput, CaptureSourceResult, CapturedDocumentRef, DefaultWorkspaceInfo, DocumentResolution, EnsureDocumentInput, EnsureDocumentResult, WorkbenchWorkspaceSession, WorkspaceAnnotationDocumentGroup } from '../../shared/types/annotations'
import type { WorkbenchHtmlContextMenuData } from '../../shared/types/contextMenu'
import type { DiffReviewChangedPayload, DiffReviewRecord, DiffReviewRecordSummary } from '../../shared/types/diffReview'
import type { EpubDraftStageInput, EpubOpenResult, EpubPickImageResult, EpubSavePatch, EpubSaveResult, EpubSearchMatch } from '../../shared/types/epub'
import type { MindmapFileReason, MindmapFileState, NoteConversation } from '../../shared/types/notes'
import type { GitActionResult, GitBaselineResult, GitCommitDetail, GitHistoryItem, GitRemoteInfo, GitStatus, GitignoreCategory, GitignoreSnapshot, WorkbenchArchiveExtractMode, WorkbenchArchiveExtractResult, WorkbenchArchiveListResult, WorkbenchArchiveReadEntryResult, WorkbenchFileInfo, WorkbenchFileNode, WorkbenchNodeType, WorkbenchReadDirectoryResult, WorkbenchReadTreeOptions, WorkbenchSearchResult, WorkbenchSelectFolderResult, WorkbenchWriteResult, WorkspaceLinkEntry, WorkspaceTagInfo, WorkspaceUnreferencedImagesSummary } from '../../shared/types/workbench'
import type { WorkbenchWorkspaceRegistrationInfo, WorkspaceActivateResult, WorkspaceReleaseResult } from '../../shared/types/workspaceScope'

export const workbenchApi = {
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
  }
}
