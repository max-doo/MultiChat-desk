/**
 * 链接编辑的纯逻辑 / PM 事务层（无 React、无 DOM 依赖，headless 可测）。
 *
 * mcLink 是 styled inline 节点（非 mark），应用/编辑/移除链接必须重组行内结构：
 * - applyMcLinkToSelection：把选区逐 textblock 切片包进 mcLink 节点；
 *   塌陷选区插入「文本即地址」的新链接（bare=false，对齐 Lexical $createLinkNode 语义）。
 * - updateMcLinkAt：就地改 href（保留文本），等价原版 existingLink.setURL。
 * - unwrapMcLinkAt：拆除 mcLink 节点保留内容，等价原版移除链接。
 *
 * 位置/类型访问经最小结构化接口，避免依赖 prosemirror 包类型（与 harness 同一风格）。
 */

export interface PmNodeLike {
  type: { name: string }
  attrs: Record<string, unknown>
  nodeSize: number
  isTextblock: boolean
  isLeaf?: boolean
  content: PmFragmentLike
  textContent: string
  descendants?: (cb: (node: PmNodeLike, pos: number) => boolean | void) => void
}

export interface PmFragmentLike {
  size: number
  childCount?: number
  firstChild?: PmNodeLike | null
  forEach: (cb: (node: PmNodeLike, offset: number, index: number) => void) => void
}

export interface PmDocLike extends PmNodeLike {
  resolve: (pos: number) => PmResolvedPos
  nodesBetween: (from: number, to: number, cb: (node: PmNodeLike, pos: number) => boolean | void) => void
  nodeAt: (pos: number) => PmNodeLike | null
}

export interface PmResolvedPos {
  depth: number
  parent: PmNodeLike
  node: (depth?: number) => PmNodeLike
  start: (depth?: number) => number
  end: (depth?: number) => number
  before: (depth?: number) => number
  after: (depth?: number) => number
}

export interface PmTransactionLike {
  doc: PmDocLike
  replaceWith: (from: number, to: number, node: PmNodeLike) => PmTransactionLike
  insert: (pos: number, node: PmNodeLike) => PmTransactionLike
  setNodeMarkup: (pos: number, type: null | undefined, attrs: Record<string, unknown>) => PmTransactionLike
}

export interface PmSchemaLike {
  nodes: Record<string, {
    create: (attrs: Record<string, unknown> | null, content?: unknown) => PmNodeLike
  }>
  text: (text: string) => PmNodeLike
}

export interface PmStateLike {
  doc: PmDocLike
  selection: { from: number; to: number; empty: boolean }
  tr: PmTransactionLike
  schema: PmSchemaLike
}

export type PmDispatch = (tr: PmTransactionLike) => void

/** 在 [pos, pos+1] 范围内找包住该位置的 mcLink 节点与其起点 */
export function findMcLinkAt(doc: PmDocLike, pos: number): { node: PmNodeLike; pos: number } | null {
  let found: { node: PmNodeLike; pos: number } | null = null
  const from = Math.max(0, pos - 1)
  const to = Math.min(doc.content.size, pos + 1)
  doc.nodesBetween(from, to, (node, nodePos) => {
    if (node.type.name === 'mcLink' && pos >= nodePos && pos < nodePos + node.nodeSize) {
      found = { node, pos: nodePos }
      return false
    }
    return true
  })
  return found
}

/** 就地更新 mcLink 的 href；非 mcLink 位置返回 false */
export function updateMcLinkAt(state: PmStateLike, dispatch: PmDispatch, pos: number, href: string): boolean {
  const found = findMcLinkAt(state.doc, pos)
  if (!found) return false
  dispatch(state.tr.setNodeMarkup(found.pos, null, { ...found.node.attrs, href, bare: false }))
  return true
}

/** 拆除 mcLink 保留其内容（children 可能有嵌套原子/样式文本，原样放回） */
export function unwrapMcLinkAt(state: PmStateLike, dispatch: PmDispatch, pos: number): boolean {
  const found = findMcLinkAt(state.doc, pos)
  if (!found) return false
  const tr = state.tr
  const fragment = found.node.content as unknown as PmNodeLike
  dispatch(tr.replaceWith(found.pos, found.pos + found.node.nodeSize, fragment))
  return true
}

interface TextblockHit {
  pos: number
  node: PmNodeLike
}

/**
 * 切片 fragment → 最内层 inline 内容 fragment。
 * doc.cut 的产物带着 doc>blockGroup>blockContainer>内容节点 的单链包装（实证：
 * 对 inline 选区切片的 fragment.firstChild 是 blockGroup）。把整条包装 fragment
 * 塞给 mcLink.create 会把块结构套进 inline 节点形成结构性损坏——必须逐层下钻
 * 到叶子层，取真正的 inline 序列（文本/原子 inline）。
 */
function innermostInlineFragment(frag: PmFragmentLike): PmFragmentLike {
  let current = frag
  while (current.childCount === 1) {
    const child = current.firstChild
    if (!child || child.isLeaf === true) break
    current = child.content
  }
  return current
}

/**
 * 选区应用/替换链接。
 * - 光标已在 mcLink 内：只改 href（对齐原版 selection 落在链接内编辑的场景）。
 * - 非空选区：每个相交 textblock 的被选片段替换为 mcLink(frag)；自后向前处理保证位置不失效。
 * - 塌陷选区：插入文本为 URL 的新链接。
 */
export function applyMcLinkToSelection(state: PmStateLike, dispatch: PmDispatch, href: string): boolean {
  const { from, to, empty } = state.selection
  const doc = state.doc

  const existing = findMcLinkAt(doc, from)
  if (existing) {
    return updateMcLinkAt(state, dispatch, from, href)
  }

  const schema = state.schema
  const createLink = (content: unknown): PmNodeLike =>
    schema.nodes.mcLink.create({ href, title: undefined, bare: false }, content)

  if (empty) {
    const linkNode = createLink(schema.text(href) as never)
    dispatch(state.tr.insert(from, linkNode))
    return true
  }

  const hits: TextblockHit[] = []
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isTextblock) {
      hits.push({ pos, node })
      return false
    }
    return true
  })
  if (hits.length === 0) return false

  const tr = state.tr
  for (const hit of [...hits].reverse()) {
    const contentStart = hit.pos + 1
    const contentEnd = hit.pos + hit.node.nodeSize - 1
    const sliceFrom = Math.max(from, contentStart)
    const sliceTo = Math.min(to, contentEnd)
    if (sliceFrom >= sliceTo) continue
    const cut = (doc as unknown as { cut: (a: number, b: number) => PmNodeLike }).cut(sliceFrom, sliceTo)
    const frag = innermostInlineFragment((cut as unknown as { content: PmFragmentLike }).content)
    if (frag.size === 0) continue
    tr.replaceWith(sliceFrom, sliceTo, createLink(frag as never) as never)
  }
  dispatch(tr)
  return true
}

/** 移植 WorkbenchUrlInputPopover.normalizeLinkUrl（逐字语义） */
const ALLOWED_URL_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:'])
const PHONE_NUMBER_REGEX = /^\+?[0-9\s()-]{5,}$/

function formatUrlLoose(url: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url
  if (/^[/#.]/.test(url)) return url
  if (url.includes('@')) return `mailto:${url}`
  if (PHONE_NUMBER_REGEX.test(url)) return `tel:${url}`
  return `https://${url}`
}

/**
 * 归一用户输入的链接地址；非法返回 null。
 * normalizeWorkbenchLocalFileLink 由调用方注入，保持本文件无跨层依赖。
 */
export function normalizeLinkUrl(
  raw: string,
  normalizeLocalFileLink: (value: string) => string | null
): string | null {
  const value = raw.trim()
  if (!value) return null

  const compact = value.replace(/\p{Cc}/gu, '')
  const explicitScheme = compact.match(/^([a-z][a-z0-9+.-]*):/i)
  if (explicitScheme) {
    const scheme = `${explicitScheme[1].toLowerCase()}:`
    if (!ALLOWED_URL_SCHEMES.has(scheme)) return null
    if (scheme === 'http:' || scheme === 'https:') {
      try {
        if (!new URL(compact).hostname) return null
      } catch {
        return null
      }
    }
    return compact
  }

  const localFile = normalizeLocalFileLink(compact)
  if (localFile) return localFile
  if (/^[/#.]/.test(compact)) return compact
  const formatted = formatUrlLoose(compact)
  try {
    return new URL(formatted).hostname ? formatted : null
  } catch {
    return null
  }
}

/** 原版 isBareLinkDisplay 启发式：显示文本与地址归一后一致 */
export function isBareLinkDisplayText(displayText: string, href: string): boolean {
  if (!href || !displayText) return false
  const normalize = (value: string): string =>
    value
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/^www\./i, '')
      .replace(/\/+$/, '')
      .toLowerCase()
  return normalize(displayText) === normalize(href)
}
