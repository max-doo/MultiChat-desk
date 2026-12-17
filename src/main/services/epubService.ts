/**
 * 主进程 EPUB 解析、虚拟协议流式响应、全文搜索、草稿覆盖层与 OCF 合规保存服务。
 *
 * 零新增依赖：完全复用仓库已有 jszip + fast-xml-parser。
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import JSZip from 'jszip'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { EPUB_MAX_BYTES } from '../../shared/types/workbench'
import type {
  EpubDraftStageInput,
  EpubImageAssetInput,
  EpubMetadata,
  EpubOpenResult,
  EpubSavePatch,
  EpubSaveResult,
  EpubSearchMatch,
  EpubSpineItem,
  EpubTocItem,
  EpubTocLabelUpdate
} from '../../shared/types/epub'
import {
  WORKBENCH_EPUB_ASSET_QUERY,
  WORKBENCH_EPUB_EDITOR_RUNTIME,
  WORKBENCH_EPUB_EDITOR_STYLE,
  WORKBENCH_EPUB_HOST,
  WORKBENCH_EPUB_MODE_QUERY,
  WORKBENCH_EPUB_READER_RUNTIME,
  WORKBENCH_EPUB_READER_STYLE,
  buildEpubResourceUrl,
  injectEpubBridgeAssets
} from '../../shared/utils/epubRuntime'
import { assertSafePath, authorizeWorkspaceRoot, markWorkspaceSelfWrite } from './workbenchService'

const IDPF_FONT_OBFUSCATION_URI = 'http://www.idpf.org/2008/embedding'
const ADOBE_FONT_OBFUSCATION_URI = 'http://ns.adobe.com/pdf/enc#RC'

const MAX_ACTIVE_SESSIONS = 12
const MAX_SEARCH_MATCHES = 200
const MAX_IMAGE_BINARY_BYTES = 20 * 1024 * 1024
const BACKUP_KEEP = 3
const MTIME_TOLERANCE_MS = 2

const EPUB_IFRAME_CSP =
  "default-src 'none'; img-src workbench-file: data: blob:; style-src workbench-file: 'unsafe-inline'; font-src workbench-file: data:; media-src workbench-file:; script-src workbench-file:; frame-src 'none'; object-src 'none';"

const MIME_BY_EXT: Record<string, string> = {
  '.xhtml': 'application/xhtml+xml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.ncx': 'application/x-dtbncx+xml; charset=utf-8',
  '.opf': 'application/oebps-package+xml; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
}

const PRE_COMPRESSED_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.woff',
  '.woff2',
  '.mp3',
  '.m4a',
  '.mp4',
  '.webm'
])

interface ManifestItem {
  id: string
  href: string
  mediaType: string
  properties: string[]
}

interface EpubSession {
  token: string
  workspaceRoot: string
  relativePath: string
  absolutePath: string
  mtime: number
  size: number
  zip: JSZip
  opfPath: string
  opfDir: string
  opfXml: string
  version: string
  uniqueIdentifier: string
  encrypted: boolean
  obfuscatedEntries: Map<string, 'idpf' | 'adobe'>
  metadata: EpubMetadata
  coverManifestId: string | null
  coverPath: string | null
  navPath: string | null
  ncxPath: string | null
  manifestById: Map<string, ManifestItem>
  manifestByPath: Map<string, ManifestItem>
  spine: EpubSpineItem[]
  toc: EpubTocItem[]
  pageProgressionDirection: 'ltr' | 'rtl' | 'default'
  draftTextEntries: Map<string, string>
  draftBinaryEntries: Map<string, { bytes: Uint8Array; mediaType: string }>
}

const sessions = new Map<string, EpubSession>()

const xmlObjectParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  textNodeName: '#text',
  parseTagValue: false,
  trimValues: false
})

const xmlOrderParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  textNodeName: '#text',
  parseTagValue: false,
  trimValues: false
})

function touchSession(session: EpubSession): void {
  sessions.delete(session.token)
  sessions.set(session.token, session)
  while (sessions.size > MAX_ACTIVE_SESSIONS) {
    const oldest = sessions.keys().next().value
    if (!oldest) break
    sessions.delete(oldest)
  }
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

function textValueOf(node: unknown): string {
  if (typeof node === 'string') return node.trim()
  if (typeof node === 'number' || typeof node === 'boolean') return String(node)
  if (Array.isArray(node)) {
    return node.map(textValueOf).filter(Boolean).join(', ')
  }
  if (node && typeof node === 'object') {
    const rec = node as Record<string, unknown>
    if (typeof rec['#text'] === 'string') return rec['#text'].trim()
  }
  return ''
}

function allTextValuesOf(node: unknown): string[] {
  return asArray(node).map(textValueOf).filter(Boolean)
}

function safeDecodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

export function resolveZipPath(baseEntryPath: string, rawHref: string): { path: string; fragment: string | null } {
  const hashIdx = rawHref.indexOf('#')
  const fragment = hashIdx >= 0 ? safeDecodeUriComponent(rawHref.slice(hashIdx + 1)) || null : null
  const withoutHash = hashIdx >= 0 ? rawHref.slice(0, hashIdx) : rawHref
  const queryIdx = withoutHash.indexOf('?')
  const cleanHref = (queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash).replace(/\\/g, '/')

  const decodedSegments = cleanHref
    .split('/')
    .map((seg) => safeDecodeUriComponent(seg))

  const baseNormalized = baseEntryPath.replace(/\\/g, '/')
  const baseDirParts = baseNormalized.includes('/')
    ? baseNormalized.slice(0, baseNormalized.lastIndexOf('/')).split('/').filter(Boolean)
    : []

  const stack = cleanHref.startsWith('/') ? [] : [...baseDirParts]
  for (const seg of decodedSegments) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (stack.length > 0) stack.pop()
      continue
    }
    stack.push(seg)
  }

  return {
    path: stack.join('/'),
    fragment
  }
}

function findZipEntry(zip: JSZip, entryPath: string): JSZip.JSZipObject | null {
  const clean = entryPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!clean) return null
  const exact = zip.file(clean)
  if (exact && !exact.dir) return exact

  const decodedTarget = safeDecodeUriComponent(clean)
  const lowerTarget = decodedTarget.toLowerCase()
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue
    const name = entry.name.replace(/\\/g, '/')
    if (name === decodedTarget || safeDecodeUriComponent(name) === decodedTarget) {
      return entry
    }
    if (safeDecodeUriComponent(name).toLowerCase() === lowerTarget) {
      return entry
    }
  }
  return null
}

function resolveRelativeHref(fromFilePath: string, toFilePath: string): string {
  const fromDir = path.posix.dirname(fromFilePath.replace(/\\/g, '/'))
  const rel = path.posix.relative(fromDir === '.' ? '' : fromDir, toFilePath.replace(/\\/g, '/'))
  return rel
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
}

function mimeTypeForPath(entryPath: string, manifest?: Map<string, ManifestItem>): string {
  const item = manifest?.get(entryPath) ?? manifest?.get(entryPath.toLowerCase())
  if (item?.mediaType) {
    if (item.mediaType === 'application/xhtml+xml' || item.mediaType === 'text/html') {
      return `${item.mediaType}; charset=utf-8`
    }
    return item.mediaType
  }
  const ext = path.posix.extname(entryPath).toLowerCase()
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

function deobfuscateFontBytes(
  raw: Uint8Array,
  algorithm: 'idpf' | 'adobe',
  uniqueIdentifier: string
): Uint8Array {
  if (!uniqueIdentifier) return raw
  const out = new Uint8Array(raw)
  let key: Uint8Array
  let prefixLen: number
  if (algorithm === 'idpf') {
    const cleaned = uniqueIdentifier.replace(/\s+/g, '')
    key = createHash('sha1').update(cleaned, 'utf8').digest()
    prefixLen = Math.min(1040, out.length)
  } else {
    const hex = uniqueIdentifier.replace(/[^0-9a-fA-F]/g, '').slice(0, 32)
    if (hex.length < 32) return raw
    key = Buffer.from(hex, 'hex')
    prefixLen = Math.min(1024, out.length)
  }
  for (let i = 0; i < prefixLen; i += 1) {
    out[i] = out[i] ^ key[i % key.length]
  }
  return out
}

function parseEncryptionXml(xmlText: string): {
  encrypted: boolean
  obfuscatedEntries: Map<string, 'idpf' | 'adobe'>
} {
  const obfuscatedEntries = new Map<string, 'idpf' | 'adobe'>()
  let encrypted = false
  try {
    const parsed = xmlObjectParser.parse(xmlText) as Record<string, unknown>
    const encRoot = (parsed.encryption ?? parsed) as Record<string, unknown>
    const dataItems = asArray<Record<string, unknown>>(
      encRoot.EncryptedData as Record<string, unknown> | Record<string, unknown>[] | undefined
    )
    for (const item of dataItems) {
      const methodNode = item.EncryptionMethod as Record<string, unknown> | undefined
      const algo = String(methodNode?.['@_Algorithm'] ?? '')
      const cipherData = item.CipherData as Record<string, unknown> | undefined
      const cipherRef = cipherData?.CipherReference as Record<string, unknown> | undefined
      const uri = String(cipherRef?.['@_URI'] ?? '').trim()
      if (algo === IDPF_FONT_OBFUSCATION_URI) {
        if (uri) obfuscatedEntries.set(resolveZipPath('', uri).path, 'idpf')
      } else if (algo === ADOBE_FONT_OBFUSCATION_URI) {
        if (uri) obfuscatedEntries.set(resolveZipPath('', uri).path, 'adobe')
      } else {
        encrypted = true
      }
    }
  } catch {
    encrypted = true
  }
  return { encrypted, obfuscatedEntries }
}

type OrderNode = Record<string, unknown>

function orderNodeTag(node: OrderNode): string | null {
  for (const key of Object.keys(node)) {
    if (key !== ':@' && key !== '#text') return key
  }
  return null
}

function orderNodeAttrs(node: OrderNode): Record<string, string> {
  const raw = node[':@']
  if (!raw || typeof raw !== 'object') return {}
  return raw as Record<string, string>
}

function orderNodeText(children: OrderNode[]): string {
  const parts: string[] = []
  for (const child of children) {
    if (typeof child['#text'] === 'string') {
      parts.push(child['#text'])
      continue
    }
    const tag = orderNodeTag(child)
    if (!tag) continue
    const nested = child[tag]
    if (Array.isArray(nested)) {
      parts.push(orderNodeText(nested as OrderNode[]))
    }
  }
  return parts.join('').replace(/\s+/g, ' ').trim()
}

function findSpineIndex(spine: EpubSpineItem[], resolvedPath: string): number {
  const idx = spine.findIndex((item) => item.href === resolvedPath)
  if (idx >= 0) return idx
  const lower = resolvedPath.toLowerCase()
  return spine.findIndex((item) => item.href.toLowerCase() === lower)
}

function parseNavXhtmlToc(navXhtml: string, navPath: string, spine: EpubSpineItem[]): EpubTocItem[] {
  let seq = 0
  const walkOl = (olChildren: OrderNode[]): EpubTocItem[] => {
    const items: EpubTocItem[] = []
    for (const child of olChildren) {
      if (orderNodeTag(child) !== 'li') continue
      const liChildren = asArray(child.li as OrderNode[])
      let label = ''
      let rawHref = ''
      const subItems: EpubTocItem[] = []
      for (const liChild of liChildren) {
        const tag = orderNodeTag(liChild)
        if (!tag) continue
        if (tag === 'a' && !rawHref) {
          const attrs = orderNodeAttrs(liChild)
          rawHref = String(attrs['@_href'] ?? '').trim()
          label = orderNodeText(asArray(liChild.a as OrderNode[]))
        } else if (tag === 'span' && !label) {
          label = orderNodeText(asArray(liChild.span as OrderNode[]))
        } else if (tag === 'ol') {
          subItems.push(...walkOl(asArray(liChild.ol as OrderNode[])))
        }
      }
      if (label || rawHref) {
        const resolved = rawHref ? resolveZipPath(navPath, rawHref) : { path: '', fragment: null }
        const spineIndex = resolved.path ? findSpineIndex(spine, resolved.path) : -1
        items.push({
          id: `nav-${++seq}`,
          label: label || resolved.path || `章节 ${seq}`,
          href: resolved.path,
          fragment: resolved.fragment,
          spineIndex,
          children: subItems
        })
      } else if (subItems.length > 0) {
        items.push(...subItems)
      }
    }
    return items
  }

  const findTocNav = (nodes: OrderNode[]): OrderNode[] => {
    const navs: Array<{ priority: number; olNodes: OrderNode[] }> = []
    const visit = (list: OrderNode[]): void => {
      for (const node of list) {
        const tag = orderNodeTag(node)
        if (!tag) continue
        const children = asArray(node[tag] as OrderNode[])
        if (tag === 'nav') {
          const attrs = orderNodeAttrs(node)
          const typeVal = String(attrs['@_type'] ?? attrs['@_role'] ?? '').toLowerCase()
          const olNode = children.find((c) => orderNodeTag(c) === 'ol')
          if (olNode) {
            const priority = typeVal.includes('toc') || typeVal.includes('doc-toc') ? 0 : 1
            navs.push({ priority, olNodes: asArray(olNode.ol as OrderNode[]) })
          }
        }
        visit(children)
      }
    }
    visit(nodes)
    navs.sort((a, b) => a.priority - b.priority)
    return navs[0]?.olNodes ?? []
  }

  try {
    const tree = xmlOrderParser.parse(navXhtml) as OrderNode[]
    const olChildren = findTocNav(tree)
    return walkOl(olChildren)
  } catch {
    return []
  }
}

function parseNcxToc(ncxXml: string, ncxPath: string, spine: EpubSpineItem[]): EpubTocItem[] {
  let seq = 0
  const walkNavPoints = (rawPoints: unknown): EpubTocItem[] => {
    const items: EpubTocItem[] = []
    for (const point of asArray(rawPoints as Record<string, unknown>[])) {
      const labelNode = point.navLabel as Record<string, unknown> | undefined
      const label = textValueOf(labelNode?.text ?? '')
      const contentNode = point.content as Record<string, unknown> | undefined
      const rawSrc = String(contentNode?.['@_src'] ?? '').trim()
      const resolved = rawSrc ? resolveZipPath(ncxPath, rawSrc) : { path: '', fragment: null }
      const spineIndex = resolved.path ? findSpineIndex(spine, resolved.path) : -1
      const children = walkNavPoints(point.navPoint)
      items.push({
        id: String(point['@_id'] ?? `ncx-${++seq}`),
        label: label || resolved.path || `章节 ${seq}`,
        href: resolved.path,
        fragment: resolved.fragment,
        spineIndex,
        children
      })
    }
    return items
  }

  try {
    const parsed = xmlObjectParser.parse(ncxXml) as Record<string, unknown>
    const ncx = (parsed.ncx ?? parsed) as Record<string, unknown>
    const navMap = ncx.navMap as Record<string, unknown> | undefined
    return walkNavPoints(navMap?.navPoint)
  } catch {
    return []
  }
}

function applyTocLabelsToSpine(spine: EpubSpineItem[], toc: EpubTocItem[]): void {
  const labelBySpineIndex = new Map<number, string>()
  const walk = (items: EpubTocItem[]): void => {
    for (const item of items) {
      if (item.spineIndex >= 0 && !labelBySpineIndex.has(item.spineIndex) && item.label) {
        labelBySpineIndex.set(item.spineIndex, item.label)
      }
      if (item.children.length > 0) walk(item.children)
    }
  }
  walk(toc)
  for (const item of spine) {
    const tocLabel = labelBySpineIndex.get(item.index)
    if (tocLabel) {
      item.label = tocLabel
    } else {
      const base = path.posix.basename(item.href, path.posix.extname(item.href))
      item.label = base || `第 ${item.index + 1} 章`
    }
  }
}

async function parseEpubSessionFromBuffer(params: {
  token: string
  workspaceRoot: string
  relativePath: string
  absolutePath: string
  mtime: number
  size: number
  buffer: Buffer | Uint8Array
}): Promise<EpubSession> {
  const zip = await JSZip.loadAsync(params.buffer, { createFolders: false })

  let encrypted = false
  let obfuscatedEntries = new Map<string, 'idpf' | 'adobe'>()
  const encEntry = findZipEntry(zip, 'META-INF/encryption.xml')
  if (encEntry) {
    const encResult = parseEncryptionXml(await encEntry.async('string'))
    encrypted = encResult.encrypted
    obfuscatedEntries = encResult.obfuscatedEntries
  }

  let opfPath = ''
  const containerEntry = findZipEntry(zip, 'META-INF/container.xml')
  if (containerEntry) {
    const containerParsed = xmlObjectParser.parse(await containerEntry.async('string')) as Record<
      string,
      unknown
    >
    const container = (containerParsed.container ?? containerParsed) as Record<string, unknown>
    const rootfiles = (container.rootfiles as Record<string, unknown> | undefined)?.rootfile
    const firstRoot = asArray<Record<string, unknown>>(
      rootfiles as Record<string, unknown> | Record<string, unknown>[] | undefined
    )[0]
    if (firstRoot?.['@_full-path']) {
      opfPath = resolveZipPath('', String(firstRoot['@_full-path'])).path
    }
  }
  if (!opfPath) {
    const fallbackOpf = Object.values(zip.files).find(
      (entry) => !entry.dir && entry.name.toLowerCase().endsWith('.opf')
    )
    if (!fallbackOpf) throw new Error('无效的 EPUB 文件：缺少 OPF 包描述文件')
    opfPath = fallbackOpf.name.replace(/\\/g, '/')
  }

  const opfEntry = findZipEntry(zip, opfPath)
  if (!opfEntry) throw new Error(`无效的 EPUB 文件：找不到 OPF (${opfPath})`)
  const opfXml = await opfEntry.async('string')
  const opfParsed = xmlObjectParser.parse(opfXml) as Record<string, unknown>
  const pkg = (opfParsed.package ?? opfParsed) as Record<string, unknown>
  const version = String(pkg['@_version'] ?? '3.0')
  const uniqueIdAttr = String(pkg['@_unique-identifier'] ?? '').trim()

  const metaNode = (pkg.metadata ?? {}) as Record<string, unknown>
  let uniqueIdentifier = ''
  const identifierNodes = asArray(metaNode.identifier as unknown)
  for (const idNode of identifierNodes) {
    if (idNode && typeof idNode === 'object') {
      const rec = idNode as Record<string, unknown>
      if (uniqueIdAttr && String(rec['@_id'] ?? '') === uniqueIdAttr) {
        uniqueIdentifier = textValueOf(rec)
        break
      }
    }
  }
  if (!uniqueIdentifier) {
    uniqueIdentifier = textValueOf(identifierNodes[0])
  }

  const metadata: EpubMetadata = {
    title: textValueOf(metaNode.title) || path.basename(params.relativePath, '.epub'),
    creator: allTextValuesOf(metaNode.creator).join(', '),
    language: textValueOf(metaNode.language),
    publisher: textValueOf(metaNode.publisher),
    description: textValueOf(metaNode.description),
    identifier: uniqueIdentifier,
    date: textValueOf(metaNode.date),
    rights: textValueOf(metaNode.rights),
    subjects: allTextValuesOf(metaNode.subject)
  }

  let metaCoverId: string | null = null
  for (const metaItem of asArray(metaNode.meta as Record<string, unknown>[])) {
    if (String(metaItem['@_name'] ?? '').toLowerCase() === 'cover' && metaItem['@_content']) {
      metaCoverId = String(metaItem['@_content'])
      break
    }
  }

  const manifestById = new Map<string, ManifestItem>()
  const manifestByPath = new Map<string, ManifestItem>()
  const manifestNode = (pkg.manifest ?? {}) as Record<string, unknown>
  let coverManifestId: string | null = null
  let coverPath: string | null = null
  let navPath: string | null = null
  let ncxPath: string | null = null

  for (const rawItem of asArray(manifestNode.item as Record<string, unknown>[])) {
    const id = String(rawItem['@_id'] ?? '').trim()
    const rawHref = String(rawItem['@_href'] ?? '').trim()
    const mediaType = String(rawItem['@_media-type'] ?? '').trim()
    const props = String(rawItem['@_properties'] ?? '')
      .split(/\s+/)
      .filter(Boolean)
    if (!id || !rawHref) continue
    const resolvedHref = resolveZipPath(opfPath, rawHref).path
    const item: ManifestItem = { id, href: resolvedHref, mediaType, properties: props }
    manifestById.set(id, item)
    manifestByPath.set(resolvedHref, item)
    manifestByPath.set(resolvedHref.toLowerCase(), item)

    if (props.includes('cover-image') && !coverPath) {
      coverManifestId = id
      coverPath = resolvedHref
    }
    if (props.includes('nav') && !navPath) {
      navPath = resolvedHref
    }
    if (mediaType === 'application/x-dtbncx+xml' && !ncxPath) {
      ncxPath = resolvedHref
    }
  }

  if (!coverPath && metaCoverId) {
    const metaCoverItem = manifestById.get(metaCoverId)
    if (metaCoverItem) {
      coverManifestId = metaCoverItem.id
      coverPath = metaCoverItem.href
    }
  }
  if (!coverPath) {
    for (const item of manifestById.values()) {
      if (item.mediaType.startsWith('image/') && /cover/i.test(item.id + ' ' + item.href)) {
        coverManifestId = item.id
        coverPath = item.href
        break
      }
    }
  }

  const spineNode = (pkg.spine ?? {}) as Record<string, unknown>
  const spineTocId = String(spineNode['@_toc'] ?? '').trim()
  if (spineTocId && manifestById.has(spineTocId)) {
    ncxPath = manifestById.get(spineTocId)!.href
  }
  const rawDirection = String(spineNode['@_page-progression-direction'] ?? 'default').toLowerCase()
  const pageProgressionDirection: 'ltr' | 'rtl' | 'default' =
    rawDirection === 'ltr' || rawDirection === 'rtl' ? rawDirection : 'default'

  const spine: EpubSpineItem[] = []
  for (const itemref of asArray(spineNode.itemref as Record<string, unknown>[])) {
    const idref = String(itemref['@_idref'] ?? '').trim()
    const manifestItem = manifestById.get(idref)
    if (!manifestItem) continue
    const linear = String(itemref['@_linear'] ?? 'yes').toLowerCase() !== 'no'
    spine.push({
      index: spine.length,
      id: manifestItem.id,
      href: manifestItem.href,
      mediaType: manifestItem.mediaType || 'application/xhtml+xml',
      linear,
      label: ''
    })
  }

  let toc: EpubTocItem[] = []
  if (navPath) {
    const navEntry = findZipEntry(zip, navPath)
    if (navEntry) {
      toc = parseNavXhtmlToc(await navEntry.async('string'), navPath, spine)
    }
  }
  if (toc.length === 0 && ncxPath) {
    const ncxEntry = findZipEntry(zip, ncxPath)
    if (ncxEntry) {
      toc = parseNcxToc(await ncxEntry.async('string'), ncxPath, spine)
    }
  }
  applyTocLabelsToSpine(spine, toc)
  if (toc.length === 0) {
    toc = spine.map((item) => ({
      id: `spine-${item.index}`,
      label: item.label,
      href: item.href,
      fragment: null,
      spineIndex: item.index,
      children: []
    }))
  }

  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : ''
  return {
    token: params.token,
    workspaceRoot: params.workspaceRoot,
    relativePath: params.relativePath,
    absolutePath: params.absolutePath,
    mtime: params.mtime,
    size: params.size,
    zip,
    opfPath,
    opfDir,
    opfXml,
    version,
    uniqueIdentifier,
    encrypted,
    obfuscatedEntries,
    metadata,
    coverManifestId,
    coverPath,
    navPath,
    ncxPath,
    manifestById,
    manifestByPath,
    spine,
    toc,
    pageProgressionDirection,
    draftTextEntries: new Map(),
    draftBinaryEntries: new Map()
  }
}

function toOpenResult(session: EpubSession): EpubOpenResult {
  return {
    sessionToken: session.token,
    mtime: session.mtime,
    size: session.size,
    version: session.version,
    opfPath: session.opfPath,
    navPath: session.navPath,
    ncxPath: session.ncxPath,
    encrypted: session.encrypted,
    hasFontObfuscation: session.obfuscatedEntries.size > 0,
    metadata: session.metadata,
    coverPath: session.coverPath,
    coverUrl: session.coverPath ? buildEpubResourceUrl(session.token, session.coverPath) : null,
    spine: session.spine,
    toc: session.toc,
    pageProgressionDirection: session.pageProgressionDirection
  }
}

export async function openEpub(workspaceRoot: string, relativePath: string): Promise<EpubOpenResult> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  if (path.extname(safePath).toLowerCase() !== '.epub') {
    throw new Error('仅支持打开 .epub 文件')
  }
  const fileStat = await stat(safePath)
  if (fileStat.isDirectory()) throw new Error('目标是目录，无法作为电子书打开')
  if (fileStat.size > EPUB_MAX_BYTES) {
    throw new Error('EPUB 文件超过 100MB 预览上限，请在系统阅读器中打开')
  }
  authorizeWorkspaceRoot(workspaceRoot)

  const buffer = await readFile(safePath)
  const token = randomBytes(16).toString('hex')
  const session = await parseEpubSessionFromBuffer({
    token,
    workspaceRoot,
    relativePath,
    absolutePath: safePath,
    mtime: fileStat.mtimeMs,
    size: fileStat.size,
    buffer
  })
  touchSession(session)
  return toOpenResult(session)
}

export async function closeEpub(sessionToken: string): Promise<{ closed: boolean }> {
  return { closed: sessions.delete(sessionToken) }
}

function getSessionOrThrow(sessionToken: string): EpubSession {
  const session = sessions.get(sessionToken)
  if (!session) throw new Error('EPUB 会话已失效，请重新打开文件')
  touchSession(session)
  return session
}

async function readSessionEntryText(session: EpubSession, entryPath: string): Promise<string | null> {
  const normalized = resolveZipPath('', entryPath).path
  if (session.draftTextEntries.has(normalized)) {
    return session.draftTextEntries.get(normalized)!
  }
  const entry = findZipEntry(session.zip, normalized)
  if (!entry) return null
  return entry.async('string')
}

async function readSessionEntryBytes(
  session: EpubSession,
  entryPath: string
): Promise<{ bytes: Uint8Array; mediaType: string } | null> {
  const normalized = resolveZipPath('', entryPath).path
  const draftBin = session.draftBinaryEntries.get(normalized)
  if (draftBin) {
    return draftBin
  }
  if (session.draftTextEntries.has(normalized)) {
    const text = session.draftTextEntries.get(normalized)!
    return {
      bytes: Buffer.from(text, 'utf8'),
      mediaType: mimeTypeForPath(normalized, session.manifestByPath)
    }
  }
  const entry = findZipEntry(session.zip, normalized)
  if (!entry) return null
  let bytes = await entry.async('uint8array')
  const obf = session.obfuscatedEntries.get(normalized) ?? session.obfuscatedEntries.get(entry.name)
  if (obf) {
    bytes = deobfuscateFontBytes(bytes, obf, session.uniqueIdentifier)
  }
  return {
    bytes,
    mediaType: mimeTypeForPath(normalized, session.manifestByPath)
  }
}

export async function handleWorkbenchEpubProtocolRequest(request: Request): Promise<Response> {
  let requestUrl: URL
  try {
    requestUrl = new URL(request.url)
  } catch {
    return new Response('Bad Request', { status: 400 })
  }
  if (requestUrl.hostname !== WORKBENCH_EPUB_HOST) {
    return new Response('Not Found', { status: 404 })
  }

  const rawSegments = requestUrl.pathname.replace(/^\/+/, '').split('/')
  const token = safeDecodeUriComponent(rawSegments.shift() || '')
  const session = sessions.get(token)
  if (!session) {
    return new Response('EPUB session expired', { status: 403 })
  }
  touchSession(session)

  const assetKind = requestUrl.searchParams.get(WORKBENCH_EPUB_ASSET_QUERY)
  if (assetKind === 'reader-runtime') {
    return new Response(WORKBENCH_EPUB_READER_RUNTIME, {
      headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }
    })
  }
  if (assetKind === 'reader-style') {
    return new Response(WORKBENCH_EPUB_READER_STYLE, {
      headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' }
    })
  }
  if (assetKind === 'editor-runtime') {
    return new Response(WORKBENCH_EPUB_EDITOR_RUNTIME, {
      headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }
    })
  }
  if (assetKind === 'editor-style') {
    return new Response(WORKBENCH_EPUB_EDITOR_STYLE, {
      headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' }
    })
  }

  const entryPath = rawSegments
    .filter((seg) => seg.length > 0 && seg !== '.')
    .map((seg) => safeDecodeUriComponent(seg))
    .join('/')
  if (!entryPath || entryPath.split('/').includes('..')) {
    return new Response('Forbidden', { status: 403 })
  }

  const mode = requestUrl.searchParams.get(WORKBENCH_EPUB_MODE_QUERY)
  if (mode === 'read' || mode === 'edit') {
    const xhtml = await readSessionEntryText(session, entryPath)
    if (xhtml === null) {
      return new Response('Chapter not found', { status: 404 })
    }
    const styleUrl = buildEpubResourceUrl(session.token, '', {
      [WORKBENCH_EPUB_ASSET_QUERY]: mode === 'edit' ? 'editor-style' : 'reader-style'
    })
    const runtimeUrl = buildEpubResourceUrl(session.token, '', {
      [WORKBENCH_EPUB_ASSET_QUERY]: mode === 'edit' ? 'editor-runtime' : 'reader-runtime'
    })
    const injected = injectEpubBridgeAssets(xhtml, styleUrl, runtimeUrl, mode)
    return new Response(injected, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': EPUB_IFRAME_CSP
      }
    })
  }

  const loaded = await readSessionEntryBytes(session, entryPath)
  if (!loaded) {
    return new Response('Asset not found', { status: 404 })
  }
  const bodyBytes = new Uint8Array(loaded.bytes)
  return new Response(bodyBytes, {
    headers: {
      'content-type': loaded.mediaType,
      'cache-control': 'no-store'
    }
  })
}

const BASIC_ENTITY_MAP: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  mdash: '—',
  ndash: '–',
  hellip: '…',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’'
}

function extractPlainTextFromXhtml(xhtml: string): string {
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(xhtml)
  const source = bodyMatch ? bodyMatch[1] : xhtml
  return source
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (_m, entity: string) => {
      if (entity.startsWith('#x') || entity.startsWith('#X')) {
        const cp = Number.parseInt(entity.slice(2), 16)
        return Number.isFinite(cp) ? String.fromCodePoint(cp) : ' '
      }
      if (entity.startsWith('#')) {
        const cp = Number.parseInt(entity.slice(1), 10)
        return Number.isFinite(cp) ? String.fromCodePoint(cp) : ' '
      }
      return BASIC_ENTITY_MAP[entity] ?? ' '
    })
    .replace(/\s+/g, ' ')
    .trim()
}

export async function searchEpub(sessionToken: string, query: string): Promise<EpubSearchMatch[]> {
  const session = getSessionOrThrow(sessionToken)
  const trimmed = query.trim()
  if (!trimmed) return []
  const lowerQuery = trimmed.toLowerCase()
  const matches: EpubSearchMatch[] = []

  for (const item of session.spine) {
    const xhtml = await readSessionEntryText(session, item.href)
    if (!xhtml) continue
    const plain = extractPlainTextFromXhtml(xhtml)
    if (!plain) continue
    const lowerPlain = plain.toLowerCase()

    let pos = lowerPlain.indexOf(lowerQuery)
    let chapterMatchIdx = 0
    while (pos !== -1) {
      const start = Math.max(0, pos - 36)
      const end = Math.min(plain.length, pos + trimmed.length + 44)
      const prefix = start > 0 ? '…' : ''
      const suffix = end < plain.length ? '…' : ''
      matches.push({
        spineIndex: item.index,
        chapterLabel: item.label,
        href: item.href,
        snippet: `${prefix}${plain.slice(start, end)}${suffix}`,
        matchIndexInChapter: chapterMatchIdx
      })
      if (matches.length >= MAX_SEARCH_MATCHES) {
        return matches
      }
      chapterMatchIdx += 1
      pos = lowerPlain.indexOf(lowerQuery, pos + Math.max(1, trimmed.length))
    }
  }
  return matches
}

export async function readEpubEntryText(sessionToken: string, entryPath: string): Promise<string> {
  const session = getSessionOrThrow(sessionToken)
  const text = await readSessionEntryText(session, entryPath)
  if (text === null) throw new Error(`找不到章节条目：${entryPath}`)
  return text
}

export async function readEpubEntryBinary(
  sessionToken: string,
  entryPath: string
): Promise<{ bytes: Uint8Array; mediaType: string }> {
  const session = getSessionOrThrow(sessionToken)
  const loaded = await readSessionEntryBytes(session, entryPath)
  if (!loaded) throw new Error(`找不到资源条目：${entryPath}`)
  if (loaded.bytes.byteLength > MAX_IMAGE_BINARY_BYTES) {
    throw new Error('图片资源超过 20MB 预览上限')
  }
  return loaded
}

export async function stageEpubDraft(input: EpubDraftStageInput): Promise<{ staged: boolean }> {
  const session = getSessionOrThrow(input.sessionToken)
  if (input.chapters) {
    for (const chapter of input.chapters) {
      const key = resolveZipPath('', chapter.href).path
      if (key) session.draftTextEntries.set(key, chapter.xhtml)
    }
  }
  if (input.addedImages) {
    for (const img of input.addedImages) {
      const key = resolveZipPath('', img.entryPath).path
      if (key) {
        session.draftBinaryEntries.set(key, {
          bytes: new Uint8Array(img.bytes),
          mediaType: img.mediaType
        })
      }
    }
  }
  return { staged: true }
}

export async function clearEpubDraft(sessionToken: string): Promise<{ cleared: boolean }> {
  const session = sessions.get(sessionToken)
  if (!session) return { cleared: false }
  session.draftTextEntries.clear()
  session.draftBinaryEntries.clear()
  return { cleared: true }
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeXmlAttrValue(value: string): string {
  return escapeXmlText(value).replace(/"/g, '&quot;')
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function patchOpfMetadata(opfXml: string, patch: Partial<EpubMetadata>): string {
  const metaMatch = /<([a-zA-Z0-9_-]+:)?metadata\b[^>]*>[\s\S]*?<\/\1?metadata\s*>/i.exec(opfXml)
  if (!metaMatch) return opfXml

  let metaBlock = metaMatch[0]
  const dcFields: Array<{ key: keyof EpubMetadata; tag: string }> = [
    { key: 'title', tag: 'title' },
    { key: 'creator', tag: 'creator' },
    { key: 'language', tag: 'language' },
    { key: 'publisher', tag: 'publisher' },
    { key: 'description', tag: 'description' },
    { key: 'rights', tag: 'rights' }
  ]

  for (const field of dcFields) {
    const nextRaw = patch[field.key]
    if (typeof nextRaw !== 'string') continue
    const nextText = escapeXmlText(nextRaw)
    const tagRe = new RegExp(
      `(<(?:[a-zA-Z0-9_-]+:)?${field.tag}\\b[^>]*>)[\\s\\S]*?(<\\/(?:[a-zA-Z0-9_-]+:)?${field.tag}\\s*>)`,
      'i'
    )
    if (tagRe.test(metaBlock)) {
      metaBlock = metaBlock.replace(tagRe, (_m, open: string, close: string) => `${open}${nextText}${close}`)
    } else if (nextRaw.trim().length > 0) {
      const insertTag = `    <dc:${field.tag}>${nextText}</dc:${field.tag}>\n`
      metaBlock = metaBlock.replace(/(<\/(?:[a-zA-Z0-9_-]+:)?metadata\s*>)/i, `${insertTag}$1`)
    }
  }

  return (
    opfXml.slice(0, metaMatch.index) +
    metaBlock +
    opfXml.slice(metaMatch.index + metaMatch[0].length)
  )
}

function allocateManifestId(existingIds: Set<string>, prefix: string): string {
  let idx = 1
  while (existingIds.has(`${prefix}-${idx}`)) {
    idx += 1
  }
  const id = `${prefix}-${idx}`
  existingIds.add(id)
  return id
}

function patchOpfManifestAndCover(params: {
  opfXml: string
  opfPath: string
  existingManifestById: Map<string, ManifestItem>
  existingManifestByPath: Map<string, ManifestItem>
  addedImages: EpubImageAssetInput[]
  newCoverEntryPath: string | null
  newCoverMediaType: string | null
  existingCoverManifestId: string | null
}): string {
  let nextOpf = params.opfXml
  const existingIds = new Set(params.existingManifestById.keys())
  const manifestAdditions: string[] = []

  for (const img of params.addedImages) {
    const cleanPath = resolveZipPath('', img.entryPath).path
    if (!cleanPath || params.existingManifestByPath.has(cleanPath)) continue
    const id = allocateManifestId(existingIds, 'meb-img')
    const href = resolveRelativeHref(params.opfPath, cleanPath)
    manifestAdditions.push(
      `    <item id="${escapeXmlAttrValue(id)}" href="${escapeXmlAttrValue(href)}" media-type="${escapeXmlAttrValue(img.mediaType)}" />`
    )
  }

  let finalCoverId = params.existingCoverManifestId
  if (params.newCoverEntryPath && params.newCoverMediaType) {
    const coverHref = resolveRelativeHref(params.opfPath, params.newCoverEntryPath)
    if (finalCoverId && params.existingManifestById.has(finalCoverId)) {
      const escapedId = escapeRegex(finalCoverId)
      const itemRe = new RegExp(`<item\\b[^>]*\\bid=["']${escapedId}["'][^>]*\\/?>`, 'i')
      if (itemRe.test(nextOpf)) {
        nextOpf = nextOpf.replace(itemRe, (tag) => {
          let updated = tag.replace(/\bhref=["'][^"']*["']/i, `href="${escapeXmlAttrValue(coverHref)}"`)
          updated = updated.replace(
            /\bmedia-type=["'][^"']*["']/i,
            `media-type="${escapeXmlAttrValue(params.newCoverMediaType!)}"`
          )
          return updated
        })
      } else {
        manifestAdditions.push(
          `    <item id="${escapeXmlAttrValue(finalCoverId)}" href="${escapeXmlAttrValue(coverHref)}" media-type="${escapeXmlAttrValue(params.newCoverMediaType)}" properties="cover-image" />`
        )
      }
    } else {
      finalCoverId = allocateManifestId(existingIds, 'cover-image')
      manifestAdditions.push(
        `    <item id="${escapeXmlAttrValue(finalCoverId)}" href="${escapeXmlAttrValue(coverHref)}" media-type="${escapeXmlAttrValue(params.newCoverMediaType)}" properties="cover-image" />`
      )
      const metaCoverRe = /<meta\b[^>]*\bname=["']cover["'][^>]*\/?>/i
      if (metaCoverRe.test(nextOpf)) {
        nextOpf = nextOpf.replace(metaCoverRe, `<meta name="cover" content="${escapeXmlAttrValue(finalCoverId)}" />`)
      } else {
        nextOpf = nextOpf.replace(
          /(<\/(?:[a-zA-Z0-9_-]+:)?metadata\s*>)/i,
          `    <meta name="cover" content="${escapeXmlAttrValue(finalCoverId)}" />\n$1`
        )
      }
    }
  }

  if (manifestAdditions.length > 0) {
    nextOpf = nextOpf.replace(
      /(<\/(?:[a-zA-Z0-9_-]+:)?manifest\s*>)/i,
      `${manifestAdditions.join('\n')}\n  $1`
    )
  }

  return nextOpf
}

function patchNavXhtmlLabels(
  navXhtml: string,
  navPath: string,
  updates: EpubTocLabelUpdate[]
): string {
  return navXhtml.replace(
    /(<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>)([\s\S]*?)(<\/a\s*>)/gi,
    (full, openTag: string, rawHref: string, inner: string, closeTag: string) => {
      const resolved = resolveZipPath(navPath, rawHref)
      const hit = updates.find(
        (u) => u.href === resolved.path && (u.fragment ?? null) === (resolved.fragment ?? null)
      )
      if (!hit) return full
      if (/<[a-zA-Z]/.test(inner)) {
        // 嵌套 span 的场景尽量保留标签只换末段文本，否则直接替换文本
        return `${openTag}${escapeXmlText(hit.label)}${closeTag}`
      }
      return `${openTag}${escapeXmlText(hit.label)}${closeTag}`
    }
  )
}

function patchNcxLabels(ncxXml: string, ncxPath: string, updates: EpubTocLabelUpdate[]): string {
  return ncxXml.replace(
    /(<navLabel\b[^>]*>\s*<text\b[^>]*>)([\s\S]*?)(<\/text\s*>\s*<\/navLabel\s*>\s*<content\b[^>]*\bsrc=["']([^"']+)["'][^>]*\/?>)/gi,
    (full, openText: string, _oldText: string, rest: string, rawSrc: string) => {
      const resolved = resolveZipPath(ncxPath, rawSrc)
      const hit = updates.find(
        (u) => u.href === resolved.path && (u.fragment ?? null) === (resolved.fragment ?? null)
      )
      if (!hit) return full
      return `${openText}${escapeXmlText(hit.label)}${rest}`
    }
  )
}

function validateXmlOrThrow(label: string, xml: string): void {
  const result = XMLValidator.validate(xml)
  if (result !== true) {
    const err = result.err
    throw new Error(`${label} XML/XHTML 语法错误（第 ${err.line} 行第 ${err.col} 列）：${err.msg}`)
  }
}

async function backupEpubOriginal(
  workspaceRoot: string,
  relativePath: string,
  absolutePath: string
): Promise<void> {
  try {
    const backupDir = path.join(workspaceRoot, '.multideck', 'office-backup')
    await mkdir(backupDir, { recursive: true })
    const safeName = relativePath.replace(/[\\/:*?"<>|]/g, '__')
    const stamp = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const stampText = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`
    const target = path.join(backupDir, `${safeName}.${stampText}.epub`)
    const diskBytes = await readFile(absolutePath).catch(() => null)
    const existing = (await readdir(backupDir).catch(() => [] as string[]))
      .filter((name) => name.startsWith(`${safeName}.`) && name.endsWith('.epub'))
      .sort()
    if (diskBytes && existing.length > 0) {
      const newest = await readFile(path.join(backupDir, existing[existing.length - 1])).catch(() => null)
      if (newest && newest.equals(diskBytes)) {
        return
      }
    }
    await copyFile(absolutePath, target)
    const after = (await readdir(backupDir).catch(() => [] as string[]))
      .filter((name) => name.startsWith(`${safeName}.`) && name.endsWith('.epub'))
      .sort()
    for (const stale of after.slice(0, Math.max(0, after.length - BACKUP_KEEP))) {
      await rm(path.join(backupDir, stale), { force: true }).catch(() => undefined)
    }
  } catch {
    // 备份失败不阻塞用户保存
  }
}

async function writeEpubBytesAtomic(
  absolutePath: string,
  workspaceRoot: string,
  bytes: Uint8Array
): Promise<{ mtime: number; size: number }> {
  markWorkspaceSelfWrite(workspaceRoot)
  const parentDir = path.dirname(absolutePath)
  await mkdir(parentDir, { recursive: true })
  const tempFile = path.join(parentDir, `.${path.basename(absolutePath)}.${randomUUID()}.tmp`)
  try {
    await writeFile(tempFile, bytes)
    await rename(tempFile, absolutePath)
  } catch (err) {
    try {
      await writeFile(absolutePath, bytes)
    } catch {
      throw err
    }
  } finally {
    await rm(tempFile, { force: true }).catch(() => undefined)
  }
  const fileStat = await stat(absolutePath)
  return { mtime: fileStat.mtimeMs, size: fileStat.size }
}

function extensionFromMediaType(mediaType: string, fallbackName: string): string {
  const fromName = path.posix.extname(fallbackName).toLowerCase()
  if (fromName) return fromName
  if (mediaType.includes('png')) return '.png'
  if (mediaType.includes('webp')) return '.webp'
  if (mediaType.includes('gif')) return '.gif'
  if (mediaType.includes('svg')) return '.svg'
  return '.jpg'
}

function resolveExistingZipKey(zip: JSZip, posixPath: string): string {
  return findZipEntry(zip, posixPath)?.name.replace(/\\/g, '/').replace(/^\/+/, '') ?? posixPath
}

export async function saveEpub(patch: EpubSavePatch): Promise<EpubSaveResult> {
  const absolutePath = await assertSafePath(patch.workspaceRoot, patch.relativePath)
  if (path.extname(absolutePath).toLowerCase() !== '.epub') {
    throw new Error('仅支持保存 .epub 文件')
  }
  const session = getSessionOrThrow(patch.sessionToken)
  if (session.encrypted) {
    throw new Error('受 DRM 保护的加密 EPUB 禁止修改')
  }

  let diskStat: { mtime: number; size: number } | null = null
  try {
    const info = await stat(absolutePath)
    diskStat = { mtime: info.mtimeMs, size: info.size }
  } catch {
    diskStat = null
  }
  if (!patch.force && diskStat) {
    if (Math.abs(diskStat.mtime - patch.baseMtime) > MTIME_TOLERANCE_MS) {
      return { conflict: true, diskMtime: diskStat.mtime, diskSize: diskStat.size }
    }
  }

  const textOverrides = new Map<string, string>()
  const binaryOverrides = new Map<string, Uint8Array>()

  // 1. 章节 XHTML 校验与收集
  for (const ch of patch.chapterUpdates ?? []) {
    const cleanPath = resolveZipPath('', ch.href).path
    if (!cleanPath) continue
    validateXmlOrThrow(`章节 ${cleanPath}`, ch.xhtml)
    textOverrides.set(resolveExistingZipKey(session.zip, cleanPath), ch.xhtml)
  }

  // 2. 新增插图收集
  const addedImages = patch.addedImages ?? []
  for (const img of addedImages) {
    const cleanPath = resolveZipPath('', img.entryPath).path
    if (!cleanPath) continue
    binaryOverrides.set(resolveExistingZipKey(session.zip, cleanPath), new Uint8Array(img.bytes))
  }

  // 3. 封面替换收集
  let newCoverEntryPath: string | null = null
  let newCoverMediaType: string | null = null
  if (patch.coverReplacement) {
    const ext = extensionFromMediaType(patch.coverReplacement.mediaType, patch.coverReplacement.fileName)
    if (session.coverPath) {
      const dir = path.posix.dirname(session.coverPath)
      const base = path.posix.basename(session.coverPath, path.posix.extname(session.coverPath))
      newCoverEntryPath = dir === '.' ? `${base}${ext}` : `${dir}/${base}${ext}`
    } else {
      newCoverEntryPath = session.opfDir ? `${session.opfDir}/Images/cover${ext}` : `Images/cover${ext}`
    }
    newCoverMediaType = patch.coverReplacement.mediaType || 'image/jpeg'
    binaryOverrides.set(
      resolveExistingZipKey(session.zip, newCoverEntryPath),
      new Uint8Array(patch.coverReplacement.bytes)
    )
  }

  // 4. OPF 外科补丁
  let nextOpf = session.opfXml
  if (patch.metadata) {
    nextOpf = patchOpfMetadata(nextOpf, patch.metadata)
  }
  if (addedImages.length > 0 || newCoverEntryPath) {
    nextOpf = patchOpfManifestAndCover({
      opfXml: nextOpf,
      opfPath: session.opfPath,
      existingManifestById: session.manifestById,
      existingManifestByPath: session.manifestByPath,
      addedImages,
      newCoverEntryPath,
      newCoverMediaType,
      existingCoverManifestId: session.coverManifestId
    })
  }
  if (nextOpf !== session.opfXml) {
    validateXmlOrThrow('OPF 清单', nextOpf)
    textOverrides.set(resolveExistingZipKey(session.zip, session.opfPath), nextOpf)
  }

  // 5. 目录标签补丁
  const tocUpdates = patch.tocLabelUpdates ?? []
  if (tocUpdates.length > 0) {
    if (session.navPath) {
      const navEntry = findZipEntry(session.zip, session.navPath)
      if (navEntry) {
        const navOriginal = await navEntry.async('string')
        const nextNav = patchNavXhtmlLabels(navOriginal, session.navPath, tocUpdates)
        if (nextNav !== navOriginal) {
          validateXmlOrThrow('EPUB3 目录 (nav.xhtml)', nextNav)
          textOverrides.set(resolveExistingZipKey(session.zip, session.navPath), nextNav)
        }
      }
    }
    if (session.ncxPath) {
      const ncxEntry = findZipEntry(session.zip, session.ncxPath)
      if (ncxEntry) {
        const ncxOriginal = await ncxEntry.async('string')
        const nextNcx = patchNcxLabels(ncxOriginal, session.ncxPath, tocUpdates)
        if (nextNcx !== ncxOriginal) {
          validateXmlOrThrow('EPUB2 目录 (toc.ncx)', nextNcx)
          textOverrides.set(resolveExistingZipKey(session.zip, session.ncxPath), nextNcx)
        }
      }
    }
  }

  if (textOverrides.size === 0 && binaryOverrides.size === 0) {
    return {
      written: true,
      skipped: true,
      mtime: diskStat?.mtime ?? patch.baseMtime,
      size: diskStat?.size ?? session.size,
      sessionToken: session.token,
      coverPath: session.coverPath,
      coverUrl: session.coverPath ? buildEpubResourceUrl(session.token, session.coverPath) : null,
      metadata: session.metadata,
      toc: session.toc,
      spine: session.spine
    }
  }

  // 6. OCF 合规重建 ZIP：mimetype 首条 STORE 且无 extra field
  const outZip = new JSZip()
  outZip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })

  const writtenPaths = new Set<string>(['mimetype'])
  const oldCoverKey = session.coverPath ? resolveExistingZipKey(session.zip, session.coverPath) : null
  const newCoverKey = newCoverEntryPath ? resolveExistingZipKey(session.zip, newCoverEntryPath) : null
  const oldCoverToDrop = oldCoverKey && newCoverKey && newCoverKey !== oldCoverKey ? oldCoverKey : null

  for (const entry of Object.values(session.zip.files)) {
    if (entry.dir) continue
    const cleanName = entry.name.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!cleanName || cleanName === 'mimetype' || cleanName === oldCoverToDrop) continue
    writtenPaths.add(cleanName)

    if (textOverrides.has(cleanName)) {
      outZip.file(cleanName, textOverrides.get(cleanName)!, { compression: 'DEFLATE' })
    } else if (binaryOverrides.has(cleanName)) {
      const ext = path.posix.extname(cleanName).toLowerCase()
      outZip.file(cleanName, binaryOverrides.get(cleanName)!, {
        compression: PRE_COMPRESSED_EXTS.has(ext) ? 'STORE' : 'DEFLATE'
      })
    } else {
      const rawBytes = await entry.async('uint8array')
      const ext = path.posix.extname(cleanName).toLowerCase()
      outZip.file(cleanName, rawBytes, {
        compression: PRE_COMPRESSED_EXTS.has(ext) ? 'STORE' : 'DEFLATE'
      })
    }
  }

  for (const [cleanName, text] of textOverrides.entries()) {
    if (writtenPaths.has(cleanName)) continue
    writtenPaths.add(cleanName)
    outZip.file(cleanName, text, { compression: 'DEFLATE' })
  }
  for (const [cleanName, bytes] of binaryOverrides.entries()) {
    if (writtenPaths.has(cleanName)) continue
    writtenPaths.add(cleanName)
    const ext = path.posix.extname(cleanName).toLowerCase()
    outZip.file(cleanName, bytes, {
      compression: PRE_COMPRESSED_EXTS.has(ext) ? 'STORE' : 'DEFLATE'
    })
  }

  const outBytes = await outZip.generateAsync({ type: 'uint8array' })
  if (outBytes.byteLength > EPUB_MAX_BYTES) {
    throw new Error('输出 EPUB 超过 100MB 限制')
  }

  await backupEpubOriginal(patch.workspaceRoot, patch.relativePath, absolutePath)
  const written = await writeEpubBytesAtomic(absolutePath, patch.workspaceRoot, outBytes)

  // 刷新会话状态
  sessions.delete(session.token)
  const nextToken = randomBytes(16).toString('hex')
  const refreshed = await parseEpubSessionFromBuffer({
    token: nextToken,
    workspaceRoot: patch.workspaceRoot,
    relativePath: patch.relativePath,
    absolutePath,
    mtime: written.mtime,
    size: written.size,
    buffer: outBytes
  })
  touchSession(refreshed)

  return {
    written: true,
    mtime: written.mtime,
    size: written.size,
    sessionToken: refreshed.token,
    coverPath: refreshed.coverPath,
    coverUrl: refreshed.coverPath ? buildEpubResourceUrl(refreshed.token, refreshed.coverPath) : null,
    metadata: refreshed.metadata,
    toc: refreshed.toc,
    spine: refreshed.spine
  }
}
