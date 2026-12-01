/**
 * Myers 最短编辑路径共享内核与行级 diff 通用工具。
 * 从 gitDiff.ts 逐字提取（gutter 行为字节级回归是硬性约束），供以下消费方复用：
 * - gitDiff.ts：gutter 行标记折叠输出（lineMarks/deletedAfter）
 * - diffLinesStructured.ts：结构化行级 diff（批准/拒绝手术数据源）
 * - diffWords.ts：CJK 词级 diff（纯展示层）
 *
 * 行判等两种编码路径：
 * - linesToExactIds：Map 行内容 → 唯一整数 id，同内容同 id，零碰撞，是结构化手术路径的
 *   唯一合法编码（统一实施文档 3.1 完整性裁决）；benchmark 实证其编码成本低于 FNV，
 *   gitDiff 同样走精确 id。
 * - linesToHashes：FNV-1a 32-bit 行哈希（历史展示路径遗产，保留导出供比对/排查，
 *   生产路径不再使用——碰撞的最坏后果是 gutter 着色错位）。
 */

/** 基准与当前文本任一侧超过 1 MiB 即跳过精细 Diff */
export const MAX_DIFF_BYTES = 1024 * 1024
/** 两侧行数合计超过 20,000×2 即跳过（与 gitDiff 既有口径一致） */
export const MAX_DIFF_LINES = 20_000
/** 存在单行超过 10,000 字符（压缩 JS/JSON）时跳过，防止行哈希与渲染抖动 */
export const MAX_LINE_LENGTH = 10_000
/**
 * Myers 最大编辑距离保护，整体替换/全量格式化时降级为无标记。
 * trace 每层保存 Int32Array 切片，峰值内存 ~O(max * D)；
 * 5,000 步内最坏 ~40MB（20k 行），再大则无 gutter 价值故熔断。
 */
export const MAX_DIFF_STEPS = 5_000

export function normalizeText(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/**
 * LF 归一化后切行；末尾换行产生的空串不视为真实行，两侧统一裁掉避免误判新增/删除。
 */
export function splitLines(text: string): string[] {
  const normalized = normalizeText(text)
  const lines = normalized.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  return lines
}

/** FNV-1a 32-bit 行哈希（遗产展示路径；生产判等请用 linesToExactIds） */
export function hashLine(line: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < line.length; i++) {
    hash ^= line.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** FNV 行哈希批量编码（遗产展示路径；空文件统一为空数组） */
export function linesToHashes(lines: string[]): Uint32Array {
  const hashes = new Uint32Array(lines.length)
  for (let i = 0; i < lines.length; i++) {
    hashes[i] = hashLine(lines[i])
  }
  return hashes
}

/**
 * 精确判等编码：同一字符串映射为同一整数 id（Map 共享编码表，不经哈希，零碰撞）。
 * 结构化 diff 与词级 diff 的唯一合法编码路径。
 */
export function encodeExactIds(
  a: string[],
  b: string[]
): { idsA: Uint32Array; idsB: Uint32Array } {
  const ids = new Map<string, number>()
  let next = 0
  const encode = (lines: string[]): Uint32Array => {
    const out = new Uint32Array(lines.length)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      let id = ids.get(line)
      if (id === undefined) {
        id = next
        next += 1
        ids.set(line, id)
      }
      out[i] = id
    }
    return out
  }
  return { idsA: encode(a), idsB: encode(b) }
}

/**
 * 基于整数数组的 Myers 最短编辑路径。
 * 返回操作序列：0=保留，1=删除旧行，2=插入新行，按旧→新遍历顺序。
 * 超过 maxSteps 时返回 null（调用方熔断降级）。
 */
export function myersDiff(a: Uint32Array, b: Uint32Array, maxSteps: number): Int8Array | null {
  const n = a.length
  const m = b.length
  if (n === 0 && m === 0) return new Int8Array(0)

  // 去掉首尾公共行，缩小搜索空间
  let start = 0
  while (start < n && start < m && a[start] === b[start]) start++
  let endA = n
  let endB = m
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const aMid = a.subarray(start, endA)
  const bMid = b.subarray(start, endB)
  const midN = aMid.length
  const midM = bMid.length

  const ops: number[] = []
  for (let i = 0; i < start; i++) ops.push(0)

  if (midN === 0) {
    for (let i = 0; i < midM; i++) ops.push(2)
  } else if (midM === 0) {
    for (let i = 0; i < midN; i++) ops.push(1)
  } else {
    const max = midN + midM
    const width = 2 * max + 1
    const v = new Int32Array(width)
    const trace: Int32Array[] = []
    let found = -1

    for (let d = 0; d <= max; d++) {
      if (d > maxSteps) return null
      // 每层仅保存 [-d, +d] 范围的 2d+1 个槽位，避免保存整条 2*max+1 导致 ~1.6GB 内存峰值
      trace.push(v.subarray(max - d, max + d + 1).slice())
      for (let k = -d; k <= d; k += 2) {
        const idx = k + max
        let x: number
        if (k === -d || (k !== d && v[idx - 1] < v[idx + 1])) {
          x = v[idx + 1]
        } else {
          x = v[idx - 1] + 1
        }
        let y = x - k
        while (x < midN && y < midM && aMid[x] === bMid[y]) {
          x++
          y++
        }
        v[idx] = x
        if (x >= midN && y >= midM) {
          found = d
          break
        }
      }
      if (found >= 0) break
    }

    if (found < 0) return null

    // 回溯：从最深 d 层往 0 走，重建删除/插入序列（按 k + d 索引压缩后的层切片）
    const midOps: number[] = []
    let x = midN
    let y = midM
    for (let d = found; d > 0; d--) {
      const vD = trace[d]
      const k = x - y
      const idx = k + d
      let prevK: number
      if (k === -d || (k !== d && vD[idx - 1] < vD[idx + 1])) {
        prevK = k + 1
      } else {
        prevK = k - 1
      }
      const prevX = vD[prevK + d]
      const prevY = prevX - prevK
      while (x > prevX && y > prevY) {
        midOps.push(0)
        x--
        y--
      }
      if (x === prevX) {
        midOps.push(2)
        y--
      } else {
        midOps.push(1)
        x--
      }
    }
    while (x > 0 && y > 0) {
      midOps.push(0)
      x--
      y--
    }
    midOps.reverse()
    ops.push(...midOps)
  }

  for (let i = 0; i < n - endA; i++) ops.push(0)
  return Int8Array.from(ops)
}
