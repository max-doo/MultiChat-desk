> Created: 2026-11-29 09:44 (UTC+8)

# Markdown 编辑功能清单与迁移验收基准（Lexical → TipTap）

本文档是 markdown 编辑内核从 Lexical 0.53 迁移到 TipTap 的**验收依据**。所有条目均经源码核实，保真类条目附实证证据。阅读顺序建议：先看第二章「保真契约」理解机制底线，再用第一章总表逐条验收。

**实证方法说明**：除代码核对外，本次梳理使用了两套实证手段——

1. **Node harness 直测**（`scratch/markdown-inventory/`）：用 esbuild 把仓库真实源码（`markdownSourceMap.ts`、`MarkdownSyncPlugin.tsx` 的全部 transformer 与自定义节点类）打包进 Node 环境，以 lexical 核心无头模式跑「载入 → 组装 → diff」与「编辑 → 组装 → diff」。语料在 `scratch/markdown-inventory/corpus/`，结果在 `fidelity-results.json`、`lossy-probe.json`。
2. **CDP 端到端验证**（`scratch/markdown-inventory/cdp-e2e.js`，端口 9223 的 dev 实例）：经 `window.__workbenchStore` DEV 钩子驱动真实应用，覆盖打开/切换/编辑/自动保存/外部重载全链路。

两者的关键结论一致，相互印证。以下凡标「实证」的结论均来自上述输出文件，可复跑。

---

## 一、功能清单总表

按功能域分组。优先级含义：**P0** 迁移底线必须保留（含保真契约）；**P1** 重要功能，缺失即回退；**P2** 可接受细微差异但需记录在案。

### 1.1 Markdown 语法覆盖（标准语法）

| 功能 | 触发方式 | 预期行为 | 边界情况 | 验证方法 | 迁移风险点 | 优先级 |
|---|---|---|---|---|---|---|
| ATX 标题 H1-H6 | 输入 `#`+空格即时转换；工具栏下拉；`##`~`######` | 行首 `#` + 空格触发逐级标题；`#`后无空格不触发（`#无空格` 实证保持文本） | 行内 `##` 不触发；导入时 `# 标题 #` 尾部 `#` 保留为文本 | 手动输入/CDP；语料 `atx-no-space` | 输入规则的触发时机与 `$` 截断语义 | P0 |
| Setext 标题 | 无（不识别） | **`标题\n===`/`---` 不识别为标题**：harness 实证导入为单个普通段落（两行都是字面文本），因此重导出原样保留、字节无损 | `---` 形态与水平线冲突时按水平线处理（`---` 独占行是 HR 语法）；用户视角的「标题」在编辑器内无标题样式、不进大纲 | 语料 `setext-h1/h2`（harness 实测顶层节点类型为 paragraph） | 已识别为**不支持语法**——迁移后若 TipTap 默认识别 Setext 反而是行为扩大，验收需按现状对齐 | P2 |
| 粗体/斜体/删除线/行内代码/高亮 | 输入 `**` `*` `~~` `` ` `` `==`；Ctrl+B/I；工具栏；浮动工具栏 | 实时格式转换；导出对应标记 | `_斜体_` 导入识别但导出归一为 `*斜体*`（有损）；`**粗体_嵌套_**` 内 `_` 被转义（有损） | 语料 `italic-underscore` `bold-with-underscore` | 输入规则触发字符集；导出归一化 | P0 |
| 上标/下标 | 输入 `<sup>x</sup>`/`<sub>x</sub>`；工具栏下拉 | 行内 HTML 语法双向转换，触发字符 `>` | 仅单行 `[^<]+`；其他行内 HTML（`<u>` `<span>` `<br>`）不识别且导出被 `&#60;` 转义破坏（有损，实证） | 语料 `inline-html-sub-script` | 自定义 transformer，迁移需重写 | P1 |
| 无序/有序/待办列表 | 输入 `-`/`*`/`+`/`1.`/`[ ]`/`[x]`+空格；工具栏；`+`菜单；Tab/Shift+Tab 缩进 | 即时转换；嵌套用 4 空格导出；checklist `- [ ]`/`- [x]` | 纯 `-`/`*`/`+` 列表各自无损；**混合标记列表导出归一为该列表最后一项的标记**（实证：`- a\n* b`→全 `*`，`* a\n- b`→全 `-`，三列交叉验证一致）；缩进 2 空格/Tab 归一为 4 空格（有损）；`[X]` 大写归一为小写；`- []` 被误识别为 `- [ ]`；松散列表导出变紧凑（有损）；有序列表非 1 起始导入后保持原序号（实证 OK） | 语料 `nested-list-*` `mixed-list-markers` `loose-list` `tab-indent-list` | 列表缩进/标记归一化是导出行为，TipTap 需对齐验收口径 | P0 |
| 引用块 | 输入 `>`+空格；工具栏；`+`菜单 | 即时转换；**勘误：`>`后无空格不识别**（QUOTE_REGEX=/^>\s/ 要求空白，`>x` 导入为普通文本，无损仅靠透传）；嵌套引用 `> >` 在 Lexical 无结构嵌套（内层 `>` 为字面文本并入），字节上保留 | 空引用行 `>` 导出为 `> >`（有损）；引用内列表保留 | 语料 `quote-empty-line` | 空行归一化 | P0 |
| 代码块 | 输入 ```+语言；工具栏；`+`菜单 | 围栏 ``` 语言标记；Prism 高亮；单行围栏识别 | `~~~` 波浪线围栏**不识别**（导入当普通文本，编辑后重导出被 `\~` 转义破坏，实证有损）；闭合围栏允许尾随空格（扫描器专门兼容）；**勘误：缩进代码块（4 空格）不识别**（@lexical/markdown 无缩进代码块语义，导入为普通段落，无损仅靠透传）；围栏后额外 info 字符串保留 | 语料 `fence-tilde` `fence-4backtick` `indent-code-block` | 波浪线围栏是明确有损项；高亮是独立插件 | P0 |
| GFM 表格 | 输入 `\| a \| b \|`；工具栏插入 3×3；`+`菜单 | 管道表格双向转换；分隔行标记表头；单元格内 markdown 递归解析；导出 `\n` → `\\n` | 列数不齐的行导出被拆成独立表格（有损）；无前导 `\|` 的非规范表格可识别；单元格内 `\|` 转义与 `` `a\|b` `` 导出混乱（实证有损）；表格列宽 `colWidths` 不写回 markdown（仅视觉） | 语料 `table-uneven` `table-escape-pipe` | 表格是交互重灾区（见 §1.3 表格族） | P0 |
| 水平分割线 | 输入 `---`/`***`/`___`；工具栏；`+`菜单 | 三种标记各自保真（自定义节点存 `markerStyle`，实证全部 OK）；经输入规则新插入的无标记来源时导出 `***` | 行尾 `---` 输入触发时：若已在文档末尾则段前插入而非替换当前行（对齐 playground，光标不被困死） | 语料 `hr-dash/star/underscore` | 自定义节点 `WorkbenchHorizontalRuleNode` + `triggerOnEnter` | P0 |
| 图片 | `![alt](src)`；粘贴/拖拽图片文件；工具栏插入；`+`菜单 | 块级装饰节点；支持 alt/title/`<尖括号路径>`/`{pandoc 属性}`；导出：`title` 内 `"` 转义 `\"`，`{attrs}` 原样回写，含空格路径有 title 时恢复尖括号 | 含空格路径**无** title 时导出丢尖括号变无效语法（有损，实证 `image-angle`）；空图片 `![]()` 导入当文本且重导出被转义（有损） | 语料 `image-title/angle/attrs/empty` | IMAGE 正则与导出规则都是自定义的 | P0 |
| 链接 | `[text](url)`；裸 URL 自动识别；工具栏弹层 | 文本链接 + AutoLink 裸链；裸链文本与地址一致时导出最短形态；否则 `[text](url)` 且 url 内 `\()` 转义 | 参考式链接 `[text][id]` **不识别**且导出被 `&#91;` 转义破坏（有损）；`<https://...>` 自动链接语法不识别（有损）；本地文件链接经 `normalizeWorkbenchLocalFileLink` 归一 | 语料 `ref-link` `autolink-brackets` `bare-url` | 自定义 `WORKBENCH_LINK_TRANSFORMER`/`BARE_LINK_TRANSFORMER` | P0 |
| HTML 表格 `<table>` | 导入识别（代码围栏外） | 整块 HTML 表格渲染为装饰节点、单元格可编辑（编辑产物经白名单清洗写回 HTML 原文，rowspan/colspan 保留），导出原样 HTML；hex 标记内嵌编码（`@@MC_WORKBENCH_HTML_TABLE_V1:`）保证单行化导入 | `</table>` 同行有尾随内容则不当 HTML 表格；围栏内不识别；其他块级 HTML（`<div>`）不识别且重导出被 `&#60;` 破坏（有损） | 语料 corpus-full 含 HTML 表格；`html-block-div` | 整套 hex 标记管道是自定义核心机制 | P0 |
| 行内 HTML（除 sup/sub） | 无 | **不识别**：`<u>` `<span>` `<br>` 导入为纯文本，重导出时 `<` 被转义为 `&#60;`（明确有损，实证） | 未编辑时靠 source map 透传保真——这是「不编辑零变化」的价值所在 | 语料 `inline-html-span/u/br` | 已知最大类有损项，迁移后**不得扩大** | P0（维持现状） |
| HTML 注释 | 输入 `<!-- x -->` | 行内/独占行注释识别为弱化样式的可编辑 Comment 节点，可按普通文本逐字选中和编辑，导出 verbatim 保真 | 多行块注释 `<!--\nx\n-->` 不识别（首行变文本被转义，有损）；触发字符 `>` | 语料 `html-comment-inline/block` `html-block-comment-multi` | 自定义 transformer | P1 |
| 转义字符 | `\`+标点 | `\*` 等转义导入正确；孤立 `\` 行尾作硬换行保留 | `\|` 在表格内导出行为混乱（见表格行） | 语料 `escape-star` | — | P1 |
| 硬换行 | 行尾两空格 / `\` | 两种形态导入均保留为换行节点且导出回同一形态（实证 OK） | — | 语料 `hardbreak-spaces/backslash` | — | P0 |
| 段落 | 默认 | 多行段落（软换行）导入后保持多行；导出保持换行 | 连续 3+ 空行归一为 1 个空行（有损，实证 `multiple-blank-lines`）——但未编辑时透传保真 | 语料 `para-multi-line` `multiple-blank-lines` | Lexical 段落模型中软换行在段落内部，非块级概念 | P0 |

### 1.2 Markdown 语法覆盖（项目扩展语法）

| 功能 | 触发方式 | 预期行为 | 边界情况 | 验证方法 | 迁移风险点 | 优先级 |
|---|---|---|---|---|---|---|
| 行内公式 `$...$` | 输入 `$` 配对自动转换；粘贴 | `$` 内不含 `$$`/换行/首尾空格时转装饰节点，KaTeX 渲染，导出 `$x$` | `$5 价格` 不误判（实证 OK）；未闭合 `$` 不转换；公式内容 trim | 语料 `dollar-mixed` | 触发正则含 lookbehind | P0 |
| 行间公式 `$$...$$` | 输入/粘贴/工具栏/`+`菜单/源码工具栏 | 块级装饰节点，KaTeX 渲染，导出 `$$\n内容\n$$`；**勘误：单行 `$$x$$` 不识别**（multiline transformer 的 regExpEnd 要求尾部 `$$` 独占行，单行形态导入为普通段落，无损仅靠透传） | 粘贴含 `$$` 文本走专用管线（`splitEquationPaste`）保 LaTeX 逐字符——绕过 markdown 导入避免反斜杠与行尾 `\` 被 CommonMark 语义吃掉；行尾奇数 `\` 剥一个防 KaTeX ParseError；未闭合 `$$` 粘贴放行默认 | 语料 `equation-single-line/multiline`；CDP 粘贴 | 粘贴管线是三条自定义 paste 链之一，时序敏感 | P0 |
| 公式编辑交互 | 双击/工具栏 | `WorkbenchEquationEditor` 弹层编辑 LaTeX，IME 组合中不误提交；空公式上删除键删节点 | — | 手动 | 弹层与节点联动 | P1 |
| 脚注引用 `[^id]` | 输入 `[^id]` 自动转换（触发字符 `]`） | 行内装饰节点显示引用序号徽章；悬停显示定义内容浮层；点击定位定义并闪烁 1.2s | 排除 `[^id]:`（定义前缀，正则 `(?!:)`）；id 不含空白/`]`/`:`；重复引用同一 id 共用定义 | 语料 corpus-full；手动悬停 | 定义/引用双节点族 + 编号引擎 | P0 |
| 脚注定义 `[^id]: 内容` | 输入行首 `[^id]:`+空格即时转换；工具栏「插入脚注」自动分配编号 | 块级 Element 节点带序号徽章，内部保留完整行内富文本编辑；导出 `[^id]: 内容`，空定义导出 `[^id]:` | 手动输入转换时若同 id 定义已存在则不转换（防重复）；多行延续定义 `[^a]: x\n    延续` 的延续行被解析为独立段落（有损，实证）；定义内容内可再含引用；编号 = 现有纯数字最大值+1 且跳过占用；扫描跳过 frontmatter/围栏/行内代码 | 语料 `footnote-multiline-def`；手动 | 定义行与段落的多行归属是 source map 敏感区 | P0 |
| 双链 `[[target]]`/`[[target\|display]]` | 输入 `[[` 或 `@` 触发 typeahead 文件菜单；文件树拖拽入编辑器；直接输入完整语法 | 装饰节点芯片显示；**显示名与默认（去扩展名文件名）一致时省略 `\|display` 别名**（最短形态规则）；带锚点显示「文档 > 锚点」；点击打开目标文件 | 目标解析优先级：精确相对路径 > 唯一文件名 stem > 歧义取最短路径；markdown 文件默认 stem 不带扩展名，重名冲突或非 md 时回退完整路径；`#` 锚点不参与解析只定位；未命中显示 missing 态；typeahead 空查询激活、Esc 终止会话、输入空白/删触发符关闭 | 语料 `wikilink-plain/alias/anchor`；手动拖文件 | `composeWikiLinkMarkdown` 的最短形态规则 + typeahead 菜单交互 | P0 |
| Pandoc 引文 `[@key]` | 输入自动转换（触发字符 `]`） | 行内原子装饰节点，子节点 verbatim 保存含方括号原文，导出逐字节回写；源码模式有独立 CM6 高亮 | inner 必须含合法 citekey（`@`+字母数字下划线开头），否则按普通方括号文本；多引文 `[see @a; @b, p. 3]` 支持；与注释 transformer 排序在内置链接之后避免误吞链接文本 | 语料 `citation/citation-multi` | verbatim 回写是保真关键设计 | P1 |
| YAML Frontmatter | 文件头部 `---` 块 | **不进入 Lexical**：解析时剥离进 envelope，由 FrontmatterPanel 独立编辑；面板修改经 `workbench:frontmatter-changed` 事件桥接回同步链 | 面板编辑后拼装回 BOM+fm+body；仅 frontmatter 变化时不重载整篇编辑器（保护选区）；AI 插入回复可暂存 frontmatter 待「采纳」后写入；属性值冲突时保留用户值 | CDP + FrontmatterPanel 手动 | frontmatter 信封机制是保真核心 | P0 |
| BOM / EOL / 尾换行 | 文件属性 | BOM `\uFEFF` 保留；CRLF/LF 按**正文主导换行**判定并全文统一回写；文件尾有无换行保持原样 | 混合 EOL 时 CRLF 数量 ≥ LF 即判 CRLF | 语料 `corpus-bom-noeol`（实证 IDENTICAL）、`corpus-crlf`（实证 IDENTICAL） | envelope 拼装 | P0 |

### 1.3 编辑交互

| 功能 | 触发方式 | 预期行为 | 边界情况 | 验证方法 | 迁移风险点 | 优先级 |
|---|---|---|---|---|---|---|
| Markdown 即时输入转换 | 输入触发字符 | `MarkdownShortcutPlugin` + 全部 WORKBENCH_TRANSFORMERS；text-match 类在光标处截断匹配（`$` 语义） | 代码块内/行内代码内不触发（各 paste/transformer 显式排除）；transformer 顺序即优先级：HTML表格>表格>块公式>脚注定义>checklist>HR>图片>行内公式>脚注引用>双链>上下标>裸链>内置族>引文>注释 | 手动逐语法 | 自定义 transformer 的 `trigger` 字符与 regExp 锚定方式（脚注引用特意去掉 `^` 行首锚定才能在段落中段触发） | P0 |
| 撤销/重做 | Ctrl+Z / Ctrl+Y；工具栏按钮 | Lexical HistoryPlugin 管理；**undo 回到原状后该块恢复原文透传**（baseline 比对机制）；undo/redo 时全量失效单块导出缓存（`HISTORIC_TAG`/`history-merge`） | 切文件时 `CLEAR_HISTORY_COMMAND` 清空历史；实证：编辑后恢复原内容 → assemble 回到透传且 dirty 集合清空 | harness 实证（assemble 后 dirty size 归零、输出与原文一致） | TipTap 的 history 与保真链的接口需重新设计 | P0 |
| 中文 IME 组合输入 | 系统输入法 | 编辑器内核无自定义 IME 处理，**依赖 Lexical 内置 composition 管理**；公式编辑器/frontmatter 面板/Agent 输入框各自显式判 `isComposing`/`keyCode 229` 防误提交 | — | 手动输入中文验证候选窗（本次未实测，见附录限制） | ProseMirror 的 composition 模型不同，属高危回归区 | P0 |
| ENTER/TAB/BACKSPACE | 键盘 | **内核无自定义处理器**：ENTER 走 Lexical 默认（拆分段落/列表项），TAB 走 `TabIndentationPlugin`（仅列表项可缩进，`$canIndent=$isListItemNode`），BACKSPACE 走默认合并 | 标题折叠时光标落入隐藏块自动展开祖先（折叠插件接管）；代码块内行为由 CodeNode 内置 | 手动 | 列表/引用/代码边界的按键语义全靠内核默认 + 节点定义，迁移需逐块验收 | P0 |
| 粘贴：纯文本含裸链接 | Ctrl+V | 立即转 AutoLinkNode，不必等重开文档；含 HTML 剪贴板交给默认粘贴保留富文本，除非整板只有裸链接；代码块/行内代码/链接内不接管 | `COMMAND_PRIORITY_HIGH` 同步返回 false 放行非目标内容（否则吞掉默认粘贴，仓库有踩坑记录） | 手动/CDP | 三条 HIGH 优先级粘贴链的**注册顺序与互让协议**是隐式契约 | P0 |
| 粘贴：含 $$ 公式文本 | Ctrl+V | `splitEquationPaste` 切片，公式段直接建节点，文本段走 markdown 导入；未闭合 `$$`/最终无公式节点则放行（防误吞 `$100` 货币文本） | 与脚注粘贴链互让：含 `$$` 时脚注链主动 return false | 手动/CDP | 同上 | P0 |
| 粘贴：含脚注/引文/注释语法 | Ctrl+V | 经全套 transformer 导入后行内/块级插入；单行纯行内粘贴拆出子节点行内插入不打断段落 | Lexical 内部复制（`application/x-lexical-editor` 载荷）放行默认完整还原 | 手动/CDP | 同上 | P0 |
| 粘贴：图片 | Ctrl+V / 拖拽入 | 图片文件落盘 `assets/`（粘贴统一命名 `Pasted image <ts>`，拖拽保原名）后插入相对路径节点并刷新文件树 | 非图片文件拖拽放行；浏览器拖入无路径时退化 dataUrl 保存；异步完成后插入（同步阶段只决定是否接管） | 手动 | 文件落盘 IPC 依赖 | P0 |
| 粘贴：富文本/网页/Office | Ctrl+V | 走默认 HTML 粘贴管线，标题/列表/表格/粗斜体等结构保留 | 无项目级定制，行为即内核默认 | 手动 | TipTap 的 paste HTML 管线差异需实测对齐 | P1 |
| 块拖拽重排 | 拖拽块左侧手柄 | 任意顶层块可拖到其他位置；拖拽未编辑的老块**不损失原文**（顺序变化经 source map 重组，gapBefore 跟随块移动）；`+` 手柄菜单可插入段落/标题/表格/三种列表/引用/代码/分割线/公式（公式先弹编辑层） | 手柄命中走 O(1) 快路径+二分查找兜底；表格内禁用块拖拽 | 手动 | 这是 BlockNote 式交互的现有实现，迁移后主力交互 | P1 |
| 浮动格式工具栏 | 选中文本自动浮出 | 粗体/斜体/下划线/删除线/行内代码/高亮/引用/标注/插入链接 | — | 手动 | 选区模型差异 | P1 |
| 划词 AI 菜单 | 编辑器内右键选中文字 | 向 AI 提问/解释/润色/提取要点/生成思维导图（写输入框不自动发送）+ 复制；free 模式无导图入口 | 与 PDF/Word 预览共用 `WorkbenchSelectionMenu` 组件 | 手动 | 选区文本提取接口 | P1 |
| 块类型 `+` 菜单 | 拖拽手柄上的 `+` | 关键词搜索过滤（中英文关键词表）；公式项先弹 LaTeX 编辑层再插入 | — | 手动 | — | P2 |
| 标题折叠 | 标题行悬停三角/快捷键 | 折叠后隐藏下属内容块；Ctrl+Shift+[ 折叠当前 / Ctrl+Shift+] 展开 / Ctrl+Alt+[ 全折 / Ctrl+Alt+] 全展；光标落入隐藏块自动展开祖先；**折叠不改动文档内容**（纯视图态） | 隐藏块测量用 rAF 合帧防 layout thrashing；编辑未触及标题时跳过全量重建；查找命中折叠区自动展开 | 手动 | 折叠状态与块结构的映射依赖文档模型 | P1 |
| 表格操作菜单 | 表格内悬停出现按钮 | 前/后插入行、左/右插入列、删行、删列、删表 | — | 手动 | — | P1 |
| 表格列宽拖拽 | 拖列边界 | 视觉调整列宽；**colWidths 不回写 markdown**（仅运行时视觉态），调整打 `table-resize` tag 不触发同步写盘 | — | 手动 | 与保真链的 tag 互斥约定 | P2 |
| 图片灯箱 | 双击/选中按空格/悬浮按钮 | 大图查看器；空格键被拦截防止误删选中节点 | 兼容 HMR 后旧实例 instanceof 失效（按 getType 识别） | 手动 | — | P2 |
| 图片右键菜单 | 右键图片 | 查看大图/外部打开/资源管理器定位/复制地址/删除 | — | 手动 | — | P2 |
| 链接交互 | 悬停/点击 | 悬停浮层显真实地址（不等浏览器 title）；点击按类型打开（http 外部/本地文件经 normalize/双链） | 无效链接不打开也不页面内导航；裸链与文本链以 `data-workbench-link` 区分样式 | 手动 | — | P1 |
| 脚注浮层 | 悬停引用徽章 | 显定义内容；未定义引用显 missing 态 | z-index 110 压普通浮层；实色白底防透底 | 手动 | — | P1 |
| 查找替换 | Ctrl+F / Ctrl+H | 富文本+源码双模式适配；富文本按 markdown 偏移映射到编辑器选区（`revealRangeInLexical`），命中折叠区自动展开；源码模式直接 setSelection | markdown 偏移→节点偏移的映射用与导出同源的节点遍历口径；打开查找前先 flush 防抖同步 | CDP | **直接依赖文档模型+序列化口径**，迁移高危 | P1 |
| 源码模式 | 工具栏切换「预览/源码」 | CodeMirror 6 内核：行号/折叠/搜索/Git gutter/虚拟滚动/Tab 缩进两空格/Prism 式 markdown 高亮+引文与脚注定制高亮；250ms 防抖回写 activeFileContent，与富文本共用 store 写盘链 | 切模式前 flush 对侧缓冲；源码模式直接编辑的就是最终字节，无序列化损耗；工具栏 wrap/linePrefix/insert 动作集 | 手动 | 源码模式不随 Lexical 迁移变化，但模式切换契约依赖编辑器 flush 链 | P0 |

### 1.4 保真与文件生命周期

| 功能 | 触发方式 | 预期行为 | 边界情况 | 验证方法 | 迁移风险点 | 优先级 |
|---|---|---|---|---|---|---|
| 未编辑字节零变化 | 打开文件→不编辑→任何保存路径 | **实证**：CDP E1/E2 打开语料直接保存、切走切回再保存，磁盘字节不变（1642 字节语料含表格/公式/脚注/双链/HTML表格/图片；CRLF/BOM 变体在 harness 全部 IDENTICAL） | 见 §2 专章 | CDP 实证 E1/E2 + harness 场景 A | **迁移第一底线** | P0 |
| 编辑增量落盘 | 编辑单块 | diff 只落在编辑块；未触碰块逐字节保留——包括有损语法块（行内 HTML/Setext/松散列表 untouched 时原样保留） | 实证 E3：编辑第一段后 diff 仅 9-10 行；harness 场景 B 首差字节精确落在编辑块 | CDP E3 + harness 场景 B | 同上 | P0 |
| 打开解析管道 | openFile | extractMarkdownEnvelope → scanMarkdownSourceBlocks（对齐内核顶层块切分）→ convertFromMarkdownString → buildWorkbenchSourceState（快速路径 1:1 绑定/锚点 LIS 兜底）→ initializeCompositeGroupBaselines | 锚点对齐失败区间包 CompositeSourceGroup 整体透传或整体重导，绝不漏块重复输出；同文件仅 frontmatter 变化时不整篇重载 | harness 实证各语料顶层节点数与绑定 | 这是迁移需要**整体重写**的机制 | P0 |
| 实时保存链 | 编辑停顿 | 编辑器防抖 250ms 组装回写 activeFileContent → store 防抖 1200ms 自动写盘；排除 tag：`sync-external`/`annotation-sync`/`code-exit`/`table-resize`/`pending-insert-preview` | 写盘为临时文件+rename 原子替换，Windows 占用时降级直写；无实际源码变化（对齐/撤销回原）时恢复干净态 | 代码+实证 | 时序敏感区 | P0 |
| 外部修改检测 | 文件被外部程序改写 | 主进程 fs.watch 350ms 去抖广播 → 干净状态静默重载（**实证**：外部追加后 lastSavedAt 更新、内容含新行）；有未保存改动时 `saveStatus:'conflict'` + 拉磁盘版本供用户裁决（keep-mine/take-disk） | 自写抑制窗 800ms 防回声；mtime 判据 2ms 容差；重命名按 size+mtime 对账识别后跟到新路径；外部删除激活文件自动切 MRU 后继 tab | CDP 实证 + 代码 | 与编辑器内核无关但契约涉及内容重载入口 | P0 |
| 保存冲突裁决 | 冲突态 UI | keep-mine 强制覆盖（lastSavedAt 置 null 绕过校验）；take-disk 重载磁盘版 | — | 手动 | — | P0 |
| 多 tab/切换 | tab 切换 | 切走前 flushActiveEditorSync 落缓冲 + 必要时保存；tab 记忆的编辑器模式（预览/源码）按文件恢复；滚动位置按文件记忆恢复（rAF+ResizeObserver 重试，用户主动滚动即让权）；预览态 tab 一旦被编辑转为正式 tab | — | 手动/CDP E2 | — | P1 |
| 清空文档 | 删光内容 | 退化为单空段落 → 输出空 body 但保留 BOM/frontmatter 信封 | — | harness 可复跑 | — | P1 |
| 会话文档 frontmatter 归一化 | 保存时 | 仅 `source_kind: conversation` 文档每保存做 frontmatter 行序归一（幂等）；普通 markdown 不动 | 旧会话文档（无类型但来源是平台会话页且正文像完整会话）首次保存升级补 `source_kind`；带用户字段（tags/status 等）的笔记不升级 | 代码 `normalizeMarkdownFrontmatter` | 字节保真的**唯一合法例外**，迁移需保留 | P0 |
| 只读/二进制保护 | 保存入口 | image/pdf/document/other/oversized 分类拒绝文本写盘；只读租约跟随者面板不写盘；超过大小的文件拒绝覆盖 | — | 代码 | — | P0 |

### 1.5 外围表面与集成点

| 功能 | 依赖编辑器什么 | 验证方法 | 迁移风险点 | 优先级 |
|---|---|---|---|---|
| FrontmatterPanel | 不依赖编辑器内核（操作 envelope/事件桥接） | 手动 | 低：接口是 `workbench:frontmatter-changed` 事件 | P1 |
| 批注系统（AnnotationPlugin/MarginNotes/AnnotationsPanel/导出脚注） | **深度依赖**：MarkNode 包裹选区、`allMarks()` 扫描、`annotation-sync` tag 与同步链互斥、序列化时剥 Mark 节点（`stripMarkNodesForSerialization`/`$serializeNodeSubtreeWithoutMarks`）、锚点重定位、导出脚注式批注用 `serializeWorkbenchMarkdown` 口径 | 手动+代码 | **最高危集成面**：标注投影机制完全建立在 Mark/Node key 之上 | P0 |
| Git gutter（GitGutterPlugin） | 依赖编辑器顶层块结构 + `markdownSourceMap` 的块划分做行级 diff 对齐 | 手动 | 中：块模型映射 | P1 |
| 大纲（MinimalToc/TocRail） | 遍历标题节点；跳转定位 + 折叠联动 | 手动 | 中 | P1 |
| 划词 AI（useWorkbenchSelectionAi/SelectionMenuPlugin） | 选区文本提取 | 手动 | 中 | P1 |
| AI 回复插入（insert-reply 事件链） | `INSERT_REPLY_COMMAND` → PendingInsertNode 待确认容器（✓采纳/✗撤回）+ 光标锚点记录（`lastAnchorRef`）+ frontmatter 暂存 + 插入后滚动定位 | 手动 | **高**：整套 pending 机制是自定义节点+命令 | P0 |
| Agent 面板 | 读写走文件系统（不直接碰编辑器文档模型）；watcher 收敛外部修改；`AgentComposerEditor` 复用 `WorkbenchFileChip` | 代码 | 低：文件级交互 | P1 |
| 查找替换 reveal | markdown 偏移 → 编辑器选区映射 | CDP | 高：偏移口径依赖导出一致性 | P1 |
| 思维导图生成 | 选区文本/文件内容，不依赖编辑器模型 | 代码 | 低 | P2 |
| 链接关系面板 | 读 workspaceLinks 索引（主进程扫盘），不依赖编辑器 | 代码 | 无 | P2 |
| 预览表面（CodePreview/Image/Pdf/Docx/Xlsx/Pptx） | 与 markdown 编辑器无关，共享 store/选区菜单组件 | — | 无 | — |

### 1.6 性能与规模行为

| 行为 | 阈值/机制 | 验证 | 优先级 |
|---|---|---|---|
| 大文档强制源码模式 | 文件 > 2MB 禁用 wysiwyg（打开时强制 `source`，工具栏切预览按钮禁用并提示）——「Lexical 整篇导入会卡死，且标注也无法安全映射」 | 代码实证（workbenchStore setEditorMode、WorkbenchToolbar largeDocument） | P0 |
| 源码模式虚拟滚动 | CodeMirror 6 视口虚拟化，数万行 DOM 常驻几十行 | 代码 | P1 |
| 代码高亮 | Prism tokenize 差量替换（前后锚点比对只换差异区）；无显式规模阈值，依赖节点变换管线 | 代码 | P1 |
| 单块导出缓存 | 脏块才重算导出，干净块 O(1) 透传；缓存超文档规模+64 时清理陈旧键；undo/redo 全量失效 | 代码 | P1 |
| 折叠测量 | rAF 合帧 + ResizeObserver，避免 layout thrashing；正文普通编辑不触发全量重建 | 代码 | P2 |
| 手柄命中 | O(1) 快路径 + 惰性二分查找兜底，不做全块测量 | 代码 | P2 |

---

## 二、保真契约专章

### 2.1 完整规则（验收定义）

磁盘 `.md` 文件是唯一 source of truth。以下规则全部经实证（方法见文首）：

1. **未编辑零变化**：打开 → 不做任何编辑 → 触发任何保存路径（Ctrl+S/自动保存/切文件/切模式），磁盘字节必须与原文件完全一致。实证：CDP E1/E2 PASS，harness 场景 A 全部 IDENTICAL（含 CRLF、BOM 无尾换行、全语法语料）。
2. **编辑增量**：编辑某块后，重写的文件中**只有被编辑块的 markdown 重新序列化**，其余所有字节（含空行分布、注释、行内 HTML、有损语法、EOL、BOM、尾换行）逐字节保留。实证：CDP E3 diff 仅命中编辑行；harness 场景 B 首差字节精确落在编辑块。
3. **编辑块自身不保原文**：被编辑块按 transformer 导出规则重新序列化，其结果可能是有损形态（见 §2.3）。即「有损只发生在用户碰过的块上」。
4. **撤销回原恢复透传**：undo/内容复原后该块重新回到原文透传状态，且 dirty 标记清除（实证：harness assemble 后 dirty size 归零，输出与原文一致）。
5. **拖拽保原文**：块拖拽只改顺序时，老块 raw 原文随块移动（`gapBefore` 跟随），不重序列化。
6. **frontmatter 例外**：`source_kind: conversation` 文档保存时 frontmatter 行序归一化（幂等），这是字节保真唯一合法例外。

### 2.2 机制解析（迁移需重建的等价物）

**载入管道**（`MarkdownSyncPlugin` 载入 effect + `markdownSourceMap`）：

```
原始文件 → extractMarkdownEnvelope（剥 BOM/frontmatter，探测主导 EOL、尾换行）
  → scanMarkdownSourceBlocks：按与 @lexical/markdown 顶层块切分同源的正则把正文切成 SourceBlock[]
    （每块记录 raw 原文、gapBefore 前置空隙、kind、textHint 80 字符摘要、行范围）
    HTML 表格先经 prepareBodyWithLineMap 折叠为 hex 单行标记（围栏外）
  → $convertFromMarkdownString（同一批 transformer，preparedMarkdown）
  → buildWorkbenchSourceState：顶层节点与 SourceBlock 绑定
    - 快速路径：数量相等且 kind 全兼容 → 1:1
    - 兜底：Patience LIS 锚点对齐（kind+textHint 双侧唯一签名）；无法 1:1 的局部区间
      包成 CompositeSourceGroup（整组透传 rawSlice；组内任一节点真编辑 → 拆组逐节点导出；
      数量不等的区间绝不贪心 1:1，否则漏块/重复输出——代码内有专门注释）
```

**写回管道**（编辑 → 落盘）：

```
registerUpdateListener（排除 5 个 tag + 空 dirty + 外部同步中）
  → collectDirtyTopLevelBlocks：脏叶子/元素冒泡到顶层块记 dirty；
    首次变脏时从 prevEditorState 懒存 baselineExport（undo 识别用）；
    顶层节点顺序/数量变化 → hasStructuralChanges；undo/redo tag 全量失效导出缓存
  → 250ms 防抖 flushSync → assembleIncrementalMarkdown：
    - dirtyBlockKeys 为空且无结构变化 → joinMarkdownEnvelope(envelope, 原 body) 字节级零拷贝
    - 完整未破坏的 composite group 且组内节点导出与 baseline 一致 → 整组透传 rawSlice
    - 干净块透传 block.raw；脏块导出后与 baseline 比对，相同则恢复透传（undo/无语义变化）
    - 新块/真脏块 exportSingleTopLevelNode 单块导出（Shadow EditorState 局部序列化，
      局部剥 MarkNode，绝不触碰其他块）
    - 块间空隙：有 gapBefore 用原 gapBefore，否则按空段落状态补 1-2 个 EOL
    - 末尾 trailingGap 原样 + joinMarkdownEnvelope 恢复 BOM/frontmatter/EOL/尾换行
  → updateActiveContent → store 1200ms 防抖 → 乐观并发校验（磁盘 mtime 领先且内存脏 → 冲突态）
  → 原子写盘（临时文件 + rename；Windows 占用降级直写）
```

**关键不变量**：`$convertToMarkdownString` 只在单块 Shadow State 上执行，绝不对整篇文档跑全量导出——全量导出即 §2.3 的有损形态。frontmatter 面板/AI 插入的 frontmatter 变化只改 envelope，不触发正文重载。

### 2.3 已知有损项清单（编辑该块后原文形态丢失；迁移后允许保持有损但**不得扩大**）

实证来源：`scratch/markdown-inventory/lossy-probe.json`（55 个用例逐一载入→全量重导出对比）。

**A 类：语法破坏（重导出后语义改变或语法失效）**

| 输入形态 | 重导出结果 | 实证用例 |
|---|---|---|
| 行内 HTML `<u>/<span>/<br>`（除 sup/sub） | `<` 转义为 `&#60;`，HTML 失效 | inline-html-span/u/br |
| 块级 HTML `<div>` 等多行结构 | 首行转义 `&#60;div>`，结构破坏 | html-block-div |
| 多行 HTML 注释 `<!--\nx\n-->` | 首行 `&#60;!--` | html-block-comment-multi |
| 参考式链接 `[text][id]` + `[id]: url` | 双方括号被 `&#91;` 转义 | ref-link |
| `<https://url>` 自动链接语法 | `&#60;https://` 转义 | autolink-brackets |
| 图片尖括号路径 `![a](<my img.png>)` 无 title | 尖括号丢失变无效语法 | image-angle |
| `~~~` 波浪线代码围栏 | 不识别为代码块，重导出 `\~\~\~` 转义文本 | fence-tilde |
| 表格单元格内含 `\|` 或 `` `a\|b` `` | 列切分混乱、列数膨胀 | table-escape-pipe |
| 列数不齐的表格行 | 被拆成多个独立表格、行间插入空行 | table-uneven |
| 空图片 `![]()` | 转义为 `\!&#91;&#93;()` 文本 | empty-image |

**B 类：形态归一（语义不变但字节不同）**

| 输入形态 | 归一为 |
|---|---|
| `_斜体_` | `*斜体*` |
| `**粗体_内含下划线_**` | 内层 `_` 被 `\` 转义 |
| 嵌套列表 2 空格/Tab 缩进 | 4 空格缩进 |
| 混合标记无序列表（`-`/`*`/`+` 混用） | 归一为该列表**最后一项**的标记（纯标记列表无损） |
| 松散列表（行间空行） | 紧凑列表 |
| 空引用行 `>` | `> >` |
| 连续 3+ 空行 | 单个空行（块间） |
| `- [X]` 大写 | `- [x]` 小写 |
| `- []` 伪待办 | `- [ ]`（语义变化，被误识别为待办） |
| 脚注定义延续行（4 空格缩进） | 独立段落，脱离定义 |
| 列表内缩进围栏代码块 | 围栏脱出列表到顶层 |
| 经输入规则新插入的水平线 | `***`（导入的老块因 markerStyle 保留原样 `---`/`___`） |

**C 类：容易误以为有损但实测无损的形态**

`$$` 公式单行/多行、上下标 sup/sub、wikilink 三形态（含最短别名规则）、citation 单/多引文、单行 HTML 注释、图片 title/attrs 形态、`[text](url "title")`、尖括号链接 url、裸 URL、转义 `\*`、硬换行两形态（尾空格/反斜杠）、`#无空格` 不误判标题、ZWSP/全角空格、`&` 与普通 `<` 比较文本、有序列表非 1 起始、`$5` 货币不误判公式、未闭合 `$`、多行段落软换行。

### 2.4 验收对照语料与操作步骤

语料目录：`scratch/markdown-inventory/corpus/`（不提交）：

- `corpus-full.md`：全语法综合语料（frontmatter+标题+多行段落+三形态列表+引用+双代码块+GFM 表格+行内/行间公式+脚注引用与定义+双链+引文+注释+裸链+本地链接+HTML 表格+三形态 HR+双形态图片）
- `corpus-crlf.md`：CRLF 换行+尾换行
- `corpus-bom-noeol.md`：BOM+LF+无尾换行
- `corpus-lossy.md`：§2.3 各有损项的合集

**验收操作（迁移后逐项复跑）**：

1. 打开 corpus-full → Ctrl+S → 字节对比必须为 0
2. 打开 corpus-full → 编辑第二段一字 → 等 1.5s 自动保存 → diff 只允许落在该段落行
3. 打开 corpus-crlf / corpus-bom-noeol → 同 1、2（EOL/BOM/尾换行维度）
4. 编辑 corpus-lossy 中某个 B 类块 → 该块输出允许为 §2.3 记载的有损形态，其余块必须逐字节不变
5. 编辑后 Ctrl+Z 撤销 → 保存 → 字节恢复原始状态
6. 打开 → 切换 tab 往返 → 保存 → 字节不变
7. 外部程序改写文件 → 干净状态自动重载；有脏改动时出冲突裁决；裁决 keep-mine/take-disk 行为正确

harness 复跑：`node scratch/markdown-inventory/build-harness.js && node scratch/markdown-inventory/run-fidelity.js`；CDP 复跑：`node scratch/markdown-inventory/cdp-e2e.js`（需 dev 实例在 9223）。注意 harness 是仓库真实源码打包，迁移后需按新内核重写 harness；语料与验收步骤本身与内核无关，可直接复用。

### 2.5 迁移期补充勘误（w2 实证）

w2_ser 在 IR 解析器/序列化器开发期用 harness 全量重导出对拍发现的补充事实，主控已核实成立。与 §2.3 的关系：①②③ 是清单未覆盖的新增有损形态，④ 是 IR 行为较 Lexical 现状的偏差收窄记录，⑤ 是对已有 A 类条目 `autolink-brackets` 的复合形态细化。

| 编号 | 输入形态 | 重导出结果（Lexical 实证） | 性质 | 实证出处 |
|---|---|---|---|---|
| ① | 本地文件链接 `[下载附件](assets/report%20final.pdf)` | 导入即归一 `[下载附件](./assets/report%20final.pdf)`（`normalizeWorkbenchLocalFileLink` 在 LINK.replace 内补 `./` 前缀） | B 类形态归一（第 5 种有损形态，语料 corpus-full 块 24 对拍确认） | corpus-full 全量重导出对拍；`irLossy.test.ts` 行内图片归一用例同机制 |
| ② | 空公式块 `$$\n$$`（行间公式 latex 为空） | 导出为空串（`BLOCK_EQUATION_TRANSFORMER.export` 空 equation 返回 null，整块静默消失） | A 类语法破坏 artifact | `irLossy.test.ts`「空公式块导出为空串」用例，与 Lexical 实证输出逐字一致 |
| ③ | 空标签链接 `[]()` 与空图片 `![]()` 行内相邻 | `空链接 []() 与空图片 ![]()` → `空链接 &#91;&#93;() 与空图片 !`：空 url 的 LinkNode 无子节点导出空串，`[]` 被独立转义为 `&#91;&#93;`；紧邻空图片的 `!` 字面文本与 `&#91;&#93;()` 被链接跨括号吞并，最终只剩 `!` | A 类语法破坏 artifact（跨括号吞并） | `irLossy.test.ts`「空链接行内跨括号 artifact」用例，与 Lexical 实证输出逐字一致 |
| ④ | 孤立表格分隔行 `\| --- \|`（前无表格） | Lexical 导入：该行被 TABLE transformer 静默吞掉（replace 无操作但行被移除），字节丢失；IR 解析器按普通表格行保住字节 | 偏差收窄记录：IR 行为较现状更保守（更接近无损），不属行为扩大 | `irLossy.test.ts`「孤立分隔行按普通表格行保住字节」用例 + 交互探针 table-divider-alone-space（编辑器变空） |
| ⑤ | 裸链 `<https://x>` 尖括号自动链接语法 | 不识别尖括号语法但**内部 URL 仍转 AutoLink**：`<` 转义为 `&#60;`、`>` 字面保留，导出 `&#60;https://x>`（A 类条目 autolink-brackets 的复合形态细化） | A 类语法破坏（与 §2.3 同条目，补充内部机制） | `irLossy.test.ts` autolink-brackets 用例；BARE_URL_REGEXP 负向后行排除词字符但 `<` 不在排除集 |

---

## 三、迁移受影响面清单（依赖 Lexical API/文档模型/选区的消费方）

**编辑器装配**（`WorkbenchEditor.tsx`）：LexicalComposer 配置、23 个注册节点、30 个插件挂载、theme 类名体系（PlaygroundEditorTheme__* 全套 playground 对齐样式）。

**直接依赖 Lexical 的运行时消费方**（按依赖点列出）：

| 文件 | 依赖点 |
|---|---|
| `WorkbenchAnnotationPlugin.tsx` | `useLexicalComposerContext`、MarkNode 创建/扫描/拆除、`editor.update`+`annotation-sync` tag、`getEditorState().read` 锚点计算、`WORKBENCH_ANNOTATE_COMMAND`/`WORKBENCH_REANCHOR_COMMAND` 自定义命令、reveal 节点命令 |
| `WorkbenchMarginNotes.tsx` | composer context（批注边栏定位跟随块布局） |
| `WorkbenchGitGutterPlugin.tsx` | `$getRoot` 顶层块遍历、`markdownSourceMap` 块对齐、`PendingInsertNode` 排除 |
| `WorkbenchMinimalToc.tsx` | `$getRoot`+`$isHeadingNode` 标题树、NodeKey 定位、`mergeRegister` |
| `WorkbenchFindHighlightPlugin.tsx` | markdown 偏移→(nodeKey, offset) 映射、`WORKBENCH_REVEAL_RANGE_COMMAND`、折叠联动 |
| `WorkbenchFloatingToolbarPlugin.tsx` | 选区状态监听、`FORMAT_TEXT_COMMAND`、link 状态、`WORKBENCH_ANNOTATE_COMMAND` |
| `WorkbenchToolbar.tsx` | 块类型/格式状态回显（`$getSelection` 系）、全部 FORMAT/INSERT 命令分发、undo/redo 状态 |
| `WorkbenchSelectionMenuPlugin.tsx` | 选区文本提取、右键菜单定位 |
| `MarkdownSyncPlugin.tsx` | 同步链全部（见 §2.2）+ `INSERT_REPLY/CONFIRM_INSERT/CANCEL_INSERT` 命令 + `lastAnchorRef` 选区锚点 |
| `AnnotationExportFootnoteModal`/`annotationFootnoteExport` | `serializeWorkbenchMarkdown` 导出口径 |
| `workbenchFootnotes.ts` | `collectFootnoteStateFromLexical` 直接遍历节点树（避开 250ms 防抖延迟） |
| `WorkbenchLinkEditor`/`WorkbenchUrlInputPopover` | link 节点读写 |
| `WorkbenchEquationNode`（编辑弹层） | 节点 `setEquation`/`remove` |
| `useWorkbenchSelectionAi.tsx` | 间接经 SelectionMenuPlugin 的选区 |

**间接但契约相关**：`workbenchStore`（activeFileContent/isDirty/flush 链、写租约发布订阅）、AI 侧栏（`insertReplyIntoActiveMarkdown` → insert-reply 事件）、Agent 面板（仅文件级，无编辑器模型依赖）、`workbenchDocLease`（多 pane 共编租约，只读投影经 `editor.setEditable`）。

**节点文件**（迁移即废弃/重写对象，9 个）：WorkbenchImageNode、WorkbenchEquationNode、WorkbenchFootnoteNode（ref+def 双节点）、WorkbenchWikiLinkNode、WorkbenchHtmlTableNode、WorkbenchHorizontalRuleNode、PendingInsertNode、PendingBarNode、WorkbenchInlineMarkupNodes（citation/comment 双节点）。

**交互插件**（同上，16 个）：DraggableBlock、FloatingToolbar、SelectionMenu、TableActionMenu、TableCellResizer、Image+ImageLightbox、LinkPaste/LinkHover/LinkClick、Footnote、HeadingFold、CodeHighlight、FindHighlight、EquationPaste、WikiLink、Annotation。

---

## 四、文件级归属分类与目录重构建议

### 4.1 判定口径与证据方法

四域划分：(a) markdown 编辑内核；(b) 共享编辑器件（须列复用方证据）；(c) 编辑器外部消费者；(d) 与 markdown 编辑无关。证据来自全量 import 扫描（`scratch/markdown-inventory/import-scan.json`，129 个文件）+ 跨目录引用扫描（`scratch/markdown-inventory/outside-importers.json`）+ 逐文件 grep 核实。49 个文件直接 import lexical 包（含间接经 `useLexicalComposerContext` 挂钩的面板），与「41 个文件含自定义节点/插件」的预估口径略有差异——41 更接近「内核+插件」的净核，49 含批注/大纲/查找等消费侧。

### 4.2 (a) markdown 编辑内核（迁移核心区）

**装配与同步链**：`WorkbenchEditor.tsx`、`MarkdownSyncPlugin.tsx`、`markdownSourceMap.ts`

**自定义节点与序列化纯逻辑**：`WorkbenchImageNode.tsx`、`WorkbenchEquationNode.tsx`、`WorkbenchEquationEditor.tsx`（公式编辑弹层，仅服务公式节点）、`WorkbenchFootnoteNode.tsx`、`workbenchFootnotes.ts`、`WorkbenchWikiLinkNode.tsx`、`workbenchWikiLinks.ts`（双链解析纯逻辑，内核为主消费方）、`WorkbenchHtmlTableNode.tsx`、`WorkbenchHorizontalRuleNode.tsx`、`PendingInsertNode.tsx`、`PendingBarNode.tsx`、`WorkbenchInlineMarkupNodes.tsx`、`workbenchCitations.ts`、`workbenchBareLinks.ts`、`workbenchLinks.ts`、`workbenchImageUtils.ts`

**交互插件**：`WorkbenchDraggableBlockPlugin.tsx`、`workbenchHeadingFold.ts`+`WorkbenchHeadingFoldPlugin.tsx`、`WorkbenchFloatingToolbarPlugin.tsx`、`WorkbenchTableActionMenuPlugin.tsx`、`WorkbenchTableCellResizerPlugin.tsx`、`WorkbenchImagePlugin.tsx`、`WorkbenchImageLightboxPlugin.tsx`+`WorkbenchImageLightbox.tsx`、`WorkbenchLinkPastePlugin.tsx`、`WorkbenchLinkHoverPlugin.tsx`、`WorkbenchLinkClickPlugin.tsx`、`WorkbenchLinkEditor.tsx`、`WorkbenchUrlInputPopover.tsx`、`WorkbenchFootnotePlugin.tsx`+`WorkbenchFootnotePopover.tsx`、`WorkbenchEquationPastePlugin.tsx`+`equationPaste.ts`、`WorkbenchWikiLinkPlugin.tsx`、`WorkbenchCodeHighlightPlugin.tsx`、`WorkbenchSelectionMenuPlugin.tsx`（内核侧挂载件）、`WorkbenchFindHighlightPlugin.tsx`、`WorkbenchToolbar.tsx`

### 4.3 (b) 共享编辑器件（有明确复用证据）

| 文件 | 复用方证据（import 链） |
|---|---|
| `WorkbenchSelectionMenu.tsx` | `WorkbenchSelectionMenuPlugin`（markdown）、`useWorkbenchSelectionAi`、`WorkbenchDocxPreview`、`WorkbenchPdfViewer` |
| `useWorkbenchSelectionAi.tsx` | `WorkbenchDataTable`、`WorkbenchPptxPreview` 及 markdown 划词链路 |
| `WorkbenchFloatingToolbarChrome.tsx` | `WorkbenchFloatingToolbarPlugin`（markdown）与 `WorkbenchHtmlEditToolbar`（HTML 可视化编辑） |
| `workbenchEditorScroll.ts` | `WorkbenchEditor`（markdown）、`WorkbenchCodePreview`、`WorkbenchSourceEditor` |
| `WorkbenchTocRail.tsx` | `WorkbenchMinimalToc`（markdown 大纲）、`WorkbenchDocxToc`（docx 大纲） |
| `WorkbenchFileChip.tsx` | `WorkbenchWikiLinkNode`（内核）、`agent/AgentComposerEditor`、`agent/AttachmentChips` |
| `WorkbenchPreviewChrome.tsx` | 图片/PDF 等预览共用外框 |
| `FileTypeIcon.tsx` | 文件树/快速打开/搜索/芯片全局复用 |
| `WorkbenchSendToAiButton.tsx` | 各预览表面复用 |
| `WorkbenchFindReplaceBar.tsx` | markdown 富文本 + 源码模式（CM6）双模式复用（不依赖 Lexical 本体，靠 provider 注册） |
| `WorkbenchDropDown.tsx` | `WorkbenchToolbar`（markdown）、`WorkbenchReaderThemePicker` |
| `workbenchAiEvents.ts` | AI 事件总线，多表面复用 |

### 4.4 (c) 编辑器外部消费者

| 文件 | 消费方式 |
|---|---|
| `WorkbenchAnnotationPlugin.tsx` | 深度集成：MarkNode 投影 + 命令 + tag 协议（虽驻留编辑器内，属独立子系统） |
| `WorkbenchMarginNotes.tsx`、`WorkbenchAnnotationsPanel.tsx`、`workbenchAnnotationUtils.ts`、`AnnotationExportFootnoteModal.tsx`、`annotationFootnoteExport.ts` | 批注族 |
| `WorkbenchGitGutterPlugin.tsx` | git diff 投影到编辑器块结构 |
| `WorkbenchGitPanel.tsx`、`GitHistoryGraph.tsx` | 纯 git 面板，读文件不碰编辑器 |
| `WorkbenchMinimalToc.tsx` | 大纲遍历标题节点（TocRail 本体为共享器件） |
| `FrontmatterPanel.tsx` | envelope 级，经事件桥接 |
| `WorkbenchLinkRelationsPanel.tsx` | 纯索引读取 |
| `WorkbenchMindmapPanel.tsx` | 导图面板 |
| `WorkbenchAiSidebar.tsx`、`AgentCard.tsx`、`agent/`（23 个文件） | AI/Agent 集成面，文件级交互；`AgentComposerEditor` 是独立的轻量输入控件，与 markdown 内核无共享代码 |
| `WorkbenchStatusPill.tsx` | 状态展示 |

### 4.5 (d) 与 markdown 编辑无关

`WorkbenchFileTree.tsx`、`WorkbenchTabBar.tsx`、`WorkbenchTitleBar.tsx`、`WorkbenchSearch.tsx`、`WorkbenchSidebarSearchBar.tsx`、`WorkbenchQuickOpenModal.tsx`、`WorkbenchVaultPopover.tsx`、`WorkbenchFooterPopover.tsx`、`WorkbenchWorkspaceSettings.tsx`、`WorkbenchReaderThemePicker.tsx`、`WorkbenchCodePreview.tsx`、`WorkbenchImagePreview.tsx`、`WorkbenchPdfPreview/Viewer`、`WorkbenchDocxCard/Preview/Toc`、`WorkbenchXlsxPreview`、`WorkbenchPptxPreview`、`WorkbenchDataTable`、`WorkbenchHtmlVisualEditor`/`HtmlEditToolbar`/`HtmlEditLeaveDialog`/`HtmlColorPicker`/`HtmlAnnotationPreview`、`docx-edit/`（docx 独立内核，不属于本次梳理范围）、`WorkbenchSourceEditor.tsx`+`WorkbenchSourceToolbar.tsx`。

**特殊说明**：`WorkbenchSourceEditor`/`SourceToolbar`（CM6 源码模式）虽不依赖 Lexical，但它是 markdown 编辑体验的一体两面——模式切换契约（flush 对侧缓冲、2MB 强制降级、查找双模式适配、Git gutter 同数据源）与内核强耦合，迁移方案必须把它纳入设计而不能当无关面。

### 4.6 目录重构建议（不实施）

目标结构（markdown 内核收拢独立目录）：

```
src/renderer/src/components/workbench/
  markdown/                  # (a) 内核整体迁入
    core/                    # WorkbenchEditor / MarkdownSyncPlugin / markdownSourceMap
    nodes/                   # 全部自定义节点 + inline markup + pending 族
    transformers/            # 从 MarkdownSyncPlugin 拆出的 transformer 族
    plugins/                 # 交互插件族（drag/fold/table/image/link/footnote/equation/wikilink/highlight/find）
    toolbar/                 # WorkbenchToolbar / FloatingToolbar / FindHighlight
    utils/                   # footnotes / wikiLinks / citations / bareLinks / links / imageUtils / equationPaste
  source/                    # WorkbenchSourceEditor / SourceToolbar（CM6 源码模式）
  shared/                    # (b) 共享器件
  annotations/               # 批注子系统（plugin + 面板 + 导出）
  integrations/              # git gutter / toc / link-relations / mindmap / statusPill / aiEvents
  agent/                     # 现状保留
  docx-edit/                 # 现状保留
  previews/                  # 各格式预览表面
  shell/                     # FileTree / TabBar / TitleBar / Search / QuickOpen / Vault / WorkspaceSettings 等外壳
```

搬迁要点：`MarkdownSyncPlugin.tsx` 当前是 transformer 定义 + 同步插件 + insert-reply 命令链的混合体（约 1000 行），迁移时建议顺势拆分；`workbenchWikiLinks.ts`/`workbenchFootnotes.ts`/`workbenchCitations.ts` 是纯逻辑无 Lexical 依赖，可作为迁移期第一批不动的稳定层；AI 回复插入（PendingInsert 族）语义上是「AI 集成」但实现上是内核节点，建议留在内核目录。

逐文件搬迁清单即 4.2~4.5 的分组映射：4.2 → markdown/（core/nodes/plugins/utils 按上表细分）；4.3 → shared/；4.4 批注族 → annotations/、git/toc/linkRelations/mindmap/statusPill/aiEvents → integrations/、AI/Agent → agent/（原位）；4.5 → previews//shell//source/。

---

## 五、BlockNote 借鉴评估附录（2026-11 粗查）

### 5.1 许可证与复用边界

- `@blocknote/core`（含 react/ui 主体）：**MPL-2.0**。作为依赖使用无 copyleft 外溢；但**代码级复制其源文件进本仓库**会触发 MPL 文件级 copyleft（修改后的该文件需以 MPL 公开）→ 只借设计不搬代码。
- `@blocknote/xl-*` 高级扩展包（多光标协作、AI、多栏布局等）：**GPL-3.0 或商业双授权**，商业闭源产品不可直接依赖 GPL 版本 → 禁用。
- 结论：交互设计可借鉴；代码不可抄；xl 系列不可碰。

### 5.2 可借鉴的交互/设计（迁移后增强候选）

| BlockNote 设计 | 本项目现状对比 | 借鉴价值 |
|---|---|---|
| 统一块模型 + 每块 type/props/content 三要素 | 本项目已是块导向，但块类型借 Lexical 节点体系，形态不统一 | TipTap 迁移后建议以块模型对齐交互层，拖拽/菜单/slash 命令天然适配 |
| Side Menu（块左侧悬停出现，拖拽手柄与加号合一） | DraggableBlockPlugin 已高度类似（拖拽手柄+插入菜单合一） | 已对齐，可抄细节：菜单只在悬停块左侧出现而非每行常驻，减少视觉噪声 |
| Slash 菜单（斜杠触发块类型搜索插入） | 本项目**没有** slash 菜单，只有手柄加号菜单 | 高价值缺口，迁移后首选增强；斜杠触发与 markdown 输入规则无冲突 |
| 块类型转化（turn into）菜单 | 本项目无块类型互转（只能靠输入规则重建） | 中高价值 |
| 表格行列手柄悬浮添加、单元格内块编辑 | 本项目表格有 action menu 行列操作；单元格富文本但无嵌套块 | 表格交互可对齐其行列手柄的悬浮添加形态 |
| 选中多块后的批量操作（多块选择） | 本项目无多块选择 | 中价值 |
| 占位符按块类型区分（空标题显示「标题」） | 本项目全文档单一 placeholder | 低中价值 |
| 评论/批注基于块锚点 | 本项目批注是文本区间锚点（更细粒度） | 不借鉴，本项目更优 |
| 协作光标/实时协同 | 无（xl 且 GPL） | 不借鉴（许可证+需求均不符） |

### 5.3 明确不可复用的部分

- **markdown 层**：BlockNote 的 markdown 导入导出走 unified/remark 管道，是其官方承认的 lossy 辅助通道（HTML 块、嵌入、自定义块全部降级，往返不保格式），与本项目字节保真契约根本不兼容。**只能借交互，序列化层必须继续自研**——TipTap 迁移后仍需重建等价于 `markdownSourceMap` 的增量保真机制，这是本迁移的技术核心而非可选项。
- `xl-ai`/`xl-multi-column` 等扩展：GPL/商业授权。
- 其默认主题与组件库样式体系（与本项目 DESIGN.md token 体系冲突）。

### 5.4 迁移实施实证增补（2026-11-29，开发期定论）

以下结论在迁移开发中经源码级与 CDP 实证确认，修正/细化 5.1-5.3 的粗查判断：

- **默认 UI 组件体系在 0.57 已外移皮肤包**：`ComponentsContext = createContext(undefined)`，全部默认 UI 组件实现（侧菜单按钮、slash 菜单项、格式化工具栏按钮等）移入 `@blocknote/mantine` 皮肤包（需 mantine v8/9 双重依赖）。无皮肤时 `BlockNoteViewRaw` 内部 `defaultUIProps` 全部强制 false——`sideMenu={true}`/`slashMenu={true}` 等布尔开关在 0.57 是**死开关**；默认组件读 `useComponentsContext().XXX` 直接抛错。`BlockNoteView` 不存在于 0.57 导出（只有 `BlockNoteViewRaw`/`BlockNoteViewEditor`/`BlockNoteDefaultUI`）。**正确装配路径 = children 挂原生 Controller + 自定义组件**：Controller 管线（定位/显隐/拖拽 blockDragStart/End/键盘导航）与皮肤无关可直接复用，本项目已落地 `MarkdownSideMenuController`（`+` 插入按钮 + 拖拽手柄）与自定义 `SlashMenuBody`（对齐原版 picker 视觉）。不建议引入 mantine 皮肤包（依赖代价大且视觉需全量覆盖）。
- **官方样式表必须显式 import，无运行时注入机制**：`@blocknote/react/style.css`（为 core 编辑器 DOM 样式的超集，另含 react 组件样式）缺失时，有序列表序号链（`--index:attr(data-index)` → `content:var(--index)`）、bullet 圆点、checklist 划线、`.bn-block-content` flex 布局、表格 selectedCell/拖拽手柄等大面积失效。本项目经 `bnTheme.css` 顶部 CSS `@import` 引入（层叠顺序由 CSS 规范保证，不依赖 TS 模块图执行序），覆盖层叠无战争。
- **MPL-2.0 合规重写范例**：序号装饰插件（`numberedIndexing.ts`）对齐 BN IndexingPlugin 的算法思想（文档扫描+相邻同型连续计数+start 锚点+装饰投影），代码独立重写并做两处有意简化（前序性直接 +1 替代后向回溯链；全量重建替代增量 diff）——「借思想不搬代码」的具体执行形态。
- **PM DOM 非持久性教训（超出 BN 评估范围但属迁移核心知识）**：BN/PM 的 nodeview 重绘会整体替换 `.bn-block-outer` 载体节点，手工 `setAttribute` 投影的视图态会在同帧被抹除（fold 插件 CDP 实证）。**编辑器内一切视图态投影必须走 PM decoration 通道**（footnoteStatus/annotation 模式，meta 事务 `addToHistory:false`），这是与 Lexical 世界的根本差异。
- **schema spec override 的扩展段丢失面**：`createBlockSpec` override 不仅接管 render，`experimental_keyboard`/meta/indexing decorations 等扩展段全家桶都会丢失，需要逐项显式补回（checklist 交互、序号装饰均因此返工）。
- **slash 菜单缺口已闭合**：5.2 表中「本项目没有 slash 菜单」已在迁移中作为增强落地（`/` 唤起中文块类型菜单，表格项覆盖 3×3+表头语义），触发符通道依赖 inputRules 未命中放行机制（PM 插件按 priority 短路，全字符接管会饿死 SuggestionMenu 的 handleTextInput）。

---

## 附：本次梳理的已知限制

- **IME 中文输入**、**真实粘贴板（Office/网页来源）**、**撤销合并粒度**三类时序敏感行为本次只做了代码级核实，未在 dev 实例逐项实操。其中**单步撤销恢复字节**已由 CDP 端到端实证通过（E4 PASS，编辑→`execCommand('undo')`→自动保存后磁盘恢复原文），撤销保真另有 harness 实证（assemble 后 dirty 归零、输出回透传）；未覆盖的是**连续输入的撤销合并粒度**（几次 Ctrl+Z 分别回退多少），该行为依赖 Lexical history 的跨任务合并语义，合成输入无法忠实模拟。CDP 验收环境另有注意事项：dev 实例在调试期间可能被其他验收任务同时驱动，外部重载用例对编排顺序敏感（脏状态下外部修改走冲突路径而非静默重载——E5 曾因此假阴性，干净状态独立探针实证通过）。迁移验收时这三类必须人工实测：逐输入法试中文组合输入上屏、从 Word/网页复制粘贴、连续输入后多次 Ctrl+Z 观察合并粒度。
- `WorkbenchAnnotationPlugin`（约 60KB）与 `WorkbenchMarginNotes`（约 46KB）未逐行精读，集成点清单基于命令/tag/导出路径的交叉扫描，迁移设计阶段需补一次精读。
- 滚动恢复、窗口宽度 tier 等外壳行为未纳入本清单（与编辑器内核无关）。
- harness 的 Node 无头模式不做 DOM reconcile，节点视图层（装饰组件渲染、灯箱、弹层）不在其覆盖范围；保真链结论不受影响（序列化不经过视图层）。

---

## 附二：迁移验收实证记录（2026-11-29，TipTap 内核落地期）

本节记录迁移实施过程中产生的实证结论，作为验收方法修正与排障依据。功能域逐条验收结果以独立验收报告为准。

### F.1 性能基线实测（Node/headless，`scratch/tiptap-e2e/perf.bench.test.ts`，可复跑）

混合语法语料（标题/列表/表格/代码块/脚注/公式混合，中位值口径）：

| 语料规模 | 块数 | parseMarkdownToIr | irBlocksToBnJson | 全量 serialize | diff+markDirty+assemble 增量 |
|---|---|---|---|---|---|
| 113KB | 2,175 | 21.0ms | 2.6ms | 7.9ms | 5.5ms |
| 453KB | 8,700 | 67.4ms | 9.5ms | 26.5ms | 16.6ms |
| 905KB | 17,400 | 118.5ms | 24.9ms | 45.6ms | 33.4ms |

近线性扩展，无超线性拐点；905KB 文件一次按键增量的全链成本约 33ms（其中绝大部分在全量 serialize 的字符串拼接，assemble 本身远低于此）。DOM 渲染成本不在 headless 覆盖范围，需 CDP 大文件实测补充。

### F.2 CDP 验收环境结论（重要，避免误判）

- **全局 mouseMoved 钩子阻塞**：dev 实例的 `Input.dispatchMouseEvent` 之 `mouseMoved` 类型每个阻塞约 5 秒（`mousePressed`/`mouseReleased`/键盘事件/`insertText` 均瞬时）。tiptap 实例与 lexicalref 对照实例**同样现象**——是环境输入链（全局鼠标钩子的重试窗口）问题，与编辑器内核无关。验收技法：选区用「PM `setTextSelection` 落点 + Shift+ArrowRight 键盘扩展」（键盘事件必须带 `windowsVirtualKeyCode`/`nativeVirtualKeyCode`，否则不生效）；避免连续 mousemove。
- **tiptap 封装链下 PM 类名变形**：`TextSelection` 的 `constructor.name` 在 dev 下实证为 `_TextSelection`（tiptap 包装链），minify 后更不可靠——**判别 PM 选区/节点类型一律 `instanceof`（从 `@tiptap/pm/state` 导入），禁止构造器名字比对**。曾因名字比对导致 `facade.getSelection()` 恒 null（浮动工具栏/划词/批注锚定全链失效），已修复并回归。
- **CustomEvent 默认不冒泡**：跨层级 DOM 事件（如 `mc:annotation-intent` 在 editorDom 派发、根容器监听）要么声明 `bubbles: true`，要么监听端用 capture。项目惯例是同元素派发监听（`mc:link-edit` 模式），跨层时必须显式处理。
- **HMR 重载瞬态**：vite 全量重载后编辑器组件实例重建但 refs 清零，可能出现短暂空文档——切文件再切回即恢复，非产品 bug（生产无 HMR）。
- **E5 外部修改自动重载**：文件外部写入后需约 5 秒间隔才能稳定触发重载（生产既有 watcher 竞态，Lexical 参考实例同病对照实证），非迁移回退，验收时按 5 秒间隔编排。

### F.3 已实证的交互链路（CDP 9708 实例）

- 键盘选区 → 浮动工具栏浮出（九按钮全：粗体/斜体/下划线/删除线/行内代码/高亮/引用/标注/插入链接）→ 点击粗体 → `**` 正确落盘 → Ctrl+Z 撤销 → 磁盘逐字节恢复母本语料。
- 浮动工具栏「标注」→ `mc:annotation-intent` → 批注桥创建 → 创建卡（textarea）出现，全链打通。
- 表格操作菜单容器挂载（`.workbench-table-action-container`）、标题折叠按钮渲染、MinimalToc 标题条目与折叠徽标适配器接线完成。
- insert-reply/frontmatter-changed 事件已带 paneId 路由键（原版继承缺口根治：多面板并存时只有发起 pane 应答）。

### F.4 全量 CDP 验收终态（2026-11-29 22:46，wc_accept 验收专员，实例 CDP 9708/renderer 5301）

**结论：全功能域验收 PASS，无遗留已知缺陷。** 终态总表存档于 `scratch/tiptap-e2e/wc/wc-final-report.md`（探针 wc-00~203 系列可复跑）。

**P0 保真契约 12/12 PASS**：打开不编辑零 diff、tab 切换保真、单点编辑 diff 只落编辑区、undo 恢复、CRLF/BOM/无尾换行往返、frontmatter 信封保真、外部修改自动重载（5s 间隔的 watcher 竞态为生产既有项，lexicalref 对照同病）、脏文件防抖落盘、只读不可编辑、冲突检测/解决。

**语法渲染/编辑交互/交互插件全谱 PASS**：corpus 全谱 census；K1-K7 键盘矩阵；输入规则可达项全符合原版语义（不可达四件为 inert 复刻）；浮动工具栏九按钮、表格菜单、查找替换（含折叠联动）、划词菜单、slash 菜单（中文 12 项）、wiki `[[` 与 `@` typeahead、拖拽重排、`+` 按钮插入、只读侧菜单不渲染。

**验收期修复的四组真缺陷**（均经 CDP 实证闭环）：

1. **F-2 陈旧绑定家族**：`useCreateBlockNote` 在 `activeFilePath` 变化时整体重建 editor/facade，四个消费方组件用 `useRef` 一次性捕获首个实例创建的 resolver——文件切换后 TOC 跳转/划词菜单/gutter/链接弹层静默失效。统一改 `useMemo([editor, facade])` 换绑。roundtrip×4 回归全绿。
2. **BN 官方样式表缺失**：`@blocknote/react/style.css` 从未 import（包内无运行时注入机制）——有序序号/bullet 圆点/checklist 划线/flex 布局/表格样式大面积缺失。经 bnTheme.css 顶部 CSS `@import` 引入，覆盖层叠无战争（bnTheme 全部覆盖存活）。
3. **F-0/F-3 suggestion 族与侧菜单**：mcInputRules 全字符接管在 priority 短路处饿死 SuggestionMenu 触发符（`/`/`[[`/`@`），改为未命中放行；0.57 默认 UI 外移皮肤包致 sideMenu/slashMenu 布尔开关失效——改原生 Controller+自定义组件装配（MarkdownSideMenuController/SlashMenuBody）。六项 CDP 验收全 PASS。
4. **F-1 标题折叠三连**：(a) 根因——手工 setAttribute 投影在 PM 世界不成立（nodeview 重绘同帧替换 `.bn-block-outer` 载体抹除属性），迁移到 PM decoration 通道（meta-only 事务 `addToHistory:false`，typing 免疫/undo 隔离实证）；(b) measureRafRef 闩锁——rAF 饥饿期测量停摆，加 500ms timeout 双轨兜底；(c) T5 跨文件记忆——三轮修复历程（空块擦除 → docChange 抢先擦除 → 占位符文档欺骗），最终方案：`restorePending` 状态机（fileKey 变化置位、内容就绪才执行 restore）+ 单空段落占位符探测 + remember 双重守卫，擦除永远不可能先于恢复。终验 12/12 PASS。

**外围表面扫尾验收（同日 23:20 补验，全 PASS）**：MarginNotes 旁注栏 12/12（创建端到端/高亮精确性/锚点对齐 delta=0/滚动 glue 恒定/碰撞级联/点击定位居中偏差 1px/文件切换换绑/导出脚注端到端）；GitGutter 6/6（三类标记/git fixture 实证/文件切换换绑回归/折叠联动）。mn-05 卡片重叠为原版同款继承性限制（fallback 高度鸡生蛋问题，任意后续事务触发自愈），非迁移回归。

**未实测项（仅剩人工项，明示）**：**IME 中文组合输入、真实粘贴板（Office/网页）、连续输入撤销合并粒度**三类时序敏感行为 CDP 无法忠实模拟，需人工实测。

**CDP 验收方法论（防再踩）**：真实鼠标 click 合成必须先 mouseMoved 落地（全局钩子拖 6.2s）再 press/release；选区落点用 `facade.setSelection`（PM 原生）——DOM Range 会被 PM 内部陈旧 selection 覆写；装配结构变更后必须完整 reload 实例（HMR 对 JSX 结构补丁不可靠）；find 命中计数直读查找栏 DOM；vitest 全绿不代表实机行为正确（960/960 绿时 F-1/T5 仍实机 FAIL）。
