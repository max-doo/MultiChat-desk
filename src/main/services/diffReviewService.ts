/**
 * Agent Diff Review 基线旁路存储。
 * - 存储：`<workspaceRoot>/.multideck/diff-review/index.json` + `blobs/<sha1key>.baseline.md`
 * - key = sha1(工作区相对 posix 路径) 前 32 位，与 annotationService 同模式（工作区根不参与散列）
 * - 所有写入 temp + rename 原子化；同工作区的索引写入与基线读写串行
 * - 消亡检测（惰性）：listReviewRecords 比对当前文件与基线 blob，CRLF→LF 归一化后逐字节相等或文件缺失即删记录
 *
 * 设计见 docs/workbench/agent-diff-review-design.md。
 * 本服务不 import electron，事件通过注入的 emitter 广播，保证 esbuild 无头测试可加载。
 */

import { createHash, randomUUID } from 'crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'fs/promises'
import path from 'path'
import type {
  DiffReviewChangedPayload,
  DiffReviewRecord,
  DiffReviewRecordSummary
} from '../../shared/types/diffReview'

const DIFF_REVIEW_DIR = '.multideck/diff-review'
const MAX_BASELINE_BLOB_BYTES = 10 * 1024 * 1024

export class DiffReviewCorruptError extends Error {}

const sha1 = (value: string): string => createHash('sha1').update(value).digest('hex').slice(0, 32)
const rootKey = (root: string): string => {
  const resolved = path.resolve(root)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}
const posix = (value: string): string => value.split(path.sep).join('/')

const locks = new Map<string, Promise<unknown>>()
function serial<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve()
  const next = prev.then(operation, operation)
  const stored = next.then(() => undefined, () => undefined)
  locks.set(key, stored)
  void stored.finally(() => {
    if (locks.get(key) === stored) locks.delete(key)
  })
  return next
}

type DiffReviewEventEmitter = (payload: DiffReviewChangedPayload) => void
let eventEmitter: DiffReviewEventEmitter | null = null

/**
 * 注入事件广播器（ipcHandlers 注册时接线到 BrowserWindow 广播）。
 * 未注入时事件静默丢弃——服务本身持久化语义不受影响。
 */
export function setDiffReviewEventEmitter(emitter: DiffReviewEventEmitter | null): void {
  eventEmitter = emitter
}

/**
 * 审阅功能开关谓词（ipcHandlers 注册时接线到 electron-store 读取）。
 * 未注入时默认视为开启；关闭期间：
 * - ensureBaseline 不创建新记录（"默认全部接受"语义的实现——不留待审阅痕迹）；
 * - getRecord/listReviewRecords 返回空（防御性兜底，渲染层审阅 UI 全部由记录驱动）。
 * 写入路径（rewriteBaseline/deleteReviewRecord/purgeAllReviewRecords）不受门控——
 * 撤回链恢复与关闭时清理存量记录必须在关闭状态下仍可执行。
 */
type DiffReviewEnabledPredicate = () => boolean
let enabledPredicate: DiffReviewEnabledPredicate | null = null

export function setDiffReviewEnabledPredicate(predicate: DiffReviewEnabledPredicate | null): void {
  enabledPredicate = predicate
}

function isDiffReviewEnabled(): boolean {
  return enabledPredicate ? enabledPredicate() : true
}

function emitChanged(filePath: string, kind: DiffReviewChangedPayload['kind']): void {
  try {
    eventEmitter?.({ filePath, kind })
  } catch {
    // 广播失败不得回滚已完成的持久化
  }
}

interface DiffReviewIndexEntry {
  filePath: string
  blobFile: string | null
  baselineCapturedAt: number
  createdBySessionId: string
  updatedAt: number
  isNewFile: boolean
  revision?: string
}

interface DiffReviewIndex {
  version: number
  records: Record<string, DiffReviewIndexEntry>
}

const indexFile = (root: string): string => path.join(root, DIFF_REVIEW_DIR, 'index.json')
const blobFile = (root: string, key: string): string =>
  path.join(root, DIFF_REVIEW_DIR, 'blobs', `${key}.baseline.md`)

function normalizeRelativePath(filePath: string): string {
  const normalized = posix(String(filePath ?? '').trim())
  if (
    !normalized ||
    path.isAbsolute(normalized) ||
    normalized.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalized) ||
    normalized.split('/').some((seg) => seg === '..' || seg === '')
  ) {
    throw new Error('文件路径必须是工作区内的 posix 相对路径')
  }
  return normalized
}

function assertWorkspaceRoot(workspaceRoot: string): void {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') {
    throw new Error('非法的工作区根路径')
  }
}

async function atomicWriteText(filePath: string, text: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
  const temporary = `${filePath}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, text, 'utf8')
    await rename(temporary, filePath)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

async function atomicWriteBuffer(filePath: string, data: Buffer): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
  const temporary = `${filePath}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, data)
    await rename(temporary, filePath)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

async function writeIndex(root: string, index: DiffReviewIndex): Promise<void> {
  await atomicWriteText(indexFile(root), JSON.stringify(index, null, 2))
}

async function readIndex(root: string): Promise<DiffReviewIndex> {
  let raw: string
  try {
    raw = await readFile(indexFile(root), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, records: {} }
    throw error
  }
  try {
    const parsed = JSON.parse(raw) as DiffReviewIndex
    if (!parsed || typeof parsed !== 'object' || typeof parsed.records !== 'object' || !parsed.records) {
      throw new Error('structure')
    }
    return parsed
  } catch {
    throw new DiffReviewCorruptError(`审阅索引损坏：${indexFile(root)}`)
  }
}

/**
 * EOL 逐字节归一化（编码无关）：`\r\n` → `\n`、孤 `\r` → `\n`，
 * 与 diff 引擎 `text.replace(/\r\n?/g, '\n')`（gitDiff.ts）完全同口径，
 * 避免 EOL 差异造成"投影为空但记录永不消亡"的僵尸 badge。
 */
function normalizeEolBytes(buf: Buffer): Buffer {
  let hasCr = false
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0d) {
      hasCr = true
      break
    }
  }
  if (!hasCr) return buf
  const out = Buffer.allocUnsafe(buf.length)
  let written = 0
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0d) {
      // \r\n：CR 丢弃，LF 照常写入；孤 \r：按引擎口径替换为 \n
      if (!(i + 1 < buf.length && buf[i + 1] === 0x0a)) out[written++] = 0x0a
      continue
    }
    out[written++] = buf[i]
  }
  return out.subarray(0, written)
}

function revisionOf(entry: DiffReviewIndexEntry): string {
  return entry.revision ?? `legacy:${entry.baselineCapturedAt}:${entry.updatedAt}:${entry.createdBySessionId}`
}

/**
 * 消亡判定的纯比较：文件字节流缺失返回 'missing'，与基线逐字节相等（EOL 归一化后）返回 'equal'，
 * 否则 'differs'。isNewFile 记录的基线是"无"——空文件即相等。
 */
async function compareWithBaseline(
  root: string,
  entry: DiffReviewIndexEntry
): Promise<'missing' | 'equal' | 'differs' | 'unknown'> {
  let current: Buffer
  try {
    current = await readFile(path.join(root, entry.filePath))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    return 'unknown'
  }
  const currentNorm = normalizeEolBytes(current)
  if (entry.isNewFile) {
    return currentNorm.length === 0 ? 'equal' : 'differs'
  }
  if (!entry.blobFile) return 'unknown'
  let baseline: Buffer
  try {
    baseline = await readFile(path.join(root, DIFF_REVIEW_DIR, 'blobs', entry.blobFile))
  } catch {
    // 基线 blob 缺失/读失败：无法判定相等，保守保留记录（绝不因猜测销毁基线）
    return 'unknown'
  }
  return normalizeEolBytes(baseline).equals(currentNorm) ? 'equal' : 'differs'
}

function toSummary(entry: DiffReviewIndexEntry): DiffReviewRecordSummary {
  return {
    filePath: entry.filePath,
    isNewFile: entry.isNewFile,
    baselineCapturedAt: entry.baselineCapturedAt,
    createdBySessionId: entry.createdBySessionId,
    updatedAt: entry.updatedAt
  }
}

/**
 * 捕获审阅基线（幂等：已有记录则 noop）。
 * - content 为 null：新建文件，无 blob（创建型审阅）
 * - content 为 undefined：快照缺失（扫描预算熔断等），fail-closed 不创建记录
 * - content 超 10 MiB：不创建记录（fail-closed）
 */
export async function ensureBaseline(
  workspaceRoot: string,
  filePath: string,
  content: Buffer | string | null | undefined,
  sessionId: string
): Promise<void> {
  if (!isDiffReviewEnabled()) return
  assertWorkspaceRoot(workspaceRoot)
  if (content === undefined) return
  const relativePath = normalizeRelativePath(filePath)
  const bytes = content === null ? null : Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
  if (bytes !== null && bytes.length > MAX_BASELINE_BLOB_BYTES) return
  const key = sha1(relativePath)
  const created = await serial(rootKey(workspaceRoot), async () => {
    const index = await readIndex(workspaceRoot)
    if (index.records[key]) return false
    const now = Date.now()
    let blobName: string | null = null
    if (bytes !== null) {
      blobName = `${key}.baseline.md`
      await atomicWriteBuffer(blobFile(workspaceRoot, key), bytes)
    }
    index.records[key] = {
      filePath: relativePath,
      blobFile: blobName,
      baselineCapturedAt: now,
      createdBySessionId: String(sessionId ?? ''),
      updatedAt: now,
      isNewFile: bytes === null,
      revision: randomUUID()
    }
    await writeIndex(workspaceRoot, index)
    return true
  })
  if (created) emitChanged(relativePath, 'created')
}

/** 读单条完整记录（含基线全文）；不存在或基线 blob 缺失返回 null 基线语义以外的 null。 */
export async function getReviewRecord(
  workspaceRoot: string,
  filePath: string
): Promise<DiffReviewRecord | null> {
  if (!isDiffReviewEnabled()) return null
  assertWorkspaceRoot(workspaceRoot)
  const relativePath = normalizeRelativePath(filePath)
  const key = sha1(relativePath)
  return serial(rootKey(workspaceRoot), async () => {
    const index = await readIndex(workspaceRoot)
    const entry = index.records[key]
    if (!entry) return null
    let baselineText: string | null = null
    if (!entry.isNewFile && entry.blobFile) {
      try {
        baselineText = await readFile(
          path.join(workspaceRoot, DIFF_REVIEW_DIR, 'blobs', entry.blobFile),
          'utf8'
        )
      } catch {
        baselineText = null
      }
    }
    return { ...toSummary(entry), baselineText, revision: revisionOf(entry) }
  })
}

/**
 * 列出全部审阅记录摘要（文件树 badge 消费）。
 * 惰性消亡检测：逐条比对当前文件与基线 blob——文件缺失或内容相等即删记录并广播 diffReview:changed。
 * 判据为 CRLF→LF 归一化后逐字节相等；读取失败保守保留（宁留 badge 不错毁基线）。
 */
export async function listReviewRecords(workspaceRoot: string): Promise<DiffReviewRecordSummary[]> {
  if (!isDiffReviewEnabled()) return []
  assertWorkspaceRoot(workspaceRoot)
  const index = await readIndex(workspaceRoot)
  const entries = Object.entries(index.records)
  const alive: DiffReviewRecordSummary[] = []

  for (const [key, entry] of entries) {
    const verdict = await compareWithBaseline(workspaceRoot, entry)
    if (verdict === 'missing' || verdict === 'equal') {
      const died = await removeReviewRecord(workspaceRoot, entry.filePath, async (current) => {
        if (revisionOf(current) !== revisionOf(entry)) return false
        const recheck = await compareWithBaseline(workspaceRoot, current)
        return recheck === 'missing' || recheck === 'equal'
      })
      if (died) continue
      const refreshed = await readIndex(workspaceRoot)
      const current = refreshed.records[key]
      if (current) alive.push(toSummary(current))
      continue
    }
    alive.push(toSummary(entry))
  }

  return alive.sort((a, b) => a.filePath.localeCompare(b.filePath))
}

/**
 * 批准操作后的整基线重写（幂等重建语义）：
 * - 记录不存在时按给定基线重建（isNewFile 为 false、createdBySessionId 为 'undo-restore'），撤回链在记录消亡后仍可回溯
 * - 记录存在时覆盖 blob；isNewFile 翻转为 false（baselineText 非空语义：空字符串表示"原文件为空"而非新建）
 * - newBaselineText 为 null（撤回"新建文件拒绝"路径）：重建/覆盖为创建型审阅记录——isNewFile 翻转为 true、
 *   blobFile 置空并删除既有 blob、createdBySessionId 重置为 'undo-restore'、时间戳刷新。
 *   null 路径整体视为撤回链的恢复工件（无论重建还是覆盖），与 string 覆盖保留原始归因不对称是刻意的。
 */
export async function rewriteBaseline(
  workspaceRoot: string,
  filePath: string,
  newBaselineText: string | null
): Promise<void> {
  assertWorkspaceRoot(workspaceRoot)
  const relativePath = normalizeRelativePath(filePath)
  if (newBaselineText !== null && typeof newBaselineText !== 'string') {
    throw new Error('基线内容必须是字符串或 null')
  }
  const key = sha1(relativePath)

  if (newBaselineText === null) {
    const rewritten = await serial(rootKey(workspaceRoot), async () => {
      const index = await readIndex(workspaceRoot)
      const now = Date.now()
      const existing = index.records[key]
      const staleBlobFile = existing?.blobFile ?? null
      index.records[key] = {
        filePath: relativePath,
        blobFile: null,
        baselineCapturedAt: now,
        createdBySessionId: 'undo-restore',
        updatedAt: now,
        isNewFile: true,
        revision: randomUUID()
      }
      // 先落 index 再删旧 blob：崩溃残留孤儿 blob 无害，反向顺序会产生 isNewFile=false 却无 blob 的半态。
      await writeIndex(workspaceRoot, index)
      if (staleBlobFile) {
        await rm(path.join(workspaceRoot, DIFF_REVIEW_DIR, 'blobs', staleBlobFile), {
          force: true
        }).catch(() => undefined)
      }
      return true
    })
    if (rewritten) emitChanged(relativePath, 'baseline-rewritten')
    return
  }

  const bytes = Buffer.from(newBaselineText, 'utf8')
  if (bytes.length > MAX_BASELINE_BLOB_BYTES) throw new Error('基线内容超过 10MiB 上限')
  const rewritten = await serial(rootKey(workspaceRoot), async () => {
    const index = await readIndex(workspaceRoot)
    const now = Date.now()
    const existing = index.records[key]
    const blobName = `${key}.baseline.md`
    await atomicWriteBuffer(blobFile(workspaceRoot, key), bytes)
    if (existing) {
      index.records[key] = {
        ...existing,
        blobFile: blobName,
        isNewFile: false,
        updatedAt: now,
        revision: randomUUID()
      }
    } else {
      index.records[key] = {
        filePath: relativePath,
        blobFile: blobName,
        baselineCapturedAt: now,
        createdBySessionId: 'undo-restore',
        updatedAt: now,
        isNewFile: false,
        revision: randomUUID()
      }
    }
    await writeIndex(workspaceRoot, index)
    return true
  })
  if (rewritten) emitChanged(relativePath, 'baseline-rewritten')
}

/** 指定版本时，编辑器的零差异信号仅请求磁盘复核。 */
export async function deleteReviewRecord(
  workspaceRoot: string,
  filePath: string,
  expectedRevision?: string
): Promise<void> {
  assertWorkspaceRoot(workspaceRoot)
  const relativePath = normalizeRelativePath(filePath)
  await removeReviewRecord(workspaceRoot, relativePath, expectedRevision === undefined ? undefined : async (entry) => {
    if (entry.isNewFile || revisionOf(entry) !== expectedRevision) return false
    return (await compareWithBaseline(workspaceRoot, entry)) === 'equal'
  })
}

async function removeReviewRecord(
  workspaceRoot: string,
  relativePath: string,
  shouldDelete?: (entry: DiffReviewIndexEntry) => Promise<boolean>
): Promise<boolean> {
  const key = sha1(relativePath)
  const deleted = await serial(rootKey(workspaceRoot), async () => {
    const index = await readIndex(workspaceRoot)
    const entry = index.records[key]
    if (!entry) return false
    if (shouldDelete && !(await shouldDelete(entry))) return false
    delete index.records[key]
    // 先落 index 再删 blob：崩溃残留孤儿 blob 无害，反向顺序会产生有记录无 blob 的僵尸。
    await writeIndex(workspaceRoot, index)
    if (entry.blobFile) {
      await rm(path.join(workspaceRoot, DIFF_REVIEW_DIR, 'blobs', entry.blobFile), {
        force: true
      }).catch(() => undefined)
    }
    return true
  })
  if (deleted) emitChanged(relativePath, 'deleted')
  return deleted
}

/**
 * 清空工作区全部审阅记录（含 blob）。仅在用户关闭审阅功能开关时调用——
 * 语义为"存量待审阅视为全部接受"：基线被吃掉，文件内容不动。
 * 记录读不出来的损坏 index 视为无记录（purge 是清扫路径，不因损坏而中断开关）。
 * 逐条删除事件照常广播，渲染层 badge/编辑器投影经 diffReview:changed 实时消亡。
 */
export async function purgeAllReviewRecords(workspaceRoot: string): Promise<number> {
  assertWorkspaceRoot(workspaceRoot)
  let filePaths: string[]
  try {
    const index = await readIndex(workspaceRoot)
    filePaths = Object.values(index.records).map((entry) => entry.filePath)
  } catch {
    filePaths = []
  }
  for (const filePath of filePaths) {
    await deleteReviewRecord(workspaceRoot, filePath).catch(() => undefined)
  }
  return filePaths.length
}
