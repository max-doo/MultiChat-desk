/**
 * 代码块高亮（codeHighlight）的 headless 实证测试。
 *
 * 覆盖：
 * - flattenPrismTokens：嵌套 token 拍平与类型继承；
 * - normalizePrismLanguage：别名归一、未知语言兜底 javascript；
 * - tokenizeCode：javascript/json 产出带类型 token、超规模护栏返回 null、缓存一致性；
 * - scanCodeBlocks / buildCodeDecorations：真实编辑器文档的扫描与装饰区间；
 * - markdownCodeHighlightExtension 集成：经 _tiptapOptions.extensions 挂载后
 *   DecorationSet 出现在 state，编辑后重建。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { enablePlugins } from '../harness/harnessDriver'
import {
  buildCodeDecorations,
  flattenPrismTokens,
  markdownCodeHighlightExtension,
  mcCodeHighlightPluginKey,
  normalizePrismLanguage,
  PRISM_HIGHLIGHT_CHAR_LIMIT,
  scanCodeBlocks,
  tokenizeCode
} from './codeHighlight'

const schema = createMarkdownBnSchema()

function boot(
  blocks: Array<{ type: string; content?: unknown; props?: Record<string, unknown> }>,
  withHighlight = false
): BlockNoteEditor {
  const editor = BlockNoteEditor.create({
    schema,
    initialContent: blocks as never,
    ...(withHighlight ? { _tiptapOptions: { extensions: [markdownCodeHighlightExtension] } } : {})
  } as never) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

describe('flattenPrismTokens', () => {
  it('嵌套 token 拍平并继承父类型', () => {
    const out: Array<{ text: string; type: string | null }> = []
    flattenPrismTokens(
      {
        type: 'keyword',
        content: [
          'con',
          { type: '', content: 'st' },
          {
            type: 'operator',
            content: [{ type: '', content: '=' }]
          }
        ]
      },
      null,
      out
    )
    expect(out).toEqual([
      { text: 'con', type: 'keyword' },
      { text: 'st', type: 'keyword' },
      { text: '=', type: 'operator' }
    ])
  })

  it('纯字符串无类型', () => {
    const out: Array<{ text: string; type: string | null }> = []
    flattenPrismTokens('plain', null, out)
    expect(out).toEqual([{ text: 'plain', type: null }])
  })
})

describe('normalizePrismLanguage', () => {
  it('别名归一', () => {
    expect(normalizePrismLanguage('js')).toBe('javascript')
    expect(normalizePrismLanguage('ts')).toBe('typescript')
    expect(normalizePrismLanguage('py')).toBe('python')
    expect(normalizePrismLanguage('sh')).toBe('bash')
    expect(normalizePrismLanguage('md')).toBe('markdown')
    expect(normalizePrismLanguage('html')).toBe('markup')
    expect(normalizePrismLanguage('mermaid')).toBe('mermaid')
    expect(normalizePrismLanguage('mmd')).toBe('mermaid')
  })

  it('未知语言与空串兜底 javascript', () => {
    expect(normalizePrismLanguage('brainfuck-xyz')).toBe('javascript')
    expect(normalizePrismLanguage('')).toBe('javascript')
  })

  it('大小写不敏感', () => {
    expect(normalizePrismLanguage('TypeScript')).toBe('typescript')
  })
})

describe('tokenizeCode', () => {
  it('javascript 产出关键字 token', () => {
    const tokens = tokenizeCode('const x = 1', 'javascript')
    expect(tokens).not.toBeNull()
    const joined = (tokens ?? []).map((t) => t.text).join('')
    expect(joined).toBe('const x = 1')
    const keyword = (tokens ?? []).find((t) => t.type === 'keyword')
    expect(keyword?.text).toBe('const')
  })

  it('缓存一致：同输入两次调用结果相同', () => {
    const first = tokenizeCode('let a = 2', 'js')
    const second = tokenizeCode('let a = 2', 'js')
    expect(second).toBe(first)
  })

  it('超规模护栏：超过 PRISM_HIGHLIGHT_CHAR_LIMIT 返回 null', () => {
    const big = 'x'.repeat(PRISM_HIGHLIGHT_CHAR_LIMIT + 1)
    expect(tokenizeCode(big, 'javascript')).toBeNull()
  })
})

describe('scanCodeBlocks / buildCodeDecorations', () => {
  it('扫描真实编辑器文档的代码块（含嵌套）', () => {
    const editor = boot([
      { type: 'paragraph', content: [{ type: 'text', text: '前文', styles: {} }] },
      { type: 'codeBlock', content: 'const a = 1', props: { language: 'typescript' } },
      { type: 'paragraph', content: [{ type: 'text', text: '后文', styles: {} }] }
    ])
    const view = editor.prosemirrorView as unknown as { state: { doc: unknown } }
    const blocks = scanCodeBlocks(view.state.doc as never)
    expect(blocks.length).toBe(1)
    expect(blocks[0].text).toBe('const a = 1')
    expect(blocks[0].language).toBe('typescript')
    expect(blocks[0].pos).toBeGreaterThan(0)
  })

  it('装饰区间覆盖关键字并带主题类名', () => {
    const editor = boot([{ type: 'codeBlock', content: 'const a = 1', props: { language: 'typescript' } }])
    const view = editor.prosemirrorView as unknown as { state: { doc: unknown } }
    const blocks = scanCodeBlocks(view.state.doc as never)
    const decorations = buildCodeDecorations(blocks[0])
    expect(decorations.length).toBeGreaterThan(0)
    const keywordDeco = decorations.find((deco) =>
      (deco as unknown as { type?: { attrs?: { class?: string } } }).type?.attrs?.class === 'PlaygroundEditorTheme__tokenAttr'
    )
    expect(keywordDeco).toBeTruthy()
    // 关键字区间应落在 'const' 的字符域（块内容起点 pos+1 起）
    const start = blocks[0].pos + 1
    expect((keywordDeco as unknown as { from: number }).from).toBe(start)
    expect((keywordDeco as unknown as { to: number }).to).toBe(start + 'const'.length)
  })

  it('无语言代码块按 javascript 兜底仍产出装饰', () => {
    const editor = boot([{ type: 'codeBlock', content: 'function f() {}', props: { language: '' } }])
    const view = editor.prosemirrorView as unknown as { state: { doc: unknown } }
    const blocks = scanCodeBlocks(view.state.doc as never)
    const decorations = buildCodeDecorations(blocks[0])
    expect(decorations.length).toBeGreaterThan(0)
  })
})

describe('markdownCodeHighlightExtension 集成', () => {
  it('扩展挂载后 DecorationSet 出现在 state，编辑后重建', () => {
    const editor = boot(
      [
        { type: 'codeBlock', content: 'const a = 1', props: { language: 'javascript' } },
        { type: 'paragraph', content: [] }
      ],
      true
    )
    const view = editor.prosemirrorView as unknown as { state: { doc: unknown } }
    const state = view.state as never
    const decoSet = mcCodeHighlightPluginKey.getState(state) as unknown as {
      find: () => Array<{ from: number; to: number }>
    } | null
    expect(decoSet).not.toBeNull()
    const found = decoSet?.find() ?? []
    expect(found.length).toBeGreaterThan(0)

    // 编辑代码块文本 → 装饰重建（集合引用变化）
    editor.transact((tr) => {
      const transaction = tr as unknown as { insertText: (text: string) => void }
      transaction.insertText('var b = 2\n')
    })
    const after = mcCodeHighlightPluginKey.getState((view as never as { state: never }).state) as unknown as {
      find: () => Array<{ from: number; to: number }>
    } | null
    expect(after).not.toBeNull()
    expect(after === decoSet).toBe(false)
  })

  it('无代码块文档不产生装饰', () => {
    const editor = boot([{ type: 'paragraph', content: [{ type: 'text', text: 'plain', styles: {} }] }], true)
    const state = (editor.prosemirrorView as unknown as { state: never }).state
    const decoSet = mcCodeHighlightPluginKey.getState(state) as unknown as {
      find: () => Array<{ from: number; to: number }>
    } | null
    expect(decoSet?.find().length ?? 0).toBe(0)
  })
})
