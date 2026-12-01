/**
 * diffSurgery 纯函数测试：操作语义表全组合、批量、fm 整体、信封重组（CRLF/BOM/末尾换行）、
 * 桥接保留行、staleness 校验。
 */
import { describe, expect, it } from 'vitest'
import { splitLines } from './diffCore'
import {
  applyFrontmatterHunk,
  applyHunkOnLines,
  batchAcceptAll,
  batchRejectAll,
  deleteInsertAnchor,
  envelopeShapeOf,
  fmBlockLf,
  joinLinesLf,
  reassembleEnvelope,
  splitSectionsLf,
  spliceLines,
  validateFrontmatterHunk,
  validateHunkIntervals
} from './diffSurgery'
import type { DiffHunk } from './diffReviewContract'

function hunk(partial: Partial<DiffHunk> & Pick<DiffHunk, 'kind' | 'baseStart' | 'baseEnd' | 'currStart' | 'currEnd' | 'baseLines' | 'currLines'>): DiffHunk {
  return {
    id: `${partial.kind}:${partial.currStart}:${partial.currEnd}:${partial.baseStart}:${partial.baseEnd}`,
    section: 'body',
    ...partial
  } as DiffHunk
}

describe('splitSectionsLf / 信封分离', () => {
  it('无 fm 文件 fm 为空串，body 归一化 LF', () => {
    const sections = splitSectionsLf('第一段\r\n第二行\n')
    expect(sections.fm).toBe('')
    expect(sections.body).toBe('第一段\n第二行\n')
  })

  it('fm 命中时只取定界行内纯内容', () => {
    const sections = splitSectionsLf('---\r\ntitle: 测试\r\n---\r\n正文\r\n')
    expect(sections.fm).toBe('title: 测试\n')
    expect(sections.body).toBe('正文\n')
  })

  it('BOM 不影响分离', () => {
    const sections = splitSectionsLf('﻿---\ntitle: x\n---\nbody\n')
    expect(sections.fm).toBe('title: x\n')
    expect(sections.body).toBe('body\n')
  })

  it('body 无末尾换行时忠实保留', () => {
    const sections = splitSectionsLf('无尾换行')
    expect(sections.body).toBe('无尾换行')
  })
})

describe('reassembleEnvelope / 重组', () => {
  it('CRLF 文件重组后 EOL 保持 CRLF', () => {
    const out = reassembleEnvelope('', '甲\n乙\n', { bom: '', eol: '\r\n', hadTrailingNewline: true })
    expect(out).toBe('甲\r\n乙\r\n')
  })

  it('LF 文件重组后保持 LF', () => {
    const out = reassembleEnvelope('', '甲\n乙\n', { bom: '', eol: '\n', hadTrailingNewline: true })
    expect(out).toBe('甲\n乙\n')
  })

  it('BOM 保留在文首', () => {
    const out = reassembleEnvelope('', 'x\n', { bom: '﻿', eol: '\n', hadTrailingNewline: true })
    expect(out.startsWith('﻿')).toBe(true)
  })

  it('fm 重组带回定界行且与 body 分隔', () => {
    const out = reassembleEnvelope('title: 测试\n', '正文\n', { bom: '', eol: '\n', hadTrailingNewline: true })
    expect(out).toBe('---\ntitle: 测试\n---\n正文\n')
  })

  it('fm 为空时整块省略', () => {
    const out = reassembleEnvelope('', '正文\n', { bom: '', eol: '\n', hadTrailingNewline: true })
    expect(out).toBe('正文\n')
  })

  it('原无末尾换行的文件重组后不捏造尾换行', () => {
    const out = reassembleEnvelope('', '尾行', { bom: '', eol: '\n', hadTrailingNewline: false })
    expect(out).toBe('尾行')
  })

  it('round-trip：信封分离+恒等重组还原原文（CRLF+BOM+fm）', () => {
    const original = '﻿---\r\ntitle: 稿\r\n---\r\n正文一\r\n正文二\r\n'
    const sections = splitSectionsLf(original)
    const out = reassembleEnvelope(sections.fm, sections.body, envelopeShapeOf(original))
    expect(out).toBe(original)
  })

  it('round-trip：LF 无 fm 无 BOM 样本', () => {
    const original = '第一行\n第二行\n'
    const sections = splitSectionsLf(original)
    expect(reassembleEnvelope(sections.fm, sections.body, envelopeShapeOf(original))).toBe(original)
  })

  it('round-trip：无末尾换行样本', () => {
    const original = '第一行\n尾行'
    const sections = splitSectionsLf(original)
    expect(reassembleEnvelope(sections.fm, sections.body, envelopeShapeOf(original))).toBe(original)
  })
})

describe('fmBlockLf', () => {
  it('空内容返回 null', () => {
    expect(fmBlockLf('')).toBeNull()
  })
  it('非空内容包裹定界行且内部保证尾换行', () => {
    expect(fmBlockLf('title: x')).toBe('---\ntitle: x\n---\n')
  })
})

describe('spliceLines / joinLinesLf', () => {
  it('区间替换语义', () => {
    expect(spliceLines(['a', 'b', 'c'], 1, 2, ['x', 'y'])).toEqual(['a', 'x', 'y', 'c'])
  })
  it('空区间插入', () => {
    expect(spliceLines(['a', 'c'], 1, 1, ['b'])).toEqual(['a', 'b', 'c'])
  })
  it('空替换即删除', () => {
    expect(spliceLines(['a', 'b', 'c'], 1, 2, [])).toEqual(['a', 'c'])
  })
  it('joinLinesLf 为 splitLines 逆操作', () => {
    const text = '甲\n乙\n丙\n'
    expect(joinLinesLf(splitLines(text))).toBe(text)
  })
})

describe('validateHunkIntervals / staleness', () => {
  const dText = '一\n二\n三\n四\n'
  const modify = hunk({
    kind: 'modify', baseStart: 1, baseEnd: 2, currStart: 1, currEnd: 2,
    baseLines: ['旧二'], currLines: ['二']
  })
  it('区间内容一致通过', () => {
    expect(validateHunkIntervals(dText, modify)).toBe(true)
  })
  it('用户编辑改变区间内容后拒绝', () => {
    const edited = '一\n二手\n三\n四\n'
    expect(validateHunkIntervals(edited, modify)).toBe(false)
  })
  it('区间长度漂移拒绝', () => {
    // 覆盖两行的 hunk，用户在区间内插行后区间内容与 hunk.currLines 不匹配
    const twoLine = hunk({
      kind: 'modify', baseStart: 1, baseEnd: 3, currStart: 1, currEnd: 3,
      baseLines: ['旧二', '旧三'], currLines: ['二', '三']
    })
    expect(validateHunkIntervals(dText, twoLine)).toBe(true)
    const edited = '一\n二\n插入行\n三\n四\n'
    expect(validateHunkIntervals(edited, twoLine)).toBe(false)
  })
  it('delete hunk 空区间（currStart==currEnd）恒通过锚点校验', () => {
    const del = hunk({
      kind: 'delete', baseStart: 1, baseEnd: 2, currStart: 1, currEnd: 1,
      baseLines: ['被删行'], currLines: []
    })
    expect(validateHunkIntervals(dText, del)).toBe(true)
  })
})

describe('applyHunkOnLines / 操作语义表', () => {
  // 场景基线：B = [b0,b1,b2,b3]，D = [b0,d1,b2,b3,d4]（b1→d1 修改、尾部 d4 插入）
  const bLines = ['b0', 'b1', 'b2', 'b3']
  const dLines = ['b0', 'd1', 'b2', 'b3', 'd4']

  it('接受 modify：D 不动，B 区间吃入 D 侧行', () => {
    const modify = hunk({
      kind: 'modify', baseStart: 1, baseEnd: 2, currStart: 1, currEnd: 2,
      baseLines: ['b1'], currLines: ['d1']
    })
    const result = applyHunkOnLines(dLines, bLines, modify, 'accept')
    expect(result.newDLines).toBe(dLines)
    expect(result.newBLines).toEqual(['b0', 'd1', 'b2', 'b3'])
  })

  it('拒绝 modify：D 回滚为基线行，B 不动', () => {
    const modify = hunk({
      kind: 'modify', baseStart: 1, baseEnd: 2, currStart: 1, currEnd: 2,
      baseLines: ['b1'], currLines: ['d1']
    })
    const result = applyHunkOnLines(dLines, bLines, modify, 'reject')
    expect(result.newDLines).toEqual(['b0', 'b1', 'b2', 'b3', 'd4'])
    expect(result.newBLines).toBe(bLines)
  })

  it('接受 insert：D 不动，B 吃入插入行', () => {
    const insert = hunk({
      kind: 'insert', baseStart: 4, baseEnd: 4, currStart: 4, currEnd: 5,
      baseLines: [], currLines: ['d4']
    })
    const result = applyHunkOnLines(dLines, bLines, insert, 'accept')
    expect(result.newDLines).toBe(dLines)
    expect(result.newBLines).toEqual(['b0', 'b1', 'b2', 'b3', 'd4'])
  })

  it('拒绝 insert：D 删除插入行，B 不动', () => {
    const insert = hunk({
      kind: 'insert', baseStart: 4, baseEnd: 4, currStart: 4, currEnd: 5,
      baseLines: [], currLines: ['d4']
    })
    const result = applyHunkOnLines(dLines, bLines, insert, 'reject')
    expect(result.newDLines).toEqual(['b0', 'd1', 'b2', 'b3'])
    expect(result.newBLines).toBe(bLines)
  })

  it('接受 delete：D 不动，B 移除该区间', () => {
    // B = [x0, x1, x2]，D = [x0, x2]（x1 被删，锚点在 curr 行 1 的空区间）
    const bDel = ['x0', 'x1', 'x2']
    const dDel = ['x0', 'x2']
    const del = hunk({
      kind: 'delete', baseStart: 1, baseEnd: 2, currStart: 1, currEnd: 1,
      baseLines: ['x1'], currLines: []
    })
    const result = applyHunkOnLines(dDel, bDel, del, 'accept')
    expect(result.newDLines).toBe(dDel)
    expect(result.newBLines).toEqual(['x0', 'x2'])
  })

  it('拒绝 delete：D 在锚点插回基线原始行，B 不动', () => {
    const bDel = ['x0', 'x1', 'x2']
    const dDel = ['x0', 'x2']
    const del = hunk({
      kind: 'delete', baseStart: 1, baseEnd: 2, currStart: 1, currEnd: 1,
      baseLines: ['x1'], currLines: []
    })
    const result = applyHunkOnLines(dDel, bDel, del, 'reject')
    expect(result.newDLines).toEqual(['x0', 'x1', 'x2'])
    expect(result.newBLines).toBe(bDel)
  })

  it('桥接保留行：合并 hunk 的整段替换对保留行恒等', () => {
    // keep 行 'mid' 被桥接进 hunk：baseLines/currLines 同位置内容一致
    const bridged = hunk({
      kind: 'modify', baseStart: 1, baseEnd: 4, currStart: 1, currEnd: 4,
      baseLines: ['b1', 'mid', 'b3'],
      currLines: ['d1', 'mid', 'd3']
    })
    const bLocal = ['b0', 'b1', 'mid', 'b3', 'b4']
    const dLocal = ['b0', 'd1', 'mid', 'd3', 'b4']
    const accept = applyHunkOnLines(dLocal, bLocal, bridged, 'accept')
    expect(accept.newBLines).toEqual(['b0', 'd1', 'mid', 'd3', 'b4'])
    const reject = applyHunkOnLines(dLocal, bLocal, bridged, 'reject')
    expect(reject.newDLines).toEqual(['b0', 'b1', 'mid', 'b3', 'b4'])
    // 保留行 'mid' 在两个方向都未被破坏
    expect(accept.newBLines[2]).toBe('mid')
    expect(reject.newDLines[2]).toBe('mid')
  })
})

describe('批量操作', () => {
  const input = {
    dSections: { fm: 'title: 新\n', body: '新正文\n' },
    bSections: { fm: 'title: 旧\n', body: '旧正文\n' },
    bodyHunks: [],
    fmChanged: true
  }
  it('全部接受：B := D 分段恒等，D 不动', () => {
    const result = batchAcceptAll(input)
    expect(result.dSections).toEqual(input.dSections)
    expect(result.bSections).toEqual(input.dSections)
  })
  it('全部拒绝：D := B 分段恒等，B 不动', () => {
    const result = batchRejectAll(input)
    expect(result.dSections).toEqual(input.bSections)
    expect(result.bSections).toEqual(input.bSections)
  })
})

describe('frontmatter 整体手术', () => {
  it('接受：B_fm 吃入 D_fm', () => {
    const result = applyFrontmatterHunk('title: 新\n', 'title: 旧\n', 'accept')
    expect(result.newDFm).toBe('title: 新\n')
    expect(result.newBFm).toBe('title: 新\n')
  })
  it('拒绝：D_fm 回滚为 B_fm', () => {
    const result = applyFrontmatterHunk('title: 新\n', 'title: 旧\n', 'reject')
    expect(result.newDFm).toBe('title: 旧\n')
    expect(result.newBFm).toBe('title: 旧\n')
  })
  it('staleness 校验双侧一致通过', () => {
    expect(validateFrontmatterHunk('title: 新\n', 'title: 旧\n', 'title: 旧\n', 'title: 新\n')).toBe(true)
    expect(validateFrontmatterHunk('title: 又改\n', 'title: 旧\n', 'title: 旧\n', 'title: 新\n')).toBe(false)
  })
})

describe('deleteInsertAnchor', () => {
  it('空区间 currStart 即插入锚点', () => {
    const del = hunk({
      kind: 'delete', baseStart: 2, baseEnd: 3, currStart: 2, currEnd: 2,
      baseLines: ['x'], currLines: []
    })
    expect(deleteInsertAnchor(del)).toBe(2)
  })
})

describe('端到端片段：手术+重组与基线消亡语义', () => {
  it('全部拒绝后 B 与 D 分段一致——重算 diff 为空（消亡语义）', () => {
    const input = {
      dSections: { fm: '', body: '改过的\n' },
      bSections: { fm: '', body: '原文\n' },
      bodyHunks: [],
      fmChanged: false
    }
    const result = batchRejectAll(input)
    expect(result.dSections.body).toBe(result.bSections.body)
  })
  it('CRLF 信封重组后拒绝结果携带原 EOL', () => {
    const original = '---\r\ntitle: 旧\r\n---\r\n正文旧\r\n'
    const sections = splitSectionsLf(original)
    const out = reassembleEnvelope(sections.fm, sections.body, envelopeShapeOf(original))
    expect(out).toBe(original)
    expect(out).toContain('\r\n')
  })
})
