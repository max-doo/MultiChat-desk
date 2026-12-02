
import path from 'path'
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'fs/promises'
import { randomUUID } from 'crypto'
import { assertSafePath, markWorkspaceSelfWrite } from './workbenchService'
import { normalizeMindmapIndentation, normalizeMindmapNewlines, validateMindmapMarkdown } from '../../shared/utils/mindmapEdits'
import {
  MINDMAPS_DIR,
  MINDMAP_FILE_LIMIT,
  MINDMAP_FILE_SIZE_LIMIT,
  MINDMAP_FILE_SUFFIX,
  MINDMAP_NODE_TEXT_LIMIT,
  hasIllegalContentCharacters,
  isMindmapId,
  type MindmapFileFields,
  parseMindmapFile,
  serializeMindmapFile,
  sanitizeMindmapFileName
} from '../../shared/utils/mindmapFile'

export interface ScannedMindmapFile {
  relativePath: string
  id: string
  source?: string
  title?: string
  platform?: string
  updatedAt?: number
  mtimeMs?: number
  body: string
  /** 未知 frontmatter 字段的原始行，写回时必须保留。 */
  extras?: string[]
}

export interface MindmapScanResult {
  files: ScannedMindmapFile[]
  overflow: boolean
  unreadable: string[]
  /** mindmaps 目录树内全部目录（相对工作区根的 POSIX 路径，含 mindmaps 根本身），供逐目录 watcher 使用。 */
  directories: string[]
}

const decoder = new TextDecoder('utf-8', { fatal: true })

function mindmapsDir(root: string): string {
  return path.join(root, MINDMAPS_DIR)
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/')
}

/**
 * 导图文件在 mindmaps 目录内的相对路径（POSIX，可含子目录层级）。
 * 不在 mindmaps 目录下、或后缀不符时返回 null。
 */
export function mindmapNestedPathOf(relativePath: string): string | null {
  const normalized = relativePath.split('\\').join('/')
  if (!normalized.startsWith(`${MINDMAPS_DIR}/`)) return null
  const rest = normalized.slice(MINDMAPS_DIR.length + 1)
  if (!rest) return null
  if (!rest.endsWith(MINDMAP_FILE_SUFFIX)) return null
  return rest
}

export async function readMindmapFile(root: string, relativePath: string): Promise<ScannedMindmapFile> {
  const name = mindmapNestedPathOf(relativePath)
  if (!name) throw new Error('导图文件必须位于 mindmaps 目录内')
  const abs = await assertSafePath(root, relativePath)
  const info = await lstat(abs)
  if (!info.isFile()) throw new Error('目标不是普通文件')
  if (info.size > MINDMAP_FILE_SIZE_LIMIT) throw new Error(`导图文件超过 ${MINDMAP_FILE_SIZE_LIMIT / 1024 / 1024}MB 上限`)
  const buffer = await readFile(abs)
  // UTF-16 文件用 fatal UTF-8 解码会直接抛错，先给出明确提示。
  if (buffer.length >= 2 && ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff))) {
    throw new Error('不支持 UTF-16 编码的导图文件')
  }
  let text: string
  try {
    text = decoder.decode(buffer)
  } catch {
    throw new Error('导图文件必须是 UTF-8 编码')
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  if (hasIllegalContentCharacters(text)) throw new Error('导图文件含非法控制字符')
  const parsed = parseMindmapFile(text)
  const id = parsed.frontmatter.id
  if (!isMindmapId(id)) throw new Error('导图文件缺少合法的 id')
  const source = parsed.frontmatter.source
  const title = parsed.frontmatter.title ?? ''
  const platform = parsed.frontmatter.platform
  const updatedAt = parsed.frontmatter.updatedAt
  const body = normalizeMindmapIndentation(parsed.body)
  return { relativePath: toPosix(path.relative(root, abs)), id, source, title, platform, updatedAt, mtimeMs: info.mtimeMs, body, extras: parsed.frontmatter.extras }
}

export function validateImportedBody(body: string): void {
  validateMindmapMarkdown(body)
  for (const line of normalizeMindmapNewlines(body).split('\n')) {
    const text = line.replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').trim()
    if (text.length > MINDMAP_NODE_TEXT_LIMIT) {
      throw new Error(`导图含超过 ${MINDMAP_NODE_TEXT_LIMIT} 字符的节点`)
    }
  }
}

export async function scanMindmapFiles(root: string): Promise<MindmapScanResult> {
  const candidates: string[] = []
  const directories: string[] = []
  // 递归扫描：子目录里的导图同样是库成员，用户按主题分子目录整理是自然用法。
  // 深度设上限防御符号链接环；越界分支静默跳过。
  const collect = async (relativeDir: string, depth: number): Promise<void> => {
    if (depth > 8) return
    let inner: import('fs').Dirent[]
    try {
      inner = await readdir(path.join(root, relativeDir), { withFileTypes: true, encoding: 'utf8' })
    } catch {
      return
    }
    directories.push(relativeDir)
    for (const item of inner) {
      if (item.isFile() && item.name.endsWith(MINDMAP_FILE_SUFFIX)) candidates.push(`${relativeDir}/${item.name}`)
      else if (item.isDirectory()) await collect(`${relativeDir}/${item.name}`, depth + 1)
    }
  }
  await collect(MINDMAPS_DIR, 0)
  if (!directories.length) return { files: [], overflow: false, unreadable: [], directories: [] }
  if (candidates.length > MINDMAP_FILE_LIMIT) {
    return { files: [], overflow: true, unreadable: [], directories }
  }
  const files: ScannedMindmapFile[] = []
  const unreadable: string[] = []
  for (const rel of candidates) {
    try {
      const abs = await assertSafePath(root, rel)
      const info = await lstat(abs)
      if (!info.isFile()) continue
      if (info.size > MINDMAP_FILE_SIZE_LIMIT) {
        unreadable.push(rel)
        continue
      }
      const buffer = await readFile(abs)
      const text = decoder.decode(buffer)
      // 与 readMindmapFile 保持同一套可读性判断：含控制字符的文件若进索引，
      // 保存时会表现为“文件已不存在”，用户无从判断原因。
      if (hasIllegalContentCharacters(text)) {
        unreadable.push(rel)
        continue
      }
      const parsed = parseMindmapFile(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
      if (!isMindmapId(parsed.frontmatter.id)) {
        unreadable.push(rel)
        continue
      }
      files.push({
        relativePath: rel,
        id: parsed.frontmatter.id,
        source: parsed.frontmatter.source,
        title: parsed.frontmatter.title ?? '',
        platform: parsed.frontmatter.platform,
        updatedAt: parsed.frontmatter.updatedAt,
        mtimeMs: info.mtimeMs,
        body: normalizeMindmapIndentation(parsed.body),
        extras: parsed.frontmatter.extras
      })
    } catch {
      unreadable.push(rel)
    }
  }
  return { files, overflow: false, unreadable, directories }
}

export async function allocateMindmapFileName(root: string, docBaseName: string, selfId: string): Promise<string> {
  const stem = sanitizeMindmapFileName(docBaseName)
  let candidate = `${stem}${MINDMAP_FILE_SUFFIX}`
  let counter = 2
  for (;;) {
    const abs = path.join(mindmapsDir(root), candidate)
    try {
      const info = await lstat(abs)
      if (!info.isFile()) return candidate
      try {
        const existing = await readMindmapFile(root, `${MINDMAPS_DIR}/${candidate}`)
        if (existing.id === selfId) return candidate
      } catch {
        // 无法解析的占用名同样跳过
      }
      candidate = `${stem} (${counter})${MINDMAP_FILE_SUFFIX}`
      counter++
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return candidate
      throw err
    }
  }
}

export async function writeMindmapFile(
  root: string,
  fileName: string,
  fields: MindmapFileFields,
  body: string
): Promise<string> {
  // fileName 是 mindmaps 目录内相对路径：新建统一落根层，但保存既有文件可能在子目录。
  if (!mindmapNestedPathOf(`${MINDMAPS_DIR}/${fileName}`)) throw new Error('导图文件名非法')
  if (/^\.{1,2}(?:\/|$)/.test(fileName) || fileName.includes('/../') || fileName.includes('\\')) throw new Error('导图文件名非法')
  const dir = mindmapsDir(root)
  await mkdir(dir, { recursive: true })
  const abs = await assertSafePath(root, `${MINDMAPS_DIR}/${fileName}`)
  await mkdir(path.dirname(abs), { recursive: true })
  const tmp = `${abs}.${randomUUID()}.tmp`
  // 导图写盘不经 workbench:write-file：补自写指纹，避免 vault 整树 watcher 把防抖保存广播成外部变更。
  markWorkspaceSelfWrite(root)
  try {
    await writeFile(tmp, serializeMindmapFile(fields, body), 'utf8')
    await rename(tmp, abs)
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined)
  }
  return `${MINDMAPS_DIR}/${fileName}`
}

export async function rewriteMindmapFileSource(root: string, relativePath: string, next: { source: string; title?: string }): Promise<string> {
  const file = await readMindmapFile(root, relativePath)
  // roundtrip 全量 frontmatter：platform 与未知字段原样保留，不因改绑丢失。
  const fields: MindmapFileFields = {
    id: file.id,
    source: next.source,
    title: next.title ?? file.title ?? '',
    platform: file.platform,
    updatedAt: file.updatedAt,
    extras: file.extras
  }
  const abs = await assertSafePath(root, relativePath)
  const tmp = `${abs}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, serializeMindmapFile(fields, file.body), 'utf8')
    await rename(tmp, abs)
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined)
  }
  return relativePath
}

export async function renameMindmapFile(root: string, fromRelativePath: string, toFileName: string): Promise<string> {
  const from = await assertSafePath(root, fromRelativePath)
  const to = await assertSafePath(root, `${MINDMAPS_DIR}/${toFileName}`)
  try {
    await lstat(to)
    throw new Error(`目标路径已存在: ${toFileName}`)
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  await rename(from, to)
  return `${MINDMAPS_DIR}/${toFileName}`
}

export async function removeMindmapFile(root: string, relativePath: string): Promise<void> {
  const abs = await assertSafePath(root, relativePath)
  await rm(abs, { force: true })
}

export async function tryReadMindmapFile(root: string, relativePath: string): Promise<ScannedMindmapFile | null> {
  try {
    return await readMindmapFile(root, relativePath)
  } catch {
    return null
  }
}

/**
 * 就地保存一份 `.mindmap.md`（不要求位于 mindmaps 目录）：
 * 目录外或缺 id 的文件第一次保存时分配 id 并补写 frontmatter（保存即收养）。
 * 版本戳 + 正文双校验沿用导图管线语义；roundtrip 保留 platform 与未知字段。
 */
export async function saveMindmapFileInPlace(
  root: string,
  relativePath: string,
  next: { body: string; title: string; expectedUpdatedAt?: number; expectedMarkdown?: string; force?: boolean }
): Promise<{ id: string; updatedAt: number; title: string }> {
  if (!relativePath.toLowerCase().endsWith(MINDMAP_FILE_SUFFIX)) throw new Error('不是导图文件')
  const abs = await assertSafePath(root, relativePath)
  const info = await lstat(abs).catch(() => null)
  if (!info?.isFile()) throw new Error('导图文件不存在')
  const raw = (await readFile(abs)).toString('utf8').replace(/^\uFEFF/, '')
  const parsed = parseMindmapFile(raw)
  // 冲突比对按规范化后的语义正文：外部编辑器按通用 Markdown 习惯用每层 4 空格时，
  // 与面板内的两空格规范稿是同一棵树，不能据此误判「外部修改」。
  const diskBody = normalizeMindmapIndentation(parsed.body)
  const fm = parsed.frontmatter
  if (!next.force) {
    // 版本戳冲突：文件被其他窗口/面板保存过。
    if (fm.updatedAt !== undefined && next.expectedUpdatedAt !== undefined && fm.updatedAt !== next.expectedUpdatedAt) {
      throw new Error('导图已在其他窗口修改，请保留当前大纲并重新打开后再编辑')
    }
    // 正文冲突：外部软件改过正文不会推进版本戳，必须按内容比对。
    if (next.expectedMarkdown !== undefined && diskBody.replace(/\n+$/, '') !== normalizeMindmapNewlines(next.expectedMarkdown).replace(/\n+$/, '')) {
      const error = new Error('导图文件已在外部修改')
      error.name = 'MindmapFileChangedError'
      throw error
    }
  }
  const body = normalizeMindmapIndentation(next.body)
  validateImportedBody(body)
  const id = isMindmapId(fm.id) ? fm.id! : randomUUID()
  const updatedAt = Math.max(Date.now(), (fm.updatedAt ?? 0) + 1)
  const title = next.title.trim() || fm.title || '未命名导图'
  const fields: MindmapFileFields = {
    id,
    source: fm.source || '',
    title,
    platform: fm.platform,
    updatedAt,
    extras: fm.extras
  }
  const tmp = `${abs}.${randomUUID()}.tmp`
  markWorkspaceSelfWrite(root)
  try {
    await writeFile(tmp, serializeMindmapFile(fields, body), 'utf8')
    await rename(tmp, abs)
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined)
  }
  return { id, updatedAt, title }
}
