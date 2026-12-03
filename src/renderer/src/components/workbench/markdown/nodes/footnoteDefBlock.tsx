/**
 * footnoteDef 自定义块 —— 契约表：content 'inline' + props.footnoteId。
 *
 * 渲染语义：
 * - 左侧徽章经 `.PlaygroundEditorTheme__footnoteDef::before`（content: attr(data-footnote-def-id)）渲染，
 *   隐藏 `[^id]:` 原格式；内部为完整可编辑行内富文本。
 * - 未引用/缺失态的 data-footnote-unreferenced 属性由脚注交互层投影。
 *
 * 键盘语义：
 * - ENTER 拆分后新块落回 paragraph，splitKeepsType 保持 false；
 * - BACKSPACE 在行首把块塌缩为 paragraph，内容保留；
 * - 空定义按 ENTER 不重置，留在定义块内继续输入。
 */
import type { ReactCustomBlockRenderProps } from '@blocknote/react'
import { createReactBlockSpec } from '@blocknote/react'

export const footnoteDefConfig = {
  type: 'footnoteDef' as const,
  propSchema: {
    footnoteId: { default: '' }
  },
  content: 'inline' as const
}

export function FootnoteDefRender(props: ReactCustomBlockRenderProps<typeof footnoteDefConfig>): JSX.Element {
  const footnoteId = props.block.props.footnoteId
  return (
    <div className="PlaygroundEditorTheme__footnoteDef" data-footnote-def-id={footnoteId}>
      {/* contentRef 是 BN 可编辑行内内容的挂载点；徽章 ::before 在外层元素上 */}
      <span ref={props.contentRef} />
    </div>
  )
}

export const footnoteDefBlockSpec = createReactBlockSpec(footnoteDefConfig, {
  meta: {
    defining: true
  },
  experimental_keyboard: {
    enter: 'split',
    splitKeepsType: false,
    resetsTo: { type: 'paragraph' },
    emptyEnterResets: false
  },
  render: FootnoteDefRender
})
