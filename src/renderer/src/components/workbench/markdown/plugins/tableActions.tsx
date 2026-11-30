/**
 * 表格交互（TipTap/BlockNote 内核）—— w2_ser 第三阶段。
 *
 * 对照原版逐语义移植：
 * - `WorkbenchTableActionMenuPlugin`：光标/选区进入单元格时右上角浮出「∨」按钮，
 *   点击展开操作菜单（前/后插行、左/右插列、删行/删列/删表——清单 §1.3 表格操作
 *   菜单的七项规格；合并/拆分/表头/斑马纹属 Lexical TableNode 特性，markdown 序列化
 *   无对应语义，本内核不迁移，见交付报告偏差记录）；
 * - `WorkbenchTableCellResizerPlugin`：单元格右缘 16px 热区拖拽调整列宽，拖拽中蓝色
 *   指示条、落点一次写入（对齐原版「指针抬起才回写」语义），MIN_COLUMN_WIDTH=92。
 *
 * 内核适配要点（实证）：
 * - 行列命令走 prosemirror-tables（BN schema 兼容，入 undo history）——见 tableLogic；
 * - 列宽写全列 cell colwidth（fixTables 归一约束），视觉更新由 BN TableView NodeView
 *   的 update → updateColumnsOnResize 自动刷新 colgroup，无需手动 DOM patch；
 * - BN 自带 columnResizing PM 插件（handleWidth 5px）不卸载：本组件的 16px 热区条
 *   常驻于单元格右缘之上（body portal），事件在到达编辑器 DOM 前被遮蔽——自带手柄
 *   的 activeHandle 永不激活，属刻意遮盖而非共存（若本组件失效，自带拖拽仍兜底）；
 * - 多单元格选中（CellSelection）时按钮禁用——对齐原版 tableObserver.isSelecting；
 * - 行高拖拽（原版 bottom 热区）不迁移：PM/BN 表格无行高语义且清单 §1.3 只列
 *   「列宽拖拽」（见交付报告）。
 *
 * 挂接契约：
 * - `<MarkdownTableInteractions anchorElem />`——anchorElem 为滚动舞台容器
 *   （WorkbenchEditor stageRef），菜单按钮容器按文档内坐标 transform 定位。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEventHandler, type ReactPortal } from 'react'
import { createPortal } from 'react-dom'
import { useBlockNoteEditor, useEditorDOMElement } from '@blocknote/react'
import type { BlockNoteEditor } from '@blocknote/core'
import { CellSelection, TableMap } from '@tiptap/pm/tables'
import { AppIcon } from '../../../icons/AppIcon'
import {
  applyTableAction,
  findTableContext,
  readColumnWidthsAt,
  setTableColumnWidthAt,
  type TableAction
} from './tableLogic'
import { useIsMarkdownDarkCanvas } from '../darkCanvasContext'

// —————————————————————————————— 通用小件 ——————————————————————————————

function listen(
  target: EventTarget,
  type: string,
  listener: EventListener,
  options?: AddEventListenerOptions
): () => void {
  target.addEventListener(type, listener, options)
  return () => target.removeEventListener(type, listener, options)
}

function mergeUnsubscribes(...unsubs: (() => void)[]): () => void {
  return () => {
    for (const unsub of unsubs) unsub()
  }
}

/** 对齐 @lexical/utils calculateZoomLevel：沿父链累乘 inline zoom */
function computeZoomLevel(element: Element | null): number {
  let zoom = 1
  let node: Element | null = element
  while (node) {
    if (node instanceof HTMLElement) {
      zoom *= Number(node.style.zoom) || 1
    }
    node = node.parentElement
  }
  return zoom || 1
}

function isHTMLElementLike(node: unknown): node is HTMLElement {
  return node instanceof HTMLElement
}

interface TiptapEventEmitter {
  on(event: 'selectionUpdate' | 'update' | 'blur' | 'focus', cb: () => void): unknown
  off(event: 'selectionUpdate' | 'update' | 'blur' | 'focus', cb: () => void): unknown
}

function tiptapEvents(editor: BlockNoteEditor): TiptapEventEmitter {
  return editor._tiptapEditor as unknown as TiptapEventEmitter
}

interface TablePmView {
  state: {
    doc: {
      resolve(pos: number): {
        depth: number
        node(depth: number): { type: { name: string }; attrs: Record<string, unknown> }
        before(depth: number): number
      }
      nodeAt(pos: number): { type: { name: string } } | null
      descendants(cb: (node: { type: { name: string } }, pos: number) => boolean | void): void
    }
    selection: unknown
  }
  nodeDOM(pos: number): Node | null
  posAtDOM(node: Node, offset: number): number
  editable: boolean
}

function tableView(editor: BlockNoteEditor): TablePmView {
  return (editor._tiptapEditor as unknown as { view: TablePmView }).view
}

/** 选区是否落在编辑器 DOM 内（防弹层/浮层内选区误触发显隐） */
function nativeSelectionInDom(root: HTMLElement | null | undefined): boolean {
  if (!root || typeof window === 'undefined') return false
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return false
  const anchorNode = selection.anchorNode
  return anchorNode !== null && root.contains(anchorNode)
}

// —————————————————————————————— 操作菜单（七项） ——————————————————————————————

interface CellTarget {
  tablePos: number
  cellPos: number
  /** 多单元格框选中（对齐原版 tableObserver.isSelecting 的禁用态） */
  cellSelecting: boolean
}

/** 当前选区（含 CellSelection）的表格上下文；不在表格内时 null（导出供 headless 测试） */
export function resolveCellTarget(editor: BlockNoteEditor): CellTarget | null {
  const view = tableView(editor)
  const selection = view.state.selection
  if (selection instanceof CellSelection) {
    // $anchorCell 语义：位置恰在 cell 节点「之前」（pointsAtCell 判据），
    // 深度链中 cell 不是祖先——cellPos 即锚点自身位置，nodeDOM(cellPos) 命中 td/th。
    const anchor = (selection as CellSelection).$anchorCell as unknown as {
      pos: number
      depth: number
      node(depth: number): { type: { name: string } }
      before(depth: number): number
    }
    let tablePos = -1
    for (let depth = anchor.depth; depth >= 0; depth--) {
      if (anchor.node(depth).type.name === 'table') {
        tablePos = anchor.before(depth)
        break
      }
    }
    if (tablePos < 0) return null
    return { tablePos, cellPos: anchor.pos, cellSelecting: true }
  }
  const ctx = findTableContext(view.state as never)
  if (!ctx) return null
  return { tablePos: ctx.tablePos, cellPos: ctx.cellPos, cellSelecting: false }
}

/** CellSelection 的行列计数（多选时菜单文案「插入 N 行/列」）；非多选时 1×1（导出供 headless 测试） */
export function computeSelectionCounts(editor: BlockNoteEditor): { columns: number; rows: number } {
  const view = tableView(editor)
  const selection = view.state.selection
  if (!(selection instanceof CellSelection)) return { columns: 1, rows: 1 }
  try {
    const sel = selection as CellSelection
    const anchor = sel.$anchorCell as unknown as {
      pos: number
      start(depth?: number): number
      node(depth: number): never
    }
    const head = sel.$headCell as unknown as { pos: number }
    const table = anchor.node(-1)
    const map = TableMap.get(table)
    const start = anchor.start(-1)
    const rect = map.rectBetween(anchor.pos - start, head.pos - start)
    return { columns: rect.right - rect.left, rows: rect.bottom - rect.top }
  } catch {
    return { columns: 1, rows: 1 }
  }
}

function cellDomAt(view: TablePmView, cellPos: number): HTMLElement | null {
  const dom = view.nodeDOM(cellPos)
  return isHTMLElementLike(dom) ? dom : null
}

interface MenuProps {
  editor: BlockNoteEditor
  contextRef: { current: HTMLButtonElement | null }
  onClose: () => void
  setIsMenuOpen: (open: boolean) => void
}

/** 操作菜单本体（portal 到 body，fixed 定位+边缘翻转——逐字对照原版几何逻辑） */
function TableActionMenuContent({ editor, contextRef, onClose, setIsMenuOpen }: MenuProps): ReactPortal {
  const dropDownRef = useRef<HTMLDivElement | null>(null)
  // 菜单 portal 到 body，脱离编辑器 .dark 上下文：暗黑画布下补挂
  const isDarkCanvas = useIsMarkdownDarkCanvas()
  const [menuAnimClass, setMenuAnimClass] = useState('')
  const [counts] = useState(() => computeSelectionCounts(editor))

  // useLayoutEffect：绘制前完成定位，避免菜单在按钮旁闪现后瞬移（原版语义）
  useLayoutEffect(() => {
    const menuButtonElement = contextRef.current
    const dropDownElement = dropDownRef.current
    if (menuButtonElement != null && dropDownElement != null) {
      const menuButtonRect = menuButtonElement.getBoundingClientRect()
      dropDownElement.style.opacity = '1'
      const dropDownElementRect = dropDownElement.getBoundingClientRect()
      const margin = 5
      let leftPosition = menuButtonRect.right + margin
      if (leftPosition + dropDownElementRect.width > window.innerWidth) {
        const position = menuButtonRect.left - dropDownElementRect.width - margin
        leftPosition = (position < 0 ? margin : position) + window.scrollX
      }
      dropDownElement.style.left = `${leftPosition + window.scrollX}px`

      let topPosition = menuButtonRect.top
      if (topPosition + dropDownElementRect.height > window.innerHeight) {
        const position = menuButtonRect.bottom - dropDownElementRect.height
        topPosition = position < 0 ? margin : position
      }
      dropDownElement.style.top = `${topPosition}px`
      setMenuAnimClass(
        topPosition < menuButtonRect.top - 8
          ? 'context-menu-animate context-menu-animate-up'
          : 'context-menu-animate'
      )
    }
  }, [contextRef])

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent): void => {
      if (
        dropDownRef.current != null &&
        contextRef.current != null &&
        event.target instanceof Node &&
        !dropDownRef.current.contains(event.target) &&
        !contextRef.current.contains(event.target)
      ) {
        setIsMenuOpen(false)
      }
    }
    return listen(window, 'click', handleClickOutside as EventListener)
  }, [setIsMenuOpen, contextRef])

  const runAction = useCallback(
    (action: TableAction) => {
      applyTableAction(editor, action)
      onClose()
    },
    [editor, onClose]
  )

  const itemClass =
    'w-full text-left px-3 py-2 text-sm text-text-primary hover:bg-black/5 dark:hover:bg-white/5 transition-colors'
  const dividerClass = 'my-1 border-t border-black/5 dark:border-white/5'

  return createPortal(
    <div
      ref={dropDownRef}
      className={`fixed z-popover w-56 py-1 md-solid-menu rounded-xl opacity-0 ${menuAnimClass} ${isDarkCanvas ? 'dark' : ''}`}
      style={{ top: -10000, left: -10000 }}
      role="menu"
    >
      <button
        type="button"
        className={itemClass}
        onClick={() => runAction({ type: 'row', action: 'insertBefore' })}
      >
        在上方插入{counts.rows === 1 ? '行' : ` ${counts.rows} 行`}
      </button>
      <button
        type="button"
        className={itemClass}
        onClick={() => runAction({ type: 'row', action: 'insertAfter' })}
      >
        在下方插入{counts.rows === 1 ? '行' : ` ${counts.rows} 行`}
      </button>
      <div className={dividerClass} />
      <button
        type="button"
        className={itemClass}
        onClick={() => runAction({ type: 'column', action: 'insertBefore' })}
      >
        在左侧插入{counts.columns === 1 ? '列' : ` ${counts.columns} 列`}
      </button>
      <button
        type="button"
        className={itemClass}
        onClick={() => runAction({ type: 'column', action: 'insertAfter' })}
      >
        在右侧插入{counts.columns === 1 ? '列' : ` ${counts.columns} 列`}
      </button>
      <div className={dividerClass} />

      <button type="button" className={itemClass} onClick={() => runAction({ type: 'row', action: 'delete' })}>
        删除行
      </button>
      <button type="button" className={itemClass} onClick={() => runAction({ type: 'column', action: 'delete' })}>
        删除列
      </button>
      <button type="button" className={itemClass} onClick={() => runAction({ type: 'deleteTable' })}>
        删除表格
      </button>
    </div>,
    document.body
  )
}

/**
 * 表格操作菜单容器——光标/选区进入单元格时在 cell 右上角定位「∨」按钮。
 * portal 到 anchorElem（对齐原版），按 cell rect 相对 anchor 的差值 transform。
 */
export function MarkdownTableActionMenu({ anchorElem }: { anchorElem: HTMLElement | null }): JSX.Element | null {
  const editor = useBlockNoteEditor() as unknown as BlockNoteEditor
  const editorDom = useEditorDOMElement(editor)
  const menuButtonRef = useRef<HTMLDivElement | null>(null)
  const menuRootRef = useRef<HTMLButtonElement | null>(null)
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [target, setTarget] = useState<CellTarget | null>(null)

  /** 单元格右缘溢出表格横向滚动容器时不显示按钮（原版 overflow 语义，容器选择器适配 BN） */
  const checkCellOverflow = useCallback((cellDom: HTMLElement): boolean => {
    const scrollableContainer = cellDom.closest('.tableWrapper-inner')
    if (scrollableContainer) {
      const containerRect = (scrollableContainer as HTMLElement).getBoundingClientRect()
      const cellRect = cellDom.getBoundingClientRect()
      const actionButtonRight = cellRect.right - 5
      const actionButtonLeft = actionButtonRight - 28
      if (actionButtonRight > containerRect.right || actionButtonLeft < containerRect.left) {
        return true
      }
    }
    return false
  }, [])

  const updateMenu = useCallback(() => {
    const menu = menuButtonRef.current
    const disable = (): void => {
      if (menu) {
        menu.classList.remove('workbench-table-action-active')
        menu.classList.add('workbench-table-action-inactive')
      }
      setTarget(null)
    }
    if (!menu || !editorDom) return disable()
    const cellTarget = resolveCellTarget(editor)
    if (!cellTarget || !nativeSelectionInDom(editorDom)) return disable()
    const cellDom = cellDomAt(tableView(editor), cellTarget.cellPos)
    if (!cellDom || checkCellOverflow(cellDom)) return disable()

    const enabled = !cellTarget.cellSelecting
    menu.classList.toggle('workbench-table-action-active', enabled)
    menu.classList.toggle('workbench-table-action-inactive', !enabled)
    setTarget(cellTarget)
    if (enabled && anchorElem) {
      const cellRect = cellDom.getBoundingClientRect()
      const anchorRect = anchorElem.getBoundingClientRect()
      const top = cellRect.top - anchorRect.top
      const left = cellRect.right - anchorRect.left
      menu.style.transform = `translate(${left}px, ${top}px)`
    }
  }, [editor, editorDom, anchorElem, checkCellOverflow])

  useEffect(() => {
    let timeoutId: ReturnType<typeof setTimeout> | undefined = undefined
    const callback = (): void => {
      timeoutId = undefined
      updateMenu()
    }
    const delayedCallback = (): void => {
      if (timeoutId === undefined) {
        timeoutId = setTimeout(callback, 0)
      }
    }
    const events = tiptapEvents(editor)
    events.on('selectionUpdate', delayedCallback)
    events.on('update', delayedCallback)
    const unsubs: (() => void)[] = [
      () => events.off('selectionUpdate', delayedCallback),
      () => events.off('update', delayedCallback),
      () => {
        if (timeoutId !== undefined) clearTimeout(timeoutId)
      }
    ]
    if (editorDom) {
      unsubs.push(listen(editorDom, 'pointerup', delayedCallback as EventListener))
    }
    unsubs.push(
      listen(window, 'scroll', delayedCallback as EventListener, { capture: true, passive: true })
    )
    delayedCallback()
    return mergeUnsubscribes(...unsubs)
  }, [editor, editorDom, updateMenu])

  const prevCellPos = useRef<number | null>(null)
  useEffect(() => {
    const current = target?.cellPos ?? null
    if (prevCellPos.current !== current) {
      setIsMenuOpen(false)
    }
    prevCellPos.current = current
  }, [target])

  if (!anchorElem || !editor.isEditable) return null

  return createPortal(
    <div
      ref={menuButtonRef}
      className="workbench-table-action-container absolute left-0 top-0 z-dropdown will-change-transform"
    >
      {target != null && (
        <button
          type="button"
          ref={menuRootRef}
          onClick={(e) => {
            e.stopPropagation()
            setIsMenuOpen(!isMenuOpen)
          }}
          className="w-5 h-5 -translate-x-full mt-1 mr-1 flex items-center justify-center rounded-full bg-white dark:bg-gray-700 border border-black/10 dark:border-white/10 shadow-md hover:bg-black/5 dark:hover:bg-white/10 text-text-secondary hover:text-text-primary transition-colors"
          title="表格操作"
        >
          <AppIcon name="expand_more" size={14} />
        </button>
      )}
      {isMenuOpen && target != null && (
        <TableActionMenuContent
          editor={editor}
          contextRef={menuRootRef}
          setIsMenuOpen={setIsMenuOpen}
          onClose={() => setIsMenuOpen(false)}
        />
      )}
    </div>,
    anchorElem
  )
}

// —————————————————————————————— 列宽拖拽 ——————————————————————————————

const ACTIVE_RESIZER_COLOR = '#76b6ff'

type PointerPosition = { x: number; y: number }

interface ActiveCellInfo {
  elem: HTMLElement
}

/**
 * DOM 单元格 → PM 上下文（tablePos + 列索引）。
 * 位置算术：cellPos 为文档绝对位置；TableMap 相对位置 = cellPos - (tablePos + 1)。
 */
function cellContextFromDom(
  view: TablePmView,
  cellDom: HTMLElement
): { tablePos: number; colIndex: number } | null {
  try {
    const innerPos = view.posAtDOM(cellDom, 0)
    const $pos = view.state.doc.resolve(innerPos)
    let tablePos = -1
    let tableNode: { type: { name: string } } | null = null
    let cellPos = -1
    for (let depth = $pos.depth; depth >= 0; depth--) {
      const name = $pos.node(depth).type.name
      if (cellPos < 0 && (name === 'tableCell' || name === 'tableHeader')) {
        cellPos = $pos.before(depth)
        continue
      }
      if (tablePos < 0 && name === 'table') {
        tablePos = $pos.before(depth)
        tableNode = $pos.node(depth)
        break
      }
    }
    if (tablePos < 0 || cellPos < 0 || !tableNode) return null
    const map = TableMap.get(tableNode as never)
    const relPos = cellPos - (tablePos + 1)
    const colIndex = map.colCount(relPos)
    return { tablePos, colIndex }
  } catch {
    return null
  }
}

/**
 * 列宽拖拽覆盖层——单元格右缘 16px 热区。
 * portal 到 body，坐标为文档空间（absolute+scrollX/Y，对齐原版）。
 */
export function MarkdownTableCellResizer(): JSX.Element | null {
  const editor = useBlockNoteEditor() as unknown as BlockNoteEditor
  const editorDom = useEditorDOMElement(editor)

  const targetRef = useRef<HTMLElement | null>(null)
  const resizerRef = useRef<HTMLDivElement | null>(null)
  const tableRectRef = useRef<DOMRect | null>(null)
  const cellRectRef = useRef<DOMRect | null>(null)
  const cellZoomRef = useRef<number>(1)
  const latestPointerPosRef = useRef<PointerPosition | null>(null)
  const pointerMoveRafRef = useRef<number>(0)
  const pointerStartPosRef = useRef<PointerPosition | null>(null)
  const resizeCleanupRef = useRef<(() => void) | null>(null)

  const [hasTable, setHasTable] = useState(false)
  const [pointerCurrentPos, updatePointerCurrentPos] = useState<PointerPosition | null>(null)
  const [activeCell, updateActiveCell] = useState<ActiveCellInfo | null>(null)
  const [draggingDirection, updateDraggingDirection] = useState<'right' | null>(null)
  const [hoveredDirection, updateHoveredDirection] = useState<'right' | null>(null)

  useEffect(
    () => () => {
      resizeCleanupRef.current?.()
      if (pointerMoveRafRef.current) {
        cancelAnimationFrame(pointerMoveRafRef.current)
        pointerMoveRafRef.current = 0
      }
    },
    []
  )

  const resetState = useCallback(() => {
    if (pointerMoveRafRef.current) {
      cancelAnimationFrame(pointerMoveRafRef.current)
      pointerMoveRafRef.current = 0
    }
    latestPointerPosRef.current = null
    updateActiveCell(null)
    targetRef.current = null
    updateDraggingDirection(null)
    updateHoveredDirection(null)
    pointerStartPosRef.current = null
    tableRectRef.current = null
    cellRectRef.current = null
    cellZoomRef.current = 1
  }, [])

  // 表格存在性跟踪（对齐原版 mutation listener 的 hasTable 门控）
  useEffect(() => {
    const scan = (): void => {
      let found = false
      tableView(editor).state.doc.descendants((node) => {
        if (node.type.name === 'table') {
          found = true
          return false
        }
        return !found
      })
      setHasTable(found)
    }
    scan()
    const events = tiptapEvents(editor)
    events.on('update', scan)
    return () => {
      events.off('update', scan)
    }
  }, [editor])

  useEffect(() => {
    if (!hasTable || !editorDom) return

    const onPointerMove = (event: PointerEvent): void => {
      const target = event.target
      if (!isHTMLElementLike(target)) return

      if (draggingDirection) {
        event.preventDefault()
        event.stopPropagation()
        latestPointerPosRef.current = { x: event.clientX, y: event.clientY }
        if (!pointerMoveRafRef.current) {
          pointerMoveRafRef.current = requestAnimationFrame(() => {
            pointerMoveRafRef.current = 0
            if (latestPointerPosRef.current) {
              updatePointerCurrentPos(latestPointerPosRef.current)
            }
          })
        }
        return
      }
      if (resizerRef.current && resizerRef.current.contains(target)) return

      if (targetRef.current !== target) {
        targetRef.current = target
        const cellElem = target.closest('td, th')
        if (cellElem && isHTMLElementLike(cellElem) && editorDom.contains(cellElem)) {
          const tableElem = cellElem.closest('table')
          if (!tableElem) return
          tableRectRef.current = tableElem.getBoundingClientRect()
          cellRectRef.current = (cellElem as HTMLElement).getBoundingClientRect()
          cellZoomRef.current = computeZoomLevel(cellElem)
          const next = { elem: cellElem as HTMLElement }
          updateActiveCell((prev) => (prev?.elem === next.elem ? prev : next))
        } else {
          resetState()
        }
      }
    }

    const onPointerDown = (event: PointerEvent): void => {
      // 触摸设备按下即触发 hover 定位（原版语义）
      if (event.pointerType === 'touch') {
        onPointerMove(event)
      }
    }

    const resizerContainer = resizerRef.current
    return mergeUnsubscribes(
      listen(editorDom, 'pointerdown', onPointerDown as EventListener),
      listen(editorDom, 'pointermove', onPointerMove as EventListener),
      resizerContainer
        ? listen(resizerContainer, 'pointermove', onPointerMove as EventListener, { capture: true })
        : () => {}
    )
  }, [activeCell, draggingDirection, editor, editorDom, resetState, hasTable])

  const applyColumnResize = useCallback(
    (widthChange: number) => {
      if (!activeCell) return
      const view = tableView(editor)
      const ctx = cellContextFromDom(view, activeCell.elem)
      if (!ctx) return
      const widths = readColumnWidthsAt(view.state as never, ctx.tablePos)
      const cellRect = cellRectRef.current
      const zoom = cellZoomRef.current || 1
      // 基线：已写 colwidth 读数优先；无 colwidth 时按当前渲染宽度（去 zoom）起步，
      // 避免首拖从 MIN_COLUMN_WIDTH 起跳的视觉跳变（原版 colWidths 恒有默认值的
      // 初始化行为在新内核不存在——见交付报告偏差）
      const base = widths?.[ctx.colIndex] ?? (cellRect ? Math.max(cellRect.width / zoom, 0) : 0)
      setTableColumnWidthAt(editor, ctx.tablePos, ctx.colIndex, base + widthChange)
    },
    [activeCell, editor]
  )

  const pointerUpHandler = useCallback(
    (): ((event: PointerEvent) => void) => {
      return (event: PointerEvent) => {
        event.preventDefault()
        event.stopPropagation()
        if (!activeCell) return
        if (pointerStartPosRef.current) {
          const { x } = pointerStartPosRef.current
          // 取消挂起 rAF 前先同步冲刷末帧指针坐标，确保落点与最终释放位置一致（原版语义）
          const finalPos = { x: event.clientX, y: event.clientY }
          latestPointerPosRef.current = finalPos
          if (pointerMoveRafRef.current) {
            cancelAnimationFrame(pointerMoveRafRef.current)
            pointerMoveRafRef.current = 0
          }
          updatePointerCurrentPos(finalPos)

          const zoom = computeZoomLevel(event.target as Element)
          const widthChange = (finalPos.x - x) / zoom
          applyColumnResize(widthChange)

          resetState()
          resizeCleanupRef.current?.()
          resizeCleanupRef.current = null
        }
      }
    },
    [activeCell, applyColumnResize, resetState]
  )

  const toggleResize = useCallback(
    (): PointerEventHandler<HTMLDivElement> =>
      (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (!activeCell) return

        pointerStartPosRef.current = { x: event.clientX, y: event.clientY }
        updatePointerCurrentPos(pointerStartPosRef.current)
        updateDraggingDirection('right')

        resizeCleanupRef.current?.()
        resizeCleanupRef.current = listen(
          activeCell.elem.ownerDocument,
          'pointerup',
          pointerUpHandler() as EventListener
        )
      },
    [activeCell, pointerUpHandler]
  )

  const getResizerStyle = useCallback((): CSSProperties | null => {
    const cellRect = cellRectRef.current
    if (!activeCell || !cellRect) return null
    const { height, width, top, left } = cellRect
    const zoom = cellZoomRef.current
    const zoneWidth = 16 // 热区宽度（对齐原版）
    const style: CSSProperties = {
      backgroundColor: 'transparent',
      cursor: 'col-resize',
      height: `${height}px`,
      left: `${window.scrollX + left + width - zoneWidth / 2}px`,
      top: `${window.scrollY + top}px`,
      width: `${zoneWidth}px`
    }

    const tableRect = tableRectRef.current

    if (draggingDirection && pointerCurrentPos && tableRect) {
      // 拖拽中：全表高蓝色指示条跟随指针（对齐原版）
      style.top = `${window.scrollY + tableRect.top}px`
      style.left = `${window.scrollX + pointerCurrentPos.x / zoom}px`
      style.width = '3px'
      style.height = `${tableRect.height}px`
      style.backgroundColor = '#adf'
      style.mixBlendMode = 'unset'
    } else if (!draggingDirection && hoveredDirection === 'right') {
      // 悬停：单元格右缘 2px 高亮线（对齐原版渐变中线画法）
      const halfZoneWidth = zoneWidth / 2
      const highlightWidth = 2
      const highlightStart = halfZoneWidth - highlightWidth / 2
      style.backgroundImage = `linear-gradient(90deg, transparent ${highlightStart}px, ${ACTIVE_RESIZER_COLOR} ${highlightStart}px, ${ACTIVE_RESIZER_COLOR} ${
        highlightStart + highlightWidth
      }px, transparent ${highlightStart + highlightWidth}px)`
      style.mixBlendMode = 'unset'
      if (tableRect) {
        style.top = `${window.scrollY + tableRect.top}px`
        style.height = `${tableRect.height}px`
      }
    }

    return style
  }, [activeCell, draggingDirection, hoveredDirection, pointerCurrentPos])

  const handlePointerEnter = useCallback((): PointerEventHandler<HTMLDivElement> => {
    return () => {
      if (!draggingDirection) {
        updateHoveredDirection('right')
      }
    }
  }, [draggingDirection])

  const handlePointerLeave = useCallback(() => {
    if (!draggingDirection) {
      updateHoveredDirection(null)
    }
  }, [draggingDirection])

  if (!editor.isEditable) return null

  const resizerStyle = getResizerStyle()

  return createPortal(
    <div ref={resizerRef}>
      {activeCell != null && resizerStyle != null && (
        <div
          className="TableCellResizer__resizer TableCellResizer__ui"
          style={resizerStyle}
          onPointerEnter={handlePointerEnter()}
          onPointerLeave={handlePointerLeave}
          onPointerDown={toggleResize()}
        />
      )}
    </div>,
    document.body
  )
}

// —————————————————————————————— 组合出口 ——————————————————————————————

/** 表格交互组合件：操作菜单 + 列宽拖拽（装配层单点挂载） */
export function MarkdownTableInteractions({ anchorElem }: { anchorElem: HTMLElement | null }): JSX.Element {
  return (
    <>
      <MarkdownTableActionMenu anchorElem={anchorElem} />
      <MarkdownTableCellResizer />
    </>
  )
}
