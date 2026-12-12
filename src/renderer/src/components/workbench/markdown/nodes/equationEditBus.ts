/**
 * 公式插入后自动进入就地编辑态的轻量信号通道（无 window/store 副作用，Node 测试可安全加载）。
 *
 * - 块级公式：插入入口拿到 blockId 后调用 `requestEquationBlockEdit(blockId, { isNew: true })`；
 *   若组件尚未挂载则暂存，挂载时通过 `consumeEquationBlockEdit` 消费；已挂载则直接通知订阅者。
 * - 行内公式：`insertInlineContent` 不返回节点 id，插入前调用 `requestInlineEquationAutoEdit(editor)`，
 *   新挂载的空 `inlineEquation` 节点在时间窗口内消费后自动弹出编辑卡片。
 */

export interface EquationEditTrigger {
  isNew: boolean
}

const pendingBlockEdits = new Map<string, EquationEditTrigger>()
const blockListeners = new Map<string, Set<(opts: EquationEditTrigger) => void>>()

const INLINE_AUTO_EDIT_TTL_MS = 1500
const pendingInlineEditors = new WeakMap<object, number>()

export function requestEquationBlockEdit(
  blockId: string,
  options?: { isNew?: boolean }
): void {
  if (!blockId) return
  const payload: EquationEditTrigger = { isNew: options?.isNew ?? false }
  const listeners = blockListeners.get(blockId)
  if (listeners && listeners.size > 0) {
    listeners.forEach((listener) => listener(payload))
    return
  }
  pendingBlockEdits.set(blockId, payload)
}

export function consumeEquationBlockEdit(blockId: string): EquationEditTrigger | null {
  if (!blockId) return null
  const pending = pendingBlockEdits.get(blockId) ?? null
  if (pending) {
    pendingBlockEdits.delete(blockId)
  }
  return pending
}

export function subscribeEquationBlockEdit(
  blockId: string,
  listener: (opts: EquationEditTrigger) => void
): () => void {
  if (!blockId) return () => {}
  let set = blockListeners.get(blockId)
  if (!set) {
    set = new Set()
    blockListeners.set(blockId, set)
  }
  set.add(listener)
  return () => {
    const current = blockListeners.get(blockId)
    if (!current) return
    current.delete(listener)
    if (current.size === 0) {
      blockListeners.delete(blockId)
    }
  }
}

export function requestInlineEquationAutoEdit(editor: object): void {
  pendingInlineEditors.set(editor, Date.now())
}

export function consumeInlineEquationAutoEdit(editor: object): boolean {
  const ts = pendingInlineEditors.get(editor)
  if (ts === undefined) return false
  pendingInlineEditors.delete(editor)
  return Date.now() - ts <= INLINE_AUTO_EDIT_TTL_MS
}
