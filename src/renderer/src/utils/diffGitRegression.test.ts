/**
 * gitDiff 字节级回归：重构前（FNV 行哈希 + 私有 Myers）对固定语料的输出快照，
 * 重构后（diffCore 共享内核 + diffLinesStructured 精确 id 派生折叠）必须逐字节一致。
 *
 * 夹具语料覆盖：单行修改 / 纯插入 / 纯删除 / 首尾增删 / 全部删除为空 / 空文件 /
 * 末尾换行 / CRLF 归一化 / 修改扩缩行 / 交错编辑 / 重复行 / 中文与真实 markdown /
 * 大文件移位 / 周期性批量编辑 / 超长行熔断 / 空白行变化 / 块互换。
 *
 * 快照抓取时点：重构前实现（2026-12-01）；lineMarks 以稀疏 [index, mark] 对存储，
 * 大输入由生成器重建（生成逻辑与抓取脚本逐字一致）。
 */
import { describe, it, expect } from 'vitest'
import { computeGitLineDiff } from './gitDiff'

interface FixtureCase {
  name: string
  /** null 表示由 GENERATORS 生成器重建 */
  baseline: string | null
  current: string | null
  lineMarksSparse: Array<[number, string]>
  deletedAfter: Array<[number, number]>
  truncated: boolean
  lineMarkCount?: number
}

const GENERATORS: Record<string, { baseline: string; current: string }> = {
  'lorem-shift-one-line': (() => {
    const lorem = Array.from({ length: 500 }, (_, i) => `line-${i}-content-一些中文内容`).join('\n')
    return { baseline: lorem, current: 'inserted-head\n' + lorem }
  })(),
  'big-periodic-edits': (() => {
    const bigA = Array.from({ length: 2000 }, (_, i) => `alpha-${i}`).join('\n')
    const bigB = Array.from({ length: 2000 }, (_, i) => (i % 10 === 0 ? `alpha-${i}-edited` : `alpha-${i}`)).join('\n')
    return { baseline: bigA, current: bigB }
  })(),
  'long-line-fuse': (() => {
    return { baseline: 'x'.repeat(10001), current: 'short' }
  })()
}

// prettier-ignore
const FIXTURES: FixtureCase[] = [
  { name: 'single-line-modify', baseline: '他去了北京\n第二天回来\n', current: '他回了上海\n第二天回来\n', lineMarksSparse: [[0, 'modified']], deletedAfter: [], truncated: false },
  { name: 'pure-insert-middle', baseline: 'a\nb\nc\n', current: 'a\nx\ny\nb\nc\n', lineMarksSparse: [[1, 'added'], [2, 'added']], deletedAfter: [], truncated: false },
  { name: 'pure-delete-middle', baseline: 'a\nx\ny\nb\nc\n', current: 'a\nb\nc\n', lineMarksSparse: [], deletedAfter: [[1, 2]], truncated: false },
  { name: 'insert-at-start', baseline: 'b\nc', current: 'a\nb\nc', lineMarksSparse: [[0, 'added']], deletedAfter: [], truncated: false },
  { name: 'delete-at-start', baseline: 'a\nb\nc', current: 'b\nc', lineMarksSparse: [], deletedAfter: [[0, 1]], truncated: false },
  { name: 'insert-at-end', baseline: 'a\nb', current: 'a\nb\nc\nd\n', lineMarksSparse: [[2, 'added'], [3, 'added']], deletedAfter: [], truncated: false },
  { name: 'delete-at-end', baseline: 'a\nb\nc\nd\n', current: 'a\nb', lineMarksSparse: [], deletedAfter: [[1, 2]], truncated: false },
  { name: 'delete-all-to-empty', baseline: 'a\nb\nc', current: '', lineMarksSparse: [], deletedAfter: [], truncated: false },
  { name: 'empty-to-content', baseline: '', current: 'a\nb\n', lineMarksSparse: [[0, 'added'], [1, 'added']], deletedAfter: [], truncated: false },
  { name: 'both-empty', baseline: '', current: '', lineMarksSparse: [], deletedAfter: [], truncated: false },
  { name: 'identical-no-trailing-nl', baseline: 'abc', current: 'abc', lineMarksSparse: [], deletedAfter: [], truncated: false },
  { name: 'trailing-newline-diff', baseline: 'abc', current: 'abc\n', lineMarksSparse: [], deletedAfter: [], truncated: false },
  { name: 'crlf-normalize-equal', baseline: 'a\r\nb\r\nc\r\n', current: 'a\nb\nc\n', lineMarksSparse: [], deletedAfter: [], truncated: false },
  { name: 'crlf-real-change', baseline: 'a\r\nb\r\nc', current: 'a\nB\nc', lineMarksSparse: [[1, 'modified']], deletedAfter: [], truncated: false },
  { name: 'modify-expand', baseline: 'a\nOLD\nz', current: 'a\nNEW1\nNEW2\nNEW3\nz', lineMarksSparse: [[1, 'modified'], [2, 'added'], [3, 'added']], deletedAfter: [], truncated: false },
  { name: 'modify-shrink', baseline: 'a\nO1\nO2\nO3\nz', current: 'a\nN\nz', lineMarksSparse: [[1, 'modified']], deletedAfter: [[2, 2]], truncated: false },
  { name: 'interleaved-edits', baseline: 't1\nt2\nt3\nt4\nt5\nt6\nt7\n', current: 't1\nT2\nt3\nT4\nt5\nT6\nt7\n', lineMarksSparse: [[1, 'modified'], [3, 'modified'], [5, 'modified']], deletedAfter: [], truncated: false },
  { name: 'duplicate-lines-aaa', baseline: '了\n了\n了\n尾', current: '了\n了\n了\n了\n尾', lineMarksSparse: [[3, 'added']], deletedAfter: [], truncated: false },
  { name: 'cjk-heavy', baseline: '春风又绿江南岸\n明月何时照我还', current: '春风又绿江南岸\n明月几时有\n把酒问青天', lineMarksSparse: [[1, 'modified'], [2, 'added']], deletedAfter: [], truncated: false },
  { name: 'markdown-real', baseline: '# 标题\n\n第一段内容。\n\n- 列表甲\n- 列表乙\n', current: '# 标题\n\n第一段修订后的内容。\n\n- 列表甲\n- 列表乙\n- 列表丙\n', lineMarksSparse: [[2, 'modified'], [6, 'added']], deletedAfter: [], truncated: false },
  { name: 'lorem-shift-one-line', baseline: null, current: null, lineMarksSparse: [[0, 'added']], deletedAfter: [], truncated: false, lineMarkCount: 501 },
  { name: 'big-periodic-edits', baseline: null, current: null, lineMarksSparse: Array.from({ length: 200 }, (_, i) => [i * 10, 'modified'] as [number, string]), deletedAfter: [], truncated: false, lineMarkCount: 2000 },
  { name: 'long-line-fuse', baseline: null, current: null, lineMarksSparse: [], deletedAfter: [], truncated: true },
  { name: 'whitespace-only-line-change', baseline: 'a\n   \nb', current: 'a\n\t\nb', lineMarksSparse: [[1, 'modified']], deletedAfter: [], truncated: false },
  { name: 'swapped-blocks', baseline: 'A1\nA2\nB1\nB2\n', current: 'B1\nB2\nA1\nA2\n', lineMarksSparse: [[2, 'added'], [3, 'added']], deletedAfter: [[0, 2]], truncated: false }
]

describe('computeGitLineDiff 字节级回归（快照锁定）', () => {
  for (const fixture of FIXTURES) {
    it(fixture.name, () => {
      const generated = fixture.name in GENERATORS ? GENERATORS[fixture.name] : null
      const baseline = fixture.baseline ?? generated?.baseline
      const current = fixture.current ?? generated?.current
      expect(baseline).not.toBeNull()
      expect(current).not.toBeNull()

      const result = computeGitLineDiff(baseline as string, current as string)
      expect(result.truncated).toBe(fixture.truncated)

      // lineMarks：长度一致 + 稀疏标记逐条一致 + 未标记位置为空（undefined）
      if (!fixture.truncated) {
        // 结构不变量（原实现 new Array(currLines.length)）：长度 = LF 归一化后当前侧行数
        const normalized = (current as string).replace(/\r\n?/g, '\n')
        const currLines = normalized.split('\n')
        if (currLines.length > 0 && currLines[currLines.length - 1] === '') currLines.pop()
        expect(result.lineMarks.length).toBe(currLines.length)
      }
      if (fixture.lineMarkCount !== undefined) {
        expect(result.lineMarks.length).toBe(fixture.lineMarkCount)
      }
      const actualSparse: Array<[number, string]> = []
      result.lineMarks.forEach((mark, idx) => {
        if (mark !== undefined) actualSparse.push([idx, mark])
      })
      expect(actualSparse).toEqual(fixture.lineMarksSparse)

      // deletedAfter：键值对及插入序逐条一致
      expect(Array.from(result.deletedAfter.entries())).toEqual(fixture.deletedAfter)
    })
  }
})
