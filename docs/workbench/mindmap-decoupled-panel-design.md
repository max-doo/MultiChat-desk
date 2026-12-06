# 思维导图解耦与独立面板设计

> Created: 2026-11-29 10:05 (+08:00)

## 1. 目标

思维导图在应用里目前是三种耦合形态：工作台文档导图已经文件化但藏在 `.multichat/mindmaps/` 隐藏目录；AI 对话导图塞在会话笔记记录的 `mindmaps` JSON 数组里，必须依附一条会话记录才能存在；本地独立导图寄生在一条 `local-mindmap-legacy` 伪会话记录里。自由工作台（free_workbench）模式下导图完全没有面板形态，`.mindmap.md` 文件在文件面板里也只当普通 Markdown 文本打开。

本次改造达成五件事：

1. 导图成为**一等实体**：每张导图一份 `.mindmap.md` 文件，frontmatter 声明身份与来源，不再依附任何会话记录或文档记录才能存在。
2. 导图目录提升到**工作区根层级可见**：`<工作区>/mindmaps/`，与 `conversations/`（会话文档目录）平级，用户能在文件树里直接看到、打开、管理。
3. 文件面板打开 `.mindmap.md` 时，中间编辑区域**按导图格式渲染**为画布，而不是 Markdown 文本编辑器。
4. 自由工作台新增 **`mindmap` 面板类型**：库列表 + 画布 + 生成/调整一体化，可与其他面板自由组合、进布局预设。
5. 对话导图与独立导图迁入**全局导图库**（`userData/mindmaps/`），`source` 记会话 URL，跨工作区可见。

## 2. 结论

**导图文件就是唯一权威**这一点不变（沿用《工作台导图文件化设计》的核心结论），变化的是三件事：目录位置、身份注册表、面板形态。

```
<工作区>/mindmaps/<导图名>.mindmap.md          # vault 导图（文档来源）
<userData>/mindmaps/<导图名>.mindmap.md        # 全局导图（会话来源 / 无来源）
```

```
---
id: 34ed6c63-9b64-432b-a05e-cc55382c823a
source: 项目/报告.md
title: 项目导图
platform: deepseek
updatedAt: 1795258420955
---
# 根标题
## 分支
- 节点
```

| 字段 | 作用 |
|---|---|
| `id` | 导图身份，UUID。同目录重名、改名、移动后仍能认回。 |
| `source` | 软链接：文档来源为工作区相对路径（POSIX），会话来源为会话 URL，无来源时省略。来源类型由值形态推导（`http(s)://` 开头即会话），不需要单独的类型字段。 |
| `title` | 导图标题，库列表显示用。 |
| `platform` | 可选，仅会话来源有意义：来源平台 id，用于展示与生成/调整默认沿用同平台。文档导图不写（平台是生成过程属性，不是绑定属性）。 |
| `updatedAt` | 乐观并发控制版本戳。外部软件原样保留。 |

**不设 `kind` 类型字段**。归属由所在目录天然决定（vault 里就是 vault 导图，全局库就是全局导图），来源类型由 `source` 值形态决定，无来源即空 `source`——三类信息都能从现有字段推导，新增字段只会制造分类错误的余地。评审中确认的反面教材：旧迁移服务已经产出「source 指向 vault 会话文档」的导图，它们按内容就是 document 型，任何显式分类都会被这类数据打脸。

frontmatter 读写必须 **roundtrip 全量字段**：解析保留未识别行，序列化时在已知字段之后原样回写。外部软件（XMind 导出再编辑、用户手写）添加的键不能静默丢失。

## 3. 存放模型

### 3.1 vault 导图：`<工作区>/mindmaps/`

文档来源的导图留在工作区内。理由与文件化设计一致：随工作区进 Git、能直接用 XMind/幕布打开、换机器不失效；`source` 存相对路径天然便携。目录从 `.multichat/mindmaps/` 提升到 `mindmaps/`，是本次用户可见性要求的核心：导图是一等内容，不是应用缓存，不应藏在隐藏目录里。

**递归扫描**。`mindmaps/` 下的子目录里的导图同样是库成员，用户按主题分子目录整理是自然用法。生成的新图统一落在 `mindmaps/` 根层；子目录纯用户组织向。`MINDMAP_FILE_LIMIT`（500）按整树计数。

递归的代价不在扫描而在监听，必须配套改造（评审 B2）：

- 扫描缓存沿用 500ms TTL 惰性失效——正确性从来不靠 watcher，靠保存时磁盘比对，这一点不变。
- watcher 改为**逐目录监听**：每次扫描返回目录清单，主进程对每个子目录各挂一个 `fs.watch`（不依赖 Windows `recursive` 未验证语义）；任何事件触发缓存失效与指纹比对，新增子目录在下一次扫描后补挂。`notifyExternalMindmapChange` 的 `readdir` 比对同样改递归枚举。
- 指纹比对（`size + mtime` 自写抑制）按相对路径递归收集。

`mindmaps` 目录名固定，不做工作区级配置。`conversations` 可配置是因为历史用户已有各自目录习惯；导图目录刚诞生，没有历史包袱，固定名称换取：跨工作区复制导图时语义稳定、对账与迁移逻辑不需要处理目录漂移。未来确有需求再加配置项，比现在预留便宜。

### 3.2 全局导图：`<userData>/mindmaps/`

会话来源与无来源的导图放全局库。理由：

- 会话 URL 是全局身份，与任何工作区无关；绑进某个 vault 后，用户在另一个 vault 里找不到这张图，也没有入口能发现它。
- 独立导图（手撸的知识整理）本来就不属于任何 vault。
- 会话导图没有「用 XMind 打开」的强需求——它的材料是网页对话，不是工作区文档。需要导出时仍可用现有的下载/导出功能。

全局库同样走「文件即索引」，只扫一层目录（全局库不支持子目录，避免两套规则）。会话导图的 `source` 写完整会话 URL，`platform` 记录平台 id。

**全局库需要与 vault 同级的 watcher**：`fs.watch` 单层目录 + 自写指纹抑制 + 变更广播，由 `MindmapLibraryService` 持有。用户在 XMind 里改全局导图、同步盘改写文件时，面板不能一直显示陈旧内容（评审 P3）。

### 3.3 落盘归属规则矩阵

总纲：**内容在哪，图在哪；没内容的空白图，落在面板绑定的工作区；哪都不沾，进全局库。** 归属不提供「生成时选目标库」的选项——多一个选择只会制造放错位置的入口；用户确实想要 vault 里的副本时，可以把 `.mindmap.md` 文件直接复制进 vault（文件即索引，放进去即被收养）。

| 生成方式 | 知识库模式 | 快捷窗口 | 多面板（绑定 vault） | 多面板（未绑定） |
|---|---|---|---|---|
| 从文档生成/新建 | 当前 vault | — | 绑定 vault | 入口不存在（选文档须先绑定） |
| 从 AI 对话生成 | — | 全局库 | 全局库 | 全局库 |
| 选区「加入导图」 | — | 全局库 | 绑定 vault | 全局库 |
| 新建空白导图 | 当前 vault | 全局库 | 绑定 vault | 全局库 |

三条原则：

- **文档导图必须留 vault**：`source` 是相对路径，出 vault 即断链，因此文档导图（含从文档新建的空白图）始终落所在 vault，不写 `platform`。
- **会话导图归全局库**：URL 是全局身份，与面板绑定无关——即使 mindmap 面板绑定了 vault，从 AI 对话生成的导图也归全局库，`source` 记会话 URL，`platform` 记生成平台。
- **空白/选区图是弱归属**：没有内容锚点，跟随「面板绑定」这个唯一用户可理解的锚点；选区图的 `source` 仍记录来源 URL，只是存放位置跟随绑定。未绑定面板（或没有面板概念的快捷窗口）进全局库。

对存量数据归属不做统一搬移：旧迁移服务已经把部分会话导图落成 vault 文件（`source` 指向 vault 里的会话文档），它们留在 vault 语义自洽——「导图描述的文档就在这个工作区里」。不搬移避免了改写已发布用户数据、以及`source` 指向在 vault 内相对路径与全局 URL 之间的双向换算问题。

## 4. 生命周期解耦

**删文档不删图。** 这是与现行行为的最大差异，也是用户明确决策：

- 现状：文件树删除文档（或目录）时，级联删除绑定导图，且删除确认弹窗有专门的 `mindmapImpact` 警示。
- 新行为：导图永不相随删除。`source` 指向已删除文档的导图保留，库列表里来源显示为失效状态（灰色标记 + 「来源已失效」提示），菜单提供「重新绑定」与「解除绑定」。

级联删除整条链路移除：`deleteWorkbenchMindmapUnlocked` 的按来源前缀删除分支、文件树删除前的 `mindmapImpact` 查询、确认弹窗的导图警示文案。应用外删除文档与应用内删除的行为就此一致——都只剩「记录清理 + 导图保留」（评审已核实：外部删除时 `reconcileWorkbenchSources` 本来就只删记录不动导图），这同时消除了两类删除语义不一致的历史复杂度。`workbench:mindmap-impact` IPC 与 `workbenchTrashImpact` 的导图统计分支顺势移除，保留标注统计职责。

文档**改名/移动**的对账重连保留不变：导图 `source` 跟随新路径重写，这是对「软链接」的主动维护而不是耦合——用户重命名文档时期望的是导图还能指回来，不是断链。

## 5. `.mindmap.md` 的原生渲染

### 5.1 识别

`getFileCategory` 按 `.mindmap.md` 后缀返回新类别 `mindmap`。识别只看后缀不看位置：`mindmaps/` 目录外的 `.mindmap.md`（用户自己放在任意目录的）同样渲染为画布。「库成员资格」由目录决定（索引、`source` 绑定、生成入口），「渲染格式」由后缀决定，两件事正交。

目录外或无 frontmatter 的 `.mindmap.md`（用户手写/复制进来的）：渲染画布时若缺少合法 `id`，第一次保存时分配 `id` 并补写 frontmatter——保存即收养，与「文件即索引」一致，不需要额外的导入入口。

### 5.2 写管线分流（数据安全关键）

`WorkbenchEditor` 增加 `mindmap` 分支渲染导图画布，但真正的风险在**通用文本写盘管线**：`saveActiveFile` 目前只对 `image/pdf/document/other` 拒写。若不做分流，Ctrl+S / 切标签自动保存会把 `activeFileContent`（打开时刻的陈旧快照、且含 frontmatter）直接覆写导图文件，绕过 `mindmaps:update` 的全部冲突保护，静默丢失画布编辑（评审 B1）。

分流方案复用 docx 编辑已验证的**类别级保存接管**范式（`setOfficeEditSaveHandler`）：

- mindmap 画布组件挂载时注册 `setMindmapSaveHandler`（同款机制）：`saveActiveFile` 命中 handler 直接委托，进入导图自己的保存管线（防抖冲刷 → `mindmaps:update` 式版本戳 + 正文双校验 → `file-changed` 冲突出口）；组件卸载注销。
- 导图保存语义沿用自动防抖保存（500ms 防抖），`isDirty` 对 mindmap 类别恒为 false——画布没有 dirty 概念，Ctrl+S 的角色退化为「立即冲刷防抖」。
- 通用文本写盘链对 mindmap 类别加拒写兜底（与 binary 同分支）：handler 缺失的异常路径下宁可不写，也不许陈旧文本覆写。

### 5.3 Markdown 管线隔离

`WorkbenchEditor` 的 mindmap 分支不是「在 Lexical 里换个皮肤」，而是整条 Markdown 专属管线不激活：

- 不挂载：`LexicalComposer` 全家（`MarkdownSyncPlugin`、富文本插件群）、`FrontmatterPanel`（导图 frontmatter 是机器字段，不是用户属性）、`WorkbenchLinkRelationsPanel`、标注插件与 `flushDocumentAnnotations`、wiki-link、大纲 TOC、git gutter、字数统计。
- 文件正常读入 `activeFileContent` 仅用于外部变更检测；画布内容以 `MindmapLibraryService` 的文件读取（body 分离 frontmatter 后）为准，两个副本不互相写。
- 「导图 / 源码」切换：源码视图复用 `MindmapMarkdownEditor`（导图大纲编辑器），保存走同一条导图管线。
- 源码视图用 Lexical 重写或复用 `WorkbenchSourceEditor` 均不在本期：前者引入第二条同步链，后者会把 Markdown 管线的保存语义重新带回来。

### 5.4 并发冲突

同一张导图可能同时开在两处：文件面板标签页 + 导图面板。两处底层都走同一条导图保存管线（`expectedUpdatedAt` 版本戳 + `expectedMarkdown` 正文比对），后到者收到 `file-changed` 冲突，画布给出「覆盖文件 / 载入文件」出口。这套机制在「面板 + 外部软件」并发下已验证。`notes:changed`（及全局库的对应广播）让另一侧画布在非编辑态下自动刷新。

## 6. 自由工作台 `mindmap` 面板

### 6.1 面板类型接入

`FreePaneType` 增加 `'mindmap'`，全链路同步：

- `src/shared/types/freeWorkbench.ts`：类型联合 + `FreeMindmapPaneState`（`vaultPath`、`activeMindmapId`、`libraryOpen`、`libraryWidth`）。
- `FREE_PANE_MIN_SIZE`：静态 `{ width: 420, height: 300 }`（按库展开态取一档，不做动态档位）。
- `createPaneOfType` / `initPaneType` / `updateMindmapPane` / 布局预设序列化；`normalizePresets`/`sanitizeLayout` 对 pane 按 id 存在性保留而非类型白名单，旧预设向后兼容已确认无需专门迁移。
- `freePaneConstants.ts` 类型元数据（图标 `diagram_flow_horizontal`、标签「导图」）。
- `FreePaneHost` 的 `EmptyPaneBody` 选项与渲染分支；`PaneChromeHeader` 沿用文件面板模式。

### 6.2 工作区绑定与引用计数

面板 `vaultPath` 初始取布局里第一个 file 面板的工作区（`findPreferredVaultPath` 同款逻辑），可头部切换。绑定 vault **必须复用 `workspaceOwnerAdapter` 的 ownerId 引用计数模型**（评审 P5）：mindmap 面板扫描 vault 导图依赖 watcher 与扫描缓存，而 `registerWorkspaceTeardownHook` 在引用归零时清掉这些资源；不注册 ownerId 时，布局里没有 file 面板的 vault 会直接被 `isAuthorizedWorkspaceRoot` 拒绝。面板销毁（unmount）自动注销。

**懒自动跟随**：未绑定（`vaultPath` 为 null）的面板在布局中出现第一个带工作区的 file/agent 面板时，自动跟随绑定一次。用户手动切换过 vault 或显式选过「仅全局库」后不再跟随——该意图持久化在 `vaultManualOverride` 标记位（头部任何手动选择都置位）。创建瞬间的 `findPreferredVaultPath` 初始绑定不算手动覆盖。

### 6.3 面板形态（UI 规格 2026-11-29 修订）

```
┌────────────────────────────────────────┐
│ [图标] 导图           [切换vault] [×]  │  PaneChromeHeader
├───────────┬────────────────────────────┤
│ 导图库     │  画布（MindmapEditor）      │
│  [+新建]   │  左下角：来源 chip          │
│ · 导图A    │                            │
│ · 导图B    │  [候选条/选区条/任务条]      │
│  ╎分隔条   │  底部：pill composer        │
└───────────┴────────────────────────────┘
```

**共享 composer（`MindmapComposer`）**：视觉 shell 与 CustomDropdown 用法以 legacy 会话面板 pill composer 为蓝本，三个宿主（free 面板 / 文件标签页 / legacy 侧栏）统一接入。结构：模式药丸下拉 → [可选来源选择控件插槽] → 平台 logo 圆形下拉（登录态查询自含）→ 单行自适应 textarea（32~72px，Enter 提交）→ 圆形发送键。状态机（草稿缓存/candidate/busy/preparing）不合并，由宿主注入；UI shell 提供 collapsed 收起态、受控 collapsed、middleSlot（来源选择控件）与 footerSlot（modify 选项行）扩展点。文件标签页也挂载同款 composer（generate 只提供工作区文档一档来源，不枚举布局内 AI 面板）。

**来源 chip（`MindmapSourceChip`）**：画布左下角 pill，替代原画布顶部的 source 链接行。文档来源显示文件名，会话来源优先显示平台名（无平台信息回退 host）；失效态琥珀色删除线且不可点击；点击按宿主的打开通道跳转（free 面板进 ai/file 面板，文件标签页经 openFile/openExternal）。

**库侧边栏**：h-10 工具行（标题 + 新建按钮）对齐文件面板工具行；右侧拖拽分隔条复刻文件面板 splitter 交互（9px 热区、pointer capture、拖动全窗遮罩），宽度档位与文件面板 `setLeftPaneWidth` 同级（[260, 480]），并按面板宽度动态约束画布至少保留 160px；宽度持久化到 `libraryWidth`（pointerup 一次性回写，拖动期本地覆盖态）。分组头显示绑定 vault 的实际工作区名与「全局」。

库列表聚合两个范围，分组展示：

1. **全局导图**：`userData/mindmaps/` 全部，来源图标按平台 logo 或「独立」标记。
2. **绑定 vault 导图**：面板 `vaultPath` 工作区的 `mindmaps/` 整树。

刻意不做「扫描所有已知 vault 的全量聚合」：vault 数量无上限、扫描成本线性增长、且大部分 vault 与当前工作无关。

### 6.4 内芯复用边界

`ConversationMindmapPanel` 现状是「单来源上下文 + 同来源导图版本下拉」；新库视图是「跨来源聚合列表」。复用边界明确为（评审 P6）：

- **抽出的共享内芯**：`MindmapEditor` 画布（已导出，含保存管线与冲突出口）、生成/调整输入条状态机（generate/modify 模式、candidate 应用/放弃流、composer 草稿缓存）、`consumeMindmapSelection` 插入流。这三块与来源形态无关，原样提取。
- **留在各入口的适配层**：来源采集（`capture`）、材料提供（`materialProvider`）、导图清单的取数与过滤、注入追问 `mindmaps:ask`（强绑来源会话，只在会话上下文入口显示）。
- 三个入口（free mindmap 面板、legacy QuickPage 侧栏、legacy workbench 右栏）都成为内芯上的**薄适配壳**，差别只剩 source 过滤与 materialProvider。legacy 侧栏的取数改为「全局库按 `source` = 当前会话 URL 过滤」（见 7.4），不再读 `conversation.mindmaps`。

### 6.5 生成与来源采集

- **从 AI 面板生成**：面板列出布局内所有 `ai` 面板（经 `appStore.webviewRefs[paneId]` 取 webview 引用），用户选一个作为来源对话；采集走现有 `captureMindmapSource`（已核实：`hostWebContents` 校验在 free 模式成立，webview 就是主窗口内嵌标签）。来源面板处于休眠态（about:blank）时入口置灰并提示先唤醒（一句话提示态）。
- **从 vault 文档生成**：vault 已绑定时，文档选择器列出 vault 内支持格式，材料走现有 `MindmapMaterial` 文件链路。
- **新建空白导图**：无来源会话可用，按目标库直接 `createMindmap` 落文件（见 7.1），不经 `mindmaps:blank-source`/`mindmaps:add` 的 conversationId 链路。
- **从网页/文件选区**：伴读菜单「加入导图」在布局存在 mindmap 面板时路由到该面板。

`MindmapService` 的单任务串行（`this.task` 单实例锁）维持现状：同时只允许一个生成/调整任务，第二个提交被拒绝并提示。多面板并发生成不是本期需求。

### 6.6 打开来源

库列表与画布头部展示 `source` 链接：

- 文档相对路径：在布局内的 file 面板打开该文档（多个 file 面板时取同 vault 的第一个；没有则提示）。文档不存在时显示失效态。
- 会话 URL：优先在布局内复用/新建 `ai` 面板加载该 URL（平台匹配）；无空位时回退系统浏览器。
- 空 `source`：无链接。

## 7. 数据层改造

### 7.1 导图注册表 `MindmapLibraryService`

解耦后导图以**文件 id** 为主键。主进程新建 `MindmapLibraryService`（薄层组合 `mindmapFileService` 的扫描/读写 + 全局库目录管理 + watcher）：

```
resolveMindmap(id)        → 全局库 + 所有已授权 vault 中按 id 定位唯一文件
readMindmap(id)           → { body, frontmatter, location }
writeMindmap(id, body, title, expected)  → 版本戳 + 正文双校验，冲突返回 file-changed
deleteMindmap(id)
createMindmap(location, seed)            → 分配文件名、写文件、返回完整记录
listLibrary(vaultRoots)   → { global: [...], vaults: Map<root, [...]> }
```

`mindmaps:update/delete` IPC 改为按 `mindmapId` 寻址，不再需要 `conversationId`。文档记录（`prepareWorkbenchSource`）仍用于「基于旧版本」判断与生成范围记录，降级为**元数据辅助**，不再是导图的容器；会话笔记记录保留快照职能（支撑 `modify` 的 `includeSourceContext` 上下文与原对话回看），同样不再是导图容器。`generationSession` 维持进程内 `mapId` 键，不进 frontmatter。

`mindmaps:start` 契约扩展为材料直达：`conversationId` 降级为可选的来源上下文引用，新增 `target: 'global' | { vaultRoot }` 归属参数；独立生成（空白、选区）不再需要先建伪会话记录。

### 7.2 迁移 A：会话导图 JSON → 全局文件库

**幂等清扫任务**（不是一次性启动任务），触发点：应用启动 + `notes:import` 完成备份恢复后（评审 P7：导入的旧备份会把导图重新写回 JSON）。

- 扫描笔记库所有非 workbench 记录，把 `mindmaps` 数组逐张落成 `userData/mindmaps/*.mindmap.md`（`source` 写记录 `url`，`platform` 写记录平台）；`local-mindmap-legacy` 记录落无 `source` 文件。
- 幂等规则：同 `id` 文件已存在且正文一致 → 跳过；正文不同 → 保留文件（冲突安全），记录侧导图也保留不清理，下次仍重试。
- **记录不删除**（评审 P1）：迁空 `mindmaps` 后记录保留——记录同时是会话快照的持有者，支撑 `modify` 的 `includeSourceContext` 与笔记库回看入口，`saveOrRemove` 的「空记录即删」语义在此处被显式覆盖。唯一例外是 `local-mindmap-legacy` 伪记录：它仅为导图容器而存在，迁空后删除。
- 清扫期间老入口与新面板对 JSON 导图只读，与 `legacyMigrationService` 现有模式一致。

### 7.3 迁移 B：`.multichat/mindmaps/` → `mindmaps/`

v1.3.5 未发布，这条链只服务开发期工作区，最简实现：打开工作区时若旧目录存在，逐个 `rename` 移动（跨卷时复制+删除），文件名冲突时保留两份中 mtime 较新的在目标名、另一份追加 ` (old)` 后缀；空目录删除。不做用户通知。

`legacyMigrationService.migrateMindmaps` 的落盘目录同步改为 `mindmaps/`（评审 B3）：该服务面向 v1.3.1 已发布用户手动触发，可能在迁移 B 完成后运行，写旧目录会制造孤儿。其产出的导图 `source` 指向 vault 内会话文档，留在 vault 语义自洽（见 3.3）。

### 7.4 legacy 入口数据源切换（防回归）

迁移 A 之后 `conversation.mindmaps` 永远为空，QuickPage / WorkbenchPage 侧栏若不改读会**静默变成空白**（评审 P2）。两个 legacy 导图入口与 free 面板同期切换到新通道：按 `source` = 当前会话 URL 过滤全局库；工作台右栏按文档相对路径过滤 vault 库。功能表现不变（还是「当前上下文相关的导图列表」），数据通路统一。这不是「收编删除老入口」，只是换取数适配层（见 6.4）。

### 7.5 Git 与忽略规则

`mindmaps/` 是用户内容，不进 `.gitignore`，随 vault 提交。已核实 `gitignoreService` 的 `APP_STATE_PATTERNS` 只忽略 `.multichat/` 下的可再生产物（annotations/frontmatter-backup 等），`.multichat/mindmaps` 本就未被忽略——迁移后规则无需任何变动。

## 8. 改动范围

| 层 | 文件 | 改动 |
|---|---|---|
| shared | `shared/utils/mindmapFile.ts` | frontmatter 增加 `platform` 与未知字段 roundtrip；`MINDMAPS_DIR` 改 `mindmaps`；递归相对路径支持 |
| shared | `shared/types/notes.ts` | 索引项补 `platform`；`MindmapLibraryEntry` 新类型 |
| shared | `shared/types/freeWorkbench.ts` | `FreePaneType` + `FreeMindmapPaneState` + `FREE_PANE_MIN_SIZE` |
| main | `services/mindmapFileService.ts` | 扫描改递归；`rewriteMindmapFileSource` 等所有写路径 roundtrip 全量 frontmatter |
| main | `services/mindmapLibraryService.ts` | 新建：全局库目录、跨库 id 寻址、读写删、聚合列表、全局库 watcher |
| main | `noteManager.ts` | 移除导图级联删除；逐目录 watcher 改造；递归指纹比对；迁移 A/B 接入 |
| main | `services/MindmapService.ts` | `modify/start` 按 mindmapId 寻址、材料直达契约 |
| main | `services/legacyMigrationService.ts` | 导图落盘目录改 `mindmaps/` |
| main | `ipcHandlers.ts` / `preload` | `mindmaps:*` 契约改造 + `mindmap-library:*` 新通道族；移除 `workbench:mindmap-impact` |
| renderer | `workbenchStore.ts` | `setMindmapSaveHandler` 接管机制 + mindmap 类别写盘拒写兜底 + `isDirty` 恒 false |
| renderer | `components/workbench/WorkbenchEditor.tsx` | `mindmap` 类别分支：画布 + 源码切换 + Markdown 管线隔离 |
| renderer | `components/workbench/WorkbenchFileTree.tsx` | `mindmaps` 目录图标；删除确认移除导图警示 |
| renderer | `components/MindmapWorkspace.tsx` | 新建共享内芯：库列表 + 画布 + 生成条（从 ConversationMindmapPanel 提取） |
| renderer | `components/free/FreeMindmapPaneContent.tsx` | 新建：free 面板适配壳 + vault owner 引用计数 |
| renderer | `freeWorkbenchStore.ts` / `FreePaneHost.tsx` / `freePaneConstants.ts` | 面板类型全链路 |
| renderer | `ConversationMindmapPanel.tsx` / `MindmapSidebarView.tsx` / `WorkbenchMindmapPanel.tsx` | 改薄适配壳：取数切到新通道 |
| main/renderer | 伴读菜单「加入导图」 | free 模式路由到 mindmap 面板 |

## 9. 验收

1. vault 里生成导图后，`<工作区>/mindmaps/` 出现文件，文件树可见、可打开、渲染为画布而非文本。
2. 文件面板打开 `.mindmap.md`（含目录外任意位置）显示导图画布；Ctrl+S / 切标签不会用陈旧文本覆写文件；画布编辑防抖落盘走导图管线；与导图面板同时打开同一导图，编辑冲突走 `file-changed` 出口。
3. 删除文档后导图保留，库列表显示来源失效，删除确认弹窗不再出现导图警示；改名文档后导图 `source` 跟随重连，且 frontmatter 的 `platform`/未知字段不丢失。
4. `mindmaps/` 子目录里的导图出现在库列表；外部在子目录里新建/修改导图，500ms 级延迟内面板刷新。
5. free 模式空面板可初始化 mindmap 面板；面板可拖拽布局、进预设、重启恢复；库列表分全局/vault 两组；无 file 面板时 vault 扫描仍正常工作（引用计数自持）。
6. 从 AI 面板生成导图落全局库，`source` 为会话 URL，点击来源在该平台面板/浏览器打开；休眠 AI 面板作为来源时有提示。
7. v1.3.1 格式的会话导图 JSON 迁移为全局文件后：**记录保留**（仅 `mindmaps` 清空）、快照可继续支撑调整上下文；`local-mindmap-legacy` 伪记录删除；导入旧备份后再次触发清扫；重复运行不产生重复文件。
8. 开发期 `.multichat/mindmaps` 旧文件移入新目录，绑定不丢；`legacyMigrationService` 新迁移产出直接落 `mindmaps/`。
9. legacy QuickPage 侧栏与 workbench 右栏在迁移后仍显示对应来源的导图（数据源切换到新库），不出现空白。
10. `pnpm run lint` / `pnpm run build` 通过，IPC 契约双侧同步。

## 10. 明确不做

- 不改 `MindmapService` 的 Web AI 生成内核与选择器链路；单任务串行维持现状。

**显性技术债（用户确认接受）**：`MindmapWorkspace`（free 内芯）与 `ConversationMindmapPanel`（legacy 快捷窗口壳）各持有一份生成/候选/插入流状态机，未按 6.4 收敛为同一内芯。两侧已实现功能并不等价（capture 路径、插入流细节不同），任何修复需要双处同步。收敛为薄适配壳 + 共享内芯是后续专项任务；拆分前改动导图状态机逻辑必须同时审读两侧。
- 不引入多 `source` 列表；一张图一个来源。
- 不设 `kind` 类型字段（见第 2 节推导规则）。
- 不删除 QuickPage/WorkbenchPage 的既有导图侧栏入口；仅切换数据源（见 7.4）。
- 不做跨全部 vault 的导图聚合索引（见 6.3）。
- `mindmaps` 目录名不做工作区级配置（见 3.1）。
- 导图源码视图不复用 `WorkbenchSourceEditor`、不引入 Lexical（见 5.3）。

## 11. 修订记录（2026-11-29 16:43 +08:00）

UI 对齐与全局库物理合并（用户验收驱动，实施已完成）：

1. **全局库物理并入默认知识库**：取消独立 `<userData>/mindmaps/` 目录，全局导图即默认知识库（`canonicalDefaultWorkspacePath`）的 `mindmaps/` 目录。迁移 C 把旧全局库文件（含子目录）幂等搬入，冲突语义与迁移 B 一致（mtime 较新者占名、`(old N)` 递增退避、零数据销毁）。`globalMindmapRoot()` 改为返回默认知识库路径；`listLibrary` 对绑定 vault 与默认知识库同根时跳过 vault 组去重，全局条目携带默认知识库上下文（文档来源失效判定可解析）；库列表全局组标签显示默认知识库名称。`mindmap-library:list` 载荷扩展 `defaultVaultRoot`。
2. **面板头部复刻文件面板结构**：左区宽度 = 库列表宽度（+ splitter 净宽），内容 = 图标 + vault 下拉 + 库开关（右端对齐库工具行右缘，样式同 FileSidebarToggle）；中段为导图标题 portal 槽位（`data-mindmap-title-slot`），`MindmapEditor` 新增 `titleSlot` prop，标题经 `createPortal` 注入；右区为最大化/关闭。画布内标题行在 free 面板不再渲染。
3. **标题显示态优先**：`MindmapTitleText` 非编辑态为纯文本（`text-body font-medium text-gray-700` 与其他面板头部同款排版），不拦截 pane 拖拽；点击进入编辑态变输入框，blur/Enter 提交、Escape 取消。
4. **来源行统一**：画布左下角浮动 chip 取消，改为输入框上方独立一行——左端为生成来源选择 chip（合并 AI 面板/工作区文档为单一下拉，普通样式不高亮，仅生成模式出现，文档组头显示工作区名），右端为当前导图来源 chip。三处宿主（free 面板、legacy 侧栏、文件标签页）统一。
5. **拖拽贯通**：库工具行空白区为 pane 拖拽把手；标题槽位非输入区域可拖拽；头部各交互控件不触发拖拽。

## 12. 修订记录（2026-11-29 17:26 +08:00）

多工作区来源与悬浮来源行（用户验收驱动，实施已完成）：

1. **生成来源覆盖全部已授权工作区**：文档来源枚举范围 = 绑定 vault + 布局内其他 file/agent/mindmap 面板的工作区（`extraVaultRoots`）+ 默认知识库，按 vault 分组列出（组头显示工作区名）。生成产物落**文档所在 vault**（`mindmapsStart` 的 target 取材料 `workspaceRoot`），与绑定 vault 无关；库列表相应覆盖全部候选 vault，保证成图在本面板可见可达。库内按 vault 分组渲染，绑定 vault 在前、默认知识库（原「全局」组）最后。
2. **生成模式来源预填**：当前导图若为文档来源且文档仍被收录，进入生成模式时预填为该文档——「生成新图」语义是从来源材料出新图（不是拿旧图内容重生成），沿当前图来源再出一张是最自然的默认；每张图只预填一次，不覆盖手动改选。文件标签页编辑器同样预填。
3. **来源行悬浮化**：来源选择 chip 与当前导图来源 chip 改为绝对定位悬浮于画布右下角（输入条上方），脱离文档流——画布在 chip 下方连续渲染，不再出现白色横带。行容器 `pointer-events-none`、chip 各自 `pointer-events-auto`，画布点击不受影响。三处宿主（free 面板、legacy 侧栏、文件标签页）统一。
4. **头部 vault 切换器对齐文件面板**：原生 `<select>` 改为按钮 + `unfold_more` 图标 + `WorkspaceDropdownMenu` 玻璃菜单，按钮排版 `text-body font-medium text-gray-700` 与文件面板一致；菜单内容沿用导图语义（仅全局库 / 布局内工作区 / 打开本地文件夹）。
5. **主进程授权修复**：`teardownWorkspaceRegistration` 不再注销默认知识库的协议授权（`noteManager` 常驻持有该授权，注册池回收曾错误地连根拔掉——默认库作为 vault 被打开又关闭后，其文档生成/落盘全部失效）。
6. **内芯收敛**：`MindmapWorkspace` 移除 `resolveDocumentMaterial`/`vaultDocuments` props，文档枚举与材料解析内化（共享 `resolveVaultDocumentMaterial`）；`FreeMindmapPaneContent` 不再重复读文件树。文档来源键编码 `doc:<vaultRoot>\x01<相对路径>`（SOH 不可出现在合法路径中，分割无歧义）。

「不做跨全部 vault 的导图聚合索引」（第 10 节）条款相应修订：库列表覆盖范围从「绑定 vault」扩为「全部候选 vault」，但仍是按 vault 分组的局部视图，不是全局聚合索引。

## 13. 修订记录（2026-11-29 17:40 +08:00）

侧栏行为与行样式对齐文件面板（用户验收驱动）：

1. **侧栏宽度拖拽改为连续回写**：拖拽期间逐帧调用 onLibraryWidthChange（与文件面板 setLeftPaneWidth 同款语义），宽度真实来源上升到 pane 状态——头部左区（库开关所在列）与库列表同步跟随移动；持久化走 freeWorkbenchStore 既有 400ms 防抖，不产生高频写盘。宿主未接通道时退化为本地覆盖态。
2. **库条目行规范对齐文件树**：行高/内距 py-1 px-2、字号 	ext-body、图标统一为文件树同款 diagram_flow_horizontal indigo 19px、激活态 g-blue-500/10 text-primary font-medium、hover hover:bg-black/5；行间距 space-y-0.5 移除（与文件树密度一致）；失效提示行作为独立第二行 pl-8 对齐标题起点。

## 14. 修订记录（2026-11-29 18:05 +08:00）

生成来源语义收敛与重复副本治理（用户验收驱动）：

1. **「生成新图」语义确定：从来源材料出一张新图，来源被天然固定**。打开一张有来源的导图时，生成模式不提供来源选择（控件只在「全新创建」——无打开导图或导图无来源时出现）；要换来源，用户先收起/关闭当前导图回到全新创建流程。文档来源导图沿用原文档生成并落文档所在 vault；会话来源导图复用与「调整」相同的 live 面板匹配（host 初筛 + 会话键比对）抓取最新内容，匹配不到面板时报错提示。文件标签页编辑器同语义。
2. **重复副本字节级清理**：moveMindmapFileWithConflict 在 mtime 冲突裁决前先做内容比对——字节相同的两份是纯重复副本（实证成因：陈旧主进程在迁移 C 完成后仍按旧 userData 全局库语义重写存量导图，导致 userData 与默认知识库出现完全一致的镜像文件），直接清理源副本，不制造无意义的 (old) 备份；内容有差异才进入冲突裁决。迁移 B/C 共用该 helper，语义一致受益。

## 15. 修订记录（2026-11-29 19:14 +08:00）

空白导图选来源生成（用户提出：手动新建的导图没有绑定来源时，应允许选择来源进行生成）：

1. **入口语义**：无来源导图打开时，生成模式的来源选择控件保持可用（控件显隐逻辑未变，因为「导图无来源」本就属于全新创建态）；选定来源并提交生成后，生成结果**就地接管这张空白图**——沿用空白图的 id 落盘，同根就地覆盖、跨根等效移动（写新根后删原位置文件），面板上打开的导图状态延续，不产生孤儿空白文件。
2. **真空白判定（安全边界）**：无来源 ≠ 空白。用户可能手工编辑过无来源导图，就地覆盖会销毁手工内容。判定标准为共享 helper `isBlankMindmapContent`（`src/shared/utils/mindmap.ts`）：除根标题（`# xxx`）外没有任何实质内容才算真空白。渲染层提交时只做初判（`saveSnapshot` 后的最新正文）；**主进程落盘前复检**——生成期间用户可能继续输入，目标不再空白或已删除/重复时放弃接管、退化为新图（新 id），绝不销毁手工内容。
3. **来源类型全覆盖**：会话来源（`addMindmap` 路径）与材料直达/文档来源（`placeGeneratedMindmap`）统一支持接管；`addMindmap` 新增 overwrite 参数复用空白图 id，跨根清理抽取为 `removeCrossRootCopiesUnlocked` 私有 helper 供两条路径共用（均不经 serial 重入，无死锁）。
4. ~~库外文件不参与接管~~（已被 §19 作废：成员资格去目录化后不存在库外概念，有合法 id 的空白导图在任意位置都可接管）。

## 16. 修订记录（2026-11-29 19:41 +08:00）

快照采集并集合并（修复「采集较短」错误永久僵局）：

1. **问题**：updateSnapshot 的「只增不减」守卫（新采集短于已存快照即拒绝采纳）配合 captureMindmapSource 的硬错误校验，会在 DOM 采集不稳定的场景下永久僵局——ChatGPT 长对话虚拟化只加载窗口内轮次、深度研究报告/思考区的折叠状态随交互变化，单次采集经常比历史快照短，一旦触发就永远过不了校验，错误横幅也无法关闭。
2. **修复**：updateSnapshot 改为并集合并（mergeTranscriptSnapshots，src/shared/utils/noteTranscript.ts）：已存快照原样保留，新采集的块与已存轮次做顺序对齐去重，未命中的块（新轮次/编辑过的轮次）追加到末尾——数据永不丢，会话变长后的新轮次也能进快照。硬错误收窄为「一个角色轮次都没匹配到」的结构性失败（选择器失效或页面未渲染），静默用过期快照生成比报错更糟。
3. **取舍**：追加的块可能与真实时序有偏差（缺块补齐排末尾），导图生成与批注查找只关心内容覆盖，可接受；编辑过的轮次会产生新旧两份，宁留噪音不丢数据。
4. **错误横幅可关闭**：导图面板与文件标签页编辑器的错误条加关闭按钮。

## 17. 修订记录（2026-11-29 19:58 +08:00）

来源 chip 显示与打开行为修复：

1. **chip 显示的平台名按来源 URL 的 host 推导**（去 www 前缀后与模型目录匹配），不再使用 frontmatter 的 platform——platform 记的是生成平台（用什么 AI 出的图），与来源会话平台是两回事：导图可以在元宝里生成而来源是 Gemini，混用导致 chip 显示错误平台。
2. **点击会话来源一律在应用内打开**（openConversationInLayout 共享 helper，自由工作台的导图面板与文件标签页编辑器共用）：已有平台匹配的 ai 面板直接导航（休眠面板更新快照 URL 后唤醒）；无匹配面板时新建对应平台的 ai 面板，用休眠快照通道把目标会话作为初始页面（dom-ready 自动唤醒）；仅当平台不在模型目录或面板数量达上限时才退化系统浏览器。来源会话的采集/追问/生成上下文能力只在 ai 面板里成立，跳浏览器等于丢弃这些能力。
3. legacy 窗口（布局未初始化）自然退化为系统浏览器打开，行为与之前一致。

## 18. 修订记录（2026-11-29 23:10 +08:00）

绑定工作区菜单收尾：消除「仅全局库」遗留概念（用户验收反馈：全局库已物理并入默认知识库，菜单同时出现「仅全局库」与默认知识库两行让用户以为有两个存储位置）。

1. **菜单首行改为默认知识库**（显示其目录名，图标 home 对齐文件面板的预设工作区语义），内部仍以 null 绑定表达——null 绑定在物理合并后的含义本就是「默认知识库」，只是保留了懒自动跟随的行为差异。原「仅全局库」行删除。
2. **归一处理**：绑定默认知识库路径与 null 绑定物理同源，bindVault / 打开文件夹时把默认路径归一为 null 持久化，避免同一状态出现两份表达；存量布局中把默认知识库作为普通 vaultPath 持久化的面板按有效绑定归一展示与去重。布局内工作区列表过滤掉默认知识库路径，消除重复行。
3. **头部按钮**：未绑定（null）时直接显示默认知识库名，与库列表分组的组头标签一致——用户在界面任何位置都只看到「MultiChat Vault」一个名字，不再出现「全局」。
4. 代码内部 vocabulary（`global` scope、`globalMindmapRoot`、`global` 库列表组键）保持不变——它是寻址与合并的语义概念，不是存储位置；相关注释同步更正为「全局库 = 默认知识库 mindmaps/」，避免后来者按注释去找不存在的 userData 目录。

## 19. 修订记录（2026-12-05 22:55 +08:00）

导图库成员资格去目录化（用户提出：.mindmap.md 文件可以在任意目录打开编辑，为什么库成员必须住 mindmaps/——两套语义自相矛盾，且移动/新建导图会出现「能打开但不在库里」的隐形坑）：

1. **成员资格收敛为「后缀 + frontmatter id」**：`.mindmap.md` 后缀本身已自描述导图身份，扫描范围从 `mindmaps/` 子树扩大到整个工作区根（排除 `.git`/`.multideck`/`node_modules` 等与文件树一致的高噪目录，复用 `isWorkspaceIgnoredPath`）。`mindmaps/` 降级为生成导图的默认落盘位置，不再有成员资格语义；顶层 `mindmaps` 目录的受管锁定同步解除。
2. **扫描即收养**：扫描遇到无 id 键的导图文件时原地补写 frontmatter id（字节级最小介入——已有 frontmatter 则插入 id 行，否则前置最小 frontmatter；保留 BOM 与 CRLF/LF 风格），外部创建/手写的导图落进工作区即入库，与编辑器「保存即收养」语义一致但更及时。已有 id 键但值非法的文件不覆盖用户内容，仍按 unreadable 上报。文件树新建导图在落盘时直接带 id（`workbenchService.createNode`），不经收养窗口。
3. **寻址全部就地**：`readMindmapFile`/`writeMindmapFile`/`renameMindmapFile` 解除 mindmaps/ 归位假设，同 id 覆盖、保存、文档改名联动都发生在文件原目录；`allocateMindmapFileName` 增加目标目录参数（默认 mindmaps/）并返回 vault 相对路径。文件标签页编辑器保存管线分支条件从「在 mindmaps/ 内」改为「有合法 frontmatter id」，空白导图接管同理。
4. **watcher 收敛**：删除 noteManager 自建的逐目录 mindmap watcher，导图外部变更感知改为订阅工作区递归 watcher 的去抖事件流（`onWorkspaceFsEvent`）。监听器在去抖回调里无条件触发、不挂广播路径——自写抑制窗口会吞掉同批次的外部改动；自写/外部区分沿用逐文件指纹比对（`notifyExternalMindmapChange`），扫描中收养写盘补记指纹避免误判。只处理扫描缓存已建立的根，从未使用导图的工作区零成本。
5. **库列表显示所在文件夹**：位置成为变量后，同名导图靠路径区分。条目标题下方加 caption 小字显示工作区相对父目录（根目录条目不显示），开头截断（rtl 技巧）保末尾层级可见，完整路径放 tooltip。
6. §15 第 4 条「库外文件不参与接管」同步作废：不存在库外概念，有合法 id 的空白导图在任意位置都可被生成接管。
