/**
 * 品牌更名（MultiChat → MultiDeck）遗留数据目录迁移。
 *
 * 打包态 userData 根目录名跟随 productName，更名后新版首启会面对全新空目录。
 * 本模块在启动最早期（单实例锁请求之前）把旧名目录整体 rename 到新目录，
 * 保住登录态（Partitions/shared）、config、history、notes 与 Agent 会话。
 *
 * 仅在打包版执行：开发态跳过——开发机的 dev 数据目录被并行工作线共用，
 * 静默搬走会让运行旧构建的实例面对空目录，风险大于收益。
 * 便携版数据在 resources/data 随解压目录走，不涉及。
 */
import { app } from 'electron'
import { existsSync, renameSync, cpSync, rmSync, writeFileSync, mkdirSync, readFileSync, readdirSync } from 'fs'
import { join, sep } from 'path'
import os from 'os'

/** 历史遗留目录名候选：打包态 productName、开发态 package.json name、dev 后缀与大小写变体。 */
const LEGACY_DIR_NAMES = ['MultiChat', 'multichat', 'MultiChat-dev', 'multichat-dev']

/** 默认工作区（vault）目录更名：「文档/MultiChat Vault」→「文档/MultiDeck Vault」。 */
const LEGACY_VAULT_NAME = 'MultiChat Vault'
const NEW_VAULT_NAME = 'MultiDeck Vault'

/** 拷贝降级时排除的纯缓存目录（仅顶层），重建成本为零不值得搬。 */
const CACHE_ONLY_DIRS = new Set(['Cache', 'GPUCache', 'Code Cache', 'logs'])

const INCOMPLETE_MARKER = '.migration-incomplete'

function configBaseDir(): string {
  if (process.platform === 'win32') {
    return process.env.APPDATA || join(os.homedir(), 'AppData', 'Roaming')
  }
  if (process.platform === 'darwin') {
    return join(os.homedir(), 'Library', 'Application Support')
  }
  return process.env.XDG_CONFIG_HOME || join(os.homedir(), '.config')
}

function isPortableMode(): boolean {
  try {
    return existsSync(join(app.getAppPath(), '..', 'portable.txt'))
  } catch {
    return false
  }
}

function findLegacyDirs(): string[] {
  const base = configBaseDir()
  const found: string[] = []
  const seen = new Set<string>()
  for (const name of LEGACY_DIR_NAMES) {
    const candidate = join(base, name)
    // Windows/macOS 默认文件系统大小写不敏感，变体名会重复命中同一目录，按小写路径去重
    const key = candidate.toLowerCase()
    if (!seen.has(key) && existsSync(candidate)) {
      seen.add(key)
      found.push(candidate)
    }
  }
  return found
}

function copyTreeFilteringCaches(source: string, target: string): void {
  cpSync(source, target, {
    recursive: true,
    filter: (src) => {
      // 只过滤顶层纯缓存目录，深层同名目录（如 Partitions 内部）照常拷贝
      const rel = src.slice(source.length).replace(/^[/\\]+/, '')
      if (rel.length === 0 || rel.includes('/') || rel.includes('\\')) return true
      return !CACHE_ONLY_DIRS.has(rel)
    }
  })
}

function migrateOne(source: string, target: string): void {
  try {
    renameSync(source, target)
    console.log(`[Migration] renamed: ${source} -> ${target}`)
  } catch (renameErr) {
    try {
      mkdirSync(target, { recursive: true })
      copyTreeFilteringCaches(source, target)
      try {
        rmSync(source, { recursive: true, force: true })
        console.log(`[Migration] copied+cleaned: ${source} -> ${target}`)
      } catch {
        // 源删除失败（占用/权限）：写标记，下次启动目标已存在时补删
        try {
          writeFileSync(join(target, INCOMPLETE_MARKER), '1', 'utf8')
        } catch {
          // 标记写不进也不阻塞启动
        }
        console.warn(`[Migration] copied but source remains: ${source}`)
      }
    } catch (copyErr) {
      console.warn(`[Migration] failed: ${source} -> ${target}`, renameErr, copyErr)
    }
  }
}

/** 目标已存在但留有迁移不完整标记时，补删遗留的旧目录。 */
function cleanupIncompleteMigration(target: string): void {
  if (!existsSync(join(target, INCOMPLETE_MARKER))) return
  let allRemoved = true
  for (const legacy of findLegacyDirs()) {
    try {
      rmSync(legacy, { recursive: true, force: true })
      console.log(`[Migration] cleanup: removed leftover ${legacy}`)
    } catch {
      allRemoved = false
    }
  }
  if (allRemoved) {
    try {
      rmSync(join(target, INCOMPLETE_MARKER), { force: true })
    } catch {
      // 标记删不掉不影响运行
    }
  }
}

/**
 * 默认工作区目录更名：「文档」下的 MultiChat Vault → MultiDeck Vault，
 * 并同步重写 userData 里 config*.json 的路径引用（store key 含绝对路径）。
 * config 重写用纯文本替换：路径分隔符差异（\ 与 /）分别处理，旧名含空格无转义歧义。
 */
function migrateVaultDir(): void {
  try {
    const documentsDir = app.getPath('documents')
    const legacyVault = join(documentsDir, LEGACY_VAULT_NAME)
    const newVault = join(documentsDir, NEW_VAULT_NAME)
    if (!existsSync(legacyVault) || existsSync(newVault)) return
    try {
      renameSync(legacyVault, newVault)
      console.log(`[Migration] vault renamed: ${legacyVault} -> ${newVault}`)
    } catch (err) {
      console.warn('[Migration] vault rename failed, keeping legacy dir:', err)
      return
    }

    const userData = app.getPath('userData')
    const legacyVariants = [legacyVault, legacyVault.split(sep).join('/')]
    let entries: string[] = []
    try {
      entries = readdirSync(userData).filter((name) => /^config(-dev)?\.json$/.test(name))
    } catch {
      return
    }
    for (const name of entries) {
      const filePath = join(userData, name)
      try {
        let content = readFileSync(filePath, 'utf8')
        let dirty = false
        for (const variant of legacyVariants) {
          const replacement = variant.replace(LEGACY_VAULT_NAME, NEW_VAULT_NAME)
          // JSON 字符串内的反斜杠以 \\ 转义形式存储，转义形态与原始形态各自独立判断，
          // 不能用原始形态是否出现做外层守卫（`C:\U` 永不是 `C:\\U` 的子串）。
          const escaped = variant.replace(/\\/g, '\\\\')
          const escapedReplacement = replacement.replace(/\\/g, '\\\\')
          if (content.includes(escaped)) {
            content = content.split(escaped).join(escapedReplacement)
            dirty = true
          }
          if (content.includes(variant)) {
            content = content.split(variant).join(replacement)
            dirty = true
          }
        }
        if (dirty) {
          writeFileSync(filePath, content, 'utf8')
          console.log(`[Migration] vault path refs rewritten in ${name}`)
        }
      } catch (err) {
        console.warn(`[Migration] config rewrite failed for ${name}:`, err)
      }
    }
  } catch (err) {
    console.warn('[Migration] vault migration error, continuing:', err)
  }
}

/**
 * 执行迁移。必须在 applyInstanceUserDataDir() 与 app.requestSingleInstanceLock() 之前调用：
 * 实例重定向只影响 dev 而本函数 dev 不执行，迁移目标必须是未重定向的 userData 根。
 * 任何失败只告警不抛出——迁移失败的最坏结果是重新登录，不能阻塞启动。
 */
export function migrateLegacyUserData(): void {
  try {
    if (!app.isPackaged) return
    if (isPortableMode()) return

    const target = app.getPath('userData')
    const legacyDirs = findLegacyDirs()

    if (existsSync(target)) {
      cleanupIncompleteMigration(target)
      migrateVaultDir()
      return
    }
    if (legacyDirs.length === 0) {
      // userData 无遗留也仍可能只剩 vault（如 userData 曾被删/迁移后降级再升回），
      // vault 迁移独立于 userData 迁移执行。
      migrateVaultDir()
      return
    }

    // 目标尚不存在：第一个候选直接 rename/copy 成目标；其余变体合并拷贝进目标后删除。
    // 变体并存只出现在大小写敏感文件系统，历史上 dev/打包混跑才可能产生。
    const [primary, ...rest] = legacyDirs
    migrateOne(primary, target)
    if (!existsSync(target)) return
    for (const extra of rest) {
      try {
        copyTreeFilteringCaches(extra, target)
        rmSync(extra, { recursive: true, force: true })
        console.log(`[Migration] merged variant: ${extra} -> ${target}`)
      } catch (err) {
        console.warn(`[Migration] variant merge failed: ${extra}`, err)
      }
    }
    migrateVaultDir()
  } catch (err) {
    console.warn('[Migration] unexpected error, continuing startup:', err)
  }
}
