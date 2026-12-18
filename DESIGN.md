---
name: MultiChat Desk
description: Electron 多模型 LLM 工作台的视觉设计系统——Operate 模式桌面工具，密度高、信息层级清晰、玻璃拟态与实色卡片并存
colors:
  primary: "rgb(var(--color-primary-rgb))"
  primary-fill: "rgb(var(--color-primary-fill-rgb))"
  app-bg: "rgb(var(--color-app-rgb))"
  sidebar: "rgb(var(--color-sidebar-rgb))"
  surface: "rgb(var(--color-surface-rgb))"
  text-primary: "rgb(var(--color-fg-primary-rgb))"
  text-secondary: "rgb(var(--color-fg-secondary-rgb))"
  border: "rgb(var(--color-border-rgb))"
  on-fill: "rgb(var(--color-on-fill-rgb))"
  danger-fill: "rgb(var(--color-danger-fill-rgb))"
typography:
  tiny:
    fontSize: "10px"
    lineHeight: "14px"
    note: "角标/计数 badge，最小层级"
  caption:
    fontSize: "11px"
    lineHeight: "16px"
    note: "说明性小字、路径、提示"
  label:
    fontSize: "12px"
    lineHeight: "16px"
    note: "表单标签、次要操作、tab"
  body:
    fontSize: "14px"
    lineHeight: "21px"
    note: "正文基准（与 SettingsDrawer text-sm 一致）"
  body-lg:
    fontSize: "16px"
    lineHeight: "24px"
    note: "编辑器/大正文"
  title:
    fontSize: "19px"
    lineHeight: "28px"
    fontWeight: 600
    note: "弹窗/区块标题（专用）"
  title-lg:
    fontSize: "24px"
    lineHeight: "32px"
    fontWeight: 700
    note: "页面级标题（仅 WorkbenchTitleBar 文档大标题）"
rounded:
  sm: "0.25rem"
  md: "0.375rem"
  lg: "0.5rem"
  xl: "0.75rem"
  2xl: "1rem"
  full: "9999px"
zIndex:
  dropdown: "30"
  popover: "50"
  modal: "100"
components:
  modal-solid:
    backgroundColor: "{colors.app-bg}"
    border: "1px solid {colors.border}"
    rounded: "{rounded.xl}"
    shadow: "shadow-2xl"
    note: "实色卡片弹窗（ConfirmModal / RenameModal / HtmlEditLeaveDialog）"
  modal-glass:
    backgroundColor: "var(--glass-modal-bg)"
    backdropFilter: "blur(8px) saturate(145%)"
    border: "1px solid var(--glass-modal-border)"
    rounded: "{rounded.2xl}"
    note: "仿液态玻璃弹窗（liquid-glass-modal，默认所有 Modal 使用，无视觉遮罩）"
  button-primary:
    backgroundColor: "{colors.primary-fill}"
    textColor: "{colors.on-fill}"
    rounded: "{rounded.lg}"
    height: "36px"
    padding: "0 16px"
    typography: "body"
    note: "主操作按钮，h-9 text-body font-medium"
  button-secondary:
    backgroundColor: "{colors.sidebar}"
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.lg}"
    height: "36px"
    padding: "0 16px"
    typography: "body"
    border: "1px solid {colors.border}"
  button-danger:
    backgroundColor: "{colors.danger-fill}"
    textColor: "{colors.on-fill}"
    rounded: "{rounded.lg}"
    height: "36px"
    padding: "0 16px"
    typography: "body"
---

## Overview

MultiChat Desk 是一个 Electron 多模型聊天工作台，UI 属于 **Operate** 模式——用户在此完成任务（多平台发送、总结、工作台编辑），信息密度高，一致性优先于表现力。视觉语言是"仿液态玻璃 + 轻玻璃拟态"的协同体系：主区域与导航沿用 `glass-panel`/`glass-panel-heavy` 营造层级，弹窗、下拉菜单与局部浮层采用 `liquid-glass-modal`/`liquid-glass-menu`（8px 轻模糊 + 高可读微透渐变 + 亮边内高光，支持明暗双色），兼顾性能与可读性。整体调性冷静、专业、略带柔和，避免纯黑纯白的高对比。

本文件定义设计系统的结构与使用规则；字号、圆角、层级和阴影类名映射在 `tailwind.config.js`，运行时颜色值集中在 `src/renderer/src/styles/themeTokens.css`。新增 UI 时先查 token 表，**禁止新增 `text-[Npx]`、`z-[N]`、`size={非档位}` 任意值**；发现旧散值按迁移规则顺手收敛，不做全局替换。

## Colors

颜色采用“主题上下文 → 语义角色 → 组件”的单向结构。通用界面的运行时颜色值只定义在 `src/renderer/src/styles/themeTokens.css`，`tailwind.config.js` 只把语义变量映射成工具类。组件描述颜色承担的作用，不判断当前是明色还是暗色。插画、代码高亮、图表和用户文档等自带内容语义的区域可以在单一模块内维护局部调色板，但不得把这些原始色值扩散到通用界面。

| 角色 | 用途 | 常用入口 |
|---|---|---|
| 表面 | 画布、面板、工具条、浮层、输入框、代码底和交互状态 | `bg-surface`、`bg-surface-chrome`、`bg-surface-browser-toolbar`、`bg-surface-panel`、`bg-surface-elevated`、`bg-surface-input`、`bg-surface-code`、`bg-surface-hover`、`bg-surface-panel-hover` |
| 边框 | 容器轮廓与分隔线 | `border-border`、`border-border-subtle`、`border-border-strong` |
| 文字 | 正文、次要信息、辅助信息和禁用内容 | `text-fg-primary`、`text-fg-secondary`、`text-fg-muted`、`text-fg-subtle`、`text-fg-disabled` |
| 状态 | 错误、警告、成功与提示信息 | `text-danger`、`text-warning`、`text-success`、`text-info`，底色使用同角色的透明度组合；警告例外，底色用 `bg-warning-tint` |
| 图标色阶 | 状态与文件类型图标；与状态文字分开取值，图标不追随文字的对比度加深 | `text-accent-amber`、`text-accent-amber-emphasis`、`text-accent-blue`、`text-icon-success`、`text-icon-danger`、`text-icon-error`、`text-icon-mindmap`、`text-icon-drawio` |
| 信息操作 | 浅底信息型按钮及其悬停、描边和前景 | `text-info-action`、`bg-info-action-surface`、`border-info-action-border` |
| 版本活动 | 未提交改动、未推送提交及提交图的对应状态 | `text-git-change`、`text-git-change-emphasis`、`bg-git-change` |
| Git 行内标记 | 工作台行号、源码编辑器与预览块级的增/改/删色条及竖排标签 | `--color-git-gutter-*-rgb`（`text-git-gutter-*` 工具类同源） |
| 分类 | 文件类型、面板类别等稳定色相 | `text-accent-amber`、`text-accent-blue`、`text-accent-orange`、`text-accent-indigo`、`text-accent-pink` 等 |
| 品牌动作 | 主按钮、选中态和链接强调 | `text-primary`、`bg-primary-fill` |
| 实色填充前景 | 与主色、状态色填充绑定的文字、图标和开关滑块 | `text-on-fill`、`bg-on-fill` |
| 固定媒体叠层 | 叠加在图片、视频、幻灯片上的遮罩与控件；极性不随应用主题翻转 | `bg-overlay-scrim`、`bg-overlay-control`、`bg-overlay-control-strong`、`text-overlay-fg`、`border-overlay-border` |
| 浮层与氛围 | 玻璃面板、菜单、弹窗、阴影、滚动条和棋盘格 | `glass-panel`、`liquid-glass-menu`、`liquid-glass-modal`、`shadow-soft`、`shadow-float`、`shadow-toc`、`shadow-control`、`shadow-page` |

角色名描述用途，不描述具体色值。新增颜色需求先判断能否复用已有表面、文字、状态或分类角色；只有出现稳定的新语义时才增加角色。新角色必须同时在 `themeTokens.css` 中定义浅色、应用暗色以及受影响的阅读画布值，再在 `tailwind.config.js` 暴露工具类。组件不得复制原始色值或成对的明暗类。

输入框、浮动工具条、普通卡片分别用 input / elevated / panel；半透明面板的悬停用 panel-hover，不用透明控件的 hover 底替换。历史抽屉用 drawer-scrim，与媒体灯箱遮罩分离；固定透明度的叠层色不追加 Tailwind 的 /透明度 修饰符。状态文字和实心填充分开测量对比度，浅色阅读画布要覆盖实际叠色。

### 主题边界

应用外观和阅读画布是两个独立维度。应用根节点写 `data-app-theme="light|dark"`；需要独立材质或极性的区域写完整边界：

```html
<div
  data-reader-scope
  data-reader-theme="dark"
  data-reader-canvas="paper"
>
```

`[data-reader-scope]`、`[data-reader-toolbar]` 与 `html[data-app-theme]` 声明同一组语义变量。CSS 变量沿 DOM 继承，所以最近边界决定颜色：深色应用中的纸白阅读岛、浅色应用中的深色阅读岛，以及它们各自 Portal 出来的菜单都能由同一组件自动解析，无需为每种组合编写分支。`data-reader-toolbar` 用于必须独立于正文极性的工具栏；`data-reader-canvas` 提供纸白、羊皮纸、护眼绿和深色阅读画布的表面值与排版色彩覆盖。

JavaScript 可以调用 `resolveReaderTheme` 决定要用哪个语义边界，或向代码高亮、图表和文档引擎传入内容主题；它不负责给通用外壳挑选 `bg-*`、`text-*` 或 `border-*`。Tailwind 配置不注册 `dark:` 与 `reader-dark:` 变体，避免再次形成每个组件两套类名的结构。Portal、固定深色内容灯箱等脱离原 DOM 的位置应复制或声明完整语义边界，再让内部组件消费角色。

代码语法、Mermaid、思维导图连线、用户文档与固定极性的终端/媒体内容拥有自己的内容语义，允许在各自单一模块中维护专用调色板或 SVG 变量。它们的外围工具栏、标题栏、菜单和空态仍使用应用角色；内容调色板不能泄漏成通用界面样式。固定叠加在任意图片上的图标或深色遮罩使用 `overlay-*` 角色，不随应用外观翻转。`light-dark()` 仅用于只跟随 `color-scheme` 的固定插画调色板，不用于通用组件主题分支；BlockNote 拖拽预览因脱离原 DOM，需通过 `data-color-scheme` 声明完整主题边界。

浅色灰色体系采用中性灰（`gray`、`slate`、`zinc` 已在 `tailwind.config.js` 中映射到 `neutral`）；暗色模式在壳层、界面表面、边框与深色阅读画布统一采用微冷炭灰单调阶梯（L0 壳层 → L1-chrome 辅助栏/标签槽 → L1 内容岛 → L1.5 面板/输入框 → L2 抬升控件）以保持与浅色冷透调性一致，文档工具栏、浏览器标签条与终端标签条使用 `bg-surface-chrome` 退后，避免误用 `surface-elevated` 反亮于正文或地址栏。浏览器地址工具栏使用 `bg-surface-browser-toolbar`：浅色与内容表面一致，深色比通用实色表面略浅。新增通用界面优先使用 `surface-*`、`border-*` 与 `fg-*`，不要为单个组件补一套明暗色值。验收至少覆盖四种组合：应用浅色与自动、应用深色与自动、深色应用强制纸白、浅色应用强制深色。

## Typography

8 档语义字号（`tailwind.config.js` `fontSize` token)，对齐 Windows Fluent 档级，适配桌面工具密度：

| Token | px/lh | 用途 |
|---|---|---|
| `text-tiny` | 10/14 | 角标、计数 badge（如 "NEW"、"3"） |
| `text-caption` | 11/16 | 说明性小字、路径、辅助提示 |
| `text-label` | 12/16 | 表单标签、次要操作按钮、tab 标签 |
| `text-body` | 14/21 | **正文基准**（与已认可的 SettingsDrawer 一致） |
| `text-body-lg` | 16/24 | 编辑器/大正文 |
| `text-title` | 19/28 semibold | 弹窗/区块标题（专用） |
| `text-title-lg` | 24/32 bold | 页面级标题（设置页等） |
| `text-title-xl` | 32/40 bold | 文档大标题（仅 WorkbenchTitleBar，与 Markdown h1 的 2em 视觉同档） |

**旧值迁移**:`text-xs`→`label`（表单语境）或 `caption`（说明文字）、`text-sm`→`body`、`text-base`→`body-lg`、`text-[10px]`→`tiny`、`text-[11px]`→`caption`、`text-[13px]`→`body`、`text-[18-20px]/xl`→`title`。

**字体族**：正文 `"Google Sans Flex", "Google Sans", "Noto Sans SC", "Helvetica Neue", sans-serif`（全局 `body` 唯一来源）；代码/编辑器用等宽（`JetBrains Mono`/`Menlo`/`Consolas`)——`WorkbenchSourceEditor`、`MindmapMarkdownEditor`、Lexical 代码块各自声明是有意的，不要合并。

**图标尺寸 `size`**:12 / 14 / 15 / 16 / **19** / 20 / 24。`19` 是文件树/列表行内图标（WorkbenchFileTree、VaultPopover）的认可档，**不要**向 20 收敛；`13/17` 就近归 12/16。AppIcon 的 `size` prop 是唯一尺寸来源，不要再加 `text-[Npx]` 冗余类。

## Layout

- **间距不做 token**：沿用 Tailwind 刻度。高频组合 `gap-2`(160)、`px-3`(134)、`py-2`(84)、`px-4`(76)、`py-1.5`(90)。新 UI 先尝试 `gap-2` + `px-3 py-2` 这组中位密度，不够再调。
- **层级 `z-*`** 3 档：`dropdown` 30、`popover` 50、`modal` 100。toast/常驻浮层用 `popover`，确认/排序等模态一律 `modal`；需要压在 modal 之上的浮层（右键菜单、tooltip）是特例，可写 `z-[110+]` 但需在代码注释说明。
- **弹窗最大宽度** `size=sm/md/lg` 对应 `max-w-sm/md/lg`(24/28/32rem);`Modal` 的 `maxHeight` 默认 `85vh`。
- **工作台布局**：左侧栏宽度 `leftPaneWidth`(store 管理），底部弹出层 `WorkbenchFooterPopover` 宽度跟随侧栏；不要让工作区内的弹窗超出侧栏宽度逻辑。

## Elevation & Depth

阴影按用途分为两类：玻璃、浮层和文档页使用 `themeTokens.css` 中的语义阴影角色；输入框、普通卡片和模态仍可使用 Tailwind 的标准层级。需要随主题边界变化的投影不得在组件里写原始 `rgba()`。

| 层级 | 类 | 场景 |
|---|---|---|
| 控件内阴影 | `shadow-control` / `shadow-sm` | 拖拽预览、小控件、输入框 |
| 文档页 | `shadow-page` | PDF 与演示文稿页面 |
| 卡片/下拉 | `shadow-md`/`shadow-lg` | 下拉菜单、浮卡 |
| 模态/弹窗 | `shadow-xl`/`shadow-2xl` | 实色 modal |
| 品牌浮层 | `shadow-soft`/`shadow-float`/`shadow-toc` | 玻璃面板、主按钮 hover、玻璃 modal、目录轨道 |

`glass-panel`(blur 20px/border white/0.8）与 `glass-panel-heavy`(blur 24px/border white/0.9）用于常驻面板；`liquid-glass-menu` 与 `liquid-glass-modal`（blur 8px + saturate 145% + 高可读微透渐变 + inset 亮边高光，分别按 `data-app-theme` 与 `data-reader-theme` 适配）专用于下拉菜单、右键菜单、局部浮层与模态弹窗本体。

## Shapes

圆角全部用 Tailwind 原生刻度，不做 token:

| 类 | 值 | 场景 |
|---|---|---|
| `rounded-lg` | 8px | 输入框、小按钮、列表项 |
| `rounded-xl` | 12px | 实色卡片、popover |
| `rounded-2xl` | 16px | 玻璃拟态 modal |
| `rounded-full` | 9999px | 圆形按钮、badge、底部"完成"类 pill 按钮 |

**弹窗圆角规则**:`solid` 变体用 `rounded-xl`,`glass` 变体用 `rounded-2xl`——这两种是仅有的合法弹窗圆角。

## Components

### Modal(`src/renderer/src/components/ui/Modal.tsx`)

唯一模态入口。所有"确认/表单/排序"类弹窗必须用 `Modal`，不要新写 `fixed inset-0 z-[100]`。

```tsx
<Modal open={isOpen} onClose={onCancel} size="lg" variant="glass">
  <ModalHeader title="标题" subtitle="副标题" icon="swap_vert" onClose={onClose} />
  <div className="flex-1 overflow-y-auto p-4">{/* 内容 */}</div>
  <ModalFooter className="justify-end">{/* 按钮 */}</ModalFooter>
</Modal>
```

- `variant="glass"`（默认）：仿液态玻璃（`liquid-glass-modal` + `rounded-2xl`，8px 轻模糊 + 方向性渐变微透底 + 玻璃高光边与内发光，明暗双色），用于所有通用弹窗
- `variant="solid"`：实色卡片（`bg-app` + `border-border` + `rounded-xl` + `shadow-2xl`），仅需完全不透明底色时显式指定
- `backdrop`：默认 `'none'`（透明全屏事件拦截层，无视觉遮罩）；如需轻微压暗可显式传 `'dim'`（`bg-black/25`）。禁用全屏 `backdrop-blur` 与遮罩淡入动画，仅保留面板 `modal-zoom-in` 入场动画
- `closeOnBackdrop`/`closeOnEscape` 默认 `true`；有 `busy` 状态的对话框传 `false`
- `ModalFooter` 默认 `justify-end`，需要左右分布传 `className="justify-between"`

**不要走 Modal 的场景**：右键菜单、`WorkbenchFooterPopover`（底部锚定弹出层）、tooltip、`NoteCaptureModal` 这类定制浮层——它们各自有定位/层级逻辑，用对应语义 `z-*` 即可。

### Button（无原子组件，样式约定）

暂未抽 `Button` 组件，沿用类组合约定：

- **主按钮**:`h-9 rounded-lg bg-primary-fill px-4 text-body font-medium text-on-fill hover:opacity-90`
- **次按钮**:`h-9 rounded-lg border border-border-subtle bg-surface-subtle px-4 text-body text-fg-secondary hover:bg-surface-hover`
- **图标按钮**:`h-8 w-8 flex items-center justify-center rounded-full text-fg-muted hover:bg-surface-hover hover:text-fg-primary`（配 `size={20}`)
- **危险按钮**:`bg-danger-fill text-on-fill hover:opacity-90`

### Badge / 状态标签

`rounded-full` + `text-tiny font-semibold` + 状态色低透明底与对应前景，如 `bg-warning-tint/10 text-warning`、`bg-danger/10 text-danger`。实心状态标签使用 `bg-*-fill text-on-fill`。

警告的前景和浅底分开取值：`text-warning` 按文字对比度取深琥珀，浅底用 `bg-warning-tint` 的亮琥珀透明度组合。如果让前景自己兼做底色，为了文字自洽，前景只能被压成棕色。

### 输入框

`h-9 w-full rounded-lg border border-border-subtle bg-surface-input px-2.5 font-mono text-body text-fg-primary placeholder:text-fg-subtle focus:border-primary focus:outline-none`

## Do's and Don'ts

**Do**
- 先找 `surface-*`、`border-*`、`fg-*`、状态与 `overlay-*` 角色；实色填充上的前景统一用 `on-fill`
- 新颜色值只进入 `themeTokens.css` 的完整主题边界；内容渲染器的专用色板留在该渲染器内
- 用 `text-*` token 而不是 `text-[Npx]`；写注释类小字优先 `text-caption` 而不是 `text-[10px]`（后者仅用于真正的角标 badge)
- AppIcon 尺寸只用 `size` prop，删掉 `text-[Npx]` 冗余类
- 弹窗统一走 `ui/Modal`，选 `solid` 或 `glass` 变体
- 图标尺寸就近归入档位（19 是文件树合法档，勿"优化"成 20)

**Don't**
- 不给通用组件写 `dark:`、`reader-dark:` 或按明暗分支的类名，也不在 JSX 中复制 `#hex`/`rgba()`/Tailwind 原始色阶
- 不为单个组件新增一套主题变量矩阵；先复用语义角色，确属稳定新语义时再扩展公共 token
- 新增 `text-[Npx]`、`z-[N]`、`size={13/17}` 这类任意值
- 给非角标小字用 `text-tiny`(10px)——那是 badge 专用，说明文字用 `caption`(11px）起
- 在 `Modal` 外包自定义遮罩/层级/动画
- 给弹窗用 `rounded-lg` 以外的实色变体圆角（`solid` 必须 `xl`,`glass` 必须 `2xl`)
- 全局替换 `text-xs/sm` 为 token——渐进迁移，改到哪个文件收哪个
- 在 `size` prop 旁再加 `text-[Npx]`/`text-title` 等图标尺寸冗余类
