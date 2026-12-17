/**
 * IPC 处理器模块
 * 负责处理主进程与渲染进程之间的 IPC 通信
 */

import { app, BrowserWindow } from 'electron'
import { registerWindowShellIpc } from './ipc/windowShell'
import type { IpcContext } from './ipc/context'
import { registerGenofficeIpc } from './ipc/genoffice'
import { registerBrowserIpc } from './ipc/browser'
import { registerMiscIpc } from './ipc/misc'
import { registerNotesMindmapIpc } from './ipc/notesMindmap'
import { registerHistoryBackupIpc } from './ipc/historyBackup'
import { registerWorkbenchIpc } from './ipc/workbench'
import { registerAgentIpc } from './ipc/agent'
import { registerAutomationSessionIpc } from './ipc/automationSession'

// 兼容层：index.ts 原有的具名 import 保持不变（拆分方案 §4）。
export { teardownGenofficeRenderer } from './ipc/genofficeGrants'
import { dirname } from 'path'
import type Store from 'electron-store'
import { setNoteManager } from './webviewManager'
import { HistoryManager } from './api/historyManager'
import { BackupService } from './services/backupService'
import type { AppThemeService } from './services/AppThemeService'
import { NoteManager } from './noteManager'
import { MindmapService } from './services/MindmapService'
import { MindmapLibraryService } from './services/mindmapLibraryService'
import { BrowserBookmarkService } from './services/BrowserBookmarkService'
import { BrowserHistoryService } from './services/BrowserHistoryService'
import { BrowserSitePermissionService } from './services/BrowserSitePermissionService'
import { BrowserDownloadService } from './services/BrowserDownloadService'
import { setupSharedSessionPermissions } from './webviewManager'
import { TaskSplitService } from './services/TaskSplitService'
import { initBrowserUseService } from './services/browserUse'
import { registerWorkspaceTeardownHook } from './services/workbenchService'
import { setDiffReviewEventEmitter, setDiffReviewEnabledPredicate } from './services/diffReviewService'
import { AgentSessionService } from './services/AgentSessionService'
import { TerminalService } from './services/TerminalService'
import { LegacyMigrationService } from './services/legacyMigrationService'
import { agentTaskService } from './services/AgentTaskService'
import type {
    AnnotationChangedEvent
} from '../shared/types/annotations'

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
    restartApp: () => void,
    appThemeService: AppThemeService
): Promise<{ getUpdateWorkBlocker: () => Promise<string | null> }> {
    const historyManager = new HistoryManager(store)
    await historyManager.ready
    const agentSessionService = new AgentSessionService(store, () => getMainWindow()?.webContents ?? null)
    await agentSessionService.init()
    const browserHistoryService = new BrowserHistoryService(dirname(store.path))
    await browserHistoryService.init()
    app.once('will-quit', (event) => {
      event.preventDefault()
      // Agent 清理与历史落盘共用一个退出屏障：两路都结束或共享超时后再退出，
      // 避免任一较快的清理先 app.quit() 截断另一路。
      setTimeout(() => {
        console.warn('[App] Quit cleanup timed out; forcing exit')
        app.exit(0)
      }, 3000)
      void Promise.allSettled([
        agentSessionService.dispose(),
        browserHistoryService.flush()
      ]).finally(() => {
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
    // 站点权限服务（P1-1）：与书签/历史同目录（dataRoot/browser/site-permissions.json），
    // persist:shared 的权限处理器在其 init 完成后安装，保证首个请求即读取到已保存决定。
    const browserSitePermissionService = new BrowserSitePermissionService(dirname(store.path))
    await browserSitePermissionService.init()
    setupSharedSessionPermissions(browserSitePermissionService)
    // 浏览器下载服务（P1-2）：will-download 全局监听在启动早期注册，
    // 保证首个下载不晚于 Agent/批量下载之外的回退路径被接管。
    const browserDownloadService = new BrowserDownloadService(browserUseService)
    browserDownloadService.init()
    const terminalService = new TerminalService()
    app.once('will-quit', () => terminalService.dispose())

    const noteManager = new NoteManager(store)
    setNoteManager(noteManager)
    // 工作区引用计数归零时的统一回收点：noteManager 的工作区级缓存（导图 watcher/
    // 扫描缓存/改名重连索引）随最后一个 owner 注销而释放。
    registerWorkspaceTeardownHook((workspaceRoot) => noteManager.releaseWorkspace(workspaceRoot))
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

    // ---- 数据备份与跨机迁移（backup:*；替代旧 export-cache/import-cache）----
    const backupService = new BackupService(store, historyManager, noteManager)

    // IPC 域注册上下文：在全部服务实例化完成后一次性构建，再按序注册各域。
    // 服务实例化顺序保持拆分前的相对顺序不变（拆分方案 §5）；
    // 注册统一下移至此不迟于任何 renderer 调用（全部同步发生在 IPC 可用之前）。
    // context 增量纪律见 ipc/context.ts 头注释。
    const ipcContext: IpcContext = {
      store,
      getMainWindow,
      openBrowserWindowInternal,
      restartApp,
      browserUseService,
      browserBookmarkService,
      browserHistoryService,
      browserSitePermissionService,
      browserDownloadService,
      noteManager,
      mindmapService,
      mindmapLibrary,
      legacyMigration,
      historyManager,
      backupService,
      appThemeService,
      notesChanged,
      broadcastNotes,
      broadcastAnnotations,
      assertLegacyWritable,
      agentSessionService,
      terminalService,
      taskSplitService
    }
    registerWindowShellIpc(ipcContext)
    registerGenofficeIpc(ipcContext)
    registerBrowserIpc(ipcContext)
    registerMiscIpc(ipcContext)
    registerNotesMindmapIpc(ipcContext)
    registerHistoryBackupIpc(ipcContext)
    registerWorkbenchIpc(ipcContext)
    registerAgentIpc(ipcContext)
    registerAutomationSessionIpc(ipcContext)

    // diffReview 域的变更广播器在此注入（模块级单例接线，不随域文件搬迁）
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

    // diffReview 功能开关读取：接线到 electron-store，默认开启。
    // 关闭期间审阅基线不再捕获、记录读取返回空（渲染层审阅 UI 全部由记录驱动）。
    setDiffReviewEnabledPredicate(() => store.get('agentDiffReviewEnabled', true) === true)

    const getUpdateWorkBlocker = async (): Promise<string | null> => {
        const blockers: string[] = []
        const agentWork = agentSessionService.getActiveWorkSummary()
        const agentParts: string[] = []
        if (agentWork.busySessions > 0) agentParts.push(`${agentWork.busySessions} 个 Agent 会话`)
        if (agentWork.workers > 0) agentParts.push(`${agentWork.workers} 个 Worker`)
        if (agentWork.approvals > 0) agentParts.push(`${agentWork.approvals} 项待审批`)
        if (agentWork.compaction > 0) agentParts.push(`${agentWork.compaction} 个会话正在压缩`)
        if (agentWork.queued > 0) agentParts.push(`${agentWork.queued} 条排队消息`)
        if (agentParts.length > 0) blockers.push(`Agent 正在工作：${agentParts.join('、')}`)

        const backgroundTasks = agentTaskService.getActiveWorkCount()
        if (backgroundTasks > 0) blockers.push(`有 ${backgroundTasks} 个后台任务未完成`)

        const terminals = terminalService.list().length
        if (terminals > 0) blockers.push(`有 ${terminals} 个终端仍打开，请先处理终端`)

        const mindmapTask = mindmapService.getTask()
        if (mindmapTask && !['done', 'error', 'cancelled'].includes(mindmapTask.phase)) {
            blockers.push('思维导图正在生成')
        }

        const taskSplitTask = taskSplitService.getTask()
        if (taskSplitTask && !['done', 'error', 'cancelled'].includes(taskSplitTask.phase)) {
            blockers.push('任务拆解正在生成')
        }

        const activeDownloads = browserDownloadService.list().items.filter(item => item.state === 'progressing').length
        if (activeDownloads > 0) blockers.push(`有 ${activeDownloads} 个网页下载正在进行`)

        if (legacyMigration.isActive()) blockers.push('旧笔记迁移仍在进行')

        return blockers.length > 0 ? blockers.join('；') : null
    }

    return { getUpdateWorkBlocker }
}
