/**
 * 标题折叠纯逻辑层（内核无关，headless 可测）—— w2_ser 第三阶段。
 *
 * 逐语义移植自 Lexical 版 `workbenchHeadingFold.ts`：
 * - 折叠纯视图态，绝不改动文档内容——隐藏靠 DOM 属性投影（FOLD_HIDDEN_ATTR），
 *   GitGutter/MinimalToc 已按此口径对接；
 * - CommonMark/Obsidian 层级规则：标题管辖其下级标题之前的全部顶层块；
 * - 折叠状态按「level + trimmed text + 同签名出现序」签名记忆（切文件/外部重载恢复），
 *   跨文件 LRU 上限 100；
 * - 块 key 为门面 binding key（重复 id 的 `#n` 后缀规则与 assemble 链同命名空间）。
 *
 * 与 Lexical 版的差异（内核裁定，非行为偏差）：
 * - NodeKey 泛化 string（门面 binding key）；
 * - Lexical 命令族（WORKBENCH_*_COMMAND）移除——交互侧直接调用适配器方法；
 * - `setEditorHeadingFoldSnapshot` WeakMap 快照移除——快照由适配器实例自持经 subscribe 外发。
 */

export const WORKBENCH_HEADING_FOLD_CHANGED_EVENT = 'workbench:heading-fold-changed'

export const FOLD_HIDDEN_ATTR = 'data-wb-folded-hidden'
export const FOLD_HIDDEN_CLASS = 'wb-folded-hidden'
export const HEADING_COLLAPSED_ATTR = 'data-wb-heading-collapsed'
export const HEADING_COLLAPSED_CLASS = 'wb-heading-collapsed'

export interface FoldBlockDescriptor {
  key: string
  /** 标题层级 1-6；非标题块为 null */
  level: number | null
  /** 标题 trimmed 文本；非标题块为空串 */
  text: string
}

export interface HeadingFoldLayout {
  foldableKeys: Set<string>
  hiddenKeys: Set<string>
  ancestorsByKey: Map<string, string[]>
  sectionLastKeyByHeading: Map<string, string>
}

export interface HeadingFoldSignature {
  level: number
  text: string
  occurrence: number
}

// —————————————————————————————— 折叠布局计算 ——————————————————————————————

/**
 * 基于文档顶层块序列与当前折叠集合，按 CommonMark/Obsidian 层级规则计算：
 * - 哪些标题存在下属内容（可折叠）
 * - 哪些块被至少一个祖先折叠标题隐藏
 * - 每个块对应的祖先标题链（用于展开定位）
 * - 每个标题管辖小节的末尾块 key（用于拖拽折叠小节）
 */
export function computeHeadingFoldLayout(
  blocks: ReadonlyArray<FoldBlockDescriptor>,
  collapsedKeys: ReadonlySet<string>
): HeadingFoldLayout {
  const foldableKeys = new Set<string>()
  const hiddenKeys = new Set<string>()
  const ancestorsByKey = new Map<string, string[]>()
  const sectionLastKeyByHeading = new Map<string, string>()

  const stack: Array<{ key: string; level: number }> = []

  for (const block of blocks) {
    if (block.level !== null) {
      while (stack.length > 0 && stack[stack.length - 1].level >= block.level) {
        stack.pop()
      }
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
    if (block.level !== null) {
      stack.push({ key: block.key, level: block.level })
    }
  }

  return { foldableKeys, hiddenKeys, ancestorsByKey, sectionLastKeyByHeading }
}

// —————————————————————————————— 签名记忆 ——————————————————————————————

const MAX_REMEMBERED_FILES = 100
const foldMemory = new Map<string, HeadingFoldSignature[]>()

function makeMemoryKey(workspacePath: string | null | undefined, filePath: string | null | undefined): string | null {
  if (!filePath) return null
  return `${workspacePath ?? ''}${filePath}`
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

/** 提取折叠标题的稳定签名（level + trimmed text + 同签名出现序），用于切文件/切源码恢复 */
export function collectHeadingFoldSignatures(
  blocks: ReadonlyArray<FoldBlockDescriptor>,
  collapsedKeys: ReadonlySet<string>
): HeadingFoldSignature[] {
  const seen = new Map<string, number>()
  const result: HeadingFoldSignature[] = []
  for (const block of blocks) {
    if (block.level === null) continue
    const sigKey = `${block.level}${block.text}`
    const occurrence = seen.get(sigKey) ?? 0
    seen.set(sigKey, occurrence + 1)
    if (collapsedKeys.has(block.key)) {
      result.push({ level: block.level, text: block.text, occurrence })
    }
  }
  return result
}

/** 将保存的标题签名匹配回当前文档的块 key 集合 */
export function matchHeadingFoldSignatures(
  blocks: ReadonlyArray<FoldBlockDescriptor>,
  signatures: ReadonlyArray<HeadingFoldSignature>
): Set<string> {
  if (signatures.length === 0) return new Set()
  const wanted = new Set(signatures.map((s) => `${s.level}${s.text}${s.occurrence}`))
  const seen = new Map<string, number>()
  const matched = new Set<string>()
  for (const block of blocks) {
    if (block.level === null) continue
    const sigKey = `${block.level}${block.text}`
    const occurrence = seen.get(sigKey) ?? 0
    seen.set(sigKey, occurrence + 1)
    if (wanted.has(`${sigKey}${occurrence}`)) {
      matched.add(block.key)
    }
  }
  return matched
}

// —————————————————————————————— 结构签名（重建跳过判据） ——————————————————————————————

/**
 * 顶层块的 (key,level) 结构签名。门面 onDocumentChange 无 dirty 信息，
 * 编辑未触及标题/未增删顶层块时签名不变——交互侧据此跳过全量重建
 * （对齐原版「编辑未触及标题时跳过全量重建」的性能语义；标题内文本编辑
 * 不改变层级结构，仅影响记忆签名与按钮位置，两者均不依赖全量重建）。
 */
export function foldStructureSignature(blocks: ReadonlyArray<FoldBlockDescriptor>): string {
  return blocks.map((block) => `${block.key}${block.level === null ? '' : block.level}`).join(',')
}

// —————————————————————————————— DOM 判定助手 ——————————————————————————————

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

// —————————————————————————————— 光标/折叠决策纯逻辑 ——————————————————————————————

/**
 * 快捷键折叠目标解析（对齐原版 resolveCaretHeadingKey 逐条语义）：
 * - mode 'fold'：光标块自身可折叠且未折叠 → 选它；否则向上找最近的未折叠祖先标题；
 * - mode 'unfold'：光标块自身已折叠 → 选它；否则向上找最近的已折叠祖先标题。
 */
export function resolveCaretFoldTarget(
  blockKey: string,
  layout: HeadingFoldLayout,
  collapsedKeys: ReadonlySet<string>,
  mode: 'fold' | 'unfold'
): string | null {
  const ancestors = layout.ancestorsByKey.get(blockKey) ?? []
  const isSelfFoldable = layout.foldableKeys.has(blockKey)
  const isSelfCollapsed = collapsedKeys.has(blockKey)

  if (mode === 'fold') {
    if (isSelfFoldable && !isSelfCollapsed) return blockKey
    for (let i = ancestors.length - 1; i >= 0; i--) {
      if (!collapsedKeys.has(ancestors[i])) return ancestors[i]
    }
    return null
  }
  if (isSelfFoldable && isSelfCollapsed) return blockKey
  for (let i = ancestors.length - 1; i >= 0; i--) {
    if (collapsedKeys.has(ancestors[i])) return ancestors[i]
  }
  return null
}

/**
 * 折叠标题时是否要把光标移出：光标所在块的祖先链含目标标题 → true。
 * （原版 moveCaretOutOfCollapsedSection 的判定部分。）
 */
export function caretNeedsMoveOut(
  blockKey: string,
  targetHeadingKey: string,
  layout: HeadingFoldLayout
): boolean {
  const ancestors = layout.ancestorsByKey.get(blockKey) ?? []
  return ancestors.includes(targetHeadingKey)
}

/** 展开一个块的所有已折叠祖先（光标落入隐藏区/revealNode 共用）；返回是否有变化 */
export function unfoldAncestorsOf(
  blockKey: string,
  layout: HeadingFoldLayout,
  collapsedKeys: Set<string>
): boolean {
  const ancestors = layout.ancestorsByKey.get(blockKey) ?? []
  let changed = false
  for (const key of ancestors) {
    if (collapsedKeys.delete(key)) {
      changed = true
    }
  }
  return changed
}

/** 折叠后不再可折叠的 key 剪除（文档结构变化后调用）；返回是否有变化 */
export function pruneCollapsedKeys(collapsedKeys: Set<string>, foldableKeys: ReadonlySet<string>): boolean {
  let changed = false
  for (const key of Array.from(collapsedKeys)) {
    if (!foldableKeys.has(key)) {
      collapsedKeys.delete(key)
      changed = true
    }
  }
  return changed
}
