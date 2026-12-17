
import { app, dialog, shell, BrowserWindow, nativeImage } from 'electron'
import { writeClipboardData } from '../utils/clipboardCompat'
import { execFile } from 'child_process'
import { promisify } from 'util'
import type Store from 'electron-store'
import path from 'path'
import fs from 'fs'
import {
  realpath,
  stat,
  readdir,
  readFile as fsReadFile,
  writeFile as fsWriteFile,
  mkdtemp,
  mkdir,
  cp,
  rm,
  rename,
  open
} from 'fs/promises'
import { randomUUID } from 'crypto'
import { isUtf8 } from 'buffer'
import { tmpdir } from 'os'
import iconv from 'iconv-lite'
import {
  type WorkbenchFileNode,
  type WorkbenchReadTreeOptions,
  type WorkbenchReadDirectoryResult,
  type WorkbenchSearchResult,
  type WorkbenchFileInfo,
  type WorkbenchWriteResult,
  type WorkbenchSelectFolderResult,
  type WorkbenchNodeType,
  type WorkspaceTagInfo,
  type WorkspaceLinkEntry,
  type UnreferencedImageGroup,
  type WorkspaceUnreferencedImagesSummary,
  ARCHIVE_ZIP_MAX_BYTES,
  EPUB_MAX_BYTES,
  OFFICE_PREVIEW_MAX_BYTES,
  HTML_PREVIEW_MAX_BYTES,
  getFileCategory,
  getArchiveFormat,
  MARKDOWN_EXTENSIONS,
  TEXT_EXTENSIONS,
  ASSET_CASCADE_EXTENSIONS,
  CODE_EXTENSIONS
} from '../../shared/types/workbench'
import {
  parseTagSearchQuery,
  matchTag,
  extractFrontmatterTags,
  extractInlineTags
} from '../../shared/utils/workbenchTags'
import { extractWikiLinkTargets } from '../../shared/utils/workbenchWikiLinks'
import { workspaceRootHash } from '../../shared/utils/workspaceRootHash'
import {
  isDefaultWorkbenchFolderPath,
  isMultideckArtifactPath,
  isMultideckPath,
  isMultideckProtectedPath,
  isMultideckRootPath
} from '../../shared/utils/workbenchDefaultFolders'
import { buildBlankDocx } from '../vendor/genoffice/docx-engine/src/blank'
import { blankXlsxBuffer } from '../vendor/genoffice/xlsx-gateway/src/gateway/csv-import-xlsx'
import { serializeMindmapFile } from '../../shared/utils/mindmapFile'
import { listIgnoredPaths, recordWorkspaceMove, invalidateRepoCache } from './gitService'
import {
  createGitignoreMatcher,
  DEFAULT_GITIGNORE
} from './gitignoreService'
import {
  createVisibilityClassifier,
  GIT_META_FILE_NAMES,
  HARD_HIDDEN_OS_NAMES,
  INTERNAL_DIR_NAMES,
  isHardHiddenPath,
  isUnconditionalNoiseDirName,
  MULTIDECK_HIDDEN_SUBDIR_SET,
  type WorkspaceVisibilityClassifier
} from './workbenchVisibility'
import type {
  DefaultWorkspaceInfo,
  WorkbenchWorkspaceSession
} from '../../shared/types/annotations'
import {
  WELCOME_NOTE_FILE_NAME,
  WELCOME_MINDMAP_DIR,
  WELCOME_MINDMAP_FILE_NAME,
  WELCOME_SHOWCASE_IMAGE_NAME,
  WELCOME_SHOWCASE_IMAGE_DATA_URL,
  buildWelcomeNoteContent,
  buildWelcomeMindmapContent as buildWelcomeMindmapContentFromTemplate,
  isLegacyWelcomeNote
} from './welcomeContent'
import { LEGACY_WORKBENCH_OWNER } from '../../shared/types/workspaceScope'

const BLOCKED_IMPORT_NAMES = new Set(['.git', '.multideck', '.trash'])

const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function createScanLimiter(concurrency: number) {
  let active = 0
  const waiters: Array<() => void> = []
  const acquire = (): Promise<void> => {
    if (active < concurrency) {
      active++
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => waiters.push(resolve))
  }
  const release = (): void => {
    const next = waiters.shift()
    if (next) next()
    else active--
  }
  return async <T>(task: () => Promise<T>): Promise<T> => {
    await acquire()
    try {
      return await task()
    } finally {
      release()
    }
  }
}

const IMAGE_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff'
}

export const MEDIA_MIME_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.3gp': 'video/3gpp',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg'
}

const ASSETS_DIR_NAME = 'assets'
const WINDOWS_RENAME_RETRY_DELAYS_MS = [80, 160, 320, 640, 1000]

function isRetryableWindowsRenameError(error: unknown): boolean {
  if (process.platform !== 'win32') return false
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
}

/**
 * Windows 上目录重命名可能被编辑器、资源管理器预览或云盘同步短暂占用。
 * 对可恢复的占用错误做短重试；持续占用时交给调用方给出明确提示。
 */
async function renameWithRetry(oldPath: string, newPath: string): Promise<void> {
  let lastError: unknown
  for (let attempt = 0; attempt <= WINDOWS_RENAME_RETRY_DELAYS_MS.length; attempt++) {
    try {
      await rename(oldPath, newPath)
      return
    } catch (error) {
      if (!isRetryableWindowsRenameError(error)) throw error
      lastError = error
      if (attempt === WINDOWS_RENAME_RETRY_DELAYS_MS.length) break
      await new Promise((resolve) => setTimeout(resolve, WINDOWS_RENAME_RETRY_DELAYS_MS[attempt]))
    }
  }

  if ((lastError as NodeJS.ErrnoException | undefined)?.code === 'EBUSY') {
    throw new Error(
      `重命名失败：“${path.basename(newPath)}” 正被其他程序占用，请关闭正在使用该目录的程序后重试`
    )
  }
  throw lastError
}

/**
 * 为新工作区补一份常规 .gitignore。
 * 已存在则完全不动：用户可能已按自己的仓库结构维护过规则。
 */
async function ensureDefaultGitignore(workspaceRoot: string): Promise<void> {
  const target = path.join(workspaceRoot, '.gitignore')
  try {
    await stat(target)
    return
  } catch {
    // 不存在才创建
  }
  await fsWriteFile(target, DEFAULT_GITIGNORE, 'utf-8')
}

async function isDirectoryEmpty(dir: string): Promise<boolean> {
  try {
    const entries = await readdir(dir)
    return entries.every(name => name === '.DS_Store' || name === 'Thumbs.db' || name === 'desktop.ini')
  } catch {
    return false
  }
}

function formatPastedImageName(): string {
  const d = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  const date = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
  const time = `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  return `Pasted image ${date}-${time}`
}

const OFFICE_MIME_TYPES: Record<string, string> = {
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.dotx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
  '.dot': 'application/msword',
  '.rtf': 'application/rtf',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12',
  '.xlsb': 'application/vnd.ms-excel.sheet.binary.macroEnabled.12',
  '.xltx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.template',
  '.xlt': 'application/vnd.ms-excel',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptm': 'application/vnd.ms-powerpoint.presentation.macroEnabled.12',
  '.potx': 'application/vnd.openxmlformats-officedocument.presentationml.template',
  '.pot': 'application/vnd.ms-powerpoint',
  '.ppsx': 'application/vnd.openxmlformats-officedocument.presentationml.slideshow',
  '.pps': 'application/vnd.ms-powerpoint',
  '.odp': 'application/vnd.oasis.opendocument.presentation'
}

/**
 * 允许内嵌预览读取字节的 Office zip 容器格式（OOXML 家族）。
 * 老 OLE 二进制（.doc/.xls/.ppt 等）不是 zip，jszip/xlsx 解析链不开放，继续落卡片。
 */
const OFFICE_PREVIEW_EXTENSIONS = new Set(['.docx', '.xlsx', '.xlsm', '.xltx', '.pptx', '.pptm', '.ppsx'])

const SEARCHABLE_EXTENSIONS = new Set([
  ...MARKDOWN_EXTENSIONS,
  ...TEXT_EXTENSIONS,
  ...CODE_EXTENSIONS
])
const MAX_SEARCH_FILE_SIZE = 2 * 1024 * 1024
const MAX_SEARCH_RESULTS = 100
const MAX_SEARCH_TIME_MS = 1500

function toPosixRelativePath(rootPath: string, targetPath: string): string {
  const rel = path.relative(rootPath, targetPath)
  return rel.split(path.sep).join('/')
}

function hasControlCharacters(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if (code >= 0 && code <= 31) {
      return true
    }
  }
  return false
}

async function createWorkspaceVisibilityClassifier(
  safeRoot: string
): Promise<WorkspaceVisibilityClassifier> {
  const [ignoredPaths, gitignoreMatcher] = await Promise.all([
    listIgnoredPaths(safeRoot),
    createGitignoreMatcher(safeRoot)
  ])
  return createVisibilityClassifier(ignoredPaths, gitignoreMatcher)
}

/**
 * 索引/标签/双链/孤儿资源扫描专用的排除过滤器：
 * 跳过 Tier ①、Tier ② 隐藏项以及被 .gitignore 忽略的常规文件/目录，
 * 但保留 `.multideck` 根目录与用户产物目录（与既有口径一致）。
 */
async function createIndexExcludeFilter(safeRoot: string) {
  const classifier = await createWorkspaceVisibilityClassifier(safeRoot)
  return (relativePosix: string, name: string, isDirectory: boolean = false): boolean => {
    if (isMultideckArtifactPath(relativePosix) || isMultideckRootPath(relativePosix)) {
      return isHardHiddenPath(relativePosix, name)
    }
    const cls = classifier.classify(relativePosix, name, isDirectory)
    return cls.visibility !== 'visible' || cls.gitIgnored
  }
}

function isBlockedImportName(name: string): boolean {
  const lower = name.toLowerCase()
  return (
    BLOCKED_IMPORT_NAMES.has(lower) ||
    GIT_META_FILE_NAMES.has(lower) ||
    HARD_HIDDEN_OS_NAMES.has(lower) ||
    isUnconditionalNoiseDirName(name)
  )
}

export async function assertSafePath(workspaceRoot: string, relativePath: string = ''): Promise<string> {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') {
    throw new Error('非法的工作区根路径')
  }
  if (relativePath === undefined || relativePath === null || typeof relativePath !== 'string') {
    throw new Error('非法的相对路径')
  }

  const normalizedRoot = path.resolve(workspaceRoot)
  const targetPath = path.resolve(normalizedRoot, relativePath)

  const isWin = process.platform === 'win32'
  const rootCmp = isWin ? normalizedRoot.toLowerCase() : normalizedRoot
  const targetCmp = isWin ? targetPath.toLowerCase() : targetPath
  const sep = path.sep
  const rootPrefix = rootCmp.endsWith(sep) ? rootCmp : rootCmp + sep

  if (targetCmp !== rootCmp && !targetCmp.startsWith(rootPrefix)) {
    throw new Error('访问被拒绝：检测到逻辑路径越权 (Path Traversal Attempt)')
  }

  if (hasControlCharacters(targetPath)) {
    throw new Error('路径包含非法字符')
  }

  const realRoot = await realpath(normalizedRoot)
  const cmpRealRoot = isWin ? realRoot.toLowerCase() : realRoot
  const realRootPrefix = cmpRealRoot.endsWith(sep) ? cmpRealRoot : cmpRealRoot + sep

  try {
    const realTarget = await realpath(targetPath)
    const cmpRealTarget = isWin ? realTarget.toLowerCase() : realTarget
    if (cmpRealTarget !== cmpRealRoot && !cmpRealTarget.startsWith(realRootPrefix)) {
      throw new Error('访问被拒绝：检测到符号链接逃逸 (Symlink Escape Attempt)')
    }
    return realTarget
  } catch (err: unknown) {
    const nodeErr = err as NodeJS.ErrnoException
    if (nodeErr.code === 'ENOENT') {
      let currentDir = path.dirname(targetPath)
      while ((isWin ? currentDir.toLowerCase() : currentDir).startsWith(rootCmp)) {
        try {
          const realParent = await realpath(currentDir)
          const cmpRealParent = isWin ? realParent.toLowerCase() : realParent
          if (cmpRealParent !== cmpRealRoot && !cmpRealParent.startsWith(realRootPrefix)) {
            throw new Error('访问被拒绝：上级目录符号链接逃逸')
          }
          break
        } catch {
          const parent = path.dirname(currentDir)
          if (parent === currentDir) break
          currentDir = parent
        }
      }
      return targetPath
    }
    throw err
  }
}

// 目的：图片与 HTML 资源不再走 base64 dataUrl（4-5× 内存放大），
// 改为自定义协议流式回文件；PDF 另外通过受信 IPC Range 供 PDF.js 按需读取。
// 安全：只允许读取曾被 readFile/selectFolder 授权过的 workspace 根目录内的文件。

const authorizedWorkspaceRoots = new Set<string>()

export function authorizeWorkspaceRoot(workspaceRoot: string): void {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') return
  authorizedWorkspaceRoots.add(path.resolve(workspaceRoot))
}

export function isAuthorizedWorkspaceRoot(workspaceRoot: string): boolean {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') return false
  return authorizedWorkspaceRoots.has(path.resolve(workspaceRoot))
}

function deauthorizeWorkspaceRoot(workspaceRoot: string): void {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') return
  authorizedWorkspaceRoots.delete(path.resolve(workspaceRoot))
}

// 多工作区注册池（引用计数）：owners 由前端按 paneId 登记，旧三栏归入
// LEGACY_WORKBENCH_OWNER；计数归零才回收（unwatch/缓存/noteManager/授权）。
// owner 按 IPC webContents 记账，渲染进程销毁时兜底清理。

export interface WorkspaceRegistration {
  root: string
  owners: Set<string>
  lastActiveAt: number
}

const workspaceRegistrations = new Map<string, WorkspaceRegistration>()
/** ownerId -> 归属的 webContentsId；销毁时按进程兜底清理。 */
const ownerWebContentsMap = new Map<string, number>()

type WorkspaceTeardownHook = (workspaceRoot: string) => void
const workspaceTeardownHooks: WorkspaceTeardownHook[] = []

/** 注册工作区回收钩子（如 noteManager.releaseWorkspace）；由 ipcHandlers 注入，避免循环依赖。 */
export function registerWorkspaceTeardownHook(hook: WorkspaceTeardownHook): void {
  workspaceTeardownHooks.push(hook)
}

function registrationKey(workspaceRoot: string): string {
  return normalizeWatchKey(workspaceRoot)
}

export function getWorkspaceRegistration(workspaceRoot: string): WorkspaceRegistration | undefined {
  return workspaceRegistrations.get(registrationKey(workspaceRoot))
}

export function isWorkspaceRegistered(workspaceRoot: string): boolean {
  const registration = workspaceRegistrations.get(registrationKey(workspaceRoot))
  return Boolean(registration && registration.owners.size > 0)
}

export function listWorkspaceRegistrations(): WorkspaceRegistration[] {
  return [...workspaceRegistrations.values()].filter((registration) => registration.owners.size > 0)
}

/** 最近活跃（按 lastActiveAt）的已注册工作区根，用于下载落盘等"聚焦工作区"推断。 */
export function mostRecentRegisteredWorkspaceRoot(): string | null {
  let best: WorkspaceRegistration | null = null
  for (const registration of workspaceRegistrations.values()) {
    if (registration.owners.size === 0) continue
    if (!best || registration.lastActiveAt > best.lastActiveAt) best = registration
  }
  return best?.root ?? null
}

/**
 * 工作区根完全回收：引用计数归零后调用。
 * 执行顺序保持与旧"关闭上一个工作区"一致，并追加解除协议授权。
 */
function teardownWorkspaceRegistration(registration: WorkspaceRegistration): void {
  unwatchWorkspace(registration.root)
  invalidateRepoCache(registration.root)
  clearWorkspaceTagCache(registration.root)
  clearWorkspaceLinkCache(registration.root)
  for (const hook of workspaceTeardownHooks) {
    try {
      hook(registration.root)
    } catch {
      // 单个 hook 失败不阻塞其余回收
    }
  }
  // 默认知识库（全局导图库宿主）的授权由 noteManager 常驻持有，
  // 注册池回收不能注销——否则默认库的文档生成/落盘在最后一个 owner 释放后全部失效。
  if (path.resolve(registration.root) !== path.resolve(canonicalDefaultWorkspacePath())) {
    deauthorizeWorkspaceRoot(registration.root)
  }
  workspaceRegistrations.delete(registrationKey(registration.root))
}

export interface ActivateWorkspaceOwnerResult {
  workspaceRoot: string
  owners: string[]
}

/**
 * 登记一个 owner 对工作区根的引用。首次引用负责授权 + watcher 建立；
 * 幂等（同一 owner 重复登记无副作用，仅刷新活跃时间）。
 */
export async function activateWorkspaceOwner(
  workspaceRoot: string,
  ownerId: string,
  webContentsId?: number
): Promise<ActivateWorkspaceOwnerResult> {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') throw new Error('非法的工作区根路径')
  if (!ownerId || typeof ownerId !== 'string') throw new Error('非法的 ownerId')
  const resolved = path.resolve(workspaceRoot)
  const info = await stat(resolved)
  if (!info.isDirectory()) throw new Error('工作区路径不是文件夹')
  if (!(await directoryWritable(resolved))) throw new Error('工作区不可写')

  const key = registrationKey(resolved)
  let registration = workspaceRegistrations.get(key)
  if (!registration) {
    registration = { root: resolved, owners: new Set(), lastActiveAt: 0 }
    workspaceRegistrations.set(key, registration)
  }
  registration.owners.add(ownerId)
  registration.lastActiveAt = Date.now()
  if (typeof webContentsId === 'number') ownerWebContentsMap.set(ownerId, webContentsId)

  authorizeWorkspaceRoot(resolved)
  invalidateRepoCache(resolved)
  watchWorkspace(resolved)
  return { workspaceRoot: resolved, owners: [...registration.owners] }
}

/** 仅刷新 owner 活跃时间（下载落盘的"聚焦/最近活跃"路由用）。 */
export function touchWorkspaceOwner(workspaceRoot: string, ownerId?: string): void {
  if (!workspaceRoot) return
  const registration = workspaceRegistrations.get(registrationKey(workspaceRoot))
  if (!registration) return
  if (!ownerId || registration.owners.has(ownerId)) {
    registration.lastActiveAt = Date.now()
  }
}

export interface ReleaseWorkspaceOwnerResult {
  workspaceRoot: string
  released: boolean
  owners: string[]
}

/**
 * 注销一个 owner 的引用；计数归零时执行完整回收。
 * 幂等：owner 不存在或根未注册时按未释放返回，不抛错（供销毁兜底使用）。
 */
export function releaseWorkspaceOwner(workspaceRoot: string, ownerId: string): ReleaseWorkspaceOwnerResult {
  const resolved = path.resolve(workspaceRoot)
  const registration = workspaceRegistrations.get(registrationKey(resolved))
  if (!registration || !registration.owners.has(ownerId)) {
    return { workspaceRoot: resolved, released: false, owners: registration ? [...registration.owners] : [] }
  }
  registration.owners.delete(ownerId)
  ownerWebContentsMap.delete(ownerId)
  if (registration.owners.size > 0) {
    return { workspaceRoot: resolved, released: false, owners: [...registration.owners] }
  }
  teardownWorkspaceRegistration(registration)
  return { workspaceRoot: resolved, released: true, owners: [] }
}

/** 释放某个 owner 名下所有工作区引用（webContents 销毁兜底）。返回实际发生完整回收的根。 */
export function releaseAllWorkspaceOwners(ownerId: string): string[] {
  const tornDown: string[] = []
  for (const registration of [...workspaceRegistrations.values()]) {
    if (!registration.owners.has(ownerId)) continue
    const result = releaseWorkspaceOwner(registration.root, ownerId)
    if (result.released) tornDown.push(registration.root)
  }
  ownerWebContentsMap.delete(ownerId)
  return tornDown
}

/** 渲染进程销毁兜底：清理其名下全部 owner 的工作区引用。 */
export function releaseWorkspaceOwnersForWebContents(webContentsId: number): void {
  const owners = [...ownerWebContentsMap.entries()]
    .filter(([, wcId]) => wcId === webContentsId)
    .map(([owner]) => owner)
  for (const ownerId of owners) {
    releaseAllWorkspaceOwners(ownerId)
  }
}

/** 查询某 owner 当前持有的根（legacy owner 单一持有语义的实现基础）。 */
export function workspaceRootsOfOwner(ownerId: string): string[] {
  const roots: string[] = []
  for (const registration of workspaceRegistrations.values()) {
    if (registration.owners.has(ownerId)) roots.push(registration.root)
  }
  return roots
}

/** 主动解除某 owner 对某根的引用但不触发归零检查之外的额外逻辑——internal use only. */
function releaseOwnerFromAllRoots(ownerId: string, exceptRoot?: string): void {
  for (const registration of [...workspaceRegistrations.values()]) {
    if (!registration.owners.has(ownerId)) continue
    if (exceptRoot && registrationKey(registration.root) === registrationKey(exceptRoot)) continue
    releaseWorkspaceOwner(registration.root, ownerId)
  }
}

export function legacyReleaseOtherRoots(ownerId: string, keepRoot: string): void {
  releaseOwnerFromAllRoots(ownerId, keepRoot)
}

export const WORKBENCH_FILE_SCHEME = 'workbench-file'

/**
 * 把 workspace 内的绝对路径转成可加载的 workbench-file:// URL。
 * 约定：workbench-file://local/[<rootHash>/]<encodeURIComponent 的各路径段，正斜杠分隔>
 * 路径放进 pathname 而非 query：HTML 预览中的相对路径资源（./style.css、<script src>）
 * 由 Chromium 按目录层级自然解析到同 workspace 内文件，仍然走白名单校验。
 * 文件属于某个已注册工作区时携带 <rootHash> 作用域段；未注册根回退旧格式（协议层
 * 对旧格式保持遍历授权根的兼容解析）。
 */
export function toWorkbenchFileUrl(absolutePath: string): string {
  const normalized = path.resolve(absolutePath)
  const encoded = normalized
    .split(path.sep)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  const scopedRoot = findContainingRegisteredRoot(normalized)
  if (scopedRoot) {
    return `${WORKBENCH_FILE_SCHEME}://local/${workspaceRootHash(scopedRoot)}/${encoded}`
  }
  return `${WORKBENCH_FILE_SCHEME}://local/${encoded}`
}

/** 查找包含目标绝对路径的已注册工作区根；多个根嵌套时取最长前缀（最内层）。 */
function findContainingRegisteredRoot(absolutePath: string): string | null {
  const isWin = process.platform === 'win32'
  const targetCmp = isWin ? absolutePath.toLowerCase() : absolutePath
  const sep = path.sep
  let best: string | null = null
  for (const registration of workspaceRegistrations.values()) {
    if (registration.owners.size === 0) continue
    const rootCmp = isWin ? registration.root.toLowerCase() : registration.root
    const rootPrefix = rootCmp.endsWith(sep) ? rootCmp : rootCmp + sep
    if (targetCmp !== rootCmp && !targetCmp.startsWith(rootPrefix)) continue
    if (!best || registration.root.length > best.length) best = registration.root
  }
  return best
}

/**
 * 解析 workbench-file:// 请求并校验落在已授权工作区根目录内。
 * 命中返回真实绝对路径，否则返回 null。
 * 兼容两类旧格式：
 *  - ?path= query 承载完整绝对路径（早期 PDF 预览）；
 *  - 无 rootHash 段的 pathname（存量 markdown 图片/附件引用全部是旧格式）。
 * 新格式首段为 13 位 rootHash：命中注册池则严格按该根校验，防止父子嵌套
 * 工作区前缀错位与跨区 fetch；首段不是任何已注册根的哈希时整体按旧格式解析。
 */
export async function resolveWorkbenchFileRequest(requestUrl: string): Promise<string | null> {
  try {
    const url = new URL(requestUrl)
    if (url.protocol !== `${WORKBENCH_FILE_SCHEME}:`) return null
    if (url.hostname === 'epub') return null
    const encoded = url.searchParams.get('path')
    // 旧格式：query 承载完整绝对路径；新格式：pathname 各段 encodeURIComponent + 正斜杠。
    // Windows 盘符路径段首字符为 '/'（/D:/...），resolve 前需剥掉；POSIX 保留前导 '/'
    const pathname = decodeURIComponent(url.pathname)

    // 作用域格式：/hhhhhlllll/<segments>（rootHash 8+5 位十六进制）
    const scopedMatch = /^\/([0-9a-f]{13})(\/.*)?$/i.exec(pathname)
    if (scopedMatch && !encoded) {
      const hash = scopedMatch[1].toLowerCase()
      const rest = scopedMatch[2] ?? '/'
      for (const registration of workspaceRegistrations.values()) {
        if (registration.owners.size === 0) continue
        if (workspaceRootHash(registration.root) !== hash) continue
        const normalizedPath =
          process.platform === 'win32' ? rest.replace(/^\/+(?=[a-zA-Z]:)/, '') : rest
        const targetPath = path.resolve(normalizedPath)
        const rel = path.relative(registration.root, targetPath)
        if (rel.startsWith('..') || path.isAbsolute(rel)) return null
        try {
          return await assertSafePath(registration.root, rel)
        } catch {
          return null
        }
      }
      // 13 位十六进制段但没有命中注册池：可能是已关闭工作区的过期 URL，
      // 也可能是旧格式路径巧合形态；落入旧格式遍历（历史兼容优先）。
    }

    const normalizedPath =
      process.platform === 'win32' ? pathname.replace(/^\/+(?=[a-zA-Z]:)/, '') : pathname
    const targetPath = encoded ? path.resolve(encoded) : path.resolve(normalizedPath)

    const isWin = process.platform === 'win32'
    const targetCmp = isWin ? targetPath.toLowerCase() : targetPath

    for (const root of authorizedWorkspaceRoots) {
      const rootCmp = isWin ? root.toLowerCase() : root
      const sep = path.sep
      const rootPrefix = rootCmp.endsWith(sep) ? rootCmp : rootCmp + sep
      if (targetCmp === rootCmp || targetCmp.startsWith(rootPrefix)) {
        const rel = path.relative(root, targetPath)
        try {
          return await assertSafePath(root, rel)
        } catch {
          return null
        }
      }
    }
    return null
  } catch {
    return null
  }
}

// 行业通行做法（VS Code / chokidar）：单递归 watcher + 事件聚合去抖后整树重扫，
// 不做增量 patch —— rename 成对事件、目录递归事件顺序、ReadDirectoryChanges
// 缓冲溢出丢事件都会让增量模型漂移，去抖后重扫保证最终一致。

const WATCH_DEBOUNCE_MS = 350
// 应用自身写操作（create/rename/delete/write/import/saveImage）的抑制窗口：
// 自写事件先被标记，去抖期内的广播视为回声丢弃，避免保存时每 1.2s 触发整树重扫
const SELF_WRITE_WINDOW_MS = 800

interface WorkbenchWatcherState {
  watcher: fs.FSWatcher
  debounceTimer: NodeJS.Timeout | null
  selfWriteUntil: number
  changedPaths: Set<string>
  /** ReadDirectoryChanges 缓冲溢出（fileName 为 null）时置位：双链快照整表作废 */
  linksFullInvalidate: boolean
}

const workbenchWatchers = new Map<string, WorkbenchWatcherState>()

/**
 * 复制目标目录的串行锁：连续粘贴/创建副本是两个独立 IPC 调用，若并发执行，
 * 两次都会在对方 cp 落盘前查同一个 `-1` 空名，互相覆盖。按 `workspaceRoot+targetDir`
 * 串行化"查空名→落盘"临界区，保证每次都基于上一副本已存在的事实重新取名。
 */
const copyTargetLocks = new Map<string, Promise<unknown>>()

function lockCopyTarget(key: string): Promise<() => void> {
  const prev = copyTargetLocks.get(key) ?? Promise.resolve()
  let release: () => void
  const next = new Promise<void>((resolve) => { release = resolve })
  const tail = prev.catch(() => undefined).then(() => next)
  copyTargetLocks.set(key, tail)
  return prev.catch(() => undefined).then(() => () => {
    release()
    if (copyTargetLocks.get(key) === tail) copyTargetLocks.delete(key)
  })
}

function normalizeWatchKey(workspaceRoot: string): string {
  const resolved = path.resolve(workspaceRoot)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/**
 * 判断 fs.watch 事件路径是否属于工作区高噪/隐藏目录：
 * 与 readTree 无条件隐藏规则对齐（.git、.trash、.multideck 内部子目录、依赖与虚拟环境目录等），
 * 保留 .gitignore 与 .multideck/image、task-results、downloads 等可见产物变化以便及时刷新。
 */
function isWatchIgnoredPath(relativeOrName: string): boolean {
  const normalized = relativeOrName.split('\\').join('/').replace(/^\/+|\/+$/g, '')
  if (!normalized) return false
  const segments = normalized.split('/')
  const first = segments[0].toLowerCase()
  if (INTERNAL_DIR_NAMES.has(first)) return true
  if (first === '.multideck') {
    if (segments.length === 1) return false
    return MULTIDECK_HIDDEN_SUBDIR_SET.has(segments[1].toLowerCase())
  }
  for (const segment of segments) {
    const lower = segment.toLowerCase()
    if (
      HARD_HIDDEN_OS_NAMES.has(lower) ||
      segment.startsWith('.__mdrun-') ||
      isUnconditionalNoiseDirName(segment)
    ) {
      return true
    }
  }
  return false
}

/** 导图扫描与文件树共用同一份忽略规则：文件树里看不见的目录里也不可能有库成员。 */
export const isWorkspaceIgnoredPath = isWatchIgnoredPath

/**
 * 工作区文件系统事件订阅（去抖后按批触发，与广播同一时机）：
 * 导图扫描缓存失效等主进程内消费方复用这条管道，不再自建逐目录 watcher。
 * 注意不能挂在广播路径上：自写抑制窗口会把同批次的外部改动一起吞掉，
 * 因此监听器在去抖回调里无条件触发——是否视为外部变更由消费方按指纹自判。
 */
type WorkspaceFsListener = (workspaceRoot: string) => void
const workspaceFsListeners = new Set<WorkspaceFsListener>()

export function onWorkspaceFsEvent(listener: WorkspaceFsListener): () => void {
  workspaceFsListeners.add(listener)
  return () => { workspaceFsListeners.delete(listener) }
}

function notifyWorkspaceFsListeners(resolvedRoot: string): void {
  for (const listener of workspaceFsListeners) {
    try { listener(resolvedRoot) } catch { /* 监听器异常不影响事件管线 */ }
  }
}

function broadcastFsChanged(resolvedRoot: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('workbench:fs-changed', { workspaceRoot: resolvedRoot })
    }
  }
}

export function watchWorkspace(workspaceRoot: string): void {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') return
  const key = normalizeWatchKey(workspaceRoot)
  if (workbenchWatchers.has(key)) return

  const resolvedRoot = path.resolve(workspaceRoot)
  // 打开工作区即授权导图类 IPC；watch 与 readTree 是渲染层打开工作区的必经动作。
  authorizeWorkspaceRoot(resolvedRoot)
  let watcher: fs.FSWatcher
  try {
    // recursive: Windows/macOS 原生递归；Linux (Electron ≥30, inotify) 亦支持。
    // 目录不存在或被删时 fs.watch 直接抛错，交给外层兜底
    watcher = fs.watch(resolvedRoot, { recursive: true, persistent: false }, (_eventType, fileName) => {
      // .git / .multideck / node_modules / .venv / __pycache__ 等内部或高噪目录不触发整树重扫与 Git 刷新
      if (fileName && isWatchIgnoredPath(String(fileName))) return
      const state = workbenchWatchers.get(key)
      if (!state) return
      if (fileName) {
        state.changedPaths.add(String(fileName).split('\\').join('/'))
      } else {
        // ReadDirectoryChanges 缓冲溢出时 fileName 为 null：事件细节丢失，
        // 双链快照无法按路径索引，保守整表作废退化为全量重扫
        state.linksFullInvalidate = true
      }
      if (state.debounceTimer) clearTimeout(state.debounceTimer)
      state.debounceTimer = setTimeout(() => {
        state.debounceTimer = null
        // 主进程内监听器无条件先收到本批事件（与自写抑制解耦）：
        // 导图扫描失效依赖指纹比对区分自写/外部，事件本身不能丢。
        notifyWorkspaceFsListeners(resolvedRoot)
        // 双链快照与广播解耦：自写与外部改动都要落到索引，
        // 覆盖导图后台生成等不经过渲染层保存链路的写盘路径。
        const pendingPaths = [...state.changedPaths]
        state.changedPaths.clear()
        // 自写抑制判定在去抖回调触发时捕捉：索引耗时不应把自写回声放大成外部变更广播，
        // 否则每次保存都会触发一次整树重扫
        const suppressFsBroadcast = Date.now() < state.selfWriteUntil
        if (state.linksFullInvalidate) {
          state.linksFullInvalidate = false
          // 进队列删，避免在途扫描完成后把过期快照写回缓存
          void enqueueWorkspaceLinkScan(resolvedRoot, async () => {
            workspaceLinkCache.delete(normalizeWatchKey(resolvedRoot))
          })
        }
        if (pendingPaths.length > 0) {
          void enqueueWorkspaceLinkScan(resolvedRoot, () => updateWorkspaceLinkCachePaths(resolvedRoot, pendingPaths)).finally(() => {
            // 索引落盘后无条件通知一次双链快照：重命名/删除这类自写操作
            // 不会广播 fs-changed，渲染层靠这条消息消除过期快照，
            // 否则会残留重命名前的 path 键（幽灵反链/自引用误列）。
            const cache = workspaceLinkCache.get(normalizeWatchKey(resolvedRoot))
            if (cache) {
              const links = sortWorkspaceLinkEntries(cache)
              for (const win of BrowserWindow.getAllWindows()) {
                if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
                  win.webContents.send('workbench:links-changed', { workspaceRoot: resolvedRoot, links })
                }
              }
            }
            // fs-changed 广播必须在索引落盘之后：渲染层收到后会立刻拉取快照，
            // 否则缓存更新还在途，拿到的是改动前的过期数据。
            if (!suppressFsBroadcast) broadcastFsChanged(resolvedRoot)
          })
          return
        }
        if (!suppressFsBroadcast) broadcastFsChanged(resolvedRoot)
      }, WATCH_DEBOUNCE_MS)
    })
  } catch {
    return
  }

  watcher.on('error', () => {
    unwatchWorkspace(resolvedRoot)
  })

  workbenchWatchers.set(key, { watcher, debounceTimer: null, selfWriteUntil: 0, changedPaths: new Set(), linksFullInvalidate: false })
}

export function unwatchWorkspace(workspaceRoot: string): void {
  const key = normalizeWatchKey(workspaceRoot)
  const state = workbenchWatchers.get(key)
  if (!state) return
  workbenchWatchers.delete(key)
  if (state.debounceTimer) clearTimeout(state.debounceTimer)
  try {
    state.watcher.close()
  } catch {
    // watcher 已关闭时忽略
  }
}

export function unwatchAllWorkspaces(): void {
  for (const state of workbenchWatchers.values()) {
    if (state.debounceTimer) clearTimeout(state.debounceTimer)
    try {
      state.watcher.close()
    } catch {
      // noop
    }
  }
  workbenchWatchers.clear()
}

/**
 * 标记工作区即将发生一次应用内写操作；窗口期内的 fs 事件视为自身回声，不广播。
 * 窗口取写操作开始的时刻，写操作随后立即落盘（原子 rename 或 rm），
 * 800ms 覆盖正常事件延迟；外部恰在同窗口的改动随下一次事件到达，仅延迟不显式刷新。
 */
export function markWorkspaceSelfWrite(workspaceRoot: string): void {
  const state = workbenchWatchers.get(normalizeWatchKey(workspaceRoot))
  if (state) {
    state.selfWriteUntil = Date.now() + SELF_WRITE_WINDOW_MS
  }
}

export async function selectFolder(browserWindow?: BrowserWindow | null): Promise<WorkbenchSelectFolderResult | null> {
  const win = browserWindow || BrowserWindow.getFocusedWindow() || null
  const options: Electron.OpenDialogOptions = {
    title: '选择工作区目录',
    properties: ['openDirectory', 'createDirectory']
  }
  const result = win
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options)

  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return null
  }

  const selectedPath = path.resolve(result.filePaths[0])
  // 只给空目录补默认 .gitignore；已有内容的目录可能属于其他项目，不擅自新增文件
  if (await isDirectoryEmpty(selectedPath)) {
    await ensureDefaultGitignore(selectedPath).catch(() => undefined)
  }
  return {
    path: selectedPath,
    name: path.basename(selectedPath)
  }
}

const DEFAULT_WORKSPACE_STORE_KEY = 'workbench_defaultWorkspacePath'
const DEFAULT_WORKSPACE_DIR_NAME = 'MultiDeck Vault'
const RECENT_WORKSPACES_STORE_KEY = 'workbench_recentWorkspaces'
const WORKBENCH_LAST_WORKSPACE_KEY = 'workbench_lastWorkspacePath'
const WORKSPACE_SETTINGS_DIR = '.multideck'
const WORKSPACE_SETTINGS_FILE = 'settings.json'
const DEFAULT_CONVERSATION_DIR = 'conversations'

/**
 * 最近一次激活的工作区根。
 * 注意：这只作为遗留兼容的"最后活跃"提示（下载落盘/捕获文档回落），
 * 不再是全局唯一锁——文件操作校验走 assertWorkspaceAccessible（授权/注册池），
 * 多个工作区可同时保持活跃。
 */
let activeWorkspaceRoot: string | null = null
let activeGeneration = 0
/** 工作区切换串行化：activate/close 都要跨 await 校验再落盘，不能并发交错。 */
let workspaceSwitchChain: Promise<unknown> = Promise.resolve()

function workspaceSwitchQueue<T>(operation: () => Promise<T>): Promise<T> {
  const next = workspaceSwitchChain.then(operation, operation)
  workspaceSwitchChain = next.then(() => undefined, () => undefined)
  return next
}

const rootKey = (workspaceRoot: string): string => {
  const resolved = path.resolve(workspaceRoot)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

async function samePhysicalPath(a: string, b: string): Promise<boolean> {
  const [realA, realB] = await Promise.all([
    realpath(a).catch(() => path.resolve(a)),
    realpath(b).catch(() => path.resolve(b))
  ])
  return rootKey(realA) === rootKey(realB)
}

async function directoryWritable(dir: string): Promise<boolean> {
  const probe = path.join(dir, `.multideck-write-probe-${randomUUID()}`)
  try {
    await fsWriteFile(probe, 'probe', 'utf-8')
    await rm(probe, { force: true })
    return true
  } catch {
    return false
  }
}

export function canonicalDefaultWorkspacePath(): string {
  return path.resolve(app.getPath('documents'), DEFAULT_WORKSPACE_DIR_NAME)
}

export function getActiveWorkspaceRoot(): string | null {
  return activeWorkspaceRoot
}

export function getActiveGeneration(): number {
  return activeGeneration
}

/**
 * 多工作区时代的操作许可校验：目标根必须在注册池中（有 owner 引用）
 * 或已被显式授权（默认库、跨工作区移动/存文档目标等已知工作区）。
 * 取代旧的 assertActiveWorkspace 全局唯一根比较。
 */
export function assertWorkspaceAccessible(workspaceRoot: string): void {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') {
    throw new Error('非法的工作区根路径')
  }
  if (isWorkspaceRegistered(workspaceRoot)) return
  if (isAuthorizedWorkspaceRoot(workspaceRoot)) return
  throw new Error('工作区未激活或不在已知列表中')
}

/** assertWorkspaceAccessible 的布尔版本：捕获落盘等需要自行分流错误的调用方使用。 */
export function isWorkspaceAccessible(workspaceRoot: string): boolean {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') return false
  return isWorkspaceRegistered(workspaceRoot) || isAuthorizedWorkspaceRoot(workspaceRoot)
}

export interface WorkspaceSettings {
  conversationDir: string
  warning?: string
}

function normalizeConversationDir(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (!trimmed) return DEFAULT_CONVERSATION_DIR
  if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('/') || path.isAbsolute(trimmed)) return null
  const segments = trimmed.split('/')
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) return null
  // 任何层级的 .multideck/.git 都会把会话文档写进应用内部或版本库元数据，直接拒绝。
  if (segments.some(segment => segment === '.multideck' || segment === '.git')) return null
  return segments.join('/')
}

async function assertConversationDirSafe(workspaceRoot: string, relativeDir: string): Promise<void> {
  const safeRoot = path.resolve(workspaceRoot)
  const target = path.resolve(safeRoot, relativeDir)
  const rootPrefix = rootKey(safeRoot) + path.sep
  if (rootKey(target) !== rootKey(safeRoot) && !rootKey(target).startsWith(rootPrefix)) {
    throw new Error('会话目录必须位于工作区内')
  }
  try {
    const info = await stat(target)
    if (!info.isDirectory()) throw new Error('会话目录必须是文件夹')
    const real = await realpath(target)
    if (rootKey(real) !== rootKey(safeRoot) && !rootKey(real).startsWith(rootPrefix)) {
      throw new Error('会话目录不能通过符号链接逃逸工作区')
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export async function getWorkspaceSettings(workspaceRoot: string): Promise<WorkspaceSettings> {
  const filePath = path.join(workspaceRoot, WORKSPACE_SETTINGS_DIR, WORKSPACE_SETTINGS_FILE)
  let raw: unknown
  try {
    raw = JSON.parse(await fsReadFile(filePath, 'utf-8'))
  } catch {
    return { conversationDir: DEFAULT_CONVERSATION_DIR }
  }
  const value = (raw as { conversationDir?: unknown } | null)?.conversationDir
  const normalized = normalizeConversationDir(value)
  if (!normalized) {
    return {
      conversationDir: DEFAULT_CONVERSATION_DIR,
      warning: '会话目录配置无效，已回落到 conversations/'
    }
  }
  try {
    await assertConversationDirSafe(workspaceRoot, normalized)
    return { conversationDir: normalized }
  } catch {
    return {
      conversationDir: DEFAULT_CONVERSATION_DIR,
      warning: '会话目录不可用，已回落到 conversations/'
    }
  }
}

export async function setWorkspaceSettings(
  workspaceRoot: string,
  settings: { conversationDir?: unknown }
): Promise<WorkspaceSettings> {
  const normalized = normalizeConversationDir(settings.conversationDir)
  if (!normalized) throw new Error('会话目录必须是工作区内相对路径')
  await assertConversationDirSafe(workspaceRoot, normalized)
  const dir = path.join(workspaceRoot, WORKSPACE_SETTINGS_DIR)
  await mkdir(dir, { recursive: true })
  const filePath = path.join(dir, WORKSPACE_SETTINGS_FILE)
  let existing: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(await fsReadFile(filePath, 'utf-8'))
    if (parsed && typeof parsed === 'object') existing = parsed as Record<string, unknown>
  } catch {
    existing = {}
  }
  const next = { ...existing, conversationDir: normalized }
  const temporary = `${filePath}.${randomUUID()}.tmp`
  await fsWriteFile(temporary, JSON.stringify(next, null, 2), 'utf-8')
  await rename(temporary, filePath)
  return { conversationDir: normalized }
}

/**
 * 播种默认工作区的演示内容：示例图片、演示导图与欢迎文档。
 *
 * 图片和导图只在缺失时补写（用户可能已自行替换/编辑）；欢迎文档仅在仍是
 * 旧模板时刷新，已被用户实质修改的正文保持原样。
 */
async function seedDefaultWorkspaceContent(workspaceRoot: string): Promise<void> {
  const assetsDir = path.join(workspaceRoot, ASSETS_DIR_NAME)
  const imagePath = path.join(assetsDir, WELCOME_SHOWCASE_IMAGE_NAME)
  if (!(await pathExists(imagePath))) {
    await mkdir(assetsDir, { recursive: true })
    const base64 = WELCOME_SHOWCASE_IMAGE_DATA_URL.slice(WELCOME_SHOWCASE_IMAGE_DATA_URL.indexOf(',') + 1)
    await fsWriteFile(imagePath, Buffer.from(base64, 'base64'))
  }

  const mindmapPath = path.join(workspaceRoot, WELCOME_MINDMAP_DIR, WELCOME_MINDMAP_FILE_NAME)
  if (!(await pathExists(mindmapPath))) {
    await mkdir(path.dirname(mindmapPath), { recursive: true })
    await fsWriteFile(mindmapPath, buildWelcomeMindmapContentFromTemplate(), 'utf-8')
  }

  const welcomePath = path.join(workspaceRoot, WELCOME_NOTE_FILE_NAME)
  const current = await fsReadFile(welcomePath, 'utf-8').catch(() => null)
  if (current === null || isLegacyWelcomeNote(current)) {
    await fsWriteFile(welcomePath, buildWelcomeNoteContent(), 'utf-8')
  }
}

async function pathExists(target: string): Promise<boolean> {
  return stat(target).then(
    () => true,
    () => false
  )
}

/**
 * 定位（必要时创建）默认工作区。
 * - 已存在时直接返回原路径，不重建、不覆盖用户文件。
 * - 首次创建时写入欢迎笔记、示例图片与演示导图。
 * - 已经初始化过、但目录被删除时不静默重建：会话库不可用必须让调用方明确报错，
 *   否则捕捉和迁移会把数据写进一个用户以为已经删除的新目录。
 */
let confirmedDefaultWorkspacePath: string | null = null

export async function ensureDefaultWorkspace(
  store: Store<Record<string, unknown>>
): Promise<WorkbenchSelectFolderResult> {
  const defaultPath = canonicalDefaultWorkspacePath()
  const stored = store.get(DEFAULT_WORKSPACE_STORE_KEY)
  if (confirmedDefaultWorkspacePath === defaultPath && stored === defaultPath) {
    const alive = await stat(defaultPath).then(
      info => info.isDirectory(),
      () => false
    )
    if (alive) {
      authorizeWorkspaceRoot(defaultPath)
      await seedDefaultWorkspaceContent(defaultPath)
      return { path: defaultPath, name: path.basename(defaultPath) }
    }
    confirmedDefaultWorkspacePath = null
    throw new Error('CONVERSATION_LIBRARY_UNAVAILABLE')
  }

  let initialized = typeof stored === 'string' && stored.length > 0
  if (typeof stored === 'string' && stored.length > 0 && !(await samePhysicalPath(stored, defaultPath))) {
    // 旧缓存只清理键，绝不删除旧目录内容。
    store.delete(DEFAULT_WORKSPACE_STORE_KEY)
    initialized = false
  }

  const existed = await stat(defaultPath).then(
    info => info.isDirectory(),
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    }
  )
  if (!existed) {
    if (initialized) throw new Error('CONVERSATION_LIBRARY_UNAVAILABLE')
    await mkdir(defaultPath, { recursive: true })
  }

  await seedDefaultWorkspaceContent(defaultPath)
  await ensureDefaultGitignore(defaultPath).catch(() => undefined)

  if (stored !== defaultPath) {
    store.set(DEFAULT_WORKSPACE_STORE_KEY, defaultPath)
  }
  confirmedDefaultWorkspacePath = defaultPath
  authorizeWorkspaceRoot(defaultPath)
  return { path: defaultPath, name: path.basename(defaultPath) }
}

export async function getDefaultWorkspaceInfo(
  store: Store<Record<string, unknown>>
): Promise<DefaultWorkspaceInfo> {
  const stored = store.get(DEFAULT_WORKSPACE_STORE_KEY)
  const legacyPath = typeof stored === 'string' && stored.length > 0 && !(await samePhysicalPath(stored, canonicalDefaultWorkspacePath()))
    ? stored
    : undefined
  const workspace = await ensureDefaultWorkspace(store)
  return {
    path: workspace.path,
    writable: await directoryWritable(workspace.path),
    legacyPath
  }
}

export async function activateWorkspace(
  store: Store<Record<string, unknown>>,
  workspaceRoot: string
): Promise<WorkbenchWorkspaceSession> {
  return workspaceSwitchQueue(async () => {
    const resolved = path.resolve(workspaceRoot)
    // 旧三栏工作台等价语义：legacy owner 单一持有，激活新根时释放其对旧根的引用；
    // 新根先注册成功再释放旧根，避免同根重激活时先死后生。
    // 其他 owner（自由工作台各面板）的引用不受影响——多工作区并存。
    await activateWorkspaceOwner(resolved, LEGACY_WORKBENCH_OWNER)
    if (activeWorkspaceRoot && rootKey(activeWorkspaceRoot) !== rootKey(resolved)) {
      releaseWorkspaceOwner(activeWorkspaceRoot, LEGACY_WORKBENCH_OWNER)
    }
    // 防御性清扫：无论新旧根是否相同，保证 legacy owner 同一时刻只持有一个根。
    legacyReleaseOtherRoots(LEGACY_WORKBENCH_OWNER, resolved)
    activeWorkspaceRoot = resolved
    activeGeneration += 1
    store.set(WORKBENCH_LAST_WORKSPACE_KEY, resolved)
    return { activeWorkspaceRoot: resolved, generation: activeGeneration }
  })
}

export async function closeWorkspace(
  store: Store<Record<string, unknown>>,
  workspaceRoot: string,
  generation: number
): Promise<WorkbenchWorkspaceSession> {
  return workspaceSwitchQueue(async () => {
    if (!activeWorkspaceRoot) throw new Error('当前没有活动工作区')
    if (rootKey(workspaceRoot) !== rootKey(activeWorkspaceRoot)) throw new Error('只能关闭当前活动工作区')
    if (generation !== activeGeneration) throw new Error('工作区已切换，请刷新后重试')
    const defaultWorkspace = await ensureDefaultWorkspace(store)
    // await 期间可能已经有别的切换完成；落盘前再确认一次目标仍是同一个 root。
    if (!activeWorkspaceRoot || rootKey(workspaceRoot) !== rootKey(activeWorkspaceRoot) || generation !== activeGeneration) {
      throw new Error('工作区已切换，请刷新后重试')
    }
    if (rootKey(activeWorkspaceRoot) === rootKey(defaultWorkspace.path)) throw new Error('默认工作区不可关闭')
    if (!(await directoryWritable(defaultWorkspace.path))) throw new Error('默认工作区不可写，暂时无法关闭')
    const closingRoot = activeWorkspaceRoot
    // 释放 legacy owner 对关闭根的引用（归零才回收；自由工作台面板持有时资源保留），
    // 并激活默认工作区维持旧"关闭即回落默认库"语义。
    releaseWorkspaceOwner(closingRoot, LEGACY_WORKBENCH_OWNER)
    await activateWorkspaceOwner(defaultWorkspace.path, LEGACY_WORKBENCH_OWNER)
    activeWorkspaceRoot = defaultWorkspace.path
    activeGeneration += 1
    store.set(WORKBENCH_LAST_WORKSPACE_KEY, defaultWorkspace.path)
    return { activeWorkspaceRoot: defaultWorkspace.path, generation: activeGeneration }
  })
}

export function readLastWorkspacePath(store: Store<Record<string, unknown>>): string | null {
  const value = store.get(WORKBENCH_LAST_WORKSPACE_KEY)
  return typeof value === 'string' && value.length > 0 ? value : null
}

/**
 * 用户已知的全部工作区根：默认库 + 最近工作区 + 当前打开的工作区。
 * 只读枚举，不创建目录、不触发 ensureDefaultWorkspace。
 */
export function listKnownWorkspaceRoots(store: Store<Record<string, unknown>>): string[] {
  const roots: string[] = []
  const push = (value: unknown): void => {
    if (typeof value !== 'string' || !value.length) return
    const resolved = path.resolve(value)
    if (!roots.some(root => rootKey(root) === rootKey(resolved))) roots.push(resolved)
  }
  const storedDefault = store.get(DEFAULT_WORKSPACE_STORE_KEY)
  push(typeof storedDefault === 'string' && storedDefault.length ? storedDefault : canonicalDefaultWorkspacePath())
  const recents = store.get(RECENT_WORKSPACES_STORE_KEY)
  if (Array.isArray(recents)) recents.forEach(push)
  push(activeWorkspaceRoot)
  return roots
}

/**
 * 只读推导默认库路径：与 listKnownWorkspaceRoots 的首位口径一致，
 * 不触发 ensureDefaultWorkspace（不会在查询时创建默认库目录）。
 */
export function peekDefaultWorkspacePath(store: Store<Record<string, unknown>>): string {
  const storedDefault = store.get(DEFAULT_WORKSPACE_STORE_KEY)
  if (typeof storedDefault === 'string' && storedDefault.length) return path.resolve(storedDefault)
  return canonicalDefaultWorkspacePath()
}

/**
 * 判断目标根是否属于用户已知工作区：默认库或历史工作区列表。
 * 跨工作区写入只面向用户主动选择/使用过的目录，避免任意路径被当作移动目标。
 */
export async function isKnownWorkspaceRoot(
  store: Store<Record<string, unknown>>,
  targetRoot: string
): Promise<boolean> {
  if (!targetRoot || typeof targetRoot !== 'string') return false
  const resolved = path.resolve(targetRoot)
  const key = normalizeWatchKey(resolved)
  // 只做路径比对：这里不能触发 ensureDefaultWorkspace，否则一次移动会创建默认库与欢迎笔记。
  const storedDefault = store.get(DEFAULT_WORKSPACE_STORE_KEY)
  if (typeof storedDefault === 'string' && storedDefault.length > 0 &&
    normalizeWatchKey(path.resolve(storedDefault)) === key) return true
  if (normalizeWatchKey(canonicalDefaultWorkspacePath()) === key) return true
  const recents = store.get(RECENT_WORKSPACES_STORE_KEY)
  if (!Array.isArray(recents)) return false
  return recents.some(item =>
    typeof item === 'string' && item.length > 0 && normalizeWatchKey(path.resolve(item)) === key)
}

const GITIGNORED_DIR_EAGER_ENTRY_LIMIT = 200
const GITIGNORED_DIR_EAGER_MAX_DEPTH = 4
const GITIGNORED_SUBTREE_NODE_BUDGET = 400
const LAZY_DIR_SINGLE_LEVEL_LIMIT = 500

function sortFileNodes(nodes: WorkbenchFileNode[]): WorkbenchFileNode[] {
  nodes.sort((a, b) => {
    if (a.isDirectory && !b.isDirectory) return -1
    if (!a.isDirectory && b.isDirectory) return 1
    return NAME_COLLATOR.compare(a.name, b.name)
  })
  return nodes
}

function buildDirectoryNode(
  relPosix: string,
  name: string,
  fullPath: string,
  mtime: number,
  options: {
    gitIgnored: boolean
    isHiddenItem: boolean
    lazyChildren?: boolean
    children?: WorkbenchFileNode[]
  }
): WorkbenchFileNode {
  return {
    id: relPosix,
    name,
    path: relPosix,
    fullPath,
    isDirectory: true,
    mtime,
    ...(options.gitIgnored ? { gitIgnored: true } : {}),
    ...(options.isHiddenItem ? { isHiddenItem: true } : {}),
    ...(options.lazyChildren ? { lazyChildren: true } : { children: options.children ?? [] })
  }
}

function buildFileNode(
  relPosix: string,
  name: string,
  fullPath: string,
  size: number,
  mtime: number,
  options: { gitIgnored: boolean; isHiddenItem: boolean }
): WorkbenchFileNode {
  const ext = path.extname(name).toLowerCase()
  const category = getFileCategory(name)
  return {
    id: relPosix,
    name,
    path: relPosix,
    fullPath,
    isDirectory: false,
    extension: ext,
    category,
    size,
    mtime,
    ...(options.gitIgnored ? { gitIgnored: true } : {}),
    ...(options.isHiddenItem ? { isHiddenItem: true } : {})
  }
}

/**
 * 递归扫描工作区文件树（三层可见性模型）
 * - Tier ①（.git/.trash/.multideck 内部子目录/OS 垃圾）：永久硬隐藏
 * - Tier ②（依赖、虚拟环境、工具缓存、Git 元文件及被忽略的构建/日志/环境文件）：默认隐藏，includeHidden=true 时置灰展示并按需懒加载
 * - Tier ③（正文与业务文件，含被 .gitignore 忽略的 PDF/Office/资料夹）：始终展示，命中 .gitignore 时标记 gitIgnored 并对超大被忽略目录做懒加载保护
 * - 文件夹在前，同级按自然语言顺序排序；安全跳过符号链接越界节点
 */
export async function readTree(
  workspaceRoot: string,
  options?: WorkbenchReadTreeOptions
): Promise<WorkbenchFileNode[]> {
  const safeRoot = await assertSafePath(workspaceRoot, '')
  authorizeWorkspaceRoot(safeRoot)
  const classifier = await createWorkspaceVisibilityClassifier(safeRoot)
  const includeHidden = options?.includeHidden === true
  const rootCmp = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : rootCmp + path.sep

  // 目录扫描是纯 IO 等待，限流并发后既能把等待重叠起来，又不会一次打开过多句柄。
  const withScanSlot = createScanLimiter(24)

  async function resolveSymlink(fullPath: string): Promise<string | null> {
    const real = await realpath(fullPath).catch(() => null)
    if (!real) return null
    const cmp = process.platform === 'win32' ? real.toLowerCase() : real
    if (cmp !== rootCmp && !cmp.startsWith(rootPrefix)) return null
    return real
  }

  interface TreeScanContext {
    parentGitIgnored: boolean
    ignoredDepth: number
    ignoredBudget: { remaining: number } | null
  }

  async function scanEntries(
    currentDir: string,
    entries: fs.Dirent[],
    ancestors: ReadonlySet<string>,
    ctx: TreeScanContext
  ): Promise<WorkbenchFileNode[]> {
    const scanned = await Promise.all(entries.map(async (entry): Promise<WorkbenchFileNode | null> => {
      const fullEntryPath = path.join(currentDir, entry.name)
      const rawRelPosix = toPosixRelativePath(safeRoot, fullEntryPath)
      const preCls = classifier.classify(rawRelPosix, entry.name, entry.isDirectory(), {
        parentGitIgnored: ctx.parentGitIgnored
      })
      if (!entry.isSymbolicLink()) {
        if (preCls.visibility === 'hard-hidden') return null
        if (preCls.visibility === 'default-hidden' && !includeHidden) return null
      }

      try {
        // 只有符号链接可能指向工作区外，普通条目的路径必然落在根目录内，
        // 逐条 realpath 会放大成两次磁盘往返，是扫描慢的主因。
        const entryPath = entry.isSymbolicLink()
          ? await resolveSymlink(fullEntryPath)
          : fullEntryPath
        if (!entryPath) return null
        const relPosix = toPosixRelativePath(safeRoot, entryPath)
        const entryStat = await withScanSlot(() => stat(entryPath))
        const isDirectory = entryStat.isDirectory()
        const cls = entry.isSymbolicLink()
          ? classifier.classify(relPosix, entry.name, isDirectory, { parentGitIgnored: ctx.parentGitIgnored })
          : preCls

        if (cls.visibility === 'hard-hidden') return null
        if (cls.visibility === 'default-hidden' && !includeHidden) return null

        const isHiddenItem = cls.visibility === 'default-hidden'

        if (isDirectory) {
          // 软链接目录可能指回祖先，用祖先链检测环；普通目录路径唯一，无需去重
          const dirKey = process.platform === 'win32' ? entryPath.toLowerCase() : entryPath
          if (entry.isSymbolicLink() && ancestors.has(dirKey)) return null

          if (cls.forceLazyDir) {
            return buildDirectoryNode(relPosix, entry.name, entryPath, entryStat.mtimeMs, {
              gitIgnored: cls.gitIgnored,
              isHiddenItem,
              lazyChildren: true
            })
          }

          const childEntries = await withScanSlot(() =>
            readdir(entryPath, { withFileTypes: true })
          ).catch(() => null)
          if (!childEntries) {
            return buildDirectoryNode(relPosix, entry.name, entryPath, entryStat.mtimeMs, {
              gitIgnored: cls.gitIgnored,
              isHiddenItem,
              children: []
            })
          }

          // 零额外系统调用特征检测：含 pyvenv.cfg 的自定义 Python 虚拟环境归入 Tier ②
          const hasPyvenvCfg = childEntries.some(
            (child) => !child.isDirectory() && child.name.toLowerCase() === 'pyvenv.cfg'
          )
          if (hasPyvenvCfg) {
            if (!includeHidden) return null
            return buildDirectoryNode(relPosix, entry.name, entryPath, entryStat.mtimeMs, {
              gitIgnored: cls.gitIgnored,
              isHiddenItem: true,
              lazyChildren: true
            })
          }

          // 对被 .gitignore 忽略的普通目录做大目录保护，避免冷门超大目录拖慢首扫
          let nextIgnoredBudget = ctx.ignoredBudget
          let nextIgnoredDepth = 0
          if (cls.gitIgnored && !isMultideckRootPath(relPosix)) {
            nextIgnoredBudget = ctx.ignoredBudget ?? { remaining: GITIGNORED_SUBTREE_NODE_BUDGET }
            nextIgnoredDepth = ctx.ignoredDepth + 1
            if (
              childEntries.length > GITIGNORED_DIR_EAGER_ENTRY_LIMIT ||
              ctx.ignoredDepth >= GITIGNORED_DIR_EAGER_MAX_DEPTH ||
              nextIgnoredBudget.remaining <= 0
            ) {
              return buildDirectoryNode(relPosix, entry.name, entryPath, entryStat.mtimeMs, {
                gitIgnored: true,
                isHiddenItem,
                lazyChildren: true
              })
            }
            nextIgnoredBudget.remaining -= childEntries.length
          }

          const nextAncestors = new Set(ancestors)
          nextAncestors.add(dirKey)
          const children = await scanEntries(entryPath, childEntries, nextAncestors, {
            parentGitIgnored: cls.gitIgnored,
            ignoredDepth: nextIgnoredDepth,
            ignoredBudget: nextIgnoredBudget
          })
          return buildDirectoryNode(relPosix, entry.name, entryPath, entryStat.mtimeMs, {
            gitIgnored: cls.gitIgnored,
            isHiddenItem,
            children
          })
        }

        return buildFileNode(relPosix, entry.name, entryPath, entryStat.size, entryStat.mtimeMs, {
          gitIgnored: cls.gitIgnored,
          isHiddenItem
        })
      } catch {
        return null
      }
    }))

    return sortFileNodes(scanned.filter((node): node is WorkbenchFileNode => node !== null))
  }

  const rootEntries = await withScanSlot(
    () => readdir(safeRoot, { withFileTypes: true })
  ).catch(() => {
    throw new Error('工作区根目录不可读')
  })
  return scanEntries(safeRoot, rootEntries, new Set([rootCmp]), {
    parentGitIgnored: false,
    ignoredDepth: 0,
    ignoredBudget: null
  })
}

/**
 * 懒加载单个目录的直接子项（单层读取，不向下递归）。
 * 用于展开默认隐藏的工程依赖目录或超限被忽略目录。
 */
export async function readDirectory(
  workspaceRoot: string,
  relativePath: string,
  options?: WorkbenchReadTreeOptions
): Promise<WorkbenchReadDirectoryResult> {
  const safeRoot = await assertSafePath(workspaceRoot, '')
  const targetDir = await assertSafePath(workspaceRoot, relativePath)
  authorizeWorkspaceRoot(safeRoot)

  const dirStat = await stat(targetDir)
  if (!dirStat.isDirectory()) {
    throw new Error('目标不是目录，无法读取子项')
  }

  const classifier = await createWorkspaceVisibilityClassifier(safeRoot)
  const includeHidden = options?.includeHidden === true
  const relDirPosix = toPosixRelativePath(safeRoot, targetDir)

  // 沿着祖先链还原父级上下文（含自定义虚拟环境 pyvenv.cfg 特征），保证展开深层子目录时继承状态准确
  let dirGitIgnored = false
  let dirIsHiddenItem = false
  if (relDirPosix && relDirPosix !== '.') {
    const segments = relDirPosix.split('/').filter(Boolean)
    for (let i = 0; i < segments.length; i += 1) {
      const segName = segments[i]
      const segRel = segments.slice(0, i + 1).join('/')
      const segAbs = path.join(safeRoot, ...segments.slice(0, i + 1))
      const hasPyvenvCfg = await stat(path.join(segAbs, 'pyvenv.cfg'))
        .then((s) => s.isFile())
        .catch(() => false)
      const ancestorCls = classifier.classify(segRel, segName, true, {
        parentGitIgnored: dirGitIgnored,
        parentIsHiddenItem: dirIsHiddenItem,
        hasPyvenvCfg
      })
      if (ancestorCls.visibility === 'hard-hidden') {
        return { children: [] }
      }
      dirGitIgnored = ancestorCls.gitIgnored
      dirIsHiddenItem = ancestorCls.visibility === 'default-hidden'
      if (dirIsHiddenItem && !includeHidden) {
        return { children: [] }
      }
    }
  }

  const rawEntries = await readdir(targetDir, { withFileTypes: true }).catch(() => null)
  if (!rawEntries) {
    throw new Error('目录不可读')
  }

  const visibleEntries = rawEntries.filter((entry) => {
    const childRelPosix = relDirPosix && relDirPosix !== '.'
      ? `${relDirPosix}/${entry.name}`
      : entry.name
    if (entry.isSymbolicLink()) {
      return !isHardHiddenPath(childRelPosix, entry.name)
    }
    const cls = classifier.classify(childRelPosix, entry.name, entry.isDirectory(), {
      parentGitIgnored: dirGitIgnored,
      parentIsHiddenItem: dirIsHiddenItem
    })
    if (cls.visibility === 'hard-hidden') return false
    if (cls.visibility === 'default-hidden' && !includeHidden && !dirIsHiddenItem) return false
    return true
  })

  visibleEntries.sort((a, b) => {
    const aDir = a.isDirectory()
    const bDir = b.isDirectory()
    if (aDir && !bDir) return -1
    if (!aDir && bDir) return 1
    return NAME_COLLATOR.compare(a.name, b.name)
  })

  const truncatedCount = Math.max(0, visibleEntries.length - LAZY_DIR_SINGLE_LEVEL_LIMIT)
  const keptEntries = truncatedCount > 0
    ? visibleEntries.slice(0, LAZY_DIR_SINGLE_LEVEL_LIMIT)
    : visibleEntries

  const rootCmp = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : rootCmp + path.sep
  const withScanSlot = createScanLimiter(24)

  const scanned = await Promise.all(keptEntries.map(async (entry): Promise<WorkbenchFileNode | null> => {
    const fullEntryPath = path.join(targetDir, entry.name)
    try {
      let entryPath = fullEntryPath
      if (entry.isSymbolicLink()) {
        const real = await realpath(fullEntryPath).catch(() => null)
        if (!real) return null
        const cmp = process.platform === 'win32' ? real.toLowerCase() : real
        if (cmp !== rootCmp && !cmp.startsWith(rootPrefix)) return null
        entryPath = real
      }
      const relPosix = toPosixRelativePath(safeRoot, entryPath)
      const entryStat = await withScanSlot(() => stat(entryPath))
      const isDirectory = entryStat.isDirectory()
      const cls = classifier.classify(relPosix, entry.name, isDirectory, {
        parentGitIgnored: dirGitIgnored,
        parentIsHiddenItem: dirIsHiddenItem
      })
      if (cls.visibility === 'hard-hidden') return null
      if (cls.visibility === 'default-hidden' && !includeHidden && !dirIsHiddenItem) return null
      const isHiddenItem = dirIsHiddenItem || cls.visibility === 'default-hidden'
      if (isDirectory) {
        return buildDirectoryNode(relPosix, entry.name, entryPath, entryStat.mtimeMs, {
          gitIgnored: cls.gitIgnored,
          isHiddenItem,
          lazyChildren: true
        })
      }
      return buildFileNode(relPosix, entry.name, entryPath, entryStat.size, entryStat.mtimeMs, {
        gitIgnored: cls.gitIgnored,
        isHiddenItem
      })
    } catch {
      return null
    }
  }))

  const children = sortFileNodes(scanned.filter((node): node is WorkbenchFileNode => node !== null))
  return truncatedCount > 0 ? { children, truncatedCount } : { children }
}

export async function readFile(workspaceRoot: string, relativePath: string): Promise<WorkbenchFileInfo> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const fileStat = await stat(safePath)
  if (fileStat.isDirectory()) {
    throw new Error('目标是目录，无法作为文件读取')
  }

  const baseName = path.basename(safePath)
  const ext = path.extname(baseName).toLowerCase()
  const category = getFileCategory(baseName)

  authorizeWorkspaceRoot(workspaceRoot)

  if (category === 'image') {
    const mime = IMAGE_MIME_TYPES[ext] || 'image/png'
    if (fileStat.size > 20 * 1024 * 1024) {
      return {
        content: '',
        mimeType: mime,
        mtime: fileStat.mtimeMs,
        size: fileStat.size,
        category: 'image',
        isBinary: true,
        isOversized: true
      }
    }
    const buffer = ext === '.svg' ? await fsReadFile(safePath) : null
    return {
      content: buffer ? buffer.toString('utf-8') : '',
      fileUrl: toWorkbenchFileUrl(safePath),
      mimeType: mime,
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category: 'image',
      isBinary: true
    }
  }

  if (category === 'media') {
    return {
      content: '',
      fileUrl: toWorkbenchFileUrl(safePath),
      mimeType: MEDIA_MIME_TYPES[ext] || 'application/octet-stream',
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category: 'media',
      isBinary: true
    }
  }

  if (category === 'pdf') {
    if (fileStat.size > 200 * 1024 * 1024) {
      return {
        content: '',
        mimeType: 'application/pdf',
        mtime: fileStat.mtimeMs,
        size: fileStat.size,
        category: 'pdf',
        isBinary: true,
        isOversized: true
      }
    }
    return {
      content: '',
      mimeType: 'application/pdf',
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category: 'pdf',
      isBinary: true
    }
  }

  if (category === 'document') {
    return {
      content: '',
      mimeType: OFFICE_MIME_TYPES[ext] || 'application/octet-stream',
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category: 'document',
      isBinary: true,
      // 可内嵌预览的 Office zip 格式超过上限时提前标记，
      // 渲染层直接走卡片兜底，不再发起字节读取。
      isOversized: OFFICE_PREVIEW_EXTENSIONS.has(ext) && fileStat.size > OFFICE_PREVIEW_MAX_BYTES
    }
  }

  if (category === 'archive') {
    return {
      content: '',
      mimeType: getArchiveFormat(baseName) === 'zip' ? 'application/zip' : 'application/x-tar',
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category: 'archive',
      isBinary: true,
      isOversized:
        getArchiveFormat(baseName) === 'zip' && fileStat.size > ARCHIVE_ZIP_MAX_BYTES
    }
  }

  if (category === 'epub') {
    return {
      content: '',
      mimeType: 'application/epub+zip',
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category: 'epub',
      isBinary: true,
      isOversized: fileStat.size > EPUB_MAX_BYTES
    }
  }

  // drawio 文件内联图片后体积容易超过 5MB；放宽到 20MB，避免误判为超大二进制文件。
  const textSizeLimit = ext === '.drawio' || ext === '.dio' ? 20 * 1024 * 1024 : 5 * 1024 * 1024
  const isHtml = ext === '.html' || ext === '.htm'
  if (fileStat.size > textSizeLimit) {
    return {
      content: '',
      fileUrl: isHtml && fileStat.size <= HTML_PREVIEW_MAX_BYTES ? toWorkbenchFileUrl(safePath) : undefined,
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category,
      isBinary: category === 'other',
      isOversized: true
    }
  }

  const buffer = await fsReadFile(safePath)
  const isBinary = buffer.subarray(0, Math.min(1024, buffer.length)).includes(0)

  if (isBinary && category === 'other') {
    return {
      content: '',
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category: 'other',
      isBinary: true
    }
  }

  const content = decodeTextBuffer(buffer, ext)
  return {
    content,
    fileUrl: ext === '.html' || ext === '.htm' ? toWorkbenchFileUrl(safePath) : undefined,
    mtime: fileStat.mtimeMs,
    size: fileStat.size,
    category,
    isBinary: false
  }
}

const PDF_RANGE_MAX_BYTES = 4 * 1024 * 1024

// GBK 回退只对 CSV/TSV 启用：这类文件在中文 Windows 上大量来自 Excel 导出的 ANSI(GBK) 编码，
// 不做检测就是大面积乱码。其余文本类型维持原 UTF-8 直读行为，避免误转码的风险面扩大。
const GBK_FALLBACK_EXTENSIONS = new Set(['.csv', '.tsv'])

/**
 * 文本解码：UTF-8/UTF-16 BOM 优先；无 BOM 的 csv/tsv 做 UTF-8 严格性检测，
 * 含非法 UTF-8 序列时按 GBK 解码（Excel 中文导出默认编码）。
 * 已知取舍：写回统一 UTF-8——读 GBK 编辑保存后文件编码转换，优于乱码下保存造成的内容损坏。
 */
function decodeTextBuffer(buffer: Buffer, ext: string): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf-8')
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le')
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return iconv.decode(buffer.subarray(2), 'utf16be')
  }
  if (GBK_FALLBACK_EXTENSIONS.has(ext) && buffer.length > 0) {
    if (!isUtf8(buffer)) {
      return iconv.decode(buffer, 'gbk')
    }
  }
  return buffer.toString('utf-8')
}

/**
 * 读取 Office（docx/xlsx/pptx 家族）原始字节供 renderer 内嵌渲染。
 * 走 IPC 二进制而不是 base64 dataUrl：避免字符串膨胀与多次拷贝，
 * 渲染完成后 renderer 即可释放这段 ArrayBuffer，不进入全局 store。
 */
export async function readOfficeBytes(
  workspaceRoot: string,
  relativePath: string
): Promise<{ bytes: Uint8Array; size: number; mtime: number }> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const fileStat = await stat(safePath)
  if (fileStat.isDirectory()) {
    throw new Error('目标是目录，无法作为文件读取')
  }
  if (!OFFICE_PREVIEW_EXTENSIONS.has(path.extname(safePath).toLowerCase())) {
    throw new Error('仅支持读取 OOXML 格式（.docx/.xlsx/.pptx 家族）文件')
  }
  if (fileStat.size > OFFICE_PREVIEW_MAX_BYTES) {
    throw new Error('文件超过 10MB 内嵌预览上限')
  }
  const buffer = await fsReadFile(safePath)
  return {
    bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.length),
    size: fileStat.size,
    mtime: fileStat.mtimeMs
  }
}

/**
 * 按需读取 PDF 的一段字节，供 PDF.js 的 PDFDataRangeTransport 使用。
 * 只通过受信 IPC 返回小段数据，避免为了正常加载而把自定义协议暴露给 CORS/fetch。
 */
export async function readPdfRange(
  workspaceRoot: string,
  relativePath: string,
  start: number,
  end: number
): Promise<{ bytes: Uint8Array; size: number; mtime: number }> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const fileStat = await stat(safePath)
  if (fileStat.isDirectory()) {
    throw new Error('目标是目录，无法作为文件读取')
  }
  if (path.extname(safePath).toLowerCase() !== '.pdf') {
    throw new Error('仅支持读取 PDF 文件')
  }
  if (fileStat.size > 200 * 1024 * 1024) {
    throw new Error('PDF 文件超过 200MB 读取上限')
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    throw new Error('PDF 读取范围无效')
  }
  const from = Math.max(0, start)
  const to = Math.min(fileStat.size - 1, end)
  if (from > to) {
    throw new Error('PDF 读取范围无效')
  }
  if (to - from + 1 > PDF_RANGE_MAX_BYTES) {
    throw new Error('PDF 单次读取范围超过 4MB')
  }

  const handle = await open(safePath, 'r')
  try {
    const buffer = Buffer.allocUnsafe(to - from + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, from + offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    return {
      bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, offset),
      size: fileStat.size,
      mtime: fileStat.mtimeMs
    }
  } finally {
    await handle.close()
  }
}

/**
 * 轻量 stat：返回文件 mtime/size，不存在返回 null。
 * 供渲染层在保存前做乐观并发校验（磁盘 mtime 与 lastSavedAt 比对），
 * 比 readFile 便宜——不会为图片/PDF 附带 dataUrl 或读全文。
 */
export async function statFile(
  workspaceRoot: string,
  relativePath: string
): Promise<{ mtime: number; size: number } | null> {
  try {
    const safePath = await assertSafePath(workspaceRoot, relativePath)
    const fileStat = await stat(safePath)
    return { mtime: fileStat.mtimeMs, size: fileStat.size }
  } catch {
    return null
  }
}

export async function writeFile(
  workspaceRoot: string,
  relativePath: string,
  content: string
): Promise<WorkbenchWriteResult> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const category = getFileCategory(path.basename(safePath))
  if (
    category === 'image' ||
    category === 'pdf' ||
    category === 'document' ||
    category === 'epub' ||
    category === 'media'
  ) {
    throw new Error(`安全保护：禁止将纯文本内容写入 ${category} 格式文件，防止损坏二进制文件`)
  }
  markWorkspaceSelfWrite(workspaceRoot)
  const parentDir = path.dirname(safePath)
  await mkdir(parentDir, { recursive: true })

  // UTF-8 BOM 保真：读取链 decodeTextBuffer 会剥掉 BOM（内存层不含 BOM），
  // 覆写已存在的 BOM 文件时必须在写盘边界补回，否则一次保存就永久丢失 BOM。
  // 新建文件不补（无原有编码形态可循）；读失败按无 BOM 处理。
  let bomPrefix = ''
  try {
    const handle = await open(safePath, 'r')
    try {
      const head = Buffer.alloc(3)
      const { bytesRead } = await handle.read(head, 0, 3, 0)
      if (bytesRead === 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) {
        bomPrefix = '\uFEFF'
      }
    } finally {
      await handle.close()
    }
  } catch {
    bomPrefix = ''
  }
  const contentToWrite = bomPrefix + content

  const tempFile = path.join(parentDir, `.${path.basename(safePath)}.${randomUUID()}.tmp`)
  try {
    await fsWriteFile(tempFile, contentToWrite, 'utf-8')
    await rename(tempFile, safePath)
  } catch (err) {
    // Windows 平台可能在目标被短暂占用时失败，尝试直接写入兜底
    try {
      await fsWriteFile(safePath, contentToWrite, 'utf-8')
    } catch {
      throw err
    }
  } finally {
    await rm(tempFile, { force: true }).catch(() => undefined)
  }

  const fileStat = await stat(safePath)
  return {
    mtime: fileStat.mtimeMs,
    size: fileStat.size
  }
}

export async function createNode(
  workspaceRoot: string,
  relativePath: string,
  type: WorkbenchNodeType
): Promise<WorkbenchFileNode> {
  if (isDefaultWorkbenchFolderPath(relativePath)) {
    throw new Error('默认文件夹受管，不能在此创建')
  }
  const safePath = await assertSafePath(workspaceRoot, relativePath)

  try {
    await stat(safePath)
    throw new Error(`目标已存在: ${relativePath}`)
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err
    }
  }

  markWorkspaceSelfWrite(workspaceRoot)
  const relPosix = toPosixRelativePath(path.resolve(workspaceRoot), safePath)
  const baseName = path.basename(safePath)

  if (type === 'folder') {
    await mkdir(safePath, { recursive: true })
    const dirStat = await stat(safePath)
    return {
      id: relPosix,
      name: baseName,
      path: relPosix,
      fullPath: safePath,
      isDirectory: true,
      mtime: dirStat.mtimeMs,
      children: []
    }
  } else {
    const parentDir = path.dirname(safePath)
    await mkdir(parentDir, { recursive: true })
    // Office 家族必须是合法 OOXML 包，空字节文件无法被编辑器或系统 Office 打开；
    // .mindmap.md 创建即分配 id 并落 frontmatter：导图库按 id 寻址，落盘即是库成员；
    // 正文为 # 根节点空白（isBlankMindmapContent 判真空白，可被生成接管）。
    // .drawio 写入最小合法 mxfile XML，空字节文件无法被 drawio 预览/编辑器解析；
    // 其余类型沿用空文本文件语义（md/txt/代码等，编辑器落盘前本来就是空文档）。
    const createExt = path.extname(baseName).toLowerCase()
    if (baseName.toLowerCase().endsWith('.mindmap.md')) {
      const stem = baseName.slice(0, baseName.length - '.mindmap.md'.length).trim() || '思维导图'
      await fsWriteFile(
        safePath,
        serializeMindmapFile({ id: randomUUID(), source: '', title: stem, updatedAt: Date.now() }, `# ${stem}\n`),
        'utf-8'
      )
    } else if (createExt === '.drawio' || createExt === '.dio') {
      // 未压缩空图的标准结构（drawio 桌面版 uncompressed 保存格式）：
      // 纯空 <diagram/> 没有模型可解码，必须带最小 mxGraphModel/root 骨架。
      await fsWriteFile(
        safePath,
        '<mxfile host="multideck">\n' +
          '  <diagram name="Page-1">\n' +
          '    <mxGraphModel>\n' +
          '      <root>\n' +
          '        <mxCell id="0"/>\n' +
          '        <mxCell id="1" parent="0"/>\n' +
          '      </root>\n' +
          '    </mxGraphModel>\n' +
          '  </diagram>\n' +
          '</mxfile>\n',
        'utf-8'
      )
    } else if (createExt === '.docx') {
      await fsWriteFile(safePath, Buffer.from(await buildBlankDocx()))
    } else if (createExt === '.xlsx') {
      await fsWriteFile(safePath, await blankXlsxBuffer())
    } else {
      await fsWriteFile(safePath, '', 'utf-8')
    }
    const fileStat = await stat(safePath)
    return {
      id: relPosix,
      name: baseName,
      path: relPosix,
      fullPath: safePath,
      isDirectory: false,
      extension: path.extname(baseName).toLowerCase(),
      size: fileStat.size,
      mtime: fileStat.mtimeMs
    }
  }
}

/**
 * 重命名文件或目录
 * 联动：重命名/移动 .md 文档时，同步迁移其 assets/<文件名>/ 附件目录
 * 守卫：禁止直接对 assets/ 目录做单节点操作（防止误操作导致文档图片失效）
 */
export async function renameNode(
  workspaceRoot: string,
  oldRelativePath: string,
  newRelativePath: string
): Promise<void> {
  const safeOldPath = await assertSafePath(workspaceRoot, oldRelativePath)
  const safeNewPath = await assertSafePath(workspaceRoot, newRelativePath)

  if (safeOldPath === safeNewPath) {
    return
  }

  const oldRelPosix = oldRelativePath.split(path.sep).join('/')
  const oldPathSegments = oldRelPosix.split('/').filter(Boolean)
  if (
    oldPathSegments.includes(ASSETS_DIR_NAME) ||
    isDefaultWorkbenchFolderPath(oldRelPosix) ||
    isDefaultWorkbenchFolderPath(newRelativePath)
  ) {
    throw new Error('默认文件夹受管，不能重命名或移动')
  }

  try {
    await stat(safeOldPath)
  } catch {
    throw new Error(`源文件或目录不存在: ${oldRelativePath}`)
  }

  try {
    await stat(safeNewPath)
    throw new Error(`目标路径已存在: ${newRelativePath}`)
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err
    }
  }

  markWorkspaceSelfWrite(workspaceRoot)
  await mkdir(path.dirname(safeNewPath), { recursive: true })
  await renameWithRetry(safeOldPath, safeNewPath)

  const moves = [{
    oldRelativePath: toPosixRelativePath(path.resolve(workspaceRoot), safeOldPath),
    newRelativePath: toPosixRelativePath(path.resolve(workspaceRoot), safeNewPath)
  }]

  if (
    ASSET_CASCADE_EXTENSIONS.has(path.extname(safeOldPath).toLowerCase()) &&
    ASSET_CASCADE_EXTENSIONS.has(path.extname(safeNewPath).toLowerCase())
  ) {
    const movedAssets = await syncAssetsOnRename(safeOldPath, safeNewPath)
    if (movedAssets) {
      moves.push({
        oldRelativePath: toPosixRelativePath(path.resolve(workspaceRoot), movedAssets.oldPath),
        newRelativePath: toPosixRelativePath(path.resolve(workspaceRoot), movedAssets.newPath)
      })
    }
  }

  // 已跟踪文件的移动写入暂存区，避免在 Git 里呈现为删除 + 新增；
  // 未跟踪文件、未安装 Git 或不是仓库时静默跳过，不影响磁盘结果。
  await recordWorkspaceMove(workspaceRoot, moves)
}

/**
 * 文档重命名/移动时，迁移 assets/<文档名>/ 附件目录并重写文档内相对路径
 * - 附件目录无条件迁移（跨目录移动时目录名不变也要搬）
 * - 文档名变化且同目录时，重写 markdown 内 `assets/旧名/` → `assets/新名/`
 */
async function syncAssetsOnRename(
  safeOldPath: string,
  safeNewPath: string
): Promise<{ oldPath: string; newPath: string } | null> {
  const oldName = path.basename(safeOldPath)
  const newName = path.basename(safeNewPath)
  const oldAssetsDir = path.join(path.dirname(safeOldPath), ASSETS_DIR_NAME, oldName)
  const newAssetsDir = path.join(path.dirname(safeNewPath), ASSETS_DIR_NAME, newName)

  let movedAssets: { oldPath: string; newPath: string } | null = null
  if (oldAssetsDir !== newAssetsDir) {
    let oldExists = false
    try {
      await stat(oldAssetsDir)
      oldExists = true
    } catch { /* noop */ }

    if (oldExists) {
      let newExists = false
      try {
        await stat(newAssetsDir)
        newExists = true
      } catch { /* noop */ }

      if (!newExists) {
        try {
          await mkdir(path.dirname(newAssetsDir), { recursive: true })
          await rename(oldAssetsDir, newAssetsDir)
          movedAssets = { oldPath: oldAssetsDir, newPath: newAssetsDir }
        } catch {
          console.warn('[Workbench] 附件目录迁移失败:', oldAssetsDir, '->', newAssetsDir)
        }
      }
    }
  }

  if (oldName !== newName && path.dirname(safeOldPath) === path.dirname(safeNewPath)) {
    try {
      const content = await fsReadFile(safeNewPath, 'utf-8')
      const nextContent = content.split(`assets/${oldName}/`).join(`assets/${newName}/`)
      if (nextContent !== content) {
        await fsWriteFile(safeNewPath, nextContent, 'utf-8')
      }
    } catch {
      console.warn('[Workbench] 文档内容路径替换失败:', safeNewPath)
    }
  }

  return movedAssets
}

/** 扫描期收集的待判定附件文件：反向引用过滤在遍历完成后统一进行 */
interface AssetCandidate {
  relPosix: string          // 相对工作区根的 POSIX 路径
  bytes: number             // 文件字节数
  refKeys: string[]         // assets/<文档名>/<文件名> 的各种编码写法的去重集合
}

/** 语料读取上限：单文档超过 8MB 不纳入反向引用语料（超大文档极少手写图片引用，避免扫盘放大成本） */
const REFERENCE_CORPUS_MAX_FILE_SIZE = 8 * 1024 * 1024

/**
 * 附件引用键集合：文档名与文件名的 raw / encodeURIComponent / encodeURI 组合。
 * 应用内不同插入路径的编码习惯不一致（链接输入、拖拽、粘贴落盘），全部覆盖。
 */
function assetRefKeys(docBaseName: string, fileRelInside: string): string[] {
  const docVariants = new Set([docBaseName, encodeURIComponent(docBaseName), encodeURI(docBaseName)])
  const fileVariants = new Set([fileRelInside, encodeURIComponent(fileRelInside), encodeURI(fileRelInside)])
  const keys = new Set<string>()
  for (const doc of docVariants) {
    for (const file of fileVariants) {
      keys.add(`assets/${doc}/${file}`)
    }
  }
  return [...keys]
}

/** 语料反向引用命中检查：候选文件的任一写法出现在任一存活文档正文中即视为仍被引用 */
function isReferencedInCorpus(corpus: string, candidate: AssetCandidate): boolean {
  if (!corpus) return false
  return candidate.refKeys.some((key) => corpus.includes(key))
}

async function scanDocumentUnreferencedImages(
  normalizedRoot: string,
  safeDocPath: string,
  includeBytes: boolean,
  withScanSlot?: <T>(task: () => Promise<T>) => Promise<T>
): Promise<{ unreferenced: string[]; total: number; totalBytes: number; candidates: AssetCandidate[] }> {
  const runIO = withScanSlot ?? (<T>(task: () => Promise<T>): Promise<T> => task())
  const docDir = path.dirname(safeDocPath)
  const docBaseName = path.basename(safeDocPath)
  const assetsDir = path.join(docDir, ASSETS_DIR_NAME, docBaseName)

  let assetFiles: string[] = []
  try {
    const entries = await runIO(() => readdir(assetsDir, { withFileTypes: true }))
    assetFiles = entries.filter((e) => e.isFile()).map((e) => e.name)
  } catch {
    return { unreferenced: [], total: 0, totalBytes: 0, candidates: [] } // 无 assets 目录
  }
  if (!assetFiles.length) return { unreferenced: [], total: 0, totalBytes: 0, candidates: [] }

  let content = ''
  try {
    content = await runIO(() => fsReadFile(safeDocPath, 'utf-8'))
  } catch {
    return { unreferenced: [], total: assetFiles.length, totalBytes: 0, candidates: [] } // 文档读不出，保守认为全未引用
  }

  const prefix = `assets/${docBaseName}/`
  const prefixEncoded = `assets/${encodeURIComponent(docBaseName)}/`
  const unreferenced: string[] = []
  const candidates: AssetCandidate[] = []
  let totalBytes = 0

  for (const name of assetFiles) {
    const encodedName = encodeURIComponent(name)
    const referenced =
      content.includes(prefix + name) ||
      content.includes(prefix + encodedName) ||
      content.includes(prefixEncoded + name) ||
      content.includes(prefixEncoded + encodedName)
    if (!referenced) {
      const fullAssetPath = path.join(assetsDir, name)
      const relPosix = toPosixRelativePath(normalizedRoot, fullAssetPath)
      unreferenced.push(relPosix)
      let bytes = 0
      if (includeBytes) {
        const assetStat = await runIO(() => stat(fullAssetPath)).catch(() => null)
        if (assetStat?.isFile()) {
          bytes = assetStat.size
          totalBytes += assetStat.size
        }
      }
      candidates.push({
        relPosix,
        bytes,
        refKeys: assetRefKeys(docBaseName, name)
      })
    }
  }
  return { unreferenced, total: assetFiles.length, totalBytes, candidates }
}

export async function findUnreferencedImages(
  workspaceRoot: string,
  documentRelativePath: string
): Promise<{ unreferenced: string[]; total: number }> {
  const safeDocPath = await assertSafePath(workspaceRoot, documentRelativePath)
  const result = await scanDocumentUnreferencedImages(path.resolve(workspaceRoot), safeDocPath, false)
  return { unreferenced: result.unreferenced, total: result.total }
}

export async function findWorkspaceUnreferencedImages(
  workspaceRoot: string
): Promise<WorkspaceUnreferencedImagesSummary> {
  const safeRoot = await assertSafePath(workspaceRoot, '')
  const isFiltered = await createIndexExcludeFilter(safeRoot)
  const rootCmp = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : rootCmp + path.sep
  const withScanSlot = createScanLimiter(24)

  async function resolveSymlink(fullPath: string): Promise<string | null> {
    const real = await realpath(fullPath).catch(() => null)
    if (!real) return null
    const cmp = process.platform === 'win32' ? real.toLowerCase() : real
    if (cmp !== rootCmp && !cmp.startsWith(rootPrefix)) return null
    return real
  }

  let scannedDocuments = 0
  let totalAssets = 0
  // 未引用图片候选按文档分组暂存；反向引用剔除发生在遍历完成后，需要全量语料
  interface PendingLiveGroup {
    documentPath: string
    documentName: string
    candidates: AssetCandidate[]
    totalAssets: number
  }
  interface PendingOrphanGroup {
    assetsDirRelPosix: string   // assets/<文档名>/ 目录相对工作区根的 POSIX 路径
    documentName: string        // 目录名（原文档文件名，含扩展名）
    candidates: AssetCandidate[]
    fileCount: number
    totalBytes: number
  }
  const pendingLiveGroups: PendingLiveGroup[] = []
  const pendingOrphanGroups: PendingOrphanGroup[] = []
  const corpusPieces: string[] = []

  /** 收集存活文档正文进反向引用语料（assets 内外一视同仁；超大文档跳过） */
  async function collectCorpusEntry(fullPath: string): Promise<void> {
    const ext = path.extname(fullPath).toLowerCase()
    if (!ASSET_CASCADE_EXTENSIONS.has(ext)) return
    const fileStat = await withScanSlot(() => stat(fullPath)).catch(() => null)
    if (!fileStat?.isFile() || fileStat.size > REFERENCE_CORPUS_MAX_FILE_SIZE) return
    const content = await withScanSlot(() => fsReadFile(fullPath, 'utf-8')).catch(() => null)
    if (typeof content === 'string' && content.length) corpusPieces.push(content)
  }

  async function walkDirectory(
    currentDir: string,
    ancestors: ReadonlySet<string>
  ): Promise<void> {
    const entries = await withScanSlot(() => readdir(currentDir, { withFileTypes: true })).catch(() => null)
    if (!entries) return

    // 反向引用语料：本目录内全部文本型存活文档（含无附件目录的文档——跨文档引用正是靠它们命中）
    await Promise.all(
      entries
        .filter((e) => !e.isDirectory() && ASSET_CASCADE_EXTENSIONS.has(path.extname(e.name).toLowerCase()))
        .map(async (e) => {
          const fullPath = path.join(currentDir, e.name)
          const resolved = e.isSymbolicLink() ? await resolveSymlink(fullPath) : fullPath
          if (resolved) await collectCorpusEntry(resolved)
        })
    )

    const assetsEntry = entries.find((e) => e.name === ASSETS_DIR_NAME)
    if (assetsEntry) {
      const rawAssetsPath = path.join(currentDir, ASSETS_DIR_NAME)
      const resolvedAssetsPath = assetsEntry.isSymbolicLink()
        ? await resolveSymlink(rawAssetsPath)
        : rawAssetsPath
      if (resolvedAssetsPath) {
        const assetsStat = await withScanSlot(() => stat(resolvedAssetsPath)).catch(() => null)
        if (assetsStat?.isDirectory()) {
          const assetsSubEntries = await withScanSlot(() =>
            readdir(resolvedAssetsPath, { withFileTypes: true })
          ).catch(() => null)
          if (assetsSubEntries?.length) {
            const assetDocDirNames = new Set(
              assetsSubEntries.filter((e) => e.isDirectory()).map((e) => e.name)
            )
            const mdCandidates = entries.filter(
              (e) =>
                !e.isDirectory() &&
                ASSET_CASCADE_EXTENSIONS.has(path.extname(e.name).toLowerCase()) &&
                assetDocDirNames.has(e.name)
            )
            const mdCandidateNames = new Set(mdCandidates.map((e) => e.name))
            await Promise.all(
              mdCandidates.map(async (mdEntry) => {
                const fullDocPath = path.join(currentDir, mdEntry.name)
                const relDocPosix = toPosixRelativePath(safeRoot, fullDocPath)
                if (isFiltered(relDocPosix, mdEntry.name, false)) return
                const resolvedDocPath = mdEntry.isSymbolicLink()
                  ? await resolveSymlink(fullDocPath)
                  : fullDocPath
                if (!resolvedDocPath) return
                const docStat = await withScanSlot(() => stat(resolvedDocPath)).catch(() => null)
                if (!docStat?.isFile()) return

                const res = await scanDocumentUnreferencedImages(
                  safeRoot,
                  resolvedDocPath,
                  true,
                  withScanSlot
                )
                if (res.total > 0) {
                  scannedDocuments += 1
                  totalAssets += res.total
                }
                if (res.candidates.length > 0) {
                  pendingLiveGroups.push({
                    documentPath: toPosixRelativePath(safeRoot, resolvedDocPath),
                    documentName: mdEntry.name,
                    candidates: res.candidates,
                    totalAssets: res.total
                  })
                }
              })
            )

            // 孤儿附件目录：目录名以文档扩展名结尾（应用只会用这种命名），
            // 且同级不存在对应文档（被 gitignore 的文档仍算存活，靠 stat 直接判断）。
            await Promise.all(
              assetsSubEntries
                .filter((sub) => {
                  if (!sub.isDirectory()) return false
                  if (!ASSET_CASCADE_EXTENSIONS.has(path.extname(sub.name).toLowerCase())) return false
                  return !mdCandidateNames.has(sub.name)
                })
                .map(async (sub) => {
                  const orphanDir = path.join(resolvedAssetsPath, sub.name)
                  const docFullPath = path.join(currentDir, sub.name)
                  const docExists = await withScanSlot(() => stat(docFullPath))
                    .then((s) => s.isFile())
                    .catch(() => false)
                  if (docExists) return
                  const orphanCandidates: AssetCandidate[] = []
                  const docBaseName = sub.name
                  const collect = async (dir: string, depth: number, relInside: string): Promise<void> => {
                    if (depth > 4) return
                    const inner = await withScanSlot(() => readdir(dir, { withFileTypes: true })).catch(() => null)
                    if (!inner) return
                    for (const entry of inner) {
                      const fullPath = path.join(dir, entry.name)
                      const insideRel = relInside ? `${relInside}/${entry.name}` : entry.name
                      if (entry.isSymbolicLink()) continue
                      if (entry.isDirectory()) {
                        await collect(fullPath, depth + 1, insideRel)
                        continue
                      }
                      if (!entry.isFile()) continue
                      const fileStat = await withScanSlot(() => stat(fullPath)).catch(() => null)
                      orphanCandidates.push({
                        relPosix: toPosixRelativePath(safeRoot, fullPath),
                        bytes: fileStat?.isFile() ? fileStat.size : 0,
                        refKeys: assetRefKeys(docBaseName, insideRel)
                      })
                    }
                  }
                  await collect(orphanDir, 0, '')
                  if (!orphanCandidates.length) return
                  totalAssets += orphanCandidates.length
                  const dirRelPosix = toPosixRelativePath(safeRoot, orphanDir)
                  pendingOrphanGroups.push({
                    assetsDirRelPosix: dirRelPosix,
                    documentName: sub.name,
                    candidates: orphanCandidates,
                    fileCount: orphanCandidates.length,
                    totalBytes: orphanCandidates.reduce((sum, c) => sum + c.bytes, 0)
                  })
                })
            )
          }
        }
      }
    }

    await Promise.all(
      entries.map(async (entry) => {
        if (entry.name === ASSETS_DIR_NAME) return
        if (!entry.isDirectory() && !entry.isSymbolicLink()) return
        const fullEntryPath = path.join(currentDir, entry.name)
        const relPosix = toPosixRelativePath(safeRoot, fullEntryPath)
        if (isFiltered(relPosix, entry.name, entry.isDirectory())) return

        const entryPath = entry.isSymbolicLink()
          ? await resolveSymlink(fullEntryPath)
          : fullEntryPath
        if (!entryPath) return
        const entryStat = await withScanSlot(() => stat(entryPath)).catch(() => null)
        if (!entryStat?.isDirectory()) return

        const resolvedRelPosix = toPosixRelativePath(safeRoot, entryPath)
        if (entry.isSymbolicLink() && isFiltered(resolvedRelPosix, entry.name, true)) return

        const dirKey = process.platform === 'win32' ? entryPath.toLowerCase() : entryPath
        if (entry.isSymbolicLink() && ancestors.has(dirKey)) return
        const nextAncestors = new Set(ancestors)
        nextAncestors.add(dirKey)
        await walkDirectory(entryPath, nextAncestors)
      })
    )
  }

  const rootKey = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  await walkDirectory(safeRoot, new Set([rootKey]))

  // 反向引用剔除：候选文件若仍被任一存活文档引用（跨文档引用是正式功能——
  // 文件树拖拽图片入编辑器即原地引用），一律移出清理候选，只计入 skippedReferenced。
  const corpus = corpusPieces.join('\n')
  let skippedReferenced = 0
  let totalUnreferenced = 0
  let totalBytes = 0
  const groups: UnreferencedImageGroup[] = []

  for (const pending of pendingLiveGroups) {
    const survivors: AssetCandidate[] = []
    let bytes = 0
    for (const candidate of pending.candidates) {
      if (isReferencedInCorpus(corpus, candidate)) {
        skippedReferenced += 1
        continue
      }
      survivors.push(candidate)
      bytes += candidate.bytes
    }
    if (!survivors.length) continue
    totalUnreferenced += survivors.length
    totalBytes += bytes
    groups.push({
      documentPath: pending.documentPath,
      documentName: pending.documentName,
      unreferenced: survivors.map((c) => c.relPosix),
      totalAssets: pending.totalAssets,
      totalBytes: bytes
    })
  }

  for (const pending of pendingOrphanGroups) {
    const survivors: AssetCandidate[] = []
    let referencedCount = 0
    for (const candidate of pending.candidates) {
      if (isReferencedInCorpus(corpus, candidate)) {
        skippedReferenced += 1
        referencedCount += 1
        continue
      }
      survivors.push(candidate)
    }
    if (!survivors.length) continue
    // 目录内仍有被引用文件时不能整目录回收（会把被引用的文件一起带走），
    // 退化为逐文件清理；目录完全未被引用时才以目录为目标一次回收。
    const wholeDirectory = referencedCount === 0
    const targets = wholeDirectory ? [pending.assetsDirRelPosix] : survivors.map((c) => c.relPosix)
    const bytes = wholeDirectory ? pending.totalBytes : survivors.reduce((sum, c) => sum + c.bytes, 0)
    totalUnreferenced += survivors.length
    totalBytes += bytes
    groups.push({
      documentPath: pending.assetsDirRelPosix,
      documentName: pending.documentName,
      unreferenced: targets,
      totalAssets: pending.fileCount,
      totalBytes: bytes,
      orphanedDocument: true,
      orphanFileCount: survivors.length
    })
  }

  groups.sort(
    (a, b) =>
      b.unreferenced.length - a.unreferenced.length ||
      b.totalBytes - a.totalBytes ||
      NAME_COLLATOR.compare(a.documentPath, b.documentPath)
  )

  return {
    scannedDocuments,
    totalAssets,
    totalUnreferenced,
    totalBytes,
    groups,
    skippedReferenced
  }
}

export async function deleteNodes(
  workspaceRoot: string,
  relativePaths: string[]
): Promise<{ deleted: string[]; failed: { path: string; error: string }[] }> {
  const deleted: string[] = []
  const failed: { path: string; error: string }[] = []
  if (!relativePaths.length) return { deleted, failed }
  // 父目录已选中时子项必然一并回收，去掉冗余目标避免重复调用 Shell
  const targets = relativePaths.filter(
    (relPath, index) => !relativePaths.some(
      (other, otherIndex) => otherIndex !== index && relPath.startsWith(`${other}/`)
    )
  )

  // 每个条目都要走一次 Shell 回收站调用，串行时几十项会明显拖长；
  // 并发上限取 6，避免同时打开过多 Shell 句柄拖慢整机。
  const DELETE_CONCURRENCY = 6
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < targets.length) {
      const relPath = targets[cursor++]
      try {
        // 逐个续期，避免长批量删除期间 watcher 把自写事件当成外部改动广播
        markWorkspaceSelfWrite(workspaceRoot)
        await deleteNode(workspaceRoot, relPath)
        deleted.push(relPath)
      } catch (err) {
        failed.push({ path: relPath, error: err instanceof Error ? err.message : String(err) })
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(DELETE_CONCURRENCY, targets.length) }, () => worker())
  )
  return { deleted, failed }
}

/**
 * 将外部文件/文件夹复制进工作区（VSCode 风格的拖入 / 粘贴导入）
 * - 递归复制目录；重名自动追加 `-1`/`-2` 后缀，不覆盖既有节点
 * - 跳过应用内部目录与常见依赖/缓存目录；目标侧沿用 assertSafePath 校验
 * - 源路径在工作区内部时视为整目录复制（等价复制粘贴），不执行移动语义
 * 返回导入后的相对路径列表与逐项失败原因
 */
export async function importExternalPaths(
  workspaceRoot: string,
  targetDirRelative: string,
  sourceAbsolutePaths: string[]
): Promise<{ imported: string[]; failed: { path: string; error: string }[]; pairs: Array<{ source: string; target: string }> }> {
  if (targetDirRelative && isDefaultWorkbenchFolderPath(targetDirRelative)) {
    throw new Error('默认文件夹受管，不能导入内容')
  }
  const safeTargetDir = await assertSafePath(workspaceRoot, targetDirRelative)
  const normalizedRoot = path.resolve(workspaceRoot)
  // 复制是逐文件展开的批量写入，整段窗口抑制回声；
  // 复制过程可能较长，在每次 cp 前续期，保证覆盖到最后一笔
  markWorkspaceSelfWrite(workspaceRoot)
  const imported: string[] = []
  const failed: { path: string; error: string }[] = []
  // 工作区内源文件的「源相对路径 → 目标相对路径」配对，供导图绑定克隆使用。
  const pairs: Array<{ source: string; target: string }> = []

  const resolveFreeName = (baseName: string): Promise<string> => allocateFreeName(safeTargetDir, baseName)

  const copyFilter = (src: string): boolean => !isBlockedImportName(path.basename(src))

  // 临界区锁：按目标目录串行化"查空名→cp 落盘"，防止并发粘贴互相覆盖同名副本
  const release = await lockCopyTarget(safeTargetDir)
  try {
    for (const sourcePath of sourceAbsolutePaths) {
      try {
        if (!sourcePath || typeof sourcePath !== 'string' || hasControlCharacters(sourcePath)) {
          failed.push({ path: String(sourcePath), error: '非法的源路径' })
          continue
        }
        const resolvedSrc = path.resolve(sourcePath)
        const srcStat = await stat(resolvedSrc)
        const srcBase = path.basename(resolvedSrc)
        if (isBlockedImportName(srcBase)) {
          failed.push({ path: sourcePath, error: '已忽略的系统目录/文件' })
          continue
        }
        // 源在工作区内部且目标即其当前父目录 → 等价"原地粘贴"，允许复制为 -1 副本
        // 若源是目录且目标位于其内部 → 禁止（防自我包含）
        if (
          srcStat.isDirectory() &&
          (safeTargetDir === resolvedSrc || safeTargetDir.startsWith(resolvedSrc + path.sep))
        ) {
          failed.push({ path: sourcePath, error: '不能将文件夹复制到其自身内部' })
          continue
        }

        const freeName = await resolveFreeName(srcBase)
        const destPath = path.join(safeTargetDir, freeName)
        markWorkspaceSelfWrite(workspaceRoot)
        await cp(resolvedSrc, destPath, { recursive: true, filter: copyFilter })
        const targetRelative = toPosixRelativePath(normalizedRoot, destPath)
        imported.push(targetRelative)
        const sourceRelative = path.relative(normalizedRoot, resolvedSrc)
        if (!sourceRelative.startsWith('..') && !path.isAbsolute(sourceRelative)) {
          pairs.push({ source: toPosixRelativePath(normalizedRoot, resolvedSrc), target: targetRelative })
        }
      } catch (err) {
        failed.push({ path: sourcePath, error: err instanceof Error ? err.message : String(err) })
      }
    }
  } finally {
    release()
  }

  return { imported, failed, pairs }
}

/**
 * 把一个节点从源工作区移动到另一个工作区根目录（跨工作区移动）。
 * - 目标根不存在或不可写时直接失败，不产生半成品
 * - 同盘优先 rename，跨盘/rename 不可用时退回 cp + rm
 * - 重名自动追加 `-1`/`-2` 后缀，不覆盖目标工作区既有节点
 * - 附带 `assets/<文档名>/` 附件目录一起搬走，避免图片失效
 * 返回落盘后的目标相对路径与是否真正移动成功
 */
export async function moveNodeAcrossWorkspaces(
  sourceWorkspaceRoot: string,
  targetWorkspaceRoot: string,
  relativePath: string
): Promise<{ targetRelativePath: string }> {
  const sourceRoot = path.resolve(sourceWorkspaceRoot)
  const targetRoot = path.resolve(targetWorkspaceRoot)
  if (!sourceWorkspaceRoot || !targetWorkspaceRoot || !relativePath) {
    throw new Error('跨工作区移动参数无效')
  }
  if (isDefaultWorkbenchFolderPath(relativePath)) {
    throw new Error('默认文件夹受管，不能移动')
  }
  if (normalizeWatchKey(sourceRoot) === normalizeWatchKey(targetRoot)) {
    throw new Error('目标工作区与当前工作区相同')
  }
  // 两个工作区互为父子目录时，移动会落进源工作区内部或反之，直接拒绝。
  const isInside = (child: string, parent: string): boolean => {
    const sep = path.sep
    const parentKey = normalizeWatchKey(parent.endsWith(sep) ? parent : parent + sep)
    return normalizeWatchKey(child.endsWith(sep) ? child : child + sep).startsWith(parentKey)
  }
  if (isInside(sourceRoot, targetRoot) || isInside(targetRoot, sourceRoot)) {
    throw new Error('两个工作区目录互相包含，无法跨工作区移动')
  }
  const targetInfo = await stat(targetRoot).catch(() => null)
  if (!targetInfo?.isDirectory()) throw new Error('目标工作区不存在')
  if (!(await directoryWritable(targetRoot))) throw new Error('目标工作区不可写')

  const safeSource = await assertSafePath(sourceRoot, relativePath)
  const sourceInfo = await stat(safeSource)
  if (sourceInfo.isDirectory()) {
    throw new Error('暂不支持跨工作区移动文件夹')
  }
  const sourceName = path.basename(safeSource)
  if (isBlockedImportName(sourceName)) {
    throw new Error('已忽略的系统目录/文件')
  }

  markWorkspaceSelfWrite(sourceRoot)
  markWorkspaceSelfWrite(targetRoot)

  const release = await lockCopyTarget(targetRoot)
  let destPath: string
  let destName: string
  try {
    destName = await allocateFreeName(targetRoot, sourceName)
    destPath = path.join(targetRoot, destName)
    await movePath(safeSource, destPath)
  } finally {
    release()
  }

  // 文档附件目录：与 renameNode 的联动一致，搬 assets/<文档名>/。
  if (ASSET_CASCADE_EXTENSIONS.has(path.extname(safeSource).toLowerCase())) {
    const assetsName = path.basename(safeSource)
    const sourceAssets = path.join(path.dirname(safeSource), ASSETS_DIR_NAME, assetsName)
    const targetAssets = path.join(targetRoot, ASSETS_DIR_NAME, destName)
    const assetsInfo = await stat(sourceAssets).catch(() => null)
    if (assetsInfo?.isDirectory() && !(await stat(targetAssets).catch(() => null))) {
      try {
        await mkdir(path.dirname(targetAssets), { recursive: true })
        await movePath(sourceAssets, targetAssets)
      } catch (error) {
        console.warn('[Workbench] 跨工作区附件目录迁移失败:', sourceAssets, '->', targetAssets, error)
      }
    }
  }

  // 目标已有同名文件时名字会加 `-n` 后缀，正文里的 assets 引用要跟着改，否则图片失效。
  // HTML 等文本格式同样引用同目录 assets/，不限于 Markdown。
  if (destName !== sourceName && isTextAssetReference(destPath)) {
    try {
      const content = await fsReadFile(destPath, 'utf-8')
      const nextContent = content
        .split(`assets/${sourceName}/`).join(`assets/${destName}/`)
        .split(encodeURI(`assets/${sourceName}/`)).join(encodeURI(`assets/${destName}/`))
      if (nextContent !== content) await fsWriteFile(destPath, nextContent, 'utf-8')
    } catch (error) {
      console.warn('[Workbench] 跨工作区文档附件引用改写失败:', destPath, error)
    }
  }

  return { targetRelativePath: destName }
}

function isTextAssetReference(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase()
  return MARKDOWN_EXTENSIONS.has(ext) || TEXT_EXTENSIONS.has(ext) || ['.html', '.htm'].includes(ext)
}

export async function allocateFreeName(targetDir: string, baseName: string): Promise<string> {
  const ext = path.extname(baseName)
  const stem = ext ? baseName.slice(0, -ext.length) : baseName
  let candidate = baseName
  let counter = 1
  for (;;) {
    const exists = await stat(path.join(targetDir, candidate)).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false
        throw error
      }
    )
    if (!exists) return candidate
    candidate = `${stem}-${counter}${ext}`
    counter++
  }
}

/**
 * 移动单个路径：同盘 rename 最快；跨盘 rename 会抛 EXDEV，退回复制后删除。
 * 复制先落临时名再改名，避免中途失败在目标侧留下半个文件。
 */
async function movePath(sourcePath: string, targetPath: string): Promise<void> {
  try {
    await rename(sourcePath, targetPath)
    return
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EXDEV') throw error
  }
  const temporary = `${targetPath}.${randomUUID()}.moving`
  try {
    // 移动语义必须内容完整：不带 isBlockedImportName 排除过滤（那是导入/复制的规则），
    // 否则 .git/node_modules 等被跳过而源被整体删除，数据直接丢失
    await cp(sourcePath, temporary, { recursive: true })
    await rename(temporary, targetPath)
  } finally {
    await rm(temporary, { recursive: true, force: true }).catch(() => undefined)
  }
  // 跨盘复制成功后源文件仍可能被占用；删不掉就回滚目标副本，避免同一文件在两处各留一份。
  try {
    await rm(sourcePath, { recursive: true, force: true })
  } catch (error) {
    await rm(targetPath, { recursive: true, force: true }).catch(() => undefined)
    throw new Error(
      `源文件无法删除（可能被其他程序占用），已取消移动：${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/**
 * 将文件或目录安全移入系统回收站 (Trash)
 * 联动：删除 .md 文档时，连带回收其 assets/<文件名>/ 附件目录，避免孤儿目录
 */
export async function deleteNode(workspaceRoot: string, relativePath: string): Promise<void> {
  if (isMultideckProtectedPath(relativePath)) {
    throw new Error('项目数据目录受管，不能删除')
  }
  const safePath = await assertSafePath(workspaceRoot, relativePath)

  let info
  try {
    info = await stat(safePath)
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return
    }
    throw err
  }

  // `.multideck` 下除内部状态外都是用户自己的数据，允许整目录回收，
  // 不受“默认目录需为空才可删”的限制。
  const emptyOnlyDefaultFolder = isDefaultWorkbenchFolderPath(relativePath) && !isMultideckPath(relativePath)
  if (emptyOnlyDefaultFolder && info.isDirectory() && !(await isDirectoryEmpty(safePath))) {
    throw new Error('默认文件夹仅在为空时可删除')
  }

  markWorkspaceSelfWrite(workspaceRoot)
  await shell.trashItem(safePath)

  if (ASSET_CASCADE_EXTENSIONS.has(path.extname(safePath).toLowerCase())) {
    const assetsDir = path.join(
      path.dirname(safePath),
      ASSETS_DIR_NAME,
      path.basename(safePath)
    )
    try {
      await stat(assetsDir)
      await shell.trashItem(assetsDir)
    } catch {
      // 附件目录不存在或已被回收，静默忽略
    }
  }
}

// ---------------------------------------------------------------------------
// 字节级文件操作（脚本运行拦截链的副本读写/清扫）
//
// 与文本 readFile/writeFile 的区别：不做编码解码（GBK 批处理等保真往返）、
// 不连带导图指纹刷新与批注生命周期——服务目标是编排层自管的衍生工件，
// 安全边界与文本写入一致（工作区内 assertSafePath 校验）。
// ---------------------------------------------------------------------------

/** 字节读取上限：脚本文件不会接近此量级，防御超大文件占内存 */
const RAW_BYTES_MAX_BYTES = 4 * 1024 * 1024

/** 读取文件原始字节（工作区内），无编码转换；超限/目录报错 */
export async function readRawFileBytes(
  workspaceRoot: string,
  relativePath: string
): Promise<{ bytes: Uint8Array; size: number; mtime: number }> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const fileStat = await stat(safePath)
  if (fileStat.isDirectory()) {
    throw new Error('目标是目录，无法作为文件读取')
  }
  if (fileStat.size > RAW_BYTES_MAX_BYTES) {
    throw new Error('文件超过 4MB 字节读取上限')
  }
  const buffer = await fsReadFile(safePath)
  return {
    bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.length),
    size: fileStat.size,
    mtime: fileStat.mtimeMs
  }
}

/** 写入原始字节（工作区内）：临时文件 + rename 原子替换，二进制直写不做编码处理 */
export async function writeRawFileBytes(
  workspaceRoot: string,
  relativePath: string,
  bytes: Uint8Array
): Promise<void> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  if (!ArrayBuffer.isView(bytes) || bytes.byteLength === 0) {
    throw new Error('写入内容无效')
  }
  if (bytes.byteLength > RAW_BYTES_MAX_BYTES) {
    throw new Error('写入内容超过 4MB 上限')
  }
  markWorkspaceSelfWrite(workspaceRoot)
  const parentDir = path.dirname(safePath)
  await mkdir(parentDir, { recursive: true })
  const tempFile = path.join(parentDir, `.${path.basename(safePath)}.${randomUUID()}.tmp`)
  try {
    await fsWriteFile(tempFile, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    await rename(tempFile, safePath)
  } catch (err) {
    try {
      await fsWriteFile(safePath, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    } catch {
      throw err
    }
  }
}

/** 强制删除单个文件（不进回收站、不递归目录）：编排层衍生工件清扫专用 */
export async function deleteRawFile(
  workspaceRoot: string,
  relativePath: string
): Promise<boolean> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const fileStat = await stat(safePath).catch(() => null)
  if (!fileStat) return false
  if (fileStat.isDirectory()) {
    throw new Error('目标是目录，拒绝强制删除')
  }
  markWorkspaceSelfWrite(workspaceRoot)
  await rm(safePath, { force: true })
  return true
}

/** 读取目录下的条目名清单（不递归）；目录不存在返回空数组 */
export async function listDirectoryEntryNames(
  workspaceRoot: string,
  relativePath: string
): Promise<string[]> {
  try {
    const safePath = await assertSafePath(workspaceRoot, relativePath)
    const entries = await readdir(safePath)
    return entries
  } catch {
    return []
  }
}

/**
 * 将图片数据（base64 PNG/JPEG 等）写入工作区 assets 目录
 * - 渲染层传入 dataUrl / base64 字符串，或 sourceUrl（http(s) 远程图片，主进程代为拉取）
 * - 自动按文档相对路径归档到 文档同级/assets/<文档名>/ 下
 * - 返回可插入 Markdown 的相对路径与缩略图 dataUrl（用于编辑器内预览）
 */
export async function saveImage(
  workspaceRoot: string,
  documentRelativePath: string,
  payload: { dataUrl?: string; base64?: string; sourceUrl?: string; fileName?: string }
): Promise<{ relativePath: string; thumbnailDataUrl: string }> {
  const safeDocPath = await assertSafePath(workspaceRoot, documentRelativePath)
  const docDir = path.dirname(safeDocPath)
  const docBaseName = path.basename(safeDocPath)
  const assetsDir = path.join(docDir, ASSETS_DIR_NAME, docBaseName)
  markWorkspaceSelfWrite(workspaceRoot)
  await mkdir(assetsDir, { recursive: true })

  let buffer: Buffer
  let ext = '.png'
  let sourceUrlName = ''
  if (payload.sourceUrl) {
    let parsed: URL
    try {
      parsed = new URL(payload.sourceUrl)
    } catch {
      throw new Error('非法的图片地址')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('仅支持 http(s) 图片地址')
    let response: Response
    try {
      response = await fetch(payload.sourceUrl, { signal: AbortSignal.timeout(30_000) })
    } catch {
      throw new Error('图片下载失败，请检查网络')
    }
    if (!response.ok) throw new Error(`图片下载失败: ${response.status}`)
    buffer = Buffer.from(await response.arrayBuffer())
    const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
    const mimeSubtype = contentType.startsWith('image/') ? contentType.slice('image/'.length) : ''
    const mimeToExt: Record<string, string> = {
      'png': '.png', 'jpeg': '.jpg', 'jpg': '.jpg', 'gif': '.gif',
      'webp': '.webp', 'svg+xml': '.svg', 'x-icon': '.ico', 'bmp': '.bmp',
      'avif': '.avif', 'tiff': '.tiff', 'tif': '.tif'
    }
    let base = ''
    try {
      base = decodeURIComponent(path.posix.basename(parsed.pathname) || '')
    } catch {
      base = path.posix.basename(parsed.pathname) || ''
    }
    const baseExt = path.extname(base).toLowerCase()
    ext = mimeToExt[mimeSubtype] || (/^\.(png|jpe?g|gif|webp|svg|bmp|avif|ico|tiff?)$/.test(baseExt) ? baseExt : '.png')
    sourceUrlName = base.replace(/\.[a-z0-9]+$/i, '')
  } else if (payload.dataUrl) {
    const m = payload.dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/)
    if (!m) throw new Error('非法的图片 dataUrl')
    const mime = m[1].toLowerCase()
    buffer = Buffer.from(m[2], 'base64')
    const mimeToExt: Record<string, string> = {
      'png': '.png', 'jpeg': '.jpg', 'jpg': '.jpg', 'gif': '.gif',
      'webp': '.webp', 'svg+xml': '.svg', 'x-icon': '.ico', 'bmp': '.bmp',
      'avif': '.avif', 'tiff': '.tiff', 'tif': '.tif'
    }
    ext = mimeToExt[mime] || '.png'
  } else if (payload.base64) {
    buffer = Buffer.from(payload.base64, 'base64')
  } else {
    throw new Error('缺少图片数据')
  }
  if (!buffer.length) throw new Error('图片数据为空')
  if (buffer.length > 50 * 1024 * 1024) throw new Error('图片超过 50MB 上限')

  const rawName = payload.fileName?.trim() || sourceUrlName
  const isGenericPasteName = !rawName || /^(image|pasted|clipboard|unnamed)(\.|$)/i.test(rawName)
  const baseName = isGenericPasteName
    ? formatPastedImageName()
    : path.basename(rawName, path.extname(rawName)).replace(/[<>:"/\\|?*]/g, '') || 'image'
  let fileName = `${baseName}${ext}`
  let targetPath = path.join(assetsDir, fileName)
  let counter = 1
  for (;;) {
    try {
      await stat(targetPath)
      fileName = `${baseName}-${counter}${ext}`
      targetPath = path.join(assetsDir, fileName)
      counter++
    } catch {
      break
    }
  }

  await fsWriteFile(targetPath, buffer)

  let thumbnailDataUrl = ''
  try {
    const img = nativeImage.createFromBuffer(buffer)
    if (!img.isEmpty()) {
      const size = img.getSize()
      const maxW = 800
      if (size.width > maxW) {
        const resized = img.resize({ width: maxW, quality: 'good' })
        thumbnailDataUrl = `data:image/png;base64,${resized.toPNG().toString('base64')}`
      } else {
        thumbnailDataUrl = `data:image/png;base64,${img.toPNG().toString('base64')}`
      }
    }
  } catch {
    // 缩略图失败不阻断，编辑器可退化为按路径占位
  }

  const relPosix = toPosixRelativePath(docDir, targetPath)
  return { relativePath: relPosix, thumbnailDataUrl }
}

export async function importImageFile(
  workspaceRoot: string,
  documentRelativePath: string,
  sourceAbsolutePath: string
): Promise<{ relativePath: string; thumbnailDataUrl: string }> {
  const safeDocPath = await assertSafePath(workspaceRoot, documentRelativePath)
  const docDir = path.dirname(safeDocPath)
  const docBaseName = path.basename(safeDocPath)
  const assetsDir = path.join(docDir, ASSETS_DIR_NAME, docBaseName)
  markWorkspaceSelfWrite(workspaceRoot)
  await mkdir(assetsDir, { recursive: true })

  const srcStat = await stat(sourceAbsolutePath)
  if (!srcStat.isFile()) throw new Error('源目标不是文件')
  if (srcStat.size > 50 * 1024 * 1024) throw new Error('图片超过 50MB 上限')

  const srcExt = path.extname(sourceAbsolutePath).toLowerCase()
  const baseName = path.basename(sourceAbsolutePath, srcExt).replace(/[<>:"/\\|?*]/g, '') || 'image'
  let fileName = `${baseName}${srcExt || '.png'}`
  let targetPath = path.join(assetsDir, fileName)
  let counter = 1
  for (;;) {
    try {
      await stat(targetPath)
      fileName = `${baseName}-${counter}${srcExt || '.png'}`
      targetPath = path.join(assetsDir, fileName)
      counter++
    } catch {
      break
    }
  }

  const buffer = await fsReadFile(sourceAbsolutePath)
  await fsWriteFile(targetPath, buffer)

  let thumbnailDataUrl = ''
  try {
    const img = nativeImage.createFromBuffer(buffer)
    if (!img.isEmpty()) {
      const size = img.getSize()
      const maxW = 800
      if (size.width > maxW) {
        const resized = img.resize({ width: maxW, quality: 'good' })
        thumbnailDataUrl = `data:image/png;base64,${resized.toPNG().toString('base64')}`
      } else {
        thumbnailDataUrl = `data:image/png;base64,${img.toPNG().toString('base64')}`
      }
    }
  } catch {
    // 静默失败
  }

  const relPosix = toPosixRelativePath(docDir, targetPath)
  return { relativePath: relPosix, thumbnailDataUrl }
}

export async function revealFile(workspaceRoot: string, relativePath: string): Promise<void> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  shell.showItemInFolder(safePath)
}

export async function openFileInSystem(workspaceRoot: string, relativePath: string): Promise<void> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const err = await shell.openPath(safePath)
  if (err) {
    throw new Error(err)
  }
}

interface WorkspaceTagCacheEntry {
  fileTagsByPath: Map<string, Set<string>>
  tagCounts: Map<string, number>
}

const workspaceTagCache = new Map<string, WorkspaceTagCacheEntry>()
const searchGenerations = new Map<string, number>()

function clearWorkspaceTagCache(workspaceRoot: string): void {
  if (!workspaceRoot) return
  workspaceTagCache.delete(normalizeWatchKey(workspaceRoot))
}

function extractMarkdownTagSet(fileContent: string): Set<string> {
  const fileTags = new Set<string>()
  const fm = extractFrontmatterTags(fileContent)
  for (const t of fm.tags) {
    fileTags.add(t)
  }
  const inlines = extractInlineTags(fileContent)
  for (const item of inlines) {
    fileTags.add(item.tag)
  }
  return fileTags
}

function sortWorkspaceTags(tagCounts: Map<string, number>): WorkspaceTagInfo[] {
  const result: WorkspaceTagInfo[] = []
  for (const [tag, count] of tagCounts.entries()) {
    if (count > 0) result.push({ tag, count })
  }
  result.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
  return result
}

export async function getWorkspaceTags(workspaceRoot: string): Promise<WorkspaceTagInfo[]> {
  const safeRoot = await assertSafePath(workspaceRoot, '')
  const isFiltered = await createIndexExcludeFilter(safeRoot)
  const rootCmp = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : rootCmp + path.sep
  const withScanSlot = createScanLimiter(16)
  const fileTagsByPath = new Map<string, Set<string>>()
  const tagCounts = new Map<string, number>()
  const startTime = Date.now()
  const MAX_SCAN_TIME_MS = 3000

  async function resolveSymlink(fullPath: string): Promise<string | null> {
    const real = await realpath(fullPath).catch(() => null)
    if (!real) return null
    const cmp = process.platform === 'win32' ? real.toLowerCase() : real
    if (cmp !== rootCmp && !cmp.startsWith(rootPrefix)) return null
    return real
  }

  async function scanDir(currentDir: string, ancestors: ReadonlySet<string>): Promise<void> {
    if (Date.now() - startTime > MAX_SCAN_TIME_MS) return
    const entries = await withScanSlot(
      () => readdir(currentDir, { withFileTypes: true })
    ).catch(() => null)
    if (!entries) return

    await Promise.all(entries.map(async (entry) => {
      if (Date.now() - startTime > MAX_SCAN_TIME_MS) return
      const fullEntryPath = path.join(currentDir, entry.name)
      if (isFiltered(toPosixRelativePath(safeRoot, fullEntryPath), entry.name, entry.isDirectory())) return

      try {
        const entryPath = entry.isSymbolicLink()
          ? await resolveSymlink(fullEntryPath)
          : fullEntryPath
        if (!entryPath) return
        const relPosix = toPosixRelativePath(safeRoot, entryPath)
        const entryStat = await withScanSlot(() => stat(entryPath))
        const isDirectory = entryStat.isDirectory()
        if (entry.isSymbolicLink() && isFiltered(relPosix, entry.name, isDirectory)) return

        if (isDirectory) {
          const dirKey = process.platform === 'win32' ? entryPath.toLowerCase() : entryPath
          if (entry.isSymbolicLink() && ancestors.has(dirKey)) return
          const nextAncestors = new Set(ancestors)
          nextAncestors.add(dirKey)
          await scanDir(entryPath, nextAncestors)
        } else {
          const ext = path.extname(entry.name).toLowerCase()
          if (!MARKDOWN_EXTENSIONS.has(ext) || entryStat.size > MAX_SEARCH_FILE_SIZE) {
            return
          }
          if (Date.now() - startTime > MAX_SCAN_TIME_MS) return

          const fileContent = await withScanSlot(() => fsReadFile(entryPath, 'utf-8'))
          const fileTags = extractMarkdownTagSet(fileContent)
          if (fileTags.size > 0) {
            fileTagsByPath.set(relPosix, fileTags)
            for (const tag of fileTags) {
              tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1)
            }
          }
        }
      } catch {
        // 忽略无法访问或失效条目
      }
    }))
  }

  await scanDir(safeRoot, new Set([rootCmp]))
  workspaceTagCache.set(normalizeWatchKey(workspaceRoot), { fileTagsByPath, tagCounts })
  return sortWorkspaceTags(tagCounts)
}

export async function extractFileTags(
  workspaceRoot: string,
  relativePath: string,
  content?: string
): Promise<WorkspaceTagInfo[]> {
  const wsKey = normalizeWatchKey(workspaceRoot)
  const cache = workspaceTagCache.get(wsKey)
  if (!cache) {
    return getWorkspaceTags(workspaceRoot)
  }

  const normalizedRel = relativePath.split('\\').join('/').replace(/^\/+/, '')
  let fileContent: string
  if (typeof content === 'string') {
    fileContent = content
  } else {
    const safePath = await assertSafePath(workspaceRoot, normalizedRel)
    const info = await stat(safePath)
    if (!info.isFile() || info.size > MAX_SEARCH_FILE_SIZE) {
      return sortWorkspaceTags(cache.tagCounts)
    }
    fileContent = await fsReadFile(safePath, 'utf-8')
  }

  const nextTags = extractMarkdownTagSet(fileContent)
  const prevTags = cache.fileTagsByPath.get(normalizedRel)
  if (prevTags) {
    for (const tag of prevTags) {
      if (!nextTags.has(tag)) {
        const nextCount = (cache.tagCounts.get(tag) || 0) - 1
        if (nextCount > 0) cache.tagCounts.set(tag, nextCount)
        else cache.tagCounts.delete(tag)
      }
    }
  }
  for (const tag of nextTags) {
    if (!prevTags || !prevTags.has(tag)) {
      cache.tagCounts.set(tag, (cache.tagCounts.get(tag) || 0) + 1)
    }
  }
  if (nextTags.size > 0) {
    cache.fileTagsByPath.set(normalizedRel, nextTags)
  } else {
    cache.fileTagsByPath.delete(normalizedRel)
  }

  return sortWorkspaceTags(cache.tagCounts)
}

/**
 * 工作区双链快照缓存：每个 Markdown 文件抽取出的 [[target]] 原始目标串。
 * 解析成具体路径由渲染层用文件树按统一的最短路径语义完成，主进程只存原始串。
 * 自身写盘走 extractFileLinks 增量更新；其余写盘路径（导图后台生成、外部编辑器、
 * 重命名/删除）由 watcher 事件驱动的逐路径索引覆盖。
 * 扫描与逐路径索引经按工作区的串行队列执行，否则首扫进行中到达的事件会被丢弃，
 * 被改文件会以旧内容进缓存且之后无事件修复。
 */
const workspaceLinkCache = new Map<string, Map<string, string[]>>()
const workspaceLinkScanChains = new Map<string, Promise<void>>()

function enqueueWorkspaceLinkScan<T>(workspaceRoot: string, job: () => Promise<T>): Promise<T> {
  const key = normalizeWatchKey(workspaceRoot)
  const previous = workspaceLinkScanChains.get(key) ?? Promise.resolve()
  const run = previous.then(job, job)
  workspaceLinkScanChains.set(
    key,
    run.then(
      () => undefined,
      () => undefined
    )
  )
  return run
}

function clearWorkspaceLinkCache(workspaceRoot: string): void {
  if (!workspaceRoot) return
  workspaceLinkCache.delete(normalizeWatchKey(workspaceRoot))
}

/**
 * watcher 事件驱动的双链快照增量索引：
 * - Markdown 文件事件：按路径重读重抽（已删除/不可读则移除条目）；
 * - 其他文件事件：确实是文件的跳过；不存在或是目录时视为目录级改动
 *   （Windows 上目录重命名不保证子文件事件逐个到达），整表作废退化为全量重扫。
 * - gitignore 过滤目录内的 Markdown 不入索引，否则会产生文件树无法解析的幻影反链；
 *   目录级整表作废无此问题（全量重扫自带过滤口径）。
 * 缓存尚未建立时不动：首次读取本来就是全量扫描。
 */
async function updateWorkspaceLinkCachePaths(workspaceRoot: string, changedPaths: string[]): Promise<void> {
  const wsKey = normalizeWatchKey(workspaceRoot)
  const cache = workspaceLinkCache.get(wsKey)
  if (!cache) return
  const safeRoot = await assertSafePath(workspaceRoot, '')
  const isFiltered = await createIndexExcludeFilter(safeRoot)
  for (const changed of changedPaths) {
    const relPosix = changed.split('\\').join('/').replace(/^\/+/, '')
    if (!relPosix) continue
    if (relPosix.toLowerCase() === '.gitignore') {
      workspaceLinkCache.delete(wsKey)
      return
    }
    const ext = path.extname(relPosix).toLowerCase()
    const isMarkdown = MARKDOWN_EXTENSIONS.has(ext)
    if (isFiltered(relPosix, relPosix.split('/').pop() || relPosix, false)) {
      // 过滤目录内的 md 变化可能命中缓存残留键；清掉比留着幻影数据强
      if (isMarkdown) cache.delete(relPosix)
      continue
    }
    // 非 Markdown 事件：确认是现存文件才与双链无关可跳过；
    // 不存在或是目录时视为目录级改动（目录重命名/删除不保证子文件事件逐个到达，
    // 且目录名可能带点导致 extname 非空），整表作废退化为全量重扫。
    if (!isMarkdown) {
      let isRegularFile = false
      try {
        const safePath = await assertSafePath(workspaceRoot, relPosix)
        isRegularFile = (await stat(safePath)).isFile()
      } catch {
        // 路径已不存在：已删除的文件同样走到这里，代价是一次保守的重扫
      }
      if (isRegularFile) continue
      workspaceLinkCache.delete(wsKey)
      return
    }
    let isFile = false
    try {
      const safePath = await assertSafePath(workspaceRoot, relPosix)
      const info = await stat(safePath)
      isFile = info.isFile()
      if (!isFile || info.size > MAX_SEARCH_FILE_SIZE) {
        cache.delete(relPosix)
        continue
      }
      const fileContent = await fsReadFile(safePath, 'utf-8')
      cache.set(relPosix, extractWikiLinkTargets(fileContent))
    } catch {
      cache.delete(relPosix)
    }
  }
}

function sortWorkspaceLinkEntries(entries: Map<string, string[]>): WorkspaceLinkEntry[] {
  return [...entries.entries()]
    .map(([entryPath, targets]) => ({ path: entryPath, targets }))
    .sort((a, b) => a.path.localeCompare(b.path))
}

export async function getWorkspaceLinks(workspaceRoot: string): Promise<WorkspaceLinkEntry[]> {
  const wsKey = normalizeWatchKey(workspaceRoot)
  const cached = workspaceLinkCache.get(wsKey)
  if (cached) {
    return sortWorkspaceLinkEntries(cached)
  }
  // 扫描进串行队列：进行中到达的 watcher 事件排在扫描之后执行，不会丢失。
  // 并发调用在入队后重查缓存，避免同一路径并发多次全扫。
  return enqueueWorkspaceLinkScan(workspaceRoot, async () => {
    const recheck = workspaceLinkCache.get(wsKey)
    if (recheck) {
      return sortWorkspaceLinkEntries(recheck)
    }
    return scanWorkspaceLinks(workspaceRoot, wsKey)
  })
}

async function scanWorkspaceLinks(workspaceRoot: string, wsKey: string): Promise<WorkspaceLinkEntry[]> {
  const safeRoot = await assertSafePath(workspaceRoot, '')
  const isFiltered = await createIndexExcludeFilter(safeRoot)
  const rootCmp = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : rootCmp + path.sep
  const withScanSlot = createScanLimiter(16)
  const fileTargetsByPath = new Map<string, string[]>()
  const startTime = Date.now()
  const MAX_SCAN_TIME_MS = 8000
  let scanTruncated = false

  async function resolveSymlink(fullPath: string): Promise<string | null> {
    const real = await realpath(fullPath).catch(() => null)
    if (!real) return null
    const cmp = process.platform === 'win32' ? real.toLowerCase() : real
    if (cmp !== rootCmp && !cmp.startsWith(rootPrefix)) return null
    return real
  }

  async function scanDir(currentDir: string, ancestors: ReadonlySet<string>): Promise<void> {
    if (Date.now() - startTime > MAX_SCAN_TIME_MS) {
      scanTruncated = true
      return
    }
    const entries = await withScanSlot(
      () => readdir(currentDir, { withFileTypes: true })
    ).catch(() => null)
    if (!entries) return

    await Promise.all(entries.map(async (entry) => {
      if (Date.now() - startTime > MAX_SCAN_TIME_MS) {
        scanTruncated = true
        return
      }
      const fullEntryPath = path.join(currentDir, entry.name)
      if (isFiltered(toPosixRelativePath(safeRoot, fullEntryPath), entry.name, entry.isDirectory())) return

      try {
        const entryPath = entry.isSymbolicLink()
          ? await resolveSymlink(fullEntryPath)
          : fullEntryPath
        if (!entryPath) return
        const relPosix = toPosixRelativePath(safeRoot, entryPath)
        const entryStat = await withScanSlot(() => stat(entryPath))
        const isDirectory = entryStat.isDirectory()
        if (entry.isSymbolicLink() && isFiltered(relPosix, entry.name, isDirectory)) return

        if (isDirectory) {
          const dirKey = process.platform === 'win32' ? entryPath.toLowerCase() : entryPath
          if (entry.isSymbolicLink() && ancestors.has(dirKey)) return
          const nextAncestors = new Set(ancestors)
          nextAncestors.add(dirKey)
          await scanDir(entryPath, nextAncestors)
        } else {
          const ext = path.extname(entry.name).toLowerCase()
          if (!MARKDOWN_EXTENSIONS.has(ext) || entryStat.size > MAX_SEARCH_FILE_SIZE) {
            return
          }
          if (Date.now() - startTime > MAX_SCAN_TIME_MS) {
            scanTruncated = true
            return
          }
          const fileContent = await withScanSlot(() => fsReadFile(entryPath, 'utf-8'))
          fileTargetsByPath.set(relPosix, extractWikiLinkTargets(fileContent))
        }
      } catch {
        // 忽略无法访问或失效条目
      }
    }))
  }

  await scanDir(safeRoot, new Set([rootCmp]))
  // 截断扫描的结果不完整：反链缺失是用户可见的错误，不能当权威缓存。
  // 返回本次部分结果供界面先渲染，但缓存只在完整扫描时建立，
  // 下次读取重扫直至收敛；watcher 的逐路径索引也不依赖它存在。
  if (!scanTruncated) {
    workspaceLinkCache.set(wsKey, fileTargetsByPath)
  }
  return sortWorkspaceLinkEntries(fileTargetsByPath)
}

/**
 * 保存后增量更新单个文件的双链快照，避免自动保存触发全量扫盘。
 * 无缓存时回退为全量扫描建立缓存。
 */
export async function extractFileLinks(
  workspaceRoot: string,
  relativePath: string,
  content?: string
): Promise<WorkspaceLinkEntry[]> {
  const wsKey = normalizeWatchKey(workspaceRoot)
  const cache = workspaceLinkCache.get(wsKey)
  if (!cache) {
    return getWorkspaceLinks(workspaceRoot)
  }

  const normalizedRel = relativePath.split('\\').join('/').replace(/^\/+/, '')
  return enqueueWorkspaceLinkScan(workspaceRoot, async () => {
    const current = workspaceLinkCache.get(wsKey)
    if (!current) {
      return scanWorkspaceLinks(workspaceRoot, wsKey)
    }
    let fileContent: string
    if (typeof content === 'string') {
      fileContent = content
    } else {
      const safePath = await assertSafePath(workspaceRoot, normalizedRel)
      const info = await stat(safePath)
      if (!info.isFile() || info.size > MAX_SEARCH_FILE_SIZE) {
        return sortWorkspaceLinkEntries(current)
      }
      fileContent = await fsReadFile(safePath, 'utf-8')
    }

    current.set(normalizedRel, extractWikiLinkTargets(fileContent))
    return sortWorkspaceLinkEntries(current)
  })
}

/**
 * 工作区全文与标签搜索
 * - 支持标签语法检索：`tag:#xxx`、`tag:xxx`、`#xxx`，自动支持父子层级嵌套继承匹配（如 parent 命中 parent/child）
 * - 文件名/路径匹配覆盖所有类型文件（含 pdf/docx/xlsx 等二进制），内容检索限 .md/.txt/代码类且大小 < 2MB 的文件
 * - 逐行匹配，截取前后各 30 个字符作为上下文预览
 * - 最多返回 100 条匹配结果，文件名匹配优先排在内容匹配之前
 * - 目录遍历与文件名匹配不受时间截断影响（纯字符串比对开销小）；内容读取超过 1500ms 主动截断让渡；同工作区新搜索到达时取消前序扫描
 */
export async function search(workspaceRoot: string, query: string): Promise<WorkbenchSearchResult[]> {
  const wsKey = normalizeWatchKey(workspaceRoot)
  const gen = (searchGenerations.get(wsKey) ?? 0) + 1
  searchGenerations.set(wsKey, gen)

  const trimmed = query.trim()
  if (!trimmed) {
    return []
  }

  const safeRoot = await assertSafePath(workspaceRoot, '')
  if (searchGenerations.get(wsKey) !== gen) return []
  const classifier = await createWorkspaceVisibilityClassifier(safeRoot)
  if (searchGenerations.get(wsKey) !== gen) return []

  const rootCmp = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : rootCmp + path.sep
  const withScanSlot = createScanLimiter(16)
  const startTime = Date.now()
  const lowerQuery = trimmed.toLowerCase()
  const tagQueryInfo = parseTagSearchQuery(trimmed)
  const results: WorkbenchSearchResult[] = []
  const filenameResults: WorkbenchSearchResult[] = []
  const gitIgnoredBudget = { remaining: 2000 }

  // 被取消时一切立即停止；内容扫描额外受结果数与时间预算约束，文件名匹配不受此限
  const isCancelled = (): boolean => searchGenerations.get(wsKey) !== gen
  const isContentStopped = (): boolean =>
    searchGenerations.get(wsKey) !== gen ||
    results.length + filenameResults.length >= MAX_SEARCH_RESULTS ||
    Date.now() - startTime > MAX_SEARCH_TIME_MS

  async function resolveSymlink(fullPath: string): Promise<string | null> {
    const real = await realpath(fullPath).catch(() => null)
    if (!real) return null
    const cmp = process.platform === 'win32' ? real.toLowerCase() : real
    if (cmp !== rootCmp && !cmp.startsWith(rootPrefix)) return null
    return real
  }

  async function searchDir(
    currentDir: string,
    ancestors: ReadonlySet<string>,
    ctx: { parentGitIgnored: boolean; ignoredDepth: number }
  ): Promise<void> {
    if (isCancelled()) return

    const entries = await withScanSlot(
      () => readdir(currentDir, { withFileTypes: true })
    ).catch(() => null)
    if (!entries || isCancelled()) return

    if (currentDir !== safeRoot) {
      const hasPyvenvCfg = entries.some(
        (entry) => !entry.isDirectory() && entry.name.toLowerCase() === 'pyvenv.cfg'
      )
      if (hasPyvenvCfg) return
      if (ctx.parentGitIgnored) {
        if (tagQueryInfo.isTagQuery || ctx.ignoredDepth > 6 || gitIgnoredBudget.remaining <= 0) {
          return
        }
        gitIgnoredBudget.remaining -= entries.length
      }
    }

    await Promise.all(entries.map(async (entry) => {
      if (isCancelled()) return

      const fullEntryPath = path.join(currentDir, entry.name)
      const rawRelPosix = toPosixRelativePath(safeRoot, fullEntryPath)
      const preCls = classifier.classify(rawRelPosix, entry.name, entry.isDirectory(), {
        parentGitIgnored: ctx.parentGitIgnored
      })
      if (!entry.isSymbolicLink() && preCls.visibility !== 'visible') {
        return
      }

      try {
        const entryPath = entry.isSymbolicLink()
          ? await resolveSymlink(fullEntryPath)
          : fullEntryPath
        if (!entryPath || isCancelled()) return

        const relPosix = toPosixRelativePath(safeRoot, entryPath)
        const entryStat = await withScanSlot(() => stat(entryPath))
        const isDirectory = entryStat.isDirectory()
        const cls = entry.isSymbolicLink()
          ? classifier.classify(relPosix, entry.name, isDirectory, { parentGitIgnored: ctx.parentGitIgnored })
          : preCls
        if (cls.visibility !== 'visible') return

        if (isDirectory) {
          if (cls.gitIgnored && (tagQueryInfo.isTagQuery || gitIgnoredBudget.remaining <= 0)) {
            return
          }
          const dirKey = process.platform === 'win32' ? entryPath.toLowerCase() : entryPath
          if (entry.isSymbolicLink() && ancestors.has(dirKey)) return
          const nextAncestors = new Set(ancestors)
          nextAncestors.add(dirKey)
          await searchDir(entryPath, nextAncestors, {
            parentGitIgnored: cls.gitIgnored,
            ignoredDepth: cls.gitIgnored ? ctx.ignoredDepth + 1 : 0
          })
        } else {
          const ext = path.extname(entry.name).toLowerCase()

          // 文件名/路径匹配：覆盖全部 Tier ③ 可见文件（含被 .gitignore 忽略的 PDF/Word/PPT 等）；
          // 标签查询语义上只针对正文标签，不参与文件名匹配
          if (!tagQueryInfo.isTagQuery) {
            const nameLower = entry.name.toLowerCase()
            const pathLower = relPosix.toLowerCase()
            const matched = nameLower.includes(lowerQuery) || pathLower.includes(lowerQuery)
            if (matched) {
              filenameResults.push({
                filePath: relPosix,
                fileName: entry.name,
                line: 0,
                content: entry.name,
                preview: relPosix,
                matchType: 'filename',
                ...(cls.gitIgnored ? { gitIgnored: true } : {})
              })
            }
          }

          // 被 .gitignore 忽略的文本文件不参与正文与标签全文检索，防止噪音污染
          if (cls.gitIgnored) return
          if (isContentStopped()) return
          if (!SEARCHABLE_EXTENSIONS.has(ext) || entryStat.size > MAX_SEARCH_FILE_SIZE) {
            return
          }

          const fileContent = await withScanSlot(() => fsReadFile(entryPath, 'utf-8'))
          if (isCancelled()) return

          const lines = fileContent.split(/\r?\n/)
          const isMarkdown = MARKDOWN_EXTENSIONS.has(ext)

          if (tagQueryInfo.isTagQuery && isMarkdown) {
            const fm = extractFrontmatterTags(fileContent)
            for (const ft of fm.tags) {
              if (results.length >= MAX_SEARCH_RESULTS) break
              if (matchTag(ft, tagQueryInfo.tagTerm)) {
                const lineNum = fm.lineMap.get(ft.toLowerCase()) || 1
                const lineContent = (lines[lineNum - 1] || `tags: ${ft}`).trim()
                results.push({
                  filePath: relPosix,
                  fileName: entry.name,
                  line: lineNum,
                  content: lineContent,
                  preview: `标签: ${ft}`
                })
              }
            }

            const inlines = extractInlineTags(fileContent)
            for (const it of inlines) {
              if (results.length >= MAX_SEARCH_RESULTS) break
              if (matchTag(it.tag, tagQueryInfo.tagTerm)) {
                const rawLine = lines[it.line - 1] || ''
                const tagIdx = rawLine.indexOf(it.rawMatch)
                const start = Math.max(0, tagIdx - 25)
                const end = Math.min(rawLine.length, (tagIdx >= 0 ? tagIdx + it.rawMatch.length : 0) + 25)
                const snippet = rawLine.slice(start, end).trim()
                const preview = (start > 0 ? '...' : '') + snippet + (end < rawLine.length ? '...' : '')
                results.push({
                  filePath: relPosix,
                  fileName: entry.name,
                  line: it.line,
                  content: rawLine.trim(),
                  preview: preview || `标签: #${it.tag}`
                })
              }
            }
            return
          }

          for (let i = 0; i < lines.length; i++) {
            if (isContentStopped()) break

            const lineText = lines[i]
            const matchIndex = lineText.toLowerCase().indexOf(lowerQuery)
            if (matchIndex !== -1) {
              const start = Math.max(0, matchIndex - 30)
              const end = Math.min(lineText.length, matchIndex + trimmed.length + 30)
              const snippet = lineText.slice(start, end).trim()
              const preview = (start > 0 ? '...' : '') + snippet + (end < lineText.length ? '...' : '')

              results.push({
                filePath: relPosix,
                fileName: entry.name,
                line: i + 1,
                content: lineText.trim(),
                preview
              })
            }
          }
        }
      } catch {
        // 忽略无法访问或失效条目
      }
    }))
  }

  await searchDir(safeRoot, new Set([rootCmp]), { parentGitIgnored: false, ignoredDepth: 0 })
  // 文件名匹配排序：前缀命中 > 名称包含 > 路径包含，同级保持扫描顺序；整体排在内容匹配之前
  const nameLowerQ = lowerQuery
  filenameResults.sort((a, b) => rankFilename(a) - rankFilename(b))
  return [...filenameResults, ...results].slice(0, MAX_SEARCH_RESULTS)

  function rankFilename(r: WorkbenchSearchResult): number {
    const nameLower = r.fileName.toLowerCase()
    if (nameLower.startsWith(nameLowerQ)) return 0
    if (nameLower.includes(nameLowerQ)) return 1
    return 2
  }
}

const execFileAsync = promisify(execFile)

const WINDOWS_CLIPBOARD_SCRIPT = `
param(
  [Parameter(Mandatory=$true)][string]$PathsJson,
  [string]$ImagePath = '',
  [switch]$Move
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
# PowerShell 5.1 的 ConvertFrom-Json 会把 JSON 数组作为单个 Object[] 元素返回，
# 直接 @() 包一层会得到 space-join 的整串，必须显式转 [string[]] 逐元素展开
$paths = [string[]]($PathsJson | ConvertFrom-Json)
if ($paths.Count -eq 0) { exit 0 }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$data = New-Object System.Windows.Forms.DataObject
$data.SetFileDropList([string[]]$paths)
if ($Move) {
  # Preferred DropEffect = DROPEFFECT_MOVE(2)：资源管理器/目标应用按"剪切"处理这批文件
  $ms = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter($ms)
  $bw.Write([int]2)
  $bw.Flush()
  $data.SetData('Preferred DropEffect', $false, $ms)
}
if ($ImagePath -ne '' -and (Test-Path -LiteralPath $ImagePath -PathType Leaf)) {
  try {
    $bmp = New-Object System.Drawing.Bitmap($ImagePath)
    $data.SetImage($bmp)
  } catch {}
}
[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
`

const WINDOWS_READ_CLIPBOARD_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$move = $false
$paths = @()
try {
  if ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {
    $drop = [System.Windows.Forms.Clipboard]::GetFileDropList()
    foreach ($p in $drop) { $paths += $p }
    $data = [System.Windows.Forms.Clipboard]::GetDataObject()
    if ($data -ne $null -and $data.GetDataPresent('Preferred DropEffect')) {
      $stream = $data.GetData('Preferred DropEffect')
      if ($stream -ne $null) {
        $br = New-Object System.IO.BinaryReader($stream)
        try { $move = ($br.ReadInt32() -band 2) -eq 2 } catch {}
      }
    }
  }
} catch {}
@{ paths = @($paths); move = $move } | ConvertTo-Json -Compress
`

const WINDOWS_CLEAR_CLIPBOARD_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Clipboard]::Clear()
`

/**
 * 把工作台文件写入系统剪贴板：
 * - Windows 走 PowerShell `SetFileDropList`（资源管理器语义：Ctrl+V 粘贴文件本体）
 * - 单张图片额外写 `SetImage`，让聊天输入框/画图等直接得到图片内容
 * - 其他平台退回 `clipboard.write`（写入文本路径 + 图片位图）
 */
export async function copyNodesToClipboard(
  workspaceRoot: string,
  relativePaths: string[],
  options?: { move?: boolean }
): Promise<{ copied: number; imageCopied: boolean }> {
  const safeRoot = await assertSafePath(workspaceRoot, '')
  const absPaths: string[] = []
  for (const rel of relativePaths) {
    const safe = await assertSafePath(safeRoot, rel)
    absPaths.push(safe)
  }
  if (!absPaths.length) return { copied: 0, imageCopied: false }

  const imageExts = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.ico'])
  const single = absPaths.length === 1 ? absPaths[0] : ''
  const isImage = single !== '' && imageExts.has(path.extname(single).toLowerCase())

  if (process.platform === 'win32') {
    const tmpDir = await mkdtemp(path.join(tmpdir(), 'multideck-clip-'))
    const scriptPath = path.join(tmpDir, 'copy-files.ps1')
    try {
      await fsWriteFile(scriptPath, WINDOWS_CLIPBOARD_SCRIPT, 'utf8')
      const args = ['-Sta', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
        '-PathsJson', JSON.stringify(absPaths),
        '-ImagePath', isImage && !options?.move ? single : '']
      if (options?.move) args.push('-Move')
      await execFileAsync(
        'powershell',
        args,
        { windowsHide: true, timeout: 15000 }
      )
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
    return { copied: absPaths.length, imageCopied: isImage }
  }

  const text = absPaths.join('\n')
  const image = isImage ? nativeImage.createFromPath(single) : null
  await writeClipboardData({
    text,
    image: image && !image.isEmpty() ? image : undefined
  })
  return { copied: absPaths.length, imageCopied: isImage && image !== null && !image.isEmpty() }
}

/**
 * 读取系统剪贴板中的文件列表与"剪切"标记（Windows）。
 * 粘贴语义与资源管理器一致：Preferred DropEffect 带 DROPEFFECT_MOVE 时按移动处理。
 * 非 Windows 平台返回空列表，由渲染层按复制兜底。
 */
export async function readClipboardFileDrop(): Promise<{ paths: string[]; move: boolean }> {
  if (process.platform !== 'win32') return { paths: [], move: false }
  const tmpDir = await mkdtemp(path.join(tmpdir(), 'multideck-clip-'))
  const scriptPath = path.join(tmpDir, 'read-clipboard.ps1')
  try {
    await fsWriteFile(scriptPath, WINDOWS_READ_CLIPBOARD_SCRIPT, 'utf8')
    const { stdout } = await execFileAsync(
      'powershell',
      ['-Sta', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { windowsHide: true, timeout: 10000 }
    )
    const parsed = JSON.parse(stdout.trim() || '{}') as { paths?: unknown; move?: unknown }
    const paths = Array.isArray(parsed.paths)
      ? parsed.paths.filter((p): p is string => typeof p === 'string' && p.length > 0)
      : typeof parsed.paths === 'string' && parsed.paths.length > 0
      ? [parsed.paths]
      : []
    return { paths, move: parsed.move === true }
  } catch {
    return { paths: [], move: false }
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * 清空系统剪贴板中的文件列表（剪切粘贴完成后调用，防止对失效路径重复执行移动）。
 * 仅当当前文件列表与期望路径完全一致时才清，避免误清用户之后复制的内容。
 */
export async function clearClipboardFileDropIfMatches(expectedAbsPaths: string[]): Promise<void> {
  if (process.platform !== 'win32') return
  try {
    const { paths } = await readClipboardFileDrop()
    if (!paths.length || paths.length !== expectedAbsPaths.length) return
    const normalize = (p: string) => path.resolve(p).toLowerCase()
    const current = new Set(paths.map(normalize))
    if (!expectedAbsPaths.every((p) => current.has(normalize(p)))) return
    const tmpDir = await mkdtemp(path.join(tmpdir(), 'multideck-clip-'))
    const scriptPath = path.join(tmpDir, 'clear-clipboard.ps1')
    try {
      await fsWriteFile(scriptPath, WINDOWS_CLEAR_CLIPBOARD_SCRIPT, 'utf8')
      await execFileAsync(
        'powershell',
        ['-Sta', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
        { windowsHide: true, timeout: 10000 }
      )
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
  } catch {
    // 清空失败不影响移动结果
  }
}

/**
 * 把外部绝对路径列表"移动"进工作区目标目录（剪切粘贴语义）：
 * - 同盘 rename，跨盘退回 cp + rm（movePath 已处理 EXDEV 与回滚）
 * - 重名自动追加 `-n` 后缀，不覆盖目标侧既有节点
 * - 源已在目标目录（原地剪切粘贴）时静默跳过
 * - 返回工作区内发生的移动配对，供导图绑定/标注迁移
 */
export async function moveExternalPaths(
  workspaceRoot: string,
  targetDirRelative: string,
  sourceAbsolutePaths: string[]
): Promise<{ moved: string[]; failed: { path: string; error: string }[]; movePairs: Array<{ source: string; target: string }> }> {
  const safeTargetDir = await assertSafePath(workspaceRoot, targetDirRelative)
  const normalizedRoot = path.resolve(workspaceRoot)
  markWorkspaceSelfWrite(workspaceRoot)
  const moved: string[] = []
  const failed: { path: string; error: string }[] = []
  const movePairs: Array<{ source: string; target: string }> = []

  const release = await lockCopyTarget(safeTargetDir)
  try {
    for (const sourcePath of sourceAbsolutePaths) {
      try {
        if (!sourcePath || typeof sourcePath !== 'string' || hasControlCharacters(sourcePath)) {
          failed.push({ path: String(sourcePath), error: '非法的源路径' })
          continue
        }
        const resolvedSrc = path.resolve(sourcePath)
        const srcStat = await stat(resolvedSrc)
        const srcBase = path.basename(resolvedSrc)
        if (isBlockedImportName(srcBase)) {
          failed.push({ path: sourcePath, error: '已忽略的系统目录/文件' })
          continue
        }
        // 目标位于源目录内部 → 禁止（防自我包含；Windows 比较统一小写）
        if (
          srcStat.isDirectory() &&
          (
            safeTargetDir.toLowerCase() === resolvedSrc.toLowerCase() ||
            safeTargetDir.toLowerCase().startsWith(resolvedSrc.toLowerCase() + path.sep)
          )
        ) {
          failed.push({ path: sourcePath, error: '不能将文件夹移动到其自身内部' })
          continue
        }
        // Windows 大小写不敏感：比较前统一小写，避免剪贴板路径与工作区大小写错配导致原地改名
        if (path.dirname(resolvedSrc).toLowerCase() === safeTargetDir.toLowerCase()) {
          continue
        }

        const freeName = await allocateFreeName(safeTargetDir, srcBase)
        const destPath = path.join(safeTargetDir, freeName)
        markWorkspaceSelfWrite(workspaceRoot)
        await movePath(resolvedSrc, destPath)
        const targetRelative = toPosixRelativePath(normalizedRoot, destPath)
        moved.push(targetRelative)
        const sourceRelative = path.relative(normalizedRoot, resolvedSrc)
        if (!sourceRelative.startsWith('..') && !path.isAbsolute(sourceRelative)) {
          movePairs.push({ source: toPosixRelativePath(normalizedRoot, resolvedSrc), target: targetRelative })
        }
      } catch (err) {
        failed.push({ path: sourcePath, error: err instanceof Error ? err.message : String(err) })
      }
    }
  } finally {
    release()
  }

  return { moved, failed, movePairs }
}
