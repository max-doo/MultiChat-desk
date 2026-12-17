/**
 * Markdown 标题折叠插件。
 *
 * 语义：
 * - 折叠纯视图态，绝不改动文档内容——隐藏/折叠态经 PM decoration 通道投影
 *   （headingFoldPmPlugin：Decoration.node 落 blockContainer/.bn-block-outer，
 *   attr 口径 data-wb-folded-hidden/data-wb-heading-collapsed；
 *   禁止 setAttribute 路径——PM 重绘同帧换载体导致投影全灭，根因见 codeHighlight.ts 头注）；
 * - 标题行悬停三角按钮 + 折叠态标题末尾 ··· pill（rAF 合帧测量防 layout thrashing，
 *   悬停用 rAF 合帧 + 二分查找 + 直接切 DOM 属性避免重渲染）；
 * - 快捷键：Ctrl+Shift+[ 折叠当前 / Ctrl+Shift+] 展开 / Ctrl+Alt+[ 全折 / Ctrl+Alt+] 全展；
 * - 光标落入隐藏块自动展开祖先（选区监听）；查找命中折叠区自动展开
 *   （findProvider.registerCollapsedRevealHook 接线）；编辑未触及标题结构时跳过全量重建
 *   （(key,level) 结构签名判据——门面无 dirty 信息）；
 * - 折叠签名按文件记忆（切文件/外部重载恢复，workbench:markdown-imported 事件驱动）。
 *
 * 内核适配要点：
 * - 顶层块序列经 facade.topLevelBlocks()（title 层级含 level/textHint 直出）；
 * - key → DOM 经 consumers/domResolver（[data-id] 查询，fold 语义只作用顶层块，
 *   隐藏整个 blockContainer 子树）；
 * - 光标移出折叠区经 facade.setSelection（标题末尾 = textLength 处塌陷光标）。
 *
 * 挂接契约：
 * - 组件在编辑器树内挂载：`<MarkdownHeadingFoldInteractions anchorElem facade? adapter? />`；
 * - anchorElem 为滚动舞台容器（WorkbenchEditor stageRef 元素），缺省时仅无按钮/pill 浮层，
 *   折叠投影/快捷键/联动语义不受影响；
 * - 大纲折叠联动：把导出的 `markdownHeadingFoldAdapter`（或 props.adapter 自定义实例）
 *   传给 MinimalToc 的 foldAdapter prop。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useBlockNoteEditor, useEditorDOMElement } from '@blocknote/react'
import type { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownEditorFacade, type MarkdownEditorFacade } from '../api/editorFacade'
import { createBlockElementResolver } from '../consumers/domResolver'
import { useWorkbenchPaneStoreApi, useSurfaceActive } from '../../../../store/workbenchPaneContext'
import { useWorkbenchStore } from '../../../../store/workbenchStore'
import { registerCollapsedRevealHook } from './findProvider'
import { dispatchHeadingFoldProjection } from './headingFoldPmPlugin'
import { modShortcutLabel } from '../../../../utils/shortcutLabels'
import {
  caretNeedsMoveOut,
  collectHeadingFoldSignatures,
  computeHeadingFoldLayout,
  foldStructureSignature,
  matchHeadingFoldSignatures,
  pruneCollapsedKeys,
  readHeadingFolds,
  rememberHeadingFolds,
  resolveCaretFoldTarget,
  unfoldAncestorsOf,
  WORKBENCH_HEADING_FOLD_CHANGED_EVENT,
  type FoldBlockDescriptor,
  type HeadingFoldLayout
} from './headingFoldLogic'

// —————————————————————————————— 折叠适配器（MinimalToc 的 TocFoldAdapter 结构契约） ——————————————————————————————

/** 折叠态快照（与 consumers/MinimalToc 的 TocFoldSnapshot 结构一致） */
export interface HeadingFoldSnapshot {
  foldableCount: number
  collapsedCount: number
  collapsedKeys: ReadonlySet<string>
  hiddenKeys: ReadonlySet<string>
}

/** 大纲折叠适配口（结构满足 consumers/MinimalToc 的 TocFoldAdapter） */
export interface HeadingFoldAdapter {
  getSnapshot(): HeadingFoldSnapshot
  foldAll(): void
  unfoldAll(): void
  /** 跳转前展开该块的被折叠祖先 */
  revealBlock(key: string): void
  subscribe(listener: () => void): () => void
}

interface FoldController {
  getSnapshot(): HeadingFoldSnapshot
  foldAll(): void
  unfoldAll(): void
  revealBlock(key: string): void
}

const EMPTY_FOLD_SNAPSHOT: HeadingFoldSnapshot = {
  foldableCount: 0,
  collapsedCount: 0,
  collapsedKeys: new Set<string>(),
  hiddenKeys: new Set<string>()
}

/**
 * 创建折叠适配器。未挂载前安全惰性（getSnapshot 空、命令 no-op）；
 * 组件挂载后经内部通道接入，subscribe 听众随快照变化外发。
 */
export function createHeadingFoldAdapter(): HeadingFoldAdapter {
  let controller: FoldController | null = null
  const listeners = new Set<() => void>()
  const adapter: HeadingFoldAdapter & {
    __attach(ctrl: FoldController): void
    __detach(ctrl: FoldController): void
    __notify(): void
  } = {
    getSnapshot: () => controller?.getSnapshot() ?? EMPTY_FOLD_SNAPSHOT,
    foldAll: () => controller?.foldAll(),
    unfoldAll: () => controller?.unfoldAll(),
    revealBlock: (key) => controller?.revealBlock(key),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    __attach: (ctrl) => {
      controller = ctrl
    },
    __detach: (ctrl) => {
      if (controller === ctrl) controller = null
    },
    __notify: () => {
      for (const listener of listeners) listener()
    }
  }
  return adapter
}

export type HeadingFoldAdapterInternal = HeadingFoldAdapter & {
  __attach(ctrl: FoldController): void
  __detach(ctrl: FoldController): void
  __notify(): void
}

/** 模块级单例适配器：装配层零接线即可供 MinimalToc 消费（单编辑器假设） */
export const markdownHeadingFoldAdapter: HeadingFoldAdapterInternal =
  createHeadingFoldAdapter() as HeadingFoldAdapterInternal

// —————————————————————————————— 测量 ——————————————————————————————

interface HeadingButtonMetric {
  key: string
  left: number
  top: number
  rowTop: number
  rowBottom: number
  collapsed: boolean
  pillLeft: number | null
  pillTop: number | null
}

function measureHeadingEndCaret(
  el: HTMLElement,
  anchorRect: DOMRect,
  fallbackLineHeight: number
): { left: number; top: number } {
  const elRect = el.getBoundingClientRect()
  const doc = el.ownerDocument
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let lastText: Text | null = null
  let current = walker.nextNode()
  while (current) {
    if (current.nodeValue && current.nodeValue.length > 0) {
      lastText = current as Text
    }
    current = walker.nextNode()
  }

  if (lastText) {
    const range = doc.createRange()
    range.setStart(lastText, lastText.length)
    range.setEnd(lastText, lastText.length)
    const rects = range.getClientRects()
    const caretRect = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect()
    if (caretRect && (caretRect.height > 0 || caretRect.right > 0)) {
      const rawLeft = caretRect.right - anchorRect.left + 8
      const maxLeft = elRect.right - anchorRect.left - 24
      return {
        left: Math.min(rawLeft, Math.max(elRect.left - anchorRect.left, maxLeft)),
        top: caretRect.top - anchorRect.top + (caretRect.height - 18) / 2
      }
    }
  }

  return {
    left: elRect.left - anchorRect.left + 4,
    top: elRect.top - anchorRect.top + (fallbackLineHeight - 18) / 2
  }
}

function areButtonMetricsEqual(prev: HeadingButtonMetric[], next: HeadingButtonMetric[]): boolean {
  if (prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i]
    const b = next[i]
    if (
      a.key !== b.key ||
      a.collapsed !== b.collapsed ||
      Math.abs(a.left - b.left) > 0.5 ||
      Math.abs(a.top - b.top) > 0.5 ||
      Math.abs(a.rowTop - b.rowTop) > 0.5 ||
      Math.abs(a.rowBottom - b.rowBottom) > 0.5 ||
      (a.pillLeft === null) !== (b.pillLeft === null) ||
      (a.pillTop === null) !== (b.pillTop === null) ||
      (a.pillLeft !== null && b.pillLeft !== null && Math.abs(a.pillLeft - b.pillLeft) > 0.5) ||
      (a.pillTop !== null && b.pillTop !== null && Math.abs(a.pillTop - b.pillTop) > 0.5)
    ) {
      return false
    }
  }
  return true
}

// —————————————————————————————— 组件 ——————————————————————————————

export interface MarkdownHeadingFoldProps {
  /** 滚动舞台容器（按钮/pill 的 portal 锚与定位参照）；缺省/未就位时只无浮层 */
  anchorElem?: HTMLElement | null
  /** 门面实例；缺省组件内部创建（markdown 源取 store.activeFileContent） */
  facade?: MarkdownEditorFacade
  /** 折叠适配器实例；缺省用模块单例 markdownHeadingFoldAdapter */
  adapter?: HeadingFoldAdapterInternal
}

/** 顶层块序列 → 折叠输入描述符（非标题 level=null/text=''，与 $collectHeadingBlockDescriptors 同口径） */
function collectFoldBlocks(facade: MarkdownEditorFacade): FoldBlockDescriptor[] {
  return facade.topLevelBlocks().map((block) => {
    const isHeading = block.kind === 'heading' && typeof block.level === 'number' && block.level >= 1 && block.level <= 6
    return {
      key: block.key,
      level: isHeading ? (block.level ?? null) : null,
      text: isHeading ? block.textHint.trim() : ''
    }
  })
}

export function MarkdownHeadingFoldInteractions({
  anchorElem = null,
  facade: facadeProp,
  adapter = markdownHeadingFoldAdapter
}: MarkdownHeadingFoldProps): JSX.Element | null {
  const editor = useBlockNoteEditor() as unknown as BlockNoteEditor
  const editorDom = useEditorDOMElement(editor)
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const surfaceActiveRef = useRef(true)
  surfaceActiveRef.current = useSurfaceActive()

  const facade = useMemo<MarkdownEditorFacade>(() => {
    if (facadeProp) return facadeProp
    return createMarkdownEditorFacade(editor, {
      getMarkdownSource: () => useWorkbenchStore.getState().activeFileContent ?? ''
    })
  }, [editor, facadeProp])

  const resolver = useMemo(() => createBlockElementResolver(editor, facade), [editor, facade])
  useEffect(() => () => resolver.dispose(), [resolver])

  const [buttons, setButtons] = useState<HeadingButtonMetric[]>([])

  const collapsedKeysRef = useRef<Set<string>>(new Set())
  const blocksRef = useRef<FoldBlockDescriptor[]>([])
  const layoutRef = useRef<HeadingFoldLayout>({
    foldableKeys: new Set(),
    hiddenKeys: new Set(),
    ancestorsByKey: new Map(),
    sectionLastKeyByHeading: new Map()
  })
  const structureSigRef = useRef<string | null>(null)
  const prevHiddenSigRef = useRef('')
  const prevCollapsedSigRef = useRef('')
  const prevFoldableCountRef = useRef(-1)
  const lastFileKeyRef = useRef<string | null>(null)
  const restorePendingRef = useRef(false)
  const buttonsRef = useRef<HeadingButtonMetric[]>([])
  const buttonElemsRef = useRef<Map<string, HTMLButtonElement>>(new Map())
  const hoveredKeyRef = useRef<string | null>(null)
  const measureRafRef = useRef(0)
  const measureTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const snapshotRef = useRef<HeadingFoldSnapshot>(EMPTY_FOLD_SNAPSHOT)

  /** key → 顶层祖先 key（嵌套块向上解析；顶层块返回自身） */
  const topLevelKeyOf = useCallback(
    (key: string): string | null => {
      const all = facade.walkBlocks()
      const byKey = new Map(all.map((block) => [block.key, block]))
      let current = byKey.get(key)
      if (!current) return null
      let guard = 0
      while (current.parentKey !== null && guard < 64) {
        const parent = byKey.get(current.parentKey)
        if (!parent) break
        current = parent
        guard += 1
      }
      return current.key
    },
    [facade]
  )

  const measureButtons = useCallback(() => {
    if (!anchorElem) return
    const anchorRect = anchorElem.getBoundingClientRect()
    const blocks = blocksRef.current
    const layout = layoutRef.current
    const collapsedKeys = collapsedKeysRef.current
    const view = anchorElem.ownerDocument.defaultView ?? window
    const lineHeightByLevel = new Map<number, number>()

    const nextButtons: HeadingButtonMetric[] = []
    for (const block of blocks) {
      if (block.level === null) continue
      if (!layout.foldableKeys.has(block.key)) continue
      if (layout.hiddenKeys.has(block.key)) continue

      const el = resolver.resolveElement(block.key)
      if (!el) continue
      const rect = el.getBoundingClientRect()
      let lineHeight = lineHeightByLevel.get(block.level)
      if (lineHeight === undefined) {
        const cs = view.getComputedStyle(el)
        const parsedLh = parseFloat(cs.lineHeight)
        lineHeight = Number.isFinite(parsedLh) ? parsedLh : Math.min(rect.height, 36)
        lineHeightByLevel.set(block.level, lineHeight)
      }

      const isCollapsed = collapsedKeys.has(block.key)
      const pillPos = isCollapsed ? measureHeadingEndCaret(el, anchorRect, lineHeight) : null

      nextButtons.push({
        key: block.key,
        left: rect.left - anchorRect.left - 24,
        top: rect.top - anchorRect.top + (lineHeight - 20) / 2,
        rowTop: rect.top - anchorRect.top,
        rowBottom: rect.bottom - anchorRect.top,
        collapsed: isCollapsed,
        pillLeft: pillPos?.left ?? null,
        pillTop: pillPos?.top ?? null
      })
    }

    if (!areButtonMetricsEqual(buttonsRef.current, nextButtons)) {
      buttonsRef.current = nextButtons
      setButtons(nextButtons)
    }
  }, [anchorElem, resolver])

  const scheduleMeasureButtons = useCallback(() => {
    if (measureRafRef.current) return
    // rAF + setTimeout 双轨合帧：窗口失焦/后台时 rAF 停发会导致测量永不执行
    // （wc_accept fiber 实证 measureRafRef=569 永久闩锁，buttons 卡陈旧 key、
    // 点击被 foldableKeys 守卫静默吞掉）——timeout 500ms 保底，先到先跑、后者去重
    const run = (): void => {
      measureRafRef.current = 0
      measureTimeoutRef.current = null
      measureButtons()
    }
    measureTimeoutRef.current = setTimeout(run, 500)
    measureRafRef.current = requestAnimationFrame(() => {
      if (measureTimeoutRef.current) {
        clearTimeout(measureTimeoutRef.current)
      }
      run()
    })
  }, [measureButtons])

  const syncFoldStateAndDom = useCallback(
    (options?: { restoreFromMemory?: boolean; skipSelectionReveal?: boolean }) => {
      const storeState = wbStoreApi.getState()
      const fileKey = `${storeState.workspacePath ?? ''}${storeState.activeFilePath ?? ''}`
      // restore 状态机（T5 结构性死局根治，wc_accept wc-190/192 实证）：
      // fileKey 变化（文件切换/重开）只「置位」restorePending，不立即 restore——
      // 此刻新 editor 文档必为空（React 子先父后，mount sync 先于载入链
      // replaceDocumentBlocks），立即 restore 必落空，而内容就绪后的首个非空
      // docChange sync 又会以空 collapsedKeys 先行擦除记忆（restore 唯一窗口
      // 与擦除窗口的时序错位是结构性死局，imported 事件的 rAF 兜底永远迟到一帧，
      // 且窗口遮挡期 rAF 冻结导致事件不派发——wc-194 实证）。
      // 状态机语义：置位后，只有 blocks 就绪（长度 > 0）的 sync 才执行 restore 并清位；
      // 置位期间禁止 remember 写回——擦除永远不可能先于恢复。无论记忆是否为空都必须
      // 真正执行 restore（空记忆恢复出空集），否则残留上一文件的 collapsedKeys 泄漏到新文件。
      if (options?.restoreFromMemory || lastFileKeyRef.current !== fileKey) {
        restorePendingRef.current = true
      }
      lastFileKeyRef.current = fileKey

      const blocks = collectFoldBlocks(facade)
      // 占位符文档探测（T5 第三时序窗口根治，wc_accept wc-202 调用栈金证）：
      // useCreateBlockNote 以单空段落初始文档创建 editor，mount sync 比载入链
      // replaceDocumentBlocks 早约 3ms——blocks.length=1>0 的非空判据会把占位符
      // 误当「内容就绪」，restore 在无标题的占位符上 match 落空并消费掉唯一机会。
      // 就绪 = 有块且不是「单空段落占位符」。单空段落文档永远不可能有需要恢复的
      // 折叠（无标题则记忆必为空），误判无害；而真实内容（哪怕首块就是空段落，
      // 只要 length>1）不受影响。
      const tops = facade.topLevelBlocks()
      const isPlaceholderDoc =
        tops.length === 1 && tops[0].kind !== 'heading' && tops[0].textHint.trim() === ''
      const contentReady = blocks.length > 0 && !isPlaceholderDoc
      let didRestore = false
      if (restorePendingRef.current && contentReady) {
        const saved = readHeadingFolds(storeState.workspacePath, storeState.activeFilePath)
        collapsedKeysRef.current = matchHeadingFoldSignatures(blocks, saved)
        restorePendingRef.current = false
        didRestore = true
      }

      let layout = computeHeadingFoldLayout(blocks, collapsedKeysRef.current)
      if (pruneCollapsedKeys(collapsedKeysRef.current, layout.foldableKeys)) {
        layout = computeHeadingFoldLayout(blocks, collapsedKeysRef.current)
      }

      // 光标落隐藏块自动展开祖先（折叠操作刚落位时跳过——折叠刚完成时允许光标留在原位等移出逻辑处理）
      if (!options?.skipSelectionReveal && !didRestore) {
        const selection = facade.getSelection()
        if (selection && selection.empty) {
          const topKey = topLevelKeyOf(selection.anchor.blockKey)
          if (topKey && layout.hiddenKeys.has(topKey)) {
            if (unfoldAncestorsOf(topKey, layout, collapsedKeysRef.current)) {
              layout = computeHeadingFoldLayout(blocks, collapsedKeysRef.current)
            }
          }
        }
      }

      blocksRef.current = blocks
      layoutRef.current = layout
      structureSigRef.current = foldStructureSignature(blocks)

      // 记忆写回守卫：restore 未决期间（含空文档窗口与内容就绪但 restore 未执行的
      // 任何时刻）禁止写回——擦除永远不可能先于恢复（restorePending 状态机语义）。
      // 无 restore 需求时（同文件常规编辑）照常写回；手动全展的合法清空
      // （blocks 非空 + 空签名）不受守卫影响（T5c 语义保持）。
      if (blocks.length > 0 && !restorePendingRef.current) {
        rememberHeadingFolds(
          storeState.workspacePath,
          storeState.activeFilePath,
          collectHeadingFoldSignatures(blocks, collapsedKeysRef.current)
        )
      }

      // —— 投影分发（PM decoration 通道，替代已废除的 setAttribute 直写）——
      // hidden/collapsed 集合按 layout 语义全量计算（不再按 DOM 命中裁剪——投影与
      // 挂载时序解耦后，空文档/未挂载窗口的 sync 不再是投影丢失源）；
      // key → nativeId 映射取自 facade 顶层块遍历（fold 语义只作用顶层块）
      const nativeIdByKey = new Map<string, string>()
      for (const top of facade.topLevelBlocks()) {
        nativeIdByKey.set(top.key, top.nativeId)
      }
      const hiddenKeysList = blocks.filter((block) => layout.hiddenKeys.has(block.key)).map((block) => block.key)
      const collapsedKeysList = blocks
        .filter(
          (block) =>
            block.level !== null && layout.foldableKeys.has(block.key) && collapsedKeysRef.current.has(block.key)
        )
        .map((block) => block.key)
      const hiddenIds: string[] = []
      const collapsedIds: string[] = []
      for (const key of hiddenKeysList) {
        const id = nativeIdByKey.get(key)
        if (id) hiddenIds.push(id)
      }
      for (const key of collapsedKeysList) {
        const id = nativeIdByKey.get(key)
        if (id) collapsedIds.push(id)
      }
      dispatchHeadingFoldProjection(editor, { hiddenIds, collapsedIds })

      const nextHiddenSig = hiddenKeysList.join(',')
      const nextCollapsedSig = collapsedKeysList.join(',')
      const nextFoldableCount = layout.foldableKeys.size
      const visibilityChanged =
        nextHiddenSig !== prevHiddenSigRef.current ||
        nextCollapsedSig !== prevCollapsedSigRef.current ||
        nextFoldableCount !== prevFoldableCountRef.current

      prevHiddenSigRef.current = nextHiddenSig
      prevCollapsedSigRef.current = nextCollapsedSig
      prevFoldableCountRef.current = nextFoldableCount

      snapshotRef.current = {
        foldableCount: nextFoldableCount,
        collapsedCount: collapsedKeysList.length,
        collapsedKeys: new Set(collapsedKeysList),
        hiddenKeys: new Set(hiddenKeysList)
      }

      // 延迟到下一帧批量测量，避免 DOM 属性写入后同帧强制同步布局（Layout Thrashing）
      scheduleMeasureButtons()

      if (visibilityChanged) {
        window.dispatchEvent(new CustomEvent(WORKBENCH_HEADING_FOLD_CHANGED_EVENT))
        adapter.__notify()
      }
    },
    [adapter, editor, facade, scheduleMeasureButtons, topLevelKeyOf, wbStoreApi]
  )

  const moveCaretOutOfCollapsedSection = useCallback(
    (targetHeadingKey: string, isBecomingCollapsed: boolean) => {
      if (!isBecomingCollapsed) return
      const selection = facade.getSelection()
      if (!selection || !selection.empty) return
      const topKey = topLevelKeyOf(selection.anchor.blockKey)
      if (!topKey) return
      if (!caretNeedsMoveOut(topKey, targetHeadingKey, layoutRef.current)) return

      const heading = facade.walkBlocks().find((block) => block.key === targetHeadingKey)
      if (!heading) return
      const caret = { blockKey: targetHeadingKey, textOffset: heading.textLength }
      facade.setSelection({ anchor: caret, focus: caret })
    },
    [facade, topLevelKeyOf]
  )

  const toggleHeadingFold = useCallback(
    (headingKey: string) => {
      if (!layoutRef.current.foldableKeys.has(headingKey)) return
      const next = collapsedKeysRef.current
      const willCollapse = !next.has(headingKey)
      if (willCollapse) {
        next.add(headingKey)
      } else {
        next.delete(headingKey)
      }
      moveCaretOutOfCollapsedSection(headingKey, willCollapse)
      syncFoldStateAndDom({ skipSelectionReveal: willCollapse })
    },
    [moveCaretOutOfCollapsedSection, syncFoldStateAndDom]
  )

  const revealBlockByKey = useCallback(
    (blockKey: string): boolean => {
      const topKey = topLevelKeyOf(blockKey)
      if (!topKey) return false
      const changed = unfoldAncestorsOf(topKey, layoutRef.current, collapsedKeysRef.current)
      if (changed) {
        syncFoldStateAndDom({ skipSelectionReveal: true })
      }
      return changed
    },
    [syncFoldStateAndDom, topLevelKeyOf]
  )

  const foldAll = useCallback(() => {
    const foldable = layoutRef.current.foldableKeys
    if (foldable.size === 0) return
    for (const key of foldable) {
      collapsedKeysRef.current.add(key)
    }
    // 光标若在即将隐藏的块中，移到最外层可见祖先标题末尾（fold-all 语义）
    const selection = facade.getSelection()
    if (selection) {
      const topKey = topLevelKeyOf(selection.anchor.blockKey)
      if (topKey) {
        const ancestors = layoutRef.current.ancestorsByKey.get(topKey) ?? []
        if (ancestors.length > 0) {
          const targetKey = ancestors[0]
          const heading = facade.walkBlocks().find((block) => block.key === targetKey)
          if (heading) {
            const caret = { blockKey: targetKey, textOffset: heading.textLength }
            facade.setSelection({ anchor: caret, focus: caret })
          }
        }
      }
    }
    syncFoldStateAndDom({ skipSelectionReveal: true })
  }, [facade, syncFoldStateAndDom, topLevelKeyOf])

  const unfoldAll = useCallback(() => {
    if (collapsedKeysRef.current.size === 0) return
    collapsedKeysRef.current.clear()
    syncFoldStateAndDom({ skipSelectionReveal: true })
  }, [syncFoldStateAndDom])

  const resolveCaretHeadingKey = useCallback(
    (mode: 'fold' | 'unfold'): string | null => {
      const selection = facade.getSelection()
      if (!selection) return null
      const topKey = topLevelKeyOf(selection.anchor.blockKey)
      if (!topKey) return null
      return resolveCaretFoldTarget(topKey, layoutRef.current, collapsedKeysRef.current, mode)
    },
    [facade, topLevelKeyOf]
  )

  // —— 适配器接入（大纲折叠联动） ——
  useEffect(() => {
    const controller: FoldController = {
      getSnapshot: () => snapshotRef.current,
      foldAll,
      unfoldAll,
      revealBlock: (key) => {
        revealBlockByKey(key)
      }
    }
    adapter.__attach(controller)
    adapter.__notify()
    return () => {
      adapter.__detach(controller)
      adapter.__notify()
    }
  }, [adapter, foldAll, unfoldAll, revealBlockByKey])

  // —— 文档/选区监听：结构签名判据替代 dirty 元素检查 ——
  useEffect(() => {
    syncFoldStateAndDom({ restoreFromMemory: true, skipSelectionReveal: true })

    const checkCaretInHidden = (): boolean => {
      if (layoutRef.current.hiddenKeys.size === 0) return false
      const selection = facade.getSelection()
      if (!selection || !selection.empty) return false
      const topKey = topLevelKeyOf(selection.anchor.blockKey)
      return Boolean(topKey && layoutRef.current.hiddenKeys.has(topKey))
    }

    const unsubDoc = facade.onDocumentChange(() => {
      const blocks = collectFoldBlocks(facade)
      const nextSig = foldStructureSignature(blocks)
      const storeState = wbStoreApi.getState()
      const fileKey = `${storeState.workspacePath ?? ''}${storeState.activeFilePath ?? ''}`
      const fileChanged = lastFileKeyRef.current !== fileKey

      if (fileChanged || nextSig !== structureSigRef.current) {
        // 结构变化（增删块/标题级别变化/换文件）：全量重建
        syncFoldStateAndDom({
          restoreFromMemory: fileChanged,
          skipSelectionReveal: false
        })
        return
      }
      // 结构未变：正文普通编辑跳过全量重建；
      // 仅检查光标是否落入隐藏块（回车/合并/方向键进入等路径）
      if (checkCaretInHidden()) {
        syncFoldStateAndDom({ skipSelectionReveal: false })
      }
    })

    const unsubSel = facade.onSelectionChange(() => {
      if (checkCaretInHidden()) {
        syncFoldStateAndDom({ skipSelectionReveal: false })
      }
    })

    const unsubRevealHook = registerCollapsedRevealHook(editor, (mdStart, mdEnd) => {
      // 查找命中折叠区自动展开：md 区间 → 块覆盖区间交集 → 展开命中块的祖先
      const spans = facade.getBlockMarkdownSpans()
      if (!spans) return
      let changed = false
      for (const span of spans) {
        if (span.mdEnd <= mdStart || span.mdStart >= mdEnd) continue
        if (!layoutRef.current.hiddenKeys.has(span.key)) continue
        if (unfoldAncestorsOf(span.key, layoutRef.current, collapsedKeysRef.current)) {
          changed = true
        }
      }
      if (changed) {
        syncFoldStateAndDom({ skipSelectionReveal: true })
      }
    })

    const handleImported = (): void => {
      // 保活门控：markdown-imported 是窗口级广播，事件 detail 不含文件路由——
      // 隐藏视图响应折叠恢复纯属多余（其 DOM 测量全部为 0 且冻结态不会重载）
      if (!surfaceActiveRef.current) return
      syncFoldStateAndDom({ restoreFromMemory: true, skipSelectionReveal: true })
    }
    window.addEventListener('workbench:markdown-imported', handleImported)

    return () => {
      unsubDoc()
      unsubSel()
      unsubRevealHook()
      window.removeEventListener('workbench:markdown-imported', handleImported)
    }
  }, [editor, facade, syncFoldStateAndDom, topLevelKeyOf, wbStoreApi])

  // —— 测量刷新：容器尺寸变化/图片加载 ——
  useEffect(() => {
    if (!anchorElem) return
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleMeasureButtons) : null
    observer?.observe(anchorElem)
    const contentEl = anchorElem.querySelector('[contenteditable="true"]')
    if (contentEl) observer?.observe(contentEl)

    const onImageLoad = (): void => scheduleMeasureButtons()
    anchorElem.addEventListener('load', onImageLoad, true)

    return () => {
      observer?.disconnect()
      anchorElem.removeEventListener('load', onImageLoad, true)
      if (measureRafRef.current) {
        cancelAnimationFrame(measureRafRef.current)
        measureRafRef.current = 0
      }
      if (measureTimeoutRef.current) {
        clearTimeout(measureTimeoutRef.current)
        measureTimeoutRef.current = null
      }
    }
  }, [anchorElem, scheduleMeasureButtons])

  // —— 键盘快捷键：Ctrl+Shift+[ 折叠当前 / Ctrl+Shift+] 展开 / Ctrl+Alt+[ 全折 / Ctrl+Alt+] 全展 ——
  useEffect(() => {
    if (!editorDom) return
    const handleKeyDown = (e: KeyboardEvent): void => {
      const isBracketLeft = e.code === 'BracketLeft'
      const isBracketRight = e.code === 'BracketRight'
      if (!isBracketLeft && !isBracketRight) return

      const mod = e.ctrlKey || e.metaKey
      if (!mod) return

      if (e.altKey && !e.shiftKey) {
        e.preventDefault()
        if (isBracketLeft) {
          foldAll()
        } else {
          unfoldAll()
        }
        return
      }

      if (e.shiftKey && !e.altKey) {
        const key = resolveCaretHeadingKey(isBracketLeft ? 'fold' : 'unfold')
        if (key) {
          e.preventDefault()
          toggleHeadingFold(key)
        }
      }
    }
    editorDom.addEventListener('keydown', handleKeyDown)
    return () => editorDom.removeEventListener('keydown', handleKeyDown)
  }, [editorDom, foldAll, unfoldAll, resolveCaretHeadingKey, toggleHeadingFold])

  // —— 悬停整行标题或箭头时显示对应折叠三角形（rAF 合帧 + 二分查找 + 直接切 DOM 属性） ——
  const setHoveredHeadingDom = useCallback((nextKey: string | null) => {
    const prevKey = hoveredKeyRef.current
    if (prevKey === nextKey) return
    if (prevKey !== null) {
      buttonElemsRef.current.get(prevKey)?.removeAttribute('data-wb-fold-hovered')
    }
    hoveredKeyRef.current = nextKey
    if (nextKey !== null) {
      buttonElemsRef.current.get(nextKey)?.setAttribute('data-wb-fold-hovered', 'true')
    }
  }, [])

  useEffect(() => {
    if (!anchorElem) return
    let hoverRafId = 0
    let pendingClientY: number | null = null
    let pendingBtnKey: string | null = null

    const flushHover = (): void => {
      hoverRafId = 0
      if (pendingBtnKey !== null) {
        const key = pendingBtnKey
        pendingBtnKey = null
        pendingClientY = null
        setHoveredHeadingDom(key)
        return
      }
      if (pendingClientY === null) return
      const clientY = pendingClientY
      pendingClientY = null

      const list = buttonsRef.current
      if (list.length === 0) {
        setHoveredHeadingDom(null)
        return
      }

      const anchorTop = anchorElem.getBoundingClientRect().top
      const y = clientY - anchorTop
      let lo = 0
      let hi = list.length - 1
      let matched: string | null = null
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        const btn = list[mid]
        if (y < btn.rowTop - 2) {
          hi = mid - 1
        } else if (y > btn.rowBottom + 2) {
          lo = mid + 1
        } else {
          matched = btn.key
          break
        }
      }
      setHoveredHeadingDom(matched)
    }

    const handleMouseMove = (event: MouseEvent): void => {
      const targetBtn = (event.target as Element | null)?.closest?.('[data-wb-fold-btn="true"]') as HTMLElement | null
      if (targetBtn?.dataset.wbHeadingKey) {
        pendingBtnKey = targetBtn.dataset.wbHeadingKey
        pendingClientY = null
      } else {
        pendingBtnKey = null
        pendingClientY = event.clientY
      }
      if (!hoverRafId) {
        hoverRafId = requestAnimationFrame(flushHover)
      }
    }

    const handleMouseLeave = (): void => {
      if (hoverRafId) {
        cancelAnimationFrame(hoverRafId)
        hoverRafId = 0
      }
      pendingBtnKey = null
      pendingClientY = null
      setHoveredHeadingDom(null)
    }

    anchorElem.addEventListener('mousemove', handleMouseMove)
    anchorElem.addEventListener('mouseleave', handleMouseLeave)
    return () => {
      anchorElem.removeEventListener('mousemove', handleMouseMove)
      anchorElem.removeEventListener('mouseleave', handleMouseLeave)
      if (hoverRafId) {
        cancelAnimationFrame(hoverRafId)
        hoverRafId = 0
      }
    }
  }, [anchorElem, setHoveredHeadingDom])

  if (!anchorElem || buttons.length === 0) return null

  return createPortal(
    <>
      {buttons.map((btn) => {
        return (
          <div key={btn.key} className="contents">
            <button
              ref={(el) => {
                if (el) {
                  buttonElemsRef.current.set(btn.key, el)
                  if (hoveredKeyRef.current === btn.key) {
                    el.setAttribute('data-wb-fold-hovered', 'true')
                  } else {
                    el.removeAttribute('data-wb-fold-hovered')
                  }
                } else {
                  buttonElemsRef.current.delete(btn.key)
                }
              }}
              type="button"
              data-wb-fold-btn="true"
              data-wb-heading-key={btn.key}
              aria-label={btn.collapsed ? '展开标题内容' : '折叠标题内容'}
              aria-expanded={!btn.collapsed}
              title={btn.collapsed ? `展开标题内容 (${modShortcutLabel(']', { shift: true })})` : `折叠标题内容 (${modShortcutLabel('[', { shift: true })})`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                toggleHeadingFold(btn.key)
              }}
              style={{
                transform: `translate(${Math.round(btn.left)}px, ${Math.round(btn.top)}px)`
              }}
              className={`pointer-events-auto absolute left-0 top-0 z-10 w-5 h-5 flex items-center justify-center rounded text-black reader-dark:text-zinc-100 hover:bg-black/5 reader-dark:hover:bg-white/10 transition-[opacity,background-color] duration-150 ${
                btn.collapsed ? 'opacity-100' : 'opacity-0 hover:opacity-100'
              }`}
            >
              <svg
                viewBox="0 0 12 12"
                width="10"
                height="10"
                aria-hidden="true"
                className={`transition-transform duration-150 ${btn.collapsed ? 'rotate-0' : 'rotate-90'}`}
              >
                <path d="M4.2 2.4L8.8 6L4.2 9.6Z" fill="currentColor" />
              </svg>
            </button>
            {btn.collapsed && btn.pillLeft !== null && btn.pillTop !== null && (
              <button
                type="button"
                data-wb-fold-pill="true"
                aria-label="展开折叠内容"
                title="点击展开折叠内容"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  toggleHeadingFold(btn.key)
                }}
                style={{
                  transform: `translate(${Math.round(btn.pillLeft)}px, ${Math.round(btn.pillTop)}px)`
                }}
                className="wb-fold-pill pointer-events-auto absolute left-0 top-0 z-10 h-[18px] px-1.5 inline-flex items-center justify-center rounded text-caption font-medium tracking-wider leading-none transition-colors duration-150 select-none cursor-pointer"
              >
                ···
              </button>
            )}
          </div>
        )
      })}
    </>,
    anchorElem
  )
}
