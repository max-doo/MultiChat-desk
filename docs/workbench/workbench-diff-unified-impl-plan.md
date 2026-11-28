> Created: 2026-11-28 19:41 (+08:00)
> Revised: 2026-11-28 20:09 (+08:00) — 独立审查第一轮返修：B1 复制语义显式裁决、B2/B3 坐标系与数据源契约重写（fm/body 分离 diff）、B4 排除面补全至六点位（gutter 过滤 + 结构比较）、I1 hook 挂载层级、I2 debounce 统一 700ms、I3 大文档交互、I5 先例计数修正、S1 插件切分（纯展示投影 + 独立审阅交互层）、I7 快捷键裁决、S2 步骤顺序、S4 重复段删除、S5/S6/S7
> Revised: 2026-11-28 20:27 (+08:00) — 第二轮审查返修：B1' 复制机制终裁（HTML flavor 复活路径经源码证实不成立——同编辑器粘贴优先消费 JSON flavor 原样重建幽灵节点；改为定制 COPY_COMMAND 归一化序列化，三 flavor 一致携带被删文本，text/plain 降级消失）、exportDOM 禁用 strikethrough 语义标签、I1' 信封保真契约（joinMarkdownEnvelope，消亡判定成败关键）、I2' 大文档审阅 pill 挂载源码分支消灭死端、I3' 原文档模块映射表、I4' flushActiveEditorSync 统一入口、I5' diff 模式大文档回落、S1' 重复段清除、S2' 词级校验简化（直接 getTextContent）、S3' fm hunk 面板强制展开、footnotes 交集核实结案
> Revised: 2026-11-28 20:34 (+08:00) — 第三轮终审放行（可按阶段开工），顺手修掉五项一行级遗留：2.8 符号名勘误、CUT_COMMAND 同挂、归一化变换细节（块级幽灵须 paragraph 包裹）、大文档批量手术写盘通道点破、flush 入口跨功能标注

# Markdown Diff 能力统一实施文档（版本对比 + Agent Diff 批准）

本文档是 `workbench-version-compare-design.md`（版本对比编辑模式 + 提交胶囊）与 `agent-diff-review-design.md`（Agent 变更内嵌审阅）两份设计文档的**统一实施层**。两份原文档继续作为各自功能的交互与语义权威，本文档负责三件事：

1. 把两个功能的共享基础设施收敛为**一套**契约与模块清单，任何一方不得平行实现；
2. 裁决两份文档之间直接冲突或留白的交叉点，并显式标注对原文档的修订（凡本文档与原文档冲突之处，以本文档为准，修订理由逐条写明）；
3. 给出跨功能的统一分期实施顺序、验收标准与风险登记。

实施时以本文档为任务拆分依据；交互细节、边界矩阵、操作语义表等未在本文档复述的内容，回查两份原文档对应章节。引用代码位置一律用符号名，不用行号（行号会漂移）。

---

## 1. 两个功能的一句话定位

| | 版本对比 | Agent Diff 批准 |
| :--- | :--- | :--- |
| 基线 | Git HEAD | Agent 首次修改前的原文快照（sidecar 持久化） |
| 回答的问题 | 自上次提交以来我改了什么 | Agent 把文档改成了什么样 |
| 核心操作 | 边审边编辑 + 单文件提交 | 逐 hunk / 批量 接受·拒绝 + 审阅撤回 |
| 载体 | 第三编辑模式「版本对比」 | 预览模式上的投影 + hover 操作 + 顶部 pill |
| 持久化 | 无（Git 即状态） | `.multichat/diff-review/` 基线 blob + index |

两者在 diff 引擎、块对齐、投影节点、写盘防线、外科式更新上的需求**完全一致**，差异只在基线来源、操作语义与持久化。共享层必须按"基线无关"设计：投影层只消费 `(baselineText, currentText)` 对，产出纯展示投影与结构化 diff 数据；它不认识 Git、不认识审阅记录、**不含任何交互操作语义**——审阅的接受/拒绝交互属于其上层的独立层（见 2.3）。

---

## 2. 冲突裁决汇总

实施前必须统一认知的裁决，每条附理由。标注「修订」的条目表示对某份原文档既定表述的推翻，审查时重点核对。

### 2.1 插入高亮节点：独立 DiffMarkNode，不复用 MarkNode【修订版本对比文档】

版本对比文档提出"复用 `@lexical/mark` 的 MarkNode、独立 `vdiff-*` id 命名空间"；Agent diff 文档提出独立 `DiffMarkNode`。**裁决：独立 `DiffMarkNode`（inline ElementNode，`extractWithChild`）**，技术依据已经代码核验成立：

- `WorkbenchAnnotationPlugin` 的 `cleanMarkNodes` 在标注双侧加载完成后，**解包所有 id 不在有效标注集合内的 MarkNode**（无 id 节点更是无条件解包）。diff 投影若复用 MarkNode，任何 id 前缀都会被标注系统的例行清理拆掉，命名空间隔离不成立。
- `wrapRange` 的重叠检查沿父链认一切 `$isMarkNode`，复用 MarkNode 会造成 diff 高亮区阻断标注、标注区阻断 diff 投影的双向污染。
- 成本侧：导出剥离点 `$serializeNodeSubtreeWithoutMarks`（`markdownSourceMap.ts`）是单点函数，扩展支持 `DiffMarkNode` 解包提升 children 只需一处改动，"零新增成本"在独立节点方案下同样接近零。

`DiffMarkNode` 只携带展示语义（绿色底色），无 id、无操作含义。版本对比文档的 `vdiff-*` 命名空间方案作废。

### 2.2 复制语义：复制包含被删文本【修订 Agent diff 文档 5.6 目标行为】

两份原文档在此直接冲突：版本对比文档 2.3 要求"复制-粘贴即复活"（幽灵文字复制粘贴回正文即成为真实内容，这是**唯一**的删除恢复路径）；Agent diff 文档 5.6 的目标行为是"复制内容不含被删文本（拒绝前它不属于文档）"。

**裁决：复制出口归一化——选区中的 diff 节点在复制序列化时还原为普通文本，三个 flavor 一致携带被删文本**。理由与机制：

- 版本对比的复活路径是唯一性的，没有替代通道，不可牺牲。
- Agent diff 的"排除删除内容"目标有替代通道满足：拒绝操作本就是一等公民按钮，用户不需要靠"复制出去的就是干净的"来间接获得干净文本。

配套机制裁决（已经过两轮事实修正，本轮为终稿）：

- `getTextContent()` 必须保持**文档事实语义**：`DiffDeletionNode`/`DiffGhostBlockNode` 的 `getTextContent()` 返回**空串**——幽灵文本不是文档内容。若返回被删文本，标注锚点偏移、块文本模型、空段落判定等一切 `getTextContent` 消费者都会被幽灵文本污染，爆炸半径远大于复制便利。
- **HTML flavor 复活路径不成立，已否决**（第二轮审查证实）：Lexical 粘贴管道优先级为 `application/x-lexical-editor` JSON flavor 先于 `text/html`——同编辑器复制-粘贴必然命中 JSON flavor（namespace 匹配），幽灵节点会被 `$generateNodesFromSerializedNodes` **原样重建为野生 decorator 原子岛**，700ms 后投影重算把它当"既有 diff 节点"清掉，用户看到"粘贴闪现即消失"。复活在主场景完全断裂。且 `<s>`/`<del>`/line-through 内联样式会被 HTML 导入映射为 strikethrough format，markdown 序列化为 `~~文本~~` 落盘——复活即污染。两条独立死刑。
- **终裁：定制 `COPY_COMMAND` 归一化序列化**。注册高优先级 copy 处理器（**同一处理器同时挂 `CUT_COMMAND`**——剪切走独立命令通道，不挂则跨幽灵选区的剪切同样产出未归一化的僵尸 JSON；实现要点：rich-text 默认处理器在最低优先级，自定义处理器不含 diff 节点时 `return false` 即正确落回默认行为）：选区**不含** diff 节点时放行默认行为（零干预，常规复制路径性能与行为不变）；含 diff 节点时，先将选区序列化 JSON 做归一化变换——行内 `DiffDeletionNode` 直接替换为携带其保存文本的 TextNode JSON、块级 `DiffGhostBlockNode` 替换为 **paragraph 包裹的** TextNode JSON（裸 TextNode 不是合法顶层节点）、`DiffMarkNode` 解包提升 children——再对归一化结果分别产出三个 flavor 写入 clipboardData（JSON flavor 用归一化 JSON、HTML flavor 由归一化节点经影子状态导出（`exportSingleTopLevelNode` 的 rootShell 模式为仓内既有先例）或 scratch 编辑器导出、text/plain 为归一化纯文本）。效果：同编辑器粘贴走 JSON flavor 得到**纯文本节点**（复活成立且无 strikethrough 语义）；外部粘贴 text/plain 同样包含被删文本——**第一轮声明的 text/plain 降级直接消失**，复制所见即所得全风味一致。
- 否决项备查：**不得**让幽灵节点 `exportJSON` 输出 TextNode JSON 来"骗"粘贴管道——`exportJSON` 同时是写盘剥离与标注不变量校验的输入，在该层说谎会把防线爆炸半径扩大到所有 exportJSON 消费者。
- 词级校验**直接使用 `block.getTextContent()`**，不做专门的"投影感知提取"：幽灵空串契约 + DiffMarkNode children 即正文原文，普通提取天然就是投影感知的，平行实现没有存在必要。

Agent diff 文档 5.6 中"复制内容不含被删文本"的目标行为作废（复制所见即所得）；其"`getTextContent()` 定义为空串"的机制约定**保留**；原文遗留的"Ctrl+C 跨越 DiffDeletion 选区行为实测定性"验收项改为硬验收：同编辑器粘贴幽灵文本复活为普通正文（无 `~~` 污染）、外部纯文本编辑器粘贴含被删文本、无 diff 节点选区的常规复制行为零变化。

### 2.3 投影层与审阅交互层分离：纯展示投影插件 + 独立审阅交互层【修订两文档的插件划分】

两份原文档各规划了一个投影插件（`WorkbenchVersionDiffPlugin` / `WorkbenchDiffReviewPlugin`）。第一版统一文档曾裁决为"单一插件 + `interactive` 配置开关"，审查后推翻：**投影插件不含任何 `interactive` 标志**，架构改为两层：

- **`WorkbenchDiffProjectionPlugin`**（共享层）：纯展示、基线无关。输入 `(baselineText, currentText)` 对，负责词级高亮投影、幽灵节点、外科式更新、写盘防线，并对外**发布结构化 diff 结果**（块归属后的 hunk 行区间数据）。它不认识审阅、不提供任何操作入口。
- **`WorkbenchDiffReviewLayer`**（Agent diff 独有层）：只在预览模式挂载，消费投影层发布的结构化 diff 数据，负责 hover ✓/✗ 按钮、frontmatter hunk 聚合呈现、手术操作与审阅 pill 联动。

理由：第一版方案把审阅独有职责（hunk 行区间输出、frontmatter 聚合）塞进本应基线无关的投影层，违背本文档第 1 章自立的"投影层不认识审阅记录"原则；且两功能的互斥由**挂载规则**保证（2.4），不依赖插件内部配置互斥，交互层独立后投影层更薄、两功能演化解耦。

### 2.4 模式语义与挂载互斥规则

- 编辑模式为 `wysiwyg`（预览）：**仅当当前文件存在审阅记录时**挂载投影层，基线为审阅基线；审阅交互层同步挂载。无审阅记录时预览模式无任何 diff 投影——版本对比的红绿是用户在「版本对比」模式下主动选择的沉浸式视角（原文档的产品定位），预览模式不做常驻环境式 diff 层。
- 编辑模式为 `diff`（版本对比）：挂载投影层，基线唯一锚定 **HEAD**；审阅交互层不挂载（无 hover 操作、无审阅 pill）。
- 源码模式：投影层不挂载（CodeMirror 画布不做投影，一期）；`useDiffProjection` 的数据计算**不依赖投影层挂载**（见 3.7 挂载层级裁决），胶囊统计照常更新。

两套红绿在同一时刻只呈现**一种**基线口径，绝不混排；切模式或审阅消亡时口径切换，由 diff 现算天然完成，无状态迁移。

用户在对比模式里的编辑照常改变 D，被两种基线的 diff 各自吸收（D 唯一事实源）。文件树 badge、审阅记录生命周期与编辑模式完全无关。

### 2.5 悬浮控件布局分层（三控件共存定位契约）

| 控件 | 位置 | 出现条件 |
| :--- | :--- | :--- |
| 提交胶囊 `WorkbenchCommitCapsule` | 右上 `absolute top-3 right-3` | markdown 文件 + 基线状态 ok/untracked + 增删统计大于 0，**三种模式均可见** |
| 审阅 pill `DiffReviewTopPill` | 顶部居中（pointer-events 分层浮动，原型为 sticky top-center） | 预览模式 + 当前文件有待审阅 diff |
| `WorkbenchStatusPill`（既有） | 右下 | 既有逻辑不动 |

对比模式下审阅 pill 不出现（2.4）；预览模式下两者同现时分据顶部居中/右上天然错开。全部遵循 `DESIGN.md` token 与毛玻璃 pill 视觉同族。

### 2.6 单文件提交不清算 Agent 审阅状态

`commitFile` 成功后：HEAD 基线前进 → HEAD 口径投影与胶囊统计清零、gutter 刷新。**审阅基线是独立 sidecar 数据，不随 Git 提交收敛、不消亡**——提交是版本控制行为，批准/拒绝是审阅行为，两者正交。用户可能"先提交一版，再继续审 Agent 的改动"，也允许"审完再提交"，两条路都必须走通。

补充事实声明（git 行为已实验验证）：`git commit -m msg -- <path>` 提交的是**工作树当前内容**而非 index 快照。对本功能这恰是所需语义（强制 flush 后工作树即用户所见），`add` 先行实际只对未跟踪新文件必要。推论：用户若在外部做过 `git add -p` 部分暂存，胶囊提交会把该文件工作树全部内容提交，覆盖其部分暂存意图——这与界面"仅此文件"的承诺一致，但文档如实声明，不作为 bug 处理。

### 2.7 撤销语义三层分离

| 层 | 机制 | 覆盖范围 |
| :--- | :--- | :--- |
| 编辑层 | Lexical undo 栈 | 用户正文编辑；投影更新以 `HISTORIC_TAG` + `discrete` 排除在外 |
| 审阅层 | 审阅撤销栈（内存态，`(B,D)` 对快照，staleness 严格相等闸） | 接受/拒绝操作，`Ctrl+Alt+Z` 与 pill 撤回按钮入口 |
| Git 层 | 无撤销 | 提交不可撤，这是 Git 语义本身，界面不做"撤销提交"承诺 |

**快捷键注册裁决**（修订第一版"不可达或静默无效"的非裁决措辞）：`Ctrl+Alt+Z` 的键盘监听**只在审阅交互层挂载时注册**——对比模式与无审阅记录的预览模式下该快捷键彻底不绑定，按键落入编辑器默认行为（无操作），不存在"静默吞掉"的中间态。审阅操作引发的 `sync-external` 重载携带 `HISTORIC_TAG`（不进编辑层撤销栈），与投影更新同一套排除机制。

### 2.8 其余统一约定

- 投影更新统一打 **`'diff-projection'`** 单个 tag（不分功能设子 tag），一次性登记进 `MarkdownSyncPlugin` 的 sync listener 跳过名单（现状五项：sync-external/annotation-sync/code-exit/table-resize/pending-insert-preview）。
- `EditorMode` 扩展为 `'wysiwyg' | 'source' | 'diff'` 仅此一处改动，按 tab 记忆的恢复逻辑（`workbenchStore.ts` 中 `sanitizePersistedTabs` 的枚举过滤、`syncOpenTabs` 的 `restoredEditorMode`、store 水合三处）同步扩展枚举判断。
- 行级 diff 统一使用结构化输出 `diffLinesStructured`（双侧行区间 + 删除行原文），胶囊统计、幽灵重建、hunk 手术是同一份数据需求。
- diff 计算大文件 worker 分流复用 `useGitLineDiff` 既有通道（4000 行阈值），两个功能共用同一调度基础设施。
- **debounce 统一为 700ms**【修订 Agent diff 文档的 600ms】：原文档两值并存的理由（"对比模式连续编辑节拍宜宽"）经审查不成立——审阅模式下"看着 diff 顺手改"同样是连续编辑，同一理由得出两个数值是随意性而非设计。统一 700ms，实测有需要再分化。

---

## 3. 共享基础设施契约（单一事实源）

### 3.1 utils/diffCore.ts — Myers 内核提取

- 从 `gitDiff.ts` 提取整数数组 Myers 实现为共享模块，`gitDiff.ts` 改为调用方。
- 硬性约束：**gutter 现有行为字节级回归**，这是全仓风险面，提取后第一项验收就是 gutter 抽查。
- 熔断参数沿用现有 `MAX_DIFF_STEPS` 5,000 上限与 worker try/catch 截断保护（既有教训，不得回退）。

### 3.2 utils/diffLinesStructured.ts — 结构化行级 diff

输出操作序列 `{ type: 'keep'|'insert'|'delete'|'modify', baseStart, baseEnd, currStart, currEnd, baseLines, currLines }`，保留双侧行区间与被删行原文。`gitDiff.ts` 面向 gutter 的折叠输出（`lineMarks` + `deletedAfter`）改为从结构化结果派生，保证单一事实源。统一在 LF 归一化空间工作（CRLF→LF 输入侧归一），与 `gitDiff.ts` 既有口径一致。

### 3.3 utils/diffWords.ts — CJK 词级 diff（纯展示层）

- token 化：CJK 逐字、拉丁字母/数字连续成词、空白连续、标点独立。不自建依赖，jsdiff 按空格分词对中文失效是自研的直接理由。
- Myers 核心复用 `diffCore`；后处理两级：`mergePairs`（相邻纯插入+纯删除合并为替换对，保证"旧词删除线紧跟新词"的阅读序）+ `shift` 边界右移（重复字串下收敛碎片边界，diff-match-patch cleanupSemantic 同款思想）。
- 熔断：单块 token 大于 2000 或预估编辑步大于 800 → 该块降级为纯块级标识。降级只损失展示精细度，不产生任何错误。
- 展示分组合并：间隔小于 3 个保留 token 的变更并入同一高亮组。
- **两个功能中词级结果都只服务展示，永不携带操作语义**。

### 3.4 utils/blockAlign.ts — 块对齐管道提取

`scanMarkdownSourceBlocks` + `alignWithPatienceAnchors` + patience 锚点 LIS + `mapApproximateSegment`（目前是 `WorkbenchGitGutterPlugin.tsx` 的本地函数，已核实未导出，必须提取）合并为共享模块。gutter 与 diff 投影共同消费，gutter 行为回归验证。块归属以 D 侧扫描为准（投影目标），B 侧扫描服务删除内容定位。

### 3.5 投影节点体系（DiffProjectionNodes.tsx）与写盘防线

三个节点，单一实现：

1. **`DiffMarkNode`**：inline ElementNode，`extractWithChild`，children 为正文原有文本，绿色底色。
2. **`DiffDeletionNode`**：inline DecoratorNode，保存被删文本，渲染红色删除线原子岛；`getTextContent()` 返回空串（文档事实语义，见 2.2）；`exportDOM` **禁用 `<s>`/`<del>` 标签与 line-through 内联样式**（会被 HTML 导入映射为 strikethrough format、markdown 序列化为 `~~` 落盘），删除样式一律由 CSS class 承载——正常复制路径已被 2.2 的 COPY_COMMAND 归一化接管，此约束为纵深防御。
3. **`DiffGhostBlockNode`**：块级 DecoratorNode，保存被删块原始 markdown 源码，灰底红字删除线原子岛；`getTextContent()` 显式契约返回空串（写进契约防框架默认行为漂移）。

**写盘防线：六个点位显式枚举**（不依赖"grep 先例"发现——先例之外必有新增交互点，已核实两处无先例）。实施时对每一点位落地并列入验收清单：

| # | 点位 | 位置 | 有无 PendingInsert 先例 |
| :--- | :--- | :--- | :--- |
| 1 | 单块导出剥离：`DiffMarkNode` 解包提升 children；decorator 节点不导出文本 | `$serializeNodeSubtreeWithoutMarks` / `exportSingleTopLevelNode`（markdownSourceMap.ts） | 有（MarkNode 剥离 / PendingInsert 顶层 guard） |
| 2 | 增量拼装顶层遍历跳过 `DiffGhostBlockNode`（不拼装、不产生分隔符） | `assembleIncrementalMarkdown` | 有 |
| 3 | 标脏排除：投影节点不参与 dirty 标记 | `collectDirtyTopLevelBlocks` | 有 |
| 4 | **结构比较排除**：顶层节点链顺序/数量比较跳过 `DiffGhostBlockNode`——幽灵块随每次重投影增删，若计入则 `hasStructuralChanges` 恒真，零拷贝快速路径永久失效。**与点位 3 是同一函数内两套独立逻辑，只标脏排除挡不住这一半** | `collectDirtyTopLevelBlocks` 内的结构比较段 | **无先例**，必须显式处理 |
| 5 | **gutter 顶层节点过滤同步排除**：`WorkbenchGitGutterPlugin` 的块对齐以过滤后的顶层节点数组与扫描块对齐，幽灵块不过滤则 1:1 fast-path 永久失配、退回近似对齐后色条错位——直接打破阶段一的 gutter 回归验收 | `WorkbenchGitGutterPlugin.tsx` 顶层节点 filter 处 | 有（PendingInsert filter）但**必须同步扩展**，漏扩展即回归失败 |
| 6 | sync listener tag 登记：`'diff-projection'` 加入跳过名单 | `MarkdownSyncPlugin.tsx` | 有（五项名单） |

另外两道通用兜底：所有投影 update 携带 `['diff-projection', HISTORIC_TAG, SKIP_SELECTION_FOCUS_TAG]` + `discrete: true`；幽灵节点注册输出空串的 markdown transformer，即便前述全部失效污染也不以可读形式落盘。

**先例计数勘误**（修订第一版失真的表述）：`PendingInsert` 相关引用全仓合计 15 处，分布 5 个文件——`markdownSourceMap.ts` 6、`MarkdownSyncPlugin.tsx` 4、`workbenchFootnotes.ts` 2、`WorkbenchGitGutterPlugin.tsx` 2、`PendingInsertNode.tsx` 1。其中 footnotes 与 gutter 的 4 处恰是第一版排除清单漏分析的遍历点，此教训即"点位 4/5 必须显式枚举"的直接依据。

**footnotes 交集核实结论**（第二轮审查完成核实，无需新增第七点位）：`workbenchFootnotes.ts` 的遍历遇 decorator 节点自然终止递归，`DiffGhostBlockNode` 不会被扫描脚注定义——且这恰是正确语义（被删内容里的脚注定义不属于当前文档）。唯一边角：脚注 nextId 计算不感知幽灵内已占用 id，用户在删除内容复活前新建同 id 脚注、复活后出现重复定义——影响边际，接受并如实记录。

### 3.6 坐标系与数据源契约【本次返修新增，解决 B2/B3 阻断级问题】

**D 侧数据源**：D = `MarkdownSyncPlugin` 同步输出的 **markdown 源码**（LF 归一化），与写盘管道同源——所见即所审。版本对比原文档 4.4 的"编辑器当前纯文本 D（逐块提取）"表述**作废**：行级结构化 diff、格式修改块判定（纯文本不变、源码变）、行区间手术全部作用于源码，纯文本里根本没有 `**`、链接语法与 frontmatter。纯文本只用于块内**词级展示层** diff。

**frontmatter / body 坐标系分离**：diff 输入不是整文件一锅端，而是**两段独立 diff**：

```
parseMarkdownWithFrontmatter(B) → B_fm,  B_body
parseMarkdownWithFrontmatter(D) → D_fm,  D_body

diffLinesStructured(B_body, D_body)  → body diff（块归属/投影/手术主输入）
diffLinesStructured(B_fm,   D_fm)    → fm diff（规模极小）
```

裁决理由：`scanMarkdownSourceBlocks` 的 `SourceBlock.startLine/endLine` 是 **bodyRaw（LF 归一化）坐标系**（已核实注释语义）。body-only diff 使行号与块扫描坐标系天然一致，块归属、投影、手术行区间全部零换算；若整文件 diff，fm 行数变化会使偏移量成为变量，换算点散落在归属/幽灵定位/手术多处，每个都是错位风险。

各消费方口径：

- **投影与块归属**：只消费 body diff，行号即 body 坐标，零换算。
- **手术**（Agent diff）：body 手术直接在 body 文本上按行区间执行；fm hunk 手术作用于 fm 文本（Agent diff 语义为整体替换：接受则把 fm 基线区间吃入 D_fm，拒绝则 D_fm 回滚为 B_fm）。
- **信封保真契约**【本轮新增，决定消亡判定成败】：手术完成后的重组**必须复用 `joinMarkdownEnvelope` 与 envelope 语义**（BOM、`frontmatter` 字段自带 `---` 定界行不得重复拼接、`convertEol` 按原 EOL 风格回写、`hadTrailingNewline` 末尾换行保留），**禁止裸字符串拼接**。若重组丢失末尾换行或 BOM，B 与 D 在 LF 归一化逐字节相等的消亡判定下永久不等——审阅记录永不消亡、文件树 badge 变僵尸。`parseMarkdownWithFrontmatter` 在无 fm 时 `frontmatter` 为 null，fm diff 输入侧统一 null 归一为 `''`；重组后走 `sync-external` 重载。
- **胶囊统计**（版本对比）：`+N −N` = body diff 统计 + fm diff 统计相加（与用户直觉的 `git diff` 统计口径一致）。
- **fm hunk 聚合**（Agent diff 独有）：fm diff 非空时聚合为**一个块级 frontmatter hunk**，呈现在 frontmatter 面板区域，整体接受/拒绝，不做行内展开（延续原文档语义）；**fm hunk 存在时面板强制展开**（面板可折叠，收起态下 hunk 不可见不可操作）。版本对比侧 fm 不做投影（一期），只进统计。
- **fm 为空侧的边界**：文件无 fm（两侧均无）时 fm diff 恒空、零成本；一侧有一侧无（Agent 新增/删除 fm）时按普通行级 diff 自然处理（全部插入/全部删除）。null 归一为 `''` 后参与 diff（见上）。

### 3.7 useDiffProjection.ts — diff 计算编排 hook

**挂载层级裁决**（解决"源码模式下胶囊统计无数据源"问题）：hook 挂在 `WorkbenchEditor` 的 **markdown 分支容器层**，不挂在 Lexical 上下文内、不属于投影插件内部。输入 D 取自 sync 管道同步出的 markdown 源码（与编辑器模式无关——源码模式 CodeMirror 编辑同样经 sync 管道落盘，D 同源）。职责：基线加载缓存（`blobSha`/记录版本为缓存键 + requestSeq 防竞态）、700ms 防抖调度（IME 组合期间暂停）、worker 分流、**单源分发**给三个消费方——投影插件（预览/对比模式）、提交胶囊统计（三模式）、审阅交互层（预览模式）。

版本对比原文档的 `useHeadDiff` 与 Agent diff 原文档的 `useDiffReviewDiff` 统一为此 hook，不平行实现。

### 3.8 WorkbenchDiffProjectionPlugin.tsx — 纯展示投影插件

数据流（基线无关）：

```
(B_body, D_body) + 块对齐管道
  → modified 块内 diffWords 词级高亮（纯展示）
  → 每块投影指令集（插入高亮区间 / 行内幽灵片段 / 块间幽灵块）
  → 按块外科式 editor.update（'diff-projection' + HISTORIC + SKIP_SELECTION_FOCUS, discrete）
  → 发布结构化 diff 结果（块归属后的 hunk 行区间，供审阅交互层消费）
```

核心机制契约：

- **按块外科式更新**：每个顶层块计算投影签名（块文本哈希 + 该块 diff 结果哈希 + **相邻块间幽灵归属的联合签名**——幽灵块归属变化必须纳入前后两块的联合签名，否则幽灵位置滞后），签名未变的块零节点操作。禁止任何形式的整树重建。
- **选区保持**：重投影前记录选区块内纯文本偏移锚点（参照标注系统 exact/prefix/suffix 锚定模式），投影后按锚点恢复。必做项——"看着 diff 顺手改"是最高频场景。
- **重算节拍**：编辑变更后 700ms debounce 重算，IME `compositionstart/end` 期间暂停。
- **降级矩阵**（两功能共用）：词级校验失败块 / 代码块 / 表格 / 公式 / 图片 / 跨块 modify / 1:N 复合段 → 整块底色标识，放弃词级展开。格式修改块（纯文本不变、源码变）→ 琥珀色整块标识。词级校验直接使用 `block.getTextContent()`，其正确性由幽灵空串契约与 DiffMarkNode 结构天然保证（2.2）。
- **投影重算与标注的相互作用**（新增契约，解决 I4）：`DiffMarkNode` 重投影的 unwrap/rewrap 必须保持用户标注完整——标注 MarkNode 可能嵌套在 DiffMarkNode 内或与之交叉（`wrapRange` 不阻断 DiffMarkNode 区域，嵌套必然发生）。契约：unwrap DiffMarkNode 时按 children 原位提升（标注节点随文本自然保留），rewrap 时只对纯文本节点切片重包、**不触碰已有 MarkNode 子树**（落在标注内的 diff 高亮段跳过该行内高亮、仅保留块级底色，宁缺不错）。验收必须包含"diff 区域内先建标注、再触发重投影，标注保持完整"用例。

---

## 4. 非共享部分边界（防止误合并）

| 维度 | 版本对比独有 | Agent diff 批准独有 |
| :--- | :--- | :--- |
| main 服务 | `getFileBaseline` 扩 ref 参数（index 或 head）+ `'untracked'` 状态；`commitFile` 单文件提交 | `DiffReviewService`（基线捕获钩子、`.multichat/diff-review/` 持久化、消亡检测） |
| 操作语义 | 无内容操作，只有编辑 + 提交 | 文本手术（源码行区间）+ sync-external 重载 + 基线重写 |
| 交互组件 | 提交胶囊 + 提交浮层 + toast | `WorkbenchDiffReviewLayer`（hover 接受/拒绝共享单一浮动元素 + frontmatter hunk 聚合）+ 顶部审阅 pill + 文件树 badge |
| 状态 | 无持久状态 | 审阅撤销栈（内存）+ 审阅记录（持久） |
| IPC | `workbench:git-baseline`（扩）、`workbench:git-commit-file`（新） | `diffReview:getRecord/list/rewriteBaseline/deleteRecord` + `diffReview:changed` 事件 |

---

## 5. 功能特有契约的关键交叉点

### 5.1 版本对比侧

- HEAD 基线读取、单文件提交、边缘态矩阵、提交流程（强制 flush → 浮层 → 内联报错）按 `workbench-version-compare-design.md` 第 4.1/4.2/4.7/2.5/6 章执行，本文档不复述。merge/revert 进行中等仓库状态防御按现有 `commit` 同尺度移植（hook 拒绝、签名失败等错误原样透传）。
- 「untracked = 空基线 = 全文插入高亮」语义保留；空仓库首次提交走同一 `commitFile` 路径（`add` 先行已覆盖）。
- 对比模式无 diff 可显示时（非仓库/二进制/无变更）静默等同预览，**不加任何提示文案**（界面文案克制原则）。
- **大文档交互**【本次返修新增裁决】：`WorkbenchToolbar` 现有大文档门槛（超过 2MB 固定使用源码模式、预览禁用）。由于对比模式与预览共享同一 Lexical 实例，**超过 2MB 的文档分段控件不渲染「版本对比」段**（与预览段同规则隐藏/禁用，不给一个点进去无投影的空模式）。1–2MB 区间（基线未超 1MiB 熔断、可编辑但偏大）：对比模式可用，词级熔断与 worker 分流兜底；胶囊按统计口径正常显示——胶囊不依赖投影可用性，提交能力不受大文档限制。
- **diff 模式记忆恢复的大文档回落**【本轮新增】：按 tab 记忆可能持久化了 `diff` 模式，文件在打开期间增长到超门槛或恢复历史 tab 时，大文档下恢复逻辑将 `diff` 一律回落为 `source`（与预览禁用同规则），不恢复出无投影的空模式。

### 5.2 Agent diff 批准侧

- 状态模型、生命周期（含消亡判定 LF 归一化逐字节相等口径）、新建文件 null 基线语义、操作语义表（B/D 双侧行区间手术，坐标口径按本文档 3.6 修正）、审阅撤销栈（post-state 回读定义 + staleness 懒惰失效）、文件树 badge、IPC 契约，按 `agent-diff-review-design.md` 第 3/5.5/5.7/5.8/5.10 章执行，本文档不复述。
- 基线捕获钩子接线点：`agentFileChangeTracker` 的 `beforeToolCall` 与 pre-shell 扫描两处追加 `ensureBaseline`，复用同一时刻快照，零额外 IO；per-turn 基线与审阅基线**禁止复用混用**。
- **审阅手术/操作与冲突通道的优先级裁决**【本次返修新增】：`saveStatus: 'conflict'` 未决时，审阅交互层禁用全部操作入口（hover 按钮不呈现、批量操作禁用），胶囊提交同样不可达——两者都有强制 flush 前置，而冲突态的 flush 语义本身未定义，裁决为冲突未解前一律不提供入口，不做任何 flush 尝试。
- **强制 flush 的统一入口**（跨功能约定，同时约束版本对比的胶囊提交）：审阅手术与胶囊提交的"前置强制 flush"一律调用 store 层既有 `flushActiveEditorSync`（同时冲刷 markdown 与 source 两条 sync 通道），不得只调单边 flusher——源码模式下单边调用会空转。
- **大文档审阅的降级通道**【本轮新增裁决，消灭死端】：Agent 可以修改超过 2MB 的 markdown（写盘不走 Lexical），此时审阅记录与文件树 badge 正常存在，但无 Lexical 实例即无投影、无逐 hunk 操作——若不做处理，用户能看到 badge 却永远找不到操作入口。裁决：大文档（无预览/对比模式）下，**审阅 pill 挂载到源码编辑器分支**，提供文件级批量操作（全部接受/全部拒绝/撤回）与 hunk 计数，逐 hunk 操作不可用的降级如实成立（批量手术是文本行区间操作，不依赖 Lexical 投影）。大文档无 Lexical 实例，`sync-external` 重载不可用，批量手术的写盘通道改为"直接写盘 + watcher 重载 + 源码编辑器重读"（per-turn undo 已有同构先例），post-state 回读口径相应改为磁盘内容。常规文件的源码模式不挂载 pill——用户有预览模式可用，盲操作风险不值得承担。
- **原文档模块映射**【本轮新增，防止实施者按已被推翻的原文档清单建文件】：`agent-diff-review-design.md` 5.11 的模块划分已被本文档 2.3/3.5-3.8 取代：`DiffReviewNodes.tsx` → `DiffProjectionNodes.tsx`；`WorkbenchDiffReviewPlugin.tsx` → `WorkbenchDiffProjectionPlugin`（纯展示）+ `WorkbenchDiffReviewLayer`（交互）；`useDiffReviewDiff.ts`/`useHeadDiff.ts` → `useDiffProjection.ts`；`diffLinesStructured`/`diffWords`/`blockAlign` 名称不变；`DiffHunkHoverActions.tsx`/`DiffReviewTopPill.tsx` 归入 `WorkbenchDiffReviewLayer` 内部实现细节。原文 5.5 的"diff 与手术的作用域包含 frontmatter"一句由本文档 3.6 重定义"包含"的含义（fm 独立段），原句按作废理解。

### 5.3 frontmatter 处理

坐标系契约已在 3.6 完整定义（fm/body 分离 diff、各消费方口径），此处不再复述。两功能共同约束：基线快照都是完整文件字节，frontmatter 永不排除在 diff 输入之外——只是以独立段参与。

### 5.4 与既有系统的协调（两功能共同遵守）

- per-turn 文件级撤销写盘 → 编辑器外部变更通道重载 → 投影按当前基线重算，无需任何硬绑定。
- `saveStatus: 'conflict'` 冲突通道优先于一切投影与操作入口（5.2），冲突未解前投影暂停更新。
- rewind 只影响 per-turn 数据与文件内容，不触碰审阅基线；Git gutter 与 diff 投影渲染层完全独立（左缘色条 vs 内容装饰），数据内核共享后 gutter 必须回归验证——**包括点位 5 的顶层节点过滤扩展之后**。

---

## 6. 统一实施顺序（两阶段）

排期逻辑：阶段一交付共享内核 + 版本对比（纯展示消费方），用最低风险路径把投影 machinery 全部跑通验证；阶段二在其上叠加操作语义（Agent diff 批准），此时投影层已是经过实测的稳定地基。

### 阶段一：共享内核 + 版本对比落地

1. `diffCore.ts` 提取 + `diffLinesStructured` 结构化改造 + `gitDiff.ts` 改调用方；`blockAlign.ts` 提取。**验收：gutter 字节级回归**。
2. `diffWords.ts` 词级引擎（token 化 + mergePairs + shift + 熔断）。验收：中英文混合用例对拍，段内改写不碎片化。
3. 投影节点体系 + 写盘防线六点位落地（3.5 节含 gutter 过滤扩展）+ `$serializeNodeSubtreeWithoutMarks` 扩展 + `COPY_COMMAND` 归一化序列化（2.2）。
4. HEAD 基线 IPC（`ref` 参数 + `'untracked'` 状态）。【顺序修正：先于投影接线，保证步骤 5 有真实数据源】
5. `useDiffProjection`（markdown 分支容器层挂载）+ `WorkbenchDiffProjectionPlugin`（外科更新 + 选区保持 + 降级矩阵 + 标注共存契约），以 HEAD 基线接入。
6. `EditorMode` 扩展 + 分段控件三态（含大文档隐藏规则）+ 按 tab 记忆接线。
7. `commitFile` + `workbench:git-commit-file` IPC。
8. 提交胶囊 + 浮层 + toast + 基线失效重载。
9. 版本对比边缘态矩阵逐项过检（原文档第 6 章 + 本文档 5.1 大文档补充）。

**阶段一出口标准**（达到才允许进阶段二）：对比模式连续编辑 5 分钟（含中文 IME）光标不跳、undo 栈纯净、磁盘文件字节级无投影残留、静置 10 分钟无文件 churn、gutter 回归通过（含投影激活状态下的 gutter 正确性——点位 5 的直接证据）。

### 阶段二：Agent diff 批准落地 + 联合回归

1. `DiffReviewService` + 基线捕获钩子接线 + 持久化 + `diffReview:*` IPC 族 + 文件树 badge。
2. 投影层接入审阅基线数据源（预览模式按 2.4 规则挂载，基线唯一为审阅基线）+ `WorkbenchDiffReviewLayer`（hover 操作 + frontmatter hunk 聚合）。
3. 文本手术操作路径（前置强制 flush → 按 3.6 坐标口径行区间手术 → fm/body 重组 → `sync-external` + `HISTORIC_TAG` 重载 → 基线重写落盘）+ 并发 staleness 校验。
4. 顶部审阅 pill + 批量操作 + 二次确认。
5. 审阅撤销栈（post-state 回读 + staleness 闸 + 新建文件拒绝的重建路径）。
6. 消亡检测与清理（含打开中实时检测 + 主进程惰性检测）。
7. 边缘态矩阵逐项过检（原文档 3.5 节）。
8. **联合回归**：第 7 章共存矩阵 + 标注共存用例（3.8）+ 两原文档各自验收清单剩余项，全部通过方为完成。

---

## 7. 共存场景验收矩阵

| 场景 | 预期行为 |
| :--- | :--- |
| 文件同时有"相对 HEAD 的改动"与"待审阅的 Agent 改动" | 预览模式只见审阅基线投影（审阅优先）；切对比模式只见 HEAD 投影；两者绝不混排 |
| 预览模式无审阅记录但有未提交改动 | 预览无 diff 投影（红绿是对比模式的主动视角）；胶囊数字照常显示 HEAD 口径统计 |
| 预览模式有审阅记录时胶囊同屏 | 画布是审阅基线口径、胶囊是 HEAD 口径——**两者语义不同属既定设计**（提交本来就是 Git 语义），验收确认两组数字同时出现不构成误导即可，不强制统一 |
| 版本对比模式下编辑一段 Agent 改过的文字 | 编辑正常落盘；切回预览后审阅 diff 已吸收该编辑（D 唯一事实源） |
| 审阅批准进行中切到对比模式再切回 | 投影随模式重挂重算，审阅记录与撤销栈不受影响 |
| 待审阅状态下用胶囊提交 | 提交成功，HEAD 前进；审阅记录原样保留，审阅投影不消失 |
| 全部接受后立刻提交 | 审阅记录消亡 → 预览恢复无投影状态；提交后 HEAD 口径的对比投影与胶囊统计清零；两系统独立消亡互不干扰 |
| 对比模式按下 Ctrl+Alt+Z | 快捷键未注册（审阅交互层未挂载），无任何文件改动 |
| 外部 `git commit`（终端操作） | 文件监听刷新 → HEAD 基线重拉 → HEAD 投影与胶囊统计自动清零；审阅记录不受影响 |
| 复制跨越幽灵文本的选区粘贴到外部纯文本编辑器 | text/plain 包含被删文本（COPY_COMMAND 归一化，2.2），复制所见即所得 |
| 复制幽灵文本粘贴回本编辑器正文 | 经归一化 JSON flavor 粘贴为普通正文文本（无 `~~` 污染），diff 重算后幽灵自然消失（复活路径，硬验收项）；常规复制（无 diff 节点选区）行为零变化 |
| unborn 仓库中 Agent 新建文件 | 文件树 badge 出现；预览/对比模式均见全篇插入高亮（创建型审阅基线 null 与 HEAD 空基线语义在此巧合一致）；胶囊 `+N −0` 可提交；三态同屏不互相干扰 |
| 冲突态（`saveStatus: 'conflict'`）未决 | 审阅操作入口与胶囊提交全部不可达；投影暂停更新；冲突解决后恢复 |
| diff 区域内先建标注、再触发重投影 | 标注保持完整；落在标注内的 diff 段降级为块级底色（3.8 契约） |
| 大文档（超过 2MB） | 分段控件无「版本对比」段；胶囊按统计口径正常可用；审阅无逐 hunk 投影，但 pill 挂载到源码分支提供批量操作（5.2），badge 发现性闭环不死端 |
| 重投影瞬间鼠标正 hover 在 hunk 按钮上 | 按钮随投影重算立即隐藏或按新 hunk 位置重定位，不残留指向已失效位置的浮动按钮 |

---

## 8. 风险登记（合并去重后）

| 风险 | 等级 | 缓解 |
| :--- | :--- | :--- |
| 投影节点写盘防线点位遗漏 | 高 | 3.5 六点位显式枚举 + footnotes 交集核实；磁盘字节级反向验收兜底 |
| sync listener tag 漏登记导致文件 churn 死循环 | 高 | 单一 `'diff-projection'` tag 一次性登记；静置 10 分钟 mtime 验收 |
| gutter 过滤未同步扩展导致色条错位 | 高 | 点位 5 列入阶段一步骤 3 必做项；投影激活状态下 gutter 正确性纳入阶段一出口标准 |
| 标注系统与 DiffMarkNode 嵌套破坏 | 中 | 3.8 重投影保持契约 + 专项验收用例 |
| 按块外科更新签名漏掉幽灵归属变化 | 中 | 联合签名为必须项（3.8）；实施期单元推演 + CDP 实测 |
| sync-external 重载的光标/滚动丢失（审阅操作路径） | 中 | 锚点记录 + 重载恢复；大文档 200KB 单次操作耗时实测 |
| HEAD 与 index 分叉的认知成本（外部 git add 场景 gutter 与对比口径不同） | 低 | 如实接受，不引入基线切换 UI |
| 词级 diff 超长段落性能 | 低 | 2000 token 熔断降级 |
| 审阅基线重写与 per-turn 写盘竞争 | 低 | mtime 冲突通道 + 串行锁 |
| 外部部分暂存意图被胶囊提交覆盖 | 低 | 2.6 已如实声明语义；界面承诺"仅此文件"与行为一致 |

---

## 9. 验证总纲

项目无测试运行器，验证 = `pnpm run lint` → `pnpm run build` → `pnpm run dev` 手动验证 + CDP 行为验收（`--remote-debugging-port=9223`）。服务层（`DiffReviewService`、`commitFile`）仿照 `scripts/verify-agent-file-revert.mjs` 的 esbuild + electron stub 模式做真实文件级无头测试。

各功能自己的详细验收清单分别见两份原文档第 7/8 章；本文档额外强制的联合验收项即第 7 章矩阵 + 阶段一出口标准。实施完成后对照原型逐项核对交互保真：版本对比对 `docs/prototypes/markdown-diff-review.html`（v5），审阅对 `docs/prototypes/agent-diff-review-prototype.html`。
