/**
 * 脚注交互族 —— 移植自 Lexical 版 WorkbenchFootnotePlugin 的交互侧
 * （粘贴链已由 pasteWiring 覆盖，插入命令属工具栏波次）。
 *
 * 逐字移植的交互语义：
 * - 悬停引用徽章显示定义内容浮层（z-[110]、实色白底、pointer-events-none）；
 *   missing 态显示「未找到 [^id] 的脚注定义」；
 * - 点击引用定位定义块并闪烁 1.2s（workbench-footnote-flash，复用 index.css 既有动画）；
 * - 点击定义徽章循环定位各引用（backCycleIndex 语义保留）；
 * - missing/unreferenced 属性投影：data-footnote-missing 写到 inline 包装
 *   （index.css 的选择器 `[data-footnote-missing='true'] .workbench-footnote-ref-pill`
 *   以包装为祖先命中徽章）；data-footnote-unreferenced 写到定义块元素。
 *
 * 状态采集走 nodes/footnoteNumbering.collectFootnoteStateFromBnDocument（w5 移植的
 * 编号引擎，文档 JSON 直读，对齐原版 collectFootnoteStateFromLexical 的无防抖语义）。
 *
 * 【冻结根因关联修正】missing/unreferenced 投影最初实现为 editor.onChange 后直接
 * setAttribute/removeAttribute 编辑器 DOM——该模式与 codeHighlight 的行号槽同源，
 * 经 PM MutationObserver 回读 → parseBetween 损伤 → updateState 重渲染销毁属性，
 * 实机实证轻则投影失效、重则自激死循环（见 codeHighlight.ts 文件头冻结分析）。
 * 修正为 PM 原生 Decoration.node 投影（footnoteStatusExtension）：属性由 PM 自身
 * patchAttributes 在 updateState 内应用（observer 停止态），CSS 选择器命中关系不变：
 * - inline 原子（footnoteRef）的 node decoration 落在 .bn-inline-content-section
 *   包装元素上，恰为 `[data-footnote-missing] .workbench-footnote-ref-pill` 的祖先；
 * - 块级（footnoteDef）的 node decoration 落在 .bn-block-content nodeDOM 上，原 CSS
 *   写在内层 .PlaygroundEditorTheme__footnoteDef 上——用后代选择器在 uxStyles 补一条
 *   等价样式（见 uxStyles.ts 说明）。
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useBlockNoteEditor, useEditorDOMElement } from '@blocknote/react'
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { collectFootnoteStateFromBnDocument } from '../nodes/footnoteNumbering'
import { closestInlineWrapper } from './domUtils'

// —————————————————————————————— missing/unreferenced 投影（PM decoration 通道） ——————————————————————————————

interface FootnoteScanDoc {
  descendants: (
    cb: (
      node: {
        type: { name: string }
        attrs: Record<string, unknown>
        nodeSize: number
      },
      pos: number
    ) => boolean | void
  ) => void
}

/** 扫描文档构建脚注状态 decoration：missing 引用 + unreferenced 定义（纯函数，测试可直调） */
export function buildFootnoteStatusDecorations(doc: FootnoteScanDoc): Decoration[] {
  const refIds = new Set<string>()
  const defIds = new Set<string>()
  interface ScanEntry {
    pos: number
    nodeSize: number
    kind: 'ref' | 'def'
    id: string
  }
  const entries: ScanEntry[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'footnoteRef') {
      const id = typeof node.attrs.footnoteId === 'string' ? node.attrs.footnoteId : ''
      if (id) {
        refIds.add(id)
        entries.push({ pos, nodeSize: node.nodeSize, kind: 'ref', id })
      }
      return false
    }
    if (node.type.name === 'footnoteDef') {
      const id = typeof node.attrs.footnoteId === 'string' ? node.attrs.footnoteId : ''
      if (id) {
        defIds.add(id)
        entries.push({ pos, nodeSize: node.nodeSize, kind: 'def', id })
      }
    }
    return true
  })
  const decorations: Decoration[] = []
  for (const entry of entries) {
    if (entry.kind === 'ref' && !defIds.has(entry.id)) {
      decorations.push(
        Decoration.node(entry.pos, entry.pos + entry.nodeSize, { 'data-footnote-missing': 'true' })
      )
    } else if (entry.kind === 'def' && !refIds.has(entry.id)) {
      decorations.push(
        Decoration.node(entry.pos, entry.pos + entry.nodeSize, { 'data-footnote-unreferenced': 'true' })
      )
    }
  }
  return decorations
}

export const mcFootnoteStatusPluginKey = new PluginKey<DecorationSet>('mcFootnoteStatus')

/**
 * 脚注状态投影的 tiptap 扩展（经 `_tiptapOptions.extensions` 挂载，挂接清单追加项）。
 * 每次文档变化重扫重建 DecorationSet；规模与脚注条目数线性，远小于全文档 tokenize。
 */
export const footnoteStatusExtension = Extension.create({
  name: 'mcFootnoteStatus',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: mcFootnoteStatusPluginKey,
        state: {
          init: (_config, state) =>
            DecorationSet.create(state.doc, buildFootnoteStatusDecorations(state.doc as unknown as FootnoteScanDoc)),
          apply: (tr, old, _oldState, newState) => {
            if (!tr.docChanged) return old
            return DecorationSet.create(
              newState.doc,
              buildFootnoteStatusDecorations(newState.doc as unknown as FootnoteScanDoc)
            )
          }
        },
        props: {
          decorations(state) {
            return mcFootnoteStatusPluginKey.getState(state)
          }
        }
      })
    ]
  }
})

interface FootnoteTip {
  id: string
  content: string
  missing: boolean
  left: number
  top: number
  width: number
  placement: 'above' | 'below'
}

const VIEWPORT_MARGIN = 8
const MAX_TIP_WIDTH = 360
const FLASH_DURATION_MS = 1200

function flashElement(el: HTMLElement): void {
  el.classList.remove('workbench-footnote-flash')
  // 强制重排以重启同一元素的动画（移植原版）
  void el.offsetWidth
  el.classList.add('workbench-footnote-flash')
  window.setTimeout(() => {
    el.classList.remove('workbench-footnote-flash')
  }, FLASH_DURATION_MS)
}

function findDefElementById(root: HTMLElement, id: string): HTMLElement | null {
  for (const el of root.querySelectorAll<HTMLElement>('.PlaygroundEditorTheme__footnoteDef[data-footnote-def-id]')) {
    if (el.getAttribute('data-footnote-def-id') === id) return el
  }
  return null
}

function findRefElementsById(root: HTMLElement, id: string): HTMLElement[] {
  const list: HTMLElement[] = []
  for (const el of root.querySelectorAll<HTMLElement>('[data-inline-content-type="footnoteRef"]')) {
    if (el.getAttribute('data-footnote-id') === id) list.push(el)
  }
  return list
}

/** 定义块徽章命中判定（移植原版：徽章在内容行内起点左侧的 ::before 区域） */
function isClickOnDefBadge(defEl: HTMLElement, event: MouseEvent): boolean {
  const rect = defEl.getBoundingClientRect()
  const firstChild = defEl.firstChild
  if (!firstChild) return false
  const range = document.createRange()
  if (firstChild.nodeType === Node.TEXT_NODE) {
    range.setStart(firstChild, 0)
    range.setEnd(firstChild, 0)
  } else {
    range.setStartBefore(firstChild)
    range.setEndBefore(firstChild)
  }
  const contentRect = range.getBoundingClientRect()
  if (contentRect.left <= rect.left) return false
  return (
    event.clientX >= rect.left &&
    event.clientX < contentRect.left &&
    event.clientY >= rect.top &&
    event.clientY <= Math.max(contentRect.bottom, rect.top + 32)
  )
}

export function MarkdownFootnoteInteractions(): JSX.Element | null {
  const editor = useBlockNoteEditor()
  const editorDom = useEditorDOMElement(editor)
  const [tip, setTip] = useState<FootnoteTip | null>(null)
  const activeRefEl = useRef<HTMLElement | null>(null)
  const backCycleIndexRef = useRef<Map<string, number>>(new Map())

  // 悬停浮层与点击定位
  useEffect(() => {
    if (!editorDom) return
    const root = editorDom

    const hideTip = (): void => {
      activeRefEl.current = null
      setTip(null)
    }

    const handlePointerOver = (event: PointerEvent): void => {
      const wrapper = closestInlineWrapper(event.target, 'footnoteRef', root)
      if (!wrapper) {
        hideTip()
        return
      }
      if (activeRefEl.current === wrapper) return

      const id = wrapper.getAttribute('data-footnote-id') ?? ''
      if (!id) {
        hideTip()
        return
      }

      const snapshot = collectFootnoteStateFromBnDocument(editor.document as unknown)
      const hasDef = snapshot.defIds.has(id)
      const content = hasDef ? (snapshot.definitions.get(id) ?? '') : ''

      const rect = wrapper.getBoundingClientRect()
      const width = Math.min(MAX_TIP_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2)
      const left = Math.min(
        Math.max(rect.left + rect.width / 2, width / 2 + VIEWPORT_MARGIN),
        window.innerWidth - width / 2 - VIEWPORT_MARGIN
      )
      const placement = rect.top > 72 ? 'above' : 'below'

      activeRefEl.current = wrapper
      setTip({
        id,
        content,
        missing: !hasDef,
        left,
        top: placement === 'above' ? rect.top - 8 : rect.bottom + 8,
        width,
        placement
      })
    }

    const handlePointerOut = (event: PointerEvent): void => {
      const current = activeRefEl.current
      const related = event.relatedTarget
      if (current && related instanceof Node && current.contains(related)) return
      hideTip()
    }

    const handleClick = (event: MouseEvent): void => {
      const target = event.target
      if (!(target instanceof Element)) return

      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && root.contains(selection.anchorNode)) return

      const refWrap = closestInlineWrapper(target, 'footnoteRef', root)
      if (refWrap) {
        const id = refWrap.getAttribute('data-footnote-id') ?? ''
        if (!id) return
        const defEl = findDefElementById(root, id)
        if (!defEl) return
        event.preventDefault()
        hideTip()
        defEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
        flashElement(defEl)
        return
      }

      const defEl = target.closest('.PlaygroundEditorTheme__footnoteDef[data-footnote-def-id]')
      if (defEl instanceof HTMLElement && root.contains(defEl) && isClickOnDefBadge(defEl, event)) {
        const id = defEl.getAttribute('data-footnote-def-id') ?? ''
        if (!id) return
        const refs = findRefElementsById(root, id)
        if (refs.length === 0) return
        event.preventDefault()
        const nextIdx = ((backCycleIndexRef.current.get(id) ?? -1) + 1) % refs.length
        backCycleIndexRef.current.set(id, nextIdx)
        const targetRef = refs[nextIdx]
        targetRef.scrollIntoView({ behavior: 'smooth', block: 'center' })
        flashElement(targetRef)
      }
    }

    root.addEventListener('pointerover', handlePointerOver)
    root.addEventListener('pointerout', handlePointerOut)
    root.addEventListener('click', handleClick)
    window.addEventListener('scroll', hideTip, { capture: true, passive: true })
    window.addEventListener('blur', hideTip)
    return () => {
      root.removeEventListener('pointerover', handlePointerOver)
      root.removeEventListener('pointerout', handlePointerOut)
      root.removeEventListener('click', handleClick)
      window.removeEventListener('scroll', hideTip, true)
      window.removeEventListener('blur', hideTip)
    }
  }, [editor, editorDom])

  if (!tip) return null

  return createPortal(
    <div
      role="tooltip"
      // z-[110] 压在普通浮层之上；实色白底避免正文透底（逐字移植原版样式）
      className="pointer-events-none fixed z-[110] rounded-lg border border-black/10 bg-white px-2.5 py-1.5 text-caption text-text-primary shadow-lg dark:border-white/10 dark:bg-gray-800"
      style={{
        left: tip.left,
        top: tip.top,
        maxWidth: tip.width,
        transform: tip.placement === 'above' ? 'translate(-50%, -100%)' : 'translate(-50%, 0)'
      }}
    >
      <div className="flex items-start gap-2">
        <span
          className={`shrink-0 rounded px-1.5 py-0.5 text-tiny font-semibold leading-none ${
            tip.missing
              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
              : 'bg-primary/15 text-primary'
          }`}
        >
          {tip.id}
        </span>
        <div className="min-w-0 flex-1 break-words leading-relaxed">
          {tip.missing ? (
            <span className="text-amber-700 dark:text-amber-300">
              未找到 [^{tip.id}] 的脚注定义
            </span>
          ) : tip.content ? (
            <span>{tip.content}</span>
          ) : (
            <span className="text-text-secondary">（空脚注内容，点击可跳转编辑）</span>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
