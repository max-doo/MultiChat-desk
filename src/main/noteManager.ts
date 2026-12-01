import { randomUUID, createHash } from 'crypto'
import { isDeepStrictEqual } from 'util'
import type { DataImportResult } from '../shared/types/history'
import { constants } from 'fs'
import { watch, type FSWatcher } from 'fs'
import { copyFile, mkdir, open, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'fs/promises'
import { dirname, join, parse as parsePath } from 'path'
import type Store from 'electron-store'
import type { ConversationNote, ConversationMindmap, NoteConversation, NoteDraft, NoteHighlight, NoteSourceDraft, MindmapGenerationSession, WorkbenchMindmapIndexEntry, MindmapFileState, MindmapFileReason } from '../shared/types/notes'
import { noteConversationKey } from '../shared/utils/noteIdentity'
import { normalizeNoteTranscriptMarkdown, mergeTranscriptSnapshots } from '../shared/utils/noteTranscript'
import { scanMindmapFiles, readMindmapFile, writeMindmapFile, removeMindmapFile, allocateMindmapFileName, renameMindmapFile, rewriteMindmapFileSource, validateImportedBody, mindmapNestedPathOf, type MindmapScanResult, type ScannedMindmapFile } from './services/mindmapFileService'
import { authorizeWorkspaceRoot, canonicalDefaultWorkspacePath } from './services/workbenchService'
import { MINDMAPS_DIR, MINDMAP_FILE_SUFFIX, isMindmapId, parseMindmapFile } from '../shared/utils/mindmapFile'
import { normalizeMindmapNewlines } from '../shared/utils/mindmapEdits'
type LegacyNote = ConversationNote & { snapshot?: string }
type StoredConversation = Omit<Partial<NoteConversation>, 'notes'> & { id: string; notes: LegacyNote[] }

interface MindmapIndex {
  version: 1
  mindmaps: WorkbenchMindmapIndexEntry[]
}

interface MindmapScanCache {
  scan: MindmapScanResult
  expiresAt: number
}

// 外部改动由目录 watcher 置脏，TTL 只兜底漏事件（Windows 上偶发）。
const MINDMAP_SCAN_TTL_MS = 500
// 外部改动通知面板的去抖：批量写入（如多文件复制）只刷新一次。
const MINDMAP_NOTIFY_DEBOUNCE_MS = 300

const normalized = (value: string): string => value.replace(/\s+/g, ' ').trim()
// 工作台文档身份由「工作区 + 相对路径」推导，与对话的 sourceKey 共用一套查找逻辑。
const workbenchRootKey = (workspaceRoot: string): string =>
  process.platform === 'win32' ? workspaceRoot.replace(/\\/g, '/').toLowerCase() : workspaceRoot.replace(/\\/g, '/')
const workbenchSourceKey = (workspaceRoot: string, relativePath: string): string =>
  `workbench:${createHash('sha256').update(`${workbenchRootKey(workspaceRoot)}\n${relativePath}`).digest('hex')}`
export const workbenchContentHash = (content: string): string =>
  createHash('sha256').update(content.replace(/\r\n?/g, '\n')).digest('hex')
export const workbenchBinaryHash = (size: number, mtime: number): string =>
  `binary:${createHash('sha256').update(`${size}:${mtime}`).digest('hex')}`

export class MindmapFileChangedError extends Error {
  constructor(message = '导图文件已在外部修改') {
    super(message)
    this.name = 'MindmapFileChangedError'
  }
}
const BINARY_DOCUMENT_EXTENSIONS = /\.(?:pdf|docx?|docm|pptx?|pptm)$/i
const isBinaryWorkbenchDocument = (relativePath: string): boolean => BINARY_DOCUMENT_EXTENSIONS.test(relativePath)
const newPathFor = (path: string, oldRelativePath: string, newRelativePath: string): string =>
  path === oldRelativePath ? newRelativePath : `${newRelativePath}${path.slice(oldRelativePath.length)}`
const docBaseOf = (relativePath: string): string =>
  relativePath.split('/').pop()?.replace(/\.[^.]+$/, '') || 'mindmap'
const coverage = (snapshot: string, notes: ConversationNote[]): number => {
  const text = normalized(snapshot)
  return notes.filter(note => text.includes(normalized(note.quote))).length
}

export class NoteManager {
  private readonly directory: string
  private cache: Map<string, NoteConversation> | null = null
  private unreadable = false
  private saveQueue: Promise<unknown> = Promise.resolve()
  /** 本轮进程内对账发现的改名映射，供生成中的任务在保存时跟上新路径。 */
  private readonly relinks = new Map<string, string>()
  /**
   * 导图目录扫描缓存：一次画布保存会引发多轮 notes:changed 广播，
   * 每轮都全量扫目录纯属浪费。缓存按工作区根保存上一次扫描结果，
   * 自己的写入就地更新，外部改动由目录 watcher 置脏，另加 TTL 兜底漏事件。
   */
  private readonly mindmapScanCache = new Map<string, MindmapScanCache>()
  /** 逐目录 watcher：递归扫描模式下子目录里的导图也是库成员，Windows recursive 语义未验证，逐层监听。 */
  private readonly mindmapWatchers = new Map<string, Map<string, FSWatcher>>()
  private readonly mindmapNotifyTimers = new Map<string, NodeJS.Timeout>()
  /** 应用自己写过的导图文件 → 写入后的文件指纹；null 表示应用刚删掉它。 */
  private readonly mindmapSelfWrites = new Map<string, Map<string, string | null>>()
  private onMindmapFilesChanged: (() => void) | null = null
  /** 迁移 B 已在哪个根执行过（进程内一次性标记，幂等搬移本身已安全）。 */
  private readonly legacyMindmapDirMigrated = new Set<string>()

  setMindmapFilesChangedHandler(handler: (() => void) | null): void {
    this.onMindmapFilesChanged = handler
  }

  constructor(store: Store<Record<string, unknown>>) {
    this.directory = join(dirname(store.path), 'notes')
    // 全局导图库已并入默认知识库：默认知识库作为 vault 被打开时需要授权，提前注册（幂等）。
    authorizeWorkspaceRoot(canonicalDefaultWorkspacePath())
  }

  /**
   * 全局导图库所在根：以 userData 目录为根、mindmaps 为其子目录，
   * 与 vault 共用同一套扫描/逐目录 watcher/自写指纹机制。
   */
  globalMindmapRoot(): string {
    return canonicalDefaultWorkspacePath()
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.saveQueue.then(operation)
    this.saveQueue = result.then(() => undefined, () => undefined)
    return result
  }

  private file(id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('无效的笔记 ID')
    return join(this.directory, `${id}.json`)
  }

  private async write(conversation: NoteConversation): Promise<void> {
    await mkdir(this.directory, { recursive: true })
    const target = this.file(conversation.id)
    const temporary = `${target}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify(conversation), 'utf8')
      await rename(temporary, target)
      this.cache?.set(conversation.id, structuredClone(conversation))
    } finally { await rm(temporary, { force: true }).catch(() => undefined) }
  }

  private async backup(id: string): Promise<void> {
    try { await copyFile(this.file(id), `${this.file(id)}.migration-backup`, constants.COPYFILE_EXCL) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  }

  /**
   * 补齐迁移前备份：早期迁移只写了 migratedAt，没有留下 .migration-backup。
   * 标记阶段只追加迁移字段，因此去掉这些字段即可还原迁移前的 JSON。
   */
  async ensureMigrationBackup(id: string): Promise<void> {
    const backupPath = `${this.file(id)}.migration-backup`
    try {
      await stat(backupPath)
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    await this.serial(async () => {
      const value = JSON.parse(await readFile(this.file(id), 'utf8')) as StoredConversation
      const { migratedAt: _migratedAt, migratedTo: _migratedTo, migrationBlocked: _migrationBlocked, ...original } = value
      await writeFile(backupPath, JSON.stringify(original), 'utf8')
    })
  }

  private convert(item: StoredConversation): NoteConversation {
    const candidates = [
      { snapshot: item.snapshot || '', updatedAt: item.updatedAt || 0 },
      ...item.notes.map(note => ({ snapshot: note.snapshot || '', updatedAt: note.updatedAt }))
    ].map(candidate => ({ ...candidate, snapshot: normalizeNoteTranscriptMarkdown(candidate.snapshot) })).filter(candidate => candidate.snapshot.trim())
    candidates.sort((a, b) => coverage(b.snapshot, item.notes) - coverage(a.snapshot, item.notes) || b.updatedAt - a.updatedAt || b.snapshot.length - a.snapshot.length)
    const conversation: NoteConversation = {
      version: 2, id: item.id, sourceKey: item.sourceKey || '', platform: item.platform || '',
      title: item.title || '未命名会话', url: item.url || '', updatedAt: item.updatedAt || 0,
      snapshot: candidates[0]?.snapshot || '', snapshotRevision: item.snapshotRevision ?? 1,
      mindmaps: item.mindmaps || [],
      notes: item.notes.map(({ snapshot: _snapshot, ...note }) => note)
    }
    // 工作台来源必须随读盘保留，否则记录会被当成普通对话笔记。
    if (item.workbench) conversation.workbench = item.workbench
    if (typeof item.migratedAt === 'number') conversation.migratedAt = item.migratedAt
    if (typeof item.migratedTo === 'string') conversation.migratedTo = item.migratedTo
    if (item.migrationBlocked) conversation.migrationBlocked = item.migrationBlocked
    return conversation
  }

  /**
   * 迁移专用原始枚举：直接读 JSON，不调用 list()/cachedValues()。
   * 这样不会触发同源合并、quote 去重或自动删除旧文件。
   */
  async rawLegacyRecords(): Promise<Array<{ conversation: NoteConversation; filePath: string }>> {
    await mkdir(this.directory, { recursive: true })
    const files = (await readdir(this.directory)).filter(name => /^[a-f0-9-]{36}\.json$/.test(name))
    const result: Array<{ conversation: NoteConversation; filePath: string }> = []
    for (const name of files) {
      const filePath = join(this.directory, name)
      try {
        const value = JSON.parse(await readFile(filePath, 'utf8')) as StoredConversation
        if (!value?.id || !Array.isArray(value.notes)) continue
        const conversation = this.convert(value)
        // 新版工作台会创建 version:2、无正文/批注/导图的记录（例如打开文档时对账）。
        // 这类记录没有可迁移内容，不能算进“旧笔记待迁移”，否则任务永远无法收敛。
        // 工作台记录的正文以 Markdown 文件为准，snapshot 只是 Phase 2 之前留下的
        // 第二份副本，不能算作迁移资产；否则只剩副本、没有批注/导图的记录会一直
        // 显示为“待迁移”，而实际没有任何东西可迁。
        const hasContent = conversation.workbench
          ? conversation.notes.length > 0 || conversation.mindmaps.length > 0
          : conversation.snapshot.trim().length > 0 ||
            conversation.notes.length > 0 ||
            conversation.mindmaps.length > 0
        if (!hasContent && !conversation.migratedAt && !conversation.migrationBlocked) continue
        result.push({ conversation, filePath })
      } catch {
        console.warn('[Notes] 旧笔记无法解析，迁移跳过:', name)
      }
    }
    return result.sort((a, b) => a.conversation.updatedAt - b.conversation.updatedAt || a.conversation.id.localeCompare(b.conversation.id))
  }

  async markMigrated(id: string, patch: Pick<NoteConversation, 'migratedAt' | 'migratedTo' | 'migrationBlocked'>): Promise<void> {
    return this.serial(async () => {
      // 迁移首次写标记前保留一份原始 JSON；重复迁移不会覆盖已有备份。
      await this.backup(id)
      const filePath = this.file(id)
      const value = JSON.parse(await readFile(filePath, 'utf8')) as StoredConversation
      const next = { ...value, ...patch }
      if (patch.migratedAt !== undefined) delete next.migrationBlocked
      await this.write(next as NoteConversation)
    })
  }

  async clearMigrationBlock(id: string): Promise<void> {
    return this.serial(async () => {
      await this.backup(id)
      const filePath = this.file(id)
      const value = JSON.parse(await readFile(filePath, 'utf8')) as StoredConversation
      delete value.migratedAt
      delete value.migratedTo
      delete value.migrationBlocked
      await this.write(value as NoteConversation)
    })
  }

  private async listUnlocked(): Promise<NoteConversation[]> {
    if (this.cache) return [...this.cache.values()].map(item => structuredClone(item)).sort((a, b) => b.updatedAt - a.updatedAt)
    await mkdir(this.directory, { recursive: true })
    const files = (await readdir(this.directory)).filter(name => /^[a-f0-9-]{36}\.json$/.test(name))
    const items: NoteConversation[] = []
    for (const name of files) {
      let value: StoredConversation
      try {
        value = JSON.parse(await readFile(join(this.directory, name), 'utf8')) as StoredConversation
      } catch { this.unreadable = true; console.error('[Notes] 无法读取笔记文件:', name); continue }
      if (!value || !Array.isArray(value.notes) || !value.id) { this.unreadable = true; continue }
      const item = this.convert(value)
      if (value.version !== 2 || value.notes.some(note => 'snapshot' in note)) {
        // 迁移上线后旧 JSON 不再被读路径自动改写；迁移器会显式备份并标记。
        if (!item.migratedAt && !item.migrationBlocked) {
          await this.backup(item.id)
        }
      }
      items.push(item)
    }
    const groups = new Map<string, NoteConversation>()
    for (const item of items.sort((a, b) => a.updatedAt - b.updatedAt)) {
      let key: string
      if (item.migratedAt || item.migrationBlocked) {
        // 已迁移/阻塞记录在旧页各占一条：同 sourceKey 合并会把后一条记录整条吞掉，
        // 后面的 quote 去重还会把不同 id 的评论合并成一条。
        key = `legacy-record:${item.id}`
      } else if (item.workbench) {
        // 工作台记录不参与同 sourceKey 合并：迁移期会留下同键空壳，合并会 rm 掉其中一条。
        key = `workbench-record:${item.id}`
      } else {
        key = item.sourceKey
        try { if (item.url) key = noteConversationKey(item.url, item.title) } catch { /* 保留旧来源 */ }
      }
      // 已迁移/阻塞记录不再参与合并、去重和磁盘删除，避免迁移后旧页刷新丢数据。
      if (item.migratedAt || item.migrationBlocked) {
        groups.set(key, item)
        continue
      }
      const existing = groups.get(key)
      if (existing) {
        existing.notes.push(...item.notes.filter(note => !existing.notes.some(saved => saved.id === note.id)))
        existing.mindmaps.push(...item.mindmaps.filter(map => !existing.mindmaps.some(saved => saved.id === map.id)))
        this.updateSnapshot(existing, item.snapshot)
        existing.updatedAt = Math.max(existing.updatedAt, item.updatedAt)
        if (item.url.startsWith('https://')) existing.url = item.url
      } else {
        if (!item.workbench && item.sourceKey !== key) item.sourceKey = key
        groups.set(key, item)
      }
    }
    for (const conversation of groups.values()) {
      // 迁移/阻塞记录保持原批注列表，不按 quote 合并，也不拼接评论。
      if (conversation.migratedAt || conversation.migrationBlocked) continue
      const unique = new Map<string, ConversationNote>()
      for (const note of conversation.notes) {
        const key = normalized(note.quote)
        const kept = unique.get(key)
        if (!kept) { unique.set(key, note); continue }
        if (note.comment.trim() && !kept.comment.includes(note.comment.trim())) {
          kept.comment = [kept.comment.trim(), note.comment.trim()].filter(Boolean).join('\n\n')
        }
        kept.updatedAt = Math.max(kept.updatedAt, note.updatedAt)
      }
      if (unique.size !== conversation.notes.length) {
        conversation.notes = [...unique.values()]
      }
    }
    this.cache = new Map([...groups.values()].map(item => [item.id, structuredClone(item)]))
    return [...groups.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  list(): Promise<NoteConversation[]> { return this.serial(() => this.listUnlocked()) }

  private async cachedValues(): Promise<NoteConversation[]> {
    if (!this.cache) await this.listUnlocked()
    return [...(this.cache?.values() || [])]
  }

  private async findSourceUnlocked(sourceKey: string): Promise<NoteConversation | undefined> {
    const item = (await this.cachedValues()).find(value => value.sourceKey === sourceKey)
    return item ? structuredClone(item) : undefined
  }

  private async findWorkbenchUnlocked(workspaceRoot: string, relativePath: string): Promise<NoteConversation | undefined> {
    const root = workbenchRootKey(workspaceRoot)
    const item = (await this.cachedValues()).find(value =>
      value.workbench && workbenchRootKey(value.workbench.workspaceRoot) === root && value.workbench.relativePath === relativePath)
    return item ? structuredClone(item) : undefined
  }

  /**
   * 工作区整体改名或换盘后，旧记录的绝对根路径失效；相对路径仍是稳定身份。
   * 只在「旧根下这篇文档已不存在、且全库恰好一条同相对路径记录」时复用：
   * 两个工作区同时存在且都有这篇文档时不能互相认领，否则会把另一边的记录搬走。
   * 判断到文档而不是根目录：工作区改名后旧目录可能被留成空壳，此时记录仍是孤儿。
   * 仅供需要认领记录的入口使用：普通查找仍按 root 严格匹配，避免跨工作区误命中。
   */
  private async findWorkbenchByPathUnlocked(workspaceRoot: string, relativePath: string, contentHash: string): Promise<NoteConversation | undefined> {
    const samePath = (await this.cachedValues()).filter(value =>
      value.workbench?.relativePath === relativePath &&
      workbenchRootKey(value.workbench.workspaceRoot) !== workbenchRootKey(workspaceRoot) &&
      // 正文也对得上才认领：旧根只是暂时离线（U 盘未插）时，
      // 不能把另一份同名同路径、但内容不同的文档记录搬走。
      (value.workbench.contentHash === contentHash || (!!value.snapshot && workbenchContentHash(value.snapshot) === contentHash)))
    const orphaned: NoteConversation[] = []
    for (const candidate of samePath) {
      // Windows 上「旧目录被改名/搬走」和「盘符未挂载」的文件级 stat 都返回 ENOENT，
      // 不能靠它区分。改为看卷根：卷在线说明旧工作区确实不在了，可以认领；
      // 卷离线（U 盘/网络盘未挂载）则跳过，避免把还在使用的记录搬走。
      const oldRootPath = candidate.workbench!.workspaceRoot
      const volumeRoot = parsePath(oldRootPath).root
      const volume = await stat(volumeRoot).then(
        info => ({ info }),
        () => null
      )
      if (!volume?.info.isDirectory()) continue
      const probe = await stat(join(candidate.workbench!.workspaceRoot, relativePath)).then(
        info => ({ info }),
        (error: NodeJS.ErrnoException) => ({ error })
      )
      if ('info' in probe) {
        if (probe.info.isFile()) continue
        orphaned.push(candidate)
        continue
      }
      // 只有 ENOENT 才能判定「这篇文档在旧根下已不存在」。
      // EACCES 等错误不能当成删除，否则会把还在使用的记录搬走。
      if (probe.error.code === 'ENOENT') orphaned.push(candidate)
    }
    return orphaned.length === 1 ? structuredClone(orphaned[0]) : undefined
  }

  /**
   * 生成期间文档被改名/移动时，记录已被对账改绑到新路径，旧的来源键就找不到了。
   * 直接查对账留下的映射，比用内容猜更准，也不会误挂到同内容的另一篇文档上。
   */
  private async findRelinkedWorkbenchUnlocked(workspaceRoot: string, relativePath: string): Promise<NoteConversation | undefined> {
    const root = workbenchRootKey(workspaceRoot)
    // 连续改名（a→b→c）时沿映射链走到最新路径；visited 防止脏数据成环。
    let current = relativePath
    const visited = new Set([current])
    for (;;) {
      const to = this.relinks.get(`${root}\n${current}`)
      if (!to || visited.has(to)) return undefined
      const found = await this.findWorkbenchUnlocked(workspaceRoot, to)
      if (found) {
        // 链已走到头，顺手把中间步骤收敛到最终路径，避免映射无限增长。
        this.relinks.set(`${root}\n${relativePath}`, to)
        return found
      }
      visited.add(to)
      current = to
    }
  }

  findWorkbenchSource(workspaceRoot: string, relativePath: string): Promise<NoteConversation | undefined> {
    return this.serial(() => this.findWorkbenchUnlocked(workspaceRoot, relativePath))
  }

  // ---- 导图文件（<根>/mindmaps/**/*.mindmap.md；根可以是工作区，也可以是全局库根——物理合并后 = 默认知识库） ----

  private async mindmapScan(workspaceRoot: string): Promise<MindmapScanResult> {
    const key = workbenchRootKey(workspaceRoot)
    if (key === workbenchRootKey(this.globalMindmapRoot())) await this.migrateLegacyGlobalMindmapDir()
    await this.migrateLegacyMindmapDir(workspaceRoot)
    const cached = this.mindmapScanCache.get(key)
    if (cached && cached.expiresAt > Date.now()) return cached.scan
    const scan = await scanMindmapFiles(workspaceRoot)
    this.mindmapScanCache.set(key, { scan, expiresAt: Date.now() + MINDMAP_SCAN_TTL_MS })
    this.syncMindmapWatchers(workspaceRoot, scan.directories)
    return scan
  }

  /**
   * 迁移 B：开发期旧目录 `.multichat/mindmaps` 的文件搬入 `mindmaps/`。
   * rename 移动（跨卷时复制+删除）；文件名冲突时 mtime 较新者占目标名，另一份退 ` (old)` 递增后缀。
   * 幂等：目标目录存在后不再重复；空旧目录直接删除。
   */
  /**
   * 迁移 B/C 共用的移动语义：rename 优先（跨卷回退 copy+rm），目标已存在时
   * mtime 较新者占目标名、另一份退避为 ` (old)`/` (old N)`；两份都保留，零数据销毁。
   * 返回是否成功腾出目标位并完成移动。
   */
  private async moveMindmapFileWithConflict(fromPath: string, targetDir: string, fileName: string): Promise<void> {
    const fallbackName = async (base: string): Promise<string | null> => {
      const stem = base.replace(/\.mindmap\.md$/, '')
      for (let index = 0; index < 100; index += 1) {
        const suffix = index === 0 ? ' (old)' : ` (old ${index + 1})`
        const candidate = join(targetDir, `${stem}${suffix}${MINDMAP_FILE_SUFFIX}`)
        if (!await stat(candidate).catch(() => null)) return candidate
      }
      return null
    }
    const moveFile = async (from: string, to: string): Promise<boolean> => {
      try { await rename(from, to); return true } catch { /* 跨卷回退复制+删除 */ }
      try {
        await copyFile(from, to, constants.COPYFILE_EXCL)
        await rm(from, { force: true })
        return true
      } catch {
        return false
      }
    }
    const target = join(targetDir, fileName)
    const targetStat = await stat(target).catch(() => null)
    const sourceStat = await stat(fromPath).catch(() => null)
    if (!sourceStat?.isFile()) return
    if (targetStat?.isFile()) {
      // 字节相同的两份是纯粹的重复副本（典型来源：旧版本主进程把全局库文件重新落回
      // userData，而迁移 C 早已把原件搬进默认知识库）——没有信息差异，直接清理源副本，
      // 不制造无意义的 (old) 备份。内容有差异时才进入 mtime 冲突裁决。
      try {
        const [fromBody, targetBody] = await Promise.all([
          readFile(fromPath, 'utf8'),
          readFile(target, 'utf8')
        ])
        if (fromBody === targetBody) {
          await rm(fromPath, { force: true })
          return
        }
        // 正文相同、仅 frontmatter 元数据不同（典型：搬入的遗留副本绑着旧式 conversations/ 来源，
        // 目标侧已重新绑定会话 URL）——导图正文没有信息差异，若退避成 (old) 会留下两份同 id 文件，
        // 之后所有写操作都被 duplicate 保护卡死。目标侧保留现行元数据，丢弃搬入副本。
        try {
          const [fromParsed, targetParsed] = [parseMindmapFile(fromBody), parseMindmapFile(targetBody)]
          const sameBody = normalizeMindmapNewlines(fromParsed.body).replace(/\n+$/, '') === normalizeMindmapNewlines(targetParsed.body).replace(/\n+$/, '')
          if (isMindmapId(fromParsed.frontmatter.id) && fromParsed.frontmatter.id === targetParsed.frontmatter.id && sameBody) {
            await rm(fromPath, { force: true })
            return
          }
        } catch {
          // 解析失败按内容不同处理，走冲突裁决
        }
      } catch {
        // 读取失败按内容不同处理，走冲突裁决
      }
      const sourceIsNewer = sourceStat.mtimeMs > targetStat.mtimeMs
      const loserPath = sourceIsNewer ? target : fromPath
      const fallback = await fallbackName(fileName)
      if (!fallback || !await moveFile(loserPath, fallback)) return
      if (!sourceIsNewer) return
    }
    await moveFile(fromPath, target)
  }

  /** 迁移 C 只跑一次（进程级守卫）：旧全局库 userData/mindmaps → 默认知识库 mindmaps/ */
  private legacyGlobalMindmapDirMigrated = false

  /**
   * 迁移 C：全局导图库物理并入默认知识库后，把旧 userData/mindmaps 下的存量导图
   * 搬进默认知识库的 mindmaps/（含子目录结构保留）。冲突语义与迁移 B 一致。
   * 幂等：目录不存在或已搬空即无操作；搬移失败的文件留在旧目录下次重试。
   */
  private async migrateLegacyGlobalMindmapDir(): Promise<void> {
    if (this.legacyGlobalMindmapDirMigrated) return
    this.legacyGlobalMindmapDirMigrated = true
    const legacyDir = join(dirname(this.directory), MINDMAPS_DIR)
    const targetRoot = this.globalMindmapRoot()
    if (legacyDir === join(targetRoot, MINDMAPS_DIR)) return
    // 自底向上搬移 .mindmap.md（保留子目录结构）；rmdir 非递归删除只净空目录，
    // 非空（搬移失败/非导图文件）自然失败保留，零数据销毁。
    const walk = async (dir: string, rel: string): Promise<void> => {
      let entries: import('fs').Dirent[]
      try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
      for (const entry of entries) {
        const entryRel = rel ? `${rel}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          await walk(join(dir, entry.name), entryRel)
          try { await rmdir(join(dir, entry.name)) } catch { /* 非空保留 */ }
          continue
        }
        if (!entry.name.endsWith(MINDMAP_FILE_SUFFIX)) continue
        const targetDir = join(targetRoot, MINDMAPS_DIR, ...(rel ? [rel] : []))
        await mkdir(targetDir, { recursive: true })
        try {
          await this.moveMindmapFileWithConflict(join(dir, entry.name), targetDir, entry.name)
        } catch {
          // 单文件失败不阻塞其他文件
        }
      }
    }
    await walk(legacyDir, '')
    try { await rmdir(legacyDir) } catch { /* 非空或不存在 */ }
  }

  private async migrateLegacyMindmapDir(workspaceRoot: string): Promise<void> {
    const key = workbenchRootKey(workspaceRoot)
    if (this.legacyMindmapDirMigrated.has(key)) return
    this.legacyMindmapDirMigrated.add(key)
    // 源路径保持历史字面量：`.multichat/mindmaps` 是 rebrand 前的真实旧位置；
    // 迁入目标是现行的 `mindmaps/`（原样保留 `.multichat` 才能接住升级用户的存量数据）。
    const legacyDir = join(workspaceRoot, '.multichat', 'mindmaps')
    let entries: string[] = []
    try {
      entries = (await readdir(legacyDir)).filter(name => name.endsWith(MINDMAP_FILE_SUFFIX))
    } catch {
      return
    }
    if (!entries.length) return
    const targetDir = join(workspaceRoot, MINDMAPS_DIR)
    await mkdir(targetDir, { recursive: true })
    for (const name of entries) {
      try {
        await this.moveMindmapFileWithConflict(join(legacyDir, name), targetDir, name)
      } catch {
        // 单文件失败不阻塞其他文件
      }
    }
    // 仅在目录已搬空时删除——非空（未搬动导图/非导图文件）自然失败保留
    try { await rmdir(legacyDir) } catch { /* 非空保留 */ }
  }

  private invalidateMindmapScan(workspaceRoot: string): void {
    this.mindmapScanCache.delete(workbenchRootKey(workspaceRoot))
  }

  /**
   * 按扫描返回的目录清单逐目录监听：外部软件改导图文件（含子目录）时置脏。
   * 每次扫描后调用：新增子目录补挂，消失的目录摘除。
   */
  private syncMindmapWatchers(workspaceRoot: string, directories: string[]): void {
    const key = workbenchRootKey(workspaceRoot)
    const existing = this.mindmapWatchers.get(key) ?? new Map<string, FSWatcher>()
    const wanted = new Set(directories)
    for (const [dirRel, watcher] of existing) {
      if (wanted.has(dirRel)) continue
      existing.delete(dirRel)
      try { watcher.close() } catch { /* 已关闭 */ }
    }
    const onEvent = (): void => {
      this.invalidateMindmapScan(workspaceRoot)
      // 不在这里按时间窗直接丢弃事件：应用写完 10ms 后外部又改了同一文件时，
      // 事件同样落在窗口里，会被一起吞掉。改为去抖后再读盘，逐文件比内容。
      const timer = this.mindmapNotifyTimers.get(key)
      if (timer) clearTimeout(timer)
      this.mindmapNotifyTimers.set(key, setTimeout(() => {
        this.mindmapNotifyTimers.delete(key)
        void this.notifyExternalMindmapChange(workspaceRoot)
      }, MINDMAP_NOTIFY_DEBOUNCE_MS))
    }
    for (const dirRel of directories) {
      if (existing.has(dirRel)) continue
      try {
        const watcher = watch(join(workspaceRoot, dirRel), { persistent: false }, onEvent)
        watcher.on('error', () => {
          existing.delete(dirRel)
          try { watcher.close() } catch { /* 已关闭 */ }
        })
        existing.set(dirRel, watcher)
      } catch {
        // 目录不可监听（被删/权限）：TTL 兜底。
      }
    }
    if (existing.size) this.mindmapWatchers.set(key, existing)
    else this.mindmapWatchers.delete(key)
  }

  releaseWorkspace(workspaceRoot: string): void {
    if (!workspaceRoot) return
    const key = workbenchRootKey(workspaceRoot)
    const timer = this.mindmapNotifyTimers.get(key)
    if (timer) {
      clearTimeout(timer)
      this.mindmapNotifyTimers.delete(key)
    }
    const watchers = this.mindmapWatchers.get(key)
    if (watchers) {
      this.mindmapWatchers.delete(key)
      for (const watcher of watchers.values()) {
        try { watcher.close() } catch { /* 已关闭 */ }
      }
    }
    this.mindmapScanCache.delete(key)
    this.mindmapSelfWrites.delete(key)
    const relinkPrefix = `${key}\n`
    for (const relinkKey of this.relinks.keys()) {
      if (relinkKey.startsWith(relinkPrefix)) {
        this.relinks.delete(relinkKey)
      }
    }
  }

  async hasWorkbenchRecords(workspaceRoot: string): Promise<boolean> {
    if (!workspaceRoot) return false
    const root = workbenchRootKey(workspaceRoot)
    if (this.cache) {
      for (const value of this.cache.values()) {
        if (value.workbench && workbenchRootKey(value.workbench.workspaceRoot) === root) {
          return true
        }
      }
      return false
    }
    return this.serial(async () => {
      const values = await this.cachedValues()
      return values.some(
        value => value.workbench && workbenchRootKey(value.workbench.workspaceRoot) === root
      )
    })
  }

  shutdownMindmapWatchers(): void {
    for (const timer of this.mindmapNotifyTimers.values()) clearTimeout(timer)
    this.mindmapNotifyTimers.clear()
    for (const watchers of this.mindmapWatchers.values()) {
      for (const watcher of watchers.values()) {
        try { watcher.close() } catch { /* 已关闭 */ }
      }
    }
    this.mindmapWatchers.clear()
    this.mindmapScanCache.clear()
    this.mindmapSelfWrites.clear()
  }

  private async writeMindmap(workspaceRoot: string, fileName: string, fields: { id: string; source: string; title: string; platform?: string; updatedAt?: number; extras?: string[] }, body: string): Promise<string> {
    return this.withSelfWrite(workspaceRoot, async () => {
      const result = await writeMindmapFile(workspaceRoot, fileName, fields, body)
      this.invalidateMindmapScan(workspaceRoot)
      await this.recordSelfWrite(workspaceRoot, result, 'file')
      return result
    })
  }

  private async rewriteMindmapSource(workspaceRoot: string, relativePath: string, next: { source: string; title?: string }): Promise<string> {
    return this.withSelfWrite(workspaceRoot, async () => {
      const result = await rewriteMindmapFileSource(workspaceRoot, relativePath, next)
      this.invalidateMindmapScan(workspaceRoot)
      await this.recordSelfWrite(workspaceRoot, relativePath, 'file')
      return result
    })
  }

  private async renameMindmap(workspaceRoot: string, fromRelativePath: string, toFileName: string): Promise<string> {
    return this.withSelfWrite(workspaceRoot, async () => {
      const result = await renameMindmapFile(workspaceRoot, fromRelativePath, toFileName)
      this.invalidateMindmapScan(workspaceRoot)
      await this.recordSelfWrite(workspaceRoot, fromRelativePath, null)
      await this.recordSelfWrite(workspaceRoot, result, 'file')
      return result
    })
  }

  private async removeMindmap(workspaceRoot: string, relativePath: string): Promise<void> {
    return this.withSelfWrite(workspaceRoot, async () => {
      await removeMindmapFile(workspaceRoot, relativePath)
      this.invalidateMindmapScan(workspaceRoot)
      await this.recordSelfWrite(workspaceRoot, relativePath, null)
    })
  }

  /**
   * 应用内写导图后补建 watcher（首次写入会创建目录），并让调用方接着记账。
   *
   * 不能用时间窗抑制自写事件：应用写完几百毫秒内用户在外部又改同一文件，
   * 事件同样落在窗口里，会被误当成自写吞掉，面板就一直停在旧内容。
   * 现在改为写后记录文件指纹，watcher 事件到达时逐个比对。
   */
  private async withSelfWrite<T>(workspaceRoot: string, operation: () => Promise<T>): Promise<T> {
    const result = await operation()
    // 首次写入会创建目录，此前 watcher 建不起来；按重扫后的目录清单补挂。
    const scan = await scanMindmapFiles(workspaceRoot).catch(() => null)
    if (scan) this.syncMindmapWatchers(workspaceRoot, scan.directories)
    return result
  }

  private async recordSelfWrite(workspaceRoot: string, relativePath: string, hash: string | null | 'file'): Promise<void> {
    const resolved = hash === 'file' ? await this.mindmapFileStamp(workspaceRoot, relativePath) : hash
    const key = workbenchRootKey(workspaceRoot)
    const entries = this.mindmapSelfWrites.get(key) ?? new Map<string, string | null>()
    entries.set(relativePath, resolved)
    this.mindmapSelfWrites.set(key, entries)
  }

  /**
   * 导图文件的内容指纹：大小 + mtime + 快速内容哈希。
   * 只读首尾各 4KB：导图正文长度有限，抽样足以区分“外部改写”与“同一次写入的重复事件”；
   * 外部编辑器用“临时文件 + 原子替换”时 mtime 可能不变，内容抽样用于兜底。
   */
  private async mindmapFileStamp(workspaceRoot: string, relativePath: string): Promise<string | null> {
    try {
      const info = await stat(join(workspaceRoot, relativePath))
      if (!info.isFile()) return null
      const handle = await open(join(workspaceRoot, relativePath), 'r')
      try {
        const sample = Buffer.alloc(Math.min(info.size, 8192))
        if (sample.length) {
          const head = Math.min(4096, sample.length)
          await handle.read(sample, 0, head, 0)
          if (sample.length > head) await handle.read(sample, head, sample.length - head, Math.max(0, info.size - (sample.length - head)))
        }
        return `${info.size}:${info.mtimeMs}:${createHash('sha256').update(sample).digest('hex').slice(0, 16)}`
      } finally {
        await handle.close()
      }
    } catch {
      return null
    }
  }

  /**
   * watcher 去抖后判断这次目录变化是否全部来自应用自身。
   * 逐文件比对大小 + mtime：只要有一份与应用写下的不同，或出现未记录的新文件，就广播刷新。
   * 目录最多 500 个文件，且只在防抖后的事件里执行，成本可忽略。
   */
  private async notifyExternalMindmapChange(workspaceRoot: string): Promise<void> {
    const key = workbenchRootKey(workspaceRoot)
    const records = this.mindmapSelfWrites.get(key)
    // 递归枚举整树：子目录里的导图同样是库成员，外部在子目录新建/修改也要感知。
    const present = new Set<string>()
    const collect = async (relativeDir: string, depth: number): Promise<void> => {
      if (depth > 8) return
      let inner: import('fs').Dirent[]
      try {
        inner = await readdir(join(workspaceRoot, relativeDir), { withFileTypes: true })
      } catch {
        return
      }
      for (const item of inner) {
        if (item.isFile() && item.name.endsWith(MINDMAP_FILE_SUFFIX)) present.add(`${relativeDir}/${item.name}`)
        else if (item.isDirectory()) await collect(`${relativeDir}/${item.name}`, depth + 1)
      }
    }
    await collect(MINDMAPS_DIR, 0)
    let changed = !records || records.size === 0
    // 首次见到的文件：这次广播出去，同时记下当前指纹，之后同一文件再变才继续提示。
    let unseen = false
    if (!changed && records) {
      for (const [relativePath, stamp] of records) {
        const exists = present.has(relativePath)
        // 应用删除的文件又出现，或应用写入的文件消失：都是外部改动。
        if (stamp === null) {
          if (exists) { changed = true; break }
          // 应用删掉的文件仍然不存在：这一条不是外部改动，继续检查其余文件，
          // 否则同一去抖窗口里「删 A + 外部改 B」会因先命中 A 而漏掉 B。
          continue
        }
        if (!exists) { changed = true; break }
        if (await this.mindmapFileStamp(workspaceRoot, relativePath) !== stamp) { changed = true; break }
      }
    }
    if (!changed && records) {
      for (const relativePath of present) {
        if (!records.has(relativePath)) { unseen = true; break }
      }
      if (unseen) changed = true
    }
    // 比对完把记录收敛成“磁盘当前快照”：同一次改动只广播一次，
    // 后续事件只有文件真的再变才会再次命中。应用删掉的文件不再占位。
    const kept = new Map<string, string | null>()
    for (const relativePath of present) {
      kept.set(relativePath, await this.mindmapFileStamp(workspaceRoot, relativePath))
    }
    if (kept.size) this.mindmapSelfWrites.set(key, kept)
    else this.mindmapSelfWrites.delete(key)
    if (changed) this.onMindmapFilesChanged?.()
  }

  /**
   * 由导图文件直接派生索引视图。
   *
   * 文件是唯一权威：每个 `.mindmap.md` 就是一条索引项，不再有 index.json。
   * 导图目录里没有对应文件时，该导图就不存在——这也是「删文件即删导图」的语义。
   * 同 id 多文件会派生多条，状态查询据此报 duplicate。
   */
  private async workbenchIndex(workspaceRoot: string): Promise<{ index: MindmapIndex; scan: MindmapScanResult }> {
    const scan = await this.mindmapScan(workspaceRoot)
    // 同一 id 出现多份文件时只派生一条（取 mtime 最新的一份），避免面板出现重复项。
    // 重复本身由 workbenchMindmapFileStatus 依据 scan.files 报 invalid(duplicate)。
    const byId = new Map<string, (typeof scan.files)[number]>()
    for (const file of scan.files) {
      const kept = byId.get(file.id)
      if (!kept || (file.mtimeMs ?? 0) > (kept.mtimeMs ?? 0)) byId.set(file.id, file)
    }
    const index: MindmapIndex = {
      version: 1,
      mindmaps: [...byId.values()].map(file => ({
        id: file.id,
        source: file.source || '',
        title: file.title || '未命名导图',
        markdown: file.body,
        fileSync: { relativePath: file.relativePath },
        platform: file.platform,
        // 版本戳优先用 frontmatter，外部软件新建或改写、没有该字段时退回 mtime。
        // 不能把 mtime 也参与取大：写入后 mtime 常比 frontmatter 晚几毫秒，会让下一次保存误判成并发修改。
        updatedAt: file.updatedAt ?? Math.round(file.mtimeMs ?? 0)
      }))
    }
    return { index, scan }
  }

  /** 与 serial 串行的索引读取：IPC/面板统一走这里，避免与迁移/导出交错。 */
  workbenchIndexQueued(workspaceRoot: string): Promise<{ index: MindmapIndex; scan: MindmapScanResult }> {
    return this.serial(() => this.workbenchIndex(workspaceRoot))
  }

  /**
   * 把一份导图落成文件：已有同 id 文件就覆盖它，否则按文档名分配新文件名。
   * 返回文件的相对路径；导图文件本身就是索引项，不需要额外写索引。
   */
  private async materializeMindmap(
    workspaceRoot: string,
    entry: { id: string; source: string; title: string; markdown: string; updatedAt?: number; platform?: string },
  ): Promise<string> {
    // 低频率操作（生成、复制、迁移）直接读盘，避免缓存里漏掉刚由外部软件写入的同 id 文件。
    this.invalidateMindmapScan(workspaceRoot)
    const scan = await this.mindmapScan(workspaceRoot)
    const sameId = scan.files.filter(file => file.id === entry.id)
    if (sameId.length > 1) throw new Error('目录里有多份同 id 导图文件，请先清理')
    const fileName = sameId.length === 1
      ? mindmapNestedPathOf(sameId[0].relativePath)
      : null
    // 文档导图沿用文档名；会话/独立导图的 source 是 URL 或空，用标题做文件名。
    const stem = entry.source && !/^https?:\/\//.test(entry.source) ? docBaseOf(entry.source) : entry.title
    const target = fileName ?? await allocateMindmapFileName(workspaceRoot, stem, entry.id)
    return this.writeMindmap(
      workspaceRoot,
      target,
      { id: entry.id, source: entry.source, title: entry.title, platform: entry.platform, updatedAt: entry.updatedAt ?? Date.now() },
      entry.markdown
    )
  }

  private async workbenchMindmapsFor(workspaceRoot: string, relativePath: string): Promise<ConversationMindmap[]> {
    const { index } = await this.workbenchIndex(workspaceRoot)
    return index.mindmaps
      .filter(entry => entry.source === relativePath)
      .map(entry => ({
        id: entry.id,
        title: entry.title,
        markdown: entry.markdown,
        platform: '工作台',
        sourceRevision: 0,
        createdAt: entry.updatedAt,
        updatedAt: entry.updatedAt,
        source: entry.source,
        fileSync: entry.fileSync
      }))
  }

  findSource(sourceKey: string): Promise<NoteConversation | undefined> { return this.serial(() => this.findSourceUnlocked(sourceKey)) }

  get(id: string): Promise<NoteConversation> { return this.serial(() => this.readWithMindmaps(id)) }

  // 工作台导图由工作台面板自行读取；不混入对话笔记列表，避免“工作台”出现在平台筛选中。
  summaries(query = ''): Promise<NoteConversation[]> {
    return this.serial(async () => (await this.cachedValues()).filter(item => !item.workbench).filter(item => !query.trim() || [item.title, item.platform, ...item.notes.flatMap(note => [note.quote, note.comment]), ...item.mindmaps.flatMap(map => [map.title, map.markdown])].some(text => text.toLowerCase().includes(query.trim().toLowerCase()))).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)).map(item => ({ ...item, snapshot: '', mindmaps: item.mindmaps.map(map => ({ ...map, markdown: '' })) })))
  }

  async exportAll(): Promise<NoteConversation[]> {
    const values = await this.list()
    if (this.unreadable) throw new Error('存在无法读取的笔记文件，请修复后再备份')
    return values
  }

  validateImport(values: unknown): NoteConversation[] {
    if (!Array.isArray(values)) throw new Error('笔记备份必须为数组')
    const items = values.map(value => {
      if (!value || typeof value !== 'object') throw new Error('笔记格式无效')
      const item = value as NoteConversation
      this.file(item.id)
      if (item.version !== 2 || typeof item.sourceKey !== 'string' || typeof item.platform !== 'string' || typeof item.title !== 'string' || typeof item.url !== 'string' || typeof item.snapshot !== 'string' || item.snapshot.length > 20_000_000 || !Number.isFinite(item.updatedAt) || !Number.isFinite(item.snapshotRevision) || !Array.isArray(item.notes) || !Array.isArray(item.mindmaps)) throw new Error('笔记备份格式无效')
      if (!item.notes.every(note => note && typeof note.id === 'string' && typeof note.quote === 'string' && typeof note.comment === 'string' && note.anchor && ['exact', 'prefix', 'suffix'].every(key => typeof note.anchor[key as keyof typeof note.anchor] === 'string') && Number.isFinite(note.createdAt) && Number.isFinite(note.updatedAt))) throw new Error('批注备份格式无效')
      if (!item.mindmaps.every(map => map && typeof map.id === 'string' && typeof map.title === 'string' && typeof map.markdown === 'string' && map.markdown.length <= 200_000 && typeof map.platform === 'string' && Number.isFinite(map.sourceRevision) && Number.isFinite(map.createdAt) && Number.isFinite(map.updatedAt))) throw new Error('导图备份格式无效')
      for (const map of item.mindmaps) {
        const binding = map.generationSession
        if (binding !== undefined && (!binding || typeof binding !== 'object' || typeof binding.platformId !== 'string' || !binding.platformId || binding.platformId.length > 200 || (binding.conversationUrl !== undefined && (typeof binding.conversationUrl !== 'string' || binding.conversationUrl.length > 4000 || !/^https:\/\//.test(binding.conversationUrl))))) throw new Error('生成会话绑定格式无效')
        const scope = map.workbenchScope
        if (scope !== undefined && (!scope || (scope.scope !== 'document' && scope.scope !== 'selection') || typeof scope.contentHash !== 'string' || (scope.selectionText !== undefined && typeof scope.selectionText !== 'string') || (scope.headingPath !== undefined && (!Array.isArray(scope.headingPath) || scope.headingPath.some(part => typeof part !== 'string'))))) throw new Error('导图来源范围格式无效')
      }
      const workbench = item.workbench
      if (workbench !== undefined && (!workbench || typeof workbench.workspaceRoot !== 'string' || !workbench.workspaceRoot || typeof workbench.relativePath !== 'string' || !workbench.relativePath || typeof workbench.contentHash !== 'string')) throw new Error('工作台来源格式无效')
      return structuredClone(item)
    })
    if (new Set(items.map(item => item.id)).size !== items.length || new Set(items.map(item => item.sourceKey)).size !== items.length) throw new Error('备份存在重复笔记 ID 或来源')
    return items
  }

  import(values: unknown, overwrite = false): Promise<DataImportResult> {
    return this.serial(async () => {
      const items = this.validateImport(values)
      const local = await this.listUnlocked()
      const result: DataImportResult = { added: 0, unchanged: 0, conflicts: 0 }
      for (const item of items) {
        const existing = local.find(saved => saved.id === item.id || saved.sourceKey === item.sourceKey)
        if (existing && isDeepStrictEqual(existing, item)) { result.unchanged++; continue }
        if (existing) {
          result.conflicts++
          if (!overwrite || existing.id !== item.id || existing.sourceKey !== item.sourceKey) continue
        } else result.added++
        await this.write(item)
      }
      return result
    })
  }

  async anchorsForUrl(url: string): Promise<NoteHighlight[]> {
    const source = new URL(url)
    return (await this.list()).filter(item => {
      try { return new URL(item.url).origin === source.origin && noteConversationKey(item.url, item.title) === noteConversationKey(url, item.title) }
      catch { return false }
    }).flatMap(item => item.notes.map(note => ({ id: note.id, conversationId: item.id, quote: note.quote, anchor: note.anchor, comment: note.comment })))
  }

  private updateSnapshot(conversation: NoteConversation, snapshot: string): void {
    const captured = normalizeNoteTranscriptMarkdown(snapshot)
    if (!captured) return
    // 并集合并：DOM 采集不稳定（虚拟化窗口、报告折叠态），单次采集经常比
    // 历史快照短。按块并集后 merged 必然覆盖双方全部内容，旧的「较短即拒绝」
    // 守卫结构性失效——数据不丢，新轮次也能进快照。
    const next = conversation.snapshot ? mergeTranscriptSnapshots(conversation.snapshot, captured) : captured
    if (!next || next === conversation.snapshot) return
    conversation.snapshot = next
    conversation.snapshotRevision += 1
  }

  private async sourceUnlocked(draft: NoteSourceDraft): Promise<NoteConversation> {
    if (!draft?.snapshot?.trim() || !draft.url?.startsWith('https://') || typeof draft.title !== 'string' || typeof draft.platform !== 'string') throw new Error('对话内容或来源无效')
    if (draft.snapshot.length > 20_000_000) throw new Error('对话内容过大，未保存')
    const sourceKey = noteConversationKey(draft.url, draft.title)
    const parsed = new URL(draft.url)
    if ((parsed.pathname === '/' || /^\/(?:app|chat)\/?$/.test(parsed.pathname)) && !parsed.search && /^(?:chatgpt|claude|gemini|grok|deepseek|kimi|豆包|千问|元宝|new chat|新对话)(?:\s*[-–|].*)?$/i.test(draft.title.trim())) {
      throw new Error('当前页面尚未形成可识别的会话，请先在网页中完成一次对话')
    }
    const now = Date.now()
    const conversation = await this.findSourceUnlocked(sourceKey) || {
      version: 2 as const, id: randomUUID(), sourceKey, platform: draft.platform, title: draft.title,
      url: draft.url, updatedAt: now, notes: [], mindmaps: [], snapshot: '', snapshotRevision: 0
    }
    this.updateSnapshot(conversation, draft.snapshot)
    conversation.platform = draft.platform
    conversation.title = draft.title
    conversation.url = draft.url
    conversation.updatedAt = now
    return conversation
  }

  // 生成前只准备输入；快照和导图在生成成功后一起写入。
  prepareSource(draft: NoteSourceDraft): Promise<NoteConversation> { return this.serial(() => this.sourceUnlocked(draft)) }

  /**
   * 取或建一篇工作台文档的来源记录。
   * 文档可以随意删减内容，所以这里不走 updateSnapshot 的「只增不减」保护，直接替换正文。
   */
  prepareWorkbenchSource(workspaceRoot: string, relativePath: string, title: string, content: string, fingerprint?: { size: number; mtime: number }, contentHash?: string): Promise<NoteConversation> {
    return this.serial(async () => {
      if (!workspaceRoot || !relativePath) throw new Error('工作台文档路径无效')
      const hash = contentHash || workbenchContentHash(content)
      // 工作区换盘/改名后旧记录的根路径失效，按相对路径认领唯一一条孤儿记录。
      const existing = await this.findWorkbenchUnlocked(workspaceRoot, relativePath) ??
        await this.findWorkbenchByPathUnlocked(workspaceRoot, relativePath, hash)
      if (existing) {
        const previous = existing.workbench!
        // Phase 2 起工作台记录不再保存第二份正文；正文以 Markdown 文件为准。
        const contentChanged = previous.contentHash !== hash
        const titleChanged = existing.title !== title
        // 工作台导图以文件为唯一权威；持久化 mindmaps 只可能来自从未发布版本的
        // 开发期残留，不再参与任何读取，直接清空避免脏数据影响对账。
        if (existing.mindmaps.length) existing.mindmaps = []
        // 大小与 mtime 也参与比对：生成导图时会带 stat 进来，值没变就不重复落盘。
        const metaChanged =
          previous.contentHash !== hash ||
          workbenchRootKey(previous.workspaceRoot) !== workbenchRootKey(workspaceRoot) ||
          previous.relativePath !== relativePath ||
          (fingerprint !== undefined && (previous.size !== fingerprint.size || previous.mtime !== fingerprint.mtime))
        // Phase 2 起工作台记录不再保存第二份正文：即使这次没有变化，
        // 也要把历史遗留的 snapshot 清掉后再返回。
        const hadSnapshot = Boolean(existing.snapshot)
        existing.snapshot = ''
        if (!contentChanged && !metaChanged && !titleChanged) {
          if (hadSnapshot) await this.write(existing)
          return existing
        }
        existing.workbench = {
          ...previous,
          workspaceRoot,
          relativePath,
          contentHash: hash,
          ...(fingerprint ?? {})
        }
        // 换盘/改名后来源键也必须跟着换：其他入口仍按 sourceKey 找这条记录，
        // 只改 workspaceRoot 会留下一条「能找到文件、找不到记录」的半失联状态。
        if (workbenchRootKey(previous.workspaceRoot) !== workbenchRootKey(workspaceRoot)) {
          existing.sourceKey = workbenchSourceKey(workspaceRoot, relativePath)
        }
        if (contentChanged) existing.snapshotRevision += 1
        if (titleChanged) existing.title = title
        if (contentChanged || titleChanged) existing.updatedAt = Date.now()
        await this.write(existing)
        return existing
      }
      const now = Date.now()
      const conversation: NoteConversation = {
        version: 2,
        id: randomUUID(),
        sourceKey: workbenchSourceKey(workspaceRoot, relativePath),
        platform: '工作台',
        title,
        url: '',
        updatedAt: now,
        snapshot: '',
        snapshotRevision: 1,
        notes: [],
        mindmaps: [],
        workbench: { workspaceRoot, relativePath, contentHash: hash, ...fingerprint }
      }
      await this.write(conversation)
      return conversation
    })
  }

  rekeyWorkbenchSource(workspaceRoot: string, oldRelativePath: string, newRelativePath: string): Promise<{ moved: number; mindmapRenames: Array<{ from: string; to: string }> }> {
    return this.serial(async () => {
      const root = workbenchRootKey(workspaceRoot)
      const oldPrefix = `${oldRelativePath}/`
      const matches = (await this.cachedValues()).filter(value =>
        value.workbench &&
        workbenchRootKey(value.workbench.workspaceRoot) === root &&
        (value.workbench.relativePath === oldRelativePath || value.workbench.relativePath.startsWith(oldPrefix)))
      let moved = 0
      for (const item of matches) {
        const next = newPathFor(item.workbench!.relativePath, oldRelativePath, newRelativePath)
        if (next === item.workbench!.relativePath) continue
        item.workbench = { ...item.workbench!, relativePath: next }
        item.sourceKey = workbenchSourceKey(workspaceRoot, next)
        // 记录标题就是文件名，跟着改，避免面板继续显示旧名。
        item.title = next.split('/').pop() || item.title
        await this.write(item)
        moved++
      }
      // 导图文件跟随改绑：source 从旧路径换到新路径。
      const mindmapRenames = await this.rekeyMindmapSources(workspaceRoot, oldRelativePath, newRelativePath)
      return { moved, mindmapRenames }
    })
  }

  /**
   * 文档改名后迁移导图文件：
   * source 等于旧路径/在旧目录前缀下的导图，frontmatter.source 与文件名一起改。
   * 同 id 有多份文件时整项跳过，留给用户先清理重复。
   */
  private async rekeyMindmapSources(workspaceRoot: string, oldRelativePath: string, newRelativePath: string): Promise<Array<{ from: string; to: string }>> {
    const renames: Array<{ from: string; to: string }> = []
    const { index, scan } = await this.workbenchIndex(workspaceRoot)
    const oldPrefix = `${oldRelativePath}/`
    const touched = index.mindmaps.filter(entry =>
      entry.source === oldRelativePath || entry.source.startsWith(oldPrefix))
    if (!touched.length) return renames
    let changed = false
    for (const entry of touched) {
      const nextSource = entry.source === oldRelativePath
        ? newRelativePath
        : `${newRelativePath}${entry.source.slice(oldRelativePath.length)}`
      // 按每张导图自己的新来源算文件名：重命名整个目录时，
      // 子文档的导图不能统一退化成「文件夹名 (2)」。
      const newDocBase = docBaseOf(nextSource)
      // 只处理「文件与索引绑定一致」的条目；待确认的跳过。
      let canRewriteFile = false
      if (entry.fileSync) {
        // 按 fileSync 读文件：id 与 source 都要一致，防止把被替换/被改绑的文件改写。
        const file = await this.readFileAtPath(workspaceRoot, entry.fileSync.relativePath).catch(() => null)
        if (!file) {
          // 指针失效：按 id 在同目录找。唯一一份且正文一致 → 认领（文件被外部改名）；
          // 一份都没有 → 文件确实不存在，跳过；多份 → 有歧义，整项跳过。
          const sameId = scan.files.filter(f => f.id === entry.id)
          if (sameId.length === 0) {
            // 无文件可改。
          } else if (sameId.length === 1 && this.mindmapBodyEquals(entry, sameId[0].body)) {
            entry.fileSync = { relativePath: sameId[0].relativePath }
            canRewriteFile = true
          } else {
            continue
          }
        } else {
          // 文件已被替换/改绑时不收敛；正文是否被外部改过由 save 的 expectedMarkdown 判定，
          // 这里只改 frontmatter.source 与文件名，不会碰正文。
          if (file.id !== entry.id || file.source !== entry.source) continue
          if (scan.files.filter(f => f.id === entry.id).length > 1) continue
          canRewriteFile = true
        }
      }
      if (!canRewriteFile || !entry.fileSync) continue
      // 文件存在时把 frontmatter.source 与文件名一起改。
      try {
        const file = await this.readFileAtPath(workspaceRoot, entry.fileSync.relativePath)
        if (!file) continue
        const newName = await allocateMindmapFileName(workspaceRoot, newDocBase, entry.id)
        const fromPath = entry.fileSync.relativePath
        if (file.relativePath === `${MINDMAPS_DIR}/${newName}`) {
          await this.rewriteMindmapSource(workspaceRoot, fromPath, { source: nextSource })
        } else {
          await this.rewriteMindmapSource(workspaceRoot, fromPath, { source: nextSource })
          const renamedTo = await this.renameMindmap(workspaceRoot, fromPath, newName)
          // 级联改名已发生：已打开的导图标签需要同步重映射，随调用链回执给渲染层。
          if (renamedTo !== fromPath) renames.push({ from: fromPath, to: renamedTo })
        }
        entry.fileSync = { relativePath: `${MINDMAPS_DIR}/${newName}` }
        changed = true
      } catch (error) {
        console.warn('[MindmapIndex] 导图改名失败:', entry.fileSync.relativePath, error)
      }
    }
    if (changed) this.invalidateMindmapScan(workspaceRoot)
    return renames
  }

  /**
   * 保存成功后同步哈希与大小/mtime，供外部改名判定使用。
   * 只更新已存在的记录：没生成过导图的文档不因为一次保存就多出一条笔记。
   * 不动快照与修订号：保存很频繁，推进快照会让导图面板反复刷新；
   * 生成导图时 prepareWorkbenchSource 会用当时的正文补上快照。
   */
  refreshWorkbenchSource(
    workspaceRoot: string,
    relativePath: string,
    content: string,
    fingerprint?: { size: number; mtime: number }
  ): Promise<boolean> {
    return this.serial(async () => {
      const existing = await this.findWorkbenchUnlocked(workspaceRoot, relativePath)
      if (!existing?.workbench) return false
      const hash = workbenchContentHash(content)
      const metaChanged =
        existing.workbench.contentHash !== hash ||
        (fingerprint !== undefined && (existing.workbench.size !== fingerprint.size || existing.workbench.mtime !== fingerprint.mtime))
      if (!metaChanged) return false
      existing.workbench = { ...existing.workbench, contentHash: hash, ...(fingerprint ?? {}) }
      await this.write(existing)
      return true
    })
  }

  /**
   * 复制文档后克隆导图。副本是独立记录：新的 id、新的来源键，之后两份互不影响。
   * 源文档没有导图时不建空记录，避免复制产生无意义的笔记。
   */
  duplicateWorkbenchSource(workspaceRoot: string, sourceRelativePath: string, targetRelativePath: string): Promise<number> {
    return this.serial(async () => {
      const prefix = `${sourceRelativePath}/`
      // 导图在文件里：按 source 从派生索引取，而不是读记录里的 mindmaps。
      const { index } = await this.workbenchIndex(workspaceRoot)
      const sourceMaps = index.mindmaps.filter(entry =>
        entry.source === sourceRelativePath || entry.source.startsWith(prefix))
      if (!sourceMaps.length) return 0
      // 按来源文档分组：复制目录时，每篇子文档各自建记录、各自克隆导图。
      const groups = new Map<string, typeof sourceMaps>()
      for (const entry of sourceMaps) {
        const bucket = groups.get(entry.source)
        if (bucket) bucket.push(entry)
        else groups.set(entry.source, [entry])
      }
      let cloned = 0
      for (const [sourceDoc, maps] of groups) {
        const targetDoc = newPathFor(sourceDoc, sourceRelativePath, targetRelativePath)
        if (await this.findWorkbenchUnlocked(workspaceRoot, targetDoc)) continue
        const record = await this.createWorkbenchRecordUnlocked(workspaceRoot, targetDoc)
        if (!record) continue
        for (const entry of maps) {
          await this.materializeMindmap(workspaceRoot, {
            id: randomUUID(),
            source: targetDoc,
            title: entry.title,
            markdown: entry.markdown
          })
          cloned++
        }
      }
      return cloned
    })
  }

  /**
   * 跨工作区移动文档后迁移导图：
   * - 源工作区的导图文件/绑定记录整份移除（文档已不在这里）
   * - 目标工作区按新来源重建导图文件，保留原 id、标题与正文
   * 返回迁移到目标工作区的导图数量。
   */
  moveWorkbenchSourceAcrossWorkspaces(
    sourceWorkspaceRoot: string,
    targetWorkspaceRoot: string,
    sourceRelativePath: string,
    targetRelativePath: string
  ): Promise<number> {
    return this.serial(async () => {
      const sourceRootKey = workbenchRootKey(sourceWorkspaceRoot)
      const { index } = await this.workbenchIndex(sourceWorkspaceRoot)
      const sourceMaps = index.mindmaps.filter(entry => entry.source === sourceRelativePath)

      let moved = 0
      if (sourceMaps.length) {
        const record = await this.findWorkbenchUnlocked(targetWorkspaceRoot, targetRelativePath) ??
          await this.createWorkbenchRecordUnlocked(targetWorkspaceRoot, targetRelativePath)
        if (!record) throw new Error('目标工作区文档不可读，导图未能迁移')
        for (const entry of sourceMaps) {
          try {
            await this.materializeMindmap(targetWorkspaceRoot, {
              id: entry.id,
              source: targetRelativePath,
              title: entry.title,
              markdown: entry.markdown,
              updatedAt: entry.updatedAt
            })
            moved++
          } catch (error) {
            console.warn('[MindmapIndex] 跨工作区导图迁移失败:', entry.fileSync?.relativePath, error)
          }
        }
      }

      // 源侧清理：文档已经不在源工作区，记录与导图文件都不应继续留着。
      const staleRecords = (await this.cachedValues()).filter(value =>
        value.workbench &&
        workbenchRootKey(value.workbench.workspaceRoot) === sourceRootKey &&
        value.workbench.relativePath === sourceRelativePath)
      for (const item of staleRecords) {
        await rm(this.file(item.id), { force: true })
        this.cache?.delete(item.id)
      }
      for (const entry of sourceMaps) {
        if (!entry.fileSync) continue
        const file = await this.readFileAtPath(sourceWorkspaceRoot, entry.fileSync.relativePath).catch(() => null)
        if (!file || file.id !== entry.id) continue
        try { await this.removeMindmap(sourceWorkspaceRoot, entry.fileSync.relativePath) }
        catch (error) { console.warn('[MindmapIndex] 源工作区导图删除失败:', entry.fileSync.relativePath, error) }
      }
      return moved
    })
  }

  private async createWorkbenchRecordUnlocked(workspaceRoot: string, relativePath: string): Promise<NoteConversation | null> {
    let content = ''
    let fingerprint: { size: number; mtime: number } | undefined
    let contentHash = ''
    try {
      const full = join(workspaceRoot, relativePath)
      const info = await stat(full)
      content = isBinaryWorkbenchDocument(relativePath) ? '' : await readFile(full, 'utf8')
      contentHash = content ? workbenchContentHash(content) : workbenchBinaryHash(info.size, info.mtimeMs)
      fingerprint = { size: info.size, mtime: info.mtimeMs }
    } catch { return null }
    const now = Date.now()
    const conversation: NoteConversation = {
      version: 2,
      id: randomUUID(),
      sourceKey: workbenchSourceKey(workspaceRoot, relativePath),
      platform: '工作台',
      title: relativePath.split('/').pop() || relativePath,
      url: '',
      updatedAt: now,
      snapshot: '',
      snapshotRevision: 1,
      notes: [],
      mindmaps: [],
      workbench: { workspaceRoot, relativePath, contentHash, ...fingerprint }
    }
    await this.write(conversation)
    return conversation
  }

  /**
   * 删除文档时清理导图记录。导图永不相随删除（「删文档不删图」）：
   * source 指向已删除文档的导图保留，库列表里显示为来源失效，可重新绑定/解除绑定。
   */
  purgeWorkbenchSource(workspaceRoot: string, relativePaths: string[]): Promise<number> {
    return this.serial(async () => {
      const root = workbenchRootKey(workspaceRoot)
      const matches = (await this.cachedValues()).filter(value => {
        if (!value.workbench) return false
        if (workbenchRootKey(value.workbench.workspaceRoot) !== root) return false
        const path = value.workbench.relativePath
        return relativePaths.some(target => path === target || path.startsWith(`${target}/`))
      })
      for (const item of matches) {
        await rm(this.file(item.id), { force: true })
        this.cache?.delete(item.id)
      }
      return matches.length
    })
  }

  /**
   * 对账：以磁盘为准，判定路径消失的文档是「改名」还是「删除」。
   *
   * 应用外改名和删除在文件系统层面无法区分，只能靠内容判定：
   * 1. 先处理路径仍在的记录：同步大小/mtime，并占住这个路径；
   * 2. 再处理路径消失的记录：在未被占用的文件里找大小与 mtime 都相同的候选，
   *    多个候选时用内容哈希再分一次；
   * 3. 仍找不到 → 判定为删除，直接删记录。
   *
   * index 由渲染层传入（文件树重扫时已经拿到 size/mtime），对账本身不再额外扫盘。
   */
  reconcileWorkbenchSources(
    workspaceRoot: string,
    index: Map<string, { size?: number; mtime?: number }>,
    options?: { force?: boolean; targets?: Array<{ conversationId: string }> }
  ): Promise<{ deleted: number; relinked: number; relinks: Array<{ from: string; to: string }>; pendingDeletions: Array<{ conversationId: string; relativePath: string }> }> {
    return this.serial(async () => {
      const root = workbenchRootKey(workspaceRoot)
      const targets = (await this.cachedValues()).filter(value =>
        value.workbench && workbenchRootKey(value.workbench.workspaceRoot) === root)
      if (!targets.length) return { deleted: 0, relinked: 0, relinks: [], pendingDeletions: [] }
      // 工作区根目录不可读（盘符未挂载、目录被外部删除）时整轮跳过，不能把记录全删了。
      const rootStat = await stat(workspaceRoot).catch(() => null)
      if (!rootStat?.isDirectory()) return { deleted: 0, relinked: 0, relinks: [], pendingDeletions: [] }

      // 闸门一：索引为空且有待对账记录 → 整轮跳过（可能是挂载失败或索引被清空）。
      // 显式 targets 例外：待删集合由用户确认固定，后面逐条 ENOENT 直查兜底。
      if (!index.size && !options?.targets?.length) return { deleted: 0, relinked: 0, relinks: [], pendingDeletions: [] }

      let deleted = 0
      let relinked = 0
      const relinks: Array<{ from: string; to: string }> = []
      const pendingDeletions: Array<{ conversationId: string; relativePath: string }> = []
      const allowedIds = options?.targets?.length ? new Set(options.targets.map(t => t.conversationId)) : null

      // 按 size+mtime 建一次索引：整目录被删时不必让每篇文档都遍历一遍全量文件。
      const byFingerprint = new Map<string, string[]>()
      for (const [path, info] of index) {
        if (info.size === undefined || info.mtime === undefined) continue
        const key = `${info.size}:${info.mtime}`
        const bucket = byFingerprint.get(key)
        if (bucket) bucket.push(path)
        else byFingerprint.set(key, [path])
      }

      // 第一轮：路径还在的记录先占住自己的文件，后面的改名判定不能抢。
      const missing: NoteConversation[] = []
      const claimed = new Set<string>()
      for (const item of targets) {
        const source = item.workbench!
        const current = index.get(source.relativePath)
        if (!current) { missing.push(item); continue }
        claimed.add(source.relativePath)
        if (current.size !== source.size || current.mtime !== source.mtime) {
          item.workbench = { ...source, size: current.size, mtime: current.mtime }
          await this.write(item)
        }
      }

      // 第二轮：路径消失的记录逐个找原文件；找到就改绑，找不到才删。
      for (const item of missing) {
        const source = item.workbench!
        const moved = await this.findRenamedTarget(workspaceRoot, byFingerprint, source, claimed)
        if (moved) {
          claimed.add(moved)
          item.workbench = { ...source, relativePath: moved, size: index.get(moved)?.size, mtime: index.get(moved)?.mtime }
          item.sourceKey = workbenchSourceKey(workspaceRoot, moved)
          item.title = moved.split('/').pop() || item.title
          await this.write(item)
          // 外部改名同样要搬导图绑定：只改记录会让索引 source 停在旧路径，
          // 面板按 source 过滤就看不到导图（§6.2）。
          await this.rekeyMindmapSources(workspaceRoot, source.relativePath, moved)
          relinked++
          relinks.push({ from: source.relativePath, to: moved })
          this.relinks.set(`${root}\n${source.relativePath}`, moved)
          continue
        }
        // 删除前单独 stat 一次：文件树可能因目录暂时不可读而漏项，文件还在就不能删记录。
        const direct = await stat(join(workspaceRoot, source.relativePath)).then(
          info => ({ info }),
          (error: NodeJS.ErrnoException) => ({ error })
        )
        if ('info' in direct) {
          claimed.add(source.relativePath)
          if (direct.info.size !== source.size || direct.info.mtimeMs !== source.mtime) {
            item.workbench = { ...source, size: direct.info.size, mtime: direct.info.mtimeMs }
            await this.write(item)
          }
          continue
        }
        // 只有“确实不存在”才删；权限等其他错误按保留处理，等下次对账再判。
        if (direct.error.code !== 'ENOENT') continue
        pendingDeletions.push({ conversationId: item.id, relativePath: source.relativePath })
      }
      // 闸门二：删除数 ≥3 且占比 ≥50% → 跳过删除，等用户确认。
      const ratioBlocked = pendingDeletions.length >= 3 && pendingDeletions.length * 2 >= targets.length
      const scoped = allowedIds ? pendingDeletions.filter(p => allowedIds.has(p.conversationId)) : pendingDeletions
      // force 只绕过闸门二：闸门一（索引为空）与 ENOENT 以外错误仍在上面拦住。
      // 用户确认时带上具体 targets，执行时固定为这批，不删新增缺失项。
      const effective = ratioBlocked && !options?.force ? [] : scoped
      for (const pending of effective) {
        const item = missing.find(m => m.id === pending.conversationId)
        if (!item) continue
        await rm(this.file(item.id), { force: true })
        this.cache?.delete(item.id)
        deleted++
      }
      const executedIds = new Set(effective.map(p => p.conversationId))
      const remaining = pendingDeletions.filter(p => !executedIds.has(p.conversationId))
      return { deleted, relinked, relinks, pendingDeletions: remaining }
    })
  }

  /**
   * 在现存文件里找被改名/移动的原文件。
   * 改名与移动保留大小和 mtime，按这两个值在内存里筛候选：唯一候选直接认，零额外 IO；
   * 多个候选（例如同名副本）才读文件比哈希，仍不唯一就不猜，避免把导图绑到副本上。
   */
  private async findRenamedTarget(
    workspaceRoot: string,
    byFingerprint: Map<string, string[]>,
    source: { relativePath: string; contentHash: string; size?: number; mtime?: number },
    claimed: Set<string>
  ): Promise<string | null> {
    // 旧记录没有指纹时无法判定，等下次路径仍在时补上，不在这里猜。
    if (source.size === undefined || source.mtime === undefined) return null
    const candidates = (byFingerprint.get(`${source.size}:${source.mtime}`) ?? []).filter(path => !claimed.has(path))
    if (candidates.length === 1) return candidates[0]
    if (!candidates.length) return null
    // 二进制文件没有可读正文，多个同指纹候选无法可靠区分，不猜。
    if (source.contentHash.startsWith('binary:') || isBinaryWorkbenchDocument(source.relativePath)) return null
    const matched: string[] = []
    for (const candidate of candidates) {
      try {
        const content = await readFile(join(workspaceRoot, candidate), 'utf8')
        if (workbenchContentHash(content) === source.contentHash) matched.push(candidate)
      } catch {
        // 读不到的文件不参与判定
      }
    }
    return matched.length === 1 ? matched[0] : null
  }

  save(draft: NoteDraft, comment: string): Promise<NoteConversation> {
    return this.serial(async () => {
      if (!draft?.quote?.trim() || draft.quote.length > 100_000 || typeof comment !== 'string' || comment.length > 100_000) throw new Error('选区或评论无效')
      const conversation = await this.sourceUnlocked(draft)
      if (!conversation.notes.some(note => normalized(note.quote) === normalized(draft.quote))) {
        const now = Date.now()
        conversation.notes.push({ id: randomUUID(), quote: draft.quote, comment, anchor: draft.anchor, createdAt: now, updatedAt: now })
      }
      await this.write(conversation)
      return conversation
    })
  }

  private async read(id: string): Promise<NoteConversation> {
    const conversation = this.convert(JSON.parse(await readFile(this.file(id), 'utf8')) as StoredConversation)
    return conversation
  }

  /**
   * notes:get 专用读路径：工作台记录的导图不持久化在 JSON 里，
   * 只在这条只读路径按索引组装返回；写路径仍用 read()，避免文件导图被
   * 重新塞进 JSON 持久化（导图的唯一权威是 mindmaps/ 下的 .mindmap.md 文件）。
   */
  private async readWithMindmaps(id: string): Promise<NoteConversation> {
    const conversation = await this.read(id)
    if (conversation.workbench) {
      conversation.mindmaps = await this.workbenchMindmapsFor(conversation.workbench.workspaceRoot, conversation.workbench.relativePath)
    }
    return conversation
  }

  updateNote(conversationId: string, noteId: string, comment: string): Promise<NoteConversation> {
    return this.serial(async () => {
      if (typeof comment !== 'string' || comment.length > 100_000) throw new Error('笔记内容过大')
      const conversation = await this.read(conversationId)
      const note = conversation.notes.find(item => item.id === noteId)
      if (!note) throw new Error('笔记不存在')
      note.comment = comment
      note.updatedAt = Date.now()
      conversation.updatedAt = note.updatedAt
      await this.write(conversation)
      return conversation
    })
  }

  deleteNote(conversationId: string, noteId: string): Promise<void> {
    return this.serial(async () => {
      const conversation = await this.read(conversationId)
      if (!conversation.notes.some(item => item.id === noteId)) throw new Error('笔记不存在')
      conversation.notes = conversation.notes.filter(item => item.id !== noteId)
      await this.saveOrRemove(conversation)
    })
  }

  private async saveOrRemove(conversation: NoteConversation): Promise<void> {
    if (!conversation.notes.length && !conversation.mindmaps.length) { await rm(this.file(conversation.id)); this.cache?.delete(conversation.id) }
    else { conversation.updatedAt = Date.now(); await this.write(conversation) }
  }

  /**
   * overwrite 提供时启用空白导图接管语义：生成结果沿用空白图的 id 落盘
   * （同根就地覆盖 / 跨根等效移动），不产生孤儿空白文件。调用方须保证
   * 接管目标已通过真空白复检。
   */
  addMindmap(source: NoteConversation, markdown: string, platform: string, generationSession?: MindmapGenerationSession, workbenchScope?: ConversationMindmap['workbenchScope'], overwrite?: { id: string; root: string }): Promise<{ conversationId: string; mindmap: ConversationMindmap }> {
    return this.serial(async () => {
      if (typeof markdown !== 'string' || !markdown.trim() || markdown.length > 200_000) throw new Error('导图内容无效或过大')
      // 生成期间可能新增笔记、删除旧图或合并同源记录，保存时以最新文档为准。
      const saved = await this.findSourceUnlocked(source.sourceKey) ||
        (source.workbench ? await this.findRelinkedWorkbenchUnlocked(
          source.workbench.workspaceRoot,
          source.workbench.relativePath
        ) : undefined)
      // 生成期间文档被删掉（应用内或外部）时不再写回，否则会留下指向已删除文件的记录。
      if (!saved && source.workbench) {
        const alive = await stat(join(source.workbench.workspaceRoot, source.workbench.relativePath)).catch(() => null)
        if (!alive) throw new Error('文档已被删除，未保存导图')
      }
      const conversation = saved || { ...source, notes: [], mindmaps: [] }
      // 文档允许删减，直接替换；对话沿用「只增不减」的保护，避免采集不完整时回退快照。
      if (conversation.workbench) {
        if (conversation.snapshot !== source.snapshot) {
          conversation.snapshot = source.snapshot
          conversation.snapshotRevision += 1
        }
      } else {
        this.updateSnapshot(conversation, source.snapshot)
      }
      // 更新后的快照未采用本次输入时，标记此图基于旧内容，避免误报为最新版本。
      const sourceRevision = conversation.snapshot === source.snapshot ? conversation.snapshotRevision : 0
      const now = Date.now()
      const map: ConversationMindmap = { id: overwrite?.id || randomUUID(), title: markdown.match(/^#\s+(.+)$/m)?.[1] || '未命名导图', markdown, platform, sourceRevision, createdAt: now, updatedAt: now }
      if (generationSession) map.generationSession = generationSession
      // 内容哈希在保存时统一按当前文档正文计算，调用方无需重复实现。
      if (workbenchScope) map.workbenchScope = { ...workbenchScope, contentHash: workbenchScope.contentHash || conversation.workbench?.contentHash || workbenchContentHash(conversation.snapshot) }
      // 导图一律落成文件，不写进记录的 mindmaps 数组：
      // 工作台文档来源落 vault 的 mindmaps/（source 为文档相对路径），
      // 会话来源落全局库（物理合并后 = 默认知识库 mindmaps/；source 为会话 URL，platform 记生成平台）。
      const isVault = Boolean(conversation.workbench)
      const targetRoot = isVault ? conversation.workbench!.workspaceRoot : this.globalMindmapRoot()
      map.source = isVault ? conversation.workbench!.relativePath : conversation.url
      try {
        const relativePath = await this.materializeMindmap(targetRoot, {
          id: map.id,
          source: map.source,
          title: map.title,
          markdown: map.markdown,
          updatedAt: map.updatedAt,
          platform: isVault ? undefined : platform
        })
        map.fileSync = { relativePath }
        // 空白图与落盘目标不同根时删除原位置文件（等效移动）。
        await this.removeCrossRootCopiesUnlocked(overwrite?.root, targetRoot, map.id)
      } catch (error) {
        // 落盘失败时导图无法持久化；报错让用户重试，而不是留下看不见的副本。
        console.warn('[MindmapIndex] 导图落盘失败:', error)
        throw error
      }
      conversation.updatedAt = now
      await this.write(conversation)
      return { conversationId: conversation.id, mindmap: map }
    })
  }

  /**
   * 按文件 id 写导图（指定根内寻址）：版本戳 + 正文双校验，冲突抛 MindmapFileChangedError。
   * vault 根与全局库根共用；写回保留原文件的 platform/未知字段（roundtrip）。
   */
  writeMindmapById(workspaceRoot: string, mapId: string, markdown: string, title: string, expectedUpdatedAt: number, expectedMarkdown?: string, force?: boolean): Promise<ConversationMindmap> {
    return this.serial(async () => {
      if (typeof markdown !== 'string' || markdown.length > 200_000 || typeof title !== 'string' || title.length > 200) throw new Error('导图内容无效或过大')
      const { index, scan } = await this.workbenchIndex(workspaceRoot)
      const entry = index.mindmaps.find(item => item.id === mapId)
      if (!entry) throw new Error('导图不存在')
      // 同 id 多份文件时无法判断该写哪一份，拒绝保存，避免两份内容长期分叉。
      if (scan.files.filter(file => file.id === mapId).length > 1) {
        throw new Error('目录里有多份同 id 导图文件，请先清理')
      }
      // force 是用户对「文件已被外部修改」的显式覆盖确认，此时不再用版本戳拦截。
      if (!force && entry.updatedAt !== expectedUpdatedAt) throw new Error('导图已在其他窗口修改，请保留当前大纲并重新打开后再编辑')

      // 先看文件现状：外部软件改过正文时不能静默覆盖，交给用户裁决。
      if (!entry.fileSync) throw new Error('导图文件路径缺失')
      const pointedFile = await this.readFileAtPath(workspaceRoot, entry.fileSync.relativePath)
      if (!pointedFile) throw new Error('导图文件已不存在')
      if (pointedFile.id !== entry.id) {
        throw new Error('导图文件已被替换，请刷新后再操作')
      }
      // 用编辑前的正文做冲突判定：frontmatter 的 updatedAt 不会被外部软件更新，
      // 仅靠版本戳会把「外部改过正文」误判成没有变化。
      if (!force && expectedMarkdown !== undefined && !this.mindmapBodyEquals({ ...entry, markdown: expectedMarkdown }, pointedFile.body)) {
        throw new MindmapFileChangedError()
      }

      entry.markdown = markdown
      entry.title = title.trim() || '未命名导图'
      entry.updatedAt = Math.max(Date.now(), entry.updatedAt + 1)

      // 无外部改动 → 保存即落盘，文件始终是最新版本（与编辑 Markdown 文本一致）。
      // 嵌套路径原样保留：子目录是用户组织方式，保存不能把文件挪回根层。
      const fileName = mindmapNestedPathOf(pointedFile.relativePath)
      if (!fileName) throw new Error('导图文件路径无效')
      await this.writeMindmap(
        workspaceRoot,
        fileName,
        // roundtrip 全量 frontmatter：platform 与未知字段原样保留。
        { id: entry.id, source: entry.source, title: entry.title, platform: pointedFile.platform, updatedAt: entry.updatedAt, extras: pointedFile.extras },
        markdown
      )
      entry.fileSync = { relativePath: `${MINDMAPS_DIR}/${fileName}` }

      return {
        id: entry.id, title: entry.title, markdown: entry.markdown, platform: pointedFile.platform || entry.platform || '',
        sourceRevision: 0, createdAt: entry.updatedAt, updatedAt: entry.updatedAt,
        source: entry.source, fileSync: entry.fileSync
      }
    })
  }

  /**
   * 按文件 id 读导图（指定根内寻址）。
   * 返回 null 表示根内没有该导图；duplicate 为 true 时调用方应拒绝写操作。
   */
  readMindmapById(workspaceRoot: string, mapId: string): Promise<{ file: ScannedMindmapFile; duplicate: boolean } | null> {
    return this.serial(async () => {
      const scan = await this.mindmapScan(workspaceRoot)
      const files = scan.files.filter(file => file.id === mapId)
      if (!files.length) return null
      return { file: files[0], duplicate: files.length > 1 }
    })
  }

  /**
   * 删除导图（按文件 id，根内寻址）：文件就是导图本身，删文件即删导图。
   * 同 id 有多份文件时无法判断删哪一份，返回 duplicate 让用户先清理。
   */
  deleteMindmapById(workspaceRoot: string, mapId: string): Promise<{ conflict?: 'duplicate' }> {
    return this.serial(async () => {
      this.invalidateMindmapScan(workspaceRoot)
      const scan = await this.mindmapScan(workspaceRoot)
      const files = scan.files.filter(file => file.id === mapId)
      if (!files.length) throw new Error('导图不存在')
      if (files.length > 1) return { conflict: 'duplicate' as const }
      const file = await this.readFileAtPath(workspaceRoot, files[0].relativePath)
      if (!file || file.id !== mapId) throw new Error('导图文件已被替换，请刷新后再操作')
      await this.removeMindmap(workspaceRoot, file.relativePath)
      return {}
    })
  }

  /**
   * 改写导图来源（重新绑定/解除绑定）：只动 frontmatter 的 source 行，
   * 正文与其他字段 roundtrip 全量保留。source 为空即解除绑定。
   */
  setMindmapSourceById(workspaceRoot: string, mapId: string, source: string): Promise<void> {
    return this.serial(async () => {
      this.invalidateMindmapScan(workspaceRoot)
      const scan = await this.mindmapScan(workspaceRoot)
      const files = scan.files.filter(file => file.id === mapId)
      if (!files.length) throw new Error('导图不存在')
      if (files.length > 1) throw new Error('导图库中有多份同 id 导图文件，请先清理')
      await this.rewriteMindmapSource(workspaceRoot, files[0].relativePath, { source })
    })
  }

  /**
   * 新建空白导图文件（不经会话记录）：分配文件名落盘，返回完整索引项。
   * 用于「新建空白导图」入口；source 为空即无来源，platform 仅会话来源有意义。
   */
  createMindmapFile(workspaceRoot: string, seed: { title?: string; source?: string; platform?: string; markdown?: string }): Promise<WorkbenchMindmapIndexEntry> {
    return this.serial(async () => {
      const isDefaultBlank = !seed.markdown?.trim()
      let markdown = seed.markdown?.trim() ? seed.markdown : '# 思维导图\n'
      if (markdown.length > 200_000) throw new Error('导图内容过大')
      const id = randomUUID()
      let title = seed.title?.trim() || markdown.match(/^#\s+(.+)$/m)?.[1] || '未命名导图'
      // 默认空白导图全部叫「思维导图」时，库列表无法区分多张图。
      // 仅对纯默认内容（未指定标题、未提供正文）自动编号，标题与 H1 同步改写；
      // isBlankMindmapContent 只校验行格式，编号后仍按真空白处理，不影响生成接管判定。
      if (isDefaultBlank && !seed.title?.trim()) {
        const scan = await this.mindmapScan(workspaceRoot)
        const taken = new Set(scan.files.map(file => file.title || '未命名导图'))
        // 编号同时避开根层占用中的文件名：编号前创建的导图文件名可能已带 (n) 而标题未同步，
        // 只看标题会把新文件落进 `思维导图 (2) (2).mindmap.md` 这类嵌套名。
        const occupiedNames = new Set(
          scan.files
            .map(file => file.relativePath.slice(MINDMAPS_DIR.length + 1))
            .filter(nested => !nested.includes('/'))
        )
        const isTaken = (candidate: string): boolean => taken.has(candidate) || occupiedNames.has(`${candidate}${MINDMAP_FILE_SUFFIX}`)
        if (isTaken(title)) {
          let counter = 2
          while (isTaken(`${title} (${counter})`)) counter++
          title = `${title} (${counter})`
          markdown = markdown.replace(/^#\s+.+$/m, `# ${title}`)
        }
      }
      const updatedAt = Date.now()
      const relativePath = await this.materializeMindmap(workspaceRoot, {
        id,
        source: seed.source || '',
        title,
        markdown,
        updatedAt,
        platform: seed.platform
      })
      return { id, source: seed.source || '', title, markdown, fileSync: { relativePath }, updatedAt, platform: seed.platform }
    })
  }

  /**
   * 生成落盘：把生成结果写进目标根（同 id 覆盖原地文件，文件名按来源/标题分配）。
   * overwriteFromRoot 提供且与目标根不同根时，写完后删除原位置的同 id 文件——
   * 用于「空白导图选来源生成」：空白图被生成结果接管（同根就地覆盖 / 跨根等效移动），
   * 不产生孤儿空白文件。原位置删除失败残留为副本，resolve 的 duplicate 判定会提示用户。
   */
  placeGeneratedMindmap(
    targetRoot: string,
    entry: { id: string; source: string; title: string; markdown: string; updatedAt?: number; platform?: string },
    overwriteFromRoot?: string
  ): Promise<string> {
    return this.serial(async () => {
      const relativePath = await this.materializeMindmap(targetRoot, entry)
      await this.removeCrossRootCopiesUnlocked(overwriteFromRoot, targetRoot, entry.id)
      return relativePath
    })
  }

  /**
   * 接管生成时清理跨根副本：目标根与原位置不同根时删除原位置的同 id 文件。
   * 必须在 serial 上下文中调用（直接调 mindmapScan/removeMindmap 不重入 serial）。
   * 删除失败残留为跨库副本，不阻断生成结果交付；resolve 的 duplicate 判定会提示用户。
   */
  private async removeCrossRootCopiesUnlocked(overwriteFromRoot: string | undefined, targetRoot: string, id: string): Promise<void> {
    if (!overwriteFromRoot || workbenchRootKey(overwriteFromRoot) === workbenchRootKey(targetRoot)) return
    this.invalidateMindmapScan(overwriteFromRoot)
    const scan = await this.mindmapScan(overwriteFromRoot)
    for (const copy of scan.files.filter(file => file.id === id)) {
      try {
        await this.removeMindmap(overwriteFromRoot, copy.relativePath)
      } catch {
        // 删除失败残留为跨库副本，不阻断生成结果交付
      }
    }
  }

  /** 按会话 URL 找笔记记录（导图调整加载来源上下文用）。 */
  findConversationByUrl(url: string): Promise<NoteConversation | undefined> {
    return this.serial(async () => {
      const values = await this.cachedValues()
      const matches = values.filter(item => !item.workbench && item.url === url)
      matches.sort((a, b) => b.updatedAt - a.updatedAt)
      return matches[0]
    })
  }

  /**
   * 全局库中是否已有来源为该会话 URL 的导图（右键「加入当前导图」显隐判定）。
   * 迁移 A 后导图不再存于记录的 mindmaps 数组，必须查文件库，否则菜单永不出现。
   */
  hasMindmapForConversationUrl(url: string): Promise<boolean> {
    return this.serial(async () => {
      if (!url) return false
      const scan = await this.mindmapScan(this.globalMindmapRoot())
      return scan.files.some(file => file.source === url)
    })
  }

  /**
   * 迁移 A：会话导图 JSON → 全局文件库。幂等清扫，启动与 notes:import 后都触发。
   *
   * - 非工作台记录的 mindmaps 数组逐张落成 userData/mindmaps/*.mindmap.md
   *   （source 写记录 url，platform 写记录平台；local-mindmap-legacy 落无 source 文件）
   * - 幂等规则：同 id 文件已存在且正文一致 → 跳过写入并按已迁移清理记录侧；
   *   正文不同 → 保留文件也保留记录侧，下次仍重试。
   * - 记录不删除（快照支撑 modify 的 includeSourceContext 与回看），仅清空 mindmaps；
   *   唯一例外是 local-mindmap-legacy 伪记录：它仅为导图容器存在，迁空后删除。
   */
  sweepLegacyConversationMindmaps(): Promise<{ migrated: number; conflicts: number }> {
    return this.serial(async () => {
      const globalRoot = this.globalMindmapRoot()
      const values = await this.cachedValues()
      let migrated = 0
      let conflicts = 0
      // 先扫一次全局库，循环里每写一张就同步更新，避免重复分配文件名。
      this.invalidateMindmapScan(globalRoot)
      const scan = await this.mindmapScan(globalRoot)
      const knownIds = new Map<string, string>()
      for (const file of scan.files) knownIds.set(file.id, file.body)
      for (const record of values) {
        if (record.workbench) continue
        if (!record.mindmaps.length) {
          if (record.sourceKey === 'local-mindmap-legacy' && !record.notes.length) {
            await rm(this.file(record.id), { force: true })
            this.cache?.delete(record.id)
          }
          continue
        }
        const isLegacyContainer = record.sourceKey === 'local-mindmap-legacy'
        const remaining: typeof record.mindmaps = []
        let dirty = false
        for (const map of record.mindmaps) {
          // 文件 id 必须是 UUID 形态才会被扫描收养；旧的 sha256 id 换发新 UUID。
          const id = isMindmapId(map.id) ? map.id : randomUUID()
          const body = normalizeMindmapNewlines(map.markdown)
          const existingBody = knownIds.get(id)
          if (existingBody !== undefined) {
            if (existingBody.replace(/\n+$/, '') === body.replace(/\n+$/, '')) {
              // 已迁移过：清理记录侧即可。
              dirty = true
              migrated++
            } else {
              // 正文冲突：文件与记录都保留，下次仍重试。
              remaining.push(map)
              conflicts++
            }
            continue
          }
          try {
            await this.materializeMindmap(globalRoot, {
              id,
              source: isLegacyContainer ? '' : record.url,
              title: map.title || '未命名导图',
              markdown: body,
              updatedAt: map.updatedAt,
              platform: isLegacyContainer ? undefined : record.platform
            })
            knownIds.set(id, body)
            dirty = true
            migrated++
          } catch (error) {
            console.warn('[MindmapSweep] 导图落文件失败:', map.id, error)
            remaining.push(map)
          }
        }
        if (!dirty && remaining.length === record.mindmaps.length) continue
        record.mindmaps = remaining
        if (!record.mindmaps.length && !record.notes.length && isLegacyContainer) {
          // 伪记录仅为导图容器存在，迁空即删。
          await rm(this.file(record.id), { force: true })
          this.cache?.delete(record.id)
          continue
        }
        // 记录保留：快照仍支撑 includeSourceContext 与回看，saveOrRemove 的
        // 「空记录即删」语义在此被显式覆盖——直接写文件而不走 saveOrRemove。
        await this.write(record)
      }
      return { migrated, conflicts }
    })
  }

  /**
   * 删除工作台导图：文件就是导图本身，删文件即删导图。
   * 同 id 有多份文件时无法判断删哪一份，返回 duplicate 让用户先清理。
   * 调用方需已持有 serial 队列。
   */
  private async deleteWorkbenchMindmapUnlocked(workspaceRoot: string, mapId: string, expectedSource?: string): Promise<{ conflict?: 'duplicate' | 'source-mismatch' }> {
    // 删除是不可逆操作，不能信任 500ms 扫描缓存：先重扫并读实际文件，
    // 缓存窗口内文件被外部替换成另一篇文档的导图时，按缓存路径删会删错文件。
    this.invalidateMindmapScan(workspaceRoot)
    const scan = await this.mindmapScan(workspaceRoot)
    const files = scan.files.filter(file => file.id === mapId)
    if (!files.length) throw new Error('导图不存在')
    if (files.length > 1) return { conflict: 'duplicate' }
    const file = await this.readFileAtPath(workspaceRoot, files[0].relativePath)
    if (!file || file.id !== mapId) throw new Error('导图文件已被替换，请刷新后再操作')
    // 导图可能已在外部被改绑：此时删除会删掉另一篇文档的导图，必须先让用户确认绑定。
    if (expectedSource !== undefined && file.source !== expectedSource) return { conflict: 'source-mismatch' }
    await this.removeMindmap(workspaceRoot, file.relativePath)
    return {}
  }

  private async readFileAtPath(workspaceRoot: string, relativePath: string): Promise<Awaited<ReturnType<typeof readMindmapFile>> | null> {
    try {
      return await readMindmapFile(workspaceRoot, relativePath)
    } catch {
      return null
    }
  }

  private mindmapBodyEquals(entry: Pick<WorkbenchMindmapIndexEntry, 'markdown'>, body: string): boolean {
    // 尾部空行不构成内容差异：导出/回读链路对末尾换行的处理不完全对称，
    // 只差一个换行时不该被判成「正文冲突」而卡住绑定修复。
    const strip = (text: string): string => normalizeMindmapNewlines(text).replace(/\n+$/, '')
    return strip(entry.markdown) === strip(body)
  }

  // ---- 工作台导图文件操作（IPC 入口） ----

  /**
   * 面板加载时按文档一次性返回所有导图状态 + 无法识别文件列表。
   * 索引由文件派生，正常文件必然是 synced；这里只报重复、无法解析等异常。
   */
  workbenchMindmapFileStatus(workspaceRoot: string, relativePath: string): Promise<{ files: Record<string, { state: MindmapFileState; reason?: MindmapFileReason; relativePath?: string }>; unreadable: string[]; overflow: boolean }> {
    return this.serial(async () => {
      const { index, scan } = await this.workbenchIndex(workspaceRoot)
      const entries = index.mindmaps.filter(entry => entry.source === relativePath)
      // 溢出时扫描结果为空，必须单独告诉面板「目录太大」，否则看起来就像所有导图都被删了。
      if (scan.overflow) return { files: {}, unreadable: scan.unreadable, overflow: true }
      const filesById = new Map<string, typeof scan.files>()
      for (const file of scan.files) {
        const bucket = filesById.get(file.id)
        if (bucket) bucket.push(file)
        else filesById.set(file.id, [file])
      }
      const out: Record<string, { state: MindmapFileState; reason?: MindmapFileReason; relativePath?: string }> = {}
      for (const entry of entries) {
        const files = filesById.get(entry.id) || []
        if (files.length > 1) {
          out[entry.id] = { state: 'invalid', reason: 'duplicate' }
          continue
        }
        const file = files[0]
        try {
          validateImportedBody(file.body)
        } catch {
          out[entry.id] = { state: 'invalid', reason: 'content', relativePath: file.relativePath }
          continue
        }
        out[entry.id] = { state: 'synced', relativePath: file.relativePath }
      }
      return { files: out, unreadable: scan.unreadable, overflow: false }
    })
  }

}
