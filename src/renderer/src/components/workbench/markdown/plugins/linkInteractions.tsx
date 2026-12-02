/**
 * 链接交互族 —— 移植自 Lexical 版 WorkbenchLinkHoverPlugin / WorkbenchLinkClickPlugin /
 * WorkbenchLinkEditor / WorkbenchUrlInputPopover。
 *
 * 新内核差异（w4 裁定）：行内链接是 styled inline `mcLink`（props href/title/bare），
 * 不是原生 `<a>`。裸链样式不再靠事后启发式扫描——schema 的 bare prop 直接输出
 * `data-prop-bare`（见 uxStyles.ts）；悬停浮层显真实地址、点击按类型打开的语义不变：
 * - 可编辑态：普通点击定位光标，Ctrl/Cmd+点击与中键打开；只读态直接打开；
 * - http(s) 优先在文档工作台浏览器槽位打开，无可用槽位时回退系统浏览器；
 *   本地文件经 normalize/resolve 后 openFile；
 *   无效链接不打开也不页面内导航。
 *
 * 弹层触发：浮动工具栏属后续波次（不在 w7 范围）。本组件响应 editor DOM 上的
 * `mc:link-edit` CustomEvent 打开弹层——工具栏波次在挂载点分发该事件即可完成对接，
 * 接口见 openMarkdownLinkEditor。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useBlockNoteEditor, useEditorDOMElement } from '@blocknote/react'
import { AppIcon } from '../../../icons/AppIcon'
import { useWorkbenchPaneStoreApi } from '../../../../store/workbenchPaneContext'
import {
  formatWorkbenchLinkDisplayUrl,
  isWorkbenchLocalFileLink,
  normalizeWorkbenchLocalFileLink,
  resolveWorkbenchLocalFileLink
} from '../../workbenchLinks'
import { closestInlineWrapper, readInlineProp } from './domUtils'
import {
  applyMcLinkToSelection,
  findMcLinkAt,
  isBareLinkDisplayText,
  normalizeLinkUrl,
  unwrapMcLinkAt,
  updateMcLinkAt,
  type PmDispatch,
  type PmStateLike
} from './linkEditLogic'
import { useIsMarkdownDarkCanvas } from '../darkCanvasContext'

const VIEWPORT_MARGIN = 8
const MAX_TIP_WIDTH = 420

interface LinkTip {
  url: string
  left: number
  top: number
  width: number
  placement: 'above' | 'below'
}

/** 编辑器根 DOM 上分发的链接编辑事件；detail.pos 是 PM 位置（缺省取当前选区） */
export const MC_LINK_EDIT_EVENT = 'mc:link-edit'

/**
 * 请求打开链接编辑弹层（工具栏波次的对接口）。
 * 返回 false 表示当前没有 markdown 编辑器在处理该事件。
 */
export function openMarkdownLinkEditor(editorRoot: HTMLElement | null | undefined): boolean {
  if (!editorRoot) return false
  const event = new CustomEvent(MC_LINK_EDIT_EVENT, { cancelable: true })
  return !editorRoot.dispatchEvent(event) || event.defaultPrevented
}

function readLinkContext(wrapper: HTMLElement): { href: string; bare: boolean } {
  return {
    href: readInlineProp(wrapper, 'href') ?? '',
    bare: readInlineProp(wrapper, 'bare') === 'true'
  }
}

/**
 * 链接悬停提示 + 点击打开 + 编辑弹层。
 * 必须挂在 BlockNoteViewRaw children 内（需要 editor 上下文与已挂载的 DOM）。
 */
export function MarkdownLinkInteractions(): JSX.Element | null {
  const editor = useBlockNoteEditor()
  const editorDom = useEditorDOMElement(editor)
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const [tip, setTip] = useState<LinkTip | null>(null)
  const activeWrapperRef = useRef<HTMLElement | null>(null)
  const [editing, setEditing] = useState<{ anchorRect: DOMRect; pos: number; href: string } | null>(null)

  useEffect(() => {
    if (!editorDom) return
    const root = editorDom
    let modifierHeld = false

    const tt = editor._tiptapEditor as unknown as {
      state: PmStateLike
      view: {
        state: PmStateLike
        posAtDOM: (node: Node, offset: number) => number
        dispatch: PmDispatch
      }
      isEditable?: boolean
    }
    const view = tt.view

    const syncCursor = (): void => {
      if (!editor.isEditable || modifierHeld) {
        root.dataset.workbenchLinkCursor = 'pointer'
      } else {
        delete root.dataset.workbenchLinkCursor
      }
    }

    const hide = (): void => {
      if (!activeWrapperRef.current) return
      activeWrapperRef.current = null
      setTip(null)
    }

    const handlePointerOver = (event: PointerEvent): void => {
      const wrapper = closestInlineWrapper(event.target, 'mcLink', root)
      if (!wrapper) {
        hide()
        return
      }
      const { href, bare } = readLinkContext(wrapper)
      if (!href) {
        hide()
        return
      }
      // 裸链显示文字即地址，不再悬浮提示（移植原版 isBareLinkDisplay 语义；
      // bare prop 之外保留启发式兜底：手改文本成地址形态的 mcLink 同等对待）
      const displayText = wrapper.textContent?.trim() ?? ''
      if (bare || isBareLinkDisplayText(displayText, href)) {
        hide()
        return
      }
      const url = formatWorkbenchLinkDisplayUrl(href)
      const rect = wrapper.getBoundingClientRect()
      const width = Math.min(MAX_TIP_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2)
      const left = Math.min(
        Math.max(rect.left + rect.width / 2, width / 2 + VIEWPORT_MARGIN),
        window.innerWidth - width / 2 - VIEWPORT_MARGIN
      )
      const placement = rect.top > 56 ? 'above' : 'below'
      activeWrapperRef.current = wrapper
      setTip({
        url,
        left,
        top: placement === 'above' ? rect.top - 8 : rect.bottom + 8,
        width,
        placement
      })
    }

    const handlePointerOut = (event: PointerEvent): void => {
      const current = activeWrapperRef.current
      const related = event.relatedTarget
      if (current && related instanceof Node && current.contains(related)) return
      hide()
    }

    const openHref = (href: string): void => {
      if (isWorkbenchLocalFileLink(href)) {
        const state = wbStoreApi.getState()
        const localTarget = resolveWorkbenchLocalFileLink(href, state.activeFilePath)
        if (localTarget) {
          void state.openFile(localTarget, { keepActiveOnMissing: true })
        }
        return
      }
      try {
        const url = new URL(href, window.location.href)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return
        if (wbStoreApi.getState().openExternalInBrowserSlot(url.href)) return
        void window.api.openExternal(url.href).catch(() => {
          window.open(url.href, '_blank', 'noopener')
        })
      } catch {
        // 无效链接不打开，也不回退到页面内导航
      }
    }

    const handleClick = (event: MouseEvent): void => {
      if (event.type === 'auxclick' && event.button !== 1) return
      const wrapper = closestInlineWrapper(event.target, 'mcLink', root)
      if (!wrapper) return
      const { href } = readLinkContext(wrapper)
      if (!href) return

      const selection = view.state.selection
      if (!selection.empty) {
        event.preventDefault()
        return
      }

      const modifierOpen = event.metaKey || event.ctrlKey
      const middleOpen = event.type === 'auxclick' && event.button === 1
      const shouldOpen = !editor.isEditable || modifierOpen || middleOpen
      if (!shouldOpen) return
      // 可编辑态普通点击不拦截：光标照常落进链接文本（对齐原版）
      event.preventDefault()
      openHref(href)
    }

    const handleModifierPointer = (event: PointerEvent): void => {
      const next = event.ctrlKey || event.metaKey
      if (next === modifierHeld) return
      modifierHeld = next
      syncCursor()
    }
    const handleModifierKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Control' && event.key !== 'Meta') return
      modifierHeld = true
      syncCursor()
    }
    const handleModifierKeyUp = (event: KeyboardEvent): void => {
      if (event.key !== 'Control' && event.key !== 'Meta') return
      modifierHeld = false
      syncCursor()
    }
    const handleWindowBlur = (): void => {
      modifierHeld = false
      syncCursor()
    }

    const handleEditRequest = (event: Event): void => {
      const custom = event as CustomEvent<{ pos?: number }>
      const pos = custom.detail?.pos ?? view.state.selection.from
      const found = findMcLinkAt(view.state.doc, pos)
      const href = (found?.node.attrs.href as string | undefined) ?? ''
      const anchorPos = found?.pos ?? pos
      let anchorRect: DOMRect | null = null
      try {
        const coords = (view as unknown as { coordsAtPos: (p: number) => { left: number; right: number; top: number; bottom: number } })
          .coordsAtPos(anchorPos)
        anchorRect = new DOMRect(coords.left, coords.top, coords.right - coords.left, coords.bottom - coords.top)
      } catch {
        anchorRect = null
      }
      setEditing({
        anchorRect: anchorRect ?? new DOMRect(window.innerWidth / 2, window.innerHeight / 3, 0, 0),
        pos: anchorPos,
        href
      })
      event.preventDefault()
    }

    root.addEventListener('pointerover', handlePointerOver)
    root.addEventListener('pointerout', handlePointerOut)
    root.addEventListener('click', handleClick)
    root.addEventListener('auxclick', handleClick)
    root.addEventListener('pointermove', handleModifierPointer)
    root.addEventListener(MC_LINK_EDIT_EVENT, handleEditRequest)
    window.addEventListener('keydown', handleModifierKeyDown, true)
    window.addEventListener('keyup', handleModifierKeyUp, true)
    window.addEventListener('blur', handleWindowBlur)
    window.addEventListener('scroll', hide, { capture: true, passive: true })
    document.addEventListener('pointerdown', hide, true)
    syncCursor()

    return () => {
      root.removeEventListener('pointerover', handlePointerOver)
      root.removeEventListener('pointerout', handlePointerOut)
      root.removeEventListener('click', handleClick)
      root.removeEventListener('auxclick', handleClick)
      root.removeEventListener('pointermove', handleModifierPointer)
      root.removeEventListener(MC_LINK_EDIT_EVENT, handleEditRequest)
      window.removeEventListener('keydown', handleModifierKeyDown, true)
      window.removeEventListener('keyup', handleModifierKeyUp, true)
      window.removeEventListener('blur', handleWindowBlur)
      window.removeEventListener('scroll', hide, true)
      document.removeEventListener('pointerdown', hide, true)
    }
  }, [editor, editorDom, wbStoreApi])

  const closeEditor = useCallback(() => setEditing(null), [])

  const applyUrl = useCallback(
    (nextUrl: string): void => {
      const tt = editor._tiptapEditor as unknown as {
        view: { state: PmStateLike; dispatch: PmDispatch }
      }
      const { state, dispatch } = tt.view
      // 编辑已有链接时先锁定 pos（弹层打开期间文档可能变化，失败则退化到选区应用）
      const pos = editing?.pos
      if (pos !== undefined && findMcLinkAt(state.doc, pos)) {
        updateMcLinkAt(state, dispatch, pos, nextUrl)
      } else {
        applyMcLinkToSelection(state, dispatch, nextUrl)
      }
      editor.focus()
    },
    [editor, editing]
  )

  const removeLink = useCallback((): void => {
    const tt = editor._tiptapEditor as unknown as {
      view: { state: PmStateLike; dispatch: PmDispatch }
    }
    const pos = editing?.pos
    if (pos !== undefined) {
      unwrapMcLinkAt(tt.view.state, tt.view.dispatch, pos)
    }
    editor.focus()
  }, [editor, editing])

  return (
    <>
      {tip &&
        createPortal(
          // 特例 z-[130]：链接悬浮提示需压在弹窗与弹层之上（移植原版）
          <div
            role="tooltip"
            className="pointer-events-none fixed z-[130] rounded-md bg-gray-900/95 px-2 py-1 text-caption leading-relaxed text-white shadow-lg ring-1 ring-black/10 dark:bg-gray-950/95"
            style={{
              left: tip.left,
              top: tip.top,
              maxWidth: tip.width,
              transform: tip.placement === 'above' ? 'translate(-50%, -100%)' : 'translate(-50%, 0)'
            }}
          >
            <span className="break-all">{tip.url}</span>
          </div>,
          document.body
        )}
      {editing && (
        <MarkdownUrlInputPopover
          anchorRect={editing.anchorRect}
          initialUrl={editing.href || null}
          onApply={applyUrl}
          onRemove={editing.href ? removeLink : undefined}
          onClose={closeEditor}
        />
      )}
    </>
  )
}

// ———————————————————————————— URL 输入弹层（移植 WorkbenchUrlInputPopover，逐字交互） ————————————————————————————

const POPOVER_WIDTH = 340
const ANCHOR_GAP = 6
const ESTIMATED_HEIGHT = 52

interface MarkdownUrlInputPopoverProps {
  anchorRect: DOMRect
  initialUrl: string | null
  onApply: (url: string) => void
  onRemove?: () => void
  onClose: () => void
}

export function MarkdownUrlInputPopover({
  anchorRect,
  initialUrl,
  onApply,
  onRemove,
  onClose
}: MarkdownUrlInputPopoverProps): JSX.Element {
  const [url, setUrl] = useState(initialUrl ?? '')
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  // 弹层 portal 到 body，脱离编辑器 .dark 上下文：暗黑画布下补挂
  const isDarkCanvas = useIsMarkdownDarkCanvas()
  const normalizedUrl = normalizeLinkUrl(url, normalizeWorkbenchLocalFileLink)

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
    const input = inputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [])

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

  const applyUrl = (): void => {
    if (!normalizedUrl) return
    onApply(normalizedUrl)
    onClose()
  }

  const removeUrl = (): void => {
    if (!onRemove) return
    onRemove()
    onClose()
  }

  return createPortal(
    // 特例 z-[120]：链接弹层需压在 Modal/浮动工具条之上（移植原版）
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="链接"
      className={`fixed z-[120] flex items-center gap-1 md-solid-menu rounded-xl p-1.5 context-menu-animate ${
        position.top < anchorRect.top ? 'context-menu-animate-up' : ''
      } ${isDarkCanvas ? 'dark' : ''}`}
      style={{ width: position.width, left: position.left, top: position.top }}
    >
      <AppIcon name="link" size={16} className="ml-1 shrink-0 text-text-secondary" />
      <input
        ref={inputRef}
        value={url}
        onChange={(event) => setUrl(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          applyUrl()
        }}
        placeholder="粘贴或输入链接"
        aria-label="链接地址"
        spellCheck={false}
        className="h-8 min-w-0 flex-1 bg-transparent px-1 text-body text-text-primary outline-none placeholder:text-text-secondary/70"
      />
      {onRemove && (
        <button
          type="button"
          onClick={removeUrl}
          title="移除链接"
          aria-label="移除链接"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
        >
          <AppIcon name="delete" size={16} />
        </button>
      )}
      <button
        type="button"
        onClick={applyUrl}
        disabled={!normalizedUrl}
        title="应用链接"
        aria-label="应用链接"
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary text-white transition-colors hover:bg-primary/90 disabled:cursor-default disabled:opacity-35"
      >
        <AppIcon name="check" size={19} />
      </button>
    </div>,
    document.body
  )
}
