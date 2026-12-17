/**
 * 表格交互 —— BN 原生 tableHandles 管线 + DESIGN token 换皮组件。
 *
 * 语义（对齐 BlockNote 官方交互）：
 * - 行手柄（表格行左缘悬浮）/列手柄（列上缘悬浮）：点击展开操作菜单
 *   （前/后插行、左/右插列、删行/删列/删表七项，与旧菜单能力一致）；
 *   按住手柄可拖拽移动整行/整列（蓝色落点指示线由 core decoration 投影）；
 * - 表格底缘/右缘悬浮出现加行/加列扩展条：点击加一行/列，按住拖拽批量扩展
 *   （负向拖回拽裁掉尾部空行/列）；
 * - 列宽拖拽走 prosemirror-tables 原生 columnResizing（5px 单元格右缘手柄，
 *   colwidth 纯视觉态不回写 markdown——dirty 检测 stripTableColumnWidths 豁免）。
 *
 * 架构依据（实证）：
 * - 拖拽/显隐/定位管线在 @blocknote/core TableHandlesExtension（皮肤无关，
 *   经 TableHandlesController 挂载），react 默认组件才依赖 mantine 皮肤——
 *   故本层重写的是「组件皮」，管线与菜单项命令全部用原生扩展 API；
 * - GFM 无语义的功能（合并/拆分/表头列/单元格底色）由编辑器默认
 *   settings.tables 全 false 自然隐藏，无需定制过滤；
 * - 单元格手柄（tableCellHandle）承载的全部是非 GFM 功能——整体不渲染。
 *
 * 行列操作全部走 prosemirror-tables 命令（PM 事务 → undo history →
 * 同步链 diff 序列化落盘）；末行/末列删除降级为删整块（空 blockContainer
 * 违反 schema，见 tableLogic.shouldDeleteWholeTable）。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type ReactPortal } from 'react'
import { createPortal } from 'react-dom'
import { TableHandlesController, useBlockNoteEditor, useEditorState, useExtension, useExtensionState } from '@blocknote/react'
import { EMPTY_CELL_HEIGHT, EMPTY_CELL_WIDTH, type BlockNoteEditor } from '@blocknote/core'
import { TableHandlesExtension } from '@blocknote/core/extensions'
import { AppIcon } from '../../../icons/AppIcon'
import { useReaderScopeAttributes } from '../darkCanvasContext'
import {
  computeExtendTargetCount,
  readTableShape,
  shouldApplyExtendTarget,
  shouldDeleteWholeTable
} from './tableLogic'

// —————————————————————————————— TableHandles 扩展 API 最小类型 ——————————————————————————————

interface TableHandlesApi {
  rowDragStart(event: { dataTransfer: DataTransfer | null; clientY: number }): void
  colDragStart(event: { dataTransfer: DataTransfer | null; clientX: number }): void
  dragEnd(): void
  freezeHandles(): void
  unfreezeHandles(): void
  getCellsAtRowHandle(block: unknown, row: number): { cell: { colspan?: number; rowspan?: number } }[]
  getCellsAtColumnHandle(block: unknown, col: number): { cell: { colspan?: number; rowspan?: number } }[]
  addRowOrColumn(
    index: number,
    direction:
      | { orientation: 'row'; side: 'above' | 'below' }
      | { orientation: 'column'; side: 'left' | 'right' }
  ): void
  removeRowOrColumn(index: number, direction: 'row' | 'column'): boolean
  cropEmptyRowsOrColumns(block: unknown, removeEmpty: 'columns' | 'rows'): { cells: unknown[] }[]
  addRowsOrColumns(block: unknown, addType: 'columns' | 'rows', numToAdd: number): { cells: unknown[] }[]
}

interface TableHandleStateLike {
  block?: {
    id: string
    type: string
    content?: {
      rows: { cells: unknown[] }[]
    }
  }
  rowIndex?: number
  colIndex?: number
}

function useTableHandlesApi(): TableHandlesApi {
  return useExtension(TableHandlesExtension as never) as unknown as TableHandlesApi
}

// —————————————————————————————— 手柄菜单 ——————————————————————————————

function listen(target: EventTarget, type: string, listener: EventListener, options?: AddEventListenerOptions): () => void {
  target.addEventListener(type, listener, options)
  return () => target.removeEventListener(type, listener, options)
}

interface HandleMenuProps {
  editor: BlockNoteEditor
  handles: TableHandlesApi
  orientation: 'row' | 'column'
  anchorRect: DOMRect
  onClose: () => void
}

/**
 * 手柄操作菜单（portal 到 body，fixed 定位 + 边缘翻转，与项目其他浮层同套惯例）。
 * 五项：前/后插行 或 左/右插列（按手柄朝向）、删行/删列、删除表格。
 */
function TableHandleMenuContent({ editor, handles, orientation, anchorRect, onClose }: HandleMenuProps): ReactPortal {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const readerAttributes = useReaderScopeAttributes()
  const block = useExtensionState(TableHandlesExtension as never, {
    selector: (state: TableHandleStateLike | undefined) => state?.block
  } as never) as TableHandleStateLike['block']
  const targetIndex = useExtensionState(TableHandlesExtension as never, {
    selector: (state: TableHandleStateLike | undefined) =>
      orientation === 'row' ? state?.rowIndex : state?.colIndex
  } as never) as number | undefined

  // useLayoutEffect：绘制前完成定位，避免菜单在锚点旁闪现后瞬移
  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    menu.style.opacity = '1'
    const menuRect = menu.getBoundingClientRect()
    const margin = 5
    // 行手柄在表格左侧：菜单向右展开；列手柄在上方：同样向右展开，右溢出时翻左
    let leftPosition = anchorRect.right + margin
    if (leftPosition + menuRect.width > window.innerWidth) {
      const flipped = anchorRect.left - menuRect.width - margin
      leftPosition = flipped < 0 ? margin : flipped
    }
    let topPosition = anchorRect.top
    if (topPosition + menuRect.height > window.innerHeight) {
      topPosition = Math.max(margin, anchorRect.bottom - menuRect.height)
    }
    menu.style.left = `${leftPosition + window.scrollX}px`
    menu.style.top = `${topPosition + window.scrollY}px`
  }, [anchorRect])

  useEffect(() => {
    const unsubs: (() => void)[] = []
    const onPointerDown = (event: PointerEvent): void => {
      if (menuRef.current && event.target instanceof Node && !menuRef.current.contains(event.target)) {
        onClose()
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    unsubs.push(listen(window, 'pointerdown', onPointerDown as EventListener, { capture: true }))
    // capture 必选项：菜单打开时焦点落在 floating-ui 手柄浮层包装 div 上，
    // 其 useDismiss 在 target 处对 Escape stopPropagation（且该 dismiss 对我们
    // 是 no-op——open 由组件自控）——冒泡监听永远收不到，必须在捕获阶段先摘走
    unsubs.push(listen(window, 'keydown', onKeyDown as EventListener, { capture: true }))
    // 手柄随滚动隐藏（controller whileElementsMounted）→ 菜单锚点失效，同步关闭
    unsubs.push(listen(window, 'scroll', () => onClose(), { capture: true, passive: true }))
    return () => {
      for (const unsub of unsubs) unsub()
    }
  }, [onClose])

  const runInsert = useCallback(
    (side: 'above' | 'below' | 'left' | 'right'): void => {
      if (targetIndex === undefined) return
      if (orientation === 'row') {
        handles.addRowOrColumn(targetIndex, { orientation: 'row', side: side === 'above' ? 'above' : 'below' })
      } else {
        handles.addRowOrColumn(targetIndex, { orientation: 'column', side: side === 'left' ? 'left' : 'right' })
      }
      onClose()
    },
    [handles, orientation, targetIndex, onClose]
  )

  const runDeleteRowOrColumn = useCallback((): void => {
    if (targetIndex === undefined || !block) return
    const shape = readTableShape(block)
    // 末行/末列（或 1×1 唯一单元格）：prosemirror-tables 删行列会留下违反 schema 的
    // 空 blockContainer——降级为删整块
    if (shape && shouldDeleteWholeTable(shape, orientation)) {
      editor.removeBlocks([block as never])
    } else {
      handles.removeRowOrColumn(targetIndex, orientation)
    }
    onClose()
  }, [editor, handles, orientation, targetIndex, block, onClose])

  const runDeleteTable = useCallback((): void => {
    if (!block) return
    editor.removeBlocks([block as never])
    onClose()
  }, [editor, block, onClose])

  const itemClass =
    'w-full text-left px-3 py-2 text-sm text-text-primary hover:bg-black/5 reader-dark:hover:bg-white/5 transition-colors'
  const dividerClass = 'my-1 border-t border-black/5 reader-dark:border-white/5'

  const insertLabels: [string, 'above' | 'below' | 'left' | 'right'][] =
    orientation === 'row'
      ? [
          ['在上方插入行', 'above'],
          ['在下方插入行', 'below']
        ]
      : [
          ['在左侧插入列', 'left'],
          ['在右侧插入列', 'right']
        ]

  return createPortal(
    <div
      ref={menuRef}
      {...readerAttributes}
      className="fixed z-popover w-48 py-1 md-solid-menu rounded-xl opacity-0"
      style={{ top: -10000, left: -10000 }}
      role="menu"
    >
      {insertLabels.map(([label, side]) => (
        <button key={side} type="button" className={itemClass} onClick={() => runInsert(side)}>
          {label}
        </button>
      ))}
      <div className={dividerClass} />
      <button type="button" className={itemClass} onClick={runDeleteRowOrColumn}>
        {orientation === 'row' ? '删除行' : '删除列'}
      </button>
      <button type="button" className={itemClass} onClick={runDeleteTable}>
        删除表格
      </button>
    </div>,
    document.body
  )
}

// —————————————————————————————— 行/列手柄 ——————————————————————————————

/**
 * 行/列拖拽手柄（TableHandlesController 的 tableHandle 换皮组件）。
 * 形态对齐侧菜单 chip：白底细边轻影圆角，悬停加深；点击开菜单、按住拖拽移动。
 * 拖拽逻辑（拖动中落点指示线 + drop 后行列重排）全部由 core 扩展承担——
 * 组件只把 HTML5 drag 事件转发给 rowDragStart/colDragStart/dragEnd。
 * 注意不得在 mousedown 上 preventDefault（会抑制 HTML5 拖拽启动，侧菜单实证）。
 */
function MarkdownTableHandle({
  orientation,
  hideOtherElements
}: {
  orientation: 'row' | 'column'
  hideOtherElements: (hide: boolean) => void
}): JSX.Element | null {
  const editor = useBlockNoteEditor() as unknown as BlockNoteEditor
  const handles = useTableHandlesApi()
  const state = useExtensionState(TableHandlesExtension as never, {
    selector: (raw: TableHandleStateLike | undefined) => raw
  } as never) as TableHandleStateLike | undefined
  const isEditable = useEditorState({
    editor: editor as never,
    selector: (snapshot: { editor?: { isEditable?: boolean } | null }) => snapshot.editor?.isEditable ?? false
  } as never) as boolean

  const [dragging, setDragging] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuAnchor, setMenuAnchor] = useState<DOMRect | null>(null)
  const handleRef = useRef<HTMLDivElement | null>(null)

  const closeMenu = useCallback((): void => {
    setMenuOpen(false)
    setMenuAnchor(null)
  }, [])

  // 菜单开闭与手柄冻结联动：开菜单期间指针移出表格时手柄不得隐藏（对齐 BN 原生 onOpenChange）
  useEffect(() => {
    if (!menuOpen) return
    handles.freezeHandles()
    hideOtherElements(true)
    return () => {
      handles.unfreezeHandles()
      hideOtherElements(false)
    }
  }, [menuOpen, handles, hideOtherElements])

  // 手柄目标行列变化（hover 迁移）时关闭菜单——防止菜单对错位的手柄操作
  const targetKey = `${state?.rowIndex ?? -1}:${state?.colIndex ?? -1}`
  const prevTargetKey = useRef<string | null>(null)
  useEffect(() => {
    if (prevTargetKey.current !== null && prevTargetKey.current !== targetKey) {
      closeMenu()
    }
    prevTargetKey.current = targetKey
  }, [targetKey, closeMenu])

  if (!state?.block || state.block.type !== 'table' || !isEditable) return null

  const block = state.block
  const index = orientation === 'row' ? state.rowIndex : state.colIndex
  const cells =
    index === undefined
      ? []
      : orientation === 'row'
        ? handles.getCellsAtRowHandle(block, index)
        : handles.getCellsAtColumnHandle(block, index)
  // 含合并单元格的行/列不可拖拽（GFM 表格永远无合并，此判定为防御性兜底，对齐 BN 原生语义）
  const draggable =
    cells.length > 0 &&
    cells.every(({ cell }) =>
      orientation === 'column' ? (cell.colspan ?? 1) === 1 : (cell.rowspan ?? 1) === 1
    )

  return (
    <>
      <div
        ref={handleRef}
        role="button"
        aria-label={orientation === 'row' ? '行操作菜单，按住拖拽移动行' : '列操作菜单，按住拖拽移动列'}
        draggable={draggable}
        data-mc-table-handle={orientation}
        className={`h-5 w-5 flex items-center justify-center rounded-md border shadow-sm select-none transition-colors ${
          menuOpen || dragging
            ? 'border-black/[0.16] bg-black/[0.06] reader-dark:border-white/25 reader-dark:bg-white/10'
            : 'border-black/[0.08] bg-white/90 hover:border-black/[0.14] hover:bg-white reader-dark:border-white/10 reader-dark:bg-gray-800/90 reader-dark:hover:border-white/20 reader-dark:hover:bg-gray-800'
        } ${draggable ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'}`}
        onClick={() => {
          if (menuOpen) {
            closeMenu()
            return
          }
          const rect = handleRef.current?.getBoundingClientRect()
          if (rect) {
            setMenuAnchor(rect)
            setMenuOpen(true)
          }
        }}
        onDragStart={(event: ReactDragEvent) => {
          closeMenu()
          setDragging(true)
          hideOtherElements(true)
          if (orientation === 'row') {
            handles.rowDragStart({ dataTransfer: event.dataTransfer, clientY: event.clientY })
          } else {
            handles.colDragStart({ dataTransfer: event.dataTransfer, clientX: event.clientX })
          }
        }}
        onDragEnd={() => {
          handles.dragEnd()
          hideOtherElements(false)
          setDragging(false)
        }}
      >
        <span className={orientation === 'column' ? 'rotate-90 flex' : 'flex'}>
          <AppIcon name="drag_indicator" size={14} />
        </span>
      </div>
      {menuOpen && menuAnchor && (
        <TableHandleMenuContent
          editor={editor}
          handles={handles}
          orientation={orientation}
          anchorRect={menuAnchor}
          onClose={closeMenu}
        />
      )}
    </>
  )
}

// —————————————————————————————— 加行/加列扩展条 ——————————————————————————————

/**
 * 表格底缘/右缘扩展条（TableHandlesController 的 extendButton 换皮组件）。
 * 点击加一行/列；按住拖拽批量扩展/裁回（拖拽算术见 tableLogic，
 * 借 BN 默认 ExtendButton 的思想用项目逻辑重写——MPL「借思想不搬代码」惯例）。
 */
function MarkdownTableExtendButton({
  orientation,
  hideOtherElements
}: {
  orientation: 'addOrRemoveRows' | 'addOrRemoveColumns'
  hideOtherElements: (hide: boolean) => void
}): JSX.Element | null {
  const editor = useBlockNoteEditor() as unknown as BlockNoteEditor
  const handles = useTableHandlesApi()
  const block = useExtensionState(TableHandlesExtension as never, {
    selector: (state: TableHandleStateLike | undefined) => state?.block
  } as never) as TableHandleStateLike['block']

  const dragRef = useRef<{
    startPos: number
    originalRows: { cells: unknown[] }[]
    croppedRows: { cells: unknown[] }[]
    moved: boolean
  } | null>(null)
  // 拖拽结束后 mouseup 先于 click 清空 dragRef——moved 标记单独留存，供 click 抑制
  const suppressClickRef = useRef(false)

  const isRows = orientation === 'addOrRemoveRows'
  const unitPx = isRows ? EMPTY_CELL_HEIGHT : EMPTY_CELL_WIDTH
  const axis = isRows ? 'rows' : 'columns'

  const countOf = useCallback(
    (rows: { cells: unknown[] }[]): number => (isRows ? rows.length : rows[0]?.cells.length ?? 0),
    [isRows]
  )

  const onMouseDown = useCallback(
    (event: ReactMouseEvent): void => {
      if (!block?.content) return
      handles.freezeHandles()
      hideOtherElements(true)
      dragRef.current = {
        startPos: isRows ? event.clientY : event.clientX,
        originalRows: block.content.rows,
        croppedRows: handles.cropEmptyRowsOrColumns(block, axis),
        moved: false
      }
      // preventDefault 防按下过程选中单元格文本（扩展条在表格边缘，紧邻 contenteditable）
      event.preventDefault()
    },
    [block, handles, hideOtherElements, isRows, axis]
  )

  // 拖拽过程：window mousemove 实时换算目标计数，updateBlock 批量增删
  useEffect(() => {
    if (!block) return
    const onMove = (event: MouseEvent): void => {
      const drag = dragRef.current
      if (!drag) return
      drag.moved = true
      const pos = isRows ? event.clientY : event.clientX
      const target = computeExtendTargetCount({
        deltaPx: pos - drag.startPos,
        unitPx,
        originalCount: countOf(drag.originalRows),
        croppedCount: countOf(drag.croppedRows)
      })
      // 从编辑器读最新块（拖拽中 updateBlock 已改过 shape，state block 可能滞后一帧）
      const fresh = (editor as unknown as { getBlock(id: string): TableHandleStateLike['block'] }).getBlock(block.id)
      const currentCount = fresh?.content ? countOf(fresh.content.rows) : countOf(drag.originalRows)
      if (!shouldApplyExtendTarget(target, currentCount, countOf(drag.croppedRows))) return
      const bnEditor = editor as unknown as {
        updateBlock(block: unknown, update: unknown): void
        setTextCursorPosition(block: unknown): void
      }
      bnEditor.updateBlock(block, {
        type: 'table',
        content: {
          ...(block.content as object),
          rows: handles.addRowsOrColumns(
            { type: 'table', content: { type: 'tableContent', rows: drag.croppedRows } },
            axis,
            target - countOf(drag.croppedRows)
          )
        }
      })
      bnEditor.setTextCursorPosition(block)
    }
    const onUp = (): void => {
      if (!dragRef.current) return
      suppressClickRef.current = dragRef.current.moved
      dragRef.current = null
      handles.unfreezeHandles()
      hideOtherElements(false)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [editor, block, handles, hideOtherElements, isRows, axis, unitPx, countOf])

  const onClick = useCallback((): void => {
    // 拖拽结束伴随的 click 不再加一（moved 由 mousemove 标记）
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    if (!block?.content) return
    const bnEditor = editor as unknown as { updateBlock(block: unknown, update: unknown): void }
    bnEditor.updateBlock(block, {
      type: 'table',
      content: {
        ...(block.content as object),
        rows: handles.addRowsOrColumns(block, axis, 1)
      }
    })
  }, [editor, block, handles, axis])

  if (!block || block.type !== 'table') return null

  return (
    <button
      type="button"
      aria-label={isRows ? '添加行，按住拖拽批量添加' : '添加列，按住拖拽批量添加'}
      data-mc-table-extend={orientation}
      className={`flex items-center justify-center rounded-md border shadow-sm select-none transition-colors border-black/[0.08] bg-white/90 hover:border-black/[0.14] hover:bg-black/[0.04] reader-dark:border-white/10 reader-dark:bg-gray-800/90 reader-dark:hover:border-white/20 reader-dark:hover:bg-gray-800 text-text-secondary hover:text-text-primary ${
        isRows ? 'w-full h-3.5 my-0.5' : 'h-full w-3.5 mx-0.5'
      }`}
      onMouseDown={onMouseDown}
      onClick={onClick}
    >
      <AppIcon name="add" size={12} />
    </button>
  )
}

// —————————————————————————————— 组合出口 ——————————————————————————————

/** 单元格手柄承载的全部是非 GFM 功能（合并/拆分/底色/字色）——整体不渲染 */
function NullTableCellHandle(): null {
  return null
}

/**
 * 表格交互组合件：TableHandlesController + 换皮手柄/扩展条。
 * 显隐/定位/拖拽移动/落点指示线管线全部由 BN 原生扩展与 Controller 承担。
 */
export function MarkdownTableInteractions(): JSX.Element {
  return (
    <TableHandlesController
      tableHandle={MarkdownTableHandle}
      extendButton={MarkdownTableExtendButton}
      tableCellHandle={NullTableCellHandle}
    />
  )
}
