/**
 * AI 插入回复暂存链 —— 编辑器桥接（controller 工厂 + React 薄壳）。
 *
 * 事件契约：
 * - window `workbench:insert-reply` → clearPending → irParse 包装 pendingInsert
 *   容器 → 锚点（或文末兜底）拆分插入 → 光标入容器 + 滚动进视口；
 * - document `mc:pending-insert-confirm`（pendingBar 按钮事件契约）→ children 提升原位
 *   （排除 pendingBar）、删容器、暂存 frontmatter 写入 envelope；
 * - document `mc:pending-insert-cancel` → 整容器删除、暂存 frontmatter 丢弃；
 * - window `workbench:frontmatter-changed` → envelope.frontmatter 更新 +
 *   lastSyncedContent 对齐（不重载编辑器）。
 *
 * 接缝架构（与 MarkdownEditor.tsx 的协作边界）：
 * - 装配层必须提供 MarkdownSyncBridge（registerMarkdownSyncBridge 注册——
 *   envelope.frontmatter 读写 + lastSyncedContent 对齐）；
 *   桥缺位时 insert-reply 的正文插入仍工作，frontmatter 两条通路降级为空转
 *   （诊断 console.warn，不误写）。
 * - 暂存态不进写盘 = snapshotDoc 出口经 filterPendingInsertBlocks 过滤
 *   （装配层一行挂接）。
 *
 * 直接依赖点（门面未覆盖的原语）：
 * - insertContentAt（拆分插入容器）：门面 insertBlocksAtCursor 是私有管道且
 *   不带容器包装能力，此处复刻同一通道（blockToNode JSON + insertContentAt）；
 * - 容器 unwrap/删除：按 PM 结构直接事务（pendingInsert > blockGroup > 容器序列）；
 * - 锚点 PM 位置换算：自走 doc（id 匹配），门面未暴露 pos 查询。
 */
import { useEffect, useMemo, useRef } from 'react'
import { useBlockNoteEditor } from '@blocknote/react'
import type { BlockNoteEditor } from '@blocknote/core'
import { blockToNode } from '@blocknote/core'
import { Selection } from '@tiptap/pm/state'
import { useWorkbenchPaneStoreApi } from '../../../../store/workbenchPaneContext'
import { useSurfaceActive } from '../../../../store/workbenchPaneContext'
import {
  FRONTMATTER_CHANGED_EVENT,
  INSERT_REPLY_EVENT,
  buildPendingInsertJson,
  computeFrontmatterAlignment,
  decidePendingFrontmatter,
  type FrontmatterChangedEventDetail,
  type InsertAnchor,
  type InsertReplyEventDetail
} from './insertReplyLogic'
import { PENDING_INSERT_CANCEL_EVENT, PENDING_INSERT_CONFIRM_EVENT } from '../nodes/pendingBlocks'

// —————————————————————————————— 同步桥缝（MarkdownEditor.tsx 提供实现） ——————————————————————————————

/**
 * 装配层同步桥：frontmatter 事件桥与采纳写盘需要的最小同步状态访问面。
 * 由 MarkdownEditor.tsx 在 syncState 建立/换绑时注册（挂接清单 §C）；
 * envelope 引用与 lastSyncedContent 镜像闭环——flush 拼装读到最新 frontmatter，
 * 外部改动比对不会把面板编辑误判为重载。
 */
export interface MarkdownSyncBridge {
  /** 当前 fidelity 信封引用（envelope.frontmatter 原位读写）；未载入时 null */
  getEnvelope(): { frontmatter: string | null } | null
  /** 最近同步的全文内容（lastSyncedContentRef 镜像语义） */
  getLastSyncedContent(): string
  /** 重建对齐后的 lastSyncedContent（computeFrontmatterAlignment 产物） */
  setLastSyncedContent(content: string): void
}

let activeSyncBridge: MarkdownSyncBridge | null = null

/** 装配层注册入口（MarkdownEditor.tsx effect 内调用；编辑器重建即换绑） */
export function registerMarkdownSyncBridge(bridge: MarkdownSyncBridge | null): void {
  activeSyncBridge = bridge
}

/**
 * 身份守卫注销：仅当槽位仍属本桥时清空。
 * 保活多视图场景下 effect cleanup 次序不可依赖（与 flusher/批注 flusher 同一模式）——
 * 旧桥 cleanup 晚于新桥 setup 时不得误清槽位。
 */
export function unregisterMarkdownSyncBridge(bridge: MarkdownSyncBridge): void {
  if (activeSyncBridge === bridge) {
    activeSyncBridge = null
  }
}

/** 当前同步桥（未装配时 null——frontmatter 通路降级） */
export function getActiveMarkdownSyncBridge(): MarkdownSyncBridge | null {
  return activeSyncBridge
}

// —————————————————————————————— PM 结构最小类型 ——————————————————————————————

interface PmNode {
  type: { name: string }
  attrs: Record<string, unknown>
  nodeSize: number
  childCount: number
  child: (index: number) => PmNode
  descendants: (cb: (node: PmNode, pos: number) => boolean | void) => void
  resolve: (pos: number) => {
    depth: number
    node: (depth?: number) => PmNode
    start: (depth?: number) => number
    before: (depth?: number) => number
  }
  content: { size: number }
}

interface PmTr {
  doc: PmNode
  insert: (pos: number, node: unknown) => PmTr
  delete: (from: number, to: number) => PmTr
  replaceWith: (from: number, to: number, node: unknown) => PmTr
  setSelection: (sel: unknown) => PmTr
  scrollIntoView: () => PmTr
}

interface EditorInternals {
  state: {
    doc: PmNode
    selection: { from: number; to: number; anchor: number; empty: boolean }
    tr: PmTr
  }
  commands: { insertContentAt: (pos: number, content: unknown) => boolean }
}

function internals(editor: BlockNoteEditor): EditorInternals {
  return (editor as unknown as { _tiptapEditor: EditorInternals })._tiptapEditor
}

// —————————————————————————————— 文档级操作（PM 事务原语） ——————————————————————————————

/** 顶层 pendingInsert 容器条目：pos/nodeSize 是外层容器自身；barId 为容器内 pendingBar 块 id（无 bar 为 null） */
export interface PendingContainerEntry {
  id: string
  pos: number
  nodeSize: number
  barId: string | null
}

/**
 * 顶层 pendingInsert 容器的 PM 位置与 id 列表（文档序）。
 * barId 语义契约：pendingBar 按钮派发的 detail.blockId 是 bar 自身的块 id
 *（React render 只能拿到自身块），不是外层容器 id——confirm/cancel 的匹配必须
 * 同时接受两者，否则按钮事件静默 no-op（CDP 实机验收实证：空 detail 兜底路径
 * 工作而按钮路径失效）。bar 定位：容器第二个 child（blockGroup）内扫描 content
 * type 为 pendingBar 的 blockContainer，其 attrs.id 即 bar 块 id（BN 块 id 恒等于
 * 其 blockContainer 的 attrs.id）。
 */
export function findTopLevelPendingContainers(doc: PmNode): PendingContainerEntry[] {
  const out: PendingContainerEntry[] = []
  const group = doc.childCount > 0 ? doc.child(0) : null
  if (!group || group.type.name !== 'blockGroup') return out
  let offset = 1
  for (let i = 0; i < group.childCount; i++) {
    const container = group.child(i)
    const content = container.childCount > 0 ? container.child(0) : null
    if (content && content.type.name === 'pendingInsert') {
      out.push({
        id: String(container.attrs.id ?? ''),
        pos: offset,
        nodeSize: container.nodeSize,
        barId: findPendingBarId(container)
      })
    }
    offset += container.nodeSize
  }
  return out
}

/** 容器内层 blockGroup 中 pendingBar 容器的块 id（无 bar 为 null） */
function findPendingBarId(container: PmNode): string | null {
  const innerGroup = container.childCount > 1 ? container.child(1) : null
  if (!innerGroup || innerGroup.type.name !== 'blockGroup') return null
  for (let i = 0; i < innerGroup.childCount; i++) {
    const child = innerGroup.child(i)
    const childContent = child.childCount > 0 ? child.child(0) : null
    if (childContent && childContent.type.name === 'pendingBar') {
      return String(child.attrs.id ?? '')
    }
  }
  return null
}

/** 锚点块 id → 当前文档中的插入位置（块内 clamp 偏移）；块死亡返回 null */
export function resolveAnchorPos(doc: PmNode, anchor: InsertAnchor): number | null {
  let found: number | null = null
  doc.descendants((node, pos) => {
    if (found !== null) return false
    if (node.type.name !== 'blockContainer') return true
    if (String(node.attrs.id ?? '') !== anchor.blockId) return false
    const content = node.childCount > 0 ? node.child(0) : null
    if (!content) {
      found = pos + 1
      return false
    }
    // 块内内容区起点（container+1=content 节点位，再 +1 进内容区）
    const contentStart = pos + 2
    const contentEnd = pos + 1 + content.nodeSize - 1
    const target = contentStart + anchor.relOffset
    found = Math.max(contentStart, Math.min(target, contentEnd))
    return false
  })
  return found
}

/** 容器 unwrap：children（排除 pendingBar）提升到容器原位；单事务。返回是否执行 */
export function unwrapPendingContainer(editor: BlockNoteEditor, containerPos: number): boolean {
  const tt = internals(editor)
  const doc = tt.state.doc
  const container = (doc as unknown as { nodeAt: (pos: number) => PmNode | null }).nodeAt(containerPos)
  if (!container || container.type.name !== 'blockContainer') return false
  const content = container.childCount > 0 ? container.child(0) : null
  if (!content || content.type.name !== 'pendingInsert') return false
  // children 容器链（实证结构）：blockContainer > [pendingInsert(blockContent, 叶子),
  // blockGroup > blockContainer*]——pendingInsert 是 content 'none' 的叶子节点，
  // children 装在容器的第二个 child（blockGroup）内，不是 pendingInsert 的 child。
  const innerGroup = container.childCount > 1 ? container.child(1) : null
  if (!innerGroup || innerGroup.type.name !== 'blockGroup') return false
  const adopted: PmNode[] = []
  for (let i = 0; i < innerGroup.childCount; i++) {
    const child = innerGroup.child(i)
    const childContent = child.childCount > 0 ? child.child(0) : null
    if (childContent && childContent.type.name !== 'pendingBar') {
      adopted.push(child)
    }
  }
  editor.transact((rawTr) => {
    const tr = rawTr as unknown as PmTr
    if (adopted.length > 0) {
      tr.replaceWith(containerPos, containerPos + container.nodeSize, adopted[0] as never)
      let insertPos = containerPos + adopted[0].nodeSize
      for (let i = 1; i < adopted.length; i++) {
        tr.insert(insertPos, adopted[i] as never)
        insertPos += adopted[i].nodeSize
      }
    } else {
      tr.delete(containerPos, containerPos + container.nodeSize)
    }
  })
  return true
}

/** 容器整体删除（cancel / clearPending 共用） */
function deleteContainerAt(editor: BlockNoteEditor, pos: number, nodeSize: number): void {
  editor.transact((rawTr) => {
    (rawTr as unknown as PmTr).delete(pos, pos + nodeSize)
  })
}

// —————————————————————————————— controller 工厂（框架无关，headless 可直测） ——————————————————————————————

export interface InsertReplyControllerDeps {
  /** 用户提示落点（冲突提示等；生产为 pane store 的 error 通道） */
  setError?: (message: string) => void
}

export interface InsertReplyController {
  /** 选区变化时调用（BN onSelectionChange 桥） */
  trackSelection(): void
  /** insert-reply 事件主体（detail 已剥离 Event 包装） */
  insertReply(detail: InsertReplyEventDetail): void
  /** pendingBar ✓ 采纳（blockId 定位容器，缺省取首个 pending） */
  confirmInsert(blockId?: string): void
  /** pendingBar ✗ 取消 */
  cancelInsert(blockId?: string): void
  /** frontmatter-changed 事件主体 */
  handleFrontmatterChanged(detail: FrontmatterChangedEventDetail): void
  /** 当前暂存的 frontmatter（测试观测口） */
  pendingFrontmatter(): string | null | undefined
  /** 当前锚点（测试观测口） */
  lastAnchor(): InsertAnchor | null
}

/**
 * 创建插入回复控制器。editor 为 BN 实例（headless 可用）；
 * 事务操作全部走 editor.transact / internals.commands，不依赖 React 或 DOM。
 */
export function createInsertReplyController(
  editor: BlockNoteEditor,
  deps?: InsertReplyControllerDeps
): InsertReplyController {
  let lastAnchor: InsertAnchor | null = null
  let pendingFrontmatter: string | null | undefined = undefined

  const clearPending = (): void => {
    const doc = internals(editor).state.doc
    const containers = findTopLevelPendingContainers(doc).sort((a, b) => b.pos - a.pos)
    for (const target of containers) {
      deleteContainerAt(editor, target.pos, target.nodeSize)
    }
  }

  return {
    trackSelection(): void {
      const tt = internals(editor)
      const sel = tt.state.selection
      const doc = tt.state.doc
      const $pos = doc.resolve(sel.anchor)
      let containerNode: PmNode | null = null
      let containerPos = -1
      for (let depth = $pos.depth; depth >= 1; depth--) {
        const node = $pos.node(depth)
        if (node.type.name === 'blockContainer') {
          containerNode = node
          containerPos = $pos.before(depth)
          break
        }
      }
      if (!containerNode) return
      const content = containerNode.childCount > 0 ? containerNode.child(0) : null
      const contentStart = content ? containerPos + 2 : containerPos + 1
      lastAnchor = {
        blockId: String((containerNode as PmNode).attrs.id ?? ''),
        relOffset: Math.max(0, sel.anchor - contentStart)
      }
    },

    insertReply(detail: InsertReplyEventDetail): void {
      const containerJson = buildPendingInsertJson(detail.replyMd ?? '')
      if (!containerJson) return

      // frontmatter 暂存决策（先于插入——upsert 先行）
      const bridge = getActiveMarkdownSyncBridge()
      const decision = decidePendingFrontmatter(bridge?.getEnvelope()?.frontmatter ?? null, detail)
      pendingFrontmatter = decision.pending
      if (decision.conflictError) {
        deps?.setError?.(decision.conflictError)
      }

      clearPending()

      const tt = internals(editor)
      const schema = (editor as unknown as { pmSchema: never }).pmSchema
      const containerPmJson = (blockToNode(containerJson as never, schema) as { toJSON: () => unknown }).toJSON()

      const docAfterClear = tt.state.doc
      let pos: number | null = null
      if (lastAnchor) {
        pos = resolveAnchorPos(docAfterClear, lastAnchor)
      }
      if (pos === null) {
        // 文末兜底：doc.content.size 落在末块边界 token 之外，insertContentAt
        // 在该位置是静默 no-op（实证坑：返回 true 但什么都没插入）；
        // size-1 是 blockGroup 内有效末尾位（追加到末块之后，不拆分末块）。
        pos = Math.max(1, docAfterClear.content.size - 1)
      }

      const ok = tt.commands.insertContentAt(pos, [containerPmJson] as never)
      if (!ok) {
        // 拆点失败兜底：文档末尾 insertBlocks（对齐 facade 同型兜底）
        const bn = editor as unknown as { insertBlocks: (blocks: unknown[], ref: unknown, placement: string) => void }
        const doc = tt.state.doc
        const group = doc.childCount > 0 ? doc.child(0) : null
        const lastContainer = group && group.childCount > 0 ? group.child(group.childCount - 1) : null
        bn.insertBlocks([containerJson as never], lastContainer ? String(lastContainer.attrs.id) : undefined, 'after')
      }

      // 光标移入容器末尾 + 滚动进视口；
      // requestAnimationFrame 等 DOM commit——headless 环境 rAF 可用则走，否则同步执行）
      const containerId = String(containerJson.id ?? '')
      const placeCaretAndScroll = (): void => {
        const docNow = internals(editor).state.doc
        let containerPos = -1
        let containerNode: PmNode | null = null
        docNow.descendants((node, nodePos) => {
          if (containerPos >= 0) return false
          if (node.type.name === 'blockContainer' && String(node.attrs.id ?? '') === containerId) {
            containerPos = nodePos
            containerNode = node
            return false
          }
          return true
        })
        if (containerPos < 0 || !containerNode) return
        editor.transact((rawTr) => {
          const tr = rawTr as unknown as PmTr
          try {
            const endPos = containerPos + (containerNode as PmNode).nodeSize - 2
            tr.setSelection(Selection.near(tr.doc.resolve(endPos) as never, -1) as never).scrollIntoView()
          } catch {
            /* 落点失败不阻塞 */
          }
        })
        try {
          const view = (editor as unknown as {
            prosemirrorView?: { dom?: { querySelector?: (sel: string) => { scrollIntoView?: (opts: unknown) => void } | null } }
          }).prosemirrorView
          const el = view?.dom?.querySelector?.(`[data-id="${containerId}"]`)
          el?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
        } catch {
          /* noop */
        }
      }
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => placeCaretAndScroll())
      } else {
        placeCaretAndScroll()
      }
    },

    confirmInsert(blockId?: string): void {
      const doc = internals(editor).state.doc
      const containers = findTopLevelPendingContainers(doc)
      const target =
        containers.find((container) => !blockId || container.id === blockId || container.barId === blockId) ?? null
      if (!target) return

      // frontmatter 写入 envelope（采纳时才落——暂存 undefined 则不动）
      if (pendingFrontmatter !== undefined) {
        const bridge = getActiveMarkdownSyncBridge()
        const envelope = bridge?.getEnvelope() ?? null
        if (envelope) {
          envelope.frontmatter = pendingFrontmatter
        }
        pendingFrontmatter = undefined
      }

      unwrapPendingContainer(editor, target.pos)
    },

    cancelInsert(blockId?: string): void {
      pendingFrontmatter = undefined
      const doc = internals(editor).state.doc
      const containers = findTopLevelPendingContainers(doc)
      const target =
        containers.find((container) => !blockId || container.id === blockId || container.barId === blockId) ?? null
      if (!target) return
      deleteContainerAt(editor, target.pos, target.nodeSize)
    },

    handleFrontmatterChanged(detail: FrontmatterChangedEventDetail): void {
      const bridge = getActiveMarkdownSyncBridge()
      const envelope = bridge?.getEnvelope() ?? null
      if (!bridge || !envelope) {
        if (typeof console !== 'undefined') {
          console.warn('[insertReply] sync bridge missing; frontmatter-changed dropped')
        }
        return
      }
      const aligned = computeFrontmatterAlignment(bridge.getLastSyncedContent(), detail.frontmatter ?? null)
      envelope.frontmatter = aligned.frontmatter
      bridge.setLastSyncedContent(aligned.syncedContent)
    },

    pendingFrontmatter(): string | null | undefined {
      return pendingFrontmatter
    },

    lastAnchor(): InsertAnchor | null {
      return lastAnchor
    }
  }
}

// —————————————————————————————— React 薄壳（装配挂载点） ——————————————————————————————

/**
 * AI 插入回复桥：挂载即启用三命令链 + 双事件桥 + 锚点追踪。
 * controller 与 React 生命周期解耦（editor 稳定期内单例），事件监听随组件卸载清理。
 */
export function MarkdownInsertReplyBridge(): null {
  const editor = useBlockNoteEditor() as unknown as BlockNoteEditor
  const paneStoreApi = useWorkbenchPaneStoreApi()
  // 标签保活（2.4/2.5）：隐藏视图不响应全局事件——
  // 插入回复/frontmatter 桥是「当前活动文件」语义，隐藏编辑器参与即串文件。
  const surfaceActive = useSurfaceActive()

  const controller = useMemo(
    () =>
      createInsertReplyController(editor, {
        setError: (message) => {
          paneStoreApi.setState({ error: message })
        }
      }),
    [editor, paneStoreApi]
  )

  const controllerRef = useRef(controller)
  controllerRef.current = controller

  // 锚点追踪：BN onSelectionChange
  useEffect(() => {
    const bn = editor as unknown as { onSelectionChange?: (cb: () => void) => () => void }
    if (typeof bn.onSelectionChange !== 'function') return undefined
    return bn.onSelectionChange(() => controllerRef.current.trackSelection())
  }, [editor])

  // window/document 事件桥
  useEffect(() => {
    if (!surfaceActive) return
    const onInsertReply = (e: Event): void => {
      const detail = (e as CustomEvent<InsertReplyEventDetail>).detail
      if (!detail?.replyMd) return
      // pane 路由键过滤：多文件面板并存时事件只应由发起 pane 的编辑器应答
      // （修复了历史实现的继承缺口——全局事件无路由键时每实例重复插入）
      if (detail.paneId && detail.paneId !== paneStoreApi.getState().paneId) return
      controllerRef.current.insertReply(detail)
    }
    const onFrontmatterChanged = (e: Event): void => {
      const detail = (e as CustomEvent<FrontmatterChangedEventDetail>).detail
      if (!detail) return
      if (detail.paneId && detail.paneId !== paneStoreApi.getState().paneId) return
      controllerRef.current.handleFrontmatterChanged(detail)
    }
    const onConfirm = (e: Event): void => {
      const detail = (e as CustomEvent<{ blockId?: string }>).detail
      controllerRef.current.confirmInsert(detail?.blockId)
    }
    const onCancel = (e: Event): void => {
      const detail = (e as CustomEvent<{ blockId?: string }>).detail
      controllerRef.current.cancelInsert(detail?.blockId)
    }
    window.addEventListener(INSERT_REPLY_EVENT, onInsertReply)
    window.addEventListener(FRONTMATTER_CHANGED_EVENT, onFrontmatterChanged)
    document.addEventListener(PENDING_INSERT_CONFIRM_EVENT, onConfirm)
    document.addEventListener(PENDING_INSERT_CANCEL_EVENT, onCancel)
    return () => {
      window.removeEventListener(INSERT_REPLY_EVENT, onInsertReply)
      window.removeEventListener(FRONTMATTER_CHANGED_EVENT, onFrontmatterChanged)
      document.removeEventListener(PENDING_INSERT_CONFIRM_EVENT, onConfirm)
      document.removeEventListener(PENDING_INSERT_CANCEL_EVENT, onCancel)
    }
  }, [paneStoreApi, surfaceActive])

  return null
}

export type { InsertAnchor }
