/**
 * 浮动格式工具栏（TipTap/BlockNote 内核）—— w2_ser 第三阶段。
 *
 * 对照原版 `WorkbenchFloatingToolbarPlugin.tsx` 逐语义移植：
 * - 非塌陷文本选区（非代码块内、非 IME 组合中）浮出选区上方；
 * - 按钮：粗体/斜体/下划线/删除线/行内代码/高亮/引用/标注/链接，active 态实时跟随；
 * - 定位：选区 DOMRect 上方 10px 缺口、贴顶翻下、左右 clamp 进 scroller（rAF 重定位随
 *   选区/文档/滚动变化）。
 *
 * 内核适配要点：
 * - 格式化走门面：toggleInlineFormat / applyBlockType（quote↔paragraph toggle 对齐原版
 *   $setBlocksType 语义）/ insertLink 经 w7 `mc:link-edit` 事件契约（openMarkdownLinkEditor）；
 * - 行内代码的 toggle 是原子 wrap/unwrap（门面裁定），active 态含「光标紧贴原子」语义；
 * - 标注经 `mc:annotation-intent` DOM 事件 intent 通道（§9 契约的落地形态，装配层接线
 *   后调 bridge.createAnnotationFromSelection()）；
 * - 编辑器失焦隐藏（原版语义：isText 依赖实选区存在）。
 *
 * 挂接契约：
 * - `<MarkdownFloatingToolbar anchorElem facade? />`——anchorElem 为滚动舞台容器
 *   （WorkbenchEditor stageRef），定位参照与 portal 锚点；缺省时工具栏不出现。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useBlockNoteEditor, useEditorDOMElement } from '@blocknote/react'
import type { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownEditorFacade, type MarkdownEditorFacade } from '../api/editorFacade'
import { useWorkbenchStore } from '../../../../store/workbenchStore'
import {
  WORKBENCH_FLOATING_TOOLBAR_BASE_CLASS,
  WorkbenchFloatingToolbarButton
} from '../../WorkbenchFloatingToolbarChrome'
import { openMarkdownLinkEditor } from './linkInteractions'
import {
  computeFloatingToolbarPosition,
  requestAnnotationFromSelection,
  shouldShowFloatingToolbar,
  type RectLike
} from './floatingToolbarLogic'

interface FloatingToolbarState {
  isText: boolean
  isLink: boolean
  linkUrl: string | null
  isBold: boolean
  isItalic: boolean
  isUnderline: boolean
  isStrikethrough: boolean
  isCode: boolean
  isHighlight: boolean
  isQuote: boolean
}

const INITIAL_STATE: FloatingToolbarState = {
  isText: false,
  isLink: false,
  linkUrl: null,
  isBold: false,
  isItalic: false,
  isUnderline: false,
  isStrikethrough: false,
  isCode: false,
  isHighlight: false,
  isQuote: false
}

function isComposing(editor: BlockNoteEditor): boolean {
  try {
    const view = (editor as { prosemirrorView?: { composing?: boolean } }).prosemirrorView
    return view?.composing === true
  } catch {
    return false
  }
}

export interface MarkdownFloatingToolbarProps {
  anchorElem?: HTMLElement | null
  facade?: MarkdownEditorFacade
}

export function MarkdownFloatingToolbar({
  anchorElem = null,
  facade: facadeProp
}: MarkdownFloatingToolbarProps): JSX.Element | null {
  const editor = useBlockNoteEditor() as unknown as BlockNoteEditor
  const editorDom = useEditorDOMElement(editor)

  const facade = useMemo<MarkdownEditorFacade>(() => {
    if (facadeProp) return facadeProp
    return createMarkdownEditorFacade(editor, {
      getMarkdownSource: () => useWorkbenchStore.getState().activeFileContent ?? ''
    })
  }, [editor, facadeProp])

  const [state, setState] = useState<FloatingToolbarState>(INITIAL_STATE)
  const popupRef = useRef<HTMLDivElement | null>(null)
  const linkButtonRef = useRef<HTMLButtonElement | null>(null)
  const measureRafRef = useRef(0)

  // —— 状态刷新（门面选区 + 格式态 + 链接态 + 块类型） ——
  const updatePopup = useCallback(() => {
    const selection = facade.getSelection()
    const blocks = facade.walkBlocks()
    const anchorBlock = selection ? blocks.find((block) => block.key === selection.anchor.blockKey) : undefined
    const visible = shouldShowFloatingToolbar({
      selectionText: selection ? selection.text : null,
      selectionEmpty: selection ? selection.empty : true,
      inCodeBlock: anchorBlock?.kind === 'codeBlock',
      composing: isComposing(editor)
    })
    const format = visible ? facade.getInlineFormatState() : null
    const link = visible ? facade.getActiveLink() : null
    const blockInfo = visible ? facade.getBlockTypeInfo() : null

    const nextState: FloatingToolbarState = {
      isText: visible,
      isLink: link !== null,
      linkUrl: link?.url ?? null,
      isBold: format?.bold ?? false,
      isItalic: format?.italic ?? false,
      isUnderline: format?.underline ?? false,
      isStrikethrough: format?.strike ?? false,
      isCode: format?.code ?? false,
      isHighlight: format?.highlight ?? false,
      isQuote: blockInfo?.kind === 'quote'
    }
    setState((prev) => {
      if (
        prev.isText === nextState.isText &&
        prev.isLink === nextState.isLink &&
        prev.linkUrl === nextState.linkUrl &&
        prev.isBold === nextState.isBold &&
        prev.isItalic === nextState.isItalic &&
        prev.isUnderline === nextState.isUnderline &&
        prev.isStrikethrough === nextState.isStrikethrough &&
        prev.isCode === nextState.isCode &&
        prev.isHighlight === nextState.isHighlight &&
        prev.isQuote === nextState.isQuote
      ) {
        return prev
      }
      return nextState
    })
  }, [editor, facade])

  useEffect(() => {
    updatePopup()
    const unsubSel = facade.onSelectionChange(() => updatePopup())
    const unsubDoc = facade.onDocumentChange(() => updatePopup())
    return () => {
      unsubSel()
      unsubDoc()
    }
  }, [facade, updatePopup])

  // —— 定位（rAF 合帧；原版 updatePosition 语义） ——
  const updatePosition = useCallback(() => {
    const popup = popupRef.current
    if (!popup || !anchorElem) return
    if (typeof window === 'undefined') return
    const nativeSelection = window.getSelection()
    if (!nativeSelection || nativeSelection.rangeCount === 0 || nativeSelection.isCollapsed) {
      popup.style.opacity = '0'
      return
    }
    const rootDom = editorDom
    if (!rootDom || !nativeSelection.anchorNode || !rootDom.contains(nativeSelection.anchorNode)) {
      popup.style.opacity = '0'
      return
    }
    const targetRect = nativeSelection.getRangeAt(0).getBoundingClientRect()
    const popupRect = popup.getBoundingClientRect()
    const anchorRect = anchorElem.getBoundingClientRect()
    const scrollerRect = (anchorElem.parentElement ?? anchorElem).getBoundingClientRect()

    const pos = computeFloatingToolbarPosition(
      targetRect as RectLike,
      popupRect as RectLike,
      anchorRect as RectLike,
      scrollerRect as RectLike
    )
    popup.style.opacity = '1'
    popup.style.transform = `translate(${Math.round(pos.left)}px, ${Math.round(pos.top)}px)`
  }, [anchorElem, editorDom])

  const schedulePosition = useCallback(() => {
    if (measureRafRef.current) return
    measureRafRef.current = requestAnimationFrame(() => {
      measureRafRef.current = 0
      updatePosition()
    })
  }, [updatePosition])

  useLayoutEffect(() => {
    if (!state.isText) return
    updatePosition()
  })

  useEffect(() => {
    if (!state.isText) return
    const unsubSel = facade.onSelectionChange(schedulePosition)
    const unsubDoc = facade.onDocumentChange(schedulePosition)
    const onScroll = (): void => schedulePosition()
    window.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      unsubSel()
      unsubDoc()
      window.removeEventListener('scroll', onScroll, { capture: true })
      if (measureRafRef.current) {
        cancelAnimationFrame(measureRafRef.current)
        measureRafRef.current = 0
      }
    }
  }, [facade, schedulePosition, state.isText])

  // —— 命令 ——
  const toggleQuote = useCallback(() => {
    facade.applyBlockType(state.isQuote ? { kind: 'paragraph' } : { kind: 'quote' })
  }, [facade, state.isQuote])

  const openLinkEditor = useCallback(() => {
    // 先聚焦编辑器再分发事件——linkInteractions 的弹层按当前选区/链接定位
    editor.focus()
    openMarkdownLinkEditor(editorDom ?? null)
  }, [editor, editorDom])

  const annotate = useCallback(() => {
    requestAnnotationFromSelection(editorDom ?? null)
  }, [editorDom])

  if (!anchorElem || !state.isText || !editor.isEditable) return null

  return createPortal(
    <div
      ref={popupRef}
      role="toolbar"
      aria-label="浮动格式工具栏"
      className={`${WORKBENCH_FLOATING_TOOLBAR_BASE_CLASS} absolute left-0 top-0 z-dropdown opacity-0 will-change-transform`}
      style={{ transform: 'translate(-10000px, -10000px)' }}
      onMouseDown={(e) => {
        // 防失焦：按下浮层不抢焦点
        e.preventDefault()
      }}
    >
      <WorkbenchFloatingToolbarButton
        icon="format_bold"
        label="粗体"
        active={state.isBold}
        onClick={() => facade.toggleInlineFormat('bold')}
      />
      <WorkbenchFloatingToolbarButton
        icon="format_italic"
        label="斜体"
        active={state.isItalic}
        onClick={() => facade.toggleInlineFormat('italic')}
      />
      <WorkbenchFloatingToolbarButton
        icon="format_underlined"
        label="下划线"
        active={state.isUnderline}
        onClick={() => facade.toggleInlineFormat('underline')}
      />
      <WorkbenchFloatingToolbarButton
        icon="format_strikethrough"
        label="删除线"
        active={state.isStrikethrough}
        onClick={() => facade.toggleInlineFormat('strike')}
      />
      <WorkbenchFloatingToolbarButton
        icon="code"
        label="行内代码"
        active={state.isCode}
        onClick={() => facade.toggleInlineFormat('code')}
      />
      <WorkbenchFloatingToolbarButton
        icon="ink_highlighter"
        label="高亮"
        active={state.isHighlight}
        onClick={() => facade.toggleInlineFormat('highlight')}
      />
      <WorkbenchFloatingToolbarButton
        icon="format_quote"
        label="引用"
        active={state.isQuote}
        onClick={toggleQuote}
      />
      <WorkbenchFloatingToolbarButton icon="annotation" label="标注" onClick={annotate} />
      <WorkbenchFloatingToolbarButton
        buttonRef={linkButtonRef}
        icon="link"
        label={state.isLink ? '编辑链接' : '插入链接'}
        active={state.isLink}
        onClick={openLinkEditor}
      />
    </div>,
    anchorElem
  )
}
