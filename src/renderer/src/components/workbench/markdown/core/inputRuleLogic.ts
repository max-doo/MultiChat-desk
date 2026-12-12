/**
 * Markdown 即时输入转换纯逻辑层（无编辑器依赖）。
 *
 * 语义来源：复刻上游 @lexical/markdown MarkdownShortcuts 的匹配机制
 * （runElementTransformers / runMultilineElementTransformers / runTextMatchTransformers /
 * $runTextFormatTransformers）与 WORKBENCH_TRANSFORMERS 全部规则的 trigger/regExp/replace，
 * 输出为 IR 级替换指令，由 plugins/inputRules.ts 桥接进 ProseMirror/tiptap。
 *
 * 关键机制（实证 + 源码双重确认）：
 * - 元素级规则只在「根级直接子块 + 光标位于块内首个文本节点」时评估
 *   （rootOrShadowRoot + firstChild 检查）；引用/列表内不嵌套转换。
 * - 键入触发的元素/多行规则要求最后键入字符是空格；ENTER 触发仅
 *   triggerOnEnter 规则（heading/quote/三类列表/checklist/HR/代码围栏）。
 * - 精确位置语义：match[0].length 必须等于（ENTER 时）光标处行文本长度，
 *   或（键入空格时）match 以空格结尾则等长、否则比行长短 1。
 * - text-match 规则在光标截断文本上执行正则（$ 截断语义），第一条命中即返回；
 *   同触发字符的规则按 transformer 数组顺序。
 * - 代码块内/行内代码内不触发（上下文枚举排除）；格式扫描有未闭合反引号守卫。
 *
 * 「惰性」规则（注册但永不触发，实测确认，为完整性保留记录）：
 * - BLOCK_EQUATION：multiline 输入规则在 regExpEnd 非 optional 时整体跳过——
 *   键入/ENTER 均不能创建块公式（单行 `$$x$$` 更不触发）。
 * - BARE_LINK：无 trigger 字段，text-match 输入规则永不派发——裸链即时转换
 *   只发生在粘贴链与导入，键入不转换。
 * - IMAGE/TABLE/FOOTNOTE_DEF（element）无 triggerOnEnter——ENTER 不触发，仅尾随空格。
 *
 * 怪异行为（有意逐字复刻，勿「修复」）：
 * - 行内公式正则 ^(...) 双重锚定：只有整行内容恰为 `$...$` 才转换，行中 `$x$` 不转换。
 * - 脚注引用无行首锚定可段中触发；`[^1]:` 键入时引用在 `]` 键已转换，
 *   脚注定义输入规则实际不可达（只能经工具栏/导入产生）。
 * - 引文在 `]` 键即时转换，故 `[text @x](url)` 链接意图被引文抢占（链接尚未成形）。
 * - 图片 element 规则需要尾随空格才转换，但 LINK 在 `)` 键即时转换抢先——
 *   键入 `![alt](src)` 永远得到「!+链接」而非图片块（只能经粘贴/导入/工具栏产生）。
 * - 键入 `- [ ] x` 是普通 bullet（bullet 在 `- ` 键已转换，checklist 规则不再可达）；
 *   交互式 checklist 只能键入裸 `[ ] x`/`[x] x`（块首）。
 * - 表格尾随空格即时转换但 `|` 键不参与，多列表格交互键入实际畸形
 *   （首个完整行 `| a |`+空格转换后，后续输入落入单元格文本）。
 */
import type { IrAlertType, IrInline, IrListType } from './irTypes'
import { getLinkLabelOpener, isEscaped, scanCodeSpans, unescapeText, parseInlineSegment } from './irParse'
import { normalizeWorkbenchLocalFileLink } from '../../workbenchLinks'
import { isCitationInner } from '../../workbenchCitations'
import { FILE_EMBED_LINE_RE, parseFileEmbedSyntax } from '../nodes/fileEmbedUtils'

// —————————————————————————————— 上下文与输入模型 ——————————————————————————————

/** 光标所在上下文：代码块/行内代码内全部规则不触发（对齐 canContainTransformableMarkdown + $isCodeNode 守卫） */
export type InputRuleContext = 'normal' | 'codeBlock' | 'inlineCode'

export interface InputRuleEnv {
  /** 上下文枚举（默认 normal） */
  context?: InputRuleContext
  /** 光标所在块是否为根级直接子块且光标位于块内首个文本节点（元素级规则门槛，默认 true） */
  elementEligible?: boolean
  /**
   * 光标是否位于引用块（quote）内首个文本节点——callout 规则的专属门槛。
   * 引用块在 上游 shadow root 语义下整体不做元素级转换（elementEligible=false），
   * 但 GFM alert 的 `[!TYPE]` 标记合法载体恰恰就是引用块首行，
   * 故 callout 规则独立于元素门槛单独求值。
   */
  calloutEligible?: boolean
  /** 光标后一个字符（intraword 关闭规则需要判断词内位置；行尾缺省为 undefined 即放行） */
  charAfterCaret?: string
  /** 当前块之后是否存在兄弟块（HR 替换 vs 段前插入决策） */
  hasNextBlock?: boolean
  /** 文档内已存在的脚注定义 id（非导入路径的重复定义守卫，对齐现状手动键入转换） */
  existingFootnoteDefIds?: ReadonlySet<string>
}

/** 行内替换指令：删除 [deleteStart, deleteEnd) 原文，替换为 insert 行内片段 */
export interface InlineReplacement {
  deleteStart: number
  deleteEnd: number
  insert: IrInline[]
}

/** 格式施加指令：剥开/合标签后对内容施加格式（上游格式族词汇，接线层映射 IR mark/atom） */
export interface FormatInstruction {
  openFrom: number
  openTo: number
  closeFrom: number
  closeTo: number
  formats: Array<'bold' | 'italic' | 'strikethrough' | 'code' | 'highlight' | 'superscript' | 'subscript'>
}

/** 块级转换指令的语义负载（对齐各 transformer replace 语义） */
export type ConvertBlockSpec =
  | { type: 'heading'; level: number }
  | { type: 'quote' }
  | { type: 'callout'; alertType: IrAlertType }
  | { type: 'listItem'; listType: IrListType; checked?: boolean; indent: number; markerChar?: string; startNumber?: number }
  | { type: 'hr'; insertBeforeInsteadOfReplace: boolean }
  | { type: 'image'; alt: string; src: string; title?: string; attrs?: string; angleSrc: boolean }
  | { type: 'fileEmbed'; target: string; display?: string; anchor?: string; insertBeforeInsteadOfReplace: boolean }
  | { type: 'codeBlock'; language?: string; fence: string }
  | { type: 'footnoteDef'; footnoteId: string; content: IrInline[] }
  | { type: 'table'; rows: IrInline[][][] }
  | { type: 'tableDivider' }

export type InputRuleAction =
  | {
      type: 'convertBlock'
      ruleId: InputRuleId
      /** 行内被规则消耗的前缀长度；块内容取此行 remainder（含光标后文本由接线层合并） */
      remainderStart: number
      spec: ConvertBlockSpec
    }
  | { type: 'replaceInline'; ruleId: InputRuleId; replacement: InlineReplacement }
  | { type: 'applyFormat'; ruleId: InputRuleId; format: FormatInstruction }

export type InputRuleId =
  | 'htmlTable'
  | 'table'
  | 'blockEquation'
  | 'footnoteDef'
  | 'checklist'
  | 'hr'
  | 'image'
  | 'inlineEquation'
  | 'footnoteRef'
  | 'fileEmbed'
  | 'wikiLink'
  | 'sup'
  | 'sub'
  | 'bareLink'
  | 'heading'
  | 'quote'
  | 'callout'
  | 'bulletList'
  | 'orderedList'
  | 'codeFence'
  | 'link'
  | 'inlineCodeFormat'
  | 'boldItalicStar'
  | 'boldItalicUnderscore'
  | 'boldStar'
  | 'boldUnderscore'
  | 'highlightFormat'
  | 'italicStar'
  | 'italicUnderscore'
  | 'strikeFormat'
  | 'citation'
  | 'comment'

export interface InputRuleSpec {
  id: InputRuleId
  category: 'element' | 'multiline' | 'textMatch' | 'textFormat'
  /** 触发字符（键入派发键）；element/multiline 规则键入触发恒为空格 */
  trigger: string | null
  /** ENTER 是否可触发（triggerOnEnter + multiline 实证可触发的代码围栏） */
  fireOnEnter: boolean
  /** 注册但实证不可达的惰性规则（保留优先级记录，派发时跳过） */
  inert?: boolean
}

/**
 * 规则注册表（transformer 数组顺序 = 清单 §1.3 顺序族；
 * 类别间派发序恒为 element > multiline > textMatch > textFormat）。
 */
export const INPUT_RULE_REGISTRY: readonly InputRuleSpec[] = [
  { id: 'htmlTable', category: 'element', trigger: null, fireOnEnter: false, inert: true },
  { id: 'table', category: 'element', trigger: ' ', fireOnEnter: false },
  { id: 'blockEquation', category: 'multiline', trigger: null, fireOnEnter: false, inert: true },
  { id: 'footnoteDef', category: 'element', trigger: ' ', fireOnEnter: false },
  { id: 'checklist', category: 'element', trigger: ' ', fireOnEnter: true },
  { id: 'hr', category: 'element', trigger: ' ', fireOnEnter: true },
  { id: 'image', category: 'element', trigger: ' ', fireOnEnter: false },
  { id: 'inlineEquation', category: 'textMatch', trigger: '$', fireOnEnter: false },
  { id: 'footnoteRef', category: 'textMatch', trigger: ']', fireOnEnter: false },
  { id: 'fileEmbed', category: 'textMatch', trigger: ']', fireOnEnter: false },
  { id: 'wikiLink', category: 'textMatch', trigger: ']', fireOnEnter: false },
  { id: 'sup', category: 'textMatch', trigger: '>', fireOnEnter: false },
  { id: 'sub', category: 'textMatch', trigger: '>', fireOnEnter: false },
  { id: 'bareLink', category: 'textMatch', trigger: null, fireOnEnter: false, inert: true },
  { id: 'heading', category: 'element', trigger: ' ', fireOnEnter: true },
  { id: 'quote', category: 'element', trigger: ' ', fireOnEnter: true },
  { id: 'callout', category: 'element', trigger: ' ', fireOnEnter: true },
  { id: 'bulletList', category: 'element', trigger: ' ', fireOnEnter: true },
  { id: 'orderedList', category: 'element', trigger: ' ', fireOnEnter: true },
  { id: 'codeFence', category: 'multiline', trigger: ' ', fireOnEnter: true },
  { id: 'link', category: 'textMatch', trigger: ')', fireOnEnter: false },
  { id: 'inlineCodeFormat', category: 'textFormat', trigger: '`', fireOnEnter: false },
  { id: 'boldItalicStar', category: 'textFormat', trigger: '*', fireOnEnter: false },
  { id: 'boldItalicUnderscore', category: 'textFormat', trigger: '_', fireOnEnter: false },
  { id: 'boldStar', category: 'textFormat', trigger: '*', fireOnEnter: false },
  { id: 'boldUnderscore', category: 'textFormat', trigger: '_', fireOnEnter: false },
  { id: 'highlightFormat', category: 'textFormat', trigger: '=', fireOnEnter: false },
  { id: 'italicStar', category: 'textFormat', trigger: '*', fireOnEnter: false },
  { id: 'italicUnderscore', category: 'textFormat', trigger: '_', fireOnEnter: false },
  { id: 'strikeFormat', category: 'textFormat', trigger: '~', fireOnEnter: false },
  { id: 'citation', category: 'textMatch', trigger: ']', fireOnEnter: false },
  { id: 'comment', category: 'textMatch', trigger: '>', fireOnEnter: false }
] as const

// —————————————————————————————— 正则族（与 上游 transformer 逐字一致） ——————————————————————————————

const ORDERED_LIST_REGEX = /^(\s*)(\d{1,})\.\s/
const UNORDERED_LIST_REGEX = /^(\s*)[-*+]\s/
const CHECK_LIST_REGEX = /^(\s*)(?:[-*+]\s)?\s?(\[(\s|x)?\])\s/i
const HEADING_REGEX = /^(#{1,6})\s/
const QUOTE_REGEX = /^>\s/
/**
 * GFM alert 键入标记：`[!TYPE]` 行内前缀 + 至多一个尾随空格（大小写不敏感）。
 * 尾随空格归入被消耗前缀——键入路径的空格是规则触发符本身（与 quote 的 `> ` 同构），
 * 不残留为行首内容空格；ENTER 路径无尾随空格，`\s?` 可选分支命中裸标记。
 */
const ALERT_INPUT_REGEX = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s?/i
const CODE_START_REGEX = /^([ \t]*`{3,})([\w-]+)?[ \t]?/
const HR_REGEX = /^(---|\*\*\*|___)\s?$/
const IMAGE_BLOCK_REGEX =
  /^[ \t]{0,3}!\[([^\]]*)\]\([ \t]*(?:<([^>\n]*[^\s>\n][^>\n]*)>|((?:[^\s()]|\([^()\n]*\))(?:[^()\n]|\([^()\n]*\))*?))(?:[ \t]+(?:"([^"\n]*)"|'([^'\n]*)'))?[ \t]*\)(\{[^}\n]+\})?[ \t]*$/
const TABLE_ROW_REGEX = /^(?:\|)(.+)(?:\|)\s?$/
const FOOTNOTE_DEF_PREFIX_RE = /^[ \t]{0,3}\[\^([^\]\s:]+)\]:[ \t]*/

const INLINE_EQUATION_INPUT_RE = /^((?<!\$)\$([^$\n]|[^$\n][^$\n]*[^$\n ])\$(?!\$))$/
const FOOTNOTE_REF_INPUT_RE = /\[\^([^\]\s:]+)\](?!:)$/
const WIKI_LINK_INPUT_RE = /\[\[([^\]\n]+)\]\]/
const CITATION_INPUT_RE = /\[[^\]\n]*@[^\]\n]*\]$/
const COMMENT_INPUT_RE = /<!--[\s\S]*?-->$/
const SUPERSCRIPT_INPUT_RE = /<sup>([^<]+)<\/sup>/
const SUBSCRIPT_INPUT_RE = /<sub>([^<]+)<\/sub>/
const LINK_INPUT_RE =
  /(?:\[([^[\]]*(?:\[[^[\]]*\][^[\]]*)*)\])(?:\(\s*(?:(?:<((?:\\.|[^<>\n\\])*)>|((?!<)(?:\\[^\s]|\\(?=\s)|\((?:\\[^\s]|[^\s()\\]|\((?:\\[^\s]|[^\s()\\]|\((?:\\[^\s]|[^\s()\\])*\))*\))*\)|[^\s()\\])+))(?:\s+(?:"((?:[^"]*\\")*[^"]*)"|'((?:[^']*\\')*[^']*)'|\(((?:\\.|[^()\\])*)\)))?\s*)?\))$/

// —————————————————————————————— 元素级规则辅助 ——————————————————————————————

const LIST_INDENT_SIZE = 4

/** 移植 getIndent：tab 每枚一级，空格每 4 枚一级（快捷键路径不用 CommonMark 列对齐） */
function getIndent(whitespaces: string): number {
  const tabs = whitespaces.match(/\t/g)
  const spaces = whitespaces.match(/ /g)
  let indent = 0
  if (tabs) indent += tabs.length
  if (spaces) indent += Math.floor(spaces.length / LIST_INDENT_SIZE)
  return indent
}

/**
 * 移植 runElementTransformers/runMultilineElementTransformers 的精确位置检查。
 * caretLen 为「光标处行文本长度」（本层行文本即光标截断文本）；正则均为 ^ 锚定。
 */
function matchLengthOk(matchText: string, caretLen: number, enter: boolean): boolean {
  if (enter) return matchText.length === caretLen
  return matchText.endsWith(' ') ? matchText.length === caretLen : matchText.length === caretLen - 1
}

/** 表头分隔行判定（复刻上游 @lexical/markdown 线性扫描，避免回溯正则） */
function isTableRowDividerInput(line: string): boolean {
  if (line[0] !== '|') return false
  const length = line.length
  let i = 1
  let cells = 0
  while (i < length) {
    let j = i
    if (line[j] === ' ') j++
    if (line[j] === ':') j++
    while (line[j] === '-') j++
    if (line[j] === ':') j++
    if (line[j] === ' ') j++
    if (line[j] !== '|') break
    cells++
    i = j + 1
  }
  return cells > 0 && (i === length || (i === length - 1 && /\s/.test(line[i])))
}

// —————————————————————————————— 元素级规则实现 ——————————————————————————————

interface ElementEnv {
  enter: boolean
  env: InputRuleEnv
}

function convertBlock(
  ruleId: InputRuleId,
  remainderStart: number,
  spec: ConvertBlockSpec
): InputRuleAction {
  return { type: 'convertBlock', ruleId, remainderStart, spec }
}

function matchHeadingInputRule(text: string, enter: boolean): InputRuleAction | null {
  const match = text.match(HEADING_REGEX)
  if (!match || !matchLengthOk(match[0], text.length, enter)) return null
  return convertBlock('heading', match[0].length, { type: 'heading', level: match[1].length })
}

function matchQuoteInputRule(text: string, enter: boolean): InputRuleAction | null {
  const match = text.match(QUOTE_REGEX)
  if (!match || !matchLengthOk(match[0], text.length, enter)) return null
  return convertBlock('quote', match[0].length, { type: 'quote' })
}

/**
 * GFM alert 键入转换：引用块首行键入 `[!TYPE]` + 空格/ENTER → 整块迁移为 callout。
 * 只在引用块内求值（calloutEligible 专属门槛），与 quote 元素规则互斥——
 * 正文段落里键入 `[!note]` 不会凭空产生高亮块（必须先有引用块载体）。
 */
function matchCalloutInputRule(text: string, enter: boolean): InputRuleAction | null {
  const match = text.match(ALERT_INPUT_REGEX)
  if (!match || !matchLengthOk(match[0], text.length, enter)) return null
  return convertBlock('callout', match[0].length, {
    type: 'callout',
    alertType: match[1].toLowerCase() as IrAlertType
  })
}

function matchBulletListInputRule(text: string, enter: boolean): InputRuleAction | null {
  const match = text.match(UNORDERED_LIST_REGEX)
  if (!match || !matchLengthOk(match[0], text.length, enter)) return null
  const marker = match[0].trim()[0]
  const markerChar = /^[-*+]$/.test(marker) ? marker : undefined
  return convertBlock('bulletList', match[0].length, {
    type: 'listItem',
    listType: 'bullet',
    indent: getIndent(match[1]),
    markerChar
  })
}

function matchOrderedListInputRule(text: string, enter: boolean): InputRuleAction | null {
  const match = text.match(ORDERED_LIST_REGEX)
  if (!match || !matchLengthOk(match[0], text.length, enter)) return null
  return convertBlock('orderedList', match[0].length, {
    type: 'listItem',
    listType: 'ordered',
    indent: getIndent(match[1]),
    startNumber: Number(match[2])
  })
}

/**
 * 移植 CHECK_LIST_REGEX + listReplace('check')。
 * 注意实证：键入 `- [ ] x` 不会成为 checklist（bullet 已在 `- ` 键转换）；
 * 裸 `[ ] x` 才走此规则。`- [ ]` 形态仅在导入路径出现。
 */
function matchChecklistInputRule(text: string, enter: boolean): InputRuleAction | null {
  const match = text.match(CHECK_LIST_REGEX)
  if (!match || !matchLengthOk(match[0], text.length, enter)) return null
  const firstMatchChar = match[0].trim()[0]
  const markerChar = /^[-*+]$/.test(firstMatchChar) ? firstMatchChar : undefined
  return convertBlock('checklist', match[0].length, {
    type: 'listItem',
    listType: 'check',
    checked: /^x$/i.test(match[3] || ''),
    indent: getIndent(match[1]),
    markerChar
  })
}

/**
 * 移植 HR_TRANSFORMER 输入路径：markerStyle 恒为 null（输入规则新插入无标记来源，
 * 导出回退 `---`）；仅导入路径保留原文标记。行尾转换时若已是文档末块，
 * 段前插入而非替换当前行（对齐 playground，光标不被困死）。
 */
function matchHrInputRule(text: string, enter: boolean, env: InputRuleEnv): InputRuleAction | null {
  const match = text.match(HR_REGEX)
  if (!match || !matchLengthOk(match[0], text.length, enter)) return null
  return convertBlock('hr', match[0].length, {
    type: 'hr',
    insertBeforeInsteadOfReplace: !(env.hasNextBlock ?? false)
  })
}

/**
 * 移植 IMAGE_TRANSFORMER replace。
 * 实证：键入路径实际不可达——LINK 文本匹配在 `)` 键抢先转换，
 * 元素规则需要的尾随空格永远等不到；此实现为导入/粘贴语义完整性保留。
 */
function matchImageInputRule(text: string, enter: boolean): InputRuleAction | null {
  const match = text.match(IMAGE_BLOCK_REGEX)
  if (!match || !matchLengthOk(match[0], text.length, enter)) return null
  const [, altText, angleSrc, plainSrc, doubleTitle, singleTitle, attributes] = match
  const src = (angleSrc ?? plainSrc ?? '').trim()
  if (!src) return null
  const title = doubleTitle ?? singleTitle
  return convertBlock('image', match[0].length, {
    type: 'image',
    alt: altText || '',
    src,
    title,
    attrs: attributes,
    angleSrc: angleSrc !== undefined
  })
}

/**
 * 移植 CODE multiline transformer 的输入路径（regExpEnd.optional=true，实证可触发）。
 * 键入 ```+可选语言+空格，或 ```+ENTER 创建空代码块。
 */
function matchCodeFenceInputRule(text: string, enter: boolean): InputRuleAction | null {
  const match = text.match(CODE_START_REGEX)
  if (!match || !matchLengthOk(match[0], text.length, enter)) return null
  const fence = match[1] ? match[1].trim() : '```'
  const language = match[2] || undefined
  return convertBlock('codeFence', match[0].length, { type: 'codeBlock', language, fence })
}

/**
 * 移植 TABLE_TRANSFORMER replace 的输入路径。
 * 分隔行：前块是同列数表格时标记表头（接线层判定），否则该行消失；
 * 普通行：单元格 trim + `\\n`→`\n` + 递归行内解析（对齐 $createTableCell）。
 * 实证：尾随空格转换时 `|` 键不参与派发，多列表格交互键入实际畸形（首行后即落单元格）。
 */
function matchTableInputRule(text: string, enter: boolean): InputRuleAction | null {
  const match = text.match(TABLE_ROW_REGEX)
  if (!match || !matchLengthOk(match[0], text.length, enter)) return null

  if (isTableRowDividerInput(match[0].trimEnd())) {
    return convertBlock('table', match[0].length, { type: 'tableDivider' })
  }

  const inner = match[1]
  if (!inner) return null
  const row = inner.split('|').map((cellText) => {
    const trimmed = cellText.replace(/^[ \t]+|[ \t]+$/g, '').replace(/\\n/g, '\n')
    return parseInlineSegment(trimmed)
  })
  return convertBlock('table', match[0].length, { type: 'table', rows: [row] })
}

/**
 * 移植 FOOTNOTE_DEF_TRANSFORMER 输入路径。
 * 实证不可达（脚注引用在 `]` 键已即时转换）；为语义完整性保留实现。
 */
function matchFootnoteDefInputRule(text: string, enter: boolean, env: InputRuleEnv): InputRuleAction | null {
  const match = text.match(FOOTNOTE_DEF_PREFIX_RE)
  if (!match || !matchLengthOk(match[0], text.length, enter)) return null
  const id = match[1]
  if (!id) return null
  if (env.existingFootnoteDefIds && env.existingFootnoteDefIds.has(id)) return null
  const remainder = text.slice(match[0].length)
  return convertBlock('footnoteDef', match[0].length, {
    type: 'footnoteDef',
    footnoteId: id,
    content: parseInlineSegment(remainder)
  })
}

/** 元素级规则按 WORKBENCH_TRANSFORMERS 顺序求值（htmlTable/blockEquation 惰性除外） */
function matchElementInputRules(text: string, ctx: ElementEnv): InputRuleAction | null {
  // ENTER 派发只含 triggerOnEnter 规则（对齐 elementTransformersForEnter 过滤）
  const fireOnEnter = (id: InputRuleId): boolean =>
    INPUT_RULE_REGISTRY.find((entry) => entry.id === id)?.fireOnEnter === true
  const eligible = (id: InputRuleId): boolean => !ctx.enter || fireOnEnter(id)
  if (eligible('table')) {
    const table = matchTableInputRule(text, ctx.enter)
    if (table) return table
  }
  if (eligible('footnoteDef')) {
    const footnoteDef = matchFootnoteDefInputRule(text, ctx.enter, ctx.env)
    if (footnoteDef) return footnoteDef
  }
  if (eligible('checklist')) {
    const checklist = matchChecklistInputRule(text, ctx.enter)
    if (checklist) return checklist
  }
  if (eligible('hr')) {
    const hr = matchHrInputRule(text, ctx.enter, ctx.env)
    if (hr) return hr
  }
  if (eligible('image')) {
    const image = matchImageInputRule(text, ctx.enter)
    if (image) return image
  }
  if (eligible('heading')) {
    const heading = matchHeadingInputRule(text, ctx.enter)
    if (heading) return heading
  }
  if (eligible('quote')) {
    const quote = matchQuoteInputRule(text, ctx.enter)
    if (quote) return quote
  }
  if (eligible('bulletList')) {
    const bullet = matchBulletListInputRule(text, ctx.enter)
    if (bullet) return bullet
  }
  if (eligible('orderedList')) {
    const ordered = matchOrderedListInputRule(text, ctx.enter)
    if (ordered) return ordered
  }
  return null
}

// —————————————————————————————— text-match 规则实现 ——————————————————————————————

/**
 * 移植 INLINE_EQUATION_TRANSFORMER replace。
 * 实证：正则 ^(...) 双重锚定 → 只有整行恰为 `$...$` 才转换（行中 `$x$` 不转换）；
 * `$5 价格` 不含配对结尾 `$` 不转换；`$$` 空内容不转换；
 * `$ x$` 因第二交替支允许前导空格而转换（latex trim 后为 x——上游实证同形）。
 */
function matchInlineEquationInputRule(text: string): InputRuleAction | null {
  const match = text.match(INLINE_EQUATION_INPUT_RE)
  if (!match) return null
  const equation = match[0].slice(1, -1).trim()
  if (!equation) return null
  return {
    type: 'replaceInline',
    ruleId: 'inlineEquation',
    replacement: {
      deleteStart: 0,
      deleteEnd: match[0].length,
      insert: [{ kind: 'inlineEquation', latex: equation }]
    }
  }
}

/** 移植 FOOTNOTE_REF_TRANSFORMER：无行首锚定可段中触发；(?!:) 排除定义行意图（但对键入顺序无效，实证） */
function matchFootnoteRefInputRule(text: string): InputRuleAction | null {
  const match = text.match(FOOTNOTE_REF_INPUT_RE)
  if (!match) return null
  const id = match[1]
  if (!id) return null
  const start = match.index ?? 0
  return {
    type: 'replaceInline',
    ruleId: 'footnoteRef',
    replacement: {
      deleteStart: start,
      deleteEnd: start + match[0].length,
      insert: [{ kind: 'footnoteRef', id }]
    }
  }
}

function matchFileEmbedInputRule(text: string, env: InputRuleEnv): InputRuleAction | null {
  if (env.charAfterCaret !== undefined) return null
  const match = text.match(FILE_EMBED_LINE_RE)
  if (!match) return null
  const parsed = parseFileEmbedSyntax(match[1])
  if (!parsed) return null
  return convertBlock('fileEmbed', match[0].length, {
    type: 'fileEmbed',
    target: parsed.target,
    display: parsed.display,
    anchor: parsed.anchor,
    insertBeforeInsteadOfReplace: !(env.hasNextBlock ?? true)
  })
}

/**
 * 移植 WIKI_LINK_TRANSFORMER replace。
 * target 为 pipe 前 trim；pipe 后 trim 为空字符串时 display 归一为无别名
 * （`[[a|]]` 有损归一为 `[[a]]`——输入规则新产物，无原文保真义务）。
 */
function matchWikiLinkInputRule(text: string): InputRuleAction | null {
  const match = text.match(WIKI_LINK_INPUT_RE)
  if (!match) return null
  const inner = match[1]
  if (!inner) return null
  const pipeIndex = inner.indexOf('|')
  const target = (pipeIndex === -1 ? inner : inner.slice(0, pipeIndex)).trim()
  if (!target) return null
  const display = pipeIndex === -1 ? undefined : inner.slice(pipeIndex + 1).trim() || undefined
  const anchorSplit = target.split('#')
  const anchor = anchorSplit.length > 1 ? anchorSplit.slice(1).join('#') : undefined
  const start = match.index ?? 0
  return {
    type: 'replaceInline',
    ruleId: 'wikiLink',
    replacement: {
      deleteStart: start,
      deleteEnd: start + match[0].length,
      insert: [{ kind: 'wikiLink', target, display, anchor }]
    }
  }
}

/** 移植 SUPERSCRIPT/SUBSCRIPT transformer：match[1] 内容转为带对应格式的文本节点 */
function matchScriptInputRule(text: string, kind: 'sup' | 'sub'): InputRuleAction | null {
  const regex = kind === 'sup' ? SUPERSCRIPT_INPUT_RE : SUBSCRIPT_INPUT_RE
  const match = text.match(regex)
  if (!match) return null
  const content = match[1]
  if (!content) return null
  const start = match.index ?? 0
  return {
    type: 'replaceInline',
    ruleId: kind,
    replacement: {
      deleteStart: start,
      deleteEnd: start + match[0].length,
      insert: [{ kind, text: content }]
    }
  }
}

/** 移植 unescapeLinkPrefix：code span 原文不动，其余 unescape */
function unescapeLinkPrefix(text: string): string {
  let output = ''
  let previous = 0
  for (const span of scanCodeSpans(text)) {
    output += unescapeText(text.slice(previous, span.startIndex)) + text.slice(span.startIndex, span.endIndex)
    previous = span.endIndex
  }
  return output + unescapeText(text.slice(previous))
}

/**
 * 移植 LINK.replace（WORKBENCH_LINK_TRANSFORMER 变体）：
 * - 链接内/转义位置不转换；
 * - url/title 经 unescapeText；本地文件链接经 normalizeWorkbenchLocalFileLink 归一 `./`；
 * - 标签文本内平衡 `[` 恢复：外溢前缀 `[`+unescape 后作为链接外文本保留
 *   （对齐 getLinkLabelOpener 的 outsideLinkText 机制）。
 * 链接文本本身不递归解析行内（对齐现状：LINK.replace 创建纯文本子节点，
 * 随后的格式转换由后续按键自行触发）。
 */
function matchLinkInputRule(text: string): InputRuleAction | null {
  const match = text.match(LINK_INPUT_RE)
  if (!match) return null
  const startIndex = match.index ?? 0
  const linkText = match[1]
  if (
    isEscaped(text, startIndex) ||
    isEscaped(text, startIndex + 1 + linkText.length)
  ) {
    return null
  }

  const pointyLinkUrl = match[2]
  const rawLinkUrl = match[3]
  const quotedTitle = match[4]
  const apostrophedTitle = match[5]
  const parenthesizedTitle = match[6]
  const linkUrl = unescapeText(pointyLinkUrl ?? rawLinkUrl ?? '')
  const rawLinkTitle = quotedTitle ?? apostrophedTitle ?? parenthesizedTitle
  const linkTitle = rawLinkTitle != null ? unescapeText(rawLinkTitle) : undefined
  const localTarget = normalizeWorkbenchLocalFileLink(linkUrl)
  const url = localTarget ?? linkUrl

  const openBracketIndex = getLinkLabelOpener(linkText)
  if (openBracketIndex === null) return null
  let parsedLinkText = linkText
  let outsideLinkText = ''
  if (openBracketIndex !== -1) {
    outsideLinkText = '[' + unescapeLinkPrefix(linkText.slice(0, openBracketIndex))
    parsedLinkText = linkText.slice(openBracketIndex + 1)
  }

  const insert: IrInline[] = []
  if (outsideLinkText) {
    insert.push({ kind: 'text', text: outsideLinkText, marks: [] })
  }
  insert.push({
    kind: 'link',
    text: parsedLinkText.length > 0 ? [{ kind: 'text', text: parsedLinkText, marks: [] }] : [],
    url,
    title: linkTitle
  })

  return {
    type: 'replaceInline',
    ruleId: 'link',
    replacement: {
      deleteStart: startIndex,
      deleteEnd: startIndex + match[0].length,
      insert
    }
  }
}

/** 移植 CITATION_TRANSFORMER：inner 须含合法 citekey，否则按普通方括号文本（replace 不转换） */
function matchCitationInputRule(text: string): InputRuleAction | null {
  const match = text.match(CITATION_INPUT_RE)
  if (!match) return null
  const inner = match[0].slice(1, -1)
  if (!isCitationInner(inner)) return null
  const start = match.index ?? 0
  return {
    type: 'replaceInline',
    ruleId: 'citation',
    replacement: {
      deleteStart: start,
      deleteEnd: start + match[0].length,
      insert: [{ kind: 'citation', raw: match[0] }]
    }
  }
}

/** 移植 COMMENT_TRANSFORMER：含定界符 verbatim 回写 */
function matchCommentInputRule(text: string): InputRuleAction | null {
  const match = text.match(COMMENT_INPUT_RE)
  if (!match) return null
  const start = match.index ?? 0
  return {
    type: 'replaceInline',
    ruleId: 'comment',
    replacement: {
      deleteStart: start,
      deleteEnd: start + match[0].length,
      insert: [{ kind: 'comment', raw: match[0] }]
    }
  }
}

// —————————————————————————————— text-format 规则实现（移植 $runTextFormatTransformers 扫描算法） ——————————————————————————————

const PUNCTUATION_OR_SPACE = /[!-/:-@[-`{-~\s]/

interface TextFormatRuleDef {
  ruleId: InputRuleId
  tag: string
  formats: FormatInstruction['formats']
  intraword: boolean
}

/**
 * 注册顺序 = TEXT_FORMAT_TRANSFORMERS 数组序（同触发字符时先注册先评估）。
 * 触发键 = tag 末字符（indexBy 语义）。
 */
const TEXT_FORMAT_RULES: readonly TextFormatRuleDef[] = [
  { ruleId: 'inlineCodeFormat', tag: '`', formats: ['code'], intraword: true },
  { ruleId: 'boldItalicStar', tag: '***', formats: ['bold', 'italic'], intraword: true },
  { ruleId: 'boldItalicUnderscore', tag: '___', formats: ['bold', 'italic'], intraword: false },
  { ruleId: 'boldStar', tag: '**', formats: ['bold'], intraword: true },
  { ruleId: 'boldUnderscore', tag: '__', formats: ['bold'], intraword: false },
  { ruleId: 'highlightFormat', tag: '==', formats: ['highlight'], intraword: true },
  { ruleId: 'italicStar', tag: '*', formats: ['italic'], intraword: true },
  { ruleId: 'italicUnderscore', tag: '_', formats: ['italic'], intraword: false },
  { ruleId: 'strikeFormat', tag: '~~', formats: ['strikethrough'], intraword: true }
] as const

function isEqualSubString(stringA: string, aStart: number, stringB: string, bStart: number, length: number): boolean {
  for (let i = 0; i < length; i++) {
    if (stringA[aStart + i] !== stringB[bStart + i]) return false
  }
  return true
}

/** 移植 getOpenTagStartIndex：从 closeTagStartIndex 反向扫描开标签，开标签后紧邻空格则无效 */
function getOpenTagStartIndex(text: string, maxIndex: number, tag: string): number {
  const tagLength = tag.length
  for (let i = maxIndex; i >= tagLength; i--) {
    const startIndex = i - tagLength
    if (isEqualSubString(text, startIndex, tag, 0, tagLength) && text[startIndex + tagLength] !== ' ') {
      return startIndex
    }
  }
  return -1
}

/** 移植 $isInsideUnclosedCodeSpan：开标签前未闭合反引号（奇数个）则格式化失效 */
function isInsideUnclosedCodeSpan(text: string, offset: number): boolean {
  let backtickCount = 0
  for (let i = 0; i < offset; i++) {
    if (text[i] === '`') backtickCount++
  }
  return backtickCount % 2 !== 0
}

/**
 * 移植 $runTextFormatTransformers（单文本节点平坦模型）。
 * 跨节点反向扫描、行内代码兄弟节点跳过属编辑器接线层职责；
 * 平坦模型已覆盖实证语料的全部行为。
 */
function matchTextFormatInputRules(
  text: string,
  env: InputRuleEnv
): InputRuleAction | null {
  if (text.length === 0) return null
  const closeTagEndIndex = text.length - 1
  const closeChar = text[closeTagEndIndex]

  for (const rule of TEXT_FORMAT_RULES) {
    const { tag } = rule
    if (tag[tag.length - 1] !== closeChar) continue
    const tagLength = tag.length
    const closeTagStartIndex = closeTagEndIndex - tagLength + 1
    if (closeTagStartIndex < 0) continue

    if (tagLength > 1) {
      if (!isEqualSubString(text, closeTagStartIndex, tag, 0, tagLength)) continue
    }

    // 闭合标签前是空格 → 取消（`**x ` 不转换）
    if (text[closeTagStartIndex - 1] === ' ') continue

    // intraword 关闭的规则（下划线族）：闭合标签后紧邻非常规字符则不转换
    const afterCloseTagChar = env.charAfterCaret
    if (rule.intraword === false && afterCloseTagChar && !PUNCTUATION_OR_SPACE.test(afterCloseTagChar)) {
      continue
    }

    const openTagStartIndex = getOpenTagStartIndex(text, closeTagStartIndex, tag)
    if (openTagStartIndex < 0) continue

    // 开合标签间无内容（`****`）
    if (openTagStartIndex + tagLength === closeTagStartIndex) continue

    // 长标签重复字符守卫：`***x***` 不允许按 `**`+`*` 拆解（开标签前是同字符）
    if (openTagStartIndex > 0 && text[openTagStartIndex - 1] === closeChar) continue

    // intraword 关闭的规则：开标签前紧邻非常规字符则不转换
    const beforeOpenTagChar = text[openTagStartIndex - 1]
    if (rule.intraword === false && beforeOpenTagChar && !PUNCTUATION_OR_SPACE.test(beforeOpenTagChar)) {
      continue
    }

    // CommonMark：code span 优先于其他行内格式（非 code 格式遇未闭合反引号失效）
    if (!rule.formats.includes('code') && isInsideUnclosedCodeSpan(text, openTagStartIndex)) {
      continue
    }

    return {
      type: 'applyFormat',
      ruleId: rule.ruleId,
      format: {
        openFrom: openTagStartIndex,
        openTo: openTagStartIndex + tagLength,
        closeFrom: closeTagStartIndex,
        closeTo: closeTagEndIndex + 1,
        formats: [...rule.formats]
      }
    }
  }

  return null
}

// —————————————————————————————— 公共派发 API ——————————————————————————————

export interface MatchInputRuleInput {
  /** 光标截断后的行文本（$ 截断语义：text 本身即以光标为结尾） */
  text: string
  /** 触发：type=键入字符（typedChar 必填），enter=回车 */
  trigger: 'type' | 'enter'
  /** 键入字符（type 时必填；element/multiline 规则仅空格可触发） */
  typedChar?: string
}

function normalizeEnv(env?: InputRuleEnv | InputRuleContext): InputRuleEnv {
  if (!env) return {}
  if (typeof env === 'string') return { context: env }
  return env
}

/**
 * 单次输入规则评估（复刻上游 $transform 派发序）：
 * element > multiline > textMatch > textFormat，类别内按注册表顺序，首命中即返回。
 *
 * - 代码块/行内代码上下文：全部规则不触发。
 * - element/multiline：elementEligible=false（引用/列表/表格内嵌套）时不评估；
 *   键入触发仅空格；ENTER 仅 fireOnEnter 规则。
 * - textMatch：typedChar 必须等于规则 trigger。
 * - textFormat：registerMarkdownShortcuts 的派发不看 trigger（末字符即派发键），
 *   但等价于按 closeChar 索引规则组。
 *
 * 惰性规则（blockEquation/bareLink/htmlTable）注册在案但永远返回 null（实证不可达）。
 */
export function matchInputRules(
  input: MatchInputRuleInput,
  envInput?: InputRuleEnv | InputRuleContext
): InputRuleAction | null {
  const env = normalizeEnv(envInput)
  const context = env.context ?? 'normal'
  if (context === 'codeBlock' || context === 'inlineCode') return null

  const text = input.text
  const enter = input.trigger === 'enter'

  if (enter) {
    // callout 专属门槛：引用块内元素规则整体关闭，但 `[!TYPE]` 恰是引用块内的
    // 合法键入转换（GFM alert 载体即引用块），独立于 elementEligible 先行求值。
    if ((env.calloutEligible ?? false) === true) {
      const callout = matchCalloutInputRule(text, true)
      if (callout) return callout
    }
    if (!(env.elementEligible ?? true)) return matchInlineTail(text, env)
    const element = matchElementInputRules(text, { enter: true, env })
    if (element) return element
    const codeFence = matchCodeFenceInputRule(text, true)
    if (codeFence) return codeFence
    return null
  }

  const typedChar = input.typedChar
  if (!typedChar) return null

  // callout 键入路径（空格触发）同样走专属门槛
  if (typedChar === ' ' && (env.calloutEligible ?? false) === true) {
    const callout = matchCalloutInputRule(text, false)
    if (callout) return callout
  }

  // element + multiline：仅空格键入可触发，且需元素门槛
  if (typedChar === ' ' && (env.elementEligible ?? true)) {
    const element = matchElementInputRules(text, { enter: false, env })
    if (element) return element
    const codeFence = matchCodeFenceInputRule(text, false)
    if (codeFence) return codeFence
  }

  return matchInlineTail(text, env, typedChar)
}

/** textMatch > textFormat 的键入派发尾段（元素门槛不影响行内规则） */
function matchInlineTail(text: string, env: InputRuleEnv, typedChar?: string): InputRuleAction | null {
  if (typedChar === undefined) return null

  if (typedChar === '$') {
    const equation = matchInlineEquationInputRule(text)
    if (equation) return equation
  }
  if (typedChar === ']') {
    if (env.elementEligible ?? true) {
      const fileEmbed = matchFileEmbedInputRule(text, env)
      if (fileEmbed) return fileEmbed
    }
    const footnoteRef = matchFootnoteRefInputRule(text)
    if (footnoteRef) return footnoteRef
    const wikiLink = matchWikiLinkInputRule(text)
    if (wikiLink) return wikiLink
    const citation = matchCitationInputRule(text)
    if (citation) return citation
  }
  if (typedChar === '>') {
    const sup = matchScriptInputRule(text, 'sup')
    if (sup) return sup
    const sub = matchScriptInputRule(text, 'sub')
    if (sub) return sub
    const comment = matchCommentInputRule(text)
    if (comment) return comment
  }
  if (typedChar === ')') {
    const link = matchLinkInputRule(text)
    if (link) return link
  }

  return matchTextFormatInputRules(text, env)
}

/**
 * 便捷签名：单规则直接评估（测试与调试用）。
 * 语义与 matchInputRules 一致（跳过惰性规则直接返回 null）。
 */
export function matchInputRule(
  ruleId: InputRuleId,
  lineTextBeforeCursor: string,
  input: { trigger: 'type' | 'enter'; typedChar?: string },
  envInput?: InputRuleEnv | InputRuleContext
): InputRuleAction | null {
  const env = normalizeEnv(envInput)
  const context = env.context ?? 'normal'
  if (context === 'codeBlock' || context === 'inlineCode') return null

  const spec = INPUT_RULE_REGISTRY.find((entry) => entry.id === ruleId)
  if (!spec || spec.inert) return null

  const text = lineTextBeforeCursor
  const enter = input.trigger === 'enter'

  switch (spec.category) {
    case 'element': {
      // callout 走专属门槛（引用块内合法），其余元素规则走 elementEligible
      if (ruleId === 'callout') {
        if (!(env.calloutEligible ?? false)) return null
      } else if (!(env.elementEligible ?? true)) {
        return null
      }
      if (enter) {
        if (!spec.fireOnEnter) return null
      } else if (input.typedChar !== ' ') {
        return null
      }
      switch (ruleId) {
        case 'table':
          return matchTableInputRule(text, enter)
        case 'footnoteDef':
          return matchFootnoteDefInputRule(text, enter, env)
        case 'checklist':
          return matchChecklistInputRule(text, enter)
        case 'hr':
          return matchHrInputRule(text, enter, env)
        case 'image':
          return matchImageInputRule(text, enter)
        case 'heading':
          return matchHeadingInputRule(text, enter)
        case 'quote':
          return matchQuoteInputRule(text, enter)
        case 'callout':
          return matchCalloutInputRule(text, enter)
        case 'bulletList':
          return matchBulletListInputRule(text, enter)
        case 'orderedList':
          return matchOrderedListInputRule(text, enter)
        default:
          return null
      }
    }
    case 'multiline': {
      if (!(env.elementEligible ?? true)) return null
      if (ruleId !== 'codeFence') return null
      if (!enter && input.typedChar !== ' ') return null
      return matchCodeFenceInputRule(text, enter)
    }
    case 'textMatch': {
      if (enter || input.typedChar !== spec.trigger) return null
      switch (ruleId) {
        case 'inlineEquation':
          return matchInlineEquationInputRule(text)
        case 'footnoteRef':
          return matchFootnoteRefInputRule(text)
        case 'fileEmbed':
          return (env.elementEligible ?? true) ? matchFileEmbedInputRule(text, env) : null
        case 'wikiLink':
          return matchWikiLinkInputRule(text)
        case 'sup':
          return matchScriptInputRule(text, 'sup')
        case 'sub':
          return matchScriptInputRule(text, 'sub')
        case 'link':
          return matchLinkInputRule(text)
        case 'citation':
          return matchCitationInputRule(text)
        case 'comment':
          return matchCommentInputRule(text)
        default:
          return null
      }
    }
    case 'textFormat': {
      if (enter) return null
      const rule = TEXT_FORMAT_RULES.find((entry) => entry.ruleId === ruleId)
      if (!rule || input.typedChar !== rule.tag[rule.tag.length - 1]) return null
      return matchSingleTextFormatRule(rule, text, env)
    }
    default:
      return null
  }
}

/** 单格式规则直评（matchInputRule 便捷路径复用同一套守卫） */
function matchSingleTextFormatRule(
  rule: TextFormatRuleDef,
  text: string,
  env: InputRuleEnv
): InputRuleAction | null {
  if (text.length === 0) return null
  const closeTagEndIndex = text.length - 1
  const closeChar = text[closeTagEndIndex]
  const { tag } = rule
  if (tag[tag.length - 1] !== closeChar) return null
  const tagLength = tag.length
  const closeTagStartIndex = closeTagEndIndex - tagLength + 1
  if (closeTagStartIndex < 0) return null
  if (tagLength > 1 && !isEqualSubString(text, closeTagStartIndex, tag, 0, tagLength)) return null
  if (text[closeTagStartIndex - 1] === ' ') return null

  const afterCloseTagChar = env.charAfterCaret
  if (rule.intraword === false && afterCloseTagChar && !PUNCTUATION_OR_SPACE.test(afterCloseTagChar)) return null

  const openTagStartIndex = getOpenTagStartIndex(text, closeTagStartIndex, tag)
  if (openTagStartIndex < 0) return null
  if (openTagStartIndex + tagLength === closeTagStartIndex) return null
  if (openTagStartIndex > 0 && text[openTagStartIndex - 1] === closeChar) return null

  const beforeOpenTagChar = text[openTagStartIndex - 1]
  if (rule.intraword === false && beforeOpenTagChar && !PUNCTUATION_OR_SPACE.test(beforeOpenTagChar)) return null
  if (!rule.formats.includes('code') && isInsideUnclosedCodeSpan(text, openTagStartIndex)) return null

  return {
    type: 'applyFormat',
    ruleId: rule.ruleId,
    format: {
      openFrom: openTagStartIndex,
      openTo: openTagStartIndex + tagLength,
      closeFrom: closeTagStartIndex,
      closeTo: closeTagEndIndex + 1,
      formats: [...rule.formats]
    }
  }
}
