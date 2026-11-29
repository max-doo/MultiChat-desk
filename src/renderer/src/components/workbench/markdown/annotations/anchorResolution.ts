/**
 * 批注锚点三级解析流水线（对照《workbench-annotation-anchor-lifecycle-design》第 6 章）。
 *
 *   ① 优先级一：position tracker 当前范围（替代 Lexical MarkNode 当前范围）
 *   ② 优先级二：压缩坐标系精确匹配（resolveAnnotationAnchors，shared 原样复用）
 *   ③ 优先级三：有限模糊匹配（document 且 allowFuzzy，shared 原样复用）
 *
 * 与 Lexical 版的三处语义差异（设计文档 §4.5 论证）：
 * - tracker 是创建起就完整的连续区间，不存在「分离片段合并/副本剥离」形态——
 *   复制粘贴的副本不携带投影（投影不在文档里），该路径整体退役；
 * - 漂移容差增加 retention >= 0.5 校验（quote 3-gram 在 tracker 内容中的保留率），
 *   收紧 Lexical 版的无脑原位容差——undo 部分恢复等场景防止把退化区间误当锚点；
 * - overlap 裁决取消：交叠批注在 Decoration 方案下天然共存（弃用 PM mark 的直接收益）。
 */

import type {
  Annotation,
  AnnotationAnchorReason,
  AnnotationAnchorState
} from '../../../../../../shared/types/annotations'
import {
  compactAnnotationText,
  compactWithOffsets,
  resolveAnnotationAnchors,
  type CompactTextIndex
} from '../../../../../../shared/utils/annotationAnchors'
import type { AnnotationTextModel } from './pmTextModel'
import type { AnnotationTracker } from './annotationDecorations'

// —————————————————————————————— 输出类型 ——————————————————————————————

export interface AnnotationResolutionResult {
  id: string
  state: AnnotationAnchorState
  reason?: AnnotationAnchorReason
  /** PM 位置域（可定位时存在；直接作为 projection 登记坐标，零往返误差） */
  fromPos?: number
  toPos?: number
  /** 可见文本坐标域（quote/anchor 回灌用） */
  textStart?: number
  textEnd?: number
}

/** 优先级一漂移容差：quote 的 3-gram 在 tracker 内容中的保留率下限（设计文档 §4.5①） */
export const DRIFT_RETENTION_THRESHOLD = 0.5

// —————————————————————————————— trigram 保留率 ——————————————————————————————

function trigrams(text: string): Set<string> {
  const result = new Set<string>()
  for (let i = 0; i + 3 <= text.length; i += 1) result.add(text.slice(i, i + 3))
  return result
}

/**
 * quote（压缩坐标系）的 3-gram 在 candidate（压缩后）中的保留率。
 * 短文本（压缩后不足 3 字符）退化为包含判定。
 */
export function retentionOf(quoteCompact: string, candidateText: string): number {
  if (!quoteCompact) return 0
  const candidateCompact = compactAnnotationText(candidateText)
  if (!candidateCompact) return 0
  if (quoteCompact.length < 3) {
    return candidateCompact.includes(quoteCompact) ? 1 : 0
  }
  const quoteGrams = trigrams(quoteCompact)
  if (!quoteGrams.size) return 0
  const candidateGrams = trigrams(candidateCompact)
  let overlap = 0
  for (const gram of quoteGrams) {
    if (candidateGrams.has(gram)) overlap += 1
  }
  return overlap / quoteGrams.size
}

// —————————————————————————————— 优先级一：tracker 当前范围 ——————————————————————————————

export interface TrackerHit {
  fromPos: number
  toPos: number
  textStart: number
  textEnd: number
  /** tracker 区间内容是否与 quote 压缩一致（区分精确/漂移容差，诊断用） */
  exactMatch: boolean
}

/**
 * 从 position tracker 还原标注范围。
 * 对照设计文档 §6.2 的语义映射：
 * - 「区间压缩文本与 quote 精确相同」→ 完整命中；
 * - 「只剩一个连续区间但文本已漂移」→ retention 校验后原位容差；
 * - 「多组互不衔接片段 / 不截取半截冒充」→ Decoration 方案无此形态（tracker 天然连续），
 *   坍缩 tracker 直接判 miss 落入全文解析。
 */
export function resolveFromTracker(
  annotation: Pick<Annotation, 'id' | 'quote'>,
  tracker: AnnotationTracker | undefined,
  model: AnnotationTextModel
): TrackerHit | null {
  if (!tracker || tracker.empty) return null
  if (tracker.from >= tracker.to) return null

  const rangeText = model.visibleTextInRange(tracker.from, tracker.to)
  if (!rangeText) return null
  const expected = compactAnnotationText(annotation.quote)
  const exactMatch = expected.length > 0 && compactAnnotationText(rangeText) === expected
  if (!exactMatch) {
    // 漂移容差：retention 不足即不可信，交给全文解析
    if (expected.length > 0 && retentionOf(expected, rangeText) < DRIFT_RETENTION_THRESHOLD) {
      return null
    }
  }

  const textStart = model.textOffsetAtPmPos(tracker.from)
  const textEnd = model.textOffsetAtPmPos(tracker.to)
  if (textStart === null || textEnd === null || textEnd <= textStart) return null
  return { fromPos: tracker.from, toPos: tracker.to, textStart, textEnd, exactMatch }
}

// —————————————————————————————— 全量解析 ——————————————————————————————

export interface ResolveAllOptions {
  /** 各 id 的当前 tracker（插件状态快照） */
  trackers: ReadonlyMap<string, AnnotationTracker>
  /** 预计算的压缩索引（多条解析共享，调用方按文本模型构建一次） */
  precomputedCompact?: CompactTextIndex
}

/**
 * 解析全部批注（document 与 source 混合传入；document 允许模糊匹配，source 仅精确——
 * 对照 Lexical 版 resolveProjectedAnnotations 的 allowFuzzy 分区语义）。
 */
export function resolveAnnotationsOnModel(
  annotations: Array<Pick<Annotation, 'id' | 'quote' | 'anchor' | 'scope'>>,
  model: AnnotationTextModel,
  options: ResolveAllOptions
): AnnotationResolutionResult[] {
  if (!annotations.length) return []
  const compact = options.precomputedCompact ?? compactWithOffsets(model.text)

  // 全文解析一次批量执行（压缩索引共享）
  const fullTextResults = new Map(
    resolveAnnotationAnchors(
      model.text,
      annotations,
      { allowFuzzy: false, precomputedCompact: compact },
      compact
    ).map((result) => [result.id, result])
  )
  // 模糊匹配单独一轮：仅 document 且精确未命中的条目（对照 Lexical 版逐条 allowFuzzy 语义）
  const fuzzyTargets = annotations.filter(
    (annotation) =>
      annotation.scope === 'document' &&
      fullTextResults.get(annotation.id)?.start === undefined
  )
  const fuzzyResults = new Map(
    fuzzyTargets.length
      ? resolveAnnotationAnchors(
          model.text,
          fuzzyTargets,
          { allowFuzzy: true, precomputedCompact: compact },
          compact
        ).map((result) => [result.id, result])
      : []
  )

  return annotations.map((annotation) => {
    // ① 优先级一：tracker 当前范围
    if (annotation.scope === 'document') {
      const hit = resolveFromTracker(annotation, options.trackers.get(annotation.id), model)
      if (hit) {
        return {
          id: annotation.id,
          state: 'anchored' as const,
          fromPos: hit.fromPos,
          toPos: hit.toPos,
          textStart: hit.textStart,
          textEnd: hit.textEnd
        }
      }
    }

    // ② 优先级二：精确匹配
    const exact = fullTextResults.get(annotation.id)
    if (exact && exact.start !== undefined && exact.end !== undefined) {
      const fromPos = model.pmPosAtOffsetStart(exact.start)
      const toPos = model.pmPosAtOffsetEnd(exact.end)
      if (fromPos !== null && toPos !== null && toPos > fromPos) {
        return {
          id: annotation.id,
          state: exact.state,
          reason: exact.reason,
          fromPos,
          toPos,
          textStart: exact.start,
          textEnd: exact.end
        }
      }
    }
    if (exact?.state === 'ambiguous') {
      return { id: annotation.id, state: 'ambiguous' }
    }

    // ③ 优先级三：有限模糊（document only）
    if (annotation.scope === 'document') {
      const fuzzy = fuzzyResults.get(annotation.id)
      if (fuzzy && fuzzy.start !== undefined && fuzzy.end !== undefined) {
        const fromPos = model.pmPosAtOffsetStart(fuzzy.start)
        const toPos = model.pmPosAtOffsetEnd(fuzzy.end)
        if (fromPos !== null && toPos !== null && toPos > fromPos) {
          return {
            id: annotation.id,
            state: fuzzy.state,
            reason: fuzzy.reason,
            fromPos,
            toPos,
            textStart: fuzzy.start,
            textEnd: fuzzy.end
          }
        }
      }
      if (fuzzy?.state === 'ambiguous') {
        return { id: annotation.id, state: 'ambiguous' }
      }
    }

    return {
      id: annotation.id,
      state: 'unlocated' as const,
      reason: 'not-found' as const
    }
  })
}
