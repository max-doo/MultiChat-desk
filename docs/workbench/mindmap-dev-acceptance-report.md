# 思维导图解耦与独立面板：dev 实例实证验收报告

> Created: 2026-11-29 14:02 (+08:00)

验收对象：返修全部落地后的最终代码（含落盘归属规则矩阵、迁移 B 安全搬移、无来源调整降级、M1/M3 修复）。
环境：dev:instance acc（隔离 userData instance-acc，CDP 9666），测试 vault `.tmp-acceptance-vault`，全新 userData 基线。
证据目录：`.codex-attachments/mindmap-acceptance/`（截图 01-12 + cdp.mjs 驱动脚本）。

---

## 一、结论

**需返修**：16 项验收中 12 项通过/基本通过，2 项 major 失败、1 项 minor 失败、1 项 minor 观察、1 项部分通过。两个 major 都有实证证据：

1. **BUG-PANE-RELOAD（major）**：导图面板画布「载入文件」无效——外部修改后提示条正确出现，点击后横幅消失但画布内容不更新。文件标签页画布同样操作则正常（M3 修复生效），两处行为分叉。
2. **BUG-FILE-1（major，返修遗漏）**：`mindmapSaveHandler` 注册仍走 `useWorkbenchStore.getState()`（静态绑定 legacy pane 实例），free 模式文件面板打开导图时 handler 落在**未使用的 legacy store** 上，pane 自己 store 恒为 null。实证：聚焦文件面板时 paneHandler=false / legacyHandler=true；编辑后 150ms 内调 `saveActiveFile()` 返回 `{saved:false, reason:'binary'}`，Ctrl+S/切标签冲刷防抖语义在 free 文件面板完全不生效。数据无损失（拒写兜底 + 画布 500ms 防抖自动保存），但接管机制名存实亡。

## 二、设计文档第 9 节逐项

| # | 验收项 | 结果 | 证据 |
|---|---|---|---|
| 1 | vault 导图落 `mindmaps/`、文件树可见可开、渲染画布 | **通过** | `mindmapLibraryCreate` 落盘 frontmatter 正确；文件树 `category:'mindmap'`；截图 01 画布渲染非 markdown 文本 |
| 2 | .mindmap.md 原生渲染（含库外）、写管线分流、防抖落盘、双开冲突 | **部分通过** | 库外渲染/收养通过；拒写兜底通过（`reason:'binary'`）；防抖自动落盘通过；**但 Ctrl+S 冲刷失效（BUG-FILE-1）**；冲突出口（覆盖文件/载入文件）在文件标签页完整可用（覆盖后磁盘更新、横幅消失） |
| 3 | 删文档不删图、stale 标记、改名重连、roundtrip | **部分通过** | 删文档图保留、数据层 stale=true 正确；**但库列表 UI 不刷新（不显示划线/「来源已失效」）——mindmap 面板仅在导图文件变化时刷新，文档删除无触发**（BUG-LIB-STALE-UI，minor）；改名重连正确（source 跟随新路径）；frontmatter 未知字段（custom-key/xmind-version）roundtrip 完整保留 |
| 4 | 子目录递归扫描 + watcher | **通过（检测）** | 子目录导图 2 秒内入库列表；外部修改子目录文件提示条出现（逐目录 watcher 生效）；**重载无效（BUG-PANE-RELOAD 同源）** |
| 5 | 空面板初始化 mindmap 面板、库分组、无 file 面板扫描自持、重启恢复 | **通过** | EmptyPaneBody 有「思维导图」选项；库列表分「工作区/全局」两组（截图 11）；关闭 file 面板后 vault 扫描正常（2 条 entries）；重启后布局/activeMindmapId/vaultPath 全部恢复（截图 11 画布直接渲染子目录导图） |
| 6 | AI 面板来源枚举、休眠置灰 | **通过** | 来源下拉列出「ChatGPT（休眠）」disabled=true + 「工作区文档」可选项；真实页面枚举正确 |
| 7 | 迁移 A：JSON→全局库、记录保留、伪记录删除、幂等 | **通过** | `旧会话导图.mindmap.md`（source URL+platform）与 `独立导图.mindmap.md`（无 source）落全局库；记录保留 mindmapsLen=0 snapshotLen=61；local-mindmap-legacy 记录文件已删除 |
| 8 | 迁移 B：旧目录搬移、冲突 mtime 占名、(old N) 递增、残留保留 | **通过** | 新版（mtime 新）占目标名、占位退避保留 `(old)`、新目录旧版退 `(old 2)` 递增正确；`.multichat/mindmaps` 因残留 readme.txt 非导图文件而目录保留（安全搬移语义符合）；绑定不丢（stale=false） |
| 9 | legacy 入口取数切换 | **通过（代码路径）** | `ConversationMindmapPanel` 会话变体按 source=URL 过滤全局库、文档变体按 source=相对路径过滤 vault 库（467-520 行走查）；未做 legacy 模式 UI 全程验证（切换成本高且会污染布局） |
| 10 | 并发冲突 file-changed 出口 | **通过（文件标签页侧）** | 真实冲突场景（收养写盘改变 updatedAt 后画布再编辑）：横幅 + 「覆盖文件」「载入文件」双按钮完整呈现；覆盖文件落盘成功。**导图面板侧重载无效见 BUG-PANE-RELOAD** |
| 11 | lint/build 通过 | **通过** | 实现 worker 已验证（本次验收未重跑） |

## 三、新增归属规则验收项

| # | 验收项 | 结果 | 证据 |
|---|---|---|---|
| A | 空白导图落盘跟随面板绑定 | **通过** | 绑定 vault 时新建落 `<vault>/mindmaps/思维导图.mindmap.md`；切「仅全局库」后落 `<userData>/mindmaps/`（文件系统实证） |
| B | 懒自动跟随 + 手动覆盖 | **通过** | 无 file 面板时创建 mindmap 面板 vaultPath=null；加 file 面板绑定 vault 后自动跟随；`vaultManualOverride:true` 后再加新 file 面板不再跟随 |
| C | 选区插入落点 | **通过** | vault 绑定时自动建图落 vault 库、source 记会话 URL、选区文本作为节点插入（`选区插入测试句子.mindmap.md` 实证）；来源页面身份校验有效（伪造 URL 被拒：「来源页面已切换，选区未插入导图」） |
| D | 文档导图 vault/无 platform；对话导图全局/有 platform | **通过** | 文档导图 frontmatter 无 platform 字段（M1 修复实证）；迁移的会话导图 frontmatter 有 `platform: chatgpt` + source URL |
| E | 文件标签页外部变更感知（M3） | **通过** | 外部改写后提示条出现，「载入文件」点击后画布更新为新内容（`外部感知节点` 实证出现）；代码走查确认非编辑态自动重建画布机制（WorkbenchMindmapFileEditor 123-143 行） |
| F | mindmaps:blank-source 移除 | **通过** | `window.api.mindmapsBlankSource` undefined；ipcHandlers/preload 均无 blank-source 残留 |

## 四、降级路径与防回归

- **无来源导图调整降级**：`mindmapsModify`（无 conversationId/source）调用成功进入 loading 阶段（最终因页面未登录 error 属环境限制），不再前置报错「无来源不可调整」——降级路径通过。
- **级联删除链移除**：ipcHandlers/preload 无 mindmap-impact；noteManager 无按来源前缀删除分支与 workbenchTrashImpact；FileTree 无导图警示文案（静态 grep 全绿）。
- **伴读路由**：CustomContextMenu 按 mindmap 面板存在性路由 onMindmap；webviewManager hasMindmap 改查全局文件库（代码走查）。

## 五、失败项详述（返修依据）

### BUG-PANE-RELOAD（major）：导图面板画布「载入文件」无效

**复现**：mindmap 面板打开任意导图 → 外部改写该 .mindmap.md（加节点）→ 提示条出现（watcher 正常）→ 点「载入文件」→ 横幅消失，画布内容不变。
**对照**：文件标签页打开同一文件做同样操作，「载入文件」后画布正确更新。
**根因推断**：`MindmapWorkspace` 的 MindmapEditor `key={activeMap.id}` 恒定（WorkbenchMindmapFileEditor 有 reloadKey 而它没有）；onReload→refresh() 重新拉库数据后，外部写不推进 updatedAt，编辑器同步效应（ConversationMindmapPanel 147-148 行）再次判定「版本未变但内容变了」→ 拒绝应用并重新置 externalChange。IPC 层数据正确（mindmapLibraryList 含新节点），纯渲染层问题。
**证据**：截图 10（重载后画布缺「面板重载节点」）；IPC hasNodeInIpc=true vs 画布 hasNode=false。

### BUG-FILE-1（major，返修遗漏）：保存接管注册错路由

**实证**：free 文件面板激活导图时 `window.__workbenchPaneStores.get(paneId).getState().mindmapSaveHandler=false`，`window.__workbenchStore.getState().mindmapSaveHandler=true`（legacy store）。
**根因**：`WorkbenchMindmapFileEditor.tsx:110` 用 `useWorkbenchStore.getState().setMindmapSaveHandler()`——静态方法固定绑定 legacy pane 实例（workbenchStore.ts 5183 行注释自己写明「组件内需按 pane 路由的命令式用法请改用 useWorkbenchPaneStoreApi()」）。同文件 139 行 `useWorkbenchStore.setState({activeFileContent})` 同款错误。
**影响**：Ctrl+S/切标签自动保存命中时走 binary 拒写，画布防抖冲刷永不执行；数据靠 500ms 防抖兜底不丢，但「立即保存」语义失效。

### BUG-LIB-STALE-UI（minor）：文档删除后库列表 stale 视觉不更新

数据层 `stale:true` 正确，但 mindmap 面板库列表继续按非失效样式渲染，「来源已失效」与重绑/解绑入口不可见。根因：mindmap 面板 refresh 仅由导图文件变化（onNotesChanged）驱动，文档删除不产生该事件。截图 12。

### OBS-TAB-DANGLE（minor，设计外观察）：文档改名级联改导图文件名，已打开标签失锚

文档改名时导图文件名跟随（`报告.mindmap.md→报告v2.mindmap.md`——文件化设计期既有行为，非本次新增）；但 workbenchStore.renameNode 的标签重映射只覆盖被改名节点本身，不覆盖级联改名的导图，已打开导图标签指向不存在路径。设计文档未明确导图文件名是否应跟随文档（评审未覆盖），建议设计层裁决：要么导图文件名不跟随文档改名，要么标签重映射覆盖级联路径。

## 六、其他观察（非失败项）

- 导图库列表「思维导图」重名条目多（空白新建统一命名），属既有命名策略，非缺陷。
- 选区插入的标题截取（24 字符）与 frontmatter title 不一致（文件名带选区文本而 title 仍为「思维导图」），轻微不一致。
- 库列表 icon 区分清晰（会话=sparkle、文档=doc、独立=导图），符合克制文案规范。

---

## 第三轮复验（2026-11-29 14:29 (+08:00) 实证）

复验范围：第三轮返修修复的 BUG-PANE-RELOAD / BUG-FILE-1 / BUG-LIB-STALE-UI / OBS-TAB-DANGLE 四项，外加回归抽查三项（编辑态外部变更保护、懒自动跟随、库分组显示）。环境：dev:instance acc 隔离实例（CDP 9666，vite 5301），vault `.tmp-acceptance-vault/`，证据 `.codex-attachments/mindmap-acceptance/`（round3 前缀）+ 截图 round3-final.png + round3-results.json。

**总体结论：7/7 全部通过。** 四个返修项的修复语义均实证符合预期，回归抽查无劣化。

### 1. 面板侧「载入文件」修复确认 —— 通过

free 导图面板打开导图 → 外部改写 .mindmap.md 加入新节点 → 外部变更提示条出现 → 点击「载入文件」：

- 点击前：提示条在、画布无新节点（hasNode=false）
- 点击后：新节点立即出现在画布（hasNode=true）、提示条消失且不再复活（持续观察 bannerStayDead=true）
- 修复语义符合说明：「显式采纳」重置 current/baseline 为 props，而非 key 重挂载——编辑器实例不重建，内容直接替换
- 对照回归：文件标签页侧同操作仍正常（共享内核未改坏）

第二轮的 BUG-PANE-RELOAD（点载入后画布不更新、banner 复活循环）不再复现。

### 2. free 文件面板 Ctrl+S 冲刷修复确认 —— 通过

聚焦文件面板后实测 store 路由：`paneHandler=true / legacyHandler=false`（第二轮时是相反的，handler 错挂 legacy store）。画布编辑后 150ms 内调 `saveActiveFile()` 返回 `{saved:true}`，磁盘文件 frontmatter title 与 H1 均更新为编辑值（证据 round3-results.json 的 flushFileEvidence：title「子目录导图冲刷验证」落盘）。`reason:'binary'` 拒写路径不再被命中，「立即保存」语义恢复。

### 3. 库列表 stale 自动刷新确认 —— 通过

删除导图绑定的来源文档（docs/报告v3.md）→ 3.5 秒内库列表自动刷新出划线行「报告导图」+「来源已失效」标记 +「重绑」入口，无需手动刷新面板。第二轮 BUG-LIB-STALE-UI（数据层 stale 正确但视觉不更新）不再复现。后续文档改名重连后 stale 标记正确消除（证据截图 round3-final.png 中该行恢复正常样式），说明失效标记是真实的双向联动而非单向粘贴。

### 4. OBS-TAB-DANGLE 修复确认 —— 通过

文件面板同时打开「绑定文档 X」与「导图 X.mindmap.md」两个标签，store 级 renameNode 重命名 X → Y：

- 导图文件级联改名 Y.mindmap.md
- 两个已打开标签路径全部跟随重映射（截图 round3-final.png 顶部标签栏：`报告final.mindmap…` 与 `报告final.md` 并存且激活态不丢）

验证方法说明：标签重映射逻辑在 store 层（renameNode），IPC 直调 `workbenchRenameNode` 会绕过该逻辑——第一轮曾因此误判，本轮走 store 级调用测的是真实用户路径。

### 5. 回归抽查 —— 三项全部通过

- **编辑态外部变更保护**：画布编辑未落盘时外部改写文件，用户编辑不被静默覆盖（输入值保留、磁盘不含用户编辑、出现「覆盖文件/载入文件」双按钮提示条）。截图 round3-final.png 中面板顶部黄色提示条即该场景实证。
- **懒自动跟随**：重置 mindmap 面板为未绑定（vaultPath=null、vaultManualOverride=false）后，2 秒内自动跟随布局内 file 面板的工作区重新绑定（autoFollowed=true），且 manualOverride 保持 false（未污染手动覆盖位）。
- **库分组显示**：库列表「工作区」组（含子目录导图、占位避退等 8 项）与「全局」组（独立导图、旧会话导图等 3 项）分组渲染正常，证据 round3-final.png。

### 证据清单（round3）

| 文件 | 内容 |
| --- | --- |
| `round3-final.png` | 最终态全景截图：标签重映射 + 库分组 + stale 消除 + 外部变更提示条 |
| `round3-results.json` | CDP 固化证据：flush 文件磁盘内容、面板绑定状态 |
| `round3-check.mjs` / `round3-snapshot.mjs` | 本轮复验用 CDP 脚本（可复跑） |

### 复验结论

第二轮报告的 2 个 major（BUG-PANE-RELOAD、BUG-FILE-1）与 2 个 minor（BUG-LIB-STALE-UI、OBS-TAB-DANGLE）全部修复验证通过，回归抽查无劣化。从验收 worker 视角，本功能已无已知 blocker/major/minor 未决项，可进入交付流程。残余观察项（非失败）：第二轮第六章的三项轻微观察（重名条目、选区标题截取不一致）未在本轮复验范围内，属既有行为，不影响验收结论。
