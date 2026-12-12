/**
 * citation（原子）/ comment（可编辑内联）自定义 inline。
 *
 * 渲染语义：
 * - citation：复用 `.PlaygroundEditorTheme__citation`（仅字体颜色区分，无胶囊/徽章），
 *   编辑器等价于一段带颜色的普通文本；raw 含方括号原文逐字节保存；
 * - comment：复用 `.PlaygroundEditorTheme__comment`（弱化灰 + 斜体），
 *   内部承载含 <!-- 与 --> 定界符的原文，可按普通文本逐字选中和编辑。
 */
import type { StyleSchema } from '@blocknote/core'
import type { ReactCustomInlineContentRenderProps } from '@blocknote/react'
import { createReactInlineContentSpec } from '@blocknote/react'

export const citationConfig = {
  type: 'citation' as const,
  propSchema: {
    raw: { default: '' }
  },
  content: 'none' as const
}

export function CitationRender(
  props: ReactCustomInlineContentRenderProps<typeof citationConfig, StyleSchema>
): JSX.Element {
  return <span className="PlaygroundEditorTheme__citation">{props.inlineContent.props.raw}</span>
}

export const citationInlineSpec = createReactInlineContentSpec(citationConfig, {
  render: CitationRender
})

// —— comment ——

export const commentConfig = {
  type: 'comment' as const,
  propSchema: {},
  content: 'styled' as const
}

export function CommentRender(
  props: ReactCustomInlineContentRenderProps<typeof commentConfig, StyleSchema>
): JSX.Element {
  return <span ref={props.contentRef} className="PlaygroundEditorTheme__comment" />
}

export const commentInlineSpec = createReactInlineContentSpec(commentConfig, {
  render: CommentRender
})
