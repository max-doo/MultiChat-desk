import { execFileSync } from 'node:child_process'
import { lstat, mkdtemp, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const APP_ID = 'com.multichat.app'
const MACH_ARCH = { arm64: 'arm64', x64: 'x86_64' }

function runMacTool(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', timeout: 120_000 }).trim()
}

async function requirePlainPath(path, kind) {
  const stat = await lstat(path)
  if (stat.isSymbolicLink() || (kind === 'dir' ? !stat.isDirectory() : !stat.isFile())) {
    throw new Error('不是预期的普通 ' + kind + ' 路径: ' + path)
  }
}

/**
 * Mounts exactly one release DMG read-only; checks the actual app, not the artifact label.
 * The optional tool adapter is used by tests; the CLI always uses macOS system tools.
 */
export async function verifyMacDmg({ dmgPath, arch, version, run = runMacTool, tempRoot = tmpdir() }) {
  if (arch !== 'arm64' && arch !== 'x64') throw new Error('预期架构必须是 arm64 或 x64')
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('预期版本必须是 X.Y.Z')
  }

  const image = resolve(dmgPath)
  const expectedName = 'MultiDeck-' + version + '-' + arch + '.dmg'
  if (basename(image) !== expectedName) throw new Error('DMG 文件名不匹配，预期 ' + expectedName)
  await requirePlainPath(image, 'file')

  const mount = await mkdtemp(join(tempRoot, 'multideck-dmg-check-'))
  let attached = false
  let result
  let failure
  try {
    run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, image])
    attached = true
    const app = join(mount, 'MultiDeck.app')
    const contents = join(app, 'Contents')
    const plist = join(contents, 'Info.plist')
    const macos = join(contents, 'MacOS')
    for (const dir of [app, contents, macos]) await requirePlainPath(dir, 'dir')
    await requirePlainPath(plist, 'file')

    const property = (key) => run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist]).trim()
    const actualId = property('CFBundleIdentifier')
    const actualVersion = property('CFBundleShortVersionString')
    const executable = property('CFBundleExecutable')
    if (actualId !== APP_ID) throw new Error('DMG 应用标识不匹配: ' + actualId)
    if (actualVersion !== version) throw new Error('DMG 版本不匹配: ' + actualVersion + '，预期 ' + version)
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(executable)) {
      throw new Error('无效的 CFBundleExecutable')
    }

    const binary = join(macos, executable)
    await requirePlainPath(binary, 'file')
    const architectures = run('/usr/bin/lipo', ['-archs', binary]).trim().split(/\s+/)
    // The releases name and distribute two separate single-architecture artifacts.
    if (architectures.length !== 1 || architectures[0] !== MACH_ARCH[arch]) {
      throw new Error('DMG 实际架构为 ' + architectures.join(' ') + '，预期 ' + MACH_ARCH[arch])
    }
    result = { file: expectedName, bundleId: actualId, version: actualVersion, arch, machoArch: architectures[0] }
  } catch (error) {
    failure = error
  }

  try {
    if (attached) run('/usr/bin/hdiutil', ['detach', mount])
    await rmdir(mount).catch((error) => {
      if (error?.code !== 'ENOENT') throw error
    })
  } catch (cleanupError) {
    if (failure) throw new AggregateError([failure, cleanupError], 'DMG 校验和卸载均失败')
    throw cleanupError
  }
  if (failure) throw failure
  return result
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [dmgPath, arch, version] = process.argv.slice(2)
  if (process.platform !== 'darwin' || !dmgPath || !arch || !version) {
    console.error('用法（仅 macOS）: node scripts/verify-macos-dmg.mjs <DMG> <arm64|x64> <X.Y.Z>')
    process.exitCode = 1
  } else {
    try {
      console.log(JSON.stringify(await verifyMacDmg({ dmgPath, arch, version }), null, 2))
    } catch (error) {
      console.error(error)
      process.exitCode = 1
    }
  }
}
