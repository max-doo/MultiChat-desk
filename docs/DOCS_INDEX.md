# MultiDeck 文档索引

> Created: 2026-11-26 18:48 (+08:00)
>
> 本文档是 docs 目录结构的权威索引。新增或移动文档时同步更新本文件。

---

## 目录结构总览

```
docs/
├── *.md / screenshot.png     # 常青指南（构建、配置、用户手册）
├── readme/                   # README 引用的产品截图
├── agent/                    # Agent 模式设计稿（进行中）
├── workbench/                # 工作台设计稿（进行中）
├── mindmap/                  # 思维导图设计与原型
├── selectors/                # Webview DOM 选择器调研（维护中）
├── prototypes/               # UI 原型 HTML 与验收截图
├── video/                    # 宣传片制作知识库（Remotion/录屏/复刻）
├── design/                   # 界面设计原型（设置页等）
├── research/                 # 行业与技术调研报告
└── archive/                  # 已落地或被取代的历史文档
    ├── 2026-08/              # 早期文档 + superpowers 计划/规格全集
    ├── 2026-10/              # 导图重写与数据治理（随 v1.3.0 落地）
    ├── 2026-11/              # 已完成迁移（Lucide 图标等）
    └── 2026-12/              # 已完成迁移（IPC 拆分等）
```

---

## 常青指南（根目录）

面向所有使用者，长期有效、按需更新，不归档。

| 文档 | 内容 |
| --- | --- |
| [BUILD_GUIDE.md](BUILD_GUIDE.md) | 完整打包指南：环境准备、构建命令、发布流程、常见问题 |
| [QUICK_BUILD_REFERENCE.md](QUICK_BUILD_REFERENCE.md) | 常用命令速查与发布检查清单 |
| [API_CONFIG_GUIDE.md](API_CONFIG_GUIDE.md) | API 供应商与模型配置 |
| [USER_GUIDE.md](USER_GUIDE.md) | 用户手册（README 引用） |
| [GITHUB_GUIDE.md](GITHUB_GUIDE.md) | Git 工作流、分支与提交规范、版本发布 |
| [WINDOWS_COMMANDS.md](WINDOWS_COMMANDS.md) | Bash 与 PowerShell 命令对照、开发常用命令 |
| [MACOS_DEVELOPMENT_PLAN.md](MACOS_DEVELOPMENT_PLAN.md) | macOS 构建配置与适配说明 |

---

## 活跃设计稿

进行中的功能设计与调研，落地完成后移入 `archive/`。

### design/ — 桌面应用

- [暗黑模式开发方案](design/dark-mode-implementation-plan.md) · [深色模式原型](prototypes/dark-mode-prototype.html) — 应用外观、工作台阅读画布与独立文档渲染器的主题边界

- [应用内更新设计](design/in-app-update.md) · [交互原型](prototypes/in-app-update.html) — GitHub 动态发布说明、Ed25519 清单验签、Windows 自动升级与 macOS DMG 下载
- [Agent 会话重命名方案](design/agent-session-renaming-entry-design.md) · [交互原型](prototypes/agent-session-renaming.html) — 命名模型设置入口、单条重命名与批量标题处理
- [应用内更新本地验收手册](design/in-app-update-acceptance.md) — 临时密钥和本地更新源、失败用例、双版本打包与平台实测
- [代码大文件拆分方案（路线 1 / A+）](design/code-splitting-route-a-plus-plan.md) — `preload` 按域拆分、`AgentSessionService` 外围协作者剥离及两个巨型 Store 纯逻辑抽离与单测基线建设

### agent/ — Agent 模式

- [agent/agent-cli-dev-plan.md](agent/agent-cli-dev-plan.md) — CLI 任务链路总设计
- [agent/cli-image-generation-plan.md](agent/cli-image-generation-plan.md) — CLI 图片生成
- [agent/agent-sidebar-dev-plan.md](agent/agent-sidebar-dev-plan.md) / [agent-sidebar-dev-plan-review.md](agent/agent-sidebar-dev-plan-review.md) / [agent-sidebar-ui-research.md](agent/agent-sidebar-ui-research.md) — Agent 侧栏方案、评审与 UI 调研
- [agent/agent-settings-information-architecture-plan.md](agent/agent-settings-information-architecture-plan.md) — Agent 设置页信息架构改造：导航合并、权限分组、深链兼容与验收标准
- [agent/agent-provider-model-context-design.md](agent/agent-provider-model-context-design.md) — 供应商、模型与上下文管理
- [agent/agent-context-compression-plan.md](agent/agent-context-compression-plan.md) — 上下文压缩分层
- [agent/agent-shell-encoding-design.md](agent/agent-shell-encoding-design.md) — Shell 编码处理
- [agent/command-safety-ast-plan.md](agent/command-safety-ast-plan.md) — 命令安全 AST 化判定
- [agent/web-ai-mode-design.md](agent/web-ai-mode-design.md) — Web AI 模式设计
- [agent/browser-use-design.md](agent/browser-use-design.md) — Agent 浏览器操作（browser use）设计
- [agent/browser-use-web-ai-dev-plan.md](agent/browser-use-web-ai-dev-plan.md) — Agent browser-use 操控 Web AI 面板（双工作台接入、`browser_wait_for` 与 `browser_type.submit`）开发方案
- [agent/webai-tools-and-download-dev-plan.md](agent/webai-tools-and-download-dev-plan.md) — Web AI 专用工具组（`webai_*`）与 `browser_*` 受控下载开发方案
- [agent/task-split-web-backend-design.md](agent/task-split-web-backend-design.md) — 任务拆解改走后台 Web AI
- [agent/agent-memory-design.md](agent/agent-memory-design.md) — Agent 跨会话记忆系统（两层存储、渐进披露、write_memory 工具）
- [agent/agent-subagent-dev-plan.md](agent/agent-subagent-dev-plan.md) — 子 Agent（Worker）功能开发方案：派发/通信协议、权限集成、Worker 可见性 UI
- [agent/pi-agent-ecosystem-research.md](agent/pi-agent-ecosystem-research.md) — π 系 Agent 生态调研
- [agent/agent-mcp-integration-design.md](agent/agent-mcp-integration-design.md) — Agent 接入 MCP：内置扩展选型、嵌入适配与分阶段实施
- [agent/agent-plugin-system-design.md](agent/agent-plugin-system-design.md) — 插件系统：预置办公插件注册表、一键授权与设置页"Skill和插件"改造
- [agent/agent-pause-resume-and-model-switch-design.md](agent/agent-pause-resume-and-model-switch-design.md) — Agent 断点续跑（暂停/播放）、中途切模型与限流状态收敛方案

### workbench/ — 工作台

- [workbench/workbench_product_spec.md](workbench/workbench_product_spec.md) — 产品规格
- [workbench/workbench-unified-notes-annotation-design.md](workbench/workbench-unified-notes-annotation-design.md) — 统一笔记与标注设计（核心）
- [workbench/workbench-annotation-anchor-lifecycle-design.md](workbench/workbench-annotation-anchor-lifecycle-design.md) — 注释锚点生命周期
- [workbench/workbench-performance-memory-optimization-plan.md](workbench/workbench-performance-memory-optimization-plan.md) — 性能与内存优化（P0/P1 已落地，后续阶段进行中）
- [workbench/workbench-file-switch-perf-impl-plan.md](workbench/workbench-file-switch-perf-impl-plan.md) — 文件切换性能优化实施方案：消除平方级开销、标签保活、长文档阈值
- [workbench/workbench-markdown-source-fidelity-fix.md](workbench/workbench-markdown-source-fidelity-fix.md) — Markdown 源码保真修复
- [workbench/workbench-git-gutter-design.md](workbench/workbench-git-gutter-design.md) / [workbench/workbench-git-sync.md](workbench/workbench-git-sync.md) — Git 变更标记与版本同步策略
- [workbench/workbench-mindmap-file-binding-design.md](workbench/workbench-mindmap-file-binding-design.md) — 导图文件化与绑定
- [无限画布开发实施计划](workbench/infinite-canvas-implementation-plan.md) — [V2 交互原型](prototypes/infinite-canvas-v2.html) 的节点操作、代码复用、文件存储、API 与网页 AI 调用、分期验收。
- [workbench/workbench-html-visual-edit-plan.md](workbench/workbench-html-visual-edit-plan.md) — HTML 可视化编辑
- [workbench/workbench-office-preview-plan.md](workbench/workbench-office-preview-plan.md) — Office 预览
- [workbench/workbench-office-editing-plan.md](workbench/workbench-office-editing-plan.md) — Office 预览与划词 AI（已落地；编辑调研附录为历史存档，现行编辑方案见 impl-plan）
- [workbench/workbench-office-editing-impl-plan.md](workbench/workbench-office-editing-impl-plan.md) — Word/Excel 编辑实施方案（GenOffice 字节保留引擎路线，编辑功能的现行实施依据）
- [workbench/workbench-tags-obsidian-parity-plan.md](workbench/workbench-tags-obsidian-parity-plan.md) — 标签能力对齐 Obsidian
- [workbench/workbench-lexical-playground-parity.md](workbench/workbench-lexical-playground-parity.md) — 编辑器能力对齐
- [workbench/reply-insert-into-workbench-design.md](workbench/reply-insert-into-workbench-design.md) — AI 回复插入工作台
- [workbench/agent-diff-review-design.md](workbench/agent-diff-review-design.md) — Agent Markdown 变更内嵌审阅（diff 批准/拒绝）设计
- [workbench/free-workbench-design-and-dev-plan.md](workbench/free-workbench-design-and-dev-plan.md) — 自由工作台模式（Free Workbench）架构设计与开发方案
- [workbench/free-workbench-design-review.md](workbench/free-workbench-design-review.md) — 自由工作台模式独立架构评审报告
- [workbench/kb-sidebar-primary-secondary-dev-plan.md](workbench/kb-sidebar-primary-secondary-dev-plan.md) — 知识库侧边栏「主/副双栏 + 面板实例」模型开发方案（取代槽位模型，含内存治理与终端关闭确认）
- [workbench/ai-workbench-code-governance-plan.md](workbench/ai-workbench-code-governance-plan.md) — AI 面板与工作台代码治理：按收益与风险分阶段拆分入口组件、目录边界和 store 内部模块
- [workbench/ai-workbench-store-modularization-acceptance.md](workbench/ai-workbench-store-modularization-acceptance.md) — 阶段四 Store 内部模块化验收：差分回放、实例隔离、持久化、并发和桌面运行验收标准
- [workbench/free-pane-shared-surface-governance-plan.md](workbench/free-pane-shared-surface-governance-plan.md) — Free 面板与共享 Surface 目录、命名治理实施手册：双宿主迁移步骤、边界约束与回归验收
- [workbench/browser-history-retention-plan.md](workbench/browser-history-retention-plan.md) — 浏览器面板历史记录、标题与有界 favicon 缓存、检索和自动淘汰方案
- [workbench/workbench-editor-browser-tab-impl-plan.md](workbench/workbench-editor-browser-tab-impl-plan.md) — 文档工作台编辑区网页标签、外链路由与 Browser use 落点实施方案
- [workbench/browser-chrome-parity-dev-plan.md](workbench/browser-chrome-parity-dev-plan.md) — 浏览器面板 Chrome 体验对齐：快捷键、地址栏联想、右键菜单、链接原生导航、站点权限、下载与全屏
- [workbench/workbench-archive-support-plan.md](workbench/workbench-archive-support-plan.md) — 压缩包浏览与解压（zip 走 jszip + tar 家族走系统 tar，零新增依赖，含实测依据）
- [workbench/workbench-media-preview-plan.md](workbench/workbench-media-preview-plan.md) — 媒体预览（mp4/mkv/webm/mp3/flac 等，Chromium 原生解码零新增依赖，含协议 Range 改造与图标方案）

### mindmap/ — 思维导图

- [mindmap/mindmap-selection-scope-design.md](mindmap/mindmap-selection-scope-design.md) / [mindmap-selection-scope-prototype.html](mindmap/mindmap-selection-scope-prototype.html) — 选区范围导图设计与原型
- [mindmap/mindmap-mvp-prototype.html](mindmap/mindmap-mvp-prototype.html) — 早期 MVP 原型（参考）

---

## 参考资料

### selectors/ — DOM 选择器调研

选择器维护的长期参考，站点改版时更新。

- [selectors/选择器维护方法论.md](selectors/选择器维护方法论.md) — 选择器维护总方法论
- `selectors/deep-research-dom/` — 各平台深度研究入口 DOM（13 平台 + README）
- `selectors/image-download-dom/` — 各平台生图下载 DOM（8 平台适配 + README）
- `selectors/reply-action-dom/` — 回复操作按钮 DOM（复制/重生成等）
- [selectors/Gemini canvas dom.md](selectors/Gemini%20canvas%20dom.md) / [selectors/gemin开启推理.md](selectors/gemin开启推理.md) — Gemini 专项笔记

### prototypes/ / design/ — UI 原型

交互与视觉原型 HTML 及验收截图，按文件名对应到设计稿。`design/` 包含设置页原型和桌面应用设计方案。

- [Agent 模型能力与图片输入](prototypes/agent-model-capability.html) — 模型选择器与供应商设置中的图像输入能力图标，以及纯文本模型下粘贴图片的暂存、拦截发送、换模型后恢复。
- [工作台无限画布 V2](prototypes/infinite-canvas-v2.html) — 从节点拖线创建 AI 文字或生图节点，在节点内切换 API 与网页 AI，编辑引用和指令，体验停止、重试、继续生成和版本切换。AI 操作为本地模拟。
- [工作台无限画布 V1](prototypes/infinite-canvas.html) — 拖入文档和图片，选择 AI 观点生成导图，查看、导入和导出 `.canvas` JSON。AI 操作为本地模拟。

### research/ — 调研报告

- `research/agent-skills-research-2026-11.md` — Agent Skills 生态调研
- `research/browser-extension-deep-research.md` — 浏览器扩展方向调研

### video/ — 宣传片制作

- [video/promo-production-knowledge.md](video/promo-production-knowledge.md) — 宣传片制作知识库：Windows 窗口采集、实机采集纪律、Remotion 渲染陷阱、UI 复刻与音乐对点

---

## 归档 archive/

已落地、被取代或不再适用的历史文档，仅供回溯，不再更新。

- **archive/2026-08/** — 项目早期文档：`superpowers/` 全套计划与规格（2026-03 ~ 2026-10）、早期 DOM 笔记（已被 selectors/ 取代）、`ModelMashPRD 3 simple.md`、早期评估报告（CLI 可行性、WebContentsView 迁移）、`settings-config-design.md`（旧版设置设计）等
- **archive/2026-10/** — 导图重写与数据治理系列（随 v1.3.0 落地）：`mindmap-rewrite-design.md`、`single-conversation-mindmap-design/mvp-design.md`、`conversation-mindmap-prompt-optimization.md`、`data-governance-optimization-plan.md`
- **archive/2026-11/** — 已完成的一次性迁移：`lucide-migration-plan.md`
- **archive/2026-12/** — 已完成的一次性迁移：`ipc-handlers-split-plan.md`（ipcHandlers 按域拆分为 `src/main/ipc/`，含独立审查修正记录）

归档规则：设计稿对应功能落地并稳定后移入 `archive/<落地年月>/`；被新文档取代时移入 `archive/<取代年月>/`。归档文档不再维护，内容以代码事实为准。
