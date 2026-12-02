// 自由工作台二叉树布局引擎（纯函数，无副作用）
// 设计来源：docs/workbench/free-workbench-design-and-dev-plan.md 第四章、第五章 Layer 1
//
// 核心约束：
// - 布局拓扑计算与面板实例化挂载解耦：computeLayoutRects 只产出几何投影，
//   渲染层以扁平池 + 绝对定位承载 <webview>，重排时 React 不卸载重挂载（零重载）。
// - 不变量：总面板数 ≤ 4；每个全高列内垂直方向最多 2 窗（hasColAncestor 判定）。
// - ratio 约定：0~100 的百分比（与原型一致），表示 split 节点 a 子树在分割方向上的占比。

import {
  FREE_MAX_PANES,
  FREE_PANE_MIN_SIZE,
  type FreeLayoutNode,
  type FreePaneType
} from '../types/freeWorkbench'

export interface PaneRect {
  paneId: string
  x: number
  y: number
  w: number
  h: number
}

export interface SplitHandleRect {
  splitId: string
  direction: 'row' | 'col'
  x: number
  y: number
  w: number
  h: number
  /** 分割节点自身 region 的宽高（分割前），用于拖动弹窗钳制比例范围 */
  regionW: number
  regionH: number
}

export interface LayoutGeometry {
  panes: PaneRect[]
  handles: SplitHandleRect[]
}

export type LayoutEdge = 'left' | 'right' | 'top' | 'bottom' | 'center'

export type PaneMinSizeResolver = (paneId: string) => { width: number; height: number }

let idCounter = 0
/** 会话内唯一 id：随机前缀避免持久化恢复后与历史 id 冲突 */
const idPrefix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`

export function nextFreeId(prefix: string): string {
  idCounter += 1
  return `${prefix}-${idPrefix}-${idCounter}`
}

export function leaf(paneId: string): FreeLayoutNode {
  return { kind: 'leaf', paneId }
}

export function splitNode(
  direction: 'row' | 'col',
  ratio: number,
  a: FreeLayoutNode,
  b: FreeLayoutNode
): FreeLayoutNode {
  return { kind: 'split', id: nextFreeId('sp'), direction, ratio, a, b }
}

export function collectPaneIds(node: FreeLayoutNode | null, out: string[] = []): string[] {
  if (!node) return out
  if (node.kind === 'leaf') {
    out.push(node.paneId)
    return out
  }
  collectPaneIds(node.a, out)
  collectPaneIds(node.b, out)
  return out
}

export function countPanes(node: FreeLayoutNode | null): number {
  return collectPaneIds(node).length
}

/** 沿 row 方向统计全高列数（appendFullHeightColumn 的占比计算依据） */
export function countRowColumns(node: FreeLayoutNode | null): number {
  if (!node) return 0
  if (node.kind === 'split' && node.direction === 'row') {
    return countRowColumns(node.a) + countRowColumns(node.b)
  }
  return 1
}

/**
 * 从树中移除指定叶子并收缩其父 split（另一子树原位顶替）。
 * 未找到时返回原树（同一引用）。
 */
export function removePane(node: FreeLayoutNode | null, paneId: string): FreeLayoutNode | null {
  if (!node) return null
  if (node.kind === 'leaf') return node.paneId === paneId ? null : node
  const nextA = removePane(node.a, paneId)
  const nextB = removePane(node.b, paneId)
  if (nextA === node.a && nextB === node.b) return node
  if (!nextA && !nextB) return null
  if (!nextA) return nextB
  if (!nextB) return nextA
  return { ...node, a: nextA, b: nextB }
}

/** targetPaneId 所在路径是否已处于垂直（col）切分中——垂直最多只允许 2 个窗口 */
export function hasColAncestor(
  node: FreeLayoutNode | null,
  targetPaneId: string,
  seenCol = false
): boolean {
  if (!node) return false
  if (node.kind === 'leaf') return node.paneId === targetPaneId ? seenCol : false
  const nextSeen = seenCol || node.direction === 'col'
  return (
    hasColAncestor(node.a, targetPaneId, nextSeen) ||
    hasColAncestor(node.b, targetPaneId, nextSeen)
  )
}

/** 判定拖拽落点是否合法：center/左右始终可行；上下需保证剥离拖拽窗后目标列无 col 祖先 */
export function canDropOnEdge(
  tree: FreeLayoutNode | null,
  dragPaneId: string,
  targetPaneId: string,
  edge: LayoutEdge
): boolean {
  if (!tree || !dragPaneId || !targetPaneId || dragPaneId === targetPaneId) return false
  if (edge === 'center' || edge === 'left' || edge === 'right') return true
  const stripped = removePane(tree, dragPaneId)
  if (!stripped) return false
  return !hasColAncestor(stripped, targetPaneId)
}

/** 在目标叶子旁按 edge 插入新叶子（目标未找到时原样返回） */
export function insertPaneBeside(
  node: FreeLayoutNode | null,
  targetPaneId: string,
  newPaneId: string,
  edge: Exclude<LayoutEdge, 'center'>
): FreeLayoutNode | null {
  if (!node) return null
  if (node.kind === 'leaf') {
    if (node.paneId !== targetPaneId) return node
    const direction = edge === 'top' || edge === 'bottom' ? 'col' : 'row'
    const newFirst = edge === 'left' || edge === 'top'
    return splitNode(
      direction,
      50,
      newFirst ? leaf(newPaneId) : node,
      newFirst ? node : leaf(newPaneId)
    )
  }
  const nextA = insertPaneBeside(node.a, targetPaneId, newPaneId, edge)
  const nextB = insertPaneBeside(node.b, targetPaneId, newPaneId, edge)
  if (nextA === node.a && nextB === node.b) return node
  return { ...node, a: nextA ?? node.a, b: nextB ?? node.b }
}

export function swapPanes(
  node: FreeLayoutNode | null,
  paneIdA: string,
  paneIdB: string
): FreeLayoutNode | null {
  if (!node) return null
  if (node.kind === 'leaf') {
    if (node.paneId === paneIdA) return leaf(paneIdB)
    if (node.paneId === paneIdB) return leaf(paneIdA)
    return node
  }
  const nextA = swapPanes(node.a, paneIdA, paneIdB)
  const nextB = swapPanes(node.b, paneIdA, paneIdB)
  if (!nextA || !nextB) return node
  return { ...node, a: nextA, b: nextB }
}

/** 顶部 `+` 新增窗口：在树根级右侧横向追加一个占据全高的窗口列 */
export function appendFullHeightColumn(
  tree: FreeLayoutNode | null,
  newPaneId: string
): FreeLayoutNode {
  if (!tree) return leaf(newPaneId)
  const cols = countRowColumns(tree)
  // 新列应占 1/(cols+1)；root 行分割的 a 占比 = cols/(cols+1)
  const ratio = Math.round((cols / (cols + 1)) * 1000) / 10
  return splitNode('row', ratio, tree, leaf(newPaneId))
}

/** 拖拽落点排布：center=换位，其余四边=先剥离再插到目标边缘 */
export function movePane(
  tree: FreeLayoutNode | null,
  dragPaneId: string,
  targetPaneId: string,
  edge: LayoutEdge
): FreeLayoutNode | null {
  if (!canDropOnEdge(tree, dragPaneId, targetPaneId, edge)) return tree
  if (edge === 'center') return swapPanes(tree, dragPaneId, targetPaneId)
  const stripped = removePane(tree, dragPaneId)
  if (!stripped) return tree
  return insertPaneBeside(stripped, targetPaneId, dragPaneId, edge)
}

export function findSplit(
  node: FreeLayoutNode | null,
  splitId: string
): Extract<FreeLayoutNode, { kind: 'split' }> | null {
  if (!node || node.kind === 'leaf') return null
  if (node.id === splitId) return node
  return findSplit(node.a, splitId) ?? findSplit(node.b, splitId)
}

export function resizeSplit(
  node: FreeLayoutNode | null,
  splitId: string,
 ratio: number
): FreeLayoutNode | null {
  if (!node) return null
  if (node.kind === 'leaf') return node
  if (node.id === splitId) return { ...node, ratio }
  const nextA = resizeSplit(node.a, splitId, ratio)
  const nextB = resizeSplit(node.b, splitId, ratio)
  if (!nextA || !nextB) return node
  if (nextA === node.a && nextB === node.b) return node
  return { ...node, a: nextA, b: nextB }
}

/** 递归最小宽度：row=子树相加+gap，col=max(子树)。单位 px，gap 为分割条占位宽度 */
export function treeMinWidth(
  node: FreeLayoutNode | null,
  gap: number,
  minSizeOf: PaneMinSizeResolver
): number {
  if (!node) return 0
  if (node.kind === 'leaf') return minSizeOf(node.paneId).width
  if (node.direction === 'row') {
    return treeMinWidth(node.a, gap, minSizeOf) + treeMinWidth(node.b, gap, minSizeOf) + gap
  }
  return Math.max(treeMinWidth(node.a, gap, minSizeOf), treeMinWidth(node.b, gap, minSizeOf))
}

/** 递归最小高度：col=子树相加+gap，row=max(子树) */
export function treeMinHeight(
  node: FreeLayoutNode | null,
  gap: number,
  minSizeOf: PaneMinSizeResolver
): number {
  if (!node) return 0
  if (node.kind === 'leaf') return minSizeOf(node.paneId).height
  if (node.direction === 'col') {
    return treeMinHeight(node.a, gap, minSizeOf) + treeMinHeight(node.b, gap, minSizeOf) + gap
  }
  return Math.max(treeMinHeight(node.a, gap, minSizeOf), treeMinHeight(node.b, gap, minSizeOf))
}

/**
 * 计算分割条可拖动的比例范围（ratio 为 0~100 百分比）。
 * 返回 null 表示可用空间不足、无法同时满足两侧最小尺寸（此时自由拖动、不做钳制）。
 */
export function clampRatioRange(
  split: Extract<FreeLayoutNode, { kind: 'split' }>,
  totalPx: number,
  gap: number,
  minSizeOf: PaneMinSizeResolver
): { minRatio: number; maxRatio: number } | null {
  const usable = Math.max(0, totalPx - gap)
  if (usable <= 0) return null
  const isRow = split.direction === 'row'
  const minA = isRow ? treeMinWidth(split.a, gap, minSizeOf) : treeMinHeight(split.a, gap, minSizeOf)
  const minB = isRow ? treeMinWidth(split.b, gap, minSizeOf) : treeMinHeight(split.b, gap, minSizeOf)
  if (minA + minB > usable) return null
  // minA + minB === usable 时 minRatio === maxRatio（窄窗触底态）：仍返回唯一合法区间以锁死拖拽，
  // 避免返回 null 后退化为 [5, 95] 导致面板被拖碎。Math.max 兜底浮点舍入误差。
  const minRatio = clamp((minA / usable) * 100, 0, 100)
  const maxRatio = clamp(Math.max(minRatio, 100 - (minB / usable) * 100), minRatio, 100)
  return { minRatio, maxRatio }
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * 几何投影：将二叉树投影为一组 paneId 矩形与分割条矩形。
 * 单位无关（px 或 % 均可），x/y/w/h 与 containerW/H 同单位；gap 按同单位计。
 * 分割条以分割方向中线居中，宽/高各 gap。
 * 传入 minSizeOf 时在可用空间充足的前提下按子树最小尺寸钳制各分支像素，
 * 防止缩窗、切换面板类型、新增列或嵌套分栏把面板压低于最小尺寸。
 */
export function computeLayoutRects(
  node: FreeLayoutNode | null,
  containerW: number,
  containerH: number,
  gap: number,
  minSizeOf?: PaneMinSizeResolver
): LayoutGeometry {
  const panes: PaneRect[] = []
  const handles: SplitHandleRect[] = []

  const walk = (n: FreeLayoutNode | null, x: number, y: number, w: number, h: number): void => {
    if (!n) return
    if (n.kind === 'leaf') {
      panes.push({ paneId: n.paneId, x, y, w, h })
      return
    }
    const ratio = clamp(n.ratio, 5, 95) / 100
    if (n.direction === 'row') {
      const usable = Math.max(0, w - gap)
      let aW = usable * ratio
      if (minSizeOf && usable > 0) {
        const minA = treeMinWidth(n.a, gap, minSizeOf)
        const minB = treeMinWidth(n.b, gap, minSizeOf)
        if (minA + minB <= usable) {
          aW = clamp(aW, minA, usable - minB)
        }
      }
      walk(n.a, x, y, aW, h)
      handles.push({ splitId: n.id, direction: 'row', x: x + aW, y, w: gap, h, regionW: w, regionH: h })
      walk(n.b, x + aW + gap, y, usable - aW, h)
    } else {
      const usable = Math.max(0, h - gap)
      let aH = usable * ratio
      if (minSizeOf && usable > 0) {
        const minA = treeMinHeight(n.a, gap, minSizeOf)
        const minB = treeMinHeight(n.b, gap, minSizeOf)
        if (minA + minB <= usable) {
          aH = clamp(aH, minA, usable - minB)
        }
      }
      walk(n.a, x, y, w, aH)
      handles.push({ splitId: n.id, direction: 'col', x, y: y + aH, w, h: gap, regionW: w, regionH: h })
      walk(n.b, x, y + aH + gap, w, usable - aH)
    }
  }

  walk(node, 0, 0, containerW, containerH)
  return { panes, handles }
}

/** 依据鼠标在目标卡片内的相对位置解析落点边缘（center=换位） */
export function resolveDropEdge(rx: number, ry: number, allowVertical: boolean): LayoutEdge {
  if (rx < 0.25) return 'left'
  if (rx > 0.75) return 'right'
  if (allowVertical && ry < 0.28) return 'top'
  if (allowVertical && ry > 0.72) return 'bottom'
  return 'center'
}

/** 结构校验与净化：剔除缺失 pane 的叶子、钳制 ratio、按不变量折叠非法结构 */
export function sanitizeLayout(
  node: FreeLayoutNode | null,
  hasPane: (paneId: string) => boolean
): FreeLayoutNode | null {
  if (!node) return null
  if (node.kind === 'leaf') return hasPane(node.paneId) ? node : null
  const a = sanitizeLayout(node.a, hasPane)
  const b = sanitizeLayout(node.b, hasPane)
  if (!a && !b) return null
  if (!a) return b
  if (!b) return a
  return { ...node, ratio: clamp(node.ratio, 5, 95), a, b }
}

export function defaultPaneMinSize(type: FreePaneType): { width: number; height: number } {
  return FREE_PANE_MIN_SIZE[type]
}

export { FREE_MAX_PANES }
