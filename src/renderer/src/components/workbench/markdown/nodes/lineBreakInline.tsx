/**
 * lineBreak 自定义 inline（atom）—— 契约表：content 'none' + props style/marker。
 *
 * 语义（第八节修正案第 2 条）：承载导入的硬换行形态信息
 * - style 'spaces'（行尾两空格以上）/ 'backslash'（行尾 `\`）/ 'soft'（裸换行）；
 * - marker 为原样行尾标记（spaces 形态可能超过 2 个空格）；
 * - 序列化按 style 还原导出形态（IR hardBreak ↔ lineBreak 属 w4 适配层）。
 *
 * 渲染语义：零宽不可见原子 —— 不产生可点击/可选中的内联盒体，
 * 仅以 <br> 表现换行本身；视觉与文本内 `\n` 换行无差异。
 * 用户 Shift+Enter 新产生的换行是 PM 内建 hardBreak（无 props），
 * 序列化为裸 `\n` soft 形态（第八节修正案）。
 */
import type { StyleSchema } from '@blocknote/core'
import type { ReactCustomInlineContentRenderProps } from '@blocknote/react'
import { createReactInlineContentSpec } from '@blocknote/react'

export const lineBreakConfig = {
  type: 'lineBreak' as const,
  propSchema: {
    style: {
      default: 'soft',
      values: ['spaces', 'backslash', 'soft'] as const
    },
    marker: { default: undefined, type: 'string' as const }
  },
  content: 'none' as const
}

export function LineBreakRender(
  _props: ReactCustomInlineContentRenderProps<typeof lineBreakConfig, StyleSchema>
): JSX.Element {
  return <br data-mc-linebreak="" />
}

export const lineBreakInlineSpec = createReactInlineContentSpec(lineBreakConfig, {
  render: LineBreakRender
})
