/**
 * 代码块超长单行换行强制纯函数单测（Node headless，零 DOM/Store 依赖）。
 */
import { describe, expect, it } from 'vitest'
import { LONG_LINE_NOWRAP_CHARS, maxLineLengthOf, shouldForceNoWrap } from './codeBlockWrap'

describe('maxLineLengthOf', () => {
  it('空串返回 0', () => {
    expect(maxLineLengthOf('')).toBe(0)
  })

  it('单行返回其长度', () => {
    expect(maxLineLengthOf('abc')).toBe(3)
  })

  it('多行返回最长行长度（不含换行符）', () => {
    expect(maxLineLengthOf('ab\ncdef\ng')).toBe(4)
  })

  it('末尾换行不产生额外的零长行影响结果', () => {
    expect(maxLineLengthOf('abc\n')).toBe(3)
  })

  it('连续空行不影响最长行判定', () => {
    expect(maxLineLengthOf('\n\n\nabc\n\n')).toBe(3)
  })

  it('CRLF 的 \\r 计入行长（与 DOM 实际排版口径一致）', () => {
    expect(maxLineLengthOf('ab\r\ncd')).toBe(3)
  })
})

describe('shouldForceNoWrap', () => {
  it('普通代码块不强制', () => {
    expect(shouldForceNoWrap('const a = 1\nconst b = 2')).toBe(false)
  })

  it('最长行恰好等于阈值时不强制（边界为严格大于）', () => {
    expect(shouldForceNoWrap('a'.repeat(LONG_LINE_NOWRAP_CHARS))).toBe(false)
  })

  it('最长行超过阈值时强制', () => {
    expect(shouldForceNoWrap('a'.repeat(LONG_LINE_NOWRAP_CHARS + 1))).toBe(true)
  })

  it('超长行不占首行时同样强制（判定的是全文最长行）', () => {
    const text = ['short line', 'b'.repeat(LONG_LINE_NOWRAP_CHARS + 10), 'tail'].join('\n')
    expect(shouldForceNoWrap(text)).toBe(true)
  })

  it('总长度超阈值但每行都很短时不强制（判定的是单行而非总量）', () => {
    const manyLines = Array.from({ length: 5000 }, () => 'x'.repeat(100)).join('\n')
    expect(manyLines.length).toBeGreaterThan(LONG_LINE_NOWRAP_CHARS)
    expect(shouldForceNoWrap(manyLines)).toBe(false)
  })

  it('内嵌 base64 的 HTML 代码块强制不换行', () => {
    const base64 = '/9j/4AAQSkZJRg'.repeat(20_000)
    const html = `<img src="data:image/png;base64,${base64}">`
    expect(shouldForceNoWrap(html)).toBe(true)
  })
})
