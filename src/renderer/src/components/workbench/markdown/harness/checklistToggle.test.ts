/**
 * checklist 勾选框点击切换验收 —— P0 底线功能（docs/workbench/markdown-editing-inventory §1.1）。
 *
 * 两层覆盖：
 * 1. 交互契约层（renderCheckListItemVanilla 直调，最小 DOM 替身驱动）：
 *    input 结构 / contenteditable=false 隔离 / change → editor.updateBlock 传参形态 /
 *    非编辑态禁用与守卫。node 环境无真 DOM，替身只实现渲染函数实际用到的 DOM 面。
 * 2. 链条层（headless 编辑器 + enablePlugins 真实 undo 栈 + harness 同步链）：
 *    updateBlock 翻转 checked（= 复选框点击的事务等价物）→ onChange diff → flush 落盘
 *    `- [x]`/`- [ ]`；undo 逐字节恢复原文；嵌套导出 4 空格、`[X]` 归一小写、
 *    `- []` 误识别为既有边界三项验收口径钉死。
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import {
  createMarkdownBnSchema,
  renderCheckListItemVanilla,
  type BnJsonBlock
} from '../core/irBlockNote'
import { createHarnessSession, enablePlugins } from './harnessDriver'

const schema = createMarkdownBnSchema()

function boot(rawMarkdown: string) {
  return createHarnessSession(rawMarkdown, {
    schema,
    createEditor: (options) => {
      const editor = BlockNoteEditor.create({
        schema: options.schema,
        initialContent: options.initialContent as never
      }) as unknown as BlockNoteEditor
      enablePlugins(editor)
      return editor
    }
  })
}

// —————————————————————————————— 最小 DOM 替身（无 jsdom：仅实现渲染函数用到的 DOM 面） ——————————————————————————————

interface FakeElement {
  tagName: string
  type: string
  checked: boolean
  disabled: boolean
  contentEditable: string
  childNodes: FakeElement[]
  listeners: Record<string, (() => void)[]>
  appendChild: (child: FakeElement) => FakeElement
  addEventListener: (type: string, listener: () => void) => void
  dispatchEvent: (type: string) => void
}

function makeFakeElement(tagName: string): FakeElement {
  const element: FakeElement = {
    tagName,
    type: '',
    checked: false,
    disabled: false,
    contentEditable: '',
    childNodes: [],
    listeners: {},
    appendChild(child) {
      element.childNodes.push(child)
      return child
    },
    addEventListener(type, listener) {
      const bucket = element.listeners[type] ?? []
      bucket.push(listener)
      element.listeners[type] = bucket
    },
    dispatchEvent(type) {
      for (const listener of element.listeners[type] ?? []) {
        listener()
      }
    }
  }
  return element
}

interface FakeFragment {
  childNodes: FakeElement[]
  appendChild: (child: FakeElement) => FakeElement
}

function makeFakeDocumentFragment(): FakeFragment {
  const fragment: FakeFragment = {
    childNodes: [],
    appendChild(child) {
      fragment.childNodes.push(child)
      return child
    }
  }
  return fragment
}

function stubDocument(): void {
  const fakeDocument = {
    createDocumentFragment: () => makeFakeDocumentFragment(),
    createElement: (tag: string) => makeFakeElement(tag)
  }
  vi.stubGlobal('document', fakeDocument)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('renderCheckListItemVanilla 交互契约（对齐 BN 0.57 默认实现）', () => {
  function render(block: { props?: { checked?: boolean } }, isEditable: boolean) {
    const updateBlock = vi.fn()
    const editor = { isEditable, updateBlock }
    stubDocument()
    const result = renderCheckListItemVanilla(block, editor)
    return { result, updateBlock }
  }

  function extractParts(dom: unknown): { wrapper: FakeElement; input: FakeElement; contentP: FakeElement } {
    const fragment = dom as FakeFragment
    expect(fragment.childNodes).toHaveLength(2)
    const wrapper = fragment.childNodes[0]
    const contentP = fragment.childNodes[1]
    expect(wrapper.childNodes).toHaveLength(1)
    return { wrapper, input: wrapper.childNodes[0], contentP }
  }

  it('结构：div[contenteditable=false] > input[type=checkbox] + p contentDOM', () => {
    const { result } = render({ props: { checked: false } }, true)
    const { wrapper, input, contentP } = extractParts(result.dom)
    expect(wrapper.tagName).toBe('div')
    // 勾选框容器不进文本流（对齐 BN 默认 contenteditable=false 隔离）
    expect(wrapper.contentEditable).toBe('false')
    expect(input.tagName).toBe('input')
    expect(input.type).toBe('checkbox')
    expect(contentP.tagName).toBe('p')
    expect(result.contentDOM).toBeDefined()
  })

  it('checked prop 投影到 input 初始态（true/false 双向）', () => {
    const checkedRender = render({ props: { checked: true } }, true)
    expect(extractParts(checkedRender.result.dom).input.checked).toBe(true)
    const uncheckedRender = render({ props: { checked: false } }, true)
    expect(extractParts(uncheckedRender.result.dom).input.checked).toBe(false)
  })

  it('change 事件 → updateBlock(block, { props: { checked: checkbox.checked } })', () => {
    const { result, updateBlock } = render({ props: { checked: false } }, true)
    const { input } = extractParts(result.dom)
    // 用户点击勾选：input.checked 先翻转为 true，再触发 change
    input.checked = true
    input.dispatchEvent('change')
    expect(updateBlock).toHaveBeenCalledTimes(1)
    const [target, update] = updateBlock.mock.calls[0] as [unknown, { props: { checked: boolean } }]
    expect(target).toEqual({ props: { checked: false } })
    expect(update).toEqual({ props: { checked: true } })
  })

  it('取消勾选路径：checked=true 块 change 落 false', () => {
    const { result, updateBlock } = render({ props: { checked: true } }, true)
    const { input } = extractParts(result.dom)
    input.checked = false
    input.dispatchEvent('change')
    const [, update] = updateBlock.mock.calls[0] as [unknown, { props: { checked: boolean } }]
    expect(update).toEqual({ props: { checked: false } })
  })

  it('非编辑态：input disabled 且 change 守卫跳过 updateBlock', () => {
    const { result, updateBlock } = render({ props: { checked: false } }, false)
    const { input } = extractParts(result.dom)
    expect(input.disabled).toBe(true)
    input.checked = true
    input.dispatchEvent('change')
    expect(updateBlock).not.toHaveBeenCalled()
  })

  it('无 DOM 环境（SSR/headless 非挂载路径）返回空 stub 不抛错', () => {
    // 不 stub document：node 环境天然无 document
    const result = renderCheckListItemVanilla({ props: {} }, { isEditable: true, updateBlock: vi.fn() })
    expect(result.dom).toBeDefined()
    expect(result.contentDOM).toBeUndefined()
  })
})

describe('勾选切换事务链（updateBlock = 复选框点击的事务等价物）', () => {
  it('未勾选 → 点击勾选：checked 翻转进文档 JSON，flush 落盘 - [x]', () => {
    const session = boot('- [ ] 任务项\n')
    const block = session.editor.document[0]
    expect(block.type).toBe('checkListItem')
    expect((block.props as Record<string, unknown>).checked).toBe(false)

    session.editor.updateBlock(block as never, { props: { checked: true } } as never)
    session.handleChange()

    const after = JSON.parse(JSON.stringify(session.editor.document[0])) as BnJsonBlock
    expect((after.props as Record<string, unknown>).checked).toBe(true)
    expect(session.flush()).toBe('- [x] 任务项\n')
  })

  it('已勾选 → 点击取消：flush 落盘 - [ ]', () => {
    const session = boot('- [x] 已完成\n')
    const block = session.editor.document[0]

    session.editor.updateBlock(block as never, { props: { checked: false } } as never)
    session.handleChange()

    expect(session.flush()).toBe('- [ ] 已完成\n')
  })

  it('勾选切换进 undo 历史：undo 逐字节恢复原文且 dirty 清空', () => {
    const raw = '- [ ] 任务项\n\n正文段落\n'
    const session = boot(raw)
    const block = session.editor.document[0]

    session.editor.updateBlock(block as never, { props: { checked: true } } as never)
    session.handleChange()
    expect(session.fidelity.dirty.size).toBeGreaterThan(0)

    const undone = session.editor.undo()
    expect(undone).toBe(true)
    session.handleChange()

    expect(session.flush()).toBe(raw)
    expect(session.fidelity.dirty.size).toBe(0)
  })

  it('redo 重放勾选：undo 后 redo 恢复 - [x]', () => {
    const raw = '- [ ] 任务项\n'
    const session = boot(raw)
    const block = session.editor.document[0]

    session.editor.updateBlock(block as never, { props: { checked: true } } as never)
    session.handleChange()
    session.editor.undo()
    session.handleChange()
    expect(session.flush()).toBe(raw)

    session.editor.redo()
    session.handleChange()
    expect(session.flush()).toBe('- [x] 任务项\n')
  })

  it('勾选切换只 dirty 该块：文档其余部分透传字节不动', () => {
    const raw = '首段不动\n\n- [ ] 任务甲\n- [x] 任务乙\n\n尾段不动\n'
    const session = boot(raw)
    const block = session.editor.document[1]
    expect(block.type).toBe('checkListItem')

    session.editor.updateBlock(block as never, { props: { checked: true } } as never)
    session.handleChange()

    const output = session.flush()
    expect(output).toBe('首段不动\n\n- [x] 任务甲\n- [x] 任务乙\n\n尾段不动\n')
  })
})

describe('验收口径钉死（inventory §1.1 既有边界，不因本修复漂移）', () => {
  it('嵌套 checklist 勾选切换后导出 4 空格缩进', () => {
    const session = boot('- [ ] 父项\n    - [ ] 子项\n')
    const parent = session.editor.document[0]
    const nested = (parent.children as unknown[])[0]
    expect(nested).toBeDefined()

    session.editor.updateBlock(nested as never, { props: { checked: true } } as never)
    session.handleChange()

    expect(session.flush()).toBe('- [ ] 父项\n    - [x] 子项\n')
  })

  it('[X] 大写导入归一：序列化输出小写 x（点击切换后同样归一）', () => {
    const session = boot('- [X] 大写导入项\n')
    // 未编辑时字节透传保真（无编辑零变化铁律）：原文 [X] 原样返回
    expect(session.flush()).toBe('- [X] 大写导入项\n')

    // 归一化在编辑序列化时发生：切换后重写该块，勾选态一律输出小写形态
    const block = session.editor.document[0]
    session.editor.updateBlock(block as never, { props: { checked: false } } as never)
    session.handleChange()
    expect(session.flush()).toBe('- [ ] 大写导入项\n')

    // 净零编辑恢复语义：切回勾选态后导出等于首次变脏前的 baseline（- [x] 形态），
    // fidelity 引擎判定为 undo 等价——恢复原文透传并清 dirty，原始 [X] 字节回归
    const after = session.editor.document[0]
    session.editor.updateBlock(after as never, { props: { checked: true } } as never)
    session.handleChange()
    expect(session.flush()).toBe('- [X] 大写导入项\n')
    expect(session.fidelity.dirty.size).toBe(0)
  })

  it('- [] 误识别为既有边界：导入即待办未勾选，点击勾选后正常落 - [x]', () => {
    const session = boot('- [] 误识别项\n')
    const block = session.editor.document[0]
    expect(block.type).toBe('checkListItem')
    expect((block.props as Record<string, unknown>).checked).toBe(false)

    session.editor.updateBlock(block as never, { props: { checked: true } } as never)
    session.handleChange()
    expect(session.flush()).toBe('- [x] 误识别项\n')
  })
})
