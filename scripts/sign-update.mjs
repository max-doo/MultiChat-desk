import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const APP_ID = 'com.multichat.app'
const REPOSITORY = 'max-doo/MultiChat-desk'
const CHANNEL = 'stable'
const MANIFEST_NAME = 'multideck-update.json'
const SIGNATURE_NAME = 'multideck-update.json.sig'
const MANIFEST_MAX_BYTES = 64 * 1024
const SIGNATURE_MAX_BYTES = 1024
const PACKAGE_MAX_BYTES = 1024 * 1024 * 1024

function fail(message) {
  throw new Error(message)
}

function parseArguments(argv) {
  const command = argv[0]
  if (command !== 'sign' && command !== 'verify') {
    fail('用法: sign-update.mjs <sign|verify> --tag <tag> --dir <目录> ...')
  }
  const allowed = command === 'sign'
    ? new Set(['tag', 'dir', 'key-file'])
    : new Set(['tag', 'dir', 'public-key'])
  const options = {}
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) fail(`未知参数: ${token}`)
    const name = token.slice(2)
    if (!allowed.has(name)) fail(`不支持的参数: --${name}`)
    if (Object.prototype.hasOwnProperty.call(options, name)) fail(`重复参数: --${name}`)
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) fail(`参数 --${name} 缺少值`)
    options[name] = value
    index += 1
  }
  for (const name of allowed) {
    if (!options[name]) fail(`缺少参数: --${name}`)
  }
  return { command, options }
}

function parseTag(tag) {
  const match = /^(v)?(\d+)\.(\d+)\.(\d+)$/.exec(tag)
  if (!match) fail('tag 必须是 X.Y.Z 或 vX.Y.Z')
  return `${match[2]}.${match[3]}.${match[4]}`
}

function packageSpecs(version) {
  return [
    {
      platform: 'win32',
      arch: 'x64',
      name: `MultiDeck.Setup.${version}.exe`
    },
    {
      platform: 'darwin',
      arch: 'arm64',
      name: `MultiDeck-${version}-arm64.dmg`
    },
    {
      platform: 'darwin',
      arch: 'x64',
      name: `MultiDeck-${version}-x64.dmg`
    }
  ]
}

function fingerprint(publicKey) {
  const key = publicKey.type === 'public' ? publicKey : createPublicKey(publicKey)
  const der = key.export({ type: 'spki', format: 'der' })
  return createHash('sha256').update(der).digest('hex')
}

function decodeSignature(text) {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    fail('签名文件不是有效的 Base64')
  }
  const decoded = Buffer.from(trimmed, 'base64')
  if (decoded.length !== 64 || decoded.toString('base64') !== trimmed) {
    fail('签名必须恰好解码为 64 字节')
  }
  return decoded
}

async function readEd25519PrivateKey(path) {
  let pem
  try {
    pem = await readFile(path, 'utf8')
  } catch {
    fail('无法读取私钥文件')
  }
  try {
    const key = createPrivateKey(pem)
    if (key.asymmetricKeyType !== 'ed25519') fail('私钥必须是 Ed25519')
    return key
  } catch {
    fail('私钥文件无效或不是 Ed25519 PKCS#8 PEM')
  }
}

async function readEd25519PublicKey(path) {
  let pem
  try {
    pem = await readFile(path, 'utf8')
  } catch {
    fail('无法读取公钥文件')
  }
  try {
    const key = createPublicKey(pem)
    if (key.asymmetricKeyType !== 'ed25519') fail('公钥必须是 Ed25519')
    return key
  } catch {
    fail('公钥文件无效或不是 Ed25519 SPKI PEM')
  }
}

async function assertDirectory(path) {
  let stat
  try {
    stat = await lstat(path)
  } catch {
    fail('发布目录不存在')
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) fail('发布目录不能是符号链接或普通文件')
}

async function listRegularEntries(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const names = new Set()
  for (const entry of entries) {
    if (entry.isSymbolicLink()) fail(`拒绝符号链接: ${entry.name}`)
    if (!entry.isFile()) fail(`发布目录只允许普通文件: ${entry.name}`)
    const lower = entry.name.toLowerCase()
    if (names.has(lower)) fail(`存在仅大小写不同的重复文件: ${entry.name}`)
    names.add(lower)
  }
  return entries.map((entry) => entry.name)
}

async function inspectPackage(path) {
  let stat
  try {
    stat = await lstat(path)
  } catch {
    fail(`缺少文件: ${path}`)
  }
  if (stat.isSymbolicLink() || !stat.isFile()) fail(`更新包必须是普通文件: ${path}`)
  if (stat.size <= 0 || stat.size > PACKAGE_MAX_BYTES) fail(`更新包大小无效: ${path}`)

  const hash = createHash('sha512')
  let size = 0
  for await (const chunk of createReadStream(path)) {
    size += chunk.length
    if (size > PACKAGE_MAX_BYTES) fail(`更新包超过 1 GiB: ${path}`)
    hash.update(chunk)
  }
  if (size !== stat.size) fail(`更新包在读取期间发生变化: ${path}`)
  return { size, sha512: hash.digest('base64') }
}

function validateManifestShape(manifest, tag, version) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    fail('更新清单不是 JSON 对象')
  }
  const keys = Object.keys(manifest).sort()
  const expectedKeys = ['appId', 'channel', 'files', 'repository', 'schema', 'tag', 'version'].sort()
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) {
    fail('更新清单字段集合无效')
  }
  if (
    manifest.schema !== 1 ||
    manifest.appId !== APP_ID ||
    manifest.repository !== REPOSITORY ||
    manifest.channel !== CHANNEL ||
    manifest.tag !== tag ||
    manifest.version !== version
  ) {
    fail('更新清单身份、渠道、标签或版本不匹配')
  }
  if (!Array.isArray(manifest.files)) fail('更新清单缺少文件列表')
  const specs = packageSpecs(version)
  if (manifest.files.length !== specs.length) fail('更新清单必须包含三个平台的规范安装包')

  for (const spec of specs) {
    const matches = manifest.files.filter((file) =>
      file &&
      typeof file === 'object' &&
      file.platform === spec.platform &&
      file.arch === spec.arch
    )
    if (matches.length !== 1) fail(`更新清单的平台记录不唯一: ${spec.platform}/${spec.arch}`)
    const file = matches[0]
    const fileKeys = Object.keys(file).sort()
    const expectedFileKeys = ['arch', 'name', 'platform', 'sha512', 'size'].sort()
    if (
      fileKeys.length !== expectedFileKeys.length ||
      fileKeys.some((key, index) => key !== expectedFileKeys[index])
    ) {
      fail(`更新清单文件记录字段无效: ${spec.name}`)
    }
    if (file.name !== spec.name) fail(`更新清单文件名不是规范名称: ${spec.name}`)
    if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > PACKAGE_MAX_BYTES) {
      fail(`更新清单大小无效: ${spec.name}`)
    }
    if (typeof file.sha512 !== 'string') fail(`更新清单摘要无效: ${spec.name}`)
    const decoded = Buffer.from(file.sha512, 'base64')
    if (
      file.sha512.length !== 88 ||
      decoded.length !== 64 ||
      decoded.toString('base64') !== file.sha512
    ) {
      fail(`更新清单 SHA-512 必须是规范 Base64: ${spec.name}`)
    }
  }
}

function assertEntrySet(names, specs, requireSignature) {
  const lowerNames = new Set(names.map((name) => name.toLowerCase()))
  const packageNames = new Set(specs.map((spec) => spec.name.toLowerCase()))
  const allNames = new Set([...packageNames, MANIFEST_NAME, SIGNATURE_NAME])

  for (const spec of specs) {
    if (!lowerNames.has(spec.name.toLowerCase())) fail(`缺少规范更新包: ${spec.name}`)
  }

  if (requireSignature) {
    if (!lowerNames.has(MANIFEST_NAME) || !lowerNames.has(SIGNATURE_NAME)) {
      fail('缺少更新清单或签名')
    }
    for (const name of names) {
      if (!allNames.has(name.toLowerCase())) fail(`发布目录包含多余或非规范文件: ${name}`)
    }
    return
  }

  if (lowerNames.has(MANIFEST_NAME) || lowerNames.has(SIGNATURE_NAME)) {
    fail('已有更新清单或签名，拒绝覆盖')
  }
  for (const name of names) {
    if (!packageNames.has(name.toLowerCase())) fail(`发布目录包含多余或非规范文件: ${name}`)
  }
}

async function createManifest(dir, tag, version) {
  const manifest = {
    schema: 1,
    appId: APP_ID,
    repository: REPOSITORY,
    channel: CHANNEL,
    tag,
    version,
    files: []
  }
  for (const spec of packageSpecs(version)) {
    const details = await inspectPackage(resolve(dir, spec.name))
    manifest.files.push({ ...spec, ...details })
  }
  return manifest
}

async function verifySignedDirectory({ tag, dir, publicKey, version, specs, names }) {
  assertEntrySet(names, specs, true)
  const manifestPath = resolve(dir, MANIFEST_NAME)
  const signaturePath = resolve(dir, SIGNATURE_NAME)
  const [manifestStat, signatureStat] = await Promise.all([lstat(manifestPath), lstat(signaturePath)])
  if (
    manifestStat.isSymbolicLink() ||
    !manifestStat.isFile() ||
    signatureStat.isSymbolicLink() ||
    !signatureStat.isFile()
  ) {
    fail('更新清单或签名必须是普通文件')
  }
  if (
    manifestStat.size <= 0 ||
    manifestStat.size > MANIFEST_MAX_BYTES ||
    signatureStat.size <= 0 ||
    signatureStat.size > SIGNATURE_MAX_BYTES
  ) {
    fail('更新清单或签名大小超出限制')
  }

  const [rawManifest, signatureText] = await Promise.all([
    readFile(manifestPath),
    readFile(signaturePath, 'utf8')
  ])
  const signatureBytes = decodeSignature(signatureText)
  let valid = false
  try {
    valid = verify(null, rawManifest, publicKey, signatureBytes)
  } catch {
    valid = false
  }
  if (!valid) fail('更新清单签名无效')

  let manifest
  try {
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawManifest))
  } catch {
    fail('更新清单不是有效的 UTF-8 JSON')
  }
  validateManifestShape(manifest, tag, version)

  for (const spec of specs) {
    const file = manifest.files.find((item) => item.platform === spec.platform && item.arch === spec.arch)
    const details = await inspectPackage(resolve(dir, spec.name))
    if (file.size !== details.size || file.sha512 !== details.sha512) {
      fail(`更新包与清单不一致: ${spec.name}`)
    }
  }
  return manifest
}

async function signRelease(options) {
  const tag = options.tag
  const version = parseTag(tag)
  const dir = resolve(options.dir)
  const privateKey = await readEd25519PrivateKey(resolve(options['key-file']))
  const publicKey = createPublicKey(privateKey)
  await assertDirectory(dir)
  const names = await listRegularEntries(dir)
  const specs = packageSpecs(version)
  assertEntrySet(names, specs, false)

  const manifest = await createManifest(dir, tag, version)
  const rawManifest = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  const signatureText = sign(null, rawManifest, privateKey).toString('base64')
  const manifestPath = resolve(dir, MANIFEST_NAME)
  const signaturePath = resolve(dir, SIGNATURE_NAME)
  let wroteManifest = false
  try {
    await writeFile(manifestPath, rawManifest, { flag: 'wx' })
    wroteManifest = true
    await writeFile(signaturePath, signatureText, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if (wroteManifest) await unlink(manifestPath).catch(() => undefined)
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    fail(code === 'EEXIST' ? '更新清单或签名已存在，拒绝覆盖' : '写入更新清单或签名失败')
  }

  const verifiedNames = await listRegularEntries(dir)
  await verifySignedDirectory({
    tag,
    dir,
    publicKey,
    version,
    specs,
    names: verifiedNames
  })
  return fingerprint(publicKey)
}

async function verifyRelease(options) {
  const tag = options.tag
  const version = parseTag(tag)
  const dir = resolve(options.dir)
  const publicKey = await readEd25519PublicKey(resolve(options['public-key']))
  await assertDirectory(dir)
  const names = await listRegularEntries(dir)
  const specs = packageSpecs(version)
  await verifySignedDirectory({
    tag,
    dir,
    publicKey,
    version,
    specs,
    names
  })
  return fingerprint(publicKey)
}

async function main() {
  const { command, options } = parseArguments(process.argv.slice(2))
  const printFingerprint = command === 'sign'
    ? await signRelease(options)
    : await verifyRelease(options)
  console.log(`SHA256:${printFingerprint}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
