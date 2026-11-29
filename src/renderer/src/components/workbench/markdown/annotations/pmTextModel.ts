/**
 * PM 文档 → 批注全文可见文本模型（双射映射，纯函数、无编辑器依赖）。
 *
 * 坐标系定义对齐《markdown-annotation-tiptap-design》§3.2（语义移植自 Lexical 版
 * `WorkbenchAnnotationPlugin.collectDocumentText`）：
 * - 按文档 DFS 序遍历 blockContainer；剔除集合内的块整体跳过（不占位、不产生分隔符）；
 * - 可标注块的可见文本按序拼接，块间以单个 `\n` 连接；
 * - 块内：文本照录；lineBreak/hardBreak 记一个 `\n`；mcLink/inlineCode/sup/sub 递归内部文本；
 *   footnoteRef/wikiLink/citation/comment/inlineEquation 等零宽原子不贡献任何字符。
 *
 * 与 w6_api `facadeTypes.VisibleTextMap` 的差异（有意决策，见设计文档 §3.2/§3.3）：
 * - facade 版本含全部块（含 codeBlock），本模型按批注语义剔除不可标注块；
 * - 本模型额外携带 PM 位置信息（posStart/posEnd），支撑可见文本偏移 ↔ PM 位置双射。
 */

// —————————————————————————————— PM 最小结构类型 ——————————————————————————————

export interface PmNodeLike {
  type: { name: string }
  attrs: Record<string, unknown>
  isText: boolean
  isLeaf: boolean
  text?: string
  nodeSize: number
  childCount: number
  forEach: (cb: (child: PmNodeLike, offset: number, index: number) => void) => void
}

export interface PmDocLike extends PmNodeLike {
  content: { size: number }
}

// —————————————————————————————— 坐标系常量 ——————————————————————————————

/** 不可标注块：整体剔除（Lexical 版剔除 code/image/html-table；迁移追加 equationBlock 与 AI 暂存投影） */
const EXCLUDED_BLOCK_TYPES = new Set([
  'codeBlock',
  'customImage',
  'htmlTable',
  'equationBlock',
  'pendingInsert',
  'pendingBar'
])

/** 换行 inline：可见文本贡献一个 `\n`，PM 占据 1 个位置 */
const NEWLINE_NODE_TYPES = new Set(['lineBreak', 'hardBreak'])

// —————————————————————————————— 输出类型 ——————————————————————————————

export interface AnnotationTextUnit {
  /** 文本片段或 '\n'（lineBreak/hardBreak） */
  text: string
  /** PM 文档位置域 [posStart, posEnd)；text 叶子逐字符占位，lineBreak 占 1 位 */
  posStart: number
  posEnd: number
  /** 全文可见文本坐标域 [visibleStart, visibleEnd) */
  visibleStart: number
  visibleEnd: number
  /** 所属块 key */
  blockKey: string
}

export interface AnnotationBlockInfo {
  /** binding key 规则对齐 facade：重复 id 按出现次序加 `#n` 后缀；嵌套块 `父key>子id` */
  key: string
  /** PM 内容节点类型名（paragraph/heading/table/…） */
  typeName: string
  /** 是否参与批注坐标系（剔除块为 false，块本身不进 text/units） */
  annotatable: boolean
  /** 块可见文本在全文中的起点（不可标注块为 -1） */
  textStart: number
  textLength: number
  /** 块内容区 PM 位置域（content node pos + 1 .. content node pos + nodeSize - 1）；无内容为 -1 */
  contentPosStart: number
  contentPosEnd: number
}

export interface AnnotationTextModel {
  /** 全文可见文本（批注锚点的坐标系基础） */
  text: string
  blocks: AnnotationBlockInfo[]
  units: AnnotationTextUnit[]
  /** 可见文本偏移 → PM 位置（区间起点端，偏向后方） */
  pmPosAtOffsetStart(offset: number): number | null
  /** 可见文本偏移 → PM 位置（区间终点端，偏向前方） */
  pmPosAtOffsetEnd(offset: number): number | null
  /** PM 位置 → 可见文本偏移；落在零宽/结构间隙时取就近单元边界 */
  textOffsetAtPmPos(pos: number): number | null
  /** 区间 [fromPos, toPos) 内的可见文本（跨块自动补 `\n` 分隔符） */
  visibleTextInRange(fromPos: number, toPos: number): string
  /** 选区/区间是否覆盖到不可标注块（创建否决判定） */
  touchesExcludedBlock(fromPos: number, toPos: number): boolean
}

// —————————————————————————————— 内部收集 ——————————————————————————————

interface CollectedUnit {
  text: string
  posStart: number
  posEnd: number
  visibleStart: number
}

/**
 * 递归收集 inline 可见文本单元。pos 为 node 的绝对文档位置。
 * 零宽原子与未知叶子跳过；分支节点（mcLink/inlineCode/sup/sub/表格内部结构）递归。
 */
function collectInlineUnits(
  node: PmNodeLike,
  pos: number,
  units: CollectedUnit[],
  visibleLen: { value: number }
): void {
  if (node.isText) {
    const text = node.text ?? ''
    if (text.length > 0) {
      units.push({ text, posStart: pos, posEnd: pos + text.length, visibleStart: visibleLen.value })
      visibleLen.value += text.length
    }
    return
  }
  if (NEWLINE_NODE_TYPES.has(node.type.name)) {
    units.push({ text: '\n', posStart: pos, posEnd: pos + 1, visibleStart: visibleLen.value })
    visibleLen.value += 1
    return
  }
  if (node.isLeaf) {
    // 零宽原子（显式集合）与任何其他叶子：不贡献可见文本
    return
  }
  let childPos = pos + 1
  node.forEach((child) => {
    collectInlineUnits(child, childPos, units, visibleLen)
    childPos += child.nodeSize
  })
}

interface WalkedContainer {
  key: string
  typeName: string
  annotatable: boolean
  contentPosStart: number
  contentPosEnd: number
  units: CollectedUnit[]
  /** DFS 序（嵌套子块在父块之后） */
  containers: WalkedContainer[]
}

function walkContainer(
  container: PmNodeLike,
  pos: number,
  key: string,
  out: WalkedContainer[]
): void {
  const children: { node: PmNodeLike; pos: number }[] = []
  let scanPos = pos + 1
  container.forEach((child) => {
    children.push({ node: child, pos: scanPos })
    scanPos += child.nodeSize
  })
  let contentNode: PmNodeLike | null = null
  let contentPos = -1
  let groupNode: PmNodeLike | null = null
  let groupPos = -1
  for (const entry of children) {
    if (entry.node.type.name === 'blockGroup') {
      groupNode = entry.node
      groupPos = entry.pos
    } else if (!contentNode) {
      contentNode = entry.node
      contentPos = entry.pos
    }
  }

  const typeName = contentNode ? contentNode.type.name : 'unknown'
  const annotatable = !EXCLUDED_BLOCK_TYPES.has(typeName)
  const units: CollectedUnit[] = []
  const visibleLen = { value: 0 }
  let contentPosStart = -1
  let contentPosEnd = -1
  if (annotatable && contentNode) {
    contentPosStart = contentPos + 1
    contentPosEnd = contentPos + contentNode.nodeSize - 1
    collectInlineUnits(contentNode, contentPos, units, visibleLen)
  } else if (contentNode) {
    // 剔除块仍记录内容区位置域（touchesExcludedBlock 判定用）
    contentPosStart = contentPos + 1
    contentPosEnd = contentPos + contentNode.nodeSize - 1
  }

  const walked: WalkedContainer = {
    key,
    typeName,
    annotatable,
    contentPosStart,
    contentPosEnd,
    units,
    containers: []
  }
  out.push(walked)

  if (groupNode) {
    const nestedIdCount = new Map<string, number>()
    const nestedChildren: { node: PmNodeLike; pos: number }[] = []
    let nestedScan = groupPos + 1
    groupNode.forEach((child) => {
      nestedChildren.push({ node: child, pos: nestedScan })
      nestedScan += child.nodeSize
    })
    for (const entry of nestedChildren) {
      if (entry.node.type.name !== 'blockContainer') continue
      const childId = String(entry.node.attrs.id ?? '')
      const count = (nestedIdCount.get(childId) ?? 0) + 1
      nestedIdCount.set(childId, count)
      const childKey = count === 1 ? `${key}>${childId}` : `${key}>${childId}#${count}`
      walkContainer(entry.node, entry.pos, childKey, out)
    }
  }
}

// —————————————————————————————— 公共入口 ——————————————————————————————

/**
 * 构建批注全文可见文本模型（一次性快照；任何编辑后必须重建）。
 * PM 文档不可变，调用方按 doc 引用缓存（引用相等即内容相等）。
 */
export function buildAnnotationTextModel(doc: PmDocLike): AnnotationTextModel {
  const containers: WalkedContainer[] = []
  const topIdCount = new Map<string, number>()
  doc.forEach((rootChild) => {
    if (rootChild.type.name !== 'blockGroup') return
    // 根 blockGroup pos 恒为 0（spike 实证），其第一个子节点从位置 1 开始
    let childPos = 1
    rootChild.forEach((child) => {
      if (child.type.name === 'blockContainer') {
        const id = String(child.attrs.id ?? '')
        const count = (topIdCount.get(id) ?? 0) + 1
        topIdCount.set(id, count)
        const key = count === 1 ? id : `${id}#${count}`
        walkContainer(child, childPos, key, containers)
      }
      childPos += child.nodeSize
    })
  })

  // —— 拼接全文可见文本：可标注块按 DFS 序，块间单个 `\n` ——
  const blocks: AnnotationBlockInfo[] = []
  const units: AnnotationTextUnit[] = []
  let text = ''
  let joined = 0
  for (const container of containers) {
    if (!container.annotatable) {
      blocks.push({
        key: container.key,
        typeName: container.typeName,
        annotatable: false,
        textStart: -1,
        textLength: 0,
        contentPosStart: container.contentPosStart,
        contentPosEnd: container.contentPosEnd
      })
      continue
    }
    if (joined > 0) text += '\n'
    const textStart = text.length
    let blockTextLen = 0
    for (const unit of container.units) {
      const visibleStart = textStart + unit.visibleStart
      units.push({
        text: unit.text,
        posStart: unit.posStart,
        posEnd: unit.posEnd,
        visibleStart,
        visibleEnd: visibleStart + unit.text.length,
        blockKey: container.key
      })
      blockTextLen += unit.text.length
      text += unit.text
    }
    blocks.push({
      key: container.key,
      typeName: container.typeName,
      annotatable: true,
      textStart,
      textLength: blockTextLen,
      contentPosStart: container.contentPosStart,
      contentPosEnd: container.contentPosEnd
    })
    joined += 1
  }

  // —— 双射与区间提取（闭包复用 units/blocks） ——

  /**
   * 起点端映射：offset 落在单元内部 → 单元内插值；
   * 落在分隔符/空隙（两单元之间）→ 取**后方**单元起点（区间起点向后靠）。
   */
  const pmPosAtOffsetStart = (offset: number): number | null => {
    if (units.length === 0) return null
    for (const unit of units) {
      if (offset <= unit.visibleStart) {
        return unit.posStart
      }
      if (offset <= unit.visibleEnd) {
        return unit.posStart + (offset - unit.visibleStart)
      }
    }
    const last = units[units.length - 1]
    return last.posEnd
  }

  /**
   * 终点端映射：offset 落在单元内部 → 单元内插值；
   * 落在分隔符/空隙 → 取**前方**单元终点（区间终点向前靠）。
   * 即分隔符 `\n` 归属前块末尾：annotation [start,end) 的 end 落在分隔符上时，
   * 投影终点不跨入下一块（跨块标注的分隔符语义对齐 Lexical 版文本模型）。
   */
  const pmPosAtOffsetEnd = (offset: number): number | null => {
    if (units.length === 0) return null
    let prev: AnnotationTextUnit | null = null
    for (const unit of units) {
      if (offset <= unit.visibleStart) {
        if (offset === unit.visibleStart && prev && offset !== prev.visibleEnd) {
          // 恰在后方单元起点且与前方单元之间存在分隔符空隙 → 前块末尾
          return prev.posEnd
        }
        return unit.posStart
      }
      if (offset <= unit.visibleEnd) {
        return unit.posStart + (offset - unit.visibleStart)
      }
      prev = unit
    }
    const last = units[units.length - 1]
    return last.posEnd
  }

  const textOffsetAtPmPos = (pos: number): number | null => {
    if (units.length === 0) return null
    let prev: AnnotationTextUnit | null = null
    for (const unit of units) {
      if (pos < unit.posStart) {
        // 落入结构间隙（零宽原子/节点边界）：就近取后方单元起点或前方单元终点
        return prev && pos - prev.posEnd < unit.posStart - pos ? prev.visibleEnd : unit.visibleStart
      }
      if (pos <= unit.posEnd) {
        return Math.min(unit.visibleEnd, unit.visibleStart + Math.max(0, pos - unit.posStart))
      }
      prev = unit
    }
    const last = units[units.length - 1]
    return last.visibleEnd
  }

  const visibleTextInRange = (fromPos: number, toPos: number): string => {
    if (fromPos >= toPos) return ''
    const parts: string[] = []
    let firstPiece = true
    for (const block of blocks) {
      if (!block.annotatable || block.contentPosStart < 0) continue
      // 块内容区与区间的重叠判定
      if (block.contentPosEnd <= fromPos || block.contentPosStart >= toPos) continue
      let piece = ''
      for (const unit of units) {
        if (unit.blockKey !== block.key) continue
        if (unit.text === '\n') {
          // 换行单元：位置落入区间即贡献（对齐 facade extractTextInRange）
          if (unit.posStart >= fromPos && unit.posStart < toPos) piece += '\n'
          continue
        }
        const overlapStart = Math.max(unit.posStart, fromPos)
        const overlapEnd = Math.min(unit.posEnd, toPos)
        if (overlapStart < overlapEnd) {
          piece += unit.text.slice(overlapStart - unit.posStart, overlapEnd - unit.posStart)
        }
      }
      if (!firstPiece) parts.push('\n')
      parts.push(piece)
      firstPiece = false
    }
    return parts.join('')
  }

  const touchesExcludedBlock = (fromPos: number, toPos: number): boolean => {
    for (const block of blocks) {
      if (block.annotatable || block.contentPosStart < 0) continue
      if (block.contentPosEnd > fromPos && block.contentPosStart < toPos) return true
    }
    return false
  }

  return {
    text,
    blocks,
    units,
    pmPosAtOffsetStart,
    pmPosAtOffsetEnd,
    textOffsetAtPmPos,
    visibleTextInRange,
    touchesExcludedBlock
  }
}
