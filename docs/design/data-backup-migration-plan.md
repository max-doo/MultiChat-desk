> Created: 2026-11-30 17:12 (Asia/Shanghai)，17:28 按独立评审意见修订

# 数据备份与跨机迁移方案（压缩包 + 增量恢复）

## 背景与目标

设置页现有的"备份数据 / 恢复数据"是早期实现：导出固定 8 个 electron-store 键的 JSON，其中 `summaryModels` 已废弃、`apiConfig` 的脱敏逻辑是死代码，且完全覆盖不到产品的核心数据资产——物理导图文件（`.mindmap.md`）、总结提示词文件、默认知识库（MultiDeck Vault）、自由工作台布局、Agent 会话等。UI 宣称"历史、笔记和导图按 ID 合并"，但文件制导图实际一张都备份不了。

本方案将备份功能重新设计为**面向换机迁移场景**：

1. 导出为**单个压缩包**（zip 格式，扩展名 `.multideck-backup`，用户可直接用解压软件查看内容）。
2. 导入时读入压缩包，**逐项预览差异、按增量合并恢复**，不做整体覆盖。
3. 覆盖换机后有价值的全部数据资产（盘点见下）。
4. 明确排除敏感与机器相关数据：供应商鉴权、CLI 守护令牌、缓存、会话 Cookie（`persist:shared` 不随备份走）。

## 数据资产盘点

### 纳入备份

| 资产 | 物理位置 | 恢复方式 |
|---|---|---|
| 对话/总结历史 | `userData/history/{conversations,summaries}/` | 归档存业务数据，恢复走 `historyManager.import()` 接口合并 |
| 批注笔记（含未迁移旧笔记） | `userData/notes/` | 恢复走 `noteManager.import()` 接口合并 |
| 总结提示词 | `userData/summary-prompts/*.md` | 按文件名比对内容恢复 |
| 默认知识库 | `文档/MultiDeck Vault/` 目录树（文档、导图 `mindmaps/`、会话文档 `conversations/`、assets） | 按相对路径 + sha256 增量恢复 |
| 知识库批注 | `MultiDeck Vault/.multichat/annotations/` | **按标注 id 解析合并**（见"批注合并"节），不走文件级策略 |
| Agent 会话 | `userData/history/agent-sessions/` | 按会话目录单元（jsonl + 同名 file-changes 目录）整体复制 |
| Agent 任务与产出 | `userData/agent-tasks/*.json`、`userData/.multichat/{image,task-results}/` | 按文件复制（哈希跳过相同） |
| Agent 设置与用户技能 | `userData/agent/settings.json`、`userData/agent/skills/` | 按文件复制；settings.json 需逐字段核对剔除机器路径 |
| 可迁移配置 | `config.json`（electron-store）白名单键 | 逐键覆盖（白名单见下） |

### 明确排除

- `agent/auth.json`、`agent/models-store.json`：供应商凭据，换机后必须重新授权，绝不入包。
- `agent/compression/`、`agent/python-venv/`：压缩缓存与运行环境，体积大且可再生成。
- `cli.json`、`daemon.token`：CLI 守护进程机器相关状态。
- `Cache/`、`Partitions/`、Local Storage 等 Chromium 产物：登录态不迁移（webview 需重新登录，属预期）。
- `.multichat/frontmatter-backup/`（vault 内）与 `notes/*.migration-backup`：迁移安全网，属内部机制而非用户数据。
- `historyStorageVersion` 等内部迁移版本键：恢复数据走本机当前版本的迁移管线。

### 配置键白名单（逐键覆盖恢复）

- 主界面：`displayMode`、`models`、`productMode`、`productModeConfig`、`productModeConfigVersion`、`taskAssignmentSlots`、`taskAssignmentDisplayMode`、`debateSlots`、`multiAiSlots`、`multiAiDisplayMode`、`quickModelId`、`quickSidebarModelId`、`quickSidebarWidth`、`mindmapPlatformId`、`apiConfig`（剥离后仅含 systemPrompt / lastWebviewSummaryPlatform / taskSplitPlatform）
- 自由工作台：`freeWorkbenchPresets`、`freeWorkbenchActivePresetId`、`freeWorkbenchLive`、`freeWorkbenchDeletedBuiltinPresetIds`、`freeWorkbenchWebSearchEngine`
- 工作台外观：`workbench_contentWidth`、`workbench_editorMode`、`workbench_fileSort`、`workbench_isAiSidebar2Open`、`workbench_isLeftCollapsed`、`workbench_isRightCollapsed`、`workbench_leftPaneWidth`、`workbench_rightPaneWidth`、`workbench_rightPane`、`workbench_sidebarModelId`、`workbench_sidebar2ModelId`、`workbench_markdownBgTheme`、`workbench_docxBgTheme`、`workbench_pptxBgTheme`、`workbench_pdfBgTheme`、`workbench_imageBackgroundTheme`
- Agent 偏好：`agent_active_model`、`agent_active_provider`、`agent_permission_mode`、`agent_thinking_level`、`agent_extra_skill_dirs`（注意：后者含用户自配绝对路径，跨机可能悬空失效，属无害恢复；不含 `agent_current_session`，会话指针机器相关）
- 系统：`selectors`（用户自定义选择器覆盖）、`selectionToolbarEnabled`

**不迁移的键**（机器/路径相关）：`workbench_lastWorkspacePath`、`workbench_recentWorkspaces`、`workbench_lastActiveFilePath`、`workbench_defaultWorkspacePath`、`workbench_workspaceTabs`（打开标签状态，内容是机器路径）、`quickWindowSize`、`geminiAccountUrl`（遗留单账号功能，定案排除）。

白名单以 `src/shared/` 中的单一常量表维护，导出/导入/预览三处共用，避免再次发散。

## 压缩包格式

```
backup.multideck-backup（即 zip）
├── manifest.json             # formatVersion、app、exportedAt、appVersion、逐文件 sha256+size
├── config.json               # 白名单键子集
├── data/history/conversations/<id>.json    # 业务数据（非磁盘信封格式）
├── data/history/summaries/<id>.json
├── data/notes/<id>.json
├── data/agent-tasks/<file>.json
├── data/userdot/.multichat/image/...
├── data/userdot/.multichat/task-results/...
├── data/agent/settings.json
├── data/agent/skills/...
├── summary-prompts/<name>.md
├── agent-sessions/<sessionId>.jsonl + <sessionId>/file-changes/...
└── vault/<原始相对路径>        # 知识库完整文件树，含 .multichat/annotations，不含 frontmatter-backup
```

要点：

- **归档格式与磁盘格式解耦**。磁盘上历史文件是 `sha256(id).json` + `{version, data}` 信封，归档里统一按 `<id>.json` 存 `envelope.data` 业务数据；恢复时交给 `historyManager.import(kind, values, overwrite)` 与 `noteManager.import()`——这两个接口已实现"同 ID 相同→unchanged、不同→conflict、默认保留本机、overwrite 覆盖"，与本方案冲突策略完全一致，磁盘细节一次都不需要碰。
- `manifest.json` 记录每个归档条目的 sha256 与字节数，供导入端免解压比对、冲突判断和完整性校验。`formatVersion: 1`，导入端拒绝更高版本并提示升级应用。
- 实现用现有的 `jszip`（主进程已在用，不新增依赖），大文件走 `generateNodeStream` 流式生成。**注意：jszip 当前在 devDependencies 中、经 vite 打捆进 main bundle 才能在主进程运行（externalizeDeps 只 external dependencies）；禁止将 jszip 移入 dependencies，否则打包版 require 失败。**

## 导入流程（增量合并）

### 1. 选择与预检

用户选择 `.multideck-backup` 文件 → 主进程读取 manifest → 校验 `app` 与 `formatVersion` → 不解压业务文件，先基于 manifest 哈希与本机现状计算差异。

**性能约束**：vault 可能数百 MB，本机文件 sha256 计算必须放 worker 线程或分片让出事件循环，禁止在主进程串行同步执行（会冻结所有窗口）。

### 2. 差异预览面板

按资产分组展示计数（新增 / 相同 / 冲突）：

- 历史 / 笔记：按 ID 比对（同 ID 内容相同→相同；不同→冲突）
- 提示词：按文件名比对内容
- 知识库文件：按相对路径 + sha256 比对
- Agent 会话：按会话目录单元整体哈希比对（jsonl 与其 file-changes 目录作为一个原子单元，避免"jsonl 未变但 file-changes 落后"的半成品状态）
- 配置：列出将覆盖的键数（语义是"恢复为备份值"，不做键级冲突交互）

### 3. 冲突策略

- **历史 / 笔记**：复用现有 import 接口语义——默认保留本机，勾选"覆盖同 ID 冲突记录"后以备份为准。笔记按 id 或 sourceKey 归并、overwrite 仅在双匹配时生效，与 `noteManager.import()` 原生行为一致。
- **知识库普通文件**（文档/导图/会话文档/assets）：默认"保留双方"——冲突文件落盘为 `原名.导入-YYYYMMDD-HHmm.扩展名`；预览面板提供"以备份覆盖"开关（按组一个开关，不做逐文件交互）。
- **知识库批注（`.multichat/annotations/`）**：**单独合并规则，不参与文件级冲突策略**。文件名是路径哈希（`sha1(relativePath)`），"改名保留双方"会让改名副本永远读不到——等价于静默丢弃一边批注；直接覆盖又会丢另一边。正确做法是解析 JSON 后按标注 id 归并、`updatedAt` 大者胜（与 `moveDocumentAnnotationsAcrossWorkspaces` 的既有语义同构）。超过单文件标注上限时降级为保留本机并在恢复报告中列出。
- **配置**：白名单键直接覆盖；备份中没有的键保留本机值（合并而非清空）。

### 4. 执行与生效

- 恢复前自动备份：vault 较大时全量备份等于把导出跑两遍，因此默认只备份**将被覆盖/改名冲突的文件与将被覆盖的配置键**（通常是小集合），全量备份作为可选项。修复现有缺陷：用户取消备份时必须明确提示"将无安全网继续"或中断流程，不允许静默继续。
- 恢复期间提示"请勿发送消息/进行对话"：历史回复采集轮询在后台运行，可能覆盖刚恢复的同 ID 历史（`historyManager.update` 按 turn 合并，影响有限但存在）。不引入暂停机制，用提示控制。
- **生效语义：全部文件族（历史/笔记/导图/批注/配置）均在重启后生效**。noteManager/historyManager 是内存缓存 + 写队列架构，外部落盘文件对运行中进程不可见；不逐键做热更新，统一引导重启。
- 写入均走原子写（临时文件 + rename）；知识库恢复完成后触发 vault 重新扫描/索引刷新。

### 5. 幂等与可重试

增量合并天然幂等：恢复中断后再次导入同一压缩包，已落盘文件哈希相同→自动跳过，只补未完成部分。不需要额外的事务机制。

## 路径假设与已知边界

换机后绝对路径必然变化（`C:\Users\A` → `C:\Users\B`），各资产的韧性不同，必须明确声明：

- **vault 内批注与文档的关联**：走相对路径哈希，vault 按原相对布局恢复即幸存——这是本方案按相对路径恢复的核心理由。
- **笔记中 workbench 记录的 `workspaceRoot` 是绝对路径**：用户名变化时引用失效。`findWorkbenchByPathUnlocked` 存在按相对路径 + 内容哈希的认领兜底，在文档被再次打开时渐进修复。本方案不做批量路径改写（改写错误代价高于渐进修复），此行为为已知接受的简化。
- **Agent 会话 JSONL 首行 `cwd` 是机器绝对路径**：会话内容可阅读，但 cwd 指向旧机路径；恢复后新会话从新工作区开始，不做改写。
- **迁移再运行交互**：若恢复的备份含待迁移旧笔记，本机再跑旧笔记迁移时，`createDocumentForSource` 按 sourceKey 幂等认领已随 vault 恢复的文档，不会产生重复文档（验收标准覆盖此场景）。

## 关键设计取舍

- **zip 而非 tar/自定义格式**：用户可徒手解压查验；jszip 已在依赖树。代价是必须锁住 jszip 在 devDependencies 的位置（见上）。
- **哈希预检而非解压后比对**：差异计算只读 manifest 与本机文件哈希；幂等验收依赖哈希，属必要复杂度，但计算必须异步化。
- **"保留双方"为知识库默认冲突策略**：换机场景典型冲突是两机都编辑过同名文档，丢任何一边都不可接受；批注例外走 id 级合并（改名等于丢弃）。
- **配置白名单而非全量 config.json**：config.json 混着路径、窗口尺寸、内部版本号等机器状态，全量恢复必然引入跨机脏数据；白名单集中在 shared 一处维护，成本可控。
- **归档与磁盘格式解耦、恢复走 manager 接口**：避免复制 `sha256(id)` 信封文件时绕过版本校验与缓存一致性，复用已验证的合并语义。

## 验收标准

1. 导出产生单个 `.multideck-backup` 文件，解压后结构与本方案一致，manifest 哈希与文件内容吻合。
2. 在干净的第二个实例（`MULTIDECK_INSTANCE` 并行实例或另一台机器）导入并重启：历史、笔记、导图、知识库文档、批注、提示词、自由布局配置全部出现且可用；webview 登录态按预期不存在；供应商需重新授权。
3. 重复导入同一备份：第二次全部显示"相同"，无新增、无冲突；导入完成后 vault 目录树逐文件哈希与第一次导入完成时一致（含 agent 会话目录单元）。
4. 制造冲突：同路径不同内容文档→默认双份保留、勾选覆盖后以备份为准；同 ID 不同内容历史→默认保留本机、勾选覆盖后以备份为准；**vault 同名冲突批注文件→两边批注按 id 全量幸存**。
5. 导入中途强杀进程后重导：能完成且不产生重复文件。
6. 导入含待迁移旧笔记的备份后跑一次旧笔记迁移：不产生重复文档/批注。
7. 取消恢复前备份时流程行为符合设计（明确提示后继续或中断，不允许静默跳过）。
8. `pnpm run lint` 与定向 `tsc` 通过；`pnpm run dev` 手动走通导出→导入全流程。

## 影响面

- `src/main/ipcHandlers.ts`：`export-cache`/`import-cache` 下线，新增 `backup:export`/`backup:preview`/`backup:restore` 通道族。
- 新增 `src/main/services/backupService.ts`：归档生成/读取/差异计算/恢复执行；哈希计算在 worker 线程。
- `src/shared/types/backup.ts` + 配置白名单常量表。
- `src/preload/index.ts`、设置页备份区块 UI（分组计数预览、冲突开关、恢复期间提示、重启引导）。
- 旧格式 JSON 备份处理：明确拒绝并提示"请使用新版导出重新备份"。旧格式覆盖率太低，兼容层维护成本高于收益。
