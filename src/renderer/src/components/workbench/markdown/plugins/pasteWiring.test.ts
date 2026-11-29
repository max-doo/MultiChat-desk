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
 * 范围——对应代码路径由 CDP 验收覆盖（见交付报告）。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema, type BnJsonBlock } from '../core/irBlockNote'
import { enablePlugins } from '../harness/harnessDriver'
import { analyzeDrop, createMarkdownPasteHandler, pasteContextAtSelection } from './pasteWiring'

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
} {
  const handler = createMarkdownPasteHandler(() => ({
    workspacePath: null,
    activeFilePath: null
  }))
  return (event) => {
    let defaulted = false
    const handled = handler({
      event: event as unknown as ClipboardEvent,
      editor,
      defaultPasteHandler: () => {
        defaulted = true
        return true
      }
    })
    return { handled, defaulted }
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
})

describe('createMarkdownPasteHandler 分支执行', () => {
  it('passthrough：纯文本无语法 → defaultPasteHandler 调用且不拦截', () => {
    const editor = boot([para('hello')])
    const paste = pasteHandler(editor)
    const { event } = fakePasteEvent({ text: 'just plain words' })
    const result = paste(event)
    expect(result.defaulted).toBe(true)
    expect(result.handled).toBe(true)
    // 文档未被执行层改动
    expect(topTypes(editor).length).toBe(1)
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
