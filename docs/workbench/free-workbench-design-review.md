# MultiChat Desk 自由工作台模式独立架构评审报告

> Created: 2026-11-28 17:27 (+08:00)
>
> 评审对象：[free-workbench-design-and-dev-plan.md](file:///d:/Project/MultiChat-desk/docs/workbench/free-workbench-design-and-dev-plan.md)
> 评审角色：独立架构审核员（`Independent Design Auditor`，基于源码逐行交叉核对）

---

## 一、总体评审结论

方案的核心骨架（`LayoutTree` 二叉树 + 独立 `PaneState` 映射 + **扁平 `FreePanePool` 零重载渲染** + **去全局对话锁** + **基于容器查询的窄窗降级**）与 Electron 42 / Chromium 多进程 `<webview>` 的底层约束高度契合，方向成立。

但在与现网源码逐行交叉核对后，初稿在**代码事实精度、主进程多工作区全局单例清理、历史/总结模块兼容性、同工作区多 Agent 并发撤销安全、以及 `useWebviewLifecycle` 休眠状态机漏洞**等方面存在 **6 项 P0 阻塞级问题** 与 **5 项 P1 高危遗漏**。若按初稿直接推进编码，Phase 1~3 会发生严重返工或数据破坏。

以下全部评审意见均已完成源码核对并**同步修订合并入 [free-workbench-design-and-dev-plan.md](file:///d:/Project/MultiChat-desk/docs/workbench/free-workbench-design-and-dev-plan.md)**。

---

## 二、P0 阻塞级问题与处置记录

| 编号 | 评审发现（含真实源码证据） | 潜在后果 | 处置结论与修订章节 |
| :--- | :--- | :--- | :--- |
| **P0-1** | `workbenchService.ts:347` 的 `authorizedWorkspaceRoots` 本来就是 `Set<string>`（初稿描述有误）；真正锁死单工作区的是 `workbenchService.ts:632-684` 的 `activeWorkspaceRoot` 单例与 `assertActiveWorkspace`（覆盖 `ipcHandlers.ts` 30+ 个 IPC）及 `activateWorkspace`（`878-902` 行）主动销毁前工作区监听与 `noteManager.releaseWorkspace` | 同开两个不同工作区面板时，先开的面板所有读写/保存/标注/Git 立即抛出 `'只能操作当前活动工作区'` | **已采纳并修订**（见方案 §6.2、§8.2） |
| **P0-2** | 漏网全局单例未纳入清单：`src/main/index.ts:216-220` `initWorkbenchDownloadService`、`workbench-file://` 协议按顺序遍历历史授权所有根目录且不随关闭撤销、`src/renderer/src/App.tsx:46-62` `onOpenCapturedDocument` 硬切旧工作台、`App.tsx:131-194` 退出/关窗守卫未刷写 `appStore.saveCurrentTurn(true)` 及多文件面板脏缓冲 | 下载图片不落工作区、跨目录读取授权越权、退出时丢失最后最多 10 秒 AI 回复及多面板未保存修改 | **已采纳并修订**（见方案 §1.2、§6.2、§8.2） |
| **P0-3** | `workbenchStore.ts:239-243, 289, 2292-2308` 中 `markdownSyncFlusher`/`sourceSyncFlusher`/`htmlEditFlusher`/`documentAnnotationFlusher` 等均为单回调槽位，且含模块级 `autoSaveTimer` 等变量；两面板同开一文件（如一面板 `wysiwyg`、另一面板 `source`）直接互写破坏编辑器与标注 | 光标重置、内容乒乓覆盖、`STALE_ANNOTATION` 误标与定时器互取消 | **已采纳并修订**（见方案 §6.1：确立单一可写租约或 `originPaneId + revision` 版本同步与按 `(paneId, absPath)` 注册 Flusher） |
| **P0-4** | `HistoryManager.update()`（`src/main/api/historyManager.ts:194`）仅浅合并 `turn.responses`，会整块覆盖 `responsesByPane` / `participants`；`normalizeHistory` / `remember` 未校验 `responsesByPane`；`SummaryPage.tsx` 与 `appStore.getAllResponses` 全链路以 `model.id` 唯一键索引；`HistoryDrawer.tsx:446-471` 缺模式分支且同模型多开触发 React duplicate key | 增量抢救写盘丢失另一面板回复、总结页丢失第二个同模型窗口、历史抽屉报错或误标为双主辩论 | **已采纳并修订**（见方案 §1.2、§3.2、§8.2） |
| **P0-5** | `agentSessionStore.ts:553-654, 2131-2217` 监听未全按 `sessionId` 过滤（`approvals-cancelled` 清空全局审批）、含 10+ 处直读 `useWorkbenchStore`；`AgentSessionService.ts:182, 2220-2265, 3457` 将 `agent_permission_mode`/`active_provider`/`active_model`/`thinking_level` 存全局单一 key 且 `MAX_IDLE_ACTIVE_SESSIONS = 4` 会误淘汰面板会话；`agentFileChangeTracker` 无工作区级锁，同目录双 Agent 时一方 Shell 扫描+撤销会静默回滚销毁另一方的文件改动（注：核实 `lastSkillsKey` 在现网已是闭包局部变量） | 多 Agent 审批串扰、全局配置互相覆盖、并发撤销直接销毁工作区代码 | **已采纳并修订**（见方案 §6.3：单 Dispatch 路由 + 会话元数据隔离 + 同目录按 `cwd` 写锁与跨会话时间线回滚阻断） |
| **P0-6** | `useWebviewLifecycle.ts:409-444, 528-669` 存在状态机错乱：休眠 URL/草稿仅在组件 `useRef`；`suspend()` 清空 `loadedUrlRef` 后 F3 effect 下次重渲染会自动重加载刚休眠的页面；`resume()` 草稿恢复超时把 `isHibernatedRef` 改回 `true`；`WebviewCard.tsx:675-683` 未传 `webviewInstanceId` 时同模型 DOM ID 重复；`web` 面板无选择器无法保草稿 | 休眠失效死循环、面板重排/切换丢对话 URL、休眠唤醒状态分裂 | **已采纳并修订**（见方案 §7.2） |

---

## 三、P1 高危遗漏与处置记录

| 编号 | 评审发现（含真实源码证据） | 潜在后果 | 处置结论与修订章节 |
| :--- | :--- | :--- | :--- |
| **P1-1** | 去锁后 `Auto-Append` 仅凭“≥1 个面板 URL 未变”会在用户已将另一面板切往新主题对话时误归并；`sendMessageToAll` 先 `sleep(5000)` 再 `waitForSavableUrl` 时，若秒回使 `isStreaming=false`，切模型会丢 `urls`；`writeHistory`（`appStore.ts:744-745`）单次 IPC 失败会 `break` 整条写入队列；`ControlBar.tsx:321-334` `textInserted` 锁定输入框 | 主题串话、`urls` 缺失导致下轮误 Fork、单次失败阻塞后续全部分支历史写盘 | **已采纳并修订**（见方案 §3.2(2)(3)） |
| **P1-2** | 在 `<PaneHost>` 上加 `will-change` / `transform` 会使未 Portal 化的 `fixed` 菜单（`WorkbenchSelectionMenu.tsx:35`、`AgentPopover.tsx:162`）被裁剪进面板内部；分割线拖拽高频改 4 个 OOP `<webview>` 尺寸引发合成器卡顿；无边框拖移、HTML5 `draggable` 与 `setPointerCapture` 缺三路兜底解锁 | 划词菜单被遮挡截断、拖拽掉帧、切窗/Esc 后遮罩粘死界面 | **已采纳并修订**（见方案 §4.3、§5.1） |
| **P1-3** | `App.tsx:246-254` 让旧 `MainPage` 以 `display: none` 常驻挂载，加上 `QuickWindow`，并行过渡期活体 `<webview>` 直接突破 6/8 上限；`app.getAppMetrics()` 仅含 OS `pid` 需映射 `webContents.getOSProcessId()`；`render-process-gone` 未通知 `appStore` 停轮询 | 并行期隐形 OOM、阈值震荡抖动（Thrashing）、进程崩溃后空跑轮询 | **已采纳并修订**（见方案 §7.1、§7.2） |
| **P1-4** | `webviewManager.ts:1252-1309` 的 `annotate` / `mindmap` / `sidebar_ask`（`main:ask-sidebar`）与 `MainPage.tsx:520-539` 单槽强绑定，`CustomContextMenu.tsx` 仅过滤了 `excerpt`；两套选区菜单割裂 | 自由工作台网页右键弹出无效标注/导图，或提问唤醒隐藏旧页 | **已采纳并修订**（见方案 §2.6、§8.2） |
| **P1-5** | `AgentSessionService.resumeSession`（`2220-2265` 行）从全局 store 读权限/模型且不校验面板期望 `cwd`；另澄清 `WorkbenchPdfViewer.tsx` 已有分块加载+`IntersectionObserver`+`page.cleanup()`，大内存主力实际上是 `WorkbenchDocxPreview` 等整篇渲染类 Office 预览 | 切换预设恢复 Agent 后权限/目录跑偏；大文件内存治理误判重点 | **已采纳并修订**（见方案 §6.3、§7.1、§7.2） |

---

## 四、P2 优化建议与亮点确认

- **已采纳的 P2 改进**：
  1. 用 `WebviewResourceGovernor` 整体替代 `appStore.ts:1034-1090` 的旧 `enforceWebviewCapacity`（见 §7.2）；
  2. 切换含 >6 窗的预设或从历史恢复时支持“预休眠封面按需唤醒”（见 §7.2）；
  3. 底部 `ControlBar` 窄窗下 Chip 改为横向滚动 + `N/M 已选` 收敛（见 §5.1）；
  4. 多同型面板下明确 `Ctrl+S` / `Ctrl+W` / `Ctrl+F` 绑定至最后聚焦 `paneId` + 清晰 Focus Ring（见 §5.1）。
- **审核确认的架构亮点**：
  - `LayoutTree`（纯拓扑）+ `PaneState` + `FreePanePool` 扁平零重载渲染设计彻底消除 Electron `<webview>` 拖拽重载问题；
  - 剔除异构侧边栏、全类型收编为标准 `Pane` 可消除大量条件分支；
  - 去全局硬锁（Detach-on-Mutate）与保底画布横向滚动（`@container` 降级 + Zen Focus）在产品自由度与可读性之间取得了最佳平衡。
