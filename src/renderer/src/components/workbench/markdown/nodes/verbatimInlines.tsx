/**
 * citation / comment 自定义 inline（atom）—— 契约表：content 'none' + props.raw（verbatim）。
 *
 * 渲染语义移植自 Lexical 版 WorkbenchInlineMarkupNodes：
 * - citation：复用 `.PlaygroundEditorTheme__citation`（仅字体颜色区分，无胶囊/徽章），
 *   编辑器等价于一段带颜色的普通文本；raw 含方括号原文逐字节保存；
 * - comment：复用 `.PlaygroundEditorTheme__comment`（弱化灰 + 斜体），
 *   raw 含 <!-- 与 --> 定界符。
 * 两处均为不可编辑原子（verbatim 原子性是保真关键——导出直接拼回原文）。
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
  propSchema: {
    raw: { default: '' }
  },
  content: 'none' as const
}

export function CommentRender(
  props: ReactCustomInlineContentRenderProps<typeof commentConfig, StyleSchema>
): JSX.Element {
  return <span className="PlaygroundEditorTheme__comment">{props.inlineContent.props.raw}</span>
}

export const commentInlineSpec = createReactInlineContentSpec(commentConfig, {
  render: CommentRender
})
