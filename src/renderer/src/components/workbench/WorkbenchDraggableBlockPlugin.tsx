import { type DragEvent as ReactDragEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as ReactDOM from 'react-dom'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { useLexicalEditable } from '@lexical/react/useLexicalEditable'
import { eventFiles } from '@lexical/rich-text'
import { calculateZoomLevel, mergeRegister } from '@lexical/utils'
import { AppIcon } from '../icons/AppIcon'
import {
  $createParagraphNode,
  $createTextNode,
  $getNearestNodeFromDOMNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isParagraphNode,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_HIGH,
  COMMAND_PRIORITY_LOW,
  DRAGOVER_COMMAND,
  DROP_COMMAND,
  getComposedEventTarget,
  getParentElement,
  isHTMLElement,
  type LexicalEditor,
  type NodeKey,
  registerEventListener,
  registerEventListeners
} from 'lexical'
import { $createHeadingNode, $createQuoteNode } from '@lexical/rich-text'
import { $setBlocksType } from '@lexical/selection'
import {
  INSERT_UNORDERED_LIST_COMMAND,
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_CHECK_LIST_COMMAND
} from '@lexical/list'
import { $createCodeNode } from '@lexical/code'
import { INSERT_TABLE_COMMAND } from '@lexical/table'
import { INSERT_HORIZONTAL_RULE_COMMAND } from '@lexical/react/LexicalHorizontalRuleNode'
import { $createWorkbenchEquationNode } from './WorkbenchEquationNode'
import WorkbenchEquationEditor from './WorkbenchEquationEditor'
import { useWorkbenchStore } from '../../store/workbenchStore'
import {
  $getHeadingSectionLastNode,
  $getHeadingSectionNodes,
  isElementFoldHidden,
  isHeadingElementCollapsed,
  WORKBENCH_HEADING_FOLD_CHANGED_EVENT
} from './workbenchHeadingFold'

type PickerState = {
  insertBefore: boolean
  targetNodeKey: NodeKey
}

interface PickerOption {
  key: string
  title: string
  icon: string
  keywords: string[]
  /**
   * 默认由 selectOption 先在目标位置插入占位段落、把选区放进去再调用本回调；
   * 返回 'defer-insert' 表示不走占位流程（例如需要先弹出编辑器的块类型），
   * 由调用方在完成编辑后自行把节点插入 pickerState 指向的位置。
   */
  onSelect: () => 'defer-insert' | void
}

const DRAG_SPACE = 4
const TARGET_LINE_HALF_HEIGHT = 2
const DRAG_DATA_FORMAT = 'application/x-lexical-drag-block'
const TEXT_BOX_HORIZONTAL_PADDING = 28

function isOnMenu(element: HTMLElement): boolean {
  return Boolean(element.closest('.draggable-block-menu'))
}

function isTopLevelBlockHidden(elem: HTMLElement): boolean {
  return elem.dataset.wbFoldedHidden === 'true'
}

function getCollapsedMargins(elem: HTMLElement): { marginTop: number; marginBottom: number } {
  const view = elem.ownerDocument.defaultView
  const getMargin = (element: Element | null, margin: 'marginTop' | 'marginBottom'): number =>
    element && view ? parseFloat(view.getComputedStyle(element)[margin]) : 0

  const { marginTop = '0', marginBottom = '0' } = view ? view.getComputedStyle(elem) : {}
  let prev = elem.previousElementSibling
  while (prev instanceof HTMLElement && isTopLevelBlockHidden(prev)) {
    prev = prev.previousElementSibling
  }
  let next = elem.nextElementSibling
  while (next instanceof HTMLElement && isTopLevelBlockHidden(next)) {
    next = next.nextElementSibling
  }
  return {
    marginTop: Math.max(parseFloat(marginTop), getMargin(prev, 'marginBottom')),
    marginBottom: Math.max(parseFloat(marginBottom), getMargin(next, 'marginTop'))
  }
}

function measureBlockVerticalRange(
  elem: HTMLElement,
  zoom: number
): { top: number; bottom: number } {
  const domRect = elem.getBoundingClientRect()
  const { marginTop, marginBottom } = getCollapsedMargins(elem)
  return {
    top: (domRect.top - marginTop) / zoom,
    bottom: (domRect.bottom + marginBottom) / zoom
  }
}

function getVisibleBlockElement(
  anchorElem: HTMLElement,
  editor: LexicalEditor,
  clientX: number,
  clientY: number,
  target: HTMLElement | null,
  prevIndexRef: React.MutableRefObject<number>,
  useEdgeAsDefault = false
): HTMLElement | null {
  const rootElement = editor.getRootElement()
  if (!rootElement) return null

  // 快路径：指针直接落在正文顶层块内部，O(1) 命中，零布局与样式计算
  if (target && target !== rootElement && rootElement.contains(target)) {
    let node: HTMLElement | null = target
    while (node && node.parentElement !== rootElement) {
      node = node.parentElement
    }
    if (node && node.parentElement === rootElement && !isTopLevelBlockHidden(node)) {
      return node
    }
  }

  const zoom = calculateZoomLevel(rootElement)
  const x = clientX / zoom
  const y = clientY / zoom
  const anchorRect = anchorElem.getBoundingClientRect()
  if (x < anchorRect.left / zoom || x > anchorRect.right / zoom) {
    return null
  }

  const topLevelKeys = editor.read('latest', () => $getRoot().getChildrenKeys())
  const len = topLevelKeys.length
  if (len === 0) return null

  const getVisibleElemAt = (idx: number): HTMLElement | null => {
    if (idx < 0 || idx >= len) return null
    const elem = editor.getElementByKey(topLevelKeys[idx])
    if (!elem || isTopLevelBlockHidden(elem)) return null
    return elem
  }

  const findNextVisible = (from: number, maxIdx: number): number => {
    for (let i = Math.max(0, from); i <= maxIdx; i++) {
      if (getVisibleElemAt(i)) return i
    }
    return -1
  }

  const findPrevVisible = (from: number, minIdx: number): number => {
    for (let i = Math.min(len - 1, from); i >= minIdx; i--) {
      if (getVisibleElemAt(i)) return i
    }
    return -1
  }

  if (useEdgeAsDefault) {
    const firstIdx = findNextVisible(0, len - 1)
    if (firstIdx < 0) return null
    const firstElem = getVisibleElemAt(firstIdx)!
    if (y < measureBlockVerticalRange(firstElem, zoom).top) {
      prevIndexRef.current = firstIdx
      return firstElem
    }
    const lastIdx = findPrevVisible(len - 1, firstIdx)
    if (lastIdx >= 0) {
      const lastElem = getVisibleElemAt(lastIdx)!
      if (y > measureBlockVerticalRange(lastElem, zoom).bottom) {
        prevIndexRef.current = lastIdx
        return lastElem
      }
    }
  }

  let lo = 0
  let hi = len - 1

  // 局部命中快路径：沿左侧留白区移动时通常停留在上次块或紧邻可见块（O(1)）
  const hint = prevIndexRef.current
  if (hint >= 0 && hint < len) {
    const hintElem = getVisibleElemAt(hint)
    if (hintElem) {
      const hintRange = measureBlockVerticalRange(hintElem, zoom)
      if (y >= hintRange.top && y <= hintRange.bottom) {
        return hintElem
      }
      if (y > hintRange.bottom) {
        const nextIdx = findNextVisible(hint + 1, hi)
        if (nextIdx < 0) return null
        const nextElem = getVisibleElemAt(nextIdx)!
        const nextRange = measureBlockVerticalRange(nextElem, zoom)
        if (y >= nextRange.top && y <= nextRange.bottom) {
          prevIndexRef.current = nextIdx
          return nextElem
        }
        if (y < nextRange.top) return null
        lo = nextIdx + 1
      } else {
        const prevIdx = findPrevVisible(hint - 1, lo)
        if (prevIdx < 0) return null
        const prevElem = getVisibleElemAt(prevIdx)!
        const prevRange = measureBlockVerticalRange(prevElem, zoom)
        if (y >= prevRange.top && y <= prevRange.bottom) {
          prevIndexRef.current = prevIdx
          return prevElem
        }
        if (y > prevRange.bottom) return null
        hi = prevIdx - 1
      }
    }
  }

  // 跨区跳转兜底：惰性二分查找，仅测量 O(log N) 个可见块
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    let v = findNextVisible(mid, hi)
    let scannedRight = true
    if (v < 0) {
      v = findPrevVisible(mid - 1, lo)
      scannedRight = false
    }
    if (v < 0) break

    const elem = getVisibleElemAt(v)!
    const range = measureBlockVerticalRange(elem, zoom)
    if (y < range.top) {
      hi = scannedRight ? mid - 1 : v - 1
    } else if (y > range.bottom) {
      if (!scannedRight) break
      lo = v + 1
    } else {
      prevIndexRef.current = v
      return elem
    }
  }

  return null
}

function setMenuPosition(
  targetElem: HTMLElement | null,
  floatingElem: HTMLElement,
  anchorElem: HTMLElement,
  zoomLevel: number
): void {
  if (!targetElem || isElementFoldHidden(targetElem)) {
    floatingElem.style.display = 'none'
    return
  }

  const targetRect = targetElem.getBoundingClientRect()
  const targetView = targetElem.ownerDocument.defaultView
  const targetStyle = targetView ? targetView.getComputedStyle(targetElem) : null
  const floatingElemRect = floatingElem.getBoundingClientRect()
  const anchorElementRect = anchorElem.getBoundingClientRect()

  let targetHeight = targetStyle ? parseInt(targetStyle.lineHeight, 10) : NaN
  if (Number.isNaN(targetHeight)) {
    targetHeight = targetRect.bottom - targetRect.top
  }

  const top =
    (targetRect.top +
      (targetHeight - (floatingElemRect.height || targetHeight)) / 2 -
      anchorElementRect.top +
      anchorElem.scrollTop) /
    zoomLevel

  floatingElem.style.display = 'flex'
  floatingElem.style.opacity = '1'
  floatingElem.style.transform = `translate(${DRAG_SPACE}px, ${top}px)`
}

function setTargetLine(
  targetLineElem: HTMLElement,
  targetBlockElem: HTMLElement,
  mouseY: number,
  anchorElem: HTMLElement
): void {
  const { top: targetTop, height: targetHeight } = targetBlockElem.getBoundingClientRect()
  const { top: anchorTop, width: anchorWidth } = anchorElem.getBoundingClientRect()
  const { marginTop, marginBottom } = getCollapsedMargins(targetBlockElem)
  const lineTop = mouseY >= targetTop ? targetTop + targetHeight + marginBottom / 2 : targetTop - marginTop / 2

  const top = lineTop - anchorTop - TARGET_LINE_HALF_HEIGHT + anchorElem.scrollTop
  const left = TEXT_BOX_HORIZONTAL_PADDING - DRAG_SPACE
  targetLineElem.style.transform = `translate(${left}px, ${top}px)`
  targetLineElem.style.width = `${anchorWidth - (TEXT_BOX_HORIZONTAL_PADDING - DRAG_SPACE) * 2}px`
  targetLineElem.style.opacity = '.4'
}

function hideTargetLine(targetLineElem: HTMLElement | null): void {
  if (!targetLineElem) return
  targetLineElem.style.opacity = '0'
  targetLineElem.style.transform = 'translate(-10000px, -10000px)'
}

function FoldAwareDraggableBlock({
  anchorElem,
  menuRef,
  targetLineRef,
  menuComponent,
  targetLineComponent,
  onElementChanged
}: {
  anchorElem: HTMLElement
  menuRef: React.RefObject<HTMLDivElement | null>
  targetLineRef: React.RefObject<HTMLDivElement | null>
  menuComponent: JSX.Element
  targetLineComponent: JSX.Element
  onElementChanged: (elem: HTMLElement | null) => void
}): JSX.Element {
  const [editor] = useLexicalComposerContext()
  const isEditable = useLexicalEditable()
  const scrollerElem = getParentElement(anchorElem)
  const isDraggingBlockRef = useRef(false)
  const prevIndexRef = useRef(-1)
  const draggableBlockElemRef = useRef<HTMLElement | null>(null)
  const [draggableBlockElem, setDraggableBlockElemState] = useState<HTMLElement | null>(null)

  const setDraggableBlockElem = useCallback(
    (elem: HTMLElement | null) => {
      if (draggableBlockElemRef.current === elem) return
      draggableBlockElemRef.current = elem
      setDraggableBlockElemState(elem)
      onElementChanged(elem)
    },
    [onElementChanged]
  )

  useEffect(() => {
    if (!scrollerElem) return
    let moveRafId = 0
    let pendingMove: { clientX: number; clientY: number; target: HTMLElement } | null = null

    const flushMouseMove = (): void => {
      moveRafId = 0
      const move = pendingMove
      pendingMove = null
      if (!move) return
      setDraggableBlockElem(
        getVisibleBlockElement(
          anchorElem,
          editor,
          move.clientX,
          move.clientY,
          move.target,
          prevIndexRef
        )
      )
    }

    const onMouseMove = (event: MouseEvent): void => {
      const target = getComposedEventTarget(event)
      if (!isHTMLElement(target)) {
        if (moveRafId) {
          cancelAnimationFrame(moveRafId)
          moveRafId = 0
        }
        pendingMove = null
        setDraggableBlockElem(null)
        return
      }
      if (isOnMenu(target)) {
        if (moveRafId) {
          cancelAnimationFrame(moveRafId)
          moveRafId = 0
        }
        pendingMove = null
        return
      }
      pendingMove = { clientX: event.clientX, clientY: event.clientY, target }
      if (!moveRafId) {
        moveRafId = requestAnimationFrame(flushMouseMove)
      }
    }

    const onMouseLeave = (): void => {
      if (moveRafId) {
        cancelAnimationFrame(moveRafId)
        moveRafId = 0
      }
      pendingMove = null
      setDraggableBlockElem(null)
    }

    const unregister = registerEventListeners(scrollerElem, {
      mouseleave: onMouseLeave,
      mousemove: onMouseMove
    })
    return () => {
      unregister()
      if (moveRafId) {
        cancelAnimationFrame(moveRafId)
        moveRafId = 0
      }
      pendingMove = null
    }
  }, [scrollerElem, anchorElem, editor, setDraggableBlockElem])

  useEffect(() => {
    const onFoldChanged = (): void => {
      setDraggableBlockElemState((prev) => {
        if (!prev || isElementFoldHidden(prev)) {
          draggableBlockElemRef.current = null
          onElementChanged(null)
          return null
        }
        return prev
      })
    }
    window.addEventListener(WORKBENCH_HEADING_FOLD_CHANGED_EVENT, onFoldChanged)
    return () => window.removeEventListener(WORKBENCH_HEADING_FOLD_CHANGED_EVENT, onFoldChanged)
  }, [onElementChanged])

  useEffect(() => {
    const zoomLevel = calculateZoomLevel(editor.getRootElement())
    if (menuRef.current) {
      setMenuPosition(draggableBlockElem, menuRef.current, anchorElem, zoomLevel)
    }
  }, [editor, anchorElem, draggableBlockElem, menuRef])

  useEffect(() => {
    function onDragover(event: DragEvent): boolean {
      if (!isDraggingBlockRef.current) return false
      const [isFileTransfer] = eventFiles(event)
      if (isFileTransfer) return false
      const target = getComposedEventTarget(event)
      if (!isHTMLElement(target)) return false
      const targetBlockElem = getVisibleBlockElement(
        anchorElem,
        editor,
        event.clientX,
        event.clientY,
        target,
        prevIndexRef,
        true
      )
      const targetLineElem = targetLineRef.current
      if (!targetBlockElem || !targetLineElem) return false
      setTargetLine(
        targetLineElem,
        targetBlockElem,
        event.clientY / calculateZoomLevel(target),
        anchorElem
      )
      event.preventDefault()
      return true
    }

    function $onDrop(event: DragEvent): boolean {
      if (!isDraggingBlockRef.current) return false
      const [isFileTransfer] = eventFiles(event)
      if (isFileTransfer) return false
      const target = getComposedEventTarget(event)
      const dragData = event.dataTransfer ? event.dataTransfer.getData(DRAG_DATA_FORMAT) : ''
      const draggedNode = $getNodeByKey(dragData)
      if (!draggedNode || !isHTMLElement(target)) return false
      const targetBlockElem = getVisibleBlockElement(
        anchorElem,
        editor,
        event.clientX,
        event.clientY,
        target,
        prevIndexRef,
        true
      )
      if (!targetBlockElem) return false
      const targetNode = $getNearestNodeFromDOMNode(targetBlockElem)
      if (!targetNode) return false
      if (targetNode === draggedNode) return true

      const draggedElem = editor.getElementByKey(draggedNode.getKey())
      const nodesToMove = isHeadingElementCollapsed(draggedElem)
        ? $getHeadingSectionNodes(draggedNode)
        : [draggedNode]

      if (nodesToMove.includes(targetNode)) return true

      const targetBlockElemTop = targetBlockElem.getBoundingClientRect().top
      const insertAfterTarget = event.clientY / calculateZoomLevel(target) >= targetBlockElemTop
      if (insertAfterTarget) {
        let anchor = isHeadingElementCollapsed(targetBlockElem)
          ? $getHeadingSectionLastNode(targetNode)
          : targetNode
        for (const node of nodesToMove) {
          anchor.insertAfter(node)
          anchor = node
        }
      } else {
        for (const node of nodesToMove) {
          targetNode.insertBefore(node)
        }
      }
      setDraggableBlockElem(null)
      return true
    }

    return mergeRegister(
      editor.registerCommand(DRAGOVER_COMMAND, onDragover, COMMAND_PRIORITY_LOW),
      editor.registerCommand(DROP_COMMAND, $onDrop, COMMAND_PRIORITY_HIGH)
    )
  }, [anchorElem, editor, targetLineRef, setDraggableBlockElem])

  const onDragStart = (event: ReactDragEvent<HTMLDivElement>): void => {
    const dataTransfer = event.dataTransfer
    if (!dataTransfer || !draggableBlockElem) return
    const { transform } = draggableBlockElem.style
    draggableBlockElem.style.transform = 'translateZ(0)'
    dataTransfer.setDragImage(draggableBlockElem, 0, 0)
    setTimeout(() => {
      draggableBlockElem.style.transform = transform
    })
    let nodeKey = ''
    editor.read(() => {
      const node = $getNearestNodeFromDOMNode(draggableBlockElem)
      if (node) nodeKey = node.getKey()
    })
    isDraggingBlockRef.current = true
    dataTransfer.setData(DRAG_DATA_FORMAT, nodeKey)
  }

  const onDragEnd = (): void => {
    isDraggingBlockRef.current = false
    hideTargetLine(targetLineRef.current)
  }

  return ReactDOM.createPortal(
    <>
      <div draggable={true} onDragStart={onDragStart} onDragEnd={onDragEnd}>
        {isEditable && menuComponent}
      </div>
      {targetLineComponent}
    </>,
    anchorElem
  )
}

export default function WorkbenchDraggableBlockPlugin({
  anchorElem
}: {
  anchorElem: HTMLElement | null
}): JSX.Element | null {
  const [editor] = useLexicalComposerContext()
  const isDark = useWorkbenchStore((s) => s.markdownBackgroundTheme) === 'dark'
  const menuRef = useRef<HTMLDivElement | null>(null)
  const pickerRef = useRef<HTMLDivElement | null>(null)
  const targetLineRef = useRef<HTMLDivElement | null>(null)
  const draggableElementRef = useRef<HTMLElement | null>(null)
  const handleElementChanged = useCallback((el: HTMLElement | null) => {
    draggableElementRef.current = el
  }, [])
  const [pickerState, setPickerState] = useState<PickerState | null>(null)
  const [isPickerOpen, setIsPickerOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const [pickerPosition, setPickerPosition] = useState<{ left: number; top: number } | null>(null)
  const [equationEditor, setEquationEditor] = useState<{ anchorRect: DOMRect } | null>(null)

  const baseOptions = useMemo<PickerOption[]>(
    () => [
      {
        key: 'paragraph',
        title: '正文段落',
        icon: 'notes',
        keywords: ['paragraph', 'p', 'text', '正文', '段落'],
        onSelect: () =>
          editor.update(() => {
            const selection = $getSelection()
            if ($isRangeSelection(selection)) {
              $setBlocksType(selection, () => $createParagraphNode())
            }
          })
      },
      ...([1, 2, 3] as const).map((n) => ({
        key: `h${n}`,
        title: `标题 ${n}`,
        icon: 'title',
        keywords: ['heading', 'header', `h${n}`, `标题${n}`],
        onSelect: () =>
          editor.update(() => {
            const selection = $getSelection()
            if ($isRangeSelection(selection)) {
              $setBlocksType(selection, () => $createHeadingNode(`h${n}`))
            }
          })
      })),
      {
        key: 'table',
        title: '表格',
        icon: 'table_chart',
        keywords: ['table', 'grid', 'spreadsheet', 'rows', 'columns', '表格'],
        onSelect: () =>
          editor.dispatchCommand(INSERT_TABLE_COMMAND, {
            columns: '3',
            rows: '3',
            includeHeaders: true
          })
      },
      {
        key: 'number',
        title: '有序列表',
        icon: 'format_list_numbered',
        keywords: ['numbered list', 'ordered list', 'ol', '有序'],
        onSelect: () => editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined)
      },
      {
        key: 'bullet',
        title: '无序列表',
        icon: 'format_list_bulleted',
        keywords: ['bulleted list', 'unordered list', 'ul', '无序'],
        onSelect: () => editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined)
      },
      {
        key: 'check',
        title: '待办清单',
        icon: 'checklist',
        keywords: ['check list', 'todo list', '待办'],
        onSelect: () => editor.dispatchCommand(INSERT_CHECK_LIST_COMMAND, undefined)
      },
      {
        key: 'quote',
        title: '引用',
        icon: 'format_quote',
        keywords: ['block quote', 'quote', '引用'],
        onSelect: () =>
          editor.update(() => {
            const selection = $getSelection()
            if ($isRangeSelection(selection)) {
              $setBlocksType(selection, () => $createQuoteNode())
            }
          })
      },
      {
        key: 'code',
        title: '代码块',
        icon: 'code',
        keywords: ['javascript', 'python', 'js', 'codeblock', '代码'],
        onSelect: () =>
          editor.update(() => {
            const selection = $getSelection()
            if ($isRangeSelection(selection)) {
              if (selection.isCollapsed()) {
                $setBlocksType(selection, () => $createCodeNode())
              } else {
                const textContent = selection.getTextContent()
                const codeNode = $createCodeNode()
                selection.insertNodes([codeNode])
                selection.insertRawText(textContent)
              }
            }
          })
      },
      {
        key: 'hr',
        title: '分割线',
        icon: 'horizontal_rule',
        keywords: ['horizontal rule', 'divider', 'hr', '分割线'],
        onSelect: () => editor.dispatchCommand(INSERT_HORIZONTAL_RULE_COMMAND, undefined)
      },
      {
        key: 'equation',
        title: '公式块',
        icon: 'function',
        keywords: ['equation', 'formula', 'latex', 'katex', 'math', '公式', '数学'],
        onSelect: () => {
          // 与 SourceToolbar "插入公式"一致：先打开 LaTeX 编辑弹层，
          // 保存时再把节点插入到 pickerState 指示的位置
          // 弹层是 fixed 定位，锚点要用点击时计算好的 pickerPosition（页面坐标），
          // 而不是 menuRef 的 transform 定位 rect（会跑到视口左上）
          const anchorRect = pickerPosition
            ? new DOMRect(pickerPosition.left, pickerPosition.top, 0, 0)
            : (menuRef.current?.getBoundingClientRect() ?? new DOMRect(8, 8, 0, 0))
          setEquationEditor({ anchorRect })
          return 'defer-insert'
        }
      }
    ],
    [editor, pickerPosition]
  )

  const options = baseOptions

  useEffect(() => {
    if (!isPickerOpen || !options.length) return
    setHighlightedIndex((current) => Math.min(current, Math.max(options.length - 1, 0)))
  }, [isPickerOpen, options.length])

  useEffect(() => {
    if (!isPickerOpen || !anchorElem) return
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (
        (pickerRef.current && target && pickerRef.current.contains(target)) ||
        (menuRef.current && target && menuRef.current.contains(target))
      ) {
        return
      }
      setIsPickerOpen(false)
      setPickerState(null)
    }
    return registerEventListener(anchorElem.ownerDocument, 'mousedown', handleClickOutside)
  }, [isPickerOpen, anchorElem])

  const selectOption = useCallback(
    (option: PickerOption) => {
      if (!pickerState) {
        setIsPickerOpen(false)
        return
      }
      // 需要延迟插入的选项（如公式块先弹编辑器），不走占位流程，直接调 onSelect
      const result = option.onSelect()
      if (result === 'defer-insert') {
        setIsPickerOpen(false)
        return
      }
      setIsPickerOpen(false)
      editor.update(() => {
        const node = $getNodeByKey(pickerState.targetNodeKey)
        if (!node) return
        const placeholder = $createParagraphNode()
        const textNode = $createTextNode('')
        placeholder.append(textNode)
        if (pickerState.insertBefore) {
          node.insertBefore(placeholder)
        } else {
          node.insertAfter(placeholder)
        }
        textNode.select()
        const latestPlaceholder = placeholder.getLatest()
        if ($isParagraphNode(latestPlaceholder)) {
          const onlyChild = latestPlaceholder.getFirstChild()
          if (
            $isTextNode(onlyChild) &&
            onlyChild.getTextContent().length === 0 &&
            latestPlaceholder.getChildrenSize() === 1
          ) {
            latestPlaceholder.remove()
          }
        }
      })
    },
    [editor, pickerState]
  )

  // 公式编辑器保存：把公式节点插入到 "+" 触发位置（pickerState.targetNodeKey 前后）
  const applyEquation = useCallback(
    (equation: string) => {
      if (!pickerState) return
      editor.update(() => {
        const node = $getNodeByKey(pickerState.targetNodeKey)
        if (!node) return
        const equationNode = $createWorkbenchEquationNode(equation, false)
        if (pickerState.insertBefore) {
          node.insertBefore(equationNode)
        } else {
          node.insertAfter(equationNode)
        }
        equationNode.selectNext()
      })
    },
    [editor, pickerState]
  )

  useEffect(() => {
    if (!isPickerOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!options.length) return
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setHighlightedIndex((index) => (index + 1 >= options.length ? 0 : index + 1))
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setHighlightedIndex((index) => (index - 1 < 0 ? options.length - 1 : index - 1))
      } else if (event.key === 'Enter') {
        event.preventDefault()
        const option = options[highlightedIndex]
        if (option) selectOption(option)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        setIsPickerOpen(false)
        setPickerState(null)
      }
    }
    return registerEventListener(window, 'keydown', handleKeyDown)
  }, [highlightedIndex, isPickerOpen, options, selectOption])

  const openComponentPicker = useCallback(
    (e: React.MouseEvent) => {
      const draggableElement = draggableElementRef.current
      if (!draggableElement || !editor) return

      let targetNodeKey: NodeKey | null = null
      editor.read(() => {
        const resolvedNode = $getNearestNodeFromDOMNode(draggableElement)
        if (resolvedNode) {
          targetNodeKey = resolvedNode.getKey()
        }
      })

      if (!targetNodeKey) return

      const insertBefore = e.altKey || e.ctrlKey
      const rect = menuRef.current?.getBoundingClientRect()
      setPickerPosition(
        rect
          ? { left: rect.left + rect.width + window.scrollX + 8, top: rect.top + window.scrollY }
          : null
      )
      setPickerState({ insertBefore, targetNodeKey })
      setHighlightedIndex(0)
      setIsPickerOpen(true)
    },
    [editor]
  )

  if (anchorElem === null) {
    return null
  }

  return (
    <>
      {isPickerOpen && pickerPosition
        ? ReactDOM.createPortal(
            <div
              ref={pickerRef}
              data-reader-dropdown={isDark ? 'dark' : 'light'}
              className={`absolute z-popover w-max min-w-40 max-w-64 whitespace-nowrap rounded-xl shadow-lg border overflow-hidden text-body context-menu-animate ${
                isDark
                  ? 'dark liquid-glass-menu border-white/15'
                  : 'bg-white dark:bg-gray-800 border-black/10 dark:border-white/10'
              }`}
              style={{ left: pickerPosition.left, top: pickerPosition.top }}
            >
              <ul className="py-1 max-h-64 overflow-y-auto">
                {options.map((option, i) => (
                  <li key={option.key}>
                    <button
                      type="button"
                      onClick={() => {
                        setHighlightedIndex(i)
                        selectOption(option)
                      }}
                      onMouseEnter={() => setHighlightedIndex(i)}
                      className={`w-full flex items-center gap-2.5 px-3 py-2 text-left transition-colors ${
                        highlightedIndex === i
                          ? isDark
                            ? 'bg-primary/20 text-blue-300'
                            : 'bg-primary/10 text-primary'
                          : 'text-text-primary hover:bg-black/5 dark:hover:bg-white/5'
                      }`}
                    >
                      <AppIcon name={option.icon} size={19} className="text-text-secondary shrink-0" />
                      <span>{option.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>,
            anchorElem.ownerDocument.body
          )
        : null}

      <FoldAwareDraggableBlock
        anchorElem={anchorElem}
        menuRef={menuRef}
        targetLineRef={targetLineRef}
        menuComponent={
          <div
            ref={menuRef}
            className="draggable-block-menu absolute left-0 top-0 flex items-center gap-0.5 will-change-transform z-10"
          >
            <button
              type="button"
              onClick={openComponentPicker}
              title="点击下方插入新内容（Alt+点击在上方插入）"
              className="w-7 h-7 flex items-center justify-center rounded-md text-text-secondary hover:text-text-primary hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
            >
              <AppIcon name="add" size={19} />
            </button>
            <div
              className="w-7 h-7 flex items-center justify-center rounded-md text-text-secondary hover:text-text-primary hover:bg-black/10 dark:hover:bg-white/10 cursor-grab active:cursor-grabbing transition-colors"
              title="按住拖拽调整段落位置"
            >
              <AppIcon name="drag_indicator" size={19} />
            </div>
          </div>
        }
        targetLineComponent={
          <div
            ref={targetLineRef}
            className="pointer-events-none absolute left-0 top-0 h-[2.5px] bg-primary opacity-0 will-change-transform rounded-full shadow-sm z-10"
          />
        }
        onElementChanged={handleElementChanged}
      />

      {equationEditor && (
        <WorkbenchEquationEditor
          anchorRect={equationEditor.anchorRect}
          initialEquation=""
          inline={false}
          onApply={(equation) => {
            applyEquation(equation)
            setEquationEditor(null)
          }}
          onClose={() => setEquationEditor(null)}
        />
      )}
    </>
  )
}
