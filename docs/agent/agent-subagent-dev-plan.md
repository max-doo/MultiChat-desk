# 子 Agent（Worker）功能开发方案

> Created: 2026-12-01 12:39 (+08:00)

本文档是 MultiDeck 子 Agent 功能的实施性设计文档。目标读者是实施该功能的开发者。内容覆盖：方案选型依据、架构设计、派发与通信协议、与既有权限/文件变更链路的集成、Worker 可见性 UI 与交互设计、实施步骤与验收标准。

---

## 1. 背景与目标

工作台内嵌 Agent（基于 `@earendil-works/pi-coding-agent` 运行时内核）当前是单会话执行：一个用户回合内所有工作都在同一个上下文窗口里完成。这带来三个实际问题：

- **上下文污染**：侦察、审查等辅助性工作产生的大量工具输出挤占主会话上下文，挤压真正重要的对话历史，加速压缩。
- **无法并行**：用户要求"一边改代码一边跑测试验证"或"同时审查三个模块"时，单会话只能串行。
- **角色缺位**：审查、侦察、实施对行为准则的要求不同（审查应只读、侦察应压缩输出），单一系统提示词无法同时表达。

子 Agent 功能让主 Agent（父会话）可以把任务委派给隔离上下文窗口的子 Agent（下称 **Worker**）执行，并让用户能清楚看到每个 Worker 在做什么、做完了什么。

pi 内核本身不提供子 Agent 能力，但 `createAgentSession` 是进程内 API，`SessionManager` 支持 `parentSession` 父子关联，生态中已有成熟实践。本文档的选型与协议设计主要借鉴 `@gotgenes/pi-subagents`（26.0.2，进程内最小核心，约 994 个测试，核心层零 UI 耦合）与 `pi-subagents`（nicobailon，0.90.0）的角色资产，调研样本在 `scratch/subagent-research/`。

## 2. 方案选型

### 2.1 候选对比结论

| 候选 | 进程模型 | 结论 |
| --- | --- | --- |
| pi 官方 `examples/extensions/subagent` | 每个 Worker 一个 pi CLI 子进程 | 不采用：冷启动开销大、无法 steer/resume、鉴权需重新初始化、且完全绕过 PermissionEngine |
| `@tintinweb/pi-subagents` | 进程内 pi 扩展 | 不直接采用：全家桶式设计绑定 pi TUI，参考其 agent 类型资产 |
| `pi-subagents`（nicobailon） | 前台进程内 + 后台独立 runner 进程 | 不直接采用：后台 runner 是为 TUI 场景防事件循环阻塞设计，Electron 主进程天然异步，引入额外进程反而增加鉴权/网关初始化复杂度；其 scout/worker/reviewer/oracle 的 prompt 文本作为内容资产借鉴 |
| `@gotgenes/pi-subagents` | 纯进程内，typed service API | **设计蓝本**：生命周期状态机、通信协议、防递归、turn 预算等核心机制按其实现裁剪重写 |

### 2.2 决策：自研精简内核 + 复用协议与资产

不整体 vendor gotgenes 核心层，而是**按它的设计重写一个精简版**。理由：

1. gotgenes 以 TS 源码分发但内部使用 `#src/*` import 别名和 `pi.events` 事件总线，vendor 后解耦重写的工作量接近自研；其代码为跨扩展可组合性设计（`Symbol.for()` 服务发布、WorkspaceProvider 抽象、权限系统联动标签），MultiDeck 不需要这些通用性，全量引入违反最小充分复杂度原则。
2. 真正高价值、容易踩坑的部分是**协议设计**：通知时机闸门、turn 预算预警方式、steer 缓冲、结果截断策略、retention 窗口。这些按文档化设计复刻，代码量不大。
3. MultiDeck 的差异化约束（多会话并存按 ownerId 隔离、PermissionEngine 审批、工作区写锁、文件变更追踪、React UI）决定了集成层必须自研，而自研集成层与自研内核的接口比适配第三方内核更干净。

不采用 worker 进程、不引入 cron 调度、不做跨扩展服务发布，这些生态能力超出当前需求。

## 3. 总体架构

```
渲染层 (React)                          主进程
┌─────────────────────┐                ┌──────────────────────────────┐
│ AgentCard 会话流     │  agent:event   │ AgentSessionService          │
│  ├ WorkerCard       │◄──────────────┤  ├ 父会话 (AgentSession)       │
│  ├ ApprovalCard     │  worker IPC    │  │  └ customTools: subagent  │
│  └ WorkerTranscript │◄──────────────┤  │     / worker_result       │
│    Drawer           │  agent:worker:*│  │     / worker_steer        │
└─────────────────────┘                │  └ SubagentService           │
                                       │     ├ WorkerRecord 注册表    │
                                       │     ├ ConcurrencyLimiter    │
                                       │     ├ 子会话装配工厂         │
                                       │     ├ 通知闸门               │
                                       │     └ 事件桥接 → wireSession │
                                       └──────────────────────────────┘
```

**核心原则：Worker 子会话与父会话共享同一套基础设施**。子会话由 `AgentSessionService.wireSession` 同款逻辑接线（或共享其内部函数），从而自动获得：PermissionEngine 审批、工作区写锁、文件变更基线捕获与 Diff Review、事件转发 IPC。子 Agent 不另建安全链路，这是相比任何外部方案的根本优势。

### 3.1 新增模块

| 文件 | 职责 |
| --- | --- |
| `src/main/services/SubagentService.ts` | 内核：Worker 注册表、派发、turn 循环驱动、并发限制、通知闸门、steer/resume、retention 清理 |
| `src/main/services/subagentTypes.ts` | Worker 类型定义（内置 scout/worker/reviewer/oracle/general 的 prompt 文本与工具限制） |
| `src/main/services/subagentTools.ts` | 注入父会话的 `subagent` / `worker_result` / `worker_steer` 工具定义，注入子会话的 `ask_parent` / `notify_parent` 工具定义 |
| `src/shared/types/subagent.ts` | 跨进程类型契约：WorkerRecord、WorkerStatus、事件负载 |
| `src/renderer/src/components/workbench/agent/WorkerCard.tsx` | 会话流内联 Worker 卡片 |
| `src/renderer/src/components/workbench/agent/WorkerTranscriptDrawer.tsx` | Worker 完整过程查看抽屉 |
| `src/renderer/src/components/workbench/agent/WorkerFleetBar.tsx` | 后台 Worker 活动指示条 |

### 3.2 修改点

- `AgentSessionService.ts`：父会话装配时追加三个 worker 工具到 `customTools`；子会话创建/接线/事件转发（提取 `wireSession` 中可复用的内部逻辑）；`agent:event` 负载扩展 worker 字段。
- `src/main/ipcHandlers.ts`、`src/preload/index.ts`、`src/preload/index.d.ts`：新增 `agent:worker-*` IPC 通道族。
- `agentSessionStore.ts`（渲染层）：worker 状态存储。
- `ToolGroup.tsx` 或消息渲染处：`subagent` 工具调用渲染为 WorkerCard 而非通用工具行。

## 4. 派发与通信协议

### 4.1 角色术语

- **父会话 / 主 Agent**：用户直接对话的 Agent 会话。Worker 的派发者是父会话的模型自己——派不派、派几个、用什么类型，由模型在 agentic loop 中决策。
- **Worker / 子 Agent**：同进程内独立的 `AgentSession` 实例，有自己的系统提示词、上下文窗口、session JSONL 文件。
- **Worker 类型**：预置角色定义（系统提示词片段 + 工具限制 + 模型/思考强度偏好），主 Agent 只能"选"不能"写"。

### 4.2 系统提示词分层装配

Worker 系统提示词按四层装配，任务指令不进系统提示词：

```
[身份层]   父会话系统提示词的身份部分（pi 通用行为准则 + MultiDeck 的
           appendSystemPrompt 环境指引）。继承目的：行为一致 + 推理引擎
           前缀缓存复用。会话解析出的动态尾部（项目上下文、工具清单）
           不继承。
[上下文层] Worker cwd 与父不同时，按 Worker cwd 重新解析项目上下文；
           相同时省略（身份层已含）。
[元信息层] <active_agent name="worker"/> 标签 + cwd/平台环境头。
[角色层]   Worker 类型的系统提示词片段，包在 <agent_instructions> 中。
```

第一条用户消息 = 主 Agent 在 `subagent` 工具调用中写的任务书（`prompt` 参数）。若 `inherit_context: true`，在任务书前拼接父会话对话快照（压缩为要点，上限 4000 字符，超出截断）。

### 4.3 父会话侧工具（下行 + 查询）

向父会话注册三个自定义工具（并入现有 `customTools` 数组）：

**`subagent`** — 派发 Worker：

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `worker_type` | string | 是 | `scout` / `worker` / `reviewer` / `oracle` / `general`，未知类型回退 `general` 并在结果中注明 |
| `prompt` | string | 是 | 任务书，作为 Worker 第一条用户消息 |
| `description` | string | 否 | 一句话标题，UI 展示用，缺省取 prompt 前 48 字符 |
| `model` | string | 否 | 模型覆盖（模糊匹配，如 `sonnet`），缺省继承父会话模型 |
| `max_turns` | number | 否 | turn 硬上限，0 为不限；缺省按类型（scout 15 / oracle 10 / worker 30 / reviewer 20 / general 30） |
| `inherit_context` | boolean | 否 | 是否 fork 父会话对话快照，缺省 false |
| `run_in_background` | boolean | 否 | 缺省 false（前台） |
| `resume` | string | 否 | 填 worker_id 时进入续跑模式：携带新 prompt 继续该 Worker 的既有会话 |

**`worker_result`** — 查询后台 Worker 状态/结果，参数 `worker_id`；返回状态、结果全文（前台结果已在工具返回中给出，此工具主要服务后台 Worker）。

**`worker_steer`** — 向运行中的 Worker 注入转向消息，参数 `worker_id` + `message`。

**防递归**：Worker 子会话的 `excludeTools` 中加入上述三个工具名，Worker 默认不能再派生孙 Worker。首版不提供嵌套开关。

### 4.4 Worker 侧工具（上行）

Worker 子会话额外安装两个自定义工具：

**`notify_parent`** — 单向通报。Worker 发现重要情况（前提错误、范围膨胀、方向变更）时调用，消息（上限 2000 字符，超出截断并告知）经通知闸门注入父会话，Worker 继续工作不等回复。提示词明确告知：只用于改变主 Agent 决策的实质性发现，不用于例行进度。

**`ask_parent`** — 提问挂起。Worker 缺少只有父会话/用户才知道的信息时调用：记录问题并**立即结束自己的 turn**。结果载体（WorkerCard / 完成通知）展示问题文本及"可 resume 续跑"提示。父 Agent（或用户经父 Agent 转述）通过 `subagent` 工具的 `resume: <worker_id>` + 新 `prompt` 参数续跑同一 Worker 会话，上下文完整保留。resume 有拒绝语义：仍在运行、会话已释放、超过 retention 窗口时返回明确原因。

### 4.5 派发流程

1. 父模型调用 `subagent` → 类型解析、配置合并（调用参数 > 类型默认 > 全局默认）。
2. `SubagentService.spawn` 创建 WorkerRecord（id = `wk-` + 8 位随机字符，状态 `queued`/`running`），注册进注册表。
3. 子会话装配：`createAgentSession` 进程内创建，复用父会话的 `modelRuntime`（凭证/供应商鉴权继承）、`settingsManager`；`cwd` 继承父会话 cwd（首版不做 workspace 隔离）；`SessionManager` 以 `parentSession` 关联父会话文件，Worker 会话文件落在同一 `sessionsDir`。
4. 子会话按 `wireSession` 同款逻辑接线：PermissionEngine 审批、写锁、文件变更捕获、事件转发——**事件负载携带 `workerId` 与 `parentSessionId` 供 UI 归因**。
5. turn 循环驱动：任务 prompt（可选拼接父上下文快照）`session.prompt()` 喂入。`TurnBudgetTracker` 逐轮计数：剩余 ≤3 轮时 `sendCustomMessage`（`triggerTurn: false`）警告"还剩 N 轮，请收尾作答"；到达上限硬停（abort），结果标记 `aborted (turn limit reached)`。
6. 收集模式：
   - **前台**：`subagent` 工具调用 await 至 Worker 完成，最终 assistant 文本作为工具结果返回父模型；工具 `onUpdate` 回调节流（500ms）推送进度（turn 数、工具调用数、当前活动），渲染层显示为运行中 WorkerCard。对父模型而言如同调用一个慢工具。
   - **后台**：工具调用立即返回 `worker_id` 与启动确认。受并发限制（默认 4，超出排队，完成补位；排队状态在 WorkerCard/通知中可见）。

### 4.6 结果与通知通道（上行汇总）

| 通道 | 方向 | 机制 |
| --- | --- | --- |
| 任务书 | 父→子 | 第一条 user message（含可选上下文快照） |
| `worker_steer` | 父→子 | `session.steer()`——pi 原生机制：注入子会话 steering 队列，在当前工具执行完的 turn 边界作为 user message 生效，不打断进行中的工具调用；会话未就绪时缓冲，就绪后 flush。注意：AgentSessionService 对父会话有自己的中断式 steer 相位逻辑（影子队列），Worker 会话不引入该逻辑，直接用内核 steering，因为 Worker 的 steer 来自程序而非用户键盘输入 |
| 最终答案 | 子→父 | turn 循环结束时最后一条 assistant 文本。前台：工具结果返回。后台：进入通知闸门 |
| `notify_parent` | 子→父 | `<worker-update>` XML 注入父会话对话（custom message），附"可用 worker_steer 转向"提示 |
| `ask_parent` | 子→父 | 记录问题 + 结束 turn，结果载体渲染问题与 resume 提示 |
| 完成通知 | 子→父 | 后台 Worker 完成时格式化为 `<worker-notification>` XML（worker_id、状态、结果预览、token/工具用量、会话文件路径），经通知闸门注入父会话对话 |

**通知闸门**（复刻 gotgenes 的关键设计）：注入父会话的时机受父会话 agent run 状态控制——父 run 进行中**暂存不投递**，待 `agent_settled` 后 flush。原因：半途注入会打断父的推理流，且同一条通知可能既被流内看到又被重复投递。已确定会被载体捎带的结果（如前台收集）不再发通知，避免重复。闸门按**父会话**维度维护队列，多父会话并存时互不干扰。

**结果截断**：通知中的结果预览上限 2000 字符，超出标注"用 worker_result 获取完整输出"；worker_result 返回全文但硬上限 50KB（超出尾部截断并注明）。

### 4.7 retention 与清理

Worker 会话文件是磁盘资源，注册表是内存结构：

- 注册表条目随父会话结束/切换清空（Worker 会话文件保留在磁盘）。
- 子会话释放窗口：结果被收集后 10 分钟内可 resume；未被收集的保留 12 小时安全上限；携带未回答问题的 Worker 不适用短窗口（问题未被回答前必须可 resume）。
- 定时清扫（每 5 分钟）：过期条目 `dispose` 子会话（先 emit 子会话 shutdown、再 dispose、最后注销，顺序不可颠倒）。
- 父会话销毁/应用退出：其名下运行中的 Worker 全部 abort 并 dispose。

### 4.8 并发与数量限制

- 后台并发上限 4（可配置，写入 config `agent_worker_max_concurrent`），排队 FIFO。
- 单个父会话 run 内累计派生上限 32，防止失控循环派发。
- 前台派发不经并发限制（同一 assistant 消息内工具串行执行，天然最多一个）。

## 5. 与既有链路的集成

### 5.1 权限审批

Worker 子会话经 `wireSession` 同款接线后，`beforeToolCall` 自动走 `PermissionEngine.checkOrRequestApproval`。需要解决的归因问题：

- 审批请求事件与 ApprovalCard 需要携带 `workerId`、worker 类型与 description，UI 上明确"此审批来自 Worker xxx"，避免用户分不清是主 Agent 还是 Worker 在请求危险操作。
- Worker 的 permissionMode 继承派发时父会话的模式（快照，不随父会话后续切换变化），与既有"会话创建即固化配置快照"语义一致。
- `auto` 模式下 Worker 审批链路与父会话完全一致，无特殊路径。

### 5.2 文件变更追踪与 Diff Review

Worker 与父会话同 cwd 时，写锁机制（`acquireWriteLease`）天然保证修改操作串行——Worker 写文件时父会话（或另一个 Worker）的写操作排队，反之亦然。文件变更捕获按会话隔离：Worker 的变更归属 Worker 的 turn 聚合，ChangedFilesCard 在 Worker 视图内展示；父会话的 ChangedFilesCard 不包含 Worker 的变更，但在 Worker 完成通知中附带变更文件计数摘要。

### 5.3 事件转发

`agent:event` 负载扩展两个可选字段：`workerId`、`workerMeta: { type, description, parentSessionId }`。渲染层据此把事件流路由到对应 WorkerCard/Transcript 而非父会话主流。转发逻辑复用 `forwardEvent` 的节流/批处理管道。

### 5.4 会话持久化

Worker 会话文件命名规则与父会话相同（pi SessionManager 管理），header 携带 `parentSession` 关联。会话列表（HistoryDrawer）**不显示** Worker 会话——通过 parentSession 字段过滤，避免用户会话列表被内部派生会话淹没。Worker transcript 通过专用 IPC 按需加载。

## 6. Worker 类型资产

首版内置五类，prompt 文本借鉴 nicobailon/pi-subagents 的对应角色（MIT），按 MultiDeck 语境改写。类型定义内嵌于 `subagentTypes.ts`（代码常量而非外置 md 文件——这些角色是产品内置行为，不是用户资源；用户自定义类型不在首版范围）。

| 类型 | 工具限制 | 默认 max_turns | 角色要点 |
| --- | --- | --- | --- |
| `scout` | 只读（read/ls/find/grep + web_search/web_fetch） | 15 | 快速代码侦察：相关文件、入口、数据流、风险；输出压缩为要点，禁止贴大段源码 |
| `worker` | 全量 | 30 | 实施任务；遇到未明确批准的决策点时说明假设或经 ask_parent 上报，不擅自扩大范围 |
| `reviewer` | 只读 | 20 | 对照任务/计划审查 diff：正确性、测试覆盖、边界条件、复杂度；按严重度分级输出 |
| `oracle` | 只读 | 10 | 不动手，只挑战假设：指出方案风险、遗漏、更简单的替代路径 |
| `general` | 全量 | 30 | 无特定角色约束的通用委派，行为接近父会话 |

工具限制的实现：装配子会话时用 `tools` allowlist + `excludeTools` denylist 双层控制，与父会话 `shellToolModifiers`/`excludedShellTools` 机制一致。只读类型同时通过系统提示词显式声明"你没有写工具"，防止模型幻觉调用。

## 7. UI 与交互设计

设计目标：**用户随时能回答三个问题——有哪些 Worker、每个 Worker 正在干什么、它最后干成了什么**。遵循 DESIGN.md token 与既有 Agent 面板视觉语言（实色卡片、caption/label 字号层级、圆角 xl）；界面文案克制，状态靠视觉样式表达。

### 7.1 会话流内联 Worker 卡片（WorkerCard）

父会话消息流中，`subagent` 工具调用不渲染为普通工具行，而是渲染为一张 Worker 卡片，位置即在消息流中的调用时点（与其他工具渲染哲学一致：过程按时间轴展开）。

**卡片结构**（紧凑态，高约 40px 单行，可展开）：

```
┌──────────────────────────────────────────────────────┐
│ ⠹ worker · 重构认证模块        ↻5/30 · 7工具 · 12.4k │  ← 运行中：spinner + 类型徽章 + description + turn/工具/token 计数
│   ⎿ 正在编辑 auth.ts…                                │  ← 当前活动（一行，截断）
├──────────────────────────────────────────────────────┤
│ ✓ scout · 调查session存储       ↻8 · 5工具 · 12.3s  ▸│  ← 完成：绿色勾 + 耗时；▸ 可展开
└──────────────────────────────────────────────────────┘
```

- **类型徽章**：worker_type 用描边/填充样式区分（只读类型 scout/reviewer/oracle 用空心描边徽章，可写类型 worker/general 用浅色填充徽章），不依赖颜色单通道——形状与填充差异是主要区分手段。
- **状态视觉**：运行中 spinner 动画 + 正文色；完成绿色 ✓；被打断/出错红色 ✗；排队中灰色时钟图标 + "排队中"标签；turn 预算耗尽中止 amber 警告图标 + "已达 turn 上限"。
- **点击卡片**（或 ▸ 展开）展开为**摘要区**：Worker 的最终回答全文（Markdown 渲染）、用量统计行（turn 数、工具调用数、token、耗时）、操作按钮行。
- **操作按钮**（按状态显隐）：`查看过程`（任何状态）、`转向`（运行中）、`停止`（运行中/排队中）、`续跑`（已结束且可 resume）。提问挂起状态的 Worker 在摘要区顶部显著展示问题文本。

**`notify_parent` 与 `ask_parent` 的呈现**：Worker 发来的通报作为卡片摘要区内的时间线条目（带细左侧边框区分于最终结果），不按时间混排进父会话消息流——它们是 Worker 的内部动态，归属 Worker 卡片。

### 7.2 Worker 过程查看（WorkerTranscriptDrawer）

点击`查看过程`打开右侧抽屉（复用 Workbench 抽屉模式，宽度约 480px，可拖拽调宽）：

- 内容为该 Worker 会话的**完整 transcript**：用户消息（任务书、steer 注入）、assistant 回复、工具调用折叠组——**复用 ToolGroup / ThinkingBlock / MarkdownRenderer 组件**，与主会话消息流同一套渲染，保证观感一致、无重复实现。
- 运行中的 Worker：抽屉内容实时更新（订阅 `agent:event` 中该 workerId 的事件流），自动滚动到底部策略与主会话一致（用户上翻则不跟随）。
- 顶部信息条：类型徽章 + description + 状态 + 用量统计；操作按钮（转向/停止/续跑）与卡片一致。
- 抽屉内提供**转向输入框**（运行中可用）：用户可直接向 Worker 发转向消息，不需要经过主 Agent 转述——这是用户纠正 Worker 方向的直达通道。用户转向与主 Agent 的 worker_steer 走同一 `worker_steer` IPC，在 transcript 中同样显示为 user 消息（标注来源：用户/主 Agent）。
- 已释放/过期的 Worker：transcript 从磁盘会话文件只读加载，操作按钮全部隐藏，顶部标注"会话已归档"。

### 7.3 后台 Worker 活动指示（WorkerFleetBar）

后台 Worker 运行时其父会话消息流可能已经被后续对话淹没，需要全局可见的活动指示：

- 位置：Agent 面板 composer 上方的浮动条（pointer-events 只作用于自身，不占用布局——参照既有浮动 pill 模式），仅在存在运行中/排队中后台 Worker 时出现。
- 内容：每个活动后台 Worker 一个紧凑条目（spinner + description 截断 + 当前活动一行），最多显示 3 个，超出折叠为"+N"；点击条目直接打开对应 WorkerTranscriptDrawer。
- 前台 Worker 不在此显示——它就在当前消息流里实时可见。
- 完成时条目短暂（3s）变为 ✓ 后消失，完成详情以 WorkerCard 为准。

### 7.4 审批归因

来自 Worker 的 ApprovalCard 在现有卡片基础上增加一行归因头：worker 类型徽章 + description（caption 字号、text-secondary），例如"来自 worker · 重构认证模块"。批准/拒绝语义与主会话一致；拒绝后该 Worker 收到 block 结果自行收尾（通常结束 turn 上报失败）。

### 7.5 主 Agent 侧的可见性引导

在父会话系统提示词追加段落（`appendSystemPrompt`），告知模型：worker 工具的用法与何时该用（侦察/审查/并行/隔离上下文）、后台与前台的选择依据、`inherit_context` 的成本、结果的收集义务（后台 Worker 完成后应阅读通知并整合结果，不得派发后遗忘）。这段提示词是行为质量的关键，措辞在实施后根据实际 bad case 迭代。

### 7.6 交互边界情况

- 用户清空/删除父会话：名下运行中 Worker 全部 abort；卡片保留在已加载的消息流快照中但状态冻结。
- 应用退出：所有 Worker abort；重开应用后 Worker 卡片按最后已知状态渲染（结果已在会话文件中的可正常展开）。
- 主 Agent 决策不派发：用户也可以在 composer 中直接要求"用 worker 做 xxx"——这是自然语言提示，主 Agent 自行决定调用，不为用户提供强制派发入口（保持单一控制面，避免 UI 复杂度）。

## 8. IPC 契约

新增通道族 `agent:worker-*`，返回结构统一 `{ success, data?, error? }`，同步维护 `ipcHandlers.ts` / `preload/index.ts` / `preload/index.d.ts` / `renderer/src/env.d.ts`：

| 通道 | 方向 | 负载 |
| --- | --- | --- |
| `agent:worker-list` | invoke | `{ sessionId }` → 该父会话名下 WorkerRecord 数组（id/type/description/status/用量/时间戳/pendingQuestion） |
| `agent:worker-transcript` | invoke | `{ workerId }` → 消息数组（与 sanitizeMessagesForDisplay 同构，供 ToolGroup 复用渲染） |
| `agent:worker-steer` | invoke | `{ workerId, message, source: 'user' }` → 用户直达转向（主 Agent 的 steer 在进程内直接调 SubagentService，不经 IPC） |
| `agent:worker-abort` | invoke | `{ workerId }` |
| `agent:worker-resume` | invoke | `{ workerId, prompt }` → 用户经 UI 触发的续跑（主要用于回答 ask_parent 挂起） |
| `agent:event` 扩展 | event | 负载新增可选 `workerId` / `workerMeta` 字段 |
| `agent:worker-changed` | event | Worker 注册表变更广播（创建/状态迁移/用量心跳 1s 节流），渲染层据此更新卡片与 FleetBar |

## 9. 实施步骤

按依赖顺序分四批，每批可独立验收：

**第一批：内核（无 UI 可测）**
1. `subagentTypes.ts` + `subagentTools.ts` + `SubagentService.ts`：派发、前台/后台、turn 预算、并发限制、通知闸门、steer/resume/abort、retention。
2. `AgentSessionService` 集成：父会话 customTools 注入、子会话接线复用、事件归因字段、销毁联动。
3. 验证：脚本层冒烟（scratch 下写一次性脚本驱动 AgentSessionService，断言派发-执行-结果链路）。lint + 双 tsc。

**第二批：IPC 与状态**
4. IPC 通道族端到端打通；`agentSessionStore` worker 状态模块。
5. 验证：lint + 双 tsc + build。

**第三批：UI**
6. WorkerCard（含摘要展开、操作按钮）+ 消息流接入。
7. WorkerTranscriptDrawer（复用 ToolGroup，实时订阅，转向输入）。
8. WorkerFleetBar + 审批归因头。
9. 验证：`pnpm dev` 桌面手动验收（见第 10 章）。

**第四批：加固**
10. retention 清扫、并发压力、turn 预算边界、父会话销毁联动的边界用例实测。
11. USER_GUIDE 更新；CHANGELOG 草稿。

## 10. 验收标准

**功能验收（`pnpm dev` 实测，逐项打勾）**

- [ ] 对主 Agent 说"用 worker 把这个函数提取到独立文件"，消息流出现 WorkerCard，实时显示进度，完成后展开可见结果全文
- [ ] 要求"并行侦察 A 和 B 两个模块"，出现两个后台 Worker，FleetBar 可见两个活动条目，完成通知被主 Agent 阅读并整合进回复
- [ ] Worker 运行中点击`查看过程`，抽屉实时滚动显示其工具调用；在抽屉输入转向消息"改用另一种方案"，Worker 在下一个 turn 边界改变行为
- [ ] 构造需要写文件的 Worker 任务且 permissionMode 为 confirm：审批卡片出现且标注 Worker 归因；拒绝后 Worker 收尾上报失败
- [ ] 派发 5 个后台 Worker：第 5 个排队，任一完成后补位
- [ ] max_turns 设为 3：Worker 收到预算警告并在第 3 轮收尾，结果标记预算耗尽
- [ ] 引导 Worker 提问（任务中故意缺失关键信息）：出现 ask_parent 挂起，卡片显示问题；经 UI 续跑作答后 Worker 完成
- [ ] 父会话删除后，其运行中 Worker 全部停止
- [ ] Worker 写文件与父会话写文件交错时无内容损坏（写锁生效），变更归属正确
- [ ] 会话列表（HistoryDrawer）中不出现 Worker 会话

**工程验收**

- [ ] `pnpm run lint` 通过；双 tsc（node + web）零错误；`pnpm run build` 成功
- [ ] diff 限定在本文档列出的新增/修改文件范围
- [ ] IPC 契约四处同步（ipcHandlers / preload / index.d.ts / env.d.ts）
- [ ] 独立 worker 审查本方案实现覆盖度（按惯例另派验收 worker）

## 11. 明确不做（首版范围外）

- 用户自定义 Worker 类型文件（`.pi/agents/*.md` 扫描）——内置五类先行，验证角色机制价值后再开放
- Worker 工作区隔离（git worktree/容器）——首版同 cwd + 写锁
- 嵌套派发（Worker 派生孙 Worker）
- cron/定时调度 Worker
- 跨父会话的 Worker 共享与移交
- 结果的结构化输出契约（XML schema 强约束）——先用自然语言结果 + 截断策略

## 12. 风险与开放问题

- **成本放大**：并行 Worker 成倍消耗 token。缓解：类型默认 turn 上限保守、oracle/scout 限制轮数、用量统计全程可见；不做硬性的费用封顶（超出首版范围，由用户通过审批模式控制）。
- **模型不会主动用**：子 Agent 工具的价值依赖主模型在合适时机调用。缓解：系统提示词引导段落 + 用户可直接用自然语言要求；实施后收集 bad case 迭代提示词。
- **上下文快照的压缩质量**：`inherit_context` 的 4000 字符压缩若丢失关键信息反而误导 Worker。首版采取保守策略：默认关闭，引导主 Agent 在任务书里写足背景。
- **通知闸门的边缘时序**：父 run settle 与 Worker 完成几乎同时发生时的投递去重依赖 gotgenes 已验证的状态机，实现时需对照其 notification.ts 逐条复刻，验收用并发压力用例覆盖。
