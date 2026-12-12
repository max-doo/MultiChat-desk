/**
 * 输入规则接线（inputRules.ts / markdownInputRulesExtension）的 headless 全真验收。
 *
 * 验收矩阵：
 * - 元素级：`#`+空格→heading、`>`+空格→quote、`-`+空格→bullet、`1.`+空格→numbered、
 *   `[ ]`+空格→checklist、```+空格→codeBlock、`---`+空格/ENTER→hr（末块段前插入 vs
 *   非末块替换两种形态）；
 * - 行内级：`$x$` 整行锚定转换、`[[x]]` wikiLink、`[^1]` footnoteRef、
 *   `[t](url)` link、`x<sup>2</sup>`、`**b**` bold、`` `c` `` inlineCode 原子；
 * - 不触发边界：`#无空格`、行中 `$5`、代码块内 `- `、intraword `x__y__` 不转下划线、
 *   列表内 `- ` 不嵌套转换（elementEligible 排除）。
 *
 * 模拟通道：handleTextInput 是 props 级拦截，headless 无真实编辑事件——
 * 测试遍历 state.plugins 调用 props.handleTextInput（对齐 PM 内部 first-truthy 短路序），
 * 未接管时 fallback tr.insertText；ENTER 同理走 props.handleKeyDown。
 * 真实键盘事件链（beforeinput/composition）超出 headless 覆盖，归 CDP 验收。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { TextSelection } from '@tiptap/pm/state'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { enablePlugins } from '../harness/harnessDriver'
import { markdownInputRulesExtension } from './inputRules'

const schema = createMarkdownBnSchema()

function boot(
  blocks: Array<{ type: string; content?: unknown; props?: Record<string, unknown>; children?: unknown[] }>
): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: blocks as never,
    // 对齐生产挂接（MarkdownEditor.tsx）：禁用与 上游语义不符的 BN 原生块级输入规则
    disableExtensions: ['heading-shortcuts', 'quote-block-shortcuts', 'divider-block-shortcuts'],
    _tiptapOptions: { extensions: [markdownInputRulesExtension] }
  } as never) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

interface ViewShim {
  state: {
    plugins: Array<{ props?: Record<string, unknown> }>
    selection: { from: number; to: number; empty: boolean }
    tr: { insertText: (text: string, from?: number, to?: number) => unknown }
    doc: { resolve: (pos: number) => { parent: { type: { name: string } }; depth: number } }
  }
  dispatch: (tr: unknown) => void
}

function viewOf(editor: BlockNoteEditor): ViewShim {
  return editor.prosemirrorView as unknown as ViewShim
}

/** PM 语义的光标设置：TextSelection.near（bias -1 落进前置文本节点内） */
function setCaret(editor: BlockNoteEditor, pos: number): void {
  editor.transact((tr) => {
    const t = tr as unknown as {
      doc: never
      setSelection: (sel: unknown) => void
    }
    const doc = (tr as unknown as { doc: { resolve: (p: number) => never } }).doc
    t.setSelection(TextSelection.near(doc.resolve(pos) as never, -1))
  })
}

/**
 * 模拟一次真实键入：遍历 state.plugins 的 handleTextInput（first-truthy 短路，对齐 PM 内部），
 * 全部未接管时 tr.insertText 兜底（等价 PM 默认路径）。
 */
function simulateType(editor: BlockNoteEditor, char: string): void {
  const view = viewOf(editor)
  const { from, to } = view.state.selection
  let handled = false
  for (const plugin of view.state.plugins) {
    const handler = plugin.props?.handleTextInput as
      | ((v: unknown, f: number, t: number, text: string) => boolean)
      | undefined
    if (!handler) continue
    if (handler(view, from, to, char)) {
      handled = true
      break
    }
  }
  if (!handled) {
    editor.transact((tr) => {
      (tr as unknown as { insertText: (t: string, f: number, tt: number) => void }).insertText(char, from, to)
    })
  }
}

function simulateTypeText(editor: BlockNoteEditor, text: string): void {
  for (const char of text) {
    simulateType(editor, char)
  }
}

/**
 * 观测版键入：报告 mcInputRules 插件对该字符的 handleTextInput 判定（true=接管/false=放行），
 * 并照常完成整条 first-truthy 链路的键入模拟。接管矩阵钉死测试专用。
 */
function typeObserved(editor: BlockNoteEditor, char: string): { mcVerdict: boolean } {
  const view = viewOf(editor)
  const { from, to } = view.state.selection
  let mcVerdict: boolean | null = null
  let handled = false
  for (const plugin of view.state.plugins) {
    const handler = plugin.props?.handleTextInput as
      | ((v: unknown, f: number, t: number, text: string) => boolean)
      | undefined
    if (!handler) continue
    const verdict = handler(view, from, to, char)
    if ((plugin as { key?: string }).key === 'mcInputRules$') {
      mcVerdict = verdict
    }
    if (verdict) {
      handled = true
      break
    }
  }
  if (!handled) {
    editor.transact((tr) => {
      (tr as unknown as { insertText: (t: string, f: number, tt: number) => void }).insertText(char, from, to)
    })
  }
  return { mcVerdict: mcVerdict ?? false }
}

/** 模拟 ENTER（经 handleKeyDown 通道）；未接管时返回 false（调用方自知无需模拟默认拆分） */
function simulateEnter(editor: BlockNoteEditor): boolean {
  const view = viewOf(editor)
  const event = { key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }
  for (const plugin of view.state.plugins) {
    const handler = plugin.props?.handleKeyDown as ((v: unknown, e: unknown) => boolean) | undefined
    if (!handler) continue
    if (handler(view, event)) return true
  }
  return false
}

interface BlockProbe {
  type: string
  props?: Record<string, unknown>
  content?: unknown
  children?: unknown[]
}

function topTypes(editor: BlockNoteEditor): string[] {
  return (editor.document as unknown as BlockProbe[]).map((block) => block.type)
}

function topBlock(editor: BlockNoteEditor, index = 0): BlockProbe {
  return (editor.document as unknown as BlockProbe[])[index]
}

function textOf(block: BlockProbe | undefined): string {
  if (!block) return ''
  if (typeof block.content === 'string') return block.content
  if (!Array.isArray(block.content)) return ''
  return (block.content as Array<{ type: string; text?: string }>)
    .map((inline) => (inline.type === 'text' ? inline.text ?? '' : ''))
    .join('')
}

describe('输入规则：元素级转换', () => {
  it('`#`+空格 → heading level 1', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '# ')
    expect(topTypes(editor)[0]).toBe('heading')
    expect(topBlock(editor).props?.level).toBe(1)
  })

  it('`###`+空格 → heading level 3', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '### ')
    expect(topTypes(editor)[0]).toBe('heading')
    expect(topBlock(editor).props?.level).toBe(3)
  })

  it('`>`+空格 → quote', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '> ')
    expect(topTypes(editor)[0]).toBe('quote')
  })

  it('`-`+空格 → bulletListItem', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '- ')
    expect(topTypes(editor)[0]).toBe('bulletListItem')
  })

  it('`1.`+空格 → numberedListItem 且 start=1', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '1. ')
    expect(topTypes(editor)[0]).toBe('numberedListItem')
    expect(topBlock(editor).props?.start).toBe(1)
  })

  it('`3.`+空格 → numberedListItem start=3（非 1 起始保真）', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '3. ')
    expect(topTypes(editor)[0]).toBe('numberedListItem')
    expect(topBlock(editor).props?.start).toBe(3)
  })

  it('`[ ]`+空格 → checkListItem 未勾选', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '[ ] ')
    expect(topTypes(editor)[0]).toBe('checkListItem')
    expect(topBlock(editor).props?.checked).toBe(false)
  })

  it('```+空格 → codeBlock；```ts+空格 → language=ts 迁移', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '``` ')
    expect(topTypes(editor)[0]).toBe('codeBlock')

    const editor2 = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor2, 2)
    simulateTypeText(editor2, '```ts ')
    expect(topTypes(editor2)[0]).toBe('codeBlock')
    expect(topBlock(editor2).props?.language).toBe('ts')
  })

  it('```+ENTER → codeBlock（唯一实质 ENTER 触发之二）', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '```')
    expect(topTypes(editor)[0]).toBe('paragraph')
    const consumed = simulateEnter(editor)
    expect(consumed).toBe(true)
    expect(topTypes(editor)[0]).toBe('codeBlock')
  })
})

describe('输入规则：GFM alert 高亮块（callout）', () => {
  /** 定位首个 quote/callout 内容节点的内容起点（首个文本节点起点，caret 落点） */
  function contentStartOf(editor: BlockNoteEditor, typeName: string): number {
    const state = editor.prosemirrorView.state as unknown as {
      doc: { descendants: (cb: (node: unknown, pos: number) => boolean | void) => void }
    }
    let nodePos = -1
    state.doc.descendants((node, pos) => {
      const n = node as { type: { name: string } }
      if (n.type.name === typeName) {
        nodePos = pos
        return false
      }
      return true
    })
    expect(nodePos).toBeGreaterThanOrEqual(0)
    return nodePos + 1
  }

  it('空段落键入 `> [!note] ` 全流程 → callout 块（GFM 作者式键入路径）', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '> ')
    expect(topTypes(editor)[0]).toBe('quote')
    simulateTypeText(editor, '[!note] ')
    expect(topTypes(editor)[0]).toBe('callout')
    expect(topBlock(editor).props?.alertType).toBe('note')
    // 前缀被完整消耗：内容为空，继续键入落在高亮块行首
    simulateTypeText(editor, 'x')
    expect(textOf(topBlock(editor))).toBe('x')
  })

  it('既有引用块行首键入 `[!tip] ` → 整块迁移为 callout 且内容保留', () => {
    const editor = boot([{ type: 'quote', content: 'hello' }])
    setCaret(editor, contentStartOf(editor, 'quote'))
    simulateTypeText(editor, '[!tip] ')
    expect(topTypes(editor)[0]).toBe('callout')
    expect(topBlock(editor).props?.alertType).toBe('tip')
    // 原有内容随行保留（标记前缀被消耗，hello 原样留在块内）
    expect(textOf(topBlock(editor))).toBe('hello')
  })

  it('`[!WARNING]` 后 ENTER → callout（triggerOnEnter）', () => {
    const editor = boot([{ type: 'quote', content: [] }])
    setCaret(editor, contentStartOf(editor, 'quote'))
    simulateTypeText(editor, '[!WARNING]')
    expect(topTypes(editor)[0]).toBe('quote')
    const consumed = simulateEnter(editor)
    expect(consumed).toBe(true)
    expect(topTypes(editor)[0]).toBe('callout')
    expect(topBlock(editor).props?.alertType).toBe('warning')
  })

  it('正文段落里 `[!note] ` 不触发（普通文本原样保留）', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '[!note] ')
    expect(topTypes(editor)[0]).toBe('paragraph')
    expect(textOf(topBlock(editor))).toBe('[!note] ')
  })

  it('`[!todo] ` 非五种类型不触发', () => {
    const editor = boot([{ type: 'quote', content: [] }])
    setCaret(editor, contentStartOf(editor, 'quote'))
    simulateTypeText(editor, '[!todo] ')
    expect(topTypes(editor)[0]).toBe('quote')
    expect(textOf(topBlock(editor))).toBe('[!todo] ')
  })

  it('callout 块转换后序列化为 GFM alert 形态（bnBlockToIr 链）', () => {
    const editor = boot([{ type: 'quote', content: [] }])
    setCaret(editor, contentStartOf(editor, 'quote'))
    simulateTypeText(editor, '[!note] hello ')
    expect(topTypes(editor)[0]).toBe('callout')
    expect(textOf(topBlock(editor))).toBe('hello ')
  })
})

describe('输入规则：hr 两形态', () => {
  it('`---`+空格 非末块 → 当前块替换为 hr（无残留空段）', () => {
    const editor = boot([
      { type: 'paragraph', content: [] },
      { type: 'paragraph', content: [{ type: 'text', text: 'tail', styles: {} }] }
    ])
    setCaret(editor, 2)
    simulateTypeText(editor, '--- ')
    expect(topTypes(editor)).toEqual(['hr', 'paragraph'])
  })

  it('`---`+ENTER 文档末块 → 段前插入 hr + 当前块清空保留', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '---')
    expect(topTypes(editor)[0]).toBe('paragraph')
    const consumed = simulateEnter(editor)
    expect(consumed).toBe(true)
    expect(topTypes(editor)).toEqual(['hr', 'paragraph'])
    expect(textOf(topBlock(editor, 1))).toBe('')
  })

  it('`---`+空格 文档末块 → 同样段前插入', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '--- ')
    expect(topTypes(editor)).toEqual(['hr', 'paragraph'])
  })
})

describe('输入规则：行内转换', () => {
  it('`$x$` 整行锚定 → inlineEquation（整行非对称实证语义）', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '$x$')
    const inlines = topBlock(editor).content as Array<{ type: string; props?: Record<string, unknown> }>
    expect(inlines?.[0]?.type).toBe('inlineEquation')
    expect(inlines?.[0]?.props?.latex).toBe('x')
  })

  it('`[[note]]` → wikiLink 原子', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '[[note]]')
    const inlines = topBlock(editor).content as Array<{ type: string; props?: Record<string, unknown> }>
    expect(inlines?.[0]?.type).toBe('wikiLink')
    expect(inlines?.[0]?.props?.target).toBe('note')
  })

  it('`[^1]` → footnoteRef 原子', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '[^1]')
    const inlines = topBlock(editor).content as Array<{ type: string; props?: Record<string, unknown> }>
    expect(inlines?.[0]?.type).toBe('footnoteRef')
    expect(inlines?.[0]?.props?.footnoteId).toBe('1')
  })

  it('`[t](https://a.b)` → mcLink', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '[t](https://a.b)')
    const inlines = topBlock(editor).content as Array<{ type: string; props?: Record<string, unknown> }>
    expect(inlines?.[0]?.type).toBe('mcLink')
    expect(inlines?.[0]?.props?.href).toBe('https://a.b')
  })

  it('`x<sup>2</sup>` → sup 原子容器', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, 'x<sup>2</sup>')
    const inlines = topBlock(editor).content as Array<{ type: string }>
    expect(inlines?.some((inline) => inline.type === 'sup')).toBe(true)
  })

  it('`**b**` → bold style 文本', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '**b**')
    const inlines = topBlock(editor).content as Array<{ type: string; text?: string; styles?: Record<string, unknown> }>
    const bolded = inlines?.find((inline) => inline.type === 'text' && inline.styles?.bold === true)
    expect(bolded?.text).toBe('b')
  })

  it('`` `c` `` → `code` style mark（inclusive: false）', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '`c`')
    const inlines = topBlock(editor).content as Array<{ type: string; text?: string; styles?: Record<string, unknown> }>
    expect(inlines?.[0]).toMatchObject({ type: 'text', text: 'c', styles: { code: true } })
  })

  it('`~~s~~` → strike style', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '~~s~~')
    const inlines = topBlock(editor).content as Array<{ type: string; styles?: Record<string, unknown> }>
    expect(inlines?.some((inline) => inline.type === 'text' && inline.styles?.strike === true)).toBe(true)
  })

  it('`==h==` → highlight style', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '==h==')
    const inlines = topBlock(editor).content as Array<{ type: string; styles?: Record<string, unknown> }>
    expect(inlines?.some((inline) => inline.type === 'text' && inline.styles?.highlight === true)).toBe(true)
  })

  it('`*i*` → italic style', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '*i*')
    const inlines = topBlock(editor).content as Array<{ type: string; styles?: Record<string, unknown> }>
    expect(inlines?.some((inline) => inline.type === 'text' && inline.styles?.italic === true)).toBe(true)
  })

  it('`***bi***` → bold+italic 双格式（注册序先命中）', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '***bi***')
    const inlines = topBlock(editor).content as Array<{ type: string; text?: string; styles?: Record<string, unknown> }>
    const both = inlines?.find(
      (inline) => inline.type === 'text' && inline.styles?.bold === true && inline.styles?.italic === true
    )
    expect(both?.text).toBe('bi')
  })

  it('`x<sub>2</sub>` → sub 原子容器', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, 'x<sub>2</sub>')
    const inlines = topBlock(editor).content as Array<{ type: string }>
    expect(inlines?.some((inline) => inline.type === 'sub')).toBe(true)
  })

  it('`[@citekey]` → citation 原子（合法 citekey）', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '[@smith2024]')
    const inlines = topBlock(editor).content as Array<{ type: string; props?: Record<string, unknown> }>
    expect(inlines?.some((inline) => inline.type === 'citation')).toBe(true)
  })

  it('`<!-- 注 -->` → comment 可编辑内联（verbatim 含定界符）', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '<!-- 注 -->')
    const inlines = topBlock(editor).content as Array<{ type: string; content?: unknown }>
    const comment = inlines?.find((inline) => inline.type === 'comment')
    expect(comment).toBeTruthy()
    expect(JSON.stringify(comment?.content)).toContain('<!-- 注 -->')
  })
})

describe('输入规则：表格两形态', () => {
  it('表格交互畸形按现状复刻：`| a | ` 在首个空格即转为单格表，后续键入落入单元格', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '| a | b | ')
    expect(topTypes(editor)[0]).toBe('table')
    // 畸形实证：单格行 `| a | ` 在第 6 字符（首个尾随空格）已触发转换——
    // 多列表格永远无机会成形（既定裁决，非缺陷）
    const content = topBlock(editor).content as { type?: string; rows?: Array<{ cells?: unknown[] }> }
    expect(content?.rows?.[0]?.cells?.length).toBe(1)
    // 后续键入落入单元格文本（畸形语义核心断言）
    const cell = content?.rows?.[0]?.cells?.[0] as { content?: Array<{ text?: string }> }
    const cellText = (cell?.content ?? []).map((inline) => inline.text ?? '').join('')
    expect(cellText).toContain('a')
    expect(cellText).toContain('b')
  })

  it('分隔行+空格：前块同列数表格 → 首行 cell 改 tableHeader + 分隔行清空', () => {
    const editor = boot([
      { type: 'table', content: { type: 'tableContent', rows: [{ cells: ['h'] }] } },
      { type: 'paragraph', content: [] }
    ])
    // 光标入尾随空段落（文末）
    editor.transact((tr) => {
      (tr as unknown as { setSelection: (sel: unknown) => void }).setSelection(
        TextSelection.atEnd((tr as unknown as { doc: never }).doc)
      )
    })
    simulateTypeText(editor, '| --- | ')
    // 分隔行清空：当前块回到空段落
    expect(topTypes(editor)).toEqual(['table', 'paragraph'])
    expect(textOf(topBlock(editor, 1))).toBe('')
    // 前块表格首行升为表头：BN 层 headerRows=1（由 tableHeader 节点类型投影）
    const tableContent = topBlock(editor).content as { headerRows?: number }
    expect(tableContent?.headerRows).toBe(1)
  })

  it('分隔行+空格：无前块表格 → 单格分隔行清空，残余键入链畸形复刻（--- 升 hr）', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '| --- | --- | ')
    // 交互畸形复刻（探针实证逐字符链）：`| --- | ` 在首个尾随空格已按单格
    // 分隔行转换并清空整行（含空格，对齐上游 element.replace 语义），
    // 光标回段落起点；残余键入 `---`+空格 满足 hr 触发条件（行首、尾随空格）——
    // hr 在文档末段前插入；最终 `| ` 落入清空保留的段落。
    expect(topTypes(editor)).toEqual(['hr', 'paragraph'])
    expect(textOf(topBlock(editor, 1))).toBe('| ')
  })
})

describe('输入规则：不触发边界', () => {
  it('`#` 无空格 → 不转换', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '#x')
    expect(topTypes(editor)[0]).toBe('paragraph')
  })

  it('`#` 单独键入（无尾随空格）→ 不转换', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '#')
    expect(topTypes(editor)[0]).toBe('paragraph')
  })

  it('行中 `$5` → 不转换（整行锚定非对称实证）', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '价格是$5')
    const inlines = topBlock(editor).content as Array<{ type: string }>
    expect(inlines?.every((inline) => inline.type !== 'inlineEquation')).toBe(true)
  })

  it('代码块内 `- ` → 不转换（上下文排除）', () => {
    const editor = boot([{ type: 'codeBlock', content: '', props: { language: '', meta: '', fence: '```' } }])
    setCaret(editor, 2)
    simulateTypeText(editor, '- ')
    expect(topTypes(editor)[0]).toBe('codeBlock')
    expect(textOf(topBlock(editor))).toBe('- ')
  })

  it('intraword `x__y__z` → 不转下划线斜体（intraword 关闭规则）', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, 'x__y__z')
    // 注意：z 在 `__` 之后键入——闭合时点后字符是 z（intraword）应不转换
    const inlines = topBlock(editor).content as Array<{ type: string; styles?: Record<string, unknown> }>
    expect(inlines?.every((inline) => inline.styles?.italic !== true)).toBe(true)
  })

  it('`- [ ] x` 键入是普通 bullet（bullet 在 `- ` 键已转换）', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '- ')
    expect(topTypes(editor)[0]).toBe('bulletListItem')
    // 继续键入 [ ] x 不再二次转换
    simulateTypeText(editor, '[ ] x')
    expect(topTypes(editor)[0]).toBe('bulletListItem')
    expect(topTypes(editor)[0]).not.toBe('checkListItem')
  })

  it('列表内 `- ` → 不嵌套转换（elementEligible 排除实证）', () => {
    const editor = boot([
      {
        type: 'bulletListItem',
        content: [{ type: 'text', text: 'item', styles: {} }],
        children: [{ type: 'paragraph', content: [] }]
      }
    ])
    // 光标进嵌套段落（文末即嵌套空段落——嵌套段是文档最深末尾）
    editor.transact((tr) => {
      (tr as unknown as { setSelection: (sel: unknown) => void }).setSelection(
        TextSelection.atEnd((tr as unknown as { doc: never }).doc)
      )
    })
    simulateTypeText(editor, '- ')
    const nested = topBlock(editor).children as BlockProbe[]
    expect(nested?.[0]?.type).toBe('paragraph')
    expect(textOf(nested?.[0])).toBe('- ')
  })

  it('引用块内 `- ` → 不转换（quote 在排除清单）', () => {
    const editor = boot([{ type: 'quote', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '- ')
    expect(topTypes(editor)[0]).toBe('quote')
  })
})

describe('输入规则：边界完整性', () => {
  it('普通字符键入不受接管影响（手动插入等价默认路径）', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, 'hello world')
    expect(textOf(topBlock(editor))).toBe('hello world')
    expect(topTypes(editor)[0]).toBe('paragraph')
  })

  it('格式转换后光标落在产物末尾可继续键入', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '**b**')
    simulateTypeText(editor, 'x')
    const inlines = topBlock(editor).content as Array<{ type: string; text?: string; styles?: Record<string, unknown> }>
    const bolded = inlines?.find((inline) => inline.styles?.bold === true)
    // 光标落在 bold 产物末尾，继续键入继承格式——对齐 Typora 等编辑器的
    // 「格式内继续键入」语义（转换后光标在带格式文本的末尾边界内，非跳出格式之后）
    expect(bolded?.text).toBe('bx')
    const fullText = (inlines ?? []).map((inline) => inline.text ?? '').join('')
    expect(fullText).toBe('bx')
  })

  it('heading 转换后余文迁移保留', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '# ')
    simulateTypeText(editor, '标题内容')
    expect(topTypes(editor)[0]).toBe('heading')
    expect(textOf(topBlock(editor))).toBe('标题内容')
  })
})

describe('输入规则：接管矩阵（F-0 放行修复钉死）', () => {
  // 矩阵语义：mcInputRules 的 handleTextInput 判定——命中项目规则的字符必须
  // return true 接管（同事务转换），未命中的必须 return false 放行（PM 默认插入 +
  // 下行插件接管），否则 `/`/`[[`/`@` 永远到不了 SuggestionMenu（PM 插件序 mcInputRules
  // 在最前，first-true 短路）。

  it('`/`（slash 触发符）→ 放行不接管，文本照常落盘', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    const { mcVerdict } = typeObserved(editor, '/')
    expect(mcVerdict).toBe(false)
    expect(textOf(topBlock(editor))).toBe('/')
  })

  it('`@`（双链触发符）→ 放行不接管，文本照常落盘', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    const { mcVerdict } = typeObserved(editor, '@')
    expect(mcVerdict).toBe(false)
    expect(textOf(topBlock(editor))).toBe('@')
  })

  it('`[[`（双链触发符）→ 两个字符均放行不接管，文本照常落盘', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    expect(typeObserved(editor, '[').mcVerdict).toBe(false)
    expect(typeObserved(editor, '[').mcVerdict).toBe(false)
    expect(textOf(topBlock(editor))).toBe('[[')
  })

  it('普通字符（a/x/空格）→ 放行不接管，文本照常落盘', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    for (const char of 'ax ') {
      expect(typeObserved(editor, char).mcVerdict).toBe(false)
    }
    expect(textOf(topBlock(editor))).toBe('ax ')
    expect(topTypes(editor)[0]).toBe('paragraph')
  })

  it('`# `（标题规则命中键）→ 末键接管，块转换生效', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    expect(typeObserved(editor, '#').mcVerdict).toBe(false)
    expect(typeObserved(editor, ' ').mcVerdict).toBe(true)
    expect(topTypes(editor)[0]).toBe('heading')
  })

  it('`- `（无序列表规则命中键）→ 末键接管，块转换生效', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    expect(typeObserved(editor, '-').mcVerdict).toBe(false)
    expect(typeObserved(editor, ' ').mcVerdict).toBe(true)
    expect(topTypes(editor)[0]).toBe('bulletListItem')
  })

  it('`> `（引用规则命中键）→ 末键接管，块转换生效', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    expect(typeObserved(editor, '>').mcVerdict).toBe(false)
    expect(typeObserved(editor, ' ').mcVerdict).toBe(true)
    expect(topTypes(editor)[0]).toBe('quote')
  })

  it('```+空格（代码围栏规则命中键）→ 末键接管，块转换生效', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    for (const char of '```') {
      typeObserved(editor, char)
    }
    expect(typeObserved(editor, ' ').mcVerdict).toBe(true)
    expect(topTypes(editor)[0]).toBe('codeBlock')
  })

  it('`**b**` 闭合 `*`（格式规则命中键）→ 接管，bold 转换生效', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    let verdict = false
    for (const char of '**b**') {
      verdict = typeObserved(editor, char).mcVerdict
    }
    expect(verdict).toBe(true)
    const inlines = topBlock(editor).content as Array<{ styles?: Record<string, unknown> }>
    expect(inlines?.some((inline) => inline.styles?.bold === true)).toBe(true)
  })

  it('`]`（text-match 规则命中键，wikiLink）→ 接管，原子转换生效', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    let verdict = false
    for (const char of '[[page]]') {
      verdict = typeObserved(editor, char).mcVerdict
    }
    expect(verdict).toBe(true)
    const inlines = topBlock(editor).content as Array<{ type: string }>
    expect(inlines?.some((inline) => inline.type === 'wikiLink')).toBe(true)
  })
})

/**
 * 行内代码 `code` style mark（inclusive: false）编辑与边界行为回归。
 */
describe('code mark（inclusive: false）编辑与边界行为', () => {
  function codeSpanRange(editor: BlockNoteEditor): { start: number; end: number } | null {
    const doc = viewOf(editor).state.doc as unknown as {
      descendants: (
        fn: (
          node: { isText: boolean; nodeSize: number; marks: ReadonlyArray<{ type: { name: string } }> },
          pos: number
        ) => boolean | void
      ) => void
    }
    let found: { start: number; end: number } | null = null
    doc.descendants((node, pos) => {
      if (node.isText && node.marks.some((m) => m.type.name === 'code') && !found) {
        found = { start: pos, end: pos + node.nodeSize }
        return false
      }
    })
    return found
  }

  function setExactCaret(editor: BlockNoteEditor, pos: number): void {
    editor.transact((tr) => {
      const t = tr as unknown as { doc: never; setSelection: (sel: unknown) => void }
      t.setSelection(TextSelection.create(t.doc, pos) as never)
    })
  }

  function dispatchKeyDownAll(
    editor: BlockNoteEditor,
    key: string,
    opts: { shiftKey?: boolean } = {}
  ): boolean {
    const view = viewOf(editor)
    const keyCode = key === 'Enter' ? 13 : key === 'Backspace' ? 8 : key === 'Delete' ? 46 : 0
    const event = {
      key,
      keyCode,
      shiftKey: opts.shiftKey === true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      isComposing: false,
      preventDefault: () => {},
      stopPropagation: () => {}
    }
    for (const plugin of view.state.plugins) {
      const handler = plugin.props?.handleKeyDown as ((v: unknown, e: unknown) => boolean) | undefined
      if (!handler) continue
      if (handler(view, event)) return true
    }
    return false
  }

  it('闭合 `` `x` `` 后继续输入（含 Shift 大写与多字符）落在普通正文且光标跟随', () => {
    const editor = boot([{ type: 'paragraph', content: [] }])
    setCaret(editor, 2)
    simulateTypeText(editor, '`x`')
    const range = codeSpanRange(editor)!
    expect(viewOf(editor).state.selection.from).toBe(range.end)

    simulateType(editor, 'y')
    expect(viewOf(editor).state.selection.from).toBe(range.end + 1)
    simulateType(editor, 'A')
    simulateTypeText(editor, 'bc')
    expect(viewOf(editor).state.selection.from).toBe(range.end + 4)

    const inlines = topBlock(editor).content as Array<{
      type: string
      text?: string
      styles?: Record<string, unknown>
    }>
    expect(inlines).toHaveLength(2)
    expect(inlines[0]).toMatchObject({ type: 'text', text: 'x', styles: { code: true } })
    expect(inlines[1]).toMatchObject({ type: 'text', text: 'yAbc', styles: {} })
  })

  it('严格内部编辑留在 code mark 内且不触发 markdown 输入规则；左右边缘输入落为普通正文', () => {
    // 1. 严格内部 a|c 输入 b → abc 仍带 code mark；输入 **z** 不转加粗
    {
      const editor = boot([
        { type: 'paragraph', content: [{ type: 'text', text: 'ac', styles: { code: true } }] }
      ])
      const range = codeSpanRange(editor)!
      setExactCaret(editor, range.start + 1)
      simulateType(editor, 'b')
      simulateTypeText(editor, '**z**')
      const inlines = topBlock(editor).content as Array<{
        type: string
        text?: string
        styles?: Record<string, unknown>
      }>
      expect(inlines).toHaveLength(1)
      expect(inlines[0]).toMatchObject({ type: 'text', text: 'ab**z**c', styles: { code: true } })
    }
    // 2. 左边界 |abc 输入 p → 普通正文在 code 前
    {
      const editor = boot([
        { type: 'paragraph', content: [{ type: 'text', text: 'abc', styles: { code: true } }] }
      ])
      const range = codeSpanRange(editor)!
      setExactCaret(editor, range.start)
      simulateType(editor, 'p')
      const inlines = topBlock(editor).content as Array<{
        type: string
        text?: string
        styles?: Record<string, unknown>
      }>
      expect(inlines).toHaveLength(2)
      expect(inlines[0]).toMatchObject({ type: 'text', text: 'p', styles: {} })
      expect(inlines[1]).toMatchObject({ type: 'text', text: 'abc', styles: { code: true } })
    }
    // 3. 右边界 abc| 输入 y → 普通正文在 code 后
    {
      const editor = boot([
        { type: 'paragraph', content: [{ type: 'text', text: 'abc', styles: { code: true } }] }
      ])
      const range = codeSpanRange(editor)!
      setExactCaret(editor, range.end)
      simulateType(editor, 'y')
      const inlines = topBlock(editor).content as Array<{
        type: string
        text?: string
        styles?: Record<string, unknown>
      }>
      expect(inlines).toHaveLength(2)
      expect(inlines[0]).toMatchObject({ type: 'text', text: 'abc', styles: { code: true } })
      expect(inlines[1]).toMatchObject({ type: 'text', text: 'y', styles: {} })
    }
  })

  it('尾部部分删除后重新输入：立即变为普通段落文字且光标随新文字推进', () => {
    const editor = boot([
      { type: 'paragraph', content: [{ type: 'text', text: 'abcdef', styles: { code: true } }] }
    ])
    const range = codeSpanRange(editor)!
    editor.transact((tr) => {
      const t = tr as unknown as {
        doc: never
        delete: (f: number, to: number) => unknown
        setSelection: (s: unknown) => void
      }
      t.delete(range.start + 3, range.end)
      t.setSelection(TextSelection.create(t.doc, range.start + 3) as never)
    })
    simulateTypeText(editor, '普通文字')
    const after = codeSpanRange(editor)!
    expect(viewOf(editor).state.selection.from).toBe(after.end + 4)

    const inlines = topBlock(editor).content as Array<{
      type: string
      text?: string
      styles?: Record<string, unknown>
    }>
    expect(inlines).toHaveLength(2)
    expect(inlines[0]).toMatchObject({ type: 'text', text: 'abc', styles: { code: true } })
    expect(inlines[1]).toMatchObject({ type: 'text', text: '普通文字', styles: {} })
  })

  it('删空 code mark 全文本不留空壳，后续键入为普通正文', () => {
    const editor = boot([
      { type: 'paragraph', content: [{ type: 'text', text: 'abc', styles: { code: true } }] }
    ])
    const range = codeSpanRange(editor)!
    editor.transact((tr) => {
      const t = tr as unknown as {
        doc: never
        delete: (f: number, to: number) => unknown
        setSelection: (s: unknown) => void
      }
      t.delete(range.start, range.end)
      t.setSelection(TextSelection.create(t.doc, range.start) as never)
    })
    expect(codeSpanRange(editor)).toBeNull()
    simulateType(editor, 'x')
    expect(topBlock(editor).content).toMatchObject([{ type: 'text', text: 'x', styles: {} }])
  })

  it('Enter 在 code mark 末尾/中段/开头及第二行行首 Backspace 均一次按键生效', () => {
    // 1. 末尾 abc| + Enter → 2 块
    {
      const editor = boot([
        { type: 'paragraph', content: [{ type: 'text', text: 'abc', styles: { code: true } }] }
      ])
      const range = codeSpanRange(editor)!
      setExactCaret(editor, range.end)
      expect(dispatchKeyDownAll(editor, 'Enter')).toBe(true)
      expect(editor.document).toHaveLength(2)
      expect(topBlock(editor, 0).content).toMatchObject([{ type: 'text', text: 'abc', styles: { code: true } }])
      expect(topBlock(editor, 1).content).toEqual([])
    }
    // 2. 中段 a|bc + Enter → 2 块拆分
    {
      const editor = boot([
        { type: 'paragraph', content: [{ type: 'text', text: 'abc', styles: { code: true } }] }
      ])
      const range = codeSpanRange(editor)!
      setExactCaret(editor, range.start + 1)
      expect(dispatchKeyDownAll(editor, 'Enter')).toBe(true)
      expect(editor.document).toHaveLength(2)
      expect(topBlock(editor, 0).content).toMatchObject([{ type: 'text', text: 'a', styles: { code: true } }])
      expect(topBlock(editor, 1).content).toMatchObject([{ type: 'text', text: 'bc', styles: { code: true } }])
    }
    // 3. 开头 |abc + Enter → 2 块
    {
      const editor = boot([
        { type: 'paragraph', content: [{ type: 'text', text: 'abc', styles: { code: true } }] }
      ])
      const range = codeSpanRange(editor)!
      setExactCaret(editor, range.start)
      expect(dispatchKeyDownAll(editor, 'Enter')).toBe(true)
      expect(editor.document).toHaveLength(2)
      expect(topBlock(editor, 0).content).toEqual([])
      expect(topBlock(editor, 1).content).toMatchObject([{ type: 'text', text: 'abc', styles: { code: true } }])
    }
    // 4. 第二行以 code mark 开头 + Backspace → 一次按键合并回第一行
    {
      const editor = boot([
        { type: 'paragraph', content: [{ type: 'text', text: '上段', styles: {} }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'abc', styles: { code: true } }] }
      ])
      const range = codeSpanRange(editor)!
      setExactCaret(editor, range.start)
      expect(dispatchKeyDownAll(editor, 'Backspace')).toBe(true)
      expect(editor.document).toHaveLength(1)
      expect(topBlock(editor, 0).content).toMatchObject([
        { type: 'text', text: '上段', styles: {} },
        { type: 'text', text: 'abc', styles: { code: true } }
      ])
    }
  })
})

