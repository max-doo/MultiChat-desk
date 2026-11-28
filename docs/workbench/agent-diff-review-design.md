> Created: 2026-11-28 15:07 (+08:00)
> Revised: 2026-11-28 15:50 (+08:00) — 依据独立评审报告返修：补坐标系转换层、重写序列化安全、撤回加 staleness 防护、修正事实性错误
> Revised: 2026-11-28 16:02 (+08:00) — 第二轮复核返修：撤回栈自相矛盾修复（N1）、格式边界扩展规则（N2）、undo 栈交互如实化（N3）、重载成本与口径遗漏补齐（N4/N5）
> Revised: 2026-11-28 17:12 (+08:00) — v2 重大简化（用户决策 + 高保真原型验证通过）：操作粒度从"精确到字"降为"行/块级"，坐标转换层与格式边界规则整体取消；交互改为 hover 块右侧按钮（单行垂直居中/多行右下角，共享单一浮动元素）。高保真原型见 docs/prototypes/agent-diff-review-prototype.html

# Agent Markdown 变更内嵌审阅（Diff Review）设计文档

## 1. 为什么做这个功能

### 1.1 场景与痛点

Workbench 内嵌 Agent 已经具备完整的文件编辑能力：用户可以让 Agent 修改工作区里的 Markdown 文档，系统按用户回合聚合变更文件卡片（`ChangedFilesCard`），并支持整文件粒度的撤销/恢复。但对于**文档写作**这个核心场景，当前的审阅能力存在结构性缺口：

- **修改不可见**。Agent 直接写盘，用户只知道"哪几个文件变了"，不知道"文件里哪几句话变了"。文档写作场景中，用户真正关心的是 Agent 对已有文字的改动——改了哪个论点、删了哪段论述、措辞是否准确——这些信息整文件粒度的卡片完全无法传达。
- **撤销粒度过粗**。整文件撤销是"全有或全无"：一段论述改得好、另一段改得差，用户只能二选一。文档写作中逐处取舍才是常态。
- **审阅与阅读场景分离**。用户必须离开阅读上下文、靠记忆或手动对照才能评估变更，审阅成本高于收益，最终多数人干脆放弃审阅——这与"盲信 AI"只有一步之遥。

### 1.2 需求证据（业界调研摘要）

2026-11 的两轮调研（业界产品形态 + 用户需求证据）确认了以下事实：

**审批疲劳真实存在，且被头部厂商官方承认**。Anthropic 在 Claude Code auto mode 的设计文章中明确指出：大量点击 approve 会导致 approval fatigue——"人们不再注意自己在批准什么"。`--dangerously-skip-permissions`、Codex `--yolo`、Cursor auto-accept 都是官方提供且被广泛使用的绕过模式。

**但审阅需求没有消失，而是转移了形态**：

- 信任并未上升。Stack Overflow 2025 调查（29,000+ 样本）显示不信任 AI 输出准确性的开发者（46%）多于信任的（33%），高度信任仅 3%。用户"默认全部允许"是行为容忍，不是态度信任。
- METR 的随机对照试验证明人对 AI 产出的直觉判断系统性失真：开发者实际慢了 19% 却坚信自己快了 20%。完全放弃审阅有实证风险。
- 被剥夺审阅权的用户反应激烈。Cursor 2026 年 2 月一次更新移除了 accept/reject 界面，论坛大量用户抗议："能逐条审阅 diff 是我用 Cursor 的首要原因"。用户要的不是"每次必须批"，而是"想看时必须能看到、想拦时必须拦得住"。
- **Markdown + Agent 这个精确场景已被独立验证多次**。Obsidian 生态至少 5 个插件在做同一件事：Agent Change Review、Track Changes、Terminus、Tandem 等。写作工具侧 Revise、DocuMend、Diglot 几乎清一色把"每个修改都是可逐条接受/拒绝的建议"作为核心卖点。

### 1.3 功能定位：审计层，不是审批闸门

本功能的定位明确为**变更可理解性层（audit layer）**，而非审批闸门（approval gate）：

- **永不阻塞**。Agent 生成和写盘过程完全不受审阅状态影响；diff 界面是 pull 式的，用户想看才看。
- **可视化是第一价值**。哪怕从不行使批准/拒绝的用户，也需要回答"它到底改了什么"。diff 高亮本身就是功能主体，批准/拒绝操作是附加值。
- **批量操作为主路径**。文件级"全部接受/全部拒绝"是一等公民操作；逐 hunk 操作是精细化的次要路径。
- **批准/拒绝均可撤回**。审阅操作本身是可逆的，消除用户行使审阅权的心理成本。

### 1.4 与现有体系的关系

| 机制 | 粒度 | 回答的问题 | 时效 |
|---|---|---|---|
| per-turn 文件变更卡片（`agentFileChangeTracker`） | 文件 | Agent 这一轮碰了哪些文件 | 回合级，跟随会话 |
| Git gutter（`WorkbenchGitGutterPlugin`） | 行 | 与 git index 相比哪些行变了 | 持续，与版本控制绑定 |
| **本功能（Diff Review）** | **行/块级操作 + 词级高亮** | **Agent 把文档内容改成了什么样** | **持续，跨会话跨轮次** |

三者共用"D（当前内容）是唯一事实源"的哲学，通过 diff 重算自然解耦，不需要硬绑定。

---

## 2. 业界最佳实践参考

### 2.1 三种模式对比

| 模式 | 代表 | 状态载体 | 多轮叠加 | 持久化 | 实现复杂度 |
|---|---|---|---|---|---|
| A. 快照派生 | VS Code Copilot、Cursor、Zed、Cline | 文件 + 原文快照，diff 实时计算 | 累计 diff，天然无冲突 | 快照持久化即可跨重启 | 低-中 |
| B. 变更即内容 | Google Docs 建议、Word 修订 | 变更对象嵌入文档模型 | 嵌套修订，支持归因 | 免费（随文档） | 高（OT 级算法） |
| C. 文件内嵌标记 | CriticMarkup、Obsidian Terminus | 标记写在纯文本里 | 免费（嵌套标记） | 免费（随文件） | 低，但污染文件 |

**结论：采用模式 A（快照派生）**。理由：

- 模式 B 需要操作变换（OT）级别的合并算法。VS Code Copilot 团队明确把"第二个 agent 修改已含 pending 编辑的文档"列为开放问题——这正是被 Google Docs 用 OT 解决、而主流 coding agent 全部回避的复杂度。对本项目而言，变更对象进入 Lexical 文档模型还会污染 markdown 序列化保真管道，代价不可接受。
- 模式 C 把审阅噪音写进纯文本 .md，其他工具（GitHub、mindmap、总结链路、外部编辑器）看到的是带标记的文本。MultiChat 的 markdown 文件是通用格式，不是私有富文档格式。
- 模式 A 是主流收敛答案，且与本项目已有的"baseline 快照 + staleness 校验"体系（`agentFileChangeTracker`）同构。

### 2.2 快照派生模型的核心思想

> **不存 diff，只存基线；diff 永远是对"基线 vs 当前文件"实时计算的推导值。**

每个进入审阅状态的文件只有两样持久状态：基线文本 B（进入审阅前的原文）和生命周期标记。渲染的 diff 是 `diff(B, D)` 的现算结果，其中 D 是文件当前内容。

这个模型直接回答了多轮修改的状态问题：

- **第二轮修改（首轮未审阅）**：Agent 的编辑工具本来就基于文件当前内容操作，天然在第一轮结果上叠加，无冲突、无需 OT。累计 diff 自动更新——严格说没有"更新"动作，因为 diff 从来不是被存的状态。
- **很久之后再修改**：基线持久化后跨重启、跨会话存活，累计 diff 依然成立。
- **部分批准后第二轮再改同一区域**：批准动作把基线对应区间"吃"成当前内容，该段从此退出 diff；第二轮再改时 diff 只显示批准之后的新增差异。语义自洽：用户批准过的内容成为"新的原文"。

VS Code Copilot Edits 官方博客印证了这一语义："diff 相对磁盘上的原始文件，即使你部分接受/拒绝之后依然如此"。

**该模型的诚实代价**（业界普遍接受，本项目同样接受）：

- 失去逐轮归因：累计 diff 分不清哪行是第一轮改的、哪行是第二轮。
- 用户在 pending 期间的手动编辑被吸收进 diff 高亮，无法与 Agent 修改区分。

### 2.3 交互设计教训

- **Cursor 的反面教材**：原始快照挂在会话上，切换会话会丢弃未审阅 diff 甚至被静默 auto-accept。**教训：基线必须按文件挂在工作区上，不能挂在会话上。**
- **Cursor 2.x 的正面教材**：默认 auto-accept、不阻塞用户，但 diff 依然可见、可点击导航。**教训：可见性与强制性解耦——永远可见，永不阻塞。**
- **VS Code 的粒度教训**：逐 hunk 是精细化操作，文件级和会话级批量接受/拒绝才是主路径。
- **Anthropic auto mode 的启示**：终局是信任分级（低风险自动放行、高风险保持高亮），但这是演进方向；数据模型不应堵死这条路。

### 2.4 明确不做的

- 逐轮分层 diff 与修订归因（OT 复杂度）
- 修订嵌套（变更对象进入文档模型）
- 源码模式（CodeMirror）的 merge view——文档写作基本在预览模式进行
- 非 markdown 格式的内嵌审阅
- 信任分级自动放行（演进方向，一期不做）

---

## 3. 状态模型设计

### 3.1 核心状态

每个进入审阅状态的 markdown 文件对应一条审阅记录：

```
DiffReviewRecord {
  filePath: string            // 工作区相对路径（posix 风格）
  baselineText: string        // 基线内容 B：Agent 首次修改该文件之前的完整原文；null 表示新建文件
  baselineCapturedAt: number
  createdBySessionId: string  // 首个触发捕获的 Agent 会话（仅溯源用，不绑定生命周期）
  updatedAt: number
}
```

**就这么多**。没有 hunk 列表、没有批准状态、没有 diff 对象——这些全部是 `diff(B, D)` 的推导值，每次实时计算。

### 3.2 生命周期

- **创建**：Agent 的文件变更追踪器在捕获某 markdown 文件的**首个** per-turn 基线时，若该文件尚无审阅记录，则以同一时刻的内容建立审阅基线。
- **更新**：批准/拒绝操作重写基线文本，落盘持久化。
- **消亡**：当 `diff(B, D)` 为空（B 与 D 内容一致）时，记录自动删除。全部接受、全部拒绝、per-turn 整文件撤销恰好回到初始态、用户手动改回原文，都会自然消亡。消亡不需要任何显式协调逻辑。**消亡判定仅在 diff 未熔断且为空时成立**——熔断返回的空标记不得被误读为"无差异"，否则 1–10 MiB 区间文件（超过 diff 熔断 1 MiB 上限但未超基线捕获 10 MiB 上限）的基线会被错误销毁。实施时考虑将基线捕获上限与 diff 熔断上限对齐，从源头消除该灰色区间。
- **消亡检测时机**：打开中的文件在编辑器内实时检测（diff 重算为空即消亡）。未打开的文件由主进程惰性检测：`diffReview:list` 刷新时对每条记录比对当前文件与基线 blob——**判据为 LF 归一化（CRLF→LF）后逐字节相等**，与 diff 引擎的归一化口径一致；若用原始字节严格相等，EOL 差异会造成"投影为空但记录永不消亡"的僵尸 badge。相等即删记录并发 `diffReview:changed`。
- **手动编辑吸收**：用户在审阅期间的编辑直接改变 D，被 diff 吸收，不需要任何特殊处理。
- **文件删除**：D 不存在时 diff 视为"全部删除"（若 B 非空）。v1 对"Agent 删除文件"场景只保留文件级 per-turn 撤销通道，不做内嵌审阅（无编辑器载体）；用户手动删除文件则记录清理。
- **基线捕获失败的降级**：pre-shell 扫描受 32MiB 总字节 / 10k 文件 / 300ms 三重预算限制，超限时快照内容为 undefined（fail-closed）。此时**不创建审阅记录**——与 `noBaselineBlob` 同哲学：宁可没有审阅，绝不建立错误基线。该文件的 per-turn 文件级撤销仍然可用。
- **脏文件基线污染（已声明的已知边界）**：若被 Agent 修改的文件当前处于打开且有未落盘编辑的状态，基线捕获的是磁盘旧文，用户未落盘编辑会被算进 diff。语义上与"用户编辑被吸收"一致，不视为数据错误；且打开中的文件被外部写入时本就走 `saveStatus: 'conflict'` 冲突通道。v1 不做"Agent 写盘前强制 flush 编辑器"的联动优化。

### 3.3 新建文件的特殊处理

Agent 新建的 markdown 文件基线为 `null`（而非空字符串），语义为"创建型审阅"：整个文件内容是一个插入块。接受 = 记录消亡（文件成为既成事实）；拒绝 = 删除文件（二次确认后执行）。基线为 `null` 与空字符串必须区分：空字符串表示"原文件存在但为空"，拒绝时恢复为空文件而非删除。

### 3.4 未打开文件的审阅呈现

Agent 修改未打开的 markdown 文件时，审阅记录照常创建。v1 的呈现路径：**文件树 badge**（见 5.7 节）提示该文件有待审阅变更；用户打开文件后编辑器内投影自然出现。不在后台为未打开文件构建任何 Lexical 实例或预计算 diff——diff 计算只在编辑器打开时进行。这是 v1 把文件树 badge 纳入范围的原因：没有它，跨会话持久化的审阅状态完全没有发现性，`diffReview:list` 将没有消费者。

### 3.5 边界情况矩阵

| 场景 | 行为 | 机制 |
|---|---|---|
| 第二轮编辑叠加在首轮上 | 累计 diff 自动更新 | diff 现算，无状态迁移 |
| 部分批准后第二轮改同一区域 | 只显示批准后的新增差异 | 基线区间已被批准动作吃掉 |
| 用户在 pending 期间手动编辑 | 编辑被吸收进 diff | D 是唯一事实源 |
| per-turn 整文件撤销 | diff 自动重算；若回到初始态则审阅消亡 | 两系统通过 D 解耦 |
| 应用重启/隔天继续 | diff 完整恢复 | 基线 sidecar 持久化 + 文件树 badge 发现性 |
| 外部工具（git pull、其他编辑器）改文件 | diff 重算，吸收外部变更 | 与手动编辑同构 |
| shell 扫描预算超限 | 不创建审阅记录 | fail-closed，per-turn 撤销兜底 |
| Agent 正在写入该文件的瞬间用户操作 | 操作与手动打字同级 | 单线程编辑器模型 + 操作前一致性校验 |

---

## 4. 总体架构

```
renderer (预览编辑页)
  DiffReviewStore (zustand, per-file 记录缓存 + 审阅撤销栈)
       │                ▲
       ▼                │ editor.update (diff-projection tag)
  WorkbenchDiffReviewPlugin (Lexical 投影 + hover 操作按钮 + 顶部 pill)
       │
  diff 引擎层 (结构化行级 diff + 词级展示高亮, worker 分流)
       │ IPC diffReview:*
───────▼───────────────────────────────────────────────
main
  DiffReviewService
   ├─ 基线捕获钩子：复用 agentFileChangeTracker 的
   │   beforeToolCall / pre-shell 扫描时刻
   ├─ 持久化：.multichat/diff-review/ (blob + index.json)
   ├─ 原子写 + 串行锁（复用 annotationService 模式）
   └─ 消亡检测：记录加载与操作时校验 diff 是否为空
```

分层约束遵循项目既有边界：主进程管基线捕获/持久化/消亡判定；renderer 管 diff 计算、投影渲染与交互操作。diff 计算放 renderer 的原因：需要与编辑器当前内容（可能未落盘）保持一致，且渲染层已有 worker 分流的 diff 基础设施。

**关键事实源约定**：diff 的 D 侧取**编辑器当前内容**而非磁盘文件。审阅投影与编辑器同源，用户看到什么就审什么。所有批准/拒绝操作在**源码文本空间**执行（见 5.5 节），经编辑器重载生效，自然走既有写盘管道。

---

## 5. 具体实施方案

### 5.1 数据契约与持久化

**存储位置**：`.multichat/diff-review/`（文档所在工作区下），与 annotations 旁路存储同构：

```
.multichat/diff-review/
  index.json                    # { version, records: { [key]: { filePath, blobFile|null, baselineCapturedAt, createdBySessionId, updatedAt, isNewFile } } }
  blobs/<sha1-key>.baseline.md  # 基线原文（独立 blob；isNewFile 时无 blob）
```

- key = `sha1(工作区根绝对路径 + filePath)` 前 32 位，与 annotationService 同模式。
- 所有写入 temp + rename 原子化；read-modify-write 走 per-key 串行 promise 链（复用 `annotationService` 的 `serial()` 模式）。
- 基线大小上限复用 `MAX_BASELINE_BLOB_BYTES`（10 MiB），超限不进入审阅。
- `index.json` 的读取不进锁，写入必须原子。

**主进程服务**：`src/main/services/diffReviewService.ts`

```
ensureBaseline(workspaceRoot, filePath, content|null, sessionId)  // 幂等：已有记录则 noop；content 为 null 表示新建文件
getReviewRecord(workspaceRoot, filePath)                          // 读单条（含 baselineText）
listReviewRecords(workspaceRoot)                                  // 列表（文件树 badge 用）
rewriteBaseline(workspaceRoot, filePath, newBaselineText)         // 批准操作后的整基线重写
deleteReviewRecord(workspaceRoot, filePath)
```

**与变更追踪的接线点**：`agentFileChangeTracker` 在捕获 per-turn 基线成功的位置（edit/write 工具的 `beforeToolCall` 与 pre-shell 扫描两处）追加调用：markdown 类别（`getFileCategory()` 判定）且扫描快照内容存在时 `ensureBaseline`。扫描快照缺失（预算熔断）时跳过，不创建记录（见 3.2 降级规则）。复用同一时刻的内容快照，两个基线语义对齐且零额外 IO。

**注意**：per-turn 基线与审阅基线是**两个独立数据**，语义不同（回合级 vs 会话级累计），存储分离，禁止复用混用。per-turn 基线随 rewind 删除；审阅基线永不随会话操作删除，只在 diff 为空时消亡。

### 5.2 Diff 引擎（结构化改造，不是直接复用）

**评审确认的事实**：`gitDiff.ts` 的现有输出 `lineMarks` + `deletedAfter` 在构建时**丢弃了**批准/拒绝所需的全部信息——`deletedAfter` 只有行数计数没有删除行原文，modified 行不携带新旧配对关系；且 `myersDiff` 是模块私有函数。因此 diff 引擎需要正式改造，列为开发任务而非"复用"：

1. **提取共享内核**：`myersDiff`（整数数组 Myers）提取为共享模块 `src/renderer/src/utils/diffCore.ts` 导出，`gitDiff.ts` 改为调用方。gutter 现有行为必须保持字节级兼容（回归验证项）。
2. **结构化行级 diff**：新增 `diffLinesStructured(baseLines, currLines)`，输出操作序列：`{ type: 'keep'|'insert'|'delete'|'modify', baseStart, baseEnd, currStart, currEnd, baseLines, currLines }`——保留双侧行区间和被删行原文。`gitDiff.ts` 的折叠输出改为从结构化结果派生，保证单一事实源。
3. **行内词级 diff**（新增，`diffWords.ts`）：零新增生产依赖，自研 token 化 + 复用 `diffCore` 的 Myers：
   - **token 化规则**（中文写作场景关键）：CJK 字符逐字成 token；拉丁字母/数字连续成词；空白连续成 token；标点单独成 token。jsdiff 按空格分词，中文整段会被当成一个"词"，不可用——这是自研的直接理由。
   - **块级熔断**：词级 diff 以单块为输入，但中文逐字 token 化后长段落 token 数可达数千，编辑步数风险高于行级。熔断参数：单块 token 数超过 2000 或预估编辑步超过 800 时，该块**放弃词级高亮、仅保留块级标识**（降级只损失展示精细度，不影响任何操作正确性），宁缺不错。
   - **高亮分组合并**：间隔小于 3 个保留 token 的变更并入同一展示组，避免高亮碎片化影响阅读；该阈值仅影响展示，不影响操作边界。
4. **大文档分流**：仿照 `useGitLineDiff` 的 worker 通道（4000 行阈值），diff review 的行级计算同样可分流；词级 diff 只作用于 modified 块，规模有界，留在主线程。

### 5.3 粒度模型：行/块级操作 + 词级纯展示（v2 用户决策）

**v2 的核心简化**：批准/拒绝**不以字词为单位，而是以行/块为单位**。该决策经高保真原型验证（`docs/prototypes/agent-diff-review-prototype.html`，CDP 行为验收 17/17），对工程复杂度的影响是决定性的：

- v1 方案中难度最高、风险最大的**源码空间 ↔ 纯文本空间字符级坐标转换层**（`inlineCoordinateMap`）**整体取消**——它存在的唯一理由是字符级手术需要精确回译双侧源码区间，行级手术只需要行号区间。
- **格式边界扩展规则（N2）整体取消**：行级手术天然包含行内全部格式标记（`**`、链接语法都是行内容的一部分），不存在"hunk 边界切割格式标记"的问题。
- hunk 数据结构从四套字符坐标简化为**双侧行区间**：`{ baseLineStart, baseLineEnd, currLineStart, currLineEnd, blockKey, type }`。

**粒度定义**：

- **操作单元（hunk）= 连续变更行组，行区间优先、块归属尽力而为**。行级 diff 输出中连续（允许间隔不超过 1 行保留行）的 insert/delete/modify 行合并为一个 hunk。手术只依赖行号区间，块归属仅服务投影与 hover 定位：能干净归属到单个块的 hunk 在块内投影、块上 hover 操作；**跨块边界的 modify 无法干净归属时，不参与逐 hunk 交互，只能走文件级批量操作**——此事实如实声明而非回避。普通中文写作段落多为单行源码（编辑器软换行），一个段落的全部措辞修改自然落入同一 hunk——与原型验证的操作手感一致。
- **展示粒度 ≠ 操作粒度**。块内的词级红绿高亮仍然保留，但**只负责"看清楚改了什么"，不携带任何操作语义**。这是原型的关键交互模型：用户靠词级高亮理解变更，靠块级按钮行使决策。**需要如实声明的取舍**：同一 hunk 内的多处措辞修改无法分别接受——例如同一行段落里 Agent 同时改了开头和结尾两处措辞，接受/拒绝只能整体生效，不存在"接受一半"的路径。该取舍经原型验证为用户接受的简化（操作意图清晰性优先于粒度精细度）。

**词级展示的实现（降级友好、错误代价低）**：

1. modified 块的词级 diff 在**纯文本空间**进行，双侧纯文本各自由对应侧的 markdown 转换产出。转换不要求手写解析器——可复用 Lexical 的导入管道（scratch 转换）或简化的标记剥离，因为输出错误的最坏后果是**高亮错位**，不是手术错误，降级成本低。
2. 转换结果与 Lexical 块 `getTextContent()` 比对校验，不一致则该块放弃词级高亮、仅保留块级标识（整块淡色）。宁缺不错。
3. 词级高亮投影到 Lexical 纯文本范围的技术（纯文本偏移 → TextNode 包裹）与标注系统的 `wrapRange` 同款，是已验证的既有能力，不属于新风险。

**格式变更的呈现规则不变**：块内纯文本 diff 为空但源码 diff 非空时，该块标记为"格式修改块"（琥珀色块级标识），操作为整块粒度。格式变更本来就是整段语义单元。

**diff 计算的数据流**：

```
行级 diff(B源码, D源码) → 按块归属
  ├─ 块内行全 added        → 块级插入 hunk
  ├─ 纯删除行              → 块级删除 hunk（幽灵块）
  └─ 块内 modified 行组    → 行/块级 hunk（操作=行区间替换）
        ├─ 纯文本相等 → 格式修改块
        └─ 纯文本词级 diff → 仅展示层高亮（无操作语义）
```

**（v1 存档说明）**原"坐标系与转换层"章节（字符级双向段映射、格式边界扩展规则）随字级操作粒度一并取消，不再实施；若未来需要恢复字级操作，可参考 git 历史中的 v1 版本。

### 5.4 块级定位（diff → Lexical 块映射）

行级 diff 的块归属复用 git gutter 已验证的对齐管道，但注意评审确认的事实修正：

1. `scanMarkdownSourceBlocks` 的 `SourceBlock` 只有 `startLine/endLine` **行号**——行级粒度下这正是所需精度的上限，块内不再需要字符级坐标。
2. `mapApproximateSegment` 是 `WorkbenchGitGutterPlugin.tsx` 的**本地函数**，不在 `markdownSourceMap.ts` 导出中。复用前需将其与配套逻辑提取为共享模块（`blockAlign.ts`），gutter 与 diff review 共同消费。
3. 对齐输入两侧：`scanMarkdownSourceBlocks(当前文档)` 与 Lexical 顶层节点（`getLexicalBlockKind`/`getLexicalNodeHint`），`alignWithPatienceAnchors` 对齐，1:N 复合段按降级规则整块处理。

### 5.5 操作执行路径：源码文本手术 + sync-external 重载

**评审纠正的关键决策**：批准/拒绝**不做 Lexical 节点级手术**作为主路径。理由：

- "拒绝删除 = 幽灵文本落回正文"若经 Lexical transformer 重新导入，markdown 会被规范化（表格对齐、列表缩进、HTML 注释、非标语法不保真）——用户期望恢复的是**基线原始字节**，得到的却是规范化版本，直接违背增量透传管道存在的理由。
- 节点级批量操作存在坐标系失效问题：节点 key 跨 update 即失效，串行多 update 每次重投影/归一化都会使后续 hunk 坐标失效。

**统一路径**：

0. **前置强制 flush**：先触发一次编辑器 `flushSync`（不等 250ms 防抖自然到期），确保 D 与编辑器内存状态一致——防抖窗口内的 D 是 stale 的，直接手术会在错误内容上动刀。
1. 取编辑器当前同步出的 markdown 源码 D（与投影同源，保证"所见即所审"）。
2. **统一在 LF 归一化空间工作**：diff 计算、坐标系、文本手术全部作用于 CRLF→LF 归一化后的文本（与 `gitDiff.ts` 的既有口径一致）；手术输出写回时按文件原有 EOL 风格转换（复用 `convertEol`）。坐标系永远不接触原始 CRLF 字节，否则偏移会系统性错位。
3. 在字符串上按**行号区间**执行文本手术（行级粒度下不存在字符级偏移问题）：
   - 逐 hunk：整块行区间的替换/插入/删除。
   - 批量：在完整 diff 上**从后往前**按行号一次性应用，单事务无中间态。
4. 手术结果经 `sync-external` 管道整体重载编辑器（与外部文件变更同路径，但**附加 `HISTORIC_TAG`**——审阅操作的重载不进编辑器撤销栈，理由见 5.8 节），250ms 防抖写盘自然生效。
5. 基线在主进程同步重写落盘。

**frontmatter 口径**：diff 与手术的作用域**包含 frontmatter**——基线快照是完整文件字节，排除 frontmatter 会让 Agent 修改 frontmatter 时无法审阅。但 frontmatter 不参与 Lexical 投影（编辑器正文只有 body）：frontmatter 区域的源码差异统一聚合为**一个块级 frontmatter hunk**，呈现在编辑器顶部 frontmatter 面板区域（该面板已有独立 UI），操作粒度为整体接受/拒绝，不做行内展开。

**块对齐的隐含前提显式化**：`scanMarkdownSourceBlocks` 必须对**两侧**分别执行——`scanMarkdownSourceBlocks(baseline)` 提供 B 侧块结构、`scanMarkdownSourceBlocks(当前文档)` 提供 D 侧块结构，行级 diff 的块归属以 D 侧扫描为准（投影目标），B 侧扫描服务于删除内容定位（幽灵块渲染与拒绝删除时的行区间归属）——行级粒度下格式标记天然随行走，B 侧不再需要任何字符级定位。

**代价与缓解**：整文重载会丢失光标位置和滚动位置——操作前记录滚动偏移与光标所在块的纯文本锚点（参照标注系统的 exact/prefix/suffix 锚定模式），重载后恢复。重载对未编辑区域**无保真风险**：`scanMarkdownSourceBlocks` 的 `block.raw` 透传机制保证未修改块逐字节回写。手术的字符串本身就是编辑器序列化输出，round-trip 一致性由既有管道保证。

**操作语义表**（B = 基线源码，D = 当前源码，区间均为**行号区间**）：

| 操作 | 对 D 的手术 | 对 B 的手术 |
|---|---|---|
| 接受修改块 | 无（新版已在正文） | 该块行区间吃入 D 侧新源码（含全部格式标记，天然完整） |
| 拒绝修改块 | 该块行区间替换为 B 侧原始行（**原始字节**，非重新导入） | 无 |
| 接受插入块 | 无 | 吃入整块行区间 |
| 拒绝插入块 | 删除整块行区间 | 无 |
| 接受删除块（幽灵） | 无（幽灵移除即完成） | 移除该块行区间 |
| 拒绝删除块（幽灵） | 在删除位置插回 B 侧原始行 | 无 |
| 格式修改块接受 | 无 | 整块源码吃入 |
| 格式修改块拒绝 | 整块源码替换为基线原文 | 无 |
| 全部接受 | 无 | B := D，记录消亡 |
| 全部拒绝 | D := B | 记录消亡 |
| 新建文件接受 | 无 | 记录消亡 |
| 新建文件拒绝 | 删除文件（二次确认） | 记录消亡 |

**并发保护**：操作执行前校验——将操作依据的 diff 快照与**执行时刻**重算的 diff 对比，目标 hunk 区间文本不一致则放弃该操作并重算投影（"用户编辑优先，审阅操作自动失效"，staleness fail-closed 哲学）。全部拒绝前同样做整体校验。

### 5.6 Lexical 投影渲染

投影是编辑器派生态：**绝不进入写盘序列化，绝不进用户撤销栈**。两道防线缺一不可（评审确认现有防御是"登记制"而非自动免疫）：

**防线一：sync listener tag 过滤**。`MarkdownSyncPlugin.tsx` 的 update listener 逐项跳过 `'sync-external'`、`'annotation-sync'`、`'code-exit'`、`'table-resize'`、`'pending-insert-preview'`——`'diff-projection'` 必须加入该名单（v1 必做项）。否则投影更新 → 触发 250ms 写盘 → 每 600ms 重投影 → 再触发写盘，文件内容持续 churn。

**防线二：序列化剥离**。写盘主路径是**增量拼装**（`assembleIncrementalMarkdown`），不是 shadow 导出（`stripMarkNodesForSerialization` 只服务于标注不变量校验，从不参与写盘）。剥离必须针对真实写盘路径设计：

- **行内节点**：`DiffMarkNode`/`DiffDeletionNode` 的剥离点收敛在 `exportSingleTopLevelNode`（增量拼装的单块导出入口）——导出前对块内子树做 diff 节点剥离（DiffMark 解包提升 children、DiffDeletion 删除）。单点收敛，避免散落多处。shadow 导出路径同步扩展（服务复制/导出等非写盘消费者）。
- **块级幽灵节点**：`DiffGhostBlockNode` 是未映射顶层节点，会落入增量拼装的 else 分支照常导出并注入多余空行分隔。排除点：`assembleIncrementalMarkdown` 顶层遍历处跳过该类型节点（不参与拼装、不产生分隔符）；`collectDirtyTopLevelBlocks` 排除（投影不标脏、不破坏零拷贝快速路径）。参照 `$isPendingInsertNode` 在源码中 10 处排除先例，实施时用 grep 全量核对排除面。

**行内投影节点是纯展示语义**（v2 粒度模型在渲染层的投影）：`DiffMarkNode`/`DiffDeletionNode` 只负责"看清楚改了什么"，不携带任何操作含义，不参与 hunk 定位与操作——操作永远以块内行区间为单位，由块级 hover 按钮触发。复制路径上它们必须被剥离为纯文本（不应把删除内容复制出去）。
**三种投影节点**：

1. **`DiffMarkNode`**（行内插入/修改）：独立 inline ElementNode（`isInline` + `extractWithChild`），children 是正文原有文本，DOM 绿色底色。不复用 `MarkNode`——标注系统按 id 集合管理清理，共用类型会互相误清理。正确范式参照是 MarkNode + annotation-sync 的防御体系，而非 PendingInsertNode（后者是块级容器、children 参与导出，与 diff 投影"inline + 必须剥离"的需求相反）。
2. **`DiffDeletionNode`**（行内删除）：inline DecoratorNode，保存被删文本，渲染红色删除线只读原子。**其 `getTextContent()` 定义为空串**——与复制剥离目标行为一致（被删文本不属于文档），且保证重投影循环中词级校验（对比 `getTextContent()`）不被已存在的删除投影自我破坏。
3. **`DiffGhostBlockNode`**（块级删除）：块级 DecoratorNode，保存被删整块的**原始 markdown 源码**，渲染灰底红字只读块。块级插入不新增节点——被插入的块本身是正文，仅 CSS 类装饰。

**复制/导出路径审计**（评审指出的遗漏）：Ctrl+C 跨越 DiffDeletion 的选区行为需要在验收中实测定性（DecoratorNode 的剪贴板序列化默认行为）；目标行为：复制内容不含被删文本（拒绝前它不属于文档）。导出/打印等序列化路径统一过剥离后的导出函数。

**重算与选区保持**（评审指出的 P2 缺陷）：

- 编辑器内容变更 debounce 600ms 重算 diff；投影更新前记录选区的块内纯文本偏移锚点，投影后按锚点恢复——`SKIP_SELECTION_FOCUS_TAG` 只防主动抢焦点，不防 DiffMark unwrap/rewrap 导致的锚点节点死亡被动丢失，必须主动保持。
- **最小化重投**：对相邻两次 diff 结果按块比较，只重投影 hunk 发生变化的块，未变化块的 DiffMark 保持不动——消除用户在 diff 区域附近打字时的整文闪烁与选区抖动。这是 v1 必做项而非优化项，因为"看着 diff 顺手改"是最高频场景。
- 投影全部携带 `['diff-projection', HISTORIC_TAG, SKIP_SELECTION_FOCUS_TAG]`。

**降级规则**（注意：降级只影响**展示方式**；操作始终作用于 hunk 行区间，但跨块 modify 等无法干净归属单块的 hunk 不参与逐 hunk 交互，只能走批量操作——见 5.3）：

| 块类型 | 投影方式 |
|---|---|
| 段落/标题/列表项/引用 | 块级底色标识 + 块内词级红绿高亮（纯展示） |
| 词级高亮校验失败的块（纯文本转换与 `getTextContent()` 不一致） | 仅块级底色标识，放弃词级高亮 |
| 代码块/表格/HTML 表格/公式/图片 | 整块标识（不做词级展开——这些块的内容纯文本不可靠或对照无意义） |
| 格式修改块（纯文本不变、源码变） | 琥珀色整块标识 |
| modify 横跨多个块的差异 | 无法干净拆分时按整块标识降级，不做跨块行内投影 |
| 1:N 复合映射段 | 整块标识，不做词级展开 |

### 5.7 hover 操作按钮与批量操作

**逐 hunk 操作（v2 用户决策，高保真原型验证）**：**hover 交互**——鼠标悬停在 hunk 块上时，✓ 接受 / ✗ 拒绝两个按钮直接出现在块的**右侧**：单行块（标题、单行段落等）垂直居中，多行块位于**右下角**。按钮即界面全部文案，不加说明文字。视觉复用 `PendingInsertNode` 的 ✓/✗ 语言。

**实现要点**：

- **共享单一浮动元素**：全编辑器只有一个按钮组实例（不进文档 DOM、不是 Lexical 节点），按 hover 目标用绝对坐标定位。这天然免疫投影节点序列化问题，也没有任何节点生命周期管理成本。
- **定位参照**：目标块（多元素共享同一 hunk 时取首元素）的 `getBoundingClientRect` 相对编辑器滚动容器换算；右缘内缩 8px，单行阈值按块高判定（原型验证值 42px）。
- **显隐规则**：mouseover/mouseout 事件委托——进入 hunk 块或按钮区保持显示，移出两者即隐藏；编辑器滚动时立即隐藏（滚动中坐标失效，避免悬浮错位）。hover 中的 hunk 加强底色与左边线给"操作目标"一个明确预告——**强调范围按 hunk 行区间覆盖的 DOM 行计算而非整块**（多行块内含多个独立 hunk 时整块亮起会错误预告操作范围）；单行段落场景两者等价。
- **选择该方案的理由**（对照 v1 的"点击 diff 区域弹出浮动条"）：点击方案中"点击文本想编辑"与"点击 diff 想审批"两个意图冲突，需要额外的判定规则；hover 方案零点击成本、意图无歧义，且不常驻占用视觉空间——与"审阅是 pull 式"的功能定位一致。代价是触屏/键盘可达性较弱：键盘可达性在 v1 没有逐 hunk 等价物（hunk 导航快捷键排入 v1.1），文档写作场景以鼠标交互为主、此取舍可接受。

**文件级批量操作**：编辑器顶部非阻塞 pill（仅在当前文件有待审阅 diff 时）：`N 处变更 · ✓ 全部接受 · ✗ 全部拒绝 · ↶`。pill 采用 pointer-events 分层浮动模式。全部拒绝有二次确认（会修改正文），全部接受无需确认（不改正文，只收敛基线）。hunk 导航 ‹ › 不进 v1。

**文件树 badge**（v1 范围）：有待审阅 diff 的 markdown 文件在文件树中显示圆点 badge，提供跨会话发现性（3.4 节的结论）。数据源为 `diffReview:list`，工作区加载时拉取 + `diffReview:changed` 事件增量刷新。

### 5.8 撤回（审阅操作的撤销）

**需求**：批准和拒绝都允许撤回。

**方案：`(B, D)` 对快照栈 + staleness 防护**（评审纠正后的版本）。

- 每次批准/拒绝操作执行前，快照 `(baselineText, 编辑器当前 markdown)` 全对，压入该文件的审阅撤销栈（内存态，上限 20 步，undo-only，不做 redo——评审确认的复杂度裁剪）。
- **post-state 的捕获时点（关键定义）**：每步快照同时存 post-state，但 post-state **不是手术输出的字符串**，而是操作引发的 `sync-external` 重载稳定后、从编辑器实际序列化回读的内容。理由：手术区域是脏块，不享受 `block.raw` 透传之外的额外承诺，重载后编辑器 round-trip 可能对该区域做归一化；若存手术输出串，当前 D 将永远 ≠ post-state，严格相等闸会永远拒绝撤回。
- **撤回前的 staleness 闸（懒惰失效，不设主动清空）**：撤回 = 用快照恢复 (B, D)。但"接受 hunk → 用户手打三段话 → 点撤回"的场景下，盲目恢复会静默吞掉用户手动编辑。因此撤回前校验**当前编辑器内容与该步 post-state 严格相等**——不等即拒绝撤回并提示"文档在审阅操作后有新编辑，无法安全撤回"，用户仍可使用编辑器自身 Ctrl+Z 或 per-turn 文件级撤销。**不在任何 reload 时刻主动清空撤销栈**：审阅操作本身就走重载，清栈规则会在操作瞬间清空自己的栈；且严格相等校验已经能在撤回时刻懒惰地消化一切失效场景（外部重载、冲突解决、手动编辑都会使当前 D ≠ post-state），主动清空既有害又多余。
- 校验通过的撤回：基线经 `rewriteBaseline` 落盘 + 正文经 `sync-external` 整体替换重载。注意撤回"全部接受"或"全部拒绝"时记录已消亡，`rewriteBaseline` 的语义定义为**幂等重建**：记录不存在时按给定基线重建记录，存在时覆盖——保证撤回链在记录消亡后仍可完整回溯。
- **撤回"新建文件拒绝"的特殊路径**：该操作的 D 侧效果是删除文件，撤回时需要**先重建已删除的文件**（写入快照中的完整内容）再触发编辑器重载——与常规 sync-external 文本替换不同，实现时单独处理此分支，不能复用通用重载路径而假设文件存在。

**与编辑器 Ctrl+Z 的关系**：两套撤销栈在语义上分离——编辑器栈管正文编辑，审阅栈管审阅决策。审阅操作引发的重载携带 `HISTORIC_TAG`（不进编辑器撤销栈），避免用户 Ctrl+Z 撤出一个无内容的整文替换步。需要如实记录的边界：Agent 写盘引发的外部重载是普通可撤销 update（既有行为，不在本功能范围），用户 Ctrl+Z 链条穿越该类重载边界时文档会回滚到更早状态——此时 diff 按现算规则呈现，在快照派生模型下依然自洽（hunk 重新出现是模型真相而非数据错误）；但**接受操作收敛掉的基线不能通过 Ctrl+Z 恢复**（基线变更从不进编辑器栈），唯一回撤通道是审阅撤销栈。审阅撤回入口在顶部 pill（↶ 按钮）与快捷键 `Ctrl+Alt+Z`。

**持久化边界**：撤销栈仅存内存；应用重启后不可撤回历史审阅操作，per-turn 文件级撤销是更粗粒度的兜底。v1 不做撤销栈持久化。

### 5.9 与既有系统的协调规则

1. **per-turn 文件级撤销**：不做硬绑定。per-turn undo 写盘 → 编辑器外部变更通道重载 → diff 重算，回到初始态则审阅消亡。两系统共享"D 唯一事实源"哲学。
2. **Git gutter**：并行存在，数据源独立、渲染层不同（左缘色条 vs 内容装饰）。`diffCore.ts` 提取后两者共享 diff 内核，gutter 行为回归验证。
3. **标注系统**：DiffMarkNode 与 MarkNode 独立类型，清理互不影响；diff 区域内标注保持有效。
4. **外部变更冲突**：`saveStatus: 'conflict'` 通道优先，审阅投影暂停更新直至冲突解决。
5. **rewind**：删除 per-turn 记录不影响审阅基线；rewind 联动回滚文件内容则 D 变化 → diff 重算。

### 5.10 IPC 契约

新增 `diffReview:*` 通道族，`{ success, data?, error? }` 统一返回结构，同步 `ipcHandlers.ts`、`preload/index.ts`、`index.d.ts`、渲染层调用点：

```
diffReview:getRecord      (workspaceRoot, filePath) → record | null（含 baselineText）
diffReview:list           (workspaceRoot) → 摘要列表（文件树 badge 消费）
diffReview:rewriteBaseline(workspaceRoot, filePath, newText) → void
diffReview:deleteRecord   (workspaceRoot, filePath) → void
```

推送事件：`diffReview:changed`（记录创建/基线重写/消亡），携带 filePath。基线捕获钩子写盘后触发，打开中的编辑器即时投影；文件树 badge 增量刷新。

### 5.11 渲染层模块划分

```
src/renderer/src/
  utils/diffCore.ts                   # 从 gitDiff.ts 提取的 myers 共享内核
  utils/diffLinesStructured.ts        # 结构化行级 diff（双侧区间 + 删除原文）
  utils/diffWords.ts                  # CJK 友好 token 化 + 词级 diff + 展示分组合并
  utils/blockAlign.ts                 # 从 gutter 插件提取的块对齐共享逻辑
  store/diffReviewStore.ts            # 记录缓存、审阅撤销栈、操作事务入口
  hooks/useDiffReviewDiff.ts          # diff 计算编排（worker 分流）+ hunk 组装
  components/workbench/
    DiffReviewNodes.tsx               # DiffMarkNode / DiffDeletionNode / DiffGhostBlockNode
    WorkbenchDiffReviewPlugin.tsx     # 投影插件（重算、选区保持、最小化重投）
    DiffHunkHoverActions.tsx          # hover 操作按钮（共享单一浮动元素）
    DiffReviewTopPill.tsx             # 顶部批量操作 pill
```

既有文件改动清单：`gitDiff.ts`（内核提取 + 改为结构化派生）、`MarkdownSyncPlugin.tsx`（sync listener tag 名单 + `exportSingleTopLevelNode` 剥离 + shadow 导出扩展）、`markdownSourceMap.ts`（幽灵节点排除点）、`WorkbenchFileTree.tsx`（badge）、编辑器节点注册。

### 5.12 主题与视觉

遵循 `DESIGN.md` token。插入：绿色系底色；删除：红色删除线；幽灵块：灰底 + 红字 + 删除线；hover 按钮复用 PendingInsert 的 ✓/✗ 视觉语言。深浅色主题双验。界面不加说明性文字，图标 + 数字表达。

---

## 6. 分期实施计划

**v1（本期范围，完整闭环）**：

1. `diffCore.ts` 提取 + 结构化行级 diff 改造（含 gutter 回归）
2. `diffWords.ts` 词级展示高亮（自研 CJK token 化 + 复用 diffCore，仅服务展示层，无操作语义）
3. `DiffReviewService` + 基线捕获钩子接线 + 持久化 + IPC 族 + 文件树 badge
4. 三个投影节点 + 序列化剥离防线 + sync listener tag + 投影插件（含选区保持、最小化重投）
5. 文本手术操作路径 + 逐 hunk/批量批准拒绝
6. 审阅撤销栈（staleness 防护）
7. 消亡检测与清理

**v1.1（可选增强，按需排期）**：hunk 导航快捷键、审阅状态在 ChangedFilesCard 上的联动提示、Agent 写盘前强制 flush 脏编辑器。

**明确不在路线图内**：源码模式 merge view、逐轮归因、信任分级自动放行、非 markdown 格式。

---

## 7. 验证方案

项目无测试运行器，验证 = lint + build + 桌面实测 + CDP 行为验收。

1. **服务层无头测试**：仿照 `scripts/verify-agent-file-revert.mjs` 的 esbuild + electron stub 模式，对 `DiffReviewService` 做真实文件级测试：基线捕获幂等、原子写、消亡检测、并发串行锁、预熔断降级。
2. **词级展示与 diff 算法单元验证**：
   - `diffWords`：中文措辞修改、跨行改写、空白标点边界样本，人工核对展示高亮分组；2000 token 熔断样本验证降级为块级标识。
3. **CDP 桌面验收**（`--remote-debugging-port=9223`）关键路径：
   - Agent 修改打开中的 markdown → 投影出现；**磁盘文件逐字节比对无 diff 痕迹**（序列化剥离验证的核心验收）
   - 投影状态下连续写盘 3 次，文件内容零 churn（tag 过滤验证）
   - 逐 hunk 接受/拒绝全组合（行级修改块/块级插入/幽灵删除/格式修改块 × 接受/拒绝）→ 正文与基线各自正确，拒绝删除恢复**原始字节**（非标格式样本）
   - 全部接受/全部拒绝 → 记录消亡，编辑器无残留装饰
   - 撤回链 + staleness：操作后手动编辑再撤回 → 拒撤提示；无编辑撤回 → 精确恢复
   - 打字时投影不闪烁、光标不跳（选区保持 + 最小化重投验证）
   - 文件树 badge 出现/消失与审阅状态同步；重启应用后 badge 与投影恢复
   - Ctrl+C 复制跨越删除区域的选区，剪贴板行为定性
   - hover 操作按钮定位：单行块（如标题、单行段落）按钮垂直居中于右侧；多行块按钮位于右下角；鼠标移出或滚动后按钮立即隐藏；相邻 hunk 快速移动鼠标时按钮跟随正确、不闪烁
   - 大文档（约 200KB）单次逐 hunk 操作的耗时与闪烁实测（整文重载成本定性）
   - CRLF 文件全链路：diff/投影/手术/基线无偏移错位，写回保持原 EOL
   - frontmatter 修改场景：顶部面板区域出现整块 frontmatter hunk，接受/拒绝正确
   - 格式修改块样本：仅改动加粗/链接等格式标记（纯文本不变）的块出现琥珀色整块标识，接受/拒绝后无残留格式差异；拒绝恢复基线原始格式字节
   - 深浅色主题
4. **回归面**：git gutter（diffCore 提取后行为不变）、标注系统共存、PendingInsert 并存、frontmatter 保持、增量拼装零拷贝路径（无投影时性能不退化）。

---

## 8. 风险与开放问题

| 风险 | 等级 | 缓解 |
|---|---|---|
| 投影节点在增量拼装管线的排除面遗漏 | 高 | grep 全量核对 `$isPendingInsertNode` 10 处先例同规模铺开；CDP 逐字节验收兜底 |
| 词级高亮错位（纯文本转换与 Lexical 不一致） | 低 | 逐块 `getTextContent()` 比对校验，不一致即放弃该块词级高亮、仅保留块级标识；最坏后果是少一层展示，不产生任何操作错误 |
| 投影节点被用户编辑破坏 | 中 | 派生态容忍破坏：600ms 重算自愈；打字进装饰区被吸收 |
| 词级 diff 在超长段落性能劣化 | 低 | 2000 token 熔断降级为纯块级标识（仅损失展示精细度） |
| 基线重写与 per-turn 写盘竞争 | 低 | mtime 冲突通道 + 串行锁 |
| sync-external 重载的光标/滚动丢失 | 中 | 操作前锚点记录 + 重载后恢复 |
| 逐 hunk 操作的整文重载成本被低估的风险 | 中 | 如实认知：每次操作触发全文档 DOM 重建（图片/公式重渲染闪烁）、`workbench:markdown-imported` 事件连带标注系统全量重投影（含两次全篇序列化校验）、复合块基线逐块 shadow 导出。低频点击操作可接受，但验收必须含大文档（约 200KB）单次操作耗时与闪烁实测；若实测不可接受，v1.1 做块级局部重载优化 |
| exotic 块内措辞级审阅缺失 | 已接受 | v1 整块粒度 |

**开放问题**（实施中验证后定稿）：

1. 操作单元合并间隔（块内间隔不超过 1 行保留行合并为一个 hunk）与词级高亮合并阈值（间隔小于 3 个保留 token 的变更并入同一高亮组）的手感调校——中文写作场景可能需要调小；段落折行（改写后行数变化）时行级 diff 的 hunk 归属边界也需要实测打磨。（撤销栈 reload 失效问题已在 5.8 节以懒惰 staleness 校验结案，不再列为开放问题。）
2. 块级幽灵删除在大段删除时的视觉重量——可能需要折叠为"已删除 N 行，点击展开"。

