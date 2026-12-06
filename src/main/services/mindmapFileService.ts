
import path from 'path'
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'fs/promises'
import { randomUUID } from 'crypto'
import { assertSafePath, markWorkspaceSelfWrite, isWorkspaceIgnoredPath } from './workbenchService'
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
  /** 本次扫描中被收养（补写 frontmatter id）的文件相对路径；noteManager 据此补自写指纹。 */
  adopted: string[]
}

const decoder = new TextDecoder('utf-8', { fatal: true })

function toPosix(p: string): string {
  return p.split(path.sep).join('/')
}

/**
 * 工作区内导图文件路径合法性校验（POSIX 相对路径形式）。
 * 导图不再要求位于 mindmaps/ 目录：合法条件仅为——相对工作区根、无路径穿越、
 * 后缀为 .mindmap.md。返回规范化后的 POSIX 路径，非法时返回 null。
 */
export function mindmapVaultPathOf(relativePath: string): string | null {
  const normalized = relativePath.split('\\').join('/').replace(/^\/+/, '')
  if (!normalized || !normalized.toLowerCase().endsWith(MINDMAP_FILE_SUFFIX)) return null
  if (/^\.{1,2}(?:\/|$)/.test(normalized) || normalized.includes('/../')) return null
  if (normalized.split('/').some(segment => !segment)) return null
  return normalized
}

export async function readMindmapFile(root: string, relativePath: string): Promise<ScannedMindmapFile> {
  if (!mindmapVaultPathOf(relativePath)) throw new Error('导图文件路径非法')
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
  // 全树扫描：导图身份由 .mindmap.md 后缀与 frontmatter id 决定，不再限定 mindmaps/ 目录。
  // 深度设上限防御符号链接环；越界分支静默跳过。
  // 跳过与文件树一致的高噪/内部目录（.git、.multideck、node_modules 等），
  // 导图藏身其中的场景不存在，换来大工作区下的扫描成本可控。
  const collect = async (relativeDir: string, depth: number): Promise<void> => {
    if (depth > 8) return
    let inner: import('fs').Dirent[]
    try {
      inner = await readdir(relativeDir ? path.join(root, relativeDir) : root, { withFileTypes: true, encoding: 'utf8' })
    } catch {
      return
    }
    for (const item of inner) {
      const rel = relativeDir ? `${relativeDir}/${item.name}` : item.name
      if (item.isFile() && item.name.toLowerCase().endsWith(MINDMAP_FILE_SUFFIX)) candidates.push(rel)
      else if (item.isDirectory() && !isWorkspaceIgnoredPath(rel)) await collect(rel, depth + 1)
    }
  }
  await collect('', 0)
  if (candidates.length > MINDMAP_FILE_LIMIT) {
    return { files: [], overflow: true, unreadable: [], adopted: [] }
  }
  const files: ScannedMindmapFile[] = []
  const unreadable: string[] = []
  const adopted: string[] = []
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
      let parsed = parseMindmapFile(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
      if (!isMindmapId(parsed.frontmatter.id)) {
        // 无 id 键 → 扫描即收养：补写 frontmatter id，让外部创建/手写的导图文件
        // 落进工作区就是库成员，与编辑器「保存即收养」语义一致但更及时。
        // 已有 id 键但值非法 → 保留现状报 unreadable，不覆盖用户/外部工具写的内容。
        if (parsed.frontmatter.id === undefined) {
          const adoptedText = adoptFrontmatterId(text)
          if (adoptedText !== null) {
            try {
              const tmp = `${abs}.${randomUUID()}.tmp`
              markWorkspaceSelfWrite(root)
              await writeFile(tmp, adoptedText, 'utf8')
              await rename(tmp, abs)
              adopted.push(rel)
              parsed = parseMindmapFile(adoptedText.charCodeAt(0) === 0xfeff ? adoptedText.slice(1) : adoptedText)
            } catch {
              // 补写失败（只读/占用）按 unreadable 处理，不阻断其余文件
              unreadable.push(rel)
              continue
            }
          }
        }
      }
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
  return { files, overflow: false, unreadable, adopted }
}

const FRONTMATTER_SCAN_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

/**
 * 为无 frontmatter id 的导图文本补写 id 行（字节级最小介入）：
 * - 已有 frontmatter（但没有 id 键）：id 插在首行 --- 之后，其余字节不动；
 * - 无 frontmatter：前置一段最小 frontmatter（仅 id），正文原样保留；
 * - 保留 BOM 与原文换行风格（CRLF/LF）。改写失败语义由调用方决定，这里返回 null 表示不适用。
 */
function adoptFrontmatterId(text: string): string | null {
  const id = randomUUID()
  const bom = text.charCodeAt(0) === 0xfeff ? '\uFEFF' : ''
  const body = bom ? text.slice(1) : text
  const eol = body.includes('\r\n') ? '\r\n' : '\n'
  if (FRONTMATTER_SCAN_RE.test(body)) {
    // frontmatter 存在但没有 id 键：id 插在首行 --- 之后，其余字节不动。
    const headMatch = body.match(/^---[^\S\r\n]*(\r?\n)/)
    if (!headMatch) return null
    const insertAt = headMatch[0].length
    return bom + body.slice(0, insertAt) + `id: ${id}` + headMatch[1] + body.slice(insertAt)
  }
  const head = `---${eol}id: ${id}${eol}---${eol}${eol}`
  return bom + head + body
}

/**
 * 在指定目录（默认生成落盘位置 mindmaps/）内为导图分配空名。
 * 返回工作区内相对路径（POSIX）；同 id 的占用名视为可复用（原位覆盖语义由调用方决定）。
 */
export async function allocateMindmapFileName(root: string, docBaseName: string, selfId: string, targetDir: string = MINDMAPS_DIR): Promise<string> {
  const stem = sanitizeMindmapFileName(docBaseName)
  // targetDir 为空串 = 工作区根目录：导图可能在根层，拼接不能产生前导斜杠。
  const joinRel = (name: string): string => (targetDir ? `${targetDir}/${name}` : name)
  let candidate = `${stem}${MINDMAP_FILE_SUFFIX}`
  let counter = 2
  for (;;) {
    const abs = path.join(root, targetDir, candidate)
    try {
      const info = await lstat(abs)
      if (!info.isFile()) return joinRel(candidate)
      try {
        const existing = await readMindmapFile(root, joinRel(candidate))
        if (existing.id === selfId) return joinRel(candidate)
      } catch {
        // 无法解析的占用名同样跳过
      }
      candidate = `${stem} (${counter})${MINDMAP_FILE_SUFFIX}`
      counter++
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return joinRel(candidate)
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
  // fileName 是工作区内相对路径（POSIX）：生成产物落在 mindmaps/，既有文件原地覆盖（可能在任意目录）。
  const normalized = mindmapVaultPathOf(fileName)
  if (!normalized) throw new Error('导图文件路径非法')
  const abs = await assertSafePath(root, normalized)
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
  return normalized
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

/**
 * 重命名/移动导图文件到目标工作区相对路径（POSIX）。
 * 导图可在工作区任意位置：目标路径保留调用方指定的目录（通常为原目录），不做 mindmaps/ 归位。
 */
export async function renameMindmapFile(root: string, fromRelativePath: string, toRelativePath: string): Promise<string> {
  const from = await assertSafePath(root, fromRelativePath)
  const normalized = mindmapVaultPathOf(toRelativePath)
  if (!normalized) throw new Error('导图文件路径非法')
  if (normalized === fromRelativePath.split('\\').join('/')) return normalized
  const to = await assertSafePath(root, normalized)
  try {
    await lstat(to)
    throw new Error(`目标路径已存在: ${normalized}`)
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  await mkdir(path.dirname(to), { recursive: true })
  await rename(from, to)
  return normalized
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
