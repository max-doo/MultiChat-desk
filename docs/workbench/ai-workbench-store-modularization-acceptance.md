# 阶段四：AI 与工作台 Store 内部模块化验收标准

> Created: 2026-12-11 19:56 (Asia/Shanghai)

## 文档目的

本文规定阶段四完成后的验收方式。阶段四指在不改变外部使用方式的前提下，对以下两个巨型 store 做内部模块化：

- `src/renderer/src/store/agentSessionStore.ts`
- `src/renderer/src/store/workbenchStore.ts`

本阶段允许抽出纯函数、事件适配器、实例注册、审批状态和持久化清洗模块，但必须继续由原有 store facade、Provider 和实例工厂对外提供能力。

验收目标不是证明“拆出的文件可以编译”，而是证明拆分前后的公开行为、事件时序、实例隔离、持久化结果和运行时副作用保持等价。由于 Agent 和工作台都包含异步事件及跨实例状态，最终结论必须同时具备静态证据、差分回放证据和真实桌面运行证据。

## 适用边界

阶段四通过验收的前提是以下内容没有被同时改造：

| 边界 | 阶段四要求 |
| --- | --- |
| Agent store 工厂 | `createAgentSessionStore()` 的输入、返回值和生命周期保持兼容 |
| Agent 实例路由 | `getAgentSessionStore('ai')`、`getAgentSessionStore('ai2')` 的行为保持兼容 |
| Agent Provider | `AgentSessionStoreProvider`、`useAgentSessionStore`、`useAgentSessionApi` 的调用方式保持兼容 |
| Workbench facade | `useWorkbenchStore`、`getWorkbenchPaneStore`、`getOrCreateFilePaneStore` 的行为保持兼容 |
| 持久化结构 | 不引入未声明的配置键、字段重命名或迁移行为 |
| IPC | 不修改现有 IPC 通道、参数和调用时序 |
| Webview | 不改变 Webview 的挂载树、保活、休眠和唤醒关系 |

如果实施过程中同时改变了 store 对外 API、持久化格式、IPC 契约、Provider 层级或 Webview 运行时，应暂停本验收，重新拆分任务范围。

## 验收原则

### 以原有 facade 为比较对象

调用方继续通过原有 facade 使用 store。验收不能通过修改调用方来适配拆分结果，否则无法判断回归来自模块拆分还是调用方迁移。

### 先比较中间状态，再比较最终状态

异步事件中的错误通常会在最终状态被后续事件掩盖。验收必须记录每个关键事件后的规范化状态，至少包括消息顺序、工具状态、审批归属、运行态、当前 pane、active tab 和副作用调用。

### 对随机值做规范化，对业务差异零容忍

比较时可以排除随机 session ID、时间戳、临时文件路径等非业务字段，但不得忽略以下差异：

- 消息或工具调用顺序变化。
- `isRunning`、`isCompacting`、`isQueued` 等运行态变化。
- session、pane、workspace 的归属变化。
- 审批请求漏显示、错实例显示或重复结算。
- IPC、持久化和事件广播次数变化。
- 旧配置无法恢复或恢复结果不同。

### 每次抽取都必须可回退

阶段四应拆成至少三批：纯函数抽取、事件和 registry 适配、原文件重复实现清理。每批都要通过针对性回放；最后再运行完整验收。不能等所有模块拆完后才第一次验证。

## 验收前必须准备的材料

验收开始前，先在 `scratch/phase4-acceptance/` 生成以下过程材料。该目录属于本地验收区，不提交到仓库。

### 行为基线

在拆分前的代码上运行一遍场景，生成：

- 场景编号和操作序列。
- 每个操作后的公开 store 快照。
- 派生 selector 的结果。
- IPC、持久化和全局事件副作用记录。
- Promise 的完成、失败、取消结果。
- 错误日志和异常类型。

基线必须对应当前工作树，而不是旧提交或开发者记忆。当前工作区存在未提交修改时，先记录相关文件和基线来源，避免把用户已有行为误判为阶段四引入的问题。

### 规范化规则

为快照和日志提供统一规范化函数：

- 删除随机 ID、时间戳和临时绝对路径。
- 将 Windows 路径分隔符和大小写按项目现有比较规则归一化。
- 对对象键排序，但保留数组顺序。
- 对错误只保留类型、稳定错误码和必要的首行信息。
- 对 IPC 记录保留通道名、关键参数和调用顺序。
- 对持久化 JSON 保留业务字段，不允许通过“全量忽略字段”掩盖变化。

规范化函数本身要用固定样例验证，避免比较工具把真实回归过滤掉。

### 副作用记录器

差分回放至少需要记录：

- IPC 调用次数、顺序、通道和关键参数。
- 配置写入次数、写入内容的规范化快照和完成时机。
- Agent 全局 mutation 广播次数及接收实例。
- store 注册、注销、dispose 和重新创建。
- 未处理 Promise rejection、异常和超时。

不能只记录最终 JSON，因为重复 listener、重复写盘和错误实例消费可能在最终状态中暂时不可见。

## 一、静态结构验收

### 对外导出不变

逐项比较拆分前后的导出表：

- 类型导出名称。
- store 工厂和实例获取函数。
- Provider 和 hook。
- 静态 `getState`、`setState`、`subscribe` 等命令式入口。
- 业务 action 名称和参数类型。
- 被其他模块直接引用的类型。

公开导出减少、参数变宽、返回类型变成可选或增加隐式 `undefined`，都要视为阻断问题，除非另有明确迁移方案。

### 依赖方向正确

应检查以下约束：

- `agentMessageReducer`、路径工具和数据清洗模块不依赖 React、Electron 或 Webview。
- `agentSessionEvents` 可以调用明确的 store action，但不能创建第二套 store。
- `agentSessionRegistry` 负责实例注册和归属，不把实例状态复制到另一个全局单例。
- `workbenchStore` 的纯函数模块不能反向依赖 UI 组件。
- 新模块不能通过静态 import 绕过 Context，直接读写错误的 pane store。
- 不出现模块循环依赖、同一事件重复注册或同一副作用保留两份实现。

使用 `rg` 检查静态 import、动态 `import()`、re-export 和测试引用；对动态注册的事件、listener 和 IPC 通道建立带计数的清单，不能只做去重后的文本比较。

### 原文件职责收敛

拆分完成后，原 store 文件可以保留 facade 和装配逻辑，但不应继续保留已经抽出的第二份实现。应确认：

- 每个消息归并规则只有一个实现。
- 每个 session ownership 规则只有一个实现。
- 每个 pane 路由和 dispose 规则只有一个实现。
- 每个持久化清洗函数只有一个权威来源。
- 原文件没有通过旧 helper 和新 helper 双重执行同一 action。

## 二、Agent store 验收矩阵

### 消息与事件归并

使用固定事件 fixture 回放以下场景，并比较每个事件后的规范化状态：

| 编号 | 事件序列或场景 | 必须满足的结果 |
| --- | --- | --- |
| A01 | `message_start → message_update → message_end` | assistant 内容完整，更新不会重复追加 |
| A02 | `tool_execution_start → update → end` | tool call、进度和 result 按 ID 正确对应 |
| A03 | `message_end` 先于 tool start | 不得提前判定消息完成 |
| A04 | user 消息插入 | 后续 assistant 不得回写到上一轮 |
| A05 | `agent_start → agent_end` | running 状态必然收敛 |
| A06 | `auto_retry_start → auto_retry_end` | 重试期间不显示假成功，最终错误能够透出 |
| A07 | compaction 开始、结束和中断 | `isCompacting`、消息和上下文快照正确恢复 |
| A08 | resume 运行中会话 | 未结束的 Agent 和工具仍显示运行中 |
| A09 | abort、rewind、fork | 消息、文件变更和运行态按原语义收敛 |
| A10 | 空内容、同步错误和流式错误 | 不产生假成功，也不静默吞错 |

特别检查消息整体 merge 是否抹掉本地 orphan tool-call，`turn_end` 是否越过未完成工具，以及 resume 是否把运行中的工具错误标成 completed。

### 会话操作

至少完整回放：

- 新建、恢复、跨工作区恢复。
- 重命名、置顶、取消置顶和删除。
- Fork、rewind、停止运行中的会话。
- 排队消息、撤回排队消息和 steer。
- 审批出现、批准、拒绝、取消和超时。
- Worker 创建、完成、失败和跨会话过滤。
- 切换模型、思考强度、供应商和配置。

每个场景既要检查 UI 所需状态，也要检查 IPC 是否只调用一次、错误是否能返回到正确实例。

### 多实例隔离

同时创建 `ai` 和 `ai2` 两个 Agent store，验证：

- A 实例的消息、输入框、附件、审批和 Worker 不会出现在 B 实例。
- 全局 session 列表变化可以被两个实例看到。
- session 删除、重命名和审批解决等 mutation 广播只应用一次。
- 一个实例 dispose 后，另一个实例仍能接收事件。
- 重新创建同一实例 ID 得到的是有效实例，而不是已销毁对象。
- session ownership 不会因为恢复、切换或 dispose 被改绑到错误实例。
- 隐藏面板仍能保持正确归属，显示后不会回放旧实例状态。

至少执行一次“一个实例正在 dispose，另一个实例同时接收全局事件”的并发场景。

## 三、Workbench store 验收矩阵

### 纯函数与数据清洗

为抽出的纯函数准备正常、空值、非法值、旧字段和重复操作用例：

- 虚拟标签路径识别。
- 新标签、网页标签和真实文件标签切换。
- 重复标签去重和 fallback 标签选择。
- 文件夹重命名后的路径重连。
- Windows 路径大小写和分隔符差异。
- 无效面板类型、孤儿面板和面板位置修复。
- 工作区为空、配置缺字段、配置含未知字段和配置损坏。
- 文件树扁平化、路径收集和索引构建。

纯函数必须检查幂等性：

```text
normalize(normalize(input)) === normalize(input)
repair(repair(state)) === repair(state)
dedupe(dedupe(tabs)) === dedupe(tabs)
```

### Pane 实例隔离

同时运行 legacy workbench store、两个 free workbench file pane，以及至少一个 Agent、browser 或 terminal pane，验证：

- 一个 pane 打开文件不会改变另一个 pane 的 active file。
- 关闭一个 pane 不会销毁其他 pane 的 store。
- `disposeFilePaneStore(id)` 只影响指定 ID。
- Context 中的 hook 访问当前 pane。
- 命令式调用不会误写 legacy store。
- 文件树、标签、面板和编辑状态不会跨 pane 串联。
- 销毁后重新创建同一 pane ID，不会复用被污染的状态。

重点审查 `useWorkbenchStore.getState()` 这类静态调用。若移动后的命令式代码服务于自由工作台，它必须使用当前 pane 的 API，不能静默写入 legacy 实例。

### 持久化与重启恢复

执行完整链路：

1. 创建工作区和 pane。
2. 打开文件、网页标签、Agent 面板和终端面板。
3. 修改 active tab、面板位置和相关设置。
4. 等待防抖写入完成。
5. 读取真实配置文件并保存规范化快照。
6. 关闭并重新启动应用。
7. 比较恢复后的 store 与写盘前快照。

必须验证：

- 未知字段没有被无意删除。
- 旧配置仍可读取。
- 只切换 active tab 会按既有语义写盘。
- 关闭 pane 只清理对应记录。
- 配置不会重复写入。
- 防抖回调没有使用过期闭包。
- 写入中断不会留下无法解析的 JSON。

如果阶段四没有修改持久化格式，旧配置加载后的业务结果必须等价，不能把新的迁移行为当成正常差异。

## 四、差分回放验收

这是阶段四的核心验收。使用同一组场景分别驱动：

- 拆分前的 store 实现。
- 拆分后的原有 facade。

每一步记录以下数据：

```text
step
action / event
normalized public state
derived selector results
side-effect trace
error / promise result
```

比较范围包括：

- 每一步的公开状态。
- 每一步的派生 selector。
- IPC、持久化和全局事件副作用。
- 事件处理顺序。
- Promise 的成功、失败和取消结果。
- 实例注册表和 session ownership。

允许的差异必须在回放配置中显式列出，例如随机 ID 或时间戳。任何未解释的状态、调用次数、调用顺序或错误差异都应阻断验收。

差分回放不要求把两套生产实现永久保留，可以使用临时 harness、fixture 或构建前快照完成。过程文件统一放在 `scratch/phase4-acceptance/`，不提交到仓库。

## 五、并发与异常验收

至少模拟以下情况：

- 两个 Agent 实例同时收到同一个全局事件。
- 一个实例正在 dispose，另一个实例同时处理 mutation broadcast。
- 同一 session 同时收到 `agent_end` 和 `auto_retry_end`。
- 同一个 pane 同时触发 active tab 写入和关闭。
- 文件重命名期间同时发生 watcher 刷新。
- 持久化写入尚未完成时再次触发写入。
- 事件处理函数抛错后，后续事件仍可继续消费。
- listener 意外重复注册时能够被测试直接发现。

每个场景都要记录 listener 数量、写入次数、最终状态和异常。出现重复 IPC、重复持久化、未处理 Promise rejection、永久 running、状态泄漏或 dispose 后仍有回调，均为阻断问题。

## 六、真实桌面验收

静态和差分回放通过后，再执行：

```text
pnpm run lint
npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false
npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false
pnpm run build
pnpm run dev
```

桌面验收至少分为两次独立检查：

1. 静态审查：检查模块边界、依赖方向、导出兼容性、实例注册、持久化和重复副作用。
2. 运行态验收：在知识库侧栏、自由工作台、双 Agent 实例和真实 Webview 场景中执行操作链路。

Agent 侧至少验证新建、恢复、流式消息、工具执行、审批、Worker、停止、回退、分支、跨工作区恢复和双实例隔离。

Workbench 侧至少验证文件树、编辑器、标签、网页标签、面板创建和关闭、pane 销毁重建、配置写盘和应用重启恢复。

验收前必须整页 reload；不能只根据 HMR 后的页面状态下结论。HMR 可能保留旧模块状态，掩盖实例注册、listener 清理和 Provider 重新挂载问题。

## 七、验收产物

验收结束时应在 `scratch/phase4-acceptance/` 保留：

- `baseline-manifest.json`：拆分前代码基线和场景版本。
- `scenario-matrix.md`：场景清单、执行结果和失败记录。
- `agent-event-replay.jsonl`：Agent 事件回放及每一步快照。
- `workbench-state-replay.jsonl`：Workbench action 回放及每一步快照。
- `diff-report.md`：拆分前后差异、允许差异和未解释差异。
- `runtime-report.md`：桌面实机验证结果、实例信息和失败截图或日志路径。
- `static-check-report.md`：导出、依赖、注册表和副作用检查结果。

过程文件只放 `scratch/`，最终结论应在 `diff-report.md` 和 `runtime-report.md` 中能够复核。不要把临时探针、真实用户数据、Cookie、模型输出或凭据写入报告。

## 八、通过与阻断门槛

以下条件全部满足后，阶段四才算通过：

- 原有 facade 的公开 API 没有未经声明的变化。
- 差分回放没有未解释的状态或副作用差异。
- Agent 消息、工具、审批和 running 状态事件全部正确收敛。
- `ai`、`ai2` 和 free pane 之间没有状态串扰。
- 持久化数据经过写入、重启和恢复后业务语义一致。
- 没有重复 listener、重复 IPC、未处理异常或 store 泄漏。
- lint、双侧 TypeScript 检查和 build 全部通过。
- 真实 Electron 场景完成双宿主验收。
- 静态审查和运行态验收都没有阻断问题。
- 所有已知差异都记录了原因、影响和后续处理方式。

出现以下任一情况，不得以“只改了内部文件”作为放行理由：

- 页面能打开，但消息、审批、Worker 或工具运行态与基线不同。
- 单实例正常，双实例或 pane 并行时出现串扰。
- 最终状态看似正确，但 IPC、持久化或广播次数发生变化。
- 只在刷新、HMR、重启或隐藏面板重新显示后出现问题。
- 旧配置可以解析，但恢复后的工作区、标签或面板归属错误。
- 仅 `pnpm run build` 通过，未完成双侧类型检查和桌面验收。

## 九、验收结论模板

最终报告应明确写出：

```text
阶段四结论：通过 / 有条件通过 / 不通过

基线版本：
拆分范围：
执行场景数：
差分回放结果：
Agent 多实例结果：
Workbench pane 隔离结果：
持久化恢复结果：
并发与异常结果：
静态检查结果：
桌面运行结果：

未解决问题：
允许的已知差异：
阻断问题：
复核人：
复核日期：
```

只有“通过”或已经明确记录风险、范围和后续责任人的“有条件通过”可以进入下一阶段。存在未解释的行为差异、数据恢复问题、实例串扰或运行态泄漏时，结论必须是不通过。
