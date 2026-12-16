import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { expect, it } from 'vitest'
import { parseLatestRelease, validateSignedManifest } from '../../src/main/updater/manifest'

it('does not recognize the GitHub RC tag or a preview manifest in the stable client', () => {
  const tag = 'v1.4.0-rc.1'
  expect(parseLatestRelease({ id: 12, tag_name: tag, draft: false, prerelease: true, assets: [] }).ok).toBe(false)
  const key = generateKeyPairSync('ed25519')
  const publicKey = key.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const asset = {
    platform: 'win32', arch: 'x64', name: 'MultiDeck.Setup.1.4.0.exe', size: 3,
    sha512: createHash('sha512').update('exe').digest('base64')
  }
  for (const manifest of [
    { tag, channel: 'stable' },
    { tag: 'v1.4.0', channel: 'preview' }
  ]) {
    const raw = Buffer.from(JSON.stringify({
      ...manifest, version: '1.4.0', files: [asset], schema: 1,
      appId: 'com.multichat.app', repository: 'max-doo/MultiChat-desk'
    }))
    const signature = sign(null, raw, key.privateKey).toString('base64')
    expect(validateSignedManifest(raw, signature, publicKey, { tag: manifest.tag, version: '1.4.0' }).ok).toBe(false)
  }
})
