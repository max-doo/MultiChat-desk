/**
 * 自定义块 spec 的 headless schema 级测试：
 * 契约块（footnoteDef/htmlTable/hr/customImage/equationBlock/callout/pendingInsert/pendingBar）
 * 的 JSON 往返（BN json ↔ PM doc）、props 完整性、experimental_keyboard 声明存在性。
 * React 渲染组件不测 DOM（留给 CDP 实机验收）。
 */
import { describe, expect, it, vi } from 'vitest'
import { BlockNoteEditor, BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs, defaultStyleSpecs } from '@blocknote/core'
import { createCustomBlockSpecs, createCustomInlineContentSpecs } from './index'
import {
  deleteSelectedBlockById,
  insertParagraphAfterBlock,
  moveCursorAdjacentToBlock,
  readSingleSelectedBlockId,
  selectSingleBlockById
} from '../core/blockSelection'
import { enablePlugins } from './testHelpers'

/**
 * workbenchStore 在模块加载时绑定 window.api 监听器（渲染进程专用副作用），
 * Node harness 没有 window。schema 级测试只实例化 spec 不渲染组件，
 * 用空 hook stub 替换整个 store 模块。vi.mock 提升（hoisted）到全部 import 之前执行。
 */
vi.mock('../../../../store/workbenchStore', () => ({
  useWorkbenchStore: (selector?: (state: unknown) => unknown) =>
    selector ? selector({}) : {},
  useWorkbenchPaneStoreApi: () => ({ getState: () => ({}) })
}))

const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    ...createCustomBlockSpecs()
  },
  inlineContentSpecs: {
    ...defaultInlineContentSpecs,
    ...createCustomInlineContentSpecs()
  },
  styleSpecs: defaultStyleSpecs
})

function makeEditor(initialContent: unknown[]) {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: initialContent as never
  })
  enablePlugins(editor)
  return editor
}

/** 结构松散的块访问类型（schema 级测试只关心 type/props/content 形状，不做泛型体操） */
interface LooseBlockNode {
  id: string
  type: string
  props: Record<string, unknown>
  content?: unknown
  children: LooseBlockNode[]
}

function looseDoc(editor: { document: unknown }): LooseBlockNode[] {
  return editor.document as LooseBlockNode[]
}

/** BN 文档 JSON → initialContent 再导入，返回新编辑器的 document */
function roundTrip(editor: { document: unknown }) {
  const json = JSON.parse(JSON.stringify(editor.document))
  return BlockNoteEditor.create({ schema, initialContent: json as never })
}

/** 取 PM 层 blockContainer 数组 */
function pmContainers(editor: { prosemirrorState: { doc: { toJSON(): unknown } } }) {
  const pmJson = editor.prosemirrorState.doc.toJSON() as {
    content: Array<{ content: Array<{ type: string; content?: Array<{ type: string; attrs?: Record<string, unknown> }> }> }>
  }
  return pmJson.content[0].content
}

describe('custom block specs —— schema 装配与共存', () => {
  it('7 个自定义块与默认块共存于同一文档', () => {
    const editor = makeEditor([
      { type: 'paragraph', content: 'text' },
      { type: 'footnoteDef', props: { footnoteId: 'a' }, content: 'footnote content' },
      { type: 'htmlTable', props: { html: '<table><tr><td>x</td></tr></table>' } },
      { type: 'hr', props: { marker: '---' } },
      { type: 'customImage', props: { alt: 'a', src: 'img.png' } },
      { type: 'equationBlock', content: 'E=mc^2' },
      { type: 'pendingInsert', children: [{ type: 'paragraph', content: 'staged' }, { type: 'pendingBar' }] }
    ])
    expect(editor.document.map((b) => b.type)).toEqual([
      'paragraph', 'footnoteDef', 'htmlTable', 'hr', 'customImage', 'equationBlock', 'pendingInsert'
    ])
  })

  it('BN json 往返：props 完整保留', () => {
    const editor = makeEditor([
      { type: 'footnoteDef', props: { footnoteId: 'n1' }, content: 'original' },
      { type: 'htmlTable', props: { html: '<table><tr><td rowspan="2">x</td></tr></table>' } },
      { type: 'hr', props: { marker: '___' } },
      { type: 'customImage', props: { alt: 'alt', src: 's.png', title: 't', attrs: '{#fig width=50%}', angleSrc: true } },
      { type: 'equationBlock', content: 'x^2 + y^2' }
    ])
    const editor2 = roundTrip(editor)
    const [def, table, hr, img, eq] = looseDoc(editor2)
    expect(def.props.footnoteId).toBe('n1')
    expect(table.props.html).toBe('<table><tr><td rowspan="2">x</td></tr></table>')
    expect(hr.props.marker).toBe('___')
    expect(img.props.alt).toBe('alt')
    expect(img.props.src).toBe('s.png')
    expect(img.props.title).toBe('t')
    expect(img.props.attrs).toBe('{#fig width=50%}')
    expect(img.props.angleSrc).toBe(true)
    expect((eq.content as Array<{ text?: string }>)[0].text).toBe('x^2 + y^2')
  })
})

describe('footnoteDef 块', () => {
  it('content inline：可编辑行内内容含样式文本，updateBlock 不动 props', () => {
    const editor = makeEditor([
      {
        type: 'footnoteDef',
        props: { footnoteId: 'n1' },
        content: [
          { type: 'text', text: 'def with ', styles: {} },
          { type: 'text', text: 'bold', styles: { bold: true } }
        ]
      }
    ])
    expect(Array.isArray(looseDoc(editor)[0].content)).toBe(true)
    editor.updateBlock(editor.document[0], { content: 'updated def' } as never)
    expect((looseDoc(editor)[0].content as Array<{ text?: string }>)[0].text).toBe('updated def')
    expect(looseDoc(editor)[0].props.footnoteId).toBe('n1')
  })

  it('PM attrs 层 footnoteId 逐字往返', () => {
    const editor = makeEditor([{ type: 'footnoteDef', props: { footnoteId: 'abc-1' }, content: 'x' }])
    const containers = pmContainers(editor)
    expect(containers[0].content?.[0].type).toBe('footnoteDef')
    expect(containers[0].content?.[0].attrs?.footnoteId).toBe('abc-1')
  })
})

describe('hr 块', () => {
  it('三种 marker 形态各自保真（PM attrs 逐字往返）', () => {
    const editor = makeEditor([
      { type: 'hr', props: { marker: '---' } },
      { type: 'hr', props: { marker: '***' } },
      { type: 'hr', props: { marker: '___' } }
    ])
    const containers = pmContainers(editor)
    const markers = containers.map((c) => c.content?.[0].attrs?.marker)
    expect(markers).toEqual(['---', '***', '___'])
    const editor2 = roundTrip(editor)
    expect(looseDoc(editor2).map((b) => b.props.marker)).toEqual(['---', '***', '___'])
  })
})

describe('customImage 块', () => {
  it('undefined-default props 未提供时的序列化形态', () => {
    const editor = makeEditor([
      { type: 'customImage', props: { alt: 'a', src: 's.png' } }
    ])
    const img = looseDoc(editor)[0]
    // 记录实证形态供适配层参考：undefined-default props 在 BN json 中的呈现
    console.log('customImage partial props json:', JSON.stringify(img.props))
    const editor2 = roundTrip(editor)
    expect(looseDoc(editor2)[0].props.src).toBe('s.png')
    expect(looseDoc(editor2)[0].props.alt).toBe('a')
  })

  it('完整 props（含 title/attrs/angleSrc）往返', () => {
    const editor = makeEditor([
      { type: 'customImage', props: { alt: 'a', src: '<my img.png>', title: 't', attrs: '{w=50}', angleSrc: true } }
    ])
    const editor2 = roundTrip(editor)
    expect(looseDoc(editor2)[0].props.title).toBe('t')
    expect(looseDoc(editor2)[0].props.attrs).toBe('{w=50}')
    expect(looseDoc(editor2)[0].props.angleSrc).toBe(true)
  })
})

describe('callout 块（GFM alert/飞书高亮块）', () => {
  it('content inline + alertType props 逐字往返', () => {
    const editor = makeEditor([
      { type: 'callout', props: { alertType: 'warning' }, content: 'watch out' }
    ])
    const block = looseDoc(editor)[0]
    expect(block.type).toBe('callout')
    expect(block.props.alertType).toBe('warning')
    expect(Array.isArray(block.content)).toBe(true)
    const containers = pmContainers(editor)
    expect(containers[0].content?.[0].type).toBe('callout')
    expect(containers[0].content?.[0].attrs?.alertType).toBe('warning')
    const editor2 = roundTrip(editor)
    expect(looseDoc(editor2)[0].props.alertType).toBe('warning')
    expect((looseDoc(editor2)[0].content as Array<{ text?: string }>)[0].text).toBe('watch out')
  })

  it('五种类型均为合法 values（BN json 直建）', () => {
    const editor = makeEditor(
      (['note', 'tip', 'important', 'warning', 'caution'] as const).map((alertType) => ({
        type: 'callout',
        props: { alertType },
        content: 'x'
      }))
    )
    expect(looseDoc(editor).map((b) => b.props.alertType)).toEqual(['note', 'tip', 'important', 'warning', 'caution'])
  })

  it('键盘语义：enter 为块内换行（飞书多行合并），空块 Enter 复位为段落', () => {
    const editor = makeEditor([{ type: 'paragraph', content: 'x' }])
    const specs = editor.schema.blockSpecs as Record<string, {
      implementation: { keyboard: (block: unknown) => Record<string, unknown> }
    }>
    const callout = specs.callout.implementation.keyboard({ type: 'callout', props: {} })
    expect(callout.enter).toBe('line-break')
    expect(callout.emptyEnterResets).toBe(true)
    expect(callout.splitKeepsType).toBe(false)
    expect((callout.resetsTo as { type?: string }).type).toBe('paragraph')
  })

  it('Enter 行为实证：非空高亮块 Enter 块内换行不分裂，空块 Enter 复位为段落', () => {
    /** 全真 keymap 模拟：遍历 state.plugins 的 handleKeyDown 做 first-truthy 短路（与 PM 分发同构） */
    const simulateEnter = (editor: ReturnType<typeof makeEditor>): boolean => {
      const view = (editor as unknown as { _tiptapEditor: { view: unknown } })._tiptapEditor.view as {
        state: { plugins: Array<{ props?: { handleKeyDown?: (v: unknown, e: unknown) => boolean } }> }
      }
      const event = { key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }
      for (const plugin of view.state.plugins) {
        const handler = plugin.props?.handleKeyDown
        if (handler && handler(view, event)) return true
      }
      return false
    }

    // 非空块：Enter 插入换行（hardBreak 或折叠 \n），块数不变、类型不变
    const editor = makeEditor([{ type: 'callout', props: { alertType: 'note' }, content: '第一行' }])
    editor.setTextCursorPosition(editor.document[0].id as string, 'end')
    const before = editor.document.length
    const handled = simulateEnter(editor)
    expect(handled).toBe(true)
    expect(editor.document.length).toBe(before)
    expect(editor.document[0].type).toBe('callout')
    // 换行落进内容（BN json 中 hardBreak 节点或 text 内 \n 二态皆可）
    const json = JSON.stringify(editor.document[0].content)
    expect(json.includes('hardBreak') || json.includes('\\n')).toBe(true)

    // 空块：Enter 复位为段落（emptyEnterResets 先于 line-break 判定）
    const editor2 = makeEditor([{ type: 'callout', props: { alertType: 'note' } }])
    editor2.setTextCursorPosition(editor2.document[0].id as string, 'start')
    const handled2 = simulateEnter(editor2)
    expect(handled2).toBe(true)
    expect(editor2.document[0].type).toBe('paragraph')
  })

  it('updateBlock 修改 alertType 不动内容（类型切换弹层的执行原语）', () => {
    const editor = makeEditor([{ type: 'callout', props: { alertType: 'note' }, content: 'keep me' }])
    editor.updateBlock(editor.document[0], { props: { alertType: 'caution' } } as never)
    expect(looseDoc(editor)[0].props.alertType).toBe('caution')
    expect((looseDoc(editor)[0].content as Array<{ text?: string }>)[0].text).toBe('keep me')
  })
})

describe('equationBlock 块', () => {
  it('content plain：latex 为块内纯文本，多行 \n 直接内嵌 text', () => {
    const editor = makeEditor([{ type: 'equationBlock', content: '\\frac{a}{b}\n\\sum_i x_i' }])
    const content = looseDoc(editor)[0].content as Array<{ type: string; text?: string }>
    expect(content[0].type).toBe('text')
    expect(content[0].text).toBe('\\frac{a}{b}\n\\sum_i x_i')
  })

  it('latex 反斜杠与特殊字符往返逐字节', () => {
    const latex = '\\begin{matrix} a & b \\\\ c & d \\end{matrix}'
    const editor = makeEditor([{ type: 'equationBlock', content: latex }])
    const editor2 = roundTrip(editor)
    expect((looseDoc(editor2)[0].content as Array<{ text?: string }>)[0].text).toBe(latex)
  })

  it('equationBlock 不声明 meta.hasPreview（禁用 BN 单击弹层与 Enter 劫持）', () => {
    const editor = makeEditor([{ type: 'equationBlock', content: 'x' }])
    const spec = (editor.schema.blockSpecs as Record<string, {
      implementation: { meta?: { hasPreview?: boolean } }
    }>).equationBlock
    expect(spec.implementation.meta?.hasPreview).toBeFalsy()
  })

  it('选区、换行、邻块移动与删块撤销闭环', () => {
    const editor = makeEditor([
      { type: 'paragraph', content: 'before' },
      { type: 'equationBlock', content: 'E = mc^2' },
      { type: 'paragraph', content: 'after' }
    ])
    const eqBlock = looseDoc(editor)[1]
    expect(selectSingleBlockById(editor, eqBlock.id)).toBe(true)
    expect(readSingleSelectedBlockId(editor)).toBe(eqBlock.id)

    expect(moveCursorAdjacentToBlock(editor, eqBlock.id, 'prev')).toBe(true)
    expect(editor.getTextCursorPosition().block.id).toBe(looseDoc(editor)[0].id)

    expect(selectSingleBlockById(editor, eqBlock.id)).toBe(true)
    expect(moveCursorAdjacentToBlock(editor, eqBlock.id, 'next')).toBe(true)
    expect(editor.getTextCursorPosition().block.id).toBe(looseDoc(editor)[2].id)

    expect(selectSingleBlockById(editor, eqBlock.id)).toBe(true)
    expect(insertParagraphAfterBlock(editor, eqBlock.id)).toBe(true)
    const afterInsert = looseDoc(editor)
    expect(afterInsert.map((b) => b.type)).toEqual(['paragraph', 'equationBlock', 'paragraph', 'paragraph'])
    expect(editor.getTextCursorPosition().block.id).toBe(afterInsert[2].id)

    expect(deleteSelectedBlockById(editor, eqBlock.id)).toBe(true)
    expect(looseDoc(editor).some((b) => b.id === eqBlock.id)).toBe(false)
    expect(editor.undo()).toBe(true)
    expect(looseDoc(editor).some((b) => b.id === eqBlock.id && b.type === 'equationBlock')).toBe(true)

    const soleEditor = makeEditor([{ type: 'equationBlock', content: 'x^2' }])
    const soleEq = looseDoc(soleEditor)[0]
    expect(deleteSelectedBlockById(soleEditor, soleEq.id)).toBe(true)
    expect(looseDoc(soleEditor).map((b) => b.type)).toEqual(['paragraph'])
  })
})

describe('pendingInsert / pendingBar 块', () => {
  it('pendingInsert 容器承载 children（含 pendingBar）', () => {
    const editor = makeEditor([
      { type: 'pendingInsert', children: [{ type: 'paragraph', content: 'staged content' }, { type: 'pendingBar' }] }
    ])
    const container = looseDoc(editor)[0]
    expect(container.type).toBe('pendingInsert')
    expect(container.children.map((c) => c.type)).toEqual(['paragraph', 'pendingBar'])
  })

  it('容器与 children 往返后结构完整', () => {
    const editor = makeEditor([
      { type: 'pendingInsert', children: [{ type: 'heading', props: { level: 2 }, content: 'staged heading' }, { type: 'pendingBar' }] }
    ])
    const editor2 = roundTrip(editor)
    expect(looseDoc(editor2)[0].type).toBe('pendingInsert')
    expect(looseDoc(editor2)[0].children.length).toBe(2)
    expect(editor2.document[0].children[1].type).toBe('pendingBar')
  })
})

describe('experimental_keyboard 声明实证', () => {
  it('schema 装配后 7 个块的 implementation 均含 resolved keyboard 函数（显式声明已生效）', () => {
    // experimental_keyboard 在 addNodeAndExtensionsToSpec（schema 装配期）解析为 keyboard 函数，
    // 原始 spec 对象上保留 raw 声明——两级形态实证见下方对照
    const specs = createCustomBlockSpecs()
    const editor = makeEditor([{ type: 'paragraph', content: 'x' }])
    for (const name of Object.keys(specs)) {
      const schemaSpec = (editor.schema.blockSpecs as Record<string, { implementation: Record<string, unknown> }>)[name]
      expect(schemaSpec, `schema 应包含 ${name}`).toBeTruthy()
      expect(typeof schemaSpec.implementation.keyboard).toBe('function')
    }
  })

  it('显式声明语义在 resolved keyboard 上生效（footnoteDef / equationBlock / pendingInsert）', () => {
    const editor = makeEditor([{ type: 'paragraph', content: 'x' }])
    const specs = editor.schema.blockSpecs as Record<string, {
      implementation: { keyboard: (block: unknown) => Record<string, unknown> }
    }>
    const footnoteDef = specs.footnoteDef.implementation.keyboard({ type: 'footnoteDef', props: {} })
    expect(footnoteDef.enter).toBe('split')
    expect(footnoteDef.splitKeepsType).toBe(false)
    expect(footnoteDef.resetsTo).toMatchObject({ type: 'paragraph' })
    expect(footnoteDef.emptyEnterResets).toBe(false)

    const equation = specs.equationBlock.implementation.keyboard({ type: 'equationBlock', props: {} })
    expect(equation.enter).toBe('split')
    expect(equation.splitKeepsType).toBe(false)
    expect(equation.shiftEnter).toBe('line-break')

    const pending = specs.pendingInsert.implementation.keyboard({ type: 'pendingInsert', props: {} })
    expect(pending.emptyChildEnter).toBe('stay')
    expect(pending.childrenCanOutdent).toBe(false)
  })

  it('原始 spec 对象保留 raw experimental_keyboard 声明（两级形态对照）', () => {
    const specs = createCustomBlockSpecs()
    for (const [name, spec] of Object.entries(specs)) {
      const impl = spec.implementation as unknown as Record<string, unknown>
      expect(impl.experimental_keyboard, `${name} 应保留 raw 声明`).toBeDefined()
    }
  })
})
