

## 2026-12-23

### 16:14 | Antigravity

- done: 将版本 bump 到 1.3.10，补充 CHANGELOG.md 面向用户变更记录，并完成 Windows NSIS 安装包打包（dist/MultiDeck.Setup.1.3.10.exe）
- modified:
  - `package.json`
  - `CHANGELOG.md`

### 12:50 | Antigravity

- done: 执行路线1(A+轻量治理版)全部代码拆分与单测建设：Phase 1 preload 按域拆至 domains/(1739->43行，AST三多重集0差异)；Phase 2 AgentSessionService 抽离 sessionFormat.ts 与 5 个零Electron外围协作者(9109->7432行，新增29条单测)；Phase 3 两个 Store 抽离纯函数/类型层并接入 vitest(workbenchStore 7155->6730行、agentSessionStore 4156->3921行，新增21条单测)；全套门禁(lint/双侧tsc/vitest 77 files 1452 tests/build)全绿
- added:
  - `src/preload/domains/*.ts(9)`
  - `src/main/services/agent/{sessionFormat`
  - `AgentNotificationManager`
  - `AgentWorkspaceConfigService`
  - `AgentSessionNamingService`
  - `AgentModelApprovalCoordinator`
  - `AgentSessionHistoryService}.ts 及对应5份单测`
  - `src/renderer/src/store/workbench/{kbPanelLayout`
  - `workbenchPureHelpers}.ts 及2份单测`
  - `src/renderer/src/store/agent/{agentMessageHelpers`
  - `agentApprovalHelpers}.ts 及2份单测`
- modified:
  - `src/preload/index.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `vitest.config.markdown.ts`
  - `AGENTS.md`
- lesson: explainApproval 现有正则仅剥离 text/markdown 围栏而不剥离 json 围栏（纯重构未改动，后续可独立评估收紧）；Node 单测协作者使用最小结构化 store/ModelRegistry/ActiveSessionHandle 接口可彻底避开 electron-store set 重载冲突与 Electron/Pi 运行时依赖
- unresolved: 待在桌面环境完全杀干净进程冷重启 pnpm run dev 执行方案 §7.2 实机冒烟清单

### 12:02 | Codex

- done: 按主题提交 Agent 模型与目录刷新、工作区图标配色和代码拆分方案
- modified:
  - `src/renderer/src/store/agentSessionStore.ts`

### 11:53 | Antigravity

- done: 核对 AgentSessionService 最新未提交改动，并依据独立 Neon 审查意见修订路线 1（A+）开发方案至 Rev 2
- modified:
  - `docs/design/code-splitting-route-a-plus-plan.md`

### 11:48 | Codex

- done: 完成模型目录自动刷新实现并经独立 worker 两轮审查：修复 force 被在途 stale 吞掉、网关配置变更被旧请求覆盖、WorkBuddy 无指纹短路、自动刷新触发全量 OAuth 续期、快照副作用读放大、偏好清理不广播与不可回滚、运行中会话模型被替换、focus 未校验供应商状态等问题。
- context: 第一轮独立 worker 因额度限制失败，换用无历史上下文的 worker 重跑；两轮均为只读审查，未改代码。
- decision: 自动刷新范围收敛为仅 Magpie 与自定义网关；内置供应商与 WorkBuddy 只在用户手动刷新时拉取。目录刷新返回被动快照，不解析活动模型；网关适用性改用包含凭据与名称的 configVersion 判定，偏好清理放在配置复检之后。
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/customGatewayProvider.ts`
  - `src/main/ipc/agent.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentModelPicker.tsx`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): 目录刷新的在途结果必须用包含凭据/名称/协议/端点的完整配置版本判定适用性，只比 baseUrl 会让旧请求覆盖新配置。
- lesson(promoted): 后台自动刷新只做无副作用的被动投影，不解析活动模型，也不触发 OAuth 续期或远端元数据同步。

### 11:38 | Antigravity

- done: 编写路线1（A+轻量治理版）大文件拆分详细开发方案文档并更新文档索引
- added:
  - `docs/design/code-splitting-route-a-plus-plan.md`
- modified:
  - `docs/DOCS_INDEX.md`

### 11:28 | Codex

- done: 调整 Agent 模型切换生效时机：连续运行时冻结当前模型，新选择在下一条用户消息、steer、暂停后继续或显式重试时应用；移除普通切模自动中止重试并续跑。
- decision: 待生效模型与思考强度独立持久化，按会话串行化模型变更，并处理压缩补发队列与模型失效回退。
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentTranscript.tsx`
- lesson(promoted): 模型切换应按连续 Agent run 边界冻结；工具续请求、压缩和自动重试不能因用户预选下一模型而中途换模。

### 11:09 | Codex

- done: 为 Agent 供应商模型目录增加运行期自动刷新：模型选择器和供应商设置打开时按 TTL 后台刷新，窗口重新聚焦时刷新本地 Magpie；主进程统一处理并发合并、失败退避、目录差异判断，并仅由强制刷新清理收藏与最近记录。
- context: 保留启动时缓存优先和手动强制刷新；自动刷新不阻塞模型选择器，不因单次残缺目录删除用户偏好。
- decision: 复用 agent:refresh-provider-models 通道，通过 mode=stale 触发后台刷新；本地目录 TTL 30 秒，远程目录 TTL 5 分钟，失败按 30 秒至 10 分钟指数退避。
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipc/agent.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentModelPicker.tsx`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
- lesson(promoted): 模型目录自动刷新应采用缓存优先、主进程单飞与退避；用户收藏和最近记录只在强制刷新时清理，避免瞬时残缺目录造成数据丢失。

## 2026-12-19

### 23:14 | claude-code

- done: 修复工作区切换菜单及相关文件夹列表的文件夹图标配色：将设计系统重构误替换的 text-warning（深棕）恢复为图标色阶 text-accent-amber（琥珀）
- modified:
  - `src/renderer/src/components/workbench/WorkspaceMenuContent.tsx`
  - `src/renderer/src/components/workbench/agent/AgentWorkspaceCapsule.tsx`
  - `src/renderer/src/components/free-workbench/runtime/FreePaneHost.tsx`
  - `src/renderer/src/components/SaveReplyToWorkspaceMenu.tsx`
  - `src/renderer/src/components/webclip/webClipMenuContent.tsx`
- lesson(promoted): 设计系统重构时 text-amber-500 被机械替换为 text-warning；图标/分类色属于图标色阶，应使用 text-accent-amber，text-warning 仅用于告警状态文字（对比度加深后呈棕色）

### 19:14 | Codex

- done: 提交 Agent 等待确认列表去重与全放行审批模型解释改动；提交前 lint、两侧类型检查与构建通过，未做桌面交互验收
- context: 本地基于 main 分支现有提交继续分组提交；本次仅本地提交，不推送
- decision: 按独立可回退主题拆分为历史菜单去重、全放行模型解释、记忆层三个提交
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/PermissionEngine.ts`
  - `src/main/services/modelApprovalService.ts`
  - `src/shared/types/modelApproval.ts`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/agent/AgentHistoryMenu.tsx`
  - `src/renderer/src/components/workbench/agent/AgentModelApprovalSettings.tsx`
  - `src/renderer/src/components/workbench/agent/ApprovalCard.tsx`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `SESSION_LOG.md`
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`

### 18:32 | Codex

- done: Implemented explain-only model explanations for bypass-mode human approvals, with async card enrichment that never affects allow/deny decisions.
- context: Bypass-mode residual approvals can be hard for non-programmers to understand; the existing approval model and modelExplanation UI were reused.
- decision: Call the configured approval model in a dedicated explain-only prompt after the approval card is emitted; update the pending request by requestId and discard late results after resolution.
- modified:
  - `src/main/services/modelApprovalService.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/PermissionEngine.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/ApprovalCard.tsx`
  - `src/renderer/src/components/workbench/agent/AgentModelApprovalSettings.tsx`
  - `src/shared/types/modelApproval.ts`
- lesson(promoted): Model explanations are optional approval-card enrichment: run asynchronously, update by requestId, drop after resolution, and never change the permission verdict.
- unresolved: Worker permission-mode tightening after a parent switches to auto remains a separate follow-up.

### 18:14 | Codex

- done: 移除对话历史顶部重复的等待确认分组，保留历史行内待确认标记与跳转行为
- context: 后台会话请求审批时，历史面板顶部重复展示等待确认会话
- decision: 仅移除重复展示，不改动审批数据、行内状态和审批处理流程
- modified:
  - `src/renderer/src/components/workbench/agent/AgentHistoryMenu.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`

### 17:59 | Codex

- done: 修复 Agent 等待 Worker 时插入消息无法及时投递，并合并 Worker 续跑卡片、提高可写 Worker 默认轮次上限；同步记忆路由与内核契约
- context: 本轮改动合并为单笔提交；lint 与构建通过；此前隔离桌面实测前台 Worker 转后台、插入消息与完成通知。
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/SubagentService.ts`
  - `src/main/services/subagentTools.ts`
  - `src/main/services/subagentTypes.ts`
  - `src/renderer/src/components/workbench/agent/SubagentWorkerGroup.tsx`
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
- lesson: 前台 Worker 的工具等待与子会话生命周期应独立；确认 steer 入队后由工具正常返回并转后台交付，避免中断父 run 或丢失工具结果。

### 13:39 | Codex

- done: 审查 macOS DMG 体积方案并按修正方案裁剪 node-pty 跨平台/源码文件及错架构 koffi/monio
- context: 对比现有 1.3.9 Windows NSIS 与 macOS arm64/x64 DMG；解析实际 DMG 的 app.asar.unpacked 清单并验证 electron-builder 26.15.3 FileMatcher 与 afterPack 钩子
- decision: 保留 UDBZ 与 pnpm-workspace 全架构安装；mac.files 用 {,/**} 排除 node-pty Windows 预编译、third_party/deps/src/scripts 与测试/sourcemap；afterPack 仅在 macOS 按 context.arch 删除另一架构 koffi/monio，不改打包格式或共享依赖配置
- added:
  - `scripts/after-pack.cjs`
- modified:
  - `electron-builder.yml`
- lesson(promoted): electron-builder 非 Windows 打包会默认跳过 node_modules 内 .dll/.exe/.pdb，third_party/conpty 并不进入 Mac 包；真正收益来自 node-pty 的 win32 prebuild .node 及源码/测试目录（约0.5MiB bzip2）。错架构 koffi/monio 不能靠删 pnpm-workspace supportedArchitectures 否则本地跨架构 build:mac 会缺二进制，应仅在 afterPack 按 context.arch 删除 app.asar.unpacked 下另一架构目录（约0.8MiB）。DMG UDBZ(bzip2 9)与 NSIS LZMA2 的压缩算法差异仍是约10MiB差距主因。
- unresolved: 当前为 Windows 主机，无法本地重建并实测 macOS DMG；需在 macOS/CI 重跑双架构构建并对比产物大小与启动/终端输入功能

### 13:05 | Codex

- done: 发布 MultiDeck 1.3.9：编写用户向 Change Log，提交并推送本地改动，创建 GitHub Release 并上传 Windows 安装包与 macOS 双架构 DMG，触发并验证 GitHub Actions
- context: Windows NSIS 146556812 字节，SHA-256 C8EA6E832FEA4C39D9471B3926A51B01B3924A4263E41CF1AEEC39B580B11E96；macOS arm64 158116364 字节 SHA-256 6d3b0305798233dcefebbe060a2167b0acb9adc1052443c713e642cee28f0f78；x64 161111110 字节 SHA-256 7dc001785afe64f564cd6698fa5c8192d110edc289a3fb057e5d3e8bc85e50cd；Actions run 50443715932 两个 job 成功；Release 已发布为 Latest，tag v1.3.9 指向 569a1c36
- decision: node-pty 编译残留排除单独提交；macOS DMG 命名与 workflow 对齐为 -x64；先用草稿收齐三平台资产并核对摘要后再发布；Windows 包由最终 HEAD 重打并与 latest.yml 核对
- modified:
  - `CHANGELOG.md`
  - `README.md`
  - `electron-builder.yml`
  - `SESSION_LOG.md`
- unresolved: 当前机器未找到与 build/update-public-key.pem 匹配的生产 Ed25519 私钥，未生成或上传 multideck-update.json 与 multideck-update.json.sig；发布下一版本前需用该私钥签署更新清单
- unresolved: Windows EXE 未做 Authenticode 签名，macOS DMG 未做 Apple 签名与公证；SmartScreen 与 Gatekeeper 提示按现有发布配置保留

### 12:20 | Codex

- done: 将开发版 Agent 会话迁移到安装版：复制 89 个 JSONL 会话和 25 个文件变更目录，合并置顶、会话偏好与缺失面板偏好；安装版会话由 16 增至 105。
- context: 迁移前安装版进程已退出；先做 73 个文件加 config.json 的逐文件哈希备用备份，再运行迁移脚本并校验开发版全部 89 个会话与 120 个辅助文件哈希一致、安装版原有文件无丢失或改动；未启动 GUI。
- decision: 保留安装版已有全局 shell-audit.log 和重叠的面板偏好，不将它们替换为开发版数据；修正迁移脚本使用 PowerShell 7 的 -DateKind String，避免配置中的日期字符串被改写。
- modified:
  - `scratch/copy-agent-data-to-installed.ps1`

## 2026-12-18

### 19:35 | Codex

- done: 排除 node-pty 编译残留并重建 Windows NSIS 安装包，保留运行二进制和 fd/rg
- context: lint、node/web tsc、build:win:nsis 通过；新包 146556810 字节，比旧包减少 1990728 字节；SHA256 93A12D0111EAD1E97199B39B8A0E8BC5A7DA75F3CD7AB68F5FBB92CBBA560108，latest.yml 匹配，NotSigned。实包仅移除 88 项编译残留，27 个运行二进制与 9194 个保留 asar 文件内容一致；fd/rg 可执行，打包 Electron 下终端输入输出和正常退出探针通过。
- decision: 只排除工程及编译中间产物，保持 build/Release 原生模块加载路径；经验已同步 KNOWLEDGE 和 INDEX
- added:
  - `scratch/installer-size-audit/cleanup-result.md`
  - `scratch/installer-size-audit/cleanup-verification.json`
  - `scratch/installer-size-audit/verify-cleanup.cjs`
  - `scratch/installer-size-audit/terminal-smoke.cjs`
  - `scratch/installer-backups/pre-cleanup-20261218-192925/`
- modified:
  - `electron-builder.yml`
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
- unresolved: 无界面强制关闭探针收到退出事件但 console-list 辅助进程 AttachConsole failed，未列为通过；未安装或桌面手动验收，未提交推送

### 19:28 | Codex

- done: 对比 1.3.8 与最新 1.3.9 Windows 安装包并量化优化空间
- context: 直接读取两个 EXE 的 7z 清单并比较提取的 app.asar：增量 4908240 字节，其中 node-pty/build 2513645 字节、fd/rg 2309788 字节、app.asar 85921 字节；仅编译中间及工程文件压缩占 1987338 字节。报告位于 scratch/installer-size-audit/report.md，未修改配置或重打包。
- decision: 建议优先裁剪 node-pty 编译残留并保留运行二进制；整目录排除需验证 prebuilds 回退链；保留 fd/rg 离线搜索能力
- added:
  - `scratch/installer-size-audit/`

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
- lesson(promoted): 审计图标颜色漂移时不能只匹配颜色类与 <AppIcon> 同行的位置：颜色可能写在父级包裹元素上，Agent 面板还会复用 WorkbenchFileChip/FileTypeIcon 等共享组件，必须向上追溯父级并纳入共享组件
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

