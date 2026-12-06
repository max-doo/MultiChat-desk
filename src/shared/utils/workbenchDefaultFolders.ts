/**
 * 工作区里由应用创建并维护的默认目录。
 *
 * 这些目录参与附件、会话归档或导图寻址，用户改名/移动后会直接切断应用内部的
 * 路径约定，因此文件树禁止改名/移动；删除仅在目录为空时允许（.multideck
 * 内部状态除外）。
 *
 * mindmaps/ 不在此列：导图库成员资格已由目录收敛为「frontmatter id + 全树扫描」，
 * mindmaps/ 只剩生成导图的默认落盘位置，用户改名/移动/删除都不影响既有导图寻址
 * （新图落盘时目录不存在会按需重建）。
 */
const DEFAULT_WORKBENCH_FOLDER_NAMES = new Set(['.multideck', 'assets', 'conversations'])

export function isMultideckDataFolderPath(relativePath: string): boolean {
  const first = relativePath.replace(/\\/g, '/').split('/').filter(Boolean)[0]?.toLowerCase()
  return first === '.multideck'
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
