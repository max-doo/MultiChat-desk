import { session, webContents } from 'electron'
import type { CookieImportResult, GoogleCookieClearResult } from '../../shared/types/sessionCookies'

const SHARED_PARTITION = 'persist:shared'
const MAX_IMPORT_BYTES = 2 * 1024 * 1024
const MAX_IMPORT_COOKIES = 2000
const GOOGLE_AUTH_COOKIE_NAMES = new Set(['__Secure-1PSID', '__Secure-3PSID', 'SID', 'SAPISID'])

let googleSignedInCache = false
let googleAuthTrackerInitialized = false

export function isGoogleSignedInCached(): boolean {
  return googleSignedInCache
}

export function initGoogleAuthCookieTracker(): void {
  if (googleAuthTrackerInitialized) return
  googleAuthTrackerInitialized = true

  void hasGoogleLoginCookie().catch(() => {})

  const sharedSession = session.fromPartition(SHARED_PARTITION)
  sharedSession.cookies.on('changed', (_event, cookie, _cause, removed) => {
    if (!GOOGLE_AUTH_COOKIE_NAMES.has(cookie.name) || !isGoogleCookieDomain(cookie.domain || '')) {
      return
    }
    const nowSec = Math.floor(Date.now() / 1000)
    if (!removed && cookie.value && (typeof cookie.expirationDate !== 'number' || cookie.expirationDate > nowSec)) {
      googleSignedInCache = true
      return
    }
    if (removed) {
      void hasGoogleLoginCookie().catch(() => {})
    }
  })
}

export interface ParsedCookieEntry {
  details: Electron.CookiesSetDetails
  baseDomain: string
}

export interface ParsedCookieBatch {
  entries: ParsedCookieEntry[]
  skipped: number
}

export function isGoogleCookieDomain(domain: string): boolean {
  const normalized = domain.trim().replace(/^\./, '').toLowerCase()
  if (!normalized) return false
  return (
    normalized === 'google.com' ||
    normalized.endsWith('.google.com') ||
    normalized === 'googleusercontent.com' ||
    normalized.endsWith('.googleusercontent.com') ||
    normalized === 'accounts.youtube.com'
  )
}

export function extractBaseDomain(host: string): string {
  const normalized = host.trim().replace(/^\./, '').toLowerCase()
  if (!normalized) return ''
  const parts = normalized.split('.').filter(Boolean)
  if (parts.length <= 2) return normalized
  return parts.slice(-2).join('.')
}

function normalizeSameSite(
  raw: unknown,
  secure: boolean
): Electron.CookiesSetDetails['sameSite'] | undefined {
  if (typeof raw !== 'string') return undefined
  const value = raw.trim().toLowerCase()
  if (value === 'no_restriction' || value === 'none') {
    return secure ? 'no_restriction' : 'lax'
  }
  if (value === 'lax') return 'lax'
  if (value === 'strict') return 'strict'
  if (value === 'unspecified') return 'unspecified'
  return undefined
}

function isValidCookieName(name: string): boolean {
  if (!name) return false
  // 禁止控制字符、空白字符与分隔符
  for (let i = 0; i < name.length; i += 1) {
    const code = name.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f || code === 0x20 || code === 0x3b) return false
  }
  return true
}

function normalizeCookieHost(rawDomain: string): { trimmedDomain: string; cleanHost: string } | null {
  const trimmedDomain = rawDomain.trim()
  if (!trimmedDomain) return null
  const cleanHost = trimmedDomain.replace(/^\.+/, '').toLowerCase()
  if (!cleanHost || /[\s/\\:@]/.test(cleanHost)) return null
  return { trimmedDomain, cleanHost }
}

export function normalizeCookieItems(
  rawItems: unknown[],
  nowSec = Math.floor(Date.now() / 1000)
): ParsedCookieBatch {
  if (rawItems.length > MAX_IMPORT_COOKIES) {
    throw new Error(`单次最多导入 ${MAX_IMPORT_COOKIES} 条 Cookie`)
  }

  const entries: ParsedCookieEntry[] = []
  let skipped = 0

  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      skipped += 1
      continue
    }
    const item = rawItem as Record<string, unknown>
    if ('partitionKey' in item && item.partitionKey !== undefined && item.partitionKey !== null) {
      skipped += 1
      continue
    }
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    const value = typeof item.value === 'string' ? item.value : null
    const rawDomain = typeof item.domain === 'string' ? item.domain : ''
    const hostInfo = normalizeCookieHost(rawDomain)

    if (!isValidCookieName(name) || value === null || !hostInfo) {
      skipped += 1
      continue
    }

    const rawExpiry =
      typeof item.expirationDate === 'number'
        ? item.expirationDate
        : typeof item.expires === 'number'
          ? item.expires
          : undefined

    let expirationDate: number | undefined
    if (item.session !== true && typeof rawExpiry === 'number' && Number.isFinite(rawExpiry) && rawExpiry > 0) {
      const normalizedSec = rawExpiry > 1e12 ? Math.floor(rawExpiry / 1000) : Math.floor(rawExpiry)
      if (normalizedSec <= nowSec) {
        skipped += 1
        continue
      }
      expirationDate = normalizedSec
    }

    const isHostPrefix = name.startsWith('__Host-')
    const isSecurePrefix = name.startsWith('__Secure-')
    const secure = Boolean(item.secure) || isHostPrefix || isSecurePrefix
    const rawPath = typeof item.path === 'string' ? item.path.trim() : ''
    const path = isHostPrefix ? '/' : rawPath.startsWith('/') ? rawPath : '/'
    const url = `${secure ? 'https://' : 'http://'}${hostInfo.cleanHost}${path}`

    try {
      const parsedUrl = new URL(url)
      if (!parsedUrl.hostname) {
        skipped += 1
        continue
      }
    } catch {
      skipped += 1
      continue
    }

    const details: Electron.CookiesSetDetails = {
      url,
      name,
      value,
      path,
      secure,
      httpOnly: Boolean(item.httpOnly)
    }

    // 仅在显式为域 Cookie 且非 __Host- / hostOnly 时设置 domain，
    // 否则 Electron 会自动补前导点并导致 __Host-* 被 Chromium 拒绝。
    if (hostInfo.trimmedDomain.startsWith('.') && item.hostOnly !== true && !isHostPrefix) {
      details.domain = hostInfo.trimmedDomain
    }

    if (expirationDate !== undefined) {
      details.expirationDate = expirationDate
    }

    const sameSite = normalizeSameSite(item.sameSite, secure)
    if (sameSite !== undefined) {
      details.sameSite = sameSite
    }

    entries.push({
      details,
      baseDomain: extractBaseDomain(hostInfo.cleanHost)
    })
  }

  return { entries, skipped }
}

export function parseCookieJson(
  rawJson: string,
  nowSec = Math.floor(Date.now() / 1000)
): ParsedCookieBatch {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    throw new Error('请先粘贴 Cookie JSON 数据')
  }
  if (Buffer.byteLength(rawJson, 'utf8') > MAX_IMPORT_BYTES) {
    throw new Error('Cookie JSON 体积超过 2 MB 上限')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    throw new Error('JSON 格式无效，请粘贴完整的 Cookie 数组或对象')
  }

  let rawItems: unknown[]
  if (Array.isArray(parsed)) {
    rawItems = parsed
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>
    if (Array.isArray(obj.cookies)) {
      rawItems = obj.cookies
    } else if ('name' in obj && 'domain' in obj) {
      rawItems = [obj]
    } else {
      throw new Error('不支持的 JSON 结构，请提供 Cookie 数组或包含 cookies 字段的对象')
    }
  } else {
    throw new Error('JSON 根节点必须为数组或对象')
  }

  if (rawItems.length === 0) {
    throw new Error('未在 JSON 中找到任何 Cookie 记录')
  }

  return normalizeCookieItems(rawItems, nowSec)
}

function isDomainMatch(hostname: string, targetBaseDomains: string[]): boolean {
  const lower = hostname.toLowerCase()
  return targetBaseDomains.some((domain) => lower === domain || lower.endsWith(`.${domain}`))
}

export function unwrapSigninRedirectUrl(rawUrl: string): string {
  let current = rawUrl
  for (let hop = 0; hop < 3; hop += 1) {
    try {
      const parsed = new URL(current)
      if (parsed.protocol !== 'https:') break
      if (!parsed.pathname.toLowerCase().startsWith('/signin')) break
      const innerContinue = parsed.searchParams.get('continue')
      if (!innerContinue) break
      const inner = new URL(innerContinue)
      if (inner.protocol !== 'https:' || inner.hostname.toLowerCase() === 'accounts.google.com') {
        break
      }
      current = inner.href
    } catch {
      break
    }
  }
  return current
}

function resolvePostLoginUrl(
  wc: Electron.WebContents,
  currentUrl: URL,
  preferredUrl?: string
): string | null {
  if (preferredUrl && preferredUrl.startsWith('https://')) {
    return unwrapSigninRedirectUrl(preferredUrl)
  }
  const continueParam = currentUrl.searchParams.get('continue')
  if (continueParam) {
    try {
      const unwrapped = unwrapSigninRedirectUrl(continueParam)
      const cont = new URL(unwrapped)
      if (
        cont.protocol === 'https:' &&
        (cont.hostname === 'google.com' || cont.hostname.endsWith('.google.com')) &&
        cont.hostname !== 'accounts.google.com'
      ) {
        return cont.href
      }
    } catch {
      // ignore invalid continue param
    }
  }
  try {
    const historyEntries = wc.navigationHistory.getAllEntries()
    for (let i = historyEntries.length - 1; i >= 0; i -= 1) {
      const entryUrl = historyEntries[i]?.url
      if (!entryUrl) continue
      try {
        const unwrapped = unwrapSigninRedirectUrl(entryUrl)
        const parsed = new URL(unwrapped)
        if (
          parsed.protocol === 'https:' &&
          (parsed.hostname === 'google.com' || parsed.hostname.endsWith('.google.com')) &&
          parsed.hostname !== 'accounts.google.com'
        ) {
          return parsed.href
        }
      } catch {
        // ignore invalid history entry
      }
    }
  } catch {
    // ignore navigationHistory error
  }
  return null
}

export function reloadMatchingWebviews(
  targetBaseDomains: string[],
  mode: 'import' | 'clear',
  preferredUrl?: string,
  openerWc?: Electron.WebContents,
  resumeUrl?: string
): number {
  const canResumeOpener = Boolean(
    mode === 'import' &&
      resumeUrl &&
      resumeUrl.startsWith('https://') &&
      openerWc &&
      !openerWc.isDestroyed()
  )
  if (targetBaseDomains.length === 0 && !canResumeOpener) return 0
  const seenIds = new Set<number>()
  let count = 0

  if (canResumeOpener && openerWc && resumeUrl) {
    seenIds.add(openerWc.id)
    void openerWc.loadURL(resumeUrl).catch(() => {})
    count += 1
  }

  if (targetBaseDomains.length === 0) return count

  for (const wc of webContents.getAllWebContents()) {
    if (wc.isDestroyed() || seenIds.has(wc.id)) continue
    seenIds.add(wc.id)

    const isOpener = openerWc !== undefined && !openerWc.isDestroyed() && wc.id === openerWc.id
    if (wc.getType() !== 'webview' && !isOpener) continue

    const rawUrl = wc.getURL()
    if (!rawUrl.startsWith('https://') && !rawUrl.startsWith('http://')) continue

    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      continue
    }
    if (!isDomainMatch(parsed.hostname, targetBaseDomains)) continue

    if (mode === 'import' && parsed.hostname === 'accounts.google.com') {
      const nextUrl = resolvePostLoginUrl(wc, parsed, preferredUrl)
      if (nextUrl) {
        void wc.loadURL(nextUrl).catch(() => {})
      } else {
        wc.reload()
      }
    } else {
      wc.reload()
    }
    count += 1
  }

  return count
}

export function hasGoogleAuthCookieInRawItems(
  rawItems: unknown[],
  nowSec = Math.floor(Date.now() / 1000)
): boolean {
  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue
    const item = rawItem as Record<string, unknown>
    if ('partitionKey' in item && item.partitionKey !== undefined && item.partitionKey !== null) {
      continue
    }
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    const value = typeof item.value === 'string' ? item.value : ''
    const domain = typeof item.domain === 'string' ? item.domain : ''
    if (!GOOGLE_AUTH_COOKIE_NAMES.has(name) || !value || !isGoogleCookieDomain(domain)) {
      continue
    }
    const rawExpiry =
      typeof item.expirationDate === 'number'
        ? item.expirationDate
        : typeof item.expires === 'number'
          ? item.expires
          : undefined
    if (item.session !== true && typeof rawExpiry === 'number' && Number.isFinite(rawExpiry) && rawExpiry > 0) {
      const normalizedSec = rawExpiry > 1e12 ? Math.floor(rawExpiry / 1000) : Math.floor(rawExpiry)
      if (normalizedSec <= nowSec) continue
    }
    return true
  }
  return false
}

export async function hasGoogleLoginCookie(): Promise<boolean> {
  const sharedSession = session.fromPartition(SHARED_PARTITION)
  const cookies = await sharedSession.cookies.get({ url: 'https://gemini.google.com' })
  const nowSec = Math.floor(Date.now() / 1000)
  const signedIn = cookies.some((cookie) => {
    if (!GOOGLE_AUTH_COOKIE_NAMES.has(cookie.name) || !cookie.value) return false
    if (typeof cookie.expirationDate === 'number' && cookie.expirationDate <= nowSec) return false
    return true
  })
  googleSignedInCache = signedIn
  return signedIn
}

export async function clearGoogleAuthCookiesOnly(): Promise<number> {
  const sharedSession = session.fromPartition(SHARED_PARTITION)
  const allCookies = await sharedSession.cookies.get({})
  let removed = 0

  for (const cookie of allCookies) {
    if (!isGoogleCookieDomain(cookie.domain || '')) continue
    const cleanHost = (cookie.domain || '').trim().replace(/^\.+/, '')
    if (!cleanHost) continue
    const protocol = cookie.secure ? 'https://' : 'http://'
    const path = cookie.path && cookie.path.startsWith('/') ? cookie.path : '/'
    try {
      await sharedSession.cookies.remove(`${protocol}${cleanHost}${path}`, cookie.name)
      removed += 1
    } catch {
      // 忽略单条删除失败，继续清理其余条目
    }
  }

  // 仅清理 accounts.google.com 的本地存储与缓存，避免波及其他 AI 平台登录态
  await sharedSession.clearStorageData({
    origin: 'https://accounts.google.com',
    storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage']
  })
  await sharedSession.cookies.flushStore()
  googleSignedInCache = false
  return removed
}

export async function clearGoogleAuthCookies(): Promise<GoogleCookieClearResult> {
  const removed = await clearGoogleAuthCookiesOnly()
  const reloadedWebviews = reloadMatchingWebviews(['google.com'], 'clear')
  return { removed, reloadedWebviews }
}

async function importParsedBatch(
  batch: ParsedCookieBatch,
  options?: {
    preferredUrl?: string
    openerWc?: Electron.WebContents
    extraReloadDomains?: string[]
    resumeUrl?: string
  }
): Promise<CookieImportResult> {
  const sharedSession = session.fromPartition(SHARED_PARTITION)
  const domainSet = new Set<string>()
  let imported = 0
  let failed = 0

  for (const entry of batch.entries) {
    try {
      await sharedSession.cookies.set(entry.details)
      imported += 1
      if (entry.baseDomain) domainSet.add(entry.baseDomain)
    } catch {
      failed += 1
    }
  }

  await sharedSession.cookies.flushStore()
  if (domainSet.has('google.com')) {
    await hasGoogleLoginCookie().catch(() => {})
  }

  const domains = Array.from(domainSet).sort()
  const reloadTargets = Array.from(new Set([...domains, ...(options?.extraReloadDomains ?? [])]))
  const reloadedWebviews =
    imported > 0
      ? reloadMatchingWebviews(
          reloadTargets,
          'import',
          options?.preferredUrl,
          options?.openerWc,
          options?.resumeUrl
        )
      : 0

  return {
    imported,
    skipped: batch.skipped,
    failed,
    domains,
    reloadedWebviews
  }
}

export async function importCookieObjects(
  rawItems: unknown[],
  options?: {
    preferredUrl?: string
    openerWc?: Electron.WebContents
    extraReloadDomains?: string[]
    resumeUrl?: string
  }
): Promise<CookieImportResult> {
  const batch = normalizeCookieItems(rawItems)
  return importParsedBatch(batch, options)
}

export async function importCookiesFromJson(rawJson: string): Promise<CookieImportResult> {
  const batch = parseCookieJson(rawJson)
  return importParsedBatch(batch)
}

export async function exportGoogleCookiesForCdp(): Promise<Record<string, unknown>[]> {
  const sharedSession = session.fromPartition(SHARED_PARTITION)
  const allCookies = await sharedSession.cookies.get({})
  const nowSec = Math.floor(Date.now() / 1000)
  const out: Record<string, unknown>[] = []

  for (const cookie of allCookies) {
    if (!isGoogleCookieDomain(cookie.domain || '')) continue
    if (!cookie.name || !cookie.value) continue
    if (typeof cookie.expirationDate === 'number' && cookie.expirationDate <= nowSec) continue

    const rawDomain = (cookie.domain || '').trim()
    const cleanHost = rawDomain.replace(/^\.+/, '')
    if (!cleanHost) continue

    const path = cookie.path && cookie.path.startsWith('/') ? cookie.path : '/'
    const secure = Boolean(cookie.secure)
    const isHostOnly = cookie.hostOnly === true || cookie.name.startsWith('__Host-') || !rawDomain.startsWith('.')

    const param: Record<string, unknown> = {
      name: cookie.name,
      value: cookie.value,
      path,
      secure,
      httpOnly: Boolean(cookie.httpOnly)
    }

    if (isHostOnly) {
      param.url = `${secure ? 'https://' : 'http://'}${cleanHost}${path}`
    } else {
      param.domain = rawDomain
    }

    if (typeof cookie.expirationDate === 'number' && Number.isFinite(cookie.expirationDate) && cookie.expirationDate > nowSec) {
      param.expires = Math.floor(cookie.expirationDate)
    }

    if (cookie.sameSite === 'no_restriction') {
      if (secure) {
        param.sameSite = 'None'
      }
    } else if (cookie.sameSite === 'lax') {
      param.sameSite = 'Lax'
    } else if (cookie.sameSite === 'strict') {
      param.sameSite = 'Strict'
    }

    out.push(param)
  }

  return out
}
