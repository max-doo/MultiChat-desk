/**
 * KaTeX 渲染共享助手 —— 对齐 Lexical 版 WorkbenchEquationNode 语义：
 * `displayMode` 按块级/行内区分，`throwOnError: true` + `errorColor: '#cc0000'`；
 * 渲染失败时由调用方回退原文展示（errorColor 仅在 throwOnError:false 生效，
 * 保留此选项为对齐原实现语义）。
 */
import katex from 'katex'
import 'katex/dist/katex.min.css'

export interface KatexRenderResult {
  html: string | null
  error: string | null
}

/** 渲染 LaTeX 为 HTML 字符串；失败返回错误信息且 html 为 null。 */
export function renderKatex(latex: string, displayMode: boolean): KatexRenderResult {
  try {
    const html = katex.renderToString(latex, {
      displayMode,
      throwOnError: true,
      errorColor: '#cc0000'
    })
    return { html, error: null }
  } catch (error) {
    return { html: null, error: error instanceof Error ? error.message : String(error) }
  }
}

/** 行内公式 chip 渲染：成功 KaTeX，失败红色等宽回退 latex 原文（对齐 Lexical 形态）。 */
export function InlineKatexChip({ latex }: { latex: string }): JSX.Element {
  const { html, error } = renderKatex(latex, false)
  if (html !== null) {
    return <span dangerouslySetInnerHTML={{ __html: html }} />
  }
  return (
    <span className="font-mono text-sm text-red-500" title={`公式语法错误: ${error}`}>
      {latex}
    </span>
  )
}
