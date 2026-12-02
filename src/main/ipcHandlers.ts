/**
 * IPC 处理器模块
 * 负责处理主进程与渲染进程之间的 IPC 通信
 */

import { app, ipcMain, dialog, clipboard, nativeImage, BrowserWindow, shell, screen, webContents, session as electronSession } from 'electron'
import { is } from '@electron-toolkit/utils'
import { basename, extname, join, dirname, resolve } from 'path'
import { pathToFileURL } from 'url'
import { stat, readFile, writeFile, mkdtemp, mkdir, readdir, unlink, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { randomUUID } from 'crypto'
import type Store from 'electron-store'
import { getQuickWindow, showAndFocusWindow, hideToolbarWindow, getCachedSelectionText, openDiagnosticsWindow, openCleanGoogleAuthWindow, registerQuickPrimaryWebview, setQuickSidebarExpanded, setMainWindowDualAiMinWidth, handleWebviewContextMenuAction, setNoteManager, registerWebviewKind, unregisterWebviewKind, syncFreeBrowserPanes, type WebviewKind } from './webviewManager'
import type { WebviewContextMenuActionRequest } from '../shared/types/contextMenu'
import { broadcastStateChange } from './stateBus'
import { HistoryManager } from './api/historyManager'
import { BackupService, defaultBackupFileName, BACKUP_DIALOG_FILTER } from './services/backupService'
import type { BackupRestoreOptions } from '../shared/types/backup'
import { MindmapFileChangedError, NoteManager, workbenchBinaryHash } from './noteManager'
import type { NoteConversation, NoteDraft, MindmapModifyRequest, MindmapMaterial } from '../shared/types/notes'
import { noteConversationKey } from '../shared/utils/noteIdentity'
import { generateNoteCaptureScript, generateMindmapPageStateScript, generateAppendMindmapQuestionScript } from '../shared/utils/webviewScripts'
import { buildReplyExcerptFrontmatter } from '../shared/utils/conversationFrontmatter'
import { captureWebPage, sha1Short, slugifyUrl } from './services/webClipCapture'
import { MindmapService } from './services/MindmapService'
import { MindmapLibraryService } from './services/mindmapLibraryService'
import { saveMindmapFileInPlace } from './services/mindmapFileService'
import { BrowserBookmarkService } from './services/BrowserBookmarkService'
import type {
    BrowserBookmarkAddLinkInput,
    BrowserBookmarkAddShortcutInput,
    BrowserBookmarkCreateFolderInput,
    BrowserBookmarkRenameInput
} from '../shared/types/browserBookmarks'
import { isMindmapFileMaterial, mindmapFileKindOfPath } from '../shared/utils/mindmap'
import { TaskSplitService } from './services/TaskSplitService'
import { initBrowserUseService } from './services/browserUse'
import { normalizeNoteTranscriptMarkdown } from '../shared/utils/noteTranscript'
import { getShortcuts, updateShortcuts, type ShortcutConfig } from './shortcutManager'
import { readPlatformSelection, getAccessibilityPermissionStatus, requestAccessibilityPermission } from './platform/selectionReader'
import {
    listSummaryPrompts,
    bootstrapSummaryPrompts,
    writeSummaryPrompt,
    deleteSummaryPrompt,
    ensureSummaryPromptsDir,
    getSummaryPromptsDir,
    type SummaryPromptFileItem
} from './summaryPrompts'
import { automationService, dispatchFileDrop } from './services/AutomationService'
import { authStateService } from './services/AuthStateService'
import { checkForUpdate, getUpdateState } from './updater/checker'
import { getSelectionToolbarEnabled, setSelectionToolbarEnabled } from './selectionToolbarManager'
import { getCliStatus, dismissCliHint, addCliDirToPath, openCliLocation } from './cliIntegration'
import { getCacheStats, clearWebviewCaches } from './services/cacheCleanerService'
import { clearGoogleAuthCookies, importCookiesFromJson } from './services/sessionCookieService'
import { externalBrowserAuthService } from './services/externalBrowserAuthService'
import type { ExternalGoogleLoginRequest } from '../shared/types/sessionCookies'
import { getLegacyDataInfo, cleanupLegacyData } from './userDataMigration'
import {
    openOfficeEditFile,
    writeOfficeEditFile,
    closeOfficeEditFile
} from './officeEdit/officeEditSessionService'
import type { OfficeEditWriteInput } from '../shared/types/officeEdit'
import {
    configureMetricsCache,
    familyVerticalMetrics,
    familyAliases
} from './vendor/genoffice/font-metrics/src/index'
import { linkSourcePath, isOpenableLinkSource } from './vendor/genoffice/ipc-support/link-source'
import { existsSync } from 'fs'
import { registerBatchDownload, awaitImageDownloadResult } from './services/ImageDownloadService'
import {
    selectFolder as workbenchSelectFolder,
    readTree as workbenchReadTree,
    readFile as workbenchReadFile,
    readPdfRange as workbenchReadPdfRange,
    readOfficeBytes as workbenchReadOfficeBytes,
    writeFile as workbenchWriteFile,
    createNode as workbenchCreateNode,
    renameNode as workbenchRenameNode,
    deleteNode as workbenchDeleteNode,
    search as workbenchSearch,
    getWorkspaceTags as workbenchGetWorkspaceTags,
    extractFileTags as workbenchExtractFileTags,
    getWorkspaceLinks as workbenchGetWorkspaceLinks,
    extractFileLinks as workbenchExtractFileLinks,
    revealFile as workbenchRevealFile,
  openFileInSystem as workbenchOpenFileInSystem,
  saveImage as workbenchSaveImage,
  importImageFile as workbenchImportImageFile,
  copyNodesToClipboard as workbenchCopyNodesToClipboard,
  readClipboardFileDrop as workbenchReadClipboardFileDrop,
  clearClipboardFileDropIfMatches as workbenchClearClipboardFileDropIfMatches,
  findUnreferencedImages as workbenchFindUnreferencedImages,
  findWorkspaceUnreferencedImages as workbenchFindWorkspaceUnreferencedImages,
  deleteNodes as workbenchDeleteNodes,
  importExternalPaths as workbenchImportExternalPaths,
  moveExternalPaths as workbenchMoveExternalPaths,
  moveNodeAcrossWorkspaces as workbenchMoveNodeAcrossWorkspaces,
  allocateFreeName as workbenchAllocateFreeName,
  watchWorkspace as workbenchWatchWorkspace,
  unwatchWorkspace as workbenchUnwatchWorkspace,
  ensureDefaultWorkspace as workbenchEnsureDefaultWorkspace,
  getDefaultWorkspaceInfo as workbenchGetDefaultWorkspaceInfo,
  getWorkspaceSettings as workbenchGetWorkspaceSettings,
  setWorkspaceSettings as workbenchSetWorkspaceSettings,
  activateWorkspace as workbenchActivateWorkspace,
  closeWorkspace as workbenchCloseWorkspace,
  getActiveWorkspaceRoot as workbenchGetActiveWorkspaceRoot,
  assertWorkspaceAccessible,
  activateWorkspaceOwner as workbenchActivateWorkspaceOwner,
  releaseWorkspaceOwner as workbenchReleaseWorkspaceOwner,
  touchWorkspaceOwner as workbenchTouchWorkspaceOwner,
  listWorkspaceRegistrations as workbenchListWorkspaceRegistrations,
  isWorkspaceRegistered as workbenchIsWorkspaceRegistered,
  registerWorkspaceTeardownHook,
  statFile as workbenchStatFile,
  isAuthorizedWorkspaceRoot,
  authorizeWorkspaceRoot,
  isKnownWorkspaceRoot as workbenchIsKnownWorkspaceRoot,
  listKnownWorkspaceRoots as workbenchListKnownWorkspaceRoots,
  peekDefaultWorkspacePath as workbenchPeekDefaultWorkspacePath,
    assertSafePath,
    resolveWorkbenchFileRequest,
    WORKBENCH_FILE_SCHEME
} from './services/workbenchService'
import {
    listDocumentAnnotationsWithRecovery,
    createDocumentAnnotation,
    updateDocumentAnnotationComment,
    reanchorDocumentAnnotation,
    upsertDocumentAnnotation,
    deleteDocumentAnnotation,
    rekeyDocumentAnnotations,
    removeDocumentAnnotations,
    moveDocumentAnnotationsAcrossWorkspaces,
    reconcileDocumentAnnotations,
    listSourceAnnotations,
    upsertSourceAnnotation,
    updateSourceAnnotationComment,
    deleteSourceAnnotation
} from './services/annotationService'
import {
    captureSourceAnnotation,
    ensureDocumentForSource,
    captureExcerptDocument,
    listWorkspaceAnnotations
} from './services/conversationDocumentService'
import {
    getReviewRecord,
    listReviewRecords,
    rewriteBaseline,
    deleteReviewRecord,
    setDiffReviewEventEmitter
} from './services/diffReviewService'
import type {
    DiffReviewGetRecordRequest,
    DiffReviewListRequest,
    DiffReviewRewriteBaselineRequest,
    DiffReviewDeleteRecordRequest
} from '../shared/types/diffReview'
import { AgentSessionService } from './services/AgentSessionService'
import { TerminalService } from './services/TerminalService'
import type { AgentEditorContext, AgentGlobalMemoryEntry } from '../shared/types/agentRuntime'
import type { TerminalCreateOptions } from '../shared/types/terminal'
import { convertPptx as convertPptxDocument, readConvertedPdfRange } from './services/pptxConvertService'
import { getBundledSkillsRoot } from './services/bundledSkills'
import { LegacyMigrationService } from './services/legacyMigrationService'
import {
    summarizeFrontmatterBackups,
    clearFrontmatterBackups
} from './services/frontmatterBackupService'
import type {
    Annotation,
    AnnotationSource,
    AnnotationChangedEvent,
    AnnotationAnchor,
    CapturedDocumentRef,
    CaptureExcerptInput,
    CaptureSourceInput,
    DocumentResolution,
    EnsureDocumentInput
} from '../shared/types/annotations'
import type { WorkbenchNodeType } from '../shared/types/workbench'
import { LEGACY_WORKBENCH_OWNER } from '../shared/types/workspaceScope'
import { workspaceRootHash } from '../shared/utils/workspaceRootHash'
import {
    getStatus as gitGetStatus,
    commit as gitCommit,
    pullFastForward as gitPullFastForward,
    mergeUpstream as gitMergeUpstream,
    abortMerge as gitAbortMerge,
    push as gitPush,
    initRepository as gitInitRepository,
    listRemotes as gitListRemotes,
    setRemoteUrl as gitSetRemoteUrl,
    getLog as gitGetLog,
    getCommitDetail as gitGetCommitDetail,
    getFileBaseline as gitGetFileBaseline,
    getGitRepoStamp as gitGetRepoStamp,
    discardChange as gitDiscardChange,
    cleanupIndexAfterTrash as gitCleanupIndexAfterTrash,
    ignorePath as gitIgnorePath
} from './services/gitService'
import {
    readGitignore as readWorkspaceGitignore,
    writeGitignoreText as writeWorkspaceGitignoreText,
    GITIGNORE_CATEGORIES
} from './services/gitignoreService'
import {
    validPrintGeometry,
    printScaleOption,
    printPaperOption,
    printScaleFactorOption
} from './vendor/genoffice/ipc-support/print-args'
import { printJobOptions, printOutcome } from './vendor/genoffice/ipc-support/print-job'
import { addPdfInternalLinks } from './vendor/genoffice/ipc-support/pdf-links'
import { atomicWriteFile, looksLikeZip } from './vendor/genoffice/ipc-support/atomic-write'
import {
    isSavableImageUrl,
    decodeDataUrl,
    suggestImageFileName
} from './vendor/genoffice/ipc-support/save-image'
import { validCopyImageDataUrl, copyImageDisplaySize } from './vendor/genoffice/ipc-support/copy-image-guard'
import { isEncryptedOoxml } from './vendor/genoffice/ipc-support/ooxml-encrypted'
import { readThemeFileXml, buildThmx } from './vendor/genoffice/docx-engine/src/theme-file'
import type {
    GenOfficePrintJob,
    GenOfficePrintPaper
} from '../shared/types/genofficeIpc'

const TWIPS_PER_INCH = 1440
/** genoffice 拾取/读取文件的字节上限：编辑器文档与链接文件在 workbench 场景的合理界（上游 MAX_OPEN_BYTES 同款角色） */
const GENOFFICE_MAX_OPEN_BYTES = 256 * 1024 * 1024

// ---- genoffice IPC 的 per-webContents 授权/临时状态（上游 docs-main.ts 同款内存模型，单窗口生命周期） ----
/** 保存对话框授权过的导出目标路径：outPath 参数只接受集合内的路径 */
const genofficeExportGrants = new Map<number, Set<string>>()
/** pick-docx / pick-link-file 授权过的可读路径（read-file-bytes 用） */
const genofficeReadGrants = new Map<number, Set<string>>()
/** 图片导出管线：本会话发放过的临时 pdf 路径（写一次、读一次即失效） */
const genofficeImageExportTemps = new Map<number, Set<string>>()
/** 图片导出管线：用户选定的导出目录（write-export-image 的目标必须属于集合内） */
const genofficeImageExportDirs = new Map<number, Set<string>>()
/** 拼写 Ignore All：词 → 持有它的 webContents id 集合；最后一个持有者释放时从自定义词典移除 */
const genofficeSpellIgnored = new Map<string, Set<number>>()
/** 样式管理器：organizer-open 授权过的可写路径（organizer-save 的目标必须属于集合内） */
const genofficeOrganizerPaths = new Map<number, Set<string>>()

const GENOFFICE_SPELL_JOURNAL = (): string => join(app.getPath('userData'), 'genoffice-spell-ignored.json')

function journalGenofficeIgnoredWords(): void {
    writeFile(GENOFFICE_SPELL_JOURNAL(), JSON.stringify([...genofficeSpellIgnored.keys()]), 'utf8').catch(() => {})
}

function releaseGenofficeSpellIgnores(wcId: number): void {
    let changed = false
    for (const [word, holders] of genofficeSpellIgnored) {
        if (!holders.delete(wcId) || holders.size > 0) continue
        genofficeSpellIgnored.delete(word)
        electronSession.defaultSession.removeWordFromSpellCheckerDictionary(word)
        changed = true
    }
    if (changed) journalGenofficeIgnoredWords()
}

/** renderer 销毁时回收其全部 genoffice 授权/临时状态（wcId 不复用，幂等安全） */
export function teardownGenofficeRenderer(wcId: number): void {
    releaseGenofficeSpellIgnores(wcId)
    genofficeExportGrants.delete(wcId)
    genofficeReadGrants.delete(wcId)
    genofficeOrganizerPaths.delete(wcId)
    genofficeImageExportDirs.delete(wcId)
    for (const tempPath of genofficeImageExportTemps.get(wcId) ?? []) {
        rm(tempPath, { force: true, recursive: false }).catch(() => {})
    }
    genofficeImageExportTemps.delete(wcId)
}

function grantGenofficePath(map: Map<number, Set<string>>, wcId: number, filePath: string): void {
    const set = map.get(wcId) ?? new Set<string>()
    set.add(filePath)
    map.set(wcId, set)
}

function genofficeDialogOwner(event: Electron.IpcMainInvokeEvent): BrowserWindow | null {
    return BrowserWindow.fromWebContents(event.sender)
}

/** 导出 pdf 的内部链接重写：pdf-lib 加 GoTo 注释（vendored pdf-links）；无链接时原样返回 */
async function genofficeWithInternalLinks(data: Buffer, links: unknown): Promise<Buffer> {
    if (!Array.isArray(links) || links.length === 0) return data
    const { PDFDocument } = await import('pdf-lib')
    const pdf = await PDFDocument.load(data)
    if (addPdfInternalLinks(pdf, links) === 0) return data
    return Buffer.from(await pdf.save())
}

const pendingProbeRequests = new Map<string, { resolve: (v: unknown) => void; timer: ReturnType<typeof setTimeout> }>()
const pendingRunResearchRequests = new Map<string, { resolve: (v: unknown) => void; timer: ReturnType<typeof setTimeout> }>()

/**
 * 注册所有 IPC 处理器
 * @param store Electron Store 实例
 * @param getMainWindow 获取主窗口的函数
 * @param openBrowserWindowInternal 打开内部浏览器窗口的函数
 */
export async function registerIpcHandlers(
    store: Store<Record<string, unknown>>,
    getMainWindow: () => BrowserWindow | null,
    openBrowserWindowInternal: (url: string) => void,
    restartApp: () => void
): Promise<void> {
    const historyManager = new HistoryManager(store)
    await historyManager.ready
    const agentSessionService = new AgentSessionService(store, () => getMainWindow()?.webContents ?? null)
    await agentSessionService.init()
    app.once('will-quit', (event) => {
      event.preventDefault()
      // 退出时等待 MCP transport 关闭，但清理卡死不能无限阻塞进程退出：
      // 超时后强制结束，否则 Electron 会停在 will-quit，electron-vite 也会一直驻留。
      setTimeout(() => {
        console.warn('[App] Quit cleanup timed out; forcing exit')
        app.exit(0)
      }, 3000)
      void agentSessionService.dispose().finally(() => {
        app.quit()
      })
    })
    // browser-use 服务单例：目标注册表 + 面板创建仲裁 + 动作/感知内核。
    // 注册即装配 PermissionEngine 域名授权 hooks，须在 Agent 会话创建工具前完成。
    const browserUseService = initBrowserUseService({
        store,
        getMainWindowWebContents: () => getMainWindow()?.webContents ?? null
    })
    const browserBookmarkService = new BrowserBookmarkService(dirname(store.path))
    await browserBookmarkService.init()
    const browserBookmarkFailure = (error: unknown): { success: false; error: string } => ({
        success: false,
        error: error instanceof Error ? error.message : String(error)
    })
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
    ipcMain.handle('browseruse:list-panes', () => {
        return { success: true, data: browserUseService.listPanes() }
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
    const terminalService = new TerminalService()
    app.once('will-quit', () => terminalService.dispose())
    let customMaximizeState: {
        windowId: number
        restoreBounds: Electron.Rectangle
    } | null = null

    const restoreCustomMaximizedWindowForDrag = (win: BrowserWindow, cursorPoint: Electron.Point): void => {
        if (process.platform !== 'win32' || customMaximizeState?.windowId !== win.id) return

        const maximizedBounds = win.getBounds()
        const restoreBounds = customMaximizeState.restoreBounds
        const workArea = screen.getDisplayNearestPoint(cursorPoint).workArea
        const cursorRatioX = Math.min(1, Math.max(0, (cursorPoint.x - maximizedBounds.x) / maximizedBounds.width))
        const unclampedX = Math.round(cursorPoint.x - restoreBounds.width * cursorRatioX)
        const maxX = Math.max(workArea.x, workArea.x + workArea.width - restoreBounds.width)

        win.setBounds({
            ...restoreBounds,
            x: Math.min(maxX, Math.max(workArea.x, unclampedX)),
            y: workArea.y
        }, false)
        customMaximizeState = null
    }

    const toggleWindowsCustomMaximize = (win: BrowserWindow): void => {
        if (customMaximizeState?.windowId === win.id) {
            const restoreBounds = customMaximizeState.restoreBounds
            customMaximizeState = null
            win.setBounds(restoreBounds, false)
            return
        }

        // 绕过 Windows 原生 maximize() 的 DWM / Chromium swap-chain 重建。
        // 多 WebView 主窗口在该原生过渡中会短暂显示黑帧。
        const workArea = screen.getDisplayMatching(win.getBounds()).workArea
        customMaximizeState = {
            windowId: win.id,
            restoreBounds: win.getBounds()
        }
        win.setBounds(workArea, false)
    }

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

    ipcMain.on('state:sync', (event, partialState: Record<string, unknown>) => {
        broadcastStateChange(event.sender.id, partialState)
    })
    ipcMain.handle('shortcut:get', () => {
        return { success: true, data: getShortcuts() }
    })
    ipcMain.handle('shortcut:set', (_event, config: Partial<ShortcutConfig>) => {
        return updateShortcuts(config)
    })

    // macOS 使用原生 traffic lights 与 app-region 拖动，不注册 Windows 风格的手动拖动 IPC。
    if (process.platform !== 'darwin') {
      let dragState: {
        windowId: number
        startMousePoint: Electron.Point
        startContentBounds: Electron.Rectangle
        restoredAfterStart: boolean
      } | null = null

      ipcMain.on('window-drag-start', (event) => {
        const win = BrowserWindow.fromWebContents(event.sender)
        if (!win) return
        const cursorPoint = screen.getCursorScreenPoint()
        dragState = {
          windowId: win.id,
          startMousePoint: cursorPoint,
          startContentBounds: win.getContentBounds(),
          restoredAfterStart: false
        }
      })

      ipcMain.on('window-drag-move', (event) => {
        if (!dragState) return
        const win = BrowserWindow.fromWebContents(event.sender)
        if (!win || win.id !== dragState.windowId) return
        
        // 仅在实际发生拖动时（首个 move 事件）才还原最大化窗口，
        // 避免最大化状态下单纯点击标题栏误触发还原。
        if (!dragState.restoredAfterStart) {
          restoreCustomMaximizedWindowForDrag(win, dragState.startMousePoint)
          dragState.startContentBounds = win.getContentBounds()
          dragState.startMousePoint = screen.getCursorScreenPoint()
          dragState.restoredAfterStart = true
        }

        const currentMousePoint = screen.getCursorScreenPoint()
        const deltaX = currentMousePoint.x - dragState.startMousePoint.x
        const deltaY = currentMousePoint.y - dragState.startMousePoint.y

        // 固定内容尺寸，避免 Windows 隐形边框在 setPosition 中被递归累加。
        win.setContentBounds({
          x: dragState.startContentBounds.x + deltaX,
          y: dragState.startContentBounds.y + deltaY,
          width: dragState.startContentBounds.width,
          height: dragState.startContentBounds.height
        })
      })

      ipcMain.on('window-drag-end', () => {
        dragState = null
      })
    }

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

    // 地址栏「在系统浏览器中打开」：仅放行 http/https，防协议注入。
    ipcMain.handle('shell:open-external', async (_event, args: { url?: unknown }) => {
        const raw = typeof args?.url === 'string' ? args.url.trim() : ''
        try {
            const parsed = new URL(raw)
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                return { success: false, error: '仅支持 http/https 链接' }
            }
            await shell.openExternal(parsed.href)
            return { success: true }
        } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : '打开失败' }
        }
    })

    ipcMain.handle('perform-contextmenu-action', async (_event, args: { wcId: number, action: 'copy' | 'paste' | 'save-image', data?: { url?: string } }) => {
        try {
            const { webContents } = require('electron')
            const allWc = webContents.getAllWebContents()
            console.log('[ContextMenu] 查找 wcId:', args.wcId, '所有 webContents IDs:', allWc.map((w: Electron.WebContents) => w.id))

            const target = allWc.find((w: Electron.WebContents) => w.id === args.wcId)

            if (!target) {
                console.error('[ContextMenu] 未找到目标 webContents, wcId:', args.wcId)
                return { success: false, error: '未找到目标内容窗口' }
            }

            console.log('[ContextMenu] 找到目标 webContents, action:', args.action)

            if (args.action === 'copy') {
                target.focus()
                target.copy()
                console.log('[ContextMenu] 执行 copy 完成')
                return { success: true }
            }
            if (args.action === 'paste') {
                // 自绘菜单点击后，宿主 BrowserWindow 可能失去 WebView 的输入焦点。
                // Electron 要求 sendInputEvent 的宿主窗口处于焦点状态，因此先恢复宿主窗口，
                // 再向目标 WebView 发送平台对应的原生粘贴快捷键，避免直接改 DOM value。
                const focusedWindow = BrowserWindow.getFocusedWindow()
                if (focusedWindow && !focusedWindow.isDestroyed()) {
                    focusedWindow.focus()
                }
                target.focus()
                const modifier = process.platform === 'darwin' ? 'command' : 'control'
                target.sendInputEvent({
                    type: 'keyDown',
                    keyCode: 'V',
                    modifiers: [modifier]
                })
                target.sendInputEvent({
                    type: 'keyUp',
                    keyCode: 'V',
                    modifiers: [modifier]
                })
                console.log('[ContextMenu] 执行 paste 完成 (原生快捷键):', modifier === 'command' ? 'Command+V' : 'Ctrl+V')
                return { success: true, method: 'native-keyboard-paste' }
            }
            if (args.action === 'save-image') {
                const url = args.data?.url || ''
                let ext = 'png'
                let name = 'image.png'
                try {
                    const u = new URL(url)
                    const pathname = u.pathname
                    const base = basename(pathname) || ''
                    const idx = base.lastIndexOf('.')
                    ext = idx !== -1 ? base.slice(idx + 1) : ext
                    name = base || `image.${ext}`
                } catch {
                    // URL 解析失败时使用默认文件名
                }

                const result = await dialog.showSaveDialog({
                    title: '图片另存为',
                    defaultPath: name,
                    filters: [{ name: '图片', extensions: [ext, 'png', 'jpg', 'jpeg', 'gif', 'webp'] }]
                })
                if (result.canceled || !result.filePath) {
                    return { success: false, error: '用户取消' }
                }
                const savePath = result.filePath

                if (url.startsWith('data:')) {
                    const match = url.match(/^data:(.*?);base64,(.*)$/)
                    if (!match) return { success: false, error: '无效图片数据' }
                    const content = Buffer.from(match[2], 'base64')
                    const { writeFile } = await import('fs/promises')
                    await writeFile(savePath, content)
                    return { success: true, filePath: savePath }
                }

                const session = target.session
                let cleaned = false
                let timeoutTimer: ReturnType<typeof setTimeout> | null = null
                const cleanup = (): void => {
                    if (cleaned) return
                    cleaned = true
                    if (timeoutTimer) {
                        clearTimeout(timeoutTimer)
                        timeoutTimer = null
                    }
                    session.removeListener('will-download', once)
                    target.removeListener('destroyed', cleanup)
                }
                const once = (_ev: Electron.Event, item: Electron.DownloadItem): void => {
                    const itemUrl = item.getURL()
                    const chain = typeof item.getURLChain === 'function' ? item.getURLChain() : []
                    if (itemUrl === url || chain.includes(url)) {
                        item.setSavePath(savePath)
                        cleanup()
                    }
                }
                timeoutTimer = setTimeout(cleanup, 30_000)
                target.once('destroyed', cleanup)
                session.on('will-download', once)
                try {
                    target.downloadURL(url)
                } catch (err) {
                    cleanup()
                    throw err
                }
                return { success: true, filePath: savePath }
            }

            return { success: false, error: '未知操作' }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    ipcMain.on('window-minimize', () => {
        getMainWindow()?.minimize()
    })

    ipcMain.on('window-maximize', () => {
        const win = getMainWindow()
        if (!win) return
        if (process.platform === 'win32') {
            toggleWindowsCustomMaximize(win)
        } else if (win.isMaximized()) {
            win.unmaximize()
        } else {
            win.maximize()
        }
    })

    ipcMain.on('window-close', (event) => {
        // 作用于 sender 窗口：主窗口与诊断窗口等所有无边框窗口共用此 IPC
        BrowserWindow.fromWebContents(event.sender)?.close()
    })

    // 作用于 sender 窗口的置顶切换（诊断窗口等独立窗口用）
    ipcMain.handle('window-set-always-on-top', (event, pinned: boolean) => {
        const win = BrowserWindow.fromWebContents(event.sender)
        if (!win || win.isDestroyed()) return { success: false, error: '窗口已销毁' }
        win.setAlwaysOnTop(pinned)
        return { success: true, data: win.isAlwaysOnTop() }
    })

    // 工作台初始化恢复双 AI 侧栏状态后，渲染层主动同步一次主窗口最小宽度
    // （store-set 只在开关切换时触发，历史持久化状态需要这条显式通道）。
    ipcMain.handle('window-set-dual-ai-min-width', (_event, enabled: boolean) => {
        if (typeof enabled !== 'boolean') return { success: false }
        try {
            setMainWindowDualAiMinWidth(enabled)
            return { success: true }
        } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) }
        }
    })

    ipcMain.handle('select-file', async () => {
        const result = await dialog.showOpenDialog({
            properties: ['openFile']
        })

        if (result.canceled) return null
        return result.filePaths[0]
    })

    ipcMain.handle('get-file-info', async (_event, filePath: string) => {
        try {
            const info = await stat(filePath)
            const fileName = basename(filePath)
            const ext = extname(filePath).toLowerCase()

            const mimeTypes: Record<string, string> = {
                '.jpg': 'image/jpeg',
                '.jpeg': 'image/jpeg',
                '.png': 'image/png',
                '.gif': 'image/gif',
                '.webp': 'image/webp',
                '.pdf': 'application/pdf',
                '.txt': 'text/plain',
                '.md': 'text/markdown',
                '.markdown': 'text/markdown',
                '.json': 'application/json',
                '.jsonl': 'application/json',
                '.yml': 'text/yaml',
                '.yaml': 'text/yaml',
                '.toml': 'application/toml',
                '.ini': 'text/plain',
                '.conf': 'text/plain',
                '.cfg': 'text/plain',
                '.log': 'text/plain',
                '.xml': 'application/xml',
                '.html': 'text/html',
                '.htm': 'text/html',
                '.css': 'text/css',
                '.scss': 'text/x-scss',
                '.less': 'text/x-less',
                '.js': 'text/javascript',
                '.mjs': 'text/javascript',
                '.cjs': 'text/javascript',
                '.ts': 'text/typescript',
                '.tsx': 'text/typescript',
                '.jsx': 'text/javascript',
                '.vue': 'text/plain',
                '.svelte': 'text/plain',
                '.py': 'text/x-python',
                '.java': 'text/x-java-source',
                '.kt': 'text/x-kotlin',
                '.kts': 'text/x-kotlin',
                '.go': 'text/x-go',
                '.rs': 'text/x-rust',
                '.c': 'text/x-c',
                '.h': 'text/x-c',
                '.cpp': 'text/x-c++',
                '.cc': 'text/x-c++',
                '.cxx': 'text/x-c++',
                '.hpp': 'text/x-c++',
                '.cs': 'text/plain',
                '.php': 'text/x-php',
                '.rb': 'text/x-ruby',
                '.swift': 'text/x-swift',
                '.scala': 'text/x-scala',
                '.sh': 'text/x-shellscript',
                '.bash': 'text/x-shellscript',
                '.zsh': 'text/x-shellscript',
                '.ps1': 'text/plain',
                '.bat': 'text/plain',
                '.cmd': 'text/plain',
                '.sql': 'application/sql',
                '.csv': 'text/csv',
                '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            }

            const mimeType = mimeTypes[ext] || 'application/octet-stream'

            return {
                success: true,
                data: {
                    filePath,
                    fileName,
                    mimeType,
                    size: info.size,
                    mtimeMs: info.mtimeMs
                }
            }
        } catch (error) {
            return {
                success: false,
                error: String(error)
            }
        }
    })

    ipcMain.handle('read-clipboard-text', () => {
        return clipboard.readText()
    })

    // 写纯文本剪贴板：渲染层 navigator.clipboard.writeText 在 document 失焦时
    // （典型的 webview 交互后）必然拒绝，统一走主进程 clipboard。
    ipcMain.handle('write-clipboard-text', (_event, args: { text?: unknown }) => {
        if (typeof args?.text !== 'string') {
            return { success: false, error: 'invalid text' }
        }
        clipboard.writeText(args.text)
        return { success: true }
    })

    ipcMain.handle('read-clipboard-html', () => {
        return clipboard.readHTML()
    })

    ipcMain.handle('read-clipboard-image', async () => {
        try {
            const image = clipboard.readImage()
            if (image.isEmpty()) {
                return { success: false, error: '剪贴板中没有图片' }
            }

            const buffer = image.toPNG()
            const tempDir = await mkdtemp(join(tmpdir(), 'multideck-paste-'))
            const filePath = join(tempDir, 'pasted-image.png')
            await writeFile(filePath, buffer)

            return {
                success: true,
                data: {
                    filePath,
                    fileName: 'pasted-image.png',
                    mimeType: 'image/png',
                    size: buffer.length
                }
            }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    // 不直接信任 renderer 中 File.path，避免虚拟文件/浏览器拖拽产生不可用路径。
    ipcMain.handle('create-temp-upload-file', async (_event, params: {
        fileName: string
        mimeType?: string
        data: ArrayBuffer | Uint8Array
    }) => {
        try {
            if (!params || typeof params.fileName !== 'string' || !params.fileName.trim()) {
                return { success: false, error: '缺少文件名' }
            }

            const safeFileName = basename(params.fileName)
            if (!safeFileName || safeFileName === '.' || safeFileName === '..') {
                return { success: false, error: '文件名无效' }
            }

            const data = params.data
            let bytes: Uint8Array
            if (data instanceof ArrayBuffer) {
                bytes = new Uint8Array(data)
            } else if (ArrayBuffer.isView(data)) {
                bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            } else {
                return { success: false, error: '文件内容无效' }
            }

            const tempDir = await mkdtemp(join(tmpdir(), 'multideck-uploads-'))
            const filePath = join(tempDir, safeFileName)
            await writeFile(filePath, bytes)

            return {
                success: true,
                data: {
                    filePath,
                    fileName: safeFileName,
                    mimeType: params.mimeType || 'application/octet-stream',
                    size: bytes.byteLength
                }
            }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    ipcMain.handle('cleanup-upload-temp', async (_event, filePath: string) => {
        if (!filePath || typeof filePath !== 'string') {
            return { success: false, error: 'invalid filePath' }
        }

        const tempRoot = resolve(tmpdir())
        const targetDir = resolve(dirname(filePath))
        const dirName = basename(targetDir)
        const isAllowed = dirname(targetDir) === tempRoot && dirName.startsWith('multideck-uploads-')
        if (!isAllowed) {
            return { success: false, error: 'path not under multideck upload temp root' }
        }

        try {
            await rm(targetDir, { recursive: true, force: true })
            return { success: true }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    // 渲染层传入 readClipboardImage 返回的 filePath，main 层自行 dirname 取目录
    ipcMain.handle('cleanup-paste-temp', async (_event, filePath: string) => {
        if (!filePath || typeof filePath !== 'string') {
            return { success: false, error: 'invalid filePath' }
        }
        const targetDir = dirname(filePath)
        // 仅允许清理本应用 tmpdir 下的 multideck-paste-* 目录，防止任意路径删除
        const tempRoot = tmpdir()
        const resolved = resolve(targetDir)
        const base = resolve(join(tempRoot, 'multideck-paste-'))
        if (!resolved.startsWith(base)) {
            return { success: false, error: 'path not under multideck-paste temp root' }
        }
        try {
            await rm(resolved, { recursive: true, force: true })
            return { success: true }
        } catch (e) {
            return { success: false, error: String(e) }
        }
    })

    ipcMain.handle('send-mouse-click', async (_event, params: {
        webContentsId: number,
        x: number,
        y: number
    }) => {
        try {
            const { webContents } = require('electron')
            const wc = webContents.fromId(params.webContentsId)

            if (!wc) {
                return { success: false, error: '未找到 webContents' }
            }

            wc.sendInputEvent({
                type: 'mouseDown',
                x: Math.round(params.x),
                y: Math.round(params.y),
                button: 'left',
                clickCount: 1
            })

            await new Promise(r => setTimeout(r, 50))

            wc.sendInputEvent({
                type: 'mouseUp',
                x: Math.round(params.x),
                y: Math.round(params.y),
                button: 'left',
                clickCount: 1
            })

            return { success: true }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    ipcMain.handle('send-mouse-move', async (_event, params: {
        webContentsId: number,
        x: number,
        y: number
    }) => {
        try {
            const { webContents } = require('electron')
            const wc = webContents.fromId(params.webContentsId)

            if (!wc) {
                return { success: false, error: '未找到 webContents' }
            }

            wc.sendInputEvent({
                type: 'mouseMove',
                x: Math.round(params.x),
                y: Math.round(params.y)
            })

            return { success: true }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    ipcMain.handle('dispatch-file-drop', async (_event, params: {
        webContentsId: number
        filePath: string
        x: number
        y: number
    }) => {
        try {
            const { webContents } = require('electron')
            const wc = webContents.fromId(params.webContentsId)

            if (!wc) {
                return { success: false, error: '未找到 webContents' }
            }

            return await dispatchFileDrop(wc, params.filePath, params.x, params.y)
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    const noteManager = new NoteManager(store)
    setNoteManager(noteManager)
    // 工作区引用计数归零时的统一回收点：noteManager 的工作区级缓存（导图 watcher/
    // 扫描缓存/改名重连索引）随最后一个 owner 注销而释放。
    registerWorkspaceTeardownHook((workspaceRoot) => noteManager.releaseWorkspace(workspaceRoot))
    // 每个窗口仅保留最近一次采集，启动/创建时取走；窗口释放后可随之回收。
    const capturedSources = new WeakMap<Electron.WebContents, NoteConversation>()
    const takeMindmapSource = async (sender: Electron.WebContents, conversationId: string): Promise<NoteConversation> => {
        const captured = capturedSources.get(sender)
        capturedSources.delete(sender)
        const source = captured?.id === conversationId ? captured : await noteManager.get(conversationId)
        if (!source) throw new Error('来源会话不存在')
        return source
    }
    const broadcastNotes = (channel: 'notes:changed' | 'mindmaps:task-changed', data?: unknown): void => {
        BrowserWindow.getAllWindows().forEach(window => {
            try {
                if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, data)
            } catch {
                // 某个窗口关闭或通知失败不能阻断任务，也不能影响其他窗口接收状态。
                console.warn('[Notes] 窗口通知失败:', channel)
            }
        })
    }
    const notesChanged = (): void => broadcastNotes('notes:changed')
    const rootKeyOf = (value: string): string => {
        const resolved = resolve(value)
        return process.platform === 'win32' ? resolved.toLowerCase() : resolved
    }
    const broadcastAnnotations = (event: AnnotationChangedEvent): void => {
        BrowserWindow.getAllWindows().forEach(window => {
            try {
                if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
                    window.webContents.send('annotations:changed', event)
                }
            } catch {
                console.warn('[Annotations] 广播失败')
            }
        })
    }
    const legacyMigration = new LegacyMigrationService(store, noteManager, progress => {
        broadcastNotes('notes:migration-progress' as 'notes:changed', progress)
    })
    const assertLegacyWritable = async (id?: string): Promise<void> => {
        if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
        if (!id) return
        const record = await noteManager.get(id).catch(() => null)
        if (record?.migratedAt || record?.migrationBlocked) {
            throw new Error('该旧笔记已迁移或已阻塞，旧页只读')
        }
    }
    // 外部软件改导图文件后，watcher 置脏扫描缓存并广播，让面板重新读状态。
    noteManager.setMindmapFilesChangedHandler(notesChanged)
    const mindmapLibrary = new MindmapLibraryService(noteManager)
    const mindmapService = new MindmapService(noteManager, task => broadcastNotes('mindmaps:task-changed', task), notesChanged, mindmapLibrary)
    // 迁移 A：会话导图 JSON → 全局文件库，幂等清扫；启动即跑一次，
    // notes:import 恢复备份后再次触发（导入的旧备份会把导图重新写回 JSON）。
    void noteManager.sweepLegacyConversationMindmaps().then(() => notesChanged()).catch(error => console.warn('[MindmapSweep] 启动清扫失败:', error))
    app.once('before-quit', () => mindmapService.shutdown())
    const mindmapOwners = new WeakSet<Electron.WebContents>()
    const trackMindmapOwner = (sender: Electron.WebContents): void => {
        if (mindmapOwners.has(sender)) return
        mindmapOwners.add(sender)
        sender.once('destroyed', () => mindmapService.forgetOwner(sender.id))
    }
    ipcMain.handle('mindmaps:modify', async (event, request: MindmapModifyRequest) => {
        try {
            if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
            await assertLegacyWritable(request?.conversationId)
            trackMindmapOwner(event.sender)
            return { success: true, data: await mindmapService.modify(request, event.sender.id, async (source, mapRef) => {
                // vault 文档来源：PDF/Word/PPT 重新上传原文件，文本类直读磁盘正文。
                if (mapRef.scope === 'vault' && mapRef.source && !/^https?:\/\//.test(mapRef.source)) {
                    if (!isAuthorizedWorkspaceRoot(mapRef.root)) throw new Error('文档来源未授权')
                    const kind = mindmapFileKindOfPath(mapRef.source)
                    const vaultPath = await assertSafePath(mapRef.root, mapRef.source)
                    // 来源文档已删除/不可读：降级为无来源上下文，仅基于导图内容调整（显式要求来源上下文时仍报错）。
                    const vaultFileExists = await stat(vaultPath).then(entry => entry.isFile(), () => false)
                    if (!vaultFileExists) {
                        if (request.includeSourceContext) throw new Error('来源文档已删除或移动，无法加载来源上下文')
                        return { snapshot: '', origin: 'snapshot' }
                    }
                    if (kind) {
                        return {
                            snapshot: '',
                            origin: 'file',
                            filePath: vaultPath,
                            fileName: basename(mapRef.source)
                        }
                    }
                    try {
                        const content = await readFile(vaultPath, 'utf8')
                        return { snapshot: content, origin: 'snapshot' }
                    } catch (error) {
                        if (request.includeSourceContext) throw error
                        return { snapshot: '', origin: 'snapshot' }
                    }
                }
                if (!source) {
                    // 独立导图或来源记录缺失：显式要求来源上下文时报错，否则降级为仅基于导图内容调整。
                    if (request.includeSourceContext) throw new Error('该导图没有来源上下文，请仅基于导图内容调整')
                    return { snapshot: '', origin: 'snapshot' }
                }
                if (source.workbench) {
                    const kind = mindmapFileKindOfPath(source.workbench.relativePath)
                    if (kind) {
                        if (!isAuthorizedWorkspaceRoot(source.workbench.workspaceRoot)) throw new Error('文档来源未授权')
                        return {
                            snapshot: '',
                            origin: 'file',
                            filePath: await assertSafePath(source.workbench.workspaceRoot, source.workbench.relativePath),
                            fileName: basename(source.workbench.relativePath)
                        }
                    }
                    return { snapshot: source.snapshot, origin: 'snapshot' }
                }
                if (!request.source) {
                    const saved = await noteManager.get(source.id)
                    return { snapshot: saved.snapshot, origin: 'snapshot' }
                }
                if (!request.source.webContentsId) throw new Error('来源主会话未就绪，请加载完成后重试')
                const current = await captureMindmapSource(event.sender, request.source.webContentsId, request.source.platformId, request.source.name, source.sourceKey)
                return { snapshot: current.snapshot, origin: 'live' }
            }) }
        }
        catch (error) { return { success: false, error: error instanceof Error ? error.message : '调整失败' } }
    })
    ipcMain.handle('mindmaps:candidate', (event, mapId: string) => ({ success: true, data: mindmapService.getCandidate(event.sender.id, mapId) }))
    ipcMain.handle('mindmaps:apply', async (event, mapId: string, candidateId: string) => {
        try {
            if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
            await assertLegacyWritable(mindmapService.getCandidate(event.sender.id, mapId)?.conversationId)
            return { success: true, data: await mindmapService.apply(event.sender.id, mapId, candidateId) }
        }
        catch (error) {
            return {
                success: false,
                error: error instanceof Error ? error.message : '保存失败，候选已保留',
                // 文件被外部改过时给出与自动保存一致的冲突出口，避免用户只剩“保存失败”一个提示。
                conflict: error instanceof MindmapFileChangedError ? 'file-changed' : undefined
            }
        }
    })
    ipcMain.handle('mindmaps:discard', (event, mapId: string, candidateId: string) => {
        try {
            if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
            mindmapService.discard(event.sender.id, mapId, candidateId)
            return { success: true }
        }
        catch (error) { return { success: false, error: error instanceof Error ? error.message : '放弃失败' } }
    })
    ipcMain.handle('mindmaps:ask', async (event, id: number, platformId: string, conversationId: string, question: string) => {
        try {
            if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
            if (typeof question !== 'string' || !question.trim() || question.length > 60000) throw new Error('问题草稿无效或过大')
            const wc = webContents.fromId(id)
            if (!wc || wc.isDestroyed() || wc.hostWebContents?.id !== event.sender.id) throw new Error('请先打开来源主会话')
            const source = await noteManager.get(conversationId)
            const identity = await wc.executeJavaScript('({url:location.href,title:document.title})') as { url: string; title: string }
            if (noteConversationKey(identity.url, identity.title) !== source.sourceKey) throw new Error('来源页面身份不匹配，请先回到来源对话')
            const selectors = await automationService.getPlatformSelectors(platformId)
            const result = await wc.executeJavaScript(generateAppendMindmapQuestionScript(question, identity.url, selectors)) as { success: boolean; error?: string }
            if (result.success) wc.focus()
            return result
        } catch (error) { return { success: false, error: error instanceof Error ? error.message : '追问注入失败，草稿已保留' } }
    })
    async function captureMindmapSource(sender: Electron.WebContents, id: number, platform: string, name: string, expectedSourceKey?: string): Promise<NoteConversation> {
            const source = webContents.fromId(id)
            if (!source || source.isDestroyed() || source.hostWebContents?.id !== sender.id) throw new Error('来源主会话未就绪，请打开来源对话后重试')
            const originalUrl = source.getURL()
            if (expectedSourceKey && noteConversationKey(originalUrl, source.getTitle()) !== expectedSourceKey) throw new Error('来源主会话已切换，未发送上下文')
            const selectors = await automationService.getPlatformSelectors(platform)
            const state = await source.executeJavaScript(generateMindmapPageStateScript(selectors, platform)) as { busy: boolean }
            if (state.busy) throw new Error('当前回复尚未完成，请完成后再生成')
            const capture = await source.executeJavaScript(generateNoteCaptureScript()) as { snapshot?: string; title?: string; url?: string }
            if (capture.url !== originalUrl || source.getURL() !== originalUrl) throw new Error('采集时对话已切换，请在目标对话重新生成')
            const data = await noteManager.prepareSource({ platform: name, title: capture.title || name, url: capture.url || '', snapshot: capture.snapshot || '' })
            if (expectedSourceKey && data.sourceKey !== expectedSourceKey) throw new Error('来源主会话身份不匹配，未发送上下文')
            // 快照已改为并集合并（prepareSource 内部），部分采集不会丢数据也不再误报。
            // 仍需拦截的是结构性失败：一个角色轮次都没匹配到说明选择器失效或页面
            // 未渲染对话，静默用陈旧快照生成会让用户拿到过期导图而毫不知情。
            const normalizedCapture = normalizeNoteTranscriptMarkdown(capture.snapshot || '')
            if (!/^<(?:user|assistant)(?:\s[^>]*)?>/m.test(normalizedCapture)) {
                throw new Error('未采集到有效对话内容，可能页面尚未加载完成或平台结构已变化。请确认完整对话已加载后重试')
            }
            return data
    }
    ipcMain.handle('notes:capture-source', async (event, id: number, platform: string, name: string) => {
        capturedSources.delete(event.sender)
        try {
            const data = await captureMindmapSource(event.sender, id, platform, name)
            capturedSources.set(event.sender, data)
            return { success: true, data }
        } catch (error) { return { success: false, error: error instanceof Error ? error.message : '读取对话失败' } }
    })
    ipcMain.handle('mindmaps:start', async (event, conversationId: string | null | undefined, platform: string, additionalRequirements?: string, material?: MindmapMaterial, target?: 'global' | { vaultRoot: string }, overwriteMindmapId?: string) => {
        try {
            await assertLegacyWritable(conversationId || undefined)
            if (additionalRequirements !== undefined && typeof additionalRequirements !== 'string') throw new Error('额外要求必须是文本')
            if (material !== undefined) {
                if (!material || typeof material.fileName !== 'string' || !material.fileName || material.fileName.length > 260) throw new Error('生成材料无效')
                if (isMindmapFileMaterial(material.kind)) {
                    if (!material.workspaceRoot || !material.relativePath || !isAuthorizedWorkspaceRoot(material.workspaceRoot)) throw new Error('文档来源未授权')
                    const kind = mindmapFileKindOfPath(material.relativePath)
                    if (!kind) throw new Error('该格式暂不支持生成思维导图')
                    material = { ...material, kind, filePath: await assertSafePath(material.workspaceRoot, material.relativePath) }
                } else if (material.kind !== 'document' && material.kind !== 'selection' && material.kind !== 'webpage') {
                    throw new Error('生成材料无效')
                } else if (typeof material.text !== 'string') {
                    throw new Error('生成材料无效')
                }
            }
            // 归属参数：'global' 或 { vaultRoot }；有来源会话时归属由来源天然决定（会话 → 全局库=默认知识库、文档 → vault），
            // target 只对材料直达（无 conversationId）生成生效。
            let generateTarget: 'global' | string | undefined
            if (typeof target === 'string' && target === 'global') generateTarget = 'global'
            else if (target && typeof target === 'object' && typeof target.vaultRoot === 'string') {
                if (!isAuthorizedWorkspaceRoot(target.vaultRoot)) throw new Error('目标工作区未授权')
                generateTarget = target.vaultRoot
            }
            const source = conversationId ? await takeMindmapSource(event.sender, conversationId) : null
            if (!source && !material) throw new Error('材料直达生成必须提供材料内容')
            // 空白导图接管：仅当目标导图存在且无来源（source 为空）时允许——
            // 有来源的导图生成新图沿用原来源，不存在覆盖语义，防止误盖用户内容。
            let overwrite: { id: string; root: string } | undefined
            if (typeof overwriteMindmapId === 'string' && overwriteMindmapId) {
                const resolved = await mindmapLibrary.resolveMindmap(overwriteMindmapId)
                if (!resolved) throw new Error('要覆盖的导图不存在')
                if (resolved.duplicate) throw new Error('导图库中有多份同 id 导图文件，请先清理')
                if (resolved.entry.source) throw new Error('只有无来源的导图才能被生成结果接管')
                overwrite = { id: overwriteMindmapId, root: resolved.root }
            }
            trackMindmapOwner(event.sender)
            return { success: true, data: await mindmapService.start(source, platform, additionalRequirements?.trim(), event.sender.id, material, generateTarget, overwrite) }
        } catch (error) { return { success: false, error: error instanceof Error ? error.message : '启动失败' } }
    })
    ipcMain.handle('mindmaps:task', () => ({ success: true, data: mindmapService.getTask() }))
    ipcMain.handle('mindmaps:cancel', (event, id: string) => {
        try { mindmapService.cancel(id, event.sender.id); return { success: true } }
        catch (error) { return { success: false, error: String(error) } }
    })
    ipcMain.handle('mindmaps:show', async (event, id: string) => {
        try { await mindmapService.show(id, BrowserWindow.fromWebContents(event.sender)); return { success: true } }
        catch (error) { return { success: false, error: String(error) } }
    })
    ipcMain.handle('mindmaps:update', async (_event, id: string, markdown: string, title: string, updatedAt: number, expectedMarkdown?: string, force?: boolean) => {
        try {
            if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
            const data = await mindmapLibrary.writeMindmap(id, markdown, title, updatedAt, expectedMarkdown, force)
            notesChanged()
            return { success: true, data }
        } catch (error) {
            return {
                success: false,
                error: error instanceof Error ? error.message : String(error),
                conflict: error instanceof MindmapFileChangedError ? 'file-changed' : undefined
            }
        }
    })
    ipcMain.handle('mindmaps:delete', async (_event, id: string) => {
        try {
            if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
            const result = await mindmapLibrary.deleteMindmap(id)
            if (result.conflict) return { success: true, data: { conflict: result.conflict } }
            mindmapService.forgetMap(id); notesChanged(); return { success: true }
        }
        catch (error) { return { success: false, error: String(error) } }
    })
    ipcMain.handle('mindmaps:set-source', async (_event, id: string, source: string) => {
        try {
            if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
            if (typeof source !== 'string' || source.length > 2000) throw new Error('来源无效')
            await mindmapLibrary.setMindmapSource(id, source)
            notesChanged()
            return { success: true }
        }
        catch (error) { return { success: false, error: String(error) } }
    })
    ipcMain.handle('mindmap-library:list', async (_event, vaultRoots?: string[]) => {
        try {
            // 只允许查询已授权的工作区库，未授权的静默过滤。
            const roots = Array.isArray(vaultRoots) ? vaultRoots.filter(root => typeof root === 'string' && isAuthorizedWorkspaceRoot(root)) : undefined
            return { success: true, data: await mindmapLibrary.listLibrary(roots) }
        } catch (error) { return { success: false, error: error instanceof Error ? error.message : '读取导图库失败' } }
    })
    ipcMain.handle('mindmap-library:resolve', async (_event, id: string) => {
        try {
            if (typeof id !== 'string' || !id) throw new Error('导图 id 无效')
            return { success: true, data: await mindmapLibrary.resolveMindmap(id) }
        } catch (error) { return { success: false, error: error instanceof Error ? error.message : '读取导图失败' } }
    })
    ipcMain.handle('mindmap-library:create', async (_event, target: 'global' | { vaultRoot: string } | undefined, seed?: { title?: string; source?: string; platform?: string; markdown?: string }) => {
        try {
            if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，旧笔记暂不可写')
            let root = 'global'
            if (target && typeof target === 'object' && typeof target.vaultRoot === 'string') {
                if (!isAuthorizedWorkspaceRoot(target.vaultRoot)) throw new Error('目标工作区未授权')
                root = target.vaultRoot
            }
            const entry = await mindmapLibrary.createMindmap(root, seed || {})
            notesChanged()
            return { success: true, data: entry }
        } catch (error) { return { success: false, error: error instanceof Error ? error.message : '创建导图失败' } }
    })
    ipcMain.handle('notes:source', async (_event, key: string) => {
        try {
            const snapshot = await legacyMigration.readOnlySnapshot()
            if (!snapshot) return { success: true, data: await noteManager.findSource(key) }
            return { success: true, data: snapshot.find(item => item.sourceKey === key) ?? null }
        }
        catch (error) { return { success: false, error: error instanceof Error ? error.message : '读取来源失败' } }
    })
    ipcMain.handle('notes:get', async (_event, id: string) => {
        try {
            const snapshot = await legacyMigration.readOnlySnapshot()
            if (!snapshot) return { success: true, data: await noteManager.get(id) }
            return { success: true, data: snapshot.find(item => item.id === id) ?? null }
        }
        catch (error) { return { success: false, error: error instanceof Error ? error.message : '读取笔记失败' } }
    })
    ipcMain.handle('notes:summaries', async (_event, query?: string) => {
        try {
            const snapshot = await legacyMigration.readOnlySnapshot()
            if (!snapshot) return { success: true, data: await noteManager.summaries(query) }
            const text = (query || '').trim().toLowerCase()
            const data = snapshot.filter(item => !item.workbench)
                .filter(item => !text || [item.title, item.platform, ...item.notes.flatMap(note => [note.quote, note.comment])].some(value => value.toLowerCase().includes(text)))
                .sort((a, b) => b.updatedAt - a.updatedAt)
                .map(item => ({ ...item, snapshot: '', mindmaps: item.mindmaps.map(map => ({ ...map, markdown: '' })) }))
            return { success: true, data }
        }
        catch (error) { return { success: false, error: error instanceof Error ? error.message : '读取笔记失败' } }
    })
    ipcMain.handle('notes:import', async (_event, values: unknown, overwrite = false) => {
        // 恢复备份后必须重新清扫：导入的旧备份会把导图重新写回 JSON 记录。
        try { await assertLegacyWritable(); const data = await noteManager.import(values, overwrite); await noteManager.sweepLegacyConversationMindmaps().catch(error => console.warn('[MindmapSweep] 导入后清扫失败:', error)); notesChanged(); return { success: true, data } }
        catch (error) { return { success: false, error: error instanceof Error ? error.message : '恢复笔记失败' } }
    })
    ipcMain.handle('notes:list', async () => {
        try {
            const snapshot = await legacyMigration.readOnlySnapshot()
            return { success: true, data: snapshot ?? await noteManager.list() }
        }
        catch (error) { return { success: false, error: String(error) } }
    })
    ipcMain.handle('notes:anchors-for-url', async (_event, url: string) => {
        try {
            const snapshot = await legacyMigration.readOnlySnapshot()
            if (!snapshot) return { success: true, data: await noteManager.anchorsForUrl(url) }
            const source = new URL(url)
            const data = snapshot.filter(item => {
                try { return new URL(item.url).origin === source.origin && noteConversationKey(item.url, item.title) === noteConversationKey(url, item.title) }
                catch { return false }
            }).flatMap(item => item.notes.map(note => ({ id: note.id, conversationId: item.id, quote: note.quote, anchor: note.anchor, comment: note.comment })))
            return { success: true, data }
        }
        catch (error) { return { success: false, error: String(error) } }
    })
    ipcMain.handle('notes:save', async (_event, draft: NoteDraft, comment: string) => {
        try { await assertLegacyWritable(); const data = await noteManager.save(draft, comment); BrowserWindow.getAllWindows().forEach(window => window.webContents.send('notes:changed')); return { success: true, data } }
        catch (error) { return { success: false, error: String(error) } }
    })
    ipcMain.handle('notes:update', async (_event, conversationId: string, noteId: string, comment: string) => {
        try { await assertLegacyWritable(conversationId); const data = await noteManager.updateNote(conversationId, noteId, comment); BrowserWindow.getAllWindows().forEach(window => window.webContents.send('notes:changed')); return { success: true, data } }
        catch (error) { return { success: false, error: String(error) } }
    })
    ipcMain.handle('notes:delete', async (_event, conversationId: string, noteId: string) => {
        try {
            await assertLegacyWritable(conversationId)
            const task = mindmapService.getTask()
            if (task?.conversationId === conversationId && !['done', 'error', 'cancelled'].includes(task.phase)) {
                const source = (await noteManager.list()).find(item => item.id === conversationId)
                if (source?.notes.length === 1 && !source.mindmaps.length) throw new Error('正在为该会话生成导图，请完成或取消后再删除最后一条批注')
            }
            await noteManager.deleteNote(conversationId, noteId); notesChanged(); return { success: true }
        }
        catch (error) { return { success: false, error: String(error) } }
    })
    ipcMain.handle('notes:export', async (event) => {
        try {
            const owner = BrowserWindow.fromWebContents(event.sender)
            if (!owner) return { success: false, error: '找不到当前窗口' }
            const result = await dialog.showSaveDialog(owner, {
                title: '导出笔记',
                defaultPath: 'multideck-notes.md',
                filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'JSON', extensions: ['json'] }]
            })
            if (result.canceled || !result.filePath) return { success: true, data: false }
            // 迁移期间导出也必须走只读快照，避免 list() 触发备份写入或合并视图。
            const snapshot = await legacyMigration.readOnlySnapshot()
            const conversations = snapshot ?? await noteManager.list()
            if (result.filePath.toLowerCase().endsWith('.json')) {
                // 备份保留工作台导图（含来源绑定），否则换机后无法恢复。
                await writeFile(result.filePath, JSON.stringify(conversations, null, 2), 'utf8')
            } else {
                // Markdown 导出面向阅读：工作台文档正文已在工作区文件里，跳过避免重复。
                const markdown = conversations.filter(item => !item.workbench).map(item => {
                    const snapshot = normalizeNoteTranscriptMarkdown(item.snapshot)
                    const annotations = item.notes.map((note, index) => `### 笔记 ${index + 1}\n\n> ${note.quote.replace(/\n/g, '\n> ')}\n\n${note.comment || ''}`).join('\n\n')
                    const mindmaps = item.mindmaps.map(map => `### ${map.title}\n\n${map.markdown}`).join('\n\n')
                    return `# ${item.title}\n\n来源：${item.platform} · ${item.url}\n\n${snapshot}\n\n---\n\n## 我的笔记\n\n${annotations}\n\n## 思维导图\n\n${mindmaps}`
                }).join('\n\n---\n\n')
                await writeFile(result.filePath, markdown, 'utf8')
            }
            return { success: true, data: true }
        } catch (error) { return { success: false, error: String(error) } }
    })

    ipcMain.handle('store-get', (_event, key: string) => {
        return store.get(key)
    })

    ipcMain.handle('store-set', (_event, key: string, value: unknown) => {
        if (key === 'history' || key === 'summaryHistory' || key === 'historyStorageVersion') throw new Error('历史数据请通过专用接口保存')
        store.set(key, value)
        // 工作台双 AI 侧栏开关持久化时，联动调整主窗口最小宽度；
        // 窗口调整失败不应让持久化失败，避免打断渲染层的开关流程。
        if (key === 'workbench_isAiSidebar2Open' && typeof value === 'boolean') {
            try {
                setMainWindowDualAiMinWidth(value)
            } catch (error) {
                console.error('[IPC] 调整主窗口最小宽度失败:', error)
            }
        }
    })
    ipcMain.handle('store-delete', (_event, key: string) => {
        if (key === 'history' || key === 'summaryHistory' || key === 'historyStorageVersion') throw new Error('历史数据请通过专用接口删除')
        store.delete(key)
    })
    const historyResult = async (operation: () => Promise<unknown>, changed = false): Promise<{ success: boolean; data?: unknown; error?: string }> => {
        try {
            const data = await operation()
            if (changed) BrowserWindow.getAllWindows().forEach(window => window.webContents.send('history:changed'))
            return { success: true, data }
        } catch (error) { return { success: false, error: error instanceof Error ? error.message : '历史操作失败' } }
    }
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

    ipcMain.handle('summary-prompts-bootstrap', async (_event, prompts: SummaryPromptFileItem[]) => {
        await bootstrapSummaryPrompts(Array.isArray(prompts) ? prompts : [])
    })

    ipcMain.handle('summary-prompts-list', async () => {
        return await listSummaryPrompts()
    })

    ipcMain.handle('summary-prompts-write', async (_event, prompt: SummaryPromptFileItem) => {
        await writeSummaryPrompt(prompt)
    })

    ipcMain.handle('summary-prompts-delete', async (_event, id: string) => {
        await deleteSummaryPrompt(id)
    })

    ipcMain.handle('summary-prompts-open-folder', async () => {
        await ensureSummaryPromptsDir()
        await shell.openPath(getSummaryPromptsDir())
    })

    const broadcastTaskSplit = (task: unknown): void => {
        BrowserWindow.getAllWindows().forEach(window => {
            try {
                if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('tasksplit:task-changed', task)
            } catch {
                console.warn('[TaskSplit] 窗口通知失败')
            }
        })
    }
    const taskSplitService = new TaskSplitService(task => broadcastTaskSplit(task))
    app.once('before-quit', () => taskSplitService.shutdown())
    const taskSplitOwners = new WeakSet<Electron.WebContents>()
    const trackTaskSplitOwner = (sender: Electron.WebContents): void => {
        if (taskSplitOwners.has(sender)) return
        taskSplitOwners.add(sender)
        sender.once('destroyed', () => taskSplitService.forgetOwner(sender.id))
    }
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

    // ---- 数据备份与跨机迁移（backup:*；替代旧 export-cache/import-cache）----
    const backupService = new BackupService(store, historyManager, noteManager)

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

    ipcMain.handle('save-image-from-url', async (event, imageUrl: string, defaultDir?: string) => {
        try {
            let defaultName = 'image'
            if (/^data:/i.test(imageUrl)) {
                const mimeMatch = imageUrl.match(/^data:image\/([a-z0-9.+-]+)(?:;|,)/i)
                const rawExt = mimeMatch?.[1]?.toLowerCase()
                const ext =
                    rawExt === 'jpeg'
                        ? 'jpg'
                        : rawExt === 'svg+xml'
                            ? 'svg'
                            : rawExt === 'x-icon' || rawExt === 'vnd.microsoft.icon'
                                ? 'ico'
                                : rawExt || 'png'
                defaultName = `image.${ext}`
            } else {
                try {
                    const u = new URL(imageUrl)
                    const base = basename(u.pathname) || ''
                    defaultName = base || defaultName
                } catch {
                    // URL 解析失败时使用默认文件名
                }
            }

            let defaultPath = defaultName
            if (typeof defaultDir === 'string' && defaultDir.trim()) {
                const candidateDir = defaultDir.trim()
                const isValidDir = await stat(candidateDir).then((s) => s.isDirectory()).catch(() => false)
                if (isValidDir) {
                    defaultPath = join(candidateDir, defaultName)
                }
            }

            const owner = BrowserWindow.fromWebContents(event.sender)
            const dialogOptions: Electron.SaveDialogOptions = {
                title: '图片另存为',
                defaultPath,
                filters: [
                    { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'] },
                    { name: '所有文件', extensions: ['*'] }
                ]
            }
            const result =
                owner && !owner.isDestroyed()
                    ? await dialog.showSaveDialog(owner, dialogOptions)
                    : await dialog.showSaveDialog(dialogOptions)
            if (result.canceled || !result.filePath) {
                return { success: false, error: '用户取消' }
            }
            const filePath = result.filePath

            if (/^data:/i.test(imageUrl)) {
                const commaIndex = imageUrl.indexOf(',')
                if (commaIndex === -1) return { success: false, error: '无效图片数据' }
                const header = imageUrl.slice(5, commaIndex)
                const payload = imageUrl.slice(commaIndex + 1)
                let content: Buffer
                if (/(?:^|;)base64(?:;|$)/i.test(header)) {
                    const normalized = payload.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
                    content = Buffer.from(normalized, 'base64')
                } else {
                    let decoded = payload
                    try {
                        decoded = decodeURIComponent(payload)
                    } catch {
                        // 保留原始文本
                    }
                    content = Buffer.from(decoded, 'utf8')
                }
                await writeFile(filePath, content)
                return { success: true, filePath }
            }

            // 工作台 HTML 预览内嵌图片走自定义协议，主进程不能 fetch，需要走白名单解析后复制本地文件
            if (imageUrl.startsWith(`${WORKBENCH_FILE_SCHEME}://`)) {
                const realPath = await resolveWorkbenchFileRequest(imageUrl)
                if (!realPath) {
                    return { success: false, error: '图片路径不在已授权工作区内' }
                }
                const { copyFile } = await import('fs/promises')
                await copyFile(realPath, filePath)
                return { success: true, filePath }
            }

            const response = await fetch(imageUrl)
            if (!response.ok) {
                return { success: false, error: `下载失败: ${response.status} ${response.statusText}` }
            }
            const arrayBuffer = await response.arrayBuffer()
            const buffer = Buffer.from(arrayBuffer)
            await writeFile(filePath, buffer)
            return { success: true, filePath }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    // 工作台 HTML 预览内嵌图片右键复制：copyImageAt 必须在主进程对 webContents 调用
    ipcMain.handle('workbench:copy-image-at', (event, x: number, y: number) => {
        try {
            if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
                return { success: false, error: '无效的坐标' }
            }
            const wc = event.sender
            if (!wc || wc.isDestroyed()) {
                return { success: false, error: '目标窗口已销毁' }
            }
            wc.copyImageAt(Math.round(x), Math.round(y))
            return { success: true }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    // 渲染层解码后的图片字节写剪贴板（用于 data: base64 / canvas 转码后的 PNG），不受 iframe 焦点或 CSP 限制
    ipcMain.handle('workbench:copy-image-buffer', (_event, data: ArrayBuffer | Uint8Array) => {
        try {
            let buf: Buffer
            if (data instanceof ArrayBuffer) {
                buf = Buffer.from(data)
            } else if (ArrayBuffer.isView(data)) {
                buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
            } else {
                return { success: false, error: '无效的图片数据' }
            }
            const img = nativeImage.createFromBuffer(buf)
            if (img.isEmpty()) {
                return { success: false, error: '无法解析图片数据' }
            }
            clipboard.writeImage(img)
            return { success: true }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    // HTML 预览内嵌 workbench-file:// 图片复制：主进程直接读取本地原图，SVG/WebP 等返回 dataUrl 交渲染层栅格化
    ipcMain.handle('workbench:copy-image-from-url', async (_event, imageUrl: string) => {
        try {
            if (typeof imageUrl !== 'string' || !imageUrl.startsWith(`${WORKBENCH_FILE_SCHEME}://`)) {
                return { success: false, error: '仅支持 workbench-file:// URL' }
            }
            const realPath = await resolveWorkbenchFileRequest(imageUrl)
            if (!realPath) {
                return { success: false, error: '图片路径不在已授权工作区内' }
            }
            const img = nativeImage.createFromPath(realPath)
            if (!img.isEmpty()) {
                clipboard.writeImage(img)
                return { success: true }
            }
            const ext = extname(realPath).toLowerCase()
            const mimeMap: Record<string, string> = {
                '.svg': 'image/svg+xml',
                '.webp': 'image/webp',
                '.gif': 'image/gif',
                '.bmp': 'image/bmp',
                '.ico': 'image/x-icon',
                '.avif': 'image/avif'
            }
            const mime = mimeMap[ext] || 'image/png'
            const bytes = await readFile(realPath)
            return {
                success: false,
                data: { dataUrl: `data:${mime};base64,${bytes.toString('base64')}` }
            }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    // 图片右键"发送到 AI 侧边栏"：workbench-file:// URL 只解析出真实路径，
    // 让渲染层直接按磁盘文件上传，不必经过临时目录复制。
    ipcMain.handle('workbench:resolve-file-url', async (_event, imageUrl: string) => {
        try {
            if (typeof imageUrl !== 'string' || !imageUrl.startsWith(`${WORKBENCH_FILE_SCHEME}://`)) {
                return { success: false, error: '仅支持 workbench-file:// URL' }
            }
            const realPath = await resolveWorkbenchFileRequest(imageUrl)
            if (!realPath) {
                return { success: false, error: '图片路径不在已授权工作区内' }
            }
            return { success: true, data: { filePath: realPath } }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    ipcMain.handle('image:download-all', async (_event, payload: {
      items: Array<{ modelId: string; wcId: number | null; images: Array<{ src: string; mime?: string }> }>
    }) => {
      try {
        if (!payload?.items?.length) {
          return { success: false, error: '无可下载的图片' }
        }
        const dirResult = await dialog.showOpenDialog({
          title: '选择图片保存目录',
          properties: ['openDirectory']
        })
        if (dirResult.canceled || !dirResult.filePaths?.length) {
          return { success: false, error: '用户取消' }
        }
        const dir = dirResult.filePaths[0]
        const now = new Date()
        const pad = (n: number) => String(n).padStart(2, '0')
        const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
        const { writeFile } = await import('fs/promises')
        const extByMime: Record<string, string> = {
          'image/png': 'png',
          'image/jpeg': 'jpg',
          'image/webp': 'webp',
          'image/gif': 'gif',
          'image/bmp': 'bmp'
        }
        const perModel: Array<{ modelId: string; saved: number; failed: number; errors: string[] }> = []
        for (const item of payload.items) {
          let saved = 0
          let failed = 0
          const errors: string[] = []
          for (let idx = 0; idx < item.images.length; idx++) {
            const img = item.images[idx]
            const mime = img.mime || 'image/png'
            const ext = extByMime[mime] || 'png'
            const fileName = `${item.modelId}-${ts}-${idx + 1}.${ext}`
            const filePath = join(dir, fileName)
            try {
              if (img.src.startsWith('data:')) {
                const match = img.src.match(/^data:.*?;base64,(.*)$/)
                if (!match) throw new Error('无效 data URL')
                await writeFile(filePath, Buffer.from(match[1], 'base64'))
              } else {
                const resp = await fetch(img.src)
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
                const buf = Buffer.from(await resp.arrayBuffer())
                await writeFile(filePath, buf)
              }
              saved++
            } catch (e) {
              failed++
              errors.push(`图 ${idx + 1}: ${String(e)}`)
            }
          }
          perModel.push({ modelId: item.modelId, saved, failed, errors })
        }
        return { success: true, data: { perModel } }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    })

    // 生图原生下载：拆成 prepare → wait 两步。
    // 必须先 prepare（建 ctx + 弹目录）→ 渲染层再注入点击 → 最后 wait 等回执。
    // 若合并成一步，ctx 尚未建立时点击已触发 will-download，会被当"非批量下载"放行弹系统框。
    ipcMain.handle('image:download-via-native:prepare', async (_event, payload: {
      items: Array<{ modelId: string; wcId: number | null; clicked: number }>
    }) => {
      try {
        if (!payload?.items?.length) {
          return { success: false, error: '无可下载的图片' }
        }
        const valid = payload.items.filter(it => it.wcId && it.clicked)
        if (!valid.length) {
          return { success: false, error: '无效的 WebContents ID 或未成功触发点击' }
        }
        const dirResult = await dialog.showOpenDialog({
          title: '选择图片保存目录',
          properties: ['openDirectory']
        })
        if (dirResult.canceled || !dirResult.filePaths?.length) {
          return { success: false, error: '用户取消' }
        }
        const dir = dirResult.filePaths[0]
        const now = new Date()
        const pad = (n: number) => String(n).padStart(2, '0')
        const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`

        for (const it of valid) {
          registerBatchDownload(it.wcId!, { modelId: it.modelId, dir, ts, expectedFromClick: it.clicked })
        }
        return { success: true, data: { dir, ts, wcIds: valid.map(it => it.wcId!) } }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle('image:download-via-native:wait', async (_event, payload: {
      wcIds: number[]
    }) => {
      try {
        const wcIds = payload?.wcIds?.filter(id => typeof id === 'number') ?? []
        if (!wcIds.length) {
          return { success: true, data: { perModel: [] } }
        }
        const perModel = await Promise.all(wcIds.map(wcId => awaitImageDownloadResult(wcId)))
        return { success: true, data: { perModel } }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle('open-browser-window', (_event, url: string) => {
        console.log('[Main] Request to open new window:', url)
        openBrowserWindowInternal(url)
    })

    ipcMain.handle('write-temp-markdown', async (_event, params: {
        content: string
        fileName?: string
    }) => {
        try {
            const tempDir = await mkdtemp(join(tmpdir(), 'multideck-uploads-'))
            const fileName = params.fileName || `multideck-summary-${Date.now()}.md`
            const filePath = join(tempDir, fileName)
            await writeFile(filePath, params.content, 'utf-8')
            return { success: true, filePath }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    ipcMain.handle('selection-toolbar:get', () => {
        return { success: true, data: getSelectionToolbarEnabled(store) }
    })

    ipcMain.handle('selection-permission:get', () => ({
        success: true,
        data: getAccessibilityPermissionStatus()
    }))

    ipcMain.handle('selection-permission:request', () => ({
        success: true,
        data: requestAccessibilityPermission()
    }))

    ipcMain.handle('selection-toolbar:set', (_event, enabled: boolean) => {
        return setSelectionToolbarEnabled(store, enabled)
    })

    ipcMain.on('toolbar:hide', () => {
        hideToolbarWindow()
    })

    ipcMain.on('toolbar:trigger-action', async (_event, payload: { action: 'quick' | 'summarize' | 'translate' | 'copy' | 'search' }) => {
        // 1. 先读缓存再隐藏（hideToolbarWindow 会清空缓存）。
        // 缓存即本次触发工具条的选区；外部新拖选会先经"点外部即隐藏"收起旧工具条再写入新缓存，故按钮点击时缓存总是新鲜。
        let text = getCachedSelectionText()
        hideToolbarWindow()

        // 兜底：缓存为空时现读一次（工具条通过 showInactive 弹出，此时外部选区仍保持焦点）
        if (!text || text.trim().length === 0) {
            const fresh = (await readPlatformSelection())?.text ?? ''
            if (fresh && fresh.trim().length > 0) {
                text = fresh
            }
        }
        if (!text || text.trim().length === 0) {
            console.warn('[Toolbar] No selected text on action click')
            return
        }

        // 2. copy/quick：把文本写入剪贴板（替代旧 Ctrl+C 的 keepClipboard=true）。
        //    summarize/translate/search：不触碰剪贴板（旧 keepClipboard=false 还原，新行为压根没动剪贴板，等价且更干净）。
        if (payload.action === 'copy' || payload.action === 'quick') {
            clipboard.writeText(text)
        }
        if (payload.action === 'copy') {
            return
        }

        const qw = getQuickWindow()
        if (!qw) return

        showAndFocusWindow(qw)

        setTimeout(() => {
            if (!qw.isDestroyed()) {
                qw.webContents.send('quick:inject-prompt', {
                    text,
                    action: payload.action
                })
            }
        }, 300)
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

    /**
     * automation:send-prompt
     * 高层接口：发送 prompt 并等待一段时间后自动收集结果
     * 适合 UI 层（如 appStore）在不关心底层会话创建细节时调用
     * 参数：platformId, prompt, collectDelayMs（可选，默认 5000ms）
     * 返回：{ success, data?: string, error? }
     */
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

    /**
     * automation:collect
     * 高层接口：仅收集指定平台的最新回复（automation:collect-result 的语义别名）
     * 适合 appStore 在分步轮询场景中调用
     */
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

    ipcMain.handle('cli:open-location', async (_event, target: 'cli' | 'skill') => {
        try {
            await openCliLocation(target)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:select-folder', async () => {
        try {
            const data = await workbenchSelectFolder(getMainWindow())
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:ensure-default', async () => {
        try {
            const data = await workbenchEnsureDefaultWorkspace(store)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:get-default-workspace', async () => {
        try { return { success: true, data: await workbenchGetDefaultWorkspaceInfo(store) } }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('workbench:get-settings', async (_event, payload: { workspaceRoot: string }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            return { success: true, data: await workbenchGetWorkspaceSettings(payload.workspaceRoot) }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('workbench:set-settings', async (_event, payload: { workspaceRoot: string; settings: { conversationDir: string } }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            if (legacyMigration.isActive()) {
                const summary = await legacyMigration.pendingSummary()
                if (rootKeyOf(payload.workspaceRoot) === rootKeyOf(summary.defaultWorkspacePath)) {
                    throw new Error('旧笔记迁移进行中，默认会话库的归档目录暂不可修改')
                }
            }
            return { success: true, data: await workbenchSetWorkspaceSettings(payload.workspaceRoot, payload.settings) }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('workbench:activate-workspace', async (_event, payload: { workspaceRoot: string }) => {
        try {
            // 服务层内部已改为"多根并存 + legacy owner 单一持有"语义：
            // 不再整体关闭上一个工作区，只释放 legacy owner 的旧引用；
            // noteManager 等工作区资源由注册池归零时统一回收，不再在此手动释放。
            const data = await workbenchActivateWorkspace(store, payload.workspaceRoot)
            return { success: true, data }
        }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('workbench:close-workspace', async (_event, payload: { workspaceRoot: string; generation: number }) => {
        try {
            const data = await workbenchCloseWorkspace(store, payload.workspaceRoot, payload.generation)
            return { success: true, data }
        }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    // 多工作区注册池 IPC：ownerId 由前端按 paneId 传入，缺省归入 legacy owner；
    // webContentsId 从 event.sender 取得，销毁时按它兜底清理。
    const resolveOwnerId = (value: unknown): string =>
        typeof value === 'string' && value.trim() ? value.trim() : LEGACY_WORKBENCH_OWNER

    ipcMain.handle('workbench:workspace-activate', async (event, payload: { workspaceRoot: string; ownerId?: string }) => {
        try {
            const ownerId = resolveOwnerId(payload?.ownerId)
            const result = await workbenchActivateWorkspaceOwner(payload?.workspaceRoot, ownerId, event.sender.id)
            return {
                success: true,
                data: {
                    workspaceRoot: result.workspaceRoot,
                    rootHash: workspaceRootHash(result.workspaceRoot),
                    owners: result.owners
                }
            }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('workbench:workspace-release', async (_event, payload: { workspaceRoot: string; ownerId?: string }) => {
        try {
            const ownerId = resolveOwnerId(payload?.ownerId)
            const result = workbenchReleaseWorkspaceOwner(payload?.workspaceRoot, ownerId)
            return { success: true, data: result }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    // 聚焦/活跃时间刷新：下载落盘按"最近活跃工作区"推断，面板聚焦时调用。
    ipcMain.handle('workbench:workspace-touch', (_event, payload: { workspaceRoot: string; ownerId?: string }) => {
        try {
            workbenchTouchWorkspaceOwner(payload?.workspaceRoot, payload?.ownerId ? resolveOwnerId(payload.ownerId) : undefined)
            return { success: true }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('workbench:workspace-list-active', () => {
        try {
            const data = workbenchListWorkspaceRegistrations().map((registration) => ({
                workspaceRoot: registration.root,
                rootHash: workspaceRootHash(registration.root),
                owners: [...registration.owners],
                lastActiveAt: registration.lastActiveAt
            }))
            return { success: true, data }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:list-document', async (_event, payload: { workspaceRoot: string; relativePath: string }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            return { success: true, data: (await listDocumentAnnotationsWithRecovery(payload)).annotations }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:list-workspace', async (_event, payload: { workspaceRoot: string }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            return { success: true, data: await listWorkspaceAnnotations(store, payload.workspaceRoot) }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:list-source', async (_event, payload: { sourceKey: string }) => {
        try {
            const workspace = await workbenchEnsureDefaultWorkspace(store)
            return { success: true, data: await listSourceAnnotations(workspace.path, payload.sourceKey) }
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err)
            // 默认库不可用时给出可操作错误，不回退当前仓库。
            return { success: false, error: /ENOENT|EACCES|EPERM|ENOTDIR/.test(message) ? 'CONVERSATION_LIBRARY_UNAVAILABLE' : message }
        }
    })

    ipcMain.handle('annotations:upsert-document', async (_event, payload: { workspaceRoot: string; relativePath: string; annotation: Annotation }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await upsertDocumentAnnotation(payload, payload.annotation)
            broadcastAnnotations({ scope: 'document', workspaceRoot: payload.workspaceRoot, relativePath: payload.relativePath })
            return { success: true, data }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:create-document', async (_event, payload: { workspaceRoot: string; relativePath: string; annotation: Annotation }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await createDocumentAnnotation(payload, payload.annotation)
            broadcastAnnotations({ scope: 'document', workspaceRoot: payload.workspaceRoot, relativePath: payload.relativePath })
            return { success: true, data }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:update-document-comment', async (_event, payload: {
        workspaceRoot: string
        relativePath: string
        id: string
        comment: string
        baseUpdatedAt: number
    }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await updateDocumentAnnotationComment(
                payload,
                payload.id,
                payload.comment,
                payload.baseUpdatedAt
            )
            broadcastAnnotations({ scope: 'document', workspaceRoot: payload.workspaceRoot, relativePath: payload.relativePath })
            return { success: true, data }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:reanchor-document', async (_event, payload: {
        workspaceRoot: string
        relativePath: string
        id: string
        quote: string
        anchor: AnnotationAnchor
        baseAnchorRevision: number
    }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await reanchorDocumentAnnotation(
                payload,
                payload.id,
                payload.quote,
                payload.anchor,
                payload.baseAnchorRevision
            )
            broadcastAnnotations({ scope: 'document', workspaceRoot: payload.workspaceRoot, relativePath: payload.relativePath })
            return { success: true, data }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:upsert-source', async (_event, payload: { sourceKey: string; source: AnnotationSource; annotation: Annotation }) => {
        try {
            const workspace = await workbenchEnsureDefaultWorkspace(store)
            const data = await upsertSourceAnnotation(workspace.path, payload.sourceKey, payload.source, payload.annotation)
            broadcastAnnotations({ scope: 'source', sourceKey: payload.sourceKey })
            return { success: true, data }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:update-source-comment', async (_event, payload: {
        sourceKey: string
        id: string
        comment: string
        baseUpdatedAt: number
    }) => {
        try {
            const workspace = await workbenchEnsureDefaultWorkspace(store)
            const data = await updateSourceAnnotationComment(
                workspace.path,
                payload.sourceKey,
                payload.id,
                payload.comment,
                payload.baseUpdatedAt
            )
            broadcastAnnotations({ scope: 'source', sourceKey: payload.sourceKey })
            return { success: true, data }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:delete-document', async (_event, payload: { workspaceRoot: string; relativePath: string; id: string }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            await deleteDocumentAnnotation(payload, payload.id)
            broadcastAnnotations({ scope: 'document', workspaceRoot: payload.workspaceRoot, relativePath: payload.relativePath })
            return { success: true }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:reconcile-document', async (_event, payload: {
        workspaceRoot: string
        relativePath: string
        resolutions: DocumentResolution[]
    }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await reconcileDocumentAnnotations(payload, payload.resolutions)
            if (data.applied.length) {
                broadcastAnnotations({
                    scope: 'document',
                    workspaceRoot: payload.workspaceRoot,
                    relativePath: payload.relativePath
                })
            }
            return { success: true, data }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:delete-source', async (_event, payload: { sourceKey: string; id: string }) => {
        try {
            const workspace = await workbenchEnsureDefaultWorkspace(store)
            await deleteSourceAnnotation(workspace.path, payload.sourceKey, payload.id)
            broadcastAnnotations({ scope: 'source', sourceKey: payload.sourceKey })
            return { success: true }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:capture-source', async (_event, payload: CaptureSourceInput) => {
        try {
            const data = await captureSourceAnnotation(store, payload)
            broadcastAnnotations({ scope: 'source', sourceKey: data.annotation.source?.key ?? '' })
            if (data.document) {
                broadcastAnnotations({
                    scope: 'document',
                    workspaceRoot: data.document.workspaceRoot,
                    relativePath: data.document.relativePath
                })
            }
            return { success: true, data }
        }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:ensure-document', async (_event, payload: EnsureDocumentInput) => {
        try {
            const data = await ensureDocumentForSource(store, payload)
            if (data.document) {
                broadcastAnnotations({
                    scope: 'document',
                    workspaceRoot: data.document.workspaceRoot,
                    relativePath: data.document.relativePath
                })
            }
            return { success: true, data }
        }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:capture-excerpt', async (_event, payload: CaptureExcerptInput) => {
        try {
            const data = await captureExcerptDocument(store, payload)
            if (data.document) {
                broadcastAnnotations({
                    scope: 'document',
                    workspaceRoot: data.document.workspaceRoot,
                    relativePath: data.document.relativePath
                })
            }
            return { success: true, data }
        }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('annotations:open-captured-document', async (_event, payload: CapturedDocumentRef) => {
        try {
            const relativePath = typeof payload?.relativePath === 'string' ? payload.relativePath : ''
            const invalid =
                !payload ||
                typeof payload.workspaceRoot !== 'string' ||
                !payload.workspaceRoot ||
                !relativePath ||
                relativePath.includes('\\') ||
                relativePath.includes(':') ||
                relativePath.startsWith('/') ||
                relativePath.split('/').some(seg => seg === '..' || seg === '')
            if (invalid) return { success: false, error: '文档定位信息无效' }
            const win = getMainWindow()
            if (!win || win.isDestroyed()) return { success: false, error: '主窗口不可用' }
            showAndFocusWindow(win)
            getQuickWindow()?.hide()
            win.webContents.send('annotations:open-captured-document', {
                workspaceRoot: payload.workspaceRoot,
                relativePath
            })
            return { success: true }
        }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    // ---- Diff Review（diffReview:*；基线旁路存储在 .multideck/diff-review/）----
    setDiffReviewEventEmitter((payload) => {
        BrowserWindow.getAllWindows().forEach(window => {
            try {
                if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
                    window.webContents.send('diffReview:changed', payload)
                }
            } catch {
                // 某个窗口关闭或通知失败不能阻断审阅状态持久化
            }
        })
    })

    ipcMain.handle('diffReview:getRecord', async (_event, payload: DiffReviewGetRecordRequest) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            return { success: true, data: await getReviewRecord(payload.workspaceRoot, payload.filePath) }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('diffReview:list', async (_event, payload: DiffReviewListRequest) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            return { success: true, data: await listReviewRecords(payload.workspaceRoot) }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('diffReview:rewriteBaseline', async (_event, payload: DiffReviewRewriteBaselineRequest) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            await rewriteBaseline(payload.workspaceRoot, payload.filePath, payload.newBaselineText)
            return { success: true }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('diffReview:deleteRecord', async (_event, payload: DiffReviewDeleteRecordRequest) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            await deleteReviewRecord(payload.workspaceRoot, payload.filePath)
            return { success: true }
        } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('notes:migration-pending', async () => {
        try { return { success: true, data: await legacyMigration.pendingSummary() } }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })
    ipcMain.handle('notes:retry-migration-record', async (_event, id: string) => {
        try { await legacyMigration.retryBlocked(id); notesChanged(); return { success: true } }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })
    ipcMain.handle('notes:migrate-legacy', async (_event, jobId?: string) => {
        try {
            const data = await legacyMigration.migrate(jobId)
            // 迁移会写旁路标注和导图：广播后工作台与原文回显立即刷新。
            if (data.migrated) notesChanged()
            return { success: true, data }
        }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })
    ipcMain.handle('notes:cancel-migration', async (_event, jobId: string) => {
        try { await legacyMigration.cancel(jobId); return { success: true, data: { status: 'paused' } } }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })
    ipcMain.handle('notes:resume-migration', async (_event, jobId: string) => {
        try { return { success: true, data: await legacyMigration.resume(jobId) } }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })
    ipcMain.handle('notes:abandon-migration', async (_event, jobId: string) => {
        try { await legacyMigration.abandon(jobId); return { success: true } }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })
    // 迁移前备份跨工作区分布：默认库、历史工作区与当前工作区一并统计。
    ipcMain.handle('notes:frontmatter-backups', async () => {
        try {
            const roots = workbenchListKnownWorkspaceRoots(store)
            return { success: true, data: await summarizeFrontmatterBackups(roots) }
        }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })
    ipcMain.handle('notes:clear-frontmatter-backups', async () => {
        try {
            if (legacyMigration.isActive()) throw new Error('旧笔记迁移进行中，暂不能清理备份')
            const roots = workbenchListKnownWorkspaceRoots(store)
            return { success: true, data: await clearFrontmatterBackups(roots) }
        }
        catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
    })

    ipcMain.handle('workbench:read-tree', async (_event, payload: string | { workspaceRoot: string }) => {
        try {
            const workspaceRoot = typeof payload === 'string' ? payload : payload?.workspaceRoot
            assertWorkspaceAccessible(workspaceRoot)
            const data = await workbenchReadTree(workspaceRoot)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:read-file', async (_event, payload: string | { workspaceRoot: string; relativePath: string }, relPath?: string) => {
        try {
            const workspaceRoot = typeof payload === 'string' ? payload : payload?.workspaceRoot
            const relativePath = typeof payload === 'string' ? relPath! : payload?.relativePath
            assertWorkspaceAccessible(workspaceRoot)
            const data = await workbenchReadFile(workspaceRoot, relativePath)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // PDF 按需分段：PDF.js 通过 PDFDataRangeTransport 拉取小段，避免完整字节常驻宿主堆。
    ipcMain.handle('workbench:read-pdf-range', async (_event, payload: { workspaceRoot: string; relativePath: string; start: number; end: number }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await workbenchReadPdfRange(
                payload.workspaceRoot,
                payload.relativePath,
                payload.start,
                payload.end
            )
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // Office 内嵌预览：整份字节走 IPC 二进制，跳过 base64 dataUrl 的字符串膨胀；
    // 10MB 上限与格式白名单在 service 内校验，渲染层解析完成后不把 buffer 放进全局 store。
    ipcMain.handle('workbench:read-office-bytes', async (_event, payload: { workspaceRoot: string; relativePath: string }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await workbenchReadOfficeBytes(payload.workspaceRoot, payload.relativePath)
            return { success: true, data }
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

    // genoffice 字体度量：系统字体的垂直度量与本地化别名，供渲染层 font-resolve 链路使用。
    // 度量结果缓存落在 userData/font-metrics（上游 configureMetricsCache 语义一致）。
    try {
        configureMetricsCache(join(app.getPath('userData'), 'font-metrics'))
    } catch {
        // 缓存目录不可写时退化为每次现场读取，不影响正确性
    }
    ipcMain.handle('genoffice:font-metrics', async (_event, family: string) => {
        try {
            if (typeof family !== 'string' || family.length === 0 || family.length > 256) {
                return { success: true, data: null }
            }
            const metrics = await familyVerticalMetrics(family)
            return { success: true, data: metrics ?? null }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('genoffice:font-aliases', async (_event, names: unknown) => {
        try {
            if (!Array.isArray(names)) return { success: true, data: {} }
            const out: Record<string, readonly string[]> = {}
            for (const raw of names.slice(0, 512)) {
                if (typeof raw !== 'string' || raw.length === 0 || raw.length > 256) continue
                const aliases = familyAliases(raw)
                if (aliases.length) out[raw] = aliases
            }
            return { success: true, data: out }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // genoffice 编辑器插图：原生文件拾取 + 字节回传（v1 恒嵌入，不支持 Link to File）
    ipcMain.handle('genoffice:pick-image', async (event) => {
        try {
            const win = BrowserWindow.fromWebContents(event.sender)
            const result = win
                ? await dialog.showOpenDialog(win, {
                      title: '插入图片',
                      properties: ['openFile'],
                      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif'] }],
                  })
                : await dialog.showOpenDialog({
                      title: '插入图片',
                      properties: ['openFile'],
                      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif'] }],
                  })
            if (result.canceled || result.filePaths.length === 0) return { success: true, data: null }
            const filePath = result.filePaths[0]
            const ext = extname(filePath).toLowerCase().replace('.', '')
            const mime = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : 'image/jpeg'
            const buf = await readFile(filePath)
            return {
                success: true,
                data: {
                    name: basename(filePath),
                    mime,
                    base64: buf.toString('base64'),
                    url: `file:///${filePath.replace(/\\/g, '/')}`,
                },
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // genoffice 编辑器系统能力桥（打印 / 导出 / 拾取 / 邮件合并 / 拼写）：
    // 授权模型为 per-webContents 内存集合，窗口销毁时经 'destroyed' 回收。

    // ---- 打印链 ----

    // 打印机列表：webContents.getPrintersAsync 映射 {name, displayName}
    ipcMain.handle('genoffice:printers', async (event) => {
        try {
            const printers = await event.sender.getPrintersAsync()
            return { success: true, data: printers.map((p) => ({ name: p.name, displayName: p.displayName || p.name })) }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 打印调用方 webContents 自身内容；零边距——docx 页面内边距即边距。
    // ok:false 无 error = 系统对话框取消（渲染层保持打印对话框打开），有 error = 真实失败。
    ipcMain.handle('genoffice:print', async (event, scale?: number, job?: GenOfficePrintJob, paper?: GenOfficePrintPaper) => {
        try {
            const printOpts: Electron.WebContentsPrintOptions = {
                margins: { marginType: 'none' },
                ...printScaleFactorOption(scale),
                ...printJobOptions(job),
                // 文档自身纸张：Chromium 默认 Letter，A4 印在 Letter 上会被裁成两页（上游 genoffice#2563）
                ...printPaperOption(paper),
            }
            // Windows 目标：上游 macOS 静默打印走 CUPS 的分支不需要，静默打印直接走 Chromium。
            const data = await new Promise<{ ok: boolean; error?: string }>((resolvePrint) => {
                event.sender.print(printOpts, (success, failureReason) => {
                    resolvePrint(printOutcome(success, failureReason, printOpts.silent === true))
                })
            })
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 单组页面的 PDF 字节（混合纸张导出按组分页打印；不落盘，渲染层拿去合成/导出图片）
    ipcMain.handle('genoffice:print-pdf-buffer', async (event, pageWidthTwips: number, pageHeightTwips: number, scale?: number, links?: unknown) => {
        try {
            // 渲染层页面几何直达 Chromium printToPDF：拒绝越界尺寸（0.1in..50in）与缩放（0.1..5）
            if (!validPrintGeometry(pageWidthTwips, pageHeightTwips, scale)) {
                return { success: true, data: { ok: false, error: 'invalid page size or scale' } }
            }
            const printed = await event.sender.printToPDF({
                printBackground: true,
                pageSize: {
                    width: pageWidthTwips / TWIPS_PER_INCH,
                    height: pageHeightTwips / TWIPS_PER_INCH,
                },
                margins: { top: 0, bottom: 0, left: 0, right: 0 },
                ...printScaleOption(scale),
            })
            const data = await genofficeWithInternalLinks(printed, links)
            return { success: true, data: { ok: true, base64: data.toString('base64') } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: true, data: { ok: false, error } }
        }
    })

    // 导出 PDF：保存对话框 + printToPDF + 内部链接重写 + 原子写盘。
    // outPath 仅限本渲染进程先前经对话框授权过的路径（图片导出管线的临时 pdf 也走这里）。
    ipcMain.handle('genoffice:export-pdf', async (event, defaultName: string, pageWidthTwips: number, pageHeightTwips: number, outPath?: string, scale?: number, links?: unknown) => {
        try {
            if (!validPrintGeometry(pageWidthTwips, pageHeightTwips, scale)) {
                return { success: true, data: { ok: false, error: 'invalid page size or scale' } }
            }
            const wcId = event.sender.id
            let filePath = typeof outPath === 'string' && outPath ? outPath : null
            if (filePath && !genofficeExportGrants.get(wcId)?.has(filePath)) {
                return { success: true, data: { ok: false, error: 'export target is not an authorized path' } }
            }
            if (!filePath) {
                const owner = genofficeDialogOwner(event)
                const options: Electron.SaveDialogOptions = {
                    title: '导出 PDF',
                    defaultPath: String(defaultName ?? '').replace(/\.docx$/i, '') + '.pdf',
                    filters: [{ name: 'PDF', extensions: ['pdf'] }],
                }
                const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
                if (result.canceled || !result.filePath) return { success: true, data: { ok: false, canceled: true } }
                filePath = result.filePath
                grantGenofficePath(genofficeExportGrants, wcId, filePath)
            }
            try {
                const printed = await event.sender.printToPDF({
                    printBackground: true,
                    pageSize: {
                        width: pageWidthTwips / TWIPS_PER_INCH,
                        height: pageHeightTwips / TWIPS_PER_INCH,
                    },
                    margins: { top: 0, bottom: 0, left: 0, right: 0 },
                    ...printScaleOption(scale),
                })
                const data = await genofficeWithInternalLinks(printed, links)
                await atomicWriteFile(filePath, data)
                // 图片导出管线的中间产物不弹资源管理器（take-export-pdf 会读走它）
                if (!genofficeImageExportTemps.get(wcId)?.has(filePath)) shell.showItemInFolder(filePath)
                return { success: true, data: { ok: true, path: filePath } }
            } catch (err: unknown) {
                // 路径已授权，渲染层可按原语义重试同一目标
                const error = err instanceof Error ? err.message : String(err)
                return { success: true, data: { ok: false, error, path: filePath } }
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 导出 HTML：保存对话框 + 原子写；图片恒嵌入，html 原样落盘。
    ipcMain.handle('genoffice:export-html', async (event, defaultName: string, html: string, outPath?: string) => {
        try {
            if (typeof html !== 'string' || !html) return { success: true, data: { ok: false, error: 'empty document' } }
            const wcId = event.sender.id
            let filePath = typeof outPath === 'string' && outPath ? outPath : null
            if (filePath && !genofficeExportGrants.get(wcId)?.has(filePath)) {
                return { success: true, data: { ok: false, error: 'export target is not an authorized path' } }
            }
            if (!filePath) {
                const owner = genofficeDialogOwner(event)
                const options: Electron.SaveDialogOptions = {
                    title: '导出 HTML',
                    defaultPath: String(defaultName ?? '').replace(/\.docx$/i, '') + '.html',
                    filters: [{ name: 'HTML', extensions: ['html'] }],
                }
                const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
                if (result.canceled || !result.filePath) return { success: true, data: { ok: false, canceled: true } }
                filePath = result.filePath
                grantGenofficePath(genofficeExportGrants, wcId, filePath)
            }
            try {
                await atomicWriteFile(filePath, Buffer.from(html, 'utf8'))
                shell.showItemInFolder(filePath)
                return { success: true, data: { ok: true, path: filePath } }
            } catch (err: unknown) {
                const error = err instanceof Error ? err.message : String(err)
                return { success: true, data: { ok: false, error, path: filePath } }
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 导出 Markdown：图片写进同名 .assets 目录（先写图片再写正文；正文里的
    // __genoffice_media__/ 引用前缀重写为 .assets 目录名）。
    // images 兼容两种形状：{name, base64}（任务约定）与 {name, src:dataUrl}（vendored 渲染层现状）。
    ipcMain.handle('genoffice:export-markdown', async (event, defaultName: string, markdown: string, images: unknown, outPath?: string) => {
        try {
            if (typeof markdown !== 'string' || !markdown) return { success: true, data: { ok: false, error: 'empty document' } }
            if (!Array.isArray(images)) return { success: true, data: { ok: false, error: 'bad image list' } }
            const wcId = event.sender.id
            let filePath = typeof outPath === 'string' && outPath ? outPath : null
            if (filePath && !genofficeExportGrants.get(wcId)?.has(filePath)) {
                return { success: true, data: { ok: false, error: 'export target is not an authorized path' } }
            }
            if (!filePath) {
                const owner = genofficeDialogOwner(event)
                const options: Electron.SaveDialogOptions = {
                    title: '导出 Markdown',
                    defaultPath: String(defaultName ?? '').replace(/\.docx$/i, '') + '.md',
                    filters: [{ name: 'Markdown', extensions: ['md'] }],
                }
                const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
                if (result.canceled || !result.filePath) return { success: true, data: { ok: false, canceled: true } }
                filePath = result.filePath
                grantGenofficePath(genofficeExportGrants, wcId, filePath)
            }
            try {
                // 图片落盘：脏文件名取 basename 并剥掉 Windows 非法字符；无法解码的跳过（引用悬空，计数上报）
                const stem = basename(filePath).replace(/\.md$/i, '')
                const assetsDirName = `${stem}.assets`
                const assetsDir = join(dirname(filePath), assetsDirName)
                let written = 0
                for (const raw of images as Array<Record<string, unknown>>) {
                    if (!raw || typeof raw !== 'object') continue
                    const rawName = typeof raw.name === 'string' ? raw.name : ''
                    const safeName = basename(rawName).replace(/[\\/:*?"<>|]/g, '_')
                    if (!/^image\d+\.\w+$/.test(safeName)) continue
                    let body: Buffer | null = null
                    if (typeof raw.base64 === 'string' && raw.base64) {
                        body = Buffer.from(raw.base64, 'base64')
                    } else if (typeof raw.src === 'string') {
                        const match = /^data:image\/[\w.+-]+;base64,(.*)$/s.exec(raw.src)
                        if (match) body = Buffer.from(match[1], 'base64')
                    }
                    if (!body || body.length === 0) continue
                    if (written === 0) await mkdir(assetsDir, { recursive: true })
                    await atomicWriteFile(join(assetsDir, safeName), body)
                    written++
                }
                // markdown 引用目的地先经 URL 转义：括号在 markdown 链接语义里必须转掉（上游同款处理）
                const mediaDirRef = encodeURIComponent(assetsDirName).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))
                await atomicWriteFile(
                    filePath,
                    Buffer.from(markdown.split('__genoffice_media__/').join(`${mediaDirRef}/`), 'utf8')
                )
                shell.showItemInFolder(filePath)
                return { success: true, data: { ok: true, path: filePath, imagesDropped: images.length - written } }
            } catch (err: unknown) {
                const error = err instanceof Error ? err.message : String(err)
                return { success: true, data: { ok: false, error, path: filePath } }
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // ---- 图片导出管线（页面导出为 PNG 序列）----

    // 选择导出目录并发放一次性临时 pdf 目标：目录入授权集合，临时 pdf 路径入授权+临时集合
    ipcMain.handle('genoffice:pick-export-images-target', async (event) => {
        try {
            const owner = genofficeDialogOwner(event)
            const options: Electron.OpenDialogOptions = {
                title: '选择导出目录',
                properties: ['openDirectory', 'createDirectory'],
            }
            const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
            const dir = result.canceled ? null : (result.filePaths[0] ?? null)
            if (!dir) return { success: true, data: null }
            const wcId = event.sender.id
            const pdfPath = join(tmpdir(), `multideck-genoffice-images-${randomUUID()}.pdf`)
            grantGenofficePath(genofficeExportGrants, wcId, pdfPath)
            grantGenofficePath(genofficeImageExportTemps, wcId, pdfPath)
            grantGenofficePath(genofficeImageExportDirs, wcId, dir)
            return { success: true, data: { dir, pdfPath } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 取走临时 pdf 字节：仅限本渲染进程发放过的临时路径，读后即删、授权即失效
    ipcMain.handle('genoffice:take-export-pdf', async (event, pdfPath: string) => {
        try {
            const temps = genofficeImageExportTemps.get(event.sender.id)
            if (typeof pdfPath !== 'string' || !temps?.has(pdfPath)) {
                return { success: true, data: { ok: false, error: 'not an image-export temp file' } }
            }
            temps.delete(pdfPath)
            try {
                const data = await readFile(pdfPath)
                return { success: true, data: { ok: true, base64: data.toString('base64') } }
            } catch (err: unknown) {
                const error = err instanceof Error ? err.message : String(err)
                return { success: true, data: { ok: false, error } }
            } finally {
                await rm(pdfPath, { force: true })
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 写一张导出 png：目录必须经 pick-export-images-target 授权，文件名限单段 .png
    ipcMain.handle('genoffice:write-export-image', async (event, dir: string, fileName: string, pngBase64: string) => {
        try {
            if (typeof dir !== 'string' || !genofficeImageExportDirs.get(event.sender.id)?.has(dir)) {
                return { success: true, data: { ok: false, error: 'export target is not an authorized folder' } }
            }
            if (
                typeof fileName !== 'string' ||
                fileName !== basename(fileName) ||
                !/^[^/\\]+\.png$/.test(fileName)
            ) {
                return { success: true, data: { ok: false, error: 'invalid image file name' } }
            }
            try {
                const filePath = join(dir, fileName)
                await atomicWriteFile(filePath, Buffer.from(String(pngBase64), 'base64'))
                return { success: true, data: { ok: true, path: filePath } }
            } catch (err: unknown) {
                const error = err instanceof Error ? err.message : String(err)
                return { success: true, data: { ok: false, error } }
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // ---- 文件拾取 / 写盘 ----

    // 拾取 docx/dotx 并回传字节（插入文件 / 自动标记 / 链接更新用）：读出的文件本身不进编辑器状态
    ipcMain.handle('genoffice:pick-docx', async (event) => {
        try {
            const owner = genofficeDialogOwner(event)
            const options: Electron.OpenDialogOptions = {
                title: '选择文档',
                filters: [{ name: 'Word 文档', extensions: ['docx', 'dotx'] }],
                properties: ['openFile'],
            }
            const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
            if (result.canceled || result.filePaths.length === 0) return { success: true, data: null }
            const filePath = result.filePaths[0]
            if (!/\.do[ct]x$/i.test(filePath)) return { success: true, data: null }
            if ((await stat(filePath)).size > GENOFFICE_MAX_OPEN_BYTES) return { success: true, data: null }
            const buf = await readFile(filePath)
            grantGenofficePath(genofficeReadGrants, event.sender.id, filePath)
            return { success: true, data: { path: filePath, name: basename(filePath), base64: buf.toString('base64') } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 拾取主题文件：thmx 直接读主题部件；docx/dotx 取其主文档的主题部件；xml 作为主题文本直读
    ipcMain.handle('genoffice:pick-theme', async (event) => {
        try {
            const owner = genofficeDialogOwner(event)
            const options: Electron.OpenDialogOptions = {
                title: '选择主题',
                defaultPath: await genofficeThemesDir(),
                filters: [
                    { name: 'Office 主题', extensions: ['thmx'] },
                    { name: 'Word 文档', extensions: ['docx', 'dotx'] },
                    { name: '主题 XML', extensions: ['xml'] },
                ],
                properties: ['openFile'],
            }
            const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
            if (result.canceled || result.filePaths.length === 0) return { success: true, data: null }
            const filePath = result.filePaths[0]
            if ((await stat(filePath)).size > GENOFFICE_MAX_OPEN_BYTES) return { success: true, data: null }
            const bytes = await readFile(filePath)
            let xml: string | null = null
            if (/\.xml$/i.test(filePath)) {
                xml = bytes.toString('utf8')
            } else if (/\.(thmx|docx|dotx)$/i.test(filePath)) {
                xml = await readThemeFileXml(bytes)
            }
            grantGenofficePath(genofficeReadGrants, event.sender.id, filePath)
            return { success: true, data: { name: basename(filePath), xml } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 保存主题：主题 XML 由 buildThmx 包装为 .thmx（zip 包），以文件名作为主题名（与 Word 一致）
    ipcMain.handle('genoffice:save-theme', async (event, defaultName: string, themeXml: string) => {
        try {
            const stem = basename(String(defaultName || '')).replace(/\.thmx$/i, '') || 'Theme'
            const owner = genofficeDialogOwner(event)
            const options: Electron.SaveDialogOptions = {
                title: '保存主题',
                defaultPath: join(await genofficeThemesDir(), `${stem}.thmx`),
                filters: [{ name: 'Office 主题', extensions: ['thmx'] }],
            }
            const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
            if (result.canceled || !result.filePath) return { success: true, data: { ok: false, canceled: true } }
            const filePath = /\.thmx$/i.test(result.filePath) ? result.filePath : `${result.filePath}.thmx`
            try {
                const name = basename(filePath).replace(/\.thmx$/i, '')
                await atomicWriteFile(filePath, Buffer.from(await buildThmx(String(themeXml), name)))
                return { success: true, data: { ok: true, path: filePath } }
            } catch (err: unknown) {
                const error = err instanceof Error ? err.message : String(err)
                return { success: true, data: { ok: false, error, path: filePath } }
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 拾取超链接目标文件：只回传地址（path/url/name），不读内容（上游 docs:pick-link-file 语义）
    ipcMain.handle('genoffice:pick-link-file', async (event) => {
        try {
            const owner = genofficeDialogOwner(event)
            const options: Electron.OpenDialogOptions = { properties: ['openFile'] }
            const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
            if (result.canceled || result.filePaths.length === 0) return { success: true, data: null }
            const filePath = result.filePaths[0]
            grantGenofficePath(genofficeReadGrants, event.sender.id, filePath)
            return {
                success: true,
                data: {
                    path: filePath,
                    name: basename(filePath),
                    url: pathToFileURL(filePath).href,
                },
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 读取任意已授权文件字节（链接字段刷新用）：路径必须在本渲染进程的 pick 授权集合内
    ipcMain.handle('genoffice:read-file-bytes', async (event, filePath: unknown) => {
        try {
            if (typeof filePath !== 'string' || !filePath) {
                return { success: true, data: { ok: false, reason: 'denied' } }
            }
            if (!genofficeReadGrants.get(event.sender.id)?.has(filePath)) {
                return { success: true, data: { ok: false, reason: 'denied' } }
            }
            try {
                const info = await stat(filePath).catch(() => null)
                if (!info) return { success: true, data: { ok: false, reason: 'missing' } }
                if (info.size > GENOFFICE_MAX_OPEN_BYTES) return { success: true, data: { ok: false, reason: 'tooLarge' } }
                const buf = await readFile(filePath)
                return { success: true, data: { ok: true, base64: buf.toString('base64') } }
            } catch {
                return { success: true, data: { ok: false, reason: 'failed' } }
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 图片另存为：编辑器图片恒为 data: URL；保存对话框 + 写盘。
    ipcMain.handle('genoffice:save-image-as', async (event, src: unknown) => {
        try {
            if (typeof src !== 'string' || !isSavableImageUrl(src) || !/^data:/i.test(src)) {
                return { success: true, data: { ok: false, error: 'unsupported image url' } }
            }
            const decoded = decodeDataUrl(src)
            if (!decoded) return { success: true, data: { ok: false, error: 'malformed or oversized data URL' } }
            const name = suggestImageFileName(src, decoded.mime)
            const ext = name.slice(name.lastIndexOf('.') + 1)
            const owner = genofficeDialogOwner(event)
            const options: Electron.SaveDialogOptions = {
                title: '图片另存为',
                defaultPath: name,
                filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
            }
            const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
            if (result.canceled || !result.filePath) return { success: true, data: { ok: false } }
            await atomicWriteFile(result.filePath, decoded.bytes)
            return { success: true, data: { ok: true, path: result.filePath } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // ---- 混合纸张导出：渲染层按纸张分组分页打印，主进程在这里合并分组 pdf 字节、
    // 加 GoTo 内部链接并原子写盘（上游 docs:save-merged-pdf 语义）----
    ipcMain.handle('genoffice:save-merged-pdf', async (event, defaultName: string, base64Parts: unknown, outPath?: string, links?: unknown) => {
        try {
            if (!Array.isArray(base64Parts) || base64Parts.length === 0 || base64Parts.some((p) => typeof p !== 'string')) {
                return { success: true, data: { ok: false, error: 'bad pdf parts' } }
            }
            const wcId = event.sender.id
            let filePath = typeof outPath === 'string' && outPath ? outPath : null
            if (filePath && !genofficeExportGrants.get(wcId)?.has(filePath)) {
                return { success: true, data: { ok: false, error: 'export target is not an authorized path' } }
            }
            if (!filePath) {
                const owner = genofficeDialogOwner(event)
                const options: Electron.SaveDialogOptions = {
                    title: '导出 PDF',
                    defaultPath: String(defaultName ?? '').replace(/\.docx$/i, '') + '.pdf',
                    filters: [{ name: 'PDF', extensions: ['pdf'] }],
                }
                const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
                if (result.canceled || !result.filePath) return { success: true, data: { ok: false, canceled: true } }
                filePath = result.filePath
                grantGenofficePath(genofficeExportGrants, wcId, filePath)
            }
            try {
                const { PDFDocument } = await import('pdf-lib')
                const merged = await PDFDocument.create()
                for (const base64 of base64Parts as string[]) {
                    const part = await PDFDocument.load(Buffer.from(base64, 'base64'))
                    const pages = await merged.copyPages(part, part.getPageIndices())
                    for (const page of pages) merged.addPage(page)
                }
                if (Array.isArray(links) && links.length > 0) addPdfInternalLinks(merged, links)
                await atomicWriteFile(filePath, Buffer.from(await merged.save()))
                if (!genofficeImageExportTemps.get(wcId)?.has(filePath)) shell.showItemInFolder(filePath)
                return { success: true, data: { ok: true, path: filePath } }
            } catch (err: unknown) {
                const error = err instanceof Error ? err.message : String(err)
                return { success: true, data: { ok: false, error, path: filePath } }
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // ---- 复制嵌入图片到剪贴板：image + html 双格式（外部应用拿真位图，跨文档粘贴拿 <img>）。
    // html 携带显示尺寸与 data-image-meta（尺寸/对齐），in-app 粘贴按 meta 还原而非回退位图像素。
    // 非 data:image 输入直接拒绝。
    ipcMain.handle('genoffice:copy-image-to-clipboard', async (_event, dataUrl: unknown, meta: unknown) => {
        try {
            // 渲染层位图：base64 解码 + 栅格化前先校验（巨大 data URL 会 OOM 主进程）
            if (!validCopyImageDataUrl(dataUrl) || !dataUrl.startsWith('data:image/')) {
                return { success: true, data: false }
            }
            const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')
            // createFromBuffer 而非 createFromDataURL——后者在此 Electron 版本对合法 PNG 返回空图
            const image = nativeImage.createFromBuffer(bytes)
            if (image.isEmpty()) return { success: true, data: false }
            let width = image.getSize().width
            let height = image.getSize().height
            let metaAttr = ''
            if (typeof meta === 'string' && meta.length <= 2048) {
                const parsed = copyImageDisplaySize(meta)
                if (parsed.width !== undefined) width = parsed.width
                if (parsed.height !== undefined) height = parsed.height
                const escaped = meta.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
                metaAttr = ` data-image-meta="${escaped}"`
            }
            clipboard.write({
                image,
                html: `<img src="${dataUrl}" width="${width}" height="${height}"${metaAttr}>`,
            })
            return { success: true, data: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // ---- 主题库（userData/Themes，与 Word 的主题目录同款陈列语义）----

    const genofficeThemesDir = async (): Promise<string> => {
        const dir = join(app.getPath('userData'), 'Themes')
        await mkdir(dir, { recursive: true })
        return dir
    }
    const GENOFFICE_THEME_FILE = /\.thmx$/i

    ipcMain.handle('genoffice:list-themes', async () => {
        try {
            const dir = await genofficeThemesDir()
            const names = (await readdir(dir))
                .filter((name) => GENOFFICE_THEME_FILE.test(name) && !name.startsWith('.') && !name.startsWith('~$'))
                .sort((a, b) => a.localeCompare(b))
                .slice(0, 200)
            const entries: Array<{ name: string; xml: string }> = []
            for (const name of names) {
                try {
                    const filePath = join(dir, name)
                    if ((await stat(filePath)).size > GENOFFICE_MAX_OPEN_BYTES) continue
                    const xml = await readThemeFileXml(await readFile(filePath))
                    if (xml !== null) entries.push({ name, xml })
                } catch {
                    // 单个坏主题文件不拖垮整个列表（上游同款静默跳过）
                }
            }
            return { success: true, data: entries }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('genoffice:delete-theme', async (_event, fileName: unknown) => {
        try {
            const name = String(fileName ?? '')
            if (name !== basename(name) || !GENOFFICE_THEME_FILE.test(name)) return { success: true, data: false }
            try {
                await unlink(join(await genofficeThemesDir(), name))
                return { success: true, data: true }
            } catch {
                return { success: true, data: false }
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // ---- 样式管理器（Styles Organizer）：另一方文档读全量、写回仅限拾取时授权的路径 ----

    ipcMain.handle('genoffice:organizer-open', async (event) => {
        try {
            const owner = genofficeDialogOwner(event)
            const options: Electron.OpenDialogOptions = {
                title: '打开文档',
                filters: [{ name: 'Word 文档', extensions: ['docx', 'dotx'] }],
                properties: ['openFile'],
            }
            const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
            if (result.canceled || result.filePaths.length === 0) return { success: true, data: null }
            const filePath = result.filePaths[0]
            if (!/\.do[ct]x$/i.test(filePath)) return { success: true, data: null }
            if ((await stat(filePath)).size > GENOFFICE_MAX_OPEN_BYTES) return { success: true, data: null }
            const bytes = await readFile(filePath)
            if (isEncryptedOoxml(bytes)) return { success: true, data: { needsPassword: true } }
            grantGenofficePath(genofficeOrganizerPaths, event.sender.id, filePath)
            return {
                success: true,
                data: { name: basename(filePath), path: filePath, base64: bytes.toString('base64') },
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('genoffice:organizer-save', async (event, filePath: unknown, data: unknown) => {
        try {
            if (typeof filePath !== 'string' || !genofficeOrganizerPaths.get(event.sender.id)?.has(filePath)) {
                return { success: true, data: { ok: false, error: 'the file was not opened in the Organizer' } }
            }
            if (!(data instanceof Uint8Array)) {
                return { success: true, data: { ok: false, error: 'bad document bytes' } }
            }
            const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data)
            if (!looksLikeZip(bytes)) return { success: true, data: { ok: false, error: 'not a document' } }
            await atomicWriteFile(filePath, bytes)
            return { success: true, data: { ok: true } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // ---- 拼写支持（Electron session 原生 spellchecker）----
    // Ignore All 语义同 Word 的会话级忽略：词挂进自定义词典，最后一个持有者释放时移除；
    // 崩溃孤儿词经 journal 文件在下次启动时清理。

    // 启动时清理上次崩溃遗留的孤儿忽略词
    readFile(GENOFFICE_SPELL_JOURNAL(), 'utf8')
        .then((text) => {
            const orphans = JSON.parse(text) as unknown
            if (!Array.isArray(orphans)) return
            let removed = 0
            for (const word of orphans) {
                if (typeof word !== 'string' || !word) continue
                electronSession.defaultSession.removeWordFromSpellCheckerDictionary(word)
                removed++
            }
            if (removed > 0) journalGenofficeIgnoredWords()
        })
        .catch(() => {})

    ipcMain.handle('genoffice:spell-ignore', (event, word: unknown) => {
        try {
            if (typeof word !== 'string' || !word.trim()) return { success: true, data: false }
            const w = word.trim()
            let holders = genofficeSpellIgnored.get(w)
            if (!holders) {
                holders = new Set()
                genofficeSpellIgnored.set(w, holders)
                journalGenofficeIgnoredWords()
            }
            holders.add(event.sender.id)
            return { success: true, data: event.sender.session.addWordToSpellCheckerDictionary(w) }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('genoffice:spell-reset-ignored', (event) => {
        try {
            releaseGenofficeSpellIgnores(event.sender.id)
            return { success: true, data: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('genoffice:spell-add-word', (event, word: unknown) => {
        try {
            if (typeof word !== 'string' || !word.trim()) return { success: true, data: false }
            const w = word.trim()
            // 永久加入用户词典：从忽略表移除（否则持有者释放时会把它又从词典里删掉）
            if (genofficeSpellIgnored.delete(w)) journalGenofficeIgnoredWords()
            return { success: true, data: event.sender.session.addWordToSpellCheckerDictionary(w) }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('genoffice:spell-languages', (event) => {
        try {
            const ses = event.sender.session
            return {
                success: true,
                data: {
                    active: ses.getSpellCheckerLanguages(),
                    available: ses.availableSpellCheckerLanguages,
                },
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('genoffice:spell-set-languages', (event, langs: unknown) => {
        try {
            const ses = event.sender.session
            const available = new Set(ses.availableSpellCheckerLanguages)
            const next = Array.isArray(langs)
                ? langs.filter((l): l is string => typeof l === 'string' && available.has(l))
                : []
            if (next.length) ses.setSpellCheckerLanguages(next)
            return {
                success: true,
                data: {
                    active: ses.getSpellCheckerLanguages(),
                    available: [...available],
                },
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // ---- 系统区域设置（纸张默认/连字符语言）----
    ipcMain.handle('genoffice:system-locale', () => {
        try {
            return { success: true, data: app.getSystemLocale() }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 链接源打开：Word 域链接（OLE/图片链接）指向的本地文件用系统默认应用打开，
    // 不可执行扩展名白名单外的文件只在资源管理器中定位。相对路径按文档所在目录解析
    //（与上游 linkSourcePath 语义一致）；只读打开/定位，不写、不执行。
    ipcMain.handle('genoffice:open-link-source', async (_event, payload: { source: string; workspaceRoot: string; relativePath: string }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const source = typeof payload?.source === 'string' ? payload.source : ''
            const relativePath = typeof payload?.relativePath === 'string' ? payload.relativePath : ''
            if (!source) return { success: true, data: false }
            const docPath = relativePath ? resolve(payload.workspaceRoot, relativePath) : null
            const filePath = linkSourcePath(source, docPath)
            if (!filePath || !existsSync(filePath)) return { success: true, data: false }
            if (isOpenableLinkSource(filePath)) {
                const opened = (await shell.openPath(filePath)) === ''
                return { success: true, data: opened }
            }
            shell.showItemInFolder(filePath)
            return { success: true, data: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // PPTX 高保真转换：本机 Office/WPS/LibreOffice 后台转 PDF，产物落在 userData 缓存目录，
    // 按 路径指纹 命中缓存；转换是秒级长任务，渲染层在内容预览之上静默等待完成。
    ipcMain.handle('workbench:convert-pptx', async (_event, payload: { workspaceRoot: string; relativePath: string }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await convertPptxDocument(payload.workspaceRoot, payload.relativePath)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 转换产物 PDF 的分段读取：路径合法性（必须在缓存目录内）在 service 内校验，
    // 不走工作区 assertWorkspaceAccessible——缓存不在工作区里。
    ipcMain.handle('workbench:read-pptx-pdf-range', async (_event, payload: { pdfPath: string; start: number; end: number }) => {
        try {
            const data = await readConvertedPdfRange(payload.pdfPath, payload.start, payload.end)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:write-file', async (_event, payload: string | { workspaceRoot: string; relativePath: string; content: string }, relPath?: string, text?: string) => {
        try {
            const workspaceRoot = typeof payload === 'string' ? payload : payload?.workspaceRoot
            const relativePath = typeof payload === 'string' ? relPath! : payload?.relativePath
            const content = typeof payload === 'string' ? text! : payload?.content
            assertWorkspaceAccessible(workspaceRoot)
            const data = await workbenchWriteFile(workspaceRoot, relativePath, content ?? '')
            // 保存后同步绑定指纹：外部改名判定要用最新的 size/mtime 与哈希。
            // 不广播 notes:changed：快照没变，没必要让导图面板跟着每次自动保存重载。
            await noteManager.refreshWorkbenchSource(workspaceRoot, relativePath, content ?? '', data)
                .catch(error => console.warn('[Workbench] 导图指纹更新失败:', error))
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:save-text-as', async (event, payload: { workspaceRoot: string; defaultFileName: string; content: string; title?: string; extensions?: string[] }) => {
        try {
            const owner = BrowserWindow.fromWebContents(event.sender)
            if (!owner) return { success: false, error: '找不到当前窗口' }
            assertWorkspaceAccessible(payload.workspaceRoot)
            const result = await dialog.showSaveDialog(owner, {
                title: payload.title ?? '另存为',
                defaultPath: join(payload.workspaceRoot, payload.defaultFileName),
                filters: [
                    {
                        name: 'Markdown',
                        extensions: payload.extensions?.length ? payload.extensions : ['md']
                    }
                ]
            })
            if (result.canceled || !result.filePath) return { success: true, data: false }
            await writeFile(result.filePath, payload.content, 'utf8')
            return { success: true, data: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 多 AI/总结页 webview 的「存为新文档」：把一条 AI 回复落到用户选中的工作区根目录。
    // 安全模型与跨工作区移动一致：目标必须属于用户已知工作区（默认库/历史工作区），
    // 校验后登记授权再写盘，不要求它是当前激活工作区——MainPage 场景下工作台可能从未打开。
    ipcMain.handle('workbench:save-reply-document', async (_event, payload: {
        targetWorkspaceRoot: string
        title?: string
        replyMd: string
        platform?: string
        conversationUrl?: string
    }) => {
        try {
            const targetRoot = typeof payload?.targetWorkspaceRoot === 'string' ? payload.targetWorkspaceRoot.trim() : ''
            if (!targetRoot) return { success: false, error: '未选择目标工作区' }
            const replyMd = typeof payload?.replyMd === 'string' ? payload.replyMd.trim() : ''
            if (!replyMd) return { success: false, error: '回复内容为空' }

            const targetAllowed = await workbenchIsKnownWorkspaceRoot(store, targetRoot)
            if (!targetAllowed) return { success: false, error: '目标工作区不在已知列表中' }
            authorizeWorkspaceRoot(targetRoot)

            const content = `${buildReplyExcerptFrontmatter({
                url: payload.conversationUrl,
                platform: payload.platform
            })}${replyMd}\n`

            // 文件名规则与工作台 saveReplyAsNewMarkdown 一致：
            // 对话标题清洗为主名，重名由 allocateFreeName 追加序号；无标题回退时间戳。
            const rawTitle = typeof payload.title === 'string' ? payload.title.trim() : ''
            let base = rawTitle.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim()
            if (!base) {
                const now = new Date()
                const pad = (value: number): string => String(value).padStart(2, '0')
                const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
                base = `ai-reply-${stamp}`
            }
            if (base.length > 60) base = base.slice(0, 60)

            const fileName = await workbenchAllocateFreeName(targetRoot, `${base}.md`)
            const data = await workbenchWriteFile(targetRoot, fileName, content)
            await noteManager.refreshWorkbenchSource(targetRoot, fileName, content, data)
                .catch(error => console.warn('[Workbench] 回复存文档指纹更新失败:', error))
            return { success: true, data: { fileName } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 已知工作区列表（默认库 + 历史工作区），供「存到新文档」的目标选择菜单使用。
    // 渲染层的 workbenchStore 只在进入过工作台后才有 recentWorkspaces，主窗口需要独立来源。
    ipcMain.handle('workbench:list-workspace-roots', async () => {
        try {
            const roots = workbenchListKnownWorkspaceRoots(store)
            return {
                success: true,
                data: {
                    roots,
                    defaultRoot: workbenchPeekDefaultWorkspacePath(store),
                    activeRoot: workbenchGetActiveWorkspaceRoot()
                }
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // ── 浏览器面板 webclip 通道族（自由模式 web 面板「发送到 AI / 保存笔记」） ──
    //
    // webclip:capture 抓取当前网页正文（与 web_fetch 同一引擎 webClipCapture），
    // 组成「网址 + 标题 + 正文」的 TXT 并落盘 agentDir/web-fetch/（webfetch 结果文件夹），
    // 返回正文内容、元信息与 TXT 路径。发送到 AI/agent 走该路径；保存笔记不依赖 TXT，
    // 用返回的 markdown 现场组 frontmatter 文档。
    ipcMain.handle('webclip:capture', async (_event, payload: { url: string }) => {
        try {
            const url = typeof payload?.url === 'string' ? payload.url.trim() : ''
            if (!/^https?:\/\//i.test(url)) return { success: false, error: '仅支持 http/https 页面' }
            // 用户主动抓取（面板「发送到 AI / 保存笔记」）豁免 SSRF 私网阻断——
            // 抓取内网 wiki/内部系统是合法用例，且内容去向由用户自己决定；
            // Agent 自主发起的 web_fetch 仍走默认阻断。
            const captured = await captureWebPage(url, { allowPrivateNetwork: true })
            if (captured.kind !== 'ok') return { success: false, error: captured.error }

            const fetchedAt = new Date().toISOString()
            const headerLines = [
                `网址: ${captured.finalUrl}`,
                captured.title ? `标题: ${captured.title}` : '',
                `抓取时间: ${fetchedAt}`
            ].filter((line) => line !== '')
            const txtContent = headerLines.join('\n') + '\n\n' + captured.markdown + '\n'

            // TXT 落到 webfetch 结果落盘文件夹（agentDir/web-fetch，与 web_fetch 存档同目录）。
            // 命名沿用存档习惯：时间戳-URL slug-短哈希，扩展名按用户契约定为 .txt。
            const archiveDir = join(dirname(store.path), 'agent', 'web-fetch')
            await mkdir(archiveDir, { recursive: true })
            const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
            const txtPath = join(archiveDir, `${stamp}-${slugifyUrl(captured.finalUrl)}-${sha1Short(captured.finalUrl)}.txt`)
            await writeFile(txtPath, txtContent, 'utf-8')

            return {
                success: true,
                data: {
                    finalUrl: captured.finalUrl,
                    title: captured.title,
                    markdown: captured.markdown,
                    warnings: captured.warnings,
                    totalChars: captured.totalChars,
                    txtPath,
                    txtContent,
                    fileName: basename(txtPath)
                }
            }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // webclip:save-note：把抓取的 markdown 正文作为笔记写进指定工作区（可指定子文件夹）。
    // 安全模型与 workbench:save-reply-document 一致：目标必须属于用户已知工作区，
    // 校验后登记授权再写盘，不要求它是当前激活工作区。
    ipcMain.handle('webclip:save-note', async (_event, payload: {
        targetWorkspaceRoot: string
        folder?: string
        title?: string
        markdown: string
        sourceUrl?: string
    }) => {
        try {
            const targetRoot = typeof payload?.targetWorkspaceRoot === 'string' ? payload.targetWorkspaceRoot.trim() : ''
            if (!targetRoot) return { success: false, error: '未选择目标工作区' }
            const markdown = typeof payload?.markdown === 'string' ? payload.markdown.trim() : ''
            if (!markdown) return { success: false, error: '正文内容为空' }
            // 子文件夹只允许相对路径（空串=工作区根），assertSafePath 会兜底绝对路径/逃逸
            const folder = typeof payload?.folder === 'string'
                ? payload.folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
                : ''

            const targetAllowed = await workbenchIsKnownWorkspaceRoot(store, targetRoot)
            if (!targetAllowed) return { success: false, error: '目标不是已知工作区' }
            authorizeWorkspaceRoot(targetRoot)

            const title = typeof payload?.title === 'string' ? payload.title.trim() : ''
            // 笔记是「整页网页摘录」：参照整段回复摘录契约，frontmatter 只留来源属性
            // （不写 source_kind），正文 H1 用页面标题，回退最终 URL。
            const heading = title || payload.sourceUrl || '网页笔记'
            const content = `${buildReplyExcerptFrontmatter({
                url: payload.sourceUrl
            })}# ${heading}\n\n${markdown}\n`

            let base = title.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim()
            if (!base) {
                const now = new Date()
                const pad = (value: number): string => String(value).padStart(2, '0')
                const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
                base = `web-note-${stamp}`
            }
            if (base.length > 60) base = base.slice(0, 60)

            // 笔记索引（noteManager.workbench.relativePath）全库统一 POSIX 分隔符，
            // 这里不能用 join 拼相对路径（Windows 会产出反斜杠，记录匹配失配）。
            // 磁盘层 targetDir 才转系统分隔符。
            const targetDir = folder ? join(targetRoot, ...folder.split('/')) : targetRoot
            await mkdir(targetDir, { recursive: true })
            const fileName = await workbenchAllocateFreeName(targetDir, `${base}.md`)
            const relativePath = folder ? `${folder}/${fileName}` : fileName
            const data = await workbenchWriteFile(targetRoot, relativePath, content)
            await noteManager.refreshWorkbenchSource(targetRoot, relativePath, content, data)
                .catch(error => console.warn('[WebClip] 笔记指纹更新失败:', error))
            return { success: true, data: { fileName, relativePath } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // webclip:list-folders：列出目标工作区的文件夹树（扁平化 {path, depth}），
    // 供保存笔记的子文件夹选择菜单使用。与 save-note 同一授权模型：
    // 用户已知工作区在读文件夹清单时登记授权（选文件夹已是明确的落盘意图）。
    ipcMain.handle('webclip:list-folders', async (_event, payload: { targetWorkspaceRoot: string }) => {
        try {
            const targetRoot = typeof payload?.targetWorkspaceRoot === 'string' ? payload.targetWorkspaceRoot.trim() : ''
            if (!targetRoot) return { success: false, error: '未选择目标工作区' }
            const targetAllowed = await workbenchIsKnownWorkspaceRoot(store, targetRoot)
            if (!targetAllowed) return { success: false, error: '目标不是已知工作区' }
            authorizeWorkspaceRoot(targetRoot)
            const tree = await workbenchReadTree(targetRoot)
            const folders: Array<{ path: string; depth: number; name: string }> = []
            const walk = (nodes: typeof tree, prefix: string, depth: number): void => {
                for (const node of nodes) {
                    if (!node.isDirectory) continue
                    const rel = prefix ? `${prefix}/${node.name}` : node.name
                    folders.push({ path: rel, depth, name: node.name })
                    if (Array.isArray(node.children) && node.children.length) {
                        walk(node.children, rel, depth + 1)
                    }
                }
            }
            walk(tree, '', 0)
            return { success: true, data: folders }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:create-node', async (_event, payload: string | { workspaceRoot: string; relativePath: string; type: WorkbenchNodeType }, relPath?: string, nodeType?: WorkbenchNodeType) => {
        try {
            const workspaceRoot = typeof payload === 'string' ? payload : payload?.workspaceRoot
            const relativePath = typeof payload === 'string' ? relPath! : payload?.relativePath
            const type = (typeof payload === 'string' ? nodeType : payload?.type) ?? 'file'
            assertWorkspaceAccessible(workspaceRoot)
            const data = await workbenchCreateNode(workspaceRoot, relativePath, type)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:rename-node', async (_event, payload: string | { workspaceRoot: string; oldRelativePath: string; newRelativePath: string }, oldPath?: string, newPath?: string) => {
        try {
            const workspaceRoot = typeof payload === 'string' ? payload : payload?.workspaceRoot
            const oldRelativePath = typeof payload === 'string' ? oldPath! : payload?.oldRelativePath
            const newRelativePath = typeof payload === 'string' ? newPath! : payload?.newRelativePath
            assertWorkspaceAccessible(workspaceRoot)
            await workbenchRenameNode(workspaceRoot, oldRelativePath, newRelativePath)
            await rekeyDocumentAnnotations(workspaceRoot, oldRelativePath, newRelativePath)
                .catch(error => console.warn('[Annotations] 文档改名迁移失败:', error))
            // 文件已落盘再改绑定；失败只影响导图跟随，不回滚用户的重命名。
            let mindmapRenames: Array<{ from: string; to: string }> = []
            await noteManager.rekeyWorkbenchSource(workspaceRoot, oldRelativePath, newRelativePath)
                .then(result => {
                    mindmapRenames = result.mindmapRenames
                    if (result.moved || mindmapRenames.length) notesChanged()
                })
                .catch(error => console.warn('[Workbench] 导图绑定迁移失败:', error))
            return { success: true, data: { mindmapRenames } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:delete-node', async (_event, payload: string | { workspaceRoot: string; relativePath: string }, relPath?: string) => {
        try {
            const workspaceRoot = typeof payload === 'string' ? payload : payload?.workspaceRoot
            const relativePath = typeof payload === 'string' ? relPath! : payload?.relativePath
            assertWorkspaceAccessible(workspaceRoot)
            await workbenchDeleteNode(workspaceRoot, relativePath)
            await removeDocumentAnnotations(workspaceRoot, relativePath)
                .catch(error => console.warn('[Annotations] 文档标注清理失败:', error))
            // 文件移入回收站后才删导图；删除失败时记录保持原样。
            await noteManager.purgeWorkbenchSource(workspaceRoot, [relativePath]).then(count => { if (count) notesChanged() })
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:search', async (_event, payload: string | { workspaceRoot: string; query: string }, q?: string) => {
        try {
            const workspaceRoot = typeof payload === 'string' ? payload : payload?.workspaceRoot
            const query = typeof payload === 'string' ? q! : payload?.query
            assertWorkspaceAccessible(workspaceRoot)
            const data = await workbenchSearch(workspaceRoot, query ?? '')
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:get-workspace-tags', async (_event, payload: string | { workspaceRoot: string }) => {
        try {
            const workspaceRoot = typeof payload === 'string' ? payload : payload?.workspaceRoot
            assertWorkspaceAccessible(workspaceRoot)
            const data = await workbenchGetWorkspaceTags(workspaceRoot)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:extract-file-tags', async (_event, payload: { workspaceRoot: string; relativePath: string; content?: string }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await workbenchExtractFileTags(payload.workspaceRoot, payload.relativePath, payload.content)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:get-workspace-links', async (_event, payload: string | { workspaceRoot: string }) => {
        try {
            const workspaceRoot = typeof payload === 'string' ? payload : payload?.workspaceRoot
            assertWorkspaceAccessible(workspaceRoot)
            const data = await workbenchGetWorkspaceLinks(workspaceRoot)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:extract-file-links', async (_event, payload: { workspaceRoot: string; relativePath: string; content?: string }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await workbenchExtractFileLinks(payload.workspaceRoot, payload.relativePath, payload.content)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:reveal-file', async (_event, payload: string | { workspaceRoot: string; relativePath: string }, relPath?: string) => {
        try {
            const workspaceRoot = typeof payload === 'string' ? payload : payload?.workspaceRoot
            const relativePath = typeof payload === 'string' ? relPath! : payload?.relativePath
            await workbenchRevealFile(workspaceRoot, relativePath)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:open-in-system', async (_event, payload: string | { workspaceRoot: string; relativePath: string }, relPath?: string) => {
        try {
            const workspaceRoot = typeof payload === 'string' ? payload : payload?.workspaceRoot
            const relativePath = typeof payload === 'string' ? relPath! : payload?.relativePath
            await workbenchOpenFileInSystem(workspaceRoot, relativePath)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:copy-to-clipboard', async (_event, payload: { workspaceRoot: string; relativePaths: string[]; move?: boolean }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await workbenchCopyNodesToClipboard(payload.workspaceRoot, payload.relativePaths, { move: payload.move === true })
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:read-clipboard-file-drop', async () => {
        try {
            const data = await workbenchReadClipboardFileDrop()
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 剪切粘贴完成后清空剪贴板剪切态：仅在文件列表与预期一致时清，避免误清用户新复制的内容
    ipcMain.handle('workbench:clear-clipboard-file-drop', async (_event, payload: { expectedAbsPaths?: string[] }) => {
        try {
            await workbenchClearClipboardFileDropIfMatches(Array.isArray(payload?.expectedAbsPaths) ? payload.expectedAbsPaths : [])
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 剪切粘贴外部文件：movePairs 对应工作区内的 rename，迁移导图绑定与标注旁路。
    // 文件已落盘再改绑定；旁路迁移失败不回滚移动，避免用户文件状态不一致。
    ipcMain.handle('workbench:move-external-paths', async (_event, payload: { workspaceRoot: string; targetDirRelative: string; sourceAbsolutePaths: string[] }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await workbenchMoveExternalPaths(payload.workspaceRoot, payload.targetDirRelative, payload.sourceAbsolutePaths)
            if (data.movePairs.length) {
                for (const pair of data.movePairs) {
                    await rekeyDocumentAnnotations(payload.workspaceRoot, pair.source, pair.target)
                        .catch(error => console.warn('[Annotations] 剪切迁移标注失败:', error))
                    await noteManager.rekeyWorkbenchSource(payload.workspaceRoot, pair.source, pair.target)
                        .then(result => { if (result.moved || result.mindmapRenames.length) notesChanged() })
                        .catch(error => console.warn('[Workbench] 剪切迁移导图绑定失败:', error))
                }
            }
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:save-image', async (_event, payload: { workspaceRoot: string; documentRelativePath: string; dataUrl?: string; base64?: string; sourceUrl?: string; fileName?: string }) => {
        try {
            const data = await workbenchSaveImage(payload.workspaceRoot, payload.documentRelativePath, {
                dataUrl: payload.dataUrl,
                base64: payload.base64,
                sourceUrl: payload.sourceUrl,
                fileName: payload.fileName
            })
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:import-image-file', async (_event, payload: { workspaceRoot: string; documentRelativePath: string; sourceAbsolutePath: string }) => {
        try {
            const data = await workbenchImportImageFile(payload.workspaceRoot, payload.documentRelativePath, payload.sourceAbsolutePath)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:find-unreferenced-images', async (_event, payload: { workspaceRoot: string; documentRelativePath: string }) => {
        try {
            const data = await workbenchFindUnreferencedImages(payload.workspaceRoot, payload.documentRelativePath)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:find-workspace-unreferenced-images', async (_event, payload: { workspaceRoot: string }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await workbenchFindWorkspaceUnreferencedImages(payload.workspaceRoot)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:delete-nodes', async (_event, payload: { workspaceRoot: string; relativePaths: string[] }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await workbenchDeleteNodes(payload.workspaceRoot, payload.relativePaths)
            // 只清理真正删除成功的节点，失败项保留绑定，等下次重试。
            if (data.deleted.length) {
                // 删除目录时只清理目录本身，子文档旁路保留一个版本，便于恢复后找回。
                await Promise.all(data.deleted.map(relativePath =>
                    removeDocumentAnnotations(payload.workspaceRoot, relativePath)
                        .catch(error => console.warn('[Annotations] 批量删除标注失败:', error))
                ))
                await noteManager.purgeWorkbenchSource(payload.workspaceRoot, data.deleted)
                    .then(count => { if (count) notesChanged() })
            }
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:import-external-paths', async (_event, payload: { workspaceRoot: string; targetDirRelative: string; sourceAbsolutePaths: string[] }) => {
        try {
            const data = await workbenchImportExternalPaths(payload.workspaceRoot, payload.targetDirRelative, payload.sourceAbsolutePaths)
            // 副本是独立记录：源文档的导图整组克隆到新路径，两边之后互不影响。
            if (data.pairs.length) {
                let cloned = 0
                for (const pair of data.pairs) {
                    try {
                        cloned += await noteManager.duplicateWorkbenchSource(payload.workspaceRoot, pair.source, pair.target)
                    } catch (error) {
                        console.warn('[Workbench] 复制导图绑定失败:', pair.target, error)
                    }
                }
                if (cloned) notesChanged()
            }
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 跨工作区移动：只能从当前活动工作区搬到已登记的其他工作区。
    // 文件先落盘，再迁移导图与标注旁路；旁路迁移失败不回滚正文，避免用户文件状态不一致。
    ipcMain.handle('workbench:move-to-workspace', async (_event, payload: { workspaceRoot: string; targetWorkspaceRoot: string; relativePaths: string[] }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            // 目标只能来自渲染层维护的历史工作区列表（由用户选择或默认库登记），
            // 校验通过后登记授权，避免“历史里有但本次会话未打开过”的目标无法写入。
            const targetAllowed = await workbenchIsKnownWorkspaceRoot(store, payload.targetWorkspaceRoot)
            if (!targetAllowed) return { success: false, error: '目标工作区不在已知列表中' }
            authorizeWorkspaceRoot(payload.targetWorkspaceRoot)
            // 源侧记录/导图文件读取同样要过 assertSafePath 的授权检查（历史工作区可能没有 watcher）。
            authorizeWorkspaceRoot(payload.workspaceRoot)
            const relativePaths = Array.isArray(payload.relativePaths) ? payload.relativePaths.filter(Boolean) : []
            if (!relativePaths.length) return { success: false, error: '未选择要移动的文件' }

            const moved: Array<{ source: string; target: string }> = []
            const failed: Array<{ path: string; error: string }> = []
            // 按路径长度排序：父目录先移，子项路径随即失效，直接跳过。
            for (const relativePath of [...relativePaths].sort((a, b) => a.length - b.length)) {
                if (moved.some(item => relativePath.startsWith(`${item.source}/`))) continue
                try {
                    const result = await workbenchMoveNodeAcrossWorkspaces(
                        payload.workspaceRoot,
                        payload.targetWorkspaceRoot,
                        relativePath
                    )
                    await noteManager.moveWorkbenchSourceAcrossWorkspaces(
                        payload.workspaceRoot,
                        payload.targetWorkspaceRoot,
                        relativePath,
                        result.targetRelativePath
                    ).catch(error => console.warn('[Workbench] 跨工作区导图迁移失败:', relativePath, error))
                    await moveDocumentAnnotationsAcrossWorkspaces(
                        payload.workspaceRoot,
                        payload.targetWorkspaceRoot,
                        relativePath,
                        result.targetRelativePath
                    ).catch(error => console.warn('[Annotations] 跨工作区标注迁移失败:', relativePath, error))
                    moved.push({ source: relativePath, target: result.targetRelativePath })
                } catch (err: unknown) {
                    failed.push({ path: relativePath, error: err instanceof Error ? err.message : String(err) })
                }
            }
            if (moved.length) notesChanged()
            return { success: true, data: { moved, failed } }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 工作区文件系统监听：渲染层在打开/切换工作区时调用，外部变更经主进程
    // 单 watcher 聚合去抖后以 workbench:fs-changed 事件广播，驱动文件树重扫
    ipcMain.handle('workbench:watch', (_event, payload: { workspaceRoot: string }) => {
        try {
            workbenchWatchWorkspace(payload.workspaceRoot)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:unwatch', (_event, payload: { workspaceRoot: string }) => {
        try {
            // 注册池仍被其他 owner 引用时不允许单方面解除监听：
            // watcher 生命周期在多工作区模式下由引用计数托管。
            if (workbenchIsWorkspaceRegistered(payload?.workspaceRoot)) {
                return { success: true }
            }
            workbenchUnwatchWorkspace(payload.workspaceRoot)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 轻量 stat：保存前的乐观并发校验（mtime 比对）用，避免带全文的 readFile
    ipcMain.handle('workbench:stat-file', async (_event, payload: { workspaceRoot: string; relativePath: string }) => {
        try {
            const data = await workbenchStatFile(payload.workspaceRoot, payload.relativePath)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 只操作工作区范围；提交、拉取、推送的状态判断都在主进程完成，渲染层只负责展示与确认。

    ipcMain.handle('workbench:git-status', async (_event, payload: { workspaceRoot: string }) => {
        try {
            const data = await gitGetStatus(payload.workspaceRoot)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:git-commit', async (_event, payload: { workspaceRoot: string; title: string; body?: string; allowLargeFiles?: boolean }) => {
        try {
            const data = await gitCommit(payload.workspaceRoot, {
                title: payload.title,
                body: payload.body,
                allowLargeFiles: payload.allowLargeFiles
            })
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:git-pull', async (_event, payload: { workspaceRoot: string }) => {
        try {
            const data = await gitPullFastForward(payload.workspaceRoot)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:git-merge-upstream', async (_event, payload: { workspaceRoot: string }) => {
        try {
            const data = await gitMergeUpstream(payload.workspaceRoot)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:git-abort-merge', async (_event, payload: { workspaceRoot: string }) => {
        try {
            const data = await gitAbortMerge(payload.workspaceRoot)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:git-push', async (_event, payload: { workspaceRoot: string; setUpstream?: boolean }) => {
        try {
            const data = await gitPush(payload.workspaceRoot, Boolean(payload.setUpstream))
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:git-init', async (_event, payload: { workspaceRoot: string }) => {
        try {
            const data = await gitInitRepository(payload.workspaceRoot)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:git-remotes', async (_event, payload: { workspaceRoot: string }) => {
        try {
            const data = await gitListRemotes(payload.workspaceRoot)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:git-set-remote', async (_event, payload: { workspaceRoot: string; url: string; name?: string }) => {
        try {
            const data = await gitSetRemoteUrl(payload.workspaceRoot, payload.url, payload.name)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:git-log', async (_event, payload: { workspaceRoot: string; limit?: number }) => {
        try {
            const data = await gitGetLog(payload.workspaceRoot, payload.limit)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:git-commit-detail', async (_event, payload: { workspaceRoot: string; commitId: string }) => {
        try {
            const data = await gitGetCommitDetail(payload.workspaceRoot, payload.commitId)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 编辑器行内/块级标记的基线读取：先探索引 sha（命中 knownBlobSha 直接返回 unchanged），再探大小与内容
    ipcMain.handle('workbench:git-baseline', async (_event, payload: { workspaceRoot: string; relativePath: string; knownBlobSha?: string }) => {
        try {
            const data = await gitGetFileBaseline(payload.workspaceRoot, payload.relativePath, payload.knownBlobSha)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:git-repo-stamp', async (_event, payload: { workspaceRoot: string }) => {
        try {
            const data = await gitGetRepoStamp(payload.workspaceRoot)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:git-discard-file', async (_event, payload: { workspaceRoot: string; path: string; oldPath?: string }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await gitDiscardChange(payload.workspaceRoot, {
                path: payload.path,
                oldPath: payload.oldPath
            })
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:git-trash-file', async (_event, payload: { workspaceRoot: string; relativePath: string }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            await workbenchDeleteNode(payload.workspaceRoot, payload.relativePath)
            await removeDocumentAnnotations(payload.workspaceRoot, payload.relativePath)
                .catch(error => console.warn('[Annotations] 文档标注清理失败:', error))
            await noteManager.purgeWorkbenchSource(payload.workspaceRoot, [payload.relativePath])
                .then(count => { if (count) notesChanged() })
            const data = await gitCleanupIndexAfterTrash(payload.workspaceRoot, payload.relativePath)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:git-ignore-path', async (_event, payload: { workspaceRoot: string; relativePath: string; mode: 'file' | 'extension' }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            const data = await gitIgnorePath(payload.workspaceRoot, {
                relativePath: payload.relativePath,
                mode: payload.mode
            })
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:gitignore-read', async (_event, payload: { workspaceRoot: string }) => {
        try {
            const data = await readWorkspaceGitignore(payload.workspaceRoot)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:gitignore-write', async (_event, payload: { workspaceRoot: string; content: string }) => {
        try {
            await writeWorkspaceGitignoreText(payload.workspaceRoot, payload.content)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:gitignore-categories', async () => {
        return { success: true, data: GITIGNORE_CATEGORIES }
    })

    // 工作台导图：按文档路径取或建来源记录，并同步当前正文。
    // 记录里的 size/mtime 用于外部改名判定，生成时顺手补上，避免下次对账多读一次盘。
    ipcMain.handle('workbench:mindmap-source', async (_event, payload: { workspaceRoot: string; relativePath: string; title?: string; create?: boolean; content?: string }) => {
        try {
            // 导图类 IPC 同样只服务当前活动工作区。
            assertWorkspaceAccessible(payload.workspaceRoot)
            const title = payload.title || payload.relativePath.split('/').pop() || payload.relativePath
            // 只是打开文档时不建记录，避免给每篇看过的文档留一条空笔记。
            if (payload.create === false) {
                const existing = await noteManager.findWorkbenchSource(payload.workspaceRoot, payload.relativePath)
                // 导图在文件里：按 source 组装返回，面板拿到的仍是 NoteConversation 形状。
                const { index } = await noteManager.workbenchIndexQueued(payload.workspaceRoot)
                const mindmaps = index.mindmaps.filter(e => e.source === payload.relativePath).map(e => ({
                    id: e.id, title: e.title, markdown: e.markdown, platform: '工作台',
                    sourceRevision: 0, createdAt: e.updatedAt, updatedAt: e.updatedAt,
                    source: e.source, fileSync: e.fileSync
                }))
                if (existing) existing.mindmaps = mindmaps
                // 记录被清掉、但导图文件还在时，也要能把它们列出来；
                // 否则面板会显示成“这篇文档还没有导图”，用户以为文件丢了。
                if (!existing && mindmaps.length) {
                    return {
                        success: true,
                        data: {
                            version: 2,
                            id: '',
                            sourceKey: '',
                            platform: '工作台',
                            title,
                            url: '',
                            updatedAt: Date.now(),
                            snapshot: '',
                            snapshotRevision: 0,
                            notes: [],
                            mindmaps,
                            workbench: { workspaceRoot: payload.workspaceRoot, relativePath: payload.relativePath, contentHash: '' }
                        }
                    }
                }
                return { success: true, data: existing ?? null }
            }
            // PDF/Word/PPT 按原文件上传：不读二进制正文，用大小与 mtime 记录来源版本。
            // HTML 也按原文件上传，但它是文本：记录正文与文本哈希，保存后才能正确判断版本。
            const fileKind = mindmapFileKindOfPath(payload.relativePath)
            let content = ''
            let stat: { size: number; mtime: number } | undefined
            let contentHash: string | undefined
            if (fileKind && fileKind !== 'html') {
                await assertSafePath(payload.workspaceRoot, payload.relativePath)
                const info = await workbenchStatFile(payload.workspaceRoot, payload.relativePath)
                if (!info) throw new Error('文档不存在或无法读取')
                stat = info
                contentHash = workbenchBinaryHash(info.size, info.mtime)
            } else if (payload.content === undefined) {
                const info = await workbenchReadFile(payload.workspaceRoot, payload.relativePath)
                if (info.isBinary) throw new Error('该格式暂不支持生成思维导图')
                content = info.content
                stat = { size: info.size, mtime: info.mtime }
            } else {
                // 优先用编辑器内存内容：生成时的正文可能尚未落盘，用磁盘版本会让“基于旧版本”判断失真。
                content = payload.content
                // 内存内容没有现成的 size/mtime，读一次 stat 即可（不会附带全文）。
                const info = await workbenchStatFile(payload.workspaceRoot, payload.relativePath).catch(() => null)
                if (info) stat = info
            }
            const data = await noteManager.prepareWorkbenchSource(payload.workspaceRoot, payload.relativePath, title, content, stat, contentHash)
            {
                const { index } = await noteManager.workbenchIndexQueued(payload.workspaceRoot)
                data.mindmaps = index.mindmaps.filter(e => e.source === payload.relativePath).map(e => ({
                    id: e.id, title: e.title, markdown: e.markdown, platform: '工作台',
                    sourceRevision: 0, createdAt: e.updatedAt, updatedAt: e.updatedAt,
                    source: e.source, fileSync: e.fileSync
                }))
            }
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // 外部删除/改名无法拦截，由文件树刷新后对账：路径消失且找不到同一文件 → 删导图。
    // index 由渲染层随文件树一起传入，正常路径下对账零额外 IO。
    ipcMain.handle('workbench:reconcile-mindmaps', async (_event, payload: { workspaceRoot: string; index?: Array<{ path: string; size?: number; mtime?: number }>; force?: boolean; targets?: Array<{ conversationId: string }> }) => {
        try {
            if (!isAuthorizedWorkspaceRoot(payload.workspaceRoot)) return { success: false, error: '工作区未授权' }
            if (!Array.isArray(payload.index)) return { success: false, error: '缺少文件树索引' }
            if (!(await noteManager.hasWorkbenchRecords(payload.workspaceRoot))) {
                return { success: true, data: { deleted: 0, relinked: 0, relinks: [], pendingDeletions: [] } }
            }
            const index = new Map(payload.index.map(item => [item.path, { size: item.size, mtime: item.mtime }]))
            const data = await noteManager.reconcileWorkbenchSources(payload.workspaceRoot, index, {
                force: payload.force,
                targets: payload.targets
            })
            if (data.deleted || data.relinked) notesChanged()
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('workbench:mindmap-file-status', async (_event, payload: { workspaceRoot: string; relativePath: string }) => {
        try {
            if (!isAuthorizedWorkspaceRoot(payload.workspaceRoot)) return { success: false, error: '工作区未授权' }
            const data = await noteManager.workbenchMindmapFileStatus(payload.workspaceRoot, payload.relativePath)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // `.mindmap.md` 文件的就地保存（文件面板打开任意位置的导图文件）：
    // 不要求位于 mindmaps 库目录；缺 id 时分配并补写 frontmatter（保存即收养）。
    ipcMain.handle('workbench:mindmap-save', async (_event, payload: { workspaceRoot: string; relativePath: string; body: string; title: string; expectedUpdatedAt?: number; expectedMarkdown?: string; force?: boolean }) => {
        try {
            assertWorkspaceAccessible(payload.workspaceRoot)
            if (typeof payload.body !== 'string' || payload.body.length > 200_000) throw new Error('导图内容无效或过大')
            const data = await saveMindmapFileInPlace(payload.workspaceRoot, payload.relativePath, {
                body: payload.body,
                title: payload.title,
                expectedUpdatedAt: payload.expectedUpdatedAt,
                expectedMarkdown: payload.expectedMarkdown,
                force: payload.force
            })
            notesChanged()
            return { success: true, data }
        } catch (err: unknown) {
            return {
                success: false,
                error: err instanceof Error ? err.message : String(err),
                conflict: err instanceof Error && err.name === 'MindmapFileChangedError' ? 'file-changed' : undefined
            }
        }
    })

    ipcMain.handle('workbench:mindmap-file-reveal', async (_event, payload: { workspaceRoot: string; relativePath: string; mindmapId: string }) => {
        try {
            if (!isAuthorizedWorkspaceRoot(payload.workspaceRoot)) return { success: false, error: '工作区未授权' }
            const { index } = await noteManager.workbenchIndexQueued(payload.workspaceRoot)
            const entry = index.mindmaps.find(e => e.id === payload.mindmapId)
            if (!entry?.fileSync) return { success: false, error: '找不到导图文件' }
            await workbenchRevealFile(payload.workspaceRoot, entry.fileSync.relativePath)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:prompt', async (_event, payload: { sessionId: string; prompt: string; attachments?: string[]; streamingBehavior?: 'steer' | 'followUp'; images?: Array<{ data: string; mimeType: string }>; editorContext?: AgentEditorContext }) => {
        try {
            await agentSessionService.prompt(payload.sessionId, payload.prompt, payload.attachments, payload.streamingBehavior, payload.images, payload.editorContext)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:abort', async (_event, payload: { sessionId: string }) => {
        try {
            await agentSessionService.abort(payload.sessionId)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:cancel-queued', async (_event, payload: { sessionId: string; kind: 'steer' | 'followUp'; index: number }) => {
        try {
            const data = await agentSessionService.cancelQueuedMessage(payload.sessionId, payload.kind, payload.index)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:new-session', async (_event, payload?: { cwd?: string; ownerId?: string; pinned?: boolean }) => {
        try {
            const data = await agentSessionService.newSession(payload?.cwd, {
                ownerId: typeof payload?.ownerId === 'string' && payload.ownerId.trim() ? payload.ownerId.trim() : undefined,
                pinned: payload?.pinned === true
            })
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:list-sessions', async () => {
        try {
            const data = await agentSessionService.listSessions()
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:resume-session', async (_event, payload: { sessionId: string; ownerId?: string; pinned?: boolean }) => {
        try {
            const data = await agentSessionService.resumeSession(payload.sessionId, {
                ownerId: typeof payload?.ownerId === 'string' && payload.ownerId.trim() ? payload.ownerId.trim() : undefined,
                pinned: payload?.pinned === true
            })
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // pinned 会话：UI 挂载中的面板声明后不被 MAX_IDLE_ACTIVE_SESSIONS 空闲淘汰
    ipcMain.handle('agent:pin-session', async (_event, payload: { sessionId: string; pinned?: boolean }) => {
        try {
            if (payload?.pinned === false) agentSessionService.unpinSession(payload.sessionId)
            else agentSessionService.pinSession(payload.sessionId)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:delete-session', async (_event, payload: { sessionId: string }) => {
        try {
            await agentSessionService.deleteSession(payload.sessionId)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:rename-session', async (_event, payload: { sessionId: string; name: string }) => {
        try {
            await agentSessionService.renameSession(payload.sessionId, payload.name)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:rewind', async (_event, payload: { sessionId: string; entryId?: string; revertFiles?: boolean }) => {
        try {
            const data = await agentSessionService.rewindToUserMessage(payload.sessionId, {
                entryId: payload.entryId,
                revertFiles: payload.revertFiles
            })
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:fork-session', async (_event, payload: { sessionId: string; leafId?: string }) => {
        try {
            const data = await agentSessionService.forkSessionAtLeaf(payload.sessionId, payload.leafId)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:list-branch-user-entries', async (_event, payload: { sessionId: string }) => {
        try {
            const data = agentSessionService.listBranchUserEntries(payload.sessionId)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:get-session-export', async (_event, payload: { sessionId: string }) => {
        try {
            const data = await agentSessionService.getSessionExport(payload.sessionId)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // Worker（子 Agent）通道族：委托 AgentSessionService 宿主方法，
    // 未接线时统一返回 'worker service not wired'。
    ipcMain.handle('agent:worker-list', async (_event, payload: { sessionId: string }) => {
        try {
            const data = await agentSessionService.workerList(payload.sessionId)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:worker-transcript', async (_event, payload: { workerId: string }) => {
        try {
            const data = await agentSessionService.workerTranscript(payload.workerId)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:worker-steer', async (_event, payload: { workerId: string; message: string; source?: 'user' }) => {
        try {
            await agentSessionService.workerSteer(payload.workerId, payload.message)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:worker-abort', async (_event, payload: { workerId: string }) => {
        try {
            await agentSessionService.workerAbort(payload.workerId)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:worker-resume', async (_event, payload: { workerId: string; prompt: string }) => {
        try {
            const data = await agentSessionService.workerResume(payload.workerId, payload.prompt)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:resolve-approval', async (_event, payload: { requestId: string; decision: 'allow' | 'always' | 'deny'; pattern?: string }) => {
        try {
            const resolved = agentSessionService.resolveApproval(payload.requestId, payload.decision, payload.pattern)
            return { success: resolved }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:set-permission-mode', async (_event, payload: { sessionId: string; mode: 'default' | 'auto' | 'bypass' | 'full' | 'restricted' | 'readonly'; ownerId?: string }) => {
        try {
            agentSessionService.setPermissionMode(
                payload.sessionId,
                payload.mode,
                typeof payload?.ownerId === 'string' && payload.ownerId.trim() ? payload.ownerId.trim() : undefined
            )
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:get-permission-mode', async (_event, payload?: { sessionId?: string }) => {
        try {
            const data = agentSessionService.getPermissionMode(payload?.sessionId)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:set-model', async (_event, payload: { sessionId: string; model: string; provider?: string; ownerId?: string }) => {
        try {
            await agentSessionService.setModel(
                payload.sessionId,
                payload.model,
                payload.provider,
                typeof payload?.ownerId === 'string' && payload.ownerId.trim() ? payload.ownerId.trim() : undefined
            )
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:list-providers', async () => {
        try {
            const data = agentSessionService.listProviders()
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:list-skills', async (_event, payload: { cwd?: string }) => {
        try {
            const data = await agentSessionService.listSkills(payload?.cwd)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:get-config', async () => {
        try {
            const data = {
                agentDir: agentSessionService.getAgentDir(),
                bundledSkillDir: getBundledSkillsRoot(),
                skillDirCandidates: agentSessionService.getSkillDirCandidates(),
                extraSkillDirs: agentSessionService.getExtraSkillDirs(),
                allowlist: agentSessionService.getAllowlist(),
                activeModel: agentSessionService.getActiveModel()
            }
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:set-skill-dirs', async (_event, payload: { dirs: string[] }) => {
        try {
            agentSessionService.setExtraSkillDirs(Array.isArray(payload?.dirs) ? payload.dirs : [])
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:set-skill-enabled', async (_event, payload: { name: string; enabled: boolean }) => {
        try {
            agentSessionService.setSkillDisabled(payload.name ?? '', !payload.enabled)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:get-global-rules', async () => {
        try {
            const data = await agentSessionService.readGlobalRules()
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:set-global-rules', async (_event, payload: { content: string }) => {
        try {
            await agentSessionService.writeGlobalRules(typeof payload?.content === 'string' ? payload.content : '')
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:get-global-memory', async () => {
        try {
            const data = await agentSessionService.readGlobalMemory()
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:set-global-memory', async (_event, payload: {
        preamble: string
        entries: AgentGlobalMemoryEntry[]
    }) => {
        try {
            const data = await agentSessionService.writeGlobalMemory({
                preamble: typeof payload?.preamble === 'string' ? payload.preamble : '',
                entries: Array.isArray(payload?.entries) ? payload.entries : []
            })
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:allowlist-add', async (_event, payload: { tool: string; pattern: string }) => {
        try {
            const data = agentSessionService.addAllowlistEntry(payload.tool ?? '*', payload.pattern ?? '')
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // MCP 配置归 McpConfigService；变更只对新会话生效，运行中会话保持不变。
    ipcMain.handle('mcp:list-servers', async () => {
        try {
            const data = {
                servers: agentSessionService.listMcpServers(),
                configErrors: agentSessionService.getMcpConfigService().getGlobalConfigErrors(),
                bridgeError: agentSessionService.getMcpBridgeError()
            }
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('mcp:upsert-server', async (_event, payload: Record<string, unknown>) => {
        try {
            if (!payload || typeof payload.name !== 'string') {
                return { success: false, error: 'name 参数缺失' }
            }
            const data = agentSessionService.getMcpConfigService().upsertServer(payload as never)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('mcp:remove-server', async (_event, payload: { name: string }) => {
        try {
            agentSessionService.getMcpConfigService().removeServer(payload?.name ?? '')
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('mcp:set-server-enabled', async (_event, payload: { name: string; enabled: boolean }) => {
        try {
            agentSessionService.getMcpConfigService().setServerEnabled(payload?.name ?? '', payload?.enabled !== false)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('mcp:set-server-trusted', async (_event, payload: { name: string; trusted: boolean }) => {
        try {
            agentSessionService.getMcpConfigService().setServerTrusted(payload?.name ?? '', payload?.trusted === true)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('mcp:get-server-log', async (_event, payload: { name?: string; maxLines?: number }) => {
        try {
            const data = await agentSessionService.getMcpConfigService().readLogTail(payload?.name, payload?.maxLines)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:allowlist-remove', async (_event, payload: { id: string }) => {
        try {
            agentSessionService.removeAllowlistEntry(payload.id)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:set-credential', async (_event, payload: { providerId: string; cred: { type: 'api_key'; key: string; env?: string } }) => {
        try {
            await agentSessionService.setCredential(payload.providerId, payload.cred)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:delete-credential', async (_event, payload: { providerId: string }) => {
        try {
            await agentSessionService.deleteCredential(payload.providerId)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:get-active-model', async () => {
        try {
            const data = agentSessionService.getActiveModel()
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:get-runtime-snapshot', async (_event, payload?: { sessionId?: string; ownerId?: string }) => {
        try {
            const data = agentSessionService.getRuntimeSnapshot(payload?.sessionId, payload?.ownerId)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:get-session-status', async (_event, payload?: { sessionId?: string; ownerId?: string }) => {
        try {
            const data = agentSessionService.getSessionStatus(payload?.sessionId, payload?.ownerId)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:get-file-changes', async (_event, payload: { sessionId: string }) => {
        try {
            const data = await agentSessionService.getFileChanges(payload.sessionId)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:revert-file-changes', async (_event, payload: { sessionId: string; paths?: string[] }) => {
        try {
            const err = await agentSessionService.revertFileChanges(payload.sessionId, payload.paths)
            if (err) return { success: false, error: err }
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:reapply-file-changes', async (_event, payload: { sessionId: string; paths?: string[] }) => {
        try {
            const err = await agentSessionService.reapplyFileChanges(payload.sessionId, payload.paths)
            if (err) return { success: false, error: err }
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:reveal-file', async (_event, payload: { path: string }) => {
        try {
            const { shell } = await import('electron')
            shell.showItemInFolder(payload.path)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // Agent 行内 chip 的磁盘存在性检查：面向工作区外/被文件树隐藏的绝对路径，
    // 与 agent:reveal-file 同级信任边界（路径均来自本会话 agent 输出或用户输入）。
    ipcMain.handle('agent:stat-file', async (_event, payload: { path: string }) => {
        try {
            const { stat } = await import('fs/promises')
            const fileStat = await stat(payload.path)
            if (!fileStat.isFile()) return { success: true, data: null }
            return { success: true, data: { mtime: fileStat.mtimeMs, size: fileStat.size } }
        } catch {
            return { success: true, data: null }
        }
    })

    ipcMain.handle('agent:check-files-stale', async (_event, payload: { sessionId: string; paths: string[]; kind: 'baseline' | 'target' }) => {
        try {
            const data = await agentSessionService.checkFilesStale(payload.sessionId, payload.paths, payload.kind)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    // ---- 交互式终端（terminal:*）----
    // 用户直接操作的 PTY 会话，不经 Agent 权限链——用户本人即权限主体。
    // 会话绑定 event.sender，渲染进程销毁时由 TerminalService 自动回收。
    ipcMain.handle('terminal:create', async (event, payload: { options?: TerminalCreateOptions }) => {
        try {
            const data = await terminalService.create(event.sender.id, payload?.options ?? {})
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('terminal:write', (event, payload: { sessionId: string; data: string }) => {
        try {
            if (!payload || typeof payload.sessionId !== 'string' || typeof payload.data !== 'string') {
                return { success: false, error: 'invalid payload' }
            }
            const data = terminalService.write(payload.sessionId, payload.data, event.sender.id)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('terminal:resize', (event, payload: { sessionId: string; cols: number; rows: number }) => {
        try {
            if (!payload || typeof payload.sessionId !== 'string') {
                return { success: false, error: 'invalid payload' }
            }
            terminalService.resize(payload.sessionId, payload.cols, payload.rows, event.sender.id)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('terminal:kill', (event, payload: { sessionId: string }) => {
        try {
            if (!payload || typeof payload.sessionId !== 'string') {
                return { success: false, error: 'invalid payload' }
            }
            terminalService.kill(payload.sessionId, event.sender.id)
            return { success: true }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('terminal:list', (event) => {
        try {
            const data = terminalService.list(event.sender.id)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('terminal:detect-commands', async (_event, payload: { names?: unknown }) => {
        try {
            const names = Array.isArray(payload?.names) ? (payload.names as string[]).slice(0, 30) : []
            const data = await terminalService.detectCommands(names)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:set-thinking-level', async (_event, payload: { sessionId: string; level: string; ownerId?: string }) => {
        try {
            const data = agentSessionService.setThinkingLevel(
                payload.sessionId,
                payload.level as Parameters<typeof agentSessionService.setThinkingLevel>[1],
                typeof payload?.ownerId === 'string' && payload.ownerId.trim() ? payload.ownerId.trim() : undefined
            )
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:compact', async (_event, payload: { sessionId: string; instructions?: string }) => {
        try {
            const data = await agentSessionService.compactSession(payload.sessionId, payload.instructions)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:set-auto-compaction', async (_event, payload: { sessionId: string; enabled: boolean }) => {
        try {
            const data = agentSessionService.setAutoCompaction(payload.sessionId, payload.enabled)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:get-compaction-config', async () => {
        try {
            const data = agentSessionService.getCompressionConfig()
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:set-compaction-config', async (_event, payload: { config: Record<string, unknown> }) => {
        try {
            const data = agentSessionService.setCompressionConfig(payload.config as Partial<import('../shared/types/agentCompression').CompressionConfig>)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:login-provider', async (_event, payload: { providerId: string; type: 'api_key' | 'oauth' }) => {
        try {
            const data = agentSessionService.startProviderLogin(payload.providerId, payload.type)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:respond-provider-auth', async (_event, payload: { operationId: string; value: string }) => {
        try {
            const data = agentSessionService.respondProviderAuth(payload.operationId, payload.value)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:cancel-provider-auth', async (_event, payload: { operationId: string }) => {
        try {
            const data = agentSessionService.cancelProviderAuth(payload.operationId)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:list-auth-operations', async () => {
        try {
            const data = agentSessionService.listAuthOperations()
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:logout-provider', async (_event, payload: { providerId: string }) => {
        try {
            const data = await agentSessionService.logoutProvider(payload.providerId)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:refresh-provider-models', async (_event, payload: { providerId: string }) => {
        try {
            const data = await agentSessionService.refreshProviderModels(payload.providerId)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:set-provider-base-url', async (_event, payload: { providerId: string; baseUrl: string | null }) => {
        try {
            const data = await agentSessionService.setProviderBaseUrl(payload.providerId, payload.baseUrl)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:list-custom-gateways', async () => {
        try {
            const data = agentSessionService.listCustomGateways().map(({ apiKey: _k, ...rest }) => rest)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:add-custom-gateway', async (_event, payload: {
        providerId: string
        name: string
        baseUrl: string
        apiKey?: string
        api?: 'openai-completions' | 'openai-responses' | 'anthropic-messages'
        presetId?: string
        balanceUrl?: string
        balancePath?: string
    }) => {
        try {
            await agentSessionService.addCustomGateway(payload)
            const data = agentSessionService.getRuntimeSnapshot()
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:remove-custom-gateway', async (_event, payload: { providerId: string }) => {
        try {
            await agentSessionService.removeCustomGateway(payload.providerId)
            const data = agentSessionService.getRuntimeSnapshot()
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:test-gateway-connection', async (_event, payload: {
        providerId?: string
        name?: string
        baseUrl: string
        apiKey?: string
        api?: 'openai-completions' | 'openai-responses' | 'anthropic-messages'
        balanceUrl?: string
        balancePath?: string
    }) => {
        try {
            const data = await agentSessionService.testGatewayConnection(payload)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:get-provider-quotas', async (_event, payload?: { providerIds?: string[]; force?: boolean }) => {
        try {
            const data = await agentSessionService.getProviderQuotas(payload?.providerIds, payload?.force === true)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:refresh-provider-quota', async (_event, payload: { providerId: string }) => {
        try {
            const data = await agentSessionService.refreshProviderQuota(payload.providerId, true)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:set-provider-disabled', async (_event, payload: { providerId: string; disabled: boolean }) => {
        try {
            const data = agentSessionService.setProviderDisabled(payload.providerId, payload.disabled === true)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:set-model-favorite', async (_event, payload: { providerId: string; modelId: string; favored: boolean }) => {
        try {
            const data = agentSessionService.setModelFavorite(payload?.providerId, payload?.modelId, payload?.favored === true)
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

    ipcMain.handle('agent:remove-recent-models', async (_event, payload: { items: Array<{ providerId: string; modelId: string }> }) => {
        try {
            const data = agentSessionService.removeRecentModels(Array.isArray(payload?.items) ? payload.items : [])
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    })

}
