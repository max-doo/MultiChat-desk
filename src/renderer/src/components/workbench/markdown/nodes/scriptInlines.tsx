/**
 * sup / sub 自定义 inline（styled）—— 契约表：content 'styled'，内部文本可编辑。
 *
 * 渲染语义移植：复用 `.PlaygroundEditorTheme__textSuperscript`（0.8em + super），
 * sub 以同类内联样式对齐（上游主题中 sub 无专属 theme 类，落差极小）。
 * contentRef 是 styled 内容挂载点 —— 内部文本保持可编辑。
 */
import type { StyleSchema } from '@blocknote/core'
import type { ReactCustomInlineContentRenderProps } from '@blocknote/react'
import { createReactInlineContentSpec } from '@blocknote/react'
import { parseSubHTML, parseSupHTML } from '../core/irBlockNote'

export const supConfig = {
  type: 'sup' as const,
  propSchema: {},
  content: 'styled' as const
}

export function SupRender(
  props: ReactCustomInlineContentRenderProps<typeof supConfig, StyleSchema>
): JSX.Element {
  return <span ref={props.contentRef} className="PlaygroundEditorTheme__textSuperscript" />
}

export const supInlineSpec = createReactInlineContentSpec(supConfig, {
  render: SupRender,
  parse: parseSupHTML as never
})

// —— sub ——

export const subConfig = {
  type: 'sub' as const,
  propSchema: {},
  content: 'styled' as const
}

export function SubRender(
  props: ReactCustomInlineContentRenderProps<typeof subConfig, StyleSchema>
): JSX.Element {
  return (
    <span ref={props.contentRef} className="align-sub text-[0.8em]" />
  )
}

export const subInlineSpec = createReactInlineContentSpec(subConfig, {
  render: SubRender,
  parse: parseSubHTML as never
})
