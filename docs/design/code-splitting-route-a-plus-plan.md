> Created: 2026-12-23 11:34 (+08:00)
> Revised: 2026-12-23 11:51 (+08:00) — 吸收独立 Neon 审查全部 B1–B6 / H1–H4 / M1–M4 及 AgentSessionService 最新未提交改动

# 代码大文件拆分开发方案（路线 1 / A+ 轻量治理版 · Rev 2）

> 本文档为 MultiDeck 下一版本大文件瘦身的正式工程实施依据。严格限定为「低风险、高 ROI 定向拆分 + 纯函数单测基线建设」，不夹带功能迭代与状态架构重写。

---

## 1. 背景、目标与严格边界

### 1.1 当前基线、未提交改动清单与交叉影响

- **版本基线**：基于 `v1.3.9`（2026-12-19 发布）。项目当前保持接近周更节奏（`1.3.6` 12-02 → `1.3.7` 12-03 → `1.3.8` 12-12 → `1.3.9` 12-19）。
- **Phase 0 前置门槛（强制）**：截至 2026-12-23 11:51，工作区存在 **3 组未提交业务改动 + 文档/记忆层改动**：
  1. **工作区文件夹图标配色**（12-19）：`SaveReplyToWorkspaceMenu.tsx`、`FreePaneHost.tsx`、`webClipMenuContent.tsx`、`WorkspaceMenuContent.tsx`、`AgentWorkspaceCapsule.tsx`（5 个渲染层菜单/宿主组件）。
  2. **Agent 供应商模型目录运行期自动刷新**（12-23）：
     - `src/main/services/customGatewayProvider.ts`（新增 `configVersion`，**被 `AgentSessionService.ts` 直接依赖，漏提交必破编译**）
     - `src/main/services/AgentSessionService.ts`（单飞/TTL/退避/目录应用 L1914–L2205、L8128–L8250）
     - `src/main/ipc/agent.ts`
     - `src/preload/index.ts`（`agentRefreshProviderModels` 新增 `options?: { mode?: 'force' | 'stale' }`）
     - `src/renderer/src/store/agentSessionStore.ts`（新增 `ensureProviderModelsFresh` + 目录局部合并保留 `active`）
     - `AgentComposer.tsx`、`AgentModelPicker.tsx`、`AgentProviderSettings.tsx`、`AgentTranscript.tsx`、`src/renderer/src/types/agent.ts`
  3. **运行中切模型改为 `next_message` 生效与思考档位收敛**（最新改动）：
     - `src/main/services/AgentSessionService.ts`（新增 `readNextMessageModel` / `writeNextMessageModel` / `readNextMessageThinkingLevel` / `writeNextMessageThinkingLevel` / `clearNextMessageModel` / `withModelMutation` / `applyNextMessageModel` 等 L3759–L3874，新增 `clampThinkingLevelForModel` L7679–L7695，以及 `listSessions` L6755 读取 `this.readNextMessageModel(id)?.modelId ?? active.modelId`）
     - `src/preload/index.ts`（`agentSetModel` 返回 `appliedTiming: 'immediate' | 'next_message'`）
     - `src/renderer/src/store/agentSessionStore.ts`（L1910 `next_message` 提示）
  4. **文档与记忆层**：`docs/DOCS_INDEX.md`、`docs/design/code-splitting-route-a-plus-plan.md`、`.memory/INDEX.md`、`.memory/KNOWLEDGE.md`、`SESSION_LOG.md`，以及未追踪的 `.memory/sessions/2026-12-15.md`、`2026-12-16.md`。
- **最新改动与路线 1 的交叉影响结论**：新增逻辑主体位于核心切模型与供应商目录刷新（属核心层 / Batch 2），与路线 1 的 5 个 Batch 1 边界**无结构冲突**；仅 **3 处交汇点**须显式纳入本方案：
  1. `clampThinkingLevelForModel`（L7679–L7695）物理位于 Batch 2.4 区间内，须随 `findConfiguredModel` / `resolveThinkingLevelForModel` 一并**原地保留在主服务**（且 2.3 / 2.4 均不调用它，不进 `Deps`）。
  2. Batch 2.5 `listSessions`（L6755）依赖 `Deps.readNextMessageModel`，单测须覆盖 `nextMessageModel` 优先覆盖 `active.modelId`。
  3. Phase 1 `domains/agent.ts` 搬迁须包含 `agentSetModel`（`'immediate' | 'next_message'`）与 `agentRefreshProviderModels`（`options?: { mode?: 'force' | 'stale' }`）最新签名。
- **纪律与行号说明**：动手任何拆分之前，必须先按主题独立提交上述未提交改动并确保工作树干净，严禁把功能改动与结构拆分混在同一个 commit。下文引用的行号均为 **2026-12-23 11:51 磁盘实测快照**；实施时以符号名定位并在 Phase 0 提交后复核边界。

### 1.2 核心目标与量化清单

用 **3–4 天**可控工期完成全仓「体量 × 近 30 天修改频次」ROI 最高的三组瘦身，并为后续完整阶段四（Store 状态层模块化，参见 [ai-workbench-store-modularization-acceptance.md](../workbench/ai-workbench-store-modularization-acceptance.md)）建立零 DOM 纯函数单测基线：

| 阶段 | 目标文件 | 现状规模（实测快照） | 近 30 天提交 | 目标形态 | 预计新增校验/测试 |
| --- | --- | --- | ---: | --- | --- |
| **Phase 1** | `src/preload/index.ts` | 1,739 行 / **373** 顶层键 / **164** 嵌套键 / **589** 处 `ipcRenderer.*` | **90** | 主入口收敛至 ~80 行 + `src/preload/domains/` 下 8 个域文件 + `shared.ts` | 三多重集校验脚本（`scratch/route-a-plus/verify-preload.py`）+ `out/preload/` 产物检查 |
| **Phase 2** | `src/main/services/AgentSessionService.ts` | **9,109** 行 | **64** | 前置抽零 Electron `sessionFormat.ts` + 剥离 5 个高内聚外围协作者至 `src/main/services/agent/`，削减约 **1,800 行**（降至 ~7,300 行），对外 public API 零变化 | 5 份 vitest 单测（落入现有 `src/main/services/**/*.test.ts` 匹配范围） |
| **Phase 3** | `src/renderer/src/store/workbenchStore.ts`<br>`src/renderer/src/store/agentSessionStore.ts` | 7,155 行<br>**4,156** 行 | **53**<br>**40** | 抽出无副作用纯函数与纯类型层至 `store/workbench/` 与 `store/agent/`，原文件保留全部 re-export 与 facade | 4 份纯函数 vitest 单测（接入 `vitest.config.markdown.ts`，Node 无 DOM 环境） |

### 1.3 明确非目标（红线）

以下事项在本轮明确**不做**，如实施过程中发现必须触碰，应立即中止对应批次并触发重评（见第 7.4 节）：

1. **契约零变化**：不改任何 IPC 通道名、参数结构、`{ success, data?, error? }` 返回结构、`window.api` 键名/类型签名，也不修改任何持久化键名、配置行为或数据格式。
2. **不动 Agent 核心状态机**：不碰 `AgentSessionService` 的 Pi 会话 run / steer / queue / compaction / rewind / fork / `next_message` 切模型锁 / 写锁协调 / Worker 装配链路，也不提前推进 Batch 2 项（文件变更回滚 ~1,000 行、供应商目录/刷新退避/凭据 ~1,100 行）。
3. **不动两个 Store 的状态与实例层**：不拆 `workbenchStore.ts` 内 5,740 行 `createWorkbenchPaneStore` 工厂闭包；不改 `agentSessionStore.ts` 多实例注册表、全局审批镜像、中央 Pi 事件 Dispatcher 及 Provider 层级。
4. **明确绕开的高危/稳定大文件**：
   - `GenOfficeEditorShell.tsx`（13,047 行，近 30 天仅 6 次）：上游移植壳，存在 `extensions → table-formula → field-results → extensions` 循环依赖求值顺序 TDZ 约束，拆碎为负收益。
   - `src/main/webviewManager.ts`（2,840 行）：牵涉全局 `persist:shared` Session、Win/Mac 双平台登录及退出防崩溃。
   - `WorkbenchFileTree.tsx`（3,165 行）：拖拽落点与 Windows `Preferred DropEffect` 剪贴板互操作易回归。
   - `src/main/vendor/`、`src/renderer/vendor/genoffice-docs/`、`src/main/services/workbenchService.ts`（留待下一阶段）、`src/renderer/src/assets/index.css`（可选延后）。
5. **不引入新依赖或框架**：不新增任何生产依赖，不引入 DI 容器或状态管理库。
6. **不改动无关预存测试**：禁止为消除既有语料缺失失败而修改 `irRoundtrip.test.ts` 或 `endToEnd.test.ts`（见 §3.3）。

---

## 2. 总体实施排期与批次策略

### 2.1 阶段与子批总览

| 顺序 | 批次 | 主要内容 | 预计工时 | 建议提交信息 | 门禁 |
| --- | --- | --- | ---: | --- | --- |
| 0 | **Phase 0** | 按主题提交工作区 3 组未提交业务改动与文档改动、准备三多重集校验脚本、跑通出发点基线 | 0.25 天 | （按既有主题分别提交） | 基线门禁（含 2 个语料文件豁免说明）全绿 + `git status` clean |
| 1 | **Phase 1** | `src/preload/index.ts` 按域拆分至 `src/preload/domains/` | 0.5–1 天 | `refactor(preload): split window.api bridge into domain modules` | `verify-preload.py` 三多重集 diff 为空 + `out/preload/` 仅 `index.js`/`guest.js` + 全套门禁 |
| 2 | **Batch 2.1** | 剥离 `AgentNotificationManager`（~137 行）+ 单测 | 0.2 天 | `refactor(agent): extract AgentNotificationManager` | 全套门禁 + 新单测通过 |
| 3 | **Batch 2.2** | 剥离 `AgentWorkspaceConfigService`（~167 行）+ 单测 | 0.25 天 | `refactor(agent): extract AgentWorkspaceConfigService` | 全套门禁 + 新单测通过 |
| 4 | **Batch 2.3** | 剥离 `AgentSessionNamingService`（~397 行）+ 单测 | 0.4 天 | `refactor(agent): extract AgentSessionNamingService` | 全套门禁 + 新单测通过 |
| 5 | **Batch 2.4** | 剥离 `AgentModelApprovalCoordinator`（~395 行）+ 单测 | 0.45 天 | `refactor(agent): extract AgentModelApprovalCoordinator` | 全套门禁 + 新单测通过 |
| 6 | **Batch 2.5** | 前置抽 `sessionFormat.ts` + 剥离 `AgentSessionHistoryService`（~693 行）+ 单测 | 0.5 天 | `refactor(agent): extract sessionFormat and AgentSessionHistoryService` | 全套门禁 + 新单测通过 |
| 7 | **Batch 3.1** | 抽离 `workbenchStore.ts` 纯类型与纯函数（2 模块）+ 2 份单测 | 0.5 天 | `refactor(workbench): extract pure layout and tab helpers from store` | 全套门禁 + 新单测通过 |
| 8 | **Batch 3.2** | 抽离 `agentSessionStore.ts` 纯函数（2 模块）+ 2 份单测 | 0.5 天 | `refactor(agent): extract pure message and approval helpers from store` | 全套门禁 + 新单测通过 |
| 9 | **Phase 4** | 桌面 `pnpm run dev`（**含冷重启**）实机冒烟 + 文档/记忆层收尾 | 0.25–0.5 天 | `docs: update repository guide for split module directories` | 实机清单全部通过 + `session_log.py` 已登记 |
| — | **合计** | — | **3.7–4.45 天** | **每子批独立 commit，支持单批 `git revert`** | — |

### 2.2 依赖关系与执行顺序

Phase 1、Phase 2、Phase 3 之间互相解耦，建议严格按 `0 → 1 → 2.1 → 2.2 → 2.3 → 2.4 → 2.5 → 3.1 → 3.2 → 4` 顺序串联执行：

```mermaid
flowchart LR
    P0["Phase 0: 冻结基线 + 校验脚本"] --> P1["Phase 1: preload 按域拆分"]
    P1 --> P2["Phase 2: sessionFormat + Agent 2.1-2.5"]
    P2 --> P3["Phase 3: Store 纯逻辑 3.1-3.2 + 单测"]
    P3 --> P4["Phase 4: dev 冷重启冒烟 + 文档收尾"]
```

---

## 3. Phase 0：前置基线冻结与机器校验脚本准备（0.25 天）

### 3.1 按主题提交当前全部未提交改动

逐组核对并独立提交（确保每个中间 commit 都能独立编译）：

1. **主题 1（文件夹图标配色）**：`SaveReplyToWorkspaceMenu.tsx`、`FreePaneHost.tsx`、`webClipMenuContent.tsx`、`WorkspaceMenuContent.tsx`、`AgentWorkspaceCapsule.tsx`。
2. **主题 2（模型目录自动刷新 + `next_message` 切模型）**：必须包含 **`src/main/services/customGatewayProvider.ts`**（`configVersion`）、`src/main/services/AgentSessionService.ts`、`src/main/ipc/agent.ts`、`src/preload/index.ts`、`src/renderer/src/store/agentSessionStore.ts`、`src/renderer/src/types/agent.ts` 及对应 Agent UI 组件（若按两个独立提交拆开，须确认 hunk 边界互不破坏编译）。
3. **主题 3（文档与记忆层）**：`docs/DOCS_INDEX.md`、`docs/design/code-splitting-route-a-plus-plan.md`、`.memory/INDEX.md`、`.memory/KNOWLEDGE.md`、`SESSION_LOG.md`（未追踪的 `.memory/sessions/2026-12-15.md`、`2026-12-16.md` 按仓库归档规则决定是否一并提交）。

完成后确认 `git status` 为 clean。

### 3.2 生成 Preload 基准快照与三多重集校验脚本

遵循 `KNOWLEDGE.md` 中 `ipcHandlers` 拆分实证经验：**完整性核验禁止人工目测、禁止缩进正则、禁止 `sort -u` 去重 diff**，必须使用**字符串/注释感知的括号深度状态机（或 TypeScript compiler API `ts.createSourceFile`）+ 多重集比对**。

在 `scratch/route-a-plus/`（gitignored，不入库）新建 `verify-preload.py`，在拆分前执行 `--snapshot` 记录 `scratch/route-a-plus/preload-baseline.json`，包含 **3 份多重集**：

1. **`const api = { ... }` 顶层键多重集**：审计实测基准 **373 个键**（每个键计数 = `1`）。注：此前基于 2 空格缩进正则得到的 `372` 漏计了 `src/preload/index.ts:1656` 的 `genofficeSpellIgnore`（该行实际为 **6 空格缩进**）。
2. **嵌套命名空间路径键多重集（`ns.method`）**：审计实测 **9 个嵌套命名空间共 164 个内部方法**（无三层嵌套）：
   - `workbench`（97）、`annotations`（18）、`browserBookmarks`（10）、`terminal`（9）、`browserHistory`（8）、`browserDownloads`（8）、`diffReview`（7）、`browserPermissions`（4）、`webclip`（3）。
   - 另 4 个非 IPC 顶层项为：`appearanceGetInitialState`、`platform`、`genofficeSpellMisspelled`、`genofficeSpellSuggestions`。
3. **全部 `ipcRenderer.(invoke|send|sendSync|on|once|removeListener)` 字面通道多重集**：审计实测基准 **589 处**，明细如下：

| `ipcRenderer` 方法 | 审计基准次数 | 动态非字面通道数 |
| --- | ---: | ---: |
| `invoke` | 444 | 0 |
| `send` | 16 | 0 |
| `sendSync` | 1 | 0 |
| `on` | 64 | 0 |
| `once` | 0 | 0 |
| `removeListener` | 64 | 0 |
| **合计** | **589** | **0** |

### 3.3 出发点基线验证（含已知预存豁免项）

```powershell
pnpm run lint
npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false
npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false

# 必过 vitest 基线（exit 0）：排除 2 个依赖 gitignored 本地语料的预存 ENOENT 测试
npx vitest run -c vitest.config.markdown.ts --exclude "**/irRoundtrip.test.ts" --exclude "**/endToEnd.test.ts"

pnpm run build
```

> **已知预存豁免项实证（禁止本轮修改）**：全量 `npx vitest run -c vitest.config.markdown.ts` 当前因本地缺失 `scratch/markdown-inventory/corpus/*.md` 必败（退出码 1，`Test Files: 2 failed | 68 passed (70)`，`Tests: 26 failed | 1413 passed`）：
> - `src/renderer/src/components/workbench/markdown/core/irRoundtrip.test.ts`（9 项 `ENOENT`）
> - `src/renderer/src/components/workbench/markdown/harness/endToEnd.test.ts`（17 项 `ENOENT`）
>
> 其余 68 份测试文件均通过，`lint` 与双侧 `tsc` 基线均为 exit 0。

---

## 4. Phase 1 详案：`src/preload/index.ts` 按域拆分（0.5–1 天）

### 4.1 现状审计要点

- `src/preload/index.ts` 共 **1,739 行**：
  - L1–L184：跨进程 shared type 导入。
  - L186–L221：4 个本地 wire 接口（`FileData`、`GetFileInfoResult`、`AgentApprovalRequestWire`、`AgentApprovalSettledWire`）。
  - L223：`const initialAppearanceState = ipcRenderer.sendSync('appearance:get-state-sync') as AppThemeState`。
  - L225–L1721：`const api = { ... }`，共 **373 个顶层键**（含 9 个嵌套命名空间共 **164 个内部方法**）。
  - L1723–L1735：`contextBridge.exposeInMainWorld('electron', electronAPI)` / `('api', api)`（含非隔离回退）。
  - L1737–L1739：`export type API = typeof api` 与两条 `export type *` 重导出（`../shared/types/workbench`、`../shared/types/annotations`）。
- **契约与打包零改动依据**：
  - `src/preload/index.d.ts` 与 `src/renderer/src/env.d.ts`（含 `UpdateState` 派生）均直接派生自 `API`，**无需修改**。
  - `src/preload/guest.ts` 仅导入 `electron` 与 `../shared/utils/browserShortcuts`，不与 `./domains/*.ts` 共享代码；主窗口配置 `sandbox: false`；`electron.vite.config.ts` 中 `preload.build.rollupOptions.input` 仅声明 `index` 与 `guest`，新增本地相对 import 会自动被 rollup 打包进 `out/preload/index.js`。

### 4.2 目标目录与域划分

> **与 `src/main/ipc/` 的映射说明**：主进程存在 `src/main/ipc/misc.ts`，preload 侧不单设 `misc.ts`，而是按职责归并至 `domains/windowShell.ts`（`quick*`/`tray*`/`diagnostics*`）与 `domains/workbench.ts`（图片下载、划词工具栏与权限）。经源码核对，下表 8 个域覆盖全部 **373 个顶层键** 与 **164 个嵌套键**，0 遗漏、0 冲突。

```text
src/preload/
├── index.ts                      # ~80 行：顶层 sendSync + 聚合 8 域 + exposeInMainWorld + 类型导出
├── index.d.ts                    # 不动
├── guest.ts                      # 不动
└── domains/
    ├── shared.ts                 # 4 个本地 wire 接口（FileData / GetFileInfoResult / AgentApproval*Wire）
    ├── windowShell.ts            # createWindowShellApi(initialAppearanceState)
    ├── notesMindmap.ts           # notesMindmapApi
    ├── historyBackup.ts          # historyBackupApi
    ├── automationSession.ts      # automationSessionApi
    ├── browser.ts                # browserApi
    ├── workbench.ts              # workbenchApi
    ├── agent.ts                  # agentApi
    └── genoffice.ts              # genofficeApi
```

| 文件 | 归属 API 键 / 命名空间 | 特殊依赖与注意 |
| --- | --- | --- |
| `domains/shared.ts` | `FileData`、`GetFileInfoResult`、`AgentApprovalRequestWire`、`AgentApprovalSettledWire` | 纯类型定义；各域**保留显式 `ipcRenderer.on` + `removeListener` 写法**，不引入动态封装函数，确保静态多重集脚本 100% 可审计 |
| `domains/windowShell.ts` | `appearanceGetInitialState`、`appearanceGetState`、`appearanceSetTheme`、`appearanceSetGradientEnabled`、`onAppearanceChanged`、`platform`、`minimizeWindow`、`maximizeWindow`、`closeWindow`、`setWindowAlwaysOnTop`、`tray*`、`notifyQuitGuardReady`、`onAppQuitRequested`、`respondAppQuit`、`onWindowCloseRequested`、`respondWindowClose`、`quick*`、`onQuick*`、`onMainAskSidebar`、`diagnostics*`、`onDiagnostics*`、`stateSync`、`onStateChangedRemote`、`shortcut*`、`selectFile`、`getFileInfo`、`readClipboard*`、`writeClipboardText`、`cleanupPasteTemp`、`createTempUploadFile`、`cleanupUploadTemp`、`sendMouseClick`、`sendMouseMove`、`extractGeminiCanvasFrames`、`dispatchFileDrop`、`store*`、`summaryPrompts*`、`onSummaryPromptsChanged`、`writeTempMarkdown`、`openExternal`、`onWindowVisibility`、`onWindowZoomState`、`applySnapZone`、`windowDrag*`、`onSystemMemoryPressure`、`onSystemRenderProcessGone` | 导出工厂函数 `createWindowShellApi(initialAppearanceState: AppThemeState)`；`platform: process.platform` 与 `windowDrag*` 的 `process.platform` 均保持原样 |
| `domains/notesMindmap.ts` | `notes*`、`onNotesChanged`、`onNotesMigrationProgress`、`onNoteCapture`、`onAnnotationCapture`、`onAnnotationCaptureError`、`mindmaps*`、`mindmapLibrary*`、`onMindmapSelection`、`onMindmapTaskChanged`、`webclip` 命名空间 | 从 `../../shared/types/notes`、`annotations`、`webclip` 按需导入 |
| `domains/historyBackup.ts` | `history*`、`summaryHistory*`、`onHistoryChanged`、`backup*`、`migration*` | 对齐 `ipc/historyBackup.ts` |
| `domains/automationSession.ts` | `taskSplit*`、`onTaskSplitChanged`、`update*`、`onUpdateStateChange`、`getAppVersion`、`cli*`、`cache*`、`session*`、`onExternalAuthStatus`、`onGeminiAccountSwitched`、`automation*`、`getPlatformAuthStates` | 对齐 `ipc/automationSession.ts` |
| `domains/browser.ts` | `openBrowserWindow`、`onWebviewContextMenu`、`executeWebviewContextMenuAction`、`onWebviewFindShortcut`、`onWebviewZoomGesture`、`registerWebviewType`、`onWebviewOpenLinkInternal`、`onWebviewBrowserCommand`、`syncFreeBrowserPanes`、`onWebviewOpenBrowserPane`、`browserBookmarks`、`browserHistory`、`browserPermissions`、`onBrowserPermissionRequest`、`browserDownloads`、`onBrowserDownloadsChanged`、`browserUse*`、`onBrowserUse*` | 对齐 `ipc/browser.ts` |
| `domains/workbench.ts` | `saveImageFromURL`、`downloadAllImages`、`triggerNativeDownloads`、`waitNativeDownloads`、`toolbarAction`、`toolbarHide`、`selection*`、`onInputMonitoringSuspected`、`workbench` 命名空间、L1149–L1179 顶层兼容方法（`workbenchSelectFolder` ~ `workbenchDeleteNodes`）、`annotations` 命名空间、`diffReview` 命名空间 | **保留** L1149–L1179 全部顶层兼容键，本轮不删除旧入口 |
| `domains/agent.ts` | `agent*`、`mcp*`、`agentWorker*`、`onAgent*`、`terminal` 命名空间 | 复用 `shared.ts` 中的 wire 接口；**保留最新签名** `agentSetModel`（`'immediate' | 'next_message'`）与 `agentRefreshProviderModels`（`options?: { mode?: 'force' | 'stale' }`） |
| `domains/genoffice.ts` | `officeEdit*`、`genoffice*`（**含 L1656 `genofficeSpellIgnore`**） | **必须**从 `'electron'` 导入 `webFrame`（供 `genofficeSpellMisspelled`、`genofficeSpellSuggestions` 使用）；迁出时顺手把 `genofficeSpellIgnore` 缩进对齐 |

### 4.3 `src/preload/index.ts` 目标形态

```ts
import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type { AppThemeState } from '../shared/types/appAppearance'
import { createWindowShellApi } from './domains/windowShell'
import { notesMindmapApi } from './domains/notesMindmap'
import { historyBackupApi } from './domains/historyBackup'
import { automationSessionApi } from './domains/automationSession'
import { browserApi } from './domains/browser'
import { workbenchApi } from './domains/workbench'
import { agentApi } from './domains/agent'
import { genofficeApi } from './domains/genoffice'

// 同步读取仅在 preload 顶层执行一次，避免每次调用重复 sendSync 阻塞渲染线程
const initialAppearanceState = ipcRenderer.sendSync('appearance:get-state-sync') as AppThemeState

const api = {
  ...createWindowShellApi(initialAppearanceState),
  ...notesMindmapApi,
  ...historyBackupApi,
  ...automationSessionApi,
  ...browserApi,
  ...workbenchApi,
  ...agentApi,
  ...genofficeApi
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore - 非隔离上下文直接挂载 window，类型定义在 env.d.ts
  window.electron = electronAPI
  // @ts-ignore - 非隔离上下文直接挂载 window，类型定义在 env.d.ts
  window.api = api
}

export type API = typeof api
export type * from '../shared/types/workbench'
export type * from '../shared/types/annotations'
```

### 4.4 必避陷阱（代码审计实证）

1. **`initialAppearanceState` 单次同步调用**：绝不可移入 `appearanceGetInitialState()` 函数体内部，也绝不可在多个域文件各自调用 `sendSync`。
2. **`webFrame` 拼写桥导入**：`genoffice.ts` 必须显式 `import { ipcRenderer, webFrame } from 'electron'`。
3. **对象展开静默覆盖 + 嵌套方法改名假绿**：`{ ...a, ...b }` 若两域同名会静默覆盖；若只校验顶层键与通道名，嵌套命名空间内方法被误改名/覆盖（例如 `workbench.readFile` 改成别的名字但通道名未变）会出现假绿。必须依赖下述三多重集校验。
4. **双 `tsconfig` 校验陷阱**：`tsconfig.web.json` 通过 `src/preload/index.d.ts` 间接包含 `src/preload/index.ts` 及所有 `./domains/*.ts`，但 web 配置不含 `electron-vite/node` 类型。域文件所有方法须保留显式参数与返回类型标注，且禁止导入 Node 专属模块（`fs`、`path`、`os` 等）。
5. **共享 chunk 与热重载陷阱**：严禁让 `src/preload/guest.ts` 导入 `./domains/*.ts`；每次构建后检查 `out/preload/` 仅产出 `index.js` 与 `guest.js`；实机验收前必须**完全退出并冷重启 `pnpm run dev`**（`KNOWLEDGE.md` 实证 preload 修改不会随热重启生效）。

### 4.5 `verify-preload.py` 三多重集校验规范

```python
# 脚本置于 scratch/route-a-plus/verify-preload.py（不入库）
# 禁止使用缩进正则（如 ^  (\w+):）——必须先剥离注释与字符串字面量，
# 使用括号深度状态机（或调用 TS compiler API ts.createSourceFile）解析对象字面量：
#
# 1. 顶层键多重集：
#    - baseline: index.ts 中 `const api = { ... }` 的 depth == 1 属性键（基准 373）
#    - current:  domains/*.ts 中导出对象或 createWindowShellApi `return { ... }` 的 depth == 1 属性键
#    - 断言：各域键集合两两交集为空（duplicate_keys == []），且 Counter(current) == Counter(baseline)
#
# 2. 嵌套路径键多重集：
#    - 提取所有 depth == 2 属性路径 `<ns>.<method>`（基准 164 项：workbench 97 / annotations 18 / ...）
#    - 断言：无重复路径且 Counter(current_nested) == Counter(baseline_nested)
#    - 若出现 depth >= 3 的嵌套对象，脚本报错提示人工核验
#
# 3. IPC 通道多重集：
#    - baseline: 扫描 index.ts；current: 扫描 index.ts + domains/*.ts
#    - 提取所有 `ipcRenderer.<method>(...)` 总调用数，必须与字面量匹配数严格相等（无动态通道）
#    - 断言：Counter(current_channels) == Counter(baseline_channels)（基准 589：invoke 444 / send 16 / sendSync 1 / on 64 / removeListener 64）
```

---

## 5. Phase 2 详案：`AgentSessionService.ts` Batch 1 外围协作者剥离（1.5–2 天）

### 5.1 架构模式、共享层与公共前置约束

- **放置目录**：`src/main/services/agent/`（新建）。
- **注入模式**：每个协作者为独立类，构造函数接收显式 `Deps` 接口；`AgentSessionService` 在构造函数中实例化协作者，并将原 `public` 方法保留为 1–3 行薄委派。`src/main/ipc/agent.ts`、事件名、`store` 键名与会话文件格式**零修改**。
- **零 Electron 运行时共享模块（前置抽取，解决循环依赖与 Vitest 崩溃）**：
  - 新建 **`src/main/services/agent/sessionFormat.ts`**（零 Electron / 零 `webviewManager` 依赖），迁出跨主服务与 Batch 2.5 共用的 **4 个运行时值 + 3 个类型**：
    - 运行时值：`collapseExpandedSkillBlocks`（原 L437，主服务 7 处 + 2.5 `buildExportTranscript`）、`FORK_ORIGIN_CUSTOM_TYPE`（原 L425）、`USER_RAW_INPUT_CUSTOM_TYPE`（原 L426）、`WORKER_ORIGIN_CUSTOM_TYPE`（原 L427）。
    - 类型：`SessionListItem`（原 L320）、`UserRawInputCustomData`（原 L486）、`ForkOriginCustomData`（原 L491）。
  - `AgentSessionService.ts` 从 `./agent/sessionFormat` 导入并保留 `export type { SessionListItem }` 兼容外部调用方；严禁任何 `agent/*.ts` 反向 import `../AgentSessionService`。
- **收窄 `getPi` 依赖类型**：主服务的 `PiModule`（原 L182）未导出；2.3 / 2.5 的 `Deps` 仅声明各自所需的最小结构类型（如 `getPi: () => Promise<{ SessionManager: typeof SessionManagerType }>`）。
- **原地保留在 `AgentSessionService.ts` 的 4 个共享/相邻辅助（搬迁时切勿误切）**：
  - `withTimeout`（**L7597–L7605**）：物理位置夹在 Batch 2.3 与 2.4 之间，由 2.3 与 2.4 共用，经 `Deps` 注入。
  - `findConfiguredModel`（**L7655–L7666**）与 `resolveThinkingLevelForModel`（**L7667–L7678**）：由 2.3 与 2.4 共用，经 `Deps` 注入。
  - `clampThinkingLevelForModel`（**L7679–L7695**，最新未提交改动新增）：物理位于 Batch 2.4 区间内，但**仅由主服务** `setThinkingLevelLocked`（L8073）与 `getActiveModelInfo`（L8522）调用，2.3 与 2.4 均不使用，原地保留且不进 `Deps`。
- **单测自动纳管**：`vitest.config.markdown.ts` 已包含 `'src/main/services/**/*.test.ts'`，`src/main/services/agent/*.test.ts` 无需改配置即可自动运行。

### 5.2 Batch 2.1：`AgentNotificationManager`（~137 行，风险：极低）

- **目标文件**：`src/main/services/agent/AgentNotificationManager.ts`
- **剥离范围**：原 **L5054–L5190**
- **迁出私有状态**：`unreadSessionIds = new Set<string>()`、`liveNotifications = new Set<Notification>()`
- **迁出方法**：
  - Public 委派：`getNotifyConfig`、`setNotifyEnabled`、`listUnreadSessionIds`、`markUnread`、`clearUnread`
  - 内部/宿主触发：`emitUnreadChanged`、`notifySnippet`、`showSystemNotification`、`maybeNotifyRunSettled`、`maybeNotifyRunFailed`、`maybeNotifyApprovalRequired`
- **`Deps` 接口（禁止静态 import `../webviewManager`）**：
  - `store: Store<Record<string, unknown>>`
  - `getWebContents: () => WebContents | null`
  - `focusWindow: (win: BrowserWindow) => void`（默认传入 `showAndFocusWindow`；避免静态 import `webviewManager.ts` 拖入 Electron 全图导致 Node Vitest 崩溃）
  - **两套不同标题解析口径（不可合并）**：
    - `getActiveSessionTitle: (sessionId: string) => string | undefined`（供 `maybeNotifyRunFailed` L5173 仅读 `active.title?.trim()`）
    - `resolveLiveSessionTitle: (sessionId: string) => string`（供 `maybeNotifyApprovalRequired` L5181 与 `maybeNotifyRunSettled` 走完整标题兜底）
  - `extractTextParts: (content: unknown) => string`
  - 可选测试注入（默认绑定 Electron 实现）：`createNotification?: (options: Electron.NotificationConstructorOptions) => Notification`、`windowFromWebContents?: (wc: WebContents) => BrowserWindow | null`
- **单测文件**：`src/main/services/agent/AgentNotificationManager.test.ts`
  - 覆盖：通知开关读写；`markUnread` / `clearUnread` 幂等性与 `emitUnreadChanged` 调用次数；`notifySnippet` 截断与换行清洗；前台可见且聚焦时抑制通知；失焦时弹通知、`liveNotifications` 生命周期清理及点击回调调用 `focusWindow` + `agent:open-session`；`maybeNotifyRunFailed` 与 `maybeNotifyApprovalRequired` 各自标题口径隔离。

### 5.3 Batch 2.2：`AgentWorkspaceConfigService`（~167 行，风险：极低）

- **目标文件**：`src/main/services/agent/AgentWorkspaceConfigService.ts`
- **剥离范围**：原 **L8799–L8933** + **L8995–L9026**
- **迁出私有状态**：`skillDirCandidates`（原 L586/L1365 附近注入）
- **迁出方法**：
  - Skills：`listSkills`（**顺手补全方法返回类型声明至实际返回的 7 个字段**：`name`/`description`/`filePath`/`disableModelInvocation`/`baseDir`/`source`/`enabled`，与 `preload` 和 `types/agent.ts` 对齐，不改运行时对象）、`classifySkillSource`、`getDisabledSkills`、`setSkillDisabled`、`getSkillDirCandidates`、`getExtraSkillDirs`、`setExtraSkillDirs`、`resolveSkillDirs`
  - 全局规则与记忆：`getGlobalRulesPath`、`readGlobalRules`、`writeGlobalRules`、`readGlobalMemory`、`writeGlobalMemory`（保留 `../memoryStore` 与 `crypto.randomUUID` 调用）
- **主服务全部调用点核对**：
  - `resolveSkillDirs` 共 **5 处**：L761（Worker 装配）、L4562（`newSession`）、L4686（`resumeSession`）、L5930（`forkSessionAtLeaf`）、L8806（`listSkills`）。
  - `getDisabledSkills` 在主服务另有 **3 处**：L4563、L4687、L5931。
- **明确不纳入此批的尾部方法**：
  - `setCredential` / `deleteCredential`（L8934–L8968）：强耦合 `authController`/`modelRuntime`/`connectivityService`/`sendRuntimeChanged`，留归 Batch 2 供应商目录服务。
  - `getActiveModel` / `getAgentDir` / `getAllowlist` / `addAllowlistEntry` / `removeAllowlistEntry` / `getMcp*` / `listMcpServers`：已是薄代理或只读遍历 `activeSessions`。
- **`Deps` 接口（删除未使用的 `getPi`，注入含 Electron 的 `bundledSkills`）**：
  - `store: Store<Record<string, unknown>>`
  - `agentDir: string`
  - `skillDirCandidates: string[]`（沿用原构造类型）
  - `getFallbackCwd: () => string`（主服务传入 `() => this.activeSessions.values().next().value?.cwd ?? process.cwd()`，供 `listSkills` L8800 与 `classifySkillSource` L8843 使用）
  - `getBundledSkillsRoot: () => string | null`（默认传入 `getBundledSkillsRoot`；避免静态 import `src/main/services/bundledSkills.ts:3` 顶层 `electron` 拖崩 Node Vitest）
  - 可选测试注入：`createResourceLoader?: ...`（供 `listSkills` 单测脱离 pi ESM 加载器）
- **单测文件**：`src/main/services/agent/AgentWorkspaceConfigService.test.ts`
  - 覆盖：`classifySkillSource` **5 类来源**（`'bundled' | 'default' | 'extra' | 'project' | 'other'`，留意 L8836 Windows 反斜杠语义）；`setExtraSkillDirs` 按既有契约验证 `trim().filter(Boolean)`（**不做去重，严禁顺手改行为**）；`setSkillDisabled` 增删与幂等；`readGlobalRules` 不存在兜底空串、`writeGlobalRules` 空白内容 `unlink` 删除 / 原子 `.tmp-${process.pid}` + `rename` / CRLF→LF 归一化；`readGlobalMemory` / `writeGlobalMemory`（`requireSlug`、重复 key 报错、日期格式校验、`rejectIfSecret` 阻断密钥写入）。

### 5.4 Batch 2.3：`AgentSessionNamingService`（~397 行，风险：低）

- **目标文件**：`src/main/services/agent/AgentSessionNamingService.ts`
- **与既有模块分工**：保留既有 `src/main/services/sessionTitleGenerator.ts`（纯提示词构建与标题提取/清洗）不动；新服务专职配置持久化、单条/批量编排、超时、竞态守卫与失败记录。
- **剥离范围**：原 **L7218–L7614**（止于 `callTitleModel`，**不包含** L7597–L7605 的 `withTimeout`——先将其保留在主服务其他位置或独立小辅助）
- **迁出私有状态**：`lastNamingFailure`
- **迁出方法**：
  - Public 委派：`getSessionNamingConfig`、`setSessionNamingModel`、`generateSessionTitle`、`nameUntitledSessions`、`testSessionNamingModel`
  - 宿主调用：`maybeGenerateSessionTitle`
  - 私有：`resolveSessionNamingModel`、`requestSessionTitle`、`resolveTitleSourceText`、`generateAndApplySessionTitle`、`recordNamingFailure`、`callTitleModel`
- **`Deps` 接口与活态引用契约**：
  - `store`、`sessionsDir`、`getPi`（收窄至 `{ SessionManager }`）、`getModelRegistry`
  - `findConfiguredModel`、`levelsForModel`、`resolveThinkingLevelForModel`、`withTimeout`
  - **`getActiveSession: (sessionId: string) => ActiveSessionEntry | undefined`**——必须返回**可变活态引用**（写入 `titleGenerationAttempted`、`titleGenerationInFlight`、`title`，并以 `getActiveSession(id) !== active` 做并发身份比对）
  - `extractUserText`、`findSessionFile`、`listSessions`（Batch 2.5 前先指向主服务方法，2.5 完成后自动委派至 `historyService`，`Deps` 签名零变动）
- **单测文件**：`src/main/services/agent/AgentSessionNamingService.test.ts`
  - 覆盖：`resolveSessionNamingModel` 失败分支（**未配置 / 格式非法 / registry 中不存在该模型 / 未初始化**；注：该方法不读 `agent_disabled_providers`）；生成期间用户已手动命名（`session_info` 存在）时的竞态跳过；`nameUntitledSessions(excludeSessionId)` 排除当前会话；`lastNamingFailure` 记录与后续成功清零；超时兜底。

### 5.5 Batch 2.4：`AgentModelApprovalCoordinator`（~395 行，风险：中低，含核心安全不变量）

- **目标文件**：`src/main/services/agent/AgentModelApprovalCoordinator.ts`
- **与既有模块分工**：复用既有纯模块 `src/main/services/modelApprovalService.ts`；**原地保留** L7655–L7695 的 `findConfiguredModel`、`resolveThinkingLevelForModel`、`clampThinkingLevelForModel`。
- **剥离范围**：原 **L7615–L7654** + **L7697–L8051**
- **迁出私有状态**：`lastModelApprovalFailure`
- **迁出方法**：
  - Public 委派：`getModelApprovalConfig`、`setModelApprovalConfig`、`testModelApproval`
  - 宿主调用：`tryModelApproval`、`explainApproval`
  - 私有：`recordModelApprovalFailure`、`buildApprovalPromptInput`、`collectRecentUserMessages`、`collectRecentToolCalls`、`collectApprovalScriptFiles`、`callApprovalModel`
- **`Deps` 接口与活态引用契约**（**不含**未使用的 `getPi` 与 `clampThinkingLevelForModel`）：
  - `store`、`getModelRegistry`
  - `findConfiguredModel`、`levelsForModel`、`resolveThinkingLevelForModel`、`withTimeout`
  - **`getActiveSession: (sessionId: string) => ActiveSessionEntry | undefined`**——必须返回**可变活态引用**（读写 `consecutiveModelDenials` 与 `modelApprovalCache`）
  - `extractUserText`
- **分层异常边界与 7 条不可退化的安全不变量（必测）**：
  1. **Fail-closed 裁决**：模型调用异常、超时、坏 JSON 一律回落人工审批（`null`），绝不 fail-open 放行。
  2. **Explain-only 分层边界**：`explainApproval` 本身**无外层 `try/catch`**（仅在 `callApprovalModel` 失败、未配置或输出不合规时返回 `null`）；真正的异常吞错兜底位于 `PermissionEngine.attachApprovalExplanation`（`PermissionEngine.ts:1123–1132`），迁出时严禁误改此边界。
  3. **`explainApproval` 过滤裁决泄漏**：输出命中 `/^(?:approve|deny|ask)$/i` 或 `/^\s*\{\s*"verdict"\s*:/i` 时必须返回 `null`（L7741），并按 `APPROVAL_EXPLANATION_CHAR_LIMIT` 截断（L7744–L7746）。
  4. **连续拒绝上限熔断**：`MODEL_APPROVAL_MAX_CONSECUTIVE_DENIALS = 3`（L7773、L7825–L7828），达到 3 次后 `tryModelApproval` 直接回落 `null`，且 `approve`（L7809）与 `ask`（L7816）均须清零计数器。
  5. **短时裁决缓存边界**：`MODEL_APPROVAL_CACHE_TTL_MS = 5_000`（L7786–L7790、L7806–L7808、L7821–L7823），仅缓存 `approve` / `deny`，**绝不缓存 `ask`**。
  6. **脚本预算 fail-closed**：单文件超过 `APPROVAL_SCRIPT_FILE_CHAR_LIMIT`（6,000）或聚合超过 `APPROVAL_SCRIPT_AGGREGATE_CHAR_LIMIT`（12,000）或不可读时，必须整体省略并标注，禁止截断前缀造成假可见。
  7. **二进制与候选截断标注**：含 NUL 字节的脚本标 `'binary file'`（L7945–L7947）；`extractScriptFileCandidates` 返回 `truncated: true` 时必须追加 `'(additional scripts)'` 占位项（L7969–L7974）。
- **单测文件**：`src/main/services/agent/AgentModelApprovalCoordinator.test.ts`（完整覆盖以上 7 条 + `collectRecentUserMessages` / `collectRecentToolCalls` 条数与顺序裁剪）。

### 5.6 Batch 2.5：`AgentSessionHistoryService`（~693 行，风险：中低）

- **目标文件**：`src/main/services/agent/AgentSessionHistoryService.ts`（依赖前置 `src/main/services/agent/sessionFormat.ts`）
- **剥离范围**：原 **L6118–L6810**
- **迁出私有状态**：`sessionFilePathCache`、`sessionMetaCache`
- **外部缓存失效接线（精准签名与全部调用点）**：
  - 提供方法 `invalidateSessionCache(target: { sessionId?: string; filePath?: string }): void`——仅传 `sessionId` 时顺带查询 `sessionFilePathCache.get(sessionId)` 联动删除对应 `sessionMetaCache` 条目。
  - 原 `AgentSessionService.deleteSession`：**L6080**（`filePath`）、**L6084**（`sessionId`）、**L6091**（仅 `workerFile`）、**L6097**（仅 `workerSessionId`）全部改为调用 `this.historyService.invalidateSessionCache(...)`。
  - 原 `AgentSessionService.dispose`：**L8464–L8465** 改为调用 `this.historyService.clearCaches()`。
- **迁出方法**：
  - Public 委派：`getSessionExport`、`renameSession`、`listSessions`
  - 宿主调用：`findSessionFile`、`resolveLiveSessionTitle`、`countRenderableContextMessages`、`inspectWorkerOriginState`、`resolveForkOrigin`
  - 私有：`buildExportTranscript`、`readSessionHeaderId`、`normalizeSessionPath`、`inspectBranchForkState`、`parseDiskSessionFile`
- **`Deps` 接口**：
  - `sessionsDir: string`
  - `getPi: () => Promise<{ SessionManager: typeof SessionManagerType }>`
  - `getActiveSession`、`listActiveSessions`、`getWorkerSessionsHidden`
  - **`getPendingApprovalCount: (sessionId: string) => number`**（主服务封装 `this.permissionEngine.getPendingApprovalCount(id)`；**不可简化为 boolean**，否则丢失并行审批数量）
  - `readHistoryPinnedSessionIds`、`readNextMessageModel`（供 `listSessions` L6755 读取 `nextMessageModel`）、`extractUserText`、`loadRawUserInputsFromSession`
- **单测文件**：`src/main/services/agent/AgentSessionHistoryService.test.ts`
  - 使用 `fs.mkdtemp` 临时目录写入合成 JSONL 会话文件，覆盖：`parseDiskSessionFile` 缓存命中与 `mtime` 变更重读；`findSessionFile` 与 `invalidateSessionCache`（含仅传 `sessionId` 联动清理 meta 缓存、仅传 `filePath` 清理）；`inspectWorkerOriginState`；`resolveForkOrigin`；`renameSession` 空白标题抛错与离线写入；`buildExportTranscript` 导出格式；`listSessions` 中 **`pendingApprovalCount >= 2` 透传原数字** 与 **`readNextMessageModel(id)?.modelId` 优先覆盖 `active.modelId`**。

---

## 6. Phase 3 详案：两个巨型 Store 纯逻辑层抽离 + 补单测（~1 天）

### 6.1 通用约束、路径检查与 Re-export 清单

- **与既有方案衔接**：本阶段对应 [ai-workbench-code-governance-plan.md](../workbench/ai-workbench-code-governance-plan.md) 阶段四第 1 批（纯函数与类型抽离），为 [ai-workbench-store-modularization-acceptance.md](../workbench/ai-workbench-store-modularization-acceptance.md) 铺设零 DOM 单测基线。
- **vitest 最小增量**：在 [vitest.config.markdown.ts](../../vitest.config.markdown.ts) 的 `test.include` 追加 `'src/renderer/src/store/**/*.test.ts'`。Node 无 DOM 环境天然充当纯度守门员。（已实证检查全部 17 个传递依赖文件：**无 `@renderer` 别名、无 `react`/`zustand`/`electron`、`selectors.ts:944` 已守卫 `typeof window === 'undefined'`**。）
- **相对路径加深一层检查（必查）**：迁入 `store/workbench/` 或 `store/agent/` 后，所有指向 `shared/`、`types/`、`components/`、`utils/` 的相对路径均须补一层 `../`，特别注意 `workbenchStore.ts:372` 的内联类型导入 `import('../../../shared/types/freeWorkbench').FreeTerminalTab[]` 须改为 `../../../../shared/types/freeWorkbench`。
- **外部已消费的 re-export 核对表（漏导必破编译）**：
  - `workbenchStore.ts` 须保留：`EditorMode`、`ImageBackgroundTheme`、`KbBrowserTabSnapshot`、`KbPanelInstance`、`KbPanelKind`、`KbTerminalSlotSnapshot`、`ReaderBackgroundTheme`、`WorkbenchSortPreference`、`WorkbenchTabInsertTarget`、`WorkbenchTabItem`、`EDITOR_BROWSER_PANE_KEY`、`flattenSortedFiles`、`isNewTabPath`、`isVirtualTabPath`、`isWebTabPath`、`webTabIdOf`、`webTabPathOf`。
  - `agentSessionStore.ts` 须保留：`approvalSessionIdOf`（及所有原有公开类型）。

### 6.2 Batch 3.1：`workbenchStore.ts` 纯逻辑抽离

```text
src/renderer/src/store/
├── workbenchStore.ts                # 保留 facade、re-export、有状态缓存、createWorkbenchPaneStore 与 watcher Hub
└── workbench/
    ├── kbPanelLayout.ts             # KB 面板定位纯类型与（含就地修改契约的）布局逻辑
    ├── kbPanelLayout.test.ts        # 单测
    ├── workbenchPureHelpers.ts      # 路径/标签/排序/frontmatter/持久化清洗纯函数
    └── workbenchPureHelpers.test.ts # 单测
```

#### (a) `store/workbench/kbPanelLayout.ts`

- **迁出纯类型**：`KbSlotType`、`KbSlotId`、`KbSidebarSlot`、`KbPanelKind`、`KbPanelInstance`、`KbPanelLocation`、`KbPrimaryState`、`KbSecondaryState`、`KbPanelsSnapshot`、`KbBrowserTabSnapshot`、`KbTerminalSlotSnapshot`、`KbSidebarSlotsSnapshot`、`KbPositionedState`
- **自包含参数类型（消除对未导出 `WorkbenchStoreState` 的反向引用）**：
  - `kbSidebarHasPanels(state: { kbPanels: Record<string, KbPanelInstance> }): boolean`
  - `kbSecondaryExpanded(state: { kbSecondary: KbSecondaryState }, sidebarOpen = true): boolean`
  - `buildKbPanelsSnapshot(state: KbPanelsSnapshotInput): KbPanelsSnapshot`（仅使用本文件类型定义输入结构，严禁 import `../workbenchStore`）
- **迁出函数**：`kbSidebarHasPanels`、`kbSecondaryExpanded`、`touchInstance(state, panelId, now: () => number = Date.now)`（统一为函数注入）、`insertIntoSecondary`、`demoteCacheEntryToSecondary`、`demotePrimaryToCache`、`positionAsPrimary`、`promoteLatestCacheEntry`
- **就地修改契约（重要防坑，本轮禁止改签名）**：
  - `touchInstance`（原 L181）就地赋值 `state.kbPanels = ...`，主 store 3 处调用（L5620、L5650、L5702）均**忽略返回值**。
  - `demoteCacheEntryToSecondary`（原 L212）就地 `delete state.kbPrimary.cache[kind]` 并修改 `state.kbSecondary`（L237、L271 忽略返回值）。
  - `demotePrimaryToCache`（原 L230）在 L269 忽略返回值、在 L5617 接返回值，要求调用方预先浅克隆 `kbPrimary.cache`。
  - **严禁在抽离时顺手改成非就地纯返回**，否则无返回值调用点会静默丢失 `lastActiveAt` 更新或孤儿降级。
- **新增纯计算分离**：
  - `findOrphanPanelIds(primary, secondary, panels): string[]`（自 `repairOrphanPanels` L300–L320 拆出；`console.warn` + `set` 留主 store）。
  - `buildKbPanelsSnapshot(state): KbPanelsSnapshot`（自 `persistKbPanels` L1125–L1152 拆出 `openerTabId` 剥离与 `secondaryAutoCollapsed` 还原 `open: true`；`storeSetPref` 与防抖计时器留主 store）。
- **留在 `workbenchStore.ts`**：`kbPanelSeqCounter`、`touchPanelRecord`、`repairOrphanPanels`、`runKbPanelDisposer`、`persistKbPanels`、`kbPanelsPersistTimer`、`persistKbPanelsDebounced`。

#### (b) `store/workbench/workbenchPureHelpers.ts`

- **迁出纯类型**：**`EditorMode`**（原 L109，**必须与 `WorkbenchTabItem` 同迁，防反向引用循环**）、`WorkbenchSortKey`、`WorkbenchSortOrder`、`ImageBackgroundTheme`、`WorkbenchSortPreference`、`WorkbenchTabItem`、`WorkbenchTabInsertTarget`、`PersistedWorkspaceTabs`、`PersistedEditorWebTab`
- **迁出纯常量与纯函数**：
  - 常量：`WORKBENCH_NEW_TAB_PREFIX`、`WORKBENCH_WEB_TAB_PREFIX`、`EDITOR_BROWSER_PANE_KEY`、`READER_BG_THEMES`、`LEGACY_CONVERSATION_KEYS`
  - 函数：`isNewTabPath`、`isWebTabPath`、`webTabPathOf`、`webTabIdOf`、`isVirtualTabPath`、`isReaderBackgroundTheme`、`normalizeMarkdownFrontmatter`、`relinkKey`、`normalizeWorkspaceTabKey`、`sanitizeShowHiddenFilesMap`、`orderPinnedTabs`、`sanitizePersistedTabs`、`flattenSortedFiles`（含私有 `FLATTEN_NAME_COLLATOR` 与 `flattenedFilesCache: WeakMap`）
- **留在 `workbenchStore.ts`**：`getRightPaneMaxWidth`、`clampRightPaneWidth`（读 `window.innerWidth`）；`recentRelinks`、`workspaceTabsCache`、`showHiddenFilesCache`、`getSavedShowHiddenFiles`（模块级可变运行态缓存）。

#### (c) Batch 3.1 单测重点

- **`kbPanelLayout.test.ts`**：`positionAsPrimary` 位置唯一性且**不污染原输入对象**；`demoteCacheEntryToSecondary` 占坑降级；`demotePrimaryToCache` **就地修改与返回值双重契约**；`touchInstance` 注入 `now` 回调；`promoteLatestCacheEntry` 按 `lastActiveAt` 递补；`findOrphanPanelIds` 检出游离实例；`buildKbPanelsSnapshot` 剥离 `openerTabId` 与 `secondaryAutoCollapsed` 还原 `open: true`。
- **`workbenchPureHelpers.test.ts`**：虚拟 tab 编解码往返；`normalizeMarkdownFrontmatter` 兼容旧 key；`orderPinnedTabs` 稳定分区；`sanitizePersistedTabs` 剔除非 `http/https`、空 `webTabs`、重复路径、畸形记录且已置顶强制 `isPreview: false`；`sanitizeShowHiddenFilesMap` 路径规范化与仅保留 `true`；`flattenSortedFiles` 目录优先、跳过 `isHiddenItem`、name/mtime/size 升降序与 `WeakMap` 引用命中。

### 6.3 Batch 3.2：`agentSessionStore.ts` 纯逻辑抽离

```text
src/renderer/src/store/
├── agentSessionStore.ts            # 保留 facade、re-export、多实例注册表、全局审批 store 与 Dispatcher
└── agent/
    ├── agentMessageHelpers.ts      # 消息定位/收尾/工具合并/额度比较纯函数
    ├── agentMessageHelpers.test.ts # 单测
    ├── agentApprovalHelpers.ts     # 审批归属/去重排序/更新/结算匹配纯函数
    └── agentApprovalHelpers.test.ts# 单测
```

#### (a) `store/agent/agentMessageHelpers.ts`

- **迁出纯函数（原 L113–L330）**：
  - 模型状态辅助：`isNoAvailableModelError`、`hasSelectableModel`、`getSelectedProviderModel`——**参数类型改为基于 `../../types/agent` 的自包含结构类型**（如 `{ sessionStatus: AgentSessionStatus | null; snapshot: AgentRuntimeSnapshot | null }`），彻底零反向引用 `AgentSessionState`。
  - 消息边界与收尾：`findLastAssistantIndex`、`findActiveAssistantIndex`、`updateLastAssistantMessage`、`updateActiveAssistantMessage`、`finalizeActiveAssistant(messages, updater, fallbackError?, now: () => number = Date.now)`（统一在入口取一次 `const ts = now()`，保证 `id` / `createdAt` / `timestamp` 一致）。
  - 路径与快照：`normalizeWorkspaceKey`、`clearSnapshotUsage`、`toQueuedImages`、`sanitizeSnapshotForSession`
  - 额度深比较：`isQuotaEqual`（注：代码内 `windows` 为额度时间窗口数组，非浏览器 `window`）、`isQuotaMapEqual`
  - 工具调用合并：`mergeMessageParts`
- **留在 `agentSessionStore.ts`**：`getAgentApi`（L109，访问 `window.api`）。

#### (b) `store/agent/agentApprovalHelpers.ts`

- **迁出纯函数（原 L3334–L3365 区段）**：`approvalSessionIdOf`、`matchesApprovalSettle`、`normalizeApprovalList`、`upsertApprovalRequest`
- **留在 `agentSessionStore.ts`**：`useGlobalPendingApprovalsStore`、`agentSessionStores`、`sessionOwnership`、`agentMutationListeners`、`reportSessionViewed`。

#### (c) Batch 3.2 单测重点

- **`agentMessageHelpers.test.ts`**：`findActiveAssistantIndex` 遇 `user`/`system` 停而 `findLastAssistantIndex` 仅遇 `system` 停；`finalizeActiveAssistant` 当前回合无 assistant 且带 `fallbackError` 时追加错误消息且不覆盖上一轮成功回答、`ts` 三字段一致；`mergeMessageParts` 保留已有 `result/isError/durationMs` 且追加 incoming 缺失的本地 `tool-call`；`toQueuedImages` 兼容 dataUrl 与裸 base64；`isQuotaEqual`/`isQuotaMapEqual` 窗口数组与引用短路。
- **`agentApprovalHelpers.test.ts`**：`approvalSessionIdOf` 归属解析；`upsertApprovalRequest` 按 `requestId` 原地更新（覆盖异步回填 `modelExplanation`）；`matchesApprovalSettle` 按 `requestId`/`sessionId`/`workerId` 精准匹配；**`normalizeApprovalList` 按 `requestId` 去重（后项覆盖前项、忽略无 `requestId` 项）后按 `(a.createdAt ?? 0)` 升序排序（仅同 `createdAt` 时保序）**。

---

## 7. 验证矩阵、实机冒烟清单与回滚策略

### 7.1 每子批必过静态、测试与产物门禁

```powershell
# 1. Lint
pnpm run lint

# 2. 双侧类型检查（build 不跑 tsc，不可省略）
npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false
npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false

# 3. 单元测试（两条均须 exit 0；已知 irRoundtrip/endToEnd 缺 scratch/ 语料豁免）
npx vitest run -c vitest.config.markdown.ts src/main/services src/renderer/src/store
npx vitest run -c vitest.config.markdown.ts --exclude "**/irRoundtrip.test.ts" --exclude "**/endToEnd.test.ts"

# 4. 全量打包构建
pnpm run build

# 5. 仅 Phase 1 额外必过
python -X utf8 scratch/route-a-plus/verify-preload.py --verify
Get-ChildItem out\preload -File | Select-Object Name   # 断言仅含 index.js 与 guest.js，无异常 shared chunk
```

### 7.2 路线完成后的 `pnpm run dev` 桌面实机验收清单

> **前置操作（必做）**：Phase 1 改动 `preload` 后热重载不会生效，必须**完全退出并杀干净 `electron` / `electron-vite` / `pnpm` 进程后重新冷启动 `pnpm run dev`**。

覆盖**知识库侧栏**与**自由工作台**双宿主，确认控制台无未捕获异常：

- **启动与外观桥**：冷启动应用，主题首屏无闪烁（`appearance:get-state-sync` 正常且仅单次调用）；窗口最小化/最大化/关闭守卫正常。
- **Agent 核心链路**：
  - 新建、切换、重命名（含空白标题校验拦截）、删除（含关联 worker 缓存同步失效）、导出会话。
  - 触发自动会话命名与设置页手动测试命名模型；运行中切换模型确认显示 `next_message` 提示且历史列表展示正确。
  - 触发模型审批及全放行模式异步模型解释卡片回填，确认失败/超时不阻塞且不放行。
  - **系统通知（必做前置：先将主窗口最小化或切至其他窗口使其失焦，因前台聚焦会主动抑制通知）**：验证任务完成、出错、审批三类通知正常弹出，且点击通知能经 `showAndFocusWindow` 强制拉起主窗口并经 `agent:open-session` 深链跳转目标会话；切回后未读红点自动清除。
  - 打开设置页检查 Skills 列表/开关、额外目录增删、全局规则（含清空删除）与全局记忆读写。
- **工作台纯函数链路**：主/副侧边栏面板新建、切换、降级与重启恢复（`openerTabId` 不落盘）；多标签置顶、网页标签恢复；按工作区切换“显示隐藏项”并重启核对。
- **GenOffice 拼写桥**：打开 `.docx` 文档触发拼写检查（含忽略词），确认无 `ReferenceError` / `TypeError`。

### 7.3 文档与记忆层收尾

- 新增稳定目录边界（`src/preload/domains/`、`src/main/services/agent/`、`src/renderer/src/store/workbench/`、`src/renderer/src/store/agent/`）时，按仓库约定同步更新 `AGENTS.md` 目录说明。
- 每完成实质批次运行 `python -X utf8 .memory/session_log.py` 记录改动与踩坑；稳定可复用经验提炼至 `.memory/KNOWLEDGE.md` 并同步 `.memory/INDEX.md`。

### 7.4 回滚与熔断条件（Re-plan if）

出现以下任一信号时，**立即中止当前子批**（必要时 `git restore` / `git revert` 该批），重新评估方案：

1. Phase 1 拆域后，`tsconfig.web.json` 报错迫使修改 `src/preload/index.d.ts` / `src/renderer/src/env.d.ts` / 业务调用点，或 `out/preload/` 出现除 `index.js`、`guest.js` 外的异常 shared chunk。
2. Phase 1 `verify-preload.py` 出现任何顶层键、嵌套键或通道多重集差异，或检出动态非字面通道。
3. Phase 2 任一协作者剥离时，需要反向 import `../AgentSessionService`、直接操纵 `activeSessions` 锁/队列或改写 `PermissionEngine` 异常分层。
4. Phase 3 抽离纯函数时出现循环依赖（`store ↔ helper`）、迫使修改外部组件 import 路径，或 Node Vitest 报错且无法通过自包含类型/依赖解耦。
5. 任一子批在同一必过门禁上连续修复两次仍失败。

---

## 8. 面向下一阶段（完整 C 后半段）的衔接接口

路线 1 落地后，下下个版本进入「技术债治理下半场」的直接起点：

1. **`src/main/services/workbenchService.ts`（4,061 行）子域拆分**：按「授权注册、协议解析、watcher、文件 CRUD、孤儿图片、搜索/标签/双链、剪贴板」拆入 `services/workbench/` 并保留 barrel re-export。
2. **`AgentSessionService.ts` Batch 2 剥离**：文件变更快照与撤销/重做（~1,000 行）+ 供应商目录/自定义网关/刷新退避/凭据管理（~1,100 行，含本次暂缓的 `setCredential`/`deleteCredential` 及最新 `configVersion` 目录单飞刷新逻辑），完成后主服务可降至 ~5,000 行以内。
3. **两个巨型 Store 状态层与事件层模块化**：依托本轮 4 份纯函数单测基线，按 [ai-workbench-store-modularization-acceptance.md](../workbench/ai-workbench-store-modularization-acceptance.md) 推进基线采集、事件适配器/registry 抽离与差分回放验收。
