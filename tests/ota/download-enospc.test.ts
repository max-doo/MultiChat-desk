import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const enospcPathSuffix = 'enospc.part'
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>()
  return {
    ...actual,
    open: vi.fn(async (path: Parameters<typeof actual.open>[0], flags?: string) => {
      if (String(path).endsWith(enospcPathSuffix)) {
        const error = Object.assign(new Error('no space left'), { code: 'ENOSPC' })
        throw error
      }
      return actual.open(path, flags)
    })
  }
})

import { createHash } from 'node:crypto'
import { downloadVerifiedPackage } from '../../src/main/updater/download'
import type { UpdateBuildConfig } from '../../src/main/updater/buildConfig'

const tmpRoot = mkdtempSync(join(tmpdir(), 'multideck-ota-enospc-'))
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }))

const config: UpdateBuildConfig = {
  mode: 'production',
  appId: 'com.multichat.app',
  repository: 'max-doo/MultiChat-desk',
  channel: 'stable',
  apiUrl: 'https://api.github.com/repos/max-doo/MultiChat-desk/releases/latest',
  latestPageUrl: 'https://github.com/max-doo/MultiChat-desk/releases/latest',
  releaseDownloadBase: 'https://github.com/max-doo/MultiChat-desk/releases/download',
  releasePageBase: 'https://github.com/max-doo/MultiChat-desk/releases/tag',
  allowedApiHosts: ['api.github.com', 'github.com'],
  allowedAssetHosts: ['github.com'],
  assetProtocol: 'https:',
  publicKeyPem: null
}

describe('D04 disk full', () => {
  it('maps ENOSPC to NO_SPACE without leaving a partial file', async () => {
    const bytes = Buffer.alloc(1024, 5)
    const destinationPath = join(tmpRoot, enospcPathSuffix)
    const result = await downloadVerifiedPackage({
      url: 'https://github.com/max-doo/MultiChat-desk/releases/download/v9.8.1/MultiDeck.Setup.9.8.1.exe',
      destinationPath,
      expectedSize: bytes.length,
      expectedSha512: createHash('sha512').update(bytes).digest('base64'),
      config,
      fetchImpl: async () =>
        new Response(bytes, {
          status: 200,
          headers: { 'content-length': String(bytes.length) }
        })
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe('NO_SPACE')
      expect(result.reason).toBe('磁盘空间不足')
    }
  })
})
