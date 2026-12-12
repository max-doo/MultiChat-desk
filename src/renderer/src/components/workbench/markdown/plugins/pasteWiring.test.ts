/**
 * pasteWiring（粘贴链执行层）的 headless 实证测试。
 *
 * 覆盖：
 * - pasteContextAtSelection：普通段落/codeBlock/mcLink 内的上下文推导；
 * - createMarkdownPasteHandler 的分支执行：
 *   equation 链（$$ 块公式段中拆分插入）、markup 链（行内/块级）、
 *   barelink 链（bare=true mcLink）、passthrough 链（defaultPasteHandler 调用）、
 *   非图片文件不接管、无文本不接管；
 * - analyzeDrop：工作区文件/图片文件命中判定。
 *
 * 图片落盘分支（FileReader/saveImage IPC）依赖 DOM 与主进程，不在 headless
 * 范围——对应代码路径由 CDP 验收覆盖。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { parseHTML } from 'linkedom'
import {
  bnBlockToIr,
  bnInlineToIr,
  createMarkdownBnSchema,
  parseHighlightHTML,
  parseInlineCodeHTML,
  parseMcLinkHTML,
  parseSubHTML,
  parseSupHTML,
  type BnJsonBlock
} from '../core/irBlockNote'
import { enablePlugins } from '../harness/harnessDriver'
import {
  analyzeDrop,
  createMarkdownPasteHandler,
  enclosingLinkEndAtSelection,
  pasteContextAtSelection
} from './pasteWiring'

const schema = createMarkdownBnSchema()

function boot(blocks: BnJsonBlock[]): BlockNoteEditor {
  const editor = BlockNoteEditor.create({ schema, initialContent: blocks as never }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

function para(text: string): BnJsonBlock {
  return { type: 'paragraph', content: text ? [{ type: 'text', text, styles: {} }] : [] }
}

interface FakeClipboardEvent {
  clipboardData: {
    files: Array<{ type: string; name: string }>
    types: string[]
    getData: (type: string) => string
  } | null
  preventDefault: () => void
}

function fakePasteEvent(input: {
  text?: string
  html?: string
  files?: Array<{ type: string; name: string }>
  types?: string[]
}): { event: FakeClipboardEvent; prevented: () => boolean } {
  let prevented = false
  const data: Record<string, string> = {}
  if (input.text !== undefined) data['text/plain'] = input.text
  if (input.html !== undefined) data['text/html'] = input.html
  return {
    event: {
      clipboardData: {
        files: input.files ?? [],
        types: input.types ?? [],
        getData: (type: string) => data[type] ?? ''
      },
      preventDefault: () => {
        prevented = true
      }
    },
    prevented: () => prevented
  }
}

function pasteHandler(editor: BlockNoteEditor): (event: FakeClipboardEvent) => {
  handled: boolean | undefined
  defaulted: boolean
  defaultOptions?: { prioritizeMarkdownOverHTML?: boolean; plainTextAsMarkdown?: boolean }
} {
  const handler = createMarkdownPasteHandler(() => ({
    workspacePath: null,
    activeFilePath: null
  }))
  return (event) => {
    let defaulted = false
    let defaultOptions: { prioritizeMarkdownOverHTML?: boolean; plainTextAsMarkdown?: boolean } | undefined
    const handled = handler({
      event: event as unknown as ClipboardEvent,
      editor,
      defaultPasteHandler: (opts) => {
        defaulted = true
        defaultOptions = opts
        return true
      }
    })
    return { handled, defaulted, defaultOptions }
  }
}

/** 收集顶层块的类型序列 */
function topTypes(editor: BlockNoteEditor): string[] {
  return (JSON.parse(JSON.stringify(editor.document)) as Array<{ type: string }>).map((block) => block.type)
}

describe('pasteContextAtSelection', () => {
  it('普通段落推导为 normal', () => {
    const editor = boot([para('文本')])
    expect(pasteContextAtSelection(editor)).toBe('normal')
  })

  it('codeBlock 内推导为 codeBlock', () => {
    const editor = boot([{ type: 'codeBlock', content: 'const a = 1', props: { language: 'js' } } as never])
    // 光标初始在文档首位（codeBlock 内容内）
    expect(pasteContextAtSelection(editor)).toBe('codeBlock')
  })

  it('mcLink 内推导为 link', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          {
            type: 'mcLink',
            props: { href: 'https://a.example', bare: false },
            content: [{ type: 'text', text: '链', styles: {} }]
          }
        ]
      } as never
    ])
    // 光标移进链接文本：链接起于 pos 3，文本字符在 pos 4
    const tt = editor._tiptapEditor as unknown as {
      commands: { setTextSelection: (pos: number) => boolean }
    }
    tt.commands.setTextSelection(4)
    expect(pasteContextAtSelection(editor)).toBe('link')
  })

  it('enclosingLinkEndAtSelection：链接内返回节点结束位置，链接外为 null', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          {
            type: 'mcLink',
            props: { href: 'https://a.example', bare: false },
            content: [{ type: 'text', text: '链', styles: {} }]
          }
        ]
      } as never
    ])
    const tt = editor._tiptapEditor as unknown as {
      commands: { setTextSelection: (pos: number) => boolean }
    }
    tt.commands.setTextSelection(4)
    // 链接 pos=3、nodeSize=3（内容 1 + 两侧定界）
    expect(enclosingLinkEndAtSelection(editor)).toBe(6)
    tt.commands.setTextSelection(1)
    expect(enclosingLinkEndAtSelection(editor)).toBeNull()
  })
})

describe('createMarkdownPasteHandler 分支执行', () => {
  it('passthrough：纯文本无语法 → 关闭 plainTextAsMarkdown 并调用 defaultPasteHandler', () => {
    const editor = boot([para('hello')])
    const paste = pasteHandler(editor)
    const { event } = fakePasteEvent({ text: 'Promise<Array<string>> 与 _private' })
    const result = paste(event)
    expect(result.defaulted).toBe(true)
    expect(result.handled).toBe(true)
    expect(result.defaultOptions).toEqual({
      prioritizeMarkdownOverHTML: false,
      plainTextAsMarkdown: false
    })
    // 文档未被执行层改动
    expect(topTypes(editor).length).toBe(1)
  })

  it('markdown 链（inline 模式）：行内代码/高亮插入当前段落不拆段', () => {
    const editor = boot([para('前缀')])
    const paste = pasteHandler(editor)
    const { event, prevented } = fakePasteEvent({ text: '运行 `pnpm run dev` 和 ==高亮==' })
    const result = paste(event)
    expect(result.handled).toBe(true)
    expect(prevented()).toBe(true)
    expect(topTypes(editor)).toEqual(['paragraph'])
    const doc = JSON.parse(JSON.stringify(editor.document)) as Array<{
      content?: Array<{ type?: string; styles?: Record<string, unknown> }>
    }>
    const content = doc[0].content ?? []
    expect(content.some((inline) => inline.type === 'text' && inline.styles?.code === true)).toBe(true)
    expect(content.some((inline) => inline.type === 'text' && inline.styles?.highlight === true)).toBe(true)
  })

  it('markdown/markup 链（block 模式）：callout / hr / 图片 / 文件嵌入直接建自定义块', () => {
    const editor = boot([para('宿主')])
    const paste = pasteHandler(editor)
    expect(paste(fakePasteEvent({ text: '> [!NOTE]\n> 提示内容' }).event).handled).toBe(true)
    expect(paste(fakePasteEvent({ text: '---' }).event).handled).toBe(true)
    expect(paste(fakePasteEvent({ text: '![图](./assets/a.png)' }).event).handled).toBe(true)
    expect(paste(fakePasteEvent({ text: '![[demo.html]]' }).event).handled).toBe(true)
    const types = topTypes(editor)
    expect(types).toContain('callout')
    expect(types).toContain('hr')
    expect(types).toContain('customImage')
    expect(types).toContain('fileEmbed')
  })

  it('equation 链：$$ 公式拆出 equationBlock，段中插入拆分段落', () => {
    const editor = boot([para('前文后文')])
    // 光标置于段中（pos 5：'前文'与'后文'之间）
    const tt = editor._tiptapEditor as unknown as {
      commands: { setTextSelection: (pos: number) => boolean }
    }
    tt.commands.setTextSelection(5)
    const paste = pasteHandler(editor)
    const { event, prevented } = fakePasteEvent({ text: '$$\nx^2+y^2\n$$' })
    const result = paste(event)
    expect(result.handled).toBe(true)
    expect(result.defaulted).toBe(false)
    expect(prevented()).toBe(true)
    const types = topTypes(editor)
    expect(types).toContain('equationBlock')
    // 段落被拆分：equationBlock 两侧各一个 paragraph
    expect(types[0]).toBe('paragraph')
    expect(types[types.length - 1]).toBe('paragraph')
    // LaTeX 逐字符保留（编辑器内 plain content 表现为文本 inline 数组）
    const doc = JSON.parse(JSON.stringify(editor.document)) as Array<{
      type: string
      content?: string | Array<{ text?: string }>
    }>
    const eq = doc.find((block) => block.type === 'equationBlock')
    const latex = Array.isArray(eq?.content)
      ? eq.content.map((inline) => inline.text ?? '').join('')
      : String(eq?.content ?? '')
    expect(latex).toBe('x^2+y^2')
  })

  it('markup 链（inline 模式）：行内脚注引用不打断段落', () => {
    const editor = boot([para('宿主段落')])
    const paste = pasteHandler(editor)
    const { event, prevented } = fakePasteEvent({ text: '引文[^1]尾部' })
    const result = paste(event)
    expect(result.handled).toBe(true)
    expect(prevented()).toBe(true)
    // 单段落内行内插入：顶层块仍为一个 paragraph
    const types = topTypes(editor)
    expect(types).toEqual(['paragraph'])
    const doc = JSON.parse(JSON.stringify(editor.document)) as Array<{
      content?: Array<{ type?: string }>
    }>
    const kinds = (doc[0].content ?? []).map((inline) => inline.type)
    expect(kinds).toContain('footnoteRef')
  })

  it('markup 链（block 模式）：多行含脚注定义按块插入', () => {
    const editor = boot([para('宿主')])
    const paste = pasteHandler(editor)
    const { event } = fakePasteEvent({ text: '正文[^a]\n\n[^a]: 定义内容' })
    const result = paste(event)
    expect(result.handled).toBe(true)
    const types = topTypes(editor)
    expect(types).toContain('footnoteDef')
  })

  it('markup 链：编辑器内部复制载荷（blocknote/html）放行默认', () => {
    const editor = boot([para('宿主')])
    const paste = pasteHandler(editor)
    const { event } = fakePasteEvent({
      text: '含脚注[^1]的内部复制',
      types: ['text/plain', 'blocknote/html']
    })
    const result = paste(event)
    expect(result.defaulted).toBe(true)
  })

  it('markdownlink 链：`[label](url)` 插入 mcLink，方括号不再降级为字面文本', () => {
    const editor = boot([para('宿主')])
    const paste = pasteHandler(editor)
    const { event, prevented } = fakePasteEvent({
      text: '[mdpi.com](https://www.mdpi.com/2071-1050/18/8/4000/pdf)'
    })
    const result = paste(event)
    expect(result.handled).toBe(true)
    expect(result.defaulted).toBe(false)
    expect(prevented()).toBe(true)

    const doc = JSON.parse(JSON.stringify(editor.document)) as Array<{
      content?: Array<{
        type?: string
        text?: string
        props?: { href?: string; bare?: boolean }
        content?: Array<{ text?: string }>
      }>
    }>
    const link = (doc[0].content ?? []).find((inline) => inline.type === 'mcLink')
    expect(link).toBeTruthy()
    expect(link?.props?.href).toBe('https://www.mdpi.com/2071-1050/18/8/4000/pdf')
    expect(link?.props?.bare).toBe(false)
    expect(link?.content?.map((item) => item.text ?? '').join('')).toBe('mdpi.com')
    // 链接语法已结构化，不应残留 `[mdpi.com](` 之类的字面文本
    const literalText = (doc[0].content ?? [])
      .filter((inline) => inline.type === 'text')
      .map((inline) => inline.text ?? '')
      .join('')
    expect(literalText).not.toContain('[')
    expect(literalText).not.toContain('mdpi.com')
  })

  it('链接内粘贴链接：插入点迁移到链接外，不产生嵌套 mcLink', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          {
            type: 'mcLink',
            props: { href: 'https://a.example', bare: false },
            content: [{ type: 'text', text: '链', styles: {} }]
          }
        ]
      } as never
    ])
    const tt = editor._tiptapEditor as unknown as {
      commands: { setTextSelection: (pos: number) => boolean }
    }
    // 链接 pos=3、内容 '链' 占 [4, 5]，置于链接尾边界内（pos 5）避免误命中「开头插入之前」分支
    tt.commands.setTextSelection(5)

    const paste = pasteHandler(editor)
    const { event } = fakePasteEvent({ text: '[mdpi.com](https://b.example)' })
    const result = paste(event)
    expect(result.handled).toBe(true)

    const doc = JSON.parse(JSON.stringify(editor.document)) as Array<{
      content?: Array<{
        type?: string
        props?: { href?: string }
        content?: Array<{ type?: string; text?: string }>
      }>
    }>
    const content = doc[0].content ?? []
    const links = content.filter((inline) => inline.type === 'mcLink')
    expect(links).toHaveLength(2)
    expect(links[0].props?.href).toBe('https://a.example')
    expect(links[1].props?.href).toBe('https://b.example')
    const hasNestedLink = (inlines: typeof content): boolean =>
      inlines.some(
        (inline) =>
          inline.type === 'mcLink' &&
          (inline.content ?? []).some((child) => child.type === 'mcLink')
      )
    expect(hasNestedLink(content)).toBe(false)
  })

  it('链接最开头粘贴链接：插入在原链接之前，不破坏原链接', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          {
            type: 'mcLink',
            props: { href: 'https://a.example', bare: false },
            content: [{ type: 'text', text: '原链', styles: {} }]
          }
        ]
      } as never
    ])
    const tt = editor._tiptapEditor as unknown as {
      commands: { setTextSelection: (pos: number) => boolean }
    }
    // mcLink 在 pos 3，内容起于 pos 4
    tt.commands.setTextSelection(4)

    const paste = pasteHandler(editor)
    const { event } = fakePasteEvent({ text: '[新链](https://b.example)' })
    const result = paste(event)
    expect(result.handled).toBe(true)

    const doc = JSON.parse(JSON.stringify(editor.document)) as Array<{
      content?: Array<{ type?: string; props?: { href?: string } }>
    }>
    const links = (doc[0].content ?? []).filter((inline) => inline.type === 'mcLink')
    expect(links.map((item) => item.props?.href)).toEqual(['https://b.example', 'https://a.example'])
  })

  it('全选链接文字后粘贴链接：替换原链接而非并排残留或嵌套', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          {
            type: 'mcLink',
            props: { href: 'https://a.example', bare: false },
            content: [{ type: 'text', text: '原链', styles: {} }]
          }
        ]
      } as never
    ])
    const tt = editor._tiptapEditor as unknown as {
      commands: { setTextSelection: (range: { from: number; to: number }) => boolean }
    }
    // 选中链接内全部两个字符 [4, 6]
    tt.commands.setTextSelection({ from: 4, to: 6 })

    const paste = pasteHandler(editor)
    const { event } = fakePasteEvent({ text: '[新链](https://b.example)' })
    const result = paste(event)
    expect(result.handled).toBe(true)

    const doc = JSON.parse(JSON.stringify(editor.document)) as Array<{
      content?: Array<{ type?: string; props?: { href?: string } }>
    }>
    const links = (doc[0].content ?? []).filter((inline) => inline.type === 'mcLink')
    expect(links).toHaveLength(1)
    expect(links[0].props?.href).toBe('https://b.example')
  })

  it('链接内粘贴裸链或含 mcLink 的 blocknote/html：先退出原链接再粘贴', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          {
            type: 'mcLink',
            props: { href: 'https://a.example', bare: false },
            content: [{ type: 'text', text: '原链', styles: {} }]
          }
        ]
      } as never
    ])
    const tt = editor._tiptapEditor as unknown as {
      state: { selection: { from: number; $from: { parent: { type: { name: string } } } } }
      commands: { setTextSelection: (pos: number) => boolean }
    }
    tt.commands.setTextSelection(5)

    const paste = pasteHandler(editor)
    const bare = fakePasteEvent({ text: 'https://b.example' })
    expect(paste(bare.event).handled).toBe(true)
    const doc = JSON.parse(JSON.stringify(editor.document)) as Array<{
      content?: Array<{ type?: string; props?: { href?: string } }>
    }>
    const links = (doc[0].content ?? []).filter((inline) => inline.type === 'mcLink')
    expect(links.map((item) => item.props?.href)).toEqual(['https://a.example', 'https://b.example'])

    // 再把光标移回首个 mcLink 内，粘贴带 blocknote/html 的 mcLink 载荷：选区必须已迁出 mcLink
    tt.commands.setTextSelection(5)
    const internal = fakePasteEvent({
      text: '[新链](https://c.example)',
      html: '<a href="https://c.example">新链</a>',
      types: ['text/plain', 'text/html', 'blocknote/html']
    })
    // 补充 blocknote/html 内容以命中内部 mcLink 载荷识别
    const origGetData = internal.event.clipboardData!.getData
    internal.event.clipboardData!.getData = (type) =>
      type === 'blocknote/html'
        ? '<a data-inline-content-type="mcLink" data-href="https://c.example"><span>新链</span></a>'
        : origGetData(type)
    const res = paste(internal.event)
    expect(res.defaulted).toBe(true)
    expect(tt.state.selection.$from.parent.type.name).not.toBe('mcLink')
  })

  it('markdownlink 链：内部复制载荷放行默认（避免复制链接后粘贴丢链接）', () => {
    const editor = boot([para('宿主')])
    const paste = pasteHandler(editor)
    const { event } = fakePasteEvent({
      text: '[mdpi.com](https://a.example)',
      html: '<a href="https://a.example">mdpi.com</a>',
      types: ['text/plain', 'text/html', 'blocknote/html']
    })
    const result = paste(event)
    expect(result.defaulted).toBe(true)
  })

  it('barelink 链：整板裸链插入 bare=true 的 mcLink', () => {
    const editor = boot([para('宿主')])
    const paste = pasteHandler(editor)
    const { event } = fakePasteEvent({ text: 'https://example.com/page' })
    const result = paste(event)
    expect(result.handled).toBe(true)
    const doc = JSON.parse(JSON.stringify(editor.document)) as Array<{
      content?: Array<{ type?: string; props?: { bare?: boolean; href?: string } }>
    }>
    const link = (doc[0].content ?? []).find((inline) => inline.type === 'mcLink')
    expect(link).toBeTruthy()
    expect(link?.props?.bare).toBe(true)
    expect(link?.props?.href).toBe('https://example.com/page')
  })

  it('html 非裸链载荷放行默认（barelink 豁免失败）', () => {
    const editor = boot([para('宿主')])
    const paste = pasteHandler(editor)
    const { event } = fakePasteEvent({
      text: '前缀 https://example.com 后缀',
      html: '<b>rich</b>'
    })
    const result = paste(event)
    expect(result.defaulted).toBe(true)
  })

  it('非图片文件不接管（无 image/* → passthrough）', () => {
    const editor = boot([para('宿主')])
    const paste = pasteHandler(editor)
    const { event } = fakePasteEvent({ files: [{ type: 'text/plain', name: 'a.txt' }] })
    const result = paste(event)
    expect(result.defaulted).toBe(true)
  })

  it('空剪贴板不接管', () => {
    const editor = boot([para('宿主')])
    const paste = pasteHandler(editor)
    const { event } = fakePasteEvent({})
    const result = paste(event)
    expect(result.defaulted).toBe(true)
  })

  it('codeBlock 上下文内文本链全部放行', () => {
    const editor = boot([{ type: 'codeBlock', content: 'code', props: { language: 'js' } } as never])
    const paste = pasteHandler(editor)
    const { event } = fakePasteEvent({ text: '$$\nx^2\n$$' })
    const result = paste(event)
    expect(result.defaulted).toBe(true)
  })
})

describe('analyzeDrop', () => {
  function fakeDataTransfer(input: { files?: File[]; workspaceJson?: string }): DataTransfer {
    return {
      files: input.files ?? [],
      getData: (type: string) => (type === 'application/x-multichat-workspace-files' ? input.workspaceJson ?? '' : '')
    } as unknown as DataTransfer
  }

  it('工作区文件载荷提取（目录过滤）', () => {
    const dt = fakeDataTransfer({
      workspaceJson: JSON.stringify([
        { path: 'docs/a.md', isDirectory: false },
        { path: 'docs', isDirectory: true }
      ])
    })
    const handling = analyzeDrop(dt)
    expect(handling).not.toBeNull()
    expect(handling?.workspacePaths).toEqual(['docs/a.md'])
  })

  it('无命中返回 null 放行默认', () => {
    const dt = fakeDataTransfer({})
    expect(analyzeDrop(dt)).toBeNull()
  })
})

describe('parseMcLinkHTML 与禁用内置 link 扩展', () => {
  it('禁用 link 扩展后 schema 不再存在原生 link mark，且 <a href> 解析为 mcLink', () => {
    const editor = BlockNoteEditor.create({
      schema,
      disableExtensions: ['link'],
      initialContent: [{ type: 'paragraph', content: [] }]
    })
    expect((editor as unknown as { pmSchema: { marks: Record<string, unknown> } }).pmSchema.marks.link).toBeUndefined()

    const { document } = parseHTML(
      '<!DOCTYPE html><html><body>' +
        '<a href="https://example.com/a" title="标题">mdpi.com</a>' +
        '<a href="javascript:alert(1)">bad</a>' +
        '<a href="https://empty.example">   </a>' +
        '<a data-inline-content-type="mcLink" href="https://internal.example">inner</a>' +
      '</body></html>'
    )
    const anchors = document.querySelectorAll('a')
    expect(parseMcLinkHTML(anchors[0] as unknown as HTMLElement)).toEqual({
      href: 'https://example.com/a',
      title: '标题',
      bare: false
    })
    expect(parseMcLinkHTML(anchors[1] as unknown as HTMLElement)).toBeUndefined()
    expect(parseMcLinkHTML(anchors[2] as unknown as HTMLElement)).toBeUndefined()
    expect(parseMcLinkHTML(anchors[3] as unknown as HTMLElement)).toBeUndefined()
  })

  it('外部 HTML <code>/<sup>/<sub>/<mark> 解析与原生 divider/image/code mark 桥接', () => {
    const { document } = parseHTML(
      '<!DOCTYPE html><html><body>' +
        '<p><code>Array&lt;string&gt;</code><sup>2</sup><sub>i</sub><mark>重点</mark></p>' +
        '<pre><code>const x = 1</code></pre>' +
      '</body></html>'
    )
    const codes = document.querySelectorAll('code')
    expect(parseInlineCodeHTML(codes[0] as unknown as HTMLElement)).toBe(true)
    expect(parseInlineCodeHTML(codes[1] as unknown as HTMLElement)).toBeUndefined()
    expect(parseSupHTML(document.querySelector('sup') as unknown as HTMLElement)).toEqual({})
    expect(parseSubHTML(document.querySelector('sub') as unknown as HTMLElement)).toEqual({})
    expect(parseHighlightHTML(document.querySelector('mark') as unknown as HTMLElement)).toBe(true)

    expect(bnInlineToIr({ type: 'text', text: 'Array<string>', styles: { code: true } })).toEqual([
      { kind: 'inlineCode', text: 'Array<string>' }
    ])
    expect(bnBlockToIr({ type: 'divider', props: {} })).toMatchObject({ kind: 'hr', hrMarker: '---' })
    expect(bnBlockToIr({ type: 'image', props: { url: './a.png', name: '图' } })).toMatchObject({
      kind: 'image',
      src: './a.png',
      alt: '图'
    })
  })
})
