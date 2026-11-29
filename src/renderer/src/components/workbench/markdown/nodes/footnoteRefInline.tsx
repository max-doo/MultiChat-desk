/**
 * footnoteRef 自定义 inline（atom）—— 契约表：content 'none' + props.footnoteId。
 *
 * 渲染语义移植自 Lexical 版 WorkbenchFootnoteRefNode：
 * `<sup>` 序号徽章（.workbench-footnote-ref-pill + data-footnote-ref-id）。
 * 悬停预览定义、点击定位定义行的交互属 w6 波次；data-footnote-ref-id 即事件锚点，
 * 编号引擎（footnoteNumbering.ts）的 missing/unreferenced 投影也按该属性寻址。
 */
import type { StyleSchema } from '@blocknote/core'
import type { ReactCustomInlineContentRenderProps } from '@blocknote/react'
import { createReactInlineContentSpec } from '@blocknote/react'

export const footnoteRefConfig = {
  type: 'footnoteRef' as const,
  propSchema: {
    footnoteId: { default: '' }
  },
  content: 'none' as const
}

export function FootnoteRefRender(
  props: ReactCustomInlineContentRenderProps<typeof footnoteRefConfig, StyleSchema>
): JSX.Element {
  const footnoteId = props.inlineContent.props.footnoteId
  return (
    <sup
      data-footnote-ref-id={footnoteId}
      className="workbench-footnote-ref-pill mx-0.5 inline-flex cursor-pointer select-none items-center rounded px-1 py-px font-medium leading-none transition-colors"
    >
      {footnoteId}
    </sup>
  )
}

export const footnoteRefInlineSpec = createReactInlineContentSpec(footnoteRefConfig, {
  render: FootnoteRefRender
})
