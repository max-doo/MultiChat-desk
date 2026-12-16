import { spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { join } from 'path'
import { app, BrowserWindow, powerMonitor, shell } from 'electron'
import type Store from 'electron-store'
import type {
  AppQuitProblem,
  UpdateCandidate,
  UpdatePhase,
  UpdateProblem,
  UpdateProblemCode,
  UpdateResponse,
  UpdateState,
  UpdateTarget
} from '../../shared/types/update'
import { getUpdateBuildConfig, type UpdateBuildConfig } from './buildConfig'
import {
  DOWNLOAD_PART_FILE,
  cleanupUpdateTemps,
  commitDownloadedPackage,
  createDownloadTempDir,
  ensureUpdateRoot,
  readReadyRecord,
  removeReadyDir,
  removeReadyRecord,
  verifyReadyPackage,
  type CacheFailureCode,
  type ReadyPackage,
  type ReadyRecord
} from './cache'
import { downloadVerifiedPackage } from './download'
import {
  UpdateHttpError,
  apiRedirectPolicy,
  assetRedirectPolicy,
  createTimedSignal,
  fetchWithValidatedRedirects,
  readLimitedResponseBody,
  withTransientCheckRetry
} from './http'
import {
  MANIFEST_MAX_BYTES,
  RELEASE_RESPONSE_MAX_BYTES,
  SIGNATURE_MAX_BYTES,
  compareVersions,
  isAllowedVersion,
  isLaterVersion,
  makeReleaseAssetUrl,
  makeReleaseUrl,
  normalizeVersion,
  parseLatestRelease,
  parseTagVersion,
  selectManifestFile,
  targetForPlatform,
  validateSignedManifest,
  type ReleaseAsset,
  type ReleaseInfo,
  type UpdateManifest,
  type UpdateManifestFile
} from './manifest'

const UPDATE_CACHE_KEY = 'updateCheckCache'
const UPDATE_HANDOFF_KEY = 'updateHandoffRecord'
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
const STARTUP_DELAY_MS = 3000
const CHECK_TIMEOUT_MS = 10_000
const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000
const FAILURE_BACKOFF_BASE_MS = 5 * 60 * 1000
const FAILURE_BACKOFF_MAX_MS = 60 * 60 * 1000
const MANIFEST_FILE = 'multideck-update.json'
const SIGNATURE_FILE = 'multideck-update.json.sig'

interface PersistedReleaseCache {
  schema: 2
  release?: ReleaseInfo
  lastAttemptAt?: number
  lastSuccessAt?: number
  lastError?: UpdateProblemCode
}

interface HandoffRecord {
  schema: 1
  fromVersion: string
  targetVersion: string
  at: number
}

interface CandidateBinding {
  candidateId: string
  releaseId: number
  tag: string
  version: string
  target: UpdateTarget
  file: UpdateManifestFile
  manifest: UpdateManifest
  rawManifest: Buffer
  signatureText: string
  release: ReleaseInfo
}

interface DownloadTask {
  id: string
  candidateId: string
  controller: AbortController
}

export interface UpdateQuitResult {
  allowed: boolean
  problem?: AppQuitProblem
}

export interface UpdateRuntime {
  store: Store<Record<string, unknown>>
  getMainWindow: () => BrowserWindow | null
  getWorkBlocker: () => Promise<string | null>
  requestUpdateQuit: () => Promise<UpdateQuitResult>
  confirmUpdateQuit: () => void
  userDataPath?: string
  portable?: boolean
  platform?: NodeJS.Platform
  arch?: string
  runningUnderArm64Translation?: boolean
  openPath?: (path: string) => Promise<string>
  showItemInFolder?: (path: string) => void
  spawnInstaller?: (path: string) => Promise<{ pid: number }>
}

let runtime: UpdateRuntime | null = null
let buildConfig: UpdateBuildConfig = getUpdateBuildConfig()
let configBlockedReason: string | null = null
let rootPath = ''
let initialized = false
let disposed = false
let state: UpdateState = {
  revision: 0,
  phase: 'idle',
  currentVersion: '',
  autoRestart: false
}
let releaseCache: ReleaseInfo | null = null
let releaseCacheLastAttemptAt: number | undefined
let releaseCacheLastSuccessAt: number | undefined
let lastCheckFailed = false
let checkFailures = 0
let binding: CandidateBinding | null = null
let activeTask: DownloadTask | null = null
let installInFlight = false
let readyRecord: ReadyRecord | null = null
let handoffRecord: HandoffRecord | null = null
let inFlightCheck: Promise<UpdateResponse> | null = null
let startPendingId: string | null = null
let broadcastTimer: NodeJS.Timeout | null = null
let lastBroadcastAt = 0
let lastProgressPercent = -1
let forceCheckOnStartup = false
let rateLimitUntil = 0
let startupCheckTimer: NodeJS.Timeout | null = null
let focusHandler: (() => void) | null = null

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function currentVersion(): string {
  return normalizeVersion(app.getVersion()) ?? app.getVersion()
}

function platformName(): NodeJS.Platform {
  return runtime?.platform ?? process.platform
}

function platformArch(): string {
  return runtime?.arch ?? process.arch
}

function runningUnderArm64Translation(): boolean {
  if (runtime?.runningUnderArm64Translation !== undefined) {
    return runtime.runningUnderArm64Translation
  }
  const electronApp = app as typeof app & { runningUnderArm64Translation?: boolean }
  return electronApp.runningUnderArm64Translation === true
}

const PORTABLE_UPDATE_REASON = '便携版请从 GitHub Releases 下载新版便携包，再手动更新'

function targetForCurrentPlatform(): UpdateTarget | null {
  if (runtime?.portable) return null
  return targetForPlatform(platformName(), platformArch(), runningUnderArm64Translation())
}

function cloneCandidate(candidate: UpdateCandidate | undefined): UpdateCandidate | undefined {
  return candidate ? { ...candidate } : undefined
}

function cloneState(): UpdateState {
  return {
    ...state,
    candidate: cloneCandidate(state.candidate),
    progress: state.progress ? { ...state.progress } : undefined,
    problem: state.problem ? { ...state.problem } : undefined
  }
}

function getMainWindowSafe(): BrowserWindow | null {
  const window = runtime?.getMainWindow()
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return null
  return window
}

function emitState(): void {
  if (broadcastTimer) {
    clearTimeout(broadcastTimer)
    broadcastTimer = null
  }
  lastBroadcastAt = Date.now()
  const window = getMainWindowSafe()
  if (!window) return
  try {
    window.webContents.send('update:state', cloneState())
  } catch {
    // Window teardown must not turn a completed update step into an error.
  }
}

function setState(
  patch: Partial<UpdateState>,
  broadcast: 'now' | 'throttle' | 'none' = 'now'
): void {
  state = {
    ...state,
    ...patch,
    revision: state.revision + 1
  }
  if (broadcast === 'now') {
    emitState()
  } else if (broadcast === 'throttle' && !broadcastTimer) {
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null
      emitState()
    }, 250)
  }
}

function isExecutionPhase(phase: UpdatePhase): boolean {
  return [
    'downloading',
    'verifying',
    'readyToInstall',
    'preparingQuit',
    'installing',
    'openingDmg',
    'dmgReady'
  ].includes(phase)
}

function failureReason(code: UpdateProblemCode): string {
  switch (code) {
    case 'CHECK_FAILED':
      return '检查失败，请检查网络后重试'
    case 'RATE_LIMITED':
      return '更新服务繁忙，请稍后重试'
    case 'STALE_TARGET':
      return '更新信息已变化，请重新检查'
    case 'UNSUPPORTED':
      return '当前系统不支持此更新'
    case 'MISSING_ASSET':
      return '此版本没有适用于当前系统的更新包'
    case 'BAD_SIGNATURE':
      return '无法验证更新来源'
    case 'BAD_MANIFEST':
      return '更新清单无效'
    case 'DOWNLOAD_FAILED':
      return '下载失败，请重试'
    case 'NO_SPACE':
      return '磁盘空间不足'
    case 'HASH_MISMATCH':
      return '更新包校验失败'
    case 'WORK_ACTIVE':
      return '仍有任务正在运行'
    case 'SAVE_DECLINED':
      return '保存已取消，请处理后再试'
    case 'SAVE_FAILED':
      return '保存失败，请处理后再试'
    case 'QUIT_TIMEOUT':
      return '退出准备超时，请重试'
    case 'LAUNCH_FAILED':
      return '无法启动安装程序，请重试'
    case 'VERSION_UNCHANGED':
      return '更新未完成，请重试'
  }
}

function makeProblem(code: UpdateProblemCode, reason?: string): UpdateProblem {
  return { code, reason: reason || failureReason(code) }
}

function isReleaseInfo(value: unknown): value is ReleaseInfo {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'number' || !Number.isSafeInteger(value.id) || value.id <= 0) return false
  if (typeof value.tag !== 'string' || typeof value.version !== 'string') return false
  if (parseTagVersion(value.tag) !== value.version || normalizeVersion(value.version) !== value.version) {
    return false
  }
  if (typeof value.body !== 'string' || typeof value.releaseUrl !== 'string') return false
  if (typeof value.prerelease !== 'boolean') return false
  if (!Array.isArray(value.assets)) return false
  for (const asset of value.assets) {
    if (!isRecord(asset) || typeof asset.name !== 'string' || typeof asset.size !== 'number') return false
    if (!Number.isSafeInteger(asset.size) || asset.size < 0) return false
  }
  if (value.name !== undefined && typeof value.name !== 'string') return false
  if (value.publishedAt !== undefined && typeof value.publishedAt !== 'string') return false
  return true
}

function parsePersistedCache(raw: unknown): {
  release: ReleaseInfo | null
  lastAttemptAt?: number
  lastSuccessAt?: number
  lastError?: UpdateProblemCode
  legacyCandidate?: UpdateCandidate
} {
  if (!isRecord(raw)) return { release: null }
  if (raw.schema === 2) {
    const release = isReleaseInfo(raw.release) ? raw.release : null
    const lastError = typeof raw.lastError === 'string' ? (raw.lastError as UpdateProblemCode) : undefined
    return {
      release,
      lastAttemptAt: isFiniteNumber(raw.lastAttemptAt) ? raw.lastAttemptAt : undefined,
      lastSuccessAt: isFiniteNumber(raw.lastSuccessAt) ? raw.lastSuccessAt : undefined,
      lastError
    }
  }

  // 旧版 updateCheckCache：只读展示，不可据此执行任何安装动作。
  if (!isRecord(raw.result)) return { release: null }
  const result = raw.result
  const latestVersion =
    typeof result.latestVersion === 'string' ? normalizeVersion(result.latestVersion) : null
  if (result.hasUpdate !== true || !latestVersion) {
    return {
      release: null,
      lastAttemptAt: isFiniteNumber(raw.lastAttemptAt) ? raw.lastAttemptAt : undefined,
      lastSuccessAt: isFiniteNumber(raw.lastSuccessAt) ? raw.lastSuccessAt : undefined
    }
  }
  const tag = `v${latestVersion}`
  const releaseUrl = makeReleaseUrl(tag, buildConfig)
  return {
    release: null,
    lastAttemptAt: isFiniteNumber(raw.lastAttemptAt) ? raw.lastAttemptAt : undefined,
    lastSuccessAt: isFiniteNumber(raw.lastSuccessAt) ? raw.lastSuccessAt : undefined,
    legacyCandidate: {
      id: randomUUID(),
      tag,
      version: latestVersion,
      body: '',
      releaseUrl,
      stale: true,
      target: null
    }
  }
}

function eligibleChannel(release: ReleaseInfo): boolean {
  return !release.prerelease
}

function persistReleaseCache(lastError?: UpdateProblemCode): void {
  if (!runtime) return
  const cache: PersistedReleaseCache = {
    schema: 2,
    ...(releaseCache ? { release: releaseCache } : {}),
    ...(releaseCacheLastAttemptAt ? { lastAttemptAt: releaseCacheLastAttemptAt } : {}),
    ...(releaseCacheLastSuccessAt ? { lastSuccessAt: releaseCacheLastSuccessAt } : {}),
    ...(lastError ? { lastError } : {})
  }
  runtime.store.set(UPDATE_CACHE_KEY, cache)
}

function persistHandoff(record: HandoffRecord | null): void {
  if (!runtime) return
  if (record) runtime.store.set(UPDATE_HANDOFF_KEY, record)
  else runtime.store.delete(UPDATE_HANDOFF_KEY)
  handoffRecord = record
}

function readHandoff(): HandoffRecord | null {
  if (!runtime) return null
  const raw = runtime.store.get(UPDATE_HANDOFF_KEY)
  if (!isRecord(raw) || raw.schema !== 1) return null
  if (
    typeof raw.fromVersion !== 'string' ||
    typeof raw.targetVersion !== 'string' ||
    !isFiniteNumber(raw.at)
  ) {
    return null
  }
  if (!normalizeVersion(raw.targetVersion)) return null
  return {
    schema: 1,
    fromVersion: raw.fromVersion,
    targetVersion: raw.targetVersion,
    at: raw.at
  }
}

function releaseBodyWithoutDuplicateHeading(body: string, tag: string): string {
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  if (lines.length > 0) {
    const match = /^#\s+(.+?)\s*$/.exec(lines[0])
    const headerTitle = `MultiDeck ${tag}`
    if (match && match[1].trim() === headerTitle) {
      lines.shift()
      while (lines.length > 0 && lines[0].trim() === '') lines.shift()
    }
  }
  return lines.join('\n')
}

function candidateFromRelease(
  release: ReleaseInfo,
  stale: boolean,
  target: UpdateTarget | null
): UpdateCandidate {
  return {
    id: randomUUID(),
    tag: release.tag,
    version: release.version,
    ...(release.name ? { name: release.name } : {}),
    ...(release.publishedAt ? { publishedAt: release.publishedAt } : {}),
    body: releaseBodyWithoutDuplicateHeading(release.body, release.tag),
    releaseUrl: makeReleaseUrl(release.tag, buildConfig),
    stale,
    target
  }
}

function candidateFromLegacy(legacy: UpdateCandidate): UpdateCandidate {
  return { ...legacy, target: null }
}

function cacheFailureProblem(code: CacheFailureCode, reason: string): UpdateProblem {
  return { code, reason }
}

async function clearReadyPackage(): Promise<void> {
  const record = readyRecord
  readyRecord = null
  if (!rootPath) return
  await removeReadyRecord(rootPath).catch(() => undefined)
  if (record) await removeReadyDir(rootPath, record.dirName).catch(() => undefined)
}

async function restoreReadyPackage(_version: string): Promise<{
  problem?: UpdateProblem
  restored?: boolean
}> {
  if (!rootPath) return {}
  const record = await readReadyRecord(rootPath)
  if (!record) {
    await removeReadyRecord(rootPath).catch(() => undefined)
    await cleanupUpdateTemps(rootPath).catch(() => undefined)
    return {}
  }

  const comparison = compareVersions(currentVersion(), record.version)
  if (comparison !== null && comparison >= 0) {
    await removeReadyRecord(rootPath).catch(() => undefined)
    await removeReadyDir(rootPath, record.dirName).catch(() => undefined)
    await cleanupUpdateTemps(rootPath).catch(() => undefined)
    return {}
  }
  const currentTarget = targetForCurrentPlatform()
  if (record.target !== currentTarget) {
    await removeReadyRecord(rootPath).catch(() => undefined)
    await removeReadyDir(rootPath, record.dirName).catch(() => undefined)
    await cleanupUpdateTemps(rootPath).catch(() => undefined)
    return {}
  }

  const verified = await verifyReadyPackage(rootPath, record, buildConfig)
  if (!verified.ok) {
    await removeReadyRecord(rootPath).catch(() => undefined)
    await removeReadyDir(rootPath, record.dirName).catch(() => undefined)
    await cleanupUpdateTemps(rootPath).catch(() => undefined)
    return { problem: cacheFailureProblem(verified.code, verified.reason) }
  }

  readyRecord = record
  await cleanupUpdateTemps(rootPath, record.dirName).catch(() => undefined)

  const release =
    releaseCache && releaseCache.tag === record.tag && releaseCache.version === record.version
      ? releaseCache
      : null
  const candidate: UpdateCandidate = release
    ? candidateFromRelease(release, false, record.target)
    : {
        id: randomUUID(),
        tag: record.tag,
        version: record.version,
        body: '',
        releaseUrl: makeReleaseUrl(record.tag, buildConfig),
        stale: false,
        target: record.target,
        size: record.size
      }
  candidate.size = record.size
  const file = selectManifestFile(verified.package.manifest, record.target)
  if (file) {
    binding = {
      candidateId: candidate.id,
      releaseId: release?.id ?? 0,
      tag: record.tag,
      version: record.version,
      target: record.target,
      file,
      manifest: verified.package.manifest,
      rawManifest: verified.package.rawManifest,
      signatureText: verified.package.signatureText,
      release: release ?? {
        id: 0,
        tag: record.tag,
        version: record.version,
        body: '',
        releaseUrl: makeReleaseUrl(record.tag, buildConfig),
        prerelease: false,
        assets: []
      }
    }
  }
  return { restored: true }
}

async function restoreState(): Promise<void> {
  if (!runtime || !rootPath) return
  const current = currentVersion()
  const rawCache = runtime.store.get(UPDATE_CACHE_KEY)
  const parsed = parsePersistedCache(rawCache)
  releaseCache = parsed.release
  releaseCacheLastAttemptAt = parsed.lastAttemptAt
  releaseCacheLastSuccessAt = parsed.lastSuccessAt
  lastCheckFailed = Boolean(parsed.lastError)
  checkFailures = parsed.lastError ? 1 : 0

  if (runtime.portable) {
    const candidate = releaseCache && eligibleChannel(releaseCache) &&
      isLaterVersion(current, releaseCache.version)
      ? candidateFromRelease(releaseCache, true, null)
      : parsed.legacyCandidate
        ? candidateFromLegacy(parsed.legacyCandidate)
        : undefined
    state = {
      ...state,
      phase: candidate ? 'unavailable' : 'idle',
      candidate,
      problem: candidate ? makeProblem('UNSUPPORTED', PORTABLE_UPDATE_REASON) : undefined,
      lastAttemptAt: parsed.lastAttemptAt,
      lastSuccessAt: parsed.lastSuccessAt
    }
    return
  }

  handoffRecord = readHandoff()
  let handoffProblem: UpdateProblem | undefined
  if (handoffRecord) {
    const comparison = compareVersions(current, handoffRecord.targetVersion)
    if (comparison !== null && comparison >= 0) {
      persistHandoff(null)
      await clearReadyPackage()
    } else {
      handoffProblem = makeProblem('VERSION_UNCHANGED', '更新未完成，可重新启动安装')
    }
  }

  let baseCandidate: UpdateCandidate | undefined
  let baseProblem: UpdateProblem | undefined
  if (parsed.legacyCandidate) {
    baseCandidate = candidateFromLegacy(parsed.legacyCandidate)
    baseProblem = makeProblem('STALE_TARGET', '旧版更新缓存仅供查看，请重新检查')
    forceCheckOnStartup = true
  } else if (releaseCache) {
    const comparison = compareVersions(current, releaseCache.version)
    if (comparison === -1 && eligibleChannel(releaseCache)) {
      baseCandidate = candidateFromRelease(releaseCache, true, targetForCurrentPlatform())
      // A cached release is not an installation candidate until its current manifest is verified.
      // Do not show a stale check failure as a new installation failure after startup.
      baseProblem = parsed.lastError === 'RATE_LIMITED'
        ? makeProblem('RATE_LIMITED')
        : makeProblem('STALE_TARGET', '正在等待重新核验更新')
      forceCheckOnStartup = parsed.lastError !== 'RATE_LIMITED'
    }
  }

  const restored = await restoreReadyPackage(current)
  if (restored.restored && readyRecord) {
    const restoredCandidate =
      baseCandidate ??
      ({
        id: randomUUID(),
        tag: readyRecord.tag,
        version: readyRecord.version,
        body: '',
        releaseUrl: makeReleaseUrl(readyRecord.tag, buildConfig),
        stale: false,
        target: readyRecord.target,
        size: readyRecord.size
      } satisfies UpdateCandidate)
    const candidate: UpdateCandidate = {
      ...restoredCandidate,
      target: readyRecord.target,
      size: readyRecord.size,
      stale: false
    }
    if (binding) binding.candidateId = candidate.id
    const phase: UpdatePhase = platformName() === 'darwin' ? 'dmgReady' : 'readyToInstall'
    state = {
      ...state,
      phase,
      candidate,
      autoRestart: false,
      problem: handoffProblem,
      lastAttemptAt: parsed.lastAttemptAt,
      lastSuccessAt: parsed.lastSuccessAt
    }
    return
  }

  if (handoffProblem && !readyRecord) {
    state = {
      ...state,
      phase: 'error',
      candidate: baseCandidate,
      autoRestart: false,
      problem: handoffProblem,
      lastAttemptAt: parsed.lastAttemptAt,
      lastSuccessAt: parsed.lastSuccessAt
    }
    return
  }

  if (baseCandidate) {
    state = {
      ...state,
      phase: restored.problem ? 'error' : 'unavailable',
      candidate: baseCandidate,
      autoRestart: false,
      problem: restored.problem ?? baseProblem,
      lastAttemptAt: parsed.lastAttemptAt,
      lastSuccessAt: parsed.lastSuccessAt
    }
    return
  }

  if (parsed.lastError && parsed.lastError !== 'RATE_LIMITED') forceCheckOnStartup = true
  state = {
    ...state,
    phase: restored.problem ? 'error' : parsed.lastError === 'RATE_LIMITED' ? 'unavailable' : 'idle',
    candidate: undefined,
    autoRestart: false,
    problem: restored.problem ?? (parsed.lastError === 'RATE_LIMITED' ? makeProblem('RATE_LIMITED') : undefined),
    lastAttemptAt: parsed.lastAttemptAt,
    lastSuccessAt: parsed.lastSuccessAt
  }
}

function checkRetryOptions(signal: AbortSignal, stage: 'release' | 'manifest' | 'signature') {
  return {
    signal,
    timeoutMs: CHECK_TIMEOUT_MS,
    onRetry: (error: UpdateHttpError) => {
      console.info("[OTA] retry " + stage + " (" + error.code + (error.status ? " " + error.status : "") + ")")
    }
  }
}

async function fetchLatestApi(
  signal: AbortSignal
): Promise<{ status: number; body?: Buffer; retryAt?: number }> {
  return withTransientCheckRetry(async (requestSignal) => {
    const { response } = await fetchWithValidatedRedirects(
      buildConfig.apiUrl,
      apiRedirectPolicy(buildConfig),
      {
        signal: requestSignal,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'MultiDeck'
        }
      }
    )
    if (response.status === 403 || response.status === 429) {
      const retryAfter = response.headers.get('retry-after')
      const resetAt = response.headers.get('x-ratelimit-reset')
      let retryAt: number | undefined
      if (retryAfter) {
        const seconds = Number(retryAfter)
        if (Number.isFinite(seconds) && seconds >= 0) {
          retryAt = Date.now() + seconds * 1000
        } else {
          const date = Date.parse(retryAfter)
          if (!Number.isNaN(date)) retryAt = date
        }
      }
      if (retryAt === undefined && resetAt) {
        const epochSeconds = Number(resetAt)
        if (Number.isFinite(epochSeconds) && epochSeconds > 0) retryAt = epochSeconds * 1000
      }
      await response.body?.cancel().catch(() => undefined)
      return { status: response.status, retryAt }
    }
    const body = await readLimitedResponseBody(response, RELEASE_RESPONSE_MAX_BYTES)
    return { status: response.status, body }
  }, checkRetryOptions(signal, 'release'))
}

async function fetchLatestTagFromRedirect(signal: AbortSignal): Promise<string | null> {
  const timed = createTimedSignal(CHECK_TIMEOUT_MS, signal)
  try {
    const { response, finalUrl } = await fetchWithValidatedRedirects(
      buildConfig.latestPageUrl,
      apiRedirectPolicy(buildConfig),
      {
        signal: timed.signal,
        headers: { 'User-Agent': 'MultiDeck' }
      }
    )
    await response.body?.cancel().catch(() => undefined)
    if (!response.ok) return null
    const url = new URL(finalUrl)
    const match = /\/releases\/tag\/([^/]+)\/?$/.exec(url.pathname)
    if (!match) return null
    const tag = decodeURIComponent(match[1])
    return parseTagVersion(tag) ? tag : null
  } catch {
    return null
  } finally {
    timed.cleanup()
  }
}

async function fetchAssetBytes(
  tag: string,
  name: string,
  maxBytes: number,
  signal: AbortSignal
): Promise<Buffer> {
  return withTransientCheckRetry(async (requestSignal) => {
    const { response } = await fetchWithValidatedRedirects(
      makeReleaseAssetUrl(buildConfig, tag, name),
      assetRedirectPolicy(buildConfig),
      {
        signal: requestSignal,
        headers: {
          Accept: 'application/octet-stream',
          'User-Agent': 'MultiDeck'
        }
      }
    )
    return await readLimitedResponseBody(response, maxBytes)
  }, checkRetryOptions(signal, name === SIGNATURE_FILE ? 'signature' : 'manifest'))
}

function assetByName(release: ReleaseInfo, name: string): ReleaseAsset | undefined {
  return release.assets.find((asset) => asset.name === name)
}

function isAllowedCandidateVersion(version: string): boolean {
  return isAllowedVersion(version, buildConfig.allowedVersions)
}

function candidateUnavailable(
  candidate: UpdateCandidate,
  problem: UpdateProblem,
  attemptAt: number,
  successAt: number
): UpdateResponse {
  binding = null
  setState(
    {
      phase: 'unavailable',
      candidate,
      progress: undefined,
      autoRestart: false,
      problem,
      lastAttemptAt: attemptAt,
      lastSuccessAt: successAt
    },
    'now'
  )
  releaseCacheLastAttemptAt = attemptAt
  releaseCacheLastSuccessAt = successAt
  lastCheckFailed = false
  checkFailures = 0
  persistReleaseCache()
  return { success: false, data: getUpdateState(), error: problem.reason }
}

async function runCheck(background: boolean): Promise<UpdateResponse> {
  const attemptAt = Date.now()
  const previousCandidate = state.candidate ? { ...state.candidate } : undefined
  const controller = new AbortController()
  setState(
    {
      phase: 'checking',
      autoRestart: false,
      problem: undefined,
      lastAttemptAt: attemptAt
    },
    'now'
  )
  releaseCacheLastAttemptAt = attemptAt
  persistReleaseCache()

  try {
    const latest = await fetchLatestApi(controller.signal)
    if (latest.status === 403 || latest.status === 429) {
      return await handleRateLimited(attemptAt, previousCandidate, latest.retryAt)
    }
    if (!latest.body) throw new Error('UPDATE_EMPTY_RESPONSE')
    let json: unknown
    try {
      json = JSON.parse(latest.body.toString('utf8')) as unknown
    } catch {
      throw new Error('UPDATE_INVALID_RESPONSE')
    }
    const parsed = parseLatestRelease(json)
    if (!parsed.ok) throw new Error('UPDATE_INVALID_RESPONSE')
    const release = parsed.release
    releaseCache = release

    if (!eligibleChannel(release) || !isLaterVersion(currentVersion(), release.version)) {
      binding = null
      if (readyRecord && compareVersions(currentVersion(), readyRecord.version) !== -1) {
        await clearReadyPackage()
      }
      const successAt = Date.now()
      releaseCacheLastSuccessAt = successAt
      lastCheckFailed = false
      checkFailures = 0
      setState(
        {
          phase: 'upToDate',
          candidate: undefined,
          progress: undefined,
          autoRestart: false,
          problem: undefined,
          lastAttemptAt: attemptAt,
          lastSuccessAt: successAt
        },
        'now'
      )
      persistReleaseCache()
      return { success: true, data: getUpdateState() }
    }

    const target = targetForCurrentPlatform()
    let candidate = candidateFromRelease(release, false, target)
    if (configBlockedReason) {
      return candidateUnavailable(
        candidate,
        makeProblem('UNSUPPORTED', configBlockedReason),
        attemptAt,
        Date.now()
      )
    }
    if (!isAllowedCandidateVersion(release.version)) {
      return candidateUnavailable(
        candidate,
        makeProblem('UNSUPPORTED', '此测试构建只接受 9.8.0 与 9.8.1'),
        attemptAt,
        Date.now()
      )
    }
    if (!target) {
      return candidateUnavailable(
        candidate,
        makeProblem('UNSUPPORTED', runtime?.portable ? PORTABLE_UPDATE_REASON : '当前系统没有对应的安装包'),
        attemptAt,
        Date.now()
      )
    }
    if (!buildConfig.publicKeyPem) {
      return candidateUnavailable(
        candidate,
        makeProblem('UNSUPPORTED', '此构建未配置更新公钥'),
        attemptAt,
        Date.now()
      )
    }
    const manifestAsset = assetByName(release, MANIFEST_FILE)
    const signatureAsset = assetByName(release, SIGNATURE_FILE)
    if (!manifestAsset || manifestAsset.size <= 0 || manifestAsset.size > MANIFEST_MAX_BYTES) {
      return candidateUnavailable(
        candidate,
        makeProblem('BAD_MANIFEST', 'Release 缺少有效的更新清单'),
        attemptAt,
        Date.now()
      )
    }
    if (!signatureAsset || signatureAsset.size <= 0 || signatureAsset.size > SIGNATURE_MAX_BYTES) {
      return candidateUnavailable(
        candidate,
        makeProblem('BAD_SIGNATURE', 'Release 缺少更新签名'),
        attemptAt,
        Date.now()
      )
    }

    let rawManifest: Buffer
    let signatureBytes: Buffer
    try {
      [rawManifest, signatureBytes] = await Promise.all([
        fetchAssetBytes(release.tag, MANIFEST_FILE, MANIFEST_MAX_BYTES, controller.signal),
        fetchAssetBytes(release.tag, SIGNATURE_FILE, SIGNATURE_MAX_BYTES, controller.signal)
      ])
    } catch (error: unknown) {
      const reason =
        error instanceof UpdateHttpError && error.code === 'TOO_LARGE'
          ? '更新清单或签名超过大小限制'
          : '读取更新清单失败，请重试'
      return candidateUnavailable(
        candidate,
        makeProblem('CHECK_FAILED', reason),
        attemptAt,
        Date.now()
      )
    }
    if (rawManifest.byteLength !== manifestAsset.size) {
      return candidateUnavailable(
        candidate,
        makeProblem('BAD_MANIFEST', '更新清单大小与 Release 资产不符'),
        attemptAt,
        Date.now()
      )
    }
    if (signatureBytes.byteLength !== signatureAsset.size) {
      return candidateUnavailable(
        candidate,
        makeProblem('BAD_SIGNATURE', '更新签名大小与 Release 资产不符'),
        attemptAt,
        Date.now()
      )
    }
    const signatureText = signatureBytes.toString('utf8')
    const validated = validateSignedManifest(rawManifest, signatureText, buildConfig.publicKeyPem, {
      tag: release.tag,
      version: release.version
    })
    if (!validated.ok) {
      return candidateUnavailable(
        candidate,
        makeProblem(validated.code, validated.reason),
        attemptAt,
        Date.now()
      )
    }
    const file = selectManifestFile(validated.manifest, target)
    if (!file) {
      return candidateUnavailable(
        candidate,
        makeProblem('MISSING_ASSET', '此版本没有适用于当前系统的更新包'),
        attemptAt,
        Date.now()
      )
    }
    const releaseFileAsset = assetByName(release, file.name)
    if (!releaseFileAsset || releaseFileAsset.size !== file.size) {
      return candidateUnavailable(
        candidate,
        makeProblem('MISSING_ASSET', 'Release 中的更新包与签名清单不一致'),
        attemptAt,
        Date.now()
      )
    }

    candidate.size = file.size
    const previousBinding = binding
    const normalizedBody = releaseBodyWithoutDuplicateHeading(release.body, release.tag)
    const sameCandidate =
      previousBinding !== null &&
      previousCandidate !== undefined &&
      previousBinding.candidateId === previousCandidate.id &&
      previousBinding.releaseId === release.id &&
      previousBinding.tag === release.tag &&
      previousBinding.version === release.version &&
      previousBinding.target === target &&
      previousBinding.file.name === file.name &&
      previousBinding.file.size === file.size &&
      previousBinding.file.sha512 === file.sha512 &&
      previousBinding.rawManifest.equals(validated.rawManifest) &&
      previousBinding.signatureText === validated.signatureText
    if (sameCandidate && previousCandidate) {
      candidate = {
        ...previousCandidate,
        body: normalizedBody,
        ...(release.name ? { name: release.name } : { name: undefined }),
        ...(release.publishedAt ? { publishedAt: release.publishedAt } : { publishedAt: undefined }),
        releaseUrl: makeReleaseUrl(release.tag, buildConfig),
        stale: false,
        target,
        size: file.size
      }
    }
    const successAt = Date.now()
    binding = {
      candidateId: candidate.id,
      releaseId: release.id,
      tag: release.tag,
      version: release.version,
      target,
      file,
      manifest: validated.manifest,
      rawManifest: validated.rawManifest,
      signatureText: validated.signatureText,
      release
    }
    releaseCacheLastSuccessAt = successAt
    lastCheckFailed = false
    checkFailures = 0
    setState(
      {
        phase: 'available',
        candidate,
        progress: undefined,
        autoRestart: false,
        problem: undefined,
        lastAttemptAt: attemptAt,
        lastSuccessAt: successAt
      },
      'now'
    )
    persistReleaseCache()
    console.log(`[OTA] manifest verified tag=${release.tag} target=${target}`)
    return { success: true, data: getUpdateState() }
  } catch (error: unknown) {
    return handleCheckFailure(error, attemptAt, previousCandidate, background)
  }
}

async function handleRateLimited(
  attemptAt: number,
  previousCandidate?: UpdateCandidate,
  retryAt?: number
): Promise<UpdateResponse> {
  rateLimitUntil = Math.max(rateLimitUntil, retryAt ?? Date.now() + FAILURE_BACKOFF_BASE_MS)
  const cached =
    previousCandidate ??
    (releaseCache && isLaterVersion(currentVersion(), releaseCache.version)
      ? candidateFromRelease(releaseCache, true, targetForCurrentPlatform())
      : undefined)
  if (cached) {
    const candidate = { ...cached, stale: true }
    binding = null
    lastCheckFailed = true
    checkFailures += 1
    setState(
      {
        phase: 'unavailable',
        candidate,
        progress: undefined,
        autoRestart: false,
        problem: makeProblem('RATE_LIMITED', '更新服务繁忙，正在显示上次获取的说明'),
        lastAttemptAt: attemptAt,
        lastSuccessAt: releaseCacheLastSuccessAt
      },
      'now'
    )
    persistReleaseCache('RATE_LIMITED')
    return { success: false, data: getUpdateState(), error: failureReason('RATE_LIMITED') }
  }

  const fallbackTag = await fetchLatestTagFromRedirect(AbortSignal.timeout(CHECK_TIMEOUT_MS))
  let candidate: UpdateCandidate | undefined
  if (fallbackTag) {
    const version = parseTagVersion(fallbackTag)
    if (version && isLaterVersion(currentVersion(), version)) {
      candidate = {
        id: randomUUID(),
        tag: fallbackTag,
        version,
        body: '',
        releaseUrl: makeReleaseUrl(fallbackTag, buildConfig),
        stale: true,
        target: null
      }
    }
  }
  binding = null
  lastCheckFailed = true
  checkFailures += 1
  setState(
    {
      phase: 'error',
      candidate,
      progress: undefined,
      autoRestart: false,
      problem: makeProblem('RATE_LIMITED'),
      lastAttemptAt: attemptAt
    },
    'now'
  )
  persistReleaseCache('RATE_LIMITED')
  return { success: false, data: getUpdateState(), error: failureReason('RATE_LIMITED') }
}

function handleCheckFailure(
  error: unknown,
  attemptAt: number,
  previousCandidate: UpdateCandidate | undefined,
  background: boolean
): UpdateResponse {
  binding = null
  lastCheckFailed = true
  checkFailures += 1
  let reason = '检查失败，请检查网络后重试'
  if (error instanceof UpdateHttpError && error.code === 'ABORTED') {
    reason = '检查已取消'
  } else if ((error instanceof UpdateHttpError && error.code === 'TIMEOUT') || (error instanceof Error && error.name === 'AbortError')) {
    reason = '检查超时，请稍后重试'
  }
  const candidate = previousCandidate ? { ...previousCandidate, stale: true } : state.candidate
  setState(
    {
      phase: background ? 'unavailable' : 'error',
      candidate,
      progress: undefined,
      autoRestart: false,
      problem: makeProblem('CHECK_FAILED', reason),
      lastAttemptAt: attemptAt
    },
    'now'
  )
  persistReleaseCache('CHECK_FAILED')
  return { success: false, data: getUpdateState(), error: reason }
}

function isThrottled(force: boolean): boolean {
  if (force) return false
  const lastAttemptAt = releaseCacheLastAttemptAt
  if (!lastAttemptAt) return false
  const now = Date.now()
  if (rateLimitUntil > now) return true
  if (!lastCheckFailed) return now - lastAttemptAt < CHECK_INTERVAL_MS
  const backoff = Math.min(
    FAILURE_BACKOFF_MAX_MS,
    FAILURE_BACKOFF_BASE_MS * 2 ** Math.min(Math.max(checkFailures - 1, 0), 4)
  )
  return now - lastAttemptAt < backoff
}

export async function initUpdateChecker(nextRuntime: UpdateRuntime): Promise<void> {
  if (initialized) return
  initialized = true
  disposed = false
  runtime = nextRuntime
  buildConfig = getUpdateBuildConfig()
  if (buildConfig.mode === 'dev-test' && app.isPackaged) {
    configBlockedReason = '开发测试更新源不能用于打包版'
  } else if (buildConfig.mode === 'package-test' && !app.isPackaged) {
    configBlockedReason = '打包测试构建只能在安装版运行'
  } else if (buildConfig.mode === 'package-test' && !isAllowedCandidateVersion(app.getVersion())) {
    configBlockedReason = '打包测试版本不在 9.8.0/9.8.1 范围内'
  }
  try {
    rootPath = await ensureUpdateRoot(nextRuntime.userDataPath ?? app.getPath('userData'))
  } catch {
    rootPath = ''
    configBlockedReason = configBlockedReason ?? '更新缓存目录不可用'
  }
  state = {
    ...state,
    currentVersion: currentVersion(),
    autoRestart: false,
    ...(configBlockedReason && !rootPath
      ? { phase: 'error' as const, problem: makeProblem('UNSUPPORTED', configBlockedReason) }
      : {})
  }
  if (rootPath) await restoreState()
  console.log(`[OTA] initialized mode=${buildConfig.mode} phase=${state.phase} version=${state.currentVersion}`)

  focusHandler = (): void => {
    if (!disposed) void checkForUpdate(false, true)
  }
  app.on('browser-window-focus', focusHandler)
  powerMonitor.on('resume', focusHandler)

  startupCheckTimer = setTimeout(() => {
    startupCheckTimer = null
    if (!disposed) void checkForUpdate(forceCheckOnStartup, true)
  }, STARTUP_DELAY_MS)
}

export function getUpdateState(): UpdateState {
  return cloneState()
}

export function checkForUpdate(force = false, background = false): Promise<UpdateResponse> {
  if (!initialized || !runtime) {
    return Promise.resolve({ success: false, error: '更新检查服务未初始化' })
  }
  if (isExecutionPhase(state.phase)) {
    return Promise.resolve({ success: true, data: getUpdateState() })
  }
  if (configBlockedReason) {
    const candidate = state.candidate
    setState(
      {
        phase: candidate ? 'unavailable' : 'error',
        autoRestart: false,
        problem: makeProblem('UNSUPPORTED', configBlockedReason)
      },
      'now'
    )
    return Promise.resolve({ success: false, data: getUpdateState(), error: configBlockedReason })
  }
  if (isThrottled(force)) {
    return Promise.resolve({ success: true, data: getUpdateState() })
  }
  if (inFlightCheck) return inFlightCheck
  inFlightCheck = runCheck(background).finally(() => {
    inFlightCheck = null
  })
  return inFlightCheck
}

function parseCandidateId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (value.length < 1 || value.length > 128) return null
  return /^[A-Za-z0-9_-]+$/.test(value) ? value : null
}

function currentBindingFor(candidateId: unknown): CandidateBinding | null {
  const id = parseCandidateId(candidateId)
  if (!id || !binding || binding.candidateId !== id) return null
  return binding
}

async function runDownload(task: DownloadTask, activeBinding: CandidateBinding): Promise<void> {
  const taskId = task.id
  let tempDir = ''
  try {
    tempDir = await createDownloadTempDir(rootPath)
    const partPath = join(tempDir, DOWNLOAD_PART_FILE)
    const result = await downloadVerifiedPackage({
      url: makeReleaseAssetUrl(buildConfig, activeBinding.tag, activeBinding.file.name),
      destinationPath: partPath,
      expectedSize: activeBinding.file.size,
      expectedSha512: activeBinding.file.sha512,
      config: buildConfig,
      signal: task.controller.signal,
      idleTimeoutMs: DOWNLOAD_IDLE_TIMEOUT_MS,
      onProgress: (received, total) => {
        if (activeTask?.id !== taskId || disposed) return
        const percent = total > 0 ? Math.floor((received / total) * 100) : -1
        setState({ progress: { received, total } }, 'none')
        if (Date.now() - lastBroadcastAt >= 250 || percent !== lastProgressPercent) {
          lastProgressPercent = percent
          emitState()
        }
      }
    })
    if (activeTask?.id !== taskId || disposed) return
    if (!result.ok) {
      await removeReadyDir(rootPath, tempDir.split(/[\\/]/).pop() ?? '').catch(() => undefined)
      setState(
        {
          phase: 'error',
          progress: undefined,
          autoRestart: false,
          problem: makeProblem(result.code, result.reason)
        },
        'now'
      )
      console.log(`[OTA] download failed code=${result.code}`)
      return
    }

    setState({ phase: 'verifying', progress: { received: result.size, total: result.size } }, 'now')
    const committed = await commitDownloadedPackage({
      root: rootPath,
      tempDir,
      partPath,
      manifest: activeBinding.manifest,
      rawManifest: activeBinding.rawManifest,
      signatureText: activeBinding.signatureText,
      targetFile: activeBinding.file,
      target: activeBinding.target,
      config: buildConfig
    })
    if (!committed.ok) {
      await removeReadyDir(rootPath, tempDir.split(/[\\/]/).pop() ?? '').catch(() => undefined)
      setState(
        {
          phase: 'error',
          progress: undefined,
          autoRestart: false,
          problem: makeProblem(committed.code, committed.reason)
        },
        'now'
      )
      console.log(`[OTA] commit failed code=${committed.code}`)
      return
    }
    if (activeTask?.id !== taskId || disposed) return

    readyRecord = committed.record
    console.log(`[OTA] download complete tag=${activeBinding.tag} target=${activeBinding.target}`)

    if (platformName() === 'win32') {
      setState(
        {
          phase: 'readyToInstall',
          progress: undefined,
          problem: undefined,
          autoRestart: false
        },
        'now'
      )
      // Only the explicit update:install action may start NSIS.
      return
    }
    if (platformName() === 'darwin') {
      void beginMacOpen(activeBinding.candidateId)
    }
  } catch {
    if (tempDir) await removeReadyDir(rootPath, tempDir.split(/[\\/]/).pop() ?? '').catch(() => undefined)
    if (activeTask?.id === taskId && !disposed) {
      setState(
        {
          phase: 'error',
          progress: undefined,
          autoRestart: false,
          problem: makeProblem('DOWNLOAD_FAILED')
        },
        'now'
      )
    }
  } finally {
    if (activeTask?.id === taskId) activeTask = null
  }
}

export async function startUpdate(candidateId: unknown): Promise<UpdateResponse> {
  if (!runtime) return { success: false, error: '更新服务未初始化' }
  if (runtime.portable) {
    return { success: false, data: getUpdateState(), error: PORTABLE_UPDATE_REASON }
  }
  const id = parseCandidateId(candidateId)
  if (!id) return { success: false, error: '无效的更新请求' }
  if (activeTask && (state.phase === 'downloading' || state.phase === 'verifying')) {
    if (activeTask.candidateId === id) return { success: true, data: getUpdateState() }
    return {
      success: false,
      data: getUpdateState(),
      error: failureReason('STALE_TARGET')
    }
  }
  if (startPendingId) {
    if (startPendingId === id) return { success: true, data: getUpdateState() }
    return { success: false, data: getUpdateState(), error: failureReason('STALE_TARGET') }
  }
  if (
    (state.phase !== 'available' && state.phase !== 'error') ||
    !binding ||
    binding.candidateId !== id
  ) {
    return {
      success: false,
      data: getUpdateState(),
      error: failureReason('STALE_TARGET')
    }
  }
  if (configBlockedReason || !isAllowedCandidateVersion(binding.version)) {
    return { success: false, data: getUpdateState(), error: failureReason('UNSUPPORTED') }
  }
  startPendingId = id
  try {
    const checked = await checkForUpdate(true)
    if (state.phase !== 'available' || !binding || binding.candidateId !== id) {
      return {
        success: false,
        data: getUpdateState(),
        error:
          state.phase === 'available'
            ? failureReason('STALE_TARGET')
            : checked.error ?? state.problem?.reason ?? failureReason('STALE_TARGET')
      }
    }
    if (configBlockedReason || !isAllowedCandidateVersion(binding.version)) {
      return { success: false, data: getUpdateState(), error: failureReason('UNSUPPORTED') }
    }

    const task: DownloadTask = {
      id: randomUUID(),
      candidateId: id,
      controller: new AbortController()
    }
    activeTask = task
    lastProgressPercent = -1
    setState(
      {
        phase: 'downloading',
        progress: { received: 0, total: binding.file.size },
        autoRestart: false,
        problem: undefined
      },
      'now'
    )
    console.log(`[OTA] download start tag=${binding.tag} target=${binding.target} task=${task.id}`)
    void runDownload(task, binding)
    return { success: true, data: getUpdateState() }
  } finally {
    startPendingId = null
  }
}

export function deferUpdate(candidateId: unknown): UpdateResponse {
  if (platformName() !== 'win32') {
    return { success: false, data: getUpdateState(), error: '仅 Windows 支持稍后重启' }
  }
  const activeBinding = currentBindingFor(candidateId)
  if (!activeBinding) {
    return { success: false, data: getUpdateState(), error: failureReason('STALE_TARGET') }
  }
  if (state.phase !== 'downloading' && state.phase !== 'verifying') {
    return { success: false, data: getUpdateState(), error: failureReason('STALE_TARGET') }
  }
  setState({ autoRestart: false }, 'now')
  return { success: true, data: getUpdateState() }
}

function quitProblemToUpdateProblem(problem?: AppQuitProblem): UpdateProblem {
  switch (problem) {
    case 'WORK_ACTIVE':
      return makeProblem('WORK_ACTIVE')
    case 'SAVE_FAILED':
      return makeProblem('SAVE_FAILED')
    case 'QUIT_TIMEOUT':
      return makeProblem('QUIT_TIMEOUT')
    case 'SAVE_DECLINED':
    default:
      return makeProblem('SAVE_DECLINED')
  }
}

async function revalidateReadyForInstall(candidateId: string): Promise<
  { ok: true; package: ReadyPackage } | { ok: false; problem: UpdateProblem; clear: boolean }
> {
  if (!readyRecord) {
    return { ok: false, problem: makeProblem('STALE_TARGET'), clear: false }
  }
  if (!binding || binding.candidateId !== candidateId) {
    return { ok: false, problem: makeProblem('STALE_TARGET'), clear: false }
  }
  if (
    readyRecord.version !== binding.version ||
    readyRecord.tag !== binding.tag ||
    readyRecord.target !== binding.target ||
    readyRecord.fileName !== binding.file.name
  ) {
    return { ok: false, problem: makeProblem('STALE_TARGET'), clear: false }
  }
  const verified = await verifyReadyPackage(rootPath, readyRecord, buildConfig)
  if (!verified.ok) {
    await clearReadyPackage()
    return {
      ok: false,
      problem: cacheFailureProblem(verified.code, verified.reason),
      clear: true
    }
  }
  return { ok: true, package: verified.package }
}

async function launchInstaller(filePath: string): Promise<{ pid: number }> {
  if (runtime?.spawnInstaller) return await runtime.spawnInstaller(filePath)
  return await new Promise((resolve, reject) => {
    const child = spawn(filePath, ['/S', '--updated', '--force-run'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    })
    child.once('error', reject)
    child.once('spawn', () => {
      const pid = child.pid ?? -1
      child.unref()
      resolve({ pid })
    })
  })
}

async function beginWindowsInstall(candidateId: string): Promise<void> {
  if (!runtime || runtime.portable || platformName() !== 'win32' || installInFlight) return
  if (state.phase !== 'readyToInstall' || state.candidate?.id !== candidateId) return
  installInFlight = true
  try {
    const checked = await revalidateReadyForInstall(candidateId)
    if (!checked.ok) {
      setState(
        {
          phase: checked.clear ? 'error' : 'readyToInstall',
          autoRestart: false,
          problem: checked.problem
        },
        'now'
      )
      return
    }

    const blocker = await runtime.getWorkBlocker()
    if (blocker) {
      setState(
        {
          phase: 'readyToInstall',
          autoRestart: false,
          problem: makeProblem('WORK_ACTIVE', blocker)
        },
        'now'
      )
      return
    }

    const mainWindow = runtime.getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      setState(
        {
          phase: 'readyToInstall',
          autoRestart: false,
          problem: makeProblem('WORK_ACTIVE', '应用已隐藏到托盘，请返回窗口后点击立即重启')
        },
        'now'
      )
      return
    }

    setState(
      {
        phase: 'preparingQuit',
        autoRestart: false,
        problem: undefined
      },
      'now'
    )
    const quitResult = await runtime.requestUpdateQuit()
    if (!quitResult.allowed) {
      setState(
        {
          phase: 'readyToInstall',
          autoRestart: false,
          problem: quitProblemToUpdateProblem(quitResult.problem)
        },
        'now'
      )
      return
    }

    const blockerAfterQuit = await runtime.getWorkBlocker()
    if (blockerAfterQuit) {
      setState(
        {
          phase: 'readyToInstall',
          autoRestart: false,
          problem: makeProblem('WORK_ACTIVE', blockerAfterQuit)
        },
        'now'
      )
      return
    }
    const checkedAfterQuit = await revalidateReadyForInstall(candidateId)
    if (!checkedAfterQuit.ok) {
      setState(
        {
          phase: checkedAfterQuit.clear ? 'error' : 'readyToInstall',
          autoRestart: false,
          problem: checkedAfterQuit.problem
        },
        'now'
      )
      return
    }

    if (buildConfig.mode === 'dev-test') {
      console.log(
        `[OTA][dev-test] would-install tag=${binding?.tag ?? ''} file=${checkedAfterQuit.package.record.fileName}`
      )
      setState({ phase: 'readyToInstall', autoRestart: false, problem: undefined }, 'now')
      return
    }

    const handoff: HandoffRecord = {
      schema: 1,
      fromVersion: currentVersion(),
      targetVersion: readyRecord?.version ?? checkedAfterQuit.package.record.version,
      at: Date.now()
    }
    persistHandoff(handoff)
    try {
      const launched = await launchInstaller(checkedAfterQuit.package.filePath)
      console.log(`[OTA] install spawn pid=${launched.pid} tag=${binding?.tag ?? ''}`)
    } catch {
      persistHandoff(null)
      setState(
        {
          phase: 'readyToInstall',
          autoRestart: false,
          problem: makeProblem('LAUNCH_FAILED')
        },
        'now'
      )
      return
    }
    setState({ phase: 'installing', autoRestart: false, problem: undefined }, 'now')
    runtime.confirmUpdateQuit()
  } finally {
    installInFlight = false
  }
}

export function installUpdate(candidateId: unknown): UpdateResponse {
  if (!runtime) return { success: false, error: '更新服务未初始化' }
  if (runtime.portable) {
    return { success: false, data: getUpdateState(), error: PORTABLE_UPDATE_REASON }
  }
  if (platformName() !== 'win32') {
    return { success: false, data: getUpdateState(), error: '仅 Windows 支持自动安装' }
  }
  const id = parseCandidateId(candidateId)
  if (!id || state.candidate?.id !== id) {
    return { success: false, data: getUpdateState(), error: failureReason('STALE_TARGET') }
  }
  if (state.phase !== 'readyToInstall') {
    return { success: false, data: getUpdateState(), error: failureReason('STALE_TARGET') }
  }
  if (!installInFlight) void beginWindowsInstall(id)
  return { success: true, data: getUpdateState() }
}

async function beginMacOpen(candidateId: string): Promise<void> {
  if (!runtime || platformName() !== 'darwin') return
  if (
    (state.phase !== 'verifying' && state.phase !== 'dmgReady') ||
    state.candidate?.id !== candidateId
  ) {
    return
  }
  const checked = await revalidateReadyForInstall(candidateId)
  if (!checked.ok) {
    setState(
      {
        phase: checked.clear ? 'error' : 'dmgReady',
        autoRestart: false,
        problem: checked.problem
      },
      'now'
    )
    return
  }
  if (buildConfig.mode === 'dev-test') {
    console.log(`[OTA][dev-test] would-open tag=${binding?.tag ?? ''} file=${checked.package.record.fileName}`)
    setState({ phase: 'dmgReady', autoRestart: false, problem: undefined }, 'now')
    return
  }
  setState({ phase: 'openingDmg', autoRestart: false, problem: undefined }, 'now')
  let openError = ''
  try {
    openError = runtime.openPath
      ? await runtime.openPath(checked.package.filePath)
      : await shell.openPath(checked.package.filePath)
  } catch {
    openError = 'OPEN_FAILED'
  }
  if (openError) {
    setState(
      {
        phase: 'dmgReady',
        autoRestart: false,
        problem: makeProblem('LAUNCH_FAILED', '无法打开 DMG，可重新打开或在访达中显示')
      },
      'now'
    )
    return
  }
  setState({ phase: 'dmgReady', autoRestart: false, problem: undefined }, 'now')
  console.log(`[OTA] open-dmg tag=${binding?.tag ?? ''}`)
}

export async function openDmgUpdate(candidateId: unknown): Promise<UpdateResponse> {
  if (platformName() !== 'darwin') {
    return { success: false, data: getUpdateState(), error: '仅 macOS 支持打开 DMG' }
  }
  const id = parseCandidateId(candidateId)
  if (!id || state.candidate?.id !== id) {
    return { success: false, data: getUpdateState(), error: failureReason('STALE_TARGET') }
  }
  if (state.phase !== 'dmgReady') {
    return { success: false, data: getUpdateState(), error: failureReason('STALE_TARGET') }
  }
  await beginMacOpen(id)
  return { success: !state.problem, data: getUpdateState(), error: state.problem?.reason }
}

export async function revealDmgUpdate(candidateId: unknown): Promise<UpdateResponse> {
  if (!runtime || platformName() !== 'darwin') {
    return { success: false, data: getUpdateState(), error: '仅 macOS 支持定位 DMG' }
  }
  const id = parseCandidateId(candidateId)
  if (!id || state.candidate?.id !== id || state.phase !== 'dmgReady') {
    return { success: false, data: getUpdateState(), error: failureReason('STALE_TARGET') }
  }
  const checked = await revalidateReadyForInstall(id)
  if (!checked.ok) {
    setState(
      {
        phase: checked.clear ? 'error' : 'dmgReady',
        autoRestart: false,
        problem: checked.problem
      },
      'now'
    )
    return { success: false, data: getUpdateState(), error: checked.problem.reason }
  }
  if (runtime.showItemInFolder) runtime.showItemInFolder(checked.package.filePath)
  else shell.showItemInFolder(checked.package.filePath)
  return { success: true, data: getUpdateState() }
}

export function shutdownUpdateChecker(): void {
  disposed = true
  if (startupCheckTimer) {
    clearTimeout(startupCheckTimer)
    startupCheckTimer = null
  }
  if (focusHandler) {
    app.off('browser-window-focus', focusHandler)
    powerMonitor.off('resume', focusHandler)
    focusHandler = null
  }
  if (broadcastTimer) {
    clearTimeout(broadcastTimer)
    broadcastTimer = null
  }
  if (activeTask) {
    activeTask.controller.abort()
    activeTask = null
  }
}

// Exported for pure-function verification in local acceptance.
export { compareVersions, normalizeVersion, parseTagVersion }
