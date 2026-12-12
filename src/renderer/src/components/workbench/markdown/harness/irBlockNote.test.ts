/**
 * irBlockNote 适配层单元测试 —— 双向转换的形态边界与 fidelity 工具。
 *
 * 覆盖：
 * - hardBreak 三形态（spaces/backslash/soft）经 lineBreak 原子的往返保真
 * - 可选 prop 存在性语义（wikiLink 空别名、link title、image title/attrs）
 * - assignBindingKeys 重复 id 序号后缀
 * - diffBnTopLevel 的内容变化识别与 id 不敏感
 * - PM json（attrs）/ BN json（props）双形态输入
 * - 表格 tableCell/tableParagraph 下钻、列表嵌套 children
 */

import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import {
  assignBindingKeys,
  bnBlockToIr,
  createMarkdownBnSchema,
  deepEqualBn,
  diffBnTopLevel,
  irBlocksToBnJson,
  type BnJsonBlock
} from '../core/irBlockNote'
import { serializeIrBlock } from '../core/irSerialize'
import { enablePlugins } from './harnessDriver'
import type { IrBlock, IrParagraphBlock } from '../core/irTypes'

const schema = createMarkdownBnSchema()

function boot(blocks: BnJsonBlock[]): BlockNoteEditor {
  const editor = BlockNoteEditor.create({ schema, initialContent: blocks as never }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

function makeParagraph(content: IrParagraphBlock['content']): IrParagraphBlock {
  return { kind: 'paragraph', content, byteStart: 0, byteEnd: 0, rawText: '', gapBefore: '' }
}

/** IR 块经完整编辑器往返后的序列化（适配层无损判定的最小管道） */
function roundTripSerialize(ir: IrBlock): string {
  const conversion = irBlocksToBnJson([ir])
  const editor = boot(conversion.jsonBlocks)
  const bnBlock = JSON.parse(JSON.stringify(editor.document[0])) as BnJsonBlock
  return serializeIrBlock(bnBlockToIr(bnBlock))
}

describe('hardBreak 三形态往返', () => {
  it('spaces（含超长空格串原样 marker）', () => {
    const ir = makeParagraph([
      { kind: 'text', text: '第一行', marks: [] },
      { kind: 'hardBreak', style: 'spaces', marker: '    ' },
      { kind: 'text', text: '第二行', marks: [] }
    ])
    // 序列化直接输出 = 经编辑器往返输出（语义无损）
    expect(roundTripSerialize(ir)).toBe(serializeIrBlock(ir))
    expect(roundTripSerialize(ir)).toBe('第一行    \n第二行')
  })

  it('backslash', () => {
    const ir = makeParagraph([
      { kind: 'text', text: '第一行', marks: [] },
      { kind: 'hardBreak', style: 'backslash' },
      { kind: 'text', text: '第二行', marks: [] }
    ])
    expect(roundTripSerialize(ir)).toBe('第一行\\\n第二行')
  })

  it('soft（裸换行无标记）', () => {
    const ir = makeParagraph([
      { kind: 'text', text: '第一行', marks: [] },
      { kind: 'hardBreak', style: 'soft' },
      { kind: 'text', text: '第二行', marks: [] }
    ])
    expect(roundTripSerialize(ir)).toBe('第一行\n第二行')
  })

  it('编辑器内新产生的 \n（用户在 text 中的 soft 换行）反向拆为 hardBreak soft', () => {
    const editor = boot([{ type: 'paragraph', content: 'a\nb' } as never])
    const ir = bnBlockToIr(JSON.parse(JSON.stringify(editor.document[0])) as BnJsonBlock)
    expect(ir.kind).toBe('paragraph')
    if (ir.kind === 'paragraph') {
      const kinds = ir.content.map((c) => c.kind)
      expect(kinds).toEqual(['text', 'hardBreak', 'text'])
      const hb = ir.content[1]
      if (hb.kind === 'hardBreak') {
        expect(hb.style).toBe('soft')
      }
    }
  })
})

describe('HTML 注释可编辑内联', () => {
  it('注释作为 styled 文本往返，并能在内部编辑后原样回写', () => {
    const ir = makeParagraph([{ kind: 'comment', raw: '<!-- 插图 3 -->' }])
    expect(roundTripSerialize(ir)).toBe('<!-- 插图 3 -->')

    const editor = boot(irBlocksToBnJson([ir]).jsonBlocks)
    let commentPos = -1
    editor.prosemirrorState.doc.descendants((node, pos) => {
      if (node.type.name === 'comment') {
        commentPos = pos
        return false
      }
    })
    expect(commentPos).toBeGreaterThanOrEqual(0)

    editor.transact((tr) => {
      tr.insertText('4', commentPos + 1 + 8, commentPos + 1 + 9)
    })

    const bnBlock = JSON.parse(JSON.stringify(editor.document[0])) as BnJsonBlock
    expect(serializeIrBlock(bnBlockToIr(bnBlock))).toBe('<!-- 插图 4 -->')
  })
})

describe('可选 prop 存在性语义', () => {
  it('link 无 title → 导出无 title；显式 title 保留', () => {
    const noTitle = makeParagraph([
      { kind: 'link', text: [{ kind: 'text', text: 'x', marks: [] }], url: 'https://a.com' }
    ])
    expect(roundTripSerialize(noTitle)).toBe('[x](https://a.com)')
    const withTitle = makeParagraph([
      { kind: 'link', text: [{ kind: 'text', text: 'x', marks: [] }], url: 'https://a.com', title: 'T' }
    ])
    expect(roundTripSerialize(withTitle)).toBe('[x](https://a.com "T")')
  })

  it('wikiLink 显式空别名 [[t|]] 与无别名 [[t]] 区分保留', () => {
    // 空别名 display:'' → composeWikiLinkMarkdown 的默认名比对不命中 → 输出 [[t|]]
    const emptyAlias = makeParagraph([{ kind: 'wikiLink', target: 'docs/说明.md', display: '' }])
    const roundTripped = roundTripSerialize(emptyAlias)
    expect(roundTripped).toBe('[[docs/说明.md|]]')
    // 无别名 → 最短形态（display 与默认一致时省略）
    const plain = makeParagraph([{ kind: 'wikiLink', target: 'docs/说明.md' }])
    expect(roundTripSerialize(plain)).toBe('[[docs/说明.md]]')
  })

  it('image title/attrs 存在性保留', () => {
    const bare: IrBlock = {
      kind: 'image',
      alt: 'a',
      src: 'p.png',
      byteStart: 0,
      byteEnd: 0,
      rawText: '',
      gapBefore: ''
    }
    expect(roundTripSerialize(bare)).toBe('![a](p.png)')
    const full: IrBlock = { ...bare, title: 'T', attrs: '{#x}' }
    expect(roundTripSerialize(full)).toBe('![a](p.png "T"){#x}')
  })
})

describe('assignBindingKeys（修正案第 5 条）', () => {
  it('重复 id 按出现次序加序号后缀，首次原样', () => {
    const keys = assignBindingKeys([{ id: 'a' }, { id: 'b' }, { id: 'a' }, { id: 'a' }, { id: 'c' }])
    expect(keys).toEqual(['a', 'b', 'a#2', 'a#3', 'c'])
  })

  it('无 id 块获得占位 key 且互不冲突', () => {
    const keys = assignBindingKeys([{}, {}] as { id?: string }[])
    expect(keys[0]).not.toBe(keys[1])
  })
})

describe('diffBnTopLevel', () => {
  const para = (id: string, text: string): BnJsonBlock => ({
    id,
    type: 'paragraph',
    props: {},
    content: [{ type: 'text', text, styles: {} }],
    children: []
  })

  it('同 key 内容变化被识别且携带 prev 块', () => {
    const prev = [para('a', 'one'), para('b', 'two')]
    const next = [para('a', 'one'), para('b', 'two edited')]
    const keys = ['a', 'b']
    const diff = diffBnTopLevel(prev, keys, next, keys)
    expect(diff.changed.length).toBe(1)
    expect(diff.changed[0].key).toBe('b')
    expect((diff.changed[0].prev.content as { text: string }[])[0].text).toBe('two')
  })

  it('id 不参与内容比对：仅 id 不同不算 dirty', () => {
    const prev = [para('a', 'same')]
    const next = [{ ...para('x', 'same') }]
    expect(deepEqualBn(prev[0], next[0])).toBe(false)
    // diff 内部剥离 id 比对（binding key 已对齐身份）
    const strippedPrev = [{ ...prev[0] }]
    delete strippedPrev[0].id
    const strippedNext = [{ ...next[0] }]
    delete strippedNext[0].id
    expect(deepEqualBn(strippedPrev[0], strippedNext[0])).toBe(true)
  })

  it('重排不产生 dirty（key 对齐后内容一致）', () => {
    const prev = [para('a', 'one'), para('b', 'two')]
    const next = [para('b', 'two'), para('a', 'one')]
    const diff = diffBnTopLevel(prev, ['a', 'b'], next, ['b', 'a'])
    expect(diff.changed.length).toBe(0)
  })

  it('props 默认值回填差异容忍（undefined 与键缺失等价）', () => {
    // 叶子级：键缺失 vs 显式 undefined 视为等价（props 默认值回填差异容忍）
    const leafA: BnJsonBlock = { id: 'x', type: 'paragraph', props: {}, content: [] }
    const leafB: BnJsonBlock = { id: 'x', type: 'paragraph', props: { textAlignment: undefined }, content: [] }
    expect(deepEqualBn(leafA, leafB)).toBe(true)
    // 对象级不对称（一边整个 props 缺失）保守判不等——误判 dirty 宁多勿少
    const missingProps: BnJsonBlock = { id: 'x', type: 'paragraph', content: [] }
    expect(deepEqualBn(missingProps, leafB)).toBe(false)
    // 显式真值差异必判 dirty
    const withValue: BnJsonBlock = { id: 'x', type: 'paragraph', props: { textAlignment: 'center' }, content: [] }
    expect(deepEqualBn(leafA, withValue)).toBe(false)
  })
})

describe('双形态输入兼容', () => {
  it('PM json（attrs）形态输入', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: ['x ', { type: 'wikiLink', props: { target: 't.md', display: 'D' } }]
      } as never
    ])
    const pmJson = editor.prosemirrorState.doc.toJSON() as {
      content: { content: { content: unknown[] }[] }[]
    }
    // blockContainer 第一个 child 是块本体（attrs 形态）
    const innerBlock = pmJson.content[0].content[0].content[0] as BnJsonBlock
    const ir = bnBlockToIr(innerBlock)
    expect(ir.kind).toBe('paragraph')
    if (ir.kind === 'paragraph') {
      const wiki = ir.content.find((c) => c.kind === 'wikiLink')
      expect(wiki && wiki.kind === 'wikiLink' ? wiki.target : null).toBe('t.md')
    }
  })

  it('表格单元格 tableCell/tableParagraph 下钻', () => {
    const pmShaped: BnJsonBlock = {
      type: 'table',
      content: {
        type: 'tableContent',
        headerRows: 1,
        rows: [
          {
            cells: [
              { type: 'tableCell', content: [{ type: 'tableParagraph', content: [{ type: 'text', text: 'h1', styles: {} }] }] },
              { type: 'tableCell', content: [{ type: 'tableParagraph', content: [{ type: 'text', text: 'h2', styles: {} }] }] }
            ]
          },
          {
            cells: [
              [{ type: 'text', text: 'a', styles: {} }],
              [{ type: 'text', text: 'b', styles: {} }]
            ]
          }
        ]
      }
    }
    const ir = bnBlockToIr(pmShaped)
    expect(ir.kind).toBe('table')
    if (ir.kind === 'table') {
      expect(ir.rowHeader).toEqual([true, false])
      const cell00 = ir.rows[0][0]
      expect(cell00[0]).toMatchObject({ kind: 'text', text: 'h1' })
      const cell10 = ir.rows[1][0]
      expect(cell10[0]).toMatchObject({ kind: 'text', text: 'a' })
    }
  })

  it('列表嵌套 children 往返（含 markerChar/start）', () => {
    const ir: IrBlock = {
      kind: 'listItem',
      listType: 'bullet',
      markerChar: '+',
      content: [{ kind: 'text', text: '父项', marks: [] }],
      children: [
        {
          kind: 'listItem',
          listType: 'ordered',
          startNumber: 3,
          content: [{ kind: 'text', text: '子项', marks: [] }],
          children: [],
          byteStart: 0,
          byteEnd: 0,
          rawText: '',
          gapBefore: ''
        }
      ],
      byteStart: 0,
      byteEnd: 0,
      rawText: '',
      gapBefore: ''
    }
    const roundTripped = roundTripSerialize(ir)
    expect(roundTripped).toBe(serializeIrBlock(ir))
    expect(roundTripped).toBe('+ 父项\n    3. 子项')
  })
})

describe('quote/heading/其他块形态', () => {
  it('quote 多行扁平内容（hardBreak 分隔）往返', () => {
    const ir: IrBlock = {
      kind: 'quote',
      content: [
        { kind: 'text', text: '第一行', marks: [] },
        { kind: 'hardBreak', style: 'soft' },
        { kind: 'text', text: '第二行', marks: [] }
      ],
      byteStart: 0,
      byteEnd: 0,
      rawText: '',
      gapBefore: ''
    }
    expect(roundTripSerialize(ir)).toBe('> 第一行\n> 第二行')
  })

  it('heading level 4-6 保留（默认 heading spec values 覆盖）', () => {
    const ir: IrBlock = {
      kind: 'heading',
      level: 5,
      content: [{ kind: 'text', text: '五级', marks: [] }],
      byteStart: 0,
      byteEnd: 0,
      rawText: '',
      gapBefore: ''
    }
    expect(roundTripSerialize(ir)).toBe('##### 五极'.replace('极', '级'))
  })

  it('codeBlock fence/meta/language 保留', () => {
    const ir: IrBlock = {
      kind: 'codeBlock',
      language: 'ts',
      meta: 'meta info',
      codeText: 'const x = 1',
      fence: '````',
      byteStart: 0,
      byteEnd: 0,
      rawText: '',
      gapBefore: ''
    }
    expect(roundTripSerialize(ir)).toBe('````ts meta info\nconst x = 1\n````')
  })

  it('equationBlock latex plain content 往返（含多行）', () => {
    const ir: IrBlock = {
      kind: 'equationBlock',
      latex: '\\int_0^1 x^2 dx\n= \\frac{1}{3}',
      byteStart: 0,
      byteEnd: 0,
      rawText: '',
      gapBefore: ''
    }
    expect(roundTripSerialize(ir)).toBe('$$\n\\int_0^1 x^2 dx\n= \\frac{1}{3}\n$$')
  })

  it('hr 三形态与footnoteDef/htmlTable往返', () => {
    for (const marker of ['---', '***', '___'] as const) {
      const ir: IrBlock = { kind: 'hr', hrMarker: marker, byteStart: 0, byteEnd: 0, rawText: '', gapBefore: '' }
      expect(roundTripSerialize(ir)).toBe(marker)
    }
    const def: IrBlock = {
      kind: 'footnoteDef',
      footnoteId: 'n1',
      content: [{ kind: 'text', text: '定义', marks: [] }],
      byteStart: 0,
      byteEnd: 0,
      rawText: '',
      gapBefore: ''
    }
    expect(roundTripSerialize(def)).toBe('[^n1]: 定义')
    const html: IrBlock = {
      kind: 'htmlTable',
      html: '<table>\n<tr><td>x</td></tr>\n</table>',
      byteStart: 0,
      byteEnd: 0,
      rawText: '',
      gapBefore: ''
    }
    expect(roundTripSerialize(html)).toBe('<table>\n<tr><td>x</td></tr>\n</table>')
  })

  it('checkListItem 勾选态与 mixed markerChar 往返', () => {
    const ir: IrBlock = {
      kind: 'listItem',
      listType: 'check',
      checked: true,
      markerChar: '*',
      content: [{ kind: 'text', text: 'done', marks: [] }],
      children: [],
      byteStart: 0,
      byteEnd: 0,
      rawText: '',
      gapBefore: ''
    }
    // 单块序列化：同层只有一项，最后一项标记即自身 `*`
    expect(roundTripSerialize(ir)).toBe('* [x] done')
  })
})
