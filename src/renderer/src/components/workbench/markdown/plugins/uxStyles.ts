/**
 * UX 插件族的视图样式——限定在 plugins/ 目录内的自带注入（不动 index.css）。
 * 全部语义对齐原版 index.css 中的对应规则：
 * - mcLink 链接文本/悬停指针/裸链去下划线（原版 .PlaygroundEditorTheme__link 族）；
 * - customImage 悬停时隐藏 w5 渲染的静态路径标签（由交互层悬停工具条取代，
 *   避免同一位置两块胶囊重叠）；
 * - workbench-footnote-ref-pill 等既有类已在 index.css 中，无需重复。
 */

const STYLE_ID = 'mc-markdown-ux-styles'

const CSS_TEXT = `
[data-inline-content-type='mcLink'] {
  color: rgb(33, 111, 219);
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 2px;
}
[data-inline-content-type='mcLink']:hover {
  cursor: text;
}
[data-workbench-link-cursor='pointer'] [data-inline-content-type='mcLink']:hover {
  cursor: pointer;
}
/* 裸链接的显示文字本身就是地址，不再用下划线强调，和文字链接区分（bare prop 直出，
   比原版事后启发式更精确——schema 模型的红利） */
[data-inline-content-type='mcLink'][data-bare='true'] {
  text-decoration: none;
}
/* customImage：交互层悬停工具条接管右上角胶囊（含按钮+路径），隐藏 w5 渲染的
   静态路径标签避免重叠。选择器锚定 w5 结构：渲染根的直接子级 absolute 定位容器
   即该标签——w5 留档的结构钩子，若 w5 调整渲染结构此规则静默失效（退化为双胶囊
   并存，不影响功能）。 */
[data-mc-image-src] > .absolute.top-2.right-2 {
  display: none;
}
/* 脚注 unreferenced 投影的 decoration 落点修正：原 index.css 规则写在
   .PlaygroundEditorTheme__footnoteDef 自身属性上，但 PM node decoration 的属性
   落在其祖先 .bn-block-content（nodeDOM）上——后代选择器等价迁移，配色逐字复刻 */
[data-footnote-unreferenced='true'] .PlaygroundEditorTheme__footnoteDef::before {
  color: #6b7280;
  background-color: rgba(107, 114, 128, 0.14);
}
.dark [data-footnote-unreferenced='true'] .PlaygroundEditorTheme__footnoteDef::before {
  color: #9ca3af;
  background-color: rgba(156, 163, 175, 0.2);
}
`

/** 幂等注入 UX 样式（模块加载即调用一次；HMR/多实例安全） */
export function ensureMarkdownUxStyles(): void {
  if (typeof document === 'undefined') return
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS_TEXT
  document.head.appendChild(style)
}
