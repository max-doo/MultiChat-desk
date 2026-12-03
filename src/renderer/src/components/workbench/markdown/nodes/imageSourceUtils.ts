/**
 * 图片源解析纯逻辑（渲染所需的三个纯函数）。
 * 灯箱视口操控、右键「移动到」目录收集与同级图片遍历属交互层（imageInteractions）。
 */

export type ImageSourceKind = 'remote' | 'data' | 'local'

export function classifyImageSource(src: string): ImageSourceKind {
  if (/^https?:\/\//i.test(src)) return 'remote'
  if (src.startsWith('data:')) return 'data'
  return 'local'
}

/** 把相对当前 Markdown 文档目录的引用路径解析为工作区根相对路径。 */
export function resolveDocRelativePath(activeFilePath: string | null, relPath: string): string {
  if (!relPath) return relPath
  if (/^([a-zA-Z]:[\\/]|\/|https?:|data:)/i.test(relPath)) return relPath
  const docDir =
    activeFilePath && activeFilePath.includes('/')
      ? activeFilePath.slice(0, activeFilePath.lastIndexOf('/'))
      : ''
  const docSegs = docDir ? docDir.split('/') : []
  const relSegs = relPath.split('/')
  const out: string[] = [...docSegs]
  for (const seg of relSegs) {
    if (!seg || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return out.join('/')
}

/**
 * 把文件树节点的工作区根相对路径换算为相对当前文档目录的引用路径
 * （resolveDocRelativePath 的逆运算；文件树拖拽图片原地引用用）。
 * 工作区路径本身可能是 `../` 越界形态（不会发生，工作区内的文件），
 * 文档在工作区根（无目录段）时直接返回工作区路径。
 */
export function workspacePathToDocRelative(activeFilePath: string | null, workspacePath: string): string {
  if (!workspacePath) return workspacePath
  const docDir =
    activeFilePath && activeFilePath.includes('/')
      ? activeFilePath.slice(0, activeFilePath.lastIndexOf('/'))
      : ''
  const docSegs = docDir ? docDir.split('/') : []
  const wsSegs = workspacePath.split('/')
  let common = 0
  while (common < docSegs.length && common < wsSegs.length && docSegs[common] === wsSegs[common]) {
    common++
  }
  const ups = docSegs.length - common
  const rest = wsSegs.slice(common)
  return [...Array<string>(ups).fill('..'), ...rest].join('/')
}

export interface ResolvedImageSource {
  url: string | null
  kind: ImageSourceKind
  resolvedPath: string | null
  error: boolean
}

export async function resolveWorkbenchImageSource(
  workspacePath: string | null,
  activeFilePath: string | null,
  src: string
): Promise<ResolvedImageSource> {
  if (!src) {
    return { url: null, kind: 'local', resolvedPath: null, error: true }
  }
  const kind = classifyImageSource(src)
  if (kind === 'remote' || kind === 'data') {
    return { url: src, kind, resolvedPath: null, error: false }
  }
  const resolvedPath = resolveDocRelativePath(activeFilePath, src)
  if (!workspacePath) {
    return { url: null, kind: 'local', resolvedPath, error: false }
  }
  try {
    const res = await window.api.workbench.readFile(workspacePath, resolvedPath)
    const url = res.success ? res.data?.fileUrl || res.data?.dataUrl || null : null
    return {
      url,
      kind: 'local',
      resolvedPath,
      error: !url
    }
  } catch {
    return { url: null, kind: 'local', resolvedPath, error: true }
  }
}
