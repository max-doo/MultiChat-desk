import type { BrowserWindow } from 'electron'
import type Store from 'electron-store'
import type { BrowserBookmarkService } from '../services/BrowserBookmarkService'
import type { BrowserHistoryService } from '../services/BrowserHistoryService'
import type { BrowserUseService } from '../services/browserUse'
import type { BrowserSitePermissionService } from '../services/BrowserSitePermissionService'
import type { BrowserDownloadService } from '../services/BrowserDownloadService'
import type { NoteManager } from '../noteManager'
import type { MindmapService } from '../services/MindmapService'
import type { MindmapLibraryService } from '../services/mindmapLibraryService'
import type { LegacyMigrationService } from '../services/legacyMigrationService'
import type { HistoryManager } from '../api/historyManager'
import type { BackupService } from '../services/backupService'
import type { AgentSessionService } from '../services/AgentSessionService'
import type { TerminalService } from '../services/TerminalService'
import type { TaskSplitService } from '../services/TaskSplitService'
import type { AnnotationChangedEvent } from '../../shared/types/annotations'
import type { AppThemeService } from '../services/AppThemeService'

/**
 * IPC 域注册上下文：编排器（ipcHandlers.ts）一次性构建，注入各域注册函数。
 *
 * 纪律（docs/design/ipc-handlers-split-plan.md §4）：
 * - 域文件之间禁止互相 import；跨域需要的东西一律经由本接口传递。
 * - 直接 import services/ 层模块单例不属于违规（现状即如此，非拆分引入的新耦合）。
 * - 成员增量必须在该批提交信息中逐条说明理由；成员按预期消费域分组注释。
 */
export interface IpcContext {
    // ---- 入口注入（全部域可用） ----
    store: Store<Record<string, unknown>>
    getMainWindow: () => BrowserWindow | null
    openBrowserWindowInternal: (url: string) => void
    restartApp: () => void

    // ---- 服务实例（browser 域消费） ----
    browserUseService: BrowserUseService
    browserBookmarkService: BrowserBookmarkService
    browserHistoryService: BrowserHistoryService
    browserSitePermissionService: BrowserSitePermissionService
    browserDownloadService: BrowserDownloadService

    // ---- 服务实例（notesMindmap/historyBackup 域消费；
    // noteManager/legacyMigration 亦被 workbench 域按 baseline 既有调用消费） ----
    noteManager: NoteManager
    mindmapService: MindmapService
    mindmapLibrary: MindmapLibraryService
    legacyMigration: LegacyMigrationService
    historyManager: HistoryManager
    backupService: BackupService
    appThemeService: AppThemeService

    // ---- 跨域广播与写入门控 ----
    // notesChanged：workbench 域约 10 处 handler 也消费，故进 context 而非随域私藏
    notesChanged: () => void
    broadcastNotes: (channel: 'notes:changed' | 'mindmaps:task-changed', data?: unknown) => void
    broadcastAnnotations: (event: AnnotationChangedEvent) => void
    assertLegacyWritable: (id?: string) => Promise<void>

    // ---- 服务实例（agent/automationSession 域消费） ----
    agentSessionService: AgentSessionService
    terminalService: TerminalService
    taskSplitService: TaskSplitService
}
