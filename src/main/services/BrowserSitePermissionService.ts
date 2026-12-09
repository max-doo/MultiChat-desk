// 浏览器面板站点权限服务（docs/workbench/browser-chrome-parity-dev-plan.md P1-1）
//
// 职责：
// - 按「源 origin + 权限」持久化用户决定（browser-site-permissions.json，与书签/历史同目录）；
// - 管理权限询问的未决请求队列：setPermissionRequestHandler 同步性要求决定了
//   请求以「事件广播 → 渲染层认领 → respond 回执」闭环驱动；
// - webview 跨源导航/销毁时对未决请求执行拒绝兜底（气泡随页面生命周期失效）。
import { mkdir, readFile, rename, stat, writeFile } from 'fs/promises'
import { join } from 'path'
import type {
  BrowserSitePermission,
  BrowserSitePermissionDecision,
  BrowserSitePermissionEntry,
  BrowserPermissionRequest
} from '../../shared/types/browserPermissions'

interface PermissionDocument {
  version: 1
  entries: BrowserSitePermissionEntry[]
  updatedAt: number
}

interface PendingPermissionRequest extends BrowserPermissionRequest {
  callback: (allowed: boolean) => void
  createdAt: number
}

const MAX_PERMISSION_FILE_BYTES = 1024 * 1024

function createDocument(): PermissionDocument {
  return { version: 1, entries: [], updatedAt: Date.now() }
}

export class BrowserSitePermissionService {
  private readonly browserDir: string
  private readonly permissionsPath: string
  private document: PermissionDocument = createDocument()
  private initialized = false
  private persistChain: Promise<void> = Promise.resolve()
  private revision = 0
  private writtenRevision = 0

  /** 未决询问：requestId 键控；同一 wcId+origin+permission 不重复排队 */
  private readonly pending = new Map<string, PendingPermissionRequest>()
  private nextRequestSeq = 0

  constructor(dataRoot: string) {
    this.browserDir = join(dataRoot, 'browser')
    this.permissionsPath = join(this.browserDir, 'site-permissions.json')
  }

  public async init(): Promise<void> {
    if (this.initialized) return
    this.initialized = true
    await mkdir(this.browserDir, { recursive: true }).catch(() => undefined)
    try {
      const fileStat = await stat(this.permissionsPath)
      if (fileStat.isFile() && fileStat.size <= MAX_PERMISSION_FILE_BYTES) {
        const raw = await readFile(this.permissionsPath, 'utf8')
        const parsed = JSON.parse(raw) as PermissionDocument
        if (parsed && Array.isArray(parsed.entries)) {
          this.document = {
            version: 1,
            entries: parsed.entries.filter(
              (entry) =>
                entry &&
                typeof entry.origin === 'string' &&
                typeof entry.permission === 'string' &&
                (entry.decision === 'allow' || entry.decision === 'deny')
            ),
            updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now()
          }
        }
      }
    } catch {
      // 缺失/损坏按空文档起步（损坏文件不覆盖式抢救——权限记录价值低，重建成本可接受）
    }
  }

  private persist(): void {
    this.revision += 1
    const run = this.persistChain.then(async () => {
      if (this.revision === this.writtenRevision) return
      await mkdir(this.browserDir, { recursive: true }).catch(() => undefined)
      this.document.updatedAt = Date.now()
      const temporary = `${this.permissionsPath}.tmp-${process.pid}-${Date.now()}`
      await writeFile(temporary, JSON.stringify(this.document), 'utf8')
      await rename(temporary, this.permissionsPath)
      this.writtenRevision = this.revision
    })
    this.persistChain = run.catch(() => undefined)
  }

  /** 查询某源某权限的已保存决定 */
  public getDecision(origin: string, permission: BrowserSitePermission): BrowserSitePermissionDecision | null {
    const entry = this.document.entries.find(
      (item) => item.origin === origin && item.permission === permission
    )
    return entry?.decision ?? null
  }

  /** 写入/更新决定（respond 与站点设置面板共用） */
  public setDecision(origin: string, permission: BrowserSitePermission, decision: BrowserSitePermissionDecision): void {
    const existing = this.document.entries.find(
      (item) => item.origin === origin && item.permission === permission
    )
    if (existing) {
      if (existing.decision === decision) return
      existing.decision = decision
      existing.updatedAt = Date.now()
    } else {
      this.document.entries.push({ origin, permission, decision, updatedAt: Date.now() })
    }
    this.persist()
  }

  /** 重置某源的全部权限决定（站点设置面板「重置权限」） */
  public resetOrigin(origin: string): void {
    const before = this.document.entries.length
    this.document.entries = this.document.entries.filter((item) => item.origin !== origin)
    if (this.document.entries.length !== before) this.persist()
  }

  public listForOrigin(origin: string): BrowserSitePermissionEntry[] {
    return this.document.entries.filter((item) => item.origin === origin)
  }

  /**
   * 登记一个待询问请求。同一 webview 对同一源同一权限已有未决请求时合并（返回 null 表示去重）。
   * 调用方负责把请求广播给渲染层；超时/导航/销毁由 cancelForWebContents 收口。
   */
  public enqueue(request: Omit<BrowserPermissionRequest, 'requestId'>, callback: (allowed: boolean) => void): PendingPermissionRequest | null {
    for (const item of this.pending.values()) {
      if (
        item.wcId === request.wcId &&
        item.origin === request.origin &&
        item.permission === request.permission
      ) {
        return null
      }
    }
    this.nextRequestSeq += 1
    const entry: PendingPermissionRequest = {
      ...request,
      requestId: `perm-${Date.now()}-${this.nextRequestSeq}`,
      callback,
      createdAt: Date.now()
    }
    this.pending.set(entry.requestId, entry)
    return entry
  }

  /** 渲染层回执：决定落盘并回调原请求；未知 requestId 静默丢弃 */
  public respond(requestId: string, allow: boolean): boolean {
    const entry = this.pending.get(requestId)
    if (!entry) return false
    this.pending.delete(requestId)
    this.setDecision(entry.origin, entry.permission, allow ? 'allow' : 'deny')
    try {
      entry.callback(allow)
    } catch {
      // webContents 竞态销毁时 callback 失效，静默降级
    }
    return true
  }

  /**
   * webview 跨源导航/销毁的兜底：未决请求按拒绝处理。
   * targetOrigin 提供时（主框架导航提交）仅取消源不同的请求——同源 hash/站内导航
   * 不应使气泡失效；省略时（销毁）全部取消。
   */
  public cancelForWebContents(wcId: number, targetOrigin?: string): void {
    for (const [requestId, entry] of this.pending) {
      if (entry.wcId !== wcId) continue
      if (targetOrigin && entry.origin === targetOrigin) continue
      this.pending.delete(requestId)
      try {
        entry.callback(false)
      } catch {
        // 同上
      }
    }
  }
}
