# 思维导图解耦与独立面板 — Spec 复核报告（第二轮）

> Created: 2026-11-29 13:46 (+08:00)

复核人：独立验收 worker（mindmap_spec_audit），未参与实现与返修。
复核对象：返修批次 + 「落盘归属规则」批次后的当前工作区代码，对照第一轮报告 `mindmap-spec-audit-report.md` 返修清单与设计文档 3.3 节归属矩阵。

## 总体结论：通过（spec 符合性层面）

两个 blocker 均正确修复且无数据销毁残留路径；4 个 major 中 M1/M3 完全修复，M2 修复方向正确但留有一处良性瑕疵（不安全的降级不会引入错误数据），M4 维持显性技术债待用户决策。归属规则矩阵四个核查点全部符合。**spec 审查层面可以进入运行时验收**；遗留 3 个 minor 瑕疵与 2 个过程清理项，均不阻断。

---

## 范围一：返修项逐项核验

### B1 迁移 B 数据销毁路径 —— ✅ 已修复

- `src/main/noteManager.ts` `migrateLegacyMindmapDir`（约 401-477 行）
- 尾部改 `rmdir(legacyDir)` 非递归删除，非空目录抛错被 catch 保留——非导图文件与搬移失败文件均不再被销毁，注释与行为一致。
- 冲突退避改为 `fallbackName` 递增循环（` (old)`、` (old 2)`…上限 100），`COPYFILE_EXCL` 防止复制覆盖既有文件；退避失败 `continue` 保留源文件在旧目录（不丢数据，下次进程内重试）。
- 冲突安置逻辑复核：`sourceIsNewer` 时先把旧 target 退到 `(old N)` 再把新 from 占目标名；target 较新时把 from 退到 `(old N)` 后 `continue`——两份都保留、mtime 较新者占目标名，符合设计 7.3。
- 上限语义：100 个退避名全占满时 `fallbackName` 返回 null → `continue` 保留源文件在旧目录——无数据销毁路径，属极端边缘的合理放弃。

### B2 无来源导图冷启动修改 —— ✅ 已修复

- `src/main/ipcHandlers.ts` modify loadContext（约 990-1050 行）
- `!source` 分支：默认返回 `{ snapshot: '', origin: 'snapshot' }` 降级为仅基于导图内容调整；显式 `includeSourceContext` 时报错「该导图没有来源上下文，请仅基于导图内容调整」——文案明示用户可取消勾选后重试，语义通。
- vault 文档来源失效预检：`stat` 探测文件存在性，已删除/移动时同样按「显式勾选报错、默认降级」分流；文本直读的 readFile 异常也走同一分流。授权校验（`isAuthorizedWorkspaceRoot`）在 stat 之前，无越权探测。
- 降级路径验证：`snapshot: ''` 时 `run()` 的 `uploadContext.snapshot` 为空，edit prompt 仅由 candidateMarkdown+instructions 构成，确实「仅基于导图内容」。✅

### M1 文档材料 source 绑定 —— ✅ 已修复

- `FreeMindmapPaneContent.tsx` `resolveDocumentMaterial`（115-132 行）：二进制分支与文本分支均带 `workspaceRoot`+`relativePath`。
- `MindmapService.ts`（约 631-640 行）：落库判定改 `material?.workspaceRoot && material.relativePath`，`source` 记相对路径、`platform` 在文档来源时不写（`documentPath ? undefined : task.platform`）——pdf/word/ppt/html 与 md 同规则，符合设计 2 节与 3.3 矩阵。

### M2 modify 来源面板错配 —— ✅ 已修复（一处良性瑕疵，见 R1）

- `src/renderer/src/components/MindmapWorkspace.tsx`（约 310-345 行）
- 修复链完整：hibernated 排除 → 模型 URL host 与 source host 匹配 → 面板当前会话 `noteConversationKey` 与 source 键比对 → 无匹配省略 `source` 并 `showHint`（4 秒瞬态提示「未找到来源会话面板，本次调整使用已存快照」）降级。
- 不会再把无关会话注入调整上下文，核心缺陷消除。

### M3 文件标签页外部变更刷新 —— ✅ 已修复

- `workbenchStore.ts`（1204-1208 行）：`mindmap` 入 `reloadable` 白名单。
- `WorkbenchMindmapFileEditor.tsx`：订阅 `onNotesChanged`，重载前四重判断——自写回声（disk===lastSynced）跳过、画布已与磁盘一致跳过、**编辑态（canvas≠synced）跳过重载**——仅非编辑态外部变更才 `setState({ activeFileContent })` + `setReloadKey` 重建画布。
- `lastSyncedRef` 在两条保存路径（库内 mindmapsUpdate/就地 mindmapSave）回执时同步更新，回声抑制闭环。
- 竞态复核（防抖编辑进行中外部变更到达）：`canvas.markdown !== synced.markdown` → 不重载 → 用户编辑不被覆盖；随后保存时 `expectedMarkdown` 正文比对命中冲突出口——与设计 5.4「编辑态维持冲突出口」一致。✅
- 与 M6 配合：`reconcile` 重载只发生在非 dirty（mindmap 恒非 dirty）且内容与 lastSynced 不同的真实外部变更；M3 的 notes:changed 订阅效果对 vault 内文件与 `reconcile` 功能重叠但同向幂等，无冲突。

### M5 `(old)` 退避递增 —— ✅ 已修复（并入 B1 核验）

### M6 写盘自写抑制 —— ✅ 已修复

- `src/main/services/mindmapFileService.ts`（212、313 行）：`writeMindmapFile` 与 `saveMindmapFileInPlace` 写后调用 `markWorkspaceSelfWrite(root)`——导图防抖保存不再触发 vault 文件树外部变更广播与重扫。
- 注意（良性）：这也让 vault 内 mindmap 的自写不走 `reconcile` 重载——正确行为，自己的保存不需要重载画布；外部变更仍正常广播。

### M7 未绑定全 vault 扫描 —— ✅ 已修复

- `MindmapWorkspace.tsx`（113 行）：`mindmapLibraryList(vaultRoot ? [vaultRoot] : [])` 显式空数组；主进程 `Array.isArray` 判断下 `[]` 不再回退为全部已授权 vault。

### M8 vault 切换激活竞态 —— ✅ 已修复

- `FreeMindmapPaneContent.tsx`（47-57 行）：`vaultReady` 就绪门槛——owner 激活 resolve 前 vaultRoot 传 null，扫描首跑不再未授权闪空；激活失败（返回 null）时 vaultReady 永 null，面板退化为全局库视图，行为可预期。注销逻辑正确（alive 置 false 防竞态回写）。

### M9 vault 文档清单不刷新 —— ✅ 已修复

- `FreeMindmapPaneContent.tsx`（约 84-100 行）：`vaultDocuments` 订阅 fs-changed 去抖重读。

### M10 `mindmaps:add` 死契约 —— ✅ 已修复

- 全仓 grep 零残留（ipcHandlers/preload/renderer 均已移除）。

### M11 / M12-M15 —— 状态维持

- M11（Standalone 回退任意全局图）：未修，维持 minor，不影响 free 主线。
- M12-M15 第一轮已判定符合设计，无变化。

### M4 双状态机分叉 —— ⚠️ 维持显性技术债（决策项，不在返修范围）

两批次未触碰；第一轮建议的「用户决策是否追加拆分任务」仍待回应。

---

## 范围二：落盘归属规则批次核验

### 1. 选区自动建图跟随 vaultRoot —— ✅ 符合矩阵

- `MindmapWorkspace.tsx`（191 行）：`mindmapLibraryCreate(vaultRoot ? { vaultRoot } : 'global', …)`，`source` 仍记 `origin.pending.url`——「选区图弱归属跟随绑定、source 记 URL」完全符合矩阵第 3 行。

### 2. ConversationMindmapPanel 选区流整链 —— ✅ 符合矩阵

- `receive()`（约 750-790 行）：无活动导图时目标清单改查 `mindmapLibraryList` 按 `source===pending.url` 过滤全局库；文档上下文沿用 refresh 组装的 vault 过滤清单（conversationRef.mindmaps）。
- `addSelection()`（约 800-818 行）：无目标时直接建带选区节点的新图（`# 标题\n- 选区`），会话上下文落全局（source 记 URL）、workbench 文档上下文落 `{ vaultRoot }`（source 记相对路径）——矩阵第 3 行两种上下文均正确。
- `mindmaps:blank-source` 全仓零残留（ipcHandlers/preload/renderer grep 均无命中）。✅

### 3. 懒自动跟随 —— ✅ 符合设计，一处语义确认

- 置位：`FreePaneHost` 两处手动切换（含显式选「仅全局库」`value=''`）均置 `vaultManualOverride: true`——**用户问「手动选仅全局库也置位吗？」答：是**，这是正确语义（用户明确表达过意图后不应再被自动跟随覆盖）。
- 清除逻辑：无清除路径——一旦置位永久有效直到用户再次手动选择。语义自洽（override 的本义就是「用户已做决定」）。
- 自动跟随只发生一次：`vaultPath` 非空后 effect 提前 return，布局内 file 面板 vault 后续变化不再跟随。✅
- owner 引用计数：自动跟随经 `onPaneStatePatch` 写 vaultPath → 主 owner effect 依赖 vaultPath 重新登记，计数链无缺口。✅
- 注意：`createPaneOfType`/`initPaneType` 的初始 `findPreferredVaultPath` 不置 override（正确——初始继承不是用户意图）。

### 4. captureMindmapSource 原位恢复 —— ✅ 逐字一致

- 与 `git show HEAD:src/main/ipcHandlers.ts` 原版逐行比对：校验链（hostWebContents/expectedSourceKey/busy 态/采集时切换/快照一致性）完全相同，无细微损坏。

### 5. 两批次新增偏差检查 —— 未发现新违规

- 归属矩阵四个生成方式逐路径核对：AI 对话生成（free 面板）target 恒 `'global'`（含绑定 vault 时）✅；文档生成 target `{vaultRoot}` + source/platform 正确 ✅；新建空白 `createBlank` 跟随 vaultRoot ✅；快捷窗口/知识库模式经 addMindmap 按会话记录归属 ✅。
- 未发现违反设计其他章节的新改动。

---

## 遗留瑕疵（不阻断验收，建议记录）

### R1（minor）M2 键比对在无稳定 ID 会话上退化为恒定不匹配

`conversationKeySafe(activeEntry.source, '')` 用空标题算 source 键，与 `conversationKeySafe(identity.url, identity.title)` 的真实标题键比对：URL 含稳定会话 id（`/c/xxx` 等路径形态）时键只由 URL 推导、标题不参与，比对正确；但**无稳定 id 的会话**（键由标题或 search 串推导）两边键必然不等 → 恒定走快照降级。方向安全（不会注入错误上下文），仅损失 live 上下文精度，且该类 URL 形态在主流平台罕见。建议后续改为「仅在两边键都能不含标题推导时比对，否则按 host 匹配+面板当前 URL 与 source 完全一致兜底」。

### R2（过程）`fix_minors.py` 过程脚本残留在仓库根

实现 worker 的临时补丁脚本未清理，提交前需删除。`.tmp-acceptance-vault/` 同理（若为验收临时目录）。

### R3（minor）`useWorkbenchStore.setState({ activeFileContent })` 绕过 action

M3 重载路径直写 store state 不经 action——可工作但绕过 `buildActiveFilePayload` 的尺寸/mime 等字段同步；对 mindmap 类别这些字段无消费方，实际无害。

---

## 结论与下一步

**spec 符合性复核通过**。B1/B2 两个 blocker 修复质量高且未引入新的数据安全问题；归属矩阵批次四个核查点全部符合设计。建议进入运行时验收（dev 实例 CDP 实证），重点验证项：

1. 迁移 B 实测：构造含冲突/非导图文件的 `.multichat/mindmaps`，验证搬移后旧目录保留残留、无文件丢失；
2. 独立导图（无来源）modify 实测端到端可走通；
3. 文件标签页 mindmap：外部编辑文件 → 非编辑态自动刷新；编辑态 → 保存冲突出口；
4. 懒自动跟随与手动 override 的交互序列实测。

M4（双状态机拆分）与 R1-R3 留待用户决策排期。
