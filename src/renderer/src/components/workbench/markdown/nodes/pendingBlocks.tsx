/**
 * pendingInsert / pendingBar 自定义块 —— 契约表：
 * - pendingInsert：容器（children），采纳前不进写盘（序列化层排除，w3/w4 职责）；
 * - pendingBar：容器内操作条（content 'none'）。
 *
 * 渲染语义移植自 Lexical 版 PendingInsertNode / PendingBarNode：
 * - 容器复用 `.mc-pending-insert`（淡蓝底 + 左侧蓝色竖线）；
 * - 操作条复用 `.mc-pending-bar` 与 `.mc-pending-btn mc-pending-accept/reject`（✓绿/✗红）。
 *
 * 命令接线属 w6 波次，本轮接线约定：
 * 按钮点击在 document 上派发 CustomEvent
 * - `mc:pending-insert-confirm`（detail: { blockId }）— 采纳（解包 children）
 * - `mc:pending-insert-cancel`（detail: { blockId }）— 取消（整体删除容器）
 * w6 在编辑器装配层监听该事件并执行对应文档操作（对齐 Lexical 版
 * CONFIRM_INSERT_COMMAND / CANCEL_INSERT_COMMAND 语义）。
 *
 * 键盘语义：
 * - pendingInsert 容器内空 child 的 ENTER 保持容器内（stay），
 *   children 不可被 outdent 移出容器（Shift-Tab/Backspace 不改变容器归属，
 *   因为「移出容器」语义上等同于提前采纳部分内容）；
 * - pendingBar 无内容原子块，默认内核行为。
 */
import type { ReactCustomBlockFrameProps, ReactCustomBlockRenderProps } from '@blocknote/react'
import { createReactBlockSpec } from '@blocknote/react'
import { AppIcon } from '../../../icons/AppIcon'

export const pendingInsertConfig = {
  type: 'pendingInsert' as const,
  propSchema: {},
  content: 'none' as const
}

export const PENDING_INSERT_CONFIRM_EVENT = 'mc:pending-insert-confirm'
export const PENDING_INSERT_CANCEL_EVENT = 'mc:pending-insert-cancel'

/** content 'none' 的块没有自有内容可渲染；children 由 renderFrame 的 slot 承载。 */
function PendingInsertRender(): JSX.Element {
  return <span data-mc-pending-insert-anchor="" />
}

function PendingInsertFrame(props: ReactCustomBlockFrameProps<typeof pendingInsertConfig>): JSX.Element {
  // slot 直接挂在容器根上：children 顺序填充，与 Lexical 版 append 语义一致
  return <div className="mc-pending-insert" data-mc-pending-insert={props.block.id} ref={props.slotRef} />
}

export const pendingInsertBlockSpec = createReactBlockSpec(pendingInsertConfig, {
  meta: {
    defining: true,
    isolating: false,
    draggable: false
  },
  experimental_keyboard: {
    emptyChildEnter: 'stay',
    childrenCanOutdent: false
  },
  render: PendingInsertRender,
  renderFrame: PendingInsertFrame
})

// —— pendingBar ——

export const pendingBarConfig = {
  type: 'pendingBar' as const,
  propSchema: {},
  content: 'none' as const
}

export function PendingBarRender(props: ReactCustomBlockRenderProps<typeof pendingBarConfig>): JSX.Element {
  const blockId = props.block.id
  return (
    <div className="mc-pending-bar" contentEditable={false}>
      <button
        type="button"
        className="mc-pending-btn mc-pending-accept"
        title="采纳"
        aria-label="采纳"
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          document.dispatchEvent(new CustomEvent(PENDING_INSERT_CONFIRM_EVENT, { detail: { blockId } }))
        }}
      >
        <AppIcon name="check" />
      </button>
      <button
        type="button"
        className="mc-pending-btn mc-pending-reject"
        title="撤回"
        aria-label="撤回"
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          document.dispatchEvent(new CustomEvent(PENDING_INSERT_CANCEL_EVENT, { detail: { blockId } }))
        }}
      >
        <AppIcon name="close" />
      </button>
    </div>
  )
}

export const pendingBarBlockSpec = createReactBlockSpec(pendingBarConfig, {
  meta: {
    defining: true,
    draggable: false
  },
  experimental_keyboard: {},
  render: PendingBarRender
})
