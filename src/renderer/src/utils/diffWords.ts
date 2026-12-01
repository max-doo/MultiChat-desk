/**
 * CJK 词级 diff——纯展示层高亮，永不携带操作语义（统一实施文档 3.3）。
 *
 * token 化规则（中文写作场景关键，jsdiff 按空格分词对中文失效是自研的直接理由）：
 * - CJK 字符逐字成 token（含扩展区与兼容表意）；
 * - 拉丁字母/数字连续成词（Unicode 字母数字，CJK 已在上一规则截断）；
 * - 空白连续成 token；
 * - 标点与其余符号单独成 token。
 *
 * 后处理两级：
 * - shift 边界右移：变更窗后随保留串首 token 与窗首 token 相同时窗口右移一位
 *   （保留串长度自然限界终止），重复字串碎片向右收敛；
 * - mergePairs：相邻纯删除+纯插入 run 合并为替换对，输出部件强制"旧词删除线在前、
 *   新词紧跟"的阅读序。
 *
 * 高亮分组合并：相邻变更间隔小于 GROUP_MERGE_KEEP_TOKENS 个保留 token 时并入同一展示组；
 * 该阈值仅影响展示，不影响任何操作边界。
 *
 * 熔断（降级只损失展示精细度，不产生任何错误）：单侧 token 数超过 MAX_WORD_TOKENS，
 * 或 Myers 在 MAX_WORD_STEPS 步内未收敛（预估编辑步上界的保守替代）→ degraded: true，
 * 调用方降级为纯块级标识。
 */

import { encodeExactIds, myersDiff } from './diffCore'

/** 单块任一侧 token 数超过该值即降级 */
export const MAX_WORD_TOKENS = 2_000
/** Myers 最大编辑步保护，超过即降级 */
export const MAX_WORD_STEPS = 800
/** 相邻变更间隔的保留 token 数小于该值时并入同一高亮组 */
export const GROUP_MERGE_KEEP_TOKENS = 3

/**
 * 展示部件（阅读序流中的最小渲染单元）。
 * 字符区间为原始输入文本的 UTF-16 偏移，[start, end) 排他开区间；
 * ins 部件的 base 区间为空（baseStart === baseEnd，定位在插入点），del 部件反之。
 */
export interface WordDiffPart {
  /** keep=双侧共有（不染色）；del=仅基线侧（删除线）；ins=仅当前侧（新增高亮） */
  kind: 'keep' | 'del' | 'ins'
  /** 展示文本（若干连续同类 token 拼接） */
  text: string
  baseStart: number
  baseEnd: number
  currStart: number
  currEnd: number
}

/**
 * 展示分组。kind='change' 的组对应一处高亮单元（可含被小保留间隔桥接的多处变更）；
 * kind='keep' 的组为组间未变更文本。组区间为组内首部件起点到末部件终点。
 */
export interface WordDiffGroup {
  kind: 'keep' | 'change'
  /** 组内部件流；替换对已拆为 del→ins 阅读序部件对 */
  parts: WordDiffPart[]
  baseStart: number
  baseEnd: number
  currStart: number
  currEnd: number
}

export interface WordDiffResult {
  /** 按输入顺序的展示分组序列；degraded 时为空数组（调用方改走纯块级标识） */
  groups: WordDiffGroup[]
  /** 熔断降级标记：token 数或编辑步超阈。语义为"放弃词级高亮"，不是"无差异" */
  degraded: boolean
  /** 两侧 token 数（诊断/测试用） */
  baseTokenCount: number
  currTokenCount: number
}

function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x2e80 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x3000 && cp <= 0x303f) ||
    (cp >= 0x20000 && cp <= 0x2fa1f)
  )
}

const WORD_CHAR_PATTERN = /[\p{L}\p{N}]/u
const WHITESPACE_PATTERN = /\s/u

/**
 * 词级 token 化。手工扫描而非单一正则：`[\p{L}\p{N}]+` 会把 CJK 表意字吞进拉丁词run，
 * 必须在扫描层先判 CJK 逐字，再判字母数字连续。
 */
export function tokenizeWords(text: string): string[] {
  const tokens: string[] = []
  const len = text.length
  let i = 0
  while (i < len) {
    const cp = text.codePointAt(i) as number
    const width = cp > 0xffff ? 2 : 1
    const ch = text.slice(i, i + width)

    if (isCjkCodePoint(cp)) {
      tokens.push(ch)
      i += width
      continue
    }
    if (WORD_CHAR_PATTERN.test(ch)) {
      let end = i + width
      while (end < len) {
        const cp2 = text.codePointAt(end) as number
        if (isCjkCodePoint(cp2)) break
        const w2 = cp2 > 0xffff ? 2 : 1
        if (!WORD_CHAR_PATTERN.test(text.slice(end, end + w2))) break
        end += w2
      }
      tokens.push(text.slice(i, end))
      i = end
      continue
    }
    if (WHITESPACE_PATTERN.test(ch)) {
      let end = i + width
      while (end < len) {
        const cp2 = text.codePointAt(end) as number
        const w2 = cp2 > 0xffff ? 2 : 1
        if (!WHITESPACE_PATTERN.test(text.slice(end, end + w2))) break
        end += w2
      }
      tokens.push(text.slice(i, end))
      i = end
      continue
    }
    tokens.push(ch)
    i += width
  }
  return tokens
}

/** 内部 run 结构：keep 双侧等长同文；del 仅 baseTokens；ins 仅 currTokens；replace 双侧皆有 */
interface WordRun {
  type: 'keep' | 'del' | 'ins' | 'replace'
  baseTokens: string[]
  currTokens: string[]
}

/** Myers 原始操作 → 初始 run 序列（相邻同型合并） */
function buildRuns(
  rawOps: Int8Array,
  baseTokens: string[],
  currTokens: string[]
): WordRun[] {
  const runs: WordRun[] = []
  let baseIdx = 0
  let currIdx = 0

  const push = (type: WordRun['type'], baseTok: string, currTok: string): void => {
    const last = runs[runs.length - 1]
    if (last && last.type === type) {
      if (baseTok !== '') last.baseTokens.push(baseTok)
      if (currTok !== '') last.currTokens.push(currTok)
    } else {
      runs.push({
        type,
        baseTokens: baseTok !== '' ? [baseTok] : [],
        currTokens: currTok !== '' ? [currTok] : []
      })
    }
  }

  for (let i = 0; i < rawOps.length; i++) {
    if (rawOps[i] === 0) {
      push('keep', baseTokens[baseIdx], currTokens[currIdx])
      baseIdx++
      currIdx++
    } else if (rawOps[i] === 1) {
      push('del', baseTokens[baseIdx], '')
      baseIdx++
    } else {
      push('ins', '', currTokens[currIdx])
      currIdx++
    }
  }
  return runs
}

/**
 * shift 边界右移：纯 ins/del run 后随 keep run 时，若变更窗首 token 与保留串首 token 相同，
 * 变更窗右移一位（run 内 token 左旋，保留 token 前移一位并入前方 keep）。保留串长度自然
 * 限界终止，不跨越后续变更区——重复字串（"了了了"类）碎片向右收敛。
 */
function shiftRunsRight(runs: WordRun[]): void {
  for (let idx = 0; idx < runs.length; idx++) {
    const run = runs[idx]
    if (run.type !== 'ins' && run.type !== 'del') continue
    const keep = runs[idx + 1]
    if (!keep || keep.type !== 'keep') continue

    const ownTokens = run.type === 'ins' ? run.currTokens : run.baseTokens
    while (keep.baseTokens.length > 0 && ownTokens.length > 0 && ownTokens[0] === keep.baseTokens[0]) {
      // 变更窗右移一位：窗首 token 旋至窗尾；保留串首 token 移到变更窗之前的 keep 末尾
      const moved = ownTokens.shift() as string
      ownTokens.push(moved)
      keep.baseTokens.shift()
      keep.currTokens.shift()
      const prev = runs[idx - 1]
      if (prev && prev.type === 'keep') {
        prev.baseTokens.push(moved)
        prev.currTokens.push(moved)
      } else {
        runs.splice(idx, 0, { type: 'keep', baseTokens: [moved], currTokens: [moved] })
        idx++
      }
    }
  }
}

/** 丢弃空 run 并合并相邻同型 run（shift 后保留串可能被耗尽，导致同型变更相邻） */
function normalizeRuns(runs: WordRun[]): WordRun[] {
  const out: WordRun[] = []
  for (const run of runs) {
    const size =
      run.type === 'ins' ? run.currTokens.length : run.type === 'del' ? run.baseTokens.length : run.baseTokens.length + run.currTokens.length
    if (size === 0) continue
    const last = out[out.length - 1]
    if (last && last.type === run.type) {
      last.baseTokens.push(...run.baseTokens)
      last.currTokens.push(...run.currTokens)
    } else {
      out.push({ type: run.type, baseTokens: [...run.baseTokens], currTokens: [...run.currTokens] })
    }
  }
  return out
}

/**
 * mergePairs：相邻纯删除+纯插入 run（任一先后顺序）合并为替换对。
 * 展示层语义化——替换对内输出时强制 del 部件在前、ins 部件在后（阅读序裁决）。
 */
function mergePairs(runs: WordRun[]): WordRun[] {
  const out: WordRun[] = []
  let i = 0
  while (i < runs.length) {
    const run = runs[i]
    const next = runs[i + 1]
    if (next && ((run.type === 'del' && next.type === 'ins') || (run.type === 'ins' && next.type === 'del'))) {
      const delRun = run.type === 'del' ? run : next
      const insRun = run.type === 'ins' ? run : next
      out.push({
        type: 'replace',
        baseTokens: [...delRun.baseTokens],
        currTokens: [...insRun.currTokens]
      })
      i += 2
      continue
    }
    out.push(run)
    i++
  }
  return out
}

/**
 * run 序列 → 展示分组。间隔小于 GROUP_MERGE_KEEP_TOKENS 个保留 token 的相邻变更并入同一组，
 * 桥接保留 token 作为 keep 部件留在组内；其余保留 run 独立成 keep 组。
 */
function buildGroups(runs: WordRun[]): WordDiffGroup[] {
  const groups: WordDiffGroup[] = []
  let current: WordDiffPart[] = []
  let currentIsChange = false
  let basePos = 0
  let currPos = 0

  const flush = (): void => {
    if (current.length === 0) return
    groups.push({
      kind: currentIsChange ? 'change' : 'keep',
      parts: current,
      baseStart: current[0].baseStart,
      baseEnd: current[current.length - 1].baseEnd,
      currStart: current[0].currStart,
      currEnd: current[current.length - 1].currEnd
    })
    current = []
    currentIsChange = false
  }

  const emitPart = (kind: WordDiffPart['kind'], text: string): void => {
    if (text === '') return
    const part: WordDiffPart = {
      kind,
      text,
      baseStart: basePos,
      baseEnd: basePos,
      currStart: currPos,
      currEnd: currPos
    }
    if (kind !== 'ins') {
      part.baseEnd = basePos + text.length
      basePos = part.baseEnd
    }
    if (kind !== 'del') {
      part.currEnd = currPos + text.length
      currPos = part.currEnd
    }
    current.push(part)
  }

  for (let idx = 0; idx < runs.length; idx++) {
    const run = runs[idx]
    if (run.type === 'keep') {
      const keepLen = run.baseTokens.length
      const next = runs[idx + 1]
      const bridges = currentIsChange && keepLen < GROUP_MERGE_KEEP_TOKENS && next !== undefined && next.type !== 'keep'
      if (!bridges) flush()
      emitPart('keep', run.baseTokens.join(''))
      if (!bridges) flush()
      continue
    }
    currentIsChange = true
    if (run.type === 'del') {
      emitPart('del', run.baseTokens.join(''))
    } else if (run.type === 'ins') {
      emitPart('ins', run.currTokens.join(''))
    } else {
      // replace：强制"旧词删除线在前、新词紧跟"的阅读序
      emitPart('del', run.baseTokens.join(''))
      emitPart('ins', run.currTokens.join(''))
    }
  }
  flush()
  return groups
}

/**
 * 计算单块（modified 块粒度）的词级 diff。输入为双侧纯文本或源码片段；
 * 输出仅服务展示层红绿高亮，永不携带操作语义。
 */
export function diffWords(baseText: string, currText: string): WordDiffResult {
  const baseTokens = tokenizeWords(baseText)
  const currTokens = tokenizeWords(currText)
  const counts = { baseTokenCount: baseTokens.length, currTokenCount: currTokens.length }

  if (baseTokens.length > MAX_WORD_TOKENS || currTokens.length > MAX_WORD_TOKENS) {
    return { groups: [], degraded: true, ...counts }
  }

  const { idsA, idsB } = encodeExactIds(baseTokens, currTokens)
  const rawOps = myersDiff(idsA, idsB, MAX_WORD_STEPS)
  if (!rawOps) {
    return { groups: [], degraded: true, ...counts }
  }

  const runs = buildRuns(rawOps, baseTokens, currTokens)
  shiftRunsRight(runs)
  const normalized = normalizeRuns(runs)
  const paired = mergePairs(normalized)
  const groups = buildGroups(paired)
  return { groups, degraded: false, ...counts }
}
