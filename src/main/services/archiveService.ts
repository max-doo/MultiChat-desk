/**
 * 工作台压缩包浏览与解压服务。
 *
 * - zip 家族（含 jar/war/ear/apk/ipa）走 JSZip：可列目录、按需读取单条目、流式解压；
 * - tar 家族走系统 tar：只列文件名、整包流式解压到临时区，清扫符号链接后再合并到目标目录；
 * - 解压一律不覆盖已有文件，冲突项按 `-1`、`-2` 自动改名；
 * - 目录/解压路径全部经 assertSafePath 授权，条目路径再做工作区内的二次校验。
 */
import { spawn } from 'child_process'
import { constants as fsConstants, createWriteStream, existsSync } from 'fs'
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  unlink
} from 'fs/promises'
import { tmpdir } from 'os'
import path from 'path'
import { pipeline } from 'stream/promises'
import { isUtf8 } from 'buffer'
import iconv from 'iconv-lite'
import JSZip from 'jszip'
import {
  ARCHIVE_ZIP_MAX_BYTES,
  getArchiveFormat,
  getArchiveSubdirName,
  getFileCategory,
  type WorkbenchArchiveExtractMode,
  type WorkbenchArchiveExtractResult,
  type WorkbenchArchiveListResult,
  type WorkbenchArchiveReadEntryResult
} from '../../shared/types/workbench'
import { assertSafePath } from './workbenchService'

const ZIP_CACHE_LIMIT = 3
const MAX_ENTRY_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024
const MAX_TOTAL_UNCOMPRESSED_BYTES = 4 * 1024 * 1024 * 1024
const TEXT_ENTRY_MAX_BYTES = 5 * 1024 * 1024
const IMAGE_ENTRY_MAX_BYTES = 20 * 1024 * 1024
const MAX_NUMBERED_CONFLICTS = 10000

const ZIP_PREVIEW_TEXT_CATEGORIES = new Set(['markdown', 'code', 'text'])

interface CachedZipArchive {
  key: string
  mtime: number
  size: number
  zip: JSZip
}

const zipCache = new Map<string, CachedZipArchive>()
const zipLoads = new Map<string, Promise<CachedZipArchive>>()

let tarAvailability: Promise<string | null> | null = null

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function decodeZipFileName(bytes: string[] | Uint8Array | Buffer): string {
  const buffer = Buffer.isBuffer(bytes)
    ? bytes
    : Array.isArray(bytes)
      ? Buffer.from(bytes.map((value) => Number(value)))
      : Buffer.from(bytes)
  if (isUtf8(buffer)) return buffer.toString('utf8')
  return iconv.decode(buffer, 'gbk')
}

function translateZipLoadError(error: unknown): Error {
  const message = errorMessage(error)
  if (/Encrypted zip are not supported/i.test(message)) {
    return new Error('不支持加密压缩包，请在系统压缩工具中打开')
  }
  return new Error(`无法读取压缩包：${message}`)
}

function zipCacheKey(safePath: string, mtime: number, size: number): string {
  const normalized = process.platform === 'win32' ? safePath.toLowerCase() : safePath
  return `${normalized}|${mtime}|${size}`
}

function touchZipCache(key: string, archive: CachedZipArchive): void {
  zipCache.delete(key)
  zipCache.set(key, archive)
}

function trimZipCache(): void {
  while (zipCache.size > ZIP_CACHE_LIMIT) {
    const oldest = zipCache.keys().next().value
    if (oldest === undefined) return
    zipCache.delete(oldest)
  }
}

async function loadZipArchive(
  safePath: string
): Promise<{ archive: CachedZipArchive; fileStat: Awaited<ReturnType<typeof stat>> }> {
  const fileStat = await stat(safePath)
  if (fileStat.isDirectory()) throw new Error('目标是目录，无法作为压缩包读取')
  if (fileStat.size > ARCHIVE_ZIP_MAX_BYTES) {
    throw new Error('压缩包超过 200MB 应用内浏览上限，请使用系统压缩工具处理')
  }

  const key = zipCacheKey(safePath, fileStat.mtimeMs, fileStat.size)
  const cached = zipCache.get(key)
  if (cached) {
    touchZipCache(key, cached)
    return { archive: cached, fileStat }
  }

  let pending = zipLoads.get(key)
  if (!pending) {
    pending = (async (): Promise<CachedZipArchive> => {
      const buffer = await readFile(safePath)
      let zip: JSZip
      try {
        zip = await JSZip.loadAsync(buffer, {
          createFolders: false,
          decodeFileName: decodeZipFileName
        })
      } catch (error) {
        throw translateZipLoadError(error)
      }
      const archive: CachedZipArchive = {
        key,
        mtime: fileStat.mtimeMs,
        size: fileStat.size,
        zip
      }
      zipCache.set(key, archive)
      trimZipCache()
      return archive
    })().finally(() => zipLoads.delete(key))
    zipLoads.set(key, pending)
  }

  return { archive: await pending, fileStat }
}

function zipEntrySizes(entry: JSZip.JSZipObject): {
  compressedSize?: number
  uncompressedSize?: number
} {
  const data = (entry as unknown as {
    _data?: { compressedSize?: number; uncompressedSize?: number }
  })._data
  return {
    compressedSize:
      typeof data?.compressedSize === 'number' ? data.compressedSize : undefined,
    uncompressedSize:
      typeof data?.uncompressedSize === 'number' ? data.uncompressedSize : undefined
  }
}

function normalizeZipPermissions(value: number | string | null): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 8)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function isZipSymlinkEntry(entry: JSZip.JSZipObject): boolean {
  const permissions = normalizeZipPermissions(entry.unixPermissions)
  return permissions !== 0 && (permissions & 0o170000) === 0o120000
}

interface SafeArchiveEntryPath {
  path: string
  segments: string[]
  unsafe: boolean
}

function normalizeArchiveEntryPath(rawName: string): SafeArchiveEntryPath {
  const raw = rawName.replace(/\\/g, '/')
  const hasControlCharacter = [...raw].some((character) => {
    const code = character.charCodeAt(0)
    return code <= 0x1f || code === 0x7f
  })
  let unsafe =
    raw.startsWith('/') ||
    /^[a-zA-Z]:/.test(raw) ||
    hasControlCharacter
  const segments = raw
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.')
  if (segments.some((segment) => segment === '..')) unsafe = true
  return { path: segments.join('/'), segments, unsafe }
}

async function lstatOrNull(target: string): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  try {
    return await lstat(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function assertWithinRoot(root: string, target: string): void {
  const normalizedRoot = path.resolve(root)
  const normalizedTarget = path.resolve(target)
  const comparisonRoot =
    process.platform === 'win32' ? normalizedRoot.toLowerCase() : normalizedRoot
  const comparisonTarget =
    process.platform === 'win32' ? normalizedTarget.toLowerCase() : normalizedTarget
  const prefix = comparisonRoot.endsWith(path.sep) ? comparisonRoot : `${comparisonRoot}${path.sep}`
  if (comparisonTarget !== comparisonRoot && !comparisonTarget.startsWith(prefix)) {
    throw new Error('访问被拒绝：压缩包条目逃逸出解压目标目录')
  }
}

function numberedFileName(name: string, index: number): string {
  if (index === 0) return name
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return `${name}-${index}`
  return `${name.slice(0, dot)}-${index}${name.slice(dot)}`
}

async function resolveDirectory(
  targetRoot: string,
  logicalDir: string,
  directoryMap: Map<string, string>
): Promise<string> {
  const mapped = directoryMap.get(logicalDir)
  if (mapped) return mapped

  const slash = logicalDir.lastIndexOf('/')
  const parentLogical = slash === -1 ? '' : logicalDir.slice(0, slash)
  const segment = slash === -1 ? logicalDir : logicalDir.slice(slash + 1)
  const parentAbs = await resolveDirectory(targetRoot, parentLogical, directoryMap)
  const preferred = path.join(parentAbs, segment)
  assertWithinRoot(targetRoot, preferred)

  const existing = await lstatOrNull(preferred)
  if (!existing) {
    await mkdir(preferred)
    directoryMap.set(logicalDir, preferred)
    return preferred
  }
  if (existing.isDirectory() && !existing.isSymbolicLink()) {
    directoryMap.set(logicalDir, preferred)
    return preferred
  }

  for (let index = 1; index <= MAX_NUMBERED_CONFLICTS; index += 1) {
    const candidate = path.join(parentAbs, numberedFileName(segment, index))
    assertWithinRoot(targetRoot, candidate)
    const info = await lstatOrNull(candidate)
    if (!info) {
      await mkdir(candidate)
      directoryMap.set(logicalDir, candidate)
      return candidate
    }
    if (info.isDirectory() && !info.isSymbolicLink()) {
      directoryMap.set(logicalDir, candidate)
      return candidate
    }
  }
  throw new Error('目标目录存在过多同名冲突，无法解压')
}

async function allocateFileTarget(
  parentAbs: string,
  fileName: string,
  targetRoot: string
): Promise<string> {
  for (let index = 0; index <= MAX_NUMBERED_CONFLICTS; index += 1) {
    const candidate = path.join(parentAbs, numberedFileName(fileName, index))
    assertWithinRoot(targetRoot, candidate)
    if (!(await lstatOrNull(candidate))) return candidate
  }
  throw new Error('目标目录存在过多同名冲突，无法解压')
}

function yieldArchiveError(error: unknown, completed: number): Error {
  return new Error(`解压失败（已完成 ${completed} 个文件）：${errorMessage(error)}`)
}

async function extractZipToDirectory(
  safePath: string,
  targetAbs: string
): Promise<{ extractedCount: number; skippedCount: number }> {
  const { archive } = await loadZipArchive(safePath)
  const entries = Object.values(archive.zip.files)

  let plannedTotalSize = 0
  for (const entry of entries) {
    if (entry.dir) continue
    const rawName = entry.unsafeOriginalName ?? entry.name
    const normalized = normalizeArchiveEntryPath(rawName)
    if (!normalized.path || normalized.unsafe || isZipSymlinkEntry(entry)) continue
    const size = zipEntrySizes(entry).uncompressedSize
    if (size !== undefined) {
      if (size > MAX_ENTRY_UNCOMPRESSED_BYTES) {
        throw new Error('压缩包包含解压后超过 2GB 的条目，已拒绝解压')
      }
      plannedTotalSize += size
      if (plannedTotalSize > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new Error('压缩包解压后总大小超过 4GB，已拒绝解压')
      }
    }
  }

  await mkdir(targetAbs, { recursive: true })
  const directoryMap = new Map<string, string>([['', targetAbs]])
  let extractedCount = 0
  let skippedCount = 0

  for (const entry of entries) {
    const rawName = entry.unsafeOriginalName ?? entry.name
    const normalized = normalizeArchiveEntryPath(rawName)
    if (!normalized.path || normalized.unsafe || isZipSymlinkEntry(entry)) {
      skippedCount += 1
      continue
    }

    if (entry.dir) {
      await resolveDirectory(targetAbs, normalized.path, directoryMap)
      continue
    }

    try {
      const parentLogical = normalized.segments.slice(0, -1).join('/')
      const parentAbs = parentLogical
        ? await resolveDirectory(targetAbs, parentLogical, directoryMap)
        : targetAbs
      const fileName = normalized.segments[normalized.segments.length - 1]
      if (!fileName) {
        skippedCount += 1
        continue
      }
      const destination = await allocateFileTarget(parentAbs, fileName, targetAbs)
      await pipeline(
        entry.nodeStream(),
        createWriteStream(destination, { flags: 'wx' })
      )
      extractedCount += 1
    } catch (error) {
      throw yieldArchiveError(error, extractedCount)
    }
  }

  return { extractedCount, skippedCount }
}

async function resolveTarCommand(): Promise<string | null> {
  if (process.platform === 'win32') {
    const systemTar = path.join(process.env.WINDIR || 'C:\\Windows', 'system32', 'tar.exe')
    if (existsSync(systemTar)) return systemTar
  }
  return 'tar'
}

async function probeTarCommand(): Promise<string | null> {
  const command = await resolveTarCommand()
  if (!command) return null
  return new Promise((resolvePromise) => {
    const child = spawn(command, ['--version'], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore']
    })
    child.once('error', () => resolvePromise(null))
    child.once('close', (code) => resolvePromise(code === 0 ? command : null))
  })
}

async function ensureTarAvailable(): Promise<string> {
  if (!tarAvailability) tarAvailability = probeTarCommand()
  const command = await tarAvailability
  if (!command) throw new Error('当前系统缺少可用的 tar 命令，无法处理 tar 压缩包')
  return command
}

function runTar(
  command: string,
  args: string[],
  options: { cwd?: string; maxStdoutBytes?: number } = {}
): Promise<string> {
  const maxStdoutBytes = options.maxStdoutBytes ?? 32 * 1024 * 1024
  return new Promise((resolvePromise, rejectPromise) => {
    // bsdtar（macOS 系统 tar）在非 UTF-8 locale 下会把条目名里的非 ASCII
    // 字节转义为八进制序列（\344\270\255）输出；GUI 应用不带 LANG 时必现。
    // 注入 UTF-8 locale 使其按原样输出，解析层另有八进制解码兜底。
    const env = { ...process.env }
    if (process.platform !== 'win32' && !env.LC_ALL) {
      env.LC_ALL = process.platform === 'darwin' ? 'en_US.UTF-8' : (env.LANG ?? 'C.UTF-8')
    }
    const child = spawn(command, args, {
      cwd: options.cwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > maxStdoutBytes) {
        child.kill()
        rejectPromise(new Error('压缩包文件列表过大'))
        return
      }
      stdoutChunks.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk))
    child.once('error', (error) => rejectPromise(error))
    child.once('close', (code) => {
      if (code === 0) {
        resolvePromise(Buffer.concat(stdoutChunks).toString('utf8'))
        return
      }
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim()
      rejectPromise(new Error(stderr || `tar 命令退出码 ${code ?? 'unknown'}`))
    })
  })
}

/**
 * bsdtar 转义输出解码兜底：`\ooo` 三位八进制序列按字节还原后整体按 UTF-8 解码，
 * `\\` 还原为字面反斜杠。无反斜杠时直通（绝大多数 tar 输出）。locale 注入失效
 * （如某些精简 Linux 无 UTF-8 locale）时保证中文名仍可正确显示。
 */
function decodeTarEscapedName(raw: string): string {
  if (!raw.includes('\\')) return raw
  const bytes: number[] = []
  let i = 0
  while (i < raw.length) {
    const ch = raw[i]
    if (ch === '\\' && i + 1 < raw.length) {
      const next3 = raw.slice(i + 1, i + 4)
      if (/^[0-7]{3}$/.test(next3)) {
        bytes.push(parseInt(next3, 8))
        i += 4
        continue
      }
      if (raw[i + 1] === '\\') {
        bytes.push(0x5c)
        i += 2
        continue
      }
    }
    const encoded = Buffer.from(ch, 'utf8')
    for (const b of encoded) bytes.push(b)
    i += 1
  }
  return Buffer.from(bytes).toString('utf8')
}

async function removeSymlinksRecursive(root: string): Promise<number> {
  let removed = 0
  const entries = await readdir(root, { withFileTypes: true })
  for (const entry of entries) {
    const abs = path.join(root, entry.name)
    const info = await lstat(abs)
    if (info.isSymbolicLink()) {
      try {
        await unlink(abs)
      } catch {
        await rm(abs, { force: true, recursive: true })
      }
      removed += 1
      continue
    }
    if (info.isDirectory()) removed += await removeSymlinksRecursive(abs)
  }
  return removed
}

async function moveFile(source: string, destination: string): Promise<void> {
  try {
    await rename(source, destination)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    await copyFile(source, destination, fsConstants.COPYFILE_EXCL)
    await unlink(source)
  }
}

async function mergeStagingDirectory(
  sourceRoot: string,
  targetRoot: string
): Promise<number> {
  const directoryMap = new Map<string, string>([['', targetRoot]])
  await mkdir(targetRoot, { recursive: true })

  const walk = async (sourceDir: string, logicalDir: string): Promise<number> => {
    let extracted = 0
    const entries = await readdir(sourceDir, { withFileTypes: true })
    for (const entry of entries) {
      const sourceAbs = path.join(sourceDir, entry.name)
      const logicalPath = logicalDir ? `${logicalDir}/${entry.name}` : entry.name
      const info = await lstat(sourceAbs)
      if (info.isSymbolicLink()) continue
      if (info.isDirectory()) {
        await resolveDirectory(targetRoot, logicalPath, directoryMap)
        extracted += await walk(sourceAbs, logicalPath)
        continue
      }
      if (!info.isFile()) continue
      const parentAbs = logicalDir
        ? await resolveDirectory(targetRoot, logicalDir, directoryMap)
        : targetRoot
      const destination = await allocateFileTarget(parentAbs, entry.name, targetRoot)
      await moveFile(sourceAbs, destination)
      extracted += 1
    }
    return extracted
  }

  return walk(sourceRoot, '')
}

async function extractTarToDirectory(
  tarCommand: string,
  safePath: string,
  targetAbs: string
): Promise<{ extractedCount: number; skippedCount: number }> {
  const staging = await mkdtemp(path.join(tmpdir(), 'multideck-archive-'))
  try {
    await runTar(tarCommand, ['-x', '-f', safePath, '-C', staging])
    const skippedCount = await removeSymlinksRecursive(staging)
    const extractedCount = await mergeStagingDirectory(staging, targetAbs)
    return { extractedCount, skippedCount }
  } catch (error) {
    throw new Error(`tar 解压失败：${errorMessage(error)}`)
  } finally {
    await rm(staging, { force: true, recursive: true }).catch(() => undefined)
  }
}

function resolveArchiveFormatOrThrow(safePath: string): 'zip' | 'tar' {
  const format = getArchiveFormat(safePath)
  if (!format) throw new Error('不是受支持的压缩包格式')
  return format
}

function archiveTargetDirectory(
  safePath: string,
  mode: WorkbenchArchiveExtractMode
): string {
  const parent = path.dirname(safePath)
  if (mode === 'here') return parent
  if (mode === 'subdir') return path.join(parent, getArchiveSubdirName(safePath))
  throw new Error('无效的解压模式')
}

export async function listArchive(
  workspaceRoot: string,
  relativePath: string
): Promise<WorkbenchArchiveListResult> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const format = resolveArchiveFormatOrThrow(safePath)

  if (format === 'zip') {
    const { archive } = await loadZipArchive(safePath)
    let totalUncompressedSize = 0
    const entries = Object.values(archive.zip.files)
      .map((entry) => {
        const sizes = zipEntrySizes(entry)
        if (!entry.dir && sizes.uncompressedSize !== undefined) {
          totalUncompressedSize += sizes.uncompressedSize
        }
        return {
          name: entry.name,
          dir: entry.dir,
          compressedSize: sizes.compressedSize,
          uncompressedSize: sizes.uncompressedSize
        }
      })
      .sort((left, right) => left.name.localeCompare(right.name))
    return { entries, format, totalUncompressedSize }
  }

  const tarCommand = await ensureTarAvailable()
  const output = await runTar(tarCommand, ['-t', '-f', safePath])
  const entries = output
    .split(/\r?\n/)
    .filter((name) => name.length > 0)
    .map((rawName) => {
      const dir = rawName.endsWith('/')
      return {
        name: decodeTarEscapedName(dir ? rawName.slice(0, -1) : rawName),
        dir
      }
    })
  return { entries, format, totalUncompressedSize: 0 }
}

export async function readArchiveEntry(
  workspaceRoot: string,
  relativePath: string,
  entryName: string
): Promise<WorkbenchArchiveReadEntryResult> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  if (resolveArchiveFormatOrThrow(safePath) !== 'zip') {
    throw new Error('tar 家族压缩包暂不支持单条目预览')
  }
  if (!entryName || typeof entryName !== 'string') throw new Error('压缩包条目名称无效')

  const { archive } = await loadZipArchive(safePath)
  const entry = archive.zip.file(entryName)
  if (!entry) throw new Error('压缩包条目不存在')
  if (entry.dir) throw new Error('目标是目录，无法作为文件读取')
  if (isZipSymlinkEntry(entry)) throw new Error('符号链接条目不支持预览')

  const category = getFileCategory(entry.name)
  const previewable = ZIP_PREVIEW_TEXT_CATEGORIES.has(category) || category === 'image'
  if (!previewable) throw new Error('该条目需解压后查看')

  const limit = category === 'image' ? IMAGE_ENTRY_MAX_BYTES : TEXT_ENTRY_MAX_BYTES
  const declaredSize = zipEntrySizes(entry).uncompressedSize
  if (declaredSize !== undefined && declaredSize > limit) {
    throw new Error(
      category === 'image'
        ? '图片条目超过 20MB 预览上限，请解压后查看'
        : '文本条目超过 5MB 预览上限，请解压后查看'
    )
  }

  const bytes = await entry.async('uint8array')
  if (bytes.byteLength > limit) {
    throw new Error(
      category === 'image'
        ? '图片条目超过 20MB 预览上限，请解压后查看'
        : '文本条目超过 5MB 预览上限，请解压后查看'
    )
  }
  return { bytes, size: bytes.byteLength }
}

export async function extractArchive(
  workspaceRoot: string,
  relativePath: string,
  mode: WorkbenchArchiveExtractMode
): Promise<WorkbenchArchiveExtractResult> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const format = resolveArchiveFormatOrThrow(safePath)
  archiveTargetDirectory(safePath, mode)
  const workspaceAbs = path.resolve(workspaceRoot)
  const parentAbs = await assertSafePath(
    workspaceRoot,
    path.relative(workspaceAbs, path.dirname(safePath))
  )
  const targetAbs =
    mode === 'subdir'
      ? await resolveDirectory(
          parentAbs,
          getArchiveSubdirName(safePath),
          new Map<string, string>([['', parentAbs]])
        )
      : parentAbs

  const result =
    format === 'zip'
      ? await extractZipToDirectory(safePath, targetAbs)
      : await extractTarToDirectory(await ensureTarAvailable(), safePath, targetAbs)

  return {
    ...result,
    targetDir: path.relative(workspaceAbs, targetAbs).split(path.sep).join('/')
  }
}
