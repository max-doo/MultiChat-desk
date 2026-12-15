// 浏览器面板下载管理共享契约（docs/workbench/browser-chrome-parity-dev-plan.md P1-2）
// 记录由主进程 BrowserDownloadService 在内存中维护（最近 100 条，不跨重启持久化），
// 变更经节流（200ms）以 browser-downloads:changed 推送。

export type BrowserDownloadState = 'progressing' | 'completed' | 'cancelled' | 'interrupted'

export interface BrowserDownloadItem {
  id: string
  /** 发起下载的 webContents id（用于按面板归属弹出气泡） */
  wcId: number
  url: string
  fileName: string
  /** 完整保存路径；未完成时为预期落点 */
  savePath: string
  totalBytes: number
  receivedBytes: number
  state: BrowserDownloadState
  startedAt: number
  /** 进入终态（completed / cancelled / interrupted）时的时间戳 */
  completedAt?: number
  /** 因目标目录已存在同名或并发冲突而自动编号重命名 */
  autoRenamed?: boolean
}

export interface BrowserDownloadsChangedEvent {
  items: BrowserDownloadItem[]
  /** 本次运行是否出现过下载（驱动下载按钮首现）；清空列表后归 false */
  everHadDownloads: boolean
}
