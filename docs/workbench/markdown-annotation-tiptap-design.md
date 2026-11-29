> Created: 2026-11-29 13:30 (UTC+8)

# 批注系统 TipTap 迁移设计（ProseMirror Decoration + 事务映射）

本文是《markdown-tiptap-migration-architecture.md》第八节修正案第 3 条（批注投影裁决）的落地设计。主控已裁决：**弃用 PM mark，改走 ProseMirror Decoration（inline decoration）+ 事务映射**。本文回答三个问题：① Lexical 版批注的完整数据流中哪些环节内核相关、哪些可复用；② Decoration 方案的锚点表达、投影维护、undo 行为与交叠批注；③ 与现有对账协议（annotationStore ↔ 主进程）的兼容性。实现落地于 `src/renderer/src/components/workbench/markdown/annotations/`。

## 1. 裁决的语义后果（先于一切设计）

Lexical MarkNode 方案与 PM mark 方案都把批注信息写进文档模型；Decoration 方案把批注彻底移出文档模型——这是性质的转变，不只是实现层的平移：

| 维度 | Lexical MarkNode | PM Decoration（本方案） |
|---|---|---|
| 批注信息存放处 | 文档树节点（进 undo 快照、进序列化风险面） | 插件状态（文档模型之外，序列化天然无感） |
| 位置跟随编辑 | 文档树结构本身 | 事务映射（`DecorationSet.map` / `tr.mapping`） |
| 序列化剥离 | 需要 `stripMarkNodesForSerialization` 影子状态导出等一整类 hack | 不需要任何剥离——Decoration 根本不参与导出 |
| 交叠批注 | MarkNode 多 id 天然支持 | inline decoration 天然支持（这正是弃用 PM mark 的原因） |
| undo 恢复批注 | undo 恢复文档快照即恢复 MarkNode | undo 只恢复正文；Decoration 靠事务映射原位保持 + 幂等重投影兜底（见 §5） |

由此导出本设计的两条铁律：

1. **Decoration 是投影缓存，不是数据源**。数据源永远是对账协议中的 `quote/anchor`（文本坐标系）。任何时刻 Decoration 丢失、错位或被丢弃，都可以用文本锚点幂等重建。批注系统的正确性不依赖 Decoration 的完备性，只依赖锚点解析算法的完备性。
2. **越晚回写锚点越好，越早投影越好**。事务映射让高亮在两次解析之间（600ms 防抖窗口内）精确跟随编辑；解析循环负责把漂移后的位置回灌为文本锚点。这与 Lexical 版的职责划分相同，但边界更干净。

## 2. Lexical 版数据流逐环节梳理（内核相关/内核无关判定）

按创建、渲染、重定位、对账、undo、文档切换、评论保存前本地态八条链路逐一拆解（实证依据：`WorkbenchAnnotationPlugin.tsx` 1657 行全文精读）。

### 2.1 创建标注（`WORKBENCH_ANNOTATE_COMMAND` 处理器）

| 环节 | 内容 | 判定 |
|---|---|---|
| 读取选区 | `captureSelectionAnchor`：选区端点（TextNode/ElementNode 双形态）→ block 内偏移 → 全文坐标 | **内核相关**，需重写（PM TextSelection 端点是文档位置，单一形态，比 Lexical 更简单） |
| 全文文本模型 | `collectDocumentText`：遍历顶层块、剔除 code/image/html-table，块间 `\n` 连接 | **坐标系语义内核无关、实现内核相关**——语义必须保留（§3.2），遍历实现重写为 PM 树遍历 |
| 锚点计算 | `buildAnchorAt(text, start, end)`（压缩坐标系 exact/prefix/suffix/occurrence/offsetHint） | **内核无关**，`src/shared/utils/annotationAnchors.ts` 原样复用 |
| 落投影 | `wrapRange`：splitText + 逐 TextNode 包 MarkNode，含重叠全量预扫 | **内核相关**，替换为 Decoration 区间登记；重叠语义见 §4.3 |
| 草稿保护 | `pendingCreateRef`：评论保存前草稿只存本地 store | **内核无关**，bridge 原样移植 |
| 评论卡 | AnnotationCommentCard portal、坐标钳制、保存/取消/删除 | **内核无关**（本波次不改造 UI，只输出挂接清单） |
| 否决类型 | code/image/html-table 块内选区提示"不能标注" | **语义内核无关**，判定实现按 PM 块类型重写 |

### 2.2 渲染投影（`applyAnnotations`）

| 环节 | 内容 | 判定 |
|---|---|---|
| 解析 | `resolveProjectedAnnotations`：优先级一 MarkNode 范围 → 精确 → 模糊 + overlap 占位裁决 | **算法内核无关（除优先级一），调度内核相关**——优先级一的数据源从 MarkNode 换成 position tracker（§4.2），其余原样 |
| 全量重绘 | `unwrapAllMarks` + 逐条 `wrapRange` | **内核相关**，替换为 DecorationSet 重建；**且可增量**（§4.4，比 Lexical 更优） |
| 保真不变量校验 | 投影前后 `serializeWorkbenchMarkdown` 比对，不一致则撤销投影 | **内核相关，且整体删除**——Decoration 不进文档，不可能污染序列化，校验失去对象。这消除了 Lexical 时代最大的一整类保真风险 |
| 重投影快照比对 | `lastProjectedSnapshotRef`（state/quote/exact/occurrence 指纹）跳过无谓重建 | **内核无关**，bridge 原样移植 |
| HISTORIC_TAG 防入栈 | 投影更新附加 `HISTORIC_TAG` 避免进撤销栈 | **内核相关，整体删除**——meta-only 事务天然不进历史（prosemirror-history 只记录带 step 的事务，headless 实证见测试） |

### 2.3 重定位（`WORKBENCH_REANCHOR_COMMAND`）

| 环节 | 内容 | 判定 |
|---|---|---|
| 选区捕获 → 新 quote/anchor | 同 2.1 | 同上 |
| `reanchorDocument` IPC + `baseAnchorRevision` | 校验修订号写盘 | **内核无关**，IPC 契约零变化（§6） |
| 重新投影 | 走 2.2 | 内核相关（替换实现） |

### 2.4 对账（失焦 / 600ms 防抖 / flush）

| 环节 | 内容 | 判定 |
|---|---|---|
| `buildResolutions`：重解析 → resolutions（document）+ localResolutions（全部） | 解析逻辑同 2.2 | 同上 |
| 600ms 编辑停止后本地解析 + quote/anchor 回灌触发重投影 | 防抖调度 | **内核无关**，bridge 原样移植 |
| `persistResolutions`：先 `saveActiveFile` 再 `reconcileDocument` IPC | 时序编排 | **内核无关**，原样移植 |
| `flushDocumentAnnotations` 注册到 store、切文件/关闭/托盘守卫 | 生命周期接线 | **内核无关**，主控统一接线，本文输出挂接清单 |
| source 投影只更新本地状态不回写磁盘 | 分区语义 | **内核无关**，原样保留 |

### 2.5 undo 联动

| 环节 | 内容 | 判定 |
|---|---|---|
| undo 恢复正文 + MarkNode | 文档快照天然包含 mark | **内核相关**——Decoration 不在快照内，行为变化见 §5 论证 |
| "一次 Ctrl+Z 不同时撤销投影" | `HISTORIC_TAG` 保证 | **内核相关，删除**——meta-only 事务天然不满足，且语义更强：投影**永远**不可被撤销（它是视图态） |

### 2.6 文档切换 / 外部重载

| 环节 | 内容 | 判定 |
|---|---|---|
| `resetForDocument` + token 防串扰 | annotationStore | **内核无关**，原样复用 |
| `workbench:markdown-imported` 事件 → rAF 后重投影 | Lexical 导入完成通知 | **内核相关**——改为装配层在 `replaceDocument` 后调用 `bridge.notifyDocumentReplaced()`（§7），无需 DOM 帧等待（Decoration 无 DOM 依赖） |
| 列表加载（listDocument/listSource/onChanged 订阅） | IPC | **内核无关**，原样移植 |

### 2.7 评论保存前本地态

| 环节 | 内容 | 判定 |
|---|---|---|
| 失焦对账跳过草稿回写、flush 仍先存正文 | 竞态防护 | **内核无关**，原样移植 |
| `discardDraft`：撤销未保存草稿的 MarkNode | 投影撤回 | **内核相关**，替换为 Decoration 移除 |

### 2.8 复用清单汇总

**原样复用（零改动）**：`src/shared/utils/annotationAnchors.ts`（buildAnchorAt/resolveAnnotationAnchors/compact 坐标系/模糊匹配全套）、`src/shared/types/annotations.ts`、`annotationStore`（zustand）、对账 IPC 族、`AnnotationCommentCard`、Annotation 数据模型与状态机。

**移植重写（语义保留、实现替换）**：全文文本坐标系构建、优先级一锚点解析、投影应用/撤回、选区捕获与锚点计算调度、对账调度器。

**整体删除（Decoration 红利）**：`stripMarkNodesForSerialization` 影子导出与序列化不变量校验、`HISTORIC_TAG`/`SKIP_SELECTION_FOCUS_TAG` 投影标签体系（见 §5.3 焦点论证）、`unwrapAllMarks`/`cleanMarkNodes` 标记清理循环、MarkNode mutation 监听。

## 3. 锚点在 PM 文档坐标系的表达

### 3.1 双层坐标系

批注系统同时需要两套坐标，各自有明确的职责边界：

| 坐标系 | 用途 | 载体 |
|---|---|---|
| **压缩可见文本坐标系**（持久层） | 锚点存储、精确/模糊解析、对账载荷 | `anchor.exact/prefix/suffix/occurrence/offsetHint`（复用现有类型，零变化） |
| **PM 文档位置**（视图层） | Decoration 投影、事务映射 | `{from, to}` 整数位置对，仅存于插件状态内存 |

映射关系单向派生：可见文本坐标 → PM 位置（投影时）；PM 位置 → 可见文本坐标（回灌解析时）。两向映射都经过 §3.2 的全文文本模型，不需要 markdown 字节级映射介入。

### 3.2 全文可见文本模型（坐标系定义）

语义必须对齐 Lexical 版 `collectDocumentText`（对账载荷的兼容性依赖它）：

1. 按文档 DFS 序遍历所有**可标注块**：paragraph/heading/quote/listItem/footnoteDef/table（单元格文本）；**剔除** codeBlock/image/htmlTable/equationBlock/pendingInsert/pendingBar（Lexical 版剔除前三者；equationBlock 对齐 Lexical 公式节点的装饰语义——其 textContent 是 LaTeX 源码，本就不该被标注；pending* 是 AI 暂存投影，进文档前的临时态）。
2. 块内可见文本：文本照录；lineBreak/hardBreak 记一个 `\n`；mcLink/sup/sub 递归内部文本；footnoteRef/wikiLink/citation/comment/inlineEquation 零宽原子不贡献字符——**与 w6_api `facadeTypes.ts` 的 `VisibleTextMap` 定义逐条一致**。
3. 块间以单个 `\n` 连接（剔除块不占位、不产生额外分隔符——严格复刻 Lexical 版）。
4. 表格单元格文本直接衔接（Lexical 版 TextNode 遍历本就无单元格分隔符）。

与 Lexical 版唯一的语义差异：**嵌套 listItem 子块在 BlockNote 模型中是独立块级节点**（Lexical 嵌套列表的文本在父 li 内联收集）。嵌套块按其 DFS 位置以 `\n` 连接进全文。`occurrence/offsetHint` 是纯提示性消歧字段，坐标系微差只会引起个别锚点首次重解析时自愈式迁移（`exact/prefix/suffix` 主匹配路径不受影响），不影响对账正确性——见 §6。

### 3.3 与 w6_api markdownOffsetMap 的关系（对接点说明）

w6_api 的 `MarkdownOffsetMap` 解决的是 **markdown 字节偏移 ↔ 编辑器坐标** 的映射（查找替换 reveal、git gutter 的消费形态），坐标系是全文件字节（含 frontmatter）。批注锚点**不经过 markdown 字节坐标**——这是 Lexical 版就有的性质（锚点是编辑器可见文本坐标，不是源码字节坐标），迁移后保持不变：

- 持久层锚点 ↔ 编辑器：`annotationAnchors.ts` 的压缩坐标系算法自足；
- 编辑器内部：批注模块自建的 `PmTextModel`（§4.1）同时承载"可见文本坐标"与"PM 位置"双射。

`facadeTypes.ts` 中预留的 `PositionMapping`/`PositionHandle` 占位类型语义与本设计的 position tracker 同向。主控裁定 facade 是否吸收该能力时，批注模块的 tracker 可作为其实现参考或直接迁移——当前批注模块**不依赖** facade 实现（`markdown/api/` 在途），仅类型层面对齐。

## 4. Decoration 方案完整设计

### 4.1 模块结构（`markdown/annotations/`）

```
annotations/
  pmTextModel.ts           # PM 文档 → 全文可见文本模型（双射映射，纯函数）
  annotationDecorations.ts # PM Plugin：position tracker + DecorationSet 事务映射引擎
  anchorResolution.ts      # 优先级一/精确/模糊 三级解析（调度器，复用 shared 算法）
  annotationBridge.ts      # annotationStore ↔ PM 插件的状态桥（对账/投影/防抖/flush）
  annotations.css          # 高亮样式（对齐 PlaygroundEditorTheme__mark 视觉基线）
  *.test.ts                # headless vitest 实证
```

`pmTextModel.ts` 是唯一的 PM 结构知识集中点：输入 `doc`，输出 `{text, units, blocks}`——

```ts
interface AnnotationTextUnit {
  text: string         // 文本片段或 '\n'（lineBreak/hardBreak）
  posStart: number     // PM 文档位置（inclusive）
  posEnd: number       // exclusive；lineBreak 占 1 个位置
  unitKind: 'text' | 'newline'
}
interface AnnotationBlockInfo {
  key: string          // 对齐 facade binding key 规则（重复 id `#n` 后缀）
  kind: string         // PM 内容节点类型名
  textStart: number    // 块在全文可见文本中的起始偏移
  textLength: number
  contentPosStart: number // 块内容区 PM 位置域 [start, end]（跨块 projection 用）
  contentPosEnd: number
  annotatable: boolean
}
interface AnnotationTextModel {
  text: string                       // 全文可见文本（§3.2 定义）
  blocks: AnnotationBlockInfo[]
  // 可见文本偏移 ↔ PM 位置 双射
  pmPosAtTextOffset(offset: number): number | null
  textOffsetAtPmPos(pos: number): number | null
  // 区间 [fromPos, toPos) 内的可见文本（跨块自动补 \n 分隔符）
  visibleTextInRange(fromPos: number, toPos: number): string
}
```

`visibleTextInRange` 的跨块语义需要精确：PM 位置跨块时，区间覆盖的是若干块内容区的子段；块间分隔符 `\n` 是否计入，按「该分隔符对应的删除是否被区间覆盖」判定——工程实现取近似：**区间同时覆盖了相邻两块的内容区（前块末尾与后块起始都在区间内）即补一个 `\n`**。该近似与 Lexical 版"间隙不超过 1 即合并"的对齐语义一致，差异只在块边界紧邻编辑的极端情形，由幂等重解析兜底。

### 4.2 PM 插件：position tracker + DecorationSet 双轨状态

核心洞察：光有 `DecorationSet` 不够。prosemirror-view 实证（`InlineType.map` 源码）：

```js
map(mapping, span, offset, oldOffset) {
  let from = mapping.map(span.from + oldOffset, this.spec.inclusiveStart ? -1 : 1) - offset;
  let to = mapping.map(span.to + oldOffset, this.spec.inclusiveEnd ? 1 : -1) - offset;
  return from >= to ? null : new Decoration(from, to, this);  // 空区间装饰被丢弃
}
```

inline decoration 被完全删除后**从 DecorationSet 中消失**——插件无法区分"装饰被删（文本没了）"与"批注被移除"。因此插件状态采用双轨：

```ts
interface AnnotationTracker {
  from: number              // PM 位置，随每笔事务映射（bias +1，不含边界扩展）
  to: number                // bias -1
  empty: boolean            // from >= to（区间文字被完全删除，端点坍缩）
  alive: boolean            // 批注登记未被显式移除（区别于 empty 的语义通道）
}
interface AnnotationPluginState {
  trackers: Map<string, AnnotationTracker>   // 位置真相（含坍缩态），优先级一解析的数据源
  decorations: DecorationSet                 // 视图投影（仅非空区间），渲染唯一来源
}
```

每笔事务的状态迁移：

1. **先映射 tracker**：`from' = tr.mapping.map(from, 1)`、`to' = tr.mapping.map(to, -1)`；`empty = from' >= to'`。
   - 选择默认 bias（不含 inclusive）的理由：高亮边界处的键入**不扩展**标注（与 Lexical MarkNode 的边界行为一致——边界键入落在 mark 外）；内部键入自然扩展（映射无歧义）。
   - **tracker 永不因坍缩被删除**：空区间仍占位，直到显式移除或重解析裁决。坍缩复活靠插件的逐 step 插入检测（见 §5.1 表格的实证修正），不是纯端点映射的自动行为。
2. **再重建 DecorationSet**：不依赖 `decorationSet.map()` 的增量映射（它会丢空区间且无法表达 tracker 语义），改为每笔事务后从 trackers 全量重建——`DecorationSet.create(doc, decorations)`。成本分析见 §8.2：重建是 O(N) 数组构建（N=批注条数，常态 <100），比 map 的 diff 更便宜且语义严格正确。
3. **meta 事务**：`tr.setMeta(ANNOTATION_META_KEY, action)` 驱动登记/移除/全量重建三类动作（§4.4），不进 undo 历史。

### 4.3 交叠批注的渲染（弃用 PM mark 的直接收益）

Decoration 方案下交叠批注**天然共存**：inline decoration 是独立的区间记录，prosemirror-view 渲染时对交叠区域叠加多个 `<span>` 包裹。生命周期设计 §6.5 的 overlap 裁决（后到的批注标 `unlocated/anchorReason:'overlap'` 进未解决分组）是 **MarkNode 时代的产品折衷**（投影队列裁决将其禁用）。本方案的语义决策：

- **投影层取消 overlap 否决**：所有可定位批注都渲染，交叠区域自然叠加。
- **overlap 状态码保留但改义**：不再产生于投影裁决；仅保留在类型定义中兼容存量磁盘记录（存量 `anchorReason:'overlap'` 的记录在首次重解析时按真实定位结果自愈）。
- **创建时不再因重叠拒绝**：用户可以对同一段文字叠加多条批注（这正是主控裁决引用的"功能回退"的逆向恢复）。
- 视觉：交叠片段附加 `data-overlap="true"`（对齐 Lexical `markOverlap` 的 dotted 下划线基线）。实现方式：构建 DecorationSet 时检测区间交叠，给交叠 decoration 的 attrs 附加该属性。

样式（`annotations.css`）复刻 `PlaygroundEditorTheme__mark`/`__markOverlap` 视觉基线：`rgba(252,211,77,0.15)` 底色 + 琥珀色虚线下划线 + 暗色变体；DOM 形态为 `<span data-annotation-id="...">`，跨块自动分段渲染（PM 渲染机制保证）。

### 4.4 投影应用的三类动作与幂等性

bridge 通过 meta 事务驱动插件，动作集：

| 动作 | 载荷 | 语义 |
|---|---|---|
| `upsert` | `{id, fromPos, toPos}` | 登记/更新一条 tracker + decoration；已存在且位置相同为 no-op |
| `remove` | `{id}` | 移除 tracker + decoration（删除批注/撤回草稿/未定位） |
| `reset` | `{entries: [{id, fromPos, toPos}]}` | 全量对账：不在 entries 中的 id 移除，其余 upsert——**文档重载后唯一入口** |

**幂等性**：同一 action 重复应用结果相同；`upsert` 位置相同不产生事务（bridge 侧先比对）。重投影是幂等重建而非增量 patch——这消除了 Lexical 版 `cleanMarkNodes` 一类"清理半截状态"的维护循环（重复 id、零 id、跨文档粘贴残留等一整类问题在 Decoration 方案中不存在：副本永不携带投影，因为投影不在文档里）。

**增量优化**：`applyAnnotations` 全量重投影时，bridge 逐条比对解析结果与当前 tracker 位置；位置一致的条目不发 `upsert`，让既有 tracker 继续随事务自然映射——保留跨编辑的映射连续性。这与 Lexical 版快照跳过重绘的意图相同，但粒度从"整体跳过"细化到"逐条跳过"。

### 4.5 锚点解析三级流水线（对照生命周期设计第 6 章）

```
对每条批注（document 优先，source 随后）：
  ① 优先级一：tracker 当前范围（替代 MarkNode 当前范围）
     - tracker 存在 && alive && !empty：
       - 提取 tracker 区间可见文本（visibleTextInRange）
       - 压缩后与 quote 精确一致 → anchored（完整副本语义）
       - 漂移（压缩后不一致）→ 触发文本连续性校验：
         以 quote 的 3-gram 集合对 tracker 内容计算 retention（复用 annotationAnchors 的 trigrams 思路）；
         retention >= 0.5 → anchored（原位容差，对照设计文档 §6.2 "只剩一个连续区间但文本已漂移"）
         retention < 0.5 → 判不可信，落入 ②（防止 undo 部分恢复等场景把退化区间误当锚点——
                          这是对 Lexical 版"无脑原位容差"的收紧，见 §5.1 论证）
     - tracker 坍缩（empty）→ 落入 ②（不做"原位置复活"假设）
  ② 优先级二：压缩坐标系精确匹配（resolveAnnotationAnchors，原样复用）
     - 唯一最优 → anchored；多候选分差不足 → ambiguous
  ③ 优先级三：有限模糊匹配（document 且 allowFuzzy，原样复用）
     - 命中 → shifted；分差不足 → ambiguous；无候选 → unlocated
  ④ overlap 裁决：取消（§4.3）
```

跨块合并语义的迁移对照：Lexical 版"只隔 `\n` 分隔符的连续片段合并还原"在 Decoration 方案中**自然消解**——tracker 是从创建起就完整的连续区间（跨块也好单块也好都是一个 `{from,to}`），不存在"分离片段"形态。分离副本（复制粘贴产生）在 Decoration 方案中**不可能出现**（副本不携带投影）。设计文档 §6.2 的片段合并/副本剥离逻辑整体退役，这是 Decoration 方案的第二处红利。

### 4.6 创建/重定位的选区捕获

PM TextSelection 端点是单一文档位置形态（无 Lexical 的 TextNode/ElementNode 双形态问题）：

1. `state.selection` 取 `{anchor, head}`（非 TextSelection 或坍缩则拒绝）；
2. `textOffsetAtPmPos` 双射到可见文本坐标 → `buildAnchorAt`（复用）；
3. 选区覆盖到剔除块（codeBlock/image/htmlTable/equationBlock/pending*）→ 拒绝并提示（对齐现状"代码块和图片不能标注"）；
4. 投影登记直接以选区 PM 位置为 `{fromPos, toPos}`——无需经过文本坐标往返，零误差。

## 5. undo 行为论证（Decoration 优于 Lexical 的三个层次）

### 5.1 逐场景对照

| 场景 | Lexical MarkNode | PM Decoration（本方案） |
|---|---|---|
| 高亮内编辑后 undo | undo 恢复文档快照（含 MarkNode），高亮随正文精确还原 | undo 是事务流，tracker/decoration 逆映射到原区间——**等价正确** |
| 高亮全部删除后 undo | undo 恢复快照即恢复 MarkNode（若删除本身是 undo 条目）；若 MarkNode 因 HISTORIC 未入栈则需 600ms 重解析兜底 | **step 级坍缩复活**：纯端点映射无法复活坍缩区间（bias +1/-1 在原位重插入时不对称发散，headless 实证）；插件逐 step 检查，恰在坍缩点的纯插入触发区间扩展覆盖插入内容——undo 删除的逆操作正是这种插入，高亮即时重现无需等待 600ms；坍缩点键入全新文本也会暂态扩展，由 600ms 重解析的 retention/精确校验裁决回收 |
| 高亮部分删除后 undo | 快照恢复完整 MarkNode | tracker 端点逆映射：重插入发生在区间**内部**（部分删除的插入点在原区间内部），映射无歧义地扩展回原范围——实证验证（测试用例） |
| undo 投影本身 | 靠 HISTORIC_TAG 防止（机制脆弱：漏打 tag 即入栈） | **不可能发生**：meta-only 事务无 step，prosemirror-history 根本不记录；概念上投影是视图态，不属于 undo 域 |
| 撤销删除后出现"先撤销投影再撤销正文"的额外步 | 防护依赖 tag 纪律 | 结构性不可能 |

关键机制实证（headless 测试背书）：prosemirror-history 的 undo 重放的是 inverted step 序列，每笔逆操作照常走 `tr.mapping`——对 position tracker 而言，undo 与正向编辑**没有任何区别**，这正是"位置随编辑映射"机制（collab 同款）的结构性优势。Lexical 版依赖"快照里恰好包含 mark"这一间接事实，且有 HISTORIC_TAG 打漏即失效的维护面；Decoration 版不依赖任何纪律性防护。

### 5.2 边界键入语义

tracker 采用默认映射 bias（inclusive 关闭）：紧贴高亮左/右边界键入**不扩展**标注；高亮内部键入自然扩展。对照 Lexical MarkNode：边界键入落在 mark 外（`splitText` 后新文本不在 mark 内）——两版行为一致。设计文档 §6.2 的"原位容差"保证扩展/漂移后的区间仍被采信（retention 校验收紧见 §4.5①）。

### 5.3 焦点语义

`SKIP_SELECTION_FOCUS_TAG` 体系整体退役：PM 事务映射不触碰选区（meta-only 事务不显式设置 selection 时选区自行映射，不触发 DOM focus）；批注后台更新无任何焦点副作用。Lexical 版"失焦对账把评论输入框焦点抢回正文"的一整类问题在 Decoration 方案中不存在。

## 6. 对账协议兼容性结论

**结论：零变化。** 逐字段核验：

| 载荷字段 | 语义来源 | 兼容性 |
|---|---|---|
| `id` / `state` / `reason` / `baseAnchorRevision` | 与坐标系无关 | 完全不变 |
| `quote` | 可见文本切片 | 文本坐标系定义对齐（§3.2），不变 |
| `anchor.exact/prefix/suffix` | 压缩可见文本坐标系 | 坐标系定义对齐，不变 |
| `anchor.occurrence/offsetHint` | 压缩坐标系内的序号/偏移提示 | **坐标系微差**（嵌套列表拆分、剔除集合微调）只影响提示性消歧精度：这两项本来就是 tie-breaker，主匹配路径是 exact+prefix+suffix 文本内容；存量锚点首次重解析若命中，会以新坐标系回灌自愈，不破坏任何数据 |

主进程侧实证：`annotationService.ts` 对 anchor 的处理是纯透传（字段拷贝 + 长度截断），不消费坐标语义；`reconcileDocumentAnnotations` 的修订号/no-op/原子写逻辑与坐标系无关。**IPC 契约、`DocumentResolution` 类型、主进程服务、磁盘 JSON 格式全部零改动**——批注迁移不触碰 main/preload 任何文件。

对账时序（失焦/600ms/flush/切文件）的调度语义也全部内核无关，bridge 原样移植：600ms 防抖由编辑事件驱动，flush 注册进 `workbenchStore.documentAnnotationFlusher`（接线属主控，本模块输出精确挂接清单）。

## 7. 文档外部重载与全量重建路径

外部重载（git checkout、外部编辑器写入后 `replaceDocument` 重载、源码模式切回）的处置：

1. **检测**：bridge 不猜测——由装配层在调用 `replaceDocument`（或等价事务）后显式调用 `bridge.notifyDocumentReplaced()`。这是与 Lexical 版 `workbench:markdown-imported` 事件对应的接线点，但无需 rAF 等待（Decoration 无 DOM 提交时序问题）。
2. **重建**：`reset` 动作清空全部 tracker/decoration，随后走标准加载管线——文本锚点重解析（精确匹配优先）→ 逐条 `upsert`。
3. **map-through 的徒劳性**：即使不做显式通知，全文档替换事务也会把所有 tracker 映射到杂乱位置；但 600ms 幂等重解析同样会自愈。显式通知的价值是**即时性**（不等待防抖）与**确定性**（不依赖映射残骸）。两条路径并存，显式通知优先。
4. 源码模式 ↔ 富文本模式切换：富文本编辑器重建时 bridge 重新初始化（文档切换 token 机制复用）；源码模式期间批注投影不存在（与现状一致：Lexical 版 editorMode !== 'wysiwyg' 时同样不投影）。

## 8. 风险与边界

### 8.1 风险登记表

| 风险 | 等级 | 处置 |
|---|---|---|
| tracker 映射在极端事务组合下漂移失真 | 低 | 幂等重解析 600ms 兜底；tracker 本就是缓存 |
| 跨块 `visibleTextInRange` 的 `\n` 补位近似误差 | 低 | 只影响"漂移校验"的 retention 计算，不影响定位（定位走压缩坐标系，压缩后 `\n` 本就剔除） |
| 嵌套列表坐标系微差导致存量 occurrence 消歧失效 | 低 | tie-breaker 失效最坏结果是 ambiguous 进未解决分组，用户可重新定位；不丢数据 |
| 高频编辑下每事务全量重建 DecorationSet 成本 | 低 | §8.2 分析 |
| meta 事务触发 BN onChange 引起 fidelity diff 空转 | 中 | meta-only 事务 doc 引用不变，浅比较可秒退；实证观察后若确有噪声，w6/主控侧按 doc 引用相等过滤（挂接清单注明） |
| headless 环境无渲染（Decoration 只进 state 不进 DOM） | 无 | 生产环境编辑器 mount 后 state.plugins 含本插件，someProp('decorations') 收集机制实证存在（prosemirror-view `someProp` 遍历 `state.plugins`）；CDP 实机验收渲染层 |
| source 标注投影重叠 document | 无 | §4.3：交叠共存，不再有否决 |
| 模糊匹配种子退化（短引文+尾部编辑） | 已知边界 | shared 算法实证：引文 ≤24 字符时所有种子重叠退化为引文本身；尾部被编辑后无种子可命中，模糊必然失败落入 unlocated。属生命周期设计阶段 B 算法自身的既有边界（Lexical 版同款，非迁移引入），记录备主控知悉；≥25 字符引文头种子独立，不受尾部编辑影响（headless 实证 shifted 正常命中） |

### 8.2 大文档性能分析

成本中心有两处：

1. **每笔事务的 tracker 映射**：`tr.mapping.map` 是 O(steps) 位置映射，单次编辑 steps 通常为 1-3；N 条 tracker 的成本是 O(N×steps)，N=100 时约数百次整数运算——可忽略。
2. **每笔事务的 DecorationSet 重建**：`Decoration.create` O(N) + `DecorationSet.create` O(N log N)（建树）；N=100 约微秒级。与 prosemirror-view 自带的 `decorationSet.map`（内部同样是 O(N×steps) 逐条映射 + 重建）同阶甚至更省（跳过 diff 逻辑）。
3. **可见文本模型重建**：`PmTextModel` 构建是 O(doc) 全遍历——**不能每笔事务都做**。缓存策略：按 `doc` 引用缓存（PM 文档不可变，引用相等即内容相等，与 w6_api facade 的 walkCache 同手法），解析时（600ms 防抖后）才重建，编辑期零成本。
4. **模糊匹配**：只在精确失败后触发，600ms 防抖后单批执行，与 Lexical 版相同。

对照 Lexical 版的成本面：`unwrapAllMarks`+全量重绘是 O(doc) 节点树手术且触发 DOM 重排；Decoration 重建是纯数据操作，渲染 diff 由 prosemirror-view 按区间局部更新——**大文档下的投影成本严格低于 Lexical 版**。

### 8.3 明确不做（本波次边界）

- MarginNotes 旁注栏 UI 改造（卡片定位改由 `document.querySelectorAll('[data-annotation-id]')` 测量，属后续波次）；
- AnnotationsPanel、footnote 导出模态（导出侧消费的是 markdown 导出口径，Decoration 方案下批注天然不在导出面，无需任何剥离逻辑——这是后续波次的红利，不在本波次验证范围）；
- 与 MarkdownEditor 的挂载接线（主控统一做，§9 输出挂接清单）；
- HTML 预览标注链路（WorkbenchHtmlAnnotationPreview 独立于编辑器内核，不受影响）。

## 9. 挂接清单（移交主控）

装配侧需要的最小接线（全部在 `MarkdownEditor.tsx` / 外壳层，主控统一实施）：

1. **插件注册**：`_tiptapOptions.extensions` 或等价通道注入 `createAnnotationPmPlugin()` 产出的 ProseMirror Plugin（tiptap `Extension.create({ addProseMirrorPlugins() })` 包装）。
2. **样式加载**：`markdown/annotations/annotations.css` 随编辑器样式入口引入。
3. **bridge 挂载**：编辑器创建后实例化 `createAnnotationBridge({ editor, ... })`，随编辑器销毁调用 `bridge.dispose()`；多 pane 场景按 pane 各挂一份（annotationStore 为全局单例，bridge 内部按 activeFilePath 对齐——与 Lexical 版单编辑器假设一致，多 pane 并发编辑的批注归属由主控另行裁决）。
4. **文档重载通知**：`replaceDocument`/外部重载后调用 `bridge.notifyDocumentReplaced()`。
5. **flush 接线**：bridge 内部自行注册 `workbenchStore.documentAnnotationFlusher`（与 Lexical 版相同的 store 契约，外壳零改动）。
6. **创建/重定位入口**：浮动工具栏"标注"按钮与未解决卡片"重新定位"按钮改为调用 `bridge.createAnnotationFromSelection()` / `bridge.reanchorFromSelection(id)`（替代 `WORKBENCH_ANNOTATE_COMMAND`/`WORKBENCH_REANCHOR_COMMAND` dispatch）。
7. **评论卡/旁注栏联动**：bridge 以 intent 回调（`create-intent`/`open-annotation`/`blank-click`/`hint`）外发 UI 事件——React 装配层订阅后渲染 AnnotationCommentCard 并回联 `bridge.saveComment(id, comment, mode)` / `bridge.deleteAnnotation(id)` / `bridge.discardDraft(id)`；点击高亮命中由 bridge 内部在编辑器根 DOM 上委托（`closest('[data-annotation-id]')`），外壳无感。既有 `workbench:annotation-open` 自定义事件由装配层桥接为 open-annotation 等效处理。
8. **折叠联动**：Lexical 版经 `WORKBENCH_REVEAL_NODE_COMMAND` 展开折叠标题；迁移后 reveal 语义为 `bridge.revealAnnotation(id)`（内部查 DOM 滚动 + 经门面/facade 的 reveal 通道，折叠展开属 w7 折叠插件的对接面）。

## 9.5 消费方挂接清单（w8 第二波增补，2026-11-29 终稿）

`markdown/consumers/` 四件均为「editor + facade」双参形态（editor 仅用于 DOM 贴边，
收敛在 `domResolver.ts` 一处；数据全部走门面）。装配侧（w9_shell）接线：

1. **MinimalToc**：`<MinimalToc editor facade scrollContainerRef foldAdapter? />`——
   替换原 `<WorkbenchMinimalToc>` 挂载点。`scrollContainerRef` 沿用原有滚动容器引用。
   `foldAdapter`（接口 `TocFoldAdapter`：getSnapshot/foldAll/unfoldAll/revealBlock/subscribe）
   由 w7 折叠插件实现后注入；**未注入时折叠徽标/全折全展控制/点击自动展开整体不出现**，
   纯大纲功能完整。
2. **GitGutter**：`<GitGutter stageRef editor facade isHiddenElement? foldChangeEventName? />`——
   替换原 `<WorkbenchGitGutterPlugin>` 挂载点，`stageRef` 沿用正文舞台容器引用。
   折叠适配两参缺省沿用 `data-wb-folded-hidden` 属性与 `workbench:heading-fold-changed`
   事件名口径，w7 折叠插件可直接沿用该 DOM 契约或显式覆盖。
   依赖 store：`activeFilePath/activeFileContent/gitBaselineContent/gitBaselineStatus/gitBaselinePath`
   （与原版相同，外壳零改动）；`getBlockMarkdownSpans` 依赖门面以
   `getMarkdownSource: () => store.activeFileContent` 装配（w6 既定）。
3. **SelectionMenuBridge**：`<SelectionMenuBridge editor facade />`——替换原
   `<WorkbenchSelectionMenuPlugin>` 挂载点（编辑器树内任意位置，纯副作用+菜单 portal）。
   依赖 store hooks（askAi/openRightPane/setPendingMindmapSelection）与
   workbenchPaneContext（useFilePaneId/useWorkbenchPaneStoreApi），与原版相同，外壳零改动。
4. **footnoteState**：非组件，纯函数入口 `collectFootnoteState(editor)` /
   `collectFootnoteStateFromDocument(json)`。原 `workbenchFootnotes.ts` 消费方
   （工具栏脚注插入、footnote 导出模态属后续波次）改从这里 import；
   常量与纯函数（FOOTNOTE_*_RE/computeNextFootnoteId/isValidFootnoteId）全部 re-export。
5. **domResolver**：`createBlockElementResolver(editor, facade)` 为消费方内部件，
   装配层无需直接调用；若其他消费方需要 key→DOM 解析可复用。

折叠适配总缺口（影响 1/2 两条）：w7 折叠插件落地前，大纲折叠控制与 gutter 折叠隐藏
均为「适配点就位、联动缺省关闭/沿用 DOM 属性口径」状态——不阻塞挂载，功能随 w7 注入自动激活。

## 10. 测试矩阵（headless vitest 实证范围）

| 用例 | 断言 |
|---|---|
| 创建锚点 → 区间前/中/后插入文本 | tracker/decoration 位置精确映射（前插后移、中插扩展、后插不动） |
| 高亮内删除部分文本 | 区间收缩且不丢 |
| 高亮全部删除 | tracker 坍缩 empty、decoration 消失、tracker 仍占位 |
| 全删后 undo | tracker 原位复活、decoration 重现 |
| 部分删除后 undo | 区间扩展回原范围 |
| 交叠批注共存 | 两条 decoration 独立存在、overlap attrs 标记正确 |
| meta-only 事务不进 undo 历史 | undoDepth 不变、undo 后正文回滚而 decoration 跟随 |
| 文档重载（replaceDocument 模拟） | reset 后全量重建、旧 id 清理 |
| 优先级一漂移校验 | 高亮内小编辑 → anchored 原位容差；大段替换 → 落入精确匹配 |
| 精确/模糊解析回归 | 复用 shared 算法在 PM 文本模型上的端到端正确性 |
