/**
 * 品牌更名（MultiChat → MultiDeck）遗留数据目录迁移。
 *
 * 打包态 userData 根目录名跟随 productName，更名后新版首启会面对全新空目录。
 * 本模块在启动最早期（单实例锁请求之前）把旧名目录**拷贝**进新目录，
 * 保住登录态（Partitions/shared）、config、history、notes 与 Agent 会话。
 *
 * 语义选择——拷贝而非 rename（业界主流保守派做法，对照 JetBrains 升级迁移）：
 * - 旧目录原地保留：用户降级重装老版本时数据原样可见，不存在"数据全丢"假象；
 * - 中断可恢复：拷贝失败源还在，下次启动基于完成标记续拷，
 *   不存在"残缺目标 + 源已删"的死局（实测发生过）；
 * - 代价是磁盘双倍占用与新旧版本并行使用时数据分叉，后者属于
 *   一次性更名场景可接受的语义，文档化即可；旧数据由用户在设置里手动清理。
 *
 * 完整性与自愈：
 * - `.migration-incomplete` 标记在拷贝前写入、拷贝完成后删除；
 *   下次启动发现标记即续拷（缺失文件补齐），标记消失即迁移完成的权威判据。
 * - 目标存在但无任何标记（新版曾先启动、或 1.3.6 事故机）：尝试把旧数据
 *   合并填充进目标——只补目标缺失的文件，绝不覆盖目标已有内容。
 *
 * 仅在打包版执行：开发态跳过——开发机的 dev 数据目录被并行工作线共用，
 * 静默搬走会让运行旧构建的实例面对空目录，风险大于收益。
 * 便携版数据在 resources/data 随解压目录走，不涉及。
 */
import { app } from 'electron'
import {
  existsSync,
  renameSync,
  copyFileSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  statfsSync,
  unlinkSync
} from 'fs'
import { dirname, join, sep } from 'path'
import os from 'os'
import { rm } from 'fs/promises'

/** 历史遗留目录名候选：打包态 productName、开发态 package.json name、dev 后缀与大小写变体。 */
const LEGACY_DIR_NAMES = ['MultiChat', 'multichat', 'MultiChat-dev', 'multichat-dev']

/** 默认工作区（vault）目录更名：「文档/MultiChat Vault」→「文档/MultiDeck Vault」。 */
const LEGACY_VAULT_NAME = 'MultiChat Vault'
const NEW_VAULT_NAME = 'MultiDeck Vault'

/** 欢迎笔记文件名，与 workbenchService 的 WELCOME_NOTE_NAME 保持一致。 */
const WELCOME_NOTE_FILE_NAME = '欢迎使用.md'

/**
 * 更名前写入用户 vault 的欢迎笔记原始模板（冻结的历史事实，用于识别"未被用户编辑过"的旧文件）。
 * 与 workbenchService.buildWelcomeNoteContent 同源，此处独立成常量：
 * 迁移模块在启动最早期执行，不能为取模板字符串引入重依赖链。
 */
const LEGACY_WELCOME_NOTE_CONTENT = `---
title: 欢迎使用
---

# 欢迎使用 MultiChat 工作台

这是你的默认工作区，位于系统「文档」目录下的 \`MultiChat Vault\` 文件夹。

- **纯本地存储**：所有笔记都是普通 Markdown 文件，可以直接用其他编辑器（包括 Obsidian）打开。
- **零格式入侵**：不会在文件中写入隐藏字段或私有语法，随时可以把整个文件夹迁走。
- **兼容 Obsidian**：把这个文件夹作为 Obsidian Vault 打开即可无缝衔接。

你可以在这里记录 AI 对话、整理素材、维护长期知识库。
`

/** 更名后当前版本欢迎笔记内容。 */
const CURRENT_WELCOME_NOTE_CONTENT = `---
title: 欢迎使用
---

# 欢迎使用 MultiDeck 工作台

这是你的默认工作区，位于系统「文档」目录下的 \`MultiDeck Vault\` 文件夹。

- **纯本地存储**：所有笔记都是普通 Markdown 文件，可以直接用其他编辑器（包括 Obsidian）打开。
- **零格式入侵**：不会在文件中写入隐藏字段或私有语法，随时可以把整个文件夹迁走。
- **兼容 Obsidian**：把这个文件夹作为 Obsidian Vault 打开即可无缝衔接。

你可以在这里记录 AI 对话、整理素材、维护长期知识库。
`

/** 拷贝降级时排除的纯缓存目录（仅顶层），重建成本为零不值得搬。 */
const CACHE_ONLY_DIRS = new Set([
  'Cache',
  'GPUCache',
  'Code Cache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'logs',
  'Crashpad'
])

/** Service Worker CacheStorage 是纯缓存（登录态在 SW Database/registration，不在此处），任意深度排除。 */
const SW_CACHE_DIR_NAME = 'CacheStorage'

/** 运行态易失文件：属于崩溃/启动现场而非用户数据，拷贝无意义且可能引入脏状态。 */
const VOLATILE_FILES = new Set(['lockfile', 'DevToolsActivePort', 'SingletonLock', 'SingletonCookie', 'SingletonSocket'])

const INCOMPLETE_MARKER = '.migration-incomplete'

/** 迁移完成墓碑：标记在 = 已发生过一次完整迁移流程，自愈/填充流程不再启动。 */
const DONE_MARKER = '.migration-done'

/** 单文件拷贝重试次数（应对杀软/同步盘的瞬时占用）；仍失败则跳过并记录，靠下次启动续拷。 */
const COPY_FILE_RETRIES = 2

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

interface CopyStats {
  copied: number
  skippedExisting: number
  failed: string[]
  bytesCopied: number
  bytesTotal: number
}

function isExcluded(relParts: string[], isDir: boolean): boolean {
  if (relParts.length === 0) return false
  const top = relParts[0]
  if (relParts.length === 1 && isDir && CACHE_ONLY_DIRS.has(top)) return true
  // 任意深度的 Service Worker CacheStorage
  if (isDir && relParts[relParts.length - 1] === SW_CACHE_DIR_NAME) {
    const idx = relParts.indexOf('Service Worker')
    if (idx >= 0 && idx < relParts.length - 1) return true
  }
  if (!isDir && relParts.length === 1 && VOLATILE_FILES.has(top)) return true
  return false
}

function treeStats(source: string): { bytes: number; files: number } {
  let bytes = 0
  let files = 0
  const walk = (dir: string, depth: number): void => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const rel = join(dir, entry.name).slice(source.length).split(sep).filter(Boolean)
      if (entry.isDirectory()) {
        if (isExcluded(rel, true)) continue
        walk(join(dir, entry.name), depth + 1)
      } else if (entry.isFile()) {
        if (isExcluded(rel, false)) continue
        try {
          bytes += statSync(join(dir, entry.name)).size
          files += 1
        } catch {
          // 统计口径允许近似
        }
      }
    }
  }
  walk(source, 0)
  return { bytes, files }
}

/**
 * 递归拷贝 source 树到 target，跳过缓存/易失文件。
 * - 目标已存在且大小一致的文件直接跳过（幂等续拷的关键）；
 * - 目标存在但大小不一致（冲突）：fillOnly 模式跳过保留目标现状
 *   （续拷语义：目标内容要么是我们自己拷全的、要么是运行态更新的，都不该回退）；
 *   非 fillOnly（事故自愈语义：目标是新版空跑产生的全新 profile，几乎无价值）
 *   以旧数据为准覆盖；
 * - 单文件先写入 .migtmp 再 rename 到位：拷贝中断不会留下半截文件，
 *   续拷时"存在即完整"成立，大小不一致必然意味运行态修改而非拷贝残骸；
 * - 单文件失败重试 COPY_FILE_RETRIES 次，仍失败记入 stats.failed，不中断整体拷贝。
 */
function copyTreeResumable(source: string, target: string, fillOnly: boolean): CopyStats {
  const stats: CopyStats = { copied: 0, skippedExisting: 0, failed: [], bytesCopied: 0, bytesTotal: 0 }
  const walk = (srcDir: string): void => {
    let entries
    try {
      entries = readdirSync(srcDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const srcPath = join(srcDir, entry.name)
      const relParts = srcPath.slice(source.length).split(sep).filter(Boolean)
      if (entry.isDirectory()) {
        if (isExcluded(relParts, true)) continue
        walk(srcPath)
      } else if (entry.isFile()) {
        if (isExcluded(relParts, false)) continue
        const dstPath = join(target, ...relParts)
        let srcSize = 0
        try {
          srcSize = statSync(srcPath).size
        } catch {
          stats.failed.push(relParts.join('/'))
          continue
        }
        stats.bytesTotal += srcSize
        if (existsSync(dstPath)) {
          try {
            const dstSize = statSync(dstPath).size
            if (dstSize === srcSize) {
              stats.skippedExisting += 1
              continue
            }
            if (fillOnly) {
              // 冲突保护：目标已有不同内容时优先保住目标现状
              stats.skippedExisting += 1
              continue
            }
          } catch {
            // 目标读不出视为缺失，照常拷贝
          }
        }
        let ok = false
        for (let attempt = 0; attempt <= COPY_FILE_RETRIES && !ok; attempt += 1) {
          try {
            mkdirSync(dirname(dstPath), { recursive: true })
            const tmpPath = `${dstPath}.migtmp`
            copyFileSync(srcPath, tmpPath)
            renameSync(tmpPath, dstPath)
            ok = true
          } catch {
            // 重试间隔不做 sleep——同步阻塞启动不值得；瞬时占用靠次数兜底，不行就下次启动
          }
        }
        if (ok) {
          stats.copied += 1
          stats.bytesCopied += srcSize
        } else {
          stats.failed.push(relParts.join('/'))
        }
      }
    }
  }
  // 清理历史中断残留的 .migtmp（rename 失败场景），不影响幂等语义
  sweepTmpFiles(target)
  walk(source)
  return stats
}

function sweepTmpFiles(root: string): void {
  const walk = (dir: string): void => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile() && entry.name.endsWith('.migtmp')) {
        try {
          unlinkSync(full)
        } catch {
          // 清不掉无妨
        }
      }
    }
  }
  walk(root)
}

/** 磁盘剩余空间不足时放弃拷贝（JetBrains 文档中迁移事故的唯一高频原因），下次启动再试。 */
function hasEnoughDiskSpace(sourceDir: string, targetDir: string): boolean {
  try {
    const { bytes } = treeStats(sourceDir)
    const fsStat = statfsSync(targetDir)
    const free = fsStat.bsize * fsStat.bavail
    if (free < bytes) {
      console.warn(`[Migration] insufficient disk space: need ${bytes}, free ${free}`)
      return false
    }
    return true
  } catch {
    // 探测失败不阻塞——拷贝本身是只读源+小步写入，失败由逐文件重试兜底
    return true
  }
}

/**
 * 核心迁移：拷贝 legacy 到 target。
 * 标记语义：拷贝前写 `.migration-incomplete`，完成后删除；
 * 进程在拷贝中途被杀 → 标记残留 → 下次启动续拷缺失部分。
 */
function migrateOne(source: string, target: string): void {
  const markerPath = join(target, INCOMPLETE_MARKER)
  try {
    mkdirSync(target, { recursive: true })
    if (!hasEnoughDiskSpace(source, target)) return
    writeFileSync(markerPath, '1', 'utf8')
    const stats = copyTreeResumable(source, target, false)
    if (stats.failed.length > 0) {
      // 有文件没拷进来：标记保留，下次启动续拷
      console.warn(`[Migration] copied with ${stats.failed.length} pending files: ${source} -> ${target}`)
      return
    }
    try {
      unlinkSync(markerPath)
      writeFileSync(join(target, DONE_MARKER), '1', 'utf8')
    } catch {
      // 标记删不掉会导致下次启动多跑一遍幂等续拷，代价可接受
    }
    console.log(
      `[Migration] copied: ${source} -> ${target} (${stats.copied} files, ${stats.bytesCopied} bytes, legacy preserved)`
    )
  } catch (err) {
    console.warn(`[Migration] copy failed: ${source} -> ${target}`, err)
  }
}

/**
 * 续拷/自愈：目标已存在时的两条路径。
 * - 标记存在（拷贝中断过）：补齐缺失文件，完成后删标记；
 * - 无标记无墓碑、旧目录还在（新版先于迁移启动过的全新 profile，或 1.3.6 事故机）：
 *   一次性填充缺失文件，**同样绝不覆盖**——事故机里目标可能已被使用积累，
 *   覆盖会回退用户现状（实测发生过生产 config 被覆盖的事故）；
 *   填充完成后写墓碑，流程只跑一次，不与用户的删除行为（config-reset 等）对抗。
 */
function healExistingTarget(target: string, legacyDirs: string[]): void {
  const markerExists = existsSync(join(target, INCOMPLETE_MARKER))
  const doneExists = existsSync(join(target, DONE_MARKER))
  if (!markerExists && doneExists) return
  let allHealed = true
  for (const legacy of legacyDirs) {
    if (!existsSync(legacy)) continue
    try {
      // 两条路径统一 fill-only：原子写入保证"存在即完整"，大小不一致必然
      // 意味着运行态修改或用户数据，任何情况下都不该被旧内容回退覆盖
      const stats = copyTreeResumable(legacy, target, true)
      if (stats.copied > 0 || stats.failed.length > 0) {
        console.log(
          `[Migration] healed: ${legacy} -> ${target} (+${stats.copied} files, ${stats.failed.length} pending)`
        )
      }
      if (stats.failed.length > 0) {
        allHealed = false
      }
    } catch (err) {
      allHealed = false
      console.warn(`[Migration] heal failed: ${legacy}`, err)
    }
  }
  if (markerExists && allHealed) {
    try {
      unlinkSync(join(target, INCOMPLETE_MARKER))
      writeFileSync(join(target, DONE_MARKER), '1', 'utf8')
    } catch {
      // 删不掉下次再跑一遍幂等流程
    }
  } else if (!markerExists && allHealed) {
    // 事故自愈路径：一次性填充完成，写墓碑防止反复启动填充与用户删除行为对抗
    try {
      writeFileSync(join(target, DONE_MARKER), '1', 'utf8')
    } catch {
      // 写不进最多下次再扫描一遍，幂等无代价
    }
  }
}

export interface LegacyDataInfo {
  exists: boolean
  bytes: number
  paths: string[]
}

/** 扫描遗留旧数据目录（供设置页"清理旧数据"入口判断是否显示）。 */
export async function getLegacyDataInfo(): Promise<LegacyDataInfo> {
  const paths = findLegacyDirs()
  if (paths.length === 0) return { exists: false, bytes: 0, paths: [] }
  let bytes = 0
  for (const p of paths) {
    bytes += treeStatsNoFilter(p)
  }
  return { exists: true, bytes, paths }
}

function treeStatsNoFilter(source: string): number {
  let bytes = 0
  const walk = (dir: string): void => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      try {
        if (entry.isDirectory()) {
          walk(full)
        } else if (entry.isFile()) {
          bytes += statSync(full).size
        }
      } catch {
        // 近似统计
      }
    }
  }
  walk(source)
  return bytes
}

/** 用户手动清理旧数据目录。仅删除候选清单内的目录，绝不触碰 vault（用户文档）。 */
export async function cleanupLegacyData(): Promise<{ removed: number }> {
  const paths = findLegacyDirs()
  let removed = 0
  for (const p of paths) {
    try {
      // 异步递归删除：旧目录可达 GB 级，rmSync 会把主进程连同 UI 一起冻结
      await rm(p, { recursive: true, force: true, maxRetries: 2, retryDelay: 300 })
      removed += 1
      console.log(`[Migration] legacy data removed by user: ${p}`)
    } catch (err) {
      console.warn(`[Migration] legacy cleanup failed: ${p}`, err)
    }
  }
  return { removed }
}

/**
 * 刷新默认工作区里的旧版欢迎笔记。
 *
 * vault 目录更名只搬路径，不改文件内容：老用户升级后欢迎笔记仍写着旧产品名。
 * 覆盖判定极为保守——内容与旧模板**空白归一化后逐字符相等**（容忍编辑器再序列化造成的
 * 空行/行尾差异）才替换；用户添删过任何非空白字符都不再匹配，绝不覆盖用户编辑。
 * 该操作幂等，每次启动重试也无副作用。
 */
function refreshLegacyWelcomeNote(vaultDir: string): void {
  try {
    const notePath = join(vaultDir, WELCOME_NOTE_FILE_NAME)
    if (!existsSync(notePath)) return
    const content = readFileSync(notePath, 'utf8')
    const normalize = (s: string): string => s.replace(/\s/g, '')
    if (normalize(content) !== normalize(LEGACY_WELCOME_NOTE_CONTENT)) return
    writeFileSync(notePath, CURRENT_WELCOME_NOTE_CONTENT, 'utf8')
    console.log(`[Migration] welcome note rebranded: ${notePath}`)
  } catch (err) {
    console.warn('[Migration] welcome note refresh failed:', err)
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
    // 欢迎笔记刷新独立于目录更名：上个版本已搬过 vault 的用户同样需要刷新。
    if (existsSync(newVault)) {
      refreshLegacyWelcomeNote(newVault)
    }
    if (!existsSync(legacyVault) || existsSync(newVault)) return
    try {
      renameSync(legacyVault, newVault)
      console.log(`[Migration] vault renamed: ${legacyVault} -> ${newVault}`)
      refreshLegacyWelcomeNote(newVault)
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
      healExistingTarget(target, legacyDirs)
      migrateVaultDir()
      return
    }
    if (legacyDirs.length === 0) {
      // userData 无遗留也仍可能只剩 vault（如 userData 曾被删/迁移后降级再升回），
      // vault 迁移独立于 userData 迁移执行。
      migrateVaultDir()
      return
    }

    // 目标尚不存在：候选逐个拷贝进目标（变体并存只出现在大小写敏感文件系统）。
    const [primary, ...rest] = legacyDirs
    migrateOne(primary, target)
    if (!existsSync(target)) return
    for (const extra of rest) {
      try {
        copyTreeResumable(extra, target, false)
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
