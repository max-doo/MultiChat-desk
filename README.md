<table width="100%" border="0" cellpadding="0" cellspacing="0">
  <tr>
    <td align="left" valign="middle" width="80">
      <img src="assets/logo.png" alt="MultiDeck logo" width="64" align="middle" />
    </td>
    <td align="left" valign="middle">
      <div><strong><big>MultiDeck</big></strong> <sub>(formerly MultiChat Desk)</sub></div>
    </td>
    <td align="right" valign="middle">
      <a href="#product">产品理念</a> ·
      <a href="#free-compose">自由组合</a> ·
      <a href="#workbench">文档工作台</a> ·
      <a href="#quick-window">快捷窗口</a> ·
      <a href="#notes-mindmap">笔记与导图</a> ·
      <a href="#cli">CLI</a> ·
      <a href="#download">下载</a> ·
      <a href="#developer">开发</a>
    </td>
  </tr>
</table>

<hr />

<div align="center">
  <p><strong>AI 时代的多面板桌面工作台：把本地 Agent、网页 AI、文档工作台与浏览器放进同一张工作台。</strong></p>
  <p>以面板为单位自由拼排工作区，让本地 Agent 主导读写与产出，让网页 AI 与划词伴读成为随时呼出的外脑。</p>
  <p>
    <a href="https://github.com/max-doo/MultiChat-desk/releases"><img src="https://img.shields.io/github/v/release/max-doo/MultiChat-desk?style=flat-square&color=3b82f6" alt="Latest release" /></a>
    <a href="https://github.com/max-doo/MultiChat-desk/releases"><img src="https://img.shields.io/github/downloads/max-doo/MultiChat-desk/total?style=flat-square&color=22c55e&amp;v=2" alt="Downloads" /></a>
    <a href="https://github.com/max-doo/MultiChat-desk/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-64748b?style=flat-square" alt="Apache 2.0 license" /></a>
    <a href="https://www.electronjs.org/"><img src="https://img.shields.io/badge/Electron-42-47848F?style=flat-square&logo=electron" alt="Electron 42" /></a>
  </p>
</div>

<p align="center">
  <img src="docs/readme/landing-cover.png" alt="MultiDeck 产品封面：自由组合工作台中的网页研究、思维导图、文档编辑与 ChatGPT 同屏协作" width="100%" />
</p>

> MultiDeck 是面向深度 AI 工作流的桌面工作台（前身为 MultiChat Desk）。它不再只是把多个聊天框摆在一起，而是围绕**本地文件资产与 Agent 执行力**，将网页 AI、本地 Agent、文档工作台与内置浏览器整合为可自由切分的面板空间，配合全局快捷窗口，打通从阅读、伴读、思考到文档产出的完整链路。

<a id="product"></a>
## ✨ 产品理念与核心入口

### 按工作场景，选择合适的入口

| 你正在做什么 | 推荐入口 | 可以怎样使用 |
| --- | --- | --- |
| 自定义多任务工作流（编程联调、边看网页边伴读、多模型评审） | **自由组合** | 1~4 窗格任意水平/垂直拼排，混排 AI 对话、本地 Agent、文件、网页、思维导图与终端，支持布局预设与划词伴读 |
| 围绕工作区内的文档与交付产物进行深度创作 | **文档工作台** | 固定三栏专注空间：左文件树（带 Git 状态）、中 Markdown/Office 编辑器、右 Agent / 网页 AI / 思维导图侧栏 |
| 随手提问、读长回答、处理桌面选中文字 | **快捷窗口** | `Ctrl+Shift+Space` 全局唤起，支持置顶与侧边追问，重要内容直接标注或摘录进工作区 |
| 保留关键段落、复习长对话、梳理结构 | **笔记与思维导图** | 划词标注与摘录直接写进工作区文档，对话可整段落库，再生成导图持续编辑演进 |

<a id="free-compose"></a>
## 🧩 自由组合：以面板为单位的协同工作空间

在「自由组合」模式下，界面不再被固定三栏或纯对话布局限制。你可以按自己的工作习惯，在 1~4 个可自由水平或垂直切分的窗格中任意混排 **6 类原生面板**，并将常用排布保存为布局预设（如「单窗」「左右双栏」「左一右二」「四宫格」），打造专属工作流。

### 六类核心面板

- **本地 Agent 面板**：内嵌编码与文件级 Agent 运行时，直接在绑定的本地工作区读写文件、执行任务，支持多供应商模型切换与权限模式控制；可自动感知同工作区当前打开的文档上下文，直接协助起草、重构或生成交付物。
- **文件面板**：独立挂载本地目录，支持多标签编辑 Markdown / HTML / Word / Excel 及多格式文档预览，作为写作与资料沉淀的资产工作区。
- **网页 AI 面板**：直接承载已登录的各大 AI 平台网页端（无需额外 API Key，保留各平台原生搜索、生图与 Deep Research 能力），支持单面板快捷切换平台与独立草稿。
- **网页面板（内置浏览器）**：多标签内置网页浏览器，适合打开论文、技术文档、参考网页与在线资料，直接纳入同屏工作流。
- **思维导图面板**：直接在画布一侧查看与编辑工作区导图或大纲，方便边阅读对话或资料边梳理结构。
- **终端面板**：内嵌本地桌面终端，配合本地 Agent 与文件面板完成编码、构建与命令执行联调。

### 三种内置预设

内置三条预设覆盖调研、执行与横向对比三种典型工作流；切换后仍可继续拖动分栏、替换面板或另存为自定义布局。

| | **调研工作台** | **Agent 工作站** | **多 AI 并排** |
| :--- | :---: | :---: | :---: |
| **预览** | <a href="docs/readme/landing-cover.png"><img src="docs/readme/landing-cover.png" alt="调研工作台预设：网页、思维导图、文件与网页 AI 四宫格" width="250" /></a> | <a href="docs/readme/free-compose-agent.png"><img src="docs/readme/free-compose-agent.png" alt="Agent 工作站预设：本地 Agent、文件与内置浏览器" width="250" /></a> | <a href="docs/readme/free-compose-multi-ai.png"><img src="docs/readme/free-compose-multi-ai.png" alt="多 AI 并排预设：ChatGPT、Gemini 与 Grok 三栏" width="250" /></a> |
| **面板组成** | 网页 + 思维导图 + 文件 + 网页 AI | 本地 Agent + 文件 + 内置浏览器 | 3 个网页 AI + 底部统一发送栏 |
| **适合** | 边查资料边梳理结构、摘录成文，再让 AI 解读 | Agent 直接读写工作区，边查边写、随时执行任务 | 同一问题群发多个模型，横向比较后汇总结论 |

### 跨面板划词伴读

在网页面板或网页 AI 面板中选中任意文字，右键即可直接向指定 AI / Agent 面板**注入提问**，或一键**标注**、**摘录为文档**落盘到文件工作区。

<a id="workbench"></a>
## 📂 文档工作台：围绕产物专注创作

「文档工作台」提供以本地工作区与交付产物为核心的三栏专注布局，适合深度文档创作、知识沉淀与精细审阅。任选本地文件夹作为工作区，文档以标准 Markdown / Office 等本地格式存储，YAML Frontmatter 无损保留，与 Obsidian 库完全兼容。

<p align="center">
  <img src="docs/readme/workbench.png" alt="MultiDeck 文档工作台：左侧文件树带 Git 状态，中间 HTML 文档可视化编辑，右侧本地 Agent 助手" width="100%" />
</p>

*左侧为工作区文件树（带 Git 状态标记），中间正在可视化编辑一篇 HTML 调研报告，右侧本地 Agent 已就绪，可直接在库内读写文件。*

### 写作、编辑与管理集中在一处

- **富文本与源码双模式**：基于 BlockNote（TipTap 3）的所见即所得 Markdown 编辑，即时语法转换、自动保存，可随时切到源码；`.html` 文档支持渲染、可视化编辑与源码三种模式。
- **Office 编辑与多格式预览**：Word（`.docx`）与 Excel（`.xlsx`）支持原生字节保留编辑（基于 GenOffice 引擎），PDF 带可选中文本层与缩放，PPT / CSV 均可内嵌预览，代码文件高亮展示，不支持的类型一键用系统应用打开。
- **文件树完整管理**：新建、重命名、多选、拖拽移动、复制粘贴与回收站；工作区接入 Git 时，文件树直接显示改动状态，并可查看提交历史图。
- **会话资料落库**：划词「标注」「摘录为文档」直接把内容写进工作区，整段会话随之自动保存为带 Frontmatter 来源信息的 Markdown 文档；笔记可绑定思维导图，持续编辑演进。

### 两种 AI 协同方式

- **本地 Agent 助手（主导执行）**：在侧边栏直接读写工作区文件、执行脚本任务，支持多供应商模型切换与权限控制；支持 Markdown **内嵌 Diff 审阅**（直接在文档中逐块批准或拒绝修改），并配有随包技能，可生成 DOCX / XLSX / PPTX 等真实产物。
- **AI 网页侧边栏（外脑辅助）**：复用已登录的平台会话，划词即可提问、解释、润色；文件树节点与预览中的文件可一键发给 AI，AI 回复可插入当前笔记或另存为新文档，AI 网页内生成的图片等产物自动保存进工作区。

<a id="quick-window"></a>
## ⚡ 快捷窗口：随时唤起的 AI 阅读与追问入口

日常使用 AI，常常从一个小问题或一段正在阅读的文字开始。快捷窗口本质上是一个全局可唤起的轻量 Panel，支持置顶、切换平台和展开侧边栏，让阅读与追问并排进行。

<p align="center">
  <img src="docs/readme/quick-window.png" alt="MultiDeck 快捷窗口：左侧阅读 ChatGPT 回答，选中文字后右键可标注或在右侧 DeepSeek 侧边栏提问" width="100%" />
</p>

*左侧保留 ChatGPT 原对话，右侧打开 DeepSeek。选中文字后，右键菜单可将它「标注」「摘录为文档」或带入「在侧边栏中提问」；截图展示的是追问前的阅读与选区操作。*

### 阅读时，随手向另一个 AI 追问

1. 在快捷窗口中阅读当前 AI 的回答，展开侧边栏并选择用于追问的平台。
2. 选中需要解释、核对或进一步展开的文字，右键选择 **在侧边栏中提问**。
3. 选区会填入侧边栏当前平台的输入框，你可以补充要求后手动发送。
4. 继续保留左侧原文，对照右侧的新回答；重要段落可右键 **标注** 或 **摘录为文档**，收进工作区（若当前对话已有思维导图，还可直接 **加入当前导图**）。

侧边栏可自由拖拽调整宽度，也可随时收起；快捷窗口在未置顶固定时点击窗口外部即可自动收起。

### 从桌面选区进入 AI 对话

- **全局唤起**：默认按 `Ctrl+Shift+Space` 打开或隐藏快捷窗口；macOS 对应 `Cmd+Shift+Space`。可置顶使用，也可从窗口顶部进入主界面。
- **划词工具条**：在支持读取选区的应用中选中文字，通过「问问」「搜索」「总结」「翻译」「复制」处理；可在设置或托盘菜单中开关。
- **自定义快捷动作**：可为总结、润色、翻译、纯文本入框和搜索分别配置快捷键；除唤起快捷键外，这些动作默认未绑定。
- **快速切换 AI**：在窗口顶部切换平台，切换时尝试携带尚未发送的输入文本。

外部应用选区的读取取决于操作系统、应用支持和权限；Windows 是当前主要验证平台，macOS 的划词工具条需要辅助功能权限。

<a id="notes-mindmap"></a>
## 📝 笔记与思维导图：把思考沉淀进工作区

长对话与资料阅读中真正有价值的内容，往往是几段关键解释或一组相互关联的观点。MultiDeck 将标注、摘录、会话快照与思维导图统一保存为本地标准文件，不再锁死在应用内部。

### 划词标注、摘录与会话落库

阅读 AI 回答或内置网页内容时选中文字，右键菜单提供两种动作：

- **标注**：在原文上留下高亮和评论。高亮同时出现在原对话网页与对应的会话文档中，正文改写后仍能重新定位；在文档工作台打开文档时，标注以页边批注形式并排展示，可跳回侧边栏的原会话，也可以把批注导出为脚注式 Markdown。
- **摘录为文档**：把选中的内容带走，变成一篇可独立编辑的 Markdown 文档，不再依赖原文。

创建标注或摘录时，整段会话会自动保存为带 Frontmatter 来源信息的 Markdown 文档：工作区内捕捉进当前工作区，工作区外捕捉进默认会话库（文档目录下的 `MultiDeck Vault`）。所有内容最终都是本地文件，可直接用 Obsidian、VS Code 等外部工具继续编辑。

本地快照保存的是采集时可读取的对话内容；网页尚未加载的旧消息、图片等非文本内容可能无法完整保留。

### 思维导图：从对话或文档生成，落为工作区文件

阅读对话时在快捷窗口打开思维导图侧边栏，或在文档工作台中基于当前打开的 Markdown、代码等文档直接生成。工作区导图以 `.mindmap.md` 文件保存在工作区 `mindmaps/` 目录，绑定关系随文件夹搬迁自动保持，也可以直接用 XMind、幕布等外部软件打开编辑。

1. **一键提炼导图**：选择用于生成的 AI 平台，可补充「重点整理核心论点」「保留不同方案的分歧」等要求，点击 **生成导图** 即可将当前对话或文档提炼为结构化思维导图。
2. **自然语言持续修改**：对生成的导图不满意或有新想法时，直接在底部输入框提出修改要求（无论是局部增删分支，还是整张导图重构），预览变化后一键应用或随时撤回；阅读对话或文档时选中文字右键 **加入当前导图**，可把新内容并入。
3. **画布深度编辑与大纲同步**：支持在画布上双击编辑文字、设置节点**加粗**与==高亮==、鼠标框选批量操作、拖拽分支调整层级与顺序；也可随时切换到 Markdown 大纲编辑器实时同步修改，同一文档可管理多张导图。
4. **高清导出**：按需导出为高清 PNG 图片、矢量 SVG 或 Markdown 大纲。

也可以 **新建空白导图** 自行梳理观点；如需使用在线幕布，可在导图顶部「更多」菜单中一键切换。

<a id="capabilities"></a>
## 🧩 平台与其他能力

### 支持的 AI 网页平台

内置 13 个平台：ChatGPT、Claude、Gemini、Grok、Perplexity、DeepSeek、千问、Kimi、豆包、元宝、智谱清言、文心一言、Arena。

各平台保留自己的原生网页能力和账户权限，登录状态可跨应用内窗口复用。MultiDeck 提供统一布局、输入、发送和内容整理；平台会员、网络连通性与网页改版会影响实际可用性。

你可以在 **设置 → 模型排序** 中通过拖拽自由调整各平台在下拉列表中的显示顺序，把最常用的 AI 放在最顺手的位置；每个网页窗口均支持独立的 **页面内查找（`Ctrl+F` / `Cmd+F`）** 与统一的毛玻璃右键菜单，方便在长回答中快速检索、摘录和追问。

这些已登录的平台会话也可以通过附带的 `multideck` 命令行工具被本地与外部 Agent 调用，见下文 [CLI](#cli)。

### 文件上传、对话历史与数据备份

- 支持拖拽或粘贴文件到 AI 面板或统一输入区域，并尝试同步到当前显示的模型窗口。
- 可处理图片、PDF、TXT、DOCX、Markdown、CSV、XLSX 与代码文件；实际可上传的格式和数量以各平台限制为准。
- 对话历史和总结记录采用按会话独立存储，积累上千条长对话依然流畅加载，方便随时恢复之前的任务和平台会话。
- 笔记、快照与导图全部保存在本地；设置面板支持**一键导出与导入完整本地数据**（涵盖对话历史、总结记录、笔记、思维导图与个性化配置），方便日常备份与换机迁移。使用网页 AI 总结或导图生成时，相关内容会发送到你选择的网页平台。

### Deep Research 与 AI 生图

工具栏提供统一入口，按当前平台的选择器配置尝试开启深度研究或 AI 生图模式；不同平台支持范围不同，未配置的平台会明确提示不支持。AI 生图结果还支持检测和批量下载流程。

<details>
<summary>任务分配模式与辩论模式（默认隐藏，可按需开启）</summary>

为聚焦「自由组合」与「文档工作台」的工作台体验，以下两个专项流程入口在默认配置中隐藏；如需使用，可在 **设置 → 界面与模式 → 主页模式入口** 中手动取消隐藏：

#### 任务分配模式

<p align="center">
  <img src="docs/readme/task-dispatch.jpg" alt="任务分配模式：总目标拆解并分发" width="100%" />
</p>

- 直接复用已登录的网页 AI 平台在后台拆解总目标（无需额外配置 API Key），子任务支持编辑、增删与切换指派窗口。
- 按窗口槽位分发并行执行，完成后可在总结页使用「成稿汇总」预设合成交付内容。

#### 辩论模式

<p align="center">
  <img src="docs/readme/debate.jpg" alt="辩论模式：正反方 AI 自动对抗" width="100%" />
</p>

- 两个 AI 窗口分别担任正方与反方，支持 1–10 轮自动对抗发言，推进立论、交锋与结辩。
- 自动引用上一轮观点并轮流发送，结束后可在总结页使用「辩论裁决」预设按轮次分析并给出裁决。

</details>

<a id="cli"></a>
## 🤖 CLI：让外部 Agent 调用网页 AI 能力

除了在面板里手动操作，MultiDeck 附带 `multideck` 命令行工具，把应用里已登录的 13 个网页平台会话开放给外部 Agent 与脚本：无需额外 API Key，一条命令即可调用网页 AI 的搜索、AI 生图或 Deep Research 能力，拿回完整 Markdown 回复或生成图片——适合让 Claude Code、Codex 等编码助手把深度调研、多模型交叉评审与网页检索交给任意网页 AI。

```bash
# 问一个平台，等待并拿回回复
multideck task submit --platform gemini --query "评审这个接口设计" --wait 600

# 开启 Deep Research 进行深度调研
multideck task submit --platform gemini --research --query "调研 Electron 进程间通信优化方案" --wait 600

# 让平台生成图片并保存到本地（回复与图片落盘到 ./.multideck/）
multideck task submit --platform gemini --gen-image --query "生成一只窗边晒太阳的橘猫"

# 探测各平台支持的能力：深度研究 / 生图 / 追问
multideck platforms
```

任务提交即返回 ID，同平台自动排队、跨平台并行；支持深度研究开关、图片附件、会话内追问、长轮询与随时取消。Windows 安装器提供「加入 PATH」选项，设置面板可查看状态并一键补挂；外部专用的 `multideck-cli` Skill 随包分发，Agent 安装后即可直接调用。

<a id="download"></a>
## 🚀 下载与首次使用

### 下载

- **Windows**：前往 [GitHub Releases](https://github.com/max-doo/MultiChat-desk/releases) 下载安装版或便携版。
- **macOS**：同一 Release 页提供 dmg 安装包——文件名含 `arm64` 的适用于 Apple 芯片（M 系列），无后缀的适用于 Intel 芯片。安装包未做 Apple 签名与公证，首次打开请右键 → 打开（详见包内 `FIRST_OPEN_ON_MACOS.md`）。
- **Linux**：仓库提供 `pnpm run build:linux` 构建脚本，暂无正式发布物。
- **产品介绍**：访问 [产品落地页](https://multichat.top)。

本文按当前仓库源码介绍功能；下载的发布包可能尚未包含最新源码改动，请结合 [变更日志](CHANGELOG.md) 和对应 Release 说明查看。

### 首次启动

1. 安装或更新后首次打开会弹出功能引导，帮助快速了解「自由组合」「文档工作台」以及 `multideck` CLI Skill 的安装方式；在常用网页 AI 面板中分别完成登录即可开始使用（若使用本地 Agent，可在设置中配置模型供应商）。
2. 在 **「自由组合」** 中按习惯拼装面板或选择布局预设（如「左右双栏」「左一右二」「四宫格」），体验编程联调、边看网页边伴读、多模型评审等自定义工作流。
3. 需要围绕工作区文档与交付产物进行深度创作时，切换到 **「文档工作台」** 模式。
4. 按 `Ctrl+Shift+Space`（macOS 为 `Cmd+Shift+Space`）试用 **快捷窗口**，体验随时提问、侧边追问与划词标注/摘录。
5. 想让外部 Coding Agent 通过命令行调用网页 AI 的搜索、生图或 Deep Research 能力时，在引导弹窗或设置面板一键复制 `multideck-cli` 安装命令（或确认 `multideck` 已加入 PATH），运行 `multideck task submit --platform <id> --query "..."` 即可。

<a id="developer"></a>
## 🛠️ 开发与构建

### 技术栈

- Electron 42、React 18、TypeScript、Zustand
- Tailwind CSS、electron-vite、electron-builder
- 主进程负责窗口、Session、IPC、持久化、Agent 与自动化服务；渲染进程负责界面、状态和 Webview 交互；preload 只暴露安全桥接。

### 环境要求

- Node.js 20.x 或更高版本
- pnpm 10.x 或更高版本
- 网络连接；部分 AI 平台可能需要代理
- Windows 与 macOS 是当前开发和发布验证平台；Linux 仅提供构建脚本，未做发布验证

项目只使用 pnpm，不使用 npm、yarn 或其他包管理器。

### 安装与开发

```bash
git clone https://github.com/max-doo/MultiChat-desk.git
cd MultiChat-desk
pnpm install
pnpm run dev
```

### 检查与构建

```bash
# 静态检查
pnpm run lint

# 构建 main / preload / renderer / CLI
pnpm run build

# Windows 安装版与便携版
pnpm run build:win:nsis
pnpm run build:win:portable
pnpm run build:win:all

# 在对应操作系统上构建
pnpm run build:mac
pnpm run build:linux
```

构建产物位于 `out/` 或 `dist/`。这两个目录是生成目录，不要手工修改。

### 项目结构

```text
src/
├── main/       # Electron 主进程：窗口、Session、IPC、持久化与自动化服务
├── preload/    # 安全桥接与 IPC 类型契约
├── renderer/   # React 页面、状态、组件与 Webview 交互
├── shared/     # 主进程与渲染进程共享的选择器和工具
└── cli/        # CLI 与 daemon 相关入口
docs/           # 用户、构建、配置和设计文档
assets/         # 应用资源
```

第三方 AI 平台的 DOM 选择器集中维护在 [`src/shared/config/selectors.ts`](src/shared/config/selectors.ts)，注入脚本集中在 `src/shared/utils/` 与 `src/renderer/src/utils/`。调整平台自动化前，建议先阅读 [选择器维护方法论](docs/selectors/选择器维护方法论.md)。

<a id="faq"></a>
## ❓ 常见问题

### 为什么某个平台显示空白或无法发送？

先检查网络、代理和平台登录状态，再尝试刷新该窗口。第三方平台频繁改版时，也可能需要更新选择器；开发态可使用诊断页面定位输入框、发送按钮和回复容器。

### 为什么总结按钮不可用？

先确认当前面板或对话中已有可读取的回答，并在总结页选择参与分析的内容和可用的平台。提示词填入后，还需在平台网页内手动发送。

### 普通使用需要 API Key 吗？

网页 AI 对话、快捷窗口、笔记、网页总结、导图生成以及按需开启的任务分配拆解均直接使用平台网页账户，无需 API Key。**仅「本地 Agent 助手」需要配置对应的模型供应商 API Key**，其费用由对应供应商决定。

### 登录信息和历史记录保存在哪里？

数据默认由 Electron 应用在本地持久化。安装版和便携版的存储位置不同，具体可参考 [用户使用指南](docs/USER_GUIDE.md) 和 [便携版构建指南](docs/PORTABLE_BUILD_GUIDE.md)。不要把包含 Cookie、API Key、历史内容的配置文件提交到 Git。

### 如何重置开发态配置？

```bash
pnpm run clean:store
```

该命令清理应用及开发态目录下的 `config.json` / `config-dev.json`；执行前请确认不需要保留其中的设置、历史记录和 API 配置。

### 修改平台选择器后如何验证？

先运行 `pnpm run lint` 和 `pnpm run build`，再用 `pnpm run dev` 在真实桌面窗口中登录并触发对应平台的发送、收集、总结或上传流程。静态检查不能替代 Webview、焦点、鼠标和平台网页的实际验收。

<a id="links"></a>
## 🔗 项目链接

- [GitHub 仓库](https://github.com/max-doo/MultiChat-desk)
- [Releases 下载](https://github.com/max-doo/MultiChat-desk/releases)
- [Issues](https://github.com/max-doo/MultiChat-desk/issues)
- [Discussions](https://github.com/max-doo/MultiChat-desk/discussions)
- [产品落地页项目](https://github.com/max-doo/MultiChat-LP)

## 📄 许可证

本项目采用 [Apache License 2.0](LICENSE) 开源。欢迎提交 Issue、完善平台选择器、改进文档或贡献代码。提交前请确保没有包含 API Key、Cookie、Token、私有密钥或真实用户数据。
