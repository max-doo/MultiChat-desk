> Created: 2026-11-30 03:32 (Asia/Shanghai)

# workbench Word 编辑：genoffice 全量移植实施文档

本文档记录 `.docx` 编辑功能第二阶段的最终形态：genoffice 渲染层编辑器**全量移植**（Ribbon 全功能 + 编排层整体引入）取代第一阶段的 Lexical 自研方案。第一阶段的规划文档（`workbench-office-editing-impl-plan.md`）中"字节保留引擎"路线判断仍然成立并已被继承——保存内核同为 genoffice docx-engine 的 patch 机制；变化的是编辑表面：不再自研，直接复用 genoffice 的 TipTap 编辑器与 Ribbon 编排层。

## 1. 方案决策与依据

第一阶段（Lexical 内核 + 自研块树映射）完成原型后，对照 genoffice 的功能清单发现：表格编辑、分页排版、修订、批注、页眉页脚、域代码、邮件合并等 Word 核心能力的 UI 与编辑逻辑合计十万行级，自研薄 UI 的调试工作量不可接受（用户明确否决）。genoffice 上游（genspark-ai/genoffice，Apache-2.0，commit 2c17f6a）的 `apps/docs` 本身就是 Electron+React+TipTap 的同构应用，其编排层 App.tsx（1.35 万行）与编辑器模块（editor/、commands/、components/）可直接提取复用。决策：**最大化复用，只适配宿主差异**。

许可面：Apache-2.0 允许商用修改再分发，LICENSE/NOTICE 已随 vendor 目录保留；vendor 树内不做重命名重构，一切适配固化进提取脚本（`scripts/extract-genoffice-docs.py`），保证可对照上游 diff 同步修复。

## 2. 架构形态

```
src/renderer/vendor/genoffice-docs/     —— 上游渲染层提取（可再生成，禁手改）
   editor/        TipTap 扩展体系（87 个扩展：分页、表格、修订、域、绘图、公式、拼写红线……）
   commands/      Ribbon 命令层（menu-commands/menu-state/ribbon-controls）
   components/    Ribbon/对话框/面板（100+ 组件）
   file-actions.ts  保存/导出/打印管线
   styles.css + pkgs/ui/  设计 token 与组件库样式
src/renderer/src/components/workbench/docx-edit/
   WorkbenchDocxDocument.tsx   宿主文档组件（预览/编辑切换、保存状态、冲突弹窗、离开守卫）
   genoffice/
     GenOfficeEditorShell.tsx  上游 App.tsx 编排层的宿主化改写（1.33 万行）
     desktop-bridge.ts         window.desktop 系统能力桥（66+ 方法）
     boot.ts                   模块级一次性装配（样式/i18n/键位层）
     spell-engine.ts           nspell 拼写引擎（见第 5 节）
src/main/ipcHandlers.ts         genoffice:* IPC（31 通道，打印/导出/主题/拾取）
src/main/vendor/genoffice/      docx-engine 保存内核 + ipc-support 移植模块
```

### 2.1 宿主编排层的关键改写

`GenOfficeEditorShell.tsx` 是上游 `App.tsx` 的宿主化版本，差异集中在生命周期：

- **文档身份**：上游是"应用级文档"（打开/新建/另存/多窗口），workbench 是"文件列表驱动的固定身份"。props 字节经一次性 blob URL 喂入上游 `loadFile` 管线；`openFile/newFile/openRecent/moveFile/switchWindow/模板库` 全部死端化（入口若残留则提示"文档的打开与切换在左侧文件列表中进行"）；文件菜单只保留 保存/打印/四项导出。
- **保存桥**：上游保存管线（重解析校验、reload-after-save、setContent 重建）完整保留；落盘经 per-path 注册的 `saveDocx` 桥方法 → `officeedit:write` IPC（baseMtime 冲突检测 + 原子写 + 备份）。自动保存固定关闭（workbench 的保存语义由宿主统一管理）；Ctrl+S 的 capture 监听由宿主层接管，避免多编辑器焦点串扰。
- **AI 剥离**：AiPanel/编辑队列/protocol 执行器/grammar 模型调用/synonyms/thesaurus/zotero/mcp-bridge/`__genofficeControl` 全量删除（约 250 行编排代码 + 对应 vendor 死代码裁剪）。`aiPageSetupAccess`（纯页面设置访问器，无 AI 依赖）按上游原样保留——`setIndexSection` 依赖它。
- **比较/合并结果承载**：上游开在独立 tab；workbench 落为 workspace 根目录的 `比较结果.docx`（自动避让序号）并直接打开——用户可见、可改名、可删除。
- **粘贴链接（Paste link）**：上游依赖主进程级跨文档剪贴板令牌交换，宿主不引入；桥提供空实现，粘贴链路安静退化为普通粘贴。

### 2.2 循环依赖 TDZ 修复（关键陷阱）

vendor 内存在 `extensions → table-formula → field-results → extensions` 的 ESM 循环。循环求值按 DFS 发现顺序：只有 `extensions` 作为循环中首个被发现的模块时，它的模块体才最后执行（此时 `TableFormulaExtension` 已完成初始化）。上游 App.tsx 靠 `./control` 传递链**意外**保证了这一点；剥离 ai/control 后循环顺序翻转，table-formula 抢先求值触发 `Cannot access 'TableFormulaExtension' before initialization`。修复：shell 文件首行显式 `import 'vendor/.../editor/extensions'`（ADAPTATION 注释 word-host-1）。约束：renderer 侧不得有其他模块先于 shell 触达 vendor 循环成员。

### 2.3 CSS 宿主共生

上游 `:root`/`*`/`html,body` 全局规则会污染 workbench 宿主界面。提取脚本 postprocess 收敛：token 定义移入 `.app` 作用域、box-sizing 限定 `.app,.app *`、body 规则并入 `.app` 自身、`:lang()` 复合化。打印时隐藏宿主 chrome 的规则（`body *:not(:has(.app)):not(.app):not(.app *)`）随 print 媒体块注入。

## 3. IPC 能力映射（31 通道）

| 类别 | 通道 | 说明 |
| --- | --- | --- |
| 打印 | `print` / `printers` / `print-pdf-buffer` | printToPDF 走隐藏渲染页；`print-pdf-buffer` 用于导出 PDF 的分页 buffer |
| 导出 | `export-pdf` / `save-merged-pdf` / `export-html` / `export-markdown` / `pick-export-images-target` / `take-export-pdf` / `write-export-image` | pdf-lib 合并分页 buffer + GoTo 内部链接重写；图片落 `<文件名>.assets/` |
| 主题 | `pick-theme` / `save-theme` / `list-themes` / `delete-theme` | userData/Themes 目录，.thmx 过滤 |
| 样式管理器 | `organizer-open` / `organizer-save` | per-webContents 授权集 + zip 校验 |
| 剪贴板 | `copy-image-to-clipboard` | image+html 双格式（html flavor 携带尺寸/对齐元信息，粘贴回编辑器不丢版式） |
| 文件拾取 | `pick-docx` / `pick-link-file` / `read-file-bytes` / `save-image-as` | pick 授权集校验 |
| 链接源 | `open-link-source` | 链接编辑对话框「打开源」：Word 域链接指向的本地文件按白名单扩展名用系统默认应用打开，白名单外只在资源管理器定位；UNC/http 拒绝。相对路径按文档所在目录解析（`ipc-support/link-source.ts` 移植自上游 `main/link-source.ts`） |

刻意不实现：`save-template`（模板库语义）、`spell-replace`（渲染层直接改文档）、加密文档解密链（officecrypto-tool 依赖重，加密文档不开放编辑——L4 级锁定语义）。邮件合并两通道已随功能整链拆除（见第 7 节）。

## 4. 拼写检查：nspell 引擎（重要独立决策）

上游依赖 `webFrame.getWordSuggestions`/`isWordMisspelled`，其链路为 Chromium 拼写服务：Windows 上优先走系统原生拼写 API（`MSFT_SpellCheckFactory`），**本机该 API 缺失**（实测 ProgID 不存在）；兜底 hunspell 需 Chromium 自动下载 Google CDN 词典——实测 CDN 可达、词典下载落盘正确，但 Chromium 拼写服务仍不消费任何词典（`.bdic` 预置/CDN 下载/`setSpellCheckerLanguages` 触发/force hunspell 全部无效，最小 repro 复现）。**结论：Electron 42 原生拼写在此类 Windows 环境彻底不可用，上游 genoffice 同样受害。**

替代实现：`spell-engine.ts`，nspell（hunspell 兼容纯 JS 引擎）+ dictionary-en@4.0.0 词典（4.96 万词条，随包分发 `src/renderer/src/assets/spellcheck/`）。特性：

- 全部检查同步、离线、确定性；词典异步加载，就绪前 `isMisspelled` 保守返回 false（不误标），就绪后派发 `genoffice:spell-ready` 事件驱动编辑器全量重扫（复用 respellNonce 机制）
- Ignore All / Add to Dictionary / Reset Ignored 全闭环，持久化于 localStorage（实例级隔离）
- 红线渲染链（CSS Custom Highlight API `docs-spelling`）与右键建议菜单完全兼容
- 当前仅英文词典；`spellLanguages` 诚实报告 `['en-US']`（SpellingDialog 语言选择不误导）
- **陷阱**：nspell 构造器用 Node `is-buffer` 判定 dic 参数——浏览器 Uint8Array 不是 Buffer，会以空词典静默失效；dic 必须按文本传递（UTF-8 词典纯 ASCII 可逆）
- 依赖面：nspell（prod）+ @types/nspell（dev）；`.aff/.dic` 需 vite `assetsInclude` 注册；`.aff`（3KB）构建时内联为 data URL，`.dic`（550KB）产出独立资产

## 5. 已知边界与死端

| 项 | 状态 | 理由 |
| --- | --- | --- |
| 加密 .docx | 检测拒绝+居中提示 | `officeedit:open` 检测 CFB+EncryptedPackage 下发 `encrypted` 标记；编辑器不挂载，页面居中显示「文档受密码保护，无法预览或编辑」+「在本地打开」按钮（不落成无路径空白文档让编辑内容丢失） |
| Save As/另存副本 | 桥返回诚实错误 | workbench 文档身份固定；`saveDocxAs/saveDocxNew/saveDocxTo` 返回中文错误由上游 toast 呈现，文案如实写明「编辑内容没有可写回的文件」（兜住打开失败回退的无路径文档保存一角，防 TypeError 静默吞错） |
| 损坏 .docx 打开 | 回退空白文档（上游语义） | 解析失败时 vendor 管线落成无路径空白文档，编辑内容无法写回原文件（保存时被上一条拦截并如实报错）；加密文档已前置拦截，非加密的损坏文件未做前置解析探测（避免双重解析开销） |
| Paste link 跨文档链接 | 安静降级 | 跨文档令牌交换依赖主进程剪贴板管线，无对应宿主概念 |
| redact（对 AI 隐藏） | 入口已删除 | 本应用无读取文档的模型，功能只剩误导性 UI；宿主断开 onRedact/onUnredact 接线（vendor ContextMenu 可选回调驱动，不接线即自动隐藏）；redaction mark/schema/docx 往返层保留保真既有文档 |
| 多窗口命令（新建标签/全部重排/合并所有窗口/切换窗口） | Ribbon 入口已删除 | workbench 无多窗口模型，桥 inert；「切换窗口」点开是空白菜单属静默死端。split view（拆分）是真实功能保留 |
| 主题/快捷键偏好云同步 | inert | 单实例 workbench 无多窗口同步语义 |
| 中文拼写 | 无词典 | hunspell 系无中文分词词典，诚实不报 |

## 6. 邮件合并整链删除 + 统一 UI（第二阶段改造）

两项改造同批落地（2026-11-30）：

**邮件功能全部砍掉**（用户决策）。Mailings ribbon tab、MailMergePanel、RecipientDialogs、merge-preview extension、mail-merge/ 目录（recipients/rules/range/layout/output/label-sheet/template）整链移除；连锁清理命令 id（mailings-*/insert-merge-field/tools-envelopes/tools-labels）、menu-state 置灰输入、ribbon-controls、快捷键、docs-shared ipc 类型、preload 桥、main 两条 IPC、ipc-support 两个移植模块、桌面桥两方法、shared 类型。保留：MERGEFIELD 域的静态显示（既有文档兼容）；`settings.xml` 的 `w:mailMerge` 主文档类型往返保真（file-actions 内联 labelTableIndex 判定逻辑）；规则域正则（域 id 保真语义）。vendor 侧全部删除固化于提取脚本 postprocess 44，已验证脚本输出与 vendor 树逐字节一致。

**统一 UI：预览/编辑不再是两个页面**。打开即挂载编辑器（预览=只读态），`WorkbenchDocxPreview`/`WorkbenchDocxToc`/`docx-preview` 依赖及配套 utils 整体删除。语义变化：

- 预览即 `editor.isEditable=false`：ribbon 编辑控件随 menu-state/EDITS 与 `canEdit` 自动置灰，粘贴/拖放/键入由 TipTap 层拦截；右键菜单、页眉页脚双击、浮动图片编辑等宿主交互通道同步锁定（shell `readOnly` prop 贯通）。
- 内容始终是内存版本（不再有"预览=磁盘版本"的对照语义）；撤销栈/光标跨模式保留；未保存标记在预览态同样显示（保存状态 chip 纳入 dirty 态）。
- 自定义 header 删除，ribbon 即页面顶部；预览/编辑 pills 与保存状态 chip 经 shell `trailingActions` 插在 ribbon 标签行右侧；「发送到 AI」浮于画布右下（`.docx-ai-fab`，bottom 42px 避让状态栏视图按钮区）。
- 加密文档 fallback 改为居中提示页（编辑器不挂载，预览也不可用——内容本就无法解析）。
- `Ctrl+S`/离开守卫/保存链不再有 editorMounted 门槛（编辑器常驻）；冲突裁决「重载磁盘版」以新字节整体重挂载编辑器（remountSerial key）。

**重叠入口清理（postprocess 45）**：ribbon 右上角「编辑▾」三态 docMode 下拉与预览/编辑 pills 功能重叠（其 viewing 档即只读切换，editing/reviewing 是修订开关——审阅 tab 的修订按钮仍在），且其 viewing 触达的 readMode 会改变页面渲染形态（隐藏页边距与编辑痕迹），与统一表面语义冲突——整链删除；同理删除视图 tab 与状态栏的「阅读模式」按钮。开始 tab 首位「转换」组与文件菜单的导出项逐项相同（上游同一 convertItems 节点渲染两处）——删除 home 组，文件菜单的 保存/打印/四项导出 入口保留。模式切换因此收敛为预览/编辑 pills 单一控制点。

## 7. 验证基线

- `tsc vendor-docs/web/node` 三侧零错误；`pnpm run lint` 零 error（13 个 warning 均为迁移前遗留）；`pnpm run build` 通过（含混淆）
- CDP 真实运行：编辑器挂载（Ribbon 10 tab/分页/状态栏）、键入+Ctrl+S 磁盘字节验证、拼写全链路、IPC 探针（printPdfBuffer 真实 PDF 字节/8 台打印机/合并输出校验/剪贴板双格式）
- 独立 worker 验收报告：`scratch/spec-audit-report2.md` + `scratch/cdp-accept-report2.md`（首轮发现 4 项必修：打印桥 `listPrinters` 命名缺口、加密文档静默链、redact 误导入口、`openLinkSource` 桥缺失，全部已修复并 CDP 复测通过；另有视图 tab 多窗口死按钮清理、提取脚本硬编码路径改相对定位）
- 第二阶段改造验证：CDP 实测统一 UI（ribbon 9 tab 无邮件/预览只读置灰/键入拦截/编辑-保存字节验证/撤销跨模式/加密 fallback/守卫三态）；独立 worker 双路验收报告 `scratch/spec-audit-unified.md` + `scratch/cdp-accept-unified.md`
