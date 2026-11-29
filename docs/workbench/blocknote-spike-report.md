> Created: 2026-11-29 11:56 (UTC+8)

# BlockNote 0.57 基底能力实证报告（Lexical → TipTap 迁移 spike）

本文逐条回答架构契约《markdown-tiptap-migration-architecture.md》第六节的 15 个问题 + 第 16 问（React UI 挂载与语言/样式），全部结论以**实际运行代码**为依据。实证环境：纯 Node（vitest `environment: 'node'`，无 jsdom、无 document/window），BlockNote 0.57.0 + TipTap 3.35.1。

**复跑方式**：

```powershell
cd D:\Project\MultiChat-desk-tiptap
npx vitest run --config scratch/spike-blocknote/vitest.config.ts
```

最终一轮：**18 个测试文件、96 个用例全部通过**（含 4 个 probe 诊断文件）。源码证据在 `scratch/spike-blocknote/`，关键机制同时核实了 `node_modules/@blocknote/core/dist` 与 `@tiptap/core/dist` 的实际实现。

---

## 〇、三个全局性发现（先于逐条回答，影响所有 worker）

### 发现 A：`ServerBlockNoteEditor` 在 0.57 中不存在——普通 `BlockNoteEditor` 天然 headless

架构文档第六节第 1 问假设的 `ServerBlockNoteEditor` 在 `@blocknote/core` 0.57 的全部导出中不存在（types 与 dist 双向核实）。0.57 的设计是：**`BlockNoteEditor.create()` 本身即 headless**——构造函数向 TipTap 传 `element: null`（`dist/src-*.js` 编辑器构造段，`element: null` 硬编码在 `_tiptapOptions` 展开之后，不可被覆盖），`editor.headless` 初始为 `true`，`mount(el)` 后才置 `false`。TipTap v3 的 `editor.view` getter 在未挂载时返回一个 **proxy view**（`state`/`updateState`/`dispatch`/`composing` 等最小接口），事务分发经 `editor.dispatchTransaction` 正常工作。

**对迁移的影响**：harness 不需要 jsdom，`w4` 的 `markdown/harness/` 可以直接用 `BlockNoteEditor.create()`。

### 发现 B：headless 初始 EditorState 不含任何 PM 插件——harness 必须打 reconfigure 补丁

这是本次 spike 最重要的地面真相。TipTap v3 构造时 `EditorState.create({ doc, schema, selection })` **不带 plugins**；插件（history、inputRules、键盘快捷键、uniqueID 等 125 个）在 `createView()`（即 mount）时才通过 `state.reconfigure({ plugins: this.extensionManager.plugins })` 装配进 state（`@tiptap/core/dist/index.js` createView 实现）。后果：

- 裸 headless 下：`editor.undo()` 永远返回 `false`（history 插件不在 state 里，undoDepth 恒为 0）；inputRules/enter/backspace 键盘语义全都不存在。
- 文档 CRUD（`insertBlocks`/`updateBlock`/`removeBlocks`/`transact`）不依赖插件，正常工作。

**harness 解法（已实证）**：手动执行 mount 时的 reconfigure，把插件装进 state：

```ts
// scratch/spike-blocknote/helpers.ts —— enablePlugins(editor)
const tt = editor._tiptapEditor as unknown as { extensionManager: { plugins: unknown[] } }
const plugins = tt.extensionManager.plugins  // 实证 125 个
const reconfigured = tt.state.reconfigure({ plugins })
editor.prosemirrorView.updateState(reconfigured as never)
```

补丁后 `undoDepth` 正常增长、`editor.undo()` 返回 `true`、内容正确回滚（`probe-plugin-reconfigure.test.ts` 实证）。harness 的所有「编辑→undo→字节恢复」用例必须基于补丁后的编辑器，否则测的是假语义。

### 发现 C：两类 headless 不可用能力（涉及 DOM 的管道）

- `tt.commands.insertContent('字符串')` 抛 `[tiptap error]: there is no window object available`（字符串内容走 HTML 解析需要 `document`）；JSON 形式 `insertContent({ type: 'text', text })` 正常。
- `pasteHandler` 内的 `defaultPasteHandler()` 需要 document（`tryParseHTMLToBlocks` → DOM 解析）。**对迁移无影响**：项目的 markdown 序列化全自研，harness 不测默认粘贴管线；生产环境在浏览器里天然有 DOM。
- tsx 无法跑 spike：`@handlewithcare/prosemirror-inputrules` 是 ESM-only 包（exports 仅 `import` 条件），tsx 的 CJS 解析链报 `ERR_PACKAGE_PATH_NOT_EXPORTED`。**harness 必须用 vitest**（vite 的 ESM 解析正常）。

---

## 一、逐条回答

### Q1：headless 可用性 —— PASS（附发现 A/B/C 三个限定）

纯 Node 无 DOM 下完成：create + initialContent、insert/update/removeBlocks、onChange 订阅（`getChanges()` 正确报告 insert/update/delete 及块 id）、`editor.document` 读取、`transact` 事务、`undo/redo`（需发现 B 的补丁）、`_tiptapEditor` 逃生舱（JSON 插入）。jsdom **非必需**。

证据：`scratch/spike-blocknote/q01-headless.test.ts`（5 用例全过）、`probe-history.test.ts`、`probe-plugin-reconfigure.test.ts`。

### Q2：顶层块 id 稳定性 —— PASS（可依赖，但有两条铁律）

实证结果（`q02-id-stability.test.ts` 9 用例 + `q02b-id-split-merge.test.ts` 5 用例全过）：

| 操作 | id 行为 | 实证 |
|---|---|---|
| 块内输入文字 | id 不变 | PASS |
| `moveBlocksUp/Down` | id 不变 | PASS |
| undo/redo（编辑/删除/拆分） | id 原样恢复（含被删块的原 id） | PASS |
| ENTER 拆分段落（`tr.split(pos, 2)`） | **前半保留原 id，后半获得新 uuid** | PASS：`['blk-a','blk-b','ef9cf058-…','blk-c']` |
| 拖放（单事务内 slice 移动模拟） | **id 跟随块移动，不变** | PASS：`['blk-a','blk-c','blk-b']` |
| 复制粘贴副本（原块未删） | **副本保留相同 id——静默重复** | 实证：`['blk-a','blk-b','blk-b','blk-c']` |
| `insertBlocks` 显式传入已存在的 id | **不报错，静默产生重复 id** | 实证 |

两条铁律：

1. **id 不能作为唯一性假设**：uniqueID 插件的去重逻辑只覆盖「原位置已删除」的移动场景（源码 `getDefaultSlashMenuItems-*.js` uniqueID appendTransaction：`c.includes(o) && s.invert().mapResult(i).deleted` 才换新 id），复制粘贴产生的重复 id 不会被修正。脏块识别必须以 **id + 位置/内容** 联合判定，或在加载层保证初始 id 唯一后、通过 `getChanges()` 的类型（insert/update/delete）辅助消歧。
2. **拆分产生新 id 是自然语义**：ENTER 拆出的后半块是新块，本来就不该映射回 IR 原文锚——这与架构的 dirty 识别设计自洽（新块必然 dirty，无 rawText 可透传，走全序列化）。

id 生成机制：uuid（`generateID`，`__TEST_OPTIONS.mockID` 可在测试环境替换为自增）；首个默认空文档的段落块有 `initialBlockId` 特判，不影响显式传入的 id。`setIdAttribute` 选项控制是否同时写 HTML `id` 属性（`data-id` 恒有）。

**对迁移的影响**：架构第三章「脏块识别」方案成立——同 id 块 deep-equal 判 dirty、id 增删/顺序变化为 structuralChanges，但 deep-equal 比较器需能容忍 props 默认值回填差异，且必须处理重复 id 边界（建议 dirty 判定失败时保守标脏，宁多勿少）。

### Q3：custom inline content —— PASS（全部 7 种原子 inline 可行）

实证（`q03-inline-content.test.ts` 10 用例全过）：

- `createInlineContentSpec({ type, propSchema, content: 'none' })` 直接返回 spec 对象（**不是工厂函数**——与 `createBlockSpec` 的工厂语义不同，注意）；schema 经 `BlockNoteSchema.create({ blockSpecs, inlineContentSpecs, styleSpecs })` 合并默认 specs。
- PM 层原子性确认：`footnoteRef` 节点 spec 实证为 `{ inline: true, group: 'inline', atom: true, selectable: false, attrs: ['noteId'] }`。
- 段落混排 JSON 形态（BN 层）：`[{type:'text',text:'before ',styles:{}},{type:'footnoteRef',props:{noteId:'a'}},{type:'text',…}]`；PM 层对应 `attrs` 而非 `props`（`{type:'footnoteRef',attrs:{noteId:'a'}}`），props 默认值自动回填。
- **相邻原子、段首段尾紧贴文本无空白**全部保持（实证 `footnoteRef+footnoteRef+wikiLink` 三连、首尾 inlineEquation 夹文本）。
- `content:'styled'`（sup/sub）内部存 styled text 数组；`content:'plain'`（inlineCode 候选）内部存**裸字符串**：`{type:'inlineCodeAtom',props:{},content:'npm test'}`。
- JSON 往返无损：`document → JSON → initialContent` 后 props 完整。
- `insertInlineContent` API 可在光标处插入原子 inline。

**对迁移的影响**：footnoteRef/wikiLink/citation/comment/inlineEquation 走 `content:'none'` atom 方案成立；sup/sub 走 `content:'styled'`；inlineCode 走 `content:'plain'` 成立（字节精确、原子边界、内部不可编辑 markdown 语义——正合架构意图）。IR 适配层注意 BN json 用 `props`、PM json 用 `attrs` 的双形态。

### Q4：custom block —— PASS（5 类自定义块全部可行）

实证（`q04-custom-blocks.test.ts` 7 用例全过）：

- `createBlockSpec(config, implementation)` 返回**工厂函数**，调用 `factory()` 得 spec。`render` 在 headless 下用 stub 即可（NodeView 不实例化）。
- footnoteDef（`content:'inline'` + `props.noteId`）：块内可编辑 inline 富文本（含样式文本实证），`updateBlock` 改内容不动 props。
- htmlTable/image/equationBlock（`content:'none'` + props 承载 verbatim/语义）：JSON 形态 `{type, props:{…}, content: undefined}`。
- hr：`props.markerStyle` 在 PM attrs 层逐字往返（`---`/`___` 实证）。
- **重要附带发现**：`content:'plain'` 的块内容 BN json 是 `[{type:'text',text:'line1\nline2',styles:{}}]`——**换行直接内嵌 text 字符串**（无 hardBreak 节点），与 codeBlock/math-block 的需求天然吻合。
- `@blocknote/math-block` 的 `mathBlock` 实证参照：`content:'plain'` + preview 渲染（`createMathBlockConfig`/`createReactMathBlockSpec`），其依赖含 `katex@^0.18.9`。

**对迁移的影响**：架构第三章的块设计全部成立。`equationBlock` 建议采用 `content:'plain'`（latex 即块内纯文本）而非 props 存 latex——与 math-block 官方模式一致，且 IME/编辑语义更自然；此项交 w5 定稿。

### Q5：嵌套 children —— PASS，且 quote 有块级 children（**架构可简化**）

实证（`q05-nested-children.test.ts` 5 用例全过）：

- listItem 三层嵌套 round-trip 正常。
- **quote 可以有任意块级 children**：`{type:'quote',content:'…',children:[{type:'quote'},{type:'paragraph'}]}` 实证成立。PM 层机制：所有块共享 `blockContainer` 节点，children 是通用的第二个 child（`blockGroup`），不区分块类型——schema 层无任何限制。
- `nestBlock/unnestBlock` 程序化缩进正常。

**对迁移的影响（重要）**：架构第三章「嵌套引用/多段引用」的决策（多段 quote 拆成相邻 quote 块 + composite group）**可以重新评估**。既然 quote 原生支持块级 children，`> line1\n>\n> line2` 的多段引用可以映射为单个 quote 块 + children 段落，或 quote 嵌套 quote。这会消除架构中「唯一的非 1:1 残留」。但需注意：**markdown 多段引用的语义边界**（空行分隔的段落在源文中是同一块还是相邻块）与 BlockNote children 的映射仍需 w2/w4 联合定稿；本 spike 只确认 schema 能力可行，交互语义（ENTER 在 quote 内是 split 还是 into-children）由 quote 的 `experimental_keyboard` 决定，默认值与段落相同（split）。建议主控裁决是否修订架构决策。

### Q6：输入规则注入 —— PASS（双通道均可用，优先级可控）

实证（`q06-input-rules.test.ts` 5 用例全过，用 handleTextInput 逐字符模拟真实输入）：

- **内置规则存在且默认启用**：输入 `# ` 段落即时转 heading（`level:1`）——注意：这意味着项目自研规则必须与内置规则**竞争或禁用**。
- **通道一（推荐）**：`createExtension({ key, inputRules: [{ find, replace }] })` + `extensions: [...]` 传入 create。`replace` 返回 `PartialBlock` 时整块转换（实证 `$$` → 块替换生效）。`find` 正则按 handlewithcare 语义匹配（输入触发时 match 的是已输入文本与当前字符）。
- **通道二**：`_tiptapOptions.extensions` 注入原生 TipTap 扩展——**实证进入 extensionManager**（`spikeTiptapExt` 在列），且 `priority: 1000` 的自定义 InputRule **抢赢了内置 `#` 标题规则**（实证输入 `# ` 后文档为 paragraph + `BLOCKED## ` 文本而非 heading）。
- 排序机制（源码实证）：`getTiptapExtensions()` 收集每个 BlockNote 扩展的 inputRules 按**扩展 priority 分组降序**装入单一 `blocknote-input-rules` 插件；扩展 priority 由 `runsBefore` 拓扑决定；`_tiptapOptions.extensions` 的原生 tiptap 扩展走 tiptap 自身 priority 排序（高 priority 先执行，覆盖内置）。**禁用内置规则**可用 `disableExtensions: string[]`（按扩展 key）。

**对迁移的影响**：架构第四章成立。建议主通道用 `createExtension inputRules`（语义块级转换，replace 直接产出 PartialBlock）；需要精细事务控制或排除条件时用 `_tiptapOptions` 高 priority 原生规则抢占。内置 markdown 规则族（#/列表/引用等）必须评估：项目清单要求的行为与内置规则的差异点（如 `#`后无空格不触发、`---` 行尾行为）需逐条对齐，必要时 `disableExtensions` 或高优先级覆盖。

### Q7：粘贴拦截 —— PASS（但协议与清单 §1.3 的 Lexical 形态不同，需重新设计互让）

实证（`q07-paste-chain.test.ts` 5 用例全过 + prosemirror-view 源码核实）：

- BlockNote 0.57 的粘贴入口是 **`handleDOMEvents.paste` 插件**（`pasteFromClipboard`），它**无条件 `preventDefault()`** 然后调用 `pasteHandler` 选项（默认值为 `defaultPasteHandler`）。PM 的 `runCustomHandler` 语义：`handler(view, event) || event.defaultPrevented`——**preventDefault 已调用即视为已处理，后续插件与 PM 内置 paste 全部不再执行**。
- 推论：**`_tiptapOptions.editorProps.handlePaste` 和各插件的 `handlePaste` prop 在默认配置下是死代码**（pasteFromClipboard 已消费事件）。但 `someProp` 查找顺序实证为 **editorProps(_props) → directPlugins → state.plugins**，因此在 `_tiptapOptions.editorProps.handleDOMEvents.paste` 注册的 DOM 处理器优先级高于 pasteFromClipboard 插件，可以先拦截（返回 true 或 preventDefault 后 BlockNote 管线不再执行）。
- `pasteHandler` 签名实证：`({ event, editor, defaultPasteHandler }) => boolean | undefined`，选择性接管协议可行（实证含 `$$` 接管、否则 delegate 分支）。

**对迁移的影响**：项目四条粘贴链（图片文件/$$ 文本/脚注引文注释/裸链接）应**全部实现于单个 `pasteHandler` 函数内**，内部按清单顺序依次判定，都不命中时调用 `defaultPasteHandler()` 放行默认（HTML 管线兜底）。互让协议从「多处理器 return false 链式放行」变为「单函数内顺序判定」——更简单，但失去了分插件注册的模块化。备选：`_tiptapOptions.editorProps.handleDOMEvents.paste` 注册最高优先级 DOM 处理器做前置拦截。推荐前者。

### Q8：表格 —— PASS

实证（`q08-table.test.ts` 7 用例全过）：

- JSON 形态：`{ type:'table', content:{ type:'tableContent', rows:[{ cells:[...] }], columnWidths? } }`；cell 内容为 inline（styled text 数组实证）。
- PM 层：`blockContainer > table > tableRow > tableCell > tableParagraph`——注意单元格内是 **`tableParagraph` 节点**而非裸 inline，序列化适配需下钻一层。
- `columnWidths: [120, undefined, 200]` round-trip（undefined 序列化为 null）——与清单「colWidths 不回写 markdown」一致，仅视觉态。
- 行列增删无专用高层 API，`updateBlock` 整体替换 `content.rows` 实证可行；tiptap 扩展实证存在 `tableHandles`、`table-keyboard-delete`、`table`（prosemirror-tables 体系，行列命令可经 `_tiptapEditor.commands` 调用）。

**对迁移的影响**：架构第三章表格决策成立。适配层注意 tableParagraph 下钻；行列操作 UI 可直接用内置 tableHandles 或自研菜单调 prosemirror-tables 命令。

### Q9：slash 菜单/侧菜单自定义 —— PASS

实证（`q09-slash-menu.test.ts` 5 用例全过）：

- `getDefaultSlashMenuItems(editor)` 返回默认项数组（heading/list/table/quote/code/divider 等），item 形态为 plain object（`key`/`title`/`onItemClick` 等）。
- `insertOrUpdateBlockForSlashMenu` 导出可用，自定义项插入块的标准助手。
- React 侧另有 `getDefaultReactSlashMenuItems`（带图标）。
- 自定义方式：`SuggestionMenuController` 的 `getItems` prop 完全控制项集（实证类型签名），可以追加/替换/过滤；按块类型配置可通过自定义 getItems 实现（query 过滤由 `filterSuggestionItems` 助手支持）。
- `sideMenu` 选项存在于 editor options。

**对迁移的影响**：slash 菜单是清单确认的缺口增强，机制完全可用；项目自定义块（公式/脚注/图片等）各注册一个 slash item 即可。

### Q10：`editor.document` ↔ PM 文档对应 + 逃生舱 —— PASS

实证（`q10-12-14-misc.test.ts` q10 部分 3 用例全过）：

- 顶层结构：`doc > blockGroup > blockContainer[]`，**每个 blockContainer 一一对应一个顶层块**，`attrs.id` 即块 id；块类型是 blockContainer 第一个 child 的节点类型（`heading`/`paragraph`/自定义类型），props 在该节点的 attrs。
- children 块在 blockContainer 的第二个 child（`blockGroup`）里递归。
- `_tiptapEditor` 逃生舱完整暴露：`state`/`schema`/`commands`/`extensionManager`；`editor.pmSchema` 节点名实证含 `blockContainer`/`blockGroup`/`paragraph`/`hardBreak` 等。

**对迁移的影响**：`diffTopLevelBlocks` 可以直接遍历 `editor.document`（BN 层快照，带缓存引用相等性），无需 PM 层遍历。需要精确位置/事务操作时走 `_tiptapEditor`。

### Q11：多块选择、拖拽 —— PASS

实证（`q11-multiselect-drag.test.ts` 5 用例全过）：

- `setSelection(blockA, blockC)` 跨块选择 headless 可用，`getSelection().blocks` 返回完整块数组。
- 拖拽基础设施在扩展列表中（drag/side/drop 相关 key 实证存在）；拖拽手柄开箱即用（react 侧 SideMenu）。
- 拖拽的 id 行为见 Q2 表格：移动保 id，复制留重复 id。

### Q12：hardBreak/软换行 —— PASS（双形态实证，IR 映射关键结论）

实证（`q10-12-14-misc.test.ts` q12 部分）：

- **inline 内容块的换行节点是 `hardBreak`**：`insertInlineContent('\ntail')` 实证产出 `[{type:'text',text:'x'},{type:'hardBreak'},{type:'text',text:'tail'}]`。
- initialContent 的 text 内裸 `\n` **可以进文档**（json 实证保留），但这不是编辑语义（用户 Shift+Enter 产生的是 hardBreak 节点）——**IR 适配层必须把 `\n`（软换行）双向映射为 hardBreak 节点**，不能把裸 `\n` 留在 text 里依赖往返（加载时可行但编辑后形态不统一）。
- **plain 内容块（代码块/公式块）相反**：`\n` 就是 text 字符串内的裸字符，无 hardBreak 概念。
- Shift+Enter 行为由块的 `experimental_keyboard` 决定：`shiftEnter` 默认 `"line-break"`（插入 hardBreak；plain 块插入 `\n` 字符）；`enter` 默认 `"split"`。`enter: "line-break"` 时 Shift-Enter 与 Enter 相同。键盘配置类型定义见 `schema/blocks/keyboard.d.ts`（split/into-children/line-break/splitKeepsType/emptyEnterResets 等全套语义，w5 自定义块必读）。

**对迁移的影响**：IR 契约「`text` 内 `\n` 为软换行语义」与 BN 模型的映射确定为：IR `\n` ↔ hardBreak 节点（inline 块）；`\n` 裸字符（plain 块）。hardBreak 的 `style`（spaces/backslash/soft）区分在 PM 层无对应物——hardBreak 是内置节点无 attrs。若需区分导出形态（两空格/反斜杠/裸换行），可选：① 序列化时统一按段落行尾语境决定（导入时记录进 IR，编辑过的块归一为某一种——属于 B 类形态归一）；② 自定义 hardBreak 替代节点。建议 w4/w2 联合裁决，倾向 ①（与清单 B 类归一性质一致）。

### Q13：自定义 mark（批注）—— PASS（机制契合，重叠约束需知晓）

实证（`q13-custom-marks.test.ts` 6 用例全过 + `probe-mark-value.test.ts`）：

- `createStyleSpec({ type:'annotation', propSchema:'string' }, impl)` 创建 string 值 style；PM 层成为**真 mark**（`pmSchema.marks` 实证含 `annotation`），值存 `attrs.stringValue`（注意：固定属性名，非 type 名）；BN json 层呈现为 `styles: { annotation: 'ann-123' }`。
- 程序化 `tr.addMark(from, to, markType.create({ stringValue }))` 区间投影实证可行——正是批注系统的消费形态。
- **同类型 mark 不重叠约束实证**：两段不同 id 的 annotation 重叠时，后加者**覆盖**重叠区（`ann-A` 1-6 + `ann-B` 4-9 → 重叠区全归 `ann-B`）；同 id 相邻两段**自动合并**为连续区间。
- 同段内多个不相交 annotation 共存正常。

**对迁移的影响**：批注从 Lexical MarkNode 迁移到 PM mark 反而更贴语义（mark 天然是文本区间属性）。但重叠覆盖约束意味着**嵌套/交叠批注**（若现有批注系统允许）无法同类型共存——需查 `WorkbenchAnnotationPlugin` 是否允许交叠批注：若允许，需每批注实例独立 mark 类型或降级为 decoration 层实现（此项列入 w6/主控精读清单，架构文档附录已标注该文件需精读）。文本坐标注意 PM 结构偏移（首文本起点 pos=3：doc/blockGroup/blockContainer/paragraph 各 1）。

### Q14：readonly/editable 切换 —— PASS

实证：`editor.isEditable = false` headless 生效（`editable` 扩展机制，tiptap extension 实证在列）；只读状态下**程序化 updateBlock 仍可执行**——正是 workbenchDocLease 只读投影所需语义（主控投影内容进只读编辑器，用户输入被拦截）。`BlockNoteViewRaw` 另有 `editable` prop。

### Q15：样式体系 —— PASS

实证（`q15-16-ui-i18n.test.ts` q15 部分）：

- 主题变量体系：`.bn-root` 上 `--bn-colors-editor-text/background/menu-*/hovered-*/highlights-*` + `--bn-font-family` + `--bn-border-radius/shadow/border` 全套 CSS 变量（core 与 react 的 style.css 实证），暗色经 `.bn-root[data-color-scheme=dark]` 覆盖。
- `defaultStyles: false` 关闭默认字体与元素 reset（`bn-default-styles` class 不挂）。
- `domAttributes.editor.class` 注入自定义 class 实证进了 editorProps attributes。
- `theme` prop（light/dark）+ `data-color-scheme` 机制。

**对迁移的影响**：DESIGN.md token 映射到 `--bn-*` 变量即可控制菜单/浮层/手柄外观；编辑器本体排版样式（标题/引用/列表字号间距）走自定义 CSS 覆盖 `.bn-block-content[data-content-type=…]`——与现有 PlaygroundEditorTheme 思路一致，`defaultStyles` 建议保留 true 再叠加覆盖，或 false 后全量自定（w4 装配时定）。

### Q16（附加）：slash/side menu/formatting toolbar 挂载方式与中文/样式替换 —— PASS

实证（`q15-16-ui-i18n.test.ts` q16 部分）：

- **0.57 重大命名差异**：`BlockNoteView` **不存在**于导出——0.57 的主组件是 **`BlockNoteViewRaw`**（另有 `BlockNoteViewEditor` 渲染 contentEditable 本体、`BlockNoteDefaultUI` 渲染默认浮层组）。旧教程全部过时。
- 默认 UI 件独立开关（`BlockNoteDefaultUIProps` 类型实证）：`formattingToolbar`/`slashMenu`/`sideMenu`/`linkToolbar`/`filePanel`/`tableHandles`/`emojiPicker`/`comments`/`attributionTooltip` 各自 boolean；`portalElements` 控制浮层 portal 目标。
- 自定义/替换：`children` 插槽挂 `FormattingToolbarController`（`formattingToolbar` FC prop 整体替换）/`SideMenuController`（`sideMenu` FC prop）/`SuggestionMenuController`（`getItems`/`suggestionMenuComponent`/`triggerCharacter`）——**triggerCharacter 机制意味着双链 `[[`、`@` typeahead 可以复用同一基础设施**。
- 中文：`@blocknote/core/locales` 导出 `zh`（简体）/`zh-tw` 等 25 个 locale（实证加载，`zh` dictionary 结构完整）；`dictionary` 选项浅合并——实证 zh 基础上覆盖 `slash_menu.paragraph` 为「正文段落」生效。与 DESIGN.md 文案规范一致，可以逐键覆盖。
- `@blocknote/react` 在纯 Node 下**模块级 import 无错**（不渲染为前提）。

**对迁移的影响**：React 装配骨架确定——`useCreateBlockNote` 建 editor，`BlockNoteViewRaw` + 按需关闭默认 UI + children 挂自定义 Controller。格式化工具栏与项目现有 FloatingToolbarChrome 的复用策略：建议先关闭内置 formattingToolbar，用 Controller 的自定 FC 桥接现有 Chrome 组件（w6 定）。

---

## 二、推荐落地配置（BlockNoteEditor.create 骨架）

```ts
// markdown/MarkdownEditor.tsx 装配骨架（w4 参考，非最终代码）
import { BlockNoteEditor, BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs, defaultStyleSpecs } from '@blocknote/core'
import { zh } from '@blocknote/core/locales'

const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    // w5 自定义块：footnoteDef(inline)/htmlTable(none+verbatim props)/hr(props.markerStyle)
    // customImage(none+props)/equationBlock(plain,参考 math-block)/pendingInsert/pendingBar
    footnoteDef: footnoteDefSpec(),
    htmlTable: htmlTableSpec(),
    hr: hrSpec(),
    customImage: imageSpec(),
    equationBlock: equationSpec(),
    // 注意：默认 divider 无 markerStyle，项目需要 props 版 hr；默认 codeBlock 是否保留由 w5 定
  },
  inlineContentSpecs: {
    ...defaultInlineContentSpecs,
    // 原子 inline（content:'none'）：footnoteRef/wikiLink/citation/comment/inlineEquation
    // sup/sub（content:'styled'）；inlineCode 候选（content:'plain'）
    footnoteRef: footnoteRefSpec,
    wikiLink: wikiLinkSpec,
    citation: citationSpec,
    comment: commentSpec,
    inlineEquation: inlineEquationSpec,
    sup: supSpec,
    sub: subSpec,
  },
  styleSpecs: {
    ...defaultStyleSpecs,
    annotation: annotationStyleSpec, // string propSchema，attrs.stringValue 存批注 id
  },
})

const editor = BlockNoteEditor.create({
  schema,
  initialContent: irToBlockNoteJson(irBlocks), // w2/w4 适配层产物；id 必须唯一（重复 id 无防护）
  dictionary: {
    ...zh,
    // slash_menu 等逐键覆盖为项目文案（浅合并实证生效）
  } as never,
  // 输入规则主通道：createExtension inputRules（按清单 §1.3 顺序，每条一个 find/replace）
  extensions: [
    markdownInputRulesExtension,   // key: 'mcMarkdownInputRules'，内含清单全部 transformer 等价规则
  ],
  // 精细控制/优先级抢占通道：原生 tiptap 扩展（priority 高时先执行，实证可压内置规则）
  _tiptapOptions: {
    extensions: [/* 高 priority 抢占规则、自定义 PM 插件 */],
    editorProps: {
      // 可选：handleDOMEvents.paste 前置拦截（someProp 顺序实证优先级最高）
    },
  } as never,
  // 粘贴主通道：单函数内顺序判定，全部不命中走 defaultPasteHandler
  pasteHandler: ({ event, editor, defaultPasteHandler }) => {
    // ① 图片文件 ② $$ 文本 ③ 脚注/引文/注释 ④ 裸链接 —— 清单 §1.3 顺序
    if (handleImagePaste(event, editor)) return true
    if (handleEquationPaste(event, editor)) return true
    if (handleFootnoteCitationPaste(event, editor)) return true
    if (handleBareLinkPaste(event, editor)) return true
    return defaultPasteHandler()
  },
  defaultStyles: true,   // 或 false + 全量自定（w4 定）；主题经 .bn-root CSS 变量映射 DESIGN.md token
  trailingBlock: true,
  animations: false,     // 桌面编辑器建议关动画减少干扰（可选）
})

// harness 专用补丁（生产环境不需要）：headless 下手动装配 PM 插件
// 见 scratch/spike-blocknote/helpers.ts enablePlugins()
```

React 侧（`BlockNoteViewRaw`）：

```tsx
<BlockNoteViewRaw editor={editor} theme="light" editable={!readonly}
  formattingToolbar={false} slashMenu={false} sideMenu={false}  // 默认 UI 全关，走自定义
>
  <SuggestionMenuController triggerCharacter="/" getItems={customSlashItems} />
  {/* 双链/脚注 typeahead 可复用同机制：triggerCharacter / shouldOpen 自定义 */}
  <SideMenuController sideMenu={CustomSideMenu} />
  <FormattingToolbarController formattingToolbar={WorkbenchFloatingToolbarBridge} />
</BlockNoteViewRaw>
```

---

## 三、遗留风险与转交事项

1. **多段引用方案可简化**：quote 支持块级 children 后，架构第三章的「拆成相邻 quote 块 + composite group」决策应重新评估（见 Q5）——转主控裁决，若修订需同步架构文档。
2. **hardBreak 导出形态**：hardBreak 节点无 attrs，spaces/backslash/soft 三形态的区分无法在节点上携带——w2/w4 联合裁决（建议编辑后归一为裸 `\n` 软换行，属 B 类归一）。
3. **交叠批注**：PM 同类型 mark 不重叠（后加覆盖），需精读 `WorkbenchAnnotationPlugin` 确认现状是否允许交叠批注；若允许则需替代设计。
4. **内置输入规则的对齐审计**：内置 markdown 规则（#/列表/引用/hr/表格等）与清单 §1.1 的触发条件存在细节差异（如 `#` 无空格、`- []`、行尾 `---` 行为），w6 需逐条比对并决定禁用/覆盖清单。
5. **initialBlockId 特判**：默认空文档首块 id 为 `initialBlockId`，导入路径显式传 id 不受影响，但 harness 构造空文档对照实验时注意。
6. **IME/真实拖拽/真实粘贴板**不在 headless 覆盖范围，沿用清单附录的人工验收三项。
7. **`replaceDocument` 公开 API 不存在**：全量替换（外部文件重载/源码模式切回）的官方路径是重建编辑器或 `transact(tr => tr.replaceWith(0, tr.doc.content.size, newDocContent))` + `addToHistory:false` meta（versioning 扩展实证用法）；w4 装配层需封装 `replaceDocumentBlocks(blocks)` 助手。

---

## 附：实证文件清单

| 文件 | 覆盖问题 | 用例数 |
|---|---|---|
| `scratch/spike-blocknote/q01-headless.test.ts` | Q1 | 5 |
| `scratch/spike-blocknote/q02-id-stability.test.ts` | Q2 | 9 |
| `scratch/spike-blocknote/q02b-id-split-merge.test.ts` | Q2（拆分/合并/拖放/复制/undo） | 5 |
| `scratch/spike-blocknote/q03-inline-content.test.ts` | Q3 | 10 |
| `scratch/spike-blocknote/q04-custom-blocks.test.ts` | Q4（含 plain 换行附带发现） | 7 |
| `scratch/spike-blocknote/q05-nested-children.test.ts` | Q5 | 5 |
| `scratch/spike-blocknote/q06-input-rules.test.ts` | Q6 | 5 |
| `scratch/spike-blocknote/q07-paste-chain.test.ts` | Q7 | 5 |
| `scratch/spike-blocknote/q08-table.test.ts` | Q8 | 7 |
| `scratch/spike-blocknote/q09-slash-menu.test.ts` | Q9 | 5 |
| `scratch/spike-blocknote/q10-12-14-misc.test.ts` | Q10/Q12/Q14 | 9 |
| `scratch/spike-blocknote/q11-multiselect-drag.test.ts` | Q11 | 5 |
| `scratch/spike-blocknote/q13-custom-marks.test.ts` | Q13 | 6 |
| `scratch/spike-blocknote/q15-16-ui-i18n.test.ts` | Q15/Q16 | 9 |
| `scratch/spike-blocknote/helpers.ts` | enablePlugins 补丁（harness 必需品） | — |
| `scratch/spike-blocknote/probe-history.test.ts` 等 4 个 probe | 发现 B/C 与边界诊断 | 5 |

