/**
 * git gutter 投影的纯逻辑层（行区间换算 + 标记计算）——可 headless 直测。
 *
 * 关键简化：binding 在加载期即建立「块 ↔ markdown 源码」1:1 映射，
 * facade getBlockMarkdownSpans() 直接产出每块的 md 覆盖区间——
 * 不需要 patience 锚点/LIS/近似对齐机器。
 *
 * 坐标系换算：spans 是「完整文件内容」字节偏移（含 BOM/frontmatter）；
 * diff 的 lineMarks/deletedAfter 是 extractMarkdownEnvelope 之后的 body 行号。
 * 本模块负责这两个坐标系的互转与块标记聚合。
 *
 * 已知边界：
 *   span 源于「可见文本单元锚定」，零文本块（空段落/未填 caption 的图片/hr/
 *   空公式）不产出 span——这些块内发生「新增/修改」行 diff 时 gutter 不亮。
 *   删除标记不受此限（锚在邻近有文本块上）。
 */

export interface TopLevelLineSpan {
  /** facade 顶层块 key（binding key） */
  key: string
  /** body 内起始行号（0-indexed，含） */
  startLine: number
  /** body 内结束行号（0-indexed，含） */
  endLine: number
  /** 顶层序号（诊断/调试用） */
  topLevelIndex: number
}

export interface GutterBar {
  /** 该区域覆盖的顶层块 key（文档序）；单块区域为单元素数组，合并区域为多元素 */
  keys: string[]
  kind: 'added' | 'modified' | 'deleted'
}

export interface GutterDiffInput {
  /** body 行号 → 行级标记（useGitLineDiff 产物） */
  lineMarks: Array<'added' | 'modified' | undefined>
  /** 行号 → 该行之后累计删除行数（useGitLineDiff 产物） */
  deletedAfter: Map<number, number>
  /** body 中内容为空的行号集合（合并区间时允许空行桥接；缺省视为无空行） */
  blankLines?: Set<number>
}

/** body 行起点偏移表（body 内字节坐标；lineStarts[i] 为第 i 行首字符偏移） */
export function computeBodyLineStarts(body: string): number[] {
  const starts = [0]
  for (let i = 0; i < body.length; i++) {
    if (body.charCodeAt(i) === 10) {
      starts.push(i + 1)
    }
  }
  return starts
}

/** body 内字节偏移 → 行号（二分：最后一个 <= offset 的起点） */
export function bodyLineAtOffset(lineStarts: number[], offset: number): number {
  let lo = 0
  let hi = lineStarts.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (lineStarts[mid] <= offset) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo - 1
}

/**
 * facade blockSpans（完整文件字节坐标）→ 顶层块 body 行区间。
 * - nested 块的 span 并入其顶层祖先的覆盖范围（顶层区间 = 自身与全部后代的并集）——
 *   整棵 list/quote 顶层节点一个标记位；
 * - mdEnd 按半开区间处理（最后一个字符 mdEnd-1 定行，块含尾随换行不会吞掉下一行）；
 * - 返回按 startLine 升序（文档序与行序一致——spans 本身按文档序产出）。
 */
export function buildTopLevelLineSpans(input: {
  spans: { key: string; mdStart: number; mdEnd: number }[]
  lineStarts: number[]
  bodyStart: number
  topLevelIndexByKey: Map<string, number>
}): TopLevelLineSpan[] {
  const { spans, lineStarts, bodyStart, topLevelIndexByKey } = input
  interface Acc {
    key: string
    topLevelIndex: number
    startLine: number
    endLine: number
  }
  const accByTopKey = new Map<string, Acc>()
  const order: string[] = []

  for (const span of spans) {
    // 顶层 key：binding key 不含 `>`；嵌套 key 形如 `父key>子id`（含 #n 后缀）
    const topKey = span.key.includes('>') ? span.key.slice(0, span.key.indexOf('>')) : span.key
    const topLevelIndex = topLevelIndexByKey.get(topKey)
    if (topLevelIndex === undefined) continue
    if (span.mdEnd <= span.mdStart) continue

    const startLine = bodyLineAtOffset(lineStarts, Math.max(0, span.mdStart - bodyStart))
    const endLine = bodyLineAtOffset(lineStarts, Math.max(0, span.mdEnd - 1 - bodyStart))

    const existing = accByTopKey.get(topKey)
    if (!existing) {
      accByTopKey.set(topKey, { key: topKey, topLevelIndex, startLine, endLine })
      order.push(topKey)
    } else {
      if (startLine < existing.startLine) existing.startLine = startLine
      if (endLine > existing.endLine) existing.endLine = endLine
    }
  }

  const out = order.map((key) => accByTopKey.get(key) as Acc)
  out.sort((a, b) => (a.startLine - b.startLine) || (a.topLevelIndex - b.topLevelIndex))
  return out.map(({ key, startLine, endLine, topLevelIndex }) => ({ key, startLine, endLine, topLevelIndex }))
}

/** 行区间按 startLine 升序中，首个 startLine >= lineNo 的下标（无则 -1） */
export function findFirstSpanAtOrAfter(spans: TopLevelLineSpan[], lineNo: number): number {
  let lo = 0
  let hi = spans.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (spans[mid].startLine < lineNo) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo < spans.length ? lo : -1
}

/**
 * diff 行标记 → 块标记：
 * - modified 优先于 added（与 diff 行标记同规则）；
 * - 连续变更合并：相邻命中块之间只隔「全部同为变更行或空白行」时并为一个区域，
 *   区域 kind 按成员 modified 优先——连续新增/修改渲染为一根长条而非逐块分散标记；
 * - 纯删除（deletedAfter）锚到「首个 startLine >= lineNo」的块；
 *   该块已有 added/modified 标记时保留原标记并额外追加一条 deleted bar（叠加展示）。
 */
export function computeGutterBars(spans: TopLevelLineSpan[], diff: GutterDiffInput): GutterBar[] {
  // 行级空白判断在合并时区分「空行桥接」与「未变更内容隔断」
  const markAt = (line: number): 'added' | 'modified' | undefined =>
    line < diff.lineMarks.length ? diff.lineMarks[line] : undefined

  const blockKinds: Array<'added' | 'modified' | undefined> = spans.map((span) => {
    let hasAdded = false
    let hasModified = false
    for (let line = span.startLine; line <= span.endLine && line < diff.lineMarks.length; line++) {
      const mark = markAt(line)
      if (mark === 'modified') hasModified = true
      else if (mark === 'added') hasAdded = true
    }
    if (hasModified) return 'modified'
    if (hasAdded) return 'added'
    return undefined
  })

  /** 闭区间 [fromLine, toLine] 内是否每行都是变更行或 markdown 空行（可桥接的间隔） */
  const gapIsBridgeable = (fromLine: number, toLine: number): boolean => {
    for (let line = fromLine; line <= toLine; line++) {
      if (markAt(line)) continue
      // 空行自身不产生块标记，仅在全部变更的大片段内允许桥接
      if (diff.blankLines?.has(line)) continue
      return false
    }
    return true
  }

  // 连续命中块合并：相邻命中块之间的间隔行均可桥接（变更行或空行）时并入同一区域。
  const regions: { keys: string[]; kind: 'added' | 'modified' }[] = []
  let lastMarkedEndLine = -1
  for (let idx = 0; idx < spans.length; idx++) {
    const kind = blockKinds[idx]
    if (!kind) continue
    const span = spans[idx]
    const prev = regions[regions.length - 1]
    if (prev && lastMarkedEndLine >= 0 && gapIsBridgeable(lastMarkedEndLine + 1, span.startLine - 1)) {
      prev.keys.push(span.key)
      if (kind === 'modified') prev.kind = 'modified'
    } else {
      regions.push({ keys: [span.key], kind })
    }
    lastMarkedEndLine = span.endLine
  }

  // 纯删除：首个 startLine >= lineNo 的块承载删除锚点；
  // 该块已有 added/modified 标记时保留原标记、另发一条 deleted bar 叠加展示。
  const bars: GutterBar[] = regions.map((region) => ({ keys: region.keys, kind: region.kind }))
  for (const [lineNo] of diff.deletedAfter) {
    const idx = findFirstSpanAtOrAfter(spans, lineNo)
    if (idx < 0) continue
    bars.push({ keys: [spans[idx].key], kind: 'deleted' })
  }
  return bars
}
