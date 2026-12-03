/**
 * hr 自定义块 —— 契约表：content 'none' + props.marker（'---'/'***'/'___'）。
 * 替代 BlockNote 默认 divider（默认无 props，无法保留三形态区分）。
 *
 * 渲染语义移植自 Lexical 版：复用 `.PlaygroundEditorTheme__hr` 外边距与 `.PlaygroundEditorTheme__hrLine` 2px #b9bfc7 圆角条。
 * 输入规则新插入时导出回退 `***` 属序列化层语义（w2），此处 props.marker 记录原文形态。
 * 线条必须是独立子元素：BlockNote 选中态会占用节点 `::after` 绘制高亮，直接复用会改变布局。
 *
 * 键盘语义：无内容原子块，键语义全部由内核处理（选中后 Backspace 删块、
 * ENTER 在其后建段落），显式空对象声明「采用默认」。
 */
import { createReactBlockSpec } from '@blocknote/react'

export const hrConfig = {
  type: 'hr' as const,
  propSchema: {
    marker: {
      default: '***',
      values: ['---', '***', '___'] as const
    }
  },
  content: 'none' as const
}

export function HrRender(): JSX.Element {
  return (
    <div className="PlaygroundEditorTheme__hr" role="separator">
      <div className="PlaygroundEditorTheme__hrLine" />
    </div>
  )
}

export const hrBlockSpec = createReactBlockSpec(hrConfig, {
  meta: {
    isolating: false
  },
  experimental_keyboard: {},
  render: HrRender
})
