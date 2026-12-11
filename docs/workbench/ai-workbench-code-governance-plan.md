# AI 面板与工作台代码治理方案

> Created: 2026-12-11 19:08 (Asia/Shanghai)

## 文档状态

本文是针对当前代码结构的治理提案，目标是先处理收益高、风险可控、能够立刻降低维护成本的部分。它不要求一次性重写 Agent、Web AI 或工作台状态架构。

## 结论

当前代码有明显治理空间，但主要问题不是文件数量太多，而是几个入口文件同时承担了容器编排、业务交互、运行时生命周期和状态协调。最值得优先处理的是两处：

1. `AgentCard.tsx` 把会话流、历史会话、运行控制、审批、Worker、图片预览和 Composer 组合在一个 3151 行的组件中。
2. `WorkbenchAiSidebar.tsx` 把 Web AI 保活、休眠唤醒、附件上传、回复插入、Markdown 保存和 Canvas 导出集中在一个 1700 行的组件中。

第一轮治理只拆这两个入口内部的职责，保留原有组件入口、状态模型和运行时挂载关系。这样可以先获得较高的可读性和定位效率，同时把 Webview 保活、Agent 多实例、审批事件和持久化这些高风险链路留在原有边界内。

`agentSessionStore.ts` 和 `workbenchStore.ts` 虽然更大，但不建议作为第一批重拆目标。它们已经包含多实例隔离、全局事件分发、面板实例路由、持久化和跨工作区恢复等契约。现在直接拆成多个 store，容易把依赖关系从一个可搜索的大文件变成多个难以追踪的隐式耦合。

## 当前结构与主要问题

截至 2026-12-11，几个关键文件的规模如下：

| 文件 | 规模 | 当前承载的主要职责 |
| --- | ---: | --- |
| `components/workbench/AgentCard.tsx` | 3151 行 | Agent 会话展示、历史操作、运行控制、审批、Worker、图片和输入框组合 |
| `components/workbench/WorkbenchAiSidebar.tsx` | 1700 行 | Web AI Webview 生命周期、上传、回复桥接、保存和面板渲染 |
| `store/agentSessionStore.ts` | 3849 行 | Zustand 实例、Pi 事件归并、会话恢复、审批、Worker、全局 Dispatcher |
| `store/workbenchStore.ts` | 6823 行 | 文件树、编辑器、标签、网页面板、终端、Git、导图和回复插入 |

当前实际存在三套 AI 交互体系：

- Web AI：`WorkbenchAiSidebar`、`WebviewCard` 以及平台网页自动化。
- 本地 Agent：`AgentCard`、`components/workbench/agent/`、`agentSessionStore`、审批和 Worker。
- 任务、辩论和总结：`TaskModePanel`、`DebateModePanel`、`SummaryPanel` 和 `ModelOutputCard`。

这三套体系不应被强行合成一个“AI 通用面板”。它们的运行时、消息来源和失败方式不同。治理目标应是让边界清楚，而不是追求形式上的统一。

目前最明显的结构问题有四个：

1. `components/workbench/` 根目录混合了 Agent、Web AI、文件、编辑器、预览、浏览器、终端和导图组件，查找成本高。
2. Agent 的大部分子组件已经在 `agent/` 目录，但入口 `AgentCard` 仍在父目录；同时它被知识库 Agent 面板和自由工作台 Agent 面板共同使用，简单移动会影响多个宿主。
3. Web AI 面板的生命周期控制与工作台文件桥接逻辑混在一起，修改上传或保存功能时容易碰到 Webview 保活代码。
4. 两个巨型 store 的职责跨度大，但目前的复杂性来自真实的多实例和运行时契约，不能仅按函数数量机械拆分。

## 治理目标与边界

治理完成后，应达到以下结果：

- 入口组件负责组合和宿主适配，具体业务块由独立模块承担。
- Agent、本地 Web AI、任务模式、文件与面板组件在目录和命名上可区分。
- 现有 `AgentCard`、`WorkbenchAiSidebar`、store facade 和 Provider 仍作为稳定入口，调用方不需要同时迁移。
- Webview 的挂载树、CSS 定位和保活关系不因目录治理改变。
- Agent 的多实例隔离、中央 Dispatcher、会话归属、审批镜像和跨工作区恢复语义不改变。
- 第一轮改动可以逐个回退；每一阶段都能独立构建和验收。

第一轮明确不做以下事项：

- 不把所有 AI 面板合成一个通用 `AiPanel` 或通用消息 schema。
- 不重写 `agentSessionStore` 或 `workbenchStore` 的状态模型。
- 不改变 Webview 的 React 挂载关系、实例池、CSS 定位或休眠策略。
- 不为了目录整齐而一次性移动全部 workbench 文件。
- 不新增生产依赖，不引入新的状态管理框架或聊天运行时库。

## 推荐目标结构

第一轮只建立能够表达职责的目录边界，保留旧入口作为稳定 facade：

```text
src/renderer/src/components/
└── workbench/
    ├── AgentCard.tsx                 # 第一轮保留为稳定组合入口
    ├── WorkbenchAiSidebar.tsx        # 第一轮保留为稳定组合入口
    ├── agent/                        # Agent 具体展示与交互模块
    ├── web-ai/                       # Web AI 生命周期与工作台桥接模块
    ├── modes/                        # task / debate / summary 的模式模块
    ├── files/                        # 文件树、文件上传与文件相关桥接
    ├── editors/                      # 编辑器与源码编辑器
    ├── previews/                     # 文件、Office、HTML、媒体预览
    └── panels/                       # browser / terminal / mindmap 面板
```

这里的目录是边界方向，不要求第一天把所有文件搬完。第一轮优先新建职责明确的内部模块；只有在引用关系已经稳定、且移动不会影响运行时身份时，才移动文件路径。

建议暂时保留以下两个公共入口：

- `components/workbench/AgentCard.tsx`：供 `KbAgentPanelContent` 和 `FreeAgentPaneContent` 使用。
- `components/workbench/WorkbenchAiSidebar.tsx`：供 `KbSidebarPanelsHost` 使用，并继续承担宿主级面板组合。

之后如果需要把 `AgentCard` 物理移动到 `agent/AgentCard.tsx`，应先完成全量 import 审计，再用兼容 re-export 过渡，而不是一次性修改所有调用方。

## 分阶段实施顺序

### 阶段 0：边界清单与迁移约定

工作量约 0.5–1 天，风险低，收益是为后续拆分减少重复判断。

先记录以下内容，不改运行行为：

- `AgentCard` 的外部 props、调用方和宿主差异。
- `WorkbenchAiSidebar` 的外部 props、面板可见性和生命周期输入。
- Agent 消息、审批、Worker 和多实例 store 的数据入口。
- Web AI Webview 的挂载、休眠、唤醒、上传、保存和插入工作台链路。
- 每个子模块允许依赖的方向。

约定如下：

```text
agent/     -> agentSessionStore、Agent 类型、必要的 workbench 文件 API
web-ai/    -> WebviewCard、webAi 事件、工作台桥接 API
modes/     -> 各自模式的 store/service，不反向依赖 AgentCard
files/     -> 文件树与文件操作，不承载 Agent 会话状态
panels/    -> browser / terminal / mindmap 面板，不直接修改 Web AI 生命周期
入口组件   -> 负责宿主 props、Provider、稳定挂载和子模块组合
```

这一步不建立新的抽象层，也不要求所有模块完全遵守新目录；它只为后续改动提供检查标准。

### 阶段 1：拆分 AgentCard 的内部职责

工作量约 3–5 天，优先级最高，风险中低。目标是降低入口组件的阅读和修改成本，保持 `AgentCard` 作为稳定组合入口。

建议抽出以下模块：

| 模块 | 负责内容 | 不负责内容 |
| --- | --- | --- |
| `agent/AgentTranscript.tsx` | 消息分组、用户消息、工具组、系统事件和 Fork 分隔线渲染 | 会话切换和 store 写操作编排 |
| `agent/AgentHistoryMenu.tsx` | 历史会话列表、重命名、置顶、删除、恢复入口 | 消息流渲染和运行时事件订阅 |
| `agent/AgentRunControls.tsx` | 停止、继续、压缩、撤回、分支等运行控制 | 具体 Pi 事件归并 |
| `agent/AgentOverlayHost.tsx` | 审批、Worker 展示、图片灯箱等浮层组合 | Webview 生命周期 |
| `agent/agentRenderUtils.ts` | 消息分组、时间和时长格式化等纯函数 | React state 和副作用 |

`AgentComposer`、`ApprovalCard`、`AgentWorkerOverlays`、`ToolGroup` 等已有子组件继续复用，不为它们再包一层无意义的转发组件。拆分时只移动职责和 props，不改变消息数据结构、store action 名称或事件订阅方式。

这一阶段的实现规则：

- 子组件定义在模块级，避免父组件每次渲染都生成新的组件类型。
- 需要命令式操作时通过明确的 API 或回调传入，避免子组件重新读取另一套全局单例。
- `AgentCard` 仍负责工作区切换、实例 Provider 和宿主可见性等跨模块协调。
- `AgentCard` 在知识库侧栏和自由工作台两种宿主下都要验收，不能只验证一个入口。

### 阶段 2：拆分 WorkbenchAiSidebar 的生命周期与桥接逻辑

工作量约 3–5 天，优先级高，风险中等。目标是把 Webview 运行时调度和工作台业务桥接隔离，保留 `WorkbenchAiSidebar` 的宿主入口。

建议抽出：

| 模块 | 负责内容 |
| --- | --- |
| `web-ai/useWebAiLifecycle.ts` | Webview 保活、休眠、唤醒、就绪等待和任务串行化 |
| `web-ai/useWebAiAttachments.ts` | 文件拖拽、附件映射、上传锁、临时文件清理 |
| `web-ai/workbenchReplyBridge.ts` | 回复插入工作台、保存 Markdown、Canvas 导出等桥接动作 |
| `web-ai/webAiToast.ts` | Toast 文案截断与状态映射等纯显示逻辑 |
| `web-ai/WebAiPanelContent.tsx` | Webview、平台选择和面板内容的局部组合 |

生命周期 hook 只输出状态和动作，不直接负责工作台文件写入；桥接模块显式接收工作区路径、当前面板或文件操作 API。这样修改保存回复时不需要进入 Webview 保活代码，修改休眠策略时也不会顺手改变上传流程。

这一步不能改变以下运行时事实：

- `KbSidebarPanelsHost` 通过稳定 React 树和 CSS 定位保持 Webview 不重挂载。
- 面板切换只改变可见性或调度状态，不把 Webview 节点在多个父容器之间重新挂载。
- 上传成功以页面附件就绪为准，不以拖拽事件派发成功为准。
- Web AI 与本地 Agent 继续保持不同的消息和运行时模型。

### 阶段 3：建立目录归类和轻量兼容入口

工作量约 1–2 天，优先级中高，风险低。只有阶段 1、2 稳定后才执行。

按实际依赖逐步归类：

- Agent 具体组件归入 `agent/`，入口文件可以暂时留在原路径。
- Task、Debate、Summary 组件归入 `modes/`，不改各自提示词和运行链路。
- 浏览器、终端、导图的面板内容归入 `panels/`，优先移动没有运行时身份的纯 UI 文件。
- 文件树和预览组件最后归类，避免与正在演进的编辑器和 Webview 标签工作线发生大范围冲突。

如果需要改变 `AgentCard` 的物理路径，保留一个旧路径 re-export，等所有调用方和动态 import 都完成检查后再删除兼容入口。目录归类的价值是降低查找成本，不值得为了目录整齐承担一次性路径迁移风险。

### 阶段 4：对两个巨型 store 做内部模块化准备

工作量约 3–6 天，优先级中等，风险中高。此阶段只抽纯逻辑和适配器，不拆 store 实例，不改变 Provider 和 facade。

`agentSessionStore` 可以先按以下内部模块准备：

- `agentMessageReducer.ts`：消息分组、增量合并、终态收敛。
- `agentSessionEvents.ts`：Pi 事件到 store action 的适配。
- `agentSessionRegistry.ts`：实例注册、会话归属和全局 Dispatcher。
- `agentApprovalState.ts`：审批列表、镜像和结算辅助函数。

`workbenchStore` 只建议先抽以下低耦合部分：

- 工作区路径、虚拟标签和标签去重的纯函数。
- 面板位置与面板实例修复的纯函数。
- 持久化数据清洗与兼容迁移函数。
- 文件树索引、路径收集和重命名重连等纯函数。

这些模块必须继续由原 store facade 调用。只有当依赖图、测试和运行时边界都稳定后，才评估是否将某个领域真正拆成独立 store。当前不建议直接把文件拆成“一个 action 一个模块”，那会增加跳转成本而没有形成领域边界。

## 暂缓事项及原因

| 事项 | 暂缓原因 | 重新评估条件 |
| --- | --- | --- |
| 一次性重拆 `workbenchStore` | 同时包含文件、编辑器、标签、面板、Git 和导图，跨域写入很多 | 纯函数和持久化适配器抽出后，领域依赖可画清 |
| 一次性重拆 `agentSessionStore` | 多实例、全局 Dispatcher、审批镜像和恢复时序是隐式契约 | 事件归并和实例注册可独立验证，且有完整回归证据 |
| 改变 Webview 挂载树或做 DOM reparent | 可能造成 guest reload、白屏或保活失效 | 先完成独立的 Webview 存活 spike 和实机验证 |
| 合并 Web AI 与本地 Agent 面板 | 两者消息格式、权限模型和运行时失败路径不同 | 只有出现明确的共享产品交互需求才重新设计 |
| 全量重命名和目录搬迁 | 会产生大量 import、动态 import 和文档路径变化 | 入口 facade 与兼容 re-export 已建立 |

## 当前未提交改动的处理方式

当前工作区已经存在用户未提交的修改，包含 `WorkbenchAiSidebar.tsx`、`agent/ToolGroup.tsx`、`agentSessionStore.ts`、多个 Webview/Browser-use 文件以及正在编写的 Agent 方案文档。治理实施时应遵守以下规则：

- 不回退、覆盖、stash 或重排这些现有改动。
- 阶段 1 如果触及 `AgentCard` 或 `ToolGroup`，先重新读取当前文件并以当前工作树为基线。
- 阶段 2 如果触及 `WorkbenchAiSidebar`，先区分已有功能改动和治理抽取，避免把行为修复混入结构重构。
- 如果某个阶段无法保持清晰的 hunk 边界，就先完成不重叠的纯函数抽取，延后有冲突的组件搬迁。
- 每个阶段单独验证和提交，不能把 store 深拆、目录搬迁和行为修复合并成一个不可回退的大提交。

## 工作量与收益评估

按单人、熟悉当前代码、只计算开发和验证时间估算：

| 范围 | 工作量 | 收益 | 风险 |
| --- | ---: | --- | --- |
| 阶段 0 边界清单 | 0.5–1 天 | 统一后续拆分标准，减少误改 | 低 |
| 阶段 1 AgentCard | 3–5 天 | 显著降低 Agent UI 修改成本 | 中低 |
| 阶段 2 WorkbenchAiSidebar | 3–5 天 | 降低 Web AI 生命周期与桥接逻辑的耦合 | 中 |
| 阶段 3 目录归类 | 1–2 天 | 提高查找和新人进入效率 | 低 |
| 阶段 4 store 内部模块化 | 3–6 天 | 降低巨型 store 的阅读和单元验证成本 | 中高 |
| 第一轮完整回归 | 2–3 天 | 覆盖构建、类型、双宿主和关键运行链路 | 中 |

建议的首批范围是阶段 0–3，约 1–2 周。它能解决最明显的代码治理问题，同时不触碰最危险的状态架构。若连阶段 4 一起做，约 2–3 周；如果进一步重拆两个 store 并改变领域边界，整体会达到 3–5 周，而且收益需要在第一轮稳定后才能准确判断。

## 验收标准

### 静态验收

- `AgentCard` 和 `WorkbenchAiSidebar` 的外部导出与调用方式保持兼容。
- 新模块没有循环依赖，入口组件只做组合和宿主协调。
- 不出现绕过 Provider 直接读取错误 Agent 或 Workbench store 实例的调用。
- `rg` 全量检查旧路径、动态 `import()`、re-export 和测试引用，确认没有漏迁移。
- `pnpm run lint`、两侧 TypeScript 检查和 `pnpm run build` 通过。

### Agent 实机验收

需要覆盖知识库侧栏和自由工作台两个宿主，并至少验证：

- 新建、恢复、重命名、删除、置顶和分支会话。
- 流式消息、工具组、思考过程、长任务运行态和停止操作。
- 审批出现、处理、取消以及双 Agent 实例之间的隔离。
- Worker 展示、图片灯箱、附件 chip 和 Composer 输入。
- 跨工作区恢复不会被同步 effect 清空消息。

### Web AI 实机验收

- Webview 挂载后登录态和页面状态保持不变。
- 面板切换、隐藏、休眠和唤醒不会触发不必要的 guest 重挂载。
- 文件拖拽、上传锁、附件就绪判断和临时文件清理正常。
- 回复插入工作台、保存 Markdown 和 Canvas 导出正常。
- 至少覆盖两个 Web AI 面板实例，以及当前已有的 browser-use 相关接入路径。

阶段 1 和阶段 2 完成后各做一次独立审查：一名审查者只看职责边界、依赖和方案符合性，另一名验收者在桌面运行态执行 Agent 与 Webview 链路。审查不应只依赖“代码能编译”这一结论。

## 推荐执行决策

建议先批准阶段 0–3，暂不批准阶段 4 的 store 深拆。实际执行顺序为：

1. 先建立边界清单和当前改动避让清单。
2. 拆 `AgentCard` 内部职责，保留原入口。
3. 拆 `WorkbenchAiSidebar` 生命周期和工作台桥接，保持稳定挂载树。
4. 对已经稳定的模块做目录归类和兼容 re-export。
5. 完成双宿主实机回归后，再根据真实依赖图决定是否进行 store 内部模块化。

这条路线的第一阶段投入约 1–2 周，能够直接改善“AI 面板和工作台组件难找、难改、改一处容易碰到另一条链路”的问题；高风险部分有明确的暂停点，不会因为追求完整治理而把当前稳定的运行时契约一起重写。
