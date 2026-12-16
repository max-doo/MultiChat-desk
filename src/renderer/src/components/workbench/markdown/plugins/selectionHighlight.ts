/**
 * 选区高亮投影（PM decoration 通道）：行内 chip + 整块高亮块。
 *
 * 背景：拖拽选中一段跨块正文时，浏览器只给「可选文字」画选区底色，三类节点吃不到：
 * - 行内 chip（wikiLink / inlineEquation）是 contenteditable=false 的 inline atom，
 *   workbench 根容器带 select-none，它们不享受「可编辑正文被强制可选」的豁免；
 * - 分隔线（hr）与公式块（equationBlock）没有可选字形（公式块可见部分被
 *   user-select:none 接管，原文在 0x0 的隐藏 contentDOM 里）；
 * - 代码块（codeBlock）有文字，但跨块/整块选中时按块级语义整块高亮更清晰；
 * - 图片块（customImage）是 content:none 原子块，没有可绘制选区；
 * - 高亮块（callout）与表格（table）虽有文字，但跨块/整块选中时按块级语义整块高亮更清晰，
 *   块内文字不再各画碎块底色。
 * 注意：仅在跨块或整块选区命中块时才整块染色；当选区完全停留在可编辑内容块内部
 * （如表格单元格内划选文字、代码块/高亮块内选词）或表格内部单元格选择（CellSelection）时，
 * 交由浏览器原生文字选区与 prosemirror-tables（.selectedCell）处理，不触发整块染色。
 * 结果是这些位置在整段选区里留下空洞或碎块，与正文观感割裂。
 *
 * 期望形态：命中即整块底色高亮（chip 含图标与内边距、公式块整卡、分隔线成色带、
 * 代码块整卡含 header）。CSS 无法感知「节点是否落在选区内」，故由本插件用
 * Decoration.node 打 class，视觉交给 CSS（bnTheme.css 的
 * .mc-inline-chip-selected / .mc-block-selection-tint）。
 *
 * 落点：Decoration.node 的 class 由 PM 以 classList 增删（prosemirror-view
 * patchAttributes 实证，不覆盖节点视图自带 class）：行内 chip 落在节点视图外层，
 * 块级落在 .bn-block-outer（headingFold 同款落点），CSS 按后代选择器投射到内层视觉元素。
 */
import { Extension } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

/** 参与整块底色高亮的行内 chip 节点名 */
const CHIP_NODE_TYPES: ReadonlySet<string> = new Set(['wikiLink', 'inlineEquation'])

/** 选区命中时整块底色高亮、块内不画文字级选区的块类型 */
const BLOCK_TINT_TYPES: ReadonlySet<string> = new Set([
  'hr',
  'equationBlock',
  'codeBlock',
  'customImage',
  'callout',
  'table'
])

/** 支持块内可见文字/单元格选择的块类型：选区完全留在块内时不触发整块染色 */
const INLINE_SELECTABLE_BLOCK_TINT_TYPES: ReadonlySet<string> = new Set([
  'codeBlock',
  'callout',
  'table'
])

/** 行内 chip 选中态 class（CSS 消费点在 bnTheme.css） */
export const INLINE_CHIP_SELECTED_CLASS = 'mc-inline-chip-selected'

/** 整块选区命中 class */
export const BLOCK_SELECTION_TINT_CLASS = 'mc-block-selection-tint'

function isTableCellSelection(selection: unknown): boolean {
  if (selection instanceof CellSelection) return true
  return (
    typeof selection === 'object' &&
    selection !== null &&
    '$anchorCell' in selection &&
    '$headCell' in selection
  )
}

/**
 * 构建选区高亮 decoration。
 * 只扫选区覆盖范围（不扫全文）：命中行内 chip 按原子节点收整，
 * 命中 blockContainer 且其内容属于整块高亮类型时按跨块/整块条件决定是否整块高亮。
 */
export function buildSelectionHighlightDecorations(
  doc: PmNode,
  from: number,
  to: number
): Decoration[] {
  if (to <= from) return []
  const decorations: Decoration[] = []
  let skipUntil = -1
  doc.nodesBetween(from, to, (node, pos) => {
    if (pos < skipUntil) return false
    if (node.isInline) {
      if (!CHIP_NODE_TYPES.has(node.type.name)) return true
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: INLINE_CHIP_SELECTED_CLASS }))
      return false
    }
    if (node.type.name !== 'blockContainer') return true
    const contentNode = node.firstChild
    if (!contentNode || !BLOCK_TINT_TYPES.has(contentNode.type.name)) return true
    const contentStart = pos + 1
    const contentEnd = contentStart + contentNode.nodeSize
    // 选区未触及内容节点（例如仅落在嵌套子 blockGroup 内）：不染色并继续向下遍历
    if (to <= contentStart || from >= contentEnd) return true
    // 选区完全落在可编辑内容块内部（单格文字选区、代码块/高亮块内选词）：
    // 不整块染色，继续向下以保留块内行内 chip（wikiLink / inlineEquation）的整块高亮
    if (
      INLINE_SELECTABLE_BLOCK_TINT_TYPES.has(contentNode.type.name) &&
      from > contentStart &&
      to < contentEnd
    ) {
      return true
    }
    decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: BLOCK_SELECTION_TINT_CLASS }))
    skipUntil = contentEnd
    return node.childCount > 1 && to > contentEnd
  })
  return decorations
}

/**
 * tiptap 扩展：decoration 完全由当前选区推导（无自有 state），
 * 因此直接走 props.decorations 按需计算——每次视图更新只扫选区范围，成本可忽略。
 */
export const markdownSelectionHighlightExtension = Extension.create({
  name: 'mcSelectionHighlight',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          decorations(state) {
            if (isTableCellSelection(state.selection)) return null
            const { from, to } = state.selection
            const decorations = buildSelectionHighlightDecorations(state.doc, from, to)
            return decorations.length > 0 ? DecorationSet.create(state.doc, decorations) : null
          }
        }
      })
    ]
  }
})
