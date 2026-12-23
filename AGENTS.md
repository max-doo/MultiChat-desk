# Repository Guidelines

## Project Overview

MultiDeck（原 MultiChat Desk）是基于 Electron 的桌面应用，通过多个 Webview 并行接入不同 AI 平台，提供统一发送、任务分配、辩论、Webview 总结、历史记录、笔记工作台（workbench，含内嵌 pi-coding-agent 的 Agent 助手）、思维导图与 Office 文档编辑能力。

## Tech Stack

- Language/runtime: TypeScript (strict), Node.js, Electron 45
- Frameworks: React 18, Tailwind CSS 3, Zustand 4
- Key deps: `@earendil-works/pi-coding-agent`（Agent 运行时内核）；workbench markdown 编辑器为 BlockNote（基于 TipTap 3），代码编辑/预览用 CodeMirror 6；markmap（导图渲染）；docx/xlsx/pptx 编辑基于 vendored `genoffice` 引擎
- Package manager: pnpm (禁止使用 npm / yarn 安装依赖；锁文件为 `pnpm-lock.yaml`)
- Build Tool: electron-vite (HMR dev), electron-builder

## Project Structure & Module Organization

- `src/main/`：Electron 主进程。关键入口：`index.ts`、`webviewManager.ts`、`ipcHandlers.ts`（IPC 编排器：服务实例化、退出钩子与注入式接线）；`ipc/` 为 IPC 域注册层（按域拆分：windowShell/genoffice/browser/misc/notesMindmap/historyBackup/workbench/agent/automationSession，依赖经 `ipc/context.ts` 的 IpcContext 注入，域文件之间禁止互相 import）；`services/` 为领域服务层（Agent 会话/权限、Web AI 自动化、导图、任务拆解、workbench 文件与 Git、供应商鉴权等），`services/agent/` 存放从 `AgentSessionService` 剥离的外围协作者与零 Electron 会话格式模块（通知/工作区配置/会话命名/模型审批/历史缓存与 `sessionFormat.ts`，严禁反向 import 主服务），`extensions/` 为 pi-agent 扩展，`api/` 存放 HistoryManager，`daemon/` 支撑 CLI 通信，`officeEdit/`、`platform/` 分别为 Office 编辑会话与平台能力，`vendor/genoffice/` 为 vendored Office 引擎（docx/xlsx/pptx），`updater/` 处理自动更新。
- `src/preload/`：仅做安全桥接，向渲染层暴露 `window.api`。`index.ts` 汇总 `domains/`（按域拆分的 8 个 API 模块 + `shared.ts` 本地 wire 类型，保留显式 `ipcRenderer.on`/`removeListener` 与顶层单次 `sendSync` 外观读取）；`index.d.ts` 是 IPC 契约文件。
- `src/renderer/src/`：React UI、状态、页面逻辑与 Webview 交互。`components/workbench/` 与 `components/workbench/agent/` 为两大子系统；`store/workbench/` 与 `store/agent/` 存放从 `workbenchStore.ts`、`agentSessionStore.ts` 抽离的零 DOM 纯类型与纯函数层（原 store 保留 re-export 与 facade）；`config/selectors.ts` 与 `utils/webviewScripts.ts` 只从 `src/shared/` 重导出。`src/renderer/vendor/genoffice-docs/` 为渲染侧 vendored 文档组件。
- `src/shared/`：跨进程复用的选择器配置、Webview 注入脚本、导图/快照/笔记工具与类型契约（`types/`）。
- `src/cli/`：CLI 命令与客户端。CLI 随包分发，对外命令名 `multideck`（入口 shim 为 `build/cli/multideck.cmd|sh`，安装器可选加入 PATH）。
- `build/skills/`：Agent 随包 skill 源，经 electron-builder `extraResources` 整目录落到安装目录 `resources/skill/`。目录分两层：`internal/`（docx/xlsx/pptx/pdf 等）是侧边 Agent 的扫描根；根部的 `multideck-cli` 是外部 agent 专属 skill，不挂载给侧边 Agent——内核扫描是递归的，分层目录是唯一的隔离手段。
- `docs/`：常青指南在根（BUILD/USER/API 等），活跃设计稿按主题归档于子目录，索引见 `DOCS_INDEX.md`。
- `out/`、`dist/`：构建产物，禁止手改；`scripts/`、`build/`：构建辅助脚本与资源；`scratch/`：本地验证区（gitignored），一次性探针、验收脚本、截图与报告等过程产物只放这里，不提交到仓库。

## Build, Test, and Development Commands

- `pnpm run dev`：启动 electron-vite 开发服务器（HMR）；打开桌面窗口。
- `pnpm run build`：打包 CLI / main / preload / renderer 到 `out/`；**不运行 `tsc` 类型检查**。
- `pnpm run lint` / `pnpm run lint:fix`：对 `src/**/*.{ts,tsx}` 跑 ESLint。
- `pnpm run build:win` / `build:win:nsis` / `build:mac` / `build:linux`：各平台打包（mac/linux 需在对应 OS 上执行）。
- `pnpm run clean:store`：删除本地 `config.json` / `config-dev.json`，用于重置开发态。
- 定向类型检查：`npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false` / `npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false`；根配置仅含 references，不用根目录的 `npx tsc --noEmit` 代替两侧检查。注意 `src/main/vendor` 被 node 配置排除、`src/renderer/vendor/genoffice-docs` 由独立的 `tsconfig.vendor-docs.json` 覆盖——vendor 代码不在常规类型检查范围内，改动靠 vitest 与手动验证兜底。
- 自动化测试仅覆盖特定范围，通过指定 config 运行，无 `pnpm test` 脚本：
  - `npx vitest run -c vitest.config.vendor.ts`：vendored genoffice 引擎测试。
  - `npx vitest run -c vitest.config.markdown.ts`：workbench markdown 内核、diff 工具及 `src/main/services/**/*.test.ts`、`src/renderer/src/store/**/*.test.ts` 单测（Node 无 DOM 环境）。
  - `vitest.config.perf.ts` 指向 `scratch/` 下的临时性能测试，非常规验证手段。
  - 其余功能验证 = `pnpm run lint` + `pnpm run build` + `pnpm run dev` 中手动验证。

## Coding Style & Naming Conventions

- 严格 TypeScript，禁止用 `any` 静默错误；故意未使用的变量以 `_` 前缀标记。
- 改前先检索现有实现和相邻调用点，优先复用现有服务与组件。
- 不做无关重构，不顺手改命名 / 结构 / 样式；保持 DRY 与小步修改。

## UI 设计规范（Design Token）

涉及前端 UI（字号、颜色、间距、层级、圆角、阴影、弹窗、图标尺寸）时，遵循 `DESIGN.md`；该文件是设计系统的唯一权威，token 在 `tailwind.config.js` 中定义。

## Architecture Constraints

- **分层边界**：`src/main` 主进程能力 / 窗口 / Session / IPC / 数据 / 总结链路；`src/preload` 仅做安全桥接；`src/renderer` 仅做 UI / 状态 / 页面逻辑 / Webview 交互。禁止跨层塞逻辑。
- **IPC 约束**：新增或修改 IPC 必须同步对应域文件 `src/main/ipc/*.ts`、`src/preload/index.ts` 及渲染层调用点，并核对 `src/preload/index.d.ts`、`src/renderer/src/env.d.ts`。两处全局声明均从 preload 导出的 `API` 类型派生，不维护重复接口；返回结构统一为 `{ success, data?, error? }`。新增通道归入与通道族对应的域文件；跨域所需实例或回调经 `ipc/context.ts` 的 `IpcContext` 传递，域文件之间禁止互相 import。
- **Webview 自动化约束**：站点选择器统一维护在 `src/shared/config/selectors.ts`，注入脚本统一在 `src/shared/utils/webviewScripts.ts`；渲染层对应路径只重导出。优先多候选选择器与可见性判断，避免脆弱 DOM 依赖。
- **总结与任务拆解约束**：当前总结走 `SummaryPanel` / `useWebviewSummary` 的网页注入与长文本附件，不自动发送。任务拆解走后台 Web AI 会话：`services/TaskSplitService.ts`（XML 标签输出契约，见 `src/shared/utils/taskSplit.ts`），IPC 为 `tasksplit:*` 通道族；旧的 API 拆解路径已删除，不要恢复。导图后台生成由 `services/MindmapService.ts` 管理（同一套后台 Web AI 会话模式）。
- **Agent 模式约束**：workbench 内嵌 Agent 以 `@earendil-works/pi-coding-agent` 为运行时内核，主进程侧为 `services/AgentSessionService.ts`（会话生命周期/rewind/fork）+ `PermissionEngine`/`permissionPolicy.ts`（权限判定）+ `commandAnalyzer/`（Shell 命令安全分析）+ `agentFileChangeTracker.ts`（按用户回合聚合文件变更与安全撤销），IPC 统一走 `agent:*` 通道族；供应商鉴权与额度走 `ProviderAuthController` / `ProviderQuotaService` / `customGatewayProvider.ts`。涉及 Shell 执行、文件写入、权限模式的改动必须回归安全判定链路。
- **业务数据持久化**：历史由主进程 HistoryManager（`src/main/api/historyManager.ts`）按会话 ID 保存为独立 JSON；配置仅记录 `historyStorageVersion` 迁移版本，不写回历史数组。笔记、共享快照和本地导图由 NoteManager 统一管理；导图文件 IO 委托 `mindmapFileService.ts`，跨库寻址经 `mindmapLibraryService.ts`；列表摘要与正文读取分离。workbench 会话文档另走 `conversationDocumentService.ts`（frontmatter Markdown 落盘），与 JSON 历史并存、各司其职。
- **回复采集**：多 AI、任务分配与辩论在发送后轮询回复并自动保存本地快照；问题先落盘，回复与会话地址随后更新。后台定时读取禁止重复执行点击复制等交互式采集。
- **Session 约束**：所有 Webview 共享 `persist:shared` Session，登录态全局；任何涉及 Session / Cookie / 账户切换的改动必须评估全局影响。
- **vendored genoffice 约束**：`src/main/vendor/` 与 `src/renderer/vendor/genoffice-docs/` 是 vendored 第三方引擎，通过 vite alias 接入；不按本项目风格重构、不升级内部依赖，修复优先最小补丁，行为回归依赖 `vitest.config.vendor.ts` 测试。

## Working Rules

- 探索优先：非微小改动先审阅相关文件与既有实现，给出简短计划再动手；大型重构、迁移或触及 5 个以上文件时使用 Plan Mode。
- Keep changes scoped to the requested task. Ask before adding new production dependencies.
- 如果规则与当前代码冲突，以代码事实为准，并先修正本文件。规则改动需与影响目录边界 / 分层 / IPC / Webview / 总结链路 / 构建命令的代码改动同批提交。
- **禁止擅自切分支**：不允许创建、切换或删除分支（包括 `git checkout -b`、`git switch`、`git branch -d` 等），除非用户明确同意。
- After adding, deleting, or modifying files, run `python .memory/session_log.py` to append a log. Required argument: Task Summary (--done), File Operations (--added/modified/removed). Optional arguments (if necessary): high-value experience or pitfalls (`--lesson`), context (`--context`), key decisions (`--decision`), and unresolved items (`--unresolved`).
- 若会话结束有重要遗留事项，建议用户更新 TODO；仅在用户批准后写入，不把当前执行步骤写入 backlog。
- Commit 消息遵循 Conventional Commits（`feat:` / `fix:` / `refactor:` / `docs:` / `chore:` 等）；改动聚焦，避免顺手重构。

## Testing Guidelines

- 改动落在 vitest 覆盖范围内（vendor genoffice、markdown 内核、diff 工具）时，必须运行对应 config 的 vitest；其余功能在 `pnpm run dev` 桌面环境下手动验证。
- 验证流程：`pnpm run lint` -> `pnpm run build` -> `pnpm run dev` 手动验证。
- 如果某项功能无法在当前开发机独立完成测试，必须在任务结束时清楚说明原因并列出最小等价验证步骤。
- 端到端验收可用 Chrome DevTools Protocol（CDP）：连接已运行 Electron/浏览器实例的调试端口，直接检查页面状态、交互与控制台输出，比纯代码审查更接近真实运行效果。

## Done Criteria

- 需求全部实现，无遗漏；diff 严格限定在任务范围内，无无关改动。
- 相关测试、lint、类型检查通过；如受阻，明确记录原因与缓解方案。
- 行为已落到正确的层（main / preload / renderer），IPC 契约端到端同步。
- 受影响的链路已在 `pnpm run dev` 中实际触发验证；如无法验证，明确说明并给出最小等价检查。
- 项目构建成功，或任何破坏已被确认并跟踪。
- `session_log.py` 提示的稳定经验已提炼到 `.memory/KNOWLEDGE.md`。

## Security & Configuration

- Never commit secrets, tokens, private keys, or real credentials.
- 禁止泄露 API Key、Token、Cookie、用户输入或模型输出中的敏感内容。`electron-store` 与 `persist:shared` 中的数据视为敏感。
- 涉及登录态、账户切换、深度链接等敏感路径时，先评估再动手。
- 添加生产依赖、修改打包配置或安全敏感代码前先确认。

## Dates & Document Headers

- 在写入任何时间戳之前，必须通过终端命令（如 `Get-Date` 或 `date`）获取系统当前真实时间，绝不要凭记忆捏造。
- 独立文档（如评估报告、计划书、分析报告等）在落盘时，必须在文档顶部包含 `> Created: YYYY-MM-DD HH:MM (TZ)` 格式的时间戳行。

## Memory Layer

- `SESSION_LOG.md`: Recent 7-day collaboration log; read when recent context is needed. Manual edits forbidden except changing `- lesson:` to `- lesson(promoted):` after promoting to KNOWLEDGE.md.
- `.memory/INDEX.md`: Knowledge routing index; when encountering complex tasks, debugging, or needing historical context, **read this file first** to find matching section anchors by keywords.
- `.memory/KNOWLEDGE.md`: Long-term reusable experience and decisions; NEVER read in full. **Must read INDEX.md first**, then read ONLY the routed `###` section in this file. When `session_log.py` prompts to promote lessons, immediately append them here, add a routing entry in `INDEX.md`, and update the log tag to `- lesson(promoted):`; **if new experience contradicts old knowledge, update or overwrite the old entry in place to maintain a conflict-free single source of truth.**
- `.memory/sessions/`: Daily archived logs beyond the recent window; do not read by default.
- `TODO.md`: User-driven, agent-assisted backlog; do not read or edit by default.
- `CHANGELOG.md`: Release-facing change log; update on release or milestone changes.

## Known Gotchas

- 仅保留违反后会在知识路由前立即造成致命错误或不可逆损害的全局规则，最多 3–5 条；不为凑数量新增。
- 包管理器、分层、IPC、Session 与安全约束已在对应章节声明；领域排错经验留在 KNOWLEDGE 并通过 INDEX 按需读取，避免重复注入。
