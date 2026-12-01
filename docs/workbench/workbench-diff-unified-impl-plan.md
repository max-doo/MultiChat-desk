> Created: 2026-11-28 19:41 (+08:00)
> Revised: 2026-11-28 20:09 (+08:00) — 独立审查第一轮返修：B1 复制语义显式裁决、B2/B3 坐标系与数据源契约重写（fm/body 分离 diff）、B4 排除面补全至六点位（gutter 过滤 + 结构比较）、I1 hook 挂载层级、I2 debounce 统一 700ms、I3 大文档交互、I5 先例计数修正、S1 插件切分（纯展示投影 + 独立审阅交互层）、I7 快捷键裁决、S2 步骤顺序、S4 重复段删除、S5/S6/S7
> Revised: 2026-11-28 20:27 (+08:00) — 第二轮审查返修：B1' 复制机制终裁（HTML flavor 复活路径经源码证实不成立——同编辑器粘贴优先消费 JSON flavor 原样重建幽灵节点；改为定制 COPY_COMMAND 归一化序列化，三 flavor 一致携带被删文本，text/plain 降级消失）、exportDOM 禁用 strikethrough 语义标签、I1' 信封保真契约（joinMarkdownEnvelope，消亡判定成败关键）、I2' 大文档审阅 pill 挂载源码分支消灭死端、I3' 原文档模块映射表、I4' flushActiveEditorSync 统一入口、I5' diff 模式大文档回落、S1' 重复段清除、S2' 词级校验简化（直接 getTextContent）、S3' fm hunk 面板强制展开、footnotes 交集核实结案
> Revised: 2026-11-28 20:34 (+08:00) — 第三轮终审放行（可按阶段开工），顺手修掉五项一行级遗留：2.8 符号名勘误、CUT_COMMAND 同挂、归一化变换细节（块级幽灵须 paragraph 包裹）、大文档批量手术写盘通道点破、flush 入口跨功能标注
> Revised: 2026-11-30 21:45 (+08:00) — v2 内核对齐返修：Markdown 编辑内核已迁移至 TipTap 3 / BlockNote 0.57（ProseMirror）。投影机制从"文档内节点体系"整体改写为"PM Decoration 视图态投影"（3.5 重写）；由此：COPY_COMMAND 归一化复制机制（2.2）整体取消但复制语义反转、写盘防线六点位表（3.5）整体消除、HISTORIC_TAG/选区保持/undo 排除纪律（2.7/2.8）由内核语义结构性豁免、patience 块对齐（3.4）退役为 facade spans 换算、版本对比"复制-粘贴复活"路径断裂需产品层补裁决。基线无关的分层架构（2.3）、坐标系契约（3.6）、操作语义、持久化与 IPC 设计不变。
> Revised: 2026-11-30 22:38 (+08:00) — v2.1 独立评审返修：Decoration.node 落点分层修正（3.5）；DiffReviewLayer 命名统一（O5）；decoration 密度成本入风险表（H5）；删除孤儿化的 v1 投影节点体系残留段落
> Revised: 2026-11-30 23:07 (+08:00) — v2.2 现状对齐核查返修（对照仓库实证）：3.6 "activeFileContent 为 LF 归一化"错误表述修正（该通道保留原 EOL，LF 归一是 diff 输入侧行为）；3.1 补结构化 diff 行判等必须直接比较字符串的完整性裁决（哈希仅限展示路径）；2.5 DiffReviewTopPill 命名澄清为 DiffReviewLayer 内渲染子元素；5.1 补版本对比原文档的效力范围警告（其内核机制章节为 Lexical 时代产物，已全面失效）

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
| 持久化 | 无（Git 即状态） | `.multideck/diff-review/` 基线 blob + index |

两者在 diff 引擎、块对齐、投影节点、写盘防线、外科式更新上的需求**完全一致**，差异只在基线来源、操作语义与持久化。共享层必须按"基线无关"设计：投影层只消费 `(baselineText, currentText)` 对，产出纯展示投影与结构化 diff 数据；它不认识 Git、不认识审阅记录、**不含任何交互操作语义**——审阅的接受/拒绝交互属于其上层的独立层（见 2.3）。

---

## 2. 冲突裁决汇总

实施前必须统一认知的裁决，每条附理由。标注「修订」的条目表示对某份原文档既定表述的推翻，审查时重点核对。

### 2.1 投影载体：PM Decoration 视图态投影，不设任何文档内节点【v2 内核裁决，推翻原"独立 DiffMarkNode"裁决】

版本对比文档与 Agent diff 文档原本都假设投影是**文档内节点**（复用或自研 MarkNode 系）。v1 统一文档曾裁决"独立 `DiffMarkNode`（inline ElementNode，`extractWithChild`）"，依据是标注系统对 MarkNode 的清理冲突与 `wrapRange` 双向污染。**TipTap 迁移后该裁决整个前提失效：ProseMirror 提供 Decoration——附着在文档位置上的纯视图投影，从不进入文档模型**。标注系统迁移后已是仓内已投产的同款实现（`markdown/annotations/annotationDecorations.ts`）。

v2 终裁：**diff 投影不定义任何文档内节点类型**，全部投影由三类 Decoration 承载（类型分工见 3.5）。由此：原裁决引用的标注清理冲突、`wrapRange` 污染、`$serializeNodeSubtreeWithoutMarks` 剥离成本三条论据所处理的问题整体不存在；`DiffMarkNode`/`DiffDeletionNode`/`DiffGhostBlockNode` 三个节点类型不复存在，不进入实施清单。

投影语义不变：词级红绿高亮与幽灵只携带展示语义（绿色底色/红色删除线/灰底红字），无 id、无操作含义。

### 2.2 复制语义：复制不含被删文本 + 版本对比复活路径断裂补裁决【v2 内核重写】

两份原文档在此直接冲突：版本对比文档 2.3 要求"复制-粘贴即复活"（幽灵文字复制粘贴回正文即成为真实内容，这是**唯一**的删除恢复路径）；Agent diff 文档 5.6 的目标行为是"复制内容不含被删文本（拒绝前它不属于文档）"。

**v2 内核裁决（TipTap 迁移后终裁，推翻此前全部 Lexical 复制机制裁决）**：Decoration 投影体系下，**剪贴板序列化从文档模型出发，widget/inline/node decoration 均不进剪贴板**——复制天然不含被删文本，也不需要任何定制 copy/cut 处理器。此前针对 Lexical 文档内节点体系的三轮裁决（COPY_COMMAND/CUT_COMMAND 归一化序列化、三 flavor 拼装、exportDOM 禁用 strikethrough 标签、幽灵节点 exportJSON 禁令、`getTextContent()` 空串契约）**全部作废**——它们处理的问题（文档内装饰节点的剪贴板泄漏）在新架构下不存在。词级校验的提取方式相应改为与 facade 可见文本比对（见 design 文档 5.6）。

由此产生的语义反转与遗留裁决债：

- **Agent diff 侧**："复制内容不含被删文本"的目标行为重新成立且**结构性保证**（不再是需要工程防线维持的约定），与"拒绝前被删内容不属于文档"语义一致。该侧无遗留问题。
- **版本对比侧**："复制-粘贴即复活"路径**断裂**——widget decoration 不进剪贴板，复制-粘贴复活删除内容在 Decoration 架构下根本不可行，且这是版本对比原文档声明的**唯一**删除恢复路径。本节不做最终裁决，列为**版本对比功能开工前必须补的产品层开放问题**（并列记录于第 6 章阶段一前置项），候选方向：① 幽灵块上加显式"恢复此段"操作（与 Agent diff 拒绝操作同语言，最简）；② 定制剪贴板拼接处理器（把 widget 内容缝合进 text/plain/HTML——高复杂度，与已作废的 Lexical 归一化方案同级的脆弱性）；③ 接受该场景退化（版本对比不承诺删除恢复，靠 git 工具链）。**实施版本对比功能前必须取得用户裁决。**

### 2.3 投影层与审阅交互层分离：纯展示投影插件 + 独立审阅交互层【修订两文档的插件划分】

两份原文档各规划了一个投影插件（`WorkbenchVersionDiffPlugin` / `WorkbenchDiffReviewPlugin`）。第一版统一文档曾裁决为"单一插件 + `interactive` 配置开关"，审查后推翻：**投影插件不含任何 `interactive` 标志**，架构改为两层：

- **`DiffProjectionPlugin`**（共享层，v2 更名对齐模块映射）：纯展示、基线无关。输入 `(baselineText, currentText)` 对，负责词级高亮投影、幽灵 widget、decoration 编排与最小化重投，并对外**发布结构化 diff 结果**（块归属后的 hunk 行区间数据）。它不认识审阅、不提供任何操作入口。
- **`DiffReviewLayer`**（Agent diff 独有层）：只在预览模式挂载，消费投影层发布的结构化 diff 数据，负责 hover ✓/✗ 按钮、frontmatter hunk 聚合呈现、手术操作与审阅 pill 联动。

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
| 审阅 pill（`DiffReviewLayer` 内渲染的顶部 pill，非独立组件） | 顶部居中（pointer-events 分层浮动，原型为 sticky top-center） | 预览模式 + 当前文件有待审阅 diff |
| `WorkbenchStatusPill`（既有） | 右下 | 既有逻辑不动 |

对比模式下审阅 pill 不出现（2.4）；预览模式下两者同现时分据顶部居中/右上天然错开。全部遵循 `DESIGN.md` token 与毛玻璃 pill 视觉同族。

### 2.6 单文件提交不清算 Agent 审阅状态

`commitFile` 成功后：HEAD 基线前进 → HEAD 口径投影与胶囊统计清零、gutter 刷新。**审阅基线是独立 sidecar 数据，不随 Git 提交收敛、不消亡**——提交是版本控制行为，批准/拒绝是审阅行为，两者正交。用户可能"先提交一版，再继续审 Agent 的改动"，也允许"审完再提交"，两条路都必须走通。

补充事实声明（git 行为已实验验证）：`git commit -m msg -- <path>` 提交的是**工作树当前内容**而非 index 快照。对本功能这恰是所需语义（强制 flush 后工作树即用户所见），`add` 先行实际只对未跟踪新文件必要。推论：用户若在外部做过 `git add -p` 部分暂存，胶囊提交会把该文件工作树全部内容提交，覆盖其部分暂存意图——这与界面"仅此文件"的承诺一致，但文档如实声明，不作为 bug 处理。

### 2.7 撤销语义三层分离

| 层 | 机制 | 覆盖范围 |
| :--- | :--- | :--- |
| 编辑层 | prosemirror-history undo 栈 | 用户正文编辑；投影更新为 meta-only 事务（无 step），结构性不进历史，无需任何排除纪律 |
| 审阅层 | 审阅撤销栈（内存态，`(B,D)` 对快照，staleness 严格相等闸） | 接受/拒绝操作，`Ctrl+Alt+Z` 与 pill 撤回按钮入口 |
| Git 层 | 无撤销 | 提交不可撤，这是 Git 语义本身，界面不做"撤销提交"承诺 |

**快捷键注册裁决**（修订第一版"不可达或静默无效"的非裁决措辞）：`Ctrl+Alt+Z` 的键盘监听**只在审阅交互层挂载时注册**——对比模式与无审阅记录的预览模式下该快捷键彻底不绑定，按键落入编辑器默认行为（无操作），不存在"静默吞掉"的中间态。审阅操作引发的整组重载经 `replaceDocumentBlocks` 携带 `addToHistory: false`（不进 prosemirror-history），与文件切换/外部变更重载同一路径同一语义。

### 2.8 其余统一约定

- ~~投影 tag 登记~~【v2 删除项】：TipTap 内核下投影更新为 meta-only 事务——不进 prosemirror-history、不触发 BlockNote `onChange`（仅 `docChanged` 触发），同步链天然不可达。**不存在 sync listener tag 名单这一防线对象**，原约定整体取消。注意反向约束：消费方若要监听投影落地（DOM 更新时机），不能用 BN `onChange`——必须用 tiptap `transaction` 事件（仓内批注投影已实证该口径）。
- `EditorMode` 扩展为 `'wysiwyg' | 'source' | 'diff'` 仅此一处改动，按 tab 记忆的恢复逻辑（`workbenchStore.ts` 中 `sanitizePersistedTabs` 的枚举过滤、`syncOpenTabs` 的 `restoredEditorMode`、store 水合三处）同步扩展枚举判断。
- 行级 diff 统一使用结构化输出 `diffLinesStructured`（双侧行区间 + 删除行原文），胶囊统计、幽灵重建、hunk 手术是同一份数据需求。
- diff 计算大文件 worker 分流复用 `useGitLineDiff` 既有通道（4000 行阈值），两个功能共用同一调度基础设施。
- **debounce 统一为 700ms**【修订 Agent diff 文档的 600ms】：原文档两值并存的理由（"对比模式连续编辑节拍宜宽"）经审查不成立——审阅模式下"看着 diff 顺手改"同样是连续编辑，同一理由得出两个数值是随意性而非设计。统一 700ms，实测有需要再分化。

---

## 3. 共享基础设施契约（单一事实源）

### 3.1 utils/diffCore.ts — Myers 内核提取

- 从 `gitDiff.ts` 提取整数数组 Myers 实现为共享模块，`gitDiff.ts` 改为调用方。
- 硬性约束：**gutter 现有行为字节级回归**，这是全仓风险面，提取后第一项验收就是 gutter 抽查。
- 完整性裁决：gitDiff 的 FNV-1a 行哈希是展示路径的性能优化（碰撞的最坏后果是 gutter 着色错位）；`diffLinesStructured` 承载批准/拒绝手术的数据源，行相等判定必须直接比较行字符串（myers 内核可以保持整数索引，但判等以行内容为准），不经哈希。审阅手术虽有执行时刻重校验兜底，但碰撞首先污染的是展示层——误导性高亮不值得用完整性换哈希性能。
- 熔断参数沿用现有 `MAX_DIFF_STEPS` 5,000 上限与 worker try/catch 截断保护（既有教训，不得回退）。

### 3.2 utils/diffLinesStructured.ts — 结构化行级 diff

输出操作序列 `{ type: 'keep'|'insert'|'delete'|'modify', baseStart, baseEnd, currStart, currEnd, baseLines, currLines }`，保留双侧行区间与被删行原文。`gitDiff.ts` 面向 gutter 的折叠输出（`lineMarks` + `deletedAfter`）改为从结构化结果派生，保证单一事实源。统一在 LF 归一化空间工作（CRLF→LF 输入侧归一），与 `gitDiff.ts` 既有口径一致。

### 3.3 utils/diffWords.ts — CJK 词级 diff（纯展示层）

- token 化：CJK 逐字、拉丁字母/数字连续成词、空白连续、标点独立。不自建依赖，jsdiff 按空格分词对中文失效是自研的直接理由。
- Myers 核心复用 `diffCore`；后处理两级：`mergePairs`（相邻纯插入+纯删除合并为替换对，保证"旧词删除线紧跟新词"的阅读序）+ `shift` 边界右移（重复字串下收敛碎片边界，diff-match-patch cleanupSemantic 同款思想）。
- 熔断：单块 token 大于 2000 或预估编辑步大于 800 → 该块降级为纯块级标识。降级只损失展示精细度，不产生任何错误。
- 展示分组合并：间隔小于 3 个保留 token 的变更并入同一高亮组。
- **两个功能中词级结果都只服务展示，永不携带操作语义**。

### 3.4 块归属换算 —— patience 对齐机器退役，复用 facade spans 管道【v2 重写】

v1 要求提取 `blockAlign.ts` 共享模块（`scanMarkdownSourceBlocks` + patience 锚点 LIS + `mapApproximateSegment`）。**TipTap 迁移后该机器已随 git gutter 迁移整体退役，本节不再需要存在对应模块**。新内核在加载期即建立「块 ↔ markdown 源码」1:1 绑定，facade `getBlockMarkdownSpans()` 直接产出每块的 markdown 覆盖区间；gutter 迁移版（`markdown/consumers/gitGutterMapping.ts`）已将「块字节区间 → body 行区间」换算收敛为纯函数（`buildTopLevelLineSpans`/`computeBodyLineStarts`/`bodyLineAtOffset`）。diff 投影的块归属复用同一组纯函数：diff hunk 行区间与块行区间求交即完成归属，**零新增对齐机器**。

边界如实声明（与 gutter 已声明的同性质边界一致，diff review 继承之）：

- 零文本块（空段落/hr/未填 caption 图片/空公式）不产出 span，块内纯插入行降级为就近锚定相邻有文本块呈现，或仅参与文件级批量操作；块级删除不受此限（幽灵锚定在邻近有文本块上）。
- 嵌套块并入顶层祖先区间；1:N 复合段（多段引用拆块）按 composite group 整体归属、整块标识。
- 块归属以 D 侧（当前文档）spans 为准（投影目标）；B 侧不需要任何块映射——幽灵渲染与手术所需的只是基线行区间内的原文行本身。

### 3.5 投影体系：三类 PM Decoration + meta-only 驱动【v2 重写，原"投影节点体系与写盘防线"整节作废】

**v2 内核裁决**：原"三个投影节点 + 写盘防线六点位"体系（DiffMarkNode/DiffDeletionNode/DiffGhostBlockNode + 六点位排除审计）是 Lexical 文档内节点时代的产物，**整节作废、不进入实施清单**。Decoration 架构下该节枚举的全部六类防线点位（导出剥离/拼装跳过/标脏排除/结构比较/gutter 过滤/tag 登记）在架构上不可能成为问题——投影不在文档模型中，序列化与 dirty 追踪管道接触不到它。

新投影体系（实现细节见 `agent-diff-review-design.md` 5.6，此处立共享契约）：

1. **行内词级高亮**：`Decoration.inline`，绿色底色；key 稳定化复用 DOM。
2. **行内删除片段**：`Decoration.widget` 挂载只读原子岛，红色删除线（inline decoration 空区间会被 `InlineType.map` 丢弃——被删文本在文档中不存在，必须 widget；标注系统实证事实）。
3. **块级删除幽灵**：`Decoration.widget` 块级只读元素，灰底红字删除线，spec 携带被删块原始 markdown 源码。
4. **块级标识**：`Decoration.node` 的落点由锚定节点类型决定——锚 blockContainer 落 `.bn-block-outer`、锚内容节点（pos+1）落 `.bn-block-content`（仓内 `numberedIndexing.ts`/`headingFoldPmPlugin.ts` 两处实证对照），按视觉目标选锚定层级；修改/插入绿系、格式修改琥珀色；原写在子级渲染元素上的 CSS 选择器须用后代选择器补写。

**硬约束（仓内实证，违反即主线程死循环）**：PM 编辑器 DOM 不允许 plugin 链路直写 `setAttribute`/`classList`——一切视图态投影必须走 Decoration 或节点 spec 自身 render。

**与标注系统的正交互**：两系统同为 Decoration 体系但插件独立、key 空间独立；标注锚定不读取装饰内容，幽灵 widget 不进 PM 文本模型（`pmTextModel`/`getVisibleTextMap` 天然无感）——v1 的"rewrap 不触碰标注子树"契约与 footnotes 交集核实条目**整体退役**。剩余交集仅视觉叠底（CSS 层叠裁决，diff 高亮优先）。

**选区保持**：v1 要求的"重投影前后按锚点恢复选区"机制**整体取消**——meta-only 事务不映射选区、不触碰文档内容，光标天然不动。光标/滚动保持只剩手术后的整组重载场景（属操作路径而非投影路径）。

### 3.6 坐标系与数据源契约【本次返修新增，解决 B2/B3 阻断级问题】

**D 侧数据源**：D = 编辑器同步管道输出的 **markdown 源码**（store `activeFileContent`，保留文件原有 EOL——`joinMarkdownEnvelope` 按 envelope 回写，LF 归一化是 diff 引擎输入侧行为而非该通道固有属性），与写盘管道同源——所见即所审。版本对比原文档 4.4 的"编辑器当前纯文本 D（逐块提取）"表述**作废**：行级结构化 diff、格式修改块判定（纯文本不变、源码变）、行区间手术全部作用于源码，纯文本里根本没有 `**`、链接语法与 frontmatter。纯文本只用于块内**词级展示层** diff。

**frontmatter / body 坐标系分离**：diff 输入不是整文件一锅端，而是**两段独立 diff**：

```
parseMarkdownWithFrontmatter(B) → B_fm,  B_body
parseMarkdownWithFrontmatter(D) → D_fm,  D_body

diffLinesStructured(B_body, D_body)  → body diff（块归属/投影/手术主输入）
diffLinesStructured(B_fm,   D_fm)    → fm diff（规模极小）
```

裁决理由：块归属换算（`gitGutterMapping.ts` 的行区间坐标系）建立在 **body（LF 归一化）坐标系**之上。body-only diff 使行号与块行区间天然一致，块归属、投影、手术行区间全部零换算；若整文件 diff，fm 行数变化会使偏移量成为变量，换算点散落在归属/幽灵定位/手术多处，每个都是错位风险。（v2 注：裁决结论不变，仅坐标系事实源从已退役的 `scanMarkdownSourceBlocks` 更新为 facade spans 换算管道。）

各消费方口径：

- **投影与块归属**：只消费 body diff，行号即 body 坐标，零换算。
- **手术**（Agent diff）：body 手术直接在 body 文本上按行区间执行；fm hunk 手术作用于 fm 文本（Agent diff 语义为整体替换：接受则把 fm 基线区间吃入 D_fm，拒绝则 D_fm 回滚为 B_fm）。
- **信封保真契约**【本轮新增，决定消亡判定成败】：手术完成后的重组**必须复用 `joinMarkdownEnvelope` 与 envelope 语义**（BOM、`frontmatter` 字段自带 `---` 定界行不得重复拼接、`convertEol` 按原 EOL 风格回写、`hadTrailingNewline` 末尾换行保留），**禁止裸字符串拼接**。若重组丢失末尾换行或 BOM，B 与 D 在 LF 归一化逐字节相等的消亡判定下永久不等——审阅记录永不消亡、文件树 badge 变僵尸。`parseMarkdownWithFrontmatter` 在无 fm 时 `frontmatter` 为 null，fm diff 输入侧统一 null 归一为 `''`；重组后经 `updateActiveContent` 写入 store 同步通道触发整组重载（v2 注：`joinMarkdownEnvelope` 现为 `markdown/core/envelope.ts` 既有实现，非新建）。
- **胶囊统计**（版本对比）：`+N −N` = body diff 统计 + fm diff 统计相加（与用户直觉的 `git diff` 统计口径一致）。
- **fm hunk 聚合**（Agent diff 独有）：fm diff 非空时聚合为**一个块级 frontmatter hunk**，呈现在 frontmatter 面板区域，整体接受/拒绝，不做行内展开（延续原文档语义）；**fm hunk 存在时面板强制展开**（面板可折叠，收起态下 hunk 不可见不可操作）。版本对比侧 fm 不做投影（一期），只进统计。
- **fm 为空侧的边界**：文件无 fm（两侧均无）时 fm diff 恒空、零成本；一侧有一侧无（Agent 新增/删除 fm）时按普通行级 diff 自然处理（全部插入/全部删除）。null 归一为 `''` 后参与 diff（见上）。

### 3.7 useDiffProjection.ts — diff 计算编排 hook

**挂载层级裁决**（解决"源码模式下胶囊统计无数据源"问题）：hook 挂在 `WorkbenchEditor` 的 **markdown 分支容器层**，不经编辑器实例上下文、不属于投影插件内部。输入 D 取自 sync 管道同步出的 markdown 源码（store `activeFileContent`，与编辑器模式无关——源码模式 CodeMirror 编辑同样经 sync 管道落盘，D 同源）。职责：基线加载缓存（`blobSha`/记录版本为缓存键 + requestSeq 防竞态）、700ms 防抖调度（IME 组合期间暂停）、worker 分流、**单源分发**给三个消费方——投影插件（预览/对比模式）、提交胶囊统计（三模式）、审阅交互层（预览模式）。

版本对比原文档的 `useHeadDiff` 与 Agent diff 原文档的 `useDiffReviewDiff` 统一为此 hook，不平行实现。

### 3.8 DiffProjectionPlugin —— 纯展示投影编排【v2 重写】

数据流（基线无关）：

```
(B_body, D_body) + facade spans 行区间换算（gitGutterMapping 纯函数）
  → 块归属后的 hunk 行区间 + modified 块内 diffWords 词级高亮（纯展示）
  → 三类 Decoration 指令集（inline 高亮 / widget 幽灵 / node 块级标识）
  → meta-only 事务（tr.setMeta）驱动 PM 插件重建 DecorationSet
  → 发布结构化 diff 结果（块归属后的 hunk 行区间，供审阅交互层消费）
```

核心机制契约：

- **驱动方式**：diff 重算结果经 meta-only 事务写入投影插件状态（参照 `annotationDecorations.ts` 同款骨架）——不进 prosemirror-history、不触发 BN `onChange`、不触碰文档内容与选区。PM 插件主体为纯 prosemirror-state 层（可 headless vitest 测试），React 侧只做结果编排与装配。
- **最小化重投**：按 hunk 比较前后两次 diff 结果，未变化区间的 decoration 以稳定 key 复用（PM 按 key diff 复用 DOM），消除打字时的整文闪烁与重排。**v2 简化**：v1 要求的"块文本哈希 + 幽灵归属联合签名 + 按块外科式节点更新"机器整体取消——DecorationSet 重建是数组构建级成本（标注系统实证比 diff 语义严格且更便宜），key 复用已解决 DOM 稳定性，无需签名机器。
- **选区保持**：整体取消（见 3.5）——meta-only 事务不映射选区。
- **重算节拍**：编辑变更后 700ms debounce 重算，IME `compositionstart/end` 期间暂停。
- **位置新鲜导出**：hunk/高亮区间的 PM 位置每次重算时从当前文档导出，不做跨事务持久映射（diff 是重算即自愈的纯派生态，不需要标注系统的 tracker/坍缩复活机制）；漂移期间由 PM 事务映射兜底。
- **降级矩阵**（两功能共用）：词级校验失败块 / 代码块 / 表格 / 公式 / 图片 / 跨块 modify / 1:N 复合段 → 整块底色标识，放弃词级展开。格式修改块（纯文本不变、源码变）→ 琥珀色整块标识。词级校验与 facade `getVisibleTextMap().text` 块段比对（v2：不再有"投影污染提取"问题——widget/inline decoration 不进文本模型）。
- **标注共存**：v1 的"rewrap 不触碰标注子树"契约退役（3.5）；验收项相应改为"diff 高亮与标注底色交叠的视觉效果符合 CSS 层叠裁决"。

---

## 4. 非共享部分边界（防止误合并）

| 维度 | 版本对比独有 | Agent diff 批准独有 |
| :--- | :--- | :--- |
| main 服务 | `getFileBaseline` 扩 ref 参数（index 或 head）+ `'untracked'` 状态；`commitFile` 单文件提交 | `DiffReviewService`（基线捕获钩子、`.multideck/diff-review/` 持久化、消亡检测） |
| 操作语义 | 无内容操作，只有编辑 + 提交 | 文本手术（源码行区间）+ `updateActiveContent` 整组重载（`addToHistory: false`）+ 基线重写 |
| 交互组件 | 提交胶囊 + 提交浮层 + toast | `DiffReviewLayer`（hover 接受/拒绝共享单一浮动元素 + frontmatter hunk 聚合）+ 顶部审阅 pill + 文件树 badge |
| 状态 | 无持久状态 | 审阅撤销栈（内存）+ 审阅记录（持久） |
| IPC | `workbench:git-baseline`（扩）、`workbench:git-commit-file`（新） | `diffReview:getRecord/list/rewriteBaseline/deleteRecord` + `diffReview:changed` 事件 |

---

## 5. 功能特有契约的关键交叉点

### 5.1 版本对比侧

**原文档效力范围警告**：`workbench-version-compare-design.md` 未经 TipTap 内核返修，其投影机制章节（4.3/4.4/4.5/4.6）是 Lexical 时代产物（decorator 节点、写盘双闸门、按块外科式更新、复制-粘贴复活），已全部被本文档 2.x/3.x 裁决覆盖，不得按其任何一句实施；该原文档仅产品交互章节（第 2 章交互定义、第 4.1/4.2 main 进程基线与提交、第 4.7 胶囊交互、第 6 章边缘态矩阵中不涉内核的条目）保持权威。

- HEAD 基线读取、单文件提交、边缘态矩阵、提交流程（强制 flush → 浮层 → 内联报错）按 `workbench-version-compare-design.md` 第 4.1/4.2/4.7/2.5/6 章执行，本文档不复述。merge/revert 进行中等仓库状态防御按现有 `commit` 同尺度移植（hook 拒绝、签名失败等错误原样透传）。
- 「untracked = 空基线 = 全文插入高亮」语义保留；空仓库首次提交走同一 `commitFile` 路径（`add` 先行已覆盖）。
- 对比模式无 diff 可显示时（非仓库/二进制/无变更）静默等同预览，**不加任何提示文案**（界面文案克制原则）。
- **大文档交互**【本次返修新增裁决】：`WorkbenchToolbar` 现有大文档门槛（超过 2MB 固定使用源码模式、预览禁用）。由于对比模式与预览共享同一编辑器实例，**超过 2MB 的文档分段控件不渲染「版本对比」段**（与预览段同规则隐藏/禁用，不给一个点进去无投影的空模式）。1–2MB 区间（基线未超 1MiB 熔断、可编辑但偏大）：对比模式可用，词级熔断与 worker 分流兜底；胶囊按统计口径正常显示——胶囊不依赖投影可用性，提交能力不受大文档限制。
- **diff 模式记忆恢复的大文档回落**【本轮新增】：按 tab 记忆可能持久化了 `diff` 模式，文件在打开期间增长到超门槛或恢复历史 tab 时，大文档下恢复逻辑将 `diff` 一律回落为 `source`（与预览禁用同规则），不恢复出无投影的空模式。

### 5.2 Agent diff 批准侧

- 状态模型、生命周期（含消亡判定 LF 归一化逐字节相等口径）、新建文件 null 基线语义、操作语义表（B/D 双侧行区间手术，坐标口径按本文档 3.6 修正）、审阅撤销栈（post-state 回读定义 + staleness 懒惰失效）、文件树 badge、IPC 契约，按 `agent-diff-review-design.md` 第 3/5.5/5.7/5.8/5.10 章执行，本文档不复述。
- 基线捕获钩子接线点：`agentFileChangeTracker` 的 `beforeToolCall` 与 pre-shell 扫描两处追加 `ensureBaseline`，复用同一时刻快照，零额外 IO；per-turn 基线与审阅基线**禁止复用混用**。
- **审阅手术/操作与冲突通道的优先级裁决**【本次返修新增】：`saveStatus: 'conflict'` 未决时，审阅交互层禁用全部操作入口（hover 按钮不呈现、批量操作禁用），胶囊提交同样不可达——两者都有强制 flush 前置，而冲突态的 flush 语义本身未定义，裁决为冲突未解前一律不提供入口，不做任何 flush 尝试。
- **强制 flush 的统一入口**（跨功能约定，同时约束版本对比的胶囊提交）：审阅手术与胶囊提交的"前置强制 flush"一律调用 store 层既有 `flushActiveEditorSync`（同时冲刷 markdown 与 source 两条 sync 通道），不得只调单边 flusher——源码模式下单边调用会空转。
- **大文档审阅的降级通道**【本轮新增裁决，消灭死端】：Agent 可以修改超过 2MB 的 markdown（写盘不经编辑器），此时审阅记录与文件树 badge 正常存在，但无编辑器实例即无投影、无逐 hunk 操作——若不做处理，用户能看到 badge 却永远找不到操作入口。裁决：大文档（无预览/对比模式）下，**审阅 pill 挂载到源码编辑器分支**，提供文件级批量操作（全部接受/全部拒绝/撤回）与 hunk 计数，逐 hunk 操作不可用的降级如实成立（批量手术是文本行区间操作，不依赖编辑器投影）。大文档无编辑器实例，`updateActiveContent` 重载路径不可用，批量手术的写盘通道改为"直接写盘 + watcher 重载 + 源码编辑器重读"（per-turn undo 已有同构先例），post-state 回读口径相应改为磁盘内容。常规文件的源码模式不挂载 pill——用户有预览模式可用，盲操作风险不值得承担。
- **原文档模块映射**【v2 更新，防止实施者按历史版本清单建文件】：v1 本文档曾建立 `DiffReviewNodes.tsx` → `DiffProjectionNodes.tsx` 等映射；TipTap 迁移后**所有 `*Nodes.tsx` 形态的文件均不存在**（2.1/3.5），投影与交互层落位 `markdown/diff/` 目录（design 文档 5.11 v3 版）：`diffProjectionDecorations.ts`（PM 插件纯层）+ `useDiffProjection.ts` + `DiffProjectionPlugin.tsx`（纯展示编排）+ `DiffReviewLayer.tsx`（交互）；`blockAlign.ts` 永不创建（3.4）；`diffCore`/`diffLinesStructured`/`diffWords` 名称不变。原文 5.5 的"diff 与手术的作用域包含 frontmatter"一句由本文档 3.6 重定义"包含"的含义（fm 独立段），原句按作废理解。

### 5.3 frontmatter 处理

坐标系契约已在 3.6 完整定义（fm/body 分离 diff、各消费方口径），此处不再复述。两功能共同约束：基线快照都是完整文件字节，frontmatter 永不排除在 diff 输入之外——只是以独立段参与。

### 5.4 与既有系统的协调（两功能共同遵守）

- per-turn 文件级撤销写盘 → 编辑器外部变更通道重载 → 投影按当前基线重算，无需任何硬绑定。
- `saveStatus: 'conflict'` 冲突通道优先于一切投影与操作入口（5.2），冲突未解前投影暂停更新。
- rewind 只影响 per-turn 数据与文件内容，不触碰审阅基线；Git gutter 与 diff 投影渲染层完全独立（左缘色条 vs 内容 decoration），数据内核（diffCore）共享后 gutter 必须字节级回归验证。**v2 注**：v1 的"gutter 顶层节点过滤扩展（点位 5）"已随节点体系作废——decoration 不进文档树，gutter 对齐输入不受投影任何影响。

---

## 6. 统一实施顺序（两阶段）

排期逻辑：阶段一交付共享内核 + 版本对比（纯展示消费方），用最低风险路径把投影 machinery 全部跑通验证；阶段二在其上叠加操作语义（Agent diff 批准），此时投影层已是经过实测的稳定地基。

### 阶段一：共享内核 + 版本对比落地

**前置门槛（v2 新增）**：开工前先取得 2.2 的"版本对比删除恢复路径"用户裁决——它决定幽灵 widget 是否需要交互操作层，影响投影层契约形状。

1. `diffCore.ts` 提取 + `diffLinesStructured` 结构化改造 + `gitDiff.ts` 改调用方。**验收：gutter 字节级回归**。（v2 注：`blockAlign.ts` 提取项删除——3.4）
2. `diffWords.ts` 词级引擎（token 化 + mergePairs + shift + 熔断）。验收：中英文混合用例对拍，段内改写不碎片化。
3. 投影 PM 插件（`diffProjectionDecorations.ts`，纯 prosemirror-state 层）+ 三类 decoration 构建 + meta-only 驱动骨架。验收走 headless vitest（annotations 测试同款姿势）。
4. HEAD 基线 IPC（`ref` 参数 + `'untracked'` 状态）。【顺序修正：先于投影接线，保证步骤 5 有真实数据源】
5. `useDiffProjection`（markdown 分支容器层挂载）+ `DiffProjectionPlugin`（decoration 编排 + 最小化重投 key 复用 + 降级矩阵），以 HEAD 基线接入。
6. `EditorMode` 扩展 + 分段控件三态（含大文档隐藏规则）+ 按 tab 记忆接线。
7. `commitFile` + `workbench:git-commit-file` IPC。
8. 提交胶囊 + 浮层 + toast + 基线失效重载。
9. 版本对比边缘态矩阵逐项过检（原文档第 6 章 + 本文档 5.1 大文档补充）。

**阶段一出口标准**（达到才允许进阶段二）：对比模式连续编辑 5 分钟（含中文 IME）光标不跳、undo 栈纯净（投影操作零历史步）、连续写盘文件内容零 churn、gutter 回归通过、复制/导出零投影残留（v2 注：后两项在 Decoration 架构下为结构性预期，验收退化为异常哨兵而非防线验证）。

### 阶段二：Agent diff 批准落地 + 联合回归

1. `DiffReviewService` + 基线捕获钩子接线 + 持久化 + `diffReview:*` IPC 族 + 文件树 badge。
2. 投影层接入审阅基线数据源（预览模式按 2.4 规则挂载，基线唯一为审阅基线）+ `DiffReviewLayer`（hover 操作 + frontmatter hunk 聚合）。
3. 文本手术操作路径（前置强制 flush → 按 3.6 坐标口径行区间手术 → `joinMarkdownEnvelope` 重组 → `updateActiveContent` 整组重载（`addToHistory: false`）→ 基线重写落盘）+ 并发 staleness 校验。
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
| 复制跨越幽灵文本的选区粘贴到外部纯文本编辑器 | text/plain **不包含**被删文本（v2：Decoration 不进剪贴板的结构性行为）；被删文本的恢复走 2.2 裁决的显式路径，不靠复制 |
| 复制幽灵文本粘贴回本编辑器正文 | 剪贴板中不存在幽灵内容，粘贴结果仅为当前正文文本；无任何投影残留、无 `~~` 污染路径（v2 结构性保证） |
| unborn 仓库中 Agent 新建文件 | 文件树 badge 出现；预览/对比模式均见全篇插入高亮（创建型审阅基线 null 与 HEAD 空基线语义在此巧合一致）；胶囊 `+N −0` 可提交；三态同屏不互相干扰 |
| 冲突态（`saveStatus: 'conflict'`）未决 | 审阅操作入口与胶囊提交全部不可达；投影暂停更新；冲突解决后恢复 |
| diff 区域内先建标注、再触发重投影 | 标注与 diff 投影互不影响（v2：decoration 独立体系）；视觉交叠符合 CSS 层叠裁决（diff 高亮优先） |
| 大文档（超过 2MB） | 分段控件无「版本对比」段；胶囊按统计口径正常可用；审阅无逐 hunk 投影，但 pill 挂载到源码分支提供批量操作（5.2），badge 发现性闭环不死端 |
| 重投影瞬间鼠标正 hover 在 hunk 按钮上 | 按钮随投影重算立即隐藏或按新 hunk 位置重定位，不残留指向已失效位置的浮动按钮 |

---

## 8. 风险登记（合并去重后）

| 风险 | 等级 | 缓解 |
| :--- | :--- | :--- |
| ~~投影节点写盘防线点位遗漏~~（v2 已消除） | — | Decoration 不进文档模型，写盘/undo/复制污染架构上不可能；保留零 churn 验收作异常哨兵 |
| 版本对比删除恢复路径断裂未裁决即开工 | 高 | 阶段一前置门槛：2.2 三候选方向取得用户裁决后动工 |
| widget decoration 位置漂移（幽灵锚点在连续编辑后暂时失真） | 低 | 700ms 重算自愈；PM 事务映射兜底，不产生数据错误 |
| 词级高亮错位（纯文本提取与编辑器不一致） | 低 | 与 facade 可见文本逐块校验，不一致即降级块级标识，不产生操作错误 |
| 直写 DOM 投影的死循环风险 | 中 | 硬约束：一切投影走 Decoration（仓内已实证直写必死循环）；实施期 Code Review 把关 |
| 整组重载的光标/滚动丢失（审阅操作路径） | 中 | 锚点记录 + 重载恢复；大文档 200KB 单次操作耗时实测 |
| HEAD 与 index 分叉的认知成本（外部 git add 场景 gutter 与对比口径不同） | 低 | 如实接受，不引入基线切换 UI |
| 词级 diff 超长段落性能 | 低 | 2000 token 熔断降级 |
| 高密度词级 decoration 的事务映射成本 | 中 | 标注系统的全量重建实证基于十条量级；审阅 diff 词级 inline decoration 可达数千条，PM 每笔事务全量 `DecorationSet.map`，大文档高密度 diff 下输入延迟可感——词级 decoration 总数超阈值降级块级标识 + 大文档高密度击键延迟实测验收 |
| 审阅基线重写与 per-turn 写盘竞争 | 低 | mtime 冲突通道 + 串行锁 |
| 外部部分暂存意图被胶囊提交覆盖 | 低 | 2.6 已如实声明语义；界面承诺"仅此文件"与行为一致 |

---

## 9. 验证总纲

验证 = `pnpm run lint` → `pnpm run build` → vitest 内核单测（`vitest.config.markdown.ts`，diff 引擎与 decoration 投影逻辑以 headless 为主）→ `pnpm run dev` 手动验证 + CDP 行为验收（`--remote-debugging-port=9223`）。服务层（`DiffReviewService`、`commitFile`）仿照 `scripts/verify-agent-file-revert.mjs` 的 esbuild + electron stub 模式做真实文件级无头测试。

各功能自己的详细验收清单分别见两份原文档第 7/8 章；本文档额外强制的联合验收项即第 7 章矩阵 + 阶段一出口标准。实施完成后对照原型逐项核对交互保真：版本对比对 `docs/prototypes/markdown-diff-review.html`（v5），审阅对 `docs/prototypes/agent-diff-review-prototype.html`。
