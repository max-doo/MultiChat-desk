# workbench Excel 编辑 v3（数字格式与字体样式 + 撤销/重做）实施文档

> Created: 2026-12-01 00:58 (Asia/Shanghai)

本文档是 `.xlsx` 编辑 v3 的实施依据，承接 v1（`workbench-xlsx-editing-impl.md`）与 v2（`workbench-xlsx-editing-v2-impl.md`）的既定架构：类型化单元格层、epoch 烘焙模型、保存验证链、编辑工具栏全部复用。范围为用户批准的 T3（数字格式 + 基础字体样式）与 T4（撤销/重做）。**不引入任何新 npm 依赖**。

本版为设计评审（B1/B2 阻断级反馈）后的修订版，相对初稿的两处核心变更：

1. T3 弃用"样式即烘焙"，改为**挂起样式叠加（pendingStyleEdits）**——评审实测烘焙成本是文件规模的函数（572KB 文件 ~160ms、2.7MB ~560ms），且 requestChain 严格串行会让样式烘焙阻塞值编辑打字；同时"显示链分叉"论证只对 numFmt 成立，字体类样式不参与显示串格式化；
2. T4 明确**撤销/重做无条件置脏**（Excel 语义），修复"撤销穿越保存点后回退状态无法落盘、离开守卫静默丢失"的语义矛盾。

## 1. v3 范围

**T3 数字格式 + 基础字体样式**（编辑工具栏，作用于整个选区矩形）：

- 数字格式预设下拉：常规（General）/ 整数 `0` / 两位小数 `0.00` / 千分位 `#,##0` / 百分比 `0.00%` / 日期 `yyyy-mm-dd` / 文本 `@`；
- 粗体 / 斜体 / 下划线切换按钮；
- 字号预设下拉：9 / 10 / 11 / 12 / 14 / 16 / 18 磅；
- 字体颜色与填充颜色：12 色紧凑色板 + 清除色板项；
- `@` 文本格式具有输入推断语义：格式为 `@` 的单元格后续输入一律按文本录入（禁用数字/日期/布尔推断），与 Excel 行为一致。

**T4 撤销/重做**：

- Ctrl+Z / Ctrl+Y（及 Ctrl+Shift+Z）快捷键与工具栏按钮；
- 覆盖全部 mutation：单格/批量值编辑、清空、粘贴、样式编辑、结构烘焙；
- 线性历史（新 mutation 清空 redo 栈），上限 30 步 + 64MB 字节预算。

**明确不做**（本轮）：货币/会计格式、自定义格式串输入、边框、对齐与缩进、换行/旋转、清除格式一键操作、剪切、公式编辑、sheet 管理、排序筛选、隐藏行列、行列高宽 auto-fit、合并后格式传播。与基线样式等价的净额对冲**不做**（显式设置与基线同值的样式仍计为编辑并写入派生 xf，代价可忽略，比较逻辑的复杂度和不可靠性不值）。

## 2. T3 核心决策：挂起样式叠加（pendingStyleEdits）

### 2.1 被排除的替代方案

**样式即烘焙**（初稿方案，评审 B2 否决）：每次样式操作装配 zip + 重解析。实测成本是文件规模的函数而非选区规模的函数：16.8KB 语料 ~10ms，208KB ~63-82ms，572KB ~150-160ms，2.7MB ~565ms。真实用户文件普遍数百 KB 到数 MB，单次点击即触及百毫秒级延迟；更关键的是 requestChain 严格串行化全部消息，烘焙进行中值编辑打字也被阻塞，连续两次粗体点击在 MB 级文件上意味着秒级交互冻结。v2 接受此成本是因结构操作低频，样式点击是高频操作，成本前提不成立。

**混合模型**（numFmt 烘焙 + 字体类挂起）：消除字体点击延迟但保留 numFmt 烘焙成本，且引入两套通道语义，被全量挂起方案严格占优。

### 2.2 决策：全量挂起叠加，键空间与 pendingEdits 相同

`pendingStyleEdits` 以 `${sheetIndex}:${r}:${c}` 绝对坐标为键，值为**字段级样式增量**（`{ bold?, italic?, underline?, fontSize?, fontColor?, fillColor?, numberFormat? }`，颜色字段允许 null 表"清除"）。语义要点：

- **无坐标变换需求**——这是本方案成立的关键：结构操作的 epoch 烘焙 Pass A 本来就以操作前坐标装配挂起编辑，样式叠加与值编辑在同一键空间、同一时刻一并装配，天然继承 epoch 烘焙的坐标正确性，挂起样式永远不需要变换；
- **同格多次样式操作字段级 merge**：后写字段覆盖前写同名字段，不同字段并存（先设粗体再设红色 = 粗体+红色）；写值显式收集（null 清除色与非 null 都是终态意图）；
- **作用范围**：选区矩形内全部单元格逐格记账，含空白格/锁定格/公式格/合并覆盖格（样式与值写入的锁定语义不同——值写入被拒是因为会破坏内容，样式不改变内容，Excel 同样允许对锁定格设置样式，受保护时由 formatCells 权限位统一控制）；
- **净额记账**：样式编辑即脏（计入 editCount 口径 = 值编辑数 + 样式编辑数 + 结构脏标记）。

### 2.3 numFmt 叠加与显示链（唯一需要格式化介入的点）

numFmt 改变既有值的显示串，叠加点收敛为 `parseSheet`/`typedSheet` 的既有 pending 叠加循环——v1 的 dateFmt 挂起叠加（`yyyy-mm-dd` 机制性补格式）已是完全同构的先例，本方案实质是把该先例从"dateFmt 特例"泛化为"任意 numFmt 叠加"：

- 单元格的**有效 numFmt** = `overlay.numberFormat ?? (pendingEdit.dateFmt ? 机制性日期格式 : 基线 cell.z)`，单点求值函数（`effectiveNumberFormat`）供全链路调用；
- `parseSheet` 叠加：渲染范围内每格，若该格有 overlay.numberFormat 或 pending 值编辑，按有效 numFmt 重格式化（值取 pending ?? 基线 v；非数值类型按 formatEditedDisplay 既有语义透传）；
- `typedSheet` 叠加：复制通道读原始值不受影响（numFmt 不改值）；**meta.date 按有效 numFmt 重算**——顺手修复遗留 R1（同 epoch 内日期格式被覆盖后 meta.date 残留）：date 判定从"只置位不清除"改为"有效 numFmt 是日期格式则 true，否则无该字段"；
- 单格编辑即时显示串（applyEdit 响应 display）同样走有效 numFmt。

### 2.4 `@` 文本格式的输入推断语义

`recordValueEdit` 的类型推断入口检查目标格有效 numFmt：为 `@`（纯文本格式）时跳过数字/日期/布尔推断，输入原文按字符串录入。Excel 原生行为一致（文本格式格输入 `2024-01-01` 得到的是字符串而非序列值）。

### 2.5 装配与保存

保存与结构烘焙 Pass A 共用同一条装配路径，**按键合并**值与样式：

- 同一键同时有值编辑和样式编辑 → 单条 CellEdit（writeValue: true + style）；
- 仅有样式编辑的键 → 单条 CellEdit（writeValue: false + style，引擎原生支持纯样式条目，空白格生成 `<c r s/>`）；
- 值编辑的 dateFmt 与显式 overlay numberFormat 冲突时，**显式 overlay 优先**（用户后设置的格式是终态意图；同格先输入日期触发机制性 dateFmt、后又手动设 numFmt 的场景）；
- 保存验证链的抽查扩展：既有值抽查不变；叠加 numFmt 的抽查格补充校验重解析后 `cell.z` 与写入格式一致（zip 断言/touched-entries/fullCalcOnLoad 链路零改动）。

### 2.6 保护语义

样式编辑对应 `formatCells` 权限位（与 Excel 一致）：工作表受保护且未授予时工具栏样式区整体置灰，worker 侧二次校验 fail-closed。未保护表中锁定格可设样式。`structurePerms` 通道已有 `formatCells` 位，无需扩展权限探测。

## 3. T4 核心设计：线性 checkpoint 撤销/重做日志

### 3.1 为什么用 checkpoint 而非逆操作

逆操作模型要求每类 mutation 可逆：结构操作的逆是"插入同样行列并恢复全部内容、合并、行高列宽"，逆构造本身就是一次小型烘焙，错误面随操作类型数增长。checkpoint 模型把状态定义为不可变数据，恢复只是引用替换，天然全类型覆盖。

### 3.2 checkpoint 定义

```
checkpoint = (sourceBytes 不可变引用, pendingEdits 浅拷贝,
              pendingStyleEdits 浅拷贝, structuralDirty 布尔)
```

四件套缺一不可：行高列宽/合并/权限/尺寸全部是 bytes 的派生（重解析即恢复），选区复位清空（撤销后原坐标可能越界，Excel 同样重置）；`structuralDirty` 决定 editCount/守卫语义必须随快照恢复。`sourceBytes` 不可变、快照只存引用零拷贝；两个 Map 浅拷贝（条目值对象不可变）。

内存预算：30 步上限 + 64MB 字节预算（双闸门先到先弃最旧快照）。快照间共享未变 epoch 的字节引用，字节增量仅发生在烘焙时——样式/值操作零字节增量，64MB 实际只约束链式结构烘焙的极端场景；按字节优先逐出的真实效果是 MB 级文件上连续结构操作的实际可撤销步数低于 30，这是预算语义的有意取舍。

### 3.3 记账与穿越规则（含评审 B1 修订）

- **记账点**：mutation 执行前取当前状态快照，执行**成功后**压入 undo 栈并清空 redo 栈。mutation 全集 = 单格值编辑提交、批量值编辑（粘贴/清空/批量录入）、样式编辑、结构烘焙；
- **失败不记账**：mutation 被拒（权限/锁定/引擎 fail-closed）时不压栈（先快照、成功后压入的实现天然满足）；
- **净变化记账**（评审 I5）：mutation 完成后比较前后状态，内容无净变化则不记账（改了又改回原值的对冲场景），避免 undo 出现"内容无变化"的困惑步骤。比较为引用/浅层逐键对比（pendingEdits 条目数小，成本可忽略）；
- **save/rebase 不记账、可穿越**：撤销栈跨越保存点保留（Excel 语义：Ctrl+S 后仍可 Ctrl+Z）；
- **撤销/重做无条件置脏**（评审 B1，Excel 语义）：undo/redo 成功后 `structuralDirty` 无条件置 true。修复的缺陷链：编辑 → 保存 → 撤销后恢复的快照可能恰为（空 pending, structuralDirty=false），此时内存内容≠磁盘内容，若按快照原值恢复则 (a) 离开守卫不弹，撤销意图静默丢失；(b) Ctrl+S 走空编辑 noop 短路，回退状态永远无法落盘。置脏后两条路径都正确：守卫提示、保存按 dirty 路径落盘。代价是"撤销回到与磁盘一致的状态仍提示未保存"——与 Excel 一致（Excel 的干净旗只在保存/打开时清除，undo 必然置脏），作为已知偏离记录；
- **discard/冲突重载清日志**：编辑会话进入新文件语义，双栈清空；
- **恢复路径**：快照替换四件套，以恢复后字节重解析类型化基线（复用 adoptEpochBytes 的重解析半段），网格全量重取（parseSheet/typedSheet/sheetStructure 三件套），选区复位。恢复**不经权限校验**——撤销的是用户本人在本会话的操作，写入时已校验过。undo/redo 本身是跨 sheet 全局的（日志含全部 sheet 的编辑），**不跳转到受影响 sheet**（Excel 会跳转，此处作为已知偏离记录，用户在当前 sheet 看到刷新后的状态）。

### 3.4 与现有链路的协同

- editCount 口径扩展为"值编辑数 + 样式编辑数 + 结构脏标记"，撤销使状态回退计数自然变化，离开守卫/Ctrl+S/rebase 链路零改动；
- 严格顺序队列（requestChain）天然保证 undo/redo 与 mutation 不交错；
- 恢复后的显示串/复制通道/合并区全部来自重解析基线 + 双 pending 叠加，v2 叠加契约的自然延伸。

## 4. typedSheet 样式回显扩展

工具栏 toggle 状态、数字格式下拉当前值、网格行内样式都依赖"当前单元格的样式是什么"。`typedSheet` meta 新增 `style` 字段，**解析复用引擎既有设施而非自写解析链**（评审 I1/I2/I3）：

- `parseStylesheetFormats`（xlsx-style-read.ts）已解析 cellXfs 的 fillId/fontId、全部 fill（含 theme+tint 保真）与字体颜色，直接复用；
- font 的粗/斜/下划线/字号为增量补充解析（fonts 表条目内 `<b/>`/`<i/>`/`<u/>`/`<sz val>`），解析必须用引擎导出的 `resolvedStyleEntries`——styles.xml 列表条目可能被 `mc:AlternateContent` 包装（Hancom Cell 实写），朴素正则数 `<xf>` 会在 Hancom 文件上索引整体错位；
- **formatCode 不需要解析 numFmts 表**：SheetJS 已开 `cellNF:true`，`cell.z` 直接携带格式码（v1 的 isDateFormatCode 判定已在用），叠加有效 numFmt（overlay 优先）后回显；
- 颜色换算两档降级（评审 I3）：theme 色尝试用文档实际调色板换算（解析 xl/theme/theme1.xml 的 clrScheme，注意 dk1/lt1 槽位交换——引擎只有主题写入器没有读取器，读取侧按 SCHEME_SLOTS 注释的索引序实现；解析失败回退 DEFAULT_THEME_PALETTE）；tint 按引擎 `resolveStyleColor`/`applyTint` 的 HLS 算法换算，换算不出时取调色板原色（忽略 tint 微调，视觉误差小）；indexed/auto/system 色无稳定回显省略字段；字体的默认色（无 color 元素）省略时 UI 默认色渲染恰好正确；
- fillColor 取 patternType 为 solid 时的 fgColor（非 solid/无填充省略）；
- 叠加：`overlay` 中的样式字段在回显时覆盖基线解析值（与值叠加同循环），UI 不需要独立的 overlay 通道——**叠加完全发生在 worker 内，UI 只消费 typedSheet 最终 meta**。

网格渲染：`WorkbenchDataTable` 编辑模式按 `cellMeta.style` 在行内 style 反射 fontWeight/fontStyle/textDecoration/color/backgroundColor/fontSize。fontSize 超行高会被裁切——不联动改行高（auto-fit 明确不做，记入风险节）。工具栏回显：选区**左上角**（rowSpan.start/colSpan.start，与粘贴落点同一坐标约定，GridSelectionInfo 现有字段够用）的 style 驱动 toggle 激活态与下拉当前值。

## 5. 编辑表面（UI）

### 5.1 工具栏布局

对齐 markdown/word 编辑面板的工具栏语义（撤销/重做在最左），自左向右：

1. 撤销 / 重做按钮（`canUndo`/`canRedo` 驱动置灰）；
2. 数字格式下拉（预设七项；锚点格式非预设时显示格式码原文——评审 S2）；
3. 粗体 / 斜体 / 下划线 toggle 按钮（激活态用填充区分，无说明文字）；
4. 字号下拉（七个预设磅值）；
5. 字体颜色 / 填充颜色色板按钮（下拉 12 色紧凑色板，首行"清除"项）；
6. 既有结构操作区（保存/复制/粘贴/清除/合并/行列/尺寸）保持原位。

色板 12 色：黑/白/深灰/浅灰/红/橙/黄/绿/蓝/紫/棕/粉，hex 直写。下拉复用既有 `DropDown` 组件范式。

### 5.2 键盘

- Ctrl+Z 撤销、Ctrl+Y / Ctrl+Shift+Z 重做：编辑模式 grid 容器捕获；
- 样式快捷键（Ctrl+B/I/U）**不做**——与 workbench 其他表面的潜在冲突面大，本轮克制。

### 5.3 反馈

- 样式编辑/undo/redo 失败经既有瞬时 pill 通道报错；
- 样式编辑纯记账毫秒级，无 loading 态；undo 跨烘焙边界的全量重取对大表有可观成本（评审 S5），作为已知限制接受（与 v2 结构操作重取同级）。

## 6. worker 协议扩展

新增消息：

- `applyStyle { sheetIndex, range: { startRow, endRow, startColumn, endColumn }, style }`：选区矩形逐格记账（评审 I4：**矩形超 50,000 格整体拒绝**并返回用户可读原因——对齐 BATCH_MAX_EDITS 闸门语义；样式编辑不象值粘贴有逐格跳过的合理语义，整体拒绝更清晰）。响应携带 `editCount`/`canUndo`/`canRedo`；
- `undo` / `redo`：快照恢复，响应携带恢复后的 `editCount`/`canUndo`/`canRedo`；
- 全部既有 mutation 响应（applyEdit/applyBatchEdits/applyStructural）补充 `canUndo`/`canRedo` 字段，UI 统一从最近响应同步按钮态。

保护校验：applyStyle 入口检查 `formatCells` 位，拒绝返回错误不记账。

## 7. 验收标准

**T3**：

- 七档数字格式对含数字/日期/文本的选区逐一设置，网格显示串即时变化；保存后 Excel/LibreOffice 打开格式一致。刷新路径按样式类型分级（实施期修订，原"网格不重取"口径在 numFmt 场景不可行——显示串重格式化是 worker 侧逻辑，UI 重写会产生 v1 评审 I6 禁止的推断分叉）：**纯字体类**（粗斜/字号/颜色）只重取 typedSheet 增量同步 meta，网格不重挂无闪烁；**numFmt 类**走与批量写入相同的全量重取（v2 验收过的既有路径，无闪烁/选区丢失问题已在 v2 实证）；
- `@` 文本格式格输入 `2024-01-01`/`123` 按字符串落盘；
- 粗/斜/下划线 toggle 混合选区第一击统一 true（以选区左上角格状态取反）；字号/颜色/清除全链路落盘；
- 显式 overlay numFmt 覆盖机制性 dateFmt 的同格冲突场景按 2.5 终态语义；
- 受保护表（未授权 formatCells）样式区置灰且 worker 拒绝；未保护表锁定格/公式格/合并覆盖格可设样式；
- numFmt 覆盖后 meta.date 按有效格式重算（R1 修复固化：日期格式被百分比覆盖后该格输入不再按日期序列值推断）；
- 语料全量样式写入保存后 zip 断言通过：非目标 entry 零改动；
- 叠加 numFmt 的抽查校验（cell.z 重解析比对）生效。

**T4**：

- 值编辑/批量粘贴/清空/样式编辑/结构烘焙五类 mutation 各自撤销重做往返，状态与显示完全一致（含显示串、样式、合并区、行高列宽）；
- 混合链（值→样式→结构→样式→值）逐步撤销到底再重做到顶，每步与正向操作后状态逐格一致；
- 穿越保存点（评审 B1）：编辑→保存→撤销→守卫重新提示未保存、Ctrl+S 将回退状态真实落盘（非 noop）；**撤销回到与磁盘一致的状态守卫仍提示**（Excel 语义，有意偏离旧验收口径）；
- 净变化记账：输入新值又改回原值后 undo 栈不出现内容无变化的步骤；
- discard/冲突重载后 undo 置灰；新 mutation 清空 redo 栈；30 步淘汰最旧快照；
- 跨 sheet 撤销不跳转 sheet（已知偏离固化）。

**回归**：v1/v2 全部验收项（harness、CDP 驱动三套件）零回归。

## 8. 实施顺序

1. worker 先行：pendingStyleEdits + 有效 numFmt 求值 + `@` 推断 + typedSheet style 回显 + undo/redo checkpoint 日志 + applyStyle/undo/redo 协议，harness 扩展覆盖 T3/T4 核心断言；
2. UI 接线：工具栏五组控件 + 网格行内样式反射 + 快捷键 + 撤销重取链；
3. 验证链：lint → tsc 定向 → build → harness 回归 → CDP 实机；
4. 独立 worker 双验收（规格审计 + 实机验收），修复闭环。

## 9. 风险与缓解

- **theme 色换算复杂**：按 4 节两档降级链（文档调色板 → 默认调色板 → 原色无 tint → 省略字段），不阻断主流程；
- **字号放大超行高裁切**：用户可手动行高补偿，已知限制；
- **undo 跨烘焙边界的全量重取成本**：与 v2 结构操作同级，已知限制；
- **undo 内存膨胀**：30 步 + 64MB 双闸门，先满先弃；
- **大矩形样式操作**：50,000 格闸门整体拒绝，给出用户可读原因；
- **撤销后选区越界**：统一复位清空选区；
- **机制性 dateFmt 与显式 numFmt 的演进语义**：同格后写覆盖前写字段，dateFmt 在装配时让位显式 overlay——已固化为验收用例防回归。
