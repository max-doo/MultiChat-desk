/**
 * IR inline/block → 可见文本的共享纯函数。
 *
 * 规则与编辑器 walker（editorFacade collectInlineUnits / pmTextModel）保持同一事实口径：
 * - text 照录；hardBreak 记一个 `\n`；
 * - link 递归内部文本；inlineCode 记代码原文；sup/sub 记内部文本；
 * - inlineEquation/footnoteRef/wikiLink/citation/comment 等零宽原子不贡献字符。
 *
 * 该函数服务 diff 词级展示等「非编辑器内文本」提取场景；禁止在消费方各自再实现
 * 一套规则，避免与编辑器所见文本漂移。
 */

import type { IrBlock, IrInline } from './irTypes'

export function irInlineToVisibleText(inlines: readonly IrInline[]): string {
  let out = ''
  for (const inline of inlines) {
    switch (inline.kind) {
      case 'text':
        out += inline.text
        break
      case 'hardBreak':
        out += '\n'
        break
      case 'link':
        out += irInlineToVisibleText(inline.text)
        break
      case 'inlineCode':
      case 'sup':
      case 'sub':
        out += inline.text
        break
      case 'img':
        // 行内图片在编辑器可见文本口径中按 alt 文本计（混排退化形态）
        out += inline.alt
        break
      case 'inlineEquation':
      case 'footnoteRef':
      case 'wikiLink':
      case 'citation':
      case 'comment':
        // 零宽原子：不贡献可见文本
        break
    }
  }
  return out
}

/** 提取单个 IR 块的可见文本；exotic 块返回空串（调用方据此降级为整块标识） */
export function irBlockToVisibleText(block: IrBlock): string {
  switch (block.kind) {
    case 'paragraph':
    case 'heading':
    case 'quote':
    case 'callout':
    case 'listItem':
    case 'footnoteDef':
      return irInlineToVisibleText(block.content)
    case 'table':
      return block.rows
        .map((row) => row.map((cell) => irInlineToVisibleText(cell)).join('\t'))
        .join('\n')
    case 'codeBlock':
    case 'image':
    case 'equationBlock':
    case 'hr':
    case 'htmlTable':
    case 'fileEmbed':
      return ''
  }
}
