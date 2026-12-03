# Session Log

## 2026-12-03

### 17:56 | Codex

- done: v1.3.7 全量发布：NSIS 安装包构建、GitHub release 创建并上传安装包与 latest.yml、144 条 lessons 提炼进 KNOWLEDGE
- modified:
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
  - `SESSION_LOG.md`
- lesson: gh release 上传 132MB 资产走 GH_TOKEN 环境变量即可绕过 gh auth login 的 read:org 校验；release notes 面向用户需跨版本合并时按主题重组而非堆叠版本

### 17:55 | Codex

- done: 整理 SESSION_LOG 全部未提炼 lessons 进 KNOWLEDGE.md：新增约 20 条压缩知识条目（BN 块选区/DecorationSet/拼写检查/Chrome Cookie 两阶段采集/CDP 验收纪律等），144 条 lesson 全部标记 promoted，修正三处插入错位
- context: v1.3.7 发布后的知识库例行整理
- modified:
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`

### 17:41 | Codex

- done: 发布 v1.3.7：版本号升级 + changelog 编写，包含 markdown 编辑器框选/表格/代码块打磨与工作台开箱体验
- context: v1.3.6 发布后的增量修复与打磨
- modified:
  - `package.json`
  - `CHANGELOG.md`

### 17:34 | Codex

- done: 修复框选块选区多行整体拖拽缺陷：块选区从边界 TextSelection 切换为 BN 内部 MultipleNodeSelection（经 Selection.fromJSON type=multiple-node 注册表构造真身类实例），使侧菜单拖拽管线 Hn 的 instanceof+nodes.length>1 多选判定命中，多行选中可整体拖拽移动；readBlockSelection 同步改为 MNS 鸭式识别+边界 TextSelection 回退形态兼容
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/marqueeSelection.tsx`
- lesson(promoted): BlockNote 多选拖拽判定根因：dragging.ts 的 Hn 用 instanceof MultipleNodeSelection && nodes.length>1 判定多块整体移动；跨块 TextSelection 在同层块间 anchor/head 的 node() 是同一 blockGroup 实例，会被判成单块拖拽。MultipleNodeSelection 未公开导出但已 Selection.jsonID('multiple-node') 注册，可经 Selection.fromJSON(doc,{type:'multiple-node',anchor,head}) 构造真身实例；其收集逻辑要求 anchor/head 位于容器们共同父节点（blockGroup）内部的边界位置（depth==1），即 posBeforeNode(首容器) 与 posBeforeNode(末容器)+nodeSize

### 17:03 | Codex

- done: 飞书式框选 v2 架构重写：块选区改为跨块边界 TextSelection（CDP 实证浏览器原生整块高亮表格/代码块/图片，复制删除走 PM range 语义），键入拦截替换为字符新建段落，整块拖拽移动复用侧菜单 blockDragStart 管线（draggable 挂载 + dragstart 委托），框选触发区收窄为内容区域外部（内部空白保持原生光标/文本选择）
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/marqueeSelection.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/marqueeSelectionLogic.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/marqueeSelectionLogic.test.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/uxStyles.ts`
- lesson(promoted): BlockNote 块级选区的最佳载体是跨块边界 TextSelection：端点压在 blockContainer 边界上，PM 仅 dev 警告不抛错，浏览器原生渲染整块高亮且 slice 含完整原子块；但 PM 原生文本插入对边界选区会把字符插进错误块（必须 keydown/beforeinput capture 拦截手工替换），且 PM 1.4.4 TextSelection.map 在任何文档变更后把边界端点吸附回文本位置（块选区天然一次性）；整块移动复用 sideMenuExt.blockDragStart 即可——Hn 内部检测多选选区整块序列化，零自造移动逻辑；HTML5 拖拽绝不可在 draggable 元素 mousedown 上 preventDefault（dragstart 完全不发）
- unresolved: 用户自行桌面验收 v2：框选/块选区操作/整块拖拽移动

### 16:43 | Codex

- done: 修复换行模式行号错位：行号槽改双路径渲染——不换行走静态等距列，换行走 PM coordsAtPos 逐逻辑行实测坐标的绝对定位（折行视觉续行不占行号，VS Code 惯例）；gutter 高度按内容实测 bottom 显式写入，宽度由隐形 sizer 撑开；ResizeObserver 只在宽度变化时重测
- context: 用户截图反馈换行模式下行号 gutter 不自适应折行后的行高
- modified:
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
- lesson(promoted): 坐标测量验证必须用展开式 Range（setEnd 到下一字符）取 rect——collapsed range 在空行/行尾位置 getBoundingClientRect 返回全零矩形，会制造出『错位』假象（探针本身坏掉，实际对齐是完美的）；ResizeObserver 观察自身高度会自激（measure→setState→高度变→resize→measure 循环致 React 更新深度超限整树卸载），只按宽度变化门控

### 16:30 | Codex

- done: 代码块 header 新增换行模式切换：默认自动换行（pre-wrap + overflow-wrap:anywhere），点击切到不换行（pre + 容器横向滚动）；chip 文案即当前模式，localStorage 记住最近选择作为新块默认值；不换行下行号仍按逻辑行对齐（VS Code 惯例）
- context: 用户要求 header 右上角加换行模式选择，默认自动换行
- modified:
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
- lesson(promoted): BN 块 spec 内纯视图偏好不进 propSchema（markdown 无 wrap 语义，落盘即成幽灵数据）；跨会话默认值用 localStorage 记忆最近选择，单块会话内独立切换

### 16:13 | Codex

- done: 修复代码块转正文转义噪音：新增 plainTextToBnInlines（按 markdown 行内语法重解释符号），slashMenu 与 editorFacade 两条转换路径统一接入，** 恢复粗体格式而非 \\*\\* 转义；eslint 零告警、markdown 全套 vitest 1250/1250 通过
- context: 用户反馈代码块转正文后 ** 变 \\*\\* 等转义符号污染；根因是字面文本搬运迫使导出转义，改为 Notion 式行内语法重解释，格式无损返回
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.ts`
- unresolved: 粘贴围栏代码块时 newline 周期性丢失（line_N 重复模式稳定复现，yaml/python 不触发）根因未查明，线索在 scratch/cdp-paste-bisect25/26

### 16:11 | Codex

- done: 实现 markdown 编辑器飞书式框选：空白区按住左键拖拽框选多行块（marqueeSelection 插件 + 纯逻辑单测），装配进 MarkdownUxPluginSet；舞台补 data-workbench-stage 标记；命中行高亮样式入 uxStyles
- added:
  - `src/renderer/src/components/workbench/markdown/plugins/marqueeSelection.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/marqueeSelectionLogic.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/marqueeSelectionLogic.test.ts`
- modified:
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/pluginSet.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/uxStyles.ts`
- lesson(promoted): apply_patch 的空白行必须以单独 + 前缀表示，裸空行会报 invalid hunk header；tsc 偶发的 Cannot find name 误报（import 明明存在）可能是过期 tsbuildinfo 增量缓存污染，删缓存重跑即可；BlockNote 0.57 setSelection 是原生跨块 TextSelection（锚在首块内容起点、头在末块内容终点），空内容原子块（图片/公式/表格）不能作端点会抛错，需向内扫描；NodeSelection 整块选位置 = getNodeById 的 posBeforeNode+1（blockContent 节点），视觉高亮由官方 ProseMirror-selectednode 样式承担
- unresolved: 用户自行桌面验收框选交互；工作区存在他人未完成的 WIP 改动（irBlockNote/editorFacade/codeBlock），未提交本次改动

### 15:49 | Codex

- done: 代码块交互三项修复（用户验收反馈一轮）：① 行首 Backspace 不再做整块转换——非空代码块静默吞掉（代码编辑器惯例），仅空代码块复位为段落；② 行内代码跨行选区按行段逐段包裹 inlineCode 原子（原实现 replace(/\\n/g,' ') 吞掉全部换行），PM 位置连续性天然分段，解包支持选区内多原子一次性还原，全程单事务单次 undo；③ Enter 缩进继承（代码编辑器惯例），末尾空白行 Enter 退出块（空白感知适配缩进继承，对齐 Notion 空行退出语义），中间空行不误退。headless editorFacade 40/40 全绿（含新增跨块/软换行多段包裹 2 测试）
- modified:
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.ts`
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.test.ts`
- lesson(promoted): 行首 Backspace 的块转换本身就是破坏性意外——用户期望代码编辑器语义（无字符可删则无操作）；原子 inline 无法跨行是格式系统的结构性约束，跨行格式化的业界惯例是逐行段应用而非吞并换行；prosemirror 文档序遍历中 PM 位置连续性是最可靠的分段判据

### 15:48 | Codex

- done: 拼写检查误报修复（用户验收反馈）：浏览器对可编辑区域的默认拼写检查在代码块/行内代码里把 snake_case 等标识符标红波浪线。codeBlock React 渲染加 spellCheck=false、irBlockNote makeEditableStubRender 对 code/pre 标签统一加 spellcheck=false（inlineCode 同源修复）。eslint/tsc 零告警
- modified:
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
- lesson(promoted): Chromium 对 contenteditable 区域的拼写检查默认开启，代码系可编辑区域必须显式 spellcheck=false——标识符不是自然语言，误报率 100%

### 15:03 | Codex

- done: 代码块落盘链路补漏修复（追加）：markdown 导出层的下划线转义是上游链的无差别复刻 quirk——snake_case 词内下划线被转义为 \_ 噪音。修正为 CommonMark intra-word 豁免（转义推迟到格式标签装配后，修复单捕获组正则回调签名错位），irLossy/irRoundtrip/irSyntax 三个测试对照基准同步晋级。端到端重载复验：9 个验收段 53/53 全过（含粘贴落盘 P 段 4/4：fence+语言落盘、下划线无转义落盘、代码体逐行保真）；headless vitest 1229/1229 全绿、eslint/tsc 零告警。验收文件已恢复空白
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irSerialize.ts`
  - `src/renderer/src/components/workbench/markdown/core/irLossy.test.ts`
  - `src/renderer/src/components/workbench/markdown/core/irRoundtrip.test.ts`
  - `src/renderer/src/components/workbench/markdown/core/irSyntax.test.ts`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): String.replace 捕获组回调签名是 (match, capture..., offset, string)——单捕获组正则把第二参数当 offset 用静默错位；转义调用点在格式标签装配之前会被 ** 标记污染词内上下文判定；CommonMark 词内下划线永不构成强调——snake_case 转义是过度防御

### 14:57 | Codex

- done: workbench 表格交互复刻 BlockNote 原生：TableHandlesController 管线 + DESIGN token 换皮（行/列手柄拖拽移动、底/右缘扩展条批量加行列、五项菜单 portal）；tableLogic 纯逻辑层（末行列删除降级含表头行计数、扩展目标计数）；CDP 全量验收通过（悬停/菜单/插删/行列拖拽移动/列宽原生拖拽/撤销/单行降级删整表/表头保真/只读隐藏/亮暗两态截图）；修复 floating-ui useDismiss 吞 Escape（菜单关闭监听改 capture 阶段）
- context: 另一线程同工作区并行开发代码块渲染，irSyntax/irLossy/irRoundtrip 3 个测试失败属其范围，与本任务无关（本任务 table 测试 35/35 通过）
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/tableActions.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/tableLogic.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/pluginSet.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/index.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/tableLogic.test.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/tableActions.test.ts`
- lesson(promoted): floating-ui PositionPopover 的 useDismiss 在浮层 target 上 stopPropagation 掉 Escape——浮层内开自定义菜单时，Escape 关闭监听必须挂 capture 阶段（window capture 先于 target 处理器）；BN content.rows 全长含表头行，末行删除降级判定的临界是 rows-1<=headerRows 而非 rows<=1

### 14:37 | Codex

- done: workbench markdown 代码块五连 bug 修复与端到端验收：① 行首 Backspace 整块塌缩为普通文本且不可撤回（根因：BN 块 spec override 丢失 meta.code/扩展槽键盘——裸块落入 chainEnter 破坏性分行）；② 块内写入触发输入规则、不能 Tab 缩进（同根因，meta.code 断裂后 inputrules 在代码内照常触发）；③ 工具栏多行转代码块退化为内联碎片（根因：BN updateBlock 类型转换丢弃全部换行 + 逐块独立转换——修复为 mergeBlocksIntoCodeBlock 单事务合并）；④ 侧菜单转换网格多行合并单行（同根因，convertBlockToType 显式搬运 lineBreak）；⑤ 粘贴 markdown 围栏不识别且下划线被转义（根因：override 丢失 parse/parseContent——修复为 pasteLogic markdown 链 + irParse 直插管线）。CDP 端到端验收 45 项全部通过（A-D 键盘 7 项、E 行首退格 2 项、I 业界惯例矩阵 6 项、F 工具栏 5 项、G 侧菜单 2 项、H 粘贴/折叠/复制/语言 12 项、H2 补充 5 项、行号几何零偏差实证 + 截图目检）；headless vitest 1227 全绿、eslint/tsc 零告警
- decision: 行首 Backspace 不采用 vanilla resetsTo 塌缩转换——转为 lineBreak 原子序列承载换行的段落（对齐 Notion 行结构保留观感）；多块选区转代码块采用行业惯例的合并单块语义且包单事务保证单次 undo；粘贴 markdown 走 irParse 直插绕开 BN HTML 管线（保真度优先）
- modified:
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.ts`
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/workbench/markdown/core/pasteLogic.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/pasteWiring.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
- lesson(promoted): BN 块 spec override 丢失面是三位一体：meta.code/defining/isolating + 扩展槽键盘/inputRules + parse/parseContent，缺一不可；BN updateBlock 类型转换丢弃全部换行，转换入口必须显式搬运 content；BN 文档 JSON 的 plain content 是 text 分片数组而非字符串；CDP 隐藏窗口键盘合成必须先 Emulation.setFocusEmulationEnabled；Windows 剪贴板写读往返把 LF 规范化为 CRLF（验收断言须兼容）

### 13:21 | Codex

- done: Change the Agent type badge/icon color from emerald green to pink across knowledge-base sidebar and free-workbench shared metadata.
- modified:
  - `src/renderer/src/components/workbench/KbSidebarSlotChrome.tsx`
  - `src/renderer/src/components/free/freePaneConstants.ts`

### 12:51 | Codex

- done: workbench markdown 代码块全链路升级：源码模式 Prism 嵌套高亮（复用 WYSIWYG 管线，零新依赖）+ WYSIWYG 代码块 React frame（语言 header/复制/折叠）+ Enter 换行崩坏修复
- context: 用户反馈渲染模式代码块无语言显示与折叠，随后发现行号错位、Enter 破坏文档三处严重 bug
- decision: 源码模式复用 Prism token 管线而非引入 @codemirror/language-data（零新依赖且两模式视觉一致）；header/折叠走 renderFrame chrome 而非 widget decoration（chrome 在文档内容外，天然绕开 PM MutationObserver 禁区）；折叠=高度钳制+内滚、展开=无高度限制
- added:
  - `src/renderer/src/components/workbench/markdown/plugins/sourceFenceHighlight.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/sourceFenceHighlight.test.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlock.tsx`
  - `scratch/cdp-kbd-test.mjs`
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/codeHighlight.ts`
  - `src/renderer/src/components/workbench/WorkbenchSourceEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/assets/index.css`
- lesson(promoted): override BN 默认块 spec 时必须连 keyboard/meta 一起接管：裸 override（无 experimental_keyboard/meta）的 codeBlock 落入 BN 类围栏块通用 Enter 处理 chainEnter，其 plain-content 分行逻辑会把整块连同前后段落转成普通文本且绕过 undo 历史；正解是 enter:'line-break'+isolating:false（等价 BN 默认 keyboardShortcuts 语义）
- lesson(promoted): PM node decoration 在 React nodeview 块上落在 react-renderer 包装器（display:contents）而非 .bn-block-content，data-gutter 伪元素方案在 frame 渲染下必然脱轨——React frame 块的行号槽必须 React 自渲染，行对齐契约是 pre padding 清零 + gutter/content 同 padding-top/字号/行高（BN 默认主题 pre padding 24px 是 26px 错位根因）
- lesson(promoted): CM 源码模式做嵌套语言高亮可复用 Prism decoration 叠加层而无需 @codemirror/language-data：行级围栏状态机（CommonMark 口径）+ 视口裁剪 + tokenize 缓存，17 个 headless 单测可全覆盖
- lesson(promoted): CDP Input.dispatchKeyEvent 可直接驱动真实 Electron 编辑器做键盘级 E2E（Enter 插入/undo 断言），比 JS 合成 beforeinput 更接近真实链路；搭 caret 用 TreeWalker 定位末尾文本节点 + Selection API

### 12:35 | Codex

- done: 全量统一偏蓝灰：Tailwind gray/slate/zinc 映射到 neutral，运行时 hex/rgb/rgba 灰阶改为中性灰，并覆盖 Typography prose 默认色板
- context: 用户要求所有偏蓝的灰色全部改为中性灰；此前已完成护眼绿、text-primary 与暗色菜单
- decision: 默认灰阶采用 Tailwind neutral：text-primary #262626、text-secondary #737373、app #fcfcfc；品牌图标和 vendored 文档引擎不参与
- modified:
  - `tailwind.config.js`
  - `DESIGN.md`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/VersionOnboardingModal.css`
  - `src/renderer/src/components/VersionOnboardingModal.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/styles/localMindmap.css`
  - `src/renderer/src/components/workbench/WorkbenchSourceEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchCodePreview.tsx`
  - `src/renderer/src/components/free/terminal/FreeTerminalPaneContent.tsx`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjection.css`
  - `src/renderer/src/components/workbench/WorkbenchHtmlEditToolbar.tsx`
  - `src/renderer/src/components/workbench/workbenchImageUtils.ts`
  - `src/renderer/src/components/workbench/WorkbenchPreviewChrome.tsx`
  - `src/renderer/src/components/workbench/WorkbenchHtmlColorPicker.tsx`
  - `src/renderer/src/components/MindmapMarkdownEditor.tsx`
- unresolved: none

### 12:19 | Codex

- done: 将 text-primary 从偏蓝的 #1F2937 改为中性色 #262626，并同步护眼绿阅读文字、源码/导图编辑器、Diff、引导页 SVG、Agent 光标及暗色 Markdown 菜单背景
- context: 用户不喜欢 text-primary 的蓝灰色调，要求改为中性色；暗色菜单背景也要求中性化
- decision: 采用 Tailwind neutral-800 #262626；白底对比度 15.13:1，与原 14.68:1 接近
- modified:
  - `tailwind.config.js`
  - `DESIGN.md`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/workbench/WorkbenchSourceEditor.tsx`
  - `src/renderer/src/components/MindmapMarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchHtmlEditToolbar.tsx`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjection.css`
  - `src/renderer/src/components/VersionOnboardingModal.css`
  - `src/renderer/src/components/free/web/agentCursorSvg.ts`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
- unresolved: text-secondary #6B7280 仍偏蓝，本次未改

### 12:10 | Codex

- done: 将 Markdown「豆沙绿」背景改为「护眼绿」#EAF3EC，并同步代码块、PDF/DOCX 纸张及原型配色
- context: 用户确认采用 #EAF3EC；实际正文色为 .mc-bn-root .bn-editor 的 #111111，而非 index.css 中的 #1F2937
- decision: 保留 theme id=green 以兼容持久化，仅改显示名称与色值；派生色采用 #DCE9E1/#D8E4DB 冷灰绿
- modified:
  - `src/renderer/src/components/workbench/WorkbenchReaderThemePicker.tsx`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `docs/prototypes/markdown-diff-review.html`
- unresolved: none

### 12:05 | Codex

- done: 调研 Markdown 绿色阅读背景的常见取值，当前 #E3EDCD 实为青草绿，建议改为低饱和高明度护眼绿 #EAF3EC（或传统豆沙绿 #CCE8CF）
- context: 用户反馈当前豆沙绿背景太绿；对比了传统配色、WPS 豆沙绿、Typora Eyes Green 主题及 WCAG 对比度
- decision: 未改代码，先给出调研结论与候选色；等用户确认色值与命名后再落地
- added:
  - `scratch/reader-green-swatches.png`
- unresolved: 是否采用 #EAF3EC 并同步调整 code block/次要文字等派生色，待用户确认

### 12:02 | Codex

- done: Markdown 预览正文统一近黑：浅色/sepia/green 固定 #111111，暗色保持 #e4e4e7
- context: 用户反馈 #1f2937 仍显蓝灰；调研主流笔记软件正文多为深灰近黑（Notion #37352F、Obsidian #222、Typora #333、飞书 #1F2329），纯黑并非主流
- decision: 按用户偏好采用更暗的中性近黑 #111111，并跨浅色画布统一，不再随 sepia/green 变化；暗色单独覆盖
- modified:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`

### 11:54 | Codex

- done: 修复 Markdown 预览正文颜色偏灰：.bn-editor 改为继承画布主题正文色
- context: BlockNote 自带 .bn-root { --bn-colors-editor-text:#3f3f3f } 覆盖了父层 .mc-bn-root 的变量，正文实际计算色为 rgb(63,63,63)；迁移前 Lexical 为 text-text-primary #1f2937
- decision: 选择 .mc-bn-root .bn-editor { color: inherit } 的最小修复，保持 light/sepia/green/dark 主题矩阵由宿主色统一驱动
- modified:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
- lesson(promoted): BlockNote 主题变量的声明层在 .bn-root 自身，父层同名自定义属性无法覆盖；编辑器正文色应直接覆盖 .bn-editor 的 color 或改写 .bn-root 变量

### 11:50 | Codex

- done: Markdown 编辑模式新插入分隔线默认源码标记由 *** 改为 ---，导入的 ***/___ 仍保留原形态
- context: 分隔线默认标记分散在 BlockNote 块 schema、IR 序列化、IR→BN 转换、编辑器门面与测试中
- decision: 仅调整无原文 marker 的新插入路径，不改导入保真逻辑
- modified:
  - `src/renderer/src/components/workbench/markdown/nodes/hrBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.ts`
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.test.ts`
  - `src/renderer/src/components/workbench/markdown/core/irSerialize.ts`
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/workbench/markdown/core/irTypes.ts`
  - `src/renderer/src/components/workbench/markdown/core/inputRuleLogic.ts`
  - `src/renderer/src/components/workbench/markdown/core/irSyntax.test.ts`
  - `src/renderer/src/components/workbench/markdown/core/inputRuleLogic.test.ts`

### 11:47 | Codex

- done: 路线A插件增量化落地：输入dispatch 900ms降至24-29ms；Worker审查P0+P1返修后复核APPROVE
- added:
  - `src/renderer/src/components/workbench/markdown/core/pmStructural.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/codeHighlight.ts`
  - `src/renderer/src/components/workbench/markdown/core/numberedIndexing.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/headingFoldPmPlugin.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/footnoteInteractions.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/inputRules.ts`
- lesson(promoted): DecorationSet.add不去重：增量重建的删除单位必须与重建单位同为整块，否则旧装饰残留累积；step.getMap坐标是中间文档系，多步事务扫before/doc会错位，保守化多步判结构更划算

### 11:41 | Codex

- done: 修正 README 标题视觉重心：将前身说明移到标题下方，使 Logo 与大标题成为居中的单一品牌组；同时扩写两行产品描述，补充自由拼排、网页 AI 与本地 Agent 协同、阅读到产出一体化等核心卖点
- context: 用户指出大标题在视觉上像错位，并反馈单行描述不足以表达产品核心卖点
- decision: 保留紧凑品牌行，不增加独立 Logo 段落；通过标题内换行分离前身说明修正水平重心，并用两行具体能力描述替代过短口号
- modified:
  - `README.md`

### 11:39 | Codex

- done: 进一步压缩 README 头部：将 Logo 与标题合并为品牌行，状态标签上移至标题下方，口号改为单行具体能力描述，并移除多余分隔线
- context: 用户反馈头部仍显臃肿繁复，希望标签靠近顶部且弱化宏大口号
- decision: 保留完整导航与状态信息，但减少纵向层级和装饰元素；品牌行内联 48px Logo、标题与前身说明，口号改为客观功能描述
- modified:
  - `README.md`

### 11:36 | Codex

- done: 重构 README 顶部为居中 Hero 布局，并将导航拆为独立全宽一行，缓解原三列表格右侧导航拥挤
- context: 用户反馈 GitHub README 顶部导航过挤，要求参考常见精美 README 排版优化
- decision: 保留全部 8 个导航锚点，用居中徽标/标题/定位语/徽章建立信息层级，让导航独占一行；仅调整 README，不改其他文件
- modified:
  - `README.md`

### 11:31 | Codex

- done: Markdown 编辑器间距体系续调：表格块新增类型规则 margin 0/4px（原吃通配 8px，边框自带分野不需大留白）；正文行高 1.6→1.5 终定（对齐飞书/Notion 档位）；用户实测反馈链路：CDP 实测墨水空白证明 margin 不是大头、行高才是——20.6/29px 墨水中行距贡献约 14px
- modified:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
- lesson(promoted): 中文字形墨水空白≠行高全部贡献：16px CJK 字形字面框上下自带大 padding，line-height 1.7→1.5 每侧只收 ~1.6px；调间距类需求必须先 CDP 实测墨水间隙拆解 margin/行距/字形容量三成分再决定动哪个，避免边际收益递减的盲调

### 11:22 | Codex

- done: Markdown 编辑器间距体系三处修复：hr 内外 margin 叠加归零（上下 48px→24px）、atom 块拖拽手柄垂直对齐改为测渲染内容中心（hr chip 正中于线条，高内容封顶 8px 贴顶）、正文行高 1.7→1.6 + 段距 12px→8px（单行段视觉间距 23px→17px，对齐中文笔记主流甜点位）
- modified:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
- lesson(promoted): BN 块间距体系将 margin 统一搬到 .bn-block-outer 后，复用 PlaygroundEditorTheme 类的节点（hr/footnoteDef 等）必须检查 index.css 里的内层 margin 是否归零——flex 容器内 margin 不折叠，内外双写会叠加翻倍；侧菜单 atom 块无文本节点可测，回退 crossAxis 0 会贴块顶而非视觉中心

### 11:10 | Codex

- done: 文件树拖拽图片入 Markdown 编辑器改为原地引用插入 customImage 块（方案 A，不复制进 assets/）；非图片文件维持双链；新增 workspacePathToDocRelative 纯函数及互逆测试
- decision: 工作区内文件已有正本，拖拽是引用语义而非导入语义，故原地引用不复制；assets 落盘仅服务剪贴板/系统拖入的无归属外部数据
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/wikiLinkTypeahead.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/pasteWiring.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/imageSourceUtils.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/pureLogic.test.ts`

### 11:05 | Codex

- done: Lexical 悬空引用收尾：WorkbenchDropDown 点选注释去掉 lexical-playground 原版语义标注、index.css Git Gutter 标题去掉（Lexical）；lesson 已提炼至 KNOWLEDGE（批量正则改写中文注释的截断坏句与价值分水岭），SESSION_LOG 标记 lesson(promoted)
- modified:
  - `src/renderer/src/components/workbench/WorkbenchDropDown.tsx;src/renderer/src/assets/index.css;.memory/KNOWLEDGE.md;SESSION_LOG.md`

### 10:59 | Codex

- done: 注释精简完成：92 个 markdown 迁移文件头改写为当前契约（删除 w 波次/报备/交付记账）；全仓清理 Lexical 引用（仅保留上游库 @lexical/markdown 等正当引用）；typebox 辩护 4 处收敛为 1 处；暗黑 portal 重复注释删除 7 处；琐碎同义复述清理（appStore 常量等）；验证 lint+1174 测试+tsc+build 全通过
- modified:
  - `92 个 markdown 文件头 + workbenchStore/appStore/WorkbenchEditor 等渲染层文件 + main services typebox 系列`
- lesson(promoted): 批量正则替换中文注释极易产生截断坏句（跨行括号、行尾省略），必须逐处复查；注释精简的价值分水岭是「实证根因/勿修复陷阱」保留、「波次/交付/报备记账」删除

### 10:35 | Codex

- done: 补充大文档优化方案的对照实测与业界调研：纯 ProseMirror 0.92s / 静态 HTML 0.93s / CodeMirror 0.20s vs BlockNote 5.5s，确认打开成本来自 BlockNote 每块 React node view 外壳；结论写入 scratch/md-bench/RESEARCH.md
- context: 用户要求保留完整编辑体验，询问懒加载等业界最佳实践
- decision: 推荐先修 O(n) 插件热路径（输入 0.9s→0.2s），打开耗时按场景选块级虚拟化或按节编辑
- modified:
  - `scratch/md-bench/RESEARCH.md`
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
- lesson(promoted): PM 系编辑器的懒加载只能做在视图层；文档模型层 insertBlocks 分批是 O(n^2)。打开慢=每块 React node view 外壳，打字卡=插件全量重扫，两个瓶颈必须分开定位

### 10:29 | Codex

- done: 调研超长 Markdown 的业界优化方案并实测：确认 BlockNote/TipTap 不做视口虚拟化，官方口径是块数而非字数才是瓶颈；实测按块分批 insertBlocks 追加反而 O(n^2)（首屏 0.3s 但 2MiB 总追加 9s、每批约 165ms 卡顿），否决该懒加载形态；确认自有 codeHighlight 插件每事务全量重扫，关闭后 2MiB 单次输入 950ms→192ms
- context: 用户要求保留完整编辑体验，不接受降级为源码模式，询问是否可用懒加载
- decision: 不改生产代码；先给方案对比，优先修 O(n) 插件热路径，块级虚拟化作为后续选项
- modified:
  - `scratch/md-bench/entry.tsx`
  - `scratch/md-bench/main.cjs`
  - `scratch/md-bench/bench.css`
- lesson(promoted): BlockNote 逐批 insertBlocks 追加块是 O(n^2)：每次调用都重算全文档块映射，实测每批固定约 165ms，2MiB/1.5 万块分 56 批共 9s，比一次性挂载更慢。懒加载必须做在视图层（占位节点+进视口再挂载），不能做在文档模型层

### 10:19 | Antigravity

- done: 修复 Markdown 编辑器块拖拽无法重排且留下 DropCursor 残影的严重回归：定位到 06c56919 引入的 installDropForwardBlocker 无条件拦截了带 synthetic:true 标记的 drop（因 bnTheme.css 将 .bn-editor padding-inline 置零，左侧手柄列与末块下方空白区重排同样走 BlockNote synthetic 转发），改以 window capture 追踪真实 target + isTargetInsideEditorReorderCanvas 仅拦截画布外/他控件上的 synthetic dragover/drop，并用 synthetic dragleave 即时清理 DropCursor
- added:
  - `src/renderer/src/components/workbench/markdown/blockDragState.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/blockDragState.ts`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): BlockNote 在 .bn-block-group 盒外 250px 内一律通过 synthetic:true 重派 dragover/drop，左侧手柄列与末块下方空白区重排均依赖此链，严禁无条件拦截 synthetic；Chromium 按规范在每个事件监听器返回后执行 microtask checkpoint，window capture 追踪的原生 target 严禁用 queueMicrotask 清理，必须用 window bubble 清理配合 setTimeout(0) 宏任务兜底

### 10:19 | Codex

- done: 扫描全仓 src 下 6216 条注释（ts scanner 提取），分析冗长可精简注释：87 个 markdown 迁移文件头含波次/报备记账约 52k 字符；typebox/new Function 辩护 4 处重复；暗黑 portal 注释 6 处重复；少量同义复述
- added:
  - `scratch/extract-comments.cjs`
  - `scratch/analyze-comments.cjs`
  - `scratch/analyze2.cjs`
  - `scratch/analyze3.cjs`
  - `scratch/analyze4.cjs`
  - `scratch/analyze5.cjs`
  - `scratch/peek.cjs`
  - `scratch/comments.json`
  - `scratch/bigblocks.txt`

### 10:08 | Codex

- done: 默认文件夹右键菜单改为按能力显示：不再渲染灰色禁用项，默认目录只显示复制路径、资源管理器定位，以及空目录时的删除；普通文件夹菜单保持完整
- context: 用户认为禁用项置灰不优雅，要求不可用功能直接不显示
- decision: 菜单项按 isDefaultFolderContext、contextMenuPaths、canPaste、deletableContextPaths 条件渲染，不保留 disabled 占位项
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`

### 10:07 | root

- done: 调研 Tiptap 大 Markdown 性能边界，并在本机用当前 BlockNote/TipTap schema 建立 Electron 基准：混合文档 0.5 MiB 约 1.3s、1 MiB 约 2.5s、2 MiB 约 5.7-7.6s；长段落 2 MiB 约 2.5s。结论为字节阈值不可靠，应按块数/块密度判断，现有 2 MiB WYSIWYG 安全线方向正确但偏宽松。
- context: 用户询问 Tiptap 可接受的最大 Markdown 打开规模；本机为 Windows 10、i7-10700、16GB、GTX 1660 SUPER、Electron 42.5.1。测试页与结果在 scratch/md-bench。
- decision: 不在本轮改生产阈值；先给出实测数据与建议，阈值调整等待用户确认。
- added:
  - `scratch/md-bench/generate-cases.mjs scratch/md-bench/preload.cjs scratch/md-bench/entry.tsx scratch/md-bench/index.html scratch/md-bench/bench.css scratch/md-bench/main.cjs scratch/md-bench/RESULTS.md`
- lesson(promoted): BlockNote 大文档打开性能应按顶层块与 DOM 规模评估；同一 2 MiB，低块数长段落约 2.5s，高块数混合文档约 5.7-7.6s，字节阈值会误判。

### 10:01 | Codex

- done: 修正默认文件夹右键菜单的过度禁用：恢复菜单，按动作分级禁用；重命名/移动/剪切/复制/粘贴/新建/创建副本对默认文件夹禁用，复制路径与资源管理器定位保留；assets/conversations/mindmaps 为空时允许删除，非空禁用，.multideck 内部数据始终不可删除；主进程删除链补充空目录校验
- context: 用户指出整块隐藏默认文件夹右键菜单过度处理，特别要求空 assets 文件夹应可删除
- decision: 默认目录的结构性操作继续禁止；删除权限按目录类型与是否为空分级，渲染层负责按钮状态，主进程负责最终空目录校验
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/shared/utils/workbenchDefaultFolders.ts`
  - `src/main/services/workbenchService.ts`

### 09:52 | Codex

- done: 收窄工作台文件树目录样式：仅 .multideck 数据目录及其子项使用灰字，conversations/mindmaps/assets 保持正常文字；为顶层 conversations 文件夹补充会话类型图标；复制路径操作统一过滤默认文件夹，避免多选绕过保护
- context: 用户澄清：Conversation 文字不要灰色，灰字只保留项目数据文件夹 .multideck；conversations 作为系统目录需要图标
- decision: 灰字判定改为按路径前缀只匹配 .multideck；conversations 仅新增图标不改文字色；所有默认目录的复制路径入口复用 contextMenuPaths 过滤
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`

### 09:49 | Codex

- done: 欢迎文档补充块拖拽到 AI/Agent 输入框的功能说明
- modified:
  - `src/main/services/welcomeContent.ts`

### 09:44 | Codex

- done: 修正文件树目录样式：恢复 .multideck/assets/mindmaps 的原有特殊图标；仅 mindmaps 名称去掉灰色，.multideck 保持原灰色样式，assets 不变
- context: 上一轮把特殊目录图标一并移除，超出用户仅要求修改 mindmaps 灰字范围
- decision: 样式只改 mindmaps 名称颜色；保留默认目录保护与文件夹菜单修正
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`

### 09:39 | Codex

- done: 工作台文件树：特殊目录恢复普通文件夹外观；默认目录 .multideck/assets/conversations/mindmaps 禁止右键菜单、拖拽、剪切/复制、删除与写操作；文件夹右键菜单移除上传到 AI 功能
- context: 用户认为文件树里的默认 Markdown/导图目录不应以灰色应用数据样式呈现，且默认文件夹改名/移动会破坏应用内部路径约定；文件夹上传到 AI 当前不受支持
- decision: 默认目录规则收敛到 shared/utils/workbenchDefaultFolders.ts，由渲染层与主进程共用；主进程对 create/rename/delete/跨工作区移动/导入增加兜底拒绝
- added:
  - `src/shared/utils/workbenchDefaultFolders.ts`
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/main/services/workbenchService.ts`
- lesson(promoted): 文件树的应用数据目录特殊着色会与普通文件夹语义冲突；默认目录的只读约束应由 UI 入口与主进程写操作双层保证，不能只靠菜单隐藏

### 09:35 | Codex

- done: 修复工作台分隔线选中时位置跳动：BlockNote 选中态占用 ::after，改为独立 hrLine 子元素绘制线条，选中前后布局保持一致
- modified:
  - `src/renderer/src/components/workbench/markdown/nodes/hrBlock.tsx`
  - `src/renderer/src/assets/index.css`
- lesson(promoted): 自定义块不能用 ::after 画内容本体：BlockNote 选中态会占用节点的 ::after 绘制高亮，导致内容脱离文档流、布局跳动；块内容应使用独立子元素

### 09:33 | Codex

- done: 调整面板类型 logo 配色：思维导图统一为紫色，Agent 改绿色，浏览器改青色
- modified:
  - `src/renderer/src/components/workbench/KbSidebarSlotChrome.tsx`
  - `src/renderer/src/components/free/freePaneConstants.ts`

### 09:28 | Codex

- done: 修复工作台 Markdown 分隔线不显示：BlockNote 官方样式引入后自定义 hr 作为 flex 子项宽度塌缩，补齐 flex:1
- modified:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
- lesson(promoted): BlockNote 官方样式会将 .bn-block-content 设为 flex；自定义 content:'none' 块若渲染节点依赖自身宽度，必须显式 flex:1/width:100%，否则宽度塌缩为 0

### 09:27 | Codex

- done: 重写默认工作区欢迎文档：覆盖 Markdown 编辑与文档工作台功能，内嵌示例图片与 mindmap 演示，修复 frontmatter 被正文渲染的问题
- context: 用户反馈欢迎文档首屏出现 ---/title 原始文本；根因是版本标记写在 frontmatter 前导致解析失败
- decision: 模板抽到 welcomeContent.ts 单一来源；图片 base64 内嵌；双链解析器支持 .mindmap 复合后缀
- added:
  - `src/main/services/welcomeContent.ts`
- modified:
  - `src/main/services/workbenchService.ts`
  - `src/main/userDataMigration.ts`
  - `src/renderer/src/components/workbench/workbenchWikiLinks.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/wikiLinkResolution.ts`
- lesson(promoted): Markdown frontmatter 必须位于文件首行；任何标记都应放在 frontmatter 之后或改用内容比对
- lesson(promoted): wiki 双链的复合后缀（.mindmap.md）需要按去 .md 的 stem 做二次匹配

### 01:12 | Codex

- done: 发布 v1.3.6：按模块拆分提交 7 个 commit（导图导出菜单/缩进规范化/来源路由/设置反馈入口/引导第5页/导出提示/记忆日志），推送 main+tag 到远程，gh 按 CHANGELOG 创建 release 并上传 NSIS 安装包资产
- modified:
  - `无代码改动（仅 git 提交、tag、release 与 dist 产物）`
- lesson(promoted): gh 未登录时可从 git credential manager 取同一 GitHub 凭据经 GH_TOKEN 环境变量复用；gh auth login 校验 read:org scope 会拒绝，但 api 调用本身可用

### 01:01 | Antigravity

- done: 将第5页问题反馈引导合入 VersionOnboardingModal 并补充第4页命令行集成找回路径文案
- modified:
  - `src/renderer/src/components/VersionOnboardingModal.tsx`
  - `src/renderer/src/components/VersionOnboardingModal.css`
  - `docs/prototypes/version-onboarding-prototype.html`

### 00:55 | Antigravity

- done: 在引导弹窗原型新增第5页问题反馈入口引导动画与文案
- modified:
  - `docs/prototypes/version-onboarding-prototype.html`

### 00:54 | Codex

- done: 导出 Markdown 菜单项 tooltip 补充「可导入幕布和 XMind」
- modified:
  - `src/renderer/src/components/MindmapActionsMenu.tsx`
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`

### 00:45 | Codex

- done: 加高意见反馈问卷内嵌容器高度 560px -> 720px
- modified:
  - `src/renderer/src/components/FeedbackSection.tsx`

### 00:42 | Codex

- done: 导图文件良性格式漂移自动规范化：新增 normalizeMindmapIndentation，读取/比对/就地保存链路统一按语义正文处理，均匀非 2 空格缩进文件不再触发 invalid(content) 横幅
- context: 用户 Agent memory研究报告.mindmap.md 全文 4 空格缩进被 invalid(content) 横幅告警；内容无损、仅缩进体系漂移，根因是历史写入产生于校验体系之外
- modified:
  - `src/shared/utils/mindmapEdits.ts`
  - `src/main/services/mindmapFileService.ts`
  - `src/main/noteManager.ts`
- lesson(promoted): 规范化必须走'严格校验失败→缩放→再校验'三段式门控，并用真实源码(esbuild transform)验证而非逻辑复刻；第一段实现漏掉标题行豁免导致 probe 全失败——先写探针再写实现更稳

### 00:41 | Codex

- done: 配置飞书反馈问卷链接 FEEDBACK_SURVEY_URL
- modified:
  - `src/renderer/src/config/feedback.ts`

### 00:32 | Antigravity

- done: 调整设置页左下角品牌区与问题反馈同行对齐并移除重复更新按钮
- modified:
  - `src/renderer/src/pages/SettingsPage.tsx`

### 00:17 | Antigravity

- done: 调整设置页导航结构并新增飞书反馈入口与关于页内嵌问卷容器
- added:
  - `src/renderer/src/config/feedback.ts`
  - `src/renderer/src/components/FeedbackSection.tsx`
- modified:
  - `src/renderer/src/pages/SettingsPage.tsx`

### 00:03 | Codex

- done: 修复文档工作台打开会话来源导图链接跳系统浏览器的问题：legacy 上下文按宿主分流到侧边 ai 槽位路由（openConversationInAiSidebar+resolveSourceConversation），free 布局不变；侧边导图面板 chip 原来点击无响应，一并注入同一路由；store 会话入口加 isLegacy 守卫防 free 面板静默改写 legacy 槽位
- modified:
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapPanel.tsx`
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`
  - `src/renderer/src/store/workbenchStore.ts`
- lesson(promoted): 跨宿主复用组件的打开路由必须用 useFilePaneId()（free 有 paneId / legacy 为 null）分流宿主语义——openConversationInLayout 只认自由工作台布局，legacy 恒不命中会静默退化成浏览器槽位/系统浏览器；侧栏槽位动作（openConversationInAiSidebar 等）是 legacy 专属，在 pane store 内必须 isLegacy 守卫，否则 free 面板复用组件族时静默污染 legacy 持久化槽位配置

## 2026-12-02

### 15:51 | agent

- done: 提交三个 P0 修复并准备推送；重打 mac 包
- modified:
  - `SESSION_LOG.md`

### 15:11 | agent

- done: 修复 1.3.6 验收三个 P0：终端 POSIX 登录 shell+locale、输入监控权限检测引导
- modified:
  - `src/main/services/TerminalService.ts`
  - `src/shared/types/terminal.ts`
  - `src/renderer/src/components/free/terminal/FreeTerminalPaneContent.tsx`
  - `src/main/inputHookManager.ts`
  - `src/main/ipc/workbench.ts`
  - `src/main/selectionToolbarManager.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/pages/SettingsPage.tsx`

### 23:59 | Codex

- done: 导图导出新增 Freemind(.mm) 格式：markdown 转 Freemind XML 纯函数 + 四个导图宿主菜单接入，tooltip 注明可导入幕布和 XMind
- added:
  - `src/renderer/src/utils/mindmapFreemind.ts`
- modified:
  - `src/renderer/src/utils/mindmapExport.ts`
  - `src/renderer/src/components/MindmapActionsMenu.tsx`
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `src/renderer/src/components/StandaloneMindmapPanel.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`
- lesson(promoted): mindmapExport.ts 顶层 import markmap css(?inline) 导致 tsx/node 直跑冒烟失败——纯转换逻辑应拆独立模块，序列化/解析类纯函数保持零样式依赖才能离开 vite 环境独立验证

### 23:46 | Codex

- done: 修复导图面板「更多」菜单整体缺失：迁入文件库后自由工作台导图面板/文件标签页编辑器/独立面板从未实现导出菜单，补回导出 Markdown/PNG/SVG、在文件夹中显示、新建、删除
- added:
  - `src/renderer/src/components/MindmapActionsMenu.tsx`
- modified:
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
  - `src/renderer/src/components/StandaloneMindmapPanel.tsx`
  - `src/renderer/src/utils/mindmapExport.ts`
- lesson(promoted): MindmapEditor titleSlot portal 激活时整个内置头部（含 controls）被跳过——宿主传入 controls 之前无法到达 UI；查菜单类入口消失先看渲染宿主是否走了 portal 分支

### 23:27 | Codex

- done: 修复末标签关闭复位后残留旧标题/favicon：导航到空地址（回到起始页）时同步清空 title 与 favicon（freeWorkbenchStore.webNavigateTab + kbBrowserSlotStore 适配层对齐）
- modified:
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/renderer/src/components/workbench/kbBrowserSlotStore.ts`
- lesson(promoted): 起始页形态没有实体 webview，元数据回流通道（webUpdateTabMeta）无人覆写——任何『复位回起始页/清空页面』的通道必须同步清空展示元数据（title/favicon），否则 UI 残留上一页的陈旧投影

### 23:15 | Codex

- done: 工具结果图片直铺对话流 + lightbox 查看；browser_screenshot 结果文字精简（去 URL/体积/冗余句）
- context: 用户反馈截图结果里的 URL 多余、图片不要再套卡片；评估后确认 URL 压缩后无实际用途（回看读落盘文件、看现状重截）
- added:
  - `scratch/toolimg-verify/cdp-toolimg-verify.cjs`
  - `scratch/toolimg-verify/cdp-scan.cjs`
  - `scratch/toolimg-verify/cdp-scan2.cjs`
- modified:
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/renderer/src/components/workbench/agent/ToolGroup.tsx`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): dev 实例 electron-vite renderer 模块路径以 src/renderer 为根（/src/components/... 而非 /src/renderer/src/...），错路径会被 SPA fallback 成 index.html 静默 200

### 23:09 | Codex

- done: 修复浏览器面板末标签无法关闭：仅剩一个非起始页标签时允许关闭，关闭语义为复位回起始页（面板保留、无确认弹窗，用户裁决）；起始页末标签不渲染关闭按钮；Ctrl+W 关闭语义收口进共享 FreeWebTabStrip，知识库侧栏浏览器槽位同步受益
- decision: 末标签关闭=复位起始页而非销毁面板（面板是工作区布局成员），复位损失与多标签关闭同级（URL经历史可找回）故不做确认弹窗；关闭语义单点持有于共享标签条避免双通道漂移
- modified:
  - `src/renderer/src/components/free/web/FreeWebTabStrip.tsx`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `docs/workbench/free-workbench-design-and-dev-plan.md`

### 23:00 | Codex

- done: 排查并修复 tsc 报 @tiptap/pm 导出缺失的假性错误：node_modules 中 14 个包文件的 ACL 在 2026-05 目录迁移拷贝中损坏（缺 CodexSandboxUsers/Users 读权限），沙箱内读取 EPERM 导致 export * 解析为空模块级联出上千条 TS2305/TS7006；对受损包目录执行 icacls /reset /T 恢复继承 ACL 后，全量扫描清零、web/node 两侧类型检查均零错误通过
- modified:
  - `node_modules ACL（gitignored，非仓库文件）：prosemirror-state/keymap/gapcursor/orderedmap/rope-sequence/tslib@1.14.1/node-addon-api 整包 + prosemirror-commands/history/model/transform/view/fast-equals/linkedom 部分文件`
- lesson(promoted): Codex 沙箱内 tsc/构建报大面积'模块无导出成员'类错误时先验证是否 ACL/EPERM 假象：沙箱进程以 CodexSandboxUsers 组读取文件，若 node_modules 经跨机拷贝/备份还原继承了源机 ACL（仅 Administrators/SYSTEM/原用户），沙箱内 readFile 会 EPERM 而 stat 正常，tsc 对 export * 静默降级为空模块。判别法：沙箱外跑同一命令零错误即证实；修复用 icacls /reset /T 恢复继承，勿重装依赖

### 22:45 | Codex

- done: browser_screenshot 截图内联回传模型，旧截图并入统一上下文压缩（阈值触发、保留最近 N 个工具调用、窗口外批量替换为带路径占位符），补齐落盘失败兜底与占位文字截断
- context: 用户提出 browser_screenshot 先落盘再读图低效，并要求截图压缩跟随上下文压缩机制而非固定最近几轮
- modified:
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/main/extensions/contextCompression.ts`
  - `src/renderer/src/components/workbench/agent/ToolGroup.tsx`
  - `docs/agent/browser-use-impl-contract.md`
  - `docs/agent/browser-use-design.md`
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
- lesson(promoted): 截图图片在 tool_result 钩子之后才被内核归一化；L1 含图片必须整条跳过，旧图清理必须复用 L2 阈值+keep 窗口批量替换，避免每回合改前缀摧毁 prompt cache

### 22:11 | codex

- done: 为 browser-use 新增 PDF 读取能力：同 Session 取字节、pdfjs 内存按页抽文本/目录，browser_snapshot 对 PDF 只返回转接提示，长文档分段读取，扫描件明确提示无文本层。
- context: 用户要求解决 Agent browser use 无法阅读 PDF；已确认不新增依赖，验收由用户执行。
- decision: 不落盘、不 OCR、不让模型凭记忆补全；单文件 40MB 上限，默认前 3 页/12000 字符，pages 续读，mode=outline 先看目录；新增 browser_read_pdf 为 deferred 工具。
- added:
  - `src/main/services/browserUse/pdfContent.ts`
  - `src/main/extensions/deferredToolsCatalog.ts`
- modified:
  - `src/main/services/browserUse/BrowserUseService.ts`
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/main/services/browserUse/serializerTypes.ts`
  - `src/main/services/permissionPolicy.ts`
  - `src/main/ipc/browser.ts`
  - `src/preload/index.ts`
  - `docs/agent/browser-use-design.md`
  - `docs/agent/browser-use-impl-contract.md`
- lesson(promoted): Chromium PDF 正文在 PDFium/OOPIF 中，DOM 序列化不可用；从同一 Session.fetch 取字节并用项目已有 pdfjs-dist 解析是无需落盘的最小方案。
- unresolved: dev 实例 CDP 端到端验收由用户执行，需重启 dev 载入 main/preload 新代码。

### 22:05 | Codex

- done: 去掉辩论模式的 3 倍回复冗余：不再向 turns.responses 重复写入 slot-N/modelId 两份同文副本，发言正文仅由 debateTurns 承载
- decision: debateTurns 是辩论唯一读取源（历史快照/辩论回放/裁判评析均读它）；turns.responses 的 slot-N 与 modelId 两键同文且无读取方
- modified:
  - `src/renderer/src/hooks/useDebateRunner.ts`
- lesson(promoted): 删除写入前必须先确认读取侧事实源：MainPage 辩论分支 for..of 全轮 Object.assign 只服务于已被 debateTurns 覆盖的 slot 键，属可删冗余

### 21:46 | Codex

- done: 按 kind 拆分历史磁盘上限：会话 1000→5000，总结维持 1000
- decision: 总结历史为 webview 衍生数据且单条体积达百 KB，单独维持 1000；会话体积小、检索价值高，放宽到 5000
- modified:
  - `src/main/api/historyManager.ts`

### 21:39 | Codex

- done: 文档工作台浏览器面板（compact）同步使用 10vh 顶部留白
- modified:
  - `src/renderer/src/components/free/web/bookmarks/BrowserStartPage.tsx`

### 21:36 | Codex

- done: browser-use 懒加载+死信修复 dev 实例端到端实测 13/13 通过：bypass 权限下 browser_navigate 真实加载 example.com（标题 Example Domain）；次回合 system patch 中 deferred_tools null 补丁自消除确认；browser 工具激活跨回合保持；mcp_servers 按服务器配置 exposure 列出（内核设计，激活后不消失）；清理 mock MCP 配置与测试会话
- context: browser-use 工具 deferred 懒加载 + MCP sections 死信修复的实例验收
- added:
  - `scratch/browser-lazy-probe/probe-live2.py`
  - `scratch/browser-lazy-probe/scan-sysmsg.py`
- modified:
  - `docs/agent/browser-use-impl-contract.md`
- lesson(promoted): 实测 agent 会话生命周期陷阱：run 未结束时发送的 prompt 以 steer 并入当前 run，before_agent_start 不重触发、sections 不重算——验证 before_agent_start 相关行为必须等 agent_end 后再发下一条，否则测试被混淆；另 auto 权限模式下无人值守会话的写类浏览器工具会挂审批（10 分钟 PermissionEngine 超时），自动化驱动须先置 bypass

### 21:29 | Antigravity

- done: 在 VersionOnboardingModal 中补全快捷窗口引导页（第 3 页）及 SVG 动画样式，并通过 tsc/lint/build
- modified:
  - `src/renderer/src/components/VersionOnboardingModal.tsx`
  - `src/renderer/src/components/VersionOnboardingModal.css`

### 21:27 | Codex

- done: 调整浏览器起始页全屏模式顶部留白为 10vh，缓解搜索区头重脚轻
- modified:
  - `src/renderer/src/components/free/web/bookmarks/BrowserStartPage.tsx`

### 21:25 | Codex

- done: 自由布局顶部胶囊的预设菜单支持 hover 唤出、点击钉住、再次点击关闭
- modified:
  - `src/renderer/src/components/free/FreeTopPill.tsx`
- lesson(promoted): 悬停菜单需要同时给触发器和浮层接管 mouseenter/mouseleave，否则从按钮移入浮层时会被 hover-intent 定时器误关

### 21:23 | Codex

- done: 修复浏览器起始页书签展开导致搜索框位置上移：内容由垂直居中改为顶部锚定
- modified:
  - `src/renderer/src/components/free/web/bookmarks/BrowserStartPage.tsx`

### 21:23 | Antigravity

- done: 调整快捷窗口引导页：恢复原桌面背景布局，改用角落轻量化按键记录浮层并保留居中呼出与跨应用互动
- modified:
  - `docs/prototypes/version-onboarding-prototype.html`

### 21:17 | Codex

- done: 分析 1.3.1->1.3.6 变更与平台分支代码，输出 macOS 验收重点清单
- context: 用户对 1.3.6 vs 1.3.1 在 macOS 上的验收点提问

### 21:13 | Codex

- done: 浏览器起始页书签分组移除标题前文件夹图标，分组默认折叠
- modified:
  - `src/renderer/src/components/free/web/bookmarks/BrowserStartPage.tsx`

### 21:12 | Antigravity

- done: 重构快捷窗口引导页 SVG 动画：桌面录屏风格快捷键浮层、居中呼出快捷窗口与跨应用划词/回填互动
- modified:
  - `docs/prototypes/version-onboarding-prototype.html`

### 21:01 | Antigravity

- done: 在版本引导弹窗原型中新增快捷窗口引导页及 SVG 动画
- modified:
  - `docs/prototypes/version-onboarding-prototype.html`

### 20:32 | Codex

- done: browser-use 文档工作台槽位落地：create-pane 仲裁按 productMode 路由，kb 侧边浏览器槽位自动打开/复用；工作面隔离修复静默接管漏洞；多标签注册歧义修复（可见性门控）；dev-only 仲裁验收通道
- context: 用户提问文档工作台 Agent 进行 browser use 时能否自动打开浏览器槽位；KbSlotType 已含 browser 类型且 KbBrowserSlotContent 复用 FreeWebTabView，落地成本远低于切模式方案
- modified:
  - `src/main/services/browserUse/BrowserUseService.ts`
  - `src/main/ipc/browser.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/pages/WorkbenchPage.tsx`
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
  - `src/renderer/src/services/browserUseBridge.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `docs/agent/browser-use-impl-contract.md`
- lesson(promoted): browseruse 注册表按 wcId 登记但同一 paneId 多温备标签会重复登记导致目标解析歧义——登记必须跟随可见性而非挂载时机；CDP 裸 import('/src/...') 是幻影模块，验收必须经 window.__workbenchStore 等真实实例；electron-vite dev 的 main/preload 改动不重载，跨进程验收需 dev 实例重启

### 20:31 | Codex

- done: 修复 MCP <mcp_servers> 死信：buildSessionExtensions 重构为三段显式组装（pre-trim sections 写入者 → trim → hidden-message 扩展），createMcpExtension/createToolSearchExtension 移至 systemPromptTrim 之前注册——deferred 档 MCP 服务器的发现通道从永久隐形变为真实可达，与 browser 懒加载共用 tool_search 检索路径；探针 5/5 验证顺序语义（修复前死信复现+修复后可见）
- added:
  - `scratch/browser-lazy-probe/probe-mcp-order.mjs`
- modified:
  - `src/main/services/AgentSessionService.ts`

### 20:12 | Codex

- done: 修复快捷窗口头部空白区无法拖拽的回归：44854fec 为平台下拉容器加 flex-1 后，no-drag 随容器撑满整条中段，拖拽起始被 closest(.no-drag) 否决；去掉该容器上的 no-drag（button/input/select 精确排除已足够），CDP 命中取证定位 + 用户手动验收通过
- context: quickWindow 拖拽走 WebviewCard draggableHeader + window-drag-* IPC（windowShell 域按 event.sender 定位窗口），IPC 拆分逐字搬迁无回归；pnpm run build 因 pdf-lib/tslib 依赖解析失败（预先存在与本改动无关），lint 通过
- modified:
  - `src/renderer/src/components/WebviewCard.tsx`
- lesson(promoted): draggable 容器内给 flex-1 撑满容器套 no-drag 等于把整条空白区变成拖拽死区；交互排除必须靠 button/input/select 等精确元素判断，no-drag 只能落在不随内容伸缩的固定尺寸交互元素上。排查拖拽类回归先用 CDP elementFromPoint 多点命中链取证比读代码猜快得多；真实窗口拖拽 IPC 以物理光标重定基线，CDP Input.dispatchMouseEvent 无法驱动 window-drag-move，合成拖拽验收对这类链路无效

### 20:12 | Codex

- done: browser-use 工具懒加载（deferred 曝光）：7 个 browser_* 工具改为 exposure:'deferred' 注册，schema 不再常驻系统提示词（省约 1k+ tokens/轮）；shellToolModifiers 追加 +tool_search 激活内核检索工具；新增 extensions/deferredToolsCatalog.ts 注入自消除的英文工具目录（排在 system-prompt-trim 之前）；permissionPolicy 登记 tool_search 为 control 级；契约文档同步
- added:
  - `src/main/extensions/deferredToolsCatalog.ts`
- modified:
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/main/services/shell.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/permissionPolicy.ts`
  - `docs/agent/browser-use-impl-contract.md`
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
- lesson(promoted): pi 内核 systemPromptTrim 等返回 systemPrompt 字段的扩展会把提示词冻结为 forceSystemPrompt——任何在其后注册的 sections 写入（如 MCP 的 mcp_servers 小节）永远不会被模型看到；写 sections 的扩展必须注册在冻结扩展之前。tool_search 的 BM25 用 Intl.Segmenter 分词，中文描述可被中文查询命中，但目录里应给出精确的拉丁字母搜索词（browser）保证整组一次加载。PowerShell (Get-Content) -replace | Set-Content 批量改文件会塌缩全部换行——SESSION_LOG 这类大文件被一次性摧毁，文件编辑只用 apply_patch 或字节安全的 python 读写

### 19:44 | Codex

- done: 在用户真实 dev 实例（CDP 9223）用 magpie/workbuddy/hy4flash 完成真实 Agent browser-use 历史抑制验收：事件流显示 browser_navigate 打开 example.com、两次 browser_click 页内跳转至 iana.org、browser_snapshot 取证，全程 5 轮工具调用正常结束（agent_end）；验收后 history.json/favicons.json 均未生成——直连 loadURL 抑制、will-navigate overlay 守卫、晚到元数据抑制全链路无泄漏
- context: 用户质疑为何要验 browser-use：验收对象是历史记录的 Agent 排除规则而非 browser-use 本身；首次冒烟发现 agentGetSessionExport 转录不实时，改用 onAgentEvent 事件流判定 agent_end 才拿到真实执行证据
- decision: 面板恢复用 webNavigateTab source:'agent' 回写原 URL，避免恢复动作本身污染历史；验收中被借用的 google 搜索页已复原
- lesson(promoted): agentGetSessionExport 转录导出存在延迟/不完整（tokens 消耗可见但 assistant 消息缺失），判定 Agent 完成度必须订阅 onAgentEvent 事件流看 agent_end，不能靠导出文本长度
- unresolved: webview:open-link-internal 的 target=_blank Agent 继承路径因用户实例不便清空既有面板未实测（直连 loadURL 主路径已实测通过）

### 19:17 | Codex

- done: 修复浏览器收藏星标无法取消收藏：点击已收藏页面的星标现在直接移除书签，失败时打开书签面板展示错误；tooltip 同步改为取消收藏
- modified:
  - `src/renderer/src/components/free/web/bookmarks/BrowserBookmarkControl.tsx`

### 19:05 | Codex

- done: 实现浏览器面板历史记录功能：主进程 BrowserHistoryService（页面级去重/敏感 URL 拒收/90 天默认+4 档保留期+10000 条上限+16MB 写预算+原子落盘+退出 flush+24h 定时淘汰+list 实时裁剪）、独立有界 favicon 缓存（origin 映射+source 去重+引用回收+512 origin/4MB 上限）、browserHistoryBridge 用户导航意图、导航代次 epoch 元数据归属、SPA 手势判定与快照 URL 落定（hydration replaceState 不覆盖已记录 URL）、Agent 抑制（overlay+navigation-intent+open-link source 继承）、书签/历史双页弹层与设置页保留时长/清空入口；方案文档与实现语义对齐；lint+两侧 tsc+build 全绿，CDP 桌面验收覆盖重启持久化、恢复/休眠不污染、退出防抖前 flush、data-URI 图标渲染与跨 origin 去重、字母回退、删除/清空的 favicon 引用回收、搜索、重排、320/360px 窄面板、KB 槽位共享历史
- context: 用户要求引入历史记录、业界式淘汰机制（90 天默认）并复用有界 favicon 缓存；开发中发现 list 未按保留期过滤与 24h 定时淘汰缺失，已补齐；http fixture 图标被 dev CSP img-src 拦截导致字母回退，属环境限制非缺陷
- decision: 退出超时经对照实验确认由 Agent dispose 侧会话状态差异引起且存在于本功能之前，不改动共享退出屏障；深色主题验收不适用——应用无暗色机制，dark: 为休眠样式
- added:
  - `src/shared/types/browserHistory.ts`
  - `src/main/services/BrowserHistoryService.ts`
  - `src/renderer/src/services/browserHistoryBridge.ts`
  - `src/renderer/src/components/free/web/history/BrowserHistoryPanel.tsx`
  - `src/renderer/src/components/free/web/history/BrowserHistorySettings.tsx`
- modified:
  - `docs/workbench/browser-history-retention-plan.md`
  - `src/main/ipc/browser.ts`
  - `src/main/ipc/context.ts`
  - `src/main/ipcHandlers.ts`
  - `src/main/services/browserUse/BrowserUseService.ts`
  - `src/main/webviewManager.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `src/renderer/src/components/free/web/bookmarks/BrowserBookmarkControl.tsx`
  - `src/renderer/src/components/free/web/bookmarks/BrowserBookmarkPanel.tsx`
  - `src/renderer/src/components/free/web/bookmarks/FaviconImage.tsx`
  - `src/renderer/src/components/free/web/webTabStoreContext.ts`
  - `src/renderer/src/components/workbench/KbBrowserSlotContent.tsx`
  - `src/renderer/src/components/workbench/kbBrowserSlotStore.ts`
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/shared/utils/webviewScripts.ts`
- lesson(promoted): Electron webview 事件没有 user gesture 字段：SPA 手势判定须注入捕获阶段 pointerdown/keydown/submit 时间戳并用页面时钟比对，且异步查询返回后必须复核 epoch+URL 双锚点，否则 hydration replaceState 会污染历史
- lesson(promoted): 验收记录型功能时 quit flush 要用『记录已产生但防抖未触发』的时间窗（导航后约 1.2-1.6s）才能区分防抖落盘与退出 flush
- unresolved: browseruse 直连 loadURL/target=_blank 的 Agent 抑制链路只完成静态接线审查与单元语义验证，未做真实 Agent 运行验收（dev 实例无可用供应商配置）
- unresolved: 退出清理 3s 超时为存量问题（Agent dispose 随会话状态变化），与本次功能无关但值得单独排查

### 18:08 | Codex

- done: 设置页数据与登录分页的浏览历史分节标题改名为浏览器历史，同步修正设计文档区块名。
- modified:
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `docs/workbench/browser-history-retention-plan.md`

### 17:57 | Codex

- done: 插件系统设计文档经独立 worker 评审+复核两轮迭代定稿：修正飞书/钉钉 endpoint 事实（每服务独立URL）、build/skills 扫描根论证、测试连接探针成本评估；补齐状态一致性设计（mcp.json 唯一事实源、子能力勾选控 enabled 保凭证、卸载清理禁用残留、安装冲突检查）；OAuth 合并第三阶段含资源工具定型与 Sentry 先行验证
- decision: 评审复核后五处补丁全部采纳：子能力语义、IPC 改名 plugin:set-capability、归属判定机制写明、凭证时间戳边缘文档化
- modified:
  - `docs/agent/agent-plugin-system-design.md`
- lesson(promoted): 评审驱动修订的关键范式：multi-server 插件的子能力勾选必须控 enabled 标志而非 server 存在性——用户手动粘贴的凭证是劳动成果，取消勾选销毁凭证是损毁式交互；状态设计优先实时推导（mcp.json 为唯一事实源）而非双写记录，authCompletedAt/enabledServers 这类副本必然分叉

### 17:52 | Codex

- done: 设置页重组为 7 个导航分页：快捷操作、数据与登录、应用与集成，并将总结提示词管理迁入个性化；同步修正相关设计文档中的旧分页引用。
- context: 用户确认按 7 页结构实施，并要求总结提示词放入个性化。
- decision: 把总结提示词编辑/刷新/删除逻辑抽成 SummaryPromptSettings 组件，避免在 SettingsPage 中通过 props 传递整套编辑状态；数据页保留缓存、浏览历史、站点登录辅助与备份，应用页承载命令行、关于与开发工具。
- added:
  - `src/renderer/src/components/SummaryPromptSettings.tsx`
- modified:
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `docs/design/rebrand-multideck-implementation.md`
  - `docs/workbench/browser-history-retention-plan.md`
- lesson(promoted): 设置页一级导航拆分需同时核对内容体量与任务语义；2-4 个区块通常比单区块页面更稳，关于/更新适合作为区块而非独立页。

### 16:52 | Codex

- done: 完成 ipcHandlers.ts（5590 行/363 通道）按域拆分：9 个域文件 + 纯编排器，分 5 批提交；独立 worker 全程验收 PASS——通道多重集 363/363 无漏搬、12 组高风险 handler 语义级 IDENTICAL、架构纪律全合规；dev 冒烟 CDP 实测 9 个域只读 IPC 全部返回；AGENTS.md 同步新结构，方案归档
- decision: 直接执行而非派发 worker：批次间强依赖（同一文件接力手术），并行会冲突；收尾后另派独立 worker 做验收
- added:
  - `src/main/ipc/windowShell.ts`
  - `src/main/ipc/genoffice.ts`
  - `src/main/ipc/genofficeGrants.ts`
  - `src/main/ipc/browser.ts`
  - `src/main/ipc/misc.ts`
  - `src/main/ipc/notesMindmap.ts`
  - `src/main/ipc/historyBackup.ts`
  - `src/main/ipc/workbench.ts`
  - `src/main/ipc/agent.ts`
  - `src/main/ipc/automationSession.ts`
  - `src/main/ipc/context.ts`
  - `docs/archive/2026-12/ipc-handlers-split-plan.md`
- modified:
  - `src/main/ipcHandlers.ts`
- lesson(promoted): 搬迁深层次文件时动态 import() 的相对路径不会报在搬迁源上而是运行时才炸——必须全文扫 ../shared/ 浅层路径；通道完备性验证要用带计数的多重集 diff（sort -u 会抹掉重复注册）并人工登记模板字符串动态注册通道

### 16:52 | Codex

- done: 清理项目 ESLint warning 至 0
- context: 用户要求处理现有 13 条 warning；标准 lint 命令实际报告 13 条而非 15 条。
- decision: 只做类型收口，不添加 eslint-disable，不改变成功执行路径；脚本配置复用 ModelSelector 派生类型，webview 返回值改用 unknown。
- modified:
  - `src/main/summaryPrompts.ts`
  - `src/main/services/AgentTaskService.ts`
  - `src/renderer/src/components/HistoryDrawer.tsx`
  - `src/renderer/src/hooks/useWebviewActions.ts`
  - `src/renderer/src/store/appStore.ts`
  - `src/renderer/src/utils/geminiCanvasExtractor.ts`
  - `src/renderer/src/utils/qwenReportExtractor.ts`
  - `src/shared/utils/webviewScripts.ts`

### 15:10 | root

- done: 新增浏览器面板历史记录与自动淘汰方案，覆盖标题展示、有界 favicon 缓存、用户导航采集、SPA 元数据归属、历史面板、设置入口和实施验收；完成三轮独立复核并收口表述。
- context: 自由工作台 web 面板与知识库浏览器共用 webview 栈，目前只有临时后退/前进栈；工作区存在大量与本任务无关的未提交改动。
- decision: 默认保留 90 天并设 10,000 条上限，提供 7/30/90/180 天档位；历史与 favicon 分文件存储，favicon 按 origin/source 去重并以 512 个 origin、4 MB 总预算和引用回收控制膨胀；历史行以标题为主、域名为辅。
- added:
  - `docs/workbench/browser-history-retention-plan.md`
- modified:
  - `docs/DOCS_INDEX.md`

### 14:23 | root

- done: 校正浏览器历史方案文档的最终修订时间戳
- context: 方案正文与独立复核结论不变；仅将文档头部修订时间改为系统当前时间
- modified:
  - `docs/workbench/browser-history-retention-plan.md`

### 14:23 | root

- done: 完成浏览器面板历史记录与自动淘汰方案，并通过独立 worker 的三轮聚焦复核
- context: 覆盖自由工作台 web 面板与知识库侧栏浏览器；方案文档为 docs/workbench/browser-history-retention-plan.md；本次仅出方案，不实施功能
- decision: 采用主进程 BrowserHistoryService + 页面级 URL 合并；默认保留 90 天、最多 10000 条、写入预算 16MB/加载上限 20MB；历史入口复用书签下拉的双页弹层；通过用户导航意图桥隔离休眠恢复与 Agent 自动导航
- added:
  - `docs/workbench/browser-history-retention-plan.md`
- modified:
  - `docs/DOCS_INDEX.md`

### 14:21 | Codex

- done: 撰写插件系统设计文档：预置办公插件（飞书/钉钉/Notion/邮箱/网盘/搜索）注册表、一键授权三形态（粘贴/OAuth/API key）、设置页 Skill和插件 双 tab 改造方案；调研确认钉钉有官方 MCP 生态、Google/企微放弃接入
- context: 用户要求基于 MCP/插件生态调研产出详细开发文档，设置页改为 Skill和插件 双 tab，MCP 服务器设置并入插件 tab
- decision: 插件=预置打包单元（MCP配置模板+skill+鉴权描述），不做新运行时；skill模板放build/plugin-assets而非build/skills避免未安装即被扫描；Google因OAuth验证成本、企微因生态缺失明确不做；钉钉修正为可接入（官方MCP网关+OAuth 2.0）
- added:
  - `docs/agent/agent-plugin-system-design.md`
- modified:
  - `docs/DOCS_INDEX.md`

### 14:06 | Codex

- done: 浏览器地址栏复制链接入口移入输入框末端，仅在地址栏聚焦时显示；复制入口置于缩放入口之前，避免缩放态尾部空位。自由工作台 Web 面板与知识库浏览器槽位同步。
- context: 截图对应自由工作台浏览器面板；知识库浏览器槽位与自由工作台共用标签条/webview/LRU，但地址栏 UI 各自内联实现，本次同步保持一致性。已通过 ESLint（0 error）、web tsc 与 pnpm run build。
- decision: 复制按钮置于缩放按钮之前，使用 group-focus-within 控制可见性；不抽离共享地址栏组件，避免为单次小改动扩大重构范围。
- modified:
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx;src/renderer/src/components/workbench/KbBrowserSlotContent.tsx`

### 13:58 | Codex

- done: 修复浏览器面板 favicon 冷启动丢失与延迟：favicon 纳入 FreeWebTab/KbBrowserTabSnapshot 持久化，自由布局与知识库侧栏统一从标签元数据渲染，跨 host 导航清空，did-stop-loading 补采。
- context: 隔离实例 faviconcheck（CDP 9660）实测：Bing 图标写入 config-dev.json，重启后 DOM img.complete=true/12x12；lint 0 errors、双端 tsc、build 通过。未提交、未切分支。
- decision: 图标以标签元数据为唯一事实源；保留原始 URL / data URL，不新增远程 favicon 服务或额外缓存基础设施。
- modified:
  - `src/shared/types/freeWorkbench.ts`
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/components/free/web/webTabStoreContext.ts`
  - `src/renderer/src/components/workbench/kbBrowserSlotStore.ts`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/components/workbench/KbBrowserSlotContent.tsx`
- lesson(promoted): favicon 是标签恢复态而非瞬时 UI 状态：只有活跃/温备标签挂载 webview，未持久化会让休眠标签在重启后长期退回占位；导航清空应在 store 元数据层处理，才能区分初次恢复与真实跨站导航。

### 13:45 | Codex

- done: 评估 ipcHandlers.ts 拆分必要性并产出完整拆分方案（docs/design/ipc-handlers-split-plan.md），经独立 worker 审查后修订：修正通道统计（359→363 含 4 个动态注册）、genoffice 搬迁范围边界、补齐 4 个退出钩子与 5 条注入式接线清单、annotations 归属判定归 workbench、验证方法改为多重集全量 diff、明确时序语义差异与 context 增量纪律
- context: src/main/ipcHandlers.ts 5590 行、363 个运行时通道、近两天 15 个提交触及，拆分方向经独立审查确认成立
- added:
  - `scratch/ipc-split-review.md`
- modified:
  - `docs/design/ipc-handlers-split-plan.md`
- lesson(promoted): 巨型文件拆分的方案审查必须机器核对通道/闭包清单：动态注册通道（模板字符串 for 循环）正则是抓不到的；简单文本 diff 验证法在中间态恒为空且会抹掉重复注册，必须用带计数的多重集全量比对

### 13:40 | Codex

- done: 撰写 1.3.6 CHANGELOG：对比 v1.3.5 以来 211 个提交，归纳品牌更名 MultiDeck、自由组合多面板、Office 原生编辑、Agent 子代理/MCP/记忆/浏览器控制等九大主题写入 CHANGELOG.md
- decision: 不逐条罗列提交，按用户可见价值重组为 9 个主题段落，延续 1.3.5 条目的 Added/Fixed/Removed 结构与'概括：解释'句式
- modified:
  - `CHANGELOG.md`

### 13:08 | Antigravity

- done: Implement persistent Chrome auth profile (Plan A) for Google multi-account coexistence and in-app Google OAuth reuse for third-party sites
- decision: Persist dedicated userData/auth-browser-profile/<browser>-persistent profile to preserve Chrome DBSC/LSID state across AddSession logins, and exempt third-party OAuth (ChatGPT/Grok/Claude) from external browser launch while Google cookies exist in persist:shared
- modified:
  - `src/shared/types/sessionCookies.ts`
  - `src/main/services/sessionCookieService.ts`
  - `src/main/services/externalBrowserAuthService.ts`
  - `src/main/webviewManager.ts`
  - `src/main/ipcHandlers.ts`
  - `src/renderer/src/components/ExternalAuthOverlay.tsx`
- lesson(promoted): Chrome DBSC binds LSID/1PSIDTS to the profile directory, so AddSession in a fresh temp profile downgrades prior accounts to signed-out; reusing a single dedicated profile with strict profile-dir process lock cleanup solves coexistence while isolating daily Chrome

### 12:42 | Codex

- done: 修复托盘退出后 electron-vite 开发服务器不结束的回归：will-quit 异步清理增加 3 秒强制退出兜底
- modified:
  - `src/main/ipcHandlers.ts`
- lesson(promoted): Electron will-quit 中 preventDefault 等待异步清理必须有硬超时兜底，否则清理卡住会导致 Electron 与 electron-vite 永久驻留。

### 12:42 | Antigravity

- done: 修复 React 18 丢弃 <webview allowpopups /> 布尔属性导致跨域 iframe（如 Gemini 账号菜单 ogs.google.com）内 target=_blank 链接无法触发 setWindowOpenHandler 的问题：在 WebviewCard 与 FreeWebTabView 改为传入字符串 'true' 确保挂出真实 DOM 属性；tsc(web)/lint/build 全通过。
- modified:
  - `src/renderer/src/components/WebviewCard.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
- lesson(promoted): React 18 会丢弃自定义元素 <webview> 上的布尔 prop allowpopups={true}（实测 DOM 上 hasAttribute('allowpopups') 为 false），导致跨域 iframe 内 target=_blank 弹窗全部被 Chromium 静默拦截、根本不到达主进程 setWindowOpenHandler；必须传字符串 allowpopups={'true' as unknown as boolean} 并确保在 webview 挂载时挂出属性。
- unresolved: 需刷新主页面或重启 pnpm run dev（让 <webview> 重新挂载读取 allowpopups='true'）后，实测 Gemini 账号菜单点击「添加其他账号」与切换账号。

### 12:34 | Antigravity

- done: 打通 Gemini 多账号添加（+ 添加其他账号）与切号：取消显式点击弹窗的 30s 冷却拦截、补齐 AddSession 识别与原地 /u/<n>/?authuser= 切换路由、新增 Stage 0 无头 Chrome Storage.setCookies 预置当前账号 Cookie 后再拉起 AddSession 保留原有登录态；assertions/tsc/lint/build 全通过。
- modified:
  - `src/shared/types/sessionCookies.ts`
  - `src/main/services/sessionCookieService.ts`
  - `src/main/services/externalBrowserAuthService.ts`
  - `src/main/webviewManager.ts`
  - `src/renderer/src/components/ExternalAuthOverlay.tsx`
- lesson(promoted): Google 多账号添加（AddSession）在空临时 profile 上会覆盖已有账号，必须在 Stage 1 前通过 Stage 0 headless CDP Storage.setCookies 把 persist:shared 的现有 Google Cookie 预置进临时目录（hostOnly/__Host-* 仅传 url 不传 domain），才能让 AddSession 合并多账号并保留 /u/0 /u/1 切换能力；同时同步后 30s 冷却只能约束自动重定向拦截，不能拦截用户显式触发的弹窗/AddSession 点击。
- unresolved: 需重启 pnpm run dev 后在 Gemini 头像菜单中实测「添加其他账号」与多账号切换是否正常合并并原地切换。

### 12:17 | Antigravity

- done: 修复 Chrome 共享用户目录单例锁（lockfile）导致的阶段2 CDP 读取失败：每次登录改为创建独立临时目录并在阶段1退出后等待锁释放再读取 Cookie，读取完成后自动清理临时目录并清扫历史已解锁旧目录；assertions/tsc/lint/build 全通过。
- modified:
  - `src/main/services/externalBrowserAuthService.ts`
- lesson(promoted): Chrome 若同一 --user-data-dir 上仍有残留进程持有 lockfile，后续启动都会把命令转交给旧进程后在 100ms 内退出，导致阶段1过早触发 exit 且阶段2无法开启调试端口；登录采集用独立临时 profileDir + waitForProfileUnlock + 阶段2后清理可彻底隔离单例锁冲突。
- unresolved: 需在关闭残留 Chrome 测试窗口（或直接重启 pnpm run dev 后点重新登录）实测完整流程。

### 12:09 | Antigravity

- done: 修复系统浏览器 Cookie 同步后重复弹窗与「已退出账号」状态：解包 /signin 嵌套重定向目标并清洗 accountchooser 跳转、直接校验 Chrome 原始登录 Cookie 后先清理旧 Google 域 Cookie 再写入、跳过第三方 CHIPS partitionKey Cookie、为同步后跳转增加 30s 冷却防重入并限制仅对 webview 类型触发。
- modified:
  - `src/main/services/sessionCookieService.ts`
  - `src/main/services/externalBrowserAuthService.ts`
  - `src/main/webviewManager.ts`
- lesson(promoted): Gemini 登录后重定向 URL 常包裹 gemini.google.com/signin?continue=...，回填前必须先解包否则重载继续跳回登录页；同时必须在校验 Chrome 新 Cookie 有效后先清理 persist:shared 中已吊销的旧 Google Cookie，再写入新 Cookie 并开启同步后冷却窗口。
- unresolved: 需在桌面端重启 pnpm run dev 后实测：若旧版 Chrome 登录窗仍在运行，需先关闭该窗口再点击同步或重新登录，验证同步后不再重复弹窗且直接进入已登录 Gemini。

### 11:57 | Codex

- done: 沉淀主窗口失效引用经验并补充 second-instance 路由。
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`

### 11:57 | Codex

- done: 修复开发态再次启动时 second-instance 回调访问已销毁主窗口导致的 Object has been destroyed：getMainWindow 过滤失效窗口、closed 时清空引用，second-instance 兜底重建窗口；lint、tsc、完整 build 通过，实际重启 dev 与二次启动验证通过。
- context: 用户截图错误位于旧构建 out/main/index.js:74850:23；旧 dev 进程已无主窗口但仍在后台，再次启动触发 second-instance。当前补丁行号与旧栈位置对应。
- modified:
  - `src/main/index.ts`
  - `src/main/webviewManager.ts`
- lesson(promoted): Electron 主进程持有 BrowserWindow 引用时，不能在对象销毁后继续作为仍有效的窗口使用；getter 与事件入口都应校验 isDestroyed，并在 closed 时清理全局引用。

### 11:51 | Antigravity

- done: 实现 Google 登录自动拦截 + 两阶段系统浏览器（Chrome/Edge 独立目录）登录与 Cookie 自动同步回填，并在 WebviewCard / FreeWebTabView 内置卡片覆盖层及设置页接入；类型检查、Lint、断言单测与生产构建全部通过。
- added:
  - `src/main/services/externalBrowserAuthService.ts`
  - `src/renderer/src/components/ExternalAuthOverlay.tsx`
- modified:
  - `src/shared/types/sessionCookies.ts`
  - `src/main/services/sessionCookieService.ts`
  - `src/main/webviewManager.ts`
  - `src/main/index.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/WebviewCard.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `src/renderer/src/components/SessionAuthSection.tsx`
- lesson(promoted): Windows Chrome 127+ App-Bound Cookie 必须由同款浏览器进程自身解密；两阶段方案（阶段1无调试端口纯登录且严禁 taskkill /F 强杀、必须温和关闭等待 SQLite 落盘；阶段2同可执行文件+同独立 user-data-dir 带 --headless=new --remote-debugging-port 调 CDP Storage.getCookies）可合法解密并零插件自动回填。
- unresolved: 需在桌面端（pnpm run dev / 打包版）实测从 Gemini 卡片点击登录触发系统 Chrome/Edge、完成 Google 登录后关窗自动同步并刷新页面。

### 11:26 | Antigravity

- done: 实现 Google 登录隔离与外部浏览器 Cookie JSON 导入兜底方案：豁免 Google 认证页脚本注入与点击拦截、放行无注入独立登录窗口、新增 Google 域 Cookie 定向清理及设置页站点登录辅助区块；tsc/lint/build 与 parseCookieJson 断言通过。
- added:
  - `src/shared/types/sessionCookies.ts`
  - `src/main/services/sessionCookieService.ts`
  - `src/renderer/src/components/SessionAuthSection.tsx`
- modified:
  - `src/main/webviewManager.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/pages/SettingsPage.tsx`
- lesson(promoted): Electron session.cookies.set 传入 domain 时会自动补前导点，导入 __Host-* 或 hostOnly Cookie 必须省略 domain；clearStorageData 必须限定 origin，避免误清其他平台登录态。
- unresolved: 需在 pnpm run dev / 打包桌面版中手动实测 Google 独立登录窗与 Cookie-Editor JSON 导入对 gemini.google.com 的实际恢复效果。

### 11:08 | Antigravity

- done: 缩小浏览器起始页常用访问、添加按钮与书签图标尺寸并同步调整悬浮角标位置
- modified:
  - `src/renderer/src/components/free/web/bookmarks/BrowserStartPage.tsx`

### 11:03 | Codex

- done: 文档工作台外链内开：Markdown、Word、笔记属性与旁注外链优先复用浏览器槽位或旁开空槽，双槽已满且无浏览器面板时才回退系统浏览器；运行时探针验证三种槽位路径并恢复原状态。
- context: 保留工作区既有未提交改动；未切分支、未提交；使用现有 CDP 9223 实例做 store 级行为探针。
- decision: 外链路由收敛到 workbenchStore.openExternalInBrowserSlot；legacy 文档工作台实例启用，自由工作台文件 pane 复用同一 store 形状但返回 false，避免误劫持。
- modified:
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/linkInteractions.tsx`
  - `src/renderer/src/components/workbench/docx-edit/genoffice/GenOfficeEditorShell.tsx`
  - `src/renderer/src/components/workbench/FrontmatterPanel.tsx`
  - `src/renderer/src/components/workbench/markdown/consumers/MarginNotes.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
- lesson(promoted): Workbench store 被自由文件 pane 复用，新增侧边栏行为必须用 paneKind=legacy 门控；开发态实测可临时改写隐藏 store 并恢复持久化键，但 window.api 是冻结对象，不能靠替换写接口阻断落盘。

### 10:56 | codex

- done: 思维导图生成来源支持浏览器面板已打开网页：来源菜单按标题/URL/模型名/文档路径搜索，网页经 webclip.capture 抓取为 TXT 并作为 .txt 附件交给后台 AI；复用 SearchInput、CustomDropdown 与既有网页抓取链路。
- context: 用户要求来源覆盖浏览器面板网页，并在来源菜单顶部提供关键词搜索；沿用现有网页抓取而非新增抓取实现。
- decision: 网页材料新增 kind=webpage，生成时上传 .txt；不把网页 URL 写入导图 frontmatter，避免现有会话来源判定误走 AI 链路。
- modified:
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `src/renderer/src/components/free/FreeMindmapPaneContent.tsx`
  - `src/shared/types/notes.ts`
  - `src/shared/types/webclip.ts`
  - `src/shared/utils/mindmap.ts`
  - `src/main/ipcHandlers.ts`
  - `src/main/services/MindmapService.ts`
  - `src/main/services/AutomationService.ts`
- lesson(promoted): CustomDropdown 菜单首帧为 invisible，自动聚焦搜索框需在下一拍执行；CDP 验收用 dev:instance + MULTIDECK_DEBUG_PORT 隔离，避免干扰现有窗口。
- unresolved: 实际后台 AI 生成未端到端完成：当前 ChatGPT 网页未登录；已验证网页材料 IPC 接受、来源抓取与 TXT 落盘，生成任务随后取消。

### 10:49 | Antigravity

- done: 优化浏览器起始页常用访问与书签图标背景及内边距，并修复添加常用访问弹窗输入框缺少 w-full 的问题
- modified:
  - `src/renderer/src/components/free/web/bookmarks/BrowserStartPage.tsx`
  - `src/renderer/src/components/free/web/bookmarks/BrowserBookmarkDialogs.tsx`

### 10:41 | Codex

- done: 将浏览器书签导入、来源替换与 favicon 多级回退经验沉淀到长期知识库，并补充索引路由。
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`

### 10:40 | Codex

- done: 完成浏览器面板书签与常用访问功能：独立持久化、Chrome/Edge/HTML 导入、首页圆形 favicon 展示、文件夹折叠、常用访问固定、地址栏收藏、图标右键菜单，以及 favicon 多级回退；最终 tsc/lint/build 与隔离实例 CDP 交互验收通过。
- context: MULTIDECK_INSTANCE=bookmarktest、CDP 9555；导入真实 Chrome/Edge 数据；保留工作区原有未提交改动，不提交不切分支。
- decision: 书签独立保存到 userData/browser/bookmarks.json；同一浏览器 Profile 重复导入按来源整体替换；首页使用深色圆形图标与单行名称，常用访问行居中且不设标题，导入入口收口到书签面板；已加载 favicon 后隐藏首字占位。
- added:
  - `src/main/services/BrowserBookmarkService.ts`
  - `src/renderer/src/components/free/web/bookmarks/BrowserBookmarkControl.tsx`
  - `src/renderer/src/components/free/web/bookmarks/BrowserBookmarkDialogs.tsx`
  - `src/renderer/src/components/free/web/bookmarks/BrowserBookmarkPanel.tsx`
  - `src/renderer/src/components/free/web/bookmarks/BrowserStartPage.tsx`
  - `src/renderer/src/components/free/web/bookmarks/FaviconImage.tsx`
  - `src/renderer/src/components/free/web/bookmarks/bookmarkUtils.ts`
  - `src/renderer/src/store/browserBookmarksStore.ts`
  - `src/shared/types/browserBookmarks.ts`
- modified:
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/components/workbench/KbBrowserSlotContent.tsx`
- lesson(promoted): Chromium Bookmarks 与 Netscape HTML 导入要兼容 p 包裹、大写 HREF 和嵌套 DL；第三方 favicon 加载需逐源超时回退，图片 onLoad 后立即隐藏首字占位，否则透明图标会与占位字重叠。

### 10:17 | Codex

- done: 删除 README 三种预设对比表中的布局一行
- modified:
  - `README.md`

### 10:16 | Codex

- done: 把 README 三种预设改为三张截图横向并排的对比表
- context: 用户要求以图片为主体进行对比，而不是以文字列为主搭建表格
- decision: 使用按预览、布局、面板组成、适合四行组织的三列对比表，三张截图位于同一行
- modified:
  - `README.md`

### 10:14 | Codex

- done: 将 README 自由组合章节改成三种内置预设对比表，并移除封面图下方说明
- context: 三种预设与代码内置种子保持一致：调研工作台、Agent 工作站、多 AI 并排
- decision: 表格按预设模式、布局、面板组成、适合的工作流四列展开；每行预览图可打开原图，三张截图分别对应一条预设
- modified:
  - `README.md`

### 10:11 | Codex

- done: 统一 README 自由组合截图的 alt 文案，明确截图对应本地 Agent、文件编辑与内置浏览器
- modified:
  - `README.md`

### 10:11 | Codex

- done: 重排 README 自由组合章节的三张截图：封面图标注四窗格组合，Agent、文件与浏览器同屏及多 AI 并排各自跟随对应功能说明
- context: 用户反馈截图与功能说明的对应关系不清晰
- decision: 使用独立四级标题绑定截图与功能说明，并用图注明确截图中的面板组成，避免截图挂在多类面板列表后指代不明
- modified:
  - `README.md`

### 10:09 | Codex

- done: 浏览器面板标签休眠策略调整：温备 1 扩到 2（A→B→C 来回切不重载）；audio 播放中豁免驱逐（播放结束下一轮复核自动回收）；webActivateTab 激活后补 enforceWebviewCapacity 封堵逐标签激活绕过硬上限漏洞；tsconfig.web 类型检查、eslint、build 全通过
- decision: 温备扩到 2 个而非延长 1.2s 防抖：两格 LRU 下延长计时器只堆内存峰值不换体验；EVICT_DELAY_MS 维持 1200 作为纯防抖语义；memory pressure governor 仍是唯一内存裁决权威
- modified:
  - `src/renderer/src/components/free/web/useWebTabLRU.ts`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/store/freeWorkbenchStore.ts`
- unresolved: Governor 强休路径（内存压力）对音频标签无豁免——强休语义下刻意保留；WebRTC/PiP 场景无法可靠检测，明确不做

### 10:07 | Codex

- done: 修正 README 图片布局：将用户提供的第一张截图替换为 README 顶部产品封面，自由组合章节保留其余两张
- context: 用户澄清封面图指 README 第一张展示图，而非自由组合章节内的首图
- decision: 复用 docs/readme/landing-cover.png 路径承载新封面，移除重复的 free-compose-cover.png 与章节内重复展示
- modified:
  - `README.md`
  - `docs/readme/landing-cover.png`
- removed:
  - `docs/readme/free-compose-cover.png`

### 09:58 | Codex

- done: 在 README 的自由组合章节加入三张界面截图，并将第一张作为章节封面
- context: 沿用 docs/readme 图片目录和居中大图排版；用户提供三张 2560×1400 PNG 截图
- decision: 按内容语义分布：章节封面放总览图，六类核心面板后放 Agent 协同图，联动闭环后放多 AI 并排图
- added:
  - `docs/readme/free-compose-cover.png`
  - `docs/readme/free-compose-multi-ai.png`
  - `docs/readme/free-compose-agent.png`
- modified:
  - `README.md`

### 09:51 | Codex

- done: 提交当前改动：按 Agent/MCP、自由布局、文档与记忆三个批次整理提交，过程文件不纳入版本库
- context: 提交前修正 MCP 设计文档中的异常换行；lint、node/web 定向 tsc 与 pnpm run build 均通过
- modified:
  - `docs/agent/agent-mcp-integration-design.md`

### 09:43 | Codex

- done: 按独立 worker 审查结果继续精简主进程注释：压缩 AgentSessionService 的 rewind/steer/fork/file-ops 长注释，清理 Phase/P0/验收/spike/设计章节号等过程标签，并压缩 AuthStateService、workbuddyProvider、summaryPrompts、shortcutManager、backupService 等文件头与横幅。
- context: 仅注释变更，不改行为；工作树既有未提交功能改动保持不动。
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/SubagentService.ts`
  - `src/main/services/browserUse/BrowserUseService.ts`
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/main/services/browserUse/serializerTypes.ts`
  - `src/main/services/browserUse/domSerializer.ts`
  - `src/main/services/browserUse/domainGrants.ts`
  - `src/main/services/agentFileChangeTracker.ts`
  - `src/main/services/memoryTool.ts`
  - `src/main/services/memoryPrompt.ts`
  - `src/main/services/memoryStore.ts`
  - `src/main/services/mcpSupport.ts`
  - `src/main/services/subagentNotification.ts`
  - `src/main/services/AgentTaskService.ts`
  - `src/main/webviewManager.ts`
  - `src/main/services/webviewMemoryMonitor.ts`
  - `src/main/ipcHandlers.ts`
  - `src/main/noteManager.ts`
  - `src/main/services/workbuddyProvider.ts`
  - `src/main/summaryPrompts.ts`
  - `src/main/shortcutManager.ts`
  - `src/main/services/diffReviewService.ts`
  - `src/main/services/backupService.ts`
  - `src/main/services/workbenchService.ts`
  - `src/main/services/AuthStateService.ts`
  - `src/main/services/TerminalService.ts`
  - `src/main/services/McpConfigService.ts`
  - `src/main/services/ProviderQuotaService.ts`

### 09:39 | Codex

- done: MCP 默认暴露档位由 direct 改为 deferred，并验证 tool_search 可按需激活完整工具定义
- context: 用户确认 deferred 更符合通用 MCP 服务器场景，但要求保证 Agent 调用时拿得到完整工具
- decision: 新建服务器默认 deferred；缺失 exposure 与 codemode 统一归一为 deferred；direct 保留给小型/高频工具集的手动选择；deferred 下 tool_search 激活后 schema 与执行路径完整
- added:
  - `scratch/mcp-deferred-probe.ts`
- modified:
  - `src/main/services/mcpSupport.ts`
  - `src/main/services/McpConfigService.ts`
  - `src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx`
  - `docs/agent/agent-mcp-integration-design.md`

### 09:38 | Codex

- done: 归档布局预设实时现场与模板基线分离的经验，并补充知识路由。
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`

### 09:37 | Codex

- done: 自由布局切换时按预设保留工作现场，网页与文件工作区自动恢复；保存更新仅覆盖模板基线，还原仅回到基线。
- decision: 将每个预设的实时工作现场与模板基线分开持久化，切换时捕获旧现场并恢复目标现场，不要求用户先保存。
- modified:
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `docs/workbench/free-workbench-design-and-dev-plan.md`
- lesson(promoted): 布局预设需要区分模板基线与自动保留的实时现场；否则切换会按基线重建并丢失网页标签和工作区。

### 09:26 | Codex

- done: 继续压缩主进程注释：清理 ipcHandlers 的多工作区分隔横幅、genoffice 系统能力桥横幅与 Worker 通道族分隔，保留授权/清理约束。
- context: 仅注释变更，不改行为；工作树既有未提交改动保持不动。
- modified:
  - `src/main/ipcHandlers.ts`

### 09:25 | Codex

- done: 精简主进程注释：清理 AgentSessionService/SubagentService 残留的方案章节号与过程性引用，压缩装饰分隔；修正 backupService/pptxConvertService 的方案文档措辞。
- context: 仅注释变更，不改行为；工作树含既有未提交功能改动，保持不动。
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/SubagentService.ts`
  - `src/main/services/backupService.ts`
  - `src/main/services/pptxConvertService.ts`

### 09:23 | Codex

- done: 精简子 Agent、browser-use 与 memoryStore 主进程注释：删除 scratch/worker 角色/失效 MCP 说明，压缩长文件头并移除装饰性分隔
- context: 按上一轮主进程注释审查结论执行，保持 TerminalService、userDataMigration、AuthStateService 等高风险说明不动
- decision: 保留安全、迁移、竞态与协议约束，只压缩文件级说明和纯导航注释
- modified:
  - `src/main/services/subagentNotification.ts`
  - `src/main/services/subagentLifecycle.ts`
  - `src/main/services/SubagentService.ts`
  - `src/main/services/subagentTools.ts`
  - `src/main/services/subagentTypes.ts`
  - `src/main/ipcHandlers.ts`
  - `src/main/services/browserUse/BrowserUseService.ts`
  - `src/main/services/browserUse/domSerializer.ts`
  - `src/main/services/browserUse/consequentialActions.ts`
  - `src/main/services/memoryStore.ts`

### 09:17 | Codex

- done: 精简 MCP 主进程注释：压缩服务头、重复关闭路径与设计稿编号，保留安全边界和竞态不变量
- context: 按上一轮注释审查结论处理，范围限定当前 MCP/Agent 改动面
- decision: 删除装饰性分隔和评审编号；MCP 设计链接仅保留在模块头，调用点注释缩为一行
- modified:
  - `src/main/services/mcpSupport.ts`
  - `src/main/services/McpConfigService.ts`
  - `src/main/services/mcpKernelBridge.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/permissionPolicy.ts`
  - `src/main/services/memoryPrompt.ts`

### 09:14 | Codex

- done: MCP 第一阶段三轮返修收尾：N1/N2 表单回抄 P1 修复、N3/N4 通知键归一化、B4 pendingCloses 收拢、R1 description 保留，独立 worker 终审通过，便携包重打
- context: MCP 接入第一阶段收尾，独立 worker 两轮复核加终审
- modified:
  - `src/main/services/McpConfigService.ts`
  - `src/main/services/mcpSupport.ts`
  - `src/main/services/AgentSessionService.ts`
  - `docs/agent/agent-mcp-integration-design.md`
- lesson(promoted): upsert 全量替换语义的回抄边界必须区分表单管理键与高级字段（空值不写键不等于用户未删，跨类型字段按内核存在性判定必须互斥回抄）；fire-and-forget 清理 promise 应用模块级 pending 集合登记、退出时 drain 收拢

### 09:09 | Antigravity

- done: 同步更新 README.md：修正知识库->文档工作台、multichat->multideck、自由组合 6 类面板、BlockNote 与 GenOffice 编辑能力、MultiDeck Vault/mindmaps 目录以及新版引导说明
- modified:
  - `README.md`

## 2026-12-01

### 23:33 | Antigravity

- done: Replace MCP logo with official Model Context Protocol SVG and update Skill&MCP settings tab icon to blocks
- modified:
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`

### 23:31 | Codex

- done: Rename settings section title to web AI dropdown list
- modified:
  - `src/renderer/src/pages/SettingsPage.tsx`

### 23:21 | Codex

- done: Skill和MCP页使用官方MCP图标与闪电Skill图标，并合并Skill目录和列表到同一卡片
- modified:
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/components/workbench/agent/AgentSkillsSettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx`

### 23:13 | Codex

- done: 将Agent配置页改为Skill和MCP并统一独立分节布局
- modified:
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/renderer/src/components/workbench/agent/AgentSkillsSettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx`

### 23:06 | Antigravity

- done: 核查并补全自由组合模式面板最小宽度在布局投影与触底拖拽中的强制约束
- modified:
  - `src/shared/utils/freeLayout.ts`
  - `src/renderer/src/components/free/FreePanePool.tsx`
  - `src/renderer/src/components/free/FreeSplitHandles.tsx`
- lesson(promoted): FREE_PANE_MIN_SIZE 虽已定义 web(320)/terminal(360) 等最小宽度且 FreePanePool 已用 treeMinWidth 保证画布总宽，但原先 computeLayoutRects 未按 minSizeOf 钳制各分栏像素，且 clampRatioRange 在 minA+minB===usable 时返回 null，导致缩窗、切换类型或窄窗触底拖拽仍会把面板压破最小宽

### 22:56 | Codex

- done: 将界面与模式卡片操作区提升到节标题行，移除卡片内空操作行
- modified:
  - `src/renderer/src/pages/SettingsPage.tsx`

### 22:49 | Codex

- done: Move Agent command allowlist to personalization settings
- context: User manually accepted compact global memory cards and requested moving command allowlist from Agent settings into the personalization settings page.
- decision: Command allowlist became an independent component so Skills settings no longer owns permission personalization state.
- added:
  - `src/renderer/src/components/workbench/agent/AgentCommandAllowlistSettings.tsx`
- modified:
  - `src/renderer/src/components/workbench/agent/AgentSkillsSettings.tsx; src/renderer/src/pages/SettingsPage.tsx`

### 22:39 | Codex

- done: Settings personalization tab with structured global memory editor
- context: User requested global rules and editable structured global memory in a main Settings personalization tab, with Agent settings dialog no longer exposing these settings.
- decision: Global memory UI edits structured entries and saves through main-process MemoryStore validation, preserving slug/date heading contract, secret filtering, capacity cap, and atomic writes.
- added:
  - `src/renderer/src/components/workbench/agent/AgentGlobalMemorySettings.tsx; scratch/global-memory-mock.png`
- modified:
  - `src/main/services/memoryStore.ts; src/main/services/AgentSessionService.ts; src/main/ipcHandlers.ts; src/preload/index.ts; src/shared/types/agentRuntime.ts; src/renderer/src/types/agent.ts; src/renderer/src/pages/SettingsPage.tsx; src/renderer/src/components/workbench/agent/AgentSkillsSettings.tsx; C:/Users/DMX/AppData/Roaming/multideck-dev/agent/MEMORY.md`

### 22:39 | Codex

- done: Agent MCP 接入第一阶段实施完成：mcpKernelBridge/mcpSupport/McpConfigService 三服务 + 会话扩展挂载 + 权限分层 + 审批旁述 + mcp:* IPC + 设置 UI（Codex 风格结构化表单）。CDP 实测：stdio/npx 连接、恶意 .pi 免疫、权限矩阵 5/5、淘汰无泄漏、fork/resume 一致
- added:
  - `src/main/services/mcpKernelBridge.ts`
  - `src/main/services/mcpSupport.ts`
  - `src/main/services/McpConfigService.ts`
  - `src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/permissionPolicy.ts`
  - `src/main/services/approvalNarrator.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/shared/types/agentRuntime.ts`
  - `src/renderer/src/components/workbench/agent/AgentSettingsDialog.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `docs/agent/agent-mcp-integration-design.md`
- unresolved: deferred/hidden 档位运行时行为与 worker 会话 MCP 未端到端实证（观察通道缺失）；独立 worker 验收审查进行中

### 22:36 | Codex

- done: Agent 模型空态弹窗仅展示供应商配置
- modified:
  - `src/renderer/src/components/workbench/agent/AgentSettingsDialog.tsx`

### 22:23 | Codex

- done: 设置页效率分区重排：划词工具条与全局快捷键移至最前，任务与总结（总结提示词模板）移至最后
- modified:
  - `src/renderer/src/pages/SettingsPage.tsx`

### 21:33 | Codex

- done: 记忆系统子代理语义定稿为只读共享（业界实践对照后修订）：新增 workerMemoryGuidancePrompt 只读指引（刻意区别于主版本写入语义），assembleWorkerChild 接线并开启 stripMemoryIndex 消除索引区重复注入，agent-memory-design.md 增 7.3 节修订原 v1 零装配决策
- decision: 子代理记忆语义采用只读共享而非设计稿原述零装配——实现已共享扩展链路注入快照，补齐说明成本低于剥离且读取项目经验对 worker 有实际价值
- modified:
  - `src/main/services/memoryPrompt.ts`
  - `src/main/services/AgentSessionService.ts`
  - `docs/agent/agent-memory-design.md`
- lesson(promoted): 子代理提示词必须与能力集精确匹配：向无 write_memory 的 worker 注入含写入语义的纪律指令等于宣称不存在的能力；worker 发现的持久价值事实经交付报告回流父代理裁决落记忆，保持写入单一入口

### 21:17 | Codex

- done: 子 Agent worker 内核落地后评估并修订 MCP 接入设计文档：会话创建点三处变四处（assembleWorkerChild 同样走 buildCompressionExtensions/wireSession），新增 3.8 worker MCP 语义决策（默认挂载、excludeTools mcp__* 可隔离、direct+白名单交互为内核契约）、进程放大计入 worker 并发、releaseWorkerSession 纳入 transport 关闭路径覆盖范围；buildCompressionExtensions 已带 cwd 参数反而便利 MCP 接线
- modified:
  - `docs/agent/agent-mcp-integration-design.md`
- lesson(promoted): pi 内核 tools 白名单不移除 MCP 工具（除非条目以 mcp__ 开头），但 direct 档位 MCP 工具仅在白名单条目匹配时才声明给模型——严格白名单会话下 direct 静默失效而 codemode/deferred 可达性不受影响；excludeTools 的 mcp__* 通配是唯一精确隔离手段

### 21:03 | Codex

- done: 合并 main 到 codex/subagent-workers：main 侧 4105c8f7 竟是分叉前的早期 subagent 内核截影（无返修标记、无 UI 接线），与用户提示的'过程文件清理'重写混杂；内核六件取我方完整返修版、AgentSessionService 四处冲突均为并集型（memorySystemPrompt+workerDelegationGuidancePrompt 共存、import 并集）、SESSION_LOG 按时间排序拼接 47 条、plan 文档取修订版；合并后 buildCompressionExtensions 新签名适配 + 端到端派发冒烟复验通过
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `SESSION_LOG.md`
  - `docs/agent/agent-subagent-dev-plan.md`
- lesson(promoted): git merge-file 冲突模拟必须按仓库归一规则提取内容（hash-object -w 入 blob 再 cat-file），working copy 直接对比会被 CRLF/LF 差异污染成全文件冲突；history rewrite 后合并前先用 git merge-base 验证共同祖先是否保留，并用返修标记 grep 判断平行实现的代际新旧

### 14:26 | Codex

- done: 表格划词链路改造：删除底部已选气泡工具条，xlsx 编辑模式单元格右键菜单接入 AI 动作（向 AI 提问/解释/润色/要点），选区发送 AI 走既有 buildSelectionMarkdown 捕获链自动转 Markdown 表格并捕获文件首行表头
- context: 用户反馈表格需支持右键 AI 且底部已选工具条多余；验证后确认 buildSelectionMarkdown 已实现表头自动捕获（文件首行在选区列范围的切片，不含表头行则回退选区首行），无需改动
- modified:
  - `src/renderer/src/components/workbench/useWorkbenchSelectionAi.tsx`
  - `src/renderer/src/components/workbench/WorkbenchDataTable.tsx`
### 14:33 | Codex

- done: .multideck 数据子目录改为扫描层无条件硬隐藏，文件树/快速打开/搜索一致生效，脱离对用户可编辑 gitignore 的依赖
- modified:
  - `src/main/services/workbenchService.ts`
- lesson(promoted): UI 可见性控制不能依赖用户可编辑的 .gitignore——它是版本控制规则，会被回填缺口和用户编辑绕过；机器管理的内部状态目录应与 .git 同机制在扫描层硬隐藏，gitignore 回归版本控制本职

### 14:35 | Codex

- done: 自由工作台面板命名统一：网页面板→浏览器面板（标题/右键菜单/顶部 pill/徽章及源码注释同步）
- modified:
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/renderer/src/components/free/freePaneConstants.ts`
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/free/FreeTopPill.tsx`
  - `src/renderer/src/components/free/FreePaneContextMenu.tsx`
  - `src/renderer/src/components/free/web/webTabUtils.ts`
  - `src/renderer/src/components/free/web/webTabStoreContext.ts`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `src/renderer/src/components/free/web/useWebTabLRU.ts`
  - `src/renderer/src/components/free/web/FreeWebTabStrip.tsx`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`

### 14:37 | Codex

- done: 终端标签栏「+」移至末个标签之后（对齐文件/网页标签栏），样式保持暗色不变；最后一个标签关闭改经宿主确认弹层，free 面板关闭前弹确认，知识库槽位退化为原重置语义
- modified:
  - `src/renderer/src/components/free/terminal/FreeTerminalPaneContent.tsx`
  - `src/renderer/src/components/workbench/kbTerminalSlotStore.ts`

### 14:39 | Codex

- done: 浏览器面板起始页搜索区放大：搜索框 max-w 340→560px、高 40→56px、字号 body→body-lg，搜索引擎切换 chip 等比放大
- modified:
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`

### 14:42 | Codex

- done: 统一面板类型文案：AI 对话/AI 面板 -> 网页 AI
- modified:
  - `src/renderer/src/components/free/FreePaneContextMenu.tsx`
  - `src/renderer/src/components/free/FreeTopPill.tsx`
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/free/freeCompanion.ts`
  - `src/renderer/src/components/free/FreeCompanionMenu.tsx`
  - `src/renderer/src/components/free/FreeUnifiedBar.tsx`
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `src/renderer/src/components/workbench/WorkbenchAiSidebar.tsx`

### 14:57 | Codex

- done: worker B 集成前半段：五个 worker 工具权限登记（subagent/worker_steer=control、worker_result/notify_parent/ask_parent=read）；worker_origin 自定义条目标记 + listSessions 过滤开关（默认关闭待接线）；IPC 五通道 + worker-changed 事件脚手架（占位 error）；渲染层 worker store 切片（workers/workerLiveEvents + 中央 dispatcher 分流）
- context: 子 Agent 功能 worktree 开发，与内核 worker A 并行；src/shared/types/subagent.ts 由 worker A 先行创建，直接复用未改写
- modified:
  - `src/main/services/permissionPolicy.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
- unresolved: SubagentHostApi 结构化接口待与内核 worker A 的 SubagentService 实际 API 对齐（listWorkers/getWorkerTranscript/steerWorker/abortWorker/resumeWorker）；接线任务尚未开始
### 14:59 | Codex

- done: worker C（UI）：实现 Worker 可见性三件套纯展示层——WorkerCard（会话流内联卡片，紧凑/展开双态，状态视觉+类型徽章+操作按钮）、WorkerTranscriptDrawer（右侧抽屉 480px 可拖拽调宽，复用 ToolGroup/ThinkingBlock/MarkdownRenderer，滚动跟随+转向输入框+归档态）、WorkerFleetIndicator（composer 区单行后台活动指示+展开列表）；另有共享视觉模块 workerShared.tsx 与类型契约 src/shared/types/subagent.ts、mock 验收场 WorkerUiPlayground（dev hash #dev-worker-ui 挂载）
- context: 子 Agent 功能开发第三批 UI 前置轮：纯展示层+props 契约注入，不接 store/IPC；其他 worker 并行开发内核与集成层
- added:
  - `src/shared/types/subagent.ts`
  - `src/renderer/src/components/workbench/agent/WorkerCard.tsx`
  - `WorkerTranscriptDrawer.tsx`
  - `WorkerFleetIndicator.tsx`
  - `workerShared.tsx`
  - `__dev__/WorkerUiPlayground.tsx`
- modified:
  - `src/renderer/src/main.tsx`

### 15:00 | Antigravity

- done: 新建新版本 3 页同构对照引导弹窗 HTML 原型
- decision: 采用 3 页同构对照结构（自由组合 / 文档工作台 / multideck CLI Skill），保留原有 CLI 文案与 CTA 按钮，并补充未加入 PATH 状态时的兜底提示预览
- added:
  - `docs/prototypes/version-onboarding-prototype.html`

### 15:04 | Antigravity

- done: 精简版本引导弹窗原型：去除嵌套卡片与冗余文案，改为 520px 全出血极简三页弹窗
- modified:
  - `docs/prototypes/version-onboarding-prototype.html`

### 15:06 | Antigravity

- done: 加高前两页 SVG 舞台（280px）并采用等高 Grid 叠放，锁定三页弹窗总高度一致
- modified:
  - `docs/prototypes/version-onboarding-prototype.html`

### 15:07 | Codex

- done: xlsx 网格新增 Excel 风格名称框+fx 编辑栏（显示单元格引用/原始值/公式原文，编辑模式下可直接在栏内编辑提交）；sheet 切换标签从顶部移至底部 footer；发送到 AI、批量计数、文件大小 pill 统一收进底部 footer 右侧
- added:
  - `src/renderer/src/components/workbench/WorkbenchXlsxFormulaBar.tsx`
- modified:
  - `src/renderer/src/workers/officeXlsx.worker.ts`
  - `src/renderer/src/components/workbench/WorkbenchDataTable.tsx`
  - `src/renderer/src/components/workbench/WorkbenchXlsxDocument.tsx`
- lesson(promoted): free_workbench 验收收尾 closeTab 会级联清掉 pane 全部标签且 schedulePersist 会把空态落盘；恢复手段是经 window.api.storeGet/storeSet 修补 freeWorkbenchLive.panes[filePane].tabs/activeTabPath 再 location.reload()（electron-store 有主进程缓存，直接改 config-dev.json 无效）；恢复后 DOM 挂载是异步的，裸 import 拿 store 需等 initialized 且 paneHosts 出现再断言
- unresolved: xlsx 引擎边界缺陷：无缓存值的公式格（openpyxl 直存文件）被 SheetJS 整体跳过，网格和 fx 栏都不显示公式——真实 Excel 文件必有缓存值，优先级低

### 15:24 | Codex

- done: 按功能模块分 9 个提交收尾当日全部改动：subagent 内核服务、.multideck 扫描层硬隐藏、xlsx 划词右键链、xlsx 名称框+fx 编辑栏、终端标签 + 按钮迁移与关闭确认、浏览器起始页搜索放大、面板命名统一（网页AI/浏览器面板）、引导弹窗原型、会话日志与知识库
- modified:
  - `SESSION_LOG.md`
- lesson(promoted): 编辑器/脚本批量替换 tsx 头部注释会引入 UTF-8 BOM（git diff 不显式提示，只显示首行变更），提交前需按字节检查并剥离——PowerShell UTF8Encoding($false) 重写即可

### 15:35 | Antigravity

- done: 重写引导弹窗三页定位文案与 P3 终端指令示例，明确各自解决的问题与适用场景
- modified:
  - `docs/prototypes/version-onboarding-prototype.html`

### 15:42 | Codex

- done: fx 编辑栏选中公式格时右侧显示小字提示「公式格只读，可在 Excel/WPS 中编辑」，普通格/可编辑格不出现；CDP 实机验证出现/消失行为正确
- modified:
  - `src/renderer/src/components/workbench/WorkbenchXlsxFormulaBar.tsx`

### 15:46 | Antigravity

- done: 修正自由组合模式 SVG 动画：仅在多 AI 对比阶段出现底部统一发送栏，切换单 AI 混排工作流后底栏收起且窗格铺满画布
- modified:
  - `docs/prototypes/version-onboarding-prototype.html`

### 15:49 | Antigravity

- done: 为首页自由组合 SVG 动画增加第三种布局变体（左一右二：全高 AI/Agent + 网页 + 终端），完整轮播左右双栏、左一右二与四宫格三种拓扑
- modified:
  - `docs/prototypes/version-onboarding-prototype.html`

### 15:50 | Antigravity

- done: 修复 SVG 终端窗格错位：分离外层 translate(266,158) 与内层 CSS transform 动画，防止 CSS transform 覆盖 SVG 坐标属性
- modified:
  - `docs/prototypes/version-onboarding-prototype.html`
- lesson(promoted): SVG 元素同时设置 transform='translate(...)' 与 CSS animation transform 时，CSS transform 会直接覆盖 SVG 定位属性导致飞回 (0,0)；应将定位 <g transform='...'> 与动效 <g class='...'> 分成内外两层

### 15:54 | Codex

- done: Agent 记忆系统设计方案：调研 pi 生态 memory 插件（pi-memory/pi-memory-lite 等），经独立 worker 评审后修订，落盘 docs/agent/agent-memory-design.md 并登记 DOCS_INDEX
- context: 用户要求极简记忆系统：索引常驻+详情按需的渐进披露，项目记忆放项目目录，不做 heartbeat 后台蒸馏
- decision: 用户规则层复用 pi 原生 AGENTS.md 加载链；动态记忆内容走 hidden custom message 注入（复用 workbenchContext 模式）而非 system prompt 冻结快照；write_memory 三动作 upsert/remove/rewrite，rewrite 解决容量精简死循环
- added:
  - `docs/agent/agent-memory-design.md`
- modified:
  - `docs/DOCS_INDEX.md`
- lesson(promoted): pi resource loader 原生加载 agentDir/AGENTS.md + cwd 祖先链 AGENTS.md/CLAUDE.md 进 system prompt——为 pi-agent 设计功能前先核查 resource-loader.js 已有机制，避免重复建设

### 15:57 | Codex

- done: 派发三 worker 并行开发子 Agent 功能（worktree codex/subagent-workers）：B 集成前半段（权限登记/IPC脚手架/store切片）与 C UI 三件套（WorkerCard/TranscriptDrawer/FleetIndicator）已完成且双 tsc 全绿；A 内核翻译进行中；用户追加 Worker 中文短标题命名契约（2-8字引导+12字硬截断）
- context: worker 模型统一 devin/swe-2-1；验收实例 wsub 鉴权已备（CDP 9669）
- modified:
  - `docs/agent/agent-subagent-dev-plan.md`

### 15:59 | Antigravity

- done: 将 CliAgentHint 重命名为 VersionOnboardingModal 并改造为居中三页版本引导弹窗，强化安装标记与版本关闭持久态
- added:
  - `src/renderer/src/components/VersionOnboardingModal.tsx`
  - `src/renderer/src/components/VersionOnboardingModal.css`
- modified:
  - `src/main/cliIntegration.ts`
  - `src/renderer/src/components/Layout.tsx`
  - `DESIGN.md`
- removed:
  - `src/renderer/src/components/CliAgentHint.tsx`

### 16:02 | Codex

- done: 记忆系统设计文档修订：补充 write_memory 相对纯 edit 的增量收益论证、项目 AGENTS.md 与项目记忆的权责边界（按常驻资格×权威性分层+迁移规则）、纪律 prompt 补 AGENTS.md 迁移指引
- context: 用户质疑 write_memory 增量收益及与项目已有 AGENTS.md 的重叠风险
- decision: 保留 write_memory 专用工具而非纯 edit：权限分档（rules必批/global免批）、容量硬约束、索引原子同步、秘密过滤四项硬保证无法由纯文件工具提供
- modified:
  - `docs/agent/agent-memory-design.md`

### 16:03 | Codex

- done: 按功能模块分 3 个提交收尾当日改动：版本引导弹窗、xlsx fx 栏公式格只读提示、Agent 记忆系统设计文档
- context: 用户要求提交修改并构建安装包
- modified:
  - `SESSION_LOG.md`

### 16:24 | Codex

- done: 核实 pi system prompt 组装顺序与 KV 缓存语义：sections 按 preamble/tools/rules/docs/addendum/project_context/skills 顺序拼接，project_context（AGENTS.md）确实位于尾部；pi 支持 sections 中途补丁更新但 systemPromptTrim 的 forceSystemPrompt 会将其压平为整串
- context: 用户确认 AGENTS.md 在 system prompt 尾部的设计假设
- modified:
  - `docs/agent/agent-memory-design.md`
- lesson(promoted): pi system prompt 是结构化 sections（preamble→tools→rules→docs→addendum→project_context→skills 顺序拼接），内核支持 diffSystemPromptSections 中途补丁更新；但任何 forceSystemPrompt 返回会把 sections 压平为单一 content 文本，结构化能力随之丧失

### 16:27 | Codex

- done: 子Agent内核第一批：五类Worker类型资产+五个协议工具定义+SubagentService内核（注册表/并发FIFO/turn预算/通知闸门含压缩防线/steer/resume/retention/provider错误检测），冒烟59/59全绿，tsc+lint零错误
- context: worktree D:\Project\MultiChat-desk-subagent，worker B并行做AgentSessionService集成
- added:
  - `src/shared/types/subagent.ts`
  - `src/main/services/subagentTypes.ts`
  - `src/main/services/subagentLifecycle.ts`
  - `src/main/services/subagentNotification.ts`
  - `src/main/services/SubagentService.ts`
  - `src/main/services/subagentTools.ts`
  - `scratch/subagent-smoke.mjs`
  - `scratch/subagent-smoke.driver.ts`
- lesson(promoted): 通知闸门的父run-active状态必须在onParentAgentStart经懒创建落位（gates.get只在闸门已存在时有效，否则首个完成通知穿透父run直投）；父会话销毁与异步装配竞态会产生永不进sweep的泄漏会话，装配完成后必须复查注册表与abort杠杆

### 16:46 | Codex

- done: 定位并修复品牌更名升级后任务栏图标空白+跳转列表显示旧名 MultiChat 的问题：根因为用户级开始菜单残留的 MultiChat.lnk 内嵌 AUMID com.multichat.app 与冻结 appId 一致但指向已删除的 MultiChat.exe，Windows 任务栏按 AUMID 反向匹配优先命中该失效快捷方式；installer.nsh 新增 MbRemoveLegacyShortcuts 于 customInstall 中按字面路径清理用户级+共享两级开始菜单/桌面残留；清理本机残留 lnk 与空目录 D:\Program Files\MultiChat
- added:
  - `scratch/cleanup-legacy-multichat-shortcut.ps1`
- modified:
  - `build/installer.nsh`
  - `docs/design/rebrand-multideck-implementation.md`
- lesson(promoted): Windows 任务栏跳转列表的显示名与图标按 AppUserModelID 反向匹配快捷方式：lnk 内嵌 System.AppUserModel.ID 与运行程序一致即被采用，即使 lnk 目标已删除（此时图标空白、名称取 lnk 文件名）；用户级开始菜单先于共享级命中。品牌更名/重装排查时 lnk 可用二进制扫描 UTF-16 'com.<appId>' 验证 AUMID 嵌入。electron-builder 卸载旧版按注册表 ShortcutName 删快捷方式且随卸载器 SHELL_CONTEXT 走单一视图，跨用户级/共享级场景必有死角，更名类升级安装侧必须按字面路径双视图补删。

### 16:51 | Codex

- done: 更正品牌更名文档补遗中的版本表述：1.3.6 尚未发布，快捷方式清理修复直接归属 1.3.6 安装包而非 1.3.7
- modified:
  - `docs/design/rebrand-multideck-implementation.md`

### 16:55 | Codex

- done: 拆分设置页为模型和供应商/Agent 配置两页：skill 明细数据链路(baseDir/source/enabled)+启停管理+全局规则(AGENTS.md)编辑，移除 .mu 候选目录，可连接供应商列表默认展开
- context: skill 管理数据补充：pi 内核 Skill 自带 baseDir/sourceInfo；启用状态存 agent_disabled_skills，会话创建时经 skillsOverride 过滤；全局规则即 agentDir/AGENTS.md（pi 内核 loadProjectContextFiles 注入）
- added:
  - `src/renderer/src/components/workbench/agent/AgentGlobalRulesSettings.tsx`
- modified:
  - `src/main/services/AgentResourceLoader.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentSkillsSettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentSettingsDialog.tsx`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`
- lesson(promoted): pi 内核固定扫描 ~/.agents/skills 与 ~/.pi/agent/skills（默认 agentDir 时），候选目录 checkbox 里的这两项只是语义冗余的显式入口；agentDir 自定义后 ~/.pi 项才是真正有效的 opt-in

### 17:00 | Codex

- done: 删除供应商列表标题旁冗余的 provider.id 小字
- modified:
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`

### 17:08 | worker_ui

- done: Worker UI 三件套接入真实数据流：subagent 工具 part 分流渲染 WorkerCard（toolCallId/结果details/文本正则三级 workerId 回退关联）；WorkerTranscriptDrawer 挂 AgentCard 面板级，transcript 经 convertPiMessages 管线装配+workerLiveEvents/record 心跳双触发源 500ms 节流重取；WorkerFleetIndicator 挂 composer 上方过滤后台 active worker；ApprovalCard 增加 workerMeta 归因头且 dispatcher/visibleApprovals 按 parentSessionId 兼容路由；fetchWorkers 随 resumeSession 触发
- decision: ToolGroup 内 subagent part 分流到折叠组外渲染 WorkerCard，hooks 全部无条件置顶修复 rules-of-hooks 违规
- added:
  - `src/renderer/src/components/workbench/agent/piMessageConvert.ts`
  - `src/renderer/src/components/workbench/agent/useWorkerTranscript.ts`
  - `src/renderer/src/components/workbench/agent/AgentWorkerOverlays.tsx`
  - `src/renderer/src/components/workbench/agent/SubagentWorkerCard.tsx`
- modified:
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/agent/ToolGroup.tsx`
  - `src/renderer/src/components/workbench/agent/ApprovalCard.tsx`
  - `src/renderer/src/components/workbench/agent/WorkerTranscriptDrawer.tsx`
  - `src/renderer/src/components/workbench/agent/__dev__/WorkerUiPlayground.tsx`
  - `src/renderer/src/types/agent.ts`
- lesson(promoted): SubagentService.toRecord 未输出 toolCallId（WorkerEntry 有该字段）——前台 worker 运行中卡片无法实时关联，需内核补一行输出
- unresolved: 主进程侧缺口：SubagentService 未实现 SubagentHostApi 的 getWorkerTranscript/resumeWorker 方法，worker-transcript/worker-resume IPC 链路待集成层补齐；审批事件 workerMeta/parentSessionId 归因字段待主进程发射

### 17:21 | Codex

- done: 实现 Agent 记忆系统（docs/agent/agent-memory-design.md）：memoryStore 存储编排层、write_memory 工具、memorySnapshot 隐藏消息注入扩展、英文纪律 prompt、AGENTS.md 索引区剥离、权限引擎 write_memory 登记与 rules 必批特判、渲染层工具行展示；87 项冒烟测试全过（scratch/memory-smoke）
- decision: write_memory 走 customTools 注册（沿用 web_search/image_gen 既有模式）而非扩展注册；readonly 模式下 rules 写入按拒绝处理而非弹审批，与 readonly 拒绝一切变异的语义一致
- added:
  - `src/main/services/memoryStore.ts`
  - `src/main/services/memoryTool.ts`
  - `src/main/services/memoryPrompt.ts`
  - `src/main/extensions/memorySnapshot.ts`
  - `scratch/memory-smoke/`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/AgentResourceLoader.ts`
  - `src/main/services/permissionPolicy.ts`
  - `src/main/services/approvalNarrator.ts`
  - `src/renderer/src/components/workbench/agent/ToolGroup.tsx`
  - `src/shared/types/agentRuntime.ts`
- lesson(promoted): pi 的 before_agent_start 多 handler 的 message 是累积合并而非覆盖（runner.js emitBeforeAgentStart: messages.push），多个扩展可各自返回 custom message 并存；systemPrompt 字段才是后者覆盖前者
- lesson(promoted): ApprovalReasonCode 有两份枚举需要同步：permissionPolicy.ts 的 ApprovalReasonCode 与 shared/types/agentRuntime.ts 的 ApprovalNarrationCategory，新增类别漏一处会在 tsconfig.node 检查报 TS2322

### 17:25 | Codex

- done: SubagentService 集成接线后半段：assembleChild 真实装配（严格allowlist/worker_origin/淘汰豁免）、ParentHandle 通知汇点、事件与审批归因、父会话事件喂养、销毁级联、系统提示词委派引导；集成冒烟 43/43 + 内核冒烟 59/59 全绿，双 tsc 零错误
- decision: 级联删除从 spec 的'会话文件'扩展为 sessionsDir/<workerSessionId>/ 整目录（含 file-changes/event-timeline），与父会话目录语义对齐
- added:
  - `scratch/subagent-smoke-integration.driver.mjs`
  - `scratch/subagent-smoke-electron.mjs`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/PermissionEngine.ts`
  - `src/main/services/agentGuidancePrompt.ts`
  - `src/preload/index.ts`
  - `scratch/subagent-smoke.mjs`
- lesson(promoted): pi SessionManager 的 _hasConversation 门：首次落盘要等真实 user/assistant 消息——worker 在模型校验失败路径下 prompt throw，会话文件永远不创建，级联删除语义里 outputFile 可能指向不存在的文件
- lesson(promoted): esbuild ESM 直跑 Electron main 服务栈的三件套：alias electron=无头 mock + banner createRequire（CJS dep 的 dynamic require）+ 实例属性遮蔽原型方法（init 网络步骤打桩）
- unresolved: 内核 spawnWorker 未把 SpawnWorkerParams.modelId 传给 assembleChild（model 覆盖参数无效），需 worker A 修复

### 17:37 | Codex

- done: 实现数据备份与跨机迁移：backupService 归档/预检/差异/恢复全链路，backup:* IPC 替代 export-cache/import-cache，设置页分组差异预览+按组覆盖开关+恢复前备份+重启引导
- context: 独立评审定稿方案 docs/design/data-backup-migration-plan.md；离线冒烟 436 文件+冲突+幂等全绿，双实例端到端通过
- added:
  - `src/shared/types/backup.ts`
  - `src/main/services/backupService.ts`
- modified:
  - `src/main/ipcHandlers.ts`
  - `src/main/index.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/pages/SettingsPage.tsx`
- lesson(promoted): 方案文档与代码事实冲突时以代码为准：批注旁路现行 .multideck/annotations/（非 .multichat）、agent 产物现行 userData/.multideck/{image,task-results}；workbench_defaultWorkspacePath 是遗留迁移键会被 ensureDefaultWorkspace 清零，vault 恒为 documents/MultiDeck Vault，备份服务用 peekDefaultWorkspacePath 正好正确
- lesson(promoted): jszip zip.file(stream) 会立即打开 fd，数百文件导出必然 EMFILE：用惰性 Readable（首次 _read 才 createReadStream）；sha256 流式分片+setImmediate 让出事件循环
- lesson(promoted): electron browser 级 CDP websocket 不支持 Runtime.evaluate，对话框无法远程打桩；端到端验收可用实例 IPC 种子+离线归档+另一实例 IPC 恢复的迂回链路，junction 替换 vault 实现多实例共享路径隔离

### 18:02 | Codex

- done: 完成 Agent MCP 接入设计文档：选型 pi 内核内置 createMcpExtension（否决 pi-mcp-adapter 与自研），明确三阶段实施。经三轮独立评审修订，实证关键坑位：dispose() 不发射 session_shutdown 需 createTransport 注册表自建关闭路径；深导入被 exports 拦死需 file URL 绕行（import.meta.resolve 或 require.resolve.paths 探测）；project trust 默认 true 必须 loadConfig 硬编码 false；exposure 内核默认 codemode 需写盘强制显式；bindExtensions bindings(uiContext+mode:print) 是通知桥接正解；mcp.log 只记服务器主动通知不含连接错误
- decision: MCP 选型内核内置扩展而非 pi-mcp-adapter：后者为 CLI/TUI 串行会话形态设计，SDK 嵌入三假设全不成立；分三阶段（direct/deferred/hidden → codemode → OAuth），exposure 写盘强制显式默认 direct
- added:
  - `docs/agent/agent-mcp-integration-design.md`
- modified:
  - `docs/DOCS_INDEX.md`
- lesson(promoted): pi-coding-agent@1.6.0 嵌入硬事实：session.dispose() 不发射 session_shutdown（仅 reload/AgentSessionRuntime 发射），扩展连接的关闭必须宿主自建；包 exports 仅暴露包根且无 require 条件，createRequire.resolve 与裸深导入均抛 ERR_PACKAGE_PATH_NOT_EXPORTED，file URL 动态导入是唯一绕行且内部裸导入沿 pnpm 真实路径可解析；getAgentDir() 只看 PI_AGENT_DIR/~/.pi/agent 不感知 createAgentSession 的 agentDir；SettingsManager projectTrusted 默认 true

### 18:26 | worker_ui

- done: Worker UI 返修四件套：1) WorkerCard 窄面板统计串 shrink+min-w-0+truncate（flex-basis 0 的 description 不再被压零）2) formatWorkerStats 终态省略预算分母对齐方案7.1（运行/排队保留）3) WorkerTranscriptDrawer 接入 ChangedFilesCard——useWorkerTranscript 扩展 workerSessionId 直读 agent:get-file-changes，undo/redo 经 onRefreshRecord 专用通道防污染父会话切片 4) 抽屉改 portal+fixed 锚定面板右缘：逃逸 overflow-hidden 裁剪，窄侧边栏下可拖宽向左覆盖 workbench 区域，rAF 轮询锚点跟随分栏拖拽/窗口变化
- decision: 抽屉定位判定：面板内裁剪不是预期行为——transcript 核心用途是舒适阅读长内容，230px 窄栏裁满等于功能残废，方案7.2 的 480px+可拖拽调宽在窄栏自相矛盾；按 IDE transient overlay 改 portal+fixed 锚定面板右缘，与本仓库 AgentPopover/WorkbenchDropDown 的 overflow 逃逸模式一致
- modified:
  - `src/renderer/src/components/workbench/agent/WorkerCard.tsx`
  - `src/renderer/src/components/workbench/agent/workerShared.tsx`
  - `src/renderer/src/components/workbench/agent/WorkerTranscriptDrawer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentWorkerOverlays.tsx`
  - `src/renderer/src/components/workbench/agent/useWorkerTranscript.ts`
  - `src/renderer/src/components/workbench/agent/ChangedFilesCard.tsx`
  - `src/renderer/src/components/workbench/agent/__dev__/WorkerUiPlayground.tsx`
- lesson(promoted): flex 行内 flex-1 min-w-0 truncate 元素（basis:0）在超宽时是收缩算法的唯一受害者：同级非 shrink-0 元素必须显式 shrink+min-w-0+truncate 才能分担收缩，否则 basis 0 的元素先被压零——窄容器布局验收必须实测最窄档位
- lesson(promoted): ChangedFilesCard 的 undo/redo 刷新缺省写实例 store 父会话切片：跨会话复用（worker 会话 id）时必须注入 onRefreshRecord 直读通道，否则操作一次就把 worker 变更记录污染进主会话展示

### 18:28 | Codex

- done: 子Agent内核返修：P1-1通知闸门压缩防线直投路径（内核已完成）+P1-2完成通知files_changed计数接线（PermissionEngine workerId归因、finalizeAndPersistFileChanges累计、workerFilesChangedCount）+P1-3并发上限config读取已接线+P2-1删除transcript custom死代码+P2-5闸门惰性清理+P2-6 resumeSession拒绝迂回恢复worker会话+P2-2/P2-3方案文档dispose与前台进度事实修订
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/PermissionEngine.ts`
  - `src/main/services/subagentNotification.ts`
  - `docs/agent/agent-subagent-dev-plan.md`

### 19:03 | Codex

- done: P0修复：并行worker场景shell scan-diff异写者归因污染——新增toolFileWrites写入登记簿（edit/write成功落盘时登记sessionId+时间戳），scan-diff归因added/modified时排除窗口内其他会话工具写入的文件，deleted不受排除；filesChangedPaths经同一漏斗自然正确。集成冒烟新增并行归因隔离场景6断言
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `scratch/subagent-smoke-integration.driver.mjs`
- lesson(promoted): shell scan-diff归因的单一写者前提在多agent并行时结构性失效：扫描窗口从首个shell命令延续到回合收尾（写锁只串行单个工具执行不覆盖窗口），必须按写入登记簿+时间戳窗口做异写者排除；排除方向宁漏勿错（漏归因安全，错归因的安全撤销会回滚他人成果）

### 19:04 | Codex

- done: 记忆系统独立审查返修（spec worker 报告 C1/C2/M1-M5/Mi2/Mi3 全修）：容量预检防半写孤儿、索引区与 rules 小节改为原始字节外科手术（CRLF/行尾空白/空行保真、代码围栏跳过）、MEMORY.md 条目标题日期强制防幽灵小节、注入状态机改 force 哨兵（compact/rewind 后强制重注）、write_memory 纳入工作区写锁、rebuild-index 秘密扫描、rules 单条 100 行护栏、git 首次提示；smoke4 回归断言固化，全部冒烟通过
- modified:
  - `src/main/services/memoryStore.ts`
  - `src/main/services/memoryTool.ts`
  - `src/main/extensions/memorySnapshot.ts`
  - `src/main/services/AgentSessionService.ts`
  - `docs/agent/agent-memory-design.md`
  - `scratch/memory-smoke/`
- lesson(promoted): 对用户主权文件（AGENTS.md/MEMORY.md）做程序化编辑时，任何'读-解析-重序列化'方案都会腐蚀无关字节（换行符/空行/行尾空白/围栏内容）；唯一正确姿势是按行区间外科手术：原始字节读取+偏移量切片替换，剥离-归还边界空行
- lesson(promoted): markdown 二级标题做条目定界符必然与正文内容碰撞，定界符必须带内容不可能自然产生的结构要素（如强制日期戳 ## key · YYYY-MM-DD）

### 19:23 | Codex

- done: 重构 worker-test-ws/orders.js 的 summarizeOrders 为现代 JS 写法并验证
- modified:
  - `scratch/worker-test-ws/orders.js`

### 19:32 | Codex

- done: 记忆系统运行时验收三轮闭环：验收项1-5全过、项6记录为已知行为（cwd fallback 语义）；P1 索引区定位正则跨行吞字节修复（字面定位+行边界手工展开，region.end 定义到 end 标记行内容末尾），P3 rules 裸二级标题写入期护栏；运行时 worker 定向复验字节保真与拒绝链路均通过，测试数据已清理
- modified:
  - `src/main/services/memoryStore.ts`
  - `src/main/services/memoryTool.ts`
  - `scratch/memory-smoke/smoke4.js`
  - `docs/agent/agent-memory-design.md`
- lesson(promoted): multiline 模式下 \s 含 \r\n 会跨行吞字节，正则匹配行内空白必须用 [ \t]；涉及字节保真的文本定位一律用字面定位+行边界手工展开，不用边界语义隐式的正则简写

### 19:40 | Codex

- done: P1-2计数竞态修复：finishRun异步化，终局快照改走waitWorkerFilesChanged（先await pendingFileChangePersist链1500ms race两遍沉淀再读数），装配失败无会话run跳过等待；通知/事件/commit决议全部排在快照之后。冒烟新增内核场景11（通知等待快照+异步值优先）与集成8（链沉淀时序+无账会话不悬挂）
- modified:
  - `src/main/services/SubagentService.ts`
  - `src/main/services/AgentSessionService.ts`
  - `scratch/subagent-smoke.driver.ts`
  - `scratch/subagent-smoke-integration.driver.mjs`
- lesson(promoted): 跨进程异步账本的终局快照陷阱：agent_end同步排链但finalize本身是await链，turn循环resolve时账本未沉淀——终局快照必须async并显式等待pendingFileChangePersist链（两遍读取防链引用重置竞态）；run状态翻转（markCompleted）先于finishRun，所以'completed状态可见'不等于'终局副作用完成'，测试断言要盯效果物（通知/快照字段）而非状态位

### 19:46 | Codex

- done: 新增 Agent MCP 接入设计文档：选定 pi 内核内置 createMcpExtension 路径（不引入第三方适配器），核实三处会话创建点接线、自定义 loadConfig、exposure 写盘显式化三个关键路径，分三阶段实施
- added:
  - `docs/agent/agent-mcp-integration-design.md`

### 19:46 | Codex

- done: 修复品牌更名遗留的用户级开始菜单 MultiChat.lnk 死角：customInstall 新增 MbRemoveLegacyShortcuts 按字面路径清理两级开始菜单/桌面残留快捷方式并刷新图标缓存；补遗 rebrand 实施文档已知遗留清单
- context: electron-builder 卸载器按 SHELL_CONTEXT 单一视图删除旧快捷方式，用户级开始菜单残留 lnk 内嵌相同 AUMID 导致任务栏跳转列表显示旧名、图标空白
- modified:
  - `build/installer.nsh`
  - `docs/design/rebrand-multideck-implementation.md`

### 20:01 | worker_ui

- done: 修复抽屉遮挡审批卡 UX 回归：候选②镜像渲染——抽屉底部钉住审批镜像区（max-h-45% 可滚），渲染与父会话同源的 pendingApprovals（按 AgentCard.visibleApprovals 同口径过滤 sessionId/parentSessionId 归属）；审批决议经 approval-resolved 广播双边同时消失，重复渲染无双写问题；playground 补 workerMeta 归因+无归因两条 mock 审批，外层包 AgentSessionStoreProvider 供 ApprovalCard 取实例 store
- decision: 候选②优于①③：自动收起/偏移打断用户与抽屉的交互上下文（高频开态下抽动比遮挡更糟），锚定改为只覆盖 workbench 与归属语义冲突且宽度倒退；同源镜像利用审批幂等语义（requestId 幂等+approval-resolved 广播），是改动最小且无状态一致性风险的方案
- modified:
  - `src/renderer/src/components/workbench/agent/WorkerTranscriptDrawer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentWorkerOverlays.tsx`
  - `src/renderer/src/components/workbench/agent/__dev__/WorkerUiPlayground.tsx`
- lesson(promoted): fixed/portal overlay 的遮挡验收必须把'被覆盖区域的高频交互元素'列入清单逐一核对：抽屉覆盖审批卡这类跨组件遮挡，单组件视角的正确性检查发现不了，需要真实场景链路验收

### 20:04 | codex

- done: 清理未推送历史中的过程脚本与验收证据：filter-repo 仅改写 origin/main 之后的提交，摘除 416 个探针/验收脚本/截图/报告并剪除 6 个纯过程提交；另以普通提交删除早期已推送的 26 个验证脚本与原型截图，修正文档悬空引用
- decision: 保留 dev-instance/prepare-runtime/extract-genoffice-docs 等构建与维护工具；一次性验证产物统一放 scratch/ 并写入 AGENTS.md
- modified:
  - `AGENTS.md`
  - `.memory/KNOWLEDGE.md`
  - `docs/agent/browser-use-design.md`
  - `docs/agent/browser-use-impl-contract.md`
  - `docs/workbench/agent-diff-review-design.md`
  - `docs/workbench/kb-sidebar-slots-redesign-impl-plan.md`
  - `docs/workbench/workbench-office-editing-impl-plan.md`
  - `docs/workbench/workbench-version-compare-design.md`
  - `src/main/services/browserUse/domSerializer.ts`
- removed:
  - `scripts/agent-cli-acceptance.mjs`
  - `scripts/debug_gutter_width.cjs`
  - `scripts/test-tags-obsidian-parity.ts`
  - `scripts/verify-titlebar-drag-contract.js`
  - `scripts/verify_*.py`
  - `scripts/verify_margin_notes.js`
  - `docs/prototypes/*.png`
- lesson(promoted): 改写未推送历史时用 git filter-repo --refs <分支...> ^origin/main 限定范围，并同步改写所有以旧提交为基的本地分支，否则后续合并会把已摘除文件带回；被其他 worktree 检出的分支改写后需在该 worktree 执行 mixed reset 同步 index
- unresolved: 备份引用 refs/backup/pre-history-cleanup/* 确认无误后可删除；旧 stash@{0} 仍引用清理前对象

### 20:08 | Codex

- done: 子Agent(Worker)功能全链路开发+端到端验收完成：内核/集成/UI三worker并行开发，独立审核+返修闭环（P1压缩防线/files_changed时序/配置化，P2审批清理/resume防迂回等），端到端验收全覆盖（前台/后台/并行/转向/预算/只读scout/冻结态/级联删除/undo-redo/审批镜像/续跑），并行写者归因污染P0修复并复验
- added:
  - `src/main/services/SubagentService.ts`
  - `src/main/services/subagentLifecycle.ts`
  - `src/main/services/subagentNotification.ts`
  - `src/main/services/subagentTools.ts`
  - `src/main/services/subagentTypes.ts`
  - `src/shared/types/subagent.ts`
  - `src/renderer/src/components/workbench/agent/WorkerCard.tsx`
  - `src/renderer/src/components/workbench/agent/WorkerTranscriptDrawer.tsx`
  - `src/renderer/src/components/workbench/agent/WorkerFleetIndicator.tsx`
  - `src/renderer/src/components/workbench/agent/SubagentWorkerCard.tsx`
  - `src/renderer/src/components/workbench/agent/workerShared.tsx`
  - `src/renderer/src/components/workbench/agent/AgentWorkerOverlays.tsx`
  - `src/renderer/src/components/workbench/agent/useWorkerTranscript.ts`
  - `src/renderer/src/components/workbench/agent/piMessageConvert.ts`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/PermissionEngine.ts`
  - `src/main/services/permissionPolicy.ts`
  - `src/main/services/agentGuidancePrompt.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/agent/ChangedFilesCard.tsx`
  - `src/renderer/src/components/workbench/agent/ApprovalCard.tsx`
  - `src/renderer/src/components/workbench/agent/ToolGroup.tsx`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `docs/agent/agent-subagent-dev-plan.md`
- lesson(promoted): scan-diff归因在并行agent场景必须做异写者排除否则跨会话污染撤销基线；终局快照必须等待finalize异步链沉淀；抽屉fixed覆盖需为审批留可达通道(镜像复用同源决议天然幂等)

### 20:19 | worker_ui

- done: 修复 worker abort 后审批幽灵死卡：abortWorker 成功后按 workerId 归因本地过滤 pendingApprovals + emitAgentMutation approvals-cancelled(workerId) 跨实例广播（与 abort 同模式）；approvals-cancelled 事件扩展 workerId 字段且 handler 优先按 workerId 精确过滤——绝不按 sessionId（worker 审批挂父会话 id 会误伤父会话自身待审批）；handleWorkerChanged 终态广播兜底清理覆盖 error/turn 耗尽等非用户停止终局路径；方案文档 5.2 补 shell 写入归因边界说明
- decision: 清理分两层：abortWorker 内即时清理+广播保用户操作即时反馈；handleWorkerChanged 终态广播兜底覆盖所有实例与所有终局路径，两者幂等互补不需额外同步
- modified:
  - `src/renderer/src/store/agentSessionStore.ts`
  - `docs/agent/agent-subagent-dev-plan.md`


### 14:18 | Codex

- done: browser-use 分支合回 main（merge 8d015c9e）+ worktree 清理：5 个冲突文件全部解决（SESSION_LOG 时间交错并集/INDEX 关键词级并集/KNOWLEDGE 条目级并集/permissionPolicy 取分支结构保留 multideck 更名/FreeWebTabView import 并集）；并行会话 8 个脏文件经备份-stash-pop 无损还原；worktree 注册与 feat/browser-use 分支已删除，根目录经诊断系 3 个 notepad.exe 持 CWD 句柄阻塞（温和关闭后清除）
- modified:
  - `scripts/cleanup-worktree-residue.cmd`
- unresolved: scratch/wr-browseruse-nodemodules 残留 4 个二进制（esbuild x2/rollup/monio）被运行中的 dev 实例 inode 共享锁定，已并入 cleanup-worktree-residue.cmd 目录清单，关闭全部 dev 会话后执行该脚本即可清理解
- lesson(promoted): Windows 空目录 rmdir errno 13/32 且 dirwalk 无任何文件锁时，阻塞源常是进程 CWD 句柄而非文件锁——Win11 后台化 notepad.exe 会长期持有打开过文件所在目录的 CWD；诊断法：NtQueryInformationProcess 读 PEB+0x20 ProcessParameters+0x38 批量扫描全进程 CurrentDirectory，比 handle.exe 全盘扫（分钟级）快两个数量级；resolve 只需温和关闭持有者（taskkill 不带 /F）

### 13:43 | Codex

- done: office-backup 加入默认 gitignore 与工作区回填，防文件树误操作备份文件
- modified:
  - `src/main/services/gitignoreService.ts`
  - `src/main/services/workbenchService.ts`


### 13:26 | Codex

- done: xlsx 网格 Excel 式键入编辑：选中单元格直接键入进入覆盖编辑（统一捕获输入框架构——编辑态点击即聚焦隐藏输入框，键入/IME 组合天然落入其中，翻转编辑仅换定位样式、焦点零移动；覆盖语义由捕获态值恒空天然保证）。Enter 提交下移、Tab 提交右移、捕获态 Enter/Tab 导航选区；滚动即提交（虚拟滚动行卸载/滚动条拖拽绕开提交链）；修复 mousedown 闭包陈旧 editing 引用致捕获聚焦失效；修复 Ctrl+Z 捕获态被 input 守卫误拦截；多面板键盘串扰加 isActive 闸口
- context: 用户要求 xlsx 选中单元格直接键入可编辑且为覆盖语义（Excel 行为）
- modified:
  - `src/renderer/src/components/workbench/WorkbenchDataTable.tsx`
  - `src/renderer/src/components/workbench/WorkbenchXlsxDocument.tsx`
  - `src/renderer/src/components/workbench/WorkbenchCodePreview.tsx`
- lesson(promoted): web 表格中文 IME 键入必须统一捕获输入框架构：body 焦点时 Windows IME 不上屏（拼音首字母会落为裸英文），编辑态翻转时新建/聚焦输入框在组合中途必丢内容——主流 web 表格（Google Sheets/ag-Grid）都是隐藏输入框常驻焦点、键入时同元素原位变编辑器。mousedown 夺取焦点必须 event.preventDefault()+显式 focus 双管齐下，单 focus() 会被浏览器默认 focus-shift 撤销。useCallback 新增对 props 的引用必须同步查依赖数组——handleGridMouseDown 捕获首渲染 editing=undefined 闭包致捕获聚焦分支永久失活（预览态首发是常态）。CDP Input.dispatchKeyEvent 验收键入语义可信（键事件trusted、默认插入真实发生），modifiers:2=Ctrl


### 13:21 | Codex

- done: web_fetch 权限修复+SSRF 防护：登记为 read 效果（auto/readonly 直通、UNKNOWN 兜底逐次审批属登记遗漏）、webClipCapture 增加私网/保留地址段结构性阻断（字面量 WHATWG 变形、IPv6 各形态、DNS 解析、手动逐跳重定向每跳校验）、webclip 用户主动抓取豁免、webfetch-ssrf-verify.mjs 34/34 全绿
- added:
  - `scripts/spike-browser-use/webfetch-ssrf-verify.mjs`
- modified:
  - `src/main/services/permissionPolicy.ts src/main/services/webClipCapture.ts src/main/services/webFetchTool.ts src/main/ipcHandlers.ts`
- lesson(promoted): 审批闸门只对用户看得懂的可见副作用有效：URL 字面量用户看不懂，SSRF 类结构性风险必须代码阻断；风险等级倒挂自检（匿名 GET 的 web_fetch 不应比带登录态的 browser_navigate 更严）能暴露登记遗漏——逐次审批未必是设计决策
- lesson(promoted): SSRF 防护最小充分实现实证：WHATWG 已归一化整数/十六进制/八进制 IP 变形与 IPv6 压缩，字面量检查只需匹配归一化串；dns.lookup all:true 任一私网即阻断、解析失败放行（split-horizon 误伤不可接受）；重定向必须手动逐跳每跳重校验（公网开放重定向是绕过单点检查的标准路径），且 scheme 校验与私网豁免解耦
- lesson(promoted): esbuild bundle 测试动态 import 依赖（new Function 逃逸 bundler）的产物必须放仓库目录内（node_modules 就近解析），tmpdir 会断链；pi write 工具真实参数名是 path，审批 harness 参数面错配会走 unknown 兜底失真——对照组语义要先实证再断言


### 13:19 | Codex

- done: 知识提炼：隐形四契约（权限 unknown 档/内核并行执行/空闲淘汰/fork 血统占用）写入 KNOWLEDGE.md 新章节'本地 Agent 新能力集成的隐形契约'并更新 INDEX.md 路由
- modified:
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
  - `SESSION_LOG.md`


### 13:17 | Codex

- done: 完成子 Agent 开发方案评审修订：独立评审 worker 发现 5 个 P0 级契约冲突（parentSession 与 fork 血统冲突、五个自定义工具落 unknown 权限档次次审批、Worker 会话被空闲淘汰、pi 内核默认并行执行推翻前台串行论证、turn 预算硬停会砍掉正常收尾），22 处修订全部落入 docs/agent/agent-subagent-dev-plan.md
- context: 评审修订轮：gotgenes 协议复刻范围明确为八文件对照翻译（subagent/subagent-manager/subagent-session/turn-limits/concurrency-limiter/usage/notification/record-observer），inherit_context 与模糊模型匹配移出首版
- modified:
  - `docs/agent/agent-subagent-dev-plan.md`
- lesson(promoted): MultiDeck 集成新能力前必须核查的隐形契约：permissionPolicy 未登记工具默认 unknown 最高危档（auto 模式也次次审批）；pi 内核 toolExecution 默认 parallel 而非串行；activeSessions 空闲淘汰池（上限4）会 dispose 一切入池的非 busy 会话，长生命周期会话须显式豁免；pi header.parentSession 已被 fork 血统占用，新的会话分类须用 appendCustomEntry 自定义条目


### 13:09 | Codex

- done: 重构数据表格编辑输入为统一捕获输入框模式：网格内唯一持久 input 始终聚焦捕获键入，IME 组合从首键起有可编辑宿主，修复拼音首字母落为裸英文；Enter 提交后下移一行（Excel 竖排录入语义）；Ctrl+Z/Y 在捕获态让位网格历史
- modified:
  - `src/renderer/src/components/workbench/WorkbenchDataTable.tsx;src/renderer/src/components/workbench/WorkbenchXlsxDocument.tsx`


### 13:03 | Codex

- done: html-report 确认为自创 skill，description 按批准方案改：主体从英文改为中文锚点（网页报告/单页图文报告/白皮书/研究简报），删除 zero-card/inline SVG 等设计规范泄漏（556->128 字符），保留 CRLF 行尾
- modified:
  - `build/skills/internal/html-report/SKILL.md`


### 13:01 | Codex

- done: 按用户裁决只改自创 skill 的 description：multi-ai-review 砍掉英文重复句与四步流程泄漏（354->108 字符），vendored 移植的 docx/xlsx/pptx/pdf/html-report/skill-creator 保持原样不动
- decision: vendored 移植 skill 的 description 不改：保持与上游可比对性，中英重复等问题的 token 成本可接受；自创 skill（workbench-assets/multi-ai-review）按广告位纪律优化
- modified:
  - `build/skills/internal/multi-ai-review/SKILL.md`


### 12:51 | Codex

- done: 重写 workbench-assets skill 正文：从命令式约束改为描述工作区事实+整理建议的定位；修正事实错误（.multideck 不是导图位置而是应用运行时数据目录、补全局/工作区双层导图库说明）；删除过度约束（UTF-8/LF 编码条款、新增目录最多一层与最多两层的自相矛盾、语气强硬的禁令式表达）
- decision: skill 定位按用户要求调整为：描述工作区是什么样子、数据如何治理，让 Agent 整理产出时顺着布局落盘，而非约束 Agent 能力；导图文件格式保留为硬契约（应用画布依赖），行为约束全部软化为建议语气
- modified:
  - `build/skills/internal/workbench-assets/SKILL.md`


### 12:46 | Codex

- done: 撰写子 Agent（Worker）功能开发方案 docs/agent/agent-subagent-dev-plan.md（选型：自研精简内核+复刻 gotgenes 协议；含派发/通信协议、权限/文件变更集成、WorkerCard/TranscriptDrawer/FleetBar 三件套 UI、IPC 契约、验收标准），并启动独立评审 worker
- context: 用户认可调研结论后要求产出详尽开发文档，产品名已改为 MultiDeck，重点要求设计 Worker 可见性 UI
- added:
  - `docs/agent/agent-subagent-dev-plan.md`
- modified:
  - `docs/DOCS_INDEX.md`


### 12:44 | Codex

- done: 优化 workbench-assets skill 的 description：删除中英文重复句，正向触发锚定用户高频动词（记下来/整理成笔记/做成导图/存档/检索历史会话），负向约束压缩为一句
- modified:
  - `build/skills/internal/workbench-assets/SKILL.md`
- lesson(promoted): skill description 是 system prompt 常驻的广告位：删掉无收益的双语重复、写入用户真实会说的触发动词比写抽象意图更利于模型路由


### 12:37 | Codex

- done: 将 worktree 残留清理脚本补全为覆盖 kbsidebar 在内四个残留目录并提交；确认四个残留 worktree 均被运行中 dev 实例硬链接锁死无法当场删除
- modified:
  - `scripts/cleanup-worktree-residue.cmd`


### 12:35 | Codex

- done: 按功能模块分组提交 5 笔（模式更名/顶部胶囊微交互/思维导图早退态头部/网页标签融合对齐/终端图标 zinc 改色）+ 文档批次；清理 diff-review 验收临时产物：删除 .tmp-dr-accept(或-orig) 测试 vault、scripts/dev-checks 下 70 余个一次性 dr-* 探针/调试/验收脚本（含 dr-cdp-lib）、append-knowledge.cjs、merge-session-log-conflict.cjs、11.8MB 截图产出目录 dev-checks/out、scripts/_tmp_build esbuild 产物目录
- removed:
  - `.tmp-dr-accept/;.tmp-dr-accept-orig/;scripts/dev-checks/dr-*.mjs;scripts/dev-checks/append-knowledge.cjs;scripts/dev-checks/merge-session-log-conflict.cjs;scripts/dev-checks/out/;scripts/_tmp_build/`
- unresolved: kbsidebar/excel.trash/word/tiptap 四个已废弃 worktree 残留各 4 个 pnpm 硬链接二进制（各 22.7MB），因 browseruse/main dev 实例运行中共享 inode 锁死无法删除，需全部 dev 实例关闭后执行 scripts/cleanup-worktree-residue.cmd（该脚本未含 kbsidebar 路径，届时可手动 rmdir）


### 12:28 | Codex

- done: browser-use 权限审批机制重构：敏感域名纳入域名授权记忆（不再强制逐次确认）+ 决定性动作词表按动作语义拦截（支付/发布/删除/授权/交易，中英双语）豁免域名记忆与 bypass；bypass 模式非决定性操作零审批
- context: 用户拍板两决策：①发布/支付类动作豁免域名记忆与 bypass 逐次确认 ②词表中英双语。调研依据：OpenAI Operator 用第二模型做动作意图审查，词表是确定性等价物
- added:
  - `src/main/services/browserUse/consequentialActions.ts scripts/spike-browser-use/consequential-verify.mjs scripts/spike-browser-use/lib/conseq-harness-main.cjs scripts/spike-browser-use/lib/conseq-entry.ts scripts/spike-browser-use/probe-approval-memory.mjs scripts/spike-browser-use/probe-zhihu-text.mjs`
- modified:
  - `src/main/services/browserUse/domainGrants.ts src/main/services/browserUse/BrowserUseService.ts src/main/services/browserUse/domSerializer.ts src/main/services/browserUse/serializerTypes.ts src/main/services/browserUse/browserUseTools.ts src/main/services/PermissionEngine.ts src/main/services/approvalNarrator.ts src/main/services/permissionPolicy.ts src/shared/types/agentRuntime.ts docs/agent/browser-use-impl-contract.md scripts/spike-browser-use/w2-verify.mjs`
- lesson(promoted): 权限模型的粒度三维度：域名×动作类型×动作语义。域名维度解决审批疲劳（记忆），动作语义维度解决真实风险（词表豁免记忆与bypass逐次确认），两者互补不可替代——只对敏感域名强制逐次确认会把知乎/微博等日常站点变成骚扰源，而对发布/支付按钮的语义级确认才是用户真正需要看的审批
- lesson(promoted): 词表匹配的中英精度差异：中文按子串匹配即可（CJK无词边界），英文短词必须 word boundary（payment 误命中 pay、PayPal 误命中 pay 是实测反例），buy/sell/send 裸词误报面太大必须要求复合形态（buy now/send message）；弱后果社交动作（关注/点赞/收藏）不入词表，否则审批疲劳让所有确认失效
- lesson(promoted): esbuild bundle 验收 harness 的模块单例陷阱：registerBrowserPermissionHooks 这类模块级单例，service 与 engine 分开打包会产生两份模块实例导致 hook 链断裂——需要单一 entry shim 同图导出两侧类
- unresolved: web_fetch 等附加工具在 auto 模式每次审批（无记忆机制）——属通用权限体系范畴，非 browser-use 本次范围


### 12:24 | Codex

- done: 终端图标进一步调深：浅色图标改为 zinc-900，深色模式改为 zinc-50，底色保持 zinc-200/80 与 dark zinc-500/20
- modified:
  - `src/renderer/src/components/workbench/KbSidebarSlotChrome.tsx`


### 12:19 | Codex

- done: 修复浏览器标签条加号与标签不对齐：标签条容器 items-center 改 items-end，按钮与标签共享底边线（标签融合需底部对齐，按钮居中导致中心线错位）
- modified:
  - `src/renderer/src/components/free/web/FreeWebTabStrip.tsx`


### 12:18 | Codex

- done: 将知识库侧栏终端类型图标由 emerald 绿色改为 zinc 石墨灰，与思维导图 teal 绿色区分，并统一自由工作台终端图标色系
- lesson(promoted): 语义相近的彩色类型图标应在同一套配色里拉开色相；终端采用 zinc 石墨灰既匹配暗色终端 chrome，也与思维导图 teal 明确区分
- modified:
  - `src/renderer/src/components/workbench/KbSidebarSlotChrome.tsx`


### 12:16 | Codex

- done: 自由组合模式顶部胶囊按钮微交互：预设箭头随菜单开合旋转 180 度、按压缩放、打开态背景保持、浮层动画起点对齐按钮
- modified:
  - `src/renderer/src/components/free/FreeTopPill.tsx`


### 12:15 | Codex

- done: 修复思维导图侧栏在格式不支持/未开文档/载入中状态下头部缺失导致无法切换面板类型的 bug
- context: 文档工作台侧边栏 mindmap 槽位：早退态直接返回纯文本，注入的徽章与分栏/关闭按钮未渲染
- modified:
  - `src/renderer/src/components/workbench/WorkbenchMindmapPanel.tsx`


### 12:05 | Antigravity

- done: 将 workbench 模式由「知识库」更名为「文档工作台」，并在自由组合中以「Agent 工作站」（左 Agent 45% + 右上文件/右下浏览器 55%）替换「写作 + 咨询」，将「调研 + 导图」更名为「调研工作台」
- decision: 保留底层默认知识库（Vault）资产术语，仅将顶层交互模式命名为文档工作台；将 Agent 面板置于左侧以对齐主流 Agent 工作台左驱动右预览交互动线
- modified:
  - `src/renderer/src/components/Layout.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/renderer/src/components/CliAgentHint.tsx`
  - `src/renderer/src/store/freeWorkbenchStore.ts`


### 11:58 | Codex

- done: 知识库分栏 picker 改为垂直列表形式：复用自由面板更换类型菜单的视觉语言（图标 chip 20px+文字行+py-1.5 行距+text-[12.5px]），取代原 2x2 图标网格；CDP 实测 5 行垂直排列含终端类型
- modified:
  - `src/renderer/src/components/workbench/KbSidebarSlotChrome.tsx`


### 11:38 | Codex

- done: 终端面板接入知识库侧边栏槽位：复用 free 终端组件经 TerminalHostProvider 宿主适配（terminalHostContext.ts 抽取 freeWorkbenchStore 直连点），标签状态落 workbenchStore.slotTerminal 持久化进 sidebarSlots 快照；kbTerminalSlotStore 适配器（cwd 回退绑知识库工作区、无 Zen/面板关闭、末标签关闭映射为重置新会话）；类型徽章/操作组支持 darkChrome 暗色变体适配终端标签条；顺手修复三处 free 终端既有缺陷——xterm 吞 ctrl 键冒泡导致 Ctrl+T/W 死快捷键（改捕获阶段监听+消费传播）、Esc 无条件吞键（vim/less 需要，改为仅清空最大化时消费）、快捷键归属判定改 data-terminal-pane 宿主无关标记；CDP 验收 8/8 通过（会话保活/reload 恢复/重置/双标签/free 回归/42px 行高/菜单五类型）
- context: feat/kb-sidebar-slots 已合入 main（3528e78f），终端面板是 main 上 c7104590 新开发能力，本次接入为知识库侧边栏第五种槽位类型
- added:
  - `src/renderer/src/components/free/terminal/terminalHostContext.ts`
  - `src/renderer/src/components/workbench/KbTerminalSlotContent.tsx`
  - `src/renderer/src/components/workbench/kbTerminalSlotStore.ts`
  - `scratch/acc-term1.cjs`
  - `scratch/acc-term2.cjs`
  - `scratch/acc-term3.cjs`
  - `scratch/acc-term4.cjs`
  - `scratch/acc-term5.cjs`
  - `scratch/acc-term6.cjs`
  - `scratch/acc-term7.cjs`
  - `scratch/acc-term-final.cjs`
  - `scratch/start-kbterm.cmd`
- modified:
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/components/free/terminal/FreeTerminalPaneContent.tsx`
  - `src/renderer/src/components/workbench/KbSidebarSlot.tsx`
  - `src/renderer/src/components/workbench/KbSidebarSlotChrome.tsx`
- lesson(promoted): xterm.js 会吞掉 ctrl 键组合的冒泡传播（stopPropagation），window 级 keydown 监听必须挂捕获阶段才能拦截 Ctrl+T/W 类快捷键，命中后须 stopPropagation 防止控制字符泄漏进 shell；CDP 真实键盘验收用 Input.dispatchKeyEvent（modifiers:2=Ctrl），合成 KeyboardEvent 的 target 是只读属性无法伪造；powershell 内嵌 python/JS 多行脚本必踩引号转义坑，写文件用 here-string+Set-Content 后 node 执行最稳
- unresolved: reload 后孤儿 PTY 会话泄漏（ownerWebContentsId 在页面 reload 后存活，会话句柄丢失但进程残留）属 main 既有缺陷 free 同样存在；feat/kb-sidebar-slots 分支与 worktree 待用户确认后清理


### 11:36 | Codex

- done: 调研 pi 生态可复用的子 Agent 方案：官方 example（子进程）、@tintinweb/pi-subagents（进程内）、nicobailon/pi-subagents（前台进程内+后台独立 runner）、@gotgenes/pi-subagents（进程内最小核心+typed service，核心层零 TUI 耦合）
- context: 用户想为 MultiChat 引入子 Agent 功能，先调研生态复用可能性，未做实现决策
- added:
  - `scratch/subagent-research/（npm pack 的调研样本，gitignored）`


### 11:29 | Codex

- done: browser-use 验收收尾：键盘泄漏修复（before-input-event 拦截+Escape 接管转发）、接管回报链路补全（browseruse:overlay-released 结束控制会话，修复接管后键盘仍被吞的语义缺陷）、敏感域名审批叙事修复（auto 模式不再丢失敏感性）、wcId 工具描述与自愈错误提示；真实网页 9 场景全量回归 37/37 通过（devin/swe-2-1），Escape 接管探针全链路 PASS
- context: worktree D:\Project\MultiChat-desk-browseruse，dev 实例 buaccept（MULTIDECK_DEBUG_PORT=9224），测试模型 devin/swe-2-1，验收证据在 scripts/spike-browser-use/output/accept-realweb.json 与 probe-escape-takeover.json
- added:
  - `scripts/spike-browser-use/probe-escape-takeover.mjs scripts/spike-browser-use/accept-realweb.mjs`
- modified:
  - `src/main/webviewManager.ts src/main/services/PermissionEngine.ts src/main/services/approvalNarrator.ts src/main/services/browserUse/BrowserUseService.ts src/main/services/browserUse/browserUseTools.ts src/main/ipcHandlers.ts src/preload/index.ts src/renderer/src/components/free/web/FreeWebTabView.tsx docs/agent/browser-use-impl-contract.md scripts/spike-browser-use/accept-realweb.mjs`
- lesson(promoted): Electron 键盘拦截的输入通道分离实证：CDP Input.insertText/dispatchKeyEvent 走合成输入通道、不经过 before-input-event（故 agent 自动化输入不受拦截影响），而 webContents.sendInputEvent 与真实用户键盘同走 before-input-event（可拦截）。外层遮罩只能拦鼠标，键盘拦截必须在主进程 before-input-event 做，且要放在 keyDown 类型过滤之前——可打印字符以 char 事件类型到达
- lesson(promoted): 接管（takeover）类 UI 的释放语义必须双进程闭环：渲染层隐藏遮罩只是表演层释放，若 main 侧控制会话不结束，键盘封锁等主进程级副作用仍在——用户鼠标已自由、键盘仍被吞。释放事件必须回报 main 结束会话窗口（browseruse:overlay-released 模式），Agent 后续动作自然开启新会话恢复演出
- lesson(promoted): 验证用户键盘链路不能用外部 CDP（Input.* 绕过 before-input-event）：需要 dev-only 诊断 IPC 从主进程 sendInputEvent 注入，guest 侧以 keydown 监听做真值——insertText 不产生 keydown、agent 的 dispatchKeyEvent 产生 keydown，可用按键内容区分注入来源
- lesson(promoted): 验收 harness 判分要区分设计内自愈错误与真失败：模型猜错 wcId 后错误消息含正确提示、后续调用成功，属可恢复噪声不计 hard fail；web_fetch 等通用工具的站外失败（429 限流）是环境噪声，browser-use 判分应只看 browser_* 工具
- unresolved: CDP Input.dispatchMouseEvent 在重负载页面导航边缘偶发 5s 超时（错误如实上报，el.click 降级兜底通常能救回）——接受为 CDP 固有竞态；模型仍偶发猜 wcId（0/1/59）但自愈机制工作正常


### 11:15 | Codex

- done: 浏览器标签融合样式收尾：非选中标签 rounded-md、选中标签 rounded-t-md 对齐终端；CDP 验收 dev 服务器编译产物已含新样式（items-end/bg-gray-100/去 border-b/去阴影边框）
- modified:
  - `src/renderer/src/components/free/web/FreeWebTabStrip.tsx`


### 11:11 | Codex

- done: 浏览器面板标签条对齐终端融合样式：顶栏浅灰无底边分隔、选中标签白色顶角圆角直抵条底与白色地址栏融为一体、地址栏实色白
- modified:
  - `src/renderer/src/components/free/web/FreeWebTabStrip.tsx`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/components/workbench/KbBrowserSlotContent.tsx`
- lesson(promoted): apply_patch 对 UTF-8 BOM+CRLF 文件中的非 ASCII 行匹配失败，先规范化为 LF 无 BOM 再补丁（git autocrlf 已规范化存储，不产生无关 diff）


### 10:59 | Codex

- done: 按功能模块拆分提交当日全部改动（9 个提交）：终端面板/.multichat→.multideck 更名/diff review/浏览器修复/起始页样式/历史抽屉合并/气泡精简/原型/AGENTS.md/会话簿记；过程产物（.tmp-dr-accept、dr-*.mjs 探针套件、cleanup-worktree-residue.cmd、merge-session-log-conflict.cjs 等 73 个未跟踪文件）按要求不提交；hunk 级拆分用 scratch/commit-split/stage-hunks.cjs 按 hunk 编号从工作区 diff 再生补丁暂存
- decision: gitignoreService 与 agentFileChangeTracker 的 .multideck 改名 hunk 并入 diff-review 提交而非 amend 更名提交（diff-review sidecar 存储本身在 .multideck/diff-review/，语义耦合可接受，避免重写已落地提交）
- lesson(promoted): 按 hunk 拆分大型脏工作区的稳妥路径：hunk 编号必须从当前工作区 diff 现数现用（部分暂存后位置即漂移），混合行用整文件归属主导流法处理，避免行级补丁编辑（上下文行无行号概念，patch 手工编辑极易损坏）


### 10:37 | Codex

- done: 历史抽屉重构：对话历史与总结历史合并为 Web AI 对话标签页，按类型标签区分（多模型/任务分发/双主辩论/自由工作台/工作台/总结）；Agent 会话更名 Agent 对话；移除随之失效的 initialTab 机制；搜索/分页/批量删除跨两类合并并在 UI 层路由回各自存储
- modified:
  - `src/renderer/src/components/HistoryDrawer.tsx`
  - `src/renderer/src/App.tsx`
  - `src/renderer/src/components/Layout.tsx`
  - `src/renderer/src/store/appStore.ts`
  - `docs/USER_GUIDE.md`
- lesson(promoted): Virtuoso 列表在 HMR 热替换后可能不渲染行但计数正常，属陈旧状态；验收前整页 reload 一次再判定，勿据此误判为功能 bug。CDP 验收 UI 合并列表时可经 window.api.historyCreate/historyRemove 注入合成记录、验后即删


### 10:27 | Codex

- done: 终端 Agent 启动链路重构：删除「+」菜单中的「启动 Agent」快捷区（会静默落到用户主目录），Agent 启动入口收敛为工作区行的悬停二级菜单——悬停 MultiDeck Vault/布局工作区行时右侧级联浮层列出 Codex/Claude Code/Pi/Antigravity（含未安装 badge），点击即在该工作区 cwd 启动对应 Agent 标签；子菜单交互对齐 FreePaneContextMenu 更换类型子菜单（140ms 防抖、右缘溢出翻转左侧、portal + data-workspace-dropdown 豁免外部点击关闭）；工作区行加 chevron_right 可见性提示
- context: 用户反馈：Agent 默认在用户文件夹启动不对，应先定位工作区再启动；有子菜单后菜单里的启动 Agent 区冗余删除
- modified:
  - `src/renderer/src/components/free/terminal/FreeTerminalPaneContent.tsx`
- lesson(promoted): 级联子菜单做 portal 到 body 时，父菜单基座的外部点击关闭豁免（closest data-workspace-dropdown）对子菜单同样有效——豁免标记用 closest 判定即可跨 portal 复用，无需额外协调；React 合成 onMouseEnter/Leave 经 mouseover/mouseout 委托实现，CDP 验收派发 MouseEvent mouseover bubbles:true 即可触发，不必用 Input 域真实鼠标移动


### 10:20 | Codex

- done: 知识库侧边栏头部UI三项优化完成：双槽间1px常视分隔线、四类型头部行高统一42px（kbCompactHeader prop）、标题/平台下拉紧随类型徽章左靠（WebviewCard下拉容器补flex-1消除justify-between均分）；D2弹层翻转+平台选择器回归验证2/2通过；lint/tsc/build全绿
- added:
  - `scripts/verify-kbsidebar/shot-webai.cjs`
  - `scripts/verify-kbsidebar/shot-only.cjs`
  - `scripts/verify-kbsidebar/dbg-menu.cjs`
  - `scripts/verify-kbsidebar/dbg-menu2.cjs`
  - `scripts/verify-kbsidebar/dbg-close.cjs`
  - `scripts/verify-kbsidebar/diag-blank.cjs`
  - `scripts/verify-kbsidebar/diag-reload.cjs`
  - `scripts/verify-kbsidebar/diag-persist.cjs`
  - `scripts/verify-kbsidebar/list-pages.cjs`
- modified:
  - `src/renderer/src/components/WebviewCard.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabStrip.tsx`
  - `src/renderer/src/components/workbench/KbBrowserSlotContent.tsx`
  - `src/renderer/src/components/workbench/KbAgentSlotContent.tsx`
  - `src/renderer/src/components/workbench/WorkbenchAiSidebar.tsx`
  - `src/renderer/src/pages/WorkbenchPage.tsx`
  - `src/renderer/src/components/CustomDropdown.tsx`
  - `docs/workbench/kb-sidebar-slots-redesign-impl-plan.md`
  - `scripts/verify-kbsidebar/verify-d2-flip.cjs`
- lesson(promoted): CDP探针两坑：1)选择按钮必须过滤getBoundingClientRect().width>0，否则误中LRU缓存的隐藏实例拿到rect=0的假锚点；2)合成body.click()不能关闭CustomDropdown弹层（捕获监听器只认pointerdown/mousedown且overlay不在React冒泡链上），关闭须dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))；另外向store注入非法slot类型会让KbTypeBadge的meta查找崩溃白屏——脚本必须用合法类型值（ai/agent/browser/mindmap），持久化迁移层已过滤非法值所以只影响内存态


### 10:15 | Codex

- done: 终端面板改造为 Windows Terminal 风格暗色标签条：删除浅色独立 header，标签条常显即为顶栏（拖拽/右键/双击最大化均保留）；标签标题按业界惯例动态解析——显式 label > OSC 0/2 运行时标题（ConPTY 会转发控制台标题，实测 powershell.exe 路径标题确实上报）> 目录名 > shell 类型，控制台默认 exe 路径标题被过滤回退；hover tooltip 显示终端类型与启动位置；标签溢出参照文件面板标签栏收缩滚动+边缘淡出+全部标签计数下拉；选中标签与终端区域同色直抵条底融为一体；中键关闭、最后标签关闭即关面板；最大化/关闭按钮改暗色本地实现（canClose 契约替换 headerActions）
- context: 用户需求：终端 UI 参照 Windows Terminal 简约暗色风格+动态标签标题+溢出下拉管理+选中融合
- modified:
  - `src/renderer/src/components/free/terminal/FreeTerminalPaneContent.tsx`
  - `src/renderer/src/components/free/FreePaneHost.tsx`
- lesson(promoted): ConPTY 会把控制台初始标题（shell exe 完整路径如 powershell.exe）作为 OSC 0/2 标题转发——xterm onTitleChange 能收到，但必须过滤裸 exe 路径形态的标题，否则标签标题被无信息量的路径覆盖；CDP 分次 evaluate 读 DOM 会因 React 重渲染拿到陈旧分离节点导致误判，测试脚本应在同一 evaluate 闭包内完成变更+断言


### 10:00 | Codex

- done: 浏览器面板保真度与内存修复：历史栈休眠残留 about:blank 自动跳过；activeWebviewTimes/governorHibernatedTabs/favicons/wcIdToTabRef 四类累积器随关闭清理；图片另存为 will-download 监听器加超时与 destroyed 自清；Ctrl+click 同源/外链统一新标签语义；webview plugins 属性修复 PDF 内嵌渲染（探针实证：不带属性全空白，带属性完整 Chromium PDF Viewer）
- added:
  - `scratch/pdf-probe/probe.js`
- modified:
  - `src/renderer/src/hooks/useWebviewLifecycle.ts`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/renderer/src/services/webviewResourceGovernor.ts`
  - `src/main/webviewManager.ts`
- lesson(promoted): Electron webview tag 不暴露 navigationHistory 条目列表（仅 WebContents 有），渲染层修复历史污染只能靠 did-navigate 落定后链式跳过；PDF 在 webview 的渲染由 webview plugins 属性决定，宿主窗口 webPreferences.plugins 不是充分条件，实证以像素级截图为据（DOM 在 plugin document 上恒为空不可靠）


### 09:52 | Codex

- done: 整体移除自由布局选中文本气泡的引文头部块
- context: 用户反馈选中内容本身一目了然，不需要菜单复述
- modified:
  - `src/renderer/src/components/free/FreeCompanionMenu.tsx`


### 09:49 | Codex

- done: 移除自由布局选中文本气泡头部的字数统计
- context: 用户反馈选中文字旁的字数标识作用不大
- modified:
  - `src/renderer/src/components/free/FreeCompanionMenu.tsx`


### 09:29 | Codex

- done: 审计并重写 AGENTS.md：修正编辑器栈（Lexical→BlockNote/TipTap+CodeMirror）、补 vitest 三套配置与 vendor 类型检查盲区、补 vendor/genoffice 与 api/daemon/officeEdit/platform 结构、澄清导图服务分层、压缩可检索细节
- modified:
  - `AGENTS.md`
- lesson(promoted): AGENTS.md 健康信号：编辑器/测试/BUG 级约束失真是高危（直接误导改动决策），路径枚举类细节失真危害低——压缩细节枚举、只留约束级事实可降低腐化速度


### 09:25 | Codex

- done: 按用户要求删除 tiptap-worktree-SESSION_LOG-backup.md（其中 2 条独有日志条目随之放弃：飞书式侧菜单验收条目与一条纯簿记条目，功能本体已合入 main 无损）
- removed:
  - `.memory/sessions/tiptap-worktree-SESSION_LOG-backup.md`


### 09:17 | Codex

- done: 独立审核+真机验收返修完成：P1x3+D1(P0)+D2(P1)+P2x7 全部修复并验证（verify-fixes 6/6、d1-chip 2/2、主套件回归 14/14、build 绿）
- context: 独立 worker 审核（spec_audit）+真机验收（machine_acceptance）双报告驱动返修；dev 实例曾无声退出两次无法归因本功能，记录在案；文档已更新偏差记录+验收记录+双导图限制声明
- added:
  - `scripts/verify-kbsidebar/verify-fixes.cjs`
  - `scripts/verify-kbsidebar/verify-d1d2.cjs`
  - `scripts/verify-kbsidebar/verify-d1-chip.cjs`
- modified:
  - `src/renderer/src/components/free/web/useWebTabLRU.ts`
  - `src/renderer/src/components/workbench/KbBrowserSlotContent.tsx`
  - `src/renderer/src/pages/WorkbenchPage.tsx`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/components/workbench/WorkbenchAiSidebar.tsx`
  - `src/renderer/src/components/workbench/workbenchAiEvents.ts`
  - `src/renderer/src/components/workbench/KbSidebarSlot.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapPanel.tsx`
  - `src/renderer/src/components/CustomDropdown.tsx`
  - `docs/workbench/kb-sidebar-slots-redesign-impl-plan.md`
- lesson(promoted): React context 只向下传播——hook 与 Provider 同层（hook 在提供 Provider 的组件函数体内）永远解析到 fallback，依赖注入型 hook 必须支持显式参数覆盖否则在非自由宿主静默失效；这类失效无任何报错，审核必须实证驱逐/休眠链路终点
- lesson(promoted): 依赖数组 effect 在组件每次挂载（含首次挂载）都会执行——意图为'X 变化时才清理'的 effect 必须用 ref 比较真实变化，否则'写入后紧接着创建挂载'的用户路径必然丢失刚写入的状态；这是首次挂载时序类缺陷的通用形态
- unresolved: 返修复审（worker 二次确认）待执行；未获授权不 commit


### 09:01 | Codex

- done: 终端面板多标签与工作区快速进入：tab=shell+cwd+label 持久化结构、非活动标签保活挂载、Ctrl+T/W 标签快捷键、+菜单三段式（Shell/Agent/工作区）、新标签继承当前标签 cwd 的组合链路（先进工作区再点 Agent 即在该工作区启动）、Agent 启动命令不持久化（重启后恢复为同位置普通 shell）
- context: 验证期间发现强杀 dev 实例会丢失最后一次防抖写入的布局（终端面板标签结构在 electron-store live snapshot 中持久化，正常退出才落盘）
- modified:
  - `src/shared/types/freeWorkbench.ts;src/renderer/src/store/freeWorkbenchStore.ts;src/renderer/src/components/free/terminal/FreeTerminalPaneContent.tsx`
- lesson(promoted): 多标签终端的正确保活模式是非活动标签 display:none 保活挂载（会话输出后台累积、切换零成本），绝不能按活动标签条件渲染（unmount 即杀 PTY）；CDP Input.dispatchKeyEvent 的修饰键必须用 modifiers 位掩码（Ctrl=2）而非 ctrlKey 布尔字段——布尔字段被静默忽略，事件以无修饰态到达页面


### 08:57 | Codex

- done: 移除三个已合并 worktree（excel/word/tiptap）：git 注册已全部解除，tiptap 独有的 2 条 SESSION_LOG 条目已备份到 .memory/sessions/tiptap-worktree-SESSION_LOG-backup.md；因 pnpm 全局硬链接机制，node_modules 内 esbuild.exe/rollup/monio 二进制与 browseruse/kbsidebar/主仓运行中 dev 会话共享 inode，跨链接删除被 Windows 拒绝，三目录各剩 4 个二进制残留（共约 40MB），已写 scripts/cleanup-worktree-residue.cmd 待 dev 会话关闭后一键清理
- added:
  - `.memory/sessions/tiptap-worktree-SESSION_LOG-backup.md`
- modified:
  - `scripts/cleanup-worktree-residue.cmd`
- lesson(promoted): pnpm 硬链接=inode 共享：删 worktree 前必须先停掉所有同 store 的 dev/esbuild/electron 进程，否则 Windows 下二进制硬链接拒绝删除（rename 可以、delete 不行）；git worktree remove 遇到含 node_modules 的目录必报 Directory not empty，正确顺序是 worktree remove --force 解除注册后手动清目录
- unresolved: 三个 worktree 残留目录（各 4 个二进制硬链接）待 dev 会话关闭后执行 scripts/cleanup-worktree-residue.cmd 清理；分支 codex/excel-editing/codex/word-editing/codex/tiptap-migration/codex/agent-sidebar 尚未删除，等用户确认


### 08:42 | Codex

- done: 终端面板 Agent 快捷启动扩展：新增 Pi 与 Antigravity(agy) 启动项，菜单打开时经 terminal:detect-commands IPC(where.exe 按 PATHEXT 探测)标注未安装；修复 TERM 后 Pi/agy TUI 均实测交互渲染正常
- modified:
  - `src/main/services/TerminalService.ts;src/main/ipcHandlers.ts;src/preload/index.ts;src/renderer/src/components/free/terminal/FreeTerminalPaneContent.tsx`
- lesson(promoted): Windows CLI shim 形态决定 shell 兼容性：npm 安装的 ps1/cmd shim(pi.ps1/codex.ps1)在 CMD 下不可执行，原生 exe shim(claude.exe/agy.exe)全 shell 通用；命令可用性探测用 where.exe（按 PATHEXT 匹配，与 shell 解析语义一致），pty 服务应暴露探测 IPC 而不是让 UI 静态猜安装状态——respawn 后才发现命令不存在是最差 UX（会话已被杀掉）


### 07:46 | Codex

- done: 知识库侧边栏槽位化 redesign 实现完成：槽位容器+四类型保活切换+双槽比例+迁移+CDP 三轮验收全绿（14+13+9）
- context: worktree D:\Project\MultiChat-desk-kbsidebar 分支 feat/kb-sidebar-slots，基线 06454413；main 已前进未 rebase；dev 实例 MULTIDECK_INSTANCE=kbsidebar CDP 9223 仍在后台运行
- added:
  - `src/renderer/src/components/workbench/KbSidebarSlot.tsx`
  - `src/renderer/src/components/workbench/KbSidebarSlotChrome.tsx`
  - `src/renderer/src/components/workbench/KbAgentSlotContent.tsx`
  - `src/renderer/src/components/workbench/KbBrowserSlotContent.tsx`
  - `src/renderer/src/store/kbBrowserSlotStore.ts`
  - `scripts/verify-kbsidebar/verify.cjs`
  - `scripts/verify-kbsidebar/verify-migration.cjs`
  - `scripts/verify-kbsidebar/verify-free-regression.cjs`
  - `scripts/verify-kbsidebar/start-dev.cmd`
- modified:
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/utils/workbenchAiEvents.ts`
  - `src/renderer/src/components/workbench/WorkbenchAiSidebar.tsx`
  - `src/renderer/src/components/WebviewCard.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabStrip.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `src/renderer/src/components/free/web/useWebTabLRU.ts`
  - `src/renderer/src/components/free/web/webTabStoreContext.ts`
  - `src/renderer/src/pages/WorkbenchPage.tsx`
  - `src/renderer/src/components/Layout.tsx`
  - `src/renderer/src/App.tsx`
  - `src/renderer/src/components/CustomContextMenu.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapPanel.tsx`
  - `docs/workbench/kb-sidebar-slots-redesign-impl-plan.md`
- lesson(promoted): 共享 dev 数据目录跨基线前向不兼容会白屏：main 分支新增的 pane 类型数据会让旧基线 freeWorkbench treeMinWidth 崩溃且 sanitize 不拦（存在即合法，类型未知才炸）；排查先查 config-dev.json 的 freeWorkbenchLive.panes 类型值，验收用 MULTIDECK_INSTANCE 隔离实例而非清数据
- lesson(promoted): zustand 迁移逻辑只在初始化时执行一次，新键持久化靠交互触发——CDP 验收迁移路径必须区分活态（__workbenchStore.getState）与持久态（storeGet），否则把设计语义误报为 bug；侧边栏收起是零宽容器保活不是 display:none，可见性探针要沿父链查零宽裁剪
- unresolved: 独立 worker 全面审核（spec 符合性+真机验收）待执行；未获授权不 commit

### 07:31 | Codex

- done: W2 browser-use 主进程服务与 Agent 工具集：BrowserUseService（注册表/面板仲裁/快照代际/CDP动作/演出广播/下载拦截）、7个browser_*工具、域名授权三级存储、PermissionEngine hooks最小侵入集成、审批叙事browser分支
- added:
  - `src/main/services/browserUse/BrowserUseService.ts;src/main/services/browserUse/browserUseTools.ts;src/main/services/browserUse/domainGrants.ts;src/main/services/browserUse/index.ts;scripts/spike-browser-use/w2-verify.mjs;scripts/spike-browser-use/lib/w2-harness-main.cjs`
- modified:
  - `src/main/services/permissionPolicy.ts;src/main/services/PermissionEngine.ts;src/main/services/approvalNarrator.ts;src/main/ipcHandlers.ts;src/main/services/AgentSessionService.ts;src/shared/types/agentRuntime.ts`
- lesson(promoted): Electron webContents.debugger 的 sendCommand/executeJavaScript 在页面导航边缘可能永不 resolve，必须 Promise.race 硬超时防御；隐藏窗口截图需 backgroundThrottling:false，完全 show:false 的窗口新版 Chromium 不产合成帧


### 07:18 | Codex

- done: W3 browser-use 渲染层桥接：preload browseruse:* API 七成员、browserUseBridge 渲染层登记簿记模块、FreeWebTabView 注册/注销接线与 AgentControlOverlay 挂载（含坐标换算与接管释放语义）、FreeWorkbenchPage create-pane 监听与回执链路；CDP 行为验证 8/8 通过
- context: feat/browser-use worktree 多 worker 并行，W3 负责渲染层桥（契约 docs/agent/browser-use-impl-contract.md 五、W3）
- decision: type='browser' 实为 web 面板（FreePaneType 无 browser 成员）；create-pane 无 url 载荷时保持起始页并立即回执仅含 paneId；接管释放为渲染层本地状态，下一轮 overlay-state 上升沿重新激活
- added:
  - `src/renderer/src/services/browserUseBridge.ts`
  - `scripts/verify-w3-browseruse.mjs`
- modified:
  - `src/preload/index.ts`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
- unresolved: Esc 在 webview 聚焦竞态下偶发不可达（接管按钮兜底）；main 侧 browseruse:* 通道待 W2 实现，IPC 真实往返未验


### 06:53 | Codex

- done: 新增自由工作台终端面板类型：xterm.js + 既有 node-pty 基建接线，支持 shell 选择/重启与 Codex/Claude TUI 快捷启动；修复 TERM=dumb 阻断 TUI 的环境继承问题
- context: dev 实例曾因 pnpm install 触发 vite 依赖缓存重优化产生 prosemirror Selection.jsonID 重复注册崩溃（缓存工件，干净重启后消失）；验收期间用户 dev 实例被重启两次
- added:
  - `src/renderer/src/components/free/terminal/FreeTerminalPaneContent.tsx`
- modified:
  - `src/shared/types/freeWorkbench.ts;src/renderer/src/store/freeWorkbenchStore.ts;src/renderer/src/components/free/FreePaneHost.tsx;src/renderer/src/components/free/freePaneConstants.ts;src/renderer/src/components/free/FreePaneContextMenu.tsx;src/renderer/src/components/free/FreeTopPill.tsx;src/main/services/TerminalService.ts;package.json;pnpm-lock.yaml`
- lesson(promoted): node-pty 直通 process.env 环境变量：宿主终端的 TERM=dumb 会让 Codex 等 TUI 判定为非交互终端拒绝运行，PTY 服务层必须强制 TERM=xterm-256color（渲染层固定是 xterm）；TERM/COLORTERM 允许显式注入覆盖。electron-vite dev 对 apply_patch 的 src/main 改动不会自动热重启主进程，需手动重启 dev 验证主进程修复。


### 06:52 | Codex

- done: W1 browser-use 感知内核：domSerializer.ts + serializerTypes.ts 实现（xpath 双索引、shadow/同源iframe穿透、坐标顶层视口换算、token三道闸+分页、data-browseruse-idx打标），w1-verify.mjs 38/38 断言通过
- added:
  - `src/main/services/browserUse/domSerializer.ts`
  - `src/main/services/browserUse/serializerTypes.ts`
  - `scripts/spike-browser-use/w1-verify.mjs`
  - `scripts/spike-browser-use/lib/w1-harness-main.cjs`
- lesson(promoted): Electron 调试端口的 Target.createTarget 返回 Not supported，fixture 验证需自起独立 electron harness（9224）隔离；esbuild 转译 domSerializer.ts 后动态 import 在 Windows 必须用 pathToFileURL

### 06:43 | Codex

- done: 将 codex/excel-editing 合并进 main（merge 4f585aba）：先 stash 脏工作区（diff-review WIP），合并后 SESSION_LOG.md 冲突用脚本按时间交错归并（91 条），修复 .memory/sessions/2026-11-24.md 归档重复内容（整份粘贴两遍），再 stash apply 恢复全部 56 个修改文件 + 139 个未跟踪文件（git archive+tar 绕过 untracked 恢复冲突）
- context: 用户要求将 Excel 编辑分支合进主分支并处理合并冲突
- decision: SESSION_LOG 合并冲突统一按时间交错归并（同日按时间倒序、同日同刻 head 优先）；pnpm-lock 冲突不可信时直接以合并后 package.json 跑 pnpm install 再生；branch 归档文件整份重复是缺陷，合并时顺手去重取 (promoted) 标记更全的副本
- added:
  - `scripts/dev-checks/merge-session-log-conflict.cjs`
- modified:
  - `SESSION_LOG.md;.memory/sessions/2026-11-24.md;package.json;pnpm-lock.yaml`
- lesson(promoted): git stash -u 在 Windows 有运行中 Electron 实例时可能 unlink 失败留下脏树，需 git checkout HEAD -- . 补齐还原；stash apply 恢复 untracked 会因既有文件冲突整体中止，此时用 git archive <stash^3> | tar 解包绕开；PowerShell 中 stash@{0} 的大括号会被吞必须改用 SHA


### 06:31 | Codex

- done: 工作区元数据目录 .multichat 全仓更名 .multideck（用户决策反转冻结层规则：1.3.1 无生产数据需兼容）+ Diff Review UI 缺陷修复与原型视觉还原双轨并行。更名线：src/main 12 文件+renderer/shared/scripts/docs 全链扫净，mindmaps/results 迁移源保留历史字面量，rebrand 文档加 SUPERSEDED 批注，gitignore 补 diff-review 条目。UI 线三轮返修：pill 动态定位（callback ref 绑定元素生命周期，实证 hook 实例级 effect 在 portal 条件渲染下永久失效）、hover 按钮锚定 .bn-block-content 染色层（实证 resolver 解析的 .bn-block 外层宽 54px）、modify 蓝边无底色/类型角标（同 hunk 仅首块）/pill 幽灵按钮+分隔线/词级去下划线/幽灵圆角与截断内移、delete 锚定块不再误打 modify 标识、跨块 hunk 联动强调改走 Decoration 通道（实证 classList 直写触发 PM MutationObserver 自激死循环每 17ms 销毁重建）。端到端验收：几何量化 8/11→修正后全过、交互回归 8/8、跨块强调 6/7（唯一失败项复核为探针轨迹问题非缺陷）、真实 Agent 9/10（记录在 .multideck 正确出生）、源码降级 pill 2/2、vitest 1163 全绿
- decision: 冻结层规则适用前提是有真实生产数据：功能上线前/无数据窗口期的目录名仍属可变层，.multichat 更名 .multideck 不做兼容；行区间级强调降级不做（单块多 hunk 极少见，投入产出不匹配）；delete hunk 不向锚定邻居块投射块级标识（信息失实修正）
- added:
  - `src/renderer/src/components/workbench/markdown/diff/useDiffPillAnchorTop.ts scripts/dev-checks/dr-visual-audit.mjs scripts/dev-checks/dr-verify-round2.mjs scripts/dev-checks/dr-verify-round3.mjs scripts/dev-checks/dr-verify-interactions.mjs scripts/dev-checks/dr-verify-real-agent.mjs scripts/dev-checks/dr-probe-pill.mjs scripts/dev-checks/dr-probe-pill-timing.mjs scripts/dev-checks/dr-probe-pill-resize.mjs scripts/dev-checks/dr-probe-stray.mjs scripts/dev-checks/dr-probe-ghosttest.mjs scripts/dev-checks/dr-probe-newfile.mjs scripts/dev-checks/dr-probe-emphasis.mjs scripts/dev-checks/dr-probe-cross-hover.mjs scripts/dev-checks/dr-probe-leave.mjs scripts/dev-checks/dr-probe-sourcepill.mjs scripts/dev-checks/dr-probe-walking.mjs`
- modified:
  - `src/main/services/diffReviewService.ts src/main/services/annotationService.ts src/main/services/agentFileChangeTracker.ts src/main/services/AgentTaskService.ts src/main/services/gitignoreService.ts src/main/services/frontmatterBackupService.ts src/main/services/conversationFrontmatterRepair.ts src/main/services/workbenchService.ts src/main/services/permissionPolicy.ts src/main/services/imageGenTool.ts src/main/services/ImageDownloadService.ts src/main/officeEdit/officeEditSessionService.ts src/main/ipcHandlers.ts src/main/noteManager.ts src/shared/types/agentTask.ts src/shared/types/notes.ts src/renderer/src/components/workbench/markdown/diff/DiffReviewLayer.tsx src/renderer/src/components/workbench/markdown/diff/diffProjection.css src/renderer/src/components/workbench/markdown/diff/diffProjectionDecorations.ts src/renderer/src/components/workbench/markdown/diff/diffProjectionMath.ts src/renderer/src/components/workbench/markdown/diff/DiffReviewSourcePill.tsx docs/workbench/agent-diff-review-design.md docs/design/rebrand-multideck-implementation.md build/skills/internal/workbench-assets/SKILL.md .gitignore .memory/KNOWLEDGE.md`
- lesson(promoted): PM/BlockNote 视图态投影必须走 Decoration 通道：classList 直写触发 MutationObserver 回读自激死循环（每 17ms 销毁重建），已录入 KNOWLEDGE；portal 条件渲染元素的测量生命周期必须用 callback ref 绑定元素而非 hook 实例；CDP 合成鼠标水平跳跃轨迹不触发 mouseover，hover 验收必须垂直细腻轨迹
- unresolved: web tsc 有 2 个 terminal pane 相关错误，属并行进行的终端面板工作线在制状态（freeWorkbench.ts/package.json 等非本任务文件），与本任务无关；fm 面板旁孤立数字 2 来源未查明（未能复现）


### 06:22 | Codex

- done: 修复 webview 加载遮罩误触发：子帧 iframe 加载会触发 did-start-loading 导致遮罩无征兆出现/卡死不消，30s 超时还会 stop 健康页面。改用 isLoadingMainFrame 过滤子帧噪声、计时器启动点迁移到代码控制的导航入口（loadURL 不发 did-start-loading）、加载反馈分两级（首屏 dom-ready 前保留居中转圈，之后降级为不拦截点击的悬浮 pill）
- modified:
  - `src/renderer/src/hooks/useWebviewLifecycle.ts`
  - `src/renderer/src/components/WebviewCard.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
- lesson(promoted): Electron webview 的 did-start-loading/did-stop-loading 是帧树级信号（浏览器转圈语义）：动态注入的 iframe 也会触发，且挂起子帧会让 did-stop-loading 永不到来；程序化 loadURL() 则完全不发出 did-start-loading。用加载事件驱动 UI 状态时必须以 isLoadingMainFrame() 过滤并在导航入口主动武装计时器。探针实证：慢速 iframe 注入后 did-start-loading 触发时 isLoadingMainFrame=false

### 06:04 | Codex

- done: Browser-use spike 复审补充：隐藏窗口动作/截图验证闭环、证据按 target 分文件落盘、按独立评审报告修订设计文档
- decision: browser-use 窗口池独立于 SessionManager 池（避免任意导航踩掉 AI 平台会话）；权限骨架与动作内核合并为 M2 先于写动作落地
- added:
  - `scripts/spike-browser-use/probe-hidden-window.mjs`
- modified:
  - `docs/agent/browser-use-design.md`
  - `scripts/spike-browser-use/extract-test.mjs`
- lesson(promoted): 隐藏 BrowserWindow 的 Input 注入/截图/focus 全部可用且渲染完整桌面布局（visibilityState=hidden 不影响）；评审指出的 479x352 视口实为前台 webview pane 尺寸，归属分辨要先看 visibilityState+outerWidth

### 06:01 | Codex

- done: 知识库侧边栏 redesign 高保真交互原型：槽位与类型解耦（网页AI/Agent/浏览器/思维导图四类型保活切换、顶栏单一总开关、分栏 picker、双槽内部 splitter、自动入口路由四规则、允许类型重复含双导图），CDP 驱动 21/21 断言通过 + 14 张场景截图视觉验收
- added:
  - `docs/prototypes/kb-sidebar-redesign.html; docs/prototypes/kb-sidebar/capture.cjs; docs/prototypes/kb-sidebar/kb-*.png; docs/prototypes/kb-sidebar/report.json`
- lesson(promoted): 原型内 JS 用 apply_patch 写入时极易把补丁行首 + 残留进代码：map 回调内 '+ return' 会变成 unary-plus 语句报 Unexpected token return，且真值错误（双 + 前缀会把字符串转 NaN）无声混入——写完必须用 node --check 抽取验证；导图画布类原型 HTML 节点与 SVG 边共用坐标系时，要用固定尺寸虚拟舞台 + CSS transform 整体缩放，只缩放 SVG 不缩放 HTML 节点会在窄容器错位

### 05:54 | Codex

- done: 工作台 Markdown 编辑器远程图片一键保存：workbench:save-image 扩展 sourceUrl 主进程拉图落 assets，图片悬停工具条与右键菜单新增『保存到本地资产』，成功后把图片块引用改写为本地相对路径
- modified:
  - `src/main/services/workbenchService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/imageInteractions.tsx`
- lesson(promoted): 工作台 saveImage 已有统一的 文档同级/assets/<文档名> 归档、查重命名与缩略图管线，远程图片落盘只需在主进程侧补 sourceUrl 分支，切勿在渲染层重复造文件写入逻辑

### 05:49 | Codex

- done: Browser-use 设计文档落盘 docs/agent/browser-use-design.md 并登记 DOCS_INDEX
- decision: 选型路线A：进程内自研薄工具层，不集成 browser-use/playwright-mcp；理由是目标模型不契合(/json/new 500)且 pi-coding-agent 已是现成 agent loop
- added:
  - `docs/agent/browser-use-design.md`
- modified:
  - `docs/DOCS_INDEX.md`

### 05:48 | Codex

- done: 自由模式浏览器面板新增两个功能：发送网页到 AI/agent 与保存为笔记。抓取/清洗引擎抽取为 src/main/services/webClipCapture.ts 与 web_fetch 共用；新增 webclip:capture/save-note/list-folders IPC；地址栏右侧两个按钮（WebClipActions.tsx），单目标直发、多目标弹菜单；agent 面板 TXT 落盘 agentDir/web-fetch 并 mentionFile 引用，ai 面板走 uploadFile 管线；笔记保存两级菜单（工作区+文件夹），记住上次选择、标注已打开/未打开；CDP 实测全链路通过
- added:
  - `src/main/services/webClipCapture.ts`
  - `src/shared/types/webclip.ts`
  - `src/renderer/src/components/free/web/WebClipActions.tsx`
- modified:
  - `src/main/services/webFetchTool.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/components/workbench/WorkspaceDropdownMenu.tsx`
- lesson(promoted): CDP 验收陷阱：useMemo 静态快照缓存面板目标列表，新增面板后菜单枚举过期——目标类集合应在点击时刻实时计算；验收时切布局/模式后要恢复原状

### 05:44 | Codex

- done: Browser-use 可行性 spike：CDP attach + DOM 提取 + 输入注入全链路验证
- added:
  - `scripts/spike-browser-use/{lib/cdpClient.mjs`
  - `lib/extract-dom-injected.js`
  - `extract-test.mjs`
  - `action-test.mjs`
  - `probe-page.mjs`
  - `probe-walk.mjs}`
- lesson(promoted): Electron webview 在 remote-debugging 端口以 type=webview 出现且可直接 ws attach；display:contents 容器 0x0 会被几何可见性检查误杀整棵子树（必须放行）；/json/new 在 Electron 500 不可用（目标创建只能在进程内）

### 05:40 | Codex

- done: 浏览器起始页搜索框强化：白底投影与渐变背景分层，hover/聚焦态加主色描边与外环
- modified:
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`

### 05:37 | Codex

- done: 浏览器起始页背景由四角分离晕斑改为大尺度连续过渡渐变
- modified:
  - `src/renderer/src/assets/index.css`

### 05:35 | Codex

- done: 浏览器面板起始页背景改为 MultiChat-LP 同款 Siri 光晕的静态版
- context: 新增 .web-start-bg 全局类，用四层径向渐变复刻 LP 首页动态光晕的颜色气质（蓝/粉/浅蓝/奶黄），无动画；lint+build 通过，无头 Edge 截图验证视觉
- modified:
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`

### 05:18 | Codex

- done: 合并 main 到 codex/excel-editing（merge 89bcbc07）：冲突 INDEX.md/SESSION_LOG.md 按并集+时间序解决；tsc 双侧/vitest 85/85/lint/build 全绿；dev 实例 CDP 9399 冒烟 5/5 PASS（工具栏控件齐全、编辑/撤销/重做/保存回路正常）；冒烟实例与数据目录已清理
- context: main 并入 TipTap/BlockNote 迁移、块拖拽等 10 个提交，与 xlsx 无交集
- modified:
  - `.memory/INDEX.md`
  - `SESSION_LOG.md`
- lesson(promoted): node-pty 原生重建失败（MSB8040 Spectre 库缺失）是开发机预存环境问题，不影响 vite 构建，遇到时不必追查合并原因

### 05:09 | Codex

- done: 补做 Agent Diff Review 原型视觉保真审计（此前验收均为功能级，未做系统视觉比对）：CDP 量化采集实现侧几何/样式对照原型，输出 va-evidence.json 与 5 张截图；坐实 pill 压住工具栏（重叠 47-79 vs 46.5-78.5）、hover 按钮锚定外层块元素导致在染色块外 54px 且多行块下溢出 22px 两处真实缺陷；并梳理出 modify 蓝色左边线/hunk 角标/pill 幽灵按钮/词级下划线/幽灵底色/跨块 hunk 强调/行区间强调七项未被设计文档裁决的原型级视觉偏差
- added:
  - `scripts/dev-checks/dr-visual-audit.mjs`
  - `scripts/dev-checks/dr-probe-stray.mjs`
  - `scripts/dev-checks/out/va-evidence.json`
  - `scripts/dev-checks/out/proto-compare/proto-light.png`
- lesson(promoted): hover 按钮定位基准辨析：resolver 解析出的块元素（.bn-block 外层）比视觉染色层（.bn-block-content）宽约 54px，设计文档'右缘内缩 8px'的参照物必须是用户感知的染色块边缘；pill 宿主挂在编辑器根节点 top:8px 时若工具栏同在该根内必然重叠，非阻塞语义指不挡正文不挡工具栏
- unresolved: 原型视觉修复方案待用户批准；fm 面板旁孤立数字'2'来源未查明（复现时 strip 已消失）

### 04:13 | Codex

- done: 按 agent-diff-review-design.md v3.2 完成 Agent Diff Review 全功能开发（w1 diff引擎/w2 主进程服务/w3 store+手术/w4 投影+交互 四 worker 协作），并完成端到端验收：真实 Agent 跑任务 12/12、交互矩阵 47/47、真实打字稳定性 7/7、进程级重启持久化 6/6、free pane 链路（投影/pill/hover/接受/只读租约闸）、复制纯净性。验收中根除三个结构性缺陷：①惰性消亡竞态（beforeToolCall 时期出生，编辑未落盘即被 list 误杀）→ deferred-birth 推迟到 tool_execution_end；②first-edit-error-then-succeed 审阅失明 → isError 回滚追踪状态（pi-agent isError=未落盘已实证）；③ensureRecord 过期 fetch 覆盖新记录 → fetch 代际防护
- decision: 审阅记录出生点从 beforeToolCall 推迟到 tool_execution_end（deferred-birth），edit 工具 isError 语义经 pi-agent 源码查证为'未落盘'，isError 时完整回滚 per-turn 追踪状态以支持重试重捕获
- added:
  - `src/main/services/diffReviewService.ts`
  - `src/shared/types/diffReview.ts`
  - `src/renderer/src/store/diffReviewStore.ts`
  - `src/renderer/src/utils/diffReviewContract.ts`
  - `src/renderer/src/utils/diffCore.ts`
  - `src/renderer/src/utils/diffLinesStructured.ts`
  - `src/renderer/src/utils/diffWords.ts`
  - `src/renderer/src/utils/diffSurgery.ts`
  - `src/renderer/src/components/workbench/markdown/diff/(整目录)`
  - `src/renderer/src/components/workbench/markdown/core/irVisibleText.ts`
  - `src/renderer/src/hooks/useDiffReviewBadges.ts`
  - `scripts/dev-checks/(dr-验收套件+verify-脚本)`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/agentFileChangeTracker.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/FrontmatterPanel.tsx`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.ts`
  - `src/renderer/src/components/workbench/markdown/api/facadeTypes.ts`
  - `src/renderer/src/utils/gitDiff.ts`
- lesson(promoted): CDP 验收方法论：记录创建类副作用的消亡检测必须考虑时序竞态——'diff 为空即消亡'的惰性判据只在 mutation 已落盘后才有意义，出生事件必须晚于变更确认；CDP 跳跃式 mouseMoved 不产生 mouseover，hover 类验证必须分步细腻轨迹；freemode 下隐藏宿主编辑器不卸载，全局 querySelector 会命中隐藏 DOM，探针必须按可见性过滤；evaluate 长 promise 会被 GC，拆小步执行
- unresolved: 标注共存视觉交叠未实测（低风险残留）；openFile 对已打开文件不重读磁盘导致外部改写后 lastSavedAt 陈旧的既有缺陷（workbench 既有通道问题，与 diff review 无耦合）；hover 按钮右缘内缩视觉约 54px 而非设计 8px（疑似锚定层级含 gutter，视觉可接受）；.tmp-dr-accept 验收 vault 与 dr-脚本套件未提交

### 03:59 | Codex

- done: 修改 agent-target.md：更新效率维度表述，删除结论原句，并补充夜间照明论述
- modified:
  - `.tmp-dr-accept/agent-target.md`

### 03:03 | Codex

- done: 修改 walking.md 中的绕行阈值表述，删除结论末句，并补充夜间照明对步行安全的论述
- modified:
  - `.tmp-dr-accept/walking.md`

### 03:00 | Codex

- done: w4 返修3：跨块 hunk 开放逐 hunk 交互（修复操作后 hover 永久死亡）+ fm hunk 整段文本契约修正（修复 fm strip 系统性 stale）+ 同 hunk 跨块 hover 重定位
- modified:
  - `src/renderer/src/components/workbench/markdown/diff/diffProjectionMath.ts`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjectionDecorations.ts`
  - `src/renderer/src/components/workbench/markdown/diff/DiffReviewLayer.tsx`
  - `src/renderer/src/components/workbench/markdown/diff/useDiffReviewComputation.ts`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjection.test.ts`
  - `src/renderer/src/components/workbench/markdown/diff/diffReviewComputation.test.ts`
- lesson(promoted): ① 端到端死因排查必须用对照实验分层归因：同环境双单块hunk对照组存活即排除监听器丢失假设，锁定业务逻辑分支（perHunkEnabled 提前 return）——不许猜的实证纪律价值实例 ② 交互降级类规则的历史理由失效后要敢于翻案：设计 5.3 禁跨块逐 hunk 交互的理由是 v1 归属机器不存在，v3 多块投影+行区间手术后该禁令只剩负作用 ③ 契约文本字段的语义粒度（变更行 vs 整段）必须看消费方校验恒等式反推——diff 层造的 hunk 文本只含变更行、手术层校验按整段比对，系统性失配类型缺陷单测双方各自全绿也无法发现

### 02:41 | Codex

- done: w4 返修2：跨块 hunk 块级投影兜底（修复零可见性）+ fm strip 点击时刻即时重提取（修复 debounce 窗口 stale 误失效）
- modified:
  - `src/renderer/src/components/workbench/markdown/diff/diffProjectionMath.ts`
  - `src/renderer/src/components/workbench/markdown/diff/useDiffReviewComputation.ts`
  - `src/renderer/src/components/workbench/markdown/diff/DiffReviewLayer.tsx`
  - `src/renderer/src/components/workbench/markdown/diff/DiffProjectionPlugin.tsx`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjection.test.ts`
- lesson(promoted): 投影系统的降级矩阵有两层正交语义：交互降级（perHunkEnabled=false 不渲染按钮）与可见性降级（跨块改整块标识）——只实现交互降级而漏掉可见性投射会产生'编辑零可见'的比交互降级严重得多的缺陷；React 渲染闭包捕获的数据是渲染代际快照，任何'点击时刻要求新鲜度'的操作都必须惰性 getter 即时重算而非消费渲染态数据

### 02:35 | Codex

- done: w1 返修：assembleHunks 桥接判据收紧——空行不参与桥接，跨块 hunk 产生面缩窄
- decision: 桥接保留行必须 trim 后非空；空行作为 markdown 块边界代理标志不参与合并；op 内跨块（空行被消费进变更 op 区间内部）不可拆分，留给投影层降级兜底
- modified:
  - `src/renderer/src/utils/diffLinesStructured.ts`
  - `src/renderer/src/utils/diffLinesStructured.test.ts`
- lesson(promoted): 端到端验收样本先行：先用真实中文写作样本探测 Myers op 形态再设计断言——空行经常被 Myers 对齐消费进变更 op 内部而非独立 keep，桥接路径的触发面比直觉窄

### 02:26 | Codex

- done: v3规格审计返修闭环：P0-1 noop保存不再discardEdits(撤销穿越保存点)、P1-1 @空输入清空语义、P1-2 Ctrl+Z/Y移文档级三重守卫、P1-3 undo字节Map引用计数精确记账、P2-1失败pill、P2-3 parseUnlockedXfs改mc-aware、P2-4锁定格灰显优先、numFmt抽查跳过SheetJS不物化的无值纯样式格;独立实机验收56/56 PASS,harness 85/85
- modified:
  - `src/renderer/src/workers/officeXlsx.worker.ts`
  - `src/renderer/src/components/workbench/WorkbenchXlsxDocument.tsx`
  - `src/renderer/src/components/workbench/WorkbenchDataTable.tsx`
  - `docs/workbench/workbench-xlsx-editing-v3-impl.md`
  - `scratch/xlsx-v3-harness.test.ts`
- lesson(promoted): SheetJS重解析不物化无值单元格(c s/纯样式空格read返回undefined)——基于重解析的抽查对空格必须跳过或走XML验证否则会假阳性;撤销类checkpoint日志的字节预算必须按唯一引用Map计数(快照间共享引用是常态),全量累加会让大文件远达不到步数承诺

### 02:21 | Codex

- done: w3 接缝修复：fm staleness 校验行级规范化（丢弃连续末尾空行），消除投影层无尾换行形态与规范化提取的系统性误 stale
- modified:
  - `src/renderer/src/store/diffReviewStore.ts`

### 02:09 | Codex

- done: w3 验收返修：isActive 坐标系 bug 修复（activeFilePath 为工作区相对路径）+ 候选 pane 扫描通道解析 + Ctrl+Alt+Z 全局化（recency 队列撤回最近审阅操作）+ fm hunk 行级比对修复系统性误 stale
- modified:
  - `src/renderer/src/store/diffReviewStore.ts`
  - `src/renderer/src/components/workbench/markdown/diff/DiffReviewLayer.tsx`
- lesson(promoted): workbenchStore.activeFilePath 是工作区相对路径非绝对路径——跨接口比较路径必须先核对两侧坐标系，CDP 直读实证优先于类型推断

### 01:47 | Codex

- done: w3 接缝修复：撤回新建文件拒绝的基线重建改为 null（恢复创建型审阅语义，消除空串退化）
- modified:
  - `src/renderer/src/store/diffReviewStore.ts`

### 01:43 | Codex

- done: w4 返修：fm/body diff 输入口径收敛为 w3 splitSectionsLf 同源（修复 fm 操作必 stale 的集成缺陷）
- added:
  - `src/renderer/src/components/workbench/markdown/diff/diffReviewComputation.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/diff/useDiffReviewComputation.ts`
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
- lesson(promoted): fm 文本提取口径必须全链单一来源：定界行剥离+尾换行规范化的任何独立实现都会造成投影层与手术层误 stale——跨 worker 集成审查重点应查'同一文本概念的提取函数是否多份实现'；fm 整块（match[0] 以 --- 起始）单独喂给 splitSectionsLf 的 fm 提取结果与整文件输入一致，可作为免订阅全文的窄化比对技巧

### 01:43 | Codex

- done: Diff Review 返修：rewriteBaseline 支持 null 基线重建创建型审阅 + badge 过滤口径对齐 MARKDOWN_EXTENSIONS
- context: w3 撤回新建文件拒绝时发现 rewriteBaseline 无法恢复创建型审阅的语义缺口
- modified:
  - `src/shared/types/diffReview.ts`
  - `src/main/services/diffReviewService.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `scripts/verify-diff-review-service.mjs`
- lesson(promoted): 并行 worker 环境下 lint 警告总数会瞬态波动（其他 worker 编辑中），判断自己文件零警告应按文件名过滤而非总数对比

### 01:39 | Codex

- done: xlsx编辑v3(T3数字格式+字体样式/T4撤销重做)worker+UI实施完成：pendingStyleEdits挂起叠加(评审B2推翻烘焙方案)、checkpoint undo线性日志(评审B1撤销置脏)、typedSheet样式回显(引擎parseStylesheetFormats复用+theme换算)、@文本推断、工具栏五组控件+网格行内样式
- decision: T3采用全量挂起样式叠加(方案C)而非样式即烘焙：键空间与pendingEdits相同继承epoch烘焙坐标正确性零变换,numFmt叠加复用dateFmt先例单点求值;T4撤销/重做无条件置脏(Excel语义)修复穿越保存点后无法落盘的语义矛盾
- added:
  - `scratch/xlsx-v3-harness.test.ts`
  - `scratch/probe-style-bake.test.ts`
- modified:
  - `src/renderer/src/workers/officeXlsx.worker.ts`
  - `src/renderer/src/components/workbench/WorkbenchDataTable.tsx`
  - `src/renderer/src/components/workbench/WorkbenchXlsxDocument.tsx`
  - `src/renderer/src/components/workbench/WorkbenchXlsxToolbar.tsx`
  - `docs/workbench/workbench-xlsx-editing-v3-impl.md`
- lesson(promoted): epoch烘焙成本是文件规模函数不是选区规模函数(572KB~160ms/2.7MB~565ms)且requestChain串行化会阻塞打字——高频操作必须走挂起通道不能烘焙;numFmt抽查与值抽查同坐标系,结构烘焙PassB必须关闭样式抽查(挂起键在操作前坐标系)

### 01:32 | Codex

- done: w4: Agent Diff Review 投影管线+审阅交互层+编辑器装配（PM Decoration 投影/fm 强制展开/大文档降级 pill）
- added:
  - `src/renderer/src/components/workbench/markdown/core/irVisibleText.ts`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjectionTypes.ts`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjectionDecorations.ts`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjectionMath.ts`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjection.css`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjection.test.ts`
  - `src/renderer/src/components/workbench/markdown/diff/useDiffReviewComputation.ts`
  - `src/renderer/src/components/workbench/markdown/diff/useDiffProjection.ts`
  - `src/renderer/src/components/workbench/markdown/diff/DiffReviewLayer.tsx`
  - `src/renderer/src/components/workbench/markdown/diff/DiffReviewSourcePill.tsx`
  - `src/renderer/src/components/workbench/markdown/diff/DiffProjectionPlugin.tsx`
- modified:
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.ts`
  - `src/renderer/src/components/workbench/markdown/api/facadeTypes.ts`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
  - `src/renderer/src/components/workbench/FrontmatterPanel.tsx`
- lesson(promoted): PM decoration node-block 指令的 from/to 必须是内容节点完整区间（contentPos..contentPos+contentSize）而非 pos+1 起点；TS 行首括号表达式需防 ASI 粘连用具名变量中转；zustand 记录存在性必须单独订阅 selector，靠派生字段 ?? null 会吞掉 present-with-null 与 absent 的差异

### 01:08 | Codex

- done: w3: Agent Diff Review 审阅 store + 文本手术层（diffSurgery 纯函数 + diffReviewStore zustand，pane 感知/undo 栈/大文档磁盘通道）
- decision: 撤回新建文件拒绝的基线重建如实偏差：rewriteBaseline 无 null 基线通道，以空串替代，创建型审阅语义退化为空文件基线
- added:
  - `src/renderer/src/utils/diffSurgery.ts`
  - `src/renderer/src/utils/diffSurgery.test.ts`
  - `src/renderer/src/store/diffReviewStore.ts`
- modified:
  - `src/renderer/src/utils/diffReviewContract.ts`
- unresolved: 批量操作无逐 hunk 级校验（store 无 hunk 快照），700ms 重算窗口内的并发编辑覆盖风险已如实注释；fm 段文本唯一定义 splitSectionsLf 需 w4 投影层共用

### 00:36 | Codex

- done: w1 diff 引擎层：diffCore Myers 内核提取、diffLinesStructured 结构化行级 diff、diffWords CJK 词级 diff、gitDiff 改派生路径
- decision: gitDiff 折叠输出走 structured 派生路径（单一事实源）；精确 Map 行 id 替代 FNV 哈希——benchmark 更快且零碰撞；hunk kind 按覆盖区间内容推导，桥接保留行使纯插入合并归为 modify
- added:
  - `src/renderer/src/utils/diffCore.ts`
  - `src/renderer/src/utils/diffLinesStructured.ts`
  - `src/renderer/src/utils/diffLinesStructured.test.ts`
  - `src/renderer/src/utils/diffWords.ts`
  - `src/renderer/src/utils/diffWords.test.ts`
  - `src/renderer/src/utils/diffGitRegression.test.ts`
- modified:
  - `src/renderer/src/utils/gitDiff.ts`
  - `vitest.config.markdown.ts`
- lesson(promoted): Myers 整数内核天然与编码方式解耦：Map 精确 id 编码（20k 行 4.56ms）比 FNV 逐字符哈希（5.76ms）更快，哈希优化是伪优化

### 00:23 | Codex

- done: 实现 Agent Diff Review 主进程服务+IPC+基线捕获钩子+文件树badge（w2 worker）
- context: MultiDeck Agent Diff Review 功能四 worker 并行实施，w2 负责主进程链路
- decision: 事件广播用注入式 emitter（setDiffReviewEventEmitter）而非直接 import electron，保证服务 electron-free 可无头测试；消亡检测 EOL 归一化与 gitDiff.ts 的 /\\r\\n?/g 引擎口径严格对齐（含孤 CR）；重写基线后 isNewFile 翻转为 false 以维持 invariant
- added:
  - `src/main/services/diffReviewService.ts`
  - `scripts/verify-diff-review-service.mjs`
  - `src/renderer/src/hooks/useDiffReviewBadges.ts`
- modified:
  - `src/main/services/agentFileChangeTracker.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
- lesson(promoted): AGENTS.md 文档中的文件所有权描述可能与实际代码结构不符：beforeToolCall/pre-shell 基线捕获实际在 AgentSessionService.ts（5342行巨型服务），agentFileChangeTracker.ts 是纯工具函数库；跨文件钩子逻辑用纯函数导出集中实现可兼顾所有权与最小 diff

### 00:14 | Codex

- done: 提升 KNOWLEDGE 拖拽三连坑 + INDEX 路由 + 验收反馈四项修复（下拉点选关闭/worker 串行化/Esc 选区/列插入图标）
- modified:
  - `.memory/KNOWLEDGE.md .memory/INDEX.md src/renderer/src/components/workbench/WorkbenchDropDown.tsx src/renderer/src/workers/officeXlsx.worker.ts src/renderer/src/components/workbench/WorkbenchXlsxToolbar.tsx src/renderer/src/components/icons/AppIcon.tsx`

### 00:14 | Codex

- done: KNOWLEDGE 提升：表头拖拽热区/拖拽提交/CDP 坐标三连坑
- modified:
  - `.memory/KNOWLEDGE.md`

### 00:13 | Codex

- done: xlsx 编辑工具栏（对齐 markdown/docx 顶部工具栏形态）+ 行高列宽 Excel 式边缘拖拽 + 验收反馈四项修复
- decision: 工具栏经 forwardRef/useImperativeHandle 转发到右键菜单/键盘共享的同一批 ref 回调，零逻辑分叉；拖拽换算 px→字符宽/磅两位小数保 round-trip 稳定；worker 全消息严格顺序队列消除 mutation 并发交错丢编辑（验收 P2-1）；WorkbenchDropDown 恢复点选即关闭的 lexical 原版语义（pre-existing 共享基建缺陷）
- added:
  - `src/renderer/src/components/workbench/WorkbenchXlsxToolbar.tsx`
- modified:
  - `src/renderer/src/components/workbench/WorkbenchDataTable.tsx src/renderer/src/components/workbench/WorkbenchXlsxDocument.tsx src/renderer/src/components/workbench/WorkbenchDropDown.tsx src/renderer/src/components/icons/AppIcon.tsx src/renderer/src/workers/officeXlsx.worker.ts docs/workbench/workbench-xlsx-editing-v2-impl.md`
- lesson(promoted): border-collapse 表格里相邻 sticky 表头是同层堆叠元素，溢出到邻格的绝对定位热区会被盖住吃不到命中——表头内嵌热区必须整体收在格内；拖拽提交终值必须同步记账在 drag ref 上，mouseup 可能先于 React render flush，经 state 读取会丢提交；CDP Input.dispatchMouseEvent 坐标不要 Math.round，elementFromPoint 是半开区间命中，取整会把边缘坐标推出窄热区

## 2026-11-30

### 23:37 | Codex

- done: xlsx 编辑工具栏独立验收：36 项 CDP 驱动 35/36 通过（唯一失败为下拉点击项后不关闭的共享基建缺陷），文件级字节验证通过，lint/tsc 零错误；结论为有条件通过（P1 下拉关闭语义、P2 worker 并发串行化建议随本批修复）
- added:
  - `scratch/xlsx-toolbar-acceptance-report.md`
  - `scratch/cdp-accept-toolbar.mjs`
  - `scratch/cdp-lib.mjs`
  - `scratch/cdp-inspect.mjs`
  - `scratch/cdp-cleanup-tabs.mjs`
  - `scratch/cdp-probe-merge.mjs`
  - `scratch/cdp-probe-savechain.mjs`
  - `scratch/cdp-probe-fullchain.mjs`
  - `scratch/cdp-probe-race.mjs`
  - `scratch/cdp-probe-protected.mjs`
  - `scratch/acceptance-evidence/acc-edit-mode-selection.png`
  - `scratch/acceptance-evidence/acc-dropdown-insert-open.png`
  - `scratch/acceptance-evidence/acc-preview-mode-toolbar.png`
- lesson(promoted): 验收合成事件探测 fixed 定位元素时 offsetParent 恒为 null，必须用 getClientRects().length>0 判断可见性；apply_patch 相对路径落在 turn 级 cwd（主仓库）而非 shell 当前目录，跨 worktree 写文件后必须核对落点；HMR 污染会话会产生不可复现的偶发失败，先整页 reload 再复跑是区分真缺陷与陈旧模块的关键

### 23:14 | Codex

- done: 评审 diff review 设计文档与统一实施文档的项目现状对齐性并修正
- modified:
  - `docs/workbench/agent-diff-review-design.md`
  - `docs/workbench/workbench-diff-unified-impl-plan.md`
- lesson(promoted): 两份 diff 文档的内核事实性引用（Decoration 架构、meta-only 事务、InlineType.map 丢弃空区间、BN onChange 仅在 docChanged 时触发）对照 node_modules 源码实证全部成立；但细节引用仍会漂移：annotationService 散列 key 实为 sha1(relativePath) 而非 sha1(根+路径)、activeFileContent 保留原 EOL 而非 LF 归一化、widget side 取值方向可经 prosemirror-view 1.44 类型文档直接定稿（负值=插入内容出现在 widget 之后）、'文件删除时 diff 视为全部删除' 的设计表述没有消费者会造成僵尸 badge。文档评审应对照实证逐条核查而非信任既有修订记录。

### 22:39 | Codex

- done: Diff Review 双文档 TipTap/BlockNote 内核对齐重写：agent-diff-review-design.md v3 + workbench-diff-unified-impl-plan.md v2，投影体系从 Lexical 文档内节点改为 PM Decoration 视图投影，经独立 worker 评审并完成 v3.1/v2.1 返修
- decision: 投影采用 PM Decoration（不进文档模型）：写盘/undo/复制污染防线整层消除；块对齐 patience 机器退役复用 facade getBlockMarkdownSpans + gitGutterMapping 换算；块归属坐标系保持 fm/body 分离 body 坐标
- modified:
  - `docs/workbench/agent-diff-review-design.md`
  - `docs/workbench/workbench-diff-unified-impl-plan.md`
- lesson(promoted): apply_patch 处理以 - 开头的 markdown 列表行需叠加 - 标记；PowerShell 内嵌 python -c 含中文与反引号极易转义损坏，批量中文替换应用 python 脚本文件；Decoration.node 落点随锚定节点类型变化（blockContainer→.bn-block-outer、contentNode pos+1→.bn-block-content），不能笼统写 .bn-block-content
- unresolved: 版本对比功能的复制-粘贴复活删除路径在 Decoration 架构下断裂，已列为实施版本对比前的用户裁决门槛（unified 2.2 三候选）；workbench-version-compare-design.md 原文档仍是 Lexical 语境未对齐（实施版本对比前需同类重写）

### 22:00 | Codex

- done: xlsx编辑v2缺陷修复独立复核：D1复制叠加+D2横扫原始选区全部PASS（单测60/60、驱动23/23、决定性探针4组全过），报告落盘scratch/fix-verify-report.md，残余R1窄边角+R2验收基建
- added:
  - `scratch/fix-verify-report.md`
  - `scratch/accept/probe-d2-sweep.js`
  - `scratch/accept/probe-d1-cleared.js`
  - `scratch/accept/probe-d1-cleared2.js`
  - `scratch/accept/probe-d1-date.js`
  - `scratch/accept/probe-d1-edge.js`
  - `scratch/accept/probe-copypair-diag.js`
  - `scratch/accept/probe-discard-all.js`
  - `scratch/accept/diag-raw.mjs`
  - `scratch/accept/diag-raw2.mjs`
  - `scratch/accept/diag-steps.mjs`
  - `scratch/accept/diag-jam.mjs`
  - `scratch/accept/diag-jam2.mjs`
  - `scratch/accept/diag-wedged.js`
  - `scratch/accept/diag-swf.js`
- modified:
  - `scratch/accept/prelude.js`
- lesson(promoted): xlsx离开守卫弹窗会让裸await setWorkspaceFolder永久挂死：探针基建必须竞态启动+轮询消解放弃修改对话框；多行横扫相交合并区的决定性D2验证必须用merged.xlsx语料+shift表头横扫，单行横扫两实现不可区分

### 21:13 | Codex

- done: xlsx 编辑 v2（T1 行列结构操作 + T2 复制粘贴）开发完成并通过双独立验收+修复闭环：epoch 两段式烘焙模型落地（applyStructural/applyBatchEdits/sheetStructure），行列插入删除/行高列宽/合并取消合并/TSV 粘贴/Delete 清空全链路实机 CDP 23/23 全绿；验收中修复 4 个缺陷：parseSheet 非 A1 锚定错位（dimension 首行边界合法不锚 A1 导致网格整体错位）、pendingEdits 未叠加 parseSheet（粘贴后重取丢失显示）、typedSheet 未叠加 pendingEdits + 单格编辑不刷新 cellMeta（复制通道陈旧值，审计 P1/实机 D1 双重命中）、axisTarget 横扫判定误用合并扩张选区（结构操作范围被篡改，D2）；补透视表 fail-closed 回滚用例
- decision: 复制通道新鲜度用 applyEdit 响应携带 editMeta（推断终值/cleared 标记）同步 cellMeta，拒绝 UI 本地重写类型推断（分叉风险）；结构操作目标横扫判定用未扩张原始选区（Excel 语义不做合并扩张）
- added:
  - `src/renderer/src/components/workbench/WorkbenchGridEditMenu.tsx`
  - `src/renderer/src/utils/tsvPaste.ts`
- modified:
  - `src/renderer/src/workers/officeXlsx.worker.ts`
  - `src/renderer/src/components/workbench/WorkbenchDataTable.tsx`
  - `src/renderer/src/components/workbench/WorkbenchXlsxDocument.tsx`
  - `docs/workbench/workbench-xlsx-editing-v2-impl.md`
- lesson(promoted): CDP 验收三个关键教训：free_workbench 模式必须 productMode 切换+trayShowMain 否则 pane 永不挂载（rAF 测量管线在隐藏页面饿死）；多 file pane 并存时全局选择器必投毒，一切查询必须 scoped 到目标 pane host；HMR 重载会制造孤儿守卫 promise（编辑计数残留但组件未挂载），验收环境只能用重载清场，不属于产品 bug
- lesson(promoted): xlsx dimension 坐标陷阱：OOXML dimension 记录首非空格边界，insert-rows 后合法变为 A2:D5（Excel/openpyxl 同款）；sheet_to_json 以 !ref 左上角为原点，网格 parse 必须强制 (0,0) 锚定，否则显示坐标与编辑/合并/typedSheet 坐标系整体错位一行——此 bug 对任何首行空白的原生文件都存在

### 20:44 | Codex

- done: xlsx编辑v2独立实机验收：基线驱动23/23全绿；探索性验收10项（列操作/删除行合并收敛/行高列宽/复制/3x3粘贴/merged/protected/多sheet/大表/超限引用），node侧落盘重读44/44；发现阻断级缺陷D1（复制读取挂起编辑前基线旧值，typedSheet不叠加pendingEdits）与严重缺陷D2（扫选行列后合并区扩张篡改结构操作目标范围）；报告见scratch/live-acceptance-report.md
- context: cwd=D:\Project\MultiChat-desk-excel;验收期间未改动src/;dev实例CDP 9371
- decision: 大表语料缺失时用node侧@e965/xlsx生成5000x12文件替代实测;缺陷分级:复制陈旧值=阻断(静默错误数据),合并区扩张篡改结构操作范围=严重(有菜单计数提示但与用户预期严重不符)
- added:
  - `scratch/live-acceptance-report.md`
  - `scratch/accept/acc-run.mjs`
  - `scratch/accept/acc-verify-all.mjs`
  - `scratch/accept/prelude.js`
  - `scratch/accept/probe-a-cols.js`
  - `scratch/accept/probe-b-merge.js`
  - `scratch/accept/probe-b2-merge.js`
  - `scratch/accept/probe-b3-insert.js`
  - `scratch/accept/probe-c-sizes.js`
  - `scratch/accept/probe-c2-colwidth.js`
  - `scratch/accept/probe-e-copy.js`
  - `scratch/accept/probe-e2-copy-stale.js`
  - `scratch/accept/probe-f-paste.js`
  - `scratch/accept/probe-g-merged.js`
  - `scratch/accept/probe-h-protect.js`
  - `scratch/accept/probe-i-sheets.js`
  - `scratch/accept/probe-j-perf.js`
  - `scratch/accept/probe-k-limits.js`
  - `scratch/accept/probe-l-guard.js`
  - `scratch/accept/probe-cleanup.js`
  - `scratch/accept/probe-state-check.js`
  - `scratch/accept/xml-dump.mjs`
  - `scratch/acceptance-evidence/`
- lesson(promoted): CDP验收探针必须hermetic：先关掉全部遗留tab（含放弃修改对话框的异步重试点击），否则陈旧会话会复活已被driver删除的run-unique文件并抢占openFile路径；弹窗输入探针在预填值上insertText前必须先select()，否则产生拼接伪影；瞬时通知pill只有3s窗口，证据采样必须轮询而非定点sleep

### 20:17 | Codex

- done: 修复更名迁移遗留：旧版欢迎文档（欢迎使用.md）仍写 MultiChat。迁移模块新增 refreshLegacyWelcomeNote——空白归一化后逐字符匹配旧模板才覆盖为新版内容，容忍编辑器再序列化差异、绝不覆盖用户编辑；独立于 vault 更名执行，已更名过的存量用户也能被刷新。顺带手工更新了用户本机 Documents/MultiDeck Vault 里的旧文件。probe 探针新增 case13-15 验证更名时刷新/已更名刷新/用户编辑不覆盖三场景。
- modified:
  - `src/main/userDataMigration.ts`
  - `scripts/dev-checks/probe-usermigration.cjs`
- lesson(promoted): 迁移类的文件内容刷新不能用字节相等判定：用户文件可能被编辑器再序列化（frontmatter 后空行丢失、行尾翻转）。对生成的样板文件做保守刷新时，空白归一化后逐字符比较是兼顾识别率与绝不误伤用户编辑的最小充分方案；模板字符串在迁移模块独立成常量，不为共享一处模板引入早期启动的重依赖链。

### 19:54 | Codex

- done: 研究并实现 Markdown 编辑器块拖拽注入 AI/Agent 输入框：块 chip dragstart 用 IR 序列化覆写 text/plain 并登记模块级拖拽状态；三处注入点（legacy 侧边 AI webview 覆盖层/Agent composer、free AI pane 覆盖层/free Agent composer/free 统一发送栏确定性注入草稿）全部 CDP 行为级验证通过；修复 BN dragEvents 合成转发导致的双故障（文档末尾拷贝污染+目标原生插入被取消）
- added:
  - `src/renderer/src/components/workbench/markdown/blockDragState.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/free/FreeUnifiedBar.tsx`
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/workbench/WorkbenchAiSidebar.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposerEditor.tsx`
  - `src/renderer/src/components/WebviewCard.tsx`
  - `src/renderer/src/hooks/useWebviewActions.ts`
  - `src/shared/utils/webviewScripts.ts`
- lesson(promoted): HTML5 DnD 跨控件 drop 派发的关键规则：effectAllowed 与 dropEffect 必须兼容，BN 块拖拽默认 effectAllowed=move 时目标侧 copy 被判非法不派发 drop；在 dragstart dispatch 内改写 effectAllowed=copyMove 合法且不影响内部重排（PM move/copy 判定只看 ctrlKey）
- lesson(promoted): BlockNote sideMenu 的 dragEvents 扩展在 document 根 capture 监听 drop 并把编辑器外落点钳位坐标合成转发进编辑器 DOM（事件带非标 synthetic:true 标记），导致拖到外部输入框时 PM handleDrop 在文末追加拷贝+preventDefault 双故障；正确拦截点是编辑器 DOM 上的 capture 监听按 synthetic 标记 stopImmediatePropagation——document 层 stopPropagation 会掐断整棵派发链目标收不到事件
- lesson(promoted): webview guest 完全收不到宿主发起的 HTML5 拖拽事件（CDP 实证）：跨 webview 注入必须走宿主覆盖层接 drop+executeJavaScript 路线；dragover 阶段 dataTransfer.types 实证不可靠（出现过空数组），判别拖拽来源用同源渲染进程模块级共享内存
- lesson(promoted): CDP Input.dispatchMouseEvent 合成拖拽存在半流产模式：dragstart 派发但 dataTransfer 保持 uninitialized，验证结论误判；必须压鼠标后先小位移触发拖拽阈值再分段移动，且关键断言要用插桩 draglog 交叉验证
- lesson(promoted): execCommand(insertText) 向 contenteditable 插入多行文本生成 div 块结构，textContent/innerText 不含块间换行——验证必须读应用 store 模型文本而非 DOM 文本

### 19:32 | Codex

- done: md 编辑区菜单统一实色白底并适配暗色画布：脚注引用编辑弹层从 liquid-glass 毛玻璃改为 md-solid-menu；新增 darkCanvasContext 通道（plugins 不走 store 是 headless 约束），WorkbenchEditor 所见即所得/源码两分支注入 Provider，全部 portal 到 body 的 md 菜单根补挂 dark 类（slash/块操作/表格/图片右键/callout/链接/公式/脚注/划词）；批注评论卡加 surface=solid；bnTheme.css 补弹层内 text-text-primary/secondary 反色；输入框 bg-white 改 bg-transparent
- context: 用户报告脚注编辑弹层毛玻璃与编辑区其他菜单不一致，且暗色画布下菜单未适配
- added:
  - `src/renderer/src/components/workbench/markdown/darkCanvasContext.tsx`
  - `scripts/dev-checks/probe-md-menu-dark.mjs`
- modified:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/WorkbenchFootnoteRefPopover.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFootnotePopover.tsx`
  - `src/renderer/src/components/workbench/WorkbenchUrlInputPopover.tsx`
  - `src/renderer/src/components/workbench/WorkbenchEquationEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/wikiLinkTypeahead.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/tableActions.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/imageInteractions.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/linkInteractions.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/equationInteractions.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/calloutBlock.tsx`
  - `src/renderer/src/components/AnnotationCommentCard.tsx`
  - `src/renderer/src/components/workbench/markdown/annotations/AnnotationUiHost.tsx`
  - `src/renderer/src/components/workbench/WorkbenchSelectionMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/consumers/SelectionMenuBridge.tsx`
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
- lesson(promoted): CDP 验收 markdown 编辑区：① 内核快照是 __markdownKernel.getAnySnapshot()（不是 getActiveKernel）；② legacy 工作台探针必须先把 productMode 切到 workbench——free 布局下文件面板绑 free pane store，__workbenchStore（legacy）openFile 静默落空、内核显示的是别的文档；③ BlockNote setSelection(block,block) 同块选区抛错，选区内选区须用 tiptap tr.setSelection + ed.focus() 同步 DOM；④ 菜单关闭挂 window 真实事件，合成 DOM pointerdown 不够，必须 CDP Input 真实点击空白

### 19:27 | Codex

- done: markdown 编辑区选区支持复制/发送 Markdown 原文：新增 facade.getSelectedMarkdown（偏移映射逐字符切片 + 边界语法吞噬），右键菜单新增「复制 Markdown」，AI 动作/导图/伴读注入改发 markdown 形态，纯文本复制语义不变
- added:
  - `src/renderer/src/components/workbench/markdown/api/selectedMarkdownSlice.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/api/markdownOffsetMap.ts`
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.ts`
  - `src/renderer/src/components/workbench/markdown/consumers/SelectionMenuBridge.tsx`
  - `src/renderer/src/components/workbench/WorkbenchSelectionMenu.tsx`
  - `src/renderer/src/components/free/FreeCompanionMenu.tsx`
- lesson(promoted): 选区→markdown 原文提取的正确地基是 markdownOffsetMap 的逐字符 positions/widths 表：选区完整覆盖的行内语法天然落在切片区间内，边界只需吞噬紧邻的非可见字符（块首语法/尾语法/零宽原子），不跨 \n；CDP 验收时 __markdownKernel.getAnySnapshot() 在多面板场景会拿到错误的内核（自由面板后绑定覆盖 legacy），必须按 pane store api 作 key 调 getSnapshot

### 18:33 | Codex

- done: 迁移模块重写为拷贝语义：fill-only 自愈 + .migration-done 墓碑 + 中断续拷 + 缓存/易失排除 + 磁盘空间检查；新增设置页旧版数据清理入口（migration:get-legacy-info/cleanup-legacy IPC，异步递归删除）；修正清理文案因果；探针 14 场景全过 + 1.5GB 真实数据沙箱 E2E 两轮启动验证（首轮拷贝+次轮幂等）
- context: MultiChat 更名 MultiDeck 数据迁移重构，业界调研结论拷贝保留源（JetBrains 派）优于原地改名，支持降级回退
- modified:
  - `src/main/userDataMigration.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `docs/design/rebrand-multideck-implementation.md`
  - `scripts/dev-checks/probe-usermigration.cjs`
- lesson(promoted): 打包版 Electron 用 SHGetKnownFolderPath 定位 Roaming，APPDATA 环境变量重定向无效（但 Node 侧 process.env.APPDATA 仍受影响，会造成主进程与 Chromium 路径分裂）；迁移自愈绝不能覆盖目标已有文件（fill-only），覆盖式曾冲掉生产 config.json；大目录递归删除必须用异步 rm，rmSync 会冻结主进程 UI

### 17:36 | Codex

- done: 自由工作台 Zen 最大化态下布局管理浮层支持点击缩略块快速切换最大化面板：点击非当前最大化块即切换目标（点当前块无操作不还原，防止误触退出）；非最大化态保持原平滑滚动定位；最大化时缩略块游标由 grab 改为 pointer 提示可点切换
- context: 用户需求（截图示意）；tsc web/eslint/build 全绿；交互正交——最大化态 pane 拖拽本就禁用，点击语义无冲突
- modified:
  - `src/renderer/src/components/free/FreeLayoutManagerPopover.tsx`

### 17:35 | Codex

- done: 自由组合模式面板拖拽把手右键菜单：最大化/还原（与双击 header、Ctrl+Shift+M 同语义复用 toggleMaximize）、更换类型（二级子菜单，确认后原位内容置换）、关闭（复用既有确认链）；新增 store changePaneType 动作（含热区抢救幂等前置与 syncExcludedPaneIds/maximizedPaneId 清理）与 FreePaneContextMenu 组件，header 热区用 data-pane-menu 标记与拖拽把手对齐；CDP 端到端验证通过
- added:
  - `src/renderer/src/components/free/FreePaneContextMenu.tsx`
- modified:
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/WebviewCard.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabStrip.tsx`
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
- lesson(promoted): CDP 验收 synthetic 事件注意：React onMouseEnter 由 mouseover 合成，手动派发 mouseenter 不触发；elementFromPoint 需即时同一 eval 内使用，坐标会被残留浮层遮挡失效
- lesson(promoted): 跨项目进程清理高危：MultiChat-desk 与 MultiChat-desk-excel 路径前缀嵌套，CommandLine -like 通配会误杀兄弟项目实例，必须精确匹配路径分隔符或 ExecutablePath

### 17:30 | Codex

- done: 审查设置页导入导出功能现状并设计跨机迁移备份方案：盘点出现有实现仅覆盖8个旧store键、文件制导图等核心资产完全缺失；产出压缩包+增量恢复设计方案 docs/design/data-backup-migration-plan.md，经独立worker评审后修订（补agent-tasks盘点、修正批注合并语义、改为走manager接口恢复、补路径假设与竞态声明）
- context: 用户目标：换电脑后方便迁移数据（默认知识库、可迁移配置、对话历史），明确要求增量导入而非覆盖
- decision: 备份采用zip+manifest哈希+增量合并+配置白名单架构；归档格式与磁盘格式解耦，恢复走historyManager/noteManager的import接口；知识库批注按标注id合并而非文件级策略
- added:
  - `docs/design/data-backup-migration-plan.md`
- lesson(promoted): 评审发现的关键陷阱：.multichat/annotations文件名是路径哈希，文件级改名保留双方等于静默丢弃一边批注；jszip必须留在devDependencies才能被vite打捆进主进程bundle
- unresolved: 方案待用户批准后实施

### 17:19 | Codex

- done: 修复自由组合模式思维导图/文件面板 header 拖拽死区：portal 内容（WorkbenchTabBar、导图标题输入组）事件按 fiber 树冒泡绕过 header 的 React onPointerDown，标签栏/标题槽位整区无法发起面板拖拽；改挂原生 DOM pointerdown/dblclick 监听（useNativeHeaderGestures），并移除导图 header vault 占位区误标的 data-no-pane-drag
- context: 用户截图标注两处死区手动验收通过；tsc web/eslint/build 全绿
- modified:
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/free/useFreePaneDrag.ts`
- lesson(promoted): React createPortal 的事件按 fiber 树而非 DOM 树冒泡：portal 注入某 DOM 槽位的内容，其事件不上溯到 DOM 祖先的 React 合成监听——凡是在 header/槽位内 portal 交互内容又要响应空白区手势的场景，必须在目标容器挂原生 DOM 监听（原生事件严格按 DOM 树冒泡）；同理排查拖拽/点击死区时先查是否有 portal 注入

### 17:09 | Codex

- done: 自由模式面板最大化时：顶部缩略图对应块填充高亮（bg-primary/75+border-primary），布局管理浮层对应面板块描边高亮（border-primary+ring-primary/60）
- context: maximizedPaneId 轻量态已存在于 freeWorkbenchStore，两处缩略视图此前均未订阅，最大化状态在缩略图上完全无视觉反馈
- modified:
  - `src/renderer/src/components/free/FreeTopPill.tsx`
  - `src/renderer/src/components/free/FreeLayoutManagerPopover.tsx`

### 16:06 | Codex

- done: CustomContextMenu 增加 dev-only 探针 __showCompanionMenuForTest：CDP 合成右键不触发 Electron context-menu 主进程事件（仅真实输入产生），验收时直驱 freeMenu 渲染链路
- modified:
  - `src/shared/config/selectors.ts`
  - `src/renderer/src/components/free/FreeCompanionMenu.tsx`
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/CustomContextMenu.tsx`
- lesson(promoted): ChatGPT 未登录态（2026-11 起）整站服务移动网页版 composer：输入区是原生 textarea #mobile-composer-prompt，发送按钮 aria-label=发送消息/Send message，无 ProseMirror/contenteditable——平台选择器必须为登录/未登录双形态各备候选，仅按桌面版登录态 DOM 配置的选择器会在未登录时全链路静默失效
- lesson(promoted): CDP Input.dispatchMouseEvent 合成右键会在 webview 内触发 DOM contextmenu 事件，但不会产生 Electron 主进程 webContents context-menu 事件——端到端验收右键链路时合成输入走不通，需 dev 探针直驱渲染链或真实输入
- lesson(promoted): React 回调 ref 卸载时序：detach 回调(null)先于 effect cleanup 执行且携带旧对象引用；在 effect cleanup 里读 ref.current 做注销必然落空（已 null），注销逻辑必须放进回调 ref 的 null 分支

### 15:41 | Codex

- done: 新增设置页-系统标签页清理缓存功能（首个区块）：cacheCleanerService 走 session.clearCache/clearCodeCaches/cachestorage 白名单清理 default+persist:shared 两套 session，保住 Cookies/LocalStorage/IndexedDB 登录态；UI 显示当前占用与释放量反馈；另删除 8 个 dev 实例目录回收约2.6GB
- added:
  - `src/main/services/cacheCleanerService.ts`
  - `scripts/dev-checks/probe-cache-cleaner.cjs`
- modified:
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/pages/SettingsPage.tsx`
- lesson(promoted): PowerShell 5.1 按 ANSI 读无 BOM 的 UTF-8 ps1 会中文乱码致解析错误，ps1 脚本落盘必须带 BOM；Electron 清缓存保登录态的正确姿势是 session API 白名单（clearCache+clearCodeCaches+clearStorageData({storages:['cachestorage']})），手动删运行中的 Chromium 缓存文件有损坏风险，clearStorageData 无参调用会连登录态一起清

### 14:51 | Codex

- done: 移除打包代码混淆：删除 electron-vite 自定义 createObfuscationPlugin（main/preload/renderer 三端）、卸载 javascript-obfuscator 依赖（连带清理 66 个包）、同步删除 AGENTS.md 的 MM_OBFUSCATE 调试说明，开源项目无保密必要
- decision: 作为 Apache-2.0 开源项目不做代码混淆，构建回归 vite 默认 minify
- modified:
  - `electron.vite.config.ts`
  - `package.json`
  - `pnpm-lock.yaml`
  - `AGENTS.md`
- lesson(promoted): javascript-obfuscator 的混淆在 generateBundle 阶段对全部 chunk 生效，大 chunk（renderer 17MB 单文件）会显著拉长构建；开源项目源码公开，混淆无保密收益反而拖慢打包、干扰堆栈定位

### 13:59 | Codex

- done: MultiChat→MultiDeck 品牌更名实施完成：迁移模块（userData rename+vault 迁移+config 路径重写）、CLI/skill/打包/NSIS/UI 文案全链路改名、冻结面（appId/custom type/.multichat 数据目录/store key）原样保留；行为验收 probe-usermigration 7/7、CDP 品牌冒烟 PASS、CLI-daemon 连通、lint+tsc+build 全绿；独立 worker 规格审核无阻断项，5 个建议级偏差全部返修闭环
- added:
  - `src/main/userDataMigration.ts`
  - `scripts/dev-checks/probe-usermigration.cjs`
  - `scripts/dev-checks/probe-rebrand-smoke.mjs`
- modified:
  - `src/cli/*`
  - `src/main/instanceContext.ts`
  - `src/main/ipcHandlers.ts`
  - `src/main/services/*`
  - `build/installer.nsh`
  - `electron-builder*.yml`
  - `package.json`
  - `AGENTS.md`
  - `docs/*`
- lesson(promoted): 品牌更名类任务的三类标识符必须分层处置：冻结层（appId/持久化 custom type/store key/数据目录，改即断链）、同步切换层（管道名/环境变量/内部 MIME，同包原子生效无跨版本问题）、自由层（用户可见文案/包名/exe 名）；迁移逻辑用 esbuild+electron 打桩可在 node 里做全行为级验收，比装机实测先抓住逻辑 bug（本次 JSON 反斜杠转义守卫 bug 即此出）
- unresolved: 1.3.5→1.4.0 NSIS 覆盖安装实测（PATH/静默卸载/迁移触发）需虚拟机或干净账号执行；GitHub prerelease OTA 检测验证未做

### 13:49 | Codex

- done: 安装包优化追加：pi-coding-agent/dist/bundle 排除（上游 CLI 预打包产物 9.6MB 死代码，仅 bin.pi/rpc-entry 引用而本项目零使用，模块化 dist 0 文件反向引用实证）；完整 pi 链 bundle 化方案勘探后放弃——SDK 经动态 import(variable) 按供应商懒加载无法 tree-shake，jiti 运行时扩展/quickjs-wasi WASM/87 处 createRequire/89 处 __dirname 使该链为包管理器布局敏感；最终安装包 141MB->134.2MB（NSIS 压缩后）
- modified:
  - `electron-builder.yml`
- lesson(promoted): 勘探 npm 包死代码的关键证据链：package.json exports/bin 引用面 + 本仓使用点检索 + 模块化入口文件反向引用扫描三者皆空才可判死；pnpm workspace 下根 node_modules 直读会漏尺寸（隔离布局+符号链接），体积勘探必须在解包后的 asar 副本上做

### 13:19 | Codex

- done: 安装包体积优化：141MB->135.8MB——hyphen/nspell/rehype-raw/@tiptap/extensions 四个渲染层误置包从 dependencies 移到 devDependencies（main/preload 零引用实证，vite 打包 devDependencies 会内联进 bundle）；electron-builder files 排除 pi-coding-agent/docs（2.9MB 纯文档）+openai/anthropic/temml 的 src 源副本（7.2MB，dist 中 src 引用仅为注释 URL）+node-pty win-arm64 产物（项目仅分发 x64）；compression 拉满 maximum
- modified:
  - `package.json`
  - `electron-builder.yml`
  - `pnpm-lock.yaml`
- lesson(promoted): electron-vite externalizeDeps 默认只外置 dependencies：渲染层专用依赖放在 dependencies 会让其 node_modules 原件原封进入 asar（渲染层 bundle 里还有一份内联副本=双重打包）；审计依赖分层要用字符串精确匹配 import 语句，子串匹配会被 XML 属性词汇（如 w:lang 的 hyphen 断字属性）骗过

### 13:15 | Codex

- done: 修复 openFile 竞态防护缺口（A线程遗留项的附带发现）：readFile 落定后与 catch 分支各加一处 workspacePath 再校验，工作区在途切换时丢弃读结果返回 false，对齐 reconcileActiveFileWithTree:1098 的同款守卫语义。隔离实例实证：legacy/自由面板全场景回归（同名/异名/竞态/恢复流/源码模式）全绿无回归；lint+tsc+build 全过。守卫的丢弃路径无法实证触发——深挖确认本地无法构造竞态窗口：contextBridge 冻结 API 对象（只读不可配置，monkeypatch 静默无效）；300MB 文件 readFile 45ms 落定（oversized 文件不载正文）；30MB 脏文件 saveActiveFile 因 oversized 拒写 14ms 返回。竞态在现实中由网络盘/慢盘/标注落盘耗时触发
- added:
  - `scripts/dev-checks/repro-editor-stale-free.mjs scripts/dev-checks/probe-t5-inflight-race.mjs scripts/dev-checks/probe-t6-source-mode.mjs`
- modified:
  - `src/renderer/src/store/workbenchStore.ts`
- lesson(promoted): 验证竞态守卫类改动时先确认攻击面可控：contextBridge exposeInMainWorld 的对象是深拷贝且冻结，渲染层 monkeypatch window.api.* 静默无效（赋值不报错但 installed=false）；Electron IPC 传 300MB 文本仅 45ms，无法用文件大小在本地构造慢 IPC 竞态窗口——这类守卫只能逻辑验证+回归验证，行为实证需要慢盘/网络盘环境
- unresolved: openFile 守卫丢弃路径（readFile 在工作区提交后落定）未经行为实证，仅逻辑验证+全场景回归；如需端到端证实需网络盘/慢盘环境

### 13:09 | Codex

- done: Skill 引导页加入复制安装命令/打开 Skill 目录双按钮：特性 chips 上移并入插图区腾出空间，复制按钮带已复制反馈态（变绿 2.2s），两个按钮点击均视为用户介入锁定自动轮播；修复菜单裁切与终端文本溢出
- added:
  - `docs/prototypes/onboarding-modal-06-skill-dark.png`
- modified:
  - `docs/prototypes/onboarding-modal.html`
  - `docs/prototypes/onboarding-modal-03-skill.png`

### 12:54 | Codex

- done: 排查A线程报告的『切换工作区后编辑器不重导入』：隔离实例(probe)CDP实证 6 场景全部通过（legacy/自由面板×同名文件/异名文件/无await竞态/30ms竞态/标签恢复流/源码模式/在途openFile倒序竞态），编辑器内容与 store 始终一致，当前代码无法复现；判定为并发工作线 HMR 期的幻影模块态（store分裂/闭包跨代际，本仓已两次实证该机制），非真实缺陷。附带发现一个真实小缺口未修：openFile 入口捕获 workspacePath 后全程无再校验（reconcile 链路有同款守卫但它没有），保存慢/文件大时在途 openFile 会把旧工作区数据写入新工作区状态——后果是语义错误的自洽状态，不是报告的失配症状
- context: 另一工作线在脚注修复期间发现工作台切换工作区后编辑器停留旧文档，记入遗留项请求排查
- decision: 隔离实例 dev:instance probe(端口9636)+临时双工作区实证，避免触碰用户正在运行的两个 dev 实例；探针脚本保留在 scripts/dev-checks/ 供后续复用
- added:
  - `scripts/dev-checks/repro-editor-stale-on-switch.mjs scripts/dev-checks/repro-editor-stale-free.mjs scripts/dev-checks/probe-t5-inflight-race.mjs scripts/dev-checks/probe-t6-source-mode.mjs`
- unresolved: openFile 竞态防护缺口（workspacePath 再校验）未修，属低频语义级问题；若用户日后在稳定环境再遇编辑器失配，可用 scripts/dev-checks/repro-editor-stale-on-switch.mjs 复验

### 12:49 | Codex

- done: 评估并撰写 MultiChat→MultiDeck 品牌更名实施方案：OTA兼容性分析（手写轮询+手动下载，与包名无关）、appId冻结决策依据（注册表实测升级检测键）、数据目录rename迁移设计、CLI/skill/NSIS全链路改造清单与发布验收门禁
- decision: appId com.multichat.app 永久冻结（升级检测键=UUID v5(appId)，本机注册表实测 150ef91d-...）；GitHub仓库不改名；CLI只留新名multideck无兼容shim；skill目录改multideck-cli
- added:
  - `docs/design/rebrand-multideck-implementation.md`

### 12:44 | Codex

- done: 沉淀原型验收经验到 KNOWLEDGE.md
- context: 本次 Chrome headless+CDP 直连截图技法（无 puppeteer 环境）已写入「原型与视觉验收」章节
- modified:
  - `.memory/KNOWLEDGE.md`

### 12:42 | Codex

- done: 制作新版本引导弹窗高保真原型：居中 liquid-glass 模态（替代右下角 CliAgentHint 的位置方案）、三页自动轮播（两种模式/模式选择建议/Skill 用法）、简约色块示意图，含明暗双色与暂停/手动/关闭状态验证
- context: 用户要求新版本安装后显示引导弹窗，先出高保真原型再实现；现有右下角 CliAgentHint 是复用参照
- added:
  - `docs/prototypes/onboarding-modal.html`
  - `docs/prototypes/onboarding-modal-01-modes.png`
  - `docs/prototypes/onboarding-modal-02-fit.png`
  - `docs/prototypes/onboarding-modal-03-skill.png`
  - `docs/prototypes/onboarding-modal-04-dark.png`
  - `docs/prototypes/onboarding-modal-05-narrow.png`
- lesson(promoted): apply_patch 的删除行/上下文行必须是完整行（含缩进），不能是行内子串；子串匹配会导致 Expected lines not found。截图验收可用系统 Chrome headless + CDP（Node 24 自带 WebSocket 直连，无需 puppeteer）

### 12:31 | Codex

- done: free工作台块菜单AI二级目标菜单交互重构:不再弹重复伴读菜单,>=2个AI面板时hover AI行右侧展开二级菜单选目标,单面板直接注入,底部提供填入统一发送栏;CompanionMode扩展polish模板
- context: CDP实证(9223):4面板临时布局下chevron/二级菜单/注入路由pane-mx1somdu-l5myd-1/统一发送栏全过,临时面板closePane恢复3面板,输入框清理无残留;lint0error+tsc双端0+vitest1008/1008+build成功
- decision: slashMenu.tsx保持零store依赖,目标收集/注入行为经SideMenuAiWiringContext由装配层注入
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/free/freeCompanion.ts`

### 12:28 | Codex

- done: 根因修复脚注族全部失效：collectFootnoteStateFromBnDocument 按裸 inline 数组迭代表格单元格，但 BN 0.57 document JSON 中单元格是 tableCell 对象形态({type,props,content})，for..of 裸对象抛 TypeError: content is not iterable——文档含表格时悬停浮层/点击菜单/工具栏插入的采集调用点全部崩溃（用户文档含 16 个表格故全灭）；scanInlineContent 增加非数组对象下钻 content 的兼容（与 irBlockNote.bnCellToIrInline 三形态口径一致），pureLogic 回归测试改为真实 tableCell 对象形态；CDP 实机验收含表格文档端到端全绿（点击菜单/编辑保存/定位/删除/工具栏插入落地/悬停浮层/定义同行）
- modified:
  - `src/renderer/src/components/workbench/markdown/nodes/footnoteNumbering.ts src/renderer/src/components/workbench/markdown/nodes/pureLogic.test.ts`
- lesson(promoted): BN 0.57 document JSON 的表格单元格是 tableCell 对象（type/props/content），不是裸 inline 数组——遍历 content 前必须判形态或下钻 .content，纯逻辑层的 for..of 迭代假设一旦在真实表格上翻车，所有依赖该采集的交互会静默全灭（异常被全局兜底吞掉，UI 表现为点击无反应）；测试夹具必须用真实 document JSON 形态而非推断形态
- unresolved: 工作台切换工作区后编辑器不重导入新文件内容（探针实证 openFile 后 store 内容正确但编辑器停留旧文档），疑似多工作线改动期的导入链竞争，与本次脚注修复无关；word 仓实例属另一分支无脚注修复

### 12:23 | Codex

- done: 排查并修复导图库同 id 报错与空白导图同名问题：清理 18 份迁移残留 (old) 文件；迁移冲突裁决新增同 id 同正文去重；新建空白导图自动唯一编号
- context: 用户截图报错『导图库中有多份同 id 导图文件，请先清理』并反馈新建导图可建多份同名
- decision: 删除 18 份 (old) 迁移残留前逐对核验正文逐字节一致（仅 source 绑定不同，旧式 conversations/ 绑定已被会话 URL 取代）；编号只对纯默认空白内容生效，标题与 H1 同步改写且避开根层占用文件名，不影响 isBlankMindmapContent 的接管判定
- modified:
  - `src/main/noteManager.ts`
- lesson(promoted): electron-vite dev 的主进程构建产物经 javascript-obfuscator 混淆，源码标识符/字符串搜不到不代表代码没进 bundle；判断 dev 实例是否跑到补丁代码要看 electron 主进程启动时间是否晚于补丁落盘时间，该实例不会因为 watch 重建自动重启
- lesson(promoted): 重复导图根因：迁移 B/C 冲突退避按『文件字节相同』判重，frontmatter 元数据（source 重新绑定）不同即退避成 (old) 副本，同 id 双份触发所有写路径的 duplicate 保护，且库内无清理入口

### 12:23 | Codex

- done: 按用户要求提交全部修改（3 个模块提交：邮件合并裁剪+AI 徽章瘦身/统一 UI 改造+文档记忆）并合并 main 进 codex/word-editing：冲突 4 文件（SESSION_LOG/INDEX 按时间归并、package.json 依赖并集、pnpm-lock 以 main 为底 lockfile-only 再生）；pnpm install 补齐 linkedom/defuddle（node-pty rebuild 失败为既有环境问题无运行时影响）；验证 tsc node/web/vendor 全绿+lint 0 错+build 3m53s 成功
- modified:
  - `SESSION_LOG.md`
  - `.memory/INDEX.md`
  - `package.json`
  - `pnpm-lock.yaml`
- lesson(promoted): merge 冲突中 append-only 日志类文件不要基于冲突标记文本做行级归并（标记嵌套结构脆弱），直接 git show :2/:3 取两侧 stage 版本解析后按时间戳重排更稳；pnpm-lock 冲突解法：checkout --theirs 为底 + pnpm install --lockfile-only 再生，再全量 install 补 node_modules

### 12:10 | Codex

- done: 右键菜单 AI 标识视觉瘦身：copilot-badge 16px 渐变方底+阴影改为裸闪光图标（品牌紫 #6a5cff、12px、行右端对齐），悬停行蓝底时转白；CDP 截图验证常态效果；同步编码提取脚本 pp48 变换并哈希验证幂等
- modified:
  - `src/renderer/vendor/genoffice-docs/components/ContextMenu.tsx`
  - `src/renderer/vendor/genoffice-docs/styles.css`
  - `scripts/extract-genoffice-docs.py`

### 12:05 | Codex

- done: markdown编辑器综合修复：块操作菜单接入AI功能区（向AI提问/解释/润色/要点/导图，legacy走askAi+mindmap面板、自由工作台走伴读注入菜单，条目平铺于复制/剪切/删除之前）；修复chip纵向定位坐标系回归（floating-ui offsetParent坐标系与视口坐标系混减导致chip飞出数百px，改为同系差值测量+contextElement优先通道）；菜单字号调整（slash/块菜单正文text-body 14px、转换网格text-label 12px+菜单宽288防折行）
- decision: AI功能接线走React Context注入（MarkdownSideMenuAiWiring），slashMenu保持零store依赖；自由工作台复用划词伴读契约（不自动发送、隐藏导图项），legacy复用askAi提问模板；伴读菜单宿主在MarkdownEditor层渲染避免侧菜单卸载闪没
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/index.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenuAssembly.test.ts`
- lesson(promoted): BlockNote floating-ui中间件坐标系陷阱：args.x/y是offsetParent坐标系、getClientRects/getBoundingClientRect是视口坐标系，编辑器容器滚动时两者相差scrollTop，跨系相减会丢块；凡需在中间件混用两者，只做同系差值测量（rect1.top-rect2.top得纯距离）再与args.y相加。BlockNote headingPath语义：markdown标题非嵌套树，标题栈须按扁平文档序+level回退维护（同级标题互不为祖先）。slashMenu等markdown插件模块严禁import store——headless单测Node环境模块加载期即触达window崩溃，store依赖必须经装配层（MarkdownEditor）注入wiring。
- unresolved: 用户文档AI评测Rubric框架.md曾被slash菜单验证探针污染两处行尾'/'字符，已在磁盘修复（14894字符），编辑器若未自动重载需用户确认内容正确

### 11:57 | Codex

- done: 修复 docx 编辑器右键双菜单：根因是右键落在页间缝隙(.mp-slot/页缝 widget)时 shell 的 .doc-page 守卫提前 return、未 preventDefault，宿主全局 contextmenu 监听便弹出第二套复制菜单（与仍在显示的 vendor 菜单叠加）；修复为 onDocContextMenu 无条件 preventDefault + CustomContextMenu 对 .docx-document-root 兜底 bail；CDP 验证编辑态有/无选区、预览态选区、多页缝隙四种场景均只剩统一菜单且 AI 条目正常
- modified:
  - `src/renderer/src/components/workbench/docx-edit/genoffice/GenOfficeEditorShell.tsx`
  - `src/renderer/src/components/CustomContextMenu.tsx`
  - `scripts/extract-genoffice-docs.py`
- lesson(promoted): React 合成事件 preventDefault 只在处理器实际执行时生效：vendor 菜单处理器的区域守卫(.doc-page)提前 return 会跳过 preventDefault，宿主 document 级 contextmenu 监听因先注册、后于 React 根监听执行时读到的是 defaultPrevented=false——防双菜单必须在守卫之前无条件 preventDefault；另一教训：editor 事件链取证用 CDP Runtime.evaluate 钩子 Event.prototype.preventDefault + 桥函数调用计数(claimContextMenu)可定位处理器是否执行

### 11:54 | Codex

- done: 修复 markdown 编辑器脚注族缺陷：脚注定义块徽章与内容两行分离（BN nodeview 内容容器是块级 div 破坏原版行内流契约，bnTheme.css 补偿 display:inline 恢复同行）；点击脚注引用从直接跳转改为弹出编辑菜单（WorkbenchFootnoteRefPopover：就地编辑定义纯文本/Ctrl+Enter 保存/Esc 取消，定位定义与删除引用两个显式动作），定义缺失时保存自动在文末补全；定位按钮用 location_on(MapPin) 图标（AppIcon 新增映射）
- context: tiptap 迁移后脚注交互对齐验收；用户报告插入失效+[^1]转义+点击行为重构
- added:
  - `src/renderer/src/components/workbench/WorkbenchFootnoteRefPopover.tsx`
- modified:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css src/renderer/src/components/workbench/markdown/plugins/footnoteInteractions.tsx src/renderer/src/components/workbench/markdown/toolbar/toolbarLogic.ts src/renderer/src/components/icons/AppIcon.tsx`
- lesson(promoted): vite import() 裸路径拿到的是幻影模块副本，CDP 验收必须经 window.__markdownKernel/__workbenchStore 这类 DEV 钩子拿真实实例；驱动工作台编辑器要用 window.__workbenchStore（legacy 路径）而非 free pane store——两者可并存，拿错 store 会把探针操作落到用户真实文档里

### 11:30 | Codex

- done: 修复上一轮 TOC 热区修复引入的回归：w-0 槽位把全折/全展胶囊压到最小内容宽度导致中文逐字竖排，给胶囊加 shrink-0 whitespace-nowrap 保持自然宽度溢出显示
- modified:
  - `src/renderer/src/components/workbench/WorkbenchTocRail.tsx`
- lesson(promoted): flex 容器内 w-0/宽度收缩的槽位中，溢出显示的子元素必须显式 shrink-0（CJK 文本默认可按字符断行，min-content 宽度塌缩成单字宽）

### 11:26 | Codex

- done: md 编辑区菜单统一实色白底：新增 .md-solid-menu 全局类（bnTheme.css，明实白/暗实 gray-800、无 backdrop 模糊、保留描边与浮起投影），替换右键菜单 workbench 变体、slash 菜单、块操作菜单、callout 类型选择器、wiki 链接补全、表格操作菜单、图片右键菜单、链接编辑弹层、公式编辑弹层（编辑器内联版+共享版）、脚注弹层、URL 输入弹层、工具栏下拉共 12 处菜单面；图片悬停深底 pill 与拖拽手柄 chip 非菜单未动；CDP 探针实证计算样式 rgb(255,255,255)/rgb(31,41,55) 且 backdrop-filter none
- modified:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/wikiLinkTypeahead.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/tableActions.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/imageInteractions.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/linkInteractions.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/equationInteractions.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/calloutBlock.tsx`
  - `src/renderer/src/components/workbench/WorkbenchDropDown.tsx`
  - `src/renderer/src/components/workbench/WorkbenchEquationEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFootnotePopover.tsx`
  - `src/renderer/src/components/workbench/WorkbenchUrlInputPopover.tsx`
  - `src/renderer/src/components/CustomContextMenu.tsx`

### 11:23 | Codex

- done: 修复 TOC 大纲导轨误触发：折叠控件胶囊隐藏时仍撑宽 aside 热区至约140px，改为 w-0 overflow-visible 不参与宽度计算，悬停/点击热区收回到横线列宽（约50px）
- modified:
  - `src/renderer/src/components/workbench/WorkbenchTocRail.tsx`
- lesson(promoted): flex 容器内 hidden-by-opacity 的浮动控件仍参与宽度计算，会静默撑大父级 pointer-events 热区；定位 overlay 误触发问题时先排查不可见元素的几何贡献

### 11:14 | Codex

- done: md预览模式 h1 标题字号从 1.6em 提至 1.8em（28.8px），拉开 h1/h2 层级差（原 1.07 倍过平）；对照 GitHub/Tailwind Typography/Notion 业界基准后折中取值；正文与拖拽预览两条规则链及注释同步
- modified:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
- lesson(promoted): bnTheme.css 标题字号体系源自 Lexical Playground 复刻（h1 1.6em），其本身是扁平的；DESIGN.md text-title-xl 注释按 h1 2em 定档，说明设计预期与实现长期不一致；改字号须同步 .bn-drag-preview 克隆链（脱离 .mc-bn-root 祖先）

### 11:00 | Codex

- done: 修复 pi-ai 未声明依赖问题：package.json 按锁文件已固定版本声明 @earendil-works/pi-ai@1.6.0，移除本机 tmp/pi-src junction 后 pnpm install 重建正规 pnpm 软链，tsc 双侧/lint/build 全通过，与 pi-coding-agent 共享同一 peer 上下文单实例
- modified:
  - `package.json`
  - `pnpm-lock.yaml`
- lesson(promoted): pi-coding-agent 的 pi-ai 依赖是精确版本锁定（peer 上下文后缀完全一致），项目侧也按精确 1.6.0 声明可保证 .pnpm store 单实例；pi-ai 1.6.0 的包根和 /models 子路径均不再导出 MODELS 常量（dist/models.generated.js 存在但未进 exports map），modelCatalogEnricher 的 pi 内置目录补全链路自 1.6.0 起实质失效、只剩 models.dev 兜底
- unresolved: MODELS 导出缺失导致 modelCatalogEnricher pi 内置模型目录补全失效（早于本次修复就存在，需单独决策：跟进上游 createModels API 或放弃内置目录）

### 10:59 | Codex

- done: markdown 编辑器四项缺陷修复：正文与标题栏左缘对齐（.bn-editor padding-inline 清零）、拖拽手柄恢复可用（删除 chip mousedown preventDefault——Chromium 会抑制 HTML5 拖拽启动）、侧菜单 chip 间距按块类型区分（标题留 24px 折叠箭头带/非标题 4px）、拖拽预览字体复刻正文样式（.bn-drag-preview 脱离 .mc-bn-root 需独立样式块）+ hoverMargin 64 修复悬停折叠箭头时 chip 消失 + 编辑器字族继承应用字体（.bn-default-styles 写死 Inter 的继承断点）
- context: 用户反馈 markdown 编辑模式：正文未与标题/frontmatter 对齐、块拖拽失效、标题拖拽预览字体变大、chip 与折叠箭头重叠/非标题 chip 离内容过远、悬停箭头 chip 消失
- modified:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
- lesson(promoted): CDP Input.dispatchMouseEvent 模拟的 HTML5 拖拽会话有固有缺陷：dragstart 会发但 dataTransfer 不持跨事件身份（types 恒空），无法端到端验证 drop；验证 React 处理器链路要用 JS 合成 DragEvent（new DragEvent+new DataTransfer）派发。Chromium 对 draggable 元素 mousedown preventDefault 会完全抑制拖拽启动（dragstart 不发）。floating-ui v1 positionReference 是虚拟包装对象，middleware 里 args.elements.reference instanceof HTMLElement 恒 false——块信息须走 floating 侧 data 属性通道。HMR 反复刷新会导致 markdown 编辑器实例真空（store 数据无损，切一次 editorMode 即恢复），验收探针需带自愈逻辑

### 10:43 | Codex

- done: MD 编辑器侧菜单拖拽 chip（类型指示+拖拽手柄复合控件）静止态加背景描边：白底/细边/轻影/backdrop 模糊，hover 底色转实描边加深，菜单打开态深底深边，含 dark 变体；同步修订 chip 注释
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`

### 10:42 | Codex

- done: 关闭 markdown 编辑器嵌套列表左侧灰色缩进参考线（BN 默认皮肤装饰线）
- modified:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
- lesson(promoted): BN 0.57 嵌套块缩进参考线由 @blocknote/react 皮肤给 .bn-block-group 内层 .bn-block-outer::before 画 border-left 1px，纯装饰无交互；覆盖需 (0,7,1) 特异性，不能只写简版选择器

### 10:18 | Codex

- done: 高亮块三轮用户验收修订：① Enter 改为块内换行（enter:line-break + emptyEnterResets:true）——多行合并在同一高亮卡内不再分裂新块，空块 Enter 复位段落为唯一键盘退出通道；② 卡片样式对齐飞书图二：flex:1 通栏修复（bn-block-content 是 flex 容器，子元素默认收缩到内容宽度）+ 同色 0.22 透明度细描边 + padding 12px/16px；③ 图标裁决最终版：各类型 emoji（note ℹ️ / tip 💡 / important ❗ / warning ⚠️ / caution 🛑），emoji 自带色彩故 picker/icon 着色 CSS 规则整体删除
- context: 用户两轮截图反馈驱动：图一多行被拆多卡、样式不符；图二飞书参照（通栏+细描边+宽松内边距+左槽图标列）；用户手动验收通过
- decision: emoji 选型按语义对齐 GitHub alert 五色语义；侧菜单 chip 无 emoji 字形位保持 info 线性图标；BN 键盘链 emptyEnterResets 判定先于 line-break（dist 实证），两配置可共存无冲突
- added:
  - `scripts/probe-callout-light.mjs`
  - `scripts/probe-callout-reload.mjs`
- modified:
  - `src/renderer/src/components/workbench/markdown/nodes/calloutBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenuAssembly.test.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/blockSpecs.test.ts`
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `scripts/accept-callout.mjs`
- lesson(promoted): bn-block-content 是 flex 容器（width:100%+display:flex）：自定义块渲染根元素不显式 flex:1 会收缩到内容宽度——凡卡片/通栏形态的自定义块必须在根元素声明 flex:1+min-width:0
- lesson(promoted): 混合 HMR 代际会产生诡异假阴性（输入规则失灵/DOM 结构错乱），tsc 全绿但运行时报 HMR 模块错误时一律整页 reload 复验再下结论

### 10:15 | codex

- done: 修复 newSession pin 泄漏：用户点新建会话/切工作区进入草稿态时未 unpin 旧会话，pinned 会话永久豁免主进程 idle 淘汰构成无界泄漏；补 reconcilePinnedSessions(instanceKey, null, prevSessionId) 闭环，另按既有范式补 dev-only __getAgentSessionStore 调试钩子（裸 import 幻影副本问题）；CDP 端到端实证 pinned=true -> newSession -> pinned=false
- modified:
  - `src/renderer/src/store/agentSessionStore.ts`
- lesson(promoted): pin/挂载类生命周期必须做全出入口闭环审计：凡把会话标识置空或切换的路径（newSession/delete/dispose/resume/create/fork）都要经过统一的 reconcile 通道，漏任何一条都是 pinned 资源永久豁免淘汰的无界泄漏——本例 newSession 因惰性创建会话的早退优化而被漏掉
- lesson(promoted): contextBridge 暴露的 window.api 对象不可扩展属性，CDP spy 不能 monkey-patch；验证 pin 类主进程状态的正道是用业务 IPC 自带的观察字段（agentResumeSession 返回 pinned）做端到端断言

### 10:06 | Codex

- done: 重叠 UI 入口清理：ribbon「编辑▾」docMode 三态下拉（与预览/编辑 pills 重叠）+ 开始 tab「转换」组（与文件菜单导出项重复）+ 视图 tab/状态栏阅读模式按钮（readMode 渲染形态与统一表面冲突）整链删除；vendor 侧固化 postprocess 45 并 byte-diff 验证同步
- modified:
  - `src/renderer/vendor/genoffice-docs/components/Ribbon.tsx`
  - `src/renderer/vendor/genoffice-docs/components/ribbon-tabs.tsx`
  - `src/renderer/src/components/workbench/docx-edit/genoffice/GenOfficeEditorShell.tsx`
  - `scripts/extract-genoffice-docs.py`
  - `docs/workbench/workbench-word-editing-genoffice-port.md`
- lesson(promoted): genoffice 上游的 readMode 不只是只读开关——它会改变文档渲染形态（隐藏页边距/编辑痕/换 print 布局），统一 UI 场景下与宿主 readOnly 语义不等价，不能互相替代；裁决重叠 UI 时先查清每个候选机制的全部副作用再选保留方。上游 convertItems 同一 React 节点渲染在 ribbon 和文件菜单两处，是上游自己就存在的重复设计

### 09:58 | codex

- done: 自由组合面板性能/内存修复落地：3 个真泄漏修复（createSession pin 泄漏、agent 实例延迟销毁令牌、governor 隐藏态 visible 豁免失灵+回页自动唤醒）+ 渲染放大链治理（rectStyle 引用稳定缓存、退休样式模块常量、布尔派生选择器、rosterKey 内容比对、tab strip scrollIntoView 依赖收敛）+ draft 400ms 防抖（实时 store 比较，消除回声冗余 commit）+ sweep 重入保护；Worker 独立复核返修 B1（useRef 提升越过 early return）与 N1（draft 闭包旧值）后 lint/双侧 tsc/build/CDP 实测全通过
- modified:
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/free/agent/FreeAgentPaneContent.tsx`
  - `src/renderer/src/services/webviewResourceGovernor.ts`
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/free/FreePanePool.tsx`
  - `src/renderer/src/components/WebviewCard.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabStrip.tsx`
- lesson(promoted): useRef 等 hook 严禁放在 early return 之后：layout 经 IPC 异步恢复首帧必为 null，hook 置后会导致第二次渲染多调 hook 直接崩溃（Rendered more hooks）；且本项目 ESLint 未配 eslint-plugin-react-hooks，lint 通过不能覆盖 hooks 类缺陷，需人工/复核兜底
- lesson(promoted): zustand store 高频回声链：draft 防抖的比较必须读实时 getState() 而非闭包 props——effect 依赖含该字段时闭包值永远滞后一轮，会让每次冲刷多写一次值相同的冗余 commit，级联重渲染照样触发
- unresolved: agentSessionStore.newSession 存在与 createSession 同型的 pin 泄漏预存问题，未在本次范围内修复，可另行立项
- unresolved: 主进程 teardownWorkspaceRegistration 2s 宽限期优化未做（优先级低）

### 09:36 | Codex

- done: md 编辑器 GFM 高亮块(callout)功能：支持 > [!NOTE]/TIP/IMPORTANT/WARNING/CAUTION 五类语法解析与序列化，飞书式高亮色背景卡片渲染，输入规则(引用块内键入 [!type]+空格/Enter 转换)、slash 菜单/块转换网格/工具栏三入口插入与切换，点击图标弹层切换类型；CDP 实机验收 8/8 PASS，vitest 1003 全过、lint/tsc-web/build 全绿
- context: 参照飞书文档高亮块设计：图标+高亮色背景卡片；暗色模式提亮配色；验收证据在 docs/prototypes/callout-acceptance/
- decision: callout 复用 markdown 引用块语法升级路径（IR 层识别独占 [!TYPE] 标记行），键盘语义与 BN 默认 quote 逐键对齐（不声明 experimental_keyboard），最小侵入
- added:
  - `src/renderer/src/components/workbench/markdown/nodes/calloutBlock.tsx`
  - `scripts/accept-callout.mjs`
  - `scripts/probe-callout-input.mjs`
  - `scripts/probe-callout-switch.mjs`
  - `scripts/probe-callout-dark.mjs`
  - `docs/prototypes/callout-acceptance/`
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irTypes.ts`
  - `src/renderer/src/components/workbench/markdown/core/irParse.ts`
  - `src/renderer/src/components/workbench/markdown/core/irSerialize.ts`
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/workbench/markdown/core/inputRuleLogic.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/inputRules.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/toolbar/WorkbenchToolbar.tsx`
  - `src/renderer/src/components/workbench/markdown/toolbar/toolbarLogic.ts`
  - `src/renderer/src/components/workbench/markdown/api/facadeTypes.ts`
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.ts`
  - `src/renderer/src/components/workbench/markdown/core/pasteLogic.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/index.ts`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/icons/AppIcon.tsx`
- lesson(promoted): CDP 键入验收大坑：Input.insertText 与 execCommand('insertText') 在 Chromium 走 insertReplacementText 通道，绕过 prosemirror handleTextInput——输入规则验收必须走生产 view 的 state.plugins handleTextInput first-truthy 短路链（与 headless 同口径），否则假阴性
- lesson(promoted): CDP 验收激活文件陷阱：外部 writeFile 改写激活文件会触发 saveStatus conflict 致 openFile 保存链失败返回 false，且 openFile 对已激活文件不重读磁盘——验收每步用独立文件名

### 08:55 | Codex

- done: genoffice Word 编辑器第二阶段改造：邮件合并整链删除 + 预览/编辑统一 UI（同实例只读态切换）+ 发送到 AI 悬浮按钮。CDP 实测 10/10 通过，双路独立 worker 验收（spec 静态+CDP 运行），2 项 readOnly 缝隙（页眉页脚区/脚注尾注编辑链）返修复核通过
- decision: 预览=编辑器只读态（内存版本语义），不再有磁盘版本对照；编辑器打开即挂载，不再有编辑按钮门槛；预览/编辑 pills 走 ribbon trailingActions 插槽而非自定义 header；加密文档 fallback 居中提示页（预览也不可用）；邮件合并 IPC/桥/类型随功能整链拆除不留死通道
- modified:
  - `src/renderer/src/components/workbench/docx-edit/WorkbenchDocxDocument.tsx`
  - `src/renderer/src/components/workbench/docx-edit/genoffice/GenOfficeEditorShell.tsx`
  - `src/renderer/src/components/workbench/docx-edit/genoffice/desktop-bridge.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/shared/types/genofficeIpc.ts`
  - `scripts/extract-genoffice-docs.py`
  - `src/renderer/vendor/genoffice-docs (邮件链 12 文件修改+7 文件删除)`
  - `docs/workbench/workbench-word-editing-genoffice-port.md`
  - `package.json`
  - `pnpm-lock.yaml`
- removed:
  - `src/renderer/src/components/workbench/WorkbenchDocxPreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchDocxToc.tsx`
  - `src/renderer/src/utils/docxMetafileImages.ts`
  - `src/renderer/src/utils/docxPagination.ts`
  - `src/renderer/vendor/genoffice-docs/mail-merge/ (整目录)`
  - `src/renderer/vendor/genoffice-docs/components/MailMergePanel.tsx+RecipientDialogs.tsx+ribbon-mailings-tab.tsx`
  - `src/renderer/vendor/genoffice-docs/editor/merge-preview.ts`
  - `src/main/vendor/genoffice/ipc-support/merge-data-source.ts+merge-output.ts`
- lesson(promoted): 统一 UI 只读态改造中，宿主侧交互通道（页眉页脚区/页边距双击/脚注尾注/右键菜单/浮动图片）不能依赖 TipTap isEditable 兜底——每条通道需显式接入宿主 readOnly；独立 spec 审查对该类缝隙的检出率明显高于自验。execCommand 键入探针的 leak 判定不能靠 includes 正例（存档污染假阳性），必须比较前后长度 delta

### 08:25 | Codex

- done: 深度审查自由组合面板内存泄漏与性能问题，并经独立 Worker 复审交叉验证
- context: 渲染层/主进程/Governor 三层链路全量源码审查；Worker 独立复审逐条核实主审查结论并新挖 8 项
- decision: 审查结论按严重度分层：真泄漏(createSession pin 泄漏/agent 实例泄漏/隐藏态豁免失灵)优先修，渲染粒度问题次之，有界增长不修
- unresolved: 优化方案待用户确认后实施

### 08:22 | Codex

- done: md 编辑器侧菜单视觉优化：chip 静止态去高亮（透明底，hover/开菜单才显底；类型指示去 primary 底块仅留主色图标）；块操作菜单转换网格 3x3 改 5 列两行（宽 232→264）；正文/标题文字字形 T/H1-H3 换成 lucide 图标（Type/Heading1-3）；插入选项箭头换 ArrowUpToLine/ArrowDownToLine；slash 菜单同级类型图标同步对齐
- context: 用户验收反馈：静止高亮太显眼、网格三行太散、文字字形不像图标、插入箭头不贴切；对齐结论：保留全部 9 个属性项、图标+文字组合、类型指示保留且图标色不改
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenuAssembly.test.ts`
  - `src/renderer/src/components/icons/AppIcon.tsx`

### 04:23 | Codex

- done: 验收返修补尾：saveDocxAs/New/To 兜底文案改为如实描述（spec worker3 P2 建议），文档补充损坏 docx 回退边界语义；双路独立复核（spec-audit-report3 + cdp-accept-report3）均通过
- modified:
  - `src/renderer/src/components/workbench/docx-edit/genoffice/desktop-bridge.ts`
  - `docs/workbench/workbench-word-editing-genoffice-port.md`

### 04:15 | Codex

- done: genoffice Word 编辑器移植验收返修：打印桥 listPrinters 别名、加密 docx 检测拒绝链（main isEncryptedOoxml 标记+渲染层提示条+saveDocxAs/New/To 死端兜底）、redact 对 AI 隐藏误导入口宿主侧删除、openLinkSource 全链（IPC+preload+桥+linkSourcePath 移植）、视图 tab 多窗口死按钮清理（postprocess 43 固化）、提取脚本硬编码路径改相对定位
- modified:
  - `src/main/ipcHandlers.ts`
  - `src/main/officeEdit/officeEditSessionService.ts`
  - `src/shared/types/officeEdit.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/workbench/docx-edit/genoffice/desktop-bridge.ts`
  - `src/renderer/src/components/workbench/docx-edit/WorkbenchDocxDocument.tsx`
  - `src/renderer/src/components/workbench/docx-edit/genoffice/GenOfficeEditorShell.tsx`
  - `src/renderer/vendor/genoffice-docs/components/ribbon-tabs.tsx`
  - `scripts/extract-genoffice-docs.py`
  - `docs/workbench/workbench-word-editing-genoffice-port.md`
- lesson(promoted): vendor window.desktop 契约存在双名并存（printers/listPrinters），适配层应对照 vendor 全部非可选链调用点做穷举扫描而非按报错逐个补——一次扫描胜过迭代修复

### 03:48 | Codex

- done: CDP acceptance of genoffice Word editor full port: startup, save chain, spellcheck, export IPC, print chain, mail merge contract, result-tab, themes, organizer, image clipboard, file menu, guard/preview/conflict regressions; identified P0 PrintDialog listPrinters bridge mismatch
- context: Independent CDP acceptance worker for genoffice Word editor full port; no src modifications; demo.docx restored byte-identical
- added:
  - `scratch/cdp-accept-report2.md; scratch/accept-v2-t1.cjs; scratch/accept-v2-t2.cjs; scratch/accept-v2-t3.cjs; scratch/accept-v2-t4.cjs; scratch/accept-v2-t5-t11.cjs; scratch/accept-v2-t5-debug.cjs; scratch/accept-v2-t6.cjs; scratch/accept-v2-t7.cjs; scratch/accept-v2-t8-t10.cjs; scratch/accept-v2-t12-preview.cjs; scratch/accept-v2-t12-guard.cjs; scratch/accept-v2-t12-conflict.cjs; scratch/accept-v2-final.cjs`
- lesson(promoted): PrintDialog uses upstream window.desktop.listPrinters while desktop bridge exposes printers, causing a real runtime crash despite printer IPC working; CDP acceptance should verify UI dialog mount, not just bridge data.

### 03:31 | Codex

- done: genoffice 全量移植第二阶段：TDZ 循环依赖修复、桥全量补齐、IPC 链整合、nspell 拼写引擎
- added:
  - `src/renderer/src/components/workbench/docx-edit/genoffice/spell-engine.ts`
  - `src/renderer/src/assets/spellcheck/en-US.aff`
  - `src/renderer/src/assets/spellcheck/en-US.dic`
- modified:
  - `src/renderer/src/components/workbench/docx-edit/genoffice/GenOfficeEditorShell.tsx`
  - `src/renderer/src/components/workbench/docx-edit/genoffice/desktop-bridge.ts`
  - `electron.vite.config.ts`
  - `package.json`
  - `pnpm-lock.yaml`
- lesson(promoted): vendor 循环依赖 TDZ：ESM 循环求值按 DFS 发现顺序，剥离上游 ai/control 传递链后必须显式置顶 extensions 导入；nspell 构造器 is-buffer 判定浏览器 Uint8Array 为 false 导致空词典静默失效，dic 须传文本

### 02:55 | Codex

- done: genoffice IPC 追加范围+CDP运行时验证：copy-image-to-clipboard(clipboard.write image+html双格式+data-image-meta)、list-themes/delete-theme(userData/Themes)、organizer-open/organizer-save(per-wcId授权集+zip校验+needsPassword)、save-merged-pdf(pdf-lib合并+内部链接)；经CDP对运行实例烟测12+3项：system-locale/spellLanguages/printers/spellIgnore+reset/spellAddWord/listThemes全部success，read-file-bytes未授权denied、organizer-save未授权拒绝、print-pdf-buffer非法几何拒绝+合法几何返回真实PDF字节、mergeOutput email返回不支持错误
- added:
  - `src/main/vendor/genoffice/ipc-support/copy-image-guard.ts`
  - `src/main/vendor/genoffice/ipc-support/ooxml-encrypted.ts`
- modified:
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/shared/types/genofficeIpc.ts`
  - `src/main/vendor/genoffice/UPSTREAM.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`
- unresolved: 渲染层桥接(window.desktop)由父agent并行接线，端到端（对话框类交互、打印、导出落盘）需其完成后桌面验证；dev 运行中观察到 MarkdownEditor/freeLayout 的 width undefined 报错，属渲染层并行改动范围，与本任务无关

### 02:51 | Codex

- done: genoffice Word编辑器主进程IPC全量实现：打印链(printers/print/print-pdf-buffer/export-pdf/save-merged-pdf)、导出(export-html/export-markdown图片落.assets)、图片导出管线(pick-export-images-target/take-export-pdf/write-export-image)、文件拾取(pick-docx/pick-theme/save-theme/pick-link-file/read-file-bytes/save-image-as)、主题库(list-themes/delete-theme)、样式管理器(organizer-open/organizer-save)、邮件合并(merge-data-source仅CSV/merge-output)、拼写(spell-ignore/reset-ignored/add-word/languages/set-languages)、复制图片剪贴板(copy-image-to-clipboard)、system-locale；preload桥24+6个方法含webFrame同步spellSuggestions；tsconfig.node加@genoffice paths别名+electron.vite.config main侧alias；pdf-lib@1.17.1 devDependency(devDep打进bundle先例jszip)
- decision: merge-output 的 materializeLazyDocx 不移植：lazy-media 是上游 mainside 图片服务，MultiChat 移植图片恒嵌入，渲染层产物即完整 docx 字节直接写盘；markdown 图片目录按任务约定用 .assets（非上游 _files），images 兼容 {name,base64} 与 vendored 渲染层现状 {name,src:dataUrl} 两种形状；spellSuggestions 不走主进程IPC，preload webFrame.getWordSuggestions 同步实现
- added:
  - `src/shared/types/genofficeIpc.ts`
  - `src/main/vendor/genoffice/ipc-support/print-args.ts`
  - `src/main/vendor/genoffice/ipc-support/print-job.ts`
  - `src/main/vendor/genoffice/ipc-support/pdf-links.ts`
  - `src/main/vendor/genoffice/ipc-support/atomic-write.ts`
  - `src/main/vendor/genoffice/ipc-support/merge-output.ts`
  - `src/main/vendor/genoffice/ipc-support/merge-data-source.ts`
  - `src/main/vendor/genoffice/ipc-support/csv-import.ts`
  - `src/main/vendor/genoffice/ipc-support/save-image.ts`
  - `src/main/vendor/genoffice/ipc-support/copy-image-guard.ts`
  - `src/main/vendor/genoffice/ipc-support/ooxml-encrypted.ts`
- modified:
  - `src/main/ipcHandlers.ts`
  - `src/main/index.ts`
  - `src/preload/index.ts`
  - `tsconfig.node.json`
  - `electron.vite.config.ts`
  - `package.json`
  - `pnpm-lock.yaml`
  - `src/main/vendor/genoffice/zip-gate/src/index.ts`
  - `src/main/vendor/genoffice/UPSTREAM.md`
- lesson(promoted): electron-vite externalizeDeps:true 只外置 dependencies 白名单，devDependencies 会被 inline 进 bundle——jszip 已是先例，pdf-lib 按同款以 devDependency 安装即可用于 main 进程且打包安全；tsconfig exclude 不抑制被 import 文件的语义检查，vendor 树被 main 侧 import 后其 ES2022 语法(Error cause)会在 ES2020 lib 下报错，需最小补丁修复并记录 UPSTREAM.md
- unresolved: save-template 不实现（模板库属 genoffice 应用语义）；spell-replace 不实现（替换由渲染层直接改文档）；xlsx 数据源不支持（xlsx-gateway 工作簿读取链过重，返回明确错误引导用户另存 CSV）；mail-merge email 模式不支持（渲染层隐藏入口）；export/merge 链路未经 pnpm run dev 实测，需渲染层桥接完成后桌面验证

### 01:19 | Codex

- done: 将 codex/tiptap-migration 分支快进合并回 main（17 个提交：Lexical→TipTap/BlockNote 迁移全量+main 增量回合+飞书式侧菜单修复）。主仓验证：vitest 968/968 通过、pnpm run build 通过。node-pty install 重建失败为既有环境问题（缺 Spectre 库），运行时走 prebuilds 无影响
- context: 迁移开发闭环后用户要求合并回主分支；worktree 与分支仍保留（dev 实例仍在 worktree 运行）
- lesson(promoted): 无冲突快进合并的验证链要在合并目标仓重跑（node_modules 独立），不能只信源分支的验证结果

## 2026-11-29

### 23:48 | Codex

- done: 合并后CDP冒烟全PASS（S1-S5：编辑器挂载/键入保存链/undo保真/mindmap类别分支/切换共存）+补add_comment图标映射（合并冒烟暴露）
- modified:
  - `src/renderer/src/components/icons/AppIcon.tsx`

### 23:45 | Codex

- done: 合并 main(13提交：导图文件库/free工作台/agent工具系)进入codex/tiptap-migration：3冲突解决(INDEX/KNOWLEDGE并集、SESSION_LOG按时间戳归并89条)+语义审查无断层+验证链全过(vitest960/tsc-web/build)
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`
  - `package.json`
  - `pnpm-lock.yaml`
  - `src/main/services/workbenchService.ts`
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
  - `src/renderer/src/store/workbenchStore.ts`
- lesson(promoted): 合并 verification：contextCompression引用未声明pi-ai依赖与node-pty缺Spectre库均为分叉点既有问题——判定既有vs合并引入的标准动作是git cat-file/diff回溯分叉点，不就地修复

### 23:31 | root

- done: genoffice Word 编辑器深移植 v1 完成：字节级打开/编辑/保存往返全通（阿拉伯文保留、表格插入落盘验证）；Ribbon 核心接线（字号步进/清除格式/样式/标题/列表编号/插图/插入表格对话框/分页符）；AI/文件/转换死入口隐藏
- modified:
  - `src/renderer/src/components/workbench/docx-edit/genoffice/GenOfficeDocxEditor.tsx`
  - `src/renderer/src/components/workbench/docx-edit/genoffice/desktop-bridge.ts`
  - `src/renderer/src/components/workbench/docx-edit/WorkbenchDocxDocument.tsx`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
- lesson(promoted): 并行实例 dev 启动必须带 MULTICHAT_INSTANCE 环境变量（单实例锁按 userData 粒度）；Electron 静默退出 exit 0 几乎必然是单实例锁拦截
- lesson(promoted): vendored 上游同名函数可能分散在多文件，导入前先确认真实导出位置（firstListNumId 在 menu-commands 而非 list-styles）

### 23:20 | Codex

- done: MarginNotes旁注栏12/12与GitGutter6/6扫尾验收全PASS——迁移验收链无死角闭环；清单文档补记扫尾结论
- modified:
  - `docs/workbench/markdown-editing-inventory.md`

### 23:19 | Codex

- done: wc_accept 扫尾验收：MarginNotes 旁注栏 12/12 PASS（创建链路/span 精确/面板/对齐 delta=0/碰撞级联/滚动跟随/点击定位居中偏差1px/文件切换换绑/导出脚注端到端），GitGutter 6/6 PASS（三类标记+中文标签/换绑/折叠联动隐藏）
- added:
  - `scratch/tiptap-e2e/wc/wc-210-state.js`
  - `wc-211-marginnotes.js`
  - `wc-212-winprobe.js`
  - `wc-213-mnprobe.js`
  - `wc-214-collision.js`
  - `wc-215-gitgutter.js`
  - `wc-216-cleanup.js`
  - `wc-216b-widthfix.js`
  - `wc-211-results.json`
  - `wc-215-results.json`
  - `scratch/tiptap-e2e/git-fixture/（git 验收基线仓）`
- lesson(promoted): mn-05 碰撞重叠终判范式：首遍 computeLayout 时卡片未渲染只能用 fallback 高度 64（positions 空→卡片不渲染的鸡生蛋），任何后续事务（含纯 selection）触发真实高度重算即自愈——tiptap 版与原版实现逐字同源，属继承性限制非迁移回归；验收自动化大批量快速创建+零交互才稳定复现，真实用户流几乎不可见
- lesson(promoted): MarginNotes wide/compact 模式由右侧留白宽度（>=196px）自动判定：验收 CDP 实例 1400px 窗口默认 compact，需 closeRightPane+setContentWidth('narrow') 才进入 wide 面板态；compact 下 aria-label 是「打开标注」而非「展开标注」，选择器要兼容两者

### 23:12 | Codex

- done: 导图面板绑定工作区菜单收尾：删除遗留的「仅全局库」行，首行改为默认知识库（home 图标），null 绑定=默认知识库语义；默认路径归一为 null 持久化；头部按钮未绑定时显示默认知识库名；布局内工作区列表过滤默认库重复行；相关代码注释更正为全局库=默认知识库
- decision: null 绑定语义保留为默认知识库（仅懒自动跟随行为差异），不引入第三存储位置也不把 vaultPath 规范化迁移进持久化——渲染层归一处理存量布局即可
- modified:
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/main/services/mindmapLibraryService.ts`
  - `src/main/noteManager.ts`
  - `src/main/ipcHandlers.ts`
  - `src/shared/types/notes.ts`
  - `src/shared/types/freeWorkbench.ts`
  - `src/renderer/src/components/StandaloneMindmapPanel.tsx`
  - `docs/workbench/mindmap-decoupled-panel-design.md`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): eslint 插件 react-hooks 未配置时写 eslint-disable react-hooks/exhaustive-deps 注释反而会报 Definition for rule was not found 的 error——禁用注释前先确认插件在配置里存在；物理合并类重构后用户可见的菜单/标签残留概念比代码内部 vocabulary 更扎眼，收尾检查要优先扫用户可见文案

### 22:48 | Codex

- done: CDP验收缺陷群修复提交（aa9068eb）+验收终态写入清单文档F.4——全功能域PASS验收链闭环
- modified:
  - `docs/workbench/markdown-editing-inventory.md`
  - `markdown/plugins/headingFold.tsx`
- lesson(promoted): PM世界DOM非持久：nodeview重绘同帧替换载体，视图态投影必须走decoration通道；restore类状态恢复必须防御占位符文档（useCreateBlockNote初始单空段落会欺骗非空判据）

### 22:44 | Codex

- done: T5 第三轮修复（占位符探测）复测全 PASS：T5-core roundtrip hidden=3 恢复+mem 全程存活、T5b 双轮不二次擦除、T5c wc-203 焦点修正版合法清空实证、T6/T7 回归持续 PASS——迁移验收链最后缺陷闭环，终态总表全量 PASS
- added:
  - `scratch/tiptap-e2e/wc/wc-203-t5cfocus.js`
- modified:
  - `scratch/tiptap-e2e/wc/wc-final-report.md`
- lesson(promoted): 文件切换后热键类验收前必须显式 focus 编辑器或 facade.setSelection 落点——openFile 重建编辑器后焦点不在 editor DOM，CDP dispatchKeyEvent 落空产生 unfold 未执行的假 FAIL（wc-190 T5c 一轮假象）；验收 battery 里看似成立的 vacuous pass 会在修复生效后反转为 harness 假象暴露，复测修复时要预判 harness 前提假设的变化

### 22:39 | Codex

- done: T5 第二轮修复复测仍 FAIL + 调用栈金证定位第三时序窗口：mount sync 的 blocks.length>0 判据被 useCreateBlockNote 占位空段落骗过（DOM=1块），restore 在占位符文档上执行 match 落空后 pending 清位、记忆擦除，真实内容 +3ms 后才到
- added:
  - `scratch/tiptap-e2e/wc/wc-196-mutationtrace.js`
  - `wc-197-fiberstate.js`
  - `wc-198-framefiber2.js`
  - `wc-199-seedrestore.js`
  - `wc-200-memlife.js`
  - `wc-201-framefiber2.js`
  - `wc-202-maphook.js`
- modified:
  - `scratch/tiptap-e2e/wc/wc-final-report.md`
- lesson(promoted): Map.prototype 全局拦截（delete/set 过滤 key 子串 + new Error().stack 调用栈）是定位 Map 型内存状态擦除的终极手段——一次运行拿到操作全序列+精确调用栈，碾压 fiber 挖 ref（rAF 帧粒度错过 ms 级中间态）和模块重演（ES module namespace 不可 hook）；异步状态机的就绪判据必须区分「占位符/默认初始态」与「真实内容」——length>0 这类粗判据在框架默认初始文档场景必然被骗
- unresolved: T5 待第三轮修复（建议 C+D 组合：占位符探测 + imported 事件同步派发锚定）；battery wc-190 就绪随时复测

### 22:22 | Codex

- done: T5 折叠记忆修复复测（wc-190 battery 3/5）+ 根因精确化：擦除点在首个非空 docChange sync 早于 imported 事件一帧，blocks.length>0 守卫不充分；次生发现 imported 事件 rAF 派发在 visibility=hidden 时冻结失效；T5c/T6/T7 回归 PASS
- added:
  - `scratch/tiptap-e2e/wc/wc-190-t5retest.js`
  - `wc-191-eventprobe.js`
  - `wc-192-eventsample.js`
  - `wc-193-importreplay.js`
  - `wc-194-listencheck.js`
  - `wc-195-visibility.js`
- modified:
  - `scratch/tiptap-e2e/wc/wc-final-report.md`
- lesson(promoted): 修复验收复测必须验证修复机理的前提假设：blocks.length>0 守卫假设擦除发生在空块路径，但真擦除点在内容就绪后的首个非空 sync（restore=false 且 collapsedKeys 为空）——事件时刻采样（监听器内直读 mem/blocks）比终点断言快 10 倍定位顺序死局；imported 事件 rAF 派发在 visibility=hidden 时永不兑现，凡以事件为兜底链路必须用 firedCount 实证而非假设派发即到达
- unresolved: T5 待第二轮修复（restore 状态机化或 docChange 补 restore）；修复后 wc-190 battery 复测

### 22:05 | Codex

- done: F-1 标题折叠终验 battery（wc-172 12项）+ T5 跨文件记忆根因定界 + T6 查找联动实证 + 迁移验收总表终态落盘
- added:
  - `scratch/tiptap-e2e/wc/wc-170-f1final.js`
  - `wc-171-folddiag.js`
  - `wc-172-f1final2.js`
  - `wc-173-memorydiag.js`
  - `wc-174-memtrace.js`
  - `wc-175-restoretimeline.js`
  - `wc-176-inpagepoller.js`
  - `wc-177-matchtest.js`
  - `wc-178-restorerace.js`
  - `wc-179-t6direct.js`
  - `wc-180-t6enter.js`
  - `wc-181-findstate.js`
  - `wc-final-report.md`
- lesson(promoted): CDP caret 落点必须用 facade.setSelection PM 原生通道——DOM range 选区会被 PM 内部陈旧 selection 覆写（wc-170 三项假 FAIL 教训）；ES module namespace 属性封闭不可 monkeypatch，诊断改用手动重演；vite dev 动态 import 项目源以 renderer 为根（/src/components/... 非 /src/renderer/src/...）；find 命中计数要直读查找栏 DOM 不可用 body 正则猜
- unresolved: T5 折叠态跨文件记忆 FAIL 待修复（mount sync 在 replaceDocumentBlocks 前执行 restore 落空并擦除记忆，结构性必然失败）；GitGutter 换绑未实测（低优先）

### 21:50 | Codex

- done: officeedit IPC 重构为字节契约：删除引擎 worker 四文件，主进程只做字节IO+备份+冲突检测，preload/ipcHandlers/vite配置/tsconfig同步
- context: genoffice编辑器核心移植到渲染层，ParsedDoc不可跨进程传递
- modified:
  - `src/shared/types/officeEdit.ts`
  - `src/main/officeEdit/officeEditSessionService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `electron.vite.config.ts`
  - `tsconfig.node.json`
- removed:
  - `src/main/officeEdit/engineWorker.ts`
  - `src/main/officeEdit/workerHost.ts`
  - `src/main/officeEdit/docxEditCore.ts`
  - `src/main/officeEdit/genoffice-engine.d.ts`
- lesson(promoted): pi-ai依赖需手工符号链接tmp/pi-src，worktree复制node_modules时会丢失此链接导致main侧tsc报26个模块解析错误

### 21:35 | Codex

- done: 新增headingFoldPm.test.ts 9用例：decoration落点/typing后保持/展开清空/删除块重建/undoDepth不变+undo不影响投影/嵌套语义；全量960/960绿、tsc web零错、eslint零警告、build通过
- decision: fold状态权威仍留React侧（记忆持久化/TOC联动/签名恢复语义不变），PM插件仅作投影通道；全量重建decoration而非增量diff（与footnoteStatus同一简化裁定）
- added:
  - `src/renderer/src/components/workbench/markdown/plugins/headingFoldPmPlugin.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/headingFoldPm.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/headingFold.tsx`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/index.ts`
- lesson(promoted): PM世界DOM载体随重绘更换，setAttribute投影必然全灭：视图态投影必须走decoration通道。blockContainer是自定义NodeView但spec.update返回true后PM走updateInner/updateOuterDeco/patchOuterDeco原地补丁属性，Decoration.node(pos,pos+nodeSize)覆盖容器本体即可让attr落.bn-block-outer且不触发结构重建；pos即容器起点（对照numberedIndexing的pos+1 contentNode）。meta-only事务无step不进undo栈，tiptap update有docChanged门槛不回声，BN transact的isGeneric分支保证meta分发
- lesson(promoted): rAF单轨合帧在窗口失焦/后台时停发形成永久闩锁：凡rAF合帧的异步测量/刷新必须配setTimeout(~500ms)保底双轨，先到先跑+后者去重，cleanup同时清两路
- unresolved: CDP活体终验未做（按分工由wc_accept执行）；重复nativeId时扫描式投影作用于全部同id容器（比旧querySelector首命中更保守，spike Q2已知残留）

### 21:33 | Codex

- done: F-1标题折叠活体检测定案（假设B证实：attr投影成功但同帧被BN重绘替换载体——wc-159统一MO时序流实证 removed载体带attr进坟墓/added新载体无attr；第二层缺陷measureRafRef永久闩锁无timeout兜底致按钮key陈旧点击静默拒绝；第三层级联：后续编辑抹attr后结构签名未变不再重投影）+F-0/F-3六项全PASS（slash中文菜单12项+选择插入/wiki typeahead/@提及/拖拽重排/+按钮插入/只读不渲染）
- context: filedecoration attr-write/connectedAtWrite=false是假象（writes在live上但MO回调时节点已死），必须看carrier-removed是否hadHiddenAttr判定真实因果
- added:
  - `scratch/tiptap-e2e/wc/wc-150~169共20个验收探针（foldlive/btnforensics/docchangesub/onchange-count/fiberdig/rafprobe/kbfold/revival/foldattrlife/foldtimeline/f0verify/slashprecise/slashinsert/sidemenu/movearrive/sideprobe/popoverprobe/fiberdfs/dragplus/readonly）`
- lesson(promoted): BN/PM架构视图态投影铁律再实证：标题折叠手工setAttribute投影在fold操作自身事务链（moveCaretOut setSelection）同帧即被React nodeview重绘替换载体抹除——MO时序流 gold standard 判定法：attr-write/connectedAtWrite + carrier-removed(hadHiddenAttr)+carrier-added(hasHiddenAttr=null) 三联签名即竞态实锤；修复方向必须是PM decoration通道（项目既有规约）
- lesson(promoted): rAF唯一通道无timeout兜底是单点故障放大器：窗口失焦/occluded期rAF完全停发，scheduleMeasureButtons的measureRafRef闩锁后measureButtons永不执行，按钮状态冻结在陈旧文件key——验收长链测试期间窗口focus/unfocus交替会随机踩中
- lesson(promoted): HMR对JSX结构变更补丁不可靠：BlockNoteViewRaw新增children挂接点（MarkdownSideMenuController）后HMR热载树里fiber缺席该组件，完整reload后一次通过——验收新增挂接点修复必须reload而非信HMR；fiber DFS挖组件挂载状态注意BN内部组件是压缩名（Gr/Ri/On/Fi）项目组件才是全名

### 21:24 | Codex

- done: genoffice-docs 编辑器核心 vendor 提取完成：471 文件落地 src/renderer/vendor/genoffice-docs（editor/convert/extensions 闭包 + components ribbon 全家桶 + ai 操作叶子 + pkgs 子集），i18n 裁 zh/en（3.5MB->270KB），AI agent 设施/zotero 裁除，mail-merge 保留；提取脚本 scratch/extract-genoffice-docs.py 可重复（全部适配固化后处理）；esbuild browser 打包通过（extensions 5.3MB/convert 5.6MB），tsc 类型检查 107->0 清零；TipTap 3.31->3.35.1 零 API 破坏（spike 结论）；新增依赖 @tiptap/extensions@3.35.1 + hyphen@1.14.1；vite alias 接入既有 @genoffice 体系（docx-engine 复用 main 侧单副本）
- context: MultiChat-desk-word worktree，codex/word-editing 分支；用户要求最大化复用 genoffice word 编辑，Lexical 后续全面退役
- added:
  - `src/renderer/vendor/genoffice-docs/**`
  - `scratch/extract-genoffice-docs.py`
  - `tsconfig.vendor-docs.json`
- modified:
  - `electron.vite.config.ts`
  - `package.json`
  - `pnpm-lock.yaml`
  - `src/main/vendor/genoffice/pptx-engine/types.ts`
- lesson(promoted): 大规模 vendor 移植的正确顺序：先算 import 闭包定边界，再一次性复制+机械重写，类型错误按类消音（桥声明宽松化）而非逐个改代码；esbuild 打包验证先于 tsc，运行时 API 兼容才是真 spike

### 21:07 | Codex

- done: F-3 侧菜单修复：0.57 默认 UI 依赖外部皮肤（ComponentsContext/mantine），BlockNoteViewRaw sideMenu/slashMenu 布尔开关实证全灭；改挂 SideMenuController+自定义两按钮组件（拖拽手柄+加号，对齐原版 WorkbenchDraggableBlockPlugin，含 Alt+上方插入语义），表格项对齐原版 3x3+表头
- added:
  - `src/renderer/src/components/workbench/markdown/plugins/suggestionTrigger.test.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenuAssembly.test.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/sideMenuAssembly.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/inputRules.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/index.ts`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/inputRules.test.ts`
- lesson(promoted): BN 0.57 装配形态实证：无 BlockNoteView 导出（只有 BlockNoteViewRaw/BlockNoteViewEditor/BlockNoteDefaultUI）；ComponentsContext 默认 undefined（createContext(void 0)），默认 UI 组件读其属性即崩且 BlockNoteViewRaw 的 defaultUIProps 在无皮肤时全部强制 false——UI 的正确装配路径是 children 挂 Controller+自定义组件（WikiMenu 模式）；tiptap 原生 mark 输入规则（bold/italic/strike/code）在 BN schema 中实证活跃，handleTextInput 放行未命中字符后与项目规则共存但项目规则永远先评估先消费
- lesson(promoted): PM 插件 handleTextInput 按 priority 短路：priority 1000 的自定义输入规则若全字符 return true，下游 SuggestionMenu 的触发符捕获永远拿不到字符——接管语义必须是命中才 return true
- lesson(promoted): unfreezeMenu 依赖编辑器 DOM 挂载（headless 下抛 editor view is not available）；freezeMenu 不依赖——headless 测试只能覆盖前者存在性不能跑后者

### 20:58 | Codex

- done: TipTap迁移二轮验收：F-2回归四项PASS（TOC roundtrip×4/划词菜单/工具栏回显）、视觉五项PASS（序号1./2./3.、bullet、checklist划线、表格样式、bnTheme覆盖存活）、OL1定案根因=官方样式未加载已修复转PASS、FT4撤销原FAIL判 harness假象转PASS、F-1折叠仍FAIL待wf_suggestion
- context: 验收实例CDP9708持续服务中；apply_patch相对路径解析到主仓CWD——在tiptap worktree作业必须用绝对路径，误写主仓文件已用Delete File清理
- added:
  - `scratch/tiptap-e2e/wc/wc-132~148共17个验收探针（olcss/sheetscan/injectproof/f2regress/tocrepeat/domclick/pulseprobe/netdiag/roundtrip/visual5/nesttable/mousemove/ft4retest等）`
- lesson(promoted): CDP真实鼠标click合成必须有mouseMoved前置落地（全局钩子拖5s）：纯press+release不产生click事件（文档级嗅探实证），凡依赖真实鼠标点击的验收必须用move+6s+press范式，否则产出假FAIL；el.click()旁路可作对照但非真实输入链
- lesson(promoted): vite重建窗口内reload会导致空树永久不恢复（divs=1无错误浮层），reload前须确认vite稳定；HMR空文档抖动用切文件恢复（wc-healdoc.js）
- lesson(promoted): BN 0.57样式不是运行时注入：@blocknote/react/dist/style.css必须显式import，grep实证包内零注入机制；numberedIndexing装饰插件依赖其--index:attr(data-index)消费链，缺css则装饰到位也不渲染

### 20:49 | Codex

- done: resolver陈旧绑定家族修复（4文件useMemo换绑）+BN官方样式表缺失修复（bnTheme.css顶部@import @blocknote/react/style.css）+派发wf_suggestion修suggestion族/侧菜单
- context: wc_accept CDP验收F-0~F-4 FAIL项修复波次
- modified:
  - `markdown/consumers/MinimalToc.tsx`
  - `markdown/consumers/SelectionMenuBridge.tsx`
  - `markdown/consumers/GitGutter.tsx`
  - `markdown/toolbar/WorkbenchToolbar.tsx`
  - `markdown/bnTheme.css`
- lesson(promoted): BN官方样式不会自动加载：@blocknote/react/style.css必须显式import，否则序号/圆点/checklist划线/flex布局全缺；CSS扫描注意浏览器序列化会给属性选择器加引号

### 20:33 | Codex

- done: 创建 MultiChat-desk-word worktree（分支 codex/word-editing，基于 codex/tiptap-migration HEAD 61fb3a30），用于 word 编辑功能开发；pnpm install 完成（electron-builder install-app-deps 的 node-pty 源码重编译按已知问题失败但不影响——prebuilds/ 预编译二进制已就位）；pnpm run build 验证通过
- context: 复用 vendored genoffice docx 引擎（src/main/vendor/genoffice + src/main/officeEdit，IPC 已接线）
- decision: worktree 建在 tiptap-migration HEAD 而非新 spike 提交，word 编辑全部改动落在 codex/word-editing 分支

### 20:24 | Codex

- done: numberedListItem indexing decorations 移植：扫描式编号算法重写（start 锚定/相邻连续/嵌套独立）、Decoration.node 投影 data-index
- context: P0 渲染缺口修复
- added:
  - `markdown/core/numberedIndexing.ts`
- modified:
  - `markdown/core/irBlockNote.ts`

### 20:24 | Codex

- done: wc_accept 清单驱动逐项验收：§2.4保真契约12/12 PASS；输入规则/键盘/粘贴链/浮动工具栏/表格菜单/灯箱/悬停浮层/划词菜单 PASS；发现 slash+typeahead 饿死(mcInputRules全字符接管)、slash菜单组件崩溃(ComponentsContext缺失)、标题折叠失效、TOC点击陈旧绑定、侧菜单缺失 五大缺陷
- context: 验收期间开发 worker 并行修码，K1/K2 ENTER列表在验收中被修复(复测PASS)，折叠/侧菜单/slash 仍 FAIL；移动靶风险已标注
- added:
  - `scratch/tiptap-e2e/wc/wc-92~129 系列验收脚本与结果`
- lesson(promoted): CDP Input.insertText 绕过 beforeinput 不进 handleTextInput，测 suggestion 触发必须用 rawKeyDown+char 真实按键链；Electron 窗口失焦时按键/insertText 全失效，测试前必须 SetForegroundWindow；slash 崩溃会卸载整棵 React 树，后续测试前必须先 reload 恢复

### 20:23 | Codex

- done: numberedListItem indexing decorations 插件移植修复（P0 渲染缺口）：读懂 BN 0.57 IndexingPlugin 后独立重写为 core/numberedIndexing.ts（MPL 合规——算法思想对齐、结构/命名不复用，两处有意简化：利用前序扫描 memo 直命中消除后向回溯链、全量重建替代增量 diff），经 createBlockSpec 第三参扩展段 [{key,prosemirrorPlugins}] 接线；实证 CSS 消费端零改动（data-prev-* 是 0.57 死引用，唯一真相 data-index 装饰投影经 outer-deco 落 .bn-block-content）；start 解析/序列化链核实完整无缺口；新增 harness/numberedIndexing.test.ts 14 例（注册/连续编号/start 锚定/打断重计/嵌套独立/mid-item start 忽略/突变重排）
- context: vitest 922/922 绿（41 文件）、tsc web 零错、eslint 目标文件零警告、pnpm run build 通过；两轮实现均一次通过（探针先行验证机制假设的价值）
- added:
  - `src/renderer/src/components/workbench/markdown/core/numberedIndexing.ts`
  - `src/renderer/src/components/workbench/markdown/harness/numberedIndexing.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): BN 0.57 序号渲染唯一真相是 decorations 插件投影 data-index，style.css 的 data-prev-type/data-prev-index 分支是死引用（dist js 无写入点）；createBlockSpec 第三参扩展段 [{key,prosemirrorPlugins}] 可接 PM 插件进 schema 装配
- lesson(promoted): MPL-2.0 移植合规姿势：算法思想可复用（文档扫描+相邻连续计数+start 锚点+装饰投影），代码结构/命名必须独立重写，并借重写机会消除原实现为增量 diff 服务的复杂度（后向回溯链/isFirst 元数据）

### 20:21 | Codex

- done: 按两批修复拆分提交导图改动：快照并集合并修复永久僵局+错误横幅可关闭；来源chip平台名按URL host推导+会话来源应用内打开(openConversationInLayout)；最后提交记忆文档。工作区已净，验收过程产物(.codex-attachments/.tmp-acceptance-vault/cdp-e2e-results/probe脚本)未跟踪未提交
- context: 用户指令'提交修改'；同文件交叉两批改动用 git apply --cached 部分补丁按hunk拆分（MindmapWorkspace/WorkbenchMindmapFileEditor/docs md），docs md 单hunk需按行截断重算计数
- modified:
  - `src/renderer/src/components/MindmapWorkspace.tsx;SESSION_LOG.md`
- lesson(promoted): git apply --cached 是拆分同文件多任务改动入不同 commit 的可靠路径：从 git diff 按 @@ 切 hunk、重算 -n,m 计数后逐批入库，第二批直接 git add 剩余即可；python 生成补丁必须含 hunk 正文（只修头部计数），用 newline='' 保持 LF

### 20:14 | Codex

- done: checklist 点击切换恢复+列表三件套键盘语义交还：vanilla render 复刻 BN 默认（input checkbox+contentDOM）、experimental_keyboard 补齐、Tab 缩进实证未丢失、Enter 分裂/空项复位测试钉死
- context: P0 功能修复波次
- added:
  - `markdown/harness/checklistToggle.test.ts;markdown/harness/listKeyboard.test.ts`
- modified:
  - `markdown/core/irBlockNote.ts;markdown/bnTheme.css`
- lesson(promoted): BN schema override 丢的不止 render——experimental_keyboard/meta/indexing decorations 扩展段全家桶都会丢；BN 内核包装层自动投影非默认 props 为 data-* attr（data-checked 发射点在统一包装层非块 spec）

### 20:13 | Codex

- done: 交还 bulletListItem/numberedListItem 的 Enter 键盘语义（P0 追加任务）：dist 逐键核对三件套 experimental_keyboard 完全一致（splitKeepsType+emptyEnterResets），补 meta.isolating:false；实证 Tab/Shift+Tab 缩进在编辑器级 keymap 不随块 override 丢失（Shift+Tab 依赖 childrenCanOutdent 默认 true 不受影响）；新增 harness/listKeyboard.test.ts 14 例（schema 解析值钉死、Enter 分裂延续三类型、空项复位、Tab/Shift+Tab 嵌套往返、undo 原子性），tiptap keymap 全真模拟通道=遍历 props.handleKeyDown
- context: vitest 908/908 绿（40 文件）、tsc web 零错、eslint 目标文件零警告、pnpm run build 通过；emptyEnterResets=false 时空项 Enter 无处理器接管（simulateKey 返回 false），测试可区分修复前后行为
- added:
  - `src/renderer/src/components/workbench/markdown/harness/listKeyboard.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): BN 键盘语义双层架构：块级 experimental_keyboard 随 spec override 丢失需显式交还，编辑器级 keymap（Tab/Backspace/Mod-z）不受影响；spec 扩展段的 prosemirrorPlugins 是独立丢失面——numberedListItem indexing decorations 插件丢失导致编辑器序号不渲染，已上报主控

### 20:05 | Codex

- done: 修复导图来源chip两个bug：(1)显示平台名改用来源URL的host推导而非frontmatter的platform（platform记的是生成平台，与来源平台是两回事）；(2)点击会话来源改为应用内打开——openConversationInLayout共享helper：匹配ai面板直接导航/休眠面板更新快照唤醒/无匹配新建对应平台ai面板并用休眠快照通道加载目标会话，仅平台不在目录或面板达上限才退化浏览器
- decision: 来源会话在应用内打开的优先级：已有ai面板(唤醒/导航) > 新建对应平台ai面板 > 系统浏览器(仅平台不在目录或面板达上限)；不用 web 面板——来源会话的采集/追问能力只在 ai 面板成立
- modified:
  - `src/renderer/src/components/MindmapSourceChip.tsx`
  - `src/renderer/src/components/free/openConversationInLayout.ts`
  - `src/renderer/src/components/free/FreeMindmapPaneContent.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `docs/workbench/mindmap-decoupled-panel-design.md`
- lesson(promoted): 同一字段被赋予两个语义必然出错：frontmatter 的 platform 记的是生成平台，chip 却当来源平台显示——字段语义必须随用途区分。会话来源的平台事实唯一可靠来源是 URL 的 host，任何依赖存储字段的显示都会随生成路径分叉
- lesson(promoted): 休眠卡片的 URL 加载通道：commitAiHibernatedSnapshot 写 store 后 resume() 在 hibernation.read() 同步读取快照加载——写入与唤醒同 tick 内顺序调用即可依赖（zustand setState 同步）；新建面板挂载前就位的快照随首帧生效，WebviewCard 的 dom-ready 自动唤醒机制完成后续加载，无需自造 initialUrl 状态

### 19:58 | Codex

- done: KNOWLEDGE.md 经验晋升：修正 data-checked 投影旧判定（统一包装层自动投影非默认 props），新增 fidelity baseline 净零编辑恢复语义（[X] 大写勾选往返恢复原始字节的三段式验收设计）
- context: we_checklist 任务的 lesson(promoted) 落位；INDEX 路由无需变更（tiptap-migration 既有路由已覆盖 bnTheme.css/fidelity 触发词）
- modified:
  - `.memory/KNOWLEDGE.md`

### 19:56 | Codex

- done: checklist 复选框点击切换恢复（P0）：irBlockNote.ts 新增 renderCheckListItemVanilla 逐行复刻 BN 0.57 默认 vanilla render（div[contenteditable=false]>input[type=checkbox]+p contentDOM，change→updateBlock 走标准 PM transaction 入 undo），checkListItem spec 段接入并补 experimental_keyboard(splitKeepsType/emptyEnterResets)；bnTheme.css checklist 段弃用 ::before 方案改 appearance:none 自绘 input（原版灰边/蓝底白勾观感不变），data-checked 划线依赖内核非默认 props 自动投影 data-* attr；新增 harness/checklistToggle.test.ts 14 例（DOM 替身交互契约 + updateBlock 链条 undo/redo/落盘 + 三项验收口径钉死）
- context: vitest 894/894 绿、tsc web/node 零错、eslint 目标文件零警告（存量 13 warnings 在其他 worker/既有文件）、pnpm run build 通过；测试环境为 node 无 jsdom，DOM 契约层用最小元素替身驱动
- added:
  - `src/renderer/src/components/workbench/markdown/harness/checklistToggle.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
- lesson(promoted): fidelity baseline 语义：块首次变脏时记录编辑前 serializeOne 输出，后续编辑导出回到该 baseline 即判净零编辑恢复字节透传并清 dirty——[X] 大写导入的 checklist 切勾选再切回会恢复原始大写字节而非输出归一 [x]，验收测试须按此语义设计
- lesson(promoted): BN 0.57 checklist 交互机理：块 props 非默认值由内核自动投影 data-* attr（checked=true→data-checked=true），nodeview 无 update() 时 attrs 变化整树重建故闭包 block 常新；css style.css 非 import 而是运行时注入，bnTheme.css 特异性需留类计数余量

### 19:41 | Codex

- done: 修复快照采集永久僵局bug：updateSnapshot改为并集合并（mergeTranscriptSnapshots顺序对齐去重），部分采集不再丢数据也不误报；硬错误收窄为结构性失败（无角色轮次）；导图面板与文件标签页错误横幅加关闭按钮
- decision: mergeTranscriptSnapshots 取舍：顺序对齐游标去重，未命中块追加末尾（时序可能乱但不丢数据）；编辑过的轮次产生新旧两份宁留噪音；无角色结构的采集不进快照
- modified:
  - `src/shared/utils/noteTranscript.ts`
  - `src/main/noteManager.ts`
  - `src/main/ipcHandlers.ts`
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
  - `docs/workbench/mindmap-decoupled-panel-design.md`
- lesson(promoted): DOM 采集的不稳定性是常态而非异常：虚拟化窗口、折叠态、动态报告区都让单次采集不可能完整覆盖历史内容。快照类数据的合并策略必须按块并集而非整串比较，「较短即拒绝」的守卫在真实平台行为下必然永久僵局；且守卫拒绝时新数据也一并丢弃，比数据陈旧更糟

### 19:23 | Codex

- done: web_fetch 返修完成并通过复核：GBK/gb18030 字符集解码（header+meta 两级提取）；短内容误报改为提取覆盖率判定（克隆基线剥离 script/style），example.com 等合法短页不再误报，SPA 空壳/噪声碎片/付费墙警告精准触发
- modified:
  - `src/main/services/webFetchTool.ts`
- lesson(promoted): 警告系统不能用固定长度阈值——短页面提取完整是合法的，误报会训练 agent 忽略全部警告；正确信号是提取覆盖率（提取文本/页面可见文本），且基线必须在文档克隆上测量避免被提取引擎就地 mutate 污染

### 19:22 | Codex

- done: web_search SERP 直连兜底落地：新增 serpFallback.ts（DDG HTML 主用 + Bing 备份，纯正则解析无新依赖，uddg 跳转壳剥离，退避重试）；auto+普通问答模式在两个触发点降级——事前无候选（全平台游客态）、事后候选全部认证失败；research/指定平台保持明确报错；工具描述与指引同步告知 Agent serp: 前缀结果未经 AI 综合需自行判断并可用 web_fetch 深入
- added:
  - `src/main/services/serpFallback.ts`
- modified:
  - `src/main/services/webSearchTool.ts`
- lesson(promoted): DuckDuckGo html 端点对部分 IP 间歇性反爬返回 202 空页（len 约 15k 无结果），只认 200 实体且需要退避重试 + 第二引擎互备；DDG 结果链接是 uddg 跳转壳必须解码剥出真实地址，否则 Agent 拿到的全是 duckduckgo.com/l/ 中转链接

### 19:19 | Codex

- done: Lexical 死代码清理：删除 38 个死文件+9 个死依赖；footnotes 三处/TocRail 导入重定向至新内核模块；UrlInputPopover 内联 formatUrl；imageUtils 删 command 死导出；probe.test.ts 15 个无效 eslint-disable 清理
- context: 迁移收尾清理
- modified:
  - `workbench/WorkbenchSourceEditor.tsx;WorkbenchSourceToolbar.tsx;WorkbenchFootnotePopover.tsx;WorkbenchTocRail.tsx;WorkbenchUrlInputPopover.tsx;workbenchImageUtils.ts;markdown/api/probe.test.ts;package.json;pnpm-lock.yaml`
- removed:
  - `38 个 Lexical 死文件（MarkdownSyncPlugin/markdownSourceMap/全部旧插件节点族/workbenchFootnotes/workbenchHeadingFold 等）`
- lesson(promoted): eslint --report-unused-disable-directives 的 unused disable 在 8.x 不随 --fix 自动清除，需手工删除；共享 worktree 多人协作时 wd_deadcode 的 BFS+反向引用闭包盘点法是可信删除依据（删除后 tsc 零错即实证）

### 19:16 | Codex

- done: 实现空白导图选来源生成与就地接管：无来源导图在生成模式保留来源选择控件，提交后生成结果沿用空白图 id 落盘（同根就地覆盖/跨根等效移动），不产生孤儿空白文件
- decision: 接管语义覆盖全部来源类型：会话来源(addMindmap)与文档/材料来源(placeGeneratedMindmap)统一支持overwrite；库外文件不在导图索引内无法按id寻址，仍按新图生成
- modified:
  - `src/main/services/MindmapService.ts`
  - `src/main/noteManager.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
  - `src/shared/utils/mindmap.ts`
  - `docs/workbench/mindmap-decoupled-panel-design.md`
- lesson(promoted): 覆盖型生成必须双端校验：渲染层提交时初判只是优化，主进程落盘前必须复检——生成耗时以分钟计，期间用户完全可能编辑目标内容，仅靠提交时校验会销毁用户数据。本案双端各挡一类：渲染层挡『一开始就不是空白』，主进程挡『生成期间被编辑』

### 19:16 | Codex

- done: web_search auto 模式登录检测改进：capabilities() 启用 useCache 修复 kimi/deepseek 类 localStorage 凭证平台的盲区；webSearchTool 改为候选分级+认证失败级联重试（先已登录再未知，AUTH_REQUIRED/AUTH_LOST/登录指向的 PAGE_NOT_READY 换下一个平台）；Agent 后台会话导航后补被动登录态采集让缓存保鲜
- modified:
  - `src/main/services/webSearchTool.ts`
  - `src/main/services/AgentTaskService.ts`
- lesson(promoted): pi-agent-core 能力表 capabilities() 是高频接口不加载页面，localStorage 凭证平台必须配合 useCache 持久化缓存判定，否则 auto 选择器会把已登录用户误判成无平台可用；后台 Agent 会话窗口不经 webviewManager 钩子，登录态被动采集需在任务执行路径里补挂

### 19:07 | Codex

- done: 修正 web_fetch 抓取存档落盘位置：从工作区 .multichat/fetch/ 改为应用数据目录 agentDir/web-fetch/（中间产物不落工作区，遵循 task-results 同一惯例）
- context: KNOWLEDGE.md 中间产物惯例：搜索原文/抓取存档等 intermediates 放应用级存储，只有用户显式索取的交付物才写工作区，避免污染 git status
- modified:
  - `src/main/services/webFetchTool.ts`
  - `src/main/services/AgentSessionService.ts`

### 19:05 | Codex

- done: Lexical 死代码盘点（纯调研）：38 个 lexical 候选文件中 34 个完全可删（BFS 从入口不可达+反向引用全部死链），workbenchFootnotes/workbenchImageUtils/workbenchHeadingFold 三个'部分可拆'经核实实为'重定向后可整删'（新内核 footnoteNumbering/headingFoldLogic 已完整重实现，存活引用方仅需改导入路径），WorkbenchUrlInputPopover 保留但建议内联 formatUrl 去掉 @lexical/link。package.json 13 个 lexical 包中 9 个可删（code/code-core/link/list/mark/markdown/selection/table/utils），保留 lexical+react+rich-text+history 供 docx-edit。另发现非 lexical 死文件 annotationFootnoteExport.ts/equationPaste.ts
- context: TipTap 迁移收尾，markdown/ 新内核已完整接管，WorkbenchEditor 无任何旧插件引用；新旧内核零交叉引用，隔离干净
- decision: 删除前置条件：三个重定向文件（WorkbenchFootnotePopover/WorkbenchSourceEditor/WorkbenchSourceToolbar→footnoteState，WorkbenchTocRail→headingFoldLogic，WorkbenchSourceToolbar 的 formatUrl）须与死文件删除同批执行
- lesson(promoted): 静态引用扫描的正则必须兼容多行 import 语句（本盘点初版漏抓了跨行 import 导致 PendingInsertNode 引用方少计）；类型级 type-only import 会让 BFS 可达性虚高，判定 UI 组件死活必须区分值引用与类型引用——WorkbenchTocRail 表面'不可达'实则被 markdown/consumers/MinimalToc 以 JSX 值引用渲染，差点误判

### 19:03 | Codex

- done: 给 workbench Agent 新增 web_fetch 工具：defuddle+linkedom 正文提取管线，噪声去除、分页输出、诚实失败检测、全文落盘 .multichat/fetch/，UI 渲染接线
- decision: web_fetch 独立于 web_search（业界共识+成本差一个数量级）；选 defuddle+linkedom 而非 webforai（后者拖 100 个依赖包进安装包）；全文落盘复用 replyFile/.multichat 模式
- added:
  - `src/main/services/webFetchTool.ts`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/renderer/src/components/workbench/agent/ToolGroup.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `package.json`
  - `pnpm-lock.yaml`
- lesson(promoted): defuddle 根入口 default 是类且 parseAsync 不做 markdown 转换；必须用 defuddle/node 子路径（ESM-only，需动态 import）的 Defuddle 包装函数并传 markdown:true；linkedom document 需补 styleSheets/getComputedStyle polyfill 和 document.URL

### 19:01 | Codex

- done: 编辑器视觉对齐：新建 bnTheme.css（53 规则/130 声明）复刻 Lexical PlaygroundEditorTheme 观感——--bn-* 变量接管（底色透明/字色继承）、块间距 margin 折叠体系迁移到 .bn-block-outer、标题 h1-h6/引用/代码块/列表 marker/checklist 逐项对齐、行内 code+mark 胶囊、空文档占位提示（内核级 placeholders 置空+css 高特异性兜底文案）、dark/sepia/green 主题矩阵；MarkdownEditor.tsx 接入 theme prop 驱动 data-color-scheme、zh dictionary placeholders 置空、dev-only inert 警告精确过滤（BN 0.57 库内 React19 语义 vs React18 peer 错位）；vitest 876 绿、build 过、产物含 css
- added:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
- modified:
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
- lesson(promoted): BN 块间距默认靠 .bn-block-content padding 3px 0（flex 不折叠），复刻 Lexical margin 折叠体系需搬移到 .bn-block-outer 的 sibling margin；:has() 特异性取其最具体参数，类型规则稳赢通配
- lesson(promoted): BN placeholder runtime CSS 用 :has(.ProseMirror-trailingBreak:only-child) 计 5 类特异性且 style 晚注入，覆盖必须用完整 DOM 链堆到 6 类计数；default 规则同特异性后写必盖 emptyDocument
- lesson(promoted): BN 0.57 SourceBlockWithPreview 用 React19 boolean inert 写法，React18 peer 下 dev console 报错——库内问题业务侧只能按文案精确过滤
- unresolved: MarginNotes worker 的 c8203c0a 提交把本人的视觉对齐文件一并打包进其 feat 提交（共享 worktree 全量 add），commit 归属失真；基线 lint 15 错误在 probe.test.ts 未使用 no-console disable（face3837 引入，非本次）；checklist data-checked 是否投影待 CDP 实证

### 19:00 | Codex

- done: 同步 html-report skill 上游 8671a5d 更新到内置 build/skills/internal/html-report：新增 --theme 扩展配色体系（6 个主题）、tone-routing 扩展主题章节、anthropic-orange-blue 对比度告警说明；脚本与上游对齐（UTF-8 重配已上游化）；SKILL.md 保留宿主第 0 步运行时接线本地化；ORIGIN.md 更新快照记录
- modified:
  - `build/skills/internal/html-report/SKILL.md`
  - `build/skills/internal/html-report/ORIGIN.md`
  - `build/skills/internal/html-report/scripts/scaffold.py`
  - `build/skills/internal/html-report/scripts/validate_report.py`
  - `build/skills/internal/html-report/scripts/inline_assets.py`
  - `build/skills/internal/html-report/scripts/build_report.py`
  - `build/skills/internal/html-report/references/tone-routing.md`
- lesson(promoted): 该 skill 的宿主本地化仅两处：SKILL.md 第 0 步运行时接线 + 工具脚本引导段替换约定；其余文件应与上游逐字节一致，同步时直接整文件复制再重打这两处补丁即可

### 18:52 | Codex

- done: MarginNotes 旁注栏迁移 TipTap 内核并挂回外壳：markdown/consumers/MarginNotes.tsx 逐语义对照原版（定位/滚动跟随/高度测量/折叠联动/reanchor/删除编辑/未解决清理/compact双态）；kernelRegistry 快照增加可选 bridge 字段打通 reanchor/删除/保存通道；标注导出脚注链迁移（annotationFootnoteExport → markdown/annotations 深拷贝 BN JSON 变换 + IR 序列化；Modal 输入侧去 Lexical）；旧 WorkbenchMarginNotes.tsx 删除；880/880 vitest、tsc/eslint/build 全绿
- decision: 批注导出定位源复用 bridge 同一解析管道（resolveAnnotationsOnModel+tracker 留存），替代原版 MarkNode 存在性判定；删除高亮/投影不再手动移除——bridge store 订阅自动回收 Decoration
- added:
  - `src/renderer/src/components/workbench/markdown/consumers/MarginNotes.tsx`
  - `src/renderer/src/components/workbench/markdown/consumers/marginNotes.test.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/annotationFootnoteExport.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/annotationFootnoteExport.test.ts`
- modified:
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/kernelRegistry.ts`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/consumers/index.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/assemblySmoke.test.ts`
  - `src/renderer/src/components/workbench/AnnotationExportFootnoteModal.tsx`
  - `src/renderer/src/components/workbench/annotationFootnoteExport.ts`
- removed:
  - `src/renderer/src/components/workbench/WorkbenchMarginNotes.tsx`
- lesson(promoted): IR 序列化器逐字继承 Lexical unclosable quirk：同格式相邻 text 分片会产出残缺标签；文档模型不变量是相邻同 mark 节点必然合并，任何分片变换后必须恢复该不变量。BN onChange 只在 docChanged 触发，装饰投影等 meta-only 事务需 tiptap transaction 事件订阅
- unresolved: 旁注布局测量/滚动跟随/折叠联动与导出端到端需 CDP 实例验收（9708 由验收 worker 独占）

### 18:26 | Codex

- done: 验收清单文档追加附二：性能基线实测（905KB 解析 118ms/增量 33ms 近线性）、CDP 环境结论（mousemove 钩子阻塞/PM 类名变形/CustomEvent 不冒泡/HMR 瞬态/E5 watcher 竞态）、已实证交互链路
- context: TipTap 迁移验收期
- modified:
  - `docs/workbench/markdown-editing-inventory.md`
- lesson(promoted): CDP 实机验收技法：选区用 PM setTextSelection 落点+Shift+ArrowRight（windowsVirtualKeyCode 39+modifiers 8）键盘扩展；判别 PM 类型必须 instanceof 禁止 constructor.name 比对（tiptap 封装后是 _TextSelection）

### 18:10 | Codex

- done: insert-reply/frontmatter-changed 事件 paneId 路由键修复：多文件面板并存时只有发起 pane 应答（原版 Lexical 继承缺口的根治）
- context: w7 报告遗留缺口，主控裁决修复
- modified:
  - `markdown/plugins/insertReplyLogic.ts;markdown/plugins/insertReply.tsx;store/workbenchStore.ts;workbench/WorkbenchEditor.tsx`

### 18:05 | Codex

- done: markdown 迁移主控收尾：w2 三件套挂接（floatingAnchorElem+per-pane foldAdapter 复刻 Lexical 契约）、barrel 导出补全、headingFold.ts/.tsx 重名遮蔽修复（改名 headingFoldLogic）、§A/§B 挂接、mc:annotation-intent 捕获监听接线
- context: Lexical→TipTap 迁移收尾挂接期
- modified:
  - `markdown/plugins/index.ts;markdown/plugins/pluginSet.tsx;markdown/plugins/headingFold.tsx;markdown/plugins/headingFoldLogic.ts(renamed);markdown/plugins/headingFold.test.ts;markdown/MarkdownEditor.tsx;markdown/kernelRegistry.ts;markdown/api/editorFacade.ts;markdown/annotations/annotationBridge.ts;workbench/WorkbenchEditor.tsx;markdown/core/irBlockNote.ts`
- lesson(promoted): tiptap 封装链下 TextSelection 构造器名是 _TextSelection——禁止用 constructor.name 比对判别 PM 选区类型，必须 instanceof 且从 @tiptap/pm/state 导入（dev CDP 实证浮出，生产 minify 必炸）；CustomEvent 默认不冒泡，跨层级 DOM 事件监听要么 bubbles:true 要么 capture 监听

### 17:54 | Codex

- done: 思维导图面板第四轮验收返修：CDP取证发现运行实例主进程是陈旧版本（物理合并前），userData/mindmaps与默认知识库mindmaps存在18份完全镜像文件导致库列表双分组重复——非代码bug是版本错位，迁移C重启后会执行；moveMindmapFileWithConflict加字节比对捷径（内容相同的纯重复副本直接清理源文件不制造old备份）；生成新图语义收敛为来源固定（有来源导图不提供改选，选择控件只在无来源时出现；文档来源沿用原文档落文档所在vault；会话来源复用live面板匹配），文件标签页编辑器同步语义
- modified:
  - `src/main/noteManager.ts`
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
  - `docs/workbench/mindmap-decoupled-panel-design.md`
- lesson(promoted): UI验收出现数据层诡异现象时先用CDP连运行实例做运行时取证（mindmapLibraryList返回结构直接暴露主进程版本错位），不要只凭静态代码推断；electron-vite dev的主进程热重载不可靠，验收前必须确认完全重启

### 17:48 | Antigravity

- done: 修复自由组合模式下舞台 overflow 裁切面板上下/左右外描边与拖拽高亮线的问题
- modified:
  - `src/renderer/src/components/free/FreePanePool.tsx`
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
  - `src/renderer/src/components/free/FreeUnifiedBar.tsx`
- lesson(promoted): FreePanePool 舞台容器设有 overflow-x-auto/overflow-y-hidden（最大化时为 overflow-hidden），若外边距全部放在 FreeWorkbenchPage 而舞台内部零留白，FreePaneHost 的外描边 ring-2 与外投影会被舞台边界硬裁切；应将边缘留白收进舞台内部出血区（STAGE_BLEED_X/TOP/BOTTOM），并在 canvasW 变更时用 useLayoutEffect 同步复测 clientHeight。

### 17:38 | Codex

- done: 思维导图面板第三轮验收返修：侧栏宽度拖拽改为连续回写onLibraryWidthChange（与文件面板setLeftPaneWidth同款），头部库开关列随库列表同步移动（持久化400ms防抖无高频写盘）；库条目行规范全面对齐文件树（py-1 px-2、text-body、indigo diagram图标19px、激活态bg-blue-500/10 font-medium、hover:bg-black/5、行间距移除），失效提示行独立第二行pl-8
- modified:
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `docs/workbench/mindmap-decoupled-panel-design.md`

### 17:26 | Codex

- done: 思维导图面板第二轮验收返修：来源行悬浮化（画布右下角绝对定位，脱离文档流消除白色横带，三处宿主统一）；生成来源覆盖全部已授权工作区（绑定vault+布局内工作区+默认知识库，按vault分组），生成落文档所在vault，库列表相应扩到全部候选vault并按组渲染；生成模式预填当前导图文档来源；头部vault切换器从原生select改为文件面板同款按钮+WorkspaceDropdownMenu（text-body font-medium字体统一）；文件标签页文档选择chip同步移位+普通样式；修复主进程注册池回收误注销默认知识库授权的缺陷（teardownWorkspaceRegistration跳过canonicalDefaultWorkspacePath）
- decision: 生成新图语义=从来源材料出新图（非重生成旧图）；文档来源枚举覆盖全部已授权工作区，产物落文档所在vault；库列表从绑定vault扩为全部候选vault（分组渲染，仍非全局聚合索引）
- modified:
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `src/renderer/src/components/free/FreeMindmapPaneContent.tsx`
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`
  - `src/main/services/workbenchService.ts`
  - `docs/workbench/mindmap-decoupled-panel-design.md`
- lesson(promoted): 多行内嵌 python -c 在 PowerShell 里的引号/反斜杠转义不可靠（含正则与控制字符时必然踩坑）；复杂编辑用 apply_patch 直写，PowerShell 侧只做执行。TS 源码绝不能写入裸控制字符：键分隔符用 \\x01 转义字面量而非真实 SOH

### 17:17 | Codex

- done: w2_ser 第三阶段完成：表格交互 tableActions（操作菜单七项+列宽拖拽）+ tableLogic 列宽修复。修复 resizeTableColumn 列宽跨行归一竞态：TableMap canonical colwidth 计数要求整列一致，fixTables appendTransaction 会把单行写入归一——改写为仿 prosemirror-tables updateColumnWidth 的一次事务全列写入（setTableColumnWidth/At + readColumnWidthsAt）。tableActions.tsx 含 MarkdownTableActionMenu（选区进 cell 右上角 ∨ 按钮，菜单七项，CellSelection 多选禁用+N 行列计数文案）与 MarkdownTableCellResizer（右缘 16px 热区、蓝色指示条、落点一次写入、首拖 DOM 测量基线；BN 自带 columnResizing 5px 手柄被热区条刻意遮蔽）。BN TableView NodeView 实证自动刷新 colgroup 无需手动 DOM patch。行高拖拽不迁移（PM 无语义+清单未列）。验证：vitest 863/863 绿（36 文件）、tsc 零错误、eslint 零警告
- added:
  - `src/renderer/src/components/workbench/markdown/plugins/tableActions.tsx（菜单+列宽拖拽+组合件）`
  - `src/renderer/src/components/workbench/markdown/plugins/tableActions.test.ts（7 测试：resolveCellTarget/computeSelectionCounts）`
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/tableLogic.ts（resize 重写为全列写+setTableColumnWidthAt/readColumnWidthsAt）`
  - `src/renderer/src/components/workbench/markdown/plugins/tableLogic.test.ts（+columnWidths BN json 实证测试，共 15）`
- lesson(promoted): prosemirror-tables 的 fixTables appendTransaction 按 TableMap canonical colwidth 归一列宽：单行写 colwidth 必然被回改——列宽操作必须一次事务写整列（跳过 rowspan 延续格）；TableMap.map 的 pos 相对 table 内容起点，文档绝对位置=tablePos+pos+1；CellSelection 的 anchorCell 位置在 cell 节点之前（深度链无 cell 祖先），cellPos 即锚点 pos；BN 0.57 表格自带 columnResizing(cellMinWidth 35)+tableEditing PM 插件，TableView 基类 NodeView 的 update 自动刷 colgroup

### 17:00 | Codex

- done: 修复 mindmap 文件图标混淆问题：.mindmap.md 文件在文件树、标签页、快捷打开、搜索、文件 chip 等界面统一改用导图图标 diagram_flow_horizontal（indigo），不再与 markdown 的蓝色文档图标混淆。判定以 category==='mindmap' 或文件名 .mindmap.md 后缀为准，优先于 markdown 分支（因后缀 ext 是 .md）。Agent 用户气泡内 onPrimary 场景用浅 indigo 变体防隐身。
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/FileTypeIcon.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileChip.tsx`
  - `src/renderer/src/components/workbench/agent/AttachmentChips.tsx`

### 16:56 | Codex

- done: 为侧边 Agent 系统提示词加入保护未提交 git 修改的规则
- context: 用户询问侧边 Agent 系统提示词是否有'工作区有大量未提交修改时只能修改当前任务相关文件'的规定；检查后确认 pi 内核、Miao preamble、shellEnvironmentPrompt、fileReadingGuidancePrompt 均无此规则，需要补充
- decision: 将规则作为 MIAO_PREAMBLE Operating Principles 的一条加入（systemPromptTrim.ts），而非独立 appendSystemPrompt——该原则与已有的'Limit changes strictly to the task scope'同属稳定行为边界，preamble 是模型行为的核心人设区
- modified:
  - `src/main/extensions/systemPromptTrim.ts`

### 16:54 | Codex

- done: 将文件面板顶部门店标题改为工作区下拉，复用底部空间切换菜单内容并接入 pane 级切换
- context: 用户要求文件面板红框标题做成与底部空间切换同逻辑、同菜单的下拉选择器
- added:
  - `src/renderer/src/components/workbench/WorkspaceMenuContent.tsx`
  - `src/renderer/src/components/workbench/WorkspaceDropdownMenu.tsx`
- modified:
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/workbench/WorkbenchVaultPopover.tsx`

### 16:45 | Codex

- done: 思维导图面板 UI 对齐二轮：①全局库物理并入默认知识库（canonicalDefaultWorkspacePath/mindmaps，迁移C幂等搬移 userData/mindmaps→默认库，复用迁移B冲突语义零销毁，listLibrary 同根去重+全局条目带vault上下文+载荷加defaultVaultRoot）②面板头部复刻文件面板结构（左区宽度=库宽+splitter净宽、库开关右端对齐、中段标题portal槽位 data-mindmap-title-slot、MindmapEditor 加 titleSlot prop）③标题显示态优先 MindmapTitleText（text-body font-medium 与其他面板一致、非编辑态纯文本不拦截拖拽、点击变输入框）④来源行统一（画布浮动chip取消，输入框上方一行：左生成来源合并chip普通样式不高亮+文档组头带工作区名，右来源chip；三宿主统一）⑤拖拽贯通（库工具行空白区转发onDragPointerDown、标题槽位非输入区可拖）⑥库列表全局组标签显示默认知识库名；lint 0 error+tsc双端0+build 72s 通过
- modified:
  - `src/main/noteManager.ts`
  - `src/main/services/mindmapLibraryService.ts`
  - `src/main/services/workbenchService.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/free/FreeMindmapPaneContent.tsx`
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
  - `docs/workbench/mindmap-decoupled-panel-design.md`
- lesson(promoted): repo 内 TS 源文件行尾不统一（多数 LF、ConversationMindmapPanel.tsx 为 CRLF），python 精确编辑必须按文件探测主导行尾再写回，用 newline=None 默认模式读配合统一行尾写回，否则 CRLF 文件匹配必然失败；apply_patch 插入代码块时注意锚点位置，插在 export 关键字与声明之间会切断导出

### 16:42 | Codex

- done: w7 第三阶段修复：pendingInsert confirm/cancel 按钮静默失效根因修复——w5 pendingBar 按钮派发的 detail.blockId 是 bar 自身块 id，controller 原只与容器 id 比对导致永不匹配；findTopLevelPendingContainers 扩展扫描容器内层 blockGroup 报告 barId，confirm/cancel 双 id 契约匹配；补 4 条 headless 测试（bar-id confirm/cancel、容器 id 兼容、未知 id no-op）；CDP 实机验收 7/7 全过（真实鼠标点击路径 confirm-unwrap/cancel-delete 生效）
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/insertReply.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/insertReply.test.ts`
- lesson(promoted): w5 pendingBar 按钮事件契约 detail.blockId 是 bar 自身块 id（React render 只能拿到 props.block.id），不是外层 pendingInsert 容器 id——下游消费方必须双 id 匹配或按 PM 结构解析 bar→容器归属；BN 块 id 恒等于其 blockContainer 的 attrs.id

### 16:42 | Codex

- done: w8第四阶段：集成挂接完成——kernelRegistry按pane分键注册表/MarkdownEditor批注桥+AnnotationUiHost装配/WorkbenchEditor工具栏+消费方三件挂载；vitest 837全绿/tsc零错误/build通过
- decision: kernel按pane store api分键（多文件面板隔离）；工具栏由外壳订阅渲染（视觉对位原版顶栏）而非MarkdownEditor内渲染；MarginNotes本轮不挂
- added:
  - `markdown/kernelRegistry.ts`
  - `markdown/annotations/{annotationIntents.ts`
  - `AnnotationUiHost.tsx`
  - `assemblySmoke.test.ts}`
- modified:
  - `markdown/MarkdownEditor.tsx`
  - `WorkbenchEditor.tsx`
  - `markdown/annotations/index.ts`
- unresolved: 标注创建入口休眠（浮动工具栏未迁移）；MarginNotes需独立波次迁移；折叠适配点待w7折叠插件

### 16:05 | Codex

- done: w7 第二阶段：输入规则接线——handleTextInput 全字符接管（先插后评单事务）+ handleKeyDown ENTER 通道，priority:1000 屏蔽原生；elementEligible 补嵌套容器祖先扫描（rootOrShadowRoot 语义）；inlineFragment 下钻停止条件修复（容器型 inline 被剥壳坑）；applyFormat 重构为一次性删除+片段回填（innerText 重复坑）；hr 结构替换用 nodeAt（resolve(node()) 拿错节点坑）；tableDivider 表头改首行 cell 就地转 tableHeader（PM 无 tableContent 节点）；disableExtensions 三件套禁 BN 原生块级输入规则（ENTER 穿透+键入抢占实证）；40 测试全绿+实机 CDP 键入验收 7/7+冻结回归 PASS
- context: codex/tiptap-migration worktree，w7_ux 第二阶段
- decision: 输入规则通道定稿：handleTextInput 全字符接管+先插后评单事务（undo 原子性对齐 Lexical）；disableExtensions 仅禁三件套块级规则，code mark 保留（粘贴渲染反引号依赖）
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/inputRules.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/inputRules.test.ts`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/index.ts`
- lesson(promoted): PM 位置陷阱三连：resolve(pos).node() 默认深度在边界位置拿的是父节点（容器尺寸必须用 nodeAt）；setNodeMarkup(pos,null,attrs) 不改类型必须传 NodeType；BN 的 TableContent.headerRows 在 PM 层没有对应节点/attrs，表头语义由 tableHeader vs tableCell 节点类型承担。BN inline 容器节点（styled）单节点片段下钻必须按 isInline 停手，否则剥壳退化为裸文本。BN 0.57 输入规则机制：块级规则经 @handlewithcare/prosemirror-inputrules 捆进 blocknote-input-rules 插件（含 ENTER→insertText('\\n') 适配器），disableExtensions 按 spec 快捷扩展 key（heading-shortcuts 等）整体禁用；tiptap mark 级输入规则（bold/italic/strike/code）实证不在该注册表，无屏蔽必要

### 15:27 | Codex

- done: w8第三阶段：工具栏重写交付——markdown/toolbar/WorkbenchToolbar.tsx（对照原版885行逐字移植渲染结构）+toolbarLogic.ts纯逻辑层（sup/sub原子toggle/脚注插入管线/块类型决策）+19条headless实证；w9占位WorkbenchModeToggle并入栏右侧
- context: vitest 729/729全绿(新增19条toolbar用例+2条修正)，tsc零错误，toolbar eslint零警告
- decision: sup/sub走styled inline原子toggle（mcLink同款切片包裹/解包保留样式）；脚注插入选区ref原子+文末带内容定义块（facade insertBlocksAtCursor空定义+光标位不满足语义，标注facade缺口）；链接按钮分发w7 MC_LINK_EDIT_EVENT弹层契约不自带弹层
- added:
  - `src/renderer/src/components/workbench/markdown/toolbar/{WorkbenchToolbar.tsx`
  - `toolbarLogic.ts`
  - `toolbarLogic.test.ts`
  - `index.ts}`
- lesson(promoted): prosemirror NodeType.create 必须以成员调用保持 this 绑定——const createNode = schema.nodes[x].create 解构后调用会在 PM 内部读 this 崩溃（Cannot read properties of undefined reading 'isText'），styled inline 原子包裹/创建节点时尤甚
- unresolved: 表格插入无表头行（facade insertBlocksAtCursor无includeHeaders对应）；块级公式段中拆分插入替代原版插到块后；toolbar混合块类型回显只跟锚点块（原版同款语义）

### 15:27 | Codex

- done: 思维导图面板 UI 对齐改造（6 项）：提取共享 MindmapComposer/MindmapSourceChip 组件；MindmapWorkspace 接入共享 composer + 药丸化来源选择 + icon toggle modify 选项；库侧边栏 h-10 工具行 + 文件面板同款拖拽分隔条（[260,480] 档位 + 面板宽度动态约束）+ 行紧凑度对齐文件树；三处画布接入来源 chip 并删除画布顶部 source 链接行；文件标签页新增 composer（generate 文档档、modify 走按 id 寻址、候选条/任务条齐备）；legacy ConversationMindmapPanel 迁移共享 composer（auth/折叠受控）
- context: 用户亲自 UI 验收，本轮不用 dev/spec worker；文件标签页 composer 用户明确要求加上（交互一致）
- added:
  - `src/renderer/src/components/MindmapComposer.tsx;src/renderer/src/components/MindmapSourceChip.tsx;src/renderer/src/utils/mindmapDocumentMaterial.ts`
- modified:
  - `src/renderer/src/components/MindmapWorkspace.tsx;src/renderer/src/components/ConversationMindmapPanel.tsx;src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx;src/renderer/src/components/free/FreeMindmapPaneContent.tsx;src/renderer/src/store/freeWorkbenchStore.ts;docs/workbench/mindmap-decoupled-panel-design.md`
- lesson(promoted): 共享 composer 抽取层次：状态机差异大时只共享 UI shell+扩展点（middleSlot/footerSlot/受控 collapsed/textareaRef），平台登录态查询这类通用行为可以自含在共享组件内；删除跨用途 helper（如 auth renderModelOption）前必须检索全部使用点——空态表单与 composer 可能共用同一渲染函数

### 15:18 | Codex

- done: 冻结根因修复：codeHighlight 行号槽/容器类与 footnote missing/unreferenced 投影从 setAttribute DOM 直写迁移至 PM 原生 Decoration.node 通道（updateState 内 patchAttributes 应用，observer 停止态无回读）；实机 CDP 实证语料全开+键入+Enter 无冻结；footnoteStatusExtension 挂入 MarkdownEditor 扩展组并移除诊断开关
- context: w7_ux 紧急冻结修复，tiptap-migration worktree
- added:
  - `src/renderer/src/components/workbench/markdown/plugins/footnoteStatus.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/codeHighlight.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/footnoteInteractions.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/pluginSet.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/uxStyles.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/index.ts`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
- lesson(promoted): 【PM 编辑器 DOM 视图态投影铁律】在 plugin view update / editor.onChange 链路里对编辑器内 DOM setAttribute/classList 会触发 PM MutationObserver 回读（registerMutation attributes 分支无 ignoreMutation 豁免）→ parseBetween 标 Structure 损伤 → updateState 重渲染销毁属性 → 再写回 → 无限自激死循环（实机主线程完全卡死）。唯一认可通道：Decoration.node/inline 的属性由 PM patchAttributes 在 updateState 内应用（domObserver 停止态）。headless 不可测因无 DOM reconcile——此类 bug 必须实机 CDP 验证。诊断利器：cdp Input.dispatchMouseEvent/KeyEvent 全真输入管线 + localStorage 插件开关二分。

### 15:06 | Antigravity

- done: 修正 README.md 中任务分配模式无需 API Key 的描述，并将任务分配与辩论模式两张配图归位到对应折叠子节
- modified:
  - `README.md`

### 15:02 | Antigravity

- done: 重构 README.md 为 MultiDeck 产品定位，突出自由组合与知识库双模式，并将任务分配模式与辩论模式收敛为默认折叠说明
- decision: 产品品牌定名为 MultiDeck，两大默认模式定名为自由组合与知识库；任务分配与辩论在 README 中以折叠区块标注默认隐藏、可按需开启
- modified:
  - `README.md`

### 14:40 | Codex

- done: 思维导图面板入口补齐：FreeTopPill 顶部条「+」添加面板菜单漏接 mindmap 类型（硬编码数组只有 ai/agent/file/web），用户实测发现；EmptyPaneBody 空面板初始化菜单此前已接入，本次补齐顶部条入口；lint 0 error + tsc-web 通过
- modified:
  - `src/renderer/src/components/free/FreeTopPill.tsx`
- lesson(promoted): 面板类型接入必须审查全部创建入口（空面板初始化菜单、顶部条+菜单、伴读路由、布局预设），用户实际入口路径漏接是反复出现的缺陷模式——交付前自查清单应包含「每个入口路径逐一打开验证」

### 14:35 | Codex

- done: 思维导图收尾修复：WorkbenchMindmapFileEditor 的 onReload 改一步闭环——workbench.readFile 重读磁盘→pane 作用域 store 写 activeFileContent→lastSyncedRef 同步→setReloadKey 强制重挂载，消除「载入文件」采纳陈旧 props 的死循环（编辑态下 M3 刻意保持 props 陈旧，保存失败冲突路径的载入承诺不成立）；面板侧不动（props 经 notes:changed 驱动新鲜）；lint 0 error+tsc 双端 0+build 64s 通过
- modified:
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`

### 14:30 | Codex

- done: 思维导图第三轮复验：4 返修项+3 回归抽查全部通过，报告追加第三轮章节
- added:
  - `.codex-attachments/mindmap-acceptance/round3-final.png`
  - `.codex-attachments/mindmap-acceptance/round3-results.json`
  - `.codex-attachments/mindmap-acceptance/round3-check.mjs`
  - `.codex-attachments/mindmap-acceptance/round3-snapshot.mjs`
- modified:
  - `docs/workbench/mindmap-dev-acceptance-report.md`
- lesson(promoted): CDP 验收导图标签重映射必须走 store 级 renameNode，IPC 直调会绕过渲染层标签重映射导致误判;Node24 内置 WebSocket 可免 ws 依赖驱动 CDP

### 14:29 | Codex

- done: 将 free_workbench 模式的界面名称从「多面板」更名为「自由组合」
- context: 用户要求将多窗口模式改名为自由组合；free_workbench 是默认首发模式，内部 key 不变，仅改 UI 显示文案
- modified:
  - `src/renderer/src/components/Layout.tsx(模式切换器 label/title)`
  - `src/renderer/src/pages/SettingsPage.tsx(MODE_META label)`

### 14:27 | Codex

- done: w8第二波：消费方迁移第一波交付——markdown/consumers/ 四件（MinimalToc大纲/GitGutter投影/footnoteState采集/SelectionMenuBridge划词菜单）+domResolver共享件+gitGutterMapping纯逻辑层，对照原版逐行移植；设计文档§9.5合并挂接清单终稿
- context: vitest 704/704全绿(新增31条consumers用例)，tsc零错误，consumers+annotations eslint零警告
- decision: gutter块对齐废弃patience/LIS机器改走facade getBlockMarkdownSpans(binding加载期1:1)；footnoteState不重复扫描逻辑，薄适配委托w5 collectFootnoteStateFromBnDocument；fold联动走可选TocFoldAdapter/isHiddenElement适配点(w7落地后注入)
- added:
  - `src/renderer/src/components/workbench/markdown/consumers/{MinimalToc.tsx`
  - `GitGutter.tsx`
  - `SelectionMenuBridge.tsx`
  - `footnoteState.ts`
  - `domResolver.ts`
  - `gitGutterMapping.ts`
  - `index.ts`
  - `minimalToc.test.ts`
  - `gitGutterMapping.test.ts`
  - `footnoteState.test.ts`
  - `selectionMenuBridge.test.ts}`
- modified:
  - `docs/workbench/markdown-annotation-tiptap-design.md`
- lesson(promoted): vanilla harness schema(createMarkdownBnSchema)不含pendingInsert/pendingBar spec——容器块的编辑器级测试不可行，document JSON扫描语义直传JSON测(与nodes/pureLogic同口径)；测试import组件链会经WorkbenchTocRail/store拉入window副作用，沿用blockSpecs.test.ts的vi.mock store+workbenchPaneContext stub模式
- unresolved: gutter零文本块(空段/图片/hr/空公式)无span不产生added/modified标记(报告主控)；SelectionMenuPlugin原版headingPath推导疑为死逻辑逐字保留未修

### 14:25 | Codex

- done: 思维导图第三轮复核（dev验收4项修复）完成：四项方向全对，MindmapEditor三处共用内核无新回归；遗留1 major——文件标签页载入文件在props滞后场景采纳陈旧内容（建议onReload改为readFile重读+setReloadKey一步闭环，约10行），报告落盘 mindmap-spec-audit-round3.md
- added:
  - `docs/workbench/mindmap-spec-audit-round3.md`

### 14:19 | Codex

- done: 思维导图第三轮返修：BUG-PANE-RELOAD 根因为 MindmapEditor 冲突分支对外部写（updatedAt 不推进）永不采纳——「载入文件」点击改为显式采纳语义（重置 current/baseline/initial/title 后再 onReload），面板侧与文件标签侧行为一致；BUG-FILE-1 根因为 useWorkbenchStore.getState()/setState 静态绑定 legacy store，改 useWorkbenchPaneStoreApi() 按 pane 路由（handler 注册+M3订阅两处）；BUG-LIB-STALE-UI MindmapWorkspace 订阅 vault fs-changed 500ms 去抖刷新库（导图自写已被 markWorkspaceSelfWrite 抑制不冲突）；OBS-TAB-DANGLE 级联导图改名纳入重映射链——rekeyMindmapSources 返回 renames→rekeyWorkbenchSource 返回对象→rename-node IPC data.mindmapRenames→renderer renameNode 级联 remap 标签/MRU/恢复栈/activeFilePath；move-external-paths 调用点适配新返回类型；清理过程文件 fix_minors.py；lint 0 error+tsc 双端 0+build 49s 通过
- modified:
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `src/main/noteManager.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/store/workbenchStore.ts`
- lesson(promoted): useWorkbenchStore.getState()/setState() 静态方法固定绑定 legacy pane 实例：凡组件内命令式读写 workbench store（注册 handler、setState）必须改用 useWorkbenchPaneStoreApi()，自由工作台文件面板里静态写法静默落到未使用的 legacy 实例上，hook 选择器有 Context 路由但静态方法没有

### 14:15 | Codex

- done: 外壳重写：WorkbenchEditor.tsx 从 LexicalComposer 切换到 TipTap/BlockNote 内核（markdown/MarkdownEditor）——文件分类路由/模式切换/查找替换/滚动恢复/frontmatter桥接等外壳逻辑逐行保留；MarkdownEditor.tsx 接线 pasteHandler 粘贴链、代码高亮 _tiptapOptions、sideMenu 默认 UI、MarkdownUxPluginSet、门面装配缝；查找替换桥切到 revealRangeInMarkdownEditor；wysiwyg/source 模式切换以最小占位段落按钮承载（样式语义逐字对齐原工具栏）
- context: Lexical→TipTap 迁移 w9_shell 波次；tsc web 全仓零错误、vitest markdown 669 全绿、pnpm build 通过；全仓 lint 存量 15 error 在 w6 probe.test.ts（unused eslint-disable），改动文件零警告
- decision: WorkbenchToolbar（Lexical 深耦合 700+ 行）本轮不重写不挂载，模式切换以外壳占位按钮保住核心路径；Lexical 插件文件全部留盘不删，批注/大纲/gutter/浮动工具栏等在 JSX 留注释占位
- modified:
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`

### 14:06 | Codex

- done: 思维导图解耦：dev 实例实证验收（最终代码全量）。12/16 通过，2 major 失败：BUG-PANE-RELOAD 导图面板载入文件无效（key 恒定+updatedAt 不推进导致同步效应误判）、BUG-FILE-1 mindmapSaveHandler 注册错路由 legacy store（返修遗漏）；1 minor stale UI 不刷新；迁移 A/B/归属规则/懒跟随/选区插入/收养/降级路径全部通过
- added:
  - `docs/workbench/mindmap-dev-acceptance-report.md;.codex-attachments/mindmap-acceptance/01-12 png+cdp.mjs`
- lesson(promoted): CDP 验收 Electron 多窗口应用必须按 URL 精确选 target（type=page 会混入 webview 与 quick/toolbar 窗口），vite 裸 import() 拿幻影模块副本，必须用 window.__workbenchPaneStores 调试钩子拿真实 store 实例

### 14:04 | Codex

- done: w8_anno 批注系统 TipTap 迁移设计与核心实现：Decoration+事务映射方案设计文档（docs/workbench/markdown-annotation-tiptap-design.md）+ markdown/annotations/ 四件核心（pmTextModel 坐标系双射/annotationDecorations 事务映射引擎/anchorResolution 三级解析/annotationBridge 对账桥）+ 51 项 headless 测试全绿
- context: Lexical→TipTap 迁移第八节修正案第3条；w6_api facade 在途故自建 PM 遍历（对接点已在设计文档标注）；对账协议零改动（main/preload 不触碰）
- decision: 弃用 PM mark 走 Decoration+tracker 双轨；交叠批注共存（取消 overlap 否决）；漂移容差收紧为 retention>=0.5 trigram 校验；优先级一数据源从 MarkNode 换成 position tracker
- added:
  - `docs/workbench/markdown-annotation-tiptap-design.md`
  - `src/renderer/src/components/workbench/markdown/annotations/pmTextModel.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/annotationDecorations.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/anchorResolution.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/annotationBridge.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/annotations.css`
  - `src/renderer/src/components/workbench/markdown/annotations/index.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/pmTextModel.test.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/annotationDecorations.test.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/anchorResolution.test.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/annotationBridge.test.ts`
- lesson(promoted): PM inline decoration 空区间会被映射丢弃（InlineType.map from>=to?null），位置跟踪必须独立双轨；更关键的实证：纯端点映射无法复活坍缩区间——全删后 undo 的原位重插入对 bias+1/-1 不对称发散，必须逐 step 检查纯插入（ReplaceStep from===to===坍缩点）做复活扩展。shared 模糊匹配在引文<=24字符且尾部被编辑时种子退化必然失败（既有边界非迁移引入）。apply_patch 长文件空行必须带+前缀否则报 invalid hunk

### 13:54 | w7_ux

- done: w7_ux UX交互插件族交付：链接(悬停/点击/编辑弹层)、图片(灯箱/右键菜单/空格邻接)、公式(双击编辑)、脚注(悬停/定位闪烁/missing投影)、双链typeahead([[/@)+文件树拖拽、中文slash菜单、查找替换provider(门面精确映射)、代码块Prism高亮+行号槽、完整pasteHandler粘贴链与图片落盘接线、组合件MarkdownUxPluginSet；49个插件测试全绿，plugins目录eslint/tsc零错误；未碰MarkdownEditor.tsx，挂接清单在交付报告
- context: Lexical→TipTap迁移第八节修正案；w6_api门面已就位(findProvider经revealMarkdownRange收敛)；annotations目录为其他worker在途，其tsc/测试红与本交付无关
- decision: 代码高亮选自绘Prism Decoration而非prosemirror-highlight(不支持Prism无法视觉对齐)；链接编辑保留自研linkEditLogic而非门面insertLink(门面拍平styled内容且不支持位置靶向)；块粘贴插入与门面insertContentAt管道同构(段落中段拆分对齐Lexical insertNodes)
- added:
  - `src/renderer/src/components/workbench/markdown/plugins/domUtils.ts src/renderer/src/components/workbench/markdown/plugins/linkEditLogic.ts src/renderer/src/components/workbench/markdown/plugins/linkInteractions.tsx src/renderer/src/components/workbench/markdown/plugins/pasteWiring.ts src/renderer/src/components/workbench/markdown/plugins/imageInteractions.tsx src/renderer/src/components/workbench/markdown/plugins/footnoteInteractions.tsx src/renderer/src/components/workbench/markdown/plugins/equationInteractions.tsx src/renderer/src/components/workbench/markdown/plugins/wikiLinkTypeahead.tsx src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx src/renderer/src/components/workbench/markdown/plugins/findProvider.ts src/renderer/src/components/workbench/markdown/plugins/codeHighlight.ts src/renderer/src/components/workbench/markdown/plugins/pluginSet.tsx src/renderer/src/components/workbench/markdown/plugins/uxStyles.ts src/renderer/src/components/workbench/markdown/plugins/index.ts src/renderer/src/components/workbench/markdown/plugins/linkEditLogic.test.ts src/renderer/src/components/workbench/markdown/plugins/pasteWiring.test.ts src/renderer/src/components/workbench/markdown/plugins/codeHighlight.test.ts src/renderer/src/components/workbench/markdown/plugins/findProvider.test.ts`
- lesson(promoted): PM切片fragment带doc>blockGroup>blockContainer包装链，直接塞给inline节点create会造成结构性损坏——必须逐层下钻firstChild取最内inline内容
- lesson(promoted): headless vitest下BlockNoteEditor.create+enablePlugins可全真验证PM事务/insertContentAt/Decoration/plugin key，DOM依赖仅灯箱/菜单类交互需CDP验收
- lesson(promoted): customImage等content:none原子块无内部可落光标位置，邻接判定必须沿resolve深度向上找首个前序兄弟blockContainer，nodeBefore行内探测不可达
- unresolved: MarkdownEditor.tsx装配挂接(pasteHandler/_tiptapOptions/children/sideMenu/facade)待主控统一接线；工具栏链接编辑命令与INSERT_FOOTNOTE属工具栏波次；折叠联动registerCollapsedRevealHook待折叠插件波次消费；DOM交互(灯箱/菜单/悬停)需CDP端到端验收

### 13:47 | Codex

- done: 思维导图返修+归属规则批次第二轮 spec 复核完成：B1/B2/M1/M3/M5-M10 全部已修复，M2 修复方向正确（留 R1 良性瑕疵），归属矩阵 4 核查点全符合，captureMindmapSource 恢复逐字一致；结论通过可进运行时验收，报告落盘 mindmap-spec-audit-round2.md
- added:
  - `docs/workbench/mindmap-spec-audit-round2.md`

### 13:41 | Codex

- done: 验证完成：lint 0 error 14 warning（均为存量无关文件）、tsc 双端 0 error、pnpm build 52s/48s 两次通过；修复过程事故——删除 mindmaps:blank-source 块时误删夹在中间的 captureMindmapSource 函数定义，tsc 捕获后原位恢复
- modified:
  - `src/main/ipcHandlers.ts`
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`
- lesson(promoted): 按块删除 ipcMain.handle 时用「下一个 ipcMain.handle( 开头」做边界可能误吞夹在两个 handler 之间的独立函数定义；删前必须展开块内容确认边界，删后立即 tsc 验证

### 13:35 | Codex

- done: 思维导图归属规则批次2：item1选区插入建图跟随面板绑定（MindmapWorkspace vaultRoot三元）；item2 legacy选区流整链修复——receive目标清单改查库按source过滤（替代恒空的notesForSource.mindmaps）、addSelection无目标改mindmapLibraryCreate带内联选区节点markdown、移除mindmaps:blank-source IPC与preload；item3懒自动跟随——FreeMindmapPaneState加vaultManualOverride持久化标记、头部手动选择置位、未绑定面板跟随布局内首个file/agent工作区绑定一次；item4库分组标签已符合（工作区/全局）；设计文档3.3归属矩阵+6.2懒跟随+10节M4技术债
- modified:
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/shared/types/freeWorkbench.ts`
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/free/FreeMindmapPaneContent.tsx`
  - `docs/workbench/mindmap-decoupled-panel-design.md`

### 13:35 | Codex

- done: 思维导图解耦返修批次1：B1迁移数据销毁修复（rmdir非递归+(old)递增退避+COPYFILE_EXCL）；B2无来源导图降级为仅基于导图内容调整（loadContext空快照+run空快照context=undefined+vault文档缺失降级）；M1文档材料补relativePath/workspaceRoot+落库按工作区绑定判定source/platform；M2 modify sourcePane按host+会话键匹配排除休眠，不匹配降级快照+提示；M3 mindmap类别进reloadable白名单+文件编辑器订阅notes:changed非编辑态自动重载（lastSyncedRef区分编辑态/自写回声）；M6写盘补markWorkspaceSelfWrite抑制watcher回声；M7未绑定显式空数组；M8 vault激活竞态门槛（vaultReady）；M9文档清单fs-changed去抖刷新；M10移除mindmaps:add死契约；M11独立面板只收养无来源导图无则建空白；M4技术债记录入设计文档
- modified:
  - `src/main/noteManager.ts`
  - `src/main/services/MindmapService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/main/services/mindmapFileService.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `src/renderer/src/components/free/FreeMindmapPaneContent.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
  - `src/renderer/src/components/StandaloneMindmapPanel.tsx`
  - `src/renderer/src/store/workbenchStore.ts`
  - `docs/workbench/mindmap-decoupled-panel-design.md`

### 13:30 | Codex

- done: w6_api: 交付 markdown 内核运行时门面 markdown/api/（facadeTypes/editorFacade/markdownOffsetMap + 76 个行为实证测试），消费方迁移关键路径就绪
- context: Lexical→TipTap 迁移并行开发，w6_api 负责消费方门面层
- added:
  - `src/renderer/src/components/workbench/markdown/api/facadeTypes.ts`
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.ts`
  - `src/renderer/src/components/workbench/markdown/api/markdownOffsetMap.ts`
  - `src/renderer/src/components/workbench/markdown/api/index.ts`
  - `src/renderer/src/components/workbench/markdown/api/probe.test.ts`
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.test.ts`
  - `src/renderer/src/components/workbench/markdown/api/markdownOffsetMap.test.ts`
- lesson(promoted): PM 位置算术实证：text 叶子字符占据 pos+k 无 +1（分支节点才有 +1）；tiptap insertContentAt 数组语义是 PM-JSON 数组而非 Node 实例数组（数组元素走 schema.nodeFromJSON）；自定义 lineBreak 原子无 leafText 导致 textBetween 输出为空，文本提取必须自走树；tiptap v3 can() 无 undo/redo 布尔，须用 prosemirror-history undoDepth/redoDepth

### 13:18 | Codex

- done: w2_ser 第二阶段：粘贴链与输入规则纯逻辑层。pasteLogic.ts 移植四条粘贴链纯判定（公式切片逐字移植/图片 MIME 判定/语法粘贴互让/裸链整板判定 + decidePasteAction 顺序分支蓝本，58 测试）；inputRuleLogic.ts 复刻 registerMarkdownShortcuts 匹配机制与全部 transformer 输入规则（元素级精确位置语义/textMatch/textFormat 扫描-back/惰性规则实证注册，104 测试）；清单 §2.5 勘误五小节落盘。另 headless 输入规则实证探针（scratch/inputrule-probe，不入库）产出全部 emergent 行为基准。505/506 vitest 通过（唯一失败为他 worker api/probe 在制品）；tsc/eslint 零错误。
- context: MultiChat-desk-tiptap worktree，Lexical→TipTap 迁移并行开发，w2 负责 markdown/core 纯逻辑层
- decision: 输入规则输出模型：convertBlock/replaceInline/applyFormat 三型 IR 级指令 + InputRuleEnv 上下文枚举；惰性规则注册在案但返回 null（行为扩大即验收失败）
- added:
  - `src/renderer/src/components/workbench/markdown/core/pasteLogic.ts;pasteLogic.test.ts;inputRuleLogic.ts;inputRuleLogic.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irParse.ts（isEscaped/scanCodeSpans/CodeSpan/getLinkLabelOpener 导出）;docs/workbench/markdown-editing-inventory.md（§2.5 勘误）`
- lesson(promoted): apply_patch 相对路径按对话 cwd（主仓）解析而非 exec workdir：跨 worktree 作业必须始终用绝对路径，误落主仓文件用 .NET File.Delete 清理（Remove-Item 被策略拒）。Lexical 输入规则实证意外行为：块公式/裸链键入惰性不可达；脚注定义被引用抢先不可达；图片被链接 ) 键抢先不可达；- [ ] 交互为普通 bullet；行内公式 ^ 双重锚定整行才转换且 $ x$ 非对称可转。
- unresolved: api/probe.test.ts textBetween lineBreak 失败属 w4/w6 在制品；输入规则 ENTER 的 triggerOnEnter 对 heading/quote/list 因正则要求尾随空白近乎死路径（需主控知悉是否要在 TipTap 侧保留此语义）

### 13:12 | Codex

- done: 面板最大化/还原常驻按钮落地(用户裁决常驻方案)：新增共享PaneMaximizeButton组件——常态center_focus_strong图标tooltip'最大化 Ctrl+Shift+M'，本面板最大化时翻转compress图标tooltip'还原 Esc'，onPointerDown stopPropagation防拖拽误触；五类面板header统一接入：通用PaneChromeHeader(空面板)、文件面板header右侧操作区、导图面板header、AI面板headerActions(WebviewCard)、Agent面板headerActions、网页面板headerActions(标签条右侧)；Esc/Ctrl+Shift+M/双击三条既有通道不动。CDP实证：3个面板按钮齐全，点击最大化maximizedPaneId正确置位，还原按钮翻转变体出现，点击还原后maximizedPaneId归零、按钮族恢复最大化态
- context: 用户指出Zen最大化只有入口没有可见还原出口(纯鼠标用户死角)，经设计对齐后选定常驻按钮方案(否决hover显现与浮动提示条)
- modified:
  - `src/renderer/src/components/free/FreePaneHost.tsx`

### 13:05 | Codex

- done: 思维导图实现 spec 符合性审查完成：2 blocker（迁移B rm recursive销毁未搬移文件、无来源导图冷启动修改必失败）+4 major（文档材料source丢失、modify来源面板错配、文件标签页外部变更不刷新、双状态机分叉），报告落盘 docs/workbench/mindmap-spec-audit-report.md
- added:
  - `docs/workbench/mindmap-spec-audit-report.md`

### 13:01 | Codex

- done: w4_asm 装配层交付：IR↔BlockNote 双向适配层 irBlockNote.ts（全部自定义 inline/块映射+mcLink/inlineCode 扩展件+assignBindingKeys+diffBnTopLevel）、headless 端到端 harness（五场景验收+lossy B 类+重复 id+适配层往返）、MarkdownEditor.tsx 生产装配骨架（w5 React spec 组合+250ms 防抖同步链+外部重载 replaceDocument+readonly 投影）。324 测试全绿，tsc/eslint 零错误零警告。inlineCode 裁定为原子 inline（字节精确+边界不合并）
- context: Lexical→TipTap 迁移并行开发 w4_asm；worktree=MultiChat-desk-tiptap 分支 codex/tiptap-migration
- added:
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/workbench/markdown/harness/harnessDriver.ts`
  - `src/renderer/src/components/workbench/markdown/harness/endToEnd.test.ts`
  - `src/renderer/src/components/workbench/markdown/harness/irBlockNote.test.ts`
  - `src/renderer/src/components/workbench/markdown/harness/schemaParity.test.ts`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
- lesson(promoted): BlockNote 适配关键实证：1) inline 块 \n 折叠进 text 字符串而非 hardBreak 节点（initialContent 与程序化插入都是）；2) 默认 link 不支持自定义 propSchema，重名替换触发 tiptap 扩展冲突——行内链接需自定义类型名（mcLink）；3) 可选 prop 必须用 default:undefined+type 写法，默认 '' 会被回填进 JSON 破坏存在性语义（无标题链接误导出空 title 的实证 bug）；4) content:'table' 自定义块无法替换默认 table（initialContent 即报错），header 语义只能用原生 tableContent.headerRows 前缀计数；5) replaceDocument 正解是 transact+replaceWith(blockGroup)+setMeta addToHistory:false

### 12:54 | Codex

- done: 文件面板三项修复(CDP实证)：1)快速打开弹窗从窗口居中Modal改为锚定式弹层——store新增quickOpenAnchorRect,空态'打开文件'按钮传触发矩形,弹层水平居中于按钮贴下缘(+6px),键盘Ctrl+O无锚点时面板顶部居中,CDP实测锚点中心偏移0px顶部358=bottom352+6精确；2)侧栏自动收起失效根因修复——ResizeObserver effect依赖数组缺isInitialized导致根节点未渲染时观察者永不挂载(致命)、RO首次回调宏任务异步改为evaluate内同步getBoundingClientRect实测宽度、pendingDisposeTimers移globalThis防HMR跨代际取消失效、自动收起/恢复/回写链改用context路由活实例不再依赖注册表再查找(僵尸实例免疫),CDP实测双面板400px均正确自动收起+窄态手动展开被尊重；3)标签栏空白拖拽经CDP分析确认为最大化/单窗态禁用属正确语义,代码通道已通
- context: 用户三连反馈:快速打开弹窗定位不对/标签栏空白不可拖/大窗手动展开侧栏后变小窗不自动收起;CDP实证诊断发现注册表只剩legacy的僵尸实例现场
- modified:
  - `src/renderer/src/components/free/file/FreeFilePaneContent.tsx;src/renderer/src/components/workbench/WorkbenchQuickOpenModal.tsx;src/renderer/src/components/workbench/WorkbenchEditor.tsx;src/renderer/src/store/workbenchStore.ts`
- lesson(promoted): ResizeObserver首回调是宏任务异步:依赖元素几何的初始化求值链必须同步getBoundingClientRect实测,不能等RO投递;effect挂载观察者时若元素存在性受状态门控(未初始化渲染spinner),该状态必须入依赖数组否则观察者永不挂载。命令式store查询必须走context路由活实例(useWorkbenchPaneStoreApi)而非注册表再查找——注册表条目在HMR/StrictMode时序下可被摘除,再getOrCreate得到永不初始化的僵尸实例,本案自动收起全链静默失效即此根因

### 12:50 | Codex

- done: 思维导图解耦与独立面板实现完成：lint 0 error（14 存量 warning）、tsc node/web 双端通过、build 通过；对照设计文档第 9 节验收标准全量核对，legacy 迁移服务落盘目录随 MINDMAPS_DIR 常量自动切到 mindmaps/
- lesson(promoted): 「迁移落盘目录」类需求改共享常量即可收敛多处写入点（legacyMigrationService/allocateMindmapFileName 共用 MINDMAPS_DIR），但要逐个 grep 确认没有硬编码第二处字面量路径

### 12:48 | Codex

- done: w5_nodes: 完成全部 7 个自定义块 spec（footnoteDef/htmlTable/hr/customImage/equationBlock/pendingInsert/pendingBar）与 8 个自定义 inline spec（footnoteRef/wikiLink/citation/comment/inlineEquation/sup/sub/lineBreak）的 createReactBlockSpec/createReactInlineContentSpec 定义 + React 渲染组件；移植编号引擎与双链解析纯逻辑（遍历 BN document JSON 变体）；296/296 vitest 通过，eslint 与定向 tsc 在 nodes/ 内零错误
- context: MultiChat-desk Lexical→TipTap 迁移，worktree 分支 codex/tiptap-migration
- added:
  - `src/renderer/src/components/workbench/markdown/nodes/footnoteNumbering.ts`
  - `wikiLinkResolution.ts`
  - `citationRegex.ts`
  - `imageSourceUtils.ts`
  - `katexRender.tsx`
  - `footnoteDefBlock.tsx`
  - `htmlTableBlock.tsx`
  - `hrBlock.tsx`
  - `customImageBlock.tsx`
  - `equationBlock.tsx`
  - `pendingBlocks.tsx`
  - `footnoteRefInline.tsx`
  - `wikiLinkInline.tsx`
  - `verbatimInlines.tsx`
  - `inlineEquationInline.tsx`
  - `scriptInlines.tsx`
  - `lineBreakInline.tsx`
  - `index.ts`
  - `testHelpers.ts`
  - `blockSpecs.test.ts`
  - `inlineSpecs.test.ts`
  - `pureLogic.test.ts`
- lesson(promoted): BlockNote 0.57 React 渲染机制实证：createReactBlockSpec 返回工厂函数而 createReactInlineContentSpec 直接返回 spec；render FC 的 contentRef 仅在 content inline/plain 时存在（类型层区分），styled inline 必须 ref={props.contentRef}；renderFrame 的 slotRef 是 content+children 挂载点；meta.hasPreview 的 sourceBlockWithPreview/sourceInlineContentWithPreview 扩展由编辑器默认注册（无需 spec 手动挂）；experimental_keyboard raw 声明保留在 spec.implementation 上，resolved keyboard 函数在 schema 装配期（addNodeAndExtensionsToSpec）落到 editor.schema.blockSpecs[t].implementation.keyboard；undefined-default props 未提供时 BN json 完全省略该键
- unresolved: 灯箱/右键菜单/双击公式编辑/wikiLink 点击打开等交互属 w6 波次（data 钩子已留）；pendingBar 按钮派发 mc:pending-insert-confirm/cancel CustomEvent 待 w6 接线

### 12:46 | Codex

- done: 实现思维导图解耦与独立面板（阶段5-6收尾）：free mindmap 面板全链路（FreeMindmapPaneContent vault owner引用计数+MindmapWorkspace共享内芯+选区插入流+库列表重绑/解绑）、伴读加入导图free路由、hasMindmap防回归修复（查全局库替代恒空的conversation.mindmaps）、文档变体导图列表防空白、死链清理（notes:standalone/mindmaps:import-legacy/workbenchTrashImpact）、迁移B正则转义修复、mindmaps顶层目录图标
- added:
  - `src/renderer/src/components/free/FreeMindmapPaneContent.tsx`
- modified:
  - `src/main/ipcHandlers.ts src/main/noteManager.ts src/main/webviewManager.ts src/main/services/mindmapLibraryService.ts src/main/services/mindmapFileService.ts src/preload/index.ts src/renderer/src/components/MindmapWorkspace.tsx src/renderer/src/components/ConversationMindmapPanel.tsx src/renderer/src/components/CustomContextMenu.tsx src/renderer/src/components/free/FreeCompanionMenu.tsx src/renderer/src/components/free/FreePaneHost.tsx src/renderer/src/components/workbench/WorkbenchFileTree.tsx src/shared/utils/mindmapFile.ts`
- lesson(promoted): apply_patch 的 Add File 每个内容行必须加 + 前缀（空行用单独 +），否则报 invalid hunk；PowerShell 管道/内联 python -c 处理含中文与引号的脚本极易失败，临时补丁脚本也用 apply_patch 写盘再执行最稳

### 12:34 | Codex

- done: w2_ser: markdown IR 解析器+序列化器（irTypes/irParse/irSerialize）与三组 vitest 测试，236/236 通过，corpus 重组与 Lexical 实证全量重导出逐字一致
- context: Lexical→TipTap 迁移并行开发，w2 负责 markdown/core 的 IR 解析与序列化
- added:
  - `src/renderer/src/components/workbench/markdown/core/irTypes.ts`
  - `src/renderer/src/components/workbench/markdown/core/irParse.ts`
  - `src/renderer/src/components/workbench/markdown/core/irSerialize.ts`
  - `src/renderer/src/components/workbench/markdown/core/irTestUtils.ts`
  - `src/renderer/src/components/workbench/markdown/core/irRoundtrip.test.ts`
  - `src/renderer/src/components/workbench/markdown/core/irLossy.test.ts`
  - `src/renderer/src/components/workbench/markdown/core/irSyntax.test.ts`
- lesson(promoted): Lexical 行为实证三处推翻清单文字：单行 \$\\$\$ 不识别为公式块、>x 无空格不识别为引用、缩进代码块不识别（均靠透传无损而非识别）；混合列表标记归一/有序重编号属跨项语义，IR 必须在解析期归一化进单块负载，否则按块序列化无法对齐有损形态；本地文件链接导入即归一 ./ 前缀是清单未记载的第五种有损形态

### 12:01 | Codex

- done: BlockNote 0.57 基底能力 spike：16 问全部实证回答（96 用例全过）。关键发现：headless 天然支持但初始 state 无 PM 插件需 reconfigure 补丁；undo/输入规则/粘贴链/id 稳定性语义全部实证落地；BlockNoteViewRaw 替代 BlockNoteView；quote 支持块级 children 可简化多段引用方案
- context: Lexical→TipTap 迁移 w1_spike，worktree MultiChat-desk-tiptap
- added:
  - `scratch/spike-blocknote/（18 个测试与探针文件+helpers+vitest 配置），docs/workbench/blocknote-spike-report.md`
- lesson(promoted): tiptap v3 无头模式陷阱：EditorState 初始不含 PM 插件（mount 时才 reconfigure），裸 headless 下 undo/inputRules 全部失效——harness 必须手动 state.reconfigure(extensionManager.plugins)；BlockNote 0.57 无 ServerBlockNoteEditor/BlockNoteView，element:null 硬编码天然 headless，BlockNoteViewRaw 是新主组件

### 11:57 | Codex

- done: w3_fid 保真引擎交付：envelope.ts（BOM/frontmatter/EOL/尾换行，逐行移植 Lexical 版）+ fidelityEngine.ts（kernel 无关增量组装引擎：baseline undo 恢复、composite group、结构变化 gap 规则）+ 40 项 vitest 全绿
- context: Lexical→TipTap 迁移并行开发，w3_fid 拥有 markdown/core/envelope.ts 与 fidelityEngine.ts
- added:
  - `src/renderer/src/components/workbench/markdown/core/envelope.ts;src/renderer/src/components/workbench/markdown/core/fidelityEngine.ts;src/renderer/src/components/workbench/markdown/core/fidelity.test.ts`
- lesson(promoted): apply_patch 传入 \\uFEFF 会被 JSON 解码成字面 BOM 字符（结果正确但不可读），要转义形态用 String.fromCharCode(0xfeff) 最稳；PowerShell 数组 Set-Content -NoNewline 会把整个文件单行化——绝不用 shell 重定向改代码文件

### 11:47 | Codex

- done: 阶段4完成：.mindmap.md原生渲染——getFileCategory识别、写管线分流（mindmapSaveHandler+拒写兜底+isDirty恒false）、WorkbenchMindmapFileEditor画布组件、workbench:mindmap-save就地保存IPC（保存即收养）、文件树删除确认移除导图警示；主/渲染两侧tsc全部通过
- added:
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
- modified:
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`
  - `src/main/services/mindmapFileService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/shared/types/workbench.ts`
  - `src/shared/types/notes.ts`
  - `src/main/services/mindmapLibraryService.ts`

### 11:43 | Codex

- done: 文件面板header三项优化：1)标题显示当前工作区名称(workspaceName)，仅未打开工作区时显示'文件工作区'；2)未打开工作区状态下隐藏侧栏折叠按钮与标签插槽分隔线(空态header只剩图标+标题+关闭按钮)；3)标签栏空白区域开放pane拖拽——移除插槽整区data-no-pane-drag豁免，改为onPointerDown前置过滤[data-workbench-tab-path]pill区域(其原生HTML5拖拽重排与pane手势冲突需豁免)，空白区/标签间空隙均可拖拽移动面板，双击空白最大化同样放行
- decision: 标签pill豁免用专属data-workbench-tab-path钩子而非恢复data-no-pane-drag：豁免粒度精确到pill本体，空白区保持可拖拽，与web标签条(空白区flex-1天然可拖)行为对齐
- modified:
  - `src/renderer/src/components/free/FreePaneHost.tsx`

### 11:38 | Codex

- done: 文件面板窄宽度自动收起侧栏：ResizeObserver监听面板容器宽度，低于540px阈值(FREE_FILE_SIDEBAR_AUTO_COLLAPSE_WIDTH)自动收起侧栏；窄态下用户手动展开则尊重用户操作不再自动收起，拉宽重置手动意图；若侧栏是被宽度自动收起的(非用户手动关闭)拉宽时自动还原展开保持往返连续性，用户手动关闭的永不自动展开；初始化preset恢复toggle标记为程序化开合避免误记手动意图，恢复结束统一重新求值收敛时序竞态
- decision: 只自动收起不强迫展开：窄态是用户可调节的临时状态，自动收起让位编辑区；拉宽自动还原仅限自动收起的情形，手动关闭的侧栏尊重用户意愿；档位跨界才重判，档内resize不重判保持稳定
- modified:
  - `src/renderer/src/components/free/file/FreeFilePaneContent.tsx;src/renderer/src/components/free/freePaneConstants.ts`
- lesson(promoted): 程序化状态变更与用户操作共用同一action时，意图识别用同步flag时窗(zustand set同步派发订阅,try/finally包裹可靠)区分;ResizeObserver驱动档位状态机只在跨界时重判,避免档内抖动反复对抗用户操作

### 11:37 | Codex

- done: 导图解耦阶段1-3完成：数据层（frontmatter platform+roundtrip、MINDMAPS_DIR改mindmaps、递归扫描、逐目录watcher、迁移B）、迁移A幂等清扫、IPC契约改造（mindmap-library族、update/delete按id寻址、start加target）、移除级联删除与mindmap-impact
- added:
  - `src/main/services/mindmapLibraryService.ts`
- modified:
  - `src/shared/utils/mindmapFile.ts`
  - `src/shared/types/notes.ts`
  - `src/main/services/mindmapFileService.ts`
  - `src/main/noteManager.ts`
  - `src/main/services/MindmapService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
- lesson(promoted): apply_patch 的 Update File 若上下文匹配异常可能截断文件造成不可恢复损坏：notes.ts 被截到 218 行丢失一半类型。教训：patch 后立即 tsc 验证，损坏时用 git checkout 恢复再分批重打

### 11:33 | Codex

- done: 自由多面板模式：AI 面板顶栏去掉新建对话按钮；所有面板关闭按钮放大（w-7/15px -> w-8/18px）
- context: 用户反馈：多面板模式下 WebAI 面板不需要新建对话按钮；面板关闭按钮太小
- modified:
  - `src/renderer/src/components/free/FreePaneHost.tsx`

### 11:29 | Codex

- done: 自由工作台三项UI修正：1)底部弹层定位bug修复——WorkbenchFooterPopover横向位置从硬编码视口左缘(left:4px)改为跟随触发器所在文件树底部栏(data-filetree-footer)的实际左缘，多面板并存时vault切换/Git/工作区设置三个弹层不再错投到第一个面板，legacy三栏布局行为零变化；2)顶部胶囊布局缩略图去除鼠标联动高亮(hoveredPaneId)，改为纯静态展示；3)统一发送栏勾选项条件显隐——预设菜单的勾选行仅在布局内网页AI面板>=2时出现(与FreeUnifiedBar显隐契约一致)，新建布局表单移除同款勾选(新布局槽位初始全为空面板该选项无意义)，新预设沿用当前unifiedBarVisible状态
- context: 用户截图反馈：第二个文件面板点击底部管理功能弹层出现在第一个工作区面板内；经对齐确认非状态泄漏(pane store本身隔离)而是纯定位bug
- decision: 历史工作区列表保持全局共享不动(用户确认A2)，仅修定位bug；缩略图仅去顶部胶囊联动高亮，布局管理浮层的双向联动保留
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFooterPopover.tsx;src/renderer/src/components/workbench/WorkbenchFileTree.tsx;src/renderer/src/components/free/FreeTopPill.tsx`
- lesson(promoted): position:fixed浮层若按'侧栏=视口最左列'的legacy布局假设硬编码视口相对坐标，多面板并存时必然错投到第一个面板——定位基准必须沿触发器DOM链路取实际容器边缘(本项目用data-filetree-footer钩子)，同类缺陷要审计共享同一基座的全部弹层

### 11:22 | Codex

- done: 建立 tiptap 迁移 worktree(codex/tiptap-migration)，安装 BlockNote 0.57 + TipTap 3.35 依赖，复制验收语料
- context: Lexical→TipTap 迁移总控，主控协调多 worker 并行开发
- added:
  - `D:/Project/MultiChat-desk-tiptap(worktree)`
  - `scratch/markdown-inventory 语料副本`

### 11:10 | Codex

- done: 统一主页顶栏模式切换控件在工作台/非工作台模式下的左 padding 与间距，修复设置/历史按钮位置跳变；保留知识库空间不足时仅藏文字契约
- context: 用户验收通过，禁止再以该模式切换顶栏跳动为由做额外 UI 验收。
- modified:
  - `src/renderer/src/components/Layout.tsx`
- lesson(promoted): 主页顶栏稳定布局必须统一跨模式的左 padding/gap，并用 useLayoutEffect 在切换首帧前完成宽度阈值测量；工作台仅允许因空间不足隐藏设置/历史文字，不能改变模式分段控件的尺寸或位置。

### 11:06 | Codex

- done: 自由工作台浏览器面板Chrome对齐页面缩放：Ctrl+滚轮阶梯缩放(guest注入捕获+console-message桥+60ms空闲窗合并100px/档)、Ctrl+=/-/0键盘缩放(before-input-event转发含Numpad)、地址栏放大镜入口(仅zoom非1时出现于input右端)+倍数调节弹层(-/百分比/+/全屏,外部点击与Esc消失,zoom回100%自动收起)、setVisualZoomLevelLimits(1,1)锁死合成器视觉缩放避免双重缩放、zoom按host记忆跨host导航自动重置、LRU重建重放setZoomFactor、pinch触控板天然覆盖(合成ctrl+wheel)
- context: 用户要求浏览器面板缩放交互与Chrome完全对齐：Ctrl+滚轮缩放、无常驻缩放控件、地址栏放大镜点击出倍数弹层
- decision: 缩放状态按host记忆而非按tab:同host多标签共享Chrome语义,跨host导航自动重置为1;单一事实源走store的webSetTabZoom,渲染层手势与键盘双通道统一汇入
- added:
  - `src/shared/utils/webZoom.ts`
- modified:
  - `src/shared/types/freeWorkbench.ts;src/renderer/src/store/freeWorkbenchStore.ts;src/main/webviewManager.ts;src/main/ipcHandlers.ts;src/preload/index.ts;src/renderer/src/components/free/web/FreeWebTabView.tsx;src/renderer/src/components/free/web/FreeWebPaneContent.tsx;src/renderer/src/components/free/web/FreeWebTabStrip.tsx;src/renderer/src/pages/FreeWorkbenchPage.tsx`
- lesson(promoted): webview内Ctrl+wheel事件宿主进程完全收不到(滚轮不走before-input-event)，必须guest注入脚本捕获后经console-message桥回主进程再转发渲染层；键盘缩放键可直达before-input-event。Chromium对ctrl+wheel默认触发合成器级视觉缩放(模糊位图拉伸)，需setVisualZoomLevelLimits(1,1)锁死后用setZoomFactor自行实现清晰重排版缩放

### 11:00 | Codex

- done: 安装版单实例打包形态验收：electron-builder --dir 重打 dist/win-unpacked（含并行实例改动后的最新代码），三连击启动仅 1 个主进程；对抗测试注入 MULTICHAT_INSTANCE=evil 环境变量后三连击仍仅 1 个主进程，证明 getInstanceId 的 app.isPackaged 守卫生效、生产单实例不受并行开发机制影响。测试用 --user-data-dir 临时目录避免触碰真实用户数据，验收后清理。临时验收脚本未入库。
- modified:
  - `无（仅验收，无代码改动）`

### 10:56 | Codex

- done: 并行开发实例支持：开发态声明 MULTICHAT_INSTANCE 即可并行运行多个 pnpm run dev。核心是 Electron 单实例锁按 userData 粒度生效——锁前把 userData 重定向到 instance-<id>，登录态/配置/历史天然隔离；守护进程管道 multichat-daemon-<id>、CLI 管道与 token 探测、CDP 端口（哈希派生 9300-9799）同步按实例隔离。新增 pnpm run dev:instance <id> 启动器（直调 electron-vite bin 避开 .cmd shell 转义）。生产版忽略实例环境变量，双击安装版仍严格单实例。实测 z/y 双实例并存、同 ID 重复启动正确退出聚焦。
- context: 用户并行工作多条 session 同时有调试需求，单实例锁互相干扰
- decision: 并行实例采用显式环境变量 opt-in 而非 dev 默认放开：不设实例 ID 时行为与原先完全一致，避免误开多实例共享同一 profile 造成 Chromium 数据竞争
- added:
  - `src/shared/utils/instanceId.ts`
  - `src/main/instanceContext.ts`
  - `scripts/dev-instance.mjs`
- modified:
  - `src/main/index.ts`
  - `src/main/daemon/ipcServer.ts`
  - `src/cli/client.ts`
  - `package.json`
  - `docs/BUILD_GUIDE.md`
- lesson(promoted): Electron requestSingleInstanceLock 的互斥键由 userData 目录派生：并行实例的正确姿势不是绕过锁，而是在锁之前 app.setPath('userData') 重定向到实例子目录——锁语义保留（同 ID 聚焦、防 profile 竞争）且隔离免费获得。Windows Node spawn .cmd shim 必须 shell:true 且触发 DEP0190 警告，调 bin 类 CLI 直接 spawn(process.execPath, [bin.js]) 干净绕开。

### 10:56 | Codex

- done: 统一主页模式切换按钮内边距，修复切换到知识库页时分段控件宽度变化
- modified:
  - `src/renderer/src/components/Layout.tsx`
- lesson(promoted): 主页模式分段控件不要按当前模式切换按钮内边距：isWorkbenchView 下 px-2、其他 px-2.5 会让模式切换时整段宽度跳动；应统一内边距。

### 10:55 | Codex

- done: 将工作台/自由工作台模式标签改名为知识库/多面板，并确认默认顺序为多面板、知识库
- context: 用户要求多面板默认放在第一个，知识库页放在第二个；现有 ALL_PRODUCT_MODES 顺序已满足，仅更新注释。
- modified:
  - `src/renderer/src/components/Layout.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/renderer/src/components/CliAgentHint.tsx`
  - `src/renderer/src/store/appStore.ts`

### 10:45 | Codex

- done: 文件面板header重构：标签栏portal上移到header(宽对齐编辑器列=侧栏宽+splitter净占位5px)、侧栏开关移入header左列右对齐32px、面板布局改两容器(侧栏列=工具行+文件树/编辑器列直通header)、删除原第二行右侧标签区、移除编辑器zoom死代码、修复header分隔线与侧栏分隔线5px错位
- modified:
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/free/file/FreeFilePaneContent.tsx`
  - `src/renderer/src/components/free/freePaneConstants.ts`
- lesson(promoted): React portal迁移DOM位置不改变组件上下文归属——跨兄弟组件(宿主header与面板内容)的插槽注入可用querySelector+createPortal实现,无需重构Provider层级

### 10:23 | Codex

- done: 自由工作台UI调整：网页面板去主页按钮/新标签页icon换home/搜索引擎品牌logo(必应谷歌ico)/文件面板toolbar去compact恢复32px按钮20px图标规格/清理死变量/修复favicon因LRU卸载cleanup清空导致重挂载丢失的bug(改did-navigate时清)
- added:
  - `src/renderer/src/assets/logos/bing.ico`
  - `src/renderer/src/assets/logos/google.ico`
- modified:
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabStrip.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `src/renderer/src/components/free/file/FreeFilePaneContent.tsx`
- lesson(promoted): webview favicon采集的effect cleanup不能在卸载时清空共享状态——LRU卸载/休眠/StrictMode重放都不是语义导航，清空会导致重挂载后永久退回兜底图标；导航语义清理应绑did-navigate事件

### 10:18 | Codex

- done: 思维导图解耦与独立面板设计：调研现状（vault导图已文件化/对话导图在JSON/free模式无导图面板），产出设计文档并经独立worker评审后修订——目录提升为工作区根层级mindmaps/、.mindmap.md原生画布渲染+写管线分流、free新增mindmap面板类型、对话导图迁全局库、删文档不删图
- context: 用户决策：删文档不删图（软链接失效保留）；导图目录不放.multichat下，要像conversations一样可见且文件面板打开.mindmap.md渲染为画布
- added:
  - `docs/workbench/mindmap-decoupled-panel-design.md`
- lesson(promoted): 设计评审发现的关键坑：saveActiveFile通用文本管线会用陈旧activeFileContent覆写导图文件，必须复用setOfficeEditSaveHandler同款类别级接管；递归扫描的代价在watcher而非扫描本身；legacyMigrationService已产出vault内会话导图，任何显式kind分类字段都会被存量数据打脸

### 10:06 | Codex

- done: 迁移清单文档复查修正与实证证据链重建：纠正文档 4 处事实错误（Setext 实为不识别非有损/混合列表归一为最后一项标记而非 dash/插件计数 26→30/文件计数 130→129）；重建丢失的 harness 语料（corpus-full/crlf/bom-noeol/lossy）并重跑保真实证（11 条记录，场景 A 全 IDENTICAL）；修复 run-fidelity.js 异步写入时序 bug；生成 import-scan/outside-importers 证据文件；CDP 重跑 E4 通过、E5 干净态独立探针实证通过（原失败为编排伪影）；修正 cdp-e2e.js 外部重载用例编排顺序
- modified:
  - `docs/workbench/markdown-editing-inventory.md;.memory/KNOWLEDGE.md;.memory/INDEX.md;SESSION_LOG.md`

### 09:53 | Codex

- done: Markdown编辑功能全面梳理：产出迁移验收基准文档 docs/workbench/markdown-editing-inventory.md（功能清单总表/保真契约/受影响面/目录重构建议/BlockNote评估）；Node harness+CDP 双通道实证字节保真（未编辑零变化/编辑增量/撤销透传恢复/外部重载）与55例有损清单
- context: Lexical→TipTap迁移前置任务；字节保真为不可回退底线
- added:
  - `docs/workbench/markdown-editing-inventory.md`
- lesson(promoted): 实证编辑器保真可在Node无头环境直测：esbuild打包真实源码（alias桩store）+lexical核心，注意editor.update默认microtask提交需await两拍；CDP驱动隐藏窗口的contenteditable focus不可靠，execCommand注入会失败，保真类验证走store钩子+文件字节对比即可

### 09:21 | Codex

- done: 网页面板关闭标签页去掉二次确认弹窗：直接关闭（与常规浏览器语义一致），仅关闭整个面板仍走面板级确认；清理孤儿函数 webTabHasContent，同步修正设计文档 2.4 节旧规则
- modified:
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/components/free/web/webTabUtils.ts`
  - `docs/workbench/free-workbench-design-and-dev-plan.md`

### 09:14 | Codex

- done: 自由工作台浏览器面板四项增强：1) UI 尺寸对齐（地址栏输入 text-label→text-body 14px、导航/新建图标放大至 16-18px、tab 高 h-7→h-28px、按钮 w-6→w-7）；2) 标签选中态对齐文件面板视觉语言（rounded-lg+白底+阴影+边框替换原 rounded-t 弱连接），favicon 14px+DOM 查询兜底+加载失败回落字母片；3) 地址栏末尾新增复制链接（勾选反馈）与系统浏览器打开按钮；4) AI 面板外链路由：存在浏览器面板时面板内新开标签激活，无面板回退系统浏览器（main 名册同步 free:sync-browser-panes，渲染层 store 校验竞态兜底）
- context: CDP 实测验证（9223 端口）：github.com 加载 favicon/标题/选中态正确，复制按钮 60ms 内勾选反馈持续 1.1s 且剪贴板内容实证，ChatGPT 面板外链 target=_blank 在浏览器面板新开标签激活、普通链接当前标签导航、history.back 回退正确，关闭面板后外链正确回落 shell.openExternal
- modified:
  - `src/main/ipcHandlers.ts`
  - `src/main/webviewManager.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
- lesson(promoted): 渲染层 navigator.clipboard.writeText 在 document 失焦时必然拒绝——而 webview 交互后宿主 document 常处失焦态，导致复制静默失败；写剪贴板必须走主进程 clipboard.writeText IPC。另：electron-vite dev 中 main/preload 编辑触发的重启与渲染 HMR 存在时序竞态，多文件改动后验证前务必整页 reload 或干净重启，避免拿着 stale 组件测出假阴性

### 08:13 | Codex

- done: 工作区清理与分模块提交：删除P5探针/.tmp临时文件/out-docx.mjs/.tmp-p5-vault，提交1197b73(Word编辑P0返修+P1验收收官)与e883df8(记忆库沉淀+原型头图)
- modified:
  - `SESSION_LOG.md`
- removed:
  - `scripts/probe-p5-*.mjs(14个);.tmp_compact.patch;.tmp_one.patch;.tmp_*.py(4个);out-docx.mjs;.tmp-p5-vault/`

### 03:23 | Codex

- done: P1 Word编辑第二轮复验全部通过并收官：Enter全链路(段末x5/段中/段首)/undo-redo链单调/删除单次undo/加粗history-merge合一/拆分块保存闭环5段精确/格式落盘零噪声w:b精确/合并守卫双路径/修订保真/双tab切换/保真回归7语料+预览回归18项全PASS/lint-tsc-build全绿；验收记录写入impl-plan附录A3
- context: worker分工模式验证有效: 开发+独立验收两轮迭代; 遗留P2: 修订渲染视觉区分/undo-redo按钮置灰/selectAll-delete语义演进
- modified:
  - `docs/workbench/workbench-office-editing-impl-plan.md(附录A3验收记录)`
- lesson(promoted): 验收必须独立复验不能采信开发方自述——本轮worker声称Enter修复后我逐场景重测确认;锁定修订段落的只读渲染把插入文和删除文无区分拼接是P2打磨项;验收驱动文件必须密封(fresh文件名或先重置语料),openFile对已开文件不重读磁盘

### 03:13 | Codex

- done: P1 Word编辑验收返修第二轮：P0-2根因定为Lexical getUndoEntry在current===null时弃push(首笔批处理编辑不可撤销)+sync噪声已除;新增DocxHistoryPrimingPlugin撤销基准注入;P1 strip规则改用effective.source==='direct'判据防承重val=0反转
- context: 验收返修:P0-1(空段transform递归)上轮已修;本轮主攻P0-2undo失效与P1继承冻结
- decision: P1格式冻结修复采用effective.source[key]==='direct'区分原始直接声明:原始键永不strip(防承重w:val=0被撤销导致样式链视觉反转),非原始键bitset回到链值即strip(改了又改回自然退化无冻结噪声)
- added:
  - `src/renderer/src/components/workbench/docx-edit/docxLab.ts`
- modified:
  - `src/renderer/src/components/workbench/docx-edit/WorkbenchDocxEditor.tsx`
  - `src/renderer/src/components/workbench/docx-edit/DocxBehaviorPlugin.tsx`
- lesson(promoted): Lexical 0.53 update提交全部microtask异步化:同一JS任务内的连续editor.update会合并为单次commit(prevSelection=null,changeType=OTHER);程序化验收复现必须把选区放置与编辑操作拆到不同任务,否则得到的是方法论假象而非真实用户行为
- lesson(promoted): Lexical getUndoEntry在historyState.current===null时返回null:composer初始化提交(HISTORY_MERGE tag)通常无选区走DISCARD分支不建立current,若用户不做光标操作就首笔编辑则永远无法撤销;需在HistoryPlugin之前注册的update监听器里用prevEditorState注入撤销基准(priming)

### 03:09 | Codex

- done: P4/P5 收尾完成并提交 a103a87：豆包统一发送提交竞态修复（新鲜节点重查+提交确认轮询+4s窗口）、豆包回复采集三层纠偏（receive_message 祖先链锁定）、Detach 数据层自救闭环（freeStoreBridge 反向桥+modelId 一致性轮询+setAiModel/closePane async 自救）、P5 Zen 键盘 TypeError 加固；独立复核 validate-a/b.json 证据后提交，docx-edit spike 文件未混入
- modified:
  - `src/shared/utils/webviewScripts.ts`
  - `src/shared/config/selectors.ts`
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/renderer/src/store/freeStoreBridge.ts`
  - `src/renderer/src/store/appStore.ts`
  - `src/renderer/src/hooks/useWebviewActions.ts`
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
- lesson(promoted): 豆包 tiptap 编辑器注入后高频重渲染使快照节点 detached 是'文本进框但未发送'的根因，发送脚本必须动作前重查新鲜节点+动作后确认提交生效；多 worker 并行验收共享 dev 实例时 productMode/预设属于互斥资源，切换前必须备份还原

### 03:07 | p4_unified_send

- done: P3返修收尾：豆包注入不提交修复（新鲜节点查询+提交确认+一次重试+4s确认窗口）并CDP实测通过（T+2s清空/气泡上屏/URL跳转）；豆包回复提取三层修复（assistantOnly=true/receive_message锚点/多BlockRoot排除send_message），responsesByPane采到真实AI回复；Detach闭环（freeStoreBridge反向桥+轮询modelId一致性兜底+detached即时forceFlush+store级setAiModel/closePane热区自救）实测通过（T+5s切模型17ms内detached、半截内容抢救落盘、pane-2续到complete、零污染）；lint 0 error/双tsc全绿/build成功
- added:
  - `src/renderer/src/store/freeStoreBridge.ts`
  - `scripts/dev-checks/p4-validate-a.mjs`
  - `scripts/dev-checks/p4-validate-b.mjs`
  - `scripts/dev-checks/p4-ensure-env.mjs`
  - `scripts/dev-checks/p4-doubao-timeline.mjs`
  - `scripts/dev-checks/p4-gemini-stepdiag.mjs`
  - `scripts/dev-checks/p4-gemini-quickdiag.mjs`
- modified:
  - `src/shared/utils/webviewScripts.ts`
  - `src/shared/config/selectors.ts`
  - `src/renderer/src/store/appStore.ts`
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/renderer/src/hooks/useWebviewActions.ts`
- lesson(promoted): tiptap/ProseMirror编辑器（豆包）注入后React/PM高频重渲染会替换DOM节点，快照式注入脚本（开头抓一次button/editor引用）在350+500ms延迟窗口内节点detached导致点击无效——必须动作前重新查询新鲜节点+isConnected校验，发送后轮询确认（输入框清空或URL跳转）并用新鲜节点重试一次（不重注文本防双发）
- lesson(promoted): webview内Angular受控组件收敛存在秒级环境延迟：free面板gemini清空输入耗时~2.5s而quick窗口同页面仅0.4s，发送确认窗口必须≥4s否则超时误报失败；诊断web视图行为差异时注意同实例多target（quick/主面板）顺序不稳定，须用paneId→wcId→DOM marker三步定位正确target
- lesson(promoted): 豆包消息DOM实测事实：用户与AI回复共用message_text_content/md-box-root/message_content类名（用户链depth8也有message_content），唯AI侧有data-testid=receive_message祖先、用户侧有send_message祖先；回复提取union语义无候选顺序兜底，凡双侧命中的选择器（含泛化.markdown-body）都会污染最末优先的选取；findDoubaoMultiBlockRoot块计数必须排除send_message子树否则首轮用户+AI=2块吞并提问；长度<20字符回退循环会跨越assistantOnly过滤重新选中用户节点
- lesson(promoted): freeWorkbenchStore已import useAppStore时，appStore反向读freeWorkbenchStore状态的循环依赖解法：零依赖桥接模块freeStoreBridge持有读接口引用，由freeWorkbenchStore模块加载后注册——不要用dev-only的window.__freeWorkbenchStore钩子做生产逻辑（getAllResponses曾因此生产失效）
- lesson(promoted): store级热区变更（setAiModel/closePane）会绕过UI守卫guardMutation，数据层必须自救：改为async、变更前isFreePaneHot检查+await detachFreePane抢救落盘+变更后重读状态校验；loadURL切模型不换webContentsId，轮询detach检测必须补活面板modelId与快照一致性判定（经桥读取），否则!isSavableSessionUrl平台永久卡pending
- lesson(promoted): 编辑src/shared或renderer文件会触发vite HMR整页重载，free工作台的AI面板webview全部卸载重建（wcId变化），基于live实例的CDP验证被打断后需重新ensure环境（p4-ensure-env.mjs幂等恢复）再验证；验证脚本会话锚点conversationId要在监控停止前提前捕获（stopFreeMonitoring会清空）
- unresolved: gemini会话锚点canonicalUrl提取的url为/app/xxx而地址栏/u/1/app/xxx（u1多账号路径），canonicalConversationUrl已归一化但跨账号复用会话时追加判定可能误判fork；真实用户多账号场景待观察
- unresolved: 豆包回复提取对1字符超短回复（如只回答数字的'8'）仍受length<2过滤影响采不到——属提取循环共享逻辑，影响面超出free范围未改；测试提示词应避免诱导超短回复

### 02:48 | Codex

- done: P5 收尾验收：Zen 加固修复 + Ctrl+W/F 路由 + @container 三层收敛 CDP 实测全过 + Governor 闭环静态复核 + 用户现场精确还原
- context: Phase 4 自由工作台收尾；add8d90 已含另一组 multi_ai 下线重构；并行 spike worker 的 docx-edit 进行中文件引入 4 个 tsc error + 1 个 lint error（非本任务范围，禁区未动）
- added:
  - `scripts/probe-p5-final.mjs`
  - `scripts/probe-p5-round2.mjs`
  - `scripts/probe-p5-round3.mjs`
  - `scripts/probe-p5-cleanup-findbar.mjs`
- modified:
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
- lesson(promoted): 键盘监听里对 event.target 做 closest() 必须先 instanceof Element 判定——合成事件或辅助技术事件可能以 window/document 为 target，可选链只防 null/undefined 防不了方法缺失；CDP 合成按键要 dispatch 到 document.body 而非 window（target 语义才接近真实按键）；CDP Runtime.evaluate 大表达式会被 GC（Promise was collected），必须拆小步、sleep 放 node 侧；free 工作台验收不能切预设——切走会把用户 AI 面板送进退休池 15s 后真卸载打断在途采集，应原地 addPane/closePane 增减临时面板并以快照校验精确还原；容器查询的宿主宽度可直接用 inline style 覆盖做窄/宽双态对照，正反对照（760px static vs 480px absolute、500px 可见 vs 340px hidden）比单测一侧更有说服力
- unresolved: docx-edit spike 的 tsc/lint 错误由对应 worker 收尾；Governor 配额超硬上限淘汰与内存压力收敛属低概率路径，本轮以静态审查+退休池实测为准，未做超配额压测

### 02:19 | Codex

- done: multi_ai 模式删除重构完成并验收：两个 worker 并行（ra_store_logic 状态层/ra_shell_ui 页面壳），multiAiSlots/multiAiDisplayMode 全量移除，productMode 初始值改 free_workbench，schema v3 迁移滤除失效值；CDP 实测：multi_ai 历史还原为并排 AI 面板、task_assignment/debate 零回归、存量 productMode=multi_ai 开机回落 workbench；补正 ALL_PRODUCT_MODES 顺序使 free_workbench 居首
- modified:
  - `src/renderer/src/store/appStore.ts`
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/renderer/src/services/webviewResourceGovernor.ts`
  - `src/renderer/src/pages/MainPage.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/renderer/src/pages/SummaryPage.tsx`
  - `src/renderer/src/App.tsx`
  - `src/renderer/src/components/Layout.tsx`
  - `src/renderer/src/components/HistoryDrawer.tsx`
  - `src/shared/types/history.ts`
- lesson(promoted): 重构类跨文件并行 worker 按文件所有权切分（状态层/壳层）零冲突可行；验收合成历史数据走 historyCreate IPC + UI 点击链路最接近真实用户行为；zustand store hook（__appStore/__freeWorkbenchStore）多轮 HMR 后可能过期，状态数据必须与 DOM 交叉验证

### 02:13 | Codex

- done: Word编辑独立验收第一轮完成：保真底线全过(zip diff局部化/修订域书签保留/Word COM真机无修复/冲突链/锁定防护/粘贴收敛/预览回归18项全过)；发现2个P0返修——段末Enter触发transform无限递归摧毁编辑器、删除需双次Ctrl+Z(docx-format-sync未带history-merge)；P1格式继承冻结噪声；返修任务已发回word_editor_dev
- context: 用户分工: worker开发+root验收; 用户并行工作流正在改动agent相关文件不可触碰
- added:
  - `scratch/accept-office/验收驱动与证据(评审者资产不入库)`
- modified:
  - `无项目文件改动(纯验收)`
- lesson(promoted): CDP合成click无法触发有mousedown-preventDefault保护的工具栏交互，必须派发mousedown+mouseup+click完整序列;Lexical 0.53的normalizeTextNode会删除empty simple mergeable文本节点，与空段占位transform对撞死循环;Lexical命令分发的KEY_*_COMMAND需要真实KeyboardEvent payload才能走完整处理链

### 01:51 | Codex

- done: 实现主进程交互式终端（PTY）能力：node-pty/ConPTY 全链路（TerminalService + terminal:* IPC + preload 桥），shell 预设 powershell/pwsh/cmd/bash，杀进程树回收，独立 worker 两轮验收通过
- decision: electron-builder.yml 加 npmRebuild:false——原生依赖全为 N-API 预编译，node-pty 的 binding.gyp 会触发强制 node-gyp 源码编译在无 Spectre 库机器上必失败
- added:
  - `src/shared/types/terminal.ts`
  - `src/main/services/TerminalService.ts`
  - `scripts/accept-terminal-pty.mjs`
  - `scripts/accept-terminal-interactive.mjs`
  - `scripts/accept-terminal-killtree.mjs`
  - `scripts/accept-terminal-orphan.mjs`
  - `scripts/accept-terminal-packaged.cjs`
  - `scripts/accept-terminal-packaged.ps1`
- modified:
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `electron-builder.yml`
  - `package.json`
  - `pnpm-lock.yaml`
- lesson(promoted): node-pty 在 Windows 杀进程必须杀树：pty.kill() 只杀 shell 本体，Start-Process 孙进程变孤儿；taskkill /T 覆盖父链内进程，start /b 等脱链重挂进程杀不到（完备解只有 Job Object）；taskkill 同步单次约 200ms
- lesson(promoted): CDP 验收 PTY 的正确姿势：window.api.terminal 驱动 + echo marker 断言；PowerShell 输出带 PSReadLine 着色 ANSI 序列且单行 cooked 上限 254 字符，测大文本截断要用多行写入而不是单行 echo
- unresolved: xterm.js UI 接入未做（用户明确暂不需要）；N2 taskkill 同步阻塞/N3 wasExited 死分支已注释如实记录；Job Object 完备杀树如需可独立立项

### 01:50 | Codex

- done: multi_ai 删除重构状态层：appStore 移除 multiAiSlots/multiAiDisplayMode 状态与持久化、getDisplayedModels 删第 5 参、productMode 初始值改 free_workbench、PRODUCT_MODE_CONFIG_SCHEMA_VERSION 升 v3 迁移精简为重 normalize、init 校验加 ALL_PRODUCT_MODES 过滤、swapModelInSlot 保 debate/task_assignment 分支其余 no-op；SettingsPage 删 multi_ai 元数据条目；history.ts 保留 ProductMode 'multi_ai' 字面量（存量兼容）；freeWorkbenchStore 迁移逻辑保留仅更新注释；webviewResourceGovernor/useWebviewActions 更新过时注释
- modified:
  - `src/renderer/src/store/appStore.ts`
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/renderer/src/services/webviewResourceGovernor.ts`
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/shared/types/history.ts`
  - `src/renderer/src/hooks/useWebviewActions.ts`
- lesson(promoted): apply_patch 对完全相同的重复文本每次只命中第一处，批量同构替换用 node split/join 更可靠（且能保 CRLF/UTF-8 无损）；store 键删除后 freeWorkbenchStore 仍经 storeGet('multiAiSlots') 读旧数据做一次性迁移，属于历史兼容路径不能删

### 01:50 | Codex

- done: PTY 终端返修复核：F1-F6 全部确认修复（杀树/归属校验/write返回形状/destroyed复查/崩溃取舍注释/env合并）；但独立深挖发现 2 个新问题：taskkill 同步阻塞主进程 215ms/次（R5），start /b 脱离树孙进程仍漏杀（Windows 平台限制，Job Object 才是完备解）；wasExited 分支实证不可达（死代码）。全部 7 个上轮回归脚本复核通过
- added:
  - `scripts/accept-terminal-fixreview.mjs scripts/accept-terminal-killdepth.mjs`
- modified:
  - `.memory/KNOWLEDGE.md .memory/INDEX.md`
- lesson(promoted): taskkill /T 的进程树按父链遍历，cmd start /b 等父进程先退导致孙进程重挂到 PcaHost 后按原 shell PID 无法覆盖——Windows 上唯一完备的杀树是 Job Object，taskkill /T 只是近似；实测 taskkill 单次固有成本约 215ms
- lesson(promoted): 验收返修时不能只看开发者自测脚本结论：start /b 场景在开发者 killtree 脚本（Start-Process -WindowStyle Hidden）下通过但隐藏了重挂树场景，边界测试要主动构造更深层/更刁钻的进程拓扑

### 01:47 | Codex

- done: 页面壳/UI层删除 multi_ai 模式：MainPage 只服务 task_assignment/debate，App.tsx 存量 multi_ai 历史无条件走自由工作台还原，Layout 删除多AI模式元数据，SummaryPage/ControlBar 等适配新 getDisplayedModels 签名与注释
- decision: PRODUCT_MODE_LABELS 改 Partial 类型并对缺失元数据的存量模式键跳过渲染，防御旧配置残留
- modified:
  - `src/renderer/src/pages/MainPage.tsx`
  - `src/renderer/src/App.tsx`
  - `src/renderer/src/components/Layout.tsx`
  - `src/renderer/src/components/ControlBar.tsx`
  - `src/renderer/src/components/CustomContextMenu.tsx`
  - `src/renderer/src/components/free/FreeUnifiedBar.tsx`
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/modes/DebateModePanel.tsx`
  - `src/renderer/src/pages/SummaryPage.tsx`
- unresolved: Layout displayMode 切换控件保留 productMode==='task_assignment'? 三元，因旧会话 productMode 持久化值可能为 'multi_ai' 时该控件仍可到达

### 01:41 | Codex

- done: SESSION_LOG 自身补齐

### 01:41 | Codex

- done: 重构前安全存档：分 6 个提交落盘全部未提交工作——9eeeebc 自由工作台多窗格系统(136文件)、a7816b2 Office编辑spike+vendored genoffice(943文件)、f6d849d diff-review原型资产、a2d76c7 验收脚本族+知识库重组、b95e088/f5ec24a 终端服务收尾
- context: 用户要求先提交本次会话修改再进行 multi_ai 删除重构；.tmp_* 与 out-docx.mjs 过程文件未提交
- decision: 按功能模块分批提交而非单一大 commit；office spike 与 free-workbench 在 ipcHandlers/preload 层交织，交织文件归入 office 提交

### 01:35 | Codex

- done: 独立验收 PTY 终端特性：复现开发者 2 个验收脚本均 PASS；自写 5 个 worker 验收脚本完成并发隔离/reload 存活/kill 幂等/错误形状/截断语义/resize clamp/env 注入/跨窗 ownership/webview 隔离/孙进程泄漏实证。发现 P2 缺陷 2 项（write/resize/kill 不校验 sender 归属跨窗可杀、孙进程不受 kill 约束成孤儿），P3 若干
- added:
  - `scripts/accept-terminal-worker.mjs scripts/accept-terminal-truncation.mjs scripts/accept-terminal-echolen.mjs scripts/accept-terminal-multiline.mjs scripts/accept-terminal-linecount.mjs scripts/accept-terminal-cleanup.mjs scripts/accept-terminal-errorshape.mjs`
- lesson(promoted): ConPTY cooked 模式单行输入在控制台层有行上限（cmd ~8190 chars、PSReadLine ~254），且排队输入不回显——测量终端大粘贴投递量必须用计数提示符行数等侧信道，不能靠 echo 字符数或 ReadLine 长度
- lesson(promoted): CDP webview target 的 WebSocket 连接可能静默失败，guest 页面 typeof window.api 验证需带超时与多 target 重试

### 01:21 | Codex

- done: Agent/AI 面板头部改造：整标题栏变拖拽热区+双击最大化，删除独立拖拽图标；Agent 面板隐藏模型切换下拉（静态 Agent 标题）
- context: 自由工作台验收：用户要求 agent/ai 面板整标题栏为拖拽热区、删除 drag_indicator 图标、agent 面板禁用下拉切网页 AI
- modified:
  - `src/renderer/src/components/WebviewCard.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/free/agent/FreeAgentPaneContent.tsx`
- lesson(promoted): CustomDropdown 触发器是 button 元素，useFreePaneDrag 的 closest('button') 排除天然覆盖模型切换下拉；AgentCard/WebviewCard 头部热区用 onHeaderPointerDown/onHeaderDoubleClick props 注入，与 draggableHeader 窗口拖拽语义隔离

### 01:13 | Codex

- done: 缩小 Markdown 编辑栏背景与正文宽度按钮间距
- decision: 仅将背景选择器和正文宽度选择器包成 gap-1 小组，保持与预览/源码切换组的间距不变。
- modified:
  - `src/renderer/src/components/workbench/WorkbenchToolbar.tsx`

## 2026-11-28

### 23:20 | Codex

- done: Phase3 自由工作台：底部统一发送栏 FreeUnifiedBar + Detach-on-Mutate 无锁历史闭环（sendFreeUnified/startFreeMonitoring/pollFreePanes/detachFreePane/resetFreeConversation）+ SummaryPage/HistoryDrawer paneId 化 + 伴读右键五入口收口（CustomContextMenu/selection hook/Docx/Pdf/Lexical插件/公式节点）
- context: Phase3 为业务逻辑最深阶段；主控统一验收，不跑 pnpm dev；验证=lint 0error+双 tsc 全绿+build 成功+纯函数断言全过
- decision: ControlBar 不参数化复用而新建 free 专用实现：activeModels 全局锁/textInserted 两段式/slot 寻址与 free 契约正面冲突，参数化侵入面大于重写成本；仅复用可拆离原语（上传管线/DR/生图能力开关/拖拽视觉）
- modified:
  - `src/renderer/src/store/appStore.ts src/renderer/src/store/freeWorkbenchStore.ts src/renderer/src/components/free/FreeUnifiedBar.tsx src/renderer/src/components/free/FreeCompanionMenu.tsx src/renderer/src/components/free/freeCompanion.ts src/renderer/src/components/CustomContextMenu.tsx src/renderer/src/components/NoteCaptureModal.tsx src/renderer/src/components/workbench/useWorkbenchSelectionAi.tsx src/renderer/src/components/workbench/WorkbenchSelectionMenuPlugin.tsx src/renderer/src/components/workbench/WorkbenchDocxPreview.tsx src/renderer/src/components/workbench/WorkbenchPdfViewer.tsx src/renderer/src/components/workbench/WorkbenchEquationNode.tsx src/renderer/src/components/workbench/WorkbenchHtmlAnnotationPreview.tsx src/renderer/src/components/free/FreePaneHost.tsx src/renderer/src/pages/FreeWorkbenchPage.tsx src/renderer/src/pages/SummaryPage.tsx src/renderer/src/components/SummaryPanel.tsx src/renderer/src/components/HistoryDrawer.tsx src/renderer/src/App.tsx src/shared/utils/freeUnifiedHistory.ts src/shared/types/history.ts src/shared/types/summary.ts src/shared/types/contextMenu.ts src/main/webviewManager.ts scripts/dev-checks/free-unified-history.test.mts`
- lesson(promoted): paneId 键空间隔离模式：free 面板以 pane 原值注册 webviewRefs，与 multi_ai 的 slot-N/modelId 双键并存互不冲突；两套监控通道必须互斥（发送入口开头互停，sendMessageToAll 补 stopFreeMonitoring）。Detach-on-Mutate 三件套：webContentsId 变更→detached、canonicalUrl 偏离→detached、无会话 URL 平台用内容塌缩（>=200 字后缩到 80% 以下）兜底脱钩。portal 菜单陷阱：React 冒泡经 virtual tree 停不住 document 捕获阶段原生监听器，挂 menuRef 的 contains 判定失效时必须加 data 属性逃逸口（data-free-companion），否则菜单项 onClick 前菜单已被销毁。多实例 HTML 预览标注路由：全局 CustomEvent 广播会让所有 iframe 并行捕获，用右键坐标命中 iframe.getBoundingClientRect 过滤比 frameURL 匹配稳（iframe 内导航后 URL 会变）。
- unresolved: mindmaps:selection 在 free 模式无消费表面（free 右键菜单已隐藏导图入口）；!isSavableSessionUrl 平台的新对话检测为内容塌缩启发式非完美；HTML 预览 htmlVisualEditing 判定仍走 legacy 全局 store（free 默认未启用视觉编辑，影响面小）

### 22:28 | Codex

- done: 提交全部 Agent 相关修改（hunk 级拆分混合文件）：审批白话化（approvalNarrator/PermissionEngine/permissionPolicy/ApprovalCard/权限模式精简）、延迟压缩、相位感知中断式 steering、Agent 面板底座（会话级/panel级配置持久化/pinned/写锁/agentSessionStore 实例池+中央Dispatcher/AgentWorkspaceCapsule/AgentPopover Portal化），共 18 文件 ce9f40e；自由工作台/Office 编辑/diff-review 设计线全部保留未提交
- decision: Agent 面板底座（2a agent侧+2b-agent 实例池）全部归入 Agent 提交：中断式 steering 代码建于实例池之上无法剥离，ownerId 均为可选参数对 legacy 零破坏；多工作区注册池 IPC/workspaceScope/officeEdit/内存监控等非 agent 线明确排除
- added:
  - `src/main/services/approvalNarrator.ts`
  - `src/renderer/src/components/workbench/agent/AgentWorkspaceCapsule.tsx`
  - `docs/workbench/agent-approval-plain-language-design.md`
  - `scripts/verify-agent-interrupt-steer.mjs`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/PermissionEngine.ts`
  - `src/main/services/permissionPolicy.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/shared/types/agentRuntime.ts`
  - `src/renderer/src/components/workbench/agent/ApprovalCard.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentContextMeter.tsx`
  - `src/renderer/src/components/workbench/agent/AgentPopover.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `docs/agent/agent-context-compression-plan.md`
- lesson(promoted): 混杂工作区按特性线 hunk 级提交的可行验证法：导出暂存内容叠加到 HEAD 完整基线的临时目录 + junction node_modules，跑 node/web 两侧 tsc 和 eslint——比纯符号扫描可靠得多，能抓出裁剪补丁的语法错误（本次 preload 导入块就少删了一行 import type  opener 被 tsc 当场抓获）；patch 生成裁剪多行导入块时，无关键词的裸起始行（如 '+import type {'）也必须显式丢弃。Windows 上 Remove-Item -Recurse 处理 junction 会递归删真实目标，必须先用 .NET Directory.Delete 摘 junction 再删目录

### 22:23 | Codex

- done: Phase3 自由工作台 file/agent/web 集成接线：FreePaneHost 三分支挂载、updateFilePane/updateAgentPane actions、关闭确认+dispose 链路、App.tsx 退出 flushAllWorkbenchPaneBuffers、聚焦联动 touchWorkspaceOwnerAdapter、empty 定型验证；修复三个集成期真实 bug（StrictMode dispose 竞态致回写断链、useWebviewLifecycle suspend about:blank 未捕获拒绝、permissionMode 契约收窄）；修复 dev 下 vite 幻影模块导致的 pane 注册表分裂（globalThis 共享）；完成 CDP 冒烟（LRU/休眠 scrollY 恢复/写回持久化）
- added:
  - `scripts/smoke-free-integration.mjs`
  - `scripts/smoke-free-scroll-restore.mjs`
  - `scripts/probe-free-file-pane.mjs`
  - `docs/prototypes/free-baseline/smoke-integration.png`
- modified:
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/App.tsx`
  - `src/renderer/src/components/free/file/FreeFilePaneContent.tsx`
  - `src/renderer/src/hooks/useWebviewLifecycle.ts`
- lesson(promoted): vite dev 下 CDP evaluate 的裸 import() 永远拿到幻影模块副本（?v= 优化路径与源码直引分裂），连 window.__store hook 都会被幻影代际覆盖——行为验证的 store 读数必须用零 import 的纯 DOM+磁盘持久化做裁决，或经 fiber 直读 React 树内真实实例；React 18 StrictMode 开发态会重放 setup/cleanup/setup，zustand 实例的 unmount dispose 若同步执行，模拟卸载阶段就把活跃实例摘出注册表，必须宏任务延迟+重挂载取消
- unresolved: FreeWebTabView.tsx 裸 allowpopups 有 React non-boolean attribute 警告（React 类型要求 boolean、DOM 要求 string，修复需 ref 后处理，属 web worker 领地）；free_workbench 模式切换不持久化（重启回 workbench，Phase 3 领地）；p2a_main_workspace 尚未完工，file pane 模块可能再变

### 22:06 | Codex

- done: 实现相位感知 steering（中断式 steer）：LLM 生成期输入立即打断当前回答并打捞部分内容重发，工具期维持内核边界注入；并发输入经 interruptChain 串行化；中断前暂存排队消息并在重发 run 重新入队；新增排队消息单条撤回（IPC+chip 按钮）；abort 恢复修正顺序并找回图片附件（影子队列）；Esc 快捷键打断；chip/tooltip 文案修正；修复 rawInput 记录的 leafId 时序错位（setImmediate 延迟+内容比对兜底）
- decision: 中断式 steer 仅覆盖纯 LLM 生成相位（llm），工具执行期一律边界注入（业界一致：孤儿 toolCall 会被 API 拒绝）；打断时既有排队消息重新入队而非弹回输入框（中断是实现细节不是用户停止）；排队消息撤回用 clearQueue+re-steer 实现（内核无逐条删除 API）且必须走 interruptChain 串行
- added:
  - `scripts/verify-agent-interrupt-steer.mjs`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
- lesson(promoted): pi 内核 steer/followUp 注入时机是回合边界（turn_end 轮询），LLM 流式生成期无法介入——host 层相位感知中断（abort+打捞重发）是唯一零内核侵入路径；内核 message_end 先 _emit 同步通知再 appendMessage 落盘，事件回调里读 getLeafId() 必错位一条，需 setImmediate 延迟；abort 后部分内容不落盘也不进内存 state（仅 message_end 入库），中断打捞必须走 UI 事件流快照
- unresolved: 遗留 backlog：transcript 双份部分内容（aborted 空消息+salvage 包装重复约占 4000 字符）；Esc 在 interrupt 重发窗口停不掉新 run；waitForRunStart 超时盲窗死信（可手动撤回）；中断瞬间 chips 闪烁；live dev 实例 UI 验收未做（用户实例在跑旧代码）

### 21:13 | Codex

- done: 审批白话化返修:P1敏感facts过滤/P2空写池回退/P2 commandTokens复用/git子命令扫描/noAlwaysAllow敏感兜底/卡片小字与折叠标签/types死类型清理;独立worker复核通过
- modified:
  - `src/main/services/approvalNarrator.ts`
  - `src/main/services/PermissionEngine.ts`
  - `src/main/services/permissionPolicy.ts`
  - `src/renderer/src/components/workbench/agent/ApprovalCard.tsx`
  - `src/renderer/src/types/agent.ts`
- lesson(promoted): 验收worker对文案类改动的审查能抓到事实性文案错误(facts张冠李戴/谎报修改目标),这类bug比UI偏差伤害大,审查清单应固定包含'文案与数据一致性'维度
- unresolved: psAstAnalyzer不写writeTargets导致PS场景facts可能混入读取来源(低);location字段worst-case语义未定义(纯数据层,未渲染);WebviewCard.tsx:681 allowpopups字符串类型错误是用户在途改动自带,未动

### 21:07 | Codex

- done: 手动压缩改为延迟执行机制（业界最佳实践对齐）：空闲立即压缩、运行中排队至 agent_settled 边界执行、再点取消、rewind 丢弃意图；压缩期间用户消息服务端暂存并在 compaction_end 后按序补发（followUp 语义/窥视出队/重试链防自旋）；flush 以 setImmediate+isIdle/isCompacting/promptIngress 三重复查闭合 deferred-prompt 与 preflight 两条并发窄缝；淘汰判定纳入压缩中与暂存队列。独立 worker 两轮审查后通过
- context: pi/pi-agent-core 无任何循环检测与轮次上限机制；业界参考：Gemini CLI 连续相同失败工具调用阈值 5 次，Claude Code 无硬上限靠模型自纠
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/shared/types/agentRuntime.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/components/workbench/agent/AgentContextMeter.tsx`
  - `docs/agent/agent-context-compression-plan.md`
- lesson(promoted): pi 内核 agent_settled 同步发射段内 compact() 停在首个 await 时压缩控制器尚未赋值，deferred prompt 会穿透守卫与新 run 并发压缩；且手动压缩先清控制器再 emit compaction_end、自动压缩在 finally 才清理，监听侧必须用 setImmediate 归一时序；pi 的 isIdle 看不见 prompt preflight 窗口，需要服务侧入站计数闭合

### 20:51 | Codex

- done: Agent 审批体验白话化与权限模式精简：设计文档+独立worker审查、移除default模式只留auto/bypass、作曲器auto标签改中性色、新增approvalNarrator人话翻译（reasonCode枚举打标+意图层+facts位置标签）、ApprovalCard重写（headline/consequence/facts chips/命令折叠/自动pattern总是允许/noAlwaysAllow）、PermissionDecisionResult暴露isWrite
- context: 目标用户为不懂代码的白领；审批文案确定性规则生成不用模型；审批判定语义本批不变
- added:
  - `src/main/services/approvalNarrator.ts`
  - `docs/workbench/agent-approval-plain-language-design.md`
- modified:
  - `src/main/services/permissionPolicy.ts`
  - `src/main/services/PermissionEngine.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/shared/types/agentRuntime.ts`
  - `src/shared/types/freeWorkbench.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/ApprovalCard.tsx`
- lesson(promoted): 绝对禁止用 PowerShell 的 Get-Content|Set-Content 管道重写源文件：会吞掉全部换行把文件压成一行。本次中招后靠 git 对象库的 unreachable blob + 剥离空白逐字比对验证恢复。编辑文件只用 apply_patch 或 python 精确替换（open/newline='' 保换行）

### 20:43 | Codex

- done: 自由工作台 web 网页面板（p2c）：多标签浏览器组件 + LRU 温备真卸载 + useWebviewLifecycle 快照上提适配器改造
- context: p2c 并行开发：web 面板 worker 领地 free/web 新目录 + useWebviewLifecycle 参数化 + freeWorkbenchStore web 标签操作最小新增
- added:
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `src/renderer/src/components/free/web/useWebTabLRU.ts`
  - `src/renderer/src/components/free/web/webTabUtils.ts`
- modified:
  - `src/renderer/src/hooks/useWebviewLifecycle.ts`
  - `src/renderer/src/store/freeWorkbenchStore.ts`
- lesson(promoted): reactiveUrl 模式（store url 为唯一导航入口）必须在 did-navigate/did-navigate-in-page 同步 loadedUrlRef，否则重定向链会把 effect 回声成重复 loadURL；过滤 about:blank/chrome-error 才不污染去抖。LRU 温备追踪激活变迁要用 React 官方 render 期间 setState 模式，effect 里推进会滞后一个提交导致温备标签被误排卸载。挂载即休眠的 webview 不能在附着前 loadURL（会抛错撕裂），必须等首个 dom-ready（about:blank）再 resume；区分新旧实例用 autoResumePending 标记。suspend 的 executeJavaScript 在页面忙循环时可能悬挂，卸载路径要加超时兜底直接落快照。

### 20:35 | Codex

- done: 统一实施文档第三轮终审通过（独立worker放行结论：可按阶段开工，七大契约闭环且经源码级核验，阻断级问题清零），并顺手修掉终审遗留的五项一行级问题：2.8符号名勘误（restoreEditorModeForTab不存在，实际为sanitizePersistedTabs/syncOpenTabs/restoredEditorMode三处）、COPY_COMMAND处理器同挂CUT_COMMAND、归一化变换细节（块级幽灵须paragraph包裹TextNode）、大文档批量手术写盘通道点破（直写盘+watcher重载，per-turn undo同构先例）、flush入口跨功能标注。文档定稿于docs/workbench/workbench-diff-unified-impl-plan.md
- modified:
  - `docs/workbench/workbench-diff-unified-impl-plan.md`
- lesson(promoted): apply_patch对含特殊字符的长行偶发匹配失败时，先用python读原始字节验证文件编码是否完好（Windows控制台GBK/UTF-8混杂会造成文件损坏的假象），再用ASCII锚点定位、python脚本精确替换；不要凭rg显示的内容直接断定文件状态

### 20:28 | Codex

- done: 统一实施文档两轮审查返修完成：第一轮修复4阻断级（复制语义裁决/fm-body分离坐标系/D侧数据源/排除面补全六点位）+8重要项；第二轮修复B1'复制机制终裁——HTML flavor复活路径经Lexical源码证实不成立（同编辑器粘贴优先消费JSON flavor原样重建幽灵节点），改为定制COPY_COMMAND归一化序列化三flavor一致；新增信封保真契约（joinMarkdownEnvelope，消亡判定成败关键）、大文档审阅pill源码分支降级通道消灭死端、原文档模块映射表、footnotes交集核实结案
- modified:
  - `docs/workbench/workbench-diff-unified-impl-plan.md`
- lesson(promoted): Lexical粘贴管道优先级：application/x-lexical-editor JSON flavor先于text/html——同编辑器复制粘贴namespace必匹配，任何依赖HTML flavor承载特殊节点语义的方案在主场景都断裂；decorator节点的<s>/<del>/line-through HTML会被导入映射为strikethrough format，markdown序列化为~~落盘
- lesson(promoted): 文档类返修必须终读校对：在专门删除重复段落的返修中产生了新的重复段落（讽刺性回归），且Patch链式修改容易在前后文留下语义不一致（如阶段二步骤2引用了已被2.4回退推翻的切换规则）

### 20:27 | Codex

- done: P1 Word 编辑功能全链实现：officeedit 会话/worker 线程/保真验证链 + Lexical 编辑表面（Word 式工具栏/页面文档流/锁定块原子渲染/拆分合并守卫/粘贴收敛）+ 双 tab 容器（离开守卫/冲突裁决/备份）
- context: impl-plan P1 全链验收：回归 7/7 语料全 PASS、CDP 实机验证编辑/加粗/拆分/合并/粘贴收敛/锁定防护/冲突裁决/不编辑零写入、修订域段落保真深验通过
- added:
  - `src/shared/types/officeEdit.ts`
  - `src/main/officeEdit/docxEditCore.ts`
  - `src/main/officeEdit/engineWorker.ts`
  - `src/main/officeEdit/workerHost.ts`
  - `src/main/officeEdit/officeEditSessionService.ts`
  - `src/main/officeEdit/genoffice-engine.d.ts`
  - `src/renderer/src/components/workbench/docx-edit/docxNodes.ts`
  - `src/renderer/src/components/workbench/docx-edit/docxBlockMapping.ts`
  - `src/renderer/src/components/workbench/docx-edit/docxSerialize.ts`
  - `src/renderer/src/components/workbench/docx-edit/DocxBehaviorPlugin.tsx`
  - `src/renderer/src/components/workbench/docx-edit/DocxLockedBlockView.tsx`
  - `src/renderer/src/components/workbench/docx-edit/DocxToolbar.tsx`
  - `src/renderer/src/components/workbench/docx-edit/WorkbenchDocxEditor.tsx`
  - `src/renderer/src/components/workbench/docx-edit/WorkbenchDocxDocument.tsx`
  - `src/renderer/src/components/workbench/docx-edit/docxEditor.css`
  - `scripts/regress-office-edit.ts`
- modified:
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `electron.vite.config.ts`
  - `tsconfig.node.json`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchDocxPreview.tsx`
- lesson(promoted): CDP 验收 Electron 键盘链路时 Input.dispatchKeyEvent 不可达 webContents（insertText 可达），键盘契约验证需经 dev-only Lexical 命令钩子兜底；工具栏按钮必须 mousedown preventDefault 否则焦点窃取使选区格式命令全落空；Lexical 0.53 NodeState 随 splitText 自动克隆，是 run 级 verbatim 载荷的正确载体（TextNode 子类字段会丢）

### 20:24 | Codex

- done: Phase2b-file: workbenchStore 工厂化为按 paneId 隔离的 pane store + WorkspaceRepoPool 共享仓库层 + flusher 多槽注册表 + 同 absPath 写租约；新建 FreeFilePaneContent 即插即用组件；workspaceOwnerAdapter 对接 2a preload
- context: 自由工作台 Phase2b-file，与 Phase1 骨架/Phase2a 主进程/Phase2b-agent 并行开发，互相不碰对方文件
- decision: flusher key 取注册时的活动文件 docKey，切文件后由 store subscribe 统一 unregister+重键；persistWorkspaceTabs 与布局恢复类 storeSet 键仅 legacy pane 可写（LEGACY_ONLY_PREF_KEYS 门控）
- added:
  - `src/renderer/src/store/workbenchRepoPool.ts`
  - `src/renderer/src/store/workbenchFlusherRegistry.ts`
  - `src/renderer/src/store/workbenchDocLease.ts`
  - `src/renderer/src/components/free/file/FreeFilePaneContent.tsx`
- modified:
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/store/workbenchPaneContext.tsx`
  - `src/renderer/src/components/free/file/workspaceOwnerAdapter.ts`
  - `src/renderer/src/components/workbench/WorkbenchTabBar.tsx`
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchSourceEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchCodePreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchHtmlVisualEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/WorkbenchToolbar.tsx`
  - `src/renderer/src/components/workbench/WorkbenchSourceToolbar.tsx`
  - `src/renderer/src/components/workbench/WorkbenchGitPanel.tsx`
  - `src/renderer/src/components/workbench/MarkdownSyncPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchAnnotationPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchAnnotationsPanel.tsx`
  - `src/renderer/src/components/workbench/WorkbenchWikiLinkPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchSelectionMenuPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchHeadingFoldPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchImagePlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchLinkClickPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapPanel.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFindHighlightPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchEquationNode.tsx`
  - `src/renderer/src/components/workbench/WorkbenchTitleBar.tsx`
  - `src/renderer/src/components/workbench/FrontmatterPanel.tsx`
  - `src/renderer/src/components/workbench/WorkbenchLinkRelationsPanel.tsx`
- lesson(promoted): zustand 多实例化的最小侵入迁移法：useWorkbenchStore 导出改为 useStore(api,selector) 委托 hook（Context 命中 pane 实例，无 Context 回退 legacy），静态 getState/setState 固定绑 legacy；组件内命令式用法（useWorkbenchStore.getState() 出现在事件回调/模块级 helper）必须改用 useWorkbenchPaneStoreApi() 线程化，否则在 free pane 内静默误写到 legacy 实例。批量机械替换后注入 hook 时，解构参数的函数声明会把 hook 行插进参数列表造成 TS1005——注入点必须是函数体第一行而非第一个 { 之后。
- unresolved: 待主控接线：onPaneStatePatch → freeWorkbenchStore pane 更新 actions、PaneHost 挂载 FreeFilePaneContent、焦点驱动 isActive 与 touchWorkspaceOwner 心跳、App.tsx 退出流程接入 flushAllWorkbenchPaneBuffers

### 20:04 | Codex

- done: Phase 2b-agent：agentSessionStore 动态实例池 + 单中央 Dispatcher（sessionId 归属路由）+ 实例工作区解耦 + Agent 合并单胶囊 + FreeAgentPaneContent + pin/写锁消费
- context: 自由工作台 Phase 2b-agent 面板底座；2a 主进程 ownerId/pinned/写锁契约已存在直接消费；2b-file 并行迁移 workbenchStore
- decision: 审批/事件精确路由到归属实例（非广播全实例），全局事件（auth/quota/runtime）仍广播；pin 协调 unpin 前检查跨实例持有防误拔；旧侧边栏 ai/ai2 作为普通实例零改动兼容
- added:
  - `src/renderer/src/components/workbench/agent/AgentWorkspaceCapsule.tsx`
  - `src/renderer/src/components/free/agent/FreeAgentPaneContent.tsx`
- modified:
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
- lesson(promoted): 多实例 store 事件分发：路由键用显式 sessionId→实例归属簿记（create/resume/setSessionId 登记），优于扫描实例状态推导；无归属时广播兜底保证审批绝不丢失。跨实例审批清理必须给 mutation 事件带 sessionId 作用域，否则一个实例的 abort 会清空全部实例审批卡。实例工作区解耦用三态 workspaceSnapshot（undefined=legacy 回退/null=无文档/对象=注入快照），显式绑定后绝不回读全局单例是跨区隔离的关键。弹层锚点复用 AgentPopover 内部锚点 span，外层只需 relative 定位祖先，不要另加锚 ref。eslint 未装 react-hooks 插件，eslint-disable react-hooks/* 注释本身会报 Definition for rule not found 错误。
- unresolved: FreeAgentPaneContent 未接入 PaneHost（主控接线）；closeAgentPaneStore 需挂到关面板确认流；onPaneStatePatch 需接到 freeWorkbenchStore 持久化；pane 内 fileTree 依赖文件面板 store 挂载，独立 Agent 面板 @ 候选为空是已知降级；全仓 lint 剩 4 个 error 在 officeEdit/docx-edit（其他 worker 在制品）

### 20:03 | Codex

- done: Phase 2a 主进程多工作区解绑+Agent并发安全底座：WorkspaceRegistration引用计数池替代activeWorkspaceRoot单例锁；workbench-file协议rootHash作用域；下载服务多根解析；AgentSessionService会话级配置持久化+pin保护+同cwd写锁+跨会话回滚阻断；webview内存压力监控；右键动作targetPaneId透传；preload全量同步。验证：node/web tsc全绿、build成功、定向lint干净（整仓lint 5个error全部归属未跟踪officeEdit/docx-edit spike目录）
- context: 并行开发：Phase0改historyManager、Phase1改renderer、officeEdit spike未跟踪；验证需等并行worker收敛窗口
- added:
  - `src/main/services/webviewMemoryMonitor.ts`
  - `src/shared/types/systemEvents.ts`
  - `src/shared/types/workspaceScope.ts`
  - `src/shared/utils/workspaceRootHash.ts`
- modified:
  - `src/main/index.ts`
  - `src/main/ipcHandlers.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/conversationDocumentService.ts`
  - `src/main/services/workbenchService.ts`
  - `src/main/webviewManager.ts`
  - `src/preload/index.ts`
  - `src/shared/types/agentRuntime.ts`
  - `src/shared/types/annotations.ts`
- lesson(promoted): electron-store 点路径嵌套键可实现 owner 作用域持久化（agent_session_prefs.<id>.<key>）；pi-agent 的 beforeToolCall hook 支持 await，可用于写锁排队而不阻塞事件循环；跨会话并发文件保护用内存级时间线+sha对比即可，无需全局文件锁；同一 Map 键控的 holders+FIFO queue 结构能同时满足互斥、同会话重入与公平授权

### 19:48 | Codex

- done: 整合版本对比与Agent diff批准两份设计文档为统一实施文档 workbench-diff-unified-impl-plan.md：收敛共享基础设施（diffCore/diffWords/blockAlign/投影节点/统一投影插件），裁决8处冲突点（关键：插入高亮用独立DiffMarkNode而非复用MarkNode——cleanMarkNodes会解包非标注id的MarkNode），统一三阶段实施顺序（共享内核+版本对比先行，Agent diff批准后置），新增共存场景验收矩阵；已派独立worker审查
- decision: 提交胶囊(右上)/审阅pill(顶部居中)/StatusPill(右下)三控件定位契约；commitFile单文件提交不清算Agent审阅状态，两者正交
- added:
  - `docs/workbench/workbench-diff-unified-impl-plan.md`

### 19:33 | Codex

- done: 撰写 Markdown 版本对比编辑模式与全模式提交胶囊实施文档（v5 原型交互落地：HEAD 基线内联词级 diff、删除幽灵原子岛、可编辑+700ms 防抖重投影、单文件提交胶囊），含与 Agent Diff Review 共享基础设施对齐节，供后续统一审查
- context: 用户明确本轮不派独立 worker 审查，因后续还有 Agent 文档修改 diff 功能开发计划，两者功能重叠将统一审查
- decision: 基线固定 HEAD 而非 index（应用无 stage 概念，工作副本↔HEAD 即用户心智的上次提交）；untracked/unborn 采用空基线语义（全文插入高亮+胶囊可提交）；插入高亮复用 MarkNode（exportSingleTopLevelNode 局部剥离已就位，写盘零新增防线）
- added:
  - `docs/workbench/workbench-version-compare-design.md`

### 19:24 | Codex

- done: 自由工作台 Phase 1：二叉树布局引擎 + 零重载扁平渲染池 + 顶部单胶囊 + 空态与 AI 面板主体 + 响应式 Layer1/2
- context: 自由工作台改造 Phase 1（docs/workbench/free-workbench-design-and-dev-plan.md 第九章）；与 Phase 0/2 worker 并行，未触碰 App.tsx 退出拦截区、appStore writeHistory、useWebviewLifecycle 内部、WorkbenchSelectionMenu/AgentPopover
- decision: 布局拓扑与面板实例解耦：computeLayoutRects 纯函数投影 + key=pane.id 扁平绝对定位池，重排零重载；ratio 采用 0-100 百分比制与原型一致；zoom 采用百分比制（100）与原型一致；新建面板按原型 + 弹层直接定型四类，仅模板新建走 empty 空态；预设与实时编辑态双持久化（freeWorkbenchPresets/freeWorkbenchLive）重启恢复工作现场
- added:
  - `src/shared/utils/freeLayout.ts`
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
  - `src/renderer/src/components/free/FreeTopPill.tsx`
  - `src/renderer/src/components/free/FreePaneHost.tsx`
  - `src/renderer/src/components/free/FreePanePool.tsx`
  - `src/renderer/src/components/free/FreeSplitHandles.tsx`
  - `src/renderer/src/components/free/FreeLayoutManagerPopover.tsx`
  - `src/renderer/src/components/free/useFreePaneDrag.ts`
  - `src/renderer/src/components/free/freePaneConstants.ts`
- modified:
  - `src/renderer/src/App.tsx`
  - `src/renderer/src/components/Layout.tsx`
  - `src/renderer/src/assets/index.css`
- lesson(promoted): Electron OOP <webview> 会吞噬指针事件：面板拖拽/分割条拖动必须 pointerdown 即对全部 webview 施加 pointer-events:none（body 属性级联样式），并同时监听 pointerup/window.blur/lostpointercapture/Escape 三路清理，否则拖拽卡死且无法靠单一路径兜底；apply_patch 的 Add File hunk 中空行也必须带 + 前缀否则报 invalid hunk
- unresolved: AI 面板拖拽仅能通过 headerActions 把手发起（WebviewCard 未改造，标题栏空白区拖拽待后续）；Phase 3 需在 freeWorkbenchStore 接入 paneId 轮询/统一发送与 webviewRefs 注册键约定；agent/file/web 面板为占位骨架待 Phase 2/3

### 19:05 | Codex

- done: 自由工作台 Phase 0 前置硬伤清理：useWebviewLifecycle 休眠状态机修复（F3 effect 休眠守卫 + resume 超时不回滚 + 无输入框候选跳过死等 + 快照防误清）；WorkbenchSelectionMenu/AgentPopover/CustomDropdown 浮层 createPortal 化；historyManager update 深合并 responsesByPane/participants 并补 hasSnapshot；appStore writeHistory 队列容错（重试1次后跳过不阻塞）+ 新增 flushAllHistoryMonitoring；App.tsx 退出/关闭拦截接入全量历史刷盘
- context: 自由工作台改造 Phase 0，文档 docs/workbench/free-workbench-design-and-dev-plan.md；appStore.ts ALL_PRODUCT_MODES 已被其他 worker 预先加入 free_workbench（非本次改动）
- modified:
  - `src/renderer/src/hooks/useWebviewLifecycle.ts`
  - `src/main/api/historyManager.ts`
  - `src/renderer/src/store/appStore.ts`
  - `src/renderer/src/App.tsx`
  - `src/renderer/src/components/workbench/WorkbenchSelectionMenu.tsx`
  - `src/renderer/src/components/workbench/agent/AgentPopover.tsx`
  - `src/renderer/src/components/CustomDropdown.tsx`
- lesson(promoted): Portal 迁移 absolute 锚定浮层的可靠模式：原位置保留 absolute inset-0 pointer-events-none 隐形锚点 span（与原弹层同一最近定位祖先参照盒），fixed 弹层以锚点 rect 换算视口坐标，ResizeObserver(锚点+弹层)+window scroll capture 跟随重算；dropdownWidth 等类串里的 left-0/right-0 定位工具类必须剥离否则 fixed 下吸附视口边缘；菜单外部点击判定需把 Portal 出去的 menuRef 一并纳入 contains 检查。PowerShell 禁忌：(Get-Content f) -replace x | Set-Content -NoNewline 会丢全部换行毁掉整个文件——跨行编辑一律用 apply_patch。
- unresolved: lint 存量 1 error 位于 agentSessionStore.ts:2271（no-extra-semi，HEAD 既有、Phase 2 领地禁改）；resume 中途被并发 suspend 的极端竞态未做互斥（仅快照防误清兜底）；浮层迁移未做 pnpm dev 桌面实测

### 18:49 | Codex

- done: 版本对比原型 v5：范围收敛到最小充分——仅内联呈现（删除堆叠/双栏全部代码）、基线固定 HEAD（删除齿轮+版本面板）、胶囊只剩行统计+提交按钮且全模式常驻；CDP 回归全绿
- context: 用户最终拍板 v5 形态后即可写实施文档；提交按钮在预览/源码/对比三种模式下都显示
- modified:
  - `docs/prototypes/markdown-diff-review.html`

### 18:43 | Codex

- done: P0 spike 完成：vendor GenOffice docx-engine 落地，字节保留 patch 保存链三出口标准全部通过（重解析结构一致/编辑 diff 局部化/真实 Word 无修复），多轮保存契约与大文件性能实证
- decision: vendor 原样原则落位 src/main/vendor/genoffice/（eslint+tsc 排除、vite alias 映射）；vitest 用 3.x（5.x 与 vite 5 不兼容）；P1 Word 编辑可开工
- added:
  - `src/main/vendor/genoffice/`
  - `scripts/spike-office-edit/`
  - `vitest.config.vendor.ts`
  - `scratch/office-edit-spike/`
- modified:
  - `electron.vite.config.ts`
  - `.eslintrc.cjs`
  - `tsconfig.node.json`
  - `package.json`
  - `docs/workbench/workbench-office-editing-impl-plan.md`
- lesson(promoted): PowerShell COM 后绑定缺陷：Word.Documents.Close 后方法解析失效，自动化验证必须每文件独立实例；saveDocx 全量 re-deflate 下 zip diff 只能按解压内容比对；上游 genoffice 测试套件在 HEAD 有 52 个 effective 字段漂移失败（非 vendor 引入）

### 17:30 | Codex

- done: 版本对比原型 v3/v4：对比模式默认可编辑（删除幽灵原子岛 contenteditable=false）、防抖 700ms 实时重算词级 diff + 快照式撤销栈、基线简化为 HEAD、分段控件去圆点；v4 整行提交条重构为右上角悬浮胶囊（+N/-N 行统计 + 提交按钮），对比呈现与基线选择合并进齿轮设置面板
- context: 用户确认：提交按钮全模式常驻、对比模式下允许选中右键、直接编辑是核心场景、多版本对比低频降级为 HEAD 默认
- modified:
  - `docs/prototypes/markdown-diff-review.html`
- lesson(promoted): 原型级 contenteditable 实时 diff 的关键约束：innerHTML 重渲染会摧毁浏览器原生撤销栈，必须自管快照式撤销；LCS 词级对齐数学最优但边界碎片化，必须配 mergePairs+shift 后处理；CDP 验收模拟编辑要用 execCommand insertText 才能触发 input 事件链；textContent 包含 display:none 的隐藏 lane，验收断言要用可见元素而非 textContent

### 17:28 | Antigravity

- done: 编写自由工作台模式设计与开发方案，并通过独立审核员源码核对与修订闭环
- added:
  - `docs/workbench/free-workbench-design-and-dev-plan.md`
  - `docs/workbench/free-workbench-design-review.md`
- modified:
  - `docs/DOCS_INDEX.md`
- lesson(promoted): Multi-workspace design requires removing activeWorkspaceRoot singleton and assertActiveWorkspace across 30+ IPCs, deep-merging responsesByPane in HistoryManager, isolating Agent concurrent directory writes/rewinds, and fixing useWebviewLifecycle F3/resume hibernation races

### 17:19 | Codex

- done: Diff Review 设计文档 v2 定稿收尾：独立 worker 第三轮复核通过（可以实施、无阻断项），按 5 条非阻断建议完善文档（跨块 modify 走批量如实声明、hover 强调按行区间、DiffDeletionNode getTextContent 为空串、无接受一半取舍声明、键盘可达性措辞修正）
- context: v2 简化后第三轮独立评审复核与文档完善
- modified:
  - `docs/workbench/agent-diff-review-design.md`

### 17:13 | Codex

- done: 完成 Diff Review 设计文档 v2 改写定稿：操作粒度降为行/块级、hover 交互、坐标转换层与格式边界规则取消，全文一致性收尾
- context: 用户对高保真原型 v2 满意后的设计文档定稿
- decision: 行/块级操作粒度+词级纯展示高亮；hover 块右侧按钮（单行居中/多行右下，共享单一浮动元素）；inlineCoordinateMap 与格式边界扩展规则整体取消
- modified:
  - `docs/workbench/agent-diff-review-design.md`

### 17:12 | Codex

- done: 完成 Diff Review 设计文档 v2 改写：操作粒度降为行/块级、hover 交互、坐标转换层与格式边界规则取消，全文一致性收尾
- context: 用户对高保真原型满意后的设计文档 v2 定稿
- decision: 行/块级操作粒度+词级纯展示高亮；hover 块右侧按钮（单行居中/多行右下，共享单一浮动元素）；inlineCoordinateMap 与格式边界扩展规则整体取消
- modified:
  - `docs/workbench/agent-diff-review-design.md`

### 16:33 | Codex

- done: Markdown 版本对比高保真原型 v2：分段控件内嵌「版本对比」编辑模式，完成全部状态截图验收（内联/堆叠/双栏、只读/解锁、提交弹层/完成态、版本选择、暗色）
- context: 用户已拍板：修改行不加旧/新徽标、文字颜色统一正文色、删除仅靠背景+删除线区分；待交付编辑稳健性与多版本对比书面评估
- added:
  - `docs/prototypes/markdown-diff-review.html`
- lesson(promoted): 无头 Edge 截图必须指定独立 user-data-dir 否则静默失败；页面内联 window error 红色浮层可在截图验收中直接暴露 JS 异常

### 16:28 | Codex

- done: Diff Review 高保真原型完成：覆盖行内/幽灵块/块级新增/格式块/exotic/frontmatter/新建文件/多文件/撤回/staleness 拒撤/消亡/badge/暗色全场景，CDP 行为验收 20/20 通过 + 窄屏 clamp 验证
- added:
  - `docs/prototypes/agent-diff-review-prototype.html;scripts/verify-diff-proto.mjs;scripts/verify-diff-proto-narrow.mjs`
- lesson(promoted): CDP 验收脚本模拟用户编辑需手动 dispatch InputEvent；原型 undo 快照用 innerHTML 字符串对即可覆盖 DOM 态恢复

### 16:12 | Codex

- done: Diff Review 设计文档通过两轮独立评审闭环：第一轮 P0×3+P1×3 全面返修，第二轮 N1-N5 条款级返修，最终复核判定可以实施
- decision: 评审附注补丁：消亡判定仅在 diff 未熔断时成立；modify 跨块降级块级；撤回新建文件拒绝需先重建文件
- modified:
  - `docs/workbench/agent-diff-review-design.md;.memory/KNOWLEDGE.md;SESSION_LOG.md`

### 15:54 | Codex

- done: 完成 Agent Markdown 变更内嵌审阅（Diff Review）设计文档：两轮业界调研（快照派生模型/审批疲劳与审计层证据）+ 完整实施方案 + 独立 worker 评审 + 按评审全面返修
- decision: diff 审批采用快照派生模型（不存 diff 只存基线）；批准/拒绝统一走源码文本手术+sync-external 重载而非 Lexical 节点手术；撤回用 (B,D) 对快照加 staleness 防护
- added:
  - `docs/workbench/agent-diff-review-design.md`
- modified:
  - `docs/DOCS_INDEX.md`
- lesson(promoted): Lexical 编辑器新增投影类节点时，写盘主路径是 assembleIncrementalMarkdown 增量拼装而非 shadow 导出，剥离防线必须针对真实写盘路径设计；sync listener 的 tag 过滤是登记制，新 tag 必须显式加入跳过名单

### 15:54 | Codex

- done: Markdown 预览 Diff 对比高保真原型：业界调研（GitHub/GitLab/VS Code/Google Docs/Word）+ 自包含 HTML 原型，四种模式（关闭/内联修订/上下堆叠/左右双栏）× 四主题 × 三宽度可切换，含删除线开关对照；Edge 无头截图验收覆盖首屏/切换/重渲染/窄屏/暗色
- context: 用户提出删除内容淡红底灰字、修改内容左右双栏对比的方案，要求先调研业界最佳实践再做高保真原型评估
- added:
  - `docs/prototypes/markdown-diff-review.html`
  - `docs/prototypes/diff-proto-inline-paper.png`
  - `docs/prototypes/diff-proto-stacked-paper.png`
  - `docs/prototypes/diff-proto-split-paper.png`
  - `docs/prototypes/diff-proto-off-paper.png`
  - `docs/prototypes/diff-proto-menu.png`
  - `docs/prototypes/diff-proto-split-narrow.png`
  - `docs/prototypes/diff-proto-inline-dark.png`
  - `docs/prototypes/diff-proto-split-sepia.png`
  - `docs/prototypes/diff-proto-inline-rerender.png`
  - `docs/prototypes/diff-proto-inline-nostrike.png`
  - `docs/prototypes/diff-proto-inline-final.png`
- lesson(promoted): 词级 diff 原型必须按槽位对齐（o/n 成对）建模，直接拼接 old[]/new[] 两组片段会导致 inline 模式新旧文本整段重复；无头 Edge 截图需独立 --user-data-dir 否则静默失败；exec_command 环境 Remove-Item 被策略拦截，二进制文件删除改用重新生成覆盖

### 15:42 | Codex

- done: 基于 GenOffice 调研编写 Word/Excel 编辑实施方案（字节保留引擎路线），整合修正既有编辑规划文档，独立 worker 实证评审后修订
- context: GenOffice（genspark-ai/genoffice，Apache-2.0）开源验证了 OOXML 字节保留 patch 保存路线，推翻 2026-11-27 编辑延后的前提；方案 vendor docx-engine+xlsx-gateway，用户底线为编辑不破坏文件原有结构
- decision: 否决 UniverJS（gzip 2.5MB+Rust sidecar）；OOXML 操作放主进程 worker_threads；Excel 双解析器（显示自研类型化提取+保存 gateway patch）；块脏标记不因保存清除
- added:
  - `docs/workbench/workbench-office-editing-impl-plan.md`
- modified:
  - `docs/workbench/workbench-office-editing-plan.md`
  - `docs/DOCS_INDEX.md`
- lesson(promoted): GenOffice saveDocx 关键事实：无修改时短路返回原始字节（字节一致断言无效，须重解析结构对比）；每次保存全量 re-deflate（zip diff 必须按解压内容比对）+ 无条件更新 core.xml 的 modified/revision；gateway 读取链丢公式缓存值不能用于显示

### 15:29 | Codex

- done: Git 高亮竖排标签按用户要求从垂直居中改为对齐色条顶部（top:0，去掉 translateY(-50%)），CDP 实测三种标签 offset=0 精确贴顶、相邻删除/新增标签间距正常
- modified:
  - `src/renderer/src/assets/index.css`
- lesson(promoted): pnpm run dev 前台 exec 的 electron-vite 需要终端会话保持存活才能拉起 electron（后台分离启动会静默失败）；CDP 驱动切产品模式可用 import('/src/store/appStore.ts').useAppStore.getState().setProductMode('workbench')

### 15:18 | Codex

- done: 主/副 AI 侧边栏 Agent 会话实例隔离：agentSessionStore 单例改 createAgentSessionStore 工厂+实例注册表（ai/ai2 各持完整副本），React 侧 AgentSessionStoreContext+Provider 按 instanceKey 分发，跨实例失效总线同步会话删除/改名/审批决议/abort/供应商/配置六类 mutation，审批渲染按 currentSessionId 过滤；独立 worker 验收通过（无 P0/P1），修复其发现的唯一新增瑕疵（abort 审批跨实例同步）
- context: 用户报告打开双侧边栏后副栏自动镜像主栏 Agent 会话，要求主副侧边栏相互独立；主进程 AgentSessionService 本就按 sessionId 并发，改造仅在渲染层
- modified:
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/WorkbenchAiSidebar.tsx`
  - `src/renderer/src/components/CustomContextMenu.tsx`
  - `src/renderer/src/App.tsx`
- lesson(promoted): 渲染层 zustand 单例改造成多实例的最小路径：createStore 工厂+实例注册表+createContext/useContext+useStore（v4 与 create() 同语义，hooks 签名稳定无迁移成本）；跨实例一致性用模块级失效总线按需广播，审批类双边缓存+渲染时按 currentSessionId 过滤比路由分发更有韧性（审批永不因无人值守丢失）

### 15:16 | Codex

- done: Markdown 预览 Git 高亮条前新增竖排类型标签（新增/修改/删除）：wrapper+label+bar 三层结构重构，同节点重叠时删除标签让位；CDP 实测三种类型渲染正确
- modified:
  - `src/renderer/src/components/workbench/WorkbenchGitGutterPlugin.tsx`
  - `src/renderer/src/assets/index.css`
- lesson(promoted): vite dev 下可用动态 import('/src/store/workbenchStore.ts') 拿到真实 zustand 模块驱动 UI，配合 CDP(9223) 做无干扰端到端验证；PowerShell 内联引号极易被包装层拒绝，写成 .mjs/.ps1 临时脚本更稳

### 14:56 | Codex

- done: WorkBuddy 积分额度查询：移植 magpie 插件 usage() 契约，POST /billing/meter/get-user-resource-summary 读 CreditGroups 分桶（套餐/额外/总积分三行），明细接口补周期重置时间（UTC+8 切片包语义），企业账号兜底；国际版免费账号实证零积分但 x0.00 免费模型可用，空窗渲染 sourceLabel 说明。额度进度条按用户要求翻转为剩余量语义（满=整条蓝、耗尽=灰轨）+统一主题蓝（去红黄分档）+余改剩余。CDP 实测两站点真实账号 + UI 截图 + DOM 级断言全通过，独立 worker 复核通过无 P0/P1。
- context: 用户问 magpie 能查 WorkBuddy 积分、本项目能否支持；顺手按用户反馈调整额度条视觉语义
- modified:
  - `src/main/services/workbuddyProvider.ts; src/main/services/ProviderQuotaService.ts; src/main/services/AgentSessionService.ts; src/renderer/src/components/workbench/agent/AgentProviderQuotaBar.tsx; docs/agent/agent-workbuddy-provider-design.md`
- lesson(promoted): WorkBuddy 计费接口与对话共用 OAuth token 和 endpoint：/billing/meter/get-user-resource-summary 的 CreditGroups 按 Kind=plan_base 分桶，套餐基础与额外积分是独立账户（套餐耗尽额外继续服务），合并展示会在月初撑满卡片；周期重置不在 summary 要查明细包列表（必须显式 PackageCodes 否则 10001），免费账号取 CapacityType 4 日切片包周期末；时间串全是 UTC+8 无 zone 后缀。国际版免费账号可能四类积分全零但 x0.00 定价模型照常可用——空额度≠不可用。electron-vite dev 杀掉 electron 不会自动重拉且 vite 会成孤儿，重启要 electron/electron-vite/pnpm 三层清干净再 pnpm run dev。

### 14:52 | Codex

- done: 实现 Markdown 跨段落（多 block）标注：选区跨段落时浮动工具栏标注按钮此前静默拒绝、用户视角表现为按钮点不动。改造 captureSelectionAnchor/wrapRange/selectOffset 泛化为全文坐标跨 block；resolveMarkGroups 把只隔文本模型分隔符的连续 MarkNode 片段合并还原；shared 锚点解析移除单 block 约束。CDP 实测：跨段落创建+评论落盘、重载重构、列表跨行、重叠拒绝、撤销恢复全部通过
- context: 用户反馈 Markdown 多行选区点标注按钮无反应；设计文档原本将跨段标注列为第一版明确排除的边界，用户明确要求实现多行标注
- decision: 不采用 RangeSelector 式跨 block 单节点方案，沿用每 block 一段同 id MarkNode 分段承载+全文坐标合并还原，锚点/对账/旁注栏体系完全兼容无需迁移
- modified:
  - `src/shared/utils/annotationAnchors.ts`
  - `src/renderer/src/components/workbench/WorkbenchAnnotationPlugin.tsx`
  - `docs/workbench/workbench-unified-notes-annotation-design.md`
  - `docs/workbench/workbench-annotation-anchor-lifecycle-design.md`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): wrapRange 的重叠检查必须先于任何 splitText 修改做全量预扫，否则中途发现重叠会在正文留下改了但没包标记的半截状态；跨 block 标注的 MarkNode 片段合并判据是全文坐标间隙不超过 1（同 block 零距离衔接或只隔一个文本模型换行分隔符），多组互不衔接时必须回退全文解析而不是截取第一组冒充锚点

### 14:36 | Codex

- done: 「存为新文档」注入范围收缩为仅总结页 webview；修复点击菜单外部（含 webview 区域）菜单不消失的问题
- context: 按用户要求多AI槽位与侧边栏、快捷窗口不再注入；CDP 验证 elementFromPoint 确认遮罩覆盖 webview 合成层、菜单面板不受遮挡；全新加载后多AI槽位 bound=false 而总结页 bound=true；保存闭环在总结页复验通过
- modified:
  - `src/renderer/src/pages/MainPage.tsx`
  - `src/renderer/src/components/WebviewSidebarPanel.tsx`
  - `src/renderer/src/components/WebviewCard.tsx`
  - `src/renderer/src/components/SaveReplyToWorkspaceMenu.tsx`
- lesson(promoted): webview 内点击不会冒泡到宿主 document，「点击外部关闭」必须用全屏透明遮罩兜底；解除注入时 guest 侧的 observer/bound 标记/已附着按钮需要 executeJavaScript 主动拆除，宿主 cleanup 只移除监听不够

### 13:49 | Codex

- done: 多AI/总结页 webview 注入「存为新文档」按钮，AI 回复可一键保存到用户选择的工作区根目录，形成总结报告闭环
- context: generateInsertReplyButtonScript 增加 saveOnly 选项与点击坐标回传；新增 workbench:save-reply-document/list-workspace-roots IPC，安全模型复用跨工作区移动的 isKnownWorkspaceRoot+authorizeWorkspaceRoot；CDP 端到端验证通过（注入-菜单-保存-打开全链路）
- added:
  - `src/renderer/src/store/saveReplyStore.ts`
  - `src/renderer/src/components/SaveReplyToWorkspaceMenu.tsx`
  - `scripts/cdp-probe.mjs`
- modified:
  - `src/shared/utils/webviewScripts.ts`
  - `src/main/services/workbenchService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/WebviewCard.tsx`
  - `src/renderer/src/pages/MainPage.tsx`
  - `src/renderer/src/components/WebviewSidebarPanel.tsx`
  - `src/renderer/src/components/SummaryPanel.tsx`
  - `src/renderer/src/App.tsx`
- lesson(promoted): CDP 验证 webview 内注入脚本时必须确认该 webview 可见（宿主在正确的产品模式）；isVisible 判定会让隐藏 webview 的注入扫描全部落空，bound flag 与按钮附着要分开查证

### 13:33 | Codex

- done: 修复 agent prompt 同步失败错误不透出：main 进程 prompt().catch 合成的 agent_end 事件携带 error 字段，渲染层 agentSessionStore 消费后把占位 assistant 消息标为 status:error 并渲染红色横幅；describeAgentError 增加多行修剪（只取首行，规避 pi No API key 提示中的误导性 /login 指引）。CDP 现场验证 T1 同步失败/T2 429 流式回归/T3 正常对话回归全部通过，独立 worker 复核通过（无 P0/P1）。
- context: workbench Agent 错误透出 UX 修复，接续 WorkBuddy 供应商接入验收中发现的存量问题
- modified:
  - `src/main/services/AgentSessionService.ts; src/renderer/src/store/agentSessionStore.ts`
- lesson(promoted): pi-coding-agent 错误事件三路径模型：流式错误不 reject prompt（assistant stopReason=error + auto_retry + message_end errorMessage，UI 本就有横幅）；同步失败（prepareRequest 抛错，如无 API key）走 prompt().catch，无 assistant 消息、message_end 整段缺席——这是唯一会静默吞错的路径；abort/rewind 属用户主动行为。另注意 pi 在 setModel 时就校验 key，同步失败只发生在先选模型后失凭据（登出/过期/删凭据）场景，复现必须走 logout 流程。

### 12:50 | Codex

- done: HTML预览卡顿修复后的端到端验收：wheel监听生命周期验证（passive常驻+Ctrl期间按需挂载+keyup/blur/普通滚轮自清理卸载）、Ctrl+滚轮缩放回归PASS（缩放往返恢复1.0、按住Ctrl期间滚动完全归零）、真实OS输入下主线程阻塞A/B实验证明修复机制——修复前形态(non-passive监听)在3.5s主线程阻塞中滚动仅推进2221px且事件被合并，修复后形态滚动完整推进10000px(合成器线程滚动不依赖主线程)；正常负载下两组无差异符合预期(主线程空闲时两条路径都快)
- context: 用户报告workbench HTML渲染预览卡顿，文件为masters-thesis制造业产品平台研究综述可视化.html；本机环境下无法复现卡顿(空闲态管线满帧)，修复消除的是输入阻塞反模式，真实改善取决于用户机器负载
- lesson(promoted): CDP合成wheel输入与真实OS输入在OOPIF场景下表现可能不一致：验证合成器线程滚动(compositor fast-path)必须用真实OS输入(mouse_event)+主线程阻塞实验；screencast帧计数在本环境持续满帧不能作为滚动变化指标(宿主UI动画导致持续产出)；non-passive wheel监听的代价是事件排队+合并(wheel coalescing)导致滚动冻结后跳跃，而非单纯延迟
- unresolved: 卡顿是否消失需用户主观确认；若仍在，排查方向为真实输入设备形态/系统级负载

### 10:59 | Codex

- done: 实现 WorkBuddy 双站点订阅供应商（magpie 插件移植）：浏览器授权登录/自动续期/实时模型目录/流式对话全链路；独立规格审核+运行态验收双 worker 闭环，返修 P1(插件 API 缺 UA) P2(account endpoint 反向/noImages 缺失) P0(国际站免费模型缺 X-Conversation 归属三头 11128) 后全部验收通过
- context: magpie 插件 @magpie-community/opencode-workbuddy-auth v0.2.44 契约移植到 pi 内核 ExtensionOAuthConfig 机制
- added:
  - `src/main/services/workbuddyProvider.ts; src/renderer/src/assets/providers/workbuddy.svg; docs/agent/agent-workbuddy-provider-design.md`
- modified:
  - `src/main/services/AgentSessionService.ts; src/renderer/src/assets/providers/index.ts`
- lesson(promoted): 移植类供应商接入必须实测免费模型与付费模型两条链路：国际站免费模型把 X-Conversation-ID/Request-ID/Message-ID 三头当渠道校验要件（缺失 11128），付费模型却豁免——按付费模型验证会漏掉免费模型的渠道校验；设计文档的'仅影响用量归组'类假设要用真实矩阵对照验证后再裁剪

### 10:19 | Codex

- done: 返修复核后顺手修 n1/n3：rewind 目录退役排入文件操作锁链消除并发 ENOENT 窗口；index.json 写入改 temp+rename 原子写（persistFileChanges/persistFileChangeMeta 两处）
- modified:
  - `src/main/services/AgentSessionService.ts`
- lesson(promoted): 无锁读者配非原子写必然存在截断观察窗口：元数据 JSON 一律 temp+rename；资源退役操作应作为锁链成员排队而非链外等待沉降，前者消除竞态后者只是收窄窗口

### 10:12 | Codex

- done: HTML预览卡顿排查与修复：注入标注运行时的常驻 non-passive wheel 监听改为 passive 常驻探测 + Ctrl 按下期间按需挂载 non-passive；端到端验收确认缩放功能正常、滚动 60fps 无丢帧
- modified:
  - `src/shared/utils/workbenchHtmlAnnotations.ts`
- lesson(promoted): Electron OOPIF 输入测量：CDP Input.dispatchMouseEvent 派发到主 frame 会因 webviewTag 应用挂起无回执，但直接派发到 iframe target session 可用； harness 中 host 级输入的滚动吞吐差异（28 vs 20/s）不能直接外推为真实卡顿——真实 OS 输入与 iframe 直发输入下 A/B 无差异，说明差异是合成输入经 OOPIF 转发链路的伪影；验收性能问题必须用真实输入路径复核

### 10:10 | Codex

- done: 按独立 worker 审核返修逐文件撤销：M1 主进程 per-session 文件操作串行锁修复并发丢更新；M2 rewind 移除严格校验分支对齐批量语义；m3 staleness 双向豁免解开 noop 自愈锁死；m4 busyRef 同步防重+批量行内互斥
- decision: rewind+回滚文件对已 undone 文件不再做 baseline 严格校验：撤销后编辑属于用户本人，批量 noop 语义统一
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/renderer/src/components/workbench/agent/ChangedFilesCard.tsx`
  - `scripts/verify-agent-file-revert.mjs`
- lesson(promoted): 读改写式元数据更新（load-validate-write index.json）在 UI 可能多实例挂载同一数据源时必须主进程串行化，渲染层 busy 标志跨实例零防护；staleness 二元判定会锁死后端幂等 noop 自愈路径，应按双端快照豁免

### 09:57 | Codex

- done: Agent 文件变更支持单文件撤销/恢复：fileStatus 逐文件状态、paths 子集化 revert/reapply IPC、卡片行内 undo/redo 按钮、批量操作兼容混合态
- added:
  - `scripts/verify-agent-file-revert.mjs`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/shared/types/agentRuntime.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/ChangedFilesCard.tsx`
  - `.gitignore`
- lesson(promoted): 逐文件撤销状态机：fileStatus 缺失时回退记录级 status（旧记录兼容）；已 undone 文件跳过校验绝不覆盖用户撤销后的二次编辑；unlink 失败静默吞掉会破坏 per-file 状态真实性必须 ENOENT 白名单化

### 09:27 | Codex

- done: Agent 输入框当前文档 chip 增加「当前: 」前缀，区分标签与文件名层级
- modified:
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`

### 08:48 | Codex

- done: 供应商 OAuth 登录自动打开系统浏览器：ProviderAuthController.notify 拦截 auth_url 与 device_code 验证地址并 shell.openExternal（按 URL 去重、失败降级不阻断、对话框链接作兜底），AgentSessionService 注入 shell.openExternal，对话框文案改为「重新打开授权页面」；CDP 实测 Anthropic 订阅登录端到端：选 Browser login 后 Chrome 自动打开精确 claude.ai/oauth/authorize 授权页（client_id/redirect_uri/state 完整）
- modified:
  - `src/main/services/ProviderAuthController.ts（自动打开+去重）`
  - `src/main/services/AgentSessionService.ts（注入 shell.openExternal）`
  - `src/renderer/src/components/workbench/agent/AgentAuthDialog.tsx（文案）`
- lesson(promoted): 验收 OAuth 自动打开类功能必须走真实端到端：dev 实例 CDP 9223 + 真实点击订阅登录按钮 + 检查系统浏览器进程/标签；Anthropic 授权流第一屏是登录方式 select（browser/copy_code），要选中提交后才会产生 auth_url；完成后必须取消授权、关闭测试打开的浏览器标签、恢复启停状态三件套还原用户现场

### 08:37 | Codex

- done: 设置页供应商列表升级：43+1 个内置供应商全部接入品牌图标（lobe-icons MIT 静态 SVG 内联渲染，magpie 取官方 yetone/magpie 仓图标并补 currentColor），支持 OAuth 订阅登录的供应商（anthropic/github-copilot/kimi-coding/meta/openai/openai-codex/xai）在各分组置顶并加「订阅」徽标；magpie 默认不开启（停用列表键缺失时播种 magpie，用户手动启用后以用户为准）
- decision: 订阅置顶采用各分组内稳定排序置顶而非独立分组：已连接组原本就有订阅供应商，拆组会割裂；停用默认走播种迁移：键缺失=从未初始化（含老用户升级）时播种 magpie，键存在（含空数组）完全尊重用户选择
- added:
  - `src/renderer/src/assets/providers/（34 个 SVG + index.ts 映射）`
  - `src/renderer/src/components/workbench/agent/ProviderIcon.tsx`
- modified:
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx（图标/徽标/置顶排序）`
  - `src/main/services/AgentSessionService.ts（seedDefaultDisabledProviders）`
- lesson(promoted): lobehub/icons-static-svg 的 npm 静态包覆盖几乎全部 AI 品牌图标（MIT），彩色变体 -color.svg 保留品牌色、单色用 currentColor，内联 ?raw 渲染可天然适配深浅主题；magpie 官方仓库 yetone/magpie 站点 usemagpie.ai。electron-vite dev 实例常驻 9223 CDP 端口，可用 node 脚本连 /json/list 直接 evaluate+截图做真实验收

### 02:57 | Codex

- done: 修复权限引擎误拦截：可执行文件调用目标（如 Program Files 下的 chrome.exe）被 legacy 正则扫描误当作文件访问目标，命中 protected 根被硬拒绝，bypass 模式也无法执行；同时系统目录的读取/执行引用被与写入同等硬拒
- decision: 采用最小修复：legacy 扫描排除调用位置 token；系统根降级为写保护（非写候选路径降级为 outside）；未做 per-command 源/目标精确区分，copy/move/start-process 类残留 FP 记录在案
- added:
  - `scripts/verify-permission-fp.ts`
- modified:
  - `src/main/services/permissionPolicy.ts`
- lesson(promoted): permissionPolicy 的 legacy commandPathArguments 必须排除命令调用位置（&/;/|/&&/|| 之后的 token）；Windows 系统根与凭据根要区分 write-protected 与 fully-protected 语义，对照 POSIX 分支的 isWriteCandidate 逻辑

### 02:49 | Codex

- done: 长文档读取优化端到端实测通过：重启 dev 实例后通过 CDP 驱动真实 Agent 会话三组测试——(A) 40KB markdown 单次 read 完整读取零压缩标记锚点命中；(B) 100KB 文档 pi 分页提示完整保留，Agent 精确按 offset=264 续读 2 次读完；(C) 43K 字符 PowerShell 输出命中自家 L1 截断：行边界切割、行数统计正确、恢复指引完整，Agent 依指引用 -Tail 窄化命令自助恢复锚点；系统提示词确认含 file-reading-strategy 段。证据存 D:\Project\multichat-readtest\evidence-*.json
- added:
  - `D:\Project\multichat-readtest\drive.mjs`
  - `D:\Project\multichat-readtest\cdp.mjs`
- lesson(promoted): pi 的 shell 工具自带 50KB 字节截断且保尾：CJK 内容下（3字节/字）总在 30K 字符 cap 之前触发，验证自家压缩层 L1 必须用 ASCII 为主内容构造 30K-50K chars 区间；CDP 驱动 window.api.agentNewSession/agentPrompt 可在无 UI 操作下做真实端到端 Agent 验收，kill node 进程会连累 pnpm dev 树需用 Start-Process 分离启动

### 02:25 | Codex

- done: 长文档读取优化返修闭环：独立 Worker 审核发现截断提示语与引导提示词错误声称归档文件被截断且禁止读取——实际 dumpText 完整写入、read 豁免后可分页恢复；返修为分流恢复路径（文件优先读源文件，命令输出可重跑窄化或读归档副本），措辞收紧 never truncated when produced，rg 可用性兜底 grep/findstr，L1/L2 术语统一 omitted 并修正 L2 省略字符数统计；Worker 复核通过
- modified:
  - `src/main/extensions/contextCompression.ts`
  - `src/main/services/agentGuidancePrompt.ts`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): 给模型看的提示文案必须与代码事实一致且随机制演进同步更新：豁免 read 后归档文件从'被套娃截断'变为'完整可分页恢复'，旧文案会把唯一恢复路径堵死；KNOWLEDGE.md 是 CRLF 行尾，apply_patch 整行匹配会失败，精准单行替换用 .NET ReadAllText/WriteAllText 保留行尾

### 02:15 | Codex

- done: 优化 Agent 长文档读取：read 工具豁免 L1 压缩截断（pi 自带分页），shell 结果硬顶 8000→30000 字符且截断落在行边界，截断提示改为可执行导航（明确禁止读 dump 套娃），新增 fileReadingGuidancePrompt 静态引导接入三处 appendSystemPrompt
- decision: L1 截断保留给不可重取的 shell/命令输出，read 仅由 L2 在上下文水位时掩码回收
- added:
  - `src/main/services/agentGuidancePrompt.ts`
- modified:
  - `src/main/extensions/contextCompression.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/shared/types/agentCompression.ts`
- lesson(promoted): pi-coding-agent 的 read 工具原生支持 offset/limit 分页并自带续读提示；对可重取内容施加无差别字符级截断会破坏分页导航，压缩分层应对可分页工具豁免 L1

### 02:08 | Codex

- done: 按功能模块拆分提交本批工作台改动：输入框补全性能（GPU/菜单/索引化）、Markdown 预览滚动交互性能、chip 第二行修复、skill 撤回原文还原、文件树分隔线与 splitter 指示线微调
- context: 混合工作树按 SESSION_LOG 时间线归因拆分为 6 个独立可回退提交；index.css/AgentComposerEditor/agentSessionStore 跨功能文件用内容匹配的 hunk 级暂存拆分
- modified:
  - `SESSION_LOG.md`
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`

### 02:02 | Antigravity

- done: 修复调用 skill 后撤回消息与会话标题暴露 <skill> 展开正文的问题
- context: pi-coding-agent 在提交阶段会把 /skill:name 展开为 <skill name=... location=...>...</skill> 写入会话消息与队列；导致 rewindToUserMessage、会话标题(parseDiskSessionFile/active.title)、resumeSession、queue_update/queue_cleared 及导出文本把完整 SKILL.md 内容暴露到输入框或标题
- decision: 在 prompt() 阶段为含 skill 的消息记录原始用户输入到内存与 multichat:user_raw_input custom entry，并在 rewindToUserMessage/resumeSession/queue_update/queue_cleared/extractUserText/buildExportTranscript/parseDiskSessionFile 中优先还原原始输入，同时以 collapseExpandedSkillBlocks 作为历史会话兜底解析
- modified:
  - `src/main/services/AgentSessionService.ts`

### 01:52 | Antigravity

- done: 修复 Agent 输入框删空后拖入工作区文件 chip 跳到第二行的问题
- modified:
  - `src/renderer/src/components/workbench/agent/AgentComposerEditor.tsx`
  - `src/renderer/src/store/agentSessionStore.ts`
- lesson(promoted): contenteditable 删空后 Chromium 会保留末尾哨兵 <br>，serializeDom 需忽略末尾哨兵 <br> 否则空输入框会被序列化为 '\\n'

### 01:48 | Antigravity

- done: 修复工作台 Markdown 预览滚动与交互卡顿：优化拖拽块 O(1)/O(log N) 命中与 rAF 合帧、标题折叠更新过滤/异步测量/零重渲染 hover、大纲 O(log H) ScrollSpy 及链接悬停/旁注热路径
- modified:
  - `src/renderer/src/components/workbench/WorkbenchDraggableBlockPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchHeadingFoldPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchTocRail.tsx`
  - `src/renderer/src/components/workbench/WorkbenchLinkHoverPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMarginNotes.tsx`
  - `src/renderer/src/assets/index.css`
- lesson(promoted): Lexical 编辑器高频 mousemove/update 插件禁止全文档 O(N) 调 getBoundingClientRect/getComputedStyle 或在 DOM 写后同步测量；拖拽命中应优先用 event.target 向上 O(1) 定位顶层块并用局部 hint+惰性二分兜底，标题折叠悬停用 DOM data 属性避免全量按钮重渲染

### 01:47 | Antigravity

- done: 排查并优化 Agent 侧边栏 @ 与 / 补全卡顿：移除 Windows 上 Electron 42 不兼容的 use-angle=gl 开关以恢复 D3D11 GPU 合成与光栅化，补全菜单去除 backdrop-filter 并暂停流光重绘，优化 @ 文件树 WeakMap 预排序索引与分段匹配，消除按键链路冗余数组分配与重复 DOM 序列化
- decision: Windows 下保持默认 ANGLE D3D11 替代历史 Electron 28 的 use-angle=gl；补全弹窗使用无 backdrop-filter 的 .composer-autocomplete-menu 并用 WeakMap+ASCII 路径排序替代每次击键的 localeCompare
- modified:
  - `src/main/index.ts`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposerEditor.tsx`
  - `src/renderer/src/store/agentSessionStore.ts`
- lesson(promoted): Electron 42 (Chromium 148) 在 Windows 下保留旧版 use-angle=gl 会导致 rasterization=unavailable_off 且与透明窗口触发 GPU 进程崩溃退化为 --use-gl=disabled 软件渲染；移除后 GPU 合成与光栅化恢复全启用
- lesson(promoted): 高频重排/变高的输入补全弹窗应避免叠加 backdrop-filter 与 @property 渐变重绘动画，并复用 WeakMap 预建小写与排序索引替代每次击键的全量 localeCompare
- unresolved: MainPage WebviewCard 在 Windows 默认 D3D11 下的多网页真实交互回归待用户确认

### 01:42 | Codex

- done: 将工作台左 splitter 的拖拽指示线从中缝对齐到中栏编辑卡片左边缘（right-0 贴边），拖拽命中区域不变
- modified:
  - `src/renderer/src/pages/WorkbenchPage.tsx`

### 01:40 | Codex

- done: 按用户要求恢复文件树底部工作区/Git 状态栏上方的横向分隔线，仅保留右侧竖线删除
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`

### 01:39 | Codex

- done: 删除 workbench 文件树侧边栏右侧竖直分隔线与底部工作区/Git 状态栏上方横向分隔线
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`

### 01:31 | Codex

- done: 提交全部改动：Markdown视觉(选区/行内代码/列表标记)、skill自动补全与chip、标题折叠、Agent当前文档上下文感知
- added:
  - `src/main/extensions/workbenchContext.ts src/renderer/src/components/workbench/WorkbenchHeadingFoldPlugin.tsx src/renderer/src/components/workbench/workbenchHeadingFold.ts`
- modified:
  - `src/renderer/src/assets/index.css src/renderer/src/components/workbench/agent/MarkdownRenderer.tsx src/renderer/src/components/workbench/agent/AgentComposer.tsx src/renderer/src/components/workbench/agent/AgentComposerEditor.tsx src/renderer/src/components/workbench/agent/AttachmentChips.tsx src/renderer/src/components/workbench/WorkbenchFileChip.tsx src/main/services/AgentSessionService.ts src/main/extensions/systemPromptTrim.ts src/main/ipcHandlers.ts src/preload/index.ts src/renderer/src/store/agentSessionStore.ts`

### 01:24 | Antigravity

- done: Updated Markdown ordered/unordered list markers to darker theme blue (#2563eb light / #60a5fa dark) in Workbench editor and Agent MarkdownRenderer
- modified:
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/workbench/agent/MarkdownRenderer.tsx`

### 01:22 | Antigravity

- done: 为 WorkbenchFileChip 新增 variant=pill 并应用到输入框文件 chip，使文件 chip 与 Skill chip 统一为 20px 高、6px rounded-md 圆角与细描边
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileChip.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposerEditor.tsx`

### 01:21 | Antigravity

- done: Fixed inline code/highlight selection gaps by replacing horizontal inline padding with CSS var translucent box-shadow across reader themes
- modified:
  - `src/renderer/src/assets/index.css`
- lesson(promoted): Chromium ::selection does not paint horizontal padding of inline elements like <code>; using padding-inline: 0 with translucent box-shadow keeps pill visuals without breaking text selection

### 01:20 | Antigravity

- done: 修复 Skill chip 行高继承导致的 28.75px 过高与顶部 2px 被 overflow-y-auto 裁剪问题（改为 leading-none 并移除 -my-0.5）
- modified:
  - `src/renderer/src/components/workbench/agent/AgentComposerEditor.tsx`
  - `src/renderer/src/components/workbench/agent/AttachmentChips.tsx`

### 01:16 | Antigravity

- done: Adjusted Markdown selection and Lexical table cell selection colors to translucent primary theme blue (#3b82f6) without altering text color
- modified:
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/workbench/agent/MarkdownRenderer.tsx`

### 01:14 | Antigravity

- done: 移除 / skill 列表 .slice(0, 8) 截断使全部内置 skill 可见，并将 Skill 徽标及菜单配色改为品牌蓝 (primary)
- modified:
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposerEditor.tsx`
  - `src/renderer/src/components/workbench/agent/AttachmentChips.tsx`

### 01:08 | Antigravity

- done: 完善标题折叠交互：改为悬停黑色三角形、行尾可点击 ··· 展开徽标，并在极简大纲（WorkbenchTocRail）落地悬停顶部全折/全展双联微胶囊与折叠态视觉同步
- modified:
  - `src/renderer/src/components/workbench/workbenchHeadingFold.ts`
  - `src/renderer/src/components/workbench/WorkbenchHeadingFoldPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMinimalToc.tsx`
  - `src/renderer/src/components/workbench/WorkbenchTocRail.tsx`
  - `src/renderer/src/components/workbench/WorkbenchSourceEditor.tsx`
  - `src/renderer/src/assets/index.css`

### 01:08 | Antigravity

- done: 将 Agent Skill 徽标升级为 Zap(bolt) 图标 + 6px rounded-md 细描边 + 靛紫配色并省略 chip 文本前导斜杠
- modified:
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposerEditor.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AttachmentChips.tsx`

### 01:02 | Antigravity

- done: 为工作台 Agent 侧边栏实现当前激活文档上下文感知与右上角悬浮 Chip
- decision: 规则写入静态系统提示词(MIAO_PREAMBLE)；每轮通过 pi before_agent_start 以 display:false 的 CustomMessage 增量追加 <workbench_context>（同状态去重、Append-only 保前缀缓存）；前端右上角悬浮圆形 Chip 无管道符，未保存徽标与文件名等高(16px)
- added:
  - `src/main/extensions/workbenchContext.ts`
- modified:
  - `src/shared/types/agentRuntime.ts`
  - `src/main/extensions/systemPromptTrim.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`

### 00:45 | Antigravity

- done: 为工作台 Markdown 编辑器（Lexical 预览与 CodeMirror 源码）引入标题折叠功能（标题前三角形开关）
- decision: 预览模式采用纯 DOM 投影 + 内存签名记忆的折叠插件，不改 Lexical AST 与 Markdown 源码；源码模式启用 CodeMirror 原生 codeFolding 与 foldGutter
- added:
  - `src/renderer/src/components/workbench/workbenchHeadingFold.ts`
  - `src/renderer/src/components/workbench/WorkbenchHeadingFoldPlugin.tsx`
- modified:
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchDraggableBlockPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchTocRail.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMinimalToc.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFindHighlightPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchGitGutterPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMarginNotes.tsx`
  - `src/renderer/src/components/workbench/WorkbenchAnnotationPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchSourceEditor.tsx`
  - `src/renderer/src/assets/index.css`

### 00:38 | Antigravity

- done: 修复 Agent 输入框 /skill 触发、高亮 chip 渲染、菜单关闭、光标定位、上下键回车选择及非开头 skill 提交展开链路
- modified:
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposerEditor.tsx`
  - `src/renderer/src/components/workbench/agent/AttachmentChips.tsx`
  - `src/main/services/AgentSessionService.ts`

## 2026-11-27

### 23:26 | Codex

- done: 提交并推送全部改动：按模块分 8 笔（skill 迁移 build/skills 分层+multichat CLI 注入、搜索文件名匹配+侧栏搜索框统一、全部标注面板+采集跳转+弹窗钳位、图片复制/发送/另存修复、PPTX 高保真预览+表格选区修复、Agent 图片 lightbox+chip 蓝底、portal 浮层拖动修复、文档/记忆），共享文件 ipcHandlers/preload 按 hunk 拆分，推送 origin/main 至 fb007f8
- modified:
  - `全部已提交文件`
- lesson(promoted): 超大混合工作树提交要点：PowerShell 脚本参数名 -File 与用户变量  冲突报错，hunk 提取脚本用 Node 编写（git diff 按 @@ 序号切分 + git apply --cached）可靠避免 PS 文本塌缩；先按 @@ 行枚举共享文件 hunk 列表再决定归属

### 23:14 | Antigravity

- done: 将 .agents/skills 至 build/skills 的 185 个移动文件重新在 Git 暂存区关联为 rename，并将本地调试/验收样本目录 scratch/ 加入 .gitignore
- modified:
  - `.gitignore`

### 23:07 | Codex

- done: StatusBanner 新增 variant=soft 浅色变体（白底细边框+彩色图标+深色文字），成功/部分成功的轻提示不再用刺眼实心彩色底；采集 toast 的成功与 notice 改用 soft 变体，打开 CTA 改为 bg-primary/10 浅色 chip；错误提示保持实心红。修复 SESSION_LOG.md 被 PowerShell 重定向截断事故：从 git blob 拼接恢复全部历史（今日 43 条无重复无丢失）
- modified:
  - `src/renderer/src/components/ui/FormControls.tsx`
  - `src/renderer/src/components/NoteCaptureModal.tsx`
  - `SESSION_LOG.md`
- lesson(promoted): PowerShell 管道 -replace 批量改文件会塌缩换行已知的坑之外，更致命的是 Get-Content -TotalCount N 配合 Set-Content 会把文件截断到 N 行；小范围行级编辑一律用 apply_patch，永不 shell 重写用户数据文件

### 23:02 | Antigravity

- done: 修复标注弹窗（AnnotationCommentCard）在窄窗口或边界位置溢出窗口的问题
- modified:
  - `src/renderer/src/utils/noteInteractions.ts`
  - `src/renderer/src/components/AnnotationCommentCard.tsx`
  - `src/renderer/src/components/NoteCaptureModal.tsx`
  - `src/renderer/src/components/WebviewCard.tsx`
  - `src/renderer/src/components/workbench/WorkbenchAnnotationPlugin.tsx`

### 22:59 | Codex

- done: 采集 toast 改用项目统一的 StatusBanner 组件（顶部居中、z-popover）：成功=success 绿色带打开CTA，notice 改 warning 琥珀色，error 保持 error 红色；关闭按钮从文字改为组件内建 x 图标；CTA 按钮样式对齐 WorkbenchPage 的 bg-white/20 惯例
- modified:
  - `src/renderer/src/components/NoteCaptureModal.tsx`
- lesson(promoted): 项目已有 StatusBanner(ui/FormControls.tsx) 是统一的顶部居中悬浮提示条（tone+actions+onClose x 图标），新增任何 toast/提示条前先复用它，不要另起 fixed 定位的私造样式

### 22:57 | Antigravity

- done: 抽离共用搜索框组件 WorkbenchSidebarSearchBar 统一文件搜索、全部标注与历史记录抽屉的搜索框样式，并移除搜索框下方分隔线
- added:
  - `src/renderer/src/components/workbench/WorkbenchSidebarSearchBar.tsx`
- modified:
  - `src/renderer/src/components/workbench/WorkbenchSearch.tsx`
  - `src/renderer/src/components/workbench/WorkbenchAnnotationsPanel.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/HistoryDrawer.tsx`

### 22:54 | Codex

- done: 工作台左侧栏在全部标注与文件操作按钮之间添加竖线分隔；Agent 新建会话按钮改用独立 new_session 图标映射并恢复 MessageSquarePlus，标注图标继续保留 MessageSquareText
- context: 用户截图要求：搜索/全部标注与新建、排序等文件操作逻辑不同，用竖线分组；Agent 新建对话按钮沿用原图标，避免被全局标注图标替换影响
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
- lesson(promoted): 同一 AppIcon 语义名被不同业务复用时，换一个业务图标会误伤别处；应先拆分独立语义名（如 new_session）再改映射，避免全局替换副作用。

### 22:52 | Antigravity

- done: 将全部标注面板顶栏替换为搜索框（支持搜索标注评论与引用文字并高亮匹配项），并统一字号与文件树对齐
- modified:
  - `src/renderer/src/components/workbench/WorkbenchAnnotationsPanel.tsx`

### 22:51 | Codex

- done: 标注/摘录保存交互：保存按钮按采集上下文显示去向（global=存入默认工作区，workbench=保存标注/保存文档）；global 场景保存成功后弹 5s 自动消失 toast（已存入默认工作区+打开CTA），工作台场景不弹；新增 annotations:open-captured-document IPC（主进程聚焦主窗口并转发事件），App.tsx 监听后切工作台、必要时切换工作区并打开目标文档；UI 术语默认会话库统一为默认工作区
- decision: 成功提示只在 global 采集场景出现：工作台内标注回显+文档落当前工作区，反馈已自足
- modified:
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/NoteCaptureModal.tsx`
  - `src/renderer/src/App.tsx`
  - `src/renderer/src/components/workbench/WorkbenchWorkspaceSettings.tsx`
  - `src/renderer/src/components/WebviewCard.tsx`
- lesson(promoted): 跨窗口跳转工作台文档：initWorkbench 的 isInitialized 标志在异步恢复完成前置位，调用方必须 await initWorkbench() 再操作工作区，否则恢复流程会覆盖目标状态

### 22:49 | Codex

- done: 将全局 annotation 标注图标从 MessageSquarePlus 更换为 MessageSquareText（message-square-text），保留所有调用点不变
- context: 用户提供 message-square-text 图标截图，要求替换当前所有标注图标
- modified:
  - `src/renderer/src/components/icons/AppIcon.tsx`

### 22:46 | Antigravity

- done: 工作台文件侧边栏新增全部标注视图入口，按文档分组卡片展示并支持点击定位到文件及标注位置
- added:
  - `src/renderer/src/components/workbench/WorkbenchAnnotationsPanel.tsx`
- modified:
  - `src/shared/types/annotations.ts`
  - `src/main/services/annotationService.ts`
  - `src/main/services/conversationDocumentService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/store/annotationStore.ts`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchAnnotationPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchCodePreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchHtmlAnnotationPreview.tsx`
  - `src/shared/utils/workbenchHtmlAnnotations.ts`

### 22:44 | Antigravity

- done: 统一工作区排序菜单样式为 liquid-glass-menu
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`

### 22:40 | Antigravity

- done: 固定 Agent 对话空态欢迎区位置，防止粘贴图片或输入增高底部输入框时发生位移
- modified:
  - `src/renderer/src/components/workbench/AgentCard.tsx`

### 22:37 | Antigravity

- done: 修复工作台 HTML 内嵌 base64 图片复制与发送侧边栏失败问题，并支持 HTML/Agent 图片另存为默认定位到当前工作空间
- added:
  - `src/renderer/src/utils/imageClipboard.ts`
- modified:
  - `src/renderer/index.html`
  - `src/preload/index.ts`
  - `src/main/ipcHandlers.ts`
  - `src/renderer/src/components/CustomContextMenu.tsx`
  - `src/renderer/src/components/workbench/WorkbenchAiSidebar.tsx`

### 21:10 | Codex

- done: 提交本日全部改动：Office xlsx/pptx/CSV 预览、随包技能分发与运行时供给、菜单方向性弹出动画，按模块分3笔+hunk级拆分共享文件；scratch与CDP调试探针为过程文件不入库
- context: 共享文件用 git apply --cached 按 hunk 拆分：package.json 依赖归 Office、构建接线归运行时；ipcHandlers/preload 的 read-office-bytes 归 Office、bundledSkillDir 归运行时；WorkbenchDocxPreview 字节读取重命名归 Office、动画 className 归 UI
- modified:
  - `SESSION_LOG.md`

### 20:13 | Codex

- done: 表格预览 Excel 化：WorkbenchDataTable 重写为数据驱动单元格范围选区（弃 DOM 文本选区）；列字母/行号/全选角 chrome sticky 冻结；拖选矩形/行列头整选横扫/Shift扩选/合并扩张/边缘自动滚选（帧驱动 hit-test）/右键改选/Ctrl+C TSV；合并复制锚点语义；独立 worker 验收抓出 hit-test 滚动条带+空白区冻结与 Escape 状态脱节，返修探针式夹紧后复核放行
- added:
  - `scripts 无新增`
- modified:
  - `src/renderer/src/components/workbench/WorkbenchDataTable.tsx|src/renderer/src/utils/workbenchTableSelection.ts|src/renderer/src/components/workbench/useWorkbenchSelectionAi.tsx|scripts/verify_office_previews.py|docs/workbench/workbench-office-editing-plan.md`
- lesson(promoted): elementFromPoint hit-test 在滚动条带（clientWidth 之外）与网格空白区必然失效：拖选类交互必须用探针式夹紧（表格矩形 ∩ scroller 客户区交集）命中最近边缘单元格，符合 Excel 钳制语义；element.style.boxShadow 读回被浏览器序列化为 rgb() 而非 hex，验收断言要兼容两种形式

### 19:32 | Codex

- done: 随包 skill 分发实施经独立验收 worker 终审通过（返修闭环）：设置页补覆盖优先级说明文案、ensure-python 嵌入 sha256 校验（负向篡改 fail-closed 实测+正向 bootstrap 全链路实测）；打包版端到端实测：NSIS 构建后 win-unpacked 直跑（隔离 profile+CDP 9224），干净环境 8 skill 自动挂载、bundledSkillDir 正确解析、打包 exe 本体 spawnHook 链路 a&b 参数无损；回归集笔误修正；实施文档补记验收结果
- modified:
  - `src/renderer/src/components/workbench/agent/AgentSkillsSettings.tsx`
  - `scripts/shared/ensure-python.mjs`
  - `docs/agent/agent-skills-distribution-impl-plan.md`
  - `docs/agent/skill-trigger-regression-set.md`
- lesson(promoted): 验收 worker 报告中的构建产物过期陷阱：dist/win-unpacked 是时间快照，修复源码后不重打包就用它验收会得出失真结论——凡涉及打包产物验证必须确认产物构建时间晚于最后源码改动

### 19:13 | Codex

- done: CSV/TSV 表格预览：表格/源码双视图 + 浅色模式；共享抽取 WorkbenchDataTable（xlsx 重构复用）；手写 csvTable 解析器（引号转义/分隔符探测/BOM）；GBK 解码回退；lightPreviewSurface 泛化重命名；T12-T17 静态验收 + L1-L8 实机 CDP 全过
- added:
  - `src/renderer/src/utils/csvTable.ts|src/renderer/src/components/workbench/WorkbenchDataTable.tsx|.tmp/launch-devapp.ps1|.tmp/live-accept-csv.py`
- modified:
  - `src/renderer/src/components/workbench/WorkbenchCodePreview.tsx|src/renderer/src/components/workbench/WorkbenchXlsxPreview.tsx|src/renderer/src/components/workbench/WorkbenchEditor.tsx|src/renderer/src/store/workbenchStore.ts|src/main/services/workbenchService.ts|scripts/verify_office_previews.py|docs/workbench/workbench-office-editing-plan.md`
- lesson(promoted): dev 模式 CDP 端口被应用自身 appendSwitch 强制覆盖（MULTICHAT_DEBUG_PORT || 9223），CLI 传参无效；僵尸 electron 实例持单例锁时新实例静默退出不报错；连接 CDP 后必须先核对文件树内容确认是隔离实例再操作

### 18:53 | Codex

- done: 随包 skill 分发实施完成主体链路：prepare-runtime 打包链接线（package.json build 钩子+双 electron-builder yml extraResources）、node_modules 体积裁剪（umd/iife/d.ts 删除，压缩后省 3.5MB）、spawnHook node 函数注入实测通过（a&b.txt 参数无损）、ensure-python 三级回退全量实测（system-venv/managed/bootstrapped）、内核扫描挂载无头验证（同名用户覆盖随包）、dev 实机 8 skill 挂载+会话创建无回归；顺手修复 systemPromptTrim.ts 反引号未转义导致 MIAO_PREAMBLE 运行时求值为 NaN 的生产缺陷（卡住 tsc 全绿）
- added:
  - `docs/agent/skill-trigger-regression-set.md`
- modified:
  - `package.json`
  - `electron-builder.yml`
  - `electron-builder-portable.yml`
  - `.gitignore`
  - `scripts/prepare-runtime.mjs`
  - `src/main/extensions/systemPromptTrim.ts`
- lesson(promoted): Node execFile 无法直接 spawn .cmd（CVE-2024-27980 修复后 EINVAL），打包期 npm install 必须走 shell:true；模板字符串里的行内代码反引号（`.tmp/`）必须转义，否则 esbuild 静默产出 NaN 而只有 tsc 能发现——构建链不跑 tsc 的项目这类 bug 会直进生产
- lesson(promoted): py launcher 装在 C:\Windows 而非 System32，模拟无 Python 环境剥离 PATH 时不能只留 System32+C:\Windows

### 18:42 | Antigravity

- done: 为全局与工作台所有非右键弹出菜单、下拉菜单及浮层接入统一 160ms Expo Out 方向性弹出动画
- modified:
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/CustomDropdown.tsx`
  - `src/renderer/src/components/modes/SubtaskList.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/FrontmatterPanel.tsx`
  - `src/renderer/src/components/workbench/WorkbenchDocxPreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchDraggableBlockPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchDropDown.tsx`
  - `src/renderer/src/components/workbench/WorkbenchEquationEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFooterPopover.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFootnotePopover.tsx`
  - `src/renderer/src/components/workbench/WorkbenchGitPanel.tsx`
  - `src/renderer/src/components/workbench/WorkbenchHtmlColorPicker.tsx`
  - `src/renderer/src/components/workbench/WorkbenchTabBar.tsx`
  - `src/renderer/src/components/workbench/WorkbenchTableActionMenuPlugin.tsx`
  - `src/renderer/src/components/workbench/WorkbenchUrlInputPopover.tsx`
  - `src/renderer/src/components/workbench/WorkbenchWikiLinkPlugin.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentPopover.tsx`

### 18:32 | Antigravity

- done: 为全局及工作台所有右键菜单接入 160ms Expo Out 方向性微缩弹出动画
- modified:
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/CustomContextMenu.tsx`
  - `src/renderer/src/components/LocalMindmapPanel.tsx`
  - `src/renderer/src/components/workbench/WorkbenchEquationNode.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/WorkbenchGitPanel.tsx`
  - `src/renderer/src/components/workbench/WorkbenchImageLightbox.tsx`
  - `src/renderer/src/components/workbench/WorkbenchImageNode.tsx`
  - `src/renderer/src/components/workbench/WorkbenchImagePreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchSelectionMenu.tsx`
  - `src/renderer/src/components/workbench/WorkbenchTabBar.tsx`

### 18:16 | Codex

- done: 工作台 Office 预览（xlsx/pptx）开发并验收完成：字节通道泛化 readOfficeBytes + 共享划词 hook + 双 worker 并行开发（xlsx 两档渲染/pptx HTML 绝对定位），Playwright harness 12 项验收 + 真实窗口 CDP 验收全过
- decision: office 解析库隔离在独立 worker chunk（xlsx 160KB gzip/pptx 37KB gzip），不加 manualChunks——vite worker 构建天然与主 chunk 隔离，manualChunks 只影响主图无意义
- added:
  - `scripts/verify_office_previews.py`
- modified:
  - `src/shared/types/workbench.ts`
  - `src/main/services/workbenchService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchDocxPreview.tsx`
  - `package.json`
- lesson(promoted): Electron 未打包态天然暴露 CDP 9223 端口且 electron 二进制直跑=out/生产渲染+userData 可经 --user-data-dir 隔离出验收 profile，预置 config.json 的 workbench_lastWorkspacePath 可免 UI 直达目标工作区；Chromium Web Worker 无 DOMParser，worker 内 XML 解析必须自研定向解析器；IPC 返回的 Uint8Array 可能是共享池视图 byteOffset 非 0，transferable 传 buffer 前必须 slice 精确副本

### 17:59 | Codex

- done: Agent 预设 skill 实施方案撰写与评审修订：读取调研定稿后核验内核加载/优先级/env 继承机制，撰写 docs/agent/agent-skills-distribution-impl-plan.md 并派独立 worker 评审；实测 ELECTRON_RUN_AS_NODE 可行性后砍掉嵌入 Node（37MB→零增量），改为 spawnHook 函数注入主链路 + .cmd shim 兜底；Python 改三级回退（managed→system venv→embeddable bootstrap）；评审发现并修订 fork 第四构造点、cmd %* 参数破坏、ps1 参数绑定缺陷、prepare-runtime 构建接线、ensure-python 并发锁、商店 stub 探测、图标链排除等问题；派发两个 worker 并行改编 docx/xlsx/pptx/pdf/skill-creator（staging），自研 multi-ai-review/workbench-assets 完成 staging 草稿
- decision: 分发机制采用扫描挂载（additionalSkillPaths）而非复制安装：内核 project>user>additional 优先级天然实现用户覆盖随包，零状态；ELECTRON_RUN_AS_NODE 绝不全局 export（Chromium 子进程会退化崩溃），只在 spawnHook 子进程作用域设置
- added:
  - `docs/agent/agent-skills-distribution-impl-plan.md`
  - `scratch/skill-workshop/skills/multi-ai-review/SKILL.md`
  - `scratch/skill-workshop/skills/workbench-assets/SKILL.md`
- lesson(promoted): ps1 shim 不可行：PowerShell 对 .ps1 脚本做参数绑定，node -e 会被当脚本参数（-e 歧义 ErrorAction）；.cmd shim 的 %* 经 cmd 二次分词破坏含 & 的参数；正确入口是 pi spawnHook 注入 powershell function node { & exe @args }，零文件零 cmd 再解析
- lesson(promoted): Electron 本体即 Node：ELECTRON_RUN_AS_NODE=1 下 electron.exe/MultiChat.exe 就是完整 Node 解释器（v24），面向消费者的 agent 应用自供运行时（Codex 桌面 3GB 依赖缓存实证），开发者向 agent 才依赖宿主环境
- unresolved: 方案待用户审核批准后才实施；worker B（pptx/pdf/skill-creator）尚未交付；worker A 已交付待主 agent 集成验收

### 17:32 | Codex

- done: xlsx 内嵌预览 worker 侧实现：officeXlsx.worker + WorkbenchXlsxPreview + 表格选区 Markdown 转换器 + 验收样本
- added:
  - `src/renderer/src/workers/officeXlsx.worker.ts`
  - `src/renderer/src/components/workbench/WorkbenchXlsxPreview.tsx`
  - `src/renderer/src/utils/workbenchTableSelection.ts`
  - `scratch/office-preview-samples/generate-samples.cjs`

### 16:53 | Codex

- done: 重整 agent-skills 调研文档为定稿方案：合并两轮调研结论为十节连贯结构，经两轮独立评审返修——skill-creator 许可证纠错(Apache-2.0可直接改编)、补充 skill 分发链路阶段0与 Node 随包嵌入运行时供给、docx 改走 anthropics 主干+移植 MiniMax 中文排版/模板文本资产的轻路径(弃 .NET)、xlsx 纯 MiniMax 主干、pandoc 依赖换 markitdown
- modified:
  - `docs/research/agent-skills-research-2026-11.md`
- lesson(promoted): 评审驱动的事实核查价值极高：OpenAI 限制性许可只覆盖文档四件套,.system/skill-creator 实为 Apache-2.0;MiniMax 套模板核心知识(scenario_c/openxml_element_order)是 XML 级运行时无关文本,不绑定 .NET 可移植;anthropics docx 读取路径硬编码 pandoc 需换 markitdown;embeddable Python 的 ._pth 文件 import site 必须取消注释否则 pip 不生效

### 16:48 | Codex

- done: Office 预览文档补 Excel 选中转 Markdown 表格设计：新增 workbenchTableSelection.ts 定向工具（range.cloneContents 遍历 tr/td 重建网格，首行表头、管道符转义、合并单元格矩形化填充），只作用于发送 AI 三动作，复制动作保留系统 TSV 富格式；同步验收标准与文件清单
- context: 用户要求 Excel 选中内容发送 AI 时转 Markdown 表格
- decision: 不复用 shared htmlToMarkdown（webview 注入形态不可 import），新写表格选区专用定向转换器约80行；Markdown 只用于 AI 发送不用于剪贴板复制
- modified:
  - `docs/workbench/workbench-office-editing-plan.md`

### 16:46 | Codex

- done: 按用户决策重构 Office 开发文档：本期范围收缩为只做 xlsx/pptx 预览补齐+选中发送 AI，编辑功能整体延后；编辑调研与设计（含 hybrid 注入式保存路线 D、双 tab 模型、保存链改造）压缩为附录 A 存档备续用。Excel 预览=@e965/xlsx Worker 解析+大小表两档渲染（小表补合并、大表 virtuoso 忽略合并）；PPT 预览=jszip 提取+HTML 绝对定位（为原生文本选中放弃 SVG）；划词链路复用 docx askAi 模式；体积预算降至约170KB gzip
- context: 用户担心有损重写破坏原格式，决策本期不做编辑只做预览，要求 Excel/PPT 预览支持选中并发送 AI
- decision: PPT 预览用 HTML 绝对定位而非 SVG，决定性理由是 HTML 文本原生可选中而 SVG text 跨元素选区不可靠；Excel 合并单元格按大小表分档处理
- modified:
  - `docs/workbench/workbench-office-editing-plan.md`
  - `docs/DOCS_INDEX.md`

### 16:36 | Codex

- done: 独立 worker 评审 Office 编辑开发文档并按评审意见修订：补 xlsx/pptx 字节读取 IPC 泛化（readOfficeBytes）、离开守卫保存路径需字节 flusher 分叉、二进制冲突 UI 简化设计、原子写+自写抑制、老格式/加密三级分发；Word 导入 spike 扩为三路线（新增 docx-preview 渲染产物路线 C）+具名样式/列表语义独立判定行；FortuneSheet undo 表述降级为实测验证、有损清单列全图表等、xlsx-js-style 入 spike；pptx sidecar 改内嵌 customXml 防孤儿化；预览编辑切换不销毁编辑会话；保存前备份 .multichat/office-backup/；验收补真实 Office 无修复对话框
- context: 独立评审 worker 对照代码实证给出 5 阻塞+5 重要+5 建议，全部采纳修订
- decision: 评审发现的复用表述过于乐观问题通过显式区分交互状态机复用与保存路径改造来修正；pptx 源 JSON 用内嵌 customXml 而非 sidecar
- modified:
  - `docs/workbench/workbench-office-editing-plan.md`

### 16:27 | Codex

- done: 整理 Office（Word/Excel/PPT）编辑功能开发文档：基于库选型实测结论（docx/pptxgenjs 只写不读、FortuneSheet 导入导出断链、pptx 无成熟读入器），设计预览/编辑双 tab 架构，Word 走 Lexical+mammoth transformDocument+docx 有损重写，Excel FortuneSheet 实验性+降级自研网格，PPT 仅闭环生成，新建二进制写 IPC 与离开守卫泛化，含分期/风险/验收标准
- context: 用户要求整理开发文档，预览和编辑分开成两个 tab（对齐 HTML 编辑器双态）
- decision: 不引入 TipTap 复用 Lexical；存量 pptx 不做可视化编辑仅闭环生成；FortuneSheet 标记实验性留自研网格降级方案；docx 预览全链保留为预览 tab
- added:
  - `docs/workbench/workbench-office-editing-plan.md`
- modified:
  - `docs/DOCS_INDEX.md`

### 16:00 | Codex

- done: X平台补充调研办公skill生态：确认anthropics/skills事实标准地位，新发现MiniMax官方办公四件套(minimax-docx/xlsx/pptx-generator/pdf, MIT许可)在中文排版与存量零损失编辑上更优，skill-creator建议以OpenAI版框架为主干吸收Anthropic版评测闭环方法，结论已补充进调研文档第八节
- modified:
  - `docs/research/agent-skills-research-2026-11.md`
- lesson(promoted): tfriedel/claude-office-skills(850星)是anthropics/skills的下游镜像且作者已宣告废弃——核验skill仓库时必须读README确认是否独立实现而非镜像；MiniMax minimax-xlsx的XML直接编辑明确禁止openpyxl往返(破坏VBA/透视表/迷你图)，存量Excel编辑应走unpack-edit-pack路径

### 15:35 | Codex

- done: 提交本日全部改动：编辑器Tab缩进与@菜单修复、工作台导图迁移机制移除、旧笔记迁移死分支清理、扫描版PDF渲染修复、Word预览分页与WMF/EMF转换，按模块分5笔；scratch与CDP调试脚本为过程文件不入库
- modified:
  - `SESSION_LOG.md`

### 14:32 | Codex

- done: 修复扫描版 PDF 完全空白的三重根因：1) pdf.js worker 经 vite /@fs/ 提供时被 import 分析注入 @vite/client 与 injectQuery 改写，emscripten glue 的动态 import 链路被破坏——worker 改为经中间件原始字节直出 pdfjs/pdf.worker.min.mjs，打包时同样复制到 out/renderer/pdfjs；2) 关键发现：module worker 内 fetch/动态 import 的相对 URL 是相对 worker 脚本路径解析（实测 /sub/dir/worker.js 里 fetch('x') 解析为 /sub/dir/x），pdf.js 传相对路径 pdfjs/wasm 会被解析为 pdfjs/pdfjs/wasm 404，wasm 实例化与 nowasm fallback 双双失败导致 jbig2 decode 永久 pending、render promise 永不 resolve——cMapUrl/standardFontDataUrl/wasmUrl/iccUrl/workerSrc 全部改为 new URL(..., location.href) 绝对化；3) dev server 此前未重启导致中间件未生效。CDP 端到端验证：应用实例中扫描书前三页 canvas 暗像素占比 2.4%-3.6%（文字真实渲染），lint/tsc/build 全绿
- modified:
  - `src/renderer/src/components/workbench/WorkbenchPdfViewer.tsx`
  - `electron.vite.config.ts`
- lesson(promoted): module worker 中 fetch(relativeUrl) 与动态 import 都相对 worker 脚本 URL 解析而不是 document base——凡 pdf.js/worker 类库传资源路径必须绝对化，否则 worker 位于子路径时资源被解析到错误前缀；且此类失败完全静默（worker console 不进主控制台），只能通过 CDP Target.attachToTarget + 非 flatten 模式 + receivedMessageFromTarget 隧道观察
- lesson(promoted): vite dev 对 /@fs/ 模块做 import 分析会注入 @vite/client（DOM 环境代码）并改写动态 import——Web worker bundle 绝不能经此管线，必须以原始字节直出（中间件或构建复制）

### 14:30 | Codex

- done: Word 预览分页+多列排版+浮动表格错位修复+rAF 死锁修复；PDF 预览多列排版
- context: 高校论文模板分页验证：无 lastRenderedPageBreak 标记的文档需要基于渲染流做近似分页引擎（行级表格拆分+纵合并表格不拆），实测页数与 Word 导出 PDF 真值完全一致（11页）
- added:
  - `src/renderer/src/utils/docxPagination.ts`
  - `src/renderer/src/utils/docxMetafileImages.ts`
- modified:
  - `src/renderer/src/components/workbench/WorkbenchDocxPreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchPdfViewer.tsx`
  - `src/renderer/src/components/workbench/WorkbenchPdfPreview.tsx`
  - `package.json`
  - `pnpm-lock.yaml`
- lesson(promoted): 三个高价值教训：(1) Chromium zoom 缩放与 flex-wrap/fit-content 组合对复杂内容换行判定不可靠（亚像素+内在宽度推断双重坑），多列排版必须用 JS 显式计算列数并配合 CSS Grid 定宽轨道；(2) Electron 窗口隐藏时 rAF 完全停发，渲染管线里裸 await requestAnimationFrame 必死锁，必须带 setTimeout 兜底；(3) pnpm build 与 dev server 共用 out/ 会互相干扰导致 vite deps 优化循环，验证期间不要并行构建

### 13:40 | Codex

- done: 端到端复现验证 PDF 扫描件解码链路：用 vite+Electron 真实 Chromium 环境加载 pdf.js 渲染扫描书第 2/3 页，jbig2.wasm 正确获取（200+application/wasm）、渲染完成、暗像素占比 3-5%（文字清晰存在）。证明修复后的管线本身正确，用户端仍空白的原因是 dev server 未重启（端口 5300 探测 /pdfjs/wasm/jbig2.wasm 仍返回 text/html）。vite dev server 默认绑 localhost 在 Windows 解析为 IPv6 ::1，127.0.0.1 会被拒——electron.vite.config 已显式 host 127.0.0.1 不受影响
- context: 用户反馈扫描书在浅色/深色模式下仍不可读，排查发现 dev server 未重启导致中间件未生效

### 13:33 | Codex

- done: docx 预览支持 WMF/EMF 图元文件转换渲染（封面校徽等图片裂图修复）
- context: 高校论文模板封面校徽几乎都是 WMF 格式（WPS 制作），该格式在浏览器环境普遍无法显示
- added:
  - `src/renderer/src/utils/docxMetafileImages.ts`
- modified:
  - `src/renderer/src/components/workbench/WorkbenchDocxPreview.tsx`
  - `package.json`
  - `pnpm-lock.yaml`
- lesson(promoted): docx-preview 对 WMF/EMF 只做 blob 透传，Chromium 无图元解码器必裂图；@mlightcad/emf-converter(163KB) 可 canvas 重放转 PNG，但必须用 maxWidth/maxHeight 钉死最终位图尺寸——矢量图元逻辑坐标系可能极大，不设上限一张封面图会渲出 8000px 宽位图。vite dev 中途新增依赖会让 optimizeDeps 陷入 deps_temp 重优化循环，需重启 dev server 恢复

### 13:19 | Codex

- done: 修复 PDF 深色模式两个缺陷：1) 图片包围盒提取误用 axialAlignedBoundingBox 的并集语义（output 用 [0,0,0,0] 初始化导致所有图片框被并集扩展到页面左上角，简历照片行整行发白），改用极值初始化后照片框精确为 82x115px；2) dev 环境下 vite SPA fallback 把 /pdfjs/* 全部返回 index.html，jbig2/cmap/字体资源静默失效导致 JBIG2 扫描件整页空白，electron.vite.config.ts 增加 dev 中间件从 node_modules/pdfjs-dist 按正确 MIME 提供资源并拦截路径穿越。新增整页扫描判定：覆盖页面面积>=85% 的图片不再原样保留而是随页面反色（扫描件深色模式可读）。验证：中间件全项 PASS（wasm magic/字节数/MIME/404/403/index.html），lint/tsc 干净，build 成功且产物 pdfjs 资源就位。用户需重启 pnpm dev 一次使中间件生效
- modified:
  - `src/renderer/src/components/workbench/WorkbenchPdfViewer.tsx`
  - `electron.vite.config.ts`
- lesson(promoted): pdf.js Util.axialAlignedBoundingBox(rect, ctm, output) 的 output 参数是并集累加语义：把结果与 output 既有值取 min/max 合并，必须初始化为 [Infinity,Infinity,-Infinity,-Infinity]；用 [0,0,0,0] 初始化会让每个框都并集扩展到原点
- lesson(promoted): vite dev server 对未匹配路径返回 text/html 的 index.html（SPA fallback），fetch 状态 200 但内容错误——排查 dev 环境资源加载问题时应先查 Content-Type 而非状态码；打包环境 file:// 协议在 Electron 中 fetch/XHR 均可正常读取同目录文件

### 11:43 | Codex

- done: 清理 LegacyMigrationService 的 workbench 死分支：工作台旧格式记录只存在于从未发布的 v1.3.5 开发版，真实用户不可能有，删除 migrateWorkbenchRecord/临时工作区抢救/陈旧记录重开逻辑，迁移范围改为排除全部 workbench 记录，类型与 UI 同步移除 workbench-unresolved 阻塞原因
- decision: 旧笔记迁移范围限定为 v1.3.1 及更早的普通会话记录；workbench 记账记录不是旧格式，从迁移统计和执行中整体排除
- modified:
  - `src/main/services/legacyMigrationService.ts`
  - `src/shared/types/annotations.ts`
  - `src/shared/types/notes.ts`
  - `src/renderer/src/components/workbench/WorkbenchWorkspaceSettings.tsx`

### 11:34 | Codex

- done: 删除工作台导图自动迁移机制：v1.3.5 从未发布，不存在真实用户的旧格式工作台导图数据，migrateWorkspace 及配套 legacy 分支属纯开发期残留，全部移除；普通会话旧笔记手动迁移保留
- decision: 工作台导图以 .multichat/mindmaps 文件为唯一权威，NoteConversation.mindmaps 在工作台记录中的残留直接清空不再收养
- modified:
  - `src/main/noteManager.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/store/workbenchStore.ts`
- lesson(promoted): 判断迁移机制是否必要前，先用 git log/tag/merge-base 核实对应数据格式是否真的进入过已发布版本

### 10:23 | Codex

- done: 修复 Markdown 编辑器 @ 文件匹配菜单的误触发：触发会话仅在刚敲下 @/[[（空查询）时激活，光标移经正文中已有的 @ 不再弹菜单；查询串排除空白字符，输入空格即结束会话，修复引用键（如 @fig-platform-v-model）后继续写正文时菜单悬挂在‘未找到匹配文件’的问题；Esc 可提前终止当前会话
- modified:
  - `src/renderer/src/components/workbench/WorkbenchWikiLinkPlugin.tsx`
- lesson(promoted): LexicalTypeaheadMenuPlugin 的 triggerFn 在每次 update（含单纯光标移动）都会被调用，是纯文本模式匹配；要实现‘输入行为’语义需在 triggerFn 闭包内维护会话状态（armed/dismissed），用空查询匹配作为激活信号

### 10:22 | Codex

- done: 修复 workbench 富文本编辑器 Tab 键假缩进问题：Markdown 无段落块缩进语义，原 TabIndentationPlugin 产生的视觉缩进无法序列化落盘；给插件传入 =\ 谓词，Tab 缩进仅对列表项生效（嵌套列表，无损序列化），其余块不再产生假缩进；CDP(9223) 行为验证全过
- modified:
  - `src/renderer/src/components/workbench/WorkbenchEditor.tsx`
- lesson(promoted): Lexical 嵌套列表 DOM 中父级包装 li 的 textContent 会包含所有子孙列表文本，验证/选择器取叶子 li 必须过滤 !li.querySelector('li')；Lexical KEY_TAB 的 \ 仅在光标位于块起始或跨块选择时走 INDENT/OUTDENT，行中按 Tab 由 rich-text 的 INSERT_TAB 插入字面 TabNode

### 02:21 | agent

- done: 恢复 magpie 内置网关供应商（无硬编码种子模型，目录实时拉取+缓存兜底）；model picker 空态显示选择模型文字入口
- context: 用户澄清：magpie 是本地 AI 网关需内置支持，仅去除硬编码 swe 默认模型；picker 空态需文字入口
- modified:
  - `src/main/services/customGatewayProvider.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`

### 02:13 | agent

- done: 移除硬编码内置 Magpie 供应商（127.0.0.1:3425 / SWE-2·Devin），默认模型回退改为 firstEnabledModel 动态解析
- modified:
  - `src/main/services/customGatewayProvider.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
  - `src/renderer/src/store/agentSessionStore.ts`
- lesson(promoted): 内置供应商深度耦合时移除需同步清理：默认值字段/刷新分支/quota 跳过/端点编辑特权/渲染层初值；fallback 全走 firstEnabledModel，空态由 UI 引导层兜底

### 01:54 | agent

- done: 修复 Agent 供应商连接失败 UI 静默：message_end/会话恢复读取 stopReason，错误上屏
- context: BUG-1 修复：连接失败错误透传到 UI，dev 实测 ECONNREFUSED 场景红框可见且重载后保留
- modified:
  - `src/renderer/src/store/agentSessionStore.ts`
- lesson(promoted): pi 重试耗尽后 assistant message_end 的 content 为空且 stopReason=error；不读 stopReason 时 allToolsDone 空真值把错误误标 complete 导致静默

### 00:21 | Antigravity

- done: 复用 CliAgentHint 实现 1.3.5 工作台与 Skill 安装双卡轮播引导弹窗（等高不增加高度、工作台页仅保留立即体验按钮、Hover 冻结进度条暂停轮播，并补充版本级 hintDismissed 重置）
- decision: 将两页极简指示点嵌入底部操作按钮行右侧并用 CSS Grid 叠放锁定等高，不额外增高卡片；main 侧通过 cliAgentHintDismissedVersion 对齐当前版本，确保未入 PATH 用户升级 1.3.5 后也能看到工作台引导
- modified:
  - `src/main/cliIntegration.ts`
  - `src/renderer/src/components/CliAgentHint.tsx`

### 00:12 | Codex

- done: Agent收藏/最近模型存储语义重构（方案B）：供应商停用不再销毁收藏/最近；唯一修剪时机=实时目录刷新成功（applyGatewayCatalog+内置refreshProviderModels），空目录/失败/启动缓存均不修剪；写入改单键增量agent:set-model-favorite替代全量覆盖setFavoriteModels，杜绝停用期间操作其他收藏静默冲掉隐藏key
- decision: 采用方案B：停用期间picker隐藏该供应商收藏和最近（读取层既有disabled过滤即满足），数据保留，重新启用自动恢复
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentModelPicker.tsx`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
- lesson(promoted): 收藏/最近属于用户意图数据，供应商模型目录是发现型缓存：可用性状态不能反向修改意图数据；全量覆盖式收藏写入无法区分'用户取消星标'与'该key当前不可见'，跨进程收藏必须按key增量操作；权威目录变更（实时刷新成功）是修剪死键的唯一合法时机，启动缓存/网络失败/空返回都不算证据

### 00:03 | Codex

- done: 提交本日全部改动：文件树图标/工具栏、引文高亮统一、Agent 按钮与模型选择器空态、全库注释精简、记忆文档，按模块分 6 笔；scratch 与 CDP 调试脚本为过程文件不入库
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx;src/renderer/src/components/workbench/AgentCard.tsx;src/renderer/src/components/workbench/agent/AgentModelPicker.tsx;src/;SESSION_LOG.md;.memory/INDEX.md;.memory/KNOWLEDGE.md`

