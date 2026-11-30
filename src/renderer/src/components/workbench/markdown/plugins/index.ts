/**
 * UX 交互插件族（w7_ux 交付）——统一出口。
 *
 * 组成（对照 Lexical 原版插件）：
 * - MarkdownLinkInteractions：链接悬停/点击/编辑弹层（LinkHover/LinkClick/LinkEditor/UrlInputPopover）
 * - MarkdownImageInteractions：图片灯箱/右键菜单/悬停工具条/空格拦截（Image/ImageLightbox 族交互侧）
 * - MarkdownEquationInteractions：公式双击编辑弹层（WorkbenchEquationEditor 交互语义）
 * - MarkdownFootnoteInteractions：脚注悬停浮层/点击定位/missing 投影（FootnotePlugin 交互侧）
 * - MarkdownWikiLinkInteractions：`[[`/`@` typeahead + 文件树拖拽 + 芯片点击打开（WikiLinkPlugin）
 * - MarkdownSlashMenu：slash 菜单（新增交互，中文化 + 公式弹层插入）
 * - createMarkdownPasteHandler / analyzeDrop / saveAndInsertImages：粘贴链与图片落盘接线
 * - markdownCodeHighlightExtension：代码块 Prism 高亮 + 行号槽
 * - registerMarkdownFindProvider / revealRangeInMarkdownEditor：查找替换 provider
 * - MarkdownUxPluginSet：以上 React 插件的组合件（装配层 children 单点挂载）
 */
export { MarkdownLinkInteractions, MarkdownUrlInputPopover, openMarkdownLinkEditor, MC_LINK_EDIT_EVENT } from './linkInteractions'
export {
  applyMcLinkToSelection,
  findMcLinkAt,
  isBareLinkDisplayText,
  normalizeLinkUrl,
  unwrapMcLinkAt,
  updateMcLinkAt
} from './linkEditLogic'
export { MarkdownImageInteractions } from './imageInteractions'
export { MarkdownEquationInteractions, MarkdownEquationEditor } from './equationInteractions'
export { MarkdownFootnoteInteractions } from './footnoteInteractions'
export { footnoteStatusExtension, buildFootnoteStatusDecorations } from './footnoteInteractions'
export { MarkdownWikiLinkInteractions, insertWikiLinkAtCursor } from './wikiLinkTypeahead'
export {
  MarkdownSlashMenu,
  MarkdownSideMenuController,
  MarkdownSideMenuAiWiringProvider,
  headingPathForBlock,
  SlashMenuBody,
  buildSlashMenuItems,
  type MarkdownSideMenuAiWiring,
  type SlashItem
} from './slashMenu'
export { MarkdownUxPluginSet, MarkdownFindProviderMount } from './pluginSet'
export {
  analyzeDrop,
  createMarkdownPasteHandler,
  pasteContextAtSelection,
  saveAndInsertImages,
  WORKSPACE_FILES_MIME,
  type PasteHostContext
} from './pasteWiring'
export {
  registerCollapsedRevealHook,
  registerMarkdownFindProvider,
  revealRangeInMarkdownEditor
} from './findProvider'
export {
  buildCodeDecorations,
  flattenPrismTokens,
  markdownCodeHighlightExtension,
  normalizePrismLanguage,
  PRISM_HIGHLIGHT_CHAR_LIMIT,
  scanCodeBlocks,
  tokenizeCode
} from './codeHighlight'
export { ensureMarkdownUxStyles } from './uxStyles'
export {
  markdownInputRulesExtension,
  caretRuleContext,
  executeInputRuleAction,
  inlineFragmentFromBnJson,
  MC_INPUT_RULE_META,
  mcInputRulesPluginKey,
  type CaretRuleContext
} from './inputRules'
export { MarkdownInsertReplyBridge, createInsertReplyController, registerMarkdownSyncBridge, getActiveMarkdownSyncBridge, type MarkdownSyncBridge } from './insertReply'
export {
  INSERT_REPLY_EVENT,
  FRONTMATTER_CHANGED_EVENT,
  buildPendingInsertJson,
  filterPendingInsertBlocks,
  collectPendingInsertIds,
  adoptableChildren,
  decidePendingFrontmatter,
  computeFrontmatterAlignment,
  type InsertReplyEventDetail,
  type FrontmatterChangedEventDetail,
  type InsertAnchor
} from './insertReplyLogic'
export { MarkdownTableInteractions, MarkdownTableActionMenu, MarkdownTableCellResizer } from './tableActions'
export {
  applyTableAction,
  resizeTableColumn,
  setTableColumnWidthAt,
  readColumnWidthsAt,
  MIN_COLUMN_WIDTH,
  type TableAction
} from './tableLogic'
export { MarkdownFloatingToolbar, type MarkdownFloatingToolbarProps } from './floatingToolbar'
export {
  MarkdownHeadingFoldInteractions,
  createHeadingFoldAdapter,
  markdownHeadingFoldAdapter,
  type HeadingFoldAdapter,
  type HeadingFoldAdapterInternal,
  type MarkdownHeadingFoldProps
} from './headingFold'
export {
  buildHeadingFoldDecorations,
  dispatchHeadingFoldProjection,
  markdownHeadingFoldExtension,
  mcHeadingFoldPluginKey,
  type HeadingFoldPluginState,
  type HeadingFoldProjection
} from './headingFoldPmPlugin'
export {
  MC_ANNOTATION_INTENT_EVENT,
  requestAnnotationFromSelection,
  shouldShowFloatingToolbar,
  computeFloatingToolbarPosition
} from './floatingToolbarLogic'
