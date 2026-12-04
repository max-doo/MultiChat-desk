

## 2026-12-04

### 18:57 | Codex

- done: 补提图片预览缩放下限调整
- context: IMAGE_SCALE_MIN 从 0.2 调整为 0.75，与图片查看器及灯箱共用同一缩放下限。
- modified:
  - `src/renderer/src/components/workbench/workbenchImageUtils.ts`

### 18:57 | Codex

- done: 提交当前修改：按功能拆分为 Mermaid 渲染、Draw.io/Office 文件树、图片缩放与记忆文档更新
- context: 提交前已通过 vitest markdown 1257 项、ESLint、node/web 两侧 tsc 与 pnpm build；promo-studio、.agents/skills 与 skills-lock.json 为过程产物，继续保留未跟踪。
- added:
  - `src/renderer/public/drawio/*`
  - `src/renderer/src/components/workbench/WorkbenchDrawioPreview.tsx`
  - `src/renderer/src/components/workbench/markdown/core/blockSelection.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlockMermaid.test.ts`
  - `src/renderer/src/components/workbench/mermaid/*`
- modified:
  - `package.json`
  - `pnpm-lock.yaml`
  - `electron.vite.config.ts`
  - `src/main/ipc/workbench.ts`
  - `src/main/services/workbenchService.ts`
  - `src/preload/index.ts`
  - `src/renderer/index.html`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/WorkbenchCodePreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileChip.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/agent/MarkdownRenderer.tsx`
  - `src/renderer/src/components/workbench/agent/WorkerTranscriptDrawer.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/codeHighlight.test.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/codeHighlight.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/marqueeSelection.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenuAssembly.test.ts`
  - `src/renderer/src/components/workbench/workbenchImageUtils.ts`
  - `src/renderer/src/hooks/useMindmapCanvas.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/shared/types/workbench.ts`
  - `tsconfig.node.json`

### 18:51 | Codex

- done: drawio 预览工具栏网页编辑器按钮图标由 public 改为 edit_square，与系统默认应用打开的 open_in_new 语义区分
- modified:
  - `src/renderer/src/components/workbench/WorkbenchDrawioPreview.tsx`

### 18:47 | Codex

- done: 对齐 drawio 预览导出菜单图标与思维导图菜单：PNG/JPG 使用 image，SVG 使用 code
- modified:
  - `src/renderer/src/components/workbench/WorkbenchDrawioPreview.tsx`

### 18:46 | Codex

- done: drawio 网页编辑器改为压缩 #R 链接直接打开图表，失败时才退回复制源码
- modified:
  - `src/renderer/src/components/workbench/WorkbenchDrawioPreview.tsx`
- lesson: draw.io 的 #R 载荷支持 deflateRaw + Base64；浏览器原生 CompressionStream('deflate-raw') 即可生成，无需新增依赖

### 18:46 | Codex

- done: 按用户反馈撤回上一轮对 Agent 回复 Mermaid 渲染结构的改造，恢复原预览卡片路径，仅在 header 中删除 Mermaid 前的流程图图标
- context: 用户指出上一版把 Mermaid 预览模式改没了；正确需求只是去掉 Agent 回复 Mermaid header 左侧特殊图标，不改变预览/源码切换与放大查看
- decision: 保留原 AgentMermaidBlock 特例渲染与默认预览，最小改动只删除 header 左侧 diagram_flow_horizontal 图标；不改成普通代码块折叠预览入口
- modified:
  - `src/renderer/src/components/workbench/agent/MarkdownRenderer.tsx`
  - `src/renderer/src/components/workbench/mermaid/AgentMermaidBlock.tsx`
- lesson: 用户要保留 Agent 回复中的 Mermaid 默认预览卡片，只去掉 header 前置特殊图标；不要把 Mermaid 改成普通代码块后再另做按需预览入口

### 18:40 | Codex

- done: 将 drawio 缩放、适应窗口、下载与网页编辑入口统一收到底部工具栏
- decision: drawio 预览工具链内聚到子组件，父组件只保留文件级操作
- modified:
  - `src/renderer/src/components/workbench/WorkbenchDrawioPreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchCodePreview.tsx`

### 18:40 | Codex

- done: 将 Agent 回复中的 Mermaid 代码块恢复为普通代码块样式，保留按需图表预览；并调研业界 Agent 代码块折叠惯例，决定暂不默认折叠
- context: 用户明确要求只改 Agent 回复内容中的 Mermaid 代码块样式，不影响工作台 Markdown 编辑器渲染；当前工作区已有大量未提交改动
- decision: 主流 Agent 默认折叠过程/工具输出，正文代码块通常不默认折叠；本项目保留代码全文可见，仅对 mermaid/mmd 增加小图标预览入口，复用 MermaidPreview 与 Lightbox
- modified:
  - `src/renderer/src/components/workbench/agent/MarkdownRenderer.tsx`
- lesson: Agent 回复里的 mermaid 特例应只复用 CodeBlock 外壳：语言仍显示 code 图标与普通语言标签，预览入口用纯图标；不要把编辑器侧 Mermaid 的特殊 header 样式带入回复

### 18:38 | Antigravity

- done: 修复 Markdown 编辑器代码块点击选区即刻被覆写及 Mermaid 画布双击无法放大查看的根因缺陷
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/marqueeSelection.tsx`
  - `src/renderer/src/components/workbench/markdown/core/blockSelection.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlock.tsx`
  - `src/renderer/src/components/workbench/mermaid/MermaidPreview.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlockMermaid.test.ts`
- lesson(promoted): renderFrame 块在 .bn-block 挂 draggable/class 必须用 view.domObserver.stopped 包裹：frameNodeViewHooks.ignoreMutation 仅豁免 frame dom 内部节点，.bn-block 在 frame dom 之外，裸改 DOM 会触发 PM readDOMChange 重建 NodeView 并用 selectionFromDOM 覆写 MultipleNodeSelection，同时销毁双击前点击的目标 DOM 导致 dblclick 失效

### 18:31 | Codex

- done: 修正 drawio 预览拖拽：屏幕坐标换算、光标状态与图片查看器一致
- modified:
  - `src/renderer/public/drawio/viewer.html`
  - `src/renderer/public/drawio/viewer-shell.js`
  - `src/renderer/src/components/workbench/WorkbenchDrawioPreview.tsx`
- lesson: iframe 被父层 CSS 变换时，内部 clientX/clientY 会随 iframe 自身平移而漂移；跨 iframe 拖拽必须用 screenX/screenY，且父层位移不要再乘缩放倍数

### 18:18 | Codex

- done: 将 drawio/.dio 文件图标替换为 Lucide DiagramFlowVertical，并使用 draw.io 官方 logo 主橙色 #F08705；覆盖文件树、文件芯片、预览标题和错误态
- modified:
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileChip.tsx`
  - `src/renderer/src/components/workbench/WorkbenchCodePreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchDrawioPreview.tsx`
- lesson(promoted): 品牌图标配色以官方 SVG 中的实际 fill 为准；draw.io 官方 logo https://www.drawio.com/img/logo.svg 主橙色为 #F08705。

### 18:07 | Antigravity

- done: Implement Option A Mermaid & codeBlock UX: Agent replies open Lightbox on single click (cursor-zoom-in); Markdown editor Mermaid preview uses cursor-default, single-clicks to select the whole block (also header click or Esc inside any codeBlock), shows blue selection ring, supports Backspace/Delete to remove block, Space/double-click/button to zoom, Enter to edit source, and Esc to clear selection
- added:
  - `src/renderer/src/components/workbench/markdown/core/blockSelection.ts`
- modified:
  - `src/renderer/src/components/workbench/mermaid/MermaidPreview.tsx`
  - `src/renderer/src/components/workbench/mermaid/AgentMermaidBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlockMermaid.test.ts`
- lesson: BlockNoteEditor has invariant generic schema parameters across specs, so shared block-selection helpers in core/blockSelection.ts should accept a minimal object/interface type rather than default BlockNoteEditor; capture keydown on document while a single block is selected prevents marqueeSelection's editorDom capture listener from replacing the block on Space/Enter

### 18:04 | Codex

- done: 文件树支持 Delete 键删除选中项：新增共享的 beginDeleteConfirmation（批量语义/标注条数查询/确认弹窗统一），右键菜单删除项与 Delete 快捷键共用；输入框/搜索/标注模式不接管；tsc+lint+build 全绿
- context: 用户实机反馈 Delete 键无法删除选中文件且要求同样弹窗确认；顺带消除了右键菜单内联逻辑与共享逻辑的重复
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`

### 17:58 | Codex

- done: 为 workbench 增加 .drawio/.dio 高保真预览、源码双模式、PNG/SVG/JPG 导出、图片式缩放平移及 Draw.io 网页编辑器入口
- context: 未新增 npm 依赖，vendored 官方 draw.io viewer；工作区存在其他并行未提交改动
- decision: 预览用沙箱 iframe 承载 vendored viewer，父层统一实现缩放/平移；二进制导出新增 workbench:save-binary-as，保存对话框默认工作区根目录
- added:
  - `src/renderer/public/drawio/viewer-static.min.js`
  - `src/renderer/public/drawio/LICENSE.txt`
  - `src/renderer/public/drawio/viewer.html`
  - `src/renderer/public/drawio/viewer-shell.js`
  - `src/renderer/src/components/workbench/WorkbenchDrawioPreview.tsx`
- modified:
  - `src/main/ipc/workbench.ts`
  - `src/main/services/workbenchService.ts`
  - `src/preload/index.ts`
  - `src/renderer/index.html`
  - `src/renderer/src/components/workbench/WorkbenchCodePreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/shared/types/workbench.ts`
- lesson: draw.io viewer 通过 postMessage 桥接加载、导出与拖拽；父层 CSS transform 做缩放可保持与图片查看一致，但需拦截 viewer 工具栏点击以免误触发画布拖拽

### 17:56 | Codex

- done: 修正文件树空白区右键的新建/粘贴落点：空白区属根容器（VSCode 语义），beginInlineCreate 增加 forceRoot 参数，空白处右键新建四种类型与粘贴统一落根目录，不再跟随最后选中项或当前打开文件；顶部工具栏「+」保留选中跟随语义
- context: 用户实机复验发现空白处右键新建仍落在选中文件所在目录；对照 VSCode——空白区点击清选中、空白右键操作直接作用根目录。tsc web+lint+build 全绿
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`

### 17:52 | Antigravity

- done: Add crisp preview card borders across light/dark/sepia/green reader themes and implement comprehensive Mermaid dark mode adaptation (complete dark themeVariables + themeCSS + per-diagram theme alignment + hue-preserving adaptMermaidSvgForDarkTheme SVG/CSS color post-processor + instant theme switch)
- modified:
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/mermaid/AgentMermaidBlock.tsx`
  - `src/renderer/src/components/workbench/mermaid/mermaidRenderer.ts`
  - `src/renderer/src/components/workbench/mermaid/MermaidPreview.tsx`
  - `src/renderer/src/components/workbench/mermaid/index.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlockMermaid.test.ts`
- lesson: Mermaid dark theme leaves low-contrast colors in Gantt/Sequence/custom-styled nodes (e.g. hardcoded #111/#333/sectionBkgColor2); pair complete dark themeVariables + per-diagram theme + themeCSS with a hue-preserving luminance SVG/CSS post-processor (adaptMermaidSvgForDarkTheme) instead of CSS filter:invert(1)

### 17:48 | Codex

- done: 文件树新建交互按 VSCode 对齐二轮迭代：顶部工具栏两个新建按钮合并为单「+」按钮+类型下拉；内联新建输入框落到排序边界（文件在目录区之后第一个文件前，不再钉在文件夹前面）；点树空白区清除选中使新建落回根目录；右键菜单分场景——文件夹上为单「新建」入口+hover 级联二级菜单，空白处直接平铺四种新建项
- context: 用户实机反馈两轮：第一轮反馈输入框位置不合 VSCode 体验且空白根目录创建路径缺失；第二轮反馈空白处右键不需要二级菜单直接平铺。tsc web+lint+build 全绿，实机验收用户自行进行
- modified:
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/free/file/FreeFilePaneContent.tsx`

### 17:34 | Antigravity

- done: Refine Mermaid block UX: remove split mode to keep only Preview/Code toggle, support 480px height folding & internal scrolling on Mermaid preview canvas, fix tiny horizontal diagrams/Lightbox collapse via useMaxWidth:false + gantt.useWidth:960 + SVG pixel normalization, and enforce direct syntax error reporting in Preview mode
- modified:
  - `src/renderer/src/components/workbench/mermaid/mermaidRenderer.ts`
  - `src/renderer/src/components/workbench/mermaid/MermaidPreview.tsx`
  - `src/renderer/src/components/workbench/mermaid/MermaidLightbox.tsx`
  - `src/renderer/src/components/workbench/mermaid/index.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlockMermaid.test.ts`
- lesson: Mermaid v12 outputs width='100%' + max-width by default which collapses inside shrink-to-fit Lightbox flex children and crushes wide gantt/LR charts; disable useMaxWidth, set gantt.useWidth:960, normalize <svg> pixel width/height from viewBox, and compute Lightbox initial scale from dimensions

### 17:30 | Codex

- done: 文件树右键支持新建 Word/Excel 文档：右键菜单新增「新建 Word 文档/新建 Excel 表格」，内联输入按类型显示占位名与官方文件图标；main 进程 createNode 按最终扩展名分流，docx/xlsx 生成合法空白 OOXML 包（复用 vendored genoffice buildBlankDocx/blankXlsxBuffer），其余类型维持空文本；store createFile 增加 fileKind 参数并按 CREATE_FILE_KIND_DEFAULTS 补默认后缀（显式扩展名优先）；tsconfig.node target 提升 ES2020→ES2021（vendor xlsx-gateway 使用 replaceAll）
- context: PPT 因工作台仅预览不可编辑，用户明确暂不纳入新建；tsc 两侧+lint+build 全绿，vendor vitest 55 失败经基线对照为存量与本改动无关；实机验收用户自行进行
- modified:
  - `src/main/services/workbenchService.ts`
  - `src/renderer/src/components/workbench/WorkbenchFileTree.tsx`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/shared/types/workbench.ts`
  - `tsconfig.node.json`
- lesson(promoted): PowerShell 编辑文件禁用 (Get-Content f) -replace ... | Set-Content -NoNewline：Get-Content 逐行读取后替换会用空格连接丢失全部换行，文件即毁且 git 无法恢复未提交内容；文件编辑一律用 apply_patch 工具
- unresolved: vendor vitest 存量 55 失败（docx-engine merge-field/char-unit-indents 等 corpus 测试 + scratch 探针），与本次无关未处理

### 17:17 | Antigravity

- done: Add Mermaid diagram rendering support to Markdown editor/preview and Agent replies (including Preview/Split/Code modes, /mermaid slash command, Prism syntax highlighting, Lightbox zoom/pan/export, streaming-safe Agent card, and unit tests)
- added:
  - `src/renderer/src/components/workbench/mermaid/mermaidRenderer.ts`
  - `src/renderer/src/components/workbench/mermaid/MermaidPreview.tsx`
  - `src/renderer/src/components/workbench/mermaid/MermaidLightbox.tsx`
  - `src/renderer/src/components/workbench/mermaid/AgentMermaidBlock.tsx`
  - `src/renderer/src/components/workbench/mermaid/index.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlockMermaid.test.ts`
- modified:
  - `package.json`
  - `pnpm-lock.yaml`
  - `electron.vite.config.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/codeBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/codeHighlight.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/agent/MarkdownRenderer.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/agent/WorkerTranscriptDrawer.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenuAssembly.test.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/codeHighlight.test.ts`
  - `src/renderer/src/hooks/useMindmapCanvas.ts`
- lesson: mermaid must be dynamically imported via import('mermaid') in renderer to keep Node vitest DOM-free and split async chunks; installing mermaid also pulls @types/d3-zoom which resolves markmap-view ZoomBehavior.filter signature to (this, event, datum)

### 17:02 | Codex

- done: 将工作台图片缩放下限从 0.2 调整为 0.75
- context: 用户确认当前 20% 过小，按最小充分方案调整图片预览和灯箱共用的缩放下限。
- modified:
  - `src/renderer/src/components/workbench/workbenchImageUtils.ts`

### 16:37 | Codex

- done: NSIS 打包 v1.3.8 安装包成功：dist/MultiDeck Setup 1.3.8.exe (132.6MB) + blockmap
- context: build:win:nsis 全流程 prepare-runtime+electron-vite+electron-builder 签名通过

### 16:06 | Codex

- done: 版本号 bump 至 1.3.8；提交 ipc 域文件搬迁批次注释清理（10域文件+context.ts+ipcHandlers.ts）与记忆文件轮转
- modified:
  - `package.json`
  - `src/main/ipc/*.ts`
  - `src/main/ipcHandlers.ts`
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`

### 16:01 | Codex

- done: 按评估精简代码注释：删除 ipc 域文件头的搬迁批次横幅（10文件）与 context.ts 批次措辞，改写3处'搬迁/原ipcHandlers'过程引用为当前语义，保留设计类注释
- modified:
  - `src/main/ipc/*.ts(10个域文件+context.ts)`
  - `src/main/ipcHandlers.ts`

### 14:52 | Codex

- done: 全量扫描 src 代码注释（584文件/6420条/11390行）并评估精简空间：迁移残留、空注释、重复块可删约100行，主体注释质量高不建议大改
- added:
  - `scratch/scan-comments.mjs`
  - `scratch/comment-scan.json(过程产物)`

### 14:01 | Codex

- done: 浏览器标签右键菜单：9 条目（新建/复制/刷新/复制链接/系统浏览器打开/休眠/关闭/关闭其他/关闭右侧）+ 中键关闭，复刻 WorkbenchTabBar 菜单视觉与交互，binding 通道兼容 kb 槽位；独立 worker 审核后修复 4 个缺陷（D1 休眠实驻标签刷新走 resume 正链路、D2 休眠失败撤销标记放弃、D4 kb 关标签补清理、D6 注释修正）；CDP 端到端验证通过
- modified:
  - `src/renderer/src/components/free/web/FreeWebTabStrip.tsx`
  - `src/renderer/src/components/free/web/useWebTabLRU.ts`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/components/workbench/KbBrowserSlotContent.tsx`
  - `src/renderer/src/components/workbench/kbBrowserSlotStore.ts`
- lesson: web 标签生命周期关键陷阱：store 的 isHibernated 与实例 isHibernatedRef 无同步通道，外部清休眠态无法进实例——任何面向休眠标签的新入口（如右键刷新）必须走 handle.resume()/suspend() 正链路，禁止依赖 reactiveUrl 管道穿过度假定；手动休眠活跃标签必须先切邻位且打 governor 标记，否则 LRU 救援链立即唤醒；kb 槽位 binding 与 free store 的运行时键清理必须逐一对齐（activeWebviewTimes/governor 标记）

### 13:18 | Codex

- done: Complete icon replacement: regenerated missing assets/logo.icns from new SVG artwork (padded dock variant, PNG-compressed icon family 16-1024) so mac packaging reference resolves; confirmed logo.png/dock-icon.png/renderer logo.png already replaced in prior step
- added:
  - `assets/logo.icns`

### 13:14 | Codex

- done: Redraw app icon as clean vector SVG: measured original bitmap pixel-precisely (panel edges, wave boundaries, radial gradient), rebuilt parametrically, iterated render-diff to IoU 0.992 / color MAE 2.7, verified zoomed crops and small sizes; regenerated logo.png/dock-icon.png/renderer logo.png from new assets/logo.svg
- added:
  - `assets/logo.svg`
- modified:
  - `assets/logo.png`
  - `assets/dock-icon.png`
  - `src/renderer/src/assets/logo.png`
- lesson: app icon black wave/outlines are transparent cutouts not strokes: icon reads as black wave on dark bg, white wave on light bg; bitmap-source ragged edges are best fixed by measuring geometry numerically (subpixel alpha scans + spline/line fits + least-squares gradient) and re-rendering, diffing with alpha IoU

### 13:08 | Codex

- done: 完善 SHOTCRAFT 宣传片脚本（未进入制作）：按确认的 Ramp It Up 完成节拍分析（120.002 BPM，命中率 98.4%，平均误差 3.0ms）和 BGM 剪辑（源第 3-43 小节 + 第 48 小节及尾音，86 秒）；脚本新增 2.4 界面元素矢量重绘、实机素材规则，重写第 3 节音乐结构与锚点，第 4 节总表和 S08-S15 按音乐重新对点，第 5、7、9 节同步素材来源
- decision: 吞并冲击钉在第 6 小节第 3 拍（帧 330，全曲最强底鼓真实瞬态），而非小节下拍；字标落定钉在第 42 小节下拍（帧 2460）
- added:
  - `promo-studio/shotcraft/analysis/analyze_beats.py`
  - `promo-studio/shotcraft/analysis/edit_bgm.py`
  - `promo-studio/shotcraft/analysis/beat_data.json`
  - `promo-studio/shotcraft/analysis/grid_drift.json`
  - `promo-studio/shotcraft/analysis/bgm_edit.json`
  - `promo-studio/shotcraft/public/audio/bgm-ramp-it-up.mp3`
  - `promo-studio/shotcraft/public/audio/bgm-edit.wav`
- modified:
  - `promo-studio/SHOTCRAFT-SCRIPT-v1.3.7.md`
- lesson: beat_track 拍点时刻相对 hop 128 onset 系统性滞后约 16ms，网格拟合后需按有鼓段中位误差整体校正 t0，否则平均误差超过 10ms 门槛
- unresolved: BGM 剪辑接缝（82.0s）的和声顺接需用户试听；制作阶段由用户另起对话开始

### 13:07 | Codex

- done: 浏览器面板标签发声时显示喇叭图标：FreeWebTabView 用 isCurrentlyAudible() 轮询+media 事件即时复查检测发声，经 onAudibleChange 回流 FreeWebPaneContent/KbBrowserSlotContent 的瞬态 audibleTabs map，FreeWebTabStrip 标签与溢出列表渲染 volume_up 图标（AppIcon 新增 Volume2 映射）；休眠标签不显示；隔离实例 CDP 端到端四项断言（出现/暂停消失/恢复再现/导航离开消失）全部通过，用户以 bilibili 视频实测验收通过
- modified:
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabStrip.tsx`
  - `src/renderer/src/components/free/web/FreeWebTabView.tsx`
  - `src/renderer/src/components/free/web/FreeWebPaneContent.tsx`
  - `src/renderer/src/components/workbench/KbBrowserSlotContent.tsx`
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
- lesson(promoted): Electron webview 发声检测（E42 实证）：media-started-playing/paused 按每个媒体元素逐次派发、无配对关系且不含静音信息，不能用来计数；isCurrentlyAudible() 才是聚合信号（含多音源/静音），翻转收敛约 0.4-1s，正确做法是 media 事件即时复查+350ms 补查+1s 轮询兜底——导航离开/休眠/LRU 卸载无需专门清理即可自动归零
- unresolved: data:text/html 导航会被 useWebviewLifecycle 的 handleDomReady 当作 Chromium 内部错误页弹「无法连接」覆层（误伤正常 data: 文档），属既有错误页判定逻辑的边界，本次未改动

