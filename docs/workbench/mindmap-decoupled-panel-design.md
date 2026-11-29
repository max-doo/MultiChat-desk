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

### 3.3 对话导图的归属选择

新生成导图的归属由材料来源决定：从 AI 对话生成 → 全局库；从工作台文档生成 → vault 的 `mindmaps/`。不提供「生成时选目标库」的选项——归属由材料来源天然决定，多一个选择只会制造放错位置的入口。用户确实想要 vault 里的副本时，可以把 `.mindmap.md` 文件直接复制进 vault（文件即索引，放进去即被收养）。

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

### 6.3 面板形态

```
┌──────────────────────────────────────┐
│ [图标] 导图          [切换vault] [×] │  PaneChromeHeader
├──────────┬───────────────────────────┤
│ 库列表    │  画布（MindmapEditor）     │
│ · 导图A   │  或空态：新建/生成入口     │
│ · 导图B   │                          │
│ 来源图标  │  底部：生成/调整输入条     │
└──────────┴───────────────────────────┘
```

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
- 不引入多 `source` 列表；一张图一个来源。
- 不设 `kind` 类型字段（见第 2 节推导规则）。
- 不删除 QuickPage/WorkbenchPage 的既有导图侧栏入口；仅切换数据源（见 7.4）。
- 不做跨全部 vault 的导图聚合索引（见 6.3）。
- `mindmaps` 目录名不做工作区级配置（见 3.1）。
- 导图源码视图不复用 `WorkbenchSourceEditor`、不引入 Lexical（见 5.3）。
