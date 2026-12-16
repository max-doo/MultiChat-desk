import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UpdateBuildConfig } from '../../src/main/updater/buildConfig'
import {
  DOWNLOAD_PART_FILE,
  commitDownloadedPackage,
  createDownloadTempDir,
  ensureUpdateRoot
} from '../../src/main/updater/cache'

const electronMock = vi.hoisted(() => ({
  state: { version: '9.8.0', packaged: true, visible: true },
  appOn: vi.fn(),
  appOff: vi.fn(),
  powerOn: vi.fn(),
  powerOff: vi.fn(),
  openPath: vi.fn(async () => ''),
  showItemInFolder: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getVersion: () => electronMock.state.version,
    get isPackaged() {
      return electronMock.state.packaged
    },
    on: electronMock.appOn,
    off: electronMock.appOff
  },
  BrowserWindow: class {},
  powerMonitor: { on: electronMock.powerOn, off: electronMock.powerOff },
  shell: {
    openPath: electronMock.openPath,
    showItemInFolder: electronMock.showItemInFolder
  }
}))

const tempRoots: string[] = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
  electronMock.state.visible = true
})

function sha512(data: Uint8Array): string {
  return createHash('sha512').update(data).digest('base64')
}

function makeConfig(publicKeyPem: string): UpdateBuildConfig {
  return {
    mode: 'package-test',
    appId: 'com.multichat.app',
    repository: 'max-doo/MultiChat-desk',
    channel: 'stable',
    apiUrl: 'http://127.0.0.1:18761/repos/max-doo/MultiChat-desk/releases/latest',
    latestPageUrl: 'http://127.0.0.1:18761/releases/latest',
    releaseDownloadBase: 'http://127.0.0.1:18761/releases/download',
    releasePageBase: 'http://127.0.0.1:18761/releases/tag',
    allowedApiHosts: ['127.0.0.1:18761'],
    allowedAssetHosts: ['127.0.0.1:18761'],
    assetProtocol: 'http:',
    publicKeyPem,
    allowedVersions: ['9.8.0', '9.8.1']
  }
}

async function prepareReadyPackage(target: 'win-x64' | 'mac-arm64' = 'win-x64') {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const config = makeConfig(publicKeyPem)
  const base = mkdtempSync(join(tmpdir(), 'multideck-checker-runtime-'))
  tempRoots.push(base)
  const root = await ensureUpdateRoot(base)
  const tempDir = await createDownloadTempDir(root)
  const pkg = Buffer.alloc(2048, 11)
  const targetFile = {
    platform: target === 'win-x64' ? 'win32' as const : 'darwin' as const,
    arch: target === 'win-x64' ? 'x64' as const : 'arm64' as const,
    name: target === 'win-x64' ? 'MultiDeck.Setup.9.8.1.exe' : 'MultiDeck-9.8.1-arm64.dmg',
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
  const raw = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
  const signatureText = sign(null, raw, privateKey).toString('base64')
  writeFileSync(join(tempDir, DOWNLOAD_PART_FILE), pkg)
  const committed = await commitDownloadedPackage({
    root,
    tempDir,
    partPath: join(tempDir, DOWNLOAD_PART_FILE),
    manifest,
    rawManifest: raw,
    signatureText,
    targetFile,
    target,
    config
  })
  if (!committed.ok) throw new Error(`commit failed: ${committed.reason}`)
  return { base, config, raw, signatureText, pkg, targetFile }
}

function makeStore() {
  const data: Record<string, unknown> = {}
  return {
    data,
    store: {
      get: (key: string) => data[key],
      set: (key: string, value: unknown) => {
        data[key] = value
      },
      delete: (key: string) => {
        delete data[key]
      }
    }
  }
}

async function waitForPhase(
  getState: () => { phase: string; problem?: { code: string } },
  phase: string,
  timeoutMs = 2000
) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const current = getState()
    if (current.phase === phase) return current
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`timed out waiting for ${phase}; last=${JSON.stringify(getState())}`)
}

describe('D04 launch adapter and exit guards', () => {
  it('handles launch failure and retries once, then confirms exit once', async () => {
    const prepared = await prepareReadyPackage()
    ;(globalThis as Record<string, unknown>).__MULTIDECK_OTA_BUILD_CONFIG__ = prepared.config
    vi.resetModules()
    const checker = await import('../../src/main/updater/checker')
    const { store, data } = makeStore()
    let quitRequests = 0
    let confirmed = 0
    let spawnCalls = 0
    let shouldFail = true
    const fakeWindow = {
      isDestroyed: () => false,
      isVisible: () => electronMock.state.visible,
      webContents: { isDestroyed: () => false, send: vi.fn() }
    }
    await checker.initUpdateChecker({
      store: store as never,
      getMainWindow: () => fakeWindow as never,
      getWorkBlocker: async () => null,
      requestUpdateQuit: async () => {
        quitRequests += 1
        return { allowed: true }
      },
      confirmUpdateQuit: () => {
        confirmed += 1
      },
      userDataPath: prepared.base,
      platform: 'win32',
      arch: 'x64',
      spawnInstaller: async () => {
        spawnCalls += 1
        if (shouldFail) throw new Error('spawn rejected')
        return { pid: 4242 }
      }
    })
    const ready = checker.getUpdateState()
    expect(ready.phase).toBe('readyToInstall')
    const candidateId = ready.candidate?.id
    expect(candidateId).toBeTruthy()

    expect(checker.installUpdate(candidateId).success).toBe(true)
    const failed = await waitForPhase(checker.getUpdateState, 'readyToInstall')
    await new Promise((resolve) => setTimeout(resolve, 80))
    const afterFailure = checker.getUpdateState()
    expect(afterFailure.phase).toBe('readyToInstall')
    expect(afterFailure.problem?.code).toBe('LAUNCH_FAILED')
    expect(afterFailure.autoRestart).toBe(false)
    expect(spawnCalls).toBe(1)
    expect(quitRequests).toBe(1)
    expect(confirmed).toBe(0)
    expect(data.updateHandoffRecord).toBeUndefined()
    expect(failed.phase).toBe('readyToInstall')

    shouldFail = false
    expect(checker.installUpdate(candidateId).success).toBe(true)
    await waitForPhase(checker.getUpdateState, 'installing')
    expect(spawnCalls).toBe(2)
    expect(quitRequests).toBe(2)
    expect(confirmed).toBe(1)
    const handoff = data.updateHandoffRecord as { targetVersion: string }
    expect(handoff.targetVersion).toBe('9.8.1')
    checker.shutdownUpdateChecker()
  })

  it('keeps waiting when hidden to tray and never asks renderer to quit', async () => {
    const prepared = await prepareReadyPackage()
    ;(globalThis as Record<string, unknown>).__MULTIDECK_OTA_BUILD_CONFIG__ = prepared.config
    vi.resetModules()
    const checker = await import('../../src/main/updater/checker')
    const { store } = makeStore()
    let quitRequests = 0
    let spawnCalls = 0
    electronMock.state.visible = false
    const fakeWindow = {
      isDestroyed: () => false,
      isVisible: () => electronMock.state.visible,
      webContents: { isDestroyed: () => false, send: vi.fn() }
    }
    await checker.initUpdateChecker({
      store: store as never,
      getMainWindow: () => fakeWindow as never,
      getWorkBlocker: async () => null,
      requestUpdateQuit: async () => {
        quitRequests += 1
        return { allowed: true }
      },
      confirmUpdateQuit: () => undefined,
      userDataPath: prepared.base,
      platform: 'win32',
      arch: 'x64',
      spawnInstaller: async () => {
        spawnCalls += 1
        return { pid: 1 }
      }
    })
    const id = checker.getUpdateState().candidate?.id
    expect(checker.installUpdate(id).success).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 100))
    const state = checker.getUpdateState()
    expect(state.phase).toBe('readyToInstall')
    expect(state.problem?.code).toBe('WORK_ACTIVE')
    expect(state.problem?.reason).toContain('托盘')
    expect(quitRequests).toBe(0)
    expect(spawnCalls).toBe(0)
    checker.shutdownUpdateChecker()
  })

  it('stops on active work and does not auto-retry after work ends', async () => {
    const prepared = await prepareReadyPackage()
    ;(globalThis as Record<string, unknown>).__MULTIDECK_OTA_BUILD_CONFIG__ = prepared.config
    vi.resetModules()
    const checker = await import('../../src/main/updater/checker')
    const { store } = makeStore()
    let busy = true
    let quitRequests = 0
    let spawnCalls = 0
    const fakeWindow = {
      isDestroyed: () => false,
      isVisible: () => true,
      webContents: { isDestroyed: () => false, send: vi.fn() }
    }
    await checker.initUpdateChecker({
      store: store as never,
      getMainWindow: () => fakeWindow as never,
      getWorkBlocker: async () => (busy ? '有 1 个终端仍打开，请先处理终端' : null),
      requestUpdateQuit: async () => {
        quitRequests += 1
        return { allowed: true }
      },
      confirmUpdateQuit: () => undefined,
      userDataPath: prepared.base,
      platform: 'win32',
      arch: 'x64',
      spawnInstaller: async () => {
        spawnCalls += 1
        return { pid: 1 }
      }
    })
    const id = checker.getUpdateState().candidate?.id
    expect(checker.installUpdate(id).success).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 80))
    const blocked = checker.getUpdateState()
    expect(blocked.phase).toBe('readyToInstall')
    expect(blocked.problem?.code).toBe('WORK_ACTIVE')
    expect(blocked.problem?.reason).toContain('终端')
    busy = false
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(checker.getUpdateState().phase).toBe('readyToInstall')
    expect(quitRequests).toBe(0)
    expect(spawnCalls).toBe(0)
    checker.shutdownUpdateChecker()
  })
})

describe('OTA mode and save guards', () => {
  it('keeps a downloaded package without spawning on a renderer save failure', async () => {
    const prepared = await prepareReadyPackage()
    vi.stubGlobal('__MULTIDECK_OTA_BUILD_CONFIG__', prepared.config)
    vi.resetModules()
    const checker = await import('../../src/main/updater/checker')
    const { store, data } = makeStore()
    const requestUpdateQuit = vi.fn(async () => ({ allowed: false, problem: 'SAVE_FAILED' as const }))
    const confirmUpdateQuit = vi.fn()
    const spawnInstaller = vi.fn(async () => ({ pid: 123 }))
    await checker.initUpdateChecker({
      store: store as never, getMainWindow: () => null, getWorkBlocker: async () => null,
      requestUpdateQuit, confirmUpdateQuit, spawnInstaller,
      platform: 'win32', arch: 'x64', userDataPath: prepared.base
    })
    try {
      const id = checker.getUpdateState().candidate?.id
      expect(checker.installUpdate(id).success).toBe(true)
      await vi.waitFor(() => expect(checker.getUpdateState().problem?.code).toBe('SAVE_FAILED'))
      expect(checker.getUpdateState()).toMatchObject({ phase: 'readyToInstall', autoRestart: false, candidate: { id } })
      expect(requestUpdateQuit).toHaveBeenCalledOnce()
      expect(spawnInstaller).not.toHaveBeenCalled()
      expect(confirmUpdateQuit).not.toHaveBeenCalled()
      expect(data.updateHandoffRecord).toBeUndefined()
    } finally {
      checker.shutdownUpdateChecker()
      vi.unstubAllGlobals()
    }
  })

  it('shows release notes but never restores or starts an installer on portable Windows', async () => {
    const prepared = await prepareReadyPackage()
    vi.stubGlobal('__MULTIDECK_OTA_BUILD_CONFIG__', prepared.config)
    const fetch = vi.fn(async () => Response.json({
      id: 7, tag_name: 'v9.8.1', name: 'MultiDeck 9.8.1', draft: false, prerelease: false,
      body: 'portable test', assets: [
        { id: 1, name: 'multideck-update.json', size: 128 },
        { id: 2, name: 'multideck-update.json.sig', size: 88 },
        { id: 3, name: 'MultiDeck.Setup.9.8.1.exe', size: 2048 }
      ]
    }))
    vi.stubGlobal('fetch', fetch)
    vi.resetModules()
    const checker = await import('../../src/main/updater/checker')
    const { store } = makeStore()
    const requestUpdateQuit = vi.fn(async () => ({ allowed: true }))
    const spawnInstaller = vi.fn(async () => ({ pid: 123 }))
    await checker.initUpdateChecker({
      store: store as never, getMainWindow: () => null, getWorkBlocker: async () => null,
      requestUpdateQuit, spawnInstaller, confirmUpdateQuit: vi.fn(),
      portable: true, platform: 'win32', arch: 'x64', userDataPath: prepared.base
    })
    try {
      expect(checker.getUpdateState().phase).toBe('idle')
      await checker.checkForUpdate(true)
      const state = checker.getUpdateState()
      expect(state).toMatchObject({ phase: 'unavailable', candidate: { tag: 'v9.8.1', target: null, body: 'portable test' } })
      expect(state.problem?.reason).toContain('GitHub Releases')
      expect(state.candidate?.releaseUrl).toMatch(/releases\/tag\/v9\.8\.1$/)
      expect((await checker.startUpdate(state.candidate?.id)).success).toBe(false)
      expect(checker.installUpdate(state.candidate?.id).success).toBe(false)
      expect(fetch).toHaveBeenCalledOnce()
      expect(requestUpdateQuit).not.toHaveBeenCalled()
      expect(spawnInstaller).not.toHaveBeenCalled()
    } finally {
      checker.shutdownUpdateChecker()
      vi.unstubAllGlobals()
    }
  })
})

it('shows pre-OTA release cache as stale without authorizing download or install', async () => {
  const prepared = await prepareReadyPackage()
  const base = mkdtempSync(join(tmpdir(), 'multideck-legacy-cache-'))
  tempRoots.push(base)
  vi.stubGlobal('__MULTIDECK_OTA_BUILD_CONFIG__', prepared.config)
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  vi.resetModules()
  const checker = await import('../../src/main/updater/checker')
  const { store, data } = makeStore()
  data.updateCheckCache = { result: { hasUpdate: true, latestVersion: '9.8.1' } }
  const spawnInstaller = vi.fn(async () => ({ pid: 123 }))
  await checker.initUpdateChecker({
    store: store as never, getMainWindow: () => null, getWorkBlocker: async () => null,
    requestUpdateQuit: async () => ({ allowed: true }), confirmUpdateQuit: vi.fn(), spawnInstaller,
    platform: 'win32', arch: 'x64', userDataPath: base
  })
  try {
    const state = checker.getUpdateState()
    expect(state).toMatchObject({
      phase: 'unavailable', candidate: { tag: 'v9.8.1', stale: true, target: null },
      problem: { code: 'STALE_TARGET' }
    })
    expect((await checker.startUpdate(state.candidate?.id)).success).toBe(false)
    expect(checker.installUpdate(state.candidate?.id).success).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
    expect(spawnInstaller).not.toHaveBeenCalled()
  } finally {
    checker.shutdownUpdateChecker()
    vi.unstubAllGlobals()
  }
})

describe('Windows explicit restart and startup cache', () => {
  it('downloads and verifies before prompting; closing/reopening does not authorize NSIS', async () => {
    const prepared = await prepareReadyPackage()
    const { config, raw, signatureText, pkg, targetFile } = prepared
    const base = mkdtempSync(join(tmpdir(), 'multideck-explicit-install-'))
    tempRoots.push(base)
    const release = { id: 773, tag_name: 'v9.8.1', draft: false, prerelease: false, assets: [
      { name: 'multideck-update.json', size: raw.length },
      { name: 'multideck-update.json.sig', size: signatureText.length },
      { name: targetFile.name, size: pkg.length }
    ] }
    const fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/latest')) return Response.json(release)
      if (url.pathname.endsWith('/multideck-update.json')) return new Response(Uint8Array.from(raw))
      if (url.pathname.endsWith('/multideck-update.json.sig')) return new Response(signatureText)
      if (url.pathname.endsWith('/' + targetFile.name)) return new Response(Uint8Array.from(pkg))
      return new Response(null, { status: 404 })
    })
    vi.stubGlobal('__MULTIDECK_OTA_BUILD_CONFIG__', config)
    vi.stubGlobal('fetch', fetch)
    vi.resetModules()
    let checker = await import('../../src/main/updater/checker')
    const { store } = makeStore()
    const requestUpdateQuit = vi.fn(async () => ({ allowed: true }))
    const spawnInstaller = vi.fn(async () => ({ pid: 504 }))
    const runtime = {
      store: store as never,
      getMainWindow: () => ({ isDestroyed: () => false, isVisible: () => true,
        webContents: { isDestroyed: () => false, send: vi.fn() } }) as never,
      userDataPath: base, platform: 'win32' as const, arch: 'x64',
      getWorkBlocker: async () => null, requestUpdateQuit, spawnInstaller, confirmUpdateQuit: vi.fn()
    }
    try {
      await checker.initUpdateChecker(runtime)
      expect((await checker.checkForUpdate(true)).success).toBe(true)
      expect((await checker.startUpdate(checker.getUpdateState().candidate?.id)).success).toBe(true)
      await waitForPhase(checker.getUpdateState, 'readyToInstall')
      expect(checker.getUpdateState().autoRestart).toBe(false)
      expect(spawnInstaller).not.toHaveBeenCalled()
      expect(requestUpdateQuit).not.toHaveBeenCalled()
      checker.shutdownUpdateChecker()
      vi.resetModules()
      checker = await import('../../src/main/updater/checker')
      await checker.initUpdateChecker(runtime)
      expect(checker.getUpdateState()).toMatchObject({ phase: 'readyToInstall', autoRestart: false })
      expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/' + targetFile.name))).toHaveLength(1)
      expect(spawnInstaller).not.toHaveBeenCalled()
      expect(checker.installUpdate(checker.getUpdateState().candidate?.id).success).toBe(true)
      await waitForPhase(checker.getUpdateState, 'installing')
      expect(requestUpdateQuit).toHaveBeenCalledOnce()
      expect(spawnInstaller).toHaveBeenCalledOnce()
    } finally {
      checker.shutdownUpdateChecker()
      vi.unstubAllGlobals()
    }
  })

  it('treats a restored failed check as stale and reports only a fresh manual failure as red', async () => {
    const prepared = await prepareReadyPackage()
    const base = mkdtempSync(join(tmpdir(), 'multideck-background-failure-'))
    tempRoots.push(base)
    vi.stubGlobal('__MULTIDECK_OTA_BUILD_CONFIG__', prepared.config)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })))
    vi.resetModules()
    const checker = await import('../../src/main/updater/checker')
    const { store, data } = makeStore()
    data.updateCheckCache = {
      schema: 2, lastError: 'CHECK_FAILED', lastAttemptAt: Date.now(),
      release: { id: 10, tag: 'v9.8.1', version: '9.8.1', body: '', prerelease: false,
        assets: [], releaseUrl: 'http://127.0.0.1:18761/releases/tag/v9.8.1' }
    }
    try {
      await checker.initUpdateChecker({ store: store as never, getMainWindow: () => null,
        getWorkBlocker: async () => null, requestUpdateQuit: async () => ({ allowed: true }),
        confirmUpdateQuit: vi.fn(), platform: 'win32', arch: 'x64', userDataPath: base })
      expect(checker.getUpdateState()).toMatchObject({ phase: 'unavailable', problem: { code: 'STALE_TARGET' } })
      await checker.checkForUpdate(true, true)
      expect(checker.getUpdateState()).toMatchObject({ phase: 'unavailable', problem: { code: 'CHECK_FAILED' } })
      await checker.checkForUpdate(true)
      expect(checker.getUpdateState()).toMatchObject({ phase: 'error', problem: { code: 'CHECK_FAILED' } })
    } finally {
      checker.shutdownUpdateChecker()
      vi.unstubAllGlobals()
    }
  })
})


it('keeps a verified Mac DMG after open failure and reveals it without requesting quit', async () => {
  const prepared = await prepareReadyPackage('mac-arm64')
  vi.stubGlobal('__MULTIDECK_OTA_BUILD_CONFIG__', prepared.config)
  vi.resetModules()
  const checker = await import('../../src/main/updater/checker')
  const { store } = makeStore()
  const openPath = vi.fn(async (_path: string) => 'cannot mount')
  const showItemInFolder = vi.fn((_path: string) => undefined)
  const requestUpdateQuit = vi.fn(async () => ({ allowed: true }))
  await checker.initUpdateChecker({
    store: store as never, getMainWindow: () => null, getWorkBlocker: async () => null,
    requestUpdateQuit, confirmUpdateQuit: vi.fn(), openPath, showItemInFolder,
    platform: 'darwin', arch: 'arm64', userDataPath: prepared.base
  })
  try {
    const ready = checker.getUpdateState()
    expect(ready.phase).toBe('dmgReady')
    const id = ready.candidate?.id
    expect((await checker.openDmgUpdate(id)).success).toBe(false)
    expect(checker.getUpdateState()).toMatchObject({ phase: 'dmgReady', problem: { code: 'LAUNCH_FAILED' } })
    expect((await checker.revealDmgUpdate(id)).success).toBe(true)
    expect(showItemInFolder).toHaveBeenCalledOnce()
    expect(showItemInFolder.mock.calls[0][0]).toBe(openPath.mock.calls[0][0])
    expect(showItemInFolder.mock.calls[0][0]).toMatch(/MultiDeck-9\.8\.1-arm64\.dmg$/)
    expect(requestUpdateQuit).not.toHaveBeenCalled()
  } finally {
    checker.shutdownUpdateChecker()
    vi.unstubAllGlobals()
  }
})
