/**
 * Markdown 即时输入转换接线 —— core/inputRuleLogic 纯逻辑层 → ProseMirror/tiptap 桥。
 *
 * 通道决策：
 * - 键入路径用 handleTextInput（pre-insertion）**命中项目规则才接管**：
 *   先手动插入字符（tr.insertText，单事务第一步），再按插入后文本评估项目规则。
 *   命中即同事务完成转换并 dispatch（return true）；未命中则丢弃事务 return false
 *   放行——字符经 PM 默认 insertText 落盘，语义与手动插入等价。
 *   放行是硬需求而非可选优化：PM 插件按 priority 短路（本扩展 1000 在最前），
 *   全字符接管曾让 `/`、`[[`、`@` 永远到不了 BN SuggestionMenu 的 handleTextInput
 *   （其触发符捕获依赖同一通道），slash 菜单/双链 typeahead 全灭。
 *   放行后活跃的 tiptap 原生 mark 输入规则（bold/italic/strike/code）
 *   语义与项目规则等价，且项目规则命中时优先评估先行消费，
 *   原生规则只在项目规则未命中的边缘形态介入，残留差异可接受；
 *   原生块级规则实证已全部失活（disableExtensions + spec override）。
 * - ENTER 路径用 handleKeyDown（key === 'Enter'、无修饰键、塌陷光标）：
 *   命中即 preventDefault 语义（返回 true 消费事件），在原文本上评估后转换。
 * - appendTransaction 方案被否决：matchLengthOk 的 caretLen 语义以「含键入字符的
 *   行文本」为准，pre-insertion 模拟在空格收尾规则的边界情形存在微妙偏差；
 *   先插后转（同事务）使文本数学天然正确，且避免双事务的 undo 噪音。
 *
 * 平坦模型：
 * - 光标宿主 = 光标所在文本节点（nodeBefore 起点 + textLength 覆盖 caret）；
 *   text 取宿主节点 [起点, caret) 段（$ 截断语义）。
 * - 指令偏移全部为宿主节点相对——原子 inline/lineBreak 不在文本节点内，偏移直映 PM 位置。
 * - elementEligible：根级直接子块（blockContainer 父为 blockGroup）+ caret 在块内
 *   首个文本节点内 + 块类型不在排除清单（quote/三类列表项）。
 * - 代码块/行内代码上下文：宿主或祖先链命中即整体不评估。
 * - inert 规则（htmlTable/blockEquation/bareLink）不在接线范围。
 *
 * 执行映射（单事务内完成，meta mcInputRule 标记供诊断）：
 * - convertBlock：先删被规则消耗的行首前缀（offsets 直接命中 PM 坐标，
 *   因模拟文本恰为插入后宿主文本的前缀），再按目标类型分两类——
 *   内容兼容型（heading/quote/list/checklist/footnoteDef/codeFence）setNodeMarkup 保内容迁移；
 *   结构重组型（hr/image/table）blockToNode 新建 blockContainer 整体替换原容器。
 * - replaceInline：删除 [deleteStart,deleteEnd) + tr.replace(sliceOf(inlineFragment))，
 *   片段经 scratch blockContainer JSON → blockToNode → 逐层下钻取最内 inline 序列。
 * - applyFormat：同 tr 原坐标先删 close 再删 open，内容经 irInlinesToBn 走样式通道
 *   （code 格式产物为 `code` style mark，其余加对应 style）。
 */
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection, Selection } from '@tiptap/pm/state'
import { Slice, Fragment } from '@tiptap/pm/model'
import { blockToNode } from '@blocknote/core'
import {
  matchInputRules,
  type ConvertBlockSpec,
  type InputRuleAction,
  type InputRuleContext
} from '../core/inputRuleLogic'
import { irInlinesToBn } from '../core/irBlockNote'
import type { IrMark } from '../core/irTypes'

/** 诊断/测试 meta 键：输入规则执行的事务标记 */
export const MC_INPUT_RULE_META = 'mcInputRule'

/** elementEligible 排除清单（引用/列表内不做元素级转换） */
const ELEMENT_INELIGIBLE_TYPES = new Set(['quote', 'bulletListItem', 'numberedListItem', 'checkListItem'])

// —————————————————————————————— 最小结构化类型（与 harness 风格一致，不依赖 pm 包类型） ——————————————————————————————

interface PmNode {
  type: { name: string }
  attrs: Record<string, unknown>
  nodeSize: number
  isText: boolean
  isTextblock: boolean
  isLeaf?: boolean
  text?: string
  marks?: ReadonlyArray<{ type: { name: string } }>
  content: Fragment
  childCount: number
  child: (index: number) => PmNode
  descendants: (cb: (node: PmNode, pos: number) => boolean | void) => void
  resolve: (pos: number) => PmResolvedPos
}

interface PmResolvedPos {
  depth: number
  pos: number
  parent: PmNode
  parentOffset: number
  nodeBefore: PmNode | null
  node: (depth?: number) => PmNode
  index: (depth?: number) => number
  start: (depth?: number) => number
  end: (depth?: number) => number
  before: (depth?: number) => number
  after: (depth?: number) => number
}

interface PmTr {
  doc: PmNode
  insertText: (text: string, from?: number, to?: number) => PmTr
  delete: (from: number, to: number) => PmTr
  insert: (pos: number, node: unknown) => PmTr
  replace: (from: number, to: number, slice?: unknown) => PmTr
  replaceWith: (from: number, to: number, node: unknown) => PmTr
  setNodeMarkup: (pos: number, type?: unknown, attrs?: Record<string, unknown>) => PmTr
  setSelection: (sel: unknown) => PmTr
  setStoredMarks: (marks: unknown[] | null) => PmTr
  setMeta: (key: string, value: unknown) => PmTr
  scrollIntoView: () => PmTr
}

interface SchemaWithNodes {
  nodes: Record<string, unknown>
}

interface EditorViewLike {
  state: {
    doc: PmNode
    selection: { from: number; to: number; empty: boolean }
    tr: PmTr
    schema: unknown
  }
  dispatch: (tr: PmTr) => void
}

// —————————————————————————————— 光标上下文采集（平坦模型） ——————————————————————————————

export interface CaretRuleContext {
  /** 宿主文本节点在文档中的起点（PM 位置） */
  hostPos: number
  /** 光标截断的宿主行文本（含刚键入的字符） */
  text: string
  /** 光标宿主的内容节点（paragraph/heading 等）与其位置 */
  contentNode: PmNode
  contentPos: number
  /** 内容节点的 blockContainer 父与其位置 */
  containerPos: number
  containerParentIsGroup: boolean
  /** 光标后一个字符（宿主节点内；行尾/跨节点为 undefined） */
  charAfterCaret?: string
  context: InputRuleContext
  elementEligible: boolean
  /** 引用块内首个文本节点门槛（GFM alert `[!TYPE]` 键入转换的专属判定，见采集函数注释） */
  calloutEligible: boolean
  hasNextBlock: boolean
}

/**
 * 采集光标上下文；光标不在文本节点内（块边界/原子旁）或跨节点时返回 null（不评估输入规则）。
 * caretInHostEnd 语义：caret == hostEnd 归属前一节点（行尾键入的主路径）。
 */
export function caretRuleContext(doc: PmNode, from: number): CaretRuleContext | null {
  const $from = doc.resolve(from)
  const parent = $from.parent
  if (!parent.isTextblock) return null

  // 宿主文本节点：最后一个满足 start < caret <= end 的 text 子节点
  const parentStart = $from.start()
  let hostPos = -1
  let hostText = ''
  let hostEnd = -1
  let hostMarks: ReadonlyArray<{ type: { name: string } }> = []
  let offset = parentStart
  for (let i = 0; i < parent.childCount; i++) {
    const child = parent.child(i)
    const childStart = offset
    const childEnd = offset + child.nodeSize
    if (child.isText && typeof child.text === 'string') {
      if (from > childStart && from <= childEnd) {
        hostPos = childStart
        hostText = child.text
        hostEnd = childEnd
        hostMarks = child.marks ?? []
      }
    }
    offset = childEnd
  }
  if (hostPos < 0) return null

  // 内容节点与容器链：从光标深度向上找 blockContainer 直接子级
  let contentNode: PmNode | null = null
  let contentPos = -1
  let containerPos = -1
  let containerParentIsGroup = false
  // 嵌套标记：光标容器之上仍存在 blockContainer 祖先（列表/引用嵌套子块）——
  // elementEligible 要求根级直接子块，嵌套结构内不做元素级转换。
  let hasAncestorContainer = false
  let childDepth = $from.depth
  for (let depth = $from.depth; depth >= 1; depth--) {
    const node = $from.node(depth)
    if (node.type.name === 'blockContainer') {
      if (containerPos >= 0) {
        // 已找到光标容器后又遇上层容器——嵌套结构
        hasAncestorContainer = true
        continue
      }
      containerPos = $from.before(depth)
      const parentOfContainer = depth >= 2 ? $from.node(depth - 1) : null
      containerParentIsGroup = parentOfContainer?.type.name === 'blockGroup'
      if (childDepth > depth) {
        contentNode = $from.node(childDepth)
        contentPos = $from.before(childDepth)
      }
      continue
    }
    childDepth = depth
  }
  if (!contentNode || containerPos < 0) {
    // 极端：段落不在 blockContainer 内（防御）——按不合格处理
    return null
  }

  // 上下文：代码块祖先链或宿主文本携带 `code` mark
  let context: InputRuleContext = 'normal'
  if (contentNode.type.name === 'codeBlock') {
    context = 'codeBlock'
  } else {
    for (let depth = $from.depth; depth >= 1; depth--) {
      if ($from.node(depth).type.name === 'codeBlock') {
        context = 'codeBlock'
        break
      }
    }
    if (context === 'normal' && hostMarks.some((mark) => mark.type.name === 'code')) {
      context = 'inlineCode'
    }
  }

  // elementEligible：根级直接子块 + 非排除类型 + 宿主是块内首个文本节点
  let elementEligible = false
  if (
    containerParentIsGroup &&
    !hasAncestorContainer &&
    !ELEMENT_INELIGIBLE_TYPES.has(contentNode.type.name) &&
    contentNode.type.name !== 'codeBlock'
  ) {
    const firstChild = contentNode.childCount > 0 ? contentNode.child(0) : null
    elementEligible = firstChild !== null && firstChild.isText === true && hostPos === contentPos + 1
  }

  // calloutEligible：引用块 + 宿主是块内首个文本节点——GFM alert 标记的合法载体。
  // 引用块被 shadow root 语义排除在元素级转换之外，但 `[!TYPE]` 键入转换是
  // 引用块内的专属例外（独立于 elementEligible 单独求值）。
  let calloutEligible = false
  if (containerParentIsGroup && !hasAncestorContainer && contentNode.type.name === 'quote') {
    const firstChild = contentNode.childCount > 0 ? contentNode.child(0) : null
    calloutEligible = firstChild !== null && firstChild.isText === true && hostPos === contentPos + 1
  }

  // hasNextBlock：容器在 blockGroup 内是否还有后继兄弟
  let hasNextBlock = false
  if (containerParentIsGroup) {
    const $container = doc.resolve(containerPos)
    const group = $container.parent
    hasNextBlock = $container.index() < group.childCount - 1
  }

  const charAfterCaret = from < hostEnd ? hostText[from - hostPos] : undefined

  return {
    hostPos,
    text: hostText.slice(0, from - hostPos),
    contentNode,
    contentPos,
    containerPos,
    containerParentIsGroup,
    charAfterCaret,
    context,
    elementEligible,
    calloutEligible,
    hasNextBlock
  }
}

/** 文档内已存在的脚注定义 id 集（footnoteDef 重复定义守卫） */
export function collectFootnoteDefIds(doc: PmNode): Set<string> {
  const ids = new Set<string>()
  doc.descendants((node) => {
    if (node.type.name === 'footnoteDef') {
      const id = node.attrs.footnoteId
      if (typeof id === 'string' && id) ids.add(id)
      return false
    }
    return true
  })
  return ids
}

/**
 * 行文本是否可能命中脚注定义输入规则（`[^id]:` 前缀，最多 3 空格缩进）。
 * 仅作惰性门控：不匹配时跳过 `collectFootnoteDefIds` 的全文档扫描——
 * 该扫描本只在脚注规则候选时有意义，此前在每次键入/回车都无条件跑一遍
 * （2026-12-03 大文档性能实证发现的输入延迟来源之一）。
 */
function lineMayMatchFootnoteDefRule(text: string): boolean {
  return /^[ \t]{0,3}\[\^/.test(text)
}

// —————————————————————————————— inline 片段构建（scratch 通道） ——————————————————————————————

/**
 * BN inline JSON 数组 → PM inline Fragment。
 * 经 scratch blockContainer JSON → blockToNode → 逐层下钻取最内 inline 序列
 * （对齐 linkEditLogic 的 innermostInlineFragment 实证：单链包装须剥离）。
 * 下钻停止条件：firstChild 是 inline 或叶子即停——否则单节点的容器型 inline
 * （mcLink/sup/inlineCode）会被多剥一层退化成裸文本（实证坑：wikiLink 因叶子原子幸免）。
 */
export function inlineFragmentFromBnJson(inlines: unknown[], schema: unknown): Fragment {
  const scratch = { type: 'paragraph', content: inlines }
  const node = blockToNode(scratch as never, schema as never) as unknown as PmNode
  // blockToNode 产出 blockContainer；其内容节点是唯一子级
  let frag = node.content
  while (frag.childCount === 1) {
    const child = frag.firstChild as unknown as PmNode | null
    if (!child || child.isLeaf === true) break
    if ((child as unknown as { isInline?: boolean }).isInline === true) break
    frag = child.content
  }
  return frag
}

// —————————————————————————————— convertBlock 执行 ——————————————————————————————

/** 内容兼容型转换：setNodeMarkup 保内容迁移的类型映射 */
function contentMigratedAttrs(
  spec: ConvertBlockSpec,
  language: string | undefined
): { type: string; attrs: Record<string, unknown> } | null {
  switch (spec.type) {
    case 'heading':
      return { type: 'heading', attrs: { level: spec.level } }
    case 'quote':
      return { type: 'quote', attrs: {} }
    case 'callout':
      return { type: 'callout', attrs: { alertType: spec.alertType } }
    case 'listItem': {
      if (spec.listType === 'bullet') {
        return {
          type: 'bulletListItem',
          attrs: { ...(spec.markerChar ? { markerChar: spec.markerChar } : {}) }
        }
      }
      if (spec.listType === 'ordered') {
        return {
          type: 'numberedListItem',
          attrs: { ...(spec.startNumber !== undefined ? { start: spec.startNumber } : {}) }
        }
      }
      return {
        type: 'checkListItem',
        attrs: {
          checked: spec.checked === true,
          ...(spec.markerChar ? { markerChar: spec.markerChar } : {})
        }
      }
    }
    case 'footnoteDef':
      return { type: 'footnoteDef', attrs: { footnoteId: spec.footnoteId } }
    case 'codeBlock':
      return {
        type: 'codeBlock',
        attrs: { language: language ?? '', meta: '', fence: spec.fence }
      }
    default:
      return null
  }
}

/** 结构重组型转换的目标块 JSON（hr/image/table） */
function structuralBlockJson(spec: ConvertBlockSpec): Record<string, unknown> | null {
  switch (spec.type) {
    case 'hr':
      return { type: 'hr', props: {}, content: undefined }
    case 'image':
      return {
        type: 'customImage',
        props: {
          src: spec.src,
          alt: spec.alt,
          ...(spec.title !== undefined ? { title: spec.title } : {}),
          ...(spec.attrs !== undefined ? { attrs: spec.attrs } : {}),
          angleSrc: spec.angleSrc
        },
        content: undefined
      }
    case 'fileEmbed':
      return {
        type: 'fileEmbed',
        props: {
          target: spec.target,
          ...(spec.display !== undefined ? { display: spec.display } : {}),
          ...(spec.anchor !== undefined ? { anchor: spec.anchor } : {})
        },
        content: undefined
      }
    case 'table': {
      const rows = spec.rows.map((row) => ({
        cells: row.map((cellInlines) => irInlinesToBn(cellInlines))
      }))
      return { type: 'table', props: {}, content: { type: 'tableContent', rows } }
    }
    default:
      return null
  }
}

/**
 * 执行 convertBlock 指令（tr 已含键入字符；前缀删除在本函数内完成）。
 * 返回是否已接管（true = 事务已写入转换）。
 */
export function executeConvertBlock(
  tr: PmTr,
  ctx: CaretRuleContext,
  action: Extract<InputRuleAction, { type: 'convertBlock' }>,
  schema: unknown,
  stateDoc: PmNode
): boolean {
  const spec = action.spec

  // tableDivider 特判：前块是同列数表格 → 标 headerRows；否则清空行（原行消失）
  if (spec.type === 'tableDivider') {
    return executeTableDivider(tr, ctx, action, schema, stateDoc)
  }

  // 1. 删除被规则消耗的行首前缀（offsets 直映 PM 坐标——见文件头说明）
  if (action.remainderStart > 0) {
    tr.delete(ctx.hostPos, ctx.hostPos + action.remainderStart)
  }

  // 1.5 hr / fileEmbed 末块特例：段前插入块而非替换当前块（对齐 playground——文档末尾转换后
  // 保留空段落供继续输入，光标不被困在原子块之后）
  if ((spec.type === 'hr' || spec.type === 'fileEmbed') && spec.insertBeforeInsteadOfReplace) {
    const blockJson = structuralBlockJson(spec)
    const blockNode = blockToNode(blockJson as never, schema as never) as unknown as PmNode
    // 行整行即前缀，删除后容器已空；在容器前插入新容器
    tr.insert(ctx.containerPos, blockNode as never)
    placeCaretAtContentStart(tr, ctx.contentPos + blockNode.nodeSize)
    return true
  }

  // 2. 内容兼容型：setNodeMarkup 迁移
  const language = spec.type === 'codeBlock' ? spec.language : undefined
  const migrated = contentMigratedAttrs(spec, language)
  if (migrated) {
    // 注意：setNodeMarkup 第二参必须传目标 NodeType（null 只改 attrs 不改类型——实证坑）
    const targetType = (schema as SchemaWithNodes).nodes[migrated.type]
    if (!targetType) return false
    tr.setNodeMarkup(ctx.contentPos, targetType as never, {
      ...(ctx.contentNode.attrs as Record<string, unknown>),
      ...migrated.attrs
    })
    // 注意：setNodeMarkup 的 attrs 合并——目标类型不需要的旧 props（如文本对齐三件套）
    // 属 schema 共有 props，保留无妨（BN 默认块均有）。
    placeCaretAtContentStart(tr, ctx.contentPos)
    return true
  }

  // 3. 结构重组型：blockToNode 新建容器整体替换
  const json = structuralBlockJson(spec)
  if (!json) return false
  const containerNode = blockToNode(json as never, schema as never) as unknown as PmNode
  // 注意：不能用 $container.node() 取尺寸——resolve(containerPos) 的默认深度落在
  // blockGroup 上（containerPos 恰是容器边界），node() 返回的是整个 group（实证坑：
  // RangeError: Position out of range）。nodeAt(pos) 精确命中起点处节点。
  const liveContainer = (tr.doc as unknown as { nodeAt: (pos: number) => PmNode | null }).nodeAt(ctx.containerPos)
  if (!liveContainer || liveContainer.type.name !== 'blockContainer') return false
  tr.replaceWith(ctx.containerPos, ctx.containerPos + liveContainer.nodeSize, containerNode as never)
  // 光标落到替换块之后
  try {
    const after = Math.min(ctx.containerPos + containerNode.nodeSize + 1, tr.doc.content.size)
    tr.setSelection(Selection.near(tr.doc.resolve(after) as never, 1) as never)
  } catch {
    // 落点失败不阻塞转换
  }
  return true
}

/** tableDivider：统计分隔行列数，前块同列数表格则 headerRows=1，否则清空当前行 */
function executeTableDivider(
  tr: PmTr,
  ctx: CaretRuleContext,
  action: Extract<InputRuleAction, { type: 'convertBlock' }>,
  schema: unknown,
  stateDoc: PmNode
): boolean {
  // 分隔行文本列数：`|` 分隔的 cell 数（首行形态 `| --- | --- |`）
  const dividerText = ctx.text.trimEnd()
  const innerMatch = dividerText.match(/^\|(.+)\|\s?$/)
  const columns = innerMatch ? innerMatch[1].split('|').length : 0

  // 前块（同 blockGroup 内的前一兄弟容器）是否同列数表格
  let prevIsMatchingTable = false
  let prevTablePos = -1
  let prevContainerNode: PmNode | null = null
  if (ctx.containerParentIsGroup) {
    const $container = stateDoc.resolve(ctx.containerPos)
    const index = $container.index()
    if (index > 0) {
      const group = $container.parent
      const prevContainer = group.child(index - 1)
      const prevContent = prevContainer.childCount > 0 ? prevContainer.child(0) : null
      if (prevContent && prevContent.type.name === 'table') {
        // 列数：PM 层经首行 cell 节点计数（tableRow 的子节点数）
        let prevColumns = 0
        prevContent.descendants((node) => {
          if (node.type.name === 'tableRow') {
            prevColumns = node.childCount
            return false
          }
          return true
        })
        if (prevColumns > 0 && prevColumns === columns) {
          prevIsMatchingTable = true
          // 兄弟容器紧邻：前容器起点 = 当前容器起点 - 前容器 nodeSize
          prevTablePos = ctx.containerPos - prevContainer.nodeSize
          prevContainerNode = prevContainer
        }
      }
    }
  }

  if (prevIsMatchingTable && prevTablePos >= 0 && prevContainerNode) {
    // 标记前块表格表头：BN 的 TableContent.headerRows 在 PM 层不是 attrs——
    // 表头语义由首行 cell 节点类型承担（tableHeader vs tableCell，实证于
    // blocks-BUX9dXi9 的 tableContentToNodes 分支）。就地改型首行全部 cell：
    // 保 id/内容/历史一致性（代价最小的 headerRows=1 等价投影）。
    const tableNode = prevContainerNode.childCount > 0 ? prevContainerNode.child(0) : null
    if (tableNode && tableNode.type.name === 'table') {
      const headerType = (schema as SchemaWithNodes).nodes.tableHeader
      if (headerType) {
        // 位置链：prevContainer(prevTablePos) > table(+1) > tableRow(+1) > tableCell(+1 …)
        const firstRowPos = prevTablePos + 2
        let cellPos = firstRowPos + 1
        const firstRowNode = tableNode.childCount > 0 ? tableNode.child(0) : null
        if (firstRowNode && firstRowNode.type.name === 'tableRow') {
          for (let i = 0; i < firstRowNode.childCount; i++) {
            const cell = firstRowNode.child(i)
            if (cell.type.name === 'tableCell') {
              tr.setNodeMarkup(cellPos, headerType as never, {
                ...(cell.attrs as Record<string, unknown>)
              })
            }
            cellPos += cell.nodeSize
          }
        }
      }
    }
  }

  // 分隔行本身清空（无论是否命中表格，divider 行都不保留）
  if (action.remainderStart > 0) {
    tr.delete(ctx.hostPos, ctx.hostPos + action.remainderStart)
  }
  // 清空后剩余内容（`---` 行整行为前缀即全部删除，段落自然为空）
  return true
}

/** 光标放到指定内容节点的文本起点（迁移转换后的落点） */
function placeCaretAtContentStart(tr: PmTr, contentPos: number): void {
  try {
    const startPos = contentPos + 1
    tr.setSelection(TextSelection.create(tr.doc as never, startPos) as never)
  } catch {
    try {
      tr.setSelection(Selection.near(tr.doc.resolve(contentPos + 1) as never, 1) as never)
    } catch {
      // 落点失败不阻塞转换
    }
  }
}

// —————————————————————————————— replaceInline / applyFormat 执行 ——————————————————————————————

/** 执行 replaceInline：删除区间 + 插入 IR inline 片段，光标落到片段末尾 */
export function executeReplaceInline(
  tr: PmTr,
  ctx: CaretRuleContext,
  action: Extract<InputRuleAction, { type: 'replaceInline' }>,
  schema: unknown
): boolean {
  const { deleteStart, deleteEnd, insert } = action.replacement
  const from = ctx.hostPos + deleteStart
  const to = ctx.hostPos + deleteEnd
  const bnInlines = irInlinesToBn(insert)
  const fragment = inlineFragmentFromBnJson(bnInlines as unknown[], schema)
  tr.replace(from, to, new Slice(fragment, 0, 0))
  // 光标落点：插入片段末尾（deleteStart 处 + 片段尺寸）
  try {
    const endPos = from + fragment.size
    tr.setSelection(Selection.near(tr.doc.resolve(endPos) as never, 1) as never)
  } catch {
    // 落点失败不阻塞
  }
  return true
}

/** formats 词表 → IR mark 名（code 映射为 BN `code` style，其余经 irInlinesToBn） */
function formatsToIrMarks(formats: readonly string[]): IrMark[] {
  const out: IrMark[] = []
  for (const format of formats) {
    if (format === 'bold') out.push('bold')
    else if (format === 'italic') out.push('italic')
    else if (format === 'strikethrough') out.push('strike')
    else if (format === 'highlight') out.push('highlight')
    // superscript/subscript 不在输入规则的 TEXT_FORMAT_RULES 产物内（无触发键），忽略
  }
  return out
}

/** 执行 applyFormat：剥开/合标签（同 tr 原坐标先 close 后 open），内容经样式通道 */
export function executeApplyFormat(
  tr: PmTr,
  ctx: CaretRuleContext,
  action: Extract<InputRuleAction, { type: 'applyFormat' }>,
  schema: unknown
): boolean {
  const { openFrom, openTo, closeFrom, closeTo, formats } = action.format
  const host = ctx.hostPos

  // 1. 提取开合标签间原文（宿主节点坐标系）
  const innerText = ctx.text.slice(openTo, closeFrom)
  if (!innerText) return false

  // 2. 一次性删除 [openFrom, closeTo) 全区间（开标签+内容+闭标签——closeTo 已是
  // 半开区间结尾：逻辑层 closeTagEndIndex + 1 语义），再于起点回填格式化片段。
  // 分段剥标签方案被否决：styled 产物经由插入文本继承宿主节点既有 marks 的通道，
  // 原文保留+副本插入会造成 innerText 重复（实证坑：`**b**`→'bb'）。
  tr.delete(host + openFrom, host + closeTo)

  // 3. 内容产物：code → `code` style 文本；其余 → 带 style 文本（经 irInlinesToBn 统一样式映射）
  const insertPos = host + openFrom
  let bnInlines: unknown[]
  if (formats.includes('code')) {
    bnInlines = [{ type: 'text', text: innerText, styles: { code: true } }]
  } else {
    bnInlines = irInlinesToBn([{ kind: 'text', text: innerText, marks: formatsToIrMarks(formats) }]) as unknown[]
  }
  const fragment = inlineFragmentFromBnJson(bnInlines, schema)
  tr.replace(insertPos, insertPos, new Slice(fragment, 0, 0))

  // 4. 光标落点：产物末尾
  const endPos = insertPos + fragment.size
  try {
    tr.setSelection(Selection.near(tr.doc.resolve(endPos) as never, 1) as never)
  } catch {
    // 落点失败不阻塞
  }
  if (formats.includes('code')) {
    tr.setStoredMarks([])
  }
  return true
}

/** 统一执行入口：按指令类型分派 */
export function executeInputRuleAction(
  tr: PmTr,
  ctx: CaretRuleContext,
  action: InputRuleAction,
  schema: unknown,
  stateDoc: PmNode
): boolean {
  switch (action.type) {
    case 'convertBlock':
      return executeConvertBlock(tr, ctx, action, schema, stateDoc)
    case 'replaceInline':
      return executeReplaceInline(tr, ctx, action, schema)
    case 'applyFormat':
      return executeApplyFormat(tr, ctx, action, schema)
    default:
      return false
  }
}

// —————————————————————————————— tiptap 扩展 ——————————————————————————————

export const mcInputRulesPluginKey = new PluginKey('mcInputRules')

/**
 * 输入规则接线的 tiptap 扩展（经 `_tiptapOptions.extensions` 挂载，priority:1000）。
 *
 * 配套的内置规则审计结论：
 * - heading/quote/divider 的 BN 块级输入规则须禁用（`disableExtensions` 追加
 *   'heading-shortcuts','quote-block-shortcuts','divider-block-shortcuts'）；
 *   列表三件套/代码块的 spec 已被项目 override，其内置规则天然不存在。
 * - mark 级原生规则（bold/italic/strike/code）实证注册活跃（probeNativeRules 实测
 *   `**b**`/`` `x` `` 在无接管链时经原生规则转换生效）；放行后它们与项目规则共存：
 *   项目规则命中时永远先评估先消费，原生规则仅补漏未命中边缘。
 */
export const markdownInputRulesExtension = Extension.create({
  name: 'mcInputRules',
  priority: 1000,

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: mcInputRulesPluginKey,
        props: {
          handleTextInput(view, from, to, text) {
            if (text.length !== 1 || from !== to) return false
            // 控制字符（换行等）放行默认路径
            if (text < ' ') return false

            const v = view as unknown as EditorViewLike
            const tr = v.state.tr
            // 先插入字符（单事务第一步）。
            // 注意：未命中项目规则时事务被丢弃——不 dispatch、return false 放行，
            // 由后续插件（BN SuggestionMenu 捕获 / [ [ @ 触发符等）或 PM 默认插入接管。
            // 全字符接管曾是屏蔽原生 mark 输入规则的防御手段，但实证（probeNativeRules）
            // 原生块级规则已全部失活，仅 bold/italic/strike/code 的 mark 规则活跃，
            // 且其语义与项目规则等价（项目规则在命中时先评估、永远优先）；
            // 未命中边缘的差异（tiptap 宽松版 vs 上游严格版边界）属可接受残留。
            tr.insertText(text, from, to)

            const ctx = caretRuleContext(tr.doc, from + 1)
            if (!ctx) {
              // 光标不在文本节点（原子/空块边界）：无任何规则可评估，放行默认插入
              return false
            }

            const action = matchInputRules(
              { text: ctx.text, trigger: 'type', typedChar: text },
              {
                context: ctx.context,
                elementEligible: ctx.elementEligible,
                calloutEligible: ctx.calloutEligible,
                charAfterCaret: ctx.charAfterCaret,
                hasNextBlock: ctx.hasNextBlock,
                existingFootnoteDefIds: lineMayMatchFootnoteDefRule(ctx.text)
                  ? collectFootnoteDefIds(tr.doc)
                  : undefined
              }
            )

            if (!action) {
              // 未命中项目规则：丢弃事务、放行——字符插入走 PM 默认路径，
              // 触发符（/、[[、@）得以下行到 BN SuggestionMenu 的 handleTextInput
              return false
            }

            executeInputRuleAction(tr, ctx, action, v.state.schema, tr.doc)
            v.dispatch(tr.scrollIntoView().setMeta(MC_INPUT_RULE_META, action.ruleId) as never)
            return true
          },

          handleKeyDown(view, event) {
            if (event.key !== 'Enter') return false
            if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false
            const v = view as unknown as EditorViewLike
            const { from, to } = v.state.selection
            if (from !== to) return false

            const ctx = caretRuleContext(v.state.doc, from)
            if (!ctx) return false
            const action = matchInputRules(
              { text: ctx.text, trigger: 'enter' },
              {
                context: ctx.context,
                elementEligible: ctx.elementEligible,
                calloutEligible: ctx.calloutEligible,
                charAfterCaret: ctx.charAfterCaret,
                hasNextBlock: ctx.hasNextBlock,
                existingFootnoteDefIds: lineMayMatchFootnoteDefRule(ctx.text)
                  ? collectFootnoteDefIds(v.state.doc)
                  : undefined
              }
            )
            if (!action) return false

            const tr = v.state.tr
            executeInputRuleAction(tr, ctx, action, v.state.schema, v.state.doc)
            v.dispatch(tr.scrollIntoView().setMeta(MC_INPUT_RULE_META, action.ruleId) as never)
            return true
          }
        }
      })
    ]
  }
})
