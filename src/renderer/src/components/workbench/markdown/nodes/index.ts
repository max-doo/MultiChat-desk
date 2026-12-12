/**
 * markdown 自定义节点 spec 汇总（命名冻结）。
 *
 * 用法：
 * ```ts
 * BlockNoteSchema.create({
 *   blockSpecs: { ...defaultBlockSpecs, ...customBlockSpecs },
 *   inlineContentSpecs: { ...defaultInlineContentSpecs, ...customInlineContentSpecs },
 *   styleSpecs: defaultStyleSpecs
 * })
 * ```
 * inlineCode 的原子 spec 不在此集合，在 irBlockNote.ts 的扩展段装配。
 */

// —— 自定义块 spec（契约命名冻结） ——
export { footnoteDefBlockSpec, footnoteDefConfig, FootnoteDefRender } from './footnoteDefBlock'
export { htmlTableBlockSpec, htmlTableConfig, HtmlTableRender } from './htmlTableBlock'
export { hrBlockSpec, hrConfig, HrRender } from './hrBlock'
export { customImageBlockSpec, customImageConfig, CustomImageRender } from './customImageBlock'
export { fileEmbedBlockSpec, fileEmbedConfig, FileEmbedRender } from './fileEmbedBlock'
export { equationBlockSpec, equationBlockConfig, EquationBlockRender } from './equationBlock'
export { calloutBlockSpec, calloutConfig, CalloutRender, CALLOUT_TYPE_META, CALLOUT_TYPES } from './calloutBlock'
export {
  pendingInsertBlockSpec,
  pendingInsertConfig,
  pendingBarBlockSpec,
  pendingBarConfig,
  PendingBarRender,
  PENDING_INSERT_CONFIRM_EVENT,
  PENDING_INSERT_CANCEL_EVENT
} from './pendingBlocks'

// —— 自定义 inline spec（契约命名冻结） ——
export { footnoteRefInlineSpec, footnoteRefConfig, FootnoteRefRender } from './footnoteRefInline'
export { wikiLinkInlineSpec, wikiLinkConfig } from './wikiLinkInline'
export { refreshWikiLinkChips } from './wikiLinkRuntime'
export { citationInlineSpec, citationConfig, CitationRender, commentInlineSpec, commentConfig, CommentRender } from './verbatimInlines'
export { inlineEquationInlineSpec, inlineEquationConfig, InlineEquationRender } from './inlineEquationInline'
export { supInlineSpec, supConfig, SupRender, subInlineSpec, subConfig, SubRender } from './scriptInlines'
export { lineBreakInlineSpec, lineBreakConfig, LineBreakRender } from './lineBreakInline'

// —— 纯逻辑层 ——
export * from './footnoteNumbering'
export * from './wikiLinkResolution'
export * from './citationRegex'
export * from './imageSourceUtils'
export * from './fileEmbedUtils'
export { renderKatex } from './katexRender'

import { footnoteDefBlockSpec } from './footnoteDefBlock'
import { htmlTableBlockSpec } from './htmlTableBlock'
import { hrBlockSpec } from './hrBlock'
import { customImageBlockSpec } from './customImageBlock'
import { fileEmbedBlockSpec } from './fileEmbedBlock'
import { equationBlockSpec } from './equationBlock'
import { calloutBlockSpec } from './calloutBlock'
import { pendingBarBlockSpec, pendingInsertBlockSpec } from './pendingBlocks'
import { footnoteRefInlineSpec } from './footnoteRefInline'
import { wikiLinkInlineSpec } from './wikiLinkInline'
import { citationInlineSpec, commentInlineSpec } from './verbatimInlines'
import { inlineEquationInlineSpec } from './inlineEquationInline'
import { subInlineSpec, supInlineSpec } from './scriptInlines'
import { lineBreakInlineSpec } from './lineBreakInline'

/**
 * 全部自定义块 spec 集（键名 = 契约冻结 spec 键）。
 * createReactBlockSpec 返回工厂函数，此处一次性实例化为 spec 对象，
 * 与 BlockNoteSchema.create 的 blockSpecs 形态对齐。
 */
export function createCustomBlockSpecs() {
  return {
    footnoteDef: footnoteDefBlockSpec(),
    htmlTable: htmlTableBlockSpec(),
    hr: hrBlockSpec(),
    customImage: customImageBlockSpec(),
    fileEmbed: fileEmbedBlockSpec(),
    equationBlock: equationBlockSpec(),
    callout: calloutBlockSpec(),
    pendingInsert: pendingInsertBlockSpec(),
    pendingBar: pendingBarBlockSpec()
  }
}

/** 全部自定义 inline spec 集（createReactInlineContentSpec 直接返回 spec，无需工厂调用） */
export function createCustomInlineContentSpecs() {
  return {
    footnoteRef: footnoteRefInlineSpec,
    wikiLink: wikiLinkInlineSpec,
    citation: citationInlineSpec,
    comment: commentInlineSpec,
    inlineEquation: inlineEquationInlineSpec,
    sup: supInlineSpec,
    sub: subInlineSpec,
    lineBreak: lineBreakInlineSpec
  }
}
