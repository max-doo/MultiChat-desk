/**
 * diff review 投影的纯逻辑层：块归属、词级展示映射与 decoration 指令生成。
 *
 * 本文件不依赖 store/DOM/editor 实例，只接受纯数据输入，便于 headless vitest 验证。
 */

import type { DiffHunk } from '../../../../utils/diffReviewContract'
import { diffWords, type WordDiffGroup } from '../../../../utils/diffWords'
import { parseMarkdownToIr } from '../core/irParse'
import { irBlockToVisibleText } from '../core/irVisibleText'
import type { BlockGeometry, BlockPosUnit, MarkdownBlockKind } from '../api/facadeTypes'
import type { TopLevelLineSpan } from '../consumers/gitGutterMapping'
import type { DiffDecorationCommand } from './diffProjectionDecorations'
import type { AttributedHunk, BlockWordProjection, WordDisplaySegment } from './diffProjectionTypes'

/** 词级 inline decoration 总数超过该值即整体降级为块级标识。
 *  依据：PM 每笔事务都要对 DecorationSet 做 O(N) 映射；500 是避免高密度 diff 在
 *  大文档连续击键时产生可感延迟的保守阈值（CDP 实机验收时再按手感校准）。 */
export const MAX_WORD_DECORATIONS = 500

/** 只做整块标识、不做词级展开的块类型 */
const BLOCK_ONLY_KINDS = new Set<MarkdownBlockKind>([
  'codeBlock',
  'table',
  'image',
  'equationBlock',
  'hr',
  'htmlTable',
  'pendingInsert',
  'pendingBar'
])

export interface BlockRuntimeInfo {
  key: string
  kind: MarkdownBlockKind
  textHint: string
  units: BlockPosUnit[] | null
  geometry: BlockGeometry | null
}

/**
 * 块内可见文本偏移 → PM 位置。
 * 单元在可见偏移空间连续排布（unit.visibleStart 逐单元累加），边界归属规则：
 * - offset 恰为某单元起点 → 该单元 posStart（起点归后方单元，与插入语义一致）；
 * - offset 在单元内部 → posStart + (offset - visibleStart)；
 * - offset 为末单元终点（全文末尾）→ 末单元 posEnd；
 * - 其余越界位置收敛到末单元 posEnd。
 */
export function pmPosAtVisibleOffset(units: readonly BlockPosUnit[], visibleOffset: number): number | null {
  if (units.length === 0) return null
  if (visibleOffset <= 0) return units[0].posStart
  for (let i = units.length - 1; i >= 0; i--) {
    const unit = units[i]
    const end = unit.visibleStart + unit.text.length
    if (visibleOffset >= end) {
      if (i === units.length - 1 && visibleOffset >= end) {
        // 末单元终点及之后
        if (visibleOffset === end) return unit.posEnd
        return unit.posEnd
      }
      // offset 落在本单元尾部：终点边界归后方单元（循环继续会命中后方单元的起点分支），
      // 这里仅在可见偏移严格小于后方单元起点（不可能，连续排布）时兜底
      return unit.posEnd
    }
    if (visibleOffset >= unit.visibleStart) {
      return unit.posStart + (visibleOffset - unit.visibleStart)
    }
  }
  return units[units.length - 1].posEnd
}

/** hunk 行区间与顶层块行区间是否相交（insert 空区间按插入点相邻行归属） */
function hunkIntersectsSpan(hunk: DiffHunk, span: TopLevelLineSpan): boolean {
  if (hunk.currStart === hunk.currEnd) {
    // 纯删除：curr 为空区间，不参与 D 侧块归属
    return false
  }
  return hunk.currStart <= span.endLine && hunk.currEnd - 1 >= span.startLine
}

/** 删除锚点：删除发生后，锚到「首个 startLine >= currStart」的顶层块（与 gutter 删除锚规则同族） */
function deletionAnchorSpan(hunk: DiffHunk, spans: readonly TopLevelLineSpan[]): TopLevelLineSpan | null {
  for (const span of spans) {
    if (span.startLine >= hunk.currStart) return span
  }
  return spans.length > 0 ? spans[spans.length - 1] : null
}

/** 提取 markdown 片段中第一个可解析块的可见文本；片段跨块/无法解析时返回 null */
export function visibleTextFromMarkdownFragment(markdown: string): string | null {
  if (!markdown.trim()) return ''
  const parsed = parseMarkdownToIr(markdown)
  if (parsed.blocks.length !== 1) return null
  return irBlockToVisibleText(parsed.blocks[0])
}

/** 判断 modify hunk 是否纯格式修改（纯文本不变、源码变） */
export function isFormatOnlyModify(hunk: DiffHunk): boolean {
  if (hunk.kind !== 'modify') return false
  const baseText = visibleTextFromMarkdownFragment(hunk.baseLines.join('\n'))
  const currText = visibleTextFromMarkdownFragment(hunk.currLines.join('\n'))
  if (baseText === null || currText === null) return false
  return baseText === currText && hunk.baseLines.join('\n') !== hunk.currLines.join('\n')
}

/**
 * 行级 hunk + 顶层块行区间 → 块归属后的 hunk。
 * 降级规则（统一实施文档 3.4 / 设计 5.4）：
 * - modify 严格求交：跨块命中多个块时 blockKeys 携带全部覆盖块、blockKey=null（无单一定位块）、
 *   perHunkEnabled=false（只能批量操作）——但**块级整块标识必须投射到全部覆盖块**（设计 5.6：
 *   跨块按整块标识降级，不做跨块行内投影；编辑零可见性是比交互降级更严重的缺陷）；
 * - insert/delete/modify 无命中时降级为就近锚定（首个 startLine >= 变更位置的块，否则末块）——
 *   零文本块（hr/空段落/未填 caption 图片）与代码围栏行等语法前缀不产出 span，
 *   发生在其上的纯插入/删除/仅改围栏行修改仍需要可操作的可见投影；
 *   视觉归属近似但操作语义（行区间手术）不受影响。
 * - spans 为空的极端场景（文档只有零文本块/空段落占位）锚定文档首个顶层块——
 *   保证任何非空 diff 至少有一处可见投影，绝不静默吞掉。
 */
export function attributeHunksToBlocks(
  hunks: readonly DiffHunk[],
  spans: readonly TopLevelLineSpan[],
  blockInfoByKey: ReadonlyMap<string, BlockRuntimeInfo>
): AttributedHunk[] {
  // spans 为空兜底：文档首个顶层块（walkBlocks 文档序填充，Map 迭代序即文档序）
  const spanlessFallbackKey = spans.length === 0 ? (blockInfoByKey.keys().next().value ?? null) : null

  return hunks.map((hunk) => {
    let matched: TopLevelLineSpan[] = []
    if (hunk.kind === 'delete') {
      const anchor = deletionAnchorSpan(hunk, spans)
      matched = anchor ? [anchor] : []
    } else {
      matched = spans.filter((span) => hunkIntersectsSpan(hunk, span))
      if (matched.length === 0) {
        const anchor = deletionAnchorSpan(hunk, spans)
        matched = anchor ? [anchor] : []
      }
    }

    let blockKeys = matched.map((span) => span.key)
    if (blockKeys.length === 0 && spanlessFallbackKey) {
      blockKeys = [spanlessFallbackKey]
    }
    // 单块干净命中时 blockKey 为定位目标；跨块/兜底锚定时 null（无单一块语义），
    // 块级投影由 blockKeys 全量驱动。跨块 hunk 开放逐 hunk 交互：v3 内核后跨块
    // 块级投影已全量实现、行区间手术本就与块归属无关（手术只依赖行号区间），
    // 设计 5.3 禁逐 hunk 的历史理由（归属机器不存在）不再成立——相邻段落的联合
    // 修改是高频编辑形态，禁交互会让主交互路径系统性断裂（端到端实证）。
    const primary = blockKeys.length === 1 ? blockKeys[0] : null
    const primaryInfo = primary ? blockInfoByKey.get(primary) : undefined
    const singleBlock = blockKeys.length === 1
    const formatOnly = singleBlock && isFormatOnlyModify(hunk)
    const kindIsBlockOnly = primaryInfo ? BLOCK_ONLY_KINDS.has(primaryInfo.kind) : false
    const crossBlockModify = hunk.kind === 'modify' && !singleBlock
    const multiBlockHunk = blockKeys.length > 1
    const blockOnly = kindIsBlockOnly || crossBlockModify || multiBlockHunk || formatOnly

    return {
      ...hunk,
      blockKey: primary,
      blockKeys,
      // 只要有任何归属块即可逐 hunk 操作（含跨块/就近锚定）；归属完全失败才禁交互。
      perHunkEnabled: blockKeys.length > 0,
      formatOnly,
      blockOnly
    }
  })
}

/**
 * modify hunk 的词级展示映射。
 * 输入双侧为单块 markdown 片段；提取出的纯文本与编辑器块可见文本不一致时放弃词级投影。
 */
export function buildWordProjectionForBlock(
  hunk: AttributedHunk,
  info: BlockRuntimeInfo
): BlockWordProjection | null {
  if (hunk.kind !== 'modify' || hunk.blockOnly || !hunk.blockKey) return null
  if (!info.units || info.units.length === 0) return null

  const baseVisible = visibleTextFromMarkdownFragment(hunk.baseLines.join('\n'))
  const currVisible = visibleTextFromMarkdownFragment(hunk.currLines.join('\n'))
  if (baseVisible === null || currVisible === null) return null
  // D 侧提取与 facade 可见文本同源性校验：不一致即放弃该块词级高亮，仅保留块级标识
  if (currVisible !== info.textHint) return null
  if (baseVisible === currVisible) return null

  const wordDiff = diffWords(baseVisible, currVisible)
  if (wordDiff.degraded) return null

  const segments: WordDisplaySegment[] = []
  const appendGroup = (group: WordDiffGroup): void => {
    for (const part of group.parts) {
      if (part.kind === 'keep') continue
      segments.push({
        kind: part.kind === 'ins' ? 'ins' : 'del',
        text: part.text,
        currStart: part.currStart,
        currEnd: part.currEnd
      })
    }
  }
  for (const group of wordDiff.groups) {
    if (group.kind === 'change') appendGroup(group)
  }
  if (segments.length === 0) return null
  if (segments.length > MAX_WORD_DECORATIONS) return null
  return { blockKey: hunk.blockKey, segments }
}

export interface BuildCommandsInput {
  hunks: readonly AttributedHunk[]
  wordProjections: ReadonlyMap<string, BlockWordProjection>
  blockInfoByKey: ReadonlyMap<string, BlockRuntimeInfo>
}

/** 块归属后的 diff → PM decoration 指令集（每次重算新鲜生成，不做跨事务持久映射） */
export function buildDiffDecorationCommands(input: BuildCommandsInput): DiffDecorationCommand[] {
  const commands: DiffDecorationCommand[] = []
  let wordDecorationCount = 0

  for (const hunk of input.hunks) {
    const markKind = hunk.formatOnly ? 'format' : hunk.kind === 'insert' ? 'insert' : 'modify'

    // 块级标识投射到归属覆盖的全部块（单块命中即一块；跨块 hunk 逐覆盖块投射——
    // 设计 5.6 降级矩阵：跨块按整块标识降级是可见性兜底，不是交互不可用的理由）。
    // perHunkEnabled=false 仅抑制 hover 按钮，不抑制投影本身。
    // delete hunk 例外：归属块只是就近锚定的邻居（deletionAnchorSpan），其文本与
    // 变更无关——打上 modify 蓝边是视觉失实（宣称未变更文本被改过）。删除内容与
    // hover 操作入口已由幽灵 widget 完整承载（data-diff-hunk 供跨块联动与按钮委托），
    // 锚定块不投射任何块级标识。
    // tagAnchor：hunk 类型角标（新增/格式修改）只投射到文档序首个覆盖块——
    // 原型语义是一个 hunk 一个角标，跨块 hunk 每块重复胶囊是噪音。
    // blockKeys 由行区间升序的 spans 过滤生成，即文档序。
    let anchorInfo: BlockRuntimeInfo | undefined
    let isFirstCoveredBlock = true
    for (const key of hunk.blockKeys) {
      const info = input.blockInfoByKey.get(key)
      if (!info?.geometry || info.geometry.contentPos < 0) continue
      if (!anchorInfo) anchorInfo = info
      if (hunk.kind === 'delete') continue
      commands.push({
        type: 'node-block',
        key: `${hunk.id}-${key}`,
        from: info.geometry.contentPos,
        to: info.geometry.contentPos + info.geometry.contentSize,
        kind: markKind,
        hunkId: hunk.id,
        hoverable: hunk.perHunkEnabled,
        tagAnchor: isFirstCoveredBlock
      })
      isFirstCoveredBlock = false
    }
    if (!anchorInfo) continue

    // 词级与幽灵只挂主要归属块（单块命中语义）；跨块 hunk blockKey 为 null，
    // 词级投影与幽灵锚定本就不展开（跨块行内投影按设计禁止）。
    if (!hunk.blockKey) continue
    const info = input.blockInfoByKey.get(hunk.blockKey)
    if (!info?.geometry) continue

    if (hunk.kind === 'delete') {
      // 整块删除幽灵锚定在归属块的容器起点（顶层块间位置），展示基线原文，不进文档模型。
      commands.push({
        type: 'widget-ghost-block',
        key: hunk.id,
        pos: info.geometry.containerPos,
        markdown: hunk.baseLines.join('\n'),
        hunkId: hunk.id
      })
      continue
    }

    const projection = input.wordProjections.get(hunk.blockKey)
    if (!projection || !info.units) continue
    for (const [index, segment] of projection.segments.entries()) {
      if (wordDecorationCount >= MAX_WORD_DECORATIONS) break
      if (segment.kind === 'ins') {
        const from = pmPosAtVisibleOffset(info.units, segment.currStart)
        const to = pmPosAtVisibleOffset(info.units, segment.currEnd)
        if (from === null || to === null || from >= to) continue
        commands.push({
          type: 'inline-ins',
          key: `${hunk.id}-${index}`,
          from,
          to
        })
      } else {
        const pos = pmPosAtVisibleOffset(info.units, segment.currStart)
        if (pos === null) continue
        commands.push({
          type: 'widget-del-inline',
          key: `${hunk.id}-${index}`,
          pos,
          text: segment.text
        })
      }
      wordDecorationCount += 1
    }
  }

  return commands
}
