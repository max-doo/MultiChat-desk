/**
 * useDiffReviewComputation 的 diff 输入口径 headless 验证：
 * - fm/body 提取与 w3 手术层 splitSectionsLf 严格同源（定界行剥离 + 恒单尾换行规范化）；
 * - FrontmatterHunk.baseText/currText 即 splitSectionsLf 口径文本，staleness 校验直接可比；
 * - body diff 输入 LF 归一（CRLF 原文不产生幻影 diff）；
 * - 新建文件（null 基线）fm 非空时聚合为 insert 型 fm hunk。
 */

import { describe, it, expect } from 'vitest'
import { computeSectionDiffs } from './useDiffReviewComputation'
import { splitSectionsLf } from '../../../../utils/diffSurgery'

describe('computeSectionDiffs / fm 提取口径收敛（splitSectionsLf 同源）', () => {
  it('fm 差异聚合为一个 hunk，baseText/currText 为去定界行口径', () => {
    const baseline = '---\ntitle: 旧标题\ntags:\n  - a\n---\n正文第一行\n'
    const current = '---\ntitle: 新标题\ntags:\n  - a\n---\n正文第一行\n'
    const result = computeSectionDiffs(baseline, current)
    expect(result.truncated).toBe(false)
    expect(result.frontmatterHunk).not.toBeNull()
    // hunk 文本即 splitSectionsLf 提取的**整段 fm**——w3 校验恒等式（dSections.fm == currText）成立前提
    expect(result.frontmatterHunk!.baseText).toBe(splitSectionsLf(baseline).fm)
    expect(result.frontmatterHunk!.currText).toBe(splitSectionsLf(current).fm)
    // 未变更行（tags）也必须包含在整段文本中（fm 操作是整段替换语义）
    expect(result.frontmatterHunk!.currText).toContain('tags:')
    expect(result.frontmatterHunk!.baseText).not.toContain('---')
    expect(result.frontmatterHunk!.currText).not.toContain('---')
  })

  it('fm 纯新增（baseline 无 fm）聚合为 insert 型', () => {
    const baseline = '正文第一行\n'
    const current = '---\ntitle: 新加的\n---\n正文第一行\n'
    const result = computeSectionDiffs(baseline, current)
    expect(result.frontmatterHunk).not.toBeNull()
    expect(result.frontmatterHunk!.kind).toBe('insert')
    expect(result.frontmatterHunk!.baseText).toBe('')
  })

  it('fm 尾换行口径差异不产生幻影 hunk（恒单尾换行规范化）', () => {
    // 仅定界行/尾换行排版差异，splitSectionsLf 规范化后两侧 fm 文本相等
    const baseline = '---\ntitle: 相同\n---\n正文\n'
    const current = '---\ntitle: 相同\n---\n\n正文\n'
    const result = computeSectionDiffs(baseline, current)
    expect(result.frontmatterHunk).toBeNull()
    // body 差异是真实存在的（空行插入），应体现在 bodyHunks
    expect(result.bodyHunks.length).toBeGreaterThan(0)
  })

  it('CRLF 原文不产生幻影 diff（两侧 LF 归一输入）', () => {
    const baseline = '---\r\ntitle: x\r\n---\r\n正文\r\n'
    const current = '---\ntitle: x\n---\n正文\n'
    const result = computeSectionDiffs(baseline, current)
    expect(result.frontmatterHunk).toBeNull()
    expect(result.bodyHunks).toHaveLength(0)
  })

  it('新建文件（null 基线）全文 diff 为插入段', () => {
    const current = '---\ntitle: 新建\n---\n第一行\n第二行\n'
    const result = computeSectionDiffs(null, current)
    expect(result.truncated).toBe(false)
    expect(result.frontmatterHunk).not.toBeNull()
    expect(result.frontmatterHunk!.kind).toBe('insert')
    expect(result.bodyHunks.length).toBeGreaterThan(0)
    expect(result.bodyHunks.every((hunk) => hunk.kind === 'insert')).toBe(true)
  })

  it('fm/body 同时变更时两段各自产出（fm hunk 与 body hunk 并存）', () => {
    const baseline = '---\ntitle: 旧\n---\n第一段\n'
    const current = '---\ntitle: 新\n---\n第一段改\n'
    const result = computeSectionDiffs(baseline, current)
    expect(result.frontmatterHunk).not.toBeNull()
    expect(result.bodyHunks.length).toBe(1)
    expect(result.bodyHunks[0].section).toBe('body')
  })
})
