import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  compareVersions,
  isLaterVersion,
  parseLatestRelease,
  parseTagVersion,
  resolveAllowedRedirect,
  selectManifestFile,
  validateSignedManifest
} from '../../src/main/updater/manifest'
import {
  UpdateHttpError,
  assetRedirectPolicy,
  fetchWithValidatedRedirects
} from '../../src/main/updater/http'
import { downloadVerifiedPackage } from '../../src/main/updater/download'
import {
  DOWNLOAD_PART_FILE,
  commitDownloadedPackage,
  createDownloadTempDir,
  ensureUpdateRoot,
  readReadyRecord,
  verifyReadyPackage,
  cleanupUpdateTemps
} from '../../src/main/updater/cache'
import type { UpdateBuildConfig } from '../../src/main/updater/buildConfig'

const repoRoot = resolve(__dirname, '../..')
const tmpRoot = mkdtempSync(join(tmpdir(), 'multideck-ota-test-'))

afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true })
})

function sha512(data: Uint8Array): string {
  return createHash('sha512').update(data).digest('base64')
}

function testConfig(publicKeyPem: string): UpdateBuildConfig {
  return {
    mode: 'production',
    appId: 'com.multichat.app',
    repository: 'max-doo/MultiChat-desk',
    channel: 'stable',
    apiUrl: 'https://api.github.com/repos/max-doo/MultiChat-desk/releases/latest',
    latestPageUrl: 'https://github.com/max-doo/MultiChat-desk/releases/latest',
    releaseDownloadBase: 'https://github.com/max-doo/MultiChat-desk/releases/download',
    releasePageBase: 'https://github.com/max-doo/MultiChat-desk/releases/tag',
    allowedApiHosts: ['api.github.com', 'github.com'],
    allowedAssetHosts: ['github.com', 'release-assets.githubusercontent.com'],
    assetProtocol: 'https:',
    publicKeyPem
  }
}

function makeKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    privateKey,
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  }
}

function makeManifest(overrides: Record<string, unknown> = {}) {
  const files = [
    {
      platform: 'win32',
      arch: 'x64',
      name: 'MultiDeck.Setup.9.8.1.exe',
      size: 4,
      sha512: sha512(Buffer.from('abcd'))
    },
    {
      platform: 'darwin',
      arch: 'arm64',
      name: 'MultiDeck-9.8.1-arm64.dmg',
      size: 4,
      sha512: sha512(Buffer.from('abcd'))
    },
    {
      platform: 'darwin',
      arch: 'x64',
      name: 'MultiDeck-9.8.1-x64.dmg',
      size: 4,
      sha512: sha512(Buffer.from('abcd'))
    }
  ]
  return {
    schema: 1,
    appId: 'com.multichat.app',
    repository: 'max-doo/MultiChat-desk',
    channel: 'stable',
    tag: 'v9.8.1',
    version: '9.8.1',
    files,
    ...overrides
  }
}

function signed(manifest: unknown, privateKey: ReturnType<typeof makeKeyPair>['privateKey']) {
  const raw = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
  return { raw, signature: sign(null, raw, privateKey).toString('base64') }
}

describe('S02 version comparison', () => {
  it('compares numeric versions and rejects same/older/prerelease', () => {
    expect(compareVersions('9.8.0', '9.8.1')).toBe(-1)
    expect(compareVersions('9.8.1', '9.8.1')).toBe(0)
    expect(compareVersions('1.0.0', '9.8.1')).toBe(-1)
    expect(isLaterVersion('9.8.0', '9.8.1')).toBe(true)
    expect(isLaterVersion('9.8.0', '9.8.0')).toBe(false)
    expect(isLaterVersion('9.8.0', '1.0.0')).toBe(false)
    expect(parseTagVersion('v9.8.1')).toBe('9.8.1')
    expect(parseTagVersion('9.8.1')).toBe('9.8.1')
    expect(parseTagVersion('v9.8')).toBeNull()
  })
})

describe('S06 manifest and redirect validation', () => {
  const key = makeKeyPair()
  const other = makeKeyPair()

  it('accepts a correctly signed canonical manifest', () => {
    const { raw, signature } = signed(makeManifest(), key.privateKey)
    const result = validateSignedManifest(raw, signature, key.publicPem, {
      tag: 'v9.8.1',
      version: '9.8.1'
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(selectManifestFile(result.manifest, 'win-x64')?.name).toBe('MultiDeck.Setup.9.8.1.exe')
      expect(selectManifestFile(result.manifest, 'mac-arm64')?.name).toBe('MultiDeck-9.8.1-arm64.dmg')
      expect(selectManifestFile(result.manifest, 'mac-x64')?.name).toBe('MultiDeck-9.8.1-x64.dmg')
    }
  })

  it('rejects wrong public key', () => {
    const { raw, signature } = signed(makeManifest(), key.privateKey)
    const result = validateSignedManifest(raw, signature, other.publicPem, {
      tag: 'v9.8.1',
      version: '9.8.1'
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('BAD_SIGNATURE')
  })

  it('rejects newline changes after signing', () => {
    const { raw, signature } = signed(makeManifest(), key.privateKey)
    const changed = Buffer.concat([raw, Buffer.from('\n')])
    const result = validateSignedManifest(changed, signature, key.publicPem, {
      tag: 'v9.8.1',
      version: '9.8.1'
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('BAD_SIGNATURE')
  })

  it('rejects duplicate platform, cross-repo, traversal, extension and size faults', () => {
    const base = makeManifest()
    const cases: Record<string, unknown>[] = [
      { files: [...base.files, base.files[0]] },
      { repository: 'other/repo' },
      { appId: 'com.example.app' },
      { channel: 'beta' },
      {
        files: [
          { ...base.files[0], name: '../MultiDeck.Setup.9.8.1.exe' },
          base.files[1],
          base.files[2]
        ]
      },
      {
        files: [
          { ...base.files[0], name: 'MultiDeck.Setup.9.8.1.msi' },
          base.files[1],
          base.files[2]
        ]
      },
      { files: [{ ...base.files[0], size: 0 }, base.files[1], base.files[2]] },
      { files: [{ ...base.files[0], size: 1024 ** 3 + 1 }, base.files[1], base.files[2]] },
      { files: [{ ...base.files[0], sha512: 'not-base64' }, base.files[1], base.files[2]] },
      { extra: true }
    ]
    for (const overrides of cases) {
      const { raw, signature } = signed(makeManifest(overrides), key.privateKey)
      const result = validateSignedManifest(raw, signature, key.publicPem, {
        tag: 'v9.8.1',
        version: '9.8.1'
      })
      expect(result.ok, JSON.stringify(overrides)).toBe(false)
      if (!result.ok) expect(result.code).toBe('BAD_MANIFEST')
    }
  })

  it('rejects oversized manifest, oversized signature and wrong key algorithm', () => {
    const { raw, signature } = signed(makeManifest(), key.privateKey)
    const oversized = Buffer.alloc(64 * 1024 + 1, 65)
    const tooLarge = validateSignedManifest(oversized, signature, key.publicPem, {
      tag: 'v9.8.1',
      version: '9.8.1'
    })
    expect(tooLarge.ok).toBe(false)
    if (!tooLarge.ok) expect(tooLarge.code).toBe('BAD_MANIFEST')

    const bigSig = validateSignedManifest(raw, 'A'.repeat(2000), key.publicPem, {
      tag: 'v9.8.1',
      version: '9.8.1'
    })
    expect(bigSig.ok).toBe(false)
    if (!bigSig.ok) expect(bigSig.code).toBe('BAD_SIGNATURE')

    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const rsaPem = rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const wrongAlgorithm = validateSignedManifest(raw, signature, rsaPem, {
      tag: 'v9.8.1',
      version: '9.8.1'
    })
    expect(wrongAlgorithm.ok).toBe(false)
    if (!wrongAlgorithm.ok) expect(wrongAlgorithm.code).toBe('BAD_SIGNATURE')
  })

  it('rejects mismatched tag/version and empty files', () => {
    const { raw, signature } = signed(makeManifest({ version: '9.8.2' }), key.privateKey)
    const mismatch = validateSignedManifest(raw, signature, key.publicPem, {
      tag: 'v9.8.1',
      version: '9.8.1'
    })
    expect(mismatch.ok).toBe(false)
    if (!mismatch.ok) expect(mismatch.code).toBe('BAD_MANIFEST')

    const empty = signed(makeManifest({ files: [] }), key.privateKey)
    const emptyResult = validateSignedManifest(empty.raw, empty.signature, key.publicPem, {
      tag: 'v9.8.1',
      version: '9.8.1'
    })
    expect(emptyResult.ok).toBe(true)
  })

  it('rejects disallowed redirects and redirect loops', async () => {
    const config = testConfig(key.publicPem)
    expect(
      resolveAllowedRedirect(
        'https://github.com/max-doo/MultiChat-desk/releases/download/v9.8.1/a.exe',
        'https://evil.example/a.exe',
        config
      )
    ).toBeNull()
    expect(
      resolveAllowedRedirect(
        'https://github.com/max-doo/MultiChat-desk/releases/download/v9.8.1/a.exe',
        'https://release-assets.githubusercontent.com/abc',
        config
      )?.hostname
    ).toBe('release-assets.githubusercontent.com')
    expect(
      resolveAllowedRedirect(
        'https://github.com/max-doo/MultiChat-desk/releases/download/v9.8.1/a.exe',
        'http://github.com/a.exe',
        config
      )
    ).toBeNull()

    const initial = 'https://github.com/max-doo/MultiChat-desk/releases/download/v9.8.1/a.exe'
    await expect(
      fetchWithValidatedRedirects(initial, assetRedirectPolicy(config), {
        fetchImpl: async () =>
          new Response(null, { status: 302, headers: { location: 'https://evil.example/x' } })
      })
    ).rejects.toMatchObject({ code: 'INVALID_URL' })

    await expect(
      fetchWithValidatedRedirects(initial, assetRedirectPolicy(config), {
        fetchImpl: async () =>
          new Response(null, { status: 302, headers: { location: initial } })
      })
    ).rejects.toBeInstanceOf(UpdateHttpError)

    await expect(
      fetchWithValidatedRedirects(initial, assetRedirectPolicy(config), {
        fetchImpl: async () =>
          new Response(null, { status: 302, headers: { location: initial } })
      })
    ).rejects.toMatchObject({ code: 'REDIRECT_LIMIT' })

    await expect(
      fetchWithValidatedRedirects('https://user:pass@github.com/a', assetRedirectPolicy(config))
    ).rejects.toMatchObject({ code: 'INVALID_URL' })
  })

  it('parses release payloads conservatively', () => {
    const good = {
      id: 1,
      tag_name: 'v9.8.1',
      name: 'MultiDeck v9.8.1',
      draft: false,
      prerelease: false,
      published_at: '2026-12-16T00:00:00Z',
      body: 'notes',
      assets: [{ name: 'a.exe', size: 1 }]
    }
    expect(parseLatestRelease(good).ok).toBe(true)
    expect(parseLatestRelease({ ...good, draft: true }).ok).toBe(false)
    expect(parseLatestRelease({ ...good, tag_name: 'nightly' }).ok).toBe(false)
    expect(
      parseLatestRelease({
        ...good,
        assets: [
          { name: 'a.exe', size: 1 },
          { name: 'a.exe', size: 2 }
        ]
      }).ok
    ).toBe(false)
    const pre = parseLatestRelease({ ...good, prerelease: true })
    expect(pre.ok).toBe(true)
    if (pre.ok) expect(pre.release.prerelease).toBe(true)
  })
})

describe('P02 signing script cross-check', () => {
  it('signs canonical packages, verifies them and blocks tampering', () => {
    const key = makeKeyPair()
    const other = makeKeyPair()
    const baseDir = mkdtempSync(join(tmpRoot, 'p02-'))
    const keyFile = join(baseDir, 'private.pem')
    const publicFile = join(baseDir, 'public.pem')
    const otherPublicFile = join(baseDir, 'other-public.pem')
    writeFileSync(keyFile, key.privatePem)
    writeFileSync(publicFile, key.publicPem)
    writeFileSync(otherPublicFile, other.publicPem)
    const releaseDir = join(baseDir, 'release')
    mkdirSync(releaseDir)
    const names = [
      'MultiDeck.Setup.9.8.1.exe',
      'MultiDeck-9.8.1-arm64.dmg',
      'MultiDeck-9.8.1-x64.dmg'
    ]
    for (const [index, name] of names.entries()) {
      writeFileSync(join(releaseDir, name), Buffer.alloc(2048 + index, 65 + index))
    }

    const signOutput = execFileSync(
      process.execPath,
      [
        'scripts/sign-update.mjs',
        'sign',
        '--tag',
        'v9.8.1',
        '--dir',
        releaseDir,
        '--key-file',
        keyFile
      ],
      { cwd: repoRoot, encoding: 'utf8' }
    )
    expect(signOutput).toMatch(/^SHA256:[0-9a-f]{64}/)

    const verifyOutput = execFileSync(
      process.execPath,
      [
        'scripts/sign-update.mjs',
        'verify',
        '--tag',
        'v9.8.1',
        '--dir',
        releaseDir,
        '--public-key',
        publicFile
      ],
      { cwd: repoRoot, encoding: 'utf8' }
    )
    expect(verifyOutput.trim()).toBe(signOutput.trim())

    const rawManifest = readFileSync(join(releaseDir, 'multideck-update.json'))
    const signatureText = readFileSync(join(releaseDir, 'multideck-update.json.sig'), 'utf8')
    const clientResult = validateSignedManifest(rawManifest, signatureText, key.publicPem, {
      tag: 'v9.8.1',
      version: '9.8.1'
    })
    expect(clientResult.ok).toBe(true)

    const runVerify = (dir: string, pub: string, tag = 'v9.8.1') =>
      execFileSync(
        process.execPath,
        ['scripts/sign-update.mjs', 'verify', '--tag', tag, '--dir', dir, '--public-key', pub],
        { cwd: repoRoot, encoding: 'utf8' }
      )

    const tamperedFileDir = join(baseDir, 'tampered-file')
    cpSync(releaseDir, tamperedFileDir, { recursive: true })
    const tamperedPath = join(tamperedFileDir, names[0])
    const bytes = readFileSync(tamperedPath)
    bytes[0] ^= 1
    writeFileSync(tamperedPath, bytes)
    expect(() => runVerify(tamperedFileDir, publicFile)).toThrow()

    const tamperedTagDir = join(baseDir, 'tampered-tag')
    cpSync(releaseDir, tamperedTagDir, { recursive: true })
    const manifestPath = join(tamperedTagDir, 'multideck-update.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    manifest.tag = 'v9.8.2'
    manifest.version = '9.8.2'
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
    expect(() => runVerify(tamperedTagDir, publicFile)).toThrow()
    const badClient = validateSignedManifest(
      readFileSync(manifestPath),
      signatureText,
      key.publicPem,
      { tag: 'v9.8.1', version: '9.8.1' }
    )
    expect(badClient.ok).toBe(false)

    expect(() => runVerify(releaseDir, otherPublicFile)).toThrow()

    expect(() =>
      execFileSync(
        process.execPath,
        [
          'scripts/sign-update.mjs',
          'sign',
          '--tag',
          'v9.8.1',
          '--dir',
          releaseDir,
          '--key-file',
          keyFile
        ],
        { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' }
      )
    ).toThrow()

    const extraDir = join(baseDir, 'extra-file')
    cpSync(releaseDir, extraDir, { recursive: true })
    writeFileSync(join(extraDir, 'notes.txt'), 'unexpected')
    expect(() => runVerify(extraDir, publicFile)).toThrow()

    const missingDir = join(baseDir, 'missing-file')
    cpSync(releaseDir, missingDir, { recursive: true })
    unlinkSync(join(missingDir, names[2]))
    expect(() => runVerify(missingDir, publicFile)).toThrow()
  })
})

describe('S05 download integrity and D04 stream faults', () => {
  const key = makeKeyPair()
  const config = testConfig(key.publicPem)
  const url = 'https://github.com/max-doo/MultiChat-desk/releases/download/v9.8.1/MultiDeck.Setup.9.8.1.exe'

  function streamResponse(bytes: Uint8Array, contentLength?: number) {
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes)
          controller.close()
        }
      }),
      {
        status: 200,
        headers: contentLength === undefined ? {} : { 'content-length': String(contentLength) }
      }
    )
  }

  it('accepts matching bytes and removes temp files on hash mismatch', async () => {
    const good = Buffer.alloc(1000, 7)
    const dest = join(tmpRoot, 'good.part')
    const ok = await downloadVerifiedPackage({
      url,
      destinationPath: dest,
      expectedSize: good.length,
      expectedSha512: sha512(good),
      config,
      fetchImpl: async () => streamResponse(good, good.length)
    })
    expect(ok.ok).toBe(true)
    rmSync(dest, { force: true })

    const badDest = join(tmpRoot, 'bad.part')
    const corrupt = Buffer.from(good)
    corrupt[0] ^= 1
    const bad = await downloadVerifiedPackage({
      url,
      destinationPath: badDest,
      expectedSize: good.length,
      expectedSha512: sha512(good),
      config,
      fetchImpl: async () => streamResponse(corrupt, corrupt.length)
    })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.code).toBe('HASH_MISMATCH')
    expect(() => readFileSync(badDest)).toThrow()
  })

  it('rejects truncated, oversized and wrong content-length responses', async () => {
    const expected = Buffer.alloc(1000, 9)
    const dest = join(tmpRoot, 'fault.part')
    const truncated = await downloadVerifiedPackage({
      url,
      destinationPath: dest,
      expectedSize: expected.length,
      expectedSha512: sha512(expected),
      config,
      fetchImpl: async () => streamResponse(expected.subarray(0, 500), expected.length)
    })
    expect(truncated.ok).toBe(false)
    if (!truncated.ok) expect(truncated.code).toBe('DOWNLOAD_FAILED')
    expect(() => readFileSync(dest)).toThrow()

    const oversized = await downloadVerifiedPackage({
      url,
      destinationPath: dest,
      expectedSize: expected.length,
      expectedSha512: sha512(expected),
      config,
      fetchImpl: async () => streamResponse(Buffer.alloc(1200, 9))
    })
    expect(oversized.ok).toBe(false)
    if (!oversized.ok) expect(oversized.code).toBe('DOWNLOAD_FAILED')

    const wrongLength = await downloadVerifiedPackage({
      url,
      destinationPath: dest,
      expectedSize: expected.length,
      expectedSha512: sha512(expected),
      config,
      fetchImpl: async () => streamResponse(expected, 999)
    })
    expect(wrongLength.ok).toBe(false)
    if (!wrongLength.ok) expect(wrongLength.reason).toContain('大小与清单不符')
  })

  it('times out when the stream stays silent', async () => {
    const dest = join(tmpRoot, 'idle.part')
    const expected = Buffer.alloc(100, 1)
    const result = await downloadVerifiedPackage({
      url,
      destinationPath: dest,
      expectedSize: expected.length,
      expectedSha512: sha512(expected),
      config,
      idleTimeoutMs: 80,
      fetchImpl: async (_input, init) => {
        const signal = init?.signal
        const stream = new ReadableStream({
          start(controller) {
            signal?.addEventListener('abort', () => {
              controller.error(new DOMException('Aborted', 'AbortError'))
            })
          }
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-length': String(expected.length) }
        })
      }
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe('DOWNLOAD_FAILED')
      expect(result.reason).toContain('超时')
    }
    expect(() => readFileSync(dest)).toThrow()
  })
})

describe('D03 cache verification and recovery', () => {
  const key = makeKeyPair()
  const config = testConfig(key.publicPem)

  async function prepareReady() {
    const base = mkdtempSync(join(tmpRoot, 'cache-'))
    const root = await ensureUpdateRoot(base)
    const tempDir = await createDownloadTempDir(root)
    const pkg = Buffer.alloc(4096, 3)
    const targetFile = {
      platform: 'win32' as const,
      arch: 'x64' as const,
      name: 'MultiDeck.Setup.9.8.1.exe',
      size: pkg.length,
      sha512: sha512(pkg)
    }
    const manifest = {
      schema: 1 as const,
      appId: 'com.multichat.app' as const,
      repository: 'max-doo/MultiChat-desk' as const,
      channel: 'stable' as const,
      tag: 'v9.8.1',
      version: '9.8.1',
      files: [targetFile]
    }
    const { raw, signature } = signed(manifest, key.privateKey)
    writeFileSync(join(tempDir, DOWNLOAD_PART_FILE), pkg)
    const committed = await commitDownloadedPackage({
      root,
      tempDir,
      partPath: join(tempDir, DOWNLOAD_PART_FILE),
      manifest,
      rawManifest: raw,
      signatureText: signature,
      targetFile,
      target: 'win-x64',
      config
    })
    return { root, committed, manifest, raw, signature, pkg, targetFile }
  }

  it('commits, re-verifies and rejects tampered, missing or linked cache', async () => {
    const prepared = await prepareReady()
    expect(prepared.committed.ok).toBe(true)
    if (!prepared.committed.ok) return
    const record = await readReadyRecord(prepared.root)
    expect(record).not.toBeNull()
    if (!record) return

    const verified = await verifyReadyPackage(prepared.root, record, config)
    expect(verified.ok).toBe(true)

    const packagePath = join(prepared.committed.package.dirPath, record.fileName)
    const original = readFileSync(packagePath)
    const tampered = Buffer.from(original)
    tampered[0] ^= 1
    writeFileSync(packagePath, tampered)
    const badHash = await verifyReadyPackage(prepared.root, record, config)
    expect(badHash.ok).toBe(false)
    if (!badHash.ok) expect(badHash.code).toBe('HASH_MISMATCH')
    writeFileSync(packagePath, original)

    const wrongKey = testConfig(makeKeyPair().publicPem)
    const badKey = await verifyReadyPackage(prepared.root, record, wrongKey)
    expect(badKey.ok).toBe(false)
    if (!badKey.ok) expect(badKey.code).toBe('BAD_SIGNATURE')

    unlinkSync(packagePath)
    const missing = await verifyReadyPackage(prepared.root, record, config)
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.code).toBe('MISSING_ASSET')

    const readyDir = prepared.committed.package.dirPath
    rmSync(readyDir, { recursive: true, force: true })
    const outside = join(tmpRoot, `outside-${Date.now()}`)
    mkdirSync(outside)
    writeFileSync(join(outside, record.fileName), original)
    writeFileSync(join(outside, 'multideck-update.json'), prepared.raw)
    writeFileSync(join(outside, 'multideck-update.json.sig'), prepared.signature)
    try {
      symlinkSync(outside, readyDir, 'junction')
      const linked = await verifyReadyPackage(prepared.root, record, config)
      expect(linked.ok).toBe(false)
      if (!linked.ok) expect(linked.reason).toContain('不安全')
    } finally {
      rmSync(readyDir, { recursive: true, force: true })
    }
  })

  it('rejects traversing ready records and cleans stale temp dirs', async () => {
    const base = mkdtempSync(join(tmpRoot, 'cache-bad-'))
    const root = await ensureUpdateRoot(base)
    writeFileSync(
      join(root, 'ready.json'),
      JSON.stringify({
        schema: 1,
        version: '9.8.1',
        tag: 'v9.8.1',
        target: 'win-x64',
        dirName: '../escape',
        fileName: 'MultiDeck.Setup.9.8.1.exe',
        manifestSha512: 'x',
        packageSha512: 'x',
        size: 10
      })
    )
    expect(await readReadyRecord(root)).toBeNull()
    await cleanupUpdateTemps(root)
    expect(readFileSync(join(root, 'ready.json'), 'utf8')).toContain('escape')
  })
})
