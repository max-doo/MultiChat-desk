/**
 * markdown 工具栏（TipTap 内核迁移版）公共出口。
 * 装配：`<WorkbenchToolbar editor facade />` 替换原工具栏挂载点；外壳占位
 * WorkbenchModeToggle 由本栏右侧的模式切换承接（一行 JSX 替换，见移交报告）。
 */

export { default as WorkbenchToolbar } from './WorkbenchToolbar'
export {
  toggleStyledInline,
  isStyledInlineActive,
  findStyledInlineAt,
  insertFootnoteAtSelection,
  mapBlockTypeInfo,
  decideBlockConversion,
  type StyledInlineKind,
  type FootnoteInsertMode,
  type FootnoteInsertPayload,
  type ToolbarBlockType
} from './toolbarLogic'