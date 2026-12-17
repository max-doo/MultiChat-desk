/**
 * UX 插件族的视图样式——限定在 plugins/ 目录内的自带注入（不动 index.css）。
 * 规则：
 * - mcLink 链接文本/悬停指针/裸链去下划线（对应 .PlaygroundEditorTheme__link 族）；
 * - customImage 悬停时隐藏节点渲染的静态路径标签（由交互层悬停工具条取代，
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
   比事后启发式扫描更精确） */
[data-inline-content-type='mcLink'][data-bare='true'] {
  text-decoration: none;
}
/* customImage：交互层悬停工具条接管右上角胶囊（含按钮+路径），隐藏节点渲染的
   静态路径标签避免重叠。选择器锚定渲染结构：渲染根的直接子级 absolute 定位容器
   即该标签——若渲染结构调整此规则静默失效（退化为双胶囊
   并存，不影响功能）。 */
[data-mc-image-src] > .absolute.top-2.right-2 {
  display: none;
}
/* 脚注 unreferenced 投影的 decoration 落点修正：原 index.css 规则写在
   .PlaygroundEditorTheme__footnoteDef 自身属性上，但 PM node decoration 的属性
   落在其祖先 .bn-block-content（nodeDOM）上——后代选择器等价迁移，配色逐字复刻 */
[data-footnote-unreferenced='true'] .PlaygroundEditorTheme__footnoteDef::before {
  color: #737373;
  background-color: rgba(115, 115, 115, 0.14);
}
[data-reader-scope][data-reader-theme='dark'] [data-footnote-unreferenced='true'] .PlaygroundEditorTheme__footnoteDef::before {
  color: #a3a3a3;
  background-color: rgba(163, 163, 163, 0.2);
}
/* 框选命中行的拖动期高亮：配色与 BN 原生 ProseMirror-selectednode 家族一致
   （#64a0ff 系），松手后由原生选区接管视觉 */
.bn-block.mc-bn-marquee-hit > .bn-block-content {
  background-color: rgba(100, 160, 255, 0.15);
  border-radius: 4px;
}
/* 块选区内的行：grab 光标提示可拖拽（飞书同款语义）。
   覆盖文字默认 text 光标需穿透 inline 内容层 */
.bn-block.mc-bn-blocksel-row,
.bn-block.mc-bn-blocksel-row * {
  cursor: grab;
}
.bn-block.mc-bn-blocksel-row:active,
.bn-block.mc-bn-blocksel-row:active * {
  cursor: grabbing;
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
