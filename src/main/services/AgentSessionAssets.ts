import { createHash, randomUUID } from 'crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from 'fs/promises'
import { dirname, join, resolve, sep } from 'path'
import { pathToFileURL } from 'url'
import type { FileEntry, SessionEntry, SessionHeader, SessionManager } from '@earendil-works/pi-coding-agent'

const UUID_PATTERN = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const SESSION_ID = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i
const ASSET_NAME_PATTERN = `(?:${UUID_PATTERN}\\.(?:jpg|md)|[0-9a-f]{64}\\.(?:jpg|png|gif|webp|bmp|avif|heic|svg|img))`
const ASSET_NAME = new RegExp(`^${ASSET_NAME_PATTERN}$`)
const ASSET_PATH = new RegExp(`^assets/(${ASSET_NAME_PATTERN})$`)
const IMAGE_PATH = /^assets\/[0-9a-f]{64}\.(?:jpg|png|gif|webp|bmp|avif|heic|svg|img)$/
const IMAGE_EXTENSIONS = new Map([
  ['image/jpeg', 'jpg'], ['image/jpg', 'jpg'], ['image/png', 'png'], ['image/gif', 'gif'], ['image/webp', 'webp'],
  ['image/bmp', 'bmp'], ['image/avif', 'avif'], ['image/heic', 'heic'], ['image/svg+xml', 'svg']
])
const STAGED_FILE = new RegExp(`^${UUID_PATTERN}\\.partial$`)
const STAGED_FILE_MAX_AGE_MS = 24 * 60 * 60 * 1000

export interface AgentSessionAsset {
  file: string
  assetPath: string
}

export type SaveAgentSessionAsset = (extension: 'jpg' | 'md', content: Buffer | string) => Promise<AgentSessionAsset>
type SessionFileCodec = NonNullable<Parameters<typeof SessionManager.create>[3]>

interface ImageBlock {
  type: 'image'
  data?: string
  assetPath?: string
  mimeType: string
}

function mapImages(entry: FileEntry, map: (image: ImageBlock) => unknown): FileEntry {
  const mapContent = (content: unknown): unknown => {
    if (!Array.isArray(content) || !content.some((part) => part?.type === 'image')) return content
    return content.map((part) => part?.type === 'image' ? map(part as ImageBlock) : part)
  }
  if (entry.type === 'message' && 'content' in entry.message) {
    const content = mapContent(entry.message.content)
    if (content !== entry.message.content) return { ...entry, message: { ...entry.message, content } } as FileEntry
  } else if (entry.type === 'custom_message') {
    const content = mapContent(entry.content)
    if (content !== entry.content) return { ...entry, content } as FileEntry
  } else if (entry.type === 'context_edit' && entry.replacement) {
    const content = mapContent(entry.replacement.content)
    if (content !== entry.replacement.content) return { ...entry, replacement: { ...entry.replacement, content } } as FileEntry
  }
  return entry
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

function regexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function jsonText(value: string): string {
  return JSON.stringify(value).slice(1, -1)
}

function directoryPrefixes(directory: string): string[] {
  return [
    jsonText(`${directory}${sep}`),
    jsonText(`${directory.replace(/\\/g, '/')}/`),
    jsonText(pathToFileURL(`${directory}${sep}`).href)
  ]
}

export class AgentSessionAssets {
  private readonly stagingDir: string

  constructor(private readonly sessionsDir: string) {
    // Staging sits beside agent-sessions, on the same filesystem and outside backup exports.
    this.stagingDir = resolve(sessionsDir, '..', '.agent-asset-staging')
  }

  private directory(sessionId: string): string {
    if (!SESSION_ID.test(sessionId)) throw new Error('无效的 Agent 会话 ID')
    return join(this.sessionsDir, sessionId, 'assets')
  }

  private async publish(file: string, stage: (temporary: string) => Promise<void>): Promise<void> {
    await mkdir(this.stagingDir, { recursive: true })
    const temporary = join(this.stagingDir, `${randomUUID()}.partial`)
    try {
      await stage(temporary)
      await mkdir(dirname(file), { recursive: true })
      await rename(temporary, file)
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  }

  forSession(sessionId: string, externalImages = false): SaveAgentSessionAsset {
    return async (extension, content) => {
      if (externalImages && extension === 'jpg') return this.saveImage(sessionId, Buffer.from(content), 'image/jpeg')
      const name = `${randomUUID()}.${extension}`
      const file = join(this.directory(sessionId), name)
      await this.publish(file, (temporary) => writeFile(temporary, content, { flag: 'wx' }))
      return { file, assetPath: `assets/${name}` }
    }
  }

  usesImageReferences(header: SessionHeader | null): boolean {
    return (header as (SessionHeader & { multideckImageStorage?: number }) | null)?.multideckImageStorage === 1
  }

  saveImage(sessionId: string, bytes: Buffer, mimeType: string): AgentSessionAsset {
    const extension = IMAGE_EXTENSIONS.get(mimeType.toLowerCase()) ?? 'img'
    const name = `${createHash('sha256').update(bytes).digest('hex')}.${extension}`
    const file = join(this.directory(sessionId), name)
    if (!existsSync(file)) {
      // Pi appends synchronously. Publish the bytes before it can write a JSONL reference.
      mkdirSync(this.stagingDir, { recursive: true })
      const temporary = join(this.stagingDir, `${randomUUID()}.partial`)
      try {
        writeFileSync(temporary, bytes, { flag: 'wx' })
        mkdirSync(dirname(file), { recursive: true })
        renameSync(temporary, file)
      } finally {
        try { rmSync(temporary, { force: true }) } catch { /* startup retries stale staging cleanup */ }
      }
    }
    return { file, assetPath: `assets/${name}` }
  }

  imageCodec(
    useFor: (id: string) => boolean = () => false,
    forkImagePaths?: Map<string, string>
  ): SessionFileCodec {
    return {
      encode: (entry, header) => {
        if (!this.usesImageReferences(header) && !useFor(header.id)) return entry
        if (entry.type === 'session') return { ...entry, multideckImageStorage: 1 }
        let firstImagePath: string | undefined
        const encoded = mapImages(entry, (image) => {
          if (typeof image.data !== 'string') return image
          const mimeType = image.mimeType || 'image/png'
          const { assetPath } = this.saveImage(header.id, Buffer.from(image.data, 'base64'), mimeType)
          firstImagePath ??= assetPath
          return { type: 'image', mimeType, assetPath }
        })
        if (forkImagePaths && firstImagePath && encoded.type === 'message' && encoded.message.role === 'toolResult' && encoded.message.toolName === 'browser_screenshot') {
          const details = encoded.message.details as { assetPath?: unknown } | null
          if (typeof details?.assetPath === 'string' && ASSET_PATH.test(details.assetPath) && details.assetPath !== firstImagePath) {
            // A fork of a legacy session may inherit both a screenshot file and an inline image.
            forkImagePaths.set(details.assetPath, firstImagePath)
            return { ...encoded, message: { ...encoded.message, details: { ...details, assetPath: firstImagePath } } }
          }
        }
        return encoded
      },
      decode: (entry, header) => mapImages(entry, (image) => {
        if (typeof image.data === 'string' || typeof image.assetPath !== 'string') return image
        const missing = { type: 'text', text: '[图片附件不可用]' }
        if (!IMAGE_PATH.test(image.assetPath)) return missing
        try {
          const file = join(this.directory(header.id), image.assetPath.slice('assets/'.length))
          if (!lstatSync(file).isFile()) return missing
          const data = readFileSync(file).toString('base64')
          return { type: 'image', data, mimeType: image.mimeType || 'image/png' }
        } catch {
          return missing
        }
      })
    }
  }

  async purgeStaleStaging(): Promise<void> {
    let entries
    try {
      if (!(await lstat(this.stagingDir)).isDirectory()) return
      entries = await readdir(this.stagingDir, { withFileTypes: true })
    } catch (error) {
      if (!isMissing(error)) throw error
      return
    }

    const cutoff = Date.now() - STAGED_FILE_MAX_AGE_MS
    for (const entry of entries) {
      if (!entry.isFile() || !STAGED_FILE.test(entry.name)) continue
      const file = join(this.stagingDir, entry.name)
      try {
        const info = await lstat(file)
        if (info.isFile() && info.mtimeMs < cutoff) await rm(file, { force: true })
      } catch (error) {
        if (!isMissing(error)) throw error
      }
    }
  }

  async copyForFork(parentId: string, forkId: string, forkFile: string, entries: readonly SessionEntry[], forkImagePaths = new Map<string, string>()): Promise<void> {
    const names = new Set<string>()
    for (const entry of entries) {
      if (entry.type !== 'message' || entry.message.role !== 'toolResult') continue
      const { toolName, details } = entry.message
      if (toolName !== 'browser_screenshot' && toolName !== 'web_fetch') continue
      const assetPath = (details as { assetPath?: unknown } | null)?.assetPath
      const name = typeof assetPath === 'string' ? ASSET_PATH.exec(assetPath)?.[1] : undefined
      if (name) names.add(name)
    }
    if (names.size === 0) return

    const parentDir = this.directory(parentId)
    const forkDir = this.directory(forkId)
    for (const name of names) {
      if (forkImagePaths.has(`assets/${name}`) || existsSync(join(forkDir, name))) continue
      const source = join(parentDir, name)
      try {
        const info = await lstat(source)
        if (!info.isFile()) continue
        await this.publish(join(forkDir, name), (temporary) => copyFile(source, temporary))
      } catch (error) {
        // A previously unavailable attachment must not prevent the historical conversation from forking.
        if (!isMissing(error)) throw error
      }
    }

    // Relative assetPaths already resolve in the fork. Rebase legacy absolute paths in
    // tool results, compacted text and assistant links so read/open still works after deleting the parent.
    const childPrefixes = directoryPrefixes(forkDir)
    const prefixes = new Map(directoryPrefixes(parentDir).map((prefix, index) => [prefix, childPrefixes[index]]))
    const references = new RegExp(`(${[...prefixes.keys()].map(regexLiteral).join('|')})(${ASSET_NAME_PATTERN})(?![\\w.-])`, 'g')
    const original = await readFile(forkFile, 'utf8')
    const rebased = original.replace(references, (match, prefix: string, name: string) =>
      names.has(name) ? `${prefixes.get(prefix)}${(forkImagePaths.get(`assets/${name}`) ?? `assets/${name}`).slice('assets/'.length)}` : match
    )
    if (rebased !== original) {
      await this.publish(forkFile, (temporary) => writeFile(temporary, rebased, { flag: 'wx' }))
    }
  }

  async removeSessionAssets(sessionId: string): Promise<void> {
    const directory = this.directory(sessionId)
    const sessionDirectory = dirname(directory)
    try {
      if (!(await lstat(sessionDirectory)).isDirectory() || !(await lstat(directory)).isDirectory()) return
      const files = await readdir(directory, { withFileTypes: true })
      for (const file of files) {
        if (file.isFile() && ASSET_NAME.test(file.name)) await rm(join(directory, file.name), { force: true })
      }
    } catch (error) {
      if (!isMissing(error)) throw error
      return
    }
    // An existing file-changes directory or an unmanaged file can keep either directory in use.
    await rmdir(directory).catch(() => undefined)
    await rmdir(sessionDirectory).catch(() => undefined)
  }
}
