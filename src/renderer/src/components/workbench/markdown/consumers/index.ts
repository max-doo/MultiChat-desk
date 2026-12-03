/**
 * markdown 内核消费方公共出口。
 * 均为「编辑器 + 门面」双参形态，
 * DOM 贴边收敛在 domResolver.ts 一处。
 */

export { default as MinimalToc, headingsToTocItems, type TocFoldAdapter, type TocFoldSnapshot } from './MinimalToc'
export { default as GitGutter } from './GitGutter'
export { default as MarginNotes } from './MarginNotes'
export { default as SelectionMenuBridge, clampMenuPosition } from './SelectionMenuBridge'
export { createBlockElementResolver, type BlockElementResolver } from './domResolver'
export {
  buildTopLevelLineSpans,
  computeBodyLineStarts,
  computeGutterBars,
  bodyLineAtOffset,
  findFirstSpanAtOrAfter,
  type TopLevelLineSpan,
  type GutterBar,
  type GutterDiffInput
} from './gitGutterMapping'
export {
  collectFootnoteState,
  collectFootnoteStateFromDocument,
  collectFootnoteStateFromMarkdown,
  collectFootnoteStateFromBnDocument,
  computeNextFootnoteId,
  isValidFootnoteId,
  FOOTNOTE_ID_VALID_RE,
  FOOTNOTE_DEF_LINE_RE,
  FOOTNOTE_DEF_PREFIX_RE,
  FOOTNOTE_REF_MATCH_RE,
  FOOTNOTE_REF_TOKEN_RE,
  type FootnoteUsageSnapshot
} from './footnoteState'
