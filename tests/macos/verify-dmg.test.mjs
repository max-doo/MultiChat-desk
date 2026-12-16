import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { verifyMacDmg } from '../../scripts/verify-macos-dmg.mjs'

function fixture(t, { arch = 'arm64', actualArch = arch === 'x64' ? 'x86_64' : 'arm64',
  actualVersion = '1.3.9', actualId = 'com.multichat.app', executable = 'MultiDeck' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'multideck-dmg-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dmgPath = join(dir, 'MultiDeck-1.3.9-' + arch + '.dmg')
  writeFileSync(dmgPath, 'fixture')
  const commands = []
  let app
  const run = (command, args) => {
    commands.push([command, args])
    if (args[0] === 'attach') {
      assert.ok(args.includes('-readonly'))
      const mount = args[args.indexOf('-mountpoint') + 1]
      app = join(mount, 'MultiDeck.app')
      mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
      writeFileSync(join(app, 'Contents', 'Info.plist'), 'fixture')
      writeFileSync(join(app, 'Contents', 'MacOS', 'MultiDeck'), 'fixture')
      return ''
    }
    if (args[0] === 'detach') {
      rmSync(app, { recursive: true, force: true })
      return ''
    }
    if (command.endsWith('/plutil')) return {
      CFBundleIdentifier: actualId,
      CFBundleShortVersionString: actualVersion,
      CFBundleExecutable: executable
    }[args[1]]
    if (command.endsWith('/lipo')) return actualArch
    throw new Error('Unexpected mocked command ' + command)
  }
  return { commands, options: { dmgPath, arch, version: '1.3.9', tempRoot: dir, run } }
}

for (const arch of ['arm64', 'x64']) {
  test('matches actual ' + arch + ' app', async (t) => {
    const { options, commands } = fixture(t, { arch })
    const result = await verifyMacDmg(options)
    assert.equal(result.arch, arch)
    assert.equal(result.bundleId, 'com.multichat.app')
    assert.equal(result.version, '1.3.9')
    assert.equal(commands.at(-1)[1][0], 'detach')
  })
}

for (const [name, fields, error] of [
  ['mislabelled architecture', { actualArch: 'x86_64' }, /实际架构/],
  ['unexpected universal artifact', { actualArch: 'x86_64 arm64' }, /实际架构/],
  ['old package mislabeled as current', { actualVersion: '1.3.8' }, /版本不匹配/],
  ['wrong application', { actualId: 'com.other.app' }, /标识不匹配/],
  ['unsafe binary path', { executable: '../not-in-bundle' }, /CFBundleExecutable/]
]) {
  test('rejects ' + name + ' and still detaches', async (t) => {
    const { options, commands } = fixture(t, fields)
    await assert.rejects(verifyMacDmg(options), error)
    assert.equal(commands.at(-1)[1][0], 'detach')
  })
}

test('rejects an old filename before mounting', async (t) => {
  const { options, commands } = fixture(t)
  await assert.rejects(verifyMacDmg({ ...options, version: '1.4.0' }), /文件名/)
  assert.deepEqual(commands, [])
})
