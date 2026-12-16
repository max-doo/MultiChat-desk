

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

## 2026-12-11

### 23:49 | Codex

- done: 按 docs/workbench/free-pane-shared-surface-governance-plan.md 完成阶段 0-3 治理：共享 Web surface 迁入 components/pane-surfaces/web 并改名 WebTabView/WebTabStrip（FreeWebTabViewHandle→WebTabViewHandle、FreeWebTabStripProps→WebTabStripProps），共享 Terminal surface 迁入 components/pane-surfaces/terminal 并改名 TerminalPaneContent/TerminalPaneContentProps，自由工作台专属运行时/chrome/内容组合器归入 components/free-workbench/{runtime,chrome,content}；旧路径零残留、无兼容 re-export、单一实现；lint 通过、tsc web 渲染层零错误、pnpm run build 通过
- context: 主控派发 3 个 worker 并行（web_surface / terminal_surface / free_layout），worker B 与 C 因用量上限中断，主控接手完成其剩余范围；本机 rg.exe 被拒绝访问，全部扫描用 git grep；前序会话已在 23:15 提交 AI Workbench 治理改动，本任务以 98abf784 为基线
- decision: 共享组件不直连自由 store：BrowserStartPage/BrowserAddressBar 改为宿主注入 searchEngine/maximized/onToggleMaximize，TerminalPaneContent 经 host.usePaneMaximized 读取最大化；webTabStoreContext 与 terminalHostContext 保留 useFreeWorkbenchStore 作为缺省宿主适配器（非共享组件读自由 store）；自由工作台专属组件一律保留 Free 前缀，去 free 前缀仅适用于已被文档工作台复用的共享 surface；阶段 3.5 CompanionMenu 未执行——FreeCompanionMenu 与 freeCompanion 在注入链路上有约 20 处自由 store 读取，抽出宿主适配器属行为重构，超出本任务边界，留待单独评估
- added:
  - `src/renderer/src/components/pane-surfaces/web/WebTabView.tsx`
  - `src/renderer/src/components/pane-surfaces/web/WebTabStrip.tsx`
  - `src/renderer/src/components/pane-surfaces/terminal/TerminalPaneContent.tsx`
- modified:
  - `src/renderer/src/components/workbench/KbBrowserSurface.tsx`
  - `src/renderer/src/components/workbench/WorkbenchTabBar.tsx`
  - `src/renderer/src/components/workbench/WorkbenchWebTabsHost.tsx`
  - `src/renderer/src/components/workbench/workbenchWebTabStore.ts`
  - `src/renderer/src/components/workbench/panels/browser/KbBrowserPanelContent.tsx`
  - `src/renderer/src/components/workbench/panels/browser/kbBrowserPanelStore.ts`
  - `src/renderer/src/components/workbench/panels/terminal/KbTerminalPanelContent.tsx`
  - `src/renderer/src/components/workbench/panels/terminal/kbTerminalPanelStore.ts`
  - `src/renderer/src/components/CustomContextMenu.tsx`
  - `src/renderer/src/components/WebviewCard.tsx`
  - `src/renderer/src/components/Layout.tsx`
  - `src/renderer/src/hooks/useBrowserUseWebview.ts`
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/renderer/src/pages/WorkbenchPage.tsx`
  - `src/renderer/src/services/browserUseBridge.ts`
  - `src/renderer/src/services/scriptRunner.ts`
  - `src/renderer/src/services/webviewResourceGovernor.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/assets/index.css`
  - `src/shared/types/freeWorkbench.ts`
- removed:
  - `src/renderer/src/components/free/web`
  - `src/renderer/src/components/free/terminal`
  - `src/renderer/src/components/free/agent`
  - `src/renderer/src/components/free/file`
- lesson: 把 store 直读改成宿主注入 props 时，必须同步补 useCallback/useMemo 依赖数组：omnibox 控制器用 ref 持有 navigateCurrent/openNewTab，依赖缺失会让切换搜索引擎后仍用旧引擎 normalize（本次 BrowserAddressBar 两处 searchEngine 漏依赖由主控验收发现并修复）
- lesson: 宿主钩子注入到共享组件时不能被条件短路：host.usePaneMaximized(pane.id) 是 hook，写成 supportsMaximize && host.usePaneMaximized(...) 违反 Rules of Hooks，必须先无条件调用再与布尔条件合并
- lesson: 多 worker 并行目录治理必须先做文件归属切分：worker B 负责的 FreePaneHost 终端 import 与 worker C 负责的 FreePaneHost 文件移动落在同一文件，需显式约定行级归属，否则一方移动后另一方的 import 立即断链
- unresolved: 双宿主运行态验收未执行：未启动 pnpm run dev、未做 CDP 回归，Webview guest 是否 reload、稳定 key/挂载树/portal 目标、LRU 活跃/温备/休眠数量、wcId 登记注销与 browser-use 可见性语义、地址栏注册表按 pane 身份注册、起始页引擎切换与自由面板 Zen 全屏按钮、终端 PTY/cwd/shell/OSC 标题/中键关闭/关闭确认/boot command 一次性消费均未经实机验证
- unresolved: 阶段 3.5 CompanionMenu 治理待单独立项（自由 store 依赖需先抽宿主适配器）
- unresolved: 阶段 4 兼容入口清理不适用：旧路径已零残留且无兼容 re-export

### 22:52 | Codex

- done: 重新应用被并行 Agent 回退的 .multideck 删除与显隐规则，并按 4 个文件单独提交
- modified:
  - `src/shared/utils/workbenchDefaultFolders.ts`
  - `src/main/services/workbenchService.ts`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
  - `docs/workbench/workbench-git-sync.md`

### 22:17 | Codex

- done: 收口 .multideck 删除与显隐规则：删除权按数据归属判定，内部状态与根目录不可删，用户数据（含非空文件夹）可整体回收；任务产物不再跟随 .gitignore 隐藏；右键菜单同步隐藏对受管路径无效的重命名/创建副本入口
- context: 用户指出 .multideck/image 下用户图片被拒删，且文件夹删除同样不应一刀切；原规则只按路径首段判定，导致主进程拒绝、Delete 键静默忽略、右键菜单显示无效操作三处不一致
- decision: 删除权与显隐都从同一份显式数据归属声明派生，不按文件树可见性或 .gitignore 反推；.multideck 根与内部状态（annotations/diff-review/frontmatter-backup/office-backup/cache/logs）不可删，其余用户数据文件与文件夹一视同仁可删
- modified:
  - `src/shared/utils/workbenchDefaultFolders.ts`
  - `src/main/services/workbenchService.ts`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
  - `docs/workbench/workbench-git-sync.md`
- lesson: git ls-files --ignored --directory 会把仅含被忽略子目录的父目录折叠成一条父级记录；按 ignoredPaths 判隐时必须显式放行该父目录，否则子项放行规则整体失效。路径保护判定要先归一化 . 和 ..，否则 .multideck/image/../annotations 可绕过。

### 22:08 | Codex

- done: 修正 .multideck 删除与显隐规则：删除权改为按数据归属判定，.multideck 根与内部状态（annotations/diff-review/frontmatter-backup/office-backup/cache/logs）不可删，image/task-results/downloads/memory/settings.json 等用户数据（含非空目录）可删；任务产物始终在文件树显示，不再跟随 .gitignore
- context: 用户指出原 isMultideckDataFolderPath 只看第一段是否为 .multideck，导致 .multideck/downloads 下用户下载的图片无法删除；文件可点删除但主进程拒绝，Delete 键又静默忽略，三处入口行为矛盾
- decision: 删除权与可见性都从同一份静态声明派生，而不是从文件树可见性或 .gitignore 反推；downloads 并入 MULTIDECK_ARTIFACT_SUBDIRS，createEntryFilter 对产物路径短路放行
- modified:
  - `src/shared/utils/workbenchDefaultFolders.ts`
  - `src/main/services/workbenchService.ts`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
  - `docs/workbench/workbench-git-sync.md`
- lesson(promoted): git ls-files --ignored --directory 会把仅含被忽略子目录的父目录折叠成一条父级记录（实测 .multideck/ 与 .multideck/annotations/ 同时出现），按 ignoredPaths 判隐的过滤必须显式放行该父目录，否则‘子项放行’规则整体失效
- lesson(promoted): 路径判定函数必须先归一化 .. 再比较：.multideck/image/../annotations 实际指向内部状态，按原始字符串分段会让 .. 成为绕过删除保护的入口

### 21:24 | Devin CLI

- done: 完成 AI Workbench 阶段 1-3 结构治理与主会话验收：AgentCard 拆分为 transcript/history/run-controls/overlay/render-utils，WorkbenchAiSidebar 拆分为 lifecycle/attachments/reply-bridge/toast/panel-content，browser/mindmap/terminal/files 面板完成目录归类；补齐 AgentComposer 对 files/ 的直接引用。静态验证 lint、node/web tsc、build 通过；CDP 实测 Agent 双宿主、自由工作台实例隔离、历史菜单、审批/队列/图片灯箱/auto-follow、Web AI 平台切换、主副栏移动、休眠唤醒、browser-use 注册与回复按钮注入均通过。
- context: 按 docs/workbench/ai-workbench-code-governance-plan.md 执行，保持入口 props、宿主挂载关系、webview DOM key/id、AgentSessionStoreProvider 与 store 契约兼容；治理改动尚未提交。
- decision: 行为验收优先使用 CDP 与合成 store 状态验证 UI 编排，不发送真实模型消息、不实际上传文件或触发外部平台写操作，避免消耗凭据/配额和产生外部副作用。
- added:
  - `src/renderer/src/components/workbench/agent/AgentTranscript.tsx`
  - `src/renderer/src/components/workbench/agent/AgentHistoryMenu.tsx`
  - `src/renderer/src/components/workbench/agent/AgentRunControls.tsx`
  - `src/renderer/src/components/workbench/agent/AgentOverlayHost.tsx`
  - `src/renderer/src/components/workbench/agent/agentRenderUtils.ts`
  - `src/renderer/src/components/workbench/web-ai/useWebAiLifecycle.ts`
  - `src/renderer/src/components/workbench/web-ai/useWebAiAttachments.ts`
  - `src/renderer/src/components/workbench/web-ai/workbenchReplyBridge.ts`
  - `src/renderer/src/components/workbench/web-ai/webAiToast.ts`
  - `src/renderer/src/components/workbench/web-ai/WebAiPanelContent.tsx`
  - `src/renderer/src/components/workbench/panels`
  - `src/renderer/src/components/workbench/files`
  - `docs/workbench/ai-workbench-code-governance-plan.md`
- modified:
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/WorkbenchAiSidebar.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/KbSidebarPanelsHost.tsx`
  - `src/renderer/src/components/workbench/WorkbenchTabBar.tsx`
  - `src/renderer/src/components/free/file/FreeFilePaneContent.tsx`
  - `src/renderer/src/pages/WorkbenchPage.tsx`
  - `docs/DOCS_INDEX.md`
- lesson(promoted): CDP 验收 Webview 保活时，不能只比较 DOM id；应保存元素对象引用，并结合 ref.isHibernated()/getCurrentUrl()/browser-use 注册表验证 display 保活、真休眠 about:blank 与唤醒恢复。agentSessionStore.newSession 在空白新会话态返回 null 是有意去重，不应误判为创建失败；强制后端生命周期测试应使用 createSession。
- unresolved: 完整 markdown vitest 套件因 scratch/markdown-inventory/corpus 语料缺失有 26 个 ENOENT 失败；surfaceKeepAlive 定向测试通过。真实模型流式输出、真实审批 roundtrip、真实文件上传到外部 AI 与 Gemini Canvas 导出未做端到端触发，需在用户确认可使用凭据/外部写操作后补验。

### 20:56 | devin-worker-stage2

- done: 治理阶段2：拆分 WorkbenchAiSidebar（1700→377行）为宿主组合入口，抽出 web-ai/ 五个模块（useWebAiLifecycle/useWebAiAttachments/workbenchReplyBridge/webAiToast/WebAiPanelContent），逐块 diff 验证上传/休眠/ref回调/JSX 语义逐字等价；lint+tsc-web 全量通过
- decision: 命令式 store 读取（workspacePath/draggingNodes）以稳定 getter 显式传入，保持原 getState() 时序语义；文件操作 API 以 fileOps 对象显式注入
- added:
  - `src/renderer/src/components/workbench/web-ai/useWebAiLifecycle.ts`
  - `src/renderer/src/components/workbench/web-ai/useWebAiAttachments.ts`
  - `src/renderer/src/components/workbench/web-ai/workbenchReplyBridge.ts`
  - `src/renderer/src/components/workbench/web-ai/webAiToast.ts`
  - `src/renderer/src/components/workbench/web-ai/WebAiPanelContent.tsx`
- modified:
  - `src/renderer/src/components/workbench/WorkbenchAiSidebar.tsx`
- lesson: 多 worker 并发改造同一仓库时，tsc/lint 失败需先按文件路径过滤分辨归属；WorkbenchFileTree 已迁至 files/（旧路径为兼容 re-export），新代码应直接引用 files/ 路径

### 20:54 | Devin subagent

- done: 完成 AgentCard Phase-1 治理拆分：入口从 3151 行降至 1153 行，会话流、历史菜单、运行反馈、浮层宿主与纯渲染工具拆入 agent/ 模块，保持 props 与 store/审批/滚动/fork/rewind 语义不变。
- context: 严格限定 AgentCard 与 5 个新增 agent 模块；工作区同时存在其他 worker 的面板目录迁移，未纳入本次改动。
- decision: 历史菜单纯 UI 状态下沉到子组件，同时通过明确的 close ref API 保持入口层新建/切换会话时关闭菜单的原始外部调用语义；浮层宿主不引入额外 DOM wrapper。
- added:
  - `src/renderer/src/components/workbench/agent/agentRenderUtils.ts`
  - `src/renderer/src/components/workbench/agent/AgentTranscript.tsx`
  - `src/renderer/src/components/workbench/agent/AgentHistoryMenu.tsx`
  - `src/renderer/src/components/workbench/agent/AgentRunControls.tsx`
  - `src/renderer/src/components/workbench/agent/AgentOverlayHost.tsx`
- modified:
  - `src/renderer/src/components/workbench/AgentCard.tsx`
- unresolved: 尚未在 pnpm run dev 桌面运行时人工烟测双宿主、历史菜单定位、审批跳转/返回、fork toast、rewind modal、lightbox、worker drawer 锚定、auto-follow 与未读清蓝点。

### 20:28 | Codex

- done: 完成 Free 面板与共享 Surface 目录、命名治理实施手册，覆盖真实消费者盘点、目标目录、命名规则、分阶段迁移、双宿主回归、独立审查、回滚和完成标准，并登记文档索引。
- context: 本次只写实施文档，不修改业务代码；保留当前工作区已有未提交改动与未跟踪文件。
- decision: 共享 Web/Terminal 实现先按真实消费者迁移到 pane-surfaces；自由工作台运行时、状态契约和组合壳保留 Free 命名；兼容入口只允许 re-export，兼容入口清理延后到双宿主验收之后。
- added:
  - `docs/workbench/free-pane-shared-surface-governance-plan.md`
- modified:
  - `docs/DOCS_INDEX.md`

### 20:01 | Codex

- done: 单独编写阶段四 Store 内部模块化验收标准，覆盖差分回放、Agent 多实例、Workbench pane 隔离、持久化恢复、并发异常、静态检查和桌面实机验收，并同步文档索引
- decision: 阶段四必须以拆分前后行为基线和逐步差分回放为核心门槛；未解释的状态、事件顺序、副作用、实例归属或恢复差异均阻断放行
- added:
  - `docs/workbench/ai-workbench-store-modularization-acceptance.md`
- modified:
  - `docs/DOCS_INDEX.md`
- unresolved: 阶段四验收文档已完成，实际 store 模块化和验收尚未开始

### 19:40 | Codex

- done: 编写 AI 面板与工作台代码治理方案，按收益与风险排序首批拆分 AgentCard 和 WorkbenchAiSidebar，暂缓两个巨型 store 深拆，并同步文档索引
- decision: 首批只做阶段 0-3：保留稳定入口、Provider、store facade 和 Webview 挂载树；store 深拆与运行时挂载迁移留到后续基于真实依赖图评估
- added:
  - `docs/workbench/ai-workbench-code-governance-plan.md`
- modified:
  - `docs/DOCS_INDEX.md`
- unresolved: 治理实施尚未开始，等待用户确认是否执行阶段 0-3

### 19:09 | Antigravity

- done: 补齐文档工作台 AI 面板按平台独立建卡与 newPane=true 同平台多开支持
- decision: 文档工作台 onBrowserUseOpenAiPane 按三路分流：newPane=true 或尚无该平台实例时调用 createKbPanel('ai', { platform, place: 'secondary' }) 在副栏 dock 独立建卡并激活；已有该平台实例且 newPane=false 时调用 routeKbPanel('ai', { platform }) 复用激活，避免顶替已有平台
- modified:
  - `src/renderer/src/pages/WorkbenchPage.tsx`
  - `src/main/services/webAiTools.ts`
  - `docs/agent/webai-tools-and-download-dev-plan.md`
- unresolved: 待在 pnpm run dev 中实测文档工作台副栏多开与 dock 切换

### 18:53 | Antigravity

- done: 落地 webai_* 专用工具组（platforms/list_panes/open/ask/read）与 browser_click.expectDownload 受控产物下载，完成双工具组协同边界收口
- decision: 1) webai_* 与 browser_* 彻底解耦：常规开面板/多开/并发问答/深度研究/读完整回复走 webai_*（复用 AgentTaskService 与 selectors.ts），通用网页与 AI 面板长尾 UI/产物下载凭 wcId 走 browser_*；2) browser_click 默认拦截下载，仅 expectDownload=true 时经受控上下文自动落盘到工作区 .multideck/downloads/ 并计入 cdpResponded 防止 el.click() 重复下载；3) deferredToolsCatalog 支持 browser_* 与 webai_* 两组独立自消除目录
- added:
  - `docs/agent/webai-tools-and-download-dev-plan.md`
  - `src/main/services/webAiTools.ts`
- modified:
  - `docs/DOCS_INDEX.md`
  - `src/main/services/browserUse/BrowserUseService.ts`
  - `src/main/services/browserUse/index.ts`
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/main/webviewManager.ts`
  - `src/main/services/workbenchDownloadService.ts`
  - `src/main/ipc/browser.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
  - `src/renderer/src/pages/WorkbenchPage.tsx`
  - `src/main/services/permissionPolicy.ts`
  - `src/main/extensions/deferredToolsCatalog.ts`
  - `src/main/services/AgentSessionService.ts`
- unresolved: 尚未在 pnpm run dev 桌面端运行态验证多开 AI 面板与受控下载产物落盘（待手动实测）

### 18:35 | Codex

- done: 修复终端命令未执行完就显示完成的假完成问题：tool_execution_update 流式中间快照改写 partialResult，result 仅在终态写入，三处运行态判定恢复正确
- context: 用户 trace log 证实 353s/1162s 的零输出静默长命令同样全程显示完成，排除时序竞态假设
- modified:
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/ToolGroup.tsx`
- lesson: pi 内核 bash/powershell 工具在进程 spawn 瞬间就发空 tool_execution_update，任何把中间 update 写进终态字段的处理都会造成确定性假完成，与命令是否有输出、时长无关；判定运行态的字段必须只由终态事件写入

### 16:50 | Antigravity

- done: 编写 Web AI browser-use 开发方案并派发 worker 实现与验收：打通文档工作台与自由工作台 Web AI 面板直接操控，补齐 browser_wait_for（含 untilStable）与 browser_type.submit
- decision: 1) resolveTarget 隐式解析优先且仅自动命中浏览器面板，无浏览器面板时引导显式传 AI wcId 而不自动新建浏览器面板，且禁止对 kind='ai' 面板跨域 browser_navigate；2) 新增 browser_wait_for 在页面内计算 FNV-1a 哈希与文本匹配，不触发 overlay 遮罩且支持 AbortSignal；3) 对 isAiPane 豁免 consequentialActions 的 send message，保留删除/支付等高危确认
- added:
  - `docs/agent/browser-use-web-ai-dev-plan.md`
  - `src/renderer/src/hooks/useBrowserUseWebview.ts`
- modified:
  - `docs/DOCS_INDEX.md`
  - `src/main/services/browserUse/BrowserUseService.ts`
  - `src/main/services/browserUse/index.ts`
  - `src/main/services/browserUse/consequentialActions.ts`
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/main/services/permissionPolicy.ts`
  - `src/main/extensions/deferredToolsCatalog.ts`
  - `src/main/ipc/browser.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/services/browserUseBridge.ts`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `src/renderer/src/components/WebviewCard.tsx`
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/workbench/WorkbenchAiSidebar.tsx`
- unresolved: 尚未在 pnpm run dev 桌面运行时中完成端到端交互验证（见开发文档第五节手动验证清单）

### 16:40 | Codex

- done: 探索 Gemini 深度研究 canvas 的 DOM 结构，验证并完成 HTML 插图 + 全文引用的 Markdown 导出原型
- context: canvas 正文在 #extended-response-markdown-content；插图是 scf.usercontent.goog 跨域沙箱 iframe，需用 Playwright frameLocator 穿透读取 outerHTML；CUA evaluate 单次返回上限约 200KB，需分块
- decision: 插图以 4 反引号 html 代码块内嵌保持自包含；正文用 turndown 转换，sup[data-turn-source-index] 映射为脚注并按首次出现重编号
- added:
  - `scratch/gemini-canvas/build-md.mjs`
  - `scratch/gemini-canvas/report.raw.html`
  - `scratch/gemini-canvas/sources.json`
  - `scratch/gemini-canvas/fig-1.html`
  - `scratch/gemini-canvas/fig-2.html`
  - `scratch/gemini-canvas/fig-3.html`
  - `scratch/gemini-canvas/fig-4.html`
  - `scratch/gemini-canvas/fig-5.html`
  - `scratch/gemini-canvas/modular-construction-deep-research.md`
- lesson: Gemini canvas 插图 iframe 的 src 指向 scf.usercontent.goog，父页面 DOM/父 frame evaluate 读不到；用 tab.playwright.frameLocator('iframe[src*=hash]').locator('html').evaluate 可跨域读取，且成果需分块避开 200KB 返回上限
- unresolved: 尚未把该导出链路接入 MultiDeck 的 webview 导出功能；图 3/5 为 base64 大图，内嵌后 md 达 646KB

### 16:03 | Codex

- done: 修复起始页搜索框切换搜索引擎时清空已输入内容：失焦不再复位草稿，引擎按钮不抢焦点
- modified:
  - `src/renderer/src/components/free/web/useOmniboxController.ts;src/renderer/src/components/free/web/bookmarks/BrowserStartPage.tsx`

### 15:58 | Codex

- done: 移除 Omnibox 联想下拉中书签行的重复星标：保留行首来源图标，删除行尾实心星；同步组件注释与方案文档
- modified:
  - `src/renderer/src/components/free/web/OmniboxDropdown.tsx;docs/workbench/browser-chrome-parity-dev-plan.md`

### 15:53 | Codex

- done: 把受控输入选区时序经验提升到 KNOWLEDGE 并补 INDEX 路由
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`

### 15:53 | Codex

- done: 修复浏览器地址栏/起始页搜索框内联补全的选区丢失：补全后缀不再保持选中、继续输入会接在补全后
- modified:
  - `src/renderer/src/components/free/web/useOmniboxController.ts`
- lesson(promoted): 受控输入的程序化选区不能依赖 requestAnimationFrame：React 提交与 rAF 先后不确定，抢跑时 setSelectionRange 作用在旧值上被夹到末尾；应在同一 commit 的 useLayoutEffect 里落选区，并加光标在末尾的守卫避免异步候选回包二次补全

### 15:45 | Codex

- done: diff 审阅 pill 增加 find 式变更定位导航：↑/↓ 箭头与计数点击循环跳转，视口中线基准选首目标，nav-focus Decoration 持续点亮
- modified:
  - `src/renderer/src/components/workbench/markdown/diff/DiffReviewLayer.tsx`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjectionDecorations.ts`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjection.css`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjection.test.ts`

### 13:40 | Codex

- done: 修正 useWebviewLifecycle 对 did-fail-load errorCode -3 (ERR_ABORTED) 的误判：-3 不再弹「网络连接或路由切换中断」覆盖层，删除 isFirstLoadRef 门槛与 handleRetry 自激循环
- context: 用户报告 Gemini 面板弹窗反复出现、点重试无效、页面实际可加载，仅宿主 Ctrl+R 能停；根因为 -3 被当作网络故障且 handleRetry 先置 isFirstLoadRef=true 再 reload()
- decision: 按已确认方案执行：-3 一律不设 loadError；休眠/唤醒窗口、已有真实失败、仍 isLoadingMainFrame 三种情况直接 return 保留 30s 超时兜底；仅主帧已 commit http(s) 文档时收敛为就绪；isFirstLoadRef 唯一读取点就是 -3 分支，整体删除
- modified:
  - `src/renderer/src/hooks/useWebviewLifecycle.ts`
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
- lesson(promoted): ERR_ABORTED(-3) 语义是导航被新导航/取消打断，不是网络故障；渲染层不得据此弹错误覆盖层
- lesson(promoted): 错误覆盖层的重试路径若同时重置失败门槛并调用 reload()，会构成自激循环，表现为弹窗反复且重试无效
- lesson(promoted): 区分应用内导航打断源（suspend/resume、Governor 淘汰、账号切换 loadURL、登录后 reload、will-navigate 转外部浏览器）与真实网络故障，前者一律忽略 -3
- unresolved: 未做桌面端运行时取证确认具体打断源；最小等价验证为 pnpm run dev 下复现弹窗场景，或 CDP 挂 did-fail-load 记录 errorCode/validatedURL 对照主进程导航日志

### 12:14 | Codex

- done: 补提记忆归档索引、长期经验条目与被拆出的 2026-12-04 日志归档，最终工作区已干净。
- context: 上一次提交因 PowerShell 函数参数把逗号分隔文件列表拆开，导致记忆文件未全部纳入同一提交；已单独补提并确认 git status 干净。
- decision: 以工作区干净和提交内容完整为优先，不再改写已生成的提交历史；未推送。
- added:
  - `.memory/sessions/2026-12-04.md`
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`

### 12:14 | Codex

- done: 按六个独立主题提交当前工作区修改：历史还原、顶部胶囊浮层、自由模式下载、平台生图下载链路、浮层原生拖动命中、记忆归档。
- context: 提交前已运行 git diff --check、pnpm run lint、node 与 web 两侧 tsc --noEmit，均通过；未执行 pnpm run build 与桌面手动验收。
- decision: 严格按可独立回滚主题分组提交；HistoryDrawer 同时包含原生拖动与文案修改，归入 fix(drag) 提交，不拆分同一文件的相邻改动；未推送。
- added:
  - `.memory/sessions/2026-12-04.md`
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`

### 12:11 | Codex

- done: 恢复自由组合 AI 生图统一下载并修复三平台实机链路：豆包隐藏下载按钮误报、元宝预览选择器、千问 CSS hover 无法由合成事件触发的浮层问题；补统一 toast 层级、目录框 owner 与下载超时退出。
- modified:
  - `src/shared/config/selectors.ts`
  - `src/shared/utils/webviewScripts.ts`
  - `src/main/services/ImageDownloadService.ts`
  - `src/main/ipc/workbench.ts`
  - `src/renderer/src/components/free/FreeUnifiedBar.tsx`
- lesson: CSS :hover 控制的网页浮层不能依赖合成 mouseenter/mouseover；在同一 AutomationStep 中增加临时 revealSelector 展开浮层，可让 UI 与 CLI 共用同一套生成下载脚本和选择器。

### 12:02 | Codex

- done: 修复元宝历史无法恢复：会话地址为两段式 /chat/{agentId}/{conversationId}，单段只是智能体入口；单段判为不可保存后走降级档，等 SPA 跳到两段地址再机会式捕获
- context: 用户要求 A 方案且不得使已修好的 GPT/Gemini 恢复发生回归；实测 22 项断言全绿，两侧 tsc 与 eslint 通过
- decision: 方案 A 落地为：元宝单段不落库走降级档；ChatGPT 本地会话排除与 Gemini 账号段保留属实证平台知识，一并保留不删
- modified:
  - `src/shared/utils/conversationUrl.ts`
  - `src/renderer/src/store/appStore.ts`
- lesson: 元宝会话地址是两段式 /chat/{agentId}/{conversationId}（DOM 实证：首段 dt-agent-id 出现 41 次是智能体 ID，次段 data-conversation-id/dt-cid 是会话 ID）；发送瞬间只有单段，此时落库会把智能体入口当会话地址，随后 SPA 跳到两段即被判 detached，回复内容整轮丢失——截断与脱钩是同一根因

### 11:51 | Codex

- done: 修复自由模式顶部胶囊的点击态菜单打开时，点击标题栏空白区域无法关闭的问题：点击钉住菜单期间给 body 增加 free-pill-popover-open 状态类，将 .drag-region 临时降为 no-drag，使标题栏空白区首击进入渲染进程并走既有外部点击关闭链路。
- context: 用户补充反馈：网页面板空白处已能关闭，但顶部标题栏空白区仍不能。根因是标题栏属于原生 app-region 拖动命中，HTCAPTION 会吞掉点击，宿主收不到 pointerdown；hover 唤出态必须保持可拖动，不能全局禁用。
- decision: 只为点击钉住态（含 add 菜单）临时禁用 .drag-region，关闭/卸载即恢复；不引入全屏遮罩，保留胶囊内其他按钮的首击可用性。
- modified:
  - `src/renderer/src/components/free/FreeTopPill.tsx`
  - `src/renderer/src/assets/index.css`
- lesson(promoted): 标题栏内浮层的点击外部关闭必须处理原生 app-region：点击钉住期间临时把 .drag-region 降为 no-drag 可让空白区首击到达 DOM，hover 唤出态不能加，否则鼠标掠过控件就会短暂失去窗口拖动。

### 11:50 | Codex

- done: 将历史记录卡片中的平台数量文案由「个模型」改为「个平台」
- modified:
  - `src/renderer/src/components/HistoryDrawer.tsx`

### 11:45 | Codex

- done: 修复多历史记录回归：ChatGPT 未上云本地会话不再落库，Gemini 历史还原固定回原账号
- context: 用户确认历史必须回到原账号，否则恢复无意义
- decision: 历史还原口径：固定回到当初对话的账号；仅存量无账号段的旧数据回落当前账号
- modified:
  - `src/shared/utils/conversationUrl.ts`
  - `src/renderer/src/store/appStore.ts`
  - `src/renderer/src/App.tsx`
  - `src/renderer/src/pages/MainPage.tsx`
- lesson: ChatGPT 的 /c/local-chatgpt:<uuid> 是未同步云端的本地会话，服务器按该 ID 取会话返回 400 Invalid conversation；不能当可保存会话写入历史，否则还原必然打不开
- lesson: Gemini 同一会话 ID 在不同账号下互不相通，保存时必须保留 /u/N/ 账号段；但同源比对（脱钩判定）必须忽略账号段，否则前缀形态漂移（/app/x、/u/0/app/x、?authuser=N）会误判 detached
- lesson: geminiAccountUrl 由主进程在切号完成时回传当前页面 URL（可能含会话 ID 与 query），直接当 model.url 会让新面板回到旧会话并使还原前缀漂移，须归一为账号入口

### 11:43 | Codex

- done: 修复自由模式顶部胶囊三个菜单点击展开后无法通过点击网页面板空白处收起的问题：在既有外部点击/Escape 关闭链路补充 window blur 监听，覆盖 webview OOP 内点击导致的焦点切换。
- context: 用户反馈 hover 唤出与移开收起正常，问题仅限点击钉住后的失焦关闭；CDP 实测 webview 内部点击不会向宿主派发 pointerdown，但会触发宿主 window blur。
- decision: 保持 hover-intent 行为不变，仅复用统一 closePopover 增加 blur 关闭，不引入遮罩层或 IPC。
- modified:
  - `src/renderer/src/components/free/FreeTopPill.tsx`
- lesson(promoted): Electron webview 内容点击不会冒泡到宿主 DOM；需要关闭宿主浮层时，window blur/focus 变化是补充外部点击监听的关键路径。

### 11:19 | Codex

- done: 审计其他生图平台统一下载链路：确认 ChatGPT/Grok 的 blob 子窗口已由通用拦截覆盖；发现文心下载选择器可误命中非生图下载图标、智谱缺少 imageDownload 配置、百度多图一次点击会触发多次下载而批量上下文只等 1 张
- context: 在 dev profile 的 persist:shared 中仅 ChatGPT/Gemini/Grok 已登录；千问/豆包/元宝/文心/智谱均为游客态，未生成新图，未改生产代码
- decision: 先给出平台风险矩阵和修复方案，等用户批准后再改生产代码
- added:
  - `scratch/audit-probe.js`
  - `scratch/audit-page.js`
  - `scratch/cdp-target.mjs`
  - `scratch/cdp-nav.mjs`
  - `scratch/cdp-eval.mjs`
  - `scratch/audit-bundle.js`
  - `scratch/selector-audit.js`
- lesson: 生图统一下载不能只按 clicked=1 精确等待一张：百度多图会一次触发 N 个 will-download；应使用到达后静默窗口或平台声明预期数量

### 11:07 | Codex

- done: 下载默认目录按模式解耦：文档工作台仍默认工作区，自由组合改为记忆上次保存框所选目录（free_lastDownloadDir），其余模式保持 Electron 默认
- context: 用户明确要求自由模式记忆上次选择的路径；自由模式文件/Agent/导图面板同样注册工作区，回落注册池会把网页下载劫持进文档工作台
- decision: workbenchDownloadService 的 provider 语义从「工作区」泛化为「默认目录」并新增 chosenDir 回执（done 时取 item.getSavePath() 的 dirname）；首次下载无默认目录也要挂回执，否则第一次选择记不下来；仅主窗口+自由组合模式写记忆，文档工作台与快捷窗口不改写
- modified:
  - `src/main/index.ts`
  - `src/main/services/workbenchDownloadService.ts`
- lesson: will-download 里「记忆用户所选目录」必须无条件挂 done 回执：只在有默认目录时挂监听会让首次下载（正是建立记忆的那一次）丢失回执；取消下载时 savePath 为空或 state=cancelled，不写记忆
- unresolved: dev 桌面实测未执行（自由模式首次/二次下载默认位置、工作台模式回归、跨模式不互相污染）

### 11:06 | Codex

- done: 修复历史抽屉头部按钮点击失效回归：根因是窗口拖动原生化后原生 app-region 几何命中吞掉重叠区点击；方案为交互控件普惠 no-drag + 抽屉头部 drag-region + 瞬态捕获层显式 no-drag
- added:
  - `scratch/cdp-dragprobe.mjs;scratch/cdp-drawer-state.mjs;scratch/cdp-eval.mjs;scratch/win-drag-test.ps1;scratch/probe-hit.js`
- modified:
  - `src/renderer/src/assets/index.css;src/renderer/src/components/HistoryDrawer.tsx;src/renderer/src/components/ui/Modal.tsx;src/renderer/src/components/CustomDropdown.tsx;src/renderer/src/components/CustomContextMenu.tsx;src/renderer/src/components/free/file/FreeFilePaneContent.tsx;src/renderer/src/components/MindmapWorkspace.tsx;src/renderer/src/pages/WorkbenchPage.tsx;src/renderer/src/components/workbench/kbTerminalCloseConfirm.tsx;src/renderer/src/components/workbench/mermaid/MermaidLightbox.tsx;src/renderer/src/components/workbench/WorkbenchImageLightbox.tsx;src/renderer/src/components/SelectorDiagnosticsPanel.tsx;src/renderer/src/components/free/web/BrowserDownloadsButton.tsx;src/renderer/src/components/free/FreeCompanionMenu.tsx;src/renderer/src/components/workbench/agent/AgentPopover.tsx;src/renderer/src/components/workbench/KbSecondaryDock.tsx;src/renderer/src/components/workbench/WorkspaceDropdownMenu.tsx;src/renderer/src/components/SaveReplyToWorkspaceMenu.tsx`
- lesson(promoted): 原生 app-region drag 命中是纯几何减除无视叠放：浮层与标题栏重叠区会吞点击；正确模型是交互控件(button/a/input等)统一 no-drag、浮层空白保留可拖，禁止用 fixed 类一刀切 no-drag（会杀掉空白区拖动），禁止常驻隐藏 inset-0 遮罩无条件 no-drag（会减光整窗拖动）

### 11:05 | Codex

- done: 修复并实机验收自由工作台生图统一下载：ChatGPT/Grok 的 blob 子窗口下载转回原 Webview wcId，三平台共用一次目录选择，三张文件落盘且最终 toast 显示已下载 3 张
- context: 用户复测只有 Gemini 成功，ChatGPT/Grok 不落盘；成功文件出现后也没有最终提示。根因是子窗口 will-download 的 wcId 与原 Webview 批量上下文不一致，且 wait 要等所有面板结束
- decision: 在主进程 webviewManager 内拦截活动批量下载期间的 blob/data 新窗口，通过原 webContents.downloadURL 下载并 deny/关闭子窗口；保留渲染层现有 prepare 到真实点击再到 wait 流程
- modified:
  - `src/renderer/src/components/free/FreeUnifiedBar.tsx`
  - `src/main/webviewManager.ts`
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): blob 图片经子窗口下载时，will-download 的 webContents 会变成子窗口；批量目录上下文必须按原 Webview wcId 建立，并在 setWindowOpenHandler 中把 blob URL 转回原 webContents.downloadURL

### 11:03 | Codex

- done: 修复自由组合模式下载默认路径被文档工作台劫持：下载工作区提供器加 productMode 门禁，非 workbench 模式返回 null 保持 Electron 默认保存路径
- context: 自由模式下文件/Agent/导图面板同样 activateWorkspaceOwner 注册工作区，mostRecentRegisteredWorkspaceRoot 回落把 AI 面板下载的保存框默认目录指向文档工作台
- decision: 仅在 productMode==='workbench' 时返回工作区根；工作台内部三级回落不变；未改下载弹框语义与自由模式独立目录记忆（无明确需求不引入新状态）
- modified:
  - `src/main/index.ts`
- lesson: 下载默认目录的 mode 门禁必须放在所有工作区回落之前：多工作区注册池对所有模式可见，先判模式再回落才不会把非工作台模式的网页下载劫持进文档工作台
- unresolved: dev 桌面实测未执行（自由模式保存框默认位置、工作台模式回归）

### 10:35 | Codex

- done: 沉淀 UI 统一下载经验：paneId ref 寻址与 prepare 先于点击的时序约束
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`

### 10:34 | Codex

- done: 恢复自由工作台生图模式的统一下载：底部栏一键选择目录并批量触发所有 AI 面板原生下载
- modified:
  - `src/renderer/src/components/free/FreeUnifiedBar.tsx`
- lesson(promoted): 自由工作台无 ControlBar 的 slot-N 键空间；批量下载需按 paneId 从 webviewRefs 取 ref，且 prepare 必须先于真实点击建立下载上下文

## 2026-12-10

### 20:13 | agent

- done: 修复1.3.8 mac验收发现的P0/P1：菜单注入webview焦点跟踪、终端双重粘贴、tar中文名乱码、菜单本地化、AX权限升级失效引导
- modified:
  - `src/main/macAppMenu.ts`
  - `src/renderer/src/components/free/terminal/FreeTerminalPaneContent.tsx`
  - `src/main/services/archiveService.ts`
  - `src/renderer/src/pages/SettingsPage.tsx`
- lesson: webview guest的focus事件在Electron里不可靠派发，应用内焦点追踪必须用webContents.getFocusedWebContents()；xterm attachCustomKeyEventHandler返回false不会preventDefault DOM事件

### 22:49 | Codex

- done: 放大 markdown 无序列表圆点并修正首行垂直对齐：原生 ::marker 基线对齐对 CJK 光学中心偏低，改为 ::before 自绘圆点锚定首行行盒中线
- modified:
  - `src/renderer/src/components/workbench/agent/MarkdownRenderer.tsx`
  - `src/renderer/src/components/ModelOutputCard.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/assets/index.css`
- lesson(promoted): 原生 ::marker 与首行基线对齐且 font-size 在 Chromium 级联不稳定，要可控的项目符号尺寸与垂直对齐须放弃 ::marker 改 ::before 自绘；注意 font-size:0 会把 lh 单位归零，lh 依赖非零字号；BN 默认 content 字符用 (0,5,0) 结构选择器写入，普通类选择器覆盖不了 content，需用 font-size:0 旁路

### 22:07 | Codex

- done: 重排 Agent 设置：新增会话标签并迁入会话自动命名与 Agent 任务通知；原能力标签改为 Skill 和 MCP；压缩浏览器历史设置卡片为单行布局
- context: 用户认为会话自动命名不应混在模型与供应商中，并要求将通用设置中的 Agent 通知一并迁入会话标签
- decision: 会话相关行为集中到 Agent/会话标签：自动命名与任务通知同组，能力标签聚焦 Skill 与 MCP
- modified:
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/renderer/src/components/workbench/agent/AgentSessionNamingSettings.tsx`
  - `src/renderer/src/store/appStore.ts`
  - `src/renderer/src/components/free/web/history/BrowserHistorySettings.tsx`

### 21:20 | Codex

- done: 调整置顶标记到标题行最右侧
- modified:
  - `src/renderer/src/components/workbench/AgentCard.tsx`

### 21:18 | Codex

- done: 沉淀会话历史置顶的架构经验
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`

### 21:17 | Codex

- done: 对话历史支持持久化置顶
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipc/agent.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/AgentCard.tsx`

### 21:04 | Codex

- done: 分组提交当前全部未提交改动：媒体预览、性能保活、Markdown 解析、Agent 运行时/消息流、设置页 IA 与记忆记录
- decision: 按独立主题拆成 10 个 Conventional Commit，未推送；提交前已跑两侧 tsc、lint、build 与 8 个定向 markdown 单测
- added:
  - `src/renderer/src/assets/file-icons/audio.svg`
  - `src/renderer/src/assets/file-icons/video.svg`
  - `src/renderer/src/components/workbench/WorkbenchMediaPreview.tsx`
  - `src/renderer/src/components/workbench/agent/AgentThinkingLevelPicker.tsx`
  - `src/renderer/src/components/workbench/agent/SubagentWorkerGroup.tsx`
  - `src/renderer/src/components/workbench/markdown/core/overriddenBlockParseRules.test.ts`
  - `src/renderer/src/components/workbench/markdown/surfaceKeepAlive.test.ts`
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`
  - `src/main/index.ts`
  - `src/main/ipc/agent.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/agentFileChangeTracker.ts`
  - `src/main/services/imageGenTool.ts`
  - `src/main/services/webSearchTool.ts`
  - `src/main/services/workbenchService.ts`
  - `src/preload/index.ts`
  - `src/renderer/index.html`
  - `src/renderer/src/App.tsx`
  - `src/renderer/src/components/SummaryPromptSettings.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/FileTypeIcon.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentDiffReviewSettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentModelApprovalSettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentNotifySettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentSessionNamingSettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentWorkerOverlays.tsx`
  - `src/renderer/src/components/workbench/agent/SubagentWorkerCard.tsx`
  - `src/renderer/src/components/workbench/kbPanelCloseFlow.ts`
  - `src/renderer/src/components/workbench/kbTerminalCloseConfirm.tsx`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/workbench/surfaceKeepAlive.ts`
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/store/appStore.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/shared/types/agentRuntime.ts`
  - `src/shared/types/modelApproval.ts`
  - `src/shared/types/sessionNaming.ts`
  - `src/shared/types/workbench.ts`

### 20:31 | Codex

- done: 实现设置页首次进入后常驻，后续设置页与工作台往返只翻转可见性；为常驻设置页补 MCP 5 秒轮询的可见性门控；将 Markdown surface 保活收窄为最多 1 个隐藏视图、文件不超过 256KB、顶层块不超过 1000；Markdown 导入广播改为延后宏任务；补充 surfaceKeepAlive 定向单测。
- context: 用户反馈设置页与工作台、工作台与自由组合、Markdown 文件切换卡顿；开发实例 CDP 9223，工作区 D:\\DMX-Vault；改动基于已提交的阶段二 surface 保活。
- decision: 设置页保留整棵 React 树以换取暖切换，但隐藏时必须暂停 MCP 轮询；Markdown 仅灰度保活小文档，大文件继续走重建路径以控制内存和隐藏编辑器副作用。
- added:
  - `src/renderer/src/components/workbench/markdown/surfaceKeepAlive.test.ts`
- modified:
  - `src/renderer/src/App.tsx`
  - `src/renderer/src/components/workbench/surfaceKeepAlive.ts`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx`
- lesson(promoted): 被遮挡的 Electron 窗口会暂停 requestAnimationFrame，CDP 验收等待应使用定时器而非 rAF；surface 门控 store 在真实 store 订阅回调内同步冻结，隐藏视图的 activeFilePath 与内容可通过 fiber 上的 api 逐个核对。
- unresolved: 全量 markdown Vitest 仍因 scratch/markdown-inventory 语料缺失有 26 个 ENOENT，本次未补语料。

### 20:25 | Codex

- done: 修复 Agent 蓝点显示逻辑：当前前台会话不再显示蓝点，已读回报门槛从聚焦放宽为窗口可见，回报后立即清投影并丢弃在途旧快照复活的未读
- context: 用户反馈当前对话完成后蓝点先出现、过一会儿才消失；无后台任务时不应出现。主进程 settle 无条件 markUnread（AgentSessionService.ts maybeNotifyRunSettled），仅渲染层回报清除
- decision: 只改渲染层两文件，不动 IPC/主进程：AgentCard 用 windowVisible（visibilitychange）判定，hasUnreadSessions 与历史行内蓝点排除正在查看的当前会话；reportSessionViewed 立即清所有实例投影并记录回报时刻，fetchSessions 丢弃回报时刻晚于请求发起时刻的 id（5 分钟 TTL）；最小化仍保留未读，恢复后看到即已读
- modified:
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/store/agentSessionStore.ts`
- lesson(promoted): 已读回报若只改 latestUnreadIds 不改 sessions[].unread 投影，主进程 clearUnread 对已清空 id 早退不再广播，蓝点会挂到下一次快照；fetchSessions 在途旧快照同样会复活已读，需按请求发起时刻丢弃
- lesson(promoted): document.hasFocus() 在焦点被 webview/iframe 抢走时为 false，作为已读门槛会让正被看着的会话滞留未读，应改用 visibilityState
- unresolved: 自由工作台 Agent 面板硬编码 isVisible={true}（FreeAgentPaneContent.tsx），被其它面板完全遮挡时仍算可见，会漏报未读；需真实遮挡检测才能修

### 19:49 | Codex

- done: 修复 Agent Runtime 工具调用卡顿：写锁等待超时与排队状态清理、工作区扫描熔断和取消支持、web_search/image_gen 轮询降至 500ms 并支持取消/阶段更新、审批模型短时结果缓存；通过 node 类型检查、lint 和完整 build。
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/agentFileChangeTracker.ts`
  - `src/main/services/webSearchTool.ts`
  - `src/main/services/imageGenTool.ts`
- lesson: 工具调用卡顿排查应优先核对 pi 并行执行语义、宿主写锁生命周期和自定义工具的轮询/审批等待；任何跨会话 lease 都必须有等待超时与会话终结清理，长轮询工具应把 AbortSignal 传入延迟等待并发出阶段性更新。

### 19:47 | Codex

- done: 按评估方案完成首轮性能优化：设置页首次进入后常驻并用 display 切换，Markdown 导入后的附加 markdown-imported 广播延后一轮宏任务，避免与首屏编辑器布局同帧；web tsc、lint、build 全部通过
- context: 用户批准按评估方案优化设置页/工作台/自由组合/Markdown 切换卡顿
- decision: 先落低风险生命周期与首帧调度优化；页面级分包和玻璃模糊降级暂不纳入本轮生产改动，避免扩大改动面
- modified:
  - `src/renderer/src/App.tsx`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`

### 19:36 | Codex

- done: 定位设置页/工作台/自由组合/Markdown 文件切换卡顿：基线实测（设置页每次重建约 225-265ms、两模式互切 15-108ms、250k 字符 md 打开约 0.8s、主包 18.6MB 未分包）并产出优化方案（仅分析，未改产品代码）
- context: 用户报设置页<->文档工作台、文档工作台<->自由组合、Markdown 文件切换卡顿；CDP 9223 默认 dev 实例实测
- added:
  - `scratch/perf-switch/cdp.mjs`
  - `scratch/perf-switch/switch-bench.mjs`
  - `scratch/perf-switch/trace-switch.mjs`
  - `scratch/perf-switch/dom-count.mjs`
  - `scratch/perf-switch/results-switch-baseline.md`

### 19:34 | Codex

- done: 子Agent卡片改为对话流内聚合卡片（原型样式）：同回合多worker合并一张可折叠卡，完成后仍留在对话流；移除输入框上方Fleet指示器；修复worker跨会话串台（store切换清理+归属严格校验+fetchWorkers守卫+事件缓冲归属校验）
- decision: worker状态只在对话流聚合卡片一处展示，输入框上方不再重复渲染；抽屉查看子Agent详细对话保持不变
- added:
  - `src/renderer/src/components/workbench/agent/SubagentWorkerGroup.tsx`
- modified:
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/agent/AgentWorkerOverlays.tsx`
  - `src/renderer/src/components/workbench/agent/SubagentWorkerCard.tsx`
  - `src/renderer/src/store/agentSessionStore.ts`
- lesson: worker跨会话串台有四条独立路径：Fleet过滤缺parentSessionId、会话切换不清workers切片、fetchWorkers无会话守卫、handleWorkerEvent无归属校验——缺一不可

### 19:21 | Codex

- done: 修复 Agent 对话流渲染错位：用户消息排到助手回答之后（严格 assistant 定位 + message_start(user) 插入位置 + 运行中 resume 不覆盖实时时间线）
- context: 根因是 91000895 引入的 findLastAssistantIndex 允许越过末尾 user 回写上一轮 assistant；压缩后继续提问可确定性复现，无需 resume 竞态
- decision: 把定位拆成严格版（user/system 均为硬边界）与宽松版（仅 compaction_end 的 overflow 归一化保留）；写入路径找不到本回合 assistant 时新建而非回写或丢弃；放弃按消息 id 去重（pi 消息无稳定 id）；resume 改为 running 且内存已有消息时保留实时时间线
- modified:
  - `src/renderer/src/store/agentSessionStore.ts`
- lesson: renderer 事件写入路径定位最后一条 assistant 时，user 必须视为回合边界：越过 user 回写会把本轮回答接到上一轮，用户消息排到最后
- lesson: pi 内核 message_start 只写 streamingMessage、message_end 才 push 进 state.messages，运行中 resume 快照必然缺流式 assistant；toolCall 的原始字段是 type/id/name/arguments，渲染层 tool-call 是归一化后的形态，自造探针别混用
- lesson: CDP 探针验证 store 行为要用一次性 instanceKey 并清回原状；先在真实 store 重放再下结论，避免把探针载荷错误当成代码缺陷
- unresolved: 仍缺 18:13:43-18:14:55 之间确有 resumeSession 调用的直接证据（trace 只记 transcript 不记 renderer IPC），可在 dev 实例包一层 window.api.agentResumeSession 取证
- unresolved: 主进程事件时序无持久化日志（MM_AGENT_EVENTLOG 默认关闭），这类竞态只能靠推断

### 19:18 | Codex

- done: 工作台媒体预览：新增 media 分类、流式 Range 协议、原生音视频预览、AC-3 静音提示与媒体图标
- context: 按 docs/workbench/workbench-media-preview-plan.md 实施；真实 Electron 已验证全部支持格式、200MB+ 视频拖动、Range 416、切换暂停、全屏、工作区外访问拒绝与写入保护
- decision: 不引入播放器或转码依赖，复用 workbench-file 协议并为媒体扩展名单独实现流式 Range 响应；图片与 HTML 的 net.fetch 路径保持不变
- added:
  - `src/renderer/src/components/workbench/WorkbenchMediaPreview.tsx`
  - `src/renderer/src/assets/file-icons/video.svg`
  - `src/renderer/src/assets/file-icons/audio.svg`
- modified:
  - `src/shared/types/workbench.ts`
  - `src/main/services/workbenchService.ts`
  - `src/main/index.ts`
  - `src/renderer/index.html`
  - `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`
  - `src/renderer/src/components/workbench/FileTypeIcon.tsx`
- lesson(promoted): 媒体播放依赖 Range 206 流式响应；workbench-file 媒体分支必须带上 accept-ranges，且不能在 readFile 中生成 dataUrl
- lesson(promoted): React StrictMode 会执行 effect 清理，媒体组件清理时移除 src 后必须在下一次 layout effect 恢复当前 URL，否则视频会只剩原生控件不加载

### 19:12 | Codex

- done: 重做 worker 呈现原型：移除对话流聚合卡片与会话标签徽标，worker 状态只保留输入框上方一处
- modified:
  - `scratch/worker-fleet-prototype.html`
- lesson: 用户否决了同一状态多处展示的方案（对话流卡片+dock+会话徽标三处）：状态类信息只在一个位置显示，不要为了跨会话感知再加徽标/第二面板

### 19:09 | codex

- done: 移除总结提示词模板标题下的模板数量副标题，并清理对应 renderActions 计数参数
- modified:
  - `src/renderer/src/components/SummaryPromptSettings.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`

### 19:08 | codex

- done: 总结提示词模板标题并入区块标题行，打开目录/刷新/新增三个按钮移到 SectionHeader action 位，移除卡片内重复标题
- modified:
  - `src/renderer/src/components/SummaryPromptSettings.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`

### 19:06 | Codex

- done: 设计评审：后台 worker 卡片高保真原型（聚合归档+会话归属+错误去重），分析确认 WorkerFleetIndicator 泄漏 bug 根因为 fleetWorkers filter 缺少 parentSessionId 会话过滤
- added:
  - `scratch/worker-fleet-prototype.html`

### 19:04 | codex

- done: 统一设置页设置卡片风格：为会话自动命名、Agent 任务通知、变更审阅补上 glass-panel 白色卡片容器
- context: 设置项有的包在 glass-panel 卡片中，有的直接裸渲染，视觉不一致
- modified:
  - `src/renderer/src/pages/SettingsPage.tsx`

### 19:00 | codex

- done: 设置页信息架构改造：Agent 页顶部标题块移除，二级导航改为紧凑分段式控件；完成通知从 Agent/行为迁到通用/Agent 任务通知，并保留旧行为锚点兼容
- context: 按 docs/agent/agent-settings-information-architecture-plan.md 实施；用户明确不要求端到端 UI 验收
- decision: 行为页仅有一个通知项，故取消空分页，将通知归入通用并明确 Agent 任务语义
- modified:
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/renderer/src/store/appStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentNotifySettings.tsx`
- lesson: 分段式控件沿用项目已有样式：bg-black/[0.04] p-0.5 + 白色活动块 shadow-sm

### 18:52 | Codex

- done: 修复 Markdown 列表粘贴未即时识别
- added:
  - `src/renderer/src/components/workbench/markdown/core/overriddenBlockParseRules.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
- lesson(promoted): override 只替换渲染时必须继承默认 parse/parseContent/toExternalHTML，否则 markdown 粘贴的列表/代码块退化为段落

### 18:48 | Codex

- done: 后台模型调用思考强度可控化：审批/命名改走 streamSimple 显式 reasoning（complete 无 provider-neutral 通道）；配置新增 thinkingLevel（null=按模型自动），档位来自模型元数据 thinkingLevels 动态渲染；命名默认 off、审批默认 low；设置页两个配置卡新增档位选择器
- context: 用户指出档位不能硬编码三档、不同模型档位不同；并要求命名模型默认关闭思考
- decision: 档位选项完全由所选模型的 thinkingLevels 派生；thinkingLevel=null 表示按任务偏好自动归一（审批 low、命名 off）；reasoning=off 以 undefined 传给 streamSimple 表达关闭
- added:
  - `src/renderer/src/components/workbench/agent/AgentThinkingLevelPicker.tsx`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipc/agent.ts`
  - `src/preload/index.ts`
  - `src/shared/types/agentRuntime.ts`
  - `src/shared/types/modelApproval.ts`
  - `src/shared/types/sessionNaming.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/components/workbench/agent/AgentModelApprovalSettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentSessionNamingSettings.tsx`
- lesson(promoted): pi 的 ModelRegistry.complete/stream 没有 provider-neutral reasoning 通道（StreamOptions 无该字段），要显式控制思考强度必须走 streamSimple 且 reasoning 类型不含 off（关闭=undefined）；complete 的思考强度由各供应商适配器隐式默认决定，跨模型不可预期

### 18:46 | Codex

- done: 关闭 Agent 面板改为三态确认：后台运行关闭、中断并关闭、取消；中断路径首次真正调用主进程 abort，并覆盖实例名下所有运行中/待确认会话
- decision: 关闭确认复用终端确认模态，扩展为 KbPanelCloseDecision 三态结果；Agent 运行中主按钮为'后台运行'，中断降级为弱化危险文字按钮
- modified:
  - `src/renderer/src/components/workbench/kbTerminalCloseConfirm.tsx`
  - `src/renderer/src/components/workbench/kbPanelCloseFlow.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
- lesson: Agent 会话实体由主进程持有，销毁渲染面板只是释放订阅；任何'中断并关闭'必须先显式调用 agent:abort，否则只是静默断开 UI 而任务继续跑

### 18:28 | Codex

- done: 模型审批输入扩展的验收修复（两轮）：提取器状态机重写为统一扩展名检查+嵌套命令行递归分类（修 Start-Process -ArgumentList 原始场景漏报），POSIX 绝对路径 slash 剥离误伤修复，ts 扩展名补充，变量 token/超上限改为 omitted 标记机制，maxTokens 256→512 防 ask 解释截断
- context: 独立验收 worker 两轮对抗性审核发现：状态机漏报恰好击穿触发功能开发的原始场景，分类顺序又引入整串误推
- decision: 残余风险（无扩展名脚本、深度嵌套退化、TOCTOU）刻意接受并在注释声明，方向均 fail-closed 转人工
- modified:
  - `src/main/services/modelApprovalService.ts`
  - `src/main/services/AgentSessionService.ts`
- lesson(promoted): 启发式分类器的分支顺序要用对抗性输入验证：宽进策略下"整串误推为路径"与"漏报"等效——磁盘解析失败同样导致 payload 不可见；修复后必须用触发功能开发的原始真实场景做回归锚点

### 18:21 | Codex

- done: Worker 并发配额改为按读写分类并自动排队：只读 6 / 写入 2 / 全局 10，超额不再报错
- context: 用户反馈单会话 3 个 Worker 太少且超额直接报错；根因是未区分读写负载且排队机制在单会话场景下是死代码
- decision: 配额按 quotaClass 分类：只读 6 + 写入 2 之和小于全局 10，保证多会话公平；配额数字写入 subagent 工具描述避免模型盲目派发
- modified:
  - `src/main/services/SubagentService.ts`
  - `src/main/services/subagentTypes.ts`
  - `src/main/services/subagentTools.ts`
  - `src/main/services/AgentSessionService.ts`
  - `docs/agent/agent-subagent-dev-plan.md`
- lesson: Worker 写锁按 cwd 串行，写入型并发提高无收益；只读型才是真正需要放宽并发的一类

### 18:08 | codex

- done: 收窄 Agent 只读命令判定：为 git 只读子命令补充逐子命令参数校验，减少同工作区写锁的误排队
- context: 用户确认实施方案 B；仅调整 externalCommandGate，不改写锁与 UI
- decision: 新增 git 只读子命令采用 fail-closed 白名单；config/grep/cat-file/stash/worktree/symbolic-ref 单独校验参数形态；diff-tree 拒绝 --stdin
- modified:
  - `src/main/services/commandAnalyzer/externalCommandGate.ts`
  - `scratch/probe-readonly.ts`
- lesson: readOnlyCommand 同时影响写锁与 auto 模式免审批，白名单必须逐子命令校验参数，宁缺勿滥；脚本类命令（python/node 执行生成脚本）仍应视为写操作串行
- unresolved: UI 中排队提示的 powershell 若实际运行 python/node 章节生成脚本，本改动不会改善其串行等待

### 17:51 | Codex

- done: 模型审批输入扩展：近期工具调用序列（write/edit payload 可见）+ 待执行命令引用脚本文件磁盘读入，fail-closed 预算裁剪，系统提示词加 payload 可见性硬契约；参照 Claude Code auto mode 公开设计
- context: 用户审查批量翻译脚本转人工案例后确认方案并指示执行；业界对照为 Anthropic auto mode 工程博客
- decision: 不按脚本作者区分（预存与 agent 所写风险画像一致）；超长脚本绝不截断而是整体省略标注；自写轻量分词器替代 shell-quote（POSIX 语义破坏 Windows 路径）
- modified:
  - `src/main/services/modelApprovalService.ts`
  - `src/main/services/AgentSessionService.ts`
- lesson(promoted): shell-quote 的 POSIX 转义会吃掉 Windows 路径反斜杠并展开环境变量，不可用于 PowerShell 命令的保真分词

### 17:50 | Codex

- done: 修复 Agent 侧栏消息区横向滚动条与左溢出：定位到长路径在路径解析失败时回退为无宽度约束的 inline-block 代码，把消息流撑宽
- context: 截图中的红框是消息区横向滚动条，不是工作区胶囊；CDP 在 416px 内容宽下注入同款长路径后 scrollWidth 从 416 增至 619，确认根因
- decision: 在内联代码层增加 max-w-full + break-all，并对消息滚动容器加 overflow-x-hidden 兜底；不调整侧栏宽度或布局结构
- added:
  - `scratch/cdp-agent-overflow-probe.mjs`
  - `scratch/cdp-eval.mjs`
  - `scratch/agent-overflow-lower.png`
  - `scratch/agent-overflow-strip.png`
- modified:
  - `src/renderer/src/components/workbench/agent/AttachmentChips.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
- lesson(promoted): overflow-y-auto 在 CSS 计算后会令 overflow-x 也变为 auto；Markdown 的长路径回退 inline-block code 必须 max-w-full + break-all，消息流容器再用 overflow-x-hidden 防回归

### 17:48 | Codex

- done: 产出工作台媒体预览开发方案文档（零新增依赖），含实测支持格式清单、协议 Range 改造方案、图标方案与回归面核对表
- context: 基于 Electron 45.6.1/Chromium 156 实测 30 个样本（28 构造 + 2 真实文件）；确认无需 ffmpeg 依赖
- decision: 纯播放走 Chromium 原生解码，零新增依赖；ffmpeg 仅在缩略图/转码需求出现时单独评估
- added:
  - `docs/workbench/workbench-media-preview-plan.md`
- modified:
  - `docs/DOCS_INDEX.md`
- lesson: Electron 自带 ffmpeg.dll 不含 avi/wmv/flv/ts/mpeg2 解复用器；H.264+AC-3 的 mp4 画面可播但音轨解码字节为 0 静默无声，需在 UI 提示
- lesson: net.fetch(pathToFileURL) 转发自定义协议时不支持 Range（返回 200 全量），视频拖动进度必须自行解析 Range 并用 createReadStream 返回 206
- lesson: vscode-material-icon-theme 的 video.svg/audio.svg viewBox 为 32，项目现有图标为 24，拷入需归一并与相邻图标比对视觉尺寸

### 17:30 | Codex

- done: 完成 Agent 设置页信息架构调研与可执行开发文档，包含业界原则、MultiDeck 目标导航、组件迁移、深链兼容、实施顺序、验收与回滚边界
- decision: 第一阶段只调整设置页导航与组件挂载，不改 Agent IPC、持久化 key 或配置语义；旧分页和旧锚点必须兼容
- modified:
  - `docs/agent/agent-settings-information-architecture-plan.md`
  - `docs/DOCS_INDEX.md`

### 17:18 | Codex

- done: 实现工作台压缩包浏览与解压（zip/tar，安全路径校验与流式解压）
- added:
  - `src/main/services/archiveService.ts`
  - `src/renderer/src/components/workbench/WorkbenchArchivePreview.tsx`
- modified:
  - `src/shared/types/workbench.ts`
  - `src/main/ipc/workbench.ts`
  - `src/preload/index.ts`
  - `src/main/services/workbenchService.ts`
  - `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/FileTypeIcon.tsx`
  - `src/renderer/src/store/workbenchStore.ts`

### 10:04 | Codex

- done: 生图并论文档校正：并发语义、image-ready 探针时长与 0x0 画廊判定对齐现有实现
- modified:
  - `docs/agent/cli-image-generation-plan.md`
  - `docs/agent/agent-cli-dev-plan.md`
  - `build/skills/multideck-cli/SKILL.md`

### 10:02 | Codex

- done: 生图槽位补齐空出接管：空闲槽位按提交顺序领取全局最早的排队生图任务，避免尾部任务被固定槽位拖慢
- decision: 接管只在槽位队列为空时发生，追问生图任务留在单队列不参与改派
- modified:
  - `src/main/services/AgentTaskService.ts`
  - `build/skills/multideck-cli/SKILL.md`
  - `docs/agent/agent-cli-dev-plan.md`
  - `docs/agent/cli-image-generation-plan.md`

### 09:50 | Codex

- done: 同平台生图任务改为 3 槽位小并发：独立后台窗口 gen1..3，按负载分配、跨槽位排队位次与 15 分钟槽位保活
- decision: 生图新会话任务走 __agent_<platform>_gen1..3 槽位，追问仍走单队列；固定 3 并发，不引入并发池框架
- modified:
  - `src/main/services/AgentTaskService.ts`
  - `src/shared/types/agentTask.ts`
  - `build/skills/multideck-cli/SKILL.md`
  - `docs/agent/agent-cli-dev-plan.md`
  - `docs/agent/cli-image-generation-plan.md`
- lesson: 后台隐藏窗口渲染 0x0，图片是否加载必须看 naturalWidth/naturalHeight，不能看布局尺寸

### 04:12 | Codex

- done: 知识库提炼：窗口拖动/最大化原生化的实证结论写入 KNOWLEDGE 窗口章节，INDEX 路由补充 snap/app-region 触发词
- modified:
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`

### 04:11 | Codex

- done: Windows 贴靠/拖拽最大化原生实现：主窗口切换原生 app-region 拖动（支持拖到顶最大化、边缘贴靠、双击最大化/还原），最大化改走系统 zoom，新增最大化按钮悬停分屏布局浮层（Win11 6 组布局）+ window-apply-snap-zone IPC；移除 setBounds 伪最大化机器
- context: worktree 实验验证后实施，scratch/ 下留存全部合成输入测试工具（snapdrag/snaptest3/screenblack 等）
- decision: 采用原生 app-region 拖动替代 JS IPC 拖动（Windows 主窗口），辅助窗口(#quick/#diagnostics/#toolbar)与 Linux 保留 IPC 手动拖动——通过 body.native-drag 类按平台/窗口类型收敛 CSS
- modified:
  - `src/main/ipc/windowShell.ts`
  - `src/main/webviewManager.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/Layout.tsx`
  - `src/renderer/src/components/HistoryDrawer.tsx`
  - `src/renderer/src/main.tsx`
- lesson: frameless 窗口黑屏根因是 zoomed 状态下 setBounds（两套几何所有权冲突），纯原生 maximize/贴靠无黑闪（实测黑像素 0-0.8%）；原生 drag 区域根因是 HistoryDrawer fixed inset-0 no-drag 覆盖全窗减去全部 drag 区；原生 HTMAXBUTTON 不可获得，Win11 分屏浮层必须自绘（参照 VS Code）；原生 drag 区命中=非客户区，DOM 事件不派发，拖区内交互元素必须 no-drag；flex-wrap+百分比绝对定位子项+border 导致 min-content 溢出换行，浮层宽度需计入边框

### 01:25 | codex

- done: 同步 multideck-cli skill 的生图完成语义与新增 PLATFORM_LIMIT_REACHED 错误码
- modified:
  - `build/skills/multideck-cli/SKILL.md`

### 01:24 | codex

- done: 修复 Agent 并发生图时任务卡死：识别平台额度拒绝、按已加载图片判定生图完成、后台 0x0 画廊仍可提取并落盘
- context: 用户提供的 Agent 会话日志显示 3 个 image_gen 任务以 REPLY_EXTRACTION_FAILED 结束；其中一张 ChatGPT 会话实际已生成图片，另一张页面提示套餐额度不足
- decision: 保持同平台 FIFO，不引入并发会话池；先让失败任务快速终止并释放队列，避免共享 persist:shared 会话的并发冲突
- modified:
  - `src/main/services/AgentTaskService.ts`
  - `src/main/services/imageGenTool.ts`
  - `src/shared/types/agentTask.ts`
  - `src/shared/utils/webviewScripts.ts`
- lesson: 后台无头 Electron 窗口中 ChatGPT 生图画廊可能布局为 0x0 但 img 已加载；生图判定应使用 naturalWidth/naturalHeight，而不是 getBoundingClientRect
- lesson: 生图任务不能用正文稳定作为完成条件，必须等待图片就绪；平台额度提示应作为独立错误码快速失败并释放 FIFO 队列

### 01:04 | Codex

- done: 按独立主题提交当前工作区改动：工作台任务产物显隐与设置入口、生图任务完成判定和额度拒绝、压缩包支持设计文档；清理一次性测试文件
- added:
  - `docs/workbench/workbench-archive-support-plan.md`
- modified:
  - `src/shared/utils/workbenchDefaultFolders.ts`
  - `src/main/services/gitignoreService.ts`
  - `src/main/services/workbenchService.ts`
  - `src/main/services/AgentTaskService.ts`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/WorkbenchWorkspaceSettings.tsx`
  - `src/main/services/imageGenTool.ts`
  - `src/shared/types/agentTask.ts`
  - `src/shared/utils/webviewScripts.ts`
  - `docs/workbench/workbench-git-sync.md`
  - `docs/workbench/workbench-unified-notes-annotation-design.md`
  - `docs/DOCS_INDEX.md`
- removed:
  - `multideck-delete-test.txt`

### 00:53 | Codex

- done: 拆分 .multideck 内部目录与任务产物显隐，支持产物跟随 .gitignore，停止自动回写规则并跳过空任务 TXT
- modified:
  - `src/shared/utils/workbenchDefaultFolders.ts; src/main/services/gitignoreService.ts; src/main/services/workbenchService.ts; src/main/services/AgentTaskService.ts; src/renderer/src/components/workbench/WorkbenchFileTree.tsx; src/renderer/src/components/workbench/WorkbenchWorkspaceSettings.tsx; docs/workbench/workbench-git-sync.md; docs/workbench/workbench-unified-notes-annotation-design.md`

### 00:43 | Codex

- done: 研究 Windows 拖顶最大化与 Win11 分屏在本应用的实现路径：实测确认 Win+Z/Win+方向键原生 snap 在无框窗口已可用；鼠标拖动是 JS IPC 模拟移动故不触发 OS snap；Electron 45 的 app-region 原生命中测试仍有回归（HTCLIENT/HTCAPTION 不稳定）；决定性实验证实原生最大化后再走自定义 setBounds 会持久黑屏（72.5% 黑像素），即原生与自定义窗口管理混合必然互踩；snap layouts 悬停浮层因 Electron 不暴露 HTMAXBUTTON 命中，只能自绘（VS Code 同款方案）
- context: 用户提出拖顶最大化不可用+Win11 分屏需求，要求研究实现方案
- added:
  - `scratch/snap-probe-inject.mjs`
  - `scratch/snap-probe-hitchain.mjs`
  - `scratch/snap-probe-efp.mjs`
  - `scratch/snap-probe-install.mjs`
  - `scratch/snap-probe-read.mjs`
  - `scratch/snap-toggle.mjs`
- lesson: Electron 无框窗口的窗口管理必须单一所有权：要么全原生要么全自定义 setBounds，混合时 zoomed 状态下的 setBounds 会造成持久黑屏（非瞬时黑闪）；Win32 实证探测（ShowWindow/keybd_event/像素采样）比读 Electron issue 更快更准

### 00:30 | Codex

- done: 压缩包设计文档经独立 worker 评审后修订：修正 jszip 依赖性质表述（devDependencies 经 bundle 内联分发，不迁移）、加密检测路径（载入即拒非 bitFlag 扫描）、500MB 验收标准逻辑冲突；新增 symlink 穿越防御（jszip 跳过+tar 后扫清除）、zip 载入态 LRU 缓存、jar/apk 等 zip 容器纳入、docx 类别优先级约束、取消事务语义
- context: 评审结论：方向正确架构最优，修订后可实施
- modified:
  - `docs/workbench/workbench-archive-support-plan.md`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): 评审 worker 发现 P0 安全缺口：bsdtar 会原样创建压缩包内 symlink 条目为真实符号链接（Windows 实测成功落盘指向目录外），zip-slip 防护不管 symlink；独立评审对安全设计文档是必要的，自查盲区真实存在

### 00:24 | Codex

- done: 排查全项目拖拽失效（文件树/Markdown 块/标签页）：CDP + 页内真实事件探针定位到 dragstart 正常、dragend 6-10ms 即返且 dropEffect=none/无 dragover，判定 Windows 原生 OLE DoDragDrop 启动即失败；经用户重启电脑确认系统层问题，非应用回归，无需代码修复
- added:
  - `scratch/drag-min/`
  - `scratch/cdp-eval.mjs`
  - `scratch/cdp-drag*.mjs`
  - `scratch/cdp-cleanup.mjs`
- lesson(promoted): 跨组件拖拽同时失效时先做分层判定：合成 dragstart 派发正常 ≠ 原生拖拽存活；注入真实事件探针记录 dragstart/dragend 间隔、dropEffect、dragover 计数——dragend<20ms 且 dropEffect=none 即系统 OLE 层失败，先让用户验证系统其他应用能否拖拽、重启能否恢复，不要先怀疑应用代码
- unresolved: OLE 拖拽失败的具体触发条件未查明（重启即消失），若复发可用 scratch/drag-min 对照测试

