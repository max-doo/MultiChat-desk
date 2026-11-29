/**
 * htmlTable 自定义块 —— 契约表：content 'none' + props.html（verbatim），只读装饰渲染。
 *
 * 渲染语义（契约指定）：dangerouslySetInnerHTML 直出，不复刻 Lexical 版的
 * 白名单逐元素重建与单元格 contentEditable 编辑（契约明确为只读）。
 * props.html 永不因渲染而改写 —— 清洗仅作用于展示层，序列化 verbatim 不受影响：
 * 只剥除 script/iframe/object/embed 与 on* 事件属性（防注入事故），
 * 保留 rowspan/colspan/align/style 等表格语义结构。
 *
 * 键盘语义：无内容原子块，默认内核行为（选中后 Backspace 删块），显式空对象声明。
 */
import type { ReactCustomBlockRenderProps } from '@blocknote/react'
import { createReactBlockSpec } from '@blocknote/react'

export const htmlTableConfig = {
  type: 'htmlTable' as const,
  propSchema: {
    html: { default: '' }
  },
  content: 'none' as const
}

/**
 * 展示层最小清洗：仅移除可执行性内容与事件属性。
 * 输入是用户自己的 markdown 文档（本地信任域），目标是防脚本事故而非抵御攻击。
 */
function sanitizeForDisplay(html: string): string {
  if (typeof DOMParser === 'undefined') return html
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    for (const sel of ['script', 'iframe', 'object', 'embed', 'link', 'meta']) {
      doc.querySelectorAll(sel).forEach((el) => el.remove())
    }
    doc.querySelectorAll('*').forEach((el) => {
      for (const attr of Array.from(el.attributes)) {
        if (/^on/i.test(attr.name)) el.removeAttribute(attr.name)
      }
    })
    return doc.body.innerHTML
  } catch {
    return html
  }
}

export function HtmlTableRender(props: ReactCustomBlockRenderProps<typeof htmlTableConfig>): JSX.Element {
  const html = props.block.props.html
  return (
    <div className="my-4 max-w-full overflow-x-auto">
      <div
        className="mc-html-table text-sm leading-relaxed [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:border-black/15 [&_th]:px-3 [&_th]:py-2 [&_th]:align-top [&_th]:font-medium [&_th]:bg-black/[0.04] [&_td]:border [&_td]:border-black/15 [&_td]:px-3 [&_td]:py-2 [&_td]:align-top [&_caption]:mb-2 [&_caption]:text-left [&_caption]:text-xs [&_caption]:text-text-secondary dark:[&_th]:border-white/15 dark:[&_td]:border-white/15 dark:[&_th]:bg-white/[0.06]"
        // verbatim HTML 表格是契约功能；展示层已过最小清洗
        dangerouslySetInnerHTML={{ __html: sanitizeForDisplay(html) }}
      />
    </div>
  )
}

export const htmlTableBlockSpec = createReactBlockSpec(htmlTableConfig, {
  meta: {
    defining: true
  },
  experimental_keyboard: {},
  render: HtmlTableRender
})
