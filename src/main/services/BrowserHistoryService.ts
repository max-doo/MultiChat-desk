import { createHash, randomUUID } from 'crypto'
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import {
  BROWSER_HISTORY_RETENTION_OPTIONS,
  type BrowserFaviconCacheDocument,
  type BrowserFaviconIcon,
  type BrowserFaviconOrigin,
  type BrowserHistoryDocument,
  type BrowserHistoryEntry,
  type BrowserHistoryListInput,
  type BrowserHistoryListResult,
  type BrowserHistoryRecordInput,
  type BrowserHistoryRetentionDays,
  type BrowserHistorySettings,
  type BrowserHistorySuggestInput,
  type BrowserHistorySuggestResult,
  type BrowserHistoryUpdateMetaInput
} from '../../shared/types/browserHistory'

const DOCUMENT_VERSION = 1
const DEFAULT_RETENTION_DAYS: BrowserHistoryRetentionDays = 90
const MAX_HISTORY_ENTRIES = 10_000
const MAX_HISTORY_FILE_BYTES = 20 * 1024 * 1024
const HISTORY_WRITE_BUDGET_BYTES = 16 * 1024 * 1024
const MAX_TITLE_LENGTH = 512
const MAX_URL_LENGTH = 4096
const MAX_QUERY_LENGTH = 256
const MAX_LIST_LIMIT = 200
const MAX_FAVICON_ORIGINS = 512
const MAX_FAVICON_SOURCE_BYTES = 128 * 1024
const FAVICON_WRITE_BUDGET_BYTES = 4 * 1024 * 1024
const MAX_FAVICON_FILE_BYTES = 6 * 1024 * 1024
const PERSIST_DEBOUNCE_MS = 1000
const MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000

const SENSITIVE_QUERY_KEYS = new Set([
  'access_token',
  'id_token',
  'refresh_token',
  'token',
  'code',
  'password',
  'secret',
  'sig',
  'signature',
  'api_key',
  'apikey',
  'session',
  'session_token',
  'auth'
])

interface ParsedPageUrl {
  url: string
  identity: string
  origin: string
  host: string
}

interface ReadResult<T> {
  data: T | null
  corrupt: boolean
  missing: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function now(): number {
  return Date.now()
}

function normalizeTitle(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.trim().replace(/\s+/g, ' ').slice(0, MAX_TITLE_LENGTH)
}

function hasSensitiveParams(params: URLSearchParams): boolean {
  for (const key of params.keys()) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLocaleLowerCase())) return true
  }
  return false
}

function hashLooksSensitive(rawHash: string): boolean {
  const hash = rawHash.replace(/^#/, '')
  if (!hash) return false
  const candidates = new Set<string>()
  const question = hash.indexOf('?')
  if (question >= 0) candidates.add(hash.slice(question + 1))
  if (hash.includes('=')) candidates.add(hash.replace(/^[!/]+/, ''))
  for (const candidate of candidates) {
    try {
      if (hasSensitiveParams(new URLSearchParams(candidate))) return true
    } catch {
      return true
    }
  }
  return false
}

function parsePageUrl(raw: unknown): ParsedPageUrl | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (hasSensitiveParams(parsed.searchParams)) return null
  if (hashLooksSensitive(parsed.hash)) return null

  const identityUrl = new URL(parsed.toString())
  const isHashRoute = /^#!?\//.test(identityUrl.hash)
  if (identityUrl.hash && !isHashRoute) identityUrl.hash = ''
  return {
    url: parsed.toString(),
    identity: identityUrl.toString(),
    origin: parsed.origin,
    host: parsed.hostname.replace(/^www\./i, '')
  }
}

function normalizeFaviconOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > 512) return null
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password || parsed.origin !== value) return null
    return parsed.origin
  } catch {
    return null
  }
}

function isUsableTitle(title: string, page: ParsedPageUrl): boolean {
  const normalized = title.trim()
  if (!normalized) return false
  if (/^https?:\/\//i.test(normalized)) return false
  if (normalized === page.url || normalized === page.identity) return false
  try {
    const parsed = new URL(normalized)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return false
  } catch {
    // 非 URL 标题。
  }
  return normalized.toLocaleLowerCase() !== page.host.toLocaleLowerCase()
    && normalized.toLocaleLowerCase() !== new URL(page.url).hostname.toLocaleLowerCase()
}

function displayTitle(rawTitle: unknown, page: ParsedPageUrl): string | null {
  const title = normalizeTitle(rawTitle)
  return title && isUsableTitle(title, page) ? title : null
}

function normalizeFaviconSource(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const source = raw.trim()
  if (!source || Buffer.byteLength(source, 'utf8') > MAX_FAVICON_SOURCE_BYTES) return null
  if (/^data:image\//i.test(source)) return source
  let parsed: URL
  try {
    parsed = new URL(source)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (hasSensitiveParams(parsed.searchParams) || hashLooksSensitive(parsed.hash)) return null
  return parsed.toString()
}

function faviconIdForSource(source: string): string {
  return createHash('sha256').update(source).digest('hex').slice(0, 24)
}

function normalizeRetentionDays(value: unknown): BrowserHistoryRetentionDays {
  return BROWSER_HISTORY_RETENTION_OPTIONS.includes(value as BrowserHistoryRetentionDays)
    ? (value as BrowserHistoryRetentionDays)
    : DEFAULT_RETENTION_DAYS
}

function createHistoryDocument(): BrowserHistoryDocument {
  return {
    version: DOCUMENT_VERSION,
    retentionDays: DEFAULT_RETENTION_DAYS,
    entries: [],
    updatedAt: now()
  }
}

function createFaviconDocument(): BrowserFaviconCacheDocument {
  return {
    version: DOCUMENT_VERSION,
    origins: {},
    icons: [],
    updatedAt: now()
  }
}

function normalizeEntry(value: unknown): BrowserHistoryEntry | null {
  if (!isRecord(value)) return null
  const page = parsePageUrl(value.url)
  const title = page ? displayTitle(value.title, page) ?? page.host : ''
  const lastVisitedAt =
    typeof value.lastVisitedAt === 'number' && Number.isFinite(value.lastVisitedAt)
      ? value.lastVisitedAt
      : 0
  if (!page || lastVisitedAt <= 0) return null
  return {
    id: typeof value.id === 'string' && value.id ? value.id.slice(0, 128) : `history-${randomUUID()}`,
    url: page.url,
    title,
    lastVisitedAt
  }
}

function normalizeIcon(value: unknown): BrowserFaviconIcon | null {
  if (!isRecord(value)) return null
  const source = normalizeFaviconSource(value.source)
  if (!source) return null
  const id = faviconIdForSource(source)
  const bytes = Buffer.byteLength(source, 'utf8')
  const createdAt =
    typeof value.createdAt === 'number' && Number.isFinite(value.createdAt)
      ? value.createdAt
      : now()
  return { id, source, bytes, createdAt }
}

function normalizeHistoryDocument(value: unknown): BrowserHistoryDocument {
  const document = createHistoryDocument()
  if (!isRecord(value)) return document
  document.retentionDays = normalizeRetentionDays(value.retentionDays)
  const deduped = new Map<string, BrowserHistoryEntry>()
  if (Array.isArray(value.entries)) {
    for (const rawEntry of value.entries) {
      const entry = normalizeEntry(rawEntry)
      if (!entry) continue
      const page = parsePageUrl(entry.url)
      if (!page) continue
      const current = deduped.get(page.identity)
      if (!current || current.lastVisitedAt < entry.lastVisitedAt) {
        deduped.set(page.identity, entry)
      }
    }
  }
  document.entries = [...deduped.values()].sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
  document.updatedAt =
    typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? value.updatedAt : now()
  return document
}

function normalizeFaviconDocument(value: unknown): BrowserFaviconCacheDocument {
  const document = createFaviconDocument()
  if (!isRecord(value)) return document
  if (Array.isArray(value.icons)) {
    const icons = new Map<string, BrowserFaviconIcon>()
    for (const rawIcon of value.icons) {
      const icon = normalizeIcon(rawIcon)
      if (!icon) continue
      const current = icons.get(icon.id)
      if (!current || current.createdAt < icon.createdAt) icons.set(icon.id, icon)
    }
    document.icons = [...icons.values()]
  }
  if (isRecord(value.origins)) {
    const iconsKnown = new Set(document.icons.map((icon) => icon.id))
    for (const [origin, rawMapping] of Object.entries(value.origins)) {
      const normalizedOrigin = normalizeFaviconOrigin(origin)
      if (!normalizedOrigin) continue
      if (!isRecord(rawMapping)) continue
      const iconId = typeof rawMapping.iconId === 'string' ? rawMapping.iconId : ''
      if (!iconId || !iconsKnown.has(iconId)) continue
      const lastSeenAt =
        typeof rawMapping.lastSeenAt === 'number' && Number.isFinite(rawMapping.lastSeenAt)
          ? rawMapping.lastSeenAt
          : 0
      document.origins[normalizedOrigin] = { iconId, lastSeenAt }
    }
  }
  document.updatedAt =
    typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? value.updatedAt : now()
  return document
}

function serializedBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

export class BrowserHistoryService {
  private readonly browserDir: string
  private readonly historyPath: string
  private readonly faviconPath: string
  private history: BrowserHistoryDocument = createHistoryDocument()
  private favicons: BrowserFaviconCacheDocument = createFaviconDocument()
  private initialized = false
  private persistTimer: NodeJS.Timeout | null = null
  private persistChain: Promise<void> = Promise.resolve()
  private maintenanceTimer: NodeJS.Timeout | null = null
  private historyRevision = 0
  private faviconRevision = 0
  private writtenHistoryRevision = 0
  private writtenFaviconRevision = 0

  constructor(dataRoot: string) {
    this.browserDir = join(dataRoot, 'browser')
    this.historyPath = join(this.browserDir, 'history.json')
    this.faviconPath = join(this.browserDir, 'favicons.json')
  }

  public async init(): Promise<void> {
    if (this.initialized) return
    this.initialized = true
    await mkdir(this.browserDir, { recursive: true }).catch(() => undefined)

    const historyRead = await this.readJsonFile<BrowserHistoryDocument>(
      this.historyPath,
      MAX_HISTORY_FILE_BYTES
    )
    this.history = normalizeHistoryDocument(historyRead.data)
    if (historyRead.corrupt) await this.renameCorrupt(this.historyPath, false)

    const faviconRead = await this.readJsonFile<BrowserFaviconCacheDocument>(
      this.faviconPath,
      MAX_FAVICON_FILE_BYTES
    )
    this.favicons = normalizeFaviconDocument(faviconRead.data)
    if (faviconRead.corrupt) await this.renameCorrupt(this.faviconPath, true)

    const beforeHistory = serializedBytes(this.history)
    const beforeFavicons = serializedBytes(this.favicons)
    this.pruneHistory()
    this.reconcileFavicons()
    if (historyRead.data && beforeHistory !== serializedBytes(this.history)) {
      this.historyRevision += 1
    }
    if (!historyRead.data && !historyRead.missing) this.historyRevision += 1
    if (
      faviconRead.corrupt ||
      (!faviconRead.data && !faviconRead.missing) ||
      beforeFavicons !== serializedBytes(this.favicons)
    ) {
      this.faviconRevision += 1
    }
    if (this.isDirty()) this.schedulePersist(0)
    this.maintenanceTimer = setInterval(() => {
      try {
        this.runMaintenance()
      } catch (error: unknown) {
        console.warn(
          '[BrowserHistory] Maintenance failed:',
          error instanceof Error ? error.message : String(error)
        )
      }
    }, MAINTENANCE_INTERVAL_MS)
    this.maintenanceTimer.unref()
  }

  public getSettings(): BrowserHistorySettings {
    return { retentionDays: this.history.retentionDays }
  }

  public async updateSettings(
    value: BrowserHistoryRetentionDays
  ): Promise<BrowserHistorySettings> {
    const retentionDays = normalizeRetentionDays(value)
    this.history.retentionDays = retentionDays
    this.history.updatedAt = now()
    this.pruneHistory()
    this.reconcileFavicons()
    this.historyRevision += 1
    this.faviconRevision += 1
    await this.persistNow()
    return this.getSettings()
  }

  public recordVisit(input: BrowserHistoryRecordInput): { recorded: boolean } {
    const page = parsePageUrl(input?.url)
    if (!page) return { recorded: false }
    const faviconSource = normalizeFaviconSource(input?.favicon)
    const title = displayTitle(input?.title, page)
    const visitedAt = now()
    const existing = this.history.entries.find((entry) => {
      const parsed = parsePageUrl(entry.url)
      return parsed?.identity === page.identity
    })

    if (existing) {
      existing.url = page.url
      existing.lastVisitedAt = visitedAt
      if (title) existing.title = title
    } else {
      this.history.entries.unshift({
        id: `history-${randomUUID()}`,
        url: page.url,
        title: title ?? page.host,
        lastVisitedAt: visitedAt
      })
    }
    const faviconChanged = this.touchFaviconOrigin(page.origin, faviconSource, visitedAt)
    this.history.updatedAt = visitedAt
    this.historyRevision += 1
    this.pruneHistory()
    if (this.reconcileFavicons() || faviconChanged) this.faviconRevision += 1
    this.schedulePersist()
    return { recorded: true }
  }

  public updateMeta(input: BrowserHistoryUpdateMetaInput): { updated: boolean } {
    const page = parsePageUrl(input?.url)
    if (!page) return { updated: false }
    const entry = this.history.entries.find((candidate) => {
      const parsed = parsePageUrl(candidate.url)
      return parsed?.identity === page.identity
    })
    if (!entry) return { updated: false }

    let historyChanged = false
    const title = displayTitle(input?.title, page)
    if (title && title !== entry.title) {
      entry.title = title
      historyChanged = true
    }
    const faviconSource = normalizeFaviconSource(input?.favicon)
    const faviconChanged = this.touchFaviconOrigin(page.origin, faviconSource, now())
    if (historyChanged) {
      this.history.updatedAt = now()
      this.historyRevision += 1
    }
    const reconciled = this.reconcileFavicons()
    if (faviconChanged || reconciled) this.faviconRevision += 1
    if (historyChanged || faviconChanged || reconciled) {
      this.schedulePersist()
    }
    return { updated: historyChanged || faviconChanged || reconciled }
  }

  public list(input: BrowserHistoryListInput = {}): BrowserHistoryListResult {
    this.runMaintenance()
    const query =
      typeof input.query === 'string'
        ? input.query.trim().slice(0, MAX_QUERY_LENGTH).toLocaleLowerCase()
        : ''
    const rawOffset =
      typeof input.offset === 'number' && Number.isFinite(input.offset) ? input.offset : 0
    const rawLimit =
      typeof input.limit === 'number' && Number.isFinite(input.limit) ? input.limit : 100
    const offset = Math.max(0, Math.min(MAX_HISTORY_ENTRIES, Math.trunc(rawOffset)))
    const limit = Math.max(1, Math.min(MAX_LIST_LIMIT, Math.trunc(rawLimit)))
    const filtered = query
      ? this.history.entries.filter((entry) => {
          const page = parsePageUrl(entry.url)
          return (
            entry.title.toLocaleLowerCase().includes(query) ||
            entry.url.toLocaleLowerCase().includes(query) ||
            (page?.host.toLocaleLowerCase().includes(query) ?? false)
          )
        })
      : this.history.entries
    const slice = filtered.slice(offset, offset + limit)
    const faviconIds = new Set<string>()
    const items = slice.map((entry) => {
      const page = parsePageUrl(entry.url)
      const origin = page?.origin ?? ''
      const faviconId = origin ? this.favicons.origins[origin]?.iconId : undefined
      if (faviconId) faviconIds.add(faviconId)
      return {
        ...entry,
        origin,
        ...(faviconId ? { faviconId } : {})
      }
    })
    const favicons: Record<string, string> = {}
    for (const icon of this.favicons.icons) {
      if (faviconIds.has(icon.id) && !favicons[icon.id]) favicons[icon.id] = icon.source
    }
    return {
      items,
      total: filtered.length,
      hasMore: offset + slice.length < filtered.length,
      favicons
    }
  }

  public async remove(id: string): Promise<boolean> {
    if (typeof id !== 'string' || !id || id.length > 128) return false
    const before = this.history.entries.length
    this.history.entries = this.history.entries.filter((entry) => entry.id !== id)
    if (this.history.entries.length === before) return false
    this.history.updatedAt = now()
    this.historyRevision += 1
    this.reconcileFavicons()
    this.faviconRevision += 1
    await this.persistNow()
    return true
  }

  /**
   * 地址栏联想初排：与 list 的子串分页不同，按域名前缀/标题/网址匹配度与
   * 最近访问加权排序，最多返回 12 条（limit 上限），并附带 favicon 缓存命中。
   * 加权规则与渲染层 rankOmniboxSuggestions 同源，主进程先粗排缩小候选面。
   */
  public suggest(input: BrowserHistorySuggestInput): BrowserHistorySuggestResult {
    this.runMaintenance()
    const query =
      typeof input?.query === 'string' ? input.query.trim().slice(0, MAX_QUERY_LENGTH).toLowerCase() : ''
    const rawLimit = typeof input?.limit === 'number' && Number.isFinite(input.limit) ? input.limit : 12
    const limit = Math.max(1, Math.min(24, Math.trunc(rawLimit)))
    if (!query) return { items: [] }

    const DAY_MS = 24 * 60 * 60 * 1000
    const nowTs = now()
    const scored: Array<{ entry: BrowserHistoryEntry; score: number; origin: string }> = []
    for (const entry of this.history.entries) {
      const page = parsePageUrl(entry.url)
      if (!page) continue
      const host = page.host.toLowerCase().replace(/^www\./, '')
      const urlLower = entry.url.toLowerCase()
      const titleLower = entry.title.toLowerCase()
      let score = 0
      if (host.startsWith(query)) score = Math.max(score, 100)
      if (titleLower.split(/[\s\-_/|·]+/).some((word) => word.startsWith(query))) {
        score = Math.max(score, 60)
      }
      if (urlLower.includes(query)) score = Math.max(score, 40)
      if (titleLower.includes(query)) score = Math.max(score, 30)
      if (score === 0) continue
      const age = nowTs - entry.lastVisitedAt
      if (age < DAY_MS) score += 20
      else if (age < 7 * DAY_MS) score += 10
      scored.push({ entry, score, origin: page.origin })
    }
    scored.sort((a, b) => b.score - a.score || b.entry.lastVisitedAt - a.entry.lastVisitedAt)
    const items = scored.slice(0, limit).map(({ entry, origin }) => {
      const faviconId = origin ? this.favicons.origins[origin]?.iconId : undefined
      const favicon = faviconId
        ? this.favicons.icons.find((icon) => icon.id === faviconId)?.source
        : undefined
      return {
        id: entry.id,
        url: entry.url,
        title: entry.title,
        lastVisitedAt: entry.lastVisitedAt,
        ...(favicon ? { favicon } : {})
      }
    })
    return { items }
  }

  public async clear(): Promise<void> {
    this.history.entries = []
    this.history.updatedAt = now()
    this.historyRevision += 1
    this.reconcileFavicons()
    this.faviconRevision += 1
    await this.persistNow()
  }

  public async flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    await this.persistChain
    if (this.isDirty()) await this.enqueuePersist()
    await this.persistChain
  }

  private touchFaviconOrigin(
    origin: string,
    source: string | null,
    seenAt: number
  ): boolean {
    if (!origin) return false
    const current = this.favicons.origins[origin]
    if (!source) {
      if (!current) return false
      if (current.lastSeenAt === seenAt) return false
      current.lastSeenAt = seenAt
      return true
    }
    const id = faviconIdForSource(source)
    let icon = this.favicons.icons.find((candidate) => candidate.id === id)
    if (!icon) {
      icon = {
        id,
        source,
        bytes: Buffer.byteLength(source, 'utf8'),
        createdAt: seenAt
      }
      this.favicons.icons.push(icon)
    }
    const next: BrowserFaviconOrigin = { iconId: id, lastSeenAt: seenAt }
    const unchanged = current?.iconId === id && current.lastSeenAt === seenAt
    this.favicons.origins[origin] = next
    this.favicons.updatedAt = seenAt
    return !unchanged
  }

  private pruneHistory(): void {
    const retentionDays = this.history.retentionDays
    const cutoff = now() - retentionDays * 24 * 60 * 60 * 1000
    this.history.entries = this.history.entries
      .filter((entry) => entry.lastVisitedAt >= cutoff)
      .sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
      .slice(0, MAX_HISTORY_ENTRIES)
    while (
      this.history.entries.length > 0 &&
      serializedBytes(this.history) > HISTORY_WRITE_BUDGET_BYTES
    ) {
      this.history.entries.pop()
    }
  }

  private reconcileFavicons(): boolean {
    const before = serializedBytes(this.favicons)
    const referencedOrigins = new Set<string>()
    for (const entry of this.history.entries) {
      const page = parsePageUrl(entry.url)
      if (page) referencedOrigins.add(page.origin)
    }
    for (const origin of Object.keys(this.favicons.origins)) {
      if (!referencedOrigins.has(origin)) delete this.favicons.origins[origin]
    }

    const orderedOrigins = Object.entries(this.favicons.origins).sort(
      ([, a], [, b]) => b.lastSeenAt - a.lastSeenAt
    )
    for (const [origin] of orderedOrigins.slice(MAX_FAVICON_ORIGINS)) {
      delete this.favicons.origins[origin]
    }

    const referencedIcons = new Set(
      Object.values(this.favicons.origins).map((mapping) => mapping.iconId)
    )
    this.favicons.icons = this.favicons.icons.filter((icon) => referencedIcons.has(icon.id))

    while (serializedBytes(this.favicons) > FAVICON_WRITE_BUDGET_BYTES) {
      const oldest = Object.entries(this.favicons.origins).sort(
        ([, a], [, b]) => a.lastSeenAt - b.lastSeenAt
      )[0]
      if (!oldest) break
      delete this.favicons.origins[oldest[0]]
      const stillReferenced = new Set(
        Object.values(this.favicons.origins).map((mapping) => mapping.iconId)
      )
      this.favicons.icons = this.favicons.icons.filter((icon) => stillReferenced.has(icon.id))
    }
    return before !== serializedBytes(this.favicons)
  }

  private runMaintenance(): void {
    const historyBefore = serializedBytes(this.history)
    this.pruneHistory()
    const historyChanged = serializedBytes(this.history) !== historyBefore
    const faviconsChanged = this.reconcileFavicons()
    if (historyChanged) {
      this.history.updatedAt = now()
      this.historyRevision += 1
    }
    if (faviconsChanged) this.faviconRevision += 1
    if (historyChanged || faviconsChanged) this.schedulePersist()
  }

  private isDirty(): boolean {
    return (
      this.historyRevision !== this.writtenHistoryRevision ||
      this.faviconRevision !== this.writtenFaviconRevision
    )
  }

  private schedulePersist(delay = PERSIST_DEBOUNCE_MS): void {
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      void this.enqueuePersist().catch((error: unknown) => {
        console.warn(
          '[BrowserHistory] Persist failed:',
          error instanceof Error ? error.message : String(error)
        )
      })
    }, delay)
  }

  private async persistNow(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    await this.enqueuePersist()
  }

  private enqueuePersist(): Promise<void> {
    const run = this.persistChain.then(() => this.writeDirtyFiles())
    this.persistChain = run.catch(() => undefined)
    return run
  }

  private async writeDirtyFiles(): Promise<void> {
    await mkdir(this.browserDir, { recursive: true }).catch(() => undefined)
    const historyRevision = this.historyRevision
    const faviconRevision = this.faviconRevision

    if (historyRevision !== this.writtenHistoryRevision) {
      this.history.updatedAt = now()
      await this.writeAtomic(this.historyPath, this.history)
      this.writtenHistoryRevision = historyRevision
    }
    if (faviconRevision !== this.writtenFaviconRevision) {
      this.favicons.updatedAt = now()
      await this.writeAtomic(this.faviconPath, this.favicons)
      this.writtenFaviconRevision = faviconRevision
    }
  }

  private async writeAtomic(path: string, value: unknown): Promise<void> {
    const temporary = `${path}.tmp-${process.pid}-${Date.now()}`
    await writeFile(temporary, JSON.stringify(value), 'utf8')
    await rename(temporary, path)
  }

  private async readJsonFile<T>(
    path: string,
    maxBytes: number
  ): Promise<ReadResult<T>> {
    let fileStat
    try {
      fileStat = await stat(path)
    } catch {
      return { data: null, corrupt: false, missing: true }
    }
    if (!fileStat.isFile() || fileStat.size > maxBytes) {
      return { data: null, corrupt: true, missing: false }
    }
    try {
      const raw = await readFile(path, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (!isRecord(parsed)) return { data: null, corrupt: true, missing: false }
      return { data: parsed as T, corrupt: false, missing: false }
    } catch {
      return { data: null, corrupt: true, missing: false }
    }
  }

  private async renameCorrupt(path: string, cleanupCopies: boolean): Promise<void> {
    const corruptPath = `${path}.corrupt-${Date.now()}`
    try {
      await rename(path, corruptPath)
      if (cleanupCopies) {
        const prefix = `${path.split(/[\\/]/).pop() ?? ''}.corrupt-`
        const files = await readdir(this.browserDir)
        const copies = files.filter((name) => name.startsWith(prefix)).sort()
        for (const stale of copies.slice(0, Math.max(0, copies.length - 1))) {
          await unlink(join(this.browserDir, stale)).catch(() => undefined)
        }
      }
    } catch {
      // 无法重命名时保持原文件，后续仍可人工恢复。
    }
  }
}
