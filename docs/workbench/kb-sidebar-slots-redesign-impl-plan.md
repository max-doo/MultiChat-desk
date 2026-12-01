# 知识库侧边栏槽位化 Redesign 实现方案

> Created: 2026-12-01 06:35 (Asia/Shanghai)

## 背景与目标

知识库模式当前右侧栏存在三个结构性问题：思维导图与 AI 是两个并列却互斥的顶栏开关（开导图会把 AI 顶掉）；第二侧边栏只能是 AI 系（`isAiSidebar2Open` + `sidebar2ModelId` 硬编码），摆不出 AI+导图的组合；Agent 混在网页 AI 的平台下拉里，类型与平台两个层级被压在同一控件。

目标方案（原型 `docs/prototypes/kb-sidebar-redesign.html` 已获用户确认）：**右侧只有"侧边栏"这一个概念，它是容纳 1~2 个槽位的容器；类型是每个槽位的可切换属性**，类型 ∈ {网页 AI, Agent, 浏览器, 思维导图}，允许重复（含双导图，用户裁决）。原型验收记录见 `docs/prototypes/kb-sidebar/report.json`（21/21 断言）。

## 核心概念模型

```
侧边栏容器（总开关 sidebarOpen、总宽度 rightPaneWidth）
 ├─ 槽位 A（稳定 id: 'slot1'）{ type, 各类型内容状态 }
 └─ 槽位 B（稳定 id: 'slot2'，可选）{ 同上 }
```

- 槽位 id 与位置无关、创建后稳定；关闭槽位即销毁该槽位实例，另一槽位保持身份与位置不动。
- 类型切换 = **保活切换**：各类型内容实例按槽位缓存、显隐切换，草稿/滚动/会话不丢。与自由组合「更换类型=置换」是刻意的设计差异——槽位是长期工位，类型只是当前用途。
- 空态不存在：槽位创建即定型，关闭即销毁（内容记忆保留在该槽位 id 下的缓存中，可被同槽位复活；持久化的只有类型与宽度/比例）。

## 自动入口路由（替代 openRightPane/openAiSidebar2）

业务动作（划词问 AI、生成导图、插入回复、打开来源会话、拖文件上传）统一收敛为 `focusSlotType(type, options?)`：

1. 槽位中已有该类型 → 展开侧边栏并聚焦（闪烁提示）；
2. 没有且只有单槽 → 在旁边新开第二槽位放该类型（**不顶掉当前内容**，修复现状最大痛点）；
3. 侧边栏关闭/无槽位 → 打开侧边栏，槽位 1 直接以该类型创建；
4. 双槽已满且无该类型 → 替换槽位 1 的类型（保活可切回）。

需迁移的调用点：`App.tsx`（托盘/历史打开会话）、`MarkdownEditor.tsx`、`SelectionMenuBridge.tsx`、`WorkbenchPdfViewer.tsx`（3 处生成导图）、`workbenchAiEvents.ts`（双栏分流）、`askAi` action 内部分支。

## 状态模型迁移

| 旧字段 | 新模型 |
|---|---|
| `rightPane: 'ai' \| 'mindmap' \| null` | `sidebarOpen` + 槽位数组（类型按槽位记录） |
| `isAiSidebar2Open` | 槽位数组长度 2 |
| `sidebarModelId` / `sidebar2ModelId` | 槽位级记忆 `slotStates[slotId].ai.modelId`；值为 `local-agent` 迁移为 type=agent |
| `workbench_rightPane` 等持久化键 | 新键 `workbench_sidebarSlots`（含类型数组+比例+宽度+开合），旧键一次性迁移读取后不再写入（保留旧值兼容降级） |

事件 target（`'ai' | 'ai2'`）改为槽位 id（`'slot1' | 'slot2'`），语义从"主/副栏位"变为"目标槽位实例"。webviewInstanceId 沿用 `workbench-sidebar(-2)-{model}` 命名（与槽位 id 绑定而非位置绑定），休眠快照不丢。

## 各类型实现路径

- **网页 AI**：基于现有 `WorkbenchAiSidebar` 改造。剥离 Agent 分支（`local-agent` 伪平台删除），仅保留网页平台；按槽位实例化。WebviewCard 头部新增 `headerLeading` 插槽注入类型徽章；右侧操作位注入分栏/关闭按钮（复用现有 `headerActions` 通道）。
- **Agent**：把现 `WorkbenchAiSidebar` 内的 `AgentCard + AgentSessionStoreProvider` 组装提升为独立类型内容。instanceKey 用槽位 id 派生（`kb-slot1`/`kb-slot2`），与 free 面板的 `pane-{paneId}` 键空间天然不冲突。会话持久化按 instanceKey 归位，双 Agent 各自独立会话。
- **思维导图**：复用 `WorkbenchMindmapPanel`。允许双开（用户裁决），`mindmapSaveHandler` 注册改为**可见性感知 + 最近交互优先**（可见的导图槽位才接管 saveActiveFile；双开时取最近聚焦者），避免隐藏实例抢占保存管线。
- **浏览器**：新增类型。复用 free web 栈的下层件：`FreeWebTabView`（参数化 hibernation 适配器，去掉 freeWorkbenchStore 硬依赖）、`FreeWebTabStrip`、`useWebTabLRU`（同上参数化）、`webviewResourceGovernor` 的 registerWebTab（paneId 键空间用槽位 id 即不冲突）。标签状态存槽位级 store 切片并持久化。多标签 + LRU 温备 + 缩放记忆全套继承，这是知识库模式浏览器的最小充分形态（单标签版会立刻与自由组合产生能力断层）。

## 槽位 chrome

统一 header 结构：`[类型徽章▼] [类型专属区…] [分栏＋/关闭×]`。

- 类型徽章是四类型菜单的统一入口，同时充当当前类型指示（彩色底+类型图标，配色沿用 FREE_PANE_TYPE_META 色系）。
- 类型专属区各类型自带：网页 AI=平台下拉（WebviewCard 现有头部，经 headerLeading 注入徽章）；Agent=会话名；浏览器=前进/后退/刷新+地址栏；导图=标题+库开关。
- 双槽间内部 splitter：拖拽调比例、记忆 `ratio`、最小宽度保护 220px；双槽总宽沿用 640 下限、关闭第二槽回弹单栏上限的现有规则。

## 与自由组合的边界（不做的事）

不做：empty 态、拖拽换位、布局预设、面板最大化、统一发送条、类型置换语义。知识库侧边栏是"文档的固定助手位"，布局管理负担为零——这是与自由组合「面板即主角」心智的刻意分野，不是功能缺失。

## 持久化与迁移

`initWorkbench` 迁移逻辑：读旧键 `workbench_rightPane/workbench_isAiSidebar2Open/workbench_sidebarModelId/workbench_sidebar2ModelId` → 构造等价槽位配置（rightPane='ai' → slot1 type=ai；'mindmap' → type=mindmap；isAiSidebar2Open → slot2 type=ai，modelId 迁移同上；'annotations' 历史值 → 侧边栏关闭）。新键 `workbench_sidebarSlots` 存在时优先。首次写新键后旧键冻结不再更新。

## 验收标准

1. `pnpm run lint` + 定向 tsc 通过，`pnpm run build` 通过；
2. `pnpm run dev` 桌面验证（CDP 驱动）：场景导引 6 路径——单开关开合恢复、四类型互切保活（AI 草稿/浏览器标签/导图状态）、分栏创建、划词生成导图旁开不顶掉、splitter 比例拖拽、类型重复（双导图/双 AI）；
3. 迁移路径：旧键组合（ai/ai2 双开、mindmap、local-agent、annotations）逐一验证等价还原；
4. 回归面：文件拖拽入 AI 上传、插入回复进编辑器、导图绑定当前文档保存、Agent 权限链路、free 模式不受影响（web 栈参数化回归）；
5. 独立 worker 全面审核 spec 符合性 + 真机验收。

## 风险与对策

- **WorkbenchAiSidebar 的保活/休眠体系**（2000 行，LRU + 事件路由 + 插入回复链路）是本改造最重的继承资产：按槽位实例化而非重写，所有 wcId 事件路由键换绑槽位 id。
- **free web 栈参数化**侵入自由组合模式资产：参数化必须保持 free 侧行为完全不变（默认 adapter = freeWorkbenchStore 现状），验收含 free 模式回归。
- **窗口最小宽度**：`setWindowDualAiMinWidth` 的双栏语义保留，双槽存在时同样生效。

## 实施偏差记录（2026-12-01 07:44 补记，实现后的有效语义以此为准）

实现完成度与文档原表述的偏差，均为实现期确认的刻意决策或文档原表述的错误：

- **槽位晋升未实现且不再需要**：原方案"关闭主槽位时副槽位晋升继承 slot1 身份"未落地——关闭 slot1 后 slot2 保持自身身份与位置不动。偏差反而更优：晋升会搬动内容位置（视觉跳动）且 slot2 下的休眠快照/Agent 会话记忆要跟着换键，保持身份后各槽位的记忆连续性天然成立。文档"核心概念模型"中的晋升表述作废。
- **导图保存路由的"可见性感知"表述不适用**：`mindmapSaveHandler` 实际为编辑器侧单实例注册（编辑器始终只有一个），导图槽位实例不参与保存管线注册，双导图不存在"隐藏实例抢占保存"的真实冲突场景。双导图的目标路由改由 `lastMindmapSlot` 打点解决：生成导图时双开取最近交互的槽位，无交互记录取 slot1。
- **浏览器槽位的刻意裁剪**：相比 free web 面板，未纳入 WebClipActions（发送页面给 AI/Agent、存为笔记——跨槽位联动属后续迭代范围）、Ctrl+W/Ctrl+F 焦点路由、面板最大化按钮。多标签 + LRU 温备 + 缩放记忆 + 跨 host 缩放重置全套继承，验证已通过。
- **Agent 实例键**：`kbAgentInstanceKey` 实现为 slot1→`'ai'`、slot2→`'ai2'`（而非文档中的 `kb-slot1` 派生），原因是与旧版 `local-agent` 会话数据的 instanceKey 空间保持一致，老用户的 Agent 会话在迁移后原槽位连续可用；与 free 面板的 `pane-{paneId}` 键空间同样不冲突。
- **收起态保活方式**：侧边栏关闭（sidebarOpen=false）时容器是零宽容器保活而非 display:none 卸载——槽位 DOM、webview 与会话状态完整保留，重开瞬时恢复。验收口径需按"零几何"判定不可见（display 检查不适用）。
- **类型切换=保活切换的载体**：槽位容器内按"该槽位历史上使用过的类型集合"缓存各类型实例（usedTypes），显隐切换；types 间的切换永不卸载 webview。侧边栏整体关闭时同样保活，仅当槽位被删除（关闭槽位）时实例才销毁。
- **双导图共享选区与文档建档（声明的限制）**：`pendingMindmapSelection` 是 workbenchStore 全局单值，双导图并存时两个面板都会渲染同一张选区预览卡片；`mindmapSource` 按文档建档（record id 同源），双导图绑定的是同一篇活动文档而非各自独立的文档——「双导图」在当前实现里是同一文档导图的两个查看/编辑视口，不是两篇文档各自配一个导图。选区清空在任一面板操作即全局生效。若未来需要「文档 A 导图 + 文档 B 导图」并存，需要把导图面板的文档绑定从全局 activeFilePath 解耦为槽位级状态，属后续迭代的架构决策，本次刻意不做。

## 验收记录（2026-12-01）

- `pnpm run lint`：0 error（13 warning 全部为预存文件，与本改动无关）；定向 tsc（web+node 双 config）全绿。
- CDP 驱动行为验收（`scripts/verify-kbsidebar/verify.cjs`）：14/14——默认开合、四类型互切保活（浏览器标签 URL 往返保留）、导图旁开不顶掉、ratio 拖拽分布、双导图、Agent 槽位实例键、关闭槽位/整体收起/重开恢复、持久化快照。
- 迁移验收（`scripts/verify-kbsidebar/verify-migration.cjs`）：13/13——旧四键五种组合（双 AI 双开/思维导图/local-agent 收缩态/单 AI 含模型记忆/新键优先）等价还原，交互后快照落盘闭环。
- free 模式回归（`scripts/verify-kbsidebar/verify-free-regression.cjs`）：9/9——标签增删激活、缩放写入、跨 host 导航缩放重置、关闭相邻接管、模式往返。
- 运行环境注意：共享 dev 数据目录（multideck-dev）存在 main 分支新增的 terminal 面板类型数据，本基线渲染会因类型表缺失崩溃（预存的前向兼容问题，与本改动无关）；验收使用 `MULTIDECK_INSTANCE=kbsidebar` 隔离实例（`scripts/verify-kbsidebar/start-dev.cmd`），这也是并行开发的推荐姿势。
- 独立审核与真机验收的返修记录（2026-12-01 第二轮）：
  - spec 审核 P1×3 已修并验证：LRU 温备驱逐失效（useWebTabLRU 增 bindingOverride 显式传入，context 同层不可达的结构性陷阱）、ratio splitter 容器测量错层（parentElement 多一级取到页面根行，真实拖拽验证 ratio 与位移零偏差）、「在侧边栏中提问」无监听者死路（路由提升为 WorkbenchPage 级单例 routeAskSidebarToSlot）。
  - spec 审核 P2 已修：addSidebarSlot 宽度不变量符号翻转（+10→-10）、minWidth 恢复与旧键解耦、快照死字段 width 移除、写放大 400ms 防抖、注释漂移清理、死代码删除、规则 1 聚焦闪烁反馈（focusFlash 打点 + ring 高亮 900ms 淡出）。
  - 真机验收 D1（P0）已修并验证：划词生成导图选区在面板首次挂载时被清——「切换文档丢弃选区」effect 改为 ref 比较真实变化，首次挂载不清空；focusSlotType 创建/旁开/替换分支补 lastMindmapSlot 打点。反向验证：真实切换文档时选区仍正确清空。
  - 真机验收 D2（P1）已修并验证：CustomDropdown 统一加视口钳制（8px gutter），分栏 picker/类型菜单在右缘场景不再溢出。
  - 真机验收确认达标：徽章菜单/分栏 picker 交互/划词问 AI 双槽路由/插入回复待确认区/浏览器全栈（导航/后退/缩放弹层/LRU 休眠唤醒）/Agent 实例键/比例拖拽持久化/220px 最小宽/总开关保活/窗口最小宽度链路。
  - 返修验证证据：`verify-fixes.cjs` 6/6、`verify-d1-chip.cjs` 2/2、主套件回归 14/14。
  - 观察项（非缺陷）：dev 实例在 Agent 槽位批量 CDP 验收后两次无声退出（无法归因本功能，如实记录）；类型菜单 desc 行沿用原型设计（用户已确认原型），不改。

## 头部 UI 统一优化（2026-12-01 10:19 补记，用户截图驱动）

按用户反馈完成三项头部一致性优化，全部验证通过：

- **两面板间分隔线**：双槽比例分割条常视状态增加 1px 分隔线（g-black/[0.12] dark:bg-white/[0.14]），拖拽/hover 高亮照旧（WorkbenchPage.tsx）。
- **四类型头部行高统一 42px**：WebviewCard 与 AgentCard 新增 kbCompactHeader prop（h-[42px]、去负边距、紧凑内边距），FreeWebTabStrip 同步新增；ConversationMindmapPanel 编辑器态与空态头部行统一为 h-[42px]。CDP 实测四类型 header 均为 42px。
- **标题紧随类型徽章**：各面板头部标题组左靠不居中（AgentCard 标题容器补 flex-1；导图空态标题组补 flex-1 并去重图标）；网页 AI 面板的平台下拉选择器容器补 lex-1 min-w-0，消除 justify-between 三段均分导致的下拉居中问题，下拉紧随徽章左侧。
- **验证**：erify-d2-flip.cjs 2/2（D2 右缘翻转右对齐锚点 PASS + 平台选择器回归 drift=0）；ui-webai-fix/zoom-headers/zoom-divider 截图证据；lint 0 error、tsc 双 config 全绿、pnpm run build 通过。
- **验收脚本经验**：CDP 探针必须过滤 getBoundingClientRect().width > 0 的按钮，否则会误中 LRU 缓存的隐藏实例；合成 ody.click() 不能关闭 CustomDropdown 弹层（捕获监听器只认 pointerdown/mousedown），探针关闭弹层须 dispatch PointerEvent。
