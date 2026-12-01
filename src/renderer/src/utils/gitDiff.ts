/**
 * Git 行内/块级变更标记的 Diff 计算。
 * - Myers 内核与熔断参数已提取至 diffCore.ts 共享；行级结构化 diff 在 diffLinesStructured.ts。
 * - 本模块的折叠输出（lineMarks/deletedAfter）从结构化结果派生，保证单一事实源
 *   （统一实施文档 3.2）；输出与原实现字节级一致，由快照回归测试锁定。
 * - 行判等经 diffCore.encodeExactIds 精确 id 编码（不经 FNV 哈希）——benchmark 实证精确
 *   编码成本低于 FNV 逐字符哈希循环，且消除碰撞导致的 gutter 错色风险。
 */

import { diffLinesStructured } from './diffLinesStructured'
import type { StructuredLineOp } from './diffReviewContract'

/** 大文件分流阈值：总行数超过该值时由调用方派发到 Web Worker */
export const GIT_DIFF_WORKER_LINE_THRESHOLD = 4_000

export interface GitLineDiffResult {
  /** 每行（新文件 0-indexed）的标记；无标记为 undefined */
  lineMarks: Array<'added' | 'modified' | undefined>
  /** 纯删除指示：key 为新文件行号，value 为该删除点被移除的旧行数 */
  deletedAfter: Map<number, number>
  /** 因熔断保护被跳过（不显示标记） */
  truncated: boolean
}

/**
 * 计算行级 Diff；两侧文本均需已在外部保证是「可比文本」
 * （基线来自 Git Index 或已保存文本，当前为编辑器内存文本）。
 */
export function computeGitLineDiff(
  baselineText: string,
  currentText: string
): GitLineDiffResult {
  const structured = diffLinesStructured(baselineText, currentText)
  if (structured.truncated) {
    return { lineMarks: [], deletedAfter: new Map(), truncated: true }
  }
  const { lineMarks, deletedAfter } = foldStructuredOps(structured.ops)
  return { lineMarks, deletedAfter, truncated: false }
}

/**
 * 结构化 op → VSCode 风格的行标记折叠（与原 buildResult 逐条对齐，字节级回归口径）：
 * 每个变更 op 对应原 Myers 序列中的一个连续非零块：前 min(del,ins) 行标 modified，
 * 多出插入标 added，多出删除锚 deletedAfter 到块后仍存在的第一行（或文件末尾上一行）。
 */
function foldStructuredOps(
  ops: StructuredLineOp[]
): { lineMarks: Array<'added' | 'modified' | undefined>; deletedAfter: Map<number, number> } {
  const newLineCount = ops.length > 0 ? ops[ops.length - 1].currEnd : 0
  const lineMarks: Array<'added' | 'modified' | undefined> = new Array(newLineCount)
  const deletedAfter = new Map<number, number>()

  for (const op of ops) {
    if (op.type === 'keep') continue
    const delCount = op.baseEnd - op.baseStart
    const insCount = op.currEnd - op.currStart
    const blockNewStart = op.currStart
    const modified = Math.min(delCount, insCount)
    for (let j = 0; j < modified; j++) {
      lineMarks[blockNewStart + j] = 'modified'
    }
    for (let j = modified; j < insCount; j++) {
      lineMarks[blockNewStart + j] = 'added'
    }
    if (delCount > insCount) {
      const anchor = Math.min(blockNewStart + insCount, newLineCount - 1)
      if (anchor >= 0) {
        deletedAfter.set(anchor, (deletedAfter.get(anchor) ?? 0) + (delCount - insCount))
      }
    }
  }
  return { lineMarks, deletedAfter }
}

/** 供 Web Worker 调用的序列化消息格式 */
export interface GitDiffWorkerRequest {
  seq: number
  baselineText: string
  currentText: string
}

export interface GitDiffWorkerResponse {
  seq: number
  lineMarks: Array<'added' | 'modified' | null>
  deletedAfter: Array<[number, number]>
  truncated: boolean
}

export function runWorkerSideDiff(request: GitDiffWorkerRequest): GitDiffWorkerResponse {
  const result = computeGitLineDiff(request.baselineText, request.currentText)
  return {
    seq: request.seq,
    lineMarks: result.lineMarks.map(mark => mark ?? null),
    deletedAfter: Array.from(result.deletedAfter.entries()),
    truncated: result.truncated
  }
}
