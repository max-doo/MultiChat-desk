# 思维导图解耦与独立面板 — Spec 符合性审查报告

> Created: 2026-11-29 13:14 (+08:00)

审查人：独立验收 worker（mindmap_spec_audit），未参与实现。
审查对象：工作区相对 HEAD 的全部未提交改动（28 个文件）+ 3 个新建文件，对照 `docs/workbench/mindmap-decoupled-panel-design.md` 逐节核查。
审查方法：git diff 全文审读 + 源码交叉验证（调用方契约、冲突链、watcher 链、IPC 双侧同步）。lint/tsc/build 已由实现方验证通过，本报告不重复。

## 总体结论：需返修

**2 个 blocker**（迁移 B 数据销毁路径、独立导图无法调整）+ **4 个 major**（文档材料 source 丢失、modify 来源面板错配、文件标签页外部变更不刷新、MindmapWorkspace 重复实现的状态机分叉）。数据层主体（frontmatter roundtrip、递归扫描/逐目录 watcher、迁移 A 幂等清扫、级联删除移除、写管线分流）实现质量高，符合设计。

---

## Blocker

### B1. 迁移 B 尾部 `rm(legacyDir, { recursive: true })` 销毁所有未搬移文件

- 设计章节：7.3（迁移 B「单文件失败不阻断」语义）
- 位置：`src/main/noteManager.ts` `migrateLegacyMindmapDir` 末尾（约 461 行）

代码注释写着「非空残留说明有未搬动文件，保留」，但 `fs.promises.rm(dir, { recursive: true })` 对非空目录**不会报 ENOTEMPTY**——它递归删除目录内全部内容。后果：

- 任何搬移失败（跨卷 copyFile 失败、rename 冲突退避失败）的 `.mindmap.md` 被直接销毁；
- 旧目录里的非导图文件（用户放入的其他内容）同样被销毁；
- 冲突退避分支中 `(old)` 名已被占用时 `continue` 跳过搬移，文件留在原地——随后被 rm 销毁。

证据：`rm` 的 recursive 语义是 force-remove tree；注释意图（保留残留）与代码行为直接矛盾。应改为 `rmdir`（非 recursive，非空时抛错被 catch 保留）或先检查空目录再删。

严重度说明：设计自述「v1.3.5 未发布，只服务开发期工作区」，降低了暴露面，但这是**不可逆数据销毁路径**，且该路径在每次打开含旧目录的工作区时自动触发，必须修复后才能发布。

### B2. 无来源导图（独立导图）冷启动修改必失败

- 设计章节：6.5「新建空白导图」、3.2 独立导图是一等公民
- 位置：`src/main/services/MindmapService.ts` run()（约 385 行）+ `src/main/ipcHandlers.ts` modify loadContext（约 1000 行）

链路：`run()` 中 `if (edit && (!reused || edit.includeSourceContext))` 即调用 `loadContext`——`!reused` 是**每次冷启动修改**（无 retained 生成会话）的常规路径，与 includeSourceContext 无关。ipcHandlers 的 loadContext 对 `!source`（独立导图、来源记录缺失）直接 `throw new Error('该导图没有来源上下文，请仅基于导图内容调整')`。

后果：**所有无来源导图**（新建空白导图、迁移后的 local-mindmap-legacy 导图、来源记录被清理的会话导图）第一次调整必失败。错误文案「请仅基于导图内容调整」暗示设计意图是降级，但实现是抛出阻断。migration A 产出的独立导图全部命中此路径——这是迁移直接制造的功能失效。

修复方向：`!source` 时仅在显式 `includeSourceContext` 下报错；默认返回 `{ snapshot: '', origin: 'snapshot' }` 让调整仅基于导图内容进行。

---

## Major

### M1. vault 文档材料生成导图丢失 source 绑定，且错误写入 platform

- 设计章节：3.3「归属由材料来源决定」、2「文档导图不写 platform」
- 位置：`src/main/services/MindmapService.ts`（约 599-620 行）；`src/renderer/src/components/free/FreeMindmapPaneContent.tsx` `resolveDocumentMaterial`

两层缺陷叠加：

1. `resolveDocumentMaterial` 对文本类文档（md/txt）构造的 MindmapMaterial **不带 relativePath**（kind='document' 分支只传 text/fileName）；
2. MindmapService 落库时 `source: material?.kind === 'document' && material.relativePath ? material.relativePath : ''`——而二进制文档（PDF/Word/PPT/HTML）的 kind 是 `'pdf'|'word'|'presentation'|'html'`（`mindmapFileKindOfPath`），**永远不等于 'document'**。

后果：free 面板从**任何** vault 文档生成的导图 source 全部为空（绑定丢失，违反验收 1「source 指向文档」），且 `platform` 被错误写入生成平台（文档导图按设计不应有 platform，2 节明确「文档导图不写」）。

修复方向：① `resolveDocumentMaterial` 两分支都带 `relativePath`；② 落库判断改为 `material?.relativePath`（或 `material.workspaceRoot` 存在即文档来源），platform 按「有 relativePath 即文档导图不写」。

### M2. free 面板 modify 的 `source` 错配到无关 AI 面板

- 设计章节：6.5（调整上下文来自来源会话）
- 位置：`src/renderer/src/components/MindmapWorkspace.tsx` submit()（约 315-330 行）

```ts
const sourcePane = activeEntry?.source && /^https?:\/\//.test(activeEntry.source)
  ? aiSources.find(item => {
      const ref = useAppStore.getState().webviewRefs.get(item.paneId)
      return ref?.getWebContentsId() != null
    })
  : undefined
```

只验证「source 是会话 URL」，然后取**第一个有 webview 引用的 AI 面板**——不按 URL host/平台匹配、不排除休眠面板、不校验面板当前 URL 是否就是导图 source。modify 的 live 上下文采集会读一个**完全无关的会话**（甚至不同平台），注入错误的调整上下文。

修复方向：按 `activeEntry.source` 的 host 匹配面板模型 URL host，且校验面板当前会话 URL 与 source 一致（或至少同源会话）；不匹配则不传 `source`（退回快照上下文路径）。

### M3. 文件标签页打开的 .mindmap.md 对外部变更完全无感知

- 设计章节：5.4「两处底层都走同一条导图保存管线……让另一侧画布在非编辑态下自动刷新」；验收 2
- 位置：`src/renderer/src/store/workbenchStore.ts` `reconcileActiveFileWithTree`（约 1204 行）+ `WorkbenchMindmapFileEditor.tsx`

`reloadable` 白名单只有 markdown/text/code，mindmap 类别不在其中——`activeFileContent` 对 mindmap 文件**永不重载**。`WorkbenchMindmapFileEditor` 也没有订阅 `onNotesChanged`。后果：

- 外部软件（XMind/文本编辑器）修改导图文件后，文件标签页的画布永远显示打开时的陈旧内容；
- 用户在陈旧画布上继续编辑 → 保存时靠 `expectedMarkdown` 正文比对兜底弹冲突，但设计 5.4 描述的「非编辑态自动刷新」在文件面板侧完全不存在；
- 全局库 watcher/notes:changed 广播链（设计 P3 验收点）对文件标签页无效。

修复方向：`WorkbenchMindmapFileEditor` 订阅 `onNotesChanged`（或 fs-changed 过滤自身路径），非编辑态重新读盘刷新 `activeFileContent`/重建 map prop；编辑态维持冲突出口。注意 mindmap 管线写盘不经 `workbench:write-file`，vault fs watcher 会把它当外部变更广播（见 M6），这个广播恰好可以被利用为刷新信号，但要避免自写回环。

### M4. MindmapWorkspace 与 ConversationMindmapPanel 双份生成/候选/插入流状态机分叉

- 设计章节：6.4「抽出的共享内芯……原样提取」「三个入口都成为内芯上的薄适配壳」
- 位置：`src/renderer/src/components/MindmapWorkspace.tsx`（新写 ~600 行）vs `ConversationMindmapPanel.tsx`（原有状态机保留）

实现方自述为「防回归优先」的技术债。评估结论：**不可接受为静默技术债**，理由：

- 两份状态机已实现的功能并不等价且各自有错：legacy 面板用 capture()+材料直达，free 内芯用 notesCaptureSource；插入流的确认条/重试逻辑两边实现不同；后续任何 bug 修复必须在两处同步（本案审查已在两侧各发现不同问题）；
- 设计 6.4 的复用边界划分（内芯 vs 适配壳）正是为了消除这类分叉，实现方绕开了设计的核心结构决策。

但考虑到 legacy 面板改动面大、回归风险真实存在，可接受的最小收敛：legacy 入口维持现状**作为过渡**，在本轮验收报告中显式记录，由用户决定是否追加拆分任务；不作为本轮返修的 blocker，但必须写入已知债务。若用户目标包含「设计即权威」，此项升级为返修项。

---

## Minor

### M5. 迁移 B 冲突退避在 `(old)` 名被占用时丢弃搬移

`src/main/noteManager.ts` `migrateLegacyMindmapDir`：`fallbackFree` 已存在时 `continue` 跳过该文件——文件留在旧目录随后被 B1 的 rm 销毁。修复 B1 后此项降级为「文件留在旧目录不迁移」，但仍应追加 `(old 2)` 等递增后缀而不是放弃。

### M6. mindmap 管线写盘不抑制 vault fs watcher 广播

mindmap 写盘走 `writeMindmapFile`（`mindmapFileService`），不经 `workbench:write-file`，因此不触发 `markWorkspaceSelfWrite`——vault 整树 fs watcher 把每次导图防抖保存广播为外部 fs-changed，引发文件树重扫等连锁反应。功能上当前无害（mindmap 类别本来不 reload），但持续编辑导图期间文件树反复刷新属于性能浪费；且若按 M3 修复方向利用该广播做刷新信号，需要区分自写。建议：导图写盘路径补充 `markWorkspaceSelfWrite` 语义等价物，或在广播载荷中带路径供渲染层过滤。

### M7. vaultRoot 为 null 时 mindmapLibraryList 仍扫描全部已授权 vault

`MindmapWorkspace.refresh`：`vaultRoot ? [vaultRoot] : undefined`——undefined 在主进程回退为「全部已授权 vault」（`mindmapLibraryService.listLibrary`），而渲染层 `vaultRoot` null 时根本不展示 vault 组。未绑定状态下面板触发的是全 vault 扫描+正文传输，纯浪费。建议显式传 `[]`（契约需支持空数组=不扫 vault）。

### M8. MindmapPaneChromeHeader 的 vault 切换存在激活竞态

切换 vault 后立即渲染 MindmapWorkspace 并触发扫描，而 owner 激活（`activateWorkspaceOwnerAdapter`）是异步的——扫描首跑可能因未授权被拒/返回空，依赖 notes:changed 或 TTL 收敛。表现为切换瞬间库列表闪空。验收时应实测；若可感知，需要在激活 resolve 后再渲染内芯或传入就绪门槛。

### M9. vault 文档清单不随文件树变更刷新

`FreeMindmapPaneContent` 的 `vaultDocuments` 仅在 vaultPath 变化时读一次；新建/删除文档后重绑下拉与生成文档选择器内容陈旧。可接受为 minor（切换 vault 即刷新），但长会话中「重绑到刚新建的文档」会找不到目标。

### M10. `mindmaps:add` IPC 已无调用方

`mindmapsAdd` preload 保留但 renderer 无调用点（rg 零命中），成为死契约。设计 8 节表中该通道未列保留义务，建议删除或明确注释保留理由。

### M11. StandaloneMindmapPanel 回退到任意全局导图

无 sourceless 导图时取 `global[0]`（可能是会话导图）——QuickPage 壳场景边界，行为可商榷但不影响 free 主线。

### M12. libraryWidth 持久化无拖拽 resize（实现方自述偏差③）

设计 6.3 图示的库列表宽度调整未实现；头部有显隐开关，宽度固定 220。设计未明确要求拖拽（评审 S2 只涉及 min-size 档位），**判定为符合设计**。

### M13. global 库递归扫描（实现方自述偏差⑤）

设计 3.2 说全局库「只扫一层目录」；实现为与 vault 共用递归扫描。无用户可见差异（全局库正常没有子目录），反而更宽容（用户手动建子目录也能被收养）。**判定为无害偏差，可接受**。

### M14. 重绑下拉不含已删除文档的原路径（实现方自述偏差①）

设计 4 节只说「菜单提供重新绑定与解除绑定」，未要求恢复原路径。**判定为符合设计**。

### M15. 伴读「加入导图」无面板时隐藏（实现方自述偏差⑥）

设计 6.5 原文「在布局存在 mindmap 面板时路由到该面板」严格解读成立。**判定为符合设计**。但注意：无 mindmap 面板且无 file 面板时，选区伴读菜单中「加入导图」彻底消失，用户可能困惑功能去哪了——UX 风险记录，不违反设计。

---

## 确认无误的重点项

1. **frontmatter roundtrip**：parse 保留 extras 原始行、serialize 在已知字段后回写；`rewriteMindmapFileSource`/`saveMindmapFileInPlace`/`writeMindmapById` 三条写路径均携带 platform+extras（2 节契约 ✅）。重复键处理：已知键取首次出现、重复行进 extras——合理。
2. **写管线分流（B1 评审项，数据安全最高优先）**：`saveActiveFile` 命中 mindmapSaveHandler 委托、类别拒写兜底在二进制同一分支、`isDirty` 恒 false（updateActiveContent 提前 return）、`updateActiveContent` 提前 return 同时阻断自动保存计时器调度。库外就地保存管线独立。✅ 无陈旧快照覆写路径。
3. **递归 watcher**：逐目录 `fs.watch` 按扫描目录清单同步（新增补挂/消失摘除）、`notifyExternalMindmapChange` 递归枚举整树、深度上限 8 防御链接环、500 上限按整树计数。✅ 符合评审 B2 修订后的设计。
4. **迁移 A 幂等清扫**：同 id 正文一致跳过+清理记录侧、正文冲突双保留重试、记录保留仅清 mindmaps（saveOrRemove 语义显式覆盖，直接 write）、local-mindmap-legacy 迁空删除、启动+notes:import 双触发点。✅ 全部符合 7.2。
5. **级联删除移除**：`purgeWorkbenchSource` 只删记录；删除确认弹窗导图警示移除（标注警示保留——workbenchTrashImpact 整体删除是安全的，标注统计走独立查询链）；`workbench:mindmap-impact` IPC 双侧移除。✅
6. **改名对账重连**：`rekeyMindmapSources` 保留，`rewriteMindmapFileSource` roundtrip。✅
7. **IPC 双侧同步**：preload 类型派生（env.d.ts/index.d.ts 从 API 类型派生，自动同步）；返回结构统一 `{success,data?,error?}`；vault 归属校验 `isAuthorizedWorkspaceRoot` 在 start/create/add 的 target 分支齐备。✅
8. **面板类型全链路**：FreePaneType/state/min-size/createPaneOfType/initPaneType/updateMindmapPane/EmptyPaneBody/render 分支/图标标签齐备；预设序列化按 paneId 存在性保留，旧预设兼容。✅ ownerId 引用计数登记/注销语义正确（adapter 模式复用）。
9. **右键菜单防回归**：webviewManager `hasMindmapForConversationUrl` 查全局库替代恒空的 conversation.mindmaps（评审 P2 同类问题的连带修复，必要且正确）。✅
10. **单任务锁**：`this.task` 串行语义未动，TERMINAL_PHASES 判断不变。✅ generationSession 进程内 mapId 键、不落 frontmatter。✅
11. **不做项**：未引入 kind 字段、未删 legacy 入口、无跨 vault 聚合、目录名固定、源码视图复用 MindmapMarkdownEditor（经 LocalMindmapPanel 内含的大纲视图，符合 5.3）。✅
12. **UI 文案**：库列表/生成条/重绑解绑均为短标签+图标，tooltip 精炼，无开发者视角说明文字。空态只有一个「新建导图」按钮无冗余文案。✅ 符合界面文案规范。

## 越界改动记录（过程问题，非功能缺陷）

本 diff 混入多组与导图无关的改动，SESSION_LOG 显示它们是实现期间用户三连反馈的修复（11:38/11:43/12:50/12:54 条目），属有意为之但混入同一未提交工作区：

- FreeFilePaneContent 侧栏自动收起+HMR 僵尸实例修复（~150 行）
- WorkbenchQuickOpenModal 居中 Modal → 锚定弹层重写
- WorkbenchFooterPopover 横向定位修复
- FreePaneHost 文件面板头部/拖拽/关闭按钮尺寸调整
- FreeTopPill 缩略图悬停高亮移除+统一发送栏显隐条件重构

提交时必须按功能模块拆分（用户偏好 scoped commits）。其中「标签栏空白拖拽」在 12:54 日志中自述「经 CDP 分析确认为正确语义、代码通道已通」——但 diff 里 FreePaneHost 的拖拽过滤逻辑确实被改了，验收时应实测确认无回归。

## 返修清单（按优先级）

1. 【B1】迁移 B 尾部 rm 改为非 recursive 或先验空——消灭数据销毁路径；同时修复 M5 的 `(old)` 名占用递增退避。
2. 【B2】loadContext 的 `!source` 分支改为默认返回空快照上下文，仅显式 includeSourceContext 时报错。
3. 【M1】resolveDocumentMaterial 补 relativePath + MindmapService 落库 source/platform 判断改为按 relativePath/workspaceRoot 推导。
4. 【M2】modify 的 sourcePane 按 URL host+当前会话匹配，不匹配则省略 source。
5. 【M3】WorkbenchMindmapFileEditor 订阅 notes:changed/fs-changed 实现非编辑态自动刷新（设计 5.4 验收项）。
6. 【建议】M6 自写抑制语义对齐；M7 显式空数组契约；M10 死契约清理。
7. 【决策项】M4 双状态机分叉：本轮接受为显性技术债 or 追加拆分任务，由用户定夺。
