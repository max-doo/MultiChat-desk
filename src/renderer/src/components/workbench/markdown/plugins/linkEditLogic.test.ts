/**
 * 链接编辑纯逻辑（linkEditLogic）的 headless 实证测试。
 *
 * 覆盖：
 * - applyMcLinkToSelection：塌陷选区插入文本即地址的链接、非空选区包裹为 mcLink、
 *   光标已在链接内时只改 href（不复制嵌套）；
 * - updateMcLinkAt / unwrapMcLinkAt / findMcLinkAt 的位置语义；
 * - normalizeLinkUrl 的协议白名单/裸域名/邮箱/电话/本地路径归一；
 * - isBareLinkDisplayText 的显示文本归一启发式。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { TextSelection } from '@tiptap/pm/state'
import { createMarkdownBnSchema, type BnJsonBlock } from '../core/irBlockNote'
import { enablePlugins } from '../harness/harnessDriver'
import {
  applyMcLinkToSelection,
  findMcLinkAt,
  isBareLinkDisplayText,
  normalizeLinkUrl,
  unwrapMcLinkAt,
  updateMcLinkAt,
  type PmDispatch,
  type PmStateLike
} from './linkEditLogic'

const schema = createMarkdownBnSchema()

function boot(blocks: BnJsonBlock[]): BlockNoteEditor {
  const editor = BlockNoteEditor.create({ schema, initialContent: blocks as never }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

function para(text: string): BnJsonBlock {
  return { type: 'paragraph', content: text ? [{ type: 'text', text, styles: {} }] : [] }
}

function viewOf(editor: BlockNoteEditor): { state: PmStateLike; dispatch: PmDispatch } {
  const view = editor.prosemirrorView as unknown as { state: PmStateLike; dispatch: PmDispatch }
  return view
}

/** 设置文本选区（PM 位置域） */
function selectRange(editor: BlockNoteEditor, from: number, to: number): void {
  const view = editor.prosemirrorView as unknown as {
    state: {
      doc: { resolve: (pos: number) => never }
      tr: { setSelection: (sel: unknown) => unknown }
    }
    dispatch: (tr: unknown) => void
  }
  const selection = TextSelection.between(
    view.state.doc.resolve(from) as never,
    view.state.doc.resolve(to) as never
  )
  view.dispatch(view.state.tr.setSelection(selection as never))
}

/** 收集文档 json 中全部 mcLink inline（DFS） */
function collectMcLinks(editor: BlockNoteEditor): Array<{ props: Record<string, unknown>; content: unknown }> {
  const out: Array<{ props: Record<string, unknown>; content: unknown }> = []
  const scanInlines = (inlines: unknown): void => {
    if (!Array.isArray(inlines)) return
    for (const inline of inlines) {
      const node = inline as { type?: string; props?: Record<string, unknown>; content?: unknown }
      if (node.type === 'mcLink') {
        out.push({ props: node.props ?? {}, content: node.content })
      }
      scanInlines(node.content)
    }
  }
  const scanBlocks = (blocks: unknown): void => {
    if (!Array.isArray(blocks)) return
    for (const raw of blocks) {
      const block = raw as { content?: unknown; children?: unknown }
      scanInlines(block.content)
      scanBlocks(block.children)
    }
  }
  scanBlocks(JSON.parse(JSON.stringify(editor.document)))
  return out
}

/** 在文档中定位首个 mcLink 节点位置 */
function locateMcLink(editor: BlockNoteEditor): number {
  const view = viewOf(editor)
  let linkPos = -1
  ;(view.state.doc as unknown as {
    descendants: (cb: (node: { type: { name: string } }, pos: number) => boolean | void) => void
  }).descendants((node, pos) => {
    if (node.type.name === 'mcLink') {
      linkPos = pos
      return false
    }
    return true
  })
  return linkPos
}

function bootLinked(): BlockNoteEditor {
  return boot([
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: '前', styles: {} },
        {
          type: 'mcLink',
          props: { href: 'https://x.example', bare: false },
          content: [{ type: 'text', text: '链', styles: {} }]
        },
        { type: 'text', text: '后', styles: {} }
      ]
    } as never
  ])
}

describe('applyMcLinkToSelection', () => {
  it('塌陷选区：插入文本即地址的新链接（bare=false）', () => {
    const editor = boot([para('前缀后缀')])
    selectRange(editor, 3, 3)
    const view = viewOf(editor)
    const ok = applyMcLinkToSelection(view.state, view.dispatch, 'https://example.com')
    expect(ok).toBe(true)
    const links = collectMcLinks(editor)
    expect(links.length).toBe(1)
    expect(links[0].props.href).toBe('https://example.com')
    expect(links[0].props.bare).toBe(false)
    const content = links[0].content as Array<{ text: string }>
    expect(content[0].text).toBe('https://example.com')
    const text = (editor.document[0].content as Array<{ text?: string }>)
      .map((inline) => inline.text ?? '')
      .join('')
    expect(text).toContain('前缀')
    expect(text).toContain('后缀')
  })

  it('非空选区：被选文本包进 mcLink（保留原文本不动）', () => {
    const editor = boot([para('点这里进入')])
    selectRange(editor, 3, 6)
    const view = viewOf(editor)
    const ok = applyMcLinkToSelection(view.state, view.dispatch, 'https://a.b')
    expect(ok).toBe(true)
    const links = collectMcLinks(editor)
    expect(links.length).toBe(1)
    const content = links[0].content as Array<{ text: string }>
    expect(content.map((c) => c.text).join('')).toBe('点这里')
    expect(links[0].props.href).toBe('https://a.b')
  })

  it('光标已在 mcLink 内：只改 href 不复制嵌套', () => {
    const editor = bootLinked()
    const linkPos = locateMcLink(editor)
    expect(linkPos).toBeGreaterThan(0)
    selectRange(editor, linkPos + 2, linkPos + 2)
    const view = viewOf(editor)
    const ok = applyMcLinkToSelection(view.state, view.dispatch, 'https://new.example')
    expect(ok).toBe(true)
    const links = collectMcLinks(editor)
    expect(links.length).toBe(1)
    expect(links[0].props.href).toBe('https://new.example')
    const content = links[0].content as Array<{ text: string }>
    expect(content.map((c) => c.text).join('')).toBe('链')
  })
})

describe('findMcLinkAt / updateMcLinkAt / unwrapMcLinkAt', () => {
  it('findMcLinkAt：链接内外定位正确', () => {
    const editor = bootLinked()
    const view = viewOf(editor)
    const linkPos = locateMcLink(editor)
    expect(linkPos).toBeGreaterThan(0)
    const found = findMcLinkAt(view.state.doc as never, linkPos + 1)
    expect(found).not.toBeNull()
    expect(found?.pos).toBe(linkPos)
    expect(findMcLinkAt(view.state.doc as never, 3)).toBeNull()
  })

  it('updateMcLinkAt：就地改 href，文本与位置不变', () => {
    const editor = bootLinked()
    const view = viewOf(editor)
    const linkPos = locateMcLink(editor)
    const ok = updateMcLinkAt(view.state, view.dispatch, linkPos + 1, 'https://y.example')
    expect(ok).toBe(true)
    const links = collectMcLinks(editor)
    expect(links.length).toBe(1)
    expect(links[0].props.href).toBe('https://y.example')
    const content = links[0].content as Array<{ text: string }>
    expect(content[0].text).toBe('链')
  })

  it('unwrapMcLinkAt：拆壳保留文本', () => {
    const editor = bootLinked()
    const view = viewOf(editor)
    const linkPos = locateMcLink(editor)
    const ok = unwrapMcLinkAt(view.state, view.dispatch, linkPos + 1)
    expect(ok).toBe(true)
    expect(collectMcLinks(editor).length).toBe(0)
    const text = (editor.document[0].content as Array<{ text?: string }>)
      .map((inline) => inline.text ?? '')
      .join('')
    expect(text).toBe('前链后')
  })

  it('非链接位置：update/unwrap 均返回 false', () => {
    const editor = boot([para('纯文本')])
    const view = viewOf(editor)
    expect(updateMcLinkAt(view.state, view.dispatch, 3, 'https://z.example')).toBe(false)
    expect(unwrapMcLinkAt(view.state, view.dispatch, 3)).toBe(false)
  })
})

describe('normalizeLinkUrl', () => {
  const noLocal = (): null => null

  it('http/https 完整地址原样通过', () => {
    expect(normalizeLinkUrl('https://example.com/a?b=1', noLocal)).toBe('https://example.com/a?b=1')
    expect(normalizeLinkUrl('http://example.com', noLocal)).toBe('http://example.com')
  })

  it('裸域名补 https://', () => {
    expect(normalizeLinkUrl('example.com/x', noLocal)).toBe('https://example.com/x')
  })

  it('显式 mailto/tel 协议通过（无 hostname 校验）', () => {
    expect(normalizeLinkUrl('mailto:user@example.com', noLocal)).toBe('mailto:user@example.com')
    expect(normalizeLinkUrl('tel:+8613800000000', noLocal)).toBe('tel:+8613800000000')
  })

  it('裸邮箱/电话返回 null——忠实移植原版 quirk：formatUrl 包装为 mailto:/tel: 后，', () => {
    // 非特殊 scheme 的 URL 无 host，hostname 校验把整条结果判 null。
    // 原版 Lexical WorkbenchUrlInputPopover.normalizeLinkUrl 行为完全一致，非迁移偏差。
    expect(normalizeLinkUrl('user@example.com', noLocal)).toBeNull()
    expect(normalizeLinkUrl('+86 138 0000 0000', noLocal)).toBeNull()
  })

  it('非法协议白名单拦截', () => {
    expect(normalizeLinkUrl('javascript:alert(1)', noLocal)).toBeNull()
    expect(normalizeLinkUrl('file:///etc/passwd', noLocal)).toBeNull()
    expect(normalizeLinkUrl('data:text/html,xx', noLocal)).toBeNull()
  })

  it('空串与坏 host 返回 null', () => {
    expect(normalizeLinkUrl('   ', noLocal)).toBeNull()
    expect(normalizeLinkUrl('https://', noLocal)).toBeNull()
  })

  it('本地文件链由注入的归一器接管', () => {
    const withLocal = (value: string): string | null =>
      value.includes('assets/') ? `./${value}` : null
    expect(normalizeLinkUrl('assets/a.png', withLocal)).toBe('./assets/a.png')
  })
})

describe('isBareLinkDisplayText', () => {
  it('显示文本与地址归一一致判定为裸链', () => {
    expect(isBareLinkDisplayText('https://example.com', 'https://example.com')).toBe(true)
    expect(isBareLinkDisplayText('example.com/', 'https://www.example.com')).toBe(true)
    expect(isBareLinkDisplayText('Example.COM', 'https://example.com')).toBe(true)
  })

  it('文本化链接判否', () => {
    expect(isBareLinkDisplayText('点这里', 'https://example.com')).toBe(false)
    expect(isBareLinkDisplayText('', 'https://example.com')).toBe(false)
  })
})
