/**
 * 链接交互族 —— 悬停工具条 / 点击打开 / 编辑弹层 / URL 输入弹层。
 *
 * 实现要点：行内链接是 styled inline `mcLink`（props href/title/bare），
 * 不是原生 `<a>`。裸链样式不再靠事后启发式扫描——schema 的 bare prop 直接输出
 * `data-prop-bare`（见 uxStyles.ts）。交互语义：
 * - 悬停显示链接工具条：URL 回显 + 工具条内就地编辑 + 移除链接；
 * - 统一点击语义：普通点击定位光标，Ctrl/Cmd+点击与中键打开（仅按住修饰键时显示手型光标）；
 * - http(s) 优先在文档工作台浏览器槽位打开，无可用槽位时回退系统浏览器；
 *   本地文件经 normalize/resolve 后 openFile；
 *   无效链接不打开也不页面内导航；
 * - 复制/剪切选区落在单个链接内时清空 BlockNote 残缺的 `blocknote/html` 切片，
 *   用链接节点重建标准 markdown 与 `<a href>` HTML，粘贴链即可无损还原 `mcLink`。
 *
 * 弹层触发：本组件响应 editor DOM 上的
 * `mc:link-edit` CustomEvent 打开弹层——浮动工具栏等触发方分发该事件即可完成对接，
 * 接口见 openMarkdownLinkEditor。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useBlockNoteEditor, useEditorDOMElement } from '@blocknote/react'
import { AppIcon } from '../../../icons/AppIcon'
import { useWorkbenchPaneStoreApi } from '../../../../store/workbenchPaneContext'
import { openUrlInAppBrowser } from '../../../../utils/browserOpenRouting'
import {
  formatWorkbenchLinkDisplayUrl,
  isWorkbenchLocalFileLink,
  normalizeWorkbenchLocalFileLink,
  resolveWorkbenchLocalFileLink
} from '../../workbenchLinks'
import { closestInlineWrapper, posAtDomElement, readInlineProp } from './domUtils'
import {
  applyMcLinkToSelection,
  findMcLinkAt,
  linkBoundaryEscapeAction,
  linkCopyPayloadForSelection,
  normalizeLinkUrl,
  unwrapMcLinkAt,
  updateMcLinkAt,
  type LinkCopyPayload,
  type PmDispatch,
  type PmStateLike
} from './linkEditLogic'
import { useReaderScopeAttributes } from '../darkCanvasContext'

const VIEWPORT_MARGIN = 8
/** 悬停工具条最大宽度：长链接截断，不随 URL 无限撑开 */
const MAX_TIP_WIDTH = 340

interface LinkTip {
  /** 真实 href（编辑/移除动作使用） */
  href: string
  /** 展示用 URL（本地文件链接归一后的可读形态） */
  url: string
  /** 链接节点的 PM 位置；DOM 映射失败时为 null（动作降级隐藏） */
  pos: number | null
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
 * 链接悬停工具条 + 点击打开 + 编辑弹层。
 * 必须挂在 BlockNoteViewRaw children 内（需要 editor 上下文与已挂载的 DOM）。
 */
export function MarkdownLinkInteractions(): JSX.Element | null {
  const editor = useBlockNoteEditor()
  const editorDom = useEditorDOMElement(editor)
  const readerAttributes = useReaderScopeAttributes()
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const [tip, setTip] = useState<LinkTip | null>(null)
  const activeWrapperRef = useRef<HTMLElement | null>(null)
  const tipRef = useRef<HTMLDivElement | null>(null)
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 悬停工具条的就地编辑态（不再弹第二个 URL 弹层） */
  const [hoverEdit, setHoverEdit] = useState<{ pos: number; href: string; value: string } | null>(null)
  const hoverEditingRef = useRef(false)
  const hoverInputRef = useRef<HTMLInputElement | null>(null)
  const [editing, setEditing] = useState<{ anchorRect: DOMRect; pos: number; href: string } | null>(null)

  const clearHideTimer = useCallback((): void => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  const hideNow = useCallback((): void => {
    clearHideTimer()
    activeWrapperRef.current = null
    setHoverEdit(null)
    setTip(null)
  }, [clearHideTimer])

  /** 指针离开链接/工具条后的延迟隐藏：留出跨越间隙进入工具条的时间；编辑中不隐藏 */
  const scheduleHide = useCallback((): void => {
    if (hoverEditingRef.current) return
    clearHideTimer()
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null
      activeWrapperRef.current = null
      setHoverEdit(null)
      setTip(null)
    }, 180)
  }, [clearHideTimer])

  /** 进入就地编辑：输入框直接替换 URL 回显（复用工具条自身） */
  const beginHoverEdit = useCallback(
    (pos: number | null, href: string): void => {
      if (pos === null) return
      clearHideTimer()
      setHoverEdit({ pos, href, value: href })
    },
    [clearHideTimer]
  )

  const normalizedHoverEditUrl = hoverEdit
    ? normalizeLinkUrl(hoverEdit.value, normalizeWorkbenchLocalFileLink)
    : null

  const applyHoverEdit = useCallback((): void => {
    if (!hoverEdit) return
    // 以输入框 DOM 值为准：受控 state 与 IME/程序化输入之间可能滞后一帧，
    // 用旧值写回会截断 URL
    const value = hoverInputRef.current?.value ?? hoverEdit.value
    const url = normalizeLinkUrl(value, normalizeWorkbenchLocalFileLink)
    if (!url) return
    const tt = editor._tiptapEditor as unknown as {
      view: { state: PmStateLike; dispatch: PmDispatch }
    }
    updateMcLinkAt(tt.view.state, tt.view.dispatch, hoverEdit.pos, url)
    setHoverEdit(null)
    hideNow()
    editor.focus()
  }, [editor, hoverEdit, hideNow])

  /** 悬停工具条的移除动作：拆除 mcLink 保留内容 */
  const removeHoveredLink = useCallback(
    (pos: number | null): void => {
      if (pos === null) return
      const tt = editor._tiptapEditor as unknown as {
        view: { state: PmStateLike; dispatch: PmDispatch }
      }
      unwrapMcLinkAt(tt.view.state, tt.view.dispatch, pos)
      hideNow()
      editor.focus()
    },
    [editor, hideNow]
  )

  // 就地编辑标记同步到 ref：指针事件判断不等待重渲染
  useLayoutEffect(() => {
    hoverEditingRef.current = hoverEdit !== null
  }, [hoverEdit])

  // 进入就地编辑后聚焦并全选 URL；键入过程中不重复触发（只跟随 pos 变化）
  const hoverEditPos = hoverEdit?.pos
  useEffect(() => {
    if (hoverEditPos === undefined) return
    const input = hoverInputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [hoverEditPos])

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
      if (modifierHeld) {
        root.dataset.workbenchLinkCursor = 'pointer'
      } else {
        delete root.dataset.workbenchLinkCursor
      }
    }

    const handlePointerOver = (event: PointerEvent): void => {
      // 就地编辑期间工具条锚定原链接：不在其它链接上重开
      if (hoverEditingRef.current) return
      const wrapper = closestInlineWrapper(event.target, 'mcLink', root)
      if (!wrapper) {
        scheduleHide()
        return
      }
      // 同一链接的子节点间移动不重算位置：避免工具条在链接内抖动/翻转
      if (activeWrapperRef.current === wrapper && tipRef.current) return
      const { href } = readLinkContext(wrapper)
      if (!href) {
        scheduleHide()
        return
      }
      // 悬停工具条对所有链接生效（含裸链）：URL 回显 + 编辑/移除动作
      let pos: number | null = null
      try {
        pos = posAtDomElement(view, wrapper)
      } catch {
        pos = null
      }
      const found = pos === null ? null : findMcLinkAt(view.state.doc, pos)
      if (found) pos = found.pos
      const url = formatWorkbenchLinkDisplayUrl(href)
      const rect = wrapper.getBoundingClientRect()
      const width = Math.min(MAX_TIP_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2)
      const left = Math.min(
        Math.max(rect.left + rect.width / 2, width / 2 + VIEWPORT_MARGIN),
        window.innerWidth - width / 2 - VIEWPORT_MARGIN
      )
      const placement = rect.top > 56 ? 'above' : 'below'
      clearHideTimer()
      activeWrapperRef.current = wrapper
      setTip({
        href,
        url,
        pos,
        left,
        top: placement === 'above' ? rect.top - 8 : rect.bottom + 8,
        width,
        placement
      })
    }

    const handlePointerOut = (event: PointerEvent): void => {
      const current = activeWrapperRef.current
      const related = event.relatedTarget
      if (current && related instanceof Node) {
        if (current.contains(related) || tipRef.current?.contains(related)) return
      }
      scheduleHide()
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
        // 统一走应用内外链路由（文档工作台/自由组合都优先落到内部浏览器容器）
        if (openUrlInAppBrowser(url.href, false).ok) return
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

      // 统一语义：只有 Ctrl/Cmd+点击或中键才打开，普通左键始终定位光标/选区。
      // 不能按「选区为空」判定——PM 在 mousedown 会把可选中 inline 选成
      // NodeSelection，修饰键点击必须先于选区守卫。
      const modifierOpen = event.metaKey || event.ctrlKey
      const middleOpen = event.type === 'auxclick' && event.button === 1
      if (!modifierOpen && !middleOpen) return
      event.preventDefault()
      openHref(href)
    }

    /**
     * 链接边界按键逃逸（Enter / Backspace / Delete）：
     * - 必须用捕获阶段：BlockNote/Tiptap 的 Enter 拆分与 inline Backspace 快捷键
     *   在 `$from.parent` 为 inline（mcLink）时会 bail 或直接吞键（表现为链接末尾
     *   按两次 Enter 才分块、行首链接前按 Backspace 删不掉换行）。
     * - move 动作只迁移选区、不拦截事件——冒泡阶段 BlockNote 看到的已经是链接外选区，
     *   同一次按键即可完成分块/删换行合并；
     * - deleteRange 动作直接删掉空链接或紧邻的 lineBreak 原子。
     */
    const handleLinkBoundaryKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' && event.key !== 'Backspace' && event.key !== 'Delete') return
      if (event.isComposing) return
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return
      if (!editor.isEditable) return
      const { from, to } = view.state.selection
      if (from !== to) return
      const action = linkBoundaryEscapeAction(view.state.doc, from, event.key)
      if (!action) return
      if (action.kind === 'deleteRange') {
        event.preventDefault()
        view.dispatch(view.state.tr.delete(action.from, action.to))
        return
      }
      const ttEditor = editor._tiptapEditor as unknown as {
        commands: { setTextSelection: (pos: number) => boolean }
      }
      ttEditor.commands.setTextSelection(action.pos)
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
      clearHideTimer()
      activeWrapperRef.current = null
      setTip(null)
      setEditing({
        anchorRect: anchorRect ?? new DOMRect(window.innerWidth / 2, window.innerHeight / 3, 0, 0),
        pos: anchorPos,
        href
      })
      event.preventDefault()
    }

    /**
     * 复制/剪切增强：选区落在单个 mcLink 内时，BlockNote 的 copyToClipboard
     * 产出的 `blocknote/html` 是未闭合的 open-slice（openStart=4），直接回放会剥掉
     * mcLink 壳导致粘贴后链接消失或破坏结构；这里先 `clearData()` 清空该残缺
     * `blocknote/html`，再用链接节点重建标准 markdown 与 `<a href>` HTML 写入剪贴板。
     */
    const writeLinkClipboard = (event: ClipboardEvent, payload: LinkCopyPayload): void => {
      event.preventDefault()
      event.clipboardData?.clearData()
      event.clipboardData?.setData('text/plain', payload.markdown)
      try {
        const anchor = document.createElement('a')
        anchor.setAttribute('href', payload.href)
        if (payload.title) anchor.setAttribute('title', payload.title)
        anchor.textContent = payload.text
        event.clipboardData?.setData('text/html', anchor.outerHTML)
      } catch {
        // 富文本兜底失败不影响 text/plain 链接可还原
      }
    }

    const handleCopy = (event: ClipboardEvent): void => {
      const { from, to } = view.state.selection
      const payload = linkCopyPayloadForSelection(view.state.doc, from, to)
      if (!payload) return
      writeLinkClipboard(event, payload)
    }

    let pendingCutPayload: LinkCopyPayload | null = null
    const handleCutCapture = (): void => {
      const { from, to } = view.state.selection
      pendingCutPayload = linkCopyPayloadForSelection(view.state.doc, from, to)
    }
    const handleCutBubble = (event: ClipboardEvent): void => {
      const payload = pendingCutPayload
      pendingCutPayload = null
      if (!payload) return
      writeLinkClipboard(event, payload)
    }

    // 工具条自身的 pointerdown 不能触发全局隐藏：否则按钮在 click 前被卸载
    const handleDocumentPointerDown = (event: PointerEvent): void => {
      if (tipRef.current?.contains(event.target as Node)) return
      hideNow()
    }

    root.addEventListener('pointerover', handlePointerOver)
    root.addEventListener('pointerout', handlePointerOut)
    root.addEventListener('click', handleClick)
    root.addEventListener('auxclick', handleClick)
    root.addEventListener('pointermove', handleModifierPointer)
    root.addEventListener('keydown', handleLinkBoundaryKey, true)
    root.addEventListener(MC_LINK_EDIT_EVENT, handleEditRequest)
    root.addEventListener('copy', handleCopy)
    root.addEventListener('cut', handleCutCapture, true)
    root.addEventListener('cut', handleCutBubble)
    window.addEventListener('keydown', handleModifierKeyDown, true)
    window.addEventListener('keyup', handleModifierKeyUp, true)
    window.addEventListener('blur', handleWindowBlur)
    window.addEventListener('scroll', hideNow, { capture: true, passive: true })
    document.addEventListener('pointerdown', handleDocumentPointerDown, true)
    syncCursor()

    return () => {
      clearHideTimer()
      root.removeEventListener('pointerover', handlePointerOver)
      root.removeEventListener('pointerout', handlePointerOut)
      root.removeEventListener('click', handleClick)
      root.removeEventListener('auxclick', handleClick)
      root.removeEventListener('pointermove', handleModifierPointer)
      root.removeEventListener('keydown', handleLinkBoundaryKey, true)
      root.removeEventListener(MC_LINK_EDIT_EVENT, handleEditRequest)
      root.removeEventListener('copy', handleCopy)
      root.removeEventListener('cut', handleCutCapture, true)
      root.removeEventListener('cut', handleCutBubble)
      window.removeEventListener('keydown', handleModifierKeyDown, true)
      window.removeEventListener('keyup', handleModifierKeyUp, true)
      window.removeEventListener('blur', handleWindowBlur)
      window.removeEventListener('scroll', hideNow, true)
      document.removeEventListener('pointerdown', handleDocumentPointerDown, true)
    }
  }, [editor, editorDom, wbStoreApi, clearHideTimer, hideNow, scheduleHide])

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
          // 特例 z-[130]：链接悬浮工具条需压在弹窗与弹层之上
          <div
            ref={tipRef}
            role="toolbar"
            aria-label="链接"
            {...readerAttributes}
            className="fixed z-[130] flex items-center gap-0.5 md-solid-menu rounded-xl px-1.5 py-1"
            style={{
              left: tip.left,
              top: tip.top,
              maxWidth: tip.width,
              width: hoverEdit ? Math.min(340, tip.width) : undefined,
              transform: tip.placement === 'above' ? 'translate(-50%, -100%)' : 'translate(-50%, 0)'
            }}
            onPointerEnter={clearHideTimer}
            onPointerLeave={scheduleHide}
          >
            {hoverEdit ? (
              <>
                <input
                  ref={hoverInputRef}
                  value={hoverEdit.value}
                  onChange={(event) => setHoverEdit({ ...hoverEdit, value: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.preventDefault()
                      applyHoverEdit()
                      return
                    }
                    if (event.key === 'Escape') {
                      event.preventDefault()
                      setHoverEdit(null)
                    }
                  }}
                  placeholder="粘贴或输入链接"
                  aria-label="链接地址"
                  spellCheck={false}
                  className="h-8 min-w-0 flex-1 bg-transparent px-1 text-body text-text-primary outline-none placeholder:text-text-secondary/70"
                />
                <button
                  type="button"
                  title="应用链接"
                  aria-label="应用链接"
                  disabled={!normalizedHoverEditUrl}
                  onClick={applyHoverEdit}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary-fill text-white transition-colors hover:bg-primary-fill/90 disabled:cursor-default disabled:opacity-35"
                >
                  <AppIcon name="check" size={17} />
                </button>
              </>
            ) : (
              <>
                <span
                  className="max-w-[200px] min-w-0 truncate px-1 text-caption leading-relaxed text-text-secondary"
                  title={tip.href}
                >
                  {tip.url}
                </span>
                <button
                  type="button"
                  title="编辑链接"
                  aria-label="编辑链接"
                  disabled={tip.pos === null}
                  onClick={() => beginHoverEdit(tip.pos, tip.href)}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary disabled:cursor-default disabled:opacity-35 reader-dark:hover:bg-white/10"
                >
                  <AppIcon name="edit" size={15} />
                </button>
              </>
            )}
            <button
              type="button"
              title="移除链接"
              aria-label="移除链接"
              disabled={(hoverEdit?.pos ?? tip.pos) === null}
              onClick={() => removeHoveredLink(hoverEdit?.pos ?? tip.pos)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary disabled:cursor-default disabled:opacity-35 reader-dark:hover:bg-white/10"
            >
              <AppIcon name="link_off" size={15} />
            </button>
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
  const readerAttributes = useReaderScopeAttributes()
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
    // 特例 z-[120]：链接弹层需压在 Modal/浮动工具条之上
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="链接"
      {...readerAttributes}
      className={`fixed z-[120] flex items-center gap-1 md-solid-menu rounded-xl p-1.5 context-menu-animate ${
        position.top < anchorRect.top ? 'context-menu-animate-up' : ''
      }`}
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
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary reader-dark:hover:bg-white/10"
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
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary-fill text-white transition-colors hover:bg-primary-fill/90 disabled:cursor-default disabled:opacity-35"
      >
        <AppIcon name="check" size={19} />
      </button>
    </div>,
    document.body
  )
}
