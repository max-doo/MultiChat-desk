/**
 * 链接编辑的纯逻辑 / PM 事务层（无 React、无 DOM 依赖，headless 可测）。
 *
 * mcLink 是 styled inline 节点（非 mark），应用/编辑/移除链接必须重组行内结构：
 * - applyMcLinkToSelection：把选区逐 textblock 切片包进 mcLink 节点；
 *   塌陷选区插入「文本即地址」的新链接（bare=false）。
 * - updateMcLinkAt：就地改 href（保留文本）。
 * - unwrapMcLinkAt：拆除 mcLink 节点保留内容。
 *
 * 位置/类型访问经最小结构化接口，避免依赖 prosemirror 包类型（与 harness 同一风格）。
 */

import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { serializeIrInline } from '../core/irSerialize'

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
  parentOffset: number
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
  delete: (from: number, to: number) => PmTransactionLike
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

export type LinkBoundaryEscapeAction =
  | { kind: 'move'; pos: number }
  | { kind: 'deleteRange'; from: number; to: number }

/**
 * 链接边界按键逃逸判定（Enter / Backspace / Delete）：
 * - Enter：首/尾边界把选区移到链接外，交由 BlockNote 块拆分快捷键完成分块；
 * - Backspace：空链接整体删除；首边界若紧邻 `lineBreak` 原子则删掉换行，否则移到链接前
 *   让 BlockNote 合并上一块（绕开 BlockNote inline 快捷键对 parentOffset===0 的吞键）；
 * - Delete：空链接整体删除；尾边界若紧邻 `lineBreak` 原子则删掉换行，否则移到链接后
 *   让 BlockNote 合并下一块。
 */
export function linkBoundaryEscapeAction(
  doc: PmDocLike,
  pos: number,
  key: 'Enter' | 'Backspace' | 'Delete'
): LinkBoundaryEscapeAction | null {
  try {
    const $pos = doc.resolve(pos)
    if ($pos.depth < 1 || $pos.parent.type.name !== 'mcLink') return null
    const before = $pos.before($pos.depth)
    const after = $pos.after($pos.depth)
    const size = $pos.parent.content.size
    if (key === 'Enter') {
      if ($pos.parentOffset === 0) return { kind: 'move', pos: before }
      if ($pos.parentOffset === size) return { kind: 'move', pos: after }
      return null
    }
    if (key === 'Backspace') {
      if (size === 0) return { kind: 'deleteRange', from: before, to: after }
      if ($pos.parentOffset === 0) {
        const $before = doc.resolve(before) as PmResolvedPos & { nodeBefore?: PmNodeLike | null }
        if ($before.nodeBefore?.type.name === 'lineBreak') {
          return { kind: 'deleteRange', from: before - $before.nodeBefore.nodeSize, to: before }
        }
        return { kind: 'move', pos: before }
      }
      return null
    }
    if (key === 'Delete') {
      if (size === 0) return { kind: 'deleteRange', from: before, to: after }
      if ($pos.parentOffset === size) {
        const $after = doc.resolve(after) as PmResolvedPos & { nodeAfter?: PmNodeLike | null }
        if ($after.nodeAfter?.type.name === 'lineBreak') {
          return { kind: 'deleteRange', from: after, to: after + $after.nodeAfter.nodeSize }
        }
        return { kind: 'move', pos: after }
      }
      return null
    }
    return null
  } catch {
    return null
  }
}

/**
 * Enter 分块位置：光标在 mcLink 的**首/尾边界**时返回块拆分位置，否则 null。
 *
 * Tiptap 的 splitBlock 只处理 `$from.parent.isBlock`；光标在 mcLink 内部时
 * 父节点是 inline，命令直接 bail——表现就是链接后面要按两次 Enter 才换行。
 * 首尾边界把选区移到链接外再拆分，块级语义与普通文本一致。
 */
export function linkSplitPosAtSelection(doc: PmDocLike, pos: number): number | null {
  const action = linkBoundaryEscapeAction(doc, pos, 'Enter')
  return action?.kind === 'move' ? action.pos : null
}

export interface LinkCopyPayload {
  /** 标准 markdown `[text](url)`（含标题转义） */
  markdown: string
  href: string
  title?: string
  text: string
}

/**
 * 复制兜底：选区完全落在单个 mcLink 内时，用链接节点重建 markdown 载荷。
 *
 * BlockNote 对「链接内部部分文本」选区导出的 text/html 会丢掉 href，
 * text/plain 也只剩显示文字——复制链接文字后粘贴，链接即消失。
 * 返回 null 表示选区不在链接内/跨越链接边界/文本为空，调用方保留默认剪贴板内容。
 */
export function linkCopyPayloadForSelection(
  doc: PmDocLike,
  from: number,
  to: number
): LinkCopyPayload | null {
  if (from === to) return null
  const link = findMcLinkAt(doc, from)
  if (!link) return null
  if (to > link.pos + link.node.nodeSize) return null
  const href = typeof link.node.attrs.href === 'string' ? link.node.attrs.href : ''
  if (!href) return null
  const docText = doc as unknown as { textBetween: (from: number, to: number) => string }
  let text: string
  try {
    text = docText.textBetween(
      Math.max(from, link.pos + 1),
      Math.min(to, link.pos + link.node.nodeSize - 1)
    )
  } catch {
    return null
  }
  if (!text) return null
  const title = typeof link.node.attrs.title === 'string' ? link.node.attrs.title : undefined
  const bare = link.node.attrs.bare === true && isBareLinkDisplayText(text, href) ? true : undefined
  const markdown = serializeIrInline([
    { kind: 'link', text: [{ kind: 'text', text, marks: [] }], url: href, title, ...(bare ? { bare } : {}) }
  ])
  return { markdown, href, title, text }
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
 * - 光标已在 mcLink 内：只改 href。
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

/** 裸链启发式：显示文本与地址归一后一致 */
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

const mcLinkGuardPluginKey = new PluginKey('mcLinkGuard')

/**
 * 结构守卫：禁止任何路径在 `mcLink` 内部嵌套 `mcLink`（如拖放或富文本粘贴）。
 * 文档变更时自动把内层 `mcLink` 拆壳，保留其文本内容。
 */
export const markdownLinkGuardExtension = Extension.create({
  name: 'mcLinkGuard',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: mcLinkGuardPluginKey,
        appendTransaction(transactions, _oldState, newState) {
          if (!transactions.some((tr) => tr.docChanged)) return undefined
          const nested: Array<{ from: number; to: number; content: unknown }> = []
          newState.doc.descendants((node, pos) => {
            if (node.type.name !== 'mcLink') return true
            node.descendants((child, relPos) => {
              if (child.type.name === 'mcLink') {
                const from = pos + 1 + relPos
                nested.push({ from, to: from + child.nodeSize, content: child.content })
                return false
              }
              return true
            })
            return false
          })
          if (nested.length === 0) return undefined
          const tr = newState.tr
          for (const item of [...nested].reverse()) {
            tr.replaceWith(item.from, item.to, item.content as never)
          }
          return tr
        }
      })
    ]
  }
})
