/**
 * 命令行工具（multideck）集成管理
 * - 查询 multideck shim 是否已加入用户 PATH（读注册表，进程 env 可能是旧值）
 * - 支持应用内一键补挂 PATH（保持 REG_EXPAND_SZ 并广播 WM_SETTINGCHANGE）
 * - 定位随包分发的 Agent Skill 目录
 * PATH 注册由安装包 build/installer.nsh 的复选框负责首装，卸载时自动移除；
 * 安装包每次安装写入 cli/.install-stamp 标记，用于让 Agent Skill 引导在覆盖安装后重新弹出；
 * 本模块只覆盖"未勾选/便携版手动补挂"与状态展示。
 */
import { app, shell } from 'electron'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { existsSync, statSync } from 'fs'
import { mkdtemp, writeFile, rm } from 'fs/promises'
import { dirname, join } from 'path'
import { tmpdir } from 'os'
import type Store from 'electron-store'
import type { CliIntegrationStatus } from '../shared/types/cli'

const execFileAsync = promisify(execFile)

const HINT_DISMISSED_KEY = 'cliAgentHintDismissed'
const HINT_DISMISSED_VERSION_KEY = 'cliAgentHintDismissedVersion'
const HINT_DISMISSED_STAMP_KEY = 'cliAgentHintDismissedStamp'
const INSTALL_STAMP_FILE = '.install-stamp'

function readInstallStampToken(): number | null {
  const cliDir = getCliDir()
  if (!cliDir) return null
  const stampPath = join(cliDir, INSTALL_STAMP_FILE)
  if (!existsSync(stampPath)) return null
  try {
    return statSync(stampPath).mtimeMs
  } catch {
    return 0
  }
}

function hasPendingInstallStamp(store: Store<Record<string, unknown>>): boolean {
  const token = readInstallStampToken()
  if (token === null) return false
  // 兼容应用安装在 Program Files 等非管理员不可写目录的场景：即使 rm() 失败，mtimeMs 未变也视为已关闭
  return store.get(HINT_DISMISSED_STAMP_KEY) !== token
}

function getCliDir(): string | null {
  if (process.platform !== 'win32' || !app.isPackaged) return null
  const dir = join(dirname(process.execPath), 'cli')
  return existsSync(dir) ? dir : null
}

function getCliCmdPath(cliDir: string | null): string | null {
  if (process.platform === 'win32') {
    if (cliDir) {
      const cmd = join(cliDir, 'multideck.cmd')
      if (existsSync(cmd)) return cmd
    }
    const devBundle = join(app.getAppPath(), 'out', 'cli', 'index.js')
    return existsSync(devBundle) ? devBundle : null
  }
  if (process.platform === 'darwin' && app.isPackaged) {
    const sh = join(dirname(process.execPath), '..', 'multideck.sh')
    return existsSync(sh) ? sh : null
  }
  return null
}

function getSkillDir(): string | null {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'skill', 'multideck-cli')]
    : [join(app.getAppPath(), 'build', 'skills', 'multideck-cli')]
  for (const dir of candidates) {
    if (existsSync(dir)) return dir
  }
  return null
}

async function readUserPathValue(): Promise<string> {
  try {
    const { stdout } = await execFileAsync('reg', ['query', 'HKCU\\Environment', '/v', 'Path'], { windowsHide: true })
    const match = stdout.match(/^\s*Path\s+REG(?:_EXPAND)?_SZ\s+(.*)$/m)
    return match ? match[1].trimEnd() : ''
  } catch {
    return ''
  }
}

function pathContainsDir(pathValue: string, dir: string): boolean {
  return pathValue
    .split(';')
    .map(token => token.trim())
    .some(token => token.toLowerCase() === dir.toLowerCase())
}

export async function getCliStatus(store: Store<Record<string, unknown>>): Promise<CliIntegrationStatus> {
  const cliDir = getCliDir()
  const cliCmdPath = getCliCmdPath(cliDir)
  const supported = process.platform === 'win32' && app.isPackaged && cliDir !== null
  const onPath = supported && cliDir ? pathContainsDir(await readUserPathValue(), cliDir) : false
  const currentVersion = app.getVersion()
  const dismissedForVersion = store.get(HINT_DISMISSED_VERSION_KEY) === currentVersion
  return {
    supported,
    platform: process.platform,
    isPackaged: app.isPackaged,
    onPath,
    hintDismissed: store.get(HINT_DISMISSED_KEY, false) === true && dismissedForVersion && !hasPendingInstallStamp(store),
    cliDir,
    cliCmdPath,
    skillDir: getSkillDir()
  }
}

export async function dismissCliHint(store: Store<Record<string, unknown>>): Promise<void> {
  const token = readInstallStampToken()
  if (token !== null) {
    store.set(HINT_DISMISSED_STAMP_KEY, token)
  }
  store.set(HINT_DISMISSED_KEY, true)
  store.set(HINT_DISMISSED_VERSION_KEY, app.getVersion())
  const cliDir = getCliDir()
  if (cliDir) {
    await rm(join(cliDir, INSTALL_STAMP_FILE), { force: true }).catch(() => undefined)
  }
}

/**
 * 在数据目录（daemon.token 同目录）写 cli.json 入口指示文件。
 * Agent/脚本进程无需 PATH 或注册表即可定位 CLI 与 Skill 目录；覆盖安装版、便携版与 dev。
 */
export async function writeCliManifest(dataPath: string): Promise<void> {
  try {
    const manifest = {
      appVersion: app.getVersion(),
      cliCmdPath: getCliCmdPath(getCliDir()),
      cliDir: getCliDir(),
      skillDir: getSkillDir()
    }
    await writeFile(join(dataPath, 'cli.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  } catch (err) {
    console.warn('[CLI] 写入 cli.json 失败:', err)
  }
}

/**
 * 把 cliDir 追加到用户 PATH（HKCU\Environment）。
 * 通过 PowerShell 写入 RegistryValueKind.ExpandString 保住 REG_EXPAND_SZ，
 * 并用 SendMessageTimeout 广播 WM_SETTINGCHANGE 让后续新开的终端立即生效。
 */
export async function addCliDirToPath(): Promise<void> {
  const cliDir = getCliDir()
  if (!cliDir) throw new Error('仅 Windows 安装版/便携版支持自动加入 PATH')

  const script = [
    'param([Parameter(Mandatory=$true)][string]$Dir)',
    "$ErrorActionPreference = 'Stop'",
    "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)",
    'if ($null -eq $key) { $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey(\'Environment\') }',
    '$current = $key.GetValue(\'Path\', \'\', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)',
    '$tokens = @($current -split \';\' | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne \'\' })',
    'if ($tokens -contains $Dir) { exit 0 }',
    '$new = ($tokens + $Dir) -join \';\'',
    '$key.SetValue(\'Path\', $new, [Microsoft.Win32.RegistryValueKind]::ExpandString)',
    '$key.Close()',
    '$sig = \'[DllImport("user32.dll",SetLastError=true,CharSet=CharSet.Auto)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr hWnd,uint Msg,System.UIntPtr wParam,string lParam,uint fuFlags,uint uTimeout,out System.UIntPtr lpdwResult);\'',
    '$t = Add-Type -Namespace CliPathBroadcast -Name Native -MemberDefinition $sig -PassThru',
    '$r = [System.UIntPtr]::Zero',
    '$t::SendMessageTimeout([System.IntPtr]0xffff, 0x1A, [System.UIntPtr]::Zero, \'Environment\', 2, 5000, [ref]$r) | Out-Null',
    'exit 0'
  ].join('\r\n')

  const tmpDir = await mkdtemp(join(tmpdir(), 'multideck-cli-path-'))
  const scriptPath = join(tmpDir, 'add-path.ps1')
  try {
    await writeFile(scriptPath, script, 'utf8')
    await execFileAsync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Dir', cliDir],
      { windowsHide: true, timeout: 15000 }
    )
    // 应用内手动补挂 PATH 后同步安装器偏好，避免下次覆盖升级沿用旧的“不加入 PATH”选择。
    await execFileAsync(
      'reg',
      [
        'add',
        'HKCU\\Software\\MultiDeck\\Installer',
        '/v',
        'CliAddToPath',
        '/t',
        'REG_SZ',
        '/d',
        '1',
        '/f'
      ],
      { windowsHide: true, timeout: 5000 }
    ).catch(() => undefined)
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function openCliLocation(target: 'cli' | 'skill'): Promise<void> {
  if (target === 'cli') {
    const cliDir = getCliDir()
    const cmdPath = getCliCmdPath(cliDir)
    if (cmdPath) {
      shell.showItemInFolder(cmdPath)
      return
    }
    throw new Error('未找到 multideck 入口文件')
  }
  const skillDir = getSkillDir()
  if (!skillDir) throw new Error('未找到 Agent Skill 目录')
  const err = await shell.openPath(skillDir)
  if (err) throw new Error(err)
}
