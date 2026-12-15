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

pi 内核本身不提供子 Agent 能力，但 `createAgentSession` 是进程内 API、`SessionManager`/`AgentSession` 暴露了装配子会话所需的全部接缝（steer、sendCustomMessage、自定义工具、会话文件管理），生态中已有成熟实践。本文档的选型与协议设计主要借鉴 `@gotgenes/pi-subagents`（26.0.2，进程内最小核心，约 994 个测试，核心层零 UI 耦合）与 `pi-subagents`（nicobailon，0.90.0）的角色资产，调研样本在 `scratch/subagent-research/`。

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
3. MultiDeck 的差异化约束（多会话并存按 ownerId 隔离、PermissionEngine 审批、文件与 Git 仓库写锁、文件变更追踪、React UI）决定了集成层必须自研，而自研集成层与自研内核的接口比适配第三方内核更干净。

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
│                     │                │  │     / list_models         │
└─────────────────────┘                │  └ SubagentService           │
                                       │     ├ WorkerRecord 注册表    │
                                       │     ├ ConcurrencyLimiter    │
                                       │     ├ 子会话装配工厂         │
                                       │     ├ 通知闸门               │
                                       │     └ 事件桥接 → wireSession │
                                       └──────────────────────────────┘
```

**核心原则：Worker 子会话与父会话共享同一套基础设施**。子会话由 `AgentSessionService.wireSession` 同款逻辑接线（或共享其内部函数），从而自动获得：PermissionEngine 审批、文件与 Git 仓库写锁、文件变更基线捕获与 Diff Review、事件转发 IPC。子 Agent 不另建安全链路，这是相比任何外部方案的根本优势。

**例外：Worker 会话不进入 `activeSessions` 的空闲淘汰池**。`evictIdleSessions` 对非 busy 非 pinned 会话按 MAX_IDLE_ACTIVE_SESSIONS=4 淘汰并直接 dispose——Worker 完成后处于 idle 等待 resume，会成为首选淘汰对象，注册表承诺的 retention 窗口将形同虚设。Worker 会话的生命周期由 SubagentService 的 retention sweep 独占管理：接线入池时即标记淘汰豁免；dispose 路径直接调 `session.dispose()` 后注销注册表——经实现期核对，pi 的 `dispose()` 本身不发送 `session_shutdown` 事件（该事件仅 reload 路径发出），且现有压缩等扩展均不监听 shutdown 事件，"先 emit shutdown 再 dispose"没有实际接收方，故不做无谓的事件补发。

**实施时的对照翻译对象**（gotgenes 源码，位于 `scratch/subagent-research/gotgenes/src/`）：`lifecycle/subagent.ts`、`lifecycle/subagent-manager.ts`、`lifecycle/subagent-session.ts`、`lifecycle/turn-limits.ts`、`lifecycle/concurrency-limiter.ts`、`lifecycle/usage.ts`、`observation/notification.ts`、`observation/record-observer.ts` 八件。裁剪掉 workspace provider/widget/pi-host 集成后，实际需翻译的等价物约 1500–2000 行——工作量量级是"有引述的翻译"而非"参考思路"，其中通知闸门、turn 预算、usage 口径是测试烧出来的隐契约，必须逐文件对照而非凭本文档转述。

### 3.1 新增模块

| 文件 | 职责 |
| --- | --- |
| `src/main/services/SubagentService.ts` | 内核：Worker 注册表、派发、turn 循环驱动、并发限制、通知闸门、steer/resume、retention 清理、provider 错误检测与 lifetime 用量累计 |
| `src/main/services/subagentTypes.ts` | Worker 类型定义（内置 scout/worker/reviewer/oracle/general 的 prompt 文本与工具限制） |
| `src/main/services/subagentTools.ts` | 注入父会话的 `subagent` / `worker_result` / `worker_steer` / `list_models` 工具定义，注入子会话的 `ask_parent` / `notify_parent` 工具定义 |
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

第一条用户消息 = 主 Agent 在 `subagent` 工具调用中写的任务书（`prompt` 参数）。**首版不提供 `inherit_context`**：上下文快照的"压缩为要点"没有现成实现路径（pi 压缩逻辑不暴露、gotgenes 的做法是无压缩整段拼接），而纯截断会系统性丢失关键信息。主 Agent 有义务在任务书里写足背景——这一义务写进系统提示词引导段落（见 7.5）。

### 4.3 父会话侧工具（下行 + 查询）

向父会话注册三个自定义工具（并入现有 `customTools` 数组）：

**`subagent`** — 派发 Worker：

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `worker_type` | string | 是 | `scout` / `worker` / `reviewer` / `oracle` / `general`，未知类型回退 `general` 并在结果中注明 |
| `prompt` | string | 是 | 任务书，作为 Worker 第一条用户消息 |
| `description` | string | 否 | 任务短标题，UI 展示用。参数提示语引导模型用 2-8 个汉字概括（如"审查认证模块"）；内核硬截断至 12 字兜底；缺省取任务书前 12 字。命名无唯一性要求，程序引用一律走 worker ID |
| `model` | string | 否 | 模型覆盖，须为完整模型 ID（ worker 是程序内委派，不做面向人输入的模糊匹配），缺省继承父会话模型；类型级默认值可在 `subagentTypes.ts` 配置 |
| `max_turns` | number | 否 | turn 硬上限，0 为不限；缺省按类型（scout 15 / oracle 10 / worker 30 / reviewer 20 / general 30） |
| `run_in_background` | boolean | 否 | 缺省 false（前台） |
| `resume` | string | 否 | 填 worker_id 时进入续跑模式：携带新 prompt 继续该 Worker 的既有会话 |

**`worker_result`** — 查询后台 Worker 状态/结果，参数 `worker_id`；返回状态、结果全文（前台结果已在工具返回中给出，此工具主要服务后台 Worker）。

**`worker_steer`** — 向运行中的 Worker 注入转向消息，参数 `worker_id` + `message`。

**`list_models`** — 查询可派发模型的完整 ID（`provider/model-id` 形式），供 `subagent` 的 `model` 参数选型。只列已启用且已配置凭证的 chat 模型（与 Worker 继承的可用域一致）。因供应商多、模型可能上百个，输出采用分层披露：无参返回当前模型（即 Worker 缺省继承项）+ 活跃供应商兄弟模型（截断 30 行）+ 收藏/最近使用 + 其余供应商计数；`provider` 参数展开单个供应商；`search` 参数按关键词子串检索（top 20）。无全量 dump 形态。

**命名机制**：worker 有两层标识——程序 ID（`wk-` 前缀随机分配， steer/result/resume 的引用句柄）与显示名（description 参数，主 Agent 派发时现场撰写，纯 UI 元数据）。显示名采用中文短标题：工具参数提示语引导"2-8 个汉字"（中文动宾结构 8 字内可完整表达，优于英文 3-5 词实践），内核硬截断 12 字兜底（卡片单行布局中不挤压统计信息的宽度上限）。

**防递归**：Worker 子会话的 `excludeTools` 中加入上述四个父侧工具名，Worker 默认不能再派生孙 Worker。首版不提供嵌套开关。

**权限登记（契约级要求）**：`permissionPolicy.ts` 未登记工具的默认 effect 是 `unknown`（最高危档），args 不含读语义键时在 interactive 模式下一律 ask——若不登记，`auto` 模式下每一次派发、通报、提问都会弹审批卡。`subagent` / `worker_result` / `worker_steer` / `list_models` / `notify_parent` / `ask_parent` 六个工具必须在 `BUILTIN_TOOL_EFFECTS`（或等价登记点）注册：`worker_result`、`list_models` 为 `read`（`paths: none`）；`notify_parent`/`ask_parent` 为 `read` 类（无本地副作用，仅跨会话消息）；`subagent`/`worker_steer` 登记为专用 `control` 类 effect（本身无本地副作用，Worker 产生的实际文件/命令副作用由 Worker 会话自己的工具调用独立审批承担）。登记描述文案需向用户说清"派发子代理执行任务"。

### 4.4 Worker 侧工具（上行）

Worker 子会话额外安装两个自定义工具：

**`notify_parent`** — 单向通报。Worker 发现重要情况（前提错误、范围膨胀、方向变更）时调用，消息（上限 2000 字符，超出截断并告知）经通知闸门注入父会话，Worker 继续工作不等回复。提示词明确告知：只用于改变主 Agent 决策的实质性发现，不用于例行进度。

**`ask_parent`** — 提问挂起。Worker 缺少只有父会话/用户才知道的信息时调用：记录问题并**立即结束自己的 turn**。结果载体（WorkerCard / 完成通知）展示问题文本及"可 resume 续跑"提示。父 Agent（或用户经父 Agent 转述）通过 `subagent` 工具的 `resume: <worker_id>` + 新 `prompt` 参数续跑同一 Worker 会话，上下文完整保留。resume 有拒绝语义：仍在运行、会话已释放、超过 retention 窗口时返回明确原因。

### 4.5 派发流程

1. 父模型调用 `subagent` → 类型解析、配置合并（调用参数 > 类型默认 > 全局默认）。
2. `SubagentService.spawn` 创建 WorkerRecord（id = `wk-` + 8 位随机字符，状态 `queued`/`running`），注册进注册表。
3. 子会话装配：`createAgentSession` 进程内创建，复用父会话的 `modelRuntime`（凭证/供应商鉴权继承）、`settingsManager`；`cwd` 继承父会话 cwd（首版不做 workspace 隔离）；Worker 会话文件落在同一 `sessionsDir`，身份关联经自定义条目写入（不写 pi header 的 `parentSession`——该字段是 fork 血统，见 5.4）。
4. 子会话按 `wireSession` 同款逻辑接线：PermissionEngine 审批、写锁、文件变更捕获、事件转发——**事件负载携带 `workerId` 与 `parentSessionId` 供 UI 归因**。
5. turn 循环驱动：任务 prompt 经 `session.prompt()` 喂入。`TurnBudgetTracker` 按 gotgenes `turn-limits.ts` 的三层语义逐轮计数（必须对照源码实现，不可凭本文转述）：① 预算预警只在 warnAt 边界**一次性**发出（剩余 N 轮时一条，不是每轮重复——重复警告挤占 Worker 上下文且稀释注意力），经 `sendCustomMessage`（`triggerTurn: false`，纯上下文注入不触发新 turn）；② 警告只在**调用过工具的 turn** 之后发出——纯文本 turn 之后警告永远不会被模型读到；③ **没有工具调用的收尾 turn 是自然终结的最终答案，不予打断**——Worker 恰好在第 max_turns 轮直接作答、未调工具时 run 正常完成；只有调用了工具的 ceiling turn 才触发硬停（abort），turn_start 越界的（steer 强续导致的）在开始即停。被预算打断的结果标记 `aborted (turn limit reached)`。
6. 收集模式：
   - **前台**：`subagent` 工具调用 await 至 Worker 完成，最终 assistant 文本作为工具结果返回父模型；渲染层显示为运行中 WorkerCard。对父模型而言如同调用一个慢工具。注意 pi 内核默认 `toolExecution: "parallel"`——同一 assistant 消息内的多个工具调用并行执行，主模型一条消息写多个前台 subagent 调用是合法且高概率行为，因此前台派发也要计数并发（见 4.8）。（实现期取舍：未采用工具 `onUpdate` 回调 500ms 节流推送进度的方案——前台 worker 运行中卡片经 worker-changed 心跳（1s 节流）+ `toolCallId` 关联实时刷新，进度粒度与用户可见性与 onUpdate 路径等价，且复用统一事件通道，不引入第二条进度管线。）
   - **后台**：工具调用立即返回 `worker_id` 与启动确认。前后台共用统一调度器：配额或全局执行槽位已满时进入 `queued`，完成一个补位一个；排队状态在 WorkerCard/通知中可见。

### 4.6 结果与通知通道（上行汇总）

| 通道 | 方向 | 机制 |
| --- | --- | --- |
| 任务书 | 父→子 | 第一条 user message（含可选上下文快照） |
| `worker_steer` | 父→子 | `session.steer()`——pi 原生机制：注入子会话 steering 队列，在当前工具执行完的 turn 边界作为 user message 生效，不打断进行中的工具调用；会话未就绪时缓冲，就绪后 flush。注意：AgentSessionService 对父会话有自己的中断式 steer 相位逻辑（影子队列），Worker 会话不引入该逻辑，直接用内核 steering，因为 Worker 的 steer 来自程序而非用户键盘输入 |
| 最终答案 | 子→父 | turn 循环结束时最后一条 assistant 文本。前台：工具结果返回。后台：进入通知闸门 |
| `notify_parent` | 子→父 | `<worker-update>` XML 注入父会话对话（custom message），附"可用 worker_steer 转向"提示 |
| `ask_parent` | 子→父 | 记录问题 + 结束 turn，结果载体渲染问题与 resume 提示 |
| 完成通知 | 子→父 | 后台 Worker 完成时格式化为 `<worker-notification>` XML（worker_id、状态、结果预览、token/工具用量、会话文件路径），经通知闸门注入父会话对话 |

**通知闸门**（复刻 gotgenes `observation/notification.ts` 的关键设计，实现时逐行对照）：

- **投递方式**：通知以 `deliverAs: "followUp", triggerTurn: true` 的 custom message 注入父会话——`triggerTurn: false` 时只落盘不触发 run，"完成通知被主 Agent 阅读并整合"永远不会发生，这是二值命门。代价是 N 个后台 Worker 完成 ≈ 父会话至少 N 次增量 LLM run，成本核算见第 12 章。
- **时机闸门**：父 run 进行中暂存不投递（`agent_start`/`agent_settled` 控制闸门），待 settle 后 flush——半途注入会打断父的推理流。flush 时**重读**每个 Worker 的最新状态（排队期间可能已 resume/steer，不能投递过期快照）。
- **去重规则**：同一 Worker 的完成通知可被其后续 resume 取代（新事实覆盖旧事实）；`notify_parent` 的 update 是两两不同的独立事实，互不取代；已确定被载体捎带的结果（前台收集、resume 调用方自取）不再发通知。父会话 shutdown 前需先 dispose 通知管理器，防止向已销毁会话投递 unrecallable followUp。
- **压缩防线**：`sendCustomMessage` 的 `triggerTurn:true` 分支直进 `_startRun`，无压缩守卫，而 `agent_settled` 恰好也是手动压缩 flush 的触发点——通知点燃的 run 可能与压缩真并发。flush 前必须复查父会话 `isCompacting`（及手动压缩排队标志），压缩中则通知重新入闸门，`compaction_end` 后再 flush——与 `pumpCompactionPromptQueue` 同构的时序防线。
- 闸门按**父会话**维度维护队列，多父会话并存时互不干扰。

**结果截断**：通知中的结果预览上限 2000 字符，超出标注"用 worker_result 获取完整输出"；worker_result 返回全文但硬上限 20KB（超出尾部截断并注明）——50KB 会撑爆父会话上下文，违背本功能隔离上下文的初衷。

### 4.7 retention 与清理

Worker 会话文件是磁盘资源，注册表是内存结构：

- 注册表条目随父会话**销毁/删除**清空（Worker 会话文件按 5.4 级联规则处理）。注意"切换查看"不等于销毁——多实例并存下用户切换查看会话绝不 abort 或注销其 Worker。
- 子会话释放窗口：结果被收集后 10 分钟内可 resume；未被收集的保留 12 小时安全上限；携带未回答问题的 Worker 不适用短窗口（问题未被回答前必须可 resume）。
- 定时清扫（每 5 分钟）：过期条目直接 `dispose` 子会话后注销（pi 的 dispose 不发 session_shutdown，亦无扩展监听该事件，无需事件补发，理由同第 2 章）。
- 父会话销毁/应用退出：其名下运行中的 Worker 全部 abort 并 dispose。

### 4.8 并发与数量限制

- **全局执行槽位 14（前后台合计）**：config 键仍为 `agent_worker_max_concurrent`，夹紧 1–16。旧版本该键只控制后台上限，首次升级按旧值 +2 迁移，之后按“总槽位”新语义解释。这个数字只做事件循环背压：槽位满时任务排队，不拒绝派发；所有 Worker 都是主进程内的完整 pi 会话，与 webview/IPC 共享线程，不能真正无上限。
- **单会话前台配额 4**：前台调用等待结果，但排队不会自锁——已运行的前台 Worker 会继续执行并在结束后释放槽位。超过 4 个的前台派发进入 `queued`，排队时间不计入 Worker 的 turn 预算。
- **单会话后台配额按读写分类**：只读型（scout/reviewer/oracle）最多 6 个——不取写锁，瓶颈只是模型响应；写入型（worker/general）最多 2 个——配额与文件写入调度独立。前台 4 + 后台 6 + 后台 2 = 12 < 全局 14，任何单会话都最多占 12 个执行位，始终给其他会话留 2 个。
- **统一调度，前台优先**：前台、后台进入同一个调度器；有空位时先补前台，前台队列存在时不启动新后台，后台只填剩余槽位。补位扫描会跳过"自身会话配额已满"的条目，避免队首阻塞后面本可启动的任务。派发结果如实返回 `running` 或 `queued` 状态。
- **不设全局排队拒绝**：并发满只排队，队列不因等待数量拒绝；准入拒绝只来自单会话配额（由调度器表达为排队）和单 run 派生上限 32。这样不会出现"后台明明没满、却因为全局计数拒绝第 4 个前台 Worker"的跨会话误伤。
- **生命周期清理**：排队中的 Worker 可被用户停止；父 turn 中止时，前台排队项立即退出队列，不留下未来补位的僵尸任务；父会话销毁或应用退出时清空该会话的全部排队项。
- **配额写入工具描述**：`subagent` 工具 description 注入当前生效的前台/后台配额数字（来源即调度器限额，不维护第二份文案），并用 `promptGuidelines` 告知模型"所有模式超出自动排队，可自由派发独立任务"，从源头减少因不知配额而盲目分批。
- 单个父会话 run 内累计派生上限 32，防止失控循环派发。
- 排队期间若带上下文快照（未来版本），快照在 spawn 时而非开槽时捕获，排队期间父会话推进不污染快照。

## 5. 与既有链路的集成

### 5.1 权限审批

Worker 子会话经 `wireSession` 同款接线后，`beforeToolCall` 自动走 `PermissionEngine.checkOrRequestApproval`。需要解决的归因问题：

- **审批路由改造（先于 UI 的契约改造）**：现状审批按 `sessionId` 路由、渲染层按 `currentSessionId` 过滤——Worker 的 `beforeToolCall` 用的是 Worker 自己的 pi 会话 id，不等于任何侧边栏的 currentSessionId，若不改路由，审批入库了但没有任何面板渲染，Worker 在 `checkOrRequestApproval` 里永久悬挂（顺带把自己钉成 busy 永不淘汰）。改造：worker 审批事件必须携带 `parentSessionId` + `workerId` + workerMeta（类型/description），渲染层将其归入**父会话实例**的审批队列呈现。
- 审批卡片 UI 上明确"此审批来自 Worker xxx"（见 7.4），避免用户分不清是主 Agent 还是 Worker 在请求危险操作。
- Worker 的 permissionMode 继承派发时父会话的模式（快照，不随父会话后续切换变化），与既有"会话创建即固化配置快照"语义一致。
- `auto` 模式下 Worker 审批链路与父会话完全一致，无特殊路径。

### 5.2 文件变更追踪与 Diff Review

父会话与 Worker 共享 `AgentWriteCoordinator`。通过审批后，工具在执行时一次性获取相关文件和 Git 仓库的写锁，调用结束后释放。不同文件可并行修改。同一文件的等待者在获得锁后重新核对版本，若文件已变化，需重新读取后再写入。等待超过 60 秒或会话取消时，请求退出队列并返回错误。

文件变更捕获按会话隔离：Worker 的变更归属 Worker 的 turn 聚合，ChangedFilesCard 在 Worker 视图内展示；父会话的 ChangedFilesCard 不包含 Worker 的变更，但在 Worker 完成通知中附带变更文件计数摘要。

PowerShell 和 Bash 的可识别输出路径参与文件锁调度。无法静态确定写入范围的脚本可以并行运行。若两个会话对相同或嵌套目录的扫描窗口重叠，系统放弃将扫描差异归入任何一方的撤销记录。已明确捕获的文件写入仍单独记录。脚本可能绕开文件锁，分派时仍应让各 Worker 使用不同输出路径。

### 5.3 事件转发

`agent:event` 负载扩展：`workerId`、worker 自己的 pi 会话 id（`workerSessionId`，与顶层 `sessionId` 区分——worker 事件的顶层 sessionId 仍为父会话 id，保证现有路由不 break）、`workerMeta: { type, description, parentSessionId }`。渲染层据此把事件流路由到对应 WorkerCard/Transcript 而非父会话主流。转发逻辑复用 `forwardEvent` 的节流/批处理管道；用量类心跳事件按 1s 节流（worker-changed 广播同），避免多 Worker 并行时的事件风暴冲击渲染层。

### 5.4 会话持久化

Worker 会话文件落在同一 `sessionsDir`。**不写 pi header 的 `parentSession` 字段**——该字段已被 fork 血统占用（`listSessions` 把 header.parentSession 解析为 fork，`isFork` 会话在 HistoryDrawer 是合法可见的"复制对话"产物）：Worker 写它再按它过滤，两条路必死一条（不过滤则 Worker 以 fork 身份淹没列表；过滤则用户的 fork 会话被连带隐藏）。Worker 身份改由 `sessionManager.appendCustomEntry` 写入自定义条目（type `worker_origin`，data 含 `workerId`/`parentSessionId`/`workerType`/`description`——复用 fork 的 `FORK_ORIGIN_CUSTOM_TYPE` 同款先例），HistoryDrawer 按此自定义标记过滤而非按 parentSession。

- **父会话删除级联**：`deleteSession` 会 rm 父会话文件——运行中的 Worker abort 之外，其名下所有 Worker 的会话文件一并删除，避免孤儿文件永久占盘。retention sweep 只清扫内存注册表，磁盘文件无独立 GC，生命周期跟随父会话。
- **跨重启语义**：注册表是内存结构，重启即空。**首版不做跨重启 workerId↔会话文件映射持久化**：重开应用后消息流中已渲染的 WorkerCard 按冻结态展示（结果文本已内嵌在工具结果里的可正常展开），`查看过程`不可用（按钮隐藏），不承诺过程回放。唯一跨重启存活的元数据通道是工具结果 `details`（随父会话 transcript 持久化、压缩不回溯改写）：`subagent`/`worker_result` 的结果 details 嵌入 `workerId` 与 `model`（装配解析的实际模型），冻结卡片合成 record 时经 `details.model` 恢复模型与统计展示。嵌入字段包括 status/toolUses/tokensTotal/durationMs 与后补的 model、turns/maxTurns（轮次预算）：其中 toolUses/tokensTotal/durationMs 从首版 details 结构起就存在，这三个统计段对存量会话同样可恢复；model 与轮次字段只覆盖嵌入之后派发的 Worker，缺失时对应段安静省略（明确接受，不做磁盘扫描补偿）。
- resume 拒绝语义中的"会话已释放"是**终态**（与 gotgenes 对齐）：dispose 后即使磁盘文件仍在也不重新水合，释放时保留 outputFile 指针仅供只读查看。

## 6. Worker 类型资产

首版内置五类，prompt 文本借鉴 nicobailon/pi-subagents 的对应角色（MIT），按 MultiDeck 语境改写。类型定义内嵌于 `subagentTypes.ts`（代码常量而非外置 md 文件——这些角色是产品内置行为，不是用户资源；用户自定义类型不在首版范围）。

| 类型 | 工具限制 | 默认 max_turns | 角色要点 |
| --- | --- | --- | --- |
| `scout` | 只读工具 + shell（写操作受 PermissionEngine 拦截） | 15 | 快速代码侦察：相关文件、入口、数据流、风险；输出压缩为要点，禁止贴大段源码 |
| `worker` | 全量 | 30 | 实施任务；遇到未明确批准的决策点时说明假设或经 ask_parent 上报，不擅自扩大范围 |
| `reviewer` | 只读 | 20 | 对照任务/计划审查 diff：正确性、测试覆盖、边界条件、复杂度；按严重度分级输出 |
| `oracle` | 只读 | 10 | 不动手，只挑战假设：指出方案风险、遗漏、更简单的替代路径 |
| `general` | 全量 | 30 | 无特定角色约束的通用委派，行为接近父会话 |

工具限制的实现：装配子会话时用 `tools` allowlist + `excludeTools` denylist 双层控制。注意这与父会话现状的 `+powershell` 修饰器形态**不是一回事**：严格 allowlist 语义下只有显式列出的工具存在，漏列即静默缺失（`customTools` 同样被 `tools` 过滤——`ask_parent`/`notify_parent` 必须显式列入），且 allowlist 形态下 MCP 工具默认仍注册（空名单才禁用 MCP，MultiDeck 首版不启用 MCP，但装配代码要处理这个语义）。各类型完整 allowlist：

| 类型 | 完整 allowlist |
| --- | --- |
| `scout` | read, ls, find, grep, shell(平台) , web_search, web_fetch, notify_parent, ask_parent |
| `worker` | 全量编码工具 + web/image 工具 + notify_parent, ask_parent |
| `reviewer` | read, ls, find, grep, web_search, web_fetch, notify_parent, ask_parent |
| `oracle` | read, ls, find, grep, web_search, web_fetch, notify_parent, ask_parent |
| `general` | 同 worker |

**shell 权限决策**：scout 给 shell（跑 rg 极大提速侦察，写操作由 PermissionEngine 只读判定拦截/审批）；reviewer/oracle 不给（它们的职责不要求执行，缩小攻击面）。只读类型同时在系统提示词显式声明"你没有写工具"，防止模型幻觉调用。shell 指平台shell工具（Windows 为 powershell），经与父会话相同的 `shellCustomTool` 工厂构造。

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
- **模型展示**：Worker 实际使用的模型 id（覆盖或继承父会话的解析结果）显示在统计串最前段（`claude-haiku-4-5 · ↻5/30 · …`），tooltip 给完整 `provider/model-id`；模型信息在装配期写入 `WorkerRecord.model`——排队中尚未装配时缺省不显示，resume 复用同一会话模型不变。并入统计串而非独立标签是布局契约：与统计共享 shrink/truncate 收缩语义，窄面板下截断先吃掉统计尾段，不侵占 description 的宽度预算。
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

首版采用**降级实现**：Agent 面板 composer 区域的单行活动指示（spinner + "N 个后台 Worker 运行中"计数 + 当前活动摘要），点击展开简单列表、点击列表项打开对应 WorkerTranscriptDrawer。仅在存在运行中/排队中后台 Worker 时出现；前台 Worker 不在此显示（它就在当前消息流里实时可见）。多条目折叠、完成动画等打磨层推迟到 bad case 驱动再加。

### 7.4 审批归因

来自 Worker 的 ApprovalCard 在现有卡片基础上增加一行归因头：worker 类型徽章 + description（caption 字号、text-secondary），例如"来自 worker · 重构认证模块"。批准/拒绝语义与主会话一致；拒绝后该 Worker 收到 block 结果自行收尾（通常结束 turn 上报失败）。

### 7.5 主 Agent 侧的可见性引导

在父会话系统提示词追加段落（`appendSystemPrompt`），告知模型：worker 工具的用法与何时该用（侦察/审查/并行/隔离上下文）、后台与前台的选择依据、**任务书必须写足背景**（Worker 看不到父会话对话，首版无 inherit_context）、结果的收集义务（后台 Worker 完成后应阅读通知并整合结果，不得派发后遗忘）。这段提示词是行为质量的关键，措辞在实施后根据实际 bad case 迭代。

### 7.6 交互边界情况

- 用户清空/删除父会话：名下运行中 Worker 全部 abort；卡片保留在已加载的消息流快照中但状态冻结。
- 应用退出：所有 Worker abort；重开应用后 WorkerCard 按冻结态渲染（工具结果中已内嵌的结果文本可展开），`查看过程`不可用（首版不做跨重启映射持久化，见 5.4）。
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
- [ ] 同一消息派发 4 个前台 Worker：4 个全部运行并各自返回结果；派发 6 个前台 Worker：前 4 个运行、后 2 个排队，任一完成后自动补位
- [ ] 单会话后台只读 Worker 跑到 6 个、写入 Worker 跑到 2 个后继续派发：超额者排队，无并发报错
- [ ] 全局 14 个执行位占满后继续派发前台与后台：两者都进入 queued；前台先补位，后台在无前台等待时填剩余槽位
- [ ] 前台 Worker 排队时点击停止：父工具调用立即收到“从未开始执行”，队列补位不受影响
- [ ] max_turns 设为 3：Worker 收到预算警告并在第 3 轮收尾，结果标记预算耗尽
- [ ] 引导 Worker 提问（任务中故意缺失关键信息）：出现 ask_parent 挂起，卡片显示问题；经 UI 续跑作答后 Worker 完成
- [ ] 父会话删除后，其运行中 Worker 全部停止
- [ ] Worker 写文件与父会话写文件交错时无内容损坏（写锁生效），变更归属正确
- [ ] 会话列表（HistoryDrawer）中不出现 Worker 会话；同一面板中用户手工 fork 的会话仍正常显示（fork/worker 区分回归）
- [ ] permissionMode 为 auto 时对主 Agent 说"用 worker 做 xxx"，全程无审批卡弹出（五个自定义工具权限登记生效）
- [ ] 主 Agent 通过 worker_steer 工具向运行中 Worker 发转向（非用户 UI 通道），Worker 下一 turn 边界改变行为；Worker 通过 notify_parent 发出的通报出现在父会话并被主 Agent 响应
- [ ] 两个侧边栏实例（或两个父会话）各自派发 Worker：注册表隔离、审批归因不串台，只读/写入配额分别生效
- [ ] 单会话连派 10 个只读 Worker：前 6 个直接 running，超出者显示 queued；任一完成自动补位，全程无配额报错
- [ ] 构造超长输出的 Worker 任务触发自动压缩：结果完整可用、compactionCount 计入用量统计；provider 报错时 Worker 结果标记 error 而非假成功
- [ ] 验收项 1/2 另以确定性路径复测（scratch 脚本直接驱动派发，自然语言驱动作为主验收之外的补充，避免模型行为不确定性阻塞验收）

**工程验收**

- [ ] `pnpm run lint` 通过；双 tsc（node + web）零错误；`pnpm run build` 成功
- [ ] diff 限定在本文档列出的新增/修改文件范围
- [ ] IPC 契约四处同步（ipcHandlers / preload / index.d.ts / env.d.ts）
- [ ] 独立 worker 审查本方案实现覆盖度（按惯例另派验收 worker）

## 11. 明确不做（首版范围外）

- 用户自定义 Worker 类型文件（`.pi/agents/*.md` 扫描）——内置五类先行，验证角色机制价值后再开放
- `inherit_context` 上下文快照继承——无可靠压缩实现路径，主 Agent 在任务书中写背景替代
- 跨重启 workerId↔会话文件映射持久化与过程回放——重启后 WorkerCard 冻结态只读
- Worker 工作区隔离（git worktree/容器）——共享工作目录，按文件或仓库协调写入
- 嵌套派发（Worker 派生孙 Worker）
- cron/定时调度 Worker
- 跨父会话的 Worker 共享与移交
- 结果的结构化输出契约（XML schema 强约束）——先用自然语言结果 + 截断策略

## 12. 风险与开放问题

- **成本放大**：并行 Worker 成倍消耗 token，且**每个后台 Worker 完成都会经通知点燃一次父会话增量 run**（`triggerTurn: true` 是通知被阅读的前提）——N 个后台 Worker ≈ 父会话至少 N 次增量 LLM 调用。缓解：类型默认 turn 上限保守、oracle/scout 限制轮数、用量统计全程可见；不做硬性的费用封顶（超出首版范围，由用户通过审批模式控制）。
- **模型不会主动用**：子 Agent 工具的价值依赖主模型在合适时机调用。缓解：系统提示词引导段落 + 用户可直接用自然语言要求；实施后收集 bad case 迭代提示词。
- **通知闸门的边缘时序**：父 run settle 与 Worker 完成几乎同时发生时的投递去重依赖 gotgenes 已验证的状态机，实现时对照其 notification.ts 逐条复刻，验收用并发压力用例覆盖；与压缩启动的竞态防线见 4.6。
- **compaction 对 Worker 的影响**：Worker 写文件/跑 shell 输出体量大，30 轮内触发自动压缩是现实场景；压缩摘要会稀释任务书细节。用量统计采用 lifetime 累计口径（逐轮累加 input/output/cacheWrite，cacheRead 不累计——它是每轮重读累计前缀的瞬时值，求和会 N 倍虚增），compactionCount 进通知与 UI；结果收集必须做 provider-error 检测（pi 不对 provider 失败抛异常，run 会以"安静的成功空结果"结束——订阅 message_end 事件实时记录失败，不能事后扫 session.messages，overflow 恢复会把证据抹掉）。
- **主进程事件循环预算**：Worker 全部跑在 Electron 主进程，与 webview 管理、IPC 等其他职责共享 event loop。密集 shell + 流式事件的 CPU 峰值无隔离预算，首版接受此风险（全异步链路、全局 14 个执行槽位提供天然节流），如出现桌面卡顿 bad case 再评估 worker 线程/进程隔离。
