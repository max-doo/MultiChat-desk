/**
 * 工作区里由应用创建并维护的默认目录。
 *
 * 这些目录参与附件、会话归档或导图寻址，用户改名/移动后会直接切断应用内部的
 * 路径约定，因此文件树禁止改名/移动；删除仅在目录为空时允许（`.multideck`
 * 下的用户数据除外，见 `isMultideckProtectedPath`）。
 *
 * mindmaps/ 不在此列：导图库成员资格已由目录收敛为「frontmatter id + 全树扫描」，
 * mindmaps/ 只剩生成导图的默认落盘位置，用户改名/移动/删除都不影响既有导图寻址
 * （新图落盘时目录不存在会按需重建）。
 */
const DEFAULT_WORKBENCH_FOLDER_NAMES = new Set(['.multideck', 'assets', 'conversations'])

/**
 * `.multideck` 下由应用管理、永远不进入文件树的内部目录。
 * 这些目录与 `.git` 内部文件同性质：备份、审阅基线、缓存与诊断日志。
 * 其内容是应用自身的事实源，删掉没有恢复路径，因此同时禁止删除。
 */
export const MULTIDECK_INTERNAL_SUBDIRS = [
  'annotations',
  'diff-review',
  'frontmatter-backup',
  'office-backup',
  'cache',
  'logs'
] as const

/**
 * `.multideck` 下的用户任务产物：默认写入 `.gitignore`，但不硬隐藏。
 * 显隐由应用决定，不跟随 `.gitignore`——忽略只影响 Git，不应把用户自己的
 * 产物从文件树里抹掉；用户取消规则后它们也只是不再被提交。
 */
export const MULTIDECK_ARTIFACT_SUBDIRS = ['image', 'task-results', 'downloads'] as const

const MULTIDECK_INTERNAL_SUBDIR_SET = new Set<string>(MULTIDECK_INTERNAL_SUBDIRS)
const MULTIDECK_ARTIFACT_SUBDIR_SET = new Set<string>(MULTIDECK_ARTIFACT_SUBDIRS)

/** 新建工作区默认写入 `.gitignore` 的 `.multideck` 数据子目录。 */
export const MULTIDECK_DEFAULT_IGNORE_SUBDIRS = [
  ...MULTIDECK_INTERNAL_SUBDIRS,
  ...MULTIDECK_ARTIFACT_SUBDIRS
] as const

/**
 * `.multideck` 下不可删除的路径：目录本身与其内部状态。
 *
 * 删除权按数据归属判定，而不是按“文件树里看不看得见”反推：`.multideck/image`、
 * `downloads`、`memory`、`settings.json` 都是用户自己的数据，删除进回收站即可恢复；
 * 内部状态则是应用的事实源，删掉即数据丢失。
 */
export function isMultideckProtectedPath(relativePath: string): boolean {
  const segments = splitMultideckSegments(relativePath)
  if (segments[0] !== '.multideck') return false
  if (segments.length === 1) return true
  return MULTIDECK_INTERNAL_SUBDIR_SET.has(segments[1])
}

/** 任意 `.multideck` 路径（含根目录本身）。 */
export function isMultideckPath(relativePath: string): boolean {
  return splitMultideckSegments(relativePath)[0] === '.multideck'
}

/** `.multideck` 根目录本身（不含任何子项）。 */
export function isMultideckRootPath(relativePath: string): boolean {
  const segments = splitMultideckSegments(relativePath)
  return segments.length === 1 && segments[0] === '.multideck'
}

/** `.multideck` 下的任务产物路径：始终在文件树中显示，不受 `.gitignore` 影响。 */
export function isMultideckArtifactPath(relativePath: string): boolean {
  const segments = splitMultideckSegments(relativePath)
  return segments[0] === '.multideck' && segments.length >= 2 && MULTIDECK_ARTIFACT_SUBDIR_SET.has(segments[1])
}

function splitMultideckSegments(relativePath: string): string[] {
  const segments: string[] = []
  for (const raw of relativePath.replace(/\\/g, '/').split('/')) {
    if (!raw || raw === '.') continue
    if (raw === '..') {
      // 先归一化再判定：`.multideck/image/../annotations` 实际指向内部状态，
      // 必须按归一化后的结果受保护，否则 `..` 会成为绕过保护的入口。
      if (segments.length > 0 && segments[segments.length - 1] !== '..') segments.pop()
      else segments.push('..')
      continue
    }
    segments.push(raw.toLowerCase())
  }
  return segments
}

export function isDefaultWorkbenchFolderPath(relativePath: string): boolean {
  const segments = relativePath
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .map((segment) => segment.toLowerCase())
  if (segments.length === 0) return false

  // .multideck 整棵子树都是应用内部状态。
  if (segments[0] === '.multideck') return true
  // assets 只锁定目录本身，目录里的图片/文件仍可被清理、上传或移动。
  if (segments[segments.length - 1] === 'assets') return true

  // 会话归档只锁定默认的顶层目录，子目录仍允许用户自行组织。
  return segments.length === 1 && DEFAULT_WORKBENCH_FOLDER_NAMES.has(segments[0])
}
