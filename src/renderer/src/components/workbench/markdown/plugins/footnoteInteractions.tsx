/**
 * 脚注交互族（粘贴链由 pasteWiring 覆盖，插入命令属工具栏）。
 *
 * 交互语义：
 * - 悬停引用徽章显示定义内容浮层（z-[110]、实色白底、可进入浮层点击链接）；
 *   missing 态显示「未找到 [^id] 的脚注定义」；
 * - 点击引用打开定义编辑菜单，菜单内可定位定义块并闪烁 1.2s；
 * - 点击定义徽章循环定位各引用（backCycleIndex 语义保留）；
 * - missing/unreferenced 属性投影：data-footnote-missing 写到 inline 包装
 *   （index.css 的选择器 `[data-footnote-missing='true'] .workbench-footnote-ref-pill`
 *   以包装为祖先命中徽章）；data-footnote-unreferenced 写到定义块元素。
 *
 * 状态采集走 nodes/footnoteNumbering.collectFootnoteStateFromBnDocument
 * （文档 JSON 直读，无防抖）。
 *
 * missing/unreferenced 投影走 PM 原生 Decoration.node（footnoteStatusExtension）：
 * 禁止在 update/onChange 链路 setAttribute（根因见 codeHighlight.ts 文件头）。
 * 属性由 PM 自身
 * patchAttributes 在 updateState 内应用（observer 停止态），CSS 选择器命中关系不变：
 * - inline 原子（footnoteRef）的 node decoration 落在 .bn-inline-content-section
 *   包装元素上，恰为 `[data-footnote-missing] .workbench-footnote-ref-pill` 的祖先；
 * - 块级（footnoteDef）的 node decoration 落在 .bn-block-content nodeDOM 上，原 CSS
 *   写在内层 .PlaygroundEditorTheme__footnoteDef 上——用后代选择器在 uxStyles 补一条
 *   等价样式（见 uxStyles.ts 说明）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useBlockNoteEditor, useEditorDOMElement } from '@blocknote/react'
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { AttrStep, DocAttrStep } from '@tiptap/pm/transform'
import { useWorkbenchPaneStoreApi } from '../../../../store/workbenchPaneContext'
import { useReaderScopeAttributes } from '../darkCanvasContext'
import { collectFootnoteStateFromBnDocument } from '../nodes/footnoteNumbering'
import { parseInlineLines } from '../core/irParse'
import { serializeIrInline } from '../core/irSerialize'
import { irInlineToVisibleText } from '../core/irVisibleText'
import { plainTextToBnInlines } from '../core/irBlockNote'
import { closestInlineWrapper, posAtDomElement } from './domUtils'
import WorkbenchFootnoteRefPopover from '../../WorkbenchFootnoteRefPopover'
import { isWorkbenchLocalFileLink, resolveWorkbenchLocalFileLink } from '../../workbenchLinks'
import {
  findFootnoteDefBlock,
  findFootnoteRefPos,
  removeInlineNodeAt,
  setFootnoteDefMarkdown
} from '../toolbar/toolbarLogic'

/** 引用编辑菜单的打开态（锚点取徽章矩形；定义内容保存时重扫） */
interface FootnoteRefMenuState {
  id: string
  /** 被点击引用原子的 PM 位置（删除时精确定位，同 id 复用不误伤其他引用） */
  refPos: number | null
  anchorRect: DOMRect
  content: string | null
  hasDefinition: boolean
}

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

/** 区间内（±扩张后）是否触及 footnoteRef/footnoteDef 节点——增量门控的触碰判定 */
function rangeTouchesFootnoteNode(doc: FootnoteScanDoc, from: number, to: number): boolean {
  const size = (doc as unknown as { content: { size: number } }).content.size
  const scanFrom = Math.max(0, Math.min(from, size))
  const scanTo = Math.max(scanFrom, Math.min(to, size))
  let hit = false
  ;(
    doc as unknown as {
      nodesBetween: (
        from: number,
        to: number,
        cb: (node: unknown, pos: number) => boolean | void
      ) => void
    }
  ).nodesBetween(scanFrom, scanTo, (node) => {
    if (hit) return false
    const name = (node as { type: { name: string } }).type.name
    if (name === 'footnoteRef' || name === 'footnoteDef') {
      hit = true
      return false
    }
    return true
  })
  return hit
}

/**
 * 脚注状态投影的 tiptap 扩展（经 `_tiptapOptions.extensions` 挂载，挂接清单追加项）。
 * 增量门控（2026-12-03 大文档性能实证修订，替换原「每事务全量重扫」）：
 * missing/unreferenced 的判定是全局性的（引用与定义可相隔任意远），无法用
 * 区间扫描替代全量重扫；但纯文本键入根本不产生/消灭脚注节点，此时只需
 * `DecorationSet.map()` 平移。门控：事务的新旧两侧坐标区间（±2 扩张，宁宽勿窄）
 * 任一侧触及 footnoteRef/footnoteDef 才全量重扫；AttrStep（脚注 id 存 attr）
 * changedRange 覆盖不到，同样全量重扫兜底。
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
            const doc = newState.doc as unknown as FootnoteScanDoc
            const attrStepped = tr.steps.some((step) => step instanceof AttrStep || step instanceof DocAttrStep)
            const range = tr.changedRange()
            if (!range && !attrStepped) return old
            if (!attrStepped && range) {
              const inverse = tr.mapping.invert()
              // 新文档侧 ±1、before 侧 ±2 的不对称扩张：逆映射跨删除区时位置收敛
              // 存在 ±1 以内的对齐误差（assoc 方向两端各一），before 侧多扩一格吸收，
              // 保守方向只有误报（多一次区间扫描），无误报代价外的正确性影响
              const touches =
                rangeTouchesFootnoteNode(doc, range.from - 1, range.to + 1) ||
                rangeTouchesFootnoteNode(
                  tr.before as unknown as FootnoteScanDoc,
                  inverse.map(range.from, 1) - 2,
                  inverse.map(range.to, -1) + 2
                )
              if (!touches) return old.map(tr.mapping, tr.doc)
            }
            return DecorationSet.create(
              newState.doc,
              buildFootnoteStatusDecorations(doc)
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
const TIP_HIDE_DELAY_MS = 140

/** 非链接行内语法按 Markdown 原样展示；链接只显示标签文本，点击目标取真实 URL。 */
function FootnoteTipContent({
  markdown,
  onOpenLink
}: {
  markdown: string
  onOpenLink: (href: string) => void
}): JSX.Element {
  const inlines = useMemo(() => parseInlineLines(markdown.split('\n')), [markdown])
  return (
    <>
      {inlines.map((inline, index) => {
        if (inline.kind === 'hardBreak') return <br key={index} />
        const raw = serializeIrInline([inline])
        if (inline.kind !== 'link') return <span key={index}>{raw}</span>
        const label = irInlineToVisibleText(inline.text) || '链接'
        return (
          <button
            key={index}
            type="button"
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              onOpenLink(inline.url)
            }}
            className="inline cursor-pointer border-0 bg-transparent p-0 text-left text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
          >
            {label}
          </button>
        )
      })}
    </>
  )
}

function flashElement(el: HTMLElement): void {
  el.classList.remove('workbench-footnote-flash')
  // 强制重排以重启同一元素的动画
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

/** 定义块徽章命中判定（徽章在内容行内起点左侧的 ::before 区域） */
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
  const readerAttributes = useReaderScopeAttributes()
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const [tip, setTip] = useState<FootnoteTip | null>(null)
  const [refMenu, setRefMenu] = useState<FootnoteRefMenuState | null>(null)
  const activeRefEl = useRef<HTMLElement | null>(null)
  const tipEl = useRef<HTMLDivElement | null>(null)
  const tipHideTimer = useRef<number | null>(null)
  const backCycleIndexRef = useRef<Map<string, number>>(new Map())

  const cancelScheduledTipHide = useCallback((): void => {
    if (tipHideTimer.current === null) return
    window.clearTimeout(tipHideTimer.current)
    tipHideTimer.current = null
  }, [])

  const hideTip = useCallback((): void => {
    cancelScheduledTipHide()
    activeRefEl.current = null
    setTip(null)
  }, [cancelScheduledTipHide])

  const scheduleTipHide = useCallback((): void => {
    cancelScheduledTipHide()
    tipHideTimer.current = window.setTimeout(() => {
      tipHideTimer.current = null
      activeRefEl.current = null
      setTip(null)
    }, TIP_HIDE_DELAY_MS)
  }, [cancelScheduledTipHide])

  const openHref = useCallback(
    (href: string): void => {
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
    },
    [wbStoreApi]
  )

  /** 跳转定义块并闪烁（原引用点击语义的显式化——经菜单的「定位定义」触发） */
  const locateDefinition = (id: string): void => {
    if (!editorDom) return
    const defEl = findDefElementById(editorDom, id)
    if (!defEl) return
    defEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
    flashElement(defEl)
  }

  // 悬停浮层与点击定位
  useEffect(() => {
    if (!editorDom) return
    const root = editorDom

    const handlePointerOver = (event: PointerEvent): void => {
      cancelScheduledTipHide()
      const wrapper = closestInlineWrapper(event.target, 'footnoteRef', root)
      if (!wrapper) {
        scheduleTipHide()
        return
      }
      if (activeRefEl.current === wrapper) return

      const id = wrapper.getAttribute('data-footnote-id') ?? ''
      if (!id) {
        scheduleTipHide()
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
      if (
        current &&
        related instanceof Node &&
        (current.contains(related) || tipEl.current?.contains(related))
      ) {
        return
      }
      scheduleTipHide()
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
        event.preventDefault()
        event.stopPropagation()
        hideTip()
        // 点击引用打开编辑菜单（替代原跳转语义：阅读位置不被打断，
        // 跳转动作显式收敛为菜单内的「定位定义」）
        // 视图访问直读内部字段 editorView：tiptap prosemirrorView 访问器是抛错型代理，
        // ?? 与可选链都不构成保护（2026-12-06 F1 同类实证）；未挂载时 posAtDOM 降级为 -1
        const liveView =
          (editor as unknown as { _tiptapEditor?: { editorView?: { posAtDOM: (node: Node, offset: number) => number } | null } })
            ._tiptapEditor?.editorView ?? { posAtDOM: () => -1 }
        const refPos = posAtDomElement(
          liveView,
          refWrap
        )
        const snapshot = collectFootnoteStateFromBnDocument(editor.document as unknown)
        const hasDef = snapshot.defIds.has(id)
        setRefMenu({
          id,
          refPos,
          anchorRect: refWrap.getBoundingClientRect(),
          content: hasDef ? (snapshot.definitions.get(id) ?? '') : null,
          hasDefinition: hasDef
        })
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
      cancelScheduledTipHide()
      root.removeEventListener('pointerover', handlePointerOver)
      root.removeEventListener('pointerout', handlePointerOut)
      root.removeEventListener('click', handleClick)
      window.removeEventListener('scroll', hideTip, true)
      window.removeEventListener('blur', hideTip)
    }
  }, [cancelScheduledTipHide, editor, editorDom, hideTip, scheduleTipHide])

  const closeRefMenu = (): void => setRefMenu(null)

  /** 菜单保存：定义存在则整体替换 Markdown；缺失则在文末补全定义块 */
  const handleSaveDefinition = (text: string): void => {
    if (!refMenu) return
    const defBlock = findFootnoteDefBlock(editor, refMenu.id)
    if (defBlock) {
      setFootnoteDefMarkdown(editor, defBlock.id, text)
    } else {
      const defJson = {
        type: 'footnoteDef',
        props: { footnoteId: refMenu.id },
        content: plainTextToBnInlines(text)
      }
      const doc = editor.document as Array<{ id?: string }>
      const last = doc[doc.length - 1]
      if (last?.id) {
        editor.insertBlocks([defJson as never], last.id as never, 'after')
      }
    }
  }

  /** 菜单删除引用：只删当前引用原子（1 对多复用不误伤），定义块保留 */
  const handleDeleteRef = (): void => {
    if (!refMenu) return
    let pos = refMenu.refPos
    if (pos === null) {
      // posAtDOM 失败兜底：按 id 找首个引用（单引用场景等价）
      const state = (editor._tiptapEditor as unknown as { state: { doc: never } }).state
      pos = findFootnoteRefPos(state.doc as never, refMenu.id)
    }
    if (pos === null) return
    removeInlineNodeAt(editor, pos, 'footnoteRef')
  }

  return (
    <>
      {tip
        ? createPortal(
            <div
              ref={tipEl}
              role="tooltip"
              {...readerAttributes}
              // z-[110] 压在普通浮层之上；实色白底避免正文透底（既定样式）
              className="pointer-events-auto fixed z-[110] rounded-lg border border-black/10 bg-white px-2.5 py-1.5 text-caption text-text-primary shadow-lg reader-dark:border-white/10 reader-dark:bg-gray-800"
              style={{
                left: tip.left,
                top: tip.top,
                maxWidth: tip.width,
                transform: tip.placement === 'above' ? 'translate(-50%, -100%)' : 'translate(-50%, 0)'
              }}
              onPointerEnter={cancelScheduledTipHide}
              onPointerLeave={hideTip}
            >
              <div className="min-w-0 whitespace-pre-wrap break-words leading-relaxed">
                {tip.missing ? (
                  <span className="text-amber-700 reader-dark:text-amber-300">未找到脚注定义</span>
                ) : tip.content ? (
                  <FootnoteTipContent
                    markdown={tip.content}
                    onOpenLink={(href) => {
                      openHref(href)
                      hideTip()
                    }}
                  />
                ) : (
                  <span className="text-text-secondary">（空脚注内容）</span>
                )}
              </div>
            </div>,
            document.body
          )
        : null}
      {refMenu ? (
        <WorkbenchFootnoteRefPopover
          anchorRect={refMenu.anchorRect}
          footnoteId={refMenu.id}
          initialContent={refMenu.content}
          hasDefinition={refMenu.hasDefinition}
          onSave={handleSaveDefinition}
          onLocate={() => locateDefinition(refMenu.id)}
          onDeleteRef={handleDeleteRef}
          onClose={closeRefMenu}
        />
      ) : null}
    </>
  )
}
