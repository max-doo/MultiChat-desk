/**
 * equationBlock 自定义块 —— 契约表：content 'plain'（LaTeX 原文为块内纯文本）。
 *
 * 交互与渲染语义：
 * - 单击选中整个公式块（蓝色边框高亮，不弹出编辑框）；
 * - 选中态按 Enter 在下方新建段落，Backspace/Delete 直接删除整块，
 *   Arrow 键移出到相邻块，Esc 取消选中；
 * - 双击（或插入空公式块时）在块正下方就地展开统一公式编辑卡片（WorkbenchEquationEditor），
 *   上方公式本体实时渲染 KaTeX 预览；
 * - 隐藏保留 `contentRef` DOM 挂载，确保 ProseMirror contentDOM 与撤销历史/序列化契约稳定。
 */
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { plainContentToString } from '@blocknote/core'
import type { ReactCustomBlockRenderProps } from '@blocknote/react'
import { createReactBlockSpec } from '@blocknote/react'
import { AppIcon } from '../../../icons/AppIcon'
import { useSurfaceActive } from '../../../../store/workbenchPaneContext'
import WorkbenchEquationEditor from '../../WorkbenchEquationEditor'
import {
  clearBlockSelection,
  deleteSelectedBlockById,
  insertParagraphAfterBlock,
  isBlockSelectedInEditor,
  isKeyboardEventOwnedByEditor,
  moveCursorAdjacentToBlock,
  readSingleSelectedBlockId,
  selectSingleBlockById
} from '../core/blockSelection'
import {
  consumeEquationBlockEdit,
  subscribeEquationBlockEdit
} from './equationEditBus'
import { renderKatex } from './katexRender'

export const equationBlockConfig = {
  type: 'equationBlock' as const,
  propSchema: {},
  content: 'plain' as const
}

interface EquationSelectionState {
  inSelection: boolean
  isSingle: boolean
  isCursorInside: boolean
}

function readEquationSelectionState(
  editor: ReactCustomBlockRenderProps<typeof equationBlockConfig>['editor'],
  blockId: string
): EquationSelectionState {
  const inSelection = isBlockSelectedInEditor(editor, blockId)
  const isSingle = inSelection && readSingleSelectedBlockId(editor) === blockId
  let isCursorInside = false
  if (!inSelection) {
    try {
      isCursorInside = editor.getTextCursorPosition().block.id === blockId
    } catch {
      isCursorInside = false
    }
  }
  return { inSelection, isSingle, isCursorInside }
}

export function EquationBlockRender(
  props: ReactCustomBlockRenderProps<typeof equationBlockConfig>
): JSX.Element {
  const persistedLatex = plainContentToString(props.block.content).trim()
  const editable = props.editor.isEditable
  const surfaceActive = useSurfaceActive()

  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null)
  const isNewRef = useRef(false)
  const lastValidHtmlRef = useRef<string | null>(null)

  const [isEditing, setIsEditing] = useState(false)
  const [draftLatex, setDraftLatex] = useState(persistedLatex)
  const draftRef = useRef(draftLatex)
  draftRef.current = draftLatex

  const [selectionState, setSelectionState] = useState<EquationSelectionState>(() =>
    readEquationSelectionState(props.editor, props.block.id)
  )

  const openEditor = useCallback(
    (isNew: boolean) => {
      if (!editable) return
      isNewRef.current = isNew
      draftRef.current = persistedLatex
      setDraftLatex(persistedLatex)
      lastValidHtmlRef.current = persistedLatex ? renderKatex(persistedLatex, true).html : null
      selectSingleBlockById(props.editor, props.block.id)
      setIsEditing(true)
    },
    [editable, persistedLatex, props.editor, props.block.id]
  )

  // 订阅块选区变化，同步蓝色选中态
  useEffect(() => {
    const syncSelection = (): void => {
      const next = readEquationSelectionState(props.editor, props.block.id)
      setSelectionState((prev) =>
        prev.inSelection === next.inSelection &&
        prev.isSingle === next.isSingle &&
        prev.isCursorInside === next.isCursorInside
          ? prev
          : next
      )
    }
    syncSelection()
    return props.editor.onSelectionChange(syncSelection)
  }, [props.editor, props.block.id])

  // 插入即编辑：消费挂起请求并监听后续主动打开请求
  useEffect(() => {
    const pending = consumeEquationBlockEdit(props.block.id)
    if (pending) {
      openEditor(pending.isNew)
    }
    return subscribeEquationBlockEdit(props.block.id, (opts) => {
      openEditor(opts.isNew)
    })
  }, [props.block.id, openEditor])

  const commitEquation = useCallback(
    (next: string, { refocusEditor }: { refocusEditor: boolean }) => {
      setIsEditing(false)
      isNewRef.current = false
      if (next !== persistedLatex) {
        props.editor.updateBlock(props.block as never, { content: next } as never)
      }
      if (refocusEditor) {
        requestAnimationFrame(() => {
          selectSingleBlockById(props.editor, props.block.id)
        })
      }
    },
    [persistedLatex, props.editor, props.block]
  )

  const clearEquation = useCallback(
    ({ refocusEditor }: { refocusEditor: boolean }) => {
      setIsEditing(false)
      isNewRef.current = false
      deleteSelectedBlockById(props.editor, props.block.id, { focus: refocusEditor })
    },
    [props.editor, props.block.id]
  )

  const cancelEdit = useCallback(() => {
    setIsEditing(false)
    const wasNewEmpty = isNewRef.current && !persistedLatex
    isNewRef.current = false
    if (wasNewEmpty) {
      deleteSelectedBlockById(props.editor, props.block.id, { focus: true })
      return
    }
    requestAnimationFrame(() => {
      selectSingleBlockById(props.editor, props.block.id)
    })
  }, [persistedLatex, props.editor, props.block.id])

  // 保活视图切隐时自动收口，避免残留 body portal
  useEffect(() => {
    if (surfaceActive || !isEditing) return
    const next = draftRef.current.trim()
    if (!next) {
      clearEquation({ refocusEditor: false })
    } else {
      commitEquation(next, { refocusEditor: false })
    }
  }, [surfaceActive, isEditing, commitEquation, clearEquation])

  // 选中态（非编辑弹窗展开时）键盘交互：Enter 换行、Backspace/Delete 删块、方向键移出、Esc 退出选中
  useEffect(() => {
    if (!surfaceActive || isEditing) return
    if (!selectionState.isSingle && !selectionState.isCursorInside) return

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      if (event.isComposing || event.key === 'Process') return
      if (!isKeyboardEventOwnedByEditor(props.editor, event, { excludeInteractiveChildren: true })) {
        return
      }

      if (event.key === 'Backspace' || event.key === 'Delete') {
        if (!editable) return
        event.preventDefault()
        event.stopImmediatePropagation()
        deleteSelectedBlockById(props.editor, props.block.id)
        return
      }

      if (event.key === 'Enter') {
        if (!editable) return
        event.preventDefault()
        event.stopImmediatePropagation()
        insertParagraphAfterBlock(props.editor, props.block.id)
        return
      }

      if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
        event.preventDefault()
        event.stopImmediatePropagation()
        moveCursorAdjacentToBlock(props.editor, props.block.id, 'prev')
        return
      }

      if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
        event.preventDefault()
        event.stopImmediatePropagation()
        moveCursorAdjacentToBlock(props.editor, props.block.id, 'next')
        return
      }

      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        clearBlockSelection(props.editor, props.block.id)
        return
      }

      // 阻止在选中态下直接键入字符污染隐藏 contentRef
      if (editable && (event.key.length === 1 || event.key === 'Tab')) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }

    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [
    surfaceActive,
    isEditing,
    selectionState.isSingle,
    selectionState.isCursorInside,
    editable,
    props.editor,
    props.block.id
  ])

  const handleMouseDown = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('button')) return
    pointerDownPosRef.current = { x: event.clientX, y: event.clientY }
    if (!selectionState.inSelection || event.detail >= 2) {
      event.preventDefault()
    }
  }

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const downPos = pointerDownPosRef.current
    pointerDownPosRef.current = null
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('button')) return
    if (downPos && Math.hypot(event.clientX - downPos.x, event.clientY - downPos.y) > 6) {
      return
    }
    selectSingleBlockById(props.editor, props.block.id)
  }

  const handleDoubleClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (!editable) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('button')) return
    event.preventDefault()
    event.stopPropagation()
    openEditor(false)
  }

  const activeSource = isEditing ? draftLatex.trim() : persistedLatex
  const rendered = activeSource ? renderKatex(activeSource, true) : { html: null, error: null }

  if (isEditing) {
    if (!activeSource) {
      lastValidHtmlRef.current = null
    } else if (rendered.html !== null) {
      lastValidHtmlRef.current = rendered.html
    }
  }

  const previewHtml =
    rendered.html !== null
      ? rendered.html
      : isEditing
        ? lastValidHtmlRef.current
        : null

  const isHighlighted = selectionState.inSelection || selectionState.isCursorInside || isEditing

  return (
    <div
      ref={wrapperRef}
      onMouseDown={handleMouseDown}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      data-block-selected={isHighlighted ? 'true' : undefined}
      className={`mc-equation-block workbench-equation workbench-equation-block group relative my-2 px-4 py-3 ${
        isHighlighted ? 'mc-equation-block-selected' : ''
      }`}
    >
      {/* 隐藏保留 contentDOM 挂载，维持 plain 内容块与 ProseMirror 节点视图的同步契约 */}
      <pre ref={props.contentRef} className="mc-equation-hidden-source" aria-hidden="true" />

      {editable && !isEditing && (
        <button
          type="button"
          contentEditable={false}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.stopPropagation()
            openEditor(false)
          }}
          title="双击或点击编辑公式"
          className="absolute top-1.5 right-1.5 flex items-center gap-1 rounded-md border border-black/10 bg-white/90 px-2 py-0.5 text-caption text-text-secondary opacity-0 shadow-sm transition-opacity group-hover:opacity-100 hover:text-text-primary reader-dark:border-white/10 reader-dark:bg-neutral-800/90"
        >
          <AppIcon name="edit" size={12} />
          <span>编辑</span>
        </button>
      )}

      {!activeSource ? (
        <div
          contentEditable={false}
          className="flex items-center justify-center py-1 text-label text-text-secondary/75 select-none"
        >
          {editable ? '双击输入 LaTeX 公式' : '空公式'}
        </div>
      ) : previewHtml !== null ? (
        <div
          contentEditable={false}
          className="overflow-x-auto text-center text-text-primary"
          dangerouslySetInnerHTML={{ __html: previewHtml }}
        />
      ) : (
        <div
          contentEditable={false}
          className="overflow-x-auto text-center font-mono text-sm text-red-500 reader-dark:text-red-400"
          title={rendered.error ? `公式语法错误: ${rendered.error}` : undefined}
        >
          {activeSource}
        </div>
      )}

      {isEditing && (
        <WorkbenchEquationEditor
          anchorElement={wrapperRef.current}
          initialEquation={persistedLatex}
          inline={false}
          matchAnchorWidth={true}
          showPreview={false}
          onChange={setDraftLatex}
          error={rendered.error}
          onApply={commitEquation}
          onClear={clearEquation}
          onCancel={cancelEdit}
        />
      )}
    </div>
  )
}

export const equationBlockSpec = createReactBlockSpec(equationBlockConfig, {
  meta: {
    code: true,
    defining: true,
    isolating: false,
    highlight: () => 'latex'
  },
  experimental_keyboard: {
    enter: 'split',
    splitKeepsType: false,
    shiftEnter: 'line-break',
    resetsTo: { type: 'paragraph' }
  },
  render: EquationBlockRender
})
