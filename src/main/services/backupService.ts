/**
 * 数据备份与跨机迁移服务。
 *
 * 设计取舍与资产盘点见 docs/design/data-backup-migration-plan.md：
 * - 单 zip 归档（.multideck-backup），manifest.json 记录逐文件 sha256，导入免解压预检；
 * - 归档与磁盘格式解耦：历史/笔记归档按 <id>.json 存业务数据，恢复走
 *   historyManager.import() / noteManager.import() 的既有合并语义；
 * - 知识库文件按相对路径 + sha256 增量恢复，默认保留双方（改名副本），批注按 id 归并；
 * - sha256 全部走流式分片 + setImmediate 让出事件循环，禁止主进程串行同步哈希；
 * - 写入一律临时文件 + rename 原子替换。
 *
 * 与方案文档字面差异（以当前代码事实为准）：
 * - 批注旁路在 vault 的 `.multideck/annotations/`（非 .multichat）；
 * - Agent 任务产物在 `userData/.multideck/{image,task-results}`，归档键统一用现行路径，
 *   导出时兼容扫描遗留 `.multichat/` 两份位置（避免 rebrand 迁移间隙丢数据）；
 * - vault 内排除 `.multideck/frontmatter-backup|office-backup|cache|logs`，
 *   纳入 `diff-review`（用户审阅资产）与 `image|task-results`（用户产出）。
 */

import { createHash, randomUUID } from 'crypto'
import { createReadStream, createWriteStream } from 'fs'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'fs/promises'
import path from 'path'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import { isDeepStrictEqual } from 'util'
import { app } from 'electron'
import type Store from 'electron-store'
import JSZip from 'jszip'
import type { HistoryManager } from '../api/historyManager'
import type { NoteManager } from '../noteManager'
import { ANNOTATION_MAX_PER_FILE } from '../../shared/utils/annotationAnchors'
import {
  BACKUP_API_CONFIG_KEYS,
  BACKUP_CONFIG_WHITELIST,
  BACKUP_FILE_EXTENSION,
  BACKUP_FORMAT_VERSION,
  type BackupAssetGroup,
  type BackupExportResult,
  type BackupGroupCounts,
  type BackupManifest,
  type BackupPreview,
  type BackupRestoreOptions,
  type BackupRestoreResult
} from '../../shared/types/backup'
import { peekDefaultWorkspacePath } from './workbenchService'

const yieldEventLoop = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

const SHA256_CHUNK = 1024 * 1024

/** 流式 sha256，逐 MB 让出事件循环——大 vault 不得冻结全部窗口。 */
async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath, { highWaterMark: SHA256_CHUNK })
    stream.on('data', chunk => {
      hash.update(chunk)
      stream.pause()
      setImmediate(() => stream.resume())
    })
    stream.on('end', () => resolvePromise(hash.digest('hex')))
    stream.on('error', rejectPromise)
  })
}

async function sha256Buffer(buffer: Buffer): Promise<string> {
  const hash = createHash('sha256')
  for (let offset = 0; offset < buffer.length; offset += SHA256_CHUNK) {
    hash.update(buffer.subarray(offset, offset + SHA256_CHUNK))
    await yieldEventLoop()
  }
  return hash.digest('hex')
}

async function hashOrNull(filePath: string): Promise<string | null> {
  try {
    const info = await stat(filePath)
    if (!info.isFile()) return null
    return await sha256File(filePath)
  } catch {
    return null
  }
}

async function readBufferOrNull(filePath: string): Promise<Buffer | null> {
  try {
    const info = await stat(filePath)
    if (!info.isFile()) return null
    return await readFile(filePath)
  } catch {
    return null
  }
}

async function atomicWriteBuffer(target: string, buffer: Buffer): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true })
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, buffer)
    await rename(temporary, target)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

const posix = (value: string): string => value.split(path.sep).join('/')

const counts = (): BackupGroupCounts => ({ added: 0, unchanged: 0, conflicts: 0 })

/** 惰性读流：fd 在首次消费时才打开。批量 zip.file(stream) 若立即创建流，
 * 数百文件会瞬间耗尽 fd（EMFILE）；hash 在归档前已算好，流只负责喂 zip。 */
function lazyReadStream(abs: string): Readable {
  let inner: ReturnType<typeof createReadStream> | null = null
  return new Readable({
    read() {
      if (!inner) {
        inner = createReadStream(abs, { highWaterMark: SHA256_CHUNK })
        inner.on('data', (chunk: string | Buffer) => {
          if (!this.push(chunk)) inner?.pause()
        })
        inner.on('end', () => this.push(null))
        inner.on('error', (error: Error) => this.destroy(error))
      } else {
        inner.resume()
      }
    }
  })
}

/** 归档内文件树遍历结果。 */
interface DiskFile {
  /** POSIX 相对路径 */
  rel: string
  abs: string
  size: number
}

async function walkFiles(root: string, options: { include?: (rel: string) => boolean; depthLimit?: number } = {}): Promise<DiskFile[]> {
  const out: DiskFile[] = []
  const depthLimit = options.depthLimit ?? 16
  const walk = async (relativeDir: string, depth: number): Promise<void> => {
    if (depth > depthLimit) return
    let entries: import('fs').Dirent[]
    try {
      entries = await readdir(relativeDir ? path.join(root, relativeDir) : root, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const rel = relativeDir ? `${relativeDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        // 符号链接/junction 不跟进，避免环与越界。
        await walk(rel, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      if (entry.name.endsWith('.tmp')) continue
      if (options.include && !options.include(rel)) continue
      const abs = path.join(root, ...rel.split('/'))
      const info = await stat(abs).catch(() => null)
      if (!info?.isFile()) continue
      out.push({ rel, abs, size: info.size })
    }
  }
  await walk('', 0)
  return out
}

/** vault 内排除规则（POSIX 相对路径前缀匹配）。 */
const VAULT_EXCLUDE_DIRS = ['.git/', 'node_modules/']
const VAULT_INTERNAL_TOPS = new Set(['frontmatter-backup', 'office-backup', 'cache', 'logs'])

function vaultFileIncluded(rel: string): boolean {
  for (const prefix of VAULT_EXCLUDE_DIRS) {
    if (rel === prefix.slice(0, -1) || rel.startsWith(prefix)) return false
  }
  if (rel.startsWith('.multideck/')) {
    const rest = rel.slice('.multideck/'.length)
    const top = rest.split('/')[0]
    if (VAULT_INTERNAL_TOPS.has(top)) return false
    // annotations 的 snapshot 旁路与 diff-review blobs 同属用户资产，照常纳入
  }
  if (rel.startsWith('.multichat/')) return false
  return true
}

/** 导入侧改名副本命名：原名.导入-YYYYMMDD-HHmm.ext（扩展名前插入）。 */
function renamedCopyName(rel: string, stamp: string): string {
  const slash = rel.lastIndexOf('/')
  const dir = slash >= 0 ? rel.slice(0, slash + 1) : ''
  let base = slash >= 0 ? rel.slice(slash + 1) : rel
  // 导图是双后缀：测试.mindmap.md 的副本必须是 测试.导入-<stamp>.mindmap.md，
  // 否则不再被导图扫描识别，等于静默丢弃。
  let ext = ''
  if (base.endsWith('.mindmap.md')) {
    ext = '.mindmap.md'
    base = base.slice(0, -ext.length)
  } else {
    const dot = base.lastIndexOf('.')
    if (dot > 0) {
      ext = base.slice(dot)
      base = base.slice(0, dot)
    }
  }
  return `${dir}${base}.导入-${stamp}${ext}`
}

function renameStamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
}

/** 导图/提示词改名副本的 id 重写：撞名副本若保留原 id，导图库会判 duplicate、提示词列表会去重隐藏。 */
function rewriteMarkdownFrontmatterId(content: Buffer): Buffer {
  if (!content.subarray(0, 4).toString('utf8').startsWith('---')) return content
  const text = content.toString('utf8')
  if (!/^---\r?\n/.test(text)) return content
  const end = text.indexOf('\n---', 4)
  if (end < 0) return content
  const frontmatter = text.slice(0, end)
  if (!/^id:\s/m.test(frontmatter)) return content
  const next = frontmatter.replace(/^id:\s*.*$/m, `id: "${randomUUID()}"`)
  return Buffer.from(next + text.slice(end), 'utf8')
}

const UUID_TAIL_RE = /_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i

/** 按 id 归并批注，updatedAt 大者胜；与 annotationService.mergeAnnotations 语义同构。 */
function mergeAnnotationEntries(
  existing: Array<{ id: string; updatedAt: number }>,
  incoming: Array<{ id: string; updatedAt: number }>,
  maxPerFile: number
): { merged: Array<{ id: string; updatedAt: number }>; overflow: boolean } {
  const byId = new Map(existing.map(item => [item.id, item]))
  for (const item of incoming) {
    const previous = byId.get(item.id)
    if (!previous || item.updatedAt >= previous.updatedAt) byId.set(item.id, item)
  }
  const merged = [...byId.values()].sort((a, b) => {
    const ca = (a as { createdAt?: number }).createdAt ?? 0
    const cb = (b as { createdAt?: number }).createdAt ?? 0
    return ca - cb || a.id.localeCompare(b.id)
  })
  return { merged, overflow: merged.length > maxPerFile }
}

function scrubAgentSettings(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    // 机器路径键不入包：跨机必然悬空，恢复反而污染新环境。
    if (/(path|dir|cwd|executable|root)$/i.test(key) && typeof item === 'string' && path.isAbsolute(item)) continue
    out[key] = item
  }
  return out
}

function scrubApiConfig(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const source = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of BACKUP_API_CONFIG_KEYS) {
    if (source[key] !== undefined) out[key] = source[key]
  }
  return out
}

interface ArchiveData {
  zip: JSZip
  manifest: BackupManifest
}

export class BackupService {
  private readonly dataRoot: string
  private readonly isDev: boolean

  constructor(
    private store: Store<Record<string, unknown>>,
    private historyManager: HistoryManager,
    private noteManager: NoteManager
  ) {
    this.dataRoot = path.dirname(store.path)
    this.isDev = path.basename(store.path).includes('-dev')
  }

  private historyDir(): string {
    return path.join(this.dataRoot, 'history', ...(this.isDev ? ['dev'] : []))
  }

  private agentSessionsDir(): string {
    return path.join(this.historyDir(), 'agent-sessions')
  }

  private vaultRoot(): string {
    return peekDefaultWorkspacePath(this.store)
  }

  // ------------------------------------------------------------------
  // 导出
  // ------------------------------------------------------------------

  async exportBackup(targetFile: string): Promise<BackupExportResult> {
    const zip = new JSZip()
    const manifestFiles: Record<string, { sha256: string; size: number }> = {}
    const jobs: Array<() => Promise<void>> = []

    const addBuffer = (rel: string, buffer: Buffer): void => {
      jobs.push(async () => {
        manifestFiles[rel] = { sha256: await sha256Buffer(buffer), size: buffer.length }
      })
      zip.file(rel, buffer)
    }
    const addDiskFile = (rel: string, abs: string, size: number): void => {
      jobs.push(async () => {
        const sha = await sha256File(abs)
        manifestFiles[rel] = { sha256: sha, size }
      })
      zip.file(rel, lazyReadStream(abs), { binary: true })
    }

    // 配置白名单（apiConfig 剥离敏感/机器字段）
    const configSubset: Record<string, unknown> = {}
    for (const key of BACKUP_CONFIG_WHITELIST) {
      let value: unknown = this.store.get(key)
      if (value === undefined) continue
      if (key === 'apiConfig') {
        value = scrubApiConfig(value)
        if (!value || typeof value !== 'object' || Object.keys(value as object).length === 0) continue
      }
      configSubset[key] = structuredClone(value)
    }
    addBuffer('config.json', Buffer.from(JSON.stringify(configSubset, null, 2), 'utf8'))

    // 历史与笔记：业务数据（非磁盘信封格式），恢复走既有 import 合并接口。
    const conversations = await this.historyManager.all('conversation')
    for (const record of conversations) {
      addBuffer(`data/history/conversations/${encodeURIComponent(record.id)}.json`, Buffer.from(JSON.stringify(record), 'utf8'))
    }
    const summaries = await this.historyManager.all('summary')
    for (const record of summaries) {
      addBuffer(`data/history/summaries/${encodeURIComponent(record.id)}.json`, Buffer.from(JSON.stringify(record), 'utf8'))
    }
    const notes = await this.noteManager.exportAll()
    for (const note of notes) {
      addBuffer(`data/notes/${encodeURIComponent(note.id)}.json`, Buffer.from(JSON.stringify(note), 'utf8'))
    }

    // Agent 任务定义
    for (const file of await walkFiles(path.join(this.dataRoot, 'agent-tasks'), { include: rel => rel.endsWith('.json') && !rel.includes('/') })) {
      addDiskFile(`data/agent-tasks/${file.rel}`, file.abs, file.size)
    }

    // Web AI 任务产出：现行 .multideck 为主，兼容扫描遗留 .multichat（归档键统一现行路径）。
    const artifactSeen = new Set<string>()
    for (const dotDir of ['.multideck', '.multichat']) {
      for (const sub of ['image', 'task-results']) {
        const root = path.join(this.dataRoot, dotDir, sub)
        for (const file of await walkFiles(root)) {
          const key = `${sub}/${file.rel}`
          if (artifactSeen.has(key)) continue
          artifactSeen.add(key)
          addDiskFile(`data/userdot/.multideck/${key}`, file.abs, file.size)
        }
      }
    }

    // Agent 设置与用户技能（排除凭据/缓存/运行环境）
    const settingsRaw = await readBufferOrNull(path.join(this.dataRoot, 'agent', 'settings.json'))
    if (settingsRaw) {
      try {
        const scrubbed = scrubAgentSettings(JSON.parse(settingsRaw.toString('utf8')))
        addBuffer('data/agent/settings.json', Buffer.from(JSON.stringify(scrubbed, null, 2), 'utf8'))
      } catch {
        addBuffer('data/agent/settings.json', settingsRaw)
      }
    }
    for (const file of await walkFiles(path.join(this.dataRoot, 'agent', 'skills'))) {
      addDiskFile(`data/agent/skills/${file.rel}`, file.abs, file.size)
    }

    // 总结提示词
    for (const file of await walkFiles(path.join(this.dataRoot, 'summary-prompts'), { include: rel => rel.toLowerCase().endsWith('.md') })) {
      addDiskFile(`summary-prompts/${file.rel}`, file.abs, file.size)
    }

    // Agent 会话：jsonl + 同名会话目录单元整体入包
    for (const file of await walkFiles(this.agentSessionsDir())) {
      addDiskFile(`agent-sessions/${file.rel}`, file.abs, file.size)
    }

    // 知识库完整文件树
    const vaultRoot = this.vaultRoot()
    const vaultExists = await stat(vaultRoot).then(info => info.isDirectory(), () => false)
    if (vaultExists) {
      for (const file of await walkFiles(vaultRoot, { include: vaultFileIncluded })) {
        addDiskFile(`vault/${file.rel}`, file.abs, file.size)
      }
    }

    // 哈希计算并发执行（各自流式让出事件循环）
    await Promise.all(jobs.map(job => job()))

    const manifest: BackupManifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      app: 'MultiDeck',
      exportedAt: new Date().toISOString(),
      appVersion: app.getVersion(),
      files: manifestFiles
    }
    zip.file('manifest.json', JSON.stringify(manifest, null, 2))

    await mkdir(path.dirname(targetFile), { recursive: true })
    const temporary = `${targetFile}.${randomUUID()}.tmp`
    try {
      const stream = zip.generateNodeStream({
        type: 'nodebuffer',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 },
        streamFiles: true
      })
      await pipeline(stream, createWriteStream(temporary))
      await rename(temporary, targetFile)
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined)
    }

    const totalBytes = Object.values(manifestFiles).reduce((sum, entry) => sum + entry.size, 0)
    return { filePath: targetFile, entryCount: Object.keys(manifestFiles).length, totalBytes }
  }

  // ------------------------------------------------------------------
  // 归档读取
  // ------------------------------------------------------------------

  private async loadArchive(filePath: string): Promise<ArchiveData> {
    const buffer = await readFile(filePath)
    let zip: JSZip
    try {
      zip = await JSZip.loadAsync(buffer)
    } catch {
      throw new Error('不是有效的备份压缩包。旧版 JSON 备份已不再支持，请使用新版导出重新备份。')
    }
    const manifestEntry = zip.file('manifest.json')
    if (!manifestEntry) {
      throw new Error('压缩包缺少 manifest.json。旧版 JSON 备份已不再支持，请使用新版导出重新备份。')
    }
    let manifest: BackupManifest
    try {
      manifest = JSON.parse(await manifestEntry.async('string')) as BackupManifest
    } catch {
      throw new Error('manifest.json 损坏，无法解析')
    }
    if (manifest.app !== 'MultiDeck') throw new Error('非本应用备份文件')
    if (typeof manifest.formatVersion !== 'number' || manifest.formatVersion > BACKUP_FORMAT_VERSION) {
      throw new Error('备份格式版本高于当前应用，请升级应用后再导入')
    }
    if (!manifest.files || typeof manifest.files !== 'object') throw new Error('manifest.json 缺少文件指纹表')
    return { zip, manifest }
  }

  private async archiveBuffer(zip: JSZip, rel: string): Promise<Buffer> {
    const entry = zip.file(rel)
    if (!entry) throw new Error(`备份缺少文件：${rel}`)
    return Buffer.from(await entry.async('uint8array'))
  }

  // ------------------------------------------------------------------
  // 差异预览
  // ------------------------------------------------------------------

  async previewBackup(filePath: string): Promise<BackupPreview> {
    const { zip, manifest } = await this.loadArchive(filePath)
    const groups = Object.fromEntries(
      (['history', 'notes', 'prompts', 'vault', 'agentSessions', 'agentTasks', 'agentFiles', 'agentSettings', 'config'] as BackupAssetGroup[])
        .map(group => [group, counts()])
    ) as Record<BackupAssetGroup, BackupGroupCounts>

    const entries = Object.entries(manifest.files)

    // 历史 / 笔记：按 ID 与本机业务数据深比较
    const localRecords = {
      conversation: new Map((await this.historyManager.all('conversation')).map(item => [item.id, item])),
      summary: new Map((await this.historyManager.all('summary')).map(item => [item.id, item]))
    }
    const localNotes = new Map((await this.noteManager.exportAll()).map(item => [item.id, item]))

    const compareJsonRecord = async (rel: string, local: unknown): Promise<'added' | 'unchanged' | 'conflicts'> => {
      if (local === undefined) return 'added'
      const incoming = JSON.parse((await this.archiveBuffer(zip, rel)).toString('utf8'))
      return isDeepStrictEqual(local, incoming) ? 'unchanged' : 'conflicts'
    }

    const sessionUnits = new Map<string, { entries: string[] }>()
    const vaultRoot = this.vaultRoot()

    for (const [rel, meta] of entries) {
      const mark = (group: BackupAssetGroup, kind: 'added' | 'unchanged' | 'conflicts'): void => {
        groups[group][kind]++
      }

      if (rel === 'config.json') continue

      const historyMatch = rel.match(/^data\/history\/(conversations|summaries)\/(.+)\.json$/)
      if (historyMatch) {
        const kind = historyMatch[1] === 'conversations' ? 'conversation' : 'summary'
        const id = decodeURIComponent(historyMatch[2])
        mark('history', await compareJsonRecord(rel, localRecords[kind].get(id)))
        continue
      }
      const noteMatch = rel.match(/^data\/notes\/(.+)\.json$/)
      if (noteMatch) {
        mark('notes', await compareJsonRecord(rel, localNotes.get(decodeURIComponent(noteMatch[1]))))
        continue
      }
      if (rel.startsWith('summary-prompts/')) {
        const localSha = await hashOrNull(path.join(this.dataRoot, 'summary-prompts', ...rel.slice('summary-prompts/'.length).split('/')))
        mark('prompts', localSha === null ? 'added' : localSha === meta.sha256 ? 'unchanged' : 'conflicts')
        continue
      }
      if (rel.startsWith('vault/')) {
        const localSha = await hashOrNull(path.join(vaultRoot, ...rel.slice('vault/'.length).split('/')))
        mark('vault', localSha === null ? 'added' : localSha === meta.sha256 ? 'unchanged' : 'conflicts')
        continue
      }
      if (rel.startsWith('agent-sessions/')) {
        const rest = rel.slice('agent-sessions/'.length)
        const top = rest.split('/')[0]
        const match = top.match(UUID_TAIL_RE)
        const sessionId = match ? match[1].toLowerCase() : (/^[0-9a-f-]{36}$/i.test(top) ? top.toLowerCase() : null)
        if (sessionId) {
          if (!sessionUnits.has(sessionId)) sessionUnits.set(sessionId, { entries: [] })
          sessionUnits.get(sessionId)!.entries.push(rel)
        }
        continue
      }
      if (rel.startsWith('data/agent-tasks/')) {
        const localSha = await hashOrNull(path.join(this.dataRoot, 'agent-tasks', ...rel.slice('data/agent-tasks/'.length).split('/')))
        mark('agentTasks', localSha === null ? 'added' : localSha === meta.sha256 ? 'unchanged' : 'conflicts')
        continue
      }
      if (rel.startsWith('data/userdot/.multideck/')) {
        const localSha = await hashOrNull(path.join(this.dataRoot, '.multideck', ...rel.slice('data/userdot/.multideck/'.length).split('/')))
        mark('agentFiles', localSha === null ? 'added' : localSha === meta.sha256 ? 'unchanged' : 'conflicts')
        continue
      }
      if (rel === 'data/agent/settings.json') {
        const localRaw = await readBufferOrNull(path.join(this.dataRoot, 'agent', 'settings.json'))
        if (!localRaw) {
          mark('agentSettings', 'added')
        } else {
          const incoming = (await this.archiveBuffer(zip, rel)).toString('utf8')
          try {
            const same = isDeepStrictEqual(JSON.parse(localRaw.toString('utf8')), JSON.parse(incoming))
            mark('agentSettings', same ? 'unchanged' : 'conflicts')
          } catch {
            mark('agentSettings', 'conflicts')
          }
        }
        continue
      }
      if (rel.startsWith('data/agent/skills/')) {
        const localSha = await hashOrNull(path.join(this.dataRoot, 'agent', 'skills', ...rel.slice('data/agent/skills/'.length).split('/')))
        mark('agentSettings', localSha === null ? 'added' : localSha === meta.sha256 ? 'unchanged' : 'conflicts')
        continue
      }
    }

    // Agent 会话按目录单元整体哈希比对：单元内任一条目缺失或不同即整体冲突。
    for (const [sessionId, unit] of sessionUnits) {
      let state: 'added' | 'unchanged' | 'conflicts' = 'unchanged'
      for (const rel of unit.entries) {
        const localSha = await hashOrNull(path.join(this.agentSessionsDir(), ...rel.slice('agent-sessions/'.length).split('/')))
        const expect = manifest.files[rel]?.sha256
        if (localSha === null || localSha !== expect) {
          state = localSha === null ? 'added' : 'conflicts'
          if (state === 'conflicts') break
        }
      }
      // 单元全部缺失才算新增；部分缺失按冲突处理（半成品状态不可静默放大）
      if (state === 'added') {
        // 单元全部缺失才算新增；只要有一条目落盘即为半成品，按冲突处理避免静默放大
        for (const rel of unit.entries) {
          if ((await hashOrNull(path.join(this.agentSessionsDir(), ...rel.slice('agent-sessions/'.length).split('/')))) !== null) {
            state = 'conflicts'
            break
          }
        }
      }
      groups.agentSessions[state]++
      void sessionId
    }

    // 配置键计数
    let configKeys = 0
    try {
      const configParsed = JSON.parse((await this.archiveBuffer(zip, 'config.json')).toString('utf8')) as Record<string, unknown>
      configKeys = Object.keys(configParsed).filter(key => (BACKUP_CONFIG_WHITELIST as readonly string[]).includes(key)).length
    } catch {
      configKeys = 0
    }

    const totalBytes = entries.reduce((sum, [, meta]) => sum + meta.size, 0)
    return {
      file: filePath,
      manifest: {
        exportedAt: manifest.exportedAt,
        appVersion: manifest.appVersion,
        entryCount: entries.length,
        totalBytes
      },
      groups,
      configKeys,
      sessionUnits: { total: sessionUnits.size }
    }
  }

  // ------------------------------------------------------------------
  // 恢复
  // ------------------------------------------------------------------

  async restoreBackup(filePath: string, options: BackupRestoreOptions): Promise<BackupRestoreResult> {
    const { zip, manifest } = await this.loadArchive(filePath)
    const warnings: string[] = []
    const renamedCopies: string[] = []
    const annotationFallbacks: string[] = []
    const stamp = renameStamp(new Date())
    const vaultRoot = this.vaultRoot()
    const groupCounts: Partial<Record<BackupAssetGroup, BackupGroupCounts>> = {}
    const bump = (group: BackupAssetGroup, kind: 'added' | 'unchanged' | 'conflicts'): void => {
      if (!groupCounts[group]) groupCounts[group] = counts()
      groupCounts[group]![kind]++
    }

    // ---------- 恢复前备份（仅将被覆盖/改名的文件与将被覆盖的配置） ----------
    let preRestoreBackupPath: string | null = null
    if (options.preRestoreBackup) {
      const backupDir = path.join(this.dataRoot, 'backups', `pre-restore-${stamp}-${randomUUID().slice(0, 8)}`)
      const safetyZip = new JSZip()
      const snapshotFile = async (abs: string, rel: string): Promise<void> => {
        const info = await stat(abs).catch(() => null)
        if (!info?.isFile()) return
        safetyZip.file(rel, lazyReadStream(abs), { binary: true })
      }
      for (const [rel, meta] of Object.entries(manifest.files)) {
        if (rel.startsWith('vault/')) {
          const abs = path.join(vaultRoot, ...rel.slice('vault/'.length).split('/'))
          const localSha = await hashOrNull(abs)
          if (localSha !== null && localSha !== meta.sha256) await snapshotFile(abs, `vault/${rel.slice('vault/'.length)}`)
        } else if (rel.startsWith('summary-prompts/')) {
          const abs = path.join(this.dataRoot, 'summary-prompts', ...rel.slice('summary-prompts/'.length).split('/'))
          const localSha = await hashOrNull(abs)
          if (localSha !== null && localSha !== meta.sha256) await snapshotFile(abs, rel)
        } else if (rel.startsWith('agent-sessions/')) {
          const abs = path.join(this.agentSessionsDir(), ...rel.slice('agent-sessions/'.length).split('/'))
          const localSha = await hashOrNull(abs)
          if (localSha !== null && localSha !== meta.sha256) await snapshotFile(abs, rel)
        } else if (rel.startsWith('data/agent-tasks/')) {
          const abs = path.join(this.dataRoot, 'agent-tasks', ...rel.slice('data/agent-tasks/'.length).split('/'))
          const localSha = await hashOrNull(abs)
          if (localSha !== null && localSha !== meta.sha256) await snapshotFile(abs, rel)
        } else if (rel.startsWith('data/userdot/.multideck/')) {
          const abs = path.join(this.dataRoot, '.multideck', ...rel.slice('data/userdot/.multideck/'.length).split('/'))
          const localSha = await hashOrNull(abs)
          if (localSha !== null && localSha !== meta.sha256) await snapshotFile(abs, rel.slice('data/userdot/'.length))
        } else if (rel === 'data/agent/settings.json') {
          await snapshotFile(path.join(this.dataRoot, 'agent', 'settings.json'), 'data/agent/settings.json')
        } else if (rel.startsWith('data/agent/skills/')) {
          const abs = path.join(this.dataRoot, 'agent', 'skills', ...rel.slice('data/agent/skills/'.length).split('/'))
          const localSha = await hashOrNull(abs)
          if (localSha !== null && localSha !== meta.sha256) await snapshotFile(abs, rel)
        }
      }
      // 配置白名单当前值快照（历史/笔记由 import 默认保留本机，不覆盖则不备份；
      // 勾选 overwriteRecords 时本机值仍可经管理器写前语义保留在磁盘历史里，不再复制）。
      const configSnapshot: Record<string, unknown> = {}
      try {
        const configParsed = JSON.parse((await this.archiveBuffer(zip, 'config.json')).toString('utf8')) as Record<string, unknown>
        for (const key of BACKUP_CONFIG_WHITELIST) {
          if (configParsed[key] !== undefined && this.store.get(key) !== undefined) {
            configSnapshot[key] = structuredClone(this.store.get(key))
          }
        }
      } catch {
        // 配置快照失败不阻断；warnings 汇总
        warnings.push('恢复前备份的配置快照读取失败')
      }
      safetyZip.file('config-before.json', JSON.stringify(configSnapshot, null, 2))
      try {
        await mkdir(backupDir, { recursive: true })
        const zipPath = path.join(backupDir, `pre-restore-safety.${BACKUP_FILE_EXTENSION}.zip`)
        await pipeline(
          safetyZip.generateNodeStream({ type: 'nodebuffer', compression: 'DEFLATE', streamFiles: true }),
          createWriteStream(zipPath)
        )
        preRestoreBackupPath = zipPath
      } catch (error) {
        throw new Error(`恢复前备份失败，已中断恢复：${error instanceof Error ? error.message : String(error)}`)
      }
    }

    // ---------- 历史与笔记（管理器合并接口） ----------
    const historyValues: { conversation: unknown[]; summary: unknown[] } = { conversation: [], summary: [] }
    const noteValues: unknown[] = []
    for (const rel of Object.keys(manifest.files)) {
      const historyMatch = rel.match(/^data\/history\/(conversations|summaries)\/.+\.json$/)
      if (historyMatch) {
        try {
          const parsed = JSON.parse((await this.archiveBuffer(zip, rel)).toString('utf8'))
          historyValues[historyMatch[1] === 'conversations' ? 'conversation' : 'summary'].push(parsed)
        } catch {
          warnings.push(`历史条目解析失败，已跳过：${rel}`)
        }
        continue
      }
      if (/^data\/notes\/.+\.json$/.test(rel)) {
        try {
          noteValues.push(JSON.parse((await this.archiveBuffer(zip, rel)).toString('utf8')))
        } catch {
          warnings.push(`笔记条目解析失败，已跳过：${rel}`)
        }
      }
    }
    const overwriteRecords = options.overwriteRecords === true
    if (historyValues.conversation.length) {
      const result = await this.historyManager.import('conversation', historyValues.conversation, overwriteRecords)
      groupCounts.history = { ...counts(), added: result.added, unchanged: result.unchanged, conflicts: result.conflicts }
    }
    if (historyValues.summary.length) {
      const result = await this.historyManager.import('summary', historyValues.summary, overwriteRecords)
      const existing = groupCounts.history ?? counts()
      groupCounts.history = {
        added: existing.added + result.added,
        unchanged: existing.unchanged + result.unchanged,
        conflicts: existing.conflicts + result.conflicts
      }
    }
    if (noteValues.length) {
      const result = await this.noteManager.import(noteValues, overwriteRecords)
      groupCounts.notes = { added: result.added, unchanged: result.unchanged, conflicts: result.conflicts }
    }

    // ---------- 通用文件族恢复 ----------
    const writeFileEntry = async (
      rel: string,
      targetAbs: string,
      conflictPolicy: 'rename-copy' | 'keep-local',
      overwrite: boolean,
      group: BackupAssetGroup,
      options2: { rewriteMindmapId?: boolean } = {}
    ): Promise<void> => {
      const meta = manifest.files[rel]
      if (!meta) return
      const localSha = await hashOrNull(targetAbs)
      if (localSha === meta.sha256) {
        bump(group, 'unchanged')
        return
      }
      let content = await this.archiveBuffer(zip, rel)
      if (localSha === null) {
        await atomicWriteBuffer(targetAbs, content)
        bump(group, 'added')
        return
      }
      if (overwrite) {
        await atomicWriteBuffer(targetAbs, content)
        bump(group, 'conflicts')
        return
      }
      if (conflictPolicy === 'keep-local') {
        bump(group, 'conflicts')
        return
      }
      // 保留双方：改名副本；导图/提示词重写 frontmatter id 避免撞 id 后不可见
      if (options2.rewriteMindmapId) content = rewriteMarkdownFrontmatterId(content)
      const renamed = renamedCopyName(path.basename(targetAbs), stamp)
      const targetDir = path.dirname(targetAbs)
      const renamedAbs = path.join(targetDir, renamed)
      // 幂等：同名副本已存在且内容一致时跳过（恢复中断重导不产生重复副本）
      const copySha = await sha256Buffer(content)
      const existingCopySha = await hashOrNull(renamedAbs)
      if (existingCopySha === copySha) {
        bump(group, 'conflicts')
        return
      }
      await atomicWriteBuffer(renamedAbs, content)
      if (rel.startsWith('vault/')) renamedCopies.push(posix(path.relative(vaultRoot, renamedAbs)))
      bump(group, 'conflicts')
    }

    const isAnnotationEntry = (rel: string): boolean =>
      rel.startsWith('vault/.multideck/annotations/documents/') || rel.startsWith('vault/.multideck/annotations/sources/')

    for (const rel of Object.keys(manifest.files)) {
      try {
        if (rel === 'config.json' || rel.startsWith('data/history/') || rel.startsWith('data/notes/')) continue

        if (rel.startsWith('summary-prompts/')) {
          const abs = path.join(this.dataRoot, 'summary-prompts', ...rel.slice('summary-prompts/'.length).split('/'))
          await writeFileEntry(rel, abs, 'rename-copy', false, 'prompts', { rewriteMindmapId: true })
          continue
        }

        if (rel.startsWith('vault/')) {
          const sub = rel.slice('vault/'.length)
          if (!vaultFileIncluded(sub)) continue
          if (isAnnotationEntry(rel) && rel.endsWith('.json')) continue // 批注 JSON 走 id 级合并（见下）
          const abs = path.join(vaultRoot, ...sub.split('/'))
          const rewriteId = sub.endsWith('.mindmap.md')
          await writeFileEntry(rel, abs, 'rename-copy', options.overwriteVault === true, 'vault', { rewriteMindmapId: rewriteId })
          continue
        }

        if (rel.startsWith('agent-sessions/')) continue // 会话按目录单元处理（见下）

        if (rel.startsWith('data/agent-tasks/')) {
          const abs = path.join(this.dataRoot, 'agent-tasks', ...rel.slice('data/agent-tasks/'.length).split('/'))
          await writeFileEntry(rel, abs, 'rename-copy', options.overwriteAgentFiles === true, 'agentTasks')
          continue
        }

        if (rel.startsWith('data/userdot/.multideck/')) {
          const abs = path.join(this.dataRoot, '.multideck', ...rel.slice('data/userdot/.multideck/'.length).split('/'))
          await writeFileEntry(rel, abs, 'rename-copy', options.overwriteAgentFiles === true, 'agentFiles')
          continue
        }

        if (rel === 'data/agent/settings.json') {
          const abs = path.join(this.dataRoot, 'agent', 'settings.json')
          const meta = manifest.files[rel]
          const localRaw = await readBufferOrNull(abs)
          if (!localRaw) {
            await atomicWriteBuffer(abs, await this.archiveBuffer(zip, rel))
            bump('agentSettings', 'added')
          } else {
            const incoming = (await this.archiveBuffer(zip, rel)).toString('utf8')
            let same = false
            try {
              same = isDeepStrictEqual(JSON.parse(localRaw.toString('utf8')), JSON.parse(incoming))
            } catch {
              same = localRaw.toString('utf8') === incoming
            }
            void meta
            if (same) bump('agentSettings', 'unchanged')
            else if (options.overwriteAgentSettings === true) {
              await atomicWriteBuffer(abs, Buffer.from(incoming, 'utf8'))
              bump('agentSettings', 'conflicts')
            } else {
              bump('agentSettings', 'conflicts')
              warnings.push('agent/settings.json 与本机不同，已保留本机（勾选覆盖开关可强制以备份为准）')
            }
          }
          continue
        }

        if (rel.startsWith('data/agent/skills/')) {
          const abs = path.join(this.dataRoot, 'agent', 'skills', ...rel.slice('data/agent/skills/'.length).split('/'))
          await writeFileEntry(rel, abs, 'rename-copy', options.overwriteAgentSettings === true, 'agentSettings')
          continue
        }
      } catch (error) {
        warnings.push(`恢复失败：${rel}（${error instanceof Error ? error.message : String(error)}）`)
      }
    }

    // ---------- Agent 会话目录单元 ----------
    const sessionUnits = new Map<string, string[]>()
    for (const rel of Object.keys(manifest.files)) {
      if (!rel.startsWith('agent-sessions/')) continue
      const rest = rel.slice('agent-sessions/'.length)
      const top = rest.split('/')[0]
      const match = top.match(UUID_TAIL_RE)
      const sessionId = match ? match[1].toLowerCase() : (/^[0-9a-f-]{36}$/i.test(top) ? top.toLowerCase() : null)
      if (!sessionId) continue
      if (!sessionUnits.has(sessionId)) sessionUnits.set(sessionId, [])
      sessionUnits.get(sessionId)!.push(rel)
    }
    for (const rels of sessionUnits.values()) {
      // 单元整体哈希：全部相同→跳过；全缺失→整体复制；部分/不同→按开关覆盖或保留本机
      let allUnchanged = true
      let allMissing = true
      for (const rel of rels) {
        const abs = path.join(this.agentSessionsDir(), ...rel.slice('agent-sessions/'.length).split('/'))
        const localSha = await hashOrNull(abs)
        if (localSha !== manifest.files[rel]?.sha256) allUnchanged = false
        if (localSha !== null) allMissing = false
      }
      if (allUnchanged) {
        bump('agentSessions', 'unchanged')
        continue
      }
      if (!allMissing && options.overwriteAgentSessions !== true) {
        bump('agentSessions', 'conflicts')
        continue
      }
      try {
        for (const rel of rels) {
          const abs = path.join(this.agentSessionsDir(), ...rel.slice('agent-sessions/'.length).split('/'))
          const content = await this.archiveBuffer(zip, rel)
          const localSha = await hashOrNull(abs)
          if (localSha === manifest.files[rel]?.sha256) continue
          await atomicWriteBuffer(abs, content)
        }
        bump('agentSessions', allMissing ? 'added' : 'conflicts')
      } catch (error) {
        warnings.push(`Agent 会话单元恢复失败（${error instanceof Error ? error.message : String(error)}）`)
        bump('agentSessions', 'conflicts')
      }
    }

    // ---------- 批注 id 级合并 ----------
    for (const rel of Object.keys(manifest.files)) {
      if (!isAnnotationEntry(rel) || !rel.endsWith('.json')) continue
      const sub = rel.slice('vault/'.length)
      const abs = path.join(vaultRoot, ...sub.split('/'))
      try {
        const incoming = JSON.parse((await this.archiveBuffer(zip, rel)).toString('utf8')) as {
          version?: number
          document?: { relativePath?: string }
          annotations?: Array<{ id: string; updatedAt: number; scope?: string }>
        }
        if (!Array.isArray(incoming.annotations)) {
          warnings.push(`批注备份格式无效，已跳过：${sub}`)
          continue
        }
        const localRaw = await readBufferOrNull(abs)
        if (!localRaw) {
          await atomicWriteBuffer(abs, await this.archiveBuffer(zip, rel))
          bump('vault', 'added')
          continue
        }
        // 字节一致（预览口径也是字节哈希）直接跳过，避免无效重写
        if ((await sha256Buffer(localRaw)) === manifest.files[rel]?.sha256) {
          bump('vault', 'unchanged')
          continue
        }
        let local: { annotations?: Array<{ id: string; updatedAt: number; scope?: string }> } & Record<string, unknown>
        try {
          local = JSON.parse(localRaw.toString('utf8'))
        } catch {
          warnings.push(`本机批注文件损坏，保留本机：${sub}`)
          annotationFallbacks.push(sub)
          bump('vault', 'conflicts')
          continue
        }
        const localAnnotations = Array.isArray(local.annotations) ? local.annotations : []
        if (isDeepStrictEqual(localAnnotations, incoming.annotations)) {
          bump('vault', 'unchanged')
          continue
        }
        const { merged, overflow } = mergeAnnotationEntries(localAnnotations, incoming.annotations, ANNOTATION_MAX_PER_FILE)
        if (overflow) {
          annotationFallbacks.push(sub)
          warnings.push(`批注合并超过单文件上限，已保留本机：${sub}`)
          bump('vault', 'conflicts')
          continue
        }
        await atomicWriteBuffer(abs, Buffer.from(JSON.stringify({ ...local, annotations: merged }, null, 2), 'utf8'))
        bump('vault', 'conflicts')
      } catch (error) {
        warnings.push(`批注合并失败：${sub}（${error instanceof Error ? error.message : String(error)}）`)
      }
    }

    // ---------- 配置白名单逐键覆盖 ----------
    let configKeysWritten = 0
    try {
      const configParsed = JSON.parse((await this.archiveBuffer(zip, 'config.json')).toString('utf8')) as Record<string, unknown>
      for (const key of BACKUP_CONFIG_WHITELIST) {
        if (!(key in configParsed)) continue
        let value = configParsed[key]
        if (key === 'apiConfig') {
          // 合并而非清空：备份只有剥离后的子键，本机其余子键保留
          const localValue = this.store.get('apiConfig')
          const base = localValue && typeof localValue === 'object' && !Array.isArray(localValue) ? { ...(localValue as Record<string, unknown>) } : {}
          if (value && typeof value === 'object' && !Array.isArray(value)) {
            for (const subKey of BACKUP_API_CONFIG_KEYS) {
              if ((value as Record<string, unknown>)[subKey] !== undefined) base[subKey] = (value as Record<string, unknown>)[subKey]
              else delete base[subKey]
            }
          }
          value = base
        }
        this.store.set(key, structuredClone(value))
        configKeysWritten++
      }
    } catch (error) {
      warnings.push(`配置恢复失败：${error instanceof Error ? error.message : String(error)}`)
    }

    return {
      groups: groupCounts,
      configKeysWritten,
      renamedCopies,
      annotationFallbacks,
      preRestoreBackupPath,
      warnings
    }
  }
}

/** 供 IPC 层构造：备份文件保存/打开对话框的默认文件名。 */
export function defaultBackupFileName(): string {
  const stamp = renameStamp(new Date())
  return `multideck-backup-${stamp}.${BACKUP_FILE_EXTENSION}`
}

/** 备份文件对话框过滤器（导出/导入共用）。 */
export const BACKUP_DIALOG_FILTER = { name: 'MultiDeck 备份', extensions: [BACKUP_FILE_EXTENSION, 'zip'] }
