/**
 * floatingToolbarLogic headless 测试 —— 显隐判定与定位计算（对照原版插件语义）。
 */
import { describe, it, expect } from 'vitest'
import { computeFloatingToolbarPosition, shouldShowFloatingToolbar, type RectLike } from './floatingToolbarLogic'

function rect(top: number, left: number, width: number, height: number): RectLike {
  return { top, left, width, height, bottom: top + height, right: left + width }
}

describe('shouldShowFloatingToolbar', () => {
  const base = { selectionText: 'hello', selectionEmpty: false, inCodeBlock: false, composing: false }

  it('常规非塌陷文本选区 → 显示', () => {
    expect(shouldShowFloatingToolbar(base)).toBe(true)
  })

  it('塌陷光标 → 隐藏', () => {
    expect(shouldShowFloatingToolbar({ ...base, selectionEmpty: true, selectionText: '' })).toBe(false)
  })

  it('无选区（null）→ 隐藏', () => {
    expect(shouldShowFloatingToolbar({ ...base, selectionText: null })).toBe(false)
  })

  it('代码块内 → 隐藏', () => {
    expect(shouldShowFloatingToolbar({ ...base, inCodeBlock: true })).toBe(false)
  })

  it('IME 组合输入中 → 隐藏', () => {
    expect(shouldShowFloatingToolbar({ ...base, composing: true })).toBe(false)
  })

  it('空选区文本 → 隐藏', () => {
    expect(shouldShowFloatingToolbar({ ...base, selectionText: '' })).toBe(false)
  })

  it('仅含换行的选区（跨块选择零文本）→ 隐藏（原版 quirk 移植）', () => {
    expect(shouldShowFloatingToolbar({ ...base, selectionText: '\n\n' })).toBe(false)
  })

  it('换行+文本混合 → 显示', () => {
    expect(shouldShowFloatingToolbar({ ...base, selectionText: 'a\nb' })).toBe(true)
  })
})

describe('computeFloatingToolbarPosition', () => {
  const scroller = rect(0, 0, 800, 600)
  const anchor = rect(0, 0, 800, 600)

  it('默认定位在选区上方 10px', () => {
    const target = rect(200, 100, 120, 20)
    const popup = rect(0, 0, 200, 40)
    const pos = computeFloatingToolbarPosition(target, popup, anchor, scroller)
    expect(pos.top).toBe(200 - 40 - 10)
    expect(pos.left).toBe(100 - 5)
    expect(pos.visible).toBe(true)
  })

  it('贴近顶部时翻到选区下方', () => {
    const target = rect(10, 100, 120, 20)
    const popup = rect(0, 0, 200, 40)
    const pos = computeFloatingToolbarPosition(target, popup, anchor, scroller)
    expect(pos.top).toBe(-40 + 40 + 20 + 20)
  })

  it('右侧越界 clamp 到 scroller 内', () => {
    const target = rect(200, 700, 120, 20)
    const popup = rect(0, 0, 200, 40)
    const pos = computeFloatingToolbarPosition(target, popup, anchor, scroller)
    expect(pos.left).toBe(800 - 200 - 5)
  })

  it('左侧越界 clamp 到 scroller 左边距', () => {
    const target = rect(200, -100, 60, 20)
    const popup = rect(0, 0, 200, 40)
    const pos = computeFloatingToolbarPosition(target, popup, anchor, scroller)
    expect(pos.left).toBe(0 + 5)
  })

  it('坐标为相对 anchorElem 的位移', () => {
    const anchorOffset = rect(50, 30, 800, 600)
    const scrollerRect = rect(50, 30, 800, 600)
    const target = rect(200, 100, 120, 20)
    const popup = rect(0, 0, 200, 40)
    const pos = computeFloatingToolbarPosition(target, popup, anchorOffset, scrollerRect)
    expect(pos.top).toBe(200 - 40 - 10 - 50)
    expect(pos.left).toBe(100 - 5 - 30)
  })
})
