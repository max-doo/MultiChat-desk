# 知识库侧边栏「主/副双栏 + 面板实例」模型开发方案

> Created: 2026-12-07 13:42 (Asia/Shanghai)

## 背景与目标

知识库侧边栏现行模型是「2 槽位 × 5 类型」矩阵（`docs/workbench/kb-sidebar-slots-redesign-impl-plan.md`，2026-12-01 落地）。实际使用中暴露了三个结构性问题：

1. **路由冲突**：双槽占满时 Agent 内发起的「在侧边栏 AI 中提问」会把发起者自己的槽位切走——`focusSlotType` 满员时只能替换槽位类型，发起上下文原地消失。
2. **终端生命周期粗暴**：双槽模式下关闭槽位即卸载 React 树，`FreeTerminalPaneContent` 的「卸载即 kill PTY」静默杀死 dev server 等长驻进程，无任何确认；而整体收起侧边栏时进程又静默存活、完全不可见，用户无法感知服务器状态。
3. **可见性缺失**：面板没有独立身份，「有哪些面板开着」在数据层不存在，无法展示与切换。

目标方案（原型 `docs/prototypes/kb-panel-inventory-prototype.html` 经三轮迭代已获用户确认）：**面板实例是一等对象；主侧边栏保持单面板类型切换的既有逻辑；副侧边栏是多面板容器，由垂直 dock 图标切换；AI/Agent 可多实例，浏览器/终端/导图单例**。

## 核心概念模型

```
右侧区域
 ├─ 主侧边栏（primary，宽 ~360px，单面板焦点区）
 │    └─ 统一 chrome：[类型徽章▼（含缓存/活动标记）] [分栏] [关闭]
 │    └─ 当前面板 ×1 + 按类型保活缓存（既有 usedTypes 语义的延续）
 └─ 副侧边栏（secondary，宽 ~380px，多面板容器）
      ├─ 内容区：active 面板 ×1
      └─ 垂直 dock（36px）：全部副栏面板图标 + [+] + [收起]
```

**面板实例**：`{ id, kind, location, createdAt, lastActiveAt }`，状态按实例 id 挂载。保活架构经 spike 实证定为**单容器 CSS 排序**（详见实施分解首节）：全部面板实例的 React 树永久挂载在同一个稳定容器内、节点创建后永不移动永不卸载（销毁除外）；「换位/收编/切换」纯靠 CSS 定位类与显隐，不涉及任何 DOM 或 React 结构变更。这同时规避了 React 跨容器重挂载与 Electron webview reparent 重建两个层面的陷阱。

- `kind: 'ai'`：**网页 AI 会话实例**，可多开；平台不是实例身份，面板内下拉可随时就地切换（还原槽位时代语义），`webviewInstanceId` 以 `kb-panel-{panelId}-{platform}` 键空间按平台分槽保活——切走的平台 webview 休眠保活、切回温备恢复；dock 图标用当前平台官方图标。
- `kind: 'agent'`：**会话实例**，可多开（并行 Agent 会话）；instanceKey 由实例 id 派生。
- `kind: 'browser' | 'terminal' | 'mindmap'`：**单例**，全局至多一个实例，内部已有多标签/多文档复用能力。
- 实例同一时刻只存在于一个位置（主栏或副栏）；位置迁移是移动而非复制。

**两个动词的语义分离**：

- **收起**（副栏 chevron / 分栏按钮 / 标题栏总开关）：视觉隐藏，实例全部保活，一键恢复。永远不确认。
- **关闭**（面板 × / dock 右键「关闭面板」）：销毁实例。终端有存活子进程时弹确认框，列出进程名+命令行；空闲直接关闭。

**dock 独立存活**：副栏折叠后，只要清单非空，dock 缩为 36px 窄条独立存活——活动点（终端进程、Agent 生成中）持续可见；清单为空则整条消失。整体收起（标题栏按钮）隐藏一切。折叠态下 dock 底部 chevron 变为开合切换。

## 交互规则

### 路由（替代 focusSlotType）

**实例位置 × 路由落点矩阵**（解决「原位激活」与「零打扰」的冲突——「原位」让位于「可见」）：

| 实例位置 | 路由落点 |
| --- | --- |
| 副栏激活中 | flash 聚焦 |
| 副栏非激活 / 副栏折叠（dock-only） | 激活之并**展开副栏** |
| 主栏当前 | flash 聚焦 |
| 主栏缓存（切走不可见） | **AI/Agent 路由**：将该实例**迁移到副栏并激活**（收编语义反向复用）——零打扰、可见性、身份唯一三者同时成立；**导图/浏览器等显式唤起路由**：切回主栏当前，这是有意的打扰，内容归属主栏时用户主动唤起必须可见 |
| 不存在 | 副栏创建并激活（AI/Agent 路由）或副栏创建单例（导图/浏览器） |

「Agent 内问 AI 主栏零打扰」的承诺只对 **AI/Agent 路由**成立；导图/浏览器路由天然是用户主动唤起内容，可见性优先。

| 触发 | 落点 |
| --- | --- |
| Agent 内「在侧边栏 AI 中提问」 | 副栏新建/激活 AI 实例（默认平台，可记忆上次），**主栏零打扰** |
| 划词问 AI / 插入回复 / 拖文件上传 | 同上：副栏 AI 实例 |
| 生成思维导图 | 单例导图：按上方矩阵 |
| 外链内开 | 单例浏览器：同上规则 |
| 主栏徽章切换类型 | 见下方主栏 chrome 一节 |

不再有"满员替换"概念——副栏容量是标签式的，不存在顶掉谁的问题。原槽位模型的规则 4（替换槽位 1）连同 `focusSlotType` 一起删除。

### dock 交互

- 点击图标：激活该面板（副栏折叠态下点击 = 展开副栏并激活）。
- 右键图标：上下文菜单——「移至主侧边栏」（副栏 ⇄ 主栏当前面板**交换**，双向保活无空态；主栏为空则直接移入）/「关闭面板」。
- 活动点：终端有存活子进程、Agent 生成中显示绿点（Agent 生成中加呼吸动画）；数据来自第五节的活动性探测。
- `[+]` 紧跟图标流（不沉底），弹出新建菜单：平铺单清单不分组——AI 单条目「网页 AI」标注可多开（平台选择在面板内下拉完成）、Agent 新会话、三个单例。单例已开时不禁用：点选 = 把既有实例移入/激活到副栏（`movePanelToSecondary`），禁用态会把合法路径变成死操作。

### 主栏 chrome

- 类型徽章菜单沿用现 redesign 的切换逻辑与保活语义；菜单项附加状态标记：`已缓存`（保活可恢复）/ 活动绿点（后台运行中）。**AI 行收敛为单条目「网页 AI」**（缓存/活动标记挂在该类型的保活实例上），平台粒度归属面板内下拉——徽章菜单不再承担平台选择。
- **AI/单例的全局查重与收编（裁决结论；原型中 `createPanel` 硬编码 chatgpt、AI 无副栏查重、cache 覆盖无防护三处交互作废，以本节为准）**：
  - 主栏切到 AI：缓存命中 → 恢复；未命中 → **全局查重**，AI 实例在副栏则**收编升入主栏**（AI 与单例同一套位置迁移语义），都不存在则按默认平台新建。平台切换发生在面板内，多开面板出现同平台是可接受的用户选择（对照价值极低但不禁止），不再做同平台查重。
  - 单例类型同理：副栏存在则收编，不存在则新建。
  - **孤儿防护**：写入 `cache['ai']`（或任何 cache 键）前若已有旧条目，旧实例**降级为副栏标签**（对齐交换的降级语义）；交换/收编/切换任何路径都不得产生无引用实例——`disposePanel` 启动时全量校验「每个实例必在 primary.current/cache/secondary.order 三者之一中可达」。
- 分栏按钮（view_column_2）：切换副栏开合；副栏关闭即折叠（保活），非销毁。副栏清单为空时点击 = 直接弹出 `[+]` 新建菜单（不做死操作）。
- 关闭 ×：销毁当前主栏面板（终端同样走进程确认）；主栏回到空态（类型 picker 引导）。单槽关闭=整体收起的旧逻辑删除——整体收起只由标题栏按钮承担。
- 交换不强制展开副栏：副栏折叠态下执行「移至主栏」，被降级实例进 dock（副栏保持折叠），尊重用户的折叠意图。
- Agent 生成中的面板关闭/销毁前弹确认（非终端类面板唯一的挽留点：会话虽持久化可恢复，但生成流中断是用户可感知损失）；AI 面板 webview 休眠/销毁中断流式输出为既定取舍，不确认。

## 状态模型与迁移

### store 形状（workbenchStore）

```
kbPanels: Record<panelId, { kind, platform?, agentSessionKey?, createdAt, lastActiveAt }>
kbPrimary: { current: panelId | null, cache: Partial<Record<kind, panelId>> }
kbSecondary: { order: panelId[], activeId: panelId | null, open: boolean }
// 面板内容状态切片：panelBrowser[panelId] / panelTerminal[panelId] / panelAiRuntime[panelId]（草稿等易失态；platform 权威在 kbPanels）
```

持久化：`workbench_sidebarSlots`（槽位模型）→ 新键 `workbench_kbPanels`（**全局键，不按工作区隔离**——与现行槽位配置全局持久化一致；per-workspace 隔离是潜在后续需求，本期不做）。迁移规则：slot1 的类型与状态 → 主栏 current；slot2 的类型与状态 → 副栏首个面板；slot1 的 ai modelId 映射为对应平台 AI 实例；local-agent 遗留值 → agent 实例。旧键读取后冻结（保留兼容降级，不再写入）。`sidebarOpen`/`rightPaneWidth` 语义与键不变。

**迁移去重**：旧模型允许同类型双开（双导图/双浏览器/双终端皆合法旧状态），与新模型不变量冲突——单例类型取 slot1 状态、slot2 实例丢弃（状态损失在迁移日志中记录，属一次性取舍）；同平台双 AI 在新模型下合法（平台非实例身份），无需去重。验收矩阵补「双导图」用例。

**Agent 会话连续性迁移**：现行 Agent instanceKey 刻意绑定 `'ai'/'ai2'` 老键，主进程 `agent_pane_prefs.{ownerId}.*`（currentSession/modelId/permissionMode）与 pin 记录全按 ownerId 持久化。迁移规则：slot1 的 agent 实例继承 instanceKey `'ai'`，slot2 继承 `'ai2'`——进行中的会话、pin 状态、模型与权限记忆完整连续；仅新建实例使用 `kb-panel-{panelId}` 键。验收补「迁移后旧 Agent 会话可继续对话」用例。

**休眠快照链断裂声明**：webviewInstanceId 从 `workbench-sidebar-{model}` 换绑 `kb-panel-{id}-{platform}` 后，旧休眠快照成为死数据（一次性损失，下次启动后自然重建），迁移时清理旧快照键避免累积。

### 删除的设计

`setSlotType` 槽位类型变异 API（类型切换入口本身重写为实例切换语义，保留在主栏徽章）、`KbSidebarSlot` 的 usedTypes per-slot 保活矩阵、`focusSlotType` 全部路由、`closeSidebarSlot`/`addSidebarSlot`、槽位内 splitter 与 `sidebarRatio`（宽度体系见实施分解末节）、`setWindowDualAiMinWidth` 的双槽语义改绑「副栏展开」。

## 面板实现路径

- **网页 AI**：`WorkbenchAiSidebar` 按实例化改造。剥离槽位概念；webviewInstanceId 改为 `kb-panel-{panelId}-{platform}` 按平台分槽；**平台在面板内下拉就地切换**（实例 id 与位置不变），已访问平台集合内每平台一张 WebviewCard 共存保活、非当前平台休眠；wcId/休眠快照/ref 注册全部按 modelId 粒度键控。
- **Agent**：`AgentCard + AgentSessionStoreProvider` 独立实例化，instanceKey=`kb-panel-{panelId}`。会话列表持久化按 instanceKey 归位，多会话并行互不干扰。
- **浏览器**：复用 free web 栈（`FreeWebTabView`/`FreeWebTabStrip`/`useWebTabLRU`），paneId 键空间用 panelId。注册进 governor（见下节）。
- **终端**：复用 `FreeTerminalPaneContent` + 槽位式 host 适配（host 键空间 panelId）。新增：spawn 后 sessionId 回写标签状态；关闭路径接进程确认。
- **思维导图**：复用 `WorkbenchMindmapPanel`，`mindmapSaveHandler` 的可见性感知逻辑简化为「实例可见才接管」（单例后无双开竞态）。

## 内存与资源治理（重点章节）

多开模型的核心风险是资源随实例数线性增长且只进不出。治理原则：**复用既有 governor 治理体系，实例销毁路径统一收口，保活不等于无代价常驻**。

### webview 配额：接入 webviewResourceGovernor（结构性改造，非键空间换绑）

现状事实（审查核实）：**kb 侧 webview 整体游离在 governor 预算之外**——AI 侧边栏 WebviewCard 经 `sidebarRefs` 自管从不注册 `webviewRefs`；浏览器标签虽经 `registerWebTab` 登记，但 `collectGovernorUnits` 用 `fw.panes` 反查过滤，kb 面板不在 freeWorkbenchStore.panes 中被静默丢弃。「接入」需要的结构性改造：

- `collectGovernorUnits` 新增 kb 单位源：从 workbenchStore 实例清单读取（不反查 `fw.panes`），每个 AI/浏览器实例以 panelId 键空间登记（`kb-panel-{id}` / `kb-panel-{id}::{tabId}`），与 free 面板共用同一配额——内存压力不来自某个模式，来自全部活跃渲染进程。
- kb AI 实例的 WebviewCard suspend/resume 句柄注册进统一 ref 通道（现状没有任何注册表）。
- 豁免判定需要的可见性输入（主栏 current + 副栏 active+展开豁免；缓存/非激活/折叠不豁免）**经参数注入而非反向 import workbenchStore**（避免循环依赖），governor 保持 store 中立。
- 恢复入场裁决沿用 `planRestoreAdmission`/`admitAutoResume`，键空间换绑 panelId。
- 非豁免面板被休眠后，用户切回走既有温备恢复（快照+点击唤醒），亚秒级代价远低于常驻内存。

### 实例销毁的统一收口：disposePanel

新增 `disposePanel(panelId)` 收口函数，所有销毁路径（面板 ×、dock 右键关闭、确认框「终止并关闭」）必须经它，按类型执行：

| 类型 | 清理动作 |
| --- | --- |
| terminal | 全部标签 PTY kill（现有 kill 语义）→ xterm dispose → governor/IPC 监听摘除 → store 切片删除 |
| ai / browser | webview 元素摘除（src 置空后移除 DOM，触发渲染进程回收）→ governor 登记注销（含 `dropGovernorHibernatedMark`）→ LRU 登记注销 → store 切片删除 |
| agent | 调用 `disposeAgentSessionStore`（unpin 当前会话 + 清理 sessionOwnership + 摘 mutation 监听）；会话本身按既有 rewind/fork 语义保留可恢复，不占渲染资源。注意该函数现注释「旧侧边栏实例常驻不销毁，不得在侧边栏卸载路径调用」——按实例 dispose 是新能力，需验收主进程 `MAX_IDLE_ACTIVE_SESSIONS` 淘汰语义在多实例下的表现 → store 切片删除 |
| mindmap | saveHandler 解注 → store 切片删除 |

统一收口的原因是现有代码里清理逻辑分散在组件 unmount effect 中——实例模型下 unmount 时机不再等于销毁时机（portal 池内组件甚至永不 unmount），**销毁必须是显式动作而非 React 生命周期的副产品**。组件 unmount 兜底清理保留（防御窗口销毁/热重载场景），但正常路径以 disposePanel 为准。disposePanel 不含「工作区切换清理」路径——侧边栏配置全局持久化，与工作区切换无联动。

### 后台运行成本上限

- **xterm**：输出缓冲为显式配置 scrollback 5000 行；隐藏终端的 data 事件继续写入 xterm 缓冲（保活语义要求可回读），成本有界。
- **PTY 孤儿**：现有 owner webContents destroyed 回收与退出统一清理不变；多实例不放大该面（终端单例）。
- **IPC 监听**：terminal:data/exit 监听按 sessionId  keyed 注册、disposePanel 时显式移除；禁止在渲染层用全局累加式订阅。
- **Agent**：多会话的核心成本在主进程上下文缓存而非渲染层；渲染层按实例挂载组件树，隐藏实例无定时器类自驱动开销（现有 AgentCard 无轮询，事件驱动）。
- **zustand 快照写入**：面板内容切片按 panelId 键控，选择器精确订阅单键，避免全表替换引起的整树重渲。

### 内存回归验收

- CDP 驱动脚本（scratch 下，不提交）：连续 20 轮「开 AI 实例 → 关闭」循环后 `performance.memory.usedJSHeapSize` 增量 < 15MB（webview 进程回收有延迟，容忍抖动）；`taskmgr` 视角渲染进程数在关闭后回落至基线 ±1。
- 打开 3 个 AI 实例 + 浏览器 + 终端的满载状态下切后台 10 分钟：governor 应将非豁免 webview 收敛到软上限内，内存压力事件后无持续增长。

## 终端关闭确认与活动性探测

主进程 `TerminalService` 扩展：

- `terminal:getProcessTree`（新 IPC）：按会话 shell pid 枚举子孙进程。Windows 走 PowerShell CIM `Get-CimInstance Win32_Process` **单次查询全表**（~300ms），JS 侧在内存中为全部会话建树——多会话也只付一次成本；POSIX 用 `ps -eo pid,ppid,comm,args` 解析。返回 `[{ pid, name, commandLine }]`，深度不限（pnpm → node → vite 链常超 4 层），数量上限 20 条展示。
- **关闭决策永远以实时查询为准**：`hasChildren` 只是展示用快速位（dock 活动点），**不参与关闭决策**——轮询间隙内新启进程被判空闲即静默杀死，是本方案要解决的头号痛点的低频复活。空闲 shell 的实时查询返回空数组，交互上同样直通不打扰。
- 渲染层：spawn 成功后 sessionId 回写 `FreeTerminalTab`（持久化快照里的陈旧 id 在查询失败时按「已死」处理，天然兼容重启）。
- 确认对话框列出进程树（名称 + 截断命令行 + PID），按钮 `[终止并关闭] [取消]`。覆盖入口：面板 × / dock 右键关闭 / **关闭任意终端标签（含非最后标签与 Ctrl+W）**——dev server 完全可能放在非活跃标签里被关掉，标签级静默 kill 必须一起堵住（代价是与 free 模式行为分叉，声明为有意取舍；空闲标签查询为空直通，体验不变）。撤销 kbTerminalSlotStore 注释中「确认收益低」的旧决策。
- 活动点数据源：`terminal:getProcessTree` 低频轮询（15s，仅终端面板实例存在时，**全部会话合并为单次全表查询**）+ onExit 事件即时清除。成本 = 每 15s 一次 PowerShell 冷启动，知情接受；后续若有更轻的 ETW/WMI 事件源可替换，不影响接口。

端口探测徽标（dev server 监听端口显示在 dock 图标 tooltip）列为**二期可选项**，不进本期范围。

## 实施分解

**开工前置 spike——已完成，结论：`GUEST_REBORN`**（2026-12-07，`scratch/webview-reparent-spike/`）：Electron 42 中 `<webview>` 跨容器 reparent 后 guest 进程重建——dom-ready 二次触发、JS 堆内存态/输入值/滚动位置全部丢失。**portal 实例池方案就此否决**，保活架构确定为**单容器 CSS 排序**：主/副内容区合并为同一 DOM 容器，面板实例节点创建后永不移动、永不卸载（销毁除外），「主栏⇄副栏换位/收编/激活切换」全部通过 CSS 定位类（order/绝对定位分区 + 显隐）实现——纯样式操作，天然无重挂载。布局要点：容器为跨主副两栏的统一弹性区，按「主栏当前/主栏缓存/副栏激活/副栏非激活」四种位置态计算每个实例的定位类；副栏折叠（dock-only）时副栏定位区宽度归零但节点保留（display 切换为 visibility/width 0 而非 unmount）；dock 独立存活即容器在零宽状态下仍渲染 dock 条。

按依赖顺序分六批，每批可独立验证：

1. **store 重构与迁移 + disposePanel 骨架**：kbPanels/kbPrimary/kbSecondary 形状、内容切片键控迁移、`workbench_kbPanels` 持久化与旧键迁移逻辑（含去重/Agent 键继承/快照链清理）、删除槽位 API；disposePanel 骨架（类型分发 + store 切片删除，中间批次先以 unmount 兜底为临时销毁路径并声明缺陷）。配套类型契约更新（`shared/types`）。
2. **governor 结构性接入**：`collectGovernorUnits` 新增 kb 单位源、kb AI 的 ref 注册通道、可见性输入参数化注入、豁免规则落地。内存验收挂本批。
3. **单容器 CSS 排序架构 + 头部 chrome 注入**：统一实例容器与位置态定位类体系、徽章/动作组注入各面板头部（AI 单条目、缓存/活动标记、分栏、关闭；实现期由独立 chrome 行修订为注入式）、保活缓存改造、空态。
4. **副栏容器与 dock**：`KbSecondarySidebar`、垂直 dock、右键菜单（交换/关闭）、折叠态 dock 独立存活、宽度体系与 `setWindowDualAiMinWidth` 换绑（含常量数值验算）。
5. **路由重写与面板实例化**：`focusSlotType` 删除、调用点迁移（App.tsx、MarkdownEditor、SelectionMenuBridge、PdfViewer、workbenchAiEvents、askAi、CustomContextMenu、WorkbenchMindmapPanel 的 openSourceUrl 链）、五类型面板按实例化改造、AI 面板内平台切换与多平台分槽保活、Agent instanceKey 改造。
6. **终端生命周期**：sessionId 回写、`terminal:getProcessTree` 主进程实现、确认对话框（面板级+标签级全覆盖）、disposePanel 终端增强分支、活动点数据链。

每批遵守 IPC 约束（通道归域、preload/index.d.ts 同步）、分层约束（选择器/注入脚本归 shared）。

### 宽度体系

副栏展开时：**副栏内容区弹性吸收**外侧 splitter 的差额（360–480px 区间）；dock 固定 36px。**主栏宽度可经主/副栏之间的内部分割条拖拽调节（300–560px，默认 360，持久化 `workbench_kbPanels.primaryWidth`）**，拖拽过程防抖写盘、松手一次性持久化。窗口最小宽度核算按默认 360 推导（左栏最小 260 + 编辑器最小 380 + 360 + 360 + 36 + splitter 10 = 1406）：主栏拖宽超出默认值后副栏内容收窄至下限 360px 为止，外层 splitter 最小值 640 与拖宽叠加时，副栏下限由宿主侧**渲染宽度钳制**兜底（`effectivePrimaryWidth = max(200, min(kbPrimaryWidth, hostWidth - dock 36 - 副栏下限 360))`，ResizeObserver 实测容器宽）——副栏永不跌破 360px，代价是极端窄容器下主栏被反向压缩。副栏折叠（dock-only）恢复单栏宽度规则。

### 头部 chrome（实现期修订：注入式设计）

原稿的「主栏独立 38px chrome 行」在首轮实现后被否决，还原为槽位时代的注入式设计：

- **类型徽章**注入主栏面板自身头部的下拉控件之前（headerLeading）：彩色小方块图标（图标=面板**类型**而非具体平台——平台身份归面板内下拉，徽章与菜单条目图标同源同义；带后台活动角标），点击展开类型切换菜单——菜单只含全类型清单（AI 为单条目）+ 已缓存/活动点/当前标记。**主栏不提供销毁入口**：主栏面板的退场语义是折叠/切换/移入副栏，实例销毁只发生在副栏 dock（用户实测徽章菜单「关闭面板」点完面对空白主栏，该入口已删除）。
- **动作组**注入头部右侧（headerActions）：主栏 = [分栏切换][折叠侧边栏 ×]；副栏 = [折叠副栏][关闭面板 ×]（折叠=dock 窄条保活，关闭=销毁实例）。dock 图标直显彩色图标不套底色方块（36px 窄条内嵌套徽章有效像素太小）。
- **关闭语义**：主栏 × = 折叠整个侧边栏（全部保活）；销毁主栏面板的唯一入口 = 徽章菜单底部「关闭面板」（经终端进程/Agent 挽留确认守卫）；副栏 × = 销毁该实例。
- **主栏空态**：直接渲染徽章式类型选择触发器（无死胡同）；但空态只应出现在零实例场景——主栏当前位置空出（实例移入副栏/被销毁）且缓存非空时，自动提升最近活跃的缓存实例递补，主栏只要有可用面板就不停留空态。
- **AI 平台面板内切换**：面板头部平台下拉保持启用（还原槽位时代语义，实现期按用户反馈修订）——就地切换不销毁实例，多平台分槽保活承载会话连续性，`lockModel` 方案已废弃删除。

## 不做的事（边界）

- 不做终端会话的 detach/reattach（显式关闭后找回）：「收起保活 + 关闭确认」已覆盖痛点，完整会话管理子系统成本不成比例。
- 不做 dock 图标拖拽排序、不做面板跨模式（自由组合）迁移、不做主栏 AI/Agent 多实例并存显示。
- 不动自由组合模式的任何交互与 free web 栈默认行为（参数化适配器默认值=现状）。
- 副栏内部不做宽度拖拽（弹性区间见宽度体系一节）。

## 验收标准

1. `pnpm run lint` + 定向 tsc（node/web 两侧）通过，`pnpm run build` 通过。
2. `pnpm run dev` 桌面验证（CDP 驱动，证据截图存档 scratch）：
   - 路由：Agent 内「问 AI」→ 副栏 AI 实例激活、主栏 Agent 原位不动；划词问 AI 同路径；导图生成激活单例。
   - 保活：副栏折叠/展开终端日志一行不少；整体收起再恢复全量状态还原；dock 折叠态独立存活且活动点可见。
   - 多实例：双 AI 面板并存切换（各自承载独立平台会话）；AI 面板内平台切换后同实例 id 不变、切走平台休眠保活、切回温备恢复；双 Agent 会话独立收发；单例在任何路径（新建/切换/收编/交换）下不可复制。
   - 交换：dock 右键移至主栏双向交换，来回两次状态无损（含 xterm 缓冲与 webview 会话——spike 结论的直接验证）。
   - 终端确认：dev server 运行中关闭（面板级与非最后标签级各一次）→ 确认框列出 node 进程；空闲 shell 关闭不弹框；取消后进程存活。
   - 迁移：旧槽位键组合（slot1=ai/slot2=terminal、local-agent、同平台双 AI、双导图）逐一还原等价布局；迁移后旧 Agent 会话可继续对话。
3. 内存回归：上一节两项脚本验收达标。
4. 回归面：文件拖拽上传 AI、插入回复进编辑器、导图绑定文档保存、Agent 权限链路、free 模式全套不受影响。
5. 独立 worker 全面审核 spec 符合性 + 真机验收。

## 风险与对策

- **WorkbenchAiSidebar 实例化改造**是最大单体风险（2000 行级，事件路由/休眠/插入回复链路盘根错节）：按 panelId 键空间整体换绑而非重写；wcId 事件路由沿用既有结构。
- **agent 多会话并行**在主进程侧可能踩到共享状态（权限引擎按会话判定，理论安全）：验收含双会话并行权限场景。
- **迁移一次性窗口**：`workbench_kbPanels` 首写后旧键冻结；迁移失败回退路径=清空新键回退旧模型键（旧模型代码删除前保留一个版本的读取兼容）。
- **webview 配额竞争加剧**：多开使软上限更容易触达——这是刻意设计（休眠换内存），但需验收温备恢复体验无明显卡顿。

## 修订记录

- 2026-12-07：独立审查（`kb-sidebar-primary-secondary-dev-plan-review.md`，结论：有条件通过）后修订——P0-1 保活机制改为 portal 实例池 + webview reparent 先行 spike；P0-2 补实例位置×路由落点矩阵；P0-3 AI 全局查重/收编/孤儿防护裁决落定；P0-4 Agent 会话键继承迁移；P1 全部落实（governor 结构性改造独立成批、关闭永远实时查询、disposePanel 前移、迁移去重、宽度吸收规则、标签级确认、活动点合并查询）。
- 2026-12-07 复核（结论：通过）后残留修正：R-1 主栏缓存实例的 AI/Agent 路由改为迁移副栏激活（零打扰/可见/唯一三全）；原型三处交互作废声明措辞更正；disposePanel 销毁路径枚举删除不存在的「工作区切换清理」；「删除的设计」措辞消除歧义。
- 2026-12-07：**spike 结论回填**——webview reparent 实证 `GUEST_REBORN`（dom-ready 二次触发、内存态/滚动全丢），portal 实例池否决，保活架构定为单容器 CSS 排序；批次 3 相应改写。
