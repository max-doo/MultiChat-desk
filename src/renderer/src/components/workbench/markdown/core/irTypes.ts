/**
 * Markdown 中间表示（IR）类型契约。
 *
 * 设计约束：
 * - IR 不知道 ProseMirror / BlockNote 的存在，纯数据 + 纯函数。
 * - 每个 IrBlock 的 rawText 是 body 原文的逐字节切片（不含行尾换行）；
 *   gapBefore 是「前一块 rawText 结束」到「本块 rawText 开始」之间的全部原样字节
 *   （含前块行尾 EOL、块间空行及其 EOL）。首块 gapBefore 含文档头部前导空白。
 * - 不变量：按序 concat(gapBefore + rawText) + trailingGap === body（逐字节）。
 * - 嵌套结构（listItem children）只作语义负载；
 *   children 的 byteStart/byteEnd/rawText 是父块范围内的参考信息，
 *   拼接铁律只对顶层 IrBlock[] 成立。
 */

// —— 行内内容 ——

/** 行内格式标记。行内代码不走 mark，走 inlineCode 原子；underline 无 markdown 语法，仅编辑器内部态 */
export type IrMark = 'bold' | 'italic' | 'strike' | 'underline' | 'highlight'

export interface IrTextInline {
  kind: 'text'
  text: string
  marks: IrMark[]
}

export interface IrHardBreakInline {
  kind: 'hardBreak'
  /** spaces=行尾两空格以上；backslash=行尾 `\`；soft=裸换行（导出无前导标记） */
  style: 'spaces' | 'backslash' | 'soft'
  /** 原样行尾标记（spaces 时为实际空格串，可能超过 2 个；未提供时导出回退为两空格 / `\`） */
  marker?: string
}

export interface IrLinkInline {
  kind: 'link'
  /** 链接文本的行内内容（递归解析，LinkNode 内部 text 按普通行内处理） */
  text: IrInline[]
  /** 归一化后的 url（本地文件链接经 normalizeWorkbenchLocalFileLink 加 ./ 前缀，与节点态一致） */
  url: string
  title?: string
  /** 裸链（AutoLink）：导入即识别为 bare 的 https?/www 链接 */
  bare?: boolean
}

export interface IrInlineCodeInline {
  kind: 'inlineCode'
  /** 代码原文（反引号围栏内部，不含围栏；一字节未动） */
  text: string
}

export interface IrInlineEquationInline {
  kind: 'inlineEquation'
  /** LaTeX 原文（导入时 trim） */
  latex: string
}

export interface IrScriptInline {
  kind: 'sup' | 'sub'
  text: string
}

export interface IrFootnoteRefInline {
  kind: 'footnoteRef'
  id: string
}

export interface IrWikiLinkInline {
  kind: 'wikiLink'
  /** 完整目标原文（含 #anchor，逐字回写依据） */
  target: string
  /** 显式显示名；undefined 表示无 `|display` 别名 */
  display?: string
  /** target 中 # 之后的锚点部分（信息性冗余字段，序列化不使用） */
  anchor?: string
}

export interface IrCitationInline {
  kind: 'citation'
  /** 含方括号的 verbatim 原文（如 `[see @a; @b, p. 3]`），逐字节回写 */
  raw: string
}

export interface IrCommentInline {
  kind: 'comment'
  /** 含定界符的 verbatim 原文（如 `<!-- x -->`），逐字节回写 */
  raw: string
}

/**
 * 行内图片形态（仅数据完备性保留：图片语法独占行时是 image 块；
 * 行内混排的 `![alt](src)` 在上游模型中无独立语义，按文本导出转义处理）
 */
export interface IrImgInline {
  kind: 'img'
  alt: string
  src: string
  title?: string
  angleSrc?: boolean
  attrs?: string
}

export type IrInline =
  | IrTextInline
  | IrHardBreakInline
  | IrLinkInline
  | IrInlineCodeInline
  | IrInlineEquationInline
  | IrScriptInline
  | IrFootnoteRefInline
  | IrWikiLinkInline
  | IrCitationInline
  | IrCommentInline
  | IrImgInline

// —— 块级内容 ——

/** 公共原文锚：rawText 为 body 逐字节切片（不含任何行尾 EOL），byteStart/byteEnd 相对 body 的字符偏移 */
export interface IrBlockBase {
  byteStart: number
  byteEnd: number
  rawText: string
  gapBefore: string
}

export interface IrParagraphBlock extends IrBlockBase {
  kind: 'paragraph'
  content: IrInline[]
}

export interface IrHeadingBlock extends IrBlockBase {
  kind: 'heading'
  level: number
  content: IrInline[]
}

export interface IrQuoteBlock extends IrBlockBase {
  kind: 'quote'
  /**
   * 扁平行内容（上游实证模型：引用无结构嵌套，`> >` 前缀按字面文本保留）；
   * 行间用 hardBreak inline 分隔；导出归一为逐行 `> ` 前缀
   */
  content: IrInline[]
}

/** GFM alert / 飞书高亮块类型（逐字对齐 GitHub 五种；序列化统一大写） */
export type IrAlertType = 'note' | 'tip' | 'important' | 'warning' | 'caution'

export interface IrCalloutBlock extends IrBlockBase {
  kind: 'callout'
  alertType: IrAlertType
  /**
   * 与 quote 同构的扁平行内容；行间用 hardBreak inline 分隔；
   * 导出归一为 `> [!TYPE]` 独占首行 + 逐行 `> ` 前缀（GFM alert 形态）
   */
  content: IrInline[]
}

export interface IrCodeBlock extends IrBlockBase {
  kind: 'codeBlock'
  /** 语言（info 串第一个词）；无语言时为 undefined */
  language?: string
  /** info 字符串其余部分（元数据），仅在有语言时存在；导出以 ` ` 拼接 */
  meta?: string
  /** 代码原文（围栏内部逐字节，去除围栏缩进后） */
  codeText: string
  /** 实际围栏串（``` 或更长），导出优先用原文长度；新块缺省 ``` */
  fence?: string
}

export type IrListType = 'bullet' | 'ordered' | 'check'

export interface IrListItemBlock extends IrBlockBase {
  kind: 'listItem'
  listType: IrListType
  /** checklist 勾选态；非 check 列表为 undefined */
  checked?: boolean
  /** 原始标记字符（`-`/`*`/`+`）；checklist 取其前缀 bullet；导出归一为同层最后一项的标记 */
  markerChar?: string
  /** 有序列表起始序号（仅顶层首项有意义；编号在导出时按 startNumber+index 递增） */
  startNumber?: number
  content: IrInline[]
  /** 嵌套子项（语义参考；其字节范围在父块 rawText 内部） */
  children: IrListItemBlock[]
}

export interface IrTableBlock extends IrBlockBase {
  kind: 'table'
  /** 行 → 单元格 → inline 序列；分隔行不进 rows，仅转化为 rowHeader 标记 */
  rows: IrInline[][][]
  /** 与 rows 平行：该行是否为表头（源中其后跟过分隔行） */
  rowHeader: boolean[]
}

export interface IrImageBlock extends IrBlockBase {
  kind: 'image'
  alt: string
  src: string
  title?: string
  /** 源文本是否使用 `<...>` 尖括号路径形态（信息性；导出规则：有 title 且含空格才恢复尖括号） */
  angleSrc?: boolean
  /** Pandoc 属性串原文（含花括号，如 `{#fig-1 width=50%}`），原样回写 */
  attrs?: string
}

export interface IrEquationBlock extends IrBlockBase {
  kind: 'equationBlock'
  latex: string
}

export interface IrFootnoteDefBlock extends IrBlockBase {
  kind: 'footnoteDef'
  footnoteId: string
  content: IrInline[]
}

export interface IrHrBlock extends IrBlockBase {
  kind: 'hr'
  /** 原文标记；输入规则新插入的块为 undefined，导出回退 `---` */
  hrMarker?: '---' | '***' | '___'
}

export interface IrHtmlTableBlock extends IrBlockBase {
  kind: 'htmlTable'
  /** 多行 HTML 原文（EOL 归一为 LF），verbatim 回写 */
  html: string
}

export interface IrFileEmbedBlock extends IrBlockBase {
  kind: 'fileEmbed'
  /** 引用目标原文（可含路径与 `#L10-L45` 行范围） */
  target: string
  /** 可选显示别名（`|display` 之后） */
  display?: string
  /** `#` 之后的锚点片段（如 `L10-L45`，信息性字段） */
  anchor?: string
}

export type IrBlock =
  | IrParagraphBlock
  | IrHeadingBlock
  | IrQuoteBlock
  | IrCalloutBlock
  | IrCodeBlock
  | IrListItemBlock
  | IrTableBlock
  | IrImageBlock
  | IrEquationBlock
  | IrFootnoteDefBlock
  | IrHrBlock
  | IrHtmlTableBlock
  | IrFileEmbedBlock

/** parseMarkdownToIr 的返回形态 */
export interface IrParseResult {
  blocks: IrBlock[]
  /** 最后一块 rawText 之后到 body 结尾的全部原样字节（含末行 EOL 与尾部空行） */
  trailingGap: string
}
