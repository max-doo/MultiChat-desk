/**
 * equationBlock 自定义块 —— 契约表：content 'plain'（LaTeX 原文为块内纯文本）。
 *
 * 渲染语义（对照 Lexical 版 WorkbenchEquationNode + math-block 包做法）：
 * - KaTeX displayMode 渲染为预览；渲染失败回退 latex 原文（红色等宽，对齐 Lexical 形态）；
 * - 复用 @blocknote/react 的 SourceBlockWithPreview 体系（math-block 同款）：
 *   meta.hasPreview 由编辑器内建的 sourceBlockWithPreview 扩展驱动，
 *   弹出源码编辑层（Enter 在弹层内为换行，适配多行 LaTeX）。
 * - Lexical 版的「双击弹层 + AI 右键菜单 + IME 保护」交互细节属 w6 波次；
 *   空公式删除键删节点语义由内核原子删除自然覆盖。
 *
 * 键盘语义：math-block 即采用内核默认（enter:'split' 拆分后落回 paragraph），
 * 此处显式声明同一组默认语义以满足契约「逐块显式声明」要求；
 * 直接编辑场景罕见（主路径是弹层编辑），多行输入在弹层内不受块级 ENTER 语义约束。
 */
import { plainContentToString } from '@blocknote/core'
import type { ReactCustomBlockRenderProps } from '@blocknote/react'
import { PreviewPlaceholder, SourceBlockWithPreview, createReactBlockSpec } from '@blocknote/react'
import { renderKatex } from './katexRender'

export const equationBlockConfig = {
  type: 'equationBlock' as const,
  propSchema: {},
  content: 'plain' as const
}

export function EquationBlockRender(props: ReactCustomBlockRenderProps<typeof equationBlockConfig>): JSX.Element {
  const latex = plainContentToString(props.block.content).trim()
  const { html, error } = renderKatex(latex, true)

  return (
    <SourceBlockWithPreview
      block={props.block}
      editor={props.editor}
      contentRef={props.contentRef}
      source={latex}
      preview={
        latex ? (
          html !== null ? (
            <div
              className="workbench-equation workbench-equation-block my-2 px-3 py-2 text-center"
              // KaTeX renderToString 输出为可信结构（KaTeX 自身转义输入文本）
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : (
            // 渲染失败回退原文（对齐 Lexical 版：红色等宽显示 latex 源码，title 提示错误）
            <div
              className="workbench-equation workbench-equation-block my-2 px-3 py-2 font-mono text-sm text-red-500"
              title={`公式语法错误: ${error}`}
            >
              {latex}
            </div>
          )
        ) : undefined
      }
      error={error ?? undefined}
      errorPreview={
        <PreviewPlaceholder error text="公式语法错误" />
      }
      emptySourcePlaceholder={
        <PreviewPlaceholder text="输入 LaTeX 公式" />
      }
      sourcePlaceholder={'例如：\\frac{a}{b}'}
    />
  )
}

export const equationBlockSpec = createReactBlockSpec(equationBlockConfig, {
  meta: {
    // 对齐 @blocknote/math-block 的 meta 声明（preview 渲染 + 源码弹层驱动）
    code: true,
    defining: true,
    isolating: false,
    highlight: () => 'latex',
    hasPreview: true
  },
  experimental_keyboard: {
    enter: 'split',
    splitKeepsType: false,
    shiftEnter: 'line-break',
    resetsTo: { type: 'paragraph' }
  },
  render: EquationBlockRender
})
