/**
 * inlineEquation 自定义 inline（atom）—— 契约表：content 'none' + props.latex。
 *
 * 渲染语义移植自 Lexical 版 WorkbenchEquationNode（inline 模式）：
 * - 行内 chip 形态：KaTeX 行内渲染（displayMode:false），
 *   hover/选中底色由 atom 选中态与既有 .workbench-equation-inline 语义对齐；
 * - 渲染失败回退 latex 原文（红色等宽 + title 错误信息）。
 *
 * 编辑交互（双击弹层）属 w6 波次：本节点为 verbatim atom，
 * w6 可按 InlineContentWrapper 的 data 属性委托双击打开公式编辑层
 * （复用 WorkbenchEquationEditor 的等价物）并以 updateInlineContent 回写。
 */
import type { StyleSchema } from '@blocknote/core'
import type { ReactCustomInlineContentRenderProps } from '@blocknote/react'
import { createReactInlineContentSpec } from '@blocknote/react'
import { renderKatex } from './katexRender'

export const inlineEquationConfig = {
  type: 'inlineEquation' as const,
  propSchema: {
    latex: { default: '' }
  },
  content: 'none' as const
}

export function InlineEquationRender(
  props: ReactCustomInlineContentRenderProps<typeof inlineEquationConfig, StyleSchema>
): JSX.Element {
  const latex = props.inlineContent.props.latex
  const { html, error } = renderKatex(latex, false)

  return (
    <span
      className="workbench-equation workbench-equation-inline relative cursor-default rounded px-0.5 transition-colors hover:bg-black/5 dark:hover:bg-white/5"
      title={error ? `公式语法错误: ${error}` : undefined}
    >
      {html !== null ? (
        // KaTeX renderToString 输出为可信结构（KaTeX 自身转义输入文本）
        <span dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <span className="font-mono text-sm text-red-500">{latex}</span>
      )}
    </span>
  )
}

export const inlineEquationInlineSpec = createReactInlineContentSpec(inlineEquationConfig, {
  render: InlineEquationRender
})
