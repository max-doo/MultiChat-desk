/**
 * 结构化行级 diff：批准/拒绝手术与高亮的数据源（统一实施文档 3.2）。
 *
 * 与 gitDiff gutter 展示路径的关键差异：行相等判定直接比较行字符串
 * （diffCore.encodeExactIds 精确 id 编码，零哈希碰撞——统一实施文档 3.1 完整性裁决）。
 *
 * op 分段规则：连续非 keep 区块归并为一段；双侧都有内容为 modify、仅 base 侧为 delete、
 * 仅 curr 侧为 insert；keep 段合并为单条紧凑 op。所有 op 携带双侧行原文数组
 * （手术数据源，keep 也携带以保持契约一致）。
 *
 * 熔断参数与 gitDiff 对齐（1MiB/2万行/单行1万字符/5000步），熔断返回 { ops: [], truncated: true }——
 * 语义为"未知"，严禁被解读为"无差异"。
 */
import type { DiffHunk, StructuredDiffResult, StructuredLineOp } from './diffReviewContract'
import {
  encodeExactIds,
  MAX_DIFF_BYTES,
  MAX_DIFF_LINES,
  MAX_DIFF_STEPS,
  MAX_LINE_LENGTH,
  myersDiff,
  splitLines
} from './diffCore'

/** 两侧文本（LF 归一化在内部完成）→ 结构化行级操作序列 */
export function diffLinesStructured(baseText: string, currText: string): StructuredDiffResult {
  if (baseText.length > MAX_DIFF_BYTES || currText.length > MAX_DIFF_BYTES) {
    return { ops: [], truncated: true }
  }

  const baseLines = splitLines(baseText)
  const currLines = splitLines(currText)

  if (baseLines.length + currLines.length > MAX_DIFF_LINES * 2) {
    return { ops: [], truncated: true }
  }
  if (
    baseLines.some(line => line.length > MAX_LINE_LENGTH) ||
    currLines.some(line => line.length > MAX_LINE_LENGTH)
  ) {
    return { ops: [], truncated: true }
  }

  const { idsA, idsB } = encodeExactIds(baseLines, currLines)
  const rawOps = myersDiff(idsA, idsB, MAX_DIFF_STEPS)
  if (!rawOps) {
    return { ops: [], truncated: true }
  }
  return { ops: buildStructuredOps(rawOps, baseLines, currLines), truncated: false }
}

/**
 * Myers 原始操作序列 → 分段后的结构化 op。
 * keep 合并为单条；连续非零块归并为一段，按双侧行内容归属 modify/delete/insert。
 */
function buildStructuredOps(
  rawOps: Int8Array,
  baseLines: string[],
  currLines: string[]
): StructuredLineOp[] {
  const ops: StructuredLineOp[] = []
  let baseIdx = 0
  let currIdx = 0
  let i = 0

  while (i < rawOps.length) {
    if (rawOps[i] === 0) {
      const keepBaseStart = baseIdx
      const keepCurrStart = currIdx
      while (i < rawOps.length && rawOps[i] === 0) {
        baseIdx++
        currIdx++
        i++
      }
      ops.push({
        type: 'keep',
        baseStart: keepBaseStart,
        baseEnd: baseIdx,
        currStart: keepCurrStart,
        currEnd: currIdx,
        baseLines: baseLines.slice(keepBaseStart, baseIdx),
        currLines: currLines.slice(keepCurrStart, currIdx)
      })
      continue
    }

    // 连续非零块归并为一段（块内删除/插入可能交错，按行内容归属类型，与交错顺序无关）
    const baseStart = baseIdx
    const currStart = currIdx
    while (i < rawOps.length && rawOps[i] !== 0) {
      if (rawOps[i] === 1) {
        baseIdx++
      } else {
        currIdx++
      }
      i++
    }
    const baseLen = baseIdx - baseStart
    const currLen = currIdx - currStart
    ops.push({
      type: baseLen > 0 && currLen > 0 ? 'modify' : baseLen > 0 ? 'delete' : 'insert',
      baseStart,
      baseEnd: baseIdx,
      currStart,
      currEnd: currIdx,
      baseLines: baseLines.slice(baseStart, baseIdx),
      currLines: currLines.slice(currStart, currIdx)
    })
  }
  return ops
}

/**
 * 把连续变更 op 合并为审阅操作单元（hunk）。
 * 合并规则：相邻变更 op 之间间隔不超过 1 行**非空**保留行即并入同一 hunk——间隔保留行并入
 * hunk 覆盖区间（手术按连续区间执行，保留行双侧内容一致，接受/拒绝都不改变它）。
 *
 * 桥接判据的收紧（端到端验收返修）：用于桥接的保留行 trim 后长度必须 > 0。
 * markdown 段落块之间的空行（纯空白行）是块边界分隔符的代理标志，不参与桥接——
 * 否则"修改段 A + 插入段 B"这类两个独立块级变更会跨空行合并成跨块 hunk，投影层无法归属
 * 单块、逐 hunk 交互不可达，与设计 5.3"单段落措辞修改自然落入同一 hunk"的粒度意图矛盾。
 * 如实声明的残余边界：空行被消费进同一个变更 op 内部时（如追加新段落时空行在 insert op
 * 区间内部）属于 op 内跨块，桥接规则不可拆分——跨块 hunk 由此路径仍可能存在，投影层降级
 * 兜底依然需要。
 *
 * kind 推导按 hunk 覆盖区间内容：base 侧为空为 insert、curr 侧为空为 delete、双侧均有内容
 * 为 modify——与契约注释"modify=双侧均有内容的变更段"对齐；因此纯插入变更被保留行桥接
 * 合并后归为 modify（桥接保留行使区间双侧均有内容），这是契约口径的有意裁决。
 *
 * section 由调用方语境决定（body 或 frontmatter 分段独立计算后各自组装）。
 */
export function assembleHunks(
  ops: StructuredLineOp[],
  section: 'body' | 'frontmatter'
): DiffHunk[] {
  const hunks: DiffHunk[] = []
  let members: StructuredLineOp[] = []

  const flush = (): void => {
    if (members.length === 0) return
    const first = members[0]
    const last = members[members.length - 1]
    const baseStart = first.baseStart
    const baseEnd = last.baseEnd
    const currStart = first.currStart
    const currEnd = last.currEnd
    const baseLines = members.flatMap(op => op.baseLines)
    const currLines = members.flatMap(op => op.currLines)
    const kind: DiffHunk['kind'] =
      baseLines.length === 0 ? 'insert' : currLines.length === 0 ? 'delete' : 'modify'
    hunks.push({
      id: `${kind}:${currStart}:${currEnd}:${baseStart}:${baseEnd}`,
      kind,
      section,
      baseStart,
      baseEnd,
      currStart,
      currEnd,
      baseLines,
      currLines
    })
    members = []
  }

  for (let k = 0; k < ops.length; k++) {
    const op = ops[k]
    if (op.type !== 'keep') {
      members.push(op)
      continue
    }
    const keepLen = op.baseEnd - op.baseStart
    const prevIsChange = members.length > 0
    const nextIsChange = k + 1 < ops.length && ops[k + 1].type !== 'keep'
    const allNonBlank = op.baseLines.every(line => line.trim().length > 0)
    if (prevIsChange && nextIsChange && keepLen <= 1 && allNonBlank) {
      // 桥接保留行并入 hunk 覆盖区间
      members.push(op)
      continue
    }
    flush()
  }
  flush()
  return hunks
}

/** 供 Web Worker 调用的序列化消息格式（与 gitDiff.worker 同模式：seq 回显供乱序丢弃） */
export interface StructuredDiffWorkerRequest {
  seq: number
  baseText: string
  currText: string
}

export interface StructuredDiffWorkerResponse {
  seq: number
  /** ops 为纯对象（数组/字符串/数字），天然可序列化，直接传输 */
  ops: StructuredLineOp[]
  truncated: boolean
}

export function runWorkerSideStructuredDiff(
  request: StructuredDiffWorkerRequest
): StructuredDiffWorkerResponse {
  const result = diffLinesStructured(request.baseText, request.currText)
  return { seq: request.seq, ops: result.ops, truncated: result.truncated }
}
