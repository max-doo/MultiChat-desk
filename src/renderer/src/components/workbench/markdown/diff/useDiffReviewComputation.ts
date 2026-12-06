/**
 * useDiffReviewComputation —— fm/body 两段结构化 diff 的计算编排（内核无关纯数据层）。
 *
 * 与 useDiffProjection 的分工：
 * - 本 hook 只负责 debounce / IME 组合期暂停 / 大文档 worker 分流 / seq 乱序丢弃，
 *   产出纯数据 sections（bodyHunks + frontmatterHunk + truncated），不触碰任何编辑器；
 * - useDiffProjection 消费 sections 叠加块归属 / 词级映射 / PM decoration 重建；
 * - 大文档源码编辑器分支的审阅 pill（统一计划 5.2 降级通道）直接消费 sections 计数。
 *
 * 模块纪律：markdown/diff/ 内文件严禁 import store——baseline 与 activeFileContent
 * 全部经参数注入，装配层负责 wiring。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { DiffHunk, FrontmatterHunk, StructuredLineOp } from '../../../../utils/diffReviewContract'
import { assembleHunks, diffLinesStructured } from '../../../../utils/diffLinesStructured'
import { splitSectionsLf } from '../../../../utils/diffSurgery'
import type { DiffReviewDiffWorkerResponse } from '../../../../utils/diffReviewDiff.worker'

export const DIFF_REVIEW_RECOMPUTE_DEBOUNCE_MS = 700
export const DIFF_REVIEW_WORKER_LINE_THRESHOLD = 4_000

export interface DiffReviewSectionDiffs {
  bodyHunks: DiffHunk[]
  frontmatterHunk: FrontmatterHunk | null
  truncated: boolean
}

export interface UseDiffReviewComputationParams {
  /** 完整 markdown 源码（store activeFileContent 口径，保留原 EOL） */
  activeFileContent: string
  /**
   * 审阅基线完整文件文本（null=新建文件空基线语义）。
   * undefined=记录未加载/无记录——不计算且清空产物；string|null=按基线计算。
   */
  baselineText: string | null | undefined
  /**
   * IME 组合事件的监听宿主（惰性读取，供编辑器 DOM 未就绪/重建场景换绑）。
   * 省略时永不暂停（源码编辑器分支没有 PM DOM，编辑经 IME 组合在 textarea 上进行，
   * 该 pill 计数晚 700ms 更新不构成问题）。
   */
  getCompositionDom?: () => HTMLElement | null
  /** 冲突未决等前置闸：暂停计算并清空产物 */
  paused?: boolean
}

export function countLines(text: string): number {
  let count = 1
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count += 1
  }
  return count
}

let workerInstance: Worker | null = null
let workerSeq = 0
const workerCallbacks = new Map<number, (response: DiffReviewDiffWorkerResponse) => void>()

function getDiffWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null
  if (!workerInstance) {
    try {
      workerInstance = new Worker(new URL('../../../../utils/diffReviewDiff.worker.ts', import.meta.url), {
        type: 'module'
      })
      workerInstance.onmessage = (event: MessageEvent<DiffReviewDiffWorkerResponse>) => {
        const cb = workerCallbacks.get(event.data.seq)
        if (cb) {
          workerCallbacks.delete(event.data.seq)
          cb(event.data)
        }
      }
    } catch {
      workerInstance = null
    }
  }
  return workerInstance
}

/**
 * fm diff ops + 双侧整段 fm 文本 → 聚合 hunk。
 * baseText/currText 必须是**整段 fm 文本**（splitSectionsLf 提取原样）——
 * fm hunk 操作语义为整段替换（手术层按段换段执行、staleness 校验按整段行级比对），
 * 只放变更行会让校验恒等式（dSections.fm == currText）系统性失配。
 */
function buildFrontmatterHunk(
  fmOps: readonly StructuredLineOp[],
  baseFmLf: string,
  currFmLf: string
): FrontmatterHunk | null {
  const changes = fmOps.filter((op) => op.type !== 'keep')
  if (changes.length === 0) return null
  const baseText = baseFmLf
  const currText = currFmLf
  if (baseText === currText) return null
  const kind: FrontmatterHunk['kind'] = baseText.length === 0 ? 'insert' : currText.length === 0 ? 'delete' : 'modify'
  return { id: 'frontmatter', kind, section: 'frontmatter', baseText, currText }
}

/**
 * 即时 fm hunk 重提取（LF 空间）：fm strip 操作发起前的防陈旧刷新。
 * 背景：渲染层捕获的 frontmatterHunk 来自上一次 debounce 重算——防抖窗口内
 * 点击会拿着过代际的 currText 触发 staleness 校验误失效。fm 规模极小，
 * 点击时刻用当前 activeFileContent 同步重算的成本可忽略（不经过 debounce/worker）。
 * 返回 null 表示当前已无 fm 差异（该变更已消亡/被编辑吸收）。
 */
export function computeFrontmatterHunkLf(baselineText: string | null, activeFileContent: string): FrontmatterHunk | null {
  const baseSections = splitSectionsLf(baselineText ?? '')
  const currSections = splitSectionsLf(activeFileContent)
  const fmDiff = diffLinesStructured(baseSections.fm, currSections.fm)
  if (fmDiff.truncated) return null
  return buildFrontmatterHunk(fmDiff.ops, baseSections.fm, currSections.fm)
}

/**
 * fm/body 两段结构化 diff（纯函数，导出供 headless 口径验证）。
 * fm 提取口径与手术层 staleness 校验同源（splitSectionsLf）——
 * 任何独立实现的 fm 提取都会因尾换行/定界行口径差异造成 fm 操作误 stale。
 */
export function computeSectionDiffs(baselineText: string | null, activeFileContent: string): DiffReviewSectionDiffs {
  // 新建文件（null 基线）按空基线参与 diff；isNewFile 语义由审阅记录携带，
  // 计算层只需把全文 diff 为插入段（设计 3.3）。
  // fm/body 提取统一走 splitSectionsLf（手术层 staleness 校验同源口径）：
  // fm 为定界行之间的纯内容（LF 归一、恒单尾换行规范化），body 为 LF 归一正文。
  const baseSections = splitSectionsLf(baselineText ?? '')
  const currSections = splitSectionsLf(activeFileContent)
  const bodyDiff = diffLinesStructured(baseSections.body, currSections.body)
  const fmDiff = diffLinesStructured(baseSections.fm, currSections.fm)
  return {
    bodyHunks: bodyDiff.truncated ? [] : assembleHunks(bodyDiff.ops, 'body'),
    frontmatterHunk: fmDiff.truncated ? null : buildFrontmatterHunk(fmDiff.ops, baseSections.fm, currSections.fm),
    truncated: bodyDiff.truncated || fmDiff.truncated
  }
}

function computeSectionDiffsFromOps(ops: {
  bodyOps: StructuredLineOp[]
  fmOps: StructuredLineOp[]
  truncated: boolean
  baseFmText?: string
  currFmText?: string
}): DiffReviewSectionDiffs {
  return {
    bodyHunks: ops.truncated ? [] : assembleHunks(ops.bodyOps, 'body'),
    frontmatterHunk: ops.truncated
      ? null
      : buildFrontmatterHunk(ops.fmOps, ops.baseFmText ?? '', ops.currFmText ?? ''),
    truncated: ops.truncated
  }
}

export function useDiffReviewComputation(params: UseDiffReviewComputationParams): DiffReviewSectionDiffs | null {
  const { activeFileContent, baselineText, getCompositionDom, paused } = params
  const [sections, setSections] = useState<DiffReviewSectionDiffs | null>(null)
  const [recomputeNonce, setRecomputeNonce] = useState(0)
  const seqRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const composingRef = useRef(false)
  const pendingDuringCompositionRef = useRef(false)

  const totalLines = useMemo(
    () => countLines(baselineText ?? '') + countLines(activeFileContent),
    [baselineText, activeFileContent]
  )
  const useWorker = totalLines > DIFF_REVIEW_WORKER_LINE_THRESHOLD

  // —— IME 组合期暂停：宿主 DOM 惰性读取（宿主组件重渲染即换绑） ——
  useEffect(() => {
    const dom = getCompositionDom?.()
    if (!dom) return
    const onStart = (): void => {
      composingRef.current = true
    }
    const onEnd = (): void => {
      composingRef.current = false
      if (pendingDuringCompositionRef.current) {
        pendingDuringCompositionRef.current = false
        setRecomputeNonce((n) => n + 1)
      }
    }
    dom.addEventListener('compositionstart', onStart)
    dom.addEventListener('compositionend', onEnd)
    return () => {
      dom.removeEventListener('compositionstart', onStart)
      dom.removeEventListener('compositionend', onEnd)
    }
  }, [getCompositionDom])

  useEffect(() => {
    // 前置闸：记录未加载/暂停态——清空产物且不计算
    if (baselineText === undefined || paused) {
      // 作废在途序列：隐藏/暂停瞬间已发出的 debounce/worker 计算不再落地，
      // 避免浪费一轮投影重建（重新激活时新 effect 会重发序列）
      seqRef.current += 1
      setSections(null)
      return
    }

    const seq = ++seqRef.current

    const compute = (): void => {
      if (seq !== seqRef.current) return

      const finalize = (result: DiffReviewSectionDiffs): void => {
        if (seq !== seqRef.current) return
        setSections(result)
      }

      if (useWorker) {
        const worker = getDiffWorker()
        if (worker) {
          const baseSections = splitSectionsLf(baselineText ?? '')
          const currSections = splitSectionsLf(activeFileContent)
          const requestSeq = ++workerSeq
          workerCallbacks.set(requestSeq, (response) => {
            finalize(
              computeSectionDiffsFromOps({
                bodyOps: response.body.ops,
                fmOps: response.fm.ops,
                truncated: response.body.truncated || response.fm.truncated,
                baseFmText: baseSections.fm,
                currFmText: currSections.fm
              })
            )
          })
          worker.postMessage({
            seq: requestSeq,
            baseFmText: baseSections.fm,
            currFmText: currSections.fm,
            baseBodyText: baseSections.body,
            currBodyText: currSections.body
          })
          return
        }
      }

      finalize(computeSectionDiffs(baselineText ?? null, activeFileContent))
    }

    if (composingRef.current) {
      pendingDuringCompositionRef.current = true
      return
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      if (composingRef.current) {
        pendingDuringCompositionRef.current = true
        return
      }
      compute()
    }, DIFF_REVIEW_RECOMPUTE_DEBOUNCE_MS)

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [activeFileContent, baselineText, paused, useWorker, recomputeNonce])

  return sections
}
