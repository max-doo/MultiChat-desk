/**
 * 事务结构变更探测 —— 增量 decoration 插件的共用判定。
 *
 * 背景（2026-12-03 大文档性能实证）：多个 PM 插件在每笔 docChanged 事务里
 * 全量重建 DecorationSet，15k 块文档下输入延迟高达约 900ms。要把重建降级为
 * DecorationSet.map 平移，需要一个可靠判定：哪些事务会改变「块级结构」。
 *
 * 本文件的裁定是保守的：宁可多报结构变更（代价=一次全量重建），不可漏报
 * （漏报=装饰位置或值错误）。纯文本键入、选区变化、marks 增删（bold/italic）
 * 不报结构变更；块的分裂/合并/拖拽/类型转换/start 属性变化必报。
 */
import type { Transaction } from '@tiptap/pm/state'
import {
  AddMarkStep,
  AddNodeMarkStep,
  AttrStep,
  DocAttrStep,
  RemoveMarkStep,
  RemoveNodeMarkStep,
  ReplaceAroundStep,
  ReplaceStep
} from '@tiptap/pm/transform'

interface ScanCapableDoc {
  content: { size: number }
  nodesBetween: (
    from: number,
    to: number,
    cb: (node: { type: { name: string }; nodeSize: number }, pos: number) => boolean | void
  ) => void
}

/**
 * 扫描区间内是否存在 blockContainer 的边界（起点或终点）。
 * nodesBetween 只回报「与区间相交」的容器节点，边界判定必须显式比较位置：
 * 内容内部的编辑不会扫到容器起/终点，跨边界的 split/merge 必扫到其一。
 */
function rangeTouchesContainerBoundary(doc: ScanCapableDoc, from: number, to: number): boolean {
  const size = doc.content.size
  const scanFrom = Math.max(0, Math.min(from, size))
  const scanTo = Math.max(scanFrom, Math.min(to, size))
  let hit = false
  doc.nodesBetween(scanFrom, scanTo, (node, pos) => {
    if (hit) return false
    if (node.type.name !== 'blockContainer') return true
    const start = pos
    const end = pos + node.nodeSize
    if ((scanFrom <= start && start <= scanTo) || (scanFrom <= end && end <= scanTo)) {
      hit = true
      return false
    }
    return true
  })
  return hit
}

function sliceContainsBlockContainer(slice: unknown): boolean {
  const content = (
    slice as { content?: { descendants?: (cb: (node: { type: { name: string } }) => void) => void } } | null | undefined
  )?.content
  if (!content || typeof content.descendants !== 'function') return false
  let found = false
  content.descendants((node) => {
    if (node.type.name === 'blockContainer') found = true
  })
  return found
}

/**
 * 事务是否触及块级结构。
 *
 * 判定顺序（命中即短路返回 true）：
 * 1. AttrStep / DocAttrStep（列表 start、块类型转换经的属性通道——保守一律算结构变更）；
 * 2. 同一事务含 ≥2 个替换类 step 时保守判结构（2026-12-03 独立审查 P1 返修）：
 *    `step.getMap()` 的 fromA/toA/fromB/toB 是该步前后中间文档坐标，多步替换下
 *    直接扫 transaction.before/doc 坐标系错位，漏判代价（装饰过期）大于误报代价
 *    （一次全量重建），而单步替换路径坐标天然正确不受影响；
 * 3. ReplaceStep/ReplaceAroundStep 的插入 slice 含 blockContainer，或 slice 带
 *    openStart/openEnd（跨节点边界的部分节点，一律保守判结构）；
 * 4. step 映射覆盖的旧/新坐标区间（±1 扩张）内含 blockContainer 边界——覆盖删除、
 *    合并、拖拽等不在插入 slice 里显形的情形；
 * 5. marks 系 step（bold/italic/link 等）直接跳过——不影响块结构。
 */
export function transactionTouchesBlockStructure(transaction: Transaction): boolean {
  let replaceishCount = 0
  for (const step of transaction.steps) {
    if (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) replaceishCount += 1
  }
  if (replaceishCount >= 2) return true
  for (const step of transaction.steps) {
    if (step instanceof AttrStep || step instanceof DocAttrStep) return true
    if (
      step instanceof AddMarkStep ||
      step instanceof RemoveMarkStep ||
      step instanceof AddNodeMarkStep ||
      step instanceof RemoveNodeMarkStep
    ) {
      continue
    }
    if (!(step instanceof ReplaceStep) && !(step instanceof ReplaceAroundStep)) continue

    const slice = step.slice as { openStart?: number; openEnd?: number } | null | undefined
    if ((slice?.openStart ?? 0) > 0 || (slice?.openEnd ?? 0) > 0) return true
    if (sliceContainsBlockContainer(slice)) return true

    const beforeDoc = transaction.before as unknown as ScanCapableDoc
    const afterDoc = transaction.doc as unknown as ScanCapableDoc
    let boundaryHit = false
    step.getMap().forEach((fromA: number, toA: number, fromB: number, toB: number) => {
      if (boundaryHit) return
      if (rangeTouchesContainerBoundary(beforeDoc, fromA - 1, toA + 1)) {
        boundaryHit = true
        return
      }
      if (rangeTouchesContainerBoundary(afterDoc, fromB - 1, toB + 1)) boundaryHit = true
    })
    if (boundaryHit) return true
  }
  return false
}
