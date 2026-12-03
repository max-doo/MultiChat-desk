/**
 * 脚注占用状态采集（编辑器侧入口）。
 *
 * 扫描逻辑不重复实现：nodes/footnoteNumbering.ts 的 collectFootnoteStateFromBnDocument
 * 是唯一实现（跳过代码块/pendingInsert、footnoteDef 取 props.footnoteId、
 * 未转换段落定义行回退、inlineCode/code 样式排除扫描）。本文件只做
 * 「编辑器实例 → BN document JSON」的一层适配，并把调用方需要的
 * 纯函数/常量集中 re-export。
 *
 * 不走门面 facade.getBlockInlines 遍历的原因：门面 IR 行内层不暴露 footnoteDef 块的
 * footnoteId（IR 块级 props 不在 getBlockInlines 孔径内），纯门面遍历无法采集定义编号，
 * 故直读 BN document JSON。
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
 * 直读、无防抖延迟：
 * BN document JSON 是编辑器内存态的同步快照，调用即得当前占用。
 */
export function collectFootnoteState(editor: BlockNoteEditor): FootnoteUsageSnapshot {
  return collectFootnoteStateFromBnDocument(editor.document)
}

/** 结构无关调用形态：直接传 BN document JSON（测试/工具栏场景） */
export function collectFootnoteStateFromDocument(document: unknown): FootnoteUsageSnapshot {
  return collectFootnoteStateFromBnDocument(document)
}
