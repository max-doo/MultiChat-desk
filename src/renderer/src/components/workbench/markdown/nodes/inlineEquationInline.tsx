/**
 * inlineEquation 自定义 inline（atom）—— 契约表：content 'none' + props.latex。
 *
 * 渲染与编辑语义：
 * - 行内 chip 形态：KaTeX 行内渲染（displayMode: false），渲染失败回退红色等宽原文；
 * - 双击（或从工具栏插入空公式时）在公式正下方就地展开与块级公式统一的
 *   WorkbenchEquationEditor 编辑卡片，行内公式本体实时刷新预览。
 */
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import type { StyleSchema } from '@blocknote/core'
import type { ReactCustomInlineContentRenderProps } from '@blocknote/react'
import { createReactInlineContentSpec } from '@blocknote/react'
import { TextSelection } from '@tiptap/pm/state'
import { useSurfaceActive } from '../../../../store/workbenchPaneContext'
import WorkbenchEquationEditor from '../../WorkbenchEquationEditor'
import { consumeInlineEquationAutoEdit } from './equationEditBus'
import { renderKatex } from './katexRender'

export const inlineEquationConfig = {
  type: 'inlineEquation' as const,
  propSchema: {
    latex: { default: '' }
  },
  content: 'none' as const
}

interface InlinePmView {
  state: {
    doc: {
      content: { size: number }
      nodeAt: (pos: number) => {
        type: { name: string }
        attrs: Record<string, unknown>
        nodeSize: number
      } | null
    }
    tr: {
      setNodeMarkup: (pos: number, type: null, attrs: Record<string, unknown>) => InlinePmTr
      delete: (from: number, to: number) => InlinePmTr
    }
  }
  dispatch: (tr: InlinePmTr) => void
}

interface InlinePmTr {
  doc: { content: { size: number } }
  setSelection: (sel: unknown) => InlinePmTr
}

function getInlinePmView(
  editor: ReactCustomInlineContentRenderProps<typeof inlineEquationConfig, StyleSchema>['editor']
): InlinePmView | null {
  const tt = (editor as unknown as { _tiptapEditor?: { view?: InlinePmView } })._tiptapEditor
  return tt?.view?.state ? tt.view : null
}

export function InlineEquationRender(
  props: ReactCustomInlineContentRenderProps<typeof inlineEquationConfig, StyleSchema>
): JSX.Element {
  const persistedLatex = props.inlineContent.props.latex
  const editable = props.editor.isEditable
  const surfaceActive = useSurfaceActive()

  const spanRef = useRef<HTMLSpanElement | null>(null)
  const isNewRef = useRef(false)
  const lastValidHtmlRef = useRef<string | null>(null)

  const [isEditing, setIsEditing] = useState(false)
  const [draftLatex, setDraftLatex] = useState(persistedLatex)
  const draftRef = useRef(draftLatex)
  draftRef.current = draftLatex

  const openEditor = useCallback(
    (isNew: boolean) => {
      if (!editable) return
      isNewRef.current = isNew
      draftRef.current = persistedLatex
      setDraftLatex(persistedLatex)
      lastValidHtmlRef.current = persistedLatex ? renderKatex(persistedLatex, false).html : null
      setIsEditing(true)
    },
    [editable, persistedLatex]
  )

  // 工具栏插入空行内公式后自动打开编辑卡片
  useEffect(() => {
    if (!editable || persistedLatex !== '') return
    if (consumeInlineEquationAutoEdit(props.editor)) {
      openEditor(true)
    }
  }, [editable, persistedLatex, props.editor, openEditor])

  const commitEquation = useCallback(
    (next: string, { refocusEditor }: { refocusEditor: boolean }) => {
      setIsEditing(false)
      isNewRef.current = false
      const view = getInlinePmView(props.editor)
      const pos = props.getPos()
      if (!view || typeof pos !== 'number') return
      const node = view.state.doc.nodeAt(pos)
      if (!node || node.type.name !== 'inlineEquation') return

      if (next !== persistedLatex) {
        let tr = view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, latex: next })
        if (refocusEditor) {
          const afterPos = Math.min(pos + node.nodeSize, tr.doc.content.size)
          tr = tr.setSelection(TextSelection.create(tr.doc as never, afterPos))
        }
        view.dispatch(tr)
      } else if (refocusEditor) {
        const afterPos = Math.min(pos + node.nodeSize, view.state.doc.content.size)
        const tr = view.state.tr as unknown as InlinePmTr
        view.dispatch(tr.setSelection(TextSelection.create(view.state.doc as never, afterPos)))
      }

      if (refocusEditor) {
        props.editor.focus()
      }
    },
    [persistedLatex, props]
  )

  const clearEquation = useCallback(
    ({ refocusEditor }: { refocusEditor: boolean }) => {
      setIsEditing(false)
      isNewRef.current = false
      const view = getInlinePmView(props.editor)
      const pos = props.getPos()
      if (!view || typeof pos !== 'number') return
      const node = view.state.doc.nodeAt(pos)
      if (!node || node.type.name !== 'inlineEquation') return

      let tr = view.state.tr.delete(pos, pos + node.nodeSize)
      if (refocusEditor) {
        const caretPos = Math.min(pos, tr.doc.content.size)
        tr = tr.setSelection(TextSelection.create(tr.doc as never, caretPos))
      }
      view.dispatch(tr)
      if (refocusEditor) {
        props.editor.focus()
      }
    },
    [props]
  )

  const cancelEdit = useCallback(() => {
    setIsEditing(false)
    const wasNewEmpty = isNewRef.current && !persistedLatex
    isNewRef.current = false
    if (wasNewEmpty) {
      clearEquation({ refocusEditor: true })
      return
    }
    const view = getInlinePmView(props.editor)
    const pos = props.getPos()
    if (view && typeof pos === 'number') {
      const node = view.state.doc.nodeAt(pos)
      if (node) {
        const afterPos = Math.min(pos + node.nodeSize, view.state.doc.content.size)
        const tr = view.state.tr as unknown as InlinePmTr
        view.dispatch(tr.setSelection(TextSelection.create(view.state.doc as never, afterPos)))
      }
    }
    props.editor.focus()
  }, [persistedLatex, clearEquation, props])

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

  const handleDoubleClick = (event: ReactMouseEvent<HTMLSpanElement>): void => {
    if (!editable) return
    event.preventDefault()
    event.stopPropagation()
    openEditor(false)
  }

  const activeSource = isEditing ? draftLatex.trim() : persistedLatex
  const rendered = activeSource ? renderKatex(activeSource, false) : { html: null, error: null }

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

  return (
    <>
      <span
        ref={spanRef}
        onMouseDown={(event) => {
          if (editable && event.detail >= 2) {
            event.preventDefault()
          }
        }}
        onDoubleClick={handleDoubleClick}
        className={`workbench-equation workbench-equation-inline relative cursor-default rounded px-0.5 select-none transition-colors hover:bg-black/5 reader-dark:hover:bg-white/5 ${
          isEditing ? 'mc-equation-inline-editing' : ''
        }`}
        title={rendered.error ? `公式语法错误: ${rendered.error}` : undefined}
      >
        {!activeSource ? (
          <span className="font-mono text-caption text-text-secondary/70">LaTeX</span>
        ) : previewHtml !== null ? (
          // KaTeX renderToString 输出为可信结构（KaTeX 自身转义输入文本）
          <span dangerouslySetInnerHTML={{ __html: previewHtml }} />
        ) : (
          <span className="font-mono text-sm text-red-500 reader-dark:text-red-400">{activeSource}</span>
        )}
      </span>

      {isEditing && (
        <WorkbenchEquationEditor
          anchorElement={spanRef.current}
          initialEquation={persistedLatex}
          inline={true}
          matchAnchorWidth={false}
          showPreview={false}
          onChange={setDraftLatex}
          error={rendered.error}
          onApply={commitEquation}
          onClear={clearEquation}
          onCancel={cancelEdit}
        />
      )}
    </>
  )
}

export const inlineEquationInlineSpec = createReactInlineContentSpec(inlineEquationConfig, {
  render: InlineEquationRender
})
