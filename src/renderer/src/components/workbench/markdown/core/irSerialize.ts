/**
 * IR → Markdown 序列化器（纯函数、无编辑器依赖）。
 *
 * 语义目标：复刻上游导出链（`$convertToMarkdownString` + 全部自定义
 * transformer 的 export），有损形态与现状逐字一致：
 * - `_斜体_` → `*斜体*`；强调边界处的 `_` 被转义（词内 snake_case 下划线按 CommonMark 豁免）
 * - 混合列表标记归一为同层最后一项的标记；嵌套列表固定 4 空格缩进；松散列表变紧凑
 * - 空引用行 `>` → `> >`；引用归一为逐行 `> ` 前缀
 * - 新插入 HR 默认 `---`；有序列表编号按 startNumber+index 递增
 * - 行内 HTML/参考式链接/`<>`自动链接/空图片等文本按转义规则导出（`&#60;`/`&#91;` 等）
 *
 * 对有原文锚的未编辑块，序列化本身不被调用（透传由 fidelity 层负责）；
 * 但 undo-baseline 比对需要它，因此对无损形态尽量贴近原文。
 */
import type {
  IrBlock,
  IrInline,
  IrListItemBlock,
  IrMark,
  IrTableBlock,
  IrTextInline
} from './irTypes'
import { MARKDOWN_EXTENSIONS } from '../../../../../../shared/types/workbench'
import { serializeFileEmbedSyntax } from '../nodes/fileEmbedUtils'

// —————————————————————————————— 转义/实体（移植 MarkdownExport 的 exportTextFormat 转义规则） ——————————————————————————————

const ASCII_PUNCT_RE = /^[!-/:-@[-`{-~]/
const WIKI_AT_OFFSET_RE = /^\[\[[^\]\n]+\]\]/
const FOOTNOTE_AT_OFFSET_RE = /^\[\^[^\]\s:]+\](?!:)/
const CITATION_AT_OFFSET_RE = /^\[[^\]\n]*@[^\]\n]*\]/
const CITATION_KEY_RE = /@[\p{L}\p{N}_]/u
const HTML_SPECIAL_TAG_AT_OFFSET_RE = /^<(?:sup>[^<\n]+<\/sup>|sub>[^<\n]+<\/sub>|!--[^\n]*?-->)/i
const HTML_TABLE_TAG_AT_OFFSET_RE = /^<table(?:\s|>)/i
const NUMERIC_CHAR_REF_AT_OFFSET_RE = /^&#(?:\d{1,7}|[xX][\da-fA-F]{1,6});/

/**
 * 普通文本（非代码）最小上下文转义：
 * 仅在原样输出会被 `irParse` 重解析或产生歧义时才转义，避免把常规文本中的
 * `[0]`、`Promise<T>`、`C:\Users\...`、`~100`、`2 * 3 * 4`、`A & B`
 * 变成 `&#91;`、`&#60;`、`\\`、`\*` 等视觉噪音。
 */
function escapePlainText(text: string): string {
  return text.replace(/([[*_`~\\<]|&(?=#))/g, (character, _capture: string, offset: number, whole: string) => {
    switch (character) {
      case '`':
        return '\\`'
      case '~':
        return whole[offset - 1] === '~' || whole[offset + 1] === '~' ? '\\~' : '~'
      case '\\': {
        const next = whole[offset + 1]
        return next === undefined || next === '\n' || ASCII_PUNCT_RE.test(next) ? '\\\\' : '\\'
      }
      case '_': {
        const before = offset > 0 ? whole.charCodeAt(offset - 1) : 0
        const after = offset + 1 < whole.length ? whole.charCodeAt(offset + 1) : 0
        const wordRe = /[\p{L}\p{N}]/u
        const intraWord =
          before !== 0 && after !== 0 && wordRe.test(String.fromCharCode(before)) && wordRe.test(String.fromCharCode(after))
        return intraWord ? '_' : '\\_'
      }
      case '*': {
        const prev = offset > 0 ? whole[offset - 1] : ''
        const next = offset + 1 < whole.length ? whole[offset + 1] : ''
        const lineStart = whole.lastIndexOf('\n', offset - 1) + 1
        const isLineStartBullet = /^[ \t]*$/.test(whole.slice(lineStart, offset)) && next === ' '
        if (isLineStartBullet) return '\\*'
        if ((prev === '' || /\s/.test(prev)) && (next === '' || /\s/.test(next))) return '*'
        if ((prev === '' || /\s/.test(prev)) && next === '.') {
          // 仅在无其他非空白包围星号时豁免 `*.ext`（避免与同节点内另一星号配对成斜体）
          let hasOtherFlankingStar = false
          for (let i = 0; i < whole.length; i++) {
            if (i === offset || whole[i] !== '*') continue
            const p = i > 0 ? whole[i - 1] : ''
            const n = i + 1 < whole.length ? whole[i + 1] : ''
            if (!((p === '' || /\s/.test(p)) && (n === '' || /\s/.test(n)))) {
              hasOtherFlankingStar = true
              break
            }
          }
          if (!hasOtherFlankingStar) return '*'
        }
        return '\\*'
      }
      case '[': {
        const tail = whole.slice(offset)
        if (WIKI_AT_OFFSET_RE.test(tail) || FOOTNOTE_AT_OFFSET_RE.test(tail)) {
          return '&#91;'
        }
        const citeMatch = tail.match(CITATION_AT_OFFSET_RE)
        if (citeMatch && CITATION_KEY_RE.test(citeMatch[0])) {
          return '&#91;'
        }
        const lineEnd = whole.indexOf('\n', offset)
        const restOfLine = lineEnd === -1 ? tail : whole.slice(offset, lineEnd)
        if (restOfLine.includes('](') && (!restOfLine.startsWith('[](') || restOfLine.slice(3).includes(']('))) {
          return '\\['
        }
        return '['
      }
      case '<': {
        const tail = whole.slice(offset)
        if (HTML_SPECIAL_TAG_AT_OFFSET_RE.test(tail)) return '&#60;'
        const lineStart = whole.lastIndexOf('\n', offset - 1) + 1
        if (/^[ \t]*$/.test(whole.slice(lineStart, offset)) && HTML_TABLE_TAG_AT_OFFSET_RE.test(tail)) {
          return '&#60;'
        }
        return '<'
      }
      case '&':
        return NUMERIC_CHAR_REF_AT_OFFSET_RE.test(whole.slice(offset)) ? '&#38;' : '&'
      default:
        return character
    }
  })
}

/** url/title 中 `&` 起始字符引用时的保护（移植 escapeCharacterReferences） */
function escapeCharacterReferences(value: string): string {
  return value.replace(/&(?=#\d+;|#[Xx][\dA-Fa-f]+;|[A-Za-z][\dA-Za-z]*;)/g, '&#38;')
}

/** 链接 url 导出（移植 LINK export：含空白或空 url 走尖括号形态，否则裸写并转义 `\()` 与首位 `<`） */
export function serializeLinkUrl(rawUrl: string): string {
  const escapedUrl = escapeCharacterReferences(rawUrl)
  if (rawUrl === '' || /\s/.test(rawUrl)) {
    return `<${escapedUrl.replace(/([\\<>])/g, '\\$1').replace(/\r/g, '&#13;').replace(/\n/g, '&#10;')}>`
  }
  return escapedUrl.replace(/([\\()])/g, '\\$1').replace(/^</, '\\<')
}

export function serializeLinkTitle(title: string): string {
  return escapeCharacterReferences(title).replace(/([\\"])/g, '\\$1')
}

// —————————————————————————————— 行内代码围栏（移植 getCodeSpanDelimiter） ——————————————————————————————

function getCodeSpanDelimiter(content: string): { fence: string; padded: string } {
  const backtickRuns = content.match(/`+/g)
  const longestRun = backtickRuns ? Math.max(...backtickRuns.map((run) => run.length)) : 0
  const fence = '`'.repeat(longestRun + 1)
  const needsPadding = content.length === 0 || content.includes('`') || (/^\s/.test(content) && /\s$/.test(content))
  const padded = needsPadding ? ` ${content} ` : content
  return { fence, padded }
}

// —————————————————————————————— 双链最短形态（移植 composeWikiLinkMarkdown 语义） ——————————————————————————————

/** 双链默认显示名：去 markdown 扩展名的文件名；带锚点时为「文档名 > 锚点」 */
export function wikiLinkDefaultDisplay(target: string): string {
  const [docPart, ...anchorParts] = target.split('#')
  const baseName = docPart.replace(/\\/g, '/').split('/').pop() || docPart
  const ext = baseName.match(/\.[^.]+$/)?.[0]?.toLowerCase()
  const docDisplay = ext && MARKDOWN_EXTENSIONS.has(ext) ? baseName.slice(0, baseName.length - ext.length) : baseName
  if (anchorParts.length > 0) {
    const anchor = anchorParts.join('#').trim().replace(/^\^/, '')
    if (anchor) {
      return docDisplay ? `${docDisplay} > ${anchor}` : anchor
    }
  }
  return docDisplay
}

/** 序列化双链：显示名与默认一致时省略别名，否则输出 `[[target|display]]` */
export function composeWikiLinkMarkdown(target: string, display: string): string {
  return display === wikiLinkDefaultDisplay(target) ? `[[${target}]]` : `[[${target}|${display}]]`
}

// —————————————————————————————— 行内序列化（移植 exportTextFormat 的 unclosedTags 状态机） ——————————————————————————————

/** 导出格式 → 标签：TEXT_FORMAT_TRANSFORMERS 单格式过滤 + code 排尾后的顺序 */
const EXPORT_FORMAT_TAGS: ReadonlyArray<{ format: IrMark; tag: string }> = [
  { format: 'bold', tag: '**' },
  { format: 'highlight', tag: '==' },
  { format: 'italic', tag: '*' },
  { format: 'strike', tag: '~~' }
]

function inlineIsTextLike(inline: IrInline | undefined): inline is IrTextInline {
  return inline !== undefined && inline.kind === 'text'
}

function nodeHasFormat(inline: IrInline | undefined, format: IrMark): boolean {
  return inlineIsTextLike(inline) && inline.marks.includes(format)
}

function checkHasFormat(inline: IrInline | undefined, format: IrMark): boolean {
  if (!nodeHasFormat(inline, format)) return false
  if (inlineIsTextLike(inline) && /^\s*$/.test(inline.text)) return false
  return true
}

/**
 * 序列化单个 text inline（移植 exportTextFormat）。
 * unclosedTags 跨整个 inline 序列共享，链接文本递归时继承外层状态
 * （unclosable 语义：外层未闭合标签在链接内部不输出闭合，但会被弹出——
 * 逐字复刻上游的 `**bold [x](u) end**` → `**bold** [**x**](u) **end**` 形态）。
 */
function serializeTextNode(
  node: IrTextInline,
  prevText: IrInline | undefined,
  nextText: IrInline | undefined,
  unclosedTags: { format: IrMark; tag: string }[],
  unclosableTags: { format: IrMark; tag: string }[]
): string {
  // 转义推迟到格式标签装配完成之后（见末尾 return）：
  // escapePlainText 的 `_` 词内豁免需要原始文本上下文——在标签拼装前转义，
  // `**` 标记会被误判为下划线的词内邻居（粗体嵌套场景退化为旧的全量转义）。
  const output0 = node.text

  // 提取首尾空白：CommonMark 相邻规则要求格式标签紧贴非空白字符
  const match = output0.match(/^(\s*)(.*?)(\s*)$/s) || ['', '', output0, '']
  const leadingSpace = match[1]
  const trimmedOutput = match[2]
  const trailingSpace = match[3]
  const isWhitespaceOnly = trimmedOutput === ''

  let openingTags = ''
  let closingTagsBefore = ''
  let closingTagsAfter = ''

  const applied = new Set<IrMark>()

  for (const { format, tag } of EXPORT_FORMAT_TAGS) {
    if (!isWhitespaceOnly && checkHasFormat(node, format) && !applied.has(format)) {
      applied.add(format)
      if (!checkHasFormat(prevText, format) || !unclosedTags.find((element) => element.tag === tag)) {
        unclosedTags.push({ format, tag })
        openingTags += tag
      }
    }
  }

  // 按开标签顺序扫描，必要时闭合（逐字复刻上游的单轮循环语义——含其 quirk）
  for (let i = 0; i < unclosedTags.length; i++) {
    const nodeHas = node.marks.includes(unclosedTags[i].format)
    const nextNodeHas = nodeHasFormat(nextText, unclosedTags[i].format)
    if (nodeHas && nextNodeHas) {
      continue
    }
    const unhandledUnclosedTags = [...unclosedTags]
    while (unhandledUnclosedTags.length > i) {
      const unclosedTag = unhandledUnclosedTags.pop()
      if (unclosableTags && unclosedTag && unclosableTags.find((element) => element.tag === unclosedTag.tag)) {
        continue
      }
      if (unclosedTag && typeof unclosedTag.tag === 'string') {
        if (!nodeHas) {
          closingTagsBefore += unclosedTag.tag
        } else if (!nextNodeHas) {
          closingTagsAfter += unclosedTag.tag
        }
      }
      unclosedTags.pop()
    }
    break
  }

  if (isWhitespaceOnly) {
    return closingTagsBefore + escapePlainText(output0)
  }

  return closingTagsBefore + leadingSpace + openingTags + escapePlainText(trimmedOutput) + closingTagsAfter + trailingSpace
}

/**
 * 序列化行内序列（移植 $exportChildren 主循环）。
 * atom inline（方程/脚注/双链/引文/注释/图片）不参与格式链——前后 text 跨 atom 时格式必然重开，
 * 与实证 `**粗体 $x$ 尾**` → `**粗体** $x$ **尾**` 一致。
 */
export function serializeIrInline(inlines: IrInline[]): string {
  const unclosedTags: { format: IrMark; tag: string }[] = []
  const output: string[] = []

  for (let index = 0; index < inlines.length; index++) {
    const inline = inlines[index]
    const prev = inlines[index - 1]
    const next = inlines[index + 1]

    switch (inline.kind) {
      case 'text': {
        output.push(serializeTextNode(inline, prev, next, unclosedTags, []))
        break
      }
      case 'hardBreak': {
        const marker =
          inline.style === 'spaces'
            ? (inline.marker ?? '  ')
            : inline.style === 'backslash'
              ? (inline.marker ?? '\\')
              : ''
        output.push(marker + '\n')
        break
      }
      case 'inlineCode': {
        const { fence, padded } = getCodeSpanDelimiter(inline.text)
        output.push(fence + padded + fence)
        break
      }
      case 'inlineEquation': {
        output.push(`$${inline.latex}$`)
        break
      }
      case 'sup': {
        output.push(`<sup>${escapePlainText(inline.text)}</sup>`)
        break
      }
      case 'sub': {
        output.push(`<sub>${escapePlainText(inline.text)}</sub>`)
        break
      }
      case 'footnoteRef': {
        output.push(`[^${inline.id}]`)
        break
      }
      case 'wikiLink': {
        output.push(composeWikiLinkMarkdown(inline.target, inline.display ?? wikiLinkDefaultDisplay(inline.target)))
        break
      }
      case 'citation': {
        output.push(inline.raw)
        break
      }
      case 'comment': {
        output.push(inline.raw)
        break
      }
      case 'img': {
        output.push(serializeImageSyntax(inline.alt, inline.src, inline.title, inline.attrs))
        break
      }
      case 'link': {
        if (inline.bare) {
          // AutoLink 导出：纯文本且与 url 一致时最短形态，否则标准链接
          const plainText = flattenPlainText(inline.text)
          if (plainText !== null && (plainText === inline.url || inline.url === `https://${plainText}`)) {
            output.push(plainText)
          } else {
            const textContent = serializeLinkChildren(inline.text, unclosedTags)
            output.push(`[${textContent}](${serializeLinkUrl(inline.url)})`)
          }
          break
        }
        const textContent = serializeLinkChildren(inline.text, unclosedTags)
        const url = serializeLinkUrl(inline.url)
        output.push(
          inline.title != null ? `[${textContent}](${url} "${serializeLinkTitle(inline.title)}")` : `[${textContent}](${url})`
        )
        break
      }
    }
  }

  return output.join('')
}

/** 链接文本递归序列化：继承外层 unclosedTags，且外层未闭合标签在内部 unclosable（复刻上游 unclosable 语义） */
function serializeLinkChildren(text: IrInline[], outerUnclosed: { format: IrMark; tag: string }[]): string {
  const output: string[] = []
  for (let index = 0; index < text.length; index++) {
    const inline = text[index]
    if (inline.kind === 'text') {
      output.push(serializeTextNode(inline, text[index - 1], text[index + 1], outerUnclosed, [...outerUnclosed]))
    } else if (inline.kind === 'hardBreak') {
      output.push('\n')
    } else if (inline.kind === 'inlineCode') {
      const { fence, padded } = getCodeSpanDelimiter(inline.text)
      output.push(fence + padded + fence)
    } else {
      output.push(serializeIrInline([inline]))
    }
  }
  return output.join('')
}

/** 若 inline 序列是纯无格式文本则返回其文本，否则 null（AutoLink 最短形态判定） */
function flattenPlainText(inlines: IrInline[]): string | null {
  let text = ''
  for (const inline of inlines) {
    if (inline.kind !== 'text' || inline.marks.length > 0) return null
    text += inline.text
  }
  return text
}

// —————————————————————————————— 图片语法（移植 IMAGE_TRANSFORMER export） ——————————————————————————————

function serializeImageSyntax(alt: string, src: string, title: string | undefined, attrs: string | undefined): string {
  const formattedSrc = title !== undefined && /\s/.test(src) ? `<${src}>` : src
  const titlePart = title !== undefined ? ` "${title.replace(/"/g, '\\"')}"` : ''
  return `![${alt}](${formattedSrc}${titlePart})${attrs ?? ''}`
}

// —————————————————————————————— 列表序列化（移植 $listExport） ——————————————————————————————

const LIST_INDENT_SIZE = 4

/**
 * 序列化同层列表项序列：
 * - 无序/待办的标记归一为该层最后一项的标记（缺省 `-`）
 * - 有序编号 = 首项 startNumber + index（缺省从 1 起）
 * - 嵌套缩进固定 4 空格每层
 * - 非数字列表中内容以数字+点开头时转义 `\d\.`（移植 childrenText 保护）
 */
function serializeListRun(items: IrListItemBlock[], depth: number): string[] {
  const lines: string[] = []
  let lastMarker = '-'
  for (const item of items) {
    if (item.markerChar && /^[-*+]$/.test(item.markerChar)) {
      lastMarker = item.markerChar
    }
  }
  const baseNumber = items[0]?.startNumber ?? 1

  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    const indent = ' '.repeat(depth * LIST_INDENT_SIZE)
    let prefix: string
    if (item.listType === 'ordered') {
      // 解析期已把每项归一为有效序号（顶层段按首项键入值连续递增，嵌套段恒从 1 起）；
      // 编辑器新建/未归一的项退化为组内位置递增
      prefix = `${item.startNumber ?? baseNumber + index}. `
    } else if (item.listType === 'check') {
      prefix = `${lastMarker} [${item.checked ? 'x' : ' '}] `
    } else {
      prefix = `${lastMarker} `
    }

    // 内容序列化：行间 hardBreak 直接随 serializeIrInline 输出 \n
    let childrenText = serializeIrInline(item.content)
    if (item.listType !== 'ordered') {
      childrenText = childrenText.replace(/^(\s{0,3}\d+)(\.\s)/, '$1\\$2')
    }
    lines.push(indent + prefix + childrenText)

    if (item.children.length > 0) {
      // 嵌套子列表按子项类型分组连续段（同型合并，异型分段——对齐上游的嵌套 list 结构）
      const childGroups: IrListItemBlock[][] = []
      for (const child of item.children) {
        const lastGroup = childGroups[childGroups.length - 1]
        if (lastGroup && lastGroup[0].listType === child.listType) {
          lastGroup.push(child)
        } else {
          childGroups.push([child])
        }
      }
      for (const group of childGroups) {
        lines.push(...serializeListRun(group, depth + 1))
      }
    }
  }
  return lines
}

/** 序列化单个顶层列表项（含其嵌套子树） */
function serializeListItemBlock(item: IrListItemBlock): string {
  return serializeListRun([item], 0).join('\n')
}

// —————————————————————————————— 表格序列化（移植 TABLE_TRANSFORMER export） ——————————————————————————————

function isBackslashEscaped(text: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) {
    backslashes++
  }
  return backslashes % 2 === 1
}

function escapeTableCellPipes(cellMarkdown: string): string {
  let out = ''
  let i = 0
  let inWiki = false
  while (i < cellMarkdown.length) {
    if (
      !inWiki &&
      cellMarkdown[i] === '[' &&
      cellMarkdown[i + 1] === '[' &&
      !isBackslashEscaped(cellMarkdown, i) &&
      cellMarkdown.indexOf(']]', i + 2) !== -1
    ) {
      inWiki = true
      out += '[['
      i += 2
      continue
    }
    if (inWiki && cellMarkdown[i] === ']' && cellMarkdown[i + 1] === ']') {
      inWiki = false
      out += ']]'
      i += 2
      continue
    }
    if (!inWiki && cellMarkdown[i] === '|' && !isBackslashEscaped(cellMarkdown, i)) {
      out += '\\|'
      i++
      continue
    }
    out += cellMarkdown[i]
    i++
  }
  return out
}

function serializeTable(table: IrTableBlock): string {
  const output: string[] = []
  for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex++) {
    const row = table.rows[rowIndex]
    const cellOutputs: string[] = []
    for (const cell of row) {
      cellOutputs.push(escapeTableCellPipes(serializeIrInline(cell).replace(/\n/g, '\\n')).trim())
    }
    output.push(`| ${cellOutputs.join(' | ')} |`)
    if (table.rowHeader[rowIndex]) {
      output.push(`| ${cellOutputs.map(() => '---').join(' | ')} |`)
    }
  }
  return output.join('\n')
}

// —————————————————————————————— 块序列化主入口 ——————————————————————————————

/**
 * 序列化单个 IR 块为 markdown（多行以 `\n` 连接，EOL 归一由 fidelity 层负责）。
 * 输出不含任何行尾换行——与上游单块导出（exportSingleTopLevelNode）口径一致。
 */
export function serializeIrBlock(block: IrBlock): string {
  switch (block.kind) {
    case 'paragraph':
      return serializeIrInline(block.content)

    case 'heading':
      return '#'.repeat(block.level) + ' ' + serializeIrInline(block.content)

    case 'quote': {
      // 移植 QUOTE export：按换行拆行，逐行 `> ` 前缀（空行内容 → `> ` 空串形态）
      const lines = serializeIrInline(block.content).split('\n')
      return lines.map((line) => '> ' + line).join('\n')
    }

    case 'callout': {
      // GFM alert 形态：`> [!TYPE]` 独占首行 + 逐行 `> ` 前缀（类型归一为大写）。
      // 首行独占是 GitHub 警报块的唯一合法形态，同行写法会被 GitHub 当普通引用。
      const lines = serializeIrInline(block.content).split('\n')
      return [`> [!${block.alertType.toUpperCase()}]`, ...lines.map((line) => '> ' + line)].join('\n')
    }

    case 'codeBlock': {
      let fence = block.fence ?? '```'
      if (block.codeText.indexOf(fence) > -1) {
        const backticks = block.codeText.match(/`{3,}/g)
        if (backticks) {
          const maxLength = Math.max(...backticks.map((b) => b.length))
          fence = '`'.repeat(maxLength + 1)
        }
      }
      const language = block.language ?? ''
      const meta = language && block.meta ? block.meta : ''
      return (
        fence +
        language +
        (meta ? ' ' + meta : '') +
        (block.codeText ? '\n' + block.codeText : '') +
        '\n' +
        fence
      )
    }

    case 'listItem':
      return serializeListItemBlock(block)

    case 'table':
      return serializeTable(block)

    case 'image':
      return serializeImageSyntax(block.alt, block.src, block.title, block.attrs)

    case 'equationBlock': {
      // 空公式：上游 export 返回 null 后装饰节点按 getTextContent 兜底为空串（实证 eq-empty-block）
      if (!block.latex) return ''
      return `$$\n${block.latex}\n$$`
    }

    case 'footnoteDef': {
      const body = serializeIrInline(block.content)
      return body.length > 0 ? `[^${block.footnoteId}]: ${body}` : `[^${block.footnoteId}]:`
    }

    case 'hr':
      return block.hrMarker ?? '---'

    case 'htmlTable':
      return block.html

    case 'fileEmbed':
      return serializeFileEmbedSyntax(block.target, block.display)
  }
}
