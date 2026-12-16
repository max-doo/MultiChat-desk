import { createHash, randomUUID } from 'crypto'
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  unlink,
  writeFile
} from 'fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'path'
import type { UpdateBuildConfig } from './buildConfig'
import { hashFileSha512 } from './fileHash'
import {
  MANIFEST_MAX_BYTES,
  PACKAGE_MAX_BYTES,
  SIGNATURE_MAX_BYTES,
  canonicalFileName,
  isSafeSingleSegmentName,
  normalizeVersion,
  parseTagVersion,
  selectManifestFile,
  validateSignedManifest,
  type UpdateManifest,
  type UpdateManifestFile
} from './manifest'
import type { UpdateProblemCode, UpdateTarget } from '../../shared/types/update'

const READY_RECORD_FILE = 'ready.json'
const MANIFEST_FILE = 'multideck-update.json'
const SIGNATURE_FILE = 'multideck-update.json.sig'
export const DOWNLOAD_PART_FILE = 'package.part'
const READY_DIR_PATTERN = /^ready-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TEMP_DIR_PATTERN = /^tmp-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface ReadyRecord {
  schema: 1
  version: string
  tag: string
  target: UpdateTarget
  dirName: string
  fileName: string
  manifestSha512: string
  packageSha512: string
  size: number
}

export interface ReadyPackage {
  record: ReadyRecord
  dirPath: string
  filePath: string
  manifest: UpdateManifest
  rawManifest: Buffer
  signatureText: string
}

export type CacheFailureCode = Extract<
  UpdateProblemCode,
  'BAD_SIGNATURE' | 'BAD_MANIFEST' | 'HASH_MISMATCH' | 'MISSING_ASSET' | 'NO_SPACE' | 'DOWNLOAD_FAILED'
>

export type CacheResult<T> =
  | ({ ok: true } & T)
  | { ok: false; code: CacheFailureCode; reason: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function decodeBase64Exact(value: string, expectedBytes: number): Buffer | null {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length % 4 !== 0) return null
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return null
  try {
    const decoded = Buffer.from(trimmed, 'base64')
    if (decoded.length !== expectedBytes) return null
    if (decoded.toString('base64') !== trimmed) return null
    return decoded
  } catch {
    return null
  }
}

export function sha512Base64(data: Uint8Array): string {
  return createHash('sha512').update(data).digest('base64')
}

export function updateRoot(userDataPath: string): string {
  return resolve(userDataPath, 'updates')
}

function resolveUnderRoot(root: string, ...segments: string[]): string {
  const resolvedRoot = resolve(root)
  const target = resolve(resolvedRoot, ...segments)
  const rel = relative(resolvedRoot, target)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('UPDATE_PATH_ESCAPE')
  }
  return target
}

async function assertNoSymlinkPath(root: string, target: string): Promise<void> {
  const resolvedRoot = resolve(root)
  const resolvedTarget = resolve(target)
  resolveUnderRoot(resolvedRoot, relative(resolvedRoot, resolvedTarget))
  const rootStat = await lstat(resolvedRoot)
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('UPDATE_ROOT_UNSAFE')
  }
  const realRoot = await realpath(resolvedRoot)
  const rel = relative(resolvedRoot, resolvedTarget)
  const parts = rel ? rel.split(/[\\/]+/) : []
  let cursor = resolvedRoot
  for (const part of parts) {
    if (!part || part === '.' || part === '..') throw new Error('UPDATE_PATH_ESCAPE')
    cursor = join(cursor, part)
    const stat = await lstat(cursor)
    if (stat.isSymbolicLink()) throw new Error('UPDATE_LINK_UNSAFE')
  }
  const realTarget = await realpath(resolvedTarget)
  const realRel = relative(realRoot, realTarget)
  if (realRel.startsWith('..') || isAbsolute(realRel)) {
    throw new Error('UPDATE_PATH_ESCAPE')
  }
}

export async function ensureUpdateRoot(userDataPath: string): Promise<string> {
  const root = updateRoot(userDataPath)
  await mkdir(root, { recursive: true })
  const stat = await lstat(root)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('UPDATE_ROOT_UNSAFE')
  }
  return root
}

export async function createDownloadTempDir(root: string): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const dir = resolveUnderRoot(root, `tmp-${randomUUID()}`)
    try {
      await mkdir(dir)
      return dir
    } catch (error: unknown) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? (error as { code?: unknown }).code
          : undefined
      if (code !== 'EEXIST') throw error
    }
  }
  throw new Error('UPDATE_TEMP_DIR_FAILED')
}

function parseReadyRecord(value: unknown): ReadyRecord | null {
  if (!isRecord(value) || value.schema !== 1) return null
  if (
    typeof value.version !== 'string' ||
    typeof value.tag !== 'string' ||
    typeof value.target !== 'string' ||
    typeof value.dirName !== 'string' ||
    typeof value.fileName !== 'string' ||
    typeof value.manifestSha512 !== 'string' ||
    typeof value.packageSha512 !== 'string' ||
    typeof value.size !== 'number'
  ) {
    return null
  }
  if (!['win-x64', 'mac-arm64', 'mac-x64'].includes(value.target)) return null
  const target = value.target as UpdateTarget
  const version = normalizeVersion(value.version)
  if (!version || value.version !== version || parseTagVersion(value.tag) !== version) return null
  if (!READY_DIR_PATTERN.test(value.dirName)) return null
  if (!isSafeSingleSegmentName(value.fileName) || value.fileName !== canonicalFileName(target, version)) {
    return null
  }
  if (!Number.isSafeInteger(value.size) || value.size <= 0 || value.size > PACKAGE_MAX_BYTES) return null
  if (!decodeBase64Exact(value.manifestSha512, 64) || !decodeBase64Exact(value.packageSha512, 64)) return null

  return {
    schema: 1,
    version,
    tag: value.tag,
    target,
    dirName: value.dirName,
    fileName: value.fileName,
    manifestSha512: value.manifestSha512,
    packageSha512: value.packageSha512,
    size: value.size
  }
}

export async function readReadyRecord(root: string): Promise<ReadyRecord | null> {
  const recordPath = resolveUnderRoot(root, READY_RECORD_FILE)
  let raw: Buffer
  try {
    await assertNoSymlinkPath(root, recordPath)
    raw = await readFile(recordPath)
  } catch {
    return null
  }
  if (raw.byteLength > 16 * 1024) return null
  try {
    return parseReadyRecord(JSON.parse(raw.toString('utf8')) as unknown)
  } catch {
    return null
  }
}

export async function writeReadyRecordAtomic(root: string, record: ReadyRecord): Promise<void> {
  const recordPath = resolveUnderRoot(root, READY_RECORD_FILE)
  const tempPath = resolveUnderRoot(root, `ready.${randomUUID()}.tmp`)
  try {
    await writeFile(tempPath, JSON.stringify(record), { encoding: 'utf8', flag: 'wx' })
    try {
      await rename(tempPath, recordPath)
    } catch {
      await rm(recordPath, { force: true })
      await rename(tempPath, recordPath)
    }
  } finally {
    await rm(tempPath, { force: true }).catch(() => undefined)
  }
}

export async function removeReadyRecord(root: string): Promise<void> {
  await rm(resolveUnderRoot(root, READY_RECORD_FILE), { force: true }).catch(() => undefined)
}

async function removeSafeEntry(root: string, entryPath: string): Promise<void> {
  const resolvedRoot = resolve(root)
  const resolvedEntry = resolve(entryPath)
  const rel = relative(resolvedRoot, resolvedEntry)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return
  try {
    const stat = await lstat(resolvedEntry)
    if (stat.isSymbolicLink()) {
      await unlink(resolvedEntry).catch(() => undefined)
    } else {
      await rm(resolvedEntry, { recursive: true, force: true })
    }
  } catch {
    // Missing or unreadable temporary entries are left for the next startup.
  }
}

export async function removeReadyDir(root: string, dirName: string): Promise<void> {
  if (!READY_DIR_PATTERN.test(dirName) && !TEMP_DIR_PATTERN.test(dirName)) return
  await removeSafeEntry(root, resolveUnderRoot(root, dirName))
}

export async function cleanupUpdateTemps(root: string, keepDirName?: string): Promise<void> {
  try {
    const entries = await readdir(root, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name === keepDirName) continue
      if (entry.isDirectory() && (TEMP_DIR_PATTERN.test(entry.name) || READY_DIR_PATTERN.test(entry.name))) {
        await removeSafeEntry(root, resolveUnderRoot(root, entry.name))
      } else if (entry.isFile() && /^ready\.[0-9a-f-]+\.tmp$/i.test(entry.name)) {
        await removeSafeEntry(root, resolveUnderRoot(root, entry.name))
      }
    }
  } catch {
    return
  }
}

export async function verifyReadyPackage(
  root: string,
  record: ReadyRecord,
  config: UpdateBuildConfig
): Promise<CacheResult<{ package: ReadyPackage }>> {
  if (!config.publicKeyPem) {
    return { ok: false, code: 'BAD_SIGNATURE', reason: '此构建未配置更新公钥' }
  }
  const dirPath = resolveUnderRoot(root, record.dirName)
  const manifestPath = join(dirPath, MANIFEST_FILE)
  const signaturePath = join(dirPath, SIGNATURE_FILE)
  const filePath = join(dirPath, record.fileName)
  try {
    await assertNoSymlinkPath(root, dirPath)
    await assertNoSymlinkPath(root, manifestPath)
    await assertNoSymlinkPath(root, signaturePath)
    await assertNoSymlinkPath(root, filePath)
    const [dirStat, manifestStat, signatureStat, packageStat] = await Promise.all([
      lstat(dirPath),
      lstat(manifestPath),
      lstat(signaturePath),
      lstat(filePath)
    ])
    if (
      !dirStat.isDirectory() ||
      !manifestStat.isFile() ||
      !signatureStat.isFile() ||
      !packageStat.isFile()
    ) {
      return { ok: false, code: 'MISSING_ASSET', reason: '更新缓存文件缺失' }
    }
    if (
      manifestStat.size <= 0 ||
      manifestStat.size > MANIFEST_MAX_BYTES ||
      signatureStat.size <= 0 ||
      signatureStat.size > SIGNATURE_MAX_BYTES ||
      packageStat.size !== record.size ||
      packageStat.size > PACKAGE_MAX_BYTES
    ) {
      return { ok: false, code: 'HASH_MISMATCH', reason: '更新缓存文件大小异常' }
    }

    const [rawManifest, signatureText] = await Promise.all([
      readFile(manifestPath),
      readFile(signaturePath, 'utf8')
    ])
    if (sha512Base64(rawManifest) !== record.manifestSha512) {
      return { ok: false, code: 'HASH_MISMATCH', reason: '更新清单缓存被修改' }
    }
    const validated = validateSignedManifest(rawManifest, signatureText, config.publicKeyPem, {
      tag: record.tag,
      version: record.version
    })
    if (!validated.ok) {
      return { ok: false, code: validated.code, reason: validated.reason }
    }
    const manifestFile = selectManifestFile(validated.manifest, record.target)
    if (
      !manifestFile ||
      manifestFile.name !== record.fileName ||
      manifestFile.size !== record.size ||
      manifestFile.sha512 !== record.packageSha512
    ) {
      return { ok: false, code: 'BAD_MANIFEST', reason: '更新清单与缓存记录不一致' }
    }
    const hashed = await hashFileSha512(filePath)
    if (hashed.size !== record.size || hashed.sha512 !== record.packageSha512) {
      return { ok: false, code: 'HASH_MISMATCH', reason: '更新包摘要不匹配' }
    }

    return {
      ok: true,
      package: {
        record,
        dirPath,
        filePath,
        manifest: validated.manifest,
        rawManifest: validated.rawManifest,
        signatureText: validated.signatureText
      }
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : ''
    if (message === 'UPDATE_PATH_ESCAPE' || message === 'UPDATE_LINK_UNSAFE' || message === 'UPDATE_ROOT_UNSAFE') {
      return { ok: false, code: 'HASH_MISMATCH', reason: '更新缓存路径不安全' }
    }
    return { ok: false, code: 'MISSING_ASSET', reason: '更新缓存文件缺失' }
  }
}

export async function commitDownloadedPackage(options: {
  root: string
  tempDir: string
  partPath: string
  manifest: UpdateManifest
  rawManifest: Buffer
  signatureText: string
  targetFile: UpdateManifestFile
  target: UpdateTarget
  config: UpdateBuildConfig
}): Promise<CacheResult<{ record: ReadyRecord; package: ReadyPackage }>> {
  const tempName = basename(options.tempDir)
  if (!TEMP_DIR_PATTERN.test(tempName)) {
    return { ok: false, code: 'DOWNLOAD_FAILED', reason: '更新临时目录无效' }
  }
  const readyDirName = tempName.replace(/^tmp-/, 'ready-')
  const readyDirPath = resolveUnderRoot(options.root, readyDirName)
  const filePath = join(options.tempDir, options.targetFile.name)
  try {
    await writeFile(join(options.tempDir, MANIFEST_FILE), options.rawManifest, { flag: 'wx' })
    await writeFile(join(options.tempDir, SIGNATURE_FILE), options.signatureText, {
      encoding: 'utf8',
      flag: 'wx'
    })
    await rename(options.partPath, filePath)
    await rename(options.tempDir, readyDirPath)
  } catch (error: unknown) {
    await removeSafeEntry(options.root, options.tempDir)
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined
    return code === 'ENOSPC' || code === 'EDQUOT'
      ? { ok: false, code: 'NO_SPACE', reason: '磁盘空间不足' }
      : { ok: false, code: 'DOWNLOAD_FAILED', reason: '保存更新包失败' }
  }

  const record: ReadyRecord = {
    schema: 1,
    version: options.manifest.version,
    tag: options.manifest.tag,
    target: options.target,
    dirName: readyDirName,
    fileName: options.targetFile.name,
    manifestSha512: sha512Base64(options.rawManifest),
    packageSha512: options.targetFile.sha512,
    size: options.targetFile.size
  }

  try {
    const verified = await verifyReadyPackage(options.root, record, options.config)
    if (!verified.ok) {
      await removeReadyDir(options.root, readyDirName)
      return verified
    }
    await writeReadyRecordAtomic(options.root, record)
    await cleanupUpdateTemps(options.root, readyDirName)
    return { ok: true, record, package: verified.package }
  } catch {
    await removeReadyDir(options.root, readyDirName).catch(() => undefined)
    return { ok: false, code: 'DOWNLOAD_FAILED', reason: '保存更新包失败' }
  }
}
