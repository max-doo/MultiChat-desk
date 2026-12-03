/**
 * 框选纯逻辑单测 —— 矩形归一化 / 纵向命中区间 / 阈值判定。
 */
import { describe, expect, it } from 'vitest'
import {
  marqueeHitRange,
  marqueeThresholdCrossed,
  normalizeMarqueeRect,
  type MarqueeRow
} from './marqueeSelectionLogic'

function rows(tops: Array<[number, number]>): MarqueeRow[] {
  return tops.map(([top, bottom], index) => ({ id: `b${index}`, top, bottom }))
}

describe('normalizeMarqueeRect', () => {
  it('任意方向拖拽归一化', () => {
    expect(normalizeMarqueeRect({ x: 100, y: 200 }, { x: 50, y: 80 })).toEqual({
      left: 50,
      top: 80,
      right: 100,
      bottom: 200
    })
  })
  it('正向拖拽不变', () => {
    expect(normalizeMarqueeRect({ x: 10, y: 20 }, { x: 30, y: 40 })).toEqual({
      left: 10,
      top: 20,
      right: 30,
      bottom: 40
    })
  })
})

describe('marqueeHitRange', () => {
  const table = rows([
    [0, 30],
    [40, 70],
    [80, 110]
  ])
  it('纵向覆盖中间行', () => {
    const hit = marqueeHitRange({ left: 0, top: 35, right: 200, bottom: 85 }, table)
    expect(hit).toEqual({ first: 1, last: 2 })
  })
  it('命中单行', () => {
    const hit = marqueeHitRange({ left: 0, top: 45, right: 200, bottom: 60 }, table)
    expect(hit).toEqual({ first: 1, last: 1 })
  })
  it('区间间隙不命中', () => {
    const hit = marqueeHitRange({ left: 0, top: 31, right: 200, bottom: 39 }, table)
    expect(hit).toBeNull()
  })
  it('边界贴线（top == bottom）不算重叠', () => {
    const hit = marqueeHitRange({ left: 0, top: 30, right: 200, bottom: 40 }, table)
    expect(hit).toBeNull()
  })
  it('零高度行不命中', () => {
    const withHidden = rows([
      [0, 30],
      [40, 40],
      [50, 80]
    ])
    const hit = marqueeHitRange({ left: 0, top: 35, right: 200, bottom: 45 }, withHidden)
    expect(hit).toBeNull()
  })
  it('部分重叠即命中（首行底部被覆盖）', () => {
    const hit = marqueeHitRange({ left: 0, top: 25, right: 200, bottom: 45 }, table)
    expect(hit).toEqual({ first: 0, last: 1 })
  })
  it('空行表返回 null', () => {
    expect(marqueeHitRange({ left: 0, top: 0, right: 10, bottom: 10 }, [])).toBeNull()
  })
})

describe('marqueeThresholdCrossed', () => {
  it('4px 阈值：3px 不触发，4px 触发', () => {
    expect(marqueeThresholdCrossed({ x: 0, y: 0 }, { x: 3, y: 0 })).toBe(false)
    expect(marqueeThresholdCrossed({ x: 0, y: 0 }, { x: 4, y: 0 })).toBe(true)
  })
  it('对角距离按欧氏计算', () => {
    expect(marqueeThresholdCrossed({ x: 0, y: 0 }, { x: 3, y: 3 })).toBe(true)
    expect(marqueeThresholdCrossed({ x: 0, y: 0 }, { x: 2, y: 2 })).toBe(false)
  })
})
