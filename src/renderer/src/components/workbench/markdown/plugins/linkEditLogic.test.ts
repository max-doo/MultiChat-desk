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
import { createMarkdownBnSchema, bnInlineToIr, type BnJsonBlock } from '../core/irBlockNote'
import { serializeIrInline } from '../core/irSerialize'
import { enablePlugins } from '../harness/harnessDriver'
import {
  applyMcLinkToSelection,
  findMcLinkAt,
  isBareLinkDisplayText,
  linkBoundaryEscapeAction,
  linkCopyPayloadForSelection,
  linkSplitPosAtSelection,
  markdownLinkGuardExtension,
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

describe('linkCopyPayloadForSelection（复制链接兜底）', () => {
  it('选区落在链接内：重建标准 markdown 与锚文本', () => {
    const editor = bootLinked()
    const view = viewOf(editor)
    const linkPos = locateMcLink(editor)
    const payload = linkCopyPayloadForSelection(view.state.doc as never, linkPos + 1, linkPos + 2)
    expect(payload).not.toBeNull()
    expect(payload!.markdown).toBe('[链](https://x.example)')
    expect(payload!.href).toBe('https://x.example')
    expect(payload!.text).toBe('链')
  })

  it('选区跨出链接边界：返回 null（保留默认剪贴板内容）', () => {
    const editor = bootLinked()
    const view = viewOf(editor)
    const linkPos = locateMcLink(editor)
    expect(linkCopyPayloadForSelection(view.state.doc as never, linkPos + 1, linkPos + 4)).toBeNull()
  })

  it('塌陷选区 / 非链接位置：返回 null', () => {
    const editor = bootLinked()
    const view = viewOf(editor)
    const linkPos = locateMcLink(editor)
    expect(linkCopyPayloadForSelection(view.state.doc as never, linkPos + 1, linkPos + 1)).toBeNull()
    expect(linkCopyPayloadForSelection(view.state.doc as never, 1, 2)).toBeNull()
  })

  it('裸链全选保留原始裸地址，部分选区退化为带 URL 的 markdown 链接', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          {
            type: 'mcLink',
            props: { href: 'https://example.com', bare: true },
            content: [{ type: 'text', text: 'https://example.com', styles: {} }]
          }
        ]
      } as never
    ])
    const view = viewOf(editor)
    const linkPos = locateMcLink(editor)
    const full = linkCopyPayloadForSelection(view.state.doc as never, linkPos + 1, linkPos + 20)
    expect(full?.markdown).toBe('https://example.com')

    const partial = linkCopyPayloadForSelection(view.state.doc as never, linkPos + 9, linkPos + 16)
    expect(partial?.markdown).toBe('[example](https://example.com)')
  })
})

describe('linkBoundaryEscapeAction（Backspace / Delete / Enter 边界逃逸）', () => {
  function dispatchPluginKey(editor: BlockNoteEditor, key: string): boolean {
    const view = editor.prosemirrorView as unknown as {
      state: { plugins: Array<{ props?: { handleKeyDown?: (v: unknown, e: unknown) => boolean } }> }
    }
    const event = {
      key,
      keyCode: key === 'Backspace' ? 8 : key === 'Delete' ? 46 : 13,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      preventDefault: () => {},
      stopPropagation: () => {}
    }
    for (const plugin of view.state.plugins) {
      if (plugin.props?.handleKeyDown?.(view, event)) return true
    }
    return false
  }

  it('第二行以 mcLink 开头时：Backspace 逃逸到链接前并可合并上一行（非空/空行均成立）', () => {
    for (const firstPara of ['第一行', '']) {
      const editor = boot([
        para(firstPara),
        {
          type: 'paragraph',
          content: [
            {
              type: 'mcLink',
              props: { href: 'https://example.com', bare: false },
              content: [{ type: 'text', text: 'mdpi.com', styles: {} }]
            }
          ]
        } as never
      ])
      const view = viewOf(editor)
      const linkPos = locateMcLink(editor)
      const action = linkBoundaryEscapeAction(view.state.doc, linkPos + 1, 'Backspace')
      expect(action).toEqual({ kind: 'move', pos: linkPos })
      if (action?.kind === 'move') {
        selectRange(editor, action.pos, action.pos)
      }
      expect(dispatchPluginKey(editor, 'Backspace')).toBe(true)
      expect(editor.document.length).toBe(1)
      expect(collectMcLinks(editor).length).toBe(1)
    }
  })

  it('lineBreak 原子后的 mcLink 行首：Backspace 直接删除 lineBreak 原子', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '上行', styles: {} },
          { type: 'lineBreak', props: { style: 'soft' } },
          {
            type: 'mcLink',
            props: { href: 'https://example.com', bare: false },
            content: [{ type: 'text', text: 'mdpi.com', styles: {} }]
          }
        ]
      } as never
    ])
    const view = viewOf(editor)
    const linkPos = locateMcLink(editor)
    const action = linkBoundaryEscapeAction(view.state.doc, linkPos + 1, 'Backspace')
    expect(action).toEqual({ kind: 'deleteRange', from: linkPos - 1, to: linkPos })
    if (action?.kind === 'deleteRange') {
      view.dispatch(view.state.tr.delete(action.from, action.to))
    }
    const content = editor.document[0].content as Array<{ type?: string }>
    expect(content.some((item) => item.type === 'lineBreak')).toBe(false)
    expect(collectMcLinks(editor).length).toBe(1)
  })

  it('首行以 mcLink 结尾时：Delete 逃逸到链接后并把下一行合并进来', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          {
            type: 'mcLink',
            props: { href: 'https://example.com', bare: false },
            content: [{ type: 'text', text: 'mdpi.com', styles: {} }]
          }
        ]
      } as never,
      para('下段')
    ])
    const view = viewOf(editor)
    const linkPos = locateMcLink(editor)
    const linkEndInside = linkPos + 9
    const action = linkBoundaryEscapeAction(view.state.doc, linkEndInside, 'Delete')
    expect(action).toEqual({ kind: 'move', pos: linkPos + 10 })
    selectRange(editor, linkPos + 10, linkPos + 10)
    expect(dispatchPluginKey(editor, 'Delete')).toBe(true)
    expect(editor.document.length).toBe(1)
    expect(collectMcLinks(editor).length).toBe(1)
  })

  it('空 mcLink 内按 Backspace/Delete 返回整节点删除区间；链接中段返回 null', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          {
            type: 'mcLink',
            props: { href: 'https://example.com', bare: false },
            content: [{ type: 'text', text: 'ab', styles: {} }]
          }
        ]
      } as never
    ])
    const view = viewOf(editor)
    const linkPos = locateMcLink(editor)
    expect(linkBoundaryEscapeAction(view.state.doc, linkPos + 2, 'Backspace')).toBeNull()
    expect(linkBoundaryEscapeAction(view.state.doc, linkPos + 2, 'Delete')).toBeNull()

    view.dispatch(view.state.tr.delete(linkPos + 1, linkPos + 3))
    const emptyView = viewOf(editor)
    expect(linkBoundaryEscapeAction(emptyView.state.doc, linkPos + 1, 'Backspace')).toEqual({
      kind: 'deleteRange',
      from: linkPos,
      to: linkPos + 2
    })
    expect(linkBoundaryEscapeAction(emptyView.state.doc, linkPos + 1, 'Delete')).toEqual({
      kind: 'deleteRange',
      from: linkPos,
      to: linkPos + 2
    })
  })
})

describe('markdownLinkGuardExtension 与 bnInlineToIr 嵌套防线', () => {
  it('appendTransaction 自动拆壳嵌套在 mcLink 内部的 mcLink', () => {
    const editor = BlockNoteEditor.create({
      schema,
      disableExtensions: ['link'],
      _tiptapOptions: { extensions: [markdownLinkGuardExtension] },
      initialContent: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'mcLink',
              props: { href: 'https://outer.example', bare: false },
              content: [{ type: 'text', text: 'outer', styles: {} }]
            }
          ]
        } as never
      ]
    }) as unknown as BlockNoteEditor
    enablePlugins(editor)

    const view = viewOf(editor)
    const linkPos = locateMcLink(editor)
    const innerNode = view.state.schema.nodes.mcLink.create(
      { href: 'https://inner.example', bare: false },
      view.state.schema.text('inner')
    )
    view.dispatch(view.state.tr.insert(linkPos + 6, innerNode))

    const links = collectMcLinks(editor)
    expect(links).toHaveLength(1)
    expect(links[0].props.href).toBe('https://outer.example')
    const text = (links[0].content as Array<{ text?: string }>).map((item) => item.text ?? '').join('')
    expect(text).toBe('outerinner')
  })

  it('bnInlineToIr 兼容原生 link 顶层 href 并展平嵌套 link', () => {
    const native = bnInlineToIr({
      type: 'link',
      href: 'https://native.example',
      content: [{ type: 'text', text: 'mdpi.com', styles: {} }]
    } as never)
    expect(serializeIrInline(native)).toBe('[mdpi.com](https://native.example)')

    const nested = bnInlineToIr({
      type: 'mcLink',
      props: { href: 'https://outer.example', bare: false },
      content: [
        {
          type: 'mcLink',
          props: { href: 'https://inner.example', bare: false },
          content: [{ type: 'text', text: 'mdpi.co', styles: {} }]
        },
        { type: 'text', text: 'm', styles: {} }
      ]
    })
    expect(serializeIrInline(nested)).toBe('[mdpi.com](https://outer.example)')
  })
})

describe('linkSplitPosAtSelection（链接边界 Enter 分块）', () => {
  it('链接尾部：返回链接之后的块内位置', () => {
    const editor = bootLinked()
    const view = viewOf(editor)
    const linkPos = locateMcLink(editor)
    // 单字链接：内容起点 +1 为首，+2 为尾
    expect(linkSplitPosAtSelection(view.state.doc as never, linkPos + 2)).toBe(linkPos + 3)
  })

  it('链接首部：返回链接之前的块内位置', () => {
    const editor = bootLinked()
    const view = viewOf(editor)
    const linkPos = locateMcLink(editor)
    expect(linkSplitPosAtSelection(view.state.doc as never, linkPos + 1)).toBe(linkPos)
  })

  it('链接内部（非首尾）：返回 null，由编辑器默认行为处理', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          {
            type: 'mcLink',
            props: { href: 'https://x.example', bare: false },
            content: [{ type: 'text', text: '链链', styles: {} }]
          }
        ]
      } as never
    ])
    const view = viewOf(editor)
    const linkPos = locateMcLink(editor)
    expect(linkSplitPosAtSelection(view.state.doc as never, linkPos + 2)).toBeNull()
  })

  it('非链接位置：返回 null', () => {
    const editor = bootLinked()
    const view = viewOf(editor)
    expect(linkSplitPosAtSelection(view.state.doc as never, 1)).toBeNull()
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

  it('裸邮箱/电话返回 null——忠实复刻上游 quirk：formatUrl 包装为 mailto:/tel: 后，', () => {
    // 非特殊 scheme 的 URL 无 host，hostname 校验把整条结果判 null。
    // 历史实现 WorkbenchUrlInputPopover.normalizeLinkUrl 行为完全一致，非迁移偏差。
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
