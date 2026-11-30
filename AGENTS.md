# Repository Guidelines

## Project Overview

MultiDeck（原 MultiChat Desk）是基于 Electron 的桌面应用，通过多个 Webview 并行接入不同 AI 平台，提供统一发送、任务分配、辩论、Webview 总结、历史记录、笔记工作台（workbench，含内嵌 pi-coding-agent 的 Agent 助手）与思维导图能力。

## Tech Stack

- Language/runtime: TypeScript (strict), Node.js, Electron 42
- Frameworks: React 18, Tailwind CSS 3, Zustand 4
- Key deps: `@earendil-works/pi-coding-agent`（Agent 运行时内核）、Lexical 0.53（workbench 富文本编辑器）、markmap（导图渲染）
- Package manager: pnpm 10.x (禁止使用 npm / yarn 安装依赖；锁文件为 `pnpm-lock.yaml`)
- Build Tool: electron-vite (HMR dev), electron-builder

## Project Structure & Module Organization

- `src/main/`：Electron 主进程，负责窗口、Session、IPC、持久化与后台自动化。关键入口：`index.ts`、`webviewManager.ts`、`ipcHandlers.ts`、`summaryPrompts.ts`；`services/` 为领域服务层（Agent 会话/权限、Web AI 自动化、导图、任务拆解、workbench 文件与 Git、供应商鉴权等），`extensions/` 为 pi-agent 扩展，`updater/` 处理自动更新，`inputHookManager.ts`/`selectionToolbarManager.ts` 支撑全局划词工具栏。
- `src/preload/`：仅做安全桥接，向渲染层暴露 `window.api`。`index.d.ts` 是 IPC 契约文件。
- `src/renderer/src/`：React UI、状态、页面逻辑与 Webview 交互。包含 `pages/`（Main/Workbench/Settings 等）、`components/`（`workbench/` 与 `workbench/agent/` 为两大子系统）、`store/appStore.ts`、`hooks/`。`config/selectors.ts` 与 `utils/webviewScripts.ts` 从 `src/shared/` 重导出 Webview 选择器和注入脚本。
- `src/shared/`：跨进程复用的选择器配置、Webview 注入脚本、导图/快照/笔记工具与类型（`types/` 含 agent、workbench、taskSplit 等契约）。
- `src/cli/`：CLI 命令与客户端；主进程 `daemon/` 和 `services/` 提供通信与执行能力。CLI 以 `resources/cli/index.js` 随包分发，入口 shim 为 `build/cli/multideck.cmd|multideck.sh`（安装目录 `cli/` 子目录，对外命令名 `multideck`）；`build/installer.nsh` 提供"加入 PATH"复选框、注册 `HKCU\Environment` Path 并在卸载时移除，主进程 `cliIntegration.ts` 负责状态查询/补挂 PATH/Agent Skill 目录定位；Agent Skill 源文件在 `build/skills/`，经 electron-builder `extraResources` 整目录落到安装目录 `resources/skill/`。目录分两层：`build/skills/internal/`（docx/xlsx/pptx/pdf/skill-creator/multi-ai-review/workbench-assets/html-report）是侧边 Agent 的扫描根；根部的 `multideck-cli` 是外部 agent 专属 skill，不挂载给侧边 Agent（内核扫描是递归的，分层目录是唯一的隔离手段）。skill 源不得放在 `.agents/skills`——那是 agent 生态的自动扫描约定目录，会污染本仓库的开发上下文。
- `docs/`：常青指南在根（BUILD/USER/API 等），活跃设计稿按主题归档于 `agent/`、`workbench/`、`mindmap/`、`design/` 等子目录，索引见 `DOCS_INDEX.md`。
- `out/`、`dist/`：构建产物，禁止手改;`scripts/`、`build/`：构建辅助脚本与资源。

## Build, Test, and Development Commands

- `pnpm run dev`：启动 electron-vite 开发服务器（HMR）；打开桌面窗口。
- `pnpm run build`：打包 CLI / main / preload / renderer 到 `out/`；当前脚本不运行 `tsc` 类型检查。
- `pnpm run lint` / `pnpm run lint:fix`：对 `src/**/*.{ts,tsx}` 跑 ESLint。
- `pnpm run build:win:nsis` / `build:win:portable` / `build:win:all`：Windows 安装包 / 便携版 / 全部。
- `pnpm run build:mac` / `build:linux`:对应平台打包，需在该 OS 上执行。
- `pnpm run clean:store`：清理本地配置（路径按 `package.json` 的 `productName || name` 计算，当前目录名为 `multideck` / `multideck-dev`，删除 `config.json` / `config-dev.json`），用于重置开发态。
- PowerShell 调试可读 bundle：`$env:MM_OBFUSCATE='0'` 后执行 `pnpm run build`；完成后 `Remove-Item Env:MM_OBFUSCATE` 恢复默认混淆。
- 定向类型检查：`npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false` / `npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false`；根配置仅含 references，不用根目录的 `npx tsc --noEmit` 代替两侧检查。
- 项目未配置测试运行器；验证 = `pnpm run lint` + `pnpm run build` + `pnpm run dev` 中手动验证。

## Coding Style & Naming Conventions

- 严格 TypeScript，禁止用 `any` 静默错误；故意未使用的变量以 `_` 前缀标记。
- ESLint 警告 `@typescript-eslint/no-explicit-any` 与未使用变量。
- 改前先检索现有实现和相邻调用点，优先复用 `src/main/`、`src/renderer/src/utils/` 与现有组件。
- 不做无关重构，不顺手改命名 / 结构 / 样式；保持 DRY 与小步修改。

## UI 设计规范（Design Token）

涉及前端 UI（字号、颜色、间距、层级、圆角、阴影、弹窗、图标尺寸）时，遵循 `DESIGN.md`；该文件是设计系统的唯一权威，token 在 `tailwind.config.js` 中定义。

## Architecture Constraints

- **分层边界**：`src/main` 主进程能力 / 窗口 / Session / IPC / 数据 / 总结链路；`src/preload` 仅做安全桥接;`src/renderer` 仅做 UI / 状态 / 页面逻辑 / Webview 交互。禁止跨层塞逻辑。
- **IPC 约束**：新增或修改 IPC 必须同步 `src/main/ipcHandlers.ts`、`src/preload/index.ts` 及渲染层调用点，并核对 `src/preload/index.d.ts`、`src/renderer/src/env.d.ts`。两处全局声明均从 preload 导出的 `API` 类型派生，不维护重复接口；返回结构统一为 `{ success, data?, error? }`。
- **Webview 自动化约束**: 站点选择器统一维护在 `src/shared/config/selectors.ts`，注入脚本统一在 `src/shared/utils/webviewScripts.ts`；渲染层对应路径只重导出。优先多候选选择器与可见性判断，避免脆弱 DOM 依赖。
- **总结与任务拆解约束**：当前总结走 `SummaryPanel` / `useWebviewSummary` 的网页注入与长文本附件，不自动发送。任务拆解已迁移到后台 Web AI 会话：`services/TaskSplitService.ts`（基于 SessionManager + AutomationService，XML 标签输出契约），IPC 为 `tasksplit:*` 通道族，输出契约见 `src/shared/types/taskSplit.ts` 与 `src/shared/utils/taskSplit.ts`；旧的 API 拆解路径（`api/taskSplitApi.ts` 等）已删除，不要恢复。导图后台生成由 `services/MindmapService.ts` 管理（同一套 Web AI 后台会话模式），本地导图文件由 `mindmapFileService.ts` 管理。
- **Agent 模式约束**：workbench 内嵌 Agent 以 `@earendil-works/pi-coding-agent` 为运行时内核，主进程侧为 `services/AgentSessionService.ts`（会话生命周期/rewind/fork）+ `PermissionEngine`/`permissionPolicy.ts`（权限判定）+ `commandAnalyzer/`（Shell 命令安全分析）+ `agentFileChangeTracker.ts`（按用户回合聚合文件变更与安全撤销），IPC 统一走 `agent:*` 通道族；供应商鉴权与额度走 `ProviderAuthController` / `ProviderQuotaService` / `customGatewayProvider.ts`。涉及 Shell 执行、文件写入、权限模式的改动必须回归安全判定链路。
- **业务数据持久化**：历史由主进程 HistoryManager 按会话 ID 保存为独立 JSON；正式目录为 `history/conversations`、`history/summaries`，开发目录为 `history/dev/` 下对应目录。配置仅记录 `historyStorageVersion` 迁移版本，不写回历史数组。笔记、共享快照和本地导图由 NoteManager 管理；列表摘要与正文读取分离。workbench 会话文档另走 `conversationDocumentService.ts`（frontmatter Markdown 落盘，`src/shared/utils/conversationFrontmatter.ts` 为读写契约），与 JSON 历史并存、各司其职。
- **回复采集**：多 AI、任务分配与辩论在发送后轮询回复并自动保存本地快照；问题先落盘，回复与会话地址随后更新。轮询绑定产品模式、会话与窗口实例，同模型多窗口按槽位区分；后台定时读取禁止重复执行点击复制等交互式采集。
- **Session 约束**：所有 Webview 共享 `persist:shared` Session，登录态全局；任何涉及 Session / Cookie / 账户切换的改动必须评估全局影响。

## Working Rules

- Explore first: For non-trivial changes, first inspect relevant files and existing tests, then propose a short plan, then edit.
- Use Plan Mode for broad refactors, migrations, architecture changes, or tasks touching more than 5 files.
- Keep changes scoped to the requested task.
- Ask before adding new production dependencies.
- End implementation tasks with: changed files, what changed, validation commands run, and any follow-up items.
- 探索优先：非微小改动先审阅再执行；改动前先检索现有实现，避免重复实现。
- 如果规则与当前代码冲突，以代码事实为准，并先修正本文件。规则改动需与影响目录边界 / 分层 / IPC / Webview / 总结链路 / 构建命令的代码改动同批提交。
- **禁止擅自切分支**：不允许创建、切换或删除分支（包括 `git checkout -b`、`git switch`、`git branch -d` 等），除非用户明确同意。在用户未主动要求切分支的情况下，只能在当前分支上工作。
- After adding, deleting, or modifying files, run `python .memory/session_log.py` to append a log. Required argument: Task Summary (--done), File Operations (--added/modified/removed). Optional arguments (if necessary): high-value experience or pitfalls (`--lesson`), context (`--context`), key decisions (`--decision`), and unresolved items (`--unresolved`). The script automatically handles timestamps, file lock retries, archiving of older entries, and structured entry formatting.
- 若会话结束有重要遗留事项，建议用户更新 TODO；仅在用户批准后写入，不把当前执行步骤写入 backlog。

## Testing Guidelines

- 项目未配置自动化测试运行器，所有的测试都必须在 `pnpm run dev` 桌面环境下手动进行验证。
- 验证流程需要遵循：`pnpm run lint` -> `pnpm run build` -> `pnpm run dev` 运行测试流程。
- 如果某项功能无法在当前开发机独立完成测试，必须在任务结束时清楚说明原因并列出最小等价验证步骤。
- 端到端验收可用 Chrome DevTools Protocol（CDP）：连接已运行 Electron/浏览器实例的调试端口，直接检查页面状态、交互与控制台输出，比纯代码审查更接近真实运行效果。

## Done Criteria

A session or task is considered complete when:

- **Requirements Met**: All aspects of the user's original request have been fully implemented without omissions.
- **Scope Minimized**: Diffs have been reviewed to ensure changes are strictly scoped to the task, with no unrelated file modifications or accidental formatting.
- **Validation Passed**: Relevant tests, linting, and type checks pass; if blocked, reasons and mitigation plans are explicitly documented.
- **Risks Evaluated**: Potential side effects or blast radius of critical changes have been assessed and communicated.
- **Build Succeeds**: The project builds successfully, or any breakage is acknowledged and tracked.
- **Lessons Promoted**: Stable lessons prompted in the terminal after running `session_log.py` have been promoted to `.memory/KNOWLEDGE.md`.

项目专属完成标准：

- 行为已落到正确的层（main / preload / renderer），IPC 契约端到端同步。
- 受影响的链路在 `pnpm run dev` 中已被实际触发验证；如无法验证，需明确说明并给出最小等价检查。
- 没有牵动无关文件。

## Commit & Pull Request Guidelines

- Commit 消息遵循 Conventional Commits（`feat:` / `fix:` / `refactor:` / `docs:` / `chore:` 等）。
- PR 描述应包含改动摘要、验证证据、关联 issue;UI 改动附截图。
- 改动尽量聚焦，避免顺手重构。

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
