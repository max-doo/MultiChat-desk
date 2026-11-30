# genoffice vendor 说明

上游：https://github.com/genspark-ai/genoffice
commit：2c17f6a8ece77e646853f80fa29e5d12a93d886b（2026-11-27）
许可：Apache-2.0（LICENSE / NOTICE 已随附于本目录）
vendor 时点：2026-11-28，用途见 docs/workbench/workbench-office-editing-impl-plan.md

## 目录对应关系

- `docx-engine/src` ← `packages/docx-engine/src`（完整复制）
- `docx-engine/tests` ← `packages/docx-engine/tests`（完整复制，回归兜底）
- `zip-gate/src` ← `packages/zip-gate/src`（完整复制）
- `pptx-engine/` ← `packages/pptx-engine/src` 的子集：chart-workbook.ts / crc32.ts / custgeom.ts / xml-utils.ts / dgm-hier.ts / types.ts（按 import 闭包 + 类型依赖裁剪）
- `agent-core/redact-range.ts` ← `packages/agent-core/src/redact-range.ts`（仅常量引用）
- `ipc-support/` ← 主进程 IPC 辅助模块（2026-11-30 新增）：
  - `print-args.ts` ← `apps/docs/src/main/print-args.ts`（含 printJobOptions 的 printScaleFactor 变体注释）
  - `print-job.ts` ← `packages/electron-utils/src/print-job.ts`（printer-options 的两个 charset 校验内联；lpoptions 查询属 CUPS 链路不移植）
  - `pdf-links.ts` ← `apps/docs/src/main/pdf-links.ts`（依赖 pdf-lib）
  - `atomic-write.ts` ← `packages/electron-utils/src/atomic-write.ts` 的 atomicWriteFile 子集（rescue-copy/writeJsonAtomic 等自动保存语义未移植）
  - `merge-output.ts` ← `apps/docs/src/main/merge-output.ts`
  - `merge-data-source.ts` ← `apps/docs/src/main/merge-data-source.ts`（裁剪：xlsx 解析链重，仅支持 CSV 数据源）
  - `csv-import.ts` ← `packages/xlsx-gateway/src/gateway/csv-import.ts` 的读取半边（decodeCsvBuffer/parseCsv 链；worksheet 写出半边未移植）
  - `save-image.ts` ← `packages/electron-utils/src/save-image.ts` 的 data-URL 解码与文件名建议（net.fetch 远程抓取未移植）
  - `copy-image-guard.ts` ← `apps/docs/src/main/copy-image-guard.ts`
  - `ooxml-encrypted.ts` ← `packages/electron-utils/src/ooxml-encryption.ts` 的检测半边（isEncryptedOoxml/isCfbFile；officecrypto-tool 解密链未移植）

## 裁剪与死代码说明

- zip-splice.ts / lazy-media.ts：上游为 1 GB 级文件的媒体 URL 管线设计（Node-only 流式拼接），本项目 10 MB 上限内属死代码，保留原样不删以便对照上游 diff。
- smartart.ts / smartart-layout.ts：不在 parse/save 的 import 闭包内（上游 index 未导出路径），保留原样。

## 修改纪律

vendor 内代码不做重命名/重构/顺手优化，一切改动以最小 diff 为原则，方便对照上游同步修复。必须修改时在本文件追加记录。

## 修改记录

- 2026-11-30 `zip-gate/src/index.ts`：`new Error(msg, { cause })` 改为先构造再挂 `cause` 属性——tsconfig.node 为 ES2020 lib，Error cause 选项属 ES2022；语义不变。

## 已知上游漂移（2026-11-28 记录）

vendored 测试套件在该 commit 上并非全绿：3132/3185 通过，52 失败分布于 15 个测试文件（revisions / comments / notes / merge-field / merge-if-field / char-unit-indents / formatting / indent-explicit-zero / insert-and-layout / sections / zip-local-names / vml-textbox / parse / bookmarks-crossref 等）。逐案分析根因单一：parse 输出在 runs/format 上新增 effective 字段（parse.ts foldEffectiveFormat / effectiveRunOf），而测试断言仍按旧形状做精确深比对。属上游源码/测试漂移，非 vendor 过程引入，与 parse/save 保真无关（P0 spike 三出口全部通过）。

处置：这些文件的失败在上游修复同步前不作为门禁；其余 274 个测试文件全绿，作为 vendor 回归基线。运行方式：npx vitest run --config vitest.config.vendor.ts（vitest@3，vite 5 兼容；注意 vitest 5.x 与项目 vite 5 不兼容）。
