/**
 * 框选（marquee）纯逻辑 —— 与 DOM/坐标采集解耦，供 marqueeSelection.tsx 装配层调用。
 *
 * 语义对齐飞书：
 * - 命中判定只看纵向重叠（行是整行条带，框的横向位置不影响选中范围）；
 * - 命中行取文档序首末构成连续区间，中间未命中的行一并包含。
 */

/** 归一化后的框选矩形（left<=right，top<=bottom） */
export interface MarqueeRect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface MarqueePoint {
  x: number
  y: number
}

/** 按两点归一化矩形（拖拽方向任意） */
export function normalizeMarqueeRect(anchor: MarqueePoint, head: MarqueePoint): MarqueeRect {
  return {
    left: Math.min(anchor.x, head.x),
    top: Math.min(anchor.y, head.y),
    right: Math.max(anchor.x, head.x),
    bottom: Math.max(anchor.y, head.y)
  }
}

/** 一条候选行：文档序排列，纵坐标与框选矩形同一坐标系 */
export interface MarqueeRow {
  id: string
  top: number
  bottom: number
}

/**
 * 命中区间：返回文档序首/末命中行的下标（含两端），无命中返回 null。
 * 仅按纵向重叠判定；高度为 0 的行（折叠隐藏等）天然不命中。
 */
export function marqueeHitRange(
  rect: MarqueeRect,
  rows: readonly MarqueeRow[]
): { first: number; last: number } | null {
  let first = -1
  let last = -1
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]
    // 零高度行（折叠隐藏/未渲染）不参与命中，但仍会被连续区间包含
    const overlap = row.bottom > row.top && row.bottom > rect.top && row.top < rect.bottom
    if (!overlap) continue
    if (first === -1) first = index
    last = index
  }
  return first === -1 ? null : { first, last }
}

/** 拖拽起算阈值（px，欧氏距离）：低于视为点击，不做框选 */
export const MARQUEE_DRAG_THRESHOLD_PX = 4

/** 是否越过拖拽阈值 */
export function marqueeThresholdCrossed(
  anchor: MarqueePoint,
  head: MarqueePoint,
  threshold: number = MARQUEE_DRAG_THRESHOLD_PX
): boolean {
  const dx = head.x - anchor.x
  const dy = head.y - anchor.y
  return dx * dx + dy * dy >= threshold * threshold
}
