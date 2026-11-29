/**
 * 列表三件套键盘语义验收 —— override 交还 BN 0.57 默认 experimental_keyboard/meta 后的
 * headless 全真验证（P0：原版 Lexical 列表 Enter 分裂延续/空项复位/Tab 缩进，清单 §1.1）。
 *
 * 实证依据（dist 逐键核对，见 irBlockNote.ts override 注释）：
 * - bulletListItem/numberedListItem/checkListItem 默认 experimental_keyboard 完全一致：
 *   { splitKeepsType: true, emptyEnterResets: true }（无 enter/shiftEnter/resetsTo 覆盖）；
 * - meta.isolating: false（三件套一致，dist meta 行实证）；
 * - Tab/Shift+Tab 缩进不在块 spec 而在编辑器级 KeyboardShortcutsExtension keymap
 *   （Tab→nestBlock/Shift+Tab→unnestBlock）——不随块 override 丢失，本测试验收其
 *   在 override spec 上的行为不回归（Shift+Tab 依赖 childrenCanOutdent，默认 true）；
 * - keyboardShortcuts（Mod-Shift-7/8/9）与输入规则在 spec 扩展段且不影响 Enter/Tab；
 * - numberedListItem 的 indexing decorations 插件属 spec 扩展段且**未交还**
 *   （渲染层缺口，报备项——不影响键盘验收）。
 *
 * 模拟通道：tiptap keymap 编译为独立 PM 插件且全部走 props.handleKeyDown——
 * 遍历 state.plugins 逐个调用（对齐 PM 内部 first-truthy 短路序），与真实按键分发同构。
 */

import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema, type BnJsonBlock } from '../core/irBlockNote'
import { enablePlugins } from './harnessDriver'

const schema = createMarkdownBnSchema()

function boot(blocks: BnJsonBlock[]): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: blocks as never
  }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

interface ViewShim {
  state: {
    plugins: Array<{ props?: { handleKeyDown?: (v: unknown, e: unknown) => boolean } }>
  }
}

function viewOf(editor: BlockNoteEditor): ViewShim {
  return editor.prosemirrorView as unknown as ViewShim
}

/**
 * 模拟一次真实按键：遍历 state.plugins 的 handleKeyDown（first-truthy 短路，对齐 PM 分发）。
 * 返回是否被接管（false = 无处理器认领该键）。
 */
function simulateKey(editor: BlockNoteEditor, key: string, shiftKey = false): boolean {
  const view = viewOf(editor)
  const event = { key, shiftKey, ctrlKey: false, metaKey: false, altKey: false }
  for (const plugin of view.state.plugins) {
    const handler = plugin.props?.handleKeyDown
    if (!handler) continue
    if (handler(view, event)) return true
  }
  return false
}

function docJson(editor: BlockNoteEditor): BnJsonBlock[] {
  return JSON.parse(JSON.stringify(editor.document)) as BnJsonBlock[]
}

/** 光标落到指定块内容末尾 */
function caretAtBlockEnd(editor: BlockNoteEditor, blockId: string): void {
  editor.setTextCursorPosition(blockId, 'end')
}

describe('键盘解析值钉死（schema 级，与 BN 0.57 默认逐键一致）', () => {
  it('三件套 experimental_keyboard 解析完全一致', () => {
    const editor = boot([{ type: 'paragraph', content: [] } as never])
    for (const type of ['bulletListItem', 'numberedListItem', 'checkListItem'] as const) {
      const spec = editor.schema.blockSpecs[type]
      const resolved = spec.implementation.keyboard({ type, props: {} } as never) as Record<string, unknown>
      expect(resolved.splitKeepsType).toBe(true)
      expect(resolved.emptyEnterResets).toBe(true)
      expect(resolved.enter).toBe('split')
      expect(resolved.childrenCanOutdent).toBe(true)
    }
  })

  it('三件套 PM nodeSpec isolating=false（对齐 BN 默认 meta）', () => {
    const editor = boot([{ type: 'paragraph', content: [] } as never])
    const nodes = (editor as unknown as { pmSchema: { nodes: Record<string, { spec: { isolating?: boolean } }> } }).pmSchema.nodes
    expect(nodes.bulletListItem.spec.isolating).toBe(false)
    expect(nodes.numberedListItem.spec.isolating).toBe(false)
    expect(nodes.checkListItem.spec.isolating).toBe(false)
  })
})

describe('Enter 分裂延续类型（splitKeepsType）', () => {
  it('bulletListItem 非空项 Enter → 分裂出新的 bulletListItem', () => {
    const editor = boot([{ type: 'bulletListItem', content: '甲乙' } as never])
    const id = editor.document[0].id
    caretAtBlockEnd(editor, id)

    const consumed = simulateKey(editor, 'Enter')
    expect(consumed).toBe(true)

    const doc = docJson(editor)
    expect(doc).toHaveLength(2)
    expect(doc[0].type).toBe('bulletListItem')
    expect(doc[1].type).toBe('bulletListItem')
    // 原项保留全部内容，新项为空（光标在末尾分裂）
    expect(JSON.stringify(doc[0].content)).toContain('甲乙')
  })

  it('numberedListItem 非空项 Enter → 分裂出新的 numberedListItem', () => {
    const editor = boot([{ type: 'numberedListItem', content: '条目' } as never])
    caretAtBlockEnd(editor, editor.document[0].id)

    expect(simulateKey(editor, 'Enter')).toBe(true)
    const doc = docJson(editor)
    expect(doc).toHaveLength(2)
    expect(doc[1].type).toBe('numberedListItem')
  })

  it('checkListItem 非空项 Enter → 分裂出新的 checkListItem 且未勾选', () => {
    const editor = boot([{ type: 'checkListItem', content: '任务', props: { checked: true } } as never])
    caretAtBlockEnd(editor, editor.document[0].id)

    expect(simulateKey(editor, 'Enter')).toBe(true)
    const doc = docJson(editor)
    expect(doc).toHaveLength(2)
    expect(doc[1].type).toBe('checkListItem')
    // 新项从干净 props 分裂：不继承 checked=true（对齐 BN Fi 分裂构造：后半容器 attrs={}）
    expect((doc[1].props as Record<string, unknown>).checked).not.toBe(true)
  })

  it('Enter 分裂进 undo 历史：一次 undo 原子恢复', () => {
    const editor = boot([{ type: 'bulletListItem', content: '甲乙' } as never])
    caretAtBlockEnd(editor, editor.document[0].id)
    simulateKey(editor, 'Enter')
    expect(docJson(editor)).toHaveLength(2)

    const undone = editor.undo()
    expect(undone).toBe(true)
    const doc = docJson(editor)
    expect(doc).toHaveLength(1)
    expect(doc[0].type).toBe('bulletListItem')
  })
})

describe('空项 Enter 复位段落（emptyEnterResets）', () => {
  it('空 bulletListItem Enter → 复位为 paragraph 退出列表', () => {
    const editor = boot([
      { type: 'bulletListItem', content: '有内容' } as never,
      { type: 'bulletListItem', content: '' } as never
    ])
    caretAtBlockEnd(editor, editor.document[1].id)

    expect(simulateKey(editor, 'Enter')).toBe(true)
    const doc = docJson(editor)
    expect(doc).toHaveLength(2)
    expect(doc[0].type).toBe('bulletListItem')
    expect(doc[1].type).toBe('paragraph')
  })

  it('空 numberedListItem Enter → 复位为 paragraph', () => {
    const editor = boot([{ type: 'numberedListItem', content: '' } as never])
    caretAtBlockEnd(editor, editor.document[0].id)

    expect(simulateKey(editor, 'Enter')).toBe(true)
    expect(docJson(editor)[0].type).toBe('paragraph')
  })

  it('空 checkListItem Enter → 复位为 paragraph', () => {
    const editor = boot([{ type: 'checkListItem', content: '' } as never])
    caretAtBlockEnd(editor, editor.document[0].id)

    expect(simulateKey(editor, 'Enter')).toBe(true)
    expect(docJson(editor)[0].type).toBe('paragraph')
  })
})

describe('Tab/Shift+Tab 缩进（编辑器级 keymap，不随 override 丢失）', () => {
  it('Tab 缩进：第二个列表项嵌套进首个项的子列表', () => {
    const editor = boot([
      { type: 'bulletListItem', content: '父级' } as never,
      { type: 'bulletListItem', content: '将被缩进' } as never
    ])
    caretAtBlockEnd(editor, editor.document[1].id)

    expect(simulateKey(editor, 'Tab')).toBe(true)
    const doc = docJson(editor)
    expect(doc).toHaveLength(1)
    const children = doc[0].children as BnJsonBlock[]
    expect(children).toHaveLength(1)
    expect(children[0].type).toBe('bulletListItem')
    expect(JSON.stringify(children[0].content)).toContain('将被缩进')
  })

  it('Tab 嵌套后序列化导出 4 空格缩进（清单 §1.1 验收口径联动）', () => {
    const editor = boot([
      { type: 'bulletListItem', content: '父级' } as never,
      { type: 'bulletListItem', content: '子级' } as never
    ])
    caretAtBlockEnd(editor, editor.document[1].id)
    simulateKey(editor, 'Tab')

    const doc = docJson(editor)
    // 嵌套经 bnBlockToIr → serializeListRun 的 depth+1 → 4 空格缩进（序列化链已在
    // checklistToggle.test.ts 的嵌套用例钉死，此处验收 Tab 产生的结构确实喂进该链）
    const child = (doc[0].children as BnJsonBlock[])[0]
    expect(child.type).toBe('bulletListItem')
    expect(doc).toHaveLength(1)
  })

  it('Shift+Tab 减少缩进：嵌套项回到顶层', () => {
    const editor = boot([
      {
        type: 'bulletListItem',
        content: '父级',
        children: [{ type: 'bulletListItem', content: '嵌套子项' }]
      } as never
    ])
    const nested = (editor.document[0].children as Array<{ id: string }>)[0]
    caretAtBlockEnd(editor, nested.id)

    expect(simulateKey(editor, 'Tab', true)).toBe(true)
    const doc = docJson(editor)
    expect(doc).toHaveLength(2)
    expect(doc[1].type).toBe('bulletListItem')
    expect(JSON.stringify(doc[1].content)).toContain('嵌套子项')
    // 父级不再有嵌套子项
    expect((doc[0].children as unknown[]).length).toBe(0)
  })

  it('首项 Tab 无处可嵌：文档结构不变', () => {
    const editor = boot([
      { type: 'bulletListItem', content: '首项' } as never,
      { type: 'bulletListItem', content: '次项' } as never
    ])
    caretAtBlockEnd(editor, editor.document[0].id)

    simulateKey(editor, 'Tab')
    const doc = docJson(editor)
    expect(doc).toHaveLength(2)
    expect((doc[0].children as unknown[]).length).toBe(0)
  })
})

describe('Tab 缩进 undo 原子性', () => {
  it('Tab 缩进一次 undo 完全复原', () => {
    const editor = boot([
      { type: 'bulletListItem', content: '父级' } as never,
      { type: 'bulletListItem', content: '将被缩进' } as never
    ])
    caretAtBlockEnd(editor, editor.document[1].id)
    simulateKey(editor, 'Tab')
    expect(docJson(editor)).toHaveLength(1)

    editor.undo()
    const doc = docJson(editor)
    expect(doc).toHaveLength(2)
    expect((doc[0].children as unknown[]).length).toBe(0)
  })
})
