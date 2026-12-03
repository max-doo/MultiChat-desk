/**
 * Markdown 块拖拽状态单例（w-dragdrop）——编辑器块拖拽 → AI/Agent 输入框注入的装配缝。
 *
 * 为什么用模块单例而不是 store：
 * - legacy 工作台（workbenchStore）与自由工作台（freeWorkbenchStore）共用同一颗
 *   MarkdownEditor，块拖拽只可能在同一个窗口内同一时间进行一场；
 *   拖拽是转瞬即逝的交互态，不是业务数据，入任何一份业务 store 都会造成跨 pane 污染。
 * - dataTransfer 在 dragover 阶段不可读（protected mode），
 *   覆盖层需要同步知道「当前有一场 markdown 块拖拽」来决定是否激活，唯一可靠通道
 *   就是同源渲染进程内的共享内存。
 *
 * 生命周期：sideMenu chip 的 dragstart 调用 startMarkdownBlockDrag，
 * dragend（含 ESC 取消/拖出窗口）调用 endMarkdownBlockDrag；
 * 另挂 document 级 dragend 兜底监听，防止 chip 卸载漏清理。
 */
import { useSyncExternalStore } from 'react'

/** 自定义 MIME：drop 侧据此识别 markdown 块拖拽，与文件/文本拖拽分流 */
export const MC_MARKDOWN_BLOCK_MIME = 'application/x-multichat-markdown-block'

export interface MarkdownBlockDragState {
  /** 序列化后的 markdown 原文（注入目标输入框的载荷） */
  text: string
  /** 被拖块类型（heading/paragraph/...），用于将来差异化提示 */
  blockType: string
}

let current: MarkdownBlockDragState | null = null
let activeNativeDropTarget: EventTarget | null = null
let activeNativeDragOverTarget: EventTarget | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function startMarkdownBlockDrag(state: MarkdownBlockDragState): void {
  current = state
  emit()
}

export function endMarkdownBlockDrag(): void {
  if (!current) return
  current = null
  emit()
}

export function peekMarkdownBlockDrag(): MarkdownBlockDragState | null {
  return current
}

// 捕获真实（非 synthetic）dragover / drop 的原始 target，供编辑器侧区分
// 「本画布内重排」与「拖往编辑器外面板/输入框」。
// 必须在 window capture 阶段记录：DOM 规范保证其早于 BlockNote 在 document
// 上的 capture drop / bubble dragover 监听，不受模块加载顺序或 HMR 影响。
// 注意：Chromium 按 HTML 规范在每个事件监听器返回后都会执行一次微任务检查点
// （microtask checkpoint），因此绝不能用 queueMicrotask 清空——否则在 window
// capture 与 document 监听之间就会把目标清回 null；必须用 window bubble
// 清理配合 setTimeout(0) 宏任务兜底（防止内层 stopPropagation 阻断冒泡）。
if (typeof window !== 'undefined') {
  window.addEventListener(
    'dragover',
    (event) => {
      if ((event as unknown as { synthetic?: boolean }).synthetic === true) return
      const target = event.target
      activeNativeDragOverTarget = target
      setTimeout(() => {
        if (activeNativeDragOverTarget === target) {
          activeNativeDragOverTarget = null
        }
      }, 0)
    },
    true
  )
  window.addEventListener(
    'dragover',
    (event) => {
      if ((event as unknown as { synthetic?: boolean }).synthetic === true) return
      if (activeNativeDragOverTarget === event.target) {
        activeNativeDragOverTarget = null
      }
    },
    false
  )
  window.addEventListener(
    'drop',
    (event) => {
      if ((event as unknown as { synthetic?: boolean }).synthetic === true) return
      const target = event.target
      activeNativeDropTarget = target
      setTimeout(() => {
        if (activeNativeDropTarget === target) {
          activeNativeDropTarget = null
        }
      }, 0)
    },
    true
  )
  window.addEventListener(
    'drop',
    (event) => {
      if ((event as unknown as { synthetic?: boolean }).synthetic === true) return
      if (activeNativeDropTarget === event.target) {
        activeNativeDropTarget = null
      }
    },
    false
  )
}

// 兜底清理：chip 在拖拽途中理论上不会卸载，但编辑器销毁/文件切换等异常路径下
// React onDragEnd 可能丢失；document 监听补一枪（幂等）。
if (typeof document !== 'undefined') {
  document.addEventListener(
    'dragend',
    () => {
      activeNativeDropTarget = null
      activeNativeDragOverTarget = null
      endMarkdownBlockDrag()
    },
    true
  )
  // effectAllowed 修正（CDP 实证的关键一步）：
  // BN 的块拖拽把 effectAllowed 设为 'move'（内部块重排语义），而 HTML5 规则下
  // dropEffect 必须与 effectAllowed 兼容——目标侧惯用的 'copy' 会被判为非法操作，
  // Chromium 直接不派发 drop 事件（现象：dragover 正常、松手无 drop）。
  // 拖到 AI/Agent 输入框语义上是复制（源块留在文档里），最干净的修法是在源头放宽
  // 为 'copyMove'：'copy' 与 'move' 两侧都合法，编辑器内重排与外向注入互不干扰。
  // document 冒泡监听在 dispatch 链最末端执行（chip 与 BN 的 handler 均已写完数据），
  // 凭自定义 MIME 识别块拖拽，同一 dispatch 内改写 effectAllowed 仍属合法时机。
  document.addEventListener('dragstart', (event) => {
    const dt = event.dataTransfer
    if (!dt) return
    if (!Array.from(dt.types).includes(MC_MARKDOWN_BLOCK_MIME)) return
    try {
      dt.effectAllowed = 'copyMove'
    } catch {
      // 极端情况下 dataTransfer 只读——静默降级为 BN 默认行为
    }
  })
}

/**
 * 判定真实指针落点是否属于当前编辑器的重排画布区域：
 * - `.bn-editor` 自身（`padding-inline: 0` 下仅覆盖紧凑正文盒）始终允许；
 * - 挂到 `document.body` 的侧菜单拖拽手柄（`[data-mc-block-id]` / `.bn-side-menu`）
 *   在起拖最初几像素仍处指针下，同样放行重排；
 * - 同一 `.wb-reader-canvas`（退化 `[data-workbench-editor="true"]`）内的
 *   左右留白/手柄列、首块上方、末块下方空白区属于重排画布；
 * - 同画布内的其他可编辑控件（标题/frontmatter 输入框、旁注 textarea 等）
 *   以及画布外的面板/AI 侧边栏/Agent 输入框一律判为外部目标。
 */
export function isTargetInsideEditorReorderCanvas(
  editorDom: Element,
  nativeTarget: EventTarget | null
): boolean {
  if (!nativeTarget || typeof (nativeTarget as { nodeType?: unknown }).nodeType !== 'number') {
    return false
  }
  const targetNode = nativeTarget as Node
  if (editorDom.contains(targetNode)) return true

  const targetEl =
    targetNode.nodeType === 1
      ? (targetNode as Element)
      : ((targetNode as { parentElement?: Element | null }).parentElement ?? null)
  if (targetEl?.closest('[data-mc-block-id], .bn-side-menu')) {
    return true
  }

  const canvasRoot =
    editorDom.closest('.wb-reader-canvas') ?? editorDom.closest('[data-workbench-editor="true"]')
  if (!canvasRoot || !canvasRoot.contains(targetNode)) return false

  if (targetEl?.closest('input, textarea, select, [contenteditable="true"]')) {
    return false
  }
  return true
}

function isMarkdownBlockDragEvent(event: Event): boolean {
  if (current !== null) return true
  const dt = (event as DragEvent).dataTransfer
  return Boolean(dt && Array.from(dt.types).includes(MC_MARKDOWN_BLOCK_MIME))
}

function dispatchSyntheticDragLeave(editorDom: HTMLElement): void {
  if (typeof Event === 'undefined') return
  const leaveEvent = Object.assign(new Event('dragleave', { bubbles: false }), {
    synthetic: true
  })
  editorDom.dispatchEvent(leaveEvent)
}

/**
 * BN dragEvents 合成转发拦截（CDP 取证定位，w-dragdrop）：
 * BlockNote 的 sideMenu 扩展（blockDropHandling.ts）在 document 根监听 dragover / drop，
 * 将 `.bn-block-group` 盒外（`dropMargin` 250px 内）的事件钳位坐标后以 `synthetic: true`
 * 重新派发到 `editorDom`：
 * - 当指针在本编辑器重排画布内（左侧手柄列、末块下方空白、左右留白）时，必须放行
 *   `synthetic: true` 的 dragover/drop，否则块重排与 DropCursor 清理全部失效（只会留下
 *   蓝色指示条残影、块无法移动）；
 * - 当指针落在画布外（AI/Agent 输入框、统一发送栏等）或同画布其他输入控件上时，
 *   转发链内的 PM handleDrop 会 preventDefault 并在文末追加拷贝，同时留下 DropCursor
 *   指示条；此时在 `editorDom` capture 阶段掐断 `synthetic: true` 的 dragover/drop，
 *   并补派发 synthetic `dragleave` 立即清除 DropCursor（`document` 根 `dragend` 同样补清，
 *   覆盖 ESC 取消或拖出窗口场景）。
 *
 * 不能在 document 层拦截（stopPropagation/stopImmediatePropagation 于 capture
 * 阶段会掐断整棵派发链，目标元素永远收不到事件），唯一干净的拦截点是 `editorDom` 自身。
 */
export function installDropForwardBlocker(editorDom: HTMLElement): () => void {
  const onDrop = (event: Event): void => {
    const synthetic = (event as unknown as { synthetic?: boolean }).synthetic === true
    if (!synthetic) return
    if (!isMarkdownBlockDragEvent(event)) return
    if (isTargetInsideEditorReorderCanvas(editorDom, activeNativeDropTarget)) return
    event.stopImmediatePropagation()
    dispatchSyntheticDragLeave(editorDom)
  }

  const onDragOver = (event: Event): void => {
    const synthetic = (event as unknown as { synthetic?: boolean }).synthetic === true
    if (!synthetic) return
    if (!isMarkdownBlockDragEvent(event)) return
    if (isTargetInsideEditorReorderCanvas(editorDom, activeNativeDragOverTarget)) return
    event.stopImmediatePropagation()
    dispatchSyntheticDragLeave(editorDom)
  }

  const onDragEnd = (event: Event): void => {
    const synthetic = (event as unknown as { synthetic?: boolean }).synthetic === true
    if (synthetic) return
    dispatchSyntheticDragLeave(editorDom)
  }

  editorDom.addEventListener('drop', onDrop, true)
  editorDom.addEventListener('dragover', onDragOver, true)
  const doc = editorDom.ownerDocument ?? (typeof document !== 'undefined' ? document : null)
  doc?.addEventListener('dragend', onDragEnd, true)
  return () => {
    editorDom.removeEventListener('drop', onDrop, true)
    editorDom.removeEventListener('dragover', onDragOver, true)
    doc?.removeEventListener('dragend', onDragEnd, true)
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 订阅当前是否有 markdown 块拖拽进行中（覆盖层激活的唯一依据） */
export function useMarkdownBlockDrag(): MarkdownBlockDragState | null {
  return useSyncExternalStore(subscribe, () => current)
}
