> Created: 2026-11-29 11:20 (UTC+8)

# Markdown 编辑内核 Lexical → TipTap 迁移架构设计（并行开发契约）

本文档是迁移开发的**统一契约**：所有并行 worker 以此为准拆分边界，主控以此验收集成。验收基准文档为 `docs/workbench/markdown-editing-inventory.md`（下称「清单」，编号如 §2.3 即指该文档章节）。三条底线：功能零回退、实时保存保留、字节级保真。

## 〇、核心技术选型（已决策，勿再争论）

1. **编辑基底用 BlockNote（`@blocknote/core` + `@blocknote/react` 0.57，MPL-2.0）**：BlockNote 构建于 TipTap 3 / ProseMirror 之上，自带块拖拽手柄、插入菜单、slash 菜单、表格、多块选择、块间嵌套模型——正是清单第五章判定可借鉴的交互。许可证分析：作为**依赖**使用 MPL-2.0 包无 copyleft 外溢，与项目 Apache-2.0 兼容；**禁止复制其源码文件进仓库**（会触发文件级 MPL）；`@blocknote/xl-*` 系列为 GPL/商业授权，**一律禁用**。已验证 `@blocknote/math-block` 同为 MPL-2.0，提供 KaTeX 数学块，可复用其渲染但不强依赖（自有公式语义需 LaTeX 原文保真）。
2. **markdown 解析与序列化完全自研**：BlockNote 与 TipTap 自带的 markdown 层均为 lossy（清单 §5.3 结论），一律不用。自研解析器直出中间表示（IR），IR 适配层转 BlockNote 块 JSON；序列化同样自研。这是迁移的技术核心，不可让步。
3. **保真机制沿清单 §2.2 的架构但升级**：Lexical 时代的「scan 切块 + 节点事后对齐（快速路径/LIS 兜底）」升级为**单遍解析直接产出块边界与内容**——解析时每个块的原文 byte 范围天然精确，加载即 1:1 绑定，从根上消除对齐兜底路径。CompositeSourceGroup 机制保留为防御网，处理非 1:1 残留情形（如多段引用拆块）。
4. **目录收拢**：新内核全部落在 `src/renderer/src/components/workbench/markdown/`（下称 `markdown/`）。原位 Lexical 文件暂不删（外部消费方在改造完成前仍需编译），收尾波次统一删除并切换 `WorkbenchEditor.tsx` 外壳。
5. **docx-edit 不动**：它独立使用 Lexical，迁移期内两内核共存；Lexical 依赖保留至 docx 未来迁移。
6. **测试基线**：复用 vitest（仓库已有 `vitest.config.vendor.ts` 先例），新建 `vitest.config.markdown.ts` 覆盖 `markdown/**/*.test.ts`；另有 scratch 端到端 harness（headless ServerBlockNoteEditor）与 CDP 验收。

## 一、整体架构

```
磁盘 .md 字节
  │ ① load：extractMarkdownEnvelope（BOM/frontmatter/EOL/尾换行）→ envelope + body
  │ ② parseMarkdownToIr(body) 单遍解析 → IrBlock[]（每块含 byteStart/byteEnd/rawText/gapBefore）
  │ ③ irToBlockNoteJson(IrBlock[]) → BlockNote 块数组 → 初始 content / replaceDocument
  │ ④ 用户编辑（BlockNote 交互层：拖拽/slash/输入规则/粘贴链）
  │ ⑤ onChange → diffTopLevelBlocks(prevDoc, doc) → dirtyBlockIds / structuralChanges
  │ ⑥ flushSync(防抖 250ms) → assembleIncrementalMarkdown：
  │     干净块透传 rawText；脏块 serializeIrBlock(irFromBnBlock(block))；
  │     baseline 比对命中 → 恢复透传（undo/无语义变化）
  │ ⑦ joinMarkdownEnvelope(envelope, body) → updateActiveContent → store 1200ms 防抖
  │     → 乐观并发校验 → 原子写盘（链路 ⑦ 与现状完全一致，store 层不动）
```

**不变量**：单块序列化只作用于该块的 IR，绝无全篇重导出；全篇重导出即清单 §2.3 的有损形态。frontmatter 只走 envelope 通道。

## 二、中间表示（IR）契约 —— 所有 worker 的共享语言

`markdown/core/irTypes.ts` 唯一定义，禁止各自另建类型。

```ts
// 行内内容（与 BlockNote InlineContent 概念对齐但独立于其类型）
type IrInline =
  | { kind: 'text'; text: string; marks: IrMark[] }   // text 内 \n 为软换行语义
  | { kind: 'hardBreak'; style: 'spaces' | 'backslash' | 'soft' } // 导出时 spaces→两空格+换行, backslash→\+换行, soft→裸 \n
  | { kind: 'link'; text: IrInline[]; url: string; title?: string; bare?: boolean }
  | { kind: 'inlineCode'; text: string }              // 行内代码作为原子 inline（内含原样字节）
  | { kind: 'inlineEquation'; latex: string }         // $...$
  | { kind: 'sup' | 'sub'; text: string }
  | { kind: 'footnoteRef'; id: string }               // [^id]
  | { kind: 'wikiLink'; target: string; display?: string; anchor?: string } // 省略别名规则在序列化层
  | { kind: 'citation'; raw: string }                 // [see @a; @b] verbatim 回写
  | { kind: 'comment'; raw: string }                  // <!-- x --> verbatim
  | { kind: 'img'; alt: string; src: string; title?: string; angleSrc?: boolean; attrs?: string }

type IrMark = 'bold' | 'italic' | 'strike' | 'underline' | 'highlight' // 行内代码不走 mark，走 inlineCode 原子

// 块
type IrBlock = {
  kind: 'paragraph' | 'heading' | 'quote' | 'codeBlock' | 'listItem'
      | 'table' | 'image' | 'equationBlock' | 'footnoteDef' | 'hr' | 'htmlTable'
  // 公共原文锚
  byteStart: number; byteEnd: number; rawText: string; gapBefore: string;
  // 各 kind 负载（联合类型细节见实现）：
  level?: number            // heading 1-6
  content?: IrInline[]      // 行内容（paragraph/heading/quote单行/footnoteDef/listItem）
  children?: IrBlock[]      // quote 多段/listItem 嵌套
  language?: string         // codeBlock；info 其余部分保留
  codeText?: string         // 代码原文（围栏内部逐字节）
  fenceInfo?: string        // 围栏 info 字符串原样
  listType?: 'bullet' | 'ordered' | 'check'; checked?: boolean; markerChar?: string; startNumber?: number
  rows?: IrInline[][][]     // table：行→单元格→inline 序列
  latex?: string            // equationBlock
  footnoteId?: string       // footnoteDef
  hrMarker?: '---' | '***' | '___'
  html?: string             // htmlTable verbatim
  // image 块：alt/imgSrc/imgTitle/imgAttrs（命名避让 kind 字段冲突，实现时定稿）
}
```

**契约铁律**：
- 每个 IrBlock 的 `rawText` 是从原始 body **逐字节切片**（含块自身全部字节，不含 gapBefore）；`gapBefore` 是前一块结束到本块开始之间的空白原样。
- 解析产物必须满足：`concat(gapBefore + rawText)` 按序拼接 + trailingGap === body 原文。这是保真的根本，harness 全量校验。
- IR 不知道 ProseMirror/BlockNote 的存在；适配层 `markdown/core/irBlockNote.ts` 双向转换。
- 序列化器 `serializeIrBlock` 对**清单 §2.3 各形态**的输出必须与现状逐字一致（A/B 类有损项的有损形态也要一致——迁移后允许保持有损但不得扩大，也不得改变有损的具体形态）。

## 三、非平凡映射决策（先于实现达成一致）

| 主题 | 决策 | 理由 |
|---|---|---|
| 软换行/多行段落 | IR text 内 `\n` → PM `hardBreak` 节点，序列化回 `\n`；行尾两空格/反斜杠硬换行保留 `style` 区分导出形态 | Lexical 现状即如此（清单 §1.1 硬换行实证无损） |
| 嵌套引用/多段引用 | IR quote 用 children 保留嵌套；BlockNote quote 是平铺块，适配层将多段 quote **拆成相邻 quote 块**并在绑定层记为一个 composite group；组内编辑触发逐块重导出，输出归一为逐行 `>` 前缀——记录为新边界行为，属清单 B 类同性质形态归一 | 架构红利下唯一的非 1:1 残留 |
| 嵌套列表 | BlockNote listItem 原生 children 嵌套，1:1；导出缩进固定 4 空格（延续清单 B 类现状）；混合标记归一规则（归一为该列表最后一项的标记）逐字复刻 | 对齐清单实证行为 |
| 表格 | 用 BlockNote 原生 table 块；单元格只承载 inline 内容；colWidths 不回写（清单现状） | 行列操作/拖拽手柄免费获得 |
| 代码块 | 自定义块 `codeBlock`（不直接用 BlockNote 默认 codeBlock 的 shiki 高亮；高亮方案复用现有 Prism 管线，w6 定）；`~~~` 依旧**不识别**（清单明确：识别了反而是行为扩大） | 波浪线围栏保持现状 |
| HR | 自定义块 `hr`，props 存 markerStyle（`---`/`***`/`___`），输入规则新插入默认 `***` | 清单实证：三形态各自保真 |
| 行内原子节点 | footnoteRef/wikiLink/citation/comment/inlineEquation/sup/sub 全部走 BlockNote **custom inline content**（0.57 官方支持，spike 验证）；inlineCode 倾向原子 inline（字节精确、避免 mark 边界合并），spike 裁定 | inline 原子是保真关键，verbatim 回写 |
| 图片 | 自定义块 `image`（装饰渲染、灯箱/右键菜单挂 React 组件）；行内图片不作独立语法（现状即块级） | 与现状一致 |
| HTML 表格 | 自定义块 `htmlTable` verbatim + 单元格可编辑渲染（与迁移前 Lexical 实现语义对齐：白名单解析逐单元格渲染、编辑产物清洗后写回 props.html 原文）；**hex 单行标记机制废弃**：自研解析器单遍直读多行 HTML 表格，不再需要单行化 hack | 解析器升级红利 |
| 脚注定义 | 自定义块 `footnoteDef`：徽章渲染 + 内部 inline 编辑；编号引擎移植现有 `workbenchFootnotes.ts` 纯逻辑 | 纯逻辑层可移植 |
| pending insert/bar（AI 插入回复暂存） | 自定义块，语义不动 | 内核节点，属内核迁移范围 |
| undo/redo | 沿用 baseline 导出比对：块首次变脏时快照其序列化 baseline；flush 时导出===baseline → 恢复透传并清 dirty。不缓存导出结果，每轮 flush 重算（量小，后续可优化） | 清单 harness 实证 undo 后 dirty 归零回透传 |
| 脏块识别 | BlockNote 顶层块有稳定 `id`；onChange 对比前后文档：同 id 块 deep-equal（fast-deep-equal 已在 BlockNote 依赖树）判定 dirty；id 增删/顺序变化 → structuralChanges。id 跨编辑稳定性由 spike 验证，不稳定则回退 textHint 对齐 | 比 Lexical 的叶子冒泡更直接 |
| IME | 不自定义处理，依赖 ProseMirror composition 管理；外围（公式弹层/frontmatter/AI 输入框）沿用 isComposing 判断 | 清单已标 P0 高危回归区，验收人工实测 |

## 四、输入规则与粘贴链契约

- **输入规则**（清单 §1.3 第一行）：全部自研实现，经 BlockNote `tiptapOptions.extensions`（或 `_tiptapEditor` 注入，spike 裁定）挂 ProseMirror InputRule 插件，`priority` 高于 BlockNote 内置。逐条移植清单 transformer 表的触发字符、正则锚定、排除条件（代码块内/行内代码内不触发）、顺序即优先级（HTML表格>表格>块公式>脚注定义>checklist>HR>图片>行内公式>脚注引用>双链>上下标>裸链>内置族>引文>注释）。**Setext/波浪线围栏/参考式链接等"不识别"项不要实现**——行为扩大同样算验收失败。
- **粘贴链**：`editorProps.handlePaste` 链式，注册顺序即优先级，互让协议复刻清单 §1.3：① 图片文件（image/* 同步判定，异步落盘，非目标 return false 放行）② 含 `$$` 文本（splitEquationPaste 移植）③ 含脚注/引文/注释语法 ④ 裸链接转 AutoLink。BlockNote 自带 HTML 粘贴管线兜底（对齐"富文本/网页/Office 走默认"P1 现状）。
- **ENTER/TAB/BACKSPACE**：内核默认优先，逐项验收清单行为；仅在不符时定制。

## 五、模块拆分与文件所有权（并行不越界）

```
markdown/
  core/
    irTypes.ts              # IR 类型（w2 建，冻结后他人只读）
    irParse.ts / irSerialize.ts      # w2：单遍解析器 + 序列化器（纯函数、无 PM 依赖）
    irBlockNote.ts          # w4：IR ↔ BlockNote 块 JSON 双向适配
    envelope.ts             # w3：BOM/frontmatter/EOL 信封（移植自 MarkdownSyncPlugin 同源逻辑）
    fidelityEngine.ts       # w3：dirty 收集/baseline/assemble 纯逻辑（块访问经注入接口，kernel 无关）
  harness/                  # w4：headless 验收（vitest + ServerBlockNoteEditor）
  nodes/                    # w5：自定义块/inline 的 schema + React 渲染组件
  plugins/                  # w6：输入规则/粘贴链/折叠/查找/灯箱/表格菜单等插件
  MarkdownEditor.tsx        # w4：编辑器装配（BlockNoteView + schema + 插件挂载）
测试用例集中 markdown/**/*.test.ts（vitest）；scratch/ 只放端到端语料驱动脚本
```

| Worker | 拥有文件/目录 | 依赖 |
|---|---|---|
| w1_spike | `scratch/spike-blocknote/`（不进 src）+ `docs/workbench/blocknote-spike-report.md` | 无 |
| w2_ser | `markdown/core/irTypes.ts`、`irParse.ts`、`irSerialize.ts` + 对应测试 | 无 |
| w3_fid | `markdown/core/envelope.ts`、`fidelityEngine.ts` + 对应测试 | 仅 irTypes 接口（本契约已定，可直接编码） |
| w4_asm | `markdown/core/irBlockNote.ts`、`markdown/MarkdownEditor.tsx`、装配层、harness、基础输入规则（ATX/列表/引用/HR/代码块） | w1 spike 结论 + w2/w3 完成 |
| w5_nodes | `markdown/nodes/` 全部 | w1 spike 结论 + w4 schema 骨架 |
| w6_plugins | `markdown/plugins/` 全部 | w4+w5 |
| 主控本人 | `WorkbenchEditor.tsx` 外壳切换、外部消费方改写协调、CDP 验收、集成裁决 | 全部 |

**冲突纪律**：worker 不改动他人所有权文件；跨边界需求报主控协调；`workbenchStore.ts`、外壳与消费方文件只允许主控触碰；所有 worker 完成后运行 `pnpm run lint` 与定向 tsc（`npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false`）自验。里程碑完成后运行 `python .memory/session_log.py` 记录。

## 六、spike 验证清单（w1 必答，全部给实证）

1. `ServerBlockNoteEditor` headless 可用性：create + 文档操作 + onChange 订阅是否无 DOM 可跑（jsdom 是否必需）。
2. 顶层块 `id` 稳定性：块内输入文字、undo/redo 前后 id 是否保持；拖拽/拆合块 id 变化规律。
3. custom inline content：footnoteRef/wikiLink/citation/comment/inlineEquation/sup/sub 能否定义 atom inline、在段落中混排、JSON 往返；**嵌套/相邻/紧贴文本边界**行为。
4. custom block：footnoteDef（块内可编辑 inline）/htmlTable（只读装饰）/hr（props）/image（装饰组件）/equationBlock 定义与 JSON 形态。
5. 嵌套 children：listItem 多层嵌套、quote 可否有块级 children（决定多段引用方案）。
6. 输入规则注入：`tiptapOptions.extensions` 是否生效、自定义 InputRule 与内置规则优先级控制。
7. 粘贴拦截：`editorProps.handlePaste` 注册方式与多层链式放行协议；BlockNote 内置 paste 处理与本项目链的先后关系。
8. 表格：table 块 JSON 结构、单元格 inline 限制、行列增删 API。
9. slash 菜单/侧菜单自定义项注册方式；能否按块类型配置。
10. `editor.document` JSON ↔ ProseMirror 文档对应关系；`_tiptapEditor` 逃生舱确认。
11. 多块选择、拖拽重排是否开箱可用；拖拽是否引起 id 变化。
12. hardBreak/软换行：`text` 内 `\n` 或 hardBreak 节点的 JSON 形态与 Shift+Enter 行为。
13. Mark 自定义：批注需要 text-range mark（annotation），PM 同名 mark 不重叠约束的影响评估。
14. readonly/editable 切换（workbenchDocLease 只读投影需要 `setEditable` 等价物）。
15. 样式体系：BlockNoteView 默认样式覆盖方式（DESIGN.md token + 现有 PlaygroundEditorTheme CSS 复用策略）。

产出：`docs/workbench/blocknote-spike-report.md` 逐条结论 + 关键代码证据（scratch 脚本），不确定项给最小复现。

## 七、验收路径（迁移完成后逐项执行）

1. vitest：markdown/ 下全部单测（IR 往返、envelope、fidelity 引擎、serializer 边界）。
2. harness 端到端：`markdown/harness/` headless 复跑清单 §2.4 步骤 1-6（语料直接复用 `scratch/markdown-inventory/corpus/`，与内核无关）。
3. 有损回归：清单 §2.3 全表逐条重导出比对——**不得扩大**，A/B 类逐条对齐现状形态。
4. CDP 实机：dev 实例（迁移实例调试端口用 9224 避开主仓 9223）跑清单 §2.4 全步骤 + §1.3 交互抽查。
5. 人工三项（清单附录遗留）：IME 中文组合、Office/网页真实粘贴、连续输入撤销合并粒度。
6. 集成面：批注/大纲/查找替换/git gutter/AI 插入/frontmatter/源码模式切换逐面验收。

---

## 八、spike 后修正案（2026-11-29 主控裁决，优先级高于前文冲突处）

依据 `docs/workbench/blocknote-spike-report.md`（96 用例实证）：

1. **quote 简化裁决**：BlockNote quote 块可有块级 children——但 IR 按 Lexical 实证语义本就是扁平 quote（`> >` 嵌套是字面文本），故适配天然 1:1，「多段引用拆块+composite group」路径**废弃**。composite group 机制保留在 fidelityEngine 中作为防御网（w3 已实现），正常路径不触发。
2. **hardBreak 裁决**：自定义原子 inline `lineBreak`（content:'none'，props 存 style/marker 形态信息）。理由：spike 建议的归一方案会把行尾两空格/反斜杠硬换行归一为单一形态——这违背清单 C 类「两形态实测无损」与「未触碰区域逐字节」底线（块内未触碰行的硬换行形态也属于未触碰区域）。PM 原生 hardBreak（用户 Shift+Enter 新产生）序列化为裸 `\n` soft 形态。IR hardBreak ↔ lineBreak 原子双向映射属 w4 适配层职责。
3. **批注投影裁决**：**弃用 PM mark 方案，改走 ProseMirror Decoration（inline decoration）+ 事务映射（position mapping）**。理由：① PM 同类型 mark 不可重叠，而 Lexical MarkNode 多 id 体系允许交叠批注，mark 方案是功能回退；② 批注重心是纯视图投影，Decoration 天然不进文档模型——序列化层再也不需要「局部剥 MarkNode」这类 hack，消掉一整类保真风险；③ 位置随编辑映射正是 collab 同款成熟机制。详细设计在批注迁移波次单独定（需精读 `WorkbenchAnnotationPlugin` 1657 行 + `workbench-annotation-anchor-lifecycle-design.md`）。
4. **粘贴链重设计**：0.57 的 `pasteFromClipboard` 插件无条件 preventDefault，PM handlePaste 链是死代码。四条粘贴链（图片/`$$`公式/脚注引文注释/裸链）收进**单个 pasteHandler 函数内顺序分支**，互让语义在函数内实现；富文本/网页/Office 兜底放行 BlockNote 默认管线。
5. **脏块识别补正**：BN 块 id 在复制粘贴场景可产生重复 id——w4 适配层生成 binding key 时必须保证唯一性：重复 id 按出现次序加序号后缀（首次原样），保证 fidelityEngine 的 key 唯一性不变量。复制粘贴产生的新块本来就是新块（无原文锚，全新导出），语义无损。
6. **输入规则通道**：优先 `createExtension` 的 inputRules（replace 直接产出 PartialBlock，语义最贴）；需要精细控制时 `_tiptapOptions.extensions` + priority:1000 抢内置。内置规则默认启用，w6 必须逐条审计（含 `_`/`~~`/`*` 等 mark 规则、`>` quote、列表、代码块围栏）与本项目清单行为的对齐差异。
7. **React 装配基线**：0.57 无 `BlockNoteView`，主组件为 `BlockNoteViewRaw`（+ `BlockNoteViewEditor` / `BlockNoteDefaultUI`）；默认 UI 九件独立开关，children 挂自定义 Controller；`@blocknote/core/locales` 的 `zh` + dictionary 浅合并做中文；`--bn-*` CSS 变量对接 DESIGN.md token。typeahead（双链 `[[`、`@`）复用 SuggestionMenuController 的 triggerCharacter 机制。
8. **headless harness**：`BlockNoteEditor.create()` 天然 headless，但初始 state 无 PM 插件——harness 必须应用 spike `helpers.ts` 的 `enablePlugins` reconfigure 补丁；涉及 DOM 的管道（拖放、部分剪贴板）headless 不可测，归 CDP 实机验收。
9. **键盘语义**：块的 `experimental_keyboard` 配置（split/into-children/line-break/splitKeepsType/emptyEnterResets）是 ENTER/Shift+Enter 行为的主控开关，w5 定义自定义块时必须逐块显式声明并与清单 §1.3 行为对齐。

### 自定义节点清单契约（w4/w5 共同遵守，命名冻结）

**自定义块（blockSpecs 增补）**：

| spec 键名 | content 形态 | props | 对应 IR kind | 说明 |
|---|---|---|---|---|
| `footnoteDef` | inline | footnoteId | footnoteDef | 块内 inline 可编辑，徽章渲染 |
| `htmlTable` | none | html(verbatim) | htmlTable | 只读装饰渲染 |
| `hr` | none | marker('---'/'***'/'___') | hr | 替代默认 divider（默认无 props） |
| `customImage` | none | src/alt/title/attrs/angleSrc | image | 装饰渲染+灯箱/右键菜单 |
| `equationBlock` | plain | — | equationBlock | LaTeX 原文为 text content（参考 math-block） |
| `pendingInsert` | 容器（children） | — | 无（AI 暂存） | 采纳前不进写盘 |
| `pendingBar` | none | — | 无 | 容器内操作条 |

**自定义 inline（inlineContentSpecs 增补）**：

| spec 键名 | content 形态 | props | 对应 IR kind |
|---|---|---|---|
| `footnoteRef` | none(atom) | footnoteId | footnoteRef |
| `wikiLink` | none(atom) | target/display/anchor | wikiLink |
| `citation` | none(atom) | raw | citation |
| `comment` | styled | — | comment |
| `inlineEquation` | none(atom) | latex | inlineEquation |
| `sup` / `sub` | styled | — | sup/sub |
| `lineBreak` | none(atom) | style/marker | hardBreak |

**保留默认**：paragraph/heading/quote/bulletListItem/numberedListItem/checkListItem/table/codeBlock(高亮方案 w6 定，可能整体替换为自定义)。inlineCode 用 PM 原生 code mark 还是原子 inline 由 w4 实证裁定（倾向原子 inline，字节精确）——裁定结果需报备主控。

`comment` 的 `styled` 内容承载含定界符的原始文本，适配层按内部纯文本重建 `IrCommentInline.raw`。这样注释仍与普通文本一样支持选区、逐字输入和删除，同时未编辑时继续走原文锚透传，编辑后由序列化器原样回写。
