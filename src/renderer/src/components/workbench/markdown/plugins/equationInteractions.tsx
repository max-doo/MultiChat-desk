/**
 * 公式交互族 —— 移植自 Lexical 版 WorkbenchEquationNode 的编辑弹层交互与
 * WorkbenchEquationEditor（KaTeX 实时预览 + LaTeX 输入）。
 *
 * 逐字移植的语义：
 * - 双击 equationBlock / inlineEquation 打开编辑弹层；Enter 保存 / Esc 取消 /
 *   点击外部关闭；textarea 内 `isComposing` 时 Enter 不提交（IME 保护）；
 * - 清空保存 / 「清除」按钮删除节点（onClear 语义）；
 * - 渲染失败回显源码 + 语法错误提示，不中断输入。
 *
 * 实现差异（新内核模型驱动）：inlineEquation 是原子 inline——更新经
 * PM setNodeMarkup、删除经 tr.delete；equationBlock 是 plain 内容块——
 * 更新经 editor.updateBlock(content: string)、删除经 editor.removeBlocks。
 * 空公式删除键删节点由内核原子/块默认删除语义覆盖（BN 原子 inline 选中态
 * Backspace 删除节点；空 plain 块行首 Backspace 塌缩删除），与 Lexical 节点
 * 选中删除语义等价，不另设处理器。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useBlockNoteEditor, useEditorDOMElement } from '@blocknote/react'
import katex from 'katex'
import { AppIcon } from '../../../icons/AppIcon'
import { closestInlineWrapper, posAtDomElement, readInlineProp } from './domUtils'
import { useIsMarkdownDarkCanvas } from '../darkCanvasContext'

const POPOVER_WIDTH = 420
const VIEWPORT_MARGIN = 8
const ANCHOR_GAP = 6
const ESTIMATED_HEIGHT = 220

interface EquationEditState {
  kind: 'inline' | 'block'
  /** inline：PM 节点位置；block：BN 块 id */
  pos?: number
  blockId?: string
  latex: string
  anchorRect: DOMRect
}

export function MarkdownEquationInteractions(): JSX.Element | null {
  const editor = useBlockNoteEditor()
  const editorDom = useEditorDOMElement(editor)
  const [editing, setEditing] = useState<EquationEditState | null>(null)

  useEffect(() => {
    if (!editorDom) return
    const root = editorDom

    const tt = editor._tiptapEditor as unknown as {
      view: {
        state: {
          doc: {
            nodeAt: (pos: number) => {
              type: { name: string }
              attrs: Record<string, unknown>
              nodeSize: number
            } | null
          }
        }
        posAtDOM: (node: Node, offset: number) => number
      }
    }

    const openInlineEditor = (wrapper: HTMLElement): void => {
      const pos = posAtDomElement(tt.view, wrapper)
      if (pos === null) return
      const latex = readInlineProp(wrapper, 'latex') ?? ''
      setEditing({
        kind: 'inline',
        pos,
        latex,
        anchorRect: wrapper.getBoundingClientRect()
      })
    }

    const openBlockEditor = (blockEl: HTMLElement): void => {
      const blockContainer = blockEl.closest('[data-id]')
      const blockId = blockContainer?.getAttribute('data-id') ?? ''
      if (!blockId) return
      const block = (editor.document as unknown as Array<{ id: string; type: string; content?: unknown }>)
        .find((candidate) => candidate.id === blockId)
      if (!block || block.type !== 'equationBlock') return
      const content = block.content
      let latex = ''
      if (typeof content === 'string') {
        latex = content
      } else if (Array.isArray(content)) {
        latex = content
          .map((inline) => (inline as { text?: string }).text ?? '')
          .join('')
      }
      setEditing({
        kind: 'block',
        blockId,
        latex: latex.trim(),
        anchorRect: blockEl.getBoundingClientRect()
      })
    }

    const handleDoubleClick = (event: MouseEvent): void => {
      const target = event.target
      const inlineWrapper = closestInlineWrapper(target, 'inlineEquation', root)
      if (inlineWrapper) {
        event.preventDefault()
        event.stopPropagation()
        openInlineEditor(inlineWrapper)
        return
      }
      if (!(target instanceof Element)) return
      const equationEl = target.closest('.workbench-equation-block')
      if (equationEl instanceof HTMLElement && root.contains(equationEl)) {
        event.preventDefault()
        event.stopPropagation()
        openBlockEditor(equationEl)
      }
    }

    root.addEventListener('dblclick', handleDoubleClick)
    return () => root.removeEventListener('dblclick', handleDoubleClick)
  }, [editor, editorDom])

  const applyEquation = useCallback(
    (next: string): void => {
      if (!editing) return
      if (editing.kind === 'inline' && editing.pos !== undefined) {
        const tt = editor._tiptapEditor as unknown as {
          view: {
            state: {
              doc: { nodeAt: (pos: number) => { type: { name: string } } | null }
              tr: {
                setNodeMarkup: (pos: number, type: null, attrs: Record<string, unknown>) => unknown
              }
            }
            dispatch: (tr: unknown) => void
          }
        }
        const { state, dispatch } = tt.view
        const node = state.doc.nodeAt(editing.pos)
        if (node?.type.name === 'inlineEquation') {
          const attrs = { ...(node as unknown as { attrs: Record<string, unknown> }).attrs, latex: next }
          dispatch(state.tr.setNodeMarkup(editing.pos, null, attrs))
        }
      } else if (editing.kind === 'block' && editing.blockId) {
        const block = (editor.document as unknown as Array<{ id: string; type: string }>)
          .find((candidate) => candidate.id === editing.blockId)
        if (block) {
          editor.updateBlock(block as never, { content: next } as never)
        }
      }
      editor.focus()
    },
    [editor, editing]
  )

  const clearEquation = useCallback((): void => {
    if (!editing) return
    if (editing.kind === 'inline' && editing.pos !== undefined) {
      const tt = editor._tiptapEditor as unknown as {
        view: {
          state: {
            doc: { nodeAt: (pos: number) => { type: { name: string }; nodeSize: number } | null }
            tr: { delete: (from: number, to: number) => unknown }
          }
          dispatch: (tr: unknown) => void
        }
      }
      const { state, dispatch } = tt.view
      const node = state.doc.nodeAt(editing.pos)
      if (node?.type.name === 'inlineEquation') {
        dispatch(state.tr.delete(editing.pos, editing.pos + node.nodeSize))
      }
    } else if (editing.kind === 'block' && editing.blockId) {
      const block = (editor.document as unknown as Array<{ id: string }>)
        .find((candidate) => candidate.id === editing.blockId)
      if (block) {
        editor.removeBlocks([block as never])
      }
    }
    editor.focus()
  }, [editor, editing])

  if (!editing) return null

  return (
    <MarkdownEquationEditor
      anchorRect={editing.anchorRect}
      initialEquation={editing.latex}
      inline={editing.kind === 'inline'}
      onApply={applyEquation}
      onClear={clearEquation}
      onClose={() => setEditing(null)}
    />
  )
}

// ———————————————————————————— LaTeX 编辑弹层（移植 WorkbenchEquationEditor，逐字交互与样式） ————————————————————————————

export interface MarkdownEquationEditorProps {
  /** 锚点矩形：工具栏按钮或公式节点 DOM 的 getBoundingClientRect() */
  anchorRect: DOMRect
  initialEquation: string
  /** 行内 = $..$；块级 = $$..$$（仅影响预览与提示文案） */
  inline: boolean
  /** 非空公式提交；trim 后为空时不会回调（走 onClear） */
  onApply: (equation: string) => void
  /** 已有公式的清空动作（删除节点）；插入场景不传则不显示 */
  onClear?: () => void
  onClose: () => void
}

/**
 * 通用 LaTeX 公式编辑弹层：KaTeX 实时预览 + 源码输入。
 * slash 菜单插入公式 / 公式节点编辑共用（逐字移植原版组件）。
 */
export function MarkdownEquationEditor({
  anchorRect,
  initialEquation,
  inline,
  onApply,
  onClear,
  onClose
}: MarkdownEquationEditorProps): JSX.Element {
  const [draft, setDraft] = useState(initialEquation)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const previewRef = useRef<HTMLDivElement | null>(null)
  const [renderError, setRenderError] = useState<string | null>(null)
  // 弹层 portal 到 body，脱离编辑器 .dark 上下文：暗黑画布下补挂
  const isDarkCanvas = useIsMarkdownDarkCanvas()

  const trimmed = draft.trim()

  const position = useMemo(() => {
    const width = Math.min(POPOVER_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2)
    const left = Math.min(
      Math.max(anchorRect.left, VIEWPORT_MARGIN),
      window.innerWidth - width - VIEWPORT_MARGIN
    )
    const below = anchorRect.bottom + ANCHOR_GAP
    const top =
      below + ESTIMATED_HEIGHT <= window.innerHeight - VIEWPORT_MARGIN
        ? below
        : Math.max(anchorRect.top - ESTIMATED_HEIGHT - ANCHOR_GAP, VIEWPORT_MARGIN)
    return { width, left, top }
  }, [anchorRect])

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.focus()
    textarea.select()
  }, [])

  // KaTeX 实时预览：语法错误时回显源码 + 提示，不中断输入
  useEffect(() => {
    const element = previewRef.current
    if (!element) return
    if (!trimmed) {
      element.textContent = ''
      setRenderError(null)
      return
    }
    try {
      katex.render(trimmed, element, {
        displayMode: !inline,
        throwOnError: true,
        errorColor: '#cc0000'
      })
      setRenderError(null)
    } catch (error) {
      setRenderError(error instanceof Error ? error.message : String(error))
      element.textContent = trimmed
    }
  }, [trimmed, inline])

  // 外部点击 / Esc 关闭（capture 阶段，避免编辑器侧先消费）
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent): void => {
      if (popoverRef.current?.contains(event.target as Node)) return
      onClose()
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [onClose])

  const applyEquation = useCallback((): void => {
    const next = draft.trim()
    if (!next) {
      if (onClear) {
        onClear()
        onClose()
      }
      return
    }
    onApply(next)
    onClose()
  }, [draft, onApply, onClear, onClose])

  const clearEquation = useCallback((): void => {
    if (!onClear) return
    onClear()
    onClose()
  }, [onClear, onClose])

  return createPortal(
    // 特例 z-[120]：编辑器弹层需压在 Modal/浮动工具条之上
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="公式"
      className={`fixed z-[120] md-solid-menu rounded-xl p-2.5 context-menu-animate ${
        position.top < anchorRect.top ? 'context-menu-animate-up' : ''
      } ${isDarkCanvas ? 'dark' : ''}`}
      style={{ width: position.width, left: position.left, top: position.top }}
    >
      <div
        className={`min-h-[44px] rounded-md border border-black/5 bg-black/[0.02] px-3 py-2 dark:border-white/5 dark:bg-white/[0.03] ${
          inline ? 'text-left' : 'text-center'
        }`}
      >
        {trimmed ? (
          <div
            ref={previewRef}
            className={renderError ? 'font-mono text-label text-red-500' : 'text-text-primary'}
          />
        ) : (
          <span className="text-label text-text-secondary/70">输入 LaTeX，下方实时预览</span>
        )}
      </div>

      <textarea
        ref={textareaRef}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            applyEquation()
          }
        }}
        placeholder={inline ? '例如：E = mc^2' : '例如：\\frac{a}{b}'}
        aria-label="LaTeX 公式"
        spellCheck={false}
        className="mt-2 h-20 w-full resize-y rounded-md border border-black/10 bg-transparent px-2 py-1.5 font-mono text-label text-text-primary outline-none placeholder:text-text-secondary/70 focus:ring-1 focus:ring-primary/40 dark:border-white/10"
      />

      <div className="mt-1.5 flex items-center justify-between gap-2 text-caption text-text-secondary">
        <span className="flex min-w-0 items-center gap-1">
          <AppIcon name="function" size={12} className="shrink-0 text-primary" />
          <span className="truncate">
            {renderError
              ? `语法错误：${renderError}`
              : inline
                ? '行内公式 · Enter 保存 / Esc 取消'
                : '块级公式 · Enter 保存 / Esc 取消'}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {onClear && (
            <button
              type="button"
              onClick={clearEquation}
              title="清除公式"
              className="flex h-6 items-center gap-1 rounded px-1.5 text-red-500 transition-colors hover:bg-red-500/10"
            >
              <AppIcon name="delete" size={12} />
              清除
            </button>
          )}
          <button
            type="button"
            onClick={applyEquation}
            disabled={!trimmed && !onClear}
            className="h-6 rounded bg-primary px-2 text-white transition-colors hover:bg-primary/90 disabled:cursor-default disabled:opacity-35"
          >
            保存
          </button>
        </span>
      </div>
    </div>,
    document.body
  )
}
