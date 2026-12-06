/**
 * wikiLink 自定义 inline（atom）—— 契约表：content 'none' + props target/display/anchor。
 *
 * 渲染实现（工作台切换性能优化 1.4）：原生 DOM 行内节点。
 * 旧实现是 createReactInlineContentSpec 的 React 行内节点视图——BlockNote/tiptap
 * 的 portal 登记表每注册/移除一个节点视图都会整份复制对象并通知订阅者，
 * 双链密集文档（1200 个双链）仅此一项开销约 782ms，且随数量平方增长；
 * 每个 WikiLinkRender 还单独订阅 fileTree，React 树开销同样与数量成正比。
 * 现改为 @blocknote/core 的 createInlineContentSpec vanilla 渲染：
 * render 直接返回 DOM，图标经 renderToStaticMarkup 缓存克隆，
 * 解析在渲染时对 pane store 惰性取值一次性完成，不订阅 store。
 *
 * 缺失态刷新机制（直连 DOM 同步）：
 * 原设计走 ProseMirror 装饰通道——装饰签名 attrs 变化触发节点视图重建。
 * 2026-12-06 PM 1.44 源码实证此机制对叶子 atom 不成立：装饰不匹配后
 * ViewTreeUpdater.updateNextNode 走 NodeViewDesc.update 快路径，
 * sameMarkup 成立即原地 patch 装饰 attrs（DOM 上确实出现 data-mc-wikisig），
 * 但 render-once 的节点视图从不重建，chip 内容永远停留在初始解析。
 * 叶子 atom 的 DOM 内部归节点视图私有（PM 不读其内容、视图生命周期内
 * 也不会重渲染整节点），故文件树变化后由装配层直接扫描编辑器 DOM、
 * 按当前解析原地重写签名变化的 chip（wikiLinkRuntime.refreshWikiLinkChips），
 * 这是唯一正确的刷新路径。
 *
 * 点击打开目标文件的交互在 plugins/wikiLinkTypeahead.tsx：解析所需的完整上下文已在芯片 title 与
 * 包装元素的 data-inline-content-type / data-target 等数据属性上，事件委托可还原。
 */
import type { StyleSchema } from '@blocknote/core'
import { createInlineContentSpec } from '@blocknote/core'
import type { BlockNoteEditor } from '@blocknote/core'
import {
  buildWikiLinkChipDom,
  resolveWikiLinkForEditor,
  type WikiLinkRenderResolution
} from './wikiLinkRuntime'

export const wikiLinkConfig = {
  type: 'wikiLink' as const,
  propSchema: {
    target: { default: '' },
    display: { default: undefined, type: 'string' as const },
    anchor: { default: undefined, type: 'string' as const }
  },
  content: 'none' as const
}

interface WikiLinkInlineContentNode {
  type: 'wikiLink'
  props: { target: string; display?: string; anchor?: string }
}

export const wikiLinkInlineSpec = createInlineContentSpec(
  wikiLinkConfig,
  {
    render: (
      inlineContent: WikiLinkInlineContentNode,
      _updateInlineContent: unknown,
      editor: BlockNoteEditor<never, never, StyleSchema>
    ) => {
      const target = inlineContent.props.target ?? ''
      const display = inlineContent.props.display
      const resolution = resolveWikiLinkForEditor(editor, target)
      return { dom: buildWikiLinkChipDom(target, display, resolution) }
    },
    toExternalHTML: (
      inlineContent: WikiLinkInlineContentNode,
      editor: BlockNoteEditor<never, never, StyleSchema>
    ) => {
      const target = inlineContent.props.target ?? ''
      const resolution: WikiLinkRenderResolution = resolveWikiLinkForEditor(editor, target)
      return { dom: buildWikiLinkChipDom(target, inlineContent.props.display, resolution) }
    }
  } as never
)
