import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useReaderScopeAttributes } from './markdown/darkCanvasContext'
import { renderKatex } from './markdown/nodes/katexRender'

const DEFAULT_BLOCK_WIDTH = 440
const DEFAULT_INLINE_WIDTH = 360
const MIN_ANCHOR_WIDTH = 280
const VIEWPORT_MARGIN = 8
const ANCHOR_GAP = 6
const ESTIMATED_HEIGHT = 88
const MAX_TEXTAREA_HEIGHT = 240

export interface WorkbenchEquationEditorProps {
  /** 动态追踪的锚点 DOM 元素（优先使用，紧贴公式下方并随滚动/尺寸变化同步） */
  anchorElement?: HTMLElement | null
  /** 静态锚点矩形兜底（源码模式工具栏等无节点 DOM 场景） */
  anchorRect?: DOMRect
  initialEquation: string
  /** 行内 = $..$；块级 = $$..$$ */
  inline: boolean
  /** 与锚点同宽（块级公式为 true，与上方公式块卡片左右对齐） */
  matchAnchorWidth?: boolean
  /** 实时草稿变更回调；传入时由公式节点本体就地预览，弹层内默认不重复渲染预览 */
  onChange?: (draft: string) => void
  /** 是否在弹层顶部显示紧凑 KaTeX 预览（默认：未传 onChange 时显示） */
  showPreview?: boolean
  /** 外部已计算好的 KaTeX 语法错误；未传时组件内部计算 */
  error?: string | null
  /** 确认提交（Ctrl/Cmd + Enter、点击「确定」或点击外部自动保存） */
  onApply: (equation: string, meta: { refocusEditor: boolean }) => void
  /** 内容被清空后提交或失焦时调用（用于删除已有或新建空公式） */
  onClear?: (meta: { refocusEditor: boolean }) => void
  /** Esc 取消（还原原值；新建空公式时由调用方删除） */
  onCancel: () => void
  /** 初始聚焦是否全选内容（默认光标落于末尾） */
  selectOnMount?: boolean
}

interface PopoverPosition {
  width: number
  left: number
  top: number
  flipUp: boolean
}

function measurePosition(
  anchorElement: HTMLElement | null | undefined,
  anchorRect: DOMRect | undefined,
  inline: boolean,
  matchAnchorWidth: boolean,
  popoverHeight: number
): PopoverPosition | null {
  const rect =
    anchorElement && anchorElement.isConnected
      ? anchorElement.getBoundingClientRect()
      : anchorRect
  if (!rect) return null

  const maxViewportWidth = Math.max(200, window.innerWidth - VIEWPORT_MARGIN * 2)
  const width =
    matchAnchorWidth && anchorElement
      ? Math.min(Math.max(rect.width, MIN_ANCHOR_WIDTH), maxViewportWidth)
      : Math.min(inline ? DEFAULT_INLINE_WIDTH : DEFAULT_BLOCK_WIDTH, maxViewportWidth)

  const left = Math.min(
    Math.max(rect.left, VIEWPORT_MARGIN),
    Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN)
  )

  const height = Math.max(popoverHeight, 48)
  const belowTop = rect.bottom + ANCHOR_GAP
  const spaceBelow = window.innerHeight - VIEWPORT_MARGIN - belowTop
  const spaceAbove = rect.top - ANCHOR_GAP - VIEWPORT_MARGIN
  const flipUp = spaceBelow < height && spaceAbove > spaceBelow
  const top = flipUp
    ? Math.max(rect.top - height - ANCHOR_GAP, VIEWPORT_MARGIN)
    : Math.min(belowTop, Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN))

  return { width, left, top, flipUp }
}

/**
 * 统一 LaTeX 公式编辑卡片：
 * - 富文本块级/行内公式：紧贴公式节点正下方展开纯源码输入 + 右下角「确定」，上方公式本体实时预览；
 * - 源码模式工具栏：传入 `showPreview` 在卡片顶部展示紧凑 KaTeX 预览。
 * - 快捷键：Enter 换行、Ctrl/Cmd + Enter 确定、点击外部自动保存、Esc 取消还原。
 */
export function WorkbenchEquationEditor({
  anchorElement,
  anchorRect,
  initialEquation,
  inline,
  matchAnchorWidth = false,
  onChange,
  showPreview,
  error,
  onApply,
  onClear,
  onCancel,
  selectOnMount = false
}: WorkbenchEquationEditorProps): JSX.Element | null {
  const [draft, setDraft] = useState(initialEquation)
  const draftRef = useRef(draft)
  draftRef.current = draft

  const popoverRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const closedRef = useRef(false)
  const readerAttributes = useReaderScopeAttributes()

  const callbacksRef = useRef({ onApply, onClear, onCancel })
  callbacksRef.current = { onApply, onClear, onCancel }

  const shouldShowPreview = showPreview ?? !onChange
  const trimmed = draft.trim()

  const previewResult = useMemo(() => {
    if (!trimmed) return { html: null as string | null, error: null as string | null }
    if (!shouldShowPreview && error !== undefined) {
      return { html: null as string | null, error }
    }
    return renderKatex(trimmed, !inline)
  }, [trimmed, inline, shouldShowPreview, error])

  const displayError = error !== undefined ? (trimmed ? error : null) : previewResult.error

  const [position, setPosition] = useState<PopoverPosition | null>(() =>
    measurePosition(anchorElement, anchorRect, inline, matchAnchorWidth, ESTIMATED_HEIGHT)
  )

  const syncPosition = useCallback(() => {
    const height = popoverRef.current?.offsetHeight ?? ESTIMATED_HEIGHT
    const next = measurePosition(anchorElement, anchorRect, inline, matchAnchorWidth, height)
    if (!next) return
    setPosition((prev) => {
      if (
        prev &&
        Math.abs(prev.left - next.left) < 0.5 &&
        Math.abs(prev.top - next.top) < 0.5 &&
        Math.abs(prev.width - next.width) < 0.5 &&
        prev.flipUp === next.flipUp
      ) {
        return prev
      }
      return next
    })
  }, [anchorElement, anchorRect, inline, matchAnchorWidth])

  // 自动撑高 textarea（单行起步，随换行平滑增高至上限后内部滚动）
  const syncTextareaHeight = useCallback(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = 'auto'
    const nextHeight = Math.min(Math.max(textarea.scrollHeight, 22), MAX_TEXTAREA_HEIGHT)
    textarea.style.height = `${nextHeight}px`
  }, [])

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    syncTextareaHeight()
    textarea.focus({ preventScroll: true })
    if (selectOnMount) {
      textarea.select()
    } else {
      const end = textarea.value.length
      textarea.setSelectionRange(end, end)
    }
    syncPosition()
  }, [selectOnMount, syncPosition, syncTextareaHeight])

  useLayoutEffect(() => {
    syncTextareaHeight()
    syncPosition()
  }, [draft, displayError, syncTextareaHeight, syncPosition])

  // 追踪锚点尺寸变化、卡片高度变化与页面/容器滚动
  useEffect(() => {
    const handleScrollOrResize = (): void => syncPosition()
    window.addEventListener('resize', handleScrollOrResize)
    document.addEventListener('scroll', handleScrollOrResize, { capture: true, passive: true })

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(handleScrollOrResize)
      if (anchorElement) observer.observe(anchorElement)
      if (popoverRef.current) observer.observe(popoverRef.current)
    }

    return () => {
      window.removeEventListener('resize', handleScrollOrResize)
      document.removeEventListener('scroll', handleScrollOrResize, true)
      observer?.disconnect()
    }
  }, [anchorElement, syncPosition])

  const commit = useCallback((refocusEditor: boolean): void => {
    if (closedRef.current) return
    closedRef.current = true
    const next = draftRef.current.trim()
    if (!next) {
      if (callbacksRef.current.onClear) {
        callbacksRef.current.onClear({ refocusEditor })
      } else {
        callbacksRef.current.onCancel()
      }
      return
    }
    callbacksRef.current.onApply(next, { refocusEditor })
  }, [])

  const cancel = useCallback((): void => {
    if (closedRef.current) return
    closedRef.current = true
    callbacksRef.current.onCancel()
  }, [])

  // 点击外部自动保存（不抢走外部焦点）；Esc 取消并还原
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent): void => {
      if (popoverRef.current?.contains(event.target as Node)) return
      commit(false)
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [commit, cancel])

  const handleDraftChange = (nextValue: string): void => {
    draftRef.current = nextValue
    setDraft(nextValue)
    onChange?.(nextValue)
  }

  if (!position) return null

  return createPortal(
    // 特例 z-[120]：编辑器弹层需压在 Modal/浮动工具条之上
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={inline ? '编辑行内公式' : '编辑块级公式'}
      {...readerAttributes}
      className={`fixed z-[120] md-solid-menu rounded-xl context-menu-animate ${
        position.flipUp ? 'context-menu-animate-up' : ''
      }`}
      style={{ width: position.width, left: position.left, top: position.top }}
    >
      {shouldShowPreview && (
        <div
          className={`border-b border-black/8 px-3.5 py-2 dark:border-white/10 reader-dark:border-white/10 ${
            inline ? 'text-left' : 'text-center'
          }`}
        >
          {trimmed ? (
            previewResult.html !== null ? (
              <div
                className="overflow-x-auto text-text-primary"
                dangerouslySetInnerHTML={{ __html: previewResult.html }}
              />
            ) : (
              <div className="font-mono text-label text-red-500 dark:text-red-400 reader-dark:text-red-400">{trimmed}</div>
            )
          ) : (
            <span className="text-label text-text-secondary/70">输入 LaTeX 实时预览</span>
          )}
        </div>
      )}

      <div className="flex items-end gap-2.5 px-3.5 py-2.5">
        <textarea
          ref={textareaRef}
          rows={1}
          value={draft}
          onChange={(event) => handleDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
              event.preventDefault()
              event.stopPropagation()
              commit(true)
              return
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              cancel()
            }
          }}
          placeholder={inline ? '例如：E = mc^2' : '输入 LaTeX 公式（Enter 换行，Ctrl+Enter 确定）'}
          aria-label="LaTeX 公式"
          spellCheck={false}
          className="min-h-[22px] w-full flex-1 resize-none border-0 bg-transparent p-0 font-mono text-body leading-relaxed text-text-primary outline-none placeholder:text-text-secondary/60"
        />

        <button
          type="button"
          onClick={() => commit(true)}
          disabled={!trimmed && !onClear}
          title="确定（Ctrl/Cmd + Enter）· Enter 换行 · Esc 取消"
          className="shrink-0 rounded-md bg-primary-fill px-2.5 py-1 text-caption font-medium text-white transition-colors hover:bg-primary-fill/90 disabled:cursor-default disabled:opacity-35"
        >
          确定
        </button>
      </div>

      {displayError && (
        <div className="border-t border-black/8 px-3.5 py-1.5 font-mono text-caption break-words text-red-500 dark:border-white/10 dark:text-red-400 reader-dark:border-white/10 reader-dark:text-red-400">
          {displayError}
        </div>
      )}
    </div>,
    document.body
  )
}

export default WorkbenchEquationEditor
