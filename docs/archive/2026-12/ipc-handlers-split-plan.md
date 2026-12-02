> Created: 2026-12-02 13:09 (Asia/Shanghai)
> Revised: 2026-12-02 13:42 (Asia/Shanghai) — 吸收独立审查（scratch/ipc-split-review.md）全部 8 条必修项

# ipcHandlers.ts 拆分方案（修订版）

## 1. 背景与现状

`src/main/ipcHandlers.ts` 当前 5590 行，其中 `registerIpcHandlers` 单一函数体约 5280 行，集中注册 **363 个运行时 IPC 通道**（359 个字符串字面通道 + 4 个循环动态注册通道），横跨约 48 个通道族，文件头 import 区 76 条、占 230 行。

动态注册的 4 个通道位于 1641-1644 行的 `for` 循环：

```ts
for (const [prefix, kind] of [['history', 'conversation'], ['summary-history', 'summary']] as const) {
    ipcMain.handle(`${prefix}:get-page`, ...)
    ipcMain.handle(`${prefix}:get-total-count`, ...)
}
```

运行时实际注册 `history:get-page`、`history:get-total-count`、`summary-history:get-page`、`summary-history:get-total-count`。文本正则提取抓不到它们，搬迁时必须把**整个 `for` 循环作为一个单元**移动，不能逐通道剪切。

通道分布（按前缀统计，数据来自 2026-12-02 实测，含动态通道修正）：

| 规模 | 通道族 |
| --- | --- |
| 大头（30+） | workbench(73)、agent(65)、genoffice(31) |
| 中等（5-19） | notes(19)、annotations(16)、mindmaps(12)、bookmarks(10)、history(9，含 2 动态)、session(7)、mcp(6)、terminal(6)、quick(6)、browseruse(6)、diagnostics(5)、automation(5)、backup(5)、window-*(8)、summary-prompts-*(5) |
| 小域（2-4） | diffReview(4)、tasksplit(4)、cli(4)、officeedit(3)、mindmap-library(3)、image(3)、webclip(3)、tray(3)、store-*(3)、clipboard 读写(3+1)、temp 文件(3)、update(2)、toolbar(2)、selection-*(4)、migration(2)、cache(2)、webview(2)、shortcut(2)、send-mouse-*(2)、summary-history(2，全动态) |
| 散装单通道 | select-file、get-file-info、open-browser-window、perform-contextmenu-action、dispatch-file-drop、app、auth、free、state、shell、save-image-from-url、write-temp-markdown |

该文件是仓库修改频率最高的热点（近两天约 15 个提交触及），且通道块在文件内的排列已失去域连续性：`mindmaps→notes→mindmaps→notes` 交错，`workbench` 分散在至少 5 个不相邻区块，`agent/mcp/terminal` 交错分布。新增功能时无法确定插桩位置，多分支合并几乎必然冲突。

## 2. 问题诊断

维护负担的根源不是"行数多"，而是三个结构性问题：

**服务实例化与通道注册混在一个闭包里。** `registerIpcHandlers` 开头串行实例化 `HistoryManager`、`AgentSessionService`、`BrowserUseService`、`BrowserBookmarkService`、`TerminalService`、`NoteManager`、`LegacyMigrationService`、`MindmapLibraryService`、`MindmapService`、`TaskSplitService`、`BackupService` 共 11 个服务，这些实例通过闭包被各域 handler 捕获。构造顺序、依赖关系、清理钩子都隐含在大函数的线性流程里。

**跨域共享的闭包状态没有显式边界。** 完整的共享闭包清单（修订后实测核对）：

| 闭包 | 行号 | 消费方 | 归属判定 |
| --- | --- | --- | --- |
| `capturedSources` / `takeMindmapSource` / `captureMindmapSource` | 1211-1218, 1371 | notes 写入、mindmaps 消费 | notesMindmap 同文件 |
| `broadcastNotes` / `notesChanged` | 1219-1229 | notes/mindmaps + **workbench 约 10 处**（4036/4055/4189/4258/4280/4332/4536/4678/4710 等） | 编排器定义，context 注入 |
| `broadcastAnnotations` | 1234 | annotations 区块内部（2537-2694） | 编排器定义，context 注入 |
| `broadcastTaskSplit` | 1674 | tasksplit | 编排器定义，context 注入 |
| `resolveOwnerId` | 2462 | 仅 workbench | 随 workbench 搬迁 |
| `customMaximizeState` / `restoreCustomMaximizedWindowForDrag` / `toggleWindowsCustomMaximize` | 473-513 | 仅 window 拖拽族 | 随 windowShell 搬迁 |
| `pendingProbeRequests` / `pendingRunResearchRequests` | 302-303（**module-level**） | 仅 diagnostics | 随 misc.ts diagnostics 区块搬迁，保持 module-level |
| `rootKeyOf` | 1230 | 声明在 notes 区，实际只服务 workbench（2433） | 随 workbench 搬迁 |
| `browserBookmarkFailure` | 341 | 仅 bookmarks | 随 browser 搬迁 |
| `assertLegacyWritable` | 1248 | notes/mindmaps 密集调用（1273/1336/1402/1540/1564/1568/1573） | 依赖 `legacyMigration` 实例，经 context 注入 |
| `historyResult` | 1634 | history 全部通道 + 动态循环执行体 | 随 historyBackup 搬迁 |

**genoffice 授权状态是事实上的独立模块但寄生在文件顶部。** 文件头 236-301 行的 module-level 代码（导出/读取授权 Map、拼写忽略词 journal、PDF 内链重写、per-webContents 回收导出 `teardownGenofficeRenderer`）只服务 genoffice 通道族。注意区间边界：**302-303 行是 diagnostics 的 pending Map，不属于 genoffice**；**235 行的 `TWIPS_PER_INCH` 在区间外但属于 genoffice**（被 `genoffice:print`/`genoffice:print-pdf-buffer` 使用，3031/3073 行），搬迁时必须一并带走。

**进程退出协议散在四处。** 退出钩子共 4 个，现状分散在各服务实例化点旁边：

| 钩子 | 行号 | 内容 |
| --- | --- | --- |
| `will-quit` #1 | 321-332 | `preventDefault` + 超时强退 + `agentSessionService.dispose` 后 `app.quit()` |
| `will-quit` #2 | 472 | `terminalService.dispose()` |
| `before-quit` #1 | 1263 | `mindmapService.shutdown()` |
| `before-quit` #2 | 1684 | `taskSplitService.shutdown()` |

它们是同一份退出协议：首次 `will-quit` 被 `preventDefault` 拦截 → 各 dispose/shutdown 执行 → `app.quit()` 二次触发后才真正退出。`src/main/index.ts:448` 还有独立的 quit-guard 监听（退出确认协议）与这条链交互。丢失任何一个钩子不会崩溃，只泄漏——是最难发现的一类回归。

**模块级服务的注入式接线混在通道注册之间。** 完整清单：

| 接线 | 行号 | 性质 |
| --- | --- | --- |
| `setNoteManager(noteManager)` → webviewManager | 1206 | 模块单例状态注入 |
| `registerWorkspaceTeardownHook(...)` → workbenchService | 1209 | 模块钩子数组 push |
| `noteManager.setMindmapFilesChangedHandler(notesChanged)` | 1257 | 跨实例回调接线 |
| `void noteManager.sweepLegacyConversationMindmaps().then(notesChanged)` | 1262 | **注册即发火的异步副作用**（幂等清扫） |
| `setDiffReviewEventEmitter(...)` → diffReviewService | 2732 | 模块广播器注入 |

相比之下，handler 本体的业务逻辑大多已下沉到 `services/` 层，IPC 壳以薄转调为主——拆分本身是低风险的机械搬迁，难点集中在上述耦合的正确处置。

## 3. 目标与非目标

**目标：**

- 按通道域一域一文件，每文件只 import 自己需要的服务类型与工具，依赖关系显式化
- 共享闭包状态要么随域归属、要么提升为显式注入的 context 成员，杜绝隐式捕获
- `registerIpcHandlers` 收敛为薄编排器：实例化服务 → 跨服务接线 + 退出钩子 → 构建 context → 按序调用各域注册函数
- 对外兼容面零变化：`src/main/index.ts` 的 import 与调用签名不变、全部通道名不变、preload/renderer/测试零改动
- 每批次独立可验证、可回滚

**非目标（明确不做）：**

- 不改任何通道名、参数结构、返回结构（`{success, data?, error?}` 契约原样保留）
- 不重排或重构 handler 内部逻辑，不做"顺手优化"
- 不拆分 preload（`window.api` 保持单一门面）
- 不引入依赖注入框架或注册表抽象，只用普通函数与对象传参
- 不为拆分新建测试框架；验证沿用现有 lint + tsc + build + dev 手动链路

## 4. 目标结构

```
src/main/
  ipcHandlers.ts              # 薄编排器：实例化 + 接线 + 退出钩子 + context 构建 + 域注册调度
                              # + re-export teardownGenofficeRenderer（兼容层）
  ipc/
    context.ts                # IpcContext 类型定义（纯类型，无运行时逻辑）
    genofficeGrants.ts        # genoffice 授权/临时状态模块（235 行常量 + 236-301 行整体迁入）
    windowShell.ts            # window-*(8)/store-*(3)/clipboard(4)/temp(3)/mouse(2)/select-file/get-file-info/
                              # shell/save-image-from-url/write-temp-markdown/dispatch-file-drop/
                              # perform-contextmenu-action/summary-prompts-*(5)
    browser.ts                # bookmarks(10)/browseruse(6)/free(1)/open-browser-window/webview(2)
    notesMindmap.ts           # notes(19)/mindmaps(12)/mindmap-library(3)/webclip(3)
    historyBackup.ts          # history(9，含动态循环)/migration(2)/backup(5)
    workbench.ts              # workbench(73)/annotations(16)/diffReview(4)/selection-*(4)/image(3)/toolbar(2)
    agent.ts                  # agent(65)/mcp(6)/terminal(6)
    automationSession.ts      # automation(5)/session(7)/auth(1)/cache(2)/state(1)/tasksplit(4)/officeedit(3)/
                              # shortcut(2)/update(2)/app(1)/cli(4)
    misc.ts                   # quick(6)/tray(3)/diagnostics(5)
    genoffice.ts              # genoffice(31)
```

每个域文件导出一个注册函数，签名统一为：

```ts
export function registerXxxIpc(ctx: IpcContext): void
```

`IpcContext` 聚合服务实例与跨域 helper，在 `ipcHandlers.ts` 编排器中一次性构建：

```ts
interface IpcContext {
  store: Store<Record<string, unknown>>
  getMainWindow: () => BrowserWindow | null
  openBrowserWindowInternal: (url: string) => void
  restartApp: () => void
  historyManager: HistoryManager
  agentSessionService: AgentSessionService
  browserUseService: BrowserUseService
  browserBookmarkService: BrowserBookmarkService
  terminalService: TerminalService
  noteManager: NoteManager
  legacyMigration: LegacyMigrationService
  mindmapService: MindmapService
  mindmapLibrary: MindmapLibraryService
  taskSplitService: TaskSplitService
  backupService: BackupService
  broadcastNotes: (channel: 'notes:changed' | 'mindmaps:task-changed', data?: unknown) => void
  notesChanged: () => void              // broadcastNotes('notes:changed') 的包装，workbench 域约 10 处消费
  broadcastAnnotations: (event: AnnotationChangedEvent) => void
  broadcastTaskSplit: (task: unknown) => void
  assertLegacyWritable: (id?: string) => Promise<void>
  // …其余按实际搬迁需要补充
}
```

关键约束：

- 域文件之间禁止互相 import；跨域需要的东西一律经由 context 传递。**例外且仅一种**：域文件可以直接 import `services/` 层的模块单例（如 `automationService`、workbenchService 的授权函数族），因为这些本来就是模块级单例而非闭包状态——现状即如此，不属于拆分引入的新耦合。实测确认的这类引用包括：notesMindmap.ts 将 import `automationService`（`notes:capture-source` 与 `mindmaps:ask` 的平台选择器，1365-1376 行）与 workbenchService 授权函数（`mindmaps:start`/`mindmaps:modify` 的 `isAuthorizedWorkspaceRoot`/`assertSafePath`，1278-1280/1407/1410/1422 行）；windowShell.ts 将 import `dispatchFileDrop`（AutomationService 模块函数，1185 行）。
- `ipc/context.ts` 只做类型聚合，不持有运行时状态，避免变成新的上帝模块。
- 通道前缀与文件一一对应，不允许同一前缀分散在两个文件（搬迁时先归拢再搬出）。
- 服务实例化顺序在编排器中保持现状的相对顺序。**明确承认**：由于改为"先构建完整 context 再注册通道"，存在两处可接受的时序语义差异——(1) 任一服务构造失败时通道注册全中止（现状下靠前注册的通道可用；考虑到服务失败本身即功能残废，可接受）；(2) `sweepLegacyConversationMindmaps` 等接线的发火时点从"notes 区块执行时"后移到"编排器接线段执行时"，差异在毫秒级且清扫幂等，可接受。
- **context 增量纪律**：IpcContext 是伪解耦（任何域可摸到一切），编译期无法防止乱摸。纪律要求：每批搬迁结束时，context 成员的增量必须在该批提交信息中逐条说明理由；context.ts 中按预期消费域分组注释，事后审计一眼可见越界使用。

## 5. 编排器内部职责（原"通道注册"之外的全部保留物）

以下内容**不随任何域搬迁**，全部留在 `ipcHandlers.ts` 编排器，按现状相对顺序组织：

1. 服务实例化（11 个，保持现状相对顺序：`historyManager` → `agentSessionService` → `browserUseService` → `browserBookmarkService` → `terminalService` → `noteManager` → `legacyMigration` → `mindmapLibrary` → `mindmapService` → `taskSplitService` → `backupService`）。
2. 跨服务接线（§2 注入式接线清单全部 5 条）：`setNoteManager`、`registerWorkspaceTeardownHook`、`setMindmapFilesChangedHandler`、`sweepLegacyConversationMindmaps`（fire-and-forget）、`setDiffReviewEventEmitter`。
3. 退出钩子全部 4 个：`will-quit`×2 + `before-quit`×2。集中留在编排器的理由：它们是应用生命周期而非通道注册逻辑；集中后可与 `index.ts` 的 quit-guard 协议对照阅读；且**避免中间态风险**——若钩子随域搬迁，在批次一至四的中间态下服务已由编排器实例化而 dispose 钩子尚未注册，此时退出应用会发生清理泄漏。
4. 广播 helper 定义（`broadcastNotes`/`notesChanged`/`broadcastAnnotations`/`broadcastTaskSplit`）。
5. context 构建与各域注册函数调用。

`browserUseService` 装配约束的核实：335 行注释要求"注册即装配 PermissionEngine 域名授权 hooks，须在 Agent 会话创建工具前完成"。当前实例化顺序为 `agentSessionService`(319) 在前、`browserUseService`(335) 在后，约束的满足实际上依赖 Agent 工具创建在 `AgentSessionService` 内部是**惰性**的。**执行前必须打开 `AgentSessionService.init()` 确认工具创建点**，把注释级约束落成代码事实；若发现 init 即建工具，则实例化顺序需要显式调转并在编排器中注释原因。

## 6. 关键耦合点处置补充

第 2 节表格已给出逐条归属，此处只补充执行细则：

**module-level 与函数内状态的语义保持。** `pendingProbeRequests`/`pendingRunResearchRequests` 现状是 module-level，搬迁后保持 module-level。反方向同样重要：`capturedSources`、`mindmapOwners`、`taskSplitOwners`、`customMaximizeState` 现状是函数内状态，搬迁后在域文件中**一律提升为 module-level** 或在注册函数顶部加单次调用守卫注释——因为"注册函数进程内只调用一次"目前没有任何机制保证，一旦被二次调用，owner 追踪表静默重置（门控状态丢失）且 `ipcMain.handle` 二次注册直接抛异常。提升为 module-level 是更防御性的退化路径，且语义与单例进程模型等价。

**owner 追踪（`mindmapOwners`/`taskSplitOwners` + sender `once('destroyed')` 回收）。** 这是安全链路（ownerId 门控 show/cancel），搬迁时必须连同 destroyed 回收逻辑整体移动，不允许只搬 handler 壳。mindmap 归 notesMindmap.ts（1264-1270 行），tasksplit 归 automationSession.ts（1685-1691 行）。

**动态注册循环。** `historyResult` helper 与 `for` 循环整体搬迁到 historyBackup.ts，`summary-history` 族随之一并覆盖。批次四的通道清单核对必须以运行时视角理解这 4 个通道的存在。

**inline 业务逻辑。** `get-file-info` 内嵌的 mimeTypes 大表提升为 windowShell.ts 的 module-level const（纯数据移动）；genoffice 导出管线的 PDF 重写调用原样随迁，不借机重构。

**session/webContents 订阅。** 已实测核查：`registerIpcHandlers` 内不存在游离的长期订阅——唯一的 `session.on('will-download')`（839 行）是 `perform-contextmenu-action` handler 体内的临时监听且自带 cleanup，随该 handler 搬迁即可。sender 的 `once('destroyed')` 仅 1268/1689（owner 回收，已覆盖）与 838（临时）。此项不构成风险，搬迁时无需专项清单。

## 7. 执行批次

每批次流程一致：搬迁 → `npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false` → `pnpm run lint` → `pnpm run build` → 提交 → 下一批。任一批次出问题只回滚该批。**每个域文件在且仅在一个批次中建成**，不允许跨批次各建一半。

1. **批次一：windowShell（低风险验证模式）。** window-\*(8)、store-\*(3)、read/write-clipboard-\*(4)、create-temp-upload-file/cleanup-upload-temp/cleanup-paste-temp(3)、send-mouse-\*(2)、select-file、get-file-info、shell、save-image-from-url、write-temp-markdown、dispatch-file-drop、perform-contextmenu-action、summary-prompts-\*(5)。归属判定已全部完成：`perform-contextmenu-action` 实测（738-853 行）只使用 `webContents`/`dialog`/`session` 临时下载监听，与 browser 域零依赖，直接归 windowShell；`dispatch-file-drop` 依赖 `dispatchFileDrop` 模块单例 import，不构成阻碍。此批验证 context 注入模式与编排器骨架成立。
2. **批次二：genoffice。** `TWIPS_PER_INCH`(235) + grants 模块（236-301 行）+ 31 个通道 + re-export 兼容。注意 302-303 行的 diagnostics pending Map **不在本批**。
3. **批次三：browser + misc。** browser.ts：bookmarks(10)、browseruse(6)、free(1)、open-browser-window、webview(2)。misc.ts：quick(6)、tray(3)、diagnostics(5)（含 302-303 行 pending Map 与 577-617 行通道块整体迁移）。
4. **批次四：notesMindmap + historyBackup。** notes(19)、mindmaps(12)、mindmap-library(3)、webclip(3)、history(9，含动态 `for` 循环单元)、migration(2)、backup(5)。`capturedSources` 同批处置；`assertLegacyWritable` 经 context 注入；本批首次消费 `legacyMigration` 实例，需在 context 中补入并记入提交信息。**annotations 不在本批**（见下）。
5. **批次五：workbench + agent + automationSession 收尾。** workbench.ts：workbench(73)、annotations(16)、diffReview(4)、selection-\*(4)、image(3)、toolbar(2)。agent.ts：agent(65)、mcp(6)、terminal(6)。automationSession.ts：automation(5)、session(7)、auth(1)、cache(2)、state(1)、tasksplit(4)、officeedit(3)、shortcut(2)、update(2)、app(1)、cli(4)。最后剩编排器壳，确认其行数降到 250 行以内。

annotations 归属的判定依据（审查已核，不再推迟到执行期）：16 个 handler（2508-2729 行）完全不依赖 `noteManager`/`mindmapService`，依赖的是 `annotationService` 模块函数、`store`、`broadcastAnnotations` 与 workbench 系的 `assertWorkspaceAccessible`/`workbenchEnsureDefaultWorkspace`（2518/2524/2652 行），归 workbench.ts。

批次顺序的理由：先小后大；耦合紧密的族同批；每文件单批建成；每批结束仓库都处于可构建、可运行状态。

## 8. 验证方案

**静态验证（每批必做）：**

- `npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false` 通过
- `pnpm run lint` 通过
- `pnpm run build` 通过

**通道完整性核验（每批必做，方法已修正）：** 简单文本 diff 有三个系统性盲区——中间态下"两边都漏"diff 也为空、`sort -u` 恰好抹掉重复注册、动态通道不进清单。正确做法：

1. 搬迁前生成**基准清单**：全部 359 个字面通道 + 4 个动态通道（人工登记 `history:get-page`/`history:get-total-count`/`summary-history:get-page`/`summary-history:get-total-count`）共 363 条，**保留每通道出现次数**（多重集），存为 `scratch/ipc-channels-baseline.txt`。
2. 每批搬迁后重新全量提取（`src/main/ipcHandlers.ts` + `src/main/ipc/` 全目录），补登动态通道，生成带计数的多重集清单，与基准做**全量多重集 diff**：某通道计数 1→0 为漏搬、1→2 为重复注册、新增名字为误改。**diff 对象永远是全量清单而非该批子集**——中间态下子集比对抓不住"两边都漏"。
3. 规则兜底：凡 `ipcMain.handle/on` 第一个参数非字符串字面量的注册点，人工逐条登记（本仓库仅 1641-1644 一处）。

**运行验证（集中在两个批次，避免五次全链路重来）：** electron-vite 对 main 进程变更无 HMR（整进程重启，窗口状态全丢），每批都做全链路手工验证成本过高。收敛为：

- 批次二完成后：`pnpm run dev` 启动冒烟（窗口控制、文件选择、genoffice 文档打开各触发一次）——同时验证重复注册兜底：重名通道启动即崩。
- 批次五完成后：完整冒烟——notes 捕获→mindmap 生成链路（验证 capturedSources 消费）、agent 会话发一条消息、workbench 打开一个工作区、统一发送/总结各一次；并验证退出路径：触发一次应用退出，观察终端 dispose 与 mindmap/tasksplit shutdown 日志。
- 中间批次（一、三、四）以静态验证 + dev 启动成功为限。

**专项回归：** agent 权限链路与文件变更追踪属于安全敏感面（AGENTS.md 约束），批次五后必须在 dev 中实际触发一次需要权限确认的 agent shell 命令，确认权限弹窗与 undo 链工作正常。

## 9. 风险清单

| 风险 | 等级 | 缓解 |
| --- | --- | --- |
| 漏搬通道（尤其 `summary-history` 动态族）功能静默丢失 | 高 | §8 多重集全量 diff + 动态通道人工登记 |
| 通道重复注册，启动即崩 | 高 | 多重集计数 diff + 批次二/五 dev 启动验证兜底 |
| 退出钩子（4 个）漏搬或时序漂移，退出清理静默失效 | 高 | 全部钩子留编排器（§5），批次五退出路径专项验证 |
| 服务实例化顺序被无意改变（browserUseService 装配约束） | 高 | 编排器保持现状相对顺序；执行前核实 AgentSessionService 工具创建惰性（§5） |
| owner 追踪/destroyed 回收漏搬，ownerId 门控失效（安全面） | 高 | §6 整体移动要求，批次五专项回归 |
| 注入式接线（5 条）漏搬或发火时点漂移 | 中 | §5 集中留编排器；时序差异已显式承认并评估 |
| 循环 import（域文件互相引用或反向依赖编排器） | 中 | 约束域文件只 import services/shared/context 类型；lint 通过后人工抽查 import 区 |
| 函数内状态二次调用重置（owner 表/捕获表） | 中 | §6 module-level 提升 + 守卫注释 |
| context 伪解耦退化（成员无限膨胀） | 中 | context 增量纪律（§4），逐批提交信息说明 |
| 大批次搬迁期间的 merge 冲突（该文件本身是热点） | 中 | 单批次内快速完成并提交；避免与其他分支并行修改 ipcHandlers.ts |
| IpcContext 范式改变失败语义（服务构造失败→全通道中止） | 低 | §4 已显式承认并评估为可接受 |

## 10. 回滚策略

每批次是自包含的 git 提交，回滚粒度为单批次。由于对外兼容面（`ipcHandlers.ts` 的导出、全部通道名）自始至终不变，回滚任何批次都不需要牵连 preload/renderer。若批次五完成后发现系统性问题，整体还原点为本方案实施前的 HEAD。

## 11. 执行前置检查清单

开工前一次性完成，结果记入批次一提交信息：

1. 核实 `AgentSessionService.init()` 中 Agent 工具创建点是否惰性（§5）。
2. 生成通道基准多重集清单 `scratch/ipc-channels-baseline.txt`（359 字面 + 4 动态人工登记）。
3. 确认当前工作区无其他分支即将并行修改 `ipcHandlers.ts`（沟通或错时）。

## 12. 工作量估计

纯机械搬迁为主，主要成本在耦合点核对与逐批验证。估计：批次一约 1 小时，批次二约 1 小时，批次三约 1.5 小时，批次四约 2 小时，批次五约 3.5 小时（含专项回归与退出路径验证），合计一个工作日内可完成。独立 worker 验收另计。
