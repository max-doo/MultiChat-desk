/**
 * 块视图 → Lexical 树（打开时一次性构造）+ run 显示样式计算。
 *
 * 显示模型：run.effective 是引擎解析时沿样式链（docDefaults/段落样式/字符样式/直接格式）
 * 解析出的最终视觉值——用它渲染初始文档最贴近 Word 原文；
 * 编辑产生的格式直接写入 runData 直接字段，渲染优先级：直接字段 > effective。
 */
import {
  $createTextNode,
  $createLineBreakNode,
  $createTabNode,
  type LexicalNode,
  type TextNode
} from 'lexical'
import {
  $createDocxLockedNode,
  $createDocxParagraphNode,
  $setRunPayload,
  metaFromView,
  type DocxParagraphMeta
} from './docxNodes'
import type { OfficeBlockView } from '../../../../../shared/types/officeEdit'

// ---------------------------------------------------------------------------
// run → 内联样式/格式位
// ---------------------------------------------------------------------------

type R = Record<string, unknown>

function effectiveOf(run: R): R | undefined {
  const eff = run.effective
  return eff && typeof eff === 'object' ? (eff as R) : undefined
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

/** run 的直接布尔格式（undefined 视为未声明，继承样式链） */
export function runFormatFlags(run: R | null): {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
} {
  const eff = run ? effectiveOf(run) : undefined
  return {
    bold: run?.bold !== undefined ? run.bold === true : eff?.bold === true,
    italic: run?.italic !== undefined ? run.italic === true : eff?.italic === true,
    underline: run?.underline !== undefined ? run.underline === true : eff?.underline === true,
    strike: run?.strike !== undefined ? run.strike === true : eff?.strike === true
  }
}

/**
 * run → CSS 内联样式（Lexical TextNode.__style 字符串）。
 * 编辑应用格式后同一函数重算，保证所见即所得与保存模型一致。
 */
export function runStyleOf(run: R | null): string {
  if (!run) return ''
  const eff = effectiveOf(run)
  const parts: string[] = []
  const fonts = eff?.fonts as R | undefined
  const fontFamily =
    str(run.font) ??
    str(run.fontAscii) ??
    str(fonts?.ascii) ??
    str(fonts?.eastAsia)
  if (fontFamily) {
    const eastAsia = str(run.eastAsiaFont) ?? str(fonts?.eastAsia)
    const families = [fontFamily]
    if (eastAsia && eastAsia !== fontFamily) families.push(eastAsia)
    const css = families
      .map((f) => (/[\s,]/.test(f) && !f.startsWith('"') ? `"${f}"` : f))
      .join(', ')
    parts.push(`font-family: ${css}`)
  }
  const sizeHp = num(run.sizeHalfPoints) ?? num(eff?.sizeHalfPoints)
  if (sizeHp && sizeHp > 0) {
    parts.push(`font-size: ${(sizeHp / 2) * (96 / 72)}px`)
  }
  const color = str(run.color) ?? str(eff?.color)
  if (color && color !== 'auto') {
    parts.push(`color: #${color}`)
  }
  const highlight = str(run.highlight)
  if (highlight && highlight !== 'none') {
    parts.push(`background-color: ${HIGHLIGHT_COLORS[highlight] ?? highlight}`)
  } else {
    const shading = str(run.shading) ?? str(eff?.shading)
    if (shading && shading !== 'auto') parts.push(`background-color: #${shading}`)
  }
  const vertAlign = str(run.vertAlign) ?? str(eff?.vertAlign)
  if (vertAlign === 'superscript') parts.push('vertical-align: super; font-size: 0.75em')
  else if (vertAlign === 'subscript') parts.push('vertical-align: sub; font-size: 0.75em')
  return parts.join('; ')
}

/** OOXML w:highlight 命名色 → CSS */
const HIGHLIGHT_COLORS: Record<string, string> = {
  yellow: '#ffff00',
  green: '#00ff00',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  blue: '#0000ff',
  red: '#ff0000',
  darkBlue: '#000080',
  darkCyan: '#008080',
  darkGreen: '#008000',
  darkMagenta: '#800080',
  darkRed: '#800000',
  darkYellow: '#808000',
  darkGray: '#808080',
  lightGray: '#c0c0c0',
  black: '#000000'
}

// ---------------------------------------------------------------------------
// 段落格式 → 段落容器样式
// ---------------------------------------------------------------------------

export interface ParagraphVisual {
  style: Partial<CSSStyleDeclaration> & Record<string, string>
  textAlign?: string
  markerText: string | null
  isHeading: boolean
  level?: number
}

/** twips → px（1px = 15twips 在 96dpi 下：20twips = 1pt = 1.333px） */
export function twipsToPx(twips: number): number {
  return (twips / 20) * (96 / 72)
}

export function paragraphVisualOf(meta: DocxParagraphMeta): ParagraphVisual {
  const format = (meta.format ?? {}) as R
  const patch = (meta.formatPatch ?? {}) as R
  const merged: R = { ...format, ...patch }
  const eff = format.effective as R | undefined

  const align = str(merged.align) ?? str(eff?.align)
  const indentLeft = num(merged.indentLeft) ?? num(eff?.indentLeft) ?? 0
  const indentRight = num(merged.indentRight) ?? num(eff?.indentRight) ?? 0
  const indentFirstLine = num(merged.indentFirstLine) ?? num(eff?.indentFirstLine) ?? 0
  const spaceBefore = num(merged.spaceBefore) ?? num(eff?.spaceBefore)
  const spaceAfter = num(merged.spaceAfter) ?? num(eff?.spaceAfter)
  const lineSpacing = num(merged.lineSpacing) ?? num(eff?.lineSpacing)
  const lineRule = str(merged.lineRule) ?? str(eff?.lineRule)
  const lineRawTwips = num(merged.lineRawTwips) ?? num(eff?.lineRawTwips)

  const style: Record<string, string> = {}
  let textAlign: string | undefined
  if (align === 'center') textAlign = 'center'
  else if (align === 'right') textAlign = 'right'
  else if (align === 'justify' || align === 'distribute') textAlign = 'justify'

  // 列表项缩进：显式 w:ind 优先，否则按层级取 Word 默认的 0.25 英寸/级近似（仅显示层）
  const isList = Boolean(meta.list)
  const ilvl = meta.list?.ilvl ?? 0
  const effectiveLeft = indentLeft > 0 ? indentLeft : isList ? 360 * (ilvl + 1) : 0
  if (effectiveLeft > 0) style.paddingLeft = `${twipsToPx(effectiveLeft)}px`
  if (indentRight > 0) style.paddingRight = `${twipsToPx(indentRight)}px`
  if (indentFirstLine !== 0) style.textIndent = `${twipsToPx(indentFirstLine)}px`

  if (spaceBefore !== undefined && spaceBefore > 0) {
    style.marginTop = `${twipsToPx(spaceBefore)}px`
  }
  if (spaceAfter !== undefined && spaceAfter > 0) {
    style.marginBottom = `${twipsToPx(spaceAfter)}px`
  }
  if (lineRule === 'exact' && lineRawTwips) {
    style.lineHeight = `${twipsToPx(lineRawTwips)}px`
  } else if (lineRule === 'atLeast' && lineRawTwips) {
    style.lineHeight = `${twipsToPx(lineRawTwips)}px`
  } else if (lineSpacing && lineSpacing > 0 && Math.abs(lineSpacing - 1) > 0.01) {
    style.lineHeight = String(lineSpacing)
  }

  const isHeading = meta.blockType === 'heading'
  return {
    style,
    textAlign,
    markerText: isList ? (meta.listMarker ?? (meta.list?.kind === 'bullet' ? '•' : null)) : null,
    isHeading,
    level: meta.level
  }
}

// ---------------------------------------------------------------------------
// 块视图 → Lexical 节点列表（打开时一次性构造）
// ---------------------------------------------------------------------------

/** 一个 run 的文本拆成 text/tab/linebreak 节点序列，节点携带 run 载荷与初始样式 */
function runToNodes(run: R, runRef: number): LexicalNode[] {
  const text = typeof run.text === 'string' ? run.text : ''
  const out: LexicalNode[] = []
  if (text.length === 0) {
    return out
  }
  const style = runStyleOf(run)
  const payload = { runRef, data: run }
  let buffer = ''
  const flushText = (): void => {
    if (buffer.length === 0) return
    const node = $createTextNode(buffer)
    node.setStyle(style)
    applyRunFormatBits(node, run)
    $setRunPayload(node, payload)
    out.push(node)
    buffer = ''
  }
  for (const ch of text) {
    if (ch === '\t') {
      flushText()
      const tab = $createTabNode()
      $setRunPayload(tab, payload)
      out.push(tab)
    } else if (ch === '\n') {
      flushText()
      const br = $createLineBreakNode()
      $setRunPayload(br, payload)
      out.push(br)
    } else {
      buffer += ch
    }
  }
  flushText()
  return out
}

/** 初始格式位与 runData 布尔对齐（加粗/斜体/下划线/删除线走 Lexical 原生 format bitset） */
export function applyRunFormatBits(node: TextNode, run: R): void {
  const flags = runFormatFlags(run)
  let format = 0
  if (flags.bold) format |= 1 // IS_BOLD
  if (flags.italic) format |= 2 // IS_ITALIC
  if (flags.strike) format |= 4 // IS_STRIKETHROUGH
  if (flags.underline) format |= 8 // IS_UNDERLINE
  if (format !== 0) node.setFormat(format)
}

/**
 * 块视图数组 → 顶层 Lexical 节点数组。
 * 可编辑文本块 → DocxParagraphNode；其余 → DocxLockedNode 原子占位。
 */
export function viewsToLexicalNodes(views: OfficeBlockView[]): LexicalNode[] {
  const nodes: LexicalNode[] = []
  for (const view of views) {
    if (!view.editable || view.kind === 'lockedParagraph') {
      nodes.push($createDocxLockedNode(view))
      continue
    }
    if (view.kind === 'table' || view.kind === 'image' || view.kind === 'passthrough' || view.kind === 'invisibleMarker') {
      nodes.push($createDocxLockedNode(view))
      continue
    }
    const meta = metaFromView(view)
    const para = $createDocxParagraphNode(meta)
    const runs = view.runs ?? []
    runs.forEach((run: Record<string, unknown>, index: number) => {
      for (const node of runToNodes(run, index)) {
        para.append(node)
      }
    })
    nodes.push(para)
  }
  return nodes
}