const { createPublicKey } = require('node:crypto')
const { existsSync, readFileSync } = require('node:fs')
const { resolve, sep } = require('node:path')

const TEST_VERSIONS = new Set(['9.8.0', '9.8.1'])

function getBuildMode() {
  const raw = (process.env.MULTIDECK_OTA_BUILD || '').trim()
  if (!raw) return 'production'
  if (!['dev-test', 'package-test'].includes(raw)) {
    throw new Error('MULTIDECK_OTA_BUILD 不受支持')
  }
  return raw
}

function readPublicKey(path) {
  if (!existsSync(path)) throw new Error(`缺少更新公钥: ${path}`)
  const pem = `${readFileSync(path, 'utf8').trim()}\n`
  let key
  try {
    key = createPublicKey(pem)
  } catch {
    throw new Error('更新公钥不是有效的 SPKI PEM')
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('更新公钥必须是 Ed25519')
  return pem
}

function bundleContainsPublicKey(projectDir, pem) {
  const bundlePath = resolve(projectDir, 'out/main/index.js')
  if (!existsSync(bundlePath)) {
    throw new Error('缺少 out/main/index.js，请先运行 pnpm run build')
  }
  const bundle = readFileSync(bundlePath, 'utf8')
  const base64Lines = pem
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith('-----'))
  const candidates = [
    JSON.stringify(pem),
    pem,
    base64Lines.join('\\n'),
    base64Lines.join('\n')
  ]
  return candidates.some((candidate) => bundle.includes(candidate))
}

function targetNames(context) {
  return Array.isArray(context.targets)
    ? context.targets.map((target) => target && target.name).filter(Boolean)
    : []
}

function isInstallerTarget(names) {
  return names.some((name) => name === 'nsis' || name === 'dmg')
}

function hasNonNeverPublishArgument() {
  for (let index = 0; index < process.argv.length; index += 1) {
    const argument = process.argv[index]
    if (argument === '--publish') {
      const value = process.argv[index + 1]
      if (!value || value !== 'never') return true
    } else if (argument.startsWith('--publish=')) {
      if (argument.slice('--publish='.length) !== 'never') return true
    }
  }
  return false
}

module.exports = async function beforePack(context) {
  const projectDir = context.packager.projectDir
  const mode = getBuildMode()

  if (mode === 'dev-test') {
    throw new Error('dev-test 只用于开发态联调，不能用于打包安装包')
  }

  if (mode === 'package-test') {
    const outDir = resolve(context.outDir)
    const scratchRoot = resolve(projectDir, 'scratch')
    if (outDir !== scratchRoot && !outDir.startsWith(`${scratchRoot}${sep}`)) {
      throw new Error('package-test 只能输出到项目 scratch 目录')
    }
    const version = context.packager.appInfo && context.packager.appInfo.version
    if (!TEST_VERSIONS.has(version)) {
      throw new Error('package-test 只允许 9.8.0 与 9.8.1')
    }
    if (hasNonNeverPublishArgument()) {
      throw new Error('package-test 构建禁止发布')
    }
    const testKeyPath = resolve(projectDir, 'scratch/ota-lab/test-public.pem')
    const pem = readPublicKey(testKeyPath)
    if (!bundleContainsPublicKey(projectDir, pem)) {
      throw new Error('out/main 未包含当前测试公钥，请重启本地更新源后重新运行 pnpm run build')
    }
    return
  }

  if (!isInstallerTarget(targetNames(context))) return
  const configured = (process.env.MULTIDECK_UPDATE_PUBLIC_KEY_FILE || '').trim()
  const publicKeyPath = resolve(projectDir, configured || 'build/update-public-key.pem')
  const pem = readPublicKey(publicKeyPath)
  if (!bundleContainsPublicKey(projectDir, pem)) {
    throw new Error('out/main 未包含当前正式公钥，请在配置公钥后重新运行 pnpm run build')
  }
}
