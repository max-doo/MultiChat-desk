import path from 'path'
import {
  isMultideckArtifactPath,
  isMultideckRootPath,
  MULTIDECK_INTERNAL_SUBDIRS
} from '../../shared/utils/workbenchDefaultFolders'

/**
 * Tier ①：永久硬隐藏的内部目录（版本库、回收站）。
 * `.multideck` 内部子目录另由 `MULTIDECK_INTERNAL_SUBDIRS` 控制。
 */
export const INTERNAL_DIR_NAMES = new Set(['.git', '.trash'])

/** `.multideck` 内部状态子目录集合（小写比对）。 */
export const MULTIDECK_HIDDEN_SUBDIR_SET = new Set<string>(MULTIDECK_INTERNAL_SUBDIRS)

/** Tier ①：OS 垃圾与系统保留文件（小写比对）。 */
export const HARD_HIDDEN_OS_NAMES = new Set([
  '.ds_store',
  'thumbs.db',
  'desktop.ini',
  '$recycle.bin'
])

/** Tier ②A：Git 元文件（小写比对）。 */
export const GIT_META_FILE_NAMES = new Set(['.gitignore', '.gitattributes', '.gitmodules'])

/** Tier ②A：重型依赖与虚拟环境目录（小写比对，默认折叠隐藏、展开时懒加载）。 */
export const HEAVY_DEPENDENCY_DIR_NAMES = new Set([
  'node_modules',
  '.pnpm-store',
  '.npm',
  '.yarn',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
  '.nox',
  '.eggs'
])

/** Tier ②A：IDE / 工具本地状态目录（小写比对）。 */
export const DEFAULT_HIDDEN_TOOL_DIR_NAMES = new Set(['.vscode', '.idea', '.history', '.cache'])

/** Tier ②A：编译字节码与编辑器临时交换文件扩展名（小写比对）。 */
export const DEFAULT_HIDDEN_FILE_EXTENSIONS = new Set(['.pyc', '.pyo', '.pyd', '.swp', '.swo'])

/** Tier ②B：仅在命中 `.gitignore` 时隐藏的构建与覆盖率目录（小写比对）。 */
export const GITIGNORED_BUILD_DIR_NAMES = new Set([
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  'target',
  'coverage',
  'htmlcov'
])

/** Tier ②B：仅在命中 `.gitignore` 时隐藏的日志与临时文件扩展名（小写比对）。 */
export const GITIGNORED_TEMP_FILE_EXTENSIONS = new Set(['.log', '.tmp', '.temp', '.bak', '.orig'])

export type WorkbenchEntryVisibility = 'hard-hidden' | 'default-hidden' | 'visible'

export interface WorkbenchEntryClassification {
  visibility: WorkbenchEntryVisibility
  gitIgnored: boolean
  forceLazyDir: boolean
}

export interface ClassifyEntryOptions {
  parentGitIgnored?: boolean
  parentIsHiddenItem?: boolean
  hasPyvenvCfg?: boolean
}

export interface WorkspaceVisibilityClassifier {
  isGitIgnored: (relativePosix: string, isDirectory: boolean, parentGitIgnored?: boolean) => boolean
  classify: (
    relativePosix: string,
    name: string,
    isDirectory: boolean,
    opts?: ClassifyEntryOptions
  ) => WorkbenchEntryClassification
}

function normalizeRelPosix(relativePosix: string): string {
  return relativePosix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
}

function isInternalPath(relativePosix: string): boolean {
  const first = normalizeRelPosix(relativePosix).split('/')[0]?.toLowerCase() ?? ''
  return INTERNAL_DIR_NAMES.has(first)
}

function isMultideckInternalPath(relativePosix: string): boolean {
  const segments = normalizeRelPosix(relativePosix).toLowerCase().split('/')
  if (segments[0] !== '.multideck' || segments.length < 2) return false
  return MULTIDECK_HIDDEN_SUBDIR_SET.has(segments[1])
}

/**
 * 判断条目是否为 Tier ① 永久硬隐藏路径（安全底线与系统垃圾文件）。
 */
export function isHardHiddenPath(relativePosix: string, name: string): boolean {
  if (isInternalPath(relativePosix)) return true
  if (isMultideckInternalPath(relativePosix)) return true
  const nameLower = name.toLowerCase()
  if (HARD_HIDDEN_OS_NAMES.has(nameLower)) return true
  if (name.startsWith('.__mdrun-')) return true
  return false
}

/**
 * 判断目录名是否属于无条件噪声依赖/缓存目录（用于 watcher / 外部导入拦截等）。
 */
export function isUnconditionalNoiseDirName(name: string): boolean {
  const lower = name.toLowerCase()
  return HEAVY_DEPENDENCY_DIR_NAMES.has(lower) || lower.endsWith('.egg-info')
}

function isObsidianHiddenPath(relLower: string, isDirectory: boolean): boolean {
  if (isDirectory) return relLower === '.obsidian/cache'
  return relLower === '.obsidian/workspace.json' || relLower === '.obsidian/workspace-mobile.json'
}

/**
 * 创建工作区三层可见性分类器：
 * - Tier ① `hard-hidden`：`.git`、`.trash`、`.multideck` 内部状态、OS 垃圾、`._mdrun-*`
 * - Tier ② `default-hidden`：工程依赖、IDE/工具缓存、Git 元文件，以及命中 `.gitignore` 的构建/日志/环境文件
 * - Tier ③ `visible`：用户正文与业务资产（PDF、Office、笔记、导图、媒体、用户目录等）
 */
export function createVisibilityClassifier(
  ignoredPaths: Set<string> | null,
  gitignoreMatcher: (relativePosix: string, isDirectory: boolean) => boolean
): WorkspaceVisibilityClassifier {
  const isGitIgnored = (
    relativePosix: string,
    isDirectory: boolean,
    parentGitIgnored: boolean = false
  ): boolean => {
    const cleanRel = normalizeRelPosix(relativePosix)
    if (!cleanRel) return false

    // `.multideck` 根目录本身永不标为 gitIgnored，也不把折叠的 `.multideck/` 向下传染给 settings/memory。
    if (isMultideckRootPath(cleanRel)) return false
    if (parentGitIgnored) return true

    if (ignoredPaths) {
      if (ignoredPaths.has(cleanRel) || ignoredPaths.has(`${cleanRel}/`)) {
        return true
      }
      // `git ls-files --ignored --directory` 会在 `.multideck` 内已有目录全被忽略时将其折叠为 `.multideck/`，
      // 此时需退回 `.gitignore` 规则逐子项判定（避免漏掉或误伤 `.multideck/settings.json` 与产物目录）。
      if (cleanRel.toLowerCase().startsWith('.multideck/') && ignoredPaths.has('.multideck/')) {
        return gitignoreMatcher(cleanRel, isDirectory)
      }
      return false
    }

    return gitignoreMatcher(cleanRel, isDirectory)
  }

  const classify = (
    relativePosix: string,
    name: string,
    isDirectory: boolean,
    opts?: ClassifyEntryOptions
  ): WorkbenchEntryClassification => {
    const cleanRel = normalizeRelPosix(relativePosix)
    if (isHardHiddenPath(cleanRel, name)) {
      return { visibility: 'hard-hidden', gitIgnored: false, forceLazyDir: false }
    }

    const gitIgnored = isGitIgnored(cleanRel, isDirectory, opts?.parentGitIgnored)
    if (opts?.parentIsHiddenItem) {
      return { visibility: 'default-hidden', gitIgnored, forceLazyDir: isDirectory }
    }

    if (isMultideckRootPath(cleanRel)) {
      return { visibility: 'visible', gitIgnored: false, forceLazyDir: false }
    }
    if (isMultideckArtifactPath(cleanRel)) {
      return { visibility: 'visible', gitIgnored, forceLazyDir: false }
    }

    const nameLower = name.toLowerCase()
    const relLower = cleanRel.toLowerCase()
    const extLower = path.extname(nameLower)

    // Tier ②A：无条件默认隐藏
    if (isDirectory) {
      if (
        HEAVY_DEPENDENCY_DIR_NAMES.has(nameLower) ||
        nameLower.endsWith('.egg-info') ||
        opts?.hasPyvenvCfg === true ||
        DEFAULT_HIDDEN_TOOL_DIR_NAMES.has(nameLower) ||
        isObsidianHiddenPath(relLower, true)
      ) {
        return { visibility: 'default-hidden', gitIgnored, forceLazyDir: true }
      }
    } else {
      if (
        GIT_META_FILE_NAMES.has(nameLower) ||
        DEFAULT_HIDDEN_FILE_EXTENSIONS.has(extLower) ||
        isObsidianHiddenPath(relLower, false)
      ) {
        return { visibility: 'default-hidden', gitIgnored, forceLazyDir: false }
      }
    }

    // Tier ②B：仅在命中 .gitignore 时默认隐藏
    if (gitIgnored) {
      if (isDirectory) {
        if (GITIGNORED_BUILD_DIR_NAMES.has(nameLower)) {
          return { visibility: 'default-hidden', gitIgnored: true, forceLazyDir: true }
        }
      } else {
        if (
          nameLower === '.coverage' ||
          nameLower === '.env' ||
          nameLower.startsWith('.env.') ||
          GITIGNORED_TEMP_FILE_EXTENSIONS.has(extLower)
        ) {
          return { visibility: 'default-hidden', gitIgnored: true, forceLazyDir: false }
        }
      }
    }

    return { visibility: 'visible', gitIgnored, forceLazyDir: false }
  }

  return { isGitIgnored, classify }
}
