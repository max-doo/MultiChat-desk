/**
 * markdown 内核运行时门面 —— 公共出口。
 *
 * 消费方（批注/大纲/查找替换/git gutter/工具栏/划词菜单/AI 插入/frontmatter/源码模式）
 * 只允许从这里 import；装配层在编辑器创建后调用 createMarkdownEditorFacade 挂载：
 *
 * ```ts
 * const facade = createMarkdownEditorFacade(editor, {
 *   getMarkdownSource: () => useWorkbenchStore.getState().activeFileContent
 * })
 * ```
 */

export { createMarkdownEditorFacade, type MarkdownEditorFacade, type MarkdownEditorFacadeOptions } from './editorFacade'
export { buildMarkdownOffsetMap, flexibleIndexOf, type OffsetMapBlockInput } from './markdownOffsetMap'
export type {
  BlockCursor,
  BlockTypeConversion,
  FacadeBlockInfo,
  FacadeBlockTypeInfo,
  FacadeHeadingItem,
  FacadeInsertableBlock,
  FacadeLinkState,
  FacadeListType,
  FacadeSelection,
  InlineFormatMark,
  InlineFormatState,
  MarkdownBlockKind,
  MarkdownOffsetMap,
  PositionHandle,
  PositionMapping,
  TextRange,
  UnsubscribeFn,
  VisibleTextMap
} from './facadeTypes'
