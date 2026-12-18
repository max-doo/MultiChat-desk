

## 2026-12-18

### 19:05 | Codex

- done: 重新构建 Windows NSIS 安装包并覆盖 dist/MultiDeck.Setup.1.3.9.exe，旧包备份为 .baseline.exe
- context: lint、node/web 定向 tsc、themeTokens 单测与 pnpm run build:win:nsis 均通过；新包 148,547,538 字节，SHA256 F0C937DE7752A0D28FC6B35B95F9D08521A0155B3E7D8F07D157E4C541C0913F，与 latest.yml 的 size/sha512 一致，NotSigned
- unresolved: 新包仅完成构建校验，尚未执行安装与运行验收

### 19:02 | Codex

- done: 按主题拆分提交本轮改动：警告前景与浅底拆分 token、模型图像输入能力标记与拦截、Muse 网页 AI 平台接入、终端 OpenCode 启动器
- added:
  - `src/renderer/src/components/workbench/agent/AgentModelCapabilities.tsx`
  - `src/renderer/src/components/workbench/agent/agentModelCapabilityUtils.ts`
  - `src/renderer/src/assets/agents/opencode.svg`
  - `src/renderer/src/assets/logos/muse.png`
  - `docs/prototypes/agent-model-capability.html`
- modified:
  - `src/renderer/src/styles/themeTokens.css`
  - `src/renderer/src/styles/themeTokens.test.ts`
  - `tailwind.config.js`
  - `DESIGN.md`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/agent/AgentModelCapabilities.tsx`
  - `src/renderer/src/components/workbench/agent/agentModelCapabilityUtils.ts`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentModelPicker.tsx`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/shared/config/selectors.ts`
  - `src/shared/utils/conversationUrl.ts`
  - `src/shared/utils/webviewScripts.ts`
  - `src/renderer/src/store/appStore.ts`
  - `src/main/services/webAiTools.ts`
  - `src/renderer/src/components/pane-surfaces/terminal/TerminalPaneContent.tsx`
  - `src/renderer/src/assets/agents/index.ts`
  - `docs/DOCS_INDEX.md`
- lesson(promoted): AgentProviderSettings.tsx 同时含模型能力与警告色改动，按文件暂存会把无关改动带进提交；跨主题的共享文件要按 hunk 拆或整体归入主改动那一组

### 18:33 | Codex

- done: 把浅色警告色从棕色 #92400E 改为琥珀 #AE5009，并把警告浅底拆成独立的 warning-tint token（amber-500 低透明度），避免前景为兼做底色被压成棕色
- decision: 警告前景与浅底必须分开取值：同一个 token 兼做文字与底色时，测试要求文字叠自身透明度底仍达 4.5:1，前景只能被压成棕色；拆出 warning-tint 后前景可提到真琥珀
- modified:
  - `src/renderer/src/styles/themeTokens.css`
  - `tailwind.config.js`
  - `src/renderer/src/styles/themeTokens.test.ts`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/annotations/annotations.css`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjection.css`
  - `src/renderer/src/components/workbench/docx-edit/WorkbenchDocxDocument.tsx`
  - `src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx`
  - `DESIGN.md`
- lesson(promoted): 把状态色同时当文字色和底色来源，会把文字可读性约束反向施加到色相上；拆分 tint token 比调单一色值更有效

### 18:30 | Codex

- done: 收敛 Agent 模型能力标记：移除图像输出/图像模型图标与相关目录元数据，仅保留灰色、无底色、无箭头的图像输入图标；模型选择器去掉选中勾选，供应商设置页与高保真原型同步。
- context: 本机 Magpie /v1/models 只返回对话/Agent 模型，图像生成模型位于独立 Images 链路；完整构建与原型截图已复核。
- decision: Agent 主模型只标记是否能读取图片；图像生成继续由独立 image_gen 工具承担，不作为可选 Agent 主模型。
- modified:
  - `src/renderer/src/components/workbench/agent/AgentModelCapabilities.tsx`
  - `src/renderer/src/components/workbench/agent/agentModelCapabilityUtils.ts`
  - `src/renderer/src/components/workbench/agent/AgentModelPicker.tsx`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
  - `docs/prototypes/agent-model-capability.html`
  - `docs/DOCS_INDEX.md`

### 18:15 | Codex

- done: 在网页 AI 面板接入 Muse 的消息注入与统一发送、最新回复采集、旁聊追问和图片下载，默认列表紧跟 Grok
- context: 侧边浏览器已登录实测普通文本、原会话继续发送、生成图片并触发原生下载，也重载验证了 /thread/new。隔离 MultiDeck 实例使用实测 DOM 结构的本地测试页验证多行草稿、统一发送、生成中进度过滤、一字回复、Markdown、原会话地址、PNG 原生落盘、旧轮图片隔离和新对话重置。验证了默认顺序及旧配置插入顺序。
- decision: 用空白旁聊作为新对话入口。按最新用户消息划定回复与图片范围。合并缺失的默认平台选择器以保留已保存的自定义设置。升级时首次插入 Muse 到 Grok 后面，保留其他平台的相对顺序。
- added:
  - `src/renderer/src/assets/logos/muse.png`
- modified:
  - `src/renderer/src/store/appStore.ts`
  - `src/shared/config/selectors.ts`
  - `src/shared/utils/conversationUrl.ts`
  - `src/shared/utils/webviewScripts.ts`
  - `src/main/services/webAiTools.ts`
- unresolved: 真实账户登录态已在侧边浏览器验证，隔离 Electron 实例尚未登录真实 Muse 账户，已登录 Webview 的端到端链路待产品内复验。

### 17:57 | Codex

- done: 为 Agent 模型目录与选择器接入图像输入、图像输出和仅文本能力图标，并完成纯文本模型贴图时的保留附件、禁用发送、提示卡片与一键筛选换模型交互
- context: pnpm run lint、node/web 定向 tsc 与 pnpm run build 均通过；隔离开发实例通过 CDP 验证模型选择器与供应商设置能力图标、能力搜索、纯文本模型粘贴图片拦截、换到视觉模型后自动恢复，以及历史图片的非阻塞提示；未向真实模型供应商发送请求
- decision: 图像输出只采用显式目录声明，缺失保持未知；待发送图片被纯文本模型拦截时保留附件并引导换模型，上下文已有图片只提示影响而不阻止继续文本对话
- added:
  - `src/renderer/src/components/workbench/agent/AgentModelCapabilities.tsx`
  - `src/renderer/src/components/workbench/agent/agentModelCapabilityUtils.ts`
- modified:
  - `src/shared/types/agentRuntime.ts`
  - `src/main/services/customGatewayProvider.ts`
  - `src/main/services/modelCatalogEnricher.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentModelPicker.tsx`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`

### 17:41 | Codex

- done: 将不支持图像输入的单行提示改为带背景和描边的卡片
- modified:
  - `docs/prototypes/agent-model-capability.html`

### 17:12 | Codex

- done: 将模型能力原型改为纯图标表达，并简化不支持图像输入时的提示
- modified:
  - `docs/prototypes/agent-model-capability.html`
  - `docs/DOCS_INDEX.md`

### 17:05 | Codex

- done: 为 Agent 模型能力与图片输入制作高保真交互原型：模型选择器/供应商设置的能力徽标、纯文本模型贴图后的暂存与拦截发送、切换视觉模型后的自动恢复
- decision: 原型采用“保留附件 + 禁用发送 + 就地提示 + 一键换模型”的软拦截方案，不丢用户粘贴内容
- added:
  - `docs/prototypes/agent-model-capability.html`
- modified:
  - `docs/DOCS_INDEX.md`
- lesson: 高保真原型可直接复用 themeTokens.css 的明暗变量与真实组件文案；截图验证用 Chrome headless 配合 hash 预设状态

### 16:55 | Codex

- done: 在终端的一键启动 Agent 选项中新增 OpenCode，复用通用命令探测链路并接入官方品牌图标
- context: 终端菜单自动以 opencode 探测安装状态并生成启动标签；lint、渲染侧类型检查与完整构建均通过，未做桌面界面点击验收
- decision: 沿用 AGENT_LAUNCHERS 与 AgentBrandIcon 现有扩展点，不改主进程和 IPC
- added:
  - `src/renderer/src/assets/agents/opencode.svg`
- modified:
  - `src/renderer/src/components/pane-surfaces/terminal/TerminalPaneContent.tsx`
  - `src/renderer/src/assets/agents/index.ts`

### 16:36 | Codex

- done: 提交 Agent 会话资产治理代码及其记忆记录，并基于 HEAD 重建 Windows NSIS 安装包
- context: 本地提交 0c92fce4（会话资产与图片引用）和 57c9862c（记忆日志）；lint 与 tsconfig.node 定向类型检查通过；pnpm run build:win:nsis 退出码 0。产物 dist/MultiDeck.Setup.1.3.9.exe，148547537 字节，SHA256 01ef8121b81510e17c0a2491ed687c1dec651677222a9e841a852ade425276ea，Authenticode NotSigned；latest.yml 的 sha512/size 与产物一致。仅本地提交，未推送、未上传、未安装运行。
- added:
  - `patches/@earendil-works__pi-coding-agent@1.6.0.patch`
  - `src/main/services/AgentSessionAssets.ts`
- modified:
  - `package.json`
  - `pnpm-lock.yaml`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/main/services/browserUse/index.ts`
  - `src/main/services/webFetchTool.ts`
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`

### 16:23 | Codex

- done: 补充验证图片外置对真实存量会话的兼容性。解析开发版与安装版全部 104 个 Legacy JSONL 副本，并在 Windows 隔离实例抽取 5 个真实会话完成恢复、比对历史图字节、使用本机测试模型续聊以及落盘新回复。
- context: 5 个样本覆盖开发版纯文本、用户图片、工具图片，以及安装版纯文本、工具图片。所有测试均使用隔离副本和 localhost 测试模型，原会话保持原路径与内容。
- modified:
  - `scratch/agent-assets-desktop/image-probe.mjs`

### 16:17 | Codex

- done: 完成 Agent 会话图片治理第二阶段。新会话及派生会话按内容保存一份图片，JSONL 写入附件引用，恢复时还原 pi 图片块，兼容旧版内嵌图片会话。
- context: 主进程 TypeScript、全仓 lint、生产构建、两阶段定向探针均通过。Windows 隔离实例实际发送图片、捕获 Chromium 截图并重启，验证新旧历史的渲染层图片数据和续聊请求；重复附件复用原文件。
- decision: 在当前 pi 1.6.0 的 JSONL 读写边界加可选编解码器。新浏览器截图在 pi 归一化后保存，模型与界面收到完整图片。已存在的会话沿用原格式。
- added:
  - `patches/@earendil-works__pi-coding-agent@1.6.0.patch`
- modified:
  - `package.json`
  - `pnpm-lock.yaml`
  - `src/main/services/AgentSessionAssets.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/main/services/browserUse/index.ts`
- lesson(promoted): 图片附件外置应发生在会话持久化边界，内存中保留 pi 图片块。截图应在模型尺寸归一化后只保存一次，恢复历史时必须在会话树和模型上下文构建前还原图片。

### 16:01 | Codex

- done: 落实 Agent 工具资产治理第一阶段，将浏览器截图和 Web Fetch 全文按会话落盘，记录结构化相对引用，并接入分支复制、会话删除和写入暂存清理。
- context: 主进程 TypeScript、全仓 lint、生产构建和定向夹具通过。Windows 隔离开发实例验证真实 Chromium JPEG、会话恢复、分支和删除。真实 Web Fetch 触发现有 SSRF 防护，因为本机 DNS 给公开域名返回保留地址。全文成功落盘和失败回退通过夹具验证。
- decision: 现有 pi 图片消息与旧会话格式继续兼容。分支只复制所选历史引用的附件并更新其本机路径。自动过期清理限于本功能创建且超过 24 小时的未提交暂存文件。
- added:
  - `src/main/services/AgentSessionAssets.ts`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/main/services/webFetchTool.ts`
- lesson(promoted): 会话附件的相对引用应以会话目录为根。派生会话只复制选中分支实际引用的附件，并同步重定向历史中的受托管绝对路径。临时写入放在备份范围以外，失败或过期时仅回收本机制生成的暂存文件。

### 13:00 | Codex

- done: 提交当前工作区修改：无限画布原型与实施计划、开发刷新快捷键、选区发送到 Agent、主题配色与浏览器工具栏视觉调整；并重建 Windows NSIS 安装包
- context: 用户要求先提交修改，随后重新打包安装包。提交前 lint、node/web 两侧 tsc 和主题契约测试通过；markdown 全量套件仅因本地缺少 scratch/markdown-inventory/corpus 夹具失败，与本次改动无关。
- decision: 按可独立回滚主题拆分为六个本地提交：docs(workbench)、fix(shortcut)、feat(workbench)、style(theme)、style(workbench)、chore(memory)。未切分支、未推送。
- added:
  - `.memory/sessions/2026-12-11.md`
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`
  - `TODO.md`
- lesson: 提交包含独立 HTML 原型时，先按原文件行尾分别归一化（V1 CRLF、V2 LF），再删除尾随空格和末尾空行，避免 git diff --check 将 CRLF 误判为整文件尾随空白。
- lesson: NSIS 构建完成后必须以新的 mtime、大小、hash 和 latest.yml 交叉确认；构建成功不等于安装或运行验收。

### 12:55 | Codex

- done: 统一文档工作台侧栏与浏览器地址栏视觉：移除编辑区/侧栏面板描边、深色模式设置卡片描边与浅色对齐、浏览器标签选中态对齐工具栏底色、地址栏加大上下内边距
- modified:
  - `src/renderer/src/pages/WorkbenchPage.tsx`
  - `src/renderer/src/styles/themeTokens.css`
  - `src/renderer/src/components/pane-surfaces/web/WebTabStrip.tsx`
  - `src/renderer/src/components/pane-surfaces/web/BrowserAddressBar.tsx`
- lesson(promoted): glass-panel 的描边是白色高光：浅色下叠在白底上色差仅 2.4 几乎不可见，深色 rgba(214,228,255,0.08) 却有 17.5，所以明暗观感不一致要调 token 而不是给组件补 dark: 分支

### 12:49 | Codex

- done: 拆分开发宿主刷新与浏览器页面刷新：移除全局 Ctrl+R/F5 重载，改为仅开发模式注册 Ctrl+Alt+R 重载主窗口并补齐文档
- context: 用户反馈开发模式 Ctrl+R 不再刷新应用；浏览器面板快捷键链在 12ed4831 后将 Ctrl+R 作为页面刷新，继续使用全局 Ctrl+R 会导致语义冲突
- decision: 采用用户标注的 Ctrl+Alt+R 作为开发专用主窗口刷新键；生产构建不注册，仅主窗口聚焦时生效；Ctrl+R 保留给浏览器页面刷新
- modified:
  - `src/main/shortcutManager.ts`
  - `docs/BUILD_GUIDE.md`
- lesson: 开发快捷键与浏览器保留键重叠时需按目标分层拆分，宿主 renderer 刷新应使用独立组合键而不是复用 Ctrl+R/F5
- lesson: 全局快捷键必须检查 register 返回值并在失败时输出明确日志，否则并行实例或系统占用会静默失效

### 12:48 | Codex

- done: 补充自由工作台 Markdown 块菜单的 Agent 专属目标过滤，并完成最终 lint、渲染端类型检查和生产构建验证
- context: pnpm run lint、npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false、pnpm run build 均通过；未进行桌面运行时交互验收
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `.memory/KNOWLEDGE.md`

### 12:48 | Codex

- done: 还原 Worker 类型徽章（worker/general）在浅色模式下的重构前文字色：text-info 改为 text-info-action
- context: 重构前为 bg-blue-50 text-blue-700，重构后变成 bg-info/10 text-info（#1e40af），浅色偏深蓝
- decision: 复用现有 info-action token，其明暗取值 #1d4ed8 / #93c5fd 与重构前 blue-700 / blue-300 逐位一致，无需新增 token
- modified:
  - `src/renderer/src/components/workbench/agent/workerShared.tsx`
- unresolved: 未做 pnpm run dev 桌面视觉验收

### 12:47 | Codex

- done: 按最新反馈保留浏览器标签栏背景不变，仅将地址/工具栏深色背景提亮一档：新增 browser-toolbar 表面 token 并接入 BrowserAddressBar，同步主题契约测试与设计文档
- context: 深色地址栏原为 22 24 30，提亮到 29 33 42；浅色及纸白/护眼阅读画布沿用原表面色，深色阅读画布同步提亮；WebTabStrip 最终无实际 diff
- modified:
  - `tailwind.config.js`
  - `DESIGN.md`
  - `src/renderer/src/components/pane-surfaces/web/BrowserAddressBar.tsx`
  - `src/renderer/src/styles/themeTokens.css`
  - `src/renderer/src/styles/themeTokens.test.ts`

### 12:45 | Codex

- done: 还原 Agent 面板图标在浅色模式下的重构前色值：新增 icon-success/danger/error/mindmap/drawio 语义 token，修正 20 处图标取色
- context: 根因是 bb64a6fa 把图标从具体色阶换成 warning/success/danger 语义 token，而这些 token 浅色取值按文字对比度取深色；状态文字与徽章保持不变
- decision: 琥珀与蓝直接复用 accent-amber / accent-amber-emphasis / accent-blue（浅色值已等于重构前），只新增 5 个 icon-* token；图标色阶与状态文字色分离
- modified:
  - `src/renderer/src/styles/themeTokens.css`
  - `tailwind.config.js`
  - `DESIGN.md`
  - `src/renderer/src/styles/themeTokens.test.ts`
  - `src/renderer/src/components/workbench/WorkbenchFileChip.tsx`
  - `src/renderer/src/components/workbench/agent/ToolGroup.tsx`
  - `src/renderer/src/components/workbench/agent/workerShared.tsx`
  - `src/renderer/src/components/workbench/agent/ChangedFilesCard.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentHistoryMenu.tsx`
  - `src/renderer/src/components/workbench/agent/BackgroundApprovalBanner.tsx`
  - `src/renderer/src/components/workbench/agent/AgentTranscript.tsx`
  - `src/renderer/src/components/workbench/agent/MarkdownRenderer.tsx`
- lesson: 审计图标颜色漂移时不能只匹配颜色类与 <AppIcon> 同行的位置：颜色可能写在父级包裹元素上，Agent 面板还会复用 WorkbenchFileChip/FileTypeIcon 等共享组件，必须向上追溯父级并纳入共享组件
- unresolved: 未做 pnpm run dev 桌面视觉验收；改动只保证浅色取值回到重构前，暗色取值未变

### 12:26 | Codex

- done: 修复浅色模式下关闭渐变后应用背景变成更深的蓝色：改用与渐变中段匹配的平涂底色
- context: 渐变关闭时 --app-bg 直接取渐变最末端的 #ebf4ff（最暗、最饱和的蓝），导致背景突然加深；亮暗两个主题各新增 --app-bg-flat 承接关闭态底色
- modified:
  - `src/renderer/src/styles/themeTokens.css`
- lesson(promoted): 渐变与平涂底色应成对定义（--app-bg / --app-bg-flat），不要在关闭态复用渐变端点色

### 12:21 | Codex

- done: 为所有工作台文字选区右键菜单增加“发送到Agent”，支持常规工作台副侧边栏 Agent 路由和自由工作台 Agent 面板创建/复用，追加草稿并聚焦但不自动发送
- context: 用户确认按方案实施；保留工作区已有未提交改动
- decision: 常规工作台复用 routeKbPanel(agent)；自由工作台优先当前聚焦 Agent，其次首个 Agent，无 Agent 时优先空槽位创建，否则新增 Agent，满载不替换面板
- added:
  - `src/renderer/src/components/workbench/agentSelection.ts`
- modified:
  - `src/renderer/src/components/CustomContextMenu.tsx`
  - `src/renderer/src/components/free-workbench/companion/freeCompanionHost.ts`
  - `src/renderer/src/components/workbench/WorkbenchPdfViewer.tsx`
  - `src/renderer/src/components/workbench/WorkbenchSelectionMenu.tsx`
  - `src/renderer/src/components/workbench/agentSelection.ts`
  - `src/renderer/src/components/workbench/docx-edit/genoffice/GenOfficeEditorShell.tsx`
  - `src/renderer/src/components/workbench/epub/WorkbenchEpubDocument.tsx`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/consumers/SelectionMenuBridge.tsx`
  - `src/renderer/src/components/workbench/shared/CompanionMenu.tsx`
  - `src/renderer/src/components/workbench/shared/companion.ts`
  - `src/renderer/src/components/workbench/useWorkbenchSelectionAi.tsx`
- lesson(promoted): 右键选区动作需在统一菜单、伴读菜单、GenOffice 原生菜单和 Webview 菜单四条入口同步接线；Agent 发送只写对应实例草稿并通过面板路由/创建后重试聚焦

### 11:58 | Codex

- done: 统一 Agent 模型选择器思考强度滑块的深浅主题样式
- context: 将轨道、渐变、圆点和滑块帽颜色抽为跨主题共享变量；组件仍使用主题 token 控制面板与文字
- modified:
  - `src/renderer/src/components/workbench/agent/AgentModelPicker.tsx`
  - `src/renderer/src/styles/themeTokens.css`
- lesson: 固定强度色阶控件的装饰色应在明暗主题间复用同一套 token，避免主题语义色改变控件视觉

### 10:48 | Codex

- done: 重打 Windows NSIS 安装包（1.3.9，含 12-17 之后的 EPUB/暗黑主题/Skill 图标改动）
- context: 用户请求打包最新安装包；HEAD=3a676ef4；工作区仅有 docs 与 SESSION_LOG/TODO 未提交改动
- lesson: build:win:nsis 会同时覆盖 dist/win-unpacked 与 dist/MultiDeck.Setup.<version>.exe，产物约 139MB，NotSigned

## 2026-12-17

### 21:18 | Codex

- done: 按第二版原型编写无限画布开发实施计划，明确逐节点操作、代码复用、文件兼容、AI 四条路径与七阶段验收。检查本地链接、示例 JSON 引用和人日合计。
- decision: 优先验证现有 DOM 和 SVG 画布代码的移植，使用 .canvas 与 MultiDeck 扩展，保留独立导图，AI 仅按用户显式选择的材料运行。
- added:
  - `docs/workbench/infinite-canvas-implementation-plan.md`
- modified:
  - `docs/DOCS_INDEX.md`

### 21:04 | Codex

- done: 完成无限画布 V2 独立 HTML 原型，移植 infinite-canvas 视口，新增节点内双通道模拟、拖线创建、生成版本及输入更新提示；无头 Chromium 验证停止重试、导图生图、连线与 JSON 往返
- decision: 保留 V1。V2 内嵌仓库已有 React 18 及许可声明，生成过程完全离线，不接真实模型和业务数据。
- added:
  - `docs/prototypes/infinite-canvas-v2.html`
- modified:
  - `docs/DOCS_INDEX.md`

### 20:30 | Codex

- done: 制作文档工作台无限画布离线交互原型，串联文件引用、AI 观点与导图，支持查看和导入导出 .canvas JSON，已通过无头 Chromium 交互与往返验证
- decision: 基础结构采用 JSON Canvas 1.0，独立文件用工作区相对路径引用，multideck 字段保留生成记录，可另存不带扩展的副本。原型仅模拟 AI，不接入应用。
- added:
  - `docs/prototypes/infinite-canvas.html`
- modified:
  - `docs/DOCS_INDEX.md`

### 20:03 | Codex

- done: 按独立主题本地提交当前修改：补齐多 AI 审查的上下文约束，并为内置 Skill 配置专属图标；未推送
- context: 提交前 lint 与渲染端 tsc --noEmit 通过；桌面手动视觉验证仍未执行
- decision: Skill 审查提示词与渲染层图标映射分别提交，SESSION_LOG 独立收尾并保留现有未验证项
- modified:
  - `SESSION_LOG.md`

### 20:01 | Codex

- done: multi-ai-review skill 补齐外部 AI 无工作区访问的约束：材料须自带项目背景与相关代码上下文，不可用路径清单代替；提示词要求材料未覆盖处标存疑；合成前须回工作区核验再采纳或驳回
- modified:
  - `build/skills/internal/multi-ai-review/SKILL.md`

### 19:59 | Codex

- done: 调整内置 skill 图标：docx 改为带 W 的 Word 文档图标，html-report 改为报纸图标
- context: 用户反馈原 docx 文档图标和 html-report 地球图标不贴合功能
- decision: 在 AppIcon 新增单色描边 WordIcon，复用 lucide Newspaper 作为 html-report 图标
- modified:
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/components/workbench/agent/skillIcons.ts`
- unresolved: dev 桌面实际渲染观感未验证（14px 下 W 字形清晰度）

### 19:57 | Codex

- done: 给内置 skill 配置专属图标：/ 菜单与输入框 chip 按 bundled skill 名称映射语义图标，非内置 skill 仍用闪电图标
- context: 用户希望内置 skill 与项目/用户 skill 在图标上有区分，8 个内置 skill 各有专属图标
- decision: 仅在渲染层按 source==='bundled' 且名称查表解析图标，未改主进程 skill 数据契约
- added:
  - `src/renderer/src/components/workbench/agent/skillIcons.ts`
- modified:
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposerEditor.tsx`
- unresolved: dev 桌面手动验证未执行（/ 菜单与 chip 图标渲染）

### 19:55 | Codex

- done: 按可独立回滚主题将当前工作区拆分为七组本地提交，覆盖 Harness 提示词裁剪、iframe 滚动条、EPUB 编辑脏状态与导航布局、暗黑主题可读性与 Git gutter 配色；未推送。
- context: 提交前 git diff --check、pnpm run lint、node/web 两侧 tsc --noEmit 均通过；vitest markdown 全量 1413 项通过，26 项因 scratch/markdown-inventory/corpus 语料缺失失败，与本次改动无关；未启动桌面手动验收。
- decision: 按 SESSION_LOG 中的 9 条工作记录映射主题；iframeScrollbar 共享文件随滚动条主题提交，EPUB 编辑器主题样式移除与脏状态同步随 EPUB 脏状态修复提交；主题 token 拆为暗黑信息按钮与 Git gutter 两组；会话日志按 hunk 分入对应提交，创建时间记为 19:55。

### 19:50 | Codex

- done: 恢复浅色模式下工作台 Git 行内标记的重构前配色，暗色保持不变
- context: 用户反馈设计系统重构后浅色模式下 Git 修改标记由 #38bdf8 变为深蓝 #1e40af，视觉过重
- decision: 为工作台 Gutter 增/改/删色条与竖排标签新增 git-gutter 语义 token：浅色恢复重构前取值，暗色沿用原状态前景；源码编辑器、预览覆盖层与行号 Gutter 统一消费新 token
- modified:
  - `src/renderer/src/styles/themeTokens.css`
  - `src/renderer/src/styles/themeTokens.test.ts`
  - `src/renderer/src/assets/index.css`
  - `tailwind.config.js`
  - `DESIGN.md`

### 19:44 | Codex

- done: 修复暗黑模式下工作台「发送到 AI」悬浮按钮背景透明度过高、透出底层正文的问题
- context: 用户截图指出暗黑模式下按钮背后的文档文字直接透出；原 info-action-surface 在暗色作用域仅 0.15 不透明度且无背景模糊，与相邻状态胶囊的可读性不一致
- decision: 将暗黑作用域的 info-action-surface 改为不透明深蓝底(30 46 77)、悬停底(37 57 96)，并提高描边透明度(0.4/0.62)；组件仍只消费语义 token，浅色及纸白/羊皮纸作用域保持不变
- added:
  - `scratch/send-ai-before.png`
  - `scratch/send-ai-after.png`
- modified:
  - `src/renderer/src/styles/themeTokens.css`
  - `src/renderer/src/styles/themeTokens.test.ts`

### 19:42 | Codex

- done: 调整 EPUB 预览顶栏：将阅读/编辑模式切换分段控件移到排版/背景与保存/放弃更改之后再置于打开外链按钮之前，右对齐下分段控件位置不再随模式切换左右跳动
- modified:
  - `src/renderer/src/components/workbench/epub/WorkbenchEpubDocument.tsx`

### 19:31 | Codex

- done: 修复 EPUB 编辑未做修改也提示保存：编辑 iframe 主题样式改由根属性 CSS 驱动，不再写入 body.style，避免 MutationObserver 误报脏状态；宿主按 dirty 布尔双向同步；源码子模式与章节切换按基准 XHTML 比较，撤销回到原内容不再标记未保存
- modified:
  - `src/shared/utils/epubRuntime.ts`
  - `src/renderer/src/components/workbench/epub/WorkbenchEpubDocument.tsx`
- lesson(promoted): iframe 编辑器以 body.innerHTML 快照判脏时，宿主注入的 body.style 会触发 MutationObserver 误报脏，且会混入序列化结果；展示样式应放在 html 根或 CSS 规则
- lesson(promoted): doUndo/doRedo 恢复 innerHTML 后需同步 observer.takeRecords()，否则异步回调会在 isApplyingHistory 复位后再次误报脏

### 19:23 | Codex

- done: 回补 Harness 审查的 9 项约束与触发条件，覆盖未提交改动、根因排错、最终交付、Web AI 路由、长期记忆及 4 个 Skill。核对渲染结果并用 o200k_base 测量，固定样本 5682 → 5764，另一环境 5796。
- modified:
  - `src/main/extensions/systemPromptTrim.ts`
  - `src/main/extensions/deferredToolsCatalog.ts`
  - `src/main/services/memoryPrompt.ts`
  - `build/skills/internal/docx/SKILL.md`
  - `build/skills/internal/xlsx/SKILL.md`
  - `build/skills/internal/html-report/SKILL.md`
  - `build/skills/internal/workbench-assets/SKILL.md`

### 19:16 | Codex

- done: 精简 Harness 内置 8 个 Skill 描述、Miao 行为与记忆规则、读取策略、延迟目录和 Worker 工具说明。按开发会话固定 16 工具、排除外部 Skill 与项目指令，用修改前后源码重建并测得 o200k_base 7958 → 5682。验证参数结构、正文、动态配额、目录状态及 shell 单测。
- modified:
  - `build/skills/internal/docx/SKILL.md`
  - `build/skills/internal/html-report/SKILL.md`
  - `build/skills/internal/multi-ai-review/SKILL.md`
  - `build/skills/internal/pdf/SKILL.md`
  - `build/skills/internal/pptx/SKILL.md`
  - `build/skills/internal/skill-creator/SKILL.md`
  - `build/skills/internal/workbench-assets/SKILL.md`
  - `build/skills/internal/xlsx/SKILL.md`
  - `src/main/extensions/deferredToolsCatalog.ts`
  - `src/main/extensions/systemPromptTrim.ts`
  - `src/main/services/SubagentService.ts`
  - `src/main/services/agentGuidancePrompt.ts`
  - `src/main/services/memoryPrompt.ts`
  - `src/main/services/memoryTool.ts`
  - `src/main/services/subagentTools.ts`
  - `src/main/services/subagentTypes.ts`

### 19:10 | Codex

- done: EPUB 阅读器底部章节导航按方案一调整：底栏内容与当前版心同宽，上一章/下一章收进正文列两侧，并改为浅底描边按钮。
- context: 用户确认采用方案一，解决最大化窗口下章节按钮贴近窗口边缘、不显眼且切换距离远的问题。
- decision: 底栏外层仍横跨面板，内层 maxWidth 跟随窄/中/宽版心与还原原书样式的 960px；章节信息居中，长章节名保持截断。
- modified:
  - `src/renderer/src/components/workbench/epub/WorkbenchEpubDocument.tsx`

### 19:03 | Codex

- done: 沉淀 iframe 滚动条注入经验到知识库与路由索引。
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`

### 19:03 | Codex

- done: 统一应用内 iframe 的滚动条样式：EPUB、HTML 代码块预览、HTML 文件标注/可视化编辑、外部 HTML 嵌入和 draw.io 本地查看器均使用 8px 透明轨道与主题化 thumb。
- context: 用户要求 EPUB 阅读器先与编辑器/预览器滚动条一致，随后扩展为所有 iframe。
- decision: 抽出 src/shared/utils/iframeScrollbar.ts 作为共享规则；HTML 可视化编辑按阅读主题传递 iframeTheme；强制浅色 HTML 文档固定使用浅色 thumb；跨域 draw.io 在线编辑器无法由宿主注入 CSS。
- added:
  - `src/shared/utils/iframeScrollbar.ts`
- modified:
  - `src/main/index.ts`
  - `src/main/services/epubService.test.ts`
  - `src/renderer/public/drawio/viewer.html`
  - `src/renderer/src/components/workbench/WorkbenchCodePreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchHtmlVisualEditor.tsx`
  - `src/renderer/src/components/workbench/htmlPreview/htmlPreviewUtils.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlockHtml.test.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/fileEmbed.test.ts`
  - `src/shared/utils/epubRuntime.ts`
  - `src/shared/utils/workbenchHtmlAnnotations.ts`
  - `src/shared/utils/workbenchHtmlEditor.ts`
  - `src/shared/utils/workbenchHtmlEmbed.ts`
- lesson(promoted): iframe 是独立文档，不继承宿主 CSS 变量和滚动条规则；应用内 iframe 需注入共享滚动条样式，跨域 iframe 受同源策略限制无法注入。
- unresolved: 尚未在 pnpm run dev 中做桌面视觉验收；跨域 draw.io 在线编辑器 iframe 不受宿主样式控制。

### 18:43 | Codex

- done: 按主题拆分并本地提交当前工作区：外观设置与暗黑主题色阶、当前会话 AI 自动命名、EPUB 电子书预览与轻度编辑；未推送。
- context: 工作区包含并行产生的三条改动线；提交前通过 EPUB/主题 14 项单测、全量 lint、node/web 类型检查与 pnpm run build。
- decision: 主题、会话重命名与 EPUB 各自独立提交，共享文件按 hunk 拆分，仓库会话记录单独收尾提交。
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`

### 18:25 | Antigravity

- done: 恢复方案A（微冷炭灰）暗色主色调，并保留浏览器/终端标签条及Markdown/XLSX/HTML预览工具栏的surface-chrome层级对齐修复
- modified:
  - `src/renderer/src/styles/themeTokens.css`
  - `src/shared/utils/epubRuntime.ts`
  - `src/renderer/src/components/workbench/WorkbenchReaderThemePicker.tsx`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/pane-surfaces/web/WebTabStrip.tsx`
  - `src/renderer/src/components/pane-surfaces/terminal/TerminalPaneContent.tsx`
  - `src/renderer/src/components/workbench/markdown/toolbar/WorkbenchToolbar.tsx`
  - `src/renderer/src/components/workbench/WorkbenchXlsxDocument.tsx`
  - `src/renderer/src/components/workbench/htmlPreview/HtmlPreviewLightbox.tsx`
  - `DESIGN.md`
- lesson(promoted): 浏览器与终端标签栏槽位应使用surface-chrome而非surface-elevated，使活动标签(surface-solid)向上凸起并与下方地址栏/内容区自然衔接

### 17:48 | Antigravity

- done: 按方案A（微冷炭灰）重构深色模式色阶体系与表面/前景语义绑定，修复三栏明度错位、色温混搭及分段控件凹陷问题
- modified:
  - `tailwind.config.js`
  - `src/renderer/src/styles/themeTokens.css`
  - `src/shared/utils/epubRuntime.ts`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/workbench/WorkbenchPreviewChrome.tsx`
  - `src/renderer/src/components/workbench/WorkbenchSourceToolbar.tsx`
  - `src/renderer/src/components/workbench/epub/WorkbenchEpubDocument.tsx`
  - `src/renderer/src/components/workbench/epub/EpubSidebar.tsx`
  - `src/renderer/src/components/workbench/WorkbenchReaderThemePicker.tsx`
  - `src/renderer/src/components/Layout.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
  - `src/renderer/src/styles/themeTokens.test.ts`
  - `DESIGN.md`
- lesson(promoted): 深色模式下需拆分文档工具栏表面(surface-chrome)与抬升滑块表面(surface-elevated)，防止工具栏反亮于正文画布及分段控件选中态凹陷

### 17:34 | Codex

- done: 将深色模式背景渐变改为与浅色一致的底部径向四段结构，使用低明度暖金、暗玫瑰、深蓝和深色基底
- context: 用户希望深色渐变与浅色类似，但保留深色模式色系；未触碰现有其他未提交改动
- decision: 沿用浅色 radial-gradient(ellipse at bottom) 的 0%/30%/65%/100% 停靠点，深色使用 #262017、#241b24、#171d29、#101115
- modified:
  - `src/renderer/src/styles/themeTokens.css`

### 17:30 | Codex

- done: 彻底删除渐变样式选择与另外两套色板；深色模式固定使用原第三套浅雾柔和渐变，设置面板仅保留渐变开关
- context: 用户明确要求渐变样式不可配置，暗黑模式只采用第三种方案
- decision: 移除 DarkGradientPalette、色板持久化与 IPC、data-grad-palette 和多余 CSS；深色渐变直接挂在 html[data-app-theme='dark'] 上，由 gradientEnabled 控制显隐
- modified:
  - `src/shared/types/appAppearance.ts`
  - `src/shared/types/backup.ts`
  - `src/main/services/AppThemeService.ts`
  - `src/main/ipc/windowShell.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/store/appearanceStore.ts`
  - `src/renderer/src/styles/themeTokens.css`
  - `src/renderer/src/components/AppearanceSettingsSection.tsx`

### 17:28 | Codex

- done: 修复 EPUB 暗黑模式勾选还原原书样式时正文变黑的问题，保留原书排版并强制可读浅色文字
- modified:
  - `src/shared/utils/epubRuntime.ts`

### 17:25 | Codex

- done: 重排外观设置面板并补充颜色模式图标；渐变开关改为即时反馈并校验主进程返回状态；确认浅色关闭渐变为淡蓝纯色、深色关闭渐变为当前深色纯底
- context: 用户反馈分段控件铺满整行且渐变开关点击无反馈；同时确认关闭渐变的纯色背景预期
- decision: 颜色模式保持紧凑右对齐分段控件并加太阳/月亮/窗口图标；渐变开关先乐观更新界面，IPC 失败时回滚；纯色回退保持浅色 #EBF4FF、深色 #101115
- modified:
  - `src/renderer/src/components/AppearanceSettingsSection.tsx`

### 17:23 | Codex

- done: 在会话重命名弹窗的自动命名菜单新增「重命名当前会话」，复用命名模型为当前会话生成标题并回填输入框
- context: 重命名弹窗原本只有批量补齐未命名对话，无法为当前已有标题的会话重新生成 AI 标题
- decision: 单会话命名只返回生成结果回填输入框，不直接写入会话，用户点击保存后走既有 renameSession 落盘；批量补齐逻辑保持不变
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipc/agent.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/components/RenameModal.tsx`
  - `src/renderer/src/components/HistoryDrawer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentOverlayHost.tsx`
  - `src/renderer/src/components/workbench/agent/AgentSessionNamingAction.tsx`
  - `docs/design/agent-session-renaming-entry-design.md`

### 17:22 | Codex

- done: 为 EPUB 原书样式模式增加运行时内联背景兜底，确保暗黑主题不被原书背景覆盖
- modified:
  - `src/shared/utils/epubRuntime.ts`

### 17:18 | Codex

- done: 简化外观与主题设置：颜色模式改为分段控件，渐变改为开关并支持浅色/深色关闭，深色默认色板改为浅雾柔和
- context: 外观设置由主进程 AppThemeService 持久化并经 preload/IPC 同步到渲染层；工作区已有其他未提交修改
- decision: 保留三套深色渐变色样，默认改为 horizon-mist；新增 gradientEnabled 状态而非复用色板字段，关闭渐变时两种主题均回退纯色背景
- modified:
  - `src/shared/types/appAppearance.ts`
  - `src/shared/types/backup.ts`
  - `src/main/services/AppThemeService.ts`
  - `src/main/ipc/windowShell.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/store/appearanceStore.ts`
  - `src/renderer/src/styles/themeTokens.css`
  - `src/renderer/src/components/AppearanceSettingsSection.tsx`

### 17:16 | Codex

- done: 优化 EPUB 阅读界面工具栏、发送 AI 位置、背景菜单失焦关闭及原书样式下的背景主题独立性
- context: EPUB 阅读器未提交改动保留，未触碰无关工作区修改
- decision: 背景主题始终固定 html/body 表面色，还原原书样式仅恢复书内排版样式；通用下拉菜单在窗口失焦时关闭以覆盖 iframe 点击
- modified:
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/components/workbench/WorkbenchDropDown.tsx`
  - `src/renderer/src/components/workbench/epub/WorkbenchEpubDocument.tsx`
  - `src/shared/utils/epubRuntime.ts`

### 17:14 | Codex

- done: 将阅读背景「跟随应用」改为按应用解析主题显示太阳或月亮
- context: 用户反馈半黑半白圆形、SunMoon 叠加和显示器图标都不合适，提出浅色显示太阳、暗色显示月亮。
- decision: WorkbenchReaderThemePicker 读取 useAppearanceStore.resolvedTheme：浅色显示 wb_sunny，暗色显示 dark_mode；固定背景继续使用圆形色块；不新增图标映射。
- modified:
  - `src/renderer/src/components/workbench/WorkbenchReaderThemePicker.tsx`
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`

### 17:08 | Codex

- done: 统一 Spark 图标配色：知识库与自由工作台均使用主题 primary，移除无独立语义的 accent-blue-emphasis 角色及其映射。
- decision: 同一个 AI 面板 Spark 图标只消费一个语义角色；浅色和深色取值仍由全局主题统一解析。
- modified:
  - `src/renderer/src/components/workbench/kbPanelMeta.ts`
  - `src/renderer/src/components/workbench/KbSecondaryDock.tsx`
  - `src/renderer/src/styles/themeTokens.css`
  - `src/renderer/src/styles/themeTokens.test.ts`
  - `tailwind.config.js`

### 17:05 | Codex

- done: 恢复发送到 AI 按钮在浅色上下文中的原有蓝色样式，同时让代码编辑器固定深色边界内的标题栏、画布、查找条和状态区保持一致主题；补充信息操作语义角色与回归断言。
- decision: 按钮随最近的主题边界解析：Markdown 浅色界面恢复原浅蓝样式，固定深色的代码编辑器保持深色样式；原始色值集中在 themeTokens.css。
- modified:
  - `DESIGN.md`
  - `src/renderer/src/components/workbench/WorkbenchCodePreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFindReplaceBar.tsx`
  - `src/renderer/src/components/workbench/WorkbenchSendToAiButton.tsx`
  - `src/renderer/src/components/workbench/WorkbenchStatusPill.tsx`
  - `src/renderer/src/styles/themeTokens.css`
  - `src/renderer/src/styles/themeTokens.test.ts`
  - `tailwind.config.js`

### 16:59 | Codex

- done: 诊断工作台阅读背景「跟随应用」圆形色块的黑边与方形错觉
- context: 用户截图询问图标为何像被裁切、有黑边，以及圆形里为什么是方形。
- decision: 确认这是 linear-gradient 135deg 黑白硬切色块加 border-border-strong 描边，不是图片资源或布局裁切。
- modified:
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`

### 16:35 | Antigravity

- done: 实现 EPUB 电子书预览与轻度编辑（零新增依赖）
- decision: 复用 jszip + fast-xml-parser + CodeMirror 6 + workbench-file://epub 虚拟协议与隔离 iframe（sandbox=allow-scripts），零新增 npm 依赖实现 EPUB2/3 解析、单章滚动预览及元数据/封面/目录/正文/XHTML源码轻度编辑与 OCF 规范重打包
- added:
  - `src/shared/types/epub.ts`
  - `src/shared/utils/epubRuntime.ts`
  - `src/main/services/epubService.ts`
  - `src/main/services/epubService.test.ts`
  - `src/renderer/src/assets/file-icons/epub.svg`
  - `src/renderer/src/components/workbench/epub/epubPreferences.ts`
  - `src/renderer/src/components/workbench/epub/EpubSidebar.tsx`
  - `src/renderer/src/components/workbench/epub/EpubVisualEditToolbar.tsx`
  - `src/renderer/src/components/workbench/epub/EpubSourceEditor.tsx`
  - `src/renderer/src/components/workbench/epub/WorkbenchEpubDocument.tsx`
- modified:
  - `src/shared/types/workbench.ts`
  - `src/main/services/workbenchService.ts`
  - `src/main/index.ts`
  - `src/main/ipc/workbench.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/components/workbench/FileTypeIcon.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`
  - `src/renderer/src/components/icons/AppIcon.tsx`
- lesson(promoted): 浏览器以 text/html 渲染 EPUB XHTML 时必须展开 <title/>/<a/>/<div/> 等非 void 自闭合标签（保护 svg/math 内标签）以免吞噬后续文档流；同时重打包需按 resolveExistingZipKey 还原原始条目大小写并用全新 JSZip 首写 mimetype STORE 才符合 OCF 规范

### 16:07 | Codex

- done: 按语义颜色主题提交当前工作区改动
- context: 当前 225 个改动均属于明暗主题边界、语义 Token 收敛与复审收尾；提交前 lint、Web tsc、themeTokens 7 项测试和 git diff --check 均通过。
- decision: 通用 UI 统一消费主题边界语义 Token，内容调色板留在各渲染模块；本次按单一功能主题提交，不推送。
- added:
  - `src/renderer/src/styles/themeTokens.css`
  - `src/renderer/src/styles/themeTokens.test.ts`
- modified:
  - `DESIGN.md`
  - `SESSION_LOG.md`
  - `tailwind.config.js`
  - `vitest.config.markdown.ts`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components`
  - `src/renderer/src/hooks/useMindmapCanvas.ts`
  - `src/renderer/src/pages`
  - `src/renderer/src/utils/mindmapExport.ts`
- unresolved: 未验安装包或 macOS；未切换 Windows 全局主题设置。

### 15:25 | Codex

- done: 完成暗色模式复审收尾：修复 HTML 编辑状态栏和历史遮罩、校正状态与主按钮对比度、恢复选择卡悬停，区分输入和浮层表面，公式弹层继承阅读画布。Windows 隔离实例核验五组画布、四组公式弹层、HTML 底栏、历史遮罩、悬停、查找焦点、双窗口和冷启动；10 项测试、Web tsc、lint 通过。
- decision: 沿用语义色与应用/阅读双作用域；不改内容色、不覆盖其他进行中的变更。
- added:
  - `src/renderer/src/styles/themeTokens.test.ts`
- modified:
  - `DESIGN.md`
  - `tailwind.config.js`
  - `vitest.config.markdown.ts`
  - `src/renderer/src/styles/themeTokens.css`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/HistoryDrawer.tsx`
  - `src/renderer/src/components/RenameModal.tsx`
  - `src/renderer/src/components/workbench/WorkbenchHtmlVisualEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFindReplaceBar.tsx`
  - `src/renderer/src/components/workbench/shared/CompanionMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentGatewayEditorModal.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`
- unresolved: 未验安装包或 macOS；未切换 Windows 全局主题设置。

### 13:39 | Codex

- done: 将明暗主题收敛为单一主题边界与语义颜色角色，并清理剩余组件主题分支和固定色
- context: 用户要求优化为适合长期维护的颜色架构，避免在各组件中硬编码明暗数值
- decision: 通用 UI 只消费主题边界解析后的语义 Token；代码高亮、插画、媒体、终端和用户文档保留各自局部内容色板
- added:
  - `src/renderer/src/styles/themeTokens.css`
- modified:
  - `tailwind.config.js`
  - `src/renderer/src/assets/index.css`
  - `DESIGN.md`
  - `src/renderer/src/components`
  - `src/renderer/src/hooks/useMindmapCanvas.ts`
  - `src/renderer/src/utils/mindmapExport.ts`
  - `src/renderer/src/pages`

### 12:23 | Codex

- done: 按主题分组本地提交暗黑模式、Agent Shell 提示词、快捷窗口显示排队与日志归档，并重新打包 Windows NSIS 安装包
- context: 暗黑模式改动涉及 208 个文件，按 hunk 拆分 webviewManager 与按行拆分 SESSION_LOG 后分四次提交；Windows NSIS 已用 build/update-public-key.pem 重新打包并覆盖 dist 中的 1.3.9 安装包，未做安装验收
- added:
  - `src/main/services/AppThemeService.ts;src/main/services/shell.test.ts;src/renderer/src/components/AppearanceSettingsSection.tsx;src/renderer/src/store/appearanceStore.ts;src/shared/types/appAppearance.ts;src/shared/utils/readerTheme.ts;src/renderer/src/components/workbench/markdown/readerTheme.test.ts;.memory/sessions/2026-12-10.md`
- modified:
  - `DESIGN.md;SESSION_LOG.md;docs/DOCS_INDEX.md;package.json;pnpm-lock.yaml;tailwind.config.js;vitest.config.markdown.ts;src/main/index.ts;src/main/ipc/context.ts;src/main/ipc/historyBackup.ts;src/main/ipc/misc.ts;src/main/ipc/windowShell.ts;src/main/ipcHandlers.ts;src/main/services/agentGuidancePrompt.ts;src/main/services/backupService.ts;src/main/services/shell.ts;src/main/webviewManager.ts;src/main/extensions/contextCompression.ts;src/preload/index.ts;src/shared/types/backup.ts;src/renderer/public/drawio/viewer-shell.js;src/renderer/public/drawio/viewer.html;src/renderer/src/main.tsx`
- lesson: Markdown 全量 vitest 仍有 26 项因 scratch/markdown-inventory/corpus 本地语料缺失而失败，与本次主题改动无关；新增的 readerTheme/shell 测试均通过

### 12:06 | Antigravity

- done: 优化 Agent 跨平台 Shell 提示词路由（Windows + macOS）及 UI Shell 提示符展示
- added:
  - `src/main/services/shell.test.ts`
- modified:
  - `src/main/services/agentGuidancePrompt.ts`
  - `src/main/services/shell.ts`
  - `src/main/extensions/contextCompression.ts`
  - `src/renderer/src/components/workbench/agent/ToolGroup.tsx`

### 11:56 | Codex

- done: 清理暗黑模式改动中的尾随空格
- modified:
  - `src/renderer/src/pages/DiagnosticsPage.tsx`
  - `src/renderer/src/pages/QuickPage.tsx`

### 11:56 | Codex

- done: 完成暗黑模式遗漏组件复查与收尾修复
- context: 按 dark-mode-implementation-plan 复查应用壳层、设置/历史/模式控件、自由工作台、浏览器外壳、导图外层和工作台状态提示；通过隔离 Electron + CDP 检查运行态，并以静态扫描复核条件分支与 hover/错误状态。
- decision: 应用壳层及共享宿主补 dark/reader-dark；PDF、PPTX、Drawio、Office、用户 HTML、图片与固定深色终端/灯箱保留原色方案。
- modified:
  - `src/renderer/src/components/HistoryDrawer.tsx`
  - `src/renderer/src/components/ControlBar.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/renderer/src/pages/DiagnosticsPage.tsx`
  - `src/renderer/src/components/workbench/WorkbenchTabBar.tsx`
  - `src/renderer/src/components/pane-surfaces/web/WebTabStrip.tsx`
  - `src/renderer/src/components/pane-surfaces/web/bookmarks/BrowserStartPage.tsx`
  - `src/renderer/src/components/pane-surfaces/web/bookmarks/BrowserBookmarkPanel.tsx`
  - `src/renderer/src/components/pane-surfaces/web/bookmarks/BrowserBookmarkDialogs.tsx`
  - `src/renderer/src/components/pane-surfaces/web/history/BrowserHistoryPanel.tsx`
  - `src/renderer/src/components/pane-surfaces/web/OmniboxDropdown.tsx`
  - `src/renderer/src/components/webclip/webClipMenuContent.tsx`
  - `src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx`
  - `src/renderer/src/components/workbench/WorkbenchGitPanel.tsx`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/WorkbenchWorkspaceSettings.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`
  - `src/renderer/src/components/free-workbench/runtime/FreePaneContextMenu.tsx`
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`
  - `src/renderer/src/components/SelectorDiagnosticsPanel.tsx`
  - `src/renderer/src/components/SummaryPromptSettings.tsx`
  - `src/renderer/src/components/AnnotationCommentCard.tsx`
  - `src/renderer/src/components/SessionAuthSection.tsx`
  - `src/renderer/src/components/StandaloneMindmapPanel.tsx`
  - `src/renderer/src/components/workbench/agent/AgentAuthDialog.tsx`
  - `src/renderer/src/components/workbench/agent/SubagentWorkerGroup.tsx`
  - `src/renderer/src/components/workbench/agent/ChangedFilesCard.tsx`
  - `src/renderer/src/components/free-workbench/runtime/FreePaneHost.tsx`
  - `src/renderer/src/components/MindmapActionsMenu.tsx`
  - `src/renderer/src/components/WebviewFindBar.tsx`
  - `src/renderer/src/components/workbench/WorkbenchGridEditMenu.tsx`

### 11:20 | Codex

- done: 修复自由工作台文件面板 Header 的暗黑样式，并让工作台思维导图随应用外观即时切换浅色/深色
- context: 用户截图显示文件面板 Header 仍为浅色半透明，导图在应用切到浅色后仍保持暗色。隔离实例 CDP 复现并修正。
- decision: 文件面板中的思维导图直接按应用外观解析主题，避免残留的阅读画布偏好导致应用浅色与导图暗色不一致；切换只更新样式，不重建画布。
- modified:
  - `src/renderer/src/components/free-workbench/runtime/FreePaneHost.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`

### 11:04 | Codex

- done: 按暗黑模式方案完成应用外观、阅读画布与特殊渲染器主题拆分，补齐多窗口同步、持久化、迁移与备份恢复，并修复自由工作台布局卡片、顶部布局菜单和统一发送栏残留的硬编码浅色。
- context: 用户补充截图指出布局管理卡片与底部统一发送栏仍未适配；使用隔离开发实例与 CDP 做深浅两态验收，未切分支、提交或推送。
- decision: 应用壳层由 data-app-theme 驱动 dark: 变体，阅读岛由 data-reader-scope/theme 独立驱动；浅色类保留原位并追加 dark:，避免改变浅色视觉。
- added:
  - `src/main/services/AppThemeService.ts`
  - `src/renderer/src/components/AppearanceSettingsSection.tsx`
  - `src/renderer/src/components/workbench/markdown/readerTheme.test.ts`
  - `src/renderer/src/store/appearanceStore.ts`
  - `src/shared/types/appAppearance.ts`
  - `src/shared/utils/readerTheme.ts`
- modified:
  - `DESIGN.md`
  - `docs/DOCS_INDEX.md`
  - `package.json`
  - `pnpm-lock.yaml`
  - `tailwind.config.js`
  - `src/main/index.ts`
  - `src/main/services/backupService.ts`
  - `src/main/webviewManager.ts`
  - `src/preload/index.ts`
  - `src/renderer/public/drawio/viewer-shell.js`
  - `src/renderer/public/drawio/viewer.html`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/main.tsx`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/renderer/src/components/free-workbench/chrome/FreeTopPill.tsx`
  - `src/renderer/src/components/free-workbench/chrome/FreeUnifiedBar.tsx`
  - `src/renderer/src/components/free-workbench/freePaneConstants.ts`
  - `src/renderer/src/components/free-workbench/runtime/FreeLayoutManagerPopover.tsx`
  - `src/renderer/src/components/workbench/shared/CompanionMenu.tsx`
  - `src/renderer/src/components/workbench/markdown`
  - `src/renderer/src/components/workbench/agent`
  - `src/renderer/src/components/pane-surfaces/web`
  - `src/renderer/src/components/modes`
  - `src/shared/types/backup.ts`
- unresolved: Markdown 全量单测 26 项因被忽略的 scratch/markdown-inventory/corpus 四个语料文件缺失而无法运行；真实操作系统设置切换未人工触发，首帧监视未取得 React 挂载前有效采样。

## 2026-12-16

### 23:21 | Codex

- done: 按独立主题提交当前工作区改动：审阅清理、选区高亮、模型回退、随包搜索工具、窄面板标题、暗黑模式方案、便携版移除与知识日志
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`

### 22:18 | Codex

- done: 修复 Agent 模型选择器保留失效模型的问题：发现失效后按同供应商优先顺序即时回退并写回来源层，发送/继续/压缩前再次校验，无可用模型时保留草稿并打开选择器，同时展示真实切模错误。
- context: 工作树含大量无关改动，本次仅修改 Agent 模型解析、状态同步与输入区交互相关文件。
- decision: 回退只在原作用域落盘；活动会话优先同供应商可用模型，其次最近使用/收藏与首个可用模型；一次性提示由带作用域的读取消费。
- modified:
  - `src/shared/types/agentRuntime.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipc/agent.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentModelPicker.tsx`

### 22:08 | Codex

- done: 编写暗黑模式开发方案并完成两轮独立审查与修订
- added:
  - `docs/design/dark-mode-implementation-plan.md`
- modified:
  - `docs/DOCS_INDEX.md`

### 21:48 | Codex

- done: 优化 Agent 顶栏会话标题窄宽布局：宽面板改为真实占位三段网格，窄面板（≤440px）将分支标记与会话标题移到第二行，避免与身份区和操作按钮重叠
- context: 用户截图显示约 314px 侧栏中绝对居中的会话标题压住 Agent 身份与新会话/历史/关闭按钮；该顶栏同时服务于知识库侧栏与自由工作台卡片
- decision: 使用容器查询而非 ResizeObserver；标题不再绝对定位，窄宽自动两行且标题可截断并在 tooltip 显示全名
- modified:
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/assets/index.css`

### 21:30 | Codex

- done: 为随包 fd/rg 保留上游许可证和声明；每次以固定 SHA-256 的原始归档复核缓存文件。Windows 构建脚本、离线复用、损坏恢复、无效替换拦截已验证；未打包或发版。
- modified:
  - `scripts/prepare-runtime.mjs`

### 20:49 | Antigravity

- done: 修复 Markdown 表格内部选择时整张表被高亮的问题（及代码块、高亮块内部选词误整块染色）
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/selectionHighlight.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/selectionHighlight.test.ts`
- lesson(promoted): ProseMirror 的 doc.nodesBetween(from, to) 会访问严格包含选区区间的祖先容器节点，因此整块选区高亮必须结合选区类型（如 CellSelection）及内容节点边界（from > contentStart && to < contentEnd）排除块内局部选择，否则表格/代码块/高亮块内选区会误整块染色。

### 20:32 | Codex

- done: 主会话 Agent 补齐 ls/find/grep 工具（与 Worker 工具面对齐），并把 fd/rg 二进制随包分发
- context: 截图显示 Agent 调用了不存在的 glob 工具（Tool glob not found）。根因是主会话只激活 read/edit/write/powershell/tool_search，find/grep/ls 虽在内核注册但未对模型声明，而 Worker 会话的 BASE_READONLY_TOOLS 已含三者，scout 角色提示词更明确要求先用 ls/find/grep。pi 解析 fd/rg 的顺序是内核私有 bin 目录(~/.pi/agent/bin) → 系统 PATH；MultiDeck 的 agentDir 是 %APPDATA%/MultiDeck/agent，与前者不同源。
- decision: 不加平台相关提示词（macOS 无 PowerShell，写死会给出错误指引），改为补齐工具声明消除主会话与 Worker 的能力不一致；二进制不写 pi 私有目录（用户可能同时用 pi CLI，会互相污染），而是随包放进 build/runtime/search-tools/<platform>-<arch>/ 并由 agentRuntimeEnv 前置进 PATH——find/grep 的 spawn 不传 env、继承主进程环境，commandExists 同样读 process.env.PATH。目录按平台+架构分（mac 同时产出 x64/arm64，同名二进制会互相覆盖）。版本钉死 fd 10.5.2 / rg 16.0.0 + sha256 校验，幂等按版本戳判定而非文件存在。
- modified:
  - `scripts/prepare-runtime.mjs`
  - `src/main/services/shell.ts`
  - `src/main/services/agentRuntimeEnv.ts`
- lesson(promoted): pi 内核 getToolPath 的解析顺序是 TOOLS_DIR(PI_CODING_AGENT_DIR 或 ~/.pi/agent/bin) → 系统 PATH，且这个 TOOLS_DIR 由 pi 自己的 getAgentDir() 决定、不跟随 createAgentSession 传入的 agentDir——宿主自管的 agentDir 与 pi 的二进制目录是两套路径，不要假设它们同源。
- lesson(promoted): pi 的 find/grep 用 spawn 且不传 env（继承主进程 env），commandExists 同样读 process.env.PATH，所以只需把二进制目录前置进主进程 PATH 即可让内置工具解析到，无需写 pi 私有目录。
- lesson(promoted): electron-builder 的 extraResources 不按架构拆分源目录：mac 目标同时产出 x64 与 arm64 时，同名二进制平铺会互相覆盖，必须按 <platform>-<arch> 分目录、运行时按 process.arch 取用。
- lesson(promoted): 工具补齐优于提示词约束：主会话与 Worker 工具面不一致会让模型在两套语义间摇摆并编造工具名（glob 是 Claude Code 早期工具名，来自训练分布）；能力对齐消除根因，提示词只是兜底。
- unresolved: macOS x64/arm64 与 linux 平台的 fd/rg 下载未在本机验证（仅 win32-x64 实测通过）；CI 或 mac 打包机首次跑 prepare-runtime 时需确认下载与校验通过。
- unresolved: 安装包体积增加约 8MB（fd 4.0MB + rg 3.9MB，未压缩）；未确认是否需要同步更新 docs/BUILD_GUIDE.md。

### 20:32 | Antigravity

- done: 移除 Windows 便携版打包配置、标记生成脚本、主进程/更新器/CLI 便携模式分支及相关文档，保留标准 NSIS/DMG/Linux 安装包构建
- modified:
  - `.gitignore`
  - `.memory/KNOWLEDGE.md`
  - `AGENTS.md`
  - `README.md`
  - `build/skills/multideck-cli/SKILL.md`
  - `build/skills/multideck-cli/scripts/run_task.ps1`
  - `docs/BUILD_GUIDE.md`
  - `docs/DOCS_INDEX.md`
  - `docs/QUICK_BUILD_REFERENCE.md`
  - `docs/USER_GUIDE.md`
  - `docs/WINDOWS_COMMANDS.md`
  - `docs/design/in-app-update-acceptance.md`
  - `docs/design/in-app-update.md`
  - `electron-builder.yml`
  - `package.json`
  - `src/cli/client.ts`
  - `src/main/cliIntegration.ts`
  - `src/main/daemon/ipcServer.ts`
  - `src/main/index.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/agentRuntimeEnv.ts`
  - `src/main/updater/checker.ts`
  - `src/main/userDataMigration.ts`
  - `src/shared/types/cli.ts`
  - `tests/ota/checker-runtime.test.ts`
- removed:
  - `electron-builder-portable.yml`
  - `scripts/add-portable-marker.js`
  - `build/portable.txt`
  - `docs/PORTABLE_BUILD_GUIDE.md`

### 20:24 | Codex

- done: 修复 Agent 修改当前 Markdown 后审阅记录被旧编辑器内容误删。主进程按基线版本复核磁盘内容，同工作区索引写入与基线读写串行。Electron 开发实例实测普通重载和延迟重载均显示审阅；lint、node/web 类型检查、构建和 98 项审阅相关测试通过。Markdown 全量测试 1369 项通过，26 项缺少本地语料。
- modified:
  - `src/main/services/diffReviewService.ts`
  - `src/main/ipc/workbench.ts`
  - `src/preload/index.ts`
  - `src/shared/types/diffReview.ts`
  - `src/renderer/src/store/diffReviewStore.ts`
- lesson(promoted): Markdown 审阅的零差异来自编辑器快照，即使 Agent 已写盘也可能因重载滞后而为空。自动删除须在主进程锁内同时核对记录版本和磁盘内容，渲染层根据删除事件刷新缓存。

### 19:59 | Codex

- done: 重新构建 Windows NSIS EXE 安装包（v1.3.9）
- modified:
  - `dist/MultiDeck.Setup.1.3.9.exe`
  - `dist/MultiDeck.Setup.1.3.9.exe.blockmap`
  - `dist/latest.yml`
- lesson(promoted): electron-builder 本次生成文件名使用点号形式 MultiDeck.Setup.1.3.9.exe；dist 中旧的空格形式 MultiDeck Setup 1.3.9.exe 是早先产物，需按时间戳和 latest.yml 确认当前产物。

### 19:41 | Codex

- done: 提交应用内更新、Agent 会话重命名与工作台多项修复
- added:
  - `build/update-public-key.pem;scripts/before-pack.cjs;scripts/sign-update.mjs;scripts/verify-macos-dmg.mjs;src/main/updater/buildConfig.ts;src/main/updater/cache.ts;src/main/updater/download.ts;src/main/updater/fileHash.ts;src/main/updater/http.ts;src/main/updater/manifest.ts;src/renderer/src/components/UpdateModal.tsx;src/renderer/src/components/workbench/agent/AgentSessionNamingAction.tsx;src/renderer/src/hooks/useUpdateBadgeDismissal.ts;src/shared/types/update.ts;tests/macos/verify-dmg.test.mjs;tests/ota/checker-runtime.test.ts;tests/ota/download-enospc.test.ts;tests/ota/github-preview.test.ts;tests/ota/history-save.test.ts;tests/ota/http-retry.test.ts;tests/ota/updater-core.test.ts;vitest.config.ota.ts`
- modified:
  - `.github/workflows/build-macos.yml;.gitignore;.memory/INDEX.md;.memory/KNOWLEDGE.md;SESSION_LOG.md;TODO.md;build/installer.nsh;docs/agent/agent-plugin-system-design.md;docs/design/agent-session-renaming-entry-design.md;docs/design/in-app-update-acceptance.md;docs/design/in-app-update.md;docs/prototypes/agent-session-renaming.html;electron-builder.yml;electron.vite.config.ts;src/main/cliIntegration.ts;src/main/index.ts;src/main/ipc/agent.ts;src/main/ipc/automationSession.ts;src/main/ipcHandlers.ts;src/main/services/AgentSessionService.ts;src/main/services/AgentTaskService.ts;src/main/services/SubagentService.ts;src/main/updater/checker.ts;src/preload/index.ts;src/renderer/src/App.tsx;src/renderer/src/components/AboutSection.tsx;src/renderer/src/components/HistoryDrawer.tsx;src/renderer/src/components/Layout.tsx;src/renderer/src/components/RenameModal.tsx;src/renderer/src/components/VersionOnboardingModal.tsx;src/renderer/src/components/ui/Modal.tsx;src/renderer/src/components/workbench/WorkbenchFileSurface.tsx;src/renderer/src/components/workbench/WorkbenchPptxPreview.tsx;src/renderer/src/components/workbench/agent/AgentOverlayHost.tsx;src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx;src/renderer/src/components/workbench/markdown/plugins/findProvider.test.ts;src/renderer/src/components/workbench/markdown/plugins/findProvider.ts;src/renderer/src/components/workbench/markdown/plugins/headingFold.tsx;src/renderer/src/components/workbench/markdown/plugins/pluginSet.tsx;src/renderer/src/hooks/useUpdateState.ts;src/renderer/src/pages/SettingsPage.tsx;src/renderer/src/store/appStore.ts;src/renderer/src/store/workbenchStore.ts;src/renderer/src/types/agent.ts;src/shared/types/sessionNaming.ts`

### 19:37 | Codex

- done: 修复 Markdown 富文本查找在正文编辑后计数滞后、自由工作台的箭头定位串用编辑器和原文的问题。隔离桌面实例验证删除中文命中时计数 2→1→0，双向箭头滚动并选中剩余命中。
- added:
  - `scratch/markdown-find-check/verify.mjs`
  - `scratch/markdown-find-check/vault/questionnaire.md`
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/findProvider.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/findProvider.test.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/headingFold.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/pluginSet.tsx`
- unresolved: Markdown 全量 Vitest 有 26 个既有用例因本地 scratch/markdown-inventory/corpus 夹具缺失而无法执行。

### 19:05 | Codex

- done: 根据当前源码重打 Windows x64 MultiDeck 1.3.9 正式配置 NSIS；回读安装包确认正式 OTA 公钥和 GitHub latest，35 项 OTA 回归通过；未安装或发布。
- added:
  - `scratch/ota-lab/release-1.3.9-rebuild-20261216-190252/windows-x64/MultiDeck.Setup.1.3.9.exe`
  - `scratch/ota-lab/release-1.3.9-rebuild-20261216-190252/installer-evidence.json`

### 18:34 | Codex

- done: Added a read-only macOS DMG artifact gate to both runner jobs. It validates the canonical filename, actual app bundle ID and version, and single expected Mach-O main architecture before checksum/artifact upload. Updated Mac updater copy to report downloaded rather than opened and tested Finder fallback after open failure.
- added:
  - `scripts/verify-macos-dmg.mjs`
  - `tests/macos/verify-dmg.test.mjs`
- modified:
  - `.github/workflows/build-macos.yml`
  - `src/renderer/src/components/AboutSection.tsx`
  - `src/renderer/src/components/UpdateModal.tsx`
  - `tests/ota/checker-runtime.test.ts`
  - `docs/design/in-app-update-acceptance.md`
- unresolved: Run the two real Mac jobs after authorized GitHub push; no Mac runner, Developer ID signing or notarization run locally.

### 18:09 | Codex

- done: Restored release source to 1.3.9 and removed temporary GitHub RC consumer mode. Cleared only two verified local RC update caches and one duplicate download; kept installed 1.4.0, release keys, all backups, installers, evidence, and the GitHub prerelease unchanged. 34 OTA tests and main-process type checks pass.
- modified:
  - `package.json`
  - `electron.vite.config.ts`
  - `scripts/before-pack.cjs`
  - `src/main/updater/buildConfig.ts`
  - `src/main/updater/cache.ts`
  - `src/main/updater/checker.ts`
  - `src/main/updater/manifest.ts`
  - `tests/ota/github-preview.test.ts`
- unresolved: Two macOS DMGs still need installation acceptance; no production build/publish requested in this turn.

### 17:53 | Codex

- done: 将标题栏待安装更新徽标从琥珀警告色改为蓝色，并将前置图标改为勾
- context: 用户明确要求待安装状态不呈现警告语义，保持与其他进行中更新状态一致的蓝色反馈
- modified:
  - `src/renderer/src/components/Layout.tsx`

### 17:41 | Codex

- done: 修复隐藏更新提醒后从设置页下载时标题栏不显示进度的问题：进入下载/校验/待安装等阶段自动解除隐藏并显示状态徽标
- context: 用户先关闭标题栏更新提醒，再从设置页主动开始下载；标题栏应立即显示进度，且不应出现可再次隐藏的误导按钮
- decision: 3 天隐藏只屏蔽静态更新提醒；一旦更新进入进度阶段即清除本地隐藏记录，并在进度态隐藏关闭按钮；由独立的无渲染订阅组件负责解除隐藏，避免在 Layout 条件渲染路径里调用 hook
- modified:
  - `src/renderer/src/components/Layout.tsx`
  - `src/renderer/src/hooks/useUpdateBadgeDismissal.ts`
  - `src/renderer/src/hooks/useUpdateState.ts`
  - `scratch/ota-lab/verify-update-badge-dismiss.mjs`
- lesson: 仅 UI 的可见性屏蔽不能覆盖用户主动发起的进行中任务：进入下载/校验/安装阶段应解除屏蔽并显示状态，否则后台进度在标题栏不可见

### 17:32 | Codex

- done: 微调标题栏更新徽标的关闭按钮：保持右上角锚点，改为半透明浅底与轻描边，并与徽标保留 2px 间距避免重叠
- context: 按用户连续视觉反馈收敛：既不能压住徽标，也不能离得过远；仍位于右上角并保持低视觉重量
- decision: 用容器右侧 18px 内边距承载 16px 关闭按钮，保留 2px 间距，避免绝对定位侵入相邻控件
- modified:
  - `src/renderer/src/components/Layout.tsx`

### 17:23 | Codex

- done: 标题栏更新徽标支持用轻量关闭按钮隐藏 3 天；关闭后显示可直达设置页的 toast；设置页及其他更新入口不受影响
- context: 标题栏徽标需保留 3 天隐藏状态跨重启生效，但仅作用于 Layout 的 UpdateBadge；关闭按钮需要浅底与轻描边且避免视觉过重
- decision: 使用 localStorage 保存 hiddenUntil 时间戳，由 Layout 单点管理隐藏状态和 toast；不修改更新状态服务或设置页判断，从根上保证设置页提醒不受影响
- added:
  - `src/renderer/src/hooks/useUpdateBadgeDismissal.ts`
  - `scratch/ota-lab/verify-update-badge-dismiss.mjs`
- modified:
  - `src/renderer/src/components/Layout.tsx`
- lesson: 标题栏可见性策略应在入口组件局部持久化，避免把仅 UI 的隐藏状态写进共享更新状态而影响设置页和其他提醒入口

### 17:20 | Codex

- done: Verified live GitHub RC OTA installed 1.4.0; removed automatic Windows install on download completion and hid stale/background update-check failure from the title-bar badge. Added regression coverage for deferred install through reopening, explicit one-shot NSIS, and start-up cache.
- modified:
  - `src/main/updater/checker.ts`
  - `src/renderer/src/components/UpdateModal.tsx`
  - `src/renderer/src/components/AboutSection.tsx`
  - `src/renderer/src/components/Layout.tsx`
  - `tests/ota/checker-runtime.test.ts`
  - `docs/design/in-app-update.md`
  - `docs/design/in-app-update-acceptance.md`
- unresolved: Re-test the deferred-install UX on a fresh Windows test build; do not replace the published RC asset.

### 17:04 | Codex

- done: 修复工作台删除后跨目录自动打开文件，统一单删、批量删除和 Git 移入回收站的标签选页规则。通过 lint、渲染层类型检查、构建及隔离 Electron 实例实际删除验证。
- decision: 删除活动文件时优先恢复已打开标签，否则按当前排序查找同目录下一份或上一份文件，找不到则创建空白新标签页。批量删除按实际成功项选页。
- modified:
  - `src/renderer/src/store/workbenchStore.ts`

### 17:02 | Codex

- done: Reproduced GitHub RC release metadata NETWORK_ERROR on the Windows host; the bounded retry succeeded and the manifest and detached signature were verified. Added retry-only logic for small read-only metadata and seven focused tests (33 OTA tests total).
- decision: Preserve rate limits, explicit cancellation, URL restrictions, hashes and signature enforcement; leave the public RC binary and assets untouched.
- added:
  - `tests/ota/http-retry.test.ts`
- modified:
  - `src/main/updater/http.ts`
  - `src/main/updater/checker.ts`

### 17:01 | Codex

- done: 修复工作台大体积 PPTX 后台转换期间提前显示超限提示。保留直接预览上限，区分加载、显示 PDF 和预览失败。lint、渲染层类型检查和构建通过，隔离桌面实例验证了 40.3 MB PPTX 冷打开与 11 MB 无效 PPTX 的失败兜底。
- modified:
  - `src/renderer/src/components/workbench/WorkbenchPptxPreview.tsx`

### 16:58 | Codex

- done: Changed the updater title-bar failure badge from 失败 to 更新失败 for both error and unavailable. The active GitHub preview retry succeeded at 16:57:45; the exact transient failure was not retained.
- modified:
  - `src/renderer/src/components/Layout.tsx`

### 16:49 | Codex

- done: 总结页顶部模式切换恢复可用，切换模式或点击当前模式时返回对应主页，并保留辩论锁与 workbench 离开守卫
- modified:
  - `src/renderer/src/components/Layout.tsx`

### 16:48 | Codex

- done: Built the isolated GitHub RC updater client for Windows 1.3.9 with pinned v1.4.0-rc.1 tag and test trust only; 26 OTA checks and node TypeScript pass. Development package version remains 1.4.0.
- decision: Production stays on releases/latest with formal public key; preview uses separate cache and a Windows-only test-signed manifest. No commit or push of the local working tree.
- added:
  - `tests/ota/github-preview.test.ts`
- modified:
  - `electron.vite.config.ts`
  - `scripts/before-pack.cjs`
  - `src/main/updater/buildConfig.ts`
  - `src/main/updater/cache.ts`
  - `src/main/updater/checker.ts`
  - `src/main/updater/manifest.ts`

### 16:16 | Codex

- done: Generated the local production Ed25519 OTA key and verified a Windows NSIS 1.3.9 baseline with the correct public key. Development manifest remains 1.4.0.
- decision: Only the release public PEM is exempted from the ignore rule. Private key never enters the repository or package. No install, tag, push, or publish.
- added:
  - `build/update-public-key.pem`
- modified:
  - `.gitignore`
- unresolved: Owner encrypted backup; release assets and signed manifest; 1.3.9 trusted baseline to 1.4.0 live GitHub acceptance.

### 15:59 | Codex

- done: Bump MultiDeck to 1.4.0; pass 24 OTA tests, lint, production build and Windows x64 unpacked validation; read back full existing GitHub release installer and match GitHub digest.
- decision: No tag, push, publish or overwrite of installed 1.3.9; Windows installer build correctly gated by missing production update public key.
- modified:
  - `package.json`
- unresolved: Configure formal OTA key, generate signed release manifest and verify actual GitHub end-to-end update from a trusted earlier client.

### 13:16 | Daisy

- done: 应用内更新复审修复：历史写入被丢弃时拒绝更新退出；便携版只查看发布信息，不恢复或执行安装包；OTA 回归纳入可版本化测试配置，24 项通过；lint 与 node/web 类型检查通过。
- added:
  - `tests/ota/checker-runtime.test.ts`
  - `tests/ota/download-enospc.test.ts`
  - `tests/ota/history-save.test.ts`
  - `tests/ota/updater-core.test.ts`
  - `vitest.config.ota.ts`
- modified:
  - `src/renderer/src/App.tsx`
  - `src/renderer/src/store/appStore.ts`
  - `src/main/index.ts`
  - `src/main/updater/checker.ts`
  - `docs/design/in-app-update.md`
  - `docs/design/in-app-update-acceptance.md`
- unresolved: 正式公钥与发布演练、隔离 Windows NSIS 及便携包、macOS 实包升级仍待执行；日用安装与 Release 未动。

### 13:04 | Codex

- done: 修正应用内更新验收报告中测试公钥适用范围：区分开发态虚拟包第一轮进程内临时密钥与 --real 下载/A-B 实包准备第二轮公钥，并在总报告和各逐项报告中分别标注；复核无残留测试进程。
- context: 验收手册要求报告保留可审计证据且不得混用测试密钥结论；测试私钥未落盘，正式配置未包含测试密钥。
- modified:
  - `scratch/ota-lab/write-report.mjs`
  - `scratch/ota-lab/evidence/README.md`
  - `scratch/ota-lab/evidence/*.md`
- unresolved: Windows W01–W08 需在干净隔离 Windows 11 虚拟机执行；macOS M01–M05 需在隔离 Mac 执行。

### 12:51 | Codex

- done: 实现应用内更新完整功能（Release 检查、Ed25519 清单验签、流式下载与摘要校验、私有缓存恢复、Windows NSIS 静默交接与退出守卫、macOS DMG 打开、update:* IPC 与共享 UpdateModal、标题栏/设置/历史/工作台入口、签名与打包保护脚本、CLI 偏好保留）；通过 lint、双 tsc、production/package-test/dev-test 构建与 19 项 Vitest；开发态 CDP 场景 S01–S07、D01–D05、U01–U04 主要路径通过；构建并校验真实 NSIS A(9.8.0)/B(9.8.1) 与本地 --real 测试源。W01–W08 实包安装因无隔离 VM 且主机含真实安装与 2.2GB 数据而阻塞，M01–M05 平台不可用；逐项报告在 scratch/ota-lab/evidence/。
- context: 依据 docs/design/in-app-update.md、原型 docs/prototypes/in-app-update.html 与验收手册；使用临时测试密钥与本地 127.0.0.1:18761 源；未修改正式 Release，未提交/推送，未触碰真实用户数据；保留工作区其他任务（Agent 会话重命名、插件文档）改动。
- decision: 实包安装严格遵循验收手册隔离要求，不在日用主机用 MULTIDECK_INSTANCE 冒充；只完成 A/B 构建与签名/清单校验，W01–W08 标记阻塞并给出干净 VM 补测步骤；正式构建不含测试源/测试公钥，缺少 build/update-public-key.pem 时由 before-pack 阻止正式安装包发布。
- added:
  - `scripts/before-pack.cjs`
  - `scripts/sign-update.mjs`
  - `src/main/updater/buildConfig.ts`
  - `src/main/updater/cache.ts`
  - `src/main/updater/download.ts`
  - `src/main/updater/fileHash.ts`
  - `src/main/updater/http.ts`
  - `src/main/updater/manifest.ts`
  - `src/renderer/src/components/UpdateModal.tsx`
  - `src/shared/types/update.ts`
- modified:
  - `build/installer.nsh`
  - `electron-builder.yml`
  - `electron.vite.config.ts`
  - `src/main/cliIntegration.ts`
  - `src/main/index.ts`
  - `src/main/ipc/automationSession.ts`
  - `src/main/ipcHandlers.ts`
  - `src/main/services/AgentTaskService.ts`
  - `src/main/services/SubagentService.ts`
  - `src/main/updater/checker.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/App.tsx`
  - `src/renderer/src/components/AboutSection.tsx`
  - `src/renderer/src/components/HistoryDrawer.tsx`
  - `src/renderer/src/components/Layout.tsx`
  - `src/renderer/src/components/VersionOnboardingModal.tsx`
  - `src/renderer/src/components/ui/Modal.tsx`
  - `src/renderer/src/hooks/useUpdateState.ts`
  - `src/renderer/src/pages/SettingsPage.tsx`
- lesson(promoted): Vite dev 冷启动渲染转换在重建 build 配置后可能超过 90 秒；CDP 验收脚本应等待 180 秒并在每个场景前清理隔离 dev 实例数据目录，否则旧 updateCheckCache 会因检查节流停在 unavailable。
- unresolved: W01–W08 需在干净 Windows 11 x64 虚拟机（快照可回滚）按验收手册补测；M01–M05 需隔离 Mac；首个带清单正式版发布后复核 P04；正式发包前配置 build/update-public-key.pem。

### 12:28 | Codex

- done: 核验飞书商店应用/ISV 入驻条件、流程与费用，并更新插件设计文档和 TODO
- context: 用户是个人开发者且无企业。官方资料表明商店应用需要企业 ISV 主体，公开付费应用保证金 2 万元/应用；个人首期路线调整为自建应用 OAuth 验证与官方 CLI @larksuite/cli 过渡评估。
- decision: 正式飞书商店发布标记为缺少企业主体/ISV 资质的阻塞项，不作为当前个人开发者可承诺交付；设计文档同时保留历史飞书 URL 事实，但明确其已不是正式主路径。
- modified:
  - `docs/agent/agent-plugin-system-design.md`
  - `TODO.md`
- unresolved: 如需正式公开发布，需决定注册企业主体或寻找合作 ISV，并向飞书商务确认保证金退款条件与审核排期。

### 12:04 | Codex

- done: 完成 Agent 会话命名入口实施及主进程类型复核；补充跳过同时正在自动命名的会话保护
- modified:
  - `src/main/services/AgentSessionService.ts`

### 12:00 | Codex

- done: 在 Agent 历史抽屉和工作台重命名弹窗加入命名模型引导与未命名会话批量补齐，贯通 AgentSessionService、IPC 和 preload
- context: 批量只处理未设置 session_info 名称且有首条用户消息的会话；跳过当前正在编辑的会话
- decision: 模型未配置或从运行时模型目录不可解析时只显示设置入口；对话已有名称时不覆盖
- added:
  - `src/renderer/src/components/workbench/agent/AgentSessionNamingAction.tsx`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipc/agent.ts`
  - `src/shared/types/sessionNaming.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/components/RenameModal.tsx`
  - `src/renderer/src/components/HistoryDrawer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentOverlayHost.tsx`

### 11:27 | Codex

- done: 按最新反馈移除已有对话重命名能力，未配置模型时改为突出显示设置命名模型入口，并同步方案
- decision: 自动命名仅批量补齐未命名对话；无可用命名模型时隐藏所有命名动作，只显示直达设置的入口
- modified:
  - `docs/design/agent-session-renaming-entry-design.md`
  - `docs/prototypes/agent-session-renaming.html`

### 11:10 | Codex

- done: 按用户反馈重做 Agent 会话重命名原型，收敛为截图风格的单一玻璃弹窗与自动命名下拉菜单，并同步简化方案
- decision: 移除整页演示背景、状态选择器、卡片化 AI 区域和多阶段面板；仅保留自动命名入口及菜单项
- modified:
  - `docs/prototypes/agent-session-renaming.html`
  - `docs/design/agent-session-renaming-entry-design.md`

### 10:59 | Codex

- done: 设计 Agent 会话自动命名引导入口与批量命名交互，新增方案和可交互高保真原型并登记索引
- context: 自动命名现有能力仅覆盖 Agent 会话；保留工作区既有未提交改动
- decision: 仅 Agent 重命名弹窗展示 AI 区域；先引导配置模型，再提供单条生成和带范围确认的批量操作
- added:
  - `docs/design/agent-session-renaming-entry-design.md`
  - `docs/prototypes/agent-session-renaming.html`
- modified:
  - `docs/DOCS_INDEX.md`

### 10:57 | Antigravity

- done: 在设置页模型与供应商中实现逐模型真实对话连通性测试（支持单模型、供应商内、快速检测、默认模型集、全量并发探测、状态过滤、失败重试与脱敏错误诊断）
- decision: 复用 ModelRegistry.streamSimple 发真实最小对话探针而非仅查 /v1/models；对强制推理模型在收到首段文本或 >=16 字符思考 delta 后提前确认并中止流以兼顾兼容性与 Token 成本；全局并发上限 4、单供应商并发上限 2、单模型超时 20s；工具栏菜单采用锚定相对定位 z-popover 避免在 AgentSettingsDialog 弹窗内被 CustomDropdown z-30 遮挡。
- added:
  - `src/main/services/modelConnectivityService.ts`
  - `src/main/services/modelConnectivityService.test.ts`
  - `src/renderer/src/components/workbench/agent/AgentModelConnectivityParts.tsx`
- modified:
  - `src/shared/types/agentRuntime.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipc/agent.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`

### 10:52 | Codex

- done: 更新 OTA 开发交接、交互原型和 34 项本地验收手册。GitHub Release 实时正文经隔离浏览器复核；方案采用 Ed25519 清单、Windows NSIS 自动升级和 Mac 下载后打开 DMG。已运行附录测试源并核对签名、传输中断及损坏负例；未实施正式客户端或实包升级。
- added:
  - `docs/design/in-app-update-acceptance.md`
- modified:
  - `docs/design/in-app-update.md`
  - `docs/prototypes/in-app-update.html`
  - `docs/DOCS_INDEX.md`

### 10:42 | Codex

- done: 在 TODO.md 中新增插件系统首期（飞书）待开发事项
- context: 仓库已有 docs/agent/agent-plugin-system-design.md，但文档仍采用逐服务粘贴个性化 URL 的旧方案；历史对话已修正为 MultiDeck 注册中心应用 + 浏览器 OAuth，并明确需先注册飞书开放平台应用。
- modified:
  - `TODO.md`
- unresolved: 开发前需先修订插件设计文档中的飞书接入路径，并确认 MultiDeck 飞书开放平台应用注册与权限申请。

### 10:39 | Codex

- done: Add development plan heading to TODO.md
- modified:
  - `TODO.md`

### 10:38 | Codex

- done: 按用户要求将 TODO.md 压缩为单条 TODO list 格式
- modified:
  - `TODO.md`
- lesson: 用户偏好简洁的 TODO：用一条 - [ ] 记录事项、线索和结论，不展开成多段说明。

### 10:38 | Codex

- done: 查找暗黑模式设计文档与原型，并新建 TODO.md 记录待开发事项
- context: 检索 docs、DOCS_INDEX、Git 历史与会话记录后，只确认 docs/prototypes/dark-mode-prototype.html；dark-mode-spec.md 仅出现在原型模拟文件树中，并非真实文件。
- added:
  - `TODO.md`
- lesson: 仓库当前没有 TODO.md；用户要求记录待办时可在根目录新建，并把是否存在独立设计文档与已归档原型区分清楚。

### 10:26 | Codex

- done: 调研 MultiDeck 应用内更新，完成 Windows 与 macOS 发布方案及可交互 HTML 原型。隔离无头浏览器验证下载、延后重启、失败重试、手动更新与窄窗口。未改应用代码或运行安装器。
- added:
  - `docs/design/in-app-update.md`
  - `docs/prototypes/in-app-update.html`
- modified:
  - `docs/DOCS_INDEX.md`

### 10:20 | Antigravity

- done: 新增 PPTX 预览顶栏导出 PDF 功能：复用内置 pptxConvertService 高保真转换与缓存，采用选路径授权与原子落盘两阶段交互，默认路径落当前工作空间根目录并带底部轻提示胶囊
- modified:
  - `src/main/services/pptxConvertService.ts`
  - `src/main/ipc/workbench.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/workbench/WorkbenchPptxPreview.tsx`

## 2026-12-15

### 23:35 | Antigravity

- done: 为 Agent 面板历史按钮新增后台任务运行中旋转进度弧指示器及实时跨实例运行态同步（仅调整图标交互，不改历史弹窗）
- modified:
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/agent/AgentHistoryMenu.tsx`
  - `src/renderer/src/assets/index.css`

### 23:28 | Codex

- done: 修复总结面板新对话按钮误用批注图标的问题，改用 new_session 语义图标
- modified:
  - `src/renderer/src/components/WebviewCard.tsx`

### 23:17 | Codex

- done: 将 Agent 同目录排他写锁改为执行期文件与 Git 仓库调度，修复超时残留和无锁放行，隔离交叠 Shell 扫描的撤销归因。lint、两侧 tsc、构建、5 项 Vitest 及隔离 Electron 中真实 pi 工具和反序并行批次验收通过。
- decision: 审批策略不变。未知脚本允许并行，无法确认归属的扫描差异不进入自动撤销。文件等待超时 60 秒，取消与超时均返回错误。
- added:
  - `src/main/services/agentWriteCoordinator.ts`
  - `src/main/services/agentWriteCoordinator.test.ts`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/PermissionEngine.ts`
  - `src/main/services/agentFileChangeTracker.ts`
  - `src/main/services/SubagentService.ts`
  - `src/main/services/subagentTypes.ts`
  - `src/preload/index.ts`
  - `src/shared/types/agentRuntime.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `docs/agent/agent-subagent-dev-plan.md`
  - `docs/agent/agent-memory-design.md`
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`

### 22:54 | Codex

- done: 文档工作台终端「+」菜单移除工作区选择，改为直接列出 Codex/Claude Code/Pi/Antigravity 启动项；为四个 Agent 接入官方品牌图标并替换标签栏、全部标签菜单和自由工作台二级菜单中的通用机器人图标
- context: 用户反馈文档工作台终端菜单仍显示工作区列表，且四个 Agent 使用同一个 smart_toy 图标；通过 TerminalPaneHost.supportsWorkspacePicker 区分自由工作台与文档工作台两种菜单形态
- decision: 自由工作台保留工作区行 + 悬停 Agent 二级菜单；文档工作台（KB host）隐藏工作区选择，直接用 Agent 列表在当前工作区启动；品牌图标独立放在 assets/agents，经 AgentBrandIcon 内联彩色 SVG
- added:
  - `src/renderer/src/assets/agents/codex.svg`
  - `src/renderer/src/assets/agents/claude-code.svg`
  - `src/renderer/src/assets/agents/pi.svg`
  - `src/renderer/src/assets/agents/antigravity.svg`
  - `src/renderer/src/assets/agents/index.ts`
  - `src/renderer/src/components/pane-surfaces/terminal/AgentBrandIcon.tsx`
- modified:
  - `src/renderer/src/components/pane-surfaces/terminal/TerminalPaneContent.tsx`
  - `src/renderer/src/components/pane-surfaces/terminal/terminalHostContext.ts`
  - `src/renderer/src/components/workbench/panels/terminal/kbTerminalPanelStore.ts`
- lesson(promoted): 终端菜单的宿主差异应走 TerminalPaneHost 能力字段（supportsWorkspacePicker），不要用 kbCompactHeader 之类视觉 prop 判断；Agent 图标用 24 网格/收紧 viewBox 的官方彩色 SVG 内联，保证 13-15px 下与相邻图标视觉平衡

### 22:23 | Antigravity

- done: 优化浏览器面板下载交互（方案 A）：主进程状态跃迁即时推送与进度节流分离、修复 PDF 查看器缓存秒下无反馈及 blob 弹窗/另存为监听冲突，渲染层拆分紧凑反馈卡与完整历史列表并增加完成动效、未读提示与短时重复下载标识
- modified:
  - `src/shared/types/browserDownloads.ts`
  - `src/main/services/BrowserDownloadService.ts`
  - `src/main/ipc/browser.ts`
  - `src/preload/index.ts`
  - `src/main/webviewManager.ts`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/pane-surfaces/web/browserDownloadsStore.ts`
  - `src/renderer/src/components/pane-surfaces/web/BrowserDownloadsButton.tsx`
  - `src/renderer/src/components/pane-surfaces/web/BrowserAddressBar.tsx`
  - `src/renderer/src/components/workbench/KbBrowserSurface.tsx`
  - `src/renderer/src/components/free-workbench/content/FreeWebPaneContent.tsx`
- lesson(promoted): Chromium PDF 查看器因文档已在缓存中，点击内置下载按钮(CR-ICON-BUTTON#save)后常在 60-190ms 内直接触发 done('completed')；主进程若统一对所有事件做 200ms 节流且渲染层只监听 progressing，会导致首次下发即 completed 而完全静默。下载状态跃迁(开始/终态)必须即时推送，渲染层单例需处理 instant-completed 跃迁，并用 useLayoutEffect 测量非零 anchorRect 防止首次挂载空 ref 漏弹与隐藏宿主误弹。

### 18:58 | Codex

- done: 修复 Magpie 端口/接口地址修改保存后不生效：动态读取并重注册持久化地址、同步目录与活跃会话模型、防止旧端点异步抓取回写
- context: 根因是 pi provider composition 中 extension baseUrl 优先于 models.json，原实现始终以硬编码 3425 重注册并用于目录抓取
- decision: 保留 models.json 作为 Magpie override 持久化载体；Magpie 与自定义网关共用动态地址绑定与刷新收敛
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/customGatewayProvider.ts`
  - `.memory/KNOWLEDGE.md`

### 17:46 | Codex

- done: 统一 Guest 预加载的 userAgentData 基础字段，按浏览器原生请求和权限返回高熵信息。通过 lint、两侧类型检查、构建、32 组模拟回归及隔离 dev Webview 普通页和受限页实测。
- modified:
  - `src/preload/guest.ts`

### 17:38 | Codex

- done: 版本号 bump 至 1.3.9，并基于当前工作区源码重新构建 Windows NSIS 安装包
- context: pnpm run build:win:nsis 成功；产物 dist/MultiDeck Setup 1.3.9.exe 为 143666199 字节，SHA256 DB0EDFD49FD0DA07386E04110ECD89AB0D9FAF943D85A52C38D677A3D80618B7；构建时间 2026-12-15 17:38 +08:00。工作区原有未提交改动未纳入本次操作。
- modified:
  - `package.json`

### 17:36 | Codex

- done: 在 Chrome 和隔离于安装版的开发分区实测 Gemini Neon 拒答，对照 Guest、Client Hints、原生 Webview 与 Hydrogen，确认一次 Google HTTP 200 响应含页面完整拒答。保留脱敏测试记录，未改产品或网络配置。
- added:
  - `scratch/neon-probe.cjs`
  - `scratch/neon-results-2026-12-15.csv`

### 17:26 | Antigravity

- done: 实现工作台文件树三层可见性模型（模式 B）：将 .gitignore 与文件树显隐解耦，PDF/Word/PPT 与被忽略业务目录置灰显示，工程依赖/缓存/构建/Git 元文件默认归入可一键切换的隐藏项并支持单层懒加载
- decision: 采用模式 B 三层过滤：Tier 1 永久隐藏（.git/.trash/.multideck 内部状态/OS 垃圾），Tier 2 默认隐藏并可在工具栏切换置灰显示且走 workbench:read-directory 单层懒加载（含 pyvenv.cfg 零额外 syscall 检测），Tier 3 始终可见（命中 .gitignore 时置灰）；全文/标签/双链索引继续跳过被忽略文件，文件名搜索与快速打开保留 Tier 3 忽略文档。
- added:
  - `src/main/services/workbenchVisibility.ts`
  - `src/main/services/workbenchVisibility.test.ts`
- modified:
  - `src/shared/types/workbench.ts`
  - `src/main/services/workbenchService.ts`
  - `src/main/ipc/workbench.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/store/workbenchRepoPool.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/WorkbenchQuickOpenModal.tsx`
  - `src/renderer/src/components/workbench/files/WorkbenchSearch.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposerEditor.tsx`
  - `src/renderer/src/components/workbench/workbenchWikiLinks.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/wikiLinkResolution.ts`
  - `src/renderer/src/components/workbench/WorkbenchWorkspaceSettings.tsx`
- lesson(promoted): 打开显示隐藏项后 fileTree 会包含 Tier 2 节点，因此 flattenSortedFiles、collectFileIndex、Agent @ 提及、目录 key 收集与双链索引构建必须显式跳过 node.isHiddenItem；刷新树时需对已展开的 lazyChildren 目录暂存已有 children 并在后台重拉以防闪烁。

## 2026-12-12

### 23:45 | Codex

- done: 修复 macOS GitHub Actions 构建的 Node 堆 OOM
- context: arm64/x64 两个 job 均在 electron-vite renderer build 达到约 2GB 堆上限后 exit 134
- decision: 在 workflow job env 设置 NODE_OPTIONS=--max-old-space-size=4096
- modified:
  - `.github/workflows/build-macos.yml`

### 23:37 | Codex

- done: 新增 macOS DMG 的 GitHub Actions 双架构构建 workflow
- context: 验证期保持未签名；需在 macOS 上生成 gitignored 的 logo.icns 与 tray icon
- decision: 使用 macos-15（arm64）与 macos-15-intel（x64）矩阵，按架构分 runner 构建，避免跨架构原生依赖缺失；workflow_dispatch 手动触发
- added:
  - `.github/workflows/build-macos.yml`

### 21:53 | Antigravity

- done: 将 Markdown 行内代码从自定义 inlineCode 容器节点迁移为标准 code style Mark (inclusive: false)
- decision: 按方案 B 放弃 inlineCode 容器节点与输入路径逃逸窗口，改为覆写 BlockNote code style mark（inclusive: false, code: true, spellcheck=false，禁用原生 input/paste rules 由 mcInputRules/pasteWiring 接管）；editorFacade.getInlineFormatState 对非空选区补 rangeHasMark 弥补 getActiveStyles() 在右端点返回 false 的行为
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/inputRules.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/pasteWiring.ts`
  - `src/renderer/src/components/workbench/markdown/api/facadeTypes.ts`
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/inputRules.test.ts`
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.test.ts`
  - `src/renderer/src/components/workbench/markdown/harness/schemaParity.test.ts`
  - `src/renderer/src/components/workbench/markdown/harness/endToEnd.test.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/pasteWiring.test.ts`
  - `src/renderer/src/components/workbench/markdown/api/probe.test.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/pmTextModel.test.ts`
  - `src/renderer/src/components/workbench/markdown/consumers/footnoteState.test.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/pureLogic.test.ts`
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
- lesson(promoted): BlockNote getActiveStyles() 在非空选区仅读 $to.marks()，对于 inclusive: false 的 code mark 右边界会漏判激活态，需结合 doc.rangeHasMark(from, to, codeMark)

### 20:24 | agent

- done: 收窄行内代码逃逸窗口的失效按键：仅导航/编辑键（方向键/Home/End/PageUp/PageDown/Backspace/Delete/Escape/Enter）清窗口，修饰键与输入法键（Shift/CapsLock/Process/IME/Dead）不再清窗口；补回归用例
- context: 生产真实编辑器运行时探针显示窗口与回车路径正常；生产同款 schema+扩展的隔离克隆也能逃逸，差异只剩 React 视图/UX 插件族层
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/inputRules.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/inputRules.test.ts`
- lesson(promoted): 行内代码逃逸窗口的失效条件必须用按键白名单，不能用 key.length>1 启发式：闭合后下一个字符常需 Shift 或走输入法，修饰键/输入法键 keydown 会提前清窗口，字符又落进代码里，表现为间歇复现
- unresolved: 逃逸窗口在 React 视图 + UX 插件族下的间歇失效尚未在隔离环境复现；生产探针仍挂在运行实例上（重载即失效），复现时可读 window.__mcDebug

### 20:05 | agent

- done: 选区整块高亮扩展到高亮块（callout）与表格（table）：callout 整卡染色并抑制块内文字级选区；表格单元格填充选区色 + 整表 1.5px 蓝色外框，与用户给定的参照观感一致
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/selectionHighlight.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/selectionHighlight.test.ts`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
- lesson: BlockNote 表格块的内容类型是 table，单元格用元素选择器 td/th 命中比依赖主题 class 名（PlaygroundEditorTheme__tableCell）稳健；整表选中观感=td 铺 linear-gradient 底色 + table 加 outline，同时必须把 td 内 ::selection 置透明，否则字形碎块会盖在整块底色上

### 20:03 | agent

- done: 修复行内代码转换后继续键入落进代码内部的问题：保留 content:'plain' 可进入编辑，新增逃逸窗口（handleTextInput 显式插入点 + appendTransaction 搬移 IME 文本 + mousedown/导航键失效）
- decision: 不做成原子节点（保留点击进代码逐字编辑，对齐飞书行为），用一次性逃逸窗口；真实浏览器 CDP 探针验证 6 场景全通过
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/inputRules.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/inputRules.test.ts`
- lesson(promoted): inlineCode 是 content:'plain'（PM text*，非原子）：节点之后与代码内容末尾在 DOM 同一视觉位置，PM selectionToDOM/beforeinput 一律 bias -1 归属为内部末尾，手工改 DOM 选区无效，只能在输入路径显式指定插入点
- unresolved: markdown harness e2e 26 个用例因 scratch/markdown-inventory/corpus 语料缺失而失败（环境既有，与本次改动无关）

### 19:56 | agent

- done: 选区整块高亮补齐：代码块行号槽 .mc-codeblock-gutter 自带不透明底色导致选中时留白，改为选中期透明；图片块（customImage）加入整块白名单并用 [data-mc-image-src]::after 覆盖层染色；插件由 inlineChipSelection 更名为 selectionHighlight（含 hr/公式块/代码块/图片块）
- context: vitest selectionHighlight.test.ts 8/8；headless Chrome 探针确认行号槽与图片覆盖层生效；tsc web 仅剩用户并行编辑中的 inputRules.ts 3 处报错，与本次改动无关
- added:
  - `src/renderer/src/components/workbench/markdown/plugins/selectionHighlight.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/selectionHighlight.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/plugins/index.ts`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/wikiLinkRuntime.ts`
- removed:
  - `src/renderer/src/components/workbench/markdown/plugins/inlineChipSelection.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/inlineChipSelection.test.ts`
- lesson: 给块级元素铺设选区底色时，块内部自带不透明底色的子元素（代码块行号槽 .mc-codeblock-gutter、图片本体）会吃掉父级底色，必须逐层补规则；图片这类替换元素只能用 position:absolute 的 ::after 覆盖层染色

### 19:45 | agent

- done: 行内 chip 选中态改为整块底色高亮（替代文字级 ::selection 碎块）：新增 plugins/inlineChipSelection decoration 插件（选区命中的 wikiLink/inlineEquation 原子节点打 mc-inline-chip-selected class）+ bnTheme.css 选中底色规则；还原上一版的 select-text 为 select-none
- context: chip 内部保持 select-none 抑制文字级底色，整块底色由 decoration class 驱动；vitest markdown 全量 61/63 文件通过，irRoundtrip/endToEnd 的 4 个语料文件（scratch/markdown-inventory/corpus）本机缺失属既有环境缺口
- added:
  - `src/renderer/src/components/workbench/markdown/plugins/inlineChipSelection.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/inlineChipSelection.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/index.ts`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/nodes/wikiLinkRuntime.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/inlineEquationInline.tsx`
- lesson: PM 的节点装饰 class 经 patchAttributes 以 classList 增删（prosemirror-view 源码实证），不会覆盖节点视图自带 class；行内原子 chip 的『选中』语义只能由 decoration 投影实现（CSS 无法感知节点是否落在选区内），原生 ::selection 在 contenteditable=false + user-select:none 上不会绘制

### 19:35 | agent

- done: 修复 Markdown 编辑器内双向链接 chip 与行内公式 chip 选中时无选区背景高亮的问题：两个 chip 均为 contenteditable=false 的 inline atom，user-select:none（wikiLink 自带 select-none，行内公式继承 workbench 根容器 select-none）会让 Chrome 跳过 ::selection 绘制，改为显式 select-text
- context: workbench 根容器 WorkbenchPage 带 select-none；验证方式：headless Chrome 探针（祖先 none + contenteditable + atom>chip 嵌套）+ eslint + tsc web + pnpm run build 通过
- modified:
  - `src/renderer/src/components/workbench/markdown/nodes/wikiLinkRuntime.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/inlineEquationInline.tsx`
- lesson: contenteditable 内的非编辑原子节点（contenteditable=false/atom inline）不享受『可编辑正文强制可选』的浏览器豁免：祖先 select-none 会让其选区背景完全不绘制；需要在这些原子节点上显式 user-select:text（Tailwind select-text）。headless Chrome（--headless=new --screenshot）配合页内 Selection API 可复现并验证该类选区绘制问题

### 19:32 | agent

- done: 修复 workbench markdown 空表格源码/预览往返丢行 bug：isTableRowDivider 允许零连字符，导致全空行被误判为分隔行
- decision: 只改解析层 isTableRowDivider（GFM 要求分隔单元格至少一个连字符），保留尾随空白容忍；inputRuleLogic.isTableRowDividerInput 同源缺陷未在本次改动范围
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irParse.ts`
  - `src/renderer/src/components/workbench/markdown/core/irSyntax.test.ts`
- lesson(promoted): isTableRowDivider 扫描中 while(line[j]==='-') 可匹配零次，全空行 |  |  | 会被判为分隔行；assembleTables 遇分隔行只标前一行为表头并丢弃该行，于是空表格往返后只剩表头，后续在表头上新建的行又被逐行误标表头（每行后都输出分隔行）。判定分隔行必须要求每个单元格至少一个 -
- unresolved: inputRuleLogic.ts 的 isTableRowDividerInput 存在同样的零连字符缺陷（键入全空行+空格会被判为分隔行），待用户确认是否一并修复

### 19:18 | Antigravity

- done: 完成 Markdown 粘贴与最小转义 P0+P1 综合治理：补齐 inlineCode/sup/sub/highlight 的 HTML parse 规则及 divider/image/code mark 到 IR 的桥接；将双链([[note]])、文件嵌入(![[file]])、callout、==高亮==、行内代码、图片、分隔线、标题/列表/引用/GFM与HTML表格等显式 Markdown 语法统一纳入 irParse 粘贴直通链，并对未命中语法的普通纯文本关闭 BN plainTextAsMarkdown 以防尖括号标签被吞与下划线误转斜体；将 irSerialize escapePlainText 收窄为最小上下文转义（消除常规 [0]/Promise<T>/C:\path/~100/2*3/A&B 变数字实体与冗余反斜杠）并补齐 GFM 表格单元格 \| 转义与 [[doc|alias]] 保护
- decision: analyzeMarkdownPaste 刻意不把 _/__ 作为纯文本触发器，且与 GFM 表格分列同步豁免 [[doc|alias]] 内竖线；既有 Lexical A 类过度实体断言在 irLossy/irSyntax 中正式晋级
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/scriptInlines.tsx`
  - `src/renderer/src/components/workbench/markdown/core/pasteLogic.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/pasteWiring.ts`
  - `src/renderer/src/components/workbench/markdown/core/irSerialize.ts`
  - `src/renderer/src/components/workbench/markdown/core/irParse.ts`
  - `src/renderer/src/components/workbench/markdown/core/irLossy.test.ts`
  - `src/renderer/src/components/workbench/markdown/core/irSyntax.test.ts`
  - `src/renderer/src/components/workbench/markdown/core/pasteLogic.test.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/pasteWiring.test.ts`
- lesson(promoted): Markdown 粘贴必须将显式语法走自研 irParse 直通，同时对未命中语法的普通纯文本对 BlockNote defaultPasteHandler 关闭 plainTextAsMarkdown，否则普通文本里的尖括号泛型/HTML片段会被 DOMParser 吞掉、下划线标识符会被误转斜体，且无歧义字符经 escapePlainText 最小上下文转义收窄后可消除 &#91;/&#60;/多余反斜杠噪音
- unresolved: 59 个非语料库 Markdown 测试文件共 1313 个单测全绿、tsc/lint/build 通过；桌面端 Electron 实机粘贴各类文本/HTML 片段待在 pnpm run dev 中复验

### 19:16 | agent

- done: 移除 markdown 编辑器 slash 菜单中的 Mermaid 图表入口
- context: 用户要求 slash 命令菜单不再提供创建 Mermaid 选项；代码块内 language=mermaid 渲染能力保留
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenuAssembly.test.ts`

### 19:12 | Antigravity

- done: 屏蔽工作台块级 LaTeX 公式块选中时的内部逐字选区样式，保留整卡高亮与隐藏 contentDOM 同步契约
- context: 选中整块 equationBlock 时，index.css 中的 .wb-reader-canvas ::selection 会对 KaTeX 渲染节点绘制蓝色碎块底色
- decision: 在 bnTheme.css 中对 .mc-equation-block > :not(.mc-equation-hidden-source) 设置 user-select:none 并将 .wb-reader-canvas .mc-bn-root .mc-equation-block *::selection 设为 transparent（保留 .mc-equation-hidden-source 可选同步与行内公式原生选区）；equationBlock.tsx 的空态/KaTeX/错误回退容器补齐 contentEditable={false}
- modified:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/nodes/equationBlock.tsx`
- lesson: 屏蔽块级原子/自定义渲染块内部的 ::selection 碎块底色时，CSS 特异性必须压过暗色画布的 [data-reader-theme='dark'] .wb-reader-canvas ::selection（0,2,1），且 user-select:none 需用 :not(.mc-equation-hidden-source) 避开 ProseMirror contentDOM

### 19:02 | Antigravity

- done: 重构 Markdown LaTeX 公式编辑交互：移除块级公式 SourceBlockWithPreview（meta.hasPreview）与旧重复弹窗，统一块级与行内公式到图 1 风格就地编辑卡片（Enter 换行、Ctrl/Cmd+Enter 确定、外点自动保存、Esc 取消），块级公式支持单击选中、Enter 下方新建段落、Backspace/Delete 直接删整块与方向键移出
- added:
  - `src/renderer/src/components/workbench/markdown/nodes/equationEditBus.ts`
- modified:
  - `src/renderer/src/components/workbench/WorkbenchEquationEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchSourceToolbar.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/core/blockSelection.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/blockSpecs.test.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/equationBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/inlineEquationInline.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/index.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/pluginSet.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/toolbar/WorkbenchToolbar.tsx`
- removed:
  - `src/renderer/src/components/workbench/markdown/plugins/equationInteractions.tsx`
- lesson: BlockNote 0.57 SourceBlockWithPreview（meta.hasPreview）会把单击硬编码为弹层且劫持 Enter；需要块级选中/换行/删块语义的预览块应直接用自定义 React NodeView + blockSelection.ts，并隐藏保留 contentRef 维持 content:plain 与撤销历史契约

### 18:58 | Antigravity

- done: 修复 Markdown 链接交互三项缺陷：禁用 BlockNote 内置 link 扩展以消除直接左键打开系统浏览器及 autolink 嵌套损坏（改为 mcLink 接管 HTML <a> 解析、Ctrl/Cmd+点击应用内打开）；复制/剪切单链接选区时清空残缺 blocknote/html 切片并重建标准 markdown/HTML，链接内粘贴按起止/全选预处理避开嵌套；新增 mcLink 首尾 Backspace/Delete 边界逃逸使行首链接按退格可正常删除换行
- decision: 复制/剪切单个 mcLink 内选区时调用 clearData() 清除残缺 open-slice blocknote/html，改由 markdownlink/barelink 与 parseMcLinkHTML 通道无损还原
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/workbench/markdown/core/pasteLogic.ts`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/index.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/linkEditLogic.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/linkInteractions.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/pasteWiring.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/linkEditLogic.test.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/pasteWiring.test.ts`
- lesson(promoted): BlockNote 0.57 自定义 styled inline 替代内置 link 时必须通过 disableExtensions:['link'] 禁用内置 link 扩展，否则其 autolink/handleClickLink 仍会运行并制造嵌套空 href 链接与直接左键 window.open；同时 createInlineContentSpec 的 Backspace 快捷键会吞掉 parentOffset===0 的退格，需在 capture 阶段做选区边界逃逸
- unresolved: 桌面端 Electron 实机交互（Ctrl+点击应用内打开、复制粘贴、行首 Backspace 删换行）待在 pnpm run dev 中手动复验

### 17:18 | claude-code

- done: 收尾强化链接交互：就地编辑应用时以输入框 DOM 值归一 URL（避免受控 state 与 IME/程序化输入滞后导致写回截断）；实机复验粘贴链接一次生成 mcLink、链接末尾单次 Enter 分块、悬停工具条就地编辑输入框出现且不再弹第二个弹层。
- context: CDP 实机验证期间用未命名笔记做隔离探针，测试后已关闭并删除临时笔记；论文文档保持 38313 字符、无 hover-edit/测试标记/悬停残留。
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/linkInteractions.tsx`
- lesson(promoted): CDP Runtime.evaluate 的 JS 表达式经 bash 双引号传入时，PM 的 $from/$to 会被 shell 变量展开成空值并报 Unexpected token '.'；含 $ 的表达式必须用单引号或写入文件后传参。
- unresolved: 完整 vitest.config.markdown.ts 套件仍有 26 个既有 ENOENT 失败（scratch/markdown-inventory/corpus 语料缺失），与本次改动无关。

### 17:08 | claude-code

- done: 修复 Markdown 链接交互族：Ctrl/Cmd+点击被 NodeSelection 守卫拦截、粘贴 [label](url) 被裸链链拆散并转义方括号、复制链接文字丢失 href、悬停工具条定位跳动、链接末尾 Enter 需按两次；悬停工具条改为就地编辑（不再弹第二个 URL 弹层），并新增移除链接与 mcLink 外部 HTML 导出。
- context: 用户连续反馈链接相关的五个交互问题；通过 CDP 实机验证 Ctrl+点击打开、markdown 链接粘贴、复制载荷与悬停工具条，实机测试产生的临时链接段落已撤销/删除（含 masters-thesis 文档的误写修复，最终无测试残留）。
- decision: 复制兜底不依赖 getSelectedMarkdown（脚注定义会带 [^id]: 前缀），改为选区完全落在单个 mcLink 内时用链接节点重建 markdown + <a href>；Enter 修复采用捕获阶段迁移选区、不拦截事件，让同一次按键继续走 BlockNote 块拆分快捷键；悬停编辑复用工具条自身而不是 MarkdownUrlInputPopover。
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/linkInteractions.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/linkEditLogic.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/linkEditLogic.test.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/pasteWiring.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/pasteWiring.test.ts`
  - `src/renderer/src/components/workbench/markdown/core/pasteLogic.ts`
  - `src/renderer/src/components/workbench/markdown/core/pasteLogic.test.ts`
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/icons/AppIcon.tsx`
- lesson(promoted): context-menu-animate 的 keyframes transform 会覆盖 portal 元素的 inline translate(-50%,-100%)，浮动定位元素复用该类会先出现在错误位置再跳到目标位置；需要居中/翻转锚定的浮层不要带这个动画类。
- lesson(promoted): BlockNote/Tiptap 的 splitBlock 在选区父节点是 inline（mcLink）时直接 bail；在捕获阶段把选区迁移到链接外并放行同一 keydown，可让 BlockNote 自己的 Enter 快捷键完成分块，无需手写 splitBlock。
- lesson(promoted): BlockNote 自定义 inline 若未提供 toExternalHTML，复制链路的外置 text/html 会丢掉 href；链接复制还应对行内部分选区做节点级 markdown 兜底，粘贴链再按 markdownlink 还原。
- lesson(promoted): 裸链粘贴链必须先跳过 blocknote/html 内部载荷：否则 [label](url) 的 text/plain 会被拆成裸链，方括号留在文本中并被序列化为 &#91;…&#93;。
- unresolved: 完整 vitest.config.markdown.ts 套件仍有 26 个既有 ENOENT 失败（scratch/markdown-inventory/corpus 语料缺失），与本次改动无关；悬停工具条就地编辑与链接末尾 Enter 的最终交互未在用户正在编辑的桌面实例上复验，核心逻辑已有单测覆盖。

### 14:50 | Codex

- done: 推送打包优化 commits 到 origin/main 并将 137MB 新安装包以 MultiDeck.Setup.1.3.8.exe 覆盖上传到 v1.3.8 release 资产
- context: v1.3.8 release 资产命名使用点号形式 MultiDeck.Setup.1.3.8.exe 而 electron-builder 本地产物为空格形式 MultiDeck Setup 1.3.8.exe，上传前需复制改名保持链接稳定

### 14:34 | Codex

- done: 安装包体积优化：151MB -> 137MB。electron-builder.yml 新增 electronLanguages 裁剪(仅留 en-US/zh-CN)与平台级 win.files/mac.files 排除跨平台原生二进制(koffi/monio-napi)
- context: v1.3.8 安装包因 Electron42->45、koffi 20 平台二进制、mermaid 引入膨胀到 151MB
- modified:
  - `electron-builder.yml`
- lesson(promoted): electron-builder v26 files 配置三重陷阱：1) normalizeFiles 把全局 files 的对象后字符串折叠进对象 filter，导致全局 node_modules 排除完全无效；2) 平台级 files 全为排除项时主匹配器退化为 **/* 打包整个仓库，必须保留 package.json 正匹配；3) createFilter 对排除模式不做目录 partial 匹配，/** 结尾排除不了目录，需用 {,/**} brace 形式且 minimatch 中间 ** 段不参与 full match

### 13:18 | Codex

- done: 发布收尾：main 推送 7 个主题分组提交（2ddb0bc1..65690475）；v1.3.8 tag 强移至 65690475；重新构建 NSIS 安装包并以 MultiDeck.Setup.1.3.8.exe（158MB）clobber 覆盖上传至 prerelease，远端 sha256 与本地一致（381cb5ff）；构建与上传期间 release 中的两个 dmg 资产也被外部重建更新
- context: v1.3.8 prerelease 现指向 65690475，包含当日全部 6 个主题功能
- lesson(promoted): 本机直连 github.com 443 不通但 api.github.com 可达，git smart-HTTP 推送需经本地代理：git -c http.proxy=http://127.0.0.1:7897 push（不改仓库配置）；gh 上传大资产用 HTTPS_PROXY 环境变量，158MB 经代理约 15 分钟

### 12:47 | Codex

- done: 将全部未提交改动按主题分组为 6 个提交：Gemini Canvas 直取提取、文件树定位与 tooltip、脚注摘要渲染、HTML 注释可编辑内联、代码块 HTML 预览与文件嵌入、memory 日志；跨主题共享文件（workbenchStore/irBlockNote/WorkbenchFileTree）按 hunk 拆分提交
- context: worktree 起始态为 44 个修改文件 + 10 个未跟踪路径、1852+ 行插入，全部源自 12-12 当天的 6 个会话主题
- lesson(promoted): 分组提交跨主题共享文件的可行路径：node execFileSync 捕获 git diff 字节流（避免 PowerShell 管道重编码破坏 UTF-8 与换行），按 hunk header 声明行数精确切分后用 git apply --cached --recount 部分暂存，先提交主题 A 的部分 hunk、再整体 add 主题 B 的余量，可免去第二份手工 patch

### 12:16 | Antigravity

- done: 修复外部文件嵌入（![[path]]）的图标溢出、默认高度过小以及与 Markdown 代码块样式对齐问题
- decision: 外部 HTML 文件嵌入采用 HTML_EMBED_DEFAULT_HEIGHT=480 兜底（防止主进程未重启或网页阻断桥接脚本时卡在 180px），并将嵌入卡片头部与只读代码网格对齐 .mc-codeblock 视觉
- modified:
  - `src/renderer/src/components/workbench/htmlPreview/htmlPreviewUtils.ts`
  - `src/renderer/src/components/workbench/htmlPreview/index.ts`
  - `src/renderer/src/components/workbench/htmlPreview/HtmlPreview.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/fileEmbedBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlockHtml.test.ts`
- lesson: WorkbenchDocumentIcon 对非 Markdown/图片文件会委托给基于 img 的 FileTypeIcon，后者不消费 size prop，调用方必须显式传入宽高类（如 w-3.5 h-3.5）或 CSS 约束 img 宽高，否则 SVG 会按固有尺寸溢出破坏布局

### 12:16 | Codex

- done: 修正文件树定位的侧栏展开链路：树在侧栏收起时卸载、看不到 pendingTreeReveal，展开职责改由常驻 pane 宿主（WorkbenchPage / FreeFilePaneContent）承担，树只在挂载后消费；同时按用户要求右键菜单保留「在资源管理器中定位」，与「在文件树中显示」并存
- modified:
  - `src/renderer/src/pages/WorkbenchPage.tsx`
  - `src/renderer/src/components/free-workbench/content/FreeFilePaneContent.tsx`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
- lesson(promoted): 跨组件定位类协作的职责切分：可见性控制（侧栏展开）必须放常驻宿主，树内行为（展开祖先/滚动/闪烁）放消费端——卸载组件管不了自己的挂载前提

### 12:11 | Antigravity

- done: 实现 Markdown ![[path]] 外部文件引用与内嵌渲染能力：HTML 走 workbench-file:// 沙盒渲染（原生加载相对静态资源、自动高度/折叠滚动/全屏预览），代码文件走视口惰性读取 + 行号范围切片（#L10-L45）+ Prism 高亮只读卡片，支持 ![[ 补全与 mtime 局部自动刷新
- decision: 独占一行的 ![[target]] / ![[target#L10-L45]] / ![[target|display]] 解析为独立 fileEmbed 块；外部 HTML 通过 workbench-file://?workbench-embed=1 注入轻量桥接脚本并保持无 allow-same-origin 沙盒；视口惰性槽（registerLazyViewportSlot）与 htmlPreviewScheduler 共享 rAF 批次，防止长文档打开时并发读盘
- added:
  - `src/shared/utils/workbenchHtmlEmbed.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/fileEmbedUtils.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/fileEmbedBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/fileEmbed.test.ts`
- modified:
  - `src/main/index.ts`
  - `src/renderer/src/components/workbench/htmlPreview/htmlPreviewUtils.ts`
  - `src/renderer/src/components/workbench/htmlPreview/htmlPreviewScheduler.ts`
  - `src/renderer/src/components/workbench/htmlPreview/HtmlPreview.tsx`
  - `src/renderer/src/components/workbench/htmlPreview/HtmlPreviewLightbox.tsx`
  - `src/renderer/src/components/workbench/htmlPreview/index.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/index.ts`
  - `src/renderer/src/components/workbench/markdown/core/irTypes.ts`
  - `src/renderer/src/components/workbench/markdown/core/irParse.ts`
  - `src/renderer/src/components/workbench/markdown/core/irSerialize.ts`
  - `src/renderer/src/components/workbench/markdown/core/irVisibleText.ts`
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/workbench/markdown/core/inputRuleLogic.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/inputRules.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/wikiLinkTypeahead.tsx`
  - `src/renderer/src/components/workbench/markdown/api/facadeTypes.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/pmTextModel.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/annotationFootnoteExport.ts`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`

### 12:09 | Codex

- done: Gemini Canvas 插图引用格式改造：HTML 插图从 [查看完整 HTML 插图](百分号编码链接) 改为 Obsidian 嵌入双链 ![[工作区根相对路径.html]]（原样 Unicode 不编码）；标准 Markdown 图片路径改最小转义；顺带修复嵌套目录文档的 HTML 资产落盘缺 dir 前缀会错落到工作区根的 bug（writeTextFile 工作区根相对 vs saveImage 按文档路径推导，两套前缀解耦为 ioAssetsPrefix/wikiPrefix/docPrefix）。已生成测试文档批量转换完毕
- modified:
  - `src/renderer/src/utils/geminiCanvasArtifact.ts`
  - `src/renderer/src/store/workbenchStore.ts`

### 12:09 | Codex

- done: Markdown 图片新增文件树定位：悬停工具条新增「在文件树中显示」入口；右键菜单在保留「在资源管理器中定位」的同时新增「在文件树中显示」；定位经 store.pendingTreeReveal 一次性消费态由本 pane 文件树执行（展开侧栏/祖先、切出搜索标注模式、滚动居中并闪烁 1.7s），目标缺失时补 loadFileTree 再判失败并置 error banner
- decision: 定位用 store pending 消费态而非 window 事件：侧栏收起时文件树未挂载，事件会丢失；store 按 pane 路由天然隔离多 pane（含同 vault 双开）
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/imageInteractions.tsx`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
  - `src/renderer/src/assets/index.css`
- lesson(promoted): 树内 DOM 查询必须限定本树容器 ref（treeBodyRef），document 裸查在自由工作台同 vault 双开时会命中另一棵树

### 11:49 | Codex

- done: 文件树长文件名 hover 截断感知 tooltip
- modified:
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`

### 11:46 | Codex

- done: Gemini Canvas 存为文档改造为 DOM/CDP 直取提取：页内脚本抓主框架正文占位符 HTML（引用 sup→@@MCCITE@@、表格→@@MCTABLE@@、插图→@@MCFIG@@），主进程 CDP flatten auto-attach 钻跨域 OOPIF 抓 5 个插图完整 HTML；Base64 图片落盘为 assets/<文档名>/ 资产（魔数嗅探 mime，png 壳内常为 jpeg），插图 HTML 存为 .html 资产，Markdown 只留链接；正文经 Turndown 转规范 GFM，引用重编号为脚注+参考来源区块。真实 canvas 端到端验收通过：76KB markdown、85 条引用脚注、2 个表格、5 个插图资产+2 张图片，用户确认
- added:
  - `src/shared/types/geminiCanvas.ts`
  - `src/renderer/src/utils/geminiCanvasArtifact.ts`
- modified:
  - `src/shared/utils/webviewScripts.ts`
  - `src/main/ipc/windowShell.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/components/workbench/web-ai/workbenchReplyBridge.ts`
  - `src/renderer/src/components/workbench/WorkbenchAiSidebar.tsx`
- lesson(promoted): electron-vite dev 不会因 src/main 变更自动重启 app：改了主进程 IPC 必须手动重启 dev 才能生效（表现为 No handler registered）。CDP Runtime.evaluate 派发合成 click 无法打开 Gemini(Angular Material) 菜单，必须用 Input.dispatchMouseEvent 坐标级真实输入。deep-research-immersive-panel 隐藏时也在 DOM 中，检测存在性不能依赖可见性。Gemini 插图 iframe 是 *.scf.usercontent.goog 跨域 OOPIF，只有 Target.setAutoAttach flatten:true 路线能注入，Page.createIsolatedWorld 对根 frame 无效

### 11:22 | Codex

- done: 实现代码块超长单行强制不换行（阈值 20000 字符，实测曲线定标）：新增纯函数 codeBlockWrap.ts + 12 项单测，codeBlock.tsx 拆出 wrapPref/forceNoWrap 双态（用户偏好与内容判定解耦），bnTheme.css 补 chip 禁用态；实机 CDP 验收 chip disabled/不换行生效/偏好保留/暗色分支，lint+tsc web+markdown 相关单测+build 全通过
- context: 阈值由实测曲线确定（2000 字符仅省 0.2ms/高度比 1.1，20000 才到 2.3 倍），低于阈值的正常代码块不覆盖用户换行偏好；块高 33557px→2481px（降 93%），纯排版成本 33ms→24.6ms；方案 2（行号测量门控）由方案 1 自动连带——wrap=false 时行号走零测量静态路径，无需单独实施
- decision: 判定纯函数独立成模块（对齐 htmlPreviewUtils 模式）以便 vitest 覆盖，React 组件不测 DOM；forceNoWrap 按 codeText useMemo 记忆，避免每键重扫 20 万字符（约 5ms/键）；用户偏好 state 与强制判定分离，内容变短后自动回落原偏好
- added:
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlockWrap.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlockWrap.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
- lesson: 超长单行（内嵌 base64）在 pre-wrap 下排成数万 px 高，是代码块内打字卡顿的主因之一；不换行态同时让行号槽回到零测量静态路径，一处改动连带两个收益
- lesson: 性能阈值的确定必须先测成本曲线再定值：凭直觉取 2000 字符会白白覆盖大量正常代码块的换行偏好，实测 20000 字符才是拐点
- unresolved: 剩余按键成本约 52ms 中位数：PM selectionToDOM→collapse 与 snapshotDoc（onChange 内 JSON 深拷贝全文 155ms/40 键）仍在，属独立瓶颈，未在本次范围
- unresolved: 打开时的 StoredDOMSel.from→readRange 431ms 未处理（方案 3，风险高于前两项）
- unresolved: 探针期间触发过两次自动保存，磁盘文件较用户删除 base64 后的状态有少量格式重写差异（编辑器的保存链路行为，非内容损坏）；完整原始副本仍在 scratch/gemini-canvas/modular-construction-deep-research.md

### 11:14 | Codex

- done: 排查 vendor/genoffice 的 zod tsc 基线报错：根因是本地 node_modules/.pnpm/zod@4.6.7 包目录为空（pnpm 安装损坏），非仓库缺陷；zod 在 devDependencies 是刻意设计（UPSTREAM.md 声明仅服务 vendored 测试链，生产 bundle 经 tree-shaking 排除）
- modified:
  - `node_modules 本地修复（不入 git）；scratch/ 验证日志`
- lesson: pnpm 'Already up to date' 不代表虚拟 store 完整：包目录为空时 pnpm install 不会自愈，需删掉损坏的 .pnpm 包目录或手动补包；vendor/genoffice 的 UPSTREAM.md 是判断 vendor 依赖定位的权威来源

### 11:08 | Codex

- done: 修复 Markdown HTML 注释不可逐字编辑：将 comment 从 content:'none' 原子改为 content:'styled' 可编辑内联，保留灰斜体样式与 verbatim 回写，并补充局部删除及编辑后序列化回归测试
- context: 用户反馈 Markdown 注释只能整块删除、无法选中部分文字
- decision: comment 内部文本承载原始注释，bnInlineToIr 从内部纯文本重建 raw；citation 仍保持原子
- modified:
  - `src/renderer/src/components/workbench/markdown/nodes/verbatimInlines.tsx`
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/inlineSpecs.test.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/inputRules.test.ts`
  - `src/renderer/src/components/workbench/markdown/harness/irBlockNote.test.ts`
  - `docs/workbench/markdown-editing-inventory.md`
  - `docs/workbench/markdown-tiptap-migration-architecture.md`

### 11:02 | Codex

- done: 调整脚注 hover tip：隐藏编号徽章，链接只显示可点击的链接文字，不再显示 Markdown 原始链接；清理 FootnoteTip 中已无用的 id 状态。
- context: 用户要求脚注 tip 直接显示文字内容或链接内容，并由用户自行完成界面验收。
- decision: 定义内容仍以 Markdown 存储；只在 tip 消费层解析链接标签，点击目标继续使用真实 URL。
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/footnoteInteractions.tsx`
- lesson: 脚注摘要需要兼顾存储与展示：定义侧保留 Markdown，hover 侧按 IR 渲染链接标签，不能直接把序列化结果当最终文案。

### 11:01 | Antigravity

- done: 修复 HTML 代码块折叠态画布不支持内部滚动浏览的问题：为 480-2400px 页面启用外层视口滚动（兼容页面自身的 overflow:hidden），超长页面保持单层 iframe 内部滚动
- decision: computeHtmlPreviewStageHeight 区分 fit / outer / inner 三种滚动模式，folding 态仅让外层视口或 iframe 单侧滚动，杜绝双层嵌套滚动条并避免折叠/展开时触发 iframe 内部重排
- modified:
  - `src/renderer/src/components/workbench/htmlPreview/htmlPreviewUtils.ts`
  - `src/renderer/src/components/workbench/htmlPreview/index.ts`
  - `src/renderer/src/components/workbench/htmlPreview/HtmlPreview.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlockHtml.test.ts`

### 10:56 | Codex

- done: 修复工作台脚注摘要仅显示链接文本且 hover 摘要为空的问题；摘要改为 Markdown 并以原始链接语法展示，支持直接点击打开，编辑保存时重新解析为 mcLink 以保留链接结构。
- context: 用户指出照片中的脚注定义 [^20]: [标题](URL) 在摘要中只剩标题文本，要求显示原始 Markdown 链接且可点击。
- decision: 脚注定义摘要统一用既有的 bnInlinesToIr + serializeIrInline 生成 Markdown；保存端使用 plainTextToBnInlines 重新解析，避免链接降级为普通文本。旧式未转换定义行仍用纯文本扫描以保留 [^id]: 识别。
- modified:
  - `src/renderer/src/components/workbench/markdown/nodes/footnoteNumbering.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/footnoteInteractions.tsx`
  - `src/renderer/src/components/workbench/markdown/toolbar/toolbarLogic.ts`
  - `src/renderer/src/components/workbench/WorkbenchFootnoteRefPopover.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/pureLogic.test.ts`
  - `src/renderer/src/components/workbench/markdown/consumers/footnoteState.test.ts`
  - `src/renderer/src/components/workbench/markdown/toolbar/toolbarLogic.test.ts`
- lesson: BlockNote 中链接是带嵌套 content 的 mcLink，脚注摘要不能只拼顶层 text；摘要和保存必须走同一套 Markdown 序列化/解析链路。
- unresolved: hover 浮层移入后点击链接属于交互层行为，需在 pnpm run dev 桌面环境中实测；类型检查仍被既有 vendored xlsx-gateway 的 zod 缺失阻断。

### 10:54 | Codex

- done: 诊断 Gemini深度研究导出.md 打开卡顿：CDP CPU 剖析定位到 ProseMirror 视图更新链（StoredDOMSel.from/readRange 431ms）+ 首个长任务 868ms；未改产品代码，仅在 scratch/md-slow-probe/ 落只读探针
- context: 实例为默认 dev（CDP 9223）；文档 646KB→用户自行删除一张内嵌 base64 后 335KB/295112 字符/1928 行/168 块；解析链仅 57ms、输入事务 14ms、滚动强制排版 6ms，瓶颈在 PM 视图更新与 DOM 选区读取
- added:
  - `scratch/md-slow-probe/parse-bench.mts`
  - `scratch/md-slow-probe/prism-bench.mts`
  - `scratch/md-slow-probe/cpu-tight.mjs`
  - `scratch/md-slow-probe/open-iframes.mjs`
- lesson: PM 视图更新期 StoredDOMSel.from→readRange 链会读 DOM 选区并强制整篇排版，超长单行（19 万字符 base64 在 pre-wrap 下排成数万像素高）会放大该成本；文档级卡顿要先区分解析（纯 CPU）与视图更新（排版）两个瓶颈
- unresolved: 未做修复：可选方案为超长单行代码块默认不换行/折叠态不参与测量、HTML 预览 iframe 延后到首帧之后；需用户确认后再改

### 10:47 | Antigravity

- done: 为工作台 Markdown 编辑器代码块新增 HTML/HTM 内嵌沙盒渲染与全屏预览，配套集中式视口休眠与分帧调度
- decision: 使用 sandbox='allow-scripts allow-forms' srcDoc iframe 配合单一集中式 htmlPreviewScheduler（±0.5/1.5 屏迟滞视口门控、上限 6 并发、单帧最多新挂 2 个、512KiB 体积守卫、桥接脚本防 100vh 震荡限流），在隔离宿主权限的同时避免多 HTML 块文档卡顿
- added:
  - `src/renderer/src/components/workbench/htmlPreview/htmlPreviewUtils.ts`
  - `src/renderer/src/components/workbench/htmlPreview/htmlPreviewScheduler.ts`
  - `src/renderer/src/components/workbench/htmlPreview/HtmlPreview.tsx`
  - `src/renderer/src/components/workbench/htmlPreview/HtmlPreviewLightbox.tsx`
  - `src/renderer/src/components/workbench/htmlPreview/index.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlockHtml.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/codeHighlight.ts`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjection.css`

### 00:57 | Codex

- done: 发布 v1.3.8：编写 CHANGELOG（92 个用户可见变更按主题归类）、重新构建 NSIS 安装包并推送 GitHub pre-release
- context: dist 旧 exe 构建于 12-08，缺失 12-08~12-12 约 20 个提交，为保持一致性基于 HEAD 重新打包
- modified:
  - `CHANGELOG.md`

### 00:35 | Codex

- done: Worker 调度改为单会话配额 + 全局排队：前台每会话 4、后台只读 6/写入 2、全局执行槽位默认 14，超额不再拒绝；统一调度器前台优先，配置键按新语义迁移。
- context: 用户反馈同时派发 4 个 Worker 被全局前台上限 2 拒绝，要求只限制单会话而非全局；现有工作区含无关 dirty 改动，仅修改 Worker 调度相关文件。
- decision: 保留全局执行池仅做事件循环背压，槽位满时排队不报错；删除全局队列溢出拒绝；前台排队提前接父 AbortSignal，避免父 turn 中止后僵尸补位。
- added:
  - `scratch/worker-scheduler-probe.ts`
- modified:
  - `src/main/services/SubagentService.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/subagentTools.ts`
  - `docs/agent/agent-subagent-dev-plan.md`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): 阻塞型前台工具可以安全进入统一调度队列：已运行任务会完成并释放槽位，排队不会自锁；准入拒绝应来自单会话配额或单轮派生上限，全局池满只排队。

### 00:17 | Codex

- done: 补做阶段 3.5 CompanionMenu 治理（components/free 目录彻底移除）：新建 workbench/shared/companion.ts（CompanionMode/CompanionTarget/CompanionHost 契约 + formatCompanionQuote 纯函数，零 store 依赖）与 workbench/shared/CompanionMenu.tsx（纯宿主驱动），自由 store 读取全部收进 free-workbench/companion/freeCompanionHost.ts 适配器；7 个消费方全部改到新契约，FreeCompanionMenuProps→CompanionMenuProps，data-free-companion→data-companion-menu；并完成方案要求的静态验收与双宿主运行验收（CDP 实机）：Webview 温备切换零 guest reload（元素对象身份断言）、LRU 实驻 3 个且真卸载、休眠快照恢复、终端多标签不串台、整页 reload 后面板与快照完整恢复、搜索引擎切换与 Zen 最大化往返正常；lint/双 tsc/build 全通过
- context: 验收在独立实例 pnpm run dev:instance gov（CDP 9711，渲染 6455，独立 userData instance-gov）执行，避免污染持有真实登录态的默认实例 9223；探针与报告在 scratch/free-pane-governance/（baseline-manifest.md、acceptance-report.md、e2e/）；本机 rg.exe 被拒绝访问，全部扫描用 git grep
- decision: 阶段 3.5 按手册要求先抽宿主适配器再移动：CompanionHost 接口承载 getTargets/useTargets/injectIntoPane/injectIntoUnifiedBar/flashTargetPane/setHoveredPane/addAiPaneAndInject/runQuickAction，共享层零 store import；零目标 payload 语义不合并——菜单入口保留「原文+换行」、快捷动作入口保留「引号包装」，由 addAiPaneAndInject(payload) 的调用方决定，避免行为改变；文档工作台暂复用自由适配器（伴读目标本就来自自由布局），未抽第二个适配器
- added:
  - `src/renderer/src/components/workbench/shared/companion.ts`
  - `src/renderer/src/components/workbench/shared/CompanionMenu.tsx`
  - `src/renderer/src/components/free-workbench/companion/freeCompanionHost.ts`
- modified:
  - `src/renderer/src/components/CustomContextMenu.tsx`
  - `src/renderer/src/components/workbench/WorkbenchPdfViewer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentReplySelectionCapsule.tsx`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/consumers/SelectionMenuBridge.tsx`
  - `src/renderer/src/components/workbench/useWorkbenchSelectionAi.tsx`
  - `src/renderer/src/components/workbench/docx-edit/genoffice/GenOfficeEditorShell.tsx`
- removed:
  - `src/renderer/src/components/free/FreeCompanionMenu.tsx`
  - `src/renderer/src/components/free/freeCompanion.ts`
  - `src/renderer/src/components/free`
- lesson: 把 store 直读改成宿主注入时，零目标路径的 payload 语义可能因入口而异（菜单=原文+换行，快捷动作=引号包装）；统一成一个函数会把两处行为一起改掉，正确做法是让注入函数只收 payload、由各入口自己决定格式
- lesson: CDP 验收多标签终端必须按 checkVisibility 选可见 xterm：隐藏标签仍保留自己的 xterm 缓冲区，querySelector 首个命中会读到非激活标签的输出，造成假串台结论
- lesson: 验收 Webview 是否 guest reload 必须保存元素对象并断言 isConnected 与 src，不能只比 DOM id；LRU 真卸载的判据是原元素对象 isConnected===false
- lesson: 跨宿主共享组件的 store 依赖要区分「共享组件读 store」与「缺省宿主适配器读 store」：webTabStoreContext/terminalHostContext 属于后者，文档工作台与编辑区各自注入 binding 不走缺省实现
- unresolved: 文档工作台宿主仅完成静态与依赖方向验证，未实机执行创建/隐藏/唤醒/关闭链路；browser-use 注册表在隐藏页面是否正确注销未端到端触发；登录态/下载/权限提示/发声态未逐项实机验证
- unresolved: 阶段 3.5 只实现自由适配器，文档工作台仍复用它；若未来需要文档工作台自有伴读目标需另写适配器
- unresolved: 全部改动未提交（未建分支、未提交、未推送）

