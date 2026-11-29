/**
 * 脚注占用状态采集（编辑器侧入口）——对应 Lexical 版 collectFootnoteStateFromLexical。
 *
 * 整合结论（避免重复实现）：
 *   w5 波次已将 collectFootnoteStateFromLexical 的语义逐条移植为
 *   nodes/footnoteNumbering.ts 的 collectFootnoteStateFromBnDocument
 *   （跳过代码块/pendingInsert、footnoteDef 取 props.footnoteId、
 *   未转换段落定义行回退、inlineCode/code 样式排除扫描），本文件不复制扫描逻辑，
 *   只做「编辑器实例 → BN document JSON」的一层适配，并把调用方需要的
 *   纯函数/常量集中 re-export（替代原 workbenchFootnotes.ts 的消费面）。
 *
 * 对接面说明（报告主控）：
 *   任务原计划走 facade.getBlockInlines 遍历，实证不可行——门面 IR 行内层
 *   不暴露 footnoteDef 块的 footnoteId（IR 块级 props 不在 getBlockInlines 孔径内），
 *   纯门面遍历无法采集定义编号。若主控希望消费方完全脱内核，需要 w6 在门面
 *   增补块级 props 通道（或专用 collectFootnoteState 门面方法）；当前 BN document
 *   JSON 直读与本仓 w5 移植件同源，属既定口径。
 */
import type { BlockNoteEditor } from '@blocknote/core'
import {
  collectFootnoteStateFromBnDocument,
  type FootnoteUsageSnapshot
} from '../nodes/footnoteNumbering'

export {
  FOOTNOTE_ID_VALID_RE,
  FOOTNOTE_DEF_LINE_RE,
  FOOTNOTE_DEF_PREFIX_RE,
  FOOTNOTE_REF_MATCH_RE,
  FOOTNOTE_REF_TOKEN_RE,
  isValidFootnoteId,
  computeNextFootnoteId,
  collectFootnoteStateFromMarkdown,
  collectFootnoteStateFromBnDocument,
  type FootnoteUsageSnapshot
} from '../nodes/footnoteNumbering'

/**
 * 从当前编辑器文档采集脚注占用状态。
 * 对应 Lexical 版「read/update 内直读、无防抖延迟」语义：
 * BN document JSON 是编辑器内存态的同步快照，调用即得当前占用。
 */
export function collectFootnoteState(editor: BlockNoteEditor): FootnoteUsageSnapshot {
  return collectFootnoteStateFromBnDocument(editor.document)
}

/** 结构无关调用形态：直接传 BN document JSON（测试/工具栏场景） */
export function collectFootnoteStateFromDocument(document: unknown): FootnoteUsageSnapshot {
  return collectFootnoteStateFromBnDocument(document)
}