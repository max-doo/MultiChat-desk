/**
 * Agent Diff Review 文本手术纯函数层（设计文档 5.5，统一实施文档 3.6/5.2）。
 *
 * 坐标系契约：diff 与手术分两段独立进行——frontmatter 段与 body 段，
 * 各行区间均为 LF 归一化文本内的 0-based 行号、[start, end) 排他开区间。
 * 手术行切分复用 diffCore.splitLines（与 diffLinesStructured 严格同口径）。
 *
 * 重组契约：frontmatter 块与 body 在 LF 空间重组后按原 EOL 展开，
 * 再经 joinMarkdownEnvelope 拼回 BOM/定界行/末尾换行——禁止裸字符串拼接。
 *
 * 本文件无任何 store/DOM/IPC 依赖，可 headless 测试。
 */
import {
  convertEol,
  detectDominantEol,
  extractMarkdownEnvelope,
  joinMarkdownEnvelope,
  parseMarkdownWithFrontmatter,
  type MarkdownEol
} from '../components/workbench/markdown/core/envelope'
import { splitLines } from './diffCore'
import type { DiffHunk } from './diffReviewContract'

/** frontmatter 段的两段文本（LF 空间，定界行之外的纯内容） */
export interface SectionText {
  fm: string
  body: string
}

/**
 * 完整文件文本 → LF 归一化的两段分离文本。
 * fm 只取 `---` 定界行之间的纯内容（不含定界行与其尾换行），无 fm 时为 ''。
 * fm 文本经 splitLines/join 规范化（空尾行归一、恒以单个尾换行结尾）——
 * 该规范化是 fm 段文本的唯一定义，投影层与 staleness 校验必须共用本函数提取，
 * 任何独立实现的 fm 提取都会因尾换行口径差异造成误 stale。
 * body 不做该规范化（末尾换行状态是 round-trip 保真的一部分）。
 */
export function splitSectionsLf(fullText: string): SectionText {
  const { frontmatter, markdownBody } = parseMarkdownWithFrontmatter(fullText)
  const fmRaw = frontmatter === null ? '' : frontmatter
  const fmInner = fmRaw.replace(/^---[ \t]*\r?\n/, '').replace(/\r?\n---[ \t]*(?:\r?\n|$)/, '')
  const fmLines = splitLines(fmInner.replace(/\r\n?/g, '\n'))
  return {
    fm: fmLines.length > 0 ? fmLines.join('\n') + '\n' : '',
    body: markdownBody.replace(/\r\n?/g, '\n')
  }
}

/**
 * LF 空间的 fm 纯内容 → 含定界行的 frontmatter 块（LF 形态）。
 * 空内容返回 null（语义即"无 frontmatter"，信封重组时整块省略）。
 * 定界行后必须有换行与 body 分隔——body 为空时按 hadTrailingNewline 语义同样带尾换行。
 */
export function fmBlockLf(fmLf: string): string | null {
  if (!fmLf) return null
  const inner = fmLf.endsWith('\n') ? fmLf : fmLf + '\n'
  return `---\n${inner}---\n`
}

export interface EnvelopeShape {
  bom: string
  eol: MarkdownEol
  hadTrailingNewline: boolean
}

/** 从任意完整文件文本提取重组所需的信封形状（BOM/主导 EOL/末尾换行）。 */
export function envelopeShapeOf(fullText: string): EnvelopeShape {
  const envelope = extractMarkdownEnvelope(fullText)
  return { bom: envelope.bom, eol: envelope.eol, hadTrailingNewline: envelope.hadTrailingNewline }
}

/**
 * LF 空间的两段手术结果 → 完整文件文本。
 * fm/body 先按信封 EOL 展开，再经 joinMarkdownEnvelope 恢复 BOM/末尾换行。
 */
export function reassembleEnvelope(fmLf: string, bodyLf: string, envelope: EnvelopeShape): string {
  const fmBlock = fmBlockLf(fmLf)
  const frontmatter = fmBlock === null ? null : convertEol(fmBlock, envelope.eol)
  const bodyOut = convertEol(bodyLf, envelope.eol)
  return joinMarkdownEnvelope(
    {
      bom: envelope.bom,
      frontmatter,
      eol: envelope.eol,
      hadTrailingNewline: envelope.hadTrailingNewline
    },
    bodyOut
  )
}

/** 把行数组的 [start, end) 区间替换为 replacement 行，返回新数组（不改动入参）。 */
export function spliceLines(lines: string[], start: number, end: number, replacement: string[]): string[] {
  return [...lines.slice(0, start), ...replacement, ...lines.slice(end)]
}

/**
 * staleness 校验：当前文本在 hunk.currStart..currEnd 区间的行与 hunk.currLines 严格相等。
 * 用户编辑优先——校验失败即放弃操作，不尝试任何自动合并。
 */
export function validateHunkIntervals(sectionTextLf: string, hunk: DiffHunk): boolean {
  const lines = splitLines(sectionTextLf)
  if (hunk.currStart < 0 || hunk.currEnd < hunk.currStart || hunk.currEnd > lines.length) return false
  const expected = hunk.currLines
  const span = hunk.currEnd - hunk.currStart
  if (span !== expected.length) return false
  for (let i = 0; i < span; i++) {
    if (lines[hunk.currStart + i] !== expected[i]) return false
  }
  return true
}

export interface HunkSurgeryResult {
  newDLines: string[]
  newBLines: string[]
}

/**
 * 单个 body hunk 的行级手术（设计 5.5 操作语义表）。
 * 输入为 LF 切行的双侧行数组（调用方已完成信封分离与 validateHunkIntervals）。
 * 返回替换后的双侧行数组（始终返回新数组）。
 *
 * - 接受 modify/insert：D 不动，B 区间吃入 D 侧行
 * - 拒绝 modify：D 区间替换为 B 侧行，B 不动
 * - 拒绝 insert：D 删除该区间，B 不动
 * - 接受 delete：D 不动，B 移除该区间
 * - 拒绝 delete：D 在删除位置插回 B 侧原始行，B 不动
 *
 * 桥接保留行（合并进 hunk 的 1 行 keep）双侧内容一致，接受/拒绝对它均为恒等操作，无需特判。
 */
export function applyHunkOnLines(
  dLines: string[],
  bLines: string[],
  hunk: DiffHunk,
  direction: 'accept' | 'reject'
): HunkSurgeryResult {
  if (direction === 'accept') {
    // B 区间吃入 D 侧行；delete 与 insert 的区间形态天然被同一条 splice 覆盖。
    return {
      newDLines: dLines,
      newBLines: spliceLines(bLines, hunk.baseStart, hunk.baseEnd, hunk.currLines)
    }
  }
  if (hunk.kind === 'delete') {
    // 拒绝删除：在删除锚点（currStart 空区间位置）插回基线行
    return {
      newDLines: spliceLines(dLines, hunk.currStart, hunk.currEnd, hunk.baseLines),
      newBLines: bLines
    }
  }
  if (hunk.kind === 'insert') {
    // 拒绝插入：删除插入行
    return {
      newDLines: spliceLines(dLines, hunk.currStart, hunk.currEnd, []),
      newBLines: bLines
    }
  }
  // 拒绝修改：该区间回滚为基线行（桥接保留行双侧一致，整段替换无额外副作用）
  return {
    newDLines: spliceLines(dLines, hunk.currStart, hunk.currEnd, hunk.baseLines),
    newBLines: bLines
  }
}

/** 行数组 → LF 文本（splitLines 的逆操作：末行后的换行语义由信封承担，这里忠实还原行间分隔） */
export function joinLinesLf(lines: string[]): string {
  if (lines.length === 0) return ''
  return lines.join('\n') + '\n'
}

export interface BatchSurgeryInput {
  /** LF 空间的完整文件文本（含 fm/body 未分离前的完整内容不应传入——调用方先 splitSectionsLf） */
  dSections: SectionText
  bSections: SectionText
  /** 按文件序排列的 body hunk 列表（执行时刻重算的 Fresh diff，不接受陈旧 UI 快照） */
  bodyHunks: DiffHunk[]
  /** fm 段是否存在变更（接受=吃入、拒绝=回滚的整体粒度） */
  fmChanged: boolean
}

export interface BatchSurgeryResult {
  /** LF 空间的两段手术结果 */
  dSections: SectionText
  bSections: SectionText
}

/**
 * 批量接受：全部变更收敛进基线——D 不动，B := D（分段恒等语义）。
 * 设计 5.5：全部接受即"用户批准过的内容成为新的原文"，等价于逐 hunk 接受的终态。
 */
export function batchAcceptAll(input: BatchSurgeryInput): BatchSurgeryResult {
  return {
    dSections: { ...input.dSections },
    bSections: { ...input.dSections }
  }
}

/**
 * 批量拒绝：D := B（分段恒等语义），B 不动。
 * 设计 5.5：全部拒绝即整文回滚到基线，与逐 hunk 全部拒绝的终态一致。
 */
export function batchRejectAll(input: BatchSurgeryInput): BatchSurgeryResult {
  return {
    dSections: { ...input.bSections },
    bSections: { ...input.bSections }
  }
}

/**
 * frontmatter 段整体手术（fm hunk 为整体粒度，不分行内展开）。
 * - 接受：B_fm := D_fm（D 不动）
 * - 拒绝：D_fm := B_fm（B 不动）
 */
export function applyFrontmatterHunk(
  dFmLf: string,
  bFmLf: string,
  direction: 'accept' | 'reject'
): { newDFm: string; newBFm: string } {
  return direction === 'accept'
    ? { newDFm: dFmLf, newBFm: dFmLf }
    : { newDFm: bFmLf, newBFm: bFmLf }
}

/**
 * frontmatter hunk 的 staleness 校验：执行时刻 fm diff 必须仍然非空且双侧与 UI 快照一致。
 * baseText/currText 是契约 FrontmatterHunk 的 LF 文本。
 */
export function validateFrontmatterHunk(
  dFmLf: string,
  bFmLf: string,
  expectedBaseText: string,
  expectedCurrText: string
): boolean {
  return dFmLf === expectedCurrText && bFmLf === expectedBaseText
}

/** 删除锚点换算：delete hunk 的 currStart/currEnd 为空区间，currStart 即插入锚点行号。 */
export function deleteInsertAnchor(hunk: DiffHunk): number {
  return hunk.currStart
}

/**
 * 基于主导 EOL 探测的兜底：完整文件可能为空文本（新建空文件），此时按 LF 处理。
 */
export function eolOfText(fullText: string): MarkdownEol {
  return detectDominantEol(fullText)
}
