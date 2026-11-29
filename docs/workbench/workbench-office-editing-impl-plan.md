> Created: 2026-11-28 15:09 (Asia/Shanghai)（2026-11-28 15:33 按独立评审结论修订：zip diff 断言改为解压内容比对、补齐多次保存基准与块操作契约、Excel 类型化提取层、修订段落锁定、worker 线程决策等）

# 工作台 Word / Excel 编辑功能实施方案（GenOffice 字节保留引擎路线）

## 0. 文档定位

本文档是 `.docx` / `.xlsx` 编辑功能的实施依据，**取代** `workbench-office-editing-plan.md` 附录 A 的编辑调研存档。附录 A 中有损重写路线的库调研结论（mammoth 级联丢失、FortuneSheet 导出链缺失等）在字节保留路线下不再是决策依据，但其中与库无关的基础设施设计（双 tab、离开守卫保存链、原子写、备份、二进制冲突 UI）全部继承到本文档第 7 节，不重复论证。

编辑功能延后的原始决策背景：2026-11-27 确认"有损重写必然丢失文档结构层格式，在保真问题有更成熟的路线之前不开放编辑入口"。**该前提现已改变**：Genspark 开源的 GenOffice（Apache-2.0）验证并量产了 OOXML 字节保留 patch 保存路线，`docx-engine` 约 5.8 万行实现配 5.7 万行测试代码，`xlsx-gateway` 为同路线纯 TS 实现。本文档即基于该路线的引入方案，并经独立 worker 对照 GenOffice 源码逐项实证评审后修订。

## 1. 底线约束：编辑不得破坏文件原有结构

这是本方案的第一优先级，高于功能覆盖率。具体落地为五级保真模型：

| 级别 | 对象 | 保证 |
| --- | --- | --- |
| L1 | 未触碰的内容块 / 单元格 | **内容级原样保留**。引擎 patch 机制只重写被编辑块对应的 XML 片段，文件其余部分（页眉页脚、样式表、编号定义、批注、修订、媒体、图表、打印设置……）的 XML/二进制内容不发生任何变化。**注意保真的度量口径**：`saveDocx` 用 jszip 对全包重新 deflate，未触碰 entry 的压缩层字节会变但解压后内容逐字节一致——因此验收 harness 一律按**解压后内容**比对，不比对 zip 压缩层字节（评审实证：313 KB 真实 docx 单段编辑后 14 个未触碰 entry 解压内容字节一致）。 |
| L2 | 已编辑的内容块 | 仅该块的 XML 重新生成。docx 段落级 `w:pPr` 原文复用（纯文本编辑时 verbatim 回写）或合并修改（引擎 `rawPPr` 机制），编辑器格式模型无法表达的构造（keepNext、tabs、段落标记 rPr、pPrChange 修订等）随之存活 |
| L3 | 不支持编辑的构造 | **编辑界面锁定为只读**，用户无法在编辑器中修改、删除或移动它们；保存时按 L1 原样透传。锁定不是降级为图片或跳过——块仍在文档流中占位可见，只是不可编辑 |
| L4 | 整体不确定的文件 | 加密、OLE 老格式（`.doc`/`.xls`）、解析失败、文档/工作表保护（见 4.1/5.3）、引擎报未知结构的文件：**不开放编辑入口**，维持现有只读预览或提示卡片 |
| L5 | 保存结果 | 保存输出必须经过验证链（第 7.4 节）才落盘；任何一步验证失败则拒绝写入，原文件不动 |

五级模型的含义：**编辑器功能覆盖率可以低，但凡是开放的编辑操作，其结果必须是结构安全的**。宁可锁着，不可写坏。

## 2. 总体架构

```
main 进程
 ├─ officeEditSessionService（新建）
 │    会话生命周期：open（解析+特征探测）→ 编辑期间常驻 → save（组装+验证+落盘）→ close
 │    持有原始字节与解析产物，渲染层不重复搬运
 ├─ office engine worker（node:worker_threads，新建）
 │    docx-engine / xlsx-gateway 的全部 parse/patch 重计算在此线程执行，
 │    字节以 transferable 零拷贝传递；主线程只做会话管理与文件写入
 ├─ vendor/genoffice/docx-engine   —— parseDocx / saveDocx（字节保留 patch）
 ├─ vendor/genoffice/xlsx-gateway  —— xlsx 单元格级 OOXML patch
 └─ workbenchService: 原子写 / markWorkspaceSelfWrite / 备份（复用现有）

renderer（编辑表面，全部动态 import）
 ├─ WorkbenchDocxEditor —— Lexical 内核 + 块树映射层 + 锁定块只读渲染
 └─ WorkbenchXlsxEditor —— WorkbenchDataTable 演进的可编辑网格 + 类型化单元格模型
```

关键架构决策：

- **OOXML 字节归属在主进程，但重计算在 worker 线程**。评审实测：`parseDocx` 解析 313 KB docx 占单线程约 238 ms，含 6 MB 媒体的文件单段编辑 `saveDocx` 约 433 ms（jszip 全量 re-deflate 所致）。这些计算若在主线程执行，全部 webview IPC、会话轮询、窗口消息都会排队冻结。因此 parse/patch 走 `node:worker_threads`（字节 transferable 零拷贝，比 utilityProcess 轻、无额外进程管理成本）；会话状态、原子写、备份仍在主进程。渲染层产物零增重：docx-engine 实测 gzip 403 KB、xlsx-gateway 161 KB，进主进程侧 bundle 不影响 UI 内存与启动。
- **解析一次、编辑期间常驻会话**。原始字节 + 解析产物（块树含 `originalXml` 片段）留在会话内，避免重复解析；会话数上限 3，达到上限时提示关闭最旧空闲会话而不是直接拒绝新建。
- **编辑指令式保存**。渲染层不把整个文档模型回传；映射层以"当前块模型 vs 打开时块模型"的内容比较（而非操作日志）产出完整 `SaveBlock[]` 提交——这天然正确处理撤销/重做与"改了又改回"（保存取的是终态，与 Lexical 撤销栈无机制冲突）。未触碰块的 `originalXml` 不经过渲染层往返，从机制上杜绝序列化漂移。

### 2.1 多次保存的基准语义（契约级）

`finalBlocks` 中 `kind:'original'` 是**打开时** document.xml 的逐字节锚点。因此：块一旦进入编辑（脏标记置位），此后每次保存都必须作为 `generated` 用最新模型重建提交；**脏标记不因保存成功而清除**。只有从未编辑过的块才能保持 `original`。违反这条会把上一次保存的编辑静默回滚——这是数据正确性的硬契约，映射层实现与验收都必须覆盖"保存→继续编辑→再保存"链路。

## 3. vendor 策略与合规

### 3.1 vendor 范围

| 内容 | 规模 | 说明 |
| --- | --- | --- |
| `packages/docx-engine/src` | 约 5.8 万行 | 核心：parse + patch save。评审实证：parse+save 的 import 闭包覆盖 84 个源文件中的 82 个，tree-shaking 无裁剪空间，整体 vendor 是正确决策 |
| `packages/pptx-engine` 的 `custgeom.ts` / `chart-workbook.ts` / `dgm-hier.ts` 子模块 | 按需 | docx-engine 对嵌入图表/SmartArt 的依赖，按 import 链裁剪 |
| `packages/zip-gate/src` | 359 行 | zip 解压限额防护 |
| `packages/agent-core` 的 `redact-range.ts` | 199 行 | docx-engine 仅引用其中 3 个常量，内联或保留小文件 |
| `packages/xlsx-gateway/src` | 约 3 万行 | Excel patch 网关，纯 TS 无 Rust 依赖 |
| `packages/docx-engine/tests` | 测试代码约 5.7 万行（289 个 `.test.ts` + fixture/生成器等，tests 目录总文件数 818） | **随代码一并 vendor**，回归兜底（见 3.3）；其中 zip-splice/lazy-media 服务于 1 GB 级文件的媒体 URL 管线，在 10 MB 上限场景属死代码，vendor 后注明属性避免误读 |

落位 `src/main/vendor/genoffice/`，目录结构与原包保持一致、不做重命名重构，vendor 内代码不做"顺手优化"——一切改动以最小 diff 为原则，方便日后对照上游同步修复。LICENSE 与 NOTICE 全文复制进 vendor 根目录，`NOTICE` 要求的 GenOffice/Mainfunc 归属声明保留；关于页面或 `docs/` 的第三方声明中补一条 GenOffice 来源说明。

### 3.2 新增依赖

生产依赖：`fast-xml-parser`、`utif2`、`numfmt`（`jszip` 已在依赖内）。devDependencies：`vitest`、`saxes`（vendored 测试的 `helpers/strict-xml.ts` 显式依赖）。`zod` **默认裁剪**——它仅服务于 xlsx-gateway 的编辑 schema 校验（`edit-schemas.ts`），v1 值编辑走受控坐标化操作不需要该层；后续引入行/列结构编辑时再评估。所有新增依赖均为许可宽松的成熟小包，实施前按仓库规则与用户确认后添加。

### 3.3 测试策略变化

项目历史上无自动化测试运行器。本次 vendor 的引擎附带完整 vitest 测试套件，放弃它们等于放弃本路线最大的质量资产。决策：**引入 vitest 作为 devDependency，测试范围严格限定在 `src/main/vendor/` 与新建的往返保真语料**，不为项目既有代码补建测试体系。全量运行时长实施后实测一次，不可接受再裁纯渲染类用例。这是有依据的最小复杂度增加——引擎是 9 万行级的他人代码，人工验证不可能覆盖 OOXML 行为矩阵。

### 3.4 上游分叉管理

vendor 即分叉。记录 vendor 时点上游 commit 哈希于 `src/main/vendor/genoffice/UPSTREAM.md`；不承诺自动同步，仅在遇到引擎 bug 时对照上游修复。

## 4. Word 编辑（.docx）

### 4.1 可编辑范围（v1）

| 构造 | v1 状态 |
| --- | --- |
| 段落 / 标题 / 列表项的**文本内容** | 可编辑 |
| 内联格式：粗斜下划线、字号、字体、颜色、高亮 | 可编辑（引擎 inline format 合并进原 rPr 语义，spike 验证边界） |
| 段落对齐、缩进、行距 | 可编辑（`rawPPr` 合并机制，引擎原生支持） |
| **段落内嵌修订（w:ins/w:del/moveFrom/moveTo）的段落** | **整块锁定**：修订在 run 级包裹，一旦该段走 generated 重建，修订内容会丢失或扁平化——特征探测必须在段落粒度识别并锁定 |
| **段落内嵌域（field）的段落** | 同上，整块锁定 |
| 表格、图片、绘图、SmartArt、图表、文本框 | **L3 锁定**：只读渲染，不可选入编辑流，删除/移动操作对其无效 |
| 内容控件、批注、文档级修订标记 | **L3 锁定**：透传保留 |
| 页眉页脚、分节、页面设置 | 不提供编辑 UI，原样保留 |
| 文档保护（documentProtection） | L4：探测到即不开放编辑入口 |
| 表格内文本编辑 | v2（引擎 patch 链支持 `CellParaPatch`，表格编辑 UI 是独立工作量） |

### 4.2 块树 ↔ Lexical 映射层

这是 Word 路线最大的自研工作量和最大风险点，**必须先做 spike 再全面开工**。

- 引擎 `parseDocx` 输出的块树自带编辑友好设计：`Block.docxIndex` 是稳定的 patch 锚点、`originalXml` 是透传基准、`rawPPr` 保留原文段落属性、隐藏书签/批注端点在重建时自动重放。映射层职责是双向的：块树 → Lexical 节点（打开时），Lexical 终态 → 完整 `SaveBlock[]`（保存时）。
- **块操作契约（映射层最实质的设计内容）**：`SaveBlock[]` 必须完整覆盖四种操作——
  - **改写**：`generated` 块替换同位 original 锚点；
  - **删除**：`finalBlocks` 不含某 visible original 块即删除该块（但 L3 锁定块不允许进入删除集，映射层在 Lexical 侧就拦截对其的删除操作）；
  - **拆分**（回车分段）：前半段继承原块的 `rawPPr`/格式归属，后半段为 generated 新块——书签/批注端点归属随原文锚点段，新块不携带；
  - **合并**（Backspace 并段）：仅允许两个**均为可编辑**的相邻段落合并；任一方含锁定构造（修订/域/图片锚点）时映射层在 Lexical 侧直接拦截该删除键行为。合并产出为 generated 块。
- **锁定块的渲染**：表格等锁定构造用 Lexical DecoratorNode 承载只读静态渲染（复用现有 docx 预览的渲染产物思路），在编辑流中是不可分割的原子块——光标跳过、删除键跨过、拖选不包含内部文本。
- **spike 出口标准**（未达标则 Word 编辑整体重新评估，不强行上马）：
  1. 选取 5 份特征各异的真实 docx（含表格/图片/域/批注/多级列表），打开-不编辑-保存后**重解析输出并逐块对比块树结构一致**——注意不能用字节一致性做出口：`saveDocx` 对全 original 无修改输入直接返回原始字节（短路，不经过任何 XML 生成），字节一致什么都证明不了。真正的内容级 L1 验证落在第 2 条；
  2. 对同样文件做纯文本段落编辑后保存：逐 zip entry **解压内容**比对，仅 `word/document.xml` 与 `docProps/core.xml`（引擎无条件更新 `dcterms:modified` 并递增 `cp:revision`）有差异，且 document.xml 内 diff 区域局限于被编辑块；
  3. 编辑产物在真实 Word / WPS 打开不出现修复对话框。

### 4.3 编辑 UX 诚实性

进入编辑模式前运行**特征探测**（解析产物中统计锁定构造，含段落粒度的修订/域），编辑 tab 的提示仅在有锁定构造时出现一行克制说明（如"本文档含 3 个表格、2 段修订，编辑模式下为只读"），无锁定构造则不显示任何提示。探测失败（加密/解析异常/文档保护）则编辑 tab 根本不出现。界面文案遵守界面文案规范：只陈述用户需要知道的事实，不解释实现机制。

## 5. Excel 编辑（.xlsx）

### 5.1 技术路线决策：值编辑 + 坐标化 patch，不引入 UniverJS

GenOffice 的 Excel 编辑表面是 UniverJS（实测 gzip 2.5 MB）+ 3.1 万行 Rust sidecar，对 MultiChat-desk 是整栈级的重量，明确否决。本项目路线：

- **编辑操作坐标化**：编辑操作表达为 `(sheet, cellRef, newValue)` 三元组集合，与解析器无关、坐标天然稳定；
- **保存走 xlsx-gateway patch**：gateway 在 OOXML 层按坐标原地修改 `<c>` 元素——已存在的单元格保留其样式索引 `s=` 等全部属性只换值，新单元格（原空格）按最小 XML 插入。图表、条件格式、冻结窗格、数据验证、打印设置全部 L1 内容级保留；
- **双解析器不是折中而是唯一可行路线**：gateway 自带读取链（`readBasicWorkbook`）为数据管道设计，"keeps a formula as a formula and drops the cached value"——公式单元格没有缓存值可读，直接用于显示会让预览大面积空白。因此显示侧必须自研加厚类型化提取层，不存在"切换 gateway 读取链"的退路。

### 5.2 类型化单元格提取层（v1 必需）

现有预览管线 `sheet_to_json(raw:false)` 直接产出**格式化字符串二维数组**——公式不可识别、日期/数字类型不可识别、用户输入的类型推断无从谈起，公式锁定根本无法实现。因此编辑态必须在 Worker 中增加第二份**类型化提取**：遍历 sheet cell 对象取 `cell.v`（原始值）/`cell.t`（类型）/`cell.f`（公式）/`cell.z`（格式码），网格同时持有显示串与类型化值。该层同时负责用户输入的类型推断（数字/布尔/日期序列边界），日期序列与共享字符串边界用真实样本实测，列为 P2 硬性出口标准。

### 5.3 可编辑范围（v1）

| 操作 | v1 状态 |
| --- | --- |
| 单元格值编辑（文本/数字/布尔/日期） | 可编辑 |
| 公式单元格 | **锁定只读**（凭类型化提取层的 `cell.f` 判定），显示缓存值；保护原因：本项目不做公式重算引擎，允许改公式会产生永不刷新的错误缓存值 |
| 工作表/工作簿保护 | probe 探测 sheetProtection/protectionLocked，受保护单元格锁定；工作簿级保护则 L4 不开放编辑 |
| 合并单元格 | 遵循 Excel 语义：值写在锚点，覆盖格不可编辑 |
| 单元格样式编辑（字体/填充/边框/数字格式） | 不做；值编辑不改变单元格既有样式 |
| 增删行列、增删 sheet、重命名 | v2（patch 链支持，UI 与引用调整是独立工作量） |
| 图表/图片/透视表 | 不涉及编辑流，L1 透传 |

值编辑导致公式缓存值过期的问题：保存时由 gateway 设置工作簿 `fullCalcOnLoad` 标志（引擎每次保存无条件写入），Excel/WPS 打开时自动全量重算——这是 OOXML 标准机制，不是 hack。本应用内预览继续显示缓存值并沿用既有取舍声明。

### 5.4 编辑表面

`WorkbenchDataTable`（594 行，Excel 式选区/复制/导出已全部就绪）演进为可编辑：双击/F2 进入单元格编辑态，Esc 取消、Enter 提交，锁定单元格（公式/合并覆盖格/保护格）不进入编辑态。编辑会话的脏状态、离开守卫、冲突处理与文本文件编辑完全同链。

## 6. 编辑会话与 IPC 契约

新增 `officeEditSessionService`（主进程）与 `officeedit:*` 通道族：

| 通道 | 职责 |
| --- | --- |
| `officeedit:open` | 解析 + 特征探测一次完成（probe 与 open 合并，避免大文件双重 parse）：返回 `{ editable, lockStats, sessionId?, model? }`；`editable=false` 时 sessionId 为空、编辑 tab 不出现 |
| `officeedit:save` | 提交完整 `SaveBlock[]`（docx）或坐标化操作集合（xlsx）→ worker 线程组装 patch → 验证链 → 原子写；返回验证报告摘要 |
| `officeedit:close` | 销毁会话释放字节与解析产物 |

保存语义契约：

- docx 保存输入为完整 `SaveBlock[]`（original 锚点序列 + generated 替换 + 隐式删除），块脏标记一经置位永不因保存成功而清除（第 2.1 节）；
- **输出与源字节相同则跳过原子写**（无修改场景引擎直接返回原字节，保存链识别后不落盘、不更新 mtime、不触发 watcher）；
- 撤销/重做与指令式保存无机制冲突：op 收集用内容比较而非操作日志，"改了又改回"的块内容比较结果等于 original 锚点，自然退化。

遵守 IPC 约束：同步 `ipcHandlers.ts` / `preload/index.ts` / `index.d.ts` / `env.d.ts`，返回结构统一 `{ success, data?, error? }`。文件字节沿用现有 `readOfficeBytes` 白名单与 10 MB 上限（v1 编辑同上限，大文件性能优化列 v2）。`.xlsm/.xltx` 与 xlsx 同链；`.dotx` 不在现有预览白名单内，若开放需显式扩容并评估模板语义；`.doc` OLE 老格式 v1 不开放（GenOffice 的 `doc2docx` 转换包列为后续可选增强，打开即转换为副本的交互需单独设计）。

## 7. 共享基础设施（继承附录 A 设计，此处定型）

### 7.1 双 tab 模型

预览/编辑分离对齐 HTML viewMode；预览↔编辑切换不销毁编辑会话；离开守卫只拦截离开文件/关闭 tab。

### 7.2 保存链

复用文本编辑的交互与状态机（promise 化决策、调用点模式）；save-and-leave 路径实现字节版 flusher 分叉（`editFlusher: () => bytes | string`）；写入沿用 temp+rename 原子模式 + `markWorkspaceSelfWrite` 抑制 watcher 自激；输出与源字节一致时跳过写入（第 6 节）。

### 7.3 备份（后悔药）

首次保存某文件前复制原件到 `.multichat/office-backup/`，每文件保留最近 3 份。字节保留路线下文件损坏概率已大幅降低，但引擎 bug 与未知构造风险仍在，备份成本极低、收益明确，保留。

### 7.4 保存验证链（L5 落地）

`saveDocx` / gateway 输出后、原子写之前依次执行：

1. **zip 结构校验**：输出字节重新解包，central directory 完整、entry 数与预期一致；
2. **重解析校验**：输出重新走 `parseDocx` / 类型化提取读取，不抛异常、块数/单元格数与编辑预期一致；
3. **保真抽查**：未编辑块的 `originalXml` 在输出 document.xml 中逐字节存在（抽样或全量，按性能实测定）。

任一步失败：拒绝落盘、原文件不动、编辑会话保留（用户可重试或另存），错误信息进日志不进用户界面弹窗（界面只提示"保存失败，文件未被修改"）。验收期外加第 4 条人工项：真实 Word/WPS/Excel 打开无修复对话框。

### 7.5 冲突处理

沿用二进制简化冲突 UI（双方时间/大小 + 系统应用查看入口），不做二进制 diff。

## 8. 分期实施

| 期 | 内容 | 出口标准 |
| --- | --- | --- |
| P0 spike | vendor docx-engine + zip-gate + 依赖裁剪；worker 线程跑通 parse→重解析结构一致 + 单段编辑 patch diff 局部化（4.2 节三条出口） | spike 三条件全过；不过则整体刹车重新评估 |
| P1 Word | Lexical 映射层（含拆分/合并/删除契约）+ 锁定块渲染 + 双 tab + 会话/保存/验证/备份全链 | 第 9 节 Word 验收全过 |
| P2 Excel | vendor xlsx-gateway + 类型化提取层 + 可编辑网格 + patch 保存 + fullCalcOnLoad；日期/共享字符串边界实测为本期硬出口 | 第 9 节 Excel 验收全过 |
| P3 增强 | 表格内文本编辑（docx）、增删行列/sheet（xlsx）、大文件上限放宽、`.doc` 转换链评估 | 逐项独立立项 |

P1/P2 顺序可互换，但都依赖 P0（xlsx-gateway 与 docx-engine 共享 zip-gate 与 vendor 基建）。

## 9. 验收标准

### 9.1 保真验收（底线，两种格式通用）

- 打开-不编辑-保存：**重解析输出**逐块对比结构一致（不用字节断言，引擎短路机制使其失去鉴别力）；且保存链识别无修改后跳过写入，文件 mtime 不变。
- 编辑保存后逐 zip entry **解压内容**比对：docx 仅 `word/document.xml` 与 `docProps/core.xml`（引擎机制性更新修改时间/修订号，属预期差异）有差异；xlsx 仅触及被编辑 sheet 的 XML 与 `workbook.xml` 的 calcPr（`fullCalcOnLoad` 无条件写入，属预期差异）。
- 语料库回归：收集 10+ 份特征各异的 docx/xlsx（页眉页脚/批注/修订/域/图表/条件格式/冻结窗格/合并单元格/图片），编辑保存后用解压内容 diff harness 验证非编辑区域零变化；该 harness 与语料固化为脚本，纳入 vendor 测试同链运行。
- "保存→继续编辑→再保存"链路专项：第二次保存不丢失第一次的编辑（第 2.1 节契约）。
- 真实 Word / WPS / Excel 打开编辑产物无修复对话框（zip 合规性只有真实 Office 软件能暴露）。

### 9.2 功能验收

- Word：段落/标题/列表文本编辑、内联格式、对齐缩进正确保存；拆分/合并/删除符合块操作契约；锁定构造（含嵌修订/域的段落）只读且保存后原样存活；无锁定构造的文档不出现任何提示；加密/解析失败/文档保护文件无编辑入口。
- Excel：单元格值编辑正确落盘、公式单元格凭类型化提取锁定、受保护单元格锁定、合并单元格锚点语义正确、样式不被值编辑破坏、fullCalcOnLoad 生效（真实 Excel 打开后值已重算）。
- 会话与保存链：离开守卫、原子写、备份 3 份、冲突 UI、watcher 自激抑制全部与文本编辑行为一致；保存验证失败时原文件零字节变化；会话达上限时提示关闭空闲会话而非直接拒绝。
- 既有预览零回归：`scripts/verify_office_previews.py` 与实机 CDP 验收链全过。

### 9.3 工程验收

- vendor 测试套件（vitest）全过；`pnpm run lint` / 定向 tsc / `pnpm run build` 通过；office 相关 chunk 不进首屏。
- 独立 worker 验收：按惯例，开发完成后由独立 worker 对照本文档做规格符合性审计 + 实机功能验收。

## 10. 风险与缓解

| 风险 | 等级 | 缓解 |
| --- | --- | --- |
| Lexical↔块树语义映射不齐（如嵌套列表/复杂 run 边界） | 高 | P0 spike 前置验证；锁定策略兜底——映射不了的构造宁可锁定 |
| 拆分/合并块操作的书签/批注端点归属错误 | 高 | 块操作契约显式规定归属规则（4.2 节）；验收覆盖拆分合并场景的重解析结构对比 |
| 主线程冻结（parse/save 数百 ms 级 CPU） | 中 | worker 线程承载全部引擎计算（第 2 节），字节 transferable 零拷贝 |
| vendor 9 万行他人代码的维护重量 | 中 | 附带的 5.7 万行测试是核心对冲；目录原样 vendor 保证可对照上游；不承诺新特性跟进 |
| xlsx 显示模型与 patch 语义双解析器偏差（日期序列/共享字符串/类型推断） | 中 | 类型化提取层为 v1 必选项（5.2 节）；边界实测列为 P2 硬出口 |
| 引擎 bug 导致损坏文件 | 低概率高影响 | 保存验证链 + 备份 3 份 + 原子写三重防线；验证失败拒绝落盘 |
| 混淆构建耗时增加 | 低 | 落地时实测，必要时对 vendor chunk 排除混淆（vendor 代码无混淆价值，本就不该混淆他人开源代码） |

## 附录 A2：P0 spike 验收记录（2026-11-28，全部通过）

vendor 落地：src/main/vendor/genoffice/（docx-engine 88 文件 + tests 818 文件 + zip-gate + pptx-engine 6 文件子集 + agent-core/redact-range），上游 commit 2c17f6a；vite alias / eslint 排除 / tsconfig 排除（vendor 原样原则）已配置；新增依赖 fast-xml-parser、utif2（生产）+ vitest@3、saxes、tsx（dev）。

语料：7 份特征各异 docx（修订+域+超链接 / 表格+多级列表 / 书签 / 页眉页脚 / 真实复杂文档 313KB 等），scratch/office-edit-spike/corpus；harness 在 scripts/spike-office-edit/。

**出口 1（重解析结构一致）：PASS**——7/7 文件不编辑保存后重解析，块结构（type/hidden/text）逐块零差异；无修改时引擎短路返回原字节（byte identical true）。

**出口 2（编辑 diff 局部化）：PASS**——7/7 文件单段文本编辑后，逐 zip entry 解压内容比对仅 word/document.xml + docProps/core.xml 有差异（机制性预期项）；document.xml diff 区域覆盖编辑标记；未编辑块 originalXml 抽查 8/8 原样存在。深度验证：编辑干净段落时相邻 w:ins/w:del 修订、PAGE 域、超链接、页眉页脚全部原样存活。

**出口 3（真实 Word 打开）：PASS**——7/7 编辑产物真实 Word COM 打开无修复对话框，编辑标记在位，段落数正常（alidate-word.ps1，每文件独立实例规避 PS COM 后绑定缺陷）。

**附加深验证**：

- 多轮保存契约实证：错误契约（已编辑块退回 original）确实静默回滚第一轮编辑（ROUND1-MARK 消失），正确契约两轮标记并存——2.1 节契约的必要性被实证而非推测。
- 性能实测（Node 24 单线程）：小文件（36-313KB）parse 46-140ms / save 28-53ms；4500 块大文档 parse 289-415ms / save 87-117ms。确认 worker 线程为必需而非优化。
- vendored 测试套件：vitest@3（vite 5 兼容）跑通，3132/3185 通过；52 失败经逐案分析全部为上游源码/测试漂移单一根因（runs/format 输出新增 effective 字段、测试断言未同步），与 parse/save 保真无关；已知漂移清单记录于 UPSTREAM.md，上游修复前不重跑这些文件作为门禁。

P0 结论：**字节保留 patch 路线在三条件上全部实证成立，P1（Word 编辑）可开工**。lint 存在 1 个既有 error（agentSessionStore.ts，非本次引入）；electron-vite 全量构建通过。

## 附录 A3：P1 Word 编辑验收记录（2026-11-29，两轮验收后通过）

验收方式：独立于开发 worker 的评审方验收，真实 dev 实例 CDP 驱动端到端操作 + zip 字节级离线比对 + 真实 Word COM 验证；驱动脚本与证据 JSON 在 scratch/accept-office/（过程资产不入库）。

### 第一轮（2 个 P0 返修）

保真底线全部通过：编辑保存后 zip diff 严格局部化（仅 document.xml + core.xml），修订 w:ins/w:del/delText、域 fldChar/instrText、书签 bookmarkStart/End 计数原样保留，styles/theme/fontTable/settings/numbering/[Content_Types] 字节一致；真实 Word COM 无修复打开。冲突检测链（外部 touch → conflict → 三键模态 → force 写盘）、锁定块防护（selectAll+delete 全存活）、粘贴收敛（HTML 剪贴板仅纯文本）、合并守卫（书签段拒绝跨并、干净对正常合并）全部符合契约。预览回归 18 项全 PASS。

发现的 P0 缺陷（均已返修）：

- **P0-1 段末回车无限递归**：空段补齐 transform 与 Lexical 0.53 $normalizeTextNode 的空简单文本回收（LexicalNormalization.ts:61，empty+simple+mergeable 即 remove）对撞死循环，infiniteTransformCount>99 抛错摧毁编辑区。修复：删除空段补齐 transform（Lexical 原生允许空段落渲染为 br，序列化空段产出 runs:[] 保存为合法空 w:p）。
- **P0-2 删除需双次 Ctrl+Z**：docx-format-sync update 未带 HISTORY_MERGE_TAG 且当时会产生真实 mutation，被历史插件记为独立尾巴条目。深挖又发现内核级漏洞——Lexical 0.53 update 提交全面 microtask 异步化，同任务批处理的首笔编辑因 historyState.current 为 null 被静默丢弃（不点光标的首笔编辑不可撤销）。修复：sync 带 history-merge 且被动 dirty 恒 no-op；新增 DocxHistoryPrimingPlugin 用 prevEditorState 注入撤销基准。

### 第二轮（返修后复验，全部通过）

- Enter 全链路：段末 x5（4→9 段递增）、段中拆分（→10）、段首（→11）编辑器存活零错误；undo 链 11→4 逐段单调递减、redo 完美镜像。
- 删除单次 undo 即恢复、redo 正确重删；加粗单次 undo 同时回退 bitset+runData（history-merge 合一正确）。
- 拆分块保存闭环：Enter 新段输入文本保存后 document.xml 5 段精确、标记存在、Word COM 无修复。
- 格式落盘实证：加粗精确产出 w:rPr/w:b/w:bCs，w:val=0 噪声计数为零，styles.xml 字节一致。
- 合并守卫+纵深防御：KEY_BACKSPACE 与直发 DELETE_CHARACTER 两条路径书签对均拒绝；干净对合并后单次 undo 恢复。
- 修订文档编辑保存后 w:ins/w:del/fldChar 计数不变、锁定块存活、双 tab 预览/编辑切换正常。
- 门禁：保真回归 7 语料 ALL PASS、预览回归 18 项 ALL PASS、eslint docx-edit 零问题、tsc web 零 error、build 含 officeEngineWorker.cjs。

### 遗留打磨项（不阻塞 P1，进入 P2 候选）

- 锁定修订段落只读渲染为原文+插入文+删除文拼接，不做插入/删除视觉区分（表格锁定同等静态渲染语义，信息完整但可读性一般）。
- 撤销/重做按钮常开不随 undoStack 置灰；selectAll+Delete 触及锁定块时全拒（v1 契约语义，后续可演进为可编辑节点照删、锁定块原地保留）。

## 附录 B：GenOffice 调研关键数据（决策依据存档，评审修订版）

- 许可：Apache-2.0（无 copyleft），版权方 Mainfunc, Inc.；包全部 `private: true` 不发 npm，只能 vendor 源码。
- 体量与实测体积（esbuild bundle + minify + gzip，含全部外部依赖）：docx-engine 全量导出 gzip 403 KB（评审复核：tree-shaking 无裁剪空间，全量导出≈实际用量）；xlsx-gateway 全量模块 gzip 161 KB；UniverJS sheets-core preset gzip 2523 KB（否决依据）。
- 引擎关键机制：`Block.docxIndex` patch 锚点；`originalXml` 透传基准；`rawPPr` 段落属性原文复用；隐藏书签/批注端点重建时重放；`saveDocx` 无修改时直接返回原始字节（短路，不经过 XML 生成）；`patchCoreProps` 每次保存无条件更新 `dcterms:modified` 与 `cp:revision`；**常规 saveDocx 对全部 entry 重新 deflate**（未触碰 entry 解压内容不变、压缩层字节变化）；`zip-splice` 流式拼接是 Node-only 的 lazy-media 管线专用（1 GB 级文件场景），常规保存不走该路径。
- 保存实测性能（Node 24 单线程冷跑，评审实测）：`parseDocx` 313 KB docx 约 238 ms；含 6 MB 媒体文件单段编辑 `saveDocx` 约 433 ms。
- 测试资产：tests 目录共 818 个文件，其中 `.test.ts` 289 个（其余为 .docx fixture 178 个、.json 172 个、生成器等），测试代码约 5.7 万行；另有 `word-truths-coverage` 行为真值覆盖机制与 fixture 生成器；测试 helpers 依赖 `saxes`。
- 参考副本：`D:\Project\_genoffice-ref`（含 `_measure` 体积实测脚本）。

## 附录 C：否决路径记录

| 路径 | 否决原因 |
| --- | --- |
| UniverJS 编辑表面 | gzip 2.5 MB + 配套 Rust sidecar 3.1 万行，整栈级重量；且 Univer 自有 OOXML 导入与 gateway patch 保存是两套模型，GenOffice 靠大量胶水与 Rust 弥合，移植性价比不成立 |
| 移植 GenOffice 编辑器前端 | TipTap 定制内核 + 自研 Word 排版分页引擎约 18 万行手写代码，MultiChat-desk 不是 Office 克隆，workbench 编辑器是 Lexical |
| pptx 编辑移植 | 维持原判：PPT 仅闭环生成，存量 pptx 不开放编辑；pptx-render（1.1 万行自渲染）列为未来预览升级候选，不在本期 |
| 有损重写路线（附录 A 原方向） | 已被字节保留路线全面取代，不再作为候选 |
| genoffice CLI 外部依赖 | 不否决但非本方案路径：CLI 是"agent 批量处理"通道的候选（对应附录 A 的保真 patch 批处理场景），与 GUI 编辑互补，按需另行立项 |

## 附录 D：独立评审记录（2026-11-28）

评审 worker 对照 GenOffice 源码逐项实证（含三次 esbuild bundle 与真实 fixture 的 parse/save 计时实测），给出 4 阻塞 + 7 重要 + 5 建议，已全部吸收进正文：

- 阻塞：zip diff 断言改解压内容比对（`saveDocx` 全量 re-deflate，压缩层字节必变）；spike 字节一致出口为空转测试（短路机制），改重解析结构对比；多次保存基准语义契约化（脏标记不因保存清除）；Excel 公式锁定依据不成立（`sheet_to_json` 格式化串丢类型信息），补类型化提取层为 v1 必选。
- 重要：段落粒度修订/域锁定；工作表/文档保护探测；主线程 CPU 冻结改 worker 线程承载；块操作契约覆盖改写/删除/拆分/合并；gateway 读取链丢公式缓存值（双解析器是唯一解，删除伪备选）；`saxes` 入 devDependencies、`zod` 默认裁剪；测试文件计数/zip-splice 适用范围/`.dotx` 白名单勘误。
- 建议：probe/open 合并单次 parse；无修改跳过落盘；撤销推理显式化；zip-splice 死代码标注；会话上限交互软化。