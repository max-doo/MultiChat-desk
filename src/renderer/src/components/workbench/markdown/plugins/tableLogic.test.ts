/**
 * tableLogic headless 实证测试 —— BN 原生表格交互复刻的决策辅助纯逻辑面。
 *
 * 覆盖：
 * - shouldDeleteWholeTable：末行/末列/唯一单元格删除降级为删整块的形状判定；
 * - computeExtendTargetCount：拖拽批量扩展的目标计数（单元换算/四舍五入/裁剪下界/负向拖回拽）；
 * - shouldApplyExtendTarget：触发更新的三条件（达到裁剪计数/与当前不同/大于零）；
 * - readTableShape：BN table 块 JSON 的形状读取与非法输入。
 *
 * 行列增删/拖拽移动本身由 BN TableHandles 扩展承担——其契约与 schema 兼容性
 * 实证见 tableActions.test.ts；DOM 交互（手柄显隐/拖拽/落点线）归 CDP 验收。
 */
import { describe, it, expect } from 'vitest'
import {
  computeExtendTargetCount,
  readTableShape,
  shouldApplyExtendTarget,
  shouldDeleteWholeTable
} from './tableLogic'

describe('shouldDeleteWholeTable', () => {
  it('常规多行表删行：不降级', () => {
    // GFM 表 rows 含表头行：表头 + 3 数据行 = 4 行，删一行后仍有数据行
    expect(shouldDeleteWholeTable({ rows: 4, cols: 2, headerRows: 1 }, 'row')).toBe(false)
  })

  it('常规多列表删列：不降级', () => {
    expect(shouldDeleteWholeTable({ rows: 3, cols: 3, headerRows: 1 }, 'column')).toBe(false)
  })

  it('单数据行表删行：降级（删完只剩表头即空表）', () => {
    // content.rows 全长为 2（表头 + 唯一数据行），不是 1
    expect(shouldDeleteWholeTable({ rows: 2, cols: 3, headerRows: 1 }, 'row')).toBe(true)
  })

  it('仅表头表格删行：降级', () => {
    expect(shouldDeleteWholeTable({ rows: 1, cols: 3, headerRows: 1 }, 'row')).toBe(true)
  })

  it('单列多行表删列：降级', () => {
    expect(shouldDeleteWholeTable({ rows: 4, cols: 1, headerRows: 1 }, 'column')).toBe(true)
  })

  it('单行表删列（多列）：不降级——删一列后表仍存在', () => {
    expect(shouldDeleteWholeTable({ rows: 2, cols: 3, headerRows: 1 }, 'column')).toBe(false)
  })

  it('1×1 唯一单元格：删行/删列都降级', () => {
    expect(shouldDeleteWholeTable({ rows: 2, cols: 1, headerRows: 1 }, 'row')).toBe(true)
    expect(shouldDeleteWholeTable({ rows: 2, cols: 1, headerRows: 1 }, 'column')).toBe(true)
  })
})

describe('computeExtendTargetCount', () => {
  // 行单元 31px / 列单元 120px（EMPTY_CELL_HEIGHT/WIDTH）
  it('正向拖拽 62px（31px 单元）：3 行 → 5 行', () => {
    expect(computeExtendTargetCount({ deltaPx: 62, unitPx: 31, originalCount: 3, croppedCount: 3 })).toBe(5)
  })

  it('正向拖拽 15px（不足半个单元）：计数不变', () => {
    expect(computeExtendTargetCount({ deltaPx: 15, unitPx: 31, originalCount: 3, croppedCount: 3 })).toBe(3)
  })

  it('负向拖回拽 -93px：5 行 → 2 行（裁尾部空行）', () => {
    expect(computeExtendTargetCount({ deltaPx: -93, unitPx: 31, originalCount: 5, croppedCount: 2 })).toBe(2)
  })

  it('负向拖拽受裁剪下界约束：不会删到裁剪后计数之下（有内容的行列受保护）', () => {
    // 裁掉全部空行后最小计数为 2：-310px 的深拽也只能到 2
    expect(computeExtendTargetCount({ deltaPx: -310, unitPx: 31, originalCount: 8, croppedCount: 2 })).toBe(2)
  })

  it('下界至少为 1：单内容行表格负向深拽不能归零', () => {
    expect(computeExtendTargetCount({ deltaPx: -500, unitPx: 31, originalCount: 4, croppedCount: 1 })).toBe(1)
  })

  it('列向：240px 正拖（120px 单元）3 列 → 5 列', () => {
    expect(computeExtendTargetCount({ deltaPx: 240, unitPx: 120, originalCount: 3, croppedCount: 3 })).toBe(5)
  })
})

describe('shouldApplyExtendTarget', () => {
  it('目标与当前不同且达到裁剪计数：触发', () => {
    expect(shouldApplyExtendTarget(5, 3, 3)).toBe(true)
  })

  it('目标等于当前：不触发（去抖动）', () => {
    expect(shouldApplyExtendTarget(3, 3, 3)).toBe(false)
  })

  it('目标低于裁剪计数：不触发', () => {
    expect(shouldApplyExtendTarget(2, 5, 3)).toBe(false)
  })

  it('目标为零：不触发', () => {
    expect(shouldApplyExtendTarget(0, 3, 1)).toBe(false)
  })
})

describe('readTableShape', () => {
  it('正常表格块：读出行列数', () => {
    const block = {
      type: 'table',
      content: {
        type: 'tableContent',
        rows: [{ cells: [[], [], []] }, { cells: [[], [], []] }]
      }
    }
    expect(readTableShape(block)).toEqual({ rows: 2, cols: 3 })
  })

  it('带表头行数：读出 headerRows（GFM 恒为 1）', () => {
    const block = {
      type: 'table',
      content: {
        type: 'tableContent',
        headerRows: 1,
        rows: [{ cells: [[], []] }, { cells: [[], []] }]
      }
    }
    expect(readTableShape(block)).toEqual({ rows: 2, cols: 2, headerRows: 1 })
  })

  it('非表格输入：null', () => {
    expect(readTableShape(null)).toBeNull()
    expect(readTableShape({ type: 'paragraph' })).toBeNull()
    expect(readTableShape({ type: 'table', content: { rows: [] } })).toBeNull()
    expect(readTableShape({ type: 'table', content: { rows: [{ cells: [] }] } })).toBeNull()
  })
})
