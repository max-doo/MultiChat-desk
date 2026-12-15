// 浏览器面板下载服务（docs/workbench/browser-chrome-parity-dev-plan.md P1-2）
//
// 职责：
// - 监听 persist:shared 的 will-download，只接管来源为浏览器型 webview 的下载：
//   网页直接触发的下载不弹对话框，直接存系统「下载」文件夹，同名自动编号（Chrome 语义）；
// - 与其他下载监听共存：item.getSavePath() 已有值（图片另存为）、生图批量上下文、
//   Agent 写动作观察窗口激活时跳过——「另存为」与 AI 侧下载维持原路径；
// - 内存保存最近 100 条记录（不跨重启持久化），状态跃迁即时推送、进度帧 200ms 节流广播 browser-downloads:changed。
//
// 时序约束：setSavePath 必须在 will-download 监听内同步调用，因此下载目录在 init 时
// 预创建，监听内仅用 existsSync/mkdirSync 兜底；创建失败当次回退系统保存对话框。
import { app, shell, session, webContents, BrowserWindow } from 'electron'
import { existsSync, mkdirSync } from 'fs'
import { basename } from 'path'
import { randomUUID } from 'crypto'
import type { BrowserDownloadItem, BrowserDownloadState, BrowserDownloadsChangedEvent } from '../../shared/types/browserDownloads'
import { safeFileName, uniquePath } from './workbenchDownloadService'
import { hasActiveNativeDownloadContext } from './ImageDownloadService'
import { getWebviewKind } from '../webviewManager'
import type { BrowserUseService } from './browserUse'

const MAX_RECORDS = 100
const BROADCAST_THROTTLE_MS = 200

interface TrackedDownload {
  record: BrowserDownloadItem
  item: Electron.DownloadItem | null
}

export class BrowserDownloadService {
  private readonly items = new Map<string, TrackedDownload>()
  private everHadDownloads = false
  private initialized = false
  private downloadsDir: string | null = null
  private broadcastTimer: NodeJS.Timeout | null = null

  constructor(private readonly browserUseService: BrowserUseService) {}

  public init(): void {
    if (this.initialized) return
    this.initialized = true
    try {
      this.downloadsDir = app.getPath('downloads')
      mkdirSync(this.downloadsDir, { recursive: true })
    } catch {
      this.downloadsDir = null
    }
    session.fromPartition('persist:shared').on('will-download', (_event, item, source) => {
      this.handleWillDownload(item, source)
    })
  }

  /** 同步保证下载目录存在；失败返回 null（当次下载回退系统保存对话框） */
  private ensureDownloadsDirSync(): string | null {
    if (this.downloadsDir && existsSync(this.downloadsDir)) return this.downloadsDir
    try {
      const dir = app.getPath('downloads')
      mkdirSync(dir, { recursive: true })
      this.downloadsDir = dir
      return dir
    } catch {
      return null
    }
  }

  private handleWillDownload(item: Electron.DownloadItem, source: Electron.WebContents | undefined): void {
    try {
      if (!source || source.isDestroyed()) return
      if (source.getType() !== 'webview') return
      if (getWebviewKind(source.id) !== 'browser') return
      // 「另存为」（右键菜单）已指定路径，保留保存对话框语义
      const existingPath = item.getSavePath()
      if (existingPath) return
      // 生图批量下载 / Agent 写动作观察窗口：原有拦截链路优先
      if (hasActiveNativeDownloadContext(source.id)) return
      if (this.browserUseService.isDownloadWatchActive(source.id)) return

      const dir = this.ensureDownloadsDirSync()
      if (!dir) return // 目录不可用：回退 Electron 默认保存对话框

      const fileName = safeFileName(item.getFilename(), item.getURL())
      let target = uniquePath(dir, fileName)
      // 并发同名竞态兜底：进行中的下载已占用的路径不再分配给新下载
      // （uniquePath 只查文件系统，未覆盖尚未落盘的在途项）
      const inFlight = new Set(
        [...this.items.values()]
          .filter((entry) => entry.record.state === 'progressing')
          .map((entry) =>
            process.platform === 'win32' ? entry.record.savePath.toLowerCase() : entry.record.savePath
          )
      )
      if (inFlight.has(process.platform === 'win32' ? target.toLowerCase() : target)) {
        const ext = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.')) : ''
        const stem = ext ? fileName.slice(0, -ext.length) : fileName
        target = uniquePath(dir, `${stem}-${Date.now() % 100000}${ext}`)
      }
      item.setSavePath(target)

      const savedName = basename(target)
      const record: BrowserDownloadItem = {
        id: randomUUID(),
        wcId: source.id,
        url: item.getURL() || '',
        fileName: savedName,
        savePath: target,
        totalBytes: item.getTotalBytes(),
        receivedBytes: 0,
        state: 'progressing',
        startedAt: Date.now(),
        autoRenamed: savedName !== fileName
      }
      const tracked: TrackedDownload = { record, item }
      this.items.set(record.id, tracked)
      this.evictOverflow()
      this.everHadDownloads = true

      item.on('updated', (_e, state) => {
        if (tracked.item !== item) return
        record.receivedBytes = item.getReceivedBytes()
        record.totalBytes = item.getTotalBytes()
        if (state === 'interrupted') {
          record.state = 'interrupted'
          record.completedAt = Date.now()
          tracked.item = null
          this.broadcastNow()
        } else {
          record.state = 'progressing'
          this.scheduleBroadcast()
        }
      })
      item.once('done', (_e, state) => {
        record.receivedBytes = item.getReceivedBytes()
        record.totalBytes = item.getTotalBytes()
        record.state = state as BrowserDownloadState
        record.completedAt = Date.now()
        tracked.item = null
        this.broadcastNow()
      })
      this.broadcastNow()
    } catch (error) {
      console.warn('[browser-dl] will-download 处理失败:', error)
    }
  }

  private evictOverflow(): void {
    while (this.items.size > MAX_RECORDS) {
      const oldestKey = this.items.keys().next().value
      if (oldestKey === undefined) return
      this.items.delete(oldestKey)
    }
  }

  private snapshot(): BrowserDownloadsChangedEvent {
    // 新的在前（气泡列表按时间倒序展示）
    const items = [...this.items.values()].map((entry) => ({ ...entry.record })).reverse()
    return { items, everHadDownloads: this.everHadDownloads }
  }

  private emitSnapshot(): void {
    const payload = this.snapshot()
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
          window.webContents.send('browser-downloads:changed', payload)
        }
      } catch {
        // 单窗口通知失败不阻断其余窗口
      }
    }
  }

  /** 状态跃迁（开始 / 完成 / 中断 / 取消 / 清理）立即广播，避免短时下载被节流合并导致漏弹 */
  private broadcastNow(): void {
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer)
      this.broadcastTimer = null
    }
    this.emitSnapshot()
  }

  /** 仅用于 progressing 进度帧的 200ms 节流广播 */
  private scheduleBroadcast(): void {
    if (this.broadcastTimer) return
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null
      this.emitSnapshot()
    }, BROADCAST_THROTTLE_MS)
  }

  public list(): BrowserDownloadsChangedEvent {
    return this.snapshot()
  }

  public cancel(id: string): boolean {
    const tracked = this.items.get(id)
    if (!tracked || !tracked.item) return false
    try {
      tracked.item.cancel()
      return true
    } catch {
      return false
    }
  }

  /**
   * 重试失败/已取消的下载：原 webContents 存活时经它发起（沿用页面会话与 referer），
   * 否则退回 session.downloadURL——新下载作为新记录进入列表，旧记录移除避免重复行。
   */
  public retry(id: string): boolean {
    const tracked = this.items.get(id)
    if (!tracked) return false
    if (tracked.record.state !== 'cancelled' && tracked.record.state !== 'interrupted') return false
    const url = tracked.record.url
    if (!url) return false
    this.items.delete(id)
    try {
      const source = webContents.fromId(tracked.record.wcId)
      if (source && !source.isDestroyed()) {
        source.downloadURL(url)
      } else {
        session.fromPartition('persist:shared').downloadURL(url)
      }
      this.broadcastNow()
      return true
    } catch {
      return false
    }
  }

  /** 移除单条已结束的下载记录（进行中的不动） */
  public remove(id: string): boolean {
    const tracked = this.items.get(id)
    if (!tracked || tracked.record.state === 'progressing') return false
    this.items.delete(id)
    this.everHadDownloads = this.items.size > 0
    this.broadcastNow()
    return true
  }

  /** 清空已结束的列表（进行中的下载不动）；仅当列表为空时复位 everHadDownloads */
  public clear(): void {
    for (const [id, tracked] of this.items) {
      if (tracked.record.state !== 'progressing') this.items.delete(id)
    }
    this.everHadDownloads = this.items.size > 0
    this.broadcastNow()
  }

  public async openFile(id: string): Promise<boolean> {
    const tracked = this.items.get(id)
    if (!tracked || tracked.record.state !== 'completed') return false
    if (!existsSync(tracked.record.savePath)) return false
    try {
      const result = await shell.openPath(tracked.record.savePath)
      return result === ''
    } catch {
      return false
    }
  }

  public showInFolder(id: string): boolean {
    const tracked = this.items.get(id)
    if (!tracked || !existsSync(tracked.record.savePath)) return false
    try {
      shell.showItemInFolder(tracked.record.savePath)
      return true
    } catch {
      return false
    }
  }

  public async openDownloadsFolder(): Promise<boolean> {
    const dir = this.ensureDownloadsDirSync()
    if (!dir) return false
    try {
      const result = await shell.openPath(dir)
      return result === ''
    } catch {
      return false
    }
  }
}
