# 思维导图解耦与独立面板 — Spec 复核报告（第三轮：dev 验收修复）

> Created: 2026-11-29 14:20 (+08:00)

复核人：独立验收 worker（mindmap_spec_audit），未参与实现与修复。
复核对象：dev 验收 4 项修复（BUG-PANE-RELOAD / BUG-FILE-1 / BUG-LIB-STALE-UI / OBS-TAB-DANGLE）的当前工作区代码。

## 总体结论：基本通过，1 项 major 建议返修（小范围）

四项修复方向全部正确，三处共用内核（MindmapEditor）未引入新回归。遗留 1 个 major：**文件标签页「载入文件」在 props 滞后场景采纳陈旧内容**——根因是采纳语义完全依赖 props 时效，而文件标签页恰好是 props 必然滞后的场景（编辑态下 activeFileContent 被刻意保持陈旧）。修复面很小（文件标签侧 onReload 重读磁盘即可闭环）。另有 2 个 minor 观察项。

---

## 1. BUG-PANE-RELOAD：「载入文件」显式采纳语义 —— ✅ 方向正确，⚠️ 文件标签页场景留 major 缺口

### ① 时序分析（点击时 props 是否最新）

`ConversationMindmapPanel.tsx`（约 336-345 行）：点击时直接 `current/baseline = props` + setInitial/setTitle + `onReload()`。逐场景推演：

- **props 已是最新（常规路径：prop 比对检测到 externalChange）**：采纳正确；onReload 重取数据后 props 内容相同，`map.markdown === current.current.markdown` 命中首分支不再触发冲突。✅
- **props 滞后（点击先于 notes 刷新落地）**：采纳的是旧内容；随后新 props 到达时 `map.updatedAt <= current.current.updatedAt`（外部写不推进版本戳）→ **冲突横幅复现**——用户需要点第二次「载入文件」才真正拿到外部版本。无数据丢失（drafts 早删、无编辑可丢），但 UX 是「点了没反应」型困惑。minor。
- **用户点完后立即新编辑**：`edit()` 置 drafts → prop 效应首行 `if (drafts.has(map.id)) return` 守卫 → 后到的 props **不会覆盖用户新编辑**；且此时内容分歧是真实的（用户编辑 vs 外部版本），冲突横幅复现并给出「覆盖/载入」裁决出口——语义正确。✅ 无「反过来覆盖用户新编辑」的路径。

### ② 文件标签侧 reloadKey 重挂载路径 —— 重复但兼容；暴露出 major 缺口

`WorkbenchMindmapFileEditor` 的 `onReload` 是 `setReloadKey`（整体重挂载）。点击序列：采纳 → 重挂载 → 新实例以 props 初始化——由于重挂载摧毁了 step 1 的采纳结果，**最终生效的永远只是 props 内容**。这本身只是冗余不是冲突（结果相同），但它暴露了真正的缺口：

**【major】文件标签页冲突的主要触发路径是保存失败（draft.conflict='file-changed'），而非 prop 比对。** 原因：外部变更到达时若画布处于编辑态，M3 的 notes effect 按设计**不重载 activeFileContent**（保护用户编辑），props 因此保持陈旧；用户保存时正文比对失败弹横幅，此时点击「载入文件」采纳的是**打开时的陈旧 props**——用户编辑被丢弃了，却没有换来外部文件的内容。整个会话期间 props 可能永不更新（编辑态保护伞），形成「点载入 → 内容没变 → 再保存 → 再冲突」的困惑循环。虽无数据丢失（磁盘文件始终安全，冲突出口兜底），但「载入文件」的承诺在该场景不成立。

自愈链分析：reconcile（fs-changed → 整树重扫 → mtime 变化 → mindmap 在 reloadable 白名单内）会更新 activeFileContent，因此主路径上 props 最终会变新；但依赖「文件树节点 mtime 及时更新 + 用户恰好在非编辑态窗口期」，且 vault 外/全局库文件没有这条链。**建议修复**：`WorkbenchMindmapFileEditor` 的 `onReload` 改为先 `workbench.readFile` 重读磁盘、写入 activeFileContent 后再 setReloadKey——一步闭环，不依赖任何 watcher/时序，同时消除 M3 采纳路径对 props 时效的全部依赖。

### ③ 跨面板场景「另一面板保存后本侧点载入」—— ✅ 正确

A 面板保存 → notes:changed → B 面板（free/legacy）库刷新 → props 更新 → B 版本戳落后 → 横幅。此时 B 点「载入」采纳正确内容（props 已是最新）；若 B 在刷新落地前点击则落入 ① 的 minor 二次点击场景，自愈。✅

---

## 2. BUG-FILE-1：pane 作用域 store 接入 —— ✅ 正确

- `useWorkbenchPaneStoreApi()` 是仓库既定模式：`workbenchPaneContext.tsx` 明确「无 Context 时回退 legacy 实例」（`ctx ?? getLegacyWorkbenchStoreApi()`），与 FreeFilePaneContent 的用法一致，且该模式正是此前 session log 记录的「僵尸实例」修复所确立的规范。
- legacy 三栏模式：组件在无 Provider 的 legacy 树下渲染时回退同一个 legacy store——`setLegacyWorkbenchStoreApi` 由 workbenchStore 创建时注入，两种模式都不破。✅
- handler 注册/注销（114-120 行）：`wbStoreApi.getState()` 读写同一 pane 实例；注销时用身份比较（`=== handler`）防误清其他组件注册的 handler；effect 依赖 `[isActive, wbStoreApi]` 完整。✅
- M3 重载的 `wbStoreApi.setState` 同样走 pane 实例（143 行），多文件面板并存时不再错投第一个面板。✅

---

## 3. BUG-LIB-STALE-UI：onFsChanged 订阅 —— ✅ 正确，1 个 minor 观察

- vaultRoot 规范化比对（`\`→`/`、去尾斜杠、小写）过滤正确；500ms 去抖合并连续文件树操作；unmount 清理链完整（`off(); offFs(); clearTimeout(fsTimer); refreshSequence.current++`）。✅
- 与 notes:changed 的双触发：文档删除/改名不产生导图事件（这正是本修复的目的），导图自写已被 markWorkspaceSelfWrite 抑制——**唯一重叠场景是外部软件修改 vault 内导图文件**（mindmap watcher 与整树 watcher 都触发），两次 refresh 由 `refreshSequence` 序列守卫幂等收敛，每小时级频率下可忽略。判定无实质问题。
- minor 观察：去抖计时器在等待期间若组件卸载，`clearTimeout` 在 cleanup 中覆盖——已核实正确，无泄漏。✅

---

## 4. OBS-TAB-DANGLE：级联改名标签重映射四级链 —— ✅ 正确

- **主链**：`rekeyMindmapSources` 返回 renames（逐图按新来源算文件名、不改绑不一致的文件）→ `rekeyWorkbenchSource` 透传 → IPC `data.mindmapRenames` → 渲染层 cascadeRemap 覆盖 openTabs（`dedupeTabsByPath` 去重）/mruTabOrder/closedTabHistory/activeFilePath/activeTabPath/persistWorkspaceTabs——与文档自身改名 remap 的状态字段清单**完全一致，无遗漏**。✅
- **①move-external-paths 冷路径**：剪切粘贴外部文件循环调 `rekeyWorkbenchSource` 但不收集/回传 mindmapRenames（ipcHandlers 2881 行）——打开的导图标签不重映射，留下悬空标签。评估：**可接受的冷路径残留**——剪切粘贴是低频操作、悬空标签在下次激活时按「文件不存在」被清理链处理，且导图内容零风险（文件本身安全、库列表正确）。建议记录为已知限制，不必本轮修。
- **②IPC 契约**：preload 签名含 `data?: { mindmapRenames }`；`index.d.ts`/`env.d.ts` 均从 preload 导出的 API 类型**派生**（不维护重复接口），自动同步。✅
- **③remap 一致性细节**：级联分支单独 persistWorkspaceTabs；`activeFilePath` 经级联变化时未重读文件元数据——对 mindmap 类别无影响（内容经画布管线自适应，无 activeFileUrl 消费）。minor cosmetic，不返修。
- 拖拽 moveNode 经 `renameNode` 转发（3199 行）——拖目录移动同样获得级联重映射，无遗漏路径。✅

---

## 5. 共用内核回归排查 —— 未发现新问题

MindmapEditor 三处消费方逐一核对：

- **legacy 面板 / free 面板**：`onReload` 都重取数据（`reload()`），采纳语义与数据流自洽；
- **文件标签页**：缺陷已在第 1 节定位（props 时效依赖），非本次修复引入而是采纳语义与 M3 编辑态保护的叠加盲区；
- `drafts`/`saveQueues` 模块级共享 Map 的跨实例语义未变；`externalChange` 状态机在三个场景的行为一致。

其他：preload 死契约无新增；`mindmaps:blank-source` 移除后无残留调用；本轮 diff 未触碰 watcher/迁移/归属逻辑，前两轮结论不受影响。

---

## 返修清单

1. **【major，建议本轮修】** `WorkbenchMindmapFileEditor` 的 `onReload` 改为「先 `workbench.readFile` 重读磁盘 → 写 activeFileContent → setReloadKey」一步闭环。改动面：该文件内约 10 行。修复后「载入文件」在所有时序下都兑现承诺，同时消除对 props 时效的依赖。
2. **【minor，可记录不修】** props 滞后时「载入文件」需点两次的 UX（free/legacy 面板场景，刷新是异步的固有属性，二次点击语义自洽）。
3. **【已知限制，记录】** move-external-paths 剪切粘贴的导图标签不重映射（冷路径，悬空标签由既有清理链兜底）。
