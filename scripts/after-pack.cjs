const { rmSync } = require('node:fs')
const { join } = require('node:path')
const { Arch } = require('electron-builder')

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return

  const arch = Arch[context.arch]
  if (arch !== 'x64' && arch !== 'arm64') return
  const otherArch = arch === 'arm64' ? 'x64' : 'arm64'

  const unpackedModules = join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`,
    'Contents',
    'Resources',
    'app.asar.unpacked',
    'node_modules'
  )
  for (const packageName of [
    `@koromix/koffi-darwin-${otherArch}`,
    `monio-napi-darwin-${otherArch}`
  ]) {
    rmSync(join(unpackedModules, packageName), { recursive: true, force: true })
  }
}
