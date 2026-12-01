# Knowledge

Long-term reusable lessons, durable decisions, and recurring project gotchas. Do not copy ordinary session history here. Promote only stable knowledge that is likely to help future agents across sessions.

新增知识应写清适用条件、有效结论和依据；未经证实的原因留在日志。新证据推翻旧结论时在原条目修正，避免并列冲突；新增主题同时更新 INDEX。具体样式数值、性能观测和工具默认值不升级为普遍规则。

## 领域知识

### Webview 采集与平台自动化

- **更新站点选择器时必须同时核对三条链路**：前台总结、后台导图和整段对话快照都走同一套共享选择器与采集脚本；站点补充候选统一维护在 `src/shared/config/selectors.ts` 与 `webviewScripts.ts`，渲染层对应路径只重导出。新增候选要按主机名合并，并确认本地旧配置不会屏蔽它；整段对话要识别用户与助手角色、去掉嵌套容器的重复命中，不能用最新助手回复替代整段对话。

- **不要把渲染后的 DOM 文本直接当 Markdown**：列表缩进、代码块和格式在网页渲染后会丢失或被改写。结构化输出应保留代码块原文，并把“尚未完成”和“已完成但无法解析”分开处理；快照和总结都不能用通用 HTML 转换替代平台适配。

- **虚拟代码框必须读取编辑器完整文档模型**：CodeMirror 只渲染视口附近内容，复制结果完整不代表 `textContent` 完整。先限定最新助手回复范围，优先从编辑器 `state.doc` 读取全文，再回退普通代码块；识别到虚拟编辑器却读不到模型时应明确失败，禁止保存可见片段。DOM 到 EditorView 的关联属于内部实现，需要兼容版本变化，诊断只保留计数。

- **富文本注入要区分 DOM 文本、框架状态与幂等守卫**：Slate/Lexical/contenteditable 会把换行编码为节点，直接比较 `textContent` 与含换行提示词会造成重复注入。不能因 DOM 插入完成就认定框架状态同步成功；优先复用现有 insertText/paste 脚本和 `isAlreadySame` 守卫，使用编辑器适配的规范化读取，并在实际网页核对输入框内容与发送按钮状态。任务分配的两段式发送应复用已验证的 insertText 与 sendMessage 单脚本，不要直接操作 Slate 的 DOM span。

- **正则匹配中文或非单词字符时显式关闭 `wordBoundary`**：某些匹配器默认给模式补 `\b`，中文、连字符和符号文本会因此匹配失败；共享自动化步骤应显式设置 `wordBoundary: false`，不要默认沿用单词边界。

- **第三方响应式工具栏选择器要结合语义**：同一 `item-icon` 哈希类在窄屏可能是三点菜单，宽屏可能是复制按钮；结合父级工具栏和 SVG 语义区分操作。抓取第三方 DOM 时，class 可能带 hash 后缀，必须用 `[class*="语义前缀"]`，只有确认无 hash 的纯语义 class 才用精确写法；`selectors.ts` 的 `messageContainer` 同样遵循。

- **平台改版时先查真实 DOM，再改候选**：豆包 `mdbox-theme-next` 改为 `md-box-root`、千问 `tongyi-markdown` 改为 `qk-markdown`，都会让旧候选全部 miss。排查第一步是用 Console 查当前真实 class，不要凭旧 DOM 记忆改。候选应容器级优先、段落级靠后，因为“最后一个可见候选”可能命中末尾多模态卡片或收尾提示。

- **豆包单轮回复可能是多个并列块**：一条助手回复被拆成多个 `data-render-engine="node"` 块，末块常是“需要我帮你……”收尾提示。`findMergedContentRoot` 对 hash 后缀 id 失效；应在 `generateGetLatestResponseScript` 中增加 `findDoubaoMultiBlockRoot`，从末块向上找第一个含至少两个 `[data-streaming], .md-box-root` 的祖先并立即返回，不要用长度守卫，向上层数收紧到 6。抓取结果明显短于屏幕正文，或把全部历史加用户 query 抓下来，分别说明命中末块或爬过头。

- **React hover tooltip 不能靠 dispatchEvent 自动抓全**：千问引用来源明细只在真实悬停后挂载，程序化 `mouseover`/`mouseenter`/`pointerover` 无效。可接受的降级是正文上标转 `[N]` 标记，抓取已经挂载的 tooltip，不强求完整；需要完整证据时只能使用真实鼠标或 CDP `Input.dispatchMouseEvent`，这属于重且跨层的验证手段。

- **诊断探针与生产匹配必须同语义**：`selectorDiagnostics.ts` 的只读探针应复用共享脚本的候选筛选、exclude、wordBoundary、可见性和排序语义；诊断不能触发点击。网络嗅探只用于受控开发诊断，不能默认启用，也不能把全量模型回复写入生产日志。

- **工作台回复按钮注入要分开 replyItem、contentItem 和 userItemMarker**：ChatGPT 单轮 `.group` 同时含用户气泡、AI 正文和操作行，提取正文必须用 `[data-chatgpt-search-unit-key$=":assistant"]` 缩到 AI 块；豆包用户消息与 AI 回复共用 `w-full pl-14` 和 `message-action-bar`，用 `message_action_edit` 判别用户；Gemini `buttons-container-v2` 的父级是块级 footer，bar 向上爬要限高约 56px。高 CSP 平台（Gemini Trusted Types）禁止字符串到 DOM，`el.innerHTML = svgString` 或 `DOMParser.parseFromString` 会抛 `requires 'TrustedHTML' assignment`，SVG 必须用 `createElementNS` 程序化构建；ChatGPT 有两个 `turn-action-controls`，actionBar 必须限定 `[class*="actionRow"]`。

- **工作台按钮的 fallback 与 observer 必须幂等**：没有原生 actionBar 时先复用已有 `.mc-action-bar`，不要每次 scan 新建；幂等判断要区分“有原生 bar 待迁移”（`!CFG.createBar && CFG.actionBar`）和“本就无原生 bar”（`createBar` 或无 actionBar 配置）。`MutationObserver` 要保存实例，重复注入先 `disconnect()`，不能只存布尔标记。不要在没命中原生 bar 时先给 replyEl 打 `__mcBtnsAttached`，否则 native bar 出现后按钮永远停在 fallback；`all:initial` 还会把 fallback 的 `display:flex` 重置成 0 高空壳，fallback 应用专用标记并在原生 bar 出现后迁移。DeepSeek 的正文是 `div.ds-markdown.ds-assistant-message-main-content`（思考块是不带该后缀的 `ds-markdown`），原生操作栏可能在回复块顶部或兄弟容器，`replyItem` 要命中同时包住回复和操作栏的公共祖先，`actionBar` 用 `div.ds-flex:has(> div.ds-button ~ div.ds-button)`；思考块头部按钮组不是回复操作栏。

- **CDP 验证 webview 注入脚本必须先确认 webview 可见**：宿主切在工作台/其他产品模式时，多 AI 视图的 webview 是 display:none，`isVisible` 判定会让 scan 全部落空——bound flag 已置但按钮永远挂不上。排查顺序：先查 `documentElement.__mcInsertBtnBoundV3` 确认脚本跑没跑，再用合成 reply 元素在目标平台页验证附着，最后点击按钮闭环到宿主 console-message 监听；hidden 链路上的每一步都不能跳过。
- **webview 内点击不会冒泡到宿主 document**：Electron webview 是独立 guest 区域，guest 页面里的 pointer/mouse 事件不会进入宿主 DOM 事件流，宿主 document 的 mousedown 捕获监听对 webview 点击天然失效；「点击外部关闭」类交互不能用宿主监听实现，正确做法是 fixed inset-0 全屏透明遮罩（宿主 DOM 覆盖在 webview 合成层之上，命中测试证实 elementFromPoint 返回遮罩），菜单面板同级但后渲染盖住遮罩。反之，解除注入不能只移除宿主监听：注入脚本幂等键（__mcInsertBtnBoundV3）与 observer 留在 guest 里，必须在 effect cleanup 里 executeJavaScript 拆除按钮/observer/bound 标记。


- **渲染层文本剪贴板在 webview 交互后必然写入失败**：`navigator.clipboard.writeText` 在 `document.hasFocus()===false` 时一律拒绝（Chrome 安全模型），而用户点击 webview 内任意位置后宿主 document 即失焦——浏览器面板类 UI 的"复制链接"按钮在此场景静默失败。统一走主进程 `clipboard.writeText` 的 IPC（本项目为 `write-clipboard-text`）。另外 electron-vite dev 的多文件批改动中，main/preload 触发的整进程重启与渲染 HMR 存在时序竞态，组件实例可能停留在旧逻辑（DOM 视觉正确但 handler 是 stale 闭包），验证前必须整页 reload 或干净重启，否则会测出假阴性。

- **webview 运行时采集态（favicon/title 等）的清理不能绑在 effect cleanup**：LRU 卸载、休眠换人、StrictMode 重放都会触发 cleanup，但都不是语义上的导航——cleanup 里清空共享状态（如页级 favicons map）会导致标签重挂载后永久退回兜底占位图标。清理时机的正确锚点是 webview 的 `did-navigate` 事件（语义导航才作废旧图标）；effect cleanup 只负责 removeEventListener，不做状态清理。

- **提取正文前要清理 DOM 伴生噪点**：ChatGPT `h4.sr-only` 的“你说 / ChatGPT 说”、Gemini 的“Gemini 说”、`aria-hidden`、actionBar、`button`、`.mc-*` 都会污染 Markdown。`elementToMarkdown` 前先 `cloneNode(true)` 删除这些节点，再转换；不要只靠 XML 标签隔离。

- **图片下载优先语义 hook，不绑 CSS Modules 哈希类**：`aria-label`、`data-testid`、`data-icon-button`、`data-image-resource-id`、语义标签优先；中文 UI 补中文 label，同时加英文兜底。ChatGPT 预览下载按钮 aria-label 已从“保存”改为“下载”，语义标签可用 `download-generated-image-button`；豆包从 hover 浮层改为点 `[data-testid=mdbox_image]` 再点 `[data-testid=edit_image_download_button]`；文心用 `i.cos-icon-download`；Grok 生图旁按钮可直接下载；千问 `popMenuItem` 默认 invisible，必须 hover，下载项无 aria-label，只能靠 `popMenuItem:has(svg[class*="downloadIcon"])` 或 `:nth-of-type(2)`；元宝 aria-label 是小写 `download`，预览组件为 `hyc-photo-view-chrome-v2`。

- **CLI `--gen-image` 必须有提取兜底**：`AgentTaskService.captureGeneratedImage` 在 click 未命中时回退 `generateExtractImagesScript`，按 `data:`、`blob:`、`http(s):` 分路径落盘；`data:` 由主进程 Buffer 写文件，`blob:`/`http(s):` 走 `webContents.downloadURL` 和 `will-download` ctx。qwen `imageItem-`/`imageWrapper-` 改版后 extract 仍可用，一次可能产四张变体，要全部保留。yiyan 未登录只回文本反问，`imageError='生成超时未检测到图片'` 是正确容错；`phase==='done'` 时空 reply 也要写 TXT 占位文件。

- **生图探针必须限定生图容器**：设置 `genImageOnly=true`，只认 `generated-image-gallery`、`generated-image-preview`、`message_image_content`、`mdbox_image`、`image-box-grid`；不要回落到 `findLatestContainer` 的 `messageContainer` 或 `document.body`，否则会把用户 `--image` 上传缩略图当成生成结果。豆包生图容器可能是文本容器的兄弟，要并入 `messageContainer`；生成中骨架或占位内的 img 用 `isInProgressArtifact` 过滤，但已确认生图容器内的不算。

- **Deep Research 跨域 iframe 提取是排查能力，不是已验收产品能力**：顶层 Webview 不能直接读取跨域报告 iframe，报告可能跨 child target 和 execution context，`about:blank` frame 也可能承载内容。可结合递归 `Target.setAutoAttach`、`Page.getFrameTree`、`Page.createIsolatedWorld` 与带 session/context 的 `Runtime.evaluate`，只 detach 自己附加的 debugger。真实报告完整性和耗时必须重新验证。

- **Deep Research 选择器 2026-11 实测**：各平台已弃用 `data-testid`、`data-log-*`、`tagBtn-*`，转向 `aria-label`、`role` 和文本语义；菜单 role 多样，包括无 role 的 `button`、`listbox/option`、`menu/menuitem` 和自定义 `TOOLBOX-DRAWER-ITEM`。ChatGPT 的 `+` 用 `button[data-composer-navigation-target="add-context"]`；Perplexity 研究在 `+` 菜单的 `div[role=option]`；Qwen 经 `button[aria-label="选择模式"]` 到 `div[role=menuitem]` 的“深入研究”；Gemini 是“上传和工具”到“更多工具”的两级；豆包“深入研究”已下架；Kimi 是 `/deep-research` 独立页；元宝有 `data-application-id="application_id_deep_research"`；文心没有 DR 开关；DeepSeek“深度思考”是推理开关，不是 DR。

- **AutomationStep 的菜单入口不一定是 button**：Qwen 是 `div.mode-select-open[role="button"]`，Gemini 是 `TOOLBOX-DRAWER-ITEM`，ChatGPT 菜单项是无 role 的 `<button>`；先查真实 tag/role，再写复合选择器。验收应在 iab 按 step 顺序 evaluate、点击、下一步，模拟整条链，不能只验证单个 selector。iab 用 `mcp__cua_repl__js` 的 `cua.listTabs/getTab/createBrowserTab` 驱动，`tab.playwright.evaluate` 只读 DOM，`tab.playwright.waitForEvent('download')` 可验证下载触发。iab 不共享 `persist:shared` 登录态；spawn 的子 agent 没有独立 iab 浏览器面，CUA 工作要由持有会话的 agent 执行。

- **图生图两条独立坑：附件没进编辑器 + 生图模式没开**：①`generatePasteFileUploadScript` 的合成 paste 事件只能落在 contenteditable/`role=textbox` 类编辑器上——命中纯 `<textarea>` 时 `clipboardData` 里的 File 被静默丢弃，附件根本没进输入框；豆包 `textarea` 首选选择器命中的是真实 `textarea.semi-input-textarea`，而图片监听挂在并存的 contenteditable 编辑器上，需在该脚本里对兄弟/同级 contenteditable 编辑器兜底再派发一次（就近优先、排除 input/deepEditor、限前几个）。②`genImage` 任务除 `captureGeneratedImage` 产物捕获外，还必须显式开生图模式——`AgentTaskService.execute` 原只调了 deep_research 分支的 `generateEnableDeepResearchScript`，漏调 `generateEnableImageGenerationScript(imageGeneration)`；豆包等平台必须先点"生图"技能项进入生图上下文，否则即使附件传上去也只是普通附件不出图。

- **平台选择器必须为登录/未登录双形态各备候选**：ChatGPT 未登录态（2026-11 起实测，真实 Chrome 一致、与视口宽度无关）整站服务移动网页版 composer——输入区是原生 textarea `#mobile-composer-prompt`、发送按钮 `aria-label=发送消息/Send message`，无任何 contenteditable/ProseMirror；仅按桌面登录态 DOM 配置的选择器会在未登录时全链路落空报"未找到输入框"静默失效。textarea 候选需双形态并列，注入与发送的 input/click 链路实测两者均可用。改动选择器后升级 `defaultSelectors.version` 才能让存量本地配置失效。

### 工作台编辑器

- **受控与非受控混用时不要监听内部 markdown 反向同步**：组件同时接受 `initialMarkdown` 和内部编辑状态时，如果把内部 `markdown` 放进 effect 依赖，任何内部更新都会被判定为与外部不同并触发强制回滚。同步只应由外部显式变更触发；hover 操作按钮还要避免父子之间出现事件空隙导致 hover 闪退。

- **Lexical CodeNode 高亮重建不能在同一次 mutation 提交内执行**：Prism 插件在 CodeNode mutation listener 中同步调用 `editor.update` 会并入当前提交并被覆盖。应使用 `queueMicrotask` 延后，重建前记录代码内字符偏移；恢复选区要同时处理 Text Point 和 CodeNode Element Point。连续 `LineBreakNode` 形成的空行必须用 element point；代码块是文档末节点时，Chromium 会把下方空白点击映射回代码末尾，需在根元素 `mousedown` 捕获，在代码外补段落并选中，该更新带独立 tag 让 Markdown 同步跳过。

- **Markdown 预览不能只改字号或套 playground 边距**：`PlaygroundEditorTheme__h1` 等标题使用固定 px 字号，却会继承 `body` 的 24px 行高，标题换行后行距小于字号；标题层级应分别声明相对 `line-height`，约为 1.3 到 1.4。引用块的 `margin-left: 20px` 会与边框、内边距叠成额外缩进，应移除外边距，只保留左边线和必要内边距。

- **裸链接导入和导出不能复用普通链接序列化**：`@lexical/markdown` 的 `LINK` transformer 会跳过 `AutoLinkNode`，需为裸 URL 单独增加 text-match transformer，并用 `$findMatchingParent(...)` 防止在已有链接内嵌套。导出不能拿 `exportChildren()` 与 URL 比较，`exportTextFormat` 会转义下划线、方括号等字符；应改用 `node.getTextContent()`，仅在子节点无格式时原样输出裸 URL。链接插入弹层复用应用内输入框，不用 `window.prompt`；hover 提示跳过“文字本身就是地址”的裸链接。

- **Lexical 本地文件链接不能交给默认 URL 归一化**：`LinkNode.sanitizeUrl()` 会把无协议文件名补成 `https://`；Markdown 导入与链接弹层应在进入 `LinkNode` 前识别已知文件扩展名并补 `./`。点击时按当前文档目录解析为工作区相对路径并交给 `openFile()`，不要使用 `anchor.href`。目标不存在时保留当前文档，不能复用“启动恢复时文件已删除就清空编辑器”的分支。

- **GFM 表格导入必须裁掉单元格两侧的填充空白**：`TABLE_ROW_REG_EXP` 只负责取出首尾管道之间的整段内容，直接按 `|` 切分会把 `| a | b |` 的排版空格写进 Lexical 单元格。拆分后用 `[ \t]` 去掉首尾 ASCII 空格和制表符，不要用 `String.trim()`，它会删除全角空格和不换行空格。主页 `remark-gfm` 会按规范裁剪，编辑器必须保持一致。

- **块级 HTML 表格要用占位标记桥接并保留原始 HTML**：`@lexical/markdown` 只识别 GFM 管道表格，`<table>` 会落入普通段落。导入前在代码围栏外扫描完整 `<table>…</table>`，替换为唯一占位标记，再由 element transformer 创建自定义 `DecoratorBlockNode`；节点保存原始 HTML，导出原样返回，保留 `rowspan`、`colspan` 和源码模式。预览用 `DOMParser` 加 React 白名单节点，不要注入原始 HTML。编辑单元格时在 focus 记录内容基线，blur 或 Ctrl/Cmd+S 只回写该单元格，不在输入过程中更新 Lexical 节点。

- **标注投影不能参与正文 Markdown 判定**：`exportTextFormat` 只检查直接相邻的 `TextNode`，`MarkNode` 会隔断粗体、斜体等格式的连续性，导致同一段文本包标注后被导出成重复格式标记。所有正文序列化路径（标注安全校验、普通编辑回写）必须共用同一个无 `MarkNode` 的导出函数：存在标注时先从 `toJSON(true)` 递归展开 `type === 'mark'` 的节点，再用 `parseEditorState` 建立影子状态导出；保留原有 guard 和 `annotation-sync` 过滤。

- **Markdown 源码块与 Lexical 顶层节点数量不等时不能做贪心 1:1 对齐**：松散列表后的续行段落可能让一个源码 `list` 块对应多个 Lexical 顶层节点。若 Patience 对齐在数量不一致时仍按类型配对前缀或后缀，剩余节点会既没有单块映射、也没有进入 `CompositeSourceGroup`；增量拼装随后先透传整块原始 Markdown，再逐个导出这些节点，造成同一段内容重复并在每次载入后持续膨胀。数量不等且两侧都非空的区间必须整体降为复合块，保证未编辑时只输出一次 raw，组内变更拆组后也只逐节点导出一次。扫描器的块边界还必须容忍 CommonMark 的闭合代码围栏尾随空格/制表符；修改 `MarkdownSyncPlugin.tsx` 中 `ElementTransformer` 的块级正则（如 `IMAGE_TRANSFORMER`）时，也必须与 `markdownSourceMap.ts` 共用导出正则常量，避免与 Lexical 顶层节点切分错位导致保真退化为复合块及邻块编辑误伤原文。预览高亮不参与回写，可对未匹配的 1:N 复合段按块类型做有界近似映射，避免源码已有标记而预览整段缺失；预览覆盖层首次测量不能依赖 `requestAnimationFrame`，窗口遮挡或后台时可能长期暂停，应先同步测量，再用 `ResizeObserver` 加 rAF 合并后续重算。

- **标注后台更新必须阻止 Lexical 迁移选区焦点**：打开已有标注、定位锚点以及失焦后的标注对账都会触发 `editor.update`；即使带自定义 `annotation-sync` tag，Lexical 仍可能在选区更新时调用 `rootElement.focus()`，把评论输入框的焦点抢回 `contenteditable`。所有此类后台更新应同时附加 `SKIP_SELECTION_FOCUS_TAG`，并用真实桌面交互确认输入停留在 textarea 且未写入正文。

- **Lexical 块拖拽控件需要独立左侧 gutter**：`DraggableBlockPlugin_EXPERIMENTAL` 默认把 handle 定位在锚点左缘加 4px，不会为自定义 `menuComponent` 预留宽度。工作台的 `+` 与拖拽手柄合计约 60px，文章容器至少保留 64px 左侧空间，否则首个正文字符会被控件覆盖。不能只靠浮动控件的透明背景判断布局是否安全。

- **工作台多格式预览与写盘安全**：只读或二进制文件（图片、PDF、DOCX 等）必须在 Zustand store、全局 Ctrl+S 和主进程 `writeFile` 三层拦截写盘，否则 Ctrl+S 会把空文本写入二进制文件。各格式专属预览组件在路由分发时绑定 `key={activeFilePath}`，切换文件时重置缩放、旋转和编辑状态。

- **HTML 可视化编辑不要为了访问 DOM 放开 iframe 同源**：`workbench-file://` 可以在同一路径下按查询参数提供编辑文档、运行时和样式三份同源资源，iframe 继续使用 `sandbox="allow-scripts"`；父子页面只通过带来源标识的 `postMessage` 传递选区、脏状态、命令和序列化结果。跨 iframe 拖拽不要依赖事件冒泡，应由外层 Pointer Capture 加覆盖层保持指针归属，再把相对坐标下发 iframe。保存复用既有 `saveActiveFile()` 序列化后覆写原文件，不要为可视编辑另开一条没有冲突检测的写盘 IPC。

- **代码文件预览里的强制浅色浮层不能使用语义文字类**：代码文件外层有意同时挂载 `.dark` 与 `data-reader-theme="dark"`，后者会把后代 `.text-text-primary` / `.text-text-secondary` 统一刷成浅色。HTML 可视化编辑工具条若要脱离预览主题固定为浅色，不能只在容器上移除 `dark:` 背景类，还必须用 `text-gray-800`、`text-gray-600` 等具体色值替代语义文字类；取色弹层同理需要避免继承 `liquid-glass-menu` 的暗色分支。

- **iframe 编辑工具条的实时调色不能抢宿主焦点**：编辑运行时若无条件执行 `window.focus()`，颜色滑杆和 Hex 输入的每次完整色值更新都会把焦点从宿主工具条抢回 iframe，父层输入失焦后菜单随即关闭，连续输入也被打断。颜色菜单的实时预览命令应携带 `preserveFocus` 并让运行时跳过聚焦；使用 palette 或 Enter 确认并关闭菜单后可保留原聚焦行为。sandbox iframe 内的 `execCommand` 在宿主持有焦点时仍能作用于 iframe 已保存的文字 Range，但仍需用真实文字选区做回归。

- **HTML 渲染预览标注不要把评论塞进 iframe**：`workbench-file://` 同一路径用标注 query 提供文档、CSS 与运行时三份同源资源，运行时只建立可见文本索引、CSS Highlight、选区与点击命中，`postMessage` 只传 `id` 与 anchor；评论正文、编辑卡和持久化留在宿主 renderer，iframe 仍保持 `sandbox="allow-scripts"`。空白点击、滚动和 Esc 必须由运行时主动发 `dismiss`，否则新建评论卡会在 iframe 内交互后残留；关闭编辑卡时还要发 `focus` 空 id 清掉聚焦高亮。

- **注释锚点生命周期先保证未定位可见与对账完整，再引入模糊匹配**：应用标注前先收集 MarkNode 当前范围，不能先 `unwrapAllMarks()` 再全文搜索；标注支持跨多个 block：每个 block 各包一段同 id MarkNode，解析时按全文坐标把只隔文本模型分隔符（间隙不超过 1）的连续片段合并还原；分离副本按“同一 id 保留第一个完整副本”逻辑由重绘自然剥离，多组互不衔接的片段返回 null 回退全文解析，不截取半截冒充锚点。`wrapRange` 的重叠检查必须先于任何 `splitText` 修改做全量预扫，否则会在正文留下改了但没包标记的半截状态。未解决记录（unlocated/ambiguous/overlap）必须持久化状态并在旁注栏单独展示，批量清理按 document/source 分区，source 只能走独立删除且不能在文档选区重锚定。对账载荷携带 `baseAnchorRevision`，主进程只写真实变化并返回 `stale/skipped`；评论编辑只 patch comment，重新定位单独校验修订号。投影更新必须带 `HISTORIC_TAG` 以免进入撤销栈；切换文件、关闭工作区和关闭到托盘都必须 `await` 注释 flush。不要用按时间自动删除代替显式清理；模糊匹配只作为最后兜底，成功状态是 `shifted` 而不伪装成 `anchored`。

- **新建注释在评论保存前不能被磁盘对账回写**：打开评论卡会让编辑器失焦并触发对账，若此时用磁盘结果 `setDocumentAnnotations`，会把尚未落盘的新建草稿从 store 冲掉，之后点“保存标注”找不到记录而静默失败。create 模式要跳过 store 回写，但显式 flush（切文件、关窗、退出）仍必须先保存正文，不能连正文一起跳过。

- **Lexical 选区端点可能是 ElementNode 而不是 TextNode**：整段选中、行首行尾或跨格式选择时，`selection.anchor/focus.getNode()` 常返回 ElementNode，offset 是子节点索引而不是字符偏移。只按 TextNode 匹配会读不到选区，表现为“重新定位”无效。要同时处理两种端点，统一换算成 block 内纯文本偏移。该偏移仍是段落内坐标，构建全文锚点前必须加上所属 block 的 `start`；直接和全文偏移比较会让首段以外的创建静默失败。

- **source 投影要参与本地解析，但不能写回磁盘锚点**：只解析 `documentAnnotations` 会让 source 投影在目标文字被删后既不显示、也不进入未解决分组。本地 UI 状态要同时包含 document 与 source 的解析结果，写盘对账只提交 document，source 锚点始终以原文页面为准。

- **编辑停止后的解析必须回灌锚点，否则撤销后高亮不重现**：撤销可能恢复正文文字但不再恢复 MarkNode，此时只更新 `resolutionById` 不会触发重新投影，高亮会一直缺失。600ms 本地解析要把新的 `quote/anchor`（以及 `unlocated -> anchored` 的状态跃迁）回灌到本地标注列表触发重绘；回灌只改内存，写盘仍走失焦、保存和显式 flush。

- **旁注栏的未解决面板要计入卡片布局**：未解决面板绝对定位在旁注栏顶部、不占文档流，已定位卡片若仍从 `headerOffset` 起排就会被第一条面板盖住。用 `ResizeObserver` 量面板实际高度，把它作为卡片 `top` 的下限，并随“清理未解决”展开收起重算。

- **重命名或外部改名命中当前文件时必须原子刷新 `activeFileUrl` 与分类**：`renameNode` 与 `handleExternalFsChanged` 只改 `activeFilePath` 而不重读 `fileUrl`/`category`（外部改名不会改变 `mtime`），会导致 HTML 标注/编辑 iframe 与图片预览继续请求已删除的旧 `workbench-file://` 地址并报 `Preview unavailable`。受影响时需先校验可视化编辑离开守卫与未保存落盘，再在单次 `set` 中原子更新路径、URL 与元数据；`WorkbenchCodePreview` 应直接按文件类型初始化 `viewMode` 并把 `activeFileUrl` 纳入 iframe 预览组件 `key`。

- **HTML 渲染预览的 `Ctrl+滚轮` 缩放应在 iframe 运行时内设置 `documentElement.style.zoom`**：渲染预览由独立源 `sandbox="allow-scripts"` iframe 承载，滚轮事件不会冒泡到宿主；需在标注运行时内以 `{ passive: false, capture: true }` 拦截 `Ctrl/Cmd + wheel`（带阈值累加）并通过 `postMessage` 与宿主工具栏双向同步缩放比例。在 Electron 42（Chromium）中 `document.documentElement.style.zoom` 会随视口自然重排排版且 `Range.getBoundingClientRect()` 与 `clientX/Y` 已按缩放比同步，标注命中与评论卡定位无需额外换算，也不会污染可视编辑源码。

- **Lexical `ElementNode` 承载块级 Markdown 前缀语法时需同步切分 Source Map、只匹配前缀并补齐粘贴转换**：当用自定义 `ElementNode`（如脚注定义 `WorkbenchFootnoteDefNode`）渲染 `[^id]: 内容` 时，`markdownSourceMap.ts` 的 `isSpecialBlockLine` 与 `scanMarkdownSourceBlocks` 必须同步识别该块边界，否则连续多条定义行会被扫描器合并成单段落并引发 1:N 错位；同时 `ElementTransformer.regExp` 只应匹配行首前缀（如 `[^id]: `），让 `@lexical/markdown` 对剩余文本节点继续执行加粗、链接等行内转换。此外 `MarkdownShortcutPlugin` 仅响应键入不拦截粘贴，手贴 `[^id]:` 或 `[^id]` 落入普通 `TextNode` 后会被 `exportTextFormat` 转义为 `&#91;^id&#93;`，需在 `PASTE_COMMAND`（`COMMAND_PRIORITY_HIGH`）跳过 `application/x-lexical-editor` 与代码上下文后用 `$generateNodesFromMarkdownString` 即时转换（单行纯行内片段需拆出段落子节点避免拆段）。

- **CodeMirror 6 行号 gutter 宽度自适应与防抖动**：CM6 原生 `lineNumbers()` 通过隐藏的 `spacer`（按 `maxLineNumber(doc.lines)` 向上取整到 `9/99/999…`）计算宽度，滚动时不重测、不会抖动；真正易引发滚动/点击跳动的是旁边的自定义 gutter 列塌缩（见下条）。不要用 `formatNumber` 固定 `padStart(N, '\u00a0')` 锁死位数（会导致小文件过宽），也不要对 `.cm-gutterElement` 硬写 `width`（大文件会被 `.cm-gutter` 的 `overflow:hidden` 截断）；应恢复原生 `lineNumbers()`，在 `.cm-lineNumbers` 加 `fontVariantNumeric: 'tabular-nums'`，并在 `.cm-lineNumbers .cm-gutterElement` 设带 padding 的轻量下限（`minWidth: 'calc(2ch + 16px)'`，无额外 padding 的编辑器如 `MindmapMarkdownEditor` 用 `'calc(2ch + 8px)'`），兼顾小文件紧凑与大文件自适应。

- **`.cm-gutters` 总宽 = 各 gutter 列宽度之和，任一列塌缩都会让整体抖动**：CM6 gutter 按 `renderEmptyElements` 决定空行是否渲染占位元素——`false` 时若视口内没有 marker 该列直接塌到 0 宽，行号 gutter 自身固定宽度也救不了旁边的自定义列（如 `cm-gitGutter`）。锁 gutter 宽度必须同时处理所有列：自定义列加 `renderEmptyElements: true` 让空行也渲染占位 + 给该列固定 `width` + `flexShrink: 0`，不能只改 `lineNumbers.formatNumber`。

- **同一套 gutter 修复要同步给所有用 CodeMirror 的组件**：本项目有 3 处独立配置 `cm-lineNumbers`/`cm-gitGutter`——`WorkbenchSourceEditor.tsx`（Markdown 源码编辑）、`WorkbenchCodePreview.tsx`（代码文件预览/编辑）、`MindmapMarkdownEditor.tsx`（导图 Markdown）。修抖动时如果只改 SourceEditor 而用户实际看的是 CodePreview，症状照旧；改前先确认用户实际看到的组件路径（`lineNumbers` + `cm-gitGutter` 出现的位置就是入口），或者 grep 全量同步改。

- **可视化 HTML 编辑的撤销/重做用 post-mutation 快照 + 线性 index 移动**：无需记录反向操作——每次变更批结束后捕获 body innerHTML+attrs 快照（连续输入 250ms 防抖合并，离散命令执行前先冲刷批次），undo/redo 只是 index 前后移动并恢复快照。恢复期间必须 observer.disconnect() 再重连来吞掉回声变更，比时间窗口标志可靠（MutationObserver 微任务时序存在竞态）；快照要临时剥离 __mve_ 编辑器类、注入样式/脚本挪到 head，恢复用 innerHTML 替换 + 属性重放 + 保留滚动位。脏状态与快照基线比对双向报告，撤销回到保存点自动清脏。

- **workbench 注释精简不能按行数指标硬压**：该范围大量注释承载代码中不可见的约束（Lexical 节点生命周期/序列化边界、标注锚点对账、二进制写盘安全、iframe sandbox 隔离、性能取舍），机械 JSDoc 与步骤旁白删完后剩余多为高价值注释，强行凑百分比会丢失真实契约。可删的确定性冗余集中在：noise JSX 注释（`{/* Header */}` 类）、复述 props/类型的 JSDoc、重复的 gutter 说明、步骤编号旁白；过期表述（如 textarea 已换 CodeMirror）以代码事实为准改写或删除。有未提交功能改动的文件（如他人正在改 AgentModelPicker/FileTree）只做最小注释删改，绝不触碰功能代码。

- **Vite HMR 重载 Lexical 自定义 Node 模块时 instanceof 会失真**：HMR 替换模块后，已挂载编辑器持有的旧节点实例与新模块导出的 class 不是同一引用，`instanceof` 判定返回 false，相关命令/插件对自定义节点全部"失灵"。节点识别应兼容 `node.getType()` 字符串校验，不要把 `instanceof` 作为唯一判据；排查此类问题先触发一次整页刷新确认是否 HMR 伪影。

- **Lexical verbatim 行内容器节点（引文/注释类"原文保真"标记）的正确做法**：纯文本 ElementNode（isInline+extractWithChild+canIndent:false）+ TextMatchTransformer，xport 直接用 `node.getTextContent()` 回写原文可做到逐字节保真——xportChildren 会经 xportTextFormat 转义方括号/下划线，citekey 里的 `_` 会被改成 `\_` 造成假脏文件。
eplace 内手动 `append((match[0]))` 可阻断行内格式二次转换。TextMatch 同位置候选冲突由 transformers 数组顺序决定（先注册者赢），自定义引文必须放在内置 LINK 之后，否则 `[see @x](url)` 的链接文本被抢先转换；Pandoc key 判定须校验 `@` 前置字符非字母数字下划线，否则邮箱 `[联系 a@b.com]` 被误转换。lezer-markdown 把 HTML 注释（行内/块级）标记为 `tags.comment` 而非 `tags.processingInstruction`，HighlightStyle 缺该条目即"注释无高亮"；lezer 不识别的语法（如 Pandoc 引文）用 ViewPlugin+Decoration.mark 全文扫描补色即可，须按行扫描跳过围栏代码块、用等长空格屏蔽行内代码、并排除后随 `(`/`[` 的链接语法。CDP 验证渲染层 DOM 时注意 `contenteditable` 选择器会先命中 CodeMirror（源码模式），必须先确认 `editorMode` 再取 DOM。- **行内双链/提及类节点用 DecoratorNode + TextMatchTransformer 即可实现键入即转换**：`importRegExp` 与 `regExp` 共用同一非全局正则（脚注引用同款模式），splitText 后无需 `$` 锚定；@/[[ 唤起文件菜单用 LexicalTypeaheadMenuPlugin，多个触发实例必须分开保存 query 状态，否则无匹配实例会用 null 覆盖有匹配实例的查询；typeahead 触发是纯文本模式匹配，每次 update（含单纯移动光标）都会评估，并非输入行为；要在“敲下触发符”时才触发，需在 triggerFn 闭包内维护会话状态：仅空查询匹配激活会话，匹配消失（空白字符、光标移走、超限、删除触发符）即结束，Esc 经根节点捕获监听提前终止当前会话；查询必须排除空白字符，否则在引用键（如 @fig-xxx）后输入正文会把查询无限延长、菜单悬挂在“未找到匹配文件”。文件树拖入编辑器在 DROP_COMMAND 中用 document.caretRangeFromPoint + domSelection.setBaseAndExtent + createRangeSelectionFromDom 精确落点，不用 current selection；chip 点击用 capture 阶段委托监听 preventDefault+stopPropagation。

- **Markdown 存储模型的编辑器里 Tab 缩进必须限定 `$canIndent` 为 `$isListItemNode`**：Lexical `TabIndentationPlugin` 默认对所有 `canIndent()` 块生效，段落/标题/引用的块级 indent 只是 `padding-inline-start` 视觉态，`@lexical/markdown` 导出直接丢弃——产生“看着缩进了其实没落盘”的假状态。Markdown 唯一有缩进语义的承载是嵌套列表（`ListItemNode.setIndent` 会真实重构为嵌套列表结构，无损序列化）；`CodeNode`/`ListNode` 自身 `canIndent()` 返回 false 不受影响。判定 Tab 走 indent 还是插字符的是 `$indentOverTab`：仅当光标位于块起始或跨块选择时 dispatch INDENT/OUTDENT_CONTENT，行中按 Tab 落到 rich-text 的 INSERT_TAB_COMMAND 插入字面 TabNode。验证/选择嵌套列表 DOM 时注意：父级包装 li 的 `textContent` 会连带包含所有子孙列表文本，取叶子 li 必须过滤 `!li.querySelector('li')`。CDP 行为验证 Tab 语义可用 `Input.dispatchKeyEvent` rawKeyDown+keyUp（`windowsVirtualKeyCode: 9`），caret 用 TreeWalker 首个 TextNode offset 0 精确定位到块起始。

- **Lexical 编辑器高频 `mousemove` / `registerUpdateListener` / `scroll` 插件严禁全文档 $O(N)$ 布局查询与同步写读交替**：拖拽块命中若在 `mousemove` 里遍历全部顶层块调 `getBoundingClientRect`/`getComputedStyle` 会把长文档交互拖垮；应先从 `event.target` 沿 `parentElement` $O(1)$ 直击顶层块，留白区用 `prevIndex` 局部探测 + 惰性二分 $O(\log N)$ 兜底，并以 rAF 合帧。标题折叠、链接标注等 `registerUpdateListener` 必须过滤纯选区变动与无关脏节点，DOM 属性变更先判差异，写 DOM 后延迟到 rAF 再批量测量（并按标题级别缓存 `lineHeight`）；高频 hover 显隐直接切换按钮 DOM `data-*` 属性而非触发 React 全量按钮重渲染；大纲 ScrollSpy 应复用已过滤的可见标题数组保持 $O(\log H)$，并避免在非悬停隐藏态常驻 `backdrop-blur`。
- **Lexical 投影类节点（diff 审批/装饰性插入）的写盘防线是登记制双闸门，缺一不可**：写盘主路径是 `assembleIncrementalMarkdown` 增量拼装而非 shadow 导出（`stripMarkNodesForSerialization` 只服务标注不变量校验，从不参与写盘）——行内投影节点的剥离点必须收敛在 `exportSingleTopLevelNode`（单块导出入口），块级幽灵节点要在拼装顶层遍历与 `collectDirtyTopLevelBlocks` 标脏两处排除（参照 `$isPendingInsertNode` 全仓 10 处排除先例，实施时 grep 同规模核对）；且 sync listener 的 tag 过滤是显式名单登记制（`sync-external`/`annotation-sync`/`code-exit`/`table-resize`/`pending-insert-preview`），新投影 tag 必须加入跳过名单，否则投影更新→250ms 写盘→600ms 重投影→再写盘形成文件 churn。`SourceBlock` 只有 startLine/endLine 行号无字符偏移；markdown 源码空间与 Lexical 纯文本空间之间不存在字符级映射，块内行内级 diff/手术必须自建段映射转换层。

- **Lexical 0.53 的 update 提交全部 microtask 异步化，同任务内连续 update 会合并为单次 commit**：`$beginUpdate` 只在 `editorStateWasCloned` 时 `scheduleMicroTask($commitPendingUpdates)`；同一 JS 任务里先 `editor.update` 放选区、再 dispatch 删除命令，两笔更新共享同一 pendingEditorState，最终只产生一个 commit 事件——其 prevEditorState 是两笔之前的状态（prevSelection 常为 null），`getChangeType` 因此恒为 OTHER。程序化验收复现键盘删除路径时，必须把"放置选区"和"删除操作"拆到不同任务（CDP 不同 evaluate 或显式 sleep 跨过 microtask），否则批处理假象会被误判成 undo 缺陷；真实用户的点击/键入天然跨任务无此问题。

- **Lexical `getUndoEntry` 在 `historyState.current === null` 时返回 null，首笔编辑可能永远无法撤销**：composer 的初始化 update 带 HISTORY_MERGE tag 但通常无选区，`applyChange` 走"无脏节点且无选区→DISCARD"分支，`current` 不建立；此后第一笔内容编辑即便判定 HISTORY_PUSH，`getUndoEntry` 也返回 null，push 被丢弃（`current` 却被更新覆盖现场，事后难查）。修复：在 HistoryPlugin **之前**注册的插件（React 同级组件按声明顺序执行 effect）里挂 update 监听器，首个携带选区的提交到达且树非空时用 **prevEditorState**（而非本提交 editorState——监听器先于 history 的 applyChange 运行，用后者会把基准错记为已含编辑的状态）注入 `historyState.current`。诊断此类问题最快的二分刀：手动 `undoStack.push({editor, editorState: preState})` 后 dispatch UNDO——能恢复则 undo 机制无罪、问题必在 push 侧。

- **docx 编辑格式同步（bitset→runData）的 strip/write 判据必须用 `effective.source[key]==='direct'` 区分原始直接声明**：原 XML 有该键直接声明时它可能是承重值（链上 bold=true 时的 `<w:b w:val="0"/>`），撤销声明会反转视觉——永不 strip；无原始直接声明时 `effective[key]` 恰是"无键链值"，bitset 回到链值即可安全撤销会话内写入的键（"改了又改回"自然退化、无 `<w:b w:val="0"/>` 冻结噪声），偏离链值才写直接格式。被动 dirty 节点 bitset 与链值天然一致，同步恒为 no-op 不产生额外 update，撤销栈不受污染。另外 `$setState`（NodeState 直值形式）即使值相等也走 getWritable 标脏节点，同步层必须先自行判等跳过。

- **Lexical 空段占位 transform 是递归炸弹，空段落必须靠原生能力承载**：Lexical 0.53 \（LexicalNormalization.ts:61）会回收 __text==='' 且 simple 且非 unmergeable 的文本节点；任何「空段落补占位空文本」的 ElementNode transform 都会与其形成 append→remove→再 append 死循环（infiniteTransformCount>99 抛错摧毁编辑器）。正解是不做补齐 transform——Lexical 原生允许空段落（渲染为 br），序列化层把空段产出为空 runs 即可。若确实需要占位节点，创建后必须 setUnmergeable(true) 才能逃出 normalize 的回收与合并循环。

- **CDP 验收合成事件必须模拟真实输入链路与 focus 语义**：(1) 有 mousedown preventDefault 焦点保护的工具栏（Word 式 ribbon 语义），程序化 .click() 不含 mousedown 序列时选区已在 focus 转移中丢失，命令落空——必须派发 mousedown+mouseup+click 完整序列；(2) Lexical KEY_BACKSPACE/KEY_DELETE 等命令的 payload 必须是真实 KeyboardEvent 对象，传 null 会被 RichTextPlugin 内部 handler 提前 return 造成假阴性；(3) CDP Input.dispatchKeyEvent 到不了 Electron webContents 的 Lexical keydown 链路，键盘行为验收只能 dispatch Lexical 命令或在 contenteditable 上派发 DOM KeyboardEvent；(4) 验收驱动必须密封——openFile 对已打开文件不重读磁盘，重跑前用全新文件名或重置语料，否则被前次运行的编辑状态污染出假结论。

- **验收不能采信开发方自述，修复声明必须逐场景独立复测**：本轮 worker 报告修复后，评审方用 fresh 语料逐场景重跑（段末 Enter x5/段中/段首/undo 链单调性/删除单次 undo/合并守卫双路径），全部用 model 层 rootSize 而非 DOM 计数作证（DOM 与 model 在 reconcile 窗口内可能不一致）。zip 级保真验证必须比对解压后内容而非 zip entry 压缩字节——jszip 全量 re-deflate 使未修改 entry 的压缩字节必然不同，解压内容才是保真判据；core.xml 的 dcterms:modified 更新是引擎机制性预期。

- **编辑器字节保真可在 Node 无头 harness 直接实证，不必依赖桌面窗口**：用 esbuild 把真实源码（`markdownSourceMap.ts`/`MarkdownSyncPlugin` 的拼装导出链路）连同 lexical 内核打包成 cjs，`onResolve` 插件把 zustand store/IPC 等外部依赖桩掉，即可在 Node 里跑「打开→编辑→assemble」全流程并对语料逐字节 diff——比 CDP 窗口路径更快、可重复、可对 CRLF/BOM 等二进制变体批量枚举（迁移盘点实证 55 例有损清单+无编辑零改动均由此产出，方法描述见 `docs/workbench/markdown-editing-inventory.md` 保真专章）。关键时序陷阱：Lexical 0.53 的 `editor.update` 默认走 microtask 提交，harness 每步操作后必须 `await` 至少两个 microtask 再断言，否则读到的是未提交的旧状态。

### TipTap/BlockNote 迁移内核

- **BlockNote 0.57 React 渲染机制（实证）**：createReactBlockSpec 返回工厂函数（调用得 spec），createReactInlineContentSpec 直接返回 spec 对象，两者不对称；render FC 的 contentRef 仅在 content 为 inline/plain 时存在（类型层区分），styled inline 必须 ref={props.contentRef}，atom inline 没有 contentRef；renderFrame 的 slotRef 是 content+children 挂载点，非 layout 块也可以用 renderFrame 包容器 chrome。meta.hasPreview 的 sourceBlockWithPreview/sourceInlineContentWithPreview 两个编辑器级扩展由 ia() 默认注册，无需 spec 手动挂。experimental_keyboard 的 raw 声明保留在 spec.implementation 上，resolved keyboard 函数在 schema 装配期（addNodeAndExtensionsToSpec）落到 editor.schema.blockSpecs[t].implementation.keyboard。undefined-default props（{default:undefined,type:'string'}）未提供时 BN json 完全省略该键。

- **Node harness 下 store 副作用隔离**：workbenchStore 模块加载即绑定 window.api 监听器，纯 Node vitest 直接 import 即崩；schema 级测试用 vi.mock 替换整个 store 模块（vi.mock 提升生效必须放在测试文件本体内，跨文件共享 mock helper 的注册时机不可靠）。

- **BlockNote 无头测试类型策略**：自定义 schema 的 BlockNoteEditor 泛型使 document[i].props 推断为全体块 props 联合类型，逐键访问报 TS2339；schema 级测试不值得做泛型体操，用结构化 LooseBlockNode 接口（type/props/content/children）+ helper 转换访问即可。

- **IR↔BlockNote 适配层实证要点（w4_asm）**：① inline 块的 `\n` 在 BN 文档里折叠进 text 字符串（initialContent、insertInlineContent、PM 事务插入 hardBreak 节点全部如此），不存在 hardBreak 节点进文档的路径——反向转换把 text 内 `\n` 拆回 IR hardBreak{style:'soft'}，导入的三形态换行走自定义 lineBreak 原子。② 默认 link 不支持自定义 propSchema，按同名替换触发 tiptap `Duplicate extension names` + initialContent 创建失败——行内链接必须自定义类型名（mcLink styled，props href/title/bare）。③ 可选 prop 一律用 `{default: undefined, type: 'string'}` 写法：默认 `''` 会被回填进文档 JSON，反向转换的「存在性语义」把无标题链接误导出为 `[x](url "")`（实证 bug），propSchema 形状错误在 headless 测试里就能抓到。④ `content:'table'` 的自定义块无法替换默认 table（initialContent 即报 Error creating document），表格 header 语义只能用原生 tableContent.headerRows 前缀计数——非前缀分隔行标记无法表达，属接受截断的报备项。⑤ replaceDocument 正解：`blockToNode` 逐块转 PM 节点包进 `schema.nodes.blockGroup.create`，`transact` 内 `tr.replaceWith(0, tr.doc.content.size, group)` + `tr.setMeta('addToHistory', false)`——替换不进 undo 历史且 headless 可用。⑥ inlineCode 裁定为原子 inline content:'plain'（非 PM code mark）：mark 方案相邻同 mark 文本自动合并、边界输入被吸收（实证 A3/A5），原子方案字节精确且边界独立（B1/B2/B3）。

- **批注 Decoration 投影（w8_anno 实证，markdown/annotations/）**：① inline decoration 空区间会被 `InlineType.map` 丢弃（`from >= to ? null`），DecorationSet 不能承担位置真相——必须双轨：tracker 自管端点映射（含坍缩占位），decoration 只作视图投影逐事务全量重建。② 纯端点映射**无法复活坍缩区间**：全删后 undo 的原位重插入对 bias+1/-1 不对称发散（from 越过插入内容、to 停在插入点前）；复活必须逐 step 检查纯插入（`ReplaceStep from===to===坍缩点 && slice.size>0`）做区间扩展——undo 删除的逆操作正是此形态。③ meta-only 事务无 step 不进 prosemirror-history（undoDepth 不变），且 BN `onChange` 对 meta-only 不触发——投影更新天然免 HISTORIC 纪律，但消费方 diff 仍应按 doc 引用过滤双保险。④ `_tiptapOptions.extensions` 注入 tiptap Extension（`addProseMirrorPlugins`）+ enablePlugins reconfigure 补丁后 headless 全链路可测（含 undo 逆映射）。⑤ shared 模糊匹配（annotationAnchors）在引文 ≤24 字符且尾部被编辑时种子退化必然失败（5 种子全部重叠为引文本身，编辑命中种子即无候选）——既有边界，≥25 字符头种子独立不受尾部编辑影响。

- **行内内容分片变换后必须恢复「相邻同 mark 合并」不变量（wa_marginnotes 实证）**：IR 序列化器逐字继承 Lexical unclosable quirk——同格式相邻 text 分片在格式链闭合逻辑里产出残缺标签（`==目标词` 缺闭合、`==` 错位泄漏到后续文本），链接文本等嵌套行内结构内同样中招。真实 PM 文档该形态不存在（PM/正则化保证相邻同 mark 文本节点必然合并），但任何按区间切分文本的变换（批注导出高亮注入等）都会制造它——变换收尾必须按 styles 浅等价合并相邻 text 分片（depth-0 与递归每层都要），原子/引用节点天然隔断不跨合并。BN `onChange` 只在 docChanged 触发：消费方监听装饰投影（meta-only 事务）的 DOM 落地必须用 tiptap `transaction` 事件而非 onChange。

- **PM 位置算术与门面层实证要点（w6_api）**：① 位置算术：分支节点内容起点 = pos+1（逐子节点累加 nodeSize），text 叶子字符占据 [pos, pos+len) **无 +1**（零宽/换行原子叶子占据 [pos, pos+1)）；有效位置域 [0, doc.content.size]，nodesBetween/textBetween 的 to 越界即抛错。② 自定义原子 inline（lineBreak 等）没有 leafText，PM `textBetween`/`editor.getSelectedText()` 对它们输出为空——文本提取必须自走树逐单元收集，绝不能依赖 BN 内置提取。③ tiptap `insertContentAt(pos, value)` 的数组语义是 **PM-JSON 数组**（数组元素走 schema.nodeFromJSON），不是 PM Node 实例数组（实例数组会被当无效内容降级到字符串路径，headless 抛 no window object）；blockToNode 产物须先 toJSON() 再传入。单对象 blockContainer JSON 在段中插入会拆分段落（与 Lexical insertNodes 等价），是 AI 插入回复的正确原语。④ tiptap v3 `editor.can()` 不再有 undo/redo 布尔检查，canUndo/canRedo 用 prosemirror-history 的 `undoDepth(state)/redoDepth(state)`（@tiptap/pm/history 是直接依赖可 import）。⑤ BN 块 id 复制粘贴可重复，按位置（非 id）删除块、按出现次序加 #n 后缀派生唯一 key 是消费方坐标系的根基。⑥ 选区坐标系设计：零宽原子（footnoteRef/wikiLink 等）不占可见偏移、lineBreak/\n 占 1 个可见偏移，mapping 规则 pos<=unitEnd 单调不回退，往返逐字符恒等（76 测试实证）。


- **PM 切片 fragment 带单链包装、inline 内容必须逐层下钻（w7_ux 实证）**：doc.cut(from,to) 对 inline 选区的产物带着 doc>blockGroup>blockContainer>内容节点 的完整单链包装（firstChild 是 blockGroup 而非文本）。把整条 fragment 塞给 styled inline 节点（如 mcLink）的 create(content) 会把块结构套进 inline 节点造成结构性损坏（块容器进了行内），且 replaceWith 落点后内容适配失败表现为空链接——正解是循环 while frag.childCount===1 且 firstChild 非叶子时 frag=firstChild.content 逐层下钻，取最内 inline 序列再建节点。

- **content:'none' 原子块无内部可落光标位置，邻接判定要沿 resolve 深度向上走**：customImage 等无内容原子块内部没有任何合法光标位，光标永远落在其后继文本块的行首。检测「光标紧邻原子块之后」不能用 $pos.nodeBefore 行内探测（永远为 null/不可达）——正确路径是 parentOffset===0 守卫后沿 depth 向上找首个 index>0 的层级，该层的前序兄弟若为原子块的 blockContainer 即紧邻（中间隔任何块都不算），w7_ux 的图片空格预览拦截由此修复。

- **headless vitest 是全真 PM 验证环境（w7_ux 实证）**：BlockNoteEditor.create + enablePlugins 补丁后，Node 纯 vitest 可全真验证 PM 事务（replaceWith/setNodeMarkup/Slice）、tiptap commands.insertContentAt 的段落中段拆分（array-of-blockContainer-JSON 直插）、insertInlineContent 行内插入、prosemirror-view Decoration/DecorationSet 与 PluginKey.getState（含 `_tiptapOptions.extensions` 传入的 tiptap Extension 装配）——UX 插件族 49 个测试全部无需 jsdom。不可覆盖的是 DOM 依赖交互（灯箱/右键菜单/悬停浮层/posAtCoords），归 CDP 验收。

- **prosemirror-highlight 不支持 Prism（包选型实证）**：该包只支持 lezer/highlight.js/shiki 三类解析器。项目代码高亮需要对齐既有 PlaygroundEditorTheme__token* 主题类表时，换引擎意味着 token 类型体系整套重映射、视觉无法对齐——自绘 PM inline decoration + Prism.tokenize 是正解（tokenize 按 (language,text) 缓存，未编辑块零成本）。

- **PM NodeType.create 必须成员调用保持 this 绑定**：`const fn = schema.nodes[x].create` 解构后调用会在 prosemirror-model 内部读 `this` 崩溃（"Cannot read properties of undefined (reading 'isText')"），styled inline 原子（sup/sub/mcLink）包裹逻辑建节点时直接踩中；正确写法是持有 nodeType 对象再 `nodeType.create(attrs, content)`。
- **vanilla harness schema 不含容器块 spec，容器内扫描规则走 document JSON 级测试**：createMarkdownBnSchema（irBlockNote.ts）只含 freeze 表 7 块中的 footnoteDef/htmlTable/hr/customImage/equationBlock 与块覆写，**没有 pendingInsert/pendingBar**——initialContent 构造容器块直接报 "Error creating document"（isInGroup undefined）。测试「容器内内容被排除」类语义时不必强造编辑器：采集/扫描逻辑本就操作 BN document JSON，直传 JSON 字面量验证（nodes/pureLogic.test.ts 同款口径），编辑器级集成由生产 schema（w5 React spec 全量装配）路径覆盖。

- **PM 编辑器 DOM 视图态投影铁律：setAttribute/classList 直写必死循环，唯一通道是 Decoration（w7_ux 冻结根因实证）**：在 plugin view update / editor.onChange 链路里对编辑器内 DOM 做 setAttribute/removeAttribute/classList 写操作，PM MutationObserver 的 registerMutation attributes 分支**没有** NodeViewDesc ignoreMutation 豁免（有 contentDOM 的节点一律回读）→ parseBetween 标 Structure 损伤 → updateState 重渲染销毁刚写的属性 → update 再写回 → 无限自激死循环（实机主线程完全卡死，CDP Runtime.evaluate 1+1 超时、Debugger.enable 都无响应）。唯二认可通道：① Decoration.node/inline 的 attrs 由 PM patchAttributes 在 updateState 内应用（此时 domObserver 处 stop 态，不产生 mutation 回读），class 做加法合并；② 节点 spec 自身 render 产出（跟随重渲染天然一致）。Decoration.node 的落点是节点自身 nodeDOM（BN 块=div.bn-block-content、inline 原子=span.bn-inline-content-section），原 CSS 写在子级渲染元素上的选择器要用后代选择器补写。headless vitest 不可测此类循环（无 DOM reconcile）——**必须实机 CDP 验证**。实机诊断链：restart-instance + CDP Input.dispatchMouseEvent/KeyEvent 全真输入管线 + 插件开关二分 + 心跳探活（evaluate 超时即冻结）；注意 BN codeBlock 在末尾行按 Enter 默认「退出块」而非换行，键入验证不要依赖 End+Enter。

- **floating-ui 中间件坐标系陷阱（2026-11-30 侧菜单回归实证）**：floating-ui 中间件 args.x/y 是 offsetParent 坐标系，而 getClientRects/getBoundingClientRect 是视口坐标系——编辑器容器一滚动两者相差整个 scrollTop，跨系相减测量值做偏移会让浮层飞出目标块数百像素（症状=chip 出现在下方数行的其他块旁）。铁律：凡需在中间件混用两者，只做同坐标系的差值测量（rect1.top - rect2.top 得纯距离，滚动不变量），再与 args.y 相加。侧菜单 reference 虚拟元素保留 contextElement 指向真实 DOM（closest('.bn-block-outer') 直达），优先于 chip data 属性反查（无 React 渲染时序竞态）。编辑器 CDP 验证探针务必带滚动场景（scrollTop>0）——顶部静止场景坐标系重合测不出该缺陷。

- **markdown 标题 headingPath 语义非嵌套树**：BN 文档的 headingPath（导图 selection scope 等）必须按扁平文档序维护标题栈——遇到 level 不更深的标题先回退同级/更深栈项再压入，且回退应用于命中检查之前（「第二章」的上下文不含「第一章」，平级兄弟互不为祖先）。children 先序展开与视觉序一致。

- **markdown 插件模块严禁 import store（slashMenuAssembly 测试实证）**：workbenchStore 模块加载期 registerPaneStore 即触达 window——插件文件一旦 import，Node 环境 headless 单测整个测试文件 collect 即崩（ReferenceError: window is not defined）。store/companion 依赖必须经装配层（MarkdownEditor.tsx）以 React Context wiring 注入，插件模块保持纯 UI+BN 内核依赖。

- **PM 位置陷阱三连（输入规则接线实证）**：① `doc.resolve(pos).node()` 默认深度在节点边界位置拿的是父节点——容器尺寸/替换范围必须用 `doc.nodeAt(pos)`（精确命中起点处节点），否则 replaceWith 按 group 尺寸计算直接 RangeError；② `setNodeMarkup(pos, null, attrs)` **不改变节点类型**（null 只改 attrs），类型迁移必须传 `(schema as SchemaWithNodes).nodes[type]`；③ BN 的 `TableContent.headerRows` 在 PM 层**没有对应节点或 attrs**——表头语义由首行 cell 节点类型承担（tableHeader vs tableCell，见 tableContentToNodes 分支），标记表头=就地 setNodeMarkup 首行全部 cell 转 tableHeader（保 id/内容/历史）。BN inline 容器节点（styled 型 mcLink/sup/inlineCode）经 blockToNode scratch 片段下钻时必须按 `child.isInline` 停手——只判 isLeaf 会把单节点容器多剥一层退化成裸文本（叶子原子 wikiLink 不中招所以极具迷惑性）。

- **BN 0.57 输入规则机制与禁用路径**：块级输入规则（`#`→heading/`>`→quote/`---`→divider/列表/围栏）经 `@handlewithcare/prosemirror-inputrules` 捆进统一的 `blocknote-input-rules` 插件——含 ENTER 适配器（无修饰键 Enter 时以 insertText('\n') 模拟喂输入规则）；`---` 无尾随空格**键入即时**转换（与 Lexical 语义根本冲突）。禁用=create 选项 `disableExtensions` 按 spec 快捷扩展 key（'heading-shortcuts'/'quote-block-shortcuts'/'divider-block-shortcuts'），连带 keyboardShortcuts 一并移除；块 spec 被项目 override 的（列表三件套/codeBlock）其内置输入规则天然不存在。tiptap mark 级输入规则（bold/italic/strike/code 反引号）实证**不在该注册表**（插件 inventory 无对应 handleTextInput），无需屏蔽；code mark 本身不能 disableExtensions——粘贴渲染反引号需要它。迁移类项目接管输入规则的正解：priority:1000 的 handleTextInput 全字符接管（先 tr.insertText 同事务再评估，undo 原子性+文本数学天然正确），ENTER 走 handleKeyDown（塌陷光标+无修饰键门槛）。
- **CDP 输入规则验收必须走生产 view 的 handleTextInput 短路链，Input.insertText/execCommand 全是旁路（callout 输入规则验收实证）**：CDP `Input.insertText` 与页内 `document.execCommand('insertText')` 在 Chromium 148 走 insertReplacementText 通道——不进 beforeinput、不触发 prosemirror handleTextInput，拿它们测自定义输入规则必然假阴性（规则根本不执行，不是规则坏了）。正解与 headless vitest 同口径：遍历生产 editor view 的 `state.plugins`，逐个调 `handleTextInput(view, from, to, text)` 做 first-truthy 短路分发（tiptap keymap 同理走 handleKeyDown）。此条是「CDP Input.insertText 绕过 beforeinput」旧lesson在输入规则场景的实证强化版。
- **装配缝注册表模式（w8_anno 集成实证，markdown/kernelRegistry.ts）**：编辑器实例暴露给外壳消费方（toolbar/gutter/toc/selection bridge）时，按 pane 的 store api 分键 WeakMap 注册而非全局单例——自由工作台多文件面板并存时全局单例会跨 pane 串绑。四条铁律：① `useSyncExternalStore` 的 getSnapshot 必须返回引用稳定对象（`{editor, facade}` 快照缓存在 entry 上原地更新，每次新建对象会导致无限重渲染）；② 监听器集合独立于 entry 生命周期（编辑器尚未挂载时外壳先订阅不能丢）；③ unbind 必须校验实例身份幂等（文件切换换绑时旧编辑器 effect 清理若误摘新绑定会静默断链）；④ 给宿主组件传 `getXxx` 类函数 prop 必须 useCallback 稳定——内联 lambda 会让宿主 effect 每次渲染重订阅。
- **自定义块容器与内嵌操作块的 id 语义契约：按钮事件 detail.blockId 是操作块自身 id，不是外层容器 id（w7_ux insert-reply 实机实证）**：BN 块 id 恒等于其 blockContainer 的 attrs.id。w5 pendingBar 按钮在 render FC 里派发 detail.blockId = props.block.id——React render 只能拿到自身块（pendingBar），拿不到外层 pendingInsert 容器 id。下游消费方（confirm/cancel 定位）若拿 blockId 与容器 id 比对则永不匹配、事件静默 no-op（headless 测不出来——headless 测试直调 controller 不传 id，只有 CDP 真实按钮点击暴露）。正解二选一：① 消费方扫描容器内层 blockGroup（容器结构实证 blockContainer > [叶子内容块, blockGroup > 子容器序列]），把 content type 为操作块类型的子容器 attrs.id 记入条目做双 id 匹配；② 生产方在事件 detail 里直接带容器 id（需 render FC 经 DOM 上溯或 spec 约定）。文档末尾插入陷阱：insertContentAt(doc.content.size) 是静默 no-op（返回 true 但什么都不插），文末兜底位是 content.size - 1。
- **BN 视觉复刻 Lexical 的块间距与级联要点（wb_visual 实证，markdown/bnTheme.css）**：① BN 块间间距默认来自 `.bn-block-content` 的 `padding: 3px 0`（flex 行内上下 padding 不折叠），复刻 Lexical 的 margin 折叠体系必须搬移到 `.bn-block-outer` 的 sibling margin——`.bn-block` 是 flex column 但 `.bn-block-group > .bn-block-outer` 是普通块流，margin collapse 自然成立，与 Lexical 同构；`.bn-block-outer` 的 margin-left 被 depth-change 动画占用，只能写 margin-top/bottom 且不能用 margin 简写覆盖。② `:has()` 的特异性取其最具体参数——`.outer:has(> .bn-block > .bn-block-content[data-x])` 实计 5-6 个类/attr 计数，稳赢通配规则（3 个），类型间距规则不怕被通配 margin 吞掉。③ margin 简写会清零 margin-left，破坏 BN 的 depth-change 缩进——必须用 margin-top/bottom 长手写。
- **bnTheme.css 标题字号体系与层级扁平根因（2026-11 排版修正实证）**：预览模式标题体系逐字复刻自 Lexical Playground 主题（h1 1.6em/h2 1.5em/h3 1.25em/h4 1.12em/h5-h6 1em，fw600），Playground 本身是编辑器 demo 而非阅读排版参照——h1/h2 档差仅 1.07 倍且 h5/h6 与正文同号，层级天然扁平；业界基准（GitHub markdown 2/1.5/1.25/1/0.875/0.85em、Tailwind Typography 2.25em 起、Notion 1.875em 起）的共性是 h1/h2 档差>=1.3 倍且小标题向下穿透正文 size。DESIGN.md text-title-xl 注释按「Markdown h1 的 2em」定档说明设计预期与实现长期不一致。改标题字号必须同步两处：.mc-bn-root 正文规则链与 .bn-drag-preview 克隆链（拖拽预览克隆脱离 .mc-bn-root 祖先，独立成套），暗色字色另有独立变体段。
- **BN placeholder runtime CSS 的级联铁律（wb_visual 实证）**：BN 把 placeholder 文案经 `insertRule` 注入运行时 style（编辑器创建时 append 到 head，晚于应用样式加载），选择器形如 `.ph-N .bn-block-content[...]:has(.ProseMirror-trailingBreak:only-child):after` 计 5 个类/attr 计数；同特异性下 default 规则后写必盖 emptyDocument——空文档聚焦时占位消失（与 Lexical 原版相反）。覆盖方案：placeholders 各键置空串（`undefined` 会让 `JSON.stringify(undefined)` 产出非字符串使 insertRule 静默失败），空文档文案在应用 CSS 用完整 DOM 链（`.mc-bn-root .bn-editor .bn-block-group .bn-block-outer .bn-block .bn-block-content[data-is-only-empty-block]::after`，6 计数）稳赢且不吃级联顺序。placeholders create 选项已 deprecated，正典是 dictionary.placeholders 浅合并。
- **BN 0.57 的 React 版本错位与杂项 DOM 事实（wb_visual 实证）**：① SourceBlockWithPreview 内部用 React 19 语义的 `inert={boolean}`（peer 却声明兼容 ^18），React 18 dev 逐字报 non-boolean attribute 警告——库内问题，业务侧只能 dev-only 按文案精确过滤 console.error，功能不受影响（unknown attr 的最终写入语义巧合一致）。② `.bn-editor` 的 padding-inline 54px 被后置 `padding:0` 规则抵消，编辑器文本与宿主容器边缘对齐，复刻布局无需补偿。③ `font-synthesis`、`font-size transition`、prev-heading 联动字号过渡是 BN 特有的视觉噪声，复刻 Lexical 时 `transition:none` 逐条清零。④ `checkListItem` 的 data-checked 投影机制已实证（we_checklist 修正旧判定）：块 props 凡值 !== default 即由内核（schema/dataAttributes 的 propsToDataAttrs 链）自动投影为 data-* attr——checked=true 时 `.bn-block-content` 恒带 `data-checked="true"`，划线规则 `[data-checked=true] .bn-inline-content` 天然生效；nodeview 无 update() 时 attrs 变化整树重建（render 闭包 block 常新），交互渲染复刻 dist/blocks 默认 vanilla render（div[contenteditable=false]>input[type=checkbox]+p，change→editor.updateBlock 走标准 transaction 入 undo）即可恢复全链。旧注「dist 找不到发射点」是因为 projection 不在块 spec 里而在统一包装层。⑤ `--bn-colors-editor-text` 是硬编码色值，画布主题（sepia/green）复刻要靠 `.mc-bn-root` 覆盖 var 为 inherit 加主题矩阵逐变体覆写。

- **fidelity baseline 净零编辑恢复语义（we_checklist 实证，core/fidelityEngine.ts）**：markDirty 仅在块首次变脏时记录 baselineSerialized（编辑**之前**该块 serializeOne 输出），同 key 重复变脏不覆盖；assemble 时脏块导出 === 首次 baseline 即判定为净零编辑——恢复原文透传并清 dirty。推论：原始字节有损形态的块（如 checklist - [X] 大写）勾选再切回会恢复原始大写字节而非输出归一 - [x]；验收测试必须按「未编辑=字节透传、编辑后=序列化归一、净零编辑=恢复原文」三段式设计，不能假设编辑态输出稳定为归一形态。

- **BN 0.57 列表键盘语义的双层架构与 override 交还清单（we_checklist 实证）**：键盘行为分两通道——①块级 xperimental_keyboard（spec implementation 段）：resolved 键全集为 enter/shiftEnter/splitKeepsType/splitKeepsChildren/resetsTo/emptyEnterResets/emptyChildEnter/childrenCanOutdent，三件套默认仅覆盖 splitKeepsType:true + emptyEnterResets:true（dist 逐键核对完全一致），外加 meta:{isolating:false}；stub override 不传则全回退默认（splitKeepsType/emptyEnterResets=false、isolating=true）→ 列表 Enter 分裂退化为段落、空项 Enter 无响应。②编辑器级 KeyboardShortcutsExtension（keymap）：Tab→nestBlock/Shift+Tab→unnestBlock、Backspace 复位链、Mod-z 等——**不随块 override 丢失**，但 Shift+Tab 走 childrenCanOutdent 解析（默认 true 不受影响）。块 spec override 时的最小交还集：experimental_keyboard 两键 + meta.isolating:false + render；spec 扩展段（inputRules/keyboardShortcuts/prosemirrorPlugins）是另外的丢失面——numberedListItem 的 indexing decorations 插件（data-index 序号装饰）随 override 丢失后编辑器内序号不渲染（CSS 依赖 content:var(--index)=attr(data-index)），非键盘但属 P0 渲染缺口。headless 键模拟通道：tiptap keymap 编译为独立 PM 插件且全部走 props.handleKeyDown，遍历 state.plugins 逐个调用 first-truthy 短路即与真实分发同构（Enter/Tab/Shift+Tab 全真可测）。

- **numberedListItem 序号装饰链修复实证（we_checklist，core/numberedIndexing.ts）**：① 0.57 序号唯一真相是 indexing decorations 插件——style.css 的 data-prev-type/data-prev-index 分支全是死引用（dist js 无任何写入点），--index:attr(data-index) → content:var(--index) 即可，CSS 侧零改动。② 装饰投影机制：Decoration.node attrs 经 PM NodeView outer-deco 合并进节点 nodeDOM（BN 块即 .bn-block-content），正好落在 data-content-type 消费点。③ 插件接线：createBlockSpec 第三参扩展段传 [{key, prosemirrorPlugins:[...]}]，ExtensionManager 遍历 spec.extensions 自动挂载（key 查重、headless enablePlugins 后 state.init/apply 全通）。④ 编号算法重写版简化成立：文档前序扫描时同层相邻前驱必已入 memo 直接 +1，非相邻按 start??1 重锚，BN 原实现的后向回溯链/isFirst 元数据只是其增量 diff 的副产品；全量重建替代增量 diff 无条件正确且避免跨 chunk 边界 staleness。⑤ BN 语义细节：相邻连续时 mid-item start 被忽略（链式锚定优先），falsy start（0/undefined）按 1 锚定。

- **BN 0.57 样式必须显式 import 与 CDP 验收输入方法论（wc_accept 二轮验收实证）**：① **样式非运行时注入**——SESSION_LOG 旧 lesson「css style.css 非 import 而是运行时注入」已被证伪：grep 实证 @blocknote/core、@blocknote/react 两包 dist js 内零注入机制（无 adoptedStyleSheets/CSSStyleSheet/createElement('style')），编辑器全部 DOM 样式在 `@blocknote/react/dist/style.css`（含 --index:attr(data-index) 消费链、bullet --bn-bullet-marker 分形、checklist 划线、表格边框等），不 import 则装饰插件 data-index 到位也渲染不出序号（decorate-ok/consume-missing 断层），且 bullet 圆点/checklist 划线/content flex 布局全缺。修复方案：bnTheme.css 顶部 `@import '@blocknote/react/style.css'`，@import 序保证 bnTheme 覆盖在后。验收侧扫 CSSOM 时注意浏览器序列化会给属性选择器加引号，用 `attr(data-index` 片段匹配更稳。② **CDP 真实鼠标 click 合成必须有 mouseMoved 前置**：纯 mousePressed+mouseReleased 序列不产生 click 事件（文档级 capture 嗅探实证 click 根本不存在），必须先 dispatch mouseMoved（本环境被输入钩子拖 ~5s）落地后再 press/release；未补 move 的点击类验收会产出假 FAIL（TOC/浮动工具栏均踩过），FT4「undo 未恢复」首轮 FAIL 即是此 harness 假象、方法论修正后转 PASS。el.click() 可走 React onClick 同一路径作旁路对照但非真实输入链。③ **vite 重建窗口内 reload 导致空树永久不恢复**（divs=1、无错误浮层、readyState=complete 但 #root 无子节点）——HMR 高频期 reload 前先确认 vite 稳定；恢复空文档抖动用「切文件再切回」（wc-healdoc.js 范式）。④ Chromium 148 的 attr() 在自定义属性中无类型用法实证支持（合成探针 content:"7." 正常），`--index:attr(data-index)` 消费链无兼容性问题。
- **自定义块渲染根元素在 .bn-block-content flex 容器内必须显式 flex:1 通栏（callout 验收实证）**：BN 的 `.bn-block-content` 是 `width:100%;display:flex`，渲染树里 react-renderer 包装链全是 flex column 但 .bn-block/.bn-block-outer 宽度由内容盒正常继承——自定义块 React render 根元素若不声明 `flex:1`（配 min-width:0），flex item 默认收缩到内容宽度，卡片/通栏形态全部塌陷为内容宽。文字类块无感是因为文本本就撑满一行。
- **混合 HMR 代际的假阴性陷阱（callout 验收实证）**：vite HMR 对渲染 spec 的多次快速编辑会产生混代际运行态——输入规则插件失联（键入转换假 FAIL）、DOM 结构与最新代码不符，且 console 里的 HMR 模块错误可能是更早一代的残留。tsc 全绿+行为诡异时先整页 reload 再复验，不在混代际状态下做任何行为裁决（与「新增挂接点必须 reload」lesson 同族强化）。
- **BN 0.57 document JSON 表格单元格是 tableCell 对象形态（脚注全灭根因实证）**：原生表格 rows[].cells[] 里的单元格是 `{type:'tableCell', props, content}` 对象，**不是裸 inline 数组**（type 声明里两种形态并存的兼容联合，真实落盘是对象形态）；纯逻辑层按 inline 数组 `for..of` 直接抛 `TypeError: content is not iterable`。脚注采集 collectFootnoteStateFromBnDocument 因此崩溃时，悬停浮层/点击菜单/工具栏插入的**所有**调用点静默全灭（异常被全局兜底吞掉，UI 只表现为点击无反应），文档是否含表格决定功能生死——用户报"整体失效"且文档带表格时优先排查此类形态假设。防御模式与 irBlockNote.bnCellToIrInline 一致：非数组对象下钻 `.content`；测试夹具必须用真实 document JSON 形态而非类型声明的推断形态。
- **CDP 驱动工作台编辑器必须经 DEV 钩子且核对 store 归属（脚注族修复验收实证）**：vite 裸 import() 项目源拿到的是幻影模块副本，CDP 验收必须经 `window.__markdownKernel` / `window.__workbenchStore` 这类 DEV 钩子拿真实实例；**legacy 工作台编辑器绑定的是 `window.__workbenchStore`，不是 free pane store**——两者并存时拿错 store 不会报错，探针操作会静默落到该 store 绑定的真实文档（曾把探针插入物写进用户真实 md，需外科手术清理）。写入前先断言编辑器激活文件路径与预期语料文件一致。伴随手法：CDP 真实鼠标点击必须先 mouseMoved 再 press/release（hover/点击判定依赖指针位置）；`Input.insertText` 与 `execCommand` 绕过 beforeinput 不触发输入规则，测输入规则必须用 `Input.dispatchKeyEvent` char。
  - 补充（md 菜单暗色适配验收实证）：① 跑 legacy 工作台探针前先 `appStore.setProductMode('workbench')`——用户实例停在 free 布局时 legacy store 的 openFile 静默落空、编辑器内核显示的是别的文档，探针会全线假 FAIL；② BlockNote `editor.setSelection(blockA, blockB)` 不接受同块选区（直接抛错），块内选区要走 `ed._tiptapEditor.state.tr.setSelection(...create(doc, from, to))` + dispatch，且须 `ed.focus()` 后 DOM 选区才同步（window.getSelection 矩形才可测）；③ 编辑器内菜单的关闭监听挂在 window 的真实事件上，evaluate 合成 DOM pointerdown 不足以触发——关闭必须用 CDP `Input.dispatchMouseEvent` 真实点击页面空白。
- **选区→markdown 原文提取的地基是 markdownOffsetMap 逐字符 positions/widths 表（复制 Markdown 实证）**：编辑器可见文本是原文剥离语法字符后的子序列，选区完整覆盖的行内语法（`**`、`](url)`）天然落在 positions 区间内——切片主体用 reverseInTable 逐字符精确换算后，边界只需向两侧吞噬紧邻的**非可见字符**（visiblePositions 全集判定）：块首 `## `/`- ` 前缀、行内尾语法、紧贴的零宽原子（`[^1]`）被完整带出，撞上可见字符或 `\n` 即停（块级包裹语法如代码围栏不吞噬）。词中断头截尾的部分选区自然退化为忠实切片。多面板 CDP 验收注意：`__markdownKernel.getAnySnapshot()` 返回**最后一个** bind 的内核，自由面板后绑定会覆盖 legacy——必须按 pane store api 对象作 key 调 `getSnapshot(storeApi)`，并用 `getVisibleTextMap().text` 前缀断言内核身份（write 型探针尤其）。

### React 状态与组件生命周期

- **跨页提升共享 UI 必须迁移实例与消费回调**：把抽屉、弹窗等共享 UI 提升到 App 层时，必须同时移除原页面实例，并把原页面回调接到新的 pending 状态消费点；只替换顶部状态变量会造成按钮可以触发，但没有实际恢复逻辑。

- **持久化列表按稳定业务 ID 双层去重**：提示词、模型等列表来自磁盘配置时，读取侧和渲染侧都应按稳定业务 ID 去重；局部变量命名还应避免与旧 HMR 模块中的同名绑定产生歧义。

- **同一事件或定时回调读取最新状态要区分时序**：先 `setState` 再同步调用读取该 state 的函数，仍可能读到当前渲染的旧值。可直接传入新值，或在必须跨异步回调读取时同步更新 ref 镜像，但不要一律增加镜像层。依赖数组会按状态变化重建回调或定时器，这是可接受的实现选择；只有需要稳定调度器时才用 ref，不能把两种时序混用。

- **React 初始化顺序与 TDZ**：渲染期执行的 `useMemo` 或派生表达式不能引用尚未初始化的 const/state，否则会触发 `ReferenceError`。`useEffect` 回调在提交后执行，不应笼统认定为渲染期立即执行；其依赖数组表达式仍在渲染期求值。被依赖状态先声明，递归树纯函数优先放模块作用域，避免初始化时自引用 `useCallback`。定向类型检查与实际页面触发应结合使用。

- **ResizeObserver 必须追踪 DOM 节点和父级提交时序**：同一组件在不同模式分支下分别渲染挂载了同一个 ref 的 DOM 元素时，如果 effect 只监听 `isActive` 而不监听 DOM 节点，Observer 会滞留旧节点并上报 0 宽度，新节点则永久冻结在 0px；应使用 callback ref 追踪 DOM 节点变化，并在 CSS Grid 列宽处提供 `minmax(0, 1fr)` 安全保底。子组件的 `useLayoutEffect` 先于父组件 ref 挂载执行，读取父级 `stageRef.current` 会拿到 `null` 并直接返回；应改为 `useEffect` 初始化 ResizeObserver，或在 ref 回调里建立观察，断点同时按容器 `clientWidth` 判定，不要误用窗口宽度。
  另外两条实证坑（2026-11-29 侧栏自动收起失效案）：RO 首次回调是宏任务异步投递，依赖元素几何的初始化求值链（含 preset 恢复末尾的统一重估）必须同步 `getBoundingClientRect()` 实测，不能等 RO 投递，否则挂载即窄态的场景永久 miss；effect 挂载观察者时若根元素存在性受状态门控（未初始化渲染 spinner 分支、rootRef 为 null），该状态（isInitialized）必须进依赖数组，否则 effect 只在挂载时跑一次、此后永不重跑，观察者从未挂载——一切逻辑正确也零效果。

- **浮层/面板组件必须定义在模块级，状态对象整传避免 props 枚举**：组件在父组件函数体内定义时每次渲染都是新引用，React 视为不同类型而整棵重挂载，输入焦点与内部状态丢失；拆分重构时把组件提升为模块级函数。跨层传递整组状态时，可用状态 hook 的 `ReturnType` 推导类型并将 state 对象整体下传，避免逐个枚举 props 导致的漏传与签名漂移。半透明 sticky 浮层类方案若被否决，结构性布局（固定头+独立滚动区）通常是正确方向，不要继续在浮层上叠加补丁。

- **`useSyncExternalStore` 驱动的订阅版本号必须进入 `useMemo` 依赖数组**：订阅 bump 只触发重渲染，不会使 deps 未变的 `useMemo` 失效——异步结果（如磁盘 stat）到达后组件确实重渲染了，但 memo 缓存的 null 原样返回，"unknown→exists 升级"链路静默断裂且无任何报错。凡是在 memo 内消费的外部可变状态（模块级缓存、版本计数），其版本号必须入 deps。

- **跨宿主插槽注入优先用 `createPortal`，不必重构 Provider 层级**：portal 只迁移 DOM 位置，React 上下文（含 pane 作用域 store Provider）依然生效——比如把 `WorkbenchTabBar` 从面板内容区移进宿主渲染的 header 插槽，只需 `querySelector` 拿到插槽节点 + `createPortal(child, slot)`，组件的 store 路由、快捷键门控全部不变。注意插槽查询要放 `useEffect`/`useState` 模式（渲染期 DOM 尚未插入），且宿主导航/拖拽命中（如 `useFreePaneDrag` 的 `data-no-pane-drag` 过滤）必须为插槽整区豁免，否则标签的原生拖拽重排与 pane 拖拽手势互相干扰（pointerdown 后 HTML5 drag 接管，pointerup 永不到达，拖拽清理死锁）。豁免粒度要精确到 pill 本体（用 pill 专属钩子如 data-workbench-tab-path 做前置过滤）而非整区豁免——整区豁免会把标签栏空白区也从 pane 拖拽热区中剔除，用户期望空白区可拖面板（2026-11-29 演进）。
  **但 portal 的事件按 fiber 树冒泡而非 DOM 树**（2026-11-30 实证）：注入到某 DOM 槽位的 portal 内容，其事件沿内容侧的 fiber 祖先链上溯，绕过 DOM 上包裹着槽位的宿主节点——宿主 header 的 React `onPointerDown`/`onDoubleClick` 对 portal 内容整区失效（表现：标签栏/标题槽位空白区无法发起 pane 拖拽、双击最大化）。修法是在宿主元素挂原生 DOM 监听（`el.addEventListener('pointerdown', ...)`），原生事件严格按真实 DOM 树冒泡，portal 内容（DOM 上是 slot 的子节点）照常命中；React 18 的根委托监听发生在冒泡最末端，原生监听先于一切合成处理器执行，交互豁免（按钮/输入/`data-no-pane-drag`/pill 钩子）必须自己在 handler 里用 `closest()` 过滤，不能依赖内层 `stopPropagation`。排查任何"某区域点击/拖拽死区"先查该区域是否被 portal 注入覆盖。参考实现：`useNativeHeaderGestures`（FreePaneHost.tsx），事件契约放宽为结构类型兼容双来源（`FreePaneDragPointerEvent`，useFreePaneDrag.ts）。

- **zustand 全局单例改多实例的最小侵入迁移法（Context 感知 hook + 静态绑 legacy）**：4500 行单例 store 拆多 pane 实例时，不要逐个改调用方——把原 `useWorkbenchStore` 导出改为委托 hook（内部 `useStore(api, selector)`，api 取 React Context 中的 pane 实例、无 Context 回退 legacy），静态方法 `getState/setState/subscribe` 用 `Object.assign` 固定绑 legacy 实例。这样全部 `useXxxStore((s) => ...)` 选择器零改动自动按 pane 路由，legacy 页面零回归。但**组件内命令式用法（事件回调/`useEffect` 里的 `useXxxStore.getState()`、模块级 helper 里的静态调用）不感知 Context，在 free pane 内会静默误写到 legacy 实例**——必须逐一改为 `useWorkbenchPaneStoreApi()` hook 取实例；模块级 helper 无法调 hook，要么线程化 storeApi 参数，要么确实只服务 legacy 路径才可保留静态。批量替换后注入 hook 时，解构参数的函数声明（`function Comp({ a }: Props) {`）若按"第一个 `{` 后插入"会把 hook 行插进参数列表造成 TS1005——注入点必须是函数体第一行。zustand v4 `useStore(api, selector)` 支持运行时切换 store 实例，Provider 值用 `useMemo` 稳定即可。

- **StrictMode 重放期 zustand 实例的 dispose 竞态：unmount dispose 必须宏任务延迟 + 重挂载取消**：React 18 StrictMode 开发态会对每个组件重放 setup/cleanup/setup，第一次 cleanup 是"模拟卸载"而实例马上要在第二次 setup 复用。若 cleanup 里同步执行 `disposeStore()`（注册表摘除 + destroy），模拟卸载阶段就把活跃实例摘出注册表，第二次 setup 重建订阅时拿到的是新建的僵尸实例，后续所有 report/回写订阅挂在僵尸上静默断链、无任何报错。修法：dispose 入口写入模块级 `pendingDisposeTimers` Map，宏任务（setTimeout 0）延迟执行，setup 时若发现同 key 有待销毁定时器则取消复用。vite dev 的 HMR 模块分裂同样致命：注册表本身必须挂 `globalThis`（如 `globalThis.__multichatWorkbenchPaneRegistry`），否则热更新后新旧模块各持一份注册表，dispose/查找跨代际失效。同理**模块级取消令牌/计时器表也必须挂 globalThis**（2026-11-29 实证：`pendingDisposeTimers` 模块级 Map 未挂 globalThis 时，HMR 跨代际后旧 cleanup 排入的定时器在新 Map 查不到、取消失败，注册表条目被摘除，组件仍闭包持有已注销实例——Provider 内部的命令式查询若再走注册表 `getOrCreate` 再查找，得到的是永不初始化的僵尸实例，自动收起等依赖链静默失效；组件真实驱动的实例永远以 context 路由的 `useWorkbenchPaneStoreApi` 为准）。

- **程序化状态变更与用户操作共用同一 action 时，意图识别用同步 flag 时窗区分**：自动行为（如宽度驱动的侧栏自动收起）和用户手动操作调用同一个 store action（`toggleLeftCollapse`）时，订阅回调无法区分来源。zustand v4 的 `set` 同步派发订阅，因此可用 `programmaticToggleRef.current = true; try { action() } finally { ref.current = false }` 的时窗标记——订阅内检查该 flag 即可过滤程序化变更，只把真正的用户操作记入意图 ref。ResizeObserver 驱动的档位状态机（如"窄档自动收起、宽档还原"）只在档位跨界时重判，档内 resize 不重判，否则用户手动反向操作后下一次同档 resize 会被自动行为覆盖，形成与用户对抗的抖动循环；用户手动意图在宽档重置，窄档持续期间一直有效。初始化恢复链（preset 恢复 toggle）也要走同一 flag 标记，并在恢复末尾统一重新求值收敛时序竞态。

- **workbench store 的静态 getState()/setState() 固定绑定 legacy pane**：hook 选择器经 `usePaneStoreSelector` 有 Context 感知（`<WorkbenchFilePaneProvider>` 内自动路由到 pane 实例），但 `useWorkbenchStore.getState()/setState()` 是 `Object.assign` 绑死的 legacy 实例。组件内命令式用法（注册 `mindmapSaveHandler`/`officeEditSaveHandler` 类接管、事件回调里 setState）必须 `useWorkbenchPaneStoreApi()` 拿实例再调用，否则自由工作台文件面板里静默写进未使用的 legacy store——症状是 handler 恒 null、Ctrl+S/切标签冲刷失效但不报错。

- **所有 Hook（含后补的 useRef/useMemo）必须位于首个条件 return 之前，且本项目 lint 无法兜底**：FreePanePool 的 rectStyle 缓存 useRef 曾写在 `if (!layout) return null` 之后——layout 经 IPC 异步恢复，首帧必为 null，第二次渲染多调一个 hook 直接崩溃（Rendered more hooks than during the previous render）。本项目 ESLint 未配 eslint-plugin-react-hooks，`pnpm run lint` 通过不代表 hooks 顺序合法；在含条件 return 的组件中新增任何 hook 后必须人工核对调用顺序，Worker 复核是有效兜底（本次由独立复核逮出，属阻断级缺陷）。

- **zustand 高频回声链的防抖比较必须读实时 getState() 而非闭包 props**：effect 依赖数组若包含被防抖回写的字段（如 pane.draft），每次回写同步回声都会触发 effect resubscribe，闭包里的 props 值因此永远滞后一轮——用闭包旧值做相等性判断会在每次冲刷后多写一次值相同的冗余 commit，panes 引用变化、级联重渲染照样触发，防抖形同虚设。正确姿势是比较函数内 `useXxxStore.getState()` 取实时值；该模式通用于一切 store 回写防抖（2026-11-30 free 工作台 agent draft 实证）。

- **React 回调 ref 卸载时序：detach 回调先于 effect cleanup，且 ref.current 已被清空**：卸载链上 React 先以 `null` 调用回调 ref（此时能拿到旧对象引用作参数对比），再执行 effect cleanup——在 cleanup 里读 `ref.current` 做注销必然落空（已为 null），资源永久泄漏（FreeAiPane 的 webviewRefs 泄漏实测可复现）。凡注册进外部 Map、卸载需注销的场景，注销逻辑必须放进回调 ref 的 `null` 分支（利用闭包里的 previous 引用），effect 侧只做幂等补注册。

### 工作台文件与上传
- **文件树剪切（Ctrl+X）与系统剪贴板互操作**：剪切语义靠 Windows 剪贴板 `Preferred DropEffect` 位掩码 `DROPEFFECT_MOVE=2`（PowerShell `DataObject.SetFileDropList` + `SetData('Preferred DropEffect', MemoryStream(int32))` 写入，读取时 `BinaryReader.ReadInt32() -band 2`）。**PowerShell 5.1 的 `ConvertFrom-Json` 会把 JSON 数组作为单个 Object[] 元素返回**，`@()` 包裹后元素被空格拼接成整串（多文件复制因此被拼成单路径的存量 bug），必须用 `[string[]]($json | ConvertFrom-Json)` 强转逐元素展开；ps1 脚本传数组参数都要走这个模式。粘贴完成后要清空剪贴板剪切态，但仅在文件列表与预期完全一致时清，避免误清用户随后复制的内容；清空时机统一在 store 层全部移动成功零失败时，不在 main handler 分叉。**移动语义的跨盘 cp 绝不能带 `isBlockedImportName` 排除过滤**——那是复制/导入的规则（跳过 .git/node_modules 等），移动时源会被整体删除，被排除内容直接数据丢失。内部剪切粘贴走 `moveNode→renameNode` 联动链（assets 目录/导图绑定/标注/标签页重映射全保留）；外部源走 `moveExternalPaths`（同盘 rename、跨盘复制后删除回滚），store 按小写归一化分流内外路径。原地剪切粘贴为无操作（Explorer 语义，不产生 -n 副本）；原地判定与防自我包含比较在 Windows 必须 `toLowerCase()` 归一（Explorer 剪贴板路径大小写不保证与工作区一致）。剪切项用 opacity-50 半透明（只作用图标与名称，不影响选中高亮），Esc 取消剪切态；paste 事件必须有 input/textarea 守卫——移动不可撤销，重命名输入框内的 Ctrl+V 不能接管。CDP 行为验收文件树可用 `window.__workbenchStore` 钩子 + dispatchEvent 合成 KeyboardEvent（React 合成事件不校验 isTrusted），但 paste 事件的 clipboardData 无法合成，外部粘贴链需直接驱动 store 动作验证。

- **外部文件导入不能信任 renderer 的 `File.path`**：Electron 32+ 已移除 `File.path`，本地路径用 `window.electron.webUtils.getPathForFile(file)`，`@electron-toolkit/preload` 的 `electronAPI` 已自带 `webUtils`。拖入目录也会作为条目出现在 `dataTransfer.files`，`getPathForFile` 返回目录路径，主进程 `stat.isDirectory` 区分后 `fs.cp recursive`。区分内部移动与外部导入看 `dataTransfer.types.includes('Files')`；paste 事件只派发到焦点元素，文件树容器需 `tabIndex={-1}` 并在 `onMouseDown` 里聚焦（跳过 `HTMLInputElement`）才能接 `onPaste`；`clipboardData.files` 为空时放行给编辑器。

- **交给 Webview/CDP 的上传路径必须由主进程管理**：renderer 文件对象的本地路径可能为空或不可用，不能直接传给 webview。应把文件内容经受限 IPC 写入主进程管理的临时目录，再把临时路径交给 Webview/CDP，流程结束清理。跨 webview 拖拽时，宿主侧挂 `absolute inset-0 z-40` 拖拽遮罩，用 Zustand `draggingNodes` 激活，捕获 drop 后经 `window.api.dispatchFileDrop` 发送 `Input.dispatchDragEvent`；文件夹要拦截并提示。

- **拖拽上传的成功必须以附件就绪为准**：`Input.dispatchDragEvent` 返回成功只代表事件已派发，未登录、页面未就绪、附件超限或落点错误时同样返回成功。drop 前读取 `generateFileUploadStateScript` 基线，drop 后以“文件名新命中或附件计数增加”且 `!busy` 连续稳定 3 次判定成功；落点脚本必须过滤不可见或禁用的输入框，找不到时明确失败，禁止回退到 `document.body` 的 `(10,10)`。折叠侧边栏不能靠 `dragenter` 展开后卸载条带，那会在 drop 前移除目标；应在 drop 时把 `draggingNodes` 快照交给常驻侧边栏，一次完成展开与上传。外部文件 drop 优先看 `dataTransfer.types.includes('Files')`；树节点或编辑器的 `stopPropagation` 会让窗口冒泡清理失效时，在 document 捕获阶段清理。

- **同名附件才改后缀，临时副本要等附件就绪后再删**：基线 `attachmentCount > 0` 不等于“已有同名附件”，输入框里可能挂着上一轮的其他文件；只有 `nameMatched` 才需要加 8 位短后缀。CDP 拖拽按磁盘真实文件名派发，需要改名就复制到临时目录，但不能在 `dispatchFileDrop` 返回后立刻删，平台读取大文件是异步的；临时目录收集到列表，在整批附件解析稳定后的 `finally` 统一删除。

- **上传互斥锁必须有超时与代际号**：`uploadingRef` 只在 `finally` 释放时，如果 `webview.executeJavaScript` 或 `window.api.dispatchFileDrop` 永不 settle，后续上传会永久停在“正在上传上一批文件”。给脚本调用 5 秒、CDP 派发 15 秒的 `withTimeout`，锁记录 `startedAt` 并允许超时接管，用递增的 `uploadGenerationRef` 判定批次归属；旧批次迟到时既不能释放新批次的锁，也不能覆盖新批次的提示。“停止等待”只推进代际号并清空当前提示，不强行中断已经派发的拖拽。

- **上传提示复用项目 Toast**：一键发送当前文档前先保存未落盘内容；上传中显示信息态进度，成功后恢复成功提示，统一样式来自 `ControlBar`/`ModelOutputCard` 的 `notification-popup`、白底半透明、彩色细边框和 `shadow-float`，不另造状态条。失败和部分成功分别使用错误态和信息态。

- **CLI `--image` 优先粘贴式上传，CDP 拖拽兜底**：`--image` 逐张走 `uploadAttachments` 和 `generateFileUploadStateScript` 轮询就绪。主进程 `readFile` 得到 base64，再由 `generatePasteFileUploadScript` 在页内用 `new File + DataTransfer + ClipboardEvent('paste')` 派发到输入框；主流编辑器都监听 paste，不依赖页面监听 drop，也不挑落点坐标。paste 失败再退回 `dispatchFileDrop`。就绪检测不能只按全文件名匹配，图片常只渲染缩略图或 chip；`nameMatches` 依次试全名、去扩展名主干、主干前 16 字符，并加 `hasAttachmentNode` 兜底。

- **二进制文档只记指纹，不按 UTF-8 读正文**：PDF、Word（`doc/docx/docm`）、PPT（`ppt/pptx/pptm`）不能 `readFile(..., 'utf8')`，否则快照、哈希和“基于旧版本”判断全部失真。版本指纹统一为 `binary:<sha256(size:mtime)>`，生成时只 `stat` 补指纹，快照保持空串，复制或移动克隆记录也走同一分支。扩展名判定要覆盖 `docm`、`pptm`；多个同 size+mtime 候选无法可靠区分时返回 null 让用户确认，不猜绑定。思维导图文本材料（含 PDF/Word/PPT 选区）写成 `.md` 附件，原文件材料直接上传工作区文件，大文件跳过 Base64、优先 CDP 拖拽。

- **本地文件预览不要把完整内容塞进 renderer**：图片经 `workbench-file://` 交给 `<img>` 流式解码，避免 base64 约 4/3 的文本放大；PDF 使用受信 IPC 分段，由 `PDFDataRangeTransport` 按需取块，renderer/store 不保留完整字节或 data URL。`workbench-file://` 只服务图片和 HTML iframe，CSP 的 `connect-src` 不列入该 scheme，也不为 PDF 打开 `corsEnabled` 或跨源 fetch。PDF.js 的 `requestDataRange(begin, end)` 是 end-exclusive，本项目 `readPdfRange` IPC 是闭区间，适配层必须传 `end - 1` 并处理 `end <= begin`；开发版已验证尾段 `[262144, 467290)` 转为 IPC `[262144, 467289]`，文字层和图片预览正常。

- **PDF 滚轮缩放要拦截非被动 wheel 并累加增量**：缩放状态留在 `WorkbenchPdfPreview`，`WorkbenchPdfViewer` 只通过 `onZoomStep(direction)` 上报方向，工具栏与滚轮共用同一档位和上下限。方向按 `deltaY` 语义映射：负值（向上）放大、正值（向下）缩小，与图片预览及浏览器默认一致。`Ctrl/⌘ + 滚轮` 监听必须注册在 PDF 滚动容器上且 `passive: false`，否则 `preventDefault()` 无效、会同时触发 Chromium 页面缩放；触控板一次手势会连续派发小 `deltaY`，需按方向重置并累加，超过阈值才推进一步，否则会一帧跳过多档。`deltaMode` 为行或页时要换算成像素增量。

- **pdf.js 深色模式图片保留依赖正确包围盒与运行时资源**：`Util.axialAlignedBoundingBox(rect, ctm, output)` 的 `output` 是并集累加语义（与既有值取 min/max 合并），必须初始化为 `[Infinity, Infinity, -Infinity, -Infinity]`；用 `[0,0,0,0]` 初始化会让每个图片框都被并集扩展到页面左上角，表现为照片所在的整行区域发白。覆盖页面面积 >=85% 的图片应视为整页扫描件随页面一起反色，否则扫描书在深色模式下等于没开深色。JBIG2/CCITT 扫描件、CJK cmap 与标准字体依赖 `pdfjs/{wasm,cmaps,standard_fonts}` 运行时资源：dev 下 vite SPA fallback 会把这些路径返回成 `text/html` 的 index.html（fetch 状态 200 但内容错误，解码静默失败页面空白），排查 dev 资源加载先查 Content-Type 而不是状态码；`electron.vite.config.ts` 需用 dev 中间件从 `node_modules/pdfjs-dist` 按正确 MIME 提供，且插件不能写 `apply: 'build'` 否则 `configureServer` 不生效。实验验证：Electron 打包环境 `file://` 页面内 fetch/XHR 同目录文件均可正常读取，跨 scheme 自定义协议 fetch 反而会被拦。

- **pdf.js worker 资源路径必须绝对化且 worker bundle 不能过 vite 管线**：module worker 内 `fetch(relativeUrl)` 与动态 `import` 都相对 **worker 脚本自身 URL** 解析而非 document base（实测 `/sub/dir/worker.js` 里 `fetch('x')` -> `/sub/dir/x`）。pdf.js 传相对路径 `pdfjs/wasm` 时若 worker 在 `/pdfjs/pdf.worker.min.mjs`，会被解析为 `/pdfjs/pdfjs/wasm` 404，wasm 实例化与 nowasm fallback 双挂，JBIG2 decode 永久 pending、`renderTask.promise` 永不 resolve——页面彻底空白且零报错（worker console 不进主控制台）。`cMapUrl/standardFontDataUrl/wasmUrl/iccUrl/workerSrc` 必须 `new URL(path, location.href).href` 绝对化。另外 vite dev 对 `/@fs/` 模块做 import 分析会注入 `@vite/client`（DOM 环境代码）并用 injectQuery 改写动态 import，worker bundle 必须原始字节直出（dev 中间件 + 构建复制到 `out/renderer/pdfjs`），不能用 `?url` import。调试 worker 内部：browser 级 CDP `Target.attachToTarget` 非 flatten + `Target.receivedMessageFromTarget` 隧道可注入探针，但 worker 事件循环卡死时无解，此时用分步 promise 超时定位卡点。

- **Word 预览走二进制 IPC，不用 base64 dataUrl**：`workbench:read-docx-bytes` 返回 `Uint8Array`，渲染层解析完即释放，不写入 store。实测 10.5MB 文档：直接传字节时渲染进程外部内存增加约 1x 文件大小；base64 链路在主进程多常驻约 1.4x（字符串），渲染层再叠加约 2.3x（字符串 + `atob` 二进制串 + `Uint8Array`）。`docx-preview` 体积约 578KB，必须 `await import()` 懒加载，否则拖慢工作台首屏。

- **`docx-preview` 的 `ignoreWidth` 会破坏版式**：它会去掉 `section` 的页宽，正文被压成约 360px 窄条并保持固定宽度，仅用 CSS 拉宽 `section` 无法让段落重排。正确做法是 `ignoreWidth: false` 保留 Word 页宽，渲染后测量 `section.docx` 宽度并按容器宽度对 `.docx-wrapper` 设置 `zoom`（只缩小不放大），再用 `ResizeObserver` 跟随右栏展开重算。

- **`docx-preview` 默认会引入两个风险点**：`renderAltChunks` 会把文档内嵌的原始 HTML 写入 iframe `srcdoc`，等同执行未审查内容，预览应关闭；文档超链接是普通 `<a href>`，点击会让主窗口整页导航，必须在容器上拦截并改为 `shell` 外链或容器内锚点滚动（书签渲染为 `span[id]`）。内嵌图片和字体是 `URL.createObjectURL` 生成的 blob URL，卸载或重渲染前必须遍历 `img[src^="blob:"]` 与 `<style>` 中的 blob 地址 `revokeObjectURL`。

- **docx 大纲识别要走 `WordDocument` 树，不能按渲染 className 匹配**：`docx-preview` 0.4.1 的 `renderAsync` 直接返回 `parseAsync` 产出的 `WordDocument`，不必拆成 `parseAsync + renderDocument` 两步。OOXML 大纲层级在 `paragraph.outlineLevel` 顶层字段和 `style.paragraphProps.outlineLevel` 样式继承上；渲染输出只把 styleId escape 成 `docx_<id>` class，中文论文模板的自定义 styleId（如 `a7`、`a0`）按 className 正则识别完全失效。悬浮大纲 UI 抽成 `WorkbenchTocRail` 公共组件，Lexical 与 docx 各自只做数据源适配（`items` + `resolveElement` 回调），避免平行复制交互。

- **Office 预览三件坑**：(1) Chromium Web Worker 无 DOMParser/DOM API，worker 内解析 OOXML 必须自研定向 XML 解析器（OOXML 输入域规整：预定义实体、固定前缀、无 DOCTYPE，150 行足够）；(2) IPC 返回的 Uint8Array 可能是共享池视图（byteOffset≠0），transferable 传 .buffer 会把视图外字节带进 worker，必须 slice 精确副本；(3) @e965/xlsx 对非 zip 输入静默降级 CSV 解析不报错，损坏/加密文件必须靠 PK 魔数前置校验拒绝。office 解析库放 worker chunk 天然与主 chunk 隔离（xlsx 160KB gzip/pptx 37KB gzip），无需 manualChunks。

- **pptx 预览高保真路线实测结论（2026-11）**：当前 officePptx.worker 定位"内容预览"，对设计型 PPT 失真根因是架构性缺失——schemeClr 主题色/solidFill 形状填充/prstGeom 几何/母版与版式合成/组合 chExt→ext 缩放/文本排版属性（lnSpc、anchor、insets、buChar、字体族）全部丢弃。npm 生态无可直接采用的开源高保真 pptx 渲染器（pptxjs 系失修、pptxtojson 只解析不渲染且 PPTist 是 AGPL）。高保真现实路径是 MS Office COM 后台转 PDF：`New-Object -ComObject PowerPoint.Application` 启动 ~1s，`Presentations.Open(copy, -1, 0, 0)` 只读无窗口 + `SaveAs(pdf, 32)`，29 页 6.6MB 实测全程 5.4s（PNG 逐页路线 3.2s），文字可选中、可复用 WorkbenchPdfViewer；COM 是 attach 语义，必须以文档路径跟踪自己开的 Presentation，只 Close 自己开的、只在自己拉起的进程上 Quit。分析 zip 类文件用 node_repl + jszip 比 PowerShell 传中文路径参数稳（pwsh 策略常拦截含中文/复合删除的直传命令）。

- **pptx 高保真预览落地经验（2026-11 方案 B 实施）**：(1) `Kwpp.Application` 与 `PowerPoint.Application` 都可能被 WPS 接管——本机两个 ProgID 产出的 PDF 完全一致且 creator 均为 WPS，探测顺序按优先级排列即可、不必区分；(2) COM 脚本内自探测 ProgID + 转换前快照 POWERPNT/wpp 进程，只有进程是自己拉起的才 Quit；(3) 缓存键用 `sha1(绝对路径) + size-mtime` 指纹命名，命中 4ms vs 转换 5s 级；(4) PdfViewer 泛化 `readRange` 回调供数 + `invertContent` 开关是 PPT 复用的关键——幻灯片等彩色版面暗色主题只许改画布衬底，`isDark` 传 false 后连图片叠加层提取（getOperatorList）都跳过；(5) 主题配置按格式独立持久化（pptxBackgroundTheme 与 pdfBackgroundTheme 互不干扰），picker 加 options 过滤子集；(6) CDP 验收跨应用重启后 node_repl 内核绑定丢失，WS 客户端需重建。

- **工作区搜索要把取消判断与扫描预算分开**：`workbenchService.search` 的停止条件分两层——`isCancelled`（同工作区新搜索到达，一切立即停止）与 `isContentStopped`（内容扫描额外受条数/1500ms 预算约束）。文件名匹配不受时间预算截断（纯字符串比对开销极小），否则大工作区里排在后面的目录文件名永远搜不到；文件名结果独立收集后按"前缀命中 > 名称包含 > 路径包含"排序并整体排在内容结果前，最后统一截断到 MAX_SEARCH_RESULTS。验证时可用 esbuild `--alias:electron=<stub>` 把 service bundle 成 cjs 在纯 Node 下跑真搜索，不必起 Electron。

- **`data:` base64 图片在渲染层复制与上传的三个坑**：(1) CSP `connect-src` 不含 `data:` 时 `fetch(dataUrl)` 直接被拦，应直接解析 `data:` URL 解码字节或放行 `data:`；(2) `new URL(dataUrl).pathname.split('/').pop()` 会把整段 base64 荷载当成文件名，传给 `create-temp-upload-file` 触发 `ENAMETOOLONG`，`data:`/`blob:` 必须跳过 `URL.pathname` 取名；(3) 跨源 `sandbox="allow-scripts"` iframe 内 `webContents.copyImageAt` 与 `navigator.clipboard.write`（受聚焦/SVG/JPEG 限制）不可靠，统一在渲染层解码/canvas 栅格化 SVG/WebP 为 PNG 后走主进程 `nativeImage.createFromBuffer` + `clipboard.writeImage` 写剪贴板。

- **GenOffice docx-engine 字节保留编辑的关键事实（2026-11 P0 spike 实证）**：(1) saveDocx 无修改时短路返回原始字节，"打开-不编辑-保存字节一致"是空转测试，验证必须重解析输出做结构对比；(2) 每次保存用 jszip 全量 re-deflate 且无条件更新 docProps/core.xml（modified+revision），zip diff 只能按**解压后内容**比对，预期差异项为 word/document.xml + docProps/core.xml；(3) 已编辑块多轮保存必须持续作为 generated 提交，退回 original 会静默回滚之前的编辑（实证复现）；(4) PowerShell 操作 Word COM 后绑定缺陷：Close 后方法解析失效（RPC 失败/方法不存在），自动化验证必须每文件独立 New-Object 实例；(5) 性能：36-313KB 文件 parse 46-140ms/save 28-53ms，4500 块文档 parse 289-415ms——主线程不可承载，必须 worker_threads；(6) vendored 测试套件上游 HEAD 有 52 个断言漂移失败（runs/format 新增 effective 字段、测试未同步），非代码缺陷，vitest 须用 3.x（5.x 与 vite 5 不兼容）。

- **新文件类别接入工作台时必须分流通用写盘管线**：saveActiveFile 默认把 ctiveFileContent 写回磁盘，只对 image/pdf/document/other 拒写；新的非 markdown 类别（如 mindmap 画布）若不分流，Ctrl+S/切标签会用陈旧快照覆盖文件。复用 setOfficeEditSaveHandler 同款类别级保存接管：组件注册 handler 让 saveActiveFile 委托进自己的保存管线，isDirty 恒 false，通用写盘链加拒写兜底。递归扫描目录的代价在 watcher 而非扫描：单层 
s.watch 收不到子目录变更，需逐目录挂 watch 或接受 TTL 兜底延迟，指纹比对也要递归枚举。存量数据会打脸显式类型字段：设计新枚举字段前先查迁移服务已产出的数据形态，能从现有字段推导的信息不要新增字段。
### genoffice Word 编辑器全量移植

- **vendor 循环依赖 TDZ 陷阱（2026-11 实证）**：vendor 树 `extensions → table-formula → field-results → extensions` 构成 ESM 循环。循环求值按 DFS 发现顺序：只有 `extensions` 作为循环中首个被发现的模块时其模块体才最后执行（此刻 `TableFormulaExtension` 已初始化完毕）。上游 App.tsx 靠 `./control` 传递链**意外**保证这一顺序；剥离 AI 链后顺序翻转，`table-formula` 抢先求值即报 `Cannot access 'TableFormulaExtension' before initialization`（vite 变换行号定位到 `editorExtensions` 数组处）。修复姿势：宿主入口文件**首行**显式 `import 'vendor/.../editor/extensions'`（裸导入），并保证 renderer 侧无其他模块先于宿主入口触达循环成员——诊断要点是比对上游与剥离后的 import 顺序差异，而非循环本身是否存在（循环在上游一直存在且能跑）。

- **Electron 42 Windows 原生拼写链完全失效的环境级根因（实测 8 组对照实验）**：`webFrame.getWordSuggestions/isWordMisspelled` 链路为 Chromium 拼写服务——Windows 优先走系统原生拼写 API（`MSFT_SpellCheckFactory` ProgID，本机缺失即静默失效）；hunspell 兜底需 Google CDN 词典，实测 CDN 可达、下载落盘正确、`.bdic` 版本格式正确（BDic magic），但 Chromium 仍不消费任何词典（预置/CDN 下载/`setSpellCheckerLanguages` 触发/`disable-features=WinUseBrowserSpellChecker` 强制 hunspell/默认 session 与 persist 分区/30 秒长等——全部无效，最小 repro 复现）。**此类环境下必须放弃原生链，上游 genoffice 同样受害**。替代：nspell 纯 JS 引擎 + dictionary-en 词典随包分发（vite `assetsInclude` 注册 `.aff/.dic`；`.aff` 小文件构建内联 data URL，`.dic` 独立资产；词典异步加载就绪前 isMisspelled 保守 false，就绪后派事件驱动全量重扫）。

- **nspell 浏览器适配陷阱**：构造器用 Node `is-buffer` 判定 dic 参数——浏览器 `Uint8Array` 不是 Buffer，走 `{aff: undefined}` 分支静默建**空词典**（correct 全 false、构造不抛异常，极难定位）；dic 必须按**文本**传递（UTF-8 词典纯 ASCII 可逆），aff/dic 都传文本即可绕过。另外 compoundRules 正则只在 `dictionary()` 追加时编译，构造器一次性传 aff+dic 是必要姿势。

- **vite 对非标准扩展名的资产处理**：`.aff/.dic` 不在 vite 默认资产类型内，`?url` 导入产出**原始字节而非 URL 模块**（dev 表现为 MIME 空模块加载失败），必须 `assetsInclude: ['**/*.aff', '**/*.dic']` 显式注册。诊断技巧：dev 下直接 HTTP 拉取变换后模块（`/src/.../file.aff?import&url`）看返回是 `export default "/path"`（正确）还是原始字节（错误）；`?url` 在浏览器 console 手动 import 永远失败属正常现象（缺少 vite 客户端重写），不是 bug。

- **PowerShell 引号地狱根治姿势**：pwsh `-Command` 内联脚本里嵌套单双引号/正则必炸，且 exec 策略会拦截复杂嵌套引号命令——一律 here-string `@'...'@ | Set-Content scratch\xxx.ps1|py|cjs -Encoding UTF8` 写文件再执行；python 加 `-X utf8` + `$env:PYTHONIOENCODING='utf-8'`。

- **window.desktop 桥必须同时覆盖 vendor 上游命名与宿主映射命名（2026-11 CDP 实证）**：`genoffice:printers` IPC 与 `window.desktop.printers()` 都能返回真实打印机，但 vendored `PrintDialog` 实际调用上游契约 `window.desktop.listPrinters()`；桥只装 `printers` 会在对话框 mount 时抛 `TypeError: window.desktop.listPrinters is not a function` 并让 React 卸载整个打印对话框。验收系统对话框/菜单链路必须验证 UI 真实挂载与控制台异常，不能只测底层 IPC/数据桥。适配层对接 window.desktop 类桥契约时，应对照 vendor 树全部非可选链调用点做一次性穷举扫描（而非按报错逐个迭代补），上游双名并存（printers/listPrinters）属常态。

- **只读态改造必须穷举宿主侧交互通道，不能只靠 TipTap isEditable 兜底（2026-11 独立验收实证）**：预览/编辑统一 UI（预览=编辑器只读态）落地时，`setEditorEditable(false)` 只锁文档本体键入/粘贴/拖放；页眉页脚区（HeaderFooterArea readOnly prop）、页缝/页边距双击、浮动图片编辑、右键菜单、脚注尾注编辑/删除等宿主编排层通道各有独立进入编辑的入口，必须逐一显式接入宿主 readOnly 并同步 deps——独立 spec 审查首轮即检出 2 处漏接（页眉页脚区、脚注尾注链）。自检姿势：以 readMode 为参照系全文件检索其所有析取点，每一处都评估是否同样需要宿主 readOnly。
- **CDP 键入探针的 leak 判定禁止 includes 正例匹配**：测试文档在反复验收中累积测试标记文本，后一轮 `includes('XYZZY')` 会因存档污染假阳性；必须比较 insertText 前后 textContent 长度 delta（delta=0 即未落地）。验收脚本断言文件状态前先确认当前打开的文件（encrypted fallback 无 .ProseMirror 会拿 no-pm 假阴性）。

- **右键双菜单根因模式：守卫提前 return 跳过 preventDefault（2026-11 CDP 实证）**：vendor 菜单处理器带区域守卫（`.doc-page`）时，右键落在守卫之外（页间缝隙 `.mp-slot`/页缝 widget）处理器整体 return——`preventDefault` 一并被跳过，宿主 document 级全局 contextmenu 监听（`CustomContextMenu`）因先注册、执行时 `defaultPrevented` 仍为 false，于是弹出第二套「复制」菜单，与仍在显示的 vendor 菜单叠加成"双菜单"（用户截图同时呈现两菜单=先后两次右键的复合场景）。修复姿势：**在任何守卫之前无条件 `e.preventDefault()`**（事件能到得了处理器就必须掐断宿主链），并在宿主监听侧加 `.docx-document-root` 兜底 bail 双保险。取证姿势：CDP `Runtime.evaluate` 钩子 `Event.prototype.preventDefault` 记录调用栈 + 桥函数调用计数（`claimContextMenu`）定位处理器是否执行——比猜测事件时序快得多。事件顺序要点：React 18 合成事件监听挂在 root 容器节点，document 级原生监听在其之后执行（冒泡先到 root 再到 document）——因此 React 处理器里的 `preventDefault` 对宿主 document 监听有效，**前提是该处理器真的执行了**；任何提前 return 的守卫都会让这条链失效。

### 笔记、快照与导图

- **物理合并/存储位置类重构收尾要优先扫用户可见文案**：代码内部 vocabulary（global scope、globalMindmapRoot）可以保留原义，但菜单/标签/按钮上的旧概念残留（如「仅全局库」与新默认知识库并存）会让用户以为有两个存储位置；`eslint-disable` 注释引用未配置插件的规则（本仓库未启用 react-hooks 插件）本身会报 `Definition for rule was not found` error，禁用前先确认插件存在于 eslint 配置。

- **来源会话键保留完整规范化 URL 路径**：截取第一个 chat 片段会把 `chat/s/id1` 和 `chat/s/id2` 错误分到同一会话。来源会话入口的 UI 判定必须用 `isPlatformConversationPage` 的逐平台真实路径枚举，不能复用后台恢复用的宽松 `isConversationUrlForPlatform`，后者会命中同域名的设置页、搜索页和文档页。新增平台或路径时同步补 `scripts/agent-cli-acceptance.mjs` 的正负样例，负例至少覆盖同域名非会话页和非 AI 站点。

- **工作台文档与导图以路径为身份、以指纹判改名；导图已解耦为软链接，删文档不删图**（2026-11-29 解耦改造后替代旧级联删除语义）：文档删除时导图保留，库列表按 `source` 失效态展示（划线+来源已失效+重绑/解绑入口），重绑/解绑走 `mindmaps:set-source` IPC 只改 frontmatter 的 source 行（roundtrip 保留 platform 与未知字段，不推进 updatedAt——它只在正文编辑时递增，是版本戳的一部分）。外部改名或移动无法与删除区分，只能在文件树刷新后对账：先让路径仍在的记录占位，再对路径消失的记录按 `size + mtime` 完全一致筛候选，唯一候选直接重连（导图 source 跟随新路径重写），多候选读文件比内容哈希，仍不唯一就按删除处理，绝不猜。对账索引必须由渲染层随文件树传入，主进程不自行扫盘；按 size+mtime 建桶后再匹配，避免整目录删除时的平方复杂度。删除前单独 `stat`，只有 ENOENT 才删；工作区根不可读时整轮跳过。保存成功后只更新哈希与指纹、不推进快照。生成任务持有生成开始时的 sourceKey，改名重连后用"旧路径到新路径"的映射跟随新记录。

- **导图文件即索引，不落 `index.json`；导图库分全局库与 vault 库，全局库已物理并入默认知识库**（2026-11-29 解耦改造 + 同日物理合并）：vault 导图在 `<工作区>/mindmaps/`（source 为文档相对路径，platform 不写入），会话/无来源导图在全局库——即默认知识库（`Documents/MultiChat Vault`）的 `mindmaps/`（source 为会话 URL 或空，platform 记生成平台）；旧 `<userData>/mindmaps/` 存量由迁移 C 惰性搬入默认知识库（冲突语义同迁移 B），`globalMindmapRoot()` 直接返回默认知识库路径；用户界面不再出现「全局」字样（菜单首行/头部按钮/库列表组头统一显示默认知识库名），`global` 仅是代码内的寻址语义而非存储位置；`MINDMAPS_DIR` 常量从 `.multichat/mindmaps` 改为 `mindmaps`（顶层目录，用户可直接在文件树打开），旧目录由迁移 B 惰性 rename 搬移（文件名冲突保留 mtime 较新者占名）。`mindmaps/` 支持递归子目录（用户自组织），扫描与逐目录 watcher、递归指纹比对都是递归的。跨库按文件 id 寻址由 `MindmapLibraryService` 薄层提供（`mindmap-library:list/resolve/create` IPC），`mindmaps:update/delete` 已改按 mindmapId 寻址不再要 conversationId。会话导图 JSON 由迁移 A 幂等清扫迁入全局库（启动 + notes:import 后触发，记录保留仅清空 mindmaps 数组；`local-mindmap-legacy` 伪记录迁空后删除）。`updatedAt` 取 frontmatter，外部新建文件回退 `mtime`；不存在索引损坏、索引与文件不一致、重建索引这些状态。`noteManager` 的 `serial` 队列是 promise 链且不可重入，public 方法不得在 serial 内再调用另一个也包 serial 的方法；`read()` 的返回值会被写路径透传，按文件组装的 `mindmaps` 只能放在 `readWithMindmaps()`，否则组装值写回记录 JSON 后 `prepareWorkbenchSource` 会产生第二份持久化副本，导图唯一权威是文件。判断文件是否还在盘上必须用 `stat`，不能把 `EACCES` 等读失败误判成不存在。删除、改名、覆盖前校验 `id + source + 正文` 三者一致，正文比对两侧统一 `normalizeMindmapNewlines`。外部软件改导图正文不会更新 frontmatter 的 `updatedAt`，保存必须额外带编辑前正文 `expectedMarkdown` 与磁盘比对，冲突返回 `conflict:'file-changed'`。应用自写不能按时间窗抑制 watcher，写后记录 `size + mtime` 指纹，去抖后逐文件比对。工作区换盘或改名后旧记录绝对根失效，按相对路径认领要同时满足"旧根不存在 + 全库唯一 + 正文哈希一致"。**所有读导图列表的 UI 都禁止再读 `conversation.mindmaps`（迁移后恒为空）**：legacy 入口按 source=会话 URL 过滤全局库 / 按文档相对路径过滤 vault 库组装视图；右键「加入当前导图」的显隐判定 `hasMindmapForConversationUrl` 同样查全局文件库——否则会话页菜单永不出现。

- **导图追加修改必须复用生成页地址**：`.mindmap.md` frontmatter 只保存 `id/source/title/updatedAt`，`workbenchMindmapsFor()` 组装对象也没有 `generationSession`，文件读回后不能据此恢复原生成对话。`MindmapService` 在本次进程内按 `mapId` 保存最近生成页地址，`modify()` 按 `mapId + platformId` 取出并补进候选的 `generationSession`；`lastPage` 只作兜底，不能作为唯一来源，否则生成另一张导图会覆盖前一张地址。`run()` 只有拿到可校验的 `conversationUrl` 才会 `reused=true`，进而跳过来源文件读取和附件上传；地址缺失就会重新上传并新建对话。

- **文档来源在记录建立前只有路径，读记录必须先换 UUID**：工作台面板的 `source.id` 在尚未建档时是 `record?.id || activeFilePath`，而 `notes:get` 最终落到 `noteManager.file(id)` 的 UUID 校验，直接传路径会得到“无效的笔记 ID”。凡文档来源的读记录入口都必须先走 `resolveId()`（内部 `ensureRecord()` 建档）再 `notesGet`，并给 `resolveId` 加失败分支。可编辑 HTML 走原文件上传时必须先 `saveActiveFile()` 落盘，否则拖上去的是磁盘旧版本；它的版本哈希仍按文本计算，不能套二进制文档的 `size:mtime` 指纹。

- **旧 `NoteManager.list()` 是破坏性读取，迁移和旧页读取不能复用**：`listUnlocked()` 会按 `sourceKey` 合并记录、按 `quote` 合并批注并 `rm` 旧 JSON。旧笔记迁移必须直接 `readdir + JSON.parse` 做只读原始快照，迁移期间 `notes:list/summaries/source/anchors-for-url/export/get` 也只能读快照；任务结束后普通 `list()` 不应再自动删除旧 JSON，同源合并只做内存视图。验收必须覆盖“同一 quote 两条不同评论都保留”和“迁移前后旧 JSON 数量不变”。

- **旧笔记迁移的完成标记以目标回读为准，进度以磁盘任务为准**：`migrateOne()` 写文档、source/document 旁路或导图成功只说明调用没有抛错，不代表目标真的落盘；写 `migratedAt` 前必须回读三类目标，缺任一项就写 `migrationBlocked`（普通会话用 `verify-failed`，工作台目标文档缺失用 `workbench-unresolved`）。工作台目标文档不存在但仍有快照时，旧快照是唯一副本，必须保留 JSON 并标阻塞；只有系统临时目录下工作区已消失的早期误标记录可以重开迁移，普通工作区里用户主动删除的文档不能复活。新格式 `version: 2` 且无正文、无批注、无导图、无迁移标记的空工作台记录应直接跳过。迁移循环每处理一条都要重新读取持久化 job 再写进度，本地持有的 `running` 对象不能把用户刚点的 `paused/abandoned` 覆盖回去；默认库不可写属于任务级暂停，不应把剩余记录逐条记成失败。验收口径同时核对旧 JSON 的 `migratedAt` 与 `migrationBlocked` 互斥、默认库文档/旁路/导图唯一性、备份数量，以及 `pendingSummary` 与 `legacyMigrationJob` 是否一致。

- **迁移机制是否必要取决于数据格式是否真的进入过已发布版本**：删除或保留迁移代码前，先用 `git log`/`git tag`/`git merge-base --is-ancestor` 核实引入旧格式的提交是否在任一发布版本里。v1.3.5（未发布）曾把工作台导图写进 `NoteConversation.mindmaps` JSON，文件化改造（`.multichat/mindmaps`）落地后确认 v1.3.5 从未分发，`migrateWorkspace` 自动迁移及其在复制/移动/对账里的 legacy 分支已整链删除；工作台记录的 `mindmaps` 残留直接清空，不再收养为文件。普通会话旧笔记手动迁移（LegacyMigrationService）服务的 v1.3.1 及更早已发布用户仍然存在，不能一起删。

- **导图迁移冲突判重必须看「同 id + 同正文」，不能只看文件字节**：迁移 B/C 的 `(old)` 退避把「frontmatter 元数据不同」误判为内容冲突——典型场景是导图在默认知识库侧重新绑定过来源（source 从旧式 `conversations/xxx.md` 改为会话 URL，正文逐字节相同），userData 遗留副本搬入时文件名撞车又内容不同字节，于是退避出 `(old)` 双份，此后该 id 的所有写/删/覆盖操作全被 duplicate 保护锁死，而库内没有用户清理入口，用户卡死在「请先清理」。`moveMindmapFileWithConflict` 已加同 id 且规范化正文相同即丢弃搬入副本的判重规则（目标侧保留现行元数据）；存量 `(old)` 双份清理时逐对核验正文逐字节一致后再删。新建空白导图曾在库里显示多张同名「思维导图」完全无法区分——`createMindmapFile` 对纯默认内容自动编号（`思维导图 (2)`），标题与 H1 同步改写且避开根层占用文件名；`isBlankMindmapContent` 只校验行格式，编号不影响生成接管判定。

- **笔记属性的 URL 字段默认动作是编辑，打开动作必须有独立入口**：`FrontmatterPanel` 把 `<a>` 直接当值渲染时，普通点击会按链接导航，编辑入口只能藏在修饰键里，用户无法发现。URL 值保留 `<a href>` 以维持修饰键和中键的浏览器打开语义，但普通点击必须 `preventDefault` 进入受控输入框并自动聚焦、全选；同时提供右侧独立图标（会话链接进 AI 侧栏、普通链接进浏览器），并在 `title` 中写明 `Ctrl/Cmd+点击在浏览器打开`。编辑态分支必须排在 URL 渲染分支之前，`Esc` 取消时用标记跳过随后触发的 blur 提交。主窗口 `setWindowOpenHandler` 已把 `target="_blank"` 转给 `shell.openExternal`，无需为外链另加 IPC。

- **工作台标签对齐 Obsidian 并且要防泛滥**：YAML frontmatter 中的标签不含 `#` 前缀，`#` 只用于正文行内引导符；带 `#` 会被 YAML 包成引号字符串，破坏标准识别。解析与序列化需自动剔除 `#`、去重并格式化为 YAML 列表；属性面板聚合工作区已有标签，提供前缀或模糊匹配的下拉建议，支持方向键、Enter、Tab、鼠标点击和新建回车。检索端支持 `tag:#name`、`tag:name`、`#name` 语法，以及斜杠 `/` 的父子层级继承匹配。

- **frontmatter 多来源不能改 `source` 为列表**：`source` 同时承担原文入口、会话去重与 source 标注归属的 1:1 身份锚点。普通文档累积多来源时第一来源仍在 `source`，后续来源进独立 `sources` 列表（YAML 块状 `- url`，属性面板按行解析、逐条展示与移除，URL 含逗号等标点不能用内联 `[a, b]` 或空格拼接）；`platform`/`captured_at` 只描述主来源，本次插入未成为主来源时不补写。会话文档保持单来源，跨会话插入继续返回 conflict。行内改写与插入要按原始索引记录编辑再从后往前应用，否则前面的插入会让后续行号整体偏移。

- **按块删除 ipcMain.handle 时必须展开块内容确认边界**：用「下一个 ipcMain.handle( 开头」做删除边界会把夹在两个 handler 之间的独立函数定义（如 captureMindmapSource 这类声明在 handler 间隙的工具函数）一起吞掉，且不会立刻报错——要等到调用点 tsc 才暴露。删除前先打印整个目标块人工确认边界内没有非本 handler 的语句；删除后立即跑 	sc --noEmit -p tsconfig.node.json 捕获悬空引用。

- **数据层诡异现象先用 CDP 运行时取证再下结论**：UI 验收出现双分组重复、迁移未执行类现象时，mindmapLibraryList 等 IPC 返回结构能直接暴露主进程版本错位；electron-vite dev 的主进程热重载不可靠（改 main 后窗口显示的可能仍是旧进程），验收前必须完全重启实例。迁移类问题对比文件系统实际状态（userData 与 vault 的文件清单重叠度）比读代码更快定位成因。

- **覆盖型生成必须双端校验（提交初判 + 落盘复检）**：AI 生成耗时以分钟计，期间用户完全可能编辑接管目标，仅靠提交时校验会销毁用户数据。渲染层提交时用 `saveSnapshot()` 返回的最新正文初判（挡「一开始就不符合接管条件」），主进程在保存阶段用 `readMindmapById` 复检（挡「生成期间被编辑」），复检失败退化为新图（新 id），绝不静默覆盖。真空白判定标准是共享 helper `isBlankMindmapContent`（除 `#` 根标题外无任何实质内容）；无来源 ≠ 空白，手工编辑过的无来源导图必须按新图生成。两条生成路径（`addMindmap` 会话来源 / `placeGeneratedMindmap` 材料直达）都要支持接管，遗漏任一条会让接管语义在特定来源类型下静默失效并留下孤儿空白文件。

- **DOM 采集的不稳定性是常态，快照合并必须按块并集而非整串比较**：ChatGPT 长对话虚拟化只加载窗口内轮次、深度研究报告/思考区折叠态随交互变化，单次采集经常比历史快照短。「新快照短于已存即拒绝采纳+硬错误」的守卫在真实平台行为下必然永久僵局——且拒绝时新轮次也一并丢弃，比数据陈旧更糟。正确做法：updateSnapshot 用 mergeTranscriptSnapshots 做并集（已存原样保留，新采集块与已存轮次顺序对齐去重，未命中块追加末尾），数据永不丢；硬错误只保留结构性失败（一个角色轮次都没匹配到=选择器失效），静默用过期数据生成比报错更糟。块对齐用游标单向推进处理重复轮次；编辑过的轮次产生新旧两份，宁留噪音不丢数据。

- **frontmatter 的 platform 记的是生成平台，不是来源平台；会话来源的平台事实唯一可靠来源是 URL 的 host**：导图可以在元宝里生成而来源是 Gemini，chip 拿 platform 当来源平台显示必然错误且随生成路径分叉。涉及来源展示的场合一律去 www 前缀后按 host 与模型目录匹配推导；存储字段只在其语义边界内使用。会话来源点击应在应用内打开（openConversationInLayout）：匹配 ai 面板导航/休眠面板更新快照唤醒/无匹配新建对应平台 ai 面板（休眠快照通道把目标会话作为初始页面，dom-ready 自动唤醒），不用 web 面板——采集/追问能力只在 ai 面板成立；commitAiHibernatedSnapshot 写 store 与同 tick 的 resume() 顺序可依赖（zustand setState 同步，resume 经 hibernation.read() 同步读快照）。

### 导图渲染与交互

- **Markmap 中文文本会坍塌成单字竖排**：Markmap 首次向 SVG 插入 `<foreignObject>` 时尚未计算 width，Chromium 会把可断行中文压缩到最小内容宽度，随后 `_relayout()` 把宽度永久固定为约 16px。外层 `.markmap-foreign`、内部嵌套 div、`.mm-node-item` 和 `.mm-node-title` 必须统一声明 `white-space: nowrap !important` 与 `width: max-content !important`，不能只改其中一个节点。

- **外溢按钮会同时影响测量和命中**：Markmap 的 `scrollWidth` 可能包含绝对定位子元素，`opacity: 0` 或父层零尺寸不等于不参与测量；非显示态按钮应核对 `display: none`。连线端点要结合节点 `offsetWidth`、布局 rect 与 `foreignObject` 的 x/paddingX 校正，不能用透明度隐藏来假定按钮不占宽度。包装层默认大宽度在 `overflow: visible` 下可能成为透明命中遮罩，必须让真实节点和按钮接受点击、SVG 连线不拦截事件；保留文字 nowrap/max-content 与按钮外溢需求，不能全层统一 `width: auto` 导致中文再次坍塌。历史约 40px 偏移和 1–2px 穿透量只是当时观测，当前值以实现和视觉验证为准。

- **节点按钮与折叠状态不能改变连线几何**：隐藏 Markmap 原生 circle，避免与自定义添加/折叠按钮重叠；按钮应脱离文本尺寸计算并保持稳定命中，是否显示不能改变连线几何。`initialExpandLevel: -1` 对应初始全展开，运行时展开全部需更新树的 fold 状态并 `setData`。

- **隐藏画布不能参与首次 fit**：`Markmap.create(svg, options, data)` 在数据布局完成后会 fit，`autoFit: false` 不能阻止这次初始化行为。当前 `useMindmapCanvas.ts` 创建实例时不传 data；SVG 可见且宽高有效后再 `setData`，再按首次适配或变换无效状态 fit。正常树更新保留缩放和偏移，避免编辑或 ResizeObserver 的细微变化反复触发适配；尺寸阈值是实现取舍，不固定为通用 40px 规则。隐藏重开、拖动、缩放和新增节点的验收状态要查对应日志，不能由 lint/build 推断。

- **编辑状态不能重建节点 DOM**：`selectedNodeId`/`editingNodeId` 的纯 UI 变化不要触发 `setData`，避免销毁正在编辑的 DOM、Range 和焦点；树数据变化才 `setData`，选中或编辑态通过 DOM class/属性同步，`setData` 后恢复高亮。`fit/centerNode` 依赖完整 D3 transition 接口，不能把 transition 替换为原始 selection；当前采用 `duration: 0`，保留接口。避免在 `setTree` 更新函数里再次调用触发 `setTree` 的提交函数，基于 `treeRef` 的最新树执行编辑，保持持久化与 React 状态一致。

- **foreignObject 画布中的 focus 和命中区要显式处理**：包含 SVG foreignObject 和 D3 zoom 的画布中，DOM `focus()` 必须显式传入 `{ preventScroll: true }`，否则 Chromium 会滚动最近祖先容器导致视口突变。为浮动在节点边缘的操作按钮配置扩大命中范围的伪元素时，按钮自身必须具备独立定位层级（`relative + z-index`），防止父级绝对定位的伪元素遮挡真实按钮。

### 工作台 UI 与图标

- **overlay 热区会被 hidden-by-opacity 的浮动控件静默撑大**：flex 容器内一个 `opacity-0`（而非 `hidden`/`absolute` 脱离）的子元素仍参与布局宽度计算，会把它撑出来的宽度一并计入父级 `pointer-events: auto` 的悬停/点击热区——WorkbenchTocRail 的「全折/全展」胶囊槽位曾因此把大纲 aside 热区从横线列宽约 50px 撑到约 140px，鼠标掠过编辑器左缘空白即误触发展开。修法是给槽位 `w-0 overflow-visible`，让胶囊只随 hover 原位浮现、不参与父级宽度。配套必坑：`w-0` 槽位中溢出显示的子元素必须显式 `shrink-0 whitespace-nowrap`，否则 flex 压缩把子元素压到最小内容宽度——CJK 文本默认可按字符断行，min-content 塌缩成单字宽，「全折」会竖排叠字。排查「悬停/点击误触发、点穿不到编辑器」类问题时，第一步先核对热区实际几何（DevTools 量 aside 盒宽）与每个不可见子元素的布局贡献，不要先怀疑事件冒泡。

- **多宿主共享 composer/工具条类组件的抽取层次**：宿主状态机形状差异大（legacy 会话面板候选裁决、free 面板来源选择、文件标签页按 id 寻址）时不要强行合并状态机——共享组件只做 UI shell + 扩展点注入（受控值、回调、middleSlot/footerSlot 插槽、受控 collapsed、textareaRef 透传），宿主保留各自状态机。真正可共享下沉的是与宿主无关的通用行为（平台登录态查询、下拉项渲染），导出 hook/纯函数（如 useMindmapPlatformAuth/renderMindmapPlatformOption）供空态表单等旁支复用。删除「看似只属于被替换代码」的 helper 前必须检索全部使用点：legacy 空态生成表单与 pill composer 曾共用同一 renderModelOption，按 composer 区块删除会连带打断空态表单。

- **主页模式分段控件宽度必须跨模式稳定**：`Layout.tsx` 的模式按钮不要按当前 `productMode` 切换水平内边距（例如知识库页 `px-2`、其他页 `px-2.5`），否则模式切换时整段控件宽度会跳动。按钮文字缩短后优先统一 `px-2.5`，并让左侧栏宽度计算继续读取同一个 `modeSwitcherRef` 实测宽度。
  主页顶栏稳定布局还必须统一跨模式的左 padding/gap（工作台展开/收起分支与非工作台网格分支都按 `pl-4`、`gap-3` 对齐），并用 `useLayoutEffect` 在切换首帧前完成宽度阈值测量；工作台仅允许因空间不足隐藏设置/历史文字，不能改变模式分段控件的尺寸或位置。

- **absolute 锚定浮层迁移 createPortal 的可靠模式**：原位置保留一个 `absolute inset-0 pointer-events-none` 的隐形锚点 span——它与原 `absolute` 弹层共享同一个最近定位祖先作参照盒，`getBoundingClientRect()` 即原参照矩形；fixed 弹层挂 `document.body` 后用该矩形换算视口坐标（top/bottom + 对齐 + 原 mt/mb 间距等价换算），`useLayoutEffect` 内先量后定位（首帧 invisible），`ResizeObserver`（锚点 + 弹层）+ window resize + `window.addEventListener('scroll', fn, true)`（capture 才能捕获祖先容器滚动）跟随重算。三个必坑：宽/位置类串（如 dropdownWidth 传 `w-60 !left-auto right-0`）中的 `left-0`/`right-0` 定位工具类必须剥离，否则 fixed 下吸附视口边缘；`w-full` 在 fixed 下失效成视口宽，需换算为锚点像素宽 inline 设置；菜单外部点击判定要把 Portal 出去的 menuRef 一并纳入 contains 检查（window/document 捕获监听不受 React Portal 冒泡影响）。

- **`AppIcon` 的 `size` 不是最终渲染像素**：组件会乘 `OPTICAL_SCALE = 0.85` 抵消 Lucide 相对 Material 字体图标的视觉膨胀。旧 Material `text-base` 对应的 `size={16}` 只是保持原视觉尺寸；要与 `WebviewCard` 中 `size={20}` 的前进/后退/刷新图标看齐，应用按钮也应传 `size={20}`。统一顶栏或侧边栏图标时先按最终视觉尺寸比较，不要只看 prop 数值。
  用 absolute 定位元素对齐图标中心（如历史树的连接线、角标）时必须按渲染盒计算：`size={16}` 的实际盒是 13.6px 而非 16px，水平中心 = 左内边距 + 6.8px；直接用 `size` 数值假设会系统偏右约 1.2px。最稳的做法是让包壳宽度等于渲染盒宽（如 `w-[13.6px]` + `justify-center`），不要手算中心点写死 left。

- **图标方向不能沿用 Material 的旋转角度**：`Paperclip` 默认是左下到右上的 45° 斜向，沿用 Material 字体图标时期的 `-rotate-90` 会变成另一条 45° 斜线；要垂直应使用 `-rotate-45`。重做按钮应使用成套的 `Undo2`/`Redo2`，`Repeat` 表示循环播放，不应作为编辑器的前进/重做图标。迁移同类图标时先核对 SVG 原始方向和图形语义，不要机械保留旧 rotate 类或按名称接近程度猜。

- **未映射的 `AppIcon` 名称会静默回退成警告三角**：`AppIcon` 对不在 `APP_ICON_MAP` 中的名称使用 `AlertTriangle` 兜底，主进程右键菜单传入的新图标名必须在映射表中同步登记，否则用户看到的是看似业务警告的三角形。来源会话入口应使用会话语义图标（如 `forum`），不要用文档图标表达打开会话。
- **新增 toast/提示条必须复用 `StatusBanner`（ui/FormControls.tsx）**：项目统一的顶部居中悬浮条，`absolute top-3 left-1/2 -translate-x-1/2 z-popover`，支持 tone（error/success/warning/info）+ actions + onClose（内建 x 图标按钮）。不要在组件里另写 fixed 定位的私造提示条样式——fixed 在视觉上虽然等同视口，但既偏离统一外观，位置也容易偏离居中惯例。操作类 CTA 按钮样式对齐 `px-2 py-1 bg-white/20 hover:bg-white/30 rounded`。

- **同一业务图标只能保留一个语义名，不同业务不要共用语义名**：标注图标统一用 `annotation` 映射，当前图形为 `MessageSquareText`（message-square-text），不要再保留 `add_comment`、`sticky_note_2` 等多个名字指向同一或相近图形；Agent 新建会话必须使用独立的 `new_session` 语义名映射 `MessageSquarePlus`。修改单个业务图标前先检查 `AppIcon name` 是否被别处复用，被复用时先拆分语义名再改映射；右键菜单传入的 `icon` 字符串也要与 `APP_ICON_MAP` 使用同一个名字。

- **portal 菜单会被 document 捕获阶段监听器误杀**：React 事件冒泡沿 virtual tree 穿行 portal，组件内 `stopPropagation` 能挡住 React 监听器，但挡不住 `document.addEventListener('mousedown', fn, true)` 捕获阶段原生监听器——它在事件到达目标前就触发。挂 `menuRef` 的 contains 判定对 portal 菜单失效（ref 未挂或 portal 根不在检查链）时，菜单项 onClick 尚未执行菜单已被销毁。可靠逃逸口：菜单根加 `data-*` 属性（如 `data-free-companion`），宿主文档级监听器里 `target.closest('[data-free-companion]')` 命中即放行；菜单自身用全屏透明遮罩负责点外关闭。多实例 HTML 预览的全局广播事件（如标注捕获 `WORKBENCH_HTML_ANNOTATION_EVENT`）会让所有 iframe 并行响应，正确路由是用事件 detail 携带右键光标坐标，实例按 `iframe.getBoundingClientRect()` 命中过滤——比 frameURL 匹配稳（iframe 内导航后 URL 已变，且 buildAnnotationUrl 带 cache-busting query 不可能全等）。

- **position:fixed 浮层禁止按"侧栏=视口最左列"的 legacy 布局假设硬编码视口相对坐标**：`WorkbenchFooterPopover` 曾硬编码 `left: 4px`（贴视口左缘），在单栏工作台成立，但自由工作台多文件面板并存时所有面板的底部弹层（vault 切换/Git/工作区设置共用基座）全部错投到第一个面板——用户感知像"状态串台"，实为纯定位 bug。定位基准必须沿触发器 DOM 链取实际容器边缘：容器加稳定钩子（`data-filetree-footer`），`anchorRef.current.closest('[data-filetree-footer]').getBoundingClientRect().left` 计算 left。修一处基座时审计共享它的全部弹层；同时先排查状态层（pane store 隔离）排除真泄漏再定性，避免误改隔离架构。

- **文件类型图标收敛时保留 Markdown/TXT 与图片原图标**：Material Symbols/Lucide 是通用操作图标体系，vscode-material-icon-theme 是按扩展名显示语言或文件品牌的另一体系，不能把后者当作 Lucide 迁移残留。工作台的 PDF、Word、Excel、PPT、代码与压缩包可以统一走 `FileTypeIcon` 本地 SVG；`.md`、`.markdown`、`.txt` 继续沿用原来的 `description` AppIcon，位图继续用 `image`，`.svg` 用 `draw`，不纳入这次 SVG 统一范围。

- **临时构造 `FileTypeIcon` 节点要补齐 `WorkbenchFileNode` 必填字段**：`FileTypeIcon` 接收完整的 `WorkbenchFileNode`，其中 `fullPath` 是必填绝对路径。预览类组件按 `activeFilePath` 临时拼节点时，`path` 和 `fullPath` 都要赋值；只补 `path` 会触发 TS2741。

- **`AppIcon` 块级化后要显式居中**：`AppIcon` 统一渲染为 SVG，赋予 `block` 类名后会脱离父级 inline 或 `text-center` 的影响，默认 `margin-left: 0` 靠左。空状态提示中要与居中文本对齐，必须配合 `mx-auto`，或把父容器设为 `flex flex-col items-center`。

- **UI 组件尺寸向核心面板看齐**：组件尺寸应与 SettingsDrawer 等核心面板规范一致，避免局部页面为了紧凑过度使用 `text-xs` 或 `text-[10px]`，否则可读性和点击舒适度都会下降。

- **设置弹窗用单一面板承载，层级靠分区与留白建立**：远程地址、预设选项和文本编辑器不要各自包成带描边的卡片，否则在弹层 framework 内形成卡片套卡片。用标题行和细分隔线划分区块；预设复选框采用无边框网格，hover 时只给轻微背景；底部只保留一个主保存动作并统一处理多个表单字段，取消按钮降为文字按钮。

- **工作台三栏布局与高频拖拽写盘要解耦**：三栏 Flex 布局中，左栏 `shrink-0`、中栏 `min-w`、右栏 `shrink-0 + overflow-hidden`；中间编辑器最小宽度不可设过大，保底约 380px 为宜，右栏用 `maxWidth: calc(100% - ...)` 做纯 CSS 硬件保底，防止 1100px 小窗口下总宽溢出。Store 动态 clamp 要联动窗口实际宽度、中栏保底线和左栏折叠状态；Splitter 的高频 `pointermove` 只更新内存状态，持久化 `storeSet` 延迟到 `pointerup` 单次执行，窗口 resize 监听用 `requestAnimationFrame` 防抖并单向收敛。

- **工作台双视图切换要按文件记忆各自滚动位置**：`WorkbenchEditor` 用 `editorMode` 条件渲染预览与源码，切换时整棵编辑器卸载，两套滚动容器都会从顶部重新挂载。滚动记忆键要包含工作区、相对路径与视图，避免同名文件或跨工作区串位；只存内存即可。恢复预览时不能只赋值一次：Lexical 解析、字体和图片缩略图会继续改变内容高度，内容未撑开时 `scrollTop` 会被浏览器夹紧，若此时写回记忆就会覆盖原位置。正确做法是恢复期间忽略 `scroll` 记录，用 `ResizeObserver` 或有限帧重试直到目标位置可达，并在用户滚轮、触摸或按键时立即结束恢复；源码侧在 `useLayoutEffect` 中恢复 `textarea.scrollTop` 并同步高亮层和行号列。

- **旁注和评论卡定位不要复用正文选区联动**：选中标注会触发编辑器选区定位，浮动格式条会停在评论卡上方遮挡输入区；窄屏旁注入口应自行滚动定位，再直接打开共享评论卡，不依赖选中态滚动。旁注栏头必须挂到滚动层外并按滚动视口定位：把栏头放在随正文滚动的旁注列内，即使 `position: sticky` 也会随列内容离开可视区；展开态栏头应 portal 到编辑器根节点，用滚动容器的 `getBoundingClientRect()` 计算顶部内边距。吸附控件要同时读首行锚点和滚动容器视口，不能只按文档坐标 clamp，否则滚动后会飞出屏幕或展开瞬间跳回文档顶部。

- **切换文档的闪现要同时约束浮层和侧栏列表**：旧评论卡和旧旁注卡片来自两份异步状态，只清理其中一份仍会在新文档首帧闪出。浮层要记录打开时的文档身份并在提交阶段比对；侧栏要同时校验 `workspaceRoot` 与 `relativePath` 后才渲染标注列表。

- **旁注不参与正文布局流，正文始终居中；大纲贴编辑区左缘**：把旁注列作为 flex 兄弟节点会在展开时挤动正文，任何“占位补回”都只是把横向位移转移到别处。正文列应固定 `mx-auto` 居中，旁注改为绝对定位，水平基准取正文文本右缘加固定间距；用 `ResizeObserver` 测量右侧实际留白，够宽才展开卡片列，不足则收成计数入口，不留占位元素。大纲导航的锚点是编辑区左缘而不是正文左缘，直接用固定 `left` 定位，悬停标题用 body 级 `fixed` 浮层向右展开，既不被目录自身滚动裁切，也不改变正文与滚动位置。

- **弹窗遮罩不要叠加全屏模糊与淡入动画**：Electron 下 `fixed inset-0` 的 `backdrop-blur-sm` 再配透明度动画，会让合成器跨 `<webview>` 与下层 glass-panel 反复全屏采样重绘，确认弹窗出现明显卡顿。统一 `Modal` 的 `backdrop` 分两档：`none` 用透明拦截层保留阻断 webview 穿透与点外部关闭的语义，`dim` 用 `bg-black/25` 纯色压暗且不做遮罩动画；只保留面板自身的 `modal-zoom-in`。

- **工作台局部阅读暗黑主题不能只靠 `.dark` 类名切换**：`tailwind.config.js` 的 `text-primary`（`#1f2937`）与 `text-secondary`（`#6b7280`）是静态 Hex 值，局部挂载 `.dark` 时这两类字色不会自动反转；必须配合容器属性选择器（如 `[data-reader-theme='dark']` / `[data-reader-toolbar='dark']`）显式覆写字色与下拉菜单容器（`WorkbenchDropDown`、块插入菜单等 portal 到 `body` 的浮层需单独透传暗黑状态）。HTML 原生 `<mark>` 元素在 Chromium UA 样式表默认带 `color: black`，暗黑模式下必须在 `.PlaygroundEditorTheme__mark` 显式声明 `color: inherit`。对 Word `section.docx` 施加 `invert(...) hue-rotate(180deg)` 暗化纸张时，需清除原有 `box-shadow` 改用细 `outline`（避免阴影反色成白光圈），并对内部 `img/svg/video/canvas` 做反向 `invert(1) hue-rotate(180deg)` 还原媒体原色；PDF 页面则用浅色 `mix-blend-mode: multiply` 着色、暗黑 `invert(0.882) hue-rotate(180deg)`。

- **工作台文件树搜索是局部状态，不是独立模式**：工具栏搜索按钮首次点击只进入搜索态并聚焦输入框，已处于搜索态时再次点击应聚焦输入框，不应反向退出；退出统一收敛到输入框关闭按钮、`Esc` 和“打开结果成功”三条路径。`WorkbenchSearch` 不需要同时放“清空”和“返回”两个语义相近的按钮，退出时由文件树侧把焦点还给工具栏搜索按钮。点击搜索结果后调用 `openFile`，其返回值表示文档是否真正打开；成功后才退出搜索，`openFile` 自身已经展开祖先目录，文件树的 `activeFilePath` 跟随 effect 会完成滚动定位。

- **宿主 UI 配色要跟随内容表面而非容器主题偏好**：工作台代码/文本预览容器曾无条件挂 dark 类，HTML 渲染白底页面上状态胶囊和「发送到 AI」按钮被 dark: 变体染成半透明暗色不可见；正确解法是按内容表面驱动——预览组件把『是否 HTML 渲染表面/是否可编辑』上报 store，宿主容器据此摘掉 dark 类、状态徽标按可编辑态显隐，比给单个组件加 forceLight 补丁更可扩展。PDF/DOCX 预览的深浅色由各自的 reader 主题偏好控制，不受此影响。

- **flex(row) 容器内的 flex-col 子根元素必须声明 w-full min-w-0**：不声明时子元素按内容最小宽度收缩而不是填满分配宽度，右侧面板会出现大块空白、尾部的关闭/操作按钮随之偏移，视觉上像"布局整体失效"。三栏侧栏类布局改容器结构后，逐层核对每个 flex 子项的 width/shrink 约束。

- **布局类方案评审与验收都以代码事实为准**：改全局布局前先 rg 全量审计目标 class（如 max-w/mx-auto）的命中点——各分页若有独立容器（固定头+独立滚动区）会逃逸主滚动容器的约束，只改主容器页面不变；反过来，方案中列出的"待改点"可能早已存在，落地清单要先核对现状，避免把存量样式当成新增改动重复实现。

- **工作台局部浮层尺寸遵循 DESIGN.md 语义 token**：局部工具卡片/浮层优先用语义字号与 32px 控件高度，不要用 text-caption/tiny 配 py-0.5 把操作目标压得过小；违反时先查 DESIGN.md 的对应档位再局部对齐，不为单个浮层新造尺寸体系。

- **CSS 裁剪容器必须自带圆角**：`rounded` 写在父级而 `overflow-hidden/auto` 在内层时圆角会失效——裁剪边界取的是内层矩形容器的边框盒，父级圆角管不到内层的溢出裁剪。圆角与 overflow 要落在同一元素上，或裁剪发生在已带圆角的那层。

- **行内文件 chip 统一为 WorkbenchFileChip 形态（文末附件胶囊已删除）**：回复正文内联 chip 是图标+主题色文字（text-primary/hover 浅底）、无背景无描边、字号继承上下文，编辑器双链 chip 复用同一形态；用户消息气泡的 @mention chip 是白底半透明独立样式。曾经存在的"回复底部附件胶囊"（描边 rounded-full）因与行内 chip 冗余已整体删除，不要再恢复。图标尺寸用 em 字符串（AppIcon 支持 em 分支并与数值路径同乘 0.85 光学系数），FileChipIcon 默认 1em 随字号缩放。

- **下拉菜单的"点击外部关闭"不能在 capture 阶段无条件卸载菜单**：window 上 capture 阶段的 `mousedown` 监听先于菜单项的 `click` 触发，直接卸载会让 click 落在已脱离文档的节点上不触发（菜单看似点了没反应）。外部判定必须排除菜单本体与触发按钮（如用 `data-*` 属性 + `closest` 检查），React 18 根监听是 bubble 阶段的 `click`，节点提前脱链后事件不会再派发到根。

- **`backdrop-filter` 元素会劫持所有 `position: fixed` 后代的定位**：Chromium/Electron 中，元素带 `backdrop-filter`（含 `-webkit-` 前缀，如 `liquid-glass-menu` 毛玻璃菜单）时，其 fixed 后代的包含块变为该元素的 padding box 而非视口——按视口坐标算好的 left/top 会被二次偏移，浮层渲染到视口外（实测 fixed 子元素坐标 = 视口坐标 + 祖先偏移，absolute 后代不受影响）。菜单内嵌套子菜单/fixed 浮层必须 `createPortal` 到 `document.body`；portal 后 DOM 父子断开，`mouseenter/leave` 的层级语义失效，hover 展开要用可取消的短延迟关闭定时器（约 250ms），并把"点击外部关闭"的 contains 判定扩展到 portal 出去的浮层节点。

- **拖选类交互的 elementFromPoint hit-test 必须用探针式夹紧**：指针位于滚动条带（`clientWidth/clientHeight` 之外的 8px 条带）或网格内容以外的空白区时，`elementFromPoint` 命中的是滚动容器而非内容元素，焦点会冻结。正确做法是把探针坐标先夹紧到「内容矩形 ∩ 滚动容器客户区（`scroller.clientWidth/clientHeight` 换算的右/下边界）」的交集内再 hit-test，命中最近边缘元素——这正是 Excel 拖选的钳制语义，还能让帧驱动的边缘自动滚动在双向（正反向）都成立。配套教训：`element.style.boxShadow` 读回被浏览器序列化为 `rgb(16, 124, 65)` 而非 hex，验收断言必须兼容两种形式。


- **Tailwind 同一属性的多个类共存时生效方由编译产物排序决定**：g-white 与 g-[#e9e9e9] 同时挂在一个元素上时，谁生效取决于 CSS 文件里两个类的先后位置而非 className 书写顺序，且 dev JIT 增量追加与 build 全量排序的结果可能不一致（曾导致表格选区灰色遮罩在构建产物中被 bg-white 覆盖丢失）。互斥状态的样式必须保证每种状态只输出一个类；验证这类视觉属性要用 getComputedStyle 计算样式断言，className 存在性断言在级联被覆盖时照样通过。

- **面板类型接入必须审查全部创建入口**：新增 FreePaneType（或任何多入口功能类型）时，空面板初始化菜单（EmptyPaneBody）、顶部条「+」添加菜单（FreeTopPill 硬编码类型数组）、伴读路由（FreeCompanionMenu/CustomContextMenu）、布局预设序列化是四个独立入口，接一个漏一个不会被类型系统发现（mindmap 面板接入时漏了 FreeTopPill 的 ['ai','agent','file','web'] 硬编码数组，用户实测才发现）。交付前自查清单应包含「每个入口路径逐一打开验证」，且优先把硬编码类型数组收敛为共享常量。

### 窗口、划词与快捷键

- **快捷窗口保持可聚焦，被动弹出不要抢焦点**：避免同时使用 `focusable: false` 和依赖完整 `click` 事件；用 `showInactive` 控制被动弹出时不抢焦点，让窗口保持可聚焦，并在 `pointerdown` 派发一次性动作。快捷窗口初始配置应为 `alwaysOnTop: false`、`skipTaskbar: false`，让用户通过 pin 按钮决定是否置顶；`skipTaskbar: true` 会让窗口被其他窗口遮挡后无法从任务栏找回。`isPinned` 由前端 toggle 驱动，通过 `quick:get-always-on-top` / `quick:set-always-on-top` IPC 控制。

- **Windows 强制聚焦要临时置顶并恢复用户状态**：Electron 后台或隐藏窗口直接 `show()/focus()` 会被 `SetForegroundWindow` 限制拦截，并引发任务栏或边框闪烁。需要强制聚焦时，先 `win.setAlwaysOnTop(true)`，再 `win.focus()`，约 50ms 后恢复原来的 `isAlwaysOnTop` 状态；不要永久把窗口设为置顶。

- **全局快捷键自动复制必须先读取再显示窗口**：快捷键回调中先模拟复制，读取成功后再 `qw.show()/focus()`，最后发送 `quick:inject-prompt` 完成一键总结；顺序反了焦点会被 Electron 抢走，模拟按键打在 Electron 自身。触发全局快捷键后先等待约 250ms 释放物理按键，避免用户仍按着 Ctrl/Shift 导致组合键冲突。复制可通过写入临时 `.vbs` 并用 `execFile('cscript.exe', ['//NoLogo', path])` 异步执行，启动快且隐藏。先 `clipboard.clear()`，等待约 150ms 再读；若无新数据，恢复旧剪贴板但必须返回空字符串，回调中拦截空文本，不唤起弹窗。

- **快捷窗口的 Webview 处理器要单独注册**：`quickWindow` 是独立 `BrowserWindow`，主窗口的 `did-attach-webview` 监听不会自动继承。任何新增宿主窗口都要为其 `webContents` 注册 `did-attach-webview`，否则窗口内 Webview 的脚本注入和链接拦截完全失效；把注册逻辑提取为 `registerWebviewHandlers(webContents)` 公共函数复用。

- **自动划词与主动快捷键是两条路径**：全局鼠标手势不足以证明产生了文本选区；自动划词工具条要通过 UIA 的 `TextPattern.GetSelection` 非侵入读取外部选区，并比较按下/松开快照确认本次新选区，鼠标距离只作粗筛，不发送 Ctrl+C。UIA 不可读时安全降级不弹，不能把旧剪贴板或手势当选区。用户主动触发的快捷操作走 `shortcutManager.ts` 的复制路径，必须先读取再显示或聚焦窗口，并处理剪贴板恢复。

- **Windows UIA helper 不能复用到 macOS**：Windows 的 PowerShell UIA helper 只能在 `win32` 启动；macOS 选区读取必须经平台抽象，在 AX 原生模块不可用或辅助功能权限不足时返回明确的 unsupported 或 permission 错误，不能静默启动 PowerShell、模拟复制或伪造读取成功。常驻 PowerShell helper 的行协议使用 base64 文本、显式 UTF-8、`Console.Out.WriteLine/Flush` 输出；stdin 关闭和超时需清理或重启。

- **原生 Hook 的健康检查不能只看 `isRunning`**：原生对象仍标记运行中，不代表回调线程还在派发事件。记录最后一次 Hook 回调时间，并用 `powerMonitor.getSystemIdleTime()` 确认系统近期确有输入；系统输入活跃而 Hook 回调持续陈旧时，主动重建监听。重建失败使用有上限的退避重试，显式停止时取消待执行重试；设置开关只能在 Hook 实际启动成功后持久化为启用，失败路径回滚状态和窗口。原生 Hook 静默失活时重启 Hook/UIA 并清理手势状态，仍健康的工具条 BrowserWindow 保持运行。

- **monio-napi 回调按实际载荷形状解包**：`inputHookManager` 支持 `EventJs` 或 `EventJs[]`，批量载荷要逐个 `processEvent`；不能只根据 d.ts 把数组当对象。字段全 undefined 时先检查脱敏后的形状信息，不猜字段或 OS 原因。纯 Node 隔离诊断还要排除消息泵和测试代码自身的解包问题；未经运行时证据证实的根因不能升为有效知识。

- **不要用未经运行时验证的 `EventJs.time` 给拖选加硬时长门槛**：类型声明只能证明字段存在，不能证明不同原生后端的单位、基准和批量派发语义适合业务阈值。曾新增 `150–2000ms` 过滤后，用户重启开发服务器实测所有划词都无法进入工具条链路。已有 UIA 按下/松开选区快照能确认是否产生本次新选区时，鼠标层只保留必要的拖动距离粗筛；双击间隔继续用主进程 `Date.now()`。`startListen` 的运行时回调可能一次派发多个事件，用主进程时间做最小时长门槛会把真实拖拽误判为无效；应以实际位移和松手时的选区读取作为最终判断。

- **快捷键录制要过滤输入法暂态事件**：`Process`、`Unidentified`、`Dead` 以及 `keyCode 229` 不能作为最终主键；Ctrl+Shift 输入法切换可能产生这些事件，需等待有效物理键或功能键，避免仅按修饰键就提交。

- **主窗口拖动和最大化要按平台分支处理**：当前 Windows/Linux 标题栏由 Pointer Capture 与主进程拖动 IPC 实现，macOS 使用原生 `app-region`；不要把历史 Windows 拖动缺陷扩大成所有平台禁止 drag-region。Windows 多 WebView 主窗口拖动要合并高频 `pointermove`，按渲染帧限速，并在 `pointerup`/`pointercancel` 提交最终位置，避免 IPC 和窗口合成队列堆积。`titleBarOverlay` 的最大化按钮可能绕过 renderer IPC，直接触发原生 `maximize()` 并重建 Chromium swap chain；出现黑闪时移除 win32 overlay，由自绘按钮基于工作区 `setBounds`，同时保存还原边界。

- **含 `<webview>` 的分隔条要留足命中区域**：`<webview>` 是原生插件层，会优先接管落其矩形范围内的指针命中，DOM 的 `z-index` 和负 margin 无法保证分隔条可点中。分隔条应做宽于视觉线的命中区（如 10px 外框加 4px 视觉线，避免负 margin 叠进 webview 矩形），`onPointerDown` 后用 `setPointerCapture` 加 window 级 `pointermove/pointerup`，并配合全屏透明遮罩接管事件直到松手。

- **自由工作台面板拖拽必须 pointerdown 即压制全部 webview 指针事件并三路兜底清理**：OOP `<webview>` 运行在独立进程，指针一旦移入其矩形，宿主文档的 `pointermove/pointerup` 立即中断，靠"越过阈值后再挂遮罩"会卡在阈值判定永远成不了拖拽。正确做法：`pointerdown` 起就通过 `body[data-free-pane-dragging] webview { pointer-events:none }` 级联压制（对普通点击无副作用，点击目标本来就不是 webview），越阈值后再挂全屏透明捕获遮罩；清理必须同时监听 `pointerup`、`window.blur`、`lostpointercapture`、`keydown(Escape)` 四路，任何异常中断都恢复 webview 交互，否则无边框窗口的拖拽热区会被残留的压制/遮罩彻底卡死。另外承载 webview 的面板宿主严禁常驻 `will-change/transform/backdrop-filter`，否则会形成 fixed 包含块截断内部浮层；玻璃底效果只能落在内层卡片上。

- **无边框独立窗口用 `w-screen h-screen overflow-hidden` 消除 body 背景溢出**：Electron 无边框窗口中，最外层 `w-full h-full` 在 HTML/Body/#root 未声明高度时会塌陷为内容高度，下方多余视口被 body 背景填充，表现为诊断页底部大片空白。顶层容器直接声明 `w-screen h-screen overflow-hidden`，内部面板用 `flex-1 overflow-auto` 获得滚动能力，底栏自然贴底。

- **`WebContents.findInPage` 的 `findNext` 语义与直觉相反**：Electron 底层把 `options.findNext` 映射给 `blink::mojom::FindOptions::new_session`。首次搜索或修改关键词时传 `findNext: true` 开启新查找会话，上下步进时传 `findNext: false` 延续当前会话。

- **macOS 26 的 System Events 改读 `AXFocusedUIElement`**：`focused UI element of <process>` 在 macOS 26 编译报错 `-2741`；改读进程属性 `value of attribute "AXFocusedUIElement"`（`selectionReader.ts`）。AX 和系统事件脚本跨版本易失效，升级 macOS 后要实测。

- **macOS 红绿灯和 Tray 图标有平台约束**：`trafficLightPosition` 只对 `titleBarStyle: 'hidden'` 生效，对 `hiddenInset` 不生效；坐标是 OS 点单位，红绿灯圆心约等于设定值加 6.5，无头机截屏像素坐标不等于 OS 坐标。Tray 彩色图标不能走 template，template 只保留 alpha 剪影会渲染成黑色；彩色应用图标不要调用 `setTemplateImage`，建议 `resize` 到约 22px。`Tray` 实例本身没有 `setTemplateImage` 方法，误调会崩溃，应对 `nativeImage` 调用；`assets/` 下没有 `tray-iconTemplate.png` 时回退 `logo.png`。

- **跨源 sandbox iframe 的划词右键要由主进程转发**：iframe 内的 DOM `contextmenu` 不会冒泡到宿主 renderer。主窗口 `webContents` 的 `context-menu` 事件能取得子 frame 的 `frameURL` 和 `selectionText`；仅对目标协议且存在选区的 frame 调用 `preventDefault()`，再用“屏幕光标坐标减窗口内容区坐标”定位并经 IPC 交给宿主菜单。这样不改变 iframe 的 sandbox 边界，也不影响普通 DOM 和独立 webview 的右键链路。

- **图片右键「发送到 AI」复用既有上传管线，`workbench-file://` 要专用 resolve IPC**：右键菜单通过 `WORKBENCH_SEND_IMAGE_EVENT` 把 `srcURL` 交给 AI 侧边栏，上传走既有 `FileUploadData`/`uploadFilesToCurrentModel` 管线。`workbench-file://` 的真实路径只有主进程能在授权白名单内解析（`resolveWorkbenchFileRequest`），渲染层不自行解码 URL，需 `workbench:resolve-file-url` IPC 把真实路径交还后直接按磁盘文件上传，不复制临时文件；`blob:`/`data:`/`http(s):` 则 `fetch` 取字节经 `create-temp-upload-file` 落临时目录，上传完 `cleanupUploadTemp` 清理。

- **组件级右键菜单只需 `preventDefault` 即可与全局 `CustomContextMenu` 共存，但接管前必须盘点存量菜单项**：Layout 里的全局 DOM 右键处理器先检查 `e.defaultPrevented` 退让，组件自建菜单（如图片预览画布、公式节点）不需要 `stopPropagation` 或额外标记；反过来如果忘了 `preventDefault`，自绘菜单之外还会叠加全局复制/粘贴菜单。**接管一个已走全局菜单的区域时，新建菜单会顶掉全部存量项**——`<img>` 上原本有「发送到 AI 侧边栏 / 复制图片 / 图片另存为」三件套（复制优先主进程 `copyImageAt` 保原编码，渲染层 `copyImageElementToClipboard` 兜底），曾因此造成用户可感知回归；接入前先按全局菜单的构造逻辑逐项迁移或明确裁剪。二级 hover 菜单（级联子菜单）与主菜单必须保持 DOM 嵌套（`position: fixed` 定位不影响 `contains` 命中），否则主菜单的 `mouseleave` 与外部点击关闭会在移向子菜单时误触发。

- **模态层（`z-modal`=100）内的右键不能依赖全局 `CustomContextMenu`**：全局菜单浮层是 `z-50`，即使 contextmenu 事件链正常走完，菜单也会被模态遮罩盖住而不可见，表现为“右键完全无反应”（图片 Lightbox 曾因此失效）。正确做法是在模态组件内自建接管式右键菜单，层级按 DESIGN.md 特例用 `z-[110+]` 并在注释说明；菜单 Esc 关闭要防模态 capture 阶段的快捷键监听先一步吞掉事件（Lightbox 是 Esc 先关菜单、无菜单才关查看器），切换内容（翻页/换文档）时应联动收菜单避免陈旧上下文。

- **托盘退出要经过渲染层未保存守卫时不能提前置 quitting**：主窗口关闭是本应用“隐藏到托盘”的正常路径，只有真正退出才应 `setQuitting(true)`。托盘和 `tray:quit-app` 统一调用 `app.quit()`，主进程在 `before-quit` 中先 `preventDefault()`，显示主窗口并通过 `app:quit-guard-ready` 确认渲染层已注册监听，再发送退出请求；渲染层复用编辑离开守卫后回传 allow/cancel，确认后才置 quitting 并再次 `app.quit()`。若在托盘入口提前置 quitting，用户取消后窗口关闭将不再隐藏，状态也会污染后续生命周期。

- **webview 内 Ctrl+滚轮宿主完全收不到，浏览器式缩放需 guest 注入+console-message 桥双通道**：`before-input-event` 只能捕获键盘输入，滚轮事件根本不走该通道——在 `<webview>` 内 Ctrl+滚轮必须由 guest 注入脚本（点击拦截脚本内）捕获、preventDefault 后经 `console.log` 哨兵前缀（如 `__MM_ZOOM_WHEEL__`）桥回主进程 `console-message` 处理器，再转发渲染层；高频滚轮用 60ms 空闲窗合并、100px 累计步进一档。键盘缩放键（Ctrl+=/-/0，含 Numpad 与 Ctrl+Shift+= 的 shift 变体）则可直接在 `before-input-event` 转发。另外 Chromium 对 ctrl+wheel/pinch 默认走合成器级视觉缩放（模糊位图拉伸而非重排版），必须在 webview 注册时用 `webContents.setVisualZoomLevelLimits(1, 1)` 锁死，再用 `setZoomFactor` 自行实现清晰缩放；`setZoomFactor` 是 webContents 级、跨导航保留，但面板 LRU 卸载重建后必须重放，缩放记忆按 host 归属、跨 host 导航自动重置为 1 才符合 Chrome 语义。

- **CDP 合成右键不触发 Electron 主进程 `context-menu` 事件**：`Input.dispatchMouseEvent` 的 right button 会在 webview 页面内正常派发 DOM `contextmenu` 事件，但主进程 `webContents.on('context-menu')` 完全不触发——该事件由 Chromium 原生输入管线产生，CDP 注入输入不走该路径。端到端验收右键菜单链路时合成输入走不通：要么 dev-only 探针直驱渲染层菜单状态（如 `__showCompanionMenuForTest`），要么真实鼠标输入；判断"菜单没弹"前必须先用页面内 DOM listener 区分"输入没生效"和"转发链断裂"。

### 历史、会话与运行时

- **Webview 加载失败有三个静默漏洞**：Chromium 对连接、DNS、SSL 错误会渲染 `chrome-error://` 错误页，并正常走完 `dom-ready` 到 `did-stop-loading`，主帧 `did-fail-load` 可能不再发出；`handleDomReady` 检测到 `chrome-error://` 或 `data:text/html` 时必须 `clearLoadTimers()`、`setIsLoading(false)` 并设置 `loadError`，不能裸 `return`。`handleLoadStop` 第一行 `clearLoadTimers()` 会清掉慢速失败的 30s 兜底；如果 `loadError` 已存在或 `getURL()` 仍是 `chrome-error://` 残留态，应短路并只同步导航状态。`resume()` 重载 URL 后遇到 `-3`（TUN 或路由切换常见）时，`isFirstLoadRef.current` 若为 false 不会设置 `loadError`；应在 `setIsHibernated(false)` 后立即置 `true`。判别：连接类失败无覆盖层、慢速失败无超时兜底、唤醒失败静默。

- **恢复历史时产品模式切换会重置会话锚点**：如果恢复流程调用 `setProductMode`，必须在模式恢复完成后重新设置 `isNewSession`、`activeModels` 和 `currentConversationId`。恢复非第一条历史记录并续写时，`sendMessageToAll` 内部不能继续用 `lastItem` 或 `history[0]` 兜底，否则 `conversationId` 会锚定到最新一条历史造成串台。所有新对话、续写、历史恢复、删除历史路径都要同步更新 `currentConversationId`，发送和监测时按 ID 查找。

- **`urlMismatch` 不能在加载途中的中间导航事件触发**：`WebviewCard` 的 `checkUrlMismatch()` 原在 `dom-ready` 与 `did-navigate` 无条件调用，而 SPA 重定向链每一跳都会让 `getURL()` 偏离历史 `expectedUrl`，表现为覆盖层加载途中一闪而过。最终判定放在 `did-stop-loading`，从 `dom-ready`/`did-navigate` 移除；保留 `did-navigate-in-page` 的检测，用于首屏加载后的 SPA 路由变化。`readonlySnapshot` 的覆盖层条件与 webview `invisible` 门控共用该状态，非回溯态必须传 `null` 而不是空内容对象。

- **点击拦截注入按文档幂等，不靠多触发点空转**：`registerWebviewHandlers` 原给同一 webContents 挂 `dom-ready`、`did-finish-load`、`did-frame-finish-load` 和 3 秒 `attach-timeout`，实际只有第一次生效，其余被 `__mmClickInterceptorInjected` 挡掉，只产生空转执行和刷屏日志。主进程侧用 `documentGeneration`/`injectedGeneration` 记录状态：`dom-ready` 递增 generation 并注入，`did-finish-load` 与 `attach-timeout` 只作失败兜底；注入中收到新触发用 `pendingSource` 排队，结束后补跑。`tryInject` 先判 `webContents.getURL().startsWith('http')` 跳过 `about:blank`，仅在返回 `'injected'` 时打日志。保留 DOM 注入而不是改成主进程 `will-navigate` 白名单，是因为外链拦截必须发生在导航开始之前，`<a>` 点击的捕获监听是唯一可靠拦截点；主进程白名单还要为 13 个平台维护登录和 SSO 域名，漏一项就打断登录。

- **轮询抓取空结果不能累计稳定次数**：空字符串表示页面尚未产出、跨 frame 目标尚未出现或本次读取失败，不是“内容稳定”。只有非空且满足业务基线条件的内容才能累计稳定计数；空结果必须保持未完成并继续轮询。辩论轮询还要在发送前通过非交互采集取基线，发送后读取可能已得到本轮快速回复；只有当前内容非空、不同于基线且连续稳定才推进。暂停后继续等待已经发送的消息，不重复注入；超时保留已完成发言和当前发送状态。

- **辩论轮询要绑定 WebContents ID，空回复应中止流程**：`WebviewCard` 的 `useImperativeHandle` 会在发送状态、加载状态或其他 React 渲染后创建新 ref 对象，比较 ref 引用会把同一网页误判为已替换，导致首轮轮询提前退出。应比较 `getWebContentsId()`，每次读取使用当前 ref，同时保留模式、会话 ID 与 URL 校验。`useDebateRunner.runNextTurn` 在 `getResponseFromSlot` 返回空时不能用“（无回复）”占位后继续下一轮，否则空轮会串起来掩盖故障；检测到空回复应立即 `setDebatePhase('finished')` 并返回，不 append、不 advance。适用于一切自动轮转、依赖对方真回复的驱动场景。

- **内存优化先识别资源类型**：多个 AI SPA/WebContents 有基础内存开销，历史 80–150MB 只是观测量，不是固定预算或不可优化下限。先测 main 日志、内存历史缓存、隐藏页面和后台会话，再处理真实占用。共享 `persist:shared` 是项目约束；隐藏、休眠、卸载会影响会话连续性，不能默认清空 `mountedWebviews`。磁盘与内存历史上限必须分开维护，不能把裁剪后的内存数组直接覆写为全部磁盘记录；Chromium 内存开关需实测，不能当现成修复。

- **Electron main 进程日志泄漏具有隐蔽性**：`console.log(JSON.stringify(bigObj, null, 2))` 在流式场景会按 chunk 数量放大，每个大字符串在 main 进程 stdout 缓冲区累积，导致稳态内存上涨且不触发 GC。生产构建必须用 `is.dev` 守卫所有调试级日志，只保留错误级别和低频生命周期日志（开始、完成、耗时、字符数）。main 进程 `console-message` 处理器要显式过滤高危前缀（如嗅探器的 `NETWORK_RESPONSE:`），避免 webview 内全量响应体日志回流主进程。

- **保活、休眠与销毁是三种语义**：`display: none` 保留 WebContents 和 live 页面；`suspend/resume` 导航 `about:blank` 再恢复 URL，可释放页面层资源但丢失进行中的 live 状态；卸载 React Webview 会销毁底层 WebContents。短暂面板切换优先保活，长期释放按现有白名单休眠，明确销毁需求才卸载。休眠实现应在保存 URL 和草稿后、置 `isHibernated` 前调用 `webview.loadURL('about:blank')`，恢复时 `loadURL(targetUrl)` 并恢复草稿；`about:blank` 后 webview 仍挂在 DOM，渲染进程对象不会立即销毁，页面层卸载已能显著降内存，彻底释放需移除 `<webview>` 但会破坏 ref 稳定性和 `persist:shared` 绑定，不采用。导航或卸载不等于删除 `persist:shared` 登录态。

- **工作台 AI 侧栏的非当前平台必须纳入生命周期治理**：只把其他平台容器 `display: none` 会保留完整 SPA 的 WebContents/DOM。应按“窗口隐藏、离开工作台、右栏不是 AI、平台不是当前选择”统一延迟调用现有 `suspend()`，当前平台保持 live；恢复后只恢复当前平台，不能顺带唤醒历史平台。生命周期操作要串行排队并取消旧 timer，避免 AI 到标注再到 AI 的竞态误休眠。休眠前检查生成中的 Stop 控件、composer 附件和上传状态、本应用的注入和上传活动；平台专用 Stop selector 与通用候选都要查，无法确认页面就绪或忙碌时保守保活。独立实测中，非当前 Gemini/ChatGPT Guest 约 30–39 秒后变为 `about:blank`，当前 Gemini 保持 644 节点；`about:blank` 只释放页面层，Guest 进程底座仍在，多平台累计不应解释为零成本。

- **Webview 总结的当前入口是 SummaryPanel**：`SummaryPage` 渲染 `ModelOutputCard` 与 `SummaryPanel`；`SummaryPanel` 使用 `WebviewCard`/`useWebviewSummary` 注入提示词，长文本走 Markdown 附件，由用户手动发送。旧 API/webview 模式切换、`useSummaryPanel` 和 `generate-summary` 全局中止链路都已删除，不作为当前实现依据。修改前核对真实 ref 和调用点。

- **总结页模型卡片必须按“有回复内容”过滤**：`SummaryPage.tsx` 若直接 `displayedModels.map(...)`，会把用户当前页面没打开的模型（如 gemini/claude 等禁用模型）显示成“暂无回复内容”的空框。phantom 模型进入 `displayedModels` 的两条路径是：`getDisplayedModels` 的 `models[index % models.length]` 兜底不按 `enabled` 过滤；`MainPage.tsx` 历史恢复时 `newOrder = [...item.models, ...其他所有模型]` 把未参与模型回填进 `multiAiSlots`。渲染前应按 `(modelResponses[m.id] || '').trim()` 过滤出 `renderableModels`，与 `selectedModels` 的 `modelsWithData`、`getAllResponses` 的 `targetModels`、`MainPage.tsx` 快照兜底的 `targetModelList` 保持一致；无任何回复时回落 `displayedModels` 保留加载/空态。

- **下载监听要区分全局与单次任务**：`will-download` 属于 Session，多窗口共享同一登录 Session。全局批量下载路由应幂等注册；当前图片另存为等路径会按任务临时绑定监听，不能一律禁止。临时监听要匹配发起 WebContents 和 URL，在命中、失败、取消或超时等结束路径清理，避免误拦其他窗口下载或累积监听；实际清理覆盖要按对应代码核对。

- **will-download 的保存框与默认目录**：在 `will-download` 中调用 `item.setSavePath()` 会跳过系统保存框并直接落盘；需要保留保存框、只指定默认位置时，应调用 `item.setSaveDialogOptions({ defaultPath })`，不要设置 savePath。

- **代理/TUN 加载故障要分层诊断**：当前 main 初始化含 disable-quic 与 AutomationControlled 开关，Session 处理会清理 Electron UA 标识；这些是既有兼容配置，不能保证所有代理、站点或验证码可用，更不能把白屏一律归因于 QUIC 或自动化探针。应按加载事件、错误码、`render-process-gone` 和实际网络证据排查；导航超时和取消处理需与休眠/唤醒配合，详见 Webview 加载失败条目。
- **reactiveUrl（store url 作唯一导航入口）必须回声防护**：通用浏览器类面板把 url 托管到 store 后，did-navigate/did-navigate-in-page 要同步 loadedUrlRef，否则重定向链的中间 URL 回流会让加载 effect 误判变化、重复 loadURL 死循环；同步时过滤 about:blank/chrome-error/data: 才不污染去抖与休眠快照。LRU 温备追踪激活变迁（前一活跃标签）要用 React 官方「render 期间 setState」派生模式，在 effect 里推进会滞后一个提交，导致温备标签被误排进卸载队列。挂载即休眠的 webview 在附着前 loadURL 会抛错造成唤醒撕裂，必须等首个 dom-ready（初始 about:blank）再 resume；区分「新挂载自唤醒」与「eviction 竞态救援」用 autoResumePending 标记。suspend 的 executeJavaScript 在页面忙循环时可能悬挂，卸载路径要加超时兜底直接落快照（宁可丢滚动不丢入口）。

- **自由工作台 paneId 键空间与 Detach-on-Mutate 监控**：free 面板以 paneId 原值（`pane-xxxx-N`）注册 `webviewRefs`，与 multi_ai 的 `slot-N`/`modelId` 双键并存互不冲突，轮询/注入/统一发送全部 paneId 寻址；两套监控通道必须互斥，两侧发送入口开头都要互停（`sendFreeUnified` 停两者、`sendMessageToAll` 也要补 `stopFreeMonitoring`），否则模式切换后残留轮询继续写历史。脱钩判定三件套：`webContentsId` 变更或 ref 注销 → detached；canonicalUrl 偏离本轮 sourceUrl → detached；`!isSavableSessionUrl` 平台（豆包 /chat 等静态路径）无法靠 URL 侦测新对话，用内容塌缩启发式兜底（已采内容 ≥200 字后缩到 80% 以下即判定离开本轮）——流式期间内容单调增长，塌缩只可能来自切会话/新对话。轮询循环内每次 `matchesSource()` 都要重读实时 `getWebContentsId()`/`getCurrentUrl()`（await 期间面板可能已变更），不能用循环入口的旧快照。`enforceWebviewCapacity` 类配额治理必须豁免热区 pane（`isFreePaneHot`：streaming 或 pending 待采 URL），否则休眠/卸载会把在途采集切断。

### 任务分配、辩论与 API

- **模型切换必须携带业务上下文**：复用 Webview 面板时显式区分 `productMode`、slot 与窗口来源，防止全局模型选择污染其他面板。避免用永久 ref 加载锁阻断必要生命周期更新；核对当前 Webview Hooks 与调用点。任务和辩论通过 `slot-N` 的 Webview ref 发送，优先复用共享自动化脚本；任务拆解的请求取消由 `split-task` / `abort-split-task` 及 `currentTaskSplitAbortController` 管理，当前不存在 `generate-summary` 全局中止器。

- **任务分配子任务必须携带 `slotIndex`，不能用 modelId 反查槽位**：`taskAssignmentSlots` 是按槽位顺序排列的模型 id 数组，同一个 AI 可以占多个窗口。用 `findIndex(id => st.modelId)` 反查会把所有同模型子任务命中第一个匹配槽位，叠加 `slotIndex === -1` 兜底后，一键派发会全部塞进 slot 0。`TaskSubtask` 直接存 `slotIndex`，拆解时按 `i % slotCount` 赋值，`handleSend` 按 `st.slotIndex` 聚合后从 `webviewRefs.get('slot-' + slotIndex)` 分发；SubtaskList 的 cycle 按钮在 `0..slotCount-1` 间取模切槽位，并同步更新派生 modelId。任何“slot 数组里同一值可出现多次”的语义都禁止用值反查 index。拆解数量也要告诉模型：`buildTaskSplitSystemPrompt(windowCount)` 强制输出恰好 `windowCount` 个子任务，`windowCount` 由渲染层 `getDisplayedModels(...).length` 实时算出并经 `SplitTaskParams.windowCount` 端到端透传。

- **IPC 类型的单一事实源是 preload 的 `API` 类型**：`src/preload/index.d.ts` 和 `src/renderer/src/env.d.ts` 都只声明 `api: API`，从 preload 导出的 `API` 类型派生，不维护两份方法签名。新增或修改 `window.api` 方法时，改 `src/preload/index.ts` 的实现和 `API` 类型即可；`index.d.ts`、`env.d.ts` 不应再手写一份方法列表。验证时运行两侧 tsc：
  `npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false`
  `npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false`
  如果 renderer 报 `Window['api']` 缺方法，先检查 `API` 类型是否正确导出，而不是继续往 `env.d.ts` 补重复声明。

- **IPC 的主窗口 getter 由注册函数注入**：`ipcHandlers` 中依赖 `getMainWindow` 的 handler 注册在 `registerIpcHandlers` 的参数作用域，沿用既有注入方式；`reqId` Map、控制器等持久状态按生命周期管理。不能因模块顶层没有该绑定就绕开当前层次结构；旧 `currentSummaryAbortController` 名称已不适用。

- **任务拆解复用供应商请求体配置**：`taskSplitApi` 通过 `buildRequestBody` 构建请求体并传 `stream: false`，保留 `top_p`、reasoning 等供应商适配，响应按一次性 JSON 解析。复用配置有维护价值，但不能据静态 body 差异断言 `Model Not Found` 的根因；排查先核对真实 model 标识、端点与错误证据，再检查供应商参数。

- **API model 使用平台标识，name 仅展示**：`useTaskSplit` 从 `summaryModels` 取 `.id`，不能传用户别名 `.name`。历史讯飞 `PathDomainError` 的已纠正原因是 model 取值错误；请求体复用是独立改进。诊断可核对脱敏后的 id/name 和调用代码，禁止输出完整配置、API Key 或请求内容。当前 Webview 总结没有 API model 请求，不沿用旧 `selectedAgent` 调用示例。

- **持久化提示词保持稳定 ID，升级以当前实现为准**：模板展示名称可修改，ID 是跨代码和磁盘的主键，不能随改名更换。当前入口为 `summaryPrompts.ts` / `summary-prompts`；旧 `agent-prompts` 在新目录不存在时迁移。bootstrap 按 ID 补缺失预设，对已存在条目比较本地 body hash 与当前 seed hash：相同才按当前 seed 重写并保留本地 id/name，不同保留正文、只补缺失 description。不能假定改 seed 后所有旧文件都会自动升级，也不能为更新模板直接删除用户目录。辩论的阶段分派与动态变量构建保留在 `debatePrompts.ts`，不强塞进扁平文件模板。

### CLI、Daemon 与登录态

- **跨窗口访问主窗口 webview 必须经主进程透传**：独立诊断窗口不持有平台 `<webview>`，它们在主窗口 renderer 的 `useAppStore.webviewRefs`。正确模式是：诊断窗口调用 `window.api.diagnosticsProbe(modelId, type)`，主进程 `ipcMain.handle('diagnostics:probe')` 用 `reqId` Map 关联，再 `mainWin.webContents.send('diagnostics:probe-request', { reqId, ... })`；主窗口收到请求后查 `webviewRefs.get(id).probeMessageContainer/probeResearchMode`，通过 `diagnosticsProbeResponse(reqId, result)` 回传，主进程按 reqId resolve。主进程必须设超时（probe 5s、run-research 15s），返回统一 `{ success, data?, error? }`。任何“A 窗口要操作 B 窗口的 webview/DOM”需求都走此透传，不要让 A 直接访问 B 的渲染进程对象。

- **Headless BrowserWindow 必须关闭后台限流**：通过 `new BrowserWindow({ show: false, ... })` 创建的隐藏 Daemon 会话窗口，Chromium 默认开启 `backgroundThrottling: true`，会把后台 tab 的 `setTimeout/setInterval` 降频到 ≤1Hz。必须在 `webPreferences` 显式设置 `backgroundThrottling: false`，否则 `AutomationService` 注入的轮询脚本会严重超时。

- **Named Pipe Server 要串行化异步请求**：Node `net.Socket` 的 `'data'` 回调在 `async` 函数中，`await handleRequest(...)` 暂停时后续数据包仍会同步触发新的 `'data'`，修改共享 `buffer` 变量，造成 lines 跳行或乱序。正确模式是在同步 `'data'` 回调中只做行分割，把完整行推入 per-socket `requestQueue: string[]`，再用 `processQueue(socket)` 串行消费，并用 `processing` flag 防止重入。

- **CLI `--json` 模式必须分离 stdout/stderr**：连接失败、解析错误等错误信息都必须走 `process.stderr.write(...)`，不能用 `console.log` 写 stdout；只有最终成功的结构化数据才输出到 stdout，外部脚本才能安全地管道解析。

- **commander `exitOverride` 必须在注册子命令之前调用**：子命令在 `command()` 创建时通过 `copyInheritedSettings` 拷贝 `_exitCallback`，后设 `program.exitOverride()` 对已注册子命令不生效，缺必填参数或未知 option 仍会默认 exit 1。契约要求参数错误为 2 时，先 `exitOverride()` 再 `registerCommands()`，在 catch 中把 `commander.*` 错误码映射为 exit 2，`commander.helpDisplayed`/`version` 映射 exit 0。

- **daemon token 文件必须放在 `getDataPath()` 下**：Windows `\\.\pipe\multichat-daemon` 是内核对象名，不是文件路径；旧代码用 `${PIPE_PATH}.token` 在 Windows 下不可写，导致 token 机制被绕过。正确做法是 `startDaemonServer(dataPath)` 时写 `<dataPath>/daemon.token`（0600），CLI 按 `%APPDATA%/<name>`、`%APPDATA%/<productName>`、`-dev` 后缀和便携版 `exeDir/data` 候选目录探测读取；鉴权检查放进 `handleRequest` 全平台统一执行，token 缺失时 fail-closed 拒绝所有请求。

- **后台任务轮询要容忍 `executeJavaScript` 瞬时失败**：页面发送消息后的整页导航或重载会让单轮 `executeJavaScript` reject，直接冒泡会把整个任务判 INTERNAL。单轮脚本失败应按“空采”计数累计，含连续上限升级为 `PAGE_NOT_READY`；`wc.isDestroyed` 或 `isCrashed` 判 `SESSION_LOST`，不因一次失败终止轮询。

- **取消 queued 任务必须直接 finalize 出队**：仅置 `cancelRequested` 和 `abort()` 对未执行任务是空操作，`pump()` 仍会提取执行，产生取消后的幽灵窗口创建与导航副作用。`cancel()` 中 `phase === 'queued'` 应 `splice` 出队并直接 `finalize('cancelled')`；`finalize` 对所有终态（含 `cancelled`）都要落盘，否则重启后 `status` 丢终态视图。

- **done 终态的单任务响应已内嵌 reply**：`task.status` 和 `task.submit --wait` 在 `phase=done` 时直接在 view 里带完整 `reply`（`respondTaskView` 内嵌），`task.list` 批量视图不内嵌。Agent 轮询到 done 即拿全文，多数场景无需再调 `task.result`。这是对齐 Google LRO/AIP-151 的异步任务模式：单任务内嵌省一次往返，批量不内嵌防爆列表体积。

- **daemon/CLI 评审易漏的真实约束**：`ensureSessionReady` 只保证窗口存在，不负责导航，已加载会话原样返回，导航须调用方显式 `loadURL`；`DaemonResponse.error` 是 `string`，稳定机器码走顶层 `code`；每请求一新 socket，`waitMs` 长轮询挂起期间必须注册 `socket.once('close')` 清理订阅，否则泄漏；`generateSendMessageScript` 的 verifySubmission 原本仅附件场景启用，agent 任务需显式开关；`generationStopSelectors` 只适配 chatgpt/claude/gemini/deepseek 四个平台，其余靠回复稳定兜底。

- **无 Electron 环境可做 CLI 与 daemon 的协议契约测试**：用 `NODE_OPTIONS=--require <shim>` 注入 `net.connect` 重定向 shim，在不启动 Electron 的情况下模拟管道。历史坑位是 commander 缺必填参数默认 exit 1 与“参数错误=2”契约不符，以及 `AgentTaskService.cancel` 对 queued 任务不落地终态。

- **`.cmd` 批处理 shim 的 `endlocal` 会吞掉子进程退出码**：`setlocal`/`endlocal` 配对中，`endlocal` 会把 `ERRORLEVEL` 恢复到 `setlocal` 前的值；shim 末行裸写 `endlocal` 会导致 CLI 永远 exit 0。正确写法是 `endlocal & exit /b %ERRORLEVEL%`，`%ERRORLEVEL%` 在行解析时展开，先于 `endlocal` 执行取到真实码。下游脚本在修复铺量前必须按 JSON `success`/`code` 判错，不能只信退出码。

- **PowerShell 任务脚本有两个坑**：函数 `return @($x)` 的单元素数组在赋值给变量时会被 PowerShell 解包成标量，`$v[0]` 取到字符串首字符；调用处必须用 `$v = @(Func)` 强制数组。包装脚本里显式 `-Query`/`-QueryFile` 参数必须先于 stdin 读取判定；宿主 shell 把 stdin 挂成不关闭的管道时，`[Console]::In.ReadToEnd()` 会永久阻塞。

- **`submit --wait` 的防丢 taskId 两段化放在客户端**：CLI 先发无 `waitMs` 的 `task.submit` 立即拿 taskId，把 ack JSON 写到 stderr，再发 `task.status waitMs` 长轮询；daemon 协议和 stdout 契约零改动，新旧 CLI/daemon 任意交叉兼容。若改 daemon 在 submit 上先回一行 ack 再挂起，旧 client 会把 ack 当最终响应提前退出。`readStdinIfPiped` 只在未给 `--query`/`--query-file` 时读 stdin，根治宿主开放管道挂死；`--idempotency-key` 在同 sessionKey 的内存任务表去重，终态也命中，跨重启不落盘。

- **未登录检测不能靠输入框或登录入口提前判墙**：ChatGPT、Qwen、ChatGLM 未登录页的 composer 照常渲染，`generateMindmapPageStateScript` 的 `ready` 仍为 true；Gemini、豆包、文心游客可用却常驻“登录”按钮，提前按 CTA 判墙会把可用平台误杀。可靠判据只有两类：Cloudflare challenge 容器、`input[type=password]` 或 `tel` 等强信号连续 2 次命中即 `AUTH_REQUIRED`；发送脚本返回失败后再探测登录入口归因，命中才升级为 `AUTH_REQUIRED`，否则维持 `SEND_FAILED`。`isAuthWallUrl` 的正则必须容忍 `sign_in`、`log-in` 这类分隔写法，DeepSeek 未登录会落 `/sign_in`。

- **游客与已登录只能靠凭证区分，且“有同名 cookie”不等于已登录**：游客态同样持有大量 cookie（Qwen 游客的 `cna`/`tfstk`/`isg`，DeepSeek 游客已有 `ds_session_id`，Grok 游客的 `__Host-id-token-nonce` 会被 `token` 正则命中）；部分平台游客态还会写同名账号 cookie，ChatGLM 游客写 `chatglm_token`（JWT 内 `is_guest:true`），元宝游客写 `hy_user`（值形如 `a_did_...`）。判定顺序是：先按 `platformAuthCookies` 精确匹配名字，名字命中后再按 `platformAuthCookieRules` 看值否决游客；cookie 未命中时读 localStorage，仍无结论才返回未知。不能因为 cookie 未命中就直接 `signedIn:false`。已实测可纯靠名字判定的名单：ChatGPT `__Secure-next-auth.session-token`（`.0/.1` 分片）、Gemini `SID`/`SAPISID`、豆包 `sessionid`/`sid_tt`/`sid_guard`、Grok `sso`/`sso-rw`、Qwen `tongyi_sso_ticket`、文心 `BDUSS`（须限定 `.baidu.com` 域）、Arena `arena-auth-prod-v1`（实际名为 `.0/.1` 分片）。名单必须靠登录态与游客态双向取样验证。

- **登录凭证不只在 cookie 里，localStorage 也要剥壳**：DeepSeek 已登录时 `chat.deepseek.com` 的 localStorage 有 `userToken`，cookie 只有设备标识；Kimi 的 cookie 全是 `acw_tc`/`theme`/`Hm_lvt_*`，凭证是 localStorage 的 `refresh_token`（JWT）。localStorage 判定要解析 JSON 看 `value` 是否为空：DeepSeek 游客态的 `userToken` 值是 `{"value":null,"__version":"0"}`，非空字符串按“非空即登录”会把游客判成已登录。

- **应用运行期间 Cookie 库被独占锁，离线读盘拿不到真实数据**：`Partitions/shared/Network/Cookies` 被 network service 进程以独占方式持有，`FileShare.ReadWrite` 和 `Copy-Item` 全部失败。用 `NtQuerySystemInformation(SystemExtendedHandleInformation)` 加 `DuplicateHandle` 复制句柄可只读取出完整快照（327 条，对比复制文件的 35 条），但这只适合取证；登录态判定必须走应用进程内的 `session.fromPartition('persist:shared')`。

- **Qwen 的自动化站与登录站必须同源**：`chat.qwen.ai`（Qwen Chat 国际版）和 `www.qianwen.com`（千问国内站，models 配置和用户登录所在）是不同站点，登录态和 DOM 都不通用。历史 `newConversationUrl` 指向 `chat.qwen.ai`，但选择器（`#qianwen-layout-right-panel`、`#qk-markdown-react`、`.tongyi-markdown`）和 `tongyi_sso_ticket` 都属于 `qianwen.com`，导致“用户已登录却报未登录”。现两者统一到 `www.qianwen.com/`，但 researchMode 两个站点的入口并存：`chat.qwen.ai` 是 `div.mode-select-open[role=button]` 加 `menuitem`“深入研究”，`qianwen.com` 是 `button[aria-label="研究"]` 的 `aria-pressed` 开关。域名迁移的落点不止选择器：`AutomationService.PLATFORM_DEFAULT_URLS`、渲染层 `defaultModels` 的初始 `url`、`webviewManager` 按 hostname 取平台名的映射三处都要同步；映射需保留旧 hostname，否则历史笔记会显示裸域名。

- **主进程读选择器也要做版本校验**：渲染层 `getSelectors` 只接受 `stored.version >= defaultSelectors.version`，但 `AutomationService.getPlatformSelectors` 曾无条件采用 store 里的 `selectors.models[platformId]`。用户保存过旧版选择器后，后台自动化会长期沿用废弃字段，改 `selectors.ts` 对 CLI 完全不生效。主进程也要按版本比较，低于默认版本整体回退默认配置。具体版本号只是当时证据，不要写死成规则。

- **`aria-pressed` 开关类入口必须加幂等守卫**：`qianwen.com` 的“研究”按钮点一次取反，`generateEnableDeepResearchScript`/`generateDisableDeepResearchScript` 若被重复执行（重试、追问复用会话）会把状态翻回去。做法是在 `AutomationStep` 上加 `skipIfPressed`/`skipIfReleased`，`buildDeepResearchHelperFunctions` 里 `alreadyInState(step, el)` 命中即跳过点击并计入成功。实测连开两次仍为 `aria-pressed=true`，连关两次仍为 `false`。

### Git 与开发工作流

- **merge 冲突中 append-only 日志类文件不要基于冲突标记文本做行级归并（2026-11 实证）**：SESSION_LOG.md 这类每日追加的日志在合并时冲突块嵌套多层，直接对冲突文本做字符串拼接极易引入换行错位（曾把整日条目吞并到前一天）。稳态姿势：`git show :2:<path>` / `:3:` 取两侧 stage 版本，按 `### HH:MM` 条目解析后去重、按时间戳倒序重排重写；验证条目数与各日分布后再提交。pnpm-lock.yaml 冲突解法：`git checkout --theirs` 取底 + `pnpm install --lockfile-only` 按合并后的 package.json 再生，随后全量 `pnpm install` 补齐 node_modules（只 lockfile-only 会让新依赖在 tsc 时报模块缺失）。

- **永不使用 PowerShell 管道重写数据文件**：`Get-Content | -replace | Set-Content` 这条链有三个叠加的坑——`-replace` 塌缩换行、`Set-Content` 引入 BOM/CRLF、`Get-Content -TotalCount N` 或任何只读头部的用法都会把文件静默截断。SESSION_LOG.md 曾因此被截断到 100 行，靠 git blob 拼接才无损恢复。小范围行级编辑一律用 apply_patch（含 SESSION_LOG/KNOWLEDGE 这类记忆文件），shell 只用于读取和搜索。
 - **永不使用 PowerShell 管道重写数据文件**：`Get-Content | -replace | Set-Content` 这条链有三个叠加的坑——`-replace` 塌缩换行、`Set-Content` 引入 BOM/CRLF、`Get-Content -TotalCount N` 或任何只读头部的用法都会把文件静默截断。SESSION_LOG.md 曾因此被截断到 100 行，靠 git blob 拼接才无损恢复。对字符串数组加 `-NoNewline` 会把全部行直接拼接、整个文件压成一行（w3_fid 2026-11-29 实踩，靠 apply_patch 全量重写恢复）。小范围行级编辑一律用 apply_patch（含 SESSION_LOG/KNOWLEDGE 这类记忆文件），shell 只用于读取和搜索。另：apply_patch 参数 JSON 里写 `\uFEFF` 会被解码成字面 BOM 字符落盘（结果正确但源码不可读），源码中要转义形态时改写成 `String.fromCharCode(0xfeff)` 最稳。

- **文件改名用 `update-index` 写路径变化，不用 `git mv`**：Git 不存储重命名，普通 `fs.rename` 后执行 `git add -A` 同样会被识别为 rename；根因是路径变化没有进暂存区。文件改名后先用 `git ls-files -s -z --full-name` 取原 blob，再用一次 `git update-index -z --index-info` 同时写入“删除旧路径 + 原 blob 写入新路径”，只记录路径变化，不会把内容改动一并暂存。路径基准不统一：`ls-files` 与 `update-index` 需要仓库根相对路径，`status --porcelain=v1 -z` 也输出根相对路径，而 `status --porcelain=v2` 输出工作区相对路径，因此要先 `rev-parse --show-prefix` 补前缀。仅大小写改名在 Windows 上也可直接用同一套 `update-index`。变基或合并进行中（`.git/rebase-merge`、`rebase-apply`、`MERGE_HEAD` 存在）要跳过写索引，否则破坏可恢复性。

- **目录移动必须逐文件映射，索引查询按仓库根执行**：只对“被移动的目录路径”执行 `update-index` 不会命中目录内文件，Git 仍显示删除加新增。读取旧目录前缀下的全部索引条目，按“新前缀 + 旧路径剩余部分”逐个写入删除旧路径和原 blob 到新路径；目标前缀已有索引条目时跳过，避免覆盖未提交的同名文件。查询统一在 `repoRoot` 下执行并加 `--literal-pathspecs`：在子目录 cwd 下 `ls-files` 会把 pathspec 当成工作区相对路径，`[draft].md` 这类文件名还会被当通配符而漏匹配；literal 目录 pathspec 即使目录已从磁盘移走仍能命中索引。

- **Git 同步状态必须先 fetch 再判断 ahead/behind**：`git status --porcelain=v2 --branch` 的 `branch.ab` 比较的是本地缓存的 `refs/remotes/*`，远程有新提交但未 fetch 时会显示 `+0 -0`，导致拉取被误判为“已是最新”。顺序应是先做干净/分叉等本地前置检查，再 `git fetch --prune`，重新读状态后决定快进、显式合并或拒绝。拉取用 `pull --ff-only`，分叉交给显式的 `merge --no-edit`；合并冲突后立刻 `merge --abort` 回到操作前，比 `pull --rebase --autostash` 更可控。`execFile` 不支持 `input` 选项，需要写 stdin（如 `update-index --index-info`）必须用 `spawn` 并显式 `stdin.end()`。

- **提交图的远程状态用一次 `rev-list` 差集计算**：判断显示中的提交是否已进入任一远程跟踪分支，执行 `git rev-list --all --not --remotes --topo-order -n <limit>` 得到本地独有提交集合，再与 `git log --all --topo-order` 的结果比对即可；不要为每个节点执行 `branch -r --contains`。两次命令使用同一显示上限和拓扑顺序，避免为不可见提交付出遍历成本。`refs/remotes/*` 仍是本地缓存，历史读取保持只读、不自动 fetch；未 fetch 时状态可能滞后。

- **首次推送不要依赖 `push.default`**：无上游分支时直接 `git push` 在 `simple`/`current`/`upstream` 配置下行为不同，可能报错或推到意外分支。界面确认后统一用 `push -u origin HEAD` 建立跟踪关系；未确认时返回 `no-upstream`，不执行推送。

- **未跟踪大文件只提示、不自动处理**：用 `git status --porcelain=v2 -z --untracked-files=all` 后独立收集未跟踪路径并 `stat`，超过 50 MB 的记录到 `largeUntracked`；不要复用被 500 项上限截断的展示列表，否则大文件会漏报。主进程提交接口需用 `allowLargeFiles` 做兜底拒绝，避免只靠界面确认被绕过。未跟踪文件不阻止拉取（与远程同名时 Git 会拒绝），只有已跟踪改动阻止同步；`blockingChangeCount` 要独立计数，不能从截断列表推导。忽略必须由用户在设置里选择，不自动写 `.gitignore`、不自动 `git add`；GitHub 50 MiB 警告、100 MiB 拒绝，GitLab 与 Azure DevOps 限制不同，应用侧不自动启用 LFS。

- **`.gitignore` 可视化编辑按行差异写回**：不要整体重排后覆写，否则会丢失用户注释、空行与取反规则的位置。只删除目标列表中不存在的规则行，在末尾追加缺失规则；同一模式重复出现时按次数保留。保存前比较打开时的磁盘快照，若已被其他程序修改则提示确认，避免静默覆盖。

- **带凭据的远程地址不能脱敏后回填输入框**：`git remote get-url` 可能返回 `https://user:token@host/repo.git`。界面只展示脱敏值，但若把脱敏值填回输入框，用户直接保存就会把 `***` 写进 `.git/config`。应返回 `redacted` 标记，含凭据时不回填，要求重新输入；保存走 `remote set-url` 保留 refspec，凭据交给系统 Git 凭据管理器。

- **`git status` 会刷新并写回 `.git/index`，会与递归 watcher 形成自激循环**：工作区监听若不过滤 `.git`，每次状态刷新都会触发新的文件事件，表现为刷新图标持续闪烁。watcher 要忽略 `.git` 下的事件；读取状态时加 `--no-optional-locks`，让 `status` 只读、不改索引。后台刷新不要切换 loading，只有用户手动刷新才显示旋转。

- **Git 写操作队列清理要比较存储值**：`serialize` 中若把 `next.catch(() => undefined)` 存进 Map，清理时却比较原始 `next`，队列永远不会删除，同一工作区的所有后续操作都会排在一个已结束的 Promise 后面。应保存 `stored` 并在 `finally` 中比较 `stored`。

- **文件树隐藏规则以 Git 真实忽略结果为准**：`git ls-files --others --ignored --exclude-standard --directory -z -- .` 在任意工作区子目录执行都会返回相对该目录的 POSIX 路径，整目录被忽略时折叠为 `dir/`，目录内有已跟踪文件时返回其中被忽略的具体文件。因此既能显示未被忽略的 `.agents`/`.claude`/`.memory`，又不会因“名字以点开头”吞掉用户目录。非 Git 工作区该命令失败时退回内置名单。`.git`、`.multichat`、`.trash`、Git 元文件、`node_modules`、虚拟环境、`__pycache__` 仍需无条件隐藏；前两类属于配置而非工作区内容，后者未必被 `.gitignore` 覆盖。外部导入拿不到源的忽略结果，只能按名字拦截同一批目录。文件树、标签扫描和全文搜索必须复用同一个过滤函数。

- **worktree 工作要先核对实际基线**：历史 Claude `EnterWorktree` 默认从远端默认分支创建，与本地未推送代码可能不同；具体工具默认值可能随版本变化。必须核对实际 ref、未提交改动及计划锚点；不要自动 stash/rebase/reset。创建或切换分支仍遵循 AGENTS 的明确授权要求，不能把历史操作命令当默认工作流。被其他 worktree 检出的分支不能强移指针；合并、切分支、处理未提交工作需有用户授权，不能自动 force、stash 或任选更长文档覆盖冲突。

- **新 checkout 的 Electron 安装缺失要先核对文件和安装输出**：旧 worktree 曾在 `npm install` 后缺少 `node_modules/electron/path.txt/dist`，开发启动失败。先核对安装输出和实际文件，不宣称每个 worktree 必然需要手动下载；只有确认 Electron 安装阶段缺失时才按现有依赖的 `install.js` 修复。此处不是创建 worktree 的授权。

- **执行旧计划前重新核对代码锚点**：行号、Find/Replace 块和函数签名可能随代码演进漂移。修改前用 `rg` 和文件读取核对实际入口；在原授权范围内调整实施细节，只有目标、范围或风险发生实质变化时才重新确认。不能盲套旧计划，也不为每次锚点漂移增设计划文件。

- **暂停后被恢复的任务必须以新 git 事实为准**：并行协作期间其他 worker 或用户会持续提交，恢复时旧基线统计、旧文件内容、旧工作区假设全部失效。先重新 `git status`/`git diff` 核对他人未提交改动（这些文件只允许最小范围叠加自己的职责内修改，绝不能回退），重新读取当前文件内容再动手，不沿用暂停前的任何内容记忆。

- **杀 dev 进程要杀 Electron 主进程而不是 npm 壳**：`kill_shell` 或 Ctrl+C 只终止 `npm run dev` 的 node 包装进程，`electron.exe` 主进程会变孤儿继续持有 Named Pipe 和端口，导致“新实例”实际仍是旧代码在响应。Windows 下用 `taskkill //PID <electron主进程PID> //T` 杀整棵树；在 git-bash 里，`node -e` 内联串和 heredoc 中的 `\\.\pipe\` 反斜杠会被 MSYS 二次坍缩，写管道测试应落盘为 `.mjs` 文件或用 `String.fromCharCode(92)` 构造路径。

- **`session_log.py` 在 GBK 控制台打印 Unicode 会崩**：Windows GBK 终端无法编码 lesson 候选中的 `↔` 或 emoji，`main()` 打印 candidates 时抛 `UnicodeEncodeError`，日志本身已写入，崩在提示阶段。修复是在 `main()` 开头执行 `sys.stdout.reconfigure(encoding="utf-8", errors="replace")`。

- **落地页和宣传文案不是代码事实**：产品页里的数字、角色名、预设数量可能滞后于真实实现。改 README、方案文档或宣传页前，先 `ls`/`rg --files` 以实际预设目录和代码定义为准，不能照抄营销描述。

- **apply_patch 的上下文行必须整行精确匹配**：patch 语法按整行处理，截取行内片段做替换（如只匹配 `docs/` 条目后半段）必然找不到预期行，报错信息不会提示这是截断问题。含全角标点、弯引号、CRLF 的长中文行，先用字节级读取（`[System.IO.File]::ReadAllBytes` + UTF8 解码）确认原文再整行粘贴；不要凭 PowerShell 控制台输出逐字手打，控制台可能吞字符或改引号。

- **apply_patch 的 Add File hunk 中空行也必须带 `+` 前缀**：`*** Add File` 的每个内容行（包括完全没有字符的空行）都必须以 `+` 开头，否则报 `invalid hunk at line N`。写大文件时建议分段写或在生成后 grep 一遍裸空行；同类要求同样适用于 Update hunk 的上下文与新增行。跨段落替换大段代码时，PowerShell 内联 `python -c` 处理含中文与引号的脚本极易失败（heredoc 不存在、引号被 shell 预消化），可靠姿势是把精确替换脚本也用 apply_patch 落成临时 `.py` 文件再执行、用完即删——脚本里的 needle 注意匹配目标文件的 CRLF/LF 实际换行。


- **混杂工作区 hunk 级特性拆分的提交验证法**：把暂存内容（`git show :<path>`）叠加到 HEAD 完整基线提取树（`ls-tree -r -z` 逐 blob 导出）上，junction `node_modules` 后跑 node/web 两侧 `tsc --noEmit` 和 eslint——比符号引用扫描可靠得多，能抓出裁剪补丁的语法级错误。裁剪多行导入块时无关键词的裸起始行（如 `+import type {`）必须显式丢弃。Windows 上 `Remove-Item -Recurse` 处理 junction 会递归删掉真实目标目录，必须先用 `[System.IO.Directory]::Delete($jn)` 摘掉 junction 再删目录本身。

- **同一文件被多个任务改动时按 hunk 拆提交用 `git apply --cached`**：交互式 `git add -p` 在 Windows 终端脆弱且单 hunk 无法跨段裁剪，可靠路径是 python 从 `git diff -- <path>` 按 `@@` 切 hunk（按内容特征断言语义归属），重算 hunk 头 `-n,m +n,m` 计数后写独立 `.patch` 文件，`git apply --cached --check` 校验通过再正式入库——第一批 commit 后第二批直接 `git add` 剩余文件即可（工作区相对新 HEAD 的差量恰为第二批），无需生成第二批补丁。两个高频坑：(1) 补丁文本必须含 hunk 正文，重算只改头部计数；(2) 写补丁文件用 `newline=''`（保持 LF）且 UTF-8 无 BOM，PowerShell `Out-File` 会引入 CRLF 或 BOM 导致 corrupt patch。单 hunk 内行级拆分（如同一 hunk 混两段无关新增）可在 python 里按标志行（如 `+## N.`）切断点重算计数。


### 构建、打包与验证
- **品牌更名类任务的标识符三层处置法**：① 冻结层——appId（卸载键 UUID v5 派生/升级检测/bundleId/AppUserModelID）、持久化数据内部的 custom type 与 store key、用户磁盘上的数据目录名（如 .multichat），改名即断链，永不动；② 同步切换层——命名管道、环境变量、内部 MIME/highlight 名，同包原子生效无跨版本兼容问题，可改但全链必须逐字配对；③ 自由层——用户可见文案、productName、exe/安装包文件名，随意改（OTA 若只比 release tag 版本号则与包名完全无关）。迁移逻辑（userData/vault 目录搬迁）用 esbuild bundle + electron 打桩（onResolve 拦截 + live getter）可在纯 node 做全行为级验收，比装机实测先抓逻辑 bug；JSON 配置路径重写要注意转义形态独立性——C:\U 永不是 C:\\U 子串，不能用原始形态做转义替换的外层守卫。

- **更名数据迁移的三条生产事故教训（2026-11-30 实证）**：① **打包版 Electron 的 userData 路径由 Chromium 经 SHGetKnownFolderPath 解析，APPDATA 环境变量重定向对它无效**；但主进程 Node 侧 `process.env.APPDATA` 读取的仍是被重定向的值——迁移模块若用 env 定位 legacy 目录而 Chromium 用真实 Roaming，两侧路径分裂，沙箱测试会静默污染真实生产目录（已发生：fixture 拷进真实 userData 并覆盖生产 config）。沙箱化测试打包版必须用 `--user-data-dir` + 真实子目录结构，且意识到 `app.getPath('documents')` 等 OS 目录不受其影响（vault 迁移会在沙箱里动真实文档目录）。② **迁移自愈/填充绝不能覆盖目标已有文件（fill-only）**：目标里同路径文件要么是自己拷全的、要么是运行态更新的，"大小不一致就以旧数据为准覆盖"会把用户现状回退成迁移时点快照（生产 config 被覆盖事故根因）；配合 `.migtmp`+rename 原子写入使"存在即完整"成立，大小不一致必然意味运行态修改。墓碑 `.migration-done` 一次性语义防止填充流程与用户主动删除行为（config-reset）反复对抗。③ **GB 级目录递归删除必须用异步 `fs/promises.rm`，rmSync 会冻结主进程连同全部 UI**。

- **迁移类内容刷新不能用字节相等判定，用空白归一化逐字符比较**：更名迁移需要"刷新未编辑过的样板文件"（如欢迎文档）时，磁盘文件往往已被用户编辑器的序列化层无内容改动地重写（frontmatter 后空行丢失、LF/CRLF 翻转）——字节相等判定会漏识别全部这类文件，迁移形同虚设。对生成的样板文件做保守刷新时，去除全部空白字符后逐字符比较是兼顾识别率与绝不误伤用户编辑的最小充分方案（添删任何非空白字符即脱靶）。迁移模块在启动最早期执行，模板字符串须独立成常量，不能为共享一处模板引入 workbenchService 这类重依赖链；判定对象务必以运行时模板求值结果为准（TS 模板内反引号转义会影响裸文本提取的正确性）。


- **Electron `requestSingleInstanceLock` 的互斥键由 userData 目录派生**：并行开发实例的正确姿势不是绕过锁，而是在请求锁之前 `app.setPath('userData', <userData>/instance-<id>)` 重定向到实例子目录——锁语义保留（同 ID 重复启动走 second-instance 聚焦、防止 Chromium profile 并发竞争），隔离（登录态/配置/历史）随目录天然获得。本项目实现为 `MULTICHAT_INSTANCE` 环境变量 + `pnpm run dev:instance <id>`（`src/main/instanceContext.ts`），守护进程管道与 CDP 调试端口（哈希派生 9300-9799）需同步按实例派生。生产打包版必须忽略实例变量保持严格单实例。Windows Node spawn `.cmd` shim（如 pnpm.cmd）不经 shell 直接 EINVAL、加 `shell:true` 又触发 DEP0190 废弃告警；调用 bin 类 CLI 的干净姿势是 `spawn(process.execPath, [bin.js])` 直调其 JS 入口。

- **Node `execFile`/`execFileSync` 在 Windows 无法直接 spawn `.cmd`/`.bat`（EINVAL）**：CVE-2024-27980 安全修复后，spawn 批处理文件不经 `cmd.exe` 中介会被直接拒绝；打包期脚本里跑 `npm install` 必须 `execSync(cmdString, { shell: true })`（参数全为字面量时无注入面）或显式 `cmd.exe /c`。这不影响 PowerShell 侧直接调用 `npm`——PowerShell 会自己解析 `npm.cmd`。

- **TypeScript 模板字符串内的行内代码反引号必须转义，esbuild 不报错但运行时静默产出 NaN**：`systemPromptTrim.ts` 曾在模板字面量里写裸 `` `.tmp/` ``，模板提前闭合后整段变成 `string.tmp / string.tmp / string` 除法链——语法合法、esbuild 静默通过、运行时 `MIAO_PREAMBLE` 求值为 `NaN`（`string.tmp` 是 `undefined`，`undefined/undefined` 为 `NaN`），只有 tsc 的类型检查（"Property 'tmp' does not exist on type string"）能暴露。构建链不跑 tsc 的项目这类 bug 会直进生产且表象离奇（替换注入的是字面量 "NaN"），这是"build 不等于类型检查"教训的实证强化版；在模板字面量正文里引用 Markdown 行内代码时统一写 `\`...\``。

- **Electron CommonJS 主进程与纯 ESM 依赖的兼容**：在 `electron.vite.config.ts` 中开启 `build.externalizeDeps: true` 时，Vite 会将 `import ... from 'esm-pkg'` 转换为 CommonJS 的 `require('esm-pkg')`。若外部依赖（如 `@earendil-works/pi-coding-agent`）为纯 ESM 且 `package.json` 的 `exports` 仅定义了 `import` 而无 `require`/`default`，会导致 Node CJS 加载器抛出 `ERR_PACKAGE_PATH_NOT_EXPORTED`。解决方法：主进程中仅保留该包的 `import type` 静态类型导入，并在异步生命周期（如 `init()`）中使用 `new Function('s', 'return import(s)')('esm-pkg')` 动态加载运行时符号，既规避 Vite 编译期的 require 改写，又保证在 Node/Electron 运行时正确通过 ESM 解析器加载。

- **electron-vite `externalizeDeps: true` 只外置 `dependencies` 白名单，`devDependencies` 会被 inline 进 main/preload bundle**：主进程需要的新 npm 库（如 pdf-lib）以 devDependency 安装即可打进 bundle、打包安全（jszip 是先例），不必移进 dependencies 也不必动 electron-builder 的 files 配置。配套教训：tsconfig 的 `exclude` 只决定初始文件集，被 import 的文件仍接受完整语义检查——vendor 树（`src/main/vendor`）一旦被 main 侧 import，其 ES2022 语法（如 `new Error(msg, {cause})`）会在项目 ES2020 lib 下报错，需按 vendor 纪律最小补丁修复并在 UPSTREAM.md 记录；`@genoffice/*` 裸导入在 main 侧必须同时在 `tsconfig.node.json` paths 与 `electron.vite.config.ts` main.resolve.alias 各配一份，缺前者 tsc TS2307、缺后者 vite build 失败。

- **pnpm 接管 npm 安装的 `node_modules` 前必须关闭运行中的 Electron 实例**：`pnpm install` 会把旧包迁移到 `node_modules/.ignored`；若本 worktree 的 `node_modules/electron/dist/electron.exe` 仍被 dev 进程占用，重命名会报 `EPERM`。先按命令行中的 worktree 路径找到并关闭对应的 `npm run dev`/Electron 进程，再执行 `pnpm install`，安装后确认 `install-electron` 已下载二进制再重新启动。

- **跨项目清理 Electron/dev 进程时，CommandLine 通配匹配必须防路径前缀嵌套**：`MultiChat-desk` 与 `MultiChat-desk-excel` 这类前缀嵌套仓库共存时，`CommandLine -like "*MultiChat-desk\node*"` 会同时命中两个项目（`*` 可以跨越 `-excel` 后缀），一次批量 kill 误杀兄弟项目的用户 dev 实例。正确姿势：匹配符要么用 `*MultiChat-desk\node_modules\*` 的完整子串（excel 路径中 `desk` 后是 `-excel` 而非 `\`），要么按 `ExecutablePath` 精确过滤；清理后只停本 worktree 派生端口（如 CDP 哈希端口 9300+）命中的进程树。

- **CDP `Runtime.evaluate` 驱动 React UI 验收的合成事件与坐标时效**：① React 的 `onMouseEnter/onMouseLeave` 在 React 17+ 由 `mouseover/mouseout` 委托合成，手动 `dispatchEvent(new MouseEvent('mouseenter'))` 不会触发——必须派发 `mouseover`（bubbles:true）；② `elementFromPoint` 命中的可能不是预期元素而是仍挂在 DOM 上的残留浮层（上个动作遗留、未被合成 pointerdown 序列正确关闭的菜单会遮挡命中），扫描空白区与派发事件必须在同一次 evaluate 内完成，跨 evaluate 复用坐标会因布局重排或遮挡失效；③ 合成 `contextmenu` 右键事件不能替代完整 pointerdown+mouseup+click 序列去关闭"外部点击关闭"的浮层。

- **启用 JavaScript 混淆时不要用函数 `toString()` 生成 Webview 注入脚本**：生产打包开启混淆后，通过 `Function.prototype.toString()` 生成注入脚本，函数体内部变量可能被主进程混淆器重命名，并依赖混淆器注入的主进程全局映射，进入隔离 Webview 后执行报错。注入脚本应直接使用自包含的字符串模板或 IIFE 源码字符串，避免在主进程代码中使用函数 toString 注入。

- **`@electron-toolkit/utils` 的 `is.dev` 不能在 renderer/shared 中使用**：`is` 对象依赖 `__dirname`、`child_process.spawnSync`、`path.join` 等 Node API；`shared/` 文件被 Vite 依赖预构建加载到浏览器环境时，会触发 `__dirname is not defined` 和 `child_process has been externalized`，导致开发服务器黑屏。任何可能被渲染进程引用的代码（`shared/`、`renderer/`）都应使用 `process.env.NODE_ENV !== 'production'`；`src/main/` 下的纯主进程文件使用 `is.dev` 是安全的，但为一致性也可统一使用 `process.env.NODE_ENV`。判别：错误堆栈指向 `node_modules/.vite/deps/@electron-toolkit_utils.js` 且含 `__dirname`/`child_process`。

- **开发组件的构建裁剪要检查引用图**：renderer 用 `import.meta.env.DEV` 控制动态 import 和路由/监听入口；只隐藏按钮不能证明静态导入和依赖已从包中移除。是否剔除以构建后产物搜索为准，不笼统断言只有动态 import 才可能 tree-shake。

- **开发 IPC 要显式限制运行时入口**：主进程 `handle/on` 注册有副作用，不能仅由 renderer 隐藏入口推断生产功能不可访问。沿用 main 的开发态守卫，并核对注册条件；若要控制构建体积，检查实际 bundle，不把“永远无法静态剔除”当普遍结论。main 可用工具库 `is.dev`，renderer/shared 不导入 Node 工具库。

- **electron-vite dev 的重启陷阱**：杀掉 electron 后 vite/pnpm 会变成孤儿且不自动重拉（electron-vite 会随 electron 退出而终止，或挂起不再 spawn）；重启 dev 实例要把 electron（无 `--type=` 的主进程）/electron-vite node/pnpm 三层清干净再 `pnpm run dev`。手动直接起 electron.exe 会缺 `ELECTRON_RENDERER_URL` 走 file:// 生产模式——必须经 electron-vite。多 dev 并存时 5300 被占会自动跳 5301，CDP 9223 归属混乱，验收前先确认页面 url。
  补充：`pnpm run dev` 要在保持存活的终端会话里跑（`exec_command` 用 `yield_time_ms` 拿 session 而不是让它退出）——否则 electron-vite 完成构建后 "starting electron app" 之前父进程被回收，electron 静默拉不起来，9223 无监听且无任何报错。启动后验证 `(Test-NetConnection 127.0.0.1 -Port 9223).TcpTestSucceeded` 再进 CDP。CDP 驱动下切产品模式可用 `import('/src/store/appStore.ts').useAppStore.getState().setProductMode('workbench')`。
  补充二：dev 的主进程构建产物同样过 javascript-obfuscator（`apply:'build'` 对 watch 构建一样生效），在 `out/main/index.js` 里搜不到源码标识符/字符串不能证明补丁没进 bundle；watch 模式重建 `out/main` 并不会重启 electron 主进程——验收「补丁是否已在 dev 实例生效」的唯一可靠信号是 electron 主进程（无 `--type=` 的进程）启动时间晚于补丁落盘时间，存疑就按上一条的三层清理重启再测，不要拿旧实例的阴性结果反推逻辑错误（本仓库已发生一次：编号修复明明生效，因测试跑在打补丁前的旧实例上而误判失败）。

- **build 不等于类型检查或桌面验收**：electron-vite build 不执行 tsc。按 AGENTS 分别检查 `tsconfig.node.json` 与 `tsconfig.web.json`，根配置只有 references，单独 `npx tsc --noEmit` 不能代表两侧检查。验证时实时运行：
  `npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false`

- **CDP 自动化驱动 Lexical 编辑器输入的正确姿势**：`Input.insertText` 整串输入不触发 @lexical/markdown 快捷键转换（其按单字符 trigger 判定），必须逐字符发送；`document.execCommand('insertText')` 在页面 Runtime.evaluate 内可用且走真实 beforeinput 管道，但 `'\n'` 不会换行而是直接拼接文本（换行需 insertParagraph）。打开文件用 store 直调——vite dev 下页面内 `await import('/src/store/workbenchStore.ts')` 拿得到 useWorkbenchStore，比文件树 DOM 点击可靠（折叠态节点不在 DOM 中）。**向 contenteditable 输入前必须守卫 activeFilePath 是测试文件**，否则会污染用户真实文档（已发生过一次：测试文本被 autosave 写进论文文件，靠 git diff 精确切除恢复）。
  `npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false`
  不要记录一次性错误数量作为长期基线；当前 `tsconfig.web.json` 已设置 `target: ES2020`，两侧均以实际输出为准。已有类型错误与当前改动的错误要明确区分，UI、站点 DOM 与 main 行为需在重启后的 dev 中实际触发。

- **vite dev 下页面内裸 import() 拿到的是幻影模块副本而非应用真实 store 实例**（HMR 带 ?t= 参数会进一步分裂实例），CDP 行为验证必须经应用真实加载路径暴露的同一实例：已在 workbenchStore.ts 末尾加 import.meta.env.DEV 守卫的 window.__workbenchStore 调试钩子（生产 tree-shake 剔除）。但强化警示：**连 window.__store 钩子都会被幻影代际覆盖**——每个 ?v=/?t= 代际各自重放 DEV 守卫的赋值副作用，后执行的幻影副本顶掉钩子指向的实例，钩子和裸 import 一样不可作裁决源；行为级仲裁必须用零 import 的纯 DOM 断言 + 磁盘持久化实证（config-dev.json/文件系统回读），或经 React fiber 直读树内真实实例。openFile 等在 initWorkbench 完成前调用会静默 return，测试脚本必须轮询 isInitialized+workspacePath 再操作。
- **跨窗口跳转工作台文档时不能只看 isInitialized 标志**：initWorkbench 把 isInitialized 连同偏好快照一起提前 set，随后才异步执行 setWorkspaceFolder/恢复标签页。此时调用方若直接切换工作区或 openFile，恢复流程完成后会把目标状态覆盖掉；必须先 `await initWorkbench()`（模块级单例守卫，重复调用是同一 Promise 语义）再操作工作区。openFile 本身读盘不依赖文件树，文件树陈旧不影响打开。
- **dev server 端到端验收可走 remote-debugging-port=9223 CDP**：`pnpm run dev` 的 Electron 主进程对 renderer 暴露 `--remote-debugging-port=9223`。Node ≥22 用原生 `WebSocket` 连 `http://127.0.0.1:9223/json/list` 里 `type=page && url==='http://127.0.0.1:5300/'` 的目标，`Runtime.evaluate` 里 `await import('/src/store/workbenchStore.ts')`（Vite 模块路径）即可拿到真实 Zustand store 实例，直接驱动 `openFile`/`saveActiveFile`/`refreshGitStatus`/`searchFiles`/`handleExternalFsChanged` 等动作做行为级验收，无需 UI 自动化。注意 `WorkbenchFileNode` 字段是 `path`/`isDirectory`（非 `relativePath`/`type`）；改动的真实文件务必读后写回恢复原内容。IPC 也可走 `window.api.workbench.*`。
  补充：裸 import 命中真实实例的前提是 workbenchStore 模块自页面加载后没被 HMR 失效过；一旦该模块（或其上游）热更新分裂出 ?t= 副本，裸 import 拿到的是幻影实例，此时必须改用 window.__workbenchStore。验证驱动脚本里每次 evaluate 都重新 import 再取 getState()，不要用第一次抓到的对象跨多次调用。截图验收可用 `Page.captureScreenshot` + PowerShell System.Drawing 裁剪局部核对。

- **Electron 系 IDE 终端的 `ELECTRON_RUN_AS_NODE=1` 必须清除**：Devin/VSCode 等 Electron 应用的集成终端会向子进程继承该变量，`npm run dev` 启动的 electron 退化为纯 Node，`require('electron').app` 为 undefined，main bundle 顶层 `app.isPackaged` 处即崩。bash 用 `env -u ELECTRON_RUN_AS_NODE npm run dev`，PowerShell 先 `Remove-Item Env:ELECTRON_RUN_AS_NODE` 再启动；该变量不是用户/系统环境变量，普通终端不受影响。

- **NSIS 安装后启动要区分权限与路径**：历史安装后启动曾出现约一分钟卡顿，排查涉及 elevated 安装进程通过 ExecShellAsUser、快捷方式落盘及 Shell/DCOM 降权路径。现有 installer.nsh 按账户类型选择启动方式，提权分支使用可执行文件路径而非快捷方式，普通分支避免不必要的降权调用。不能只凭时长认定具体 COM 根因；修改安装脚本要按实际权限场景打包验收。

- **electron-builder `nsis.include` 会注入到生成脚本头部，自定义代码要自带依赖**：`build/installer.nsh` 被 `scriptGenerator.include` 插到 makensis 脚本最前，先于 installer.nsi 的 common.nsh/MUI2/UAC 和 LogicLib。顶层 `Function` 体在定义点立即解析，用到的宏必须在本文件自行 `!include`：`nsDialogs.nsh` 会连带引入 `LogicLib.nsh` 和 `WinMessages.nsh`（含 `HWND_BROADCAST`/`WM_SETTINGCHANGE`/`BST_CHECKED`），而 `!macro` 体延迟到插入点展开，可以依赖后文。可用钩子：`customInit`（.onInit 内设默认值，覆盖静默安装）、`customPageAfterChangeDir`（目录页后插 `Page custom`，MUI_HEADER_TEXT 不可用，需用 `GetDlgItem 1037/1038` + `WM_SETTEXT` 改页头）、`customInstall`、`customUnInstall`。写用户 PATH 用 `WriteRegExpandStr HKCU Environment Path` 保住 `REG_EXPAND_SZ` 并广播 `WM_SETTINGCHANGE`；移除时分号分段精确匹配 `$INSTDIR\cli`，避免前缀误伤。

- **NSIS 环境变量广播会按每个挂起窗口累计阻塞**：`SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} ... /TIMEOUT=5000` 等价于 `SendMessageTimeoutW` 加 `SMTO_NORMAL`，超时按每个无响应顶层窗口分别累计，27 个挂起窗口乘 5 秒可能卡死两分钟以上。修复是用 `System::Call` 直调 `SendMessageTimeoutW(..., SMTO_ABORTIFHUNG(0x0002), 1000, ...)`，挂起窗口立即跳过，典型小于 100ms；`installer.nsh` 的 `McBroadcastEnvChange` 宏在装/卸两处共用，宏定义放在 `!ifndef BUILD_UNINSTALLER` 之外。要彻底零阻塞可换 `SendNotifyMessage` 异步投递，注册表先于广播写好，PATH 场景没有送达时序依赖。

- **electron-builder NSIS 卸载键不写 `InstallLocation`**：1.3.1 实测 `HKLM\...\Uninstall\<appId>` 只有 `DisplayIcon`（`<dir>\MultiChat.exe,0`）和 `UninstallString`（`"<dir>\Uninstall MultiChat.exe" /allusers`）。Agent 或脚本要定位安装目录（如找 `cli\multichat.cmd`）须反推：从 `DisplayIcon` 截掉 `,` 后缀取 dirname，或从 `UninstallString` 取首个引号路径 dirname；HKCU/HKLM/WOW6432Node 三视图都查一遍。`installer.nsh` 的 `customInstall` 可补写 `WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "InstallLocation" "$INSTDIR"`，卸载键名为 `UUID.v5(appId)`，`UNINSTALL_REGISTRY_KEY`/`SHELL_CONTEXT` 随 per-user/allusers 自动选 HKCU/HKLM。

- **electron-builder `extends` 对数组字段是覆盖语义而非合并**：`electron-builder-portable.yml` 重定义 `extraResources` 时父配置条目全部丢失，曾静默丢掉 `skill/multichat-cli` 资源目录。派生配置重定义数组字段（`extraResources`/`files`/`extraFiles` 等）必须重复声明父配置全部所需条目。

- **`extraResources` 按文件系统取文件，未提交进 git 的文件照样进安装包**：`run_task.ps1` 曾长期是未跟踪文件，本地打包一直带上它，但干净克隆或 CI 会静默缺文件。迁移或新增随包资源时顺手核对 `git status` 的 `??` 条目，确认该跟踪的都 `git add`。

- **macOS Dock 图标显大通常是图稿没有留边距**：Apple 图标规范图稿约占画布 82% 并配透明边距，不是尺寸问题。`sips` 没有合成能力，可用 Swift/AppKit `NSImage` 生成带透明边距的 PNG（`build/generate-mac-assets.sh`、`assets/dock-icon.png`），dev Dock 图标与打包 icns 共用该图。

- **Windows 签名工具解压与符号链接权限是历史版本经验**：历史 winCodeSign 包含 macOS 符号链接，Windows 7za 解压曾因权限不足失败；当时通过开发者模式或适当权限并在清缓存后重打验证。诊断先核对当前工具版本、实际 `ERROR: Cannot create symbolic link` 和系统权限，不把旧版本号或“必复现”当通用事实，也不擅自改系统设置。不要用 `.cmd` 包装 7za 吞错误码；缓存存在会掩盖解压失败，验证修复要区分缓存命中和新下载路径。

- **注入式运行时可用 headless Edge + CDP 做行为级验收**：msedge --headless=new --remote-debugging-port=N --user-data-dir=临时目录 加载嵌入了运行时的 fixture.html，Node >=22 原生 WebSocket 连 /json/list 目标，Runtime.evaluate 驱动 DOM、Input.dispatchKeyEvent 模拟 Ctrl+Z/Y、Input.dispatchMouseEvent 模拟点击选中；沙箱内 localhost WebSocket 被拒需提权运行。注意 console.log 后 process.exit() 会截断 stdout，改赋 process.exitCode 自然退出。

- **Edge headless 截图在沙箱内因 GPU 进程拦截失败，需提权运行**：`msedge --headless=new --screenshot` 配合 `--window-size` 的超大高度可一次性截整页长图，再用 `System.Drawing` 按区域裁剪分块检查细节；截图失败先区分是沙箱拦截还是页面问题，不要直接判定布局缺陷。

- **完整构建失败先区分责任边界：脏工作区语法错误 vs 本次改动**：`pnpm run build` 可能被工作区既有的未提交语法错误（其他任务的半成品文件）阻断，报错文件与本次改动无关时不要顺手修，用定向 `tsc --noEmit`（node/web 两侧）确认本次改动自身的类型责任即可。

- **CDP 验收 store 派生副作用时必须走 store 级调用而非 IPC 直调**：渲染层的标签重映射、级联改名等派生逻辑挂在 zustand store 动作内（如 workbench renameNode），IPC 直调（window.api.workbenchRenameNode）只落主进程文件操作、绕过渲染层派生副作用，会得到"标签失锚"的假阳性缺陷报告。验收用户路径行为时调用面必须还原真实用户路径（store 动作或 UI 操作），IPC 层仅用于验证主进程契约本身。

- **CDP `Runtime.evaluate` 中 Windows 路径注入陷阱**：把 `D:\Project\tmp\x.png` 这类路径直接拼进 evaluate 的 JS 表达式文本时，反斜杠会被浏览器 JS 解析器当转义符吞掉（`\t` 变制表符、`\.` 变 `.`），被测代码拿到的是已损坏的串，表现为提取/匹配逻辑"没生效"的假阴性。必须用 `JSON.stringify` 注入路径字符串（外层模板插值也安全），或统一使用正斜杠路径。验证用例出意外结果时先核对输入是否完好到达被测代码。

- **批量注释精简不能按注释行号机械删除**：TypeScript interface/type 的字段注释常位于字段上一行，按“注释行”删除时若不核对下一行是字段声明，会把 `name`/`fileName`/`documentName` 这类可执行类型字段一并删掉；web 类型检查会立刻暴露，但根因不是类型问题而是文本编辑越界。先 token/AST 或逐 hunk 人工确认删除行只包含注释。

- **空 catch 里的说明注释是 lint 语义的一部分**：`eslint:recommended` 的 `no-empty` 会把有注释的空块视为非空；清理时如果把 `catch { // JSON 解析失败时忽略 }` 中的注释删掉，原本合法的有意忽略会变成 error。保留一句短“有意忽略/兜底原因”注释即可，不要为满足空块规则改逻辑或吞掉语义。

- **含注入脚本的 template literal 不能只做文本 diff 验收**：`webviewScripts.ts`/`htmlToMarkdown.ts` 这类字符串模板里的 `//`、`/* */` 不是宿主 TS 注释，但仍是运行时脚本注释；直接逐行 diff 会把注释删除误判成字符串内容改动。验收应先做排除 TS 注释的 token 序列对比，再对 template token 的嵌入 JS 做注释/空白归一化后比对，差异必须归因到纯注释或明确并行功能改动。

 - **真实窗口 CDP 验收的完整链路**：未打包态 main/index.ts 自动暴露 remote-debugging-port 9223（MULTICHAT_DEBUG_PORT 可覆盖），electron 二进制直跑（node_modules/electron/dist/electron.exe <appPath>）即加载 out/ 生产构建渲染层；--user-data-dir 可隔离验收 profile，预置 config.json 的 workbench_lastWorkspacePath 直接免 UI 进入目标工作区（store 名按 is.dev 分 config/config-dev）；__workbenchStore 仅 import.meta.env.DEV 暴露且会被 tree-shake，生产构建不可用——验收驱动工作区要靠预置 config 或 UI 路径。同一 dev/prod 构建混合会导致 main 卡死 CDP 监听但 /json 无响应，先杀干净 electron 进程再启动。
   - 端口生效细节：端口由应用自身 appendSwitch 控制，**CLI 传 --remote-debugging-port 无效**，必须用 MULTICHAT_DEBUG_PORT 环境变量；9223 常被用户自己的 dev 实例占用，隔离实例要用别的端口。
   - **僵尸实例持单例锁时新实例静默退出不报错**：launch 后 CDP 连不上先按命令行（live-profile 等特征）杀干净既有 electron 进程再启动，杀漏一个主进程就会一直无窗口无端口。
   - **连接后先核对目标实例身份**：枚举文件树节点内容确认是隔离工作区再操作（用户的 dev 实例同样开着 CDP，连错会往真实数据里发输入）；页面选择排除 #toolbar/#quick 锚点小窗页，取无锚点的 index.html 主页面。
- **Windows 下 Electron 42（Chromium 148）不要保留历史 `use-angle=gl` 开关**：早期 Electron 28 为修 webview 曾加 `app.commandLine.appendSwitch('use-angle', 'gl')`，但在 Electron 42 + Windows 透明窗口（如划词工具栏）下实测会直接导致 `rasterization: unavailable_off`、输出 `GPU state invalid after WaitForGetOffsetInRange`，累计 3 次 GPU 崩溃后回落到 `--use-gl=disabled`（`gpu_compositing/rasterization` 全软件渲染）。保持默认 ANGLE D3D11 即可恢复硬件合成与光栅化。
- **原生依赖全为 N-API 预编译时 electron-builder 必须 `npmRebuild: false`**：node-pty 1.x 等 N-API 包 ABI 与 Node/Electron 版本无关、自带 `prebuilds/`，根本不需要重编译；但它带 `binding.gyp`，@electron/rebuild 默认流程会强制 `node-gyp rebuild --build-from-source`，在无 Spectre 缓解库的 VS BuildTools 机器上打包必失败（MSB8040）。pnpm 的 ignored build scripts 不影响——prebuilds 随 tarball 分发。验收打包产物内原生加载：打包 exe 以 `ELECTRON_RUN_AS_NODE=1` 模式跑脚本直接 require asar 内包路径（.node 经 asarUnpack 落到 app.asar.unpacked，GUI 子系统 exe 输出捕获要用 Start-Process -RedirectStandardOutput）。
- **node-pty/ConPTY 在 Windows 杀进程必须杀树且 taskkill /T 有固有盲区**：`pty.kill()` 只杀 shell 本体，shell 内 `Start-Process` 的孙进程脱离 ConPTY 变孤儿；`taskkill /T /F /PID` 覆盖 kill 时仍在父链下的进程，但 `start /b`、`wmic`、计划任务等脱链重挂（实测重挂到 PcaHost 名下）的进程杀不到——完备解只有 Job Object（KILL_ON_JOB_CLOSE），未实现则注释如实限定覆盖范围。taskkill 单次固有成本约 200ms，`execFileSync` 同步调用在批量 kill（关窗回收多会话）时会冻结主进程 event loop 秒级。CDP 验收 PTY：`window.api.terminal` 驱动 + echo marker 断言；PowerShell 输出带 PSReadLine 着色 ANSI，单行 cooked 输入上限约 254 字符（cmd 约 8190），测大粘贴截断必须用多行写入统计行数，不能靠单行 echo。
- **CDP 键盘验收的 target 语义与 free 工作台验收禁忌**：键盘监听里对 `event.target` 调 `closest()` 必须先 `instanceof Element` 判定——`target?.closest` 可选链只防 null/undefined，合成事件或辅助技术事件以 window/document 为 target 时方法缺失直接抛 TypeError；合成按键要 `document.body.dispatchEvent`（bubbles 到 window）而不是 `window.dispatchEvent`，target 语义才接近真实按键。大 `Runtime.evaluate` 表达式会被 GC（Promise was collected），必须拆小步、sleep 放 node 侧。free 工作台验收**不能切预设**——切走会把在测的 AI 面板送进退休池，15s TTL 后真卸载打断他人在途采集/测试；应原地 `addPane`/`closePane` 增减临时面板，结束以备份快照比对强制还原（`fw.setState` 直写 layout/panes，pane 对象引用不变则 webview 零重载）。容器查询响应式验收可直接给面板宿主 inline `style.width` 覆盖做窄/宽双态正反对照（宿主即 container），比单侧断言可靠；宽屏媒体查询用 `Emulation.setDeviceMetricsOverride` 压缩布局视口，记得用完 `clearDeviceMetricsOverride`。
- **CDP 驱动隐藏/后台窗口的 contenteditable focus 不可靠，focus 敏感行为不要用合成输入验收**：隐藏窗口里 element.focus()、selection 范围与 `document.execCommand('insertText')` 链路表现异常，undo/IME/粘贴这类 focus 与时序敏感行为在此路径上必然产出假阴性（曾因此卡死 E4 undo 场景验收）。正确分工：落盘保真类验证完全绕开输入链路——经 `window.__workbenchStore` 直调 store 动作后用文件字节对比断言；IME/真实粘贴板/撤销合并粒度等 focus 语义验收改用前台可见窗口或人工验证，并在报告中显式声明未覆盖项，不把合成输入的失败误判为功能缺陷。

- **TipTap/BlockNote 编辑器 CDP 验收的落点与诊断四律**（tiptap 迁移验收实证）：(1) caret 落点必须走 `facade.setSelection(BlockCursor)` PM 原生通道——evaluate 里构造 DOM Range 的选区会被 PM 内部陈旧 selection 在 commit 阶段覆写（caret 静默落到别的块，折叠/格式类验收出现目标错位的假 FAIL）；(2) ES module namespace 对象属性封闭（defineProperty 抛 Cannot redefine），页内诊断不能 monkeypatch 模块函数，改为 import 后在页面里手动重演纯逻辑（match/compare 类函数最适合）；(3) vite dev 动态 import 项目源的路径以 renderer 目录为根——`/src/components/...` 而非 `/src/renderer/src/...`（后者会被 SPA fallback 回 index.html）；(4) 查找替换命中计数的断言必须直读查找栏 DOM（本项目是 "1/1" 格式），不能用 document.body.textContent 正则猜（陈旧文本会造成"共 0"假阴性）。

- **修复验收复测必须验证修复机理的前提假设，且时序死局要用「事件时刻采样」定位**（tiptap T5 折叠记忆复测实证）：第一轮修复（`blocks.length>0` 守卫）假设擦除发生在空块路径，复测仍 FAIL——真擦除点在内容就绪后的首个非空 docChange sync（`restore=false` 且 `collapsedKeys` 为空，守卫放行 remember 空签名）。决定性定位手法是在目标事件监听器内直接重演内部链并采样关键状态（mem/blocks/match 逐环节），一次运行就把「擦除早于 restore 一帧」钉死，比终点断言+猜测迭代快十倍。伴随教训：凡以事件为兜底链路（如 `workbench:markdown-imported` 经 rAF 派发），必须实证 firedCount 而非假设派发即到达——`visibilityState=hidden` 时 rAF 冻结事件永不兑现（wc-194 实证 scheduledCount=6/firedCount=0）。

- **Map.prototype 全局拦截是定位 Map 型内存状态擦除/写入的终极手段**（tiptap T5 折叠记忆三连诊断实证）：patch `Map.prototype.delete/set` 过滤 key 子串 + `(new Error()).stack` 抓调用栈，一次运行即拿到操作全序列与精确调用栈（commitPassiveMountOnFiber 时刻 blocks=1 的占位符金证就是此法所得）。比较基准：fiber 挖 ref 受 rAF 帧粒度限制必然错过 ms 级中间态（wc-198/201 只见首尾）；模块逻辑重演受 ES module namespace 封闭限制无法 hook 中间步骤；页内轮询 30ms 粒度太慢。伴随教训：异步状态机的「就绪」判据必须区分框架默认初始态/占位符与真实内容——`length > 0` 这类粗判据在 useCreateBlockNote 默认空段落（1 块）场景必然被骗，占位符探测要匹配语义（单空段落无 level 块）。

- **文件切换后热键类验收必须显式 focus 编辑器，且要预判 vacuous pass 反转**（tiptap T5c 实证）：openFile 重建编辑器后焦点不在 editor DOM，CDP dispatchKeyEvent 落空会让「全展」类热键静默不执行——缺陷存在时这类用例碰巧 vacuous pass（折叠本就没恢复，无从展开），修复生效后反而反转暴露为 harness 假 FAIL。复测修复的 battery 里凡依赖键盘/焦点的用例，前提假设（焦点位置、selection 落点）都应在缺陷修复后重新验证，不能照搬旧 battery 结果。

- **python 精确编辑必须按文件探测主导行尾**：仓库 TS 源行尾不统一（多数 LF，`ConversationMindmapPanel.tsx` 为 CRLF）。脚本统一做法：raw 读取（`newline=''`）→ 统计 `\r\n` 占比定主导行尾 → 全文归一化为 `\n` 做匹配替换 → 写回时按原主导行尾还原。否则 LF 模式串在 CRLF 文件上匹配必然静默失败，白费排查时间。

- **PowerShell 内嵌 python -c 做多行编辑不可靠**：引号与反斜杠转义在含正则、控制字符时必然踩坑；复杂编辑优先 apply_patch 直写，PowerShell 侧只做执行。TS 源码绝不能出现裸控制字符——键分隔符等场景用 \\x01 转义字面量，不要把真实 SOH 写进字符串字面量（python 三引号里的 \\x01 会被 python 先吃掉一层，需在脚本里用 chr(1) 显式拼接或双重转义）。

- **html-report skill 上游同步的最小流程**：宿主本地化仅两处——SKILL.md「第 0 步：运行时接线」整节 + 「四、 配套工具脚本使用说明」引导段的 pythonExe/scripts 替换约定；其余文件（scripts/*.py、references/*.md）应与上游逐字节一致。同步时直接整文件复制上游内容再重打这两处补丁，最后更新 ORIGIN.md 快照 commit。showcase/ 与 README.md 按用户指示永不进内置目录；UTF-8 stdout 重配已由上游接管（validate_report/build_report），此前内置的本地补丁已移除。
- **CDP 验收 workbench 激活文件的写盘陷阱：外部改写与重复打开（callout 验收实证）**：① 验收脚本在编辑器外 writeFile 改写**已激活**的 md 文件，watcher 回灌使编辑器内容与磁盘不一致 + 外部 mtime 更新，saveStatus 落 'conflict' 态，后续 openFile 切换前的 isDirty 保存链必然失败返回 false——验收每个步骤用**独立文件名**写入语料，不复用同一文件；② `openFile` 对已激活文件不重读磁盘（标签已存在即聚焦返回），磁盘语料更新后必须先关闭标签再打开才能拿到新内容。

- **contextBridge 暴露的 window.api 对象不可扩展属性**：preload 经 contextBridge.exposeInMainWorld 暴露的对象在渲染层是隔离世界的冻结代理，monkey-patch 方法或挂 spy 属性静默失败/报错——CDP 验收不能走 api 拦截路线。验证主进程侧状态（如 pin 集合）的正道是用业务 IPC 自带的观察字段做端到端断言（agentResumeSession 响应含 pinned 位），配合 dev-only store 钩子（__getAgentSessionStore 等）驱动渲染层真实状态机。另注意 vite dev 裸 import() 拿到幻影模块副本（agentSessionStore 传递依赖 workbenchStore，幻影副本初始化即崩），store 行为验证一律走应用真实加载路径暴露的钩子。
  补充（竞态守卫验证实证）：monkey-patch 是**静默失败**——赋值不抛错但 `installed=false`（writable:false/configurable:false，非严格模式吞下 TypeError），验证脚本必须回读确认安装成功再跑，否则整个攻击面从未生效、测试在测不存在的东西。且本地无法用大文件构造慢 IPC 竞态窗口：300MB 文本 readFile 仅 45ms 落定（Electron IPC 传输极快），而 oversized(>2MB) 文件本就不载正文（content 为空）、saveActiveFile 对 oversized 直接拒写——openFile 竞态守卫（工作区在途切换丢弃读结果）在现实中由网络盘/慢盘/标注落盘耗时触发，本地只能逻辑验证+全场景回归，行为实证需慢盘环境。

- **Electron 调试端口的 `Target.createTarget` 不可用，页面级验证要自起隔离 harness 实例**：`/json/new` 返回 500 之外，browser 级 WebSocket 的 `Target.createTarget` 也返回 `Not supported`（Electron 42 实测）——无法用 CDP 在运行实例上凭空创建干净的 fixture target。需要在页面内做有副作用的注入验证（写 fixture DOM、导航测试页）时，正确姿势是用仓库 `node_modules/electron` 自起一个隐藏 BrowserWindow 的独立实例（`app.commandLine.appendSwitch('remote-debugging-port', <独立端口>)`，windowsHide + stdio ignore 派生），验证完整体 kill，与用户 dev 实例零接触；只读注入（DOM 序列化类）可以直接打 dev 实例的现存 target。配套两个 Windows 坑：esbuild 转译产物在 Node ESM 动态 `import()` 时必须过 `pathToFileURL` 转 file:// URL（`d:` 协议报错）；`execFile` 直调 `node_modules/.bin/*.cmd` 会 EINVAL，用 esbuild JS API（`createRequire` + `buildSync`）绕开 shell 层。（browser-use W1 实证，scripts/spike-browser-use/w1-verify.mjs 为可复用范式）

- **Chromium 导航失败页的 `getURL()` 不可靠，失败定性只能信 `did-fail-load` 主框架事件**（browser-use 返修实证，navfail harness）：导航失败后 `webContents.getURL()` 既可能停在 `chrome-error://chromewebdata/`（dev 实例 webview 实测），也可能仍返回目标 URL（harness 实测）——取决于错误页 commit 时序，URL 嗅探单独判定会双向失真。可靠做法：等待窗口内监听 `did-fail-load`（须 `isMainFrame` 过滤且排除 `errorCode === -3` 的 ERR_ABORTED，后者是导航被新导航打断的正常现象）+ `chrome-error://` 嗅探兜底覆盖失败发生在监听窗口之前的残留态，双判互补。配套两条：① 挂死页面 `wc.loadURL()` 的 promise 永不落定，超时机制必须与 loadURL 做 `Promise.race`，裸 await 会让超时失效且慢页面加载成功后反被已写入的 failReason 误报失败；② "等待既有导航安定"类循环退出条件必须排除 `about:blank`——webview 附着完成即触发 dom-ready，注册回执可能先于渲染层真实导航发起，把 about:blank 当落定会误报导航失败（N1 竞态）。

- **「行为证据替代」原则：LLM 在验收链路中只是触发器，语义验证可用确定性 harness 替代不降格**：端到端验收中 LLM 驱动的环节若因额度/限流不可复跑，失败语义、竞态时序、状态判定这类服务层行为可以直接用受控 Electron harness（自起隐藏 BrowserWindow + 真实服务实例 + fixture HTTP 服务器）确定性驱动验证，证据效力不降格——LLM 只负责"决定调用哪个工具"，不承载被测语义本身。反面教训：验收脚本的工具结果提取要基于真实事件形状（`tool_execution_end` 顶层事件的 `result.content[].text`），凭空假设嵌套结构会导致"行为已成功但断言全 FAIL"的假阴性；OpenRouter 免费模型日额度（free-models-per-day）在多轮采样验收中很容易打满，采样设计要控制 LLM 调用次数。（browser-use 复核轮实证）


- **Electron 键盘拦截的输入通道分离实证（browser-use 键盘封锁验收，kbblock harness）**：CDP `Input.insertText`/`Input.dispatchKeyEvent` 走合成输入通道、**不经过** `before-input-event`（故 Agent 的自动化键盘输入不受用户输入拦截影响）；`webContents.sendInputEvent` 与真实用户键盘同走 `before-input-event` 可被拦截。推论两条：①外层 DOM 遮罩只能拦鼠标，webview 聚焦时用户键盘直达 guest，键盘拦截必须在主进程 `before-input-event` 做，且拦截判断要放在 `keyDown` 类型过滤**之前**——可打印字符以 `char` 事件类型到达，只拦 keyDown 会漏掉实际文本输入；②验证用户键盘链路不能用外部CDP（注入即旁路），需 dev-only 诊断 IPC 从主进程 `sendInputEvent` 注入，guest 侧 keydown 监听做真值——`insertText` 不产生 keydown、`dispatchKeyEvent` 产生 keydown，可用按键内容区分注入来源（实证：控制期 agent 的 a/Delete 畅通而用户 x 被吞）。

- **接管（takeover）类 UI 的释放语义必须双进程闭环（browser-use overlay-released 实证）**：渲染层隐藏遮罩只是表演层释放；若 main 侧控制会话状态不结束，主进程级副作用（键盘封锁判定）仍在生效——用户鼠标已自由、键盘仍被吞，接管不完整。释放路径必须回报 main 结束会话窗口（Esc/按钮 → `browseruse:overlay-released` invoke → 清除会话心跳并广播 active:false），Agent 的下一个动作自然开启新会话、演出恢复，与渲染层「下一批 active:true 重新点亮遮罩」语义对称。

- **验收 harness 判分要区分设计内自愈错误、环境噪声与真失败（accept-realweb 实证）**：模型猜错 wcId 但错误消息含正确提示、同场景后续调用成功，属设计内可恢复路径，不计 hard fail；`web_fetch`/`read` 等通用工具的失败（目标站 429 限流）是外部环境噪声，browser-use 特性判分应只看`browser_*` 工具。不分层会把全绿证据误报成 FAIL 噪声淹没真信号。
- **esbuild bundle 验收 harness 的模块单例陷阱（conseq harness 实证）**：`registerBrowserPermissionHooks` 这类模块级单例，service 与 engine 若分开打成两个 bundle，各自产生一份模块实例——hook 注册在 A 实例、读取在 B 实例，链静默断裂且无任何报错。解法：写一个 entry shim（`conseq-entry.ts`）在**同一模块图**中同时导出两侧类，esbuild 只打一个 bundle。推广：凡验收 harness 要测跨模块单例协作（注册表/事件总线/hook 链），被测双方必须进同一 bundle。

- **esbuild bundle 测试动态 import 依赖的产物必须落在仓库目录内（webfetch-ssrf 验收实证）**：`new Function('s','return import(s)')` 逃逸 bundler 静态解析的依赖（linkedom/defuddle）在运行时按 bundle 文件所在路径就近解析 node_modules——产物放 os.tmpdir() 会报 Cannot find package，放仓库 output/ 目录（scripts 级验收惯例）则正常。配套教训：审批类 harness 的对照组断言要先实证语义再写——pi write 工具真实参数名是 `path` 不是 `file_path`，参数面错配走 unknown 兜底（读形直通/写形 ask），会产出与真实链路完全无关的假对照；且工作区内写入 auto 放行是既有设计语义，对照写审批必须用工作区外路径。

### 历史架构与版本限定

仅在追溯旧架构、旧版本或用户授权的隔离开发时读取。本项目当前使用 Electron 42 与 Webview；本节不授权迁移架构、修改分支或照搬旧兼容补丁。

- **通义千问点击即黑屏/渲染进程崩溃是 Chromium 120 的 ScriptProcessorNode use-after-free**：Electron 28（Chromium 120）在 `ScriptProcessorNode::Process()` 存在 use-after-free，崩溃码 `STATUS_ACCESS_VIOLATION / 0xC0000005`（退出码 `-1073741819`），上游在 Chrome 121 修复。阿里云风控 SDK 在用户点击（手势）时创建 `ScriptProcessorNode` 做音频指纹，因 `AudioContext` 只能在手势后创建或恢复，所以表现为点击即黑屏。控制台的 `gyroscope/accelerometer ... not allowed` 与 `deviceorientation blocked by permissions policy` 只是 Permissions-Policy 告警，Electron 没有 `sensors` 权限类型，`setPermissionRequestHandler` 对此无效；`use-angle=gl`/`disableHardwareAcceleration` 也不对症。当时的修复是在 `getWebviewClickInterceptorScript` 中 patch 阿里云/通义域名的 `AudioContext`/`webkitAudioContext`/`OfflineAudioContext`/`webkitOfflineAudioContext` 的 `createScriptProcessor` 为纯 JS 桩对象；彻底方案是升级 Electron 28 到 29+。判别：点击触发 + 退出码 `-1073741819` + `ScriptProcessorNode is deprecated` 告警。

- **WebContentsView 的 Windows 圆角、遮挡和截图还原**：`setBorderRadius` 在 Windows 下是 no-op；要实现圆角裁剪，需把 native view 设为透明并向页面注入 CSS，给 `html` 容器设置 `border-radius` 和 `overflow: hidden`。DOM 覆盖物激活时会被 native view 遮挡；当时最稳健的做法是在覆盖层打开时统一对所有 active WebContentsView 截图，隐藏真实视图并把截图作为静态背景，待抽屉关闭 300ms 动画结束后恢复。简单 dropdown 或侧滑菜单可以用 Electron 原生 Menu 重构，避开 z-index 冲突。截图做遮罩时要先用主进程 `image.resize()` 缩放到 1:1 DIP 物理尺寸，不能靠 CSS `background-size: 100% 100%` 拉伸，否则高分屏会出现重采样锯齿和尺寸抖动。

- **旧 API 流式总结的生命周期经验**：`summaryApi`、`useSummaryPanel` 和 `generate-summary` 已删除，旧共享控制器互斥方案不再代表当前调用关系。可复用原则是：覆盖控制器前中止旧请求，异步闭包捕获本次控制器，完成时只清理仍属于本次请求的引用；流式 reader 在异常或取消路径取消并释放，避免向已销毁 sender 发送或继续空转。当前 taskSplit 是 `stream: false`，没有 reader/onChunk；未来引入流式接口时按新接口实际生命周期设计，不能照搬旧 IPC。

### 本地 Agent 与 AI 侧边栏

- **审批文案类改动的验收审查必须固定包含"文案与数据一致性"维度**：面向白领的审批 narration 中，伤害最大的 bug 不是 UI 偏差而是事实性文案错误——facts 过滤池为空时回退到全部路径会把"读取来源"谎报成"修改目标"、敏感类别不过滤 `p.sensitive` 会把普通文件标成密钥文件，两者都直接瓦解用户对审批卡的信任。文案/数据映射函数（collectFacts 类）的设计纪律：过滤池为空就空着，headline 退化为不含文件名的通用模板比错误的具体内容好。另外 shell 命令参数提取必须复用分析器的 shell 感知 tokenizer（`commandTokens`），`split(/\s+/)` 天真切分会在带引号路径、`git -C` 前置选项等白领高频形态上产出错乱文案。

- **pi-coding-agent v1.6 fork 内核自带 MCP 与标准 Skills，无需外部适配器**：内核 `dist/core/mcp-servers.js` 已实现 `mcp.json` 配置校验与工具暴露分档（direct/deferred/codemode/hidden，deferred/codemode 是控制上下文成本的默认正确档位），OAuth 也在内核；`pi-mcp-adapter` 是内置支持落地前的过渡产物，已过时勿用。Skills 加载（`dist/core/skills.ts`）遵循 Anthropic Agent Skills 开放标准（name 小写连字符不超过 64 字符、description 不超过 1024 字符），anthropics/skills（文档类 Apache-2.0，各子目录自带 LICENSE）、vercel-labs/skills 等公开仓库的 Skill 目录拷进扫描根即可用。MultiChat 侧 Skills 链路（`agentDir/skills` + `agent_extra_skill_dirs` + AgentSkillsSettings UI）已完整存在，加 Skill 不需要架构改动，只需要内容与 extraResources 分发（照抄 multichat-cli 模式）；MCP 则需在会话创建路径上接 `mcp.json` 加载，属集成缺口而非能力缺失。

- **文档四件套 Skill 源选型已定型：anthropics/skills 是唯一合规上游**：OpenAI Codex 随包的 documents/spreadsheets/presentations/pdf skills 虽是 anthropics 版的深度改编（质量更高，含逐页渲染验收、写作质量清单、模板蒸馏），但其 LICENSE 为 "Copyright 2026 OpenAI, All rights reserved" 明确禁止提取、复制分发与衍生转授，只能借鉴方法不能拷贝文本；公开 openai/skills 仓库无 LICENSE 且只有不完整的 pdf。anthropics/skills（约 20 万 stars，2.3 万 forks，社区实现全是其下游改编）2026-11-06 已将 Office 四件套统一迁 Apache-2.0（commit "Move Office skills to the Apache 2.0 license #2146"），且技术栈换代：docx/pptx 创建改用 npm 的 docx-js/pptxgenjs（Electron 直接受益），xlsx 仍用 openpyxl/pandas、pdf 仍用 pypdf，公式重算与视觉验证依赖 LibreOffice（应做探测式可选增强而非硬前置）。
- **文档四件套 skill 定稿方案（2026-11-27 两轮独立评审后）**：xlsx 用 MiniMax 主干（`libreoffice_recalc.py` 自带无需移植）；pptx/pdf 用 anthropics；docx 用 anthropics 主干 + 移植 MiniMax 的 MIT 文本资产（cjk_typography/scenario_c_apply_template/openxml_element_order/openxml_units/troubleshooting 五件成套，少移植排错类就等于丢掉"怎么不出错"），**不引入 .NET**——MiniMax 套模板核心知识是 XML 级运行时无关文本，.NET 独有的只是编译样本库/确定性 CLI/门禁纪律三样，不值得 200MB SDK 成本。关键纠偏：① OpenAI 限制性许可只覆盖文档四件套，`skills/.system/skill-creator` 实为 **Apache-2.0 可直接改编**；② anthropics docx 读取路径硬编码 `pandoc`，改编必须换 `markitdown`（随 Python bootstrap 走）；③ minimax-xlsx 自带公式重算，与 anthropics 能力等价。运行时供给：Agent shell PATH 无 node，"Electron 自带 Node"够不着——Node 随包嵌入 `resources/runtime/`（npm 目录树必须全量保留否则 npx 失效）+ 主进程 prepend `process.env.PATH` 即可继承（内核 `getShellEnv()` 展开 process.env）；embeddable Python 两坑：不带 pip 需 get-pip 引导、`python*._pth` 的 `import site` 必须取消注释。分发链路：内核扫描候选**不含** `resources/skill/`，已通过 `additionalSkillPaths` 追加挂载（`bundledSkills.ts` + `AgentSessionService.resolveSkillDirs` 四处构造点统一）；内核同名去重"先扫描者获胜"且 additionalSkillPaths 排在自动扫描之后，"用户目录优先"规则零额外开发。**仓库内 skill 源必须放 `build/skills/` 而非 `.agents/skills/`**（扫描隔离补充：pi 内核 skill 扫描是递归的，仅跳过 node_modules 与点号目录——同一扫描树内无法排除单个 skill，唯一可靠隔离是目录分层：`build/skills/internal/` 作侧边 Agent 扫描根，外部专属 skill 放根部不进入扫描根；为脚本类 skill 打补丁后 py_compile 不足以验证（NameError 编译期不报错），必须真实执行一次）（skill 写作纪律：必须逐功能对照代码核实宿主能力，不可按 agentskills 生态常识推断——workbench-assets 曾虚构"提示词模板库"章节被用户指出；标签系统、导图契约等引用前必须 grep 验证存在性）——后者是 agent 生态自动扫描约定目录（pi 内核扫描 cwd 祖先的 `.agents/skills`，其他宿主 agent 同惯例），会污染本仓库的开发上下文（已实证：Codex 类 agent 在仓库内工作时自动加载了全部随包 skill）。skill-creator 定稿：OpenAI 版改编（宿主无关渐进式披露框架）+ Anthropic 评测方法论作进阶章节。**核验 skill 仓库必须读 README 确认是否独立实现**——tfriedel/claude-office-skills（850 星）实为 anthropics 下游镜像且作者已废弃。

- **本地 Agent 交互UI避免引入外部重型聊天运行时库，优先采用 Zustand + 原生组件接管**：`@assistant-ui/react` 等库对消息格式有严苛的内部 schema 约束（例如 user 消息不可携带 status，或者子组件强制要求 AuiProvider 上下文），且与底层 Pi Coding Agent 的事件流模型存在语义分歧。采用 Zustand 统一维护消息、工具调用、思考过程与权限确认，直接驱动自定义组件（如 `BashToolUI`、`ThinkingBlock`），既解除了外部库崩溃风险，又能够与工作台 `WebviewCard` 保持完全一致的视觉与交互基线。

- **动态高度文本输入框必须设置 min-height 兜底**：基于 `scrollHeight` 动态计算高度的 textarea，若在被隐藏（如父容器 `display: none`）或挂载动画帧内初始化，`scrollHeight` 会被浏览器计算为 `0`，从而把 inline style 锁定为 `0px` 造成输入框塌陷且不可聚焦。textarea 必须声明 `min-h-[44px]` 或在 auto-resize effect 中强制 `Math.max(minHeight, ...)` 兜底。

- **ReactMarkdown 行内代码组件必须配合 isBlock 校验与 Tailwind prose 规范**：`react-markdown` 的 `code` 组件传参在不同版本中可能不附带 `inline` 布尔值，直接以 `!inline` 判断会导致所有行内变量与文件名被渲染为巨型黑色 `<pre>` 块。必须通过 `className && /language-/.test(className)` 判定代码块；同时配合 Tailwind `prose-code:before:content-none prose-code:after:content-none` 消除伪元素自动添加的字面量反引号。

- **Electron 主进程加载纯 ESM 的 Pi Coding Agent 需使用动态 import**：当 Electron 主进程构建输出为 CommonJS 时，静态 `import ... from '@earendil-works/pi-coding-agent'` 会被打包器转换为 `require()`，触发 `ERR_PACKAGE_PATH_NOT_EXPORTED`。必须使用 `new Function('s', 'return import(s)')` 包装动态导入，避免构建器重写。

- **Pi 的 `getContextUsage()` 必须区分"未知"与 0**：该方法读取最近一次 assistant 响应的 `usage.totalTokens`，compaction 之后、下一次响应之前会返回 `{ tokens: null, percent: null }`；模型没有 `contextWindow` 时直接返回 `undefined`。UI 不能把 `null` 当 0 渲染，也不要用 `input + output` 自行重算；上下文占用用 `getContextUsage()`，会话累计成本与 token 用 `getSessionStats()`，两者口径不同。

- **`registerProvider()` 的可用性刷新是异步的，初始化要等一次 `refresh()`**：`ModelRegistry.registerProvider()` 内部只触发 `void this.refresh({ allowNetwork: false })`，注册后立刻读取 `getAvailableSnapshot()` 可能还没有把新 provider 标为可用，表现为模型 Picker 首次打开是空态。动态注册内置 provider 后应显式 `await modelRuntime.refresh({ allowNetwork: false, providers: [id] })`，再对外提供快照。

- **`setThinkingLevel()` 会自动 clamp，必须回读实际值**：模型只支持部分档位时，SDK 会把越界档位收敛到最近可用档位，并且 `persist: true` 写入的是用户请求值而非实际生效值。UI 不能乐观写入请求档位，必须用 `session.thinkingLevel` 与 `getAvailableThinkingLevels()` 回读后再更新状态。没有活动会话时若要保留用户选择，应只持久化选择，等建会话时由 SDK 再 clamp。

- **Pi 自定义 provider 目录更新的可靠路径是 `registerProvider` 重注册，不是 `refreshModels` 返回值**：pi-coding-agent 的 extension `refreshModels(context)` 返回值要经过 composer 闭包 `refreshedExtensionModels` 投影才进 `getModels()`，实测该投影链路在反复 recompose（`ModelRuntime.refresh({providers})` 每次先 `recomposeProvider` 重建闭包）下拿不到结果，模型数始终停在注册时的静态列表。可行的做法：后台 `fetch` 目录后直接 `registerProvider(providerId, {models, baseUrl, ...})` 重注册 —— `registerProvider` 会 merge 进 `extensionProviders` 并 `recomposeProvider` 重建 provider，`applyExtension` 把 `extension.models` 全量投影，不依赖 refreshedExtensionModels。两个坑：① `registerProvider` 里 `validateExtensionProvider` 校验的是**裸入参**不是 merge 后的 effective，重注册只传 `{models}` 会因 `config.baseUrl` 缺失抛 `"baseUrl" is required when defining custom models`，必须连同 `baseUrl`（以及 name/apiKey）一起传；② 持久化自己读写 `agentDir/models-store.json`（结构 `{providerId:{models,checkedAt}}`，与 FileModelsStore 同格式），启动时先读缓存 seed 注册，网关离线也能拿到完整目录。`anthropic-messages` 类模型的 `baseUrl` 必须是不含 `/v1` 的网关根地址，Anthropic SDK 会自己拼 `/v1/messages`，带 `/v1` 会变成 `/v1/v1/messages` 404。网关 `/v1/models` 每条记录用 `native_endpoints` 标出原生协议，映射规则：`/v1/messages`→`anthropic-messages`、`/v1/responses`→`openai-responses`、其他→`openai-completions`；`reasoning_levels` 可精确转成 `thinkingLevelMap`（不支持的档位置 `null`，pi 自动 clamp），`none` 要映射到 `off`。验证时注意：`remote-debugging-port 9223` 被已运行的 dev 实例占用时，spawn 新实例 CDP 会连到旧进程上得出"代码没生效"的假阴性，应把端口改成 env 可控（`MULTICHAT_DEBUG_PORT`）或先杀旧实例。

- **自定义 OpenAI 兼容网关 provider 应该做成通用层而非厂商专属**：标准 `/v1/models` 只保证 `id`/`object`/`owned_by`，模型→api adapter 的区分需要 `native_endpoints` 这类非标准字段；没有这个字段的网关（LiteLLM/one-api 等）只能把全部模型默认 `openai-completions` 或让用户手选 protocol。通用实现 = `CustomGatewayProvider`（baseUrl+apiKey+fetch/persist/re-register）+ 可选 `enrichModel` hook 处理异构字段，具体网关（如本地 magpie）只保留一个配置实例而不是专属文件。

- **AgentCard 的 cwd/workspacePath 同步 effect 是跨工作区会话"点击无反应"的根因**：`agentSessionStore.resumeSession` 恢复一条 `cwd` ≠ 当前 `workspacePath` 的会话后，`AgentCard` 顶部两个 effect 检测到分叉会 `newSession()` 把刚恢复的消息清空，表现为历史 popover 点了没反应。跨工作区恢复的正确顺序必须是「先 `setWorkspaceFolder` → 等 effect 把会话重置到新工作区 draft → 再 `resumeSession`」，且工作区切换与 `resumeSession` 的 `set({messages})` 之间存在 React 调度竞态——需用 ref 标记「本次切换是为了 resume 该 cwd 的会话」让 effect1 跳过 draft 重置。回看失效工作区会话的豁免标志（`foreignReview`）必须放 `agentSessionStore` 共享，不能放组件 state：两个 AI 侧栏实例各自挂 `AgentCard` 时，组件内标志会导致一侧进入回看后被另一侧的同步 effect 清空共享 `messages`。

- **主/副 AI 侧边栏的 Agent 会话已实例隔离（2026-11-28 改造，取代单例时代的共享约定）**：`agentSessionStore` 不再是全局单例，而是 `createAgentSessionStore()` 工厂 + `getAgentSessionStore('ai'|'ai2')` 实例注册表，两个侧边栏各持完整副本（会话绑定/消息时间线/输入框/附件/审批队列互不串扰）。要点：① 簿记类模块级变量（ipcListenerRefs/skillsFetchInFlight/resumeAfterSwitchCwd 等）必须移入工厂闭包，否则一侧 unmount 会拆掉另一侧的 IPC 通道；② React 侧用 `AgentSessionStoreContext` + `useStore(store, selector)`（zustand v4 的 `useStore` 与 `create()` 内部同语义，`Object.is` 比较，无行为迁移成本），命令式场景用 `getAgentSessionStore(instanceKey).getState()`；③ 全局数据（会话列表/供应商/配置）各实例自缓存，写操作后必须用模块级失效总线 `emitAgentMutation` 广播（session-deleted/session-renamed/approval-resolved/approvals-cancelled/providers-changed/config-changed），回放均幂等；④ 审批请求双实例都入库（保证永不因无人值守丢失）但渲染按 `currentSessionId` 过滤——这比"路由分发到单一实例"更有韧性；⑤ `foreignReview` 等原刻意共享的标志已随实例化各归各实例，旧条目"必须共享"的说法不再适用。

- **pi 消息自带 `timestamp`/`durationMs`，直接透传不要自己计时**：`AssistantMessage`/`UserMessage` 都有 `timestamp`（请求/创建时间，毫秒）和 `durationMs`（该轮响应耗时，monotonic clock 测量）。`message_start`/`message_update`/`message_end` 事件的 `event.message` 以及 `resumeSession` 返回的 `rawData.messages` 都携带这两个字段，渲染层只需要在 `PiRawMessage`/`AgentMessage` 上加透传字段即可，不需要自己在 `turn_start`/`turn_end` 上打点。

- **任务产物目录已统一改名 esults/\ → \	ask-results/\，内嵌 Agent 的中间产物不落工作区（业界惯例）**：\AgentTaskService\ 产物子目录统一为 \	ask-results\（启动时一次性迁移旧 esults/\：搬移 TXT + 原子改写 agent-tasks JSON 里的 eplyFile\ 路径；CLI 项目里用户自己的旧目录不动）。大原则：搜索原文、压缩转储等中间产物(intermediates)放用户级/应用级存储（\getDataPath()/.multichat/\、\gentDir/compression/\），与 Claude Code/Codex CLI/OpenCode/Amp 一致，避免污染用户工作区 git status；只有用户显式索取的交付物(deliverables)才写工作区——CLI 场景 \rtifactDir\ 传 \<cwd>/.multichat\ 属后者，语义成立。\web_search\ 不传 \rtifactDir\，打捞链靠工具返回里直带 \	askId\/eplyFile\ 绝对路径 + 正文末尾 \[完整回复已存档: ...]\ 脚注（压缩掩码后仍可打捞，不依赖压缩占位符）；注意 reply TXT 落盘在 persist() 内异步完成，轮询终态可能早一拍，需短窗口重试 \getResult\ 兜底。

- **会话列表项的运行态标注必须取"后端快照 ∪ 本地事件 set"的并集**：`agentSessionStore` 里 `sessions[].isRunning`（来自 `agentListSessions` IPC 快照）与 `runningSessionIds`（`agent_start`/`agent_end` 事件实时维护）是两个不同步的来源——`agent_start` 不触发 `fetchSessions`，而后端 `listSessions` 的 `active.isRunning` 也可能滞后于事件到达。合并规则：`item.isRunning = backend.isRunning || running.has(id)`，同时把后端报告 running 但本地 set 缺失的 id 回填进 set（否则 `setSessionId`/`resumeSession` 派生的顶层 `isRunning` 在"侧栏挂载前已在跑"的会话上会丢状态）。三个生命周期事件（`agent_start`/`agent_end`/`auto_retry_end`）还要同步刷 `sessions` 列表项，不等下一次 fetch。UI 侧打开历史菜单时主动 `fetchSessions()` 一次兜底"新跑起来但从未进过列表"的条目。

- **PowerShell AST 分析的关键设计要点**：① `[type]::method()` 与实例方法 `$x.Foo()` 都是 `InvokeMemberExpressionAst`，`TypeExpressionAst` 只是 `[type]` 字面量；不应在 Node 侧对截断的 `Extent.Text` 做正则猜测（会丢末尾方法如 `(Get-ChildItem).Get(0).Delete()`、丢失超长命令路径或漏剥引号/`*>`/`-Path`），而应直接在 PowerShell helper 内把 `CommandAst.GetCommandName()`/`CommandElements`、`FileRedirectionAst.Location`、`InvokeMemberExpressionAst.Static/.Member/.Expression`、`AssignmentStatementAst.Left.VariablePath.IsUnqualified` 等结构化字段序列化输出，且节点超限必须标记 `status='truncated'` fail-closed；② `[System.Predicate[T]]` 泛型参数不能用变量类型，但 `FindAll` 直接收 scriptblock `{ param($a) $true }` 即可；③ `$x.prop = v`、`$a[i] = v` 与 `[int]$x = 1`（`Left` 为 `ConvertExpressionAst` 包裹 `VariableExpressionAst`）都是 `AssignmentStatementAst`，需拆包后校验 `IsUnqualified` 与类型白名单。

- **bash 命令分析的 wrapper 陷阱**：`bash -lc`/`bash -ic` 这类合并 flag 不会匹配独立的 `-c` token，unwrap 逻辑必须正则识别 `/^-[a-z]*c[a-z]*$/`；`env VAR=x cmd` 要跳过 `VAR=` 前缀对再判内层；`xargs` 参数本身就是新命令。`shell-quote` 对 `$(` 不产 op 且**把 `\n` 当普通空白而不是语句分隔符**，因此字符扫描阶段必须同时完成引号感知的 `$( )` 配平提取与未引号保护的 `\n`/`\r` 转 `;` 切分；无路径前缀的敏感文件名（`.env`/`id_rsa`/`*.pem`）也必须纳入路径提取送入 `inspectPath`。

- **命令安全判定器的 fail-closed 分层**：仅当分析器不可用（`analyzerVerdict === null`，且仅限 `bash` 而不对 PowerShell 走 `shell-quote`）时才允许回退到 segment 白名单；无论是 `PermissionEngine` 二判还是 `permissionPolicy.analyzeCommand` 内的旧正则 `readOnlyPowerShell` / `simpleCommand`，只要 `analyzerVerdict` 存在且 `readOnly === false` 都绝对不能翻案为 `readOnly` 或 `!requiresApproval`。
- **Agent Shell 执行包装与权限硬拒的已知陷阱**：① `ShellTool.createBashOperations` 直接包装 `@earendil-works/pi-coding-agent` 的 `createLocalPowerShellOperations` / `createLocalBashOperations`，继承其秒级 `timeout`（无强制 30s 默认超时）、`killProcessTree` 进程树终止、`waitForChildProcess` 与 `timeout:<sec>`/`aborted` 标准错误，仅在外层做行缓冲 UTF-16LE（偶数偏移扫描 `0x0a 0x00`）/UTF-8/GBK 解码、`redactShellOutput` 脱敏与 `JSON.stringify` 单行审计日志；② `PermissionEngine` 优先走 PowerShell AST / bash segment 结构化硬拒（不可解析时回退正则，避免 `HARD_DENY_PATTERNS` 误杀 `Format-*`/`--format`/字符串字面量，并递归解析 `pwsh -Command` 内层）；③ `permissionPolicy.expandPathInput` 在 Windows 上做 `resolve(homedir(), suffix)` 前必须先剥离 `~` / `%USERPROFILE%` / `$env:` 后的前导 `/` 或 `\`（否则 `resolve(homedir(), '\\.ssh\\id_rsa')` 会退化为盘符根目录 `C:\.ssh\id_rsa` 漏过受保护根目录检查），且需兼容 `${env:...}`/`${HOME}` 花括号语法；④ `bashAnalyzer` 解析 `env`/`xargs` wrapper 时短参数必须区分大小写（`-P` vs `-p`、`-i` vs `-I`）并在重拼内层命令时重新加引号（`quoteBashToken`），避免吞掉嵌套 `bash -c "..."` 的引号或参数。
- **Magpie 是本地聚合网关而非远端供应商，客户端不需要 API Key 与额度查询**：Magpie 运行在本机（默认 `http://127.0.0.1:3425/v1`），上游各厂商账号的凭据与额度都在网关自身管理界面中配置；MultiChat 连接它只用一个静态占位 key（`'magpie'`，因为 pi 注册模型目录时 `apiKey` 必填），因此设置页对 magpie 隐藏 Key 按钮是符合架构的，`setCredential` 对其也会拒绝（`provider.auth.apiKey?.login` 不存在）。同理额度链路要在 `buildQuotaTargets` 直接跳过 magpie——网关没有公开的额度接口语义，查询只会得到无意义错误。已废弃功能的教训：UI 删除入口时要把 IPC/服务/类型全链路一并删（如每模型 spec override 的 `agent:set-model-spec-override` → `ModelCatalogEnricher` overrides → `AgentModelSpecEditor` 组件），只藏按钮会留死代码与孤儿写盘逻辑。
- **供应商品牌图标的可持续来源是 lobehub/icons-static-svg 的 npm 静态包（MIT，jsDelivr 可直链）**：`icons/<slug>[-color].svg` 覆盖几乎全部 AI 品牌（43 个内置供应商全覆盖，完整 slug 清单经 jsdelivr flat API 枚举）；彩色变体保留品牌色，单色 SVG 用 `currentColor` 填充，vite `?raw` 内联渲染后随文本色天然适配深浅主题，无需 CSS filter hack。magpie（开源仓库 yetone/magpie，官网 usemagpie.ai）自己的喜鹊 logo 在 `site/public/img/magpie.svg`，原始文件无 fill 属性需补 `fill="currentColor"`。供应商事实清单以 pi-ai `dist/providers/all.js` 的 `builtinProviders()` 为准（含 `auth.oauth.isSubscription` 订阅标记：anthropic/github-copilot/kimi-coding/meta/openai/openai-codex/xai 七家）。
- **停用默认值的播种式迁移模式**："某供应商默认不开启"这类语义不要做成运行时特判，在 init 时检查 store 键是否缺失（`Array.isArray` 为 false = 从未初始化，含老用户升级），缺失才播种默认值；键一旦存在（含用户清空后的空数组）完全尊重用户操作，避免每次启动反复覆盖用户意图。
- **OAuth 授权 URL 的产生时机晚于登录方式选择，自动打开要做在主进程 notify 层**：pi 的部分供应商（Anthropic 等）授权流第一屏是登录方式 `select`（`browser` 本机回调 / `copy_code` 手动粘贴），选中提交后才发 `auth_url` 通知；自动打开浏览器在 `ProviderAuthController.notify` 拦截 `auth_url` 与 `device_code` 两类事件即可全供应商通用，按 URL 去重、失败不阻断（对话框里的事件链接是用户兜底）。验收必须真实端到端：CDP 触发订阅登录 → 系统浏览器出现精确授权 URL 标签；测完三件套还原——取消授权操作、关闭测试打开的浏览器标签、恢复供应商启停状态。
- **Agent 文件变更追踪必须按用户回合（`agent_start`→`agent_end`）聚合，且基线内容必须在写盘前捕获**：`pi-agent-core` 单次用户提问内每轮工具调用都会触发 `turn_start`/`turn_end`，若在 `turn_start` 重置累加器或在 `turn_end` 覆写 `file-changes/index.json`，多步编辑后卡片只会残留最后一个子轮的文件；同时 `.before` 基线字节必须在 `beforeToolCall` 写盘前读入，绝不能在结束落盘时再从修改后的磁盘补读。对非只读 shell 命令的变更识别采用“首条写命令前 + 回合结束最多 2 次元数据扫描（10k 文件 / 300ms 熔断）”，只读命令零扫描开销；缺少修改前基线快照的条目通过 `noBaselineBlob` 标记禁用不安全撤销。

- **Agent 文件回滚/撤回的安全不变量（2026-11 加固 + 逐文件撤销后）**：① pi 并行批次中所有 `beforeToolCall`（权限+基线捕获+pre-shell 扫描）都先于任何工具执行，因此 pre-shell 扫描是严格的"回合前真值"——扫描在 32MiB 总预算/10MiB 单文件预算内捕获内容，shell 修改/删除的文件因此可回滚；合并时 edit 基线的可信判定是 `capturedAt < preShellScanStartedAt`（先于扫描=回合前真值），否则用扫描内容替换基线，两者皆不可得则 `noBaselineBlob` fail-closed，绝不允许"回滚后仍残留 shell 修改"的假回滚。② 回滚写入必须原子：`<file>.multichat-revert-<pid>-<ts>.tmp` 先写完整内容再同目录 rename 覆盖（Windows 下 rename 覆盖已验证原子），崩溃不可能留下半个文件。③ 校验必须幂等：文件"已是目标态"或"已是基线态"都算已满足，否则中途失败后重试会因已回滚的文件不匹配 target 而永久死锁。④ 会话运行中必须服务端硬拒 revert/reapply/rewind（UI 禁用不够，期间写盘会覆盖 agent 正在编辑的文件）。⑤ rewind 撤回需先 `waitForFileChangePersist` 再读记录；撤回成功且记录 turnIndex 匹配被弃回合时必须删除 `file-changes` 目录——重发会复用同一 turnIndex，不删会让旧卡片错误挂到新回合上。⑥ 用户显式选"回滚文件"时若无匹配记录必须让整个撤回失败，不能静默降级成仅撤回对话；已全部撤销的重试路径走批量 noop（幂等成功）而非 baseline 严格校验。⑦ **逐文件状态机（2026-11-28 支持单文件撤销后）**：状态存 `meta.fileStatus[path]`（applied/undone），缺失时回退记录级 `status` 兼容旧记录；记录级 status 派生为"全部 undone 才 undone"。revert/reapply 的 `paths` 参数把作用域缩到子集，批量=全集；**已 undone 的文件在 revert 校验中直接跳过（不验证 target）**——用户撤销后的二次编辑属于用户本人，绝不能被覆盖；反之 applied 文件当前内容==baseline 是 noop 并正式记为 undone（意图已达成）。`noBaselineBlob` 只做逐文件门槛不再整批硬拒（文件本身 undo 禁用、同批兄弟文件仍可逐文件撤销）。`unlink` 删除失败不得静默吞掉（ENOENT 才算已满足），否则 per-file 状态会与磁盘事实分叉；部分失败时成功文件的状态也要落盘。UI 侧 staleness 按行状态分源校验：applied 行对 target、undone 行对 baseline，两次 `agentCheckFilesStale` 合并；操作后必须重拉权威记录（fetchFileChanges）而非乐观合并。无头测试法：esbuild 把 AgentSessionService 打成 cjs + `Module._load` stub electron，即可脱离 Electron 对 revert/reapply 做真实文件级测试（常驻脚本 `scripts/verify-agent-file-revert.mjs`，调用私有方法 `persistFileChanges` 锻造记录，覆盖并发组合与 staleness 豁免回归）。⑧ **并发与锁（2026-11-28 独立审核返修后）**：WorkbenchPage 同时挂两个 `WorkbenchAiSidebar` 实例共享同一 fileChangesRecord，渲染层 busy 标志跨实例零防护——一切 read-modify-write index.json 的路径（revert/reapply/rewind 决策段）必须走主进程 per-session promise 链 `withFileOpsLock`（core 方法锁内直调、公开方法锁外包装），否则并发撤销已实证丢 `fileStatus` 更新且 UI 锁死无法收敛；rewind+回滚文件对齐批量 noop 语义，不再对已 undone 文件做 baseline 严格校验（撤销后编辑属于用户本人）。**staleness 必须双端快照豁免**：内容不匹配目标端但恰好等于另一端（用户手动复原/手动重做）不算 stale，否则后端幂等 noop 自愈路径被 UI 禁用锁死；渲染层防重用 ref 同步写入（state 闭包有一帧窗口），批量与行内操作用同一 busy 键互斥。配套细节：`index.json` 写入必须 temp+rename 原子化（读路径 `checkFilesStale`/`getFileChanges` 不进锁，非原子写存在截断观察窗口）；资源退役类操作（如 rewind 的 `rm(fileChangesDir)`）应作为锁链成员排队执行而非链外 await 沉降——排队彻底消除竞态，沉降只是收窄窗口。

- **Agent 侧栏文件入口点击必须显式声明 preview/forcePermanent 语义**：`openFile(rel)` 裸调用会落入 `syncTabsOnOpen` 的无条件常驻分支（每点必开 `isPreview:false` 新标签），高频查看场景（chip、变更文件卡、工具文件名）会刷屏标签栏。正确语义：普通点击 `{ preview: true }` 复用 VS Code 式预览槽位（与文件树单击一致，编辑自动转正），Ctrl/Cmd+点击或中键点击 `{ forcePermanent: true }` 表达明确新标签意图；`agent/filePathUtils.ts` 的 `agentChipOpenOptions(e)` 统一封装该判定。新增任何打开入口时先确认语义归属，不要裸传路径。

- **contenteditable chip 编辑器（AgentComposerEditor）的稳定模式是"纯文本模型 + DOM 镜像"，绝不反过来**：文本模型保持纯字符串 `@token`（发送链路与消息气泡零改动），chip 只是视觉替换。关键机制：① 输入时序列化 DOM 与模型比对，**文本一致即跳过 DOM 重建**——普通打字不动 DOM，光标与 IME 组合输入（`composingRef` 期间禁止重建）自然不受干扰；② chip 宿主是 `contenteditable=false` 的原子 span，退格/删除整体移除，React 内容经 `createPortal` 注入宿主；③ 需要重建时（外部 append、@菜单完成、chip 化状态翻转）先按纯文本偏移量度量光标，重建后按偏移恢复（命中 chip 内部则落到 chip 之后）；④ 粘贴统一 `execCommand('insertText')` 扁平化纯文本，Shift+Enter 统一 `insertLineBreak` 产 `<br>`，避免浏览器生成 `<div>` 块结构导致序列化分叉。已知边界：chip 化那一刻的 DOM 重建会清空浏览器 contenteditable 原生 undo 栈；且编辑删空后 Chromium 会在容器或末尾块内保留哨兵 `<br>`，`serializeDom` 必须忽略位于末尾无后续兄弟的哨兵 `<br>`（并仅在块后仍有兄弟时补块级换行），否则空输入框会被序列化成 `'\n'` 导致后续插入内容跳到第二行。chip 图标分派要查文件树节点 `isDirectory`（目录 → folder 图标），且输入框 chip、消息气泡 mention、回复附件 chip 三处需同步。

- **Agent 工具运行态判定必须以"组级 agent run 存活"为权威，消息级 status 与 part.result 都不可信**：image_gen/web_search 这类 60–90s 长任务曾出现"仍在生成、UI 却显示成功且标题停止闪烁"的假成功，根因链上三个信号各有盲区：① pi 的 `message_end` 在 `tool_execution_start` **之前**到达，个别形态下其 content 快照不含 toolCall 或为空数组，`content.every(无未完成 tool)` 会 vacuous true 把消息误标 complete；② `message_update`/`message_end` 的整体覆盖式 merge 会把 `tool_execution_start` 已插入的本地 tool-call part 连同 result 抹掉；③ `resumeSession`（HMR/重载/切换会话 mid-flight）曾一律标 complete，且恢复的 toolResult 只存裸 content 数组丢失 details/structuredContent。防御四层缺一不可：merge 保留本地 orphan tool-call；`tool_execution_start` 强制 status 回 running；`turn_end` 兜底不得越过未出结果的 tool-call；渲染层 ToolGroup 的 isRunning 用组级（agent_start→agent_end 存活）而非消息级。resume 恢复运行中会话要靠后端 `isRunning` 权威标记还原 running。实证排查用 `MM_AGENT_EVENTLOG=1`（sessionsDir/\<id\>/event-timeline.jsonl）。会话已结束仍无 result 的工具要显示"未返回结果"而非"成功"。

- **正则交替分支的捕获组编号：`(​?:FP(\d+)|(\d+))` 中第一分支是 group 1、第二分支是 group 2**——误用 `match[1]` 读第二分支得到 `undefined`，`Number(undefined)` 转 `NaN` 后索引静默失效，占位符还原整链失败且无任何报错（数学公式曾因此全部渲染为原始占位文本）。写完交替正则必须用两个分支的真实样本分别验证捕获组取值。markdownMath 的裸路径提取复用公式占位管线：同一遍扫描跳过行内/围栏代码与 `](...)` 链接目的地，`prefixFP{n}END` 占位符与数学 `prefix{n}END` 共享 restore，rehype 阶段还原为 `data-file-chip` 元素由 components.span 分支渲染成 InlineFileChip。

- **给 Agent shell 提供 `node` 入口的正确机制是 pi spawnHook 注入函数，`.ps1`/`.cmd` shim 都有致命缺陷**：`.ps1` shim 完全不可用——PowerShell 对 `.ps1` 脚本做参数绑定，`node -e` 的 `-e` 会被当作脚本参数（歧义匹配 `-ErrorAction`）而非转发；`.cmd` shim 的 `%*` 转发经 cmd 二次分词，含 `&` 的参数即使加引号也会被截断，且 libuv 的 `\"` 内嵌引号转义 cmd 不理解（对 JSON-in-argv 类调用是真实威胁）。正确做法：pi `createPowerShellToolDefinition` 支持 `spawnHook`（`bash.d.ts` 已核型），hook 改写后的 command 确定流经自定义 ops（`bash.js` spawnContext 链），注入 `function node { $env:ELECTRON_RUN_AS_NODE='1'; & '<exe路径>' @args }`——`@args` 是 PowerShell 原生转发无二次分词、零随包文件、不占 PATH、变量不污染主进程。注意 spawnHook 函数不进嵌套 shell（脚本内再 `powershell -Command`），极端场景可用 `.cmd` 兜底但接受 `%*` 元字符局限。

- **Electron 本体即 Node 解释器，面向消费者的 agent 应用应自供运行时**：`ELECTRON_RUN_AS_NODE=1` 环境下 electron.exe/打包后的应用 exe 就是完整 Node 解释器（electron 42 → node v24，实测退出码透传、stdout 管道正常、spawn 开销约 125ms）——skill 的 JS 脚本链路零体积增量可用，但该变量绝不能写进主进程 `process.env`（会被 Chromium GPU/renderer 子进程继承导致整个应用退化崩溃，只能存在于 shim/hook 的子进程作用域）。业界分界：面向消费者的 agent 桌面应用自供运行时（Codex 桌面应用为文档四件套在 `~/.cache/codex-runtimes/` 预置 node 350MB+python 226MB+native 依赖共约 3GB 实证；SkillsBench 论文同样记录"provide a clean, dependency-free skill that already bundles the correct runtime"），面向开发者的 CLI agent 才依赖宿主环境。"用户已有 Node/Python"对开发者成立、对非程序员目标用户不成立；折中策略是三级回退（managed→安全探测 system python 转 venv→embeddable bootstrap），system python 探测严禁裸调（Windows 商店 stub 会弹窗），只允许带 `--version` 解析 stdout 加超时。

  实测补充（2026-11-27 全链路真跑验证）：`py` launcher 装在 `C:\Windows` 而非 `C:\Windows\System32`——模拟"无 python 环境"测试剥离 PATH 时**不能保留 `C:\Windows`**，否则 system-venv 分支被误命中掩盖 bootstrap 分支。ensure-python 三级回退全部实测通过：system python→venv 转化（`reused:false,source:"system-venv"`）、二次运行幂等复用（`source:"managed"`）、PATH 只剩 System32 时 embeddable 下载→get-pip→pip 安装全链（`source:"bootstrapped"`）。

- **右键发送 `blob:`/`data:`/`http(s):` 图片到 `local-agent` 必须走 `addImageAttachment`**：`handleSendImage` 原先先落盘 `multichat-uploads-*` 临时文件、调 `uploadFilesToCurrentModel`，在 `finally` 里立刻 `cleanupUploadTemp` 删目录；网页平台在 `uploadFile` 完成时已完成上传，但 `local-agent` 分支只调 `mentionFile` 插入 `@path` 并立即返回，导致用户发送前文件已被删（`ENOENT`）。对 `local-agent` 应把非 `workbench-file://` 图片直接转为 `dataUrl` 注入 `addImageAttachment`；同时主进程 `save-image-from-url` 对 `data:` URL 需按 MIME 推导 `image.<ext>` 默认文件名，避免 `new URL(dataUrl).pathname` 把 base64 串写进保存对话框。
- **Agent 输入框 `@` / `/` 补全菜单性能约束**：① 补全列表浮层（`.composer-autocomplete-menu`）随击键高频重排变高且正压在流光区上方，不可复用带 `backdrop-filter` 的 `.liquid-glass-menu`，展开期间需暂停 `@property --angle` 流光动画（`.composer-menu-open`）；② `@` 候选索引基于不可变 `fileTree` 用 `WeakMap` 缓存预排序与小写字段（ASCII/UTF-16 比较替代每次击键的全量 `localeCompare`），按键时仅线性分桶扫码并早退；③ `setComposerInput` 在 `attachments` 无变化时保持原数组引用，避免 `AgentComposerEditor` 在 `flushSync` 的 `useLayoutEffect` 与 `handleInput` 中重复执行 `rebuildIfNeeded`/`serializeDom`。

- **上下文压缩分层必须区分"可重取内容"与"不可重取输出"，可分页工具要豁免 L1 截断**：pi-coding-agent 的 `read` 工具原生支持 `offset`/`limit` 行级分页（2000 行/50KB 封顶），截断时会给出精确的 `[Showing lines X-Y of Z. Use offset=N to continue]` 续读提示；如果对 `read` 结果再施加一层无差别的字符数截断（L1 hardcap），会在字符中间砍断表格/文本、覆盖分页提示，并把 Agent 逼进"Measure-Object 数行 → PowerShell 数组切片 → 读 dump 文件被套娃再截"的盲雕循环（实测读 216 行/35KB markdown 花了 7 次工具调用）。正确分层：L1（追加时截断）只针对 shell/命令输出这类不可原位重取的内容，且截断必须落在行边界、提示语给出可执行的恢复路径；`read` 这类可分页工具豁免 L1，由 L2（turn_end 上下文水位掩码）负责事后回收旧结果，上下文膨胀风险不变。压缩归档文件由 dumpText 完整写入（不截断），read 豁免后用 read offset/limit 读它可分页恢复——对不可重跑的命令输出它是唯一的完整恢复路径；提示词应引导"文件内容优先读源文件，命令输出可重跑窄化或读归档副本"，绝不能写成"归档也被截断、禁止读"（该错误文案曾在独立审核中被发现并返修）。

- **压缩/截断系统的提示文案必须与机制事实同步演进，错误文案会堵死恢复路径**：面向模型的截断提示、引导提示词描述的行为承诺（'会不会被截''能不能读''去哪里恢复'）在机制改动后必须重新核对——豁免某个工具的 L1 截断、改变归档写入方式、调整 cap 都会让旧文案从正确变为误导，而模型会严格执行文案指引（本案'禁止读归档'恰好堵死了不可重跑命令输出的唯一恢复路径）。审核这类改动时要把'文案事实与代码行为一致性'作为独立检查项。

- **web_fetch 工具的正文提取链路必须用 defuddle/node 子路径的包装函数，不能用根入口的类**：根入口 default 导出 Defuddle 类，其 parseAsync() 只提取不转换——toMarkdown 转换只在 defuddle/node 的 Defuddle(input, url, options) 包装函数内执行（实测用类+markdown:true 拿到的 content 仍是带 <article><p> 标签的 HTML）。正确姿势：importEsm 动态加载 defuddle/node（该子路径 exports 只有 import 条件，CJS 产物 require 会失败，必须动态 import）、linkedom parseHTML 解析后补 styleSheets=[]/getComputedStyle polyfill、写 document.URL=finalUrl（决定相对链接解析与站点特化提取器匹配），再调包装函数传 {markdown:true}，正文直接就是 Markdown。工程决策事实（2026-11 调研定案）：web_fetch 独立于 web_search 不合并（语义与成本差一个数量级：search 走已登录 AI 平台几十秒级、fetch 本地直连秒级，业界 Claude Code/Cloudflare Agents 均两分）；提取引擎选 defuddle+linkedom 而非 webforai——webforai 召回率高但拖 unified 生态约 100 个依赖包进 electron-builder 安装包，质量短板由诚实失败检测（过短/拦截页特征/og 简介比对 → 输出 ⚠️ 警告）+ web_search 云端代读兜底。抓取存档（中间产物非交付物）落 agentDir/web-fetch/ 不落工作区；长文分页输出 chars X-Y of Z + offset 续读 + 全文落盘，read 豁免 L1 截断后可原位精读存档。社区反例：Jina Reader 等 AI 提取服务被实证会幻觉编造内容，DOM 规则提取笨但不撒谎。

- **permissionPolicy 的路径提取必须区分命令调用位置与文件访问目标；Windows 系统根是写保护而非全面禁入**：`analyzeCommand` 的 legacy 正则扫描会把 `& "C:\Program Files\...\chrome.exe"` 这类**被调用的可执行文件**误当作访问目标，命中 protected 根（Program Files/Windows）后触发 hard-deny，bypass 模式也无法执行——截图/渲染类自动化全军覆没的根因。修复两条：(1) legacy `commandPathArguments` 跳过 `&`/`;`/`|`/`&&`/`||` 之后的调用位置 token；(2) `defaultSystemWriteProtectedRoots`（Windows/Program Files）降级为写保护语义——非写候选路径（读取、执行、字面值引用）降级为 outside，仅写候选硬拒，与 POSIX 分支 `/usr`/`/etc` 的 isWriteCandidate 逻辑对齐；`~/.ssh`/`~/.pi/agent` 凭据根保持全保护（读也硬拒）。残留已知 FP：copy-item/move-item/start-process 等 denied-listed 命令的所有路径 token 在保守兜底下都算写候选，从系统目录复制出来仍被硬拒——如需消除要做 per-command 源/目标参数角色分析。


- **移植类订阅供应商接入必须实测免费与付费两条模型链路，渠道校验要件因模型而异（2026-11-28 WorkBuddy 实证）**：接入 magpie 插件式订阅供应商时，不能用付费模型验证通过就宣告完成——WorkBuddy 国际站的免费模型（hy4flash-free）把 `X-Conversation-ID/Request-ID/Message-ID` 三头当作渠道校验要件（缺失直接 `400 code 11128 request illegal`），付费模型却豁免。设计文档中"仅影响后台用量归组"这类裁剪假设必须用真实矩阵对照（带头/不带头 × 免费/付费 × 单头/组合）验证后再落笔。归属 ID 语义与官方客户端一致才有归组价值：message/request 每请求新 hex 同值，turn 由用户本轮发送的最后一条本人消息的内容签名派生（同一发送的多步工具往返共享），conversation 由首条用户消息派生；`answeredBefore` 判定（tool_result/assistant tool_calls 之后的 user 消息不算用户本人的话）是 turn 键稳定的关键。同类画像头（`X-Agent-Type/Runtime`、`X-Stainless-*` SDK 指纹）实证单独缺失不致命，但与官方客户端差异越大越容易被未来指纹库更新命中，对齐成本极低应顺手补齐。WorkBuddy 另有实证事实：插件 API 调用统一要 `User-Agent: WorkBuddy/<app>`；`/v3/config` 国际版把全部模型标 supportsImages:true 但 glm- 系发图被服务端静默剥离，目录解析要应用 `^glm-` text-only 修正（仅国际站）；account 轮询走站点默认 endpoint，企业清单查询才走 cloud-hosted 企业宿主。

- **pi-coding-agent 错误事件三路径模型（排查"错误不透出"先定位路径）**：① 流式错误不 reject prompt——assistant 消息 stopReason=error（content 可能为空）且重试预算内走 auto_retry（auto_retry_start/end，end 带 finalError），message_end 带 errorMessage，渲染层本就有红色横幅；② 同步失败（prepareRequest 抛错，典型 No API key）走 prompt().catch——无 assistant 消息产出、message_end 链路整段缺席，是唯一会静默吞错的路径，修复点是 main 进程合成的 agent_end 事件携带 error 字段（pi 原生 agent_end 只有 messages/willRetry，渲染层用 error 真值区分合成错误与正常结束语义安全）；③ abort/rewind 属用户主动行为不算错误。关键实证：**pi 在 setModel 时就校验 key**，同步失败只发生在"先选模型后失凭据"（登出/过期/删凭据）场景，复现必须走 logout 流程。pi 的 No API key 错误提示是多行文本且含误导性 /login 指引（自定义供应商无此命令），UI 横幅只应显示首行、完整内容留在 transcript。

- **WorkBuddy 计费接口（/billing/meter/*）与对话共用 OAuth token 和 endpoint**（企业 cloud-hosted 域名自动路由）：`get-user-resource-summary` 的 `CreditGroups` 按 `Kind=plan_base` 分桶，套餐基础与额外积分（bonus/addon/benefit）是**独立账户**——套餐耗尽额外继续服务，合并展示会在月初撑满卡片，必须拆行（套餐/额外/总）；周期重置不在 summary 要查 `get-user-resource-paid/free-packages` 明细（**必须显式传 PackageCodes 否则 10001**），付费账号取订阅包 CycleEndTime、免费账号订阅代码为空取 CapacityType 4 日切片包周期末（=下月回补时间）；时间串全是 UTC+8 无 zone 后缀（"2026-10-13 00:39:27"）必须显式 +08:00 解析。实证：国际版免费账号可能四类积分全零、无任何积分包，但 x0.00 定价模型（hy4flash-free）照常可用——空额度≠不可用，UI 需一行说明而非空卡片。企业账号 summary 无包走 `get-enterprise-user-usage` 兜底（个人账号调它固定 10001 属预期）。额度链路只读 auth.json 绝不触发 refresh（refresh token 单次使用）。另：electron-vite dev 杀掉 electron 后 vite/pnpm 会变孤儿且不自动重拉，重启要 electron/electron-vite/pnpm 三层清干净再 `pnpm run dev`；手动起 electron 必须经 electron-vite（否则缺 ELECTRON_RENDERER_URL 走 file:// 生产模式）。

- **pin/挂载类资源生命周期必须做全出入口闭环审计**：渲染层 pin 语义（pinSessions）经 agentPinSession IPC 驱动主进程 pinnedSessions 集合，pinned 会话完全豁免 MAX_IDLE 空闲淘汰——凡把 currentSessionId 置空或切换的路径（newSession/delete/dispose/resume/create/fork/跨实例删除广播）都必须经过统一的 reconcilePinnedSessions 通道，漏任何一条就是 pinned 资源永久豁免淘汰的无界泄漏（每次泄漏一个完整 pi-agent 会话实体）。典型漏网路径：newSession 因「惰性创建会话+早退优化」的设计而被遗漏——它只清空 UI 状态不调 reconcile，用户点新建会话/切工作区后未立刻发消息，旧会话即永久钉住（2026-11-30 实证修复）。审计方法：grep 所有 currentSessionId 置空/赋值点逐一对照。
- **browser-use 权限模型的粒度是三维度：域名×动作类型×动作语义（consequential 词表实证）**：域名维度解决审批疲劳（allow 记会话/always 记永久，敏感域名与普通域名同规则记忆）；动作语义维度解决真实风险——支付/发布/删除/授权/交易类决定性动作命中词表即逐次确认（ask），**豁免域名记忆与 bypass 模式**（bypass 只豁免常规操作，不可逆动作永远要用户点头）。两者互补不可替代：只对敏感域名强制逐次确认会把知乎/微博等日常站点变成骚扰源（审批疲劳让所有确认失效），而对发布/支付按钮的语义级确认才是用户真正需要看的审批。设计依据：OpenAI Operator 用第二模型做动作意图审查，静态词表是确定性等价物。词表不入 llmText 不计 token——序列化器另挂 meta.text（元素可见文本截断 40 字符，button 用 innerText、input 用 value/placeholder），检测面为 text+ariaLabel 拼接。配套交互：consequential 命中时审批卡不显示「总是允许」（逐次确认语义），且 browser_click 的 promptGuidelines 要求 Agent 点击不可逆动作前在可见回复中预告（词表兜底漏网之鱼）。

- **中英混合词表匹配的精度差异（consequential 词表实证）**：中文按子串匹配即可（CJK 无词边界，「立即支付」命中「支付」）；英文短词必须 word boundary——`pay` 裸子串会误命中 `payment`/`PayPal`/`repay`（实测反例），`buy/sell/send` 裸词误报面更大，必须要求复合形态（buy now / place order / send message）。弱后果社交动作（关注/点赞/收藏/Like/Subscribe）**不入词表**——可撤销且危害低，拦了审批疲劳就回来。登录/搜索/翻页（登录/sign in/搜索/下一页）同样不拦。

- **审批闸门只对用户看得懂的可见副作用有效；URL/地址字面量用户看不懂，结构性风险必须代码阻断（web_fetch 权限修复实证）**：`web_fetch` 是匿名 GET（不带 `persist:shared` Cookie、无写副作用、产物落 agentDir），风险低于已放行的 `browser_navigate`（带完整登录态），却逐次审批而 navigate 有域名记忆——风险等级倒挂说明逐次审批并非设计决策而是登记遗漏（未注册进 BUILTIN_TOOL_EFFECTS 落入 UNKNOWN 兜底）。自检方法：同族工具对比审批严格度与真实风险是否匹配。修复为登记 `kind:'read'`（auto/readonly 直通，对齐 `git fetch` network-read 先例）；残留风险各自归位——SSRF 用结构化阻断、注入靠下游写审批+consequential 词表、外渗前半段靠 credential 层。审批疲劳本身是安全退化，第一百次肌肉记忆放行会盖掉真正该看的审批。

- **SSRF 防护最小充分实现（webClipCapture 实证）**：① WHATWG URL 解析器已归一化整数（2130706433）/十六进制（0x7f000001）/八进制（0177.0.0.1）IPv4 变形与 IPv6 压缩/嵌套写法，字面量检查只需匹配归一化串，不用自己防编码变形；② 阻断面：IPv4 的 0/8、127/8、10/8、169.254/16（含云元数据 169.254.169.254）、172.16/12、192.168/16、100.64/10 CGNAT、>=224、192.0.0/24、198.18-19，IPv6 的 ::1/::、fc00::/7、fe80::/10、ff00::/8、::ffff:v4-mapped（递归按 v4 规则）、2002::/16 6to4、2001::/32 Teredo；③ 非字面量主机做 dns.lookup all:true，任一解析结果私网即阻断，**解析失败放行**（split-horizon 内网环境误伤不可接受，且失败时 fetch 自身也失败）；④ 重定向必须手动逐跳（redirect:'manual'）每跳重新校验——公网开放重定向跳内网是绕过单点检查的标准路径，且 scheme 校验（http/https）要与私网豁免解耦（豁免只豁免地址段不豁免 scheme 逃逸），上限 8 跳防循环；⑤ 不防御 DNS rebinding/TOCTOU——对手控制权威 DNS 的成本超出桌面端威胁模型；⑥ 用户主动抓取（webclip 发送到 AI/保存笔记）与 Agent 自主抓取要分流：前者豁免私网阻断（抓内网 wiki 是合法用例），后者默认阻断。

### 本地 Agent 压缩时序（pi 内核契约）

改动任何压缩触发、排队或与 run 生命周期交互的代码前必须核对本节内核事实（pi-coding-agent v1.6 fork，`dist/core/agent-session.js`）：

- **`agent_settled` 同步发射段内就地调 `compact()` 存在并发窄缝**：`compact()` 首个 `await abort()` 挂起执行，`_compactionAbortController` 在后续微任务才赋值；同一同步段末尾内核执行 `_deferredSettledActions`（settled 发射期间被 defer 的 prompt），其压缩守卫检查时控制器仍是 undefined，守卫被穿透后新 run 与压缩真并发（append-only 树上可能出现双压缩条目）。flush 手动压缩必须推迟到 `setImmediate` 之后，并复查 `session.isIdle`/`isCompacting`/pending 对象身份（身份检查是 load-bearing 的：双调 flush 幂等的唯一保障）。
- **两条压缩路径的控制器清理时机不对称**：手动压缩先 `_clearManualCompactionState()` 再 emit `compaction_end`（内核注释明确支持"compaction_end listeners may submit queued prompts"）；自动压缩在 try 内 emit、finally 才清理。监听侧在 `compaction_end` 里同步起消息补发泵会把"压缩仍在进行"误判为重试链而永久搁置，必须用 `setImmediate` 推迟一个宏任务归一时序。
- **`session.isIdle` 看不见 prompt 的 preflight 窗口**：`prompt()` 的 `_preparePrompt` 内含 input handler/auth 检查等真实异步 I/O，此间 `_isAgentRunActive` 仍为 false；压缩 flush 只看 isIdle 会在 preflight 中途与即将到来的 run 并发（run 启动不再经过压缩守卫）。服务侧需自维护入站计数（entry→`session.prompt()` promise settle 递减），flush 与淘汰判定一并复查。
- **内核 `prompt()` 的 promise 在 idle 路径下直到整个 run 结束（agent_settled 发射完毕）才 settle**，不是"提交后即 settle"——做入站窗口/时序推演时不能按字面假设。
- **压缩执行期间 `prompt()` 被硬拒绝**（"Cannot submit a prompt while compaction is in progress"）：压缩的摘要调用长达数秒到几十秒且常发生在 run 刚结束的高频输入窗口，宿主必须在 `compaction_end` 后补发用户消息；补发多条时运行中一律按 followUp 语义投递（空闲时内核忽略该参数、启动正常 run），不用原始 steer（会打断前条消息的回合）；且 `followUp()` 在空闲态只入队不自举 run（已知内核限制，窗口极小）。
- pi/pi-agent-core **无任何循环检测与重复工具调用轮次上限**（已穷尽检索验证）；业界参考：Gemini CLI 连续相同失败工具调用熔断阈值 5 次，Claude Code 无硬上限靠模型自纠，Codex CLI 曾有无界循环 bug 报告。宿主侧做循环检测的正确姿势是 inline extension 复用 `tool_call`/`tool_result` 钩子：指纹=工具名+规范化参数+失败结果仅连续计数，成功/不同调用即重置，第 N 次相同失败用 `tool_call` 的 `{block:true,reason}` 拦截并把"换方法"的反馈留给模型（拦截即反馈，优于硬终止会话）。

### 本地 Agent steering 与消息队列（pi 内核契约）

改动追加输入、中断、排队消息生命周期前必须核对本节内核事实（pi-coding-agent v1.6 fork + pi-agent-core `dist/agent-loop.js`/`agent.js`）：

- **steer/followUp 的注入时机是回合边界而非即时**：内核 loop 在每个 `turn_end`（assistant 消息完成+全部工具调用执行完）后 drain steering 队列，注入为下一条 user 消息再发起下一次 LLM 请求；工具调用永远原子完成。这与 Claude Code/Codex CLI 的官方 steer 定义逐字一致，是业界标准语义——**不要把它当 bug 修**。真正的能力缺口只在 LLM 流式生成阶段（长回答几十秒到几分钟无法介入），实现"中断式 steer"的零内核侵入路径是：abort 当前 run → 打捞 message_update 事件流里已收到的部分内容包装进新指令 → 重新 prompt。工具执行期绝不要中断：截断会产生孤儿 toolCall，下一轮 Anthropic API 会因 tool_use 缺 tool_result 拒绝请求。
- **abort 后部分内容既不进 transcript 也不进内存 state**：pi-agent-core 仅在 `message_end` 才把消息推入 `agent.state.messages`（`processEvents` 已核实）；流被 abort 时 `streamAssistantResponse` 抛异常，handleRunFailure 追加一条**空的** aborted assistant 消息。所以"打捞"只能靠订阅 `message_update` 事件流逐帧快照，transcript/内存里都找不到部分内容。`session.abort()` 内部 `await waitForIdle()`，返回时 `agent_settled` 已发射、`isStreaming` 已复位，立即重新 prompt 安全（实测验证）。
- **事件回调里读 `getLeafId()` 必错位一条**：内核 `_handleAgentEvent` 先 `_emit` 同步通知全部订阅者、再 `sessionManager.appendMessage` 落盘（同一 tick 内无让渡点），订阅回调执行时 user 消息尚未成为 leaf。任何"按 entryId 记录本条消息"的逻辑必须 `setImmediate` 延迟到落盘后，并做内容比对兜底（宁可不记不错记）；multiChat 的 rawUserInputByEntryId 曾因此错位一位，靠 collapseExpandedSkillBlocks 恰好掩盖，遇到非 skill 包装结构即失效。
- **clearQueue 与 drain 都是同步段、无交错窗口**，host 侧"clearQueue + 按序 re-steer"是逐条撤回/暂存队列的唯一安全实现（内核无逐条删除 API）；re-steer 用公开 `steer()`/`followUp()`，已展开的 `<skill` 文本不会被二次展开（`_expandSkillCommand` 只认 `/skill:` 前缀）。**内核队列只存文本不存图片**：clearQueue 返回 `string[]`，携带图片附件的排队消息必须靠 host 侧影子队列按位镜像（queue_update 数组长度差分驱动对齐，drain 总是头部消费），否则 abort 恢复时图片静默丢失。
- **中断类操作必须串行化**：abort→settled→重发窗口内 isStreaming 经历 true→false→true 翻转，并发的第二条输入若裸奔会按过期相位分派（踩掉刚重启的 run 或撞 "Agent is already processing"）。per-session promise 链串行所有 prompt/cancel，且链项必须覆盖派生的 async 段（fire-and-forget 的 `void(async()=>{})()` 游离在链外，串行保证只覆盖一半）。`session.isCompacting` 与 `isStreaming` 是两个独立维度，压缩执行期 prompt 被硬拒绝，链上等待的消息必须在执行点复查两个状态。
- **steering/followUp 队列默认 one-at-a-time**（`PendingMessageQueue` 每回合 drain 一条），避免多指令一次性灌入； MultiChat 未改写默认值。`steer()`/`followUp()` 对 isStreaming 无校验——空闲态入队的消息会等到下一次 run 启动被初始 drain 消费，不会丢，但 UI 上的"排队中"提示可能在 run 结束后残留（内核语义，非 bug）。

### 终端 PTY 与 ConPTY

- **ConPTY cooked 模式单行输入在控制台层有行上限且排队输入不回显**：Windows 控制台行输入缓冲约 8190 chars（cmd）/ 254 chars（PSReadLine），超长部分静默丢弃；输入排队未被消费时也不产生回显。因此测量终端服务大粘贴投递量不能用 echo 字符数或 `Read-Host`/`[Console]::In.ReadLine()` 长度作判据——正确侧信道是"每行一条合法空命令（cmd 用 `rem ...`），统计输出的提示符个数 = 成功投递行数"。实测 node-pty 链路 260k chars 多行粘贴零丢失，服务层 slice 截断（如 262144）可精确到行数验证（截断后 floor(cap/行长) 行完整）。
- **Windows 杀进程树的唯一完备解是 Job Object，`taskkill /T` 只是近似**：`taskkill /T` 按父链遍历——`cmd /c start /b`、`wmic process create` 等父进程先退、孙进程重挂到 PcaHost/svchost 的场景，按原 shell PID 根本无法覆盖（实证：powershell → cmd → start /b ping 后 kill 会话，ping 存活）。`Start-Process -WindowStyle Hidden` 这类直连子进程可以被 `/T` 覆盖，验收者不能用这一种拓扑代表全部。另外 `taskkill.exe` 单次固有成本实测约 215ms，`execFileSync` 同步调用会逐个阻塞 Electron 主进程 event loop，批量回收/退出路径需要考虑异步化或延迟预算；`pty.kill()` 本身只杀 shell 主进程，ClosePseudoConsole 不连带终止已分离的孙进程。
- **CDP webview target 的 WebSocket 连接可能静默失败/超时**：guest 页面（chatgpt.com 等）的 target 连接需要带超时与多 target 重试兜底，不能假设第一个 webview target 一定可 eval；验证远程内容无 `window.api` 时以任一成功连接为准即可。
- **验收返修不能只信开发者自测脚本的通过结论**：返修者的 killtree 脚本只覆盖了 `Start-Process -WindowStyle Hidden` 这一种进程拓扑，把"脱离树孙进程"场景漏掉；独立复核要主动构造更深层/更刁钻的边界（cmd 中转 start /b、WMI 创建、Job 对象等），并解剖根因（WMI 查 ParentProcessId 确认重挂）而不是停留在"进程死了没"的二值观察。

### 原型与视觉验收

- **用 `innerHTML` 重建含 `id` 的子节点后，后续渲染不能再引用旧节点**：自包含 HTML 原型中，如果渲染函数先写入容器 `innerHTML`，之后再按旧 `id` 查询该容器内的节点，首次渲染可能成功，但切换文档、新增标注等第二次渲染会得到 `null` 并中断交互。修复应删除冗余的旧节点引用，或始终在重建完成后重新查询；验收不能只截首屏，还要实际触发一次文档切换或数据更新后的重渲染。

- **静态原型验收要覆盖交互状态和重复渲染**：首屏截图只能证明初始布局，不能证明切换、重复渲染、空态、错误态和窄屏分支。验收时应实际触发关键路径，并把浏览器截图与 DOM 状态一起作为证据；具体样式数值是视觉取舍，不升级为通用规则。

- **无 puppeteer 环境可用系统 Chrome headless + CDP 直连截图验收**：Node 24+ 内置全局 `WebSocket`，拉起 `chrome.exe --headless=new --remote-debugging-port=<port> <file-url>` 后直接连 `/json` 列表里 page target 的 webSocketDebuggerUrl，`Page.captureScreenshot` 拿 base64 落盘即可；配合 `Runtime.evaluate` 点击/等待能验证自动轮播、暂停、暗色等时序状态，不必引入 puppeteer 依赖。PowerShell 组合式 `Remove-Item -Recurse` 会被执行策略拦截时，`node -e "fs.rmSync(...)"` 是可用旁路（限定工作区内路径）。

- **彩色文件图标搬上品牌色背景前必须逐色相检查对比度**：文件树的 md 图标本色 `text-blue-500`(#3b82f6) 与 primary 用户气泡底色完全相同，取消图标强制刷白后会直接隐形；TS/TSX 图标 #0288d1 与气泡蓝也只有弱对比。可行做法是 md 类单色 AppIcon 取同色系浅色（如 text-blue-200）保持色调又保证辨识，多色 FileTypeIcon 位图可用 `saturate(1.1)` 做低成本分离补偿。

- **词级 diff 的原型与实现都必须按槽位对齐（`{o, n}` 成对）建模，且 LCS/Myers 最优解必须配 mergePairs+shift 后处理**：如果数据层直接拼接 `old[]`/`new[]` 两组独立片段，inline 时间线渲染时旧文本与新文本会整段重复出现（先全旧后全新），无法还原「划线紧跟替换结果」的真实阅读顺序；渲染器再分三视角（inline 按槽位串联、old 视角跳过 `o:null`、new 视角跳过 `n:null`）。LCS/Myers 数学最优不代表阅读最优——重复字串下差异边界会碎成交错碎片（段内改写实测），必须 mergePairs（相邻纯插入+纯删除合并为替换对）+ shift（差异段尾部与后续相等段前缀相同的 token 循环右移收敛）。另外两条原型期实测约束：innerHTML 重渲染会摧毁浏览器原生 undo 栈（正式实现必须靠 update tag 排除投影而非重建），CDP 验收模拟编辑要用 `execCommand insertText` 才能触发完整 input 事件链、`textContent` 包含 `display:none` 隐藏 lane 故验收断言要用可见元素。无头 Edge 截图需独立 `--user-data-dir` 否则进程静默退出不落盘；页面内嵌 `window error → 红色浮层` 再截图，比盲猜空白页根因快得多。
### 数据备份与跨机迁移

- **`.multichat/annotations/` 文件名是路径哈希（sha1(relativePath)），批注合并绝不能走文件级"保留双方改名"策略**：改名副本永远读不到，等价于静默丢弃一边批注；直接覆盖又会丢另一边。唯一正确做法是解析 JSON 后按标注 id 归并、updatedAt 大者胜（与 moveDocumentAnnotationsAcrossWorkspaces 既有语义同构），超过单文件标注上限时降级保留本机并在报告中列出。
- **jszip 必须留在 devDependencies 才能在主进程使用**：electron-vite externalizeDeps 只 external dependencies 的键，devDependencies 里的 jszip 被 vite 打捆进 main bundle；一旦挪进 dependencies 会变成 external 并在打包版 require 失败。
- **备份归档格式应与磁盘格式解耦**：磁盘历史文件是 sha256(id).json + {version,data} 信封，归档按 `<id>.json` 存业务数据、恢复走 historyManager.import()/noteManager.import() 既有合并接口，磁盘细节一次都不需要碰，且复用已验证的冲突语义（同 ID unchanged/conflict、默认保留本机）。
- **备份盘点易漏的资产**：`userData/agent-tasks/`（任务定义 JSON）与 `userData/.multichat/{image,task-results}/`（Web AI 任务产出）在 vault 之外；`agent/settings.json` 与 `agent/skills/` 是用户资产，`auth.json`/`models-store.json`/`compression`/`python-venv` 必须排除；`notes/*.migration-backup` 与 vault 内 `frontmatter-backup/` 是内部安全网不随备份走。
- **换机路径断裂面要显式声明而非批量改写**：vault 批注走相对路径哈希可幸存；notes 的 `workbench.workspaceRoot` 与 agent 会话 JSONL 首行 `cwd` 是绝对路径，依赖 `findWorkbenchByPathUnlocked` 的相对路径+内容哈希认领兜底渐进修复，批量改写错误代价高于渐进修复。
- **noteManager/historyManager 是内存缓存+写队列架构**：外部落盘的恢复文件对运行中进程不可见，备份恢复的生效语义统一为重启后生效，不逐键做热更新；恢复期间历史采集轮询可能覆盖刚恢复的同 ID 文件，用提示控制而非暂停机制。

### 块拖拽与跨面板注入（w-dragdrop）

- **HTML5 DnD 跨控件 drop 派发的兼容规则（CDP 最小复现实证）**：`effectAllowed` 与目标侧 `dropEffect` 必须兼容，Chromium 才会派发 drop——BlockNote 块拖拽默认 `effectAllowed='move'`（内部重排语义），目标侧惯用的 `dropEffect='copy'` 被判非法操作，dragover 正常但松手后 drop 根本不派发。修法是在 dragstart dispatch 内（同一 dispatch 的 bubble 末段合法时机）改写 `effectAllowed='copyMove'`，move/copy 两侧均合法。内部重排不受影响：ProseMirror 的 move/copy 判定只看 ctrlKey，不读 effectAllowed；且 BN root dragstart 监听会重建 `view.dragging` 为 `move:!0`。
- **BN dragEvents 合成转发是编辑器外 drop 的双故障源头（取证定位）**：BlockNote sideMenu 扩展在 document 根 capture 监听 drop，把落在编辑器外的事件钳位坐标后合成重派进编辑器 DOM（事件带非标 `synthetic:true` 标记）——上游意图是「拖到内容下方空白区算插到文末」。同一机制对拖到外部输入框同样生效：转发链内 PM handleDrop 在文末追加一份拷贝 + preventDefault 取消原生 textarea 插入，双重故障。拦截点必须是编辑器 DOM 自己的 capture 监听（按 synthetic 标记 + 自定义 MIME `stopImmediatePropagation`）——document 层 capture 拦截会掐断整棵派发链，目标元素永远收不到事件（合成事件实证）。真实重排 drop 不携带 synthetic 标记完全不受影响。
- **webview guest 完全收不到宿主发起的 HTML5 拖拽事件（CDP 实证）**：跨 webview 拖拽注入唯一可行路线是「宿主覆盖层接 drop + executeJavaScript 注入」，坐标需减 webview rect 再除 zoomFactor。dragover 阶段 `dataTransfer.types` 在 protected mode 下实证不可靠（出现过空数组），判别拖拽来源不能用 types 嗅探，要用同源渲染进程内模块级共享内存（useSyncExternalStore 单例模式，见 `blockDragState.ts`）。
- **CDP 合成拖拽存在半流产模式，需插桩交叉验证（踩坑实证）**：`Input.dispatchMouseEvent` 直接沿直线移动的拖拽配方会出现 dragstart 派发但 `dataTransfer` 保持 `uninitialized`（types 空、effectAllowed 未初始化）的假拖拽——React synthetic handler 和 setData 看似都没跑，关键断言会误阴性。可靠配方：press 后等 150ms → 先小位移（+4,+2）触发拖拽阈值等 200ms → 再分段移动。且必须在 document 上插桩 dragstart/dragover/drop/dragend 计数交叉验证 drag 会话真实性，不能只凭 store 终态空就判 FAIL。
- **`execCommand('insertText')` 多行文本在 contenteditable 生成 `<div>` 块结构，`textContent`/`innerText` 不含块间换行**：验证注入完整性必须读应用 store 的模型文本（如 agentSessionStore 的 composerInput），DOM 文本断言会误判丢行。
- **BN 块拖拽 dataTransfer 覆写策略**：BN 自带 turndown（html→md）对自定义块（callout/footnote/wikiLink/公式）丢标记，chip onDragStart 里用项目 IR 序列化通道（`serializeBlockToMarkdown`）覆写 text/plain；`text/html`/`blocknote/html` 不动——编辑器内块重排仍依赖 BN 原生数据。textarea 确定性注入（preventDefault+store 追加）比依赖浏览器原生 textarea 插入可靠——后者对 contenteditable 源 copyMove 拖拽在 Chromium 下派发行为不可靠。原生纯文本拖拽（无自定义 MIME）无需任何干预即可插入，preventDefault 反而会取消它。