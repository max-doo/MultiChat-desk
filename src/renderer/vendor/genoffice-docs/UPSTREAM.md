# genoffice-docs vendor 说明（渲染层编辑器）

上游：https://github.com/genspark-ai/genoffice
commit：2c17f6a8ece77e646853f80fa29e5d12a93d886b（2026-11-27）
许可：Apache-2.0
vendor 时点：2026-11-28（v1 深移植）；2026-11-30 扩展为全功能提取（全量移植阶段）

## 提取方式（可再生成）

本树由 `scripts/extract-genoffice-docs.py` 从上游参考副本按 import 闭包提取生成：

```
python scripts/extract-genoffice-docs.py [上游仓库根] [输出目录]
```

- 默认上游：`D:\Project\_genoffice-ref`（genoffice commit 2c17f6a 的完整克隆）
- 默认输出：本目录
- 入口集合：`App.tsx`（编排器依赖闭包种子，本体不复制）、editor/convert.ts、editor/extensions.ts、
  file-actions.ts、components/Ribbon.tsx、editor/paste-text.ts、editor/markdown-paste.ts、editor/image-drop.ts
- 全量移植边界：全 tab（引用/邮件/审阅）+ 导出/打印链 + 分页/导航/批注/修订面板全部保留；
  AI 功能删除（AiPanel/edit-queue/protocol 执行器/grammar/synonyms/control/mcp-bridge/zotero）；
  i18n 裁 zh/en

**禁止直接手工编辑本树**——一切适配必须固化为脚本 postprocess，重跑脚本会覆盖整树。

## 适配清单索引

脚本 postprocess 各项：i18n 裁剪、ipc.ts 类型补全、pkgs/ui 裁剪、hyphen 声明、window.desktop 宽松化、
zotero null 组件、React18 ref 断言、file-actions AI 应用器裁剪（aiDocContentNodes/applyAiDocContent/stripAiChanged）、
grammar/synonyms 模型调用适配等。
