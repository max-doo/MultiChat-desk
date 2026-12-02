# MultiChat Desk 自由工作台模式（Free Workbench）设计与开发方案

> Created: 2026-11-28 17:21 (+08:00)
> Updated: 2026-11-28 17:27 (+08:00)（已吸收独立架构评审报告全部 P0/P1/P2 修订）
> Updated: 2026-11-30 15:42 (+08:00)（补充内置布局预设种子机制，见 2.1 附节）
>
> 交互参考原型：`C:\Users\DMX\.gemini\antigravity\brain\1c3a8354-b46b-4282-9fb7-606a64f99afd\free-workbench-prototype.html`
> 独立审核记录：[自由工作台模式独立架构评审报告](file:///d:/Project/MultiChat-desk/docs/workbench/free-workbench-design-review.md)
> 关联优化规划：[工作台性能与内存优化开发文档](file:///d:/Project/MultiChat-desk/docs/workbench/workbench-performance-memory-optimization-plan.md)

---

## 一、背景、定位与替换策略

### 1.1 为什么引入“自由工作台”
当前 MultiChat Desk 在结构上存在两套并列但割裂的能力：
1. **`multi_ai` 多模型模式**（[MainPage.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/pages/MainPage.tsx)、[ControlBar.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/components/ControlBar.tsx)）：支持 1~4 个 AI 平台并排统一群发与回复采集，但只能全为网页 AI，无法同屏混排本地文档、外部论文网页与本地 Agent；一旦开始对话便整组锁定槽位与模型（`isSessionActive`）。
2. **`workbench` 固定三栏工作台**（[WorkbenchPage.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/pages/WorkbenchPage.tsx)）：左文件树、中编辑器/预览、右 AI/导图/第二侧栏，无法自由组合成“左 PDF + 右上 Agent + 右下网页”“双 AI 并排 + 底部代码库”等多样化工作流。

**产品定位**：自由工作台允许用户在 1~4 个可自由水平/垂直组合的窗口中任意混排 **网页 AI 对话（`ai`）、本地 Agent（`agent`）、文件工作区（`file`）、内嵌网页浏览器（`web`）**，并在保留多网页 AI 统一群发与总结能力的基础上，逐步替代僵化的 `multi_ai` 模式。

### 1.2 对既有 `multi_ai` 与单工作区假设的替换、兼容盘点
当前仓库中与 `multi_ai` / 单工作台强耦合的关键路径清单如下：
- **模式与历史契约**：[history.ts](file:///d:/Project/MultiChat-desk/src/shared/types/history.ts#L56)、[historyManager.ts](file:///d:/Project/MultiChat-desk/src/main/api/historyManager.ts)、[appStore.ts](file:///d:/Project/MultiChat-desk/src/renderer/src/store/appStore.ts#L155)
- **导航、主视图、总结与设置**：[Layout.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/components/Layout.tsx#L7)、[MainPage.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/pages/MainPage.tsx#L476)、[ControlBar.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/components/ControlBar.tsx#L117)、[SummaryPage.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/pages/SummaryPage.tsx#L18-L98)、[HistoryDrawer.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/components/HistoryDrawer.tsx#L446-L471)、[SettingsPage.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/pages/SettingsPage.tsx#L42)、[DebateModePanel.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/components/modes/DebateModePanel.tsx#L35)
- **全局单工作区入口与退出拦截**：
  - [src/main/index.ts](file:///d:/Project/MultiChat-desk/src/main/index.ts#L216-L333)：`initWorkbenchDownloadService`（当前硬编码判断 `productMode === 'workbench'` 与单一 `workbench_lastWorkspacePath`）及 `workbench-file://` 协议；
  - [src/renderer/src/App.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/App.tsx#L46-L194)：`onOpenCapturedDocument`（硬切 `productMode = 'workbench'`）、`onAppQuitRequested` / `onWindowCloseRequested`（仅刷写单实例 `useWorkbenchStore`，尚未刷写多文件面板与 `appStore.saveCurrentTurn(true)`）。

**替换与兼容策略**：
- **数据迁移**：首次进入自由工作台时，将用户既有的 `multiAiSlots` + `multiAiDisplayMode` 自动转换为一条初始预设「多 AI 并排」；
  - 落地形态已并入 2.1.1 内置预设种子机制：迁移槽位数据优先作为内置预设「多 AI 并排」（`builtin-compare`）的初始面板组成；
- **旧记录兼容**：`HistoryDrawer` 补齐模式标签展示与同模型 React key 消歧，支持将旧 `multi_ai` 历史一键还原为自由工作台布局；`SummaryPage` 改造为按 `paneId`（兼容旧 `modelId` 回落）收集并总结回复；
- **统一下线过渡**：确认稳定后再从顶部模式切换器隐藏 `multi_ai`（保留 `task_assignment` 与 `debate` 专属流程模式），并解除 `App.tsx` 中 `MainPage` 在后台常驻挂载多套 Webview 的双份内存开销。

---

## 二、最终交互与信息架构定稿

本章与确认后的高保真原型完全对齐：

### 2.1 顶部单胶囊（无图标命名 + 直接块拼合缩略图）
顶部居中仅保留**一个一体式胶囊**：
1. **实时布局缩略图**：外层**不套边框/容器**，直接由 `computeLayoutRects(layout)` 生成的矩形块拼合呈现。
   - **Hover / 点击弹出布局管理浮层**：仅保留可点击/拖拽的布局缩略块视图（与主画布双向悬停联动高亮），支持块间拖拽排布与单窗关闭；不含冗余列表。
2. **布局名称与预设菜单（前不放图标）**：切换布局预设；每行 hover 显示**行内重命名按钮**（原地输入框 Enter/失焦提交，不用独立弹窗）与删除按钮；提供布局级 **`显示底部统一发送栏`** 复选框；布局变动后提供 **`保存更新`** / **`还原`**；支持 **`+ 新建布局`**（可选模板：`单窗`、`左右双栏`、`左一右二`、`四宫格`，以及新建默认底栏开关）。
3. **`+` 新增面板按钮**：在布局树根级**右侧横向追加一个占据全高的窗口列**（总数上限 `4`）。

布局切换时自动保留并恢复该预设的工作现场，包括面板结构与网页标签、文件工作区、文件标签及其激活项；用户无需先执行保存。`保存更新`只覆盖当前预设的模板基线，`还原`只回到该模板基线，二者均不会清除其他预设的工作现场。

#### 2.1.1 内置布局预设（三条固定种子，2026-11-30 定稿）

首次进入即内置三条种子预设，构成对新老用户的默认工作流推荐：

| 内置预设 | 窗数 | 布局与面板组成 | 定位 |
| :--- | :--- | :--- | :--- |
| **多 AI 并排** | 3 窗 | 三个 `ai` 面板三等分横排 + 底部统一发送栏 | 原样承接已下线 `multi_ai` 模式的核心用法；有 `multiAiSlots` 迁移数据时按用户原槽位平台与数量重建（保持用户习惯），否则取前 3 个启用平台 |
| **写作 + 咨询** | 3 窗 | 左一右二：左侧 `file` 文档工作区、右上 `ai` 问答、右下 `agent` 本地执行 | 写作流：正文编辑 + 快速问答 + 落盘执行三线并行 |
| **调研 + 导图** | 4 窗 | 四宫格：左上 `web` 网页浏览、右上 `mindmap` 导图梳理、左下 `file` 笔记摘录、右下 `ai` 解读 | 调研流：搜集资料—梳理结构—摘录成稿—随选随问 |

种子机制约束（`freeWorkbenchStore.seedBuiltinPresets`，id 固定为 `builtin-compare` / `builtin-writing` / `builtin-research`）：
- **不覆盖用户调整**：种子仅在预设缺失时补齐；用户对内置预设的一切改动（改布局、换模型、重命名、保存更新）都写回用户存储，升级重装绝不被初始内容重置。
- **尊重删除**：用户主动删除的内置预设 id 记入 `freeWorkbenchDeletedBuiltinPresetIds`，此后不再自动补回。
- **不重复造对比预设**：已存在「全部 ai 面板」的预设（如老版本迁移产物、用户自建多 AI 布局）时视为已承接「多 AI 并排」能力，跳过 `builtin-compare` 种子。

### 2.2 四大面板类型 + 新建空态
面板一旦确立类型后，**顶栏下拉不再允许跨大类切换**；由“新建布局”模板创建的初始面板进入 **空态（`empty`）**，提供 4 类卡片选项：

| 面板类型 | 定位 | 独立状态 | 特殊交互约束 |
| :--- | :--- | :--- | :--- |
| **`ai`（网页 AI 对话）** | 接入 Web AI 平台 | 独立 `modelId`、当前会话 URL、草稿 | 顶栏切换平台模型/新对话；参与底部统一发送与右键伴读 |
| **`agent`（本地 Agent）** | 独立面板类型，复用 `AgentCard` / `pi-coding-agent` 内核 | 按 `paneId` 隔离会话、权限模式、`vaultPath`（`cwd`） | **不纳入底部网页 AI 群发**；新建继承当前布局已打开文件面板的工作区（无则回退默认），创建后锁定并支持独立切换（有消息切换弹确认并新建会话）；右上角**合并单胶囊严禁跨区感知文档** |
| **`file`（文件工作区）** | 多标签文档编辑与多格式预览工作台 | 独立 `vaultPath`、文件树折叠、多标签 `tabs`、`activeTabPath`、缩放 | **新建默认折叠侧边栏**，展示空白标签页（`新建笔记`/`打开文件`）；支持独立目录树与 Vault 空间切换 |
| **`web`（网页面板）** | 内置多标签页浏览器 | 独立多标签页 `tabs`、导航历史、表单/滚动恢复元数据 | 顶部多标签 + 地址栏（后退/前进/刷新）；划词可右键 AI 伴读 |

### 2.3 Agent 底部右上角合并单胶囊规范
合并位于 Agent Composer 右上角，避免位置冲突与跨区语义污染：
- **当布局中存在打开的文档，且其所属工作区严格等于 Agent 当前 `vaultPath`（`normalizePath(docVault) === normalizePath(agentVault)`）**：
  - 单胶囊分两段：`[📁 工作空间名 ▾ | [EXT] 文件名 👁]`；左侧点击切换 Agent 工作空间，右侧眼睛图标开关当前文档感知（关闭呈删除线灰态）。
- **当无打开文档，或切换后打开文档与 Agent 工作空间不一致（跨区场景）**：
  - **直接隐藏右侧文档段**，胶囊自动收敛为 `[📁 工作空间名 ▾]`，且 Prompt 绝对不注入跨区文档。

### 2.4 关闭二次确认规范
关闭窗口（面板）、关闭含内容的文件标签页、删除布局预设统一通过 [ConfirmModal.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/components/ConfirmModal.tsx) 确认。网页面板内关闭单个标签页不做二次确认，与常规浏览器语义一致（标签 URL 经持久化可找回）；仅剩一个标签时同样允许关闭——关闭语义是复位回起始页而非销毁面板（面板是工作区布局成员），损失与多标签关闭同级故同样无确认；起始页形态的末标签没有可关闭的内容，不渲染关闭按钮。仅关闭整个网页面板时走面板级确认。

### 2.5 底部统一发送栏（可配置 + 最少 2 AI + 倒刘海折叠）
- **显隐条件**：当前布局 `showUnifiedBar === true` **且** `网页 AI（ai）` 面板数 **`>= 2`**。
- **目标芯片**：展示布局内全部网页 AI 面板（含同模型序号区分），可随时取消/恢复勾选，**强制最少保留 2 个选中**。
- **倒刘海折叠与关闭**：折叠按钮置于 `AI 生图` 按钮**正前方**；折叠后贴主窗口下边缘形成**“倒刘海”**小拉手（附直接关闭按钮），释放主工作区垂直高度。

### 2.6 AI 伴读右键菜单（全面禁用自动发送 + 单入口收口）
统一收口两套现有右键/选区入口（[CustomContextMenu.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/components/CustomContextMenu.tsx) 与 [WorkbenchSelectionMenu.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/components/workbench/WorkbenchSelectionMenu.tsx)），并修复 [webviewManager.ts:1252-1309](file:///d:/Project/MultiChat-desk/src/main/webviewManager.ts#L1252-L1309) 无工作区时 `annotate`/`mindmap`/`sidebar_ask`（[MainPage.tsx:520-539](file:///d:/Project/MultiChat-desk/src/renderer/src/pages/MainPage.tsx#L520-L539)）仍定向到旧单槽模型的问题：
- **0 个 AI 窗口**：提示暂无 AI 窗口，提供 `+ 新建 AI 面板并注入`。
- **1 个 AI 窗口**：**不显示二级菜单**，一级菜单扁平展示：`注入到 [目标名]`、`解释此选中内容`、`提取关键要点`、`复制选中文本`。
- **≥ 2 个 AI 窗口**：**必须显示二级菜单**：
  - `注入到指定 AI ▸`：二级子菜单（含视口防溢出自动向左翻转）列出全部 AI / Agent 窗口（悬停联动高亮对应主窗口，点击即注入输入框并聚焦）。
  - **`填入统一发送栏`**（网页 AI `>= 2` 时显示，并在 `解释此内容 ▸`/`提取关键要点 ▸` 子菜单底部同步提供）：直接写入底部统一发送栏多行输入框；若底栏处于折叠或关闭态则自动展开并高亮边框，由用户确认 AI 芯片后手动发送。
  - **全链路严禁自动发送**；网页侧的 `标注`/`摘录`/`加入导图` 仅当当前布局存在对应工作区 `file` 面板时动态展示并路由至该工作区。

---

## 三、核心架构一：统一发送后的“对话锁定 vs 自由度 vs 历史保存”稳健方案

### 3.1 现有 `multi_ai` 锁对话的根因
现网 [appStore.ts:597-623, 1261-1393](file:///d:/Project/MultiChat-desk/src/renderer/src/store/appStore.ts#L597-L623) 与 [WebviewCard.tsx:140](file:///d:/Project/MultiChat-desk/src/renderer/src/components/WebviewCard.tsx#L140) 必须全局锁死的原因是：目标窗口按位置下标 `slot-${slotIndex}` 寻址、`shouldStartNewConversation` 要求平台数组全等、且单全局会话指针缺少局部解绑能力。

### 3.2 稳健方案：稳定实例绑定 + 轮次快照 + 变更前抢救脱钩（Detach-on-Mutate）

在自由工作台中**彻底取消全局 `isSessionActive` 硬锁**。围绕“尽量不打扰用户操作，只在即将破坏正在进行的采集前抢救落盘并局部解绑”原则设计如下闭环：

```mermaid
flowchart TD
    Send["底部统一发送"] --> Snap["记录每面板快照: paneId + webContentsId + modelId + canonicalUrl + baseline"]
    Snap --> Thread{"判定续写或开新会话?"}
    Thread -- "freeSessionId为空 / 点击开启新对话 / 参与面板切往另一已知会话URL / 无一URL重合" --> NewConv["新建 HistoryItem 并写入首轮 Turn"]
    Thread -- "已有同源主线窗口维持原 URL (或新窗口刚起步)" --> Append["追加新 Turn 至当前 HistoryItem（记录本轮 participants）"]
    NewConv --> Poll["按 paneId 独立轮询 + 5秒起采集 canonicalUrl"]
    Append --> Poll

    Poll --> Act{"期间用户自由操作"}
    Act -- "拖拽换位/调分栏/单窗追问/增减芯片/操作空闲面板" --> Pass["零锁定直接放行"]
    Act -- "对【正在生成或待采URL】的某 AI 面板切模型/点新对话/关闭" --> Guard["确认提示 -> 抢救 flushMonitorTarget -> 仅该 paneId 标为 detached"]
    Guard --> Cont["其余 AI 面板继续轮询直至完成"]
```

#### （1）完全不锁的自由操作
- 拖拽窗口重组布局、调整分栏比例、增删文件/网页/Agent/空闲 AI 面板：**直接放行**（轮询器按 `paneId + webContentsId` 寻址，不依赖 `slotIndex`）。
- 下轮统一发送前自由增减 AI 芯片、或直接在单个 AI 窗口内继续补充追问：**直接放行**。

#### （2）精细的局部抢救脱钩（针对 `isStreaming || pendingUrlCapture` 目标）
只有当某个 AI 面板仍处于**流式采集中（`status === 'streaming'`）或尚在等待首轮 `waitForSavableUrl` 捕获 URL 期间（`pendingUrlCapture === true`）**（注：现网 `sendMessageToAll` 先 `sleep(5000)` 再取 URL，即使 AI 秒回停止生成，URL 捕获仍可能未完成），用户却主动要**切换模型 / 开启单窗新对话 / 关闭该面板**时：
1. 轻提示确认后，**变更前同步执行 `flushMonitorTarget(conversationId, turnId, paneId, true)`**，把已采到的文本和当下可取的 `canonicalUrl` 立即落盘；
2. 仅将该 `paneId` 的监控状态标记为 `detached`（并在异步 `waitForSavableUrl` 返回时校验 `paneId`、`modelId`、`webContentsId` 与 `detached` 标记，防止异步回写污染已切换的新模型）；
3. **其余 AI 面板继续正常采集与保存，不受影响**。

#### （3）防串话的多轮续写边界（Auto-Append vs Auto-Fork）
修正单纯“只要 ≥ 1 个面板匹配就续写”可能造成的对话混杂隐患：
- **Auto-Append（追加轮次）条件**：当前存在活跃 `freeSessionId`，且本次勾选参与群发的所有“复用旧窗口（之前已记录 URL）”中，**未切往其他已知不同对话 URL**，并且至少有 1 个面板保持同一 `canonicalUrl`（即中途只是临时勾选加减了 AI，或新开了同主题协作窗口，而不是把某个窗口手动点开了另一篇陈年旧对话 `u3`）；
- **Auto-Fork（自动切分新历史）条件**：
  - 用户点击底部控制栏 `开启新对话`（先对在途监控执行全量 `forceFlush` 再归零 `freeSessionId`）；
  - 或者参与面板的 `canonicalUrl` 已全员偏离上一轮，**或其中既有面板被主动导航至另一条明确不同的既有历史对话 URL**（提示用户“已切换历史对话分支，将为您开启新记录归档”）；
  - 针对 `!isSavableSessionUrl` 平台：补充监听网页内部 DOM/标题重置或页面内“新对话”导航事件，配合 `webContentsId` 校验决定是否 Fork。
- **单窗局部追问边界**：面板内自身输入框发出的提问或右键单个 AI 的手动提问，归属该平台网页自带历史，不侵入统一发送的联合轮次结构。
- **关闭/退出兜底刷盘 + 写盘队列韧性**：
  - 在 [App.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/App.tsx#L140-L194) 的 `onAppQuitRequested` 与 `onWindowCloseRequested` 中**强制加入 `await flushAllHistoryMonitoring()`（触发 `saveCurrentTurn(true)` + 等待 `pendingHistoryWrites` 清空）**，消除 10 秒写盘节流在退出瞬间丢数据的缺口；
  - 修复 [appStore.ts:744-745](file:///d:/Project/MultiChat-desk/src/renderer/src/store/appStore.ts#L744-L745) 中 `writeHistory` 遇单次 IPC 错误 `break` 阻塞整条待写队列的问题，改为记录告警状态、跳过或限次重试当前条目，不阻塞后续历史落盘；
  - 改造 [ControlBar.tsx:321-334](file:///d:/Project/MultiChat-desk/src/renderer/src/components/ControlBar.tsx#L321-L334) 的 `textInserted` 硬锁定逻辑：取消勾选芯片时清理对应未发送输入或改为“统一输入栏作为唯一草稿态”，不反锁用户编辑。

#### （4）历史存储与 `HistoryManager` / `SummaryPage` 深兼容（必改项）
```ts
export interface TurnParticipant {
  paneId: string
  modelId: string
  displayLabel: string // 如 'Claude #1'、'Claude #2'
  sourceUrl?: string
  status: 'pending' | 'streaming' | 'complete' | 'detached' | 'timeout'
}

export interface ConversationTurn {
  turnId: string
  userMessage: string
  timestamp: number
  participants?: TurnParticipant[]
  responsesByPane?: Record<string, string> // 按稳定 paneId 存储，杜绝同平台多开互相覆盖
  responses: Record<string, string>        // 兼容旧版 UI 的只读镜像
}
```
为确保此契约端到端可用，必须同步改造三处现网依赖（补齐初稿遗漏）：
1. **[historyManager.ts](file:///d:/Project/MultiChat-desk/src/main/api/historyManager.ts#L190-L196)**：`HistoryManager.update()` 在合并 `patch.turns` 时，必须对 `responsesByPane` 做深合并、对 `participants` 按 `paneId` 键归并更新（禁止 `{ ...saved, ...turn }` 整块覆盖，否则并发单窗 `flush` 会相互抹除）；`normalizeHistory` 与 `remember` 校验 `hasSnapshot` 时必须把 `responsesByPane` 纳入非空判定。
2. **[SummaryPage.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/pages/SummaryPage.tsx#L18-L98) 与 `appStore.getAllResponses`**：废弃仅按 `model.id` 索引（`webviewRefs.get(model.id)` 与 `modelResponses[m.id]`）的假设；改为从当前自由工作台活跃 `ai` 面板列表按 `(paneId, modelId, displayLabel)` 采集与渲染总结卡片（仍保留对旧 `HistoryItem` 仅含 `responses[modelId]` 数据的读取兼容）。
3. **[HistoryDrawer.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/components/HistoryDrawer.tsx#L446-L471)**：补充 `'free_workbench'`（或 `'workbench'` 新会话）模式徽章；渲染模型头像时采用 `key={`${modelId}-${idx}`}`，修复同平台多开时的 React duplicate key 报错。

---

## 四、核心架构二：窗口拖拽、二叉树自由组合与 `<webview>` 零重载渲染

### 4.1 约束二叉树模型与不变量
- 节点：`LeafNode { kind: 'leaf'; paneId: string }` | `SplitNode { kind: 'split'; id: string; direction: 'row' | 'col'; ratio: number; a: LayoutNode; b: LayoutNode }`。
- 不变量：**总数 `<= 4`**；**每列垂直最多 `2` 窗**（`hasColAncestor` 判定）；**顶部 `+` 新增默认占全高**（`appendFullHeightColumn`）。

### 4.2 扁平渲染池 + 几何矩形投影（Zero-Remount）
**严禁在二叉树结构里递归渲染 `<webview>`**（否则左右变上下重组会立刻引起 React 卸载重装、页面断流重载）。必须将“布局拓扑计算”与“面板实例化挂载”解耦：

```mermaid
flowchart LR
    Tree["二叉树 layoutRoot · 纯拓扑状态与分割比率"] --> Engine["computeLayoutRects · 产出 paneId Rect 与 SplitHandle"]
    Engine --> Pool["扁平 FreePanePool 容器 · key=pane.id 绝对定位（拖拽零卸载）"]
    Engine --> Splits["SplitHandles 覆盖层 · 渲染分割条与落点预览"]
```

### 4.3 Electron `<webview>` 拖拽、Portal 与事件遮罩工程细则
1. **全局透明捕获遮罩与三路解锁兜底**：
   - 开始窗口拖拽或分割条拖拽时立即挂载全屏透明捕获遮罩 `<div class="fixed inset-0 z-drag pointer-events-auto" />`，同时对所有 `<webview>` 临时施加 `pointer-events: none`，彻底解决 OOP `<webview>` 及 HTML5 `draggable` 吞噬鼠标/指针事件导致拖拽卡死的问题。
   - **强制三路防死锁清理**：除 `pointerup` 外，必须同步监听 `window.blur`、`lostpointercapture` 与 `keydown(Escape)`，任何异常中断立刻清除遮罩与拖拽态，恢复无边框窗口拖拽热区正常运作（参考 [WebviewCard.tsx:417-436](file:///d:/Project/MultiChat-desk/src/renderer/src/components/WebviewCard.tsx#L417-L436)）。
2. **禁止 `<PaneHost>` 形成 `fixed` 包含块**：
   - **严禁**在 `<PaneHost>` 节点常驻 `will-change`、`transform` 或 `backdrop-filter`（否则会把内部 `position: fixed` 的菜单截断在面板边框内）。
   - 将 [WorkbenchSelectionMenu.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/components/workbench/WorkbenchSelectionMenu.tsx#L35)、[AgentPopover.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/components/workbench/agent/AgentPopover.tsx#L162) 等全部浮动浮层统一收口使用 **`createPortal(..., document.body)`**。
3. **拖拽期防重排抖动**：
   - 分栏拖拽过程临时禁用 `<PaneHost>` 几何属性 CSS `transition`（对齐 `MainPage.tsx:891` `suppressPaneTransition`）；若拖移期间仅渲染高亮分割预览线、在 `pointerup` 时一次性提交 `<webview>` 尺寸变更（或采用 `rAF` 节流更新），可彻底消除 4 个 Chromium 合成器表面高频重绘卡顿。

---

## 五、核心架构三：窄窗口与多面板响应式最佳实践

借鉴 **VS Code（组最小宽 + 临时最大化 + 抽屉侧栏）、Obsidian（`@container` 局部适配）、Arc（竖排自适应提醒）** 的工程实践，建立三层体系：

1. **Layer 1：按面板类型定义可读性底线与递归钳制**
   - 最小尺寸契约：`ai (320×260)`、`agent (300×260)`、`file (340×240)`、`web (320×240)`、`empty (240×220)`。
   - 递归计算整棵布局树的 `treeMinW` / `treeMinH`，拖动任意分割条时钳制 `[minRatio, maxRatio]` 并在触底时给予边界高亮反馈。
2. **Layer 2：窄窗无损降级——横向平滑滚动 + 快速聚焦 + Zen 放大**
   - **横向滚动画布（不破坏布局）**：`canvasWidth = Math.max(stageWidth, treeMinW(root))`；窄屏或半屏贴靠时允许主画布平滑横向滚动，**绝不压碎面板，也不擅自修改布局拓扑**。
   - **缩略图定位**：点击顶部布局缩略图或 Hover 菜单块，若目标面板在横向视口外，自动 `scrollIntoView({ inline: 'nearest', behavior: 'smooth' })`。
   - **临时单窗最大化（Zen Focus）**：支持双击标题栏空处或 `Ctrl+Shift+M` 用轻量态 `maximizedPaneId` 将任意面板临时铺满视口（`Esc` 还原），不改变持久化布局树。**每个面板 header 右上角常驻最大化/还原切换按钮**（`PaneMaximizeButton`，置于关闭按钮左侧，最大化态翻转为还原图标）——纯鼠标用户的可见还原出口，与三条键盘/双击通道语义一致（2026-11-29 用户裁决）。
   - **多面板快捷键焦点路由**：主画布维护 **`activeFocusedPaneId`**（伴随清晰 Focus Ring 指示）；`Ctrl+S`（保存）、`Ctrl+W`（关标签）、`Ctrl+F`（查找）严格路由至最后获得焦点的同型面板，杜绝多开 `file` / `agent` 面板时误关误存。
3. **Layer 3：面板级 CSS Container Queries (`@container`) 与窄屏底栏收敛**
   - `<PaneHost>` 内层语义容器开启 `container-type: inline-size`（仅作用于排版包装层，不与 Portal 冲突）：
     - `file` `@container (max-width: 540px)`：展开左侧目录树时自动切换为**覆盖文档上方的浮层抽屉**，不再将正文挤成窄条；
     - `agent` `@container (max-width: 380px)`：右上角合并胶囊按优先级截断（保底保留工作区切换按钮、下拉箭头与文档开关）；`AgentPopover` 改用基于视口剩余空间的 Portal 定位；
     - **底部统一发送栏**：`< 900px` 窄窗下目标 AI 芯片栏改为单行横向滚动 + `N/M 已选` 紧凑摘要，左侧操作图标收起下方文字标签（保留 Tooltip），留足输入区域。

---

## 六、核心架构四：多工作区文件面板与单/多 Agent 面板协同架构

### 6.1 多工作区文件面板：共享仓库 + 按面板隔离缓冲 + 协同编辑策略
当前 [workbenchStore.ts](file:///d:/Project/MultiChat-desk/src/renderer/src/store/workbenchStore.ts) 包含全局单例状态以及多处**模块级状态/单一 Flusher 回调槽**（`markdownSyncFlusher`、`sourceSyncFlusher`、`htmlEditFlusher`、`documentAnnotationFlusher`、`autoSaveTimer`、`gitStatusInFlight`、`externalFsInFlight` 等，见 `239-289, 2292-2308` 行）。直接拆出并存多面板必定导致互写破坏。

**改造为三段结构**：
1. **`WorkspaceRepoPool`（按 `normalizedRoot` 键控共享）**：缓存文件树、双链/标签索引、Git 状态与 Diff；**严禁再保留模块级定时器或并发锁**，全部收口到对应 Repo 实例中。
2. **`FilePaneState`（按 `paneId` 键控隔离）**：保存 `vaultPath`、`sidebarOpen`（新面板默认 `false`）、`collapsedDirs`、`tabs[]`、`activeTabPath`（默认 `__new_tab__` 空白页）、`zoom`。
3. **同绝对路径（`absPath`）多面板共编防冲突契约**：
   - 将所有 `flusher`（Markdown/Source/HTML/Annotation）从“全局单槽”改造成 **`Map<string, FlusherFn>`（key = `${paneId}::${absPath}`）**；
   - `docBuffers[absPath]` 引入 **`revision` 版本号 + `originPaneId` + `editorWriterLease`**：
     - 允许同文件在一个主编辑面板中处于可写（富文本/源码），当另一文件面板打开同一 `absPath` 时，若以相同/只读预览或协同展示，非 `originPaneId` 仅监听外部 `revision` 变化同步更新，**HTML 可视化编辑与文档标注投影严格实施按 `absPath` 的单可写租约（Lock Lease）**，其余同路径标签呈现只读或提示“正在另一面板编辑，点击接管编辑权”，彻底避免 Lexical 与 Source 模式乒乓互相覆盖以及标注 `STALE_ANNOTATION` 错乱。

### 6.2 主进程 `workbenchService.ts` 彻底解除单工作区锁定（重要补齐）
审视源码发现，仅给 `workbenchWatchers` 加引用计数远远不够，**主进程还存在硬编码 `activeWorkspaceRoot` 单例锁与协议遍历越权隐患**：
1. **废除 `activeWorkspaceRoot` 与 `assertActiveWorkspace`（[workbenchService.ts:632-684](file:///d:/Project/MultiChat-desk/src/main/services/workbenchService.ts#L632-L684) + [ipcHandlers.ts](file:///d:/Project/MultiChat-desk/src/main/ipcHandlers.ts) 30+ 处）**：
   - 将 `workbench:*`、`git-*`、`annotations:*`、`workbench:mindmap-source` 等 IPC 从“校验必须等于全局唯一 `activeWorkspaceRoot`”改造为“**按传入 `workspaceRoot` 校验是否在 `authorizedWorkspaceRoots` 活跃引用池中 + `assertSafePath`**”。
2. **工作区资源按消费者引用计数托管（`consumers: Set<string>`）**：
   - 现网 [workbenchService.ts:347](file:///d:/Project/MultiChat-desk/src/main/services/workbenchService.ts#L347) 的 `authorizedWorkspaceRoots` 已是 `Set<string>`，但只增不减；`activateWorkspace`（`878-902` 行）还会主动关闭上一个工作区 watcher 与释放 `noteManager.releaseWorkspace(prevRoot)`；`workbenchWatchers` 无 refCount。
   - **统一改制**：引入 `WorkspaceRegistration`（含 `owners: Set<string>`，由前端按 `paneId` 登记激活/切换/注销，并在 `webContents` 销毁时兜底清理）。只有当某一 `workspaceRoot` 的 `owners.size === 0` 时，才同步执行 `unwatchWorkspace`、清理 Tag/Link/Git 缓存、`noteManager.releaseWorkspace` 与移出 `authorizedWorkspaceRoots`。
3. **协议隔离与漏网服务收口**：
   - `workbench-file://` 自定义协议（[src/main/index.ts:226-333](file:///d:/Project/MultiChat-desk/src/main/index.ts#L226-L333)、[workbenchService.ts:381-413](file:///d:/Project/MultiChat-desk/src/main/services/workbenchService.ts#L381-L413)）由顺序遍历全部历史根目录改为**在 URL 中携带显式作用域键（如 `workbench-file://local/<rootHash>/...`）校验对应 `authorizedWorkspaceRoots` 存在性**，防止父子嵌套工作区前缀匹配错位或 HTML 预览脚本跨区 `fetch`；
   - `initWorkbenchDownloadService`（[src/main/index.ts:216-220](file:///d:/Project/MultiChat-desk/src/main/index.ts#L216-L220)）与 `App.tsx:46-62` `onOpenCapturedDocument` 从读取单一全局 `workbench_lastWorkspacePath` / `productMode === 'workbench'` 改为按当前聚焦工作区面板解析落盘。

### 6.3 单 / 多 Agent 面板协同与同目录并发安全
1. **全局单 Dispatch 路由 + 动态池销毁**：
   - 将 `getAgentSessionStore('ai' | 'ai2')` 升级为 `getAgentSessionStore(paneId: string)`；
   - **关键修正**：禁止每个 Store 实例重复向 `window.api.onAgent*` 注册独立监听（现网 `handleApprovalRequest` 未过滤 `sessionId`，且 `approvals-cancelled` 会全局清空所有实例审批，见 [agentSessionStore.ts:553-654, 2215-2217](file:///d:/Project/MultiChat-desk/src/renderer/src/store/agentSessionStore.ts#L553-L654)），改为**单渲染层中央 Dispatcher 按 `sessionId`（或请求关联实例 ID）精确派发**，并提供 `disposeAgentSessionStore(paneId)` 在关窗时注销与清理。
2. **解耦全局工作区与主进程全局配置覆盖**：
   - 清理 [agentSessionStore.ts](file:///d:/Project/MultiChat-desk/src/renderer/src/store/agentSessionStore.ts)（10+ 处直读 `useWorkbenchStore`）、[AgentCard.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/components/workbench/AgentCard.tsx)、[AgentComposer.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/components/workbench/agent/AgentComposer.tsx) 中对单一 `useWorkbenchStore` 的依赖，统一读取对应 Agent 实例的 `boundWorkspacePath`；
   - 严格禁止跨区文档感知：合并胶囊及 `editorContext` 必须满足 `normalizePath(filePane.vaultPath) === normalizePath(agent.boundWorkspacePath)`，不满足则返回 `null` 并隐藏文档段落。
   - **主进程会话级隔离**：修复 [AgentSessionService.ts](file:///d:/Project/MultiChat-desk/src/main/services/AgentSessionService.ts#L2220-L2265) 中 `resumeSession` 与设置项（`agent_current_session`、`agent_permission_mode`、`agent_active_provider`、`agent_active_model`、`agent_thinking_level`）全写进全局 `electron-store` 互相覆盖的问题——权限模式、模型与思考强度以 `AgentPaneState` 与会话元数据为准，`agent:resume-session` 支持校验/传入面板期望参数；`MAX_IDLE_ACTIVE_SESSIONS`（当前仅 `4`）改为优先保障所有仍在 UI 挂载中的 Agent 面板（pinned），不因切换查看历史把活体面板会话静默淘汰。
3. **同工作区多 Agent 并发写锁与撤销护栏（P0 安全底线）**：
   - 现网 `AgentSessionService.ts` 的 `fileOpsChains` 仅按 `sessionId` 串行，Shell 变更追踪会扫描整个 `cwd`。若两个 Agent 同绑定目录 A，Agent B 修改了 `foo.ts`，Agent A 随后触发 Shell 记录或 `rewindToUserMessage({ revertFiles: true })` 会把 Agent B 的成果误回滚销毁！
   - **硬性隔离规则**：主进程按 **`normalizePath(cwd)` 维护活跃写锁（Workspace Write Lease）**——同一时刻同一工作区目录**只允许至多 1 个 Agent 会话处于写入/Shell 执行状态**（另一同目录 Agent 发起修改工具时自动进入排队等待或提示“同工作区另一 Agent 正在执行写入”）；此外，在执行任何 `revertTurn` / `rewind` 回滚文件前，检查全局工作区文件变更时间线，**若目标文件在当前回合之后被另一 `sessionId` 修改过，立即阻断静态覆盖并提示冲突文件列表，保护并发工作成果不被静默回滚**。

---

## 七、核心架构五：性能预算与防 OOM 全链路治理

### 7.1 内存风险模型与全局硬预算
| 风险源 | 现网隐患说明 | 治理预算与策略 |
| :--- | :--- | :--- |
| **多 `<webview>` 渲染进程堆积** | 单 `<webview>` 占 150~400MB；若加上隐藏常驻的 `MainPage`（`App.tsx:246-254`）及 `QuickWindow`，进程数易突破 10+ | **全局统一配额池**：废除旧页隐式双挂，全应用活跃 `<webview>` **软上限 6、硬上限 8**（替代旧 `appStore.enforceWebviewCapacity`） |
| **网页面板多标签页** | 同时打开 6~8 个论文/GitHub 标签页均创建实体 `<webview>` 极易爆内存 | **按需创建 + LRU 温备**：后台非活跃标签默认仅存元数据；单个 `web` 面板内仅维持当前活跃 + 最近 1 个温备标签，其余触发真卸载休眠 |
| **多布局预设频繁切换** | 旧预设隐藏 `display: none` 不释放 V8 堆 | 切出预设 15s 后按 LRU 触发非豁免 Webview 真卸载；恢复多窗历史或预设若超配额，**直接以“预休眠快照态”还原（点击/发消息时再按需唤醒）** |
| **多 `file` 面板大文档预览** | 澄清源码事实：[WorkbenchPdfViewer.tsx](file:///d:/Project/MultiChat-desk/src/renderer/src/components/workbench/WorkbenchPdfViewer.tsx#L222-L309) 已具备 256KB 分块加载与 `IntersectionObserver` + `page.cleanup()`；主要内存峰值来自 **Office（DOCX/XLSX/PPTX）整篇 DOM 渲染**及多文件树/Git Diff | **仅渲染每文件面板的 `activeTab`**；对于已打开但非当前可见/极窄隐藏的 Office 标签，卸载重型 `docx-preview`/表格 DOM 仅留路径与滚动位置，切回时重渲染；复用 [优化文档](file:///d:/Project/MultiChat-desk/docs/workbench/workbench-performance-memory-optimization-plan.md) 中的 Myers 压缩与工作区缓存共享 |

### 7.2 `WebviewResourceGovernor` 与 `useWebviewLifecycle` 状态机修复（P0 必改）
1. **修复 [useWebviewLifecycle.ts](file:///d:/Project/MultiChat-desk/src/renderer/src/hooks/useWebviewLifecycle.ts#L409-L669) 现网 4 个漏洞后再接入调度器**：
   - **快照状态上提 Store**：将 `hibernatedUrl`、`hibernatedDraft`、`scrollY`、是否手动导航等状态从易丢的局部 `useRef` 迁入 `FreePaneState` / `FreeWebTab` 中（不再用初始主页 URL 覆写用户已进入的对话页）；
   - **修复 F3 自动唤醒死循环**（409-444 行）：`useEffect` 顶部新增 `if (isHibernatedRef.current) return`，防止 `suspend()` 将 `loadedUrlRef` 置空后下一次渲染立即自动 `loadURL` 唤醒；
   - **修复 `resume()` 状态撕裂**（651-656 行）：`loadURL(targetUrl)` 发起加载后，即使 30s 恢复草稿超时也不得将 `isHibernatedRef` 回滚为 `true`；为任意网站型 `web` 面板补充通用表单/滚动条状态恢复，跳过无 `selectors` 时的草稿等待死等；
   - **唯一实例 ID**：向 `WebviewCard` 显式传入全局唯一 `webviewInstanceId = pane.id`（`web` 标签附 `tabId`），消除同模型多开 DOM ID 冲突。
2. **休眠豁免白名单 & 崩溃联动清理**：
   - **绝不休眠**：当前可见区面板、处于自由工作台轮询监控中（`isStreaming || pendingUrlCapture`）的 AI、上传队列执行中的 AI、主进程运行/待批 Agent；
   - **系统内存水位映射与防震荡**：主进程定时通过 `webContents.getAllWebContents()` 将 `app.getAppMetrics()` 的进程 `pid` 映射到具体 `webContentsId`（统一跨平台单位为 MB），超过高水位下发 `system:memory-pressure`（带 5s 滞后防抖防 thrashing）；主进程触发 `render-process-gone` 时同步通知 `appStore` 终止对应失效目标的轮询并回收配额。

---

## 八、数据模型、IPC 契约与分层改造清单

### 8.1 核心共享契约：`src/shared/types/freeWorkbench.ts`
```ts
export type FreePaneType = 'empty' | 'ai' | 'agent' | 'file' | 'web'

export type FreeLayoutNode =
  | { kind: 'leaf'; paneId: string }
  | { kind: 'split'; id: string; direction: 'row' | 'col'; ratio: number; a: FreeLayoutNode; b: FreeLayoutNode }

export interface FreeAiPaneState {
  id: string
  type: 'ai'
  modelId: string
  draft: string
  hibernatedSnapshot?: { url: string; draft: string } | null
}

export interface FreeAgentPaneState {
  id: string
  type: 'agent'
  vaultPath: string | null
  permissionMode: 'default' | 'auto' | 'bypass'
  modelId?: string
  providerId?: string
  thinkingLevel?: string
  activeDocContextEnabled: boolean
  sessionId: string | null
  draft: string
}

export interface FreeFilePaneState {
  id: string
  type: 'file'
  vaultPath: string | null
  sidebarOpen: boolean
  collapsedDirs: Record<string, boolean>
  tabs: Array<{ path: string; isPinned: boolean; isPreview: boolean; editorMode?: 'wysiwyg' | 'source' }>
  activeTabPath: string | null
  zoom: number
}

export interface FreeWebTab {
  id: string
  url: string
  title: string
  isHibernated?: boolean
  hibernatedSnapshot?: { url: string; scrollY?: number } | null
}

export interface FreeWebPaneState {
  id: string
  type: 'web'
  tabs: FreeWebTab[]
  activeTabId: string
}

export type FreePaneState =
  | { id: string; type: 'empty' }
  | FreeAiPaneState
  | FreeAgentPaneState
  | FreeFilePaneState
  | FreeWebPaneState

export interface FreeLayoutPreset {
  id: string
  name: string
  showUnifiedBar: boolean
  layout: FreeLayoutNode
  panes: Record<string, FreePaneState>
  updatedAt: number
}
```

### 8.2 分层改造全清单

| 层级 | 文件与服务 | 改造要点 |
| :--- | :--- | :--- |
| **`src/shared/`** | 新增 `types/freeWorkbench.ts`<br/>修改 `types/history.ts`、`types/contextMenu.ts` | 自由工作台树与 5 态面板契约（含上提的休眠快照）；`TurnParticipant` / `responsesByPane`；伴读右键来源与子菜单契约 |
| **`src/main/`** | `services/workbenchService.ts`、`ipcHandlers.ts`<br/>`index.ts`（协议与下载服务）<br/>`api/historyManager.ts`<br/>`services/AgentSessionService.ts`<br/>`webviewManager.ts` | **废除 `activeWorkspaceRoot`/`assertActiveWorkspace`**，升级 `WorkspaceRegistration`（`owners` 引用计数 + `authorizedWorkspaceRoots` 动态回收 + `noteManager` 同频）；`workbench-file://` 增加 `<rootHash>` 隔离与 `initWorkbenchDownloadService` 多根适配；`HistoryManager.update()` 对 `responsesByPane`/`participants` 深合并并补全 `hasSnapshot`；`AgentSessionService` 按会话独立存配置、保障 pinned 会话不被 `MAX_IDLE_ACTIVE_SESSIONS` 驱逐、增加 **同 `cwd` 写锁与跨会话时间线回滚阻断**；`webviewManager` 过滤无工作区时的 `annotate`/`mindmap`/`sidebar_ask` 并转发 `osPid -> webContentsId` 内存压力 |
| **`src/preload/`** | `index.ts`、`index.d.ts` | 暴露自由布局预设持久化、工作区登记/注销（含 `ownerId`）、`agent:resume-session` 期望参数透传、内存压力/进程崩溃通知（遵循 `{ success, data?, error? }` 规范） |
| **`src/renderer/`** | 新增 `store/freeWorkbenchStore.ts`<br/>拆分 `store/workbenchStore.ts`（Repo/Pane/租约）<br/>改造 `store/agentSessionStore.ts`（Dispatcher + 清理）<br/>改造 `store/appStore.ts`（`paneId` 监控 + `writeHistory` 容错 + `getAllResponses`）<br/>改造 `useWebviewLifecycle.ts`、`WebviewCard.tsx`、`ControlBar.tsx`、`SummaryPage.tsx`、`HistoryDrawer.tsx`、`CustomContextMenu.tsx`、`App.tsx` | 扁平 `FreePanePool` + 透明三路解锁拖拽遮罩 + `createPortal` 化全部浮层；顶部单胶囊、可配置倒刘海 `ControlBar`、伴读二级菜单；Agent 单一合并胶囊与同区文档严格校验；修复 `useWebviewLifecycle` 休眠状态机并接入 `WebviewResourceGovernor`；`App.tsx` 退出拦截统一刷盘所有多面板缓冲与 `appStore.saveCurrentTurn(true)`；`SummaryPage` 与 `HistoryDrawer` 支持 `paneId` 展示与同模型序号消歧 |

---

## 九、分阶段开发路线与风险控制

1. **Phase 0（前置硬伤清理与状态上提，强烈建议先行）**：
   - 修复 `useWebviewLifecycle.ts` 休眠状态机 Bug 并上提休眠快照字段；修复 `appStore.ts` `writeHistory` 队列断链与 `App.tsx` 退出历史刷盘；全量将 `WorkbenchSelectionMenu` / `AgentPopover` 浮层 `createPortal` 化；完成 `HistoryManager.update()` 深合并兼容。
2. **Phase 1：二叉树引擎、零重载扁平渲染池与顶部交互骨架**：
   - 落地 `freeWorkbenchStore.ts`、约束二叉树、`FreePanePool` 绝对定位 + 三路兜底拖拽遮罩、顶部单胶囊（块拼合缩略图 + Hover 拖拽管理 + 原地改名 + 新建空态）。
3. **Phase 2：主进程多工作区解绑 + 多面板/多 Agent 安全协同底座**：
   - 废除主进程 `activeWorkspaceRoot` 单例与 `assertActiveWorkspace`，上线引用计数与 `<rootHash>` 协议隔离；
   - `workbenchStore` 拆出 `WorkspaceRepoPool`、`FilePaneState` 与同路径读写租约/Flusher Map；
   - `agentSessionStore` 单中央 Dispatcher 化 + 同 `cwd` 并发写锁与时间线回滚阻断 + Agent 右上角合并单胶囊。
4. **Phase 3：底部统一发送栏 + 无硬锁（Detach-on-Mutate）+ `SummaryPage` + 伴读右键二级菜单**：
   - 上线可配置倒刘海 `ControlBar`、按 `paneId` + `canonicalUrl` 的 Auto-Append/Auto-Fork 与局部抢救脱钩、`SummaryPage` / `HistoryDrawer` `paneId` 改造、统一伴读右键菜单（只注入不自动发送）。
5. **Phase 4：窄窗三层响应式 + `WebviewResourceGovernor` 防 OOM + 灰度替换 `multi_ai`**：
   - 补齐 `@container`、`Ctrl+Shift+M` 临时放大、焦点快捷键路由；统一接管所有模式配额上限（含预休眠还原与 Office 离屏 DOM 卸载）；平滑迁移用户旧 `multi_ai` 槽位与历史后下线 `multi_ai` 入口。

---

## 十、验证与压测验收标准

项目未配置自动化测试框架，按 `AGENTS.md` 执行 `pnpm run lint` → `npx tsc --noEmit`（`tsconfig.node.json` 与 `tsconfig.web.json`）→ `pnpm run build` → `pnpm run dev` 手动及 CDP 验证：
1. **零重载与遮罩防死锁验收**：在 2 个生成中 AI + 1 个文件 + 1 个网页下连续拖拽重组 10 次，确认 `getWebContentsId()` 不变；拖拽中途分别按 `Esc`、`Alt+Tab` 失焦，确认无透明遮罩残留卡死。
2. **不锁对话与历史一致性验收**：统一发送后 2 秒内对其一 AI 面板切换模型（验证先抢救半截回复落盘、不阻断其余 AI、5s 异步 URL 不回写污染新模型）；强行关闭/退出应用时验证最后 10 秒流式内容与多文件未保存修改全部安全落盘；进入 `SummaryPage` 确认同模型双开卡片完整且不重复 key。
3. **多工作区与多 Agent 并发安全验收**：左开 Vault A、右开 Vault B，双向编辑/标注/图片预览/关闭其一面板均无权限报错与监听中断；同一文件在两面板同时以富文本+源码打开不出现乒乓覆写；两 Agent 同指目录 A 时触发写队列保护与跨会话回滚阻断；Agent 切目录 B 后胶囊立刻隐去目录 A 文档。
4. **伴读菜单与窄窗 OOM 压测**：0 / 1 / ≥ 2 AI 下划词右键验证二级菜单与填入底部统一栏；压窄至 880px 验证横滑、缩略图定位、Zen 放大与 `@container` 抽屉；连续切换预设与打开 10+ 网页/Office 标签后确认活跃 `<webview>` 数严格不超过配额、无死循环重载或进程崩溃。
