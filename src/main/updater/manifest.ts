import { createPublicKey, verify } from 'crypto'
import type { UpdateBuildConfig } from './buildConfig'
import type { UpdateProblemCode, UpdateTarget } from '../../shared/types/update'

export const MANIFEST_MAX_BYTES = 64 * 1024
export const SIGNATURE_MAX_BYTES = 1024
export const PACKAGE_MAX_BYTES = 1024 * 1024 * 1024
export const RELEASE_RESPONSE_MAX_BYTES = 2 * 1024 * 1024

export type UpdatePlatform = 'win32' | 'darwin'
export type UpdateArch = 'x64' | 'arm64'

export interface UpdateManifestFile {
  platform: UpdatePlatform
  arch: UpdateArch
  name: string
  size: number
  sha512: string
}

export interface UpdateManifest {
  schema: 1
  appId: 'com.multichat.app'
  repository: 'max-doo/MultiChat-desk'
  channel: 'stable'
  tag: string
  version: string
  files: UpdateManifestFile[]
}

export interface ReleaseAsset {
  name: string
  size: number
}

export interface ReleaseInfo {
  id: number
  tag: string
  version: string
  name?: string
  publishedAt?: string
  body: string
  releaseUrl: string
  prerelease: boolean
  assets: ReleaseAsset[]
}

export type ParsedReleaseResult =
  | { ok: true; release: ReleaseInfo }
  | { ok: false; reason: string }

export type ManifestValidationResult =
  | {
      ok: true
      manifest: UpdateManifest
      rawManifest: Buffer
      signatureText: string
    }
  | { ok: false; code: Extract<UpdateProblemCode, 'BAD_SIGNATURE' | 'BAD_MANIFEST'>; reason: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key))
}

export function parseTagVersion(tag: string): string | null {
  const match = /^[vV]?(\d+\.\d+\.\d+)$/.exec(tag.trim())
  return match ? match[1] : null
}

export function normalizeVersion(raw: string): string | null {
  const value = raw.trim()
  if (/^\d+\.\d+\.\d+$/.test(value)) return value
  return parseTagVersion(value)
}

export function compareVersions(left: string, right: string): number | null {
  const leftVersion = normalizeVersion(left)
  const rightVersion = normalizeVersion(right)
  if (!leftVersion || !rightVersion) return null
  const leftParts = leftVersion.split('.').map((part) => BigInt(part))
  const rightParts = rightVersion.split('.').map((part) => BigInt(part))
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] > rightParts[index]) return 1
    if (leftParts[index] < rightParts[index]) return -1
  }
  return 0
}

export function isLaterVersion(current: string, latest: string): boolean {
  return compareVersions(current, latest) === -1
}

export function isAllowedVersion(version: string, allowedVersions?: string[]): boolean {
  if (!allowedVersions || allowedVersions.length === 0) return true
  const normalized = normalizeVersion(version)
  return normalized !== null && allowedVersions.some((item) => normalizeVersion(item) === normalized)
}

export function isSafeSingleSegmentName(value: string): boolean {
  if (!value || value === '.' || value === '..') return false
  if (value.length > 200) return false
  return /^[A-Za-z0-9._-]+$/.test(value)
}

export function canonicalFileName(target: UpdateTarget, version: string): string {
  const normalized = normalizeVersion(version)
  if (!normalized) throw new Error('INVALID_VERSION')
  switch (target) {
    case 'win-x64':
      return `MultiDeck.Setup.${normalized}.exe`
    case 'mac-arm64':
      return `MultiDeck-${normalized}-arm64.dmg`
    case 'mac-x64':
      return `MultiDeck-${normalized}-x64.dmg`
  }
}

export function targetForPlatform(
  platform: NodeJS.Platform,
  arch: string,
  runningUnderArm64Translation = false
): UpdateTarget | null {
  if (platform === 'win32' && arch === 'x64') return 'win-x64'
  if (platform === 'darwin') {
    if (arch === 'arm64' || runningUnderArm64Translation) return 'mac-arm64'
    if (arch === 'x64') return 'mac-x64'
  }
  return null
}

export function targetPlatformArch(target: UpdateTarget): { platform: UpdatePlatform; arch: UpdateArch } {
  switch (target) {
    case 'win-x64':
      return { platform: 'win32', arch: 'x64' }
    case 'mac-arm64':
      return { platform: 'darwin', arch: 'arm64' }
    case 'mac-x64':
      return { platform: 'darwin', arch: 'x64' }
  }
}

export function makeReleaseUrl(tag: string, config?: UpdateBuildConfig): string {
  const base = config?.releasePageBase ?? 'https://github.com/max-doo/MultiChat-desk/releases/tag'
  return `${base}/${encodeURIComponent(tag)}`
}

export function makeReleaseAssetUrl(config: UpdateBuildConfig, tag: string, name: string): string {
  return `${config.releaseDownloadBase}/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`
}

export function validateAllowedAssetUrl(rawUrl: string, config: UpdateBuildConfig): URL | null {
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== config.assetProtocol) return null
    if (url.username || url.password) return null
    if (!config.allowedAssetHosts.includes(url.host)) return null
    return url
  } catch {
    return null
  }
}

export function resolveAllowedRedirect(
  currentUrl: string,
  location: string | null,
  config: UpdateBuildConfig
): URL | null {
  if (!location) return null
  try {
    const next = new URL(location, currentUrl)
    return validateAllowedAssetUrl(next.href, config)
  } catch {
    return null
  }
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

function parseManifestFiles(value: unknown, version: string): UpdateManifestFile[] | null {
  if (!Array.isArray(value)) return null
  const files: UpdateManifestFile[] = []
  const targets = new Set<string>()
  const names = new Set<string>()

  for (const entry of value) {
    if (!isRecord(entry) || !hasOnlyKeys(entry, ['platform', 'arch', 'name', 'size', 'sha512'])) {
      return null
    }
    if (entry.platform !== 'win32' && entry.platform !== 'darwin') return null
    if (entry.arch !== 'x64' && entry.arch !== 'arm64') return null
    if (entry.platform === 'win32' && entry.arch !== 'x64') return null
    if (typeof entry.name !== 'string' || !isSafeSingleSegmentName(entry.name)) return null
    if (!isSafeInteger(entry.size) || entry.size <= 0 || entry.size > PACKAGE_MAX_BYTES) return null
    if (typeof entry.sha512 !== 'string' || !decodeBase64Exact(entry.sha512, 64)) return null

    const target =
      entry.platform === 'win32'
        ? 'win-x64'
        : entry.arch === 'arm64'
          ? 'mac-arm64'
          : 'mac-x64'
    if (entry.name !== canonicalFileName(target, version)) return null

    const targetKey = `${entry.platform}-${entry.arch}`
    if (targets.has(targetKey) || names.has(entry.name)) return null
    targets.add(targetKey)
    names.add(entry.name)
    files.push({
      platform: entry.platform,
      arch: entry.arch,
      name: entry.name,
      size: entry.size,
      sha512: entry.sha512
    })
  }

  return files
}

export function validateSignedManifest(
  rawManifest: Uint8Array,
  signatureText: string,
  publicKeyPem: string,
  expected: { tag: string; version: string }
): ManifestValidationResult {
  if (rawManifest.byteLength === 0 || rawManifest.byteLength > MANIFEST_MAX_BYTES) {
    return { ok: false, code: 'BAD_MANIFEST', reason: '更新清单大小异常' }
  }
  if (signatureText.length === 0 || Buffer.byteLength(signatureText, 'utf8') > SIGNATURE_MAX_BYTES) {
    return { ok: false, code: 'BAD_SIGNATURE', reason: '更新签名缺失或大小异常' }
  }

  const signature = decodeBase64Exact(signatureText, 64)
  if (!signature) {
    return { ok: false, code: 'BAD_SIGNATURE', reason: '更新签名格式无效' }
  }

  let publicKey: ReturnType<typeof createPublicKey>
  try {
    publicKey = createPublicKey(publicKeyPem)
    if (publicKey.asymmetricKeyType !== 'ed25519') {
      return { ok: false, code: 'BAD_SIGNATURE', reason: '更新公钥类型无效' }
    }
  } catch {
    return { ok: false, code: 'BAD_SIGNATURE', reason: '更新公钥无效' }
  }

  const rawBuffer = Buffer.from(rawManifest)
  let signatureValid = false
  try {
    signatureValid = verify(null, rawBuffer, publicKey, signature)
  } catch {
    signatureValid = false
  }
  if (!signatureValid) {
    return { ok: false, code: 'BAD_SIGNATURE', reason: '更新清单签名无效' }
  }

  let parsed: unknown
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(rawBuffer)
    parsed = JSON.parse(text) as unknown
  } catch {
    return { ok: false, code: 'BAD_MANIFEST', reason: '更新清单不是有效 JSON' }
  }

  if (
    !isRecord(parsed) ||
    !hasOnlyKeys(parsed, ['schema', 'appId', 'repository', 'channel', 'tag', 'version', 'files'])
  ) {
    return { ok: false, code: 'BAD_MANIFEST', reason: '更新清单格式无效' }
  }
  if (parsed.schema !== 1) {
    return { ok: false, code: 'BAD_MANIFEST', reason: '更新清单版本不受支持' }
  }
  if (parsed.appId !== 'com.multichat.app') {
    return { ok: false, code: 'BAD_MANIFEST', reason: '更新清单应用标识不匹配' }
  }
  if (parsed.repository !== 'max-doo/MultiChat-desk') {
    return { ok: false, code: 'BAD_MANIFEST', reason: '更新清单仓库不匹配' }
  }
  if (parsed.channel !== 'stable') {
    return { ok: false, code: 'BAD_MANIFEST', reason: '更新清单渠道不受支持' }
  }
  if (typeof parsed.tag !== 'string' || parsed.tag !== expected.tag) {
    return { ok: false, code: 'BAD_MANIFEST', reason: '更新清单标签与 Release 不一致' }
  }
  if (typeof parsed.version !== 'string' || parsed.version !== expected.version) {
    return { ok: false, code: 'BAD_MANIFEST', reason: '更新清单版本与 Release 不一致' }
  }
  if (parseTagVersion(parsed.tag) !== parsed.version) {
    return { ok: false, code: 'BAD_MANIFEST', reason: '更新清单标签与版本不一致' }
  }

  const files = parseManifestFiles(parsed.files, expected.version)
  if (!files) {
    return { ok: false, code: 'BAD_MANIFEST', reason: '更新清单文件记录无效' }
  }

  return {
    ok: true,
    manifest: {
      schema: 1,
      appId: 'com.multichat.app',
      repository: 'max-doo/MultiChat-desk',
      channel: 'stable',
      tag: expected.tag,
      version: expected.version,
      files
    },
    rawManifest: rawBuffer,
    signatureText: signatureText.trim()
  }
}

export function selectManifestFile(
  manifest: UpdateManifest,
  target: UpdateTarget
): UpdateManifestFile | null {
  const { platform, arch } = targetPlatformArch(target)
  return manifest.files.find((file) => file.platform === platform && file.arch === arch) ?? null
}

export function parseLatestRelease(value: unknown): ParsedReleaseResult {
  if (!isRecord(value)) return { ok: false, reason: 'Release 响应格式无效' }
  if (!isSafeInteger(value.id) || value.id <= 0) {
    return { ok: false, reason: 'Release 标识无效' }
  }
  if (typeof value.tag_name !== 'string') {
    return { ok: false, reason: 'Release 版本标签无效' }
  }
  const version = parseTagVersion(value.tag_name)
  if (!version) return { ok: false, reason: 'Release 版本格式无效' }
  if (value.draft === true) return { ok: false, reason: 'Release 仍是草稿' }
  if (typeof value.draft !== 'boolean' || typeof value.prerelease !== 'boolean') {
    return { ok: false, reason: 'Release 状态字段无效' }
  }
  if (value.body !== null && value.body !== undefined && typeof value.body !== 'string') {
    return { ok: false, reason: 'Release 正文无效' }
  }
  if (value.name !== null && value.name !== undefined && typeof value.name !== 'string') {
    return { ok: false, reason: 'Release 标题无效' }
  }
  if (
    value.published_at !== null &&
    value.published_at !== undefined &&
    (typeof value.published_at !== 'string' || Number.isNaN(Date.parse(value.published_at)))
  ) {
    return { ok: false, reason: 'Release 时间无效' }
  }
  if (!Array.isArray(value.assets)) {
    return { ok: false, reason: 'Release 资产列表无效' }
  }

  const assets: ReleaseAsset[] = []
  const seenNames = new Set<string>()
  for (const asset of value.assets) {
    if (!isRecord(asset)) return { ok: false, reason: 'Release 资产格式无效' }
    if (typeof asset.name !== 'string' || !asset.name) {
      return { ok: false, reason: 'Release 资产名称无效' }
    }
    if (!isSafeInteger(asset.size) || asset.size < 0) {
      return { ok: false, reason: 'Release 资产大小无效' }
    }
    if (seenNames.has(asset.name)) {
      return { ok: false, reason: 'Release 包含重名资产' }
    }
    seenNames.add(asset.name)
    assets.push({ name: asset.name, size: asset.size })
  }

  const name = typeof value.name === 'string' ? value.name.trim() : ''
  const publishedAt = typeof value.published_at === 'string' ? value.published_at : undefined
  return {
    ok: true,
    release: {
      id: value.id,
      tag: value.tag_name,
      version,
      name: name || undefined,
      publishedAt,
      body: typeof value.body === 'string' ? value.body : '',
      releaseUrl: makeReleaseUrl(value.tag_name),
      prerelease: value.prerelease,
      assets
    }
  }
}
