> Created: 2026-11-30 14:51 (Asia/Shanghai)

# workbench Excel 编辑（.xlsx）实施文档（P2）

本文档是 `.xlsx` 编辑功能在 `codex/excel-editing` worktree 的实施依据，落实 `workbench-office-editing-impl-plan.md` 第 5 节的既定路线（值编辑 + 坐标化 patch，不引入 UniverJS），并按 docx 全量移植后的真实架构修正装配位置决策。底线约束（五级保真模型）、共享基础设施（双 tab、离开守卫、原子写、备份、冲突 UI）与验收标准（总方案第 9 节）已定型，本文档不再重复论证，只规定 Excel 特有的实现内容。本文档已经独立 worker 对照上游源码逐项实证评审（2026-11-30），评审结论已吸收进正文。

## 1. 范围与可编辑操作（v1）

| 操作 | v1 状态 |
| --- | --- |
| 单元格值编辑（文本/数字/布尔/日期） | 可编辑 |
| 公式单元格 | 锁定只读（类型化提取层 `cell.f` 判定），显示缓存值 |
| 错误值单元格（`t="e"`，`#DIV/0!` 等） | 锁定只读（引擎自身将 error 当 opaque 值，编辑语义不成立） |
| 工作表保护 | 受保护 sheet 内单元格按 cellXfs locked 位判定锁定（默认锁定，仅显式 `locked="0"` 的 xf 解锁） |
| 工作簿保护（lockStructure） | L4 不开放编辑入口 |
| 合并单元格 | Excel 语义：值写在锚点，覆盖格不可编辑 |
| 加密 OOXML（CFB 容器） | 不开放编辑入口（复用 `encrypted` 探测） |
| 单元格样式编辑、增删行列/sheet、重命名 | 不做（P3 候选） |
| 图表/图片/透视表/条件格式/数据验证 | 不涉及编辑流，L1 内容级透传 |

`.xlsm`/`.xltx` 与 `.xlsx` 同链（现有预览白名单一致）。编辑上限沿用 `readOfficeBytes` 的 10 MB。

## 2. 架构形态

```
renderer
 └─ WorkbenchXlsxDocument（新，对齐 WorkbenchDocxDocument 容器职责）
     ├─ 预览/编辑双 tab、离开守卫、保存状态、冲突裁决弹窗
     ├─ xlsx-edit worker（officeXlsx.worker.ts 演进）
     │    ├─ @e965/xlsx        —— 类型化提取层（显示模型：v/t/f/z + 保护探测）
     │    └─ vendor xlsx-gateway —— patch 计划 + assembleWithJsZip + 验证链
     └─ WorkbenchDataTable 演进 —— 可编辑网格（双击/F2 编辑态，锁定格拦截）
main
 └─ officeedit:open/write/close —— 纯字节 IO + mtime 冲突检测 + 备份 + 原子写（零改动复用）
```

关键决策：**patch 装配在渲染层 web worker 内完成**，与 docx 架构一致——渲染层装配产物（最终字节）经既有 `officeedit:write` 落盘，主进程保持纯字节 IO。总方案第 2 节的"主进程 worker_threads 装配"是 Lexical 时代的旧设计；docx 全量移植后事实上形成了"引擎计算全部在渲染层、主进程只搬字节"的契约，xlsx 遵循同一事实契约而不是恢复旧设计。理由：类型化提取（显示）与 patch（保存）共享同一份 zip 内 worksheet XML 读取，拆开两处会重复解析；渲染层 worker 的 transferable 零拷贝已就位；`applyCellEditsToXlsx` 的输入输出都是可 structured-clone 的平面数据，无 docx 当年的 clone 障碍。

### 2.1 编辑指令式保存与多次保存语义

保存输入为**完整坐标化操作集合**：渲染层网格持有打开时类型化模型与当前模型，保存时对全部单元格做内容比较，产出 `(sheet, cellRef, newValue)` 三元组（含显式清空）。撤销/重做与"改了又改回"自然正确（比较终态而非操作日志）。无编辑时操作集合为空，保存链识别**输出与源字节相同**后直接跳过落盘、不动 mtime、不触发 watcher——与 docx 保存链语义一致。

**空编辑短路必须先于装配**（评审实证）：`planCellEditsToXlsx` 无条件执行 `ensureFullCalcOnLoad`，绝大多数真实文件缺 `<calcPr fullCalcOnLoad="1">`，即使 0 条编辑输出也几乎必然≠源字节，"识别字节相同后跳过"在这条路径上永不触发。正确实现：**操作集合为空时渲染层不调用装配、直接返回"无需写入"**，这是验收标准 1（打开-不编辑-保存 mtime 不变）成立的唯一路径。docx 链无此问题（saveDocx 自身有短路）。

多次保存：每次保存都以打开时原始字节为基准重新装配（`applyCellEditsToXlsx(source, edits)` 的 source 恒为打开时字节）。这与 docx"original 锚点是打开时逐字节锚点"契约同构：编辑一经发生，此后每次保存都按当前完整操作集合重建，**不存在增量累积**。

### 2.2 已知限制（v1 固有语义，验收不误判）

- **富文本单元格 run 级格式**：原单元格若为带局部格式的富文本（shared string run），编辑后 run 内格式（如局部加粗）丢失为纯文本；单元格级样式（`s=` 索引）保留。显示模型不携带 run 信息，这是 v1 的固有取舍。
- **清空单元格**：清空（删除值）时保留 `<c r s="…"/>` 外壳与样式索引（对齐 Excel"清除内容保留格式"语义），patch 链需一行分支处理 `value:null`——上游 `serializeStyledCell` 默认行为是整个 `<c>` 消失，属 L2 级偏差，实施时修正。
- **混合字符串存储合法**：编辑写入 `t="inlineStr"` 即使原文件用 sharedStrings 也符合 OOXML，Excel/WPS 正常读取，无风险。

## 3. vendor 策略

### 3.1 范围

`packages/xlsx-gateway/src`（67 文件 / 约 3.1 万行，评审实测修正）按 import 闭包整体 vendor 到 `src/main/vendor/genoffice/xlsx-gateway/`（与 docx-engine 同树，渲染层经 alias 引用；`src/main/vendor` 路径名是历史事实，docx-engine 已被渲染层同样引用）。`packages/xlsx-gateway/tests`（61 个测试文件）随附 vendor 作回归兜底，纳入 `vitest.config.vendor.ts` 同链（glob 已自动覆盖，无需配置改动）。LICENSE/NOTICE 已随 genoffice vendor 根就位，不复制第二份。UPSTREAM.md 追加 xlsx-gateway 的目录对应与裁剪记录。

裁剪原则与 docx 一致：不删文件、不改命名；死代码（本场景用不到的透视/图表/绘图编辑）保留原样，靠打包 tree-shaking 排除。

### 3.2 依赖裁决（实测闭包结论）

**生产 bundle 零新增 npm 依赖**（esbuild 实证：platform=browser 打包 `applyCellEditsToXlsx` 闭包 47 个输入模块，zod/numfmt/edit-schemas 模块均为 0 个，产物 gzip 119.3 KB）：

| 依赖 | 裁决 | 依据 |
| --- | --- | --- |
| `jszip` | 已有（docx 链同用） | 无需新增 |
| `@genoffice/zip-gate` | 已 vendor | alias 复用 |
| `zod` | **生产不引入**：`xlsx-gateway.ts` 对 edit-schemas 是 `import type`，`workbook.types.ts` 对 workbook-dsl 是 `import type`；esbuild 类型擦除后 zod 模块不进生产 bundle | 评审实证（模块求值传递性不拉入） |
| `numfmt` | **生产不引入**：`chart-visual.ts` 同样仅经 import type 触达 | 同上 |
| `fast-xml-parser` | xlsx-gateway 不依赖（那是 sheets app 的依赖） | 实测闭包 |

**dev 侧 vitest 套件**：61 个测试文件中 6 个（dsl-grid-bounds/set-range-jagged-message/sort-range/axis-tick-count/chart-visual-negative-axis/chart-visual-ref-parsing）运行时 import `workbook-dsl`（zod）或 `chart-visual`（numfmt）。两选一：新增 devDependencies `zod`+`numfmt`（保住 6 个文件的回归资产，生产 bundle 不受影响）或 vitest include 精确排除这 6 个文件。**决策：新增 devDependencies**——这两包正是后期结构编辑要评估的依赖，且裁掉测试损失回归资产（实施前按仓库规则与用户确认）。

### 3.3 node 内建模块适配（vendor 修改点，全部记录 UPSTREAM.md）

渲染层 web worker 中顶层 `node:` import 一旦存在模块求值即失败（zip-gate 头部注释实证本项目已踩过此坑）。评审实证的完整适配清单四类：

- **文件级助手死代码化**（`writeXlsxAtomically`/`mutateXlsxFile`/`syncFileBestEffort`）：上游也只有无人 import 的孤儿文件 `xlsx-package-io.ts` 引用它们；本项目主进程已有原子写/备份/watcher 抑制链。三个函数体改为 throw，node:fs/os/path import 随之移除。函数签名保留，上游 diff 一眼可辨。
- **`nodebuffer`→`uint8array` 三处**（xlsx 独有适配点，docx-engine 全树 0 处 nodebuffer）：JSZip 在浏览器 worker 中不支持 `nodebuffer` 输出类型。`assembleWithJsZip`（保存装配必经路径）、`inventoryXlsx`（sha256 保真校验必经路径）、`loadSafeZip`（条件触发）三处必须改 `uint8array` 并适配下游类型（Buffer→Uint8Array，函数签名宽化）。
- **`xlsx-sheet-clone.ts` 的 `node:crypto` randomUUID 顶层 import 移除**：浏览器 `crypto.randomUUID()` 全局可用，直接替换调用（该文件经 xlsx-gateway.ts 顶层 import 进入运行时闭包，不可回避）。
- **`sha256` 改纯 TS 同步实现**（评审建议采纳，比异步注入 diff 更小）：live 调用点实际只有 `inventoryXlsx` 一处（`assertOnlyTouchedEntriesChanged` 是 hash 值比较，`mutateXlsxFile` 已死代码化）。vendor 新增约 80 行纯 TS sha256 单文件（沿用上游 `xlsx-protection-hash.ts` 的纯 JS 先例），替换 `createHash` 函数体——diff 为 1 个 import 行 + 1 个函数体，保持同步签名零穿线，vitest 与 worker 两侧行为天然一致。

### 3.4 主进程适配（少量扩展名泛化，非零改动）

`officeEditSessionService.ts` 硬编码 `.docx` 扩展检查两处（open/write 各一）与备份文件名的 `.docx` 后缀拼接。原子写/冲突检测/备份/跳过写入逻辑本身扩展无关，需将扩展名白名单泛化到 `.xlsx/.xlsm/.xltx` 且备份后缀按原扩展名保留。

## 4. 类型化单元格提取层（v1 必需）

`officeXlsx.worker.ts` 增加第二份提取（与现有 `sheet_to_json` 显示串并行，不替换——显示串仍用于渲染，类型化模型用于编辑语义）：

- 遍历 worksheet cell 对象取 `cell.v`（原始值）/`cell.t`（类型）/`cell.f`（公式）/`cell.z`（格式码）；网格单元同时持有显示串与类型化值。**读取选项必须显式 `cellNF: true`**（`cell.z` 默认不填充，否则日期判定整条链失效），**且不得开 `cellDates`**（日期保持序列值对回写才是正确选择）；`cellFormula` 默认 true 无需显式。
- 公式判定：`cell.f` 存在即锁定；共享公式/数组公式边界用真实样本实测。错误值（`t="e"`）同样锁定。
- 保护探测（评审实证结论：`@e965/xlsx` 读取侧完全不解析保护，无现成能力）：必须用 vendored 链读 XML——sheet 级 `readSheetProtection`（xlsx-protection.ts）+ workbook 级 workbookProtection 探测；**单元格 locked 位需自写约 30-50 行 styles.xml 解析**（cellXfs 各 xf 的 `<protection locked="0">`，locked 默认 1），vendored xlsx-style-read 不读 protection。判定规则：sheetProtection 开启的 sheet，locked 位为 1 的单元格锁定。
- 日期序列：`z` 格式码判定日期样式（gateway 提供 `isDateFormatCode`/`dateStyleIndexes`/`serialDateText` 可复用），序列值↔日期输入边界用真实样本实测，**本期硬性出口**。**新日期单元格机制性写入日期 numFmt**（评审实证必答题）：原本是空格的单元格输入 ISO 日期时，没有 numFmt 样式会显示为序列数；`CellEdit.style` 本身支持 numFmt（不算用户样式编辑，是机制性补全）。
- 输入类型推断：数字（含负数/小数/科学计数）、布尔（TRUE/FALSE）、日期（ISO 输入→序列值，边界实测）、其余按文本；前导零/超长数字按文本防呆。共享字符串 vs 内联字符串边界实测。

## 5. 编辑表面

`WorkbenchDataTable`（594 行，选区/复制/导出已就绪）演进为可编辑，但**编辑能力按 props 开关**，CSV 预览等现有消费方零行为变化：

- 双击/F2 进入单元格编辑态：原地 input，初始值为类型化原始值（公式格不进入）；Esc 取消、Enter 提交、Tab 提交并右移（对齐 Excel 习惯）。
- 锁定单元格（公式/合并覆盖格/保护格/只读模式）不进入编辑态；锁定格视觉样式区分（灰阶），不为锁定写说明文字（界面文案规范）。
- 编辑后的值立即更新显示串（按类型化格式化规则）；脏状态上报容器，接入既有 `markActiveFileDirty`/离开守卫/Ctrl+S 链。
- 合并单元格：锚点可编辑，覆盖格不可编辑；编辑锚点值不改变合并结构。
- 大表（>5000 格虚拟滚动模式）v1 同样支持编辑——虚拟化不影响数据模型；合并在大表本就被忽略（既有取舍声明不变）。

`WorkbenchXlsxDocument` 容器对齐 docx 容器职责：预览/编辑双 tab（预览即只读态，同一数据模型）、保存状态指示、冲突裁决弹窗（二进制简化语义）、离开守卫三态、加密/超限/解析失败的 fallback 卡片。sheet 切换不丢编辑状态（全部 sheet 的编辑集中在会话模型内，切换只是视图）。**刷新按钮语义**：编辑态下刷新等同放弃未保存改动，走离开守卫同一裁决。

## 6. 保存验证链（L5 落地）

worker 内装配后、`officeedit:write` 前依次：

1. zip 结构校验：输出重新 jszip 解包，central directory 完整、entry 数与预期一致；
2. `assertOnlyTouchedEntriesChanged`：引擎自带的未触碰 entry 逐 hash 比对（活代码，注入 sha256 后运行）；
3. 重解析校验：输出重新经类型化提取链读取，编辑单元格终值与预期一致、行列结构完整；
4. `fullCalcOnLoad`：确认引擎已在 workbook.xml calcPr 写入（引擎机制性行为，验证链断言其存在）。

任一步失败：不调用 write，编辑会话保留，界面只提示保存失败（不写机制细节）。

## 7. 验收标准（对齐总方案第 9 节的 Excel 部分，操作化）

1. 打开-不编辑-保存：跳过落盘，mtime 不变；
2. 编辑保存后逐 zip entry 解压内容比对：仅被编辑 sheet 的 XML 与 workbook.xml calcPr（fullCalcOnLoad）有差异；
3. 语料库：10+ 份特征各异 xlsx（公式/合并/保护/条件格式/冻结/图表/共享字符串/日期/布尔/多空 sheet），编辑保存后非编辑区域零变化；固化为脚本纳入 vendor 测试同链；
4. "保存→继续编辑→再保存"：第二次保存不丢第一次编辑；
5. 真实 Excel/WPS 打开编辑产物无修复对话框，公式已重算（fullCalcOnLoad 生效）；
6. 功能：值编辑正确落盘、公式格锁定、保护格锁定、合并锚点语义、样式不被值编辑破坏；
7. 会话链：离开守卫/原子写/备份 3 份/冲突 UI/watcher 抑制与文本编辑行为一致；保存验证失败时原文件零字节变化；
8. 工程：vitest vendor 套件（xlsx-gateway 61 个测试文件，精度叙事类 gate 按上游默认不开启）+ `pnpm run lint` + 定向 tsc + `pnpm run build`；office chunk 不进首屏；既有预览零回归（实机 CDP）；
9. 独立 worker 验收：规格符合性审计 + 实机功能验收。

## 8. 实施顺序

1. vendor xlsx-gateway + tests，UPSTREAM.md 记录；node 内建适配最小 diff；
2. vitest vendor 配置纳入 xlsx-gateway 测试，基线跑通；
3. worker 类型化提取层 + 保护探测 + 边界实测样本；
4. WorkbenchDataTable 可编辑演进 + WorkbenchXlsxDocument 容器 + 保存/验证/冲突全链；
5. 语料库 harness + 实机 CDP 验收 + 独立 worker 验收。

## 9. 风险与缓解

| 风险 | 等级 | 缓解 |
| --- | --- | --- |
| node 内建适配扩散（vendor diff 变大） | 中 | 四类适配清单评审已实证收敛；sha256 纯 TS 单文件；全部记录 UPSTREAM.md |
| 日期序列/共享字符串/类型推断边界错误 | 中 | 真实样本实测列为硬出口；错误输入宁可按文本处理 |
| 大表编辑内存放大（zip 高压缩比，10MB 可解压出百 MB 级 XML） | 中 | zip-gate 解压限额已在引擎内；宿主按解压后尺寸/单元格数设编辑上限二次闸门，超限不开放编辑入口 |
| 双解析器偏差（显示 vs patch） | 中 | 保存验证链第 3 步以类型化提取重读终值，闭环检测偏差 |
