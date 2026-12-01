> Created: 2026-11-28 19:28 (+08:00)

# Markdown 版本对比编辑模式与全模式提交胶囊实施文档

## 1. 背景与目标

工作台 Markdown 编辑器目前只有「预览」和「源码」两种模式。写作场景下，用户修改一篇文档后想知道**自上次提交以来到底改了什么**——哪句话被删了、哪句话被改成了什么样——现有能力只有 Git gutter 的右侧色条（`WorkbenchGitGutterPlugin`），它能回答"哪几行变了"，但回答不了"具体改了什么字"，被删除的内容更是完全不可见。

用户的真实使用链路是：**基于"当前版本 vs 上一个版本"的对比来判断修改是否得当，判断过程中往往想顺手再改几笔，满意后直接把这次修改提交到 Git**。因此本功能一次性交付两个相互咬合的部分：

1. **版本对比编辑模式**：编辑器分段控件扩展为「预览 / 源码 / 版本对比」三态。对比模式下文档以内联方式呈现词级差异——删除的内容就地保留（淡红背景 + 删除线），修改的内容新旧并排呈现，同时**保持完全可编辑**，边审边改。
2. **全模式悬浮提交胶囊**：文档画布右上角常驻一个不占布局的胶囊控件，显示相对上次提交的行级增删统计（`+N −N`）和一个「提交」按钮；点击后弹出提交浮层，一键把**仅当前文件**提交到 Git，提交信息自动生成为「文件名 + 提交日期时间」。胶囊在预览、源码、版本对比三种模式下都可用。

高保真原型已经完成并逐版验收（v1→v5），最终拍板形态见 `docs/prototypes/markdown-diff-review.html`（验收截图 `docs/prototypes/diff-proto-v5-*.png`）。本文档是该交互的落地实施方案，所有交互决策均已通过原型验证，不再论证替代方案。

### 1.1 范围边界

- **仅 Markdown 文件**。非 Markdown 文件没有编辑模式分段控件，不进入本功能范围；提交胶囊一期也只挂在 Markdown 编辑器分支上。
- **基线固定为最近一次提交（HEAD）**。不支持选择历史任意版本对比。用户已明确判断：查看"当前 vs 上上个版本"没有实际使用场景，当前 vs 上个版本足以覆盖"这次修改是否得当"的审阅诉求。基线选择器、版本面板等 UI 在原型 v5 中已全部移除。
- **对比呈现只有内联一种**。上下堆叠、左右双栏在原型阶段经过对比后被用户淘汰（宽屏双栏尚可、常态宽度下半栏长句频繁折行，阅读成本高），v5 已删除全部相关代码，实施时不做呈现方式切换。
- **提交范围固定为当前文件**。胶囊不做多文件勾选、不做提交历史面板——Git 面板（`WorkbenchGitPanel`）已覆盖全量提交场景，胶囊只服务"写作过程中随手提交这一篇"的高频路径。

### 1.2 与 Agent Diff Review 的关系

本功能与 `docs/workbench/agent-diff-review-design.md`（Agent 变更内嵌审阅）在底层能力上高度重叠：词级 diff 引擎、块对齐管道、幽灵节点投影、撤销栈保护是同一套基础设施的两个消费方。两者的差异在于**基线来源与交互语义**：

| 维度 | 本功能（版本对比） | Agent Diff Review |
| :--- | :--- | :--- |
| 基线 | Git HEAD（版本控制事实） | Agent 首次修改前的原文快照（审阅记录） |
| 回答的问题 | 自上次提交以来我改了什么 | Agent 把文档改成了什么样 |
| 核心操作 | 边审边编辑 + 提交 | 逐 hunk 接受/拒绝 |
| 生命周期 | 随 Git 提交自然消长 | 审阅记录显式持久化、diff 为空消亡 |

第 5 章单列共享基础设施清单，标注与 Agent diff 设计文档的对齐关系，供后续统一审查。两份文档的实施顺序不做强制约定，但**先落地的一方必须按共享契约建设底层模块，后落地的一方禁止另起炉灶**。

---

## 2. 交互定义（对照 v5 原型逐条确认）

### 2.1 版本对比模式

- **入口**：编辑器分段控件三态「预览 / 源码 / 版本对比」，无圆点、无徽标。对比模式下不显示任何"旧/新"行徽标——用户已确认单独的修改行加徽标是多此一举。
- **删除内容**：就地保留在原阅读位置，淡红背景 + 删除线，文字颜色与正文一致（不另设灰色）。删除线 1.5px、透明度 0.75。用户已确认：仅靠背景和删除线就足够区分，文字统一正文色。
- **修改内容**：行内词级内联呈现——被替换的旧词以删除样式（淡红背景 + 删除线）紧跟新词（淡绿背景、无删除线）排列，按真实阅读顺序串联，新旧相邻、无分隔符、无徽标。数据层按槽位对齐建模（`{o, n}` 成对），避免"先全旧后全新"的错序问题（该坑已在原型阶段实测踩过并修复）。
- **新增内容**：就地以淡青底色流入正文，不加删除线。
- **格式/结构变更**：表格行、列表项、代码行级别的删除以整行/整块淡红背景呈现，规则与词级一致。

### 2.2 对比模式下可直接编辑

这是本功能区别于"只读 diff 视图"的核心决策。用户在对比视图中发现修改不当时，最直接的诉求是**当场再改**，而不是切回预览、改完再切回来。

- 输入停顿 **700ms** 后词级 diff 按基线防抖重算并更新投影；输入过程中投影保持上一帧结果，不随每次击键重算。
- 撤销/重做走 Lexical 原生 undo 栈。投影更新必须通过 update tag 机制排除在 undo 栈之外（见 4.5），否则一次重投影会摧毁用户的撤销历史——原型用 innerHTML 重渲染实测过这个灾难形态，正文实现不允许重蹈。
- IME 组合输入（`compositionstart/end`）期间暂停重算，`compositionend` 后并入下一次防抖周期。中文输入法是主力输入方式，组合中途重算会打断候选词上屏。
- 光标保持依赖**按块外科式更新**：只重建投影签名发生变化的块，未受编辑影响的块（包括光标所在块之外的全部块）不触碰，光标自然不丢失（见 4.4）。

### 2.3 删除幽灵的"原子岛"语义

已删除的内容不是正文的一部分，但它必须可见、可选、可复制——这是审阅的基础动作。同时它又不能被编辑：允许改幽灵等于允许改历史，语义上不成立。

- 幽灵（删除片段/删除块）渲染为**原子岛**：可选中、可复制、可呼出右键菜单；光标不可进入、键盘输入与删除键对其无效。
- **复制-粘贴即复活**：用户选中幽灵文字复制、粘贴回正文，这段文字就成为真实正文内容，diff 重算后幽灵自然消失。这是唯一的"恢复删除内容"路径，语义干净、零额外 UI。
- 幽灵是**派生状态**：每次投影重算时由基线重建。即便某种边缘操作意外破坏了一个幽灵节点，下一轮重算也会把它还原——健壮性来自"投影永远从 diff 重建"，而不是来自防御每一次破坏。

### 2.4 悬浮提交胶囊

- **位置与形态**：文档画布右上角悬浮，不占布局；毛玻璃、圆角全圆（pill），样式对齐现有 `WorkbenchStatusPill` 的视觉范式但位置在右上（StatusPill 在右下，两者不冲突）。
- **内容**：`+N −N`（行级增删统计，绿色/红色着色）+ 细分隔线 + 「提交」按钮。除此之外没有任何元素——无设置齿轮、无基线选择、无说明文字。
- **常驻性**：三种编辑模式下都显示（用户已确认"所有模式下都可以提交"），但只有有实际变更（`+N −N` 不全为零）时才出现；无变更时整个胶囊消失，不显示禁用态。
- **统计口径**：与对比模式同一套行级 diff 数据，基线同为 HEAD，避免胶囊数字与对比视图不一致。

### 2.5 提交浮层与提交流程

- 点击胶囊「提交」弹出浮层：标题「提交当前文件」、可编辑的提交信息输入框（预填 `文件名 + 空格 + YYYY-MM-DD HH:mm`，如 `文档对比功能设计.md 2026-11-28 16:35`）、提交范围说明（仅此文件，不影响工作区其他改动——这是与既有 `gitService.commit` 全量 `add -A` 语义的关键差异，必须在界面上让用户确认这一点）、取消/提交按钮。
- 提交执行前**强制 flush 编辑器未落盘内容**（不等自动保存防抖到期），保证提交进 Git 的就是用户眼前看到的内容。
- 提交成功后：toast 提示「已提交」，胶囊消失（统计清零），gutter 色条与对比模式 diff 随基线重载一并刷新。
- 提交失败（合并冲突、hook 拒绝等）：浮层内联展示 Git 原始错误信息，不吞错。

---

## 3. 总体架构

```
┌─ Main ─────────────────────────────────────────────────────────────┐
│ gitService.ts                                                       │
│  · getFileBaseline 扩展 ref 参数 → HEAD 基线读取（4.1）             │
│  · commitFile 新增：单文件 add + commit（4.2）                      │
└──────────────▲─────────────────────────────────────────────────────┘
               │ IPC  workbench:git-baseline (扩展) / workbench:git-commit-file (新增)
┌──────────────┴─────────────────────────────────────────────────────┐
│ Renderer                                                            │
│  workbenchStore.ts        EditorMode 扩展 'diff' + 按 tab 记忆       │
│  useHeadDiff.ts (新)      HEAD 基线加载/缓存/失效 + 防抖 diff 调度   │
│  diffCore.ts/diffWords.ts 词级 diff 引擎（与 Agent diff 共享，第5章）│
│  WorkbenchVersionDiffPlugin.tsx (新)                                │
│      Lexical 投影：插入高亮 + 删除幽灵原子岛 + 按块外科更新          │
│  WorkbenchCommitCapsule.tsx (新)                                    │
│      悬浮胶囊 + 提交浮层 + toast                                    │
└─────────────────────────────────────────────────────────────────────┘
```

分层边界遵循仓库规范：Git 命令与安全校验全部在 main；preload 仅桥接；diff 计算、投影渲染、交互全在 renderer。diff 计算放 renderer 的原因与 Agent diff 相同——**D 侧是编辑器当前内容（可能未落盘），必须与渲染同源**。

---

## 4. 详细模块设计

### 4.1 HEAD 基线读取（main 进程）

`getFileBaseline`（`src/main/services/gitService.ts`）当前固定读取**暂存区**（`:0:<path>`），服务 gutter。版本对比需要 HEAD 基线，两者语义不同：

- **为什么是 HEAD 而不是 index**：本应用没有局部暂存概念，提交即全部落 HEAD。"工作副本 ↔ HEAD"正好等于用户心智中的"自上次提交以来的全部改动"。gutter 设计文档（`docs/workbench/workbench-git-gutter-design.md` 第 1 章）已声明过这一可切换性，架构兼容。index 与 HEAD 在外部 `git add` 场景下会产生分叉，如实接受：gutter 保持 index 语义不动，版本对比用 HEAD，两套色条/高亮在极端边缘场景下可能不一致，属于可理解代价。
- **实现方式**：为 `getFileBaseline` 增加可选参数 `ref: 'index' | 'head'`（默认 `'index'`，gutter 现有调用零改动）。HEAD 分支的读取路径：
  1. `git rev-parse --verify HEAD` 失败 → 仓库 unborn，按 untracked 语义处理（见下）。
  2. `git ls-tree -z HEAD -- <repoPath>` 取 blob sha；无条目 → 文件不在 HEAD（新文件）。
  3. `git cat-file -s` / `git cat-file -p` 读 blob，体积熔断（1 MiB）与二进制判定复用现有逻辑。
- **状态契约扩展**（`GitBaselineStatus`）：新增 `'untracked'` 状态，专供 HEAD 分支——unborn 仓库、文件不在 HEAD 树中时返回，且 `content` 返回空串而非缺失。语义：**空基线 = 全文皆新增**，这既是 git 语义（untracked = 待新增），也让新文件在对比模式下呈现全篇插入高亮、胶囊显示 `+N −0`，数据真实可用。非仓库/`none`/`binary`/`too-large`/冲突态（沿用 stage≠0 保护）则胶囊整体隐藏、对比模式按降级处理（第 6 章矩阵）。
- IPC 通道沿用 `workbench:git-baseline`，payload 增加 `ref` 字段，preload 签名同步更新。

### 4.2 单文件提交（main 进程）

现有 `gitService.commit` 是**全量**提交（`git add -A -- .` + `git commit -- .`），会把工作区所有改动一并打包——这在写作场景是事故级语义：用户只想提交正在写的这篇文档，绝不愿意顺手提交其他半成品文件。

新增 `commitFile(workspaceRoot, relativePath, message)`：

```
git add -- <repoPath>            # 先入索引：未跟踪新文件必须经此步才能被 commit 捕获
git commit -m <message> -- <repoPath>   # pathspec 限定只提交该文件
```

关键事实（已验证）：

- `git commit -- <pathspec>` 只提交指定路径，**不拖入 index 中其他已暂存的文件**；未跟踪文件单独用 `commit -- path` 无法捕获，因此 `add` 必须先执行。两步合并进既有 `serializeWrite` 串行写队列。
- 大文件保护、提交前检查等既有 `commit` 函数的防御逻辑（如 `allowLargeFiles` 闸门）按同尺度移植；提交范围只有单文件，体量风险天然更低。
- hook/签名失败等错误原样透传，渲染层浮层内联展示。

IPC 新增 `workbench:git-commit-file`，preload 增加 `gitCommitFile`，类型契约同步 `src/preload/index.d.ts`（`env.d.ts` 从 preload 类型派生，不重复维护）。

### 4.3 编辑器模式扩展（store 与工具栏）

- `EditorMode` 从 `'wysiwyg' | 'source'` 扩展为 `'wysiwyg' | 'source' | 'diff'`（`src/renderer/src/store/workbenchStore.ts`）。持久化 key `workbench_editorMode` 与按 tab 记忆的既有机制（恢复逻辑在 L527/L556/L587 一带）自然兼容新枚举值，需把恢复分支的枚举判断同步扩展。
- 分段控件两处（`WorkbenchToolbar.tsx` 预览分支、`WorkbenchSourceToolbar.tsx` 源码分支）增加第三段「版本对比」。markdown 文件恒可用；不可用场景（非仓库、二进制等）不做前置禁用——点进去后按第 6 章降级呈现，避免分段控件状态随 Git 状态异步跳动。
- `WorkbenchEditor.tsx` 的模式分支：`diff` 与 `wysiwyg` **共享同一个 Lexical 编辑器实例**，差异仅在于是否挂载投影插件。这是关键架构决策——对比模式不是第二个编辑器，而是预览编辑器的一层投影，用户在两种模式间切换时文档状态、撤销栈、光标位置全部连续。
- 从 diff 切到 source 再切回、或直接关闭 tab 时，投影随插件卸载自然清除；幽灵节点永不进入序列化（见 4.5），不存在残留污染。

### 4.4 版本对比投影插件（renderer，核心模块）

新建 `src/renderer/src/components/workbench/WorkbenchVersionDiffPlugin.tsx`。数据流：

```
HEAD 基线 B（useHeadDiff 缓存）
   × 编辑器当前纯文本 D（逐块提取）
   → 行级 diff（diffCore Myers，大文件走 worker——复用 gitDiff 既有分流）
   → 按块对齐（scanMarkdownSourceBlocks + alignWithPatienceAnchors 管道）
   → modified 块内词级 diff（diffWords，槽位对齐 + mergePairs + shift 后处理）
   → 投影指令集（每块一份：插入标记区间 / 行内幽灵片段 / 块间幽灵块）
   → 按块外科式应用到 Lexical 文档树（editor.update，diff-projection tag）
```

**投影的三类载体**：

1. **插入高亮**：行内新增词/新增块。复用 `@lexical/mark` 的 `MarkNode` 包裹（与标注系统同族，但独立 mark id 命名空间 `vdiff-*`）。选择 MarkNode 而非 overlay 的原因：行内流式定位必须进文档树，DOM overlay 无法跟随软换行与编辑重排——gutter 的 overlay 方案只适用于块级边条，此结论 gutter 设计已验证。选择 MarkNode 而非 highlight format 的原因：序列化防线已就位——`markdownSourceMap.ts` 的 `exportSingleTopLevelNode` 对 MarkNode 做**局部剥离**导出（既有事实），插入高亮写盘安全零新增成本。
2. **行内删除幽灵片段**：自定义 `DecoratorNode`（`GhostTextNode`），`isInline: true`，`isIsolated` 语义、`decorate()` 渲染删除样式文本。Lexical 对 decorator 节点天然不可编辑（不进光标、不接受输入），复制行为通过 `exportDOM`/`exportJSON` 输出纯文本实现。
3. **块级删除幽灵**：同为 decorator 节点（块级变体），插入到删除发生的块间位置；整块淡红背景，可选中复制。

**原子岛的交互保障**：

- 不可编辑性：decorator 节点在 Lexical 中光标不可进入、输入不落入，天然满足。
- 删除键免疫：选中幽灵按 Backspace/Delete 时 Lexical 默认会删除节点。处理策略双保险：拦截删除按键中目标为幽灵节点的情况直接 swallow；即便漏网，幽灵是派生状态，下一轮投影重算即从基线重建——**健壮性来自重建而非防御**。
- 复制-粘贴即复活：`exportDOM` 输出幽灵纯文本，粘贴进正文成为真实内容，diff 重算后幽灵消失。无需任何专门 UI。

**按块外科式更新与光标保持**：

- 为每个顶层块计算投影签名（块文本哈希 + 该块 diff 结果哈希），editor.update 内按块对比签名，未变化的块完全跳过节点操作。
- 打字只弄脏光标所在块，其余块零触碰，光标天然保持；光标所在块的重投影发生在 700ms 停顿之后，用户已停笔，无感知冲突。
- 禁止整树重渲染：原型阶段已实测 innerHTML 式重建会摧毁 undo 栈与光标，正文实现没有这条路的任何存在空间。

**与 gutter 管道的复用**：块对齐复用 `scanMarkdownSourceBlocks` + `alignWithPatienceAnchors` + patience 锚点 LIS 与近似映射。注意已知事实（Agent diff 评审确认）：`mapApproximateSegment` 目前是 `WorkbenchGitGutterPlugin.tsx` 的本地函数，需先提取为共享模块（建议 `blockAlign.ts`），gutter 与 diff 投影共同消费，gutter 行为字节级回归。

### 4.5 写盘安全与撤销栈保护（登记制双闸门）

投影节点进文档树意味着写盘管道可能把它们序列化进 `.md` 文件——这是本功能**最大的风险面**。记忆层既有知识（Lexical 投影类节点防线）确认防御必须是登记制双闸门，缺一不可：

1. **导出侧**：行内幽灵 decorator 节点若在块内残留，`exportSingleTopLevelNode` 会按脏文本节点导出其 `getTextContent()` 造成污染。防线：`GhostTextNode` 的 `getTextContent()` 返回空串只是兜底，正式防线是在单块导出处按节点类型显式排除（参照 `$isPendingInsertNode` 全仓约 10 处排除先例，实施时 grep 同规模核对所有遍历点）；块级幽灵在增量拼装顶层遍历与 `collectDirtyTopLevelBlocks` 标脏两处排除。插入高亮 MarkNode 已被局部剥离覆盖，无需新增。
2. **sync 监听侧**：`MarkdownSyncPlugin` 的 sync listener 走**显式 tag 跳过名单**（现有 `sync-external`/`annotation-sync`/`code-exit`/`table-resize`/`pending-insert-preview`），投影更新统一打 `'diff-projection'` tag 并加入跳过名单。漏掉的后果是文件 churn 死循环：投影更新 → 250ms 写盘 → 600ms 重投影 → 再写盘。
3. **撤销栈**：所有投影 editor.update 同时打 `HISTORIC_TAG` + `SKIP_SELECTION_FOCUS_TAG` + `discrete: true`（沿用 `WorkbenchAnnotationPlugin` 既有模式），用户 Ctrl+Z 永远只撤销自己的编辑，不会撤销出"幽灵消失"这种无意义状态。
4. **源码模式出口**：`$convertToMarkdownString` 导出路径同样依赖 transformer 行为——幽灵节点注册输出空串的 transformer 作为第三道兜底，保证即便前两道全部失效，污染也不会以可阅读形式落盘。

实施验收必须包含一条反向测试：在对比模式下编辑后检查磁盘文件字节，确认不含任何幽灵文本与投影标记残留。

### 4.6 词级 diff 引擎（renderer 共享层）

新建 `src/renderer/src/utils/diffWords.ts`（与 Agent diff 共享，见第 5 章）：

- **token 化**：CJK 逐字、拉丁字母/数字连续成词、空白连续、标点独立。jsdiff 按空格分词对中文整段失效，这是自研的直接理由。
- **核心算法**：复用 Myers（`diffCore.ts` 共享内核，`gitDiff.ts` 的 `myersDiff` 提取而来），输出后做两级后处理：
  1. `mergePairs`：相邻纯插入 + 纯删除合并为替换对，恢复"旧词划线紧跟新词"的阅读顺序；
  2. `shift` 边界右移：差异段尾部与后续相等段前缀相同的 token 循环右移收敛——Myers 数学最优不代表人类阅读最优，重复字串下边界会碎片化（原型实测段内改写碎成交错碎片），shift 是业界 diff-match-patch cleanupSemantic 的同款思想。
- **熔断**：单块 token 数 > 2000 或预估编辑步 > 800 时该块放弃词级高亮、仅保留块级底色。降级只损失展示精细度，宁缺不错。
- **高亮分组**：间隔小于 3 个保留 token 的变更并入同一展示组，避免碎片化高亮打断阅读。

`useHeadDiff.ts`（新建 hook/store 切片）：HEAD 基线加载（带 `blobSha` 缓存键与 requestSeq 防竞态）、当前内容行级 diff 的 700ms 防抖调度、大文件 worker 分流（复用 `useGitLineDiff` 的 4000 行阈值通道）。行级结果同时喂给胶囊统计与投影插件，**单一事实源**。

### 4.7 提交胶囊与浮层（renderer）

新建 `src/renderer/src/components/workbench/WorkbenchCommitCapsule.tsx`：

- 挂载点：`WorkbenchEditor.tsx` 的 markdown 分支容器内（参考 `WorkbenchStatusPill` 的挂载方式），`absolute top-3 right-3 z-dropdown`，毛玻璃 pill 样式与 StatusPill 同族（`rounded-full border bg-white/85 backdrop-blur-md` 体系，对齐 `DESIGN.md` token）。
- 可见性逻辑：`gitBaselineStatus ∈ {ok, untracked}` 且 `(added + deleted) > 0` 才渲染；提交成功、无变更、非仓库/降级态整体消失。
- 点击流程：强制 flush 编辑器写盘 → 弹出浮层（预填提交信息，光标全选便于整体替换）→ 确认后 `gitCommitFile` → 成功 toast + 基线缓存失效重载（胶囊消失、投影、gutter 同步刷新）；失败在浮层内联错误。
- 浮层中提交范围说明保持静态一行，不做勾选交互（原型中的复选框仅作占位，语义上永远是"仅此文件"）。

---

## 5. 与 Agent Diff Review 的共享基础设施（统一审查对齐节）

以下模块是两个功能的共同地基。无论谁先落地，都按本契约建设；后落地的一方只做消费与小幅适配，**禁止平行实现**。统一审查时应逐条核对两边的一致性。

| 共享模块 | 契约要点 | 版本对比的用法 | Agent Diff 的用法 |
| :--- | :--- | :--- | :--- |
| `diffCore.ts` Myers 内核 | 从 `gitDiff.ts` 提取，gutter 行为字节级回归 | 行级 diff | 行级结构化 diff（保留双侧行区间） |
| `diffWords.ts` 词级引擎 | CJK 逐字 token、槽位对齐 `{o,n}`、mergePairs + shift 后处理、2000 token 熔断 | 纯展示高亮 | 纯展示高亮（两侧一致：词级都不携带操作语义） |
| `blockAlign.ts` 块对齐 | `scanMarkdownSourceBlocks` + `alignWithPatienceAnchors` + `mapApproximateSegment` 提取共享 | diff 块 → Lexical 块映射 | 同左 |
| 幽灵/装饰节点体系 | decorator 原子岛、`exportDOM` 输出纯文本、导出/拼装/标脏三处排除、空串 transformer 兜底 | 删除幽灵（不可交互，复制复活） | 删除幽灵 + hover 操作按钮载体 |
| 撤销栈保护模式 | `HISTORIC_TAG` + `SKIP_SELECTION_FOCUS_TAG` + `discrete` + sync 跳过名单登记 | `'diff-projection'` tag | `'diff-projection'` 或其子 tag，名单登记制兼容 |
| 基线/D 侧同源原则 | D 永远取编辑器当前内容而非磁盘 | HEAD vs 编辑器 | 审阅基线 vs 编辑器 |

两边不共享的部分也划清楚，避免统一审查时误合并：基线来源（Git HEAD vs 审阅记录 sidecar）、操作语义（编辑+提交 vs 接受/拒绝）、持久化（无 vs `.multideck/diff-review/`）。

---

## 6. 边缘态矩阵

| 场景 | 对比模式 | 提交胶囊 |
| :--- | :--- | :--- |
| 非 Git 仓库 | 可进入但无 diff 装饰，等同预览（不加额外提示文案，界面保持克制） | 隐藏 |
| 空仓库（unborn HEAD） | 空基线语义：全文插入高亮 | 显示 `+N −0`，可提交（首次提交正常落库） |
| 未跟踪新文件 | 同上：全文插入高亮 | 显示 `+N −0`，`add` 先行保证可提交 |
| HEAD 中无改动 | 无装饰，等同预览 | 隐藏（`+0 −0` 不出现） |
| 二进制/超大（>1 MiB）基线 | 无 diff 装饰 | 隐藏 |
| 合并冲突中间态（stage≠0） | 无 diff 装饰（沿用 gutter 保护语义） | 隐藏；即便强行提交也会被 git 拒绝并内联报错 |
| IME 组合输入中 | 暂停重算，compositionend 后入防抖 | 不受影响 |
| 编辑中途切 tab/关文件 | 投影随编辑器卸载清除，无持久状态需要清理 | 同左 |
| 外部工具改动文件（git pull 等） | 文件监听重载后基线/D 双侧重算，自然吸收 | 统计自动刷新 |
| 无变更时点提交 | 胶囊已隐藏，路径不可达 | — |

---

## 7. 实施步骤拆分

按依赖序排列，每步独立可验收：

1. **共享内核提取**：`myersDiff` 提取为 `diffCore.ts`，`gitDiff.ts` 改调用方；`mapApproximateSegment` 提取为 `blockAlign.ts`，gutter 改消费方。验收：gutter 行为字节级回归（lint + build + dev 手动抽查 gutter 色条）。
2. **HEAD 基线 IPC**：`getFileBaseline` 增加 `ref` 参数 + `'untracked'` 状态，preload/类型契约同步。验收：dev 中对已提交/新文件/unborn 三种仓库状态分别取基线，状态与内容正确。
3. **词级 diff 引擎**：`diffWords.ts` token 化 + mergePairs + shift + 熔断。验收：用原型已验证的中英文混合用例做对拍（重点：段内改写不碎片化、重复字串边界收敛）。
4. **投影插件**：`GhostTextNode`（行内/块级 decorator）+ MarkNode 插入高亮 + 按块外科更新 + 三道写盘防线 + undo 栈保护。验收：对比模式编辑连续打字 30 秒光标不跳、undo 栈只含用户编辑、磁盘文件无投影残留（字节级检查）。
5. **模式接线**：`EditorMode` 扩展 + 分段控件 + 按 tab 记忆。验收：三模式互切状态连续，重开 app 模式恢复正确。
6. **单文件提交 IPC**：`commitFile` + `workbench:git-commit-file`。验收：工作区故意留多个脏文件，提交后 `git status` 确认只有目标文件入库、其他脏文件原样。
7. **提交胶囊**：胶囊 + 浮层 + flush 前置 + toast + 基线失效重载。验收：三模式下胶囊均可用；提交后胶囊消失、gutter/对比同步清零。
8. **降级与边缘态**：按第 6 章矩阵逐项过一遍。

---

## 8. 验收标准

遵循仓库验证流程 `pnpm run lint` → `pnpm run build` → `pnpm run dev` 手动验证，关键链路用 CDP 实测（项目无自动化测试运行器）：

- **交互保真**：对照 `docs/prototypes/markdown-diff-review.html` v5 逐项比对——内联删除线样式、词级高亮顺序、原子岛可选中不可编辑、胶囊三模式常驻、浮层字段与文案。
- **编辑稳健性**：对比模式下连续编辑（含中文 IME）5 分钟无光标丢失、无幽灵错位、无重投影闪烁；Ctrl+Z/Y 行为只作用于用户编辑。
- **写盘纯净**：对比模式编辑后 `git diff` 磁盘文件，除用户编辑外零字节差异；切换三模式后写盘结果一致。
- **无文件 churn**：打开对比模式静置 10 分钟，文件 mtime 不应因投影更新被反复刷新（sync 跳过名单生效的直接证据）。
- **提交正确性**：单文件提交不影响工作区其他改动；提交信息默认格式正确且可编辑；提交后基线刷新、统计清零。
- **性能**：4000 行以上文档走 worker，主线程无长任务阻塞；词级熔断生效时降级为块级底色而非卡死。
- **回归**：gutter 色条、源码模式、预览模式、标注系统行为无变化（步骤 1 的共享内核提取是全仓风险面，重点抽查）。

---

## 9. 风险与开放问题

- **投影节点遍历点遗漏**：`$isPendingInsertNode` 式排除依赖全仓 grep 核对，漏一处即污染写盘。缓解：第 8 章"写盘纯净"反向测试是必须项而非可选；统一审查时与 Agent diff 合并核对清单。
- **HEAD 与 index 分叉的认知成本**：外部 `git add` 场景下 gutter（index）与对比模式/胶囊（HEAD）口径不同。如实接受，不引入基线切换 UI——用户已明确不要设置入口。
- **按块外科更新的签名粒度**：块签名若漏掉块间幽灵块的归属变化，会出现幽灵位置滞后。实施时需把"块间幽灵归属"纳入相邻两侧块的联合签名，此点留给实现期的单元推演验证。
- **后续扩展（不做但不断路）**：多版本历史对比、非 markdown 文件的胶囊、Agent diff 的接受/拒绝操作接入同一投影层。共享契约已为此留出空间，但一期一律不实现。
