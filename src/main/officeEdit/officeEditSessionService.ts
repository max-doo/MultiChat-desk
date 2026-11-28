/**
 * officeEditSessionService：.docx 编辑会话的主进程编排层。
 *
 * 职责（impl-plan 第 2/6/7 节）：
 * - 会话生命周期：open（读字节+worker parse+探测合一）→ save（组装+验证+备份+原子写）→ close；
 * - 原始字节主线程持副本：worker 崩溃后按会话重放 open 恢复，渲染层无感；
 * - 冲突检测：mtime/大小乐观并发校验（与文本编辑同语义）；
 * - 备份：首次写盘前复制原件到 .multichat/office-backup/（每文件最近 3 份）；
 * - 原子写：temp+rename + markWorkspaceSelfWrite；输出与磁盘一致跳过写入（mtime 不变）。
 *
 * worker 线程只做引擎计算；文件 IO、路径安全、会话归属都在这里。
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, copyFile, rm, stat } from 'node:fs/promises'
import { rename, writeFile as fsWriteFile } from 'node:fs/promises'
import path from 'node:path'
import {
  assertSafePath,
  markWorkspaceSelfWrite
} from '../services/workbenchService'
import { OFFICE_PREVIEW_MAX_BYTES } from '../../shared/types/workbench'
import type {
  OfficeEditOpenResult,
  OfficeEditSaveInput,
  OfficeEditSaveResult,
  OfficeEditSaveReport,
  OfficeEditConflictInfo,
  OfficeEditModel
} from '../../shared/types/officeEdit'
import { callOfficeEngine } from './workerHost'

interface SessionRecord {
  sessionId: string
  workspaceRoot: string
  relativePath: string
  absolutePath: string
  /** 打开时（或上次成功写盘后）的磁盘字节基线 */
  bytes: Uint8Array
  mtime: number
  size: number
  /** 打开时刻（LRU 驱逐依据） */
  openedAt: number
  /** worker 侧的会话键：崩溃重放后与内存记录重新对齐 */
  workerSessionKey: string
  /** 首次 open 的模型快照：同路径重复打开时直接复用 */
  modelSnapshot?: OfficeEditModel
  lockStatsSnapshot?: OfficeEditModel['lockStats']
}

const sessions = new Map<string, SessionRecord>()
/** 同一路径只允许一个编辑会话：后开的覆盖（先旧 close，避免双写） */
const sessionByPath = new Map<string, string>()

const MAX_SESSIONS = 3
const BACKUP_KEEP = 3

function sessionKey(workspaceRoot: string, relativePath: string): string {
  return `${workspaceRoot}::${relativePath}`
}

interface WorkerOpenResponse {
  editable: boolean
  reason?: string
  lockStats?: OfficeEditModel['lockStats']
  model?: OfficeEditModel
  hasEditableText?: boolean
}

interface WorkerSaveResponse {
  savedBytes?: ArrayBuffer
  identicalToSource: boolean
  verify: { ok: boolean; detail: string }
  warnings: string[]
  stats: { original: number; generated: number; deleted: number; reinserted: number }
}

async function readDocxBytesOrThrow(absolutePath: string): Promise<{ bytes: Uint8Array; mtime: number; size: number }> {
  const fileStat = await stat(absolutePath)
  if (fileStat.isDirectory()) throw new Error('目标是目录')
  if (fileStat.size > OFFICE_PREVIEW_MAX_BYTES) throw new Error('文件超过 10MB 编辑上限')
  const buffer = await readFile(absolutePath)
  return {
    bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.length),
    mtime: fileStat.mtimeMs,
    size: fileStat.size
  }
}

/** worker 侧 open（ transferable 字节零拷贝进 worker；主线程保留独立副本用于恢复） */
async function openInWorker(workerSessionKey: string, bytes: Uint8Array): Promise<WorkerOpenResponse> {
  const copy = bytes.slice()
  return callOfficeEngine<WorkerOpenResponse>(
    'open',
    { sessionId: workerSessionKey, bytes: copy.buffer },
    120_000,
    [copy.buffer]
  )
}

export async function openOfficeEditSession(
  workspaceRoot: string,
  relativePath: string
): Promise<OfficeEditOpenResult> {
  const absolutePath = await assertSafePath(workspaceRoot, relativePath)
  if (path.extname(absolutePath).toLowerCase() !== '.docx') {
    throw new Error('仅支持编辑 .docx 文件')
  }

  // 同路径重复打开：复用现有会话（模型以首次打开为准；渲染层在同文件内只会有一个编辑实例）
  const key = sessionKey(workspaceRoot, relativePath)
  const existingId = sessionByPath.get(key)
  const existing = existingId ? sessions.get(existingId) : undefined
  if (existing) {
    return {
      editable: true,
      sessionId: existing.sessionId,
      model: existing.modelSnapshot,
      lockStats: existing.lockStatsSnapshot
    }
  }

  // 会话上限：淘汰最旧会话（字节级保存可幂等恢复，见 saveSession 重放逻辑）
  let evictedPath: string | undefined
  if (sessions.size >= MAX_SESSIONS) {
    const oldest = [...sessions.values()].sort((a, b) => a.openedAt - b.openedAt)[0]
    if (oldest) {
      await closeOfficeEditSession(oldest.sessionId, workspaceRoot)
      evictedPath = oldest.relativePath
    }
  }

  const { bytes, mtime, size } = await readDocxBytesOrThrow(absolutePath)
  const sessionId = randomUUID()
  const workerSessionKey = randomUUID()

  const opened = await openInWorker(workerSessionKey, bytes)
  if (!opened.editable) {
    return {
      editable: false,
      reason: opened.reason ?? 'parse-error',
      lockStats: opened.lockStats
    }
  }

  const model: OfficeEditModel | undefined = opened.model
    ? { ...opened.model, mtime, size }
    : undefined

  sessions.set(sessionId, {
    sessionId,
    workspaceRoot,
    relativePath,
    absolutePath,
    bytes,
    mtime,
    size,
    openedAt: Date.now(),
    workerSessionKey,
    modelSnapshot: model,
    lockStatsSnapshot: opened.lockStats
  })
  sessionByPath.set(key, sessionId)

  return {
    editable: true,
    lockStats: opened.lockStats,
    sessionId,
    model,
    evictedPath
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** .multichat/office-backup/：每文件保留最近 3 份（保存前的原件）。 */
async function backupOriginal(record: SessionRecord, diskBytes: Uint8Array): Promise<string | undefined> {
  try {
    const backupDir = path.join(record.workspaceRoot, '.multichat', 'office-backup')
    await mkdir(backupDir, { recursive: true })
    const safeName = record.relativePath.replace(/[\\/:*?"<>|]/g, '__')
    const stamp = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const stampText = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`
    const target = path.join(backupDir, `${safeName}.${stampText}.docx`)

    // 与最新备份字节一致则跳过（重复保存不产生重复备份）
    const existing = (await readdir(backupDir).catch(() => [] as string[]))
      .filter((name) => name.startsWith(`${safeName}.`) && name.endsWith('.docx'))
      .sort()
    if (existing.length > 0) {
      const newest = await readFile(path.join(backupDir, existing[existing.length - 1])).catch(() => null)
      if (newest && bytesEqual(new Uint8Array(newest.buffer, newest.byteOffset, newest.length), diskBytes)) {
        return undefined
      }
    }

    await copyFile(record.absolutePath, target)

    const after = (await readdir(backupDir).catch(() => [] as string[]))
      .filter((name) => name.startsWith(`${safeName}.`) && name.endsWith('.docx'))
      .sort()
    for (const stale of after.slice(0, Math.max(0, after.length - BACKUP_KEEP))) {
      await rm(path.join(backupDir, stale), { force: true }).catch(() => undefined)
    }
    return target
  } catch {
    return undefined
  }
}

async function writeOfficeBytesAtomic(absolutePath: string, workspaceRoot: string, bytes: Uint8Array): Promise<{ mtime: number; size: number }> {
  markWorkspaceSelfWrite(workspaceRoot)
  const parentDir = path.dirname(absolutePath)
  await mkdir(parentDir, { recursive: true })
  const tempFile = path.join(parentDir, `.${path.basename(absolutePath)}.${randomUUID()}.tmp`)
  try {
    await fsWriteFile(tempFile, bytes)
    await rename(tempFile, absolutePath)
  } catch (err) {
    try {
      await fsWriteFile(absolutePath, bytes)
    } catch {
      throw err
    }
  } finally {
    await rm(tempFile, { force: true }).catch(() => undefined)
  }
  const fileStat = await stat(absolutePath)
  return { mtime: fileStat.mtimeMs, size: fileStat.size }
}

/**
 * 保存：验证链 → 备份 → 原子写。
 * 任一验证失败拒绝落盘且会话保留；输出与磁盘一致跳过写入；
 * 冲突返回磁盘指纹由渲染层裁决（force 重试）。
 */
export async function saveOfficeEditSession(input: OfficeEditSaveInput): Promise<OfficeEditSaveResult> {
  const record = sessions.get(input.sessionId)
  if (!record || record.workspaceRoot !== input.workspaceRoot) {
    return { status: 'session-lost' }
  }

  // —— 冲突检测：磁盘 mtime/大小领先会话基线且非自写 ——
  let diskStat: { mtime: number; size: number } | null = null
  try {
    const fileStat = await stat(record.absolutePath)
    diskStat = { mtime: fileStat.mtimeMs, size: fileStat.size }
  } catch {
    diskStat = null
  }
  if (!input.force && diskStat) {
    const drifted =
      Math.abs(diskStat.mtime - record.mtime) > 2 || diskStat.size !== record.size
    if (drifted) {
      const conflict: OfficeEditConflictInfo = {
        diskMtime: diskStat.mtime,
        diskSize: diskStat.size,
        sessionMtime: record.mtime
      }
      return { status: 'conflict', conflict }
    }
  }

  // —— worker 组装 + 引擎保存 + 验证链（worker 崩溃/会话丢失时按字节重放恢复一次）——
  let saved: WorkerSaveResponse
  try {
    saved = await callOfficeEngine<WorkerSaveResponse>(
      'save',
      { sessionId: record.workerSessionKey, sequence: input.sequence },
      120_000
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (!message.includes('session-lost')) throw err
    // worker 重启丢会话：主线程字节基线重放 open 后重试一次。
    // 防御：只有磁盘与会话基线一致（或 force）才允许重放——否则旧字节模型覆盖新版本不可接受。
    if (!input.force && diskStat) {
      const drifted = Math.abs(diskStat.mtime - record.mtime) > 2 || diskStat.size !== record.size
      if (drifted) {
        return {
          status: 'conflict',
          conflict: { diskMtime: diskStat.mtime, diskSize: diskStat.size, sessionMtime: record.mtime }
        }
      }
    }
    await openInWorker(record.workerSessionKey, record.bytes)
    saved = await callOfficeEngine<WorkerSaveResponse>(
      'save',
      { sessionId: record.workerSessionKey, sequence: input.sequence },
      120_000
    )
  }

  if (!saved.verify.ok) {
    return { status: 'verify-failed', detail: saved.verify.detail }
  }
  if (!saved.savedBytes) {
    return { status: 'verify-failed', detail: 'worker returned no bytes' }
  }
  const outputBytes = new Uint8Array(saved.savedBytes)

  // —— 输出与磁盘一致跳过写入（mtime 不变、不触发 watcher）——
  const diskBuffer = await readFile(record.absolutePath).catch(() => null)
  if (diskBuffer) {
    const diskBytes = new Uint8Array(diskBuffer.buffer, diskBuffer.byteOffset, diskBuffer.length)
    if (bytesEqual(diskBytes, outputBytes)) {
      record.bytes = outputBytes.slice()
      record.mtime = diskStat?.mtime ?? record.mtime
      record.size = outputBytes.length
      return { status: 'skipped-identical' }
    }
  }

  // —— 备份原件（保存前） ——
  const backupPath = await backupOriginal(record, record.bytes)

  // —— 原子写 ——
  const written = await writeOfficeBytesAtomic(record.absolutePath, record.workspaceRoot, outputBytes)

  // 会话基线推进到刚写入的版本（多次保存契约的磁盘侧）
  record.bytes = outputBytes.slice()
  record.mtime = written.mtime
  record.size = written.size

  const report: OfficeEditSaveReport = {
    verified: true,
    backupPath,
    mtime: written.mtime,
    size: written.size
  }
  return { status: 'saved', report }
}

export async function closeOfficeEditSession(
  sessionId: string,
  _workspaceRoot: string
): Promise<{ closed: boolean }> {
  const record = sessions.get(sessionId)
  if (!record) return { closed: false }
  sessions.delete(sessionId)
  sessionByPath.delete(sessionKey(record.workspaceRoot, record.relativePath))
  try {
    await callOfficeEngine('close', { sessionId: record.workerSessionKey }, 10_000)
  } catch {
    // worker 已死或会话已丢：关闭语义已达成
  }
  return { closed: true }
}

/** 工作区切换/应用退出时清理 */
export async function closeAllOfficeEditSessions(): Promise<void> {
  const ids = [...sessions.keys()]
  for (const id of ids) {
    const record = sessions.get(id)
    if (record) await closeOfficeEditSession(id, record.workspaceRoot)
  }
}