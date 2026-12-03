/**
 * 标题折叠投影的 PM decoration 通道。
 *
 * 背景：直接向编辑器 DOM setAttribute 投影隐藏/折叠态在 PM 世界不成立——
 * 同一事务引发的 BN/React nodeview 重绘会在同一帧内换掉全部 .bn-block-outer 载体，
 * 新节点无属性；普通 typing 同样替换载体。
 * 本项目既有规约（codeHighlight/footnoteStatus 冻结修复实证）：
 * 「编辑器内 DOM 的视图态投影必须走 PM 自身渲染（decoration），禁止
 * update/onChange 链路 setAttribute」——本插件即 fold 投影的合规实现。
 *
 * 机制要点：
 * - 状态权威仍在 React 侧（fold 记忆持久化/TOC 联动/签名恢复语义不变）；
 *   本插件只是投影通道：state 持有最近一次投影的 hiddenIds/collapsedIds（块 nativeId
 *   集），apply 时在 meta 更新后全量重建 DecorationSet；docChanged 按结构判定分流
 *   （2026-12-03 大文档性能实证修订）：触及块结构的事务全量重建（复制粘贴同 id
 *   块的扫描式投影语义由此保住），纯键入只做 DecorationSet.map 平移——块 id 是
 *   attr 而非内容，文本编辑不改变命中关系，位置随文档平移天然正确。
 * - Decoration.node 作用于 blockContainer 本体（pos 即容器起点，对照
 *   numberedIndexing 的 pos+1 contentNode 落点差异）——blockContainer 是自定义
 *   NodeView 但其 spec.update 返回 true 后 PM 走 updateInner → updateOuterDeco →
 *   patchOuterDeco 原地补丁属性（prosemirror-view 源码实证），attr 落在
 *   .bn-block-outer 且不触发结构重建，CSS/closest 消费点（GitGutter/TocRail/
 *   .wb-folded-hidden 隐藏规则）逐字兼容。
 * - React 侧经 tr.setMeta(key, projection) + addToHistory:false 通知投影变化；
 *   meta-only 事务无 step，prosemirror-history 天然不记录（annotation 同款结论），
 *   且 tiptap update（docChanged 门槛）不触发——onChange 不回声，无自激环。
 * - 全量重建而非增量 diff：与 footnoteStatus/numberedIndexing 同一简化裁定，
 *   语义无条件正确，折叠规模（顶层块数）下成本可忽略。
 * - 重复 nativeId（复制粘贴残留）下扫描式投影作用于全部同 id 容器——比
 *   querySelector 首命中语义更保守（宁多勿错），属可接受残留。
 */

import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { transactionTouchesBlockStructure } from '../core/pmStructural'
import {
  FOLD_HIDDEN_ATTR,
  FOLD_HIDDEN_CLASS,
  HEADING_COLLAPSED_ATTR,
  HEADING_COLLAPSED_CLASS
} from './headingFoldLogic'

// —————————————————————————————— 投影负载与插件状态 ——————————————————————————————

/** React → PM 的投影负载：块 nativeId 集（facade binding key → nativeId 的映射在 React 侧完成） */
export interface HeadingFoldProjection {
  hiddenIds: readonly string[]
  collapsedIds: readonly string[]
}

export interface HeadingFoldPluginState {
  hiddenIds: ReadonlySet<string>
  collapsedIds: ReadonlySet<string>
  decorations: DecorationSet
}

/** meta 键与插件键同一对象：tr.setMeta(mcHeadingFoldPluginKey, projection) */
export const mcHeadingFoldPluginKey = new PluginKey<HeadingFoldPluginState>('mcHeadingFold')

// —————————————————————————————— decoration 构建（纯函数，headless 可测） ——————————————————————————————

interface FoldScanDoc {
  descendants: (
    cb: (
      node: {
        type: { name: string }
        attrs: Record<string, unknown>
        nodeSize: number
      },
      pos: number
    ) => boolean | void
  ) => void
}

/**
 * 扫描文档构建折叠投影 decoration：hidden/collapsed 命中的 blockContainer
 * 携带 attr + class（attr 口径与 GitGutter/TocRail 的 closest 查询、
 * .wb-folded-hidden 的 display:none 规则逐字兼容）。
 */
export function buildHeadingFoldDecorations(
  doc: FoldScanDoc,
  hiddenIds: ReadonlySet<string>,
  collapsedIds: ReadonlySet<string>
): Decoration[] {
  if (hiddenIds.size === 0 && collapsedIds.size === 0) return []
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'blockContainer') return true
    const id = typeof node.attrs.id === 'string' ? node.attrs.id : ''
    if (!id) return true
    const hidden = hiddenIds.has(id)
    const collapsed = collapsedIds.has(id)
    if (!hidden && !collapsed) return true
    const attrs: Record<string, string> = {}
    const classes: string[] = []
    if (hidden) {
      attrs[FOLD_HIDDEN_ATTR] = 'true'
      classes.push(FOLD_HIDDEN_CLASS)
    }
    if (collapsed) {
      attrs[HEADING_COLLAPSED_ATTR] = 'true'
      classes.push(HEADING_COLLAPSED_CLASS)
    }
    if (classes.length > 0) {
      attrs.class = classes.join(' ')
    }
    // pos 即 blockContainer 起点（对照 numberedIndexing：pos+1 才是 contentNode）——
    // 装饰范围覆盖整个容器（含嵌套子树），落点 .bn-block-outer
    decorations.push(Decoration.node(pos, pos + node.nodeSize, attrs))
    return true
  })
  return decorations
}

// —————————————————————————————— tiptap 扩展 ——————————————————————————————

/**
 * 折叠投影的 tiptap 扩展（经 `_tiptapOptions.extensions` 挂载）。
 * init 空投影；apply：meta 到达更新 id 集并重建；docChanged 用既有 id 集重建
 * （位置随文档漂移天然正确）；其余事务零成本透传。
 */
export const markdownHeadingFoldExtension = Extension.create({
  name: 'mcHeadingFold',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: mcHeadingFoldPluginKey,
        state: {
          init: (): HeadingFoldPluginState => ({
            hiddenIds: new Set(),
            collapsedIds: new Set(),
            decorations: DecorationSet.empty
          }),
          apply: (tr, prev, _oldState, newState) => {
            const meta = tr.getMeta(mcHeadingFoldPluginKey) as HeadingFoldProjection | undefined
            const metaApplied = meta !== undefined
            const hiddenIds = metaApplied ? new Set(meta.hiddenIds) : prev.hiddenIds
            const collapsedIds = metaApplied ? new Set(meta.collapsedIds) : prev.collapsedIds
            if (!metaApplied && !tr.docChanged) return prev
            if (!metaApplied && tr.docChanged && !transactionTouchesBlockStructure(tr)) {
              return {
                hiddenIds,
                collapsedIds,
                decorations: prev.decorations.map(tr.mapping, tr.doc)
              }
            }
            return {
              hiddenIds,
              collapsedIds,
              decorations: DecorationSet.create(
                newState.doc,
                buildHeadingFoldDecorations(newState.doc as unknown as FoldScanDoc, hiddenIds, collapsedIds)
              )
            }
          }
        },
        props: {
          decorations(state) {
            return mcHeadingFoldPluginKey.getState(state)?.decorations
          }
        }
      })
    ]
  }
})

// —————————————————————————————— React 侧投影分发助手 ——————————————————————————————

interface TransactCapable {
  transact: (fn: (tr: never) => void) => void
}

/**
 * React 状态权威 → PM 投影通道的单向分发。
 * meta-only 事务（无 step/无选区变化）：不进 undo 栈（prosemirror-history 跳过无 step
 * 事务）、不触发 tiptap update（docChanged 门槛）→ facade.onDocumentChange 不回声；
 * BN transact 的 `!tr.isGeneric` 分支保证 meta 事务正常分发（meta 存在即非 generic）。
 */
export function dispatchHeadingFoldProjection(editor: unknown, projection: HeadingFoldProjection): void {
  const target = editor as TransactCapable
  target.transact((tr) => {
    const transaction = tr as unknown as {
      setMeta: (key: unknown, value: unknown) => unknown
    }
    transaction.setMeta(mcHeadingFoldPluginKey, projection)
    transaction.setMeta('addToHistory', false)
  })
}
