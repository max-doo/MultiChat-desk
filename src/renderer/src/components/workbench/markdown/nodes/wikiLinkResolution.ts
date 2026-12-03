/**
 * 双链目标解析纯逻辑 —— 移植自 Lexical 版 workbenchWikiLinks.ts。
 * 原文件本身即无 Lexical 依赖（仅依赖 shared types），此处整体迁移到 nodes 层
 * 以便新内核独立成层；除注释外逻辑逐字一致：
 * - 解析优先级：精确相对路径 > 扩展名回退（.md/.markdown/.txt）> 唯一文件名
 *   stem > 歧义取最短路径；`#` 后锚点不参与解析只定位；
 * - composeWikiLinkMarkdown 的最短形态规则（显示名与默认一致时省略 |display）。
 */
import { MARKDOWN_EXTENSIONS, type WorkbenchFileNode } from '../../../../../../shared/types/workbench'

/** 双链目标解析结果：工作区相对路径，null 表示未找到 */
export interface WikiLinkResolution {
  path: string | null
  node: WorkbenchFileNode | null
}

export interface WikiLinkIndex {
  byExactPath: Map<string, WorkbenchFileNode>
  byLowerPath: Map<string, WorkbenchFileNode>
  byMdStem: Map<string, WorkbenchFileNode>
  byBaseName: Map<string, WorkbenchFileNode>
  resolutionCache: Map<string, WikiLinkResolution>
}

const EMPTY_RESOLUTION: WikiLinkResolution = { path: null, node: null }
const WIKI_EXT_FALLBACKS = ['.md', '.markdown', '.txt'] as const
const treeIndexCache = new WeakMap<readonly WorkbenchFileNode[], WikiLinkIndex>()
const flatIndexCache = new WeakMap<readonly WorkbenchFileNode[], WikiLinkIndex>()

function addFileToWikiLinkIndex(index: WikiLinkIndex, file: WorkbenchFileNode): void {
  if (!index.byExactPath.has(file.path)) {
    index.byExactPath.set(file.path, file)
  }
  const pathLower = file.path.toLowerCase()
  if (!index.byLowerPath.has(pathLower)) {
    index.byLowerPath.set(pathLower, file)
  }
  const nameLower = file.name.toLowerCase()
  const prevBase = index.byBaseName.get(nameLower)
  if (!prevBase || file.path.length < prevBase.path.length) {
    index.byBaseName.set(nameLower, file)
  }
  if (MARKDOWN_EXTENSIONS.has((file.extension || '').toLowerCase())) {
    const stem = nameLower.replace(/\.[^.]+$/, '')
    const prevStem = index.byMdStem.get(stem)
    if (!prevStem || file.path.length < prevStem.path.length) {
      index.byMdStem.set(stem, file)
    }
  }
}

function createEmptyWikiLinkIndex(): WikiLinkIndex {
  return {
    byExactPath: new Map(),
    byLowerPath: new Map(),
    byMdStem: new Map(),
    byBaseName: new Map(),
    resolutionCache: new Map()
  }
}

function getWikiLinkIndexForFiles(files: readonly WorkbenchFileNode[]): WikiLinkIndex {
  const cached = flatIndexCache.get(files)
  if (cached) return cached
  const index = createEmptyWikiLinkIndex()
  for (const file of files) {
    addFileToWikiLinkIndex(index, file)
  }
  flatIndexCache.set(files, index)
  return index
}

export function getWikiLinkIndexForTree(fileTree: readonly WorkbenchFileNode[]): WikiLinkIndex {
  const cached = treeIndexCache.get(fileTree)
  if (cached) return cached
  const index = createEmptyWikiLinkIndex()
  const walk = (nodes: readonly WorkbenchFileNode[]): void => {
    for (const node of nodes) {
      if (node.isDirectory) {
        if (node.children) walk(node.children)
      } else {
        addFileToWikiLinkIndex(index, node)
      }
    }
  }
  walk(fileTree)
  treeIndexCache.set(fileTree, index)
  return index
}

export function resolveWikiLinkFromIndex(
  target: string,
  index: WikiLinkIndex
): WikiLinkResolution {
  const normalized = target
    .trim()
    .split('#')[0]
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
  if (!normalized) return EMPTY_RESOLUTION

  const lower = normalized.toLowerCase()
  const cached = index.resolutionCache.get(lower)
  if (cached) return cached

  let resolved: WikiLinkResolution | null = null
  const exact = index.byLowerPath.get(lower)
  if (exact) {
    resolved = { path: exact.path, node: exact }
  } else {
    const hasExt = /\.[^./]+$/.test(normalized)
    if (!hasExt) {
      for (const ext of WIKI_EXT_FALLBACKS) {
        const withExt = index.byLowerPath.get(lower + ext)
        if (withExt) {
          resolved = { path: withExt.path, node: withExt }
          break
        }
      }
    }

    if (!resolved) {
      const baseName = lower.split('/').pop() || lower
      // 复合后缀（如 .mindmap.md）：`[[文档.mindmap]]` 应命中 `文档.mindmap.md`。
      // 双链索引的 stem 是去 .md 后的完整文件名，故先按目标原样查，
      // 去掉 .md 再查也只是同一键的等价形态。
      const stemCandidate = baseName.endsWith('.md') ? baseName.slice(0, -3) : baseName
      const compositeStem = index.byMdStem.get(stemCandidate)
      if (compositeStem) resolved = { path: compositeStem.path, node: compositeStem }
      if (!hasExt) {
        const bestStem = index.byMdStem.get(baseName)
        if (bestStem) {
          resolved = { path: bestStem.path, node: bestStem }
        }
      }
      if (!resolved) {
        const bestBase = index.byBaseName.get(baseName)
        resolved = bestBase ? { path: bestBase.path, node: bestBase } : EMPTY_RESOLUTION
      }
    }
  }

  index.resolutionCache.set(lower, resolved)
  return resolved
}

export function resolveWikiLinkTargetFromTree(
  target: string,
  fileTree: readonly WorkbenchFileNode[]
): WikiLinkResolution {
  return resolveWikiLinkFromIndex(target, getWikiLinkIndexForTree(fileTree))
}

/** Obsidian 最短路径语义：精确相对路径 > 唯一文件名 > 歧义取最短；# 后锚点只定位文档。 */
export function resolveWikiLinkTarget(
  target: string,
  files: readonly WorkbenchFileNode[]
): WikiLinkResolution {
  return resolveWikiLinkFromIndex(target, getWikiLinkIndexForFiles(files))
}

/** 双链目标的默认显示名：去 markdown 扩展名的文件名；带锚点时为「文档名 > 锚点」（Obsidian 风格）。 */
export function wikiLinkDefaultDisplay(target: string): string {
  const [docPart, ...anchorParts] = target.split('#')
  const baseName = docPart.replace(/\\/g, '/').split('/').pop() || docPart
  const ext = baseName.match(/\.[^.]+$/)?.[0]?.toLowerCase()
  const docDisplay = ext && MARKDOWN_EXTENSIONS.has(ext)
    ? baseName.slice(0, baseName.length - ext.length)
    : baseName
  if (anchorParts.length > 0) {
    const anchor = anchorParts.join('#').trim().replace(/^\^/, '')
    if (anchor) {
      return docDisplay ? `${docDisplay} > ${anchor}` : anchor
    }
  }
  return docDisplay
}

/** 序列化双链：显示名与默认一致时省略别名，否则输出 [[target|display]]。 */
export function composeWikiLinkMarkdown(target: string, display: string): string {
  return display === wikiLinkDefaultDisplay(target) ? `[[${target}]]` : `[[${target}|${display}]]`
}

/**
 * 由工作区文件计算双链目标。
 * markdown 文档优先使用不带扩展名的文件名（Obsidian 风格，最短形态）；
 * 存在同名冲突或非 markdown 文件时回退为带扩展名的相对路径。
 */
export function computeWikiLinkTarget(
  file: WorkbenchFileNode,
  files: readonly WorkbenchFileNode[]
): string {
  const ext = (file.extension || '').toLowerCase()
  if (MARKDOWN_EXTENSIONS.has(ext)) {
    const stem = file.name.replace(/\.[^.]+$/, '')
    if (stem) {
      const conflicts = files.some(
        (other) =>
          other.path !== file.path &&
          MARKDOWN_EXTENSIONS.has((other.extension || '').toLowerCase()) &&
          other.name.toLowerCase().replace(/\.[^.]+$/, '') === stem.toLowerCase()
      )
      if (!conflicts) return stem
    }
  }
  return file.path
}

/** @ 菜单 / 快速打开的共享过滤逻辑：文件名前缀 > 文件名包含 > 路径包含。 */
export function filterWorkspaceFiles(
  allFiles: readonly WorkbenchFileNode[],
  query: string,
  limit = 80
): WorkbenchFileNode[] {
  const q = query.trim().toLowerCase()
  if (!q) return allFiles.slice(0, limit)
  const nameStarts: WorkbenchFileNode[] = []
  const nameContains: WorkbenchFileNode[] = []
  const pathContains: WorkbenchFileNode[] = []
  for (const file of allFiles) {
    const nameLower = file.name.toLowerCase()
    const pathLower = file.path.toLowerCase()
    if (nameLower.startsWith(q)) nameStarts.push(file)
    else if (nameLower.includes(q)) nameContains.push(file)
    else if (pathLower.includes(q)) pathContains.push(file)
  }
  return [...nameStarts, ...nameContains, ...pathContains].slice(0, limit)
}
