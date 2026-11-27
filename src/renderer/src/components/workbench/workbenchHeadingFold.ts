import {
  $getRoot,
  $isElementNode,
  createCommand,
  type LexicalCommand,
  type LexicalEditor,
  type LexicalNode,
  type NodeKey
} from 'lexical'
import { $isHeadingNode } from '@lexical/rich-text'

export const WORKBENCH_TOGGLE_HEADING_FOLD_COMMAND: LexicalCommand<NodeKey | undefined> =
  createCommand('workbench:toggle-heading-fold')

export const WORKBENCH_FOLD_ALL_HEADINGS_COMMAND: LexicalCommand<void> = createCommand(
  'workbench:fold-all-headings'
)

export const WORKBENCH_UNFOLD_ALL_HEADINGS_COMMAND: LexicalCommand<void> = createCommand(
  'workbench:unfold-all-headings'
)

export const WORKBENCH_REVEAL_NODE_COMMAND: LexicalCommand<NodeKey> = createCommand(
  'workbench:reveal-node'
)

export const WORKBENCH_HEADING_FOLD_CHANGED_EVENT = 'workbench:heading-fold-changed'

export const FOLD_HIDDEN_ATTR = 'data-wb-folded-hidden'
export const FOLD_HIDDEN_CLASS = 'wb-folded-hidden'
export const HEADING_COLLAPSED_ATTR = 'data-wb-heading-collapsed'
export const HEADING_COLLAPSED_CLASS = 'wb-heading-collapsed'

export interface HeadingBlockDescriptor {
  key: NodeKey
  level: number | null
  text: string
}

export interface HeadingFoldLayout {
  foldableKeys: Set<NodeKey>
  hiddenKeys: Set<NodeKey>
  ancestorsByKey: Map<NodeKey, NodeKey[]>
  sectionLastKeyByHeading: Map<NodeKey, NodeKey>
}

export interface HeadingFoldSignature {
  level: number
  text: string
  occurrence: number
}

const MAX_REMEMBERED_FILES = 100
const foldMemory = new Map<string, HeadingFoldSignature[]>()

function makeMemoryKey(workspacePath: string | null | undefined, filePath: string | null | undefined): string | null {
  if (!filePath) return null
  return `${workspacePath ?? ''}\0${filePath}`
}

export function rememberHeadingFolds(
  workspacePath: string | null | undefined,
  filePath: string | null | undefined,
  signatures: HeadingFoldSignature[]
): void {
  const key = makeMemoryKey(workspacePath, filePath)
  if (!key) return
  if (foldMemory.has(key)) {
    foldMemory.delete(key)
  }
  if (signatures.length === 0) {
    return
  }
  if (foldMemory.size >= MAX_REMEMBERED_FILES) {
    const oldestKey = foldMemory.keys().next().value
    if (oldestKey !== undefined) {
      foldMemory.delete(oldestKey)
    }
  }
  foldMemory.set(key, signatures)
}

export function readHeadingFolds(
  workspacePath: string | null | undefined,
  filePath: string | null | undefined
): HeadingFoldSignature[] {
  const key = makeMemoryKey(workspacePath, filePath)
  if (!key) return []
  return foldMemory.get(key) ?? []
}

export function clearRememberedHeadingFolds(
  workspacePath: string | null | undefined,
  filePath: string | null | undefined
): void {
  const key = makeMemoryKey(workspacePath, filePath)
  if (key) foldMemory.delete(key)
}

/** 读取标题层级（1-6）；非标题节点返回 null（兼容 Vite HMR 下的节点类型字符串） */
export function getHeadingLevel(node: LexicalNode | null | undefined): number | null {
  if (!node) return null
  if ($isHeadingNode(node)) {
    const parsed = parseInt(node.getTag().slice(1), 10)
    return parsed >= 1 && parsed <= 6 ? parsed : null
  }
  if (node.getType() === 'heading') {
    const maybeGetTag = (node as { getTag?: () => string }).getTag
    if (typeof maybeGetTag === 'function') {
      const parsed = parseInt(maybeGetTag.call(node).slice(1), 10)
      return parsed >= 1 && parsed <= 6 ? parsed : null
    }
  }
  return null
}

/** 收集根节点的顶层块描述符 */
export function $collectHeadingBlockDescriptors(): HeadingBlockDescriptor[] {
  const root = $getRoot()
  return root.getChildren().map((child) => {
    const level = getHeadingLevel(child)
    return {
      key: child.getKey(),
      level,
      text: level !== null ? child.getTextContent().trim() : ''
    }
  })
}

/**
 * 基于文档顶层块序列与当前折叠集合，按 CommonMark/Obsidian 层级规则计算：
 * - 哪些标题存在下属内容（可折叠）
 * - 哪些块被至少一个祖先折叠标题隐藏
 * - 每个块对应的祖先标题链（用于展开定位）
 * - 每个标题管辖小节的末尾块 key（用于拖拽折叠小节）
 */
export function computeHeadingFoldLayout(
  blocks: ReadonlyArray<HeadingBlockDescriptor>,
  collapsedKeys: ReadonlySet<NodeKey>
): HeadingFoldLayout {
  const foldableKeys = new Set<NodeKey>()
  const hiddenKeys = new Set<NodeKey>()
  const ancestorsByKey = new Map<NodeKey, NodeKey[]>()
  const sectionLastKeyByHeading = new Map<NodeKey, NodeKey>()

  const stack: Array<{ key: NodeKey; level: number }> = []

  for (const block of blocks) {
    if (block.level !== null) {
      while (stack.length > 0 && stack[stack.length - 1].level >= block.level) {
        stack.pop()
      }
      const ancestors = stack.map((item) => item.key)
      ancestorsByKey.set(block.key, ancestors)
      if (ancestors.some((key) => collapsedKeys.has(key))) {
        hiddenKeys.add(block.key)
      }
      for (const ancestorKey of ancestors) {
        foldableKeys.add(ancestorKey)
        sectionLastKeyByHeading.set(ancestorKey, block.key)
      }
      stack.push({ key: block.key, level: block.level })
    } else {
      const ancestors = stack.map((item) => item.key)
      ancestorsByKey.set(block.key, ancestors)
      if (ancestors.some((key) => collapsedKeys.has(key))) {
        hiddenKeys.add(block.key)
      }
      for (const ancestorKey of ancestors) {
        foldableKeys.add(ancestorKey)
        sectionLastKeyByHeading.set(ancestorKey, block.key)
      }
    }
  }

  return { foldableKeys, hiddenKeys, ancestorsByKey, sectionLastKeyByHeading }
}

/** 提取折叠标题的稳定签名（level + trimmed text + 同签名出现序），用于切文件/切源码恢复 */
export function collectHeadingFoldSignatures(
  blocks: ReadonlyArray<HeadingBlockDescriptor>,
  collapsedKeys: ReadonlySet<NodeKey>
): HeadingFoldSignature[] {
  const seen = new Map<string, number>()
  const result: HeadingFoldSignature[] = []
  for (const block of blocks) {
    if (block.level === null) continue
    const sigKey = `${block.level}\0${block.text}`
    const occurrence = seen.get(sigKey) ?? 0
    seen.set(sigKey, occurrence + 1)
    if (collapsedKeys.has(block.key)) {
      result.push({ level: block.level, text: block.text, occurrence })
    }
  }
  return result
}

/** 将保存的标题签名匹配回当前 Lexical 文档的 NodeKey 集合 */
export function matchHeadingFoldSignatures(
  blocks: ReadonlyArray<HeadingBlockDescriptor>,
  signatures: ReadonlyArray<HeadingFoldSignature>
): Set<NodeKey> {
  if (signatures.length === 0) return new Set()
  const wanted = new Set(signatures.map((s) => `${s.level}\0${s.text}\0${s.occurrence}`))
  const seen = new Map<string, number>()
  const matched = new Set<NodeKey>()
  for (const block of blocks) {
    if (block.level === null) continue
    const sigKey = `${block.level}\0${block.text}`
    const occurrence = seen.get(sigKey) ?? 0
    seen.set(sigKey, occurrence + 1)
    if (wanted.has(`${sigKey}\0${occurrence}`)) {
      matched.add(block.key)
    }
  }
  return matched
}

/** 查找某个 Lexical 节点所属的顶层块节点 */
export function $findTopLevelBlock(node: LexicalNode | null): LexicalNode | null {
  if (!node) return null
  const root = $getRoot()
  let current: LexicalNode | null = node
  while (current) {
    const parent = current.getParent()
    if (parent === root) return current
    current = parent
  }
  return null
}

/** 获取某个标题（仅当其存在折叠子内容时）包含标题自身在内的整个小节顶层节点 */
export function $getHeadingSectionNodes(headingNode: LexicalNode): LexicalNode[] {
  const level = getHeadingLevel(headingNode)
  if (level === null) return [headingNode]
  const out: LexicalNode[] = [headingNode]
  let cursor = headingNode.getNextSibling()
  while (cursor) {
    const cursorLevel = getHeadingLevel(cursor)
    if (cursorLevel !== null && cursorLevel <= level) break
    out.push(cursor)
    cursor = cursor.getNextSibling()
  }
  return out
}

/** 获取折叠标题管辖小节的最后一个节点（无子内容则返回自身） */
export function $getHeadingSectionLastNode(headingNode: LexicalNode): LexicalNode {
  const nodes = $getHeadingSectionNodes(headingNode)
  return nodes[nodes.length - 1] ?? headingNode
}

/** 判断 DOM 节点是否处于折叠隐藏区块内 */
export function isElementFoldHidden(element: HTMLElement | null): boolean {
  if (!element) return false
  if (element.dataset.wbFoldedHidden === 'true') return true
  return Boolean(element.closest(`[${FOLD_HIDDEN_ATTR}="true"]`))
}

/** 判断标题 DOM 元素当前是否处于折叠态 */
export function isHeadingElementCollapsed(element: HTMLElement | null): boolean {
  return Boolean(element && element.dataset.wbHeadingCollapsed === 'true')
}

export interface HeadingFoldSnapshot {
  foldableCount: number
  collapsedCount: number
  collapsedKeys: ReadonlySet<NodeKey>
  hiddenKeys: ReadonlySet<NodeKey>
}

const EMPTY_FOLD_SNAPSHOT: HeadingFoldSnapshot = {
  foldableCount: 0,
  collapsedCount: 0,
  collapsedKeys: new Set(),
  hiddenKeys: new Set()
}

const editorFoldSnapshots = new WeakMap<LexicalEditor, HeadingFoldSnapshot>()

export function setEditorHeadingFoldSnapshot(
  editor: LexicalEditor,
  snapshot: HeadingFoldSnapshot
): void {
  editorFoldSnapshots.set(editor, snapshot)
}

export function getEditorHeadingFoldSnapshot(editor: LexicalEditor): HeadingFoldSnapshot {
  return editorFoldSnapshots.get(editor) ?? EMPTY_FOLD_SNAPSHOT
}

export function dispatchHeadingFoldChanged(): void {
  window.dispatchEvent(new CustomEvent(WORKBENCH_HEADING_FOLD_CHANGED_EVENT))
}

/** 检查元素是否为普通元素节点（用于兜底非文本祖先） */
export function $findNearestElementNode(node: LexicalNode | null): LexicalNode | null {
  let current: LexicalNode | null = node
  while (current) {
    if ($isElementNode(current)) return current
    current = current.getParent()
  }
  return null
}
