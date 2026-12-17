// workbench 域 IPC：工作台文件树与文档、标注、diff 审阅、选择工具栏、图片下载、
// Git 集成。
import { ipcMain, dialog, nativeImage, BrowserWindow, shell } from 'electron'
import { writeClipboardImage, writeClipboardText } from '../utils/clipboardCompat'
import { basename, extname, join, resolve } from 'path'
import { readFile, writeFile, stat } from 'fs/promises'
import { getQuickWindow, showAndFocusWindow, hideToolbarWindow, getCachedSelectionText } from '../webviewManager'
import { workbenchBinaryHash } from '../noteManager'
import { buildReplyExcerptFrontmatter } from '../../shared/utils/conversationFrontmatter'
import { saveMindmapFileInPlace } from '../services/mindmapFileService'
import { mindmapFileKindOfPath } from '../../shared/utils/mindmap'
import { readPlatformSelection, getAccessibilityPermissionStatus, requestAccessibilityPermission } from '../platform/selectionReader'
import { getSelectionToolbarEnabled, setSelectionToolbarEnabled } from '../selectionToolbarManager'
import { isInputMonitoringSuspected } from '../inputHookManager'
import { registerBatchDownload, awaitImageDownloadResult } from '../services/ImageDownloadService'
import {
    listArchive as workbenchListArchive,
    readArchiveEntry as workbenchReadArchiveEntry,
    extractArchive as workbenchExtractArchive
} from '../services/archiveService'
import {
    openEpub as workbenchOpenEpub,
    closeEpub as workbenchCloseEpub,
    searchEpub as workbenchSearchEpub,
    readEpubEntryText as workbenchReadEpubEntryText,
    readEpubEntryBinary as workbenchReadEpubEntryBinary,
    stageEpubDraft as workbenchStageEpubDraft,
    clearEpubDraft as workbenchClearEpubDraft,
    saveEpub as workbenchSaveEpub
} from '../services/epubService'
import type {
    EpubDraftStageInput,
    EpubPickImageResult,
    EpubSavePatch
} from '../../shared/types/epub'
import {
    selectFolder as workbenchSelectFolder,
    readTree as workbenchReadTree,
    readDirectory as workbenchReadDirectory,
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
    readRawFileBytes,
    writeRawFileBytes,
    deleteRawFile,
    listDirectoryEntryNames,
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
    statFile as workbenchStatFile,
    isAuthorizedWorkspaceRoot,
    authorizeWorkspaceRoot,
    isKnownWorkspaceRoot as workbenchIsKnownWorkspaceRoot,
    listKnownWorkspaceRoots as workbenchListKnownWorkspaceRoots,
    peekDefaultWorkspacePath as workbenchPeekDefaultWorkspacePath,
    assertSafePath,
    resolveWorkbenchFileRequest,
    WORKBENCH_FILE_SCHEME
} from '../services/workbenchService'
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
} from '../services/annotationService'
import {
    captureSourceAnnotation,
    ensureDocumentForSource,
    captureExcerptDocument,
    listWorkspaceAnnotations
} from '../services/conversationDocumentService'
import { getReviewRecord, listReviewRecords, rewriteBaseline, deleteReviewRecord, purgeAllReviewRecords } from '../services/diffReviewService'
import type {
    DiffReviewGetRecordRequest,
    DiffReviewListRequest,
    DiffReviewRewriteBaselineRequest,
    DiffReviewDeleteRecordRequest
} from '../../shared/types/diffReview'
import {
    convertPptx as convertPptxDocument,
    readConvertedPdfRange,
    validatePptxSource,
    exportPptxToPdf
} from '../services/pptxConvertService'
import type {
    Annotation,
    AnnotationSource,
    AnnotationAnchor,
    CapturedDocumentRef,
    CaptureExcerptInput,
    CaptureSourceInput,
    DocumentResolution,
    EnsureDocumentInput
} from '../../shared/types/annotations'
import type {
    WorkbenchArchiveExtractMode,
    WorkbenchNodeType
} from '../../shared/types/workbench'
import { workspaceRootHash } from '../../shared/utils/workspaceRootHash'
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
} from '../services/gitService'
import {
    readGitignore as readWorkspaceGitignore,
    writeGitignoreText as writeWorkspaceGitignoreText,
    GITIGNORE_CATEGORIES
} from '../services/gitignoreService'
import { LEGACY_WORKBENCH_OWNER } from '../../shared/types/workspaceScope'
import type { IpcContext } from './context'

export function registerWorkbenchIpc(ctx: IpcContext): void {
    const { store, getMainWindow, noteManager, legacyMigration, notesChanged, broadcastAnnotations } = ctx


const resolveOwnerId = (value: unknown): string =>
    typeof value === 'string' && value.trim() ? value.trim() : LEGACY_WORKBENCH_OWNER

const rootKeyOf = (value: string): string => {
    const resolved = resolve(value)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

// per-webContents 授权的 PPTX 导出目标路径，防止渲染层绕过保存对话框读写/定位任意路径
const pptxExportGrants = new Map<number, Set<string>>()

const grantPptxExportPath = (sender: Electron.WebContents, targetPath: string): string => {
    const resolved = resolve(targetPath)
    let grants = pptxExportGrants.get(sender.id)
    if (!grants) {
        grants = new Set<string>()
        pptxExportGrants.set(sender.id, grants)
        sender.once('destroyed', () => {
            pptxExportGrants.delete(sender.id)
        })
    }
    grants.add(resolved)
    return resolved
}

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
ipcMain.handle('workbench:copy-image-buffer', async (_event, data: ArrayBuffer | Uint8Array) => {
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
        await writeClipboardImage(img)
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
            await writeClipboardImage(img)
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

ipcMain.handle('image:download-all', async (event, payload: {
  items: Array<{ modelId: string; wcId: number | null; images: Array<{ src: string; mime?: string }> }>
}) => {
  try {
    if (!payload?.items?.length) {
      return { success: false, error: '无可下载的图片' }
    }
    const owner = BrowserWindow.fromWebContents(event.sender)
    const dirResult = owner
      ? await dialog.showOpenDialog(owner, { title: '选择图片保存目录', properties: ['openDirectory'] })
      : await dialog.showOpenDialog({ title: '选择图片保存目录', properties: ['openDirectory'] })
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
ipcMain.handle('image:download-via-native:prepare', async (event, payload: {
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
    const owner = BrowserWindow.fromWebContents(event.sender)
    const dirResult = owner
      ? await dialog.showOpenDialog(owner, { title: '选择图片保存目录', properties: ['openDirectory'] })
      : await dialog.showOpenDialog({ title: '选择图片保存目录', properties: ['openDirectory'] })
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

ipcMain.handle('selection-toolbar:input-monitoring-status', () => ({
    success: true,
    data: isInputMonitoringSuspected()
}))

// 打开 macOS 隐私设置对应面板（辅助功能 / 输入监控）
ipcMain.handle('selection:open-privacy-settings', (_event, pane: unknown) => {
    if (process.platform !== 'darwin') return { success: false, error: 'unsupported' }
    const anchor = pane === 'input-monitoring' ? 'Privacy_ListenEvent' : 'Privacy_Accessibility'
    void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${anchor}`)
    return { success: true }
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
        await writeClipboardText(text)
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
        await deleteReviewRecord(payload.workspaceRoot, payload.filePath, payload.expectedRevision)
        return { success: true }
    } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
})

ipcMain.handle('diffReview:get-enabled', () => {
    return { success: true, data: store.get('agentDiffReviewEnabled', true) === true }
})

ipcMain.handle('diffReview:set-enabled', async (_event, enabled: unknown) => {
    try {
        if (typeof enabled !== 'boolean') return { success: false, error: '无效的开关值' }
        store.set('agentDiffReviewEnabled', enabled)
        if (!enabled) {
            // 关闭开关 = "默认全部接受"：清空全部已知工作区的存量待审阅记录
            // （基线被吃掉，文件内容不动）。逐条删除事件照常广播，
            // 渲染层 badge/编辑器投影经 diffReview:changed 实时消亡。
            // 单工作区清扫失败不阻断开关本身（记录读取已被开关门控返回空）。
            for (const root of workbenchListKnownWorkspaceRoots(store)) {
                await purgeAllReviewRecords(root).catch(() => undefined)
            }
        }
        return { success: true }
    } catch (err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) } }
})

ipcMain.handle('workbench:read-tree', async (_event, payload: string | { workspaceRoot: string; includeHidden?: boolean }) => {
    try {
        const workspaceRoot = typeof payload === 'string' ? payload : payload?.workspaceRoot
        const includeHidden = typeof payload === 'object' && payload?.includeHidden === true
        assertWorkspaceAccessible(workspaceRoot)
        const data = await workbenchReadTree(workspaceRoot, { includeHidden })
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('workbench:read-directory', async (_event, payload: { workspaceRoot: string; relativePath: string; includeHidden?: boolean }) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        const data = await workbenchReadDirectory(payload.workspaceRoot, payload.relativePath, {
            includeHidden: payload.includeHidden === true
        })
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

ipcMain.handle('workbench:archive-list', async (_event, payload: { workspaceRoot: string; relativePath: string }) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        const data = await workbenchListArchive(payload.workspaceRoot, payload.relativePath)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('workbench:archive-read-entry', async (_event, payload: { workspaceRoot: string; relativePath: string; entryName: string }) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        const data = await workbenchReadArchiveEntry(
            payload.workspaceRoot,
            payload.relativePath,
            payload.entryName
        )
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('workbench:archive-extract', async (_event, payload: { workspaceRoot: string; relativePath: string; mode: WorkbenchArchiveExtractMode }) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        const data = await workbenchExtractArchive(
            payload.workspaceRoot,
            payload.relativePath,
            payload.mode
        )
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

const EPUB_PICK_IMAGE_MAX_BYTES = 15 * 1024 * 1024
const EPUB_IMAGE_MIME_BY_EXT: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml'
}

ipcMain.handle('workbench:epub-open', async (_event, payload: { workspaceRoot: string; relativePath: string }) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        const data = await workbenchOpenEpub(payload.workspaceRoot, payload.relativePath)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('workbench:epub-close', async (_event, payload: { sessionToken: string }) => {
    try {
        const data = await workbenchCloseEpub(payload.sessionToken)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('workbench:epub-search', async (_event, payload: { sessionToken: string; query: string }) => {
    try {
        const data = await workbenchSearchEpub(payload.sessionToken, payload.query)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('workbench:epub-read-entry-text', async (_event, payload: { sessionToken: string; entryPath: string }) => {
    try {
        const data = await workbenchReadEpubEntryText(payload.sessionToken, payload.entryPath)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('workbench:epub-read-entry-binary', async (_event, payload: { sessionToken: string; entryPath: string }) => {
    try {
        const data = await workbenchReadEpubEntryBinary(payload.sessionToken, payload.entryPath)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('workbench:epub-stage-draft', async (_event, payload: EpubDraftStageInput) => {
    try {
        const data = await workbenchStageEpubDraft(payload)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('workbench:epub-clear-draft', async (_event, payload: { sessionToken: string }) => {
    try {
        const data = await workbenchClearEpubDraft(payload.sessionToken)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('workbench:epub-save', async (_event, payload: EpubSavePatch) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        const data = await workbenchSaveEpub(payload)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('workbench:epub-pick-image', async (event): Promise<{ success: boolean; data?: EpubPickImageResult; error?: string }> => {
    try {
        const ownerWindow = BrowserWindow.fromWebContents(event.sender) ?? getMainWindow() ?? undefined
        const dialogOptions: Electron.OpenDialogOptions = {
            title: '选择图片',
            properties: ['openFile'],
            filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'] }]
        }
        const picked = ownerWindow
            ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
            : await dialog.showOpenDialog(dialogOptions)
        if (picked.canceled || picked.filePaths.length === 0) {
            return { success: true, data: { canceled: true } }
        }
        const filePath = picked.filePaths[0]
        const fileStat = await stat(filePath)
        if (fileStat.size > EPUB_PICK_IMAGE_MAX_BYTES) {
            return { success: false, error: '所选图片超过 15MB 上限' }
        }
        const buffer = await readFile(filePath)
        const ext = extname(filePath).toLowerCase()
        const mediaType = EPUB_IMAGE_MIME_BY_EXT[ext] ?? 'image/png'
        const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
        const dataUrl = `data:${mediaType};base64,${buffer.toString('base64')}`
        return {
            success: true,
            data: {
                canceled: false,
                bytes,
                mediaType,
                fileName: basename(filePath),
                dataUrl
            }
        }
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

// PPTX 导出 PDF Step 1：弹出保存对话框（默认落在当前工作空间根目录），登记授权目标路径。
ipcMain.handle('workbench:pick-pptx-pdf-export-path', async (event, payload: { workspaceRoot: string; relativePath: string }) => {
    try {
        const owner = BrowserWindow.fromWebContents(event.sender)
        if (!owner) return { success: false, error: '找不到当前窗口' }
        assertWorkspaceAccessible(payload.workspaceRoot)
        const { safePath } = await validatePptxSource(payload.workspaceRoot, payload.relativePath)

        const baseName = basename(safePath, extname(safePath)) || 'presentation'
        const defaultPath = join(resolve(payload.workspaceRoot), `${baseName}.pdf`)
        const result = await dialog.showSaveDialog(owner, {
            title: '导出为 PDF',
            defaultPath,
            filters: [{ name: 'PDF 文档', extensions: ['pdf'] }]
        })
        if (result.canceled || !result.filePath) {
            return { success: true, data: { canceled: true as const } }
        }
        const filePath = grantPptxExportPath(event.sender, result.filePath)
        return { success: true, data: { canceled: false as const, filePath } }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// PPTX 导出 PDF Step 2：校验已授权路径后复用转换管线并原子落盘。
ipcMain.handle('workbench:export-pptx-pdf', async (event, payload: { workspaceRoot: string; relativePath: string; targetPath: string }) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        const resolvedTarget = typeof payload?.targetPath === 'string' && payload.targetPath ? resolve(payload.targetPath) : ''
        if (!resolvedTarget || !pptxExportGrants.get(event.sender.id)?.has(resolvedTarget)) {
            return { success: false, error: '导出路径未授权，请重新选择保存位置' }
        }
        const data = await exportPptxToPdf(payload.workspaceRoot, payload.relativePath, resolvedTarget)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// PPTX 导出成功胶囊快捷定位：仅允许定位本 webContents 授权导出过的 PDF 文件。
ipcMain.handle('workbench:reveal-exported-pptx-pdf', async (event, payload: { targetPath: string }) => {
    try {
        const resolvedTarget = typeof payload?.targetPath === 'string' && payload.targetPath ? resolve(payload.targetPath) : ''
        if (!resolvedTarget || !pptxExportGrants.get(event.sender.id)?.has(resolvedTarget)) {
            return { success: false, error: '目标路径未授权' }
        }
        await stat(resolvedTarget)
        shell.showItemInFolder(resolvedTarget)
        return { success: true }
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

// 二进制另存（drawio 导出 PNG/JPG/SVG）：沿用工作区授权模型，默认落在工作区根目录。
ipcMain.handle('workbench:save-binary-as', async (event, payload: {
    workspaceRoot: string
    defaultFileName: string
    data: Uint8Array
    title?: string
    filters?: Array<{ name: string; extensions: string[] }>
}) => {
    try {
        const owner = BrowserWindow.fromWebContents(event.sender)
        if (!owner) return { success: false, error: '找不到当前窗口' }
        assertWorkspaceAccessible(payload.workspaceRoot)
        if (!payload.data || !ArrayBuffer.isView(payload.data)) {
            return { success: false, error: '导出数据格式无效' }
        }
        const result = await dialog.showSaveDialog(owner, {
            title: payload.title ?? '另存为',
            defaultPath: join(payload.workspaceRoot, payload.defaultFileName),
            filters: payload.filters?.length ? payload.filters : undefined
        })
        if (result.canceled || !result.filePath) return { success: true, data: false }
        await writeFile(result.filePath, Buffer.from(payload.data))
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

// 字节级文件操作（脚本运行拦截链）：不做编码转换、不连带导图指纹/批注生命周期，
// 供编排层读写衍生工件（过滤副本）与清扫残留；授权模型与文本读写一致。
ipcMain.handle('workbench:read-file-bytes', async (_event, payload: { workspaceRoot: string; relativePath: string }) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        const data = await readRawFileBytes(payload.workspaceRoot, payload.relativePath)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('workbench:write-file-bytes', async (_event, payload: { workspaceRoot: string; relativePath: string; bytes: Uint8Array }) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        await writeRawFileBytes(payload.workspaceRoot, payload.relativePath, payload.bytes)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('workbench:delete-file-raw', async (_event, payload: { workspaceRoot: string; relativePath: string }) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        const data = await deleteRawFile(payload.workspaceRoot, payload.relativePath)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('workbench:list-dir-names', async (_event, payload: { workspaceRoot: string; relativePath: string }) => {
    try {
        assertWorkspaceAccessible(payload.workspaceRoot)
        const data = await listDirectoryEntryNames(payload.workspaceRoot, payload.relativePath)
        return { success: true, data }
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
}
