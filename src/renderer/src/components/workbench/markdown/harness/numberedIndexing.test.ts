/**
 * numberedListItem 序号装饰插件验收 —— 编辑器内有序列表序号渲染链修复（P0 渲染缺口）。
 *
 * 验证对象：core/numberedIndexing.ts（BN 0.57 IndexingPlugin 算法思想的独立重写实现，
 * MPL-2.0 合规说明见实现文件头部）。
 *
 * 验证面：
 * - 插件注册进 schema 装配链（spec 扩展段 → ExtensionManager → PM 插件表）
 * - 编号语义：连续递增 / start 非 1 起始锚定 / 段落打断重新计数 / 嵌套层级独立计数 /
 *   相邻连续时 mid-item start 被忽略（BN 链式锚定语义对齐）
 * - 突变重排：中途插入、Enter 分裂后编号随文档即时更新
 *
 * headless 无 DOM 渲染，验证落在装饰集内容本身（data-index 值 × 文档序）——
 * Decoration.node → outer-deco → .bn-block-content 属性合并是 PM/BN 库内机制，
 * CSS 消费链（--index:attr(data-index)）为 stock 规则无需项目侧改动。
 */

import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema, type BnJsonBlock } from '../core/irBlockNote'
import { enablePlugins } from './harnessDriver'
import { NUMBERED_INDEXING_PLUGIN_KEY } from '../core/numberedIndexing'

const schema = createMarkdownBnSchema()

function boot(blocks: BnJsonBlock[]): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: blocks as never
  }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

interface DecorationLike {
  type?: { attrs?: Record<string, string> }
  attrs?: Record<string, string>
}

interface PluginStateHolder {
  key: string
  getState: (state: unknown) => { find: () => DecorationLike[] } | undefined
}

function indexingPlugin(editor: BlockNoteEditor): PluginStateHolder {
  const state = (editor.prosemirrorView as unknown as { state: { plugins: PluginStateHolder[] } }).state
  const plugin = state.plugins.find((p) => typeof p.key === 'string' && p.key.startsWith(NUMBERED_INDEXING_PLUGIN_KEY))
  if (!plugin) throw new Error('indexing plugin not registered')
  return plugin
}

/** 按文档序读取全部 numberedListItem 的 data-index（装饰 find() 按位置升序返回） */
function readIndices(editor: BlockNoteEditor): number[] {
  const plugin = indexingPlugin(editor)
  const state = (editor.prosemirrorView as unknown as { state: unknown }).state
  const set = plugin.getState(state)
  if (!set) return []
  return set.find().map((decoration) => {
    const attrs = decoration.type?.attrs ?? decoration.attrs ?? {}
    return Number(attrs['data-index'])
  })
}

describe('插件注册与基础编号', () => {
  it('插件经 spec 扩展段注册进 PM 插件表', () => {
    const editor = boot([{ type: 'numberedListItem', content: '一' } as never])
    expect(() => indexingPlugin(editor)).not.toThrow()
  })

  it('连续三项编号 1,2,3', () => {
    const editor = boot([
      { type: 'numberedListItem', content: '甲' } as never,
      { type: 'numberedListItem', content: '乙' } as never,
      { type: 'numberedListItem', content: '丙' } as never
    ])
    expect(readIndices(editor)).toEqual([1, 2, 3])
  })

  it('单项从 1 开始', () => {
    const editor = boot([{ type: 'numberedListItem', content: '唯一项' } as never])
    expect(readIndices(editor)).toEqual([1])
  })

  it('无 numberedListItem 时装饰集为空', () => {
    const editor = boot([{ type: 'paragraph', content: '纯段落' } as never])
    expect(readIndices(editor)).toEqual([])
  })
})

describe('start 属性与计数连续性', () => {
  it('start=5 起始锚定：首项 5、后续连续 6', () => {
    const editor = boot([
      { type: 'numberedListItem', content: '第五', props: { start: 5 } } as never,
      { type: 'numberedListItem', content: '第六' } as never
    ])
    expect(readIndices(editor)).toEqual([5, 6])
  })

  it('相邻连续时 mid-item start 被忽略（BN 链式锚定语义）', () => {
    const editor = boot([
      { type: 'numberedListItem', content: '一' } as never,
      { type: 'numberedListItem', content: '二', props: { start: 9 } } as never,
      { type: 'numberedListItem', content: '三' } as never
    ])
    // 与 BN IndexingPlugin 一致：前驱已被 memo 锚定则 +1 连续，mid-item start 不参与
    expect(readIndices(editor)).toEqual([1, 2, 3])
  })

  it('段落打断后重新从 1 计数', () => {
    const editor = boot([
      { type: 'numberedListItem', content: '甲' } as never,
      { type: 'numberedListItem', content: '乙' } as never,
      { type: 'paragraph', content: '间断' } as never,
      { type: 'numberedListItem', content: '新列表一' } as never,
      { type: 'numberedListItem', content: '新列表二' } as never
    ])
    expect(readIndices(editor)).toEqual([1, 2, 1, 2])
  })

  it('其他列表类型打断同样重新计数（bullet 不延续 numbered）', () => {
    const editor = boot([
      { type: 'numberedListItem', content: '有序一' } as never,
      { type: 'bulletListItem', content: '无序插入' } as never,
      { type: 'numberedListItem', content: '重开一' } as never
    ])
    expect(readIndices(editor)).toEqual([1, 1])
  })
})

describe('嵌套层级独立计数', () => {
  it('嵌套子列表从 1 独立编号，不延续外层', () => {
    const editor = boot([
      {
        type: 'numberedListItem',
        content: '外层一',
        children: [{ type: 'numberedListItem', content: '内层一' }]
      } as never,
      { type: 'numberedListItem', content: '外层二' } as never
    ])
    // 文档序：外层一(1) → 内层一(1) → 外层二(2)
    expect(readIndices(editor)).toEqual([1, 1, 2])
  })

  it('嵌套多项内部连续', () => {
    const editor = boot([
      {
        type: 'numberedListItem',
        content: '外层',
        children: [
          { type: 'numberedListItem', content: '内一' },
          { type: 'numberedListItem', content: '内二' }
        ]
      } as never
    ])
    expect(readIndices(editor)).toEqual([1, 1, 2])
  })
})

describe('突变重排（docChanged 即时重建）', () => {
  it('中途插入新项后编号即时重排', () => {
    const editor = boot([
      { type: 'numberedListItem', content: '甲' } as never,
      { type: 'numberedListItem', content: '丙' } as never
    ])
    expect(readIndices(editor)).toEqual([1, 2])

    editor.insertBlocks(
      [{ type: 'numberedListItem', content: '乙插入' } as never],
      editor.document[0].id,
      'after'
    )
    expect(readIndices(editor)).toEqual([1, 2, 3])
  })

  it('Enter 分裂延续类型后编号连续增长', () => {
    const editor = boot([{ type: 'numberedListItem', content: '条目' } as never])
    editor.setTextCursorPosition(editor.document[0].id, 'end')
    const view = editor.prosemirrorView as unknown as {
      state: { plugins: Array<{ props?: { handleKeyDown?: (v: unknown, e: unknown) => boolean } }> }
    }
    const event = { key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }
    for (const plugin of view.state.plugins) {
      if (plugin.props?.handleKeyDown?.(view, event)) break
    }
    expect(readIndices(editor)).toEqual([1, 2])
  })

  it('删除中间项后编号收缩', () => {
    const editor = boot([
      { type: 'numberedListItem', content: '甲' } as never,
      { type: 'numberedListItem', content: '乙' } as never,
      { type: 'numberedListItem', content: '丙' } as never
    ])
    editor.removeBlocks([editor.document[1].id])
    expect(readIndices(editor)).toEqual([1, 2])
  })

  it('首项设为 start=7 后整链重锚', () => {
    const editor = boot([
      { type: 'numberedListItem', content: '甲' } as never,
      { type: 'numberedListItem', content: '乙' } as never
    ])
    editor.updateBlock(editor.document[0] as never, { props: { start: 7 } } as never)
    expect(readIndices(editor)).toEqual([7, 8])
  })
})
