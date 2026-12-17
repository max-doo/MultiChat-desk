/**
 * 飞书式框选与整块拖拽移动 —— 内容区域外部空白起拖框选多行块；
 * 块选区内的行可按住拖拽整体移动（复用侧菜单拖拽手柄同一套 BN 管线）。
 *
 * 交互契约（对齐飞书，用户确认版）：
 * - 框选触发区严格限定在「内容区域之外」：编辑器左右 gutter（article 留白）、
 *   舞台/画布空白、末块下方空白。判定方式：mousedown 目标元素本身就是
 *   [data-workbench-stage] / [data-workbench-article] / .wb-reader-canvas /
 *   .bn-root / .bn-editor——点击落在编辑器 block 树内部的任何位置
 *   （含块间空隙、行内文字右侧空白）一律保持原生光标/文本选择；
 * - 拖动超过阈值渲染蓝色半透明框选矩形，纵向命中的行实时高亮；
 *   命中判定只看纵向重叠，命中行按文档序取首末构成连续区间；
 * - 松手落地为「块选区」：跨块 TextSelection，端点恰好压在首尾命中行的
 *   blockContainer 边界上，类型为 BN 内部的 MultipleNodeSelection——
 *   浏览器原生渲染整块高亮（表格/图片/代码块等无文本块同样呈现选中态），
 *   复制/剪切/Backspace/Delete 走 PM 原生 range 语义；
 *   必须用 BN 自己的 MultipleNodeSelection 类实例而非 TextSelection：
 *   侧菜单拖拽管线（dragging.ts 的 Hn）用 instanceof MultipleNodeSelection
 *   + nodes.length>1 判定多选整体移动，TextSelection 在多块同层时
 *   $anchor.node()===$head.node()（同一 blockGroup）会被判成单块拖拽——
 *   即「多行选中只能拖动一行」的缺陷根因。该类未公开导出，但 BN 内部
 *   已用 Selection.jsonID('multiple-node') 注册，经
 *   Selection.fromJSON(doc, {type:'multiple-node', anchor, head}) 即可
 *   拿到真身类实例（同一 prosemirror-state 模块实例共享注册表）；
 * - 块选区上键入字符/Enter/IME 上屏 = 删除选中块并以字符新建段落
 *   （PM 原生文本插入对边界选区会把内容插进错误位置，CDP 实证必须拦截）；
 * - 块选区内的行拖起来移动：块选区生效期间选中行挂 draggable，
 *   原生 HTML5 dragstart 经 document capture 拦截后委托
 *   sideMenuExt.blockDragStart——与侧菜单拖拽手柄完全同一入口：
 *   dataTransfer 载荷、dragend 清理、blockDropHandling 落点管线、
 *   拖出编辑器的 AI/Agent 输入框注入守卫（blockDragState）全链路复用，
 *   本组件零自造移动逻辑；
 * - ESC 取消进行中的框选。
 *
 * 块选区的身份判定（heuristic）：MultipleNodeSelection（nodes 数组全是
 * blockContainer），或两端点压在 blockContainer 边界上的 TextSelection
 * （构造回退形态）。该形态天然区分于任何普通文本选区（文本端点必在
 * inline 内容内）。注意选区映射在任何文档变更后会吸附/退化——
 * 块选区是「一次性」的，与飞书语义一致。
 */
import { useEffect, useState } from 'react'
import { useBlockNoteEditor, useExtension } from '@blocknote/react'
import { getNodeById, type BlockNoteEditor } from '@blocknote/core'
import { SideMenuExtension } from '@blocknote/core/extensions'
import { Selection, TextSelection } from '@tiptap/pm/state'
import { isKeyboardEventOwnedByEditor } from '../core/blockSelection'
import { generateBnBlockId } from '../core/irBlockNote'
import { serializeBlockToMarkdown } from './slashMenu'
import { MC_MARKDOWN_BLOCK_MIME, endMarkdownBlockDrag, startMarkdownBlockDrag } from '../blockDragState'
import {
  marqueeHitRange,
  marqueeThresholdCrossed,
  normalizeMarqueeRect,
  type MarqueeRect,
  type MarqueeRow
} from './marqueeSelectionLogic'

/** 框选触发宿主白名单：mousedown 目标元素本身命中其一才视为「内容区域外部」。
 *  必须是直接命中（不做祖先链上溯）——编辑器 block 树内部的任何元素
 *  （含 .bn-block-group/.bn-block/.bn-block-content 等结构元素）都不是触发区，
 *  内容区域内的空白一律保持原生光标/文本选择语义 */
const MARQUEE_HOST_SELECTOR =
  '[data-workbench-stage], [data-workbench-article], .wb-reader-canvas, .bn-root, .bn-editor'

const HIT_CLASS = 'mc-bn-marquee-hit'
const ROW_DRAGGABLE_CLASS = 'mc-bn-blocksel-row'
const AUTOSCROLL_EDGE_PX = 48
const AUTOSCROLL_MAX_SPEED = 18

/** sideMenuExt 的最小类型（与 slashMenu.tsx 同一接口形状） */
interface SideMenuExt {
  blockDragStart: (event: { dataTransfer: DataTransfer | null; clientY: number }, block: unknown) => void
  blockDragEnd: () => void
}

interface PmView {
  dom: HTMLElement
  state: {
    doc: {
      resolve: (pos: number) => {
        nodeBefore: { type: { name: string } } | null
        nodeAfter: { type: { name: string } } | null
      }
    }
    tr: {
      setSelection: (sel: never) => { scrollIntoView: () => unknown }
    }
  }
  dispatch: (tr: unknown) => void
  posAtCoords: (coords: { left: number; top: number }) => { pos: number } | null
  focus: () => void
}

function readPmView(editor: BlockNoteEditor): PmView | null {
  const tiptapView = (editor as unknown as { _tiptapEditor?: { view?: PmView } })._tiptapEditor?.view
  if (tiptapView?.dom instanceof HTMLElement) return tiptapView
  try {
    const view = (editor as unknown as { prosemirrorView?: PmView }).prosemirrorView
    return view?.dom instanceof HTMLElement ? view : null
  } catch {
    return null
  }
}

function readPmState(editor: BlockNoteEditor): { doc: unknown; selection: unknown } | null {
  const tiptapState = (
    editor as unknown as { _tiptapEditor?: { state?: { doc: unknown; selection: unknown } } }
  )._tiptapEditor?.state
  if (tiptapState?.doc) return tiptapState
  try {
    const state = (editor as unknown as { prosemirrorState?: { doc: unknown; selection: unknown } })
      .prosemirrorState
    return state?.doc ? state : null
  } catch {
    return null
  }
}

/**
 * 在 ProseMirror DOMObserver 暂停窗口内写入编辑器 DOM（class/draggable）。
 * renderFrame 块（如 codeBlock）的 frame 根是 .bn-block 的子节点而非 slot，
 * BN 的 frameNodeViewHooks.ignoreMutation 不会豁免 .bn-block 上的属性变更，
 * 裸写 DOM 会触发 readDOMChange 重建 NodeView 并覆写 MultipleNodeSelection。
 */
function runWithoutPmObserver(editor: BlockNoteEditor, fn: () => void): void {
  const view = readPmView(editor) as (PmView & {
    domObserver?: { stopped?: (cb: () => void) => void }
  }) | null
  if (typeof view?.domObserver?.stopped === 'function') {
    view.domObserver.stopped(fn)
  } else {
    fn()
  }
}

/** 向上找到滚动容器：优先 canvas 标记，兜底 computed overflow 扫描，最终回落 document */
function findScrollContainer(editorDom: HTMLElement): HTMLElement | null {
  const canvas = editorDom.closest<HTMLElement>('.wb-reader-canvas')
  if (canvas) return canvas
  let node: HTMLElement | null = editorDom.parentElement
  while (node) {
    const style = window.getComputedStyle(node)
    if (/(auto|scroll)/.test(style.overflowY)) return node
    node = node.parentElement
  }
  return null
}

/** mousedown 目标是否就是「内容区域外部」结构元素本身 */
function isMarqueeHostTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return target.matches(MARQUEE_HOST_SELECTOR)
}

/** 收集可见行：每个 .bn-block 的直接内容行 rect（文档空间），零尺寸（隐藏/未挂载）跳过 */
function measureRows(editorDom: HTMLElement, scroller: Element | Document): MarqueeRow[] {
  const scrollTop = scroller instanceof Document ? (scroller.scrollingElement?.scrollTop ?? 0) : scroller.scrollTop
  const rows: MarqueeRow[] = []
  for (const block of editorDom.querySelectorAll<HTMLElement>('.bn-block[data-id]')) {
    const content = block.querySelector<HTMLElement>(':scope > .bn-block-content')
    if (!content) continue
    const rect = content.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) continue
    rows.push({
      id: block.getAttribute('data-id') ?? '',
      top: rect.top + scrollTop,
      bottom: rect.bottom + scrollTop
    })
  }
  return rows.filter((row) => row.id.length > 0)
}

/** 文档序块边界表：一次 PM 遍历收集全部 blockContainer 的 id/位置/尺寸/深度 */
interface BlockSpan {
  id: string
  posBeforeNode: number
  nodeSize: number
  depth: number
}

function collectBlockSpans(editor: BlockNoteEditor): BlockSpan[] {
  try {
    const state = readPmState(editor)
    const doc = state?.doc as {
      descendants: (fn: (node: never, pos: number) => boolean | void) => void
    } | undefined
    if (!doc) return []
    const spans: BlockSpan[] = []
    doc.descendants((node: never, pos: number) => {
      const typed = node as { type?: { name?: string }; attrs?: { id?: string }; nodeSize: number }
      if (typed.type?.name === 'blockContainer' && typeof typed.attrs?.id === 'string') {
        spans.push({ id: typed.attrs.id, posBeforeNode: pos, nodeSize: typed.nodeSize, depth: 0 })
        return false
      }
      return true
    })
    // 深度补充：容器 depth = 其 blockGroup 层数——用嵌套关系推导代价高，
    // 本组件只用 posBeforeNode/nodeSize，depth 字段保留为 0（不使用）。
    return spans
  } catch {
    return []
  }
}

/** 构造 BN 真身 MultipleNodeSelection：经 Selection.fromJSON 注册表派发。
 *  anchor/head 必须落在首尾块所属 blockGroup 的内部边界上
 *  （posBeforeNode(首容器) / posBeforeNode(末容器)+nodeSize）——
 *  BN 的收集逻辑要求锚点 node() 是容器们的共同父节点。
 *  嵌套/跨层场景不满足时返回 null（调用方回退边界 TextSelection）。 */
function createMultipleBlockSelection(
  doc: never,
  anchorPos: number,
  headPos: number
): { anchor: number; head: number; nodes: unknown[] } | null {
  try {
    const resolvedAnchor = (doc as { resolve: (pos: number) => { depth: number } }).resolve(anchorPos)
    const resolvedHead = (doc as { resolve: (pos: number) => { depth: number } }).resolve(headPos)
    if (resolvedAnchor.depth !== 1 || resolvedHead.depth !== 1) return null
    const sel = Selection.fromJSON(doc as never, {
      type: 'multiple-node',
      anchor: anchorPos,
      head: headPos
    } as never) as unknown as { anchor: number; head: number; nodes?: unknown[] }
    if (!Array.isArray(sel.nodes) || sel.nodes.length === 0) return null
    return sel as { anchor: number; head: number; nodes: unknown[] }
  } catch {
    return null
  }
}

/** 当前 selection 是否为块选区：BN MultipleNodeSelection（nodes 全为
 *  blockContainer），或两端点都压在 blockContainer 边界上的 TextSelection */
function readBlockSelection(editor: BlockNoteEditor): { anchor: number; head: number } | null {
  const view = readPmView(editor)
  if (!view) return null
  const state = readPmState(editor)
  const selection = state?.selection
  if (!selection) return null
  const withNodes = selection as { nodes?: unknown[]; empty?: boolean } | null | undefined
  const isMultipleNodeSelection =
    Array.isArray(withNodes?.nodes) &&
    withNodes.nodes.length > 0 &&
    withNodes.nodes.every(
      (node) => (node as { type?: { name?: string } })?.type?.name === 'blockContainer'
    )
  if ((selection as { empty: boolean }).empty) return null
  const anchor = (selection as unknown as { anchor: number }).anchor
  const head = (selection as unknown as { head: number }).head
  if (isMultipleNodeSelection) {
    return { anchor: Math.min(anchor, head), head: Math.max(anchor, head) }
  }
  if (!(selection instanceof TextSelection)) return null
  const doc = view.state.doc
  const isBoundary = (pos: number): boolean => {
    const resolved = doc.resolve(pos)
    const before = resolved.nodeBefore?.type?.name
    const after = resolved.nodeAfter?.type?.name
    const valid = (name: string | undefined): boolean => name === undefined || name === 'blockContainer'
    return valid(before) && valid(after)
  }
  if (!isBoundary(anchor) || !isBoundary(head)) return null
  return { anchor: Math.min(anchor, head), head: Math.max(anchor, head) }
}

type Phase = 'idle' | 'armed' | 'active'

interface DragState {
  phase: Phase
  anchorDocX: number
  anchorDocY: number
  lastClientX: number
  lastClientY: number
  insideEditor: boolean
  rows: MarqueeRow[]
  hitIds: string[]
  rafId: number | null
}

interface OverlayRect {
  left: number
  top: number
  width: number
  height: number
}

export function MarkdownMarqueeSelection(): JSX.Element | null {
  const editor = useBlockNoteEditor() as unknown as BlockNoteEditor
  const sideMenuExt = useExtension(SideMenuExtension as never) as unknown as SideMenuExt
  const [overlayRect, setOverlayRect] = useState<OverlayRect | null>(null)

  // ———————————————————— 块选区行的 draggable 挂载（整块拖拽移动的入口接线） ————————————————————
  //
  // 块选区生效期间：覆盖行挂 draggable + grab 光标类；选区消亡即摘除。
  // 原生 HTML5 dragstart 由 document capture 监听接管（见下方 effect），
  // 委托 sideMenuExt.blockDragStart——与侧菜单拖拽手柄同一入口。
  // 不在 mousedown 上 preventDefault：Chromium 实证会完全抑制拖拽启动。
  useEffect(() => {
    const editorDom = readPmView(editor)?.dom
    if (!editorDom) return

    let appliedIds: string[] = []

    const stripDraggable = (): void => {
      if (appliedIds.length === 0) return
      runWithoutPmObserver(editor, () => {
        for (const id of appliedIds) {
          const el = editorDom.querySelector(`.bn-block[data-id="${CSS.escape(id)}"]`)
          el?.removeAttribute('draggable')
          el?.classList.remove(ROW_DRAGGABLE_CLASS)
        }
      })
      appliedIds = []
    }

    const applyDraggable = (): void => {
      const blockSel = readBlockSelection(editor)
      if (!blockSel) {
        stripDraggable()
        return
      }
      const spans = collectBlockSpans(editor)
      const covered = spans
        .filter(
          (span) =>
            span.posBeforeNode >= blockSel.anchor && span.posBeforeNode + span.nodeSize <= blockSel.head
        )
        .map((span) => span.id)
      const prev = new Set(appliedIds)
      const next = new Set(covered)
      const toRemove = appliedIds.filter((id) => !next.has(id))
      const toAdd = covered.filter((id) => !prev.has(id))
      if (toRemove.length > 0 || toAdd.length > 0) {
        runWithoutPmObserver(editor, () => {
          // 移除失效行
          for (const id of toRemove) {
            const el = editorDom.querySelector(`.bn-block[data-id="${CSS.escape(id)}"]`)
            el?.removeAttribute('draggable')
            el?.classList.remove(ROW_DRAGGABLE_CLASS)
          }
          // 挂载新增行
          for (const id of toAdd) {
            const el = editorDom.querySelector(`.bn-block[data-id="${CSS.escape(id)}"]`)
            el?.setAttribute('draggable', 'true')
            el?.classList.add(ROW_DRAGGABLE_CLASS)
          }
        })
      }
      appliedIds = covered
    }

    const unsubscribe = editor.onSelectionChange(() => applyDraggable())
    applyDraggable()
    return () => {
      unsubscribe()
      stripDraggable()
    }
  }, [editor])

  // ———————————————————— 行拖拽接管：dragstart 委托侧菜单管线 ————————————————————
  //
  // document capture 早于 PM/其他监听：识别「拖拽源是块选区覆盖行」后，
  // 以被拖行的块对象调用 blockDragStart（Hn 内部检测到多选选区会整块序列化）。
  // text/plain 用项目 IR 通道覆写（与手柄同一实践），外向注入守卫经
  // MC_MARKDOWN_BLOCK_MIME + startMarkdownBlockDrag 激活。
  useEffect(() => {
    const editorDom = readPmView(editor)?.dom
    if (!editorDom) return

    const onDragStart = (event: DragEvent): void => {
      const target = event.target instanceof Element ? event.target : null
      const rowBlock = target?.closest('.bn-block[data-id]')
      if (!rowBlock || !editorDom.contains(rowBlock)) return
      if (!rowBlock.classList.contains(ROW_DRAGGABLE_CLASS)) return
      const rowId = rowBlock.getAttribute('data-id') ?? ''
      const block = rowId ? editor.getBlock(rowId) : null
      if (!block) return
      sideMenuExt.blockDragStart({ dataTransfer: event.dataTransfer, clientY: event.clientY }, block as never)
      // 多选 markdown 载荷：覆盖行按文档序逐块序列化拼接（与手柄同款 IR 通道）
      const blockSel = readBlockSelection(editor)
      if (blockSel) {
        const spans = collectBlockSpans(editor)
        const covered = spans
          .filter(
            (span) =>
              span.posBeforeNode >= blockSel.anchor && span.posBeforeNode + span.nodeSize <= blockSel.head
          )
          .map((span) => span.id)
        const pieces = covered
          .map((id) => {
            const entry = editor.getBlock(id)
            return entry ? serializeBlockToMarkdown(entry) : ''
          })
          .filter((piece) => piece.length > 0)
        if (pieces.length > 0) {
          const markdown = pieces.join('\n\n')
          event.dataTransfer?.setData('text/plain', markdown)
          event.dataTransfer?.setData(MC_MARKDOWN_BLOCK_MIME, '1')
          startMarkdownBlockDrag({ text: markdown, blockType: 'multiple' })
        }
      }
    }

    const onDragEnd = (): void => {
      endMarkdownBlockDrag()
      sideMenuExt.blockDragEnd()
    }

    document.addEventListener('dragstart', onDragStart, true)
    document.addEventListener('dragend', onDragEnd, true)
    return () => {
      document.removeEventListener('dragstart', onDragStart, true)
      document.removeEventListener('dragend', onDragEnd, true)
    }
  }, [editor, sideMenuExt])

  // ———————————————————— 框选手势 ————————————————————
  useEffect(() => {
    const view = readPmView(editor)
    if (!view) return
    const editorDom = view.dom
    const scroller: Element | Document = findScrollContainer(editorDom) ?? document
    const host: HTMLElement | null =
      editorDom.closest<HTMLElement>('[data-workbench-editor]') ??
      editorDom.closest<HTMLElement>('.wb-reader-canvas') ??
      editorDom.parentElement
    if (!host) return

    const scrollLeftOf = (): number =>
      scroller instanceof Document ? (scroller.scrollingElement?.scrollLeft ?? 0) : scroller.scrollLeft
    const scrollTopOf = (): number =>
      scroller instanceof Document ? (scroller.scrollingElement?.scrollTop ?? 0) : scroller.scrollTop
    const docX = (clientX: number): number => clientX + scrollLeftOf()
    const docY = (clientY: number): number => clientY + scrollTopOf()

    const state: DragState = {
      phase: 'idle',
      anchorDocX: 0,
      anchorDocY: 0,
      lastClientX: 0,
      lastClientY: 0,
      insideEditor: false,
      rows: [],
      hitIds: [],
      rafId: null
    }

    const blockElementById = (id: string): Element | null =>
      editorDom.querySelector(`.bn-block[data-id="${CSS.escape(id)}"]`)

    const clearHitClasses = (): void => {
      if (state.hitIds.length === 0) return
      runWithoutPmObserver(editor, () => {
        for (const id of state.hitIds) {
          blockElementById(id)?.classList.remove(HIT_CLASS)
        }
      })
      state.hitIds = []
    }

    const paintHitClasses = (ids: string[]): void => {
      const prev = new Set(state.hitIds)
      const next = new Set(ids)
      const toAdd = ids.filter((id) => !prev.has(id))
      const toRemove = state.hitIds.filter((id) => !next.has(id))
      if (toAdd.length > 0 || toRemove.length > 0) {
        runWithoutPmObserver(editor, () => {
          for (const id of toAdd) {
            blockElementById(id)?.classList.add(HIT_CLASS)
          }
          for (const id of toRemove) {
            blockElementById(id)?.classList.remove(HIT_CLASS)
          }
        })
      }
      state.hitIds = ids
    }

    const computeHitIds = (rect: MarqueeRect): string[] => {
      const range = marqueeHitRange(rect, state.rows)
      if (!range) return []
      return state.rows.slice(range.first, range.last + 1).map((row) => row.id)
    }

    const applyAutoScroll = (clientY: number): void => {
      const box =
        scroller instanceof Document ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect()
      let delta = 0
      if (clientY < box.top + AUTOSCROLL_EDGE_PX) {
        delta = -AUTOSCROLL_MAX_SPEED * ((box.top + AUTOSCROLL_EDGE_PX - clientY) / AUTOSCROLL_EDGE_PX)
      } else if (clientY > box.bottom - AUTOSCROLL_EDGE_PX) {
        delta = AUTOSCROLL_MAX_SPEED * ((clientY - (box.bottom - AUTOSCROLL_EDGE_PX)) / AUTOSCROLL_EDGE_PX)
      }
      if (delta === 0) return
      if (scroller instanceof Document) {
        window.scrollBy(0, delta)
      } else {
        scroller.scrollTop += delta
      }
    }

    const tick = (): void => {
      state.rafId = null
      if (state.phase !== 'active') return
      applyAutoScroll(state.lastClientY)
      const rectDoc = normalizeMarqueeRect(
        { x: state.anchorDocX, y: state.anchorDocY },
        { x: docX(state.lastClientX), y: docY(state.lastClientY) }
      )
      paintHitClasses(computeHitIds(rectDoc))
      const left = rectDoc.left - scrollLeftOf()
      const top = rectDoc.top - scrollTopOf()
      const width = rectDoc.right - rectDoc.left
      const height = rectDoc.bottom - rectDoc.top
      setOverlayRect((prev) => {
        if (prev && prev.left === left && prev.top === top && prev.width === width && prev.height === height) {
          return prev
        }
        return { left, top, width, height }
      })
      state.rafId = requestAnimationFrame(tick)
    }

    const scheduleTick = (): void => {
      if (state.rafId !== null) return
      state.rafId = requestAnimationFrame(tick)
    }

    const reset = (): void => {
      if (state.rafId !== null) {
        cancelAnimationFrame(state.rafId)
        state.rafId = null
      }
      clearHitClasses()
      setOverlayRect(null)
      state.phase = 'idle'
    }

    /** 行 id → 该行的 blockContainer 边界位置 */
    const boundaryOf = (id: string): { posBeforeNode: number; nodeSize: number } | null => {
      try {
        const doc = readPmState(editor)?.doc
        if (!doc) return null
        const info = getNodeById(id, doc as never)
        if (!info) return null
        return { posBeforeNode: info.posBeforeNode, nodeSize: info.node.nodeSize }
      } catch {
        return null
      }
    }

    /**
     * 块选区落地：优先 BN MultipleNodeSelection（anchor=首行容器前位置，
     * head=末行容器后位置）——侧菜单拖拽管线靠 instanceof 判定多选整体移动；
     * 嵌套/跨层不满足构造条件时回退边界 TextSelection（整块高亮/复制/删除
     * 仍正确，仅多块整体拖拽退化为单块）。
     */
    const applyBlockSelection = (firstId: string, lastId: string): boolean => {
      const first = boundaryOf(firstId)
      const last = boundaryOf(lastId)
      if (!first || !last) return false
      try {
        const doc = view.state.doc as never
        const anchorPos = first.posBeforeNode
        const headPos = last.posBeforeNode + last.nodeSize
        const multiple = createMultipleBlockSelection(doc, anchorPos, headPos)
        const sel = (multiple as never) ?? TextSelection.create(doc, anchorPos, headPos)
        const tr = (view.state.tr as never as { setSelection: (s: never) => { scrollIntoView: () => unknown } })
          .setSelection(sel as never)
        view.dispatch(tr.scrollIntoView())
        // PM 只在聚焦时把选区同步进 DOM——不聚焦则视觉上无高亮且选区会被清空
        view.focus()
        return true
      } catch {
        return false
      }
    }

    const finalizeMarquee = (): void => {
      const rectDoc = normalizeMarqueeRect(
        { x: state.anchorDocX, y: state.anchorDocY },
        { x: docX(state.lastClientX), y: docY(state.lastClientY) }
      )
      // 落地前重测一次行 rect：拖动中途图片加载/布局抖动不影响最终结果
      const rows = measureRows(editorDom, scroller)
      const range = marqueeHitRange(rectDoc, rows)
      if (!range) {
        reset()
        return
      }
      const firstId = rows[range.first].id
      const lastId = rows[range.last].id
      reset()
      applyBlockSelection(firstId, lastId)
    }

    /** 空白区普通点击（未拖拽）的 caret 还原：mousedown preventDefault 抑制了原生落位 */
    const restoreCaretClick = (clientX: number, clientY: number): void => {
      const pos = view.posAtCoords({ left: clientX, top: clientY })
      if (!pos) return
      try {
        const resolved = view.state.doc.resolve(pos.pos)
        const sel = Selection.near(resolved as never, 1)
        if (!(sel instanceof TextSelection)) return
        const tr = view.state.tr.setSelection(sel as never)
        view.dispatch(tr.scrollIntoView())
        view.focus()
      } catch {
        // 位置解析失败：放弃还原
      }
    }

    const onMouseDown = (event: MouseEvent): void => {
      if (event.button !== 0) return
      if (state.phase !== 'idle') return
      if (!isMarqueeHostTarget(event.target)) return
      // 抑制原生：页面文本拖选 + caret 落位；点击的光标语义在 mouseup 手工还原
      event.preventDefault()
      state.phase = 'armed'
      state.anchorDocX = docX(event.clientX)
      state.anchorDocY = docY(event.clientY)
      state.lastClientX = event.clientX
      state.lastClientY = event.clientY
      state.insideEditor = editorDom.contains(event.target as Node)
    }

    const onMouseMove = (event: MouseEvent): void => {
      if (state.phase === 'idle') return
      state.lastClientX = event.clientX
      state.lastClientY = event.clientY
      if (state.phase === 'armed') {
        const crossed = marqueeThresholdCrossed(
          { x: state.anchorDocX, y: state.anchorDocY },
          { x: docX(event.clientX), y: docY(event.clientY) }
        )
        if (!crossed) return
        state.phase = 'active'
        state.rows = measureRows(editorDom, scroller)
      }
      scheduleTick()
    }

    const onMouseUp = (): void => {
      if (state.phase === 'idle') return
      if (state.phase === 'active') {
        finalizeMarquee()
        return
      }
      // armed 未激活 = 普通点击：编辑器盒内手工还原 caret
      const inside = state.insideEditor
      const x = state.lastClientX
      const y = state.lastClientY
      reset()
      if (inside) restoreCaretClick(x, y)
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || state.phase === 'idle') return
      event.stopPropagation()
      reset()
    }

    // 指针在窗口外松开时 mouseup 丢失——失焦即重置，避免框选态卡死
    const onWindowBlur = (): void => {
      if (state.phase === 'idle') return
      reset()
    }

    // ———————————————————— 块选区键入拦截 ————————————————————
    // PM 原生文本插入对边界选区会把字符插进错误的块（CDP 实证）；
    // Backspace/Delete/复制/剪切走原生 range 语义已正确，不拦截。

    /** 块选区替换为「字符新建段落」：单事务，可撤销 */
    const replaceBlockSelectionWithText = (text: string): void => {
      const blockSel = readBlockSelection(editor)
      if (!blockSel) return
      try {
        const schema = (editor as never as {
          pmSchema: {
            nodes: Record<string, { create: (attrs: unknown, content: unknown) => never }>
            text: (text: string) => never
          }
        }).pmSchema
        const contentNode = schema.nodes.paragraph.create(
          null,
          text ? [schema.text(text)] : undefined
        ) as never
        const container = schema.nodes.blockContainer.create(
          { id: generateBnBlockId() } as never,
          contentNode
        ) as never
        const tr = (view.state.tr as never as {
          replaceWith: (from: number, to: number, node: never) => {
            setSelection: (sel: never) => { scrollIntoView: () => unknown }
            doc: never
          }
        })
        const replaced = tr.replaceWith(blockSel.anchor, blockSel.head, container)
        // 光标落在新插入文本末尾：容器起点 anchor + 1(container 开标签) + 1(content 开标签) + text.length
        const caretPos = blockSel.anchor + 2 + text.length
        const selAfter = TextSelection.create(replaced.doc, caretPos)
        const finalTr = replaced.setSelection(selAfter as never)
        view.dispatch(finalTr.scrollIntoView())
      } catch {
        // 替换失败静默放弃（文档不被破坏）
      }
    }

    const onKeyDownCapture = (event: KeyboardEvent): void => {
      if (!editor.isEditable || event.isComposing || event.key === 'Process') return
      if (!readBlockSelection(editor)) return
      if (!isKeyboardEventOwnedByEditor(editor, event, { excludeInteractiveChildren: true })) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const key = event.key
      const isPrintable = key.length === 1
      const isEnter = key === 'Enter'
      if (!isPrintable && !isEnter) return
      event.preventDefault()
      event.stopImmediatePropagation()
      replaceBlockSelectionWithText(isEnter ? '' : key)
    }

    // IME 上屏（keydown 不可见）与极少数绕过 keydown 的插入路径：
    // beforeinput capture 拦截 insertText/insertCompositionText，手工走同一替换链。
    const onBeforeInputCapture = (event: InputEvent): void => {
      if (!editor.isEditable) return
      if (!readBlockSelection(editor)) return
      if (!isKeyboardEventOwnedByEditor(editor, event, { excludeInteractiveChildren: true })) return
      if (event.inputType !== 'insertText' && event.inputType !== 'insertCompositionText') return
      // 普通 insertText 已被 keydown 拦截消费——事件根本到不了这里；
      // 到达此处说明是 IME 或合成插入路径，接管之。
      event.preventDefault()
      event.stopImmediatePropagation()
      const data = event.data ?? ''
      replaceBlockSelectionWithText(data)
    }

    host.addEventListener('mousedown', onMouseDown)
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
    document.addEventListener('keydown', onKeyDown, true)
    editorDom.addEventListener('keydown', onKeyDownCapture, true)
    editorDom.addEventListener('beforeinput', onBeforeInputCapture, true)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      host.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
      document.removeEventListener('keydown', onKeyDown, true)
      editorDom.removeEventListener('keydown', onKeyDownCapture, true)
      editorDom.removeEventListener('beforeinput', onBeforeInputCapture, true)
      window.removeEventListener('blur', onWindowBlur)
      reset()
    }
  }, [editor])

  if (!overlayRect) return null
  return (
    <div
      data-mc-marquee-overlay="true"
      style={{
        position: 'fixed',
        pointerEvents: 'none',
        zIndex: 30,
        left: overlayRect.left,
        top: overlayRect.top,
        width: overlayRect.width,
        height: overlayRect.height,
        border: '1px solid rgb(var(--color-primary-rgb) / 0.85)',
        background: 'rgb(var(--color-primary-rgb) / 0.08)',
        borderRadius: 2
      }}
    />
  )
}
