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

// 兜底清理：chip 在拖拽途中理论上不会卸载，但编辑器销毁/文件切换等异常路径下
// React onDragEnd 可能丢失；document 监听补一枪（幂等）。
if (typeof document !== 'undefined') {
  document.addEventListener('dragend', () => endMarkdownBlockDrag(), true)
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
 * BN dragEvents 合成转发拦截（CDP 取证定位，w-dragdrop）：
 * BlockNote 的 sideMenu 扩展在 document 根 capture 监听 drop，把落在编辑器外的
 * 事件钳位坐标后「重新派发」进编辑器 DOM（事件带非标的 `synthetic: true` 标记）
 * ——上游设计意图是「拖到内容下方空白区也算插到文末」（重排防滑手）。但同一
 * 机制对拖到 AI/Agent 输入框、统一发送栏等目标同样生效：转发链内 PM handleDrop
 * 会 preventDefault 并在文末追加一份拷贝——原生文本插入被取消 + 文档污染双重
 * 故障（实证：textarea 收到 defaultPrevented=true 的 drop 且值为空，源文档文末
 * 凭空多出块拷贝）。
 *
 * 不能在 document 层拦截（stopPropagation/stopImmediatePropagation 于 capture
 * 阶段会掐断整棵派发链，目标元素永远收不到事件——合成事件实证），唯一干净的
 * 拦截点是编辑器 DOM 自己：capture 监听早于 PM 的根级 bubble handlers 运行，
 * 命中「synthetic 标记 + 块拖拽 MIME」即掐断。真实重排 drop（落点在编辑器内）
 * 不携带 synthetic 标记，完全不受影响；BN 的空防复制插入因类型不含 blocknote/html
 * 也天然无法成立。
 */
export function installDropForwardBlocker(editorDom: HTMLElement): () => void {
  const handler = (event: Event): void => {
    if (event.type !== 'drop') return
    const synthetic = (event as unknown as { synthetic?: boolean }).synthetic === true
    if (!synthetic) return
    const dt = (event as DragEvent).dataTransfer
    if (!dt || !Array.from(dt.types).includes(MC_MARKDOWN_BLOCK_MIME)) return
    event.stopImmediatePropagation()
  }
  editorDom.addEventListener('drop', handler, true)
  return () => editorDom.removeEventListener('drop', handler, true)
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
