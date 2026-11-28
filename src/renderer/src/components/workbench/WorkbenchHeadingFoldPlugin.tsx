import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import {
  $getNodeByKey,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  COMMAND_PRIORITY_EDITOR,
  COMMAND_PRIORITY_HIGH,
  type LexicalNode,
  type NodeKey,
  registerEventListener
} from 'lexical'
import { mergeRegister } from '@lexical/utils'
import {
  $collectHeadingBlockDescriptors,
  $findTopLevelBlock,
  collectHeadingFoldSignatures,
  computeHeadingFoldLayout,
  dispatchHeadingFoldChanged,
  FOLD_HIDDEN_ATTR,
  FOLD_HIDDEN_CLASS,
  getHeadingLevel,
  HEADING_COLLAPSED_ATTR,
  HEADING_COLLAPSED_CLASS,
  matchHeadingFoldSignatures,
  readHeadingFolds,
  rememberHeadingFolds,
  setEditorHeadingFoldSnapshot,
  WORKBENCH_FOLD_ALL_HEADINGS_COMMAND,
  WORKBENCH_REVEAL_NODE_COMMAND,
  WORKBENCH_TOGGLE_HEADING_FOLD_COMMAND,
  WORKBENCH_UNFOLD_ALL_HEADINGS_COMMAND,
  type HeadingBlockDescriptor,
  type HeadingFoldLayout
} from './workbenchHeadingFold'
import { useWorkbenchPaneStoreApi } from '../../store/workbenchPaneContext'

interface HeadingButtonMetric {
  key: NodeKey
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

function areButtonMetricsEqual(
  prev: HeadingButtonMetric[],
  next: HeadingButtonMetric[]
): boolean {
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

/**
 * Markdown 预览模式标题折叠插件：
 * - 在存在子内容的标题左侧渲染折叠三角形（展开态弱化提示/悬停高亮，折叠态常驻显示并在标题末尾显示 ···）
 * - 按 CommonMark 标题层级折叠下属区块，不修改 Lexical 文档树与 Markdown 源码
 * - 自动处理回车换行、光标落入隐藏区、查找/大纲/标注跳转时的自动展开
 */
export default function WorkbenchHeadingFoldPlugin({
  anchorElem
}: {
  anchorElem: HTMLElement | null
}): JSX.Element | null {
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const [editor] = useLexicalComposerContext()
  const [buttons, setButtons] = useState<HeadingButtonMetric[]>([])

  const collapsedKeysRef = useRef<Set<NodeKey>>(new Set())
  const blocksRef = useRef<HeadingBlockDescriptor[]>([])
  const layoutRef = useRef<HeadingFoldLayout>({
    foldableKeys: new Set(),
    hiddenKeys: new Set(),
    ancestorsByKey: new Map(),
    sectionLastKeyByHeading: new Map()
  })
  const prevHiddenSigRef = useRef('')
  const prevCollapsedSigRef = useRef('')
  const prevFoldableCountRef = useRef(-1)
  const lastFileKeyRef = useRef<string | null>(null)
  const buttonsRef = useRef<HeadingButtonMetric[]>([])
  const buttonElemsRef = useRef<Map<NodeKey, HTMLButtonElement>>(new Map())
  const hoveredKeyRef = useRef<NodeKey | null>(null)
  const measureRafRef = useRef(0)

  const setHoveredHeadingDom = useCallback((nextKey: NodeKey | null) => {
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

      const el = editor.getElementByKey(block.key)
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
  }, [anchorElem, editor])

  const scheduleMeasureButtons = useCallback(() => {
    if (measureRafRef.current) return
    measureRafRef.current = requestAnimationFrame(() => {
      measureRafRef.current = 0
      measureButtons()
    })
  }, [measureButtons])

  const syncFoldStateAndDom = useCallback(
    (options?: { restoreFromMemory?: boolean; skipSelectionReveal?: boolean }) => {
      if (!anchorElem) return
      const storeState = wbStoreApi.getState()
      const fileKey = `${storeState.workspacePath ?? ''}\0${storeState.activeFilePath ?? ''}`
      const shouldRestore = Boolean(options?.restoreFromMemory || lastFileKeyRef.current !== fileKey)
      lastFileKeyRef.current = fileKey

      let blocks: HeadingBlockDescriptor[] = []
      let layout: HeadingFoldLayout = layoutRef.current

      editor.getEditorState().read(() => {
        blocks = $collectHeadingBlockDescriptors()
        if (shouldRestore) {
          const saved = readHeadingFolds(storeState.workspacePath, storeState.activeFilePath)
          collapsedKeysRef.current = matchHeadingFoldSignatures(blocks, saved)
        }

        layout = computeHeadingFoldLayout(blocks, collapsedKeysRef.current)

        let changedByPrune = false
        for (const key of Array.from(collapsedKeysRef.current)) {
          if (!layout.foldableKeys.has(key)) {
            collapsedKeysRef.current.delete(key)
            changedByPrune = true
          }
        }
        if (changedByPrune) {
          layout = computeHeadingFoldLayout(blocks, collapsedKeysRef.current)
        }

        // 若折叠光标准确落入被隐藏块（例如在折叠标题末尾按回车、向后合并、方向键进入等），自动展开其祖先标题
        if (!options?.skipSelectionReveal && !shouldRestore) {
          const selection = $getSelection()
          if ($isRangeSelection(selection) && selection.isCollapsed()) {
            const topBlock = $findTopLevelBlock(selection.anchor.getNode())
            if (topBlock && layout.hiddenKeys.has(topBlock.getKey())) {
              const ancestors = layout.ancestorsByKey.get(topBlock.getKey()) ?? []
              let unfolded = false
              for (const ancKey of ancestors) {
                if (collapsedKeysRef.current.delete(ancKey)) {
                  unfolded = true
                }
              }
              if (unfolded) {
                layout = computeHeadingFoldLayout(blocks, collapsedKeysRef.current)
              }
            }
          }
        }
      })

      blocksRef.current = blocks
      layoutRef.current = layout

      rememberHeadingFolds(
        storeState.workspacePath,
        storeState.activeFilePath,
        collectHeadingFoldSignatures(blocks, collapsedKeysRef.current)
      )

      const hiddenKeysList: string[] = []
      const collapsedKeysList: string[] = []

      for (const block of blocks) {
        const el = editor.getElementByKey(block.key)
        if (!el) continue
        const isHidden = layout.hiddenKeys.has(block.key)
        const isCollapsed =
          block.level !== null &&
          layout.foldableKeys.has(block.key) &&
          collapsedKeysRef.current.has(block.key)

        if (isHidden) {
          if (el.getAttribute(FOLD_HIDDEN_ATTR) !== 'true') {
            el.setAttribute(FOLD_HIDDEN_ATTR, 'true')
          }
          if (!el.classList.contains(FOLD_HIDDEN_CLASS)) {
            el.classList.add(FOLD_HIDDEN_CLASS)
          }
          hiddenKeysList.push(block.key)
        } else {
          if (el.hasAttribute(FOLD_HIDDEN_ATTR)) {
            el.removeAttribute(FOLD_HIDDEN_ATTR)
          }
          if (el.classList.contains(FOLD_HIDDEN_CLASS)) {
            el.classList.remove(FOLD_HIDDEN_CLASS)
          }
        }

        if (isCollapsed) {
          if (el.getAttribute(HEADING_COLLAPSED_ATTR) !== 'true') {
            el.setAttribute(HEADING_COLLAPSED_ATTR, 'true')
          }
          if (!el.classList.contains(HEADING_COLLAPSED_CLASS)) {
            el.classList.add(HEADING_COLLAPSED_CLASS)
          }
          collapsedKeysList.push(block.key)
        } else {
          if (el.hasAttribute(HEADING_COLLAPSED_ATTR)) {
            el.removeAttribute(HEADING_COLLAPSED_ATTR)
          }
          if (el.classList.contains(HEADING_COLLAPSED_CLASS)) {
            el.classList.remove(HEADING_COLLAPSED_CLASS)
          }
        }
      }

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

      setEditorHeadingFoldSnapshot(editor, {
        foldableCount: nextFoldableCount,
        collapsedCount: collapsedKeysList.length,
        collapsedKeys: new Set(collapsedKeysList),
        hiddenKeys: new Set(hiddenKeysList)
      })

      // 延迟到下一帧批量测量，避免 DOM 属性写入后同帧强制同步布局（Layout Thrashing）
      scheduleMeasureButtons()

      if (visibilityChanged) {
        dispatchHeadingFoldChanged()
      }
    },
    [anchorElem, editor, scheduleMeasureButtons]
  )

  const moveCaretOutOfCollapsedSection = useCallback(
    (targetHeadingKey: NodeKey, isBecomingCollapsed: boolean) => {
      if (!isBecomingCollapsed) return
      let shouldMoveToHeading = false
      editor.getEditorState().read(() => {
        const selection = $getSelection()
        if (!$isRangeSelection(selection) || !selection.isCollapsed()) return
        const topBlock = $findTopLevelBlock(selection.anchor.getNode())
        if (!topBlock) return
        const ancestors = layoutRef.current.ancestorsByKey.get(topBlock.getKey()) ?? []
        if (ancestors.includes(targetHeadingKey)) {
          shouldMoveToHeading = true
        }
      })
      if (shouldMoveToHeading) {
        editor.update(
          () => {
            const heading = $getNodeByKey(targetHeadingKey)
            if ($isElementNode(heading)) {
              heading.selectEnd()
            }
          },
          { discrete: true }
        )
      }
    },
    [editor]
  )

  const toggleHeadingFold = useCallback(
    (headingKey: NodeKey) => {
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

  const revealNode = useCallback(
    (nodeKey: NodeKey): boolean => {
      let ancestors: NodeKey[] = []
      editor.getEditorState().read(() => {
        const node = $getNodeByKey(nodeKey)
        const topBlock = $findTopLevelBlock(node)
        if (!topBlock) return
        ancestors = layoutRef.current.ancestorsByKey.get(topBlock.getKey()) ?? []
      })
      let changed = false
      for (const ancKey of ancestors) {
        if (collapsedKeysRef.current.delete(ancKey)) {
          changed = true
        }
      }
      if (changed) {
        syncFoldStateAndDom({ skipSelectionReveal: true })
      }
      return changed
    },
    [editor, syncFoldStateAndDom]
  )

  const resolveCaretHeadingKey = useCallback(
    (mode: 'fold' | 'unfold'): NodeKey | null => {
      let resolved: NodeKey | null = null
      editor.getEditorState().read(() => {
        const selection = $getSelection()
        if (!$isRangeSelection(selection)) return
        const topBlock = $findTopLevelBlock(selection.anchor.getNode())
        if (!topBlock) return
        const topKey = topBlock.getKey()
        const ancestors = layoutRef.current.ancestorsByKey.get(topKey) ?? []
        const isTopFoldable = layoutRef.current.foldableKeys.has(topKey)
        const isTopCollapsed = collapsedKeysRef.current.has(topKey)

        if (mode === 'fold') {
          if (isTopFoldable && !isTopCollapsed) {
            resolved = topKey
            return
          }
          // 若当前标题已折叠或光标在正文，向上找最近的未折叠祖先标题
          for (let i = ancestors.length - 1; i >= 0; i--) {
            if (!collapsedKeysRef.current.has(ancestors[i])) {
              resolved = ancestors[i]
              return
            }
          }
        } else {
          if (isTopFoldable && isTopCollapsed) {
            resolved = topKey
            return
          }
          for (let i = ancestors.length - 1; i >= 0; i--) {
            if (collapsedKeysRef.current.has(ancestors[i])) {
              resolved = ancestors[i]
              return
            }
          }
        }
      })
      return resolved
    },
    [editor]
  )

  useEffect(() => {
    if (!anchorElem) return
    syncFoldStateAndDom({ restoreFromMemory: true, skipSelectionReveal: true })

    const unregister = mergeRegister(
      editor.registerUpdateListener(({ editorState, dirtyElements, dirtyLeaves, tags }) => {
        if (tags.has('annotation-sync')) return
        const storeState = wbStoreApi.getState()
        const fileKey = `${storeState.workspacePath ?? ''}\0${storeState.activeFilePath ?? ''}`
        const fileChanged = lastFileKeyRef.current !== fileKey

        if (tags.has('sync-external') || fileChanged) {
          syncFoldStateAndDom({
            restoreFromMemory: true,
            skipSelectionReveal: true
          })
          return
        }

        const hasHiddenBlocks = layoutRef.current.hiddenKeys.size > 0
        if (dirtyElements.size === 0 && dirtyLeaves.size === 0) {
          // 纯选区变动：无折叠隐藏块时直接 O(1) 跳过；有隐藏块时仅检查光标是否落入隐藏块
          if (!hasHiddenBlocks) return
          let landedInHidden = false
          editorState.read(() => {
            const selection = $getSelection()
            if ($isRangeSelection(selection) && selection.isCollapsed()) {
              const topBlock = $findTopLevelBlock(selection.anchor.getNode())
              if (topBlock && layoutRef.current.hiddenKeys.has(topBlock.getKey())) {
                landedInHidden = true
              }
            }
          })
          if (landedInHidden) {
            syncFoldStateAndDom({ skipSelectionReveal: false })
          }
          return
        }

        // 正文段落普通编辑未增删顶层块且未触及标题时跳过全量重建（换行高度变化由 ResizeObserver 触发测量）
        let needsFullSync = dirtyElements.has('root')
        let needsSelectionReveal = false
        editorState.read(() => {
          if (!needsFullSync) {
            const hasHeadingAncestor = (nodeKey: NodeKey): boolean => {
              let node: LexicalNode | null = editorState._nodeMap.get(nodeKey) ?? null
              while (node) {
                if (getHeadingLevel(node) !== null) return true
                node = node.getParent()
              }
              return false
            }
            for (const key of dirtyLeaves) {
              if (hasHeadingAncestor(key)) {
                needsFullSync = true
                break
              }
            }
            if (!needsFullSync) {
              for (const [key] of dirtyElements) {
                if (key !== 'root' && hasHeadingAncestor(key)) {
                  needsFullSync = true
                  break
                }
              }
            }
          }
          if (!needsFullSync && hasHiddenBlocks) {
            const selection = $getSelection()
            if ($isRangeSelection(selection) && selection.isCollapsed()) {
              const topBlock = $findTopLevelBlock(selection.anchor.getNode())
              if (topBlock && layoutRef.current.hiddenKeys.has(topBlock.getKey())) {
                needsSelectionReveal = true
              }
            }
          }
        })

        if (needsFullSync || needsSelectionReveal) {
          syncFoldStateAndDom({
            restoreFromMemory: false,
            skipSelectionReveal: false
          })
        }
      }),
      editor.registerCommand(
        WORKBENCH_TOGGLE_HEADING_FOLD_COMMAND,
        (key) => {
          const targetKey = key ?? resolveCaretHeadingKey('fold') ?? resolveCaretHeadingKey('unfold')
          if (!targetKey) return false
          toggleHeadingFold(targetKey)
          return true
        },
        COMMAND_PRIORITY_EDITOR
      ),
      editor.registerCommand(
        WORKBENCH_FOLD_ALL_HEADINGS_COMMAND,
        () => {
          const foldable = layoutRef.current.foldableKeys
          if (foldable.size === 0) return false
          for (const key of foldable) {
            collapsedKeysRef.current.add(key)
          }
          // 光标若在即将隐藏的块中，移到最外层可见祖先标题末尾
          let topVisibleKey: NodeKey | null = null
          editor.getEditorState().read(() => {
            const sel = $getSelection()
            if (!$isRangeSelection(sel)) return
            const topBlock = $findTopLevelBlock(sel.anchor.getNode())
            if (!topBlock) return
            const ancestors = layoutRef.current.ancestorsByKey.get(topBlock.getKey()) ?? []
            if (ancestors.length > 0) {
              topVisibleKey = ancestors[0]
            }
          })
          if (topVisibleKey) {
            const targetKey = topVisibleKey
            editor.update(
              () => {
                const heading = $getNodeByKey(targetKey)
                if ($isElementNode(heading)) heading.selectEnd()
              },
              { discrete: true }
            )
          }
          syncFoldStateAndDom({ skipSelectionReveal: true })
          return true
        },
        COMMAND_PRIORITY_EDITOR
      ),
      editor.registerCommand(
        WORKBENCH_UNFOLD_ALL_HEADINGS_COMMAND,
        () => {
          if (collapsedKeysRef.current.size === 0) return false
          collapsedKeysRef.current.clear()
          syncFoldStateAndDom({ skipSelectionReveal: true })
          return true
        },
        COMMAND_PRIORITY_EDITOR
      ),
      editor.registerCommand(
        WORKBENCH_REVEAL_NODE_COMMAND,
        (nodeKey) => {
          return revealNode(nodeKey)
        },
        COMMAND_PRIORITY_HIGH
      )
    )

    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleMeasureButtons) : null
    observer?.observe(anchorElem)
    const contentEl = anchorElem.querySelector('[contenteditable="true"]')
    if (contentEl) observer?.observe(contentEl)

    const onImageLoad = (): void => scheduleMeasureButtons()
    anchorElem.addEventListener('load', onImageLoad, true)

    return () => {
      unregister()
      observer?.disconnect()
      anchorElem.removeEventListener('load', onImageLoad, true)
      if (measureRafRef.current) {
        cancelAnimationFrame(measureRafRef.current)
        measureRafRef.current = 0
      }
    }
  }, [
    anchorElem,
    editor,
    scheduleMeasureButtons,
    resolveCaretHeadingKey,
    revealNode,
    syncFoldStateAndDom,
    toggleHeadingFold
  ])

  // 键盘快捷键（对齐 CodeMirror / VS Code）：
  // Ctrl+Shift+[ 折叠当前标题；Ctrl+Shift+] 展开；Ctrl+Alt+[ 全部折叠；Ctrl+Alt+] 全部展开
  useEffect(() => {
    return editor.registerRootListener((rootElement) => {
      if (!rootElement) return
      const handleKeyDown = (e: KeyboardEvent): void => {
        const isBracketLeft = e.code === 'BracketLeft'
        const isBracketRight = e.code === 'BracketRight'
        if (!isBracketLeft && !isBracketRight) return

        const mod = e.ctrlKey || e.metaKey
        if (!mod) return

        if (e.altKey && !e.shiftKey) {
          e.preventDefault()
          editor.dispatchCommand(
            isBracketLeft
              ? WORKBENCH_FOLD_ALL_HEADINGS_COMMAND
              : WORKBENCH_UNFOLD_ALL_HEADINGS_COMMAND,
            undefined
          )
          return
        }

        if (e.shiftKey && !e.altKey) {
          if (isBracketLeft) {
            const key = resolveCaretHeadingKey('fold')
            if (key) {
              e.preventDefault()
              toggleHeadingFold(key)
            }
          } else {
            const key = resolveCaretHeadingKey('unfold')
            if (key) {
              e.preventDefault()
              toggleHeadingFold(key)
            }
          }
        }
      }
      return registerEventListener(rootElement, 'keydown', handleKeyDown)
    })
  }, [editor, resolveCaretHeadingKey, toggleHeadingFold])

  // 悬停整行标题（含左侧留白区）或箭头自身时显示对应折叠三角形：rAF 合帧 + 二分查找 + 直接切 DOM 属性避免重渲染
  useEffect(() => {
    if (!anchorElem) return
    let hoverRafId = 0
    let pendingClientY: number | null = null
    let pendingBtnKey: NodeKey | null = null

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
      let matched: NodeKey | null = null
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
      const targetBtn = (event.target as Element | null)?.closest?.(
        '[data-wb-fold-btn="true"]'
      ) as HTMLElement | null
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

    const unregMove = registerEventListener(anchorElem, 'mousemove', handleMouseMove)
    const unregLeave = registerEventListener(anchorElem, 'mouseleave', handleMouseLeave)
    return () => {
      unregMove()
      unregLeave()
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
              title={
                btn.collapsed
                  ? '展开标题内容 (Ctrl+Shift+])'
                  : '折叠标题内容 (Ctrl+Shift+[)'
              }
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                toggleHeadingFold(btn.key)
              }}
              style={{
                transform: `translate(${Math.round(btn.left)}px, ${Math.round(btn.top)}px)`
              }}
              className={`pointer-events-auto absolute left-0 top-0 z-10 w-5 h-5 flex items-center justify-center rounded text-black dark:text-zinc-100 hover:bg-black/5 dark:hover:bg-white/10 transition-[opacity,background-color] duration-150 ${
                btn.collapsed ? 'opacity-100' : 'opacity-0 hover:opacity-100'
              }`}
            >
              <svg
                viewBox="0 0 12 12"
                width="10"
                height="10"
                aria-hidden="true"
                className={`transition-transform duration-150 ${
                  btn.collapsed ? 'rotate-0' : 'rotate-90'
                }`}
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
