/**
 * officeEditSessionService：.docx 编辑的主进程字节保管层。
 *
 * 新架构职责：
 * - open：读文件字节 + 磁盘指纹（mtime/size/sha256）下发渲染层，按
 *   workspaceRoot+relativePath 键控记录 mtime 基线（无会话 ID——渲染层同路径
 *   只会有一个编辑实例）；parse/装配全部在渲染层完成，主进程不接触文档模型；
 * - write：写前按渲染层回传的 baseMtime 做冲突检测 → 备份原件 → 原子写；
 *   输出与磁盘字节一致时跳过写入（mtime 不变、不触发 watcher）；
 * - close：幂等清理该路径的基线记录。
 *
 * 文件 IO、路径安全（assertSafePath）、自写标记（markWorkspaceSelfWrite）都在这里。
 */
import { createHash, randomUUID } from 'node:crypto'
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
  OfficeEditWriteInput,
  OfficeEditWriteResult
} from '../../shared/types/officeEdit'
import { isEncryptedOoxml } from '../vendor/genoffice/ipc-support/ooxml-encrypted'

interface BaselineRecord {
  workspaceRoot: string
  relativePath: string
  mtime: number
  size: number
}

/** 按 workspaceRoot::relativePath 键控的 mtime 基线（open 建立、write 推进、close 清理） */
const baselines = new Map<string, BaselineRecord>()

const BACKUP_KEEP = 3
/** officeedit 编辑链支持的扩展名（xlsm/xltx 与 xlsx 同为 zip 容器） */
const OFFICE_EDIT_EXTENSIONS = new Set(['.docx', '.xlsx', '.xlsm', '.xltx'])
/** FAT/网络盘 mtime 粒度容差，与文本编辑链同语义 */
const MTIME_TOLERANCE_MS = 2

function baselineKey(workspaceRoot: string, relativePath: string): string {
  return `${workspaceRoot}::${relativePath}`
}

async function readDocxBytesOrThrow(
  absolutePath: string
): Promise<{ bytes: Uint8Array; mtime: number; size: number }> {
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

export async function openOfficeEditFile(
  workspaceRoot: string,
  relativePath: string
): Promise<OfficeEditOpenResult> {
  const absolutePath = await assertSafePath(workspaceRoot, relativePath)
  if (!OFFICE_EDIT_EXTENSIONS.has(path.extname(absolutePath).toLowerCase())) {
    throw new Error('仅支持编辑 .docx/.xlsx/.xlsm/.xltx 文件')
  }

  const { bytes, mtime, size } = await readDocxBytesOrThrow(absolutePath)
  const hash = createHash('sha256').update(bytes).digest('hex')

  // 同路径重复 open：基线直接刷新为最新磁盘指纹（渲染层同路径只有一个编辑实例）
  baselines.set(baselineKey(workspaceRoot, relativePath), {
    workspaceRoot,
    relativePath,
    mtime,
    size
  })

  return {
    bytes,
    mtime,
    size,
    hash,
    fileName: path.basename(absolutePath),
    // 加密 OOXML（密码保护的 docx）无法解析与回写：标记下发，渲染层拒绝进入编辑
    encrypted: isEncryptedOoxml(Buffer.from(bytes))
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** .multideck/office-backup/：每文件保留最近 3 份（保存前的原件）。 */
async function backupOriginal(
  workspaceRoot: string,
  relativePath: string,
  absolutePath: string,
  diskBytes: Uint8Array
): Promise<void> {
  try {
    const backupDir = path.join(workspaceRoot, '.multideck', 'office-backup')
    await mkdir(backupDir, { recursive: true })
    const safeName = relativePath.replace(/[\\/:*?"<>|]/g, '__')
    const stamp = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const stampText = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`
    const ext = path.extname(absolutePath).toLowerCase()
    const target = path.join(backupDir, `${safeName}.${stampText}${ext}`)

    // 与最新备份字节一致则跳过（重复保存不产生重复备份）
    const existing = (await readdir(backupDir).catch(() => [] as string[]))
      .filter((name) => name.startsWith(`${safeName}.`) && name.endsWith(ext))
      .sort()
    if (existing.length > 0) {
      const newest = await readFile(path.join(backupDir, existing[existing.length - 1])).catch(() => null)
      if (newest && bytesEqual(new Uint8Array(newest.buffer, newest.byteOffset, newest.length), diskBytes)) {
        return
      }
    }

    await copyFile(absolutePath, target)

    const after = (await readdir(backupDir).catch(() => [] as string[]))
      .filter((name) => name.startsWith(`${safeName}.`) && name.endsWith(ext))
      .sort()
    for (const stale of after.slice(0, Math.max(0, after.length - BACKUP_KEEP))) {
      await rm(path.join(backupDir, stale), { force: true }).catch(() => undefined)
    }
  } catch {
    // 备份失败不阻塞保存（与既有行为一致）
  }
}

async function writeOfficeBytesAtomic(
  absolutePath: string,
  workspaceRoot: string,
  bytes: Uint8Array
): Promise<{ mtime: number; size: number }> {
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
 * 写入：冲突检测 → 一致性短路 → 备份 → 原子写。
 * 冲突返回磁盘指纹由渲染层裁决（force 重试）；无对应 open 基线时仍允许写入，
 * 冲突判定完全以渲染层回传的 baseMtime 为准。
 */
export async function writeOfficeEditFile(input: OfficeEditWriteInput): Promise<OfficeEditWriteResult> {
  const absolutePath = await assertSafePath(input.workspaceRoot, input.relativePath)
  if (!OFFICE_EDIT_EXTENSIONS.has(path.extname(absolutePath).toLowerCase())) {
    throw new Error('仅支持编辑 .docx/.xlsx/.xlsm/.xltx 文件')
  }
  if (input.bytes.byteLength > OFFICE_PREVIEW_MAX_BYTES) {
    throw new Error('输出超过 10MB 编辑上限')
  }
  const outputBytes = new Uint8Array(input.bytes)

  // —— 冲突检测：磁盘 mtime 偏离渲染层基线且非强制 ——
  let diskStat: { mtime: number; size: number } | null = null
  try {
    const fileStat = await stat(absolutePath)
    diskStat = { mtime: fileStat.mtimeMs, size: fileStat.size }
  } catch {
    diskStat = null
  }
  if (!input.force && diskStat) {
    const drifted = Math.abs(diskStat.mtime - input.baseMtime) > MTIME_TOLERANCE_MS
    if (drifted) {
      return { conflict: true, diskMtime: diskStat.mtime, diskSize: diskStat.size }
    }
  }

  // —— 输出与磁盘一致跳过写入（mtime 不变、不触发 watcher）——
  const diskBuffer = await readFile(absolutePath).catch(() => null)
  if (diskBuffer) {
    const diskBytes = new Uint8Array(diskBuffer.buffer, diskBuffer.byteOffset, diskBuffer.length)
    if (bytesEqual(diskBytes, outputBytes)) {
      const mtime = diskStat?.mtime ?? input.baseMtime
      baselines.set(baselineKey(input.workspaceRoot, input.relativePath), {
        workspaceRoot: input.workspaceRoot,
        relativePath: input.relativePath,
        mtime,
        size: outputBytes.length
      })
      return { written: true, mtime, skipped: true }
    }
  }

  // —— 备份原件（写盘前的磁盘内容）——
  if (diskBuffer) {
    await backupOriginal(
      input.workspaceRoot,
      input.relativePath,
      absolutePath,
      new Uint8Array(diskBuffer.buffer, diskBuffer.byteOffset, diskBuffer.length)
    )
  }

  // —— 原子写 ——
  const written = await writeOfficeBytesAtomic(absolutePath, input.workspaceRoot, outputBytes)

  // 基线推进到刚写入的版本
  baselines.set(baselineKey(input.workspaceRoot, input.relativePath), {
    workspaceRoot: input.workspaceRoot,
    relativePath: input.relativePath,
    mtime: written.mtime,
    size: written.size
  })

  return { written: true, mtime: written.mtime }
}

export async function closeOfficeEditFile(
  workspaceRoot: string,
  relativePath: string
): Promise<{ closed: boolean }> {
  const key = baselineKey(workspaceRoot, relativePath)
  const existed = baselines.delete(key)
  return { closed: existed }
}
