/**
 * numberedListItem 序号装饰插件 —— 编辑器内有序列表的 data-index 投影。
 *
 * 背景：BN 0.57 默认 numberedListItem spec 的扩展段携带 indexing decorations 插件，
 * 项目 override 只接管 render/键盘语义后该插件丢失，编辑器内序号不渲染
 * （CSS 消费链：`--index:attr(data-index)` → `content:var(--index) "."`，
 * style.css 的 data-prev-type/data-prev-index 分支在 0.57 是死引用，唯一真相即本插件）。
 *
 * 实现说明（MPL-2.0 合规）：算法思想对齐 BN IndexingPlugin（文档扫描 + 相邻同型
 * 连续计数 + start 锚点 + 装饰投影），代码为独立重写——不复用其变量命名与结构，
 * 并做两处有意的简化：
 * ① 编号计算利用扫描天然的前序性：同层相邻前驱必已入 memo，直接 +1；
 *    非相邻前驱（隔着其他类型块）按 start ?? 1 重新开始——后向回溯链与 isFirst
 *    元数据只是其增量 diff 的副产品，对装饰投影本身无必要；
 * ② 增量策略（2026-12-03 大文档性能实证修订，替换原「每事务全量重建」）：
 *    键入类事务并不改变块级结构，此时装饰集只做 `DecorationSet.map()` 平移——
 *    非结构性编辑绝不可能改变任何块的序号（序号由相邻块链决定），位置随文档
 *    平移天然正确；触及块结构的事务（分裂/合并/拖拽/类型转换/start 属性）才
 *    全量重建。结构判定见 core/pmStructural.ts，判定原则是保守宁可多报。
 *    15k 块文档下纯键入的重建成本（约 150–190ms/键）被降到只随装饰集线性 map。
 *
 * 渲染侧零额外 CSS：Decoration.node attrs 由 PM NodeView outer-deco 机制合并进
 * .bn-block-content 属性，正好落在 BN 自带 `[data-content-type=numberedListItem]`
 * 的 --index 消费点。
 */

import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node as PmNode } from '@tiptap/pm/model'
import { transactionTouchesBlockStructure } from './pmStructural'

export const NUMBERED_INDEXING_PLUGIN_KEY = 'numbered-list-indexing-decorations'

/** 单个 numberedListItem 容器的显示序号：相邻同型前驱 +1，否则 start ?? 1 起锚 */
function displayIndexFor(
  container: PmNode,
  containerPos: number,
  doc: PmNode,
  memo: Map<PmNode, number>
): number {
  const previousSibling = doc.resolve(containerPos).nodeBefore
  if (previousSibling !== null) {
    const continuing = memo.get(previousSibling)
    if (continuing !== undefined) {
      const next = continuing + 1
      memo.set(container, next)
      return next
    }
  }
  const startAttr = (container.firstChild?.attrs as Record<string, unknown> | undefined)?.start
  // 与 BN 原生语义对齐：falsy start（0/undefined）一律按 1 锚定
  // （start=0 在 markdown/HTML ol 语义里均非有效起始值，不存在真实语料场景）
  const anchor = typeof startAttr === 'number' && startAttr !== 0 ? startAttr : 1
  memo.set(container, anchor)
  return anchor
}

/** 扫描整篇文档，为每个 numberedListItem 内容节点产出 data-index 装饰 */
function buildNumberedDecorations(doc: PmNode): DecorationSet {
  const decorations: Decoration[] = []
  const memo = new Map<PmNode, number>()

  doc.descendants((node, pos) => {
    if (node.type.name !== 'blockContainer') return true
    const contentNode = node.firstChild
    if (!contentNode || contentNode.type.name !== 'numberedListItem') return true

    const index = displayIndexFor(node, pos, doc, memo)
    // container 的内容区从 pos+1 开始：装饰范围即 numberedListItem 节点本体，
    // 落点是该节点的 nodeDOM（.bn-block-content），与 CSS 消费点对齐
    decorations.push(
      Decoration.node(pos + 1, pos + 1 + contentNode.nodeSize, {
        'data-index': String(index)
      })
    )
    return true
  })

  return DecorationSet.create(doc, decorations)
}

/**
 * 序号装饰 PM 插件。状态 = DecorationSet；
 * init 全量构建；docChanged 非结构事务 `DecorationSet.map()` 平移、
 * 结构事务全量重建（见头部简化说明②）；meta-only/selection-only 事务零成本透传。
 */
export function createNumberedIndexingPlugin(): Plugin {
  return new Plugin({
    key: new PluginKey(NUMBERED_INDEXING_PLUGIN_KEY),
    state: {
      init: (_config, state) => buildNumberedDecorations(state.doc),
      apply: (transaction, previous) => {
        if (!transaction.docChanged) return previous
        if (!transactionTouchesBlockStructure(transaction)) {
          return previous.map(transaction.mapping, transaction.doc)
        }
        return buildNumberedDecorations(transaction.doc)
      }
    },
    props: {
      decorations(state) {
        return this.getState(state)
      }
    }
  })
}
