import type { BrowserWindow } from 'electron'
import type Store from 'electron-store'
import type { BrowserBookmarkService } from '../services/BrowserBookmarkService'
import type { BrowserUseService } from '../services/browserUse'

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

    // ---- 服务实例（批次三引入：browser 域消费） ----
    browserUseService: BrowserUseService
    browserBookmarkService: BrowserBookmarkService
}
